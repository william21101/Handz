import {
  RANKS,
  SEATS,
  SUITS,
  type Card,
  type Rank,
  type SanitizedGameView,
  type Seat,
  type Strain,
  type Suit,
} from '../types.js';
import { parseContractBid } from '../engine/auction.js';
import { cardEquals, cardKey } from '../engine/deck.js';
import {
  determineTrickWinner,
  nextSeat,
  partnerOf,
  partnershipOf,
} from '../engine/rules.js';

const SUIT_TIE_PRIORITY: Record<Suit, number> = {
  S: 4,
  H: 3,
  D: 2,
  C: 1,
};

export interface CardTracker {
  playedKeys: Set<string>;
  voidSeats: Record<Seat, Set<Suit>>;
  unplayedBySuit: Record<Suit, Rank[]>;
  unseenBySuit: Record<Suit, Rank[]>;
  partnerFirstLeadSuit: Suit | null;
}

export function cardStrength(
  card: Card,
  leadSuit: Suit,
  trumpSuit: Suit | null,
): number {
  if (trumpSuit !== null && card.suit === trumpSuit) {
    return 100 + card.rank;
  }
  if (card.suit === leadSuit) {
    return card.rank;
  }
  return 0;
}

export function groupBySuit(cards: readonly Card[]): Record<Suit, Card[]> {
  const grouped: Record<Suit, Card[]> = { S: [], H: [], D: [], C: [] };
  for (const card of cards) {
    grouped[card.suit].push(card);
  }
  for (const suit of SUITS) {
    grouped[suit].sort((a, b) => b.rank - a.rank);
  }
  return grouped;
}

export function lowestByRank(cards: readonly Card[]): Card {
  let best = cards[0]!;
  for (let i = 1; i < cards.length; i++) {
    if (cards[i]!.rank < best.rank) best = cards[i]!;
  }
  return best;
}

export function highestByRank(cards: readonly Card[]): Card {
  let best = cards[0]!;
  for (let i = 1; i < cards.length; i++) {
    if (cards[i]!.rank > best.rank) best = cards[i]!;
  }
  return best;
}

/**
 * Builds fair-information card-counting and void-inference state strictly from
 * `SanitizedGameView` (completedTricks, currentTrick, yourHand, dummyHand).
 */
export function buildCardTracker(view: SanitizedGameView): CardTracker {
  const playedKeys = new Set<string>();
  const voidSeats: Record<Seat, Set<Suit>> = {
    N: new Set<Suit>(),
    E: new Set<Suit>(),
    S: new Set<Suit>(),
    W: new Set<Suit>(),
  };

  const partner = partnerOf(view.currentTurn);
  let partnerFirstLeadSuit: Suit | null = null;

  const allTricks = [
    ...(view.completedTricks ?? (view.lastTrick ? [view.lastTrick] : [])),
  ];

  for (const trick of allTricks) {
    const leadSuit = trick.plays[0]?.card.suit;
    if (
      partnerFirstLeadSuit === null &&
      trick.leader === partner &&
      leadSuit
    ) {
      partnerFirstLeadSuit = leadSuit;
    }
    for (const play of trick.plays) {
      playedKeys.add(cardKey(play.card));
      if (leadSuit && play.card.suit !== leadSuit) {
        voidSeats[play.seat].add(leadSuit);
      }
    }
  }

  if (view.currentTrick.length > 0) {
    const leadSuit = view.currentTrick[0]!.card.suit;
    if (
      partnerFirstLeadSuit === null &&
      view.currentTrick[0]!.seat === partner
    ) {
      partnerFirstLeadSuit = leadSuit;
    }
    for (const play of view.currentTrick) {
      playedKeys.add(cardKey(play.card));
      if (play.card.suit !== leadSuit) {
        voidSeats[play.seat].add(leadSuit);
      }
    }
  }

  // Known visible remaining cards (own hand + revealed dummy hand)
  const visibleRemaining = new Set<string>();
  for (const c of view.yourHand) visibleRemaining.add(cardKey(c));
  if (view.dummyRevealed && view.dummyHand) {
    for (const c of view.dummyHand) visibleRemaining.add(cardKey(c));
  }

  const unplayedBySuit: Record<Suit, Rank[]> = { S: [], H: [], D: [], C: [] };
  const unseenBySuit: Record<Suit, Rank[]> = { S: [], H: [], D: [], C: [] };

  for (const suit of SUITS) {
    for (let i = RANKS.length - 1; i >= 0; i--) {
      const rank = RANKS[i]!;
      const key = `${suit}-${rank}`;
      if (!playedKeys.has(key)) {
        unplayedBySuit[suit].push(rank);
        if (!visibleRemaining.has(key)) {
          unseenBySuit[suit].push(rank);
        }
      }
    }
  }

  // Also record voids for seats whose remaining card count is 0
  for (const s of SEATS) {
    if (view.cardCounts[s] === 0) {
      for (const suit of SUITS) voidSeats[s].add(suit);
    }
  }

  return {
    playedKeys,
    voidSeats,
    unplayedBySuit,
    unseenBySuit,
    partnerFirstLeadSuit,
  };
}

