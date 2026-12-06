import fs from 'node:fs/promises';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import { afterEach, describe, expect, it } from 'vitest';
import WebSocket from 'ws';
import {
  RANKS,
  ServerMessageSchema,
  baselineBot,
  cardKey,
  createGame,
  type BotStrategy,
  type Card,
  type ClientMessage,
  type SanitizedGameView,
  type Seat,
  type ServerMessage,
} from '@handz/shared';

const passOnlyBot: BotStrategy = {
  ...baselineBot,
  name: 'pass-only-test',
  chooseBid: () => 'P',
};
import { createServer, type HandzServer, type StartedServerInfo } from '../index.js';

type ServerMessageOf<T extends ServerMessage['type']> = Extract<
  ServerMessage,
  { type: T }
>;

class TestWsClient {
  private readonly ws: WebSocket;
  private readonly messages: ServerMessage[] = [];
  private cursor = 0;
  private readonly waiters: Array<{
    predicate: (msg: ServerMessage) => boolean;
    resolve: (msg: ServerMessage) => void;
    reject: (err: Error) => void;
    timer: ReturnType<typeof setTimeout>;
  }> = [];

  private constructor(ws: WebSocket) {
    this.ws = ws;
    ws.on('message', (raw) => {
      const text = typeof raw === 'string' ? raw : raw.toString('utf8');
      const parsed = ServerMessageSchema.parse(JSON.parse(text));
      this.messages.push(parsed);
      this.flushWaiters();
    });
  }

  static async connect(
    wsUrl: string,
    headers?: Record<string, string>,
  ): Promise<TestWsClient> {
    const ws = new WebSocket(wsUrl, headers ? { headers } : undefined);
    const client = new TestWsClient(ws);
    await new Promise<void>((resolve, reject) => {
      ws.once('open', () => resolve());
      ws.once('error', (err) => reject(err));
    });
    return client;
  }

  send(msg: ClientMessage): void {
    this.ws.send(JSON.stringify(msg));
  }

  sendRaw(raw: string): void {
    this.ws.send(raw);
  }

  async waitFor<T extends ServerMessage>(
    predicate: (msg: ServerMessage) => msg is T,
    timeoutMs?: number,
  ): Promise<T>;
  async waitFor(
    predicate: (msg: ServerMessage) => boolean,
    timeoutMs?: number,
  ): Promise<ServerMessage>;
  async waitFor(
    predicate: (msg: ServerMessage) => boolean,
    timeoutMs = 3000,
  ): Promise<ServerMessage> {
    for (let i = this.cursor; i < this.messages.length; i++) {
      const msg = this.messages[i]!;
      if (predicate(msg)) {
        this.cursor = i + 1;
        return msg;
      }
    }

    return new Promise<ServerMessage>((resolve, reject) => {
      const timer = setTimeout(() => {
        const idx = this.waiters.findIndex((w) => w.resolve === resolve);
        if (idx !== -1) this.waiters.splice(idx, 1);
        reject(
          new Error(
            `Timed out waiting for WebSocket message after ${timeoutMs}ms. Received types: [${this.messages.map((m) => m.type).join(', ')}]`,
          ),
        );
      }, timeoutMs);

      this.waiters.push({ predicate, resolve, reject, timer });
    });
  }

  waitForType<T extends ServerMessage['type']>(
    type: T,
    extraPredicate?: (msg: ServerMessageOf<T>) => boolean,
    timeoutMs = 3000,
  ): Promise<ServerMessageOf<T>> {
    return this.waitFor(
      (msg): msg is ServerMessageOf<T> =>
        msg.type === type &&
        (extraPredicate ? extraPredicate(msg as ServerMessageOf<T>) : true),
      timeoutMs,
    );
  }

  latestGameView(): SanitizedGameView | null {
    for (let i = this.messages.length - 1; i >= 0; i--) {
      const msg = this.messages[i]!;
      if (msg.type === 'GAME_VIEW') {
        return msg.view;
      }
    }
    return null;
  }

  latestRoomState(): ServerMessageOf<'ROOM_STATE'>['room'] | null {
    for (let i = this.messages.length - 1; i >= 0; i--) {
      const msg = this.messages[i]!;
      if (msg.type === 'ROOM_STATE') {
        return msg.room;
      }
    }
    return null;
  }

  chatMessages(): Array<ServerMessageOf<'CHAT_MESSAGE'>['message']> {
    const out: Array<ServerMessageOf<'CHAT_MESSAGE'>['message']> = [];
    for (const msg of this.messages) {
      if (msg.type === 'CHAT_MESSAGE') {
        out.push(msg.message);
      }
    }
    return out;
  }

  countType(type: ServerMessage['type']): number {
    let count = 0;
    for (const msg of this.messages) {
      if (msg.type === type) {
        count += 1;
      }
    }
    return count;
  }

  async close(): Promise<void> {
    if (
      this.ws.readyState === WebSocket.CLOSED ||
      this.ws.readyState === WebSocket.CLOSING
    ) {
      return;
    }
    await new Promise<void>((resolve) => {
      this.ws.once('close', () => resolve());
      this.ws.close();
    });
  }

  private flushWaiters(): void {
    while (this.waiters.length > 0 && this.cursor < this.messages.length) {
      const waiter = this.waiters[0]!;
      let matchedIndex = -1;
      for (let i = this.cursor; i < this.messages.length; i++) {
        if (waiter.predicate(this.messages[i]!)) {
          matchedIndex = i;
          break;
        }
      }
      if (matchedIndex === -1) {
        return;
      }
      this.waiters.shift();
      clearTimeout(waiter.timer);
      const matched = this.messages[matchedIndex]!;
      this.cursor = matchedIndex + 1;
      waiter.resolve(matched);
    }
  }
}

async function delay(ms: number): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve, ms));
}

