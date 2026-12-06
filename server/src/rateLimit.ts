export interface RateLimitConfig {
  /** Max room creations per IP within roomCreationWindowMs. Default: 10 */
  roomCreationMax?: number;
  /** Sliding window in ms for room creation limit. Default: 60_000 (1 min) */
  roomCreationWindowMs?: number;
  /** Max WebSocket messages per socket within wsMessageWindowMs. Default: 60 */
  wsMessageMax?: number;
  /** Sliding window in ms for WebSocket message limit. Default: 10_000 (10s) */
  wsMessageWindowMs?: number;
  /** Max chat/quick-phrase messages per socket within chatMessageWindowMs. Default: 8 */
  chatMessageMax?: number;
  /** Sliding window in ms for chat/quick-phrase limit. Default: 10_000 (10s) */
  chatMessageWindowMs?: number;
  /** Server-wide maximum active rooms. Default: 100 */
  maxActiveRooms?: number;
  /** Max concurrent WebSocket connections per IP. Default: 30 */
  maxConnectionsPerIp?: number;
  /** Max POST /api/analyze-bid requests per IP within analyzeBidWindowMs. Default: 20 */
  analyzeBidMax?: number;
  /** Sliding window in ms for /api/analyze-bid rate limit. Default: 60_000 (1 min) */
  analyzeBidWindowMs?: number;
}

export const DEFAULT_RATE_LIMIT_CONFIG: Required<RateLimitConfig> = {
  roomCreationMax: 10,
  roomCreationWindowMs: 60_000,
  wsMessageMax: 60,
  wsMessageWindowMs: 10_000,
  chatMessageMax: 8,
  chatMessageWindowMs: 10_000,
  maxActiveRooms: 100,
  maxConnectionsPerIp: 30,
  analyzeBidMax: 20,
  analyzeBidWindowMs: 60_000,
};

/**
 * Lightweight in-memory sliding-window rate limiter keyed by IP or socket ID.
 */
export class SlidingWindowLimiter {
  private readonly buckets = new Map<string, number[]>();

  constructor(
    private readonly maxEvents: number,
    private readonly windowMs: number,
    private readonly nowFn: () => number = Date.now,
  ) {}

  /**
   * Checks whether `key` is within quota and records the event if allowed.
   */
  allow(key: string): boolean {
    if (this.maxEvents <= 0) {
      return false;
    }

    const now = this.nowFn();
    const cutoff = now - this.windowMs;
    const existing = this.buckets.get(key);

    if (!existing) {
      this.buckets.set(key, [now]);
      return true;
    }

    // Prune timestamps outside the sliding window
    let firstValidIdx = 0;
    while (firstValidIdx < existing.length && existing[firstValidIdx]! <= cutoff) {
      firstValidIdx++;
    }
    if (firstValidIdx > 0) {
      existing.splice(0, firstValidIdx);
    }

    if (existing.length >= this.maxEvents) {
      return false;
    }

    existing.push(now);
    return true;
  }

  /**
   * Removes tracked history for a specific key (e.g., on socket disconnect).
   */
  delete(key: string): void {
    this.buckets.delete(key);
  }

  /**
   * Prunes expired entries across all keys to bound memory usage.
   */
  prune(): void {
    const cutoff = this.nowFn() - this.windowMs;
    for (const [key, timestamps] of this.buckets.entries()) {
      let firstValidIdx = 0;
      while (
        firstValidIdx < timestamps.length &&
        timestamps[firstValidIdx]! <= cutoff
      ) {
        firstValidIdx++;
      }
      if (firstValidIdx >= timestamps.length) {
        this.buckets.delete(key);
      } else if (firstValidIdx > 0) {
        timestamps.splice(0, firstValidIdx);
      }
    }
  }

  clear(): void {
    this.buckets.clear();
  }
}

export type RoomCreationCheck =
  | { allowed: true }
  | { allowed: false; code: 'MAX_ROOMS_REACHED' | 'RATE_LIMITED'; message: string };

export class RateLimiter {
  private readonly roomCreationLimiter: SlidingWindowLimiter;
  private readonly wsMessageLimiter: SlidingWindowLimiter;
  private readonly chatMessageLimiter: SlidingWindowLimiter;
  private readonly connectionsByIp = new Map<string, number>();
  readonly maxActiveRooms: number;
  readonly maxConnectionsPerIp: number;

  constructor(config?: RateLimitConfig, nowFn: () => number = Date.now) {
    const resolved: Required<RateLimitConfig> = {
      ...DEFAULT_RATE_LIMIT_CONFIG,
      ...config,
    };

    this.maxActiveRooms = resolved.maxActiveRooms;
    this.maxConnectionsPerIp = resolved.maxConnectionsPerIp;
    this.roomCreationLimiter = new SlidingWindowLimiter(
      resolved.roomCreationMax,
      resolved.roomCreationWindowMs,
      nowFn,
    );
    this.wsMessageLimiter = new SlidingWindowLimiter(
      resolved.wsMessageMax,
      resolved.wsMessageWindowMs,
      nowFn,
    );
    this.chatMessageLimiter = new SlidingWindowLimiter(
      resolved.chatMessageMax,
      resolved.chatMessageWindowMs,
      nowFn,
    );
  }

  canCreateRoom(ip: string, activeRoomCount: number): RoomCreationCheck {
    if (activeRoomCount >= this.maxActiveRooms) {
      return {
        allowed: false,
        code: 'MAX_ROOMS_REACHED',
        message: 'Server has reached its maximum number of active rooms. Please try again later.',
      };
    }

    if (!this.roomCreationLimiter.allow(ip)) {
      return {
        allowed: false,
        code: 'RATE_LIMITED',
        message: 'Too many rooms created recently. Please wait a moment and try again.',
      };
    }

    return { allowed: true };
  }

  canSendWsMessage(socketId: string): boolean {
    return this.wsMessageLimiter.allow(socketId);
  }

  canSendChatMessage(socketId: string): boolean {
    return this.chatMessageLimiter.allow(socketId);
  }

  tryAcquireConnection(ip: string): boolean {
    if (this.maxConnectionsPerIp <= 0) {
      return false;
    }
    const current = this.connectionsByIp.get(ip) ?? 0;
    if (current >= this.maxConnectionsPerIp) {
      return false;
    }
    this.connectionsByIp.set(ip, current + 1);
    return true;
  }

  releaseConnection(ip: string): void {
    const current = this.connectionsByIp.get(ip);
    if (current === undefined) {
      return;
    }
    if (current <= 1) {
      this.connectionsByIp.delete(ip);
    } else {
      this.connectionsByIp.set(ip, current - 1);
    }
  }

  getConnectionCount(ip: string): number {
    return this.connectionsByIp.get(ip) ?? 0;
  }

  releaseSocket(socketId: string): void {
    this.wsMessageLimiter.delete(socketId);
    this.chatMessageLimiter.delete(socketId);
  }

  prune(): void {
    this.roomCreationLimiter.prune();
    this.wsMessageLimiter.prune();
    this.chatMessageLimiter.prune();
  }

  clear(): void {
    this.roomCreationLimiter.clear();
    this.wsMessageLimiter.clear();
    this.chatMessageLimiter.clear();
    this.connectionsByIp.clear();
  }
}
