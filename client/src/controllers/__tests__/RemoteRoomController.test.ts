import { createElement } from 'react';
import { act, cleanup, render, screen } from '@testing-library/react';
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
    level: 3,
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
    level: 3,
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
    useAppStore.setState({ sessionTokens: {} });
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
});