describe('Handz Multiplayer Server', () => {
  const servers: HandzServer[] = [];
  const clients: TestWsClient[] = [];

  async function bootServer(
    overrides?: Parameters<typeof createServer>[0],
  ): Promise<{ server: HandzServer; info: StartedServerInfo }> {
    const server = await createServer({
      port: 0,
      host: '127.0.0.1',
      botMoveDelayMs: 5,
      trickCompleteDelayMs: 10,
      ...overrides,
    });
    servers.push(server);
    const info = await server.start();
    return { server, info };
  }

  async function connectClient(
    wsUrl: string,
    headers?: Record<string, string>,
  ): Promise<TestWsClient> {
    const client = await TestWsClient.connect(wsUrl, headers);
    clients.push(client);
    return client;
  }

  afterEach(async () => {
    while (clients.length > 0) {
      const c = clients.pop()!;
      await c.close();
    }
    while (servers.length > 0) {
      const s = servers.pop()!;
      await s.close();
    }
  });

  // ==========================================================================
  // 1. Health & Public/Private Room Listing
  // ==========================================================================
  it('serves GET /api/health and exposes only public rooms on GET /api/rooms', async () => {
    const { info } = await bootServer();

    const healthRes = await fetch(`${info.url}/api/health`);
    expect(healthRes.status).toBe(200);
    const health = (await healthRes.json()) as {
      ok: boolean;
      rooms: number;
      uptimeSeconds: number;
    };
    expect(health.ok).toBe(true);
    expect(health.rooms).toBe(0);
    expect(health.uptimeSeconds).toBeGreaterThanOrEqual(0);

    const c1 = await connectClient(info.wsUrl);
    const c2 = await connectClient(info.wsUrl);

    c1.send({
      type: 'CREATE_ROOM',
      nickname: 'Alice',
      mode: 'bidding',
      visibility: 'public',
    });
    const pubSession = await c1.waitForType('SESSION_READY');
    expect(pubSession.roomCode).toMatch(/^[ABCDEFGHJKLMNPQRSTUVWXYZ23456789]{6}$/);

    c2.send({
      type: 'CREATE_ROOM',
      nickname: 'SecretHost',
      mode: 'quick',
      visibility: 'private',
    });
    const privSession = await c2.waitForType('SESSION_READY');
    expect(privSession.roomCode).toMatch(/^[ABCDEFGHJKLMNPQRSTUVWXYZ23456789]{6}$/);

    const healthAfter = (await (await fetch(`${info.url}/api/health`)).json()) as {
      ok: boolean;
      rooms: number;
    };
    expect(healthAfter.rooms).toBe(2);

    const roomsRes = await fetch(`${info.url}/api/rooms`);
    expect(roomsRes.status).toBe(200);
    const roomsBody = (await roomsRes.json()) as {
      rooms: Array<{ code: string; visibility: string; hostNickname: string }>;
    };

    expect(roomsBody.rooms).toHaveLength(1);
    expect(roomsBody.rooms[0]?.code).toBe(pubSession.roomCode);
    expect(roomsBody.rooms[0]?.visibility).toBe('public');
    expect(roomsBody.rooms[0]?.hostNickname).toBe('Alice');
    expect(
      roomsBody.rooms.some((r) => r.code === privSession.roomCode),
    ).toBe(false);
  });

  // ==========================================================================
  // 2. Live Lobby Subscriptions
  // ==========================================================================
  it('pushes live LOBBY_ROOMS updates for public rooms and hides private rooms', async () => {
    const { info } = await bootServer();

    const lobbyWatcher = await connectClient(info.wsUrl);
    lobbyWatcher.send({ type: 'SUBSCRIBE_LOBBY' });
    const initial = await lobbyWatcher.waitForType('LOBBY_ROOMS');
    expect(initial.rooms).toEqual([]);

    const host = await connectClient(info.wsUrl);
    host.send({
      type: 'CREATE_ROOM',
      nickname: 'HostOne',
      mode: 'bidding',
      visibility: 'public',
    });
    const session = await host.waitForType('SESSION_READY');

    const afterCreate = await lobbyWatcher.waitForType(
      'LOBBY_ROOMS',
      (m) => m.rooms.length === 1,
    );
    expect(afterCreate.rooms[0]?.code).toBe(session.roomCode);
    expect(afterCreate.rooms[0]?.status).toBe('waiting');
    expect(afterCreate.rooms[0]?.humanCount).toBe(1);
    expect(afterCreate.rooms[0]?.openSeats).toBe(3);

    // Private room creation should NOT appear in lobby updates
    const privHost = await connectClient(info.wsUrl);
    privHost.send({
      type: 'CREATE_ROOM',
      nickname: 'PrivHost',
      mode: 'quick',
      visibility: 'private',
    });
    await privHost.waitForType('SESSION_READY');

    // Host locks seats & starts public room -> lobby receives status 'playing'
    host.send({ type: 'LOCK_SEATS', locked: true });
    const afterLock = await lobbyWatcher.waitForType(
      'LOBBY_ROOMS',
      (m) => m.rooms[0]?.seatsLocked === true,
    );
    expect(afterLock.rooms).toHaveLength(1);
    expect(afterLock.rooms[0]?.botCount).toBe(3);
    expect(afterLock.rooms[0]?.openSeats).toBe(0);

    host.send({ type: 'START_GAME' });
    const afterStart = await lobbyWatcher.waitForType(
      'LOBBY_ROOMS',
      (m) => m.rooms[0]?.status === 'playing',
    );
    expect(afterStart.rooms).toHaveLength(1);

    // Host leaves public room -> room closes -> lobby empties
    host.send({ type: 'LEAVE_ROOM' });
    const afterClose = await lobbyWatcher.waitForType(
      'LOBBY_ROOMS',
      (m) => m.rooms.length === 0,
    );
    expect(afterClose.rooms).toEqual([]);
  });

  // ==========================================================================
  // 3. Full 2-Human + 2-Bot Handz Bidding Game, Anti-Cheat, Dummy Control
  // ==========================================================================
  it('runs a full 2-human + 2-bot Handz Bidding game with strict hand isolation and human declarer controlling bot dummy', async () => {
    const { info } = await bootServer({ botStrategy: passOnlyBot });

    const southClient = await connectClient(info.wsUrl);
    const eastClient = await connectClient(info.wsUrl);

    // South creates room in bidding mode (Level 2: level-only auction; auto-seated at S)
    southClient.send({
      type: 'CREATE_ROOM',
      nickname: 'SouthHuman',
      mode: 'bidding',
      level: 2,
      visibility: 'public',
    });
    const southSession = await southClient.waitForType('SESSION_READY');
    await southClient.waitForType('ROOM_STATE');

    // South explicitly sends TAKE_SEAT 'S' (idempotent)
    southClient.send({ type: 'TAKE_SEAT', seat: 'S' });
    const southRoomState = await southClient.waitForType('ROOM_STATE');
    expect(southRoomState.room.yourSeat).toBe('S');

    // East joins and takes seat E
    eastClient.send({
      type: 'JOIN_ROOM',
      roomCode: southSession.roomCode,
      nickname: 'EastHuman',
    });
    await eastClient.waitForType('SESSION_READY');
    await eastClient.waitForType('ROOM_STATE');

    eastClient.send({ type: 'TAKE_SEAT', seat: 'E' });
    const eastSeated = await eastClient.waitForType(
      'ROOM_STATE',
      (m) => m.room.seats.E.type === 'human' && m.room.yourSeat === 'E',
    );
    expect(eastSeated.room.seats.S.type).toBe('human');
    expect(eastSeated.room.seats.E.type).toBe('human');
    expect(eastSeated.room.seats.N.type).toBe('open');
    expect(eastSeated.room.seats.W.type).toBe('open');

    // Host starts game -> N and W auto-filled with bots; dealer is S
    southClient.send({ type: 'START_GAME' });

    const startedRoom = await southClient.waitForType(
      'ROOM_STATE',
      (m) => m.room.status === 'playing',
    );
    expect(startedRoom.room.seats.N.type).toBe('bot');
    expect(startedRoom.room.seats.W.type).toBe('bot');

    const southStartView = await southClient.waitForType(
      'GAME_VIEW',
      (m) => m.view.phase === 'bidding' && m.view.currentTurn === 'S',
    );
    const eastStartView = await eastClient.waitForType(
      'GAME_VIEW',
      (m) => m.view.phase === 'bidding',
    );

    // Anti-cheat check #1: disjoint 13-card hands, no dummy/allHands/seed leaked during bidding
    expect(southStartView.view.yourHand).toHaveLength(13);
    expect(eastStartView.view.yourHand).toHaveLength(13);
    expect(southStartView.view.dummyHand).toBeNull();
    expect(southStartView.view.allHands).toBeNull();
    expect(southStartView.view.seed).toBeNull();
    expect(eastStartView.view.dummyHand).toBeNull();
    expect(eastStartView.view.allHands).toBeNull();
    expect(eastStartView.view.seed).toBeNull();

    const southKeys = new Set(southStartView.view.yourHand.map(cardKey));
    const eastKeys = new Set(eastStartView.view.yourHand.map(cardKey));
    for (const k of eastKeys) {
      expect(southKeys.has(k)).toBe(false);
    }

    // Competitive bidding: S bids 1 -> W (bot) passes -> N (bot) passes -> E bids 2
    southClient.send({ type: 'MAKE_BID', bid: '1' });

    // Wait for bots W and N to automatically pass so it becomes E's turn
    const eastBidTurn = await eastClient.waitForType(
      'GAME_VIEW',
      (m) =>
        m.view.phase === 'bidding' &&
        m.view.currentTurn === 'E' &&
        m.view.highestBid?.level === 1,
    );
    expect(eastBidTurn.view.canAct).toBe(true);
    expect(eastBidTurn.view.legalBids).toEqual(['P', '2', '3', '4', '5', '6', '7']);

    // E bids 2 -> S passes -> W (bot) passes -> N (bot) passes -> choose_strain for E
    eastClient.send({ type: 'MAKE_BID', bid: '2' });

    const southSecondBidTurn = await southClient.waitForType(
      'GAME_VIEW',
      (m) =>
        m.view.phase === 'bidding' &&
        m.view.currentTurn === 'S' &&
        m.view.highestBid?.level === 2,
    );
    expect(southSecondBidTurn.view.canAct).toBe(true);

    southClient.send({ type: 'MAKE_BID', bid: 'P' });

    // W and N bots pass -> E enters choose_strain
    const eastChooseStrain = await eastClient.waitForType(
      'GAME_VIEW',
      (m) => m.view.phase === 'choose_strain',
    );
    expect(eastChooseStrain.view.canAct).toBe(true);
    expect(eastChooseStrain.view.seed).toBeNull();
    expect(eastChooseStrain.view.highestBid).toEqual({
      seat: 'E',
      level: 2,
      doubled: 'none',
    });

    // E chooses Spades ('S') -> contract is 2S by E, dummy is W (bot!), opening lead is S (human!)
    eastClient.send({ type: 'CHOOSE_STRAIN', strain: 'S' });

    const southOpeningLead = await southClient.waitForType(
      'GAME_VIEW',
      (m) => m.view.phase === 'playing' && m.view.currentTurn === 'S',
    );
    expect(southOpeningLead.view.seed).toBeNull();
    expect(southOpeningLead.view.contract).toEqual({
      level: 2,
      strain: 'S',
      declarer: 'E',
      doubled: 'none',
      vulnerable: false,
    });
    expect(southOpeningLead.view.dummySeat).toBe('W');
    expect(southOpeningLead.view.dummyRevealed).toBe(false);
    expect(southOpeningLead.view.dummyHand).toBeNull();
    expect(southOpeningLead.view.canAct).toBe(true);

    // South leads first card -> dummy W is revealed AND it becomes W's turn controlled by E (human)!
    const openingCard = southOpeningLead.view.legalCards[0]!;
    southClient.send({ type: 'PLAY_CARD', card: openingCard });

    const eastDummyTurn = await eastClient.waitForType(
      'GAME_VIEW',
      (m) =>
        m.view.phase === 'playing' &&
        m.view.currentTurn === 'W' &&
        m.view.currentTrick.length === 1,
    );
    expect(eastDummyTurn.view.dummyRevealed).toBe(true);
    expect(eastDummyTurn.view.dummyHand).toHaveLength(13);
    expect(eastDummyTurn.view.activeControlSeat).toBe('E');
    expect(eastDummyTurn.view.canAct).toBe(true);
    expect(eastDummyTurn.view.legalCards.length).toBeGreaterThan(0);

    // CRITICAL CHECK: Wait well past botMoveDelayMs (5ms) to prove bot W does NOT override human declarer E!
    await delay(60);
    const latestEast = eastClient.latestGameView()!;
    expect(latestEast.currentTurn).toBe('W');
    expect(latestEast.currentTrick).toHaveLength(1);
    expect(latestEast.allHands).toBeNull();

    // Anti-cheat check #2 during play: neither S nor E ever sees each other's hand in yourHand or dummyHand
    const latestSouth = southClient.latestGameView()!;
    expect(latestSouth.allHands).toBeNull();
    expect(latestSouth.dummySeat).toBe('W');
    expect(latestSouth.dummyHand).toHaveLength(13);
    const dummyKeys = new Set(latestSouth.dummyHand!.map(cardKey));
    for (const c of latestEast.yourHand) {
      expect(dummyKeys.has(cardKey(c))).toBe(false);
    }

    // Play the rest of all 13 tricks to completion!
    let finished = false;
    let safetySteps = 0;

    while (!finished && safetySteps < 200) {
      safetySteps++;
      const sView = southClient.latestGameView();
      const eView = eastClient.latestGameView();

      if (sView?.phase === 'scored' && eView?.phase === 'scored') {
        finished = true;
        break;
      }

      if (sView?.phase === 'playing' && sView.canAct && sView.legalCards.length > 0) {
        // Verify anti-cheat on every single play
        expect(sView.allHands).toBeNull();
        expect(sView.seed).toBeNull();
        const prevCount =
          sView.completedTricksCount * 4 + sView.currentTrick.length;
        southClient.send({ type: 'PLAY_CARD', card: sView.legalCards[0]! });
        await southClient.waitForType(
          'GAME_VIEW',
          (m) =>
            m.view.phase === 'scored' ||
            m.view.completedTricksCount * 4 + m.view.currentTrick.length >
              prevCount,
        );
      } else if (
        eView?.phase === 'playing' &&
        eView.canAct &&
        eView.legalCards.length > 0
      ) {
        expect(eView.allHands).toBeNull();
        expect(eView.seed).toBeNull();
        const prevCount =
          eView.completedTricksCount * 4 + eView.currentTrick.length;
        eastClient.send({ type: 'PLAY_CARD', card: eView.legalCards[0]! });
        await eastClient.waitForType(
          'GAME_VIEW',
          (m) =>
            m.view.phase === 'scored' ||
            m.view.completedTricksCount * 4 + m.view.currentTrick.length >
              prevCount,
        );
      } else {
        // Bot N is playing; wait briefly for next GAME_VIEW
        await delay(15);
      }
    }

    expect(finished).toBe(true);
    const finalSouth = southClient.latestGameView()!;
    const finalEast = eastClient.latestGameView()!;
    expect(finalSouth.phase).toBe('scored');
    expect(finalSouth.nsTricks + finalSouth.ewTricks).toBe(13);
    expect(finalSouth.score).not.toBeNull();
    // Full 4 hands and integer deal seed revealed ONLY once phase === 'scored'
    expect(finalSouth.allHands).not.toBeNull();
    expect(finalEast.allHands).not.toBeNull();
    expect(typeof finalSouth.seed).toBe('number');
    expect(Number.isInteger(finalSouth.seed)).toBe(true);
    expect(finalEast.seed).toBe(finalSouth.seed);

    // Test REPLAY_HAND preserves same deal & dealer while masking seed until scored
    const originalSeed = finalSouth.seed;
    const originalDealer = finalSouth.dealer;
    const originalSouthHand = southStartView.view.yourHand.map(cardKey);
    southClient.send({ type: 'REPLAY_HAND' });
    const replayedView = await southClient.waitForType(
      'GAME_VIEW',
      (m) =>
        m.view.phase === 'bidding' &&
        m.view.dealNumber === finalSouth.dealNumber &&
        m.view.currentTurn === originalDealer,
    );
    expect(replayedView.view.seed).toBeNull();
    expect(replayedView.view.dealer).toBe(originalDealer);
    expect(replayedView.view.yourHand).toHaveLength(13);
    expect(replayedView.view.yourHand.map(cardKey)).toEqual(originalSouthHand);

    // Finish the replayed hand and confirm originalSeed is revealed again at 'scored'
    southClient.send({ type: 'MAKE_BID', bid: '1' });
    await eastClient.waitForType(
      'GAME_VIEW',
      (m) => m.view.phase === 'bidding' && m.view.currentTurn === 'E',
    );
    eastClient.send({ type: 'MAKE_BID', bid: 'P' });
    const southChooseReplayStrain = await southClient.waitForType(
      'GAME_VIEW',
      (m) => m.view.phase === 'choose_strain' && m.view.currentTurn === 'S',
    );
    expect(southChooseReplayStrain.view.seed).toBeNull();
    southClient.send({ type: 'CHOOSE_STRAIN', strain: 'NT' });

    let replayFinished = false;
    let replaySteps = 0;
    while (!replayFinished && replaySteps < 200) {
      replaySteps++;
      const sView = southClient.latestGameView();
      const eView = eastClient.latestGameView();
      if (sView?.phase === 'scored' && eView?.phase === 'scored') {
        replayFinished = true;
        break;
      }
      if (sView?.phase === 'playing' && sView.canAct && sView.legalCards.length > 0) {
        expect(sView.seed).toBeNull();
        const prevCount =
          sView.completedTricksCount * 4 + sView.currentTrick.length;
        southClient.send({ type: 'PLAY_CARD', card: sView.legalCards[0]! });
        await southClient.waitForType(
          'GAME_VIEW',
          (m) =>
            m.view.phase === 'scored' ||
            m.view.completedTricksCount * 4 + m.view.currentTrick.length >
              prevCount,
        );
      } else if (
        eView?.phase === 'playing' &&
        eView.canAct &&
        eView.legalCards.length > 0
      ) {
        expect(eView.seed).toBeNull();
        const prevCount =
          eView.completedTricksCount * 4 + eView.currentTrick.length;
        eastClient.send({ type: 'PLAY_CARD', card: eView.legalCards[0]! });
        await eastClient.waitForType(
          'GAME_VIEW',
          (m) =>
            m.view.phase === 'scored' ||
            m.view.completedTricksCount * 4 + m.view.currentTrick.length >
              prevCount,
        );
      } else {
        await delay(15);
      }
    }
    expect(replayFinished).toBe(true);
    expect(southClient.latestGameView()?.seed).toBe(originalSeed);
    expect(eastClient.latestGameView()?.seed).toBe(originalSeed);

    // Test NEXT_HAND rotates dealer clockwise (S -> W) and increments dealNumber
    southClient.send({ type: 'NEXT_HAND' });
    const nextHandView = await southClient.waitForType(
      'GAME_VIEW',
      (m) => m.view.dealNumber === replayedView.view.dealNumber + 1,
    );
    expect(nextHandView.view.dealer).toBe('W');
    expect(nextHandView.view.seed).toBeNull();
  });

  // ==========================================================================
  // 4. Disconnect + RECONNECT_ROOM Recovery
  // ==========================================================================
  it('preserves seat and hand on disconnect and restores cleanly via RECONNECT_ROOM', async () => {
    const { info } = await bootServer();

    const host = await connectClient(info.wsUrl);
    const guest = await connectClient(info.wsUrl);

    host.send({
      type: 'CREATE_ROOM',
      nickname: 'Host',
      mode: 'bidding',
      level: 2,
      visibility: 'private',
    });
    const hostSession = await host.waitForType('SESSION_READY');
    await host.waitForType('ROOM_STATE');

    guest.send({
      type: 'JOIN_ROOM',
      roomCode: hostSession.roomCode,
      nickname: 'Guest',
    });
    const guestSession = await guest.waitForType('SESSION_READY');
    await guest.waitForType('ROOM_STATE');

    guest.send({ type: 'TAKE_SEAT', seat: 'E' });
    await guest.waitForType('ROOM_STATE', (m) => m.room.yourSeat === 'E');

    host.send({ type: 'START_GAME' });
    const guestGameBefore = await guest.waitForType(
      'GAME_VIEW',
      (m) => m.view.phase === 'bidding',
    );
    const handBeforeDisconnect = guestGameBefore.view.yourHand.map(cardKey);
    expect(handBeforeDisconnect).toHaveLength(13);

    // Guest abruptly disconnects
    await guest.close();

    // Host sees Guest marked disconnected but seat E preserved
    const hostSeesDisconnect = await host.waitForType(
      'ROOM_STATE',
      (m) =>
        m.room.seats.E.type === 'human' && m.room.seats.E.connected === false,
    );
    expect(hostSeesDisconnect.room.seats.E.playerId).toBe(guestSession.playerId);

    // Guest reconnects on a brand-new WebSocket with sessionToken
    const guestReconnected = await connectClient(info.wsUrl);
    guestReconnected.send({
      type: 'RECONNECT_ROOM',
      roomCode: hostSession.roomCode,
      sessionToken: guestSession.sessionToken,
    });

    const reSession = await guestReconnected.waitForType('SESSION_READY');
    expect(reSession.playerId).toBe(guestSession.playerId);

    const reRoom = await guestReconnected.waitForType('ROOM_STATE');
    expect(reRoom.room.yourSeat).toBe('E');
    expect(reRoom.room.seats.E.connected).toBe(true);

    const reGame = await guestReconnected.waitForType('GAME_VIEW');
    expect(reGame.view.viewerSeat).toBe('E');
    expect(reGame.view.yourHand.map(cardKey)).toEqual(handBeforeDisconnect);
  });

  // ==========================================================================
  // 5. Host KICK_PLAYER, Mid-Game Bot Sub-In, Quick Phrases & Free Chat Guard
  // ==========================================================================
  it('supports KICK_PLAYER, SET_SEAT_BOT mid-game takeover, SEND_QUICK_PHRASE, and blocks SEND_CHAT on public rooms', async () => {
    const { info } = await bootServer({ botStrategy: passOnlyBot });

    const host = await connectClient(info.wsUrl);
    const p2 = await connectClient(info.wsUrl);
    const p3 = await connectClient(info.wsUrl);

    // Create public room (allowFreeChat defaults to false)
    host.send({
      type: 'CREATE_ROOM',
      nickname: 'Host',
      mode: 'bidding',
      level: 2,
      visibility: 'public',
    });
    const hostSession = await host.waitForType('SESSION_READY');
    const initialRoom = await host.waitForType('ROOM_STATE');
    expect(initialRoom.room.allowFreeChat).toBe(false);

    // Free chat blocked on public room
    host.send({ type: 'SEND_CHAT', text: 'Hello everyone!' });
    const chatBlockedErr = await host.waitForType('ERROR');
    expect(chatBlockedErr.code).toBe('CHAT_DISABLED');

    // Quick phrase ALWAYS allowed
    host.send({ type: 'SEND_QUICK_PHRASE', phraseId: 'good_luck' });
    const qpMsg = await host.waitForType('CHAT_MESSAGE');
    expect(qpMsg.message.kind).toBe('quick_phrase');
    expect(qpMsg.message.text).toBe('Good luck!');
    expect(qpMsg.message.quickPhraseId).toBe('good_luck');

    // Host enables free chat via UPDATE_ROOM_SETTINGS -> SEND_CHAT succeeds
    host.send({ type: 'UPDATE_ROOM_SETTINGS', allowFreeChat: true });
    await host.waitForType('ROOM_STATE', (m) => m.room.allowFreeChat === true);
    host.send({ type: 'SEND_CHAT', text: '  Welcome to the table!  ' });
    const freeChatMsg = await host.waitForType('CHAT_MESSAGE');
    expect(freeChatMsg.message.kind).toBe('text');
    expect(freeChatMsg.message.text).toBe('Welcome to the table!');

    // P2 and P3 join
    p2.send({
      type: 'JOIN_ROOM',
      roomCode: hostSession.roomCode,
      nickname: 'PlayerTwo',
    });
    const p2Session = await p2.waitForType('SESSION_READY');
    await p2.waitForType('ROOM_STATE');
    p2.send({ type: 'TAKE_SEAT', seat: 'E' });
    await p2.waitForType('ROOM_STATE', (m) => m.room.yourSeat === 'E');

    p3.send({
      type: 'JOIN_ROOM',
      roomCode: hostSession.roomCode,
      nickname: 'UnrulyGuest',
    });
    const p3Session = await p3.waitForType('SESSION_READY');
    await p3.waitForType('ROOM_STATE');
    p3.send({ type: 'TAKE_SEAT', seat: 'N' });
    await p3.waitForType('ROOM_STATE', (m) => m.room.yourSeat === 'N');

    // Non-host cannot kick
    p2.send({ type: 'KICK_PLAYER', playerId: p3Session.playerId });
    const notHostErr = await p2.waitForType('ERROR');
    expect(notHostErr.code).toBe('NOT_HOST');

    // Host kicks P3 -> P3 receives KICKED, seat N becomes open, reconnect token invalidated
    host.send({ type: 'KICK_PLAYER', playerId: p3Session.playerId });
    const kickedMsg = await p3.waitForType('KICKED');
    expect(kickedMsg.roomCode).toBe(hostSession.roomCode);

    const afterKickRoom = await host.waitForType(
      'ROOM_STATE',
      (m) => m.room.seats.N.type === 'open',
    );
    expect(
      afterKickRoom.room.members.some((m) => m.playerId === p3Session.playerId),
    ).toBe(false);

    // Kicked player cannot reconnect with old token
    p3.send({
      type: 'RECONNECT_ROOM',
      roomCode: hostSession.roomCode,
      sessionToken: p3Session.sessionToken,
    });
    const kickedReconnectErr = await p3.waitForType('ERROR');
    expect(kickedReconnectErr.code).toBe('INVALID_SESSION');

    // Start game with Host at S, P2 at E, bots at N and W
    host.send({ type: 'START_GAME' });
    await host.waitForType(
      'GAME_VIEW',
      (m) => m.view.phase === 'bidding' && m.view.currentTurn === 'S',
    );

    // Host bids 1 -> bots W and N pass -> now it's E's (P2's) turn to bid
    host.send({ type: 'MAKE_BID', bid: '1' });
    await host.waitForType(
      'GAME_VIEW',
      (m) => m.view.phase === 'bidding' && m.view.currentTurn === 'E',
    );

    // P2 disconnects right on their turn!
    await p2.close();
    await host.waitForType(
      'ROOM_STATE',
      (m) => m.room.seats.E.connected === false,
    );

    // Host subs in a bot at seat E mid-game -> bot E automatically passes -> auction finishes -> choose_strain for S!
    host.send({ type: 'SET_SEAT_BOT', seat: 'E', enabled: true });
    const afterSubRoom = await host.waitForType(
      'ROOM_STATE',
      (m) => m.room.seats.E.type === 'bot',
    );
    expect(afterSubRoom.room.seats.E.type).toBe('bot');

    const chooseStrainView = await host.waitForType(
      'GAME_VIEW',
      (m) => m.view.phase === 'choose_strain' && m.view.currentTurn === 'S',
    );
    expect(chooseStrainView.view.highestBid).toEqual({
      seat: 'S',
      level: 1,
      doubled: 'none',
    });

    // Confirm P2's playerId is still recognized if needed, or seat E stayed bot
    expect(p2Session.playerId).toBeTruthy();
  });

  // ==========================================================================
  // 6. Rate Limiting & Malformed Payload Resilience
  // ==========================================================================
  it('enforces room creation & WS message rate limits and handles malformed payloads without crashing', async () => {
    const { info } = await bootServer({
      trustProxy: true,
      rateLimit: {
        roomCreationMax: 2,
        roomCreationWindowMs: 60_000,
        wsMessageMax: 5,
        wsMessageWindowMs: 10_000,
        maxActiveRooms: 3,
      },
    });

    // 1. Malformed JSON & invalid Zod payload return ERROR without crashing
    const badClient = await connectClient(info.wsUrl, {
      'x-forwarded-for': '10.0.0.1',
    });

    badClient.sendRaw('{not valid json');
    const jsonErr = await badClient.waitForType('ERROR');
    expect(jsonErr.code).toBe('INVALID_JSON');

    badClient.sendRaw(JSON.stringify({ type: 'UNKNOWN_EVENT', foo: 'bar' }));
    const zodErr = await badClient.waitForType('ERROR');
    expect(zodErr.code).toBe('INVALID_MESSAGE');

    // Still alive and accepts valid messages!
    badClient.send({ type: 'SUBSCRIBE_LOBBY' });
    const lobby = await badClient.waitForType('LOBBY_ROOMS');
    expect(lobby.rooms).toEqual([]);

    // 2. Per-socket WS message rate limit (limit=5; already sent 3, 2 more succeed, 6th fails)
    badClient.send({ type: 'UNSUBSCRIBE_LOBBY' });
    badClient.send({ type: 'SUBSCRIBE_LOBBY' });
    await badClient.waitForType('LOBBY_ROOMS');

    badClient.send({ type: 'SUBSCRIBE_LOBBY' });
    const wsLimitErr = await badClient.waitForType('ERROR');
    expect(wsLimitErr.code).toBe('RATE_LIMITED');

    // 3. Per-IP room creation rate limit (limit=2 per IP)
    const creatorA = await connectClient(info.wsUrl, {
      'x-forwarded-for': '10.0.0.2',
    });
    const creatorB = await connectClient(info.wsUrl, {
      'x-forwarded-for': '10.0.0.2',
    });
    const creatorC = await connectClient(info.wsUrl, {
      'x-forwarded-for': '10.0.0.2',
    });

    creatorA.send({
      type: 'CREATE_ROOM',
      nickname: 'R1',
      mode: 'quick',
      visibility: 'public',
    });
    await creatorA.waitForType('SESSION_READY');

    creatorB.send({
      type: 'CREATE_ROOM',
      nickname: 'R2',
      mode: 'quick',
      visibility: 'public',
    });
    await creatorB.waitForType('SESSION_READY');

    // 3rd creation from same IP blocked by RATE_LIMITED
    creatorC.send({
      type: 'CREATE_ROOM',
      nickname: 'R3',
      mode: 'quick',
      visibility: 'public',
    });
    const ipLimitErr = await creatorC.waitForType('ERROR');
    expect(ipLimitErr.code).toBe('RATE_LIMITED');

    // 4. Server-wide max active rooms cap (maxActiveRooms=3)
    const otherIp1 = await connectClient(info.wsUrl, {
      'x-forwarded-for': '10.0.0.3',
    });
    const otherIp2 = await connectClient(info.wsUrl, {
      'x-forwarded-for': '10.0.0.4',
    });

    otherIp1.send({
      type: 'CREATE_ROOM',
      nickname: 'R3Other',
      mode: 'quick',
      visibility: 'public',
    });
    await otherIp1.waitForType('SESSION_READY');

    // Server now has 3 active rooms -> 4th room from fresh IP rejected with MAX_ROOMS_REACHED
    otherIp2.send({
      type: 'CREATE_ROOM',
      nickname: 'R4Cap',
      mode: 'quick',
      visibility: 'public',
    });
    const capErr = await otherIp2.waitForType('ERROR');
    expect(capErr.code).toBe('MAX_ROOMS_REACHED');

    // Health endpoint remains responsive and accurate
    const health = (await (await fetch(`${info.url}/api/health`)).json()) as {
      ok: boolean;
      rooms: number;
    };
    expect(health.ok).toBe(true);
    expect(health.rooms).toBe(3);
  });

  // ==========================================================================
  // 7. Host Transfer on Explicit LEAVE_ROOM + Idle TTL Eviction
  // ==========================================================================
  it('transfers host on explicit LEAVE_ROOM and evicts idle rooms after TTL', async () => {
    const { server, info } = await bootServer({
      roomIdleTtlMs: 50,
    });

    const host = await connectClient(info.wsUrl);
    const guest = await connectClient(info.wsUrl);

    host.send({
      type: 'CREATE_ROOM',
      nickname: 'OriginalHost',
      mode: 'quick',
      visibility: 'public',
    });
    const hostSession = await host.waitForType('SESSION_READY');
    await host.waitForType('ROOM_STATE');

    guest.send({
      type: 'JOIN_ROOM',
      roomCode: hostSession.roomCode,
      nickname: 'NextHost',
    });
    const guestSession = await guest.waitForType('SESSION_READY');
    await guest.waitForType('ROOM_STATE');

    // Original host leaves explicitly -> guest becomes new host
    host.send({ type: 'LEAVE_ROOM' });
    const afterTransfer = await guest.waitForType(
      'ROOM_STATE',
      (m) => m.room.hostId === guestSession.playerId,
    );
    expect(afterTransfer.room.hostId).toBe(guestSession.playerId);
    expect(afterTransfer.room.members).toHaveLength(1);
    expect(afterTransfer.room.members[0]?.isHost).toBe(true);

    // Wait past TTL and trigger eviction
    await delay(70);
    const evicted = server.roomManager.evictIdleRooms();
    expect(evicted).toBe(1);
    expect(server.roomManager.activeRoomCount).toBe(0);
  });

  // ==========================================================================
  // 8. Static SPA Serving, Cache-Control & Fallback
  // ==========================================================================
  it('serves static assets with immutable caching, index.html with no-cache, SPA fallback, and 404 for unknown /api routes', async () => {
    const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'handz-spa-'));
    try {
      await fs.mkdir(path.join(tmpDir, 'assets'), { recursive: true });
      await fs.writeFile(
        path.join(tmpDir, 'index.html'),
        '<!doctype html><html><body>Handz SPA</body></html>',
      );
      await fs.writeFile(
        path.join(tmpDir, 'assets', 'main-abc123.js'),
        'console.log("handz");',
      );
      await fs.writeFile(path.join(tmpDir, 'asset.txt'), 'hello-asset');

      const { info } = await bootServer({ clientDistDir: tmpDir });

      const rootRes = await fetch(`${info.url}/`);
      expect(rootRes.status).toBe(200);
      expect(rootRes.headers.get('cache-control')).toBe('no-cache');
      expect(await rootRes.text()).toContain('Handz SPA');

      const hashedAssetRes = await fetch(`${info.url}/assets/main-abc123.js`);
      expect(hashedAssetRes.status).toBe(200);
      expect(hashedAssetRes.headers.get('cache-control')).toBe(
        'public, max-age=31536000, immutable',
      );
      expect(await hashedAssetRes.text()).toContain('handz');

      const assetRes = await fetch(`${info.url}/asset.txt`);
      expect(assetRes.status).toBe(200);
      expect(await assetRes.text()).toBe('hello-asset');

      const spaRes = await fetch(`${info.url}/room/K7MX9P`);
      expect(spaRes.status).toBe(200);
      expect(spaRes.headers.get('cache-control')).toBe('no-cache');
      expect(await spaRes.text()).toContain('Handz SPA');

      const api404 = await fetch(`${info.url}/api/nonexistent`);
      expect(api404.status).toBe(404);
    } finally {
      await fs.rm(tmpDir, { recursive: true, force: true });
    }
  });

  // ==========================================================================
  // 9. WebSocket Heartbeat & Cleanup
  // ==========================================================================
  it('terminates unresponsive WebSocket clients via ping/pong heartbeat while keeping alive clients connected', async () => {
    const { info } = await bootServer({ heartbeatIntervalMs: 35 });

    const aliveClient = await connectClient(info.wsUrl);
    const silentWs = new WebSocket(info.wsUrl, { autoPong: false });

    await new Promise<void>((resolve, reject) => {
      silentWs.once('open', () => resolve());
      silentWs.once('error', reject);
    });

    const silentClosed = new Promise<void>((resolve) => {
      silentWs.once('close', () => resolve());
    });

    // Should be terminated after 2 heartbeat ticks (~70-120ms)
    await Promise.race([
      silentClosed,
      delay(1500).then(() => {
        throw new Error('Unresponsive socket was not terminated by heartbeat');
      }),
    ]);

    expect(silentWs.readyState).toBe(WebSocket.CLOSED);

    // Alive client responded to pings automatically and still works
    aliveClient.send({ type: 'SUBSCRIBE_LOBBY' });
    const lobby = await aliveClient.waitForType('LOBBY_ROOMS');
    expect(lobby.rooms).toEqual([]);
  });

  // ==========================================================================
  // 10. Proxy IP Hardening & ALLOWED_ORIGIN Enforcement
  // ==========================================================================
  it('ignores spoofed X-Forwarded-For unless trustProxy is enabled, reads right-most proxy IP, and enforces allowedOrigins', async () => {
    // (a) Default trustProxy=false ignores spoofed x-forwarded-for
    const untrusted = await bootServer({
      trustProxy: false,
      rateLimit: { roomCreationMax: 1, roomCreationWindowMs: 60_000 },
    });

    const spoof1 = await connectClient(untrusted.info.wsUrl, {
      'x-forwarded-for': '198.51.100.1',
    });
    const spoof2 = await connectClient(untrusted.info.wsUrl, {
      'x-forwarded-for': '198.51.100.2',
    });

    spoof1.send({
      type: 'CREATE_ROOM',
      nickname: 'S1',
      mode: 'quick',
      visibility: 'public',
    });
    await spoof1.waitForType('SESSION_READY');

    spoof2.send({
      type: 'CREATE_ROOM',
      nickname: 'S2',
      mode: 'quick',
      visibility: 'public',
    });
    const spoofBlocked = await spoof2.waitForType('ERROR');
    expect(spoofBlocked.code).toBe('RATE_LIMITED');

    // (b) trustProxy=true reads right-most proxy-appended IP
    const trusted = await bootServer({
      trustProxy: true,
      rateLimit: { roomCreationMax: 1, roomCreationWindowMs: 60_000 },
    });

    const proxyA1 = await connectClient(trusted.info.wsUrl, {
      'x-forwarded-for': '1.1.1.1, 203.0.113.10',
    });
    const proxyA2 = await connectClient(trusted.info.wsUrl, {
      'x-forwarded-for': '2.2.2.2, 203.0.113.10',
    });
    const proxyB = await connectClient(trusted.info.wsUrl, {
      'x-forwarded-for': '1.1.1.1, 203.0.113.11',
    });

    proxyA1.send({
      type: 'CREATE_ROOM',
      nickname: 'P1',
      mode: 'quick',
      visibility: 'public',
    });
    await proxyA1.waitForType('SESSION_READY');

    // Same right-most proxy IP even with different spoofed prefix -> blocked
    proxyA2.send({
      type: 'CREATE_ROOM',
      nickname: 'P2',
      mode: 'quick',
      visibility: 'public',
    });
    const rightMostBlocked = await proxyA2.waitForType('ERROR');
    expect(rightMostBlocked.code).toBe('RATE_LIMITED');

    // Different right-most proxy IP -> allowed
    proxyB.send({
      type: 'CREATE_ROOM',
      nickname: 'P3',
      mode: 'quick',
      visibility: 'public',
    });
    await proxyB.waitForType('SESSION_READY');

    // (c) allowedOrigins enforces HTTP CORS and WebSocket Origin header
    const restricted = await bootServer({
      allowedOrigins: ['https://handz.app', 'https://preview.handz.app/'],
    });

    const allowedCors = await fetch(`${restricted.info.url}/api/health`, {
      headers: { Origin: 'https://handz.app' },
    });
    expect(allowedCors.status).toBe(200);
    expect(allowedCors.headers.get('access-control-allow-origin')).toBe(
      'https://handz.app',
    );

    const blockedCors = await fetch(`${restricted.info.url}/api/health`, {
      headers: { Origin: 'https://evil.example' },
    });
    expect(blockedCors.headers.get('access-control-allow-origin')).toBeNull();

    // Disallowed WS origin rejected with 403
    const badOriginStatus = await new Promise<number>((resolve, reject) => {
      const ws = new WebSocket(restricted.info.wsUrl, {
        headers: { Origin: 'https://evil.example' },
      });
      ws.once('unexpected-response', (_req, res) => {
        ws.terminate();
        resolve(res.statusCode ?? 0);
      });
      ws.once('open', () => {
        ws.terminate();
        reject(new Error('Disallowed origin unexpectedly opened'));
      });
      ws.once('error', () => {
        // expected after unexpected-response
      });
    });
    expect(badOriginStatus).toBe(403);

    // Missing WS origin rejected with 403 when allowedOrigins is configured
    const missingOriginStatus = await new Promise<number>((resolve, reject) => {
      const ws = new WebSocket(restricted.info.wsUrl);
      ws.once('unexpected-response', (_req, res) => {
        ws.terminate();
        resolve(res.statusCode ?? 0);
      });
      ws.once('open', () => {
        ws.terminate();
        reject(new Error('Missing origin unexpectedly opened'));
      });
      ws.once('error', () => {
        // expected
      });
    });
    expect(missingOriginStatus).toBe(403);

    // Allowed WS origin succeeds
    const goodOriginClient = await connectClient(restricted.info.wsUrl, {
      Origin: 'https://preview.handz.app',
    });
    goodOriginClient.send({ type: 'SUBSCRIBE_LOBBY' });
    const lobby = await goodOriginClient.waitForType('LOBBY_ROOMS');
    expect(lobby.rooms).toEqual([]);
  });

  // ==========================================================================
  // 11. Per-IP Concurrent WebSocket Cap
  // ==========================================================================
  it('enforces per-IP concurrent WebSocket connection limit and releases slots on disconnect', async () => {
    const { info } = await bootServer({ maxConnectionsPerIp: 2 });

    const c1 = await connectClient(info.wsUrl);
    const c2 = await connectClient(info.wsUrl);

    const status3 = await new Promise<number>((resolve, reject) => {
      const ws = new WebSocket(info.wsUrl);
      ws.once('unexpected-response', (_req, res) => {
        ws.terminate();
        resolve(res.statusCode ?? 0);
      });
      ws.once('open', () => {
        ws.terminate();
        reject(new Error('3rd concurrent connection should have been rejected'));
      });
      ws.once('error', () => {
        // expected
      });
    });
    expect(status3).toBe(429);

    // Closing one frees a slot for a new connection
    await c1.close();
    await delay(25);

    const c4 = await connectClient(info.wsUrl);
    c4.send({ type: 'SUBSCRIBE_LOBBY' });
    const lobby = await c4.waitForType('LOBBY_ROOMS');
    expect(lobby.rooms).toEqual([]);

    // Keep c2 referenced until afterEach
    expect(c2).toBeDefined();
  });

  // ==========================================================================
  // 12. Dedicated Chat / Quick-Phrase Rate Limit
  // ==========================================================================
  it('enforces dedicated sliding-window chat rate limit across SEND_CHAT and SEND_QUICK_PHRASE', async () => {
    const { info } = await bootServer({
      rateLimit: {
        chatMessageMax: 3,
        chatMessageWindowMs: 10_000,
        wsMessageMax: 50,
      },
    });

    const host = await connectClient(info.wsUrl);
    host.send({
      type: 'CREATE_ROOM',
      nickname: 'ChatHost',
      mode: 'quick',
      visibility: 'private',
    });
    await host.waitForType('SESSION_READY');
    await host.waitForType('ROOM_STATE');

    host.send({ type: 'SEND_CHAT', text: 'One' });
    await host.waitForType('CHAT_MESSAGE', (m) => m.message.text === 'One');

    host.send({ type: 'SEND_QUICK_PHRASE', phraseId: 'good_luck' });
    await host.waitForType('CHAT_MESSAGE', (m) => m.message.quickPhraseId === 'good_luck');

    host.send({ type: 'SEND_CHAT', text: 'Three' });
    await host.waitForType('CHAT_MESSAGE', (m) => m.message.text === 'Three');

    // 4th chat message within window is rate limited
    host.send({ type: 'SEND_CHAT', text: 'Four' });
    const chatErr1 = await host.waitForType('ERROR');
    expect(chatErr1.code).toBe('RATE_LIMITED');

    // Quick phrase shares the chat limiter bucket
    host.send({ type: 'SEND_QUICK_PHRASE', phraseId: 'nice_play' });
    const chatErr2 = await host.waitForType('ERROR');
    expect(chatErr2.code).toBe('RATE_LIMITED');

    // Non-chat messages remain unaffected
    host.send({ type: 'SUBSCRIBE_LOBBY' });
    const lobby = await host.waitForType('LOBBY_ROOMS');
    expect(lobby.rooms).toEqual([]);
  });

  // ==========================================================================
  // 13. Mid-Game Bot-Seat Reclaim via TAKE_SEAT
  // ==========================================================================
  it('allows an unseated player to take over a bot seat mid-game while respecting seatsLocked', async () => {
    const { info } = await bootServer({
      botStrategy: passOnlyBot,
      botMoveDelayMs: 40,
    });

    const host = await connectClient(info.wsUrl);
    const p2 = await connectClient(info.wsUrl);
    const latecomer = await connectClient(info.wsUrl);

    host.send({
      type: 'CREATE_ROOM',
      nickname: 'HostSouth',
      mode: 'bidding',
      level: 2,
      visibility: 'public',
    });
    const hostSession = await host.waitForType('SESSION_READY');
    await host.waitForType('ROOM_STATE');

    p2.send({
      type: 'JOIN_ROOM',
      roomCode: hostSession.roomCode,
      nickname: 'EastPlayer',
    });
    const p2Session = await p2.waitForType('SESSION_READY');
    await p2.waitForType('ROOM_STATE');
    p2.send({ type: 'TAKE_SEAT', seat: 'E' });
    await p2.waitForType('ROOM_STATE', (m) => m.room.yourSeat === 'E');

    // Start game -> N & W become bots, S to bid
    host.send({ type: 'START_GAME' });
    await host.waitForType(
      'GAME_VIEW',
      (m) => m.view.phase === 'bidding' && m.view.currentTurn === 'S',
    );

    // Latecomer joins mid-game as unseated spectator
    latecomer.send({
      type: 'JOIN_ROOM',
      roomCode: hostSession.roomCode,
      nickname: 'LateNorth',
    });
    await latecomer.waitForType('SESSION_READY');
    await latecomer.waitForType('ROOM_STATE', (m) => m.room.yourSeat === null);
    const specView = await latecomer.waitForType('GAME_VIEW');
    expect(specView.view.viewerSeat).toBeNull();
    expect(specView.view.yourHand).toEqual([]);

    // Host locks seats -> non-host latecomer cannot take a bot seat
    host.send({ type: 'LOCK_SEATS', locked: true });
    await latecomer.waitForType('ROOM_STATE', (m) => m.room.seatsLocked === true);

    latecomer.send({ type: 'TAKE_SEAT', seat: 'N' });
    const lockedErr = await latecomer.waitForType('ERROR');
    expect(lockedErr.code).toBe('SEATS_LOCKED');

    // Already-seated host cannot switch to another seat mid-game
    host.send({ type: 'TAKE_SEAT', seat: 'W' });
    const switchErr = await host.waitForType('ERROR');
    expect(switchErr.code).toBe('GAME_IN_PROGRESS');

    // Host unlocks seats -> latecomer seamlessly takes over Bot North mid-game!
    host.send({ type: 'LOCK_SEATS', locked: false });
    await latecomer.waitForType('ROOM_STATE', (m) => m.room.seatsLocked === false);

    latecomer.send({ type: 'TAKE_SEAT', seat: 'N' });
    const lateSeatedRoom = await latecomer.waitForType(
      'ROOM_STATE',
      (m) => m.room.yourSeat === 'N' && m.room.seats.N.type === 'human',
    );
    expect(lateSeatedRoom.room.seats.N.nickname).toBe('LateNorth');

    const lateSeatedView = await latecomer.waitForType(
      'GAME_VIEW',
      (m) => m.view.viewerSeat === 'N' && m.view.yourHand.length === 13,
    );
    expect(lateSeatedView.view.yourHand).toHaveLength(13);

    const takeoverChat = await host.waitForType(
      'CHAT_MESSAGE',
      (m) =>
        m.message.kind === 'system' &&
        m.message.text.includes('LateNorth took over North from Bot'),
    );
    expect(takeoverChat.message.kind).toBe('system');

    // P2 disconnects, gets subbed by a bot, reconnects unseated, and reclaims East mid-game!
    await p2.close();
    await host.waitForType(
      'ROOM_STATE',
      (m) => m.room.seats.E.connected === false,
    );
    host.send({ type: 'SET_SEAT_BOT', seat: 'E', enabled: true });
    await host.waitForType(
      'ROOM_STATE',
      (m) => m.room.seats.E.type === 'bot',
    );
    await host.waitForType(
      'CHAT_MESSAGE',
      (m) =>
        m.message.kind === 'system' &&
        m.message.text.includes('Bot took over East for EastPlayer'),
    );

    const p2Reconnected = await connectClient(info.wsUrl);
    p2Reconnected.send({
      type: 'RECONNECT_ROOM',
      roomCode: hostSession.roomCode,
      sessionToken: p2Session.sessionToken,
    });
    await p2Reconnected.waitForType('SESSION_READY');
    await p2Reconnected.waitForType('ROOM_STATE', (m) => m.room.yourSeat === null);

    p2Reconnected.send({ type: 'TAKE_SEAT', seat: 'E' });
    const reclaimedRoom = await p2Reconnected.waitForType(
      'ROOM_STATE',
      (m) => m.room.yourSeat === 'E' && m.room.seats.E.type === 'human',
    );
    expect(reclaimedRoom.room.seats.E.playerId).toBe(p2Session.playerId);

    const reclaimedView = await p2Reconnected.waitForType(
      'GAME_VIEW',
      (m) => m.view.viewerSeat === 'E' && m.view.yourHand.length === 13,
    );
    expect(reclaimedView.view.yourHand).toHaveLength(13);
  });

  // ==========================================================================
  // 14. System Chat Events (Redeal, Handoff, Level 8 Memory Flip, Permissions)
  // ==========================================================================
  it('emits system chat for join/leave/kick, passed-out redeal, bot declarer handoff, and Level 8 Memory Flip, and enforces NEXT_HAND/REPLAY_HAND permissions', async () => {
    // Custom bot: passes everything on Deal #1 (forcing redeal to Deal #2),
    // then North bids 1S on Deal #2 (forcing partner-bot declarer handoff to Human South!).
    const scriptedBot: BotStrategy = {
      ...baselineBot,
      name: 'scripted-system-chat-test',
      chooseBid: (view) => {
        if (view.dealNumber === 1) {
          return 'P';
        }
        if (view.viewerSeat === 'N' && view.highestBid === null) {
          return '1S';
        }
        return 'P';
      },
    };

    const { info } = await bootServer({
      botStrategy: scriptedBot,
      botMoveDelayMs: 5,
      trickCompleteDelayMs: 5,
    });

    const host = await connectClient(info.wsUrl);
    const spectator = await connectClient(info.wsUrl);

    host.send({
      type: 'CREATE_ROOM',
      nickname: 'Alice',
      mode: 'bidding',
      level: 8,
      visibility: 'public',
    });
    const hostSession = await host.waitForType('SESSION_READY');
    await host.waitForType('ROOM_STATE');

    spectator.send({
      type: 'JOIN_ROOM',
      roomCode: hostSession.roomCode,
      nickname: 'BobSpec',
    });
    const specSession = await spectator.waitForType('SESSION_READY');
    await spectator.waitForType('ROOM_STATE');

    // Join system chat
    const joinChat = await host.waitForType(
      'CHAT_MESSAGE',
      (m) =>
        m.message.kind === 'system' &&
        m.message.text.includes('BobSpec joined the room'),
    );
    expect(joinChat.message.senderId).toBe('system');

    // Start Level 7 game (Host at S, bots at W/N/E, dealer S, Deal #1)
    host.send({ type: 'START_GAME' });
    await host.waitForType(
      'GAME_VIEW',
      (m) => m.view.dealNumber === 1 && m.view.currentTurn === 'S',
    );

    // Non-host spectator cannot trigger NEXT_HAND or REPLAY_HAND mid-hand
    spectator.send({ type: 'NEXT_HAND' });
    expect((await spectator.waitForType('ERROR')).code).toBe('NOT_HOST');

    // Host passes on Deal #1 -> W, N, E bots pass -> passed-out redeal to Deal #2 (dealer W)!
    host.send({ type: 'MAKE_BID', bid: 'P' });

    const redealChat = await host.waitForType(
      'CHAT_MESSAGE',
      (m) =>
        m.message.kind === 'system' &&
        m.message.text.includes('All four players passed') &&
        m.message.text.includes('Deal #2'),
    );
    expect(redealChat.message.kind).toBe('system');

    // On Deal #2: W passes, N bids 1S, E passes -> South's turn to bid!
    await host.waitForType(
      'GAME_VIEW',
      (m) =>
        m.view.dealNumber === 2 &&
        m.view.phase === 'bidding' &&
        m.view.currentTurn === 'S' &&
        m.view.highestBid?.seat === 'N',
    );

    // South passes -> auction completes with N winning 1S -> handoff to Human South!
    host.send({ type: 'MAKE_BID', bid: 'P' });

    const handoffChat = await host.waitForType(
      'CHAT_MESSAGE',
      (m) =>
        m.message.kind === 'system' &&
        m.message.text.includes('Alice (South) took over as declarer from partner Bot (North)'),
    );
    expect(handoffChat.message.kind).toBe('system');

    // Play Trick 1 to completion (W leads automatically as bot, then N/E/S) -> Level 7 Memory Flip!
    let safety = 0;
    while (safety < 30) {
      safety++;
      const v = host.latestGameView();
      if (v && v.dealNumber === 2 && v.completedTricksCount >= 1) {
        break;
      }
      if (v && v.dealNumber === 2 && v.phase === 'playing' && v.canAct && v.legalCards.length > 0) {
        const prevCards = v.completedTricksCount * 4 + v.currentTrick.length;
        host.send({ type: 'PLAY_CARD', card: v.legalCards[0]! });
        await host.waitForType(
          'GAME_VIEW',
          (m) =>
            m.view.dealNumber === 2 &&
            m.view.completedTricksCount * 4 + m.view.currentTrick.length > prevCards,
        );
      } else {
        await delay(10);
      }
    }

    const memoryFlipChat = await host.waitForType(
      'CHAT_MESSAGE',
      (m) =>
        m.message.kind === 'system' &&
        m.message.text.includes('Memory Flip'),
    );
    expect(memoryFlipChat.message.kind).toBe('system');
    expect(host.latestGameView()?.factSheetsFlipped).toBe(true);

    // Play remaining tricks to scored so we verify hand-scored chat & spectator NEXT_HAND block
    let playSafety = 0;
    while (playSafety < 120) {
      playSafety++;
      const v = host.latestGameView();
      if (v && v.dealNumber === 2 && v.phase === 'scored') {
        break;
      }
      if (v && v.dealNumber === 2 && v.phase === 'playing' && v.canAct && v.legalCards.length > 0) {
        const prevCards = v.completedTricksCount * 4 + v.currentTrick.length;
        host.send({ type: 'PLAY_CARD', card: v.legalCards[0]! });
        await host.waitForType(
          'GAME_VIEW',
          (m) =>
            m.view.dealNumber === 2 &&
            (m.view.phase === 'scored' ||
              m.view.completedTricksCount * 4 + m.view.currentTrick.length > prevCards),
        );
      } else {
        await delay(10);
      }
    }

    const scoredChat = await host.waitForType(
      'CHAT_MESSAGE',
      (m) =>
        m.message.kind === 'system' &&
        m.message.text.startsWith('Hand scored:'),
    );
    expect(scoredChat.message.text).toContain('1♠');

    // Unseated spectator still cannot invoke NEXT_HAND or REPLAY_HAND even after scored
    spectator.send({ type: 'NEXT_HAND' });
    expect((await spectator.waitForType('ERROR')).code).toBe('NOT_SEATED');

    spectator.send({ type: 'REPLAY_HAND' });
    expect((await spectator.waitForType('ERROR')).code).toBe('NOT_SEATED');

    // Kick spectator -> verify kick system chat
    host.send({ type: 'KICK_PLAYER', playerId: specSession.playerId });
    await spectator.waitForType('KICKED');
    await host.waitForType(
      'CHAT_MESSAGE',
      (m) =>
        m.message.kind === 'system' &&
        m.message.text.includes('BobSpec was removed by the host'),
    );

    // Another member joins and leaves -> verify leave system chat
    const guest = await connectClient(info.wsUrl);
    guest.send({
      type: 'JOIN_ROOM',
      roomCode: hostSession.roomCode,
      nickname: 'Carol',
    });
    await guest.waitForType('SESSION_READY');
    guest.send({ type: 'LEAVE_ROOM' });
    await host.waitForType(
      'CHAT_MESSAGE',
      (m) =>
        m.message.kind === 'system' &&
        m.message.text.includes('Carol left the room'),
    );
  });

  // ==========================================================================
  // 15. CLAIM_TRICKS, Cumulative sessionScore (No Replay Double-Count), & RETURN_TO_LOBBY
  // ==========================================================================
  it('handles CLAIM_TRICKS, tracks cumulative sessionScore without double-counting replays, and supports host-only RETURN_TO_LOBBY', async () => {
    // Laydown deal: South holds all 13 Spades, North holds all 13 Hearts,
    // East holds all 13 Diamonds, West holds all 13 Clubs.
    // In Quick Play, South is declarer in Spades and opponents hold 0 trumps.
    const laydownHands = (): Record<Seat, Card[]> => ({
      S: RANKS.map((rank) => ({ suit: 'S', rank })),
      N: RANKS.map((rank) => ({ suit: 'H', rank })),
      E: RANKS.map((rank) => ({ suit: 'D', rank })),
      W: RANKS.map((rank) => ({ suit: 'C', rank })),
    });

    const { info } = await bootServer({
      botMoveDelayMs: 5,
      trickCompleteDelayMs: 5,
      createGameFn: (opts) =>
        createGame({
          ...opts,
          hands: laydownHands(),
        }),
    });

    const lobbyWatcher = await connectClient(info.wsUrl);
    lobbyWatcher.send({ type: 'SUBSCRIBE_LOBBY' });
    await lobbyWatcher.waitForType('LOBBY_ROOMS');

    const host = await connectClient(info.wsUrl);
    const east = await connectClient(info.wsUrl);

    host.send({
      type: 'CREATE_ROOM',
      nickname: 'DeclarerHost',
      mode: 'quick',
      visibility: 'public',
    });
    const hostSession = await host.waitForType('SESSION_READY');
    const createdRoom = await host.waitForType('ROOM_STATE');
    expect(createdRoom.room.sessionScore).toEqual({ ns: 0, ew: 0, handsPlayed: 0 });

    east.send({
      type: 'JOIN_ROOM',
      roomCode: hostSession.roomCode,
      nickname: 'EastDefender',
    });
    await east.waitForType('SESSION_READY');
    await east.waitForType('ROOM_STATE');
    east.send({ type: 'TAKE_SEAT', seat: 'E' });
    await east.waitForType('ROOM_STATE', (m) => m.room.yourSeat === 'E');

    // Helper: complete Trick 1 (W bot leads Club, N plays Heart, E plays Diamond, S ruffs Spade)
    // so South is on lead between tricks with 12 trumps left and canClaimRemaining === true.
    const playTrickOneToClaimable = async (expectedDeal: number): Promise<SanitizedGameView> => {
      // Wait for dummy North's turn (controlled by declarer South) after West bot leads
      const dummyTurn = await host.waitForType(
        'GAME_VIEW',
        (m) =>
          m.view.dealNumber === expectedDeal &&
          m.view.phase === 'playing' &&
          m.view.currentTurn === 'N' &&
          m.view.currentTrick.length === 1,
      );
      // Mid-trick claim must be rejected
      host.send({ type: 'CLAIM_TRICKS' });
      expect((await host.waitForType('ERROR')).code).toBe('INVALID_CLAIM');

      // North plays a card (controlled by South)
      host.send({ type: 'PLAY_CARD', card: dummyTurn.view.legalCards[0]! });

      // East follows/discards
      const eastTurn = await east.waitForType(
        'GAME_VIEW',
        (m) =>
          m.view.dealNumber === expectedDeal &&
          m.view.phase === 'playing' &&
          m.view.currentTurn === 'E' &&
          m.view.currentTrick.length === 2,
      );
      east.send({ type: 'PLAY_CARD', card: eastTurn.view.legalCards[0]! });

      // South ruffs to win Trick 1
      const southTurn = await host.waitForType(
        'GAME_VIEW',
        (m) =>
          m.view.dealNumber === expectedDeal &&
          m.view.phase === 'playing' &&
          m.view.currentTurn === 'S' &&
          m.view.currentTrick.length === 3,
      );
      host.send({ type: 'PLAY_CARD', card: southTurn.view.legalCards[0]! });

      const afterTrick1 = await host.waitForType(
        'GAME_VIEW',
        (m) =>
          m.view.dealNumber === expectedDeal &&
          m.view.completedTricksCount === 1 &&
          m.view.currentTrick.length === 0,
      );
      return afterTrick1.view;
    };

    // Start Hand 1
    host.send({ type: 'START_GAME' });
    await lobbyWatcher.waitForType(
      'LOBBY_ROOMS',
      (m) => m.rooms[0]?.status === 'playing',
    );

    const claimableView = await playTrickOneToClaimable(1);
    expect(claimableView.canClaimRemaining).toBe(true);

    // Non-declarer cannot claim tricks
    east.send({ type: 'CLAIM_TRICKS' });
    expect((await east.waitForType('ERROR')).code).toBe('INVALID_CLAIM');

    // Declarer claims the remaining 12 tricks!
    host.send({ type: 'CLAIM_TRICKS' });

    const scoredView1 = await host.waitForType(
      'GAME_VIEW',
      (m) => m.view.dealNumber === 1 && m.view.phase === 'scored',
    );
    expect(scoredView1.view.completedTricksCount).toBe(13);
    expect(scoredView1.view.nsTricks).toBe(13);
    expect(scoredView1.view.ewTricks).toBe(0);
    expect(scoredView1.view.score).not.toBeNull();
    const hand1NsPoints = scoredView1.view.score!.nsDelta;
    expect(hand1NsPoints).toBeGreaterThan(0);

    // sessionScore updated once on ROOM_STATE
    expect(host.latestRoomState()?.sessionScore).toEqual({
      ns: hand1NsPoints,
      ew: 0,
      handsPlayed: 1,
    });

    // Claim + hand scored system chat messages emitted
    const claimChat = await host.waitForType(
      'CHAT_MESSAGE',
      (m) =>
        m.message.kind === 'system' &&
        m.message.text.includes('claimed the remaining 12 tricks'),
    );
    expect(claimChat.message.kind).toBe('system');

    const scoredChat = await host.waitForType(
      'CHAT_MESSAGE',
      (m) =>
        m.message.kind === 'system' &&
        m.message.text.startsWith('Hand scored:'),
    );
    expect(scoredChat.message.kind).toBe('system');

    // REPLAY_HAND and claim again -> MUST NOT double-count sessionScore!
    host.send({ type: 'REPLAY_HAND' });
    await playTrickOneToClaimable(1);
    host.send({ type: 'CLAIM_TRICKS' });
    await host.waitForType(
      'GAME_VIEW',
      (m) => m.view.dealNumber === 1 && m.view.phase === 'scored',
    );
    expect(host.latestRoomState()?.sessionScore).toEqual({
      ns: hand1NsPoints,
      ew: 0,
      handsPlayed: 1,
    });

    // NEXT_HAND (Deal #2) and claim -> increments sessionScore to 2 hands!
    east.send({ type: 'NEXT_HAND' }); // Seated non-host allowed after scored!
    await playTrickOneToClaimable(2);
    host.send({ type: 'CLAIM_TRICKS' });
    const scoredView2 = await host.waitForType(
      'GAME_VIEW',
      (m) => m.view.dealNumber === 2 && m.view.phase === 'scored',
    );
    expect(host.latestRoomState()?.sessionScore).toEqual({
      ns: hand1NsPoints + scoredView2.view.score!.nsDelta,
      ew: 0,
      handsPlayed: 2,
    });

    // RETURN_TO_LOBBY: non-host rejected with NOT_HOST
    east.send({ type: 'RETURN_TO_LOBBY' });
    expect((await east.waitForType('ERROR')).code).toBe('NOT_HOST');

    // RETURN_TO_LOBBY: host returns table to lobby
    host.send({ type: 'RETURN_TO_LOBBY' });
    const lobbyRoom = await host.waitForType(
      'ROOM_STATE',
      (m) => m.room.status === 'waiting',
    );
    // Human seats preserved, bot seats kept configurable, sessionScore preserved!
    expect(lobbyRoom.room.seats.S.type).toBe('human');
    expect(lobbyRoom.room.seats.E.type).toBe('human');
    expect(lobbyRoom.room.seats.N.type).toBe('bot');
    expect(lobbyRoom.room.seats.W.type).toBe('bot');
    expect(lobbyRoom.room.sessionScore).toEqual({
      ns: hand1NsPoints + scoredView2.view.score!.nsDelta,
      ew: 0,
      handsPlayed: 2,
    });

    // Lobby subscribers notified that room is back in 'waiting'
    const lobbyAfterReturn = await lobbyWatcher.waitForType(
      'LOBBY_ROOMS',
      (m) => m.rooms[0]?.status === 'waiting',
    );
    expect(lobbyAfterReturn.rooms[0]?.code).toBe(hostSession.roomCode);

    // System chat emitted for return to lobby
    const returnChat = await host.waitForType(
      'CHAT_MESSAGE',
      (m) =>
        m.message.kind === 'system' &&
        m.message.text.includes('returned the table to the lobby'),
    );
    expect(returnChat.message.kind).toBe('system');

    // Bot seats are toggleable again in lobby
    host.send({ type: 'SET_SEAT_BOT', seat: 'N', enabled: false });
    const reopenedSeat = await host.waitForType(
      'ROOM_STATE',
      (m) => m.room.seats.N.type === 'open',
    );
    expect(reopenedSeat.room.seats.N.type).toBe('open');

    // Starting a new game after lobby preserves deal progression & sessionScore
    host.send({ type: 'START_GAME' });
    const deal3View = await host.waitForType(
      'GAME_VIEW',
      (m) => m.view.dealNumber === 3,
    );
    expect(deal3View.view.dealNumber).toBe(3);
    expect(host.latestRoomState()?.sessionScore?.handsPlayed).toBe(2);
  });

  // ==========================================================================
  // 16. Environment Variable Support (ALLOWED_ORIGIN & K_SERVICE / TRUST_PROXY)
  // ==========================================================================
  it('honors ALLOWED_ORIGIN and K_SERVICE environment variables when explicit options are omitted', async () => {
    const prevAllowed = process.env.ALLOWED_ORIGIN;
    const prevKService = process.env.K_SERVICE;
    try {
      process.env.ALLOWED_ORIGIN = 'https://env-allowed.example, https://second.example/';
      process.env.K_SERVICE = 'handz-prod';

      const { info } = await bootServer({
        rateLimit: { roomCreationMax: 1, roomCreationWindowMs: 60_000 },
      });

      // Disallowed origin rejected on WS upgrade
      const blockedStatus = await new Promise<number>((resolve, reject) => {
        const ws = new WebSocket(info.wsUrl, {
          headers: { Origin: 'https://unauthorized.example' },
        });
        ws.once('unexpected-response', (_req, res) => {
          ws.terminate();
          resolve(res.statusCode ?? 0);
        });
        ws.once('open', () => {
          ws.terminate();
          reject(new Error('Unauthorized origin unexpectedly opened'));
        });
        ws.once('error', () => {});
      });
      expect(blockedStatus).toBe(403);

      // Allowed origin + Cloud Run K_SERVICE trusts right-most X-Forwarded-For IP
      const c1 = await connectClient(info.wsUrl, {
        Origin: 'https://second.example',
        'x-forwarded-for': '9.9.9.9, 198.51.100.77',
      });
      const c2 = await connectClient(info.wsUrl, {
        Origin: 'https://env-allowed.example',
        'x-forwarded-for': '8.8.8.8, 198.51.100.78',
      });

      c1.send({
        type: 'CREATE_ROOM',
        nickname: 'EnvOne',
        mode: 'quick',
        visibility: 'public',
      });
      await c1.waitForType('SESSION_READY');

      // Different right-most IP succeeds even with roomCreationMax=1
      c2.send({
        type: 'CREATE_ROOM',
        nickname: 'EnvTwo',
        mode: 'quick',
        visibility: 'public',
      });
      await c2.waitForType('SESSION_READY');
    } finally {
      if (prevAllowed === undefined) {
        delete process.env.ALLOWED_ORIGIN;
      } else {
        process.env.ALLOWED_ORIGIN = prevAllowed;
      }
      if (prevKService === undefined) {
        delete process.env.K_SERVICE;
      } else {
        process.env.K_SERVICE = prevKService;
      }
    }
  });

  // ==========================================================================
  // 17. Taking a Bot Seat in 'waiting' Lobby (Post-Return & seatsLocked Guard)
  // ==========================================================================
  it('allows taking a bot seat directly in waiting lobby while respecting seatsLocked for non-hosts', async () => {
    const { info } = await bootServer({ botStrategy: passOnlyBot });

    const host = await connectClient(info.wsUrl);
    const guest = await connectClient(info.wsUrl);
    const spectator = await connectClient(info.wsUrl);

    host.send({
      type: 'CREATE_ROOM',
      nickname: 'HostSouth',
      mode: 'bidding',
      level: 2,
      visibility: 'public',
    });
    const hostSession = await host.waitForType('SESSION_READY');
    await host.waitForType('ROOM_STATE');

    // Start game so N, E, W auto-fill with bots, then return to lobby
    host.send({ type: 'START_GAME' });
    await host.waitForType('ROOM_STATE', (m) => m.room.status === 'playing');

    host.send({ type: 'RETURN_TO_LOBBY' });
    const lobbyState = await host.waitForType(
      'ROOM_STATE',
      (m) => m.room.status === 'waiting',
    );
    expect(lobbyState.room.seats.N.type).toBe('bot');
    expect(lobbyState.room.seats.E.type).toBe('bot');
    expect(lobbyState.room.seats.W.type).toBe('bot');

    // Guest joins waiting lobby where all other seats are bots
    guest.send({
      type: 'JOIN_ROOM',
      roomCode: hostSession.roomCode,
      nickname: 'GuestPlayer',
    });
    await guest.waitForType('SESSION_READY');
    await guest.waitForType('ROOM_STATE', (m) => m.room.yourSeat === null);

    // Taking an already-occupied human seat is still rejected
    guest.send({ type: 'TAKE_SEAT', seat: 'S' });
    expect((await guest.waitForType('ERROR')).code).toBe('SEAT_TAKEN');

    // Guest directly sits in bot seat N without host removing the bot first
    guest.send({ type: 'TAKE_SEAT', seat: 'N' });
    const guestAtN = await guest.waitForType(
      'ROOM_STATE',
      (m) => m.room.yourSeat === 'N' && m.room.seats.N.type === 'human',
    );
    expect(guestAtN.room.seats.N.nickname).toBe('GuestPlayer');

    // Seated guest can also move to another bot seat E (vacating N to open)
    guest.send({ type: 'TAKE_SEAT', seat: 'E' });
    const guestAtE = await guest.waitForType(
      'ROOM_STATE',
      (m) => m.room.yourSeat === 'E' && m.room.seats.E.type === 'human',
    );
    expect(guestAtE.room.seats.N.type).toBe('open');
    expect(guestAtE.room.seats.E.nickname).toBe('GuestPlayer');

    // Host locks seats -> open seat N fills with bot, non-hosts are blocked from bot seats
    host.send({ type: 'LOCK_SEATS', locked: true });
    await guest.waitForType(
      'ROOM_STATE',
      (m) => m.room.seatsLocked === true && m.room.seats.N.type === 'bot',
    );

    guest.send({ type: 'TAKE_SEAT', seat: 'W' });
    expect((await guest.waitForType('ERROR')).code).toBe('SEATS_LOCKED');

    spectator.send({
      type: 'JOIN_ROOM',
      roomCode: hostSession.roomCode,
      nickname: 'SpecPlayer',
    });
    await spectator.waitForType('SESSION_READY');
    await spectator.waitForType('ROOM_STATE', (m) => m.room.seatsLocked === true);

    spectator.send({ type: 'TAKE_SEAT', seat: 'N' });
    expect((await spectator.waitForType('ERROR')).code).toBe('SEATS_LOCKED');

    // Host can still sit in a bot seat even when seats are locked
    host.send({ type: 'TAKE_SEAT', seat: 'W' });
    const hostAtW = await host.waitForType(
      'ROOM_STATE',
      (m) => m.room.yourSeat === 'W' && m.room.seats.W.type === 'human',
    );
    expect(hostAtW.room.seats.S.type).toBe('open');

    // Unlocking seats allows spectator to take bot seat N directly
    host.send({ type: 'LOCK_SEATS', locked: false });
    await spectator.waitForType('ROOM_STATE', (m) => m.room.seatsLocked === false);

    spectator.send({ type: 'TAKE_SEAT', seat: 'N' });
    const specAtN = await spectator.waitForType(
      'ROOM_STATE',
      (m) => m.room.yourSeat === 'N' && m.room.seats.N.type === 'human',
    );
    expect(specAtN.room.seats.N.nickname).toBe('SpecPlayer');
  });

  // ==========================================================================
  // 18. Smart Dealer & Deal Number Handling on RETURN_TO_LOBBY
  // ==========================================================================
  it('preserves dealer and dealNumber when returning to lobby mid-hand and rotates dealer only after scoring', async () => {
    const laydownHands = (): Record<Seat, Card[]> => ({
      S: RANKS.map((rank) => ({ suit: 'S', rank })),
      N: RANKS.map((rank) => ({ suit: 'H', rank })),
      E: RANKS.map((rank) => ({ suit: 'D', rank })),
      W: RANKS.map((rank) => ({ suit: 'C', rank })),
    });

    const { info } = await bootServer({
      botStrategy: passOnlyBot,
      botMoveDelayMs: 5,
      trickCompleteDelayMs: 5,
      createGameFn: (opts) =>
        createGame({
          ...opts,
          hands: laydownHands(),
        }),
    });

    const host = await connectClient(info.wsUrl);
    host.send({
      type: 'CREATE_ROOM',
      nickname: 'DealerHost',
      mode: 'bidding',
      level: 2,
      visibility: 'private',
    });
    await host.waitForType('SESSION_READY');
    await host.waitForType('ROOM_STATE');

    // Start Deal #1 (dealer S) in bidding mode
    host.send({ type: 'START_GAME' });
    const deal1Bidding = await host.waitForType(
      'GAME_VIEW',
      (m) => m.view.phase === 'bidding',
    );
    expect(deal1Bidding.view.dealNumber).toBe(1);
    expect(deal1Bidding.view.dealer).toBe('S');

    // Return to lobby mid-hand (during bidding) -> dealer stays S, dealNumber does not advance
    host.send({ type: 'RETURN_TO_LOBBY' });
    await host.waitForType('ROOM_STATE', (m) => m.room.status === 'waiting');

    // Change settings to Quick Play and restart -> still Deal #1 with dealer S
    host.send({ type: 'UPDATE_ROOM_SETTINGS', mode: 'quick', level: 4 });
    await host.waitForType('ROOM_STATE', (m) => m.room.mode === 'quick');

    host.send({ type: 'START_GAME' });
    const deal1Quick = await host.waitForType(
      'GAME_VIEW',
      (m) => m.view.phase === 'playing',
    );
    expect(deal1Quick.view.dealNumber).toBe(1);
    expect(deal1Quick.view.dealer).toBe('S');

    // Return to lobby mid-play (before scoring) -> still keeps dealer S and Deal #1
    host.send({ type: 'RETURN_TO_LOBBY' });
    await host.waitForType('ROOM_STATE', (m) => m.room.status === 'waiting');

    host.send({ type: 'START_GAME' });
    const dummyTurn = await host.waitForType(
      'GAME_VIEW',
      (m) =>
        m.view.phase === 'playing' &&
        m.view.currentTurn === 'N' &&
        m.view.currentTrick.length === 1,
    );
    expect(dummyTurn.view.dealNumber).toBe(1);
    expect(dummyTurn.view.dealer).toBe('S');

    // Finish Trick 1 and claim remaining tricks so Deal #1 reaches 'scored'
    host.send({ type: 'PLAY_CARD', card: dummyTurn.view.legalCards[0]! });
    const southTurn = await host.waitForType(
      'GAME_VIEW',
      (m) =>
        m.view.phase === 'playing' &&
        m.view.currentTurn === 'S' &&
        m.view.currentTrick.length === 3,
    );
    host.send({ type: 'PLAY_CARD', card: southTurn.view.legalCards[0]! });
    await host.waitForType(
      'GAME_VIEW',
      (m) =>
        m.view.completedTricksCount === 1 &&
        m.view.currentTrick.length === 0 &&
        m.view.canClaimRemaining === true,
    );
    host.send({ type: 'CLAIM_TRICKS' });
    const scoredDeal1 = await host.waitForType(
      'GAME_VIEW',
      (m) => m.view.phase === 'scored',
    );
    expect(scoredDeal1.view.dealNumber).toBe(1);
    expect(scoredDeal1.view.dealer).toBe('S');

    // Return to lobby AFTER scoring -> dealer rotates S -> W, next start is Deal #2
    host.send({ type: 'RETURN_TO_LOBBY' });
    await host.waitForType('ROOM_STATE', (m) => m.room.status === 'waiting');

    host.send({ type: 'START_GAME' });
    const deal2View = await host.waitForType(
      'GAME_VIEW',
      (m) => m.view.phase === 'playing' && m.view.dealNumber === 2,
    );
    expect(deal2View.view.dealNumber).toBe(2);
    expect(deal2View.view.dealer).toBe('W');

    // Return mid-hand on Deal #2 -> restarting stays on Deal #2 with dealer W
    host.send({ type: 'RETURN_TO_LOBBY' });
    await host.waitForType('ROOM_STATE', (m) => m.room.status === 'waiting');

    host.send({ type: 'START_GAME' });
    const deal2Restart = await host.waitForType(
      'GAME_VIEW',
      (m) => m.view.phase === 'playing',
    );
    expect(deal2Restart.view.dealNumber).toBe(2);
    expect(deal2Restart.view.dealer).toBe('W');
  });

  // ==========================================================================
  // 19. Chat History Ring Buffer (Max 30) Replay on Join & Reconnect
  // ==========================================================================
  it('replays the 30 most recent chat messages on join and reconnect without duplicating the join system message', async () => {
    const { info } = await bootServer({
      rateLimit: {
        chatMessageMax: 100,
        chatMessageWindowMs: 60_000,
        wsMessageMax: 200,
        wsMessageWindowMs: 60_000,
      },
    });

    const host = await connectClient(info.wsUrl);
    host.send({
      type: 'CREATE_ROOM',
      nickname: 'ChatHost',
      mode: 'quick',
      visibility: 'private',
    });
    const hostSession = await host.waitForType('SESSION_READY');
    await host.waitForType('ROOM_STATE');

    // Send 5 early messages that will be evicted once history exceeds 30
    for (let i = 1; i <= 5; i++) {
      host.send({ type: 'SEND_CHAT', text: `Old ${i}` });
      await host.waitForType('CHAT_MESSAGE', (m) => m.message.text === `Old ${i}`);
    }

    // Send 1 quick phrase + 27 text messages + 2 system messages (join/leave) = 30 retained
    host.send({ type: 'SEND_QUICK_PHRASE', phraseId: 'nice_play' });
    await host.waitForType(
      'CHAT_MESSAGE',
      (m) => m.message.kind === 'quick_phrase' && m.message.quickPhraseId === 'nice_play',
    );

    for (let i = 1; i <= 27; i++) {
      host.send({ type: 'SEND_CHAT', text: `Keep ${i}` });
      await host.waitForType('CHAT_MESSAGE', (m) => m.message.text === `Keep ${i}`);
    }

    const tempGuest = await connectClient(info.wsUrl);
    tempGuest.send({
      type: 'JOIN_ROOM',
      roomCode: hostSession.roomCode,
      nickname: 'TempGuest',
    });
    await tempGuest.waitForType('SESSION_READY');
    await host.waitForType(
      'CHAT_MESSAGE',
      (m) => m.message.kind === 'system' && m.message.text === 'TempGuest joined the room.',
    );

    tempGuest.send({ type: 'LEAVE_ROOM' });
    await host.waitForType(
      'CHAT_MESSAGE',
      (m) => m.message.kind === 'system' && m.message.text === 'TempGuest left the room.',
    );

    // Late joiner joins -> receives 30 historical messages BEFORE their own join system message
    const lateJoiner = await connectClient(info.wsUrl);
    lateJoiner.send({
      type: 'JOIN_ROOM',
      roomCode: hostSession.roomCode,
      nickname: 'LateJoiner',
    });
    const lateSession = await lateJoiner.waitForType('SESSION_READY');
    await lateJoiner.waitForType('ROOM_STATE');
    await lateJoiner.waitForType(
      'CHAT_MESSAGE',
      (m) => m.message.kind === 'system' && m.message.text === 'LateJoiner joined the room.',
    );
    await host.waitForType(
      'CHAT_MESSAGE',
      (m) => m.message.kind === 'system' && m.message.text === 'LateJoiner joined the room.',
    );
    await delay(30);

    const joinerHistory = lateJoiner.chatMessages();
    expect(joinerHistory).toHaveLength(31);
    expect(joinerHistory[0]?.kind).toBe('quick_phrase');
    expect(joinerHistory[0]?.text).toBe('Nice play!');
    expect(joinerHistory[1]?.text).toBe('Keep 1');
    expect(joinerHistory[27]?.text).toBe('Keep 27');
    expect(joinerHistory[28]?.text).toBe('TempGuest joined the room.');
    expect(joinerHistory[29]?.text).toBe('TempGuest left the room.');
    expect(joinerHistory[30]?.text).toBe('LateJoiner joined the room.');
    // Old evicted messages must not be replayed
    expect(joinerHistory.some((m) => m.text.startsWith('Old '))).toBe(false);
    // Join system message emitted exactly once
    expect(
      joinerHistory.filter((m) => m.text === 'LateJoiner joined the room.'),
    ).toHaveLength(1);
    // Exact chronological ID match with host's last 31 messages
    expect(joinerHistory.map((m) => m.id)).toEqual(
      host.chatMessages().slice(-31).map((m) => m.id),
    );

    // Disconnect lateJoiner, host posts one more message, then lateJoiner reconnects
    await lateJoiner.close();
    await host.waitForType(
      'ROOM_STATE',
      (m) =>
        m.room.members.some(
          (mem) => mem.playerId === lateSession.playerId && mem.connected === false,
        ),
    );

    host.send({ type: 'SEND_CHAT', text: 'While you were away' });
    await host.waitForType('CHAT_MESSAGE', (m) => m.message.text === 'While you were away');

    const lateReconnected = await connectClient(info.wsUrl);
    lateReconnected.send({
      type: 'RECONNECT_ROOM',
      roomCode: hostSession.roomCode,
      sessionToken: lateSession.sessionToken,
    });
    await lateReconnected.waitForType('SESSION_READY');
    await lateReconnected.waitForType('ROOM_STATE');
    await lateReconnected.waitForType(
      'CHAT_MESSAGE',
      (m) => m.message.text === 'While you were away',
    );
    await delay(30);

    const reconnectedHistory = lateReconnected.chatMessages();
    expect(reconnectedHistory).toHaveLength(30);
    expect(reconnectedHistory[0]?.text).toBe('Keep 2');
    expect(reconnectedHistory[28]?.text).toBe('LateJoiner joined the room.');
    expect(reconnectedHistory[29]?.text).toBe('While you were away');
    expect(new Set(reconnectedHistory.map((m) => m.id)).size).toBe(30);
    expect(reconnectedHistory.map((m) => m.id)).toEqual(
      host.chatMessages().slice(-30).map((m) => m.id),
    );
  });

  // ==========================================================================
  // 20. Guarded Bot Turn Execution (No Uncaught Timer Crash)
  // ==========================================================================
  it('catches unexpected errors in executeBotTurn without crashing the server or looping infinitely', async () => {
    let throwCount = 0;
    const recordedErrors: Array<{ err: unknown; context: string }> = [];

    const crashingBot: BotStrategy = {
      ...baselineBot,
      name: 'crashing-bot-test',
      chooseBid: () => {
        throwCount += 1;
        throw new Error('Simulated bot strategy crash');
      },
    };

    const { server, info } = await bootServer({
      botStrategy: crashingBot,
      botMoveDelayMs: 5,
      onError: (err, context) => {
        recordedErrors.push({ err, context });
      },
    });

    const host = await connectClient(info.wsUrl);
    host.send({
      type: 'CREATE_ROOM',
      nickname: 'ResilientHost',
      mode: 'bidding',
      level: 2,
      visibility: 'private',
    });
    const session = await host.waitForType('SESSION_READY');
    await host.waitForType('ROOM_STATE');

    // Start game (Host at S is dealer, bots at W/N/E)
    host.send({ type: 'START_GAME' });
    await host.waitForType(
      'GAME_VIEW',
      (m) => m.view.phase === 'bidding' && m.view.currentTurn === 'S',
    );

    // Host bids 1 -> triggers West bot timer, which throws inside executeBotTurn
    host.send({ type: 'MAKE_BID', bid: '1' });

    // Wait well past botMoveDelayMs so the timer fires and verify it does not loop
    await delay(60);
    expect(throwCount).toBe(1);
    expect(recordedErrors).toHaveLength(1);
    expect(recordedErrors[0]?.err).toBeInstanceOf(Error);
    expect((recordedErrors[0]?.err as Error).message).toBe(
      'Simulated bot strategy crash',
    );
    expect(recordedErrors[0]?.context).toContain(session.roomCode);

    // Server and room stay alive and handle subsequent HTTP & WS requests cleanly
    const healthRes = await fetch(`${info.url}/api/health`);
    expect(healthRes.status).toBe(200);
    const health = (await healthRes.json()) as { ok: boolean; rooms: number };
    expect(health.ok).toBe(true);
    expect(health.rooms).toBe(1);
    expect(server.roomManager.activeRoomCount).toBe(1);

    host.send({ type: 'RETURN_TO_LOBBY' });
    const lobbyState = await host.waitForType(
      'ROOM_STATE',
      (m) => m.room.status === 'waiting',
    );
    expect(lobbyState.room.code).toBe(session.roomCode);

    host.send({ type: 'UPDATE_ROOM_SETTINGS', level: 4 });
    const updated = await host.waitForType(
      'ROOM_STATE',
      (m) => m.room.level === 4,
    );
    expect(updated.room.level).toBe(4);
  });

  // ==========================================================================
  // 21. Self-Rejoin Idempotency & No Detached Room Bug
  // ==========================================================================
  it('handles self-rejoin JOIN_ROOM idempotently for a sole member without detaching the room', async () => {
    const { server, info } = await bootServer({ botStrategy: passOnlyBot });

    const host = await connectClient(info.wsUrl);
    host.send({
      type: 'CREATE_ROOM',
      nickname: 'SoloHost',
      mode: 'bidding',
      visibility: 'public',
    });
    const createdSession = await host.waitForType('SESSION_READY');
    const createdState = await host.waitForType('ROOM_STATE');
    expect(createdState.room.yourSeat).toBe('S');
    expect(server.roomManager.activeRoomCount).toBe(1);

    // Sole member sends JOIN_ROOM for the same room code
    host.send({
      type: 'JOIN_ROOM',
      roomCode: createdSession.roomCode,
      nickname: 'SoloHost',
    });
    const rejoinedSession = await host.waitForType('SESSION_READY');
    const rejoinedState = await host.waitForType('ROOM_STATE');

    expect(rejoinedSession.roomCode).toBe(createdSession.roomCode);
    expect(rejoinedSession.playerId).toBe(createdSession.playerId);
    expect(rejoinedSession.sessionToken).toBe(createdSession.sessionToken);
    expect(rejoinedState.room.hostId).toBe(createdSession.playerId);
    expect(rejoinedState.room.yourSeat).toBe('S');
    expect(rejoinedState.room.members).toHaveLength(1);
    expect(server.roomManager.activeRoomCount).toBe(1);

    // Subsequent room actions on the live room still succeed
    host.send({ type: 'UPDATE_ROOM_SETTINGS', level: 5 });
    const updatedRoom = await host.waitForType(
      'ROOM_STATE',
      (m) => m.room.level === 5,
    );
    expect(updatedRoom.room.level).toBe(5);

    host.send({ type: 'START_GAME' });
    const startedRoom = await host.waitForType(
      'ROOM_STATE',
      (m) => m.room.status === 'playing',
    );
    expect(startedRoom.room.status).toBe('playing');
    const startView = await host.waitForType(
      'GAME_VIEW',
      (m) => m.view.phase === 'bidding' && m.view.viewerSeat === 'S',
    );
    expect(startView.view.yourHand).toHaveLength(13);

    // Self-rejoin mid-game also re-sends GAME_VIEW without breaking active game
    host.send({
      type: 'JOIN_ROOM',
      roomCode: createdSession.roomCode,
      nickname: 'SoloHost',
    });
    await host.waitForType('SESSION_READY');
    await host.waitForType('ROOM_STATE', (m) => m.room.status === 'playing');
    const refreshedView = await host.waitForType(
      'GAME_VIEW',
      (m) => m.view.phase === 'bidding' && m.view.viewerSeat === 'S',
    );
    expect(refreshedView.view.yourHand).toHaveLength(13);

    // Same-socket RECONNECT_ROOM also preserves the room cleanly
    host.send({
      type: 'RECONNECT_ROOM',
      roomCode: createdSession.roomCode,
      sessionToken: createdSession.sessionToken,
    });
    const reconnectedSession = await host.waitForType('SESSION_READY');
    expect(reconnectedSession.playerId).toBe(createdSession.playerId);
    await host.waitForType('ROOM_STATE', (m) => m.room.status === 'playing');
    await host.waitForType('GAME_VIEW', (m) => m.view.viewerSeat === 'S');
    expect(server.roomManager.activeRoomCount).toBe(1);
  });

  // ==========================================================================
  // 22. Helmet Security Headers & CORS Credentials Hardening
  // ==========================================================================
  it('emits Helmet security headers with Handz CSP and omits Access-Control-Allow-Credentials', async () => {
    const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'handz-helmet-'));
    try {
      await fs.writeFile(
        path.join(tmpDir, 'index.html'),
        '<!doctype html><html><body>Handz Helmet</body></html>',
      );

      const { info: defaultInfo } = await bootServer({ clientDistDir: tmpDir });

      // Static HTML response carries Helmet CSP + X-Content-Type-Options and no COEP
      const htmlRes = await fetch(`${defaultInfo.url}/`, {
        headers: { Origin: 'https://example.com' },
      });
      expect(htmlRes.status).toBe(200);
      expect(htmlRes.headers.get('x-content-type-options')).toBe('nosniff');
      expect(htmlRes.headers.get('cross-origin-embedder-policy')).toBeNull();
      expect(htmlRes.headers.get('access-control-allow-credentials')).toBeNull();

      const csp = htmlRes.headers.get('content-security-policy');
      expect(csp).not.toBeNull();
      expect(csp).toContain("default-src 'self'");
      expect(csp).toContain("script-src 'self'");
      expect(csp).toContain(
        "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com",
      );
      expect(csp).toContain("font-src 'self' https://fonts.gstatic.com");
      expect(csp).toContain("img-src 'self' data:");
      expect(csp).toContain("connect-src 'self' ws: wss:");
      expect(csp).toContain("object-src 'none'");
      expect(csp).toContain("base-uri 'self'");
      expect(csp).toContain("frame-ancestors 'none'");

      // API CORS response with explicit allowedOrigins also omits credentials header
      const { info: restrictedInfo } = await bootServer({
        allowedOrigins: ['https://handz.app'],
      });
      const corsRes = await fetch(`${restrictedInfo.url}/api/health`, {
        headers: { Origin: 'https://handz.app' },
      });
      expect(corsRes.status).toBe(200);
      expect(corsRes.headers.get('access-control-allow-origin')).toBe(
        'https://handz.app',
      );
      expect(corsRes.headers.get('access-control-allow-credentials')).toBeNull();
      expect(corsRes.headers.get('x-content-type-options')).toBe('nosniff');
      expect(corsRes.headers.get('content-security-policy')).not.toBeNull();
    } finally {
      await fs.rm(tmpDir, { recursive: true, force: true });
    }
  });

  // ==========================================================================
  // 23. Live GAME_VIEW Masks Deal Seed Until Scored (Players & Spectators)
  // ==========================================================================
  it('hides deal seed in live GAME_VIEW across bidding, choose_strain, and playing for players and spectators, revealing it only at scored', async () => {
    const FIXED_SEED = 424242;
    const laydownHands = (): Record<Seat, Card[]> => ({
      S: RANKS.map((rank) => ({ suit: 'S', rank })),
      N: RANKS.map((rank) => ({ suit: 'H', rank })),
      E: RANKS.map((rank) => ({ suit: 'D', rank })),
      W: RANKS.map((rank) => ({ suit: 'C', rank })),
    });

    const { info } = await bootServer({
      botStrategy: passOnlyBot,
      botMoveDelayMs: 5,
      trickCompleteDelayMs: 5,
      createGameFn: (opts) =>
        createGame({
          ...opts,
          seed: FIXED_SEED,
          hands: laydownHands(),
        }),
    });

    const host = await connectClient(info.wsUrl);
    const spectator = await connectClient(info.wsUrl);

    host.send({
      type: 'CREATE_ROOM',
      nickname: 'SeedHost',
      mode: 'bidding',
      level: 2,
      visibility: 'private',
    });
    const hostSession = await host.waitForType('SESSION_READY');
    await host.waitForType('ROOM_STATE');

    spectator.send({
      type: 'JOIN_ROOM',
      roomCode: hostSession.roomCode,
      nickname: 'SeedSpec',
    });
    await spectator.waitForType('SESSION_READY');
    await spectator.waitForType('ROOM_STATE');

    // Start bidding hand -> seed is null for both player and spectator
    host.send({ type: 'START_GAME' });
    const hostBidView = await host.waitForType(
      'GAME_VIEW',
      (m) => m.view.phase === 'bidding' && m.view.currentTurn === 'S',
    );
    const specBidView = await spectator.waitForType(
      'GAME_VIEW',
      (m) => m.view.phase === 'bidding',
    );
    expect(hostBidView.view.seed).toBeNull();
    expect(specBidView.view.seed).toBeNull();

    // Host bids 1 -> bots pass -> choose_strain still hides seed
    host.send({ type: 'MAKE_BID', bid: '1' });
    const hostStrainView = await host.waitForType(
      'GAME_VIEW',
      (m) => m.view.phase === 'choose_strain',
    );
    const specStrainView = await spectator.waitForType(
      'GAME_VIEW',
      (m) => m.view.phase === 'choose_strain',
    );
    expect(hostStrainView.view.seed).toBeNull();
    expect(specStrainView.view.seed).toBeNull();

    // Host chooses Spades -> playing phase hides seed while tricks are in progress
    host.send({ type: 'CHOOSE_STRAIN', strain: 'S' });
    const dummyTurn = await host.waitForType(
      'GAME_VIEW',
      (m) =>
        m.view.phase === 'playing' &&
        m.view.currentTurn === 'N' &&
        m.view.currentTrick.length === 1,
    );
    expect(dummyTurn.view.seed).toBeNull();
    const specPlayingView = await spectator.waitForType(
      'GAME_VIEW',
      (m) => m.view.phase === 'playing' && m.view.currentTrick.length === 1,
    );
    expect(specPlayingView.view.seed).toBeNull();

    // Complete Trick 1 and claim remaining tricks -> scored reveals exact integer seed
    host.send({ type: 'PLAY_CARD', card: dummyTurn.view.legalCards[0]! });
    const southTurn = await host.waitForType(
      'GAME_VIEW',
      (m) =>
        m.view.phase === 'playing' &&
        m.view.currentTurn === 'S' &&
        m.view.currentTrick.length === 3,
    );
    expect(southTurn.view.seed).toBeNull();
    host.send({ type: 'PLAY_CARD', card: southTurn.view.legalCards[0]! });
    await host.waitForType(
      'GAME_VIEW',
      (m) =>
        m.view.completedTricksCount === 1 &&
        m.view.currentTrick.length === 0 &&
        m.view.canClaimRemaining === true,
    );

    host.send({ type: 'CLAIM_TRICKS' });
    const hostScored = await host.waitForType(
      'GAME_VIEW',
      (m) => m.view.phase === 'scored',
    );
    const specScored = await spectator.waitForType(
      'GAME_VIEW',
      (m) => m.view.phase === 'scored',
    );
    expect(hostScored.view.seed).toBe(FIXED_SEED);
    expect(specScored.view.seed).toBe(FIXED_SEED);

    // REPLAY_HAND masks seed again during live play
    host.send({ type: 'REPLAY_HAND' });
    const hostReplay = await host.waitForType(
      'GAME_VIEW',
      (m) => m.view.phase === 'bidding',
    );
    const specReplay = await spectator.waitForType(
      'GAME_VIEW',
      (m) => m.view.phase === 'bidding',
    );
    expect(hostReplay.view.seed).toBeNull();
    expect(specReplay.view.seed).toBeNull();
  });

  // ==========================================================================
  // 24. Host Disconnect Auto-Transfer After Grace Period
  // ==========================================================================
  it('auto-transfers host after hostDisconnectGraceMs, cancels transfer on host reconnect, and starts timer when a member joins while host is offline', async () => {
    const { info } = await bootServer({
      hostDisconnectGraceMs: 80,
    });

    const lobbyWatcher = await connectClient(info.wsUrl);
    lobbyWatcher.send({ type: 'SUBSCRIBE_LOBBY' });
    await lobbyWatcher.waitForType('LOBBY_ROOMS');

    // (1) Host disconnects while guest is connected -> transfers after grace period
    const host = await connectClient(info.wsUrl);
    const guest = await connectClient(info.wsUrl);

    host.send({
      type: 'CREATE_ROOM',
      nickname: 'OrigHost',
      mode: 'quick',
      visibility: 'public',
    });
    const hostSession = await host.waitForType('SESSION_READY');
    await host.waitForType('ROOM_STATE');

    guest.send({
      type: 'JOIN_ROOM',
      roomCode: hostSession.roomCode,
      nickname: 'GuestTwo',
    });
    const guestSession = await guest.waitForType('SESSION_READY');
    await guest.waitForType('ROOM_STATE');

    await host.close();

    // Immediately on disconnect, host has NOT transferred yet
    const disconnectState = await guest.waitForType(
      'ROOM_STATE',
      (m) =>
        m.room.members.some(
          (mem) => mem.playerId === hostSession.playerId && mem.connected === false,
        ),
    );
    expect(disconnectState.room.hostId).toBe(hostSession.playerId);

    // After hostDisconnectGraceMs, guest becomes host, lobby updates, and system chat emits
    const transferredState = await guest.waitForType(
      'ROOM_STATE',
      (m) => m.room.hostId === guestSession.playerId,
    );
    expect(transferredState.room.hostId).toBe(guestSession.playerId);
    expect(
      transferredState.room.members.find((m) => m.playerId === guestSession.playerId)
        ?.isHost,
    ).toBe(true);

    const transferChat = await guest.waitForType(
      'CHAT_MESSAGE',
      (m) =>
        m.message.kind === 'system' &&
        m.message.text === 'OrigHost disconnected — GuestTwo is now the host.',
    );
    expect(transferChat.message.kind).toBe('system');

    const lobbyUpdated = await lobbyWatcher.waitForType(
      'LOBBY_ROOMS',
      (m) =>
        m.rooms.some(
          (r) => r.code === hostSession.roomCode && r.hostNickname === 'GuestTwo',
        ),
    );
    expect(lobbyUpdated.rooms[0]?.hostNickname).toBe('GuestTwo');

    // (2) Host disconnects and reconnects before grace expires -> timer cancelled, host kept
    const host2 = await connectClient(info.wsUrl);
    const guest2 = await connectClient(info.wsUrl);
    host2.send({
      type: 'CREATE_ROOM',
      nickname: 'QuickReconnectHost',
      mode: 'quick',
      visibility: 'private',
    });
    const host2Session = await host2.waitForType('SESSION_READY');
    await host2.waitForType('ROOM_STATE');

    guest2.send({
      type: 'JOIN_ROOM',
      roomCode: host2Session.roomCode,
      nickname: 'GuestStay',
    });
    await guest2.waitForType('SESSION_READY');
    await guest2.waitForType('ROOM_STATE');

    await host2.close();
    await guest2.waitForType(
      'ROOM_STATE',
      (m) =>
        m.room.members.some(
          (mem) => mem.playerId === host2Session.playerId && mem.connected === false,
        ),
    );

    // Reconnect well before 80ms grace period
    const host2Back = await connectClient(info.wsUrl);
    host2Back.send({
      type: 'RECONNECT_ROOM',
      roomCode: host2Session.roomCode,
      sessionToken: host2Session.sessionToken,
    });
    await host2Back.waitForType('SESSION_READY');
    await host2Back.waitForType('ROOM_STATE');

    // Wait well past grace period to confirm no transfer occurs
    await delay(140);
    expect(guest2.latestRoomState()?.hostId).toBe(host2Session.playerId);
    expect(
      guest2
        .chatMessages()
        .some((m) => m.text.includes('is now the host.')),
    ).toBe(false);

    // (3) Host disconnects while alone, then a new member joins while host is offline -> grace timer starts & transfers
    const host3 = await connectClient(info.wsUrl);
    host3.send({
      type: 'CREATE_ROOM',
      nickname: 'SoloOfflineHost',
      mode: 'quick',
      visibility: 'private',
    });
    const host3Session = await host3.waitForType('SESSION_READY');
    await host3.waitForType('ROOM_STATE');

    await host3.close();
    await delay(25);

    const lateJoiner = await connectClient(info.wsUrl);
    lateJoiner.send({
      type: 'JOIN_ROOM',
      roomCode: host3Session.roomCode,
      nickname: 'LateHost',
    });
    const lateSession = await lateJoiner.waitForType('SESSION_READY');
    await lateJoiner.waitForType('ROOM_STATE');

    const lateTransferred = await lateJoiner.waitForType(
      'ROOM_STATE',
      (m) => m.room.hostId === lateSession.playerId,
    );
    expect(lateTransferred.room.hostId).toBe(lateSession.playerId);
    await lateJoiner.waitForType(
      'CHAT_MESSAGE',
      (m) =>
        m.message.kind === 'system' &&
        m.message.text === 'SoloOfflineHost disconnected — LateHost is now the host.',
    );
  });

  // ==========================================================================
  // 25. Stale Disconnected Member Eviction & ROOM_FULL Prevention
  // ==========================================================================
  it('evicts oldest disconnected unseated spectator to prevent ROOM_FULL and evicts stale disconnected members during evictIdleRooms', async () => {
    const { server, info } = await bootServer({
      maxConnectionsPerIp: 40,
      disconnectedMemberTtlMs: 60,
      botStrategy: passOnlyBot,
      botMoveDelayMs: 5,
    });

    // Part 1: Capacity eviction on JOIN_ROOM at MAX_MEMBERS_PER_ROOM (16)
    const host = await connectClient(info.wsUrl);
    host.send({
      type: 'CREATE_ROOM',
      nickname: 'CapHost',
      mode: 'quick',
      visibility: 'private',
    });
    const hostSession = await host.waitForType('SESSION_READY');
    await host.waitForType('ROOM_STATE');

    const spectators: Array<{ client: TestWsClient; token: string; playerId: string }> =
      [];
    for (let i = 0; i < 15; i++) {
      const spec = await connectClient(info.wsUrl);
      spec.send({
        type: 'JOIN_ROOM',
        roomCode: hostSession.roomCode,
        nickname: `Spec${i}`,
      });
      const sess = await spec.waitForType('SESSION_READY');
      await spec.waitForType('ROOM_STATE');
      spectators.push({
        client: spec,
        token: sess.sessionToken,
        playerId: sess.playerId,
      });
    }

    // Room has 16 connected members -> 17th player rejected with ROOM_FULL
    const newcomer = await connectClient(info.wsUrl);
    newcomer.send({
      type: 'JOIN_ROOM',
      roomCode: hostSession.roomCode,
      nickname: 'Player17',
    });
    expect((await newcomer.waitForType('ERROR')).code).toBe('ROOM_FULL');

    // Disconnect Spec0 first (oldest), then Spec1
    await spectators[0]!.client.close();
    await host.waitForType(
      'ROOM_STATE',
      (m) =>
        m.room.members.some(
          (mem) =>
            mem.playerId === spectators[0]!.playerId && mem.connected === false,
        ),
    );
    await delay(15);
    await spectators[1]!.client.close();
    await host.waitForType(
      'ROOM_STATE',
      (m) =>
        m.room.members.some(
          (mem) =>
            mem.playerId === spectators[1]!.playerId && mem.connected === false,
        ),
    );

    // Now Player17 joins cleanly by evicting oldest disconnected unseated spectator (Spec0)
    newcomer.send({
      type: 'JOIN_ROOM',
      roomCode: hostSession.roomCode,
      nickname: 'Player17',
    });
    const p17Session = await newcomer.waitForType('SESSION_READY');
    const p17Room = await newcomer.waitForType('ROOM_STATE');
    expect(p17Session.roomCode).toBe(hostSession.roomCode);
    expect(p17Room.room.members).toHaveLength(16);
    expect(
      p17Room.room.members.some((m) => m.playerId === spectators[0]!.playerId),
    ).toBe(false);
    expect(
      p17Room.room.members.some((m) => m.playerId === spectators[1]!.playerId),
    ).toBe(true);

    // Evicted Spec0 token is invalidated
    const spec0Retry = await connectClient(info.wsUrl);
    spec0Retry.send({
      type: 'RECONNECT_ROOM',
      roomCode: hostSession.roomCode,
      sessionToken: spectators[0]!.token,
    });
    expect((await spec0Retry.waitForType('ERROR')).code).toBe('INVALID_SESSION');

    // Part 2: evictIdleRooms evicts stale seated members (waiting -> open; playing -> bot sub-in; 0 members -> close)
    const lobbyWatcher = await connectClient(info.wsUrl);
    lobbyWatcher.send({ type: 'SUBSCRIBE_LOBBY' });
    await lobbyWatcher.waitForType('LOBBY_ROOMS');

    const hostWait = await connectClient(info.wsUrl);
    const guestWait = await connectClient(info.wsUrl);
    hostWait.send({
      type: 'CREATE_ROOM',
      nickname: 'EvictHost',
      mode: 'bidding',
      level: 2,
      visibility: 'public',
    });
    const waitRoomSess = await hostWait.waitForType('SESSION_READY');
    await hostWait.waitForType('ROOM_STATE');

    guestWait.send({
      type: 'JOIN_ROOM',
      roomCode: waitRoomSess.roomCode,
      nickname: 'WaitGuest',
    });
    const waitGuestSess = await guestWait.waitForType('SESSION_READY');
    await guestWait.waitForType('ROOM_STATE');
    guestWait.send({ type: 'TAKE_SEAT', seat: 'E' });
    await guestWait.waitForType('ROOM_STATE', (m) => m.room.yourSeat === 'E');

    // Disconnect in waiting lobby -> after TTL, evictIdleRooms reopens seat E
    await guestWait.close();
    await hostWait.waitForType(
      'ROOM_STATE',
      (m) => m.room.seats.E.connected === false,
    );
    await delay(80);
    server.roomManager.evictIdleRooms();

    const afterWaitEvict = await hostWait.waitForType(
      'ROOM_STATE',
      (m) => m.room.seats.E.type === 'open',
    );
    expect(
      afterWaitEvict.room.members.some(
        (m) => m.playerId === waitGuestSess.playerId,
      ),
    ).toBe(false);

    // Join a seated player, start game, disconnect on their turn -> evictIdleRooms subs bot & advances auction!
    const guestPlay = await connectClient(info.wsUrl);
    guestPlay.send({
      type: 'JOIN_ROOM',
      roomCode: waitRoomSess.roomCode,
      nickname: 'PlayGuest',
    });
    await guestPlay.waitForType('SESSION_READY');
    await guestPlay.waitForType('ROOM_STATE');
    guestPlay.send({ type: 'TAKE_SEAT', seat: 'E' });
    await guestPlay.waitForType('ROOM_STATE', (m) => m.room.yourSeat === 'E');

    hostWait.send({ type: 'START_GAME' });
    await hostWait.waitForType(
      'GAME_VIEW',
      (m) => m.view.phase === 'bidding' && m.view.currentTurn === 'S',
    );
    hostWait.send({ type: 'MAKE_BID', bid: '1' });
    await hostWait.waitForType(
      'GAME_VIEW',
      (m) => m.view.phase === 'bidding' && m.view.currentTurn === 'E',
    );

    await guestPlay.close();
    await hostWait.waitForType(
      'ROOM_STATE',
      (m) => m.room.seats.E.connected === false,
    );
    await delay(80);
    server.roomManager.evictIdleRooms();

    // Bot takes over seat E and passes -> South enters choose_strain!
    const afterSubRoom = await hostWait.waitForType(
      'ROOM_STATE',
      (m) => m.room.seats.E.type === 'bot',
    );
    expect(afterSubRoom.room.seats.E.type).toBe('bot');
    const chooseStrain = await hostWait.waitForType(
      'GAME_VIEW',
      (m) => m.view.phase === 'choose_strain' && m.view.currentTurn === 'S',
    );
    expect(chooseStrain.view.highestBid?.seat).toBe('S');

    // Last member disconnects -> after TTL, room closes and disappears from public lobby
    await hostWait.close();
    await delay(80);
    const closedCount = server.roomManager.evictIdleRooms();
    expect(closedCount).toBe(1);
    const lobbyAfterClose = await lobbyWatcher.waitForType(
      'LOBBY_ROOMS',
      (m) => !m.rooms.some((r) => r.code === waitRoomSess.roomCode),
    );
    expect(
      lobbyAfterClose.rooms.some((r) => r.code === waitRoomSess.roomCode),
    ).toBe(false);
  });

  // ==========================================================================
  // 26. Quick Play Bot-Declarer Transfer to Human Partner (North)
  // ==========================================================================
  it('transfers bot South declarer to human North in Quick Play on START_GAME, REPLAY_HAND, and NEXT_HAND', async () => {
    const laydownHands = (): Record<Seat, Card[]> => ({
      S: RANKS.map((rank) => ({ suit: 'S', rank })),
      N: RANKS.map((rank) => ({ suit: 'H', rank })),
      E: RANKS.map((rank) => ({ suit: 'D', rank })),
      W: RANKS.map((rank) => ({ suit: 'C', rank })),
    });

    const { info } = await bootServer({
      botMoveDelayMs: 5,
      trickCompleteDelayMs: 5,
      createGameFn: (opts) =>
        createGame({
          ...opts,
          hands: laydownHands(),
        }),
    });

    const host = await connectClient(info.wsUrl);
    host.send({
      type: 'CREATE_ROOM',
      nickname: 'NorthHuman',
      mode: 'quick',
      visibility: 'private',
    });
    await host.waitForType('SESSION_READY');
    await host.waitForType('ROOM_STATE');

    // Move host from S to N so S is open (becomes Bot South on START_GAME)
    host.send({ type: 'TAKE_SEAT', seat: 'N' });
    const movedRoom = await host.waitForType(
      'ROOM_STATE',
      (m) => m.room.yourSeat === 'N' && m.room.seats.S.type === 'open',
    );
    expect(movedRoom.room.seats.N.type).toBe('human');

    // START_GAME -> Quick Play auto-contract assigns S, transferred immediately to human N!
    host.send({ type: 'START_GAME' });
    const startView = await host.waitForType(
      'GAME_VIEW',
      (m) => m.view.dealNumber === 1 && m.view.phase === 'playing',
    );
    expect(startView.view.contract?.declarer).toBe('N');
    expect(startView.view.dummySeat).toBe('S');

    const startHandoffChat = await host.waitForType(
      'CHAT_MESSAGE',
      (m) =>
        m.message.kind === 'system' &&
        m.message.text ===
          'NorthHuman (North) took over as declarer from partner Bot (South).',
    );
    expect(startHandoffChat.message.kind).toBe('system');

    // Opening lead comes from East (left of North), then dummy South is controlled by North!
    const dummyTurn = await host.waitForType(
      'GAME_VIEW',
      (m) =>
        m.view.dealNumber === 1 &&
        m.view.currentTurn === 'S' &&
        m.view.currentTrick.length === 1,
    );
    expect(dummyTurn.view.currentTrick[0]?.seat).toBe('E');
    expect(dummyTurn.view.activeControlSeat).toBe('N');
    expect(dummyTurn.view.canAct).toBe(true);

    // REPLAY_HAND preserves transferred human North declarer cleanly
    host.send({ type: 'REPLAY_HAND' });
    const replayView = await host.waitForType(
      'GAME_VIEW',
      (m) =>
        m.view.dealNumber === 1 &&
        m.view.phase === 'playing' &&
        m.view.currentTrick.length === 0 &&
        m.view.completedTricksCount === 0,
    );
    expect(replayView.view.contract?.declarer).toBe('N');
    expect(replayView.view.dummySeat).toBe('S');
    expect(replayView.view.currentTurn).toBe('E');
    const replayDummyTurn = await host.waitForType(
      'GAME_VIEW',
      (m) =>
        m.view.dealNumber === 1 &&
        m.view.currentTurn === 'S' &&
        m.view.currentTrick.length === 1,
    );
    expect(replayDummyTurn.view.currentTrick[0]?.seat).toBe('E');
    expect(replayDummyTurn.view.activeControlSeat).toBe('N');
    expect(replayDummyTurn.view.canAct).toBe(true);

    // NEXT_HAND also transfers declarer to human North
    host.send({ type: 'NEXT_HAND' });
    const nextView = await host.waitForType(
      'GAME_VIEW',
      (m) => m.view.dealNumber === 2 && m.view.phase === 'playing',
    );
    expect(nextView.view.contract?.declarer).toBe('N');
    expect(nextView.view.dummySeat).toBe('S');
    await host.waitForType(
      'CHAT_MESSAGE',
      (m) =>
        m.message.kind === 'system' &&
        m.message.text ===
          'NorthHuman (North) took over as declarer from partner Bot (South).',
    );
  });

  // ==========================================================================
  // 27. 4-Bot Table With Spectator Bids Without Freezing & Caps Redeals at 5
  // ==========================================================================
  it('allows a 4-bot table with spectator to bid and finish a hand, while capping consecutive all-bot redeals at 5', async () => {
    // Part 1: 4 bots with a bidding strategy complete auction and play to scored
    const openingBidderBot: BotStrategy = {
      ...baselineBot,
      name: 'opening-bidder-test',
      chooseBid: (view) => (view.highestBid === null ? '1' : 'P'),
      chooseStrain: () => 'NT',
    };

    const { info: bidInfo } = await bootServer({
      botStrategy: openingBidderBot,
      botMoveDelayMs: 2,
      trickCompleteDelayMs: 2,
    });

    const specHost = await connectClient(bidInfo.wsUrl);
    specHost.send({
      type: 'CREATE_ROOM',
      nickname: 'SpecHost',
      mode: 'bidding',
      level: 2,
      visibility: 'private',
    });
    await specHost.waitForType('SESSION_READY');
    await specHost.waitForType('ROOM_STATE');

    // Host vacates seat -> all 4 seats become bots on START_GAME
    specHost.send({ type: 'LEAVE_SEAT' });
    await specHost.waitForType('ROOM_STATE', (m) => m.room.yourSeat === null);

    specHost.send({ type: 'START_GAME' });
    const startedRoom = await specHost.waitForType(
      'ROOM_STATE',
      (m) => m.room.status === 'playing',
    );
    expect(startedRoom.room.seats.N.type).toBe('bot');
    expect(startedRoom.room.seats.E.type).toBe('bot');
    expect(startedRoom.room.seats.S.type).toBe('bot');
    expect(startedRoom.room.seats.W.type).toBe('bot');

    // Bots bid, choose NT, play all 13 tricks, and reach 'scored' without freezing
    const scoredView = await specHost.waitForType(
      'GAME_VIEW',
      (m) => m.view.phase === 'scored',
      6000,
    );
    expect(scoredView.view.contract?.strain).toBe('NT');
    expect(scoredView.view.nsTricks + scoredView.view.ewTricks).toBe(13);
    expect(scoredView.view.seed).toEqual(expect.any(Number));

    // Part 2: 4 pass-only bots cap consecutive redeals at 5 instead of looping infinitely
    const { info: passInfo } = await bootServer({
      botStrategy: passOnlyBot,
      botMoveDelayMs: 2,
      trickCompleteDelayMs: 2,
    });

    const passSpecHost = await connectClient(passInfo.wsUrl);
    passSpecHost.send({
      type: 'CREATE_ROOM',
      nickname: 'PassSpecHost',
      mode: 'bidding',
      level: 2,
      visibility: 'private',
    });
    await passSpecHost.waitForType('SESSION_READY');
    await passSpecHost.waitForType('ROOM_STATE');

    passSpecHost.send({ type: 'LEAVE_SEAT' });
    await passSpecHost.waitForType('ROOM_STATE', (m) => m.room.yourSeat === null);

    passSpecHost.send({ type: 'START_GAME' });
    const cappedDeal = await passSpecHost.waitForType(
      'GAME_VIEW',
      (m) => m.view.phase === 'bidding' && m.view.dealNumber === 6,
      4000,
    );
    expect(cappedDeal.view.dealNumber).toBe(6);

    const pauseChat = await passSpecHost.waitForType(
      'CHAT_MESSAGE',
      (m) =>
        m.message.kind === 'system' &&
        m.message.text.includes('5 consecutive passed-out deals'),
    );
    expect(pauseChat.message.kind).toBe('system');

    // Wait well past botMoveDelayMs and verify redeals stopped at Deal #6
    await delay(80);
    expect(passSpecHost.latestGameView()?.dealNumber).toBe(6);

    // Spectator taking a seat mid-game resets the counter and resumes bidding
    passSpecHost.send({ type: 'TAKE_SEAT', seat: 'S' });
    await passSpecHost.waitForType(
      'ROOM_STATE',
      (m) => m.room.yourSeat === 'S' && m.room.seats.S.type === 'human',
    );
    const humanTurn = await passSpecHost.waitForType(
      'GAME_VIEW',
      (m) =>
        m.view.phase === 'bidding' &&
        m.view.currentTurn === 'S' &&
        m.view.canAct === true,
    );
    expect(humanTurn.view.canAct).toBe(true);
  });

  // ==========================================================================
  // 28. Production WS/CORS Same-Origin Hardening & HTTP Compression
  // ==========================================================================
  it('rejects cross-origin WS upgrades in production when ALLOWED_ORIGIN is unset and compresses static assets with gzip/br', async () => {
    const prevNodeEnv = process.env.NODE_ENV;
    const prevAllowedOrigin = process.env.ALLOWED_ORIGIN;
    const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'handz-prod-'));

    const expectWsStatus = (
      wsUrl: string,
      headers?: Record<string, string>,
    ): Promise<number> =>
      new Promise<number>((resolve, reject) => {
        const ws = new WebSocket(wsUrl, headers ? { headers } : undefined);
        ws.once('unexpected-response', (_req, res) => {
          ws.terminate();
          resolve(res.statusCode ?? 0);
        });
        ws.once('open', () => {
          ws.terminate();
          reject(new Error('Expected WS upgrade rejection, but socket opened'));
        });
        ws.once('error', () => {
          // expected after unexpected-response
        });
      });

    const rawGet = (
      urlStr: string,
      headers: Record<string, string>,
    ): Promise<{
      statusCode: number;
      headers: http.IncomingHttpHeaders;
      body: Buffer;
    }> =>
      new Promise((resolve, reject) => {
        const req = http.get(urlStr, { headers }, (res) => {
          const chunks: Buffer[] = [];
          res.on('data', (chunk: Buffer) => chunks.push(chunk));
          res.on('end', () => {
            resolve({
              statusCode: res.statusCode ?? 0,
              headers: res.headers,
              body: Buffer.concat(chunks),
            });
          });
        });
        req.on('error', reject);
      });

    try {
      await fs.mkdir(path.join(tmpDir, 'assets'), { recursive: true });
      await fs.writeFile(
        path.join(tmpDir, 'index.html'),
        '<!doctype html><html><body>Handz Prod</body></html>',
      );
      const largeAssetPayload = `console.log("${'handz-bridge-'.repeat(250)}");`;
      await fs.writeFile(
        path.join(tmpDir, 'assets', 'bundle-prod.js'),
        largeAssetPayload,
      );

      process.env.NODE_ENV = 'production';
      delete process.env.ALLOWED_ORIGIN;

      const { info } = await bootServer({ clientDistDir: tmpDir });

      // Cross-origin WS upgrade rejected with 403
      expect(
        await expectWsStatus(info.wsUrl, { Origin: 'https://evil.example' }),
      ).toBe(403);

      // Mismatched port WS upgrade rejected with 403
      expect(
        await expectWsStatus(info.wsUrl, { Origin: 'http://127.0.0.1:9999' }),
      ).toBe(403);

      // Malformed / opaque Origin header rejected with 403
      expect(await expectWsStatus(info.wsUrl, { Origin: 'null' })).toBe(403);

      // Matching same-origin WS upgrade succeeds
      const sameOriginClient = await connectClient(info.wsUrl, {
        Origin: `http://127.0.0.1:${info.port}`,
      });
      sameOriginClient.send({ type: 'SUBSCRIBE_LOBBY' });
      const lobby1 = await sameOriginClient.waitForType('LOBBY_ROOMS');
      expect(lobby1.rooms).toEqual([]);

      // Non-browser WS upgrade without Origin header succeeds when ALLOWED_ORIGIN is unset
      const noOriginClient = await connectClient(info.wsUrl);
      noOriginClient.send({ type: 'SUBSCRIBE_LOBBY' });
      const lobby2 = await noOriginClient.waitForType('LOBBY_ROOMS');
      expect(lobby2.rooms).toEqual([]);

      // Cross-origin HTTP CORS omits Access-Control-Allow-Origin in production
      const crossCors = await fetch(`${info.url}/api/health`, {
        headers: { Origin: 'https://evil.example' },
      });
      expect(crossCors.status).toBe(200);
      expect(crossCors.headers.get('access-control-allow-origin')).toBeNull();

      // @fastify/compress serves gzip and brotli for large static assets
      const gzipRes = await rawGet(`${info.url}/assets/bundle-prod.js`, {
        'Accept-Encoding': 'gzip',
      });
      expect(gzipRes.statusCode).toBe(200);
      expect(gzipRes.headers['content-encoding']).toBe('gzip');
      expect(zlib.gunzipSync(gzipRes.body).toString('utf8')).toBe(
        largeAssetPayload,
      );

      const brRes = await rawGet(`${info.url}/assets/bundle-prod.js`, {
        'Accept-Encoding': 'br',
      });
      expect(brRes.statusCode).toBe(200);
      expect(brRes.headers['content-encoding']).toBe('br');
      expect(zlib.brotliDecompressSync(brRes.body).toString('utf8')).toBe(
        largeAssetPayload,
      );

      // Explicit bypass (ALLOWED_ORIGIN=*) permits cross-origin WS upgrade
      process.env.ALLOWED_ORIGIN = '*';
      const { info: bypassedInfo } = await bootServer();
      const bypassedClient = await connectClient(bypassedInfo.wsUrl, {
        Origin: 'https://any-origin.example',
      });
      bypassedClient.send({ type: 'SUBSCRIBE_LOBBY' });
      const lobby3 = await bypassedClient.waitForType('LOBBY_ROOMS');
      expect(lobby3.rooms).toEqual([]);
    } finally {
      await fs.rm(tmpDir, { recursive: true, force: true });
      if (prevNodeEnv === undefined) {
        delete process.env.NODE_ENV;
      } else {
        process.env.NODE_ENV = prevNodeEnv;
      }
      if (prevAllowedOrigin === undefined) {
        delete process.env.ALLOWED_ORIGIN;
      } else {
        process.env.ALLOWED_ORIGIN = prevAllowedOrigin;
      }
    }
  });

  // ==========================================================================
  // 29. Adaptive Bot Delays (Fast Forced/Trivial Moves vs Normal Decisions)
  // ==========================================================================
  it('uses adaptive short delays for trivial forced bot moves while keeping botMoveDelayMs on real decisions', async () => {
    const { info } = await bootServer({
      botStrategy: passOnlyBot,
      botMoveDelayMs: 360,
      trickCompleteDelayMs: 400,
    });

    const host = await connectClient(info.wsUrl);
    host.send({
      type: 'CREATE_ROOM',
      nickname: 'PaceHost',
      mode: 'bidding',
      level: 3,
      visibility: 'private',
    });
    await host.waitForType('SESSION_READY');
    await host.waitForType('ROOM_STATE');

    host.send({ type: 'START_GAME' });
    await host.waitForType(
      'GAME_VIEW',
      (m) => m.view.phase === 'bidding' && m.view.currentTurn === 'S',
    );

    // Bid 7 -> W, N, E each have ONLY ['P'] legal (3 trivial forced passes at ~100ms each)
    const trivialStart = Date.now();
    host.send({ type: 'MAKE_BID', bid: '7' });
    await host.waitForType(
      'GAME_VIEW',
      (m) => m.view.phase === 'choose_strain' && m.view.currentTurn === 'S',
      3000,
    );
    const trivialElapsedMs = Date.now() - trivialStart;
    // 3x normal 360ms would take >= 1080ms; adaptive ~100ms finishes well under 750ms
    expect(trivialElapsedMs).toBeLessThan(750);

    // Start next hand and place a non-trivial bid (1) -> W has 7 legal bids (real decision: 360ms)
    host.send({ type: 'NEXT_HAND' });
    // Dealer rotates to W on Deal #2 (real decision: 8 legal bids)
    const realDecisionStart = Date.now();
    await host.waitForType(
      'GAME_VIEW',
      (m) =>
        m.view.dealNumber === 2 &&
        m.view.phase === 'bidding' &&
        m.view.auction.length === 1,
      3000,
    );
    const realDecisionElapsedMs = Date.now() - realDecisionStart;
    // Must respect full botMoveDelayMs (360ms), not the 100ms trivial shortcut
    expect(realDecisionElapsedMs).toBeGreaterThanOrEqual(280);
  });

  // ==========================================================================
  // 30. Bot Declarer Auto-Claim With System Chat & Clean Session Scoring
  // ==========================================================================
  it('auto-claims remaining tricks when a bot declarer has a guaranteed claim and records sessionScore cleanly', async () => {
    const east4SBot: BotStrategy = {
      ...baselineBot,
      name: 'east-4s-server-bot',
      chooseBid: (view) =>
        view.currentTurn === 'E' && view.highestBid === null ? '4S' : 'P',
    };

    const laydownEastHands = (): Record<Seat, Card[]> => ({
      E: RANKS.map((rank) => ({ suit: 'S', rank })),
      W: RANKS.map((rank) => ({ suit: 'H', rank })),
      N: RANKS.map((rank) => ({ suit: 'D', rank })),
      S: RANKS.map((rank) => ({ suit: 'C', rank })),
    });

    const { info } = await bootServer({
      botStrategy: east4SBot,
      botMoveDelayMs: 5,
      trickCompleteDelayMs: 10,
      createGameFn: (opts) =>
        createGame({
          ...opts,
          hands: laydownEastHands(),
        }),
    });

    const host = await connectClient(info.wsUrl);
    host.send({
      type: 'CREATE_ROOM',
      nickname: 'SouthDefender',
      mode: 'bidding',
      level: 5,
      visibility: 'private',
    });
    await host.waitForType('SESSION_READY');
    await host.waitForType('ROOM_STATE');

    // Start game (Host at S, bots at W/N/E; dealer S)
    host.send({ type: 'START_GAME' });
    await host.waitForType(
      'GAME_VIEW',
      (m) => m.view.phase === 'bidding' && m.view.currentTurn === 'S',
    );

    // S passes -> W passes -> N passes -> E bids 4S -> S passes -> W passes -> N passes -> 4S by East!
    host.send({ type: 'MAKE_BID', bid: 'P' });
    await host.waitForType(
      'GAME_VIEW',
      (m) =>
        m.view.phase === 'bidding' &&
        m.view.currentTurn === 'S' &&
        m.view.highestBid?.seat === 'E',
    );
    host.send({ type: 'MAKE_BID', bid: 'P' });

    // South is on opening lead against East Bot's 4S contract
    const openingLeadView = await host.waitForType(
      'GAME_VIEW',
      (m) =>
        m.view.phase === 'playing' &&
        m.view.currentTurn === 'S' &&
        m.view.contract?.declarer === 'E',
    );
    expect(openingLeadView.view.contract?.strain).toBe('S');

    // S leads Club -> W discards Heart -> N discards Diamond -> E ruffs Spade & wins Trick 1
    // Between Trick 1 and Trick 2, East Bot has 12 trumps -> auto-claims remaining 12 tricks!
    host.send({ type: 'PLAY_CARD', card: openingLeadView.view.legalCards[0]! });

    const scoredView = await host.waitForType(
      'GAME_VIEW',
      (m) => m.view.phase === 'scored',
      3000,
    );
    expect(scoredView.view.completedTricksCount).toBe(13);
    expect(scoredView.view.ewTricks).toBe(13);
    expect(scoredView.view.nsTricks).toBe(0);
    expect(scoredView.view.score?.made).toBe(true);
    expect(scoredView.view.score?.declarerSide).toBe('EW');

    const claimChat = await host.waitForType(
      'CHAT_MESSAGE',
      (m) =>
        m.message.kind === 'system' &&
        m.message.text === 'East Bot claimed the remaining 12 tricks!',
    );
    expect(claimChat.message.kind).toBe('system');

    const scoredChat = await host.waitForType(
      'CHAT_MESSAGE',
      (m) =>
        m.message.kind === 'system' &&
        m.message.text.startsWith('Hand scored:'),
    );
    expect(scoredChat.message.text).toContain('4♠');

    const ewPoints = scoredView.view.score!.ewDelta;
    expect(ewPoints).toBeGreaterThan(0);
    expect(host.latestRoomState()?.sessionScore).toEqual({
      ns: 0,
      ew: ewPoints,
      handsPlayed: 1,
    });

    // Replaying the hand auto-claims again without double-counting sessionScore
    host.send({ type: 'REPLAY_HAND' });
    await host.waitForType(
      'GAME_VIEW',
      (m) =>
        m.view.phase === 'bidding' &&
        m.view.currentTurn === 'S' &&
        m.view.auction.length === 0,
    );
    host.send({ type: 'MAKE_BID', bid: 'P' });
    await host.waitForType(
      'GAME_VIEW',
      (m) =>
        m.view.phase === 'bidding' &&
        m.view.currentTurn === 'S' &&
        m.view.highestBid?.seat === 'E',
    );
    host.send({ type: 'MAKE_BID', bid: 'P' });
    const replayLeadView = await host.waitForType(
      'GAME_VIEW',
      (m) =>
        m.view.phase === 'playing' &&
        m.view.currentTurn === 'S' &&
        m.view.completedTricksCount === 0,
    );
    host.send({ type: 'PLAY_CARD', card: replayLeadView.view.legalCards[0]! });

    await host.waitForType('GAME_VIEW', (m) => m.view.phase === 'scored', 3000);
    expect(host.latestRoomState()?.sessionScore).toEqual({
      ns: 0,
      ew: ewPoints,
      handsPlayed: 1,
    });
  });

  // ==========================================================================
  // 31. Passed-Out Redeal After REPLAY_HAND Resets isReplayHand for sessionScore
  // ==========================================================================
  it('resets isReplayHand on passed-out redeals after REPLAY_HAND (both bot and human 4th pass) so new deals count in sessionScore', async () => {
    const { info } = await bootServer({
      botStrategy: passOnlyBot,
      botMoveDelayMs: 1,
      trickCompleteDelayMs: 1,
      rateLimit: { wsMessageMax: 200 },
    });

    const host = await connectClient(info.wsUrl);
    host.send({
      type: 'CREATE_ROOM',
      nickname: 'RedealHost',
      mode: 'bidding',
      level: 2,
      visibility: 'private',
    });
    await host.waitForType('SESSION_READY');
    await host.waitForType('ROOM_STATE');

    const playHandToScored = async (expectedDeal: number): Promise<SanitizedGameView> => {
      // Wait for bidding turn at S and bid 1 -> bots pass -> choose_strain -> pick NT
      let latest = host.latestGameView();
      if (!latest || latest.dealNumber !== expectedDeal || latest.phase !== 'bidding' || latest.currentTurn !== 'S') {
        latest = (
          await host.waitForType(
            'GAME_VIEW',
            (m) =>
              m.view.dealNumber === expectedDeal &&
              m.view.phase === 'bidding' &&
              m.view.currentTurn === 'S',
          )
        ).view;
      }
      host.send({ type: 'MAKE_BID', bid: '1' });
      await host.waitForType(
        'GAME_VIEW',
        (m) =>
          m.view.dealNumber === expectedDeal &&
          m.view.phase === 'choose_strain' &&
          m.view.currentTurn === 'S',
      );
      host.send({ type: 'CHOOSE_STRAIN', strain: 'NT' });

      // Play all cards whenever it is South's (or dummy North's) turn until scored
      while (true) {
        const msg = await host.waitForType(
          'GAME_VIEW',
          (m) =>
            m.view.dealNumber === expectedDeal &&
            (m.view.phase === 'scored' ||
              (m.view.phase === 'playing' &&
                m.view.canAct &&
                m.view.legalCards.length > 0)),
          5000,
        );
        if (msg.view.phase === 'scored') {
          return msg.view;
        }
        host.send({ type: 'PLAY_CARD', card: msg.view.legalCards[0]! });
      }
    };

    // Deal #1 (dealer S): score normally -> handsPlayed = 1
    host.send({ type: 'START_GAME' });
    const scored1 = await playHandToScored(1);
    const s1 = scored1.score!;
    expect(host.latestRoomState()?.sessionScore).toEqual({
      ns: s1.nsDelta,
      ew: s1.ewDelta,
      handsPlayed: 1,
    });

    // REPLAY_HAND Deal #1 (dealer S) -> S passes, then W/N/E bots pass -> bot (E) triggers redeal to Deal #2!
    host.send({ type: 'REPLAY_HAND' });
    await host.waitForType(
      'GAME_VIEW',
      (m) =>
        m.view.dealNumber === 1 &&
        m.view.phase === 'bidding' &&
        m.view.currentTurn === 'S' &&
        m.view.auction.length === 0,
    );
    host.send({ type: 'MAKE_BID', bid: 'P' });

    const redealt2 = await host.waitForType(
      'GAME_VIEW',
      (m) =>
        m.view.dealNumber === 2 &&
        m.view.dealer === 'W' &&
        m.view.phase === 'bidding' &&
        m.view.currentTurn === 'S',
    );
    expect(redealt2.view.dealNumber).toBe(2);

    // Score brand-new Deal #2 -> MUST increment handsPlayed to 2 and add Deal #2's score!
    const scored2 = await playHandToScored(2);
    const s2 = scored2.score!;
    expect(host.latestRoomState()?.sessionScore).toEqual({
      ns: s1.nsDelta + s2.nsDelta,
      ew: s1.ewDelta + s2.ewDelta,
      handsPlayed: 2,
    });

    // REPLAY_HAND Deal #2 (dealer W) -> W/N/E bots pass -> human S places 4th pass -> triggers redeal to Deal #3!
    host.send({ type: 'REPLAY_HAND' });
    await host.waitForType(
      'GAME_VIEW',
      (m) =>
        m.view.dealNumber === 2 &&
        m.view.phase === 'bidding' &&
        m.view.currentTurn === 'S' &&
        m.view.auction.length === 3,
    );
    host.send({ type: 'MAKE_BID', bid: 'P' });

    await host.waitForType(
      'GAME_VIEW',
      (m) =>
        m.view.dealNumber === 3 &&
        m.view.dealer === 'N' &&
        m.view.phase === 'bidding' &&
        m.view.currentTurn === 'S',
    );

    // Score brand-new Deal #3 -> MUST increment handsPlayed to 3 and add Deal #3's score!
    const scored3 = await playHandToScored(3);
    const s3 = scored3.score!;
    expect(host.latestRoomState()?.sessionScore).toEqual({
      ns: s1.nsDelta + s2.nsDelta + s3.nsDelta,
      ew: s1.ewDelta + s2.ewDelta + s3.ewDelta,
      handsPlayed: 3,
    });
  });

  // ==========================================================================
  // 32. No Redundant GAME_VIEW or Timer Clobber on Spectator Leave/Kick, No-Op Bot Toggle, or Unauthorized Claim/Strain
  // ==========================================================================
  it('does not broadcast redundant GAME_VIEW or clobber trickCompleteDelayMs/botTimer on spectator leave/kick, no-op SET_SEAT_BOT, or unauthorized CLAIM_TRICKS/CHOOSE_STRAIN', async () => {
    // W holds all Clubs, S all Spades, N all Hearts, E all Diamonds.
    // In 1NT by S (or Quick Play? No: Level 3 1NT by S), W leads Club and wins Trick 1!
    const trick1WestWinsHands = (): Record<Seat, Card[]> => ({
      S: RANKS.map((rank) => ({ suit: 'S', rank })),
      N: RANKS.map((rank) => ({ suit: 'H', rank })),
      E: RANKS.map((rank) => ({ suit: 'D', rank })),
      W: RANKS.map((rank) => ({ suit: 'C', rank })),
    });

    const { info } = await bootServer({
      botStrategy: passOnlyBot,
      botMoveDelayMs: 30,
      trickCompleteDelayMs: 420,
      createGameFn: (opts) =>
        createGame({
          ...opts,
          hands: trick1WestWinsHands(),
        }),
    });

    const host = await connectClient(info.wsUrl);
    const east = await connectClient(info.wsUrl);
    const spec1 = await connectClient(info.wsUrl);
    const spec2 = await connectClient(info.wsUrl);

    host.send({
      type: 'CREATE_ROOM',
      nickname: 'TimerHost',
      mode: 'bidding',
      level: 3,
      visibility: 'private',
    });
    const hostSess = await host.waitForType('SESSION_READY');
    await host.waitForType('ROOM_STATE');

    east.send({ type: 'JOIN_ROOM', roomCode: hostSess.roomCode, nickname: 'EastHuman' });
    await east.waitForType('SESSION_READY');
    await east.waitForType('ROOM_STATE');
    east.send({ type: 'TAKE_SEAT', seat: 'E' });
    await east.waitForType('ROOM_STATE', (m) => m.room.yourSeat === 'E');

    spec1.send({ type: 'JOIN_ROOM', roomCode: hostSess.roomCode, nickname: 'SpecOne' });
    await spec1.waitForType('SESSION_READY');
    await spec1.waitForType('ROOM_STATE');

    spec2.send({ type: 'JOIN_ROOM', roomCode: hostSess.roomCode, nickname: 'SpecTwo' });
    const spec2Sess = await spec2.waitForType('SESSION_READY');
    await spec2.waitForType('ROOM_STATE');

    host.send({ type: 'START_GAME' });
    await host.waitForType(
      'GAME_VIEW',
      (m) => m.view.phase === 'bidding' && m.view.currentTurn === 'S',
    );
    host.send({ type: 'MAKE_BID', bid: '1' });
    await east.waitForType(
      'GAME_VIEW',
      (m) => m.view.phase === 'bidding' && m.view.currentTurn === 'E',
    );
    east.send({ type: 'MAKE_BID', bid: 'P' });

    await host.waitForType(
      'GAME_VIEW',
      (m) => m.view.phase === 'choose_strain' && m.view.currentTurn === 'S',
    );

    // Unauthorized CHOOSE_STRAIN from East (non-winner) must return INVALID_STRAIN and not emit GAME_VIEW
    const viewsBeforeBadStrain = host.countType('GAME_VIEW');
    east.send({ type: 'CHOOSE_STRAIN', strain: 'H' });
    expect((await east.waitForType('ERROR')).code).toBe('INVALID_STRAIN');
    expect(host.countType('GAME_VIEW')).toBe(viewsBeforeBadStrain);

    host.send({ type: 'CHOOSE_STRAIN', strain: 'NT' });

    // Helper to finish a trick won by West Bot (leaving West Bot on lead with 420ms trickCompleteDelayMs)
    const completeWestWonTrick = async (expectedCompleted: number) => {
      const dummyTurn = await host.waitForType(
        'GAME_VIEW',
        (m) =>
          m.view.completedTricksCount === expectedCompleted - 1 &&
          m.view.currentTurn === 'N' &&
          m.view.currentTrick.length === 1,
      );
      host.send({ type: 'PLAY_CARD', card: dummyTurn.view.legalCards[0]! });

      const eastTurn = await east.waitForType(
        'GAME_VIEW',
        (m) =>
          m.view.completedTricksCount === expectedCompleted - 1 &&
          m.view.currentTurn === 'E' &&
          m.view.currentTrick.length === 2,
      );
      east.send({ type: 'PLAY_CARD', card: eastTurn.view.legalCards[0]! });

      const southTurn = await host.waitForType(
        'GAME_VIEW',
        (m) =>
          m.view.completedTricksCount === expectedCompleted - 1 &&
          m.view.currentTurn === 'S' &&
          m.view.currentTrick.length === 3,
      );
      host.send({ type: 'PLAY_CARD', card: southTurn.view.legalCards[0]! });

      await host.waitForType(
        'GAME_VIEW',
        (m) =>
          m.view.completedTricksCount === expectedCompleted &&
          m.view.currentTrick.length === 0 &&
          m.view.currentTurn === 'W',
      );
    };

    // Trick 1 completes -> West Bot scheduled in 420ms
    await completeWestWonTrick(1);
    const viewsAfterT1 = host.countType('GAME_VIEW');

    // During the 420ms pause:
    // 1. Unseated spectator leaves
    // 2. Host kicks another unseated spectator
    // 3. Host sends no-op SET_SEAT_BOT(W, true)
    // 4. Non-declarer East sends unauthorized CLAIM_TRICKS
    await delay(25);
    spec1.send({ type: 'LEAVE_ROOM' });
    host.send({ type: 'KICK_PLAYER', playerId: spec2Sess.playerId });
    host.send({ type: 'SET_SEAT_BOT', seat: 'W', enabled: true });
    east.send({ type: 'CLAIM_TRICKS' });

    expect((await east.waitForType('ERROR')).code).toBe('INVALID_CLAIM');
    await spec2.waitForType('KICKED');

    // Wait well past botMoveDelayMs (30ms), still well before trickCompleteDelayMs (420ms)
    await delay(180);
    // ZERO redundant GAME_VIEWs and West Bot MUST NOT have led Trick 2 yet!
    expect(host.countType('GAME_VIEW')).toBe(viewsAfterT1);
    expect(host.latestGameView()?.currentTrick).toHaveLength(0);

    // After the full 420ms pause elapses, West Bot leads Trick 2 normally
    const trick2Lead = await host.waitForType(
      'GAME_VIEW',
      (m) => m.view.completedTricksCount === 1 && m.view.currentTrick.length === 1,
      2000,
    );
    expect(trick2Lead.view.currentTrick[0]?.seat).toBe('W');

    // Also verify bot choose_strain timer is NOT clobbered/reset by unauthorized CHOOSE_STRAIN
    const northWinsBot: BotStrategy = {
      ...baselineBot,
      name: 'north-wins-level3-bot',
      chooseBid: (view) =>
        view.currentTurn === 'N' && view.highestBid === null ? '1' : 'P',
      chooseStrain: () => 'S',
    };
    const { info: info2 } = await bootServer({
      botStrategy: northWinsBot,
      botMoveDelayMs: 320,
      trickCompleteDelayMs: 30,
    });
    const host2 = await connectClient(info2.wsUrl);
    host2.send({
      type: 'CREATE_ROOM',
      nickname: 'StrainGuardHost',
      mode: 'bidding',
      level: 3,
      visibility: 'private',
    });
    await host2.waitForType('SESSION_READY');
    await host2.waitForType('ROOM_STATE');
    host2.send({ type: 'START_GAME' });
    await host2.waitForType(
      'GAME_VIEW',
      (m) => m.view.phase === 'bidding' && m.view.currentTurn === 'S',
    );
    host2.send({ type: 'MAKE_BID', bid: 'P' });
    // W passes -> N bids 1 -> E passes -> S passes -> W passes -> choose_strain for N (bot, 320ms delay)
    await host2.waitForType(
      'GAME_VIEW',
      (m) =>
        m.view.phase === 'bidding' &&
        m.view.currentTurn === 'S' &&
        m.view.highestBid?.seat === 'N',
    );
    host2.send({ type: 'MAKE_BID', bid: 'P' });
    await host2.waitForType(
      'GAME_VIEW',
      (m) => m.view.phase === 'choose_strain' && m.view.currentTurn === 'N',
    );
    const botStrainEnteredAt = Date.now();

    // Spam unauthorized CHOOSE_STRAIN from S at 150ms & 250ms — must NOT keep pushing back N's 320ms timer!
    await delay(150);
    host2.send({ type: 'CHOOSE_STRAIN', strain: 'NT' });
    expect((await host2.waitForType('ERROR')).code).toBe('INVALID_STRAIN');
    await delay(100);
    host2.send({ type: 'CHOOSE_STRAIN', strain: 'H' });
    expect((await host2.waitForType('ERROR')).code).toBe('INVALID_STRAIN');

    // Bot N should still complete choose_strain around ~320ms from entry (not reset +320ms after 250ms = 570ms)
    await host2.waitForType(
      'GAME_VIEW',
      (m) => m.view.phase === 'playing',
      2000,
    );
    const totalStrainMs = Date.now() - botStrainEnteredAt;
    expect(totalStrainMs).toBeLessThan(480);

    // Also verify spectator LEAVE_ROOM on a scored hand does NOT send a duplicate GAME_VIEW(phase='scored')
    const { info: info3 } = await bootServer({
      botMoveDelayMs: 5,
      trickCompleteDelayMs: 5,
      createGameFn: (opts) =>
        createGame({
          ...opts,
          hands: trick1WestWinsHands(),
        }),
    });
    const host3 = await connectClient(info3.wsUrl);
    const spec3 = await connectClient(info3.wsUrl);
    host3.send({
      type: 'CREATE_ROOM',
      nickname: 'ScoredHost',
      mode: 'quick',
      visibility: 'private',
    });
    const host3Sess = await host3.waitForType('SESSION_READY');
    await host3.waitForType('ROOM_STATE');
    spec3.send({ type: 'JOIN_ROOM', roomCode: host3Sess.roomCode, nickname: 'ScoredSpec' });
    await spec3.waitForType('SESSION_READY');
    await spec3.waitForType('ROOM_STATE');

    host3.send({ type: 'START_GAME' });
    const t1Dummy = await host3.waitForType(
      'GAME_VIEW',
      (m) => m.view.phase === 'playing' && m.view.currentTurn === 'N' && m.view.currentTrick.length === 1,
    );
    host3.send({ type: 'PLAY_CARD', card: t1Dummy.view.legalCards[0]! });
    const t1South = await host3.waitForType(
      'GAME_VIEW',
      (m) => m.view.phase === 'playing' && m.view.currentTurn === 'S' && m.view.currentTrick.length === 3,
    );
    host3.send({ type: 'PLAY_CARD', card: t1South.view.legalCards[0]! });
    await host3.waitForType(
      'GAME_VIEW',
      (m) => m.view.completedTricksCount === 1 && m.view.canClaimRemaining === true,
    );
    host3.send({ type: 'CLAIM_TRICKS' });
    await host3.waitForType('GAME_VIEW', (m) => m.view.phase === 'scored');

    const viewsAfterScored = host3.countType('GAME_VIEW');
    spec3.send({ type: 'LEAVE_ROOM' });
    await host3.waitForType(
      'ROOM_STATE',
      (m) => m.room.members.length === 1,
    );
    await delay(40);
    expect(host3.countType('GAME_VIEW')).toBe(viewsAfterScored);
  });

  // ==========================================================================
  // 33. Rate-Limited or Cap-Limited CREATE_ROOM Preserves Caller's Existing Room
  // ==========================================================================
  it('checks canCreateRoom before leaving the caller existing room on rate-limited or cap-limited CREATE_ROOM', async () => {
    const { server, info } = await bootServer({
      rateLimit: {
        roomCreationMax: 1,
        roomCreationWindowMs: 60_000,
        maxActiveRooms: 10,
      },
    });

    const host = await connectClient(info.wsUrl);
    host.send({
      type: 'CREATE_ROOM',
      nickname: 'SoloHost',
      mode: 'quick',
      visibility: 'public',
    });
    const session = await host.waitForType('SESSION_READY');
    await host.waitForType('ROOM_STATE');
    expect(server.roomManager.activeRoomCount).toBe(1);

    // Second CREATE_ROOM from the same host hits roomCreationMax=1
    host.send({
      type: 'CREATE_ROOM',
      nickname: 'SoloHost',
      mode: 'quick',
      visibility: 'public',
    });
    const err = await host.waitForType('ERROR');
    expect(err.code).toBe('RATE_LIMITED');

    // Existing room MUST still be alive and host MUST still be a seated member!
    expect(server.roomManager.activeRoomCount).toBe(1);
    host.send({ type: 'LOCK_SEATS', locked: true });
    const updatedRoom = await host.waitForType(
      'ROOM_STATE',
      (m) => m.room.code === session.roomCode && m.room.seatsLocked === true,
    );
    expect(updatedRoom.room.hostId).toBe(session.playerId);

    // Also verify maxActiveRooms cap does not destroy existing room
    const { server: capServer, info: capInfo } = await bootServer({
      rateLimit: {
        roomCreationMax: 10,
        roomCreationWindowMs: 60_000,
        maxActiveRooms: 1,
      },
    });
    const capHost = await connectClient(capInfo.wsUrl);
    capHost.send({
      type: 'CREATE_ROOM',
      nickname: 'CapHost',
      mode: 'quick',
      visibility: 'private',
    });
    const capSess = await capHost.waitForType('SESSION_READY');
    await capHost.waitForType('ROOM_STATE');
    expect(capServer.roomManager.activeRoomCount).toBe(1);

    capHost.send({
      type: 'CREATE_ROOM',
      nickname: 'CapHost',
      mode: 'quick',
      visibility: 'private',
    });
    const capErr = await capHost.waitForType('ERROR');
    expect(capErr.code).toBe('MAX_ROOMS_REACHED');
    expect(capServer.roomManager.activeRoomCount).toBe(1);
    capHost.send({ type: 'LOCK_SEATS', locked: true });
    const stillInRoom = await capHost.waitForType(
      'ROOM_STATE',
      (m) => m.room.code === capSess.roomCode && m.room.seatsLocked === true,
    );
    expect(stillInRoom.room.hostId).toBe(capSess.playerId);
  });

  // ==========================================================================
  // 34. Mid-Game TAKE_SEAT at Trick 0 (Before Opening Lead) Transfers Bot Declarer to Human Partner
  // ==========================================================================
  it('transfers bot declarer to human partner on mid-game TAKE_SEAT before the opening lead (and skips transfer after opening lead)', async () => {
    const laydownHands = (): Record<Seat, Card[]> => ({
      S: RANKS.map((rank) => ({ suit: 'S', rank })),
      N: RANKS.map((rank) => ({ suit: 'H', rank })),
      E: RANKS.map((rank) => ({ suit: 'D', rank })),
      W: RANKS.map((rank) => ({ suit: 'C', rank })),
    });

    const { info } = await bootServer({
      botMoveDelayMs: 350,
      trickCompleteDelayMs: 350,
      createGameFn: (opts) =>
        createGame({
          ...opts,
          hands: laydownHands(),
        }),
    });

    const host = await connectClient(info.wsUrl);
    const latePartner = await connectClient(info.wsUrl);

    host.send({
      type: 'CREATE_ROOM',
      nickname: 'EastHost',
      mode: 'quick',
      visibility: 'private',
    });
    const hostSess = await host.waitForType('SESSION_READY');
    await host.waitForType('ROOM_STATE');

    // Host sits at E so S and N both become bots; Quick Play assigns Bot S as declarer, W on opening lead (350ms delay)
    host.send({ type: 'TAKE_SEAT', seat: 'E' });
    await host.waitForType('ROOM_STATE', (m) => m.room.yourSeat === 'E');

    latePartner.send({
      type: 'JOIN_ROOM',
      roomCode: hostSess.roomCode,
      nickname: 'HumanNorth',
    });
    await latePartner.waitForType('SESSION_READY');
    await latePartner.waitForType('ROOM_STATE');

    host.send({ type: 'START_GAME' });
    const preLeadView = await latePartner.waitForType(
      'GAME_VIEW',
      (m) =>
        m.view.phase === 'playing' &&
        m.view.completedTricksCount === 0 &&
        m.view.currentTrick.length === 0,
    );
    expect(preLeadView.view.contract?.declarer).toBe('S');
    expect(preLeadView.view.currentTurn).toBe('W');

    // Spectator takes seat N BEFORE West bot makes the opening lead!
    latePartner.send({ type: 'TAKE_SEAT', seat: 'N' });

    const transferredView = await latePartner.waitForType(
      'GAME_VIEW',
      (m) => m.view.viewerSeat === 'N' && m.view.contract?.declarer === 'N',
    );
    expect(transferredView.view.contract?.declarer).toBe('N');
    expect(transferredView.view.dummySeat).toBe('S');
    // Opening lead shifts clockwise from left of S (W) to left of N (E = EastHost)!
    expect(transferredView.view.currentTurn).toBe('E');

    const handoffChat = await host.waitForType(
      'CHAT_MESSAGE',
      (m) =>
        m.message.kind === 'system' &&
        m.message.text ===
          'HumanNorth (North) took over as declarer from partner Bot (South).',
    );
    expect(handoffChat.message.kind).toBe('system');

    // Now test that AFTER the opening lead has been played, taking partner seat does NOT transfer declarer
    const { info: info2 } = await bootServer({
      botMoveDelayMs: 10,
      trickCompleteDelayMs: 10,
      createGameFn: (opts) =>
        createGame({
          ...opts,
          hands: laydownHands(),
        }),
    });
    const host2 = await connectClient(info2.wsUrl);
    const lateAfterLead = await connectClient(info2.wsUrl);

    host2.send({
      type: 'CREATE_ROOM',
      nickname: 'EastHost2',
      mode: 'quick',
      visibility: 'private',
    });
    const host2Sess = await host2.waitForType('SESSION_READY');
    await host2.waitForType('ROOM_STATE');
    host2.send({ type: 'TAKE_SEAT', seat: 'E' });
    await host2.waitForType('ROOM_STATE', (m) => m.room.yourSeat === 'E');

    lateAfterLead.send({
      type: 'JOIN_ROOM',
      roomCode: host2Sess.roomCode,
      nickname: 'LateDummy',
    });
    await lateAfterLead.waitForType('SESSION_READY');
    await lateAfterLead.waitForType('ROOM_STATE');

    host2.send({ type: 'START_GAME' });
    // Wait until W leads and N plays, pausing at human East's turn (currentTrick.length === 2)
    await host2.waitForType(
      'GAME_VIEW',
      (m) =>
        m.view.phase === 'playing' &&
        m.view.currentTurn === 'E' &&
        m.view.currentTrick.length === 2,
    );

    lateAfterLead.send({ type: 'TAKE_SEAT', seat: 'N' });
    const afterLeadView = await lateAfterLead.waitForType(
      'GAME_VIEW',
      (m) => m.view.viewerSeat === 'N',
    );
    expect(afterLeadView.view.contract?.declarer).toBe('S');
    expect(afterLeadView.view.dummySeat).toBe('N');
  });

  // ==========================================================================
  // 35. Multiplayer Level 1 (Play-Only, Live-Decrementing Suit Counts & Transfer)
  // ==========================================================================
  it('runs multiplayer Level 1 directly in playing phase with live-decrementing remainingSuits, bot declarer transfer, and clean sanitization', async () => {
    const { info } = await bootServer({
      botMoveDelayMs: 5,
      trickCompleteDelayMs: 5,
    });

    // Quick Play defaults to Level 4
    const quickHost = await connectClient(info.wsUrl);
    quickHost.send({
      type: 'CREATE_ROOM',
      nickname: 'QuickHost',
      mode: 'quick',
      visibility: 'private',
    });
    await quickHost.waitForType('SESSION_READY');
    const quickRoom = await quickHost.waitForType('ROOM_STATE');
    expect(quickRoom.room.level).toBe(4);

    // Bidding mode defaults to Level 1 (Trick Play & Live Counts)
    const host = await connectClient(info.wsUrl);
    const spectator = await connectClient(info.wsUrl);
    host.send({
      type: 'CREATE_ROOM',
      nickname: 'Level1North',
      mode: 'bidding',
      visibility: 'private',
    });
    const hostSess = await host.waitForType('SESSION_READY');
    const createdRoom = await host.waitForType('ROOM_STATE');
    expect(createdRoom.room.mode).toBe('bidding');
    expect(createdRoom.room.level).toBe(1);

    // Move host to N so S becomes a Bot -> tests bot declarer transfer on Level 1 start!
    host.send({ type: 'TAKE_SEAT', seat: 'N' });
    await host.waitForType('ROOM_STATE', (m) => m.room.yourSeat === 'N');

    spectator.send({
      type: 'JOIN_ROOM',
      roomCode: hostSess.roomCode,
      nickname: 'Level1Spec',
    });
    await spectator.waitForType('SESSION_READY');
    await spectator.waitForType('ROOM_STATE');

    host.send({ type: 'START_GAME' });

    const startView = await host.waitForType(
      'GAME_VIEW',
      (m) =>
        m.view.dealNumber === 1 &&
        m.view.phase === 'playing' &&
        m.view.currentTrick.length === 0,
    );
    expect(startView.view.mode).toBe('bidding');
    expect(startView.view.level).toBe(1);
    expect(startView.view.legalBids).toEqual([]);
    expect(startView.view.contract?.declarer).toBe('N');
    expect(startView.view.dummySeat).toBe('S');
    expect(startView.view.currentTurn).toBe('E');
    expect(startView.view.allHands).toBeNull();
    expect(startView.view.seed).toBeNull();
    expect(startView.view.factSheets).not.toBeNull();
    for (const s of ['N', 'E', 'S', 'W'] as const) {
      expect(startView.view.factSheets![s].visible).toBe(true);
      expect(startView.view.factSheets![s].hcp).toBeNull();
      expect(startView.view.factSheets![s].suits).not.toBeNull();
      expect(startView.view.factSheets![s].remainingSuits).toEqual(
        startView.view.factSheets![s].suits,
      );
    }

    // Declarer handoff chat emitted for Level 1 Bot S -> Human N
    await host.waitForType(
      'CHAT_MESSAGE',
      (m) =>
        m.message.kind === 'system' &&
        m.message.text ===
          'Level1North (North) took over as declarer from partner Bot (South).',
    );

    // Opening lead bot (E) automatically leads -> E's remainingSuits decrements by 1 in led suit!
    const afterLeadView = await host.waitForType(
      'GAME_VIEW',
      (m) =>
        m.view.dealNumber === 1 &&
        m.view.phase === 'playing' &&
        m.view.currentTrick.length === 1 &&
        m.view.currentTurn === 'S',
    );

    // Attempting to bid at Level 1 returns INVALID_PHASE
    host.send({ type: 'MAKE_BID', bid: '1' });
    expect((await host.waitForType('ERROR')).code).toBe('INVALID_PHASE');
    const ledPlay = afterLeadView.view.currentTrick[0]!;
    expect(ledPlay.seat).toBe('E');
    expect(afterLeadView.view.activeControlSeat).toBe('N');
    expect(afterLeadView.view.canAct).toBe(true);
    expect(afterLeadView.view.factSheets!.E.suits).toEqual(
      startView.view.factSheets!.E.suits,
    );
    expect(afterLeadView.view.factSheets!.E.remainingSuits![ledPlay.card.suit]).toBe(
      startView.view.factSheets!.E.suits![ledPlay.card.suit] - 1,
    );

    // Spectator also receives sanitized live-decremented remainingSuits with no hidden hand leaks
    const specAfterLead = await spectator.waitForType(
      'GAME_VIEW',
      (m) => m.view.dealNumber === 1 && m.view.currentTrick.length === 1,
    );
    expect(specAfterLead.view.allHands).toBeNull();
    expect(specAfterLead.view.seed).toBeNull();
    expect(specAfterLead.view.yourHand).toEqual([]);
    expect(specAfterLead.view.factSheets!.E.remainingSuits![ledPlay.card.suit]).toBe(
      startView.view.factSheets!.E.suits![ledPlay.card.suit] - 1,
    );

    // Human North plays dummy South's card -> S's remainingSuits decrements too
    const dummyCard = afterLeadView.view.legalCards[0]!;
    host.send({ type: 'PLAY_CARD', card: dummyCard });
    const afterDummyPlay = await host.waitForType(
      'GAME_VIEW',
      (m) =>
        m.view.dealNumber === 1 &&
        m.view.currentTrick.length >= 2,
    );
    expect(afterDummyPlay.view.factSheets!.S.remainingSuits![dummyCard.suit]).toBe(
      startView.view.factSheets!.S.suits![dummyCard.suit] - 1,
    );

    // REPLAY_HAND preserves the Level 1 contract and resets remainingSuits to starting suits
    host.send({ type: 'REPLAY_HAND' });
    const replayedView = await host.waitForType(
      'GAME_VIEW',
      (m) =>
        m.view.dealNumber === 1 &&
        m.view.phase === 'playing' &&
        m.view.currentTrick.length === 0 &&
        m.view.completedTricksCount === 0,
    );
    expect(replayedView.view.contract).toEqual(startView.view.contract);
    expect(replayedView.view.factSheets!.E.remainingSuits).toEqual(
      startView.view.factSheets!.E.suits,
    );
    expect(replayedView.view.factSheets!.S.remainingSuits).toEqual(
      startView.view.factSheets!.S.suits,
    );
  });
});
