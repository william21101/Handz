import crypto from 'node:crypto';
import {
  QUICK_PHRASES,
  SEATS,
  applyBid,
  applyChooseStrain,
  applyClaimRemainingTricks,
  applyPlayCard,
  baselineBot,
  controllerOf,
  createGame,
  getLegalBids,
  getLegalCards,
  getLevelConfig,
  nextSeat,
  replayGame,
  sanitizeViewForSeat,
  transferBotDeclarerToHuman,
  type BotStrategy,
  type ChatMessage,
  type ClientMessage,
  type GameMode,
  type GameState,
  type HandScore,
  type HandzLevel,
  type RoomMember,
  type RoomSnapshot,
  type RoomStatus,
  type RoomSummary,
  type RoomVisibility,
  type Seat,
  type SeatInfo,
  type ServerMessage,
  type SessionScore,
  type Strain,
} from '@handz/shared';
import { RateLimiter, type RateLimitConfig } from './rateLimit.js';

/**
 * 32-character alphabet excluding ambiguous O, 0, I, 1.
 * Power of 2 length avoids modulo bias when indexing with crypto.randomBytes.
 */
const ROOM_CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
const ROOM_CODE_LENGTH = 6;
const MAX_MEMBERS_PER_ROOM = 16;
const MAX_CHAT_HISTORY = 30;
const MAX_CONSECUTIVE_BOT_REDEALS = 5;

const SEAT_LABELS: Record<Seat, string> = {
  N: 'North',
  E: 'East',
  S: 'South',
  W: 'West',
};

const STRAIN_SYMBOLS: Record<Strain, string> = {
  S: '♠',
  H: '♥',
  D: '♦',
  C: '♣',
  NT: 'NT',
};

function formatContractLabel(score: HandScore): string {
  const doubled =
    score.contract.doubled === 'XX'
      ? 'XX'
      : score.contract.doubled === 'X'
        ? 'X'
        : '';
  return `${score.contract.level}${STRAIN_SYMBOLS[score.contract.strain]}${doubled}`;
}

function botNickname(seat: Seat): string {
  return `Bot (${SEAT_LABELS[seat]})`;
}

function createOpenSeat(seat: Seat): SeatInfo {
  return {
    seat,
    type: 'open',
    playerId: null,
    nickname: null,
    connected: false,
  };
}

function createBotSeat(seat: Seat): SeatInfo {
  return {
    seat,
    type: 'bot',
    playerId: null,
    nickname: botNickname(seat),
    connected: true,
  };
}

function createHumanSeat(
  seat: Seat,
  playerId: string,
  nickname: string,
  connected: boolean,
): SeatInfo {
  return {
    seat,
    type: 'human',
    playerId,
    nickname,
    connected,
  };
}

export interface ClientConnection {
  readonly id: string;
  readonly ip: string;
  send(message: ServerMessage): void;
  isOpen(): boolean;
}

export interface RoomManagerOptions {
  /** Delay before a bot takes a normal bid/strain/card action. Default: 450ms */
  botMoveDelayMs?: number;
  /** Delay before a bot takes a trivial forced action (singleton, Trick 13, forced pass). Default: 100ms */
  trivialBotMoveDelayMs?: number;
  /** Delay before a bot leads after a trick completes. Default: 1300ms */
  trickCompleteDelayMs?: number;
  /** Idle TTL before automatic room eviction. Default: 30 minutes */
  roomIdleTtlMs?: number;
  /** Periodic cleanup interval in ms. Default: 60s */
  cleanupIntervalMs?: number;
  /** Grace period before transferring host after disconnect. Default: 45s */
  hostDisconnectGraceMs?: number;
  /** TTL before evicting stale disconnected members. Default: 5 minutes */
  disconnectedMemberTtlMs?: number;
  /** Rate-limit configuration overrides */
  rateLimit?: RateLimitConfig;
  /** Pluggable bot strategy (defaults to baselineBot) */
  botStrategy?: BotStrategy;
  /** Optional deal/game factory override (defaults to createGame, useful for deterministic tests) */
  createGameFn?: typeof createGame;
  /** Optional error callback for asynchronous room errors (e.g., bot turns) */
  onError?: (err: unknown, context: string) => void;
}

interface MemberState {
  playerId: string;
  sessionToken: string;
  nickname: string;
  seat: Seat | null;
  connected: boolean;
  disconnectedAt: number | null;
  connection: ClientConnection | null;
}

interface RoomRecord {
  code: string;
  visibility: RoomVisibility;
  mode: GameMode;
  level: HandzLevel;
  status: RoomStatus;
  hostId: string;
  seatsLocked: boolean;
  allowFreeChat: boolean;
  seats: Record<Seat, SeatInfo>;
  members: Map<string, MemberState>;
  tokenToPlayerId: Map<string, string>;
  game: GameState | null;
  dealer: Seat;
  lastDealNumber: number;
  sessionScore: SessionScore;
  chatHistory: ChatMessage[];
  isReplayHand: boolean;
  scoredCurrentHand: boolean;
  consecutiveBotRedeals: number;
  botTimer: ReturnType<typeof setTimeout> | null;
  hostTransferTimer: ReturnType<typeof setTimeout> | null;
  createdAt: number;
  lastActivityAt: number;
}

interface SocketMembership {
  roomCode: string;
  playerId: string;
}

export class RoomManager {
  private readonly rooms = new Map<string, RoomRecord>();
  private readonly lobbySubscribers = new Map<string, ClientConnection>();
  private readonly socketMembership = new Map<string, SocketMembership>();
  private readonly rateLimiter: RateLimiter;
  private readonly botMoveDelayMs: number;
  private readonly trivialBotMoveDelayMs: number;
  private readonly trickCompleteDelayMs: number;
  private readonly roomIdleTtlMs: number;
  private readonly hostDisconnectGraceMs: number;
  private readonly disconnectedMemberTtlMs: number;
  private readonly botStrategy: BotStrategy;
  private readonly createGameFn: typeof createGame;
  private readonly onError?: (err: unknown, context: string) => void;
  private readonly cleanupInterval: ReturnType<typeof setInterval>;

  constructor(options: RoomManagerOptions = {}) {
    this.botMoveDelayMs = options.botMoveDelayMs ?? 450;
    this.trivialBotMoveDelayMs = options.trivialBotMoveDelayMs ?? 100;
    this.trickCompleteDelayMs = options.trickCompleteDelayMs ?? 1300;
    this.roomIdleTtlMs = options.roomIdleTtlMs ?? 30 * 60 * 1000;
    this.hostDisconnectGraceMs = options.hostDisconnectGraceMs ?? 45_000;
    this.disconnectedMemberTtlMs =
      options.disconnectedMemberTtlMs ?? 5 * 60 * 1000;
    this.botStrategy = options.botStrategy ?? baselineBot;
    this.createGameFn = options.createGameFn ?? createGame;
    this.onError = options.onError;
    this.rateLimiter = new RateLimiter(options.rateLimit);

    const cleanupIntervalMs = options.cleanupIntervalMs ?? 60 * 1000;
    this.cleanupInterval = setInterval(() => {
      this.evictIdleRooms();
      this.rateLimiter.prune();
    }, cleanupIntervalMs);
    this.cleanupInterval.unref();
  }

  get activeRoomCount(): number {
    return this.rooms.size;
  }

  checkWsRateLimit(socketId: string): boolean {
    return this.rateLimiter.canSendWsMessage(socketId);
  }

  tryAcquireWsConnection(ip: string): boolean {
    return this.rateLimiter.tryAcquireConnection(ip);
  }

  releaseWsConnection(ip: string): void {
    this.rateLimiter.releaseConnection(ip);
  }

  /**
   * Returns summaries for public rooms ONLY. Private rooms are never exposed.
   */
  getPublicRoomSummaries(): RoomSummary[] {
    const summaries: RoomSummary[] = [];
    for (const room of this.rooms.values()) {
      if (room.visibility === 'public') {
        summaries.push(this.buildRoomSummary(room));
      }
    }
    summaries.sort((a, b) => b.createdAt - a.createdAt);
    return summaries;
  }

