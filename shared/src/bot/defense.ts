import {
  SUITS,
  type Card,
  type Partnership,
  type SanitizedGameView,
  type Seat,
  type Strain,
  type Suit,
  type TrickPlay,
} from '../types.js';
import { parseContractBid } from '../engine/auction.js';
import { nextSeat, partnerOf, partnershipOf } from '../engine/rules.js';
import {
  cardStrength,
  groupBySuit,
  isAbsoluteMaster,
  isMasterAgainstUnseen,
  lowestByRank,
  type CardTracker,
} from './cardTracker.js';

const SUIT_TIE_PRIORITY: Record<Suit, number> = {
  S: 4,
  H: 3,
  D: 2,
  C: 1,
};

export type AttitudeSignal = 'encourage' | 'discourage';

export interface AuctionDefenseInfo {
  partnerBidSuits: Suit[];
  opponentBidSuits: Set<Suit>;
  opponentsTwoSuited: boolean;
}

export interface DefenseSignals {
  auction: AuctionDefenseInfo;
  partnerAttitude: Record<Suit, AttitudeSignal | null>;
  partnerPreferredDiscardSuit: Suit | null;
  myEncouragedDiscardSuit: Suit | null;
  partnerCountEven: Record<Suit, boolean | null>;
  myLedSuits: Set<Suit>;
  partnerLedSuits: Set<Suit>;
  myFirstPlayedInSuit: Record<Suit, number | null>;
  partnerFirstPlayedInSuit: Record<Suit, number | null>;
}

export interface StandardLeadOptions {
  isNoTrump: boolean;
  isOpeningLead: boolean;
  isPartnerSuit?: boolean;
  isReturningPartnerSuit?: boolean;
  isTrumpSuit?: boolean;
  tracker?: CardTracker;
}

/**
 * Analyzes `view.auction` from a defender's perspective, extracting natural
 * non-trump suits bid by partner and by opponents while skipping artificial
 * Level 9 conventions (strong 2C opening, Stayman 2C, 2D waiting, 2D Stayman
 * denial, and Blackwood 4NT + 5C/5D/5H/5S Ace replies).
 */
export function analyzeAuctionForDefense(
  view: SanitizedGameView,
  trumpSuit: Suit | null,
): AuctionDefenseInfo {
  const me = view.currentTurn;
  const mySide = partnershipOf(me);
  const partner = partnerOf(me);

  let sawAnyContractBid = false;
  let firstContractBid: { seat: Seat; level: number; strain?: Strain } | null =
    null;

  const firstBidBySeat: Partial<
    Record<Seat, { level: number; strain?: Strain }>
  > = {};
  const revealedBySeat = new Set<Seat>();
  const stayman2CBySeat = new Set<Seat>();
  const sideNaturalSuits: Record<Partnership, Set<Suit>> = {
    NS: new Set<Suit>(),
    EW: new Set<Suit>(),
  };
  let pendingBlackwoodResponder: Seat | null = null;

  const partnerBidSuits: Suit[] = [];
  const opponentBidSuits = new Set<Suit>();

  for (const entry of view.auction) {
    if (entry.bid === 'R') {
      revealedBySeat.add(entry.seat);
      continue;
    }
    if (entry.bid === 'P') {
      if (entry.seat === pendingBlackwoodResponder) {
        pendingBlackwoodResponder = null;
      }
      continue;
    }
    const parsed = parseContractBid(entry.bid);
    if (!parsed) continue;

    const seat = entry.seat;
    const seatPartner = partnerOf(seat);
    const seatSide = partnershipOf(seat);
    const partnerFirst = firstBidBySeat[seatPartner] ?? null;
    const ownFirst = firstBidBySeat[seat] ?? null;

    let isArtificial = false;
    if (seat === pendingBlackwoodResponder) {
      pendingBlackwoodResponder = null;
      // Artificial Blackwood 4NT Ace reply (5C / 5D / 5H / 5S)
      if (parsed.level === 5 && parsed.strain && parsed.strain !== 'NT') {
        isArtificial = true;
      }
    } else if (
      parsed.level === 4 &&
      parsed.strain === 'NT' &&
      !revealedBySeat.has(seatPartner) &&
      sideNaturalSuits[seatSide].size > 0
    ) {
      // Blackwood 4NT Ace-asking bid after partnership already bid/agreed a natural suit
      isArtificial = true;
      pendingBlackwoodResponder = seatPartner;
    }

    if (!isArtificial && parsed.strain && parsed.strain !== 'NT') {
      // Strong forcing 2C opening (first contract bid in the auction)
      if (!sawAnyContractBid && parsed.level === 2 && parsed.strain === 'C') {
        isArtificial = true;
      }
      // Stayman 2C in response to partner's 1NT
      if (
        !revealedBySeat.has(seat) &&
        ownFirst === null &&
        partnerFirst?.level === 1 &&
        partnerFirst.strain === 'NT' &&
        parsed.level === 2 &&
        parsed.strain === 'C'
      ) {
        isArtificial = true;
        stayman2CBySeat.add(seat);
      }
      // Artificial 2D waiting immediately after partner's strong 2C opening
      if (
        ownFirst === null &&
        firstContractBid?.seat === seatPartner &&
        firstContractBid.level === 2 &&
        firstContractBid.strain === 'C' &&
        parsed.level === 2 &&
        parsed.strain === 'D'
      ) {
        isArtificial = true;
      }
      // Artificial 2D Stayman denial (1NT -> 2C -> 2D)
      if (
        stayman2CBySeat.has(seatPartner) &&
        ownFirst?.level === 1 &&
        ownFirst.strain === 'NT' &&
        parsed.level === 2 &&
        parsed.strain === 'D'
      ) {
        isArtificial = true;
      }
    }

    if (!isArtificial && parsed.strain && parsed.strain !== 'NT') {
      sideNaturalSuits[seatSide].add(parsed.strain);
      if (seat === partner && parsed.strain !== trumpSuit) {
        if (!partnerBidSuits.includes(parsed.strain)) {
          partnerBidSuits.push(parsed.strain);
        }
      } else if (seatSide !== mySide) {
        opponentBidSuits.add(parsed.strain);
      }
    }

    if (!firstBidBySeat[seat]) {
      firstBidBySeat[seat] = parsed;
    }
    if (!sawAnyContractBid) {
      sawAnyContractBid = true;
      firstContractBid = { seat, ...parsed };
    }
  }

  const nonTrumpOppSuits = Array.from(opponentBidSuits).filter(
    (s) => s !== trumpSuit,
  );
  const opponentsTwoSuited =
    trumpSuit !== null &&
    opponentBidSuits.has(trumpSuit) &&
    nonTrumpOppSuits.length >= 1;

  return {
    partnerBidSuits,
    opponentBidSuits,
    opponentsTwoSuited,
  };
}

/**
 * Extracts fair-information Standard American defensive signals from public
 * trick history (`completedTricks` + `currentTrick`) and the auction.
 *
 * Standard American Carding interpreted:
 * - Attitude (on our honor lead): high spot (>= 7) or high-low echo = encourage;
 *   low spot (<= 5) = discourage.
 * - Discards (first discard in a non-trump suit): high (>= 7) = encourage that suit;
 *   low (<= 5) = discourage that suit.
 * - Count (on declarer/dummy leads): high-low = even, low-high = odd.
 */
