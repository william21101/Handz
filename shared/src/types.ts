export const SUITS = ['S', 'H', 'D', 'C'] as const;
export type Suit = (typeof SUITS)[number];

export const STRAINS = ['S', 'H', 'D', 'C', 'NT'] as const;
export type Strain = (typeof STRAINS)[number];

/** Strains ordered from lowest to highest for Level 5–10 bidding */
export const BID_STRAIN_ORDER = ['C', 'D', 'H', 'S', 'NT'] as const;
export type BidStrain = (typeof BID_STRAIN_ORDER)[number];

export const RANKS = [2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14] as const;
export type Rank = (typeof RANKS)[number];

export const RANK_LABELS: Record<Rank, string> = {
  2: '2',
  3: '3',
  4: '4',
  5: '5',
  6: '6',
  7: '7',
  8: '8',
  9: '9',
  10: '10',
  11: 'J',
  12: 'Q',
  13: 'K',
  14: 'A',
};

export const SEATS = ['N', 'E', 'S', 'W'] as const;
export type Seat = (typeof SEATS)[number];

export type Partnership = 'NS' | 'EW';

export const HANDZ_LEVELS = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10] as const;
export type HandzLevel = (typeof HANDZ_LEVELS)[number];

export type FactSheetMode =
  | 'suits_only'
  | 'full_open'
  | 'hide_after_trick_1'
  | 'reveal_action'
  | 'none';

export type AuctionKind = 'none' | 'level_only' | 'level_strain';

export type DeclarerRule = 'final_bidder' | 'first_strain_bidder';

export type ScoringTier =
  | 'level1_flat'
  | 'level2_game'
  | 'level3_strains_slams'
  | 'full_bridge';

export interface LevelConfig {
  level: HandzLevel;
  title: string;
  tagline: string;
  factSheetMode: FactSheetMode;
  liveSuitCounts: boolean;
  prominentSuitCounts: boolean;
  auctionKind: AuctionKind;
  allowDoubleRedouble: boolean;
  hasVulnerability: boolean;
  declarerRule: DeclarerRule;
  scoringTier: ScoringTier;
  showBiddingGuide: boolean;
}

export const VULNERABILITIES = ['none', 'NS', 'EW', 'both'] as const;
export type Vulnerability = (typeof VULNERABILITIES)[number];

export const DOUBLED_STATES = ['none', 'X', 'XX'] as const;
export type DoubledState = (typeof DOUBLED_STATES)[number];

export interface Card {
  suit: Suit;
  rank: Rank;
}

export const BID_LEVELS = [1, 2, 3, 4, 5, 6, 7] as const;
export type BidLevel = (typeof BID_LEVELS)[number];

export const LEVEL_ONLY_BIDS = ['1', '2', '3', '4', '5', '6', '7'] as const;
export type LevelOnlyBid = (typeof LEVEL_ONLY_BIDS)[number];

export const STRAIN_BIDS = [
  '1C', '1D', '1H', '1S', '1NT',
  '2C', '2D', '2H', '2S', '2NT',
  '3C', '3D', '3H', '3S', '3NT',
  '4C', '4D', '4H', '4S', '4NT',
  '5C', '5D', '5H', '5S', '5NT',
  '6C', '6D', '6H', '6S', '6NT',
  '7C', '7D', '7H', '7S', '7NT',
] as const;
export type StrainBid = (typeof STRAIN_BIDS)[number];

export const SPECIAL_CALLS = ['P', 'R', 'X', 'XX'] as const;
export type SpecialCall = (typeof SPECIAL_CALLS)[number];

export const ALL_BID_CALLS = [
  ...SPECIAL_CALLS,
  ...LEVEL_ONLY_BIDS,
  ...STRAIN_BIDS,
] as const;

export type BidCall = (typeof ALL_BID_CALLS)[number];
export type BidValue = BidCall;

export interface BidEntry {
  seat: Seat;
  bid: BidCall;
}

export interface HighestBid {
  seat: Seat;
  level: BidLevel;
  strain?: Strain;
  doubled: DoubledState;
  doubledBy?: Seat;
}

export interface Contract {
  level: BidLevel;
  strain: Strain;
  declarer: Seat;
  doubled?: DoubledState;
  vulnerable?: boolean;
}

export interface FactSheetEntry {
  suits: Record<Suit, number> | null;
  remainingSuits?: Record<Suit, number> | null;
  hcp: number | null;
  visible: boolean;
  revealedByAction: boolean;
}

export interface TrickPlay {
  seat: Seat;
  card: Card;
}

export interface CompletedTrick {
  index: number;
  leader: Seat;
  plays: TrickPlay[];
  winner: Seat;
}

export type GameMode = 'quick' | 'bidding';
export type RoomVisibility = 'public' | 'private';
export type RoomStatus = 'waiting' | 'playing';
export type Phase = 'bidding' | 'choose_strain' | 'playing' | 'scored';

export interface ScoreBreakdownItem {
  label: string;
  points: number;
}

