import {
  RANKS,
  SEATS,
  SUITS,
  type Card,
  type Partnership,
  type Rank,
  type SanitizedGameView,
  type Seat,
  type Strain,
  type Suit,
  type TrickPlay,
} from '../types.js';
import { cardEquals, cardKey, mulberry32 } from '../engine/deck.js';
import {
  determineTrickWinner,
  getLegalCards,
  nextSeat,
  partnershipOf,
} from '../engine/rules.js';
import {
  cardStrength,
  type CardTracker,
} from './cardPlay.js';

const ENDGAME_MAX_TRICKS = 4;
const SAMPLE_WORLDS = 5;
const MAX_NODES_PER_WORLD = 5000;

/**
 * Collapses touching cards in the same suit (where no unplayed card lies strictly
 * between them) into a single representative card so alpha-beta never searches
 * strategically identical plays.
 */
export function pruneEquivalentCards(
  legalCards: readonly Card[],
  unplayedBySuit: Record<Suit, readonly Rank[]>,
): Card[] {
  if (legalCards.length <= 1) return [...legalCards];

  const bySuit: Record<Suit, Card[]> = { S: [], H: [], D: [], C: [] };
  for (const c of legalCards) {
    bySuit[c.suit].push(c);
  }

  const distinct: Card[] = [];
  for (const suit of SUITS) {
    const list = bySuit[suit];
    if (list.length === 0) continue;
    list.sort((a, b) => a.rank - b.rank); // ascending

    const unplayed = unplayedBySuit[suit];
    distinct.push(list[0]!);
    let prev = list[0]!;
    for (let i = 1; i < list.length; i++) {
      const cur = list[i]!;
      // Check whether any unplayed card NOT in `list` lies strictly between prev and cur
      const separated = unplayed.some(
        (r) =>
          r > prev.rank &&
          r < cur.rank &&
          !list.some((c) => c.rank === r),
      );
      if (separated) {
        distinct.push(cur);
      }
      prev = cur;
    }
  }

  return distinct;
}

function computeRemainingSuitTargets(
  view: SanitizedGameView,
  seat: Seat,
): Record<Suit, number> | null {
  const sheet = view.factSheets?.[seat];
  if (!sheet?.visible || !sheet.suits) return null;

  const tricks = view.completedTricks ?? [];
  if (tricks.length !== view.completedTricksCount) return null;

  const remaining: Record<Suit, number> = { ...sheet.suits };
  for (const t of tricks) {
    for (const p of t.plays) {
      if (p.seat === seat) {
        remaining[p.card.suit] = Math.max(0, remaining[p.card.suit] - 1);
      }
    }
  }
  for (const p of view.currentTrick) {
    if (p.seat === seat) {
      remaining[p.card.suit] = Math.max(0, remaining[p.card.suit] - 1);
    }
  }
  const sum = remaining.S + remaining.H + remaining.D + remaining.C;
  return sum === view.cardCounts[seat] ? remaining : null;
}

function derivePublicViewSeed(view: SanitizedGameView): number {
  let h = (2166136261 ^ view.dealNumber) >>> 0;
  const mix = (n: number): void => {
    h = Math.imul(h ^ (n >>> 0), 16777619) >>> 0;
  };
  const mixCard = (card: Card): void => {
    const suitIdx =
      card.suit === 'S' ? 1 : card.suit === 'H' ? 2 : card.suit === 'D' ? 3 : 4;
    mix((suitIdx << 4) | card.rank);
  };

  mix(view.completedTricksCount);
  for (const card of view.yourHand) {
    mixCard(card);
  }
  if (view.dummyHand) {
    mix(0xff);
    for (const card of view.dummyHand) {
      mixCard(card);
    }
  }
  mix(0xfe);
  for (const play of view.currentTrick) {
    const seatIdx =
      play.seat === 'N' ? 1 : play.seat === 'E' ? 2 : play.seat === 'S' ? 3 : 4;
    mix(seatIdx);
    mixCard(play.card);
  }
  return h || 1;
}

/**
 * Samples `count` full 4-hand worlds consistent with all fair-information
 * observations: viewer's hand, revealed dummy hand, played cards, remaining card
 * counts, known voids, and visible Fact Sheet remaining suit lengths.
 */