/**
 * True if no higher card in `card.suit` remains unseen in opponents' hands
 * (or overall unplayed).
 */
export function isMasterAgainstUnseen(
  card: Card,
  tracker: CardTracker,
): boolean {
  const unseen = tracker.unseenBySuit[card.suit];
  return unseen.length === 0 || card.rank > unseen[0]!;
}

/**
 * True if `card` is the highest remaining unplayed card in its suit anywhere.
 */
export function isAbsoluteMaster(card: Card, tracker: CardTracker): boolean {
  const unplayed = tracker.unplayedBySuit[card.suit];
  return unplayed.length === 0 || card.rank >= unplayed[0]!;
}

/**
 * Given a target winning card in `pool` (same suit), returns the lowest touching
 * equivalent card in `pool` considering unplayed cards (e.g., Q from KQ if both held,
 * or J from QJ when K is already played).
 */
function lowestOfTouchingEquals(
  target: Card,
  pool: readonly Card[],
  tracker: CardTracker,
): Card {
  const sameSuit = pool
    .filter((c) => c.suit === target.suit && c.rank <= target.rank)
    .sort((a, b) => b.rank - a.rank);

  let current = target;
  for (let i = 1; i < sameSuit.length; i++) {
    const lower = sameSuit[i]!;
    // Check if any unplayed card NOT in our pool sits strictly between lower and current
    const hasGap = tracker.unplayedBySuit[target.suit].some(
      (r) =>
        r < current.rank &&
        r > lower.rank &&
        !sameSuit.some((c) => c.rank === r),
    );
    if (!hasGap) {
      current = lower;
    } else {
      break;
    }
  }
  return current;
}

/**
 * Returns top of a 3+ card touching honor sequence (or AK) in `cards` (sorted high-to-low).
 */
function findHonorSequenceLead(
  cards: readonly Card[],
  tracker: CardTracker,
): Card | null {
  if (cards.length < 2) return null;
  // AK -> lead A
  if (cards[0]!.rank === 14 && cards[1]!.rank === 13) {
    return cards[0]!;
  }
  // Touching honor pair with a 3rd nearby card (KQJ, KQT, QJT, QJ9, JT9)
  for (let i = 0; i < cards.length - 1; i++) {
    const a = cards[i]!;
    const b = cards[i + 1]!;
    if (a.rank >= 11 && a.rank <= 13 && a.rank - b.rank === 1) {
      const third = cards[i + 2];
      if (third && b.rank - third.rank <= 2) {
        return a;
      }
      // Also KQ if Ace is already played
      if (a.rank === 13 && isAbsoluteMaster(a, tracker)) {
        return a;
      }
    }
  }
  return null;
}

/**
 * Smart discard: protect masters, trumps, and guarded honors (Kx, Qxx);
 * pitch worthless low spot cards from long weak non-trump suits.
 */
function pickSmartDiscard(
  legalCards: readonly Card[],
  trumpSuit: Suit | null,
  tracker: CardTracker,
): Card {
  const grouped = groupBySuit(legalCards);
  const nonTrump = legalCards.filter((c) => c.suit !== trumpSuit);
  const pool = nonTrump.length > 0 ? nonTrump : legalCards;

  let bestCard = pool[0]!;
  let bestScore = -Infinity;

  for (const card of pool) {
    const suitCards = grouped[card.suit];
    let discardScore = 0;

    // Strongly prefer low cards
    discardScore += (15 - card.rank) * 4;

    // Heavy penalty for discarding a master card
    if (isMasterAgainstUnseen(card, tracker)) {
      discardScore -= 120;
    }

    // Protect guarded honors (Kx -> don't blank the K; Qxx -> don't unguard Q)
    const hasKing = suitCards.some((c) => c.rank === 13);
    const hasQueen = suitCards.some((c) => c.rank === 12);
    if (hasKing && card.rank < 13 && suitCards.length === 2) {
      discardScore -= 45;
    }
    if (hasQueen && card.rank < 12 && suitCards.length <= 3) {
      discardScore -= 25;
    }

    // Prefer discarding from longer suits that don't have top honors
    discardScore += suitCards.length * 3;
    if (suitCards[0]!.rank <= 10) {
      discardScore += 10;
    }

    if (discardScore > bestScore) {
      bestScore = discardScore;
      bestCard = card;
    }
  }

  return bestCard;
}

