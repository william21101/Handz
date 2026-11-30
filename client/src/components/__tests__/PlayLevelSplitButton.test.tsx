import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import type { HandzLevel } from '@handz/shared';
import { PlayLevelSplitButton } from '../home/PlayLevelSplitButton';

afterEach(() => {
  cleanup();
});

function renderButton(level: HandzLevel = 3) {
  const onSelectLevel = vi.fn();
  const onNavigate = vi.fn();
  render(
    <MemoryRouter>
      <PlayLevelSplitButton
        level={level}
        getPlayHref={(lvl) => `/play?mode=bidding&level=${lvl}`}
        onSelectLevel={onSelectLevel}
        onNavigate={onNavigate}
      />
    </MemoryRouter>,
  );
  return { onSelectLevel, onNavigate };
}

describe('PlayLevelSplitButton', () => {
  it('main part links to play at the current level and shows its title', () => {
    renderButton(3);
    const main = screen.getByTestId('cta-solo-bidding');
    expect(main.getAttribute('href')).toBe('/play?mode=bidding&level=3');
    expect(main.textContent).toContain('Level 3 · Strains & Slams');
    expect(screen.queryByTestId('level-menu')).toBeNull();
  });

  it('chevron opens a 9-level menu with the current level checked and focused', () => {
    renderButton(3);
    const toggle = screen.getByTestId('level-menu-toggle');
    fireEvent.click(toggle);

    expect(toggle.getAttribute('aria-expanded')).toBe('true');
    expect(screen.getAllByRole('menuitemradio')).toHaveLength(9);
    const current = screen.getByTestId('level-option-3');
    expect(current.getAttribute('aria-checked')).toBe('true');
    expect(document.activeElement).toBe(current);
  });

  it('picking a level saves it and starts play at that level', () => {
    const { onSelectLevel, onNavigate } = renderButton(3);
    fireEvent.click(screen.getByTestId('level-menu-toggle'));
    fireEvent.click(screen.getByTestId('level-option-7'));

    expect(onSelectLevel).toHaveBeenCalledWith(7);
    expect(onNavigate).toHaveBeenCalledWith('/play?mode=bidding&level=7');
    expect(screen.queryByTestId('level-menu')).toBeNull();
  });

  it('opens upward with an internal scroll limit when there is no room below', () => {
    renderButton(3);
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
    expect(document.activeElement).toBe(screen.getByTestId('level-option-9'));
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
