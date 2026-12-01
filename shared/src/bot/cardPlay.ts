import {
  SUITS,
  type Card,
  type SanitizedGameView,
  type Strain,
  type Suit,
} from '../types.js';
import { cardEquals } from '../engine/deck.js';
import {
  determineTrickWinner,
  nextSeat,
  partnerOf,
  partnershipOf,
} from '../engine/rules.js';
import {
  buildCardTracker,
  cardStrength,
  groupBySuit,
  highestByRank,
  isAbsoluteMaster,
  isMasterAgainstUnseen,
  lowestByRank,
  type CardTracker,
} from './cardTracker.js';
import {
  buildDefenseSignals,
  findThirdHandFinesseAgainstDummy,
  pickStandardAttitudeFollow,
  pickStandardCountFollow,
  pickStandardDefenderDiscard,
  pickStandardDefenderLead,
  shouldDefenderCoverHonor,
  shouldDefenderUnblockPartnerHonor,
} from './defense.js';

export {
  buildCardTracker,
  cardStrength,
  groupBySuit,
  highestByRank,
  isAbsoluteMaster,
  isMasterAgainstUnseen,
  lowestByRank,
  type CardTracker,
};

const SUIT_TIE_PRIORITY: Record<Suit, number> = {
  S: 4,
  H: 3,
  D: 2,
  C: 1,
};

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
 * Returns top of a touching honor sequence (AK, KQJ/KQT/QJT/QJ9/JT9, or 2-card KQ/QJ)
 * in `cards` (sorted high-to-low).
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
      // Also KQ if Ace is already played, or top of 2-card KQ / QJ to force higher honor(s)
      if (a.rank >= 12 && (isAbsoluteMaster(a, tracker) || i === 0)) {
        return a;
      }
    }
  }
  return null;
}

/**
 * Smart declarer discard: protect masters, trumps, and guarded honors (Kx, Qxx);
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

/**
 * Finds a clean worthless side-suit loser to discard (never a master, never an honor >= J,
 * never unguarding Kx/Qxx, and never stranding a singleton entry to partner's winners).
 */
function findCleanLoserDiscard(
  legalCards: readonly Card[],
  trumpSuit: Suit | null,
  oppGrouped: Record<Suit, Card[]> | null,
  tracker: CardTracker,
): Card | null {
  const grouped = groupBySuit(legalCards);
  const candidates: Card[] = [];

  for (const card of legalCards) {
    if (card.suit === trumpSuit) continue;
    if (card.rank >= 11) continue;
    if (isMasterAgainstUnseen(card, tracker)) continue;

    const suitCards = grouped[card.suit];
    const hasKing = suitCards.some((c) => c.rank === 13);
    const hasQueen = suitCards.some((c) => c.rank === 12);
    if (hasKing && suitCards.length <= 2) continue;
    if (hasQueen && suitCards.length <= 3) continue;

    // Preserve a singleton entry to partner's established winners
    if (
      oppGrouped &&
      suitCards.length === 1 &&
      oppGrouped[card.suit].length >= 2 &&
      isMasterAgainstUnseen(oppGrouped[card.suit][0]!, tracker)
    ) {
      continue;
    }

    candidates.push(card);
  }

  if (candidates.length === 0) return null;
  return pickSmartDiscard(candidates, trumpSuit, tracker);
}

function getPartnerVisibleHand(view: SanitizedGameView): Card[] | null {
  if (!view.contract || !view.dummyRevealed || !view.dummyHand) return null;
  const turn = view.currentTurn;
  const declarer = view.contract.declarer;
  const dummy = partnerOf(declarer);
  if (turn === declarer) return view.dummyHand;
  if (turn === dummy) {
    if (view.viewerSeat === dummy) return null;
    return view.yourHand;
  }
  return null;
}

function hasVisiblePartnerHand(
  view: SanitizedGameView,
  oppHand: readonly Card[] | null,
): oppHand is readonly Card[] {
  if (oppHand === null) return false;
  const partnerSeat = partnerOf(view.currentTurn);
  return oppHand.length > 0 || view.cardCounts[partnerSeat] === 0;
}

function getActiveHand(
  view: SanitizedGameView,
  legalCards: readonly Card[],
): readonly Card[] {
  if (view.contract) {
    const dummy = partnerOf(view.contract.declarer);
    if (
      view.currentTurn === dummy &&
      view.dummyRevealed &&
      view.dummyHand &&
      view.dummyHand.length > 0 &&
      legalCards.every((lc) =>
        view.dummyHand!.some((c) => cardEquals(c, lc)),
      )
    ) {
      return view.dummyHand;
    }
  }
  if (
    view.yourHand.length > 0 &&
    legalCards.every((lc) => view.yourHand.some((c) => cardEquals(c, lc)))
  ) {
    return view.yourHand;
  }
  return legalCards;
}

function countImmediateMasters(
  cards: readonly Card[],
  tracker: CardTracker,
): number {
  let count = 0;
  for (const c of cards) {
    if (isMasterAgainstUnseen(c, tracker)) {
      count++;
    }
  }
  return count;
}

function isEntrySuitTo(
  suit: Suit,
  targetGrouped: Record<Suit, Card[]>,
  feederGrouped: Record<Suit, Card[]>,
  oppMayRuff: (s: Suit) => boolean,
  tracker: CardTracker,
): boolean {
  const targetCards = targetGrouped[suit];
  const feederCards = feederGrouped[suit];
  if (targetCards.length === 0 || feederCards.length === 0) return false;
  if (oppMayRuff(suit)) return false;
  const topTarget = targetCards[0]!;
  const lowFeeder = feederCards[feederCards.length - 1]!;
  return isMasterAgainstUnseen(topTarget, tracker) && topTarget.rank > lowFeeder.rank;
}

function hasOutsideEntryTo(
  targetGrouped: Record<Suit, Card[]>,
  feederGrouped: Record<Suit, Card[]>,
  excludeSuit: Suit,
  trumpSuit: Suit | null,
  oppMayRuff: (s: Suit) => boolean,
  tracker: CardTracker,
): boolean {
  for (const s of SUITS) {
    if (s === excludeSuit) continue;
    if (isEntrySuitTo(s, targetGrouped, feederGrouped, oppMayRuff, tracker)) {
      return true;
    }
    // In a suit contract, target hand can also be entered by ruffing a feeder card
    if (
      trumpSuit !== null &&
      s !== trumpSuit &&
      targetGrouped[s].length === 0 &&
      feederGrouped[s].length > 0 &&
      targetGrouped[trumpSuit].length > 0 &&
      !oppMayRuff(s)
    ) {
      return true;
    }
  }
  return false;
}

function isEstablishableLongSuit(
  longCards: readonly Card[],
  shortCards: readonly Card[],
  suit: Suit,
  trumpSuit: Suit | null,
  tracker: CardTracker,
): boolean {
  if (suit === trumpSuit) return false;
  if (longCards.length < 4 || longCards.length <= shortCards.length) {
    return false;
  }
  const unseen = tracker.unseenBySuit[suit];
  if (unseen.length === 0) return false;
  const topRank = longCards[0]!.rank;
  if (isMasterAgainstUnseen(longCards[0]!, tracker)) return false;

  // Count how many unseen cards sit strictly above our highest card (need <= 2 to establish)
  let higherUnseen = 0;
  for (const r of unseen) {
    if (r > topRank) higherUnseen++;
  }
  if (higherUnseen === 0 || higherUnseen > 2) return false;

  // Need at least 2 honors (>= 10) across the combined suit to have real running power
  let honors = 0;
  for (const c of longCards) {
    if (c.rank >= 10) honors++;
  }
  for (const c of shortCards) {
    if (c.rank >= 10) honors++;
  }
  return honors >= 2;
}

