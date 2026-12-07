import {
  RANK_LABELS,
  SEATS,
  SUITS,
  type Card,
  type HandzLevel,
  type Rank,
  type SanitizedGameView,
  type Seat,
  type Strain,
  type Suit,
} from '../types.js';
import { cardEquals } from '../engine/deck.js';
import { getLevelConfig } from '../engine/levels.js';
import {
  determineTrickWinner,
  partnerOf,
  partnershipOf,
} from '../engine/rules.js';
import {
  buildCardTracker,
  cardStrength,
  chooseHeuristicCardWithReason,
  groupBySuit,
  isMasterAgainstUnseen,
  lowestByRank,
  type CardTracker,
  type HeuristicCardDecision,
  type PlayRuleTag,
} from './cardPlay.js';
import { buildDefenseSignals } from './defense.js';
import {
  ENDGAME_COACH_MAX_TRICKS,
  evaluateEndgameCandidates,
  type EndgameAnalysisResult,
  type EndgameCoachOptions,
} from './endgameSearch.js';

export type { PlayRuleTag };

// ============================================================================
// Public Types
// ============================================================================

export type PlayRole = 'declarer' | 'declarer_dummy' | 'defender';

export type PlayConfidence =
  | 'forced'
  | 'exact_search'
  | 'monte_carlo_search'
  | 'tactical_rule'
  | 'waiting';

export type PlayComparisonVerdict =
  | 'optimal'
  | 'equivalent'
  | 'reasonable'
  | 'suboptimal'
  | 'mistake'
  | 'blunder'
  | 'illegal';

export interface PlayFinesseRadarItem {
  suit: Suit;
  pattern: string;
  targetHonor: Rank;
  summary: string;
}

export interface PlayPlanSummary {
  contractText: string | null;
  strain: Strain;
  trumpSuit: Suit | null;
  role: PlayRole;
  activeSeat: Seat;
  trickNumber: number;
  trickPosition: 1 | 2 | 3 | 4;
  ourTricks: number;
  theirTricks: number;
  goalTricks: number;
  tricksNeeded: number;
  remainingTricks: number;
  opponentsTrumpsOut: number | null;
  knownVoids: Array<{ seat: Seat; suit: Suit }>;
  sureWinners: number | null;
  finesseOpportunities: PlayFinesseRadarItem[];
  partnerBidSuit: Suit | null;
  partnerFirstLeadSuit: Suit | null;
  currentTrickSummary: string;
  waitingTip?: string;
}

export interface PlayEndgameCandidateSummary {
  card: Card;
  equivalentCards: Card[];
  expectedTotalTricks: number;
  expectedRemainingTricks: number;
  expectedScore: number;
  goalSuccessRate: number;
}

export interface PlayEndgameSummary {
  worldsSolved: number;
  remainingTricks: number;
  exactSingleWorld: boolean;
  expectedTotalTricks: number;
  goalSuccessRate: number;
  heuristicOverridden: boolean;
  candidates: PlayEndgameCandidateSummary[];
}

export interface PlayAnalysis {
  phase: 'playing';
  level: HandzLevel;
  canAct: boolean;
  role: PlayRole;
  activeSeat: Seat;
  trickNumber: number;
  trickPosition: 1 | 2 | 3 | 4;
  planSummary: PlayPlanSummary;
  recommendedCard: Card | null;
  equivalentCards: Card[];
  ruleTag: PlayRuleTag | null;
  principleLabel: string;
  confidence: PlayConfidence;
  endgameSummary: PlayEndgameSummary | null;
  headline: string;
  explanation: string;
  keyPoints: string[];
  alternativeCards: Card[];
  forbiddenConcepts: string[];
  /** Verified card strings present in visible hands, tricks, or explicitly noted missing honors */
  allowedCardsInFacts: string[];
}

export interface PlayComparison {
  candidateCard: Card;
  recommendedCard: Card;
  verdict: PlayComparisonVerdict;
  headline: string;
  explanation: string;
  trickDelta?: number;
  goalSuccessDelta?: number;
}

export interface PlayCoachNarration {
  headline: string;
  explanation: string;
  keyPoints: string[];
  alternativeNote?: string;
  answerToQuestion?: string;
}

export type AnalyzePlaySource =
  | 'gemini_grounded'
  | 'engine_fallback'
  | 'engine';

export interface AnalyzePlayRequest {
  view: SanitizedGameView;
  candidateCard?: Card;
  question?: string;
}

export interface AnalyzePlayResponse {
  analysis: PlayAnalysis;
  comparison?: PlayComparison;
  narration: PlayCoachNarration;
  source: AnalyzePlaySource;
  cached?: boolean;
}

export interface AnalyzePlayOptions {
  /** Run Tricks 7–13 fair-info minimax search (default: true). Set false for instant non-spoiling preview. */
  includeEndgameSearch?: boolean;
  endgameOptions?: EndgameCoachOptions;
}

// ============================================================================
// Formatting Helpers
// ============================================================================

const SUIT_SYMBOLS: Record<Suit, string> = {
  S: '♠',
  H: '♥',
  D: '♦',
  C: '♣',
};

const SUIT_NAMES: Record<Suit, string> = {
  S: 'Spades',
  H: 'Hearts',
  D: 'Diamonds',
  C: 'Clubs',
};

const SUIT_SINGULAR: Record<Suit, string> = {
  S: 'Spade',
  H: 'Heart',
  D: 'Diamond',
  C: 'Club',
};

const SEAT_NAMES: Record<Seat, string> = {
  N: 'North',
  E: 'East',
  S: 'South',
  W: 'West',
};

export function formatCardLabel(card: Card): string {
  return `${RANK_LABELS[card.rank]}${SUIT_SYMBOLS[card.suit]}`;
}

export function formatCardAscii(card: Card): string {
  return `${RANK_LABELS[card.rank]}${card.suit}`;
}

function formatHonorCard(rank: number, suit: Suit): string {
  const label = RANK_LABELS[rank as Rank] ?? String(rank);
  return `${label}${SUIT_SYMBOLS[suit]}`;
}

function formatStrain(strain: Strain): string {
  return strain === 'NT' ? 'NT' : SUIT_SYMBOLS[strain];
}

function formatPercent(rate: number): string {
  return `${Math.round(Math.max(0, Math.min(1, rate)) * 100)}%`;
}

function getSeatLabelForViewer(
  seat: Seat,
  viewerSeat: Seat | null,
  dummySeat: Seat | null,
): string {
  if (viewerSeat !== null) {
    if (seat === viewerSeat) return 'South (You)';
    if (seat === dummySeat && seat === partnerOf(viewerSeat)) return 'Dummy';
    if (seat === partnerOf(viewerSeat)) return 'Partner';
  }
  if (seat === dummySeat) return `Dummy (${SEAT_NAMES[seat]})`;
  return SEAT_NAMES[seat];
}

function getActiveAndPartnerHands(view: SanitizedGameView): {
  activeHand: Card[];
  partnerVisibleHand: Card[] | null;
  handLabel: string;
  partnerHandLabel: string;
} {
  const playingDummy =
    view.dummyRevealed &&
    view.dummyHand !== null &&
    view.currentTurn === view.dummySeat &&
    view.viewerSeat !== view.dummySeat;

  if (playingDummy && view.dummyHand) {
    return {
      activeHand: view.dummyHand,
      partnerVisibleHand: view.yourHand,
      handLabel: 'Dummy',
      partnerHandLabel: 'your hand',
    };
  }

  const isDeclarerSide =
    view.contract !== null &&
    partnershipOf(view.currentTurn) === partnershipOf(view.contract.declarer);

  return {
    activeHand: view.yourHand,
    partnerVisibleHand:
      isDeclarerSide && view.dummyRevealed && view.dummyHand
        ? view.dummyHand
        : null,
    handLabel: 'your hand',
    partnerHandLabel: 'Dummy',
  };
}

function determineRole(view: SanitizedGameView): PlayRole {
  if (!view.contract) return 'defender';
  const actingSeat = view.canAct
    ? view.currentTurn
    : (view.viewerSeat ?? view.currentTurn);
  const declarerSide = partnershipOf(view.contract.declarer);
  const actingSide = partnershipOf(actingSeat);
  if (actingSide !== declarerSide) return 'defender';
  if (
    view.canAct &&
    view.dummySeat !== null &&
    view.currentTurn === view.dummySeat &&
    view.viewerSeat !== view.dummySeat
  ) {
    return 'declarer_dummy';
  }
  return 'declarer';
}

function getForbiddenConceptsForPlay(
  view: SanitizedGameView,
  trumpSuit: Suit | null,
): string[] {
  const forbidden: string[] = [];
  const config = getLevelConfig(view.level);

  if (trumpSuit === null) {
    forbidden.push('ruff', 'overruff', 'draw trumps', 'Supersuit');
  }
  if (view.level === 10 || config.factSheetMode === 'none') {
    forbidden.push('Fact Sheet', 'Fact Sheets');
  }
  if (view.level <= 2) {
    forbidden.push('HCP', 'High Card Points');
  }
  if (view.level === 1) {
    forbidden.push('Blackwood', 'Stayman', 'Takeout Double');
  }
  return forbidden;
}

// ============================================================================
// Non-Spoiling Play Plan Summary ($0, instant)
// ============================================================================