  handleMessage(conn: ClientConnection, message: ClientMessage): void {
    switch (message.type) {
      case 'CREATE_ROOM':
        this.handleCreateRoom(conn, message);
        break;
      case 'JOIN_ROOM':
        this.handleJoinRoom(conn, message);
        break;
      case 'RECONNECT_ROOM':
        this.handleReconnectRoom(conn, message);
        break;
      case 'SUBSCRIBE_LOBBY':
        this.handleSubscribeLobby(conn);
        break;
      case 'UNSUBSCRIBE_LOBBY':
        this.handleUnsubscribeLobby(conn);
        break;
      case 'TAKE_SEAT':
        this.handleTakeSeat(conn, message.seat);
        break;
      case 'LEAVE_SEAT':
        this.handleLeaveSeat(conn);
        break;
      case 'SET_SEAT_BOT':
        this.handleSetSeatBot(conn, message.seat, message.enabled);
        break;
      case 'KICK_PLAYER':
        this.handleKickPlayer(conn, message.playerId);
        break;
      case 'LOCK_SEATS':
        this.handleLockSeats(conn, message.locked);
        break;
      case 'UPDATE_ROOM_SETTINGS':
        this.handleUpdateRoomSettings(conn, message);
        break;
      case 'START_GAME':
        this.handleStartGame(conn);
        break;
      case 'MAKE_BID':
        this.handleMakeBid(conn, message.bid);
        break;
      case 'CHOOSE_STRAIN':
        this.handleChooseStrain(conn, message.strain);
        break;
      case 'PLAY_CARD':
        this.handlePlayCard(conn, message.card);
        break;
      case 'NEXT_HAND':
        this.handleNextHand(conn);
        break;
      case 'REPLAY_HAND':
        this.handleReplayHand(conn);
        break;
      case 'RETURN_TO_LOBBY':
        this.handleReturnToLobby(conn);
        break;
      case 'CLAIM_TRICKS':
        this.handleClaimTricks(conn);
        break;
      case 'SEND_QUICK_PHRASE':
        this.handleSendQuickPhrase(conn, message.phraseId);
        break;
      case 'SEND_CHAT':
        this.handleSendChat(conn, message.text);
        break;
      case 'LEAVE_ROOM':
        this.handleLeaveRoom(conn);
        break;
    }
  }

  handleDisconnect(conn: ClientConnection): void {
    this.lobbySubscribers.delete(conn.id);
    this.rateLimiter.releaseSocket(conn.id);

    const membership = this.socketMembership.get(conn.id);
    if (!membership) {
      return;
    }
    this.socketMembership.delete(conn.id);

    const room = this.rooms.get(membership.roomCode);
    if (!room) {
      return;
    }

    const member = room.members.get(membership.playerId);
    if (!member) {
      return;
    }

    // Ignore stale socket close if the member already reconnected on a newer socket
    if (member.connection && member.connection.id !== conn.id) {
      return;
    }

    member.connected = false;
    member.disconnectedAt = Date.now();
    member.connection = null;

    if (
      member.seat !== null &&
      room.seats[member.seat].type === 'human' &&
      room.seats[member.seat].playerId === member.playerId
    ) {
      room.seats[member.seat] = {
        ...room.seats[member.seat],
        connected: false,
      };
    }

    this.scheduleHostTransferIfNeeded(room);
    this.broadcastRoomState(room);
    if (room.visibility === 'public') {
      this.broadcastLobbyRooms();
    }
  }

  /**
   * Manually triggers idle room & stale disconnected member eviction
   * (also called periodically by unref'd timer).
   */
  evictIdleRooms(now: number = Date.now()): number {
    let evicted = 0;
    let lobbyDirty = false;

    for (const [code, room] of Array.from(this.rooms.entries())) {
      if (now - room.lastActivityAt >= this.roomIdleTtlMs) {
        if (room.visibility === 'public') {
          lobbyDirty = true;
        }
        this.closeRoom(code);
        evicted++;
        continue;
      }

      const staleMembers: MemberState[] = [];
      for (const member of room.members.values()) {
        if (
          !member.connected &&
          member.disconnectedAt !== null &&
          now - member.disconnectedAt >= this.disconnectedMemberTtlMs
        ) {
          staleMembers.push(member);
        }
      }

      if (staleMembers.length === 0) {
        continue;
      }

      const wasPublic = room.visibility === 'public';
      const subbedBotSeats: Array<{ seat: Seat; nickname: string }> = [];
      let evictedHostNickname: string | null = null;

      for (const member of staleMembers) {
        if (member.connection) {
          this.socketMembership.delete(member.connection.id);
        }
        room.tokenToPlayerId.delete(member.sessionToken);
        room.members.delete(member.playerId);

        if (member.playerId === room.hostId) {
          evictedHostNickname = member.nickname;
        }

        if (
          member.seat !== null &&
          room.seats[member.seat].type === 'human' &&
          room.seats[member.seat].playerId === member.playerId
        ) {
          if (room.status === 'playing') {
            room.seats[member.seat] = createBotSeat(member.seat);
            subbedBotSeats.push({ seat: member.seat, nickname: member.nickname });
          } else {
            room.seats[member.seat] = createOpenSeat(member.seat);
          }
        }
      }

      if (room.members.size === 0) {
        this.closeRoom(code);
        evicted++;
        if (wasPublic) {
          lobbyDirty = true;
        }
        continue;
      }

      let transferredToNickname: string | null = null;
      if (evictedHostNickname !== null) {
        this.clearHostTransferTimer(room);
        const nextHost =
          this.findFirstConnectedMember(room) ?? room.members.values().next().value;
        if (nextHost) {
          room.hostId = nextHost.playerId;
          transferredToNickname = nextHost.nickname;
        }
      }
      this.scheduleHostTransferIfNeeded(room);

      this.broadcastRoomState(room);

      if (room.status === 'playing' && room.game && subbedBotSeats.length > 0) {
        this.broadcastGameViews(room);
        if (room.botTimer === null) {
          this.scheduleNextBotAction(room, false);
        }
      }

      for (const sub of subbedBotSeats) {
        this.emitSystemChat(
          room,
          `${sub.nickname} timed out. Bot (${SEAT_LABELS[sub.seat]}) took over ${SEAT_LABELS[sub.seat]}.`,
        );
      }
      if (evictedHostNickname !== null && transferredToNickname !== null) {
        this.emitSystemChat(
          room,
          `${evictedHostNickname} disconnected — ${transferredToNickname} is now the host.`,
        );
      }

      if (wasPublic) {
        lobbyDirty = true;
      }
    }

    if (lobbyDirty) {
      this.broadcastLobbyRooms();
    }

    return evicted;
  }

  /**
   * Cancels all room timers and stops periodic cleanup. Call on server shutdown.
   */
  destroy(): void {
    clearInterval(this.cleanupInterval);
    for (const room of this.rooms.values()) {
      this.clearRoomTimer(room);
      this.clearHostTransferTimer(room);
    }
    this.rooms.clear();
    this.lobbySubscribers.clear();
    this.socketMembership.clear();
    this.rateLimiter.clear();
  }

  // ==========================================================================
  // Room Lifecycle Handlers
  // ==========================================================================

  private handleCreateRoom(
    conn: ClientConnection,
    msg: Extract<ClientMessage, { type: 'CREATE_ROOM' }>,
  ): void {
    const check = this.rateLimiter.canCreateRoom(conn.ip, this.rooms.size);
    if (!check.allowed) {
      this.sendError(conn, check.code, check.message);
      return;
    }

    // If socket was in a previous room, leave it cleanly first
    if (this.socketMembership.has(conn.id)) {
      this.handleLeaveRoom(conn);
    }

    const code = this.generateUniqueRoomCode();
    const playerId = crypto.randomUUID();
    const sessionToken = crypto.randomUUID();
    const now = Date.now();

    const creator: MemberState = {
      playerId,
      sessionToken,
      nickname: msg.nickname,
      seat: 'S',
      connected: true,
      disconnectedAt: null,
      connection: conn,
    };

    const seats: Record<Seat, SeatInfo> = {
      N: createOpenSeat('N'),
      E: createOpenSeat('E'),
      S: createHumanSeat('S', playerId, msg.nickname, true),
      W: createOpenSeat('W'),
    };

    const room: RoomRecord = {
      code,
      visibility: msg.visibility,
      mode: msg.mode,
      level: msg.level ?? (msg.mode === 'quick' ? 3 : 1),
      status: 'waiting',
      hostId: playerId,
      seatsLocked: false,
      allowFreeChat: msg.visibility === 'private',
      seats,
      members: new Map([[playerId, creator]]),
      tokenToPlayerId: new Map([[sessionToken, playerId]]),
      game: null,
      dealer: 'S',
      lastDealNumber: 0,
      sessionScore: { ns: 0, ew: 0, handsPlayed: 0 },
      chatHistory: [],
      isReplayHand: false,
      scoredCurrentHand: false,
      consecutiveBotRedeals: 0,
      botTimer: null,
      hostTransferTimer: null,
      createdAt: now,
      lastActivityAt: now,
    };

    this.rooms.set(code, room);
    this.socketMembership.set(conn.id, { roomCode: code, playerId });

    this.safeSend(conn, {
      type: 'SESSION_READY',
      playerId,
      sessionToken,
      roomCode: code,
    });
    this.broadcastRoomState(room);

    if (room.visibility === 'public') {
      this.broadcastLobbyRooms();
    }
  }

