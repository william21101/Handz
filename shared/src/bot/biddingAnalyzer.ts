import {
  SUITS,
  type BidCall,
  type BidEntry,
  type BidLevel,
  type Card,
  type HandzLevel,
  type SanitizedGameView,
  type Seat,
  type Strain,
  type Suit,
  type Vulnerability,
} from '../types.js';
import { calculateHcp } from '../engine/deck.js';
import { getLevelConfig, isSideVulnerable } from '../engine/levels.js';
import {
  applyBid,
  isContractBid,
  makeStrainBid,
  parseContractBid,
} from '../engine/auction.js';
import {
  createGame,
  partnerOf,
  partnershipOf,
  sanitizeViewForSeat,
} from '../engine/rules.js';
import {
  analyzeLevel9Auction,
  applySlamAceCheck,
  calculateDistributionalBonus,
  chooseSmartBid,
  chooseSmartStrain,
  countAces,
  countHonors,
  countSuits,
  evaluateCombinedFit,
  gameLevelForStrain,
  hasStopper,
  isBalanced,
  requiredHcpForContract,
  selectBestStrain,
  suitHcp,
  targetLevelForStrength,
  type Level9AuctionInfo,
} from './bidding.js';

// ============================================================================
// Public Types
// ============================================================================

export type BidCategory =
  | 'opening'
  | 'response'
  | 'rebid'
  | 'overcall'
  | 'takeout_double'
  | 'penalty_double'
  | 'redouble'
  | 'stayman'
  | 'blackwood'
  | 'reveal'
  | 'game_bid'
  | 'slam_bid'
  | 'partscore'
  | 'competitive'
  | 'pass'
  | 'choose_strain'
  | 'waiting';

export type BidAlternativeVerdict =
  | 'optimal'
  | 'reasonable'
  | 'underbid'
  | 'overbid'
  | 'wrong_strain'
  | 'risky'
  | 'missed_fit'
  | 'missed_double'
  | 'missed_reveal'
  | 'illegal';

export interface DecodedAuctionCall {
  index: number;
  seat: Seat;
  bid: BidCall;
  meaning: string;
  isArtificial: boolean;
  hcpHint?: string;
}

export interface HandEvaluationSummary {
  hcp: number;
  honors: number;
  aces: number;
  suitLengths: Record<Suit, number>;
  suitHcp: Record<Suit, number>;
  balanced: boolean;
  shapeLabel: string;
  distributionPoints: number;
  effectivePoints: number;
  longestSuit: Suit;
  stoppers: Record<Suit, boolean>;
}

export interface PartnershipEvaluationSummary {
  partnerSeat: Seat;
  partnerSheetVisible: boolean;
  partnerSuits: Record<Suit, number> | null;
  partnerHcp: number | null;
  combinedHcp: number | null;
  effectiveCombinedPoints: number | null;
  partnerInferredMinHcp: number | null;
  partnerInferredRange: string | null;
  bestStrain: Strain | null;
  fitLength: number;
  opponentBidSuits: Suit[];
  stopsOpponentSuits: boolean;
  ourSideVulnerable: boolean;
  opponentsVulnerable: boolean;
}

export interface BidAlternative {
  bid: BidCall;
  verdict: BidAlternativeVerdict;
  reason: string;
}

export interface BidAnalysis {
  level: HandzLevel;
  levelTitle: string;
  phase: 'bidding' | 'choose_strain';
  seat: Seat;
  isYourTurn: boolean;
  recommendedCall: BidCall | null;
  recommendedStrain: Strain | null;
  recommendedLabel: string;
  category: BidCategory;
  headline: string;
  reasons: string[];
  handSummary: HandEvaluationSummary;
  partnershipSummary: PartnershipEvaluationSummary;
  auctionDecoded: DecodedAuctionCall[];
  alternatives: BidAlternative[];
  verifiedHcpNumbers: number[];
  forbiddenConcepts: string[];
  levelRulesSummary: string;
}

export interface BidComparison {
  candidateBid: BidCall;
  isLegal: boolean;
  matchesRecommendation: boolean;
  verdict: BidAlternativeVerdict;
  headline: string;
  explanation: string;
  keyDifferences: string[];
}

export type AuctionReviewGrade =
  | 'Optimal'
  | 'Reasonable'
  | 'Underbid'
  | 'Overbid'
  | 'Wrong Strain'
  | 'Missed Fit'
  | 'Missed Double'
  | 'Missed Reveal'
  | 'Risky';

export interface AuctionReviewEntry {
  auctionIndex: number;
  seat: Seat;
  actualBid: BidCall;
  recommendedBid: BidCall;
  grade: AuctionReviewGrade;
  isOptimal: boolean;
  explanation: string;
}

export interface AuctionReviewInput {
  level: HandzLevel;
  vulnerability: Vulnerability;
  dealer: Seat;
  allHands: Record<Seat, Card[]>;
  auction: BidEntry[];
  viewerSeat: Seat;
}

// ============================================================================
// Display & Level Vocabulary Helpers
// ============================================================================

const SUIT_SYMBOL: Record<Suit, string> = {
  S: '♠',
  H: '♥',
  D: '♦',
  C: '♣',
};

const SUIT_NAME: Record<Suit, string> = {
  S: 'Spades',
  H: 'Hearts',
  D: 'Diamonds',
  C: 'Clubs',
};

export function formatStrainLabel(strain: Strain): string {
  if (strain === 'NT') return 'NT (No Trump)';
  return `${SUIT_SYMBOL[strain]} ${SUIT_NAME[strain]}`;
}

export function formatBidCall(call: BidCall): string {
  if (call === 'P') return 'Pass';
  if (call === 'R') return 'Reveal (R)';
  if (call === 'X') return 'Double (X)';
  if (call === 'XX') return 'Redouble (XX)';
  const parsed = parseContractBid(call);
  if (!parsed) return call;
  if (!parsed.strain) return `Level ${parsed.level}`;
  if (parsed.strain === 'NT') return `${parsed.level}NT`;
  return `${parsed.level}${SUIT_SYMBOL[parsed.strain]}`;
}

export function formatBidCallCompact(call: BidCall): string {
  if (call === 'P') return 'Pass';
  if (call === 'R') return 'R';
  if (call === 'X') return 'X';
  if (call === 'XX') return 'XX';
  const parsed = parseContractBid(call);
  if (!parsed) return call;
  if (!parsed.strain) return String(parsed.level);
  if (parsed.strain === 'NT') return `${parsed.level}NT`;
  return `${parsed.level}${SUIT_SYMBOL[parsed.strain]}`;
}

export function getForbiddenConceptsForLevel(level: HandzLevel): string[] {
  switch (level) {
    case 1:
    case 2:
      return [
        'HCP',
        'High Card Points',
        'High-Card Points',
        'Game bonus',
        'Slam',
        'Small Slam',
        'Grand Slam',
        'Double',
        'Redouble',
        'Vulnerability',
        'Vulnerable',
        'Reveal',
        'Stayman',
        'Blackwood',
        'Jacoby Transfer',
        'Gerber',
        'Takeout Double',
        'Penalty Double',
        'Weak Two',
      ];
    case 3:
      return [
        'Slam',
        'Small Slam',
        'Grand Slam',
        'Double',
        'Redouble',
        'Vulnerability',
        'Vulnerable',
        'Reveal',
        'Stayman',
        'Blackwood',
        'Jacoby Transfer',
        'Gerber',
        'Takeout Double',
        'Penalty Double',
      ];
    case 4:
    case 5:
      return [
        'Double',
        'Redouble',
        'Vulnerability',
        'Vulnerable',
        'Reveal',
        'Stayman',
        'Blackwood',
        'Jacoby Transfer',
        'Gerber',
        'Takeout Double',
        'Penalty Double',
      ];
    case 6:
      return [
        'Vulnerability',
        'Vulnerable',
        'Reveal',
        'Stayman',
        'Blackwood',
        'Jacoby Transfer',
        'Gerber',
      ];
    case 7:
    case 8:
      return ['Reveal', 'Stayman', 'Blackwood', 'Jacoby Transfer', 'Gerber'];
    case 9:
      return ['Stayman', 'Blackwood', 'Jacoby Transfer', 'Gerber'];
    case 10:
      return [
        'Fact Sheet',
        'Jacoby Transfer',
        'Gerber',
        'Roman Keycard',
        'RKCB',
        'Splinter',
        'Michaels',
        'Negative Double',
      ];
  }
}

export function getLevelRulesSummary(level: HandzLevel): string {
  switch (level) {
    case 1:
      return 'Level 1 is play-only with no auction and live suit counts.';
    case 2:
      return 'Level 2 (Suit Counts & Bidding): Open starting suit counts only (no HCP). Bid levels 1–7, then winner picks trump or NT. Aim for an 8+ card fit and count honors (10, J, Q, K, A).';
    case 3:
      return 'Level 3 (HCP & Game Bonus): Open Fact Sheets show suit counts and HCP. Bid levels 1–7, then winner picks strain. All strains score 30/trick; Level 4+ earns the +250 Game bonus (~25 combined HCP with a fit).';
    case 4:
      return 'Level 4 (Strains & Slams): Open Fact Sheets with HCP. Bid levels 1–7, then winner picks strain. Game is 3NT (25+ HCP), 4♥/4♠ (25+ pts), or 5♣/5♦ (28+ pts). Small Slam at 6 (33+ pts), Grand Slam at 7 (37+ pts).';
    case 5:
      return 'Level 5 (Level & Strain): Open Fact Sheets with HCP. Bid level and strain directly in rank order (♣ < ♦ < ♥ < ♠ < NT). Game is 3NT, 4♥/4♠, or 5♣/5♦; Slams at 6 and 7.';
    case 6:
      return 'Level 6 (Doubles & Redoubles): Open Fact Sheets with HCP, direct level + strain bidding, plus Penalty Double (X) and Redouble (XX). No vulnerability yet.';
    case 7:
      return 'Level 7 (Vulnerability): Open Fact Sheets with HCP, level + strain bidding, Double/Redouble, and board vulnerability affecting Game, Slam, and doubled undertrick scores.';
    case 8:
      return 'Level 8 (Memory Flip): Same bidding rules as Level 7; Fact Sheets are visible during the auction and flip face-down after Trick 1.';
    case 9:
      return 'Level 9 (Pass, Bid, Reveal): Fact Sheets start hidden. Strong hands (15+ HCP) usually bid naturally to stay hidden; weaker hands choose Reveal (R) so partner can place the contract. First bidder of the strain declares.';
    case 10:
      return 'Level 10 (Bridge Graduation — Standard American): No Fact Sheets. Natural 5-card majors (12–21 HCP), 1NT (15–17 bal), 2NT (20–21 bal), Strong 2♣ (22+, 2♦ waiting), Stayman 2♣ over 1NT, natural weak 2♥/2♠ sign-offs over 1NT, Weak Twos (2♦/2♥/2♠), 3-level preempts, Takeout & Penalty Doubles, and 4NT Blackwood Ace Ask.';
  }
}

// ============================================================================
// Hand & Partnership Evaluation Helpers
// ============================================================================

function computeShapeLabel(counts: Record<Suit, number>): string {
  const sorted = [counts.S, counts.H, counts.D, counts.C].sort((a, b) => b - a);
  return sorted.join('-');
}

function getLongestSuit(
  hand: readonly Card[],
  counts: Record<Suit, number>,
): Suit {
  let best: Suit = 'S';
  for (const suit of SUITS) {
    if (
      counts[suit] > counts[best] ||
      (counts[suit] === counts[best] &&
        suitHcp(hand, suit) > suitHcp(hand, best))
    ) {
      best = suit;
    }
  }
  return best;
}

function buildHandSummary(
  hand: readonly Card[],
  distributionPoints = 0,
): HandEvaluationSummary {
  const suitLengths = countSuits(hand);
  const hcp = calculateHcp(hand);
  const sHcp: Record<Suit, number> = {
    S: suitHcp(hand, 'S'),
    H: suitHcp(hand, 'H'),
    D: suitHcp(hand, 'D'),
    C: suitHcp(hand, 'C'),
  };
  return {
    hcp,
    honors: countHonors(hand),
    aces: countAces(hand),
    suitLengths,
    suitHcp: sHcp,
    balanced: isBalanced(suitLengths),
    shapeLabel: computeShapeLabel(suitLengths),
    distributionPoints,
    effectivePoints: hcp + distributionPoints,
    longestSuit: getLongestSuit(hand, suitLengths),
    stoppers: {
      S: hasStopper(hand, 'S'),
      H: hasStopper(hand, 'H'),
      D: hasStopper(hand, 'D'),
      C: hasStopper(hand, 'C'),
    },
  };
}

function inferLevel10PartnerRange(
  view: SanitizedGameView,
  seat: Seat,
  partner: Seat,
  info: Level9AuctionInfo,
): string | null {
  const partnerNonPass = view.auction.filter(
    (e) => e.seat === partner && e.bid !== 'P',
  );
  if (partnerNonPass.length === 0) {
    const partnerPassed = view.auction.some(
      (e) => e.seat === partner && e.bid === 'P',
    );
    return partnerPassed ? 'Passed (under 12 HCP)' : 'Has not bid yet';
  }

  const first = partnerNonPass[0]!;
  if (first.bid === 'X') {
    return info.partnerMinHcp >= 12 ? `${info.partnerMinHcp}+ HCP` : '12+ HCP';
  }
  const parsed = parseContractBid(first.bid);
  if (!parsed?.strain) return null;

  const partnerOpened = info.firstContractEntry?.seat === partner;
  if (partnerOpened && partnerNonPass.length === 1) {
    if (parsed.level === 2 && parsed.strain === 'C') return '22+ HCP';
    if (parsed.level === 2 && parsed.strain === 'NT') return '20–21 HCP';
    if (parsed.level === 1 && parsed.strain === 'NT') return '15–17 HCP';
    if (parsed.level === 1) return '12–21 HCP';
    if (parsed.level === 2 || parsed.level === 3) return '6–10 HCP';
  }

  if (info.partnerMinHcp > 0) {
    return `${info.partnerMinHcp}+ HCP`;
  }
  if (
    info.firstContractEntry?.seat === seat &&
    first.bid === '2D' &&
    info.firstContractEntry.level === 2 &&
    info.firstContractEntry.strain === 'C'
  ) {
    return '0–7 HCP (waiting)';
  }
  return 'Limited / natural';
}

// ============================================================================
// Auction History Decoder (Levels 2–10)
// ============================================================================