function detectFinesseOpportunities(
  activeHand: readonly Card[],
  partnerHand: readonly Card[],
  trumpSuit: Suit | null,
  tracker: CardTracker,
  activeLabel: string,
  partnerLabel: string,
): PlayFinesseRadarItem[] {
  const myGrouped = groupBySuit(activeHand);
  const pGrouped = groupBySuit(partnerHand);
  const radar: PlayFinesseRadarItem[] = [];

  for (const suit of SUITS) {
    const unseen = tracker.unseenBySuit[suit];
    if (unseen.length === 0) continue;

    const sides: Array<{
      tenaceCards: readonly Card[];
      leadCards: readonly Card[];
      tenaceLabel: string;
      leadLabel: string;
    }> = [
      {
        tenaceCards: pGrouped[suit],
        leadCards: myGrouped[suit],
        tenaceLabel: partnerLabel,
        leadLabel: activeLabel,
      },
      {
        tenaceCards: myGrouped[suit],
        leadCards: pGrouped[suit],
        tenaceLabel: activeLabel,
        leadLabel: partnerLabel,
      },
    ];

    for (const side of sides) {
      if (side.tenaceCards.length < 2 || side.leadCards.length === 0) continue;
      const hasA = side.tenaceCards.some((c) => c.rank === 14);
      const hasK = side.tenaceCards.some((c) => c.rank === 13);
      const hasQ = side.tenaceCards.some((c) => c.rank === 12);
      const hasJ = side.tenaceCards.some((c) => c.rank === 11);
      const hasT = side.tenaceCards.some((c) => c.rank === 10);
      const leadHasK = side.leadCards.some((c) => c.rank === 13);
      const leadHasQ = side.leadCards.some((c) => c.rank === 12);

      if (hasA && hasQ && !hasK && !leadHasK && unseen.includes(13)) {
        radar.push({
          suit,
          pattern: 'A-Q finesse',
          targetHonor: 13,
          summary: `${SUIT_NAMES[suit]}: A-Q in ${side.tenaceLabel} — lead low from ${side.leadLabel} toward A-Q to finesse the missing ${formatHonorCard(13, suit)}.`,
        });
        break;
      }
      if (
        hasA &&
        hasJ &&
        hasT &&
        !hasK &&
        !hasQ &&
        (unseen.includes(13) || unseen.includes(12))
      ) {
        const target = unseen.includes(13) ? 13 : 12;
        radar.push({
          suit,
          pattern: 'A-J-10 deep finesse',
          targetHonor: target,
          summary: `${SUIT_NAMES[suit]}: A-J-10 in ${side.tenaceLabel} — lead low from ${side.leadLabel} to finesse against missing honors.`,
        });
        break;
      }
      if (hasK && hasJ && !hasQ && !leadHasQ && unseen.includes(12)) {
        radar.push({
          suit,
          pattern: 'K-J finesse',
          targetHonor: 12,
          summary: `${SUIT_NAMES[suit]}: K-J in ${side.tenaceLabel} — lead low from ${side.leadLabel} to finesse the missing ${formatHonorCard(12, suit)}.`,
        });
        break;
      }
      if (
        suit !== trumpSuit &&
        hasK &&
        !hasA &&
        !side.leadCards.some((c) => c.rank === 14) &&
        unseen.includes(14) &&
        side.tenaceCards.length >= 2 &&
        side.leadCards.every((c) => c.rank < 12)
      ) {
        radar.push({
          suit,
          pattern: 'Lead toward K',
          targetHonor: 14,
          summary: `${SUIT_NAMES[suit]}: K in ${side.tenaceLabel} — lead low from ${side.leadLabel} toward the King in case the ${formatHonorCard(14, suit)} sits in front.`,
        });
        break;
      }
    }
  }

  return radar.slice(0, 2);
}

function countDeclarerSureWinners(
  handA: readonly Card[],
  handB: readonly Card[],
  tracker: CardTracker,
): number {
  const gA = groupBySuit(handA);
  const gB = groupBySuit(handB);
  let winners = 0;

  for (const suit of SUITS) {
    const combined = [...gA[suit], ...gB[suit]].sort((a, b) => b.rank - a.rank);
    const maxLen = Math.max(gA[suit].length, gB[suit].length);
    let suitMasters = 0;
    const unseen = tracker.unseenBySuit[suit];
    const topUnseen = unseen[0] ?? 0;

    for (const card of combined) {
      if (card.rank > topUnseen) {
        suitMasters++;
      } else {
        break;
      }
    }
    winners += Math.min(suitMasters, maxLen);
  }
  return winners;
}

export function buildPlayPlanSummary(
  view: SanitizedGameView,
  tracker: CardTracker = buildCardTracker(view),
): PlayPlanSummary {
  const strain: Strain = view.contract?.strain ?? 'NT';
  const trumpSuit: Suit | null = strain === 'NT' ? null : strain;
  const role = determineRole(view);
  const viewerSeat = view.viewerSeat ?? 'S';
  const activeSeat = view.canAct ? view.currentTurn : viewerSeat;
  const actingSide = partnershipOf(activeSeat);
  const trickNumber = Math.min(13, view.completedTricksCount + 1);
  const trickPosition = Math.min(4, view.currentTrick.length + 1) as
    | 1
    | 2
    | 3
    | 4;
  const remainingTricks = Math.max(0, 13 - view.completedTricksCount);

  const ourTricks = actingSide === 'NS' ? view.nsTricks : view.ewTricks;
  const theirTricks = actingSide === 'NS' ? view.ewTricks : view.nsTricks;
  const declarerTarget = view.contract ? 6 + view.contract.level : 7;
  const isDeclarerSide = role !== 'defender';
  const goalTricks = isDeclarerSide ? declarerTarget : 14 - declarerTarget;
  const tricksNeeded = Math.max(0, goalTricks - ourTricks);

  const contractText = view.contract
    ? `${view.contract.level}${formatStrain(view.contract.strain)}${view.contract.doubled && view.contract.doubled !== 'none' ? view.contract.doubled : ''} by ${SEAT_NAMES[view.contract.declarer]}`
    : null;

  // Known voids (fair info: cardTracker + visible Level 1 live remainingSuits)
  const knownVoidSet = new Set<string>();
  const knownVoids: Array<{ seat: Seat; suit: Suit }> = [];
  const config = getLevelConfig(view.level);

  for (const seat of SEATS) {
    if (seat === viewerSeat) continue;
    if (view.dummyRevealed && seat === view.dummySeat) continue;
    for (const suit of SUITS) {
      const fromTracker = tracker.voidSeats[seat].has(suit);
      const fromLiveSheet =
        config.liveSuitCounts &&
        view.factSheets?.[seat]?.visible &&
        view.factSheets[seat]?.remainingSuits?.[suit] === 0;
      if (fromTracker || fromLiveSheet) {
        const key = `${seat}-${suit}`;
        if (!knownVoidSet.has(key)) {
          knownVoidSet.add(key);
          knownVoids.push({ seat, suit });
        }
      }
    }
  }

  let opponentsTrumpsOut: number | null = null;
  let sureWinners: number | null = null;
  let finesseOpportunities: PlayFinesseRadarItem[] = [];

  if (isDeclarerSide && view.dummyRevealed && view.dummyHand) {
    const { activeHand, partnerVisibleHand, handLabel, partnerHandLabel } =
      getActiveAndPartnerHands(view);
    if (trumpSuit !== null) {
      opponentsTrumpsOut = tracker.unseenBySuit[trumpSuit].length;
    }
    if (partnerVisibleHand) {
      sureWinners = countDeclarerSureWinners(
        activeHand,
        partnerVisibleHand,
        tracker,
      );
      finesseOpportunities = detectFinesseOpportunities(
        activeHand,
        partnerVisibleHand,
        trumpSuit,
        tracker,
        handLabel,
        partnerHandLabel,
      );
    }
  }

  let partnerBidSuit: Suit | null = null;
  let partnerFirstLeadSuit: Suit | null = null;
  if (!isDeclarerSide) {
    const defSignals = buildDefenseSignals(view, trumpSuit);
    partnerBidSuit = defSignals.auction.partnerBidSuits[0] ?? null;
    partnerFirstLeadSuit = tracker.partnerFirstLeadSuit;
  }

  let currentTrickSummary: string;
  if (view.currentTrick.length === 0) {
    currentTrickSummary = `Leading to Trick ${trickNumber} (1st seat)`;
  } else {
    const lead = view.currentTrick[0]!;
    const leadSeatLabel = getSeatLabelForViewer(
      lead.seat,
      view.viewerSeat,
      view.dummySeat,
    );
    const winnerSeat = determineTrickWinner(view.currentTrick, strain);
    const winnerPlay =
      view.currentTrick.find((p) => p.seat === winnerSeat) ?? lead;
    const winnerLabel = getSeatLabelForViewer(
      winnerSeat,
      view.viewerSeat,
      view.dummySeat,
    );
    const posLabel =
      trickPosition === 2
        ? '2nd seat'
        : trickPosition === 3
          ? '3rd seat'
          : '4th seat';
    currentTrickSummary =
      view.currentTrick.length === 1
        ? `${posLabel} — ${leadSeatLabel} led ${formatCardLabel(lead.card)}`
        : `${posLabel} — ${leadSeatLabel} led ${formatCardLabel(lead.card)}; ${winnerLabel} winning with ${formatCardLabel(winnerPlay.card)}`;
  }

  let waitingTip: string | undefined;
  if (!view.canAct) {
    const turnOwner =
      view.currentTurn === view.dummySeat && view.contract
        ? `${SEAT_NAMES[view.contract.declarer]} (playing Dummy)`
        : SEAT_NAMES[view.currentTurn];
    waitingTip = config.liveSuitCounts
      ? `Waiting for ${turnOwner}. Watch the live suit counters for a 0 — that warns of a void.`
      : `Waiting for ${turnOwner}. Count high honors as they fall and track remaining trumps or long suits.`;
  }

  return {
    contractText,
    strain,
    trumpSuit,
    role,
    activeSeat,
    trickNumber,
    trickPosition,
    ourTricks,
    theirTricks,
    goalTricks,
    tricksNeeded,
    remainingTricks,
    opponentsTrumpsOut,
    knownVoids,
    sureWinners,
    finesseOpportunities,
    partnerBidSuit,
    partnerFirstLeadSuit,
    currentTrickSummary,
    waitingTip,
  };
}

// ============================================================================
// Principle Labels & Deterministic Coaching Copy
// ============================================================================