  private handleJoinRoom(
    conn: ClientConnection,
    msg: Extract<ClientMessage, { type: 'JOIN_ROOM' }>,
  ): void {
    const existingMembership = this.socketMembership.get(conn.id);
    if (existingMembership?.roomCode === msg.roomCode) {
      const existingRoom = this.rooms.get(msg.roomCode);
      const existingMember = existingRoom?.members.get(existingMembership.playerId);
      if (existingRoom && existingMember) {
        existingMember.connection = conn;
        existingMember.connected = true;
        existingMember.disconnectedAt = null;
        existingRoom.lastActivityAt = Date.now();

        if (
          existingMember.seat !== null &&
          existingRoom.seats[existingMember.seat].type === 'human' &&
          existingRoom.seats[existingMember.seat].playerId === existingMember.playerId
        ) {
          existingRoom.seats[existingMember.seat] = {
            ...existingRoom.seats[existingMember.seat],
            connected: true,
          };
        }

        this.scheduleHostTransferIfNeeded(existingRoom);

        this.safeSend(conn, {
          type: 'SESSION_READY',
          playerId: existingMember.playerId,
          sessionToken: existingMember.sessionToken,
          roomCode: existingRoom.code,
        });
        this.safeSend(conn, {
          type: 'ROOM_STATE',
          room: this.buildRoomSnapshot(existingRoom, existingMember),
        });
        if (existingRoom.game) {
          this.safeSend(conn, {
            type: 'GAME_VIEW',
            view: sanitizeViewForSeat(existingRoom.game, existingMember.seat),
          });
        }
        return;
      }
      this.socketMembership.delete(conn.id);
    }

    const targetRoom = this.rooms.get(msg.roomCode);
    if (!targetRoom) {
      this.sendError(conn, 'ROOM_NOT_FOUND', `Room "${msg.roomCode}" was not found.`);
      return;
    }

    const prevTargetHostId = targetRoom.hostId;
    if (targetRoom.members.size >= MAX_MEMBERS_PER_ROOM) {
      this.evictDisconnectedUnseatedForCapacity(targetRoom);
    }
    if (targetRoom.members.size >= MAX_MEMBERS_PER_ROOM) {
      this.sendError(conn, 'ROOM_FULL', 'This room has reached maximum capacity.');
      return;
    }

    if (this.socketMembership.has(conn.id)) {
      this.handleLeaveRoom(conn);
    }

    // Re-fetch after leaving any prior room so we never mutate a deleted room
    const room = this.rooms.get(msg.roomCode);
    if (!room) {
      this.sendError(conn, 'ROOM_NOT_FOUND', `Room "${msg.roomCode}" was not found.`);
      return;
    }

    if (room.members.size >= MAX_MEMBERS_PER_ROOM) {
      this.evictDisconnectedUnseatedForCapacity(room);
    }
    if (room.members.size >= MAX_MEMBERS_PER_ROOM) {
      this.sendError(conn, 'ROOM_FULL', 'This room has reached maximum capacity.');
      return;
    }

    const playerId = crypto.randomUUID();
    const sessionToken = crypto.randomUUID();

    const member: MemberState = {
      playerId,
      sessionToken,
      nickname: msg.nickname,
      seat: null,
      connected: true,
      disconnectedAt: null,
      connection: conn,
    };

    room.members.set(playerId, member);
    room.tokenToPlayerId.set(sessionToken, playerId);
    room.lastActivityAt = Date.now();
    this.socketMembership.set(conn.id, { roomCode: room.code, playerId });

    this.scheduleHostTransferIfNeeded(room);

    this.safeSend(conn, {
      type: 'SESSION_READY',
      playerId,
      sessionToken,
      roomCode: room.code,
    });
    this.broadcastRoomState(room);

    if (room.visibility === 'public' && room.hostId !== prevTargetHostId) {
      this.broadcastLobbyRooms();
    }

    if (room.game) {
      this.safeSend(conn, {
        type: 'GAME_VIEW',
        view: sanitizeViewForSeat(room.game, member.seat),
      });
    }

    this.replayChatHistory(conn, room);
    this.emitSystemChat(room, `${member.nickname} joined the room.`);
  }

  private handleReconnectRoom(
    conn: ClientConnection,
    msg: Extract<ClientMessage, { type: 'RECONNECT_ROOM' }>,
  ): void {
    const initialRoom = this.rooms.get(msg.roomCode);
    if (!initialRoom) {
      this.sendError(conn, 'ROOM_NOT_FOUND', `Room "${msg.roomCode}" was not found.`);
      return;
    }

    const initialPlayerId = initialRoom.tokenToPlayerId.get(msg.sessionToken);
    if (!initialPlayerId) {
      this.sendError(
        conn,
        'INVALID_SESSION',
        'Session token is invalid or no longer active in this room.',
      );
      return;
    }

    if (!initialRoom.members.has(initialPlayerId)) {
      this.sendError(
        conn,
        'INVALID_SESSION',
        'Player session no longer exists in this room.',
      );
      return;
    }

    // Detach this socket from any different room/member
    const existingMembership = this.socketMembership.get(conn.id);
    if (
      existingMembership &&
      (existingMembership.roomCode !== initialRoom.code ||
        existingMembership.playerId !== initialPlayerId)
    ) {
      this.handleLeaveRoom(conn);
    }

    // Re-verify target room & session after handleLeaveRoom so we never mutate a deleted room
    const room = this.rooms.get(msg.roomCode);
    if (!room) {
      this.sendError(conn, 'ROOM_NOT_FOUND', `Room "${msg.roomCode}" was not found.`);
      return;
    }

    const playerId = room.tokenToPlayerId.get(msg.sessionToken);
    if (!playerId) {
      this.sendError(
        conn,
        'INVALID_SESSION',
        'Session token is invalid or no longer active in this room.',
      );
      return;
    }

    const member = room.members.get(playerId);
    if (!member) {
      this.sendError(
        conn,
        'INVALID_SESSION',
        'Player session no longer exists in this room.',
      );
      return;
    }

    // Detach member's previous socket if still registered so its close doesn't clobber reconnect
    if (member.connection && member.connection.id !== conn.id) {
      this.socketMembership.delete(member.connection.id);
    }

    member.connection = conn;
    member.connected = true;
    member.disconnectedAt = null;
    room.lastActivityAt = Date.now();

    if (
      member.seat !== null &&
      room.seats[member.seat].type === 'human' &&
      room.seats[member.seat].playerId === member.playerId
    ) {
      room.seats[member.seat] = {
        ...room.seats[member.seat],
        connected: true,
      };
    }

    this.socketMembership.set(conn.id, { roomCode: room.code, playerId });
    this.scheduleHostTransferIfNeeded(room);

    this.safeSend(conn, {
      type: 'SESSION_READY',
      playerId: member.playerId,
      sessionToken: member.sessionToken,
      roomCode: room.code,
    });
    this.broadcastRoomState(room);

    if (room.game) {
      this.safeSend(conn, {
        type: 'GAME_VIEW',
        view: sanitizeViewForSeat(room.game, member.seat),
      });
    }

    this.replayChatHistory(conn, room);

    if (room.visibility === 'public') {
      this.broadcastLobbyRooms();
    }
  }

  private handleLeaveRoom(conn: ClientConnection): void {
    const membership = this.socketMembership.get(conn.id);
    if (!membership) {
      return;
    }
    this.socketMembership.delete(conn.id);

    const room = this.rooms.get(membership.roomCode);
    if (!room) {
      return;
    }

    const member = room.members.get(membership.playerId);
    if (!member) {
      return;
    }

    const wasPublic = room.visibility === 'public';

    room.tokenToPlayerId.delete(member.sessionToken);
    room.members.delete(member.playerId);
    room.lastActivityAt = Date.now();

    if (member.seat !== null) {
      if (room.status === 'playing') {
        room.seats[member.seat] = createBotSeat(member.seat);
      } else {
        room.seats[member.seat] = createOpenSeat(member.seat);
      }
    }

    // Close room if no human members remain
    if (room.members.size === 0) {
      this.closeRoom(room.code);
      if (wasPublic) {
        this.broadcastLobbyRooms();
      }
      return;
    }

    // Transfer host if the host left explicitly
    if (room.hostId === member.playerId) {
      this.clearHostTransferTimer(room);
      const nextHost =
        this.findFirstConnectedMember(room) ?? room.members.values().next().value;
      if (nextHost) {
        room.hostId = nextHost.playerId;
      }
    }
    this.scheduleHostTransferIfNeeded(room);

    this.broadcastRoomState(room);

    if (member.seat !== null && room.status === 'playing' && room.game) {
      this.broadcastGameViews(room);
      if (room.botTimer === null) {
        this.scheduleNextBotAction(room, false);
      }
    }

    if (member.seat !== null && room.status === 'playing') {
      this.emitSystemChat(
        room,
        `${member.nickname} left the room. Bot (${SEAT_LABELS[member.seat]}) took over ${SEAT_LABELS[member.seat]}.`,
      );
    } else {
      this.emitSystemChat(room, `${member.nickname} left the room.`);
    }

    if (wasPublic) {
      this.broadcastLobbyRooms();
    }
  }

  // ==========================================================================
  // Lobby Subscription Handlers
  // ==========================================================================

  private handleSubscribeLobby(conn: ClientConnection): void {
    this.lobbySubscribers.set(conn.id, conn);
    this.safeSend(conn, {
      type: 'LOBBY_ROOMS',
      rooms: this.getPublicRoomSummaries(),
    });
  }

  private handleUnsubscribeLobby(conn: ClientConnection): void {
    this.lobbySubscribers.delete(conn.id);
  }

  // ==========================================================================
  // Seating & Host Controls
  // ==========================================================================

