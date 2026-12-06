import { useEffect, useMemo, useRef, useState } from 'react';
import { AnimatePresence, motion } from 'framer-motion';
import {
  Check,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  ChevronUp,
  ChevronsLeft,
  ChevronsRight,
  Gavel,
  Link2,
  Play,
  RotateCcw,
  X,
} from 'lucide-react';
import {
  RANK_LABELS,
  calculateHcp,
  formatBidCallCompact,
  reviewAuction,
  type AuctionReviewGrade,
  type BidEntry,
  type Card,
  type CompletedTrick,
  type HandScore,
  type HandzLevel,
  type Seat,
  type SeatInfo,
  type Suit,
  type Vulnerability,
} from '@handz/shared';
import { PlayingCard } from '../cards/PlayingCard';
import { SuitIcon } from '../cards/SuitIcon';
import { useFocusTrap } from '../common/useFocusTrap';
import { AuctionGrid } from './AuctionHistoryPopover';
import {
  SEAT_FULL_NAMES,
  cardKey,
  getDummySeat,
  getPartnership,
  groupCardsBySuit,
} from './tableUtils';

export interface DealInspectorModalProps {
  open: boolean;
  score: HandScore;
  allHands: Record<Seat, Card[]>;
  completedTricks: CompletedTrick[];
  seats: Record<Seat, SeatInfo>;
  fourColorDeck: boolean;
  auction?: BidEntry[];
  dealer?: Seat;
  level?: HandzLevel;
  vulnerability?: Vulnerability;
  viewerSeat?: Seat | null;
  allowAdvice?: boolean;
  dealShareUrl?: string | null;
  onReplayFromTrick?: (trickIndex: number) => void;
  onClose: () => void;
}

const COMPASS_SUITS: readonly Suit[] = ['S', 'H', 'D', 'C'];