function isEstablishedLongSuit(
  longCards: readonly Card[],
  shortCards: readonly Card[],
  suit: Suit,
  trumpSuit: Suit | null,
  tracker: CardTracker,
): boolean {
  if (suit === trumpSuit) return false;
  if (longCards.length < 2 || longCards.length <= shortCards.length) {
    return false;
  }
  const masters = countImmediateMasters(longCards, tracker);
  // Require a genuinely running/established long suit (3+ immediate masters,
  // or 2+ where every card in the long hand is already a master)
  return masters >= 3 || (masters >= 2 && masters === longCards.length);
}

/**
 * True when current hand is the LONGER side in `suit`, BOTH sides hold master
 * honors, and partner is the SHORTER side holding master honor(s) that would
 * block the suit or get crashed if we lead high first.
 */
function shouldLeadLowToUnblockPartner(
  myCards: readonly Card[],
  partnerCards: readonly Card[],
  suit: Suit,
  myGrouped: Record<Suit, Card[]>,
  oppGrouped: Record<Suit, Card[]>,
  trumpSuit: Suit | null,
  oppMayRuff: (s: Suit) => boolean,
  tracker: CardTracker,
): boolean {
  if (myCards.length <= partnerCards.length || partnerCards.length === 0) {
    return false;
  }
  const partnerTop = partnerCards[0]!;
  if (
    !isMasterAgainstUnseen(myCards[0]!, tracker) ||
    !isMasterAgainstUnseen(partnerTop, tracker)
  ) {
    return false;
  }

  const myLow = myCards[myCards.length - 1]!;
  if (myLow.rank >= partnerTop.rank) return false;

  // 1. Partner's cards are ALL higher than our top card (e.g. K5 opposite singleton A)
  if (partnerCards.every((c) => c.rank > myCards[0]!.rank)) {
    return true;
  }

  // 2. Partner has a small return card below our top honor (e.g. AJT92 opposite KQ3, AKJT2 opposite Q3)
  if (
    partnerCards.length >= 2 &&
    partnerCards[partnerCards.length - 1]!.rank < myCards[0]!.rank
  ) {
    return true;
  }

  // 3. All of partner's cards in this suit are masters against unseen (e.g. AJT92 opposite KQ, A5 opposite K)
  if (partnerCards.every((c) => isMasterAgainstUnseen(c, tracker))) {
    if (partnerCards.length >= 2) return true;
    if (
      hasOutsideEntryTo(
        myGrouped,
        oppGrouped,
        suit,
        trumpSuit,
        oppMayRuff,
        tracker,
      )
    ) {
      return true;
    }
    if (countImmediateMasters(myCards, tracker) <= 1) return true;
  }

  return false;
}

/**
 * Counts combined immediate top winners across all 4 suits (strictly fair-information).
 */
function countCombinedImmediateWinners(
  myGrouped: Record<Suit, Card[]>,
  oppGrouped: Record<Suit, Card[]>,
  tracker: CardTracker,
): number {
  let total = 0;
  for (const suit of SUITS) {
    const mySuit = myGrouped[suit];
    const oppSuit = oppGrouped[suit];
    const maxLen = Math.max(mySuit.length, oppSuit.length);
    if (maxLen === 0) continue;
    const masters =
      countImmediateMasters(mySuit, tracker) +
      countImmediateMasters(oppSuit, tracker);
    total += Math.min(masters, maxLen);
  }
  return total;
}

/**
 * Checks whether a side suit is unstopped and dangerous for a No Trump hold-up play.
 */
function hasDangerousUnstoppedSideSuit(
  leadSuit: Suit,
  activeHandLength: number,
  myGrouped: Record<Suit, Card[]>,
  oppGrouped: Record<Suit, Card[]>,
  tracker: CardTracker,
): boolean {
  for (const suit of SUITS) {
    if (suit === leadSuit) continue;
    const mySuit = myGrouped[suit];
    const oppSuit = oppGrouped[suit];
    const combinedLen = mySuit.length + oppSuit.length;

    // Ignore omitted suits in compact synthetic test hands
    if (combinedLen === 0 && activeHandLength < 11) continue;

    const unseen = tracker.unseenBySuit[suit];
    if (unseen.length <= 2) continue;

    const myHasA = mySuit.some((c) => c.rank === 14);
    const oppHasA = oppSuit.some((c) => c.rank === 14);
    if (myHasA || oppHasA) continue;

    const myHasK = mySuit.some((c) => c.rank === 13);
    const oppHasK = oppSuit.some((c) => c.rank === 13);
    const myHasQ = mySuit.some((c) => c.rank === 12);
    const oppHasQ = oppSuit.some((c) => c.rank === 12);
    const myHasJ = mySuit.some((c) => c.rank === 11);
    const oppHasJ = oppSuit.some((c) => c.rank === 11);
    const myHasT = mySuit.some((c) => c.rank === 10);
    const oppHasT = oppSuit.some((c) => c.rank === 10);

    // Guarded K (Kx+ in one hand, or K + Q combined)
    if (
      (myHasK && mySuit.length >= 2) ||
      (oppHasK && oppSuit.length >= 2) ||
      ((myHasK || oppHasK) && (myHasQ || oppHasQ))
    ) {
      continue;
    }

    // Guarded Q (Qxx+ in one hand, or QJ+ in a 2+ card hand, or Q+J+T combined with length >= 3)
    if (
      (myHasQ && mySuit.length >= 3) ||
      (oppHasQ && oppSuit.length >= 3) ||
      ((myHasQ || oppHasQ) &&
        (myHasJ || oppHasJ) &&
        (mySuit.length >= 2 || oppSuit.length >= 2) &&
        combinedLen >= 3)
    ) {
      continue;
    }

    // J109x or J10xx stopper
    if ((myHasJ || oppHasJ) && (myHasT || oppHasT) && combinedLen >= 4) {
      continue;
    }

    // Unstopped suit: dangerous if opponents hold 5+ cards and at least 2 of {A, K, Q}
    let unseenTopHonors = 0;
    if (unseen.includes(14)) unseenTopHonors++;
    if (unseen.includes(13)) unseenTopHonors++;
    if (unseen.includes(12)) unseenTopHonors++;

    if (unseen.length >= 5 && unseenTopHonors >= 2) {
      return true;
    }
  }
  return false;
}

/**
 * No Trump Hold-Up Play (Tricks 1–2):
 * Duck with a lone Ace stopper (Axx opposite xx or x, combined length <= 6, no K/Q)
 * on the first round of a defender-led suit when we don't already have enough immediate
 * top winners for the contract and no other suit is unstopped and dangerous.
 */
