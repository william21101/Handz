import { describe, expect, it, vi } from 'vitest';
import {
  applyBid,
  createGame,
  RANKS,
  sanitizeViewForSeat,
  SUITS,
  type BidCall,
  type Card,
  type HandzLevel,
  type Rank,
  type SanitizedGameView,
  type Seat,
  type Suit,
} from '@handz/shared';
import {
  BiddingCoachService,
  validateGroundedNarration,
  type CoachNarratorClient,
} from '../biddingCoach.js';
import { createServer } from '../index.js';

const CHAR_TO_RANK: Record<string, Rank> = {
  A: 14,
  K: 13,
  Q: 12,
  J: 11,
  T: 10,
  '9': 9,
  '8': 8,
  '7': 7,
  '6': 6,
  '5': 5,
  '4': 4,
  '3': 3,
  '2': 2,
};

function parseHand(spec: string): Card[] {
  const cards: Card[] = [];
  for (const part of spec.trim().split(/\s+/)) {
    const suit = part[0] as Suit;
    for (let i = 1; i < part.length; i++) {
      cards.push({ suit, rank: CHAR_TO_RANK[part[i]!]! });
    }
  }
  return cards;
}

function buildHands(partial: Partial<Record<Seat, string>>): Record<Seat, Card[]> {
  const used = new Set<string>();
  const hands: Partial<Record<Seat, Card[]>> = {};
  for (const seat of ['N', 'E', 'S', 'W'] as const) {
    if (partial[seat]) {
      const parsed = parseHand(partial[seat]!);
      for (const c of parsed) used.add(`${c.suit}${c.rank}`);
      hands[seat] = parsed;
    }
  }
  const deck: Card[] = [];
  for (const suit of SUITS) {
    for (const rank of RANKS) {
      if (!used.has(`${suit}${rank}`)) deck.push({ suit, rank });
    }
  }
  let idx = 0;
  for (const seat of ['N', 'E', 'S', 'W'] as const) {
    if (!hands[seat]) {
      hands[seat] = deck.slice(idx, idx + 13);
      idx += 13;
    }
  }
  return hands as Record<Seat, Card[]>;
}

function makeView(
  level: HandzLevel,
  hands: Partial<Record<Seat, string>>,
  auction: BidCall[] = [],
  dealer: Seat = 'S',
): SanitizedGameView {
  let state = createGame({
    mode: 'bidding',
    level,
    dealer,
    hands: buildHands(hands),
  });
  for (const call of auction) {
    state = applyBid(state, state.currentTurn, call);
  }
  return sanitizeViewForSeat(state, state.currentTurn);
}

const LEVEL5_4S_VIEW = makeView(5, {
  S: 'SAKQ4 HKQ3 D964 C852', // 14 HCP, 4S
  N: 'SJ972 HAJ5 DKQ2 C964', // 11 HCP, 4S -> 25 combined, 8S -> 4S!
});

const LEVEL2_OPEN1_VIEW = makeView(2, {
  S: 'SAKJ92 HQT4 D852 C73', // 5 honors, 5S
  N: 'S874 H862 DK943 C865', // 3S -> 8 fit -> '1'
});

const LEVEL10_1NT_WEAK_2H_VIEW = makeView(
  10,
  {
    N: 'SAQ4 HKQ3 DKJ64 C952', // 16 HCP 1NT
    S: 'S852 HJ9754 DQT2 C74', // 3 HCP, 5H -> natural 2H!
  },
  ['1NT', 'P'],
  'N',
);

const LEVEL10_1NT_OPEN_VIEW = makeView(10, {
  S: 'SAQ4 HKQ3 DKJ64 CJ52', // 6+5+4+1 = 16 HCP balanced -> 1NT
});

