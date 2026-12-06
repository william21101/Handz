import { useEffect, useMemo, useRef, useState, type FormEvent } from 'react';
import {
  CheckCircle2,
  Lightbulb,
  Loader2,
  Send,
  ShieldCheck,
  Sparkles,
} from 'lucide-react';
import {
  analyzeBid,
  compareBid,
  formatBidCall,
  formatBidCallCompact,
  formatStrainLabel,
  type AnalyzeBidResponse,
  type AnalyzeBidSource,
  type BidAlternativeVerdict,
  type BidCall,
  type BidCoachNarration,
  type BidComparison,
  type SanitizedGameView,
  type Suit,
} from '@handz/shared';
import { SuitIcon } from '../cards/SuitIcon';

export interface BiddingCoachPanelProps {
  view: SanitizedGameView;
  fourColorDeck: boolean;
}

const VERDICT_LABEL: Record<BidAlternativeVerdict, string> = {
  optimal: 'Optimal',
  reasonable: 'Reasonable',
  underbid: 'Underbid',
  overbid: 'Overbid',
  wrong_strain: 'Wrong Strain',
  risky: 'Risky',
  missed_fit: 'Missed Fit',
  missed_double: 'Missed Double',
  missed_reveal: 'Missed Reveal',
  illegal: 'Illegal',
};

const SUIT_ORDER: readonly Suit[] = ['S', 'H', 'D', 'C'];

async function requestAnalyzeBid(
  payload: {
    view: SanitizedGameView;
    candidateBid?: BidCall;
    question?: string;
  },
  signal: AbortSignal,
): Promise<AnalyzeBidResponse | null> {
  try {
    const res = await fetch('/api/analyze-bid', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(payload),
      signal,
    });
    if (!res.ok) return null;
    return (await res.json()) as AnalyzeBidResponse;
  } catch {
    return null;
  }
}

/**
 * Solo-only Interactive Bidding Coach rendered inside HelpOverlay's Light Green Advice tab
 * during 'bidding' and 'choose_strain' phases on Levels 2–10.
 *
 * Non-spoiling by default:
 * 1. Immediately renders level-appropriate Hand Breakdown & Decoded Auction ($0, instant).
 * 2. Keeps the exact recommended call hidden behind an explicit "Analyze My Bid" button.
 * 3. On click, shows the verified deterministic recommendation immediately and upgrades
 *    seamlessly via POST /api/analyze-bid (grounded Gemini narrator with strict guardrails).
 * 4. Offers "Why not...?" comparison chips and a follow-up question input.
 */
