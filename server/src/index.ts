import crypto from 'node:crypto';
import fs from 'node:fs';
import type { IncomingMessage } from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import compress from '@fastify/compress';
import cors from '@fastify/cors';
import helmet from '@fastify/helmet';
import fastifyStatic from '@fastify/static';
import Fastify, { type FastifyInstance } from 'fastify';
import { WebSocket, WebSocketServer, type RawData } from 'ws';
import {
  AnalyzeBidRequestSchema,
  AnalyzePlayRequestSchema,
  ClientMessageSchema,
  createGame,
  type BotStrategy,
  type ServerMessage,
} from '@handz/shared';
import {
  BiddingCoachService,
  type BiddingCoachOptions,
} from './biddingCoach.js';
import { PlayCoachService, type PlayCoachOptions } from './playCoach.js';
import {
  DEFAULT_RATE_LIMIT_CONFIG,
  SlidingWindowLimiter,
  type RateLimitConfig,
} from './rateLimit.js';
import { RoomManager, type ClientConnection } from './roomManager.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const DEFAULT_CLIENT_DIST_DIR = path.resolve(__dirname, '../../client/dist');

export interface CreateServerOptions {
  port?: number;
  host?: string;
  logger?: boolean;
  clientDistDir?: string;
  botMoveDelayMs?: number;
  trickCompleteDelayMs?: number;
  roomIdleTtlMs?: number;
  cleanupIntervalMs?: number;
  /** Grace period in ms before auto-transferring host after disconnect. Default: 45_000 */
  hostDisconnectGraceMs?: number;
  /** TTL in ms before evicting stale disconnected members. Default: 5 * 60 * 1000 */
  disconnectedMemberTtlMs?: number;
  /** Interval in ms for WebSocket ping/pong heartbeat. Default: 25_000 */
  heartbeatIntervalMs?: number;
  /** Max concurrent WebSocket connections per IP. Overrides rateLimit.maxConnectionsPerIp */
  maxConnectionsPerIp?: number;
  /** Explicit allow-list of Origin values; defaults to parsing process.env.ALLOWED_ORIGIN */
  allowedOrigins?: string[];
  /**
   * When true (default in NODE_ENV === 'production' if allowedOrigins is unset),
   * rejects cross-origin /ws upgrade requests whose Origin host differs from Host.
   * Pass false (or set ALLOWED_ORIGIN=*) to explicitly bypass.
   */
  enforceProductionOrigin?: boolean;
  /** Trust reverse-proxy X-Forwarded-For header; defaults to TRUST_PROXY or Cloud Run K_SERVICE */
  trustProxy?: boolean;
  rateLimit?: RateLimitConfig;
  biddingCoach?: BiddingCoachOptions;
  playCoach?: PlayCoachOptions;
  botStrategy?: BotStrategy;
  createGameFn?: typeof createGame;
  onError?: (err: unknown, context: string) => void;
}

export interface StartedServerInfo {
  port: number;
  host: string;
  url: string;
  wsUrl: string;
}

export interface HandzServer {
  fastify: FastifyInstance;
  wss: WebSocketServer;
  roomManager: RoomManager;
  start: () => Promise<StartedServerInfo>;
  close: () => Promise<void>;
}

function resolveTrustProxy(override?: boolean): boolean {
  if (override !== undefined) {
    return override;
  }
  const envTrust = process.env.TRUST_PROXY?.trim().toLowerCase();
  if (envTrust !== undefined && envTrust !== '' && envTrust !== '0' && envTrust !== 'false') {
    return true;
  }
  if (process.env.K_SERVICE && process.env.K_SERVICE.trim().length > 0) {
    return true;
  }
  return false;
}

interface ResolvedOriginPolicy {
  allowedOriginSet: Set<string> | null;
  allowAnyOrigin: boolean;
}

function resolveAllowedOrigins(override?: string[]): ResolvedOriginPolicy {
  const rawList =
    override !== undefined
      ? override
      : process.env.ALLOWED_ORIGIN
        ? process.env.ALLOWED_ORIGIN.split(',')
        : null;

  if (!rawList) {
    return { allowedOriginSet: null, allowAnyOrigin: false };
  }

  const normalized = rawList
    .map((entry) => entry.trim().replace(/\/+$/, ''))
    .filter((entry) => entry.length > 0);

  if (normalized.includes('*')) {
    return { allowedOriginSet: null, allowAnyOrigin: true };
  }

  return {
    allowedOriginSet: normalized.length > 0 ? new Set(normalized) : null,
    allowAnyOrigin: false,
  };
}