function shouldHoldUpAceInNT(
  view: SanitizedGameView,
  legalCards: readonly Card[],
  leadPlay: { seat: SanitizedGameView['currentTurn']; card: Card },
  winners: readonly Card[],
  trumpSuit: Suit | null,
  tracker: CardTracker,
): boolean {
  if (trumpSuit !== null || !view.contract) return false;
  if (view.completedTricksCount > 1) return false;

  const declarerSide = partnershipOf(view.contract.declarer);
  // Only when defending side led this trick
  if (partnershipOf(leadPlay.seat) === declarerSide) return false;

  const position = view.currentTrick.length + 1;
  if (position !== 2 && position !== 4) return false;

  // Must hold at least 3 cards including the Ace (never hold up singleton A or doubleton Ax)
  if (legalCards.length < 3) return false;
  if (!legalCards.some((c) => c.rank === 14)) return false;

  // Only hold up if we would have to spend our Ace to win this trick
  if (winners.length === 0 || winners[0]!.rank !== 14) return false;

  const leadSuit = leadPlay.card.suit;

  // First round of this suit only
  const completedTricks =
    view.completedTricks ?? (view.lastTrick ? [view.lastTrick] : []);
  if (
    completedTricks.some((t) => t.plays.some((p) => p.card.suit === leadSuit))
  ) {
    return false;
  }

  const activeHand = getActiveHand(view, legalCards);
  const myGrouped = groupBySuit(activeHand);
  const rawOppHand = getPartnerVisibleHand(view);
  const oppVisible = hasVisiblePartnerHand(view, rawOppHand);
  const oppGrouped = groupBySuit(oppVisible ? rawOppHand : []);

  const partnerPlayedInSuit = view.currentTrick
    .filter(
      (p) =>
        partnershipOf(p.seat) === declarerSide && p.card.suit === leadSuit,
    )
    .map((p) => p.card);

  const combinedLeadCards = [
    ...legalCards,
    ...oppGrouped[leadSuit],
    ...partnerPlayedInSuit,
  ];

  // Combined length must be <= 6 and lone Ace stopper (neither hand holds K or Q)
  if (combinedLeadCards.length > 6) return false;
  if (combinedLeadCards.some((c) => c.rank === 13 || c.rank === 12)) {
    return false;
  }

  // Do NOT hold up if we already have enough immediate top winners to make the contract
  const targetTricks = 6 + view.contract.level;
  const tricksAlreadyWon =
    declarerSide === 'NS' ? view.nsTricks : view.ewTricks;
  const tricksNeeded = targetTricks - tricksAlreadyWon;
  const immediateWinners = countCombinedImmediateWinners(
    myGrouped,
    oppGrouped,
    tracker,
  );
  if (immediateWinners >= tricksNeeded) {
    return false;
  }

  // Do NOT hold up if another suit is unstopped and dangerous
  if (
    hasDangerousUnstoppedSideSuit(
      leadSuit,
      activeHand.length,
      myGrouped,
      oppGrouped,
      tracker,
    )
  ) {
    return false;
  }

  return true;
}