export function decodeAuctionHistory(
  view: SanitizedGameView,
  viewerSeat?: Seat,
): DecodedAuctionCall[] {
  const config = getLevelConfig(view.level);
  const auction = view.auction;
  const decoded: DecodedAuctionCall[] = [];

  if (config.auctionKind === 'none' || auction.length === 0) {
    return decoded;
  }

  // Track running auction state for accurate contextual meanings
  type TrackedHighest = {
    seat: Seat;
    level: BidLevel;
    strain?: Strain;
    doubled: 'none' | 'X' | 'XX';
    doubledBy?: Seat;
  };
  let firstContract: { seat: Seat; level: BidLevel; strain?: Strain } | null =
    null;
  const highestState: { value: TrackedHighest | null } = { value: null };
  const firstBidBySeat: Partial<
    Record<Seat, { level: BidLevel; strain?: Strain }>
  > = {};
  const nonPassCountBySeat: Record<Seat, number> = { N: 0, E: 0, S: 0, W: 0 };
  const staymanBySeat = new Set<Seat>();
  const revealedSeats = new Set<Seat>();
  const naturalSuitsBySide: Record<'NS' | 'EW', Set<Suit>> = {
    NS: new Set<Suit>(),
    EW: new Set<Suit>(),
  };
  const lastBidBySide: Partial<
    Record<'NS' | 'EW', { level: BidLevel; strain?: Strain; isArtificial: boolean }>
  > = {};
  const blackwoodActiveBySide: Record<'NS' | 'EW', boolean> = {
    NS: false,
    EW: false,
  };
  const takeoutDoubleBySeat = new Set<Seat>();

  for (let i = 0; i < auction.length; i++) {
    const entry = auction[i]!;
    const seat = entry.seat;
    const partner = partnerOf(seat);
    const side = partnershipOf(seat);
    const bid = entry.bid;
    const currentHighest = highestState.value;

    const prevOwnFirst = firstBidBySeat[seat] ?? null;
    const prevPartnerFirst = firstBidBySeat[partner] ?? null;
    const seatNonPassBefore = nonPassCountBySeat[seat];
    const partnerNonPassBefore = nonPassCountBySeat[partner];

    if (bid === 'P') {
      const meaning =
        currentHighest === null
          ? 'Pass — declines to open'
          : partnershipOf(currentHighest.seat) === side
            ? 'Pass — accepts partner’s call'
            : currentHighest.doubled === 'X' &&
                currentHighest.doubledBy === partner &&
                !takeoutDoubleBySeat.has(partner)
              ? 'Pass — sits for partner’s Penalty Double'
              : 'Pass — declines to bid higher';
      decoded.push({ index: i, seat, bid, meaning, isArtificial: false });
      continue;
    }

    if (bid === 'R') {
      revealedSeats.add(seat);
      nonPassCountBySeat[seat] += 1;
      decoded.push({
        index: i,
        seat,
        bid,
        meaning:
          'Reveal — flips Fact Sheet face-up so partner can see suit lengths and HCP',
        isArtificial: true,
      });
      continue;
    }

    if (bid === 'XX') {
      nonPassCountBySeat[seat] += 1;
      if (currentHighest !== null) {
        highestState.value = {
          ...currentHighest,
          doubled: 'XX',
          doubledBy: seat,
        };
      }
      decoded.push({
        index: i,
        seat,
        bid,
        meaning:
          'Redouble — confident of making the doubled contract for extra points',
        isArtificial: false,
      });
      continue;
    }

    if (bid === 'X') {
      nonPassCountBySeat[seat] += 1;
      let meaning =
        'Penalty Double — challenges opponents to make their contract';
      let isArtificial = false;
      let hcpHint: string | undefined;

      if (
        view.level === 10 &&
        currentHighest !== null &&
        currentHighest.strain !== undefined &&
        currentHighest.strain !== 'NT'
      ) {
        const oppSuit: Suit = currentHighest.strain;
        const isTurn1Takeout =
          seatNonPassBefore === 0 &&
          partnerNonPassBefore === 0 &&
          currentHighest.level <= 2;
        const isReopeningTakeout =
          seatNonPassBefore === 1 &&
          prevOwnFirst !== null &&
          partnerNonPassBefore === 0 &&
          currentHighest.level === 1;

        if (isTurn1Takeout) {
          meaning = `Takeout Double of ${formatBidCallCompact(
            makeStrainBid(currentHighest.level, oppSuit),
          )} — 12+ HCP, short in opponent’s suit, asking partner to pick an unbid suit`;
          isArtificial = true;
          hcpHint = '12+ HCP';
          takeoutDoubleBySeat.add(seat);
        } else if (isReopeningTakeout) {
          meaning = `Reopening Takeout Double — strong opener (18+ HCP) with shortness in ${SUIT_NAME[oppSuit]}`;
          isArtificial = true;
          hcpHint = '18+ HCP';
          takeoutDoubleBySeat.add(seat);
        }
      }

      if (currentHighest !== null) {
        highestState.value = {
          ...currentHighest,
          doubled: 'X',
          doubledBy: seat,
        };
      }
      decoded.push({ index: i, seat, bid, meaning, isArtificial, hcpHint });
      continue;
    }

    // Contract bid
    const parsed = parseContractBid(bid)!;
    const isOpening = firstContract === null;
    let meaning = '';
    let isArtificial = false;
    let hcpHint: string | undefined;

    if (config.auctionKind === 'level_only') {
      // Levels 2–4
      const targetTricks = 6 + parsed.level;
      if (view.level === 2) {
        if (isOpening) {
          meaning = `Opens bidding at Level ${parsed.level} (aiming for ${targetTricks}+ tricks)`;
        } else if (
          currentHighest &&
          partnershipOf(currentHighest.seat) === side
        ) {
          meaning = `Raises partnership to Level ${parsed.level} (${targetTricks}+ tricks)`;
        } else {
          meaning = `Outbids opponents at Level ${parsed.level} (${targetTricks}+ tricks)`;
        }
      } else if (view.level === 3) {
        const tag = parsed.level >= 4 ? ' — Game bid (+250 bonus)' : '';
        meaning = isOpening
          ? `Opens at Level ${parsed.level} (${targetTricks} tricks)${tag}`
          : currentHighest && partnershipOf(currentHighest.seat) === side
            ? `Raises to Level ${parsed.level}${tag}`
            : `Competes at Level ${parsed.level}${tag}`;
      } else {
        const tag =
          parsed.level === 7
            ? ' — Grand Slam'
            : parsed.level === 6
              ? ' — Small Slam'
              : parsed.level >= 3
                ? ' — Game-zone bid'
                : '';
        meaning = isOpening
          ? `Opens at Level ${parsed.level} (${targetTricks} tricks)${tag}`
          : currentHighest && partnershipOf(currentHighest.seat) === side
            ? `Raises to Level ${parsed.level}${tag}`
            : `Competes at Level ${parsed.level}${tag}`;
      }
    } else if (view.level < 10) {
      // Levels 5–9 (Fact Sheets, direct level + strain)
      const strain = parsed.strain!;
      const gameLvl = gameLevelForStrain(strain, view.level);
      const strainText = formatStrainLabel(strain);
      const levelTag =
        parsed.level === 7
          ? 'Grand Slam'
          : parsed.level === 6
            ? 'Small Slam'
            : parsed.level >= gameLvl
              ? 'Game bid'
              : 'Partscore';

      if (view.level === 9) {
        if (revealedSeats.has(partner)) {
          meaning = `${levelTag} in ${strainText} — placing contract using partner’s revealed Fact Sheet`;
        } else if (isOpening) {
          meaning = `Natural opening in ${strainText} — stays hidden (typically 15+ HCP)`;
          hcpHint = '15+ HCP';
        } else {
          meaning = `${levelTag} in ${strainText} — natural bid while staying hidden`;
        }
      } else if (isOpening) {
        meaning = `Opens ${levelTag.toLowerCase()} in ${strainText}`;
      } else if (currentHighest && partnershipOf(currentHighest.seat) === side) {
        meaning =
          currentHighest.strain === strain
            ? `Raises to ${formatBidCall(bid)} (${levelTag})`
            : `Switches strain to ${formatBidCall(bid)} (${levelTag})`;
      } else {
        meaning = `Competes with ${formatBidCall(bid)} (${levelTag})`;
      }
    } else {
      // Level 10 — Standard American
      const strain = parsed.strain!;
      const prevSideBid = lastBidBySide[side];
      const oppHasBid = firstContract !== null && partnershipOf(firstContract.seat) !== side;

      if (
        blackwoodActiveBySide[side] &&
        parsed.level === 5 &&
        strain !== 'NT'
      ) {
        isArtificial = true;
        const aceText =
          strain === 'C'
            ? '0 or 4 Aces'
            : strain === 'D'
              ? '1 Ace'
              : strain === 'H'
                ? '2 Aces'
                : '3 Aces';
        meaning = `Blackwood Ace response — shows ${aceText}`;
        blackwoodActiveBySide[side] = false;
      } else if (
        parsed.level === 4 &&
        strain === 'NT' &&
        (naturalSuitsBySide[side].size > 0 &&
          prevSideBid !== undefined &&
          !prevSideBid.isArtificial &&
          prevSideBid.strain !== 'NT')
      ) {
        isArtificial = true;
        blackwoodActiveBySide[side] = true;
        meaning =
          'Blackwood 4NT Ace Ask — asks partner how many Aces they hold for Slam';
      } else if (isOpening) {
        if (parsed.level === 2 && strain === 'C') {
          isArtificial = true;
          meaning = 'Strong artificial opening (22+ HCP, game-forcing)';
          hcpHint = '22+ HCP';
        } else if (parsed.level === 2 && strain === 'NT') {
          meaning = 'Balanced strong opening (20–21 HCP, no 5-card major)';
          hcpHint = '20–21 HCP';
        } else if (parsed.level === 1 && strain === 'NT') {
          meaning = 'Balanced opening (15–17 HCP, no 5-card major)';
          hcpHint = '15–17 HCP';
        } else if (parsed.level === 1 && (strain === 'S' || strain === 'H')) {
          meaning = `Natural major opening (12–21 HCP, 5+ ${SUIT_NAME[strain]})`;
          hcpHint = '12–21 HCP';
        } else if (parsed.level === 1 && strain === 'D') {
          meaning = 'Natural minor opening (12–21 HCP, 4+ Diamonds)';
          hcpHint = '12–21 HCP';
        } else if (parsed.level === 1 && strain === 'C') {
          meaning = 'Natural minor opening (12–21 HCP, 3+ Clubs)';
          hcpHint = '12–21 HCP';
        } else if (parsed.level === 2 && strain !== 'NT') {
          meaning = `Weak Two preempt (6–10 HCP, 6-card ${SUIT_NAME[strain]} suit)`;
          hcpHint = '6–10 HCP';
        } else if (parsed.level === 3 && strain !== 'NT') {
          meaning = `Preemptive opening (6–10 HCP, 7+ ${SUIT_NAME[strain]})`;
          hcpHint = '6–10 HCP';
        } else {
          meaning = `High-level opening in ${formatStrainLabel(strain)}`;
        }
      } else if (
        seatNonPassBefore === 0 &&
        partnerNonPassBefore === 0 &&
        oppHasBid
      ) {
        // Direct overcall
        if (parsed.level === 1 && strain === 'NT') {
          meaning =
            '1NT overcall (15–18 HCP, balanced, with stopper in opponent’s suit)';
          hcpHint = '15–18 HCP';
        } else if (strain !== 'NT' && parsed.level === 1) {
          meaning = `1-level overcall (10+ HCP, 5+ ${SUIT_NAME[strain]})`;
          hcpHint = '10+ HCP';
        } else if (strain !== 'NT' && parsed.level === 2) {
          meaning = `2-level overcall (13+ HCP, 5+ ${SUIT_NAME[strain]})`;
          hcpHint = '13+ HCP';
        } else {
          meaning = `Competitive overcall in ${formatStrainLabel(strain)}`;
        }
      } else if (
        seatNonPassBefore === 0 &&
        takeoutDoubleBySeat.has(partner) &&
        prevPartnerFirst === null
      ) {
        // Response to partner's Takeout Double
        if (
          parsed.level === 4 &&
          (strain === 'S' || strain === 'H')
        ) {
          meaning = `Game response to Takeout Double (12+ HCP, 4+ ${SUIT_NAME[strain]})`;
          hcpHint = '12+ HCP';
        } else if (parsed.level === 3 && strain === 'NT') {
          meaning =
            'Game 3NT response to Takeout Double (12+ HCP, stopper in opponent’s suit)';
          hcpHint = '12+ HCP';
        } else if (
          currentHighest &&
          parsed.level >= currentHighest.level + 2
        ) {
          meaning = `Invitational jump response to Takeout Double (9–11 HCP, ${formatStrainLabel(strain)})`;
          hcpHint = '9–11 HCP';
        } else {
          meaning = `Forced response to Takeout Double — longest unbid suit (${formatStrainLabel(strain)})`;
          hcpHint = '0–8 HCP';
        }
      } else if (
        prevOwnFirst === null &&
        prevPartnerFirst !== null &&
        prevPartnerFirst.level === 1 &&
        prevPartnerFirst.strain === 'NT'
      ) {
        // First response to partner's 1NT
        if (parsed.level === 2 && strain === 'C') {
          isArtificial = true;
          staymanBySeat.add(seat);
          meaning =
            'Stayman 2♣ — artificial ask for a 4-card major (8+ HCP)';
          hcpHint = '8+ HCP';
        } else if (parsed.level === 2 && (strain === 'H' || strain === 'S')) {
          meaning = `Natural weak sign-off (0–7 HCP, 5+ ${SUIT_NAME[strain]})`;
          hcpHint = '0–7 HCP';
        } else if (parsed.level === 2 && strain === 'NT') {
          meaning = 'Invitational 2NT (8–9 HCP, balanced)';
          hcpHint = '8–9 HCP';
        } else if (parsed.level === 3 && (strain === 'H' || strain === 'S')) {
          meaning = `Natural invitational (8–9 HCP, 5+ ${SUIT_NAME[strain]})`;
          hcpHint = '8–9 HCP';
        } else if (
          (parsed.level === 3 && strain === 'NT') ||
          (parsed.level === 4 && (strain === 'H' || strain === 'S'))
        ) {
          meaning = `Game bid opposite 1NT (10+ HCP)`;
          hcpHint = '10+ HCP';
        } else if (parsed.level === 4 && strain === 'NT') {
          meaning =
            'Quantitative 4NT slam invite (16–17 HCP, asks opener to bid 6NT with maximum)';
          hcpHint = '16–17 HCP';
        } else if (parsed.level === 6 && strain === 'NT') {
          meaning = 'Direct Small Slam opposite 1NT (17–18+ HCP)';
          hcpHint = '17+ HCP';
        } else {
          meaning = `Natural response to 1NT in ${formatStrainLabel(strain)}`;
        }
      } else if (
        prevOwnFirst?.level === 1 &&
        prevOwnFirst.strain === 'NT' &&
        staymanBySeat.has(partner) &&
        parsed.level === 2
      ) {
        // Stayman reply by 1NT opener
        if (strain === 'D') {
          isArtificial = true;
          meaning = 'Stayman denial (2♦) — no 4-card major';
        } else if (strain === 'H') {
          meaning = 'Stayman reply — shows 4+ Hearts';
        } else if (strain === 'S') {
          meaning = 'Stayman reply — shows 4+ Spades (no 4 Hearts)';
        } else {
          meaning = `Natural continuation after Stayman`;
        }
      } else if (
        prevOwnFirst === null &&
        firstContract !== null &&
        firstContract.seat === partner &&
        firstContract.level === 2 &&
        firstContract.strain === 'C'
      ) {
        // First response to Strong 2C
        if (parsed.level === 2 && strain === 'D') {
          isArtificial = true;
          meaning =
            'Artificial 2♦ waiting response — asks opener to describe their strong hand';
        } else if (parsed.level === 2 && (strain === 'H' || strain === 'S')) {
          meaning = `Positive response to 2♣ (8+ HCP, 5+ ${SUIT_NAME[strain]})`;
          hcpHint = '8+ HCP';
        } else if (parsed.level === 2 && strain === 'NT') {
          meaning = 'Positive balanced response to 2♣ (8+ HCP)';
          hcpHint = '8+ HCP';
        } else {
          meaning = `Continuation over strong 2♣`;
        }
      } else if (
        prevOwnFirst === null &&
        prevPartnerFirst?.level === 2 &&
        prevPartnerFirst.strain === 'NT'
      ) {
        if (parsed.level === 6 && strain === 'NT') {
          meaning = 'Small Slam opposite 2NT (13+ HCP)';
          hcpHint = '13+ HCP';
        } else if (parsed.level === 4 && (strain === 'H' || strain === 'S')) {
          meaning = `Major Game opposite 2NT (5+ HCP, 5+ ${SUIT_NAME[strain]})`;
          hcpHint = '5+ HCP';
        } else if (parsed.level === 3 && strain === 'NT') {
          meaning = 'Game 3NT opposite 2NT (5+ HCP)';
          hcpHint = '5+ HCP';
        } else {
          meaning = `Natural response to 2NT`;
        }
      } else if (
        prevOwnFirst === null &&
        prevPartnerFirst?.level === 1 &&
        prevPartnerFirst.strain &&
        prevPartnerFirst.strain !== 'NT'
      ) {
        // First response to partner's 1-level suit opening/overcall
        const pSuit = prevPartnerFirst.strain;
        if (strain === pSuit) {
          if (parsed.level === 2) {
            meaning = `Single raise of ${SUIT_NAME[pSuit]} (6–9 dummy points, fit)`;
            hcpHint = '6–9 pts';
          } else if (parsed.level === 3) {
            meaning = oppHasBid
              ? `Competitive / invitational raise of ${SUIT_NAME[pSuit]}`
              : `Invitational limit raise of ${SUIT_NAME[pSuit]} (10–12 dummy points)`;
            hcpHint = oppHasBid ? undefined : '10–12 pts';
          } else if (parsed.level === 4 && (pSuit === 'S' || pSuit === 'H')) {
            meaning = `Game raise in ${SUIT_NAME[pSuit]} (13+ dummy points, 3+ support)`;
            hcpHint = '13+ pts';
          } else {
            meaning = `Raises partner’s ${SUIT_NAME[pSuit]}`;
          }
        } else if (strain === 'NT') {
          if (parsed.level === 1) {
            meaning = 'Natural 1NT response (6–10 HCP, no major fit)';
            hcpHint = '6–10 HCP';
          } else if (parsed.level === 2) {
            meaning = 'Invitational 2NT response (11–12 HCP, balanced)';
            hcpHint = '11–12 HCP';
          } else if (parsed.level === 3) {
            meaning = 'Game 3NT response (13+ HCP, balanced)';
            hcpHint = '13+ HCP';
          } else {
            meaning = `Natural NT response`;
          }
        } else if (parsed.level === 1) {
          meaning = `New suit at the 1-level (6+ HCP, 4+ ${SUIT_NAME[strain]}, forcing)`;
          hcpHint = '6+ HCP';
        } else if (parsed.level === 2) {
          meaning = `2-over-1 new suit response (10+ HCP, 5+ ${SUIT_NAME[strain]})`;
          hcpHint = '10+ HCP';
        } else {
          meaning = `Natural bid in ${formatStrainLabel(strain)}`;
        }
      } else {
        // Rebids & later rounds
        const gameLvl = gameLevelForStrain(strain, 10);
        if (parsed.level === 7) {
          meaning = `Grand Slam bid in ${formatStrainLabel(strain)}`;
        } else if (parsed.level === 6) {
          meaning = `Small Slam bid in ${formatStrainLabel(strain)}`;
        } else if (parsed.level === gameLvl) {
          meaning = `Game bid in ${formatStrainLabel(strain)}`;
        } else if (
          prevPartnerFirst?.strain === strain &&
          strain !== 'NT'
        ) {
          meaning = `Supports partner’s ${SUIT_NAME[strain]}`;
        } else if (prevOwnFirst?.strain === strain && strain !== 'NT') {
          meaning = `Rebids ${SUIT_NAME[strain]} (usually 6+ cards)`;
        } else if (strain === 'NT') {
          meaning =
            parsed.level === 4
              ? 'Quantitative 4NT slam invite (invites 6NT)'
              : `Natural ${formatBidCall(bid)} rebid`;
        } else {
          meaning = `Natural bid in ${formatStrainLabel(strain)}`;
        }
      }
    }

    // Update running state
    nonPassCountBySeat[seat] += 1;
    if (firstContract === null) {
      firstContract = { seat, level: parsed.level, strain: parsed.strain };
    }
    if (firstBidBySeat[seat] === undefined) {
      firstBidBySeat[seat] = { level: parsed.level, strain: parsed.strain };
    }
    highestState.value = {
      seat,
      level: parsed.level,
      strain: parsed.strain,
      doubled: 'none',
    };
    if (!isArtificial && parsed.strain && parsed.strain !== 'NT') {
      naturalSuitsBySide[side].add(parsed.strain);
    }
    lastBidBySide[side] = {
      level: parsed.level,
      strain: parsed.strain,
      isArtificial,
    };

    decoded.push({
      index: i,
      seat,
      bid,
      meaning,
      isArtificial,
      hcpHint,
    });
  }

  void viewerSeat;
  return decoded;
}