export function getPrincipleLabelForTag(tag: PlayRuleTag): string {
  switch (tag) {
    case 'forced_singleton':
      return 'Forced Play';
    case 'declarer_short_hand_ruff':
      return 'Short-Hand Ruff';
    case 'declarer_draw_trumps_unblock':
      return 'Unblock & Draw Trumps';
    case 'declarer_draw_trumps_master':
      return 'Draw Trumps';
    case 'declarer_draw_trumps_finesse':
      return 'Trump Finesse';
    case 'declarer_draw_trumps_lead':
      return 'Draw Trumps';
    case 'declarer_ruff_in_partner_hand':
      return 'Ruff Losers';
    case 'declarer_unblock_shorter_hand':
      return 'Unblock Short Hand';
    case 'declarer_unblock_partner_short':
      return 'Unblock Partner';
    case 'declarer_cash_master':
      return 'Cash Winner';
    case 'declarer_cross_to_established':
      return 'Run Long Suit';
    case 'declarer_establish_long_suit':
      return 'Establish Long Suit';
    case 'declarer_run_honor_finesse':
      return 'Honor Finesse';
    case 'declarer_lead_toward_tenace':
      return 'Finesse Toward Tenace';
    case 'declarer_cross_for_finesse':
      return 'Cross to Finesse';
    case 'declarer_lead_fallback':
      return 'Develop Suit';
    case 'defender_lead_partner_suit_sequence':
      return "Partner's Suit Sequence";
    case 'defender_lead_honor_sequence':
      return 'Top of Sequence';
    case 'defender_lead_partner_bid_suit':
      return "Lead Partner's Suit";
    case 'defender_lead_singleton_ruff':
      return 'Singleton Lead';
    case 'defender_lead_interior_sequence':
      return 'Interior Sequence';
    case 'defender_lead_safe_trump':
      return 'Safe Trump Lead';
    case 'defender_lead_fourth_best':
      return '4th-Best Lead';
    case 'defender_lead_top_of_nothing':
      return 'Top of Nothing';
    case 'defender_lead_doubleton':
      return 'Top of Doubleton';
    case 'defender_lead_cash_master':
      return 'Cash Master';
    case 'defender_lead_continue_encouraged':
      return 'Continue Encouraged Suit';
    case 'defender_lead_partner_discard':
      return "Honor Partner's Signal";
    case 'defender_lead_return_partner':
      return "Return Partner's Lead";
    case 'defender_lead_through_dummy':
      return 'Lead Through Strength';
    case 'defender_lead_up_to_dummy':
      return 'Lead to Weakness';
    case 'defender_lead_longest_suit':
      return 'Active Lead';
    case 'second_hand_nt_holdup':
      return 'NT Hold-Up Play';
    case 'second_hand_finesse_aq':
      return '2nd-Seat A-Q Finesse';
    case 'second_hand_cover_honor':
      return 'Cover an Honor';
    case 'second_hand_duck_touching_honors':
      return 'Cover Last Honor';
    case 'second_hand_cannot_beat':
      return 'Follow Low';
    case 'second_hand_low':
    case 'second_hand_low_count':
      return '2nd Hand Low';
    case 'third_hand_unblock_overtake':
      return 'Unblock Overtake';
    case 'third_hand_defender_unblock':
      return 'NT Unblock';
    case 'third_hand_duck_partner_master':
      return 'Duck Partner Winner';
    case 'third_hand_let_finesse_ride':
      return 'Let Finesse Ride';
    case 'third_hand_cannot_beat':
      return 'Follow Low';
    case 'third_hand_attitude_signal':
      return 'Attitude Signal';
    case 'third_hand_fourth_seat_void_cheap':
      return 'Win Cheaply';
    case 'third_hand_finesse_aq':
      return 'A-Q Finesse';
    case 'third_hand_finesse_deep':
      return 'Deep Finesse';
    case 'third_hand_finesse_kj':
      return 'K-J Finesse';
    case 'third_hand_finesse_king':
      return 'Finesse King';
    case 'third_hand_finesse_against_dummy':
      return '3rd-Hand Finesse';
    case 'third_hand_avoid_sacrifice_into_void':
      return 'Avoid Known Ace';
    case 'third_hand_high_lowest_of_equals':
      return 'Lowest of Equals';
    case 'third_hand_high':
      return '3rd Hand High';
    case 'fourth_hand_duck_partner_winning':
      return 'Duck Partner Winner';
    case 'fourth_hand_cannot_beat':
      return 'Follow Low';
    case 'fourth_hand_nt_holdup':
      return 'NT Hold-Up Play';
    case 'fourth_hand_win_cheaply':
      return '4th Hand Cheap Win';
    case 'void_partner_winning_discard':
    case 'void_partner_4th_master_discard':
      return 'Save Trump — Discard';
    case 'void_nt_discard':
      return 'Smart Discard';
    case 'void_ruff_protect_contract':
      return 'Ruff to Protect';
    case 'void_short_hand_ruff':
      return 'Short-Hand Ruff';
    case 'void_high_ruff_prevent_overruff':
      return 'Ruff High';
    case 'void_overruff':
      return 'Overruff Cheaply';
    case 'void_ruff_cheaply':
      return 'Ruff Cheaply';
    case 'void_preserve_long_trumps_discard':
      return 'Preserve Trumps';
    case 'void_defender_discard_signal':
      return 'Discard Signal';
    case 'void_cannot_ruff_discard':
      return 'Discard Loser';
    case 'endgame_minimax_confirmed':
      return 'Endgame Verified';
    case 'endgame_minimax_override':
      return 'Endgame Minimax';
  }
}