function isSameOriginHost(
  rawOrigin: string | string[],
  rawHost: string | undefined,
): boolean {
  if (typeof rawOrigin !== 'string' || typeof rawHost !== 'string') {
    return false;
  }
  const trimmedOrigin = rawOrigin.trim();
  const trimmedHost = rawHost.trim();
  if (!trimmedOrigin || !trimmedHost || /[\s/@\\]/.test(trimmedHost)) {
    return false;
  }

  let originUrl: URL;
  try {
    originUrl = new URL(trimmedOrigin);
  } catch {
    return false;
  }
  if (originUrl.protocol !== 'http:' && originUrl.protocol !== 'https:') {
    return false;
  }

  let hostUrl: URL;
  try {
    hostUrl = new URL(`${originUrl.protocol}//${trimmedHost}`);
  } catch {
    return false;
  }

  return originUrl.host.toLowerCase() === hostUrl.host.toLowerCase();
}

function extractClientIp(request: IncomingMessage, trustProxy: boolean): string {
  if (trustProxy) {
    const forwarded = request.headers['x-forwarded-for'];
    const rawValues = Array.isArray(forwarded)
      ? forwarded
      : typeof forwarded === 'string'
        ? [forwarded]
        : [];
    const ips: string[] = [];
    for (const val of rawValues) {
      for (const part of val.split(',')) {
        const trimmed = part.trim();
        if (trimmed.length > 0) {
          ips.push(trimmed);
        }
      }
    }
    const rightMost = ips[ips.length - 1];
    if (rightMost) {
      return rightMost;
    }
  }
  return request.socket.remoteAddress ?? 'unknown';
}

function rawDataToString(data: RawData): string {
  if (typeof data === 'string') {
    return data;
  }
  if (Buffer.isBuffer(data)) {
    return data.toString('utf8');
  }
  if (Array.isArray(data)) {
    return Buffer.concat(data).toString('utf8');
  }
  return Buffer.from(data).toString('utf8');
}

function sendWsMessage(ws: WebSocket, message: ServerMessage): void {
  if (ws.readyState === WebSocket.OPEN) {
    ws.send(JSON.stringify(message));
  }
}

