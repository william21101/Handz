import { describe, expect, it } from 'vitest';
import {
  ENDGAME_MAX_TRICKS,
  chooseEndgameCard,
  inferAuctionConstraints,
  pruneEquivalentCards,
  sampleConsistentWorlds,
  solveDoubleDummyTricks,
} from '../endgameSearch.js';
import { baselineBot } from '../baselineBot.js';
import { buildCardTracker } from '../cardTracker.js';
import {
  applyBid,
  applyPlayCard,
  calculateHcp,
  cardEquals,
  cardKey,
  controllerOf,
  createDeck,
  createGame,
  determineTrickWinner,
  getLegalCards,
  nextSeat,
  partnershipOf,
  sanitizeViewForSeat,
  shuffleDeck,
} from '../../engine/index.js';
import {
  RANKS,
  SEATS,
  SUITS,
  type BidEntry,
  type Card,
  type CompletedTrick,
  type Partnership,
  type SanitizedGameView,
  type Seat,
  type Strain,
  type Suit,
  type TrickPlay,
} from '../../types.js';

function c(suit: Suit, rank: number): Card {
  return { suit, rank: rank as Card['rank'] };
}

/**
 * Builds completed tricks for all cards NOT in `remainingCards` so that
 * `buildCardTracker` and `sampleConsistentWorlds` see an exact valid card history
 * WITHOUT creating bogus voids for unknown seats E and W.
 */
function buildFakeCompletedTricks(
  remainingCards: readonly Card[],
  tricksCount: number,
  perSeatPlayed?: Partial<Record<Seat, readonly Card[]>>,
): CompletedTrick[] {
  const remKeys = new Set(remainingCards.map(cardKey));
  const assignedKeys = new Set<string>();
  const seatPools: Record<Seat, Card[]> = { N: [], E: [], S: [], W: [] };

  if (perSeatPlayed) {
    for (const s of SEATS) {
      for (const card of perSeatPlayed[s] ?? []) {
        seatPools[s].push(card);
        assignedKeys.add(cardKey(card));
      }
    }
    const unassigned: Card[] = [];
    for (const suit of SUITS) {
      for (const rank of RANKS) {
        const card: Card = { suit, rank };
        const k = cardKey(card);
        if (!remKeys.has(k) && !assignedKeys.has(k)) {
          unassigned.push(card);
        }
      }
    }
    let idx = 0;
    for (const s of SEATS) {
      while (seatPools[s].length < tricksCount && idx < unassigned.length) {
        seatPools[s].push(unassigned[idx++]!);
      }
    }
    // Pair tricks so leader's suit matches E and W whenever possible (avoiding bogus voids)
    const tricks: CompletedTrick[] = [];
    const eRem = [...seatPools.E];
    const wRem = [...seatPools.W];
    const nRem = [...seatPools.N];
    const sRem = [...seatPools.S];
    for (let i = 0; i < tricksCount; i++) {
      const eCard = eRem.shift()!;
      const wIdx = wRem.findIndex((x) => x.suit === eCard.suit);
      const wCard = wIdx >= 0 ? wRem.splice(wIdx, 1)[0]! : wRem.shift()!;
      const sIdx = sRem.findIndex((x) => x.suit === eCard.suit);
      const sCard = sIdx >= 0 ? sRem.splice(sIdx, 1)[0]! : sRem.shift()!;
      const nIdx = nRem.findIndex((x) => x.suit === eCard.suit);
      const nCard = nIdx >= 0 ? nRem.splice(nIdx, 1)[0]! : nRem.shift()!;
      tricks.push({
        index: i,
        leader: 'E',
        winner: 'E',
        plays: [
          { seat: 'E', card: eCard },
          { seat: 'S', card: sCard },
          { seat: 'W', card: wCard },
          { seat: 'N', card: nCard },
        ],
      });
    }
    return tricks;
  }

  // Group all played cards by suit so each trick is same-suit whenever possible
  const bySuit: Record<Suit, Card[]> = { S: [], H: [], D: [], C: [] };
  for (const suit of SUITS) {
    for (const rank of RANKS) {
      const card: Card = { suit, rank };
      if (!remKeys.has(cardKey(card))) {
        bySuit[suit].push(card);
      }
    }
  }

  const tricks: CompletedTrick[] = [];
  // 1. Emit pure 4-of-a-suit tricks (zero voids inferred for anyone!)
  for (const suit of SUITS) {
    while (bySuit[suit].length >= 4 && tricks.length < tricksCount) {
      tricks.push({
        index: tricks.length,
        leader: 'S',
        winner: 'S',
        plays: [
          { seat: 'S', card: bySuit[suit].pop()! },
          { seat: 'W', card: bySuit[suit].pop()! },
          { seat: 'N', card: bySuit[suit].pop()! },
          { seat: 'E', card: bySuit[suit].pop()! },
        ],
      });
    }
  }

  // 2. For leftover <4-per-suit cards, give E and W matching cards of bestSuit
  //    first (with E leading) so known seats N/S absorb any sluffs and unknown
  //    seats E/W never receive accidental bogus voids!
  const leftover: Card[] = [
    ...bySuit.S,
    ...bySuit.H,
    ...bySuit.D,
    ...bySuit.C,
  ];
  while (tricks.length < tricksCount && leftover.length >= 4) {
    const counts: Record<Suit, number> = { S: 0, H: 0, D: 0, C: 0 };
    for (const card of leftover) counts[card.suit]++;
    let bestSuit: Suit = 'S';
    for (const s of SUITS) {
      if (counts[s] > counts[bestSuit]) bestSuit = s;
    }
    const takeSuit = (preferred: Suit): Card => {
      const idx = leftover.findIndex((x) => x.suit === preferred);
      if (idx >= 0) return leftover.splice(idx, 1)[0]!;
      return leftover.pop()!;
    };
    const eCard = takeSuit(bestSuit);
    const wCard = takeSuit(bestSuit);
    const sCard = takeSuit(bestSuit);
    const nCard = takeSuit(bestSuit);
    tricks.push({
      index: tricks.length,
      leader: 'E',
      winner: 'E',
      plays: [
        { seat: 'E', card: eCard },
        { seat: 'S', card: sCard },
        { seat: 'W', card: wCard },
        { seat: 'N', card: nCard },
      ],
    });
  }

  return tricks;
}

function makeEndgameView(
  overrides: Partial<SanitizedGameView>,
): SanitizedGameView {
  return {
    viewerSeat: 'S',
    yourHand: [],
    dummySeat: 'N',
    dummyHand: [],
    allHands: null,
    cardCounts: { N: 4, E: 4, S: 4, W: 4 },
    factSheets: null,
    factSheetsFlipped: false,
    legalCards: [],
    legalBids: [],
    canAct: true,
    activeControlSeat: 'S',
    contract: {
      level: 3,
      strain: 'NT',
      declarer: 'S',
      doubled: 'none',
      vulnerable: false,
    },
    auction: [],
    highestBid: null,
    currentTurn: 'S',
    currentTrick: [],
    lastTrick: null,
    completedTricks: [],
    completedTricksCount: 9,
    dummyRevealed: true,
    nsTricks: 6,
    ewTricks: 3,
    score: null,
    mode: 'bidding',
    level: 10,
    vulnerability: 'none',
    phase: 'playing',
    dealer: 'S',
    dealNumber: 1,
    seed: 123,
    ...overrides,
  };
}