  private handleTakeSeat(conn: ClientConnection, seat: Seat): void {
    const ctx = this.requireRoomMember(conn);
    if (!ctx) return;
    const { room, member } = ctx;

    // Idempotent if already in requested seat
    if (member.seat === seat) {
      this.broadcastRoomState(room);
      return;
    }

    const isHost = member.playerId === room.hostId;

    if (room.status === 'playing') {
      if (member.seat !== null) {
        this.sendError(
          conn,
          'GAME_IN_PROGRESS',
          'Cannot change seats while a hand is in progress.',
        );
        return;
      }

      if (room.seatsLocked && !isHost) {
        this.sendError(conn, 'SEATS_LOCKED', 'Seats are locked by the host.');
        return;
      }

      const target = room.seats[seat];
      if (target.type !== 'bot') {
        this.sendError(
          conn,
          'SEAT_TAKEN',
          `Seat ${seat} is not available for mid-game takeover.`,
        );
        return;
      }

      this.clearRoomTimer(room);

      member.seat = seat;
      room.seats[seat] = createHumanSeat(
        seat,
        member.playerId,
        member.nickname,
        member.connected,
      );
      room.consecutiveBotRedeals = 0;
      room.lastActivityAt = Date.now();

      let handoffFrom: Seat | null = null;
      let handoffTo: Seat | null = null;
      if (
        room.game &&
        room.game.phase === 'playing' &&
        room.game.completedTricks.length === 0 &&
        room.game.currentTrick.length === 0
      ) {
        const transfer = this.applyBotDeclarerTransfer(room, room.game);
        room.game = transfer.game;
        handoffFrom = transfer.handoffFrom;
        handoffTo = transfer.handoffTo;
      }

      this.broadcastRoomState(room);
      if (room.game) {
        this.broadcastGameViews(room);
      }
      this.emitSystemChat(
        room,
        `${member.nickname} took over ${SEAT_LABELS[seat]} from Bot.`,
      );
      this.emitDeclarerHandoffChat(room, handoffFrom, handoffTo);
      if (room.visibility === 'public') {
        this.broadcastLobbyRooms();
      }
      this.scheduleNextBotAction(room, false);
      return;
    }

    if (room.seatsLocked && !isHost) {
      this.sendError(conn, 'SEATS_LOCKED', 'Seats are locked by the host.');
      return;
    }

    const target = room.seats[seat];
    if (target.type !== 'open' && target.type !== 'bot') {
      this.sendError(conn, 'SEAT_TAKEN', `Seat ${seat} is already occupied.`);
      return;
    }

    if (member.seat !== null) {
      room.seats[member.seat] = createOpenSeat(member.seat);
    }

    member.seat = seat;
    room.seats[seat] = createHumanSeat(
      seat,
      member.playerId,
      member.nickname,
      member.connected,
    );
    room.consecutiveBotRedeals = 0;
    room.lastActivityAt = Date.now();

    this.broadcastRoomState(room);
    if (room.visibility === 'public') {
      this.broadcastLobbyRooms();
    }
  }

  private handleLeaveSeat(conn: ClientConnection): void {
    const ctx = this.requireRoomMember(conn);
    if (!ctx) return;
    const { room, member } = ctx;

    if (room.status === 'playing') {
      this.sendError(
        conn,
        'GAME_IN_PROGRESS',
        'Cannot leave seat while a hand is in progress.',
      );
      return;
    }

    if (member.seat === null) {
      return;
    }

    room.seats[member.seat] = createOpenSeat(member.seat);
    member.seat = null;
    room.lastActivityAt = Date.now();

    this.broadcastRoomState(room);
    if (room.visibility === 'public') {
      this.broadcastLobbyRooms();
    }
  }

  private handleSetSeatBot(
    conn: ClientConnection,
    seat: Seat,
    enabled: boolean,
  ): void {
    const ctx = this.requireHost(conn);
    if (!ctx) return;
    const { room } = ctx;

    const current = room.seats[seat];

    if (enabled) {
      if (current.type === 'bot') {
        return;
      }
      let replacedNickname: string | null = null;
      if (current.type === 'human') {
        if (current.connected) {
          this.sendError(
            conn,
            'SEAT_OCCUPIED',
            `Seat ${seat} is occupied by a connected player.`,
          );
          return;
        }
        replacedNickname = current.nickname ?? 'Disconnected player';
        // Sub in a bot for a disconnected human (works both in lobby and mid-game!)
        if (current.playerId) {
          const oldMember = room.members.get(current.playerId);
          if (oldMember && oldMember.seat === seat) {
            oldMember.seat = null;
          }
        }
      }

      room.seats[seat] = createBotSeat(seat);
      room.lastActivityAt = Date.now();

      this.broadcastRoomState(room);
      if (room.visibility === 'public') {
        this.broadcastLobbyRooms();
      }

      if (replacedNickname !== null) {
        this.emitSystemChat(
          room,
          `Bot took over ${SEAT_LABELS[seat]} for ${replacedNickname}.`,
        );
      }

      if (room.status === 'playing' && room.game) {
        this.broadcastGameViews(room);
        if (room.botTimer === null) {
          this.scheduleNextBotAction(room, false);
        }
      }
      return;
    }

    // Disabling bot
    if (room.status === 'playing') {
      this.sendError(
        conn,
        'GAME_IN_PROGRESS',
        'Cannot remove a bot while a hand is in progress.',
      );
      return;
    }

    if (current.type !== 'bot') {
      this.sendError(conn, 'INVALID_ACTION', `Seat ${seat} is not assigned to a bot.`);
      return;
    }

    room.seats[seat] = createOpenSeat(seat);
    room.lastActivityAt = Date.now();

    this.broadcastRoomState(room);
    if (room.visibility === 'public') {
      this.broadcastLobbyRooms();
    }
  }

  private handleKickPlayer(conn: ClientConnection, targetPlayerId: string): void {
    const ctx = this.requireHost(conn);
    if (!ctx) return;
    const { room } = ctx;

    if (targetPlayerId === room.hostId) {
      this.sendError(conn, 'INVALID_ACTION', 'Host cannot kick themselves.');
      return;
    }

    const target = room.members.get(targetPlayerId);
    if (!target) {
      this.sendError(conn, 'PLAYER_NOT_FOUND', 'Player not found in this room.');
      return;
    }

    if (target.connection) {
      this.socketMembership.delete(target.connection.id);
      this.safeSend(target.connection, {
        type: 'KICKED',
        roomCode: room.code,
        reason: 'Removed by the host.',
      });
    }

    room.tokenToPlayerId.delete(target.sessionToken);
    room.members.delete(target.playerId);
    room.lastActivityAt = Date.now();

    if (target.seat !== null) {
      if (room.status === 'playing') {
        room.seats[target.seat] = createBotSeat(target.seat);
      } else {
        room.seats[target.seat] = createOpenSeat(target.seat);
      }
    }

    this.broadcastRoomState(room);

    if (target.seat !== null && room.status === 'playing' && room.game) {
      this.broadcastGameViews(room);
      if (room.botTimer === null) {
        this.scheduleNextBotAction(room, false);
      }
    }

    if (target.seat !== null && room.status === 'playing') {
      this.emitSystemChat(
        room,
        `${target.nickname} was removed by the host. Bot (${SEAT_LABELS[target.seat]}) took over ${SEAT_LABELS[target.seat]}.`,
      );
    } else {
      this.emitSystemChat(room, `${target.nickname} was removed by the host.`);
    }

    if (room.visibility === 'public') {
      this.broadcastLobbyRooms();
    }
  }

  private handleLockSeats(conn: ClientConnection, locked: boolean): void {
    const ctx = this.requireHost(conn);
    if (!ctx) return;
    const { room } = ctx;

    room.seatsLocked = locked;
    if (locked) {
      for (const seat of SEATS) {
        if (room.seats[seat].type === 'open') {
          room.seats[seat] = createBotSeat(seat);
        }
      }
    }

    room.lastActivityAt = Date.now();
    this.broadcastRoomState(room);
    if (room.visibility === 'public') {
      this.broadcastLobbyRooms();
    }
  }

  private handleUpdateRoomSettings(
    conn: ClientConnection,
    msg: Extract<ClientMessage, { type: 'UPDATE_ROOM_SETTINGS' }>,
  ): void {
    const ctx = this.requireHost(conn);
    if (!ctx) return;
    const { room } = ctx;

    const wasPublic = room.visibility === 'public';

    if (msg.mode !== undefined) {
      room.mode = msg.mode;
    }
    if (msg.level !== undefined) {
      room.level = msg.level;
    }
    if (msg.visibility !== undefined) {
      room.visibility = msg.visibility;
    }
    if (msg.allowFreeChat !== undefined) {
      room.allowFreeChat = msg.allowFreeChat;
    }

    room.lastActivityAt = Date.now();
    this.broadcastRoomState(room);

    if (wasPublic || room.visibility === 'public') {
      this.broadcastLobbyRooms();
    }
  }

  // ==========================================================================
  // Gameplay Handlers
  // ==========================================================================

