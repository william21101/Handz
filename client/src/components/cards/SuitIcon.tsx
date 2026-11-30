import type { Strain, Suit } from '@handz/shared';
import { STRAIN_FULL_NAMES } from '../table/tableUtils';

export interface SuitIconProps {
  suit: Strain;
  fourColorDeck?: boolean;
  /**
   * 'card' uses dark-ink tokens tuned for warm alabaster card faces.
   * 'ui' adapts Spade/Club/Diamond/Heart hues to stay WCAG AA readable on dark & light UI surfaces.
   */
  surface?: 'card' | 'ui';
  size?: number;
  className?: string;
  decorative?: boolean;
}

export function getSuitColorToken(
  suit: Strain,
  fourColorDeck = false,
  surface: 'card' | 'ui' = 'card',
): string {
  if (suit === 'NT') {
    return surface === 'card' ? '#4338ca' : 'var(--hz-suit-nt-ui)';
  }
  if (surface === 'card') {
    switch (suit) {
      case 'S':
        return 'var(--hz-suit-spade-card)';
      case 'H':
        return 'var(--hz-suit-heart-card)';
      case 'D':
        return fourColorDeck
          ? 'var(--hz-suit-diamond-4c-card)'
          : 'var(--hz-suit-diamond-2c-card)';
      case 'C':
        return fourColorDeck
          ? 'var(--hz-suit-club-4c-card)'
          : 'var(--hz-suit-club-2c-card)';
    }
  }
  switch (suit) {
    case 'S':
      return 'var(--hz-suit-spade-ui)';
    case 'H':
      return 'var(--hz-suit-heart-ui)';
    case 'D':
      return fourColorDeck
        ? 'var(--hz-suit-diamond-4c-ui)'
        : 'var(--hz-suit-diamond-2c-ui)';
    case 'C':
      return fourColorDeck
        ? 'var(--hz-suit-club-4c-ui)'
        : 'var(--hz-suit-club-2c-ui)';
  }
}

export function getSuitColorClass(
  suit: Suit,
  fourColorDeck = false,
): 'spade' | 'heart' | 'diamond-red' | 'diamond-blue' | 'club-black' | 'club-green' {
  switch (suit) {
    case 'S':
      return 'spade';
    case 'H':
      return 'heart';
    case 'D':
      return fourColorDeck ? 'diamond-blue' : 'diamond-red';
    case 'C':
      return fourColorDeck ? 'club-green' : 'club-black';
  }
}

/**
 * Crisp geometric vector suit icons & No Trump badge supporting 2-color and 4-color decks.
 */
export function SuitIcon({
  suit,
  fourColorDeck = false,
  surface = 'card',
  size = 18,
  className = '',
  decorative = true,
}: SuitIconProps) {
  const color = getSuitColorToken(suit, fourColorDeck, surface);
  const colorMode = fourColorDeck ? '4-color' : '2-color';

  if (suit === 'NT') {
    return (
      <span
        data-suit="NT"
        data-color-mode={colorMode}
        aria-hidden={decorative || undefined}
        aria-label={decorative ? undefined : STRAIN_FULL_NAMES.NT}
        style={{ color, fontSize: Math.max(10, Math.round(size * 0.72)) }}
        className={`inline-flex items-center justify-center font-extrabold tracking-tight leading-none select-none ${className}`}
      >
        NT
      </span>
    );
  }

  const colorTag = getSuitColorClass(suit, fourColorDeck);

  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      xmlns="http://www.w3.org/2000/svg"
      data-suit={suit}
      data-suit-color={colorTag}
      data-color-mode={colorMode}
      style={{ color }}
      aria-hidden={decorative || undefined}
      role={decorative ? undefined : 'img'}
      aria-label={decorative ? undefined : STRAIN_FULL_NAMES[suit]}
      className={`inline-block shrink-0 ${className}`}
    >
      {suit === 'S' && (
        <path
          fill="currentColor"
          d="M12 2.2C9.2 6.1 4.2 9.8 4.2 14.1C4.2 16.9 6.3 18.8 8.7 18.8C10.1 18.8 11.1 18.1 11.5 17.4C11.4 19.2 10.7 20.6 9.3 21.8H14.7C13.3 20.6 12.6 19.2 12.5 17.4C12.9 18.1 13.9 18.8 15.3 18.8C17.7 18.8 19.8 16.9 19.8 14.1C19.8 9.8 14.8 6.1 12 2.2Z"
        />
      )}
      {suit === 'H' && (
        <path
          fill="currentColor"
          d="M12 21.4C12 21.4 3.5 15.5 3.5 9.4C3.5 6.1 6.0 3.7 8.8 3.7C10.4 3.7 11.5 4.5 12 5.6C12.5 4.5 13.6 3.7 15.2 3.7C18.0 3.7 20.5 6.1 20.5 9.4C20.5 15.5 12 21.4 12 21.4Z"
        />
      )}
      {suit === 'D' && (
        <path
          fill="currentColor"
          d="M12 2.2L20.1 12L12 21.8L3.9 12L12 2.2Z"
        />
      )}
      {suit === 'C' && (
        <path
          fill="currentColor"
          d="M12 2.6C9.6 2.6 7.8 4.4 7.8 6.7C7.8 8.0 8.4 9.1 9.3 9.8C8.8 9.6 8.2 9.4 7.6 9.4C5.3 9.4 3.5 11.2 3.5 13.5C3.5 15.8 5.3 17.6 7.6 17.6C9.4 17.6 10.9 16.5 11.4 14.9C11.4 17.5 10.8 19.9 9.2 21.6H14.8C13.2 19.9 12.6 17.5 12.6 14.9C13.1 16.5 14.6 17.6 16.4 17.6C18.7 17.6 20.5 15.8 20.5 13.5C20.5 11.2 18.7 9.4 16.4 9.4C15.8 9.4 15.2 9.6 14.7 9.8C15.6 9.1 16.2 8.0 16.2 6.7C16.2 4.4 14.4 2.6 12 2.6Z"
        />
      )}
    </svg>
  );
}