function buildDeterministicExplanation(
  view: SanitizedGameView,
  decision: HeuristicCardDecision,
  plan: PlayPlanSummary,
  tracker: CardTracker,
  endgame: EndgameAnalysisResult | null,
): { headline: string; explanation: string; keyPoints: string[] } {
  const card = decision.card;
  const cLabel = formatCardLabel(card);
  const suitName = SUIT_NAMES[card.suit];
  const { handLabel, partnerHandLabel } = getActiveAndPartnerHands(view);
  const detail = decision.detail;
  const trumpName = plan.trumpSuit ? SUIT_NAMES[plan.trumpSuit] : null;

  let headline = `Play ${cLabel} from ${handLabel}`;
  let explanation = `Playing ${cLabel} from ${handLabel} is the best fair-information choice in this position.`;
  const keyPoints: string[] = [];

  switch (decision.ruleTag) {
    case 'forced_singleton':
      headline = `Forced play: ${cLabel}`;
      explanation = `${cLabel} is the only legal card in ${handLabel}.`;
      keyPoints.push(`Only legal ${SUIT_SINGULAR[card.suit]} card available.`);
      break;

    case 'second_hand_cannot_beat':
      headline = `Can't beat ${detail?.ledCard ? formatCardLabel(detail.ledCard) : 'the lead'} — follow low (${cLabel})`;
      explanation = `None of your ${suitName} in ${handLabel} can beat ${detail?.ledCard ? formatCardLabel(detail.ledCard) : 'the led card'}. Follow low with ${cLabel} so you save any higher honors for later tricks.`;
      keyPoints.push(
        `Never throw a high honor under a winning ${detail?.ledCard ? formatCardLabel(detail.ledCard) : 'card'} when you cannot beat it.`,
      );
      break;

    case 'second_hand_low':
      headline = `Second hand low — play ${cLabel}`;
      explanation = `In 2nd seat, play low with ${cLabel} from ${handLabel}. Playing high too early often wastes an honor into 3rd seat or gives away a free trick to the opponent behind you.`;
      keyPoints.push('Classic principle: Second hand low preserves your honors for when they capture an opponent honor.');
      if (detail?.ledCard) {
        keyPoints.push(`Opponent led ${formatCardLabel(detail.ledCard)} — let 3rd and 4th seat commit their higher cards first.`);
      }
      break;

    case 'second_hand_low_count':
      headline = `Second hand low — follow with ${cLabel}`;
      explanation = `Defending in 2nd seat, follow low with ${cLabel} instead of giving away a high honor early. Playing low keeps your honors sitting over the remaining cards while giving Partner standard count.`;
      keyPoints.push('Second hand low avoids crashing honors or handing declarer a free finesse.');
      keyPoints.push('Standard count carding: high-low shows an even number of cards, low-high shows odd.');
      break;

    case 'second_hand_cover_honor':
      headline = `Cover an honor with an honor — play ${cLabel}`;
      explanation = `${detail?.ledCard ? `${formatCardLabel(detail.ledCard)} was led. ` : ''}Covering with ${cLabel} forces out a higher honor and helps promote lower cards in the suit for your partnership.`;
      keyPoints.push('Cover an honor with an honor to promote your side’s remaining cards.');
      break;

    case 'second_hand_duck_touching_honors':
      headline = `Duck the first touching honor — play ${cLabel}`;
      explanation = `Dummy still holds a touching lower honor behind ${detail?.ledCard ? formatCardLabel(detail.ledCard) : 'the led honor'}. Follow low with ${cLabel} and wait to cover the last touching honor instead.`;
      keyPoints.push('Rule: Cover the LAST touching honor, not the first, to maximize promotion.');
      break;

    case 'second_hand_nt_holdup':
    case 'fourth_hand_nt_holdup':
      headline = `Hold up your stopper — duck with ${cLabel}`;
      explanation = `In No Trump, ducking with ${cLabel} cuts the defenders' communication so the opponent with the long suit cannot run it later if they have no side entry.`;
      keyPoints.push('No Trump hold-up play exhausts the partner’s cards in the defenders’ suit.');
      break;

    case 'second_hand_finesse_aq':
      headline = `2nd-seat A-Q finesse — play ${cLabel}`;
      explanation = `An opponent led low into your A-Q tenace while the ${formatHonorCard(13, card.suit)} is unseen. Playing ${cLabel} wins immediately whenever the leader underled the King, and you still keep the Ace if the King sits behind you.`;
      keyPoints.push(`Free finesse against the missing ${formatHonorCard(13, card.suit)} in front.`);
      break;

    case 'third_hand_finesse_aq':
      headline = `Take the A-Q finesse — play ${cLabel}`;
      explanation = `The ${formatHonorCard(13, card.suit)} is still unseen and 2nd seat followed low. Play ${cLabel} (instead of rising with the Ace) to capture the King if it sits in 2nd seat — a 50% play for an extra trick.`;
      keyPoints.push(`Rising with the Ace sets up the opponents' ${formatHonorCard(13, card.suit)}.`);
      keyPoints.push(`If the ${formatHonorCard(13, card.suit)} is in 2nd seat, ${cLabel} wins right now and keeps the Ace intact.`);
      break;

    case 'third_hand_finesse_deep':
      headline = `Take the deep finesse — play ${cLabel}`;
      explanation = `With high honors still unseen behind 2nd seat, insert ${cLabel} in 3rd seat rather than crashing your Ace. Even if it loses, it forces out a higher honor and sets up your remaining cards.`;
      keyPoints.push('Finessing in 3rd seat maximizes tricks against missing honors in 2nd seat.');
      break;

    case 'third_hand_finesse_kj':
      headline = `Take the K-J finesse — play ${cLabel}`;
      explanation = `The ${formatHonorCard(12, card.suit)} is still unseen and 2nd seat followed low. Finesse ${cLabel} in 3rd seat to trap the Queen in 2nd seat while keeping the King guarded.`;
      keyPoints.push(`Playing ${cLabel} gains a trick whenever 2nd seat holds ${formatHonorCard(12, card.suit)}.`);
      break;

    case 'third_hand_finesse_king':
      headline = `Finesse toward the King — play ${cLabel}`;
      explanation = `The ${formatHonorCard(14, card.suit)} is still unseen and 2nd seat played low. Play ${cLabel} now — it wins whenever the Ace sits in 2nd seat.`;
      keyPoints.push(`Leading toward K-x succeeds 50% of the time when ${formatHonorCard(14, card.suit)} is in front.`);
      break;

    case 'third_hand_finesse_against_dummy':
      headline = `3rd-hand finesse against Dummy — play ${cLabel}`;
      explanation = `Dummy played low while still holding ${detail?.dummyHonorCard ? formatCardLabel(detail.dummyHonorCard) : 'a higher honor'}. Play ${cLabel} to force out declarer's card without crashing your higher honor and setting up Dummy.`;
      keyPoints.push('Sit over Dummy’s honor with your higher card rather than giving Dummy an easy winner.');
      break;

    case 'third_hand_high_lowest_of_equals':
      headline = `Third hand high (lowest of equals) — play ${cLabel}`;
      explanation = `In 3rd seat, play high to win or force out a higher honor — and play ${cLabel}, the lowest of your touching honors${detail?.touchingTopCard ? ` (below ${formatCardLabel(detail.touchingTopCard)})` : ''}. It has identical winning strength and tells Partner you hold the higher honor.`;
      keyPoints.push('Third hand high, playing the lowest of touching equals (e.g., Q from K-Q, J from Q-J).');
      break;

    case 'third_hand_high':
      headline = `Third hand high — play ${cLabel}`;
      explanation = `In 3rd seat with an opponent still to play behind you, play your highest card (${cLabel}) to win the trick or drive out a higher honor from 4th seat.`;
      keyPoints.push('Classic principle: Third hand high prevents 4th seat from winning cheaply.');
      break;

    case 'third_hand_duck_partner_master':
      headline = `Save honors under Partner's winner — play ${cLabel}`;
      explanation = `${detail?.partnerCard ? `Partner already leads with ${formatCardLabel(detail.partnerCard)}, which opponents cannot beat. ` : 'Partner already holds the master card. '}Follow low with ${cLabel} to avoid wasting a high card.`;
      keyPoints.push('Never overtake Partner’s sure winner unless you need to unblock.');
      break;

    case 'third_hand_let_finesse_ride':
      headline = `Let the finesse ride — follow low with ${cLabel}`;
      explanation = `${detail?.partnerCard ? `${formatCardLabel(detail.partnerCard)} was led to run a finesse` : 'A finesse honor was led'} and 2nd seat did not cover. Follow low with ${cLabel} so you don't crash your own honors together.`;
      keyPoints.push('When an opponent ducks your honor finesse, let it ride instead of overtaking.');
      break;

    case 'third_hand_unblock_overtake':
      headline = `Overtake to unblock — play ${cLabel}`;
      explanation = `Partner just played their last ${SUIT_SINGULAR[card.suit]} and lacks an outside entry to ${handLabel}. Overtake with ${cLabel} so you stay on lead to cash your running winners.`;
      keyPoints.push('Unblocking overtake prevents stranding established winners in your hand.');
      break;

    case 'third_hand_defender_unblock':
      headline = `Unblock your doubleton honor — play ${cLabel}`;
      explanation = `In No Trump, drop ${cLabel} under Partner's ${detail?.partnerCard ? formatCardLabel(detail.partnerCard) : 'honor lead'} so you don't block Partner's long suit on the next round.`;
      keyPoints.push('Unblocking a doubleton honor keeps Partner’s suit running smoothly in No Trump.');
      break;

    case 'third_hand_attitude_signal':
      headline = `Partner holds the trick — signal attitude with ${cLabel}`;
      explanation = `Partner is already winning with ${detail?.partnerCard ? formatCardLabel(detail.partnerCard) : 'a high honor'}. Play ${cLabel} as a Standard American attitude signal (high encourages continuation, low discourages).`;
      keyPoints.push('Standard attitude: high spot encourages Partner to continue; low spot discourages.');
      break;

    case 'third_hand_cannot_beat':
    case 'fourth_hand_cannot_beat':
      headline = `Can't beat the trick — play low (${cLabel})`;
      explanation = `None of your ${suitName} can beat the winning card on the table. Follow low with ${cLabel} to protect higher cards.`;
      keyPoints.push('Save middle and high honors whenever you cannot win the trick.');
      break;

    case 'third_hand_fourth_seat_void_cheap':
      headline = `4th seat is void — win cheaply with ${cLabel}`;
      explanation = `Because 4th seat is known to be out of ${suitName}, you don't need to play your highest card. Win cheaply with ${cLabel} and save higher honors.`;
      keyPoints.push('Card counting lets you win cheaply once 4th seat is known void.');
      break;

    case 'third_hand_avoid_sacrifice_into_void':
      headline = `Don't play into a known Ace — duck with ${cLabel}`;
      explanation = `2nd seat showed out of ${suitName}, so 4th seat is guaranteed to hold the unseen ${formatHonorCard(14, card.suit)}. Follow low with ${cLabel} instead of sacrificing your King for nothing.`;
      keyPoints.push('Void inference: once 2nd seat is void, any finesse against 2nd seat cannot work.');
      break;

    case 'fourth_hand_duck_partner_winning':
      headline = `Partner already won — follow low with ${cLabel}`;
      explanation = `Partner is already winning with ${detail?.partnerCard ? formatCardLabel(detail.partnerCard) : 'the highest card'} and no opponent plays after you. Follow low with ${cLabel} to save higher cards.`;
      keyPoints.push('4th seat last to play: never overtake Partner’s winning trick.');
      break;

    case 'fourth_hand_win_cheaply':
      headline = `Win cheaply in 4th seat — play ${cLabel}`;
      explanation = `You play last to this trick, so play ${cLabel} — the cheapest card that beats the table — and preserve higher honors for later tricks.`;
      keyPoints.push('In 4th seat, win as cheaply as possible (lowest of touching equals).');
      break;

    case 'declarer_short_hand_ruff':
      headline = `Ruff losers in the short trump hand — lead ${cLabel}`;
      explanation = `Lead ${cLabel} toward ${partnerHandLabel}'s void before drawing trumps. Ruffing in the shorter trump hand creates extra tricks that drawing trumps first would wipe out.`;
      keyPoints.push('Ruff losers in the short trump hand before pulling all of its trumps.');
      break;

    case 'declarer_draw_trumps_unblock':
    case 'declarer_draw_trumps_master':
    case 'declarer_draw_trumps_lead':
      headline = `Draw trumps — lead ${cLabel}`;
      explanation = `Opponents still hold ${plan.opponentsTrumpsOut ?? tracker.unseenBySuit[card.suit].length} ${suitName}. Leading ${cLabel} pulls their trumps so they cannot ruff your side-suit winners.`;
      keyPoints.push(
        decision.ruleTag === 'declarer_draw_trumps_unblock'
          ? 'Play high honors from the shorter trump hand first so the suit never blocks.'
          : 'Draw opponents’ trumps when you have control and no urgent short-hand ruffs.',
      );
      break;

    case 'declarer_draw_trumps_finesse':
      headline = `Draw trumps via finesse — lead ${cLabel}`;
      explanation = `Lead ${cLabel} to finesse against the opponents' missing ${formatHonorCard(detail?.missingHonorRank ?? 13, card.suit)} while drawing trumps.`;
      keyPoints.push('Lead toward your trump tenace (or run a touching honor) rather than cashing blindly.');
      break;

    case 'declarer_ruff_in_partner_hand':
      headline = `Lead a loser to ruff — play ${cLabel}`;
      explanation = `${partnerHandLabel} is void in ${suitName} and holds trumps. Lead ${cLabel} to turn a side-suit loser into a ruffing trick.`;
      keyPoints.push(`Ruffing ${suitName} losers in ${partnerHandLabel} adds an extra trick.`);
      break;

    case 'declarer_unblock_shorter_hand':
      headline = `Unblock the shorter hand first — cash ${cLabel}`;
      explanation = `Play high honors from the shorter side first (${cLabel}) so you can cross smoothly to the longer hand and run the remaining ${suitName}.`;
      keyPoints.push('Classic rule: Play high cards from the short hand first to avoid blocking.');
      break;

    case 'declarer_unblock_partner_short':
      headline = `Lead low to unblock ${partnerHandLabel} — play ${cLabel}`;
      explanation = `Lead low (${cLabel}) toward ${partnerHandLabel}'s shorter high honors in ${suitName} to clear the blockage before running the long suit.`;
      keyPoints.push('Unblock high honors from the shorter side while you still have entries.');
      break;

    case 'declarer_cash_master':
      headline = `Cash your top winner — lead ${cLabel}`;
      explanation = `${cLabel} is a sure master in ${suitName} with no higher card remaining in opponents' hands. Cash it safely while keeping key entries intact.`;
      keyPoints.push(`No unseen card beats ${cLabel}.`);
      break;

    case 'declarer_cross_to_established':
      headline = `Cross to run established ${detail?.targetSuit ? SUIT_NAMES[detail.targetSuit] : suitName} — lead ${cLabel}`;
      explanation = `Lead ${cLabel} to get over to ${partnerHandLabel} and cash the already-established ${detail?.targetSuit ? SUIT_NAMES[detail.targetSuit] : suitName} winners.`;
      keyPoints.push('Cash established long-suit winners while you hold an entry to them.');
      break;

    case 'declarer_establish_long_suit':
      headline = `Work on your long suit — lead ${cLabel}`;
      explanation = `Develop ${suitName} now before burning your side entries. Forcing out opponents' high cards turns your remaining length into extra tricks.`;
      keyPoints.push(`Establish ${suitName} early while you still control outside entries.`);
      break;

    case 'declarer_run_honor_finesse':
      headline = `Run the honor finesse — lead ${cLabel}`;
      explanation = `Lead ${cLabel} toward ${partnerHandLabel}'s honors to finesse the unseen ${formatHonorCard(detail?.missingHonorRank ?? 13, card.suit)}. If 2nd seat ducks, let ${cLabel} ride; if they cover, capture it with the higher honor.`;
      keyPoints.push(`Leading ${cLabel} traps ${formatHonorCard(detail?.missingHonorRank ?? 13, card.suit)} whenever it sits in front of ${partnerHandLabel}.`);
      break;

    case 'declarer_lead_toward_tenace':
      headline = `Lead low toward your tenace — play ${cLabel}`;
      explanation = `Lead low (${cLabel}) from ${handLabel} toward ${partnerHandLabel}'s honor combination in ${suitName} to finesse against the unseen ${formatHonorCard(detail?.missingHonorRank ?? 13, card.suit)}.`;
      keyPoints.push('Always lead FROM weakness TOWARD tenaces (like A-Q, K-J, or K-x).');
      break;

    case 'declarer_cross_for_finesse':
      headline = `Cross to ${partnerHandLabel} to take a finesse — lead ${cLabel}`;
      explanation = `Don't cash the Ace blindly from your ${detail?.targetSuit ? SUIT_NAMES[detail.targetSuit] : ''} tenace. Lead ${cLabel} to cross to ${partnerHandLabel} first so you can lead back toward your tenace and finesse the missing King.`;
      keyPoints.push('Crossing to lead toward A-Q preserves a 50% finesse instead of surrendering the King.');
      break;

    case 'declarer_lead_fallback':
      headline = `Develop ${suitName} — lead ${cLabel}`;
      explanation = `Lead ${cLabel} to work on your best remaining suit (${suitName}) without surrendering a tenace or giving opponents a free ruff.`;
      keyPoints.push('Build tricks in your longest combined suit while protecting key entries.');
      break;

    case 'defender_lead_partner_suit_sequence':
    case 'defender_lead_partner_bid_suit':
      headline = `Lead Partner's suit — play ${cLabel}`;
      explanation = `Partner bid ${suitName} during the auction. Leading ${cLabel} attacks declarer in your side's strongest suit and helps establish Partner's winners.`;
      keyPoints.push('Leading Partner’s bid suit is one of the highest-percentage defensive leads.');
      break;

    case 'defender_lead_honor_sequence':
      headline = `Lead top of an honor sequence — play ${cLabel}`;
      explanation = `${cLabel} is the top of touching honors in ${suitName}. A sequence lead safely builds defensive tricks without giving away a free finesse.`;
      keyPoints.push('Standard American lead: top of touching honors (e.g., K from K-Q-J, Q from Q-J-10).');
      break;

    case 'defender_lead_interior_sequence':
      headline = `Lead top of interior sequence — play ${cLabel}`;
      explanation = `Leading ${cLabel} from an interior sequence (such as K-J-10 or Q-10-9) sets up defensive tricks while telling Partner you hold the higher broken honor.`;
      keyPoints.push('Standard American interior-sequence lead: top of the touching pair (J from K-J-10).');
      break;

    case 'defender_lead_fourth_best':
      headline = `Lead 4th-best from longest suit — play ${cLabel}`;
      explanation = `Leading ${cLabel} (4th from your longest and strongest ${suitName}) preserves your top honors while communicating length to Partner.`;
      keyPoints.push('Standard American 4th-best lead develops long-suit winners without sacrificing honors.');
      break;

    case 'defender_lead_singleton_ruff':
      headline = `Lead singleton for a ruff — play ${cLabel}`;
      explanation = `With trumps in your hand, leading singleton ${cLabel} aims to reach Partner and score a defensive ruff before declarer draws trumps.`;
      keyPoints.push('Leading a side-suit singleton with 1–3 trumps creates ruffing tricks.');
      break;

    case 'defender_lead_safe_trump':
      headline = `Lead a safe trump — play ${cLabel}`;
      explanation = `Side-suit leads look dangerous (or opponents have a ruffing auction). Leading ${cLabel} passively cuts down declarer's ruffing power without giving away honors.`;
      keyPoints.push('A passive trump lead avoids blowing tricks from tenaces or unsupported Aces.');
      break;

    case 'defender_lead_top_of_nothing':
    case 'defender_lead_doubleton':
      headline = `Lead top of a weak holding — play ${cLabel}`;
      explanation = `Leading ${cLabel} from a weak ${suitName} holding is passive and safe, avoiding dangerous leads from unsupported Aces or broken tenaces.`;
      keyPoints.push('Top of nothing / top of a doubleton warns Partner not to expect high honors in the suit.');
      break;

    case 'defender_lead_cash_master':
      headline = `Cash a defensive winner — lead ${cLabel}`;
      explanation = `${cLabel} is the highest remaining ${SUIT_SINGULAR[card.suit]} and Dummy cannot ruff it. Take your sure defensive trick now.`;
      keyPoints.push(`No remaining card can beat ${cLabel}.`);
      break;

    case 'defender_lead_continue_encouraged':
      headline = `Continue Partner's encouraged suit — lead ${cLabel}`;
      explanation = `Partner signaled encouragement in ${suitName}. Continue with ${cLabel} to keep attacking declarer's weak spot.`;
      keyPoints.push('Follow Partner’s encouraging attitude signal.');
      break;

    case 'defender_lead_partner_discard':
      headline = `Switch to Partner's signaled suit — lead ${cLabel}`;
      explanation = `Partner made an encouraging discard asking for ${suitName}. Switch to ${cLabel} to attack through declarer.`;
      keyPoints.push('High first discard asks Partner to switch to that suit.');
      break;

    case 'defender_lead_return_partner':
      headline = `Return Partner's lead — play ${cLabel}`;
      explanation = `Partner opened ${suitName}. Returning ${cLabel} helps establish Partner's suit and clear declarer's stopper.`;
      keyPoints.push('Returning Partner’s suit is usually best unless a better shift is obvious.');
      break;

    case 'defender_lead_through_dummy':
      headline = `Lead through Dummy's strength — play ${cLabel}`;
      explanation = `You sit immediately before Dummy. Leading ${cLabel} through Dummy's honors puts Partner's hand behind Dummy in 3rd seat.`;
      keyPoints.push('Classic defensive rule: Lead through strength (when sitting before Dummy).');
      break;

    case 'defender_lead_up_to_dummy':
      headline = `Lead up to Dummy's weakness — play ${cLabel}`;
      explanation = `Dummy sits behind you in 4th seat. Leading ${cLabel} toward Dummy's weak ${suitName} avoids giving away a free trick into Dummy's strong tenaces.`;
      keyPoints.push('Classic defensive rule: Lead up to weakness (when Dummy sits behind you).');
      break;

    case 'defender_lead_longest_suit':
      headline = `Lead from your longest suit — play ${cLabel}`;
      explanation = `Lead ${cLabel} from your longest safe suit (${suitName}) to stay active without giving away high honors.`;
      keyPoints.push('Prefer longer safe suits over unsupported Aces or tenaces.');
      break;

    case 'void_partner_winning_discard':
      headline = `Partner is winning — save trumps & discard ${cLabel}`;
      explanation = `Partner already holds the trick${detail?.partnerCard ? ` with ${formatCardLabel(detail.partnerCard)}` : ''}. Don't waste a trump — pitch a low loser (${cLabel}) while keeping honors guarded.`;
      keyPoints.push('Never ruff Partner’s winning trick; discard a worthless loser instead.');
      break;

    case 'void_partner_4th_master_discard':
      headline = `${partnerHandLabel} holds the master — discard ${cLabel}`;
      explanation = `${partnerHandLabel} sits in 4th seat with a sure master${detail?.partnerCard ? ` (${formatCardLabel(detail.partnerCard)})` : ''}. Save your trumps and pitch a loser (${cLabel}).`;
      keyPoints.push('Save trumps whenever the opposite hand already wins the trick cleanly.');
      break;

    case 'void_nt_discard':
    case 'void_cannot_ruff_discard':
      headline = `Void in suit — discard ${cLabel}`;
      explanation = `You cannot follow suit${plan.trumpSuit === null ? ' (and there are no trumps in No Trump)' : ' or beat the trick'}. Pitch ${cLabel} — a low loser that protects your winners and guarded honors.`;
      keyPoints.push('Discard worthless spot cards from weak suits; protect K-x, Q-x-x, and entries.');
      break;

    case 'void_defender_discard_signal':
      headline = `Void in suit — discard ${cLabel}`;
      explanation = `Pitch ${cLabel} while protecting your winners and guarded honors (and using Standard American discard signaling to guide Partner).`;
      keyPoints.push('Protect winners and guarded honors when discarding on defense.');
      break;

    case 'void_short_hand_ruff':
    case 'void_ruff_protect_contract':
    case 'void_ruff_cheaply':
      headline = `Ruff with ${cLabel}`;
      explanation = `You are void in ${detail?.targetSuit ? SUIT_NAMES[detail.targetSuit] : 'the led suit'}. Ruff cheaply with ${cLabel} (${trumpName ?? suitName}) to win the trick.`;
      keyPoints.push(
        decision.ruleTag === 'void_short_hand_ruff'
          ? 'Ruffing in the short trump hand generates an extra trick.'
          : 'Ruff with your lowest winning trump to preserve high trumps.',
      );
      break;

    case 'void_high_ruff_prevent_overruff':
      headline = `Ruff high with ${cLabel} to prevent an overruff`;
      explanation = `4th seat is also known void in ${detail?.targetSuit ? SUIT_NAMES[detail.targetSuit] : 'the led suit'}. Ruff high with ${cLabel} so 4th seat cannot cheaply overruff you.`;
      keyPoints.push('When an opponent behind you is void, ruff high enough to shut out an overruff.');
      break;

    case 'void_overruff':
      headline = `Overruff cheaply with ${cLabel}`;
      explanation = `The trick was trumped ahead of you. Overruff with ${cLabel} — your cheapest winning trump — to capture the trick.`;
      keyPoints.push('Overruff with the lowest trump that beats the current trump on the table.');
      break;

    case 'void_preserve_long_trumps_discard':
      headline = `Protect long-hand trumps — discard ${cLabel}`;
      explanation = `Rather than weakening your long trump holding on this trick, pitch a clean side-suit loser (${cLabel}) so you keep trump control.`;
      keyPoints.push('Avoid ruffing in the long trump hand when losing trump control is dangerous.');
      break;

    default:
      break;
  }

  // Augment with quantitative Endgame Minimax proof when search ran (Tricks 7–13)
  if (endgame && endgame.candidates.length > 0) {
    const top = endgame.candidates[0]!;
    const goalVerb = plan.role === 'defender' ? 'sets the contract' : 'makes the contract';
    const worldLabel = endgame.exactSingleWorld
      ? 'exact double-dummy analysis'
      : `${endgame.worldsSolved} fair-info consistent hands`;

    if (decision.ruleTag === 'endgame_minimax_override') {
      headline = `Endgame play: ${cLabel} (${top.expectedTotalTricks.toFixed(1)} expected tricks)`;
      explanation = `Across ${worldLabel}, playing ${cLabel} achieves the highest expected score (${top.expectedTotalTricks.toFixed(1)} total tricks; ${goalVerb} ${formatPercent(top.goalSuccessRate)} of the time), outperforming standard heuristics in this endgame.`;
      keyPoints.length = 0;
      keyPoints.push(
        `Verified via ${worldLabel} over the remaining ${endgame.remainingTricks} tricks.`,
      );
      const runnerUp = endgame.candidates[1];
      if (runnerUp) {
        const diff = top.expectedRemainingTricks - runnerUp.expectedRemainingTricks;
        if (diff >= 0.05) {
          keyPoints.push(
            `Gains +${diff.toFixed(2)} tricks over the next-best play (${formatCardLabel(runnerUp.card)}).`,
          );
        }
      }
    } else {
      keyPoints.push(
        `Confirmed by ${worldLabel}: ~${top.expectedTotalTricks.toFixed(1)} total tricks (${goalVerb} ${formatPercent(top.goalSuccessRate)}).`,
      );
    }
  }

  return { headline, explanation, keyPoints: keyPoints.slice(0, 3) };
}