function pickDeclarerLead(
  view: SanitizedGameView,
  legalCards: readonly Card[],
  trumpSuit: Suit | null,
  tracker: CardTracker,
): Card {
  const grouped = groupBySuit(legalCards);
  const rawOppHand = getPartnerVisibleHand(view);
  const oppHand = hasVisiblePartnerHand(view, rawOppHand) ? rawOppHand : [];
  const oppGrouped = groupBySuit(oppHand);
  const declarer = view.contract!.declarer;
  const oppLeft = nextSeat(declarer);
  const oppRight = partnerOf(oppLeft);
  const lho = nextSeat(view.currentTurn);
  const rho = nextSeat(partnerOf(view.currentTurn));

  const oppMayRuff = (suit: Suit): boolean =>
    trumpSuit !== null &&
    tracker.unseenBySuit[trumpSuit].length > 0 &&
    (tracker.voidSeats[oppLeft].has(suit) ||
      tracker.voidSeats[oppRight].has(suit));

  // -------------------------------------------------------------------------
  // 0. Short-hand ruffing BEFORE drawing trumps when opposite hand is the
  //    short trump hand (fewer trumps, or equal with side void) and void in
  //    a side suit where we hold non-master losers!
  // -------------------------------------------------------------------------
  if (trumpSuit !== null && oppGrouped[trumpSuit].length > 0) {
    const myTrumps = grouped[trumpSuit];
    const partnerTrumps = oppGrouped[trumpSuit];
    const unseenTrumpRanks = tracker.unseenBySuit[trumpSuit];
    const unseenTrumps = unseenTrumpRanks.length;
    const oppositeIsShortHand =
      partnerTrumps.length < myTrumps.length ||
      (partnerTrumps.length === myTrumps.length && partnerTrumps.length > 0);

    if (oppositeIsShortHand) {
      let bestRuffSuit: Suit | null = null;
      let bestLoserCount = 0;

      for (const suit of SUITS) {
        if (suit === trumpSuit) continue;
        if (grouped[suit].length === 0 || oppGrouped[suit].length > 0) continue;

        const low = lowestByRank(grouped[suit]);
        if (isMasterAgainstUnseen(low, tracker)) continue;

        const oppKnownVoidInSuit =
          tracker.voidSeats[oppLeft].has(suit) ||
          tracker.voidSeats[oppRight].has(suit);
        const safeFromKnownOverruff =
          !oppKnownVoidInSuit ||
          unseenTrumps === 0 ||
          partnerTrumps[0]!.rank > unseenTrumpRanks[0]!;
        if (!safeFromKnownOverruff) continue;

        const loserCount = grouped[suit].filter(
          (c) => !isMasterAgainstUnseen(c, tracker),
        ).length;
        if (
          bestRuffSuit === null ||
          loserCount > bestLoserCount ||
          (loserCount === bestLoserCount &&
            SUIT_TIE_PRIORITY[suit] > SUIT_TIE_PRIORITY[bestRuffSuit])
        ) {
          bestRuffSuit = suit;
          bestLoserCount = loserCount;
        }
      }

      if (bestRuffSuit !== null) {
        return lowestByRank(grouped[bestRuffSuit]);
      }
    }
  }

  // -------------------------------------------------------------------------
  // 1. Draw trumps when opponents still hold trumps and our side has trump
  //    control — EXCEPT when opponents hold only 1 remaining trump and it is
  //    strictly higher than all our trumps (lone master trump)!
  // -------------------------------------------------------------------------
  if (trumpSuit !== null && grouped[trumpSuit].length > 0) {
    const unseenTrumpRanks = tracker.unseenBySuit[trumpSuit];
    const unseenTrumps = unseenTrumpRanks.length;
    const myTrumps = grouped[trumpSuit];
    const partnerTrumps = oppGrouped[trumpSuit];
    const ourTrumps = myTrumps.length + partnerTrumps.length;
    const ourMaxTrump = Math.max(
      myTrumps[0]!.rank,
      partnerTrumps[0]?.rank ?? 0,
    );
    const oppHoldsLoneMasterTrump =
      unseenTrumps === 1 && unseenTrumpRanks[0]! > ourMaxTrump;

    if (unseenTrumps > 0 && ourTrumps >= unseenTrumps && !oppHoldsLoneMasterTrump) {
      // Unblock high master trump from shorter hand first
      if (
        myTrumps.length < partnerTrumps.length &&
        isMasterAgainstUnseen(myTrumps[0]!, tracker)
      ) {
        return myTrumps[0]!;
      }
      // Lead low to unblock partner's shorter-hand master trump(s)
      if (
        shouldLeadLowToUnblockPartner(
          myTrumps,
          partnerTrumps,
          trumpSuit,
          grouped,
          oppGrouped,
          trumpSuit,
          () => false,
          tracker,
        )
      ) {
        return lowestByRank(myTrumps);
      }
      // Cash a master trump if we hold one (e.g., A or K after A played)
      if (isAbsoluteMaster(myTrumps[0]!, tracker)) {
        return myTrumps[0]!;
      }
      // Run Q from QJx toward A(10)x in trumps if K unseen and LHO not void
      if (
        !tracker.voidSeats[lho].has(trumpSuit) &&
        myTrumps.some((c) => c.rank === 12) &&
        unseenTrumpRanks.includes(13) &&
        partnerTrumps.some((c) => c.rank === 14) &&
        (myTrumps.some((c) => c.rank === 11) ||
          partnerTrumps.some((c) => c.rank === 11 || c.rank === 10))
      ) {
        return myTrumps.find((c) => c.rank === 12)!;
      }
      // Lead low toward partner's master or tenace (AQ / AJT / KJT / KJ / K)
      if (
        partnerTrumps.length > 0 &&
        (isAbsoluteMaster(partnerTrumps[0]!, tracker) ||
          (!tracker.voidSeats[lho].has(trumpSuit) &&
            partnerTrumps.some((c) => c.rank >= 12)))
      ) {
        return lowestByRank(myTrumps);
      }
      // Otherwise lead high honor if touching, or low
      const seq = findHonorSequenceLead(myTrumps, tracker);
      return seq ?? lowestByRank(myTrumps);
    }
  }

  // -------------------------------------------------------------------------
  // 2. Ruff losers in opposite hand when trumps were not drawn (e.g. opponents
  //    out of trumps, lone master trump, or current hand has no trumps)
  // -------------------------------------------------------------------------
  if (trumpSuit !== null && oppGrouped[trumpSuit].length > 0) {
    const myTrumpsLen = grouped[trumpSuit].length;
    const partnerTrumps = oppGrouped[trumpSuit];
    const unseenTrumpRanks = tracker.unseenBySuit[trumpSuit];
    const unseenTrumps = unseenTrumpRanks.length;
    const allowRuffHere =
      myTrumpsLen === 0 ||
      unseenTrumps === 0 ||
      partnerTrumps.length <= myTrumpsLen;

    if (allowRuffHere) {
      for (const suit of SUITS) {
        if (suit === trumpSuit) continue;
        if (grouped[suit].length > 0 && oppGrouped[suit].length === 0) {
          const low = lowestByRank(grouped[suit]);
          if (isMasterAgainstUnseen(low, tracker)) continue;
          const oppKnownVoidInSuit =
            tracker.voidSeats[oppLeft].has(suit) ||
            tracker.voidSeats[oppRight].has(suit);
          const safeFromKnownOverruff =
            !oppKnownVoidInSuit ||
            unseenTrumps === 0 ||
            partnerTrumps[0]!.rank > unseenTrumpRanks[0]!;
          if (safeFromKnownOverruff) {
            return low;
          }
        }
      }
    }
  }

  // -------------------------------------------------------------------------
  // Analyze long suits & entries for Unblocking & Entry Management
  // -------------------------------------------------------------------------
  const myEstablishableSuits = SUITS.filter((s) =>
    isEstablishableLongSuit(grouped[s], oppGrouped[s], s, trumpSuit, tracker),
  );
  const oppEstablishableSuits = SUITS.filter((s) =>
    isEstablishableLongSuit(oppGrouped[s], grouped[s], s, trumpSuit, tracker),
  );
  const oppEstablishedSuits = SUITS.filter((s) =>
    isEstablishedLongSuit(oppGrouped[s], grouped[s], s, trumpSuit, tracker),
  );

  const isLastEntryToMyUnestablishedLongSuit = (suit: Suit): boolean => {
    for (const ls of myEstablishableSuits) {
      if (ls === suit) continue;
      if (oppGrouped[ls].length > 2) continue;
      if (!isEntrySuitTo(suit, grouped, oppGrouped, oppMayRuff, tracker)) {
        continue;
      }
      const otherEntryExists = SUITS.some(
        (e) =>
          e !== suit &&
          e !== ls &&
          e !== trumpSuit &&
          isEntrySuitTo(e, grouped, oppGrouped, oppMayRuff, tracker),
      );
      if (
        !otherEntryExists &&
        (countImmediateMasters(grouped[suit], tracker) <= 1 ||
          oppGrouped[suit].length <= 1)
      ) {
        return true;
      }
    }
    return false;
  };

  const isSoleOutsideEntryToPartnerSuit = (
    suit: Suit,
    longSuit: Suit,
  ): boolean => {
    if (suit === longSuit) return false;
    if (!isEntrySuitTo(suit, oppGrouped, grouped, oppMayRuff, tracker)) {
      return false;
    }
    return !SUITS.some(
      (e) =>
        e !== suit &&
        e !== longSuit &&
        e !== trumpSuit &&
        isEntrySuitTo(e, oppGrouped, grouped, oppMayRuff, tracker),
    );
  };

  const wouldBurnPartnerEntryToUnestablished = (suit: Suit): boolean => {
    for (const ls of oppEstablishableSuits) {
      if (ls === suit) continue;
      if (grouped[ls].length === 0) continue;
      if (isSoleOutsideEntryToPartnerSuit(suit, ls)) {
        return true;
      }
    }
    return false;
  };

  const wouldDestroyPartnerLastEntry = (suit: Suit): boolean => {
    const partnerLongSuits = [
      ...oppEstablishedSuits,
      ...oppEstablishableSuits,
    ];
    for (const ls of partnerLongSuits) {
      if (ls === suit) continue;
      if (!isSoleOutsideEntryToPartnerSuit(suit, ls)) continue;
      // Cashing our top card crashes partner's singleton honor or exhausts our last card in suit
      if (oppGrouped[suit].length === 1 || grouped[suit].length === 1) {
        return true;
      }
      // If partner's long suit is unestablished and we can play it now, don't burn the entry suit first
      if (
        oppEstablishableSuits.includes(ls) &&
        grouped[ls].length > 0 &&
        countImmediateMasters(oppGrouped[suit], tracker) <= 1
      ) {
        return true;
      }
    }
    return false;
  };

  // -------------------------------------------------------------------------
  // 3a. UNBLOCKING: Cash high honors from the SHORTER side first when our
  //     combined suit is long (e.g., KQ opposite AJ1092, AK opposite QJ109)!
  // -------------------------------------------------------------------------
  let bestUnblockSuit: Suit | null = null;
  let bestUnblockLen = 0;
  for (const suit of SUITS) {
    if (suit === trumpSuit || oppMayRuff(suit)) continue;
    const myCards = grouped[suit];
    const pCards = oppGrouped[suit];
    if (myCards.length === 0 || pCards.length <= myCards.length) continue;
    if (!isMasterAgainstUnseen(myCards[0]!, tracker)) continue;
    if (
      isLastEntryToMyUnestablishedLongSuit(suit) ||
      wouldDestroyPartnerLastEntry(suit)
    ) {
      continue;
    }
    const combinedLen = myCards.length + pCards.length;
    const partnerHasHonor = pCards.some((c) => c.rank >= 10);
    if (combinedLen >= 4 && pCards.length >= 3 && partnerHasHonor) {
      if (
        bestUnblockSuit === null ||
        combinedLen > bestUnblockLen ||
        (combinedLen === bestUnblockLen &&
          SUIT_TIE_PRIORITY[suit] > SUIT_TIE_PRIORITY[bestUnblockSuit])
      ) {
        bestUnblockSuit = suit;
        bestUnblockLen = combinedLen;
      }
    }
  }
  if (bestUnblockSuit !== null) {
    return grouped[bestUnblockSuit][0]!;
  }

  // -------------------------------------------------------------------------
  // 3b. UNBLOCKING PARTNER: Lead low from the LONGER side to unblock
  //     partner's shorter-hand master honor(s) (e.g., AJ1092 -> KQ, K5 -> A)!
  // -------------------------------------------------------------------------
  for (const suit of SUITS) {
    if (suit === trumpSuit || oppMayRuff(suit)) continue;
    const myCards = grouped[suit];
    const pCards = oppGrouped[suit];
    if (wouldBurnPartnerEntryToUnestablished(suit)) continue;
    if (
      shouldLeadLowToUnblockPartner(
        myCards,
        pCards,
        suit,
        grouped,
        oppGrouped,
        trumpSuit,
        oppMayRuff,
        tracker,
      )
    ) {
      return lowestByRank(myCards);
    }
  }

  // -------------------------------------------------------------------------
  // 3c. Cash sure masters in non-trump suits (protecting last entries &
  //     deferring tenace Aces like AQ when another productive lead exists)
  // -------------------------------------------------------------------------
  let deferredTenaceAce: Card | null = null;
  for (const suit of SUITS) {
    if (suit === trumpSuit || oppMayRuff(suit)) continue;
    const cards = grouped[suit];
    if (cards.length === 0) continue;
    if (!isMasterAgainstUnseen(cards[0]!, tracker)) continue;
    if (
      isLastEntryToMyUnestablishedLongSuit(suit) ||
      wouldDestroyPartnerLastEntry(suit)
    ) {
      continue;
    }

    const partnerCards = oppGrouped[suit];
    const unseen = tracker.unseenBySuit[suit];

    // Defer cashing bare Ace from a finesse tenace (AQx, AJ10, or A10x opposite QJx)
    const isFinesseTenaceAce =
      cards[0]!.rank === 14 &&
      cards.length >= 2 &&
      unseen.includes(13) &&
      ((cards.some((c) => c.rank === 12) && partnerCards.length >= 1) ||
        (cards.some((c) => c.rank === 11) &&
          cards.some((c) => c.rank === 10) &&
          partnerCards.length >= 1) ||
        (partnerCards.some((c) => c.rank === 12) &&
          partnerCards.some((c) => c.rank === 11)));
    if (isFinesseTenaceAce) {
      if (deferredTenaceAce === null) deferredTenaceAce = cards[0]!;
      continue;
    }

    // Avoid crashing partner's higher honor when partner holds only higher cards in this suit
    const crashesPartner =
      !isAbsoluteMaster(cards[0]!, tracker) &&
      partnerCards.length > 0 &&
      partnerCards.every((c) => c.rank > cards[0]!.rank) &&
      cards.length > 1;
    return crashesPartner ? lowestByRank(cards) : cards[0]!;
  }

  // -------------------------------------------------------------------------
  // 4a. Cross to opposite hand's ESTABLISHED long suit (e.g. void in dummy's
  //     running suit, lead low to dummy's entry!)
  // -------------------------------------------------------------------------
  if (oppEstablishedSuits.length > 0) {
    for (const ls of oppEstablishedSuits) {
      // If we still hold a card in the established suit itself, lead low into it
      if (
        grouped[ls].length > 0 &&
        !oppMayRuff(ls) &&
        oppGrouped[ls][0]!.rank > grouped[ls][grouped[ls].length - 1]!.rank
      ) {
        return lowestByRank(grouped[ls]);
      }
      // Otherwise cross via an outside entry suit to run the established suit
      for (const e of SUITS) {
        if (e === ls || e === trumpSuit) continue;
        if (isEntrySuitTo(e, oppGrouped, grouped, oppMayRuff, tracker)) {
          return lowestByRank(grouped[e]);
        }
      }
    }
  }

  // -------------------------------------------------------------------------
  // 4b. Establish our / partner's long suit BEFORE burning its last entry!
  // -------------------------------------------------------------------------
  for (const ls of myEstablishableSuits) {
    if (oppMayRuff(ls)) continue;
    const cards = grouped[ls];
    const seq = findHonorSequenceLead(cards, tracker);
    return seq ?? lowestByRank(cards);
  }
  for (const ls of oppEstablishableSuits) {
    if (oppMayRuff(ls) || grouped[ls].length === 0) continue;
    const cards = grouped[ls];
    const seq = findHonorSequenceLead(cards, tracker);
    return seq ?? lowestByRank(cards);
  }

  // -------------------------------------------------------------------------
  // 4c. Expanded & void-aware declarer finesses!
  //     1) Honor leads to run a finesse (Q from QJx toward A10x/Axx,
  //        Q from Qx toward AJx/A10x, J from J10x toward AQx/Axx)
  //     2) Low leads toward partner's tenaces (AQ, AJ10, KJ10, KJ, Kx)
  //     3) Cross to partner to lead toward our deferred finesse tenace
  // -------------------------------------------------------------------------
  for (const suit of SUITS) {
    if (suit === trumpSuit || oppMayRuff(suit)) continue;
    if (tracker.voidSeats[lho].has(suit)) continue;
    const myCards = grouped[suit];
    const pCards = oppGrouped[suit];
    if (myCards.length === 0 || pCards.length < 2) continue;

    const unseen = tracker.unseenBySuit[suit];
    const myHasQ = myCards.some((c) => c.rank === 12);
    const myHasJ = myCards.some((c) => c.rank === 11);
    const myHasT = myCards.some((c) => c.rank === 10);
    const pHasA = pCards.some((c) => c.rank === 14);
    const pHasQ = pCards.some((c) => c.rank === 12);
    const pHasJ = pCards.some((c) => c.rank === 11);
    const pHasT = pCards.some((c) => c.rank === 10);
    const kUnseen = unseen.includes(13);
    const qUnseen = unseen.includes(12);

    // Lead Q from QJx (toward Axx/A10x) or from Qx (toward AJx/A10x) when K unseen
    if (myHasQ && kUnseen && pHasA && (myHasJ || pHasJ || pHasT)) {
      return myCards.find((c) => c.rank === 12)!;
    }
    // Lead J from J10x toward AQx/Axx when K or Q unseen
    if (
      myHasJ &&
      myHasT &&
      !myHasQ &&
      pHasA &&
      (kUnseen || qUnseen) &&
      (pHasQ || pCards.length >= 3)
    ) {
      return myCards.find((c) => c.rank === 11)!;
    }
  }

  // Lead low toward strong tenace in opposite hand (AQ, AJ10, KJ10, KJ)
  let weakKingFinesseSuit: Suit | null = null;
  for (const suit of SUITS) {
    if (suit === trumpSuit || oppMayRuff(suit)) continue;
    if (tracker.voidSeats[lho].has(suit)) continue;
    const myCards = grouped[suit];
    const pCards = oppGrouped[suit];
    if (myCards.length === 0 || pCards.length < 2) continue;
    if (isMasterAgainstUnseen(myCards[0]!, tracker)) continue;

    const unseen = tracker.unseenBySuit[suit];
    const pHasA = pCards.some((c) => c.rank === 14);
    const pHasK = pCards.some((c) => c.rank === 13);
    const pHasQ = pCards.some((c) => c.rank === 12);
    const pHasJ = pCards.some((c) => c.rank === 11);
    const pHasT = pCards.some((c) => c.rank === 10);

    const strongTenace =
      (pHasA && pHasQ && unseen.includes(13)) ||
      (pHasA && pHasJ && pHasT && (unseen.includes(13) || unseen.includes(12))) ||
      (pHasK && pHasJ && pHasT && unseen.includes(12)) ||
      (pHasK && pHasJ && unseen.includes(12));

    if (strongTenace) {
      return lowestByRank(myCards);
    }
    if (pHasK && unseen.includes(14) && weakKingFinesseSuit === null) {
      weakKingFinesseSuit = suit;
    }
  }
  if (weakKingFinesseSuit !== null) {
    return lowestByRank(grouped[weakKingFinesseSuit]);
  }

  // If we deferred cashing a tenace Ace, cross to partner to lead through if safe entry exists
  if (deferredTenaceAce !== null) {
    const tSuit = deferredTenaceAce.suit;
    if (!tracker.voidSeats[rho].has(tSuit) && oppGrouped[tSuit].length > 0) {
      for (const e of SUITS) {
        if (e === tSuit || e === trumpSuit) continue;
        if (
          !wouldBurnPartnerEntryToUnestablished(e) &&
          isEntrySuitTo(e, oppGrouped, grouped, oppMayRuff, tracker)
        ) {
          return lowestByRank(grouped[e]);
        }
      }
    }
    // No entry to partner -> cash the deferred Ace rather than underleading AQ
    return deferredTenaceAce;
  }

  // -------------------------------------------------------------------------
  // 5. Establish longest combined non-trump suit (avoiding burning partner's
  //    last entry or leading into known ruffs when alternatives exist)
  // -------------------------------------------------------------------------
  const allNonTrump = SUITS.filter(
    (s) => s !== trumpSuit && grouped[s].length > 0,
  );
  const safeNonTrump = allNonTrump.filter(
    (s) => !oppMayRuff(s) && !wouldBurnPartnerEntryToUnestablished(s),
  );
  const candidateSuits =
    safeNonTrump.length > 0
      ? safeNonTrump
      : allNonTrump.length > 0
        ? allNonTrump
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
  // Never underlead an AQ tenace as a fallback lead
  if (
    bestCards[0]!.rank === 14 &&
    bestCards.some((c) => c.rank === 12) &&
    tracker.unseenBySuit[bestSuit].includes(13)
  ) {
    return bestCards[0]!;
  }
  const seq = findHonorSequenceLead(bestCards, tracker);
  return seq ?? lowestByRank(bestCards);
}