/**
 * Simple, zero-optimization brute-force reference alpha-beta minimax for
 * verifying 100% soundness of the bitboard DDS solver (TT, QuickTricks,
 * null-window binary search, equivalence pruning, and last-trick O(1)).
 */
function bruteForceReferenceMinimax(
  hands: Record<Seat, Card[]>,
  turn: Seat,
  trick: TrickPlay[],
  strain: Strain,
  maxSide: Partnership,
  alpha = 0,
  beta = 13,
): number {
  const total =
    hands.N.length + hands.E.length + hands.S.length + hands.W.length;
  if (total === 0 && trick.length === 0) return 0;

  if (trick.length === 4) {
    const winner = determineTrickWinner(trick, strain);
    const point = partnershipOf(winner) === maxSide ? 1 : 0;
    const remAfter = Math.floor(total / 4);
    if (remAfter === 0) return point;
    return (
      point +
      bruteForceReferenceMinimax(
        hands,
        winner,
        [],
        strain,
        maxSide,
        alpha - point,
        beta - point,
      )
    );
  }

  const hand = hands[turn];
  const legal = getLegalCards(hand, trick);
  const isMax = partnershipOf(turn) === maxSide;
  let best = isMax ? -1 : 100;

  for (const card of legal) {
    const idx = hand.findIndex((x) => cardEquals(x, card));
    hand.splice(idx, 1);
    trick.push({ seat: turn, card });
    const val = bruteForceReferenceMinimax(
      hands,
      nextSeat(turn),
      trick,
      strain,
      maxSide,
      alpha,
      beta,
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

describe('endgameSearch — bitboard DDS, contract scoring & constrained sampling', () => {
  it('pruneEquivalentCards collapses touching ranks while preserving ranks separated by active cards', () => {
    const unplayed: Record<Suit, Card['rank'][]> = {
      S: [14, 13, 12, 10, 9, 4, 3],
      H: [14, 12, 11, 10, 9],
      D: [13, 12, 8],
      C: [],
    };
    // Spades: legal has K(13), Q(12), 4, 3.
    // Between 3 and 4: nothing -> collapse to 3.
    // Between 4 and Q(12): 9, 10 in unplayed -> separated!
    // Between Q(12) and K(13): nothing -> collapse to Q(12).
    const prunedS = pruneEquivalentCards(
      [c('S', 13), c('S', 12), c('S', 4), c('S', 3)],
      unplayed,
    );
    expect(prunedS).toEqual([c('S', 3), c('S', 12)]);

    // Hearts: legal has A(14), J(11), 9; unplayed has Q(12) and 10 -> ALL 3 separated!
    const prunedH = pruneEquivalentCards(
      [c('H', 14), c('H', 11), c('H', 9)],
      unplayed,
    );
    expect(prunedH).toEqual([c('H', 9), c('H', 11), c('H', 14)]);
  });

  it('bitboard DDS matches brute-force minimax 100% exactly across 60 random 3- and 4-trick NT & Trump deals (trick-start & mid-trick)', () => {
    const strains: Strain[] = ['NT', 'S', 'H', 'D', 'C'];
    let verified = 0;

    for (let i = 0; i < 60; i++) {
      const tricks = i < 35 ? 3 : 4;
      const deck = shuffleDeck(createDeck(), 9001 + i * 37);
      const hands: Record<Seat, Card[]> = {
        N: deck.slice(0, tricks),
        E: deck.slice(tricks, tricks * 2),
        S: deck.slice(tricks * 2, tricks * 3),
        W: deck.slice(tricks * 3, tricks * 4),
      };
      const strain = strains[i % strains.length]!;
      const leader = SEATS[i % 4]!;
      const maxSide: Partnership = i % 2 === 0 ? 'NS' : 'EW';

      // Half at trick start, half mid-trick (1, 2, or 3 cards already played)
      const partialPlays = i % 2 === 0 ? 0 : (i % 3) + 1;
      const trick: TrickPlay[] = [];
      let turn: Seat = leader;
      for (let p = 0; p < partialPlays; p++) {
        const legal = getLegalCards(hands[turn], trick);
        const chosen = legal[0]!;
        const idx = hands[turn].findIndex((x) => cardEquals(x, chosen));
        hands[turn].splice(idx, 1);
        trick.push({ seat: turn, card: chosen });
        turn = nextSeat(turn);
      }

      const clonedForRef: Record<Seat, Card[]> = {
        N: [...hands.N],
        E: [...hands.E],
        S: [...hands.S],
        W: [...hands.W],
      };
      const expected = bruteForceReferenceMinimax(
        clonedForRef,
        turn,
        [...trick],
        strain,
        maxSide,
      );
      const actual = solveDoubleDummyTricks(
        hands,
        turn,
        trick,
        strain,
        maxSide,
      );
      expect(actual, `Deal #${i} (${tricks}T, ${strain}, partial=${partialPlays})`).toBe(
        expected,
      );
      verified++;
    }

    expect(verified).toBe(60);
  });

  it('solves exact 5-trick endgame (entry-unblocking / Vienna Coup cash order)', () => {
    // 5 tricks remaining (Trick 9, completedTricksCount = 8), 3NT by South, South on lead.
    // South holds: S-A, S-K, H-2, D-A, C-2 (5 cards)
    // Dummy (N) holds: H-A, H-K, H-Q, D-2, C-3 (5 cards)
    // West holds: S-Q, S-J, C-A, C-K, D-K (5 cards)
    // East holds: H-J, H-10, D-Q, C-Q, C-J (5 cards)
    // Notice!
    // - South has 3 immediate winners in hand (S-A, S-K, D-A) plus entry H-2 to North's H-A, H-K, H-Q!
    // - If South leads H-2 FIRST (before cashing S-A, S-K, D-A):
    //   North wins H-A, H-K, H-Q (3 tricks), then North MUST exit D-2 or C-3 ->
    //   Wait: if North exits D-2, South wins D-A and cashes S-A, S-K! That still wins 5?
    //   Let's make North have NO diamond entry back to South!
    //   Give North: H-A, H-K, H-Q, C-4, C-3 (5 cards) — NO Diamonds, NO Spades!
    //   Give South: S-A, S-K, D-A, H-2, C-2 (5 cards) — 3 hand winners + H-2 entry to dummy!
    //   Wait: if South cashes S-A, S-K, D-A (3 tricks) first, then leads H-2 to North's H-A, H-K ->
    //   WAIT: 5 tricks total!
    //   - South cashes S-A (N pitches C-3), S-K (N pitches C-4), D-A (N pitches H-Q? No! N has 3 Hearts!).
    //   - Better: South has S-A, D-A, H-2, C-2, C-5 (2 hand winners + H-2 entry to dummy's 3 Heart winners = 5/5!).
    //     North (dummy) has H-A, H-K, H-Q, C-3, C-4 (3 Hearts + 2 Club losers).
    //     West has S-K, D-K, C-A, C-K, C-Q.
    //     East has H-J, H-10, H-9, C-J, C-10.
    //   Trace:
    //   - Cash S-A (N pitches C-3) -> 1
    //   - Cash D-A (N pitches C-4) -> 2
    //   - Lead H-2 -> N wins H-A, H-K, H-Q (S pitches C-2, C-5) -> 5/5 tricks!!
    //   - If South leads H-2 FIRST: N wins H-A, H-K, H-Q (3 tricks), then N MUST lead C-3 -> West wins C-A, C-K -> ONLY 3/5 tricks!
    //   - If South leads C-2 or C-5 FIRST: West wins C-A, C-K, C-Q -> ONLY 2/5 tricks!
    //   So ONLY S-A or D-A wins 5/5 tricks (must cash hand winners BEFORE crossing to dummy)!
    const sHand = [c('S', 14), c('D', 14), c('H', 2), c('C', 2), c('C', 5)];
    const nHand = [c('H', 14), c('H', 13), c('H', 12), c('C', 3), c('C', 4)];
    const wHand = [c('S', 13), c('D', 13), c('C', 14), c('C', 13), c('C', 12)];
    const eHand = [c('H', 11), c('H', 10), c('H', 9), c('C', 11), c('C', 10)];

    const allRem = [...sHand, ...nHand, ...wHand, ...eHand];
    const completedTricks = buildFakeCompletedTricks(allRem, 8);

    // Give exact Fact Sheets so East/West suit lengths are known (deterministic world)
    const countS = (hand: Card[]) => ({
      S: hand.filter((x) => x.suit === 'S').length,
      H: hand.filter((x) => x.suit === 'H').length,
      D: hand.filter((x) => x.suit === 'D').length,
      C: hand.filter((x) => x.suit === 'C').length,
    });
    const playedSuits = (seat: Seat) => {
      const r = { S: 0, H: 0, D: 0, C: 0 };
      for (const t of completedTricks) {
        for (const p of t.plays) if (p.seat === seat) r[p.card.suit]++;
      }
      return r;
    };
    const initSheet = (seat: Seat, rem: Card[]) => {
      const ps = playedSuits(seat);
      const rs = countS(rem);
      let playedHcp = 0;
      for (const t of completedTricks) {
        for (const p of t.plays) {
          if (p.seat === seat) playedHcp += calculateHcp([p.card]);
        }
      }
      return {
        suits: {
          S: ps.S + rs.S,
          H: ps.H + rs.H,
          D: ps.D + rs.D,
          C: ps.C + rs.C,
        },
        hcp: playedHcp + calculateHcp(rem),
        visible: true,
        revealedByAction: false,
      };
    };

    const view = makeEndgameView({
      level: 6,
      completedTricksCount: 8,
      completedTricks,
      nsTricks: 4,
      ewTricks: 4, // Need ALL 5 remaining tricks to make 3NT (9)!
      yourHand: sHand,
      dummyHand: nHand,
      legalCards: sHand,
      cardCounts: { N: 5, E: 5, S: 5, W: 5 },
      factSheets: {
        N: initSheet('N', nHand),
        E: initSheet('E', eHand),
        S: initSheet('S', sHand),
        W: initSheet('W', wHand),
      },
    });

    const tracker = buildCardTracker(view);
    // Even if heuristic mistakenly wants to cross with H-2, solver MUST cash S-A or D-A!
    const chosen = chooseEndgameCard(view, tracker, c('H', 2));
    expect(chosen).not.toBeNull();
    expect(
      cardEquals(chosen!, c('S', 14)) || cardEquals(chosen!, c('D', 14)),
    ).toBe(true);

    // Double-check exact double-dummy tricks = 5
    const dd = solveDoubleDummyTricks(
      { N: nHand, E: eHand, S: sHand, W: wHand },
      'S',
      [],
      'NT',
      'NS',
    );
    expect(dd).toBe(5);
  });

  it('solves exact 6-trick endgame on Trick 8 (ENDGAME_MAX_TRICKS = 6) — draws last master trump before running side suit', () => {
    expect(ENDGAME_MAX_TRICKS).toBe(6);

    // 6 tricks remaining (Trick 8, completedTricksCount = 7), 4S by South, South on lead!
    // South holds: S-A (last high trump), H-A, H-K, H-Q, H-J, C-2 (6 cards)
    // Dummy (N) holds: D-A, D-2, C-3, C-4, C-5, C-6 (6 cards)
    // West holds: S-Q (opponent's lone remaining trump!), C-A, C-K, C-Q, D-K, D-Q (6 cards)
    // East holds: H-10, H-9, H-8, D-J, D-10, C-J (6 cards)
    // Notice:
    // - West is VOID in Hearts and holds S-Q!
    // - If South leads H-A FIRST -> West ruffs with S-Q and cashes C-A, C-K -> NS gets only 4/6 tricks!
    // - If South leads S-A FIRST -> pulls West's S-Q! Then South cashes H-A, H-K, H-Q, H-J (dummy pitches losers, keeping D-A) ->
    //   wait: after S-A + 4 Hearts (5 tricks), South leads C-2 -> West wins C-A -> NS gets 5/6!
    //   Wait: give South D-3 instead of C-2 so after S-A + 4 Hearts, South leads D-3 to dummy's D-A -> ALL 6/6 TRICKS!!
    //   Let's check EVERY alternative lead from South:
    //   - Lead S-A: pulls West's S-Q (1), cash H-A,H-K,H-Q,H-J (5), lead D-3 to N's D-A (6) -> **6/6 tricks!!**
    //   - Lead H-A (or any H): West ruffs with S-Q (EW gets 1), West exits C-A -> NS can win AT MOST 5/6 tricks (actually 4/6 because West cashes C-A + C-K if South has no club, wait South has no clubs -> South ruffs C-A? No, South has S-A so South ruffs C-A -> 5/6, still strictly WORSE than 6/6!).
    //   - Lead D-3: N wins D-A, now N must lead a Club -> South ruffs with S-A -> West's S-Q still lives to ruff Hearts! -> AT MOST 5/6!
    //   SO S-A IS THE UNIQUE 6/6 WINNING LEAD IN THIS 6-TRICK ENDGAME!!
    const sHand = [c('S', 14), c('H', 14), c('H', 13), c('H', 12), c('H', 11), c('D', 3)];
    const nHand = [c('D', 14), c('D', 2), c('C', 3), c('C', 4), c('C', 5), c('C', 6)];
    const wHand = [c('S', 12), c('C', 14), c('C', 13), c('C', 12), c('D', 13), c('D', 12)];
    const eHand = [c('H', 10), c('H', 9), c('H', 8), c('D', 11), c('D', 10), c('C', 11)];

    const allRem = [...sHand, ...nHand, ...wHand, ...eHand];
    const completedTricks = buildFakeCompletedTricks(allRem, 7);

    // Exact DD verification
    const dd = solveDoubleDummyTricks(
      { N: nHand, E: eHand, S: sHand, W: wHand },
      'S',
      [],
      'S',
      'NS',
    );
    expect(dd).toBe(6);

    const view = makeEndgameView({
      level: 9,
      contract: { level: 4, strain: 'S', declarer: 'S', doubled: 'none', vulnerable: false },
      completedTricksCount: 7,
      completedTricks,
      nsTricks: 4,
      ewTricks: 3, // Needs all 6 remaining tricks to make 4S (10)!
      yourHand: sHand,
      dummyHand: nHand,
      legalCards: sHand,
      cardCounts: { N: 6, E: 6, S: 6, W: 6 },
    });

    // Make West known void in Hearts and East known void in Spades (and verify no spurious voids!)
    const tracker = buildCardTracker(view);
    expect(tracker.voidSeats.W.size).toBe(0);
    expect(tracker.voidSeats.E.size).toBe(0);
    tracker.voidSeats.W.add('H');
    tracker.voidSeats.E.add('S');

    // Heuristic mistakenly proposes H-A; 6-trick solver MUST find unique S-A!
    const chosen = chooseEndgameCard(view, tracker, c('H', 14));
    expect(chosen).toEqual(c('S', 14));
  });

  it('contract-score objective prioritizes making 3NT safely over a higher-expected-trick risky overtrick finesse, and flips to overtrick once contract is already made', () => {
    // 4 tricks remaining (Trick 10, completedTricksCount = 9), 3NT Vul by South (target = 9).
    // Current trick: South led H-2, West played H-6 -> North (dummy, controlled by South!) plays 3rd seat!
    // Remaining hands after S: H-2 and W: H-6:
    //   S (3 cards): D-A, S-A, C-3
    //   N (4 cards, to play!): H-A, H-Q, D-2, C-2
    //   Unseen 7 cards (W needs 3, E needs 4): H-K, H-10, H-9, H-8, H-7, C-A, D-3
    //   Visible Fact Sheets (suits only, no HCP):
    //     W holds: 3 remaining Hearts (0C, 0D) -> P(W holds H-K) = 3/5 = 60%
    //     E holds: 2 remaining Hearts + 1C + 1D -> P(E holds H-K) = 2/5 = 40%
    // Notice neither W (3H) nor E (2H) can ever drop H-K under H-A!
    // Compare N's two choices (H-A vs H-Q):
    //   1. Play H-A (SAFE):
    //      Wins H-A (1), leads D-2 to D-A (2), cashes S-A (3), loses C-3 to E's C-A ->
    //      EXACTLY 3/4 tricks in 100% of worlds! (Expected raw tricks = 3.00)
    //   2. Play H-Q (RISKY FINESSE):
    //      - When W holds H-K (60%): H-Q wins (1), H-A wins (2), D-A wins (3), S-A wins (4) -> 4/4 tricks!
    //      - When E holds H-K (40%): E wins H-K, cashes C-A, then must yield 2 tricks -> 2/4 tricks!
    //      Expected raw tricks = 0.6*4 + 0.4*2 = 3.20 > 3.00!!
    //   NOW COMPARE EXPECTED `scoreHand` (3NT Vul):
    //   - Scenario A (nsTricks = 6, need 3 more to make 3NT Vul!):
    //     - H-A: 100% makes 9 tricks -> +600.0
    //     - H-Q: 60% makes 10 tricks (+630), 40% goes down 1 (-100) -> +338.0 << +600.0!
    //     -> Bot MUST choose H-A (safety play!) even though H-Q has higher expected tricks!
    //   - Scenario B (nsTricks = 8, contract ALREADY SAFE since even 2/4 tricks makes 10!):
    //     - H-A: 100% makes 11 tricks -> +660.0
    //     - H-Q: 60% makes 12 tricks (+690), 40% makes 10 tricks (+630) -> +666.0 > +660.0!
    //     -> Bot FLIPS to H-Q (going for the 60% overtrick finesse)!
    const sHand = [c('D', 14), c('S', 14), c('C', 3)];
    const nHand = [c('H', 14), c('H', 12), c('D', 2), c('C', 2)];
    const currentTrick: TrickPlay[] = [
      { seat: 'S', card: c('H', 2) },
      { seat: 'W', card: c('H', 6) },
    ];
    const unseen = [
      c('H', 13), c('H', 10), c('H', 9), c('H', 8), c('H', 7),
      c('C', 14), c('D', 3),
    ];
    const completedTricks = buildFakeCompletedTricks(
      [...sHand, ...nHand, ...unseen, c('H', 2), c('H', 6)],
      9,
    );

    const playedSuits = (seat: Seat) => {
      const r = { S: 0, H: 0, D: 0, C: 0 };
      for (const t of completedTricks) {
        for (const p of t.plays) if (p.seat === seat) r[p.card.suit]++;
      }
      for (const p of currentTrick) if (p.seat === seat) r[p.card.suit]++;
      return r;
    };
    const ePlayed = playedSuits('E');
    const wPlayed = playedSuits('W');

    const baseContract = {
      level: 3 as const,
      strain: 'NT' as const,
      declarer: 'S' as const,
      doubled: 'none' as const,
      vulnerable: true,
    };

    const factSheets = {
      N: { suits: null, hcp: null, visible: false, revealedByAction: false },
      S: { suits: null, hcp: null, visible: false, revealedByAction: false },
      W: {
        suits: {
          S: wPlayed.S,
          H: wPlayed.H + 3,
          D: wPlayed.D,
          C: wPlayed.C,
        },
        hcp: null,
        visible: true,
        revealedByAction: false,
      },
      E: {
        suits: {
          S: ePlayed.S,
          H: ePlayed.H + 2,
          D: ePlayed.D + 1,
          C: ePlayed.C + 1,
        },
        hcp: null,
        visible: true,
        revealedByAction: false,
      },
    };

    // Scenario A: nsTricks = 6 (need 3/4 to make 3NT Vul!) -> MUST cash H-A (+600 vs +338)!
    const safetyView = makeEndgameView({
      level: 6,
      vulnerability: 'NS',
      contract: baseContract,
      viewerSeat: 'S',
      currentTurn: 'N', // Declarer S playing dummy N's hand!
      dummySeat: 'N',
      completedTricksCount: 9,
      completedTricks,
      currentTrick,
      nsTricks: 6,
      ewTricks: 3,
      yourHand: sHand,
      dummyHand: nHand,
      legalCards: [c('H', 14), c('H', 12)],
      cardCounts: { N: 4, E: 4, S: 3, W: 3 },
      factSheets,
    });
    const safetyTracker = buildCardTracker(safetyView);
    const safetyPlay = chooseEndgameCard(safetyView, safetyTracker, c('H', 12));
    expect(safetyPlay).toEqual(c('H', 14)); // Safety play H-A guarantees 3NT!

    // Scenario B: EXACT same cards & worlds, EXCEPT nsTricks = 8 (3NT already safe!) -> FLIPS to H-Q!
    const overtrickView = makeEndgameView({
      ...safetyView,
      nsTricks: 8,
      ewTricks: 1,
    });
    const overtrickTracker = buildCardTracker(overtrickView);
    const overtrickPlay = chooseEndgameCard(
      overtrickView,
      overtrickTracker,
      c('H', 14),
    );
    expect(overtrickPlay).toEqual(c('H', 12)); // Overtrick finesse H-Q (+666 > +660)!
  });

  it('respects Fact Sheet remaining HCP (Levels 3–9) to pinpoint unseen honors and choose the winning play', () => {
    // 2 tricks left (Trick 12, completedTricksCount = 11), 3NT by South.
    // Current trick: N led H-2, E played H-3 -> South (3rd seat) holds H-A, H-Q!
    // Remaining cards:
    //   S: H-A, H-Q (2)
    //   N: D-2 (1, after leading H-2)
    //   Unseen (3 cards: E needs 1, W needs 2): H-K (3 HCP), D-5 (0 HCP), C-5 (0 HCP)
    // Notice:
    //   - If E's Fact Sheet says E has 3 remaining HCP (and W has 0 remaining HCP):
    //     E MUST hold H-K! So W has NO H-K -> S MUST finesse H-Q to win 2/2 tricks!
    //   - If E's Fact Sheet says E has 0 remaining HCP (and W has 3 remaining HCP):
    //     W MUST hold H-K! So S MUST play H-A (otherwise W wins H-K and cashes D-5/C-5 -> 0/2)!
    const sHand = [c('H', 14), c('H', 12)];
    const nHand = [c('D', 2)];
    const currentTrick: TrickPlay[] = [
      { seat: 'N', card: c('H', 2) },
      { seat: 'E', card: c('H', 3) },
    ];
    const unseen = [c('H', 13), c('D', 5), c('C', 5)];
    const completedTricks = buildFakeCompletedTricks(
      [...sHand, ...nHand, ...unseen, c('H', 2), c('H', 3)],
      11,
    );

    const playedStats = (seat: Seat) => {
      const suits = { S: 0, H: 0, D: 0, C: 0 };
      let hcp = 0;
      for (const t of completedTricks) {
        for (const p of t.plays) {
          if (p.seat === seat) {
            suits[p.card.suit]++;
            hcp += calculateHcp([p.card]);
          }
        }
      }
      for (const p of currentTrick) {
        if (p.seat === seat) {
          suits[p.card.suit]++;
          hcp += calculateHcp([p.card]);
        }
      }
      return { suits, hcp };
    };
    const eStats = playedStats('E');
    const wStats = playedStats('W');

    // Case 1: East has 3 remaining HCP -> East MUST hold H-K!
    const viewEHasK = makeEndgameView({
      level: 6,
      completedTricksCount: 11,
      completedTricks,
      currentTrick,
      nsTricks: 7,
      ewTricks: 4,
      yourHand: sHand,
      dummyHand: nHand,
      legalCards: sHand,
      cardCounts: { N: 1, E: 1, S: 2, W: 2 },
      factSheets: {
        N: { suits: null, hcp: null, visible: false, revealedByAction: false },
        S: { suits: null, hcp: null, visible: false, revealedByAction: false },
        E: {
          suits: {
            S: eStats.suits.S,
            H: eStats.suits.H + 1,
            D: eStats.suits.D,
            C: eStats.suits.C,
          },
          hcp: eStats.hcp + 3,
          visible: true,
          revealedByAction: false,
        },
        W: {
          suits: {
            S: wStats.suits.S,
            H: wStats.suits.H,
            D: wStats.suits.D + 1,
            C: wStats.suits.C + 1,
          },
          hcp: wStats.hcp + 0,
          visible: true,
          revealedByAction: false,
        },
      },
    });
    const tracker1 = buildCardTracker(viewEHasK);
    const worlds1 = sampleConsistentWorlds(viewEHasK, tracker1, 12);
    expect(worlds1.length).toBeGreaterThan(0);
    for (const w of worlds1) {
      expect(calculateHcp(w.hands.E)).toBe(3);
      expect(calculateHcp(w.hands.W)).toBe(0);
    }
    expect(chooseEndgameCard(viewEHasK, tracker1, c('H', 14))).toEqual(
      c('H', 12),
    );

    // Case 2: Identical suit lengths (give both E and W 1 Heart so suits alone can't tell!),
    // EXCEPT swap HCP so W has 3 remaining HCP (H-K) and E has 0 remaining HCP (H-4)!
    const unseen2 = [c('H', 13), c('H', 4), c('D', 5)];
    const completedTricks2 = buildFakeCompletedTricks(
      [...sHand, ...nHand, ...unseen2, c('H', 2), c('H', 3)],
      11,
    );
    const playedStats2 = (seat: Seat) => {
      const suits = { S: 0, H: 0, D: 0, C: 0 };
      let hcp = 0;
      for (const t of completedTricks2) {
        for (const p of t.plays) {
          if (p.seat === seat) {
            suits[p.card.suit]++;
            hcp += calculateHcp([p.card]);
          }
        }
      }
      for (const p of currentTrick) {
        if (p.seat === seat) {
          suits[p.card.suit]++;
          hcp += calculateHcp([p.card]);
        }
      }
      return { suits, hcp };
    };
    const eStats2 = playedStats2('E');

    // Both E and W have 1 remaining Heart, so suit counts alone give 50/50 for H-K!
    // Fact Sheet HCP breaks the symmetry 100% cleanly!
    const makeSymView = (eRemHcp: number) =>
      makeEndgameView({
        level: 9, // Level 9: even with ONLY East's Fact Sheet revealed!
        completedTricksCount: 11,
        completedTricks: completedTricks2,
        currentTrick,
        nsTricks: 7,
        ewTricks: 4,
        yourHand: sHand,
        dummyHand: nHand,
        legalCards: sHand,
        cardCounts: { N: 1, E: 1, S: 2, W: 2 },
        factSheets: {
          N: { suits: null, hcp: null, visible: false, revealedByAction: false },
          S: { suits: null, hcp: null, visible: false, revealedByAction: false },
          E: {
            suits: {
              S: eStats2.suits.S,
              H: eStats2.suits.H + 1,
              D: eStats2.suits.D,
              C: eStats2.suits.C,
            },
            hcp: eStats2.hcp + eRemHcp,
            visible: true,
            revealedByAction: true,
          },
          W: {
            suits: null,
            hcp: null,
            visible: false,
            revealedByAction: false,
          },
        },
      });

    // When E has 3 remaining HCP -> E holds H-K (W holds H-4, D-5) -> finesse H-Q wins 2/2!
    const viewE3 = makeSymView(3);
    const tE3 = buildCardTracker(viewE3);
    const worldsE3 = sampleConsistentWorlds(viewE3, tE3, 12);
    expect(worldsE3.every((w) => calculateHcp(w.hands.E) === 3)).toBe(true);
    expect(chooseEndgameCard(viewE3, tE3, c('H', 14))).toEqual(c('H', 12));

    // When E has 0 remaining HCP -> W holds H-K (E holds H-4) -> MUST rise H-A!
    const viewE0 = makeSymView(0);
    const tE0 = buildCardTracker(viewE0);
    const worldsE0 = sampleConsistentWorlds(viewE0, tE0, 12);
    expect(worldsE0.every((w) => calculateHcp(w.hands.E) === 0)).toBe(true);
    expect(worldsE0.every((w) => calculateHcp(w.hands.W) === 3)).toBe(true);
    expect(chooseEndgameCard(viewE0, tE0, c('H', 12))).toEqual(c('H', 14));
  });

  it('infers accurate Level 9–10 auction constraints and weights sampled worlds to match bidding', () => {
    // 1. Direct unit checks on inferAuctionConstraints
    const auction1NT: BidEntry[] = [
      { seat: 'W', bid: 'P' },
      { seat: 'N', bid: '1NT' },
      { seat: 'E', bid: '2S' }, // overcall 2S over 1NT -> 5+ Spades, 10-17 HCP
      { seat: 'S', bid: 'P' },
    ];
    const c1 = inferAuctionConstraints(
      makeEndgameView({ level: 10, auction: auction1NT }),
    );
    expect(c1.W.maxHcp).toBeLessThanOrEqual(11);
    expect(c1.N.minHcp).toBe(15);
    expect(c1.N.maxHcp).toBe(17);
    expect(c1.N.minSuitLen.S).toBe(2);
    expect(c1.E.minSuitLen.S).toBeGreaterThanOrEqual(5);

    const auctionTakeout: BidEntry[] = [
      { seat: 'S', bid: '1C' },
      { seat: 'W', bid: 'X' },
      { seat: 'N', bid: 'P' },
      { seat: 'E', bid: '1S' },
    ];
    const c2 = inferAuctionConstraints(
      makeEndgameView({ level: 10, auction: auctionTakeout }),
    );
    expect(c2.S.minHcp).toBe(12);
    expect(c2.S.minSuitLen.C).toBe(3);
    expect(c2.W.minHcp).toBe(12);
    expect(c2.W.maxSuitLen.C).toBeLessThanOrEqual(2);
    expect(c2.W.minSuitLen.S).toBeGreaterThanOrEqual(3);
    expect(c2.W.minSuitLen.H).toBeGreaterThanOrEqual(3);
    expect(c2.E.minSuitLen.S).toBeGreaterThanOrEqual(4);

    const auction2C: BidEntry[] = [
      { seat: 'N', bid: '2C' },
      { seat: 'E', bid: 'P' },
      { seat: 'S', bid: '2D' }, // waiting artificial
      { seat: 'W', bid: 'P' },
      { seat: 'N', bid: '2NT' },
    ];
    const c3 = inferAuctionConstraints(
      makeEndgameView({ level: 10, auction: auction2C }),
    );
    expect(c3.N.minHcp).toBeGreaterThanOrEqual(22);
    expect(c3.N.minSuitLen.C).toBe(0); // 2C is artificial!
    expect(c3.S.minSuitLen.D).toBe(0); // 2D waiting is artificial!

    const auctionStayman: BidEntry[] = [
      { seat: 'S', bid: '1NT' },
      { seat: 'W', bid: 'P' },
      { seat: 'N', bid: '2C' }, // Stayman artificial
      { seat: 'E', bid: 'P' },
      { seat: 'S', bid: '2H' },
    ];
    const c4 = inferAuctionConstraints(
      makeEndgameView({ level: 10, auction: auctionStayman }),
    );
    expect(c4.N.minHcp).toBe(8);
    expect(c4.N.minSuitLen.C).toBe(0); // Stayman is NOT clubs!
    expect(c4.S.minSuitLen.H).toBe(4);

    // 2. End-to-end Level 10 auction-guided finesse:
    // East opened 1NT (15-17 HCP), West passed (<= 11 HCP).
    // East has already played 12 HCP (e.g. S-A, D-A, C-A = 12 HCP);
    // West has already played 0 HCP (all spot cards).
    // Now on Trick 12 (2 tricks left), N led H-2, E played H-3, South holds H-A, H-Q!
    // Unseen 3 cards (E: 1, W: 2): H-K (3 HCP), H-4 (0), D-5 (0).
    // Since East opened 1NT (15-17) and only played 12 HCP so far, East MUST hold H-K (to reach 15 HCP)!
    // So auction weighting puts overwhelming weight on East holding H-K -> South finesses H-Q!
    const sHand = [c('H', 14), c('H', 12)];
    const nHand = [c('D', 2)];
    const currentTrick: TrickPlay[] = [
      { seat: 'N', card: c('H', 2) },
      { seat: 'E', card: c('H', 3) },
    ];
    const unseen = [c('H', 13), c('H', 4), c('D', 5)];
    // Assign East 12 HCP played (S-A, D-A, C-A = 12 HCP) and West 0 HCP played,
    // with IDENTICAL played suit lengths (4S, 1H, 3D, 3C) so zero voids are inferred!
    const ePlayedCards = [
      c('S', 14), c('D', 14), c('C', 14),
      c('S', 2), c('S', 3), c('S', 4),
      c('H', 5),
      c('D', 4), c('D', 6),
      c('C', 2), c('C', 3),
    ];
    const wPlayedCards = [
      c('S', 5), c('S', 6), c('S', 7), c('S', 8),
      c('H', 6),
      c('D', 7), c('D', 8), c('D', 9),
      c('C', 4), c('C', 5), c('C', 6),
    ];
    const completedTricks = buildFakeCompletedTricks(
      [...sHand, ...nHand, ...unseen, c('H', 2), c('H', 3)],
      11,
      { E: ePlayedCards, W: wPlayedCards },
    );

    const auctionView = makeEndgameView({
      level: 10,
      auction: [
        { seat: 'W', bid: 'P' },
        { seat: 'N', bid: 'P' },
        { seat: 'E', bid: '1NT' },
        { seat: 'S', bid: '2H' },
        { seat: 'W', bid: 'P' },
        { seat: 'N', bid: 'P' },
        { seat: 'E', bid: 'P' },
      ],
      contract: { level: 2, strain: 'H', declarer: 'S', doubled: 'none', vulnerable: false },
      completedTricksCount: 11,
      completedTricks,
      currentTrick,
      nsTricks: 6,
      ewTricks: 5, // Need BOTH remaining tricks to make 2H!
      yourHand: sHand,
      dummyHand: nHand,
      legalCards: sHand,
      cardCounts: { N: 1, E: 1, S: 2, W: 2 },
      factSheets: null, // Level 10: NO Fact Sheets!
    });

    const tracker = buildCardTracker(auctionView);
    const worlds = sampleConsistentWorlds(auctionView, tracker, 12);
    const totalWeight = worlds.reduce((acc, w) => acc + w.weight, 0);
    const eHasKWeight = worlds
      .filter((w) => w.hands.E.some((x) => cardEquals(x, c('H', 13))))
      .reduce((acc, w) => acc + w.weight, 0);
    expect(eHasKWeight / totalWeight).toBeGreaterThan(0.9);

    // Even when heuristic tiebreaker suggests H-A, auction-weighted endgame solver finesses H-Q!
    expect(chooseEndgameCard(auctionView, tracker, c('H', 14))).toEqual(
      c('H', 12),
    );
  });

  it('does NOT parse Level 5–8 Fact-Sheet auctions (e.g. L8 E:P S:3NT with S=12 HCP, N=18 HCP) as Level 10 Standard American, and gates Level 9 to pre-reveal bids only', () => {
    // 1. Level 8 Memory Flip: S (12 HCP) opens 3NT opposite N's visible 18-HCP Fact Sheet;
    //    sheets flip hidden after Trick 1. S must NOT be constrained to 25–27 HCP!
    const l8Auction: BidEntry[] = [
      { seat: 'E', bid: 'P' },
      { seat: 'S', bid: '3NT' },
      { seat: 'W', bid: 'P' },
      { seat: 'N', bid: 'P' },
      { seat: 'E', bid: 'P' },
    ];
    for (const lvl of [5, 6, 7, 8] as const) {
      const constraints = inferAuctionConstraints(
        makeEndgameView({
          level: lvl,
          auction: l8Auction,
          factSheetsFlipped: lvl === 8,
          factSheets:
            lvl === 8
              ? {
                  N: { suits: null, hcp: null, visible: false, revealedByAction: false },
                  E: { suits: null, hcp: null, visible: false, revealedByAction: false },
                  S: { suits: null, hcp: null, visible: false, revealedByAction: false },
                  W: { suits: null, hcp: null, visible: false, revealedByAction: false },
                }
              : null,
        }),
      );
      for (const seat of SEATS) {
        expect(constraints[seat].hasInfo).toBe(false);
        expect(constraints[seat].minHcp).toBe(0);
        expect(constraints[seat].maxHcp).toBe(40);
      }
    }

    // 2. Real Level 8 deal repro (seed 777247, dealer E, dealNumber 14):
    //    Play through Trick 7 with baselineBot; at Trick 8 (sheets flipped hidden),
    //    verify S is not falsely constrained to 25–27 HCP and sampled worlds match true remaining HCP!
    let state = createGame({
      mode: 'bidding',
      level: 8,
      dealer: 'E',
      dealNumber: 14,
      seed: 777247,
    });
    let guard = 0;
    while (state.phase === 'bidding' && guard++ < 100) {
      const v = sanitizeViewForSeat(state, state.currentTurn);
      state = applyBid(state, state.currentTurn, baselineBot.chooseBid(v));
    }
    expect(state.phase).toBe('playing');
    expect(calculateHcp(state.initialHands.S)).toBe(12);
    expect(calculateHcp(state.initialHands.N)).toBe(18);
    expect(state.auction.map((a) => `${a.seat}:${a.bid}`)).toEqual([
      'E:P',
      'S:3NT',
      'W:P',
      'N:P',
      'E:P',
    ]);

    while (state.phase === 'playing' && state.completedTricks.length < 7) {
      const ctrl = controllerOf(state.currentTurn, state.contract);
      const v = sanitizeViewForSeat(state, ctrl);
      state = applyPlayCard(state, ctrl, baselineBot.chooseCard(v));
    }

    const viewW = sanitizeViewForSeat(state, 'W');
    expect(viewW.factSheetsFlipped).toBe(true);
    const l8Constraints = inferAuctionConstraints(viewW);
    expect(l8Constraints.S.hasInfo).toBe(false);
    expect(l8Constraints.S.minHcp).toBe(0);
    expect(l8Constraints.S.maxHcp).toBe(40);

    const trueSouthRemHcp = calculateHcp(state.hands.S);
    const trackerW = buildCardTracker(viewW);
    const worlds = sampleConsistentWorlds(viewW, trackerW, 16);
    expect(worlds.length).toBeGreaterThan(0);
    // True remaining HCP must lie comfortably inside sampled range (previously all worlds were [11..15] vs true 7!)
    const hcpValues = worlds.map((w) => calculateHcp(w.hands.S));
    expect(Math.min(...hcpValues)).toBeLessThanOrEqual(trueSouthRemHcp);
    expect(Math.max(...hcpValues)).toBeGreaterThanOrEqual(trueSouthRemHcp);

    // 3. Level 9 (`reveal_action`):
    //    - Post-reveal Fact-Sheet bids (N:R E:P S:3NT) must NOT constrain S to 25–27 HCP.
    const l9PostReveal = inferAuctionConstraints(
      makeEndgameView({
        level: 9,
        auction: [
          { seat: 'N', bid: 'R' },
          { seat: 'E', bid: 'P' },
          { seat: 'S', bid: '3NT' },
          { seat: 'W', bid: 'P' },
          { seat: 'N', bid: 'P' },
          { seat: 'E', bid: 'P' },
        ],
      }),
    );
    expect(l9PostReveal.S.hasInfo).toBe(false);
    expect(l9PostReveal.E.hasInfo).toBe(false);

    //    - Pre-reveal natural opening (S:1S before N:R) IS inferred safely,
    //      while later post-reveal bid (S:4S) and passes are not misread.
    const l9PreReveal = inferAuctionConstraints(
      makeEndgameView({
        level: 9,
        auction: [
          { seat: 'E', bid: 'P' },
          { seat: 'S', bid: '1S' },
          { seat: 'W', bid: 'P' },
          { seat: 'N', bid: 'R' },
          { seat: 'E', bid: 'P' },
          { seat: 'S', bid: '4S' },
          { seat: 'W', bid: 'P' },
          { seat: 'N', bid: 'P' },
          { seat: 'E', bid: 'P' },
        ],
      }),
    );
    expect(l9PreReveal.S.hasInfo).toBe(true);
    expect(l9PreReveal.S.minHcp).toBe(12);
    expect(l9PreReveal.S.maxHcp).toBe(21);
    expect(l9PreReveal.S.minSuitLen.S).toBe(5);
    expect(l9PreReveal.E.hasInfo).toBe(false);
  });

  it('strictly enforces known voids with ZERO void leakage across constrained scenarios', () => {
    // Construct a scenario that triggered the old void-leak bug:
    // 5 tricks remaining (unseen 10 cards: E needs 5, W needs 5).
    // East is known VOID in Spades (3 unseen Spades -> ALL 3 must go to West)
    //   and VOID in Hearts (2 unseen Hearts -> ALL 2 must go to West! West is now FULL: 5/5!).
    // West is known VOID in Diamonds (2 unseen Diamonds -> ALL 2 must go to East).
    // Remaining 3 unseen Clubs are flexible -> MUST ALL go to East (since West is already at 5/5)!
    // In the old code, if flexible/voids weren't strictly partitioned, aVoid cards leaked into East!
    const sHand = [c('S', 14), c('H', 14), c('D', 14), c('C', 14), c('C', 2)];
    const nHand = [c('S', 13), c('H', 13), c('D', 13), c('C', 13), c('C', 3)];
    const unseen = [
      c('S', 12), c('S', 11), c('S', 10), // 3 Spades -> E void -> ALL to W
      c('H', 12), c('H', 11), // 2 Hearts -> E void -> ALL to W (W full!)
      c('D', 12), c('D', 11), // 2 Diamonds -> W void -> ALL to E
      c('C', 12), c('C', 11), c('C', 10), // 3 Clubs -> flexible -> ALL to E!
    ];
    const completedTricks = buildFakeCompletedTricks(
      [...sHand, ...nHand, ...unseen],
      8,
    );

    const view = makeEndgameView({
      level: 9,
      completedTricksCount: 8,
      completedTricks,
      yourHand: sHand,
      dummyHand: nHand,
      legalCards: sHand,
      cardCounts: { N: 5, E: 5, S: 5, W: 5 },
      factSheets: null,
    });
    const tracker = buildCardTracker(view);
    tracker.voidSeats.E.add('S');
    tracker.voidSeats.E.add('H');
    tracker.voidSeats.W.add('D');

    const worlds = sampleConsistentWorlds(view, tracker, 20);
    expect(worlds.length).toBe(1); // Uniquely determined!
    expect(worlds[0]!.hands.E.length).toBe(5);
    expect(worlds[0]!.hands.W.length).toBe(5);
    expect(worlds[0]!.hands.E.some((x) => x.suit === 'S' || x.suit === 'H')).toBe(
      false,
    );
    expect(worlds[0]!.hands.W.some((x) => x.suit === 'D')).toBe(false);

    // Also test partial void constraints across 25 random seeds with flexible cards
    const unseen2 = [
      c('S', 12), c('S', 11), // E void in S -> must go to W
      c('D', 12), c('D', 11), // W void in D -> must go to E
      c('H', 12), c('H', 11), c('H', 10),
      c('C', 12), c('C', 11), c('C', 10),
    ];
    const completedTricks2 = buildFakeCompletedTricks(
      [...sHand, ...nHand, ...unseen2],
      8,
    );
    for (let seed = 1; seed <= 25; seed++) {
      const v2 = makeEndgameView({
        level: 9,
        completedTricksCount: 8,
        completedTricks: completedTricks2,
        yourHand: sHand,
        dummyHand: nHand,
        legalCards: sHand,
        cardCounts: { N: 5, E: 5, S: 5, W: 5 },
        seed: seed * 101,
      });
      const t2 = buildCardTracker(v2);
      t2.voidSeats.E.add('S');
      t2.voidSeats.W.add('D');
      const ws = sampleConsistentWorlds(v2, t2, 16);
      expect(ws.length).toBeGreaterThan(0);
      for (const w of ws) {
        expect(w.hands.E.length).toBe(5);
        expect(w.hands.W.length).toBe(5);
        expect(w.hands.E.some((x) => x.suit === 'S')).toBe(false);
        expect(w.hands.W.some((x) => x.suit === 'D')).toBe(false);
      }
    }
  });

  it('defender contract-score objective cashes the setting trick immediately instead of risking letting 3NT make', () => {
    // 2 tricks left (Trick 12, completedTricksCount = 11), 3NT Vul by South (needs 9 tricks!).
    // NS currently has 8 tricks, EW has 3 tricks -> EW needs ONLY 1 MORE TRICK to SET 3NT Vul (+100 vs -600!!).
    // West (defender, on lead!) holds: S-A (100% cashable setting trick!), D-K (loses if South has D-A, wins 2 if East has D-A!).
    // Dummy (N) holds: C-A, D-2 (2 cards).
    // Unseen 4 cards (E: 2, S: 2): D-A, C-2, S-2, H-2.
    // - If West cashes S-A (SAFE SETTING TRICK!):
    //   - West wins S-A (EW 1 -> NS stuck at 8/9 -> 3NT DOWN 1 -> EW +100 in 100% of worlds!).
    //   - Then West exits D-K -> if E has D-A EW gets 2/2 (+200), if S has D-A EW gets 1/2 (+100).
    //   - ALWAYS sets 3NT!
    // - If West leads D-K instead:
    //   - When South holds D-A (50%): South wins D-A and leads C-2 to dummy's C-A -> NS wins 2/2 (10 tricks! -630 for EW!!).
    //   - When East holds D-A (50%): East wins D-A and returns S-2 to West's S-A -> EW gets 2/2 (+200).
    // Even if heuristic tie-breaker suggests D-K, defender MUST cash S-A to GUARANTEE setting 3NT!
    const wHand = [c('S', 14), c('D', 13)];
    const nHand = [c('C', 14), c('D', 2)];
    const unseen = [c('D', 14), c('C', 2), c('S', 2), c('H', 2)];
    const completedTricks = buildFakeCompletedTricks(
      [...wHand, ...nHand, ...unseen],
      11,
    );

    const defView = makeEndgameView({
      level: 9,
      vulnerability: 'NS',
      contract: {
        level: 3,
        strain: 'NT',
        declarer: 'S',
        doubled: 'none',
        vulnerable: true,
      },
      viewerSeat: 'W',
      currentTurn: 'W',
      dummySeat: 'N',
      completedTricksCount: 11,
      completedTricks,
      currentTrick: [],
      nsTricks: 8,
      ewTricks: 3,
      yourHand: wHand,
      dummyHand: nHand,
      legalCards: wHand,
      cardCounts: { N: 2, E: 2, S: 2, W: 2 },
      factSheets: null,
    });
    const defTracker = buildCardTracker(defView);
    const play = chooseEndgameCard(defView, defTracker, c('D', 13));
    expect(play).toEqual(c('S', 14));
  });

  it('quick-tricks static fallback returns sound high-trick estimate (not remTricks/2) even under extreme node budget exhaustion', () => {
    // 5-trick NT position where South on lead has 5 solid top winners (S-A, S-K, S-Q, H-A, D-A)!
    // Even with nodeBudget = 1 (instant budget exhaustion!), QuickTricks exact lower bound
    // immediately proves 5/5 tricks instead of returning Math.floor(5 / 2) = 2!
    const hands: Record<Seat, Card[]> = {
      S: [c('S', 14), c('S', 13), c('S', 12), c('H', 14), c('D', 14)],
      N: [c('C', 2), c('C', 3), c('C', 4), c('H', 2), c('D', 2)],
      W: [c('S', 11), c('S', 10), c('H', 13), c('D', 13), c('C', 14)],
      E: [c('S', 9), c('S', 8), c('H', 12), c('D', 12), c('C', 13)],
    };
    const tricks = solveDoubleDummyTricks(hands, 'S', [], 'NT', 'NS', 1);
    expect(tricks).toBe(5);
  });

  it('meets tight UX latency guardrails across 30 full Level 10 deals (Tricks 1–7 < 0.25ms avg, Trick 10 < 1.5ms avg, Tricks 8–13 < 2.5ms avg, p95 < 10ms & p99 < 25ms)', () => {
    const trickTotals = new Float64Array(13);
    const trickCounts = new Int32Array(13);
    const lateSamples: number[] = [];

    // Warmup 2 deals so V8 JIT compiles hot bitboard loops before measuring
    for (let w = 0; w < 2; w++) {
      let state = createGame({
        mode: 'bidding',
        level: 10,
        dealNumber: w + 1,
        seed: 5000 + w * 13,
      });
      let guard = 0;
      while (state.phase === 'bidding' && guard++ < 100) {
        const view = sanitizeViewForSeat(state, state.currentTurn);
        state = applyBid(state, state.currentTurn, baselineBot.chooseBid(view));
      }
      while (state.phase === 'playing') {
        const ctrl = controllerOf(state.currentTurn, state.contract);
        const view = sanitizeViewForSeat(state, ctrl);
        state = applyPlayCard(state, ctrl, baselineBot.chooseCard(view));
      }
    }

    let dealsCompleted = 0;
    for (let d = 0; d < 30; d++) {
      let state = createGame({
        mode: 'bidding',
        level: 10,
        dealNumber: d + 1,
        seed: 7000 + d * 29,
      });
      let guard = 0;
      while (state.phase === 'bidding' && guard++ < 100) {
        const view = sanitizeViewForSeat(state, state.currentTurn);
        state = applyBid(state, state.currentTurn, baselineBot.chooseBid(view));
      }
      while (state.phase === 'playing') {
        const trickIdx = state.completedTricks.length;
        const ctrl = controllerOf(state.currentTurn, state.contract);
        const view = sanitizeViewForSeat(state, ctrl);
        const t0 = performance.now();
        const card = baselineBot.chooseCard(view);
        const dt = performance.now() - t0;

        trickTotals[trickIdx]! += dt;
        trickCounts[trickIdx]! += 1;
        if (trickIdx >= 7) {
          lateSamples.push(dt);
        }

        state = applyPlayCard(state, ctrl, card);
      }
      dealsCompleted++;
    }

    expect(dealsCompleted).toBe(30);

    let earlySum = 0;
    let earlyCnt = 0;
    for (let t = 0; t < 7; t++) {
      earlySum += trickTotals[t]!;
      earlyCnt += trickCounts[t]!;
    }
    const earlyAvg = earlySum / earlyCnt;

    let lateSum = 0;
    let lateCnt = 0;
    for (let t = 7; t < 13; t++) {
      lateSum += trickTotals[t]!;
      lateCnt += trickCounts[t]!;
    }
    const lateAvg = lateSum / lateCnt;
    const trick10Avg = trickTotals[9]! / trickCounts[9]!;

    lateSamples.sort((a, b) => a - b);
    const p95Idx = Math.min(
      lateSamples.length - 1,
      Math.floor(lateSamples.length * 0.95),
    );
    const p99Idx = Math.min(
      lateSamples.length - 1,
      Math.floor(lateSamples.length * 0.99),
    );
    const lateP95 = lateSamples[p95Idx]!;
    const lateP99 = lateSamples[p99Idx]!;

    expect(earlyAvg).toBeLessThan(0.25);
    expect(trick10Avg).toBeLessThan(1.5);
    expect(lateAvg).toBeLessThan(2.5);
    expect(lateP95).toBeLessThan(10.0);
    expect(lateP99).toBeLessThan(25.0);
  }, 20000);
});
