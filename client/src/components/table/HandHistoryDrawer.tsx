import { useEffect, useRef, useState } from 'react';
import { AnimatePresence, motion } from 'framer-motion';
import { Eye, X } from 'lucide-react';
import type { Seat, SeatInfo, SessionScore } from '@handz/shared';
import { SuitIcon } from '../cards/SuitIcon';
import { useFocusTrap } from '../common/useFocusTrap';
import { DealInspectorModal } from './DealInspectorModal';
import {
  SEAT_FULL_NAMES,
  getPartnership,
  type HandHistoryEntry,
} from './tableUtils';

export interface HandHistoryDrawerProps {
  open: boolean;
  sessionScore?: SessionScore | null;
  handHistory: HandHistoryEntry[];
  seats: Record<Seat, SeatInfo>;
  viewerSeat: Seat | null;
  fourColorDeck: boolean;
  allowAdvice?: boolean;
  onClose: () => void;
}

/**
 * Editorial slide-over drawer displaying running NS/EW session score
 * and prior completed hands with one-click full DealInspectorModal review.
 */
export function HandHistoryDrawer({
  open,
  sessionScore = null,
  handHistory,
  seats,
  viewerSeat,
  fourColorDeck,
  allowAdvice = true,
  onClose,
}: HandHistoryDrawerProps) {
  const [selectedEntry, setSelectedEntry] = useState<HandHistoryEntry | null>(
    null,
  );
  const drawerRef = useRef<HTMLElement>(null);

  useFocusTrap(drawerRef, open && selectedEntry === null);

  useEffect(() => {
    if (!open) {
      setSelectedEntry(null);
    }
  }, [open]);

  useEffect(() => {
    if (!open || selectedEntry !== null) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        onClose();
      }
    };
    document.addEventListener('keydown', onKeyDown);
    return () => document.removeEventListener('keydown', onKeyDown);
  }, [open, selectedEntry, onClose]);

  const viewerSide = viewerSeat ? getPartnership(viewerSeat) : 'NS';
  const orderedEntries = [...handHistory].reverse();

  return (
    <>
      <AnimatePresence>
        {open && (
          <motion.div
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            transition={{ duration: 0.16 }}
            onClick={onClose}
            className="fixed inset-0 z-40 flex items-end justify-end bg-[var(--hz-overlay)] backdrop-blur-[1px] sm:items-stretch"
          >
            <motion.aside
              ref={drawerRef}
              tabIndex={-1}
              role="dialog"
              aria-modal="true"
              aria-label="Session score and hand history"
              data-testid="hand-history-drawer"
              initial={{ x: '100%', opacity: 0.85 }}
              animate={{ x: 0, opacity: 1 }}
              exit={{ x: '100%', opacity: 0.85 }}
              transition={{ type: 'spring', stiffness: 420, damping: 36 }}
              onClick={(e) => e.stopPropagation()}
              className="flex h-[78dvh] w-full flex-col rounded-t-2xl border-t-[1.5px] border-[var(--hz-border-strong)] bg-[var(--hz-surface)] shadow-[var(--hz-sheet-shadow)] focus:outline-none sm:h-full sm:max-w-sm sm:rounded-none sm:border-l-[1.5px] sm:border-t-0"
            >
              {/* Header */}
              <div className="flex items-center justify-between border-b border-[var(--hz-border)] px-4 py-3">
                <div>
                  <h2 className="font-editorial text-lg font-bold text-[var(--hz-text)]">
                    Session &amp; History
                  </h2>
                  <p className="text-xs text-[var(--hz-text-secondary)]">
                    {sessionScore && sessionScore.handsPlayed > 0
                      ? `${sessionScore.handsPlayed} ${
                          sessionScore.handsPlayed === 1 ? 'hand' : 'hands'
                        } completed`
                      : 'Hands played this session'}
                  </p>
                </div>
                <button
                  type="button"
                  onClick={onClose}
                  aria-label="Close hand history"
                  className="rounded-full p-1.5 text-[var(--hz-text-muted)] transition-colors hover:bg-[var(--hz-surface-hover)] hover:text-[var(--hz-text)] hz-focus-ring"
                >
                  <X className="h-4 w-4" />
                </button>
              </div>

              {/* Running Session Score Card */}
              {sessionScore && sessionScore.handsPlayed > 0 && (
                <div className="border-b border-[var(--hz-border)] bg-[var(--hz-bg)] px-4 py-3">
                  <div className="grid grid-cols-2 gap-2 text-center tabular-nums">
                    <div className="rounded-xl border border-[var(--hz-border)] bg-[var(--hz-surface)] px-3 py-2">
                      <div className="text-[11px] font-semibold uppercase tracking-wide text-[var(--hz-text-muted)]">
                        North / South
                      </div>
                      <div className="mt-0.5 text-xl font-extrabold text-[var(--hz-text)]">
                        {sessionScore.ns}
                      </div>
                    </div>
                    <div className="rounded-xl border border-[var(--hz-border)] bg-[var(--hz-surface)] px-3 py-2">
                      <div className="text-[11px] font-semibold uppercase tracking-wide text-[var(--hz-text-muted)]">
                        East / West
                      </div>
                      <div className="mt-0.5 text-xl font-extrabold text-[var(--hz-text)]">
                        {sessionScore.ew}
                      </div>
                    </div>
                  </div>
                </div>
              )}

              {/* Prior Hands List */}
              <div className="flex-1 space-y-2 overflow-y-auto px-4 pt-3 pb-[max(0.75rem,env(safe-area-inset-bottom))] hz-scroll">
                {orderedEntries.length === 0 ? (
                  <div className="flex h-full flex-col items-center justify-center py-8 text-center text-xs text-[var(--hz-text-muted)]">
                    <p>No completed hands recorded yet.</p>
                    <p className="mt-1">
                      Finish a deal to review all 4 hands and trick-by-trick play here.
                    </p>
                  </div>
                ) : (
                  orderedEntries.map((entry) => {
                    const { score } = entry;
                    const viewerDelta =
                      viewerSide === 'NS'
                        ? score.nsDelta - score.ewDelta
                        : score.ewDelta - score.nsDelta;
                    const positive = viewerDelta >= 0;

                    return (
                      <button
                        key={entry.id}
                        type="button"
                        data-testid={`history-entry-${entry.id}`}
                        onClick={() => setSelectedEntry(entry)}
                        className="w-full cursor-pointer rounded-xl border border-[var(--hz-border)] bg-[var(--hz-bg)] px-3 py-2.5 text-left transition-colors hover:border-[var(--hz-border-strong)] hover:bg-[var(--hz-surface-subtle)]/60 hz-focus-ring"
                      >
                        <div className="flex items-center justify-between gap-2">
                          <div className="flex min-w-0 items-center gap-2">
                            <span className="font-mono text-xs font-bold text-[var(--hz-text-muted)]">
                              #{entry.dealNumber}
                            </span>
                            <span className="inline-flex items-center gap-0.5 text-sm font-extrabold tabular-nums text-[var(--hz-text)]">
                              {score.contract.level}
                              <SuitIcon
                                suit={score.contract.strain}
                                fourColorDeck={fourColorDeck}
                                surface="ui"
                                size={13}
                              />
                              {score.contract.doubled &&
                                score.contract.doubled !== 'none' && (
                                  <span className="text-xs text-[var(--hz-danger)]">
                                    {score.contract.doubled}
                                  </span>
                                )}
                            </span>
                            <span className="truncate text-xs text-[var(--hz-text-secondary)]">
                              by {SEAT_FULL_NAMES[score.contract.declarer]}
                            </span>
                          </div>

                          <span
                            className={`shrink-0 text-sm font-bold tabular-nums ${
                              positive
                                ? 'text-[var(--hz-highlight)]'
                                : 'text-[var(--hz-danger)]'
                            }`}
                          >
                            {viewerDelta >= 0 ? `+${viewerDelta}` : viewerDelta}
                          </span>
                        </div>

                        <div className="mt-1 flex items-center justify-between gap-2 text-[11px] text-[var(--hz-text-muted)]">
                          <span>
                            {score.made
                              ? `Made (${score.tricksWon}/${score.targetTricks})`
                              : `Down ${score.undertricks}`}{' '}
                            ·{' '}
                            {entry.mode === 'quick'
                              ? 'Quick Play'
                              : `Lvl ${entry.level}`}
                          </span>
                          <span className="inline-flex items-center gap-1 font-semibold text-[var(--hz-text-secondary)]">
                            <Eye className="h-3 w-3" />
                            Inspect
                          </span>
                        </div>
                      </button>
                    );
                  })
                )}
              </div>
            </motion.aside>
          </motion.div>
        )}
      </AnimatePresence>

      {selectedEntry && (
        <DealInspectorModal
          open={true}
          score={selectedEntry.score}
          allHands={selectedEntry.allHands}
          completedTricks={selectedEntry.completedTricks}
          auction={selectedEntry.auction}
          dealer={selectedEntry.dealer}
          level={selectedEntry.level}
          vulnerability={selectedEntry.vulnerability ?? 'none'}
          viewerSeat={viewerSeat}
          allowAdvice={allowAdvice}
          seats={seats}
          fourColorDeck={fourColorDeck}
          onClose={() => setSelectedEntry(null)}
        />
      )}
    </>
  );
}
