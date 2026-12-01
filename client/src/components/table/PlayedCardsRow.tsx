import { useLayoutEffect, useRef, useState } from 'react';
import { AnimatePresence, motion, useReducedMotion } from 'framer-motion';
import {
  RANK_LABELS,
  partnershipOf,
  type Card,
  type CompletedTrick,
  type Seat,
  type SeatInfo,
} from '@handz/shared';
import { SuitIcon, getSuitColorToken } from '../cards/SuitIcon';
import { LastTrickMiniPopup } from './LastTrickMiniPopup';
import { formatCardAriaLabel, type AnimationSpeed } from './tableUtils';

export interface PlayedCardsRowProps {
  /** Tricks whose cards have been turned face down (excludes a trick still shown in the arena). */
  tricks: CompletedTrick[];
  viewerSeat: Seat;
  seats?: Record<Seat, SeatInfo>;
  fourColorDeck: boolean;
  animationSpeed: AnimationSpeed;
  /** True while the last trick popup is open above the latest quitted card. */
  isPeekingLastTrick?: boolean;
  /** Toggles the last trick popup above the most recently turned card. */
  onPeekLastTrick?: () => void;
  /** Closes the last trick popup. */
  onDismissPeek?: () => void;
}

/** Horizontal distance between consecutive quitted cards (tightly overlapped like duplicate bridge). */
const SLOT_PX = 14;
const CARD_W = 24;
const CARD_H = 34;
const MAX_TRICKS = 13;
/** Horizontal overhang when a card rotates 90° around the center of its CARD_W box. */
const OVERHANG_PX = (CARD_H - CARD_W) / 2;
const VIEWPORT_MARGIN_PX = 12;

interface QuittedCard {
  trick: CompletedTrick;
  card: Card | null;
  won: boolean;
}

/**
 * Duplicate-bridge style record of the viewer's played cards: each card is turned
 * face down in a row after its trick, VERTICAL when the viewer's side won the trick
 * and HORIZONTAL when it was lost. Clicking the latest card opens a tiny mini-play
 * compass popup directly above it.
 */
