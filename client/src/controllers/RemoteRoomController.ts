import {
  ServerMessageSchema,
  type BidValue,
  type Card,
  type ChatMessage,
  type ClientMessage,
  type CompletedTrick,
  type GameMode,
  type HandzLevel,
  type QuickPhraseId,
  type RoomSnapshot,
  type RoomSummary,
  type RoomVisibility,
  type SanitizedGameView,
  type Seat,
  type Strain,
} from '@handz/shared';
import type { HandHistoryEntry } from '../components/table/tableUtils';
import { getSanitizedNickname, useAppStore } from '../store/useAppStore';
import type { ConnectionStatus, ControllerToast, GameController } from './types';

export interface RemoteRoomSnapshot {
  connectionStatus: ConnectionStatus;
  lobbyRooms: RoomSummary[];
  room: RoomSnapshot | null;
  view: SanitizedGameView | null;
  handHistory: HandHistoryEntry[];
  chatMessages: ChatMessage[];
  unreadChatCount: number;
  errorToast: ControllerToast | null;
  kickedReason: string | null;
  roomError: { code: string; message: string } | null;
  isJoining: boolean;
  isTrickPaused: boolean;
}

interface PendingCreate {
  resolve: (roomCode: string) => void;
  reject: (err: Error) => void;
  timer: ReturnType<typeof setTimeout>;
}

type PendingRoomBootstrap =
  | { type: 'JOIN_ROOM'; roomCode: string; nickname: string }
  | { type: 'RECONNECT_ROOM'; roomCode: string; sessionToken: string };

const MAX_CHAT_HISTORY = 120;
const JOIN_TIMEOUT_MS = 10_000;

function getDefaultWsUrl(): string {
  if (typeof window === 'undefined') {
    return 'ws://localhost:8080/ws';
  }
  const protocol = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
  return `${protocol}//${window.location.host}/ws`;
}

function normalizeCode(code: string): string {
  return code.trim().toUpperCase();
}

/**
 * Auto-reconnecting WebSocket controller for Handz live multiplayer rooms and
 * the Open Tables public lobby. Validates every inbound frame with Zod.
 */
export class RemoteRoomController implements GameController {
  private readonly wsUrl: string;
  private ws: WebSocket | null = null;
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  private joinTimer: ReturnType<typeof setTimeout> | null = null;
  private toastTimer: ReturnType<typeof setTimeout> | null = null;
  private trickPauseTimer: ReturnType<typeof setTimeout> | null = null;
  private pausedTrick: CompletedTrick | null = null;
  private reconnectAttempt = 0;
  private disposed = false;

  private connectionStatus: ConnectionStatus = 'disconnected';
  private lobbyRooms: RoomSummary[] = [];
  private room: RoomSnapshot | null = null;
  private view: SanitizedGameView | null = null;
  private handHistory: HandHistoryEntry[] = [];
  private recordedDealKeys = new Set<string>();
  private chatMessages: ChatMessage[] = [];
  private unreadChatCount = 0;
  private chatOpen = false;
  private errorToast: ControllerToast | null = null;
  private toastCounter = 0;
  private kickedReason: string | null = null;
  private roomError: { code: string; message: string } | null = null;
  private isJoining = false;

  private lobbySubscribed = false;
  private activeRoomCode: string | null = null;
  private pendingRoomBootstrap: PendingRoomBootstrap | null = null;
  private reconnectFallback: { roomCode: string; nickname: string } | null = null;
  private outboundQueue: ClientMessage[] = [];
  private pendingCreate: PendingCreate | null = null;

  private listeners = new Set<() => void>();
  private snapshot: RemoteRoomSnapshot;

