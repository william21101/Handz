import { forwardRef, type KeyboardEvent } from 'react';
import { motion } from 'framer-motion';
import { RANK_LABELS, type Card } from '@handz/shared';
import { SuitIcon, getSuitColorClass, getSuitColorToken } from './SuitIcon';
import { formatCardAriaLabel } from '../table/tableUtils';

export type PlayingCardSize = 'xs' | 'sm' | 'md' | 'lg' | 'arena' | 'dummy';

export interface PlayingCardProps {
  card?: Card;
  faceDown?: boolean;
  fourColorDeck?: boolean;
  size?: PlayingCardSize;
  /** Indicates this card is a legal, actionable play right now */
  playable?: boolean;
  /** Softly dims unplayable cards during the player's turn */
  dimmed?: boolean;
  /** Visual selection/elevation state */
  selected?: boolean;
  /** Highlight ring (e.g., current winning trick card or tutorial spotlight) */
  highlighted?: boolean;
  /** Subtle mark for trump suit cards */
  isTrump?: boolean;
  disabled?: boolean;
  interactive?: boolean;
  tabIndex?: number;
  className?: string;
  onClick?: () => void;
  onKeyDown?: (event: KeyboardEvent<HTMLButtonElement>) => void;
  ariaLabel?: string;
}

const SIZE_CLASSES: Record<
  PlayingCardSize,
  {
    frame: string;
    radius: string;
    rankText: string;
    indexSuit: number;
    indexSuitClass?: string;
    centerSuit: number;
    centerSuitClass?: string;
    padding: string;
  }
> = {
  xs: {
    frame: 'hz-card-xs',
    radius: 'rounded-[6px]',
    rankText: 'text-[13px]',
    indexSuit: 10,
    centerSuit: 18,
    padding: 'p-1',
  },
  sm: {
    frame: 'hz-card-sm',
    radius: 'rounded-[7px]',
    rankText: 'text-[14px] sm:text-[16px]',
    indexSuit: 11,
    centerSuit: 20,
    padding: 'p-1 sm:p-1.5',
  },
  md: {
    frame: 'hz-card-md',
    radius: 'rounded-[9px]',
    rankText: 'text-[17px] sm:text-[21px] md:text-[23px]',
    indexSuit: 14,
    centerSuit: 28,
    padding: 'p-1.5 sm:p-2',
  },
  lg: {
    frame: 'hz-card-lg',
    radius: 'rounded-[9px]',
    rankText: 'text-[19px] sm:text-[23px]',
    indexSuit: 15,
    centerSuit: 32,
    padding: 'p-1.5 sm:p-2',
  },
  arena: {
    frame: 'hz-card-arena',
    radius: 'rounded-[8px]',
    rankText: 'text-[clamp(13px,8.2cqh,22px)]',
    indexSuit: 14,
    indexSuitClass: 'h-[clamp(10px,5.2cqh,15px)] w-[clamp(10px,5.2cqh,15px)]',
    centerSuit: 26,
    centerSuitClass: 'h-[clamp(16px,11cqh,30px)] w-[clamp(16px,11cqh,30px)]',
    padding: 'p-[clamp(4px,2.2cqh,8px)]',
  },
  dummy: {
    frame: 'hz-card-dummy',
    radius: 'rounded-[7px]',
    rankText: 'text-[13px] sm:text-[14px]',
    indexSuit: 11,
    centerSuit: 16,
    padding: 'px-1.5 pt-[3px] pb-1',
  },
};

/**
 * Editorial playing card with crisp ink edge, generous top-left index,
 * clean single suit mark, and opaque muted-paper dimming when unplayable.
 */
