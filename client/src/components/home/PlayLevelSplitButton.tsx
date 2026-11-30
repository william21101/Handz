import { useEffect, useId, useRef, useState, type KeyboardEvent } from 'react';
import { Link } from 'react-router-dom';
import { Check, ChevronDown } from 'lucide-react';
import { HANDZ_LEVELS, LEVEL_CONFIGS, type HandzLevel } from '@handz/shared';

export interface PlayLevelSplitButtonProps {
  /** Currently selected (last played) Handz level. */
  level: HandzLevel;
  /** Builds the play URL for a given level. */
  getPlayHref: (level: HandzLevel) => string;
  /** Called when a level is picked from the menu (before navigating to play it). */
  onSelectLevel: (level: HandzLevel) => void;
  /** Navigates to the play URL (injected so the component stays router-agnostic in tests). */
  onNavigate: (href: string) => void;
}

const MENU_MAX_HEIGHT = 480;
const MENU_MIN_HEIGHT = 180;
const MENU_VIEWPORT_MARGIN = 12;

/** the main part starts a bidding game at the current level,
 * the chevron opens a menu to pick (and immediately play) any of the 9 levels.
 */
export function PlayLevelSplitButton({
  level,
  getPlayHref,
  onSelectLevel,
  onNavigate,
}: PlayLevelSplitButtonProps) {
  const [open, setOpen] = useState(false);
  const [placement, setPlacement] = useState<{
    direction: 'down' | 'up';
    maxHeight: number;
  }>({ direction: 'down', maxHeight: MENU_MAX_HEIGHT });
  const rootRef = useRef<HTMLDivElement>(null);
  const toggleRef = useRef<HTMLButtonElement>(null);
  const itemRefs = useRef<Array<HTMLButtonElement | null>>([]);
  const menuId = useId();

  // Focus the current level when the menu opens
  useEffect(() => {
    if (!open) return;
    const idx = HANDZ_LEVELS.indexOf(level);
    itemRefs.current[idx >= 0 ? idx : 0]?.focus();
  }, [open, level]);

  // Close on outside pointer down
  useEffect(() => {
    if (!open) return;
    const onPointerDown = (e: PointerEvent) => {
      if (rootRef.current && !rootRef.current.contains(e.target as Node)) {
        setOpen(false);
      }
    };
    document.addEventListener('pointerdown', onPointerDown);
    return () => document.removeEventListener('pointerdown', onPointerDown);
  }, [open]);

  const close = (restoreFocus: boolean) => {
    setOpen(false);
    if (restoreFocus) toggleRef.current?.focus();
  };

  /** Opens the menu below the button, or above it when there is more room there; it scrolls internally if needed. */
  const openMenu = () => {
    const rect = rootRef.current?.getBoundingClientRect();
    if (rect) {
      const below = window.innerHeight - rect.bottom - MENU_VIEWPORT_MARGIN;
      const above = rect.top - MENU_VIEWPORT_MARGIN;
      const direction = below >= MENU_MAX_HEIGHT || below >= above ? 'down' : 'up';
      const room = direction === 'down' ? below : above;
      setPlacement({
        direction,
        maxHeight: Math.max(MENU_MIN_HEIGHT, Math.min(MENU_MAX_HEIGHT, room)),
      });
    }
    setOpen(true);
  };

  const pick = (lvl: HandzLevel) => {
    onSelectLevel(lvl);
    setOpen(false);
    onNavigate(getPlayHref(lvl));
  };

  const handleMenuKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    const items = itemRefs.current.filter((el): el is HTMLButtonElement => el !== null);
    const current = items.indexOf(document.activeElement as HTMLButtonElement);
    const focusAt = (i: number) => items[(i + items.length) % items.length]?.focus();

    switch (e.key) {
      case 'ArrowDown':
        e.preventDefault();
        focusAt(current + 1);
        break;
      case 'ArrowUp':
        e.preventDefault();
        focusAt(current - 1);
        break;
      case 'Home':
        e.preventDefault();
        focusAt(0);
        break;
      case 'End':
        e.preventDefault();
        focusAt(items.length - 1);
        break;
      case 'Escape':
        e.preventDefault();
        close(true);
        break;
      case 'Tab':
        close(false);
        break;
    }
  };

  const config = LEVEL_CONFIGS[level];

  return (
    <div ref={rootRef} className="relative">
      <div className="flex w-full items-stretch overflow-hidden rounded-full border-[1.5px] border-[var(--hz-border-strong)] bg-[var(--hz-surface)]">
        <Link
          to={getPlayHref(level)}
          data-testid="cta-solo-bidding"
          className="flex min-w-0 flex-1 flex-col items-center justify-center py-1.5 pl-5 pr-2 leading-tight text-[var(--hz-text)] transition-colors hover:bg-[var(--hz-surface-subtle)] hz-focus-ring"
        >
          <span className="text-sm font-semibold">Play with Bidding</span>
          <span className="max-w-full truncate text-[11px] font-medium text-[var(--hz-text-secondary)]">
            Level {level} · {config.title}
          </span>
        </Link>
        <button
          ref={toggleRef}
          type="button"
          data-testid="level-menu-toggle"
          aria-label={`Choose Handz level (currently Level ${level}: ${config.title})`}
          aria-haspopup="menu"
          aria-expanded={open}
          aria-controls={open ? menuId : undefined}
          onClick={() => (open ? setOpen(false) : openMenu())}
          onKeyDown={(e) => {
            if (e.key === 'ArrowDown' && !open) {
              e.preventDefault();
              openMenu();
            }
          }}
          className="flex shrink-0 items-center justify-center border-l border-[var(--hz-border)] px-3 text-[var(--hz-text-secondary)] transition-colors hover:bg-[var(--hz-surface-subtle)] hover:text-[var(--hz-text)] hz-focus-ring"
        >
          <ChevronDown
            className={`h-4 w-4 transition-transform duration-150 ${open ? 'rotate-180' : ''}`}
          />
        </button>
      </div>

      {open && (
        <div
          id={menuId}
          role="menu"
          aria-label="Handz levels"
          data-testid="level-menu"
          data-placement={placement.direction}
          onKeyDown={handleMenuKeyDown}
          style={{ maxHeight: placement.maxHeight }}
          className={`absolute left-0 right-0 z-30 overflow-y-auto overscroll-contain hz-scroll rounded-xl ${
            placement.direction === 'down' ? 'top-full mt-1.5' : 'bottom-full mb-1.5'
          } border-[1.5px] border-[var(--hz-border-strong)] bg-[var(--hz-surface)] p-1 text-left shadow-[var(--hz-sheet-shadow)]`}
        >
          {HANDZ_LEVELS.map((lvl, i) => {
            const selected = lvl === level;
            return (
              <button
                key={lvl}
                ref={(el) => {
                  itemRefs.current[i] = el;
                }}
                type="button"
                role="menuitemradio"
                aria-checked={selected}
                data-testid={`level-option-${lvl}`}
                onClick={() => pick(lvl)}
                className={`flex w-full items-start gap-2.5 rounded-lg px-2.5 py-1.5 text-left transition-colors hover:bg-[var(--hz-surface-hover)] focus:bg-[var(--hz-surface-hover)] focus:outline-none ${
                  selected ? 'bg-[var(--hz-accent-soft)]' : ''
                }`}
              >
                <span
                  className={`mt-0.5 inline-flex h-5 w-5 shrink-0 items-center justify-center rounded-full text-[11px] font-bold tabular-nums ${
                    selected
                      ? 'bg-[var(--hz-highlight)] text-white'
                      : 'border border-[var(--hz-border)] text-[var(--hz-text-secondary)]'
                  }`}
                >
                  {lvl}
                </span>
                <span className="min-w-0 flex-1">
                  <span className="block text-xs font-semibold text-[var(--hz-text)]">
                    {LEVEL_CONFIGS[lvl].title}
                  </span>
                  <span className="block text-[11px] leading-snug text-[var(--hz-text-muted)]">
                    {LEVEL_CONFIGS[lvl].tagline}
                  </span>
                </span>
                {selected && (
                  <Check
                    aria-hidden="true"
                    className="mt-0.5 h-3.5 w-3.5 shrink-0 text-[var(--hz-highlight)]"
                  />
                )}
              </button>
            );
          })}
        </div>
      )}
    </div>
  );
}