describe('BiddingCoachService & Post-Validation Guardrails', () => {
  it('returns deterministic engine narration when no API key is configured, including question & comparison', async () => {
    const coach = new BiddingCoachService({ apiKey: '' });
    expect(coach.geminiEnabled).toBe(false);

    const res = await coach.analyze({
      view: LEVEL5_4S_VIEW,
      question: 'Why not 3NT?',
    });

    expect(res.source).toBe('engine');
    expect(res.cached).toBe(false);
    expect(res.analysis.recommendedCall).toBe('4S');
    expect(res.comparison?.candidateBid).toBe('3NT');
    expect(res.comparison?.verdict).toBe('missed_fit');
    expect(res.narration.answerToQuestion).toMatch(/Spades/i);

    // Second identical request hits LRU cache
    const res2 = await coach.analyze({
      view: LEVEL5_4S_VIEW,
      question: 'why not 3nt?',
    });
    expect(res2.cached).toBe(true);
    expect(res2.source).toBe('engine');
  });

  it('accepts valid grounded Gemini narration and caches subsequent requests', async () => {
    const mockClient: CoachNarratorClient = {
      generateNarration: vi.fn(async () =>
        JSON.stringify({
          headline: 'Bid 4♠ — you have 25 combined HCP and an 8-card Spade fit.',
          explanation:
            'With your 14 HCP and partner’s 11 HCP, you reach the 25 HCP Game threshold with an 8-card major fit.',
          keyPoints: [
            'Combined strength is 25 HCP (14 yours + 11 partner).',
            '8-card Spade fit makes 4♠ stronger than No Trump.',
          ],
          alternativeNote:
            '3NT ignores your 8-card Spade fit where trumps give extra control.',
          answerToQuestion:
            'You should bid 4♠ because an 8-card major fit with 25 combined HCP scores Game cleanly.',
        }),
      ),
    };

    const coach = new BiddingCoachService({ narratorClient: mockClient });
    const res1 = await coach.analyze({
      view: LEVEL5_4S_VIEW,
      candidateBid: '3NT',
      question: 'Why not 3NT?',
    });

    expect(res1.source).toBe('gemini_grounded');
    expect(res1.cached).toBe(false);
    expect(res1.narration.headline).toContain('4♠');
    expect(mockClient.generateNarration).toHaveBeenCalledTimes(1);

    // Repeat call served from cache without calling Gemini again
    const res2 = await coach.analyze({
      view: LEVEL5_4S_VIEW,
      candidateBid: '3NT',
      question: 'Why not 3NT?',
    });
    expect(res2.cached).toBe(true);
    expect(res2.source).toBe('gemini_grounded');
    expect(mockClient.generateNarration).toHaveBeenCalledTimes(1);
  });

  it('rejects hallucinated self HCP ("you hold 14 HCP" when actual is 16 HCP) and falls back cleanly', async () => {
    const reasons: string[] = [];
    const mockClient: CoachNarratorClient = {
      generateNarration: vi.fn(async () =>
        JSON.stringify({
          headline: 'Open 1NT with your balanced hand.',
          explanation: 'You hold 14 HCP with balanced shape, which fits 1NT.',
          keyPoints: ['Balanced 3-3-4-3 shape.'],
        }),
      ),
    };

    const coach = new BiddingCoachService({
      narratorClient: mockClient,
      onFallback: (reason) => reasons.push(reason),
    });

    const res = await coach.analyze({ view: LEVEL10_1NT_OPEN_VIEW });
    expect(res.source).toBe('engine_fallback');
    expect(res.analysis.recommendedCall).toBe('1NT');
    expect(reasons[0]).toMatch(/hallucinated_own_hcp:14_actual_16/);
  });

  it('rejects hallucinated combined HCP ("29 combined HCP" when actual is 25 HCP)', async () => {
    const reasons: string[] = [];
    const mockClient: CoachNarratorClient = {
      generateNarration: vi.fn(async () =>
        JSON.stringify({
          headline: 'Bid 4♠ for Game.',
          explanation: 'You have 29 combined HCP with an 8-card Spade fit.',
          keyPoints: ['29 combined HCP is enough for Game.'],
        }),
      ),
    };

    const coach = new BiddingCoachService({
      narratorClient: mockClient,
      onFallback: (reason) => reasons.push(reason),
    });

    const res = await coach.analyze({ view: LEVEL5_4S_VIEW });
    expect(res.source).toBe('engine_fallback');
    expect(reasons[0]).toMatch(/hallucinated_combined_hcp:29_actual_25/);
  });

  it('rejects forbidden Level 2 concepts ("HCP") and falls back to Level 2 honor-only narration', async () => {
    const reasons: string[] = [];
    const mockClient: CoachNarratorClient = {
      generateNarration: vi.fn(async () =>
        JSON.stringify({
          headline: 'Open Level 1 with your Spade fit.',
          explanation: 'With 11 HCP and an 8-card Spade fit, open at Level 1.',
          keyPoints: ['11 HCP is plenty to open.'],
        }),
      ),
    };

    const coach = new BiddingCoachService({
      narratorClient: mockClient,
      onFallback: (reason) => reasons.push(reason),
    });

    const res = await coach.analyze({ view: LEVEL2_OPEN1_VIEW });
    expect(res.source).toBe('engine_fallback');
    expect(reasons[0]).toBe('forbidden_concept:HCP');
    expect(res.narration.explanation).not.toMatch(/\bHCP\b/i);
  });

  it('rejects forbidden Level 10 convention ("Jacoby Transfer") on natural 2H over 1NT', async () => {
    const reasons: string[] = [];
    const mockClient: CoachNarratorClient = {
      generateNarration: vi.fn(async () =>
        JSON.stringify({
          headline: 'Bid 2♥ over partner’s 1NT.',
          explanation:
            'Use a Jacoby Transfer to play in Hearts with your 5-card suit.',
          keyPoints: ['Weak hand with 5 Hearts.'],
        }),
      ),
    };

    const coach = new BiddingCoachService({
      narratorClient: mockClient,
      onFallback: (reason) => reasons.push(reason),
    });

    const res = await coach.analyze({ view: LEVEL10_1NT_WEAK_2H_VIEW });
    expect(res.source).toBe('engine_fallback');
    expect(reasons[0]).toBe('forbidden_concept:Jacoby Transfer');
    expect(res.narration.explanation).toMatch(/natural weak sign-off/i);
  });

  it('rejects contradictory recommendation ("You should bid 3NT" when engine recommends 4S)', async () => {
    const reasons: string[] = [];
    const mockClient: CoachNarratorClient = {
      generateNarration: vi.fn(async () =>
        JSON.stringify({
          headline: 'Bid 3NT with 25 combined HCP.',
          explanation:
            'You should bid 3NT here since you have 25 combined HCP.',
          keyPoints: ['25 combined HCP reaches 3NT.'],
        }),
      ),
    };

    const coach = new BiddingCoachService({
      narratorClient: mockClient,
      onFallback: (reason) => reasons.push(reason),
    });

    const res = await coach.analyze({ view: LEVEL5_4S_VIEW });
    expect(res.source).toBe('engine_fallback');
    expect(reasons[0]).toMatch(/contradict/i);
    expect(res.narration.headline).toContain('4♠');
  });

  it('falls back cleanly on timeout and does not cache transient failures', async () => {
    const reasons: string[] = [];
    let attempt = 0;
    const mockClient: CoachNarratorClient = {
      generateNarration: vi.fn(async ({ signal }) => {
        attempt += 1;
        if (attempt === 1) {
          return await new Promise<string>((_resolve, reject) => {
            signal?.addEventListener('abort', () => reject(new Error('aborted')));
          });
        }
        return JSON.stringify({
          headline: 'Open 1NT — 16 HCP balanced.',
          explanation:
            'You hold 16 HCP with a balanced hand and no 5-card major, matching the 15–17 HCP 1NT opening.',
          keyPoints: ['16 HCP balanced fits 1NT cleanly.'],
        });
      }),
    };

    const coach = new BiddingCoachService({
      narratorClient: mockClient,
      timeoutMs: 40,
      onFallback: (reason) => reasons.push(reason),
    });

    const first = await coach.analyze({ view: LEVEL10_1NT_OPEN_VIEW });
    expect(first.source).toBe('engine_fallback');
    expect(reasons[0]).toBe('gemini_error_or_timeout');

    // Second attempt should NOT be stuck on cached fallback — should succeed!
    const second = await coach.analyze({ view: LEVEL10_1NT_OPEN_VIEW });
    expect(second.source).toBe('gemini_grounded');
    expect(second.cached).toBe(false);
  });

  it('enforces dailyMaxRequests cap and resets cleanly at UTC midnight rollover', async () => {
    let fakeNow = Date.UTC(2026, 5, 10, 23, 59, 0);
    const mockClient: CoachNarratorClient = {
      generateNarration: vi.fn(async () =>
        JSON.stringify({
          headline: 'Open 1NT — 16 HCP balanced.',
          explanation: 'Your 16 HCP balanced hand is a textbook 15–17 HCP 1NT opening.',
          keyPoints: ['16 HCP fits 1NT.'],
        }),
      ),
    };

    const coach = new BiddingCoachService({
      narratorClient: mockClient,
      dailyMaxRequests: 1,
      nowFn: () => fakeNow,
    });

    const r1 = await coach.analyze({
      view: LEVEL10_1NT_OPEN_VIEW,
      question: 'First question?',
    });
    expect(r1.source).toBe('engine_fallback'); // missing answerToQuestion, still counted against daily cap
    expect(coach.remainingDailyQuota).toBe(0);

    // Next distinct request skips Gemini due to daily cap -> source: 'engine'
    const r2 = await coach.analyze({ view: LEVEL10_1NT_OPEN_VIEW });
    expect(r2.source).toBe('engine');
    expect(mockClient.generateNarration).toHaveBeenCalledTimes(1);

    // Advance past UTC midnight -> daily quota resets!
    fakeNow = Date.UTC(2026, 5, 11, 0, 1, 0);
    expect(coach.remainingDailyQuota).toBe(1);
    const r3 = await coach.analyze({
      view: LEVEL10_1NT_OPEN_VIEW,
      candidateBid: 'P',
    });
    expect(mockClient.generateNarration).toHaveBeenCalledTimes(2);
    void r3;
  });

  it('validateGroundedNarration rejects missing alternativeNote or answerToQuestion when requested', () => {
    const coach = new BiddingCoachService({ apiKey: '' });
    return coach.analyze({ view: LEVEL5_4S_VIEW }).then(({ analysis }) => {
      const missingAlt = validateGroundedNarration(
        {
          headline: 'Bid 4♠.',
          explanation: '25 combined HCP with 8 Spades.',
          keyPoints: ['Game in Spades.'],
        },
        analysis,
        { hasComparison: true },
      );
      expect(missingAlt.valid).toBe(false);
      expect(missingAlt.reason).toBe('missing_alternative_note');

      const missingAns = validateGroundedNarration(
        {
          headline: 'Bid 4♠.',
          explanation: '25 combined HCP with 8 Spades.',
          keyPoints: ['Game in Spades.'],
        },
        analysis,
        { hasQuestion: true },
      );
      expect(missingAns.valid).toBe(false);
      expect(missingAns.reason).toBe('missing_question_answer');
    });
  });
});