export function BiddingCoachPanel({
  view,
  fourColorDeck,
}: BiddingCoachPanelProps) {
  const analysis = useMemo(() => analyzeBid(view), [view]);

  // Reset reveal / interactive state whenever the turn, auction, deal, phase, or level changes
  const positionKey = `${view.dealNumber}:${view.level}:${view.phase}:${view.currentTurn}:${view.auction.length}:${view.highestBid?.level ?? ''}:${view.highestBid?.strain ?? ''}:${view.highestBid?.doubled ?? ''}`;

  const [revealed, setRevealed] = useState(false);
  const [loading, setLoading] = useState(false);
  const [narration, setNarration] = useState<BidCoachNarration | null>(null);
  const [source, setSource] = useState<AnalyzeBidSource>('engine');

  const [selectedAltBid, setSelectedAltBid] = useState<BidCall | null>(null);
  const [altComparison, setAltComparison] = useState<BidComparison | null>(null);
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
    setLoading(false);
    setNarration(null);
    setSource('engine');
    setSelectedAltBid(null);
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

  const isLevel2 = view.level === 2;
  const h = analysis.handSummary;
  const p = analysis.partnershipSummary;

  const handleAnalyzeClick = async () => {
    setRevealed(true);
    setLoading(true);
    activeAbortRef.current?.abort();
    const controller = new AbortController();
    activeAbortRef.current = controller;

    const data = await requestAnalyzeBid({ view }, controller.signal);
    if (controller.signal.aborted) return;

    if (data) {
      setNarration(data.narration);
      setSource(data.source);
    } else {
      setSource('engine');
    }
    setLoading(false);
  };

  const handleCompareAlternative = async (bid: BidCall) => {
    const localComp = compareBid(view, bid, analysis);
    setSelectedAltBid(bid);
    setAltComparison(localComp);
    setAltNote(`${localComp.headline} ${localComp.explanation}`);
    setAltLoading(true);

    activeAbortRef.current?.abort();
    const controller = new AbortController();
    activeAbortRef.current = controller;

    const data = await requestAnalyzeBid(
      { view, candidateBid: bid },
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

    setRevealed(true);
    setAskedQuestion(trimmed);
    setQuestionAnswer(null);
    setQuestionLoading(true);

    activeAbortRef.current?.abort();
    const controller = new AbortController();
    activeAbortRef.current = controller;

    const data = await requestAnalyzeBid(
      { view, question: trimmed },
      controller.signal,
    );
    if (controller.signal.aborted) return;

    if (data) {
      setNarration(data.narration);
      setSource(data.source);
      setQuestionAnswer(
        data.narration.answerToQuestion ??
          `${data.narration.headline} ${data.narration.explanation}`,
      );
    } else {
      // Offline / static fallback: deterministic explanation
      setQuestionAnswer(
        `${analysis.headline} ${analysis.reasons.join(' ')}`.trim(),
      );
    }
    setQuestionInput('');
    setQuestionLoading(false);
  };

  const displayHeadline = narration?.headline ?? analysis.headline;
  const displayPoints =
    narration?.keyPoints && narration.keyPoints.length > 0
      ? narration.keyPoints
      : analysis.reasons;
  const hasDistinctExplanation = Boolean(
    narration?.explanation &&
      narration.explanation.trim().length > 0 &&
      narration.explanation.trim() !== displayPoints.join(' ').trim(),
  );
  const recentDecoded = analysis.auctionDecoded.slice(-6);

  return (
    <div
      data-testid="bidding-coach-panel"
      className="space-y-2.5"
    >
      {/* 1. Non-Spoiling Hand & Partnership Breakdown (Instant, $0) */}
      <article
        data-testid="help-advice-card"
        data-help-kind="advice"
        className="rounded-lg border-[1.5px] border-[var(--hz-advice-border)] bg-[var(--hz-advice-bg)] p-2.5 text-[var(--hz-advice-text)]"
      >
        <div className="flex items-center justify-between gap-1.5">
          <span className="inline-flex items-center gap-1 rounded-full border border-[var(--hz-advice-border)] bg-[var(--hz-advice-badge-bg)] px-2 py-0.5 text-[10px] font-bold uppercase tracking-wider text-[var(--hz-advice-badge-text)]">
            <Lightbulb className="h-2.5 w-2.5" aria-hidden="true" />
            HAND BREAKDOWN
          </span>
          <span className="text-[11px] font-bold tabular-nums opacity-90">
            {isLevel2
              ? `${h.honors} Honors (10–A)`
              : `${h.hcp} HCP · ${h.shapeLabel}`}
          </span>
        </div>

        {/* Suit lengths strip */}
        <div className="mt-2 flex flex-wrap items-center gap-1.5 text-xs font-bold tabular-nums">
          {SUIT_ORDER.map((suit) => (
            <span
              key={suit}
              className="inline-flex items-center gap-0.5 rounded-md border border-[var(--hz-advice-border)]/50 bg-[var(--hz-surface)] px-1.5 py-0.5 text-[var(--hz-text)]"
            >
              <SuitIcon
                suit={suit}
                fourColorDeck={fourColorDeck}
                surface="ui"
                size={12}
              />
              <span>{h.suitLengths[suit]}</span>
            </span>
          ))}
          {!isLevel2 && (
            <span className="text-[11px] font-semibold opacity-85">
              {h.balanced ? 'Balanced' : 'Unbalanced'}
              {view.level >= 4 ? ` · ${h.aces}A` : ''}
            </span>
          )}
        </div>

        {/* Partnership / Fit context */}
        <div
          data-testid="coach-partnership-summary"
          className="mt-2 space-y-1 border-t border-[var(--hz-advice-border)]/35 pt-1.5 text-xs leading-snug"
        >
          {p.partnerSheetVisible ? (
            <>
              <p className="font-semibold">
                {p.fitLength >= 8 && p.bestStrain && p.bestStrain !== 'NT'
                  ? `Fit: ${p.fitLength}-card ${formatStrainLabel(p.bestStrain)}`
                  : 'No 8+ card fit (No Trump best)'}
                {!isLevel2 && p.combinedHcp !== null && (
                  <>
                    {' · '}
                    <span className="tabular-nums">
                      {p.combinedHcp} combined HCP
                      {h.distributionPoints > 0 && p.effectiveCombinedPoints !== null
                        ? ` (${p.effectiveCombinedPoints} eff.)`
                        : ''}
                    </span>
                  </>
                )}
              </p>
            </>
          ) : view.level === 9 ? (
            <p className="font-medium">
              Partner’s Fact Sheet is hidden — use Reveal (R) with under 15 HCP, or bid naturally with 15+ HCP to stay concealed.
            </p>
          ) : (
            <p className="font-medium">
              Partner:{' '}
              <strong>{p.partnerInferredRange ?? 'Has not bid yet'}</strong>
              {p.bestStrain && p.bestStrain !== 'NT' && p.fitLength >= 8
                ? ` · Agreed ${p.fitLength}+ ${formatStrainLabel(p.bestStrain)}`
                : ''}
            </p>
          )}

          {view.level >= 7 && (p.ourSideVulnerable || p.opponentsVulnerable) && (
            <p className="text-[11px] font-semibold opacity-85">
              Vulnerability:{' '}
              {p.ourSideVulnerable && p.opponentsVulnerable
                ? 'Both sides vulnerable'
                : p.ourSideVulnerable
                  ? 'Your side is vulnerable'
                  : 'Opponents are vulnerable'}
            </p>
          )}
        </div>
      </article>

      {/* 2. Decoded Auction So Far (Non-Spoiling, Instant, $0) */}
      {recentDecoded.length > 0 && (
        <article
          data-testid="coach-auction-decoded"
          data-help-kind="advice"
          className="rounded-lg border-[1.5px] border-[var(--hz-advice-border)] bg-[var(--hz-advice-bg)] p-2.5 text-[var(--hz-advice-text)]"
        >
          <div className="mb-1.5 flex items-center justify-between gap-2">
            <span className="text-[10px] font-bold uppercase tracking-wider opacity-85">
              Auction Decoded
            </span>
            {analysis.auctionDecoded.length > recentDecoded.length && (
              <span className="text-[10px] opacity-75">
                Last {recentDecoded.length} of {analysis.auctionDecoded.length}
              </span>
            )}
          </div>
          <ul className="space-y-1 text-[11px] leading-snug">
            {recentDecoded.map((entry) => (
              <li
                key={`${entry.index}-${entry.seat}-${entry.bid}`}
                className="flex items-start gap-1.5"
              >
                <span className="mt-0.5 inline-flex shrink-0 items-center gap-0.5 rounded bg-[var(--hz-surface)] px-1.5 py-0.25 font-mono text-[10px] font-bold text-[var(--hz-text)]">
                  <span>{entry.seat}:</span>
                  <span>{formatBidCallCompact(entry.bid)}</span>
                  {entry.isArtificial && (
                    <span
                      title="Artificial call"
                      className="text-[9px] text-[var(--hz-highlight)]"
                    >
                      *
                    </span>
                  )}
                </span>
                <span className="min-w-0 flex-1">{entry.meaning}</span>
              </li>
            ))}
          </ul>
        </article>
      )}

      {/* 3. Non-Spoiling Reveal Button OR Verified Recommendation Card */}
      {!analysis.isYourTurn ? (
        <div
          data-testid="coach-waiting-notice"
          className="rounded-lg border border-[var(--hz-advice-border)]/60 bg-[var(--hz-advice-bg)]/60 px-2.5 py-2 text-xs text-[var(--hz-advice-text)]"
        >
          {analysis.headline}
        </div>
      ) : !revealed ? (
        <div
          data-testid="coach-reveal-prompt"
          className="rounded-lg border-[1.5px] border-dashed border-[var(--hz-advice-border)] bg-[var(--hz-surface)] p-2.5 text-center"
        >
          <p className="text-[11px] text-[var(--hz-text-secondary)]">
            Think through your call first, or reveal the verified coach recommendation:
          </p>
          <button
            type="button"
            data-testid="coach-analyze-btn"
            onClick={handleAnalyzeClick}
            className="mt-2 inline-flex w-full items-center justify-center gap-1.5 rounded-lg border border-[var(--hz-advice-border)] bg-[var(--hz-advice-badge-bg)] px-3 py-1.5 text-xs font-bold text-[var(--hz-advice-badge-text)] transition-opacity hover:opacity-90 hz-focus-ring"
          >
            <Sparkles className="h-3.5 w-3.5" aria-hidden="true" />
            {view.phase === 'choose_strain'
              ? 'Suggest Best Supersuit'
              : 'Analyze My Bid'}
          </button>
        </div>
      ) : (
        <article
          data-testid="coach-recommendation-card"
          data-help-kind="advice"
          className="rounded-lg border-[1.5px] border-[var(--hz-advice-border)] bg-[var(--hz-advice-bg)] p-2.5 text-[var(--hz-advice-text)]"
        >
          {/* Header with Exact Verified Call & Provenance Badge */}
          <div className="flex flex-wrap items-center justify-between gap-1.5">
            <div className="flex items-center gap-1.5">
              <span
                data-testid="coach-recommended-bid"
                className="inline-flex items-center gap-1 rounded-md border border-[var(--hz-advice-border)] bg-[var(--hz-surface)] px-2 py-0.5 text-xs font-extrabold text-[var(--hz-text)]"
              >
                <CheckCircle2
                  className="h-3.5 w-3.5 text-[var(--hz-highlight)]"
                  aria-hidden="true"
                />
                {analysis.recommendedLabel}
              </span>
            </div>

            <span
              data-testid="coach-source-badge"
              className="inline-flex items-center gap-1 rounded-full bg-[var(--hz-surface)]/80 px-2 py-0.5 text-[10px] font-semibold text-[var(--hz-text-secondary)]"
            >
              {loading ? (
                <>
                  <Loader2 className="h-2.5 w-2.5 animate-spin" aria-hidden="true" />
                  Coaching…
                </>
              ) : source === 'gemini_grounded' ? (
                <>
                  <Sparkles className="h-2.5 w-2.5 text-[var(--hz-highlight)]" aria-hidden="true" />
                  Verified Coach
                </>
              ) : (
                <>
                  <ShieldCheck className="h-2.5 w-2.5 text-[var(--hz-highlight)]" aria-hidden="true" />
                  Engine Verified
                </>
              )}
            </span>
          </div>

          <h3 className="mt-2 text-xs font-bold leading-snug">
            {displayHeadline}
          </h3>

          {hasDistinctExplanation && narration?.explanation && (
            <p className="mt-1 text-xs leading-relaxed opacity-95">
              {narration.explanation}
            </p>
          )}

          {displayPoints.length > 0 && (
            <ul className="mt-1.5 list-disc space-y-1 pl-4 text-[11px] leading-relaxed">
              {displayPoints.map((pt, idx) => (
                <li key={idx}>{pt}</li>
              ))}
            </ul>
          )}

          {/* 4. Interactive "Why not...?" Comparison Chips */}
          {view.phase === 'bidding' && analysis.alternatives.length > 0 && (
            <div className="mt-2.5 border-t border-[var(--hz-advice-border)]/35 pt-2">
              <p className="mb-1.5 text-[10px] font-bold uppercase tracking-wider opacity-80">
                Compare an Alternative
              </p>
              <div className="flex flex-wrap gap-1.5">
                {analysis.alternatives.map((alt) => {
                  const isSelected = selectedAltBid === alt.bid;
                  return (
                    <button
                      key={alt.bid}
                      type="button"
                      data-testid={`coach-why-not-${alt.bid}`}
                      onClick={() => handleCompareAlternative(alt.bid)}
                      className={`rounded-full border px-2 py-0.5 text-[11px] font-semibold transition-colors hz-focus-ring ${
                        isSelected
                          ? 'border-[var(--hz-advice-border)] bg-[var(--hz-advice-badge-bg)] text-[var(--hz-advice-badge-text)]'
                          : 'border-[var(--hz-advice-border)]/60 bg-[var(--hz-surface)] text-[var(--hz-text)] hover:border-[var(--hz-advice-border)]'
                      }`}
                    >
                      Why not {formatBidCallCompact(alt.bid)}?
                    </button>
                  );
                })}
              </div>

              {altComparison && altNote && (
                <div
                  data-testid="coach-comparison-result"
                  className="mt-2 rounded-md border border-[var(--hz-advice-border)]/50 bg-[var(--hz-surface)] p-2 text-[11px] leading-relaxed text-[var(--hz-text)]"
                >
                  <div className="mb-0.5 flex items-center justify-between gap-1.5">
                    <span className="font-bold">
                      vs. {formatBidCall(altComparison.candidateBid)}
                    </span>
                    <span className="rounded-full bg-[var(--hz-advice-bg)] px-1.5 py-0.25 text-[10px] font-bold text-[var(--hz-advice-text)]">
                      {altLoading ? 'Checking…' : VERDICT_LABEL[altComparison.verdict]}
                    </span>
                  </div>
                  <p className="text-[var(--hz-text-secondary)]">{altNote}</p>
                </div>
              )}
            </div>
          )}

          {/* 5. Follow-up Natural-Language Question Box */}
          {view.phase === 'bidding' && (
            <form
              onSubmit={handleAskQuestion}
              className="mt-2.5 border-t border-[var(--hz-advice-border)]/35 pt-2"
            >
              <label
                htmlFor="coach-question-input"
                className="mb-1 block text-[10px] font-bold uppercase tracking-wider opacity-80"
              >
                Ask About This Auction
              </label>
              <div className="flex items-center gap-1.5">
                <input
                  id="coach-question-input"
                  data-testid="coach-question-input"
                  type="text"
                  value={questionInput}
                  onChange={(e) => setQuestionInput(e.target.value)}
                  maxLength={240}
                  placeholder={
                    isLevel2
                      ? 'e.g. Why not Pass or Level 2?'
                      : 'e.g. Why not 3NT or Pass?'
                  }
                  className="min-w-0 flex-1 rounded-md border border-[var(--hz-advice-border)]/60 bg-[var(--hz-surface)] px-2 py-1 text-xs text-[var(--hz-text)] placeholder:text-[var(--hz-text-muted)] focus:border-[var(--hz-advice-border)] focus:outline-none"
                />
                <button
                  type="submit"
                  data-testid="coach-question-submit"
                  disabled={questionLoading || questionInput.trim().length === 0}
                  aria-label="Ask bidding coach"
                  className="inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-md border border-[var(--hz-advice-border)] bg-[var(--hz-advice-badge-bg)] text-[var(--hz-advice-badge-text)] transition-opacity hover:opacity-90 disabled:cursor-not-allowed disabled:opacity-45 hz-focus-ring"
                >
                  {questionLoading ? (
                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                  ) : (
                    <Send className="h-3.5 w-3.5" />
                  )}
                </button>
              </div>

              {(questionLoading || questionAnswer) && askedQuestion && (
                <div
                  data-testid="coach-qa-answer"
                  className="mt-2 rounded-md border border-[var(--hz-advice-border)]/50 bg-[var(--hz-surface)] p-2 text-[11px] leading-relaxed text-[var(--hz-text)]"
                >
                  <p className="font-semibold text-[var(--hz-text-muted)]">
                    Q: {askedQuestion}
                  </p>
                  <p className="mt-1 text-[var(--hz-text)]">
                    {questionLoading ? 'Thinking…' : questionAnswer}
                  </p>
                </div>
              )}
            </form>
          )}
        </article>
      )}
    </div>
  );
}
