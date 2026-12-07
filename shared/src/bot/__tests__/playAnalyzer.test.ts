import { describe, expect, it } from 'vitest';
import {
  analyzePlay,
  buildPlayPlanSummary,
  comparePlay,
  formatCardLabel,
} from '../playAnalyzer.js';
import { baselineBot } from '../baselineBot.js';
import {
  applyBid,
  applyChooseStrain,
  applyPlayCard,
  cardEquals,
  controllerOf,
  createGame,
  sanitizeViewForSeat,
} from '../../engine/index.js';
import type {
  Card,
  CompletedTrick,
  Contract,
  FactSheetEntry,
  Rank,
  SanitizedGameView,
  Suit,
  TrickPlay,
} from '../../types.js';

function c(suit: Suit, rank: Rank): Card {
  return { suit, rank };
}

function makeSheet(
  suits: Record<Suit, number>,
  hcp: number | null = null,
  remainingSuits: Record<Suit, number> | null = null,
): FactSheetEntry {
  return {
    suits,
    remainingSuits,
    hcp,
    visible: true,
    revealedByAction: false,
  };
}

function makePlayView(
  overrides: Partial<SanitizedGameView> = {},
): SanitizedGameView {
  const defaultContract: Contract = {
    level: 4,
    strain: 'S',
    declarer: 'S',
    doubled: 'none',
    vulnerable: false,
  };
  const yourHand = overrides.yourHand ?? [
    c('S', 14),
    c('S', 12),
    c('S', 5),
    c('H', 13),
    c('H', 8),
    c('H', 4),
    c('D', 10),
    c('D', 6),
    c('D', 3),
    c('C', 9),
    c('C', 7),
    c('C', 4),
    c('C', 2),
  ];
  const dummyHand =
    overrides.dummyHand !== undefined
      ? overrides.dummyHand
      : [
          c('S', 8),
          c('S', 4),
          c('S', 2),
          c('H', 7),
          c('H', 5),
          c('H', 2),
          c('D', 14),
          c('D', 9),
          c('D', 4),
          c('C', 14),
          c('C', 6),
          c('C', 5),
          c('C', 3),
        ];

  const currentTrick = overrides.currentTrick ?? [];
  const leadSuit = currentTrick[0]?.card.suit;
  const activeHand =
    overrides.currentTurn === (overrides.dummySeat ?? 'N') && dummyHand
      ? dummyHand
      : yourHand;
  const derivedLegal =
    leadSuit && activeHand.some((card) => card.suit === leadSuit)
      ? activeHand.filter((card) => card.suit === leadSuit)
      : activeHand;

  const completedTricks = overrides.completedTricks ?? [];
  const completedTricksCount =
    overrides.completedTricksCount ?? completedTricks.length;
  const remaining = 13 - completedTricksCount;

  return {
    viewerSeat: 'S',
    yourHand,
    dummySeat: 'N',
    dummyHand,
    allHands: null,
    cardCounts: {
      N: dummyHand ? dummyHand.length : remaining,
      E: remaining,
      S: yourHand.length,
      W: remaining,
    },
    factSheets: null,
    factSheetsFlipped: false,
    legalCards: overrides.legalCards ?? derivedLegal,
    legalBids: [],
    canAct: true,
    canClaimRemaining: false,
    activeControlSeat: overrides.currentTurn ?? 'S',
    contract:
      overrides.contract !== undefined ? overrides.contract : defaultContract,
    auction: [],
    highestBid: null,
    currentTurn: 'S',
    currentTrick,
    lastTrick: completedTricks[completedTricks.length - 1] ?? null,
    completedTricks,
    completedTricksCount,
    dummyRevealed: true,
    nsTricks: 0,
    ewTricks: 0,
    score: null,
    mode: 'bidding',
    level: 10,
    vulnerability: 'none',
    phase: 'playing',
    dealer: 'N',
    dealNumber: 1,
    seed: 101,
    ...overrides,
  };
}

function makeDistinctCompletedTricksForEndgame(
  remainingVisible: readonly Card[],
  trickCount: number,
): CompletedTrick[] {
  const used = new Set(remainingVisible.map((card) => `${card.suit}-${card.rank}`));
  const pool: Card[] = [];
  for (const suit of ['S', 'H', 'D', 'C'] as const) {
    for (let r = 2; r <= 14; r++) {
      const key = `${suit}-${r}`;
      if (!used.has(key)) {
        pool.push({ suit, rank: r as Rank });
      }
    }
  }
  const tricks: CompletedTrick[] = [];
  let cursor = 0;
  for (let i = 0; i < trickCount; i++) {
    const plays: TrickPlay[] = [
      { seat: 'W', card: pool[cursor++]! },
      { seat: 'N', card: pool[cursor++]! },
      { seat: 'E', card: pool[cursor++]! },
      { seat: 'S', card: pool[cursor++]! },
    ];
    tricks.push({
      index: i + 1,
      leader: 'W',
      plays,
      winner: 'S',
    });
  }
  return tricks;
}