describe('HTTP Route: POST /api/analyze-bid', () => {
  it('validates payloads, rejects Level 1 / playing phase, serves grounded responses, and enforces rate limits', async () => {
    const mockClient: CoachNarratorClient = {
      generateNarration: vi.fn(async () =>
        JSON.stringify({
          headline: 'Bid 4♠ — 25 combined HCP and an 8-card Spade fit.',
          explanation:
            'Your 14 HCP plus partner’s 11 HCP gives 25 combined HCP, enough for 4♠ Game.',
          keyPoints: ['25 combined HCP.', '8-card Spade fit.'],
          alternativeNote: 'Pass would miss your 4♠ Game bonus.',
        }),
      ),
    };

    const server = await createServer({
      port: 0,
      host: '127.0.0.1',
      rateLimit: { analyzeBidMax: 3, analyzeBidWindowMs: 60_000 },
      biddingCoach: { narratorClient: mockClient },
    });

    try {
      const info = await server.start();

      // 1. Valid request -> 200 grounded response
      const okRes = await fetch(`${info.url}/api/analyze-bid`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          view: LEVEL5_4S_VIEW,
          candidateBid: 'P',
        }),
      });
      expect(okRes.status).toBe(200);
      const okJson = (await okRes.json()) as {
        source: string;
        analysis: { recommendedCall: string };
        comparison: { verdict: string };
      };
      expect(okJson.source).toBe('gemini_grounded');
      expect(okJson.analysis.recommendedCall).toBe('4S');
      expect(okJson.comparison.verdict).toBe('underbid');

      // 2. Malformed body -> 400 INVALID_REQUEST
      const badBodyRes = await fetch(`${info.url}/api/analyze-bid`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ view: { invalid: true } }),
      });
      expect(badBodyRes.status).toBe(400);

      // 3. Level 1 play-only view -> 400 BIDDING_PHASE_REQUIRED
      const lvl1State = createGame({ mode: 'bidding', level: 1, seed: 7 });
      const lvl1View = sanitizeViewForSeat(lvl1State, 'S');
      const lvl1Res = await fetch(`${info.url}/api/analyze-bid`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ view: lvl1View }),
      });
      expect(lvl1Res.status).toBe(400);

      // 4. 4th request within 1 min window -> 429 RATE_LIMITED
      const limitedRes = await fetch(`${info.url}/api/analyze-bid`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ view: LEVEL5_4S_VIEW }),
      });
      expect(limitedRes.status).toBe(429);
    } finally {
      await server.close();
    }
  });
});
