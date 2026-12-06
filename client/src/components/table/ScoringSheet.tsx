import { useState } from 'react';
import { motion } from 'framer-motion';
import { ArrowRight, Eye, RotateCcw } from 'lucide-react';
import type {
  BidEntry,
  Card,
  CompletedTrick,
  HandScore,
  HandzLevel,
  Seat,
  SeatInfo,
  Vulnerability,
} from '@handz/shared';
import { SuitIcon } from '../cards/SuitIcon';
import { DealInspectorModal } from './DealInspectorModal';
import { SEAT_FULL_NAMES, getPartnership } from './tableUtils';

export interface ScoringSheetProps {
  score: HandScore;
  allHands: Record<Seat, Card[]> | null;
  completedTricks?: CompletedTrick[] | null;
  auction?: BidEntry[];
  dealer?: Seat;
  level?: HandzLevel;
  vulnerability?: Vulnerability;
  allowAdvice?: boolean;
  dealShareUrl?: string | null;
  onReplayFromTrick?: (trickIndex: number) => void;
  seats: Record<Seat, SeatInfo>;
  viewerSeat: Seat | null;
  fourColorDeck: boolean;
  canControlDeal?: boolean;
  onNextHand?: () => void;
  onReplayHand?: () => void;
}

/**
 * Crisp NYT Editorial post-hand scorecard with NSEW 4-hand + trick walkthrough trigger.
 */
