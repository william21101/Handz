import { describe, expect, it, vi } from 'vitest';
import {
  analyzePlay,
  formatCardLabel,
  type Card,
  type Rank,
  type SanitizedGameView,
  type Suit,
} from '@handz/shared';
import {
  PlayCoachService,
  extractCardMentionFromQuestion,
  validateGroundedPlayNarration,
} from '../playCoach.js';
import { createServer } from '../index.js';

function c(suit: Suit, rank: Rank): Card {
  return { suit, rank };
}

function makeSecondHandView(): SanitizedGameView {
  return {
    viewerSeat: 'S',
    yourHand: [
      c('S', 13), c('S', 8), c('S', 3),
      c('H', 9), c('H', 5),
      c('D', 12), c('D', 7), c('D', 4),
      c('C', 11), c('C', 6), c('C', 2),
    ],
    dummySeat: 'E',
    dummyHand: [
      c('S', 14), c('S', 10), c('S', 5),
      c('H', 14), c('H', 12), c('H', 6),
      c('D', 8), c('D', 3),
      c('C', 9), c('C', 5), c('C', 4),
    ],
    allHands: null,
    cardCounts: { N: 11, E: 11, S: 11, W: 10 },
    factSheets: null,
    factSheetsFlipped: false,
    legalCards: [c('S', 13), c('S', 8), c('S', 3)],
    legalBids: [],
    canAct: true,
    canClaimRemaining: false,
    activeControlSeat: 'S',
    contract: {
      level: 3,
      strain: 'NT',
      declarer: 'W',
      doubled: 'none',
      vulnerable: false,
    },
    auction: [],
    highestBid: null,
    currentTurn: 'S',
    currentTrick: [{ seat: 'W', card: c('S', 4) }],
    lastTrick: null,
    completedTricks: [],
    completedTricksCount: 2,
    dummyRevealed: true,
    nsTricks: 1,
    ewTricks: 1,
    score: null,
    mode: 'bidding',
    level: 10,
    vulnerability: 'none',
    phase: 'playing',
    dealer: 'N',
    dealNumber: 1,
    seed: 42,
  };
}

