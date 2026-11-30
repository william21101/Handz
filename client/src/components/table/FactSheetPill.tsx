import { Eye, EyeOff } from 'lucide-react';
import { SUITS, type FactSheetEntry } from '@handz/shared';
import { SuitIcon } from '../cards/SuitIcon';

export interface FactSheetPillProps {
  entry: FactSheetEntry;
  flipped?: boolean;
  fourColorDeck: boolean;
  compact?: boolean;
  className?: string;
}

/**
 * Large, high-legibility NYT Editorial Fact Sheet showing suit lengths (Level 1+),
 * High Card Points (Levels 2–8), memory-flip hidden state (Level 7),
 * or unrevealed state (Level 8).
 */
export function FactSheetPill({
  entry,
  flipped = false,
  fourColorDeck,
  compact = false,
  className = '',
}: FactSheetPillProps) {
  if (!entry.visible || !entry.suits) {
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

  return (
    <div
      data-testid="fact-sheet-open"
      aria-label={
        entry.hcp !== null
          ? `Fact sheet: ${entry.hcp} HCP, Spades ${entry.suits.S}, Hearts ${entry.suits.H}, Diamonds ${entry.suits.D}, Clubs ${entry.suits.C}`
          : `Fact sheet: Spades ${entry.suits.S}, Hearts ${entry.suits.H}, Diamonds ${entry.suits.D}, Clubs ${entry.suits.C}`
      }
      className={`inline-flex max-w-full flex-nowrap items-center whitespace-nowrap border-[1.5px] border-[var(--hz-border-strong)]/35 bg-[var(--hz-surface)] tabular-nums shadow-[var(--hz-card-shadow)] ${
        compact
          ? 'gap-x-1 rounded-lg px-1.5 py-0.5 text-[11px] sm:gap-x-2.5 sm:rounded-xl sm:px-2.5 sm:py-1 sm:text-sm'
          : 'gap-x-1.5 rounded-xl px-2 py-0.5 text-xs sm:gap-x-2.5 sm:px-3.5 sm:py-1.5 sm:text-[15px]'
      } ${className}`}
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
          compact ? 'gap-1 sm:gap-2.5' : 'gap-2 sm:gap-2.5'
        }`}
      >
        {SUITS.map((suit) => (
          <span
            key={suit}
            className={`inline-flex items-center font-extrabold text-[var(--hz-text)] ${
              compact ? 'gap-0.5 sm:gap-1' : 'gap-1'
            }`}
          >
            <SuitIcon
              suit={suit}
              fourColorDeck={fourColorDeck}
              surface="ui"
              size={compact ? 11 : 15}
            />
            <span>{entry.suits![suit]}</span>
          </span>
        ))}
      </span>
    </div>
  );
}