// ============================================================================
// Instructive "Why Not...?" Alternative Selector
// ============================================================================

function findEquivalentCards(
  card: Card,
  legalCards: readonly Card[],
  view: SanitizedGameView,
  tracker: CardTracker,
): Card[] {
  const activeBySuit: Record<Suit, Rank[]> = {
    S: [...tracker.unplayedBySuit.S],
    H: [...tracker.unplayedBySuit.H],
    D: [...tracker.unplayedBySuit.D],
    C: [...tracker.unplayedBySuit.C],
  };
  for (const play of view.currentTrick) {
    activeBySuit[play.card.suit].push(play.card.rank);
  }
  return legalCards
    .filter((lc) => {
      if (cardEquals(lc, card)) return true;
      if (lc.suit !== card.suit) return false;
      const lo = Math.min(lc.rank, card.rank);
      const hi = Math.max(lc.rank, card.rank);
      return !activeBySuit[card.suit].some(
        (r) =>
          r > lo &&
          r < hi &&
          !legalCards.some((x) => x.suit === card.suit && x.rank === r),
      );
    })
    .sort((a, b) => b.rank - a.rank);
}

function selectInstructiveAlternatives(
  view: SanitizedGameView,
  recommended: Card,
  decision: HeuristicCardDecision,
  tracker: CardTracker,
  endgame: EndgameAnalysisResult | null,
): Card[] {
  const legal = view.legalCards;
  if (legal.length <= 1) return [];

  const chosen: Card[] = [];
  const addIfNew = (card: Card | undefined | null) => {
    if (!card) return;
    if (cardEquals(card, recommended)) return;
    if (!legal.some((lc) => cardEquals(lc, card))) return;
    if (chosen.some((c) => cardEquals(c, card))) return;
    if (chosen.length < 3) {
      chosen.push({ suit: card.suit, rank: card.rank });
    }
  };

  // 1. If endgame search ran, prioritize top distinct search runner-ups first!
  if (endgame) {
    for (const cand of endgame.candidates.slice(1, 4)) {
      addIfNew(cand.card);
    }
    // Also add heuristic pick if search overrode it
    addIfNew(decision.card);
  }

  const sameSuit = legal
    .filter((c) => c.suit === recommended.suit)
    .sort((a, b) => b.rank - a.rank);
  const followingSuit =
    view.currentTrick.length > 0 &&
    legal.every((c) => c.suit === view.currentTrick[0]!.card.suit);

  // 2. Touching honor top card (e.g. "Why not K♠?" when recommending Q♠ from KQ5)
  if (decision.detail?.touchingTopCard) {
    addIfNew(decision.detail.touchingTopCard);
  }

  if (followingSuit) {
    // Include highest honor (e.g. tests "2nd hand high" or rising with Ace instead of finessing Q)
    addIfNew(sameSuit[0]);
    // Include lowest card (e.g. tests ducking in 3rd seat or not covering)
    addIfNew(sameSuit[sameSuit.length - 1]);
    // Include second-highest honor (e.g. K/Q/J alternative)
    if (sameSuit.length >= 3) {
      addIfNew(sameSuit[1]);
    }
  } else if (view.currentTrick.length === 0) {
    // Leading: pick representative cards from other suits (e.g., tempting Ace or longest other suit)
    const grouped = groupBySuit(legal);
    const otherSuits = SUITS.filter(
      (s) => s !== recommended.suit && grouped[s].length > 0,
    ).sort((a, b) => {
      const aAce = grouped[a][0]!.rank === 14 ? 1 : 0;
      const bAce = grouped[b][0]!.rank === 14 ? 1 : 0;
      if (bAce !== aAce) return bAce - aAce;
      return grouped[b].length - grouped[a].length;
    });
    // Also include top card of recommended suit if we recommended low (e.g. cashing A from AQ vs leading low)
    if (sameSuit.length >= 2 && sameSuit[0]!.rank >= 12) {
      addIfNew(sameSuit[0]);
    }
    for (const s of otherSuits) {
      addIfNew(grouped[s][0]);
      if (chosen.length >= 3) break;
    }
    if (sameSuit.length >= 2) {
      addIfNew(sameSuit[sameSuit.length - 1]);
    }
  } else {
    // Void play: contrast ruffing vs discarding (or discarding an honor vs spot)
    const trumpSuit =
      view.contract && view.contract.strain !== 'NT'
        ? view.contract.strain
        : null;
    if (trumpSuit) {
      const trumps = legal
        .filter((c) => c.suit === trumpSuit)
        .sort((a, b) => a.rank - b.rank);
      const nonTrumps = legal
        .filter((c) => c.suit !== trumpSuit)
        .sort((a, b) => a.rank - b.rank);
      if (recommended.suit === trumpSuit) {
        addIfNew(nonTrumps[0]);
        addIfNew(trumps[trumps.length - 1]);
      } else {
        addIfNew(trumps[0]);
        const honorDiscard = nonTrumps.find((c) => c.rank >= 12);
        addIfNew(honorDiscard);
      }
    }
    const grouped = groupBySuit(legal);
    for (const s of SUITS) {
      if (grouped[s].length > 0) {
        addIfNew(lowestByRank(grouped[s]));
      }
    }
  }

  // Fallback fill with non-equivalent legal cards if still < 2
  const recEq = findEquivalentCards(recommended, legal, view, tracker);
  for (const lc of legal) {
    if (chosen.length >= 3) break;
    if (recEq.some((e) => cardEquals(e, lc))) continue;
    addIfNew(lc);
  }

  return chosen;
}