  private handleStartGame(conn: ClientConnection): void {
    const ctx = this.requireHost(conn);
    if (!ctx) return;
    const { room } = ctx;

    if (room.status === 'playing' && room.game && room.game.phase !== 'scored') {
      this.sendError(conn, 'GAME_IN_PROGRESS', 'A hand is already in progress.');
      return;
    }

    // Auto-fill any remaining open seats with bots
    for (const seat of SEATS) {
      if (room.seats[seat].type === 'open') {
        room.seats[seat] = createBotSeat(seat);
      }
    }

    this.clearRoomTimer(room);

    const dealNumber = Math.max(room.lastDealNumber, room.game?.dealNumber ?? 0) + 1;
    room.lastDealNumber = dealNumber;
    room.isReplayHand = false;
    room.scoredCurrentHand = false;
    room.consecutiveBotRedeals = 0;
    room.status = 'playing';
    const createdGame = this.createGameFn({
      mode: room.mode,
      level: room.level,
      dealer: room.dealer,
      dealNumber,
    });
    const {
      game: nextGame,
      handoffFrom,
      handoffTo,
    } = this.applyBotDeclarerTransfer(room, createdGame);
    room.game = nextGame;
    room.lastActivityAt = Date.now();

    this.broadcastRoomState(room);
    this.broadcastGameViews(room);
    this.emitDeclarerHandoffChat(room, handoffFrom, handoffTo);

    if (room.visibility === 'public') {
      this.broadcastLobbyRooms();
    }

    this.scheduleNextBotAction(room, false);
  }

  private handleMakeBid(
    conn: ClientConnection,
    bid: Extract<ClientMessage, { type: 'MAKE_BID' }>['bid'],
  ): void {
    const ctx = this.requireRoomMember(conn);
    if (!ctx) return;
    const { room, member } = ctx;

    if (!room.game || room.status !== 'playing') {
      this.sendError(conn, 'NO_ACTIVE_GAME', 'No game is currently active.');
      return;
    }

    if (member.seat === null) {
      this.sendError(conn, 'NOT_SEATED', 'Only seated players can place a bid.');
      return;
    }

    if (room.game.phase !== 'bidding') {
      this.sendError(
        conn,
        'INVALID_PHASE',
        `Cannot bid during phase "${room.game.phase}".`,
      );
      return;
    }

    if (room.game.currentTurn !== member.seat) {
      this.sendError(conn, 'NOT_YOUR_TURN', `It is ${room.game.currentTurn}'s turn to bid.`);
      return;
    }

    const prevDealNumber = room.game.dealNumber;
    let redealt = false;
    let handoffFrom: Seat | null = null;
    let handoffTo: Seat | null = null;

    try {
      const afterBid = applyBid(room.game, member.seat, bid);
      redealt = afterBid.dealNumber > prevDealNumber;
      const transfer = this.applyBotDeclarerTransfer(room, afterBid);
      handoffFrom = transfer.handoffFrom;
      handoffTo = transfer.handoffTo;
      this.clearRoomTimer(room);
      room.game = transfer.game;
      room.dealer = transfer.game.dealer;
      room.lastDealNumber = Math.max(room.lastDealNumber, transfer.game.dealNumber);
      if (redealt) {
        room.isReplayHand = false;
        room.scoredCurrentHand = false;
      }
      room.consecutiveBotRedeals = 0;
      room.lastActivityAt = Date.now();
    } catch (err) {
      this.sendError(
        conn,
        'INVALID_BID',
        err instanceof Error ? err.message : 'Illegal bid.',
      );
      return;
    }

    this.broadcastGameViews(room);
    if (redealt) {
      this.emitSystemChat(
        room,
        `All four players passed — redealing Deal #${room.game.dealNumber} (${SEAT_LABELS[room.game.dealer]} deals).`,
      );
    }
    this.emitDeclarerHandoffChat(room, handoffFrom, handoffTo);
    this.scheduleNextBotAction(room, false);
  }

  private handleChooseStrain(
    conn: ClientConnection,
    strain: Extract<ClientMessage, { type: 'CHOOSE_STRAIN' }>['strain'],
  ): void {
    const ctx = this.requireRoomMember(conn);
    if (!ctx) return;
    const { room, member } = ctx;

    if (!room.game || room.status !== 'playing') {
      this.sendError(conn, 'NO_ACTIVE_GAME', 'No game is currently active.');
      return;
    }

    if (member.seat === null) {
      this.sendError(conn, 'NOT_SEATED', 'Only seated players can choose a strain.');
      return;
    }

    if (room.game.phase !== 'choose_strain') {
      this.sendError(
        conn,
        'INVALID_PHASE',
        `Cannot choose strain during phase "${room.game.phase}".`,
      );
      return;
    }

    if (!room.game.highestBid || room.game.highestBid.seat !== member.seat) {
      this.sendError(
        conn,
        'INVALID_STRAIN',
        room.game.highestBid
          ? `Only the auction winner (${room.game.highestBid.seat}) can choose strain, not ${member.seat}.`
          : 'Cannot choose strain without a winning bid.',
      );
      return;
    }

    let nextGame: GameState;
    try {
      nextGame = applyChooseStrain(room.game, member.seat, strain);
    } catch (err) {
      this.sendError(
        conn,
        'INVALID_STRAIN',
        err instanceof Error ? err.message : 'Cannot choose strain.',
      );
      return;
    }

    this.clearRoomTimer(room);
    room.game = nextGame;
    room.consecutiveBotRedeals = 0;
    room.lastActivityAt = Date.now();

    this.broadcastGameViews(room);
    this.scheduleNextBotAction(room, false);
  }

  private handlePlayCard(
    conn: ClientConnection,
    card: Extract<ClientMessage, { type: 'PLAY_CARD' }>['card'],
  ): void {
    const ctx = this.requireRoomMember(conn);
    if (!ctx) return;
    const { room, member } = ctx;

    if (!room.game || room.status !== 'playing') {
      this.sendError(conn, 'NO_ACTIVE_GAME', 'No game is currently active.');
      return;
    }

    if (member.seat === null) {
      this.sendError(conn, 'NOT_SEATED', 'Only seated players can play cards.');
      return;
    }

    if (room.game.phase !== 'playing') {
      this.sendError(
        conn,
        'INVALID_PHASE',
        `Cannot play a card during phase "${room.game.phase}".`,
      );
      return;
    }

    const expectedController = controllerOf(room.game.currentTurn, room.game.contract);
    if (member.seat !== expectedController) {
      this.sendError(
        conn,
        'NOT_YOUR_TURN',
        `It is ${expectedController}'s turn to act (for ${room.game.currentTurn}).`,
      );
      return;
    }

    const prevCompleted = room.game.completedTricks.length;
    let nextGame: GameState;
    try {
      nextGame = applyPlayCard(room.game, member.seat, card);
    } catch (err) {
      this.sendError(
        conn,
        'INVALID_PLAY',
        err instanceof Error ? err.message : 'Illegal card play.',
      );
      return;
    }

    this.clearRoomTimer(room);
    room.game = nextGame;
    room.consecutiveBotRedeals = 0;
    room.lastActivityAt = Date.now();

    const trickJustCompleted = room.game.completedTricks.length > prevCompleted;
    const justFlippedMemory =
      prevCompleted === 0 &&
      room.game.completedTricks.length === 1 &&
      room.game.mode === 'bidding' &&
      getLevelConfig(room.game.level).factSheetMode === 'hide_after_trick_1';
    const justScored = this.finalizeScoredHand(room);

    this.broadcastGameViews(room);
    if (justFlippedMemory) {
      this.emitSystemChat(
        room,
        'Memory Flip: Trick 1 complete — Fact Sheets are now hidden!',
      );
    }
    if (justScored) {
      this.announceHandScored(room);
    }
    this.scheduleNextBotAction(room, trickJustCompleted);
  }

  private handleNextHand(conn: ClientConnection): void {
    const ctx = this.requireRoomMember(conn);
    if (!ctx) return;
    const { room, member } = ctx;

    if (!room.game) {
      this.sendError(conn, 'NO_ACTIVE_GAME', 'No hand has been started yet.');
      return;
    }

    const isHost = member.playerId === room.hostId;
    if (room.game.phase !== 'scored' && !isHost) {
      this.sendError(
        conn,
        'NOT_HOST',
        'Only the host can start the next hand while a hand is in progress.',
      );
      return;
    }

    if (!isHost && member.seat === null) {
      this.sendError(conn, 'NOT_SEATED', 'Only seated players or the host can start the next hand.');
      return;
    }

    this.clearRoomTimer(room);

    const nextDealer = nextSeat(room.game.dealer);
    const dealNumber = Math.max(room.lastDealNumber, room.game.dealNumber) + 1;
    room.dealer = nextDealer;
    room.lastDealNumber = dealNumber;
    room.isReplayHand = false;
    room.scoredCurrentHand = false;
    room.consecutiveBotRedeals = 0;
    room.status = 'playing';
    const createdGame = this.createGameFn({
      mode: room.mode,
      level: room.level,
      dealer: nextDealer,
      dealNumber,
    });
    const {
      game: nextGame,
      handoffFrom,
      handoffTo,
    } = this.applyBotDeclarerTransfer(room, createdGame);
    room.game = nextGame;
    room.lastActivityAt = Date.now();

    this.broadcastRoomState(room);
    this.broadcastGameViews(room);
    this.emitDeclarerHandoffChat(room, handoffFrom, handoffTo);
    this.scheduleNextBotAction(room, false);
  }

