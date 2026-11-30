import { useEffect, useRef } from 'react';
import { AnimatePresence, motion } from 'framer-motion';
import { X } from 'lucide-react';
import {
  SEATS,
  parseContractBid,
  type BidCall,
  type BidEntry,
  type Contract,
  type Seat,
  type SeatInfo,
} from '@handz/shared';
import { SuitIcon } from '../cards/SuitIcon';
import { useFocusTrap } from '../common/useFocusTrap';
import { SEAT_FULL_NAMES } from './tableUtils';

export interface AuctionGridProps {
  auction: BidEntry[];
  dealer: Seat;
  fourColorDeck: boolean;
  compact?: boolean;
}

function AuctionBidLabel({
  call,
  fourColorDeck,
}: {
  call: BidCall;
  fourColorDeck: boolean;
}) {
  if (call === 'P') return <span>Pass</span>;
  if (call === 'R') return <span>Reveal</span>;
  if (call === 'X') return <span>X</span>;
  if (call === 'XX') return <span>XX</span>;

  const parsed = parseContractBid(call);
  if (!parsed) return <span>{call}</span>;
  if (!parsed.strain) return <span>{parsed.level}</span>;

  return (
    <span className="inline-flex items-center justify-center gap-0.5">
      <span>{parsed.level}</span>
      <SuitIcon
        suit={parsed.strain}
        fourColorDeck={fourColorDeck}
        surface="ui"
        size={13}
      />
    </span>
  );
}

/**
 * Shared 4-column N/E/S/W auction table aligned to the dealer seat.
 * Used in both AuctionHistoryPopover and DealInspectorModal.
 */
export function AuctionGrid({
  auction,
  dealer,
  fourColorDeck,
  compact = false,
}: AuctionGridProps) {
  const dealerIdx = SEATS.indexOf(dealer);
  const cells: Array<BidEntry | null> = [];
  for (let i = 0; i < dealerIdx; i++) {
    cells.push(null);
  }
  for (const entry of auction) {
    cells.push(entry);
  }

  const rowCount = Math.ceil(cells.length / 4);
  const rows: Array<Array<BidEntry | null>> = [];
  for (let r = 0; r < rowCount; r++) {
    const row: Array<BidEntry | null> = [];
    for (let c = 0; c < 4; c++) {
      row.push(cells[r * 4 + c] ?? null);
    }
    rows.push(row);
  }

  // Identify the last non-special contract bid for highlight styling
  let lastContractIdx = -1;
  for (let i = cells.length - 1; i >= 0; i--) {
    const entry = cells[i];
    if (entry && parseContractBid(entry.bid)) {
      lastContractIdx = i;
      break;
    }
  }

  return (
    <div
      data-testid="auction-grid"
      className="overflow-hidden rounded-lg border border-[var(--hz-border)] bg-[var(--hz-surface)]"
    >
      <div className="grid grid-cols-4 border-b border-[var(--hz-border)] bg-[var(--hz-surface-subtle)] text-center text-xs font-semibold text-[var(--hz-text-muted)]">
        {SEATS.map((seat) => (
          <div key={seat} className="py-1.5">
            <span className="text-[var(--hz-text)]">{seat}</span>
            {seat === dealer && (
              <span
                title="Dealer"
                className="ml-1 text-[10px] font-bold uppercase text-[var(--hz-highlight)]"
              >
                D
              </span>
            )}
          </div>
        ))}
      </div>

      <div
        className={`overflow-y-auto hz-scroll divide-y divide-[var(--hz-border)]/70 ${
          compact ? 'max-h-[132px]' : 'max-h-[240px]'
        }`}
      >
        {rows.map((row, rowIdx) => (
          <div
            key={rowIdx}
            className={`grid grid-cols-4 text-center tabular-nums ${
              compact ? 'text-xs' : 'text-sm'
            }`}
          >
            {row.map((cell, colIdx) => {
              const cellIdx = rowIdx * 4 + colIdx;
              const seat = SEATS[colIdx];
              const isFinalContractBid = cell !== null && cellIdx === lastContractIdx;

              const cellTone = !cell
                ? 'text-[var(--hz-text-muted)]/30'
                : cell.bid === 'P'
                  ? 'text-[var(--hz-text-muted)]'
                  : cell.bid === 'R'
                    ? 'font-semibold text-[var(--hz-info)]'
                    : cell.bid === 'X' || cell.bid === 'XX'
                      ? 'font-bold text-[var(--hz-danger)]'
                      : isFinalContractBid
                        ? 'font-extrabold text-[var(--hz-highlight)]'
                        : 'text-[var(--hz-text)]';

              return (
                <div
                  key={`${rowIdx}-${seat ?? colIdx}`}
                  className={`${compact ? 'py-1' : 'py-1.5'} font-semibold ${cellTone}`}
                >
                  {!cell ? (
                    '—'
                  ) : (
                    <AuctionBidLabel
                      call={cell.bid}
                      fourColorDeck={fourColorDeck}
                    />
                  )}
                </div>
              );
            })}
          </div>
        ))}
      </div>
    </div>
  );
}

