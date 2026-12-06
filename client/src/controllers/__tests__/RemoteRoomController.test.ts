import { createElement } from 'react';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type {
  CompletedTrick,
  HandScore,
  RoomSnapshot,
  SanitizedGameView,
} from '@handz/shared';
import {
  RemoteRoomController,
  remoteRoomController,
} from '../RemoteRoomController';
import { TopBarHud } from '../../components/table/TopBarHud';
import { DEFAULT_UI_PREFERENCES } from '../../components/table/tableUtils';
import { RoomTablePage } from '../../pages/TablePage';
import { useAppStore } from '../../store/useAppStore';

class FakeWebSocket {
  static readonly CONNECTING = 0;
  static readonly OPEN = 1;
  static readonly CLOSING = 2;
  static readonly CLOSED = 3;

  static instances: FakeWebSocket[] = [];

  readonly url: string;
  readyState: number = FakeWebSocket.CONNECTING;
  sent: string[] = [];

  onopen: ((event: Event) => void) | null = null;
  onmessage: ((event: MessageEvent) => void) | null = null;
  onerror: ((event: Event) => void) | null = null;
  onclose: ((event: CloseEvent) => void) | null = null;

  constructor(url: string) {
    this.url = url;
    FakeWebSocket.instances.push(this);
  }

  send(data: string): void {
    this.sent.push(data);
  }

  close(): void {
    this.readyState = FakeWebSocket.CLOSED;
  }

  simulateOpen(): void {
    this.readyState = FakeWebSocket.OPEN;
    this.onopen?.(new Event('open'));
  }

  simulateMessage(payload: unknown): void {
    this.onmessage?.(
      new MessageEvent('message', { data: JSON.stringify(payload) }),
    );
  }

  simulateClose(): void {
    this.readyState = FakeWebSocket.CLOSED;
    this.onclose?.(new Event('close') as CloseEvent);
  }
}

function makeRoomSnapshot(code: string): RoomSnapshot {
  return {
    code,
    visibility: 'private',
    mode: 'quick',
    level: 4,
    status: 'playing',
    hostId: 'player-1',
    seatsLocked: false,
    allowFreeChat: true,
    seats: {
      N: { seat: 'N', type: 'bot', playerId: null, nickname: 'Partner Bot', connected: true },
      E: { seat: 'E', type: 'bot', playerId: null, nickname: 'East Bot', connected: true },
      S: { seat: 'S', type: 'human', playerId: 'player-1', nickname: 'Alice', connected: true },
      W: { seat: 'W', type: 'bot', playerId: null, nickname: 'West Bot', connected: true },
    },
    members: [
      { playerId: 'player-1', nickname: 'Alice', seat: 'S', connected: true, isHost: true },
    ],
    yourPlayerId: 'player-1',
    yourSeat: 'S',
    sessionScore: { ns: 0, ew: 0, handsPlayed: 0 },
    createdAt: 1700000000000,
  };
}

function makeCompletedTrick(index: number): CompletedTrick {
  return {
    index,
    leader: 'S',
    plays: [
      { seat: 'S', card: { suit: 'S', rank: 14 } },
      { seat: 'W', card: { suit: 'S', rank: 2 } },
      { seat: 'N', card: { suit: 'S', rank: 3 } },
      { seat: 'E', card: { suit: 'S', rank: 4 } },
    ],
    winner: 'S',
  };
}

function makeHandScore(): HandScore {
  return {
    contract: {
      level: 3,
      strain: 'NT',
      declarer: 'S',
      doubled: 'none',
      vulnerable: false,
    },
    declarerSide: 'NS',
    targetTricks: 9,
    tricksWon: 10,
    made: true,
    overtricks: 1,
    undertricks: 0,
    declarerPoints: 430,
    nsDelta: 430,
    ewDelta: 0,
    breakdown: [{ label: '3NT made', points: 430 }],
  };
}

function makeGameView(
  overrides: Partial<SanitizedGameView> = {},
): SanitizedGameView {
  return {
    viewerSeat: 'S',
    yourHand: [],
    dummySeat: 'N',
    dummyHand: [],
    allHands: null,
    cardCounts: { N: 1, E: 1, S: 1, W: 1 },
    factSheets: null,
    factSheetsFlipped: false,
    legalCards: [],
    legalBids: [],
    canAct: false,
    canClaimRemaining: false,
    activeControlSeat: null,
    contract: {
      level: 3,
      strain: 'NT',
      declarer: 'S',
      doubled: 'none',
      vulnerable: false,
    },
    auction: [],
    highestBid: { seat: 'S', level: 3, strain: 'NT', doubled: 'none' },
    currentTurn: 'S',
    currentTrick: [],
    lastTrick: null,
    completedTricks: null,
    completedTricksCount: 0,
    dummyRevealed: true,
    nsTricks: 0,
    ewTricks: 0,
    score: null,
    mode: 'quick',
    level: 4,
    vulnerability: 'none',
    phase: 'playing',
    dealer: 'N',
    dealNumber: 1,
    seed: null,
    ...overrides,
  };
}

