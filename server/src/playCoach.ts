import crypto from 'node:crypto';
import {
  PlayCoachNarrationSchema,
  analyzePlay,
  comparePlay,
  formatCardAscii,
  formatCardLabel,
  type AnalyzePlayRequest,
  type AnalyzePlayResponse,
  type AnalyzePlaySource,
  type Card,
  type PlayAnalysis,
  type PlayCoachNarration,
  type PlayComparison,
  type Rank,
  type SanitizedGameView,
  type Suit,
} from '@handz/shared';
import {
  createGeminiNarratorClient,
  DEFAULT_CACHE_MAX_ENTRIES,
  DEFAULT_CACHE_TTL_MS,
  DEFAULT_GEMINI_COACH_MODEL,
  DEFAULT_GEMINI_DAILY_MAX_REQUESTS,
  DEFAULT_GEMINI_TIMEOUT_MS,
  type CoachNarratorClient,
} from './biddingCoach.js';

// ============================================================================
// Prompt & System Instructions
// ============================================================================

const PLAY_SYSTEM_INSTRUCTION = [
  'You are the Handz Bridge Card Play Coach helping a solo learner understand an engine-verified card play decision.',
  'STRICT ACCURACY RULES (breaking any rule invalidates your response):',
  '1. NEVER alter, hedge, or contradict recommendedCard. It is verified by the fair-information play engine and endgame solver.',
  '2. NEVER invent cards or claim any seat holds a card that is NOT in allowedCardsInFacts or explicitly in the Verified Fact Packet.',
  '3. NEVER mention ANY term listed in forbiddenConcepts (not even to say "there are no trumps" using a forbidden word).',
  '4. Always cite exact bridge play principles from the fact packet when relevant (Second Hand Low, Third Hand High, Lowest of Touching Equals, Cover an Honor / Cover the Last Touching Honor, Finesses toward tenaces, NT Hold-Up, Short-Hand Ruffing, Standard American leads & carding).',
  '5. Keep your prose warm, crisp, and learner-friendly: headline <= 120 chars mentioning recommendedCard, explanation 1–3 concise sentences, keyPoints 2–3 short bullets.',
  '6. If candidateComparison is present, populate alternativeNote clearly explaining why recommendedCard beats (or matches) candidateCard. If userQuestion is present, populate answerToQuestion directly.',
  '7. Return valid JSON matching the required schema.',
].join('\n');

// ============================================================================
// Types
// ============================================================================

export interface PlayCoachOptions {
  apiKey?: string;
  model?: string;
  timeoutMs?: number;
  dailyMaxRequests?: number;
  cacheMaxEntries?: number;
  cacheTtlMs?: number;
  narratorClient?: CoachNarratorClient;
  nowFn?: () => number;
  onFallback?: (reason: string, err?: unknown) => void;
}

export interface PlayGuardrailValidationResult {
  valid: boolean;
  reason?: string;
  narration?: PlayCoachNarration;
}

// ============================================================================
// Card Parsing & Extraction Helpers
// ============================================================================

const RANK_NAME_MAP: Record<string, Rank> = {
  a: 14,
  ace: 14,
  k: 13,
  king: 13,
  q: 12,
  queen: 12,
  j: 11,
  jack: 11,
  t: 10,
  '10': 10,
  ten: 10,
  '9': 9,
  nine: 9,
  '8': 8,
  eight: 8,
  '7': 7,
  seven: 7,
  '6': 6,
  six: 6,
  '5': 5,
  five: 5,
  '4': 4,
  four: 4,
  '3': 3,
  three: 3,
  '2': 2,
  two: 2,
};

const SUIT_TOKEN_MAP: Record<string, Suit> = {
  '♠': 'S',
  s: 'S',
  spade: 'S',
  spades: 'S',
  '♥': 'H',
  h: 'H',
  heart: 'H',
  hearts: 'H',
  '♦': 'D',
  d: 'D',
  diamond: 'D',
  diamonds: 'D',
  '♣': 'C',
  c: 'C',
  club: 'C',
  clubs: 'C',
};

const RANK_WORDS: Record<Rank, string> = {
  14: 'ace',
  13: 'king',
  12: 'queen',
  11: 'jack',
  10: '10',
  9: '9',
  8: '8',
  7: '7',
  6: '6',
  5: '5',
  4: '4',
  3: '3',
  2: '2',
};

