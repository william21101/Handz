import { useEffect, useMemo, useRef, useState } from 'react';
import { motion } from 'framer-motion';
import { BookOpen, Eye, Sparkles } from 'lucide-react';
import {
  BID_LEVELS,
  BID_STRAIN_ORDER,
  LEVEL_ONLY_BIDS,
  SEATS,
  getLevelConfig,
  makeStrainBid,
  parseContractBid,
  type BidCall,
  type BidEntry,
  type BidLevel,
  type HandzLevel,
  type HighestBid,
  type Seat,
  type SeatInfo,
} from '@handz/shared';
import { SuitIcon } from '../cards/SuitIcon';
import { SEAT_FULL_NAMES, STRAIN_FULL_NAMES } from './tableUtils';

export interface BiddingDockProps {
  auction: BidEntry[];
  dealer: Seat;
  currentTurn: Seat;
  highestBid: HighestBid | null;
  legalBids: BidCall[];
  canAct: boolean;
  seats: Record<Seat, SeatInfo>;
  level?: HandzLevel;
  fourColorDeck?: boolean;
  onMakeBid: (bid: BidCall) => void;
  /** Optional keyboard-driven level selection request from GameTable */
  externalLevelRequest?: { level: BidLevel; seq: number } | null;
  /** Optional callback notifying parent of active level selection */
  onSelectedLevelChange?: (level: BidLevel) => void;
  /** Solo-only AI Coach button rendered inside the Auction header (omit in Multiplayer) */
  coachOpen?: boolean;
  onToggleCoach?: () => void;
}