export const PlayingCard = forwardRef<HTMLButtonElement, PlayingCardProps>(
  function PlayingCard(
    {
      card,
      faceDown = false,
      fourColorDeck = false,
      size = 'md',
      playable = false,
      dimmed = false,
      selected = false,
      highlighted = false,
      isTrump = false,
      disabled = false,
      interactive,
      tabIndex,
      className = '',
      onClick,
      onKeyDown,
      ariaLabel,
    },
    ref,
  ) {
    const spec = SIZE_CLASSES[size];
    const isButton = interactive ?? Boolean(onClick);
    const showBack = faceDown || !card;

    if (showBack) {
      const backLabel = ariaLabel ?? 'Face-down playing card';
      return (
        <div
          aria-label={backLabel}
          role="img"
          data-card-state="face-down"
          className={`relative select-none overflow-hidden ${spec.frame} ${spec.radius} border-[1.5px] border-[var(--hz-card-face-edge)] bg-[var(--hz-card-face)] p-[3px] shadow-[var(--hz-card-shadow)] ${className}`}
        >
          <div className="flex h-full w-full items-center justify-center rounded-[4px] bg-[var(--hz-card-back-base)]">
            <div className="h-[calc(100%-8px)] w-[calc(100%-8px)] rounded-[2px] border border-[var(--hz-card-back-trim)]/40" />
          </div>
        </div>
      );
    }

    const rankLabel = RANK_LABELS[card.rank];
    const isTen = card.rank === 10;
    const isHonor = card.rank >= 11;
    const inkColor = getSuitColorToken(card.suit, fourColorDeck, 'card');
    const suitColorTag = getSuitColorClass(card.suit, fourColorDeck);

    const computedAriaLabel =
      ariaLabel ??
      `${formatCardAriaLabel(card)}${dimmed ? ' (not legal to play)' : playable ? ' (playable)' : ''}`;

    const liftable = isButton && playable && !dimmed && !disabled;

    const frameVisualClass = [
      'relative flex flex-col items-stretch justify-start select-none text-left overflow-hidden transition-colors duration-150',
      spec.frame,
      spec.radius,
      spec.padding,
      dimmed ? 'bg-[#ebe7de]' : 'bg-[var(--hz-card-face)]',
      highlighted
        ? 'border-2 border-[var(--hz-highlight)] shadow-[var(--hz-card-shadow-lift)]'
        : selected
          ? 'border-2 border-[var(--hz-highlight)] shadow-[var(--hz-card-shadow-lift)]'
          : dimmed
            ? 'border-[1.5px] border-[#b7b3a8] shadow-none'
            : 'border-[1.5px] border-[var(--hz-card-face-edge)] shadow-[var(--hz-card-shadow)]',
      liftable ? 'cursor-pointer hover:border-[var(--hz-highlight)]' : '',
      !liftable && isButton && dimmed ? 'cursor-not-allowed' : '',
      'hz-focus-ring',
      className,
    ]
      .filter(Boolean)
      .join(' ');

    const isDummyColumnCard = size === 'dummy';

    const innerContent = (
      <div className={dimmed ? 'opacity-40 transition-opacity duration-150' : 'opacity-100'}>
        {/* Top index: horizontal strip on vertical dummy column cards so every stacked card stays readable */}
        {isDummyColumnCard ? (
          <div
            data-card-index="top-left"
            className="relative z-10 flex w-full items-center justify-between leading-none"
            style={{ color: inkColor }}
          >
            <span className="inline-flex items-center gap-0.5">
              <span
                className={`font-bold tabular-nums leading-none ${spec.rankText} ${
                  isTen ? '-tracking-[0.07em]' : '-tracking-[0.02em]'
                }`}
              >
                {rankLabel}
              </span>
              <SuitIcon
                suit={card.suit}
                fourColorDeck={fourColorDeck}
                surface="card"
                size={spec.indexSuit}
              />
            </span>
            {isTrump && (
              <span
                aria-hidden="true"
                data-testid="trump-dot"
                title="Trump suit"
                className="h-1.5 w-1.5 shrink-0 rounded-full bg-[var(--hz-highlight)]"
              />
            )}
          </div>
        ) : (
          <div
            data-card-index="top-left"
            className="relative z-10 flex w-fit flex-col items-center leading-none"
            style={{ color: inkColor }}
          >
            <span
              className={`font-bold tabular-nums leading-[0.95] ${spec.rankText} ${
                isTen ? '-tracking-[0.07em]' : '-tracking-[0.02em]'
              }`}
            >
              {rankLabel}
            </span>
            <SuitIcon
              suit={card.suit}
              fourColorDeck={fourColorDeck}
              surface="card"
              size={spec.indexSuit}
              className={`mt-0.5 ${spec.indexSuitClass ?? ''}`}
            />
            {/* Subtle editorial green trump dot placed in top-left index so it stays visible when fanned */}
            {isTrump && size !== 'xs' && (
              <span
                aria-hidden="true"
                data-testid="trump-dot"
                title="Trump suit"
                className="mt-1 h-1.5 w-1.5 rounded-full bg-[var(--hz-highlight)]"
              />
            )}
          </div>
        )}

        {/* Clean lower-right suit pip */}
        <div
          aria-hidden="true"
          className="pointer-events-none absolute inset-0 flex items-end justify-end pb-1.5 pr-1.5 sm:pb-2 sm:pr-2"
        >
          <SuitIcon
            suit={card.suit}
            fourColorDeck={fourColorDeck}
            surface="card"
            size={isHonor ? Math.round(spec.centerSuit * 1.05) : spec.centerSuit}
            className={`${isHonor ? 'opacity-95' : 'opacity-80'} ${spec.centerSuitClass ?? ''}`}
          />
        </div>
      </div>
    );

    if (!isButton) {
      return (
        <div
          role="img"
          aria-label={computedAriaLabel}
          data-card={`${card.suit}-${card.rank}`}
          data-suit={card.suit}
          data-suit-color={suitColorTag}
          data-color-mode={fourColorDeck ? '4-color' : '2-color'}
          className={frameVisualClass}
        >
          {innerContent}
        </div>
      );
    }

    return (
      <motion.button
        ref={ref}
        type="button"
        onClick={onClick}
        onKeyDown={onKeyDown}
        disabled={disabled}
        tabIndex={tabIndex}
        aria-label={computedAriaLabel}
        aria-disabled={disabled || dimmed || undefined}
        data-card={`${card.suit}-${card.rank}`}
        data-suit={card.suit}
        data-suit-color={suitColorTag}
        data-color-mode={fourColorDeck ? '4-color' : '2-color'}
        data-playable={playable ? 'true' : 'false'}
        whileHover={liftable ? (isDummyColumnCard ? { x: 4 } : { y: -10 }) : undefined}
        whileTap={liftable ? { scale: 0.97 } : undefined}
        transition={{ type: 'spring', stiffness: 460, damping: 28 }}
        className={frameVisualClass}
      >
        {innerContent}
      </motion.button>
    );
  },
);