const SUIT_WORDS: Record<Suit, string> = {
  S: 'spades',
  H: 'hearts',
  D: 'diamonds',
  C: 'clubs',
};

function parseCardTokens(rawRank: string, rawSuit: string): Card | null {
  const rank = RANK_NAME_MAP[rawRank.toLowerCase()];
  const suit = SUIT_TOKEN_MAP[rawSuit.toLowerCase()];
  if (!rank || !suit) return null;
  return { suit, rank };
}

/**
 * Extracts a specific card mention from a user's natural-language question,
 * e.g. "Why not K♠?", "should I play the Ace of Spades?", "what about 10c?".
 */
export function extractCardMentionFromQuestion(
  question: string,
  view: SanitizedGameView,
): Card | null {
  const q = question.trim();
  if (!q) return null;

  // 1. Symbol form: "K♠", "10♥", "A♣", "7♦"
  const symbolMatch = q.match(/\b(10|[AKQJT2-9])\s*([♠♥♦♣])/i);
  if (symbolMatch) {
    const parsed = parseCardTokens(symbolMatch[1]!, symbolMatch[2]!);
    if (parsed) return parsed;
  }

  // 2. Natural words: "Ace of Spades", "queen of hearts", "10 of clubs", "King spade"
  const wordMatch = q.match(
    /\b(ace|king|queen|jack|ten|nine|eight|seven|six|five|four|three|two|10|[AKQJ2-9])\s+(?:of\s+)?(spades?|hearts?|diamonds?|clubs?)\b/i,
  );
  if (wordMatch) {
    const parsed = parseCardTokens(wordMatch[1]!, wordMatch[2]!);
    if (parsed) return parsed;
  }

  // 3. Compact ASCII form: "KS", "QH", "10C", "AD" (exclude "AS" / "AT" English words by requiring uppercase or digit)
  const asciiMatch = q.match(/(?:^|[\s(])(10|[2-9]|[KQJ])([SHDC])(?=$|[\s?,.)!])/i);
  if (asciiMatch) {
    const parsed = parseCardTokens(asciiMatch[1]!, asciiMatch[2]!);
    if (parsed) return parsed;
  }
  const upperAceMatch = q.match(/(?:^|[\s(])(A)([SHDC])(?=$|[\s?,.)!])/);
  if (upperAceMatch) {
    const parsed = parseCardTokens(upperAceMatch[1]!, upperAceMatch[2]!);
    if (parsed) return parsed;
  }

  // 4. Bare rank when following a single suit in legalCards: "why not the King?", "play the Queen?"
  const uniqueSuits = new Set(view.legalCards.map((c) => c.suit));
  if (uniqueSuits.size === 1) {
    const soleSuit = view.legalCards[0]!.suit;
    const rankOnlyMatch = q.match(
      /\b(ace|king|queen|jack|ten|10|[2-9])\b/i,
    );
    if (rankOnlyMatch) {
      const rank = RANK_NAME_MAP[rankOnlyMatch[1]!.toLowerCase()];
      if (rank) {
        const inLegal = view.legalCards.find(
          (c) => c.suit === soleSuit && c.rank === rank,
        );
        if (inLegal) return inLegal;
      }
    }
  }

  return null;
}

function extractExplicitCardsFromProse(text: string): Card[] {
  const found: Card[] = [];

  // Match symbol cards: A♠, K♥, 10♦, 7♣
  const symRegex = /\b(10|[AKQJT2-9])\s*([♠♥♦♣])/gi;
  let m: RegExpExecArray | null;
  while ((m = symRegex.exec(text)) !== null) {
    const c = parseCardTokens(m[1]!, m[2]!);
    if (c) found.push(c);
  }

  // Match explicit word cards: "Ace of Spades", "King of Hearts", "10 of Clubs"
  const wordRegex =
    /\b(ace|king|queen|jack|ten|10|[2-9])\s+of\s+(spades?|hearts?|diamonds?|clubs?)\b/gi;
  while ((m = wordRegex.exec(text)) !== null) {
    const c = parseCardTokens(m[1]!, m[2]!);
    if (c) found.push(c);
  }

  return found;
}

