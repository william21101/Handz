import { AnimatePresence, motion, useReducedMotion } from 'framer-motion';
import {
  RANK_LABELS,
  partnershipOf,
  type Card,
  type CompletedTrick,
  type Seat,
} from '@handz/shared';
import { SuitIcon, getSuitColorToken } from '../cards/SuitIcon';
import { formatCardAriaLabel, type AnimationSpeed } from './tableUtils';

export interface PlayedCardsRowProps {
  /** Tricks whose cards have been turned face down (excludes a trick still shown in the arena). */
  tricks: CompletedTrick[];
  viewerSeat: Seat;
  fourColorDeck: boolean;
  animationSpeed: AnimationSpeed;
  /** Opens the peek view for the most recently turned trick. */
  onPeekLastTrick?: () => void;
}

/** Horizontal distance between consecutive quitted cards (cards overlap like on a real table). */
const SLOT_PX = 20;
const CARD_W = 24;
const CARD_H = 34;
const MAX_TRICKS = 13;
/** Room for a horizontal (rotated) card to overhang its slot on either side. */
const OVERHANG_PX = (CARD_H - SLOT_PX) / 2;

interface QuittedCard {
  trick: CompletedTrick;
  card: Card | null;
  won: boolean;
}

/**
 * Duplicate-bridge style record of the viewer's played cards: each card is turned
 * face down in a row after its trick, VERTICAL when the viewer's side won the trick
 * and HORIZONTAL when it was lost. Only the latest card can be peeked at.
 */
export function PlayedCardsRow({
  tricks,
  viewerSeat,
  fourColorDeck,
  animationSpeed,
  onPeekLastTrick,
}: PlayedCardsRowProps) {
  const reduceMotion = useReducedMotion() ?? false;
  const viewerSide = partnershipOf(viewerSeat);

  const quitted: QuittedCard[] = tricks.slice(0, MAX_TRICKS).map((trick) => ({
    trick,
    card: trick.plays.find((p) => p.seat === viewerSeat)?.card ?? null,
    won: partnershipOf(trick.winner) === viewerSide,
  }));

  const wonCount = quitted.filter((q) => q.won).length;
  const lostCount = quitted.length - wonCount;

  const flipSec = reduceMotion ? 0 : animationSpeed === 'fast' ? 0.16 : 0.32;
  const turnSec = reduceMotion ? 0 : animationSpeed === 'fast' ? 0.14 : 0.26;

  return (
    <div
      data-testid="played-cards-row"
      role="group"
      aria-label={`Your played cards: ${wonCount} won (vertical), ${lostCount} lost (horizontal)`}
      className="relative shrink-0"
      style={{
        width: MAX_TRICKS * SLOT_PX + OVERHANG_PX * 2 + (CARD_W - SLOT_PX),
        height: CARD_H,
      }}
    >
      <AnimatePresence initial={false}>
        {quitted.map(({ trick, card, won }, i) => {
          const isLatest = i === quitted.length - 1;
          const canPeek = isLatest && Boolean(onPeekLastTrick);
          const outcome = won ? 'won' : 'lost';
          const label = `Trick ${trick.index + 1}: ${outcome}${
            card ? ` (you played ${formatCardAriaLabel(card)})` : ''
          }`;

          const back = (
            <span
              aria-hidden="true"
              className="absolute inset-0 flex items-center justify-center rounded-[4px] border border-[var(--hz-card-face-edge)] bg-[var(--hz-card-face)] p-[2px] shadow-[var(--hz-card-shadow)]"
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

          const cardBody = (
            <motion.span
              className="relative block h-full w-full"
              style={{ transformStyle: 'preserve-3d', transformPerspective: 300 }}
              // New cards arrive face up, then flip face down
              initial={{ rotateY: 180 }}
              animate={{ rotateY: 0 }}
              transition={{ duration: flipSec, ease: 'easeInOut' }}
            >
              {back}
              {face}
            </motion.span>
          );

          return (
            <motion.div
              key={trick.index}
              data-testid={`played-card-${trick.index}`}
              data-outcome={outcome}
              data-orientation={won ? 'vertical' : 'horizontal'}
              className="absolute top-0"
              style={{
                left: OVERHANG_PX + i * SLOT_PX,
                width: CARD_W,
                height: CARD_H,
                zIndex: i + 1,
              }}
              initial={{ opacity: 0, y: -18, rotate: 0 }}
              animate={{ opacity: 1, y: 0, rotate: won ? 0 : 90 }}
              exit={{ opacity: 0, transition: { duration: reduceMotion ? 0 : 0.15 } }}
              transition={{
                opacity: { duration: flipSec * 0.6 },
                y: { duration: flipSec, ease: 'easeOut' },
                // Turn sideways only after the flip, like quitting a lost trick
                rotate: { delay: flipSec, duration: turnSec, ease: 'easeInOut' },
              }}
            >
              {canPeek ? (
                <button
                  type="button"
                  onClick={onPeekLastTrick}
                  aria-label={`${label}. Peek at last trick`}
                  title="Peek at last trick (L)"
                  data-testid="peek-last-trick-btn"
                  className="block h-full w-full cursor-pointer rounded-[4px] transition-transform hover:-translate-y-0.5 hz-focus-ring"
                >
                  {cardBody}
                </button>
              ) : (
                <span role="img" aria-label={label} className="block h-full w-full">
                  {cardBody}
                </span>
              )}
            </motion.div>
          );
        })}
      </AnimatePresence>
    </div>
  );
}