export interface AuctionHistoryPopoverProps {
  open: boolean;
  auction: BidEntry[];
  dealer: Seat;
  contract: Contract | null;
  seats: Record<Seat, SeatInfo>;
  fourColorDeck: boolean;
  onClose: () => void;
}

/**
 * Editorial modal showing the complete N/E/S/W auction sequence, dealer,
 * and resulting contract during play or post-hand review.
 */
export function AuctionHistoryPopover({
  open,
  auction,
  dealer,
  contract,
  seats,
  fourColorDeck,
  onClose,
}: AuctionHistoryPopoverProps) {
  const dialogRef = useRef<HTMLDivElement>(null);
  useFocusTrap(dialogRef, open && auction.length > 0);

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        onClose();
      }
    };
    document.addEventListener('keydown', onKeyDown);
    return () => document.removeEventListener('keydown', onKeyDown);
  }, [open, onClose]);

  const dealerName = seats[dealer]?.nickname ?? SEAT_FULL_NAMES[dealer];
  const declarerName = contract
    ? (seats[contract.declarer]?.nickname ?? SEAT_FULL_NAMES[contract.declarer])
    : null;

  return (
    <AnimatePresence>
      {open && auction.length > 0 && (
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
            aria-label="Auction history"
            data-testid="auction-history-popover"
            initial={{ opacity: 0, scale: 0.96 }}
            animate={{ opacity: 1, scale: 1 }}
            exit={{ opacity: 0, scale: 0.97 }}
            transition={{ duration: 0.15 }}
            onClick={(e) => e.stopPropagation()}
            className="w-full max-w-sm rounded-xl border-[1.5px] border-[var(--hz-border-strong)] bg-[var(--hz-surface)] p-4 shadow-[var(--hz-sheet-shadow)] focus:outline-none"
          >
            <div className="mb-3 flex items-start justify-between gap-2">
              <div>
                <h2 className="font-editorial text-lg font-bold text-[var(--hz-text)]">
                  Auction History
                </h2>
                <p className="text-xs text-[var(--hz-text-secondary)]">
                  Dealer: {SEAT_FULL_NAMES[dealer]} ({dealerName})
                </p>
              </div>
              <button
                type="button"
                onClick={onClose}
                aria-label="Close auction history"
                className="rounded-lg p-1 text-[var(--hz-text-muted)] transition-colors hover:bg-[var(--hz-surface-hover)] hover:text-[var(--hz-text)] hz-focus-ring"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            {contract && (
              <div
                data-testid="auction-final-contract"
                className="mb-3 flex flex-wrap items-center justify-between gap-2 rounded-lg border border-[var(--hz-border)] bg-[var(--hz-bg)] px-3 py-2 text-xs"
              >
                <span className="font-semibold text-[var(--hz-text-secondary)]">
                  Final Contract
                </span>
                <span className="inline-flex items-center gap-1.5 font-bold tabular-nums text-[var(--hz-text)]">
                  <span className="inline-flex items-center gap-0.5">
                    {contract.level}
                    <SuitIcon
                      suit={contract.strain}
                      fourColorDeck={fourColorDeck}
                      surface="ui"
                      size={14}
                    />
                    {contract.doubled && contract.doubled !== 'none' && (
                      <span className="text-[var(--hz-danger)]">
                        {contract.doubled}
                      </span>
                    )}
                  </span>
                  {contract.vulnerable && (
                    <span className="rounded-full border border-[var(--hz-danger)] bg-[var(--hz-danger-soft)] px-1.5 py-0.25 text-[10px] font-bold uppercase text-[var(--hz-danger)]">
                      Vul
                    </span>
                  )}
                  <span className="font-medium text-[var(--hz-text-muted)]">
                    by {SEAT_FULL_NAMES[contract.declarer]}
                    {declarerName !== SEAT_FULL_NAMES[contract.declarer]
                      ? ` (${declarerName})`
                      : ''}
                  </span>
                </span>
              </div>
            )}

            <AuctionGrid
              auction={auction}
              dealer={dealer}
              fourColorDeck={fourColorDeck}
            />
          </motion.div>
        </motion.div>
      )}
    </AnimatePresence>
  );
}