function sampleConsistentWorlds(
  view: SanitizedGameView,
  tracker: CardTracker,
  count: number,
): Array<Record<Seat, Card[]>> {
  const knownHands: Partial<Record<Seat, Card[]>> = {};
  if (view.viewerSeat) {
    knownHands[view.viewerSeat] = view.yourHand.map((c) => ({ ...c }));
  }
  if (view.dummySeat && view.dummyRevealed && view.dummyHand) {
    knownHands[view.dummySeat] = view.dummyHand.map((c) => ({ ...c }));
  }

  const unknownSeats = SEATS.filter((s) => !knownHands[s]);
  if (unknownSeats.length === 0) {
    return [
      {
        N: knownHands.N ?? [],
        E: knownHands.E ?? [],
        S: knownHands.S ?? [],
        W: knownHands.W ?? [],
      },
    ];
  }

  // Collect all unseen remaining cards
  const knownKeys = new Set<string>(tracker.playedKeys);
  for (const s of SEATS) {
    const hand = knownHands[s];
    if (hand) {
      for (const c of hand) knownKeys.add(cardKey(c));
    }
  }

  const unseenPool: Card[] = [];
  for (const suit of SUITS) {
    for (const rank of RANKS) {
      const key = `${suit}-${rank}`;
      if (!knownKeys.has(key)) {
        unseenPool.push({ suit, rank });
      }
    }
  }

  // Only handle the standard <= 2 unknown-seat case (always true once dummy is revealed)
  if (unknownSeats.length > 2) {
    return [];
  }

  const seatA = unknownSeats[0]!;
  const seatB = unknownSeats[1];
  const needA = view.cardCounts[seatA];
  const needB = seatB ? view.cardCounts[seatB] : 0;

  if (unseenPool.length !== needA + needB) {
    return [];
  }

  if (!seatB) {
    return [
      {
        N: knownHands.N ?? (seatA === 'N' ? unseenPool : []),
        E: knownHands.E ?? (seatA === 'E' ? unseenPool : []),
        S: knownHands.S ?? (seatA === 'S' ? unseenPool : []),
        W: knownHands.W ?? (seatA === 'W' ? unseenPool : []),
      },
    ];
  }

  const suitTargetsA = computeRemainingSuitTargets(view, seatA);
  const suitTargetsB = suitTargetsA
    ? null
    : computeRemainingSuitTargets(view, seatB);
  const seedBasis = view.seed ?? derivePublicViewSeed(view);
  const baseSeed =
    ((seedBasis ^ (view.completedTricksCount * 2654435761) ^ (view.currentTrick.length * 97)) >>> 0) ||
    1;
  const rand = mulberry32(baseSeed);

  const worlds: Array<Record<Seat, Card[]>> = [];

  for (let w = 0; w < count; w++) {
    // Shuffle unseenPool deterministically
    const shuffled = unseenPool.map((c) => ({ ...c }));
    for (let i = shuffled.length - 1; i > 0; i--) {
      const j = Math.floor(rand() * (i + 1));
      const tmp = shuffled[i]!;
      shuffled[i] = shuffled[j]!;
      shuffled[j] = tmp;
    }

    const handA: Card[] = [];
    const handB: Card[] = [];

    if (suitTargetsA) {
      // Exact Fact-Sheet-consistent distribution per suit for seatA!
      const remA: Record<Suit, number> = { ...suitTargetsA };
      const leftover: Card[] = [];
      for (const card of shuffled) {
        if (remA[card.suit] > 0 && handA.length < needA) {
          handA.push(card);
          remA[card.suit] -= 1;
        } else {
          leftover.push(card);
        }
      }
      for (const card of leftover) {
        if (handA.length < needA) handA.push(card);
        else handB.push(card);
      }
    } else if (suitTargetsB) {
      // Exact Fact-Sheet-consistent distribution per suit for seatB (e.g. Level 8 single reveal)
      const remB: Record<Suit, number> = { ...suitTargetsB };
      const leftover: Card[] = [];
      for (const card of shuffled) {
        if (remB[card.suit] > 0 && handB.length < needB) {
          handB.push(card);
          remB[card.suit] -= 1;
        } else {
          leftover.push(card);
        }
      }
      for (const card of leftover) {
        if (handB.length < needB) handB.push(card);
        else handA.push(card);
      }
    } else {
      // Respect known voids first, then fill flexible cards randomly
      const flexible: Card[] = [];
      for (const card of shuffled) {
        const aVoid = tracker.voidSeats[seatA].has(card.suit);
        const bVoid = tracker.voidSeats[seatB].has(card.suit);
        if (aVoid && !bVoid && handB.length < needB) {
          handB.push(card);
        } else if (bVoid && !aVoid && handA.length < needA) {
          handA.push(card);
        } else {
          flexible.push(card);
        }
      }
      for (const card of flexible) {
        if (handA.length < needA) {
          handA.push(card);
        } else {
          handB.push(card);
        }
      }
    }

    const world: Record<Seat, Card[]> = {
      N: knownHands.N ? knownHands.N.map((c) => ({ ...c })) : [],
      E: knownHands.E ? knownHands.E.map((c) => ({ ...c })) : [],
      S: knownHands.S ? knownHands.S.map((c) => ({ ...c })) : [],
      W: knownHands.W ? knownHands.W.map((c) => ({ ...c })) : [],
    };
    world[seatA] = handA;
    world[seatB] = handB;
    worlds.push(world);
  }

  return worlds;
}

