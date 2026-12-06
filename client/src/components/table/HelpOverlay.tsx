import { useEffect, useMemo, useState } from 'react';
import { BookOpen, Lightbulb, Sparkles, X } from 'lucide-react';
import {
  getLevelConfig,
  type SanitizedGameView,
  type Seat,
  type SeatInfo,
} from '@handz/shared';
import { SuitIcon } from '../cards/SuitIcon';
import { BiddingCoachPanel } from './BiddingCoachPanel';
import {
  CARD_RANK_ORDER,
  getRulesForView,
  getSoloAdviceForView,
  type TeachingHelpContext,
} from './liveHelpEngine';

export type HelpTab = 'advice' | 'rules';

export interface HelpOverlayProps {
  open: boolean;
  view: SanitizedGameView;
  seats: Record<Seat, SeatInfo>;
  fourColorDeck: boolean;
  allowAdvice: boolean;
  /** Optional controlled active tab ('advice' or 'rules') driven by top-bar AI Coach / Rules buttons */
  activeTab?: HelpTab;
  onTabChange?: (tab: HelpTab) => void;
  teachingContext?: TeachingHelpContext | null;
  onClose: () => void;
}

function CardRankStrip() {
  return (
    <div
      data-testid="card-rank-strip"
      aria-label="Order of cards from highest to lowest: A, K, Q, J, 10, 9, 8, 7, 6, 5, 4, 3, 2"
      className="mt-2 rounded-md border border-[var(--hz-rule-border)]/45 bg-[var(--hz-surface)] px-2 py-1.5"
    >
      <div className="mb-1 flex items-center justify-between text-[9px] font-bold uppercase tracking-wider text-[var(--hz-text-muted)]">
        <span>Highest</span>
        <span>Lowest</span>
      </div>
      <div className="flex flex-wrap items-center gap-y-1 text-[11px] font-bold tabular-nums text-[var(--hz-text)]">
        {CARD_RANK_ORDER.map((rankLabel, idx) => {
          const isHonor = idx < 4;
          return (
            <span key={rankLabel} className="inline-flex items-center">
              <span
                className={`inline-flex min-w-[18px] items-center justify-center rounded px-1 py-0.5 leading-none ${
                  isHonor
                    ? 'bg-[var(--hz-rule-badge-bg)] text-[var(--hz-rule-badge-text)]'
                    : 'bg-[var(--hz-rule-bg)] text-[var(--hz-rule-text)]'
                }`}
              >
                {rankLabel}
              </span>
              {idx < CARD_RANK_ORDER.length - 1 && (
                <span
                  aria-hidden="true"
                  className="mx-0.5 text-[10px] font-semibold text-[var(--hz-text-muted)]"
                >
                  &gt;
                </span>
              )}
            </span>
          );
        })}
      </div>
    </div>
  );
}

function RuleBadge({ label = 'RULE' }: { label?: string }) {
  return (
    <span className="inline-flex shrink-0 items-center gap-1 rounded-full bg-[var(--hz-rule-badge-bg)] px-2 py-0.5 text-[10px] font-bold uppercase tracking-wider text-[var(--hz-rule-badge-text)]">
      <BookOpen className="h-2.5 w-2.5" aria-hidden="true" />
      {label}
    </span>
  );
}

function AdviceBadge({ label = 'ADVICE' }: { label?: string }) {
  return (
    <span className="inline-flex shrink-0 items-center gap-1 rounded-full border border-[var(--hz-advice-border)] bg-[var(--hz-advice-badge-bg)] px-2 py-0.5 text-[10px] font-bold uppercase tracking-wider text-[var(--hz-advice-badge-text)]">
      <Lightbulb className="h-2.5 w-2.5" aria-hidden="true" />
      {label}
    </span>
  );
}

/**
 * Floating, non-blocking on-demand Help overlay:
 * - Dark Green (`--hz-rule-*`): Curated static Rules (Solo & Multiplayer)
 * - Light Green (`--hz-advice-*`): Deterministic fair-information Advice (STRICTLY Solo-only)
 */
