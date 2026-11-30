import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { RemoteRoomController } from '../RemoteRoomController';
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
});
