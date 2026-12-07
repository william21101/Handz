import { useEffect, useMemo, useRef, useState, type FormEvent } from 'react';
import {
  CheckCircle2,
  Compass,
  Loader2,
  Send,
  ShieldCheck,
  Sparkles,
} from 'lucide-react';
import {
  RANK_LABELS,
  analyzePlay,
  buildPlayPlanSummary,
  comparePlay,
  formatCardLabel,
  type AnalyzePlayResponse,
  type AnalyzePlaySource,
  type Card,
  type PlayAnalysis,
  type PlayCoachNarration,
  type PlayComparison,
  type PlayComparisonVerdict,
  type SanitizedGameView,
  type Suit,
} from '@handz/shared';
import { SuitIcon } from '../cards/SuitIcon';

export interface PlayCoachPanelProps {
  view: SanitizedGameView;
  fourColorDeck: boolean;
}

const VERDICT_LABEL: Record<PlayComparisonVerdict, string> = {
  optimal: 'Optimal',
  equivalent: 'Equivalent',
  reasonable: 'Reasonable',
  suboptimal: 'Suboptimal',
  mistake: 'Mistake',
  blunder: 'Blunder',
  illegal: 'Illegal',
};

const SEAT_SHORT: Record<string, string> = {
  N: 'North',
  E: 'East',
  S: 'South',
  W: 'West',
};

const SUIT_NAME: Record<Suit, string> = {
  S: 'Spades',
  H: 'Hearts',
  D: 'Diamonds',
  C: 'Clubs',
};

async function requestAnalyzePlay(
  payload: {
    view: SanitizedGameView;
    candidateCard?: Card;
    question?: string;
  },
  signal: AbortSignal,
): Promise<AnalyzePlayResponse | null> {
  try {
    const res = await fetch('/api/analyze-play', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(payload),
      signal,
    });
    if (!res.ok) return null;
    return (await res.json()) as AnalyzePlayResponse;
  } catch {
    return null;
  }
}

function CardPill({
  card,
  fourColorDeck,
  size = 'md',
}: {
  card: Card;
  fourColorDeck: boolean;
  size?: 'sm' | 'md';
}) {
  return (
    <span
      className={`inline-flex items-center gap-0.5 font-extrabold tabular-nums leading-none ${
        size === 'md' ? 'text-base' : 'text-xs'
      }`}
    >
      <span>{RANK_LABELS[card.rank]}</span>
      <SuitIcon
        suit={card.suit}
        fourColorDeck={fourColorDeck}
        surface="ui"
        size={size === 'md' ? 14 : 11}
      />
    </span>
  );
}

/**
 * Solo-only Interactive Card Play Coach rendered inside HelpOverlay during trick play
 * across all Handz levels (Levels 1–10 and Quick Play).
 *
 * Non-spoiling by default:
 * 1. Immediately renders an instant ($0) Play Plan Snapshot (contract goal, role & seat,
 *    opponent trumps out, known voids, sure winners, and finesse radar).
 * 2. Keeps the exact recommended card hidden behind an explicit "Analyze My Play" button.
 * 3. On click, reveals the engine-verified card (2nd hand low, 3rd hand high, finesses,
 *    cover an honor, standard defense, and Tricks 7–13 fair-info endgame minimax) and
 *    upgrades prose via POST /api/analyze-play with strict guardrails.
 * 4. Supports interactive "Why not [Card]?" comparison chips and follow-up questions.
 */