function getPartnerVisibleHand(view: SanitizedGameView): Card[] | null {
  if (!view.contract || !view.dummyRevealed || !view.dummyHand) return null;
  const turn = view.currentTurn;
  const declarer = view.contract.declarer;
  const dummy = partnerOf(declarer);
  if (turn === declarer) return view.dummyHand;
  if (turn === dummy) return view.yourHand;
  return null;
}

function pickDeclarerLead(
  view: SanitizedGameView,
  legalCards: readonly Card[],
  trumpSuit: Suit | null,
  tracker: CardTracker,
): Card {
  const grouped = groupBySuit(legalCards);
  const oppHand = getPartnerVisibleHand(view) ?? [];
  const oppGrouped = groupBySuit(oppHand);
  const declarer = view.contract!.declarer;
  const oppLeft = nextSeat(declarer);
  const oppRight = partnerOf(oppLeft);

  // 1. Draw trumps when opponents still hold trumps and our side has trump control
  if (trumpSuit !== null && grouped[trumpSuit].length > 0) {
    const unseenTrumps = tracker.unseenBySuit[trumpSuit].length;
    const ourTrumps = grouped[trumpSuit].length + oppGrouped[trumpSuit].length;
    if (unseenTrumps > 0 && ourTrumps >= unseenTrumps) {
      const myTrumps = grouped[trumpSuit];
      const partnerTrumps = oppGrouped[trumpSuit];
      // Cash a master trump if we hold one (e.g., A or K after A played)
      if (isAbsoluteMaster(myTrumps[0]!, tracker)) {
        return myTrumps[0]!;
      }
      // Lead low toward partner's master or tenace (AQ / KJ / K)
      if (
        partnerTrumps.length > 0 &&
        (isAbsoluteMaster(partnerTrumps[0]!, tracker) ||
          partnerTrumps.some((c) => c.rank >= 12))
      ) {
        return lowestByRank(myTrumps);
      }
      // Otherwise lead high honor if touching, or low
      const seq = findHonorSequenceLead(myTrumps, tracker);
      return seq ?? lowestByRank(myTrumps);
    }
  }

  // 2. Ruff losers in the short trump hand (opposite hand is void in side suit & has trumps)
  if (trumpSuit !== null && oppGrouped[trumpSuit].length > 0) {
    for (const suit of SUITS) {
      if (suit === trumpSuit) continue;
      if (grouped[suit].length > 0 && oppGrouped[suit].length === 0) {
        const low = lowestByRank(grouped[suit]);
        if (!isMasterAgainstUnseen(low, tracker)) {
          return low;
        }
      }
    }
  }

  // 3. Cash sure masters in non-trump suits (avoid cashing into a known opponent void with trumps!)
  for (const suit of SUITS) {
    if (suit === trumpSuit) continue;
    const cards = grouped[suit];
    if (cards.length === 0) continue;
    const oppMayRuff =
      trumpSuit !== null &&
      tracker.unseenBySuit[trumpSuit].length > 0 &&
      (tracker.voidSeats[oppLeft].has(suit) ||
        tracker.voidSeats[oppRight].has(suit));
    if (!oppMayRuff && isMasterAgainstUnseen(cards[0]!, tracker)) {
      // Avoid crashing partner's higher honor when partner holds only higher cards in this suit
      const partnerCards = oppGrouped[suit];
      const crashesPartner =
        !isAbsoluteMaster(cards[0]!, tracker) &&
        partnerCards.length > 0 &&
        partnerCards.every((c) => c.rank > cards[0]!.rank) &&
        cards.length > 1;
      return crashesPartner ? lowestByRank(cards) : cards[0]!;
    }
  }

  // 4. Lead low toward a tenace (AQ, KJ, or guarded K) in the opposite hand
  for (const suit of SUITS) {
    if (suit === trumpSuit) continue;
    const myCards = grouped[suit];
    const pCards = oppGrouped[suit];
    if (myCards.length === 0 || pCards.length < 2) continue;
    const hasAQ =
      pCards.some((c) => c.rank === 14) && pCards.some((c) => c.rank === 12);
    const hasKJ =
      pCards.some((c) => c.rank === 13) && pCards.some((c) => c.rank === 11);
    const hasK = pCards.some((c) => c.rank === 13);
    if ((hasAQ || hasKJ || hasK) && !isMasterAgainstUnseen(myCards[0]!, tracker)) {
      return lowestByRank(myCards);
    }
  }

  // 5. Establish longest combined non-trump suit (top of honor sequence or low)
  const nonTrumpSuits = SUITS.filter(
    (s) => s !== trumpSuit && grouped[s].length > 0,
  );
  const candidateSuits =
    nonTrumpSuits.length > 0
      ? nonTrumpSuits
      : SUITS.filter((s) => grouped[s].length > 0);

  let bestSuit = candidateSuits[0]!;
  let bestCombined = grouped[bestSuit].length + oppGrouped[bestSuit].length;
  for (const s of candidateSuits) {
    const combined = grouped[s].length + oppGrouped[s].length;
    if (
      combined > bestCombined ||
      (combined === bestCombined &&
        SUIT_TIE_PRIORITY[s] > SUIT_TIE_PRIORITY[bestSuit])
    ) {
      bestSuit = s;
      bestCombined = combined;
    }
  }

  const bestCards = grouped[bestSuit];
  const seq = findHonorSequenceLead(bestCards, tracker);
  return seq ?? lowestByRank(bestCards);
}

