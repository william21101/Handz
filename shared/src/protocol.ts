import { z } from 'zod';
import {
  ALL_BID_CALLS,
  DOUBLED_STATES,
  QUICK_PHRASES,
  SEATS,
  STRAINS,
  SUITS,
  VULNERABILITIES,
  type BidCall,
  type BidLevel,
  type ChatMessage,
  type HandzLevel,
  type QuickPhraseId,
  type Rank,
  type RoomSnapshot,
  type RoomSummary,
  type SanitizedGameView,
  type SessionScore,
} from './types.js';

function seatRecordSchema<T extends z.ZodType>(valueSchema: T) {
  return z.object({
    N: valueSchema,
    E: valueSchema,
    S: valueSchema,
    W: valueSchema,
  });
}

export const SuitSchema = z.enum(SUITS);
export const StrainSchema = z.enum(STRAINS);
export const SeatSchema = z.enum(SEATS);
export const PartnershipSchema = z.enum(['NS', 'EW']);
export const VulnerabilitySchema = z.enum(VULNERABILITIES);
export const DoubledStateSchema = z.enum(DOUBLED_STATES);

export const HandzLevelSchema: z.ZodType<HandzLevel> = z.union([
  z.literal(1),
  z.literal(2),
  z.literal(3),
  z.literal(4),
  z.literal(5),
  z.literal(6),
  z.literal(7),
  z.literal(8),
  z.literal(9),
  z.literal(10),
]);

export const RankSchema: z.ZodType<Rank> = z.union([
  z.literal(2),
  z.literal(3),
  z.literal(4),
  z.literal(5),
  z.literal(6),
  z.literal(7),
  z.literal(8),
  z.literal(9),
  z.literal(10),
  z.literal(11),
  z.literal(12),
  z.literal(13),
  z.literal(14),
]);

export const CardSchema = z.object({
  suit: SuitSchema,
  rank: RankSchema,
});

export const BidLevelSchema: z.ZodType<BidLevel> = z.union([
  z.literal(1),
  z.literal(2),
  z.literal(3),
  z.literal(4),
  z.literal(5),
  z.literal(6),
  z.literal(7),
]);

export const BidCallSchema: z.ZodType<BidCall> = z.enum(ALL_BID_CALLS);
export const BidValueSchema = BidCallSchema;

export const BidEntrySchema = z.object({
  seat: SeatSchema,
  bid: BidCallSchema,
});

export const HighestBidSchema = z.object({
  seat: SeatSchema,
  level: BidLevelSchema,
  strain: StrainSchema.optional(),
  doubled: DoubledStateSchema,
  doubledBy: SeatSchema.optional(),
});

export const ContractSchema = z.object({
  level: BidLevelSchema,
  strain: StrainSchema,
  declarer: SeatSchema,
  doubled: DoubledStateSchema.optional(),
  vulnerable: z.boolean().optional(),
});

export const SuitCountsSchema = z.object({
  S: z.number().int().min(0).max(13),
  H: z.number().int().min(0).max(13),
  D: z.number().int().min(0).max(13),
  C: z.number().int().min(0).max(13),
});

export const FactSheetEntrySchema = z.object({
  suits: SuitCountsSchema.nullable(),
  remainingSuits: SuitCountsSchema.nullable().optional(),
  hcp: z.number().int().min(0).max(37).nullable(),
  visible: z.boolean(),
  revealedByAction: z.boolean(),
});

export const TrickPlaySchema = z.object({
  seat: SeatSchema,
  card: CardSchema,
});

export const CompletedTrickSchema = z.object({
  index: z.number().int().min(0).max(12),
  leader: SeatSchema,
  plays: z.array(TrickPlaySchema).length(4),
  winner: SeatSchema,
});

export const GameModeSchema = z.enum(['quick', 'bidding']);
export const RoomVisibilitySchema = z.enum(['public', 'private']);
export const RoomStatusSchema = z.enum(['waiting', 'playing']);
export const PhaseSchema = z.enum(['bidding', 'choose_strain', 'playing', 'scored']);
export const SeatTypeSchema = z.enum(['open', 'human', 'bot']);

const quickPhraseIds = QUICK_PHRASES.map((p) => p.id) as [
  QuickPhraseId,
  ...QuickPhraseId[],
];
export const QuickPhraseIdSchema = z.enum(quickPhraseIds);

export const NicknameSchema = z.string().trim().min(1).max(24);
export const RoomCodeSchema = z
  .string()
  .trim()
  .toUpperCase()
  .regex(/^[A-Z0-9]{4,8}$/);
export const SessionTokenSchema = z.string().min(8).max(128);
export const ChatTextSchema = z.string().trim().min(1).max(200);

export const ScoreBreakdownItemSchema = z.object({
  label: z.string(),
  points: z.number().int(),
});

export const HandScoreSchema = z.object({
  contract: ContractSchema,
  declarerSide: PartnershipSchema,
  targetTricks: z.number().int().min(7).max(13),
  tricksWon: z.number().int().min(0).max(13),
  made: z.boolean(),
  overtricks: z.number().int().min(0).max(6),
  undertricks: z.number().int().min(0).max(13),
  declarerPoints: z.number().int(),
  nsDelta: z.number().int(),
  ewDelta: z.number().int(),
  breakdown: z.array(ScoreBreakdownItemSchema),
});