function AuctionCell({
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

  if (!parsed.strain) {
    return <span>{parsed.level}</span>;
  }

  return (
    <span className="inline-flex items-center justify-center gap-0.5">
      <span>{parsed.level}</span>
      <SuitIcon
        suit={parsed.strain}
        fourColorDeck={fourColorDeck}
        surface="ui"
        size={14}
      />
    </span>
  );
}

/**
 * Succinct, big-graphics NYT Editorial Bidding Box supporting all 10 Handz levels.
 * - Levels 2–4: Clean horizontal 1–7 level strip + full-width Pass pill.
 * - Levels 5–10: Compact 2-tier Bidding Box (1–7 level tabs + 5 large suit/NT buttons)
 *   auto-focused on the lowest legal level so most bids take 1 tap.
 * - Supports X/XX (Levels 6–10), Level 9 Reveal, and collapsible Level 10 Guide.
 */
export function BiddingDock({
  auction,
  dealer,
  currentTurn,
  highestBid,
  legalBids,
  canAct,
  seats,
  level = 2,
  fourColorDeck = false,
  onMakeBid,
  externalLevelRequest = null,
  onSelectedLevelChange,
  coachOpen = false,
  onToggleCoach,
}: BiddingDockProps) {
  const [guideOpen, setGuideOpen] = useState(false);
  const config = getLevelConfig(level);
  const isStrainBidding = config.auctionKind === 'level_strain';

  const legalSet = useMemo(() => new Set<BidCall>(legalBids), [legalBids]);

  // Determine which bid levels (1..7) have at least one legal strain bid
  const availableStrainLevels = useMemo(() => {
    const map = new Map<BidLevel, boolean>();
    for (const lvl of BID_LEVELS) {
      const hasAny = BID_STRAIN_ORDER.some((strain) =>
        legalSet.has(makeStrainBid(lvl, strain)),
      );
      map.set(lvl, hasAny);
    }
    return map;
  }, [legalSet]);

  const lowestLegalLevel: BidLevel | null = useMemo(() => {
    for (const lvl of BID_LEVELS) {
      if (availableStrainLevels.get(lvl)) return lvl;
    }
    return null;
  }, [availableStrainLevels]);

  const [selectedLevel, setSelectedLevel] = useState<BidLevel>(
    lowestLegalLevel ?? 1,
  );
  const prevCanActRef = useRef(canAct);
  const prevAuctionLenRef = useRef(auction.length);
  const lastExternalSeqRef = useRef<number | null>(null);

  // Only sync selectedLevel while canAct is true and there is at least one legal strain bid.
  // Resets to lowestLegalLevel whenever canAct becomes true, a new auction starts,
  // or the currently selected level has no legal strain bids.
  useEffect(() => {
    const becameActive = canAct && !prevCanActRef.current;
    const isNewAuction = auction.length < prevAuctionLenRef.current;
    prevCanActRef.current = canAct;
    prevAuctionLenRef.current = auction.length;

    if (!canAct || lowestLegalLevel === null) {
      return;
    }
    if (
      becameActive ||
      isNewAuction ||
      !availableStrainLevels.get(selectedLevel)
    ) {
      setSelectedLevel(lowestLegalLevel);
    }
  }, [
    canAct,
    auction.length,
    availableStrainLevels,
    lowestLegalLevel,
    selectedLevel,
  ]);

  useEffect(() => {
    if (
      !canAct ||
      !externalLevelRequest ||
      externalLevelRequest.seq === lastExternalSeqRef.current
    ) {
      return;
    }
    lastExternalSeqRef.current = externalLevelRequest.seq;
    if (availableStrainLevels.get(externalLevelRequest.level)) {
      setSelectedLevel(externalLevelRequest.level);
    }
  }, [canAct, externalLevelRequest, availableStrainLevels]);

  const effectiveLevel: BidLevel =
    canAct && lowestLegalLevel !== null && !availableStrainLevels.get(selectedLevel)
      ? lowestLegalLevel
      : selectedLevel;

  useEffect(() => {
    if (canAct && lowestLegalLevel !== null) {
      onSelectedLevelChange?.(effectiveLevel);
    }
  }, [canAct, lowestLegalLevel, effectiveLevel, onSelectedLevelChange]);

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

  const currentSeatName =
    seats[currentTurn]?.nickname ?? SEAT_FULL_NAMES[currentTurn];

  const canDouble = legalSet.has('X');
  const canRedouble = legalSet.has('XX');
  const canReveal = legalSet.has('R');

  return (
    <motion.section
      initial={{ opacity: 0, scale: 0.98 }}
      animate={{ opacity: 1, scale: 1 }}
      transition={{ duration: 0.16 }}
      aria-label="Handz bidding auction"
      data-testid="bidding-dock"
      className="mx-auto w-full max-w-[440px] rounded-xl border-[1.5px] border-[var(--hz-border-strong)] bg-[var(--hz-surface)] p-2.5 shadow-[var(--hz-sheet-shadow)] sm:p-4"
    >
      {/* Succinct Header */}
      <div className="mb-2 flex items-center justify-between gap-2 sm:mb-3.5">
        <div className="flex items-baseline gap-2 min-w-0">
          <h2 className="font-editorial text-lg font-bold leading-none text-[var(--hz-text)] sm:text-xl">
            Auction
          </h2>
          {highestBid ? (
            <span className="inline-flex items-center gap-1 rounded-full border border-[var(--hz-border)] bg-[var(--hz-bg)] px-2.5 py-0.5 text-xs font-bold tabular-nums text-[var(--hz-text)]">
              {highestBid.strain ? (
                <>
                  {highestBid.level}
                  <SuitIcon
                    suit={highestBid.strain}
                    fourColorDeck={fourColorDeck}
                    surface="ui"
                    size={13}
                  />
                </>
              ) : (
                `Lvl ${highestBid.level}`
              )}
              {highestBid.doubled !== 'none' && (
                <span className="text-[var(--hz-danger)]">{highestBid.doubled}</span>
              )}
              <span className="font-medium text-[var(--hz-text-muted)]">
                · {highestBid.seat}
              </span>
            </span>
          ) : (
            <span className="text-xs text-[var(--hz-text-muted)]">
              Dealer {SEAT_FULL_NAMES[dealer]}
            </span>
          )}
        </div>

        <div className="flex shrink-0 items-center gap-1.5">
          {onToggleCoach && (
            <button
              type="button"
              onClick={onToggleCoach}
              aria-expanded={coachOpen}
              data-testid="bidding-dock-coach-btn"
              className={`inline-flex shrink-0 items-center gap-1 rounded-full border px-2.5 py-1 text-xs font-bold transition-colors hz-focus-ring ${
                coachOpen
                  ? 'border-[var(--hz-advice-border)] bg-[var(--hz-advice-badge-bg)] text-[var(--hz-advice-badge-text)]'
                  : 'border-[var(--hz-advice-border)]/75 bg-[var(--hz-advice-bg)] text-[var(--hz-advice-text)] hover:border-[var(--hz-advice-border)] hover:bg-[var(--hz-advice-badge-bg)] hover:text-[var(--hz-advice-badge-text)]'
              }`}
            >
              <Sparkles className="h-3.5 w-3.5" aria-hidden="true" />
              <span>AI Coach</span>
            </button>
          )}

          {config.showBiddingGuide && (
            <button
              type="button"
              onClick={() => setGuideOpen((v) => !v)}
              aria-expanded={guideOpen}
              className={`inline-flex shrink-0 items-center gap-1 rounded-full border px-2.5 py-1 text-xs font-semibold transition-colors hz-focus-ring ${
                guideOpen
                  ? 'border-[var(--hz-border-strong)] bg-[var(--hz-accent)] text-[var(--hz-accent-text)]'
                  : 'border-[var(--hz-border)] text-[var(--hz-text-secondary)] hover:border-[var(--hz-border-strong)] hover:text-[var(--hz-text)]'
              }`}
            >
              <BookOpen className="h-3.5 w-3.5" />
              Guide
            </button>
          )}
        </div>
      </div>

      {/* Optional Bridge Graduation (Level 10) Bidding Guide */}
      {config.showBiddingGuide && guideOpen && (
        <div
          data-testid="level9-bidding-guide"
          className="mb-3.5 rounded-lg border border-[var(--hz-border)] bg-[var(--hz-bg)] p-3 text-xs leading-relaxed text-[var(--hz-text-secondary)]"
        >
          <ul className="grid grid-cols-1 gap-1 sm:grid-cols-2">
            <li><strong className="text-[var(--hz-text)]">1NT</strong> 15–17 balanced</li>
            <li><strong className="text-[var(--hz-text)]">2NT</strong> 20–21 balanced</li>
            <li><strong className="text-[var(--hz-text)]">1♥/1♠</strong> 12–20, 5+ suit</li>
            <li><strong className="text-[var(--hz-text)]">1♣/1♦</strong> 12–20, longer minor</li>
            <li><strong className="text-[var(--hz-text)]">2♣</strong> 22+ strong forcing</li>
          </ul>
        </div>
      )}

      {/* Compact Bid History (only shown once bidding has started) */}
      {auction.length > 0 && (
        <div className="mb-2.5 overflow-hidden rounded-lg border border-[var(--hz-border)] sm:mb-4">
          <div className="grid grid-cols-4 border-b border-[var(--hz-border)] bg-[var(--hz-surface-subtle)] text-center text-xs font-semibold text-[var(--hz-text-muted)]">
            {SEATS.map((seat) => (
              <div
                key={seat}
                className={`py-1 sm:py-1.5 ${
                  currentTurn === seat ? 'text-[var(--hz-highlight)] font-bold' : ''
                }`}
              >
                {seat}
              </div>
            ))}
          </div>

          <div className="max-h-[min(68px,10dvh)] overflow-y-auto hz-scroll divide-y divide-[var(--hz-border)]/70 sm:max-h-[min(92px,14dvh)]">
            {rows.map((row, rowIdx) => (
              <div
                key={rowIdx}
                className="grid grid-cols-4 text-center text-xs tabular-nums sm:text-sm"
              >
                {row.map((cell, colIdx) => {
                  const seat = SEATS[colIdx];
                  const parsed = cell ? parseContractBid(cell.bid) : null;
                  const isHighest =
                    cell &&
                    parsed &&
                    highestBid &&
                    highestBid.seat === cell.seat &&
                    highestBid.level === parsed.level &&
                    highestBid.strain === parsed.strain;

                  const cellTone = !cell
                    ? 'text-[var(--hz-text-muted)]/30'
                    : cell.bid === 'P'
                      ? 'text-[var(--hz-text-muted)]'
                      : cell.bid === 'R'
                        ? 'font-semibold text-[var(--hz-info)]'
                        : cell.bid === 'X' || cell.bid === 'XX'
                          ? 'font-bold text-[var(--hz-danger)]'
                          : isHighest
                            ? 'font-extrabold text-[var(--hz-highlight)]'
                            : 'text-[var(--hz-text)]';

                  return (
                    <div
                      key={`${rowIdx}-${seat ?? colIdx}`}
                      className={`py-1 font-semibold sm:py-1.5 ${cellTone}`}
                    >
                      {!cell ? (
                        '—'
                      ) : (
                        <AuctionCell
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
      )}

      {/* Action Controls */}
      {canAct ? (
        isStrainBidding ? (
          <div data-testid="strain-bidding-box" className="space-y-2 sm:space-y-3">
            {/* Step 1: Crisp Level Selector Strip (1..7) */}
            <div
              role="group"
              aria-label="Bid level"
              className="grid grid-cols-7 gap-1 sm:gap-1.5"
            >
              {BID_LEVELS.map((lvl) => {
                const hasLegal = availableStrainLevels.get(lvl) ?? false;
                const active = effectiveLevel === lvl && hasLegal;
                return (
                  <button
                    key={lvl}
                    type="button"
                    disabled={!hasLegal}
                    onClick={() => setSelectedLevel(lvl)}
                    aria-pressed={active}
                    className={`rounded-lg border py-1.5 text-sm font-bold tabular-nums transition-colors sm:py-2 sm:text-base hz-focus-ring ${
                      active
                        ? 'border-[var(--hz-border-strong)] bg-[var(--hz-accent)] text-[var(--hz-accent-text)]'
                        : hasLegal
                          ? 'cursor-pointer border-[var(--hz-border)] bg-[var(--hz-bg)] text-[var(--hz-text)] hover:border-[var(--hz-border-strong)]'
                          : 'cursor-not-allowed border-transparent text-[var(--hz-text-muted)] opacity-25'
                    }`}
                  >
                    {lvl}
                  </button>
                );
              })}
            </div>

            {/* Step 2: 5 Large Tactile Strain Buttons for Selected Level */}
            <div className="grid grid-cols-5 gap-1.5 sm:gap-2">
              {BID_STRAIN_ORDER.map((strain) => {
                const call = makeStrainBid(effectiveLevel, strain);
                const allowed = legalSet.has(call);
                return (
                  <button
                    key={call}
                    type="button"
                    onClick={() => onMakeBid(call)}
                    disabled={!allowed}
                    data-bid={call}
                    aria-label={`Bid ${effectiveLevel} ${STRAIN_FULL_NAMES[strain]}`}
                    className={`flex items-center justify-center gap-1 rounded-xl border-[1.5px] py-2.5 transition-colors sm:py-3.5 hz-focus-ring ${
                      allowed
                        ? 'cursor-pointer border-[var(--hz-border-strong)] bg-[var(--hz-surface)] text-[var(--hz-text)] shadow-[var(--hz-card-shadow)] hover:bg-[var(--hz-surface-subtle)]'
                        : 'cursor-not-allowed border-[var(--hz-border)]/50 bg-[var(--hz-surface-subtle)] text-[var(--hz-text-muted)] opacity-30'
                    }`}
                  >
                    <span className="text-base font-extrabold leading-none tabular-nums sm:text-lg">
                      {effectiveLevel}
                    </span>
                    <SuitIcon
                      suit={strain}
                      fourColorDeck={fourColorDeck}
                      surface="ui"
                      size={strain === 'NT' ? 20 : 18}
                    />
                  </button>
                );
              })}
            </div>

            {/* Step 3: Clean Action Bar (Pass / X or XX / Reveal) */}
            <div className="flex items-center gap-2 pt-0.5">
              <button
                type="button"
                onClick={() => onMakeBid('P')}
                disabled={!legalSet.has('P')}
                data-bid="P"
                className="flex-1 rounded-full border-[1.5px] border-[var(--hz-border-strong)] bg-[var(--hz-surface)] py-2 text-xs font-semibold text-[var(--hz-text)] transition-colors hover:bg-[var(--hz-surface-subtle)] disabled:cursor-not-allowed disabled:opacity-30 sm:py-2.5 sm:text-sm hz-focus-ring"
              >
                Pass
              </button>

              {config.allowDoubleRedouble && (
                <button
                  type="button"
                  onClick={() => onMakeBid(canRedouble ? 'XX' : 'X')}
                  disabled={!canDouble && !canRedouble}
                  data-bid={canRedouble ? 'XX' : 'X'}
                  className={`flex-1 rounded-full border-[1.5px] py-2 text-xs font-semibold transition-colors sm:py-2.5 sm:text-sm hz-focus-ring ${
                    canDouble || canRedouble
                      ? 'cursor-pointer border-[var(--hz-danger)] bg-[var(--hz-danger-soft)] text-[var(--hz-danger)] hover:bg-[var(--hz-danger)] hover:text-white'
                      : 'cursor-not-allowed border-[var(--hz-border)] text-[var(--hz-text-muted)] opacity-30'
                  }`}
                >
                  {canRedouble ? 'Redouble (XX)' : 'Double (X)'}
                </button>
              )}

              {config.factSheetMode === 'reveal_action' && (
                <button
                  type="button"
                  onClick={() => onMakeBid('R')}
                  disabled={!canReveal}
                  data-bid="R"
                  title="Show your HCP and suit counts on your Fact Sheet (once per deal)"
                  className={`inline-flex flex-1 items-center justify-center gap-1.5 rounded-full border-[1.5px] py-2 text-xs font-semibold transition-colors sm:py-2.5 sm:text-sm hz-focus-ring ${
                    canReveal
                      ? 'cursor-pointer border-[var(--hz-info)] bg-[var(--hz-info-soft)] text-[var(--hz-info)] hover:bg-[var(--hz-info)] hover:text-white'
                      : 'cursor-not-allowed border-[var(--hz-border)] text-[var(--hz-text-muted)] opacity-30'
                  }`}
                >
                  <Eye className="h-3.5 w-3.5 sm:h-4 sm:w-4" />
                  Reveal
                </button>
              )}
            </div>
          </div>
        ) : (
          /* Levels 2–4: Clean horizontal 1–7 level buttons + full-width Pass pill */
          <div className="space-y-2 sm:space-y-3">
            <div className="grid grid-cols-7 gap-1 sm:gap-1.5">
              {LEVEL_ONLY_BIDS.map((lvlCall) => {
                const lvlNum = Number(lvlCall);
                const allowed = legalSet.has(lvlCall);
                return (
                  <button
                    key={lvlCall}
                    type="button"
                    onClick={() => onMakeBid(lvlCall)}
                    disabled={!allowed}
                    data-bid={lvlCall}
                    aria-label={`Bid level ${lvlNum} (${lvlNum + 6} tricks)`}
                    className={`flex flex-col items-center justify-center rounded-xl border-[1.5px] py-2 transition-colors sm:py-2.5 hz-focus-ring ${
                      allowed
                        ? 'cursor-pointer border-[var(--hz-border-strong)] bg-[var(--hz-surface)] text-[var(--hz-text)] shadow-[var(--hz-card-shadow)] hover:bg-[var(--hz-accent)] hover:text-[var(--hz-accent-text)]'
                        : 'cursor-not-allowed border-[var(--hz-border)]/40 text-[var(--hz-text-muted)] opacity-25'
                    }`}
                  >
                    <span className="text-base font-extrabold leading-none tabular-nums sm:text-lg">
                      {lvlNum}
                    </span>
                    <span className="mt-1 text-[10px] font-medium opacity-60 tabular-nums">
                      {lvlNum + 6}
                    </span>
                  </button>
                );
              })}
            </div>

            <button
              type="button"
              onClick={() => onMakeBid('P')}
              disabled={!legalSet.has('P')}
              data-bid="P"
              className="w-full rounded-full border-[1.5px] border-[var(--hz-border-strong)] bg-[var(--hz-surface)] py-2 text-xs font-semibold text-[var(--hz-text)] transition-colors hover:bg-[var(--hz-surface-subtle)] disabled:cursor-not-allowed disabled:opacity-30 sm:py-2.5 sm:text-sm hz-focus-ring"
            >
              Pass
            </button>
          </div>
        )
      ) : (
        <p className="py-1.5 text-center text-xs text-[var(--hz-text-muted)] sm:py-2 sm:text-sm">
          Waiting for {currentSeatName}…
        </p>
      )}
    </motion.section>
  );
}