export function ScoringSheet({
  score,
  allHands,
  completedTricks = null,
  auction,
  dealer,
  level,
  vulnerability = 'none',
  allowAdvice = true,
  dealShareUrl = null,
  onReplayFromTrick,
  seats,
  viewerSeat,
  fourColorDeck,
  canControlDeal = true,
  onNextHand,
  onReplayHand,
}: ScoringSheetProps) {
  const [inspectOpen, setInspectOpen] = useState(false);

  const viewerSide = viewerSeat ? getPartnership(viewerSeat) : 'NS';
  const viewerDelta =
    viewerSide === 'NS'
      ? score.nsDelta - score.ewDelta
      : score.ewDelta - score.nsDelta;
  const goodForViewer = viewerDelta >= 0;

  const pctWon = Math.min(100, Math.round((score.tricksWon / 13) * 100));
  const pctTarget = Math.min(100, Math.round((score.targetTricks / 13) * 100));

  return (
    <>
      <motion.section
        initial={{ opacity: 0, y: 8 }}
        animate={{ opacity: 1, y: 0 }}
        transition={{ duration: 0.16 }}
        aria-label="Hand scoring summary"
        data-testid="scoring-sheet"
        className="mx-auto w-full max-w-md rounded-xl border-[1.5px] border-[var(--hz-border-strong)] bg-[var(--hz-surface)] p-4 shadow-[var(--hz-sheet-shadow)] sm:p-5"
      >
        {/* Top Result Row */}
        <div className="flex items-baseline justify-between gap-3">
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-1.5 text-lg font-bold text-[var(--hz-text)]">
              <span className="font-editorial text-xl sm:text-2xl">
                {score.made ? 'Contract Made' : `Down ${score.undertricks}`}
              </span>
              <span className="text-[var(--hz-text-muted)]">·</span>
              <span className="inline-flex items-center gap-0.5 text-base tabular-nums">
                {score.contract.level}
                <SuitIcon
                  suit={score.contract.strain}
                  fourColorDeck={fourColorDeck}
                  surface="ui"
                  size={15}
                />
                {score.contract.doubled && score.contract.doubled !== 'none' && (
                  <span className="ml-0.5 text-sm font-bold text-[var(--hz-danger)]">
                    {score.contract.doubled}
                  </span>
                )}
              </span>
              {score.contract.vulnerable && (
                <span className="rounded-full border border-[var(--hz-danger)] bg-[var(--hz-danger-soft)] px-2 py-0.25 text-[10px] font-bold uppercase tracking-wide text-[var(--hz-danger)]">
                  Vul
                </span>
              )}
            </div>
            <p className="mt-0.5 text-xs text-[var(--hz-text-secondary)]">
              {SEAT_FULL_NAMES[score.contract.declarer]} · {score.tricksWon}/
              {score.targetTricks} tricks
              {score.made && score.overtricks > 0 ? ` (+${score.overtricks})` : ''}
            </p>
          </div>

          <div
            data-testid="scoring-viewer-delta"
            className={`shrink-0 text-xl font-bold tabular-nums sm:text-2xl ${
              goodForViewer ? 'text-[var(--hz-highlight)]' : 'text-[var(--hz-danger)]'
            }`}
          >
            {viewerDelta >= 0 ? `+${viewerDelta}` : viewerDelta}
          </div>
        </div>

        {/* Slim Tricks Progress Bar */}
        <div className="relative mt-2.5 h-1.5 w-full overflow-hidden rounded-full bg-[var(--hz-surface-subtle)] sm:mt-3.5">
          <div
            style={{ width: `${pctWon}%` }}
            className={`h-full rounded-full transition-all duration-500 ${
              score.made ? 'bg-[var(--hz-highlight)]' : 'bg-[var(--hz-danger)]'
            }`}
          />
          <div
            title={`Target: ${score.targetTricks} tricks`}
            style={{ left: `${pctTarget}%` }}
            className="absolute inset-y-0 w-0.5 bg-[var(--hz-text)]"
          />
        </div>

        {/* Itemized Breakdown */}
        <ul className="mt-2.5 divide-y divide-[var(--hz-border)] border-y border-[var(--hz-border)] text-xs sm:mt-3.5">
          {score.breakdown.map((item, idx) => (
            <li
              key={`${item.label}-${idx}`}
              className="flex items-center justify-between py-1.5"
            >
              <span className="text-[var(--hz-text-secondary)]">{item.label}</span>
              <span
                className={`font-semibold tabular-nums ${
                  item.points >= 0
                    ? 'text-[var(--hz-text)]'
                    : 'text-[var(--hz-danger)]'
                }`}
              >
                {item.points >= 0 ? `+${item.points}` : item.points}
              </span>
            </li>
          ))}
          <li className="flex items-center justify-between py-1.5 font-semibold text-[var(--hz-text)]">
            <span>Net Declarer Score</span>
            <span
              className={`tabular-nums ${
                score.declarerPoints < 0 ? 'text-[var(--hz-danger)]' : ''
              }`}
            >
              {score.declarerPoints >= 0
                ? `+${score.declarerPoints}`
                : score.declarerPoints}
            </span>
          </li>
        </ul>

        {/* Inspect All 4 Hands (NSEW Compass + Trick Walkthrough) */}
        {allHands && (
          <div className="mt-2.5 sm:mt-3">
            <button
              type="button"
              onClick={() => setInspectOpen(true)}
              data-testid="open-deal-inspector"
              className="inline-flex w-full items-center justify-center gap-1.5 rounded-full border border-[var(--hz-border)] bg-[var(--hz-bg)] py-1.5 text-xs font-semibold text-[var(--hz-text)] transition-colors hover:border-[var(--hz-border-strong)] hz-focus-ring sm:py-2"
            >
              <Eye className="h-3.5 w-3.5 text-[var(--hz-text-secondary)]" />
              {completedTricks && completedTricks.length > 0
                ? 'Inspect All 4 Hands & Tricks'
                : 'Inspect All 4 Hands'}
            </button>
          </div>
        )}

        {/* Pill Actions */}
        <div className="mt-2.5 flex gap-2 sm:mt-3">
          {onReplayHand && (
            <button
              type="button"
              onClick={onReplayHand}
              disabled={!canControlDeal}
              className="inline-flex flex-1 items-center justify-center gap-1.5 rounded-full border-[1.5px] border-[var(--hz-border-strong)] bg-[var(--hz-surface)] px-4 py-2 text-xs font-semibold text-[var(--hz-text)] transition-colors hover:bg-[var(--hz-surface-subtle)] disabled:cursor-not-allowed disabled:opacity-40 hz-focus-ring sm:py-2.5"
            >
              <RotateCcw className="h-3.5 w-3.5" />
              Replay
            </button>
          )}
          {onNextHand && (
            <button
              type="button"
              onClick={onNextHand}
              disabled={!canControlDeal}
              className="inline-flex flex-1 items-center justify-center gap-1.5 rounded-full border-[1.5px] border-[var(--hz-border-strong)] bg-[var(--hz-accent)] px-4 py-2 text-xs font-semibold text-[var(--hz-accent-text)] transition-opacity hover:opacity-88 disabled:cursor-not-allowed disabled:opacity-40 hz-focus-ring sm:py-2.5"
            >
              Next Hand
              <ArrowRight className="h-3.5 w-3.5" />
            </button>
          )}
        </div>

        {!canControlDeal && (
          <p className="mt-2.5 text-center text-xs text-[var(--hz-text-muted)]">
            Spectating — seated players can deal the next hand
          </p>
        )}
      </motion.section>

      {allHands && (
        <DealInspectorModal
          open={inspectOpen}
          score={score}
          allHands={allHands}
          completedTricks={completedTricks ?? []}
          auction={auction}
          dealer={dealer}
          level={level}
          vulnerability={vulnerability}
          viewerSeat={viewerSeat}
          allowAdvice={allowAdvice}
          dealShareUrl={dealShareUrl}
          onReplayFromTrick={onReplayFromTrick}
          seats={seats}
          fourColorDeck={fourColorDeck}
          onClose={() => setInspectOpen(false)}
        />
      )}
    </>
  );
}
