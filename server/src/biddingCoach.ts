import crypto from 'node:crypto';
import { GoogleGenAI } from '@google/genai';
import {
  analyzeBid,
  BidCoachNarrationSchema,
  compareBid,
  formatBidCall,
  formatBidCallCompact,
  parseContractBid,
  type AnalyzeBidRequest,
  type AnalyzeBidResponse,
  type AnalyzeBidSource,
  type BidAnalysis,
  type BidCall,
  type BidCoachNarration,
  type BidComparison,
  type HandzLevel,
  type SanitizedGameView,
} from '@handz/shared';

// ============================================================================
// Constants & JSON Schema
// ============================================================================

export const DEFAULT_GEMINI_COACH_MODEL = 'gemini-3.5-flash-lite';
export const DEFAULT_GEMINI_TIMEOUT_MS = 6_000;
export const DEFAULT_GEMINI_DAILY_MAX_REQUESTS = 500;
export const DEFAULT_CACHE_MAX_ENTRIES = 256;
export const DEFAULT_CACHE_TTL_MS = 15 * 60 * 1000;

const NARRATION_JSON_SCHEMA = {
  type: 'object',
  properties: {
    headline: {
      type: 'string',
      description:
        'Crisp 1-sentence recommendation summary under 120 characters matching recommendedCall/recommendedStrain.',
    },
    explanation: {
      type: 'string',
      description:
        'Clear, encouraging 1–3 sentence bridge coaching explanation grounded strictly in the provided verified facts.',
    },
    keyPoints: {
      type: 'array',
      items: { type: 'string' },
      minItems: 1,
      maxItems: 4,
      description: '2–3 short bullet points citing only verified numbers and level-legal concepts.',
    },
    alternativeNote: {
      type: 'string',
      description:
        'Included when candidateComparison is provided: explains why recommendedCall beats (or matches) candidateBid.',
    },
    answerToQuestion: {
      type: 'string',
      description:
        'Included when userQuestion is provided: directly answers the user question using only verified facts.',
    },
  },
  required: ['headline', 'explanation', 'keyPoints'],
};

const SYSTEM_INSTRUCTION = [
  'You are the Handz Bridge Bidding Coach helping a solo learner understand an engine-verified bidding decision.',
  'STRICT ACCURACY RULES (breaking any rule invalidates your response):',
  '1. NEVER alter, hedge, or contradict recommendedCall or recommendedStrain. It is mathematically verified.',
  '2. NEVER invent or recalculate HCP, suit lengths, Aces, or fits. Cite ONLY numbers present in the Verified Fact Packet or the active level standard thresholds.',
  '3. NEVER mention ANY term or concept listed in forbiddenConcepts (not even to say "we do not use X"). Stay strictly inside the active Handz level rules.',
  '4. At Level 10, Partner Bot plays Handz Standard American: 5-card majors, 15–17 1NT, Stayman 2C, NATURAL weak 2H/2S sign-offs over 1NT, Strong 2C with 2D waiting, Weak Twos (2D/2H/2S), 3-level preempts, Takeout/Penalty Doubles, and 4NT Blackwood Ace Ask.',
  '5. Keep your prose warm, concise, and practical for learners: headline <= 120 chars, explanation 1–3 crisp sentences, keyPoints 2–3 short bullets.',
  '6. If candidateComparison is present, populate alternativeNote clearly. If userQuestion is present, populate answerToQuestion directly.',
  '7. Return valid JSON matching the required schema.',
].join('\n');

// ============================================================================
// Types
// ============================================================================

export interface CoachNarratorClient {
  generateNarration(params: {
    model: string;
    systemInstruction: string;
    input: string;
    signal?: AbortSignal;
  }): Promise<string>;
}