export interface HandScore {
  contract: Contract;
  declarerSide: Partnership;
  targetTricks: number;
  tricksWon: number;
  made: boolean;
  overtricks: number;
  undertricks: number;
  declarerPoints: number;
  nsDelta: number;
  ewDelta: number;
  breakdown: ScoreBreakdownItem[];
}

/**
 * Full authoritative server/engine state for a single deal.
 * Never send raw GameState directly to multiplayer clients; always use
 * sanitizeViewForSeat() to produce a fair-information SanitizedGameView.
 */
export interface GameState {
  mode: GameMode;
  level: HandzLevel;
  vulnerability: Vulnerability;
  phase: Phase;
  dealNumber: number;
  seed: number;
  dealer: Seat;
  hands: Record<Seat, Card[]>;
  initialHands: Record<Seat, Card[]>;
  auction: BidEntry[];
  highestBid: HighestBid | null;
  revealedSeats: Seat[];
  contract: Contract | null;
  currentTurn: Seat;
  currentTrick: TrickPlay[];
  completedTricks: CompletedTrick[];
  dummyRevealed: boolean;
  nsTricks: number;
  ewTricks: number;
  score: HandScore | null;
}

/**
 * Fair-information view of a deal tailored to a specific viewer seat (or null for spectator).
 * Hidden hands, hidden/flipped fact sheets, and the deal seed are omitted until scored so clients cannot peek.
 */
export interface SanitizedGameView {
  viewerSeat: Seat | null;
  yourHand: Card[];
  dummySeat: Seat | null;
  dummyHand: Card[] | null;
  /** Full 13-card initial hands for all 4 seats; populated only when phase === 'scored'. */
  allHands: Record<Seat, Card[]> | null;
  cardCounts: Record<Seat, number>;
  /** Fair-information Fact Sheets per seat (null in Level 10 or Quick Play without sheets). */
  factSheets: Record<Seat, FactSheetEntry> | null;
  /** True in Level 8 once Trick 1 completes and fact sheets have been flipped hidden. */
  factSheetsFlipped: boolean;
  legalCards: Card[];
  legalBids: BidCall[];
  canAct: boolean;
  /** True when viewer is declarer between tricks and is provably guaranteed to win all remaining tricks. */
  canClaimRemaining?: boolean;
  activeControlSeat: Seat | null;
  contract: Contract | null;
  auction: BidEntry[];
  highestBid: HighestBid | null;
  currentTurn: Seat;
  currentTrick: TrickPlay[];
  lastTrick: CompletedTrick | null;
  /** Completed tricks played so far (fair public history for card counting & post-hand inspection). */
  completedTricks?: CompletedTrick[] | null;
  completedTricksCount: number;
  dummyRevealed: boolean;
  nsTricks: number;
  ewTricks: number;
  score: HandScore | null;
  mode: GameMode;
  level: HandzLevel;
  vulnerability: Vulnerability;
  phase: Phase;
  dealer: Seat;
  dealNumber: number;
  /** Deal PRNG seed; `null` until `phase === 'scored'` so clients cannot reconstruct hidden hands. */
  seed: number | null;
}

export type SeatType = 'open' | 'human' | 'bot';

export interface SeatInfo {
  seat: Seat;
  type: SeatType;
  playerId: string | null;
  nickname: string | null;
  connected: boolean;
}

export interface RoomMember {
  playerId: string;
  nickname: string;
  seat: Seat | null;
  connected: boolean;
  isHost: boolean;
}

export interface RoomSummary {
  code: string;
  hostNickname: string;
  mode: GameMode;
  level: HandzLevel;
  visibility: RoomVisibility;
  status: RoomStatus;
  humanCount: number;
  botCount: number;
  openSeats: number;
  seatsLocked: boolean;
  createdAt: number;
}

export interface SessionScore {
  ns: number;
  ew: number;
  handsPlayed: number;
}

export interface RoomSnapshot {
  code: string;
  visibility: RoomVisibility;
  mode: GameMode;
  level: HandzLevel;
  status: RoomStatus;
  hostId: string;
  seatsLocked: boolean;
  allowFreeChat: boolean;
  seats: Record<Seat, SeatInfo>;
  members: RoomMember[];
  yourPlayerId: string;
  yourSeat: Seat | null;
  sessionScore?: SessionScore;
  createdAt: number;
}

export const QUICK_PHRASES = [
  { id: 'good_luck', text: 'Good luck!' },
  { id: 'nice_play', text: 'Nice play!' },
  { id: 'thanks_partner', text: 'Thanks partner!' },
  { id: 'well_bid', text: 'Well bid!' },
  { id: 'good_hand', text: 'Good hand!' },
  { id: 'one_moment', text: 'One moment please.' },
] as const;

export type QuickPhrase = (typeof QUICK_PHRASES)[number];
export type QuickPhraseId = QuickPhrase['id'];

export interface ChatMessage {
  id: string;
  roomCode: string;
  senderId: string;
  senderNickname: string;
  senderSeat: Seat | null;
  kind: 'text' | 'quick_phrase' | 'system';
  text: string;
  quickPhraseId?: QuickPhraseId;
  timestamp: number;
}