// ============================================================================
// Verified HCP Number Collector (for Grounded Guardrails)
// ============================================================================

function collectVerifiedHcpNumbers(
  level: HandzLevel,
  handSummary: HandEvaluationSummary,
  partnership: PartnershipEvaluationSummary,
  view: SanitizedGameView,
): number[] {
  if (level <= 2) return [];
  const nums = new Set<number>([
    handSummary.hcp,
    handSummary.effectivePoints,
    handSummary.suitHcp.S,
    handSummary.suitHcp.H,
    handSummary.suitHcp.D,
    handSummary.suitHcp.C,
  ]);

  if (partnership.partnerHcp !== null) nums.add(partnership.partnerHcp);
  if (partnership.combinedHcp !== null) nums.add(partnership.combinedHcp);
  if (partnership.effectiveCombinedPoints !== null) {
    nums.add(partnership.effectiveCombinedPoints);
  }
  if (
    partnership.partnerInferredMinHcp !== null &&
    partnership.partnerInferredMinHcp > 0
  ) {
    nums.add(partnership.partnerInferredMinHcp);
    nums.add(handSummary.hcp + partnership.partnerInferredMinHcp);
    nums.add(handSummary.effectivePoints + partnership.partnerInferredMinHcp);
  }

  // Visible opponent HCP totals on Fact-Sheet levels
  if (view.factSheets) {
    const mySide = partnershipOf(partnership.partnerSeat);
    const oppSeats: Seat[] = mySide === 'NS' ? ['E', 'W'] : ['N', 'S'];
    const a = view.factSheets[oppSeats[0]!];
    const b = view.factSheets[oppSeats[1]!];
    if (a?.visible && a.hcp !== null) nums.add(a.hcp);
    if (b?.visible && b.hcp !== null) nums.add(b.hcp);
    if (a?.visible && b?.visible && a.hcp !== null && b.hcp !== null) {
      nums.add(a.hcp + b.hcp);
    }
  }

  return Array.from(nums).sort((a, b) => a - b);
}

// ============================================================================
// Level-Specific Deterministic Reasoning Builders
// ============================================================================

function buildChooseStrainAnalysis(
  view: SanitizedGameView,
  seat: Seat,
  partner: Seat,
  isYourTurn: boolean,
  auctionDecoded: DecodedAuctionCall[],
): BidAnalysis {
  const config = getLevelConfig(view.level);
  const ownCounts = countSuits(view.yourHand);
  const partnerSheet = view.factSheets?.[partner];
  const partnerVisible = Boolean(partnerSheet?.visible && partnerSheet.suits);
  const partnerSuits = partnerVisible ? partnerSheet!.suits : null;
  const partnerHcp =
    partnerVisible && partnerSheet?.hcp != null ? partnerSheet.hcp : null;
  const ownHcp = calculateHcp(view.yourHand);
  const combinedHcp = partnerHcp !== null ? ownHcp + partnerHcp : null;

  const recommendedStrain = isYourTurn ? chooseSmartStrain(view) : null;
  const fitEval =
    partnerSuits !== null
      ? selectBestStrain(
          ownCounts,
          partnerSuits,
          combinedHcp ?? 0,
          view.level,
          view.yourHand,
          partnerHcp ?? undefined,
        )
      : { strain: recommendedStrain ?? 'NT', fitLength: 0 };

  const handSummary = buildHandSummary(view.yourHand, 0);
  const partnershipSummary: PartnershipEvaluationSummary = {
    partnerSeat: partner,
    partnerSheetVisible: partnerVisible,
    partnerSuits,
    partnerHcp,
    combinedHcp,
    effectiveCombinedPoints: combinedHcp,
    partnerInferredMinHcp: null,
    partnerInferredRange: null,
    bestStrain: fitEval.strain,
    fitLength: fitEval.fitLength,
    opponentBidSuits: [],
    stopsOpponentSuits: true,
    ourSideVulnerable: false,
    opponentsVulnerable: false,
  };

  if (!isYourTurn || !recommendedStrain) {
    return {
      level: view.level,
      levelTitle: config.title,
      phase: 'choose_strain',
      seat,
      isYourTurn: false,
      recommendedCall: null,
      recommendedStrain: null,
      recommendedLabel: 'Waiting',
      category: 'waiting',
      headline: `Waiting for ${view.currentTurn} to choose the trump strain.`,
      reasons: ['Once the auction winner picks a strain, trick play begins.'],
      handSummary,
      partnershipSummary,
      auctionDecoded,
      alternatives: [],
      verifiedHcpNumbers: collectVerifiedHcpNumbers(
        view.level,
        handSummary,
        partnershipSummary,
        view,
      ),
      forbiddenConcepts: getForbiddenConceptsForLevel(view.level),
      levelRulesSummary: getLevelRulesSummary(view.level),
    };
  }

  const label = formatStrainLabel(recommendedStrain);
  const reasons: string[] = [];
  const winLevel = view.highestBid?.level ?? 1;

  if (recommendedStrain === 'NT') {
    if (
      view.level >= 4 &&
      partnerSuits !== null &&
      combinedHcp !== null &&
      combinedHcp >= 25
    ) {
      const longestMinor = Math.max(
        ownCounts.C + partnerSuits.C,
        ownCounts.D + partnerSuits.D,
      );
      if (longestMinor >= 8) {
        reasons.push(
          `With ${combinedHcp} combined HCP and balanced hands, No Trump reaches Game at Level 3 (9 tricks) instead of needing Level 5 (11 tricks) in a minor.`,
        );
      } else {
        reasons.push(
          `No 8+ card suit fit with partner, so No Trump is the safest strain (${combinedHcp} combined HCP).`,
        );
      }
    } else if (view.level === 2) {
      reasons.push(
        `Neither you nor partner combine for an 8+ card fit in any suit, so No Trump avoids playing with a short trump suit.`,
      );
    } else {
      reasons.push(
        `You and partner do not share an 8+ card suit fit, making No Trump the best choice.`,
      );
    }
  } else {
    const pLen = partnerSuits ? partnerSuits[recommendedStrain] : 0;
    const combinedLen = ownCounts[recommendedStrain] + pLen;
    if (partnerSuits) {
      reasons.push(
        `You (${ownCounts[recommendedStrain]}) and partner (${pLen}) combine for a ${combinedLen}-card ${SUIT_NAME[recommendedStrain]} fit.`,
      );
    } else {
      reasons.push(
        `${SUIT_NAME[recommendedStrain]} is your longest and strongest suit (${ownCounts[recommendedStrain]} cards).`,
      );
    }

    if (view.level === 4 && (recommendedStrain === 'S' || recommendedStrain === 'H')) {
      reasons.push(
        `Major suits score 30 points per trick and reach Game at Level 4 (10 tricks).`,
      );
    } else if (view.level === 3) {
      reasons.push(
        `At Level 3 every strain scores 30 per trick, so picking your longest 8+ fit maximizes trump control.`,
      );
    } else if (view.level === 2) {
      reasons.push(
        `An 8+ card trump fit lets you control the hand and ruff opponents’ winners.`,
      );
    }
  }

  return {
    level: view.level,
    levelTitle: config.title,
    phase: 'choose_strain',
    seat,
    isYourTurn: true,
    recommendedCall: null,
    recommendedStrain,
    recommendedLabel: label,
    category: 'choose_strain',
    headline: `Choose ${label} for your Level ${winLevel} contract.`,
    reasons,
    handSummary,
    partnershipSummary,
    auctionDecoded,
    alternatives: [],
    verifiedHcpNumbers: collectVerifiedHcpNumbers(
      view.level,
      handSummary,
      partnershipSummary,
      view,
    ),
    forbiddenConcepts: getForbiddenConceptsForLevel(view.level),
    levelRulesSummary: getLevelRulesSummary(view.level),
  };
}