/**
 * Finds the first natural non-trump suit bid by partner in `view.auction`,
 * skipping artificial Level 9 bids (Stayman 2C / 2D denial, strong forcing 2C
 * opening, and 2D waiting response to a strong 2C opening).
 */
function findPartnerBidSuit(
  view: SanitizedGameView,
  trumpSuit: Suit | null,
): Suit | null {
  const me = view.currentTurn;
  const partner = partnerOf(me);
  let sawAnyContractBid = false;
  let firstContractBid: { seat: Seat; level: number; strain?: Strain } | null =
    null;
  let myFirstContractBid: { level: number; strain?: Strain } | null = null;
  let partnerFirstContractBid: { level: number; strain?: Strain } | null = null;
  let partnerRevealed = false;
  let myStayman2C = false;

  for (const entry of view.auction) {
    if (entry.bid === 'R' && entry.seat === partner) {
      partnerRevealed = true;
      continue;
    }
    const parsed = parseContractBid(entry.bid);
    if (!parsed) continue;

    if (entry.seat === partner) {
      let isArtificial = false;
      if (parsed.strain && parsed.strain !== 'NT') {
        // Strong forcing 2C opening (first contract bid in the auction)
        if (!sawAnyContractBid && parsed.level === 2 && parsed.strain === 'C') {
          isArtificial = true;
        }
        // Stayman 2C in response to our 1NT
        if (
          !partnerRevealed &&
          partnerFirstContractBid === null &&
          myFirstContractBid?.level === 1 &&
          myFirstContractBid.strain === 'NT' &&
          parsed.level === 2 &&
          parsed.strain === 'C'
        ) {
          isArtificial = true;
        }
        // Artificial 2D waiting immediately after our strong 2C opening
        if (
          partnerFirstContractBid === null &&
          firstContractBid?.seat === me &&
          firstContractBid.level === 2 &&
          firstContractBid.strain === 'C' &&
          parsed.level === 2 &&
          parsed.strain === 'D'
        ) {
          isArtificial = true;
        }
        // Artificial 2D Stayman denial (partner 1NT -> our 2C -> partner 2D)
        if (
          myStayman2C &&
          partnerFirstContractBid?.level === 1 &&
          partnerFirstContractBid.strain === 'NT' &&
          parsed.level === 2 &&
          parsed.strain === 'D'
        ) {
          isArtificial = true;
        }
      }

      if (
        !isArtificial &&
        parsed.strain &&
        parsed.strain !== 'NT' &&
        parsed.strain !== trumpSuit
      ) {
        return parsed.strain;
      }

      if (partnerFirstContractBid === null) {
        partnerFirstContractBid = parsed;
      }
    } else if (entry.seat === me) {
      if (
        myFirstContractBid === null &&
        partnerFirstContractBid?.level === 1 &&
        partnerFirstContractBid.strain === 'NT' &&
        parsed.level === 2 &&
        parsed.strain === 'C'
      ) {
        myStayman2C = true;
      }
      if (myFirstContractBid === null) {
        myFirstContractBid = parsed;
      }
    }

    if (!sawAnyContractBid) {
      sawAnyContractBid = true;
      firstContractBid = { seat: entry.seat, ...parsed };
    }
  }

  return null;
}