export function buildDefenseSignals(
  view: SanitizedGameView,
  trumpSuit: Suit | null,
): DefenseSignals {
  const me = view.currentTurn;
  const partner = partnerOf(me);
  const mySide = partnershipOf(me);

  const auction = analyzeAuctionForDefense(view, trumpSuit);

  const partnerAttitude: Record<Suit, AttitudeSignal | null> = {
    S: null,
    H: null,
    D: null,
    C: null,
  };
  const partnerCountEven: Record<Suit, boolean | null> = {
    S: null,
    H: null,
    D: null,
    C: null,
  };
  let partnerPreferredDiscardSuit: Suit | null = null;
  let myEncouragedDiscardSuit: Suit | null = null;

  const myLedSuits = new Set<Suit>();
  const partnerLedSuits = new Set<Suit>();
  const myFirstPlayedInSuit: Record<Suit, number | null> = {
    S: null,
    H: null,
    D: null,
    C: null,
  };
  const partnerFirstPlayedInSuit: Record<Suit, number | null> = {
    S: null,
    H: null,
    D: null,
    C: null,
  };
  // Tracks ONLY partner's non-winning / ducking follows on OUR leads for high-low attitude echoes
  const partnerAttitudeFollowRanksBySuit: Record<Suit, number[]> = {
    S: [],
    H: [],
    D: [],
    C: [],
  };
  const partnerFollowOnOppLeadBySuit: Record<Suit, number[]> = {
    S: [],
    H: [],
    D: [],
    C: [],
  };

  const tricks =
    view.completedTricks ?? (view.lastTrick ? [view.lastTrick] : []);

  // Track cards known NOT to be in partner's hand at each trick:
  // - My remaining hand + revealed dummy's remaining hand
  // - ALL cards played by non-partner seats across ALL tricks (since those cards
  //   could never have been in partner's hand on earlier tricks even if played later)
  // - Partner's own plays are added ONLY after inspecting the trick they occurred on.
  const knownNotPartnerBySuit: Record<Suit, Set<number>> = {
    S: new Set<number>(),
    H: new Set<number>(),
    D: new Set<number>(),
    C: new Set<number>(),
  };
  for (const c of view.yourHand) knownNotPartnerBySuit[c.suit].add(c.rank);
  if (view.dummyRevealed && view.dummyHand) {
    for (const c of view.dummyHand) knownNotPartnerBySuit[c.suit].add(c.rank);
  }
  for (const trick of tricks) {
    for (const play of trick.plays) {
      if (play.seat !== partner) {
        knownNotPartnerBySuit[play.card.suit].add(play.card.rank);
      }
    }
  }
  for (const play of view.currentTrick) {
    if (play.seat !== partner) {
      knownNotPartnerBySuit[play.card.suit].add(play.card.rank);
    }
  }
  const hasPossibleLowerCard = (suit: Suit, rank: number): boolean => {
    for (let r = 2; r < rank; r++) {
      if (!knownNotPartnerBySuit[suit].has(r)) return true;
    }
    return false;
  };

  const inspectPlays = (plays: readonly TrickPlay[]): void => {
    if (plays.length === 0) return;
    const leadPlay = plays[0]!;
    const leadSeat = leadPlay.seat;
    const leadSuit = leadPlay.card.suit;

    if (leadSeat === me) myLedSuits.add(leadSuit);
    if (leadSeat === partner) partnerLedSuits.add(leadSuit);

    for (let i = 0; i < plays.length; i++) {
      const play = plays[i]!;
      const { seat, card } = play;

      if (seat === me) {
        if (card.suit === leadSuit) {
          if (myFirstPlayedInSuit[leadSuit] === null) {
            myFirstPlayedInSuit[leadSuit] = card.rank;
          }
        } else if (
          card.suit !== trumpSuit &&
          card.rank >= 7 &&
          card.rank <= 10 &&
          myEncouragedDiscardSuit === null
        ) {
          myEncouragedDiscardSuit = card.suit;
        }
      }

      if (seat !== partner) continue;

      if (card.suit === leadSuit) {
        const isFirstPartnerPlayInSuit =
          partnerFirstPlayedInSuit[leadSuit] === null;
        if (isFirstPartnerPlayInSuit) {
          partnerFirstPlayedInSuit[leadSuit] = card.rank;
        }

        // Partner following to OUR lead without winning/trying to overtake the current trick winner
        if (leadSeat === me) {
          const ledHonor = leadPlay.card.rank >= 10;
          const prevHighest = plays
            .slice(0, i)
            .reduce(
              (max, p) =>
                p.card.suit === leadSuit ? Math.max(max, p.card.rank) : max,
              0,
            );
          const prevWinningStrength = plays
            .slice(0, i)
            .reduce(
              (max, p) =>
                Math.max(max, cardStrength(p.card, leadSuit, trumpSuit)),
              0,
            );
          const playedUnderWinner =
            cardStrength(card, leadSuit, trumpSuit) < prevWinningStrength;

          if (playedUnderWinner) {
            const ranks = partnerAttitudeFollowRanksBySuit[leadSuit];
            ranks.push(card.rank);

            if (ranks.length === 1 && isFirstPartnerPlayInSuit) {
              // Standard Attitude on our honor lead, or when partner plays under a high 2nd-hand card (e.g. Dummy's A/K/Q)
              if (ledHonor || prevHighest >= 12) {
                if (
                  card.rank >= 7 &&
                  card.rank <= 11 &&
                  hasPossibleLowerCard(leadSuit, card.rank)
                ) {
                  partnerAttitude[leadSuit] = 'encourage';
                } else if (card.rank <= 4) {
                  partnerAttitude[leadSuit] = 'discourage';
                }
              }
            } else if (ranks.length >= 2) {
              // High-low echo across partner's ducking follows on OUR leads = strong encouragement (often doubleton ruff!)
              const r1 = ranks[0]!;
              const r2 = ranks[1]!;
              if (r1 > r2 && r1 <= 11) {
                partnerAttitude[leadSuit] = 'encourage';
              }
            }
          }
        } else if (partnershipOf(leadSeat) !== mySide) {
          // Partner following to opponent's lead -> Standard Count
          partnerFollowOnOppLeadBySuit[leadSuit].push(card.rank);
          const oppRanks = partnerFollowOnOppLeadBySuit[leadSuit];
          if (oppRanks.length >= 2) {
            const r1 = oppRanks[0]!;
            const r2 = oppRanks[1]!;
            if (r1 <= 10 && r2 <= 10) {
              partnerCountEven[leadSuit] = r1 > r2;
            }
          }
        }
      } else if (card.suit !== trumpSuit) {
        // Partner DISCARDED a non-trump card -> Standard Attitude Discard!
        // High discard (>= 7, <= 10) encourages that suit; low (<= 4) discourages it.
        if (card.rank >= 7 && card.rank <= 10) {
          partnerAttitude[card.suit] = 'encourage';
          if (partnerPreferredDiscardSuit === null) {
            partnerPreferredDiscardSuit = card.suit;
          }
        } else if (card.rank <= 4) {
          if (partnerAttitude[card.suit] === null) {
            partnerAttitude[card.suit] = 'discourage';
          }
        }
      }
    }

    // Mark partner's played card(s) from this trick as seen for subsequent tricks
    for (const play of plays) {
      if (play.seat === partner) {
        knownNotPartnerBySuit[play.card.suit].add(play.card.rank);
      }
    }
  };

  for (const trick of tricks) {
    inspectPlays(trick.plays);
  }
  if (view.currentTrick.length > 0) {
    inspectPlays(view.currentTrick);
  }

  return {
    auction,
    partnerAttitude,
    partnerPreferredDiscardSuit,
    myEncouragedDiscardSuit,
    partnerCountEven,
    myLedSuits,
    partnerLedSuits,
    myFirstPlayedInSuit,
    partnerFirstPlayedInSuit,
  };
}