export const SanitizedGameViewSchema: z.ZodType<SanitizedGameView> = z.object({
  viewerSeat: SeatSchema.nullable(),
  yourHand: z.array(CardSchema),
  dummySeat: SeatSchema.nullable(),
  dummyHand: z.array(CardSchema).nullable(),
  allHands: seatRecordSchema(z.array(CardSchema)).nullable(),
  cardCounts: seatRecordSchema(z.number().int().min(0).max(13)),
  factSheets: seatRecordSchema(FactSheetEntrySchema).nullable(),
  factSheetsFlipped: z.boolean(),
  legalCards: z.array(CardSchema),
  legalBids: z.array(BidCallSchema),
  canAct: z.boolean(),
  canClaimRemaining: z.boolean().optional(),
  activeControlSeat: SeatSchema.nullable(),
  contract: ContractSchema.nullable(),
  auction: z.array(BidEntrySchema),
  highestBid: HighestBidSchema.nullable(),
  currentTurn: SeatSchema,
  currentTrick: z.array(TrickPlaySchema),
  lastTrick: CompletedTrickSchema.nullable(),
  completedTricks: z.array(CompletedTrickSchema).nullable().optional(),
  completedTricksCount: z.number().int().min(0).max(13),
  dummyRevealed: z.boolean(),
  nsTricks: z.number().int().min(0).max(13),
  ewTricks: z.number().int().min(0).max(13),
  score: HandScoreSchema.nullable(),
  mode: GameModeSchema,
  level: HandzLevelSchema,
  vulnerability: VulnerabilitySchema,
  phase: PhaseSchema,
  dealer: SeatSchema,
  dealNumber: z.number().int().min(1),
  seed: z.number().int().nullable(),
});

export const SeatInfoSchema = z.object({
  seat: SeatSchema,
  type: SeatTypeSchema,
  playerId: z.string().nullable(),
  nickname: z.string().nullable(),
  connected: z.boolean(),
});

export const RoomMemberSchema = z.object({
  playerId: z.string(),
  nickname: z.string(),
  seat: SeatSchema.nullable(),
  connected: z.boolean(),
  isHost: z.boolean(),
});

export const RoomSummarySchema: z.ZodType<RoomSummary> = z.object({
  code: z.string(),
  hostNickname: z.string(),
  mode: GameModeSchema,
  level: HandzLevelSchema,
  visibility: RoomVisibilitySchema,
  status: RoomStatusSchema,
  humanCount: z.number().int().min(0).max(4),
  botCount: z.number().int().min(0).max(4),
  openSeats: z.number().int().min(0).max(4),
  seatsLocked: z.boolean(),
  createdAt: z.number(),
});

export const SessionScoreSchema: z.ZodType<SessionScore> = z.object({
  ns: z.number().int(),
  ew: z.number().int(),
  handsPlayed: z.number().int().min(0),
});

export const RoomSnapshotSchema: z.ZodType<RoomSnapshot> = z.object({
  code: z.string(),
  visibility: RoomVisibilitySchema,
  mode: GameModeSchema,
  level: HandzLevelSchema,
  status: RoomStatusSchema,
  hostId: z.string(),
  seatsLocked: z.boolean(),
  allowFreeChat: z.boolean(),
  seats: seatRecordSchema(SeatInfoSchema),
  members: z.array(RoomMemberSchema),
  yourPlayerId: z.string(),
  yourSeat: SeatSchema.nullable(),
  sessionScore: SessionScoreSchema.optional(),
  createdAt: z.number(),
});

export const ChatMessageSchema: z.ZodType<ChatMessage> = z.object({
  id: z.string(),
  roomCode: z.string(),
  senderId: z.string(),
  senderNickname: z.string(),
  senderSeat: SeatSchema.nullable(),
  kind: z.enum(['text', 'quick_phrase', 'system']),
  text: z.string(),
  quickPhraseId: QuickPhraseIdSchema.optional(),
  timestamp: z.number(),
});

// ============================================================================
// Client -> Server Messages
// ============================================================================