function textMentionsCard(text: string, card: Card): boolean {
  const sym = formatCardLabel(card);
  const ascii = formatCardAscii(card);
  if (text.includes(sym)) return true;

  const lower = text.toLowerCase();
  const rankWord = RANK_WORDS[card.rank];
  const suitWord = SUIT_WORDS[card.suit];
  const suitSingular = suitWord.slice(0, -1);

  if (
    lower.includes(`${rankWord} of ${suitWord}`) ||
    lower.includes(`${rankWord} of ${suitSingular}`)
  ) {
    return true;
  }

  const asciiRegex = new RegExp(`\\b${ascii}\\b`, 'i');
  if (asciiRegex.test(text)) return true;

  return false;
}

// ============================================================================
// Strict Post-Validation Guardrails
// ============================================================================

export function validateGroundedPlayNarration(
  raw: unknown,
  analysis: PlayAnalysis,
  options: {
    candidateCard?: Card;
    hasComparison: boolean;
    hasQuestion: boolean;
  },
): PlayGuardrailValidationResult {
  const parsed = PlayCoachNarrationSchema.safeParse(raw);
  if (!parsed.success) {
    return {
      valid: false,
      reason: `schema_invalid: ${parsed.error.issues[0]?.message ?? 'unknown'}`,
    };
  }

  const narration = parsed.data;
  const fullText = [
    narration.headline,
    narration.explanation,
    ...narration.keyPoints,
    narration.alternativeNote ?? '',
    narration.answerToQuestion ?? '',
  ].join(' ');

  // 1. Forbidden-concept check (No Trump / level-scoped vocabulary)
  for (const term of analysis.forbiddenConcepts) {
    const escaped = term.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const regex = new RegExp(`\\b${escaped}\\b`, 'i');
    if (regex.test(fullText)) {
      return {
        valid: false,
        reason: `forbidden_concept_mentioned: ${term}`,
      };
    }
  }

  // 2. Recommended card check (must mention recommendedCard, never recommend a different card in headline)
  if (analysis.recommendedCard) {
    const headlineAndBody = `${narration.headline} ${narration.explanation}`;
    if (!textMentionsCard(headlineAndBody, analysis.recommendedCard)) {
      return {
        valid: false,
        reason: `missing_recommended_card: ${formatCardLabel(analysis.recommendedCard)}`,
      };
    }

    // If headline contains an explicit card, recommendedCard must be present in headline
    const headlineCards = extractExplicitCardsFromProse(narration.headline);
    if (
      headlineCards.length > 0 &&
      !headlineCards.some(
        (c) =>
          c.suit === analysis.recommendedCard!.suit &&
          c.rank === analysis.recommendedCard!.rank,
      )
    ) {
      return {
        valid: false,
        reason: `headline_contradicts_recommended_card: ${narration.headline}`,
      };
    }
  }

  // 3. Card-hallucination guard: every explicit card named in prose must exist in verified facts!
  const allowedSet = new Set<string>(analysis.allowedCardsInFacts);
  if (options.candidateCard) {
    allowedSet.add(formatCardLabel(options.candidateCard));
    allowedSet.add(formatCardAscii(options.candidateCard));
  }

  const mentionedCards = extractExplicitCardsFromProse(fullText);
  for (const card of mentionedCards) {
    const sym = formatCardLabel(card);
    if (!allowedSet.has(sym)) {
      return {
        valid: false,
        reason: `hallucinated_card: ${sym}`,
      };
    }
  }

  // 4. Required optional fields when requested
  if (options.hasComparison && !narration.alternativeNote?.trim()) {
    return { valid: false, reason: 'missing_alternative_note' };
  }
  if (options.hasQuestion && !narration.answerToQuestion?.trim()) {
    return { valid: false, reason: 'missing_answer_to_question' };
  }

  return { valid: true, narration };
}

// ============================================================================
// Deterministic Fallback Narration & Question Answering
// ============================================================================