export function PlayedCardsRow({
  tricks,
  viewerSeat,
  seats,
  fourColorDeck,
  animationSpeed,
  isPeekingLastTrick = false,
  onPeekLastTrick,
  onDismissPeek,
}: PlayedCardsRowProps) {
  const reduceMotion = useReducedMotion() ?? false;
  const viewerSide = partnershipOf(viewerSeat);
  const rowRef = useRef<HTMLDivElement>(null);
  const popupRef = useRef<HTMLDivElement>(null);
  const [popupShiftX, setPopupShiftX] = useState(0);

  const quitted: QuittedCard[] = tricks.slice(0, MAX_TRICKS).map((trick) => ({
    trick,
    card: trick.plays.find((p) => p.seat === viewerSeat)?.card ?? null,
    won: partnershipOf(trick.winner) === viewerSide,
  }));

  const latestIdx = quitted.length - 1;
  const latestTrick = latestIdx >= 0 ? quitted[latestIdx]!.trick : null;
  const latestCenterX =
    latestIdx >= 0 ? OVERHANG_PX + latestIdx * SLOT_PX + CARD_W / 2 : 0;
  const showPopup = isPeekingLastTrick && latestTrick !== null;
  const rowWidth =
    quitted.length === 0
      ? 0
      : OVERHANG_PX * 2 + (quitted.length - 1) * SLOT_PX + CARD_W;

  // Keep the popup anchored directly over the clicked card while clamping inside viewport edges
  useLayoutEffect(() => {
    if (!showPopup || !rowRef.current || !popupRef.current) {
      setPopupShiftX(0);
      return;
    }
    const updateShift = () => {
      if (!rowRef.current || !popupRef.current) return;
      const rowRect = rowRef.current.getBoundingClientRect();
      const anchorViewportX = rowRect.left + latestCenterX;
      const halfW = popupRef.current.offsetWidth / 2;
      let shift = 0;
      if (anchorViewportX - halfW < VIEWPORT_MARGIN_PX) {
        shift = VIEWPORT_MARGIN_PX - (anchorViewportX - halfW);
      } else if (anchorViewportX + halfW > window.innerWidth - VIEWPORT_MARGIN_PX) {
        shift = window.innerWidth - VIEWPORT_MARGIN_PX - (anchorViewportX + halfW);
      }
      setPopupShiftX(shift);
    };
    updateShift();
    window.addEventListener('resize', updateShift);
    return () => window.removeEventListener('resize', updateShift);
  }, [showPopup, latestCenterX]);

  const wonCount = quitted.filter((q) => q.won).length;
  const lostCount = quitted.length - wonCount;

  const flipSec = reduceMotion
    ? 0
    : animationSpeed === 'turbo'
      ? 0.08
      : animationSpeed === 'fast'
        ? 0.16
        : 0.32;
  const turnSec = reduceMotion
    ? 0
    : animationSpeed === 'turbo'
      ? 0.07
      : animationSpeed === 'fast'
        ? 0.14
        : 0.26;

  return (
    <div
      ref={rowRef}
      data-testid="played-cards-row"
      role="group"
      aria-label={`Your played cards: ${wonCount} won (vertical), ${lostCount} lost (horizontal)`}
      className="relative shrink-0"
      style={{
        width: rowWidth,
        height: CARD_H,
      }}
    >
      {/* Miniature compass popup anchored directly above the latest (clicked) card */}
      <AnimatePresence>
        {showPopup && latestTrick && (
          <div
            ref={popupRef}
            style={{ left: latestCenterX + popupShiftX }}
            className="pointer-events-none absolute bottom-full z-40 mb-2.5 -translate-x-1/2"
          >
            <LastTrickMiniPopup
              trick={latestTrick}
              viewerSeat={viewerSeat}
              seats={seats}
              fourColorDeck={fourColorDeck}
              onDismiss={onDismissPeek}
              showCaret
              caretShiftX={popupShiftX}
            />
          </div>
        )}
      </AnimatePresence>

      <AnimatePresence initial={false}>
        {quitted.map(({ trick, card, won }, i) => {
          const isLatest = i === latestIdx;
          const canPeek = isLatest && Boolean(onPeekLastTrick);
          const outcome = won ? 'won' : 'lost';
          const label = `Trick ${trick.index + 1}: ${outcome}${
            card ? ` (you played ${formatCardAriaLabel(card)})` : ''
          }`;

          const isActivePeek = canPeek && isPeekingLastTrick;

          const back = (
            <span
              aria-hidden="true"
              className={`absolute inset-0 flex items-center justify-center rounded-[4px] border bg-[var(--hz-card-face)] p-[2px] shadow-[var(--hz-card-shadow)] transition-colors ${
                isActivePeek
                  ? 'border-[var(--hz-highlight)] ring-2 ring-[var(--hz-highlight)]/60'
                  : 'border-[var(--hz-card-face-edge)]'
              }`}
              style={{ backfaceVisibility: 'hidden', WebkitBackfaceVisibility: 'hidden' }}
            >
              <span className="flex h-full w-full items-center justify-center rounded-[2px] bg-[var(--hz-card-back-base)]">
                <span className="h-[calc(100%-5px)] w-[calc(100%-5px)] rounded-[1px] border border-[var(--hz-card-back-trim)]/40" />
              </span>
            </span>
          );

          const face = card ? (
            <span
              aria-hidden="true"
              className="absolute inset-0 flex flex-col items-center justify-center rounded-[4px] border border-[var(--hz-card-face-edge)] bg-[var(--hz-card-face)] leading-none"
              style={{
                backfaceVisibility: 'hidden',
                WebkitBackfaceVisibility: 'hidden',
                transform: 'rotateY(180deg)',
                color: getSuitColorToken(card.suit, fourColorDeck, 'card'),
              }}
            >
              <span className="text-[10px] font-bold tabular-nums">
                {RANK_LABELS[card.rank]}
              </span>
              <SuitIcon suit={card.suit} fourColorDeck={fourColorDeck} surface="card" size={9} />
            </span>
          ) : null;

          // Keep cardBody in a stable tree slot (never swapped between <button> and <span>)
          // so previously quitted cards never remount and replay their flip animation.
          const cardBody = (
            <motion.span
              role={!canPeek ? 'img' : undefined}
              aria-label={!canPeek ? label : undefined}
              className="relative block h-full w-full"
              style={{ transformStyle: 'preserve-3d', transformPerspective: 300 }}
              // New cards arrive face up, then flip face down once
              initial={{ rotateY: 180 }}
              animate={{ rotateY: 0 }}
              transition={{ duration: flipSec, ease: 'easeInOut' }}
            >
              {back}
              {isLatest ? face : null}
            </motion.span>
          );

          return (
            <motion.div
              key={trick.index}
              data-testid={`played-card-${trick.index}`}
              data-outcome={outcome}
              data-orientation={won ? 'vertical' : 'horizontal'}
              className="group absolute top-0"
              style={{
                left: OVERHANG_PX + i * SLOT_PX,
                width: CARD_W,
                height: CARD_H,
                zIndex: i + 1,
              }}
              initial={{ opacity: 0, y: -18, rotate: 0 }}
              animate={{ opacity: 1, y: isActivePeek ? -4 : 0, rotate: won ? 0 : 90 }}
              whileHover={canPeek ? { y: -3 } : undefined}
              exit={{ opacity: 0, transition: { duration: reduceMotion ? 0 : 0.15 } }}
              transition={{
                opacity: { duration: flipSec * 0.6 },
                y: { duration: flipSec, ease: 'easeOut' },
                // Turn sideways only after the flip, like quitting a lost trick
                rotate: { delay: flipSec, duration: turnSec, ease: 'easeInOut' },
              }}
            >
              {cardBody}
              {canPeek && (
                <button
                  type="button"
                  onClick={onPeekLastTrick}
                  aria-pressed={isPeekingLastTrick}
                  aria-label={
                    isPeekingLastTrick
                      ? `${label}. Showing last trick — click to hide`
                      : `${label}. Peek at last trick`
                  }
                  title={
                    isPeekingLastTrick
                      ? 'Showing last trick — click to hide (L)'
                      : 'Peek at last trick (L)'
                  }
                  data-testid="peek-last-trick-btn"
                  className="absolute inset-0 cursor-pointer rounded-[4px] hz-focus-ring"
                />
              )}
            </motion.div>
          );
        })}
      </AnimatePresence>
    </div>
  );
}