function pickDefenderLead(
  view: SanitizedGameView,
  legalCards: readonly Card[],
  trumpSuit: Suit | null,
  tracker: CardTracker,
): Card {
  const grouped = groupBySuit(legalCards);
  const isOpeningLead = view.completedTricksCount === 0;
  const nonTrumpSuits = SUITS.filter(
    (s) => s !== trumpSuit && grouped[s].length > 0,
  );
  const partnerBidSuit = isOpeningLead
    ? findPartnerBidSuit(view, trumpSuit)
    : null;

  const dummyHand =
    view.dummyRevealed && view.dummyHand ? view.dummyHand : null;
  const dummyMayRuff = (suit: Suit): boolean =>
    trumpSuit !== null &&
    dummyHand !== null &&
    !dummyHand.some((c) => c.suit === suit) &&
    dummyHand.some((c) => c.suit === trumpSuit);

  // 1. Honor sequence lead (AK, KQJ, QJT, JT9) — gold standard in Bridge!
  //    On opening lead, prefer an honor sequence in partner's bid suit.
  //    Mid-hand, skip suits where Dummy is void and still holds trumps.
  if (partnerBidSuit && grouped[partnerBidSuit].length > 0) {
    const partnerSeq = findHonorSequenceLead(grouped[partnerBidSuit], tracker);
    if (partnerSeq) return partnerSeq;
  }
  for (const suit of nonTrumpSuits) {
    if (!isOpeningLead && dummyMayRuff(suit)) continue;
    const seq = findHonorSequenceLead(grouped[suit], tracker);
    if (seq) return seq;
  }

  // 2. Opening lead specifics
  if (isOpeningLead) {
    // Lead partner's natural non-trump bid suit ahead of random singleton / 4th-best leads
    if (partnerBidSuit && grouped[partnerBidSuit].length > 0) {
      const cards = grouped[partnerBidSuit];
      // Against a suit contract, cash the Ace (don't underlead it)
      if (trumpSuit !== null && cards[0]!.rank === 14) {
        return cards[0]!;
      }
      // Singleton or doubleton: lead high (top of doubleton)
      if (cards.length <= 2) {
        return cards[0]!;
      }
      // 3+ cards: top of touching honors (KQ, QJ, JT), else 4th-best (4+) or lowest (3)
      if (cards[0]!.rank >= 11 && cards[0]!.rank - cards[1]!.rank === 1) {
        return cards[0]!;
      }
      return cards.length >= 4 ? cards[3]! : lowestByRank(cards);
    }
    // Singleton non-trump lead against a suit contract when holding 1–3 trumps
    if (
      trumpSuit !== null &&
      grouped[trumpSuit].length >= 1 &&
      grouped[trumpSuit].length <= 3
    ) {
      for (const suit of nonTrumpSuits) {
        if (grouped[suit].length === 1 && grouped[suit][0]!.rank < 14) {
          return grouped[suit][0]!;
        }
      }
    }

    // Longest non-trump suit; against suit contracts, avoid underleading an Ace!
    const safeSuits =
      trumpSuit !== null
        ? nonTrumpSuits.filter((s) => !grouped[s].some((c) => c.rank === 14))
        : nonTrumpSuits;
    const pool = safeSuits.length > 0 ? safeSuits : nonTrumpSuits;
    if (pool.length > 0) {
      let bestSuit = pool[0]!;
      for (const s of pool) {
        if (
          grouped[s].length > grouped[bestSuit].length ||
          (grouped[s].length === grouped[bestSuit].length &&
            SUIT_TIE_PRIORITY[s] > SUIT_TIE_PRIORITY[bestSuit])
        ) {
          bestSuit = s;
        }
      }
      const cards = grouped[bestSuit];
      // If every non-trump suit holds an Ace against a suit contract, cash Ace rather than underleading it
      if (trumpSuit !== null && cards[0]!.rank === 14) {
        return cards[0]!;
      }
      // 4th-best from 4+ card suit, else lowest
      return cards.length >= 4 ? cards[3]! : lowestByRank(cards);
    }
  }

  // 3. Mid-hand defense: cash an absolute master (if not likely ruffed)
  for (const suit of nonTrumpSuits) {
    const top = grouped[suit][0]!;
    if (isAbsoluteMaster(top, tracker) && !dummyMayRuff(suit)) {
      return top;
    }
  }

  // 4. Return partner's opening lead suit if we still hold it (avoiding obvious dummy ruff)
  if (
    tracker.partnerFirstLeadSuit &&
    tracker.partnerFirstLeadSuit !== trumpSuit &&
    grouped[tracker.partnerFirstLeadSuit].length > 0 &&
    !dummyMayRuff(tracker.partnerFirstLeadSuit)
  ) {
    const cards = grouped[tracker.partnerFirstLeadSuit];
    return cards.length <= 2 ? cards[0]! : lowestByRank(cards);
  }

  // 5. Lead through Dummy's strength (when sitting BEFORE dummy: W -> N -> E -> S)
  //    or up to Dummy's weakness (when sitting AFTER dummy: E -> S -> W -> N)
  if (dummyHand && view.dummySeat && nonTrumpSuits.length > 0) {
    const dummyGrouped = groupBySuit(dummyHand);
    const sittingBeforeDummy = nextSeat(view.currentTurn) === view.dummySeat;
    let bestSuit: Suit | null = null;
    let bestScore = -Infinity;

    for (const suit of nonTrumpSuits) {
      const myCards = grouped[suit];
      const dCards = dummyGrouped[suit];
      let score = 0;

      // Never underlead an Ace or lead into a known dummy ruff in a suit contract
      if (trumpSuit !== null && myCards.some((c) => c.rank === 14)) {
        score -= 40;
      }
      if (dummyMayRuff(suit)) {
        score -= 50;
      }
      if (sittingBeforeDummy) {
        // Playing BEFORE dummy (dummy plays 2nd, partner plays 3rd):
        // lead THROUGH dummy's vulnerable honors (K/Q without A)
        if (
          dCards.some((c) => c.rank === 13 || c.rank === 12) &&
          !dCards.some((c) => c.rank === 14)
        ) {
          score += 25;
        }
        if (dCards.length > 0 && dCards[0]!.rank <= 10) {
          score -= 10;
        }
      } else {
        // Playing AFTER dummy (declarer plays 2nd, dummy plays 4th):
        // lead UP TO dummy's weakness (no high honors); avoid leading into dummy's tenaces
        if (dCards.length > 0 && dCards[0]!.rank <= 10) score += 25;
        if (dCards.some((c) => c.rank >= 13)) score -= 15;
      }
      score += myCards.length * 2;

      if (score > bestScore) {
        bestScore = score;
        bestSuit = suit;
      }
    }

    if (bestSuit) {
      const cards = grouped[bestSuit];
      if (trumpSuit !== null && cards[0]!.rank === 14) {
        return cards[0]!;
      }
      return cards.length >= 4 ? cards[3]! : lowestByRank(cards);
    }
  }

  // Fallback: lowest from longest non-trump suit (or any suit)
  const fallbackPool =
    nonTrumpSuits.length > 0
      ? nonTrumpSuits
      : SUITS.filter((s) => grouped[s].length > 0);
  const longest = fallbackPool.sort(
    (a, b) => grouped[b].length - grouped[a].length,
  )[0]!;
  return lowestByRank(grouped[longest]);
}

