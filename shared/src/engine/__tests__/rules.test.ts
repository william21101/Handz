import { describe, expect, it } from 'vitest';
import {
  applyClaimRemainingTricks,
  applyPlayCard,
  canClaimRemainingTricks,
  controllerOf,
  createGame,
  determineTrickWinner,
  dummyOf,
  getLegalCards,
  nextSeat,
  partnerOf,
  partnershipOf,
  replayGame,
  sanitizeViewForSeat,
} from '../rules.js';
import { applyBid, applyChooseStrain } from '../auction.js';
import { calculateHcp } from '../deck.js';
import { LEVEL_CONFIGS, getLevelConfig } from '../levels.js';
import {
  ClientMessageSchema,
  RoomSnapshotSchema,
  SanitizedGameViewSchema,
  SessionScoreSchema,
} from '../../protocol.js';
import {
  HANDZ_LEVELS,
  SEATS,
  type Card,
  type CompletedTrick,
  type Contract,
  type GameState,
  type Suit,
  type TrickPlay,
} from '../../types.js';

describe('rules', () => {
  it('seat helpers work accurately', () => {
    expect(nextSeat('N')).toBe('E');
    expect(nextSeat('E')).toBe('S');
    expect(nextSeat('S')).toBe('W');
    expect(nextSeat('W')).toBe('N');

    expect(partnerOf('N')).toBe('S');
    expect(partnerOf('S')).toBe('N');
    expect(partnerOf('E')).toBe('W');
    expect(partnerOf('W')).toBe('E');

    expect(dummyOf('S')).toBe('N');
    expect(partnershipOf('N')).toBe('NS');
    expect(partnershipOf('E')).toBe('EW');

    const contract = { level: 4 as const, strain: 'S' as const, declarer: 'S' as const };
    expect(controllerOf('S', contract)).toBe('S');
    expect(controllerOf('N', contract)).toBe('S');
    expect(controllerOf('W', contract)).toBe('W');
    expect(controllerOf('E', contract)).toBe('E');
    expect(controllerOf('N', null)).toBe('N');
  });

  it('createGame initializes quick and bidding modes correctly across levels', () => {
    const quick = createGame({ mode: 'quick', seed: 42 });
    expect(quick.level).toBe(4);
    expect(quick.phase).toBe('playing');
    expect(quick.contract).not.toBeNull();
    expect(quick.contract!.declarer).toBe('S');
    expect(quick.currentTurn).toBe('W');
    expect(quick.dummyRevealed).toBe(false);
    expect(calculateHcp(quick.hands.N) + calculateHcp(quick.hands.S)).toBeGreaterThanOrEqual(17);

    const level1Default = createGame({ mode: 'bidding', seed: 42 });
    expect(level1Default.mode).toBe('bidding');
    expect(level1Default.level).toBe(1);
    expect(level1Default.phase).toBe('playing');
    expect(level1Default.contract).not.toBeNull();
    expect(level1Default.contract!.declarer).toBe('S');
    expect(level1Default.currentTurn).toBe('W');
    expect(level1Default.dummyRevealed).toBe(false);
    expect(
      calculateHcp(level1Default.hands.N) + calculateHcp(level1Default.hands.S),
    ).toBeGreaterThanOrEqual(17);

    const bidding = createGame({ mode: 'bidding', level: 7, dealer: 'E', dealNumber: 4, seed: 42 });
    expect(bidding.phase).toBe('bidding');
    expect(bidding.level).toBe(7);
    expect(bidding.vulnerability).toBe('both'); // Board 4 = Both
    expect(bidding.contract).toBeNull();
    expect(bidding.currentTurn).toBe('E');
    expect(bidding.dealer).toBe('E');
  });

  it('getLegalCards enforces follow-suit and allows any card when void', () => {
    const hand: Card[] = [
      { suit: 'S', rank: 14 },
      { suit: 'H', rank: 9 },
      { suit: 'H', rank: 4 },
      { suit: 'C', rank: 2 },
    ];

    expect(getLegalCards(hand, [])).toHaveLength(4);

    const heartLead: TrickPlay[] = [{ seat: 'W', card: { suit: 'H', rank: 10 } }];
    expect(getLegalCards(hand, heartLead)).toEqual([
      { suit: 'H', rank: 9 },
      { suit: 'H', rank: 4 },
    ]);

    const diamondLead: TrickPlay[] = [{ seat: 'W', card: { suit: 'D', rank: 13 } }];
    expect(getLegalCards(hand, diamondLead)).toHaveLength(4);
  });

  it('determineTrickWinner handles lead suit, trump, overruff, off-suit discard, and NT', () => {
    const followPlays: TrickPlay[] = [
      { seat: 'W', card: { suit: 'H', rank: 10 } },
      { seat: 'N', card: { suit: 'H', rank: 13 } },
      { seat: 'E', card: { suit: 'H', rank: 14 } },
      { seat: 'S', card: { suit: 'H', rank: 2 } },
    ];
    expect(determineTrickWinner(followPlays, 'S')).toBe('E');
    expect(determineTrickWinner(followPlays, 'NT')).toBe('E');

    const ruffPlays: TrickPlay[] = [
      { seat: 'W', card: { suit: 'H', rank: 14 } },
      { seat: 'N', card: { suit: 'S', rank: 2 } },
      { seat: 'E', card: { suit: 'H', rank: 13 } },
      { seat: 'S', card: { suit: 'H', rank: 12 } },
    ];
    expect(determineTrickWinner(ruffPlays, 'S')).toBe('N');
    expect(determineTrickWinner(ruffPlays, 'NT')).toBe('W');

    const overruffPlays: TrickPlay[] = [
      { seat: 'W', card: { suit: 'H', rank: 14 } },
      { seat: 'N', card: { suit: 'S', rank: 5 } },
      { seat: 'E', card: { suit: 'S', rank: 11 } },
      { seat: 'S', card: { suit: 'H', rank: 3 } },
    ];
    expect(determineTrickWinner(overruffPlays, 'S')).toBe('E');

    const discardPlays: TrickPlay[] = [
      { seat: 'W', card: { suit: 'D', rank: 2 } },
      { seat: 'N', card: { suit: 'C', rank: 14 } },
      { seat: 'E', card: { suit: 'H', rank: 14 } },
      { seat: 'S', card: { suit: 'C', rank: 13 } },
    ];
    expect(determineTrickWinner(discardPlays, 'S')).toBe('W');
  });

  it('reveals dummy on opening lead, enforces declarer control of dummy, and completes 13 tricks to scored phase', () => {
    let state = createGame({ mode: 'quick', seed: 777 });
    expect(state.dummyRevealed).toBe(false);
    expect(state.currentTurn).toBe('W');

    const openingCard = state.hands.W[0]!;
    expect(() => applyPlayCard(state, 'S', openingCard)).toThrow();

    state = applyPlayCard(state, 'W', openingCard);
    expect(state.dummyRevealed).toBe(true);
    expect(state.currentTurn).toBe('N');

    const dummyLegal = getLegalCards(state.hands.N, state.currentTrick);
    expect(() => applyPlayCard(state, 'N', dummyLegal[0]!)).toThrow();

    const leadSuit = openingCard.suit;
    const dummyOffSuit = state.hands.N.find((c) => c.suit !== leadSuit);
    if (dummyLegal.some((c) => c.suit === leadSuit) && dummyOffSuit) {
      expect(() => applyPlayCard(state, 'S', dummyOffSuit)).toThrow();
    }

    state = applyPlayCard(state, 'S', dummyLegal[0]!);
    expect(state.currentTurn).toBe('E');

    let playsRemaining = 50;
    while (state.phase === 'playing' && playsRemaining > 0) {
      const controller = controllerOf(state.currentTurn, state.contract);
      const legal = getLegalCards(state.hands[state.currentTurn], state.currentTrick);
      state = applyPlayCard(state, controller, legal[0]!);
      playsRemaining--;
    }

    expect(state.phase).toBe('scored');
    expect(state.completedTricks).toHaveLength(13);
    expect(state.nsTricks + state.ewTricks).toBe(13);
    expect(state.score).not.toBeNull();
    expect(state.currentTrick).toEqual([]);

    const replayed = replayGame(state);
    expect(replayed.phase).toBe('playing');
    expect(replayed.seed).toBe(state.seed);
    expect(replayed.level).toBe(state.level);
    expect(replayed.hands).toEqual(state.initialHands);
  });

  it('enforces Fact Sheet visibility and remainingSuits rules strictly across Levels 1–10', () => {
    const countHandSuits = (hand: readonly Card[]): Record<Suit, number> => {
      const counts: Record<Suit, number> = { S: 0, H: 0, D: 0, C: 0 };
      for (const c of hand) counts[c.suit] += 1;
      return counts;
    };

    // Level 1: play-only, open suit counts, live remainingSuits, HCP null
    const l1 = createGame({ mode: 'bidding', level: 1, seed: 11 });
    expect(l1.phase).toBe('playing');
    expect(l1.mode).toBe('bidding');
    const v1 = sanitizeViewForSeat(l1, 'S');
    expect(() => SanitizedGameViewSchema.parse(v1)).not.toThrow();
    expect(v1.factSheets).not.toBeNull();
    expect(v1.legalBids).toEqual([]);
    for (const s of SEATS) {
      expect(v1.factSheets![s].visible).toBe(true);
      expect(v1.factSheets![s].suits).toEqual(countHandSuits(l1.initialHands[s]));
      expect(v1.factSheets![s].remainingSuits).toEqual(countHandSuits(l1.hands[s]));
      expect(v1.factSheets![s].hcp).toBeNull();
    }

    // Level 2: suits_only bidding, starting suits visible, remainingSuits null, HCP null
    const l2 = createGame({ mode: 'bidding', level: 2, seed: 12 });
    expect(l2.phase).toBe('bidding');
    const v2 = sanitizeViewForSeat(l2, 'S');
    expect(() => SanitizedGameViewSchema.parse(v2)).not.toThrow();
    expect(v2.factSheets).not.toBeNull();
    for (const s of SEATS) {
      expect(v2.factSheets![s].visible).toBe(true);
      expect(v2.factSheets![s].suits).not.toBeNull();
      expect(v2.factSheets![s].remainingSuits).toBeNull();
      expect(v2.factSheets![s].hcp).toBeNull();
    }

    // Levels 3–7: full_open with suit counts + HCP summing to 40, remainingSuits null
    for (const lvl of [3, 4, 5, 6, 7] as const) {
      const st = createGame({ mode: 'bidding', level: lvl, seed: 20 + lvl });
      const view = sanitizeViewForSeat(st, 'S');
      expect(() => SanitizedGameViewSchema.parse(view)).not.toThrow();
      const totalHcp = SEATS.reduce((acc, s) => acc + (view.factSheets![s].hcp ?? 0), 0);
      expect(totalHcp).toBe(40);
      for (const s of SEATS) {
        expect(view.factSheets![s].remainingSuits).toBeNull();
      }
    }

    // Level 8 (Memory Flip): visible through Trick 1, stripped cleanly once Trick 1 completes
    let l8 = createGame({ mode: 'bidding', level: 8, dealer: 'S', seed: 77 });
    l8 = applyBid(l8, 'S', '1NT');
    l8 = applyBid(l8, 'W', 'P');
    l8 = applyBid(l8, 'N', 'P');
    l8 = applyBid(l8, 'E', 'P');
    expect(sanitizeViewForSeat(l8, 'S').factSheetsFlipped).toBe(false);
    expect(sanitizeViewForSeat(l8, 'S').factSheets!.E.visible).toBe(true);
    expect(sanitizeViewForSeat(l8, 'S').factSheets!.E.remainingSuits).toBeNull();

    // Play 3 cards of Trick 1 -> still visible
    for (let i = 0; i < 3; i++) {
      const ctrl = controllerOf(l8.currentTurn, l8.contract);
      const legal = getLegalCards(l8.hands[l8.currentTurn], l8.currentTrick);
      l8 = applyPlayCard(l8, ctrl, legal[0]!);
    }
    expect(sanitizeViewForSeat(l8, 'S').factSheetsFlipped).toBe(false);
    expect(sanitizeViewForSeat(l8, 'S').factSheets!.E.visible).toBe(true);

    // 4th card completes Trick 1 -> Fact Sheets flip hidden!
    {
      const ctrl = controllerOf(l8.currentTurn, l8.contract);
      const legal = getLegalCards(l8.hands[l8.currentTurn], l8.currentTrick);
      l8 = applyPlayCard(l8, ctrl, legal[0]!);
    }
    const v8After = sanitizeViewForSeat(l8, 'S');
    expect(() => SanitizedGameViewSchema.parse(v8After)).not.toThrow();
    expect(v8After.factSheetsFlipped).toBe(true);
    for (const s of SEATS) {
      expect(v8After.factSheets![s].visible).toBe(false);
      expect(v8After.factSheets![s].suits).toBeNull();
      expect(v8After.factSheets![s].remainingSuits).toBeNull();
      expect(v8After.factSheets![s].hcp).toBeNull();
    }

    // Level 9 (Pass, Bid, Reveal): hidden until revealed; both suits & remainingSuits null when hidden
    let l9 = createGame({ mode: 'bidding', level: 9, dealer: 'S', seed: 88 });
    const v9Init = sanitizeViewForSeat(l9, 'S');
    for (const s of SEATS) {
      expect(v9Init.factSheets![s].visible).toBe(false);
      expect(v9Init.factSheets![s].suits).toBeNull();
      expect(v9Init.factSheets![s].remainingSuits).toBeNull();
      expect(v9Init.factSheets![s].hcp).toBeNull();
    }
    l9 = applyBid(l9, 'S', 'R');
    const v9After = sanitizeViewForSeat(l9, 'W');
    expect(v9After.factSheets!.S.visible).toBe(true);
    expect(v9After.factSheets!.S.revealedByAction).toBe(true);
    expect(v9After.factSheets!.S.suits).not.toBeNull();
    expect(v9After.factSheets!.S.remainingSuits).toBeNull();
    expect(v9After.factSheets!.N.visible).toBe(false);
    expect(v9After.factSheets!.N.suits).toBeNull();
    expect(v9After.factSheets!.N.remainingSuits).toBeNull();

    // Level 10: no Fact Sheets
    const l10 = createGame({ mode: 'bidding', level: 10, seed: 99 });
    const v10 = sanitizeViewForSeat(l10, 'S');
    expect(() => SanitizedGameViewSchema.parse(v10)).not.toThrow();
    expect(v10.factSheets).toBeNull();
  });

  it('Level 1 decrements remainingSuits on every card play down to 0 while keeping initial suits intact, and supports custom contract + replay', () => {
    const countHandSuits = (hand: readonly Card[]): Record<Suit, number> => {
      const counts: Record<Suit, number> = { S: 0, H: 0, D: 0, C: 0 };
      for (const c of hand) counts[c.suit] += 1;
      return counts;
    };

    // 1. Live decrementing across all 52 plays on auto-contract Level 1 deal
    let state = createGame({ mode: 'bidding', level: 1, seed: 1234 });
    expect(state.phase).toBe('playing');
    expect(state.mode).toBe('bidding');
    expect(state.contract).not.toBeNull();
    const initialSuitCounts = {
      N: countHandSuits(state.initialHands.N),
      E: countHandSuits(state.initialHands.E),
      S: countHandSuits(state.initialHands.S),
      W: countHandSuits(state.initialHands.W),
    };

    let plays = 0;
    while (state.phase === 'playing') {
      const activeSeat = state.currentTurn;
      const ctrl = controllerOf(activeSeat, state.contract);
      const beforeView = sanitizeViewForSeat(state, 'S');
      const legal = getLegalCards(state.hands[activeSeat], state.currentTrick);
      const card = legal[0]!;
      const prevRemaining = beforeView.factSheets![activeSeat].remainingSuits![card.suit];

      state = applyPlayCard(state, ctrl, card);
      plays++;

      const afterView = sanitizeViewForSeat(state, 'S');
      expect(() => SanitizedGameViewSchema.parse(afterView)).not.toThrow();
      expect(afterView.factSheets![activeSeat].remainingSuits![card.suit]).toBe(
        prevRemaining - 1,
      );
      for (const seat of SEATS) {
        expect(afterView.factSheets![seat].suits).toEqual(initialSuitCounts[seat]);
        expect(afterView.factSheets![seat].remainingSuits).toEqual(
          countHandSuits(state.hands[seat]),
        );
        expect(afterView.factSheets![seat].hcp).toBeNull();
      }
    }

    expect(plays).toBe(52);
    expect(state.phase).toBe('scored');
    const scoredView = sanitizeViewForSeat(state, 'S');
    for (const seat of SEATS) {
      expect(scoredView.factSheets![seat].suits).toEqual(initialSuitCounts[seat]);
      expect(scoredView.factSheets![seat].remainingSuits).toEqual({
        S: 0,
        H: 0,
        D: 0,
        C: 0,
      });
    }

    // 2. Custom contract on Level 1 & replayGame preservation
    const customContract: Contract = { level: 4, strain: 'H', declarer: 'E' };
    const customL1 = createGame({
      mode: 'bidding',
      level: 1,
      seed: 4321,
      hands: state.initialHands,
      contract: customContract,
    });
    expect(customL1.phase).toBe('playing');
    expect(customL1.mode).toBe('bidding');
    expect(customL1.contract).toEqual({
      level: 4,
      strain: 'H',
      declarer: 'E',
      doubled: 'none',
      vulnerable: false,
    });
    expect(customL1.currentTurn).toBe('S'); // nextSeat('E')
    // Hands sorted with Hearts trump first
    for (const seat of SEATS) {
      const firstCard = customL1.hands[seat][0];
      if (customL1.hands[seat].some((c) => c.suit === 'H')) {
        expect(firstCard?.suit).toBe('H');
      }
    }

    // Play a card then replay -> keeps exact custom contract!
    const afterOne = applyPlayCard(customL1, 'S', customL1.hands.S[0]!);
    const replayed = replayGame(afterOne);
    expect(replayed.phase).toBe('playing');
    expect(replayed.mode).toBe('bidding');
    expect(replayed.level).toBe(1);
    expect(replayed.contract).toEqual(customL1.contract);
    expect(replayed.currentTurn).toBe('S');
    expect(replayed.hands).toEqual(customL1.initialHands);

    // 3. Verify 10-level curriculum metadata invariants
    expect(HANDZ_LEVELS).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);
    expect(getLevelConfig(1)).toMatchObject({
      title: 'Trick Play & Live Counts',
      factSheetMode: 'suits_only',
      liveSuitCounts: true,
      prominentSuitCounts: true,
      auctionKind: 'none',
      scoringTier: 'level1_flat',
      showBiddingGuide: false,
    });
    for (const lvl of HANDZ_LEVELS) {
      expect(LEVEL_CONFIGS[lvl].level).toBe(lvl);
      expect(LEVEL_CONFIGS[lvl].liveSuitCounts).toBe(lvl === 1);
      expect(LEVEL_CONFIGS[lvl].prominentSuitCounts).toBe(lvl === 1);
      expect(LEVEL_CONFIGS[lvl].showBiddingGuide).toBe(lvl === 10);
    }
  });

  it('sanitizeViewForSeat strictly isolates hidden hands and passes Zod schema in all phases', () => {
    const initial = createGame({ mode: 'quick', seed: 555 });

    for (const viewer of [...SEATS, null] as const) {
      const view = sanitizeViewForSeat(initial, viewer);
      expect(() => SanitizedGameViewSchema.parse(view)).not.toThrow();
      expect(view.allHands).toBeNull();
      expect(view.seed).toBeNull();

      if (viewer === null) {
        expect(view.yourHand).toEqual([]);
        expect(view.dummyHand).toBeNull();
        expect(view.canAct).toBe(false);
        expect(view.legalCards).toEqual([]);
      } else {
        expect(view.yourHand).toEqual(initial.hands[viewer]);
        if (viewer === 'N') {
          expect(view.dummyHand).toEqual(initial.hands.N);
        } else {
          expect(view.dummyHand).toBeNull();
        }
        expect(view.canAct).toBe(viewer === 'W');
        expect(view.legalCards.length).toBe(viewer === 'W' ? 13 : 0);
      }
    }

    const afterLead = applyPlayCard(initial, 'W', initial.hands.W[0]!);
    const southView = sanitizeViewForSeat(afterLead, 'S');
    const northView = sanitizeViewForSeat(afterLead, 'N');
    const eastView = sanitizeViewForSeat(afterLead, 'E');
    const specView = sanitizeViewForSeat(afterLead, null);

    expect(() => SanitizedGameViewSchema.parse(southView)).not.toThrow();
    expect(southView.dummyHand).toEqual(afterLead.hands.N);
    expect(eastView.dummyHand).toEqual(afterLead.hands.N);
    expect(specView.dummyHand).toEqual(afterLead.hands.N);
    expect(southView.canAct).toBe(true);
    expect(northView.canAct).toBe(false);

    let finished = afterLead;
    while (finished.phase === 'playing') {
      const controller = controllerOf(finished.currentTurn, finished.contract);
      const legal = getLegalCards(finished.hands[finished.currentTurn], finished.currentTrick);
      finished = applyPlayCard(finished, controller, legal[0]!);
    }

    const scoredView = sanitizeViewForSeat(finished, 'S');
    expect(() => SanitizedGameViewSchema.parse(scoredView)).not.toThrow();
    expect(scoredView.allHands).toEqual(finished.initialHands);
    expect(scoredView.seed).toBe(finished.seed);
    expect(scoredView.canAct).toBe(false);
    expect(scoredView.canClaimRemaining).toBe(false);
  });

  it('masks seed in sanitizeViewForSeat during bidding, choose_strain, and playing, and reveals it at scored', () => {
    const viewers = [...SEATS, null] as const;

    // 1. bidding phase (Level 4 so auction transitions through choose_strain)
    let state = createGame({ mode: 'bidding', level: 4, dealer: 'S', seed: 987654 });
    expect(state.phase).toBe('bidding');
    for (const viewer of viewers) {
      const view = sanitizeViewForSeat(state, viewer);
      expect(() => SanitizedGameViewSchema.parse(view)).not.toThrow();
      expect(view.seed).toBeNull();
    }

    // Mid-auction still masks seed
    state = applyBid(state, 'S', '2');
    expect(state.phase).toBe('bidding');
    for (const viewer of viewers) {
      expect(sanitizeViewForSeat(state, viewer).seed).toBeNull();
    }

    // 2. choose_strain phase
    state = applyBid(state, 'W', 'P');
    state = applyBid(state, 'N', 'P');
    state = applyBid(state, 'E', 'P');
    expect(state.phase).toBe('choose_strain');
    for (const viewer of viewers) {
      const view = sanitizeViewForSeat(state, viewer);
      expect(() => SanitizedGameViewSchema.parse(view)).not.toThrow();
      expect(view.seed).toBeNull();
    }

    // 3. playing phase (before opening lead and mid-hand)
    state = applyChooseStrain(state, 'S', 'S');
    expect(state.phase).toBe('playing');
    for (const viewer of viewers) {
      const view = sanitizeViewForSeat(state, viewer);
      expect(() => SanitizedGameViewSchema.parse(view)).not.toThrow();
      expect(view.seed).toBeNull();
    }

    // Play opening lead -> still masked during live play
    const leadLegal = getLegalCards(state.hands[state.currentTurn], state.currentTrick);
    state = applyPlayCard(state, controllerOf(state.currentTurn, state.contract), leadLegal[0]!);
    expect(state.phase).toBe('playing');
    for (const viewer of viewers) {
      const view = sanitizeViewForSeat(state, viewer);
      expect(() => SanitizedGameViewSchema.parse(view)).not.toThrow();
      expect(view.seed).toBeNull();
    }

    // 4. scored phase -> reveals exact integer state.seed to all seats and spectators
    while (state.phase === 'playing') {
      const controller = controllerOf(state.currentTurn, state.contract);
      const legal = getLegalCards(state.hands[state.currentTurn], state.currentTrick);
      state = applyPlayCard(state, controller, legal[0]!);
    }
    expect(state.phase).toBe('scored');
    expect(Number.isInteger(state.seed)).toBe(true);
    for (const viewer of viewers) {
      const view = sanitizeViewForSeat(state, viewer);
      expect(() => SanitizedGameViewSchema.parse(view)).not.toThrow();
      expect(view.seed).toBe(state.seed);
    }
  });

  it('validates SessionScore, RoomSnapshot.sessionScore, and RETURN_TO_LOBBY / CLAIM_TRICKS protocol schemas', () => {
    expect(
      SessionScoreSchema.parse({ ns: 420, ew: 100, handsPlayed: 2 }),
    ).toEqual({ ns: 420, ew: 100, handsPlayed: 2 });
    expect(() =>
      SessionScoreSchema.parse({ ns: 0, ew: 0, handsPlayed: -1 }),
    ).toThrow();

    expect(ClientMessageSchema.parse({ type: 'RETURN_TO_LOBBY' })).toEqual({
      type: 'RETURN_TO_LOBBY',
    });
    expect(ClientMessageSchema.parse({ type: 'CLAIM_TRICKS' })).toEqual({
      type: 'CLAIM_TRICKS',
    });

    const baseSeat = (seat: 'N' | 'E' | 'S' | 'W') => ({
      seat,
      type: 'open' as const,
      playerId: null,
      nickname: null,
      connected: false,
    });
    const snapBase = {
      code: 'ABC123',
      visibility: 'public' as const,
      mode: 'bidding' as const,
      level: 4 as const,
      status: 'waiting' as const,
      hostId: 'p1',
      seatsLocked: false,
      allowFreeChat: true,
      seats: { N: baseSeat('N'), E: baseSeat('E'), S: baseSeat('S'), W: baseSeat('W') },
      members: [],
      yourPlayerId: 'p1',
      yourSeat: null,
      createdAt: 1000,
    };
    expect(() => RoomSnapshotSchema.parse(snapBase)).not.toThrow();
    expect(
      RoomSnapshotSchema.parse({
        ...snapBase,
        sessionScore: { ns: 620, ew: 0, handsPlayed: 1 },
      }).sessionScore,
    ).toEqual({ ns: 620, ew: 0, handsPlayed: 1 });
  });

  it('canClaimRemainingTricks and applyClaimRemainingTricks verify solid claims and reject false/unsafe claims', () => {
    function buildEndgameState(opts: {
      strain: 'S' | 'H' | 'D' | 'C' | 'NT';
      declarer?: 'N' | 'E' | 'S' | 'W';
      currentTurn?: 'N' | 'E' | 'S' | 'W';
      hands: Record<'N' | 'E' | 'S' | 'W', Card[]>;
      dummyRevealed?: boolean;
      currentTrick?: TrickPlay[];
    }): GameState {
      const declarer = opts.declarer ?? 'S';
      const remainingPerSeat = opts.hands.S.length;
      const doneTricks = 13 - remainingPerSeat;
      const usedKeys = new Set<string>();
      for (const s of SEATS) {
        for (const c of opts.hands[s]) usedKeys.add(`${c.suit}-${c.rank}`);
      }
      const filler: Card[] = [];
      for (const suit of ['S', 'H', 'D', 'C'] as const) {
        for (const rank of [2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14] as const) {
          if (!usedKeys.has(`${suit}-${rank}`)) filler.push({ suit, rank });
        }
      }
      const completedTricks: CompletedTrick[] = [];
      for (let i = 0; i < doneTricks; i++) {
        completedTricks.push({
          index: i,
          leader: 'S',
          winner: 'S',
          plays: [
            { seat: 'S', card: filler[i * 4]! },
            { seat: 'W', card: filler[i * 4 + 1]! },
            { seat: 'N', card: filler[i * 4 + 2]! },
            { seat: 'E', card: filler[i * 4 + 3]! },
          ],
        });
      }
      const initialHands: Record<'N' | 'E' | 'S' | 'W', Card[]> = {
        N: [...opts.hands.N],
        E: [...opts.hands.E],
        S: [...opts.hands.S],
        W: [...opts.hands.W],
      };
      for (const t of completedTricks) {
        for (const p of t.plays) initialHands[p.seat].push(p.card);
      }
      return {
        mode: 'bidding',
        level: 4,
        vulnerability: 'none',
        phase: 'playing',
        dealNumber: 1,
        seed: 123,
        dealer: 'S',
        hands: opts.hands,
        initialHands,
        auction: [],
        highestBid: null,
        revealedSeats: [],
        contract: { level: 4, strain: opts.strain, declarer, doubled: 'none', vulnerable: false },
        currentTurn: opts.currentTurn ?? declarer,
        currentTrick: opts.currentTrick ?? [],
        completedTricks,
        dummyRevealed: opts.dummyRevealed ?? true,
        nsTricks: doneTricks,
        ewTricks: 0,
        score: null,
      };
    }

    // 1. Solid trump claim: opps hold 0 trumps, South holds top trumps + solid side winner
    const solidTrump = buildEndgameState({
      strain: 'S',
      hands: {
        S: [{ suit: 'S', rank: 14 }, { suit: 'S', rank: 13 }, { suit: 'H', rank: 14 }],
        N: [{ suit: 'S', rank: 5 }, { suit: 'H', rank: 2 }, { suit: 'C', rank: 2 }],
        W: [{ suit: 'H', rank: 13 }, { suit: 'D', rank: 14 }, { suit: 'C', rank: 14 }],
        E: [{ suit: 'H', rank: 12 }, { suit: 'D', rank: 13 }, { suit: 'C', rank: 13 }],
      },
    });
    expect(canClaimRemainingTricks(solidTrump, 'S')).toBe(true);
    // Only declarer can claim (not dummy or defenders)
    expect(canClaimRemainingTricks(solidTrump, 'N')).toBe(false);
    expect(canClaimRemainingTricks(solidTrump, 'W')).toBe(false);
    expect(sanitizeViewForSeat(solidTrump, 'S').canClaimRemaining).toBe(true);
    expect(sanitizeViewForSeat(solidTrump, 'N').canClaimRemaining).toBe(false);
    expect(sanitizeViewForSeat(solidTrump, null).canClaimRemaining).toBe(false);

    const claimed = applyClaimRemainingTricks(solidTrump, 'S');
    expect(claimed.phase).toBe('scored');
    expect(claimed.completedTricks).toHaveLength(13);
    expect(claimed.nsTricks).toBe(13);
    expect(claimed.ewTricks).toBe(0);
    expect(claimed.hands).toEqual({ N: [], E: [], S: [], W: [] });
    expect(claimed.score?.made).toBe(true);
    expect(() => SanitizedGameViewSchema.parse(sanitizeViewForSeat(claimed, 'S'))).not.toThrow();

    // 2. Rejects when only 1 card remains (last trick)
    const oneCardLeft = buildEndgameState({
      strain: 'S',
      hands: {
        S: [{ suit: 'S', rank: 14 }],
        N: [{ suit: 'H', rank: 2 }],
        W: [{ suit: 'C', rank: 2 }],
        E: [{ suit: 'D', rank: 2 }],
      },
    });
    expect(canClaimRemainingTricks(oneCardLeft, 'S')).toBe(false);

    // 3. Rejects mid-trick
    const midTrick = buildEndgameState({
      strain: 'S',
      hands: solidTrump.hands,
      currentTrick: [{ seat: 'S', card: { suit: 'S', rank: 14 } }],
    });
    expect(canClaimRemainingTricks(midTrick, 'S')).toBe(false);

    // 4. Rejects blocked / no-entry NT false claim!
    const blockedNt = buildEndgameState({
      strain: 'NT',
      hands: {
        S: [{ suit: 'D', rank: 14 }, { suit: 'C', rank: 2 }],
        N: [{ suit: 'H', rank: 14 }, { suit: 'C', rank: 3 }],
        W: [{ suit: 'D', rank: 13 }, { suit: 'C', rank: 14 }],
        E: [{ suit: 'H', rank: 13 }, { suit: 'C', rank: 13 }],
      },
    });
    expect(canClaimRemainingTricks(blockedNt, 'S')).toBe(false);
    expect(() => applyClaimRemainingTricks(blockedNt, 'S')).toThrow();

    // 5. Passes valid NT claim with clean entry to Dummy!
    const validEntryNt = buildEndgameState({
      strain: 'NT',
      hands: {
        S: [{ suit: 'D', rank: 14 }, { suit: 'S', rank: 2 }],
        N: [{ suit: 'S', rank: 14 }, { suit: 'C', rank: 2 }],
        W: [{ suit: 'D', rank: 13 }, { suit: 'C', rank: 14 }],
        E: [{ suit: 'S', rank: 13 }, { suit: 'C', rank: 13 }],
      },
    });
    expect(canClaimRemainingTricks(validEntryNt, 'S')).toBe(true);
    const claimedNt = applyClaimRemainingTricks(validEntryNt, 'S');
    expect(claimedNt.phase).toBe('scored');
    expect(claimedNt.nsTricks).toBe(13);

    // 6. Rejects claim when worst-case 2-0 opponent trump split could ruff a side winner!
    const oppTrumpRisk = buildEndgameState({
      strain: 'S',
      hands: {
        S: [{ suit: 'S', rank: 14 }, { suit: 'H', rank: 14 }, { suit: 'D', rank: 14 }],
        N: [{ suit: 'S', rank: 13 }, { suit: 'H', rank: 2 }, { suit: 'D', rank: 2 }],
        W: [{ suit: 'S', rank: 3 }, { suit: 'S', rank: 2 }, { suit: 'C', rank: 4 }],
        E: [{ suit: 'H', rank: 5 }, { suit: 'D', rank: 5 }, { suit: 'C', rank: 5 }],
      },
    });
    expect(canClaimRemainingTricks(oppTrumpRisk, 'S')).toBe(false);

    // 7. Rejects unverified finesse (AQ missing K)
    const finesseOnly = buildEndgameState({
      strain: 'NT',
      hands: {
        S: [{ suit: 'H', rank: 14 }, { suit: 'H', rank: 12 }],
        N: [{ suit: 'H', rank: 3 }, { suit: 'H', rank: 2 }],
        W: [{ suit: 'H', rank: 13 }, { suit: 'C', rank: 2 }],
        E: [{ suit: 'H', rank: 4 }, { suit: 'D', rank: 2 }],
      },
    });
    expect(canClaimRemainingTricks(finesseOnly, 'S')).toBe(false);
  });
});
