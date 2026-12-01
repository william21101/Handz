import { forwardRef, type KeyboardEvent } from 'react';
import { motion } from 'framer-motion';
import type { Card } from '@handz/shared';
import { getSuitColorClass } from './SuitIcon';
import {
  CARD_SIZE_CLASSES,
  PlayingCardBack,
  PlayingCardFaceContent,
  buildPlayingCardFrameClass,
  type PlayingCardSize,
} from './StaticPlayingCard';
import { formatCardAriaLabel } from '../table/tableUtils';

export type { PlayingCardSize };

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
    const spec = CARD_SIZE_CLASSES[size];
    const isButton = interactive ?? Boolean(onClick);
    const showBack = faceDown || !card;

    if (showBack) {
      return (
        <PlayingCardBack
          spec={spec}
          ariaLabel={ariaLabel}
          className={className}
        />
      );
    }

    const suitColorTag = getSuitColorClass(card.suit, fourColorDeck);

    const computedAriaLabel =
      ariaLabel ??
      `${formatCardAriaLabel(card)}${dimmed ? ' (not legal to play)' : playable ? ' (playable)' : ''}`;

    const liftable = isButton && playable && !dimmed && !disabled;

    const frameVisualClass = buildPlayingCardFrameClass({
      spec,
      dimmed,
      highlighted,
      selected,
      liftable,
      isButton,
      className,
    });

    const isDummyColumnCard = size === 'dummy';

    const innerContent = (
      <PlayingCardFaceContent
        card={card}
        size={size}
        spec={spec}
        fourColorDeck={fourColorDeck}
        dimmed={dimmed}
        isTrump={isTrump}
      />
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