function buildLevel2Analysis(
  view: SanitizedGameView,
  seat: Seat,
  partner: Seat,
  isYourTurn: boolean,
  auctionDecoded: DecodedAuctionCall[],
): BidAnalysis {
  const config = getLevelConfig(2);
  const ownCounts = countSuits(view.yourHand);
  const partnerSuits = view.factSheets?.[partner]?.suits ?? null;
  const fitEval = partnerSuits
    ? evaluateCombinedFit(ownCounts, partnerSuits)
    : { strain: 'NT' as Strain, fitLength: 0 };
  const hasFit = partnerSuits
    ? fitEval.fitLength >= 8
    : SUITS.some((s) => ownCounts[s] >= 5);
  const honors = countHonors(view.yourHand);

  const handSummary = buildHandSummary(view.yourHand, 0);
  const partnershipSummary: PartnershipEvaluationSummary = {
    partnerSeat: partner,
    partnerSheetVisible: partnerSuits !== null,
    partnerSuits,
    partnerHcp: null,
    combinedHcp: null,
    effectiveCombinedPoints: null,
    partnerInferredMinHcp: null,
    partnerInferredRange: null,
    bestStrain: fitEval.strain,
    fitLength: fitEval.fitLength,
    opponentBidSuits: [],
    stopsOpponentSuits: true,
    ourSideVulnerable: false,
    opponentsVulnerable: false,
  };

  if (!isYourTurn) {
    return {
      level: 2,
      levelTitle: config.title,
      phase: 'bidding',
      seat,
      isYourTurn: false,
      recommendedCall: null,
      recommendedStrain: null,
      recommendedLabel: 'Waiting',
      category: 'waiting',
      headline: `Waiting for ${view.currentTurn} to bid.`,
      reasons: [
        hasFit && fitEval.strain !== 'NT'
          ? `You and partner have a ${fitEval.fitLength}-card ${SUIT_NAME[fitEval.strain]} fit.`
          : `No 8+ card fit with partner; you hold ${honors} honor cards (10–A).`,
      ],
      handSummary,
      partnershipSummary,
      auctionDecoded,
      alternatives: [],
      verifiedHcpNumbers: [],
      forbiddenConcepts: getForbiddenConceptsForLevel(2),
      levelRulesSummary: getLevelRulesSummary(2),
    };
  }

  const recommended = chooseSmartBid(view);
  const highest = view.highestBid;
  const mySide = partnershipOf(seat);
  const partnerWinning =
    highest !== null && partnershipOf(highest.seat) === mySide;

  let category: BidCategory = 'pass';
  let headline = '';
  const reasons: string[] = [];

  if (recommended === 'P') {
    category = 'pass';
    headline = 'Pass — stay at the current level.';
    if (partnerWinning && highest) {
      if (!hasFit) {
        reasons.push(
          `Partner already holds the bid at Level ${highest.level}, and you don’t share an 8+ card suit fit to push higher.`,
        );
      } else {
        reasons.push(
          `Partner already holds the bid at Level ${highest.level}. With ${honors} honor cards (10–A), passing keeps the contract safe.`,
        );
      }
    } else if (highest) {
      reasons.push(
        `With ${honors} honor cards (10–A)${
          hasFit && fitEval.strain !== 'NT'
            ? ` and a ${fitEval.fitLength}-card ${SUIT_NAME[fitEval.strain]} fit`
            : ' and no 8+ card fit'
        }, outbidding Level ${highest.level} asks for too many tricks.`,
      );
    } else {
      reasons.push(
        `You hold ${honors} honor cards (10–A)${
          hasFit ? ' with a fit (need 5+ honors to open)' : ' with no 8+ card fit (need 6+ honors to open)'
        }, so Pass is safest.`,
      );
    }
  } else {
    const parsed = parseContractBid(recommended)!;
    const targetTricks = 6 + parsed.level;
    category = partnerWinning
      ? 'response'
      : highest === null
        ? 'opening'
        : 'competitive';

    if (partnerWinning && highest) {
      headline = `Raise to Level ${parsed.level} (${targetTricks} tricks).`;
      reasons.push(
        `With ${honors} honor cards (10–A) and a ${fitEval.fitLength}-card ${
          fitEval.strain !== 'NT' ? SUIT_NAME[fitEval.strain] : 'trump'
        } fit, you can safely raise partner from Level ${highest.level} to Level ${parsed.level}.`,
      );
    } else if (highest === null) {
      headline = `Open at Level ${parsed.level} (${targetTricks} tricks).`;
      reasons.push(
        hasFit && fitEval.strain !== 'NT'
          ? `You hold ${honors} honor cards (10–A) and a ${fitEval.fitLength}-card ${SUIT_NAME[fitEval.strain]} fit with partner.`
          : `You hold ${honors} honor cards (10–A), enough to open at Level ${parsed.level}.`,
      );
    } else {
      headline = `Bid Level ${parsed.level} (${targetTricks} tricks) to compete.`;
      reasons.push(
        `With ${honors} honor cards (10–A)${
          hasFit && fitEval.strain !== 'NT'
            ? ` and a ${fitEval.fitLength}-card ${SUIT_NAME[fitEval.strain]} fit`
            : ''
        }, your side is strong enough to take over at Level ${parsed.level}.`,
      );
    }

    if (fitEval.strain !== 'NT') {
      reasons.push(
        `If you win the auction, ${formatStrainLabel(fitEval.strain)} will be your trump suit.`,
      );
    }
  }

  const analysis: BidAnalysis = {
    level: 2,
    levelTitle: config.title,
    phase: 'bidding',
    seat,
    isYourTurn: true,
    recommendedCall: recommended,
    recommendedStrain: null,
    recommendedLabel: formatBidCall(recommended),
    category,
    headline,
    reasons,
    handSummary,
    partnershipSummary,
    auctionDecoded,
    alternatives: [],
    verifiedHcpNumbers: [],
    forbiddenConcepts: getForbiddenConceptsForLevel(2),
    levelRulesSummary: getLevelRulesSummary(2),
  };

  analysis.alternatives = buildTopAlternatives(view, analysis);
  return analysis;
}

function buildKnownPartnerAnalysis(
  view: SanitizedGameView,
  seat: Seat,
  partner: Seat,
  partnerSuits: Record<Suit, number>,
  partnerHcp: number,
  isYourTurn: boolean,
  auctionDecoded: DecodedAuctionCall[],
): BidAnalysis {
  const config = getLevelConfig(view.level);
  const ownCounts = countSuits(view.yourHand);
  const ownHcp = calculateHcp(view.yourHand);
  const combinedHcp = ownHcp + partnerHcp;
  const { strain: bestStrain, fitLength } = selectBestStrain(
    ownCounts,
    partnerSuits,
    combinedHcp,
    view.level,
    view.yourHand,
    partnerHcp,
  );
  const distBonus =
    config.auctionKind === 'level_strain'
      ? calculateDistributionalBonus(ownCounts, partnerSuits, bestStrain, fitLength)
      : fitLength >= 9
        ? fitLength - 8
        : 0;
  const effectivePts = combinedHcp + distBonus;
  const rawTargetLevel = targetLevelForStrength(
    effectivePts,
    bestStrain,
    view.level,
  );
  const gameLvl = gameLevelForStrain(bestStrain, view.level);
  const hasSlams =
    config.scoringTier === 'level3_strains_slams' ||
    config.scoringTier === 'full_bridge';
  const ownAces = countAces(view.yourHand);
  const targetLevel = hasSlams
    ? applySlamAceCheck(rawTargetLevel, gameLvl, ownAces, partnerHcp)
    : rawTargetLevel;

  const mySide = partnershipOf(seat);
  const oppSide = mySide === 'NS' ? 'EW' : 'NS';
  const myVul =
    config.hasVulnerability && isSideVulnerable(view.vulnerability, mySide);
  const oppVul =
    config.hasVulnerability && isSideVulnerable(view.vulnerability, oppSide);

  const oppBidSuits = collectOpponentBidSuits(view, mySide);
  const stopsOpponentSuits =
    oppBidSuits.length === 0 ||
    oppBidSuits.every((s) => hasStopper(view.yourHand, s));

  const handSummary = buildHandSummary(view.yourHand, distBonus);
  const partnershipSummary: PartnershipEvaluationSummary = {
    partnerSeat: partner,
    partnerSheetVisible: true,
    partnerSuits,
    partnerHcp,
    combinedHcp,
    effectiveCombinedPoints: effectivePts,
    partnerInferredMinHcp: null,
    partnerInferredRange: `${partnerHcp} HCP (Fact Sheet)`,
    bestStrain,
    fitLength,
    opponentBidSuits: oppBidSuits,
    stopsOpponentSuits,
    ourSideVulnerable: myVul,
    opponentsVulnerable: oppVul,
  };

  const verifiedHcpNumbers = collectVerifiedHcpNumbers(
    view.level,
    handSummary,
    partnershipSummary,
    view,
  );

  if (!isYourTurn) {
    return {
      level: view.level,
      levelTitle: config.title,
      phase: 'bidding',
      seat,
      isYourTurn: false,
      recommendedCall: null,
      recommendedStrain: null,
      recommendedLabel: 'Waiting',
      category: 'waiting',
      headline: `Waiting for ${view.currentTurn} to bid.`,
      reasons: [
        `Combined strength is ${combinedHcp} HCP (${ownHcp} yours + ${partnerHcp} partner)${
          distBonus > 0 ? ` plus +${distBonus} distribution = ${effectivePts} effective points` : ''
        }.`,
        bestStrain !== 'NT'
          ? `Best strain is ${formatStrainLabel(bestStrain)} with a ${fitLength}-card fit.`
          : `Best strain is NT (No Trump) with no 8+ card fit.`,
      ],
      handSummary,
      partnershipSummary,
      auctionDecoded,
      alternatives: [],
      verifiedHcpNumbers,
      forbiddenConcepts: getForbiddenConceptsForLevel(view.level),
      levelRulesSummary: getLevelRulesSummary(view.level),
    };
  }

  const recommended = chooseSmartBid(view);
  const highest = view.highestBid;
  const partnerWinning =
    highest !== null && partnershipOf(highest.seat) === mySide;

  let category: BidCategory = 'pass';
  let headline = '';
  const reasons: string[] = [];

  const strainDesc =
    bestStrain === 'NT'
      ? 'NT (No Trump)'
      : `${formatStrainLabel(bestStrain)} (${fitLength}-card fit)`;
  const strengthDesc =
    distBonus > 0
      ? `${combinedHcp} combined HCP (${ownHcp} + ${partnerHcp}) plus +${distBonus} distribution = ${effectivePts} effective points`
      : `${combinedHcp} combined HCP (${ownHcp} + ${partnerHcp})`;

  if (recommended === 'X') {
    category = 'penalty_double';
    headline = `Double (${formatBidCallCompact(recommended)}) to penalize opponents’ overbid.`;
    const oppSeats: Seat[] = mySide === 'NS' ? ['E', 'W'] : ['N', 'S'];
    const oppA = view.factSheets?.[oppSeats[0]!];
    const oppB = view.factSheets?.[oppSeats[1]!];
    const oppStrain = highest?.strain;

    if (
      oppA?.visible &&
      oppB?.visible &&
      oppA.hcp != null &&
      oppB.hcp != null &&
      highest &&
      oppStrain
    ) {
      const oppHcp = oppA.hcp + oppB.hcp;
      const needed = requiredHcpForContract(highest.level, oppStrain);
      reasons.push(
        `Opponents have only ${oppHcp} combined HCP for ${formatBidCall(
          makeStrainBid(highest.level, oppStrain),
        )}, well below the ~${needed} points normally needed.`,
      );
    }
    if (
      oppStrain &&
      oppStrain !== 'NT' &&
      ownCounts[oppStrain] >= 4 &&
      suitHcp(view.yourHand, oppStrain) >= 5
    ) {
      reasons.push(
        `You also hold a strong trump stack (${ownCounts[oppStrain]} ${SUIT_NAME[oppStrain]} with ${suitHcp(
          view.yourHand,
          oppStrain,
        )} HCP) sitting over their trump suit.`,
      );
    }
    if (oppVul) {
      reasons.push(
        `Opponents are vulnerable, making doubled undertricks especially lucrative.`,
      );
    }
  } else if (recommended === 'XX') {
    category = 'redouble';
    headline = `Redouble (XX) — your contract is heavily favored to make.`;
    reasons.push(
      `With ${strengthDesc}, you have a comfortable surplus above what is needed to make ${
        highest?.strain
          ? formatBidCall(makeStrainBid(highest.level, highest.strain))
          : `Level ${highest?.level ?? 1}`
      }.`,
    );
  } else if (recommended === 'P') {
    category = 'pass';
    const sittingForDouble =
      highest !== null &&
      !partnerWinning &&
      ((highest.doubled === 'X' && highest.doubledBy === partner) ||
        highest.doubled === 'XX');

    if (sittingForDouble && highest) {
      headline = 'Pass — sit for the Penalty Double.';
      reasons.push(
        `Partner doubled opponents’ contract and your side does not have a Game of its own (${strengthDesc}), so Pass to collect the penalty.`,
      );
    } else if (partnerWinning && highest) {
      const currentDesc = highest.strain
        ? formatBidCall(makeStrainBid(highest.level, highest.strain))
        : `Level ${highest.level}`;
      headline = `Pass — stop safely in ${currentDesc}.`;
      reasons.push(
        `With ${strengthDesc} in ${strainDesc}, partner’s ${currentDesc} already puts your side in the right spot.`,
      );
      if (hasSlams && rawTargetLevel >= 6 && targetLevel < rawTargetLevel) {
        reasons.push(
          `Although point count is near Slam range, you hold only ${ownAces} Ace${
            ownAces === 1 ? '' : 's'
          } — staying out of Slam avoids losing two immediate Aces.`,
        );
      }
    } else if (highest) {
      headline = 'Pass — let opponents play at this level.';
      reasons.push(
        `With ${strengthDesc}, bidding higher than opponents’ current contract risks going down.`,
      );
    } else {
      headline = 'Pass — not enough combined strength to open.';
      reasons.push(
        `Your partnership holds ${strengthDesc} (need at least 18–19 effective points to open safely).`,
      );
    }
  } else {
    const parsed = parseContractBid(recommended)!;
    const isSlam = parsed.level >= 6;
    const isGame = parsed.level >= gameLvl && !isSlam;
    const isLottComp =
      highest !== null &&
      !partnerWinning &&
      targetLevel < parsed.level &&
      bestStrain !== 'NT' &&
      fitLength >= 9;

    if (isSlam) {
      category = 'slam_bid';
      headline = `Bid ${formatBidCall(recommended)} — ${
        parsed.level === 7 ? 'Grand Slam' : 'Small Slam'
      }!`;
    } else if (isGame) {
      category = 'game_bid';
      headline = `Bid ${formatBidCall(recommended)} for Game!`;
    } else if (isLottComp) {
      category = 'competitive';
      headline = `Compete with ${formatBidCall(recommended)} using your ${fitLength}-card fit.`;
    } else if (highest === null) {
      category = 'opening';
      headline = `Open ${formatBidCall(recommended)}.`;
    } else if (partnerWinning) {
      category = 'response';
      headline = `Bid ${formatBidCall(recommended)} to improve the contract.`;
    } else {
      category = 'competitive';
      headline = `Bid ${formatBidCall(recommended)} to compete for the partscore.`;
    }

    reasons.push(`Combined strength: ${strengthDesc}.`);
    if (view.level === 9) {
      reasons.push(`Partner’s Fact Sheet is revealed, giving exact fit and HCP.`);
    }
    if (bestStrain !== 'NT') {
      reasons.push(`Your best trump fit is ${strainDesc}.`);
    } else if (view.level >= 4 && combinedHcp >= 25) {
      reasons.push(
        `Balanced hands with no 8+ major fit make 3NT (9 tricks) the easiest path to Game.`,
      );
    } else {
      reasons.push(`No 8+ card fit with partner, so No Trump is preferred.`);
    }

    if (isSlam) {
      reasons.push(
        `${effectivePts} effective points with ${ownAces} Ace${
          ownAces === 1 ? '' : 's'
        } supports bidding ${parsed.level === 7 ? 'Grand Slam (13 tricks)' : 'Small Slam (12 tricks)'}.`,
      );
    } else if (hasSlams && rawTargetLevel >= 6 && targetLevel < rawTargetLevel) {
      reasons.push(
        `Even with ${effectivePts} points, holding ${ownAces} Ace${
          ownAces === 1 ? '' : 's'
        } makes Slam risky, so stopping at ${formatBidCall(recommended)} is disciplined.`,
      );
    } else if (isLottComp) {
      reasons.push(
        `With a ${fitLength}-card trump fit, competing to the 3-level follows the Law of Total Tricks.`,
      );
    } else if (isGame) {
      const neededTricks = 6 + parsed.level;
      reasons.push(
        `${formatBidCall(recommended)} needs ${neededTricks} tricks and earns the Game bonus.`,
      );
    }
  }

  const analysis: BidAnalysis = {
    level: view.level,
    levelTitle: config.title,
    phase: 'bidding',
    seat,
    isYourTurn: true,
    recommendedCall: recommended,
    recommendedStrain: null,
    recommendedLabel: formatBidCall(recommended),
    category,
    headline,
    reasons,
    handSummary,
    partnershipSummary,
    auctionDecoded,
    alternatives: [],
    verifiedHcpNumbers,
    forbiddenConcepts: getForbiddenConceptsForLevel(view.level),
    levelRulesSummary: getLevelRulesSummary(view.level),
  };

  analysis.alternatives = buildTopAlternatives(view, analysis);
  return analysis;
}