  private handleReplayHand(conn: ClientConnection): void {
    const ctx = this.requireRoomMember(conn);
    if (!ctx) return;
    const { room, member } = ctx;

    if (!room.game) {
      this.sendError(conn, 'NO_ACTIVE_GAME', 'No hand has been started yet.');
      return;
    }

    const isHost = member.playerId === room.hostId;
    if (room.game.phase !== 'scored' && !isHost) {
      this.sendError(
        conn,
        'NOT_HOST',
        'Only the host can replay a hand while it is in progress.',
      );
      return;
    }

    if (!isHost && member.seat === null) {
      this.sendError(conn, 'NOT_SEATED', 'Only seated players or the host can replay a hand.');
      return;
    }

    this.clearRoomTimer(room);

    room.isReplayHand = true;
    room.scoredCurrentHand = false;
    room.consecutiveBotRedeals = 0;
    room.status = 'playing';
    const replayedGame = replayGame(room.game);
    const {
      game: nextGame,
      handoffFrom,
      handoffTo,
    } = this.applyBotDeclarerTransfer(room, replayedGame);
    room.game = nextGame;
    room.lastActivityAt = Date.now();

    this.broadcastRoomState(room);
    this.broadcastGameViews(room);
    this.emitDeclarerHandoffChat(room, handoffFrom, handoffTo);
    this.scheduleNextBotAction(room, false);
  }

  private handleReturnToLobby(conn: ClientConnection): void {
    const ctx = this.requireHost(conn);
    if (!ctx) return;
    const { room, member } = ctx;

    if (room.status === 'waiting') {
      this.broadcastRoomState(room);
      return;
    }

    const wasScored = room.game?.phase === 'scored';

    this.clearRoomTimer(room);
    if (wasScored) {
      room.dealer = nextSeat(room.dealer);
    } else if (!room.scoredCurrentHand && !room.isReplayHand && room.lastDealNumber > 0) {
      room.lastDealNumber -= 1;
    }
    room.status = 'waiting';
    room.game = null;
    room.isReplayHand = false;
    room.scoredCurrentHand = false;
    room.consecutiveBotRedeals = 0;
    room.lastActivityAt = Date.now();

    this.broadcastRoomState(room);
    if (room.visibility === 'public') {
      this.broadcastLobbyRooms();
    }
    this.emitSystemChat(room, `${member.nickname} returned the table to the lobby.`);
  }

  private handleClaimTricks(conn: ClientConnection): void {
    const ctx = this.requireRoomMember(conn);
    if (!ctx) return;
    const { room, member } = ctx;

    if (!room.game || room.status !== 'playing') {
      this.sendError(conn, 'NO_ACTIVE_GAME', 'No game is currently active.');
      return;
    }

    if (member.seat === null) {
      this.sendError(conn, 'NOT_SEATED', 'Only seated players can claim tricks.');
      return;
    }

    if (room.game.phase !== 'playing') {
      this.sendError(
        conn,
        'INVALID_PHASE',
        `Cannot claim tricks during phase "${room.game.phase}".`,
      );
      return;
    }

    if (!room.game.contract || room.game.contract.declarer !== member.seat) {
      this.sendError(
        conn,
        'INVALID_CLAIM',
        'Only the declarer can claim remaining tricks.',
      );
      return;
    }

    const remainingTricks = room.game.hands[member.seat].length;
    let nextGame: GameState;
    try {
      nextGame = applyClaimRemainingTricks(room.game, member.seat);
    } catch (err) {
      this.sendError(
        conn,
        'INVALID_CLAIM',
        err instanceof Error ? err.message : 'Cannot claim remaining tricks.',
      );
      return;
    }

    this.clearRoomTimer(room);
    room.game = nextGame;
    room.consecutiveBotRedeals = 0;
    room.lastActivityAt = Date.now();

    const justScored = this.finalizeScoredHand(room);
    this.broadcastGameViews(room);
    this.emitSystemChat(
      room,
      `${member.nickname} (${SEAT_LABELS[member.seat]}) claimed the remaining ${remainingTricks} tricks.`,
    );
    if (justScored) {
      this.announceHandScored(room);
    }
  }

  // ==========================================================================
  // Chat & Quick Phrases
  // ==========================================================================

  private handleSendQuickPhrase(
    conn: ClientConnection,
    phraseId: Extract<ClientMessage, { type: 'SEND_QUICK_PHRASE' }>['phraseId'],
  ): void {
    const ctx = this.requireRoomMember(conn);
    if (!ctx) return;
    const { room, member } = ctx;

    const phrase = QUICK_PHRASES.find((p) => p.id === phraseId);
    if (!phrase) {
      this.sendError(conn, 'INVALID_PHRASE', 'Unknown quick phrase.');
      return;
    }

    if (!this.rateLimiter.canSendChatMessage(conn.id)) {
      this.sendError(
        conn,
        'RATE_LIMITED',
        'Too many chat messages sent too quickly. Please slow down.',
      );
      return;
    }

    room.lastActivityAt = Date.now();

    const chatMessage: ChatMessage = {
      id: crypto.randomUUID(),
      roomCode: room.code,
      senderId: member.playerId,
      senderNickname: member.nickname,
      senderSeat: member.seat,
      kind: 'quick_phrase',
      text: phrase.text,
      quickPhraseId: phrase.id,
      timestamp: Date.now(),
    };

    this.broadcastChatMessage(room, chatMessage);
  }

  private handleSendChat(conn: ClientConnection, text: string): void {
    const ctx = this.requireRoomMember(conn);
    if (!ctx) return;
    const { room, member } = ctx;

    if (!room.allowFreeChat) {
      this.sendError(
        conn,
        'CHAT_DISABLED',
        'Free-text chat is disabled in this room. Use quick phrases instead.',
      );
      return;
    }

    const cleaned = text.trim().slice(0, 200);
    if (cleaned.length === 0) {
      this.sendError(conn, 'INVALID_CHAT', 'Chat message cannot be empty.');
      return;
    }

    if (!this.rateLimiter.canSendChatMessage(conn.id)) {
      this.sendError(
        conn,
        'RATE_LIMITED',
        'Too many chat messages sent too quickly. Please slow down.',
      );
      return;
    }

    room.lastActivityAt = Date.now();

    const chatMessage: ChatMessage = {
      id: crypto.randomUUID(),
      roomCode: room.code,
      senderId: member.playerId,
      senderNickname: member.nickname,
      senderSeat: member.seat,
      kind: 'text',
      text: cleaned,
      timestamp: Date.now(),
    };

    this.broadcastChatMessage(room, chatMessage);
  }

  // ==========================================================================
  // Bot Turn Loop
  // ==========================================================================

  private getControllerSeat(game: GameState): Seat | null {
    if (game.phase === 'scored') {
      return null;
    }
    if (game.phase === 'playing') {
      return controllerOf(game.currentTurn, game.contract);
    }
    if (game.phase === 'choose_strain') {
      return game.highestBid ? game.highestBid.seat : game.currentTurn;
    }
    return game.currentTurn;
  }

  private isTrivialBotAction(game: GameState): boolean {
    if (game.phase === 'playing') {
      const activeHand = game.hands[game.currentTurn];
      if (activeHand.length <= 1) return true;
      const legal = getLegalCards(activeHand, game.currentTrick);
      return legal.length <= 1;
    }
    if (game.phase === 'bidding') {
      const legalBids = getLegalBids(
        game.auction,
        game.level,
        game.currentTurn,
        game.revealedSeats,
      );
      return legalBids.length <= 1;
    }
    return false;
  }

  private scheduleNextBotAction(room: RoomRecord, trickJustCompleted: boolean): void {
    this.clearRoomTimer(room);

    if (room.status !== 'playing' || !room.game) {
      return;
    }

    const controllerSeat = this.getControllerSeat(room.game);
    if (controllerSeat === null) {
      return;
    }

    // Only automate when the active controller (e.g., declarer for dummy!) is a bot seat
    if (room.seats[controllerSeat].type !== 'bot') {
      return;
    }

    // Cap consecutive 4-pass redeals when all 4 seats are bots to prevent infinite loops
    if (
      room.game.phase === 'bidding' &&
      SEATS.every((s) => room.seats[s].type === 'bot') &&
      room.consecutiveBotRedeals >= MAX_CONSECUTIVE_BOT_REDEALS
    ) {
      return;
    }

    const delay = trickJustCompleted
      ? this.trickCompleteDelayMs
      : this.isTrivialBotAction(room.game)
        ? Math.min(this.botMoveDelayMs, this.trivialBotMoveDelayMs)
        : this.botMoveDelayMs;
    const roomCode = room.code;

    room.botTimer = setTimeout(() => {
      this.executeBotTurn(roomCode);
    }, delay);
  }