/**
 * Rich fair-information bridge heuristic for card play (used both standalone
 * for early/mid-game plays and as the fast rollout policy inside lookahead).
 */
export function chooseHeuristicCard(
  view: SanitizedGameView,
  tracker: CardTracker = buildCardTracker(view),
): Card {
  const { legalCards, currentTrick, contract, currentTurn } = view;

  if (legalCards.length === 0) {
    throw new Error('chooseHeuristicCard called with no legal cards');
  }
  if (legalCards.length === 1) {
    return { suit: legalCards[0]!.suit, rank: legalCards[0]!.rank };
  }

  const strain: Strain = contract ? contract.strain : 'NT';
  const trumpSuit: Suit | null = strain === 'NT' ? null : strain;
  const isDeclarerSide =
    contract !== null &&
    partnershipOf(currentTurn) === partnershipOf(contract.declarer);

  // -------------------------------------------------------------------------
  // Leading to a trick (position 1)
  // -------------------------------------------------------------------------
  if (currentTrick.length === 0) {
    const lead = isDeclarerSide
      ? pickDeclarerLead(view, legalCards, trumpSuit, tracker)
      : pickDefenderLead(view, legalCards, trumpSuit, tracker);
    return legalCards.find((c) => cardEquals(c, lead)) ?? legalCards[0]!;
  }

  const leadSuit = currentTrick[0]!.card.suit;
  const currentWinnerSeat = determineTrickWinner(currentTrick, strain);
  const currentWinnerPlay = currentTrick.find(
    (p) => p.seat === currentWinnerSeat,
  )!;
  const winningStrength = cardStrength(
    currentWinnerPlay.card,
    leadSuit,
    trumpSuit,
  );
  const partnerWinning =
    partnershipOf(currentWinnerSeat) === partnershipOf(currentTurn);
  const followingSuit = legalCards.every((c) => c.suit === leadSuit);
  const position = currentTrick.length + 1; // 2, 3, or 4

  let chosen: Card;

  if (followingSuit) {
    const winners = legalCards
      .filter((c) => cardStrength(c, leadSuit, trumpSuit) > winningStrength)
      .sort((a, b) => a.rank - b.rank);

    if (position === 2) {
      // SECOND HAND: cover an honor with an honor, else second hand low!
      const ledCard = currentTrick[0]!.card;
      if (ledCard.rank >= 11 && ledCard.rank <= 13 && winners.length > 0) {
        // Cover Q/K/J with lowest higher honor (e.g., K over Q, A over K)
        const cover = winners.find((c) => c.rank >= 12);
        chosen = cover
          ? lowestOfTouchingEquals(cover, legalCards, tracker)
          : lowestByRank(legalCards);
      } else {
        chosen = lowestByRank(legalCards);
      }
    } else if (position === 3) {
      // THIRD HAND: duck if partner already holds a master or high card; else third hand high (lowest of equals) or finesse!
      const partnerMaster =
        partnerWinning &&
        (isAbsoluteMaster(currentWinnerPlay.card, tracker) ||
          currentWinnerPlay.card.rank >= 12);

      if (partnerMaster || winners.length === 0) {
        chosen = lowestByRank(legalCards);
      } else {
        // Classic Declarer/Dummy finesse: holding AQ (with K still unseen), play Q on a low lead!
        const hasAce = legalCards.some((c) => c.rank === 14);
        const hasQueen = legalCards.some((c) => c.rank === 12);
        const kingUnseen = tracker.unseenBySuit[leadSuit].includes(13);
        if (
          hasAce &&
          hasQueen &&
          kingUnseen &&
          currentWinnerPlay.card.rank < 12
        ) {
          chosen = legalCards.find((c) => c.rank === 12)!;
        } else {
          // Play highest winner (using lowest of touching equals: e.g., Q from KQ)
          const topWinner = winners[winners.length - 1]!;
          chosen = lowestOfTouchingEquals(topWinner, winners, tracker);
        }
      }
    } else {
      // FOURTH HAND: duck if partner winning; else win as cheaply as possible
      if (partnerWinning || winners.length === 0) {
        chosen = lowestByRank(legalCards);
      } else {
        chosen = lowestOfTouchingEquals(winners[0]!, winners, tracker);
      }
    }
  } else {
    // VOID IN LEAD SUIT
    const winningTrumps =
      trumpSuit !== null
        ? legalCards
            .filter(
              (c) =>
                c.suit === trumpSuit &&
                cardStrength(c, leadSuit, trumpSuit) > winningStrength,
            )
            .sort((a, b) => a.rank - b.rank)
        : [];

    const partnerSafe =
      partnerWinning &&
      (position === 4 ||
        isAbsoluteMaster(currentWinnerPlay.card, tracker) ||
        currentWinnerPlay.card.suit === trumpSuit ||
        currentWinnerPlay.card.rank >= 13);

    if (!partnerSafe && winningTrumps.length > 0) {
      // Ruff / overruff cheaply with lowest winning trump
      chosen = winningTrumps[0]!;
    } else {
      chosen = pickSmartDiscard(legalCards, trumpSuit, tracker);
    }
  }

  const validated =
    legalCards.find((c) => cardEquals(c, chosen)) ?? legalCards[0]!;
  return { suit: validated.suit, rank: validated.rank };
}