function buildLevel9HiddenAnalysis(
  view: SanitizedGameView,
  seat: Seat,
  partner: Seat,
  isYourTurn: boolean,
  auctionDecoded: DecodedAuctionCall[],
): BidAnalysis {
  const config = getLevelConfig(9);
  const ownCounts = countSuits(view.yourHand);
  const ownHcp = calculateHcp(view.yourHand);
  const mySide = partnershipOf(seat);
  const oppSide = mySide === 'NS' ? 'EW' : 'NS';
  const myVul = isSideVulnerable(view.vulnerability, mySide);
  const oppVul = isSideVulnerable(view.vulnerability, oppSide);
  const oppBidSuits = collectOpponentBidSuits(view, mySide);
  const stopsOpponentSuits =
    oppBidSuits.length === 0 ||
    oppBidSuits.every((s) => hasStopper(view.yourHand, s));

  const handSummary = buildHandSummary(view.yourHand, 0);
  const partnershipSummary: PartnershipEvaluationSummary = {
    partnerSeat: partner,
    partnerSheetVisible: false,
    partnerSuits: null,
    partnerHcp: null,
    combinedHcp: null,
    effectiveCombinedPoints: null,
    partnerInferredMinHcp: null,
    partnerInferredRange: 'Hidden (not revealed yet)',
    bestStrain: null,
    fitLength: 0,
    opponentBidSuits: oppBidSuits,
    stopsOpponentSuits,
    ourSideVulnerable: myVul,
    opponentsVulnerable: oppVul,
  };
  const verifiedHcpNumbers = collectVerifiedHcpNumbers(
    9,
    handSummary,
    partnershipSummary,
    view,
  );

  if (!isYourTurn) {
    return {
      level: 9,
      levelTitle: config.title,
      phase: 'bidding',
      seat,
      isYourTurn: false,
      recommendedCall: null,
      recommendedStrain: null,
      recommendedLabel: 'Waiting',
      category: 'waiting',
      headline: `Waiting for ${view.currentTurn} to act.`,
      reasons: [
        `You hold ${ownHcp} HCP (${handSummary.shapeLabel}). Partner’s Fact Sheet is still hidden.`,
      ],
      handSummary,
      partnershipSummary,
      auctionDecoded,
      alternatives: [],
      verifiedHcpNumbers,
      forbiddenConcepts: getForbiddenConceptsForLevel(9),
      levelRulesSummary: getLevelRulesSummary(9),
    };
  }

  const recommended = chooseSmartBid(view);
  let category: BidCategory = 'pass';
  let headline = '';
  const reasons: string[] = [];

  if (recommended === 'R') {
    category = 'reveal';
    headline = 'Reveal (R) — share your Fact Sheet so partner can place the contract.';
    reasons.push(
      ownHcp < 15
        ? `At Level 9, hands under 15 HCP (you have ${ownHcp} HCP) should Reveal so partner sees your exact suit lengths and HCP while keeping a stronger hand hidden.`
        : `With ${ownHcp} HCP and no clean natural overcall available, Revealing gives partner full information to choose the best contract.`,
    );
    reasons.push(
      `If partner becomes declarer, opponents won’t see partner’s hidden hand.`,
    );
  } else if (recommended === 'P') {
    category = 'pass';
    headline = 'Pass — wait for partner’s decision.';
    reasons.push(
      `You hold ${ownHcp} HCP and have already acted (or revealed), so passing avoids overbidding without knowing partner’s hand.`,
    );
  } else {
    category = view.highestBid === null ? 'opening' : 'overcall';
    headline = `Bid ${formatBidCall(recommended)} naturally to keep your strong hand hidden.`;
    reasons.push(
      `With ${ownHcp} HCP (15+ HCP), Level 9 strategy is to bid naturally rather than Reveal, hiding your high cards from opponents.`,
    );
    const parsed = parseContractBid(recommended);
    if (parsed?.strain === 'NT') {
      reasons.push(
        `Balanced ${handSummary.shapeLabel} shape fits ${formatBidCall(recommended)}.`,
      );
    } else if (parsed?.strain) {
      reasons.push(
        `${formatBidCall(recommended)} shows your ${ownCounts[parsed.strain]}-card ${SUIT_NAME[parsed.strain]} suit.`,
      );
    }
  }

  const analysis: BidAnalysis = {
    level: 9,
    levelTitle: config.title,
    phase: 'bidding',
    seat,
    isYourTurn: true,
    recommendedCall: recommended,
    recommendedStrain: null,
    recommendedLabel: formatBidCall(recommended),
    category,
    headline,
    reasons,
    handSummary,
    partnershipSummary,
    auctionDecoded,
    alternatives: [],
    verifiedHcpNumbers,
    forbiddenConcepts: getForbiddenConceptsForLevel(9),
    levelRulesSummary: getLevelRulesSummary(9),
  };

  analysis.alternatives = buildTopAlternatives(view, analysis);
  return analysis;
}