/**
 * Detects a Standard American **3-card solid or broken honor sequence**
 * (e.g., AKQ, AKJ10, KQJ, KQ10, QJ10, QJ9, J109, J108, 1098)
 * in `cards` (sorted high-to-low).
 */
export function findThreeCardHonorSequence(
  cards: readonly Card[],
): Card | null {
  if (cards.length < 3) return null;
  const r0 = cards[0]!.rank;
  const r1 = cards[1]!.rank;
  const r2 = cards[2]!.rank;

  // AKQ or AKJ10 -> lead top honor (A)
  if (r0 === 14 && r1 === 13) {
    if (r2 === 12) return cards[0]!;
    if (r2 === 11 && cards[3]?.rank === 10) return cards[0]!;
  }
  // KQJ, KQT, QJT, QJ9, JT9, JT8, T98 -> top of touching pair supported by 3rd card within 2 ranks
  if (r0 >= 10 && r0 <= 13 && r0 - r1 === 1 && r1 - r2 <= 2) {
    return cards[0]!;
  }
  return null;
}

/**
 * Detects a Standard American **interior sequence** in `cards` (sorted high-to-low):
 * - Always (suit & NT): KJT(x), KT9(x), QT9(x) -> top of interior sequence (J or 10)
 * - In NT only: AQJ(x) -> Q, AJT(x) -> J, AT9(x) -> 10 (never underlead Ace vs suits!)
 */
export function findInteriorSequenceLead(
  cards: readonly Card[],
  isNoTrump: boolean,
): Card | null {
  if (cards.length < 3) return null;
  const r0 = cards[0]!.rank;
  const r1 = cards[1]!.rank;
  const r2 = cards[2]!.rank;

  if (isNoTrump) {
    // AQJ(x) -> Q
    if (r0 === 14 && r1 === 12 && r2 === 11) return cards[1]!;
    // AJT(x) -> J
    if (r0 === 14 && r1 === 11 && r2 === 10) return cards[1]!;
    // AT9(x) -> 10
    if (r0 === 14 && r1 === 10 && r2 === 9) return cards[1]!;
  }

  // KJT(x) -> J
  if (r0 === 13 && r1 === 11 && r2 === 10) return cards[1]!;
  // KT9(x) -> 10
  if (r0 === 13 && r1 === 10 && r2 === 9) return cards[1]!;
  // QT9(x) -> 10
  if (r0 === 12 && r1 === 10 && r2 === 9) return cards[1]!;

  return null;
}

/**
 * Detects a 2-card touching honor sequence at the top of `cards` (AK, KQ, QJ, JT, T9).
 */
export function findTwoCardTouchingHonors(
  cards: readonly Card[],
): Card | null {
  if (cards.length < 2) return null;
  const r0 = cards[0]!.rank;
  const r1 = cards[1]!.rank;
  if (r0 >= 10 && r0 - r1 === 1) {
    return cards[0]!;
  }
  return null;
}

/**
 * Selects the textbook Standard American card to lead from a chosen suit
 * (`cards` sorted descending by rank).
 *
 * Covers:
 * - Suit vs No Trump honor sequences (AK, KQ/QJ/JT/T9 vs suits; 3-card/broken
 *   sequences & interior sequences like AJT/KJT/QT9 vs NT)
 * - 4th-best from 4+ card suits headed by an honor (J/Q/K/A)
 * - Top of nothing from worthless 3+ card suits (all <= 10, no T9)
 * - Lowest from 3 cards headed by an honor (e.g., K84 -> 4)
 * - Top of doubleton (e.g., 94 -> 9)
 * - Never underleading an Ace against a suit contract
 * - Returning partner's suit (high from remaining doubleton, low/4th-best from 3+)
 */
export function selectStandardLeadCard(
  cards: readonly Card[],
  options: StandardLeadOptions,
): Card {
  if (cards.length === 1) {
    return cards[0]!;
  }

  const {
    isNoTrump,
    isPartnerSuit = false,
    isReturningPartnerSuit = false,
    isTrumpSuit = false,
    tracker,
  } = options;

  // Special case: returning partner's led suit mid-hand
  if (isReturningPartnerSuit) {
    if (cards.length === 2) {
      // Standard remaining count: high from remaining doubleton
      return cards[0]!;
    }
    if (tracker && isAbsoluteMaster(cards[0]!, tracker)) {
      return cards[0]!;
    }
    const touch = findTwoCardTouchingHonors(cards);
    if (touch) return touch;
    // Standard: original 4th-best (lowest from 3 remaining)
    return lowestByRank(cards);
  }

  // Special case: trump lead
  if (isTrumpSuit) {
    const touch = findTwoCardTouchingHonors(cards);
    if (touch && touch.rank <= 13) return touch;
    if (cards.length === 2) {
      // Top of small doubleton, low from honor-x (e.g. Kx / Qx)
      return cards[0]!.rank <= 10 ? cards[0]! : cards[1]!;
    }
    // Top of nothing from 3+ small trumps, low from honor-xx+
    return cards[0]!.rank <= 10 ? cards[0]! : lowestByRank(cards);
  }

  // Doubleton: top of doubleton (AK -> A, KQ -> K, 94 -> 9, etc.)
  if (cards.length === 2) {
    return cards[0]!;
  }

  // Against a SUIT contract:
  if (!isNoTrump) {
    // 1. Never underlead an Ace against a suit contract
    if (cards[0]!.rank === 14) {
      return cards[0]!;
    }

    // 2. Top of any 2+ card touching honor sequence (KQ, QJ, JT, T9)
    const twoTouch = findTwoCardTouchingHonors(cards);
    if (twoTouch) {
      return twoTouch;
    }

    // 3. Interior sequence (KJT -> J, KT9 -> 10, QT9 -> 10)
    const interior = findInteriorSequenceLead(cards, false);
    if (interior) {
      return interior;
    }

    // 4. 3+ cards without sequence:
    //    - Headed by an honor (J/Q/K): 4th-best from 4+, lowest from 3
    //    - Worthless (no honor >= J): top of nothing!
    if (cards[0]!.rank >= 11) {
      return cards.length >= 4 ? cards[3]! : lowestByRank(cards);
    }
    return cards[0]!;
  }

  // Against a NO TRUMP contract:
  // 1. Solid/broken 3-card honor sequence (AKQ, AKJT, KQJ, KQT, QJT, QJ9, JT9, JT8, T98)
  const threeSeq = findThreeCardHonorSequence(cards);
  if (threeSeq) {
    return threeSeq;
  }

  // 2. AKxxx+ (5+ cards headed by AK) -> Ace to see dummy / drop Q
  if (cards.length >= 5 && cards[0]!.rank === 14 && cards[1]!.rank === 13) {
    return cards[0]!;
  }

  // 3. Touching honors in partner's bid suit (e.g., KQ5 -> K, QJ4 -> Q)
  if (isPartnerSuit) {
    const partnerTouch = findTwoCardTouchingHonors(cards);
    if (partnerTouch) {
      return partnerTouch;
    }
  }

  // 4. Interior sequence (AQJ -> Q, AJT -> J, KJT -> J, AT9/KT9/QT9 -> 10)
  const interior = findInteriorSequenceLead(cards, true);
  if (interior) {
    return interior;
  }

  // 5. 4+ cards headed by an honor (J/Q/K/A) -> 4th-best!
  if (cards[0]!.rank >= 11) {
    return cards.length >= 4 ? cards[3]! : lowestByRank(cards);
  }

  // 6. Worthless suit (highest <= 10, no 3-card sequence): top of nothing
  return cards[0]!;
}