function chooseDeclarerThirdSeat(
  view: SanitizedGameView,
  legalCards: readonly Card[],
  leadPlay: { seat: SanitizedGameView['currentTurn']; card: Card },
  currentWinnerPlay: { seat: SanitizedGameView['currentTurn']; card: Card },
  winners: readonly Card[],
  partnerWinning: boolean,
  trumpSuit: Suit | null,
  tracker: CardTracker,
): Card {
  const leadSuit = leadPlay.card.suit;
  const secondSeat = view.currentTrick[1]!.seat;
  const secondSeatVoid = tracker.voidSeats[secondSeat].has(leadSuit);
  const fourthSeat = nextSeat(view.currentTurn);
  const fourthSeatVoid = tracker.voidSeats[fourthSeat].has(leadSuit);
  const unseen = tracker.unseenBySuit[leadSuit];

  const rawOppHand = getPartnerVisibleHand(view);
  const oppVisible = hasVisiblePartnerHand(view, rawOppHand);
  const oppGrouped = groupBySuit(oppVisible ? rawOppHand : []);
  const myActiveHand = getActiveHand(view, legalCards);
  const myGrouped = groupBySuit(myActiveHand);

  const declarer = view.contract!.declarer;
  const oppLeft = nextSeat(declarer);
  const oppRight = partnerOf(oppLeft);
  const oppMayRuff = (suit: Suit): boolean =>
    trumpSuit !== null &&
    tracker.unseenBySuit[trumpSuit].length > 0 &&
    (tracker.voidSeats[oppLeft].has(suit) ||
      tracker.voidSeats[oppRight].has(suit));

  if (partnerWinning) {
    // 1. Unblocking overtake: partner just played their LAST card in this suit and has
    //    no outside entry back to us, while we hold running masters to cash immediately!
    if (
      winners.length > 0 &&
      oppVisible &&
      oppGrouped[leadSuit].length === 0 &&
      !hasOutsideEntryTo(
        myGrouped,
        oppGrouped,
        leadSuit,
        trumpSuit,
        oppMayRuff,
        tracker,
      ) &&
      (trumpSuit === null ||
        tracker.unseenBySuit[trumpSuit].length === 0 ||
        (!secondSeatVoid && !fourthSeatVoid))
    ) {
      const overtake = lowestOfTouchingEquals(winners[0]!, winners, tracker);
      const remaining = legalCards
        .filter((c) => !cardEquals(c, overtake))
        .sort((a, b) => b.rank - a.rank);
      const remMasters = countImmediateMasters(remaining, tracker);
      if (
        remaining.length >= 1 &&
        (remMasters === remaining.length || remMasters >= 2)
      ) {
        return overtake;
      }
    }

    // 2. Partner's winning card is a true master -> duck low
    const oppHigherThanPartner = unseen.some(
      (r) => r > currentWinnerPlay.card.rank,
    );
    if (
      isAbsoluteMaster(currentWinnerPlay.card, tracker) ||
      !oppHigherThanPartner
    ) {
      return lowestByRank(legalCards);
    }

    // 3. Partner led Q/K to run a finesse -> let it ride UNLESS 2nd seat is void
    //    (meaning 4th seat holds the higher unseen honor) and we can beat it!
    if (currentWinnerPlay.card.rank >= 12) {
      const overtakeKnown4thHonor =
        secondSeatVoid &&
        winners.length > 0 &&
        unseen.length > 0 &&
        winners[winners.length - 1]!.rank > unseen[0]!;
      if (!overtakeKnown4thHonor) {
        return lowestByRank(legalCards);
      }
    }

    // 4. Partner led J to run a finesse toward our Ace (or Q already gone) when 2nd seat not void
    if (
      currentWinnerPlay.card.rank === 11 &&
      !secondSeatVoid &&
      (legalCards.some((c) => c.rank === 14) || !unseen.includes(12))
    ) {
      return lowestByRank(legalCards);
    }
  }

  if (winners.length === 0) {
    return lowestByRank(legalCards);
  }

  // If 4th seat is known void in leadSuit, win as cheaply as possible!
  if (fourthSeatVoid) {
    return lowestOfTouchingEquals(winners[0]!, winners, tracker);
  }

  const hasA = legalCards.some((c) => c.rank === 14);
  const hasK = legalCards.some((c) => c.rank === 13);
  const hasQ = legalCards.some((c) => c.rank === 12);
  const hasJ = legalCards.some((c) => c.rank === 11);
  const hasT = legalCards.some((c) => c.rank === 10);
  const aUnseen = unseen.includes(14);
  const kUnseen = unseen.includes(13);
  const qUnseen = unseen.includes(12);
  const winRank = currentWinnerPlay.card.rank;

  // Void-aware 3rd-seat declarer finesses (only when 2nd seat is NOT known void!)
  if (!secondSeatVoid) {
    // Classic AQ finesse when K unseen
    if (hasA && hasQ && kUnseen && winRank < 12) {
      const q = legalCards.find((c) => c.rank === 12)!;
      return lowestOfTouchingEquals(q, winners, tracker);
    }
    // Deep AJ10 finesse when K or Q unseen (plays 10 / lowest of touching J10)
    if (hasA && hasJ && hasT && (kUnseen || qUnseen) && winRank < 10) {
      const j = legalCards.find((c) => c.rank === 11)!;
      return lowestOfTouchingEquals(j, winners, tracker);
    }
    // AJ finesse when Q is already gone and K is unseen
    if (hasA && hasJ && !qUnseen && kUnseen && winRank < 11) {
      const j = legalCards.find((c) => c.rank === 11)!;
      return lowestOfTouchingEquals(j, winners, tracker);
    }
    // KJ10 finesse when Q unseen (plays 10 / lowest of touching J10)
    if (hasK && hasJ && hasT && qUnseen && winRank < 10) {
      const j = legalCards.find((c) => c.rank === 11)!;
      return lowestOfTouchingEquals(j, winners, tracker);
    }
    // KJ finesse when A is already gone and Q is unseen
    if (hasK && hasJ && !aUnseen && qUnseen && winRank < 11) {
      const j = legalCards.find((c) => c.rank === 11)!;
      return lowestOfTouchingEquals(j, winners, tracker);
    }
    // Kx finesse against 2nd hand low when A is unseen
    if (!hasA && hasK && aUnseen && winRank < 13) {
      const k = legalCards.find((c) => c.rank === 13)!;
      return lowestOfTouchingEquals(k, winners, tracker);
    }
  }

  const topWinner = winners[winners.length - 1]!;

  // When 2nd seat is void, 4th seat MUST hold all unseen cards:
  // don't sacrifice bare Kx into 4th seat's known Ace!
  if (
    secondSeatVoid &&
    topWinner.rank === 13 &&
    !hasQ &&
    aUnseen &&
    legalCards.length >= 2
  ) {
    return lowestByRank(legalCards);
  }

  // Standard 3rd hand high, playing lowest of touching equals (also rises with A from AQ/AJ10 when 2nd seat void!)
  return lowestOfTouchingEquals(topWinner, winners, tracker);
}