  constructor(wsUrl?: string) {
    this.wsUrl = wsUrl ?? getDefaultWsUrl();
    this.snapshot = this.buildSnapshot();
  }

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };

  getSnapshot = (): RemoteRoomSnapshot => {
    return this.snapshot;
  };

  // ---------------------------------------------------------------------------
  // Connection Management
  // ---------------------------------------------------------------------------

  connect(): void {
    if (this.disposed) return;
    if (
      this.ws &&
      (this.ws.readyState === WebSocket.OPEN ||
        this.ws.readyState === WebSocket.CONNECTING)
    ) {
      return;
    }

    this.clearReconnectTimer();
    this.connectionStatus =
      this.reconnectAttempt > 0 ? 'reconnecting' : 'connecting';
    this.emit();

    let socket: WebSocket;
    try {
      socket = new WebSocket(this.wsUrl);
    } catch {
      this.scheduleReconnect();
      return;
    }

    this.ws = socket;

    socket.onopen = () => {
      if (this.disposed || this.ws !== socket) return;
      this.reconnectAttempt = 0;
      this.connectionStatus = 'connected';
      this.emit();

      if (this.lobbySubscribed) {
        this.sendImmediate({ type: 'SUBSCRIBE_LOBBY' });
      }

      // If we have an active room and nothing queued to create/join it, auto-reconnect
      const hasRoomBootstrapQueued = this.outboundQueue.some(
        (m) =>
          m.type === 'CREATE_ROOM' ||
          m.type === 'JOIN_ROOM' ||
          m.type === 'RECONNECT_ROOM',
      );
      if (this.activeRoomCode && !hasRoomBootstrapQueued) {
        if (
          this.pendingRoomBootstrap &&
          this.pendingRoomBootstrap.roomCode === this.activeRoomCode
        ) {
          this.sendImmediate(this.pendingRoomBootstrap);
        } else {
          const token = useAppStore.getState().getSessionToken(this.activeRoomCode);
          if (token) {
            this.sendImmediate({
              type: 'RECONNECT_ROOM',
              roomCode: this.activeRoomCode,
              sessionToken: token,
            });
          }
        }
      }

      const queued = this.outboundQueue.splice(0, this.outboundQueue.length);
      for (const msg of queued) {
        this.sendImmediate(msg);
      }
    };

    socket.onmessage = (event: MessageEvent) => {
      if (this.disposed || this.ws !== socket) return;
      this.handleRawMessage(event.data);
    };

    socket.onerror = () => {
      // onclose will handle transition & reconnect
    };

    socket.onclose = () => {
      if (this.ws === socket) {
        this.ws = null;
      }
      if (this.disposed) return;

      const shouldReconnect =
        this.lobbySubscribed ||
        this.activeRoomCode !== null ||
        this.outboundQueue.length > 0 ||
        this.pendingCreate !== null;

      if (shouldReconnect) {
        this.scheduleReconnect();
      } else {
        this.connectionStatus = 'disconnected';
        this.emit();
      }
    };
  }

  // ---------------------------------------------------------------------------
  // Lobby & Room Lifecycle
  // ---------------------------------------------------------------------------

  subscribeLobby = (): void => {
    this.lobbySubscribed = true;
    if (this.ws && this.ws.readyState === WebSocket.OPEN) {
      this.sendImmediate({ type: 'SUBSCRIBE_LOBBY' });
    } else {
      this.connect();
    }
  };

  unsubscribeLobby = (): void => {
    this.lobbySubscribed = false;
    if (this.ws && this.ws.readyState === WebSocket.OPEN) {
      this.sendImmediate({ type: 'UNSUBSCRIBE_LOBBY' });
    }
  };

  async fetchLobbyRoomsHttp(): Promise<RoomSummary[]> {
    try {
      const response = await fetch('/api/rooms');
      if (!response.ok) return this.lobbyRooms;
      const data: unknown = await response.json();
      if (
        data &&
        typeof data === 'object' &&
        'rooms' in data &&
        Array.isArray((data as { rooms: unknown }).rooms)
      ) {
        const parsed = ServerMessageSchema.safeParse({
          type: 'LOBBY_ROOMS',
          rooms: (data as { rooms: unknown }).rooms,
        });
        if (parsed.success && parsed.data.type === 'LOBBY_ROOMS') {
          this.lobbyRooms = parsed.data.rooms;
          this.emit();
          return parsed.data.rooms;
        }
      }
    } catch {
      // Silently rely on WebSocket lobby stream
    }
    return this.lobbyRooms;
  }

  createRoom = (
    nickname: string,
    mode: GameMode,
    visibility: RoomVisibility,
    level?: HandzLevel,
  ): Promise<string> => {
    const cleanNick = getSanitizedNickname(nickname);
    this.clearJoinTimer();
    this.pendingRoomBootstrap = null;
    this.kickedReason = null;
    this.roomError = null;
    this.resetRoomStateForSwitch();
    this.activeRoomCode = null;
    this.reconnectFallback = null;
    this.isJoining = true;
    this.emit();

    if (this.pendingCreate) {
      clearTimeout(this.pendingCreate.timer);
      this.pendingCreate.reject(new Error('Superseded by new room creation'));
      this.pendingCreate = null;
    }

    return new Promise<string>((resolve, reject) => {
      const timer = setTimeout(() => {
        if (this.pendingCreate?.resolve === resolve) {
          this.pendingCreate = null;
          this.isJoining = false;
          this.emit();
          reject(new Error('Timed out creating room. Check your connection.'));
        }
      }, 10000);

      this.pendingCreate = { resolve, reject, timer };
      this.enqueueBootstrap({
        type: 'CREATE_ROOM',
        nickname: cleanNick,
        mode,
        level,
        visibility,
      });
    });
  };

  /**
   * Smart entry into a room by code:
   * - If already connected to this exact room, no-op.
   * - If a saved sessionToken exists in sessionStorage, sends RECONNECT_ROOM
   *   and automatically falls back to JOIN_ROOM if the token is stale.
   * - Otherwise sends JOIN_ROOM.
   */
  enterRoom = (rawRoomCode: string, nickname: string): void => {
    const roomCode = normalizeCode(rawRoomCode);
    const cleanNick = getSanitizedNickname(nickname);
    if (!roomCode) return;

    if (
      this.room?.code === roomCode &&
      this.ws &&
      this.ws.readyState === WebSocket.OPEN
    ) {
      return;
    }

    this.kickedReason = null;
    this.roomError = null;
    this.isJoining = true;

    if (this.activeRoomCode !== roomCode) {
      this.resetRoomStateForSwitch();
    } else {
      this.clearPausedTrick();
    }
    this.activeRoomCode = roomCode;

    const savedToken = useAppStore.getState().getSessionToken(roomCode);
    let bootstrap: PendingRoomBootstrap;
    if (savedToken) {
      this.reconnectFallback = this.room
        ? null
        : { roomCode, nickname: cleanNick };
      bootstrap = {
        type: 'RECONNECT_ROOM',
        roomCode,
        sessionToken: savedToken,
      };
    } else {
      this.reconnectFallback = null;
      bootstrap = {
        type: 'JOIN_ROOM',
        roomCode,
        nickname: cleanNick,
      };
    }

    this.pendingRoomBootstrap = bootstrap;
    this.emit();

    if (!this.room) {
      this.startJoinTimer(roomCode);
    }
    this.enqueueBootstrap(bootstrap);
  };

  joinRoom = (rawRoomCode: string, nickname: string): void => {
    const roomCode = normalizeCode(rawRoomCode);
    const cleanNick = getSanitizedNickname(nickname);
    if (!roomCode) return;
    if (this.activeRoomCode !== roomCode) {
      this.resetRoomStateForSwitch();
    } else {
      this.clearPausedTrick();
    }
    this.kickedReason = null;
    this.roomError = null;
    this.isJoining = true;
    this.activeRoomCode = roomCode;
    this.reconnectFallback = null;
    const bootstrap: PendingRoomBootstrap = {
      type: 'JOIN_ROOM',
      roomCode,
      nickname: cleanNick,
    };
    this.pendingRoomBootstrap = bootstrap;
    this.emit();

    if (!this.room) {
      this.startJoinTimer(roomCode);
    }
    this.enqueueBootstrap(bootstrap);
  };

  reconnectRoom = (rawRoomCode: string, sessionToken: string): void => {
    const roomCode = normalizeCode(rawRoomCode);
    if (!roomCode || !sessionToken) return;
    if (this.activeRoomCode !== roomCode) {
      this.resetRoomStateForSwitch();
    } else {
      this.clearPausedTrick();
    }
    this.kickedReason = null;
    this.roomError = null;
    this.isJoining = true;
    this.activeRoomCode = roomCode;
    this.reconnectFallback = null;
    const bootstrap: PendingRoomBootstrap = {
      type: 'RECONNECT_ROOM',
      roomCode,
      sessionToken,
    };
    this.pendingRoomBootstrap = bootstrap;
    this.emit();

    if (!this.room) {
      this.startJoinTimer(roomCode);
    }
    this.enqueueBootstrap(bootstrap);
  };

  isAttachedToRoom = (rawRoomCode: string): boolean => {
    const code = normalizeCode(rawRoomCode);
    if (!code) return false;
    return this.activeRoomCode === code || this.room?.code === code;
  };

  leaveRoom = (): void => {
    const prevCode = this.room?.code ?? this.activeRoomCode;
    if (this.ws && this.ws.readyState === WebSocket.OPEN && prevCode) {
      this.sendImmediate({ type: 'LEAVE_ROOM' });
    }
    if (prevCode) {
      useAppStore.getState().clearSessionToken(prevCode);
    }
    this.outboundQueue = this.outboundQueue.filter(
      (m) => m.type === 'SUBSCRIBE_LOBBY' || m.type === 'UNSUBSCRIBE_LOBBY',
    );
    this.clearJoinTimer();
    this.activeRoomCode = null;
    this.pendingRoomBootstrap = null;
    this.reconnectFallback = null;
    this.room = null;
    this.view = null;
    this.clearPausedTrick();
    this.handHistory = [];
    this.recordedDealKeys.clear();
    this.chatMessages = [];
    this.unreadChatCount = 0;
    this.kickedReason = null;
    this.roomError = null;
    this.isJoining = false;
    this.emit();
  };

  // ---------------------------------------------------------------------------
  // Lobby & Room Seat / Host Controls
  // ---------------------------------------------------------------------------

  takeSeat = (seat: Seat): void => {
    this.send({ type: 'TAKE_SEAT', seat });
  };

  leaveSeat = (): void => {
    this.send({ type: 'LEAVE_SEAT' });
  };

  setSeatBot = (seat: Seat, enabled: boolean): void => {
    this.send({ type: 'SET_SEAT_BOT', seat, enabled });
  };

  kickPlayer = (playerId: string): void => {
    this.send({ type: 'KICK_PLAYER', playerId });
  };

  lockSeats = (locked: boolean): void => {
    this.send({ type: 'LOCK_SEATS', locked });
  };

  updateRoomSettings = (settings: {
    mode?: GameMode;
    level?: HandzLevel;
    visibility?: RoomVisibility;
    allowFreeChat?: boolean;
  }): void => {
    this.send({
      type: 'UPDATE_ROOM_SETTINGS',
      ...settings,
    });
  };

  startGame = (): void => {
    this.send({ type: 'START_GAME' });
  };

  returnToLobby = (): void => {
    this.send({ type: 'RETURN_TO_LOBBY' });
  };

  // ---------------------------------------------------------------------------
  // GameController Actions
  // ---------------------------------------------------------------------------

  makeBid = (bid: BidValue): void => {
    this.send({ type: 'MAKE_BID', bid });
  };

  chooseStrain = (strain: Strain): void => {
    this.send({ type: 'CHOOSE_STRAIN', strain });
  };

  playCard = (card: Card): void => {
    this.clearPausedTrick();
    this.send({ type: 'PLAY_CARD', card });
  };

  claimTricks = (): void => {
    this.clearPausedTrick();
    this.send({ type: 'CLAIM_TRICKS' });
  };

  skipTrickPause = (): void => {
    if (!this.pausedTrick) return;
    this.clearPausedTrick();
    this.emit();
  };

  nextHand = (): void => {
    this.send({ type: 'NEXT_HAND' });
  };

  replayHand = (): void => {
    this.send({ type: 'REPLAY_HAND' });
  };

  sendChat = (text: string): void => {
    const trimmed = text.trim().slice(0, 200);
    if (!trimmed) return;
    this.send({ type: 'SEND_CHAT', text: trimmed });
  };

  sendQuickPhrase = (phraseId: QuickPhraseId): void => {
    this.send({ type: 'SEND_QUICK_PHRASE', phraseId });
  };

  setChatOpen = (open: boolean): void => {
    this.chatOpen = open;
    if (open && this.unreadChatCount > 0) {
      this.unreadChatCount = 0;
      this.emit();
    }
  };

  clearKicked = (): void => {
    if (this.kickedReason === null) return;
    this.kickedReason = null;
    this.emit();
  };

  clearRoomError = (): void => {
    if (this.roomError === null) return;
    this.roomError = null;
    this.emit();
  };

  clearErrorToast = (): void => {
    this.clearToastTimer();
    this.errorToast = null;
    this.emit();
  };

  dispose = (): void => {
    this.disposed = true;
    this.clearReconnectTimer();
    this.clearJoinTimer();
    this.clearToastTimer();
    this.clearPausedTrick();
    this.pendingRoomBootstrap = null;
    if (this.pendingCreate) {
      clearTimeout(this.pendingCreate.timer);
      this.pendingCreate.reject(new Error('Controller disposed'));
      this.pendingCreate = null;
    }
    if (this.ws) {
      try {
        this.ws.close();
      } catch {
        // Ignore close errors
      }
      this.ws = null;
    }
    this.connectionStatus = 'disconnected';
    this.listeners.clear();
  };

  // ---------------------------------------------------------------------------
  // Internal WebSocket Helpers
  // ---------------------------------------------------------------------------

  private send(msg: ClientMessage): void {
    if (this.disposed) return;
    if (this.ws && this.ws.readyState === WebSocket.OPEN) {
      this.sendImmediate(msg);
      return;
    }
    this.outboundQueue.push(msg);
    this.connect();
  }

  private sendImmediate(msg: ClientMessage): void {
    if (!this.ws || this.ws.readyState !== WebSocket.OPEN) return;
    try {
      this.ws.send(JSON.stringify(msg));
    } catch {
      this.outboundQueue.push(msg);
    }
  }

  private maybeRecordRemoteHandHistory(view: SanitizedGameView): void {
    if (view.phase !== 'scored' || !view.score || !view.allHands) return;
    const seed = view.seed ?? 0;
    const key = `${view.dealNumber}:${seed}`;
    if (this.recordedDealKeys.has(key)) return;
    this.recordedDealKeys.add(key);

    const entry: HandHistoryEntry = {
      id: `remote-${this.activeRoomCode ?? 'room'}-${view.dealNumber}-${seed}-${this.handHistory.length + 1}`,
      dealNumber: view.dealNumber,
      seed,
      mode: view.mode,
      level: view.level,
      dealer: view.dealer,
      auction: view.auction.map((e) => ({ ...e })),
      score: {
        ...view.score,
        contract: { ...view.score.contract },
        breakdown: view.score.breakdown.map((b) => ({ ...b })),
      },
      allHands: {
        N: view.allHands.N.map((c) => ({ suit: c.suit, rank: c.rank })),
        E: view.allHands.E.map((c) => ({ suit: c.suit, rank: c.rank })),
        S: view.allHands.S.map((c) => ({ suit: c.suit, rank: c.rank })),
        W: view.allHands.W.map((c) => ({ suit: c.suit, rank: c.rank })),
      },
      completedTricks: (view.completedTricks ?? []).map((t) => ({
        ...t,
        plays: t.plays.map((p) => ({
          seat: p.seat,
          card: { suit: p.card.suit, rank: p.card.rank },
        })),
      })),
    };
    this.handHistory = [...this.handHistory, entry];
  }

  private handleRawMessage(raw: unknown): void {
    if (typeof raw !== 'string') return;
    let json: unknown;
    try {
      json = JSON.parse(raw);
    } catch {
      return;
    }

    const parsed = ServerMessageSchema.safeParse(json);
    if (!parsed.success) {
      return;
    }

    const msg = parsed.data;
    switch (msg.type) {
      case 'SESSION_READY': {
        const code = normalizeCode(msg.roomCode);
        if (this.activeRoomCode && this.activeRoomCode !== code) {
          this.resetRoomStateForSwitch();
        }
        this.activeRoomCode = code;
        this.pendingRoomBootstrap = null;
        this.reconnectFallback = null;
        this.clearJoinTimer();
        this.roomError = null;
        this.isJoining = false;
        useAppStore.getState().setSessionToken(code, msg.sessionToken);

        if (this.pendingCreate) {
          clearTimeout(this.pendingCreate.timer);
          const { resolve } = this.pendingCreate;
          this.pendingCreate = null;
          resolve(code);
        }
        this.emit();
        break;
      }

      case 'LOBBY_ROOMS': {
        this.lobbyRooms = msg.rooms;
        this.emit();
        break;
      }

      case 'ROOM_STATE': {
        const code = normalizeCode(msg.room.code);
        if (this.activeRoomCode && this.activeRoomCode !== code) {
          this.resetRoomStateForSwitch();
        }
        this.activeRoomCode = code;
        this.pendingRoomBootstrap = null;
        this.reconnectFallback = null;
        this.clearJoinTimer();
        this.roomError = null;
        this.isJoining = false;
        this.room = msg.room;
        if (msg.room.status === 'waiting') {
          this.view = null;
          this.clearPausedTrick();
        }
        this.emit();
        break;
      }

      case 'GAME_VIEW': {
        const prevView = this.view;
        const nextView = msg.view;
        const sameDeal =
          prevView !== null &&
          prevView.dealNumber === nextView.dealNumber &&
          prevView.dealer === nextView.dealer &&
          (prevView.seed === null ||
            nextView.seed === null ||
            prevView.seed === nextView.seed);
        const trickJustCompleted =
          sameDeal &&
          nextView.completedTricksCount === prevView.completedTricksCount + 1 &&
          nextView.currentTrick.length === 0 &&
          nextView.lastTrick !== null;
        const tricksRewound =
          prevView !== null &&
          nextView.completedTricksCount < prevView.completedTricksCount;

        // Detect passed-out redeal during bidding
        if (
          prevView !== null &&
          prevView.phase === 'bidding' &&
          nextView.phase === 'bidding' &&
          nextView.dealNumber > prevView.dealNumber &&
          nextView.auction.length === 0
        ) {
          this.showErrorToast(
            `Everyone passed — dealing hand #${nextView.dealNumber}`,
            'info',
          );
        } else if (
          prevView !== null &&
          sameDeal &&
          !prevView.factSheetsFlipped &&
          nextView.factSheetsFlipped
        ) {
          this.showErrorToast(
            'Trick 1 complete — Fact Sheets flipped hidden!',
            'info',
          );
        }

        this.view = nextView;
        this.isJoining = false;

        this.maybeRecordRemoteHandHistory(nextView);

        if (trickJustCompleted && nextView.lastTrick) {
          this.clearPausedTrick();
          this.pausedTrick = nextView.lastTrick;
          const speed = useAppStore.getState().prefs.animationSpeed;
          const pauseMs =
            speed === 'turbo' ? 160 : speed === 'fast' ? 450 : 1150;
          this.trickPauseTimer = setTimeout(() => {
            this.trickPauseTimer = null;
            if (this.disposed) return;
            this.pausedTrick = null;
            this.emit();
          }, pauseMs);
        } else if (
          nextView.currentTrick.length > 0 ||
          !sameDeal ||
          tricksRewound ||
          nextView.phase === 'bidding' ||
          nextView.phase === 'choose_strain' ||
          nextView.phase === 'scored'
        ) {
          this.clearPausedTrick();
        }

        this.emit();
        break;
      }

      case 'CHAT_MESSAGE': {
        if (this.chatMessages.some((m) => m.id === msg.message.id)) {
          break;
        }
        const nextMessages = [...this.chatMessages, msg.message];
        this.chatMessages =
          nextMessages.length > MAX_CHAT_HISTORY
            ? nextMessages.slice(nextMessages.length - MAX_CHAT_HISTORY)
            : nextMessages;

        const isOwn =
          this.room !== null && msg.message.senderId === this.room.yourPlayerId;
        const isSystem = msg.message.kind === 'system';
        if (!this.chatOpen && !isOwn && !isSystem) {
          this.unreadChatCount += 1;
        }
        this.emit();
        break;
      }

      case 'KICKED': {
        const code = normalizeCode(msg.roomCode);
        useAppStore.getState().clearSessionToken(code);
        this.clearJoinTimer();
        this.activeRoomCode = null;
        this.pendingRoomBootstrap = null;
        this.reconnectFallback = null;
        this.room = null;
        this.view = null;
        this.clearPausedTrick();
        this.handHistory = [];
        this.recordedDealKeys.clear();
        this.chatMessages = [];
        this.unreadChatCount = 0;
        this.isJoining = false;
        this.kickedReason = msg.reason || 'You were removed from the table by the host.';
        this.showErrorToast(this.kickedReason, 'error');
        this.emit();
        break;
      }

      case 'ERROR': {
        // If RECONNECT_ROOM failed due to stale token (but room still exists),
        // seamlessly fall back to JOIN_ROOM once.
        if (
          this.reconnectFallback &&
          msg.code !== 'ROOM_NOT_FOUND' &&
          msg.code !== 'ROOM_FULL' &&
          !this.room
        ) {
          const fallback = this.reconnectFallback;
          this.reconnectFallback = null;
          useAppStore.getState().clearSessionToken(fallback.roomCode);
          const bootstrap: PendingRoomBootstrap = {
            type: 'JOIN_ROOM',
            roomCode: fallback.roomCode,
            nickname: fallback.nickname,
          };
          this.pendingRoomBootstrap = bootstrap;
          this.startJoinTimer(fallback.roomCode);
          this.enqueueBootstrap(bootstrap);
          return;
        }

        this.clearJoinTimer();
        this.pendingRoomBootstrap = null;
        this.isJoining = false;
        if (this.pendingCreate) {
          clearTimeout(this.pendingCreate.timer);
          const { reject } = this.pendingCreate;
          this.pendingCreate = null;
          reject(new Error(msg.message));
        }

        const isTerminalRoomError =
          msg.code === 'ROOM_NOT_FOUND' ||
          (msg.code === 'INVALID_SESSION' && this.reconnectFallback === null) ||
          (msg.code === 'ROOM_FULL' && !this.room);

        if (isTerminalRoomError) {
          const codeToClear = this.room?.code ?? this.activeRoomCode;
          if (codeToClear) {
            useAppStore.getState().clearSessionToken(codeToClear);
          }
          if (this.activeRoomCode && this.activeRoomCode !== codeToClear) {
            useAppStore.getState().clearSessionToken(this.activeRoomCode);
          }
          this.outboundQueue = this.outboundQueue.filter(
            (m) => m.type === 'SUBSCRIBE_LOBBY' || m.type === 'UNSUBSCRIBE_LOBBY',
          );
          this.clearReconnectTimer();
          this.room = null;
          this.view = null;
          this.activeRoomCode = null;
          this.pendingRoomBootstrap = null;
          this.reconnectFallback = null;
          this.clearPausedTrick();
          this.isJoining = false;
          this.roomError = { code: msg.code, message: msg.message };
        }

        this.showErrorToast(msg.message, 'error');
        this.emit();
        break;
      }
    }
  }

  private scheduleReconnect(): void {
    this.clearReconnectTimer();
    if (this.disposed) return;

    this.connectionStatus = 'reconnecting';
    this.emit();

    const delayMs = Math.min(8000, 500 * Math.pow(2, this.reconnectAttempt));
    this.reconnectAttempt += 1;
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null;
      if (!this.disposed) {
        this.connect();
      }
    }, delayMs);
  }

  private showErrorToast(
    message: string,
    tone: ControllerToast['tone'] = 'error',
  ): void {
    this.toastCounter += 1;
    this.errorToast = {
      id: `remote-toast-${this.toastCounter}`,
      message,
      tone,
    };
    this.clearToastTimer();
    this.toastTimer = setTimeout(() => {
      this.toastTimer = null;
      if (this.disposed) return;
      this.errorToast = null;
      this.emit();
    }, tone === 'info' ? 3500 : 4500);
  }

  private resetRoomStateForSwitch(): void {
    this.room = null;
    this.view = null;
    this.clearPausedTrick();
    this.chatMessages = [];
    this.unreadChatCount = 0;
    this.handHistory = [];
    this.recordedDealKeys.clear();
    this.outboundQueue = this.outboundQueue.filter(
      (m) => m.type === 'SUBSCRIBE_LOBBY' || m.type === 'UNSUBSCRIBE_LOBBY',
    );
  }

  private enqueueBootstrap(
    msg: Extract<
      ClientMessage,
      { type: 'CREATE_ROOM' | 'JOIN_ROOM' | 'RECONNECT_ROOM' }
    >,
  ): void {
    this.outboundQueue = this.outboundQueue.filter(
      (m) =>
        m.type !== 'CREATE_ROOM' &&
        m.type !== 'JOIN_ROOM' &&
        m.type !== 'RECONNECT_ROOM',
    );
    this.send(msg);
  }

  private startJoinTimer(roomCode: string): void {
    this.clearJoinTimer();
    if (this.disposed) return;
    this.joinTimer = setTimeout(() => {
      this.joinTimer = null;
      if (this.disposed) return;
      if (
        !this.isJoining ||
        this.activeRoomCode !== roomCode ||
        this.room !== null
      ) {
        return;
      }
      this.outboundQueue = this.outboundQueue.filter(
        (m) => m.type === 'SUBSCRIBE_LOBBY' || m.type === 'UNSUBSCRIBE_LOBBY',
      );
      this.clearReconnectTimer();
      if (!this.ws) {
        this.connectionStatus = 'disconnected';
      }
      this.activeRoomCode = null;
      this.pendingRoomBootstrap = null;
      this.reconnectFallback = null;
      this.isJoining = false;
      const message = `Timed out joining table ${roomCode}. Check your connection and try again.`;
      this.roomError = { code: 'JOIN_TIMEOUT', message };
      this.showErrorToast(message, 'error');
      this.emit();
    }, JOIN_TIMEOUT_MS);
  }

  private clearJoinTimer(): void {
    if (this.joinTimer !== null) {
      clearTimeout(this.joinTimer);
      this.joinTimer = null;
    }
  }

  private clearReconnectTimer(): void {
    if (this.reconnectTimer !== null) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
  }

  private clearToastTimer(): void {
    if (this.toastTimer !== null) {
      clearTimeout(this.toastTimer);
      this.toastTimer = null;
    }
  }

  private clearPausedTrick(): void {
    if (this.trickPauseTimer !== null) {
      clearTimeout(this.trickPauseTimer);
      this.trickPauseTimer = null;
    }
    this.pausedTrick = null;
  }

  private buildSnapshot(): RemoteRoomSnapshot {
    const displayedView: SanitizedGameView | null =
      this.view && this.pausedTrick
        ? {
            ...this.view,
            phase: 'playing',
            currentTrick: this.pausedTrick.plays.map((p) => ({
              seat: p.seat,
              card: { suit: p.card.suit, rank: p.card.rank },
            })),
            currentTurn: this.pausedTrick.winner,
            canAct: false,
            canClaimRemaining: false,
            legalCards: [],
            legalBids: [],
            score: null,
            allHands: null,
          }
        : this.view;

    return {
      connectionStatus: this.connectionStatus,
      lobbyRooms: this.lobbyRooms,
      room: this.room,
      view: displayedView,
      handHistory: this.handHistory,
      chatMessages: this.chatMessages,
      unreadChatCount: this.unreadChatCount,
      errorToast: this.errorToast,
      kickedReason: this.kickedReason,
      roomError: this.roomError,
      isJoining: this.isJoining,
      isTrickPaused: this.pausedTrick !== null,
    };
  }

  private emit(): void {
    if (this.disposed) return;
    this.snapshot = this.buildSnapshot();
    for (const listener of this.listeners) {
      listener();
    }
  }
}

export const remoteRoomController = new RemoteRoomController();
