import { useEffect, useRef } from 'react';
import { AnimatePresence, motion } from 'framer-motion';
import { X } from 'lucide-react';
import type { CompletedTrick, Seat, SeatInfo, Strain } from '@handz/shared';
import { PlayingCard } from '../cards/PlayingCard';
import { useFocusTrap } from '../common/useFocusTrap';
import { SEAT_FULL_NAMES, getRelativeSeatMap } from './tableUtils';

export interface LastTrickPopoverProps {
  open: boolean;
  trick: CompletedTrick | null;
  viewerSeat: Seat | null;
  seats: Record<Seat, SeatInfo>;
  strain: Strain | null;
  fourColorDeck: boolean;
  onClose: () => void;
}

export function LastTrickPopover({
  open,
  trick,
  viewerSeat,
  seats,
  strain,
  fourColorDeck,
  onClose,
}: LastTrickPopoverProps) {
  const dialogRef = useRef<HTMLDivElement>(null);
  useFocusTrap(dialogRef, open && trick !== null);

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    document.addEventListener('keydown', onKeyDown);
    return () => document.removeEventListener('keydown', onKeyDown);
  }, [open, onClose]);

  const seatMap = getRelativeSeatMap(viewerSeat);
  const trumpSuit = strain && strain !== 'NT' ? strain : null;

  const playBySeat = new Map(trick?.plays.map((p) => [p.seat, p]) ?? []);
  const winnerName = trick
    ? seats[trick.winner]?.nickname ?? SEAT_FULL_NAMES[trick.winner]
    : '';

  return (
    <AnimatePresence>
      {open && trick && (
        <motion.div
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          exit={{ opacity: 0 }}
          transition={{ duration: 0.14 }}
          onClick={onClose}
          className="fixed inset-0 z-50 flex items-center justify-center bg-[var(--hz-overlay)] p-4"
        >
          <motion.div
            ref={dialogRef}
            tabIndex={-1}
            role="dialog"
            aria-modal="true"
            aria-label={`Last trick (Trick ${trick.index + 1})`}
            data-testid="last-trick-popover"
            initial={{ opacity: 0, scale: 0.96 }}
            animate={{ opacity: 1, scale: 1 }}
            exit={{ opacity: 0, scale: 0.97 }}
            transition={{ duration: 0.15 }}
            onClick={(e) => e.stopPropagation()}
            className="w-full max-w-xs rounded-xl border-[1.5px] border-[var(--hz-border-strong)] bg-[var(--hz-surface)] p-4 shadow-[var(--hz-sheet-shadow)] focus:outline-none"
          >
            <div className="mb-3 flex items-start justify-between gap-2">
              <div>
                <h2 className="font-editorial text-lg font-bold text-[var(--hz-text)]">
                  Trick #{trick.index + 1}
                </h2>
                <p className="text-xs text-[var(--hz-text-secondary)]">
                  Won by {winnerName} ({trick.winner})
                </p>
              </div>
              <button
                type="button"
                onClick={onClose}
                aria-label="Close last trick"
                className="rounded-lg p-1 text-[var(--hz-text-muted)] transition-colors hover:bg-[var(--hz-surface-hover)] hover:text-[var(--hz-text)] hz-focus-ring"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <div className="grid grid-cols-3 grid-rows-3 items-center justify-items-center gap-1 py-2">
              {(
                [
                  { slot: 'top', seat: seatMap.top, pos: 'col-start-2 row-start-1' },
                  { slot: 'left', seat: seatMap.left, pos: 'col-start-1 row-start-2' },
                  { slot: 'right', seat: seatMap.right, pos: 'col-start-3 row-start-2' },
                  { slot: 'bottom', seat: seatMap.bottom, pos: 'col-start-2 row-start-3' },
                ] as const
              ).map(({ slot, seat, pos }) => {
                const play = playBySeat.get(seat);
                const isWinner = trick.winner === seat;
                const isLeader = trick.leader === seat;
                return (
                  <div
                    key={slot}
                    className={`flex flex-col items-center gap-1 ${pos}`}
                  >
                    <span className="font-mono text-[10px] text-[var(--hz-text-muted)]">
                      {seat}
                      {isLeader ? ' · Lead' : ''}
                    </span>
                    {play ? (
                      <PlayingCard
                        card={play.card}
                        size="sm"
                        fourColorDeck={fourColorDeck}
                        highlighted={isWinner}
                        isTrump={trumpSuit !== null && play.card.suit === trumpSuit}
                        interactive={false}
                      />
                    ) : (
                      <div className="h-[68px] w-[48px] rounded-lg border border-dashed border-[var(--hz-border)]" />
                    )}
                  </div>
                );
              })}
            </div>
          </motion.div>
        </motion.div>
      )}
    </AnimatePresence>
  );
}