function buildLevel10Analysis(
  view: SanitizedGameView,
  seat: Seat,
  partner: Seat,
  isYourTurn: boolean,
  auctionDecoded: DecodedAuctionCall[],
): BidAnalysis {
  const config = getLevelConfig(10);
  const hand = view.yourHand;
  const ownCounts = countSuits(hand);
  const ownHcp = calculateHcp(hand);
  const bal = isBalanced(ownCounts);
  const ownAces = countAces(hand);
  const mySide = partnershipOf(seat);
  const oppSide = mySide === 'NS' ? 'EW' : 'NS';
  const myVul = isSideVulnerable(view.vulnerability, mySide);
  const oppVul = isSideVulnerable(view.vulnerability, oppSide);

  const info = analyzeLevel9Auction(view, seat, partner, ownCounts);
  const oppBidSuits = Array.from(info.oppBidSuits);
  const stopsOpponentSuits =
    oppBidSuits.length === 0 || oppBidSuits.every((s) => hasStopper(hand, s));

  const distPts =
    info.agreedSuit !== null && info.knownFitLength >= 8
      ? Math.min(
          4,
          Math.min(
            3,
            SUITS.reduce((acc, s) => {
              if (s === info.agreedSuit) return acc;
              const len = ownCounts[s];
              return acc + (len === 0 ? 3 : len === 1 ? 2 : len === 2 ? 1 : 0);
            }, 0),
          ) + Math.max(0, info.knownFitLength - 8),
        )
      : 0;

  const handSummary = buildHandSummary(hand, distPts);
  const partnerRange = inferLevel10PartnerRange(view, seat, partner, info);

  const partnershipSummary: PartnershipEvaluationSummary = {
    partnerSeat: partner,
    partnerSheetVisible: false,
    partnerSuits: null,
    partnerHcp: null,
    combinedHcp: null,
    effectiveCombinedPoints: null,
    partnerInferredMinHcp: info.partnerMinHcp > 0 ? info.partnerMinHcp : null,
    partnerInferredRange: partnerRange,
    bestStrain: info.agreedSuit,
    fitLength: info.knownFitLength,
    opponentBidSuits: oppBidSuits,
    stopsOpponentSuits,
    ourSideVulnerable: myVul,
    opponentsVulnerable: oppVul,
  };

  const verifiedHcpNumbers = collectVerifiedHcpNumbers(
    10,
    handSummary,
    partnershipSummary,
    view,
  );

  if (!isYourTurn) {
    return {
      level: 10,
      levelTitle: config.title,
      phase: 'bidding',
      seat,
      isYourTurn: false,
      recommendedCall: null,
      recommendedStrain: null,
      recommendedLabel: 'Waiting',
      category: 'waiting',
      headline: `Waiting for ${view.currentTurn} to bid.`,
      reasons: [
        `You hold ${ownHcp} HCP with ${handSummary.shapeLabel} shape${
          bal ? ' (balanced)' : ''
        }.`,
        info.agreedSuit
          ? `Agreed fit: ${formatStrainLabel(info.agreedSuit)} (${info.knownFitLength}+ cards).`
          : `Partner inferred range: ${partnerRange ?? 'Unknown'}.`,
      ],
      handSummary,
      partnershipSummary,
      auctionDecoded,
      alternatives: [],
      verifiedHcpNumbers,
      forbiddenConcepts: getForbiddenConceptsForLevel(10),
      levelRulesSummary: getLevelRulesSummary(10),
    };
  }

  const recommended = chooseSmartBid(view);
  const highest = view.highestBid;
  const myNonPass = view.auction.filter(
    (e) => e.seat === seat && e.bid !== 'P',
  );
  const myContract = view.auction.filter(
    (e) => e.seat === seat && isContractBid(e.bid),
  );
  const partnerNonPass = view.auction.filter(
    (e) => e.seat === partner && e.bid !== 'P',
  );
  const partnerContract = view.auction.filter(
    (e) => e.seat === partner && isContractBid(e.bid),
  );

  let category: BidCategory = 'pass';
  let headline = '';
  const reasons: string[] = [];

  const parsedRec = parseContractBid(recommended);

  // 1. Blackwood response
  if (
    info.sawBlackwood4NTByPartner &&
    highest &&
    highest.seat === partner &&
    highest.level === 4 &&
    highest.strain === 'NT'
  ) {
    category = 'blackwood';
    headline = `Answer ${formatBidCall(recommended)} to Blackwood 4NT (${ownAces} Ace${
      ownAces === 1 ? '' : 's'
    }).`;
    reasons.push(
      `Partner bid Blackwood 4NT asking for Aces. You hold ${ownAces} Ace${
        ownAces === 1 ? '' : 's'
      }.`,
    );
    reasons.push(
      `Standard Blackwood replies: 5♣ = 0 or 4 Aces, 5♦ = 1 Ace, 5♥ = 2 Aces, 5♠ = 3 Aces.`,
    );
  }
  // 2. Blackwood follow-up after partner answered
  else if (
    info.sawBlackwood4NTByMe &&
    myContract.length >= 1 &&
    myContract[myContract.length - 1]!.bid === '4NT' &&
    highest &&
    highest.seat === partner &&
    highest.level === 5 &&
    highest.strain &&
    highest.strain !== 'NT'
  ) {
    const pAns = partnerContract[partnerContract.length - 1]!.bid;
    const partnerAces =
      pAns === '5D'
        ? 1
        : pAns === '5H'
          ? 2
          : pAns === '5S'
            ? 3
            : ownAces === 0 &&
                (info.partnerMinHcp >= 19 || ownHcp + info.partnerMinHcp > 24)
              ? 4
              : 0;
    const totalAces = ownAces + partnerAces;
    if (parsedRec && parsedRec.level === 7) {
      category = 'slam_bid';
      headline = `Bid Grand Slam ${formatBidCall(recommended)} — all 4 Aces accounted for!`;
      reasons.push(
        `Partner’s ${formatBidCall(pAns)} confirms ${partnerAces} Ace${
          partnerAces === 1 ? '' : 's'
        }, giving your side all ${totalAces} Aces and Grand Slam strength.`,
      );
    } else if (parsedRec && parsedRec.level === 6) {
      category = 'slam_bid';
      headline = `Bid Small Slam ${formatBidCall(recommended)} (${totalAces} Aces combined).`;
      reasons.push(
        `Partner’s ${formatBidCall(pAns)} shows ${partnerAces} Ace${
          partnerAces === 1 ? '' : 's'
        }, giving ${totalAces} combined Aces — enough for Small Slam.`,
      );
    } else {
      category = 'blackwood';
      headline = `Sign off with ${formatBidCall(recommended)} — missing two Aces.`;
      reasons.push(
        `Partner’s ${formatBidCall(pAns)} leaves your side with only ${totalAces} combined Aces, so stopping at the 5-level avoids a doomed Slam.`,
      );
    }
  }
  // 3. 4NT (Blackwood Ace Ask vs Quantitative Slam Invite)
  else if (recommended === '4NT') {
    const pFirst = partnerContract[0]
      ? parseContractBid(partnerContract[0].bid)
      : null;
    const isBlackwood =
      info.agreedSuit !== null ||
      (info.hasNaturalSuitForSide &&
        !(
          pFirst?.strain === 'NT' &&
          info.agreedSuit === null
        ));
    if (!isBlackwood) {
      category = 'slam_bid';
      headline = `Bid quantitative 4NT to invite 6NT.`;
      reasons.push(
        `With ${ownHcp} HCP opposite partner’s NT opening (and ${ownAces} Ace${
          ownAces === 1 ? '' : 's'
        }), quantitative 4NT invites partner to bid 6NT with a maximum hand.`,
      );
    } else {
      category = 'blackwood';
      headline = `Bid Blackwood 4NT to check Aces before Slam.`;
      reasons.push(
        `You hold ${ownHcp} HCP (${ownAces} Ace${
          ownAces === 1 ? '' : 's'
        }) with an agreed trump fit and Slam-level combined values (33+ points).`,
      );
      reasons.push(
        `4NT asks partner to show their Ace count (5♣=0/4, 5♦=1, 5♥=2, 5♠=3) so you never bid Slam off two Aces.`,
      );
    }
  }
  // 4. Double (Takeout vs Penalty)
  else if (recommended === 'X') {
    const isTurn1Takeout =
      myNonPass.length === 0 &&
      partnerNonPass.length === 0 &&
      highest !== null &&
      highest.level <= 2 &&
      highest.strain !== undefined &&
      highest.strain !== 'NT' &&
      ownCounts[highest.strain] <= 2 &&
      SUITS.filter((s) => s !== highest.strain).every((s) => ownCounts[s] >= 3);

    const isReopeningTakeout =
      myNonPass.length === 1 &&
      partnerNonPass.length === 0 &&
      highest !== null &&
      highest.level === 1 &&
      highest.strain !== undefined &&
      highest.strain !== 'NT' &&
      ownCounts[highest.strain] <= 2 &&
      ownHcp >= 18;

    if (isTurn1Takeout || isReopeningTakeout) {
      category = 'takeout_double';
      headline = isReopeningTakeout
        ? `Reopening Takeout Double (X) with ${ownHcp} HCP.`
        : `Make a Takeout Double (X) with ${ownHcp} HCP.`;
      reasons.push(
        `You have ${ownHcp} HCP, shortness in opponents’ ${
          SUIT_NAME[highest!.strain as Suit]
        } (${ownCounts[highest!.strain as Suit]} cards), and 3+ card support for every unbid suit.`,
      );
      reasons.push(
        `A Takeout Double asks partner to pick their best unbid suit.`,
      );
    } else {
      category = 'penalty_double';
      headline = `Penalty Double (X) — opponents have overbid.`;
      const oppSuit =
        highest?.strain && highest.strain !== 'NT' ? highest.strain : null;
      if (oppSuit && ownCounts[oppSuit] >= 4) {
        reasons.push(
          `You hold ${ownCounts[oppSuit]} trumps in opponents’ ${SUIT_NAME[oppSuit]} suit (${suitHcp(
            hand,
            oppSuit,
          )} HCP in their suit) plus ${ownHcp} HCP overall.`,
        );
      } else {
        reasons.push(
          `With ${ownHcp} HCP${
            info.partnerMinHcp > 0
              ? ` and partner showing ${info.partnerMinHcp}+ HCP`
              : ''
          }, your side holds the balance of power to defeat opponents’ contract.`,
        );
      }
      if (oppVul) {
        reasons.push(`Opponents are vulnerable, increasing the penalty payoff.`);
      }
    }
  }
  // 5. Responding to partner's Takeout Double
  else if (
    myNonPass.length === 0 &&
    highest !== null &&
    highest.doubled === 'X' &&
    highest.doubledBy === partner &&
    partnershipOf(highest.seat) !== mySide &&
    ((partnerNonPass.length === 1 && highest.level <= 2) ||
      (partnerContract.length === 1 &&
        partnerNonPass.length === 2 &&
        highest.level === 1)) &&
    highest.strain !== 'NT'
  ) {
    if (recommended === 'P') {
      category = 'pass';
      headline = `Pass — convert partner’s Double to Penalty.`;
      reasons.push(
        `You hold strong length and honors in opponents’ suit, so passing defends for a penalty.`,
      );
    } else {
      category = 'response';
      headline = `Bid ${formatBidCall(recommended)} in response to partner’s Takeout Double.`;
      reasons.push(
        `Partner’s Takeout Double is forcing — you must choose your best unbid suit${
          parsedRec?.strain === 'NT' ? ' (or NT with a stopper)' : ''
        }.`,
      );
      if (ownHcp >= 12) {
        reasons.push(
          `With ${ownHcp} HCP (12+ opposite partner’s 12+), jump straight to Game.`,
        );
      } else if (ownHcp >= 9) {
        reasons.push(
          `With ${ownHcp} HCP (9–11 invitational), jumping a level shows your extra values.`,
        );
      } else {
        reasons.push(
          `With ${ownHcp} HCP (0–8), bid your best unbid suit at the cheapest level.`,
        );
      }
    }
  }
  // 6. Opening bid (no contract bids yet)
  else if (highest === null && myNonPass.length === 0) {
    if (recommended === 'P') {
      category = 'pass';
      headline = `Pass — below opening strength (${ownHcp} HCP).`;
      reasons.push(
        `You hold ${ownHcp} HCP (${handSummary.shapeLabel}); a natural Standard American opening needs 12+ HCP, and you do not meet Weak Two or 3-level preempt requirements.`,
      );
    } else {
      category = 'opening';
      if (recommended === '2C') {
        headline = `Open Strong 2♣ with ${ownHcp} HCP.`;
        reasons.push(
          `With ${ownHcp} HCP (22+ HCP), 2♣ is Standard American’s artificial strong forcing opening so partner cannot pass below Game.`,
        );
      } else if (recommended === '2NT') {
        headline = `Open 2NT — balanced ${ownHcp} HCP.`;
        reasons.push(
          `You have ${ownHcp} HCP (20–21 HCP), balanced ${handSummary.shapeLabel} shape, and no 5-card major.`,
        );
      } else if (recommended === '1NT') {
        headline = `Open 1NT — balanced ${ownHcp} HCP.`;
        reasons.push(
          `You have ${ownHcp} HCP (15–17 HCP), balanced ${handSummary.shapeLabel} shape, and no 5-card major.`,
        );
      } else if (recommended === '1S' || recommended === '1H') {
        const s = parsedRec!.strain as Suit;
        headline = `Open ${formatBidCall(recommended)} — ${ownHcp} HCP and ${ownCounts[s]} ${SUIT_NAME[s]}.`;
        reasons.push(
          `With ${ownHcp} HCP (12–21 HCP) and a 5+ card major (${ownCounts[s]} ${SUIT_NAME[s]}), Standard American opens your longest major first.`,
        );
      } else if (recommended === '1D' || recommended === '1C') {
        const s = parsedRec!.strain as Suit;
        headline = `Open ${formatBidCall(recommended)} — ${ownHcp} HCP, better minor (${ownCounts[s]} ${SUIT_NAME[s]}).`;
        reasons.push(
          `With ${ownHcp} HCP (12–21 HCP) and no 5-card major or 1NT/2NT shape, open your longer minor (${ownCounts[s]} ${SUIT_NAME[s]}; 4-4 opens 1♦, 3-3 opens 1♣).`,
        );
      } else if (parsedRec && parsedRec.level === 2 && parsedRec.strain !== 'NT') {
        const s = parsedRec.strain as Suit;
        headline = `Open Weak Two ${formatBidCall(recommended)} — 6-card ${SUIT_NAME[s]} preempt.`;
        reasons.push(
          `With ${ownHcp} HCP (6–10 HCP), a strong 6-card ${SUIT_NAME[s]} suit (${suitHcp(
            hand,
            s,
          )} suit HCP), no void, and no side 4-card major, a Weak Two disrupts opponents.`,
        );
      } else if (parsedRec && parsedRec.level === 3 && parsedRec.strain !== 'NT') {
        const s = parsedRec.strain as Suit;
        headline = `Preempt ${formatBidCall(recommended)} — ${ownCounts[s]}-card ${SUIT_NAME[s]} suit.`;
        reasons.push(
          `With ${ownHcp} HCP (6–10 HCP) and a quality ${ownCounts[s]}-card ${SUIT_NAME[s]} suit, opening at the 3-level takes bidding space away from opponents.`,
        );
      } else {
        headline = `Open ${formatBidCall(recommended)}.`;
        reasons.push(`You hold ${ownHcp} HCP (${handSummary.shapeLabel}).`);
      }
    }
  }
  // 7. First action over opponent's opening (Overcall or Pass)
  else if (myNonPass.length === 0 && partnerNonPass.length === 0 && highest) {
    if (recommended === 'P') {
      category = 'pass';
      headline = `Pass over opponents’ ${formatBidCall(
        makeStrainBid(highest.level, highest.strain ?? 'NT'),
      )}.`;
      reasons.push(
        `With ${ownHcp} HCP (${handSummary.shapeLabel}), you lack the shape or strength for a Takeout Double, 1NT overcall (15–18 balanced with stopper), or 5+ card suit overcall.`,
      );
    } else {
      category = 'overcall';
      if (recommended === '1NT') {
        headline = `Overcall 1NT — ${ownHcp} HCP balanced with stopper.`;
        reasons.push(
          `You hold ${ownHcp} HCP (15–18 HCP), balanced shape, and a stopper in opponents’ suit.`,
        );
      } else if (parsedRec?.strain && parsedRec.strain !== 'NT') {
        const s = parsedRec.strain;
        headline = `Overcall ${formatBidCall(recommended)} — ${ownCounts[s]}-card ${SUIT_NAME[s]} suit.`;
        reasons.push(
          `With ${ownHcp} HCP and a good ${ownCounts[s]}-card ${SUIT_NAME[s]} suit (${suitHcp(
            hand,
            s,
          )} suit HCP), overcalling claims the suit and directs partner’s lead.`,
        );
      } else {
        headline = `Overcall ${formatBidCall(recommended)}.`;
        reasons.push(`You hold ${ownHcp} HCP (${handSummary.shapeLabel}).`);
      }
    }
  }
  // 8. Responding to partner's first bid
  else if (myNonPass.length === 0 && partnerContract.length >= 1) {
    const pFirst = parseContractBid(partnerContract[0]!.bid)!;
    if (pFirst.level === 1 && pFirst.strain === 'NT') {
      if (recommended === '2C') {
        category = 'stayman';
        headline = `Bid Stayman 2♣ — search for a 4-4 major fit.`;
        reasons.push(
          `With ${ownHcp} HCP (8+ HCP) and a 4-card major opposite partner’s 15–17 HCP 1NT, Stayman 2♣ asks if partner holds 4 Hearts or 4 Spades.`,
        );
      } else if (recommended === '2H' || recommended === '2S') {
        category = 'partscore';
        const s = parsedRec!.strain as Suit;
        headline = `Sign off in ${formatBidCall(recommended)} — weak hand with ${ownCounts[s]} ${SUIT_NAME[s]}.`;
        reasons.push(
          `With ${ownHcp} HCP (0–7 HCP) and a 5+ card major opposite partner’s 1NT (at least 2 cards in every suit), ${formatBidCall(
            recommended,
          )} is a natural weak sign-off that plays better than 1NT.`,
        );
      } else if (recommended === '3H' || recommended === '3S') {
        category = 'response';
        const s = parsedRec!.strain as Suit;
        headline = `Invite Game with ${formatBidCall(recommended)} (${ownHcp} HCP, ${ownCounts[s]} ${SUIT_NAME[s]}).`;
        reasons.push(
          `With ${ownHcp} HCP (8–9 invitational) and a 5+ card major opposite 15–17 HCP 1NT, ${formatBidCall(
            recommended,
          )} invites partner to bid Game with a maximum.`,
        );
      } else if (recommended === '2NT') {
        category = 'response';
        headline = `Invite 3NT with 2NT (${ownHcp} HCP).`;
        reasons.push(
          `With ${ownHcp} HCP (8–9 HCP) opposite 15–17 HCP 1NT and no 4+ major fit to explore, 2NT invites partner to bid 3NT with 16–17 HCP.`,
        );
      } else if (recommended === '3NT' || recommended === '4H' || recommended === '4S') {
        category = 'game_bid';
        headline = `Bid Game ${formatBidCall(recommended)} opposite partner’s 1NT.`;
        reasons.push(
          `With ${ownHcp} HCP (10+ HCP) opposite partner’s 15–17 HCP 1NT, your partnership is guaranteed 25+ combined HCP for Game.`,
        );
      } else if (recommended === '6NT') {
        category = 'slam_bid';
        headline = `Bid Small Slam 6NT with ${ownHcp} HCP opposite 1NT.`;
        reasons.push(
          `Your ${ownHcp} HCP (${ownAces} Aces) opposite partner’s 15–17 HCP guarantees 33+ combined HCP for 6NT.`,
        );
      } else {
        category = 'pass';
        headline = `Pass partner’s 1NT — not enough for Game (${ownHcp} HCP).`;
        reasons.push(
          `With ${ownHcp} HCP (under 8 HCP) and no 5-card major to sign off in, passing 1NT keeps your side at a safe low level.`,
        );
      }
    } else if (pFirst.level === 2 && pFirst.strain === 'C') {
      if (recommended === '2D') {
        category = 'response';
        headline = `Bid 2♦ waiting over partner’s Strong 2♣.`;
        reasons.push(
          `Partner’s 2♣ opening is artificial and forcing (22+ HCP). With ${ownHcp} HCP (under 8 HCP or no immediate 5+ major), 2♦ is the artificial waiting bid letting opener describe their hand.`,
        );
      } else if (recommended !== 'P') {
        category = 'response';
        headline = `Make a positive ${formatBidCall(recommended)} response (${ownHcp} HCP).`;
        reasons.push(
          `With ${ownHcp} HCP (8+ HCP) opposite partner’s 22+ HCP Strong 2♣, ${formatBidCall(
            recommended,
          )} shows positive values and sets up Game or Slam.`,
        );
      } else {
        category = 'pass';
        headline = `Pass — partner has already placed the contract.`;
        reasons.push(
          `With ${ownHcp} HCP, passing respects partner’s rebid.`,
        );
      }
    } else if (recommended === 'P') {
      category = 'pass';
      headline = `Pass — ${ownHcp} HCP is not enough to respond.`;
      reasons.push(
        `With ${ownHcp} HCP (${handSummary.shapeLabel}), passing avoids pushing the partnership too high.`,
      );
    } else {
      const strain = parsedRec?.strain;
      const gameLvl = strain ? gameLevelForStrain(strain, 10) : 4;
      category =
        parsedRec && parsedRec.level >= 6
          ? 'slam_bid'
          : parsedRec && parsedRec.level >= gameLvl
            ? 'game_bid'
            : 'response';
      headline = `Respond ${formatBidCall(recommended)} to partner’s ${formatBidCall(
        partnerContract[0]!.bid,
      )}.`;
      if (strain && strain !== 'NT' && strain === pFirst.strain) {
        reasons.push(
          `You have ${ownCounts[strain]}-card support for partner’s ${SUIT_NAME[strain]} with ${ownHcp} HCP${
            distPts > 0 ? ` (+${distPts} distribution)` : ''
          }.`,
        );
      } else if (strain === 'NT') {
        reasons.push(
          `With ${ownHcp} HCP and balanced values${
            oppBidSuits.length > 0 && stopsOpponentSuits
              ? ' plus stoppers in opponents’ suit'
              : ''
          }, ${formatBidCall(recommended)} describes your strength naturally.`,
        );
      } else if (strain) {
        reasons.push(
          `With ${ownHcp} HCP and ${ownCounts[strain]} ${SUIT_NAME[strain]}, bidding ${formatBidCall(
            recommended,
          )} shows your suit naturally and looks for an 8+ card fit.`,
        );
      }
    }
  }
  // 9. Rebids, Stayman answers, continuations
  else {
    const myFirst = myContract[0] ? parseContractBid(myContract[0].bid) : null;
    const pFirst = partnerContract[0]
      ? parseContractBid(partnerContract[0].bid)
      : null;
    const isStaymanReply =
      myContract.length === 1 &&
      myFirst?.level === 1 &&
      myFirst.strain === 'NT' &&
      pFirst?.level === 2 &&
      pFirst.strain === 'C';

    if (isStaymanReply && parsedRec?.level === 2) {
      category = 'stayman';
      if (recommended === '2D') {
        headline = `Reply 2♦ — deny a 4-card major (Stayman).`;
        reasons.push(
          `Partner asked with Stayman 2♣; you have only ${ownCounts.H} Hearts and ${ownCounts.S} Spades, so 2♦ artificially denies a 4-card major.`,
        );
      } else if (recommended === '2H') {
        headline = `Reply 2♥ — show your 4-card Heart suit (Stayman).`;
        reasons.push(
          `Partner asked with Stayman 2♣; with 4 Hearts (always bid Hearts before Spades when holding both), 2♥ announces your major.`,
        );
      } else if (recommended === '2S') {
        headline = `Reply 2♠ — show your 4-card Spade suit (Stayman).`;
        reasons.push(
          `Partner asked with Stayman 2♣; you hold 4 Spades and fewer than 4 Hearts, so reply 2♠.`,
        );
      }
    } else if (recommended === 'P') {
      category = 'pass';
      if (
        highest &&
        highest.doubled === 'X' &&
        highest.doubledBy === partner &&
        partnershipOf(highest.seat) !== mySide
      ) {
        headline = `Pass — sit for partner’s Penalty Double.`;
        reasons.push(
          `Partner’s Double is for Penalty; passing defends the doubled contract.`,
        );
      } else if (highest && partnershipOf(highest.seat) === mySide) {
        headline = `Pass — stop in ${formatBidCall(
          makeStrainBid(highest.level, highest.strain ?? 'NT'),
        )}.`;
        reasons.push(
          `With ${ownHcp} HCP${
            info.partnerMinHcp > 0
              ? ` opposite partner’s ${info.partnerMinHcp}+ HCP`
              : ''
          }, the partnership has already reached its best level.`,
        );
      } else {
        headline = `Pass — no safe higher bid available.`;
        reasons.push(
          `With ${ownHcp} HCP, competing further risks going down.`,
        );
      }
    } else if (parsedRec?.strain) {
      const strain = parsedRec.strain;
      const gameLvl = gameLevelForStrain(strain, 10);
      if (parsedRec.level >= 6) {
        category = 'slam_bid';
        headline = `Bid ${formatBidCall(recommended)} for Slam!`;
      } else if (parsedRec.level >= gameLvl) {
        category = 'game_bid';
        headline = `Bid ${formatBidCall(recommended)} for Game!`;
      } else if (highest && partnershipOf(highest.seat) !== mySide) {
        category = 'competitive';
        headline = `Compete with ${formatBidCall(recommended)}.`;
      } else {
        category = 'rebid';
        headline = `Rebid ${formatBidCall(recommended)}.`;
      }

      if (info.agreedSuit && strain === info.agreedSuit) {
        reasons.push(
          `You have an agreed ${info.knownFitLength}+ card ${SUIT_NAME[info.agreedSuit]} fit with ${ownHcp} HCP${
            info.partnerMinHcp > 0
              ? ` opposite partner’s ${info.partnerMinHcp}+ HCP`
              : ''
          }.`,
        );
      } else if (strain === 'NT') {
        reasons.push(
          `With ${ownHcp} HCP${
            bal ? ' and balanced shape' : ''
          }${
            oppBidSuits.length > 0 && stopsOpponentSuits
              ? ' plus stoppers in opponents’ suit'
              : ''
          }, ${formatBidCall(recommended)} describes your hand cleanly.`,
        );
      } else {
        reasons.push(
          `With ${ownHcp} HCP and ${ownCounts[strain]} ${SUIT_NAME[strain]}, ${formatBidCall(
            recommended,
          )} keeps the auction accurate.`,
        );
      }
    }
  }

  const analysis: BidAnalysis = {
    level: 10,
    levelTitle: config.title,
    phase: 'bidding',
    seat,
    isYourTurn: true,
    recommendedCall: recommended,
    recommendedStrain: null,
    recommendedLabel: formatBidCall(recommended),
    category,
    headline,
    reasons,
    handSummary,
    partnershipSummary,
    auctionDecoded,
    alternatives: [],
    verifiedHcpNumbers,
    forbiddenConcepts: getForbiddenConceptsForLevel(10),
    levelRulesSummary: getLevelRulesSummary(10),
  };

  analysis.alternatives = buildTopAlternatives(view, analysis);
  return analysis;
}