export function PlayCoachPanel({ view, fourColorDeck }: PlayCoachPanelProps) {
  const plan = useMemo(() => buildPlayPlanSummary(view), [view]);

  // Reset reveal / interactive state whenever trick, turn, deal, or legal cards change
  const trickSig = view.currentTrick
    .map((p) => `${p.seat}:${p.card.suit}${p.card.rank}`)
    .join(',');
  const positionKey = `${view.dealNumber}:${view.level}:${view.completedTricksCount}:${view.currentTurn}:${view.canAct ? 1 : 0}:${trickSig}:${view.legalCards.length}`;

  const [revealed, setRevealed] = useState(false);
  const [analysis, setAnalysis] = useState<PlayAnalysis | null>(null);
  const [loading, setLoading] = useState(false);
  const [narration, setNarration] = useState<PlayCoachNarration | null>(null);
  const [source, setSource] = useState<AnalyzePlaySource>('engine');

  const [selectedAltCard, setSelectedAltCard] = useState<Card | null>(null);
  const [altComparison, setAltComparison] = useState<PlayComparison | null>(
    null,
  );
  const [altNote, setAltNote] = useState<string | null>(null);
  const [altLoading, setAltLoading] = useState(false);

  const [questionInput, setQuestionInput] = useState('');
  const [askedQuestion, setAskedQuestion] = useState<string | null>(null);
  const [questionAnswer, setQuestionAnswer] = useState<string | null>(null);
  const [questionLoading, setQuestionLoading] = useState(false);

  const activeAbortRef = useRef<AbortController | null>(null);

  useEffect(() => {
    activeAbortRef.current?.abort();
    activeAbortRef.current = null;
    setRevealed(false);
    setAnalysis(null);
    setLoading(false);
    setNarration(null);
    setSource('engine');
    setSelectedAltCard(null);
    setAltComparison(null);
    setAltNote(null);
    setAltLoading(false);
    setQuestionInput('');
    setAskedQuestion(null);
    setQuestionAnswer(null);
    setQuestionLoading(false);
  }, [positionKey]);

  useEffect(() => {
    return () => {
      activeAbortRef.current?.abort();
    };
  }, []);

  const ensureLocalAnalysis = (): PlayAnalysis => {
    if (analysis) return analysis;
    const computed = analyzePlay(view);
    setAnalysis(computed);
    return computed;
  };

  const handleAnalyzeClick = async () => {
    const local = ensureLocalAnalysis();
    setRevealed(true);

    // Forced singleton needs no network call unless user asks a question
    if (local.confidence === 'forced') {
      setSource('engine');
      setLoading(false);
      return;
    }

    setLoading(true);
    activeAbortRef.current?.abort();
    const controller = new AbortController();
    activeAbortRef.current = controller;

    const data = await requestAnalyzePlay({ view }, controller.signal);
    if (controller.signal.aborted) return;

    if (data) {
      setAnalysis(data.analysis);
      setNarration(data.narration);
      setSource(data.source);
    } else {
      setSource('engine');
    }
    setLoading(false);
  };

  const handleCompareAlternative = async (card: Card) => {
    const localAnalysis = ensureLocalAnalysis();
    const localComp = comparePlay(view, card, localAnalysis);
    setLoading(false);
    setSelectedAltCard(card);
    setAltComparison(localComp);
    setAltNote(`${localComp.headline}. ${localComp.explanation}`);
    setAltLoading(true);

    activeAbortRef.current?.abort();
    const controller = new AbortController();
    activeAbortRef.current = controller;

    const data = await requestAnalyzePlay(
      { view, candidateCard: card },
      controller.signal,
    );
    if (controller.signal.aborted) return;

    if (data?.comparison) {
      setAltComparison(data.comparison);
    }
    if (data?.narration.alternativeNote) {
      setAltNote(data.narration.alternativeNote);
    }
    if (data?.source) {
      setSource(data.source);
    }
    setAltLoading(false);
  };

  const handleAskQuestion = async (e: FormEvent) => {
    e.preventDefault();
    const trimmed = questionInput.trim();
    if (!trimmed) return;

    const localAnalysis = ensureLocalAnalysis();
    setLoading(false);
    setRevealed(true);
    setAskedQuestion(trimmed);
    setQuestionAnswer(null);
    setQuestionLoading(true);

    activeAbortRef.current?.abort();
    const controller = new AbortController();
    activeAbortRef.current = controller;

    const data = await requestAnalyzePlay(
      { view, question: trimmed },
      controller.signal,
    );
    if (controller.signal.aborted) return;

    if (data) {
      setAnalysis(data.analysis);
      setNarration(data.narration);
      setSource(data.source);
      setQuestionAnswer(
        data.narration.answerToQuestion ??
          `${data.narration.headline} ${data.narration.explanation}`,
      );
    } else {
      setQuestionAnswer(
        `${localAnalysis.headline}. ${localAnalysis.explanation}`,
      );
    }
    setQuestionInput('');
    setQuestionLoading(false);
  };

  const roleLabel =
    plan.role === 'declarer_dummy'
      ? 'Playing Dummy'
      : plan.role === 'declarer'
        ? 'Declarer'
        : 'Defender';
  const seatOrdinal =
    plan.trickPosition === 1
      ? '1st Seat'
      : plan.trickPosition === 2
        ? '2nd Seat'
        : plan.trickPosition === 3
          ? '3rd Seat'
          : '4th Seat';

  const displayHeadline = narration?.headline ?? analysis?.headline ?? '';
  const displayPoints =
    narration?.keyPoints && narration.keyPoints.length > 0
      ? narration.keyPoints
      : (analysis?.keyPoints ?? []);
  const displayExplanation =
    narration?.explanation ?? analysis?.explanation ?? '';
  const hasDistinctExplanation = Boolean(
    displayExplanation.trim().length > 0 &&
      displayExplanation.trim() !== displayPoints.join(' ').trim(),
  );

  return (
    <div data-testid="play-coach-panel" className="space-y-2.5">
      {/* 1. Non-Spoiling Play Plan Snapshot (Instant, $0) */}
      <article
        data-testid="play-plan-summary"
        data-help-kind="advice"
        className="rounded-lg border-[1.5px] border-[var(--hz-advice-border)] bg-[var(--hz-advice-bg)] p-2.5 text-[var(--hz-advice-text)]"
      >
        <div className="flex items-center justify-between gap-1.5">
          <span className="inline-flex items-center gap-1 rounded-full border border-[var(--hz-advice-border)] bg-[var(--hz-advice-badge-bg)] px-2 py-0.5 text-[10px] font-bold uppercase tracking-wider text-[var(--hz-advice-badge-text)]">
            <Compass className="h-2.5 w-2.5" aria-hidden="true" />
            PLAY PLAN
          </span>
          <span className="text-[11px] font-bold tabular-nums opacity-90">
            {seatOrdinal} · {roleLabel}
          </span>
        </div>

        {/* Contract & Trick Goal */}
        <p className="mt-1.5 text-xs font-semibold leading-snug">
          {plan.role === 'defender' ? 'Goal to set: ' : 'Goal: '}
          <span className="tabular-nums">
            {plan.tricksNeeded === 0
              ? plan.role === 'defender'
                ? 'Contract already defeated!'
                : 'Contract already made!'
              : `Need ${plan.tricksNeeded} more of ${plan.remainingTricks} remaining`}
          </span>
          <span className="font-normal opacity-80">
            {' '}
            (Us {plan.ourTricks} · Them {plan.theirTricks})
          </span>
        </p>

        {/* Current trick state */}
        <p className="mt-1 text-[11px] leading-snug opacity-90">
          {plan.currentTrickSummary}
        </p>

        {/* Compact fair-info counters: trumps out, sure winners, voids, partner suit */}
        <div className="mt-2 flex flex-wrap items-center gap-1.5 text-[11px] font-semibold">
          {plan.opponentsTrumpsOut !== null && plan.trumpSuit && (
            <span
              data-testid="play-coach-trumps-out"
              className="inline-flex items-center gap-1 rounded-md border border-[var(--hz-advice-border)]/50 bg-[var(--hz-surface)] px-1.5 py-0.5 text-[var(--hz-text)]"
            >
              <SuitIcon
                suit={plan.trumpSuit}
                fourColorDeck={fourColorDeck}
                surface="ui"
                size={11}
              />
              <span className="tabular-nums">
                {plan.opponentsTrumpsOut === 0
                  ? 'Opps out of trumps'
                  : `${plan.opponentsTrumpsOut} opp ${plan.opponentsTrumpsOut === 1 ? 'trump' : 'trumps'} out`}
              </span>
            </span>
          )}

          {plan.sureWinners !== null && (
            <span className="inline-flex items-center rounded-md border border-[var(--hz-advice-border)]/50 bg-[var(--hz-surface)] px-1.5 py-0.5 tabular-nums text-[var(--hz-text)]">
              {plan.sureWinners} sure {plan.sureWinners === 1 ? 'winner' : 'winners'}
            </span>
          )}

          {plan.partnerBidSuit && (
            <span className="inline-flex items-center gap-1 rounded-md border border-[var(--hz-advice-border)]/50 bg-[var(--hz-surface)] px-1.5 py-0.5 text-[var(--hz-text)]">
              Partner bid {SUIT_NAME[plan.partnerBidSuit]}
            </span>
          )}

          {plan.knownVoids.slice(0, 3).map((v) => (
            <span
              key={`${v.seat}-${v.suit}`}
              data-testid="play-coach-void-pill"
              className="inline-flex items-center gap-0.5 rounded-md border border-[var(--hz-advice-border)]/60 bg-[var(--hz-advice-badge-bg)]/70 px-1.5 py-0.5 text-[10px] font-bold text-[var(--hz-advice-badge-text)]"
            >
              {SEAT_SHORT[v.seat]} void{' '}
              <SuitIcon
                suit={v.suit}
                fourColorDeck={fourColorDeck}
                surface="ui"
                size={10}
              />
            </span>
          ))}
        </div>

        {/* Non-spoiling finesse radar for declarer side */}
        {plan.finesseOpportunities.length > 0 && (
          <div
            data-testid="play-coach-finesse-radar"
            className="mt-2 space-y-1 border-t border-[var(--hz-advice-border)]/35 pt-1.5 text-[11px] leading-snug"
          >
            {plan.finesseOpportunities.map((item) => (
              <p key={item.suit} className="font-medium">
                <span className="font-bold">{item.pattern}:</span> {item.summary}
              </p>
            ))}
          </div>
        )}
      </article>

      {/* 2. Waiting state or Explicit Non-Spoiling Reveal CTA */}
      {!view.canAct ? (
        <article
          data-testid="play-coach-waiting"
          data-help-kind="advice"
          className="rounded-lg border border-[var(--hz-advice-border)]/70 bg-[var(--hz-advice-bg)]/70 p-2.5 text-xs leading-relaxed text-[var(--hz-advice-text)]"
        >
          {plan.waitingTip ?? 'Waiting for the current turn to finish.'}
        </article>
      ) : !revealed ? (
        <div className="rounded-lg border border-dashed border-[var(--hz-advice-border)] bg-[var(--hz-advice-bg)]/60 p-3 text-center">
          <p className="text-[11px] leading-relaxed text-[var(--hz-advice-text)]">
            Plan your card first, or reveal the verified coach recommendation:
          </p>
          <button
            type="button"
            onClick={handleAnalyzeClick}
            data-testid="play-coach-analyze-btn"
            className="mt-2 inline-flex w-full cursor-pointer items-center justify-center gap-1.5 rounded-lg border-[1.5px] border-[var(--hz-advice-border)] bg-[var(--hz-advice-badge-bg)] px-3 py-2 text-xs font-bold text-[var(--hz-advice-badge-text)] shadow-xs transition-colors hover:brightness-95 hz-focus-ring"
          >
            <Sparkles className="h-3.5 w-3.5" aria-hidden="true" />
            <span>Analyze My Play</span>
          </button>
        </div>
      ) : (
        analysis &&
        analysis.recommendedCard && (
          /* 3. Revealed Engine-Verified Recommendation Card */
          <article
            data-testid="play-coach-recommendation-card"
            data-help-kind="advice"
            className="space-y-2.5 rounded-lg border-[1.5px] border-[var(--hz-advice-border)] bg-[var(--hz-advice-bg)] p-2.5 text-[var(--hz-advice-text)]"
          >
            <div className="flex flex-wrap items-center justify-between gap-1.5">
              <div className="flex flex-wrap items-center gap-1.5">
                <span
                  data-testid="play-coach-recommended-card"
                  className="inline-flex items-center gap-1 rounded-md border-[1.5px] border-[var(--hz-border-strong)] bg-[var(--hz-surface)] px-2.5 py-1 text-[var(--hz-text)] shadow-xs"
                >
                  <CardPill
                    card={analysis.recommendedCard}
                    fourColorDeck={fourColorDeck}
                    size="md"
                  />
                </span>
                <span
                  data-testid="play-coach-principle-badge"
                  className="inline-flex items-center rounded-full border border-[var(--hz-advice-border)] bg-[var(--hz-advice-badge-bg)] px-2 py-0.5 text-[10px] font-bold uppercase tracking-wider text-[var(--hz-advice-badge-text)]"
                >
                  {analysis.principleLabel}
                </span>
              </div>

              <span
                data-testid="play-coach-source-badge"
                className="inline-flex items-center gap-1 text-[10px] font-semibold opacity-80"
              >
                {loading ? (
                  <>
                    <Loader2 className="h-3 w-3 animate-spin" aria-hidden="true" />
                    <span>Refining…</span>
                  </>
                ) : source === 'gemini_grounded' ? (
                  <>
                    <ShieldCheck className="h-3 w-3" aria-hidden="true" />
                    <span>Verified Coach</span>
                  </>
                ) : analysis.endgameSummary ? (
                  <>
                    <CheckCircle2 className="h-3 w-3" aria-hidden="true" />
                    <span>Endgame Search</span>
                  </>
                ) : (
                  <>
                    <CheckCircle2 className="h-3 w-3" aria-hidden="true" />
                    <span>Play Engine</span>
                  </>
                )}
              </span>
            </div>

            <h3 className="text-xs font-bold leading-snug">{displayHeadline}</h3>

            {hasDistinctExplanation && (
              <p className="text-xs leading-relaxed">{displayExplanation}</p>
            )}

            {displayPoints.length > 0 && (
              <ul className="list-disc space-y-1 pl-4 text-[11px] leading-snug opacity-95">
                {displayPoints.map((pt, idx) => (
                  <li key={idx}>{pt}</li>
                ))}
              </ul>
            )}

            {/* Quantitative Endgame Search strip (Tricks 7–13) */}
            {analysis.endgameSummary && (
              <div
                data-testid="play-coach-endgame-metrics"
                className="rounded-md border border-[var(--hz-advice-border)]/50 bg-[var(--hz-surface)]/80 px-2 py-1.5 text-[11px] text-[var(--hz-text)]"
              >
                <div className="flex items-center justify-between gap-2 font-semibold tabular-nums">
                  <span>
                    Expected:{' '}
                    <strong>
                      {analysis.endgameSummary.expectedTotalTricks.toFixed(1)}{' '}
                      tricks
                    </strong>
                  </span>
                  <span>
                    {plan.role === 'defender' ? 'Set' : 'Make'}:{' '}
                    <strong>
                      {Math.round(analysis.endgameSummary.goalSuccessRate * 100)}%
                    </strong>
                  </span>
                </div>
                <p className="mt-0.5 text-[10px] text-[var(--hz-text-secondary)]">
                  {analysis.endgameSummary.exactSingleWorld
                    ? 'Exact double-dummy endgame solution'
                    : `Solved across ${analysis.endgameSummary.worldsSolved} fair-info consistent hands`}
                </p>
              </div>
            )}

            {/* 4. Interactive "Why not [Card]?" Comparison Chips */}
            {analysis.alternativeCards.length > 0 && (
              <div className="border-t border-[var(--hz-advice-border)]/35 pt-2">
                <p className="mb-1.5 text-[10px] font-bold uppercase tracking-wider opacity-85">
                  Compare alternatives
                </p>
                <div className="flex flex-wrap gap-1.5">
                  {analysis.alternativeCards.map((alt) => {
                    const key = `${alt.suit}${alt.rank}`;
                    const isSelected =
                      selectedAltCard?.suit === alt.suit &&
                      selectedAltCard?.rank === alt.rank;
                    return (
                      <button
                        key={key}
                        type="button"
                        data-testid={`play-coach-why-not-${key}`}
                        onClick={() => handleCompareAlternative(alt)}
                        className={`inline-flex cursor-pointer items-center gap-1 rounded-full border px-2 py-0.5 text-[11px] font-semibold transition-colors hz-focus-ring ${
                          isSelected
                            ? 'border-[var(--hz-border-strong)] bg-[var(--hz-surface)] text-[var(--hz-text)] shadow-xs'
                            : 'border-[var(--hz-advice-border)]/70 bg-[var(--hz-surface)]/75 text-[var(--hz-advice-text)] hover:bg-[var(--hz-surface)]'
                        }`}
                      >
                        <span>Why not</span>
                        <CardPill
                          card={alt}
                          fourColorDeck={fourColorDeck}
                          size="sm"
                        />
                        <span>?</span>
                      </button>
                    );
                  })}
                </div>

                {altComparison && altNote && (
                  <div
                    data-testid="play-coach-alt-comparison"
                    className="mt-2 rounded-md border border-[var(--hz-advice-border)]/50 bg-[var(--hz-surface)] p-2 text-[11px] leading-snug text-[var(--hz-text)]"
                  >
                    <div className="mb-1 flex items-center justify-between gap-2">
                      <span className="font-bold">
                        {formatCardLabel(altComparison.candidateCard)} ·{' '}
                        {VERDICT_LABEL[altComparison.verdict]}
                      </span>
                      {altLoading && (
                        <Loader2
                          className="h-3 w-3 animate-spin text-[var(--hz-text-muted)]"
                          aria-hidden="true"
                        />
                      )}
                    </div>
                    <p className="text-[var(--hz-text-secondary)]">{altNote}</p>
                  </div>
                )}
              </div>
            )}

            {/* 5. Follow-up Question Input */}
            <form
              onSubmit={handleAskQuestion}
              className="border-t border-[var(--hz-advice-border)]/35 pt-2"
            >
              <label
                htmlFor="play-coach-question-input"
                className="mb-1 block text-[10px] font-bold uppercase tracking-wider opacity-85"
              >
                Ask Coach
              </label>
              <div className="flex items-center gap-1.5">
                <input
                  id="play-coach-question-input"
                  data-testid="play-coach-question-input"
                  type="text"
                  maxLength={240}
                  value={questionInput}
                  onChange={(e) => setQuestionInput(e.target.value)}
                  placeholder="e.g. Why 2nd hand low? Should I finesse?"
                  className="min-w-0 flex-1 rounded-md border border-[var(--hz-advice-border)]/70 bg-[var(--hz-surface)] px-2 py-1 text-xs text-[var(--hz-text)] placeholder:text-[var(--hz-text-muted)] focus:border-[var(--hz-border-strong)] focus:outline-none"
                />
                <button
                  type="submit"
                  data-testid="play-coach-question-submit"
                  disabled={!questionInput.trim() || questionLoading}
                  aria-label="Ask play coach"
                  className="inline-flex h-7 w-7 shrink-0 cursor-pointer items-center justify-center rounded-md border border-[var(--hz-advice-border)] bg-[var(--hz-advice-badge-bg)] text-[var(--hz-advice-badge-text)] transition-colors hover:brightness-95 disabled:cursor-not-allowed disabled:opacity-45 hz-focus-ring"
                >
                  {questionLoading ? (
                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                  ) : (
                    <Send className="h-3.5 w-3.5" />
                  )}
                </button>
              </div>
            </form>

            {askedQuestion && (
              <div
                data-testid="play-coach-qa-answer"
                className="rounded-md border border-[var(--hz-advice-border)]/50 bg-[var(--hz-surface)] p-2 text-[11px] leading-snug text-[var(--hz-text)]"
              >
                <p className="font-bold text-[var(--hz-text)]">
                  Q: {askedQuestion}
                </p>
                <p className="mt-1 text-[var(--hz-text-secondary)]">
                  {questionLoading
                    ? 'Checking verified play analysis…'
                    : questionAnswer}
                </p>
              </div>
            )}
          </article>
        )
      )}
    </div>
  );
}