describe('RemoteRoomController terminal join errors', () => {
  const originalWebSocket = globalThis.WebSocket;
  const controllers: RemoteRoomController[] = [];

  function createController(): RemoteRoomController {
    const ctrl = new RemoteRoomController('ws://localhost:8080/ws');
    controllers.push(ctrl);
    return ctrl;
  }

  beforeEach(() => {
    vi.useFakeTimers();
    FakeWebSocket.instances = [];
    window.sessionStorage.clear();
    useAppStore.setState({
      sessionTokens: {},
      prefs: { ...DEFAULT_UI_PREFERENCES },
    });
    globalThis.WebSocket = FakeWebSocket as unknown as typeof WebSocket;
  });

  afterEach(() => {
    cleanup();
    remoteRoomController.leaveRoom();
    for (const ws of FakeWebSocket.instances) {
      if (ws.readyState !== FakeWebSocket.CLOSED) {
        ws.simulateClose();
      }
    }
    vi.runOnlyPendingTimers();
    for (const ctrl of controllers.splice(0, controllers.length)) {
      ctrl.dispose();
    }
    globalThis.WebSocket = originalWebSocket;
    vi.useRealTimers();
  });

  it('handles ROOM_FULL by setting roomError, clearing activeRoomCode, stopping loading, and preventing reconnect loops', () => {
    const ctrl = createController();
    ctrl.enterRoom('FULL01', 'Alice');

    expect(ctrl.getSnapshot().isJoining).toBe(true);
    expect(ctrl.isAttachedToRoom('FULL01')).toBe(true);
    expect(FakeWebSocket.instances).toHaveLength(1);

    const ws = FakeWebSocket.instances[0]!;
    ws.simulateOpen();
    expect(ws.sent).toHaveLength(1);
    expect(JSON.parse(ws.sent[0]!)).toEqual({
      type: 'JOIN_ROOM',
      roomCode: 'FULL01',
      nickname: 'Alice',
    });

    ws.simulateMessage({
      type: 'ERROR',
      code: 'ROOM_FULL',
      message: 'This room has reached maximum capacity.',
    });

    const snap = ctrl.getSnapshot();
    expect(snap.isJoining).toBe(false);
    expect(snap.room).toBeNull();
    expect(snap.roomError).toEqual({
      code: 'ROOM_FULL',
      message: 'This room has reached maximum capacity.',
    });
    expect(ctrl.isAttachedToRoom('FULL01')).toBe(false);

    // Subsequent socket close must NOT trigger a background reconnect loop
    ws.simulateClose();
    expect(ctrl.getSnapshot().connectionStatus).toBe('disconnected');

    vi.advanceTimersByTime(15000);
    expect(FakeWebSocket.instances).toHaveLength(1);
    expect(ctrl.getSnapshot().connectionStatus).toBe('disconnected');
  });

  it('handles ROOM_NOT_FOUND by clearing activeRoomCode, session token, reconnectFallback, and setting roomError', () => {
    useAppStore.getState().setSessionToken('GONE01', 'stale-token-123456');

    const ctrl = createController();
    ctrl.enterRoom('GONE01', 'Alice');

    expect(ctrl.isAttachedToRoom('GONE01')).toBe(true);
    expect(FakeWebSocket.instances).toHaveLength(1);

    const ws = FakeWebSocket.instances[0]!;
    ws.simulateOpen();
    expect(ws.sent).toHaveLength(1);
    expect(JSON.parse(ws.sent[0]!)).toEqual({
      type: 'RECONNECT_ROOM',
      roomCode: 'GONE01',
      sessionToken: 'stale-token-123456',
    });

    ws.simulateMessage({
      type: 'ERROR',
      code: 'ROOM_NOT_FOUND',
      message: 'Room "GONE01" was not found.',
    });

    const snap = ctrl.getSnapshot();
    expect(snap.isJoining).toBe(false);
    expect(snap.room).toBeNull();
    expect(snap.roomError).toEqual({
      code: 'ROOM_NOT_FOUND',
      message: 'Room "GONE01" was not found.',
    });
    expect(ctrl.isAttachedToRoom('GONE01')).toBe(false);
    expect(useAppStore.getState().getSessionToken('GONE01')).toBeNull();
    // Must not fall back to JOIN_ROOM on ROOM_NOT_FOUND
    expect(ws.sent).toHaveLength(1);

    // A later non-terminal error must not trigger a stale reconnectFallback JOIN_ROOM
    ws.simulateMessage({
      type: 'ERROR',
      code: 'RATE_LIMITED',
      message: 'Too many requests.',
    });
    expect(ws.sent).toHaveLength(1);

    // Closing socket afterwards must not schedule reconnect
    ws.simulateClose();
    expect(ctrl.getSnapshot().connectionStatus).toBe('disconnected');
    vi.advanceTimersByTime(15000);
    expect(FakeWebSocket.instances).toHaveLength(1);
  });

  it('handles INVALID_SESSION on direct reconnectRoom and stops reconnect loops', () => {
    useAppStore.getState().setSessionToken('LOCK01', 'expired-token-1234');

    const ctrl = createController();
    ctrl.reconnectRoom('LOCK01', 'expired-token-1234');

    const ws = FakeWebSocket.instances[0]!;
    ws.simulateOpen();
    ws.simulateMessage({
      type: 'ERROR',
      code: 'INVALID_SESSION',
      message: 'Session token is invalid or no longer active in this room.',
    });

    const snap = ctrl.getSnapshot();
    expect(snap.isJoining).toBe(false);
    expect(snap.room).toBeNull();
    expect(snap.roomError).toEqual({
      code: 'INVALID_SESSION',
      message: 'Session token is invalid or no longer active in this room.',
    });
    expect(ctrl.isAttachedToRoom('LOCK01')).toBe(false);
    expect(useAppStore.getState().getSessionToken('LOCK01')).toBeNull();

    ws.simulateClose();
    expect(ctrl.getSnapshot().connectionStatus).toBe('disconnected');
    vi.advanceTimersByTime(15000);
    expect(FakeWebSocket.instances).toHaveLength(1);
  });

  it('falls back from stale RECONNECT_ROOM to JOIN_ROOM once and surfaces ROOM_FULL cleanly', () => {
    useAppStore.getState().setSessionToken('FALL01', 'stale-token-999999');

    const ctrl = createController();
    ctrl.enterRoom('FALL01', 'Bob');

    const ws = FakeWebSocket.instances[0]!;
    ws.simulateOpen();
    expect(JSON.parse(ws.sent[0]!)).toEqual({
      type: 'RECONNECT_ROOM',
      roomCode: 'FALL01',
      sessionToken: 'stale-token-999999',
    });

    // Stale token triggers single fallback to JOIN_ROOM
    ws.simulateMessage({
      type: 'ERROR',
      code: 'INVALID_SESSION',
      message: 'Session token is invalid.',
    });
    expect(useAppStore.getState().getSessionToken('FALL01')).toBeNull();
    expect(ws.sent).toHaveLength(2);
    expect(JSON.parse(ws.sent[1]!)).toEqual({
      type: 'JOIN_ROOM',
      roomCode: 'FALL01',
      nickname: 'Bob',
    });
    expect(ctrl.getSnapshot().roomError).toBeNull();

    // Fallback JOIN_ROOM fails with ROOM_FULL
    ws.simulateMessage({
      type: 'ERROR',
      code: 'ROOM_FULL',
      message: 'This room has reached maximum capacity.',
    });

    const snap = ctrl.getSnapshot();
    expect(snap.isJoining).toBe(false);
    expect(snap.roomError).toEqual({
      code: 'ROOM_FULL',
      message: 'This room has reached maximum capacity.',
    });
    expect(ctrl.isAttachedToRoom('FALL01')).toBe(false);

    ws.simulateClose();
    vi.advanceTimersByTime(15000);
    expect(FakeWebSocket.instances).toHaveLength(1);
  });

  it('handles ROOM_NOT_FOUND after reconnect when room is already set by clearing room/view/token, setting roomError, and stopping reconnect loops', () => {
    const ctrl = createController();
    ctrl.enterRoom('LIVE01', 'Alice');

    const ws1 = FakeWebSocket.instances[0]!;
    ws1.simulateOpen();
    ws1.simulateMessage({
      type: 'SESSION_READY',
      playerId: 'player-1',
      sessionToken: 'live-token-123456',
      roomCode: 'LIVE01',
    });
    ws1.simulateMessage({
      type: 'ROOM_STATE',
      room: makeRoomSnapshot('LIVE01'),
    });
    ws1.simulateMessage({
      type: 'GAME_VIEW',
      view: makeGameView({ completedTricksCount: 7, seed: null }),
    });
    ws1.simulateMessage({
      type: 'GAME_VIEW',
      view: makeGameView({
        completedTricksCount: 8,
        seed: null,
        lastTrick: makeCompletedTrick(7),
      }),
    });

    expect(ctrl.getSnapshot().room?.code).toBe('LIVE01');
    expect(ctrl.getSnapshot().view).not.toBeNull();
    expect(ctrl.getSnapshot().isTrickPaused).toBe(true);
    expect(useAppStore.getState().getSessionToken('LIVE01')).toBe('live-token-123456');

    // Simulate network drop -> auto-reconnect sends RECONNECT_ROOM
    ws1.simulateClose();
    expect(ctrl.getSnapshot().connectionStatus).toBe('reconnecting');

    vi.advanceTimersByTime(500);
    expect(FakeWebSocket.instances).toHaveLength(2);
    const ws2 = FakeWebSocket.instances[1]!;
    ws2.simulateOpen();
    expect(ws2.sent).toHaveLength(1);
    expect(JSON.parse(ws2.sent[0]!)).toEqual({
      type: 'RECONNECT_ROOM',
      roomCode: 'LIVE01',
      sessionToken: 'live-token-123456',
    });

    // Server restarted / evicted room -> ROOM_NOT_FOUND
    ws2.simulateMessage({
      type: 'ERROR',
      code: 'ROOM_NOT_FOUND',
      message: 'Room "LIVE01" was not found.',
    });

    const snap = ctrl.getSnapshot();
    expect(snap.room).toBeNull();
    expect(snap.view).toBeNull();
    expect(snap.isTrickPaused).toBe(false);
    expect(snap.isJoining).toBe(false);
    expect(snap.roomError).toEqual({
      code: 'ROOM_NOT_FOUND',
      message: 'Room "LIVE01" was not found.',
    });
    expect(ctrl.isAttachedToRoom('LIVE01')).toBe(false);
    expect(useAppStore.getState().getSessionToken('LIVE01')).toBeNull();

    // Closing the socket afterwards must NOT schedule further reconnects
    ws2.simulateClose();
    expect(ctrl.getSnapshot().connectionStatus).toBe('disconnected');
    vi.advanceTimersByTime(15000);
    expect(FakeWebSocket.instances).toHaveLength(2);
    expect(ctrl.getSnapshot().connectionStatus).toBe('disconnected');
  });

  it('handles INVALID_SESSION after reconnect when room is already set and stops reconnect loops', () => {
    const ctrl = createController();
    ctrl.enterRoom('LIVE02', 'Alice');

    const ws1 = FakeWebSocket.instances[0]!;
    ws1.simulateOpen();
    ws1.simulateMessage({
      type: 'SESSION_READY',
      playerId: 'player-1',
      sessionToken: 'evicted-token-1234',
      roomCode: 'LIVE02',
    });
    ws1.simulateMessage({
      type: 'ROOM_STATE',
      room: makeRoomSnapshot('LIVE02'),
    });
    ws1.simulateMessage({
      type: 'GAME_VIEW',
      view: makeGameView({ completedTricksCount: 4, seed: null }),
    });

    ws1.simulateClose();
    vi.advanceTimersByTime(500);
    const ws2 = FakeWebSocket.instances[1]!;
    ws2.simulateOpen();

    ws2.simulateMessage({
      type: 'ERROR',
      code: 'INVALID_SESSION',
      message: 'Session token is invalid or no longer active in this room.',
    });

    const snap = ctrl.getSnapshot();
    expect(snap.room).toBeNull();
    expect(snap.view).toBeNull();
    expect(snap.isJoining).toBe(false);
    expect(snap.roomError).toEqual({
      code: 'INVALID_SESSION',
      message: 'Session token is invalid or no longer active in this room.',
    });
    expect(ctrl.isAttachedToRoom('LIVE02')).toBe(false);
    expect(useAppStore.getState().getSessionToken('LIVE02')).toBeNull();
    // Should not attempt JOIN_ROOM fallback
    expect(ws2.sent).toHaveLength(1);

    ws2.simulateClose();
    expect(ctrl.getSnapshot().connectionStatus).toBe('disconnected');
    vi.advanceTimersByTime(15000);
    expect(FakeWebSocket.instances).toHaveLength(2);
  });

  it('does not trigger trick pause when CLAIM_TRICKS jumps from trick 8 to trick 13', () => {
    const ctrl = createController();
    ctrl.enterRoom('CLM001', 'Alice');

    const ws = FakeWebSocket.instances[0]!;
    ws.simulateOpen();
    ws.simulateMessage({
      type: 'SESSION_READY',
      playerId: 'player-1',
      sessionToken: 'claim-token-123456',
      roomCode: 'CLM001',
    });
    ws.simulateMessage({
      type: 'ROOM_STATE',
      room: makeRoomSnapshot('CLM001'),
    });

    // Trick 8 complete, ready for Trick 9 (seed masked during live play)
    ws.simulateMessage({
      type: 'GAME_VIEW',
      view: makeGameView({
        phase: 'playing',
        completedTricksCount: 8,
        nsTricks: 6,
        ewTricks: 2,
        currentTrick: [],
        lastTrick: makeCompletedTrick(7),
        seed: null,
      }),
    });
    expect(ctrl.getSnapshot().isTrickPaused).toBe(false);

    // CLAIM_TRICKS jumps straight from 8 -> 13 completed tricks (scored)
    const trick13 = makeCompletedTrick(12);
    ws.simulateMessage({
      type: 'GAME_VIEW',
      view: makeGameView({
        phase: 'scored',
        completedTricksCount: 13,
        nsTricks: 11,
        ewTricks: 2,
        currentTrick: [],
        lastTrick: trick13,
        completedTricks: [trick13],
        score: makeHandScore(),
        allHands: { N: [], E: [], S: [], W: [] },
        seed: 54321,
      }),
    });

    const snap = ctrl.getSnapshot();
    expect(snap.isTrickPaused).toBe(false);
    expect(snap.view?.phase).toBe('scored');
    expect(snap.view?.completedTricksCount).toBe(13);
    expect(snap.view?.score).not.toBeNull();
    expect(snap.view?.allHands).not.toBeNull();
    expect(snap.view?.seed).toBe(54321);
    expect(snap.handHistory).toHaveLength(1);
    expect(snap.handHistory[0]?.seed).toBe(54321);
  });

  it('treats Trick 12 (seed: null) -> Trick 13 (scored, seed: 12345) as sameDeal and shows the Trick 13 pause', () => {
    const ctrl = createController();
    ctrl.enterRoom('FIN001', 'Alice');

    const ws = FakeWebSocket.instances[0]!;
    ws.simulateOpen();
    ws.simulateMessage({
      type: 'SESSION_READY',
      playerId: 'player-1',
      sessionToken: 'final-token-123456',
      roomCode: 'FIN001',
    });
    ws.simulateMessage({
      type: 'ROOM_STATE',
      room: makeRoomSnapshot('FIN001'),
    });

    // Trick 12 complete (playing Trick 13, seed is null during live play)
    ws.simulateMessage({
      type: 'GAME_VIEW',
      view: makeGameView({
        phase: 'playing',
        dealNumber: 1,
        dealer: 'N',
        completedTricksCount: 12,
        nsTricks: 9,
        ewTricks: 3,
        currentTrick: [
          { seat: 'S', card: { suit: 'S', rank: 14 } },
          { seat: 'W', card: { suit: 'S', rank: 2 } },
          { seat: 'N', card: { suit: 'S', rank: 3 } },
        ],
        lastTrick: makeCompletedTrick(11),
        seed: null,
      }),
    });
    expect(ctrl.getSnapshot().isTrickPaused).toBe(false);

    // Trick 13 finishes -> scored with revealed integer seed 12345
    const trick13 = makeCompletedTrick(12);
    ws.simulateMessage({
      type: 'GAME_VIEW',
      view: makeGameView({
        phase: 'scored',
        dealNumber: 1,
        dealer: 'N',
        completedTricksCount: 13,
        nsTricks: 10,
        ewTricks: 3,
        currentTrick: [],
        lastTrick: trick13,
        completedTricks: [trick13],
        score: makeHandScore(),
        allHands: { N: [], E: [], S: [], W: [] },
        seed: 12345,
      }),
    });

    // Immediately enters Trick 13 pause showing all 4 cards
    const pausedSnap = ctrl.getSnapshot();
    expect(pausedSnap.isTrickPaused).toBe(true);
    expect(pausedSnap.view?.phase).toBe('playing');
    expect(pausedSnap.view?.currentTrick).toHaveLength(4);
    expect(pausedSnap.view?.score).toBeNull();
    expect(pausedSnap.view?.allHands).toBeNull();

    // After trick pause completes, reveals scored view with integer seed
    vi.advanceTimersByTime(1150);
    const scoredSnap = ctrl.getSnapshot();
    expect(scoredSnap.isTrickPaused).toBe(false);
    expect(scoredSnap.view?.phase).toBe('scored');
    expect(scoredSnap.view?.seed).toBe(12345);
    expect(scoredSnap.view?.score).not.toBeNull();
    expect(scoredSnap.view?.allHands).not.toBeNull();
    expect(scoredSnap.handHistory).toHaveLength(1);
    expect(scoredSnap.handHistory[0]?.seed).toBe(12345);
  });

  it('clearRoomError resets roomError cleanly and only notifies when non-null', () => {
    const ctrl = createController();
    const listener = vi.fn();
    ctrl.subscribe(listener);

    // No-op when roomError is already null
    ctrl.clearRoomError();
    expect(listener).not.toHaveBeenCalled();

    ctrl.enterRoom('ERR001', 'Alice');
    const ws = FakeWebSocket.instances[0]!;
    ws.simulateOpen();
    ws.simulateMessage({
      type: 'ERROR',
      code: 'ROOM_NOT_FOUND',
      message: 'Room "ERR001" was not found.',
    });
    expect(ctrl.getSnapshot().roomError).not.toBeNull();

    listener.mockClear();
    ctrl.clearRoomError();
    expect(ctrl.getSnapshot().roomError).toBeNull();
    expect(listener).toHaveBeenCalledTimes(1);

    // Calling again is a no-op
    ctrl.clearRoomError();
    expect(listener).toHaveBeenCalledTimes(1);
  });

  it('RoomTablePage shows room-error-notice (not invite-name-prompt) for default-nickname users on ROOM_NOT_FOUND after reconnect, and clears stale roomError on route exit', () => {
    useAppStore.setState({
      nickname: 'Player',
      nicknameCustomized: false,
      sessionTokens: { LIVE01: 'default-nick-token-123' },
    });

    const rendered = render(
      createElement(
        MemoryRouter,
        { initialEntries: ['/room/LIVE01'] },
        createElement(
          Routes,
          null,
          createElement(Route, {
            path: '/room/:code',
            element: createElement(RoomTablePage),
          }),
        ),
      ),
    );

    expect(screen.queryByTestId('invite-name-prompt')).toBeNull();
    expect(FakeWebSocket.instances).toHaveLength(1);

    const ws1 = FakeWebSocket.instances[0]!;
    act(() => {
      ws1.simulateOpen();
      ws1.simulateMessage({
        type: 'SESSION_READY',
        playerId: 'player-1',
        sessionToken: 'default-nick-token-123',
        roomCode: 'LIVE01',
      });
      ws1.simulateMessage({
        type: 'ROOM_STATE',
        room: makeRoomSnapshot('LIVE01'),
      });
      ws1.simulateMessage({
        type: 'GAME_VIEW',
        view: makeGameView({ completedTricksCount: 2, seed: null }),
      });
    });

    expect(screen.queryByTestId('invite-name-prompt')).toBeNull();
    expect(screen.queryByTestId('room-error-notice')).toBeNull();

    // Disconnect -> auto-reconnect -> server returns ROOM_NOT_FOUND
    act(() => {
      ws1.simulateClose();
      vi.advanceTimersByTime(500);
    });
    expect(FakeWebSocket.instances).toHaveLength(2);

    const ws2 = FakeWebSocket.instances[1]!;
    act(() => {
      ws2.simulateOpen();
      ws2.simulateMessage({
        type: 'ERROR',
        code: 'ROOM_NOT_FOUND',
        message: 'Room "LIVE01" was not found.',
      });
    });

    // Must render recovery error screen, NOT re-hijack with the name prompt
    expect(screen.getByTestId('room-error-notice')).toBeTruthy();
    expect(screen.queryByTestId('invite-name-prompt')).toBeNull();

    // Leaving the room route clears stale roomError so a subsequent room visit prompts cleanly
    act(() => {
      rendered.unmount();
      vi.advanceTimersByTime(10);
    });
    expect(remoteRoomController.getSnapshot().roomError).toBeNull();

    render(
      createElement(
        MemoryRouter,
        { initialEntries: ['/room/NEXT02'] },
        createElement(
          Routes,
          null,
          createElement(Route, {
            path: '/room/:code',
            element: createElement(RoomTablePage),
          }),
        ),
      ),
    );
    expect(screen.getByTestId('invite-name-prompt')).toBeTruthy();
    expect(screen.queryByTestId('room-error-notice')).toBeNull();
  });

  it('RoomTablePage shows kicked-notice (not invite-name-prompt) for default-nickname users when kicked', () => {
    useAppStore.setState({
      nickname: 'Player',
      nicknameCustomized: false,
      sessionTokens: { KICK01: 'kick-nick-token-1234' },
    });

    render(
      createElement(
        MemoryRouter,
        { initialEntries: ['/room/KICK01'] },
        createElement(
          Routes,
          null,
          createElement(Route, {
            path: '/room/:code',
            element: createElement(RoomTablePage),
          }),
        ),
      ),
    );

    const ws = FakeWebSocket.instances[0]!;
    act(() => {
      ws.simulateOpen();
      ws.simulateMessage({
        type: 'SESSION_READY',
        playerId: 'player-1',
        sessionToken: 'kick-nick-token-1234',
        roomCode: 'KICK01',
      });
      ws.simulateMessage({
        type: 'ROOM_STATE',
        room: makeRoomSnapshot('KICK01'),
      });
      ws.simulateMessage({
        type: 'KICKED',
        roomCode: 'KICK01',
        reason: 'Removed by host.',
      });
    });

    expect(screen.getByTestId('kicked-notice')).toBeTruthy();
    expect(screen.queryByTestId('invite-name-prompt')).toBeNull();
  });

  it('uses short trick pauseMs (160ms) in turbo speed mode and cycles Normal -> Fast -> Turbo -> Normal in TopBarHud', () => {
    useAppStore.getState().updatePrefs({ animationSpeed: 'turbo' });

    const ctrl = createController();
    ctrl.enterRoom('TRB001', 'Alice');

    const ws = FakeWebSocket.instances[0]!;
    ws.simulateOpen();
    ws.simulateMessage({
      type: 'SESSION_READY',
      playerId: 'player-1',
      sessionToken: 'turbo-token-123456',
      roomCode: 'TRB001',
    });
    ws.simulateMessage({
      type: 'ROOM_STATE',
      room: makeRoomSnapshot('TRB001'),
    });
    ws.simulateMessage({
      type: 'GAME_VIEW',
      view: makeGameView({ completedTricksCount: 0, seed: null }),
    });
    ws.simulateMessage({
      type: 'GAME_VIEW',
      view: makeGameView({
        completedTricksCount: 1,
        seed: null,
        lastTrick: makeCompletedTrick(0),
      }),
    });

    expect(ctrl.getSnapshot().isTrickPaused).toBe(true);
    vi.advanceTimersByTime(150);
    expect(ctrl.getSnapshot().isTrickPaused).toBe(true);
    vi.advanceTimersByTime(10); // 160ms total
    expect(ctrl.getSnapshot().isTrickPaused).toBe(false);

    // Verify TopBarHud cycles Normal -> Fast -> Turbo -> Normal
    const onChangePrefs = vi.fn();
    const view = makeGameView();
    const { rerender } = render(
      createElement(TopBarHud, {
        view,
        prefs: { ...DEFAULT_UI_PREFERENCES, animationSpeed: 'normal' },
        onChangePrefs,
      }),
    );

    fireEvent.click(screen.getByRole('button', { name: 'Table settings' }));
    const speedBtn = screen.getByTestId('speed-toggle-btn');
    expect(speedBtn.textContent).toContain('Normal');

    fireEvent.click(speedBtn);
    expect(onChangePrefs).toHaveBeenLastCalledWith({ animationSpeed: 'fast' });

    rerender(
      createElement(TopBarHud, {
        view,
        prefs: { ...DEFAULT_UI_PREFERENCES, animationSpeed: 'fast' },
        onChangePrefs,
      }),
    );
    expect(screen.getByTestId('speed-toggle-btn').textContent).toContain('Fast');

    fireEvent.click(screen.getByTestId('speed-toggle-btn'));
    expect(onChangePrefs).toHaveBeenLastCalledWith({ animationSpeed: 'turbo' });

    rerender(
      createElement(TopBarHud, {
        view,
        prefs: { ...DEFAULT_UI_PREFERENCES, animationSpeed: 'turbo' },
        onChangePrefs,
      }),
    );
    expect(screen.getByTestId('speed-toggle-btn').textContent).toContain('Turbo');

    fireEvent.click(screen.getByTestId('speed-toggle-btn'));
    expect(onChangePrefs).toHaveBeenLastCalledWith({ animationSpeed: 'normal' });
  });

  it('re-sends JOIN_ROOM on reconnect when WS drops before SESSION_READY (both fresh join and stale-token fallback)', () => {
    // 1. Fresh enterRoom without saved session token
    const ctrl = createController();
    ctrl.enterRoom('DROP01', 'Alice');

    const ws1 = FakeWebSocket.instances[0]!;
    ws1.simulateOpen();
    expect(ws1.sent).toHaveLength(1);
    expect(JSON.parse(ws1.sent[0]!)).toEqual({
      type: 'JOIN_ROOM',
      roomCode: 'DROP01',
      nickname: 'Alice',
    });

    // Socket drops before SESSION_READY arrives
    ws1.simulateClose();
    expect(ctrl.getSnapshot().connectionStatus).toBe('reconnecting');
    expect(ctrl.getSnapshot().isJoining).toBe(true);

    vi.advanceTimersByTime(500);
    expect(FakeWebSocket.instances).toHaveLength(2);
    const ws2 = FakeWebSocket.instances[1]!;
    ws2.simulateOpen();

    // Must automatically re-send JOIN_ROOM on ws2!
    expect(ws2.sent).toHaveLength(1);
    expect(JSON.parse(ws2.sent[0]!)).toEqual({
      type: 'JOIN_ROOM',
      roomCode: 'DROP01',
      nickname: 'Alice',
    });

    // Confirm SESSION_READY + ROOM_STATE completes join and clears pending bootstrap
    ws2.simulateMessage({
      type: 'SESSION_READY',
      playerId: 'player-1',
      sessionToken: 'fresh-token-1234',
      roomCode: 'DROP01',
    });
    ws2.simulateMessage({
      type: 'ROOM_STATE',
      room: makeRoomSnapshot('DROP01'),
    });
    expect(ctrl.getSnapshot().isJoining).toBe(false);
    expect(ctrl.getSnapshot().room?.code).toBe('DROP01');

    // Subsequent disconnect now uses RECONNECT_ROOM (not stale JOIN_ROOM)
    ws2.simulateClose();
    vi.advanceTimersByTime(500);
    const ws3 = FakeWebSocket.instances[2]!;
    ws3.simulateOpen();
    expect(ws3.sent).toHaveLength(1);
    expect(JSON.parse(ws3.sent[0]!)).toEqual({
      type: 'RECONNECT_ROOM',
      roomCode: 'DROP01',
      sessionToken: 'fresh-token-1234',
    });

    // 2. Stale-token fallback to JOIN_ROOM dropped before SESSION_READY
    useAppStore.getState().setSessionToken('DROP02', 'stale-token-9999');
    const ctrl2 = createController();
    ctrl2.enterRoom('DROP02', 'Bob');
    const wsA = FakeWebSocket.instances[3]!;
    wsA.simulateOpen();
    expect(JSON.parse(wsA.sent[0]!)).toEqual({
      type: 'RECONNECT_ROOM',
      roomCode: 'DROP02',
      sessionToken: 'stale-token-9999',
    });

    // Server rejects stale token -> fallback sends JOIN_ROOM
    wsA.simulateMessage({
      type: 'ERROR',
      code: 'INVALID_SESSION',
      message: 'Session expired.',
    });
    expect(wsA.sent).toHaveLength(2);
    expect(JSON.parse(wsA.sent[1]!)).toEqual({
      type: 'JOIN_ROOM',
      roomCode: 'DROP02',
      nickname: 'Bob',
    });

    // Drop before SESSION_READY -> reconnect re-sends JOIN_ROOM
    wsA.simulateClose();
    vi.advanceTimersByTime(500);
    const wsB = FakeWebSocket.instances[4]!;
    wsB.simulateOpen();
    expect(wsB.sent).toHaveLength(1);
    expect(JSON.parse(wsB.sent[0]!)).toEqual({
      type: 'JOIN_ROOM',
      roomCode: 'DROP02',
      nickname: 'Bob',
    });

    wsB.simulateMessage({
      type: 'SESSION_READY',
      playerId: 'player-2',
      sessionToken: 'bob-token-5678',
      roomCode: 'DROP02',
    });
    expect(ctrl2.getSnapshot().isJoining).toBe(false);
    expect(ctrl2.getSnapshot().roomError).toBeNull();
  });

  it('surfaces JOIN_TIMEOUT roomError and stops reconnect loops if SESSION_READY never arrives', () => {
    const ctrl = createController();
    ctrl.enterRoom('HANG01', 'Alice');

    const ws1 = FakeWebSocket.instances[0]!;
    ws1.simulateOpen();
    expect(ctrl.getSnapshot().isJoining).toBe(true);

    // Drop once and let ws2 reconnect, still with no SESSION_READY response
    ws1.simulateClose();
    vi.advanceTimersByTime(500);
    const ws2 = FakeWebSocket.instances[1]!;
    ws2.simulateOpen();
    expect(ws2.sent).toHaveLength(1);

    // Advance past 10s join timeout
    vi.advanceTimersByTime(10_000);

    const snap = ctrl.getSnapshot();
    expect(snap.isJoining).toBe(false);
    expect(snap.room).toBeNull();
    expect(snap.roomError?.code).toBe('JOIN_TIMEOUT');
    expect(ctrl.isAttachedToRoom('HANG01')).toBe(false);

    // Closing ws2 afterwards must NOT restart reconnect loops
    const instancesBeforeClose = FakeWebSocket.instances.length;
    ws2.simulateClose();
    expect(ctrl.getSnapshot().connectionStatus).toBe('disconnected');
    vi.advanceTimersByTime(15_000);
    expect(FakeWebSocket.instances).toHaveLength(instancesBeforeClose);
  });

  it('clears pausedTrick immediately on Quick Play REPLAY_HAND when completedTricksCount decreases', () => {
    const ctrl = createController();
    ctrl.enterRoom('QPLY01', 'Alice');

    const ws = FakeWebSocket.instances[0]!;
    ws.simulateOpen();
    ws.simulateMessage({
      type: 'SESSION_READY',
      playerId: 'player-1',
      sessionToken: 'qply-token-1234',
      roomCode: 'QPLY01',
    });
    ws.simulateMessage({
      type: 'ROOM_STATE',
      room: makeRoomSnapshot('QPLY01'),
    });

    // Mid-hand Trick 1 completes -> enters pausedTrick
    ws.simulateMessage({
      type: 'GAME_VIEW',
      view: makeGameView({
        mode: 'quick',
        phase: 'playing',
        dealNumber: 1,
        dealer: 'N',
        seed: null,
        completedTricksCount: 0,
        currentTrick: [{ seat: 'W', card: { suit: 'S', rank: 2 } }],
      }),
    });
    ws.simulateMessage({
      type: 'GAME_VIEW',
      view: makeGameView({
        mode: 'quick',
        phase: 'playing',
        dealNumber: 1,
        dealer: 'N',
        seed: null,
        completedTricksCount: 1,
        currentTrick: [],
        lastTrick: makeCompletedTrick(0),
      }),
    });
    expect(ctrl.getSnapshot().isTrickPaused).toBe(true);
    expect(ctrl.getSnapshot().view?.currentTrick).toHaveLength(4);
    expect(ctrl.getSnapshot().view?.canAct).toBe(false);

    // Host triggers Quick Play REPLAY_HAND during active trick pause:
    // same dealNumber & dealer, seed: null, phase: 'playing', completedTricksCount: 0
    ws.simulateMessage({
      type: 'GAME_VIEW',
      view: makeGameView({
        mode: 'quick',
        phase: 'playing',
        dealNumber: 1,
        dealer: 'N',
        seed: null,
        completedTricksCount: 0,
        currentTrick: [],
        lastTrick: null,
        canAct: true,
        legalCards: [{ suit: 'S', rank: 14 }],
      }),
    });

    const afterMidReplay = ctrl.getSnapshot();
    expect(afterMidReplay.isTrickPaused).toBe(false);
    expect(afterMidReplay.view?.completedTricksCount).toBe(0);
    expect(afterMidReplay.view?.currentTrick).toHaveLength(0);
    expect(afterMidReplay.view?.canAct).toBe(true);

    // Also verify Quick Play REPLAY_HAND during Trick 13 pause (scored -> playing, completedTricksCount 13 -> 0)
    ws.simulateMessage({
      type: 'GAME_VIEW',
      view: makeGameView({
        mode: 'quick',
        phase: 'playing',
        dealNumber: 1,
        dealer: 'N',
        seed: null,
        completedTricksCount: 12,
        currentTrick: [{ seat: 'W', card: { suit: 'S', rank: 2 } }],
      }),
    });
    ws.simulateMessage({
      type: 'GAME_VIEW',
      view: makeGameView({
        mode: 'quick',
        phase: 'scored',
        dealNumber: 1,
        dealer: 'N',
        seed: 7777,
        completedTricksCount: 13,
        currentTrick: [],
        lastTrick: makeCompletedTrick(12),
        completedTricks: [makeCompletedTrick(12)],
        score: makeHandScore(),
        allHands: { N: [], E: [], S: [], W: [] },
      }),
    });
    expect(ctrl.getSnapshot().isTrickPaused).toBe(true);

    ws.simulateMessage({
      type: 'GAME_VIEW',
      view: makeGameView({
        mode: 'quick',
        phase: 'playing',
        dealNumber: 1,
        dealer: 'N',
        seed: null,
        completedTricksCount: 0,
        currentTrick: [],
        lastTrick: null,
        canAct: true,
      }),
    });
    const afterT13Replay = ctrl.getSnapshot();
    expect(afterT13Replay.isTrickPaused).toBe(false);
    expect(afterT13Replay.view?.currentTrick).toHaveLength(0);
    expect(afterT13Replay.view?.canAct).toBe(true);
  });

  it('clears pausedTrick and stale room/view/chat state across createRoom, enterRoom, joinRoom, and reconnectRoom switches', () => {
    const ctrl = createController();

    const populateRoomA = (ws: FakeWebSocket) => {
      ws.simulateMessage({
        type: 'SESSION_READY',
        playerId: 'player-1',
        sessionToken: 'rooma-token-1234',
        roomCode: 'ROOMA1',
      });
      ws.simulateMessage({
        type: 'ROOM_STATE',
        room: makeRoomSnapshot('ROOMA1'),
      });
      ws.simulateMessage({
        type: 'CHAT_MESSAGE',
        message: {
          id: 'chat-a1',
          roomCode: 'ROOMA1',
          senderId: 'player-2',
          senderNickname: 'Bob',
          senderSeat: 'E',
          kind: 'text',
          text: 'Hello from Room A',
          timestamp: 1700000001000,
        },
      });
      ws.simulateMessage({
        type: 'GAME_VIEW',
        view: makeGameView({ completedTricksCount: 0, seed: null }),
      });
      ws.simulateMessage({
        type: 'GAME_VIEW',
        view: makeGameView({
          completedTricksCount: 1,
          seed: null,
          lastTrick: makeCompletedTrick(0),
        }),
      });
      expect(ctrl.getSnapshot().isTrickPaused).toBe(true);
      expect(ctrl.getSnapshot().chatMessages).toHaveLength(1);
      expect(ctrl.getSnapshot().unreadChatCount).toBe(1);
      expect(ctrl.getSnapshot().room?.code).toBe('ROOMA1');
      expect(ctrl.getSnapshot().view).not.toBeNull();
    };

    // 1. Switching via joinRoom clears room, view, chat, unread, and pausedTrick
    ctrl.enterRoom('ROOMA1', 'Alice');
    const ws = FakeWebSocket.instances[0]!;
    ws.simulateOpen();
    populateRoomA(ws);

    ctrl.joinRoom('ROOMB1', 'Alice');
    const afterJoinSwitch = ctrl.getSnapshot();
    expect(afterJoinSwitch.room).toBeNull();
    expect(afterJoinSwitch.view).toBeNull();
    expect(afterJoinSwitch.chatMessages).toHaveLength(0);
    expect(afterJoinSwitch.unreadChatCount).toBe(0);
    expect(afterJoinSwitch.isTrickPaused).toBe(false);

    // 2. Switching via reconnectRoom clears room, view, chat, unread, and pausedTrick
    populateRoomA(ws);
    ctrl.reconnectRoom('ROOMC1', 'roomc-token-5678');
    const afterReconnectSwitch = ctrl.getSnapshot();
    expect(afterReconnectSwitch.room).toBeNull();
    expect(afterReconnectSwitch.view).toBeNull();
    expect(afterReconnectSwitch.chatMessages).toHaveLength(0);
    expect(afterReconnectSwitch.unreadChatCount).toBe(0);
    expect(afterReconnectSwitch.isTrickPaused).toBe(false);

    // 3. Switching via enterRoom clears pausedTrick (and room/view/chat)
    populateRoomA(ws);
    ctrl.enterRoom('ROOMD1', 'Alice');
    const afterEnterSwitch = ctrl.getSnapshot();
    expect(afterEnterSwitch.room).toBeNull();
    expect(afterEnterSwitch.view).toBeNull();
    expect(afterEnterSwitch.chatMessages).toHaveLength(0);
    expect(afterEnterSwitch.isTrickPaused).toBe(false);

    // 4. Calling createRoom clears pausedTrick immediately
    populateRoomA(ws);
    const createPromise = ctrl.createRoom('Alice', 'quick', 'private');
    const afterCreate = ctrl.getSnapshot();
    expect(afterCreate.room).toBeNull();
    expect(afterCreate.view).toBeNull();
    expect(afterCreate.chatMessages).toHaveLength(0);
    expect(afterCreate.isTrickPaused).toBe(false);

    ws.simulateMessage({
      type: 'SESSION_READY',
      playerId: 'player-1',
      sessionToken: 'new-room-token',
      roomCode: 'NEW001',
    });
    return createPromise.then((code) => {
      expect(code).toBe('NEW001');
    });
  });

  it('supports Levels 1–10 in useAppStore, createRoom, and Level 1 live remainingSuits GAME_VIEW', async () => {
    // Store accepts 1..10 and falls back to 1 for out-of-range values
    useAppStore.getState().setLastLevel(10);
    expect(useAppStore.getState().lastLevel).toBe(10);
    useAppStore.getState().setLastLevel(11 as unknown as 10);
    expect(useAppStore.getState().lastLevel).toBe(1);

    const ctrl = createController();
    const createPromise = ctrl.createRoom('Alice', 'bidding', 'public', 10);
    const ws = FakeWebSocket.instances[0]!;
    ws.simulateOpen();
    expect(JSON.parse(ws.sent[0]!)).toEqual({
      type: 'CREATE_ROOM',
      nickname: 'Alice',
      mode: 'bidding',
      visibility: 'public',
      level: 10,
    });
    ws.simulateMessage({
      type: 'SESSION_READY',
      playerId: 'player-1',
      sessionToken: 'lvl10-token-1234',
      roomCode: 'LVL010',
    });
    const code = await createPromise;
    expect(code).toBe('LVL010');

    // Receiving a Level 1 GAME_VIEW with live remainingSuits preserves remainingSuits cleanly
    ws.simulateMessage({
      type: 'GAME_VIEW',
      view: makeGameView({
        mode: 'bidding',
        level: 1,
        phase: 'playing',
        factSheets: {
          N: {
            suits: { S: 4, H: 3, D: 3, C: 3 },
            remainingSuits: { S: 3, H: 3, D: 3, C: 3 },
            hcp: null,
            visible: true,
            revealedByAction: false,
          },
          E: {
            suits: { S: 3, H: 4, D: 3, C: 3 },
            remainingSuits: { S: 2, H: 4, D: 3, C: 3 },
            hcp: null,
            visible: true,
            revealedByAction: false,
          },
          S: {
            suits: { S: 4, H: 3, D: 4, C: 2 },
            remainingSuits: { S: 3, H: 3, D: 4, C: 2 },
            hcp: null,
            visible: true,
            revealedByAction: false,
          },
          W: {
            suits: { S: 2, H: 3, D: 3, C: 5 },
            remainingSuits: { S: 1, H: 3, D: 3, C: 5 },
            hcp: null,
            visible: true,
            revealedByAction: false,
          },
        },
      }),
    });

    const snap = ctrl.getSnapshot();
    expect(snap.view?.level).toBe(1);
    expect(snap.view?.factSheets?.W.remainingSuits).toEqual({
      S: 1,
      H: 3,
      D: 3,
      C: 5,
    });
  });
});