/**
 * Evaluates whether a non-trump suit has a Standard American opening-lead
 * honor sequence worth leading aggressively. Returns a priority tier (higher = stronger).
 */
function openingSequenceScore(
  cards: readonly Card[],
  isNoTrump: boolean,
): number {
  if (cards.length < 2) return 0;
  const r0 = cards[0]!.rank;
  const r1 = cards[1]!.rank;

  if (!isNoTrump) {
    // Against suits: AK is gold standard; solid 3-card sequences (KQJ, QJT, JT9) next;
    // then broken 3-card sequences (KQT, QJ9), then 2-card honor sequences (KQ, QJ, JT, T9)
    if (r0 === 14 && r1 === 13) return 100 + cards.length;
    if (findThreeCardHonorSequence(cards)) {
      const isSolid = cards[1]!.rank - cards[2]!.rank === 1;
      return (isSolid ? 90 : 80) + Math.min(8, r0 - 6);
    }
    if (r0 === 13 && r1 === 12) return 72 + cards.length;
    if (r0 === 12 && r1 === 11) return 65 + cards.length;
    if (r0 === 11 && r1 === 10) return 58 + cards.length;
    if (r0 === 10 && r1 === 9 && cards.length >= 3) return 45 + cards.length;
    return 0;
  }

  // Against NT: 5+ AK or solid 3-card honor sequences (AKQ, AKJT, KQJ, QJT) are top tier (90+);
  // broken 3-card sequences (KQT, QJ9, JT8) are strong (78-84); interior sequences (AJT, KJT) are 65-75
  if (cards.length >= 5 && r0 === 14 && r1 === 13) return 96 + cards.length;
  if (findThreeCardHonorSequence(cards)) {
    const isSolid =
      (r0 === 14 && r1 === 13 && cards[2]!.rank === 12) ||
      (r0 === 14 && r1 === 13 && cards[2]!.rank === 11 && cards[3]?.rank === 10) ||
      (r0 >= 12 && cards[1]!.rank - cards[2]!.rank === 1);
    return (isSolid ? 90 : 78) + Math.min(8, r0 - 8);
  }
  if (cards.length >= 4 && findInteriorSequenceLead(cards, true)) {
    return 60 + r0;
  }
  return 0;
}

function isUnsupportedAce(cards: readonly Card[]): boolean {
  return cards.length >= 2 && cards[0]!.rank === 14 && cards[1]!.rank !== 13;
}

function isDangerousTenace(cards: readonly Card[]): boolean {
  if (cards.length < 2) return false;
  const hasA = cards.some((c) => c.rank === 14);
  const hasK = cards.some((c) => c.rank === 13);
  const hasQ = cards.some((c) => c.rank === 12);
  const hasJ = cards.some((c) => c.rank === 11);
  const hasT = cards.some((c) => c.rank === 10);
  // AQ(x) without K/J, or KJ(x) without Q/T
  if (hasA && hasQ && !hasK && !hasJ) return true;
  if (hasK && hasJ && !hasA && !hasQ && !hasT) return true;
  return false;
}

function isSafeTrumpLead(cards: readonly Card[]): boolean {
  if (cards.length === 0) return false;
  // Never lead away from singleton/doubleton honors or Qxx/Kxx/Axx in trumps
  if (cards.some((c) => c.rank >= 12)) {
    // Only safe if KQJ or QJT sequence
    return findThreeCardHonorSequence(cards) !== null;
  }
  return cards.length >= 2 && cards.length <= 3;
}

/**
 * Standard American defender lead selection (both Opening Lead and Mid-Hand Lead),
 * incorporating honor sequences, 4th-best, top-of-nothing, partner's bid suit,
 * avoiding opponents' bid suits, trump leads, and reading partner's signals.
 */
export type DefenderLeadReason =
  | 'partner_suit_sequence'
  | 'honor_sequence'
  | 'partner_bid_suit'
  | 'singleton_ruff_hunt'
  | 'interior_sequence'
  | 'safe_trump_lead'
  | 'fourth_best'
  | 'top_of_nothing'
  | 'doubleton'
  | 'cash_master'
  | 'continue_partner_encouraged'
  | 'partner_discard_suit'
  | 'return_partner_lead'
  | 'through_dummy_strength'
  | 'up_to_dummy_weakness'
  | 'longest_suit';

export interface DefenderLeadDecision {
  card: Card;
  reason: DefenderLeadReason;
}

function classifyStandardSpotLead(
  suitCards: readonly Card[],
  card: Card,
  isNoTrump: boolean,
): DefenderLeadReason {
  if (openingSequenceScore(suitCards, isNoTrump) >= 55) {
    return 'honor_sequence';
  }
  if (findInteriorSequenceLead(suitCards, isNoTrump)) {
    return 'interior_sequence';
  }
  if (suitCards.length === 2) {
    return 'doubleton';
  }
  if (suitCards.length >= 4 && suitCards[3] && suitCards[3].rank === card.rank) {
    return 'fourth_best';
  }
  if (suitCards.length === 3 && suitCards[0]!.rank <= 9) {
    return 'top_of_nothing';
  }
  return suitCards.length >= 4 ? 'fourth_best' : 'longest_suit';
}

export function pickStandardDefenderLead(
  view: SanitizedGameView,
  legalCards: readonly Card[],
  trumpSuit: Suit | null,
  tracker: CardTracker,
  signals: DefenseSignals,
): Card {
  return pickStandardDefenderLeadWithReason(
    view,
    legalCards,
    trumpSuit,
    tracker,
    signals,
  ).card;
}