function buildDeterministicQuestionAnswer(
  question: string,
  analysis: PlayAnalysis,
  comparison?: PlayComparison,
): string {
  if (comparison) {
    return `${comparison.headline}. ${comparison.explanation}`;
  }

  const lower = question.toLowerCase();
  const recLabel = analysis.recommendedCard
    ? formatCardLabel(analysis.recommendedCard)
    : null;

  if (lower.includes('second hand') || lower.includes('2nd hand')) {
    return analysis.trickPosition === 2
      ? `You are in 2nd seat right now (${analysis.principleLabel}). ${analysis.explanation}`
      : `Second hand low applies when playing 2nd to a trick so you don't waste honors early. Right now you are in ${analysis.trickPosition === 1 ? '1st (leading)' : `${analysis.trickPosition}${analysis.trickPosition === 3 ? 'rd' : 'th'}`} seat, where ${recLabel ?? 'the recommended play'} follows ${analysis.principleLabel}.`;
  }

  if (lower.includes('third hand') || lower.includes('3rd hand')) {
    return analysis.trickPosition === 3
      ? `You are in 3rd seat right now (${analysis.principleLabel}). ${analysis.explanation}`
      : `Third hand high (playing the lowest of touching equals, or finessing when appropriate) applies in 3rd seat. Right now you are in seat ${analysis.trickPosition}, where ${recLabel ?? 'the recommended play'} follows ${analysis.principleLabel}.`;
  }

  if (lower.includes('finesse')) {
    if (analysis.planSummary.finesseOpportunities.length > 0) {
      const f = analysis.planSummary.finesseOpportunities[0]!;
      return `${f.summary} For this trick specifically, ${analysis.explanation}`;
    }
    return `Here the key principle is ${analysis.principleLabel}. ${analysis.explanation}`;
  }

  if (
    analysis.planSummary.trumpSuit !== null &&
    (lower.includes('trump') || lower.includes('ruff'))
  ) {
    const out = analysis.planSummary.opponentsTrumpsOut;
    const countNote =
      out !== null ? `Opponents still hold ${out} trumps. ` : '';
    return `${countNote}${analysis.explanation}`;
  }

  return `${analysis.headline}. ${analysis.explanation}`;
}

export function buildDeterministicPlayNarration(
  analysis: PlayAnalysis,
  comparison?: PlayComparison,
  question?: string,
): PlayCoachNarration {
  const narration: PlayCoachNarration = {
    headline: analysis.headline,
    explanation: analysis.explanation,
    keyPoints:
      analysis.keyPoints.length > 0
        ? analysis.keyPoints.slice(0, 4)
        : [analysis.headline],
  };

  if (comparison) {
    narration.alternativeNote = `${comparison.headline}. ${comparison.explanation}`;
  }

  if (question && question.trim().length > 0) {
    narration.answerToQuestion = buildDeterministicQuestionAnswer(
      question,
      analysis,
      comparison,
    );
  }

  return narration;
}

// ============================================================================
// Cache & Service (`PlayCoachService`)
// ============================================================================

interface PlayCacheEntry {
  response: Omit<AnalyzePlayResponse, 'cached'>;
  expiresAt: number;
}

function buildPlayCacheKey(
  view: SanitizedGameView,
  candidateCard?: Card,
  question?: string,
): string {
  const sortCards = (cards: readonly Card[] | null) =>
    cards
      ? [...cards]
          .sort((a, b) =>
            a.suit === b.suit ? b.rank - a.rank : a.suit.localeCompare(b.suit),
          )
          .map((c) => `${c.suit}${c.rank}`)
          .join(',')
      : null;

  const payload = JSON.stringify({
    level: view.level,
    contract: view.contract,
    vul: view.vulnerability,
    viewer: view.viewerSeat,
    turn: view.currentTurn,
    nsTricks: view.nsTricks,
    ewTricks: view.ewTricks,
    completed: view.completedTricksCount,
    hand: sortCards(view.yourHand),
    dummy: view.dummyRevealed ? sortCards(view.dummyHand) : null,
    trick: view.currentTrick.map((p) => `${p.seat}:${p.card.suit}${p.card.rank}`),
    candidateCard: candidateCard
      ? `${candidateCard.suit}${candidateCard.rank}`
      : null,
    question: question ? question.trim().toLowerCase() : null,
  });

  return crypto.createHash('sha256').update(payload).digest('hex');
}

