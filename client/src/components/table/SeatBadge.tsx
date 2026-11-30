import type { Seat, SeatInfo } from '@handz/shared';
import { SEAT_FULL_NAMES } from './tableUtils';

export interface SeatBadgeProps {
  seat: Seat;
  info: SeatInfo;
  cardCount: number;
  isActiveTurn?: boolean;
  isDeclarer?: boolean;
  isDummy?: boolean;
  isDealer?: boolean;
  isViewer?: boolean;
  compact?: boolean;
  className?: string;
}

/**
 * Clean editorial seat label showing active turn dot, seat name, and role.
 */
export function SeatBadge({
  seat,
  info,
  cardCount,
  isActiveTurn = false,
  isDeclarer = false,
  isDummy = false,
  isDealer = false,
  isViewer = false,
  compact = false,
  className = '',
}: SeatBadgeProps) {
  const isHuman = info.type === 'human';
  const displayName =
    info.nickname ?? (isViewer ? 'You' : SEAT_FULL_NAMES[seat]);

  const roleLabel = isDeclarer
    ? 'Declarer'
    : isDummy
      ? 'Dummy'
      : isDealer
        ? 'Dealer'
        : null;

  return (
    <div
      data-seat-badge={seat}
      data-active-turn={isActiveTurn ? 'true' : 'false'}
      className={`inline-flex max-w-full items-center transition-colors ${
        compact ? 'gap-1.5 text-xs sm:gap-2 sm:text-sm' : 'gap-2 text-sm'
      } ${className}`}
    >
      {isHuman && !info.connected ? (
        <span
          title="Disconnected"
          aria-label="Disconnected"
          className="h-2 w-2 shrink-0 rounded-full bg-[var(--hz-danger)]"
        />
      ) : (
        <span
          aria-hidden="true"
          className={`h-2 w-2 shrink-0 rounded-full transition-opacity ${
            isActiveTurn ? 'bg-[var(--hz-highlight)] opacity-100' : 'opacity-0'
          }`}
        />
      )}

      <span className="font-mono text-xs font-bold text-[var(--hz-text-muted)]">
        {seat}
      </span>

      <span
        className={`truncate font-semibold ${
          compact ? 'max-w-[82px] sm:max-w-[140px]' : 'max-w-[115px] sm:max-w-[140px]'
        } ${
          isActiveTurn ? 'text-[var(--hz-text)]' : 'text-[var(--hz-text-secondary)]'
        }`}
      >
        {displayName}
      </span>

      {roleLabel && (
        <span className="shrink-0 text-xs font-bold text-[var(--hz-highlight)]">
          {roleLabel}
        </span>
      )}

      {!isViewer && (
        <span className="shrink-0 text-xs tabular-nums text-[var(--hz-text-muted)]">
          {cardCount}
        </span>
      )}
    </div>
  );
}
