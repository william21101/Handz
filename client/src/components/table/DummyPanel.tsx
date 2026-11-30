import { useEffect, useMemo, useRef, useState, type KeyboardEvent } from 'react';
import { motion } from 'framer-motion';
import {
  RANK_LABELS,
  type Card,
  type FactSheetEntry,
  type Seat,
  type SeatInfo,
  type Suit,
} from '@handz/shared';
import { PlayingCard } from '../cards/PlayingCard';
import { SuitIcon } from '../cards/SuitIcon';
import { FactSheetPill } from './FactSheetPill';
import { SeatBadge } from './SeatBadge';
import {
  SEAT_FULL_NAMES,
  cardKey,
  formatCardAriaLabel,
  groupCardsBySuit,
  isCardInList,
} from './tableUtils';

export interface DummyPanelProps {
  seat: Seat;
  seatInfo: SeatInfo;
  cardCount: number;
  dummyHand: Card[] | null;
  dummyRevealed: boolean;
  isDummySeat: boolean;
  isDeclarerSeat: boolean;
  isDealer: boolean;
  isActiveTurn: boolean;
  /** True when the viewer (declarer) is actively choosing a card from Dummy right now */
  canPlayFromDummy: boolean;
  legalCards: Card[];
  trumpSuit: Suit | null;
  fourColorDeck: boolean;
  factSheet?: FactSheetEntry | null;
  factSheetsFlipped?: boolean;
  highlightedCards?: Card[];
  tapToConfirm?: boolean;
  onPlayCard: (card: Card) => void;
  onIllegalCardClick?: (card: Card) => void;
}

/**
 * Clean top / partner / dummy zone floating directly on the table canvas.
 */