function buildPlayFactPacketJson(
  analysis: PlayAnalysis,
  comparison?: PlayComparison,
  question?: string,
): string {
  return JSON.stringify({
    level: analysis.level,
    role: analysis.role,
    activeSeat: analysis.activeSeat,
    trickNumber: analysis.trickNumber,
    trickPosition: analysis.trickPosition,
    planSummary: analysis.planSummary,
    recommendedCard: analysis.recommendedCard
      ? formatCardLabel(analysis.recommendedCard)
      : null,
    equivalentCards: analysis.equivalentCards.map(formatCardLabel),
    ruleTag: analysis.ruleTag,
    principleLabel: analysis.principleLabel,
    confidence: analysis.confidence,
    engineHeadline: analysis.headline,
    engineExplanation: analysis.explanation,
    engineKeyPoints: analysis.keyPoints,
    endgameSummary: analysis.endgameSummary
      ? {
          worldsSolved: analysis.endgameSummary.worldsSolved,
          remainingTricks: analysis.endgameSummary.remainingTricks,
          exactSingleWorld: analysis.endgameSummary.exactSingleWorld,
          expectedTotalTricks: Number(
            analysis.endgameSummary.expectedTotalTricks.toFixed(2),
          ),
          goalSuccessRate: Number(
            analysis.endgameSummary.goalSuccessRate.toFixed(2),
          ),
          heuristicOverridden: analysis.endgameSummary.heuristicOverridden,
          candidates: analysis.endgameSummary.candidates.map((c) => ({
            card: formatCardLabel(c.card),
            expectedTotalTricks: Number(c.expectedTotalTricks.toFixed(2)),
            goalSuccessRate: Number(c.goalSuccessRate.toFixed(2)),
          })),
        }
      : null,
    forbiddenConcepts: analysis.forbiddenConcepts,
    allowedCardsInFacts: analysis.allowedCardsInFacts,
    ...(comparison
      ? {
          candidateComparison: {
            candidateCard: formatCardLabel(comparison.candidateCard),
            recommendedCard: formatCardLabel(comparison.recommendedCard),
            verdict: comparison.verdict,
            headline: comparison.headline,
            explanation: comparison.explanation,
            trickDelta: comparison.trickDelta,
            goalSuccessDelta: comparison.goalSuccessDelta,
          },
        }
      : {}),
    ...(question ? { userQuestion: question.trim() } : {}),
  });
}

function utcDayKey(nowMs: number): string {
  return new Date(nowMs).toISOString().slice(0, 10);
}

export class PlayCoachService {
  private readonly model: string;
  private readonly timeoutMs: number;
  private readonly dailyMaxRequests: number;
  private readonly cacheMaxEntries: number;
  private readonly cacheTtlMs: number;
  private readonly nowFn: () => number;
  private readonly narratorClient: CoachNarratorClient | null;
  private readonly onFallback?: (reason: string, err?: unknown) => void;

  private readonly cache = new Map<string, PlayCacheEntry>();
  private currentDay: string;
  private dailyGeminiCalls = 0;

  constructor(options: PlayCoachOptions = {}) {
    const apiKey = (options.apiKey ?? process.env.GEMINI_API_KEY ?? '').trim();
    this.model = (
      options.model ??
      process.env.GEMINI_COACH_MODEL ??
      DEFAULT_GEMINI_COACH_MODEL
    ).trim();
    this.timeoutMs = options.timeoutMs ?? DEFAULT_GEMINI_TIMEOUT_MS;
    const envDaily = Number(process.env.GEMINI_DAILY_MAX_REQUESTS);
    this.dailyMaxRequests =
      options.dailyMaxRequests ??
      (Number.isFinite(envDaily) && envDaily >= 0
        ? Math.trunc(envDaily)
        : DEFAULT_GEMINI_DAILY_MAX_REQUESTS);
    this.cacheMaxEntries = options.cacheMaxEntries ?? DEFAULT_CACHE_MAX_ENTRIES;
    this.cacheTtlMs = options.cacheTtlMs ?? DEFAULT_CACHE_TTL_MS;
    this.nowFn = options.nowFn ?? Date.now;
    this.onFallback = options.onFallback;

    this.narratorClient =
      options.narratorClient ??
      (apiKey.length > 0 ? createGeminiNarratorClient(apiKey) : null);
    this.currentDay = utcDayKey(this.nowFn());
  }

  get geminiEnabled(): boolean {
    return this.narratorClient !== null;
  }

  get remainingDailyQuota(): number {
    this.rolloverDayIfNeeded();
    return Math.max(0, this.dailyMaxRequests - this.dailyGeminiCalls);
  }

  private rolloverDayIfNeeded(): void {
    const today = utcDayKey(this.nowFn());
    if (today !== this.currentDay) {
      this.currentDay = today;
      this.dailyGeminiCalls = 0;
    }
  }

  private getCached(key: string): Omit<AnalyzePlayResponse, 'cached'> | null {
    const hit = this.cache.get(key);
    if (!hit) return null;
    if (this.nowFn() > hit.expiresAt) {
      this.cache.delete(key);
      return null;
    }
    this.cache.delete(key);
    this.cache.set(key, hit);
    return hit.response;
  }