interface SearchContext {
  strain: Strain;
  trumpSuit: Suit | null;
  maxSide: Partnership;
  nodesLeft: number;
}

/**
 * Collects all cards still active in play (in any remaining hand PLUS on the
 * current incomplete trick) so equivalence pruning never collapses two cards
 * separated by a rank already sitting on the current trick!
 */
function computeActiveRanksBySuit(
  hands: Record<Seat, readonly Card[]>,
  trick: readonly TrickPlay[],
): Record<Suit, Rank[]> {
  const active: Record<Suit, Rank[]> = { S: [], H: [], D: [], C: [] };
  for (const s of SEATS) {
    for (const c of hands[s]) {
      active[c.suit].push(c.rank);
    }
  }
  for (const p of trick) {
    active[p.card.suit].push(p.card.rank);
  }
  return active;
}

function orderMovesForSearch(
  moves: readonly Card[],
  trick: readonly TrickPlay[],
  trumpSuit: Suit | null,
): Card[] {
  if (moves.length <= 1) return [...moves];
  if (trick.length === 0) {
    // On lead: try high cards first (more cutoffs)
    return [...moves].sort((a, b) => b.rank - a.rank);
  }
  const leadSuit = trick[0]!.card.suit;
  return [...moves].sort(
    (a, b) =>
      cardStrength(b, leadSuit, trumpSuit) -
      cardStrength(a, leadSuit, trumpSuit),
  );
}

/**
 * Exact alpha-beta minimax returning remaining tricks won by `ctx.maxSide`.
 */
function alphaBeta(
  hands: Record<Seat, Card[]>,
  turn: Seat,
  trick: TrickPlay[],
  alpha: number,
  beta: number,
  ctx: SearchContext,
): number {
  const totalRemainingCards =
    hands.N.length + hands.E.length + hands.S.length + hands.W.length;

  if (totalRemainingCards === 0 && trick.length === 0) {
    return 0;
  }

  if (ctx.nodesLeft <= 0) {
    // Budget exhausted: neutral conservative estimate
    const remTricks = Math.ceil((totalRemainingCards + trick.length) / 4);
    return Math.floor(remTricks / 2);
  }
  ctx.nodesLeft -= 1;

  // Trick finished -> score 1 or 0 and recurse from trick winner
  if (trick.length === 4) {
    const winner = determineTrickWinner(trick, ctx.strain);
    const point = partnershipOf(winner) === ctx.maxSide ? 1 : 0;
    const remTricksAfter = Math.floor(totalRemainingCards / 4);
    if (remTricksAfter === 0) return point;

    // Zero-loss trick-bound cutoffs
    if (point >= beta) return point;
    if (point + remTricksAfter <= alpha) return point + remTricksAfter;

    // Tight bounds shift by `point`
    const sub = alphaBeta(
      hands,
      winner,
      [],
      alpha - point,
      beta - point,
      ctx,
    );
    return point + sub;
  }

  const hand = hands[turn];
  const legal = getLegalCards(hand, trick);
  const activeRanks = computeActiveRanksBySuit(hands, trick);
  const pruned = pruneEquivalentCards(legal, activeRanks);
  const ordered = orderMovesForSearch(pruned, trick, ctx.trumpSuit);

  const isMax = partnershipOf(turn) === ctx.maxSide;
  let best = isMax ? -1 : 100;

  for (const card of ordered) {
    const idx = hand.findIndex((c) => cardEquals(c, card));
    hand.splice(idx, 1);
    trick.push({ seat: turn, card });

    const val = alphaBeta(
      hands,
      nextSeat(turn),
      trick,
      alpha,
      beta,
      ctx,
    );

    trick.pop();
    hand.splice(idx, 0, card);

    if (isMax) {
      if (val > best) best = val;
      if (best > alpha) alpha = best;
      if (alpha >= beta) break;
    } else {
      if (val < best) best = val;
      if (best < beta) beta = best;
      if (alpha >= beta) break;
    }
  }

  return best;
}