function CompassHandBox({
  seat,
  cards,
  seatInfo,
  isDeclarer,
  isDummy,
  isCurrentWinner,
  isCurrentLeader,
  playedBefore,
  playedNow,
  fourColorDeck,
}: {
  seat: Seat;
  cards: Card[];
  seatInfo: SeatInfo;
  isDeclarer: boolean;
  isDummy: boolean;
  isCurrentWinner: boolean;
  isCurrentLeader: boolean;
  playedBefore: ReadonlySet<string>;
  playedNow: ReadonlySet<string>;
  fourColorDeck: boolean;
}) {
  const groups = useMemo(
    () => groupCardsBySuit(cards, null, fourColorDeck),
    [cards, fourColorDeck],
  );
  const bySuit = useMemo(
    () => new Map(groups.map((g) => [g.suit, g.cards])),
    [groups],
  );
  const hcp = useMemo(() => calculateHcp(cards), [cards]);
  const name = seatInfo.nickname ?? SEAT_FULL_NAMES[seat];

  return (
    <div
      data-testid={`inspector-hand-${seat}`}
      className={`rounded-xl border bg-[var(--hz-surface)] px-3 py-2.5 transition-colors ${
        isCurrentWinner
          ? 'border-[1.5px] border-[var(--hz-highlight)]'
          : 'border-[var(--hz-border)]'
      }`}
    >
      <div className="mb-1.5 flex flex-wrap items-center justify-between gap-x-2 gap-y-1 text-xs">
        <div className="flex min-w-0 max-w-full items-center gap-1.5">
          <span className="shrink-0 font-mono text-[11px] font-bold text-[var(--hz-text-muted)]">
            {seat}
          </span>
          <span className="shrink-0 font-semibold text-[var(--hz-text)]">
            {SEAT_FULL_NAMES[seat]}
          </span>
          <span className="hidden min-w-0 truncate text-[var(--hz-text-muted)] sm:inline">
            ({name})
          </span>
        </div>

        <div className="flex shrink-0 flex-wrap items-center gap-x-1.5 gap-y-0.5 tabular-nums">
          <span className="text-[11px] font-semibold text-[var(--hz-text-muted)]">
            {hcp} HCP
          </span>
          {isDeclarer && (
            <span className="text-[10px] font-bold uppercase text-[var(--hz-highlight)]">
              Declarer
            </span>
          )}
          {isDummy && (
            <span className="text-[10px] font-bold uppercase text-[var(--hz-text-secondary)]">
              Dummy
            </span>
          )}
          {isCurrentLeader && (
            <span className="rounded bg-[var(--hz-surface-subtle)] px-1 py-0.25 text-[10px] font-semibold text-[var(--hz-text-secondary)]">
              Lead
            </span>
          )}
        </div>
      </div>

      <div className="space-y-0.5 text-xs sm:text-sm tabular-nums">
        {COMPASS_SUITS.map((suit) => {
          const list = bySuit.get(suit) ?? [];
          return (
            <div key={suit} className="flex items-center gap-2 leading-snug">
              <SuitIcon
                suit={suit}
                fourColorDeck={fourColorDeck}
                surface="ui"
                size={13}
              />
              <div className="flex flex-wrap items-center gap-x-1.5 gap-y-0.5">
                {list.length === 0 ? (
                  <span className="text-[var(--hz-text-muted)]/50">—</span>
                ) : (
                  list.map((c) => {
                    const key = cardKey(c);
                    const isNow = playedNow.has(key);
                    const isBefore = playedBefore.has(key);
                    return (
                      <span
                        key={key}
                        data-card-state={
                          isNow ? 'current-trick' : isBefore ? 'played' : 'remaining'
                        }
                        className={
                          isNow
                            ? 'rounded bg-[var(--hz-highlight)] px-1 font-extrabold text-white'
                            : isBefore
                              ? 'font-medium text-[var(--hz-text-muted)]/40 line-through'
                              : 'font-bold text-[var(--hz-text)]'
                        }
                      >
                        {RANK_LABELS[c.rank]}
                      </span>
                    );
                  })
                )}
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
}

/**
 * Full-compass (N / W / E / S) post-hand inspector with trick-by-trick replay.
 */
export function DealInspectorModal({
  open,
  score,
  allHands,
  completedTricks,
  seats,
  fourColorDeck,
  auction,
  dealer,
  level,
  vulnerability = 'none',
  viewerSeat = null,
  allowAdvice = true,
  dealShareUrl = null,
  onReplayFromTrick,
  onClose,
}: DealInspectorModalProps) {
  const maxStep = completedTricks.length;
  // 0 = Full initial deal; 1..maxStep = Trick 1..13
  const [step, setStep] = useState(0);
  const [auctionOpen, setAuctionOpen] = useState(false);
  const [bidReviewOpen, setBidReviewOpen] = useState(false);
  const [copiedLink, setCopiedLink] = useState(false);
  const dialogRef = useRef<HTMLDivElement>(null);
  const copyTimerRef = useRef<number | null>(null);

  useFocusTrap(dialogRef, open);

  useEffect(() => {
    if (open) {
      setStep(0);
      setAuctionOpen(false);
      setBidReviewOpen(false);
      setCopiedLink(false);
    }
  }, [open]);

  useEffect(() => {
    return () => {
      if (copyTimerRef.current !== null) {
        window.clearTimeout(copyTimerRef.current);
      }
    };
  }, []);

  const handleCopyDealLink = async () => {
    if (!dealShareUrl) return;
    const fullUrl =
      dealShareUrl.startsWith('http://') || dealShareUrl.startsWith('https://')
        ? dealShareUrl
        : `${window.location.origin}${dealShareUrl.startsWith('/') ? '' : '/'}${dealShareUrl}`;
    try {
      if (navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(fullUrl);
      }
    } catch {
      // Ignore clipboard errors in restricted environments
    }
    setCopiedLink(true);
    if (copyTimerRef.current !== null) {
      window.clearTimeout(copyTimerRef.current);
    }
    copyTimerRef.current = window.setTimeout(() => {
      setCopiedLink(false);
      copyTimerRef.current = null;
    }, 2000);
  };

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        onClose();
      } else if (e.key === 'ArrowRight') {
        e.preventDefault();
        setStep((prev) => Math.min(maxStep, prev + 1));
      } else if (e.key === 'ArrowLeft') {
        e.preventDefault();
        setStep((prev) => Math.max(0, prev - 1));
      } else if (e.key === 'Home') {
        e.preventDefault();
        setStep(0);
      } else if (e.key === 'End') {
        e.preventDefault();
        setStep(maxStep);
      }
    };
    document.addEventListener('keydown', onKeyDown);
    return () => document.removeEventListener('keydown', onKeyDown);
  }, [open, maxStep, onClose]);

  const activeTrick: CompletedTrick | null =
    step > 0 ? (completedTricks[step - 1] ?? null) : null;

  const { playedBefore, playedNow, nsSoFar, ewSoFar } = useMemo(() => {
    const before = new Set<string>();
    const now = new Set<string>();
    let ns = 0;
    let ew = 0;

    for (let i = 0; i < step; i++) {
      const trick = completedTricks[i];
      if (!trick) continue;
      if (getPartnership(trick.winner) === 'NS') ns += 1;
      else ew += 1;

      const targetSet = i === step - 1 ? now : before;
      for (const play of trick.plays) {
        targetSet.add(cardKey(play.card));
      }
    }

    return {
      playedBefore: before,
      playedNow: now,
      nsSoFar: ns,
      ewSoFar: ew,
    };
  }, [completedTricks, step]);

  const dummySeat = getDummySeat(score.contract);
  const trumpSuit: Suit | null =
    score.contract.strain !== 'NT' ? score.contract.strain : null;

  const activePlayBySeat = useMemo(() => {
    const map = new Map<Seat, { card: Card; order: number }>();
    if (activeTrick) {
      activeTrick.plays.forEach((play, idx) => {
        map.set(play.seat, { card: play.card, order: idx + 1 });
      });
    }
    return map;
  }, [activeTrick]);

  const hasAuction = Boolean(auction && auction.length > 0);
  const effectiveDealer: Seat = dealer ?? auction?.[0]?.seat ?? 'S';
  const canReviewBids =
    allowAdvice &&
    hasAuction &&
    level !== undefined &&
    level >= 2 &&
    viewerSeat !== null;

  const auctionReview = useMemo(() => {
    if (!canReviewBids || !bidReviewOpen || !auction || !level || !viewerSeat) {
      return [];
    }
    return reviewAuction({
      level,
      vulnerability,
      dealer: effectiveDealer,
      allHands,
      auction,
      viewerSeat,
    });
  }, [
    canReviewBids,
    bidReviewOpen,
    auction,
    level,
    vulnerability,
    effectiveDealer,
    allHands,
    viewerSeat,
  ]);

  const gradeBadgeClass = (grade: AuctionReviewGrade): string => {
    if (grade === 'Optimal') {
      return 'border-[var(--hz-advice-border)] bg-[var(--hz-advice-badge-bg)] text-[var(--hz-advice-badge-text)]';
    }
    if (grade === 'Reasonable') {
      return 'border-[var(--hz-border)] bg-[var(--hz-surface-subtle)] text-[var(--hz-text-secondary)]';
    }
    return 'border-[var(--hz-danger)]/50 bg-[var(--hz-danger-soft)] text-[var(--hz-danger)]';
  };

  return (
    <AnimatePresence>
      {open && (
        <motion.div
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          exit={{ opacity: 0 }}
          transition={{ duration: 0.14 }}
          onClick={onClose}
          className="fixed inset-0 z-50 flex items-center justify-center bg-[var(--hz-overlay)] p-2 sm:p-4"
        >
          <motion.div
            ref={dialogRef}
            tabIndex={-1}
            role="dialog"
            aria-modal="true"
            aria-label="Inspect all 4 hands and trick walkthrough"
            data-testid="all-hands-inspector"
            initial={{ opacity: 0, scale: 0.97 }}
            animate={{ opacity: 1, scale: 1 }}
            exit={{ opacity: 0, scale: 0.98 }}
            transition={{ duration: 0.15 }}
            onClick={(e) => e.stopPropagation()}
            className="flex max-h-[94dvh] w-full max-w-4xl flex-col overflow-hidden rounded-xl border-[1.5px] border-[var(--hz-border-strong)] bg-[var(--hz-bg)] shadow-[var(--hz-sheet-shadow)] focus:outline-none"
          >
            {/* Header */}
            <div className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-b border-[var(--hz-border)] bg-[var(--hz-surface)] px-4 py-3">
              <div className="flex flex-wrap items-center gap-2.5">
                <h2 className="font-editorial text-lg font-bold text-[var(--hz-text)] sm:text-xl">
                  Deal Review
                </h2>
                <span className="inline-flex items-center gap-1 rounded-full border border-[var(--hz-border-strong)] bg-[var(--hz-bg)] px-2.5 py-0.5 text-xs font-bold tabular-nums text-[var(--hz-text)]">
                  {score.contract.level}
                  <SuitIcon
                    suit={score.contract.strain}
                    fourColorDeck={fourColorDeck}
                    surface="ui"
                    size={13}
                  />
                  {score.contract.doubled && score.contract.doubled !== 'none' && (
                    <span className="text-[var(--hz-danger)]">
                      {score.contract.doubled}
                    </span>
                  )}
                  <span className="font-medium text-[var(--hz-text-muted)]">
                    · {SEAT_FULL_NAMES[score.contract.declarer]}
                  </span>
                </span>
                <span className="text-xs font-semibold tabular-nums text-[var(--hz-text-secondary)]">
                  {step === 0
                    ? score.made
                      ? `Made (${score.tricksWon}/${score.targetTricks})`
                      : `Down ${score.undertricks}`
                    : `After Trick ${step}: NS ${nsSoFar} – EW ${ewSoFar}`}
                </span>
              </div>

              <div className="flex items-center gap-1.5">
                {hasAuction && (
                  <button
                    type="button"
                    onClick={() => setAuctionOpen((v) => !v)}
                    aria-expanded={auctionOpen}
                    data-testid="inspector-toggle-auction"
                    className={`inline-flex items-center gap-1 rounded-full border px-2.5 py-1 text-xs font-semibold transition-colors hz-focus-ring ${
                      auctionOpen
                        ? 'border-[var(--hz-border-strong)] bg-[var(--hz-accent)] text-[var(--hz-accent-text)]'
                        : 'border-[var(--hz-border)] bg-[var(--hz-bg)] text-[var(--hz-text-secondary)] hover:border-[var(--hz-border-strong)] hover:text-[var(--hz-text)]'
                    }`}
                  >
                    <Gavel className="h-3.5 w-3.5" />
                    <span>Auction</span>
                    {auctionOpen ? (
                      <ChevronUp className="h-3 w-3" />
                    ) : (
                      <ChevronDown className="h-3 w-3" />
                    )}
                  </button>
                )}

                {dealShareUrl && (
                  <button
                    type="button"
                    onClick={handleCopyDealLink}
                    data-testid="copy-deal-link-btn"
                    className="inline-flex items-center gap-1 rounded-full border border-[var(--hz-border)] bg-[var(--hz-bg)] px-2.5 py-1 text-xs font-semibold text-[var(--hz-text-secondary)] transition-colors hover:border-[var(--hz-border-strong)] hover:text-[var(--hz-text)] hz-focus-ring"
                  >
                    {copiedLink ? (
                      <>
                        <Check className="h-3.5 w-3.5 text-[var(--hz-success)]" />
                        <span className="text-[var(--hz-success)]">Copied!</span>
                      </>
                    ) : (
                      <>
                        <Link2 className="h-3.5 w-3.5" />
                        <span>Copy Deal Link</span>
                      </>
                    )}
                  </button>
                )}

                <button
                  type="button"
                  onClick={onClose}
                  aria-label="Close deal review"
                  className="inline-flex h-8 w-8 items-center justify-center rounded-full text-[var(--hz-text-secondary)] transition-colors hover:bg-[var(--hz-surface-hover)] hover:text-[var(--hz-text)] hz-focus-ring"
                >
                  <X className="h-4 w-4" />
                </button>
              </div>
            </div>

            {/* Collapsible Auction Strip */}
            {hasAuction && auctionOpen && auction && (
              <div
                data-testid="inspector-auction-panel"
                className="shrink-0 max-h-[38dvh] overflow-y-auto border-b border-[var(--hz-border)] bg-[var(--hz-surface-subtle)]/60 px-4 py-2.5 hz-scroll"
              >
                <div className="mx-auto max-w-xl">
                  <div className="mb-1.5 flex flex-wrap items-center justify-between gap-2 text-[11px] font-semibold text-[var(--hz-text-secondary)]">
                    <div className="flex items-center gap-2">
                      <span>Auction ({auction.length} calls)</span>
                      <span>· Dealer: {SEAT_FULL_NAMES[effectiveDealer]}</span>
                    </div>
                    {canReviewBids && (
                      <button
                        type="button"
                        data-testid="inspector-review-bids-btn"
                        aria-expanded={bidReviewOpen}
                        onClick={() => setBidReviewOpen((v) => !v)}
                        className={`inline-flex items-center gap-1 rounded-full border px-2.5 py-0.5 text-[11px] font-bold transition-colors hz-focus-ring ${
                          bidReviewOpen
                            ? 'border-[var(--hz-advice-border)] bg-[var(--hz-advice-badge-bg)] text-[var(--hz-advice-badge-text)]'
                            : 'border-[var(--hz-advice-border)]/70 bg-[var(--hz-advice-bg)] text-[var(--hz-advice-text)] hover:border-[var(--hz-advice-border)]'
                        }`}
                      >
                        {bidReviewOpen ? 'Hide Bid Review' : 'Review My Bids'}
                      </button>
                    )}
                  </div>

                  <div className="mx-auto max-w-sm">
                    <AuctionGrid
                      auction={auction}
                      dealer={effectiveDealer}
                      fourColorDeck={fourColorDeck}
                      compact
                    />
                  </div>

                  {canReviewBids && bidReviewOpen && (
                    <div
                      data-testid="inspector-bid-review-list"
                      className="mt-2.5 space-y-1.5 border-t border-[var(--hz-border)] pt-2"
                    >
                      <div className="flex items-center justify-between text-[10px] font-bold uppercase tracking-wider text-[var(--hz-text-muted)]">
                        <span>Fair-Information Bid Review (Level {level})</span>
                        <span>
                          {auctionReview.filter((r) => r.isOptimal).length}/
                          {auctionReview.length} Optimal
                        </span>
                      </div>
                      {auctionReview.length === 0 ? (
                        <p className="text-xs text-[var(--hz-text-muted)]">
                          No bids to review for your seat on this deal.
                        </p>
                      ) : (
                        <ul className="space-y-1.5">
                          {auctionReview.map((item, idx) => (
                            <li
                              key={`${item.auctionIndex}-${item.actualBid}`}
                              data-testid={`inspector-bid-review-item-${idx}`}
                              className="rounded-lg border border-[var(--hz-border)] bg-[var(--hz-surface)] px-2.5 py-1.5 text-xs"
                            >
                              <div className="flex flex-wrap items-center justify-between gap-1.5">
                                <div className="flex items-center gap-1.5 font-semibold text-[var(--hz-text)]">
                                  <span className="font-mono text-[10px] text-[var(--hz-text-muted)]">
                                    #{idx + 1}
                                  </span>
                                  <span>
                                    You bid{' '}
                                    <strong>
                                      {formatBidCallCompact(item.actualBid)}
                                    </strong>
                                  </span>
                                  {!item.isOptimal && (
                                    <span className="text-[11px] text-[var(--hz-text-secondary)]">
                                      · Best:{' '}
                                      <strong className="text-[var(--hz-highlight)]">
                                        {formatBidCallCompact(item.recommendedBid)}
                                      </strong>
                                    </span>
                                  )}
                                </div>
                                <span
                                  className={`rounded-full border px-2 py-0.25 text-[10px] font-bold ${gradeBadgeClass(
                                    item.grade,
                                  )}`}
                                >
                                  {item.grade}
                                </span>
                              </div>
                              <p className="mt-1 text-[11px] leading-snug text-[var(--hz-text-secondary)]">
                                {item.explanation}
                              </p>
                            </li>
                          ))}
                        </ul>
                      )}
                    </div>
                  )}
                </div>
              </div>
            )}

            {/* Compass Body: Strict N (top), W (left), Center Trick, E (right), S (bottom) */}
            <div className="min-h-0 flex-1 overflow-y-auto p-3 sm:p-4 hz-scroll">
              <div className="mx-auto grid max-w-3xl grid-cols-1 gap-2.5 sm:grid-cols-3 sm:items-center sm:gap-3">
                {/* NORTH (top center) */}
                <div className="sm:col-start-2 sm:row-start-1">
                  <CompassHandBox
                    seat="N"
                    cards={allHands.N}
                    seatInfo={seats.N}
                    isDeclarer={score.contract.declarer === 'N'}
                    isDummy={dummySeat === 'N'}
                    isCurrentWinner={activeTrick?.winner === 'N'}
                    isCurrentLeader={activeTrick?.leader === 'N'}
                    playedBefore={playedBefore}
                    playedNow={playedNow}
                    fourColorDeck={fourColorDeck}
                  />
                </div>

                {/* WEST (middle left) */}
                <div className="sm:col-start-1 sm:row-start-2">
                  <CompassHandBox
                    seat="W"
                    cards={allHands.W}
                    seatInfo={seats.W}
                    isDeclarer={score.contract.declarer === 'W'}
                    isDummy={dummySeat === 'W'}
                    isCurrentWinner={activeTrick?.winner === 'W'}
                    isCurrentLeader={activeTrick?.leader === 'W'}
                    playedBefore={playedBefore}
                    playedNow={playedNow}
                    fourColorDeck={fourColorDeck}
                  />
                </div>

                {/* CENTER TRICK STAGE */}
                <div
                  data-testid="inspector-center-stage"
                  className="flex min-h-[190px] flex-col items-center justify-center rounded-xl border border-[var(--hz-border)] bg-[var(--hz-surface)] p-3 sm:col-start-2 sm:row-start-2"
                >
                  {activeTrick ? (
                    <>
                      <div className="grid w-full max-w-[196px] grid-cols-3 grid-rows-3 items-center justify-items-center gap-0.5">
                        {(
                          [
                            { seat: 'N' as const, pos: 'col-start-2 row-start-1' },
                            { seat: 'W' as const, pos: 'col-start-1 row-start-2' },
                            { seat: 'E' as const, pos: 'col-start-3 row-start-2' },
                            { seat: 'S' as const, pos: 'col-start-2 row-start-3' },
                          ] as const
                        ).map(({ seat, pos }) => {
                          const entry = activePlayBySeat.get(seat);
                          const isWinner = activeTrick.winner === seat;
                          return (
                            <div
                              key={seat}
                              data-inspector-play={seat}
                              className={`flex flex-col items-center ${pos}`}
                            >
                              {entry ? (
                                <div className="relative">
                                  <PlayingCard
                                    card={entry.card}
                                    size="xs"
                                    fourColorDeck={fourColorDeck}
                                    highlighted={isWinner}
                                    isTrump={
                                      trumpSuit !== null &&
                                      entry.card.suit === trumpSuit
                                    }
                                    interactive={false}
                                  />
                                  <span
                                    data-play-order={entry.order}
                                    title={`Played #${entry.order}${entry.order === 1 ? ' (Lead)' : ''}`}
                                    aria-label={`Played #${entry.order}`}
                                    className={`absolute -right-1.5 -top-1.5 z-20 flex h-4 w-4 items-center justify-center rounded-full border text-[10px] font-extrabold leading-none tabular-nums shadow-sm ${
                                      entry.order === 1
                                        ? 'border-[var(--hz-border-strong)] bg-[var(--hz-accent)] text-[var(--hz-accent-text)]'
                                        : 'border-[var(--hz-border-strong)] bg-[var(--hz-surface)] text-[var(--hz-text)]'
                                    }`}
                                  >
                                    {entry.order}
                                  </span>
                                </div>
                              ) : (
                                <span className="font-mono text-[10px] text-[var(--hz-text-muted)]">
                                  {seat}
                                </span>
                              )}
                            </div>
                          );
                        })}
                      </div>

                      <p
                        data-testid="inspector-trick-summary"
                        className="mt-2 text-center text-xs font-semibold text-[var(--hz-text)]"
                      >
                        Trick {step} · Won by{' '}
                        <span className="text-[var(--hz-highlight)]">
                          {SEAT_FULL_NAMES[activeTrick.winner]}
                        </span>
                      </p>

                      {onReplayFromTrick && (
                        <button
                          type="button"
                          data-testid="replay-from-trick-btn"
                          onClick={() => {
                            onReplayFromTrick(activeTrick.index);
                            onClose();
                          }}
                          className="mt-2 inline-flex items-center gap-1 rounded-full border border-[var(--hz-border-strong)] bg-[var(--hz-bg)] px-3 py-1 text-[11px] font-semibold text-[var(--hz-text)] transition-colors hover:bg-[var(--hz-accent)] hover:text-[var(--hz-accent-text)] hz-focus-ring"
                        >
                          <RotateCcw className="h-3 w-3" />
                          Replay from Trick {step}
                        </button>
                      )}
                    </>
                  ) : (
                    <div className="flex flex-col items-center text-center">
                      <p className="font-editorial text-lg font-bold text-[var(--hz-text)]">
                        Full Deal
                      </p>
                      <p className="mt-0.5 text-xs text-[var(--hz-text-secondary)]">
                        All 52 cards as originally dealt
                      </p>
                      {maxStep > 0 && (
                        <button
                          type="button"
                          onClick={() => setStep(1)}
                          className="mt-3 inline-flex items-center gap-1.5 rounded-full bg-[var(--hz-accent)] px-3.5 py-1.5 text-xs font-semibold text-[var(--hz-accent-text)] transition-opacity hover:opacity-88 hz-focus-ring"
                        >
                          <Play className="h-3 w-3 fill-current" />
                          Walk Through Tricks
                        </button>
                      )}
                    </div>
                  )}
                </div>

                {/* EAST (middle right) */}
                <div className="sm:col-start-3 sm:row-start-2">
                  <CompassHandBox
                    seat="E"
                    cards={allHands.E}
                    seatInfo={seats.E}
                    isDeclarer={score.contract.declarer === 'E'}
                    isDummy={dummySeat === 'E'}
                    isCurrentWinner={activeTrick?.winner === 'E'}
                    isCurrentLeader={activeTrick?.leader === 'E'}
                    playedBefore={playedBefore}
                    playedNow={playedNow}
                    fourColorDeck={fourColorDeck}
                  />
                </div>

                {/* SOUTH (bottom center) */}
                <div className="sm:col-start-2 sm:row-start-3">
                  <CompassHandBox
                    seat="S"
                    cards={allHands.S}
                    seatInfo={seats.S}
                    isDeclarer={score.contract.declarer === 'S'}
                    isDummy={dummySeat === 'S'}
                    isCurrentWinner={activeTrick?.winner === 'S'}
                    isCurrentLeader={activeTrick?.leader === 'S'}
                    playedBefore={playedBefore}
                    playedNow={playedNow}
                    fourColorDeck={fourColorDeck}
                  />
                </div>
              </div>
            </div>

            {/* Trick Walkthrough Controls Footer */}
            {maxStep > 0 && (
              <div className="shrink-0 space-y-2 border-t border-[var(--hz-border)] bg-[var(--hz-surface)] px-4 py-2.5">
                {/* Stepper Buttons */}
                <div className="flex items-center justify-between gap-2">
                  <div className="flex items-center gap-1">
                    <button
                      type="button"
                      onClick={() => setStep(0)}
                      disabled={step === 0}
                      aria-label="Full deal"
                      title="Full deal (Home)"
                      className="inline-flex h-8 w-8 items-center justify-center rounded-full border border-[var(--hz-border)] text-[var(--hz-text)] transition-colors hover:border-[var(--hz-border-strong)] disabled:cursor-not-allowed disabled:opacity-30 hz-focus-ring"
                    >
                      <ChevronsLeft className="h-4 w-4" />
                    </button>
                    <button
                      type="button"
                      onClick={() => setStep((s) => Math.max(0, s - 1))}
                      disabled={step === 0}
                      aria-label="Previous trick"
                      className="inline-flex items-center gap-1 rounded-full border border-[var(--hz-border-strong)] bg-[var(--hz-surface)] px-3 py-1 text-xs font-semibold text-[var(--hz-text)] transition-colors hover:bg-[var(--hz-surface-subtle)] disabled:cursor-not-allowed disabled:opacity-30 hz-focus-ring"
                    >
                      <ChevronLeft className="h-3.5 w-3.5" />
                      Prev
                    </button>
                  </div>

                  <span
                    data-testid="inspector-step-label"
                    className="text-xs font-semibold tabular-nums text-[var(--hz-text)]"
                  >
                    {step === 0 ? 'Full Deal' : `Trick ${step} / ${maxStep}`}
                  </span>

                  <div className="flex items-center gap-1">
                    <button
                      type="button"
                      onClick={() => setStep((s) => Math.min(maxStep, s + 1))}
                      disabled={step === maxStep}
                      aria-label="Next trick"
                      className="inline-flex items-center gap-1 rounded-full border border-[var(--hz-border-strong)] bg-[var(--hz-accent)] px-3 py-1 text-xs font-semibold text-[var(--hz-accent-text)] transition-opacity hover:opacity-88 disabled:cursor-not-allowed disabled:opacity-30 hz-focus-ring"
                    >
                      Next
                      <ChevronRight className="h-3.5 w-3.5" />
                    </button>
                    <button
                      type="button"
                      onClick={() => setStep(maxStep)}
                      disabled={step === maxStep}
                      aria-label="Last trick"
                      title="Last trick (End)"
                      className="inline-flex h-8 w-8 items-center justify-center rounded-full border border-[var(--hz-border)] text-[var(--hz-text)] transition-colors hover:border-[var(--hz-border-strong)] disabled:cursor-not-allowed disabled:opacity-30 hz-focus-ring"
                    >
                      <ChevronsRight className="h-4 w-4" />
                    </button>
                  </div>
                </div>

                {/* Direct Trick Jump Pills */}
                <div
                  role="tablist"
                  aria-label="Jump to trick"
                  className="flex flex-wrap items-center justify-center gap-1"
                >
                  <button
                    type="button"
                    role="tab"
                    aria-selected={step === 0}
                    onClick={() => setStep(0)}
                    className={`rounded-full border px-2.5 py-0.5 text-[11px] font-semibold transition-colors hz-focus-ring ${
                      step === 0
                        ? 'border-[var(--hz-border-strong)] bg-[var(--hz-accent)] text-[var(--hz-accent-text)]'
                        : 'border-[var(--hz-border)] text-[var(--hz-text-secondary)] hover:border-[var(--hz-border-strong)]'
                    }`}
                  >
                    Deal
                  </button>
                  {completedTricks.map((trick, idx) => {
                    const trickNum = idx + 1;
                    const isActive = step === trickNum;
                    const nsWon = getPartnership(trick.winner) === 'NS';
                    return (
                      <button
                        key={trick.index}
                        type="button"
                        role="tab"
                        aria-selected={isActive}
                        data-testid={`inspector-trick-pill-${trickNum}`}
                        title={`Trick ${trickNum}: Won by ${SEAT_FULL_NAMES[trick.winner]}`}
                        onClick={() => setStep(trickNum)}
                        className={`min-w-7 rounded-full border px-2 py-0.5 text-[11px] font-bold tabular-nums transition-colors hz-focus-ring ${
                          isActive
                            ? 'border-[var(--hz-border-strong)] bg-[var(--hz-accent)] text-[var(--hz-accent-text)]'
                            : nsWon
                              ? 'border-[var(--hz-highlight)]/40 bg-[var(--hz-accent-soft)] text-[var(--hz-highlight)] hover:border-[var(--hz-highlight)]'
                              : 'border-[var(--hz-border)] text-[var(--hz-text-secondary)] hover:border-[var(--hz-border-strong)]'
                        }`}
                      >
                        {trickNum}
                      </button>
                    );
                  })}
                </div>
              </div>
            )}
          </motion.div>
        </motion.div>
      )}
    </AnimatePresence>
  );
}