  private setCached(
    key: string,
    response: Omit<AnalyzePlayResponse, 'cached'>,
  ): void {
    if (this.cacheMaxEntries <= 0) return;
    if (this.cache.has(key)) {
      this.cache.delete(key);
    } else if (this.cache.size >= this.cacheMaxEntries) {
      const oldestKey = this.cache.keys().next().value;
      if (oldestKey !== undefined) {
        this.cache.delete(oldestKey);
      }
    }
    this.cache.set(key, {
      response,
      expiresAt: this.nowFn() + this.cacheTtlMs,
    });
  }

  async analyze(request: AnalyzePlayRequest): Promise<AnalyzePlayResponse> {
    const { view, candidateCard, question } = request;
    const cacheKey = buildPlayCacheKey(view, candidateCard, question);
    const cached = this.getCached(cacheKey);
    if (cached) {
      return { ...cached, cached: true };
    }

    // 1. Always compute authoritative deterministic + endgame play analysis server-side
    const analysis = analyzePlay(view);
    const effectiveCandidate =
      candidateCard ??
      (question
        ? (extractCardMentionFromQuestion(question, view) ?? undefined)
        : undefined);
    const comparison =
      effectiveCandidate !== undefined && analysis.canAct
        ? comparePlay(view, effectiveCandidate, analysis)
        : undefined;

    const deterministicNarration = buildDeterministicPlayNarration(
      analysis,
      comparison,
      question,
    );

    // 2. Skip Gemini when disabled, waiting for turn, forced singleton (unless user asked a question), or daily cap reached
    this.rolloverDayIfNeeded();
    const skipForForced =
      analysis.confidence === 'forced' &&
      !comparison &&
      !(question && question.trim().length > 0);
    if (
      !this.narratorClient ||
      !analysis.canAct ||
      skipForForced ||
      this.dailyGeminiCalls >= this.dailyMaxRequests
    ) {
      const result: Omit<AnalyzePlayResponse, 'cached'> = {
        analysis,
        ...(comparison ? { comparison } : {}),
        narration: deterministicNarration,
        source: 'engine',
      };
      this.setCached(cacheKey, result);
      return { ...result, cached: false };
    }

    // 3. Call grounded Gemini narrator with hard timeout + strict post-validation guardrails
    this.dailyGeminiCalls += 1;
    let narration: PlayCoachNarration = deterministicNarration;
    let source: AnalyzePlaySource = 'engine_fallback';

    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout> | null = null;
    try {
      const timeoutPromise = new Promise<never>((_, reject) => {
        timer = setTimeout(() => {
          controller.abort();
          reject(
            new Error(`Gemini play coach timed out after ${this.timeoutMs}ms`),
          );
        }, this.timeoutMs);
        timer.unref?.();
      });

      const factPacket = buildPlayFactPacketJson(
        analysis,
        comparison,
        question,
      );
      const rawText = await Promise.race([
        this.narratorClient.generateNarration({
          model: this.model,
          systemInstruction: PLAY_SYSTEM_INSTRUCTION,
          input: factPacket,
          signal: controller.signal,
        }),
        timeoutPromise,
      ]);

      let parsedJson: unknown;
      try {
        parsedJson = JSON.parse(rawText);
      } catch (parseErr) {
        this.onFallback?.('invalid_json', parseErr);
        parsedJson = null;
      }

      if (parsedJson !== null) {
        const validation = validateGroundedPlayNarration(parsedJson, analysis, {
          candidateCard: effectiveCandidate,
          hasComparison: comparison !== undefined,
          hasQuestion: Boolean(question && question.trim().length > 0),
        });
        if (validation.valid && validation.narration) {
          narration = validation.narration;
          source = 'gemini_grounded';
        } else {
          this.onFallback?.(validation.reason ?? 'validation_failed');
        }
      }
    } catch (err) {
      this.onFallback?.('gemini_error_or_timeout', err);
    } finally {
      if (timer !== null) {
        clearTimeout(timer);
      }
    }

    const result: Omit<AnalyzePlayResponse, 'cached'> = {
      analysis,
      ...(comparison ? { comparison } : {}),
      narration,
      source,
    };

    if (source === 'gemini_grounded') {
      this.setCached(cacheKey, result);
    }

    return { ...result, cached: false };
  }
}