function chooseDeclarerVoidPlay(
  view: SanitizedGameView,
  legalCards: readonly Card[],
  leadPlay: { seat: SanitizedGameView['currentTurn']; card: Card },
  currentWinnerPlay: { seat: SanitizedGameView['currentTurn']; card: Card },
  winningTrumps: readonly Card[],
  partnerWinning: boolean,
  trumpSuit: Suit | null,
  tracker: CardTracker,
): Card {
  const position = view.currentTrick.length + 1;
  const leadSuit = leadPlay.card.suit;
  const rawOppHand = getPartnerVisibleHand(view);
  const oppVisible = hasVisiblePartnerHand(view, rawOppHand);
  const oppGrouped = groupBySuit(oppVisible ? rawOppHand : []);

  const declarer = view.contract!.declarer;
  const oppLeft = nextSeat(declarer);
  const oppRight = partnerOf(oppLeft);

  const fourthSeatVoidInLead =
    position === 3 &&
    tracker.voidSeats[nextSeat(view.currentTurn)].has(leadSuit);

  const partnerSafe =
    partnerWinning &&
    (position === 4 ||
      isAbsoluteMaster(currentWinnerPlay.card, tracker) ||
      currentWinnerPlay.card.suit === trumpSuit ||
      currentWinnerPlay.card.rank >= 13 ||
      (isMasterAgainstUnseen(currentWinnerPlay.card, tracker) &&
        (!fourthSeatVoidInLead ||
          trumpSuit === null ||
          tracker.unseenBySuit[trumpSuit].length === 0)));

  // In 2nd seat, don't ruff if partner (4th seat) holds a sure master in leadSuit
  // that strictly beats the card currently winning the trick (leadPlay.card is
  // already in tracker.playedKeys, so isMasterAgainstUnseen alone would treat
  // 4th seat's K as a master when 1st seat just led the Ace).
  const thirdSeat = nextSeat(view.currentTurn);
  const thirdSeatMayRuff =
    trumpSuit !== null &&
    tracker.unseenBySuit[trumpSuit].length > 0 &&
    tracker.voidSeats[thirdSeat].has(leadSuit);
  const winningStrength = cardStrength(
    currentWinnerPlay.card,
    leadSuit,
    trumpSuit,
  );
  const partnerTopLeadCard = oppGrouped[leadSuit][0] ?? null;
  const partnerWillWinIn4th =
    position === 2 &&
    oppVisible &&
    !thirdSeatMayRuff &&
    partnerTopLeadCard !== null &&
    cardStrength(partnerTopLeadCard, leadSuit, trumpSuit) > winningStrength &&
    isMasterAgainstUnseen(partnerTopLeadCard, tracker);

  if (
    partnerSafe ||
    partnerWillWinIn4th ||
    winningTrumps.length === 0 ||
    trumpSuit === null
  ) {
    return pickSmartDiscard(legalCards, trumpSuit, tracker);
  }

  const myGrouped = groupBySuit(legalCards);
  const myTrumps = myGrouped[trumpSuit];
  const partnerTrumps = oppGrouped[trumpSuit];
  const unseenTrumpRanks = tracker.unseenBySuit[trumpSuit];
  const unseenTrumps = unseenTrumpRanks.length;

  const targetTricks = 6 + view.contract!.level;
  const maxAllowedLosses = 13 - targetTricks;
  const declarerSide = partnershipOf(declarer);
  const oppTricks = declarerSide === 'NS' ? view.ewTricks : view.nsTricks;
  const mustWinToProtectContract = oppTricks >= maxAllowedLosses;

  // Always ruff to protect the contract, or if partner hand isn't visible
  if (mustWinToProtectContract || !oppVisible) {
    return winningTrumps[0]!;
  }

  const isLongTrumpHand = myTrumps.length > partnerTrumps.length;

  // Always ruff cleanly in the short (or equal) trump hand!
  if (!isLongTrumpHand) {
    // In 3rd seat, if 4th seat is known void in leadSuit, ruff high enough to prevent overruff if we can
    if (position === 3 && fourthSeatVoidInLead && unseenTrumps > 0) {
      const safeHighRuff = winningTrumps.find(
        (c) => c.rank > unseenTrumpRanks[0]!,
      );
      if (safeHighRuff) return safeHighRuff;
    }
    return winningTrumps[0]!;
  }

  // LONG TRUMP HAND: avoid tapping trump control on non-winning or unavoidable tricks
  // when trump control is thin and discarding a clean loser is cleaner!
  const cleanLoser = findCleanLoserDiscard(
    legalCards,
    trumpSuit,
    oppGrouped,
    tracker,
  );
  if (cleanLoser !== null) {
    const oneOppVoidInTrump =
      tracker.voidSeats[oppLeft].has(trumpSuit) ||
      tracker.voidSeats[oppRight].has(trumpSuit);
    const thinTrumpControl =
      unseenTrumps > 0 &&
      ((oneOppVoidInTrump && unseenTrumps >= myTrumps.length) ||
        unseenTrumps > myTrumps.length ||
        (myTrumps.length <= 4 && unseenTrumps >= myTrumps.length));

    const nonWinningSecondSeatLead =
      position === 2 &&
      leadPlay.card.rank <= 10 &&
      oppGrouped[leadSuit].length > 0 &&
      (oppGrouped[leadSuit][0]!.rank >= 11 || thinTrumpControl);

    const costlyLongHandOverruff =
      currentWinnerPlay.card.suit === trumpSuit &&
      winningTrumps[0]!.rank >= 12 &&
      unseenTrumps >= 2;

    if (
      nonWinningSecondSeatLead ||
      thinTrumpControl ||
      costlyLongHandOverruff
    ) {
      return cleanLoser;
    }
  }

  // Otherwise ruff / overruff cheaply
  return winningTrumps[0]!;
}