function collectAllowedCardStrings(
  view: SanitizedGameView,
  plan: PlayPlanSummary,
  decision: HeuristicCardDecision | null,
  endgame: EndgameAnalysisResult | null,
): string[] {
  const allowed = new Set<string>();
  const addCard = (c: Card) => {
    allowed.add(formatCardLabel(c));
    allowed.add(formatCardAscii(c));
  };

  for (const c of view.yourHand) addCard(c);
  if (view.dummyRevealed && view.dummyHand) {
    for (const c of view.dummyHand) addCard(c);
  }
  for (const c of view.legalCards) addCard(c);
  for (const p of view.currentTrick) addCard(p.card);
  for (const t of view.completedTricks ?? []) {
    for (const p of t.plays) addCard(p.card);
  }
  if (view.lastTrick) {
    for (const p of view.lastTrick.plays) addCard(p.card);
  }
  if (decision?.detail?.missingHonorRank && decision.detail.targetSuit) {
    const c: Card = {
      suit: decision.detail.targetSuit,
      rank: decision.detail.missingHonorRank as Rank,
    };
    addCard(c);
  }
  for (const f of plan.finesseOpportunities) {
    addCard({ suit: f.suit, rank: f.targetHonor });
  }
  if (endgame) {
    for (const cand of endgame.candidates) {
      addCard(cand.card);
      for (const eq of cand.equivalentCards) addCard(eq);
    }
  }

  return Array.from(allowed);
}

// ============================================================================
// Main Analyzer Entry Point
// ============================================================================

/**
 * Deterministic, fair-information Card Play Analyzer.
 * Operates strictly on `SanitizedGameView` — never inspects hidden hands.
 */
