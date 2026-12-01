import { motion } from 'framer-motion';
import {
  STRAINS,
  type Card,
  type HighestBid,
  type Seat,
  type SeatInfo,
  type Strain,
  type Suit,
} from '@handz/shared';
import { SuitIcon } from '../cards/SuitIcon';
import { SEAT_FULL_NAMES, STRAIN_FULL_NAMES } from './tableUtils';

export interface StrainPickerProps {
  highestBid: HighestBid | null;
  currentTurn: Seat;
  canAct: boolean;
  yourHand: Card[];
  seats: Record<Seat, SeatInfo>;
  fourColorDeck: boolean;
  onChooseStrain: (strain: Strain) => void;
}

/**
 * Big-graphics NYT Editorial trump / No Trump selector.
 */
export function StrainPicker({
  highestBid,
  currentTurn,
  canAct,
  yourHand,
  seats,
  fourColorDeck,
  onChooseStrain,
}: StrainPickerProps) {
  const level = highestBid?.level ?? 1;
  const targetTricks = level + 6;
  const winnerSeat = highestBid?.seat ?? currentTurn;
  const winnerName = seats[winnerSeat]?.nickname ?? SEAT_FULL_NAMES[winnerSeat];

  const suitCounts: Record<Suit, number> = { S: 0, H: 0, D: 0, C: 0 };
  for (const card of yourHand) {
    suitCounts[card.suit] += 1;
  }

  return (
    <motion.section
      initial={{ opacity: 0, scale: 0.98 }}
      animate={{ opacity: 1, scale: 1 }}
      transition={{ duration: 0.16 }}
      aria-label="Choose Supersuit"
      data-testid="strain-picker"
      className="mx-auto w-full max-w-[440px] rounded-xl border-[1.5px] border-[var(--hz-border-strong)] bg-[var(--hz-surface)] p-5 shadow-[var(--hz-sheet-shadow)]"
    >
      <div className="mb-4 text-center">
        <h2 className="font-editorial text-2xl font-bold text-[var(--hz-text)]">
          {canAct ? 'Choose Trump' : `${winnerName} won the auction`}
        </h2>
        <p className="mt-1 text-xs font-medium text-[var(--hz-text-secondary)]">
          Level {level} · {targetTricks} tricks to make
        </p>
      </div>

      {canAct ? (
        <div className="grid grid-cols-5 gap-2">
          {STRAINS.map((strain) => {
            const count = strain === 'NT' ? null : suitCounts[strain];
            return (
              <button
                key={strain}
                type="button"
                onClick={() => onChooseStrain(strain)}
                data-strain={strain}
                aria-label={`Choose ${STRAIN_FULL_NAMES[strain]}`}
                className="flex cursor-pointer flex-col items-center justify-center gap-1.5 rounded-xl border-[1.5px] border-[var(--hz-border-strong)] bg-[var(--hz-surface)] px-2 py-4 text-center shadow-[var(--hz-card-shadow)] transition-colors hover:bg-[var(--hz-surface-subtle)] hz-focus-ring"
              >
                <SuitIcon
                  suit={strain}
                  fourColorDeck={fourColorDeck}
                  surface="ui"
                  size={30}
                />
                {count !== null && (
                  <span className="text-xs font-bold text-[var(--hz-text-secondary)] tabular-nums">
                    {count}
                  </span>
                )}
              </button>
            );
          })}
        </div>
      ) : (
        <p className="py-2 text-center text-sm text-[var(--hz-text-muted)]">
          Waiting for {winnerName} to choose…
        </p>
      )}
    </motion.section>
  );
}
