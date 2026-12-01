import { useEffect, useMemo, useRef, useState, type KeyboardEvent } from 'react';
import { motion } from 'framer-motion';
import { RANK_LABELS, type Card, type Suit } from '@handz/shared';
import { PlayingCard } from '../cards/PlayingCard';
import { SuitIcon } from '../cards/SuitIcon';
import {
  cardKey,
  formatCardAriaLabel,
  groupCardsBySuit,
  isCardInList,
} from './tableUtils';

export interface HandFanProps {
  cards: Card[];
  legalCards: Card[];
  /** True when the viewer can actively play a card from THIS hand right now */
  isActiveTurn: boolean;
  fourColorDeck: boolean;
  trumpSuit?: Suit | null;
  highlightedCards?: Card[];
  tapToConfirm?: boolean;
  onPlayCard: (card: Card) => void;
  onIllegalCardClick?: (card: Card) => void;
  label?: string;
}

/**
 * Clean floating bottom hand fan grouped by suit (trump leftmost in alternating colors).
 * Legal cards elevate subtly; illegal cards soften — no distracting wrapper box.
 */
export function HandFan({
  cards,
  legalCards,
  isActiveTurn,
  fourColorDeck,
  trumpSuit = null,
  highlightedCards = [],
  tapToConfirm = false,
  onPlayCard,
  onIllegalCardClick,
  label = 'Your hand',
}: HandFanProps) {
  const [focusedIndex, setFocusedIndex] = useState(0);
  const [pendingCardKey, setPendingCardKey] = useState<string | null>(null);
  const containerRef = useRef<HTMLElement>(null);
  const buttonRefs = useRef<Array<HTMLButtonElement | null>>([]);

  const groups = useMemo(
    () => groupCardsBySuit(cards, trumpSuit, fourColorDeck),
    [cards, trumpSuit, fourColorDeck],
  );

  const flatCards = useMemo(
    () => groups.flatMap((g) => g.cards),
    [groups],
  );

  const activePendingKey = useMemo(() => {
    if (!tapToConfirm || !isActiveTurn || !pendingCardKey) return null;
    const stillLegal = legalCards.some((c) => cardKey(c) === pendingCardKey);
    return stillLegal ? pendingCardKey : null;
  }, [tapToConfirm, isActiveTurn, pendingCardKey, legalCards]);

  const pendingCard = useMemo(
    () =>
      activePendingKey
        ? (flatCards.find((c) => cardKey(c) === activePendingKey) ?? null)
        : null,
    [activePendingKey, flatCards],
  );

  useEffect(() => {
    if (!tapToConfirm || !isActiveTurn) {
      setPendingCardKey(null);
    }
  }, [tapToConfirm, isActiveTurn]);

  useEffect(() => {
    if (!activePendingKey) return;
    const handlePointerDown = (e: PointerEvent) => {
      if (containerRef.current && !containerRef.current.contains(e.target as Node)) {
        setPendingCardKey(null);
      }
    };
    const handleKeyDown = (e: globalThis.KeyboardEvent) => {
      if (e.key === 'Escape') {
        setPendingCardKey(null);
      }
    };
    document.addEventListener('pointerdown', handlePointerDown);
    document.addEventListener('keydown', handleKeyDown);
    return () => {
      document.removeEventListener('pointerdown', handlePointerDown);
      document.removeEventListener('keydown', handleKeyDown);
    };
  }, [activePendingKey]);

  const totalCount = flatCards.length;

  const overlapClass =
    totalCount >= 11
      ? '-ml-[29px] sm:-ml-[38px] md:-ml-[34px] lg:-ml-[28px]'
      : totalCount >= 9
        ? '-ml-[24px] sm:-ml-[28px] md:-ml-[24px] lg:-ml-[18px]'
        : totalCount >= 7
          ? '-ml-[16px] sm:-ml-[18px] md:-ml-[14px]'
          : totalCount >= 5
            ? '-ml-[4px] sm:-ml-[8px] md:-ml-[4px]'
            : 'ml-1.5 sm:ml-2';

  const suitGapClass =
    totalCount >= 11
      ? '-ml-[27px] sm:-ml-[26px] md:-ml-[20px] lg:-ml-[10px]'
      : totalCount >= 9
        ? '-ml-[18px] sm:-ml-[14px] md:-ml-[8px] lg:ml-[4px]'
        : totalCount >= 7
          ? '-ml-[8px] sm:-ml-[4px] md:ml-[6px]'
          : totalCount >= 5
            ? 'ml-[4px] sm:ml-[10px] md:ml-[16px]'
            : 'ml-3 sm:ml-5';

  const handleCardKeyDown = (
    event: KeyboardEvent<HTMLButtonElement>,
    idx: number,
  ) => {
    if (event.key === 'ArrowRight' || event.key === 'ArrowDown') {
      event.preventDefault();
      const next = (idx + 1) % totalCount;
      setFocusedIndex(next);
      buttonRefs.current[next]?.focus();
    } else if (event.key === 'ArrowLeft' || event.key === 'ArrowUp') {
      event.preventDefault();
      const prev = (idx - 1 + totalCount) % totalCount;
      setFocusedIndex(prev);
      buttonRefs.current[prev]?.focus();
    } else if (event.key === 'Home') {
      event.preventDefault();
      setFocusedIndex(0);
      buttonRefs.current[0]?.focus();
    } else if (event.key === 'End') {
      event.preventDefault();
      const last = totalCount - 1;
      setFocusedIndex(last);
      buttonRefs.current[last]?.focus();
    }
  };

  if (totalCount === 0) {
    return (
      <div
        aria-label={label}
        className="flex h-[96px] sm:h-[116px] items-center justify-center text-xs text-[var(--hz-text-muted)]"
      >
        No cards remaining
      </div>
    );
  }

  let runningIndex = 0;

  return (
    <section
      ref={containerRef}
      aria-label={label}
      data-testid="hand-fan"
      data-active-hand={isActiveTurn ? 'true' : 'false'}
      className="relative mx-auto flex w-full max-w-4xl shrink-0 flex-col items-center px-0.5 pb-0.5 pt-1 sm:px-4 sm:pb-1"
    >
      {pendingCard && (
        <div
          data-testid="tap-to-confirm-cue"
          aria-live="polite"
          aria-label={`Tap again to play ${formatCardAriaLabel(pendingCard)}`}
          className="relative z-50 mb-5 inline-flex items-center gap-1 rounded-full border border-[var(--hz-highlight)] bg-[var(--hz-accent-soft)] px-2.5 py-0.5 text-[11px] font-semibold text-[var(--hz-highlight)] shadow-sm"
        >
          <span>Tap again to play</span>
          <span className="inline-flex items-center gap-0.5 font-bold tabular-nums">
            {RANK_LABELS[pendingCard.rank]}
            <SuitIcon
              suit={pendingCard.suit}
              fourColorDeck={fourColorDeck}
              surface="ui"
              size={12}
            />
          </span>
        </div>
      )}

      <div
        role="group"
        aria-label={`${label} (${totalCount} cards)`}
        className="flex max-w-full items-end justify-center pt-1.5"
      >
        {groups.map((group, groupIdx) => (
          <div
            key={group.suit}
            className={`flex items-end ${groupIdx > 0 ? suitGapClass : ''}`}
          >
            {group.cards.map((card, idxInGroup) => {
              const flatIdx = runningIndex++;
              const key = cardKey(card);
              const isLegal = isActiveTurn && isCardInList(card, legalCards);
              const isDimmed = isActiveTurn && !isLegal;
              const isHighlighted = isCardInList(card, highlightedCards);
              const isTrump = trumpSuit !== null && card.suit === trumpSuit;
              const isSelected = activePendingKey === key;

              return (
                <motion.div
                  key={key}
                  layout="position"
                  animate={{
                    y: isSelected ? -20 : isLegal ? -8 : 0,
                  }}
                  transition={{ type: 'spring', stiffness: 420, damping: 30 }}
                  style={{ zIndex: isSelected ? 45 : flatIdx + 1 }}
                  className={`relative transition-[z-index] hover:z-40 focus-within:z-40 ${
                    idxInGroup > 0 ? overlapClass : ''
                  }`}
                >
                  <PlayingCard
                    ref={(el) => {
                      buttonRefs.current[flatIdx] = el;
                    }}
                    card={card}
                    size="md"
                    fourColorDeck={fourColorDeck}
                    playable={isLegal}
                    dimmed={isDimmed}
                    selected={isSelected}
                    highlighted={isHighlighted}
                    isTrump={isTrump}
                    interactive
                    tabIndex={
                      flatIdx === Math.min(focusedIndex, totalCount - 1) ? 0 : -1
                    }
                    onClick={() => {
                      setFocusedIndex(flatIdx);
                      if (isLegal) {
                        if (tapToConfirm) {
                          if (activePendingKey === key) {
                            setPendingCardKey(null);
                            onPlayCard(card);
                          } else {
                            setPendingCardKey(key);
                          }
                        } else {
                          onPlayCard(card);
                        }
                      } else {
                        setPendingCardKey(null);
                        onIllegalCardClick?.(card);
                      }
                    }}
                    onKeyDown={(e) => handleCardKeyDown(e, flatIdx)}
                  />
                </motion.div>
              );
            })}
          </div>
        ))}
      </div>
    </section>
  );
}
