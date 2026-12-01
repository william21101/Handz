import { AnimatePresence, motion } from 'framer-motion';
import type { Seat, Strain, TrickPlay } from '@handz/shared';
import { PlayingCard } from '../cards/PlayingCard';
import {
  SEAT_FULL_NAMES,
  cardKey,
  formatCardAriaLabel,
  getRelativeSeatMap,
  getTrickWinningSeat,
  type AnimationSpeed,
} from './tableUtils';

export interface PlayArenaProps {
  currentTrick: TrickPlay[];
  viewerSeat: Seat | null;
  activeTurn: Seat;
  strain: Strain | null;
  fourColorDeck: boolean;
  animationSpeed: AnimationSpeed;
  isTrickPaused?: boolean;
  onSkipTrickPause?: () => void;
}

type RelativeSlot = 'top' | 'right' | 'bottom' | 'left';

const ENTRANCE_OFFSET: Record<RelativeSlot, { x: number; y: number }> = {
  top: { x: 0, y: -32 },
  bottom: { x: 0, y: 32 },
  left: { x: -38, y: 0 },
  right: { x: 38, y: 0 },
};

const SLOT_GRID_CLASS: Record<RelativeSlot, string> = {
  top: 'col-start-2 row-start-1',
  left: 'col-start-1 row-start-2',
  right: 'col-start-3 row-start-2',
  bottom: 'col-start-2 row-start-3',
};

const SLOT_FLEX_ALIGN_CLASS: Record<RelativeSlot, string> = {
  top: 'items-start justify-center',
  left: 'items-center justify-start',
  right: 'items-center justify-end',
  bottom: 'items-end justify-center',
};

/**
 * Open, spacious 4-slot trick stage oriented relative to `viewerSeat` at the bottom.
 */
export function PlayArena({
  currentTrick,
  viewerSeat,
  activeTurn,
  strain,
  fourColorDeck,
  animationSpeed,
  isTrickPaused = false,
  onSkipTrickPause,
}: PlayArenaProps) {
  const seatMap = getRelativeSeatMap(viewerSeat);
  const winningSeat = getTrickWinningSeat(currentTrick, strain);
  const trumpSuit = strain && strain !== 'NT' ? strain : null;

  const playBySeat = new Map<Seat, TrickPlay>();
  for (const play of currentTrick) {
    playBySeat.set(play.seat, play);
  }

  const slots: Array<{ slot: RelativeSlot; seat: Seat }> = [
    { slot: 'top', seat: seatMap.top },
    { slot: 'left', seat: seatMap.left },
    { slot: 'right', seat: seatMap.right },
    { slot: 'bottom', seat: seatMap.bottom },
  ];

  const canSkip = Boolean(
    onSkipTrickPause && (isTrickPaused || currentTrick.length === 4),
  );

  return (
    <div
      data-testid="play-arena"
      onClick={canSkip ? onSkipTrickPause : undefined}
      role={canSkip ? 'button' : undefined}
      tabIndex={canSkip ? 0 : undefined}
      onKeyDown={
        canSkip
          ? (e) => {
              if (e.key === 'Enter' || e.key === ' ') {
                e.preventDefault();
                onSkipTrickPause?.();
              }
            }
          : undefined
      }
      aria-label={canSkip ? 'Trick complete — click to continue' : 'Current trick arena'}
      className={`hz-play-arena relative mx-auto flex h-full max-h-[268px] min-h-[112px] w-full max-w-[310px] items-center justify-center overflow-hidden rounded-2xl border border-[var(--hz-border-arena)] bg-[var(--hz-arena)] p-2 sm:min-h-[124px] sm:max-w-[390px] sm:p-3 ${
        canSkip ? 'cursor-pointer' : ''
      } hz-focus-ring`}
    >
      {/* 3x3 spatial trick grid */}
      <div className="relative z-10 grid h-full w-full grid-cols-3 grid-rows-3 items-center justify-items-center">
        {slots.map(({ slot, seat }) => {
          const play = playBySeat.get(seat);
          const isWinner = winningSeat === seat && currentTrick.length > 0;
          const isExpectedNext = !play && activeTurn === seat && currentTrick.length < 4;
          const offset = ENTRANCE_OFFSET[slot];

          return (
            <div
              key={slot}
              data-arena-slot={slot}
              data-seat={seat}
              className={`relative flex h-full w-full ${SLOT_GRID_CLASS[slot]} ${SLOT_FLEX_ALIGN_CLASS[slot]}`}
            >
              <span
                aria-hidden="true"
                className={`font-mono text-[11px] font-semibold transition-opacity ${
                  play
                    ? 'opacity-0'
                    : isExpectedNext
                      ? 'text-[var(--hz-highlight)] opacity-100'
                      : 'text-[var(--hz-text-muted)]/45 opacity-100'
                }`}
              >
                {seat}
              </span>

              <AnimatePresence mode="sync">
                {play && (
                  <motion.div
                    key={cardKey(play.card)}
                    initial={{ opacity: 0, x: offset.x, y: offset.y, scale: 0.94 }}
                    animate={{ opacity: 1, x: 0, y: 0, scale: 1 }}
                    exit={{ opacity: 0, scale: 0.9 }}
                    transition={{
                      type: 'spring',
                      stiffness:
                        animationSpeed === 'turbo'
                          ? 760
                          : animationSpeed === 'fast'
                            ? 540
                            : 380,
                      damping:
                        animationSpeed === 'turbo'
                          ? 42
                          : animationSpeed === 'fast'
                            ? 34
                            : 28,
                    }}
                    className={`pointer-events-none absolute inset-0 flex ${SLOT_FLEX_ALIGN_CLASS[slot]}`}
                  >
                    <div className="pointer-events-auto relative">
                      <PlayingCard
                        card={play.card}
                        size="arena"
                        fourColorDeck={fourColorDeck}
                        highlighted={isWinner}
                        isTrump={trumpSuit !== null && play.card.suit === trumpSuit}
                        interactive={false}
                        ariaLabel={`${SEAT_FULL_NAMES[seat]} played ${formatCardAriaLabel(play.card)}`}
                      />
                      {isWinner && currentTrick.length === 4 && (
                        <span className="absolute -bottom-1.5 left-1/2 -translate-x-1/2 rounded-full bg-[var(--hz-highlight)] px-2 py-0.5 text-[10px] font-bold uppercase tracking-wider text-white">
                          Won
                        </span>
                      )}
                    </div>
                  </motion.div>
                )}
              </AnimatePresence>
            </div>
          );
        })}
      </div>

      {canSkip && (
        <span className="pointer-events-none absolute bottom-2 right-3 text-[10px] font-medium text-[var(--hz-text-muted)]">
          Tap to continue
        </span>
      )}
    </div>
  );
}