describe('Play Analyzer — Golden Bridge Play Accuracy Suite', () => {
  // =========================================================================
  // 2ND SEAT PRINCIPLES (Second Hand Low, Cover an Honor, NT Hold-Up, AQ Finesse)
  // =========================================================================

  describe('2nd Seat — Second Hand Low, Covering Honors & Hold-Ups', () => {
    it('1. Defender 2nd Hand Low: plays low (not King) when declarer leads low card in suit contract', () => {
      const view = makePlayView({
        contract: { level: 4, strain: 'H', declarer: 'W', doubled: 'none', vulnerable: false },
        dummySeat: 'E',
        viewerSeat: 'S',
        currentTurn: 'S',
        yourHand: [
          c('S', 13), c('S', 8), c('S', 3),
          c('H', 9), c('H', 5),
          c('D', 12), c('D', 7), c('D', 4),
          c('C', 11), c('C', 6), c('C', 2),
        ],
        dummyHand: [
          c('S', 14), c('S', 10), c('S', 5),
          c('H', 14), c('H', 12), c('H', 6),
          c('D', 8), c('D', 3),
          c('C', 9), c('C', 5), c('C', 4),
        ],
        currentTrick: [{ seat: 'W', card: c('S', 4) }],
        completedTricksCount: 2,
      });

      const res = analyzePlay(view, { includeEndgameSearch: false });
      expect(res.recommendedCard).not.toBeNull();
      expect(res.recommendedCard!.rank).toBeLessThan(13);
      expect(res.ruleTag).toBe('second_hand_low_count');
      expect(res.principleLabel).toBe('2nd Hand Low');

      const comp = comparePlay(view, c('S', 13), res);
      expect(comp.verdict).toBe('mistake');
      expect(comp.headline).toContain('Second Hand Low');
    });

    it('2. Declarer 2nd Hand Low: plays low (not King) from K-7-2 facing Q-5-4 when LHO leads low', () => {
      const view = makePlayView({
        contract: { level: 4, strain: 'H', declarer: 'S', doubled: 'none', vulnerable: false },
        dummySeat: 'N',
        viewerSeat: 'S',
        currentTurn: 'N',
        yourHand: [
          c('S', 12), c('S', 5), c('S', 4),
          c('H', 14), c('H', 13), c('H', 11), c('H', 8), c('H', 4),
          c('D', 10), c('D', 6),
          c('C', 9), c('C', 3),
        ],
        dummyHand: [
          c('S', 13), c('S', 7), c('S', 2),
          c('H', 12), c('H', 9), c('H', 3),
          c('D', 14), c('D', 5), c('D', 2),
          c('C', 14), c('C', 8), c('C', 4),
        ],
        currentTrick: [{ seat: 'W', card: c('S', 6) }],
        completedTricksCount: 1,
      });

      const res = analyzePlay(view, { includeEndgameSearch: false });
      expect(res.recommendedCard).toEqual(c('S', 2));
      expect(res.ruleTag).toBe('second_hand_low');
      expect(res.principleLabel).toBe('2nd Hand Low');

      const comp = comparePlay(view, c('S', 13), res);
      expect(comp.verdict).toBe('mistake');
    });

    it('3. Cover an Honor with an Honor: defender covers declarer Q♠ with K♠', () => {
      const view = makePlayView({
        contract: { level: 4, strain: 'H', declarer: 'W', doubled: 'none', vulnerable: false },
        dummySeat: 'E',
        viewerSeat: 'S',
        currentTurn: 'S',
        yourHand: [
          c('S', 13), c('S', 7), c('S', 3),
          c('H', 8), c('H', 4),
          c('D', 9), c('D', 5), c('D', 2),
          c('C', 10), c('C', 6), c('C', 3),
        ],
        dummyHand: [
          c('S', 14), c('S', 9), c('S', 4),
          c('H', 14), c('H', 13), c('H', 6),
          c('D', 12), c('D', 4),
          c('C', 14), c('C', 8), c('C', 2),
        ],
        currentTrick: [{ seat: 'W', card: c('S', 12) }],
        completedTricksCount: 2,
      });

      const res = analyzePlay(view, { includeEndgameSearch: false });
      expect(res.recommendedCard).toEqual(c('S', 13));
      expect(res.ruleTag).toBe('second_hand_cover_honor');
      expect(res.principleLabel).toBe('Cover an Honor');
    });

    it('4. Cover the LAST Touching Honor: defender ducks Dummy Q♠ from Q-J-10 with K-7-3', () => {
      const view = makePlayView({
        contract: { level: 4, strain: 'H', declarer: 'E', doubled: 'none', vulnerable: false },
        dummySeat: 'W',
        viewerSeat: 'S',
        currentTurn: 'S',
        yourHand: [
          c('S', 13), c('S', 7), c('S', 3),
          c('H', 8), c('H', 4),
          c('D', 9), c('D', 5), c('D', 2),
          c('C', 10), c('C', 6), c('C', 3),
        ],
        dummyHand: [
          c('S', 11), c('S', 10), c('S', 4), // Dummy led Q♠ and still holds J-10!
          c('H', 14), c('H', 12), c('H', 5),
          c('D', 14), c('D', 6),
          c('C', 12), c('C', 5),
        ],
        currentTrick: [{ seat: 'W', card: c('S', 12) }],
        completedTricksCount: 2,
      });

      const res = analyzePlay(view, { includeEndgameSearch: false });
      expect(res.recommendedCard!.rank).toBeLessThan(13);
      expect(res.ruleTag).toBe('second_hand_duck_touching_honors');
      expect(res.principleLabel).toBe('Cover Last Honor');

      const comp = comparePlay(view, c('S', 13), res);
      expect(comp.verdict).toBe('mistake');
      expect(comp.headline).toContain('first touching honor');
    });

    it('5. Declarer 2nd-Seat A-Q Finesse: plays Q♠ when LHO leads low into Dummy A-Q-6 facing 7-5-2', () => {
      const view = makePlayView({
        contract: { level: 3, strain: 'NT', declarer: 'S', doubled: 'none', vulnerable: false },
        dummySeat: 'N',
        viewerSeat: 'S',
        currentTurn: 'N',
        yourHand: [
          c('S', 7), c('S', 5), c('S', 2),
          c('H', 14), c('H', 13), c('H', 12), c('H', 4),
          c('D', 14), c('D', 13), c('D', 6),
          c('C', 14), c('C', 8), c('C', 3),
        ],
        dummyHand: [
          c('S', 14), c('S', 12), c('S', 6),
          c('H', 9), c('H', 7), c('H', 3),
          c('D', 12), c('D', 8), c('D', 4),
          c('C', 13), c('C', 9), c('C', 5), c('C', 2),
        ],
        currentTrick: [{ seat: 'W', card: c('S', 4) }],
        completedTricksCount: 0,
      });

      const res = analyzePlay(view, { includeEndgameSearch: false });
      expect(res.recommendedCard).toEqual(c('S', 12));
      expect(res.ruleTag).toBe('second_hand_finesse_aq');
      expect(res.principleLabel).toBe('2nd-Seat A-Q Finesse');

      const compA = comparePlay(view, c('S', 14), res);
      expect(compA.verdict).toBe('mistake');
    });

    it('6. Declarer 2nd-Seat Dummy-Aware Cover Discipline: does not waste bare Ace on LHO Jack when 4th seat holds Queen', () => {
      const view = makePlayView({
        contract: { level: 3, strain: 'NT', declarer: 'S', doubled: 'none', vulnerable: false },
        dummySeat: 'N',
        viewerSeat: 'S',
        currentTurn: 'N',
        yourHand: [
          c('S', 12), c('S', 6), c('S', 3),
          c('H', 14), c('H', 13), c('H', 5),
          c('D', 14), c('D', 12), c('D', 7),
          c('C', 14), c('C', 13), c('C', 4), c('C', 2),
        ],
        dummyHand: [
          c('S', 14), c('S', 5), c('S', 2),
          c('H', 9), c('H', 7), c('H', 2),
          c('D', 10), c('D', 6), c('D', 3),
          c('C', 9), c('C', 7), c('C', 5), c('C', 3),
        ],
        currentTrick: [{ seat: 'W', card: c('S', 11) }],
        completedTricksCount: 0,
      });

      const res = analyzePlay(view, { includeEndgameSearch: false });
      expect(res.recommendedCard).toEqual(c('S', 2));
      expect(res.ruleTag).toBe('second_hand_low');
    });

    it('7. NT Ace Hold-Up in 2nd Seat: ducks A-4-2 in 3NT when opponents attack long suit', () => {
      const view = makePlayView({
        contract: { level: 3, strain: 'NT', declarer: 'S', doubled: 'none', vulnerable: false },
        dummySeat: 'N',
        viewerSeat: 'S',
        currentTurn: 'N',
        yourHand: [
          c('S', 6), c('S', 3),
          c('H', 14), c('H', 13), c('H', 9), c('H', 5),
          c('D', 13), c('D', 12), c('D', 11), c('D', 9), c('D', 4),
          c('C', 8), c('C', 2),
        ],
        dummyHand: [
          c('S', 14), c('S', 4), c('S', 2),
          c('H', 10), c('H', 7), c('H', 2),
          c('D', 8), c('D', 5), c('D', 2),
          c('C', 14), c('C', 9), c('C', 6), c('C', 4),
        ],
        currentTrick: [{ seat: 'W', card: c('S', 13) }],
        completedTricksCount: 0,
      });

      const res = analyzePlay(view, { includeEndgameSearch: false });
      expect(res.recommendedCard).toEqual(c('S', 2));
      expect(res.ruleTag).toBe('second_hand_nt_holdup');
      expect(res.principleLabel).toBe('NT Hold-Up Play');
      expect(res.forbiddenConcepts).toContain('ruff');
    });

    it('7b. 2nd Seat Under Led Ace: diagnoses cannot beat led Ace instead of generic 2nd hand low', () => {
      const view = makePlayView({
        contract: { level: 3, strain: 'H', declarer: 'S', doubled: 'none', vulnerable: false },
        dummySeat: 'N',
        viewerSeat: 'S',
        currentTurn: 'N',
        yourHand: [
          c('S', 14), c('S', 9),
          c('H', 14), c('H', 13), c('H', 11), c('H', 9), c('H', 5),
          c('D', 8), c('D', 5), c('D', 2),
          c('C', 13), c('C', 7), c('C', 3),
        ],
        dummyHand: [
          c('H', 8), c('H', 7), c('H', 4), c('H', 2),
          c('D', 12), c('D', 11), c('D', 9), c('D', 6), c('D', 4), c('D', 3),
          c('C', 14), c('C', 4), c('C', 2),
        ],
        currentTrick: [{ seat: 'W', card: c('D', 14) }],
        completedTricksCount: 0,
      });

      const res = analyzePlay(view, { includeEndgameSearch: false });
      expect(res.recommendedCard).toEqual(c('D', 3));
      expect(res.ruleTag).toBe('second_hand_cannot_beat');
      expect(res.principleLabel).toBe('Follow Low');
      expect(res.headline).toContain("Can't beat A♦");

      const compQ = comparePlay(view, c('D', 12), res);
      expect(compQ.verdict).toBe('mistake');
      expect(compQ.headline).toContain("Don't throw Q♦ under A♦");
    });
  });

  // =========================================================================
  // 3RD SEAT PRINCIPLES (Third Hand High, Lowest of Equals, Finesses, Void Abort)
  // =========================================================================

  describe('3rd Seat — Third Hand High, Lowest of Equals & Finesses', () => {
    it('8. Third Hand High: defender plays K♠ from K-9-2 on partner 4♠ lead', () => {
      const view = makePlayView({
        contract: { level: 3, strain: 'NT', declarer: 'E', doubled: 'none', vulnerable: false },
        dummySeat: 'W',
        viewerSeat: 'S',
        currentTurn: 'S',
        yourHand: [
          c('S', 13), c('S', 9), c('S', 2),
          c('H', 10), c('H', 6), c('H', 3),
          c('D', 8), c('D', 5), c('D', 2),
          c('C', 9), c('C', 7), c('C', 4),
        ],
        dummyHand: [
          c('S', 7), c('S', 3),
          c('H', 14), c('H', 12), c('H', 5),
          c('D', 14), c('D', 13), c('D', 9),
          c('C', 13), c('C', 11), c('C', 6), c('C', 3),
        ],
        currentTrick: [
          { seat: 'N', card: c('S', 4) },
          { seat: 'W', card: c('S', 6) },
        ],
        completedTricksCount: 1,
      });

      const res = analyzePlay(view, { includeEndgameSearch: false });
      expect(res.recommendedCard).toEqual(c('S', 13));
      expect(res.ruleTag).toBe('third_hand_high');
      expect(res.principleLabel).toBe('3rd Hand High');

      const compLow = comparePlay(view, c('S', 2), res);
      expect(compLow.verdict).toBe('mistake');
      expect(compLow.headline).toContain('Third Hand High');
    });

    it('9. Lowest of Touching Equals in 3rd Seat: plays Q♠ from K-Q-5 and marks K♠ as equivalent', () => {
      const view = makePlayView({
        contract: { level: 3, strain: 'NT', declarer: 'E', doubled: 'none', vulnerable: false },
        dummySeat: 'W',
        viewerSeat: 'S',
        currentTurn: 'S',
        yourHand: [
          c('S', 13), c('S', 12), c('S', 5),
          c('H', 9), c('H', 6), c('H', 3),
          c('D', 8), c('D', 5), c('D', 2),
          c('C', 9), c('C', 7), c('C', 4),
        ],
        dummyHand: [
          c('S', 7), c('S', 3),
          c('H', 14), c('H', 11), c('H', 5),
          c('D', 14), c('D', 13), c('D', 9),
          c('C', 13), c('C', 11), c('C', 6), c('C', 3),
        ],
        currentTrick: [
          { seat: 'N', card: c('S', 4) },
          { seat: 'W', card: c('S', 6) },
        ],
        completedTricksCount: 1,
      });

      const res = analyzePlay(view, { includeEndgameSearch: false });
      expect(res.recommendedCard).toEqual(c('S', 12));
      expect(res.ruleTag).toBe('third_hand_high_lowest_of_equals');
      expect(res.principleLabel).toBe('Lowest of Equals');

      const compK = comparePlay(view, c('S', 13), res);
      expect(compK.verdict).toBe('equivalent');
      expect(compK.explanation).toContain('lowest of touching equals');
    });

    it('10. Declarer 3rd-Seat A-Q Finesse: plays Q♠ (not A♠) when Dummy leads low toward A-Q-5', () => {
      const view = makePlayView({
        contract: { level: 4, strain: 'H', declarer: 'S', doubled: 'none', vulnerable: false },
        dummySeat: 'N',
        viewerSeat: 'S',
        currentTurn: 'S',
        yourHand: [
          c('S', 14), c('S', 12), c('S', 5),
          c('H', 14), c('H', 13), c('H', 11), c('H', 8), c('H', 4),
          c('D', 10), c('D', 6),
          c('C', 9), c('C', 3),
        ],
        dummyHand: [
          c('S', 7), c('S', 4),
          c('H', 12), c('H', 9), c('H', 3),
          c('D', 14), c('D', 5), c('D', 2),
          c('C', 14), c('C', 8), c('C', 4),
        ],
        currentTrick: [
          { seat: 'N', card: c('S', 2) },
          { seat: 'E', card: c('S', 6) },
        ],
        completedTricksCount: 1,
      });

      const res = analyzePlay(view, { includeEndgameSearch: false });
      expect(res.recommendedCard).toEqual(c('S', 12));
      expect(res.ruleTag).toBe('third_hand_finesse_aq');
      expect(res.principleLabel).toBe('A-Q Finesse');

      const compA = comparePlay(view, c('S', 14), res);
      expect(compA.verdict).toBe('mistake');
      expect(compA.headline).toContain('finesse');
    });

    it('11. Declarer 3rd-Seat Deep A-J-10 Finesse: plays 10♠ when Dummy leads low toward A-J-10-3', () => {
      const view = makePlayView({
        contract: { level: 3, strain: 'NT', declarer: 'S', doubled: 'none', vulnerable: false },
        dummySeat: 'N',
        viewerSeat: 'S',
        currentTurn: 'S',
        yourHand: [
          c('S', 14), c('S', 11), c('S', 10), c('S', 3),
          c('H', 14), c('H', 8), c('H', 4),
          c('D', 14), c('D', 6),
          c('C', 14), c('C', 7), c('C', 2),
        ],
        dummyHand: [
          c('S', 5), c('S', 2),
          c('H', 13), c('H', 9), c('H', 3),
          c('D', 13), c('D', 5), c('D', 2),
          c('C', 13), c('C', 8), c('C', 4),
        ],
        currentTrick: [
          { seat: 'N', card: c('S', 4) },
          { seat: 'E', card: c('S', 6) },
        ],
        completedTricksCount: 1,
      });

      const res = analyzePlay(view, { includeEndgameSearch: false });
      expect(res.recommendedCard).toEqual(c('S', 10));
      expect(res.ruleTag).toBe('third_hand_finesse_deep');
      expect(res.principleLabel).toBe('Deep Finesse');
    });

    it('12. Declarer 3rd-Seat K-J-10 Finesse: plays 10♠ against missing Queen', () => {
      const view = makePlayView({
        contract: { level: 3, strain: 'NT', declarer: 'S', doubled: 'none', vulnerable: false },
        dummySeat: 'N',
        viewerSeat: 'S',
        currentTurn: 'S',
        yourHand: [
          c('S', 13), c('S', 11), c('S', 10), c('S', 3),
          c('H', 14), c('H', 8), c('H', 4),
          c('D', 14), c('D', 6),
          c('C', 14), c('C', 7), c('C', 2),
        ],
        dummyHand: [
          c('S', 5), c('S', 2),
          c('H', 13), c('H', 9), c('H', 3),
          c('D', 13), c('D', 5), c('D', 2),
          c('C', 13), c('C', 8), c('C', 4),
        ],
        currentTrick: [
          { seat: 'N', card: c('S', 4) },
          { seat: 'E', card: c('S', 6) },
        ],
        completedTricksCount: 1,
      });

      const res = analyzePlay(view, { includeEndgameSearch: false });
      expect(res.recommendedCard).toEqual(c('S', 10));
      expect(res.ruleTag).toBe('third_hand_finesse_kj');
      expect(res.principleLabel).toBe('K-J Finesse');
    });

    it('13. Void-Aware Finesse Abort: when 2nd seat shows out of Spades, rises with A♠ from A-Q-5 and ducks bare K-5', () => {
      // A-Q-5: East pitched a Club -> West MUST have K♠ -> rise with A♠!
      const aqView = makePlayView({
        contract: { level: 3, strain: 'NT', declarer: 'S', doubled: 'none', vulnerable: false },
        dummySeat: 'N',
        viewerSeat: 'S',
        currentTurn: 'S',
        yourHand: [
          c('S', 14), c('S', 12), c('S', 5),
          c('H', 14), c('H', 8), c('H', 4),
          c('D', 14), c('D', 6),
          c('C', 14), c('C', 7), c('C', 2),
        ],
        dummyHand: [
          c('S', 7), c('S', 4),
          c('H', 13), c('H', 9), c('H', 3),
          c('D', 13), c('D', 5), c('D', 2),
          c('C', 13), c('C', 8), c('C', 4),
        ],
        currentTrick: [
          { seat: 'N', card: c('S', 2) },
          { seat: 'E', card: c('C', 3) }, // 2nd seat void in Spades!
        ],
        completedTricksCount: 1,
      });

      const aqRes = analyzePlay(aqView, { includeEndgameSearch: false });
      expect(aqRes.recommendedCard).toEqual(c('S', 14));

      // K-5: East pitched a Club -> West MUST have A♠ -> duck 5♠ instead of sacrificing K♠!
      const kxView = makePlayView({
        ...aqView,
        yourHand: [
          c('S', 13), c('S', 5),
          c('H', 14), c('H', 8), c('H', 4),
          c('D', 14), c('D', 6), c('D', 3),
          c('C', 14), c('C', 7), c('C', 2),
        ],
        legalCards: [c('S', 13), c('S', 5)],
      });

      const kxRes = analyzePlay(kxView, { includeEndgameSearch: false });
      expect(kxRes.recommendedCard).toEqual(c('S', 5));
      expect(kxRes.ruleTag).toBe('third_hand_avoid_sacrifice_into_void');

      const compK = comparePlay(kxView, c('S', 13), kxRes);
      expect(compK.verdict).toBe('blunder');
    });

    it('14. Defender 3rd-Hand Finesse Against Dummy: plays J♠ from A-J-4 over Dummy Q-7-3', () => {
      const view = makePlayView({
        contract: { level: 3, strain: 'NT', declarer: 'E', doubled: 'none', vulnerable: false },
        dummySeat: 'W',
        viewerSeat: 'S',
        currentTurn: 'S',
        yourHand: [
          c('S', 14), c('S', 11), c('S', 4),
          c('H', 9), c('H', 6), c('H', 3),
          c('D', 8), c('D', 5), c('D', 2),
          c('C', 9), c('C', 7), c('C', 4),
        ],
        dummyHand: [
          c('S', 12), c('S', 7), // Dummy played 3♠ and still holds Q-7!
          c('H', 14), c('H', 11), c('H', 5),
          c('D', 14), c('D', 13), c('D', 9),
          c('C', 13), c('C', 11), c('C', 6),
        ],
        currentTrick: [
          { seat: 'N', card: c('S', 5) },
          { seat: 'W', card: c('S', 3) },
        ],
        completedTricksCount: 1,
      });

      const res = analyzePlay(view, { includeEndgameSearch: false });
      expect(res.recommendedCard).toEqual(c('S', 11));
      expect(res.ruleTag).toBe('third_hand_finesse_against_dummy');
      expect(res.principleLabel).toBe('3rd-Hand Finesse');
    });

    it('15. Defender NT Doubleton Unblock: plays A♠ from A-4 under Partner K♠ in NT', () => {
      const view = makePlayView({
        contract: { level: 3, strain: 'NT', declarer: 'E', doubled: 'none', vulnerable: false },
        dummySeat: 'W',
        viewerSeat: 'S',
        currentTurn: 'S',
        yourHand: [
          c('S', 14), c('S', 4),
          c('H', 9), c('H', 6), c('H', 3),
          c('D', 8), c('D', 5), c('D', 2),
          c('C', 9), c('C', 7), c('C', 4), c('C', 2),
        ],
        dummyHand: [
          c('S', 7), c('S', 3),
          c('H', 14), c('H', 12), c('H', 5),
          c('D', 14), c('D', 13), c('D', 9),
          c('C', 13), c('C', 11), c('C', 6),
        ],
        currentTrick: [
          { seat: 'N', card: c('S', 13) },
          { seat: 'W', card: c('S', 2) },
        ],
        completedTricksCount: 1,
      });

      const res = analyzePlay(view, { includeEndgameSearch: false });
      expect(res.recommendedCard).toEqual(c('S', 14));
      expect(res.ruleTag).toBe('third_hand_defender_unblock');
      expect(res.principleLabel).toBe('NT Unblock');
    });

    it('16. Letting Partner Honor Finesse Ride: ducks under Dummy Q♠ when 2nd seat plays low', () => {
      const view = makePlayView({
        contract: { level: 3, strain: 'NT', declarer: 'S', doubled: 'none', vulnerable: false },
        dummySeat: 'N',
        viewerSeat: 'S',
        currentTurn: 'S',
        yourHand: [
          c('S', 14), c('S', 10), c('S', 3),
          c('H', 14), c('H', 8), c('H', 4),
          c('D', 14), c('D', 6),
          c('C', 14), c('C', 7), c('C', 2),
        ],
        dummyHand: [
          c('S', 11), c('S', 4),
          c('H', 13), c('H', 9), c('H', 3),
          c('D', 13), c('D', 5), c('D', 2),
          c('C', 13), c('C', 8), c('C', 4),
        ],
        currentTrick: [
          { seat: 'N', card: c('S', 12) },
          { seat: 'E', card: c('S', 5) },
        ],
        completedTricksCount: 1,
      });

      const res = analyzePlay(view, { includeEndgameSearch: false });
      expect(res.recommendedCard).toEqual(c('S', 3));
      expect(res.ruleTag).toBe('third_hand_let_finesse_ride');

      const compA = comparePlay(view, c('S', 14), res);
      expect(compA.verdict).toBe('mistake');
      expect(compA.headline).toContain("Partner's winning card");
    });
  });

  // =========================================================================
  // 4TH SEAT PRINCIPLES
  // =========================================================================

  describe('4th Seat — Cheap Wins & Ducking Partner Winners', () => {
    it('17. 4th Hand Wins Cheaply (lowest of equals): plays J♥ over 10♥ from A-Q-J-4 and flags A♥/4♥', () => {
      const view = makePlayView({
        contract: { level: 4, strain: 'S', declarer: 'S', doubled: 'none', vulnerable: false },
        dummySeat: 'N',
        viewerSeat: 'S',
        currentTurn: 'S',
        yourHand: [
          c('S', 14), c('S', 13), c('S', 9), c('S', 5),
          c('H', 14), c('H', 12), c('H', 11), c('H', 4),
          c('D', 10), c('D', 6),
          c('C', 8), c('C', 3),
        ],
        currentTrick: [
          { seat: 'W', card: c('H', 6) },
          { seat: 'N', card: c('H', 2) },
          { seat: 'E', card: c('H', 10) },
        ],
        completedTricksCount: 1,
      });

      const res = analyzePlay(view, { includeEndgameSearch: false });
      expect(res.recommendedCard).toEqual(c('H', 11));
      expect(res.ruleTag).toBe('fourth_hand_win_cheaply');

      expect(comparePlay(view, c('H', 4), res).verdict).toBe('blunder');
      expect(comparePlay(view, c('H', 14), res).verdict).toBe('suboptimal');
      expect(comparePlay(view, c('H', 12), res).verdict).toBe('equivalent');
    });

    it('18. 4th Hand Ducks Partner Winner: plays low under Dummy winning K♥', () => {
      const view = makePlayView({
        contract: { level: 4, strain: 'S', declarer: 'S', doubled: 'none', vulnerable: false },
        dummySeat: 'N',
        viewerSeat: 'S',
        currentTurn: 'S',
        yourHand: [
          c('S', 14), c('S', 13), c('S', 9), c('S', 5),
          c('H', 14), c('H', 7), c('H', 4),
          c('D', 10), c('D', 6),
          c('C', 8), c('C', 3),
        ],
        currentTrick: [
          { seat: 'W', card: c('H', 5) },
          { seat: 'N', card: c('H', 13) },
          { seat: 'E', card: c('H', 8) },
        ],
        completedTricksCount: 1,
      });

      const res = analyzePlay(view, { includeEndgameSearch: false });
      expect(res.recommendedCard).toEqual(c('H', 4));
      expect(res.ruleTag).toBe('fourth_hand_duck_partner_winning');
      expect(comparePlay(view, c('H', 14), res).verdict).toBe('mistake');
    });
  });

  // =========================================================================
  // DECLARER LEADS, FINESSE RADAR, UNBLOCKING & TRUMP MANAGEMENT
  // =========================================================================

  describe('Declarer Leads — Short-Hand Ruffs, Trumps, Finesses & Unblocking', () => {
    it('19. Short-Hand Ruff Before Drawing Trumps: leads Heart loser toward Dummy void', () => {
      const view = makePlayView({
        contract: { level: 4, strain: 'S', declarer: 'S', doubled: 'none', vulnerable: false },
        dummySeat: 'N',
        viewerSeat: 'S',
        currentTurn: 'S',
        yourHand: [
          c('S', 14), c('S', 13), c('S', 12), c('S', 8), c('S', 4),
          c('H', 9), c('H', 5), c('H', 3),
          c('D', 14), c('D', 7),
          c('C', 14), c('C', 6),
        ],
        dummyHand: [
          c('S', 10), c('S', 6), c('S', 2),
          // Void in Hearts!
          c('D', 13), c('D', 9), c('D', 5), c('D', 2),
          c('C', 13), c('C', 9), c('C', 7), c('C', 4), c('C', 2),
        ],
        currentTrick: [],
        completedTricksCount: 1,
      });

      const res = analyzePlay(view, { includeEndgameSearch: false });
      expect(res.recommendedCard).toEqual(c('H', 3));
      expect(res.ruleTag).toBe('declarer_short_hand_ruff');
      expect(res.principleLabel).toBe('Short-Hand Ruff');
    });

    it('20. Draw Trumps when opponents hold trumps and no short-hand ruff exists', () => {
      const view = makePlayView({
        contract: { level: 4, strain: 'S', declarer: 'S', doubled: 'none', vulnerable: false },
        dummySeat: 'N',
        viewerSeat: 'S',
        currentTurn: 'S',
        yourHand: [
          c('S', 14), c('S', 13), c('S', 11), c('S', 8), c('S', 4),
          c('H', 14), c('H', 7), c('H', 3),
          c('D', 13), c('D', 6),
          c('C', 10), c('C', 5),
        ],
        dummyHand: [
          c('S', 9), c('S', 6), c('S', 2),
          c('H', 13), c('H', 9), c('H', 4),
          c('D', 14), c('D', 8), c('D', 3),
          c('C', 14), c('C', 7), c('C', 2),
        ],
        currentTrick: [],
        completedTricksCount: 1,
      });

      const res = analyzePlay(view, { includeEndgameSearch: false });
      expect(res.recommendedCard).toEqual(c('S', 14));
      expect(res.ruleTag).toBe('declarer_draw_trumps_master');
      expect(res.planSummary.opponentsTrumpsOut).toBe(5);
    });

    it('21. Lead Low Toward Tenace (A-Q) & Finesse Radar: leads low from Dummy toward South A-Q-5', () => {
      const view = makePlayView({
        contract: { level: 3, strain: 'NT', declarer: 'S', doubled: 'none', vulnerable: false },
        dummySeat: 'N',
        viewerSeat: 'S',
        currentTurn: 'N',
        yourHand: [
          c('S', 14), c('S', 12), c('S', 5),
          c('H', 9), c('H', 7), c('H', 4),
          c('D', 8), c('D', 6), c('D', 3),
          c('C', 9), c('C', 5), c('C', 2),
        ],
        dummyHand: [
          c('S', 7), c('S', 4), c('S', 2),
          c('H', 8), c('H', 5), c('H', 2),
          c('D', 9), c('D', 5), c('D', 2),
          c('C', 8), c('C', 6), c('C', 3),
        ],
        currentTrick: [],
        completedTricksCount: 1,
      });

      const plan = buildPlayPlanSummary(view);
      expect(plan.finesseOpportunities.some((f) => f.suit === 'S' && f.pattern === 'A-Q finesse')).toBe(true);

      const res = analyzePlay(view, { includeEndgameSearch: false });
      expect(res.recommendedCard).toEqual(c('S', 2));
      expect(res.ruleTag).toBe('declarer_lead_toward_tenace');
      expect(res.principleLabel).toBe('Finesse Toward Tenace');
    });

    it('22. Cross to Dummy to Lead Toward A-Q instead of cashing bare A♠', () => {
      const view = makePlayView({
        contract: { level: 3, strain: 'NT', declarer: 'S', doubled: 'none', vulnerable: false },
        dummySeat: 'N',
        viewerSeat: 'S',
        currentTurn: 'S',
        yourHand: [
          c('S', 14), c('S', 12), c('S', 5),
          c('H', 6), c('H', 4), c('H', 2),
          c('D', 9), c('D', 6), c('D', 3),
          c('C', 8), c('C', 5), c('C', 2),
        ],
        dummyHand: [
          c('S', 7), c('S', 4), c('S', 2),
          c('H', 14), c('H', 13), c('H', 5), // Entry in Hearts!
          c('D', 8), c('D', 5), c('D', 2),
          c('C', 9), c('C', 6), c('C', 3),
        ],
        currentTrick: [],
        completedTricksCount: 1,
      });

      const res = analyzePlay(view, { includeEndgameSearch: false });
      expect(res.recommendedCard).toEqual(c('H', 2));
      expect(res.ruleTag).toBe('declarer_cross_for_finesse');
      expect(comparePlay(view, c('S', 14), res).verdict).toBe('mistake');
    });

    it('23. Unblock Shorter Hand First: cashes K♠ from K-Q opposite A-J-10-9-2', () => {
      const view = makePlayView({
        contract: { level: 3, strain: 'NT', declarer: 'S', doubled: 'none', vulnerable: false },
        dummySeat: 'N',
        viewerSeat: 'S',
        currentTurn: 'S',
        yourHand: [
          c('S', 13), c('S', 12),
          c('H', 7), c('H', 5), c('H', 2),
          c('D', 8), c('D', 6), c('D', 3),
          c('C', 9), c('C', 5), c('C', 3), c('C', 2),
        ],
        dummyHand: [
          c('S', 14), c('S', 11), c('S', 10), c('S', 9), c('S', 2),
          c('H', 9), c('H', 6), c('H', 3),
          c('D', 7), c('D', 4),
          c('C', 8), c('C', 4),
        ],
        currentTrick: [],
        completedTricksCount: 1,
      });

      const res = analyzePlay(view, { includeEndgameSearch: false });
      expect(res.recommendedCard).toEqual(c('S', 13));
      expect(res.ruleTag).toBe('declarer_unblock_shorter_hand');
    });
  });

  // =========================================================================
  // DEFENDER LEADS & VOID PLAY
  // =========================================================================

  describe('Defender Opening Leads & Void Play', () => {
    it('24. Defender Opening Lead — Top of 3-card honor sequence (K-Q-J-5 -> K♠) and flags unsupported Ace', () => {
      const view = makePlayView({
        contract: { level: 4, strain: 'H', declarer: 'W', doubled: 'none', vulnerable: false },
        dummySeat: 'E',
        dummyHand: null,
        dummyRevealed: false,
        viewerSeat: 'S',
        currentTurn: 'S',
        yourHand: [
          c('S', 13), c('S', 12), c('S', 11), c('S', 5),
          c('H', 8), c('H', 4),
          c('D', 14), c('D', 7), c('D', 3), // Unsupported Ace in Diamonds!
          c('C', 10), c('C', 6), c('C', 4), c('C', 2),
        ],
        currentTrick: [],
        completedTricksCount: 0,
      });

      const res = analyzePlay(view, { includeEndgameSearch: false });
      expect(res.recommendedCard).toEqual(c('S', 13));
      expect(res.ruleTag).toBe('defender_lead_honor_sequence');
      expect(res.principleLabel).toBe('Top of Sequence');

      const compAce = comparePlay(view, c('D', 14), res);
      expect(compAce.verdict).toBe('mistake');
      expect(compAce.headline).toContain('unsupported Ace');
    });

    it('25. Defender Opening Lead — Partner Bid Suit', () => {
      const view = makePlayView({
        contract: { level: 4, strain: 'H', declarer: 'W', doubled: 'none', vulnerable: false },
        dummySeat: 'E',
        dummyHand: null,
        dummyRevealed: false,
        viewerSeat: 'S',
        currentTurn: 'S',
        auction: [
          { seat: 'W', bid: '1H' },
          { seat: 'N', bid: '2C' },
          { seat: 'E', bid: '4H' },
          { seat: 'S', bid: 'P' },
          { seat: 'W', bid: 'P' },
          { seat: 'N', bid: 'P' },
        ],
        yourHand: [
          c('S', 10), c('S', 8), c('S', 5), c('S', 2),
          c('H', 7), c('H', 4),
          c('D', 12), c('D', 9), c('D', 6), c('D', 3),
          c('C', 9), c('C', 6), c('C', 3),
        ],
        currentTrick: [],
        completedTricksCount: 0,
      });

      const res = analyzePlay(view, { includeEndgameSearch: false });
      expect(res.recommendedCard!.suit).toBe('C');
      expect(res.ruleTag).toBe('defender_lead_partner_bid_suit');
      expect(res.planSummary.partnerBidSuit).toBe('C');
    });

    it('26. Defender Opening Lead in NT — 4th-best from longest unbid suit', () => {
      const view = makePlayView({
        contract: { level: 3, strain: 'NT', declarer: 'W', doubled: 'none', vulnerable: false },
        dummySeat: 'E',
        dummyHand: null,
        dummyRevealed: false,
        viewerSeat: 'S',
        currentTurn: 'S',
        yourHand: [
          c('S', 13), c('S', 11), c('S', 8), c('S', 5), c('S', 2),
          c('H', 9), c('H', 6), c('H', 3),
          c('D', 10), c('D', 7), c('D', 4),
          c('C', 8), c('C', 3),
        ],
        currentTrick: [],
        completedTricksCount: 0,
      });

      const res = analyzePlay(view, { includeEndgameSearch: false });
      expect(res.recommendedCard).toEqual(c('S', 5));
      expect(res.ruleTag).toBe('defender_lead_fourth_best');
      expect(res.principleLabel).toBe('4th-Best Lead');
    });

    it('27. Void Play — Never Ruffs Partner Winner & Discards Loser (protects masters)', () => {
      const view = makePlayView({
        contract: { level: 4, strain: 'S', declarer: 'S', doubled: 'none', vulnerable: false },
        dummySeat: 'N',
        viewerSeat: 'S',
        currentTurn: 'S',
        yourHand: [
          c('S', 12), c('S', 6),
          c('C', 14), c('C', 4), c('C', 2),
          c('H', 9), c('H', 3),
        ],
        currentTrick: [
          { seat: 'W', card: c('D', 6) },
          { seat: 'N', card: c('D', 14) }, // Partner already winning with A♦!
          { seat: 'E', card: c('D', 9) },
        ],
        completedTricksCount: 4,
      });

      const res = analyzePlay(view, { includeEndgameSearch: false });
      expect(res.recommendedCard!.suit).not.toBe('S');
      expect(res.recommendedCard!.rank).toBeLessThan(14);
      expect(res.ruleTag).toBe('void_partner_winning_discard');

      expect(comparePlay(view, c('S', 6), res).verdict).toBe('mistake');
      expect(comparePlay(view, c('C', 14), res).verdict).toBe('blunder');
    });

    it('28. Void Play — Ruffs Cheaply in Short Hand & Overruffs Cheaply', () => {
      const ruffView = makePlayView({
        contract: { level: 4, strain: 'S', declarer: 'S', doubled: 'none', vulnerable: false },
        dummySeat: 'N',
        viewerSeat: 'S',
        currentTurn: 'S',
        yourHand: [c('S', 12), c('S', 6), c('C', 8), c('C', 4)],
        dummyHand: [c('S', 14), c('S', 13), c('S', 9), c('H', 5)],
        currentTrick: [
          { seat: 'W', card: c('D', 13) },
          { seat: 'N', card: c('D', 3) },
          { seat: 'E', card: c('D', 7) },
        ],
        completedTricksCount: 4,
      });

      const ruffRes = analyzePlay(ruffView, { includeEndgameSearch: false });
      expect(ruffRes.recommendedCard).toEqual(c('S', 6));
      expect(ruffRes.ruleTag).toBe('void_short_hand_ruff');
      expect(comparePlay(ruffView, c('C', 4), ruffRes).verdict).toBe('mistake');

      const overruffView = makePlayView({
        ...ruffView,
        currentTrick: [
          { seat: 'W', card: c('D', 13) },
          { seat: 'N', card: c('D', 3) },
          { seat: 'E', card: c('S', 8) }, // East trumped with 8♠
        ],
      });
      const overRes = analyzePlay(overruffView, { includeEndgameSearch: false });
      expect(overRes.recommendedCard).toEqual(c('S', 12));
      expect(overRes.ruleTag).toBe('void_overruff');
    });
  });

  // =========================================================================
  // ENDGAME MINIMAX SEARCH (TRICKS 7–13) & QUANTITATIVE COMPARISON
  // =========================================================================

  describe('Endgame Minimax Search & Quantitative Grading (Tricks 7–13)', () => {
    it('29. Populates quantitative endgameSummary in late tricks and grades trick-losing plays', () => {
      // 3 tricks remaining (Trick 11): South is on lead in 3NT needing 2 more of 3 remaining tricks.
      // South has A♠, 2♥, 2♣; Dummy has K♠, A♥, 3♣ -> cashing A♠ (or leading 2♥ to A♥) wins tricks,
      // while leading 2♣ lets opponents win Clubs!
      const southHand = [c('S', 14), c('H', 2), c('C', 2)];
      const northHand = [c('S', 13), c('H', 14), c('C', 3)];
      const completed = makeDistinctCompletedTricksForEndgame(
        [...southHand, ...northHand],
        10,
      );
      const view = makePlayView({
        contract: { level: 3, strain: 'NT', declarer: 'S', doubled: 'none', vulnerable: false },
        dummySeat: 'N',
        viewerSeat: 'S',
        currentTurn: 'S',
        nsTricks: 7,
        ewTricks: 3,
        completedTricks: completed,
        completedTricksCount: 10,
        yourHand: southHand,
        dummyHand: northHand,
        cardCounts: { N: 3, E: 3, S: 3, W: 3 },
        currentTrick: [],
      });

      const res = analyzePlay(view, { includeEndgameSearch: true });
      expect(res.endgameSummary).not.toBeNull();
      expect(res.endgameSummary!.worldsSolved).toBeGreaterThanOrEqual(1);
      expect(res.endgameSummary!.remainingTricks).toBe(3);
      expect(res.recommendedCard).not.toEqual(c('C', 2));
      expect(['exact_search', 'monte_carlo_search']).toContain(res.confidence);

      // Compare a clearly losing play (2♣) vs optimal
      const compClub = comparePlay(view, c('C', 2), res);
      expect(compClub.trickDelta).toBeDefined();
      expect(compClub.trickDelta!).toBeLessThan(0);
      expect(['suboptimal', 'mistake', 'blunder']).toContain(compClub.verdict);
    });
  });

  // =========================================================================
  // LEVEL SCOPING, LEVEL 1 LIVE VOIDS & FAIR-INFORMATION INVARIANTS
  // =========================================================================

  describe('Level Scoping, Waiting State & Fair-Information Invariants', () => {
    it('30. Level 1 live suit counts surface opponent voids in PlayPlanSummary and forbid HCP/bidding terms', () => {
      const view = makePlayView({
        level: 1,
        contract: { level: 3, strain: 'S', declarer: 'S', doubled: 'none', vulnerable: false },
        factSheets: {
          N: makeSheet({ S: 4, H: 3, D: 3, C: 3 }, null, { S: 2, H: 1, D: 1, C: 1 }),
          E: makeSheet({ S: 2, H: 4, D: 3, C: 4 }, null, { S: 1, H: 2, D: 1, C: 1 }),
          S: makeSheet({ S: 5, H: 3, D: 3, C: 2 }, null, { S: 3, H: 2, D: 1, C: 1 }),
          W: makeSheet({ S: 2, H: 3, D: 4, C: 4 }, null, { S: 1, H: 0, D: 2, C: 2 }),
        },
        currentTrick: [],
        completedTricksCount: 2,
      });

      const res = analyzePlay(view, { includeEndgameSearch: false });
      expect(res.planSummary.knownVoids.some((v) => v.seat === 'W' && v.suit === 'H')).toBe(true);
      expect(res.forbiddenConcepts).toContain('HCP');
      expect(res.forbiddenConcepts).toContain('Blackwood');
    });

    it('31. Waiting turn returns non-acting summary cleanly without throwing', () => {
      const view = makePlayView({
        canAct: false,
        currentTurn: 'W',
        legalCards: [],
        currentTrick: [],
      });

      const res = analyzePlay(view);
      expect(res.canAct).toBe(false);
      expect(res.recommendedCard).toBeNull();
      expect(res.confidence).toBe('waiting');
      expect(res.headline).toContain('Waiting for West');
    });

    it('32. Strict Fair-Information & Legality Invariant across full simulated deals (Levels 1, 5, 10)', () => {
      for (const level of [1, 5, 10] as const) {
        let state = createGame({ mode: 'bidding', level, seed: 700 + level });

        // Run auction with baselineBot
        let guard = 0;
        while (
          (state.phase === 'bidding' || state.phase === 'choose_strain') &&
          guard < 80
        ) {
          guard++;
          const seat = state.currentTurn;
          const v = sanitizeViewForSeat(state, seat);
          if (state.phase === 'bidding') {
            state = applyBid(state, seat, baselineBot.chooseBid(v));
          } else {
            state = applyChooseStrain(state, seat, baselineBot.chooseStrain(v));
          }
        }

        // Play all 52 cards and verify analyzePlay at every turn!
        let plays = 0;
        while (state.phase === 'playing' && plays < 52) {
          plays++;
          const actor = controllerOf(state.currentTurn, state.contract);
          const v = sanitizeViewForSeat(state, actor);
          expect(v.allHands).toBeNull();

          const analysis = analyzePlay(v, {
            includeEndgameSearch: v.completedTricksCount >= 9,
            endgameOptions: { maxWorlds: 8, softTimeMs: 25, hardTimeMs: 45 },
          });
          expect(analysis.canAct).toBe(true);
          expect(analysis.recommendedCard).not.toBeNull();
          expect(
            v.legalCards.some((lc) => cardEquals(lc, analysis.recommendedCard!)),
          ).toBe(true);
          expect(analysis.allowedCardsInFacts).toContain(
            formatCardLabel(analysis.recommendedCard!),
          );
          // Every alternative card must also be strictly legal
          for (const alt of analysis.alternativeCards) {
            expect(v.legalCards.some((lc) => cardEquals(lc, alt))).toBe(true);
            const comp = comparePlay(v, alt, analysis);
            expect(comp.verdict).not.toBe('illegal');
          }

          state = applyPlayCard(state, actor, analysis.recommendedCard!);
        }

        expect(state.phase).toBe('scored');
      }
    });
  });
});