export const ClientMessageSchema = z.discriminatedUnion('type', [
  z.object({
    type: z.literal('CREATE_ROOM'),
    nickname: NicknameSchema,
    mode: GameModeSchema,
    level: HandzLevelSchema.optional(),
    visibility: RoomVisibilitySchema,
  }),
  z.object({
    type: z.literal('JOIN_ROOM'),
    roomCode: RoomCodeSchema,
    nickname: NicknameSchema,
  }),
  z.object({
    type: z.literal('RECONNECT_ROOM'),
    roomCode: RoomCodeSchema,
    sessionToken: SessionTokenSchema,
  }),
  z.object({
    type: z.literal('SUBSCRIBE_LOBBY'),
  }),
  z.object({
    type: z.literal('UNSUBSCRIBE_LOBBY'),
  }),
  z.object({
    type: z.literal('TAKE_SEAT'),
    seat: SeatSchema,
  }),
  z.object({
    type: z.literal('LEAVE_SEAT'),
  }),
  z.object({
    type: z.literal('SET_SEAT_BOT'),
    seat: SeatSchema,
    enabled: z.boolean(),
  }),
  z.object({
    type: z.literal('KICK_PLAYER'),
    playerId: z.string().min(1).max(64),
  }),
  z.object({
    type: z.literal('LOCK_SEATS'),
    locked: z.boolean(),
  }),
  z.object({
    type: z.literal('UPDATE_ROOM_SETTINGS'),
    mode: GameModeSchema.optional(),
    level: HandzLevelSchema.optional(),
    visibility: RoomVisibilitySchema.optional(),
    allowFreeChat: z.boolean().optional(),
  }),
  z.object({
    type: z.literal('START_GAME'),
  }),
  z.object({
    type: z.literal('MAKE_BID'),
    bid: BidCallSchema,
  }),
  z.object({
    type: z.literal('CHOOSE_STRAIN'),
    strain: StrainSchema,
  }),
  z.object({
    type: z.literal('PLAY_CARD'),
    card: CardSchema,
  }),
  z.object({
    type: z.literal('NEXT_HAND'),
  }),
  z.object({
    type: z.literal('REPLAY_HAND'),
  }),
  z.object({
    type: z.literal('RETURN_TO_LOBBY'),
  }),
  z.object({
    type: z.literal('CLAIM_TRICKS'),
  }),
  z.object({
    type: z.literal('SEND_CHAT'),
    text: ChatTextSchema,
  }),
  z.object({
    type: z.literal('SEND_QUICK_PHRASE'),
    phraseId: QuickPhraseIdSchema,
  }),
  z.object({
    type: z.literal('LEAVE_ROOM'),
  }),
]);

export type ClientMessage = z.infer<typeof ClientMessageSchema>;

// ============================================================================
// Server -> Client Messages
// ============================================================================

export const ServerMessageSchema = z.discriminatedUnion('type', [
  z.object({
    type: z.literal('SESSION_READY'),
    playerId: z.string(),
    sessionToken: z.string(),
    roomCode: z.string(),
  }),
  z.object({
    type: z.literal('LOBBY_ROOMS'),
    rooms: z.array(RoomSummarySchema),
  }),
  z.object({
    type: z.literal('ROOM_STATE'),
    room: RoomSnapshotSchema,
  }),
  z.object({
    type: z.literal('GAME_VIEW'),
    view: SanitizedGameViewSchema,
  }),
  z.object({
    type: z.literal('CHAT_MESSAGE'),
    message: ChatMessageSchema,
  }),
  z.object({
    type: z.literal('KICKED'),
    roomCode: z.string(),
    reason: z.string(),
  }),
  z.object({
    type: z.literal('ERROR'),
    code: z.string(),
    message: z.string(),
  }),
]);

export type ServerMessage = z.infer<typeof ServerMessageSchema>;

// ============================================================================
// Bidding Coach HTTP API (`POST /api/analyze-bid`)
// ============================================================================

export const AnalyzeBidRequestSchema = z.object({
  view: SanitizedGameViewSchema,
  candidateBid: BidCallSchema.optional(),
  question: z.string().trim().min(1).max(240).optional(),
});

// ============================================================================
// Card Play Coach HTTP API (`POST /api/analyze-play`)
// ============================================================================

export const AnalyzePlayRequestSchema = z.object({
  view: SanitizedGameViewSchema,
  candidateCard: CardSchema.optional(),
  question: z.string().trim().min(1).max(240).optional(),
});

export const PlayCoachNarrationSchema = z.object({
  headline: z.string().min(1).max(160),
  explanation: z.string().min(1).max(900),
  keyPoints: z.array(z.string().min(1).max(240)).min(1).max(4),
  alternativeNote: z.string().min(1).max(600).optional(),
  answerToQuestion: z.string().min(1).max(600).optional(),
});

export type AnalyzeBidRequest = z.infer<typeof AnalyzeBidRequestSchema>;

export const BidCoachNarrationSchema = z.object({
  headline: z.string().min(1).max(240),
  explanation: z.string().min(1).max(900),
  keyPoints: z.array(z.string().min(1).max(260)).min(1).max(5),
  alternativeNote: z.string().max(450).optional(),
  answerToQuestion: z.string().max(600).optional(),
});

export type BidCoachNarration = z.infer<typeof BidCoachNarrationSchema>;

export const AnalyzeBidSourceSchema = z.enum([
  'gemini_grounded',
  'engine',
  'engine_fallback',
]);

export type AnalyzeBidSource = z.infer<typeof AnalyzeBidSourceSchema>;

export interface AnalyzeBidResponse {
  analysis: import('./bot/biddingAnalyzer.js').BidAnalysis;
  comparison?: import('./bot/biddingAnalyzer.js').BidComparison;
  narration: BidCoachNarration;
  source: AnalyzeBidSource;
  cached: boolean;
}