export function analyzePlay(
  view: SanitizedGameView,
  options?: AnalyzePlayOptions,
): PlayAnalysis {
  const tracker = buildCardTracker(view);
  const planSummary = buildPlayPlanSummary(view, tracker);
  const forbiddenConcepts = getForbiddenConceptsForPlay(
    view,
    planSummary.trumpSuit,
  );

  if (!view.canAct || view.legalCards.length === 0) {
    const waitingText =
      planSummary.waitingTip ??
      `Waiting for ${SEAT_NAMES[view.currentTurn]} to play.`;
    return {
      phase: 'playing',
      level: view.level,
      canAct: false,
      role: planSummary.role,
      activeSeat: planSummary.activeSeat,
      trickNumber: planSummary.trickNumber,
      trickPosition: planSummary.trickPosition,
      planSummary,
      recommendedCard: null,
      equivalentCards: [],
      ruleTag: null,
      principleLabel: 'Waiting',
      confidence: 'waiting',
      endgameSummary: null,
      headline: `Waiting for ${SEAT_NAMES[view.currentTurn]}`,
      explanation: waitingText,
      keyPoints: [
        planSummary.contractText
          ? `Contract: ${planSummary.contractText} — need ${planSummary.tricksNeeded} more ${planSummary.tricksNeeded === 1 ? 'trick' : 'tricks'}.`
          : `Trick ${planSummary.trickNumber} of 13.`,
      ],
      alternativeCards: [],
      forbiddenConcepts,
      allowedCardsInFacts: collectAllowedCardStrings(
        view,
        planSummary,
        null,
        null,
      ),
    };
  }

  const heuristicDecision = chooseHeuristicCardWithReason(view, tracker);

  // Run candidate-level fair-information endgame search on Tricks 7–13 when requested
  const includeSearch = options?.includeEndgameSearch ?? true;
  const endgameResult =
    includeSearch &&
    view.legalCards.length > 1 &&
    planSummary.remainingTricks <=
      (options?.endgameOptions?.maxTricks ?? ENDGAME_COACH_MAX_TRICKS)
      ? evaluateEndgameCandidates(
          view,
          tracker,
          heuristicDecision.card,
          options?.endgameOptions,
        )
      : null;

  let finalCard = heuristicDecision.card;
  let finalDecision: HeuristicCardDecision = heuristicDecision;
  let confidence: PlayConfidence =
    view.legalCards.length === 1 ? 'forced' : 'tactical_rule';
  let endgameSummary: PlayEndgameSummary | null = null;

  if (endgameResult && endgameResult.candidates.length > 0) {
    const top = endgameResult.candidates[0]!;
    const heuristicMatchesTop = top.equivalentCards.some((c) =>
      cardEquals(c, heuristicDecision.card),
    );
    confidence = endgameResult.exactSingleWorld
      ? 'exact_search'
      : 'monte_carlo_search';

    if (!heuristicMatchesTop) {
      finalCard = top.card;
      finalDecision = {
        card: top.card,
        ruleTag: 'endgame_minimax_override',
        detail: { targetSuit: top.card.suit },
      };
    }

    endgameSummary = {
      worldsSolved: endgameResult.worldsSolved,
      remainingTricks: endgameResult.remainingTricks,
      exactSingleWorld: endgameResult.exactSingleWorld,
      expectedTotalTricks: top.expectedTotalTricks,
      goalSuccessRate: top.goalSuccessRate,
      heuristicOverridden: !heuristicMatchesTop,
      candidates: endgameResult.candidates.slice(0, 6).map((c) => ({
        card: c.card,
        equivalentCards: c.equivalentCards,
        expectedTotalTricks: c.expectedTotalTricks,
        expectedRemainingTricks: c.expectedRemainingTricks,
        expectedScore: c.expectedScore,
        goalSuccessRate: c.goalSuccessRate,
      })),
    };
  }

  const equivalentCards = findEquivalentCards(
    finalCard,
    view.legalCards,
    view,
    tracker,
  );

  const { headline, explanation, keyPoints } = buildDeterministicExplanation(
    view,
    finalDecision,
    planSummary,
    tracker,
    endgameResult,
  );

  const alternativeCards = selectInstructiveAlternatives(
    view,
    finalCard,
    heuristicDecision,
    tracker,
    endgameResult,
  );

  return {
    phase: 'playing',
    level: view.level,
    canAct: true,
    role: planSummary.role,
    activeSeat: planSummary.activeSeat,
    trickNumber: planSummary.trickNumber,
    trickPosition: planSummary.trickPosition,
    planSummary,
    recommendedCard: finalCard,
    equivalentCards,
    ruleTag: finalDecision.ruleTag,
    principleLabel: getPrincipleLabelForTag(finalDecision.ruleTag),
    confidence,
    endgameSummary,
    headline,
    explanation,
    keyPoints,
    alternativeCards,
    forbiddenConcepts,
    allowedCardsInFacts: collectAllowedCardStrings(
      view,
      planSummary,
      finalDecision,
      endgameResult,
    ),
  };
}

// ============================================================================
// Interactive "Why Not [Card]?" Comparison Engine
// ============================================================================