export function HelpOverlay({
  open,
  view,
  seats,
  fourColorDeck,
  allowAdvice,
  activeTab: controlledTab,
  onTabChange,
  teachingContext = null,
  onClose,
}: HelpOverlayProps) {
  const [internalTab, setInternalTab] = useState<HelpTab>(
    controlledTab ?? (allowAdvice ? 'advice' : 'rules'),
  );

  // Sync internal tab when opened or controlled tab changes; always force Rules when advice is disallowed.
  useEffect(() => {
    if (!allowAdvice) {
      setInternalTab('rules');
      return;
    }
    if (controlledTab) {
      setInternalTab(controlledTab);
    } else if (open) {
      setInternalTab('advice');
    }
  }, [open, allowAdvice, controlledTab]);

  const setActiveTab = (next: HelpTab) => {
    const safeNext: HelpTab = allowAdvice ? next : 'rules';
    setInternalTab(safeNext);
    onTabChange?.(safeNext);
  };

  useEffect(() => {
    if (!open) return;
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        onClose();
      }
    };
    document.addEventListener('keydown', handleKeyDown);
    return () => document.removeEventListener('keydown', handleKeyDown);
  }, [open, onClose]);

  const effectiveTab: HelpTab = allowAdvice
    ? (controlledTab ?? internalTab)
    : 'rules';

  const ruleItems = useMemo(() => getRulesForView(view), [view]);

  const showBiddingCoach =
    allowAdvice &&
    view.level >= 2 &&
    (view.phase === 'bidding' || view.phase === 'choose_strain');

  // Never compute or surface Advice when allowAdvice is false (Multiplayer).
  const adviceItems = useMemo(
    () =>
      allowAdvice && !showBiddingCoach ? getSoloAdviceForView(view, seats) : [],
    [allowAdvice, showBiddingCoach, view, seats],
  );

  if (!open) return null;

  const levelConfig = getLevelConfig(view.level);
  const contextLabel =
    view.mode === 'quick'
      ? 'Quick Play'
      : `Level ${view.level} · ${levelConfig.title}`;

  const teachingRuleNotes = teachingContext?.ruleNotes?.filter(Boolean) ?? [];
  const teachingAdviceNotes = allowAdvice
    ? (teachingContext?.adviceNotes?.filter(Boolean) ?? [])
    : [];

  const headerTitle =
    effectiveTab === 'rules'
      ? 'Rules'
      : showBiddingCoach
        ? 'AI Bidding Coach'
        : 'Solo Advice';

  return (
    <aside
      role="region"
      aria-label={headerTitle}
      data-testid="help-overlay"
      className="hz-toast-enter fixed inset-x-3 bottom-3 z-40 flex max-h-[min(70dvh,calc(100dvh-5.5rem))] flex-col overflow-hidden rounded-xl border-[1.5px] border-[var(--hz-border-strong)] bg-[var(--hz-surface-elevated)] shadow-[var(--hz-sheet-shadow)] sm:inset-x-auto sm:bottom-auto sm:top-[4.25rem] sm:right-4 sm:w-[340px] sm:max-h-[calc(100dvh-14.5rem)]"
    >
      {/* Header */}
      <div className="shrink-0 border-b border-[var(--hz-border)] bg-[var(--hz-surface)] px-3.5 py-2.5">
        <div className="flex items-start justify-between gap-2">
          <div className="min-w-0">
            <div className="flex items-center gap-2">
              {effectiveTab === 'rules' ? (
                <div className="flex items-center gap-1.5">
                  <RuleBadge />
                  <h2 className="font-editorial text-base font-bold leading-tight text-[var(--hz-text)]">
                    Rules
                  </h2>
                </div>
              ) : (
                <div className="flex items-center gap-1.5">
                  <AdviceBadge label={showBiddingCoach ? 'AI COACH' : 'ADVICE'} />
                  <h2 className="font-editorial text-base font-bold leading-tight text-[var(--hz-text)]">
                    {showBiddingCoach ? 'Bidding Coach' : 'Advice'}
                  </h2>
                </div>
              )}

              {view.contract && (
                <span className="inline-flex items-center gap-0.5 rounded-full border border-[var(--hz-border)] bg-[var(--hz-bg)] px-2 py-0.5 text-[11px] font-bold tabular-nums text-[var(--hz-text)]">
                  {view.contract.level}
                  <SuitIcon
                    suit={view.contract.strain}
                    fourColorDeck={fourColorDeck}
                    surface="ui"
                    size={12}
                  />
                </span>
              )}
            </div>
            <p className="mt-0.5 truncate text-[11px] text-[var(--hz-text-secondary)]">
              {contextLabel}
            </p>
          </div>

          <button
            type="button"
            onClick={onClose}
            aria-label="Close help"
            data-testid="help-close-btn"
            className="inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-lg text-[var(--hz-text-muted)] transition-colors hover:bg-[var(--hz-surface-hover)] hover:text-[var(--hz-text)] hz-focus-ring"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        {/* Solo-only segmented AI Coach/Advice (Light Green) vs Rules (Dark Green) switcher */}
        {allowAdvice && (
          <div className="mt-2.5">
            <div
              role="tablist"
              aria-label="Coach and rules sections"
              className="grid grid-cols-2 gap-1.5 rounded-lg bg-[var(--hz-surface-subtle)] p-1"
            >
              <button
                type="button"
                role="tab"
                data-testid="help-advice-tab"
                aria-selected={effectiveTab === 'advice'}
                onClick={() => setActiveTab('advice')}
                className={`inline-flex items-center justify-center gap-1.5 rounded-md px-2.5 py-1.5 text-xs font-bold transition-colors hz-focus-ring ${
                  effectiveTab === 'advice'
                    ? 'border border-[var(--hz-advice-border)] bg-[var(--hz-advice-badge-bg)] text-[var(--hz-advice-badge-text)] shadow-xs'
                    : 'border border-transparent text-[var(--hz-text-secondary)] hover:text-[var(--hz-text)]'
                }`}
              >
                {showBiddingCoach ? (
                  <Sparkles className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                ) : (
                  <Lightbulb className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                )}
                <span>{showBiddingCoach ? 'AI Coach' : 'Advice'}</span>
              </button>

              <button
                type="button"
                role="tab"
                data-testid="help-rules-tab"
                aria-selected={effectiveTab === 'rules'}
                onClick={() => setActiveTab('rules')}
                className={`inline-flex items-center justify-center gap-1.5 rounded-md px-2.5 py-1.5 text-xs font-bold transition-colors hz-focus-ring ${
                  effectiveTab === 'rules'
                    ? 'border border-[var(--hz-rule-border)] bg-[var(--hz-rule-badge-bg)] text-[var(--hz-rule-badge-text)] shadow-xs'
                    : 'border border-transparent text-[var(--hz-text-secondary)] hover:text-[var(--hz-text)]'
                }`}
              >
                <BookOpen className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                <span>Rules</span>
              </button>
            </div>
          </div>
        )}
      </div>

      {/* Scrollable Body */}
      <div className="flex-1 space-y-2.5 overflow-y-auto p-3 hz-scroll">
        {/* Solo Advice Panel — STRICTLY gated on allowAdvice */}
        {allowAdvice && effectiveTab === 'advice' && (
          <div
            role="tabpanel"
            aria-label="Solo Advice"
            data-testid="help-advice-panel"
            className="space-y-2.5"
          >
            {teachingContext && teachingAdviceNotes.length > 0 && (
              <div className="space-y-2">
                {teachingAdviceNotes.map((note, idx) => (
                  <article
                    key={`teaching-advice-${idx}`}
                    data-testid="help-advice-card"
                    data-help-kind="advice"
                    data-teaching-note="true"
                    className="rounded-lg border-[1.5px] border-[var(--hz-advice-border)] bg-[var(--hz-advice-bg)] p-2.5 text-[var(--hz-advice-text)]"
                  >
                    <div className="flex flex-wrap items-center gap-1.5">
                      <AdviceBadge label="LESSON ADVICE" />
                      <h3 className="text-xs font-bold leading-snug">
                        {teachingContext.title}
                      </h3>
                    </div>
                    {idx === 0 &&
                      (teachingContext.concept || teachingContext.contributor) && (
                        <p className="mt-1 text-[10px] font-semibold opacity-80">
                          {[
                            teachingContext.concept,
                            teachingContext.contributor
                              ? `by ${teachingContext.contributor}`
                              : null,
                          ]
                            .filter(Boolean)
                            .join(' · ')}
                        </p>
                      )}
                    <p className="mt-1.5 text-xs leading-relaxed">{note}</p>
                  </article>
                ))}
              </div>
            )}

            {showBiddingCoach ? (
              <BiddingCoachPanel view={view} fourColorDeck={fourColorDeck} />
            ) : (
              adviceItems.map((item) => (
                <article
                  key={item.id}
                  data-testid="help-advice-card"
                  data-help-kind="advice"
                  className="rounded-lg border-[1.5px] border-[var(--hz-advice-border)] bg-[var(--hz-advice-bg)] p-2.5 text-[var(--hz-advice-text)]"
                >
                  <div className="flex flex-wrap items-center gap-1.5">
                    <AdviceBadge />
                    <h3 className="text-xs font-bold leading-snug">
                      {item.title}
                    </h3>
                  </div>
                  <p className="mt-1.5 text-xs leading-relaxed">{item.body}</p>
                </article>
              ))
            )}
          </div>
        )}

        {/* Rules Panel — Always available (Dark Green) */}
        {effectiveTab === 'rules' && (
          <div
            role="tabpanel"
            aria-label="Rules"
            data-testid="help-rules-panel"
            className="space-y-2.5"
          >
            {teachingContext && teachingRuleNotes.length > 0 && (
              <div className="space-y-2">
                {teachingRuleNotes.map((note, idx) => (
                  <article
                    key={`teaching-rule-${idx}`}
                    data-testid="help-rule-card"
                    data-help-kind="rule"
                    data-teaching-note="true"
                    className="rounded-lg border-[1.5px] border-[var(--hz-rule-border)] bg-[var(--hz-rule-bg)] p-2.5 text-[var(--hz-rule-text)]"
                  >
                    <div className="flex flex-wrap items-center gap-1.5">
                      <RuleBadge label="LESSON RULE" />
                      <h3 className="text-xs font-bold leading-snug">
                        {teachingContext.title}
                      </h3>
                    </div>
                    {idx === 0 &&
                      (teachingContext.concept || teachingContext.contributor) && (
                        <p className="mt-1 text-[10px] font-semibold opacity-80">
                          {[
                            teachingContext.concept,
                            teachingContext.contributor
                              ? `by ${teachingContext.contributor}`
                              : null,
                          ]
                            .filter(Boolean)
                            .join(' · ')}
                        </p>
                      )}
                    <p className="mt-1.5 text-xs leading-relaxed">{note}</p>
                  </article>
                ))}
              </div>
            )}

            {ruleItems.map((rule) => (
              <article
                key={rule.id}
                data-testid="help-rule-card"
                data-help-kind="rule"
                data-rule-id={rule.id}
                className="rounded-lg border-[1.5px] border-[var(--hz-rule-border)] bg-[var(--hz-rule-bg)] p-2.5 text-[var(--hz-rule-text)]"
              >
                <div className="flex flex-wrap items-center gap-1.5">
                  <RuleBadge />
                  <h3 className="text-xs font-bold leading-snug">
                    {rule.title}
                  </h3>
                </div>
                <p className="mt-1.5 text-xs leading-relaxed">{rule.summary}</p>
                {rule.visualRankStrip && <CardRankStrip />}
              </article>
            ))}
          </div>
        )}
      </div>
    </aside>
  );
}