function collectOpponentBidSuits(
  view: SanitizedGameView,
  mySide: 'NS' | 'EW',
): Suit[] {
  const set = new Set<Suit>();
  for (const entry of view.auction) {
    if (partnershipOf(entry.seat) === mySide) continue;
    const parsed = parseContractBid(entry.bid);
    if (parsed?.strain && parsed.strain !== 'NT') {
      set.add(parsed.strain);
    }
  }
  return Array.from(set);
}

// ============================================================================
// Main Public API: analyzeBid()
// ============================================================================

export function analyzeBid(view: SanitizedGameView): BidAnalysis {
  const config = getLevelConfig(view.level);
  const seat: Seat = view.viewerSeat ?? view.currentTurn;
  const partner = partnerOf(seat);
  const auctionDecoded = decodeAuctionHistory(view, seat);
  const isYourTurn =
    (view.phase === 'bidding' || view.phase === 'choose_strain') &&
    seat === view.currentTurn &&
    (view.phase === 'choose_strain' || view.legalBids.length > 0);

  if (view.phase === 'choose_strain') {
    return buildChooseStrainAnalysis(
      view,
      seat,
      partner,
      isYourTurn,
      auctionDecoded,
    );
  }

  if (config.auctionKind === 'none') {
    const handSummary = buildHandSummary(view.yourHand, 0);
    return {
      level: view.level,
      levelTitle: config.title,
      phase: 'bidding',
      seat,
      isYourTurn: false,
      recommendedCall: null,
      recommendedStrain: null,
      recommendedLabel: 'No Auction',
      category: 'waiting',
      headline: 'Level 1 has no bidding auction — jump straight into trick play.',
      reasons: ['Bidding begins at Level 2 (Suit Counts & Bidding).'],
      handSummary,
      partnershipSummary: {
        partnerSeat: partner,
        partnerSheetVisible: Boolean(view.factSheets?.[partner]?.visible),
        partnerSuits: view.factSheets?.[partner]?.suits ?? null,
        partnerHcp: null,
        combinedHcp: null,
        effectiveCombinedPoints: null,
        partnerInferredMinHcp: null,
        partnerInferredRange: null,
        bestStrain: null,
        fitLength: 0,
        opponentBidSuits: [],
        stopsOpponentSuits: true,
        ourSideVulnerable: false,
        opponentsVulnerable: false,
      },
      auctionDecoded: [],
      alternatives: [],
      verifiedHcpNumbers: [],
      forbiddenConcepts: getForbiddenConceptsForLevel(view.level),
      levelRulesSummary: getLevelRulesSummary(view.level),
    };
  }

  if (config.factSheetMode === 'suits_only') {
    return buildLevel2Analysis(view, seat, partner, isYourTurn, auctionDecoded);
  }

  if (
    config.factSheetMode === 'full_open' ||
    config.factSheetMode === 'hide_after_trick_1'
  ) {
    const partnerSheet = view.factSheets?.[partner];
    if (partnerSheet?.visible && partnerSheet.suits && partnerSheet.hcp != null) {
      return buildKnownPartnerAnalysis(
        view,
        seat,
        partner,
        partnerSheet.suits,
        partnerSheet.hcp,
        isYourTurn,
        auctionDecoded,
      );
    }
  }

  if (config.factSheetMode === 'reveal_action') {
    const partnerSheet = view.factSheets?.[partner];
    if (partnerSheet?.visible && partnerSheet.suits && partnerSheet.hcp != null) {
      return buildKnownPartnerAnalysis(
        view,
        seat,
        partner,
        partnerSheet.suits,
        partnerSheet.hcp,
        isYourTurn,
        auctionDecoded,
      );
    }
    return buildLevel9HiddenAnalysis(
      view,
      seat,
      partner,
      isYourTurn,
      auctionDecoded,
    );
  }

  return buildLevel10Analysis(view, seat, partner, isYourTurn, auctionDecoded);
}

// ============================================================================
// Candidate Bid Comparison: compareBid()
// ============================================================================