/**
 * Runs constrained Monte Carlo + exact Alpha-Beta search during endgames
 * (<= 4 tricks remaining, i.e., Tricks 10–13).
 *
 * Returns the highest-expected-trick legal card, or `null` if not in endgame
 * or if all legal cards are rank-equivalent.
 */
export function chooseEndgameCard(
  view: SanitizedGameView,
  tracker: CardTracker,
  heuristicTieBreaker: Card,
): Card | null {
  if (!view.contract || !view.dummyRevealed) return null;

  const remainingTricks = 13 - view.completedTricksCount;
  if (remainingTricks > ENDGAME_MAX_TRICKS || remainingTricks <= 0) {
    return null;
  }

  if (view.legalCards.length <= 1) return null;

  // Include currentTrick cards so ranks on the table separate legal cards cleanly
  const activeBySuit: Record<Suit, Rank[]> = {
    S: [...tracker.unplayedBySuit.S],
    H: [...tracker.unplayedBySuit.H],
    D: [...tracker.unplayedBySuit.D],
    C: [...tracker.unplayedBySuit.C],
  };
  for (const play of view.currentTrick) {
    activeBySuit[play.card.suit].push(play.card.rank);
  }

  const candidates = pruneEquivalentCards(view.legalCards, activeBySuit);
  if (candidates.length <= 1) return null;

  const strain = view.contract.strain;
  const trumpSuit: Suit | null = strain === 'NT' ? null : strain;
  const maxSide = partnershipOf(view.currentTurn);

  const worlds = sampleConsistentWorlds(view, tracker, SAMPLE_WORLDS);
  if (worlds.length === 0) return null;
  const totals = new Array<number>(candidates.length).fill(0);

  for (const world of worlds) {
    for (let i = 0; i < candidates.length; i++) {
      const card = candidates[i]!;
      const clonedHands: Record<Seat, Card[]> = {
        N: world.N.map((c) => ({ ...c })),
        E: world.E.map((c) => ({ ...c })),
        S: world.S.map((c) => ({ ...c })),
        W: world.W.map((c) => ({ ...c })),
      };
      const hand = clonedHands[view.currentTurn];
      const idx = hand.findIndex((c) => cardEquals(c, card));
      if (idx === -1) continue;
      hand.splice(idx, 1);

      const trick: TrickPlay[] = [
        ...view.currentTrick.map((p) => ({ seat: p.seat, card: { ...p.card } })),
        { seat: view.currentTurn, card: { ...card } },
      ];

      const ctx: SearchContext = {
        strain,
        trumpSuit,
        maxSide,
        nodesLeft: MAX_NODES_PER_WORLD,
      };

      const score = alphaBeta(
        clonedHands,
        nextSeat(view.currentTurn),
        trick,
        0,
        remainingTricks,
        ctx,
      );
      totals[i] = (totals[i] ?? 0) + score;
    }
  }

  let bestScore = -1;
  for (const t of totals) {
    if (t > bestScore) bestScore = t;
  }

  // If the heuristic choice (or an equivalent touching card) achieves the max expected tricks, prefer it
  const heuristicIdx = candidates.findIndex((c) => {
    if (cardEquals(c, heuristicTieBreaker)) return true;
    if (c.suit !== heuristicTieBreaker.suit) return false;
    const lo = Math.min(c.rank, heuristicTieBreaker.rank);
    const hi = Math.max(c.rank, heuristicTieBreaker.rank);
    const separated = activeBySuit[c.suit].some(
      (r) =>
        r > lo &&
        r < hi &&
        !view.legalCards.some((lc) => lc.suit === c.suit && lc.rank === r),
    );
    return !separated;
  });
  if (heuristicIdx !== -1 && totals[heuristicIdx] === bestScore) {
    return heuristicTieBreaker;
  }

  let bestIdx = 0;
  for (let i = 0; i < totals.length; i++) {
    if (totals[i] === bestScore) {
      bestIdx = i;
      break;
    }
  }

  return candidates[bestIdx] ?? null;
}