export interface BiddingCoachOptions {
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

export interface GuardrailValidationResult {
  valid: boolean;
  reason?: string;
  narration?: BidCoachNarration;
}

// ============================================================================
// Standard Level Thresholds for HCP Validation
// ============================================================================

function getAllowedThresholdHcpsForLevel(level: HandzLevel): Set<number> {
  if (level <= 2) return new Set();
  if (level === 3) return new Set([18, 19, 20, 23, 25, 27]);
  if (level <= 9) {
    return new Set([
      12, 14, 15, 16, 17, 18, 19, 20, 21, 22, 23, 24, 25, 26, 28, 33, 37,
    ]);
  }
  // Level 10 Standard American standard thresholds
  return new Set([
    0, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18, 19, 20, 21, 22,
    25, 28, 33, 37,
  ]);
}

// ============================================================================
// Natural-Language Bid Extractor (for Deterministic Question Fallback)
// ============================================================================

export function extractBidMentionFromQuestion(
  question: string,
  view: SanitizedGameView,
): BidCall | null {
  const q = question.trim();
  if (!q) return null;

  // Match explicit strain bids like "3NT", "4S", "4 spades", "2♥", "1 clubs"
  const strainBidMatch = q.match(
    /\b([1-7])\s*(nt|no\s*trump|spades?|hearts?|diamonds?|clubs?|[shdc♠♥♦♣])\b/i,
  );
  if (strainBidMatch) {
    const lvl = strainBidMatch[1]!;
    const rawStrain = strainBidMatch[2]!.toLowerCase().replace(/\s+/g, '');
    const strain =
      rawStrain === 'nt' || rawStrain === 'notrump'
        ? 'NT'
        : rawStrain.startsWith('s') || rawStrain === '♠'
          ? 'S'
          : rawStrain.startsWith('h') || rawStrain === '♥'
            ? 'H'
            : rawStrain.startsWith('d') || rawStrain === '♦'
              ? 'D'
              : 'C';
    const candidate = `${lvl}${strain}` as BidCall;
    if (view.level >= 5) return candidate;
    return lvl as BidCall;
  }

  // Match level-only bid on Levels 2–4: "level 4" or "bid 3"
  if (view.level >= 2 && view.level <= 4) {
    const lvlMatch = q.match(/\b(?:level|bid)\s+([1-7])\b/i);
    if (lvlMatch) {
      return lvlMatch[1]! as BidCall;
    }
  }

  if (/\bredoubl(?:e|ing)\b|\bXX\b/i.test(q)) return 'XX';
  if (/\bdoubl(?:e|ing)\b|\bX\b/i.test(q)) return 'X';
  if (/\breveal(?:ing)?\b/i.test(q) && view.level === 9) return 'R';
  if (/\bpass(?:ing)?\b/i.test(q)) return 'P';

  return null;
}

// ============================================================================
// Deterministic Fallback Narration Builder
// ============================================================================

export function buildDeterministicNarration(
  view: SanitizedGameView,
  analysis: BidAnalysis,
  comparison?: BidComparison,
  question?: string,
): BidCoachNarration {
  const keyPoints =
    analysis.reasons.length > 0
      ? analysis.reasons.slice(0, 4)
      : [analysis.headline];

  const explanation =
    analysis.reasons.length > 0
      ? analysis.reasons.slice(0, 3).join(' ')
      : analysis.headline;

  const alternativeNote = comparison
    ? `${comparison.headline} ${comparison.explanation}`.trim()
    : undefined;

  let answerToQuestion: string | undefined;
  if (question && question.trim().length > 0) {
    if (comparison) {
      answerToQuestion = `${comparison.headline} ${comparison.explanation}`.trim();
    } else {
      const mentionedBid = extractBidMentionFromQuestion(question, view);
      if (mentionedBid) {
        const comp = compareBid(view, mentionedBid, analysis);
        answerToQuestion = `${comp.headline} ${comp.explanation}`.trim();
      } else if (
        /\bfit\b|\btrump\b|\bsuit\b/i.test(question) &&
        analysis.partnershipSummary.bestStrain
      ) {
        answerToQuestion =
          analysis.partnershipSummary.bestStrain === 'NT'
            ? `No 8+ card fit is available, so No Trump is preferred. ${analysis.headline}`
            : `Your best fit is ${analysis.partnershipSummary.fitLength} cards in ${analysis.partnershipSummary.bestStrain}. ${analysis.headline}`;
      } else {
        answerToQuestion = `${analysis.headline} ${explanation}`.trim();
      }
    }
  }

  return {
    headline: analysis.headline,
    explanation,
    keyPoints,
    ...(alternativeNote ? { alternativeNote } : {}),
    ...(answerToQuestion ? { answerToQuestion } : {}),
  };
}

// ============================================================================
// Strict Server-Side Post-Validation Guardrail
// ============================================================================

function normalizeCallToken(raw: string): BidCall | null {
  const cleaned = raw.trim().toUpperCase().replace(/\s+/g, '');
  if (cleaned === 'PASS' || cleaned === 'P') return 'P';
  if (cleaned === 'REVEAL' || cleaned === 'R') return 'R';
  if (cleaned === 'REDOUBLE' || cleaned === 'XX') return 'XX';
  if (cleaned === 'DOUBLE' || cleaned === 'X') return 'X';

  const symbolMap: Record<string, string> = {
    '♠': 'S',
    '♥': 'H',
    '♦': 'D',
    '♣': 'C',
  };
  let mapped = cleaned;
  for (const [sym, letter] of Object.entries(symbolMap)) {
    mapped = mapped.replaceAll(sym, letter);
  }
  mapped = mapped
    .replace(/NOTRUMP$/, 'NT')
    .replace(/SPADES?$/, 'S')
    .replace(/HEARTS?$/, 'H')
    .replace(/DIAMONDS?$/, 'D')
    .replace(/CLUBS?$/, 'C');

  if (/^[1-7](?:C|D|H|S|NT)?$/.test(mapped)) {
    return mapped as BidCall;
  }
  return null;
}

export function validateGroundedNarration(
  raw: unknown,
  analysis: BidAnalysis,
  options?: { hasComparison?: boolean; hasQuestion?: boolean },
): GuardrailValidationResult {
  const parsed = BidCoachNarrationSchema.safeParse(raw);
  if (!parsed.success) {
    return {
      valid: false,
      reason: `schema_invalid:${parsed.error.issues[0]?.message ?? 'unknown'}`,
    };
  }

  const narration = parsed.data;
  if (options?.hasComparison && !narration.alternativeNote?.trim()) {
    return { valid: false, reason: 'missing_alternative_note' };
  }
  if (options?.hasQuestion && !narration.answerToQuestion?.trim()) {
    return { valid: false, reason: 'missing_question_answer' };
  }

  const allText = [
    narration.headline,
    narration.explanation,
    ...narration.keyPoints,
    narration.alternativeNote ?? '',
    narration.answerToQuestion ?? '',
  ].join('\n');

  // 1. Forbidden level concepts check (word-boundary, case-insensitive)
  for (const term of analysis.forbiddenConcepts) {
    const escaped = term.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const regex = new RegExp(`\\b${escaped}\\b`, 'i');
    if (regex.test(allText)) {
      return { valid: false, reason: `forbidden_concept:${term}` };
    }
  }

  // 2. Contradictory recommendation check
  if (analysis.isYourTurn && analysis.recommendedCall) {
    const rec = analysis.recommendedCall;
    const contradictionPatterns = [
      /\b(?:you should|i recommend|best (?:bid|call) is|recommend(?:ed)?(?: bidding)?|instead,?\s*(?:bid|call|choose))\s+(pass|reveal|redouble|double|[1-7]\s*(?:nt|no\s*trump|spades?|hearts?|diamonds?|clubs?|[shdc♠♥♦♣])?)\b/gi,
      /\b(?:bid|choose|call)\s+([1-7]\s*(?:nt|no\s*trump|spades?|hearts?|diamonds?|clubs?|[shdc♠♥♦♣])|pass|reveal|double|redouble)\s+instead\b/gi,
    ];

    for (const pattern of contradictionPatterns) {
      let match: RegExpExecArray | null;
      while ((match = pattern.exec(allText)) !== null) {
        const mentioned = normalizeCallToken(match[1] ?? '');
        if (!mentioned) continue;
        // Ignore bare level numbers on level_strain levels unless matching exact call
        const recParsed = parseContractBid(rec);
        const isLevelPrefixOfRec =
          recParsed !== null &&
          recParsed.strain !== undefined &&
          mentioned === String(recParsed.level);
        if (mentioned !== rec && !isLevelPrefixOfRec) {
          return {
            valid: false,
            reason: `contradicts_recommendation:${mentioned}_vs_${rec}`,
          };
        }
      }
    }

    // Also check headline opening imperative ("Bid 3NT", "Pass —", "Open 1H")
    const headlineLead = narration.headline.match(
      /^\s*(?:bid|open|overcall|respond|rebid|raise to|choose)\s+([1-7]\s*(?:nt|[shdc♠♥♦♣])|pass|reveal|double|redouble)\b/i,
    );
    if (headlineLead) {
      const headBid = normalizeCallToken(headlineLead[1] ?? '');
      if (headBid && headBid !== rec) {
        return {
          valid: false,
          reason: `headline_contradiction:${headBid}_vs_${rec}`,
        };
      }
    }
  }

  // 3. Verified HCP numeric fidelity check (Levels 3–10)
  if (analysis.level >= 3) {
    const verifiedSet = new Set(analysis.verifiedHcpNumbers);
    const thresholdSet = getAllowedThresholdHcpsForLevel(analysis.level);

    // 3a. Direct self-hand HCP attribution ("you hold 14 HCP", "your 14 HCP", "you have 14 HCP")
    const selfHcpRegex =
      /\b(?:you\s+(?:hold|have)|your\s+hand\s+has|your)\s+(\d{1,2})\s+HCP\b/gi;
    let m: RegExpExecArray | null;
    while ((m = selfHcpRegex.exec(allText)) !== null) {
      const val = Number(m[1]);
      if (
        val !== analysis.handSummary.hcp &&
        val !== analysis.handSummary.effectivePoints
      ) {
        return {
          valid: false,
          reason: `hallucinated_own_hcp:${val}_actual_${analysis.handSummary.hcp}`,
        };
      }
    }

    // 3b. Direct partner HCP attribution when partner sheet is visible
    if (analysis.partnershipSummary.partnerHcp !== null) {
      const partnerHcpRegex =
        /\bpartner(?:'s|’s)?\s+(?:has|holds|shows)?\s*(\d{1,2})\s+HCP\b/gi;
      while ((m = partnerHcpRegex.exec(allText)) !== null) {
        const val = Number(m[1]);
        if (val !== analysis.partnershipSummary.partnerHcp) {
          return {
            valid: false,
            reason: `hallucinated_partner_hcp:${val}_actual_${analysis.partnershipSummary.partnerHcp}`,
          };
        }
      }
    }

    // 3c. Direct combined HCP attribution when partner sheet is visible
    if (analysis.partnershipSummary.combinedHcp !== null) {
      const combinedRegex =
        /\b(?:combined\s+(?:total\s+of\s+)?(\d{1,2})\s+HCP|(\d{1,2})\s+combined\s+HCP)\b/gi;
      while ((m = combinedRegex.exec(allText)) !== null) {
        const val = Number(m[1] ?? m[2]);
        if (
          val !== analysis.partnershipSummary.combinedHcp &&
          val !== analysis.partnershipSummary.effectiveCombinedPoints
        ) {
          return {
            valid: false,
            reason: `hallucinated_combined_hcp:${val}_actual_${analysis.partnershipSummary.combinedHcp}`,
          };
        }
      }
    }

    // 3d. Every explicit "N HCP" mention must be either a verified count or a valid level threshold
    const anyHcpRegex = /(\d{1,2})(?:\s*[-–]\s*(\d{1,2}))?\s*\+?\s*HCP\b/gi;
    while ((m = anyHcpRegex.exec(allText)) !== null) {
      const first = Number(m[1]);
      if (!verifiedSet.has(first) && !thresholdSet.has(first)) {
        return { valid: false, reason: `unverified_hcp_number:${first}` };
      }
      if (m[2] !== undefined) {
        const second = Number(m[2]);
        if (!verifiedSet.has(second) && !thresholdSet.has(second)) {
          return { valid: false, reason: `unverified_hcp_number:${second}` };
        }
      }
    }
  }

  return { valid: true, narration };
}

// ============================================================================
// Default @google/genai Interactions API Client
// ============================================================================

export function createGeminiNarratorClient(apiKey: string): CoachNarratorClient {
  const ai = new GoogleGenAI({ apiKey });

  return {
    async generateNarration({ model, systemInstruction, input, signal }) {
      const interaction = await ai.interactions.create(
        {
          model,
          system_instruction: systemInstruction,
          input,
          store: false,
          generation_config: {
            max_output_tokens: 450,
            thinking_level: 'minimal',
          },
          response_format: {
            type: 'text',
            mime_type: 'application/json',
            schema: NARRATION_JSON_SCHEMA,
          },
        },
        signal ? { signal } : undefined,
      );

      const text = interaction.output_text?.trim();
      if (!text) {
        throw new Error('Gemini returned empty output_text');
      }
      return text;
    },
  };
}

// ============================================================================
// Cache & Daily Budget Service (`BiddingCoachService`)
// ============================================================================

interface CacheEntry {
  response: Omit<AnalyzeBidResponse, 'cached'>;
  expiresAt: number;
}

function buildCacheKey(
  view: SanitizedGameView,
  candidateBid?: BidCall,
  question?: string,
): string {
  const sortedHand = [...view.yourHand]
    .sort((a, b) =>
      a.suit === b.suit ? b.rank - a.rank : a.suit.localeCompare(b.suit),
    )
    .map((c) => `${c.suit}${c.rank}`)
    .join(',');

  const visibleSheets = view.factSheets
    ? Object.fromEntries(
        (['N', 'E', 'S', 'W'] as const).map((seat) => {
          const entry = view.factSheets![seat];
          return [
            seat,
            entry.visible
              ? { suits: entry.suits, hcp: entry.hcp }
              : { visible: false },
          ];
        }),
      )
    : null;

  const payload = JSON.stringify({
    level: view.level,
    phase: view.phase,
    vul: view.vulnerability,
    viewer: view.viewerSeat,
    turn: view.currentTurn,
    hand: sortedHand,
    auction: view.auction,
    sheets: visibleSheets,
    candidateBid: candidateBid ?? null,
    question: question ? question.trim().toLowerCase() : null,
  });

  return crypto.createHash('sha256').update(payload).digest('hex');
}

function buildFactPacketJson(
  analysis: BidAnalysis,
  comparison?: BidComparison,
  question?: string,
): string {
  return JSON.stringify({
    level: analysis.level,
    levelTitle: analysis.levelTitle,
    phase: analysis.phase,
    seat: analysis.seat,
    isYourTurn: analysis.isYourTurn,
    recommendedCall: analysis.recommendedCall,
    recommendedCallDisplay: analysis.recommendedCall
      ? formatBidCall(analysis.recommendedCall)
      : null,
    recommendedCallCompact: analysis.recommendedCall
      ? formatBidCallCompact(analysis.recommendedCall)
      : null,
    recommendedStrain: analysis.recommendedStrain,
    recommendedLabel: analysis.recommendedLabel,
    category: analysis.category,
    engineHeadline: analysis.headline,
    engineReasons: analysis.reasons,
    handSummary:
      analysis.level <= 2
        ? {
            honors: analysis.handSummary.honors,
            suitLengths: analysis.handSummary.suitLengths,
            shapeLabel: analysis.handSummary.shapeLabel,
            longestSuit: analysis.handSummary.longestSuit,
          }
        : analysis.handSummary,
    partnershipSummary: analysis.partnershipSummary,
    auctionDecoded: analysis.auctionDecoded,
    alternatives: analysis.alternatives,
    verifiedHcpNumbers: analysis.verifiedHcpNumbers,
    forbiddenConcepts: analysis.forbiddenConcepts,
    levelRulesSummary: analysis.levelRulesSummary,
    ...(comparison ? { candidateComparison: comparison } : {}),
    ...(question ? { userQuestion: question.trim() } : {}),
  });
}

function utcDayKey(nowMs: number): string {
  return new Date(nowMs).toISOString().slice(0, 10);
}

export class BiddingCoachService {
  private readonly model: string;
  private readonly timeoutMs: number;
  private readonly dailyMaxRequests: number;
  private readonly cacheMaxEntries: number;
  private readonly cacheTtlMs: number;
  private readonly nowFn: () => number;
  private readonly narratorClient: CoachNarratorClient | null;
  private readonly onFallback?: (reason: string, err?: unknown) => void;

  private readonly cache = new Map<string, CacheEntry>();
  private currentDay: string;
  private dailyGeminiCalls = 0;

  constructor(options: BiddingCoachOptions = {}) {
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

  private getCached(key: string): Omit<AnalyzeBidResponse, 'cached'> | null {
    const hit = this.cache.get(key);
    if (!hit) return null;
    if (this.nowFn() > hit.expiresAt) {
      this.cache.delete(key);
      return null;
    }
    // Refresh LRU order
    this.cache.delete(key);
    this.cache.set(key, hit);
    return hit.response;
  }

  private setCached(
    key: string,
    response: Omit<AnalyzeBidResponse, 'cached'>,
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

  async analyze(request: AnalyzeBidRequest): Promise<AnalyzeBidResponse> {
    const { view, candidateBid, question } = request;
    const cacheKey = buildCacheKey(view, candidateBid, question);
    const cached = this.getCached(cacheKey);
    if (cached) {
      return { ...cached, cached: true };
    }

    // 1. Always compute authoritative deterministic analysis server-side
    const analysis = analyzeBid(view);
    const effectiveCandidate =
      candidateBid ??
      (question ? extractBidMentionFromQuestion(question, view) ?? undefined : undefined);
    const comparison =
      effectiveCandidate !== undefined && view.phase === 'bidding'
        ? compareBid(view, effectiveCandidate, analysis)
        : undefined;

    const deterministicNarration = buildDeterministicNarration(
      view,
      analysis,
      comparison,
      question,
    );

    // 2. Skip Gemini when disabled, waiting for turn, or daily cap reached
    this.rolloverDayIfNeeded();
    if (
      !this.narratorClient ||
      !analysis.isYourTurn ||
      this.dailyGeminiCalls >= this.dailyMaxRequests
    ) {
      const result: Omit<AnalyzeBidResponse, 'cached'> = {
        analysis,
        ...(comparison ? { comparison } : {}),
        narration: deterministicNarration,
        source: 'engine',
      };
      this.setCached(cacheKey, result);
      return { ...result, cached: false };
    }

    // 3. Call grounded Gemini narrator with hard timeout + strict post-validation
    this.dailyGeminiCalls += 1;
    let narration: BidCoachNarration = deterministicNarration;
    let source: AnalyzeBidSource = 'engine_fallback';

    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout> | null = null;
    try {
      const timeoutPromise = new Promise<never>((_, reject) => {
        timer = setTimeout(() => {
          controller.abort();
          reject(new Error(`Gemini coach timed out after ${this.timeoutMs}ms`));
        }, this.timeoutMs);
        timer.unref?.();
      });

      const factPacket = buildFactPacketJson(analysis, comparison, question);
      const rawText = await Promise.race([
        this.narratorClient.generateNarration({
          model: this.model,
          systemInstruction: SYSTEM_INSTRUCTION,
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
        const validation = validateGroundedNarration(parsedJson, analysis, {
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

    const result: Omit<AnalyzeBidResponse, 'cached'> = {
      analysis,
      ...(comparison ? { comparison } : {}),
      narration,
      source,
    };

    // Only cache verified Gemini responses (avoid caching transient fallbacks/timeouts)
    if (source === 'gemini_grounded') {
      this.setCached(cacheKey, result);
    }

    return { ...result, cached: false };
  }
}
