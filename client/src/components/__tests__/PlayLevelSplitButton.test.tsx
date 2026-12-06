import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import type { HandzLevel } from '@handz/shared';
import { PlayLevelSplitButton } from '../home/PlayLevelSplitButton';

afterEach(() => {
  cleanup();
});

function renderButton(level: HandzLevel = 4) {
  const onSelectLevel = vi.fn();
  render(
    <MemoryRouter>
      <PlayLevelSplitButton
        level={level}
        getPlayHref={(lvl) => `/play?mode=bidding&level=${lvl}`}
        onSelectLevel={onSelectLevel}
      />
    </MemoryRouter>,
  );
  return { onSelectLevel };
}

describe('PlayLevelSplitButton', () => {
  it('main part links to play at the current level and adapts label for Level 1 vs bidding levels', () => {
    renderButton(4);
    const main = screen.getByTestId('cta-solo-bidding');
    expect(main.getAttribute('href')).toBe('/play?mode=bidding&level=4');
    expect(main.textContent).toContain('Play with Bidding');
    expect(main.textContent).toContain('Level 4 · Strains & Slams');
    expect(screen.queryByTestId('level-menu')).toBeNull();

    cleanup();

    renderButton(1);
    const level1Main = screen.getByTestId('cta-solo-bidding');
    expect(level1Main.getAttribute('href')).toBe('/play?mode=bidding&level=1');
    expect(level1Main.textContent).toContain('Play Handz');
    expect(level1Main.textContent).not.toContain('Play with Bidding');
    expect(level1Main.textContent).toContain('Level 1 · Trick Play & Live Counts');
  });

  it('chevron opens a 10-level menu with the current level checked and focused', () => {
    renderButton(4);
    const toggle = screen.getByTestId('level-menu-toggle');
    fireEvent.click(toggle);

    expect(toggle.getAttribute('aria-expanded')).toBe('true');
    expect(screen.getAllByRole('menuitemradio')).toHaveLength(10);
    const current = screen.getByTestId('level-option-4');
    expect(current.getAttribute('aria-checked')).toBe('true');
    expect(document.activeElement).toBe(current);
    expect(screen.getByTestId('level-option-1').textContent).toContain(
      'Trick Play & Live Counts',
    );
    expect(screen.getByTestId('level-option-10').textContent).toContain(
      'Bridge Graduation',
    );
  });

  it('picking a level only selects it and closes the menu without navigating', () => {
    const { onSelectLevel } = renderButton(4);
    const toggle = screen.getByTestId('level-menu-toggle');
    fireEvent.click(toggle);
    fireEvent.click(screen.getByTestId('level-option-10'));

    expect(onSelectLevel).toHaveBeenCalledWith(10);
    expect(screen.queryByTestId('level-menu')).toBeNull();
    expect(document.activeElement).toBe(toggle);
  });

  it('opens upward with an internal scroll limit when there is no room below', () => {
    renderButton(4);
    const rectSpy = vi
      .spyOn(HTMLElement.prototype, 'getBoundingClientRect')
      .mockReturnValue({
        top: window.innerHeight - 60,
        bottom: window.innerHeight - 20,
        left: 0,
        right: 350,
        width: 350,
        height: 40,
        x: 0,
        y: window.innerHeight - 60,
        toJSON: () => ({}),
      });

    fireEvent.click(screen.getByTestId('level-menu-toggle'));
    const menu = screen.getByTestId('level-menu');
    expect(menu.getAttribute('data-placement')).toBe('up');
    expect(menu.className).toContain('bottom-full');
    const maxHeight = Number.parseFloat(menu.style.maxHeight);
    expect(maxHeight).toBeGreaterThan(0);
    expect(maxHeight).toBeLessThanOrEqual(window.innerHeight - 60 - 12);

    rectSpy.mockRestore();
  });

  it('supports arrow keys, Escape, and closing on outside click', () => {
    renderButton(1);
    const toggle = screen.getByTestId('level-menu-toggle');

    // ArrowDown on the toggle opens the menu
    fireEvent.keyDown(toggle, { key: 'ArrowDown' });
    const menu = screen.getByTestId('level-menu');
    expect(document.activeElement).toBe(screen.getByTestId('level-option-1'));

    fireEvent.keyDown(menu, { key: 'ArrowDown' });
    expect(document.activeElement).toBe(screen.getByTestId('level-option-2'));
    fireEvent.keyDown(menu, { key: 'End' });
    expect(document.activeElement).toBe(screen.getByTestId('level-option-10'));
    fireEvent.keyDown(menu, { key: 'ArrowDown' });
    expect(document.activeElement).toBe(screen.getByTestId('level-option-1'));

    // Escape closes and returns focus to the toggle
    fireEvent.keyDown(menu, { key: 'Escape' });
    expect(screen.queryByTestId('level-menu')).toBeNull();
    expect(document.activeElement).toBe(toggle);

    // Outside pointerdown closes
    fireEvent.click(toggle);
    expect(screen.getByTestId('level-menu')).toBeTruthy();
    fireEvent.pointerDown(document.body);
    expect(screen.queryByTestId('level-menu')).toBeNull();
  });
});
