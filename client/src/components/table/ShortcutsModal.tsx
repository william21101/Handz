import { useEffect, useRef } from 'react';
import { AnimatePresence, motion } from 'framer-motion';
import { X } from 'lucide-react';
import { useFocusTrap } from '../common/useFocusTrap';

export interface ShortcutsModalProps {
  open: boolean;
  onClose: () => void;
}

interface ShortcutRow {
  keys: string[];
  joiner?: string;
  description: string;
}

interface ShortcutGroup {
  title: string;
  items: ShortcutRow[];
}

const SHORTCUT_GROUPS: ShortcutGroup[] = [
  {
    title: 'Bidding',
    items: [
      { keys: ['1–7'], description: 'Select or bid level' },
      { keys: ['C', 'D', 'H', 'S', 'N'], joiner: '/', description: 'Choose suit or No Trump' },
      { keys: ['P'], description: 'Pass' },
      { keys: ['X'], description: 'Double / Redouble' },
      { keys: ['R'], description: 'Reveal (Level 9)' },
    ],
  },
  {
    title: 'Play',
    items: [
      { keys: ['Arrow keys', 'Enter / Space'], joiner: '+', description: 'Select & play card' },
      { keys: ['Space'], description: 'Skip trick pause' },
    ],
  },
  {
    title: 'Views',
    items: [
      { keys: ['H'], description: 'Toggle Help (Rules & Advice)' },
      { keys: ['L'], description: 'Peek at Last Trick' },
      { keys: ['A'], description: 'Auction History' },
      { keys: ['Enter'], description: 'Next Hand (after scoring)' },
      { keys: ['?'], description: 'Keyboard Shortcuts' },
    ],
  },
];

function KeyCap({ children }: { children: string }) {
  return (
    <kbd className="inline-flex min-w-[22px] items-center justify-center rounded border border-[var(--hz-border-strong)] bg-[var(--hz-bg)] px-1.5 py-0.5 font-mono text-[11px] font-semibold leading-none text-[var(--hz-text)]">
      {children}
    </kbd>
  );
}

/**
 * Crisp NYT Editorial modal listing tabletop keyboard shortcuts.
 */
export function ShortcutsModal({ open, onClose }: ShortcutsModalProps) {
  const dialogRef = useRef<HTMLDivElement>(null);
  useFocusTrap(dialogRef, open);

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        onClose();
      }
    };
    document.addEventListener('keydown', onKeyDown);
    return () => document.removeEventListener('keydown', onKeyDown);
  }, [open, onClose]);

  return (
    <AnimatePresence>
      {open && (
        <motion.div
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          exit={{ opacity: 0 }}
          transition={{ duration: 0.14 }}
          onClick={onClose}
          className="fixed inset-0 z-50 flex items-center justify-center bg-[var(--hz-overlay)] p-4"
        >
          <motion.div
            ref={dialogRef}
            tabIndex={-1}
            role="dialog"
            aria-modal="true"
            aria-label="Keyboard shortcuts"
            data-testid="shortcuts-modal"
            initial={{ opacity: 0, scale: 0.96 }}
            animate={{ opacity: 1, scale: 1 }}
            exit={{ opacity: 0, scale: 0.97 }}
            transition={{ duration: 0.15 }}
            onClick={(e) => e.stopPropagation()}
            className="max-h-[85vh] w-full max-w-md overflow-y-auto hz-scroll rounded-xl border-[1.5px] border-[var(--hz-border-strong)] bg-[var(--hz-surface)] p-5 shadow-[var(--hz-sheet-shadow)] focus:outline-none"
          >
            <div className="mb-4 flex items-start justify-between gap-2">
              <div>
                <h2 className="font-editorial text-lg font-bold text-[var(--hz-text)]">
                  Keyboard Shortcuts
                </h2>
                <p className="text-xs text-[var(--hz-text-secondary)]">
                  Press <span className="font-mono font-semibold">?</span> or{' '}
                  <span className="font-mono font-semibold">Esc</span> to close
                </p>
              </div>
              <button
                type="button"
                onClick={onClose}
                aria-label="Close keyboard shortcuts"
                className="rounded-lg p-1 text-[var(--hz-text-muted)] transition-colors hover:bg-[var(--hz-surface-hover)] hover:text-[var(--hz-text)] hz-focus-ring"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <div className="space-y-4">
              {SHORTCUT_GROUPS.map((group) => (
                <section key={group.title}>
                  <h3 className="mb-1.5 text-[11px] font-bold uppercase tracking-wider text-[var(--hz-text-muted)]">
                    {group.title}
                  </h3>
                  <ul className="divide-y divide-[var(--hz-border)]/70 rounded-lg border border-[var(--hz-border)] bg-[var(--hz-surface)]">
                    {group.items.map((item) => (
                      <li
                        key={item.description}
                        className="flex items-center justify-between gap-3 px-3 py-2 text-xs"
                      >
                        <span className="text-[var(--hz-text-secondary)]">
                          {item.description}
                        </span>
                        <span className="flex shrink-0 flex-wrap items-center justify-end gap-1">
                          {item.keys.map((keyLabel, idx) => (
                            <span
                              key={keyLabel}
                              className="inline-flex items-center gap-1"
                            >
                              {idx > 0 && item.joiner && (
                                <span className="text-[10px] font-medium text-[var(--hz-text-muted)]">
                                  {item.joiner}
                                </span>
                              )}
                              <KeyCap>{keyLabel}</KeyCap>
                            </span>
                          ))}
                        </span>
                      </li>
                    ))}
                  </ul>
                </section>
              ))}
            </div>
          </motion.div>
        </motion.div>
      )}
    </AnimatePresence>
  );
}