export function compareBid(
  view: SanitizedGameView,
  candidateBid: BidCall,
  precomputed?: BidAnalysis,
): BidComparison {
  const analysis = precomputed ?? analyzeBid(view);

  if (view.phase !== 'bidding' || !analysis.isYourTurn || !analysis.recommendedCall) {
    return {
      candidateBid,
      isLegal: false,
      matchesRecommendation: false,
      verdict: 'illegal',
      headline: `${formatBidCall(candidateBid)} is not available right now.`,
      explanation: 'Wait until it is your turn in the bidding phase.',
      keyDifferences: [],
    };
  }

  const isLegal = view.legalBids.includes(candidateBid);
  if (!isLegal) {
    let reason = `${formatBidCall(candidateBid)} is not a legal call in this auction.`;
    if (candidateBid === 'X') {
      reason =
        view.level < 6
          ? `Double is not enabled at Level ${view.level}.`
          : `You can only Double an opponent’s undoubled contract bid.`;
    } else if (candidateBid === 'XX') {
      reason =
        view.level < 6
          ? `Redouble is not enabled at Level ${view.level}.`
          : `You can only Redouble after opponents have Doubled your side’s contract.`;
    } else if (candidateBid === 'R') {
      reason =
        view.level !== 9
          ? `Reveal is only available at Level 9.`
          : `You have already revealed your Fact Sheet in this auction.`;
    } else if (view.highestBid) {
      const hDesc = view.highestBid.strain
        ? formatBidCall(
            makeStrainBid(view.highestBid.level, view.highestBid.strain),
          )
        : `Level ${view.highestBid.level}`;
      reason = `${formatBidCall(candidateBid)} is not high enough to outbid ${hDesc}.`;
    }
    return {
      candidateBid,
      isLegal: false,
      matchesRecommendation: false,
      verdict: 'illegal',
      headline: `${formatBidCall(candidateBid)} is illegal here.`,
      explanation: reason,
      keyDifferences: [reason],
    };
  }

  const rec = analysis.recommendedCall;
  if (candidateBid === rec) {
    return {
      candidateBid,
      isLegal: true,
      matchesRecommendation: true,
      verdict: 'optimal',
      headline: `${formatBidCall(candidateBid)} matches the recommended call.`,
      explanation: analysis.headline,
      keyDifferences: analysis.reasons,
    };
  }

  const recParsed = parseContractBid(rec);
  const candParsed = parseContractBid(candidateBid);
  const p = analysis.partnershipSummary;
  const h = analysis.handSummary;
  const isLevel2 = view.level === 2;

  // Case A: Recommended is Reveal (R) on Level 9
  if (rec === 'R') {
    if (candidateBid === 'P') {
      return {
        candidateBid,
        isLegal: true,
        matchesRecommendation: false,
        verdict: 'missed_reveal',
        headline: `Passing misses the chance to Reveal (R).`,
        explanation: `With ${h.hcp} HCP and partner’s Fact Sheet still hidden, Passing leaves partner guessing. Revealing lets partner see your exact shape and HCP to place the optimal contract.`,
        keyDifferences: [
          `Reveal (R) gives partner full visibility of your ${h.hcp} HCP and ${h.shapeLabel} shape.`,
          `Pass leaves your partnership in the dark.`,
        ],
      };
    }
    return {
      candidateBid,
      isLegal: true,
      matchesRecommendation: false,
      verdict: 'missed_reveal',
      headline: `${formatBidCall(candidateBid)} guesses blind instead of Revealing (R).`,
      explanation: `With ${h.hcp} HCP (under 15 HCP), Level 9 strategy prefers Reveal (R) so partner can combine both hands accurately before placing a contract.`,
      keyDifferences: [
        `Reveal (R) lets partner pick the right strain and level.`,
        `Bidding ${formatBidCall(candidateBid)} commits blindly without seeing partner’s hand.`,
      ],
    };
  }

  // Case B: Candidate is Reveal (R) when not recommended
  if (candidateBid === 'R') {
    const why = p.partnerSheetVisible
      ? `Partner has already revealed their Fact Sheet — you already have full partnership information, so place the contract with ${formatBidCall(rec)} while keeping your own hand hidden.`
      : `With ${h.hcp} HCP (15+ HCP), staying hidden with ${formatBidCall(rec)} prevents opponents from seeing your high cards during play.`;
    return {
      candidateBid,
      isLegal: true,
      matchesRecommendation: false,
      verdict: 'risky',
      headline: `Reveal (R) gives away information unnecessarily.`,
      explanation: why,
      keyDifferences: [why],
    };
  }

  // Case C: Recommended is Double (X)
  if (rec === 'X') {
    const isTakeout = analysis.category === 'takeout_double';
    if (candidateBid === 'P') {
      return {
        candidateBid,
        isLegal: true,
        matchesRecommendation: false,
        verdict: 'missed_double',
        headline: isTakeout
          ? `Passing misses a clear Takeout Double.`
          : `Passing misses a profitable Penalty Double.`,
        explanation: isTakeout
          ? `With ${h.hcp} HCP and support for all unbid suits, Double (X) brings partner into the auction instead of letting opponents play cheaply.`
          : `Opponents have overbid and you can collect extra penalty points with Double (X).`,
        keyDifferences: [analysis.reasons[0] ?? analysis.headline],
      };
    }
    return {
      candidateBid,
      isLegal: true,
      matchesRecommendation: false,
      verdict: 'missed_double',
      headline: isTakeout
        ? `${formatBidCall(candidateBid)} is narrower than a Takeout Double (X).`
        : `${formatBidCall(candidateBid)} lets opponents off the hook instead of Doubling.`,
      explanation: isTakeout
        ? `A Takeout Double (X) invites partner to pick the best unbid suit instead of guessing ${formatBidCall(
            candidateBid,
          )} alone.`
        : `Doubling opponents’ overbid scores more reliably than trying to make ${formatBidCall(
            candidateBid,
          )}.`,
      keyDifferences: [analysis.reasons[0] ?? analysis.headline],
    };
  }

  // Case D: Candidate is Double (X) when not recommended
  if (candidateBid === 'X') {
    const explanation =
      view.level === 10
        ? `Double here either lacks Takeout shape (short in opponents’ suit with 12+ HCP and 3+ cards in every unbid suit) or lacks the trump length/strength for a safe Penalty Double. ${formatBidCall(
            rec,
          )} is cleaner.`
        : `Opponents are not overbid enough (and you don’t have a dominant trump stack) to make a Penalty Double safe; doubling a making contract gives opponents huge bonus points.`;
    return {
      candidateBid,
      isLegal: true,
      matchesRecommendation: false,
      verdict: 'risky',
      headline: `Double (X) is too risky here.`,
      explanation,
      keyDifferences: [explanation],
    };
  }

  // Case E: Candidate is Redouble (XX) or Recommended is Redouble (XX)
  if (rec === 'XX') {
    return {
      candidateBid,
      isLegal: true,
      matchesRecommendation: false,
      verdict: 'underbid',
      headline: `${formatBidCall(candidateBid)} leaves Redouble (XX) bonus points on the table.`,
      explanation: `Your side has a large strength cushion over what is needed to make the doubled contract, so Redouble (XX) maximizes your score.`,
      keyDifferences: [analysis.reasons[0] ?? analysis.headline],
    };
  }
  if (candidateBid === 'XX') {
    return {
      candidateBid,
      isLegal: true,
      matchesRecommendation: false,
      verdict: 'risky',
      headline: `Redouble (XX) adds unnecessary risk.`,
      explanation: `Redoubling raises the stakes dramatically if the contract slips — only Redouble with a clear 3+ point strength cushion. ${formatBidCall(
        rec,
      )} is safer.`,
      keyDifferences: [`Recommended call is ${formatBidCall(rec)}.`],
    };
  }

  // Case F: Candidate is Pass when a contract bid is recommended
  if (candidateBid === 'P' && recParsed) {
    if (analysis.category === 'blackwood') {
      return {
        candidateBid,
        isLegal: true,
        matchesRecommendation: false,
        verdict: 'underbid',
        headline: `Never Pass during a Blackwood Ace Ask.`,
        explanation: `Blackwood 4NT is forcing — passing leaves your partnership stranded in 4NT instead of reaching the right Slam or 5-level trump contract.`,
        keyDifferences: [analysis.reasons[0] ?? analysis.headline],
      };
    }
    if (analysis.category === 'stayman') {
      return {
        candidateBid,
        isLegal: true,
        matchesRecommendation: false,
        verdict: 'underbid',
        headline: `Passing misses a Stayman check for a 4-4 major fit.`,
        explanation: analysis.reasons[0] ?? analysis.headline,
        keyDifferences: [analysis.reasons[0] ?? analysis.headline],
      };
    }
    if (analysis.category === 'slam_bid') {
      return {
        candidateBid,
        isLegal: true,
        matchesRecommendation: false,
        verdict: 'underbid',
        headline: `Passing misses a Slam (${formatBidCall(rec)}).`,
        explanation: `Your side has Slam-level values; passing gives up the huge Slam bonus.`,
        keyDifferences: [analysis.reasons[0] ?? analysis.headline],
      };
    }
    if (analysis.category === 'game_bid') {
      return {
        candidateBid,
        isLegal: true,
        matchesRecommendation: false,
        verdict: 'underbid',
        headline: `Passing misses Game (${formatBidCall(rec)}).`,
        explanation: `Your partnership has Game values — stopping below Game gives up the Game bonus.`,
        keyDifferences: [analysis.reasons[0] ?? analysis.headline],
      };
    }
    const verdict: BidAlternativeVerdict =
      analysis.category === 'competitive' || analysis.category === 'overcall'
        ? 'reasonable'
        : 'underbid';
    return {
      candidateBid,
      isLegal: true,
      matchesRecommendation: false,
      verdict,
      headline:
        verdict === 'reasonable'
          ? `Pass is playable, though ${formatBidCall(rec)} competes better.`
          : `Passing underbids your hand compared to ${formatBidCall(rec)}.`,
      explanation: isLevel2
        ? `With ${h.honors} honor cards (10–A)${
            p.fitLength >= 8 ? ` and a ${p.fitLength}-card fit` : ''
          }, ${formatBidCall(rec)} wins the auction at a safe level.`
        : analysis.reasons[0] ??
          `${formatBidCall(rec)} better reflects your strength.`,
      keyDifferences: [analysis.reasons[0] ?? analysis.headline],
    };
  }

  // Case G: Recommended is Pass, candidate is a contract bid
  if (rec === 'P' && candParsed) {
    if (isLevel2) {
      return {
        candidateBid,
        isLegal: true,
        matchesRecommendation: false,
        verdict: 'overbid',
        headline: `${formatBidCall(candidateBid)} overbids at Level 2.`,
        explanation: `With ${h.honors} honor cards (10–A)${
          p.fitLength >= 8 ? ` and a ${p.fitLength}-card fit` : ' and no 8+ card fit'
        }, contracting for ${6 + candParsed.level} tricks asks for too many tricks. Pass is safer.`,
        keyDifferences: [analysis.reasons[0] ?? analysis.headline],
      };
    }

    const needed = candParsed.strain
      ? requiredHcpForContract(candParsed.level, candParsed.strain)
      : candParsed.level >= 4
        ? 25
        : 18 + (candParsed.level - 1) * 2;
    const myPtsText =
      p.effectiveCombinedPoints !== null
        ? `${p.effectiveCombinedPoints} effective combined points`
        : `${h.hcp} HCP`;
    const pullingPartnerFit =
      view.highestBid !== null &&
      partnershipOf(view.highestBid.seat) === partnershipOf(analysis.seat) &&
      candParsed.strain !== undefined &&
      view.highestBid.strain !== undefined &&
      candParsed.strain !== view.highestBid.strain;

    return {
      candidateBid,
      isLegal: true,
      matchesRecommendation: false,
      verdict: pullingPartnerFit ? 'wrong_strain' : 'overbid',
      headline: pullingPartnerFit
        ? `${formatBidCall(candidateBid)} pulls partner out of a better spot.`
        : `${formatBidCall(candidateBid)} overbids — Pass is safer.`,
      explanation: pullingPartnerFit
        ? `Partner already placed the contract well; pulling to ${formatBidCall(
            candidateBid,
          )} climbs higher into a worse strain.`
        : `${formatBidCall(candidateBid)} typically needs ~${needed} combined points, while your side shows ${myPtsText}. Passing avoids going down.`,
      keyDifferences: [analysis.reasons[0] ?? analysis.headline],
    };
  }

  // Case H: Both recommended and candidate are contract bids
  if (recParsed && candParsed) {
    if (isLevel2) {
      const over = candParsed.level > recParsed.level;
      return {
        candidateBid,
        isLegal: true,
        matchesRecommendation: false,
        verdict: over ? 'overbid' : 'underbid',
        headline: over
          ? `${formatBidCall(candidateBid)} climbs higher than needed.`
          : `${formatBidCall(candidateBid)} is too timid compared to ${formatBidCall(rec)}.`,
        explanation: over
          ? `With ${h.honors} honor cards (10–A), ${formatBidCall(rec)} is already high enough; jumping to Level ${candParsed.level} risks going down.`
          : `With ${h.honors} honor cards (10–A), you have enough strength to bid ${formatBidCall(rec)}.`,
        keyDifferences: [analysis.reasons[0] ?? analysis.headline],
      };
    }

    // Same strain, different level
    if (candParsed.strain === recParsed.strain) {
      if (candParsed.level > recParsed.level) {
        const needed = candParsed.strain
          ? requiredHcpForContract(candParsed.level, candParsed.strain)
          : 25;
        return {
          candidateBid,
          isLegal: true,
          matchesRecommendation: false,
          verdict: 'overbid',
          headline: `${formatBidCall(candidateBid)} overbids past ${formatBidCall(rec)}.`,
          explanation: `${formatBidCall(candidateBid)} needs ~${needed} combined points (${
            6 + candParsed.level
          } tricks), which stretches beyond your current strength.`,
          keyDifferences: [analysis.reasons[0] ?? analysis.headline],
        };
      }
      const isClosePartscore =
        candParsed.level === recParsed.level - 1 &&
        recParsed.level <= 3 &&
        analysis.category !== 'game_bid';
      return {
        candidateBid,
        isLegal: true,
        matchesRecommendation: false,
        verdict: isClosePartscore ? 'reasonable' : 'underbid',
        headline: isClosePartscore
          ? `${formatBidCall(candidateBid)} is a cautious alternative to ${formatBidCall(rec)}.`
          : `${formatBidCall(candidateBid)} underbids compared to ${formatBidCall(rec)}.`,
        explanation:
          analysis.category === 'game_bid'
            ? `Stopping at ${formatBidCall(candidateBid)} risks missing the Game bonus in ${formatBidCall(rec)}.`
            : `${formatBidCall(rec)} better matches your strength (${
                p.effectiveCombinedPoints !== null
                  ? `${p.effectiveCombinedPoints} effective points`
                  : `${h.hcp} HCP`
              }).`,
        keyDifferences: [analysis.reasons[0] ?? analysis.headline],
      };
    }

    // Different strain (Levels 5–10)
    const missedFit =
      recParsed.strain !== undefined &&
      recParsed.strain !== 'NT' &&
      p.bestStrain === recParsed.strain &&
      p.fitLength >= 8;

    let explanation = `${formatBidCall(rec)} chooses a better strain than ${formatBidCall(candidateBid)}.`;
    if (analysis.category === 'blackwood') {
      explanation = `In Blackwood, ${formatBidCall(rec)} is the exact Ace response or Ace Ask — bidding ${formatBidCall(
        candidateBid,
      )} sends the wrong Ace count or skips the Ace check.`;
    } else if (analysis.category === 'stayman') {
      explanation = `With Stayman active, ${formatBidCall(rec)} accurately asks for or reports a 4-card major; ${formatBidCall(
        candidateBid,
      )} disrupts the Stayman sequence.`;
    } else if (
      candParsed.strain === 'NT' &&
      p.opponentBidSuits.length > 0 &&
      !p.stopsOpponentSuits
    ) {
      explanation = `${formatBidCall(candidateBid)} is dangerous in No Trump without a stopper in opponents’ ${p.opponentBidSuits
        .map((s) => SUIT_NAME[s])
        .join('/')} suit; ${formatBidCall(rec)} avoids that weakness.`;
    } else if (
      recParsed.strain === 'NT' &&
      (candParsed.strain === 'C' || candParsed.strain === 'D')
    ) {
      explanation = `${formatBidCall(rec)} reaches Game in 9 tricks (3NT), whereas a minor contract needs 11 tricks (5♣/5♦) for Game.`;
    } else if (missedFit && recParsed.strain && recParsed.strain !== 'NT') {
      explanation = `Your partnership has a ${p.fitLength}-card ${SUIT_NAME[recParsed.strain]} fit — playing in ${formatBidCall(
        rec,
      )} gives trump control instead of switching to ${formatBidCall(candidateBid)}.`;
    } else if (
      candParsed.strain &&
      candParsed.strain !== 'NT' &&
      h.suitLengths[candParsed.strain] < 4
    ) {
      explanation = `You only hold ${h.suitLengths[candParsed.strain]} ${SUIT_NAME[candParsed.strain]}, too short to suggest ${formatBidCall(
        candidateBid,
      )} naturally over ${formatBidCall(rec)}.`;
    } else if (analysis.reasons[0]) {
      explanation = `${analysis.reasons[0]} That makes ${formatBidCall(rec)} stronger than ${formatBidCall(
        candidateBid,
      )}.`;
    }

    return {
      candidateBid,
      isLegal: true,
      matchesRecommendation: false,
      verdict: missedFit ? 'missed_fit' : 'wrong_strain',
      headline: missedFit
        ? `${formatBidCall(candidateBid)} misses your ${p.fitLength}-card ${
            SUIT_NAME[recParsed.strain as Suit]
          } fit.`
        : `${formatBidCall(rec)} is a better strain than ${formatBidCall(candidateBid)}.`,
      explanation,
      keyDifferences: [explanation],
    };
  }

  return {
    candidateBid,
    isLegal: true,
    matchesRecommendation: false,
    verdict: 'risky',
    headline: `${formatBidCall(rec)} is preferred over ${formatBidCall(candidateBid)}.`,
    explanation: analysis.reasons[0] ?? analysis.headline,
    keyDifferences: analysis.reasons,
  };
}

function buildTopAlternatives(
  view: SanitizedGameView,
  analysis: BidAnalysis,
): BidAlternative[] {
  if (!analysis.isYourTurn || !analysis.recommendedCall) return [];

  const rec = analysis.recommendedCall;
  const candidates: BidCall[] = [];
  const pushIfLegal = (call: BidCall | null) => {
    if (!call || call === rec) return;
    if (!view.legalBids.includes(call)) return;
    if (!candidates.includes(call)) candidates.push(call);
  };

  // Always offer Pass if recommended isn't Pass
  pushIfLegal('P');

  // Level 9 Reveal
  if (view.level === 9) {
    pushIfLegal('R');
  }

  // Double / Redouble if legal
  if (view.level >= 6) {
    pushIfLegal('X');
    pushIfLegal('XX');
  }

  const config = getLevelConfig(view.level);
  const recParsed = parseContractBid(rec);
  const bestStrain = analysis.partnershipSummary.bestStrain;

  if (config.auctionKind === 'level_only') {
    const baseLvl = recParsed?.level ?? (view.highestBid ? view.highestBid.level + 1 : 1);
    if (baseLvl >= 1 && baseLvl <= 7) {
      pushIfLegal(String(baseLvl) as BidCall);
    }
    if (baseLvl + 1 <= 7) {
      pushIfLegal(String(baseLvl + 1) as BidCall);
    }
    if (baseLvl - 1 >= 1) {
      pushIfLegal(String(baseLvl - 1) as BidCall);
    }
  } else {
    // Strain-level plausible alternatives
    const ownCounts = analysis.handSummary.suitLengths;
    const longest = analysis.handSummary.longestSuit;
    const minLevel = view.highestBid?.level ?? 1;

    // Step below / above recommended in same strain
    if (recParsed?.strain) {
      if (recParsed.level > 1) {
        pushIfLegal(
          makeStrainBid((recParsed.level - 1) as BidLevel, recParsed.strain),
        );
      }
      if (recParsed.level < 7) {
        pushIfLegal(
          makeStrainBid((recParsed.level + 1) as BidLevel, recParsed.strain),
        );
      }
    }

    // Best fit strain or NT alternative at cheapest legal level
    const strainsToTry: Strain[] = [];
    if (bestStrain) strainsToTry.push(bestStrain);
    strainsToTry.push('NT', longest, 'S', 'H', 'D', 'C');

    for (const s of strainsToTry) {
      if (candidates.length >= 4) break;
      if (s !== 'NT' && ownCounts[s] < 4 && s !== bestStrain) continue;
      for (let lvl = minLevel; lvl <= Math.min(4, minLevel + 1); lvl++) {
        const c = makeStrainBid(lvl as BidLevel, s);
        if (c !== rec && view.legalBids.includes(c)) {
          pushIfLegal(c);
          break;
        }
      }
    }

    // Offer 3NT if legal and not yet included (common beginner question!)
    if (candidates.length < 4 && analysis.handSummary.hcp >= 10) {
      pushIfLegal('3NT');
    }
  }

  return candidates.slice(0, 3).map((bid) => {
    const comp = compareBid(view, bid, analysis);
    return {
      bid,
      verdict: comp.verdict,
      reason: comp.explanation,
    };
  });
}

// ============================================================================
// Post-Hand Fair-Information Auction Review: reviewAuction()
// ============================================================================

function verdictToGrade(verdict: BidAlternativeVerdict): AuctionReviewGrade {
  switch (verdict) {
    case 'optimal':
      return 'Optimal';
    case 'reasonable':
      return 'Reasonable';
    case 'underbid':
      return 'Underbid';
    case 'overbid':
      return 'Overbid';
    case 'wrong_strain':
      return 'Wrong Strain';
    case 'missed_fit':
      return 'Missed Fit';
    case 'missed_double':
      return 'Missed Double';
    case 'missed_reveal':
      return 'Missed Reveal';
    case 'risky':
    case 'illegal':
      return 'Risky';
  }
}

export function reviewAuction(input: AuctionReviewInput): AuctionReviewEntry[] {
  const config = getLevelConfig(input.level);
  if (config.auctionKind === 'none' || input.auction.length === 0) {
    return [];
  }

  let state = createGame({
    mode: 'bidding',
    level: input.level,
    dealer: input.dealer,
    hands: input.allHands,
  });
  state = {
    ...state,
    vulnerability: config.hasVulnerability ? input.vulnerability : 'none',
  };

  const entries: AuctionReviewEntry[] = [];

  for (let i = 0; i < input.auction.length; i++) {
    const item = input.auction[i]!;
    if (state.phase !== 'bidding' || state.currentTurn !== item.seat) {
      break;
    }

    if (item.seat === input.viewerSeat) {
      const fairView = sanitizeViewForSeat(state, input.viewerSeat);
      const analysis = analyzeBid(fairView);
      const comparison = compareBid(fairView, item.bid, analysis);
      entries.push({
        auctionIndex: i,
        seat: item.seat,
        actualBid: item.bid,
        recommendedBid: analysis.recommendedCall ?? 'P',
        grade: verdictToGrade(comparison.verdict),
        isOptimal: comparison.matchesRecommendation,
        explanation: comparison.matchesRecommendation
          ? analysis.headline
          : comparison.explanation,
      });
    }

    try {
      state = applyBid(state, item.seat, item.bid);
    } catch {
      break;
    }
  }

  return entries;
}