  private executeBotTurn(roomCode: string): void {
    const room = this.rooms.get(roomCode);
    if (!room) {
      return;
    }

    room.botTimer = null;

    if (room.status !== 'playing' || !room.game) {
      return;
    }

    let controllerSeat: Seat | null = null;
    try {
      controllerSeat = this.getControllerSeat(room.game);
      if (controllerSeat === null) {
        return;
      }

      if (room.seats[controllerSeat].type !== 'bot') {
        return;
      }

      // Strictly feed ONLY the fair-information SanitizedGameView to the bot
      const view = sanitizeViewForSeat(room.game, controllerSeat);
      let trickJustCompleted = false;
      let redealt = false;
      let pausedBotRedealLoop = false;
      let handoffFrom: Seat | null = null;
      let handoffTo: Seat | null = null;
      let justFlippedMemory = false;
      let botClaimedTricks: { seat: Seat; count: number } | null = null;

      if (room.game.phase === 'bidding') {
        const prevDealNumber = room.game.dealNumber;
        const bid = this.botStrategy.chooseBid(view);
        const afterBid = applyBid(room.game, controllerSeat, bid);
        redealt = afterBid.dealNumber > prevDealNumber;
        const transfer = this.applyBotDeclarerTransfer(room, afterBid);
        handoffFrom = transfer.handoffFrom;
        handoffTo = transfer.handoffTo;
        room.game = transfer.game;
        room.dealer = transfer.game.dealer;
        room.lastDealNumber = Math.max(room.lastDealNumber, transfer.game.dealNumber);
        if (redealt) {
          room.isReplayHand = false;
          room.scoredCurrentHand = false;
        }

        if (redealt && SEATS.every((s) => room.seats[s].type === 'bot')) {
          room.consecutiveBotRedeals += 1;
          if (room.consecutiveBotRedeals >= MAX_CONSECUTIVE_BOT_REDEALS) {
            pausedBotRedealLoop = true;
          }
        } else if (transfer.game.phase !== 'bidding') {
          room.consecutiveBotRedeals = 0;
        }
      } else if (room.game.phase === 'choose_strain') {
        const strain = this.botStrategy.chooseStrain(view);
        const afterStrain = applyChooseStrain(room.game, controllerSeat, strain);
        const transfer = this.applyBotDeclarerTransfer(room, afterStrain);
        handoffFrom = transfer.handoffFrom;
        handoffTo = transfer.handoffTo;
        room.game = transfer.game;
        room.consecutiveBotRedeals = 0;
      } else if (room.game.phase === 'playing') {
        let claimed = false;
        if (
          room.game.currentTrick.length === 0 &&
          room.game.contract?.declarer === controllerSeat &&
          view.canClaimRemaining
        ) {
          const remainingTricks = room.game.hands[controllerSeat].length;
          try {
            room.game = applyClaimRemainingTricks(room.game, controllerSeat);
            room.consecutiveBotRedeals = 0;
            botClaimedTricks = { seat: controllerSeat, count: remainingTricks };
            claimed = true;
          } catch {
            // Fall back to regular card play if claim unexpectedly fails
          }
        }
        if (!claimed) {
          const prevCompleted = room.game.completedTricks.length;
          const card = this.botStrategy.chooseCard(view);
          room.game = applyPlayCard(room.game, controllerSeat, card);
          trickJustCompleted = room.game.completedTricks.length > prevCompleted;
          justFlippedMemory =
            prevCompleted === 0 &&
            room.game.completedTricks.length === 1 &&
            room.game.mode === 'bidding' &&
            getLevelConfig(room.game.level).factSheetMode === 'hide_after_trick_1';
        }
      } else {
        return;
      }

      room.lastActivityAt = Date.now();
      const justScored = this.finalizeScoredHand(room);
      this.broadcastGameViews(room);

      if (redealt) {
        this.emitSystemChat(
          room,
          `All four players passed — redealing Deal #${room.game.dealNumber} (${SEAT_LABELS[room.game.dealer]} deals).`,
        );
      }
      if (pausedBotRedealLoop) {
        this.emitSystemChat(
          room,
          `Paused automatic bot bidding after ${MAX_CONSECUTIVE_BOT_REDEALS} consecutive passed-out deals. Start a new hand or take a seat to continue.`,
        );
      }
      this.emitDeclarerHandoffChat(room, handoffFrom, handoffTo);
      if (justFlippedMemory) {
        this.emitSystemChat(
          room,
          'Memory Flip: Trick 1 complete — Fact Sheets are now hidden!',
        );
      }
      if (botClaimedTricks !== null) {
        this.emitSystemChat(
          room,
          `${SEAT_LABELS[botClaimedTricks.seat]} Bot claimed the remaining ${botClaimedTricks.count} tricks!`,
        );
      }
      if (justScored) {
        this.announceHandScored(room);
      }

      this.scheduleNextBotAction(room, trickJustCompleted);
    } catch (err) {
      this.clearRoomTimer(room);
      const context = `Unhandled error in RoomManager.executeBotTurn (room=${roomCode}, seat=${controllerSeat ?? 'unknown'}, phase=${room.game?.phase ?? 'none'})`;
      if (this.onError) {
        this.onError(err, context);
      } else {
        console.error(context, err);
      }
    }
  }

  private clearRoomTimer(room: RoomRecord): void {
    if (room.botTimer !== null) {
      clearTimeout(room.botTimer);
      room.botTimer = null;
    }
  }

  private clearHostTransferTimer(room: RoomRecord): void {
    if (room.hostTransferTimer !== null) {
      clearTimeout(room.hostTransferTimer);
      room.hostTransferTimer = null;
    }
  }

  private scheduleHostTransferIfNeeded(room: RoomRecord): void {
    const host = room.members.get(room.hostId);
    if (!host || host.connected) {
      this.clearHostTransferTimer(room);
      return;
    }

    const candidate = this.findFirstConnectedMember(room);
    if (!candidate || candidate.playerId === room.hostId) {
      this.clearHostTransferTimer(room);
      return;
    }

    if (room.hostTransferTimer !== null) {
      return;
    }

    const roomCode = room.code;
    const expectedHostId = room.hostId;
    room.hostTransferTimer = setTimeout(() => {
      this.executeHostTransfer(roomCode, expectedHostId);
    }, this.hostDisconnectGraceMs);
  }

  private executeHostTransfer(roomCode: string, expectedHostId: string): void {
    const room = this.rooms.get(roomCode);
    if (!room) {
      return;
    }

    room.hostTransferTimer = null;

    if (room.hostId !== expectedHostId) {
      return;
    }

    const oldHost = room.members.get(expectedHostId);
    if (oldHost?.connected) {
      return;
    }

    const newHost = this.findFirstConnectedMember(room);
    if (!newHost || newHost.playerId === expectedHostId) {
      return;
    }

    const oldHostName = oldHost?.nickname ?? 'Host';
    room.hostId = newHost.playerId;
    room.lastActivityAt = Date.now();

    this.broadcastRoomState(room);
    if (room.visibility === 'public') {
      this.broadcastLobbyRooms();
    }
    this.emitSystemChat(
      room,
      `${oldHostName} disconnected — ${newHost.nickname} is now the host.`,
    );
  }

  private evictDisconnectedUnseatedForCapacity(
    room: RoomRecord,
    now: number = Date.now(),
  ): boolean {
    if (room.members.size < MAX_MEMBERS_PER_ROOM) {
      return false;
    }

    const candidates: MemberState[] = [];
    for (const member of room.members.values()) {
      if (member.connected || member.seat !== null || member.disconnectedAt === null) {
        continue;
      }
      if (
        member.playerId === room.hostId &&
        now - member.disconnectedAt < this.disconnectedMemberTtlMs
      ) {
        continue;
      }
      candidates.push(member);
    }

    if (candidates.length === 0) {
      return false;
    }

    // Evict non-hosts before an expired unseated host; oldest disconnectedAt first
    candidates.sort((a, b) => {
      const aHost = a.playerId === room.hostId ? 1 : 0;
      const bHost = b.playerId === room.hostId ? 1 : 0;
      if (aHost !== bHost) return aHost - bHost;
      return (a.disconnectedAt ?? 0) - (b.disconnectedAt ?? 0);
    });

    let evictedAny = false;
    for (const candidate of candidates) {
      if (room.members.size < MAX_MEMBERS_PER_ROOM) {
        break;
      }
      if (candidate.connection) {
        this.socketMembership.delete(candidate.connection.id);
      }
      room.tokenToPlayerId.delete(candidate.sessionToken);
      room.members.delete(candidate.playerId);
      evictedAny = true;

      if (candidate.playerId === room.hostId) {
        this.clearHostTransferTimer(room);
        const nextHost =
          this.findFirstConnectedMember(room) ?? room.members.values().next().value;
        if (nextHost) {
          room.hostId = nextHost.playerId;
        }
      }
    }

    return evictedAny;
  }

  private applyBotDeclarerTransfer(
    room: RoomRecord,
    game: GameState,
  ): { game: GameState; handoffFrom: Seat | null; handoffTo: Seat | null } {
    const preTransferDeclarer = game.contract?.declarer ?? null;
    const nextGame = transferBotDeclarerToHuman(game, room.seats);
    const postTransferDeclarer = nextGame.contract?.declarer ?? null;
    if (
      preTransferDeclarer !== null &&
      postTransferDeclarer !== null &&
      preTransferDeclarer !== postTransferDeclarer
    ) {
      return {
        game: nextGame,
        handoffFrom: preTransferDeclarer,
        handoffTo: postTransferDeclarer,
      };
    }
    return { game: nextGame, handoffFrom: null, handoffTo: null };
  }