export async function createServer(
  options: CreateServerOptions = {},
): Promise<HandzServer> {
  const port = options.port ?? (Number(process.env.PORT) || 8080);
  const host = options.host ?? '0.0.0.0';
  const startedAt = Date.now();
  const trustProxy = resolveTrustProxy(options.trustProxy);
  const { allowedOriginSet, allowAnyOrigin } = resolveAllowedOrigins(
    options.allowedOrigins,
  );
  const isProduction = process.env.NODE_ENV === 'production';
  const enforceSameOriginInProduction =
    allowedOriginSet === null &&
    !allowAnyOrigin &&
    isProduction &&
    options.enforceProductionOrigin !== false;
  const heartbeatIntervalMs = options.heartbeatIntervalMs ?? 25_000;

  const fastify = Fastify({
    logger: options.logger ?? false,
    trustProxy,
  });

  await fastify.register(helmet, {
    crossOriginEmbedderPolicy: false,
    contentSecurityPolicy: {
      directives: {
        defaultSrc: ["'self'"],
        scriptSrc: ["'self'"],
        styleSrc: ["'self'", "'unsafe-inline'", 'https://fonts.googleapis.com'],
        fontSrc: ["'self'", 'https://fonts.gstatic.com'],
        imgSrc: ["'self'", 'data:'],
        connectSrc: ["'self'", 'ws:', 'wss:'],
        objectSrc: ["'none'"],
        baseUri: ["'self'"],
        frameAncestors: ["'none'"],
        // Allow local HTTP + ws:// development/self-hosting without forcing HTTPS upgrades
        upgradeInsecureRequests: null,
      },
    },
  });

  await fastify.register(cors, {
    origin: allowedOriginSet
      ? (origin, cb) => {
          // Allow same-origin / non-CORS requests without an Origin header (e.g., healthchecks)
          if (!origin) {
            cb(null, true);
            return;
          }
          const normalized = origin.trim().replace(/\/+$/, '');
          cb(null, allowedOriginSet.has(normalized));
        }
      : enforceSameOriginInProduction
        ? false
        : true,
  });

  await fastify.register(compress, {
    global: true,
    threshold: 1024,
  });

  const rateLimitConfig: RateLimitConfig | undefined =
    options.maxConnectionsPerIp !== undefined
      ? {
          ...options.rateLimit,
          maxConnectionsPerIp: options.maxConnectionsPerIp,
        }
      : options.rateLimit;

  const roomManager = new RoomManager({
    botMoveDelayMs: options.botMoveDelayMs,
    trickCompleteDelayMs: options.trickCompleteDelayMs,
    roomIdleTtlMs: options.roomIdleTtlMs,
    cleanupIntervalMs: options.cleanupIntervalMs,
    hostDisconnectGraceMs: options.hostDisconnectGraceMs,
    disconnectedMemberTtlMs: options.disconnectedMemberTtlMs,
    rateLimit: rateLimitConfig,
    botStrategy: options.botStrategy,
    createGameFn: options.createGameFn,
    onError: (err, ctx) => {
      fastify.log.error(err, ctx);
      options.onError?.(err, ctx);
    },
  });

  const biddingCoach = new BiddingCoachService({
    ...options.biddingCoach,
    onFallback: (reason, err) => {
      fastify.log.warn({ reason, err }, 'Bidding coach fell back to deterministic engine');
      options.biddingCoach?.onFallback?.(reason, err);
    },
  });

  const playCoach = new PlayCoachService({
    ...options.playCoach,
    onFallback: (reason, err) => {
      fastify.log.warn({ reason, err }, 'Play coach fell back to deterministic engine');
      options.playCoach?.onFallback?.(reason, err);
    },
  });

  const analyzeBidLimiter = new SlidingWindowLimiter(
    rateLimitConfig?.analyzeBidMax ?? DEFAULT_RATE_LIMIT_CONFIG.analyzeBidMax,
    rateLimitConfig?.analyzeBidWindowMs ??
      DEFAULT_RATE_LIMIT_CONFIG.analyzeBidWindowMs,
  );

  // ==========================================================================
  // REST Endpoints
  // ==========================================================================

  fastify.get('/api/health', async () => {
    return {
      ok: true,
      rooms: roomManager.activeRoomCount,
      uptimeSeconds: Math.floor((Date.now() - startedAt) / 1000),
    };
  });

  fastify.get('/api/rooms', async () => {
    return {
      rooms: roomManager.getPublicRoomSummaries(),
    };
  });

  fastify.post('/api/analyze-bid', async (request, reply) => {
    const clientIp = extractClientIp(request.raw, trustProxy);
    if (!analyzeBidLimiter.allow(clientIp)) {
      return reply.code(429).send({
        error: 'RATE_LIMITED',
        message: 'Too many bidding coach requests. Please wait a moment.',
      });
    }

    const validated = AnalyzeBidRequestSchema.safeParse(request.body);
    if (!validated.success) {
      const issue = validated.error.issues[0];
      return reply.code(400).send({
        error: 'INVALID_REQUEST',
        message: issue
          ? `${issue.path.join('.') || 'body'}: ${issue.message}`
          : 'Invalid analyze-bid request payload.',
      });
    }

    const { view } = validated.data;
    if (
      view.level === 1 ||
      (view.phase !== 'bidding' && view.phase !== 'choose_strain')
    ) {
      return reply.code(400).send({
        error: 'BIDDING_PHASE_REQUIRED',
        message:
          'Bidding analysis is only available during bidding or strain selection on Levels 2–10.',
      });
    }

    const response = await biddingCoach.analyze(validated.data);
    return reply.code(200).send(response);
  });

  fastify.post('/api/analyze-play', async (request, reply) => {
    const clientIp = extractClientIp(request.raw, trustProxy);
    if (!analyzeBidLimiter.allow(clientIp)) {
      return reply.code(429).send({
        error: 'RATE_LIMITED',
        message: 'Too many play coach requests. Please wait a moment.',
      });
    }

    const validated = AnalyzePlayRequestSchema.safeParse(request.body);
    if (!validated.success) {
      const issue = validated.error.issues[0];
      return reply.code(400).send({
        error: 'INVALID_REQUEST',
        message: issue
          ? `${issue.path.join('.') || 'body'}: ${issue.message}`
          : 'Invalid analyze-play request payload.',
      });
    }

    const { view } = validated.data;
    if (view.phase !== 'playing') {
      return reply.code(400).send({
        error: 'PLAYING_PHASE_REQUIRED',
        message: 'Card play analysis is only available during trick play.',
      });
    }

    const response = await playCoach.analyze(validated.data);
    return reply.code(200).send(response);
  });

  // ==========================================================================
  // Static Frontend Serving + SPA Fallback
  // ==========================================================================

  const clientDistDir = options.clientDistDir ?? DEFAULT_CLIENT_DIST_DIR;
  const hasClientDist =
    fs.existsSync(clientDistDir) &&
    fs.existsSync(path.join(clientDistDir, 'index.html'));

  if (hasClientDist) {
    await fastify.register(fastifyStatic, {
      root: clientDistDir,
      prefix: '/',
      wildcard: false,
      cacheControl: false,
      setHeaders: (reply, filePath) => {
        const relative = path
          .relative(clientDistDir, filePath)
          .split(path.sep)
          .join('/');
        if (relative.startsWith('assets/')) {
          reply.header('Cache-Control', 'public, max-age=31536000, immutable');
        } else if (relative === 'index.html') {
          reply.header('Cache-Control', 'no-cache');
        }
      },
    });
  }

  fastify.setNotFoundHandler((request, reply) => {
    const pathname = request.url.split('?')[0] ?? request.url;
    if (
      hasClientDist &&
      request.method === 'GET' &&
      !pathname.startsWith('/api') &&
      !pathname.startsWith('/ws')
    ) {
      reply.header('Cache-Control', 'no-cache');
      return reply.sendFile('index.html');
    }
    return reply.code(404).send({ error: 'Not Found' });
  });

  // ==========================================================================
  // WebSocket Gateway (/ws)
  // ==========================================================================

  const wss = new WebSocketServer({
    noServer: true,
    maxPayload: 16 * 1024,
  });

  const aliveSockets = new WeakMap<WebSocket, boolean>();
  const heartbeatTimer =
    heartbeatIntervalMs > 0
      ? setInterval(() => {
          for (const client of wss.clients) {
            if (client.readyState !== WebSocket.OPEN) {
              continue;
            }
            if (aliveSockets.get(client) === false) {
              client.terminate();
              continue;
            }
            aliveSockets.set(client, false);
            try {
              client.ping();
            } catch {
              client.terminate();
            }
          }
        }, heartbeatIntervalMs)
      : null;
  heartbeatTimer?.unref();

  fastify.server.on('upgrade', (request, socket, head) => {
    let pathname = '/';
    try {
      pathname = new URL(request.url ?? '/', 'http://localhost').pathname;
    } catch {
      socket.destroy();
      return;
    }

    if (pathname !== '/ws') {
      socket.destroy();
      return;
    }

    if (allowedOriginSet) {
      const rawOrigin = request.headers.origin;
      const origin =
        typeof rawOrigin === 'string'
          ? rawOrigin.trim().replace(/\/+$/, '')
          : '';
      if (!origin || !allowedOriginSet.has(origin)) {
        socket.write('HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n');
        socket.destroy();
        return;
      }
    } else if (
      enforceSameOriginInProduction &&
      request.headers.origin !== undefined
    ) {
      if (!isSameOriginHost(request.headers.origin, request.headers.host)) {
        socket.write('HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n');
        socket.destroy();
        return;
      }
    }

    const clientIp = extractClientIp(request, trustProxy);
    if (!roomManager.tryAcquireWsConnection(clientIp)) {
      socket.write('HTTP/1.1 429 Too Many Requests\r\nConnection: close\r\n\r\n');
      socket.destroy();
      return;
    }

    let released = false;
    const releaseConnection = () => {
      if (released) return;
      released = true;
      roomManager.releaseWsConnection(clientIp);
    };
    socket.once('close', releaseConnection);

    wss.handleUpgrade(request, socket, head, (ws) => {
      ws.once('close', releaseConnection);
      wss.emit('connection', ws, request);
    });
  });

  wss.on('connection', (ws: WebSocket, request: IncomingMessage) => {
    aliveSockets.set(ws, true);
    ws.on('pong', () => {
      aliveSockets.set(ws, true);
    });

    const conn: ClientConnection = {
      id: crypto.randomUUID(),
      ip: extractClientIp(request, trustProxy),
      send: (message: ServerMessage) => sendWsMessage(ws, message),
      isOpen: () => ws.readyState === WebSocket.OPEN,
    };

    ws.on('message', (raw: RawData) => {
      if (!roomManager.checkWsRateLimit(conn.id)) {
        conn.send({
          type: 'ERROR',
          code: 'RATE_LIMITED',
          message: 'Too many messages sent too quickly. Please slow down.',
        });
        return;
      }

      let parsed: unknown;
      try {
        parsed = JSON.parse(rawDataToString(raw));
      } catch {
        conn.send({
          type: 'ERROR',
          code: 'INVALID_JSON',
          message: 'Message payload must be valid JSON.',
        });
        return;
      }

      const validated = ClientMessageSchema.safeParse(parsed);
      if (!validated.success) {
        const issue = validated.error.issues[0];
        const detail = issue
          ? `${issue.path.join('.') || 'payload'}: ${issue.message}`
          : 'Invalid message payload.';
        conn.send({
          type: 'ERROR',
          code: 'INVALID_MESSAGE',
          message: detail,
        });
        return;
      }

      try {
        roomManager.handleMessage(conn, validated.data);
      } catch (err) {
        fastify.log.error(err, 'Unhandled error in RoomManager.handleMessage');
        conn.send({
          type: 'ERROR',
          code: 'INTERNAL_ERROR',
          message: 'An unexpected server error occurred.',
        });
      }
    });

    ws.on('close', () => {
      roomManager.handleDisconnect(conn);
    });

    ws.on('error', () => {
      roomManager.handleDisconnect(conn);
    });
  });

  let closed = false;
  const cleanupAll = async (): Promise<void> => {
    if (closed) return;
    closed = true;

    if (heartbeatTimer !== null) {
      clearInterval(heartbeatTimer);
    }

    roomManager.destroy();
    analyzeBidLimiter.clear();

    for (const client of wss.clients) {
      client.terminate();
    }

    await new Promise<void>((resolve) => {
      wss.close(() => resolve());
    });
  };

  fastify.addHook('onClose', async () => {
    await cleanupAll();
  });

  const start = async (): Promise<StartedServerInfo> => {
    await fastify.listen({ port, host });
    const address = fastify.server.address();
    const actualPort =
      typeof address === 'object' && address !== null ? address.port : port;
    const connectHost = host === '0.0.0.0' ? '127.0.0.1' : host;
    return {
      port: actualPort,
      host,
      url: `http://${connectHost}:${actualPort}`,
      wsUrl: `ws://${connectHost}:${actualPort}/ws`,
    };
  };

  const close = async (): Promise<void> => {
    await cleanupAll();
    await fastify.close();
  };

  return {
    fastify,
    wss,
    roomManager,
    start,
    close,
  };
}

// Auto-start when invoked directly as main entrypoint (not when imported in tests)
const isDirectMain =
  process.argv[1] !== undefined &&
  path.resolve(process.argv[1]) === __filename;

if (isDirectMain) {
  const port = Number(process.env.PORT) || 8080;
  createServer({ port, host: '0.0.0.0', logger: true })
    .then(async (handzServer) => {
      const info = await handzServer.start();
      handzServer.fastify.log.info(
        `Handz multiplayer server listening on ${info.host}:${info.port}`,
      );

      const shutdown = () => {
        void handzServer.close().finally(() => {
          process.exit(0);
        });
      };

      process.on('SIGINT', shutdown);
      process.on('SIGTERM', shutdown);
    })
    .catch((err) => {
      console.error('Failed to start Handz server:', err);
      process.exit(1);
    });
}
