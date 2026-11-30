import { motion, useReducedMotion } from 'framer-motion';
import { X } from 'lucide-react';
import {
  RANK_LABELS,
  type CompletedTrick,
  type Seat,
  type SeatInfo,
  type TrickPlay,
} from '@handz/shared';
import { SuitIcon, getSuitColorToken } from '../cards/SuitIcon';
import { SEAT_FULL_NAMES, getRelativeSeatMap } from './tableUtils';

export interface LastTrickMiniPopupProps {
  trick: CompletedTrick;
  viewerSeat: Seat | null;
  seats?: Record<Seat, SeatInfo>;
  fourColorDeck: boolean;
  onDismiss?: () => void;
  /** When set, renders a downward caret pointing at the clicked card below, shifted by -caretOffsetX. */
  caretShiftX?: number;
  showCaret?: boolean;
}

const COMPASS_SLOTS = [
  { slot: 'top', pos: 'col-start-2 row-start-1' },
  { slot: 'left', pos: 'col-start-1 row-start-2' },
  { slot: 'right', pos: 'col-start-3 row-start-2' },
  { slot: 'bottom', pos: 'col-start-2 row-start-3' },
] as const;

/**
 * Tiny miniature version of the play arena showing the 4 cards of the last trick
 * arranged spatially relative to the viewer (partner on top, LHO on left, RHO on right, viewer on bottom).
 */
export function LastTrickMiniPopup({
  trick,
  viewerSeat,
  seats,
  fourColorDeck,
  onDismiss,
  caretShiftX = 0,
  showCaret = false,
}: LastTrickMiniPopupProps) {
  const reduceMotion = useReducedMotion() ?? false;
  const seatMap = getRelativeSeatMap(viewerSeat);

  const playBySeat = new Map<Seat, TrickPlay>();
  for (const play of trick.plays) {
    playBySeat.set(play.seat, play);
  }

  const winnerName = seats?.[trick.winner]?.nickname ?? SEAT_FULL_NAMES[trick.winner];

  return (
    <motion.div
      key={`last-trick-popup-${trick.index}`}
      data-testid="last-trick-indicator"
      data-layout="mini-compass"
      role="status"
      aria-label={`Last trick (Trick ${trick.index + 1}), won by ${winnerName}`}
      initial={{ opacity: 0, y: 4, scale: 0.96 }}
      animate={{ opacity: 1, y: 0, scale: 1 }}
      exit={{ opacity: 0, y: 3, scale: 0.96 }}
      transition={{ duration: reduceMotion ? 0 : 0.14 }}
      className="pointer-events-auto relative w-[166px] rounded-xl border border-[var(--hz-border-strong)] bg-[var(--hz-surface)] p-2 shadow-[var(--hz-sheet-shadow)]"
    >
      {/* Tiny header */}
      <div className="mb-1.5 flex items-center justify-between gap-1 leading-none">
        <span className="text-[10px] font-bold tracking-wide text-[var(--hz-text-secondary)]">
          Last #{trick.index + 1}
        </span>
        <div className="flex items-center gap-1">
          <span className="font-mono text-[9px] text-[var(--hz-text-muted)]">
            Lead {trick.leader}
          </span>
          {onDismiss && (
            <button
              type="button"
              onClick={onDismiss}
              aria-label="Hide last trick"
              data-testid="dismiss-last-trick-btn"
              className="inline-flex h-4 w-4 cursor-pointer items-center justify-center rounded-full text-[var(--hz-text-muted)] transition-colors hover:bg-[var(--hz-surface-hover)] hover:text-[var(--hz-text)] hz-focus-ring"
            >
              <X className="h-2.5 w-2.5" />
            </button>
          )}
        </div>
      </div>

      {/* Miniature 3x3 compass matching PlayArena spatial layout */}
      <div className="grid grid-cols-3 grid-rows-3 items-center justify-items-center gap-1">
        {COMPASS_SLOTS.map(({ slot, pos }) => {
          const seat = seatMap[slot];
          const play = playBySeat.get(seat);
          const isWinner = trick.winner === seat;
          const isLeader = trick.leader === seat;

          return (
            <div
              key={slot}
              data-mini-slot={slot}
              data-seat={seat}
              data-winner={isWinner ? 'true' : undefined}
              data-leader={isLeader ? 'true' : undefined}
              className={`${pos} flex items-center justify-center`}
            >
              {play ? (
                <div
                  title={
                    isWinner
                      ? `${seat} won${isLeader ? ' (led)' : ''}`
                      : isLeader
                        ? `${seat} led`
                        : seat
                  }
                  className={`flex min-w-[44px] flex-col items-center rounded-[6px] border px-1.5 py-0.5 leading-tight ${
                    isWinner
                      ? 'border-[1.5px] border-[var(--hz-highlight)] bg-[var(--hz-accent-soft)]'
                      : 'border-[var(--hz-border)] bg-[var(--hz-card-face)]'
                  }`}
                >
                  <span
                    className={`font-mono text-[8px] font-semibold leading-none ${
                      isWinner
                        ? 'text-[var(--hz-highlight)]'
                        : 'text-[var(--hz-text-muted)]'
                    }`}
                  >
                    {seat}
                  </span>
                  <span
                    className="inline-flex items-center gap-0.5 text-[12px] font-bold tabular-nums leading-tight"
                    style={{
                      color: getSuitColorToken(
                        play.card.suit,
                        fourColorDeck,
                        isWinner ? 'ui' : 'card',
                      ),
                    }}
                  >
                    {RANK_LABELS[play.card.rank]}
                    <SuitIcon
                      suit={play.card.suit}
                      fourColorDeck={fourColorDeck}
                      surface={isWinner ? 'ui' : 'card'}
                      size={10}
                    />
                  </span>
                </div>
              ) : (
                <span className="font-mono text-[9px] text-[var(--hz-text-muted)]/50">
                  {seat}
                </span>
              )}
            </div>
          );
        })}
      </div>

      {/* Downward caret pointing straight at the clicked card */}
      {showCaret && (
        <span
          aria-hidden="true"
          data-testid="last-trick-caret"
          style={{
            left: `clamp(14px, calc(50% - ${caretShiftX}px), calc(100% - 14px))`,
          }}
          className="pointer-events-none absolute -bottom-[5px] h-2 w-2 -translate-x-1/2 rotate-45 border-b border-r border-[var(--hz-border-strong)] bg-[var(--hz-surface)]"
        />
      )}
    </motion.div>
  );
}