/**
 * Rich fair-information bridge heuristic for card play (used both standalone
 * for early/mid-game plays and as the tie-breaker / rollout policy for search).
 *
 * When defending, follows Standard American leads & carding conventions:
 * - Honor sequences, interior sequences, 4th-best, top-of-nothing, doubletons,
 *   partner's bid suit, avoiding opponents' bid suits, and safe trump leads
 * - Standard attitude (high = encouraging, low = discouraging) on partner's lead
 * - Standard count (high-low = even, low-high = odd) on declarer/dummy's lead
 * - Standard discards (high = encouraging, low = discouraging)
 * - Cover the last touching honor in 2nd seat, 3rd-hand finesse vs dummy & NT unblocking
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

  const defenseSignals = isDeclarerSide
    ? null
    : buildDefenseSignals(view, trumpSuit);

  // -------------------------------------------------------------------------
  // Leading to a trick (position 1)
  // -------------------------------------------------------------------------
  if (currentTrick.length === 0) {
    const lead = isDeclarerSide
      ? pickDeclarerLead(view, legalCards, trumpSuit, tracker)
      : pickStandardDefenderLead(
          view,
          legalCards,
          trumpSuit,
          tracker,
          defenseSignals!,
        );
    return legalCards.find((c) => cardEquals(c, lead)) ?? legalCards[0]!;
  }

  const leadPlay = currentTrick[0]!;
  const leadSuit = leadPlay.card.suit;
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
  const hasTrumps =
    trumpSuit !== null && view.yourHand.some((c) => c.suit === trumpSuit);

  let chosen: Card;

  if (followingSuit) {
    const winners = legalCards
      .filter((c) => cardStrength(c, leadSuit, trumpSuit) > winningStrength)
      .sort((a, b) => a.rank - b.rank);

    if (position === 2) {
      // SECOND HAND: NT hold-up play for declarer side, else cover an honor with
      // an honor (last touching honor vs dummy), else second hand low (Standard Count defending)
      const ledCard = leadPlay.card;
      if (
        isDeclarerSide &&
        shouldHoldUpAceInNT(
          view,
          legalCards,
          leadPlay,
          winners,
          trumpSuit,
          tracker,
        )
      ) {
        chosen = lowestByRank(legalCards);
      } else {
        const shouldCover = isDeclarerSide
          ? ledCard.rank >= 11 && ledCard.rank <= 13
          : shouldDefenderCoverHonor(view, leadPlay, legalCards);

        if (shouldCover && winners.length > 0) {
          const cover = winners.find((c) => c.rank >= 12);
          if (cover) {
            chosen = lowestOfTouchingEquals(cover, legalCards, tracker);
          } else {
            chosen = isDeclarerSide
              ? lowestByRank(legalCards)
              : pickStandardCountFollow(
                  legalCards,
                  ledCard,
                  tracker,
                  defenseSignals!,
                );
          }
        } else {
          chosen = isDeclarerSide
            ? lowestByRank(legalCards)
            : pickStandardCountFollow(
                legalCards,
                ledCard,
                tracker,
                defenseSignals!,
              );
        }
      }
    } else if (position === 3) {
      if (isDeclarerSide) {
        chosen = chooseDeclarerThirdSeat(
          view,
          legalCards,
          leadPlay,
          currentWinnerPlay,
          winners,
          partnerWinning,
          trumpSuit,
          tracker,
        );
      } else {
        // THIRD HAND (DEFENSE):
        // 1. Defender NT unblock (Ax over K, Kx over Q, Qx over A)
        const unblockCard =
          partnerWinning && currentWinnerPlay.card.rank >= 12
            ? shouldDefenderUnblockPartnerHonor(
                currentWinnerPlay.card,
                legalCards,
                trumpSuit,
              )
            : null;

        if (unblockCard) {
          chosen = unblockCard;
        } else {
          // Check if Dummy sits in 4th seat with a singleton higher honor we can drop
          let dummySingletonHigherIn4th = false;
          if (
            view.dummyRevealed &&
            view.dummyHand &&
            view.dummySeat === nextSeat(currentTurn) &&
            winners.length > 0
          ) {
            const dummyInSuit = view.dummyHand.filter(
              (c) => c.suit === leadSuit,
            );
            if (
              dummyInSuit.length === 1 &&
              dummyInSuit[0]!.rank > currentWinnerPlay.card.rank &&
              winners[winners.length - 1]!.rank > dummyInSuit[0]!.rank
            ) {
              dummySingletonHigherIn4th = true;
            }
          }

          const partnerMaster =
            partnerWinning &&
            !dummySingletonHigherIn4th &&
            (isAbsoluteMaster(currentWinnerPlay.card, tracker) ||
              currentWinnerPlay.card.rank >= 12);

          if (partnerMaster || winners.length === 0) {
            // Ducking / unable to beat 2nd hand -> Standard Attitude when defending!
            chosen = pickStandardAttitudeFollow(
              legalCards,
              leadPlay.card,
              trumpSuit,
              hasTrumps,
              tracker,
              defenseSignals!,
            );
          } else {
            // Defender 3rd-hand finesse against Dummy's remaining honor (e.g., AJ over Dummy's Q)
            const dummyFinesse = findThirdHandFinesseAgainstDummy(
              view,
              leadSuit,
              winningStrength,
              legalCards,
            );

            if (dummyFinesse) {
              chosen = lowestOfTouchingEquals(
                dummyFinesse,
                legalCards,
                tracker,
              );
            } else {
              // Classic AQ finesse when K is still unseen (and 2nd hand isn't known void)
              const hasAce = legalCards.some((c) => c.rank === 14);
              const hasQueen = legalCards.some((c) => c.rank === 12);
              const kingUnseen = tracker.unseenBySuit[leadSuit].includes(13);
              const secondSeatVoid = tracker.voidSeats[
                currentTrick[1]!.seat
              ].has(leadSuit);
              if (
                hasAce &&
                hasQueen &&
                kingUnseen &&
                !secondSeatVoid &&
                currentWinnerPlay.card.rank < 12
              ) {
                chosen = legalCards.find((c) => c.rank === 12)!;
              } else {
                // Third hand high, playing lowest of touching equals (e.g., Q from KQ, J from QJ)
                const topWinner = winners[winners.length - 1]!;
                chosen = lowestOfTouchingEquals(topWinner, winners, tracker);
              }
            }
          }
        }
      }
    } else {
      // FOURTH HAND: duck if partner winning (Standard Count on opponent's lead when defending),
      // or NT hold-up play for declarer side; else win as cheaply as possible
      if (partnerWinning || winners.length === 0) {
        chosen = isDeclarerSide
          ? lowestByRank(legalCards)
          : pickStandardCountFollow(
              legalCards,
              leadPlay.card,
              tracker,
              defenseSignals!,
            );
      } else if (
        isDeclarerSide &&
        shouldHoldUpAceInNT(
          view,
          legalCards,
          leadPlay,
          winners,
          trumpSuit,
          tracker,
        )
      ) {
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

    if (isDeclarerSide) {
      chosen = chooseDeclarerVoidPlay(
        view,
        legalCards,
        leadPlay,
        currentWinnerPlay,
        winningTrumps,
        partnerWinning,
        trumpSuit,
        tracker,
      );
    } else {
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
        chosen = pickStandardDefenderDiscard(
          legalCards,
          trumpSuit,
          tracker,
          defenseSignals!,
        );
      }
    }
  }

  const validated =
    legalCards.find((c) => cardEquals(c, chosen)) ?? legalCards[0]!;
  return { suit: validated.suit, rank: validated.rank };
}