  private emitDeclarerHandoffChat(
    room: RoomRecord,
    handoffFrom: Seat | null,
    handoffTo: Seat | null,
  ): void {
    if (handoffFrom && handoffTo) {
      const humanName = room.seats[handoffTo].nickname ?? SEAT_LABELS[handoffTo];
      this.emitSystemChat(
        room,
        `${humanName} (${SEAT_LABELS[handoffTo]}) took over as declarer from partner Bot (${SEAT_LABELS[handoffFrom]}).`,
      );
    }
  }

  // ==========================================================================
  // Helpers & Broadcasts
  // ==========================================================================

  private closeRoom(roomCode: string): void {
    const room = this.rooms.get(roomCode);
    if (!room) {
      return;
    }

    this.clearRoomTimer(room);
    this.clearHostTransferTimer(room);

    for (const member of room.members.values()) {
      if (member.connection) {
        this.socketMembership.delete(member.connection.id);
      }
    }

    this.rooms.delete(roomCode);
  }

  private generateUniqueRoomCode(): string {
    for (let attempt = 0; attempt < 1000; attempt++) {
      const bytes = crypto.randomBytes(ROOM_CODE_LENGTH);
      let code = '';
      for (let i = 0; i < ROOM_CODE_LENGTH; i++) {
        code += ROOM_CODE_ALPHABET[bytes[i]! & 31]!;
      }
      if (!this.rooms.has(code)) {
        return code;
      }
    }
    throw new Error('Unable to generate unique room code');
  }

  private requireRoomMember(
    conn: ClientConnection,
  ): { room: RoomRecord; member: MemberState } | null {
    const membership = this.socketMembership.get(conn.id);
    if (!membership) {
      this.sendError(conn, 'NOT_IN_ROOM', 'You are not currently in a room.');
      return null;
    }

    const room = this.rooms.get(membership.roomCode);
    if (!room) {
      this.socketMembership.delete(conn.id);
      this.sendError(conn, 'ROOM_NOT_FOUND', 'Room no longer exists.');
      return null;
    }

    const member = room.members.get(membership.playerId);
    if (!member) {
      this.socketMembership.delete(conn.id);
      this.sendError(conn, 'NOT_IN_ROOM', 'You are no longer a member of this room.');
      return null;
    }

    return { room, member };
  }

  private requireHost(
    conn: ClientConnection,
  ): { room: RoomRecord; member: MemberState } | null {
    const ctx = this.requireRoomMember(conn);
    if (!ctx) return null;

    if (ctx.member.playerId !== ctx.room.hostId) {
      this.sendError(conn, 'NOT_HOST', 'Only the room host can perform this action.');
      return null;
    }

    return ctx;
  }

  private findFirstConnectedMember(room: RoomRecord): MemberState | undefined {
    for (const member of room.members.values()) {
      if (member.connected) {
        return member;
      }
    }
    return undefined;
  }

  private buildRoomSummary(room: RoomRecord): RoomSummary {
    let humanCount = 0;
    let botCount = 0;
    let openSeats = 0;

    for (const seat of SEATS) {
      const type = room.seats[seat].type;
      if (type === 'human') humanCount++;
      else if (type === 'bot') botCount++;
      else openSeats++;
    }

    const host = room.members.get(room.hostId);

    return {
      code: room.code,
      hostNickname: host ? host.nickname : 'Host',
      mode: room.mode,
      level: room.level,
      visibility: room.visibility,
      status: room.status,
      humanCount,
      botCount,
      openSeats,
      seatsLocked: room.seatsLocked,
      createdAt: room.createdAt,
    };
  }

  private buildRoomSnapshot(room: RoomRecord, viewer: MemberState): RoomSnapshot {
    const members: RoomMember[] = [];
    for (const m of room.members.values()) {
      members.push({
        playerId: m.playerId,
        nickname: m.nickname,
        seat: m.seat,
        connected: m.connected,
        isHost: m.playerId === room.hostId,
      });
    }

    return {
      code: room.code,
      visibility: room.visibility,
      mode: room.mode,
      level: room.level,
      status: room.status,
      hostId: room.hostId,
      seatsLocked: room.seatsLocked,
      allowFreeChat: room.allowFreeChat,
      seats: {
        N: { ...room.seats.N },
        E: { ...room.seats.E },
        S: { ...room.seats.S },
        W: { ...room.seats.W },
      },
      members,
      yourPlayerId: viewer.playerId,
      yourSeat: viewer.seat,
      sessionScore: { ...room.sessionScore },
      createdAt: room.createdAt,
    };
  }

  private broadcastRoomState(room: RoomRecord): void {
    for (const member of room.members.values()) {
      if (member.connected && member.connection) {
        this.safeSend(member.connection, {
          type: 'ROOM_STATE',
          room: this.buildRoomSnapshot(room, member),
        });
      }
    }
  }

  /**
   * Sends a tailored, fair-information SanitizedGameView individually to each member.
   * NEVER broadcasts raw GameState or another player's hidden hand.
   */
  private broadcastGameViews(room: RoomRecord): void {
    if (!room.game) {
      return;
    }

    for (const member of room.members.values()) {
      if (member.connected && member.connection) {
        this.safeSend(member.connection, {
          type: 'GAME_VIEW',
          view: sanitizeViewForSeat(room.game, member.seat),
        });
      }
    }
  }

  private broadcastToRoom(room: RoomRecord, message: ServerMessage): void {
    for (const member of room.members.values()) {
      if (member.connected && member.connection) {
        this.safeSend(member.connection, message);
      }
    }
  }

  private broadcastChatMessage(room: RoomRecord, chatMessage: ChatMessage): void {
    room.chatHistory.push(chatMessage);
    if (room.chatHistory.length > MAX_CHAT_HISTORY) {
      room.chatHistory.splice(0, room.chatHistory.length - MAX_CHAT_HISTORY);
    }
    this.broadcastToRoom(room, { type: 'CHAT_MESSAGE', message: chatMessage });
  }

  private replayChatHistory(conn: ClientConnection, room: RoomRecord): void {
    for (const message of room.chatHistory) {
      this.safeSend(conn, { type: 'CHAT_MESSAGE', message });
    }
  }

  private emitSystemChat(room: RoomRecord, text: string): void {
    const chatMessage: ChatMessage = {
      id: crypto.randomUUID(),
      roomCode: room.code,
      senderId: 'system',
      senderNickname: 'Table',
      senderSeat: null,
      kind: 'system',
      text,
      timestamp: Date.now(),
    };
    this.broadcastChatMessage(room, chatMessage);
  }

  private finalizeScoredHand(room: RoomRecord): boolean {
    const score = room.game?.score;
    if (!room.game || room.game.phase !== 'scored' || !score) {
      return false;
    }

    if (!room.isReplayHand && !room.scoredCurrentHand) {
      room.sessionScore = {
        ns: room.sessionScore.ns + score.nsDelta,
        ew: room.sessionScore.ew + score.ewDelta,
        handsPlayed: room.sessionScore.handsPlayed + 1,
      };
      room.scoredCurrentHand = true;
      this.broadcastRoomState(room);
    }

    return true;
  }

  private announceHandScored(room: RoomRecord): void {
    const score = room.game?.score;
    if (!score) {
      return;
    }

    const contractLabel = formatContractLabel(score);
    const declarerLabel = SEAT_LABELS[score.contract.declarer];
    if (score.made) {
      const extra = score.overtricks > 0 ? ` (+${score.overtricks})` : '';
      this.emitSystemChat(
        room,
        `Hand scored: ${contractLabel} by ${declarerLabel} made${extra} — +${score.declarerPoints} pts to ${score.declarerSide}.`,
      );
    } else {
      const defendingSide = score.declarerSide === 'NS' ? 'EW' : 'NS';
      const defenderPoints =
        defendingSide === 'NS' ? score.nsDelta : score.ewDelta;
      this.emitSystemChat(
        room,
        `Hand scored: ${contractLabel} by ${declarerLabel} down ${score.undertricks} — +${defenderPoints} pts to ${defendingSide}.`,
      );
    }
  }

  private broadcastLobbyRooms(): void {
    if (this.lobbySubscribers.size === 0) {
      return;
    }

    const rooms = this.getPublicRoomSummaries();
    const message: ServerMessage = { type: 'LOBBY_ROOMS', rooms };

    for (const [id, conn] of this.lobbySubscribers.entries()) {
      if (!conn.isOpen()) {
        this.lobbySubscribers.delete(id);
        continue;
      }
      this.safeSend(conn, message);
    }
  }

  private sendError(conn: ClientConnection, code: string, message: string): void {
    this.safeSend(conn, { type: 'ERROR', code, message });
  }

  private safeSend(conn: ClientConnection, message: ServerMessage): void {
    if (!conn.isOpen()) {
      return;
    }
    try {
      conn.send(message);
    } catch {
      // Ignore transient write errors; socket close event handles cleanup
    }
  }
}