export function pickStandardDefenderLeadWithReason(
  view: SanitizedGameView,
  legalCards: readonly Card[],
  trumpSuit: Suit | null,
  tracker: CardTracker,
  signals: DefenseSignals,
): DefenderLeadDecision {
  const grouped = groupBySuit(legalCards);
  const isNoTrump = trumpSuit === null;
  const isOpeningLead = view.completedTricksCount === 0;
  const nonTrumpSuits = SUITS.filter(
    (s) => s !== trumpSuit && grouped[s].length > 0,
  );
  const partnerBidSuit = signals.auction.partnerBidSuits[0] ?? null;

  const dummyHand =
    view.dummyRevealed && view.dummyHand ? view.dummyHand : null;
  const dummyMayRuff = (suit: Suit): boolean =>
    trumpSuit !== null &&
    dummyHand !== null &&
    !dummyHand.some((c) => c.suit === suit) &&
    dummyHand.some((c) => c.suit === trumpSuit);

  // =========================================================================
  // OPENING LEAD (Trick 1)
  // =========================================================================
  if (isOpeningLead) {
    // 1. Honor sequence in partner's natural bid suit (top priority!)
    if (partnerBidSuit && grouped[partnerBidSuit].length > 0) {
      const pCards = grouped[partnerBidSuit];
      if (openingSequenceScore(pCards, isNoTrump) > 0) {
        return {
          card: selectStandardLeadCard(pCards, {
            isNoTrump,
            isOpeningLead: true,
            isPartnerSuit: true,
            tracker,
          }),
          reason: 'partner_suit_sequence',
        };
      }
    }

    // 2. Solid 3-card honor sequence (AKQ, KQJ, QJT) or AK vs suit in an unbid suit
    //    takes priority over random weak holdings in partner's suit
    let bestStrongSeqSuit: Suit | null = null;
    let bestStrongSeqScore = 0;
    for (const suit of nonTrumpSuits) {
      const cards = grouped[suit];
      const seqScore = openingSequenceScore(cards, isNoTrump);
      if (seqScore >= 90) {
        const oppPenalty = signals.auction.opponentBidSuits.has(suit) ? 15 : 0;
        const adjusted = seqScore - oppPenalty;
        if (
          adjusted >= 90 &&
          (adjusted > bestStrongSeqScore ||
            (adjusted === bestStrongSeqScore &&
              bestStrongSeqSuit !== null &&
              SUIT_TIE_PRIORITY[suit] > SUIT_TIE_PRIORITY[bestStrongSeqSuit]))
        ) {
          bestStrongSeqScore = adjusted;
          bestStrongSeqSuit = suit;
        }
      }
    }
    if (bestStrongSeqSuit) {
      return {
        card: selectStandardLeadCard(grouped[bestStrongSeqSuit], {
          isNoTrump,
          isOpeningLead: true,
          isPartnerSuit: bestStrongSeqSuit === partnerBidSuit,
          tracker,
        }),
        reason: 'honor_sequence',
      };
    }

    // 3. Partner's natural non-trump bid suit
    if (partnerBidSuit && grouped[partnerBidSuit].length > 0) {
      return {
        card: selectStandardLeadCard(grouped[partnerBidSuit], {
          isNoTrump,
          isOpeningLead: true,
          isPartnerSuit: true,
          tracker,
        }),
        reason: 'partner_bid_suit',
      };
    }

    // 4. Suit-contract specific opening lead priorities
    if (!isNoTrump) {
      // 4a. 2-card honor sequence (KQ, QJ, JT) in an unbid suit
      let bestTwoSeqSuit: Suit | null = null;
      let bestTwoSeqScore = 0;
      for (const suit of nonTrumpSuits) {
        const cards = grouped[suit];
        const seqScore = openingSequenceScore(cards, false);
        if (seqScore >= 55 && !signals.auction.opponentBidSuits.has(suit)) {
          if (
            seqScore > bestTwoSeqScore ||
            (seqScore === bestTwoSeqScore &&
              bestTwoSeqSuit !== null &&
              SUIT_TIE_PRIORITY[suit] > SUIT_TIE_PRIORITY[bestTwoSeqSuit])
          ) {
            bestTwoSeqScore = seqScore;
            bestTwoSeqSuit = suit;
          }
        }
      }
      if (bestTwoSeqSuit) {
        return {
          card: selectStandardLeadCard(grouped[bestTwoSeqSuit], {
            isNoTrump: false,
            isOpeningLead: true,
            tracker,
          }),
          reason: 'honor_sequence',
        };
      }

      // 4b. Singleton non-trump lead (non-Ace, non-King) with 1–3 trumps
      if (
        grouped[trumpSuit].length >= 1 &&
        grouped[trumpSuit].length <= 3
      ) {
        for (const suit of nonTrumpSuits) {
          if (
            grouped[suit].length === 1 &&
            grouped[suit][0]!.rank < 13
          ) {
            return {
              card: grouped[suit][0]!,
              reason: 'singleton_ruff_hunt',
            };
          }
        }
      }

      // 4c. Interior sequence (KJT, KT9, QT9) in an unbid suit
      for (const suit of nonTrumpSuits) {
        if (signals.auction.opponentBidSuits.has(suit)) continue;
        if (findInteriorSequenceLead(grouped[suit], false)) {
          return {
            card: selectStandardLeadCard(grouped[suit], {
              isNoTrump: false,
              isOpeningLead: true,
              tracker,
            }),
            reason: 'interior_sequence',
          };
        }
      }

      // 4d. Score remaining non-trump suits (plus optional safe trump lead against 2-suited auctions)
      let bestSuit: Suit | null = null;
      let bestScore = -Infinity;

      for (const suit of nonTrumpSuits) {
        const cards = grouped[suit];
        let score = cards.length * 10;

        if (isUnsupportedAce(cards)) score -= 55;
        if (isDangerousTenace(cards)) score -= 22;
        if (signals.auction.opponentBidSuits.has(suit)) score -= 35;

        // 4+ trumps: forcing defense with longest safe suit is extra valuable
        if (grouped[trumpSuit].length >= 4 && cards.length >= 4) {
          score += 12;
        }
        // Good honor support (e.g., K10xxx, Q9xx) without dangerous tenace
        if (
          cards.length >= 4 &&
          cards[0]!.rank >= 11 &&
          !isUnsupportedAce(cards) &&
          !isDangerousTenace(cards)
        ) {
          score += 10;
        }
        // Safe top-of-nothing (xxx) or small doubleton (xx) avoids giving away honors
        if (cards[0]!.rank <= 9 && (cards.length === 2 || cards.length === 3)) {
          score += 6;
        }

        if (
          score > bestScore ||
          (score === bestScore &&
            bestSuit !== null &&
            SUIT_TIE_PRIORITY[suit] > SUIT_TIE_PRIORITY[bestSuit])
        ) {
          bestScore = score;
          bestSuit = suit;
        }
      }

      // Consider a safe trump lead if opponents had a 2-suited/cross-ruff auction
      // OR every side suit is dangerous (unsupported Ace / tenace / opp's suit)
      if (
        grouped[trumpSuit].length > 0 &&
        isSafeTrumpLead(grouped[trumpSuit]) &&
        (signals.auction.opponentsTwoSuited || bestScore < 15)
      ) {
        return {
          card: selectStandardLeadCard(grouped[trumpSuit], {
            isNoTrump: false,
            isOpeningLead: true,
            isTrumpSuit: true,
            tracker,
          }),
          reason: 'safe_trump_lead',
        };
      }

      if (bestSuit) {
        const card = selectStandardLeadCard(grouped[bestSuit], {
          isNoTrump: false,
          isOpeningLead: true,
          tracker,
        });
        return {
          card,
          reason: classifyStandardSpotLead(grouped[bestSuit], card, false),
        };
      }
    } else {
      // 4 (No Trump): Fourth-best from longest and strongest unbid suit!
      let bestSuit: Suit | null = null;
      let bestScore = -Infinity;

      for (const suit of nonTrumpSuits) {
        const cards = grouped[suit];
        const honors = cards.filter((c) => c.rank >= 10).length;
        const seqBonus = openingSequenceScore(cards, true);

        let score = cards.length * 16 + honors * 5;
        if (seqBonus > 0) score += 25;
        if (signals.auction.opponentBidSuits.has(suit)) {
          // Heavily avoid leading declarer/dummy's bid suit unless we hold a solid sequence
          score -= seqBonus >= 80 ? 5 : 42;
        }
        // Prefer 4+ card suits strongly over 3-card suits in NT
        if (cards.length < 4) score -= 18;
        // Slight preference for major suits when opponents stayed out of majors (e.g. 1NT-3NT)
        if (
          (suit === 'S' || suit === 'H') &&
          cards.length >= 4 &&
          !signals.auction.opponentBidSuits.has(suit)
        ) {
          score += 4;
        }

        if (
          score > bestScore ||
          (score === bestScore &&
            bestSuit !== null &&
            SUIT_TIE_PRIORITY[suit] > SUIT_TIE_PRIORITY[bestSuit])
        ) {
          bestScore = score;
          bestSuit = suit;
        }
      }

      if (bestSuit) {
        const card = selectStandardLeadCard(grouped[bestSuit], {
          isNoTrump: true,
          isOpeningLead: true,
          tracker,
        });
        return {
          card,
          reason: classifyStandardSpotLead(grouped[bestSuit], card, true),
        };
      }
    }
  }

  // =========================================================================
  // MID-HAND DEFENSE LEAD (Tricks 2–13)
  // =========================================================================

  // 1. Cash an absolute master (avoiding dummy ruff!), preferring suits we already
  //    led or partner explicitly encouraged
  const cashOrder = [...nonTrumpSuits].sort((a, b) => {
    const aPri =
      (signals.partnerAttitude[a] === 'encourage' ? 2 : 0) +
      (signals.myLedSuits.has(a) ? 1 : 0);
    const bPri =
      (signals.partnerAttitude[b] === 'encourage' ? 2 : 0) +
      (signals.myLedSuits.has(b) ? 1 : 0);
    return bPri - aPri;
  });
  for (const suit of cashOrder) {
    const top = grouped[suit][0]!;
    if (isAbsoluteMaster(top, tracker) && !dummyMayRuff(suit)) {
      return { card: top, reason: 'cash_master' };
    }
  }

  // 2. Continue a suit we led if partner explicitly ENCOURAGED it!
  for (const suit of nonTrumpSuits) {
    if (
      signals.myLedSuits.has(suit) &&
      signals.partnerAttitude[suit] === 'encourage' &&
      !dummyMayRuff(suit)
    ) {
      return {
        card: selectStandardLeadCard(grouped[suit], {
          isNoTrump,
          isOpeningLead: false,
          tracker,
        }),
        reason: 'continue_partner_encouraged',
      };
    }
  }

  // 3. Honor partner's ENCOURAGING DISCARD (partner pitched high asking for this suit!)
  const discardSuit = signals.partnerPreferredDiscardSuit;
  if (
    discardSuit &&
    discardSuit !== trumpSuit &&
    grouped[discardSuit].length > 0 &&
    !dummyMayRuff(discardSuit) &&
    !(trumpSuit !== null && isUnsupportedAce(grouped[discardSuit]))
  ) {
    return {
      card: selectStandardLeadCard(grouped[discardSuit], {
        isNoTrump,
        isOpeningLead: false,
        isPartnerSuit: true,
        tracker,
      }),
      reason: 'partner_discard_suit',
    };
  }

  // 4. Honor sequence lead in a non-trump suit (skip suits partner discouraged or dummy ruffs)
  for (const suit of nonTrumpSuits) {
    if (dummyMayRuff(suit)) continue;
    if (signals.partnerAttitude[suit] === 'discourage') continue;
    if (openingSequenceScore(grouped[suit], isNoTrump) >= 70) {
      return {
        card: selectStandardLeadCard(grouped[suit], {
          isNoTrump,
          isOpeningLead: false,
          tracker,
        }),
        reason: 'honor_sequence',
      };
    }
  }

  // 5. Return partner's opening lead suit (using standard remaining-count card!)
  if (
    tracker.partnerFirstLeadSuit &&
    tracker.partnerFirstLeadSuit !== trumpSuit &&
    grouped[tracker.partnerFirstLeadSuit].length > 0 &&
    !dummyMayRuff(tracker.partnerFirstLeadSuit) &&
    signals.partnerAttitude[tracker.partnerFirstLeadSuit] !== 'discourage'
  ) {
    return {
      card: selectStandardLeadCard(grouped[tracker.partnerFirstLeadSuit], {
        isNoTrump,
        isOpeningLead: false,
        isPartnerSuit: true,
        isReturningPartnerSuit: true,
        tracker,
      }),
      reason: 'return_partner_lead',
    };
  }

  // 6. Lead THROUGH dummy's strength (sitting before dummy) or UP TO dummy's weakness
  //    (sitting after dummy), factoring in partner's attitude/discouraged signals!
  if (dummyHand && view.dummySeat && nonTrumpSuits.length > 0) {
    const dummyGrouped = groupBySuit(dummyHand);
    const sittingBeforeDummy = nextSeat(view.currentTurn) === view.dummySeat;
    let bestSuit: Suit | null = null;
    let bestScore = -Infinity;

    for (const suit of nonTrumpSuits) {
      const myCards = grouped[suit];
      const dCards = dummyGrouped[suit];
      let score = 0;

      if (trumpSuit !== null && isUnsupportedAce(myCards)) {
        score -= 40;
      }
      if (dummyMayRuff(suit)) {
        score -= 50;
      }
      if (signals.partnerAttitude[suit] === 'encourage') {
        score += 35;
      } else if (signals.partnerAttitude[suit] === 'discourage') {
        score -= 30;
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
        // lead UP TO dummy's weakness; avoid leading into dummy's tenaces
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
      return {
        card: selectStandardLeadCard(grouped[bestSuit], {
          isNoTrump,
          isOpeningLead: false,
          tracker,
        }),
        reason: sittingBeforeDummy
          ? 'through_dummy_strength'
          : 'up_to_dummy_weakness',
      };
    }
  }

  // Fallback: lead from longest non-trump suit (or trump if forced)
  const fallbackPool =
    nonTrumpSuits.length > 0
      ? nonTrumpSuits
      : SUITS.filter((s) => grouped[s].length > 0);
  const longest = [...fallbackPool].sort(
    (a, b) => grouped[b].length - grouped[a].length,
  )[0]!;
  return {
    card: selectStandardLeadCard(grouped[longest], {
      isNoTrump,
      isOpeningLead: false,
      isTrumpSuit: longest === trumpSuit,
      tracker,
    }),
    reason: longest === trumpSuit ? 'safe_trump_lead' : 'longest_suit',
  };
}

/**
 * Picks an affordable spot card for Standard American signaling without
 * sacrificing an honor, master, or honor guard (Kx, Qxx).
 */
function pickAffordableHighSignalCard(
  sameSuitCards: readonly Card[],
  maxSignalRank: number,
  tracker: CardTracker,
): Card | null {
  if (sameSuitCards.length < 2) return null;
  const sortedDesc = [...sameSuitCards].sort((a, b) => b.rank - a.rank);

  // Never unguard Kx (only 2 cards with King) or Qxx (only 3 cards with Queen)?
  // Actually when following suit we MUST play a card from this suit anyway —
  // we just must not play the honor itself or a master card as a signal!
  for (const card of sortedDesc) {
    if (card.rank > maxSignalRank) continue;
    if (isMasterAgainstUnseen(card, tracker)) continue;
    // Must strictly be higher than our lowest card so it actually sends a high signal
    if (card.rank > sortedDesc[sortedDesc.length - 1]!.rank) {
      return card;
    }
  }
  return null;
}

/**
 * Standard American Attitude Signal when following to partner's lead without
 * attempting to win/overtake the trick:
 * - High affordable spot card (<= 9) = ENCOURAGING (holds complementary honor
 *   like Q/K/J, or doubleton for ruff in a suit contract)
 * - Lowest card = DISCOURAGING
 */
export function pickStandardAttitudeFollow(
  legalCards: readonly Card[],
  leadCard: Card,
  trumpSuit: Suit | null,
  hasTrumps: boolean,
  tracker: CardTracker,
  signals: DefenseSignals,
): Card {
  if (legalCards.length <= 1) return legalCards[0]!;

  const suit = leadCard.suit;
  const sortedDesc = [...legalCards].sort((a, b) => b.rank - a.rank);
  const lowest = sortedDesc[sortedDesc.length - 1]!;

  // Only signal attitude on the first round of this suit (or completing a high-low echo on 2nd round -> play lowest)
  if (signals.myFirstPlayedInSuit[suit] !== null) {
    return lowest;
  }

  // Decide whether we want partner to CONTINUE this suit
  const hasAce = sortedDesc.some((c) => c.rank === 14);
  const hasKing = sortedDesc.some((c) => c.rank === 13);
  const hasQueen = sortedDesc.some((c) => c.rank === 12);
  const hasJack = sortedDesc.some((c) => c.rank === 11);

  let wantContinue = false;

  // 1. Complementary honor matching partner's honor lead
  if (leadCard.rank === 14 && (hasKing || hasQueen)) {
    wantContinue = true;
  } else if (leadCard.rank === 13 && (hasAce || hasQueen || hasJack)) {
    wantContinue = true;
  } else if (leadCard.rank === 12 && (hasAce || hasKing)) {
    wantContinue = true;
  } else if (hasAce || hasKing || (hasQueen && hasJack)) {
    wantContinue = true;
  }

  // 2. Doubleton in a suit contract (wanting a 3rd-round ruff!) when we actually hold trumps
  if (
    !wantContinue &&
    trumpSuit !== null &&
    hasTrumps &&
    suit !== trumpSuit &&
    sortedDesc.length === 2 &&
    sortedDesc[0]!.rank <= 10
  ) {
    wantContinue = true;
  }

  if (wantContinue) {
    const highSignal = pickAffordableHighSignalCard(sortedDesc, 9, tracker);
    if (highSignal) return highSignal;
  }

  return lowest;
}

/**
 * Standard American Count Signal when following to declarer/dummy's lead
 * without winning or covering:
 * - High-low with an EVEN number of cards (2, 4, 6)
 * - Low-high with an ODD number of cards (3, 5)
 *
 * Uses only safe low spot cards so signaling never sacrifices a potential stopper/trick.
 */
export function pickStandardCountFollow(
  legalCards: readonly Card[],
  leadCard: Card,
  tracker: CardTracker,
  signals: DefenseSignals,
): Card {
  if (legalCards.length <= 1) return legalCards[0]!;

  const suit = leadCard.suit;
  const sortedDesc = [...legalCards].sort((a, b) => b.rank - a.rank);
  const lowest = sortedDesc[sortedDesc.length - 1]!;

  // Only initiate high-low on the first round of this suit; on later rounds play lowest
  if (signals.myFirstPlayedInSuit[suit] !== null) {
    return lowest;
  }

  const isEvenCount = sortedDesc.length % 2 === 0;
  if (!isEvenCount) {
    return lowest;
  }

  // Safe max rank: up to 9 when declarer/dummy leads an honor (>= J),
  // up to 8 when they lead a spot card (so we never waste a critical 9/10).
  const maxRank = leadCard.rank >= 11 ? 9 : 8;
  const highSignal = pickAffordableHighSignalCard(sortedDesc, maxRank, tracker);
  return highSignal ?? lowest;
}

/**
 * Standard American Defender Discard:
 * - High discard (affordable 7–9) = ENCOURAGING ("Lead this suit!") when we hold
 *   a strong suit (AK / AQ / KQ / AJT) with spare length to afford pitching a spot card.
 * - Low discard (lowest worthless card) = DISCOURAGING ("Don't lead this suit!"),
 *   while protecting masters, trumps, and guarded honors (Kx, Qxx).
 */
export function pickStandardDefenderDiscard(
  legalCards: readonly Card[],
  trumpSuit: Suit | null,
  tracker: CardTracker,
  signals: DefenseSignals,
): Card {
  const grouped = groupBySuit(legalCards);
  const nonTrump = legalCards.filter((c) => c.suit !== trumpSuit);
  const pool = nonTrump.length > 0 ? nonTrump : legalCards;

  // 1. Check if we can make a clean Standard Encouraging Discard (high spot 7–9)
  //    from a strong suit we want partner to lead, if we haven't already made an encouraging discard.
  const alreadyEncouragedAny =
    signals.myEncouragedDiscardSuit !== null ||
    SUITS.some(
      (s) =>
        signals.myLedSuits.has(s) && signals.partnerAttitude[s] === 'encourage',
    );
  if (!alreadyEncouragedAny && nonTrump.length > 0) {
    let bestEncourageCard: Card | null = null;
    let bestEncourageStrength = 0;

    for (const suit of SUITS) {
      if (suit === trumpSuit) continue;
      const cards = grouped[suit];
      if (cards.length < 4) continue; // Keep length/guards in 2–3 card suits

      const hasA = cards.some((c) => c.rank === 14);
      const hasK = cards.some((c) => c.rank === 13);
      const hasQ = cards.some((c) => c.rank === 12);
      const hasJ = cards.some((c) => c.rank === 11);
      const hasT = cards.some((c) => c.rank === 10);

      let strength = 0;
      if (hasA && hasK) strength = 100;
      else if (hasK && hasQ && (hasJ || hasT)) strength = 90;
      else if (hasA && hasQ && (hasJ || hasT)) strength = 85;
      else if (hasK && hasQ) strength = 75;
      else if (hasA && hasQ) strength = 70;
      else if (hasA && hasJ && hasT) strength = 68;

      if (strength > bestEncourageStrength) {
        // Must have an affordable encouraging spot card (7–9) that isn't a master
        const signalCard = cards.find(
          (c) =>
            c.rank >= 7 &&
            c.rank <= 9 &&
            !isMasterAgainstUnseen(c, tracker),
        );
        if (signalCard) {
          bestEncourageStrength = strength;
          bestEncourageCard = signalCard;
        }
      }
    }

    if (bestEncourageCard) {
      return bestEncourageCard;
    }
  }

  // 2. Otherwise, make a Standard Discouraging (low) discard from a weak suit
  //    while avoiding misleadingly high discards from worthless suits.
  let bestCard = pool[0]!;
  let bestScore = -Infinity;

  for (const card of pool) {
    const suitCards = grouped[card.suit];
    let discardScore = 0;

    // Strongly prefer low discouraging cards
    discardScore += (15 - card.rank) * 5;

    // Penalize pitching a high spot card (>= 7) from a weak suit so partner doesn't misread it as encouraging!
    if (card.rank >= 7 && suitCards[0]!.rank <= 11) {
      discardScore -= 18;
    }

    // Heavy penalty for discarding a master card
    if (isMasterAgainstUnseen(card, tracker)) {
      discardScore -= 120;
    }

    // Protect guarded honors (Kx -> don't blank K; Qxx -> don't unguard Q)
    const hasKing = suitCards.some((c) => c.rank === 13);
    const hasQueen = suitCards.some((c) => c.rank === 12);
    if (hasKing && card.rank < 13 && suitCards.length === 2) {
      discardScore -= 50;
    }
    if (hasQueen && card.rank < 12 && suitCards.length <= 3) {
      discardScore -= 30;
    }

    // Prefer discarding from longer weak suits (don't weaken strong suits)
    discardScore += suitCards.length * 3;
    if (suitCards[0]!.rank <= 10) {
      discardScore += 14;
    }

    if (discardScore > bestScore) {
      bestScore = discardScore;
      bestCard = card;
    }
  }

  return bestCard;
}

/**
 * Checks whether 2nd-hand defender should COVER an honor led by declarer/dummy.
 * Standard American rule: "Cover an honor with an honor — cover the LAST
 * touching honor when dummy's touching sequence is visible!"
 */
export function shouldDefenderCoverHonor(
  view: SanitizedGameView,
  ledPlay: TrickPlay,
  legalCards: readonly Card[],
): boolean {
  const ledCard = ledPlay.card;
  if (ledCard.rank < 11 || ledCard.rank > 13) {
    return false;
  }

  // If Dummy led the honor, check whether Dummy STILL holds an immediately touching lower honor
  // (e.g., Dummy led Q from QJ10 -> Dummy still holds J -> duck the first honor with Kxx!)
  if (
    view.dummyRevealed &&
    view.dummyHand &&
    view.dummySeat === ledPlay.seat &&
    legalCards.length >= 3
  ) {
    const dummyStillHasTouchingLower = view.dummyHand.some(
      (c) => c.suit === ledCard.suit && c.rank === ledCard.rank - 1,
    );
    if (dummyStillHasTouchingLower) {
      return false;
    }
  }

  return true;
}

/**
 * Checks whether 3rd-hand defender should UNBLOCK a doubleton higher honor
 * on partner's honor lead (e.g., Ax over partner's K, or Kx over partner's Q)
 * in No Trump (or when partner's suit is running).
 */
export function shouldDefenderUnblockPartnerHonor(
  partnerCard: Card,
  legalCards: readonly Card[],
  trumpSuit: Suit | null,
): Card | null {
  if (legalCards.length !== 2) return null;
  if (trumpSuit !== null) return null; // Unblocking doubleton honor is primarily an NT rule

  const sortedDesc = [...legalCards].sort((a, b) => b.rank - a.rank);
  const hi = sortedDesc[0]!;
  // Ax over partner's K, Kx over partner's Q, or Qx over partner's A (unblock Q on Ace lead in NT)
  if (hi.rank === 14 && partnerCard.rank === 13) return hi;
  if (hi.rank === 13 && partnerCard.rank === 12) return hi;
  if (hi.rank === 12 && partnerCard.rank === 14) return hi;
  return null;
}

/**
 * Checks for Standard American **3rd-hand finesse against Dummy**:
 * When Dummy played low in 2nd seat, Dummy still holds a threatening honor (K/Q/J),
 * and 3rd hand holds a tenace surrounding Dummy's honor (e.g. AQ over Dummy's K,
 * AJ over Dummy's Q, KT over Dummy's J), play the lower card of the tenace
 * instead of crashing the higher honor and setting up Dummy!
 */
export function findThirdHandFinesseAgainstDummy(
  view: SanitizedGameView,
  leadSuit: Suit,
  winningStrength: number,
  legalCards: readonly Card[],
): Card | null {
  if (!view.dummyRevealed || !view.dummyHand || !view.dummySeat) return null;
  if (view.currentTrick.length !== 2) return null;

  // Only applies when Dummy just played in 2nd seat (trick[1].seat === dummySeat)
  const secondPlay = view.currentTrick[1]!;
  if (secondPlay.seat !== view.dummySeat) return null;

  const dummyRemaining = view.dummyHand
    .filter((c) => c.suit === leadSuit)
    .sort((a, b) => b.rank - a.rank);
  if (dummyRemaining.length === 0) return null;

  const dummyTop = dummyRemaining[0]!.rank;
  if (dummyTop < 11 || dummyTop > 13) return null; // J, Q, or K still in dummy

  const sortedDesc = [...legalCards].sort((a, b) => b.rank - a.rank);
  const higher = sortedDesc.find((c) => c.rank > dummyTop);
  const justBelow = sortedDesc.find(
    (c) => c.rank === dummyTop - 1 && c.rank > winningStrength,
  );

  // Example: Dummy holds Qxx (dummyTop=12), we hold AJx -> higher=A(14), justBelow=J(11)!
  // Or Dummy holds Kxx (dummyTop=13), we hold AQx -> higher=A(14), justBelow=Q(12)!
  // Or Dummy holds Jxx (dummyTop=11), we hold KTx -> higher=K(13), justBelow=10(10)!
  if (higher && justBelow) {
    return justBelow;
  }

  return null;
}
