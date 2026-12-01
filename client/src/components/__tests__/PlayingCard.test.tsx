import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { PlayingCard } from '../cards/PlayingCard';
import { CARD_SIZE_CLASSES, StaticPlayingCard } from '../cards/StaticPlayingCard';
import { SuitIcon } from '../cards/SuitIcon';
import { Toast } from '../common/Toast';
import { PlayArena } from '../table/PlayArena';

afterEach(() => {
  cleanup();
});

describe('PlayingCard', () => {
  it('renders accessible ARIA labels for playable, dimmed, and face-down cards', () => {
    const { rerender } = render(
      <PlayingCard
        card={{ suit: 'S', rank: 14 }}
        playable
        onClick={() => {}}
      />,
    );

    const playableBtn = screen.getByRole('button', {
      name: 'Ace of Spades (playable)',
    });
    expect(playableBtn).toBeTruthy();
    expect(playableBtn.getAttribute('data-playable')).toBe('true');

    rerender(
      <PlayingCard
        card={{ suit: 'D', rank: 10 }}
        dimmed
        onClick={() => {}}
      />,
    );
    const dimmedBtn = screen.getByRole('button', {
      name: 'Ten of Diamonds (not legal to play)',
    });
    expect(dimmedBtn).toBeTruthy();
    expect(dimmedBtn.getAttribute('aria-disabled')).toBe('true');

    rerender(<PlayingCard faceDown />);
    const back = screen.getByRole('img', { name: 'Face-down playing card' });
    expect(back).toBeTruthy();
    expect(back.getAttribute('data-card-state')).toBe('face-down');
  });

  it('switches Diamonds and Clubs between 2-color and 4-color deck modes', () => {
    const { rerender } = render(
      <PlayingCard card={{ suit: 'D', rank: 13 }} fourColorDeck={false} />,
    );
    const diamond2c = screen.getByRole('img', { name: 'King of Diamonds' });
    expect(diamond2c.getAttribute('data-color-mode')).toBe('2-color');
    expect(diamond2c.getAttribute('data-suit-color')).toBe('diamond-red');

    rerender(
      <PlayingCard card={{ suit: 'D', rank: 13 }} fourColorDeck={true} />,
    );
    const diamond4c = screen.getByRole('img', { name: 'King of Diamonds' });
    expect(diamond4c.getAttribute('data-color-mode')).toBe('4-color');
    expect(diamond4c.getAttribute('data-suit-color')).toBe('diamond-blue');

    rerender(
      <PlayingCard card={{ suit: 'C', rank: 12 }} fourColorDeck={false} />,
    );
    expect(
      screen.getByRole('img', { name: 'Queen of Clubs' }).getAttribute('data-suit-color'),
    ).toBe('club-black');

    rerender(
      <PlayingCard card={{ suit: 'C', rank: 12 }} fourColorDeck={true} />,
    );
    expect(
      screen.getByRole('img', { name: 'Queen of Clubs' }).getAttribute('data-suit-color'),
    ).toBe('club-green');
  });

  it('does not render trump dot indicators on cards', () => {
    const { container, rerender } = render(
      <PlayingCard card={{ suit: 'S', rank: 14 }} size="md" isTrump />,
    );

    const topLeftIndex = container.querySelector('[data-card-index="top-left"]');
    expect(topLeftIndex).toBeTruthy();
    expect(screen.queryByTestId('trump-dot')).toBeNull();

    rerender(<PlayingCard card={{ suit: 'S', rank: 14 }} size="dummy" isTrump />);
    expect(screen.queryByTestId('trump-dot')).toBeNull();

    rerender(<PlayingCard card={{ suit: 'S', rank: 14 }} size="sideDummy" isTrump />);
    expect(screen.queryByTestId('trump-dot')).toBeNull();
  });

  it('invokes onClick when tapped', () => {
    const onClick = vi.fn();
    render(
      <PlayingCard
        card={{ suit: 'H', rank: 11 }}
        playable
        onClick={onClick}
      />,
    );
    fireEvent.click(screen.getByRole('button', { name: 'Jack of Hearts (playable)' }));
    expect(onClick).toHaveBeenCalledTimes(1);
  });

  it('renders SuitIcon for all 4 suits and NT', () => {
    render(
      <div>
        <SuitIcon suit="S" decorative={false} />
        <SuitIcon suit="H" decorative={false} />
        <SuitIcon suit="D" fourColorDeck decorative={false} />
        <SuitIcon suit="C" fourColorDeck decorative={false} />
        <SuitIcon suit="NT" decorative={false} />
      </div>,
    );

    expect(screen.getByRole('img', { name: 'Spades' })).toBeTruthy();
    expect(screen.getByRole('img', { name: 'Hearts' })).toBeTruthy();
    expect(screen.getByRole('img', { name: 'Diamonds' }).getAttribute('data-suit-color')).toBe(
      'diamond-blue',
    );
    expect(screen.getByRole('img', { name: 'Clubs' }).getAttribute('data-suit-color')).toBe(
      'club-green',
    );
    expect(screen.getByLabelText('No Trump').textContent).toBe('NT');
  });

  it('formats PlayArena card ARIA labels with full rank and suit names', () => {
    render(
      <PlayArena
        currentTrick={[{ seat: 'S', card: { suit: 'S', rank: 14 } }]}
        viewerSeat="S"
        activeTurn="W"
        strain="S"
        fourColorDeck={false}
        animationSpeed="normal"
      />,
    );

    expect(
      screen.getByRole('img', { name: 'South played Ace of Spades' }),
    ).toBeTruthy();

    // Arena clips exiting cards inside borders and uses full-size fixed slots (no popLayout jumps)
    const arena = screen.getByTestId('play-arena');
    expect(arena.className).toContain('overflow-hidden');
    const bottomSlot = arena.querySelector('[data-arena-slot="bottom"]');
    expect(bottomSlot?.className).toContain('h-full');
    expect(bottomSlot?.className).toContain('w-full');
  });

  it('uses CSS theme tokens (no hardcoded hex) for dimmed PlayingCard and StaticPlayingCard', () => {
    const { rerender } = render(
      <PlayingCard card={{ suit: 'S', rank: 9 }} dimmed onClick={() => {}} />,
    );
    const dimmedInteractive = screen.getByRole('button', {
      name: 'Nine of Spades (not legal to play)',
    });
    expect(dimmedInteractive.className).toContain('bg-[var(--hz-card-dimmed-bg)]');
    expect(dimmedInteractive.className).toContain('border-[var(--hz-card-dimmed-border)]');
    expect(dimmedInteractive.className).not.toContain('#ebe7de');
    expect(dimmedInteractive.className).not.toContain('#b7b3a8');

    rerender(
      <StaticPlayingCard
        card={{ suit: 'D', rank: 12 }}
        size="sm"
        fourColorDeck
        dimmed
        isTrump
      />,
    );
    const staticDimmed = screen.getByRole('img', {
      name: 'Queen of Diamonds (not legal to play)',
    });
    expect(staticDimmed.getAttribute('data-card')).toBe('D-12');
    expect(staticDimmed.getAttribute('data-suit-color')).toBe('diamond-blue');
    expect(staticDimmed.className).toContain('bg-[var(--hz-card-dimmed-bg)]');
    expect(staticDimmed.className).toContain('border-[var(--hz-card-dimmed-border)]');
    expect(screen.queryByTestId('trump-dot')).toBeNull();

    rerender(<StaticPlayingCard faceDown size="sm" />);
    const staticBack = screen.getByRole('img', { name: 'Face-down playing card' });
    expect(staticBack.getAttribute('data-card-state')).toBe('face-down');
  });

  it('renders zero-framer-motion Toast with status role, aria-live polite, and dismiss button', () => {
    const onDismiss = vi.fn();
    const { container, rerender } = render(
      <Toast message="Must follow Spades" tone="warning" onDismiss={onDismiss} />,
    );

    const liveRegion = container.querySelector('[aria-live="polite"]');
    expect(liveRegion).toBeTruthy();
    // Anchored top-right on tablet/desktop below TopBarHud and top-2 on mobile (never over TurnBanner/DummyPanel)
    expect(liveRegion?.className).toContain('top-2');
    expect(liveRegion?.className).toContain('sm:right-4');
    expect(liveRegion?.className).toContain('sm:left-auto');
    expect(liveRegion?.className).toContain('md:top-[3.75rem]');
    expect(liveRegion?.className).not.toContain('md:top-16');
    const statusEl = screen.getByRole('status');
    expect(statusEl.textContent).toContain('Must follow Spades');

    fireEvent.click(screen.getByRole('button', { name: 'Dismiss notification' }));
    expect(onDismiss).toHaveBeenCalledTimes(1);

    rerender(<Toast message={null} tone="warning" onDismiss={onDismiss} />);
    expect(screen.queryByRole('status')).toBeNull();
  });

  it('scopes desktop max-height card CSS rules to min-width: 640px and keeps mobile rank 10 compact', () => {
    const css = readFileSync(resolve(__dirname, '../../index.css'), 'utf8');
    expect(css).toContain('@media (min-width: 640px) and (max-height: 780px)');
    expect(css).toContain('@media (min-width: 640px) and (max-height: 660px)');
    expect(css).not.toMatch(/@media\s*\(max-height:\s*(780|660)px\)/);
    expect(css).toContain('@media (max-width: 639px) and (max-height: 760px)');
    expect(css).toContain('@media (max-width: 639px) and (max-height: 680px)');

    expect(CARD_SIZE_CLASSES.md.rankText).toContain('text-[15px]');
    expect(CARD_SIZE_CLASSES.md.padding).toContain('p-1');

    const { container } = render(
      <StaticPlayingCard card={{ suit: 'S', rank: 10 }} size="md" />,
    );
    const rankEl = container.querySelector('[data-card-index="top-left"] span');
    expect(rankEl?.textContent).toBe('10');
    expect(rankEl?.className).toContain('-tracking-[0.08em]');
    expect(rankEl?.className).not.toContain('tabular-nums');
  });
});