export function DummyPanel({
  seat,
  seatInfo,
  cardCount,
  dummyHand,
  dummyRevealed,
  isDummySeat,
  isDeclarerSeat,
  isDealer,
  isActiveTurn,
  canPlayFromDummy,
  legalCards,
  trumpSuit,
  fourColorDeck,
  factSheet = null,
  factSheetsFlipped = false,
  highlightedCards = [],
  tapToConfirm = false,
  onPlayCard,
  onIllegalCardClick,
}: DummyPanelProps) {
  const [focusedIndex, setFocusedIndex] = useState(0);
  const [pendingCardKey, setPendingCardKey] = useState<string | null>(null);
  const containerRef = useRef<HTMLElement>(null);
  const buttonRefs = useRef<Array<HTMLButtonElement | null>>([]);

  const showOpenCards = dummyRevealed && dummyHand !== null && isDummySeat;

  const groups = useMemo(
    () =>
      showOpenCards && dummyHand
        ? groupCardsBySuit(dummyHand, trumpSuit, fourColorDeck)
        : [],
    [showOpenCards, dummyHand, trumpSuit, fourColorDeck],
  );

  const flatCards = useMemo(
    () => groups.flatMap((g) => g.cards),
    [groups],
  );

  const activePendingKey = useMemo(() => {
    if (!tapToConfirm || !canPlayFromDummy || !pendingCardKey) return null;
    const stillLegal = legalCards.some((c) => cardKey(c) === pendingCardKey);
    return stillLegal ? pendingCardKey : null;
  }, [tapToConfirm, canPlayFromDummy, pendingCardKey, legalCards]);

  const pendingCard = useMemo(
    () =>
      activePendingKey
        ? (flatCards.find((c) => cardKey(c) === activePendingKey) ?? null)
        : null,
    [activePendingKey, flatCards],
  );

  useEffect(() => {
    if (!tapToConfirm || !canPlayFromDummy) {
      setPendingCardKey(null);
    }
  }, [tapToConfirm, canPlayFromDummy]);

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
      ? '-ml-[26px] sm:-ml-[24px] md:-ml-[18px]'
      : totalCount >= 8
        ? '-ml-[20px] sm:-ml-[18px] md:-ml-[12px]'
        : totalCount >= 5
          ? '-ml-[10px] sm:-ml-[8px] md:-ml-[4px]'
          : 'ml-1 sm:ml-1.5';

  const suitGapClass =
    totalCount >= 11
      ? '-ml-[20px] sm:-ml-[10px] md:ml-[6px]'
      : totalCount >= 8
        ? '-ml-[12px] sm:-ml-[2px] md:ml-[10px]'
        : totalCount >= 5
          ? '-ml-[2px] sm:ml-[8px] md:ml-[14px]'
          : 'ml-2.5 sm:ml-4';

  const handleKeyDown = (
    event: KeyboardEvent<HTMLButtonElement>,
    idx: number,
  ) => {
    if (totalCount === 0) return;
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
    }
  };

  let runningIndex = 0;

  return (
    <section
      ref={containerRef}
      aria-label={
        showOpenCards
          ? `Dummy hand (${SEAT_FULL_NAMES[seat]})`
          : `${SEAT_FULL_NAMES[seat]} seat`
      }
      data-testid="dummy-panel"
      data-dummy-active={canPlayFromDummy ? 'true' : 'false'}
      className="mx-auto flex w-full max-w-3xl shrink-0 flex-col items-center gap-1 px-1 py-0.5"
    >
      <div className="flex flex-wrap items-center justify-center gap-2">
        <SeatBadge
          seat={seat}
          info={seatInfo}
          cardCount={cardCount}
          isActiveTurn={isActiveTurn}
          isDeclarer={isDeclarerSeat}
          isDummy={isDummySeat}
          isDealer={isDealer}
        />
        {factSheet && (
          <FactSheetPill
            entry={factSheet}
            flipped={factSheetsFlipped}
            fourColorDeck={fourColorDeck}
          />
        )}
        {pendingCard && (
          <div
            data-testid="dummy-tap-to-confirm-cue"
            aria-live="polite"
            aria-label={`Tap again to play ${formatCardAriaLabel(pendingCard)} from Dummy`}
            className="inline-flex items-center gap-1 rounded-full border border-[var(--hz-highlight)] bg-[var(--hz-accent-soft)] px-2.5 py-0.5 text-[11px] font-semibold text-[var(--hz-highlight)]"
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
      </div>

      {showOpenCards && (
        <div
          role="group"
          aria-label={`Dummy cards (${totalCount} remaining)`}
          className="flex max-w-full items-end justify-center pt-1.5"
        >
          {totalCount === 0 ? (
            <span className="py-2 text-xs text-[var(--hz-text-muted)]">
              Dummy empty
            </span>
          ) : (
            groups.map((group, groupIdx) => {
              const isTrumpGroup = trumpSuit !== null && group.suit === trumpSuit;
              return (
                <div
                  key={group.suit}
                  className={`flex items-end ${groupIdx > 0 ? suitGapClass : ''}`}
                >
                  {group.cards.map((card, idxInGroup) => {
                    const flatIdx = runningIndex++;
                    const key = cardKey(card);
                    const isLegal =
                      canPlayFromDummy && isCardInList(card, legalCards);
                    const isDimmed = canPlayFromDummy && !isLegal;
                    const isHighlighted = isCardInList(card, highlightedCards);
                    const isSelected = activePendingKey === key;

                    return (
                      <motion.div
                        key={key}
                        layout="position"
                        animate={{ y: isSelected ? -14 : isLegal ? -6 : 0 }}
                        transition={{
                          type: 'spring',
                          stiffness: 420,
                          damping: 30,
                        }}
                        style={{ zIndex: isSelected ? 45 : flatIdx + 1 }}
                        className={`relative hover:z-40 focus-within:z-40 ${
                          idxInGroup > 0 ? overlapClass : ''
                        }`}
                      >
                        <PlayingCard
                          ref={(el) => {
                            buttonRefs.current[flatIdx] = el;
                          }}
                          card={card}
                          size="sm"
                          fourColorDeck={fourColorDeck}
                          playable={isLegal}
                          dimmed={isDimmed}
                          selected={isSelected}
                          highlighted={isHighlighted}
                          isTrump={isTrumpGroup}
                          interactive={canPlayFromDummy}
                          tabIndex={
                            canPlayFromDummy &&
                            flatIdx === Math.min(focusedIndex, totalCount - 1)
                              ? 0
                              : -1
                          }
                          onClick={
                            canPlayFromDummy
                              ? () => {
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
                                }
                              : undefined
                          }
                          onKeyDown={(e) => handleKeyDown(e, flatIdx)}
                        />
                      </motion.div>
                    );
                  })}
                </div>
              );
            })
          )}
        </div>
      )}
    </section>
  );
}