describe('PlayCoachService & /api/analyze-play guardrails', () => {
  it('accepts valid grounded Gemini narration and serves subsequent identical requests from cache', async () => {
    const view = makeSecondHandView();
    const expectedAnalysis = analyzePlay(view);
    const recLabel = formatCardLabel(expectedAnalysis.recommendedCard!);

    const generateNarration = vi.fn(async () =>
      JSON.stringify({
        headline: `Play ${recLabel} — Second Hand Low protects K♠.`,
        explanation: `Defending in 2nd seat against 4♠, follow low with ${recLabel} so K♠ stays guarded over Dummy's A♠.`,
        keyPoints: [
          'Second hand low preserves K♠.',
          'Give Partner standard count in Spades.',
        ],
      }),
    );

    const service = new PlayCoachService({
      narratorClient: { generateNarration },
      dailyMaxRequests: 10,
    });

    const first = await service.analyze({ view });
    expect(first.source).toBe('gemini_grounded');
    expect(first.cached).toBe(false);
    expect(first.narration.headline).toContain(recLabel);
    expect(generateNarration).toHaveBeenCalledTimes(1);

    const second = await service.analyze({ view });
    expect(second.source).toBe('gemini_grounded');
    expect(second.cached).toBe(true);
    expect(generateNarration).toHaveBeenCalledTimes(1);
  });

  it('rejects hallucinated cards not in visible hands/tricks and falls back cleanly to deterministic engine', async () => {
    const view = makeSecondHandView();
    const expectedAnalysis = analyzePlay(view);
    const recLabel = formatCardLabel(expectedAnalysis.recommendedCard!);
    const onFallback = vi.fn();

    // A♦ is NOT in South's hand, Dummy's hand, or trick history!
    const generateNarration = vi.fn(async () =>
      JSON.stringify({
        headline: `Play ${recLabel} — Second Hand Low.`,
        explanation: `Play ${recLabel} because Partner holds the A♦ and will win later.`,
        keyPoints: ['Preserve your K♠.'],
      }),
    );

    const service = new PlayCoachService({
      narratorClient: { generateNarration },
      onFallback,
    });

    const res = await service.analyze({ view });
    expect(res.source).toBe('engine_fallback');
    expect(onFallback).toHaveBeenCalledWith(
      expect.stringContaining('hallucinated_card: A♦'),
    );
    expect(res.narration.explanation).not.toContain('A♦');
  });

  it('rejects forbidden concepts (ruff in NT, Fact Sheet at Level 10) and wrong card headlines', () => {
    const view = makeSecondHandView();
    const analysis = analyzePlay(view);
    const recLabel = formatCardLabel(analysis.recommendedCard!);

    // 1. Mentions "ruff" in No Trump
    const ntRes = validateGroundedPlayNarration(
      {
        headline: `Play ${recLabel} to stay safe.`,
        explanation: `Play ${recLabel} so you can ruff Spades later.`,
        keyPoints: ['Follow low.'],
      },
      analysis,
      { hasComparison: false, hasQuestion: false },
    );
    expect(ntRes.valid).toBe(false);
    expect(ntRes.reason).toContain('forbidden_concept_mentioned');

    // 2. Mentions "Fact Sheet" at Level 10
    const l10Res = validateGroundedPlayNarration(
      {
        headline: `Play ${recLabel}.`,
        explanation: `Check the Fact Sheet and follow with ${recLabel}.`,
        keyPoints: ['Follow low.'],
      },
      analysis,
      { hasComparison: false, hasQuestion: false },
    );
    expect(l10Res.valid).toBe(false);
    expect(l10Res.reason).toContain('forbidden_concept_mentioned');

    // 3. Recommends wrong card K♠ in headline
    const wrongCardRes = validateGroundedPlayNarration(
      {
        headline: 'Play K♠ right now!',
        explanation: `Actually ${recLabel} is also okay.`,
        keyPoints: ['Follow suit.'],
      },
      analysis,
      { hasComparison: false, hasQuestion: false },
    );
    expect(wrongCardRes.valid).toBe(false);
    expect(wrongCardRes.reason).toContain('headline_contradicts_recommended_card');
  });

  it('falls back gracefully on timeout, invalid JSON, or daily quota cap', async () => {
    const view = makeSecondHandView();
    const onFallback = vi.fn();

    const slowService = new PlayCoachService({
      timeoutMs: 25,
      narratorClient: {
        generateNarration: () =>
          new Promise((resolve) => setTimeout(() => resolve('{}'), 200)),
      },
      onFallback,
    });
    const timedOut = await slowService.analyze({ view });
    expect(timedOut.source).toBe('engine_fallback');
    expect(onFallback).toHaveBeenCalled();

    const cappedService = new PlayCoachService({
      dailyMaxRequests: 0,
      narratorClient: {
        generateNarration: vi.fn(async () => '{}'),
      },
    });
    const capped = await cappedService.analyze({ view });
    expect(capped.source).toBe('engine');
    expect(capped.analysis.recommendedCard).toEqual(c('S', 3));
  });

  it('extracts card mentions from natural-language questions and compares deterministically when Gemini is disabled', async () => {
    const view = makeSecondHandView();
    expect(extractCardMentionFromQuestion('Why not K♠?', view)).toEqual(c('S', 13));
    expect(extractCardMentionFromQuestion('Should I play the king of spades?', view)).toEqual(c('S', 13));
    expect(extractCardMentionFromQuestion('what about the king?', view)).toEqual(c('S', 13));

    const service = new PlayCoachService({ apiKey: '' });
    const res = await service.analyze({
      view,
      question: 'Why not K♠?',
    });
    expect(res.source).toBe('engine');
    expect(res.comparison?.candidateCard).toEqual(c('S', 13));
    expect(res.comparison?.verdict).toBe('mistake');
    expect(res.narration.answerToQuestion).toContain('Second Hand Low');
  });

  it('exposes POST /api/analyze-play with phase validation and rate limiting', async () => {
    const server = await createServer({
      logger: false,
      playCoach: { apiKey: '' },
      rateLimit: { analyzeBidMax: 2, analyzeBidWindowMs: 60_000 },
    });

    try {
      const view = makeSecondHandView();

      // Valid playing-phase request -> 200
      const okRes = await server.fastify.inject({
        method: 'POST',
        url: '/api/analyze-play',
        payload: { view, candidateCard: c('S', 13) },
      });
      expect(okRes.statusCode).toBe(200);
      const body = okRes.json();
      expect(body.analysis.recommendedCard).toEqual(c('S', 3));
      expect(body.comparison.verdict).toBe('mistake');

      // Non-playing phase -> 400
      const badPhase = await server.fastify.inject({
        method: 'POST',
        url: '/api/analyze-play',
        payload: { view: { ...view, phase: 'bidding' } },
      });
      expect(badPhase.statusCode).toBe(400);
      expect(badPhase.json().error).toBe('PLAYING_PHASE_REQUIRED');

      // 3rd request hits rate limiter -> 429
      const limited = await server.fastify.inject({
        method: 'POST',
        url: '/api/analyze-play',
        payload: { view },
      });
      expect(limited.statusCode).toBe(429);
    } finally {
      await server.close();
    }
  });
});
