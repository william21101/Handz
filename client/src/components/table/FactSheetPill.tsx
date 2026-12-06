import { motion, useReducedMotion } from 'framer-motion';
import { Eye, EyeOff } from 'lucide-react';
import { SUITS, type FactSheetEntry } from '@handz/shared';
import { SuitIcon } from '../cards/SuitIcon';

export interface FactSheetPillProps {
  entry: FactSheetEntry;
  flipped?: boolean;
  fourColorDeck: boolean;
  compact?: boolean;
  showRemaining?: boolean;
  prominent?: boolean;
  orientation?: 'horizontal' | 'vertical';
  className?: string;
}

/**
 * High-legibility NYT Editorial Fact Sheet showing live-decrementing suit counts
 * (Level 1), starting suit lengths (Level 2), High Card Points (Levels 3–9),
 * memory-flip hidden state (Level 8), or unrevealed state (Level 9).
 */
export function FactSheetPill({
  entry,
  flipped = false,
  fourColorDeck,
  compact = false,
  showRemaining = false,
  prominent = false,
  orientation = 'horizontal',
  className = '',
}: FactSheetPillProps) {
  const reduceMotion = useReducedMotion() ?? false;
  const usingRemaining = Boolean(showRemaining && entry.remainingSuits);
  const activeSuits = usingRemaining ? entry.remainingSuits! : entry.suits;

  if (!entry.visible || !activeSuits) {
    return (
      <div
        data-testid="fact-sheet-hidden"
        className={`inline-flex max-w-full items-center gap-1.5 rounded-lg border border-[var(--hz-border)] bg-[var(--hz-surface-subtle)] ${
          compact
            ? 'px-2 py-0.5 text-[11px] sm:px-3 sm:py-1.5 sm:text-xs'
            : 'px-3 py-1 text-xs sm:py-1.5'
        } font-medium text-[var(--hz-text-muted)] ${className}`}
      >
        <EyeOff className="h-3 w-3 shrink-0 opacity-75 sm:h-3.5 sm:w-3.5" />
        <span className="truncate">{flipped ? 'Hidden · Memory' : 'Unrevealed'}</span>
      </div>
    );
  }

  const labelPrefix = usingRemaining ? 'Remaining cards' : 'Fact sheet';
  const ariaLabel =
    entry.hcp !== null
      ? `${labelPrefix}: ${entry.hcp} HCP, Spades ${activeSuits.S}, Hearts ${activeSuits.H}, Diamonds ${activeSuits.D}, Clubs ${activeSuits.C}`
      : `${labelPrefix}: Spades ${activeSuits.S}, Hearts ${activeSuits.H}, Diamonds ${activeSuits.D}, Clubs ${activeSuits.C}`;

  if (orientation === 'vertical') {
    return (
      <div
        data-testid="fact-sheet-open"
        data-orientation="vertical"
        data-live-counts={showRemaining ? 'true' : 'false'}
        aria-label={ariaLabel}
        className={`inline-flex min-w-[78px] flex-col rounded-xl border-[1.5px] border-[var(--hz-border-strong)]/40 bg-[var(--hz-surface)] px-3 py-2.5 tabular-nums shadow-[var(--hz-card-shadow)] ${className}`}
      >
        {showRemaining && (
          <span className="mb-1 text-center text-[10px] font-bold uppercase tracking-wider text-[var(--hz-text-muted)]">
            Left
          </span>
        )}

        {entry.hcp !== null && (
          <div className="mb-1.5 flex items-baseline justify-center gap-0.5 border-b border-[var(--hz-border)] pb-1 font-extrabold text-[var(--hz-highlight)]">
            {entry.revealedByAction && (
              <Eye className="h-3 w-3 shrink-0 self-center opacity-85" aria-hidden="true" />
            )}
            <span className="text-sm leading-none">{entry.hcp}</span>
            <span className="text-[9px] font-bold uppercase tracking-wide opacity-80">
              HCP
            </span>
          </div>
        )}

        <div className="flex flex-col gap-1.5">
          {SUITS.map((suit) => {
            const count = activeSuits[suit];
            const isVoid = count === 0;
            return (
              <div
                key={suit}
                data-suit-void={isVoid ? suit : undefined}
                className={`flex items-center justify-between gap-3 transition-opacity ${
                  isVoid ? 'opacity-35' : ''
                }`}
              >
                <SuitIcon
                  suit={suit}
                  fourColorDeck={fourColorDeck}
                  surface="ui"
                  size={prominent ? 18 : 15}
                />
                <motion.span
                  key={showRemaining ? `${suit}-${count}` : suit}
                  initial={
                    showRemaining && !reduceMotion ? { scale: 1.24 } : false
                  }
                  animate={{ scale: 1 }}
                  transition={{ type: 'spring', stiffness: 520, damping: 24 }}
                  className={`inline-block font-extrabold leading-none text-[var(--hz-text)] ${
                    prominent ? 'text-xl' : 'text-base'
                  }`}
                >
                  {count}
                </motion.span>
              </div>
            );
          })}
        </div>
      </div>
    );
  }

  const horizontalContainerSize = prominent
    ? compact
      ? 'gap-x-1.5 rounded-xl px-2.5 py-1 text-sm sm:gap-x-2.5 sm:px-3.5 sm:py-1.5 sm:text-base'
      : 'gap-x-2 rounded-xl px-2.5 py-1 text-sm sm:gap-x-3 sm:px-3.5 sm:py-1.5 sm:text-base'
    : compact
      ? 'gap-x-1 rounded-lg px-1.5 py-0.5 text-[11px] sm:gap-x-2.5 sm:rounded-xl sm:px-2.5 sm:py-1 sm:text-sm'
      : 'gap-x-1.5 rounded-xl px-2 py-0.5 text-xs sm:gap-x-2.5 sm:px-3.5 sm:py-1.5 sm:text-[15px]';

  const horizontalIconSize = prominent ? (compact ? 14 : 17) : compact ? 11 : 15;

  return (
    <div
      data-testid="fact-sheet-open"
      data-orientation="horizontal"
      data-live-counts={showRemaining ? 'true' : 'false'}
      aria-label={ariaLabel}
      className={`inline-flex max-w-full flex-nowrap items-center whitespace-nowrap border-[1.5px] border-[var(--hz-border-strong)]/35 bg-[var(--hz-surface)] tabular-nums shadow-[var(--hz-card-shadow)] ${horizontalContainerSize} ${className}`}
    >
      {entry.hcp !== null && (
        <span
          className={`inline-flex items-baseline font-extrabold text-[var(--hz-highlight)] ${
            compact ? 'gap-0.5 sm:gap-1' : 'gap-1'
          }`}
        >
          {entry.revealedByAction && (
            <Eye
              className={`self-center shrink-0 opacity-85 ${
                compact ? 'h-2.5 w-2.5 sm:h-3.5 sm:w-3.5' : 'h-3.5 w-3.5'
              }`}
              aria-hidden="true"
            />
          )}
          <span>{entry.hcp}</span>
          <span
            className={`font-bold uppercase tracking-wide opacity-80 ${
              compact ? 'text-[9px] sm:text-[11px]' : 'text-[10px] sm:text-[11px]'
            }`}
          >
            HCP
          </span>
        </span>
      )}

      {entry.hcp !== null && (
        <span
          className={`w-px bg-[var(--hz-border)] ${compact ? 'h-3 sm:h-4' : 'h-3.5 sm:h-4'}`}
          aria-hidden="true"
        />
      )}

      <span
        className={`inline-flex items-center ${
          prominent
            ? compact
              ? 'gap-2 sm:gap-3'
              : 'gap-2.5 sm:gap-3.5'
            : compact
              ? 'gap-1 sm:gap-2.5'
              : 'gap-2 sm:gap-2.5'
        }`}
      >
        {SUITS.map((suit) => {
          const count = activeSuits[suit];
          const dimVoid = (prominent || showRemaining) && count === 0;
          return (
            <span
              key={suit}
              data-suit-void={dimVoid ? suit : undefined}
              className={`inline-flex items-center font-extrabold text-[var(--hz-text)] transition-opacity ${
                compact && !prominent ? 'gap-0.5 sm:gap-1' : 'gap-1'
              } ${dimVoid ? 'opacity-35' : ''}`}
            >
              <SuitIcon
                suit={suit}
                fourColorDeck={fourColorDeck}
                surface="ui"
                size={horizontalIconSize}
              />
              {showRemaining && !reduceMotion ? (
                <motion.span
                  key={`${suit}-${count}`}
                  initial={{ scale: 1.24 }}
                  animate={{ scale: 1 }}
                  transition={{ type: 'spring', stiffness: 520, damping: 24 }}
                  className="inline-block"
                >
                  {count}
                </motion.span>
              ) : (
                <span>{count}</span>
              )}
            </span>
          );
        })}
      </span>
    </div>
  );
}