export function comparePlay(
  view: SanitizedGameView,
  candidateCard: Card,
  existingAnalysis?: PlayAnalysis,
): PlayComparison {
  const analysis = existingAnalysis ?? analyzePlay(view);
  const candLabel = formatCardLabel(candidateCard);

  if (!analysis.recommendedCard || !analysis.canAct) {
    return {
      candidateCard,
      recommendedCard: candidateCard,
      verdict: 'illegal',
      headline: `Not your turn to play ${candLabel}`,
      explanation: 'Wait until it is your (or Dummy’s) turn to act.',
    };
  }

  const rec = analysis.recommendedCard;
  const recLabel = formatCardLabel(rec);

  if (!view.legalCards.some((c) => cardEquals(c, candidateCard))) {
    const leadSuit = view.currentTrick[0]?.card.suit;
    return {
      candidateCard,
      recommendedCard: rec,
      verdict: 'illegal',
      headline: `${candLabel} is not legal here`,
      explanation: leadSuit
        ? `You must follow ${SUIT_NAMES[leadSuit]} if you hold any ${SUIT_NAMES[leadSuit]}. Play ${recLabel} instead.`
        : `${candLabel} is not a legal play from the active hand. Play ${recLabel} instead.`,
    };
  }

  if (cardEquals(candidateCard, rec)) {
    return {
      candidateCard,
      recommendedCard: rec,
      verdict: 'optimal',
      headline: `${candLabel} is the recommended play!`,
      explanation: analysis.explanation,
      trickDelta: 0,
      goalSuccessDelta: 0,
    };
  }

  // Equivalent touching cards (e.g., K vs Q from K-Q-5)
  if (analysis.equivalentCards.some((c) => cardEquals(c, candidateCard))) {
    const cardingNote =
      analysis.ruleTag === 'third_hand_high_lowest_of_equals' &&
      candidateCard.rank > rec.rank
        ? `${candLabel} and ${recLabel} have identical trick strength, but ${recLabel} is standard (lowest of touching equals in 3rd seat) so Partner immediately knows you also hold ${candLabel}.`
        : `${candLabel} and ${recLabel} are touching equals with the same trick strength; ${recLabel} is preferred by standard carding.`;
    return {
      candidateCard,
      recommendedCard: rec,
      verdict: 'equivalent',
      headline: `${candLabel} is rank-equivalent to ${recLabel}`,
      explanation: cardingNote,
      trickDelta: 0,
      goalSuccessDelta: 0,
    };
  }

  // Quantitative Endgame Search comparison when available!
  if (analysis.endgameSummary && analysis.endgameSummary.candidates.length > 0) {
    const top = analysis.endgameSummary.candidates[0]!;
    const match = analysis.endgameSummary.candidates.find((c) =>
      c.equivalentCards.some((eq) => cardEquals(eq, candidateCard)),
    );
    if (match) {
      const trickDelta =
        match.expectedRemainingTricks - top.expectedRemainingTricks;
      const goalDelta = match.goalSuccessRate - top.goalSuccessRate;
      const goalWord =
        analysis.role === 'defender' ? 'setting' : 'making';

      let verdict: PlayComparisonVerdict;
      if (trickDelta >= -0.05 && goalDelta >= -0.03) {
        verdict = 'reasonable';
      } else if (trickDelta >= -0.35 && goalDelta >= -0.15) {
        verdict = 'suboptimal';
      } else if (trickDelta >= -0.85 && goalDelta >= -0.35) {
        verdict = 'mistake';
      } else {
        verdict = 'blunder';
      }

      const deltaText =
        trickDelta < -0.04
          ? `costs about ${Math.abs(trickDelta).toFixed(2)} tricks`
          : 'gives a slightly lower expected score';
      const rateText =
        goalDelta < -0.04
          ? ` and drops your chance of ${goalWord} from ${formatPercent(top.goalSuccessRate)} to ${formatPercent(match.goalSuccessRate)}`
          : '';

      return {
        candidateCard,
        recommendedCard: rec,
        verdict,
        headline:
          verdict === 'reasonable'
            ? `${candLabel} is close to ${recLabel}`
            : `${candLabel} ${deltaText} vs ${recLabel}`,
        explanation:
          verdict === 'reasonable'
            ? `Across ${analysis.endgameSummary.worldsSolved} consistent hands, ${candLabel} averages ${match.expectedTotalTricks.toFixed(1)} total tricks (nearly tied with ${recLabel} at ${top.expectedTotalTricks.toFixed(1)}).`
            : `Across ${analysis.endgameSummary.worldsSolved} consistent hands, ${candLabel} ${deltaText}${rateText}. ${analysis.explanation}`,
        trickDelta,
        goalSuccessDelta: goalDelta,
      };
    }
  }

  // Tactical rule-based diagnosis for Tricks 1–6 (and non-endgame spots)
  const tag = analysis.ruleTag;
  const strain = analysis.planSummary.strain;
  const trumpSuit = analysis.planSummary.trumpSuit;
  const leadPlay = view.currentTrick[0];
  const currentWinnerSeat =
    view.currentTrick.length > 0
      ? determineTrickWinner(view.currentTrick, strain)
      : null;
  const currentWinnerPlay = currentWinnerSeat
    ? view.currentTrick.find((p) => p.seat === currentWinnerSeat) ?? null
    : null;
  const partnerWinning =
    currentWinnerSeat !== null &&
    partnershipOf(currentWinnerSeat) === partnershipOf(view.currentTurn);

  // 2nd seat violations
  if (tag === 'second_hand_cannot_beat' && leadPlay) {
    if (candidateCard.rank > rec.rank) {
      const ledLabel = formatCardLabel(leadPlay.card);
      return {
        candidateCard,
        recommendedCard: rec,
        verdict: candidateCard.rank >= 11 ? 'mistake' : 'suboptimal',
        headline: `Don't throw ${candLabel} under ${ledLabel}`,
        explanation: `${ledLabel} already beats all of your ${SUIT_NAMES[candidateCard.suit]}. Playing ${candLabel} wastes a higher card on a trick you cannot win — follow low with ${recLabel} instead.`,
      };
    }
  }

  if (tag === 'second_hand_low' || tag === 'second_hand_low_count') {
    if (candidateCard.rank >= 11 && candidateCard.rank > rec.rank) {
      return {
        candidateCard,
        recommendedCard: rec,
        verdict: 'mistake',
        headline: `${candLabel} breaks Second Hand Low`,
        explanation: `Playing ${candLabel} in 2nd seat gives 3rd seat an easy target to capture your honor or lets the opponents promote lower cards. Follow low with ${recLabel} instead.`,
      };
    }
  }

  if (tag === 'second_hand_nt_holdup' || tag === 'fourth_hand_nt_holdup') {
    if (candidateCard.rank === 14) {
      return {
        candidateCard,
        recommendedCard: rec,
        verdict: 'mistake',
        headline: `Taking ${candLabel} too early breaks the hold-up`,
        explanation: `Winning ${candLabel} immediately leaves the defenders' communication intact. Duck with ${recLabel} to cut off the long suit.`,
      };
    }
  }

  if (tag === 'second_hand_duck_touching_honors' && candidateCard.rank > rec.rank) {
    return {
      candidateCard,
      recommendedCard: rec,
      verdict: 'mistake',
      headline: `${candLabel} covers the first touching honor too early`,
      explanation: `Dummy still holds a touching honor right below the led card. Covering now with ${candLabel} lets Dummy win the rest cheaply — duck with ${recLabel} and cover the last touching honor instead.`,
    };
  }

  if (tag === 'second_hand_cover_honor' && candidateCard.rank < rec.rank) {
    return {
      candidateCard,
      recommendedCard: rec,
      verdict: 'suboptimal',
      headline: `Ducking ${candLabel} misses a chance to cover`,
      explanation: `Covering the led honor with ${recLabel} forces out a higher honor and helps promote your partnership's remaining cards.`,
    };
  }

  if (tag === 'second_hand_finesse_aq' && candidateCard.rank !== rec.rank) {
    return {
      candidateCard,
      recommendedCard: rec,
      verdict: 'mistake',
      headline: `${candLabel} passes up a free 2nd-seat finesse`,
      explanation:
        candidateCard.rank === 14
          ? `Rising with ${candLabel} lets the opponents' missing King score later. Playing ${recLabel} wins whenever the leader underled the King and still preserves your Ace.`
          : `Playing low (${candLabel}) lets 3rd seat win cheaply with a Jack or Ten. Playing ${recLabel} tests the King right away at zero extra risk.`,
    };
  }

  // 3rd seat finesses & 3rd hand high
  if (
    tag === 'third_hand_finesse_aq' ||
    tag === 'third_hand_finesse_deep' ||
    tag === 'third_hand_finesse_kj' ||
    tag === 'third_hand_finesse_king' ||
    tag === 'third_hand_finesse_against_dummy'
  ) {
    if (candidateCard.rank > rec.rank) {
      return {
        candidateCard,
        recommendedCard: rec,
        verdict: 'mistake',
        headline: `${candLabel} gives up the finesse`,
        explanation: `Rising with ${candLabel} misses the finesse and promotes an opponent's honor. Play ${recLabel} instead to capture the missing honor when it sits favorably.`,
      };
    }
    return {
      candidateCard,
      recommendedCard: rec,
      verdict: 'mistake',
      headline: `${candLabel} ducks too low — play ${recLabel}`,
      explanation: `Ducking with ${candLabel} hands 4th seat a cheap trick instead of taking the ${analysis.principleLabel.toLowerCase()} with ${recLabel}.`,
    };
  }

  if (tag === 'third_hand_high' || tag === 'third_hand_high_lowest_of_equals') {
    if (candidateCard.rank < rec.rank) {
      return {
        candidateCard,
        recommendedCard: rec,
        verdict: 'mistake',
        headline: `${candLabel} violates Third Hand High`,
        explanation: `Playing ${candLabel} in 3rd seat lets 4th seat win the trick cheaply. Play ${recLabel} to win or force out a higher honor.`,
      };
    }
  }

  if (
    (tag === 'third_hand_duck_partner_master' ||
      tag === 'third_hand_let_finesse_ride' ||
      tag === 'fourth_hand_duck_partner_winning') &&
    partnerWinning &&
    currentWinnerPlay &&
    candidateCard.suit === currentWinnerPlay.card.suit &&
    candidateCard.rank > currentWinnerPlay.card.rank
  ) {
    return {
      candidateCard,
      recommendedCard: rec,
      verdict: 'mistake',
      headline: `${candLabel} overtakes Partner's winning card`,
      explanation: `Partner already holds the trick with ${formatCardLabel(currentWinnerPlay.card)}. Playing ${candLabel} wastes two high cards on the same trick — follow low with ${recLabel}.`,
    };
  }

  if (tag === 'third_hand_avoid_sacrifice_into_void' && candidateCard.rank >= 13) {
    return {
      candidateCard,
      recommendedCard: rec,
      verdict: 'blunder',
      headline: `${candLabel} walks straight into 4th seat's known Ace`,
      explanation: `2nd seat showed void in ${SUIT_NAMES[candidateCard.suit]}, which proves 4th seat holds the Ace. Duck with ${recLabel} instead of giving away ${candLabel}.`,
    };
  }

  // 4th seat
  if (tag === 'fourth_hand_win_cheaply' && leadPlay && currentWinnerPlay) {
    const winStr = cardStrength(
      currentWinnerPlay.card,
      leadPlay.card.suit,
      trumpSuit,
    );
    const candStr = cardStrength(candidateCard, leadPlay.card.suit, trumpSuit);
    if (candStr <= winStr) {
      return {
        candidateCard,
        recommendedCard: rec,
        verdict: 'blunder',
        headline: `${candLabel} gives away a trick you can win`,
        explanation: `You play last to the trick and ${recLabel} wins it cleanly. Playing ${candLabel} unnecessarily concedes the trick.`,
      };
    }
    if (candidateCard.rank > rec.rank) {
      return {
        candidateCard,
        recommendedCard: rec,
        verdict: 'suboptimal',
        headline: `${candLabel} overpays when ${recLabel} wins cheaply`,
        explanation: `Since you play last in 4th seat, ${recLabel} already wins the trick. Save ${candLabel} for a later trick.`,
      };
    }
  }

  // Declarer leads: cashing Ace from A-Q tenace
  if (
    (tag === 'declarer_cross_for_finesse' ||
      tag === 'declarer_lead_toward_tenace') &&
    candidateCard.rank === 14
  ) {
    const sameSuitCards = view.legalCards.filter(
      (c) => c.suit === candidateCard.suit,
    );
    if (sameSuitCards.some((c) => c.rank === 12)) {
      return {
        candidateCard,
        recommendedCard: rec,
        verdict: 'mistake',
        headline: `Cashing ${candLabel} surrenders your A-Q finesse`,
        explanation: `Leading ${candLabel} from A-Q sets up the opponents' King. Prefer ${recLabel} so you can lead toward your tenace and finesse.`,
      };
    }
  }

  // Defender leads: unsupported Ace against a suit contract
  if (
    view.currentTrick.length === 0 &&
    analysis.role === 'defender' &&
    trumpSuit !== null &&
    candidateCard.rank === 14 &&
    candidateCard.suit !== trumpSuit
  ) {
    const suitCards = view.legalCards.filter(
      (c) => c.suit === candidateCard.suit,
    );
    const hasKing = suitCards.some((c) => c.rank === 13);
    if (!hasKing && suitCards.length >= 2) {
      return {
        candidateCard,
        recommendedCard: rec,
        verdict: 'mistake',
        headline: `Avoid leading an unsupported Ace (${candLabel})`,
        explanation: `Leading an Ace without the King against a suit contract often establishes declarer's King and Queen. Prefer ${recLabel} (${analysis.principleLabel}).`,
      };
    }
  }

  // Void play comparisons
  if (
    trumpSuit !== null &&
    view.currentTrick.length > 0 &&
    !view.legalCards.every((c) => c.suit === view.currentTrick[0]!.card.suit)
  ) {
    if (
      (tag === 'void_partner_winning_discard' ||
        tag === 'void_partner_4th_master_discard') &&
      candidateCard.suit === trumpSuit
    ) {
      return {
        candidateCard,
        recommendedCard: rec,
        verdict: 'mistake',
        headline: `Don't waste a trump (${candLabel}) on your side's trick`,
        explanation: `Your partnership already wins this trick without ruffing. Save ${candLabel} and discard ${recLabel} instead.`,
      };
    }
    if (
      (tag === 'void_short_hand_ruff' ||
        tag === 'void_ruff_protect_contract' ||
        tag === 'void_ruff_cheaply' ||
        tag === 'void_overruff') &&
      candidateCard.suit !== trumpSuit
    ) {
      return {
        candidateCard,
        recommendedCard: rec,
        verdict: 'mistake',
        headline: `Discarding ${candLabel} passes up a winning ruff`,
        explanation: `Ruffing with ${recLabel} wins the trick immediately instead of conceding it with a discard.`,
      };
    }
    const tracker = buildCardTracker(view);
    if (
      candidateCard.suit !== trumpSuit &&
      isMasterAgainstUnseen(candidateCard, tracker)
    ) {
      return {
        candidateCard,
        recommendedCard: rec,
        verdict: 'blunder',
        headline: `Don't discard a winning master (${candLabel})`,
        explanation: `${candLabel} is currently a top master card in ${SUIT_NAMES[candidateCard.suit]}. Pitch a low loser like ${recLabel} instead.`,
      };
    }
  }

  // Generic constructive comparison
  const isReasonable =
    view.currentTrick.length === 0 &&
    candidateCard.suit === rec.suit &&
    Math.abs(candidateCard.rank - rec.rank) <= 2;

  return {
    candidateCard,
    recommendedCard: rec,
    verdict: isReasonable ? 'reasonable' : 'suboptimal',
    headline: isReasonable
      ? `${candLabel} is reasonable, though ${recLabel} is cleaner`
      : `${recLabel} is stronger than ${candLabel} here`,
    explanation: `${analysis.explanation} Playing ${candLabel} misses the cleaner ${analysis.principleLabel.toLowerCase()} play.`,
  };
}
