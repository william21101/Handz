import { useEffect, useRef, useState, type FormEvent } from 'react';
import { AnimatePresence, motion } from 'framer-motion';
import { Lock, Send, X } from 'lucide-react';
import {
  QUICK_PHRASES,
  type ChatMessage,
  type QuickPhraseId,
} from '@handz/shared';
import { useFocusTrap } from '../common/useFocusTrap';

export interface TableChatDrawerProps {
  open: boolean;
  messages: ChatMessage[];
  allowFreeChat: boolean;
  onClose: () => void;
  onSendQuickPhrase?: (phraseId: QuickPhraseId) => void;
  onSendChat?: (text: string) => void;
}

function formatTime(timestamp: number): string {
  try {
    return new Date(timestamp).toLocaleTimeString([], {
      hour: '2-digit',
      minute: '2-digit',
    });
  } catch {
    return '';
  }
}

/**
 * Slide-over / bottom-sheet multiplayer chat drawer.
 * Always exposes safe QUICK_PHRASES buttons; enables plain-text free chat
 * strictly when `allowFreeChat` is true.
 */
export function TableChatDrawer({
  open,
  messages,
  allowFreeChat,
  onClose,
  onSendQuickPhrase,
  onSendChat,
}: TableChatDrawerProps) {
  const [draft, setDraft] = useState('');
  const drawerRef = useRef<HTMLElement>(null);
  const listEndRef = useRef<HTMLDivElement>(null);

  useFocusTrap(drawerRef, open);

  useEffect(() => {
    if (!open) return;
    listEndRef.current?.scrollIntoView?.({ behavior: 'smooth' });
  }, [open, messages.length]);

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    document.addEventListener('keydown', onKeyDown);
    return () => document.removeEventListener('keydown', onKeyDown);
  }, [open, onClose]);

  const handleSubmit = (e: FormEvent) => {
    e.preventDefault();
    const trimmed = draft.trim();
    if (!trimmed || !allowFreeChat || !onSendChat) return;
    onSendChat(trimmed.slice(0, 200));
    setDraft('');
  };

  return (
    <AnimatePresence>
      {open && (
        <motion.div
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          exit={{ opacity: 0 }}
          transition={{ duration: 0.16 }}
          onClick={onClose}
          className="fixed inset-0 z-40 flex items-end justify-end bg-[var(--hz-overlay)] backdrop-blur-[1px] sm:items-stretch"
        >
          <motion.aside
            ref={drawerRef}
            tabIndex={-1}
            role="dialog"
            aria-modal="true"
            aria-label="Table chat"
            data-testid="table-chat-drawer"
            initial={{ x: '100%', opacity: 0.85 }}
            animate={{ x: 0, opacity: 1 }}
            exit={{ x: '100%', opacity: 0.85 }}
            transition={{ type: 'spring', stiffness: 420, damping: 36 }}
            onClick={(e) => e.stopPropagation()}
            className="flex h-[75dvh] w-full flex-col rounded-t-3xl border-t border-[var(--hz-border-strong)] bg-[var(--hz-surface-elevated)] shadow-2xl focus:outline-none sm:h-full sm:max-w-sm sm:rounded-none sm:border-l sm:border-t-0"
          >
            {/* Header */}
            <div className="flex items-center justify-between border-b border-[var(--hz-border)] px-4 py-3">
              <div>
                <h2 className="text-sm font-bold text-[var(--hz-text)]">
                  Table Chat
                </h2>
                <p className="text-[11px] text-[var(--hz-text-muted)]">
                  {allowFreeChat
                    ? 'Quick phrases & free chat'
                    : 'Quick phrases only'}
                </p>
              </div>
              <button
                type="button"
                onClick={onClose}
                aria-label="Close chat"
                className="rounded-lg p-1.5 text-[var(--hz-text-muted)] transition-colors hover:bg-[var(--hz-surface-hover)] hover:text-[var(--hz-text)] hz-focus-ring"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            {/* Message Feed (plain text only) */}
            <div className="flex-1 space-y-2.5 overflow-y-auto px-4 py-3 hz-scroll">
              {messages.length === 0 ? (
                <div className="flex h-full flex-col items-center justify-center text-center text-xs text-[var(--hz-text-muted)]">
                  <p>No messages yet.</p>
                  <p className="mt-1">Tap a quick phrase below to say hello.</p>
                </div>
              ) : (
                messages.map((msg) => (
                  <div
                    key={msg.id}
                    className={`rounded-2xl px-3 py-2 text-sm ${
                      msg.kind === 'system'
                        ? 'border border-[var(--hz-border)] bg-[var(--hz-surface-subtle)] text-center text-xs text-[var(--hz-text-muted)]'
                        : 'border border-[var(--hz-border)] bg-[var(--hz-surface)] text-[var(--hz-text)]'
                    }`}
                  >
                    {msg.kind !== 'system' && (
                      <div className="mb-0.5 flex items-center justify-between gap-2 text-[11px]">
                        <span className="font-bold text-[var(--hz-text)]">
                          {msg.senderNickname}
                          {msg.senderSeat ? (
                            <span className="ml-1.5 rounded bg-[var(--hz-surface-subtle)] px-1 py-0.25 text-[10px] font-semibold text-[var(--hz-text-secondary)]">
                              {msg.senderSeat}
                            </span>
                          ) : null}
                        </span>
                        <span className="tabular-nums text-[var(--hz-text-muted)]">
                          {formatTime(msg.timestamp)}
                        </span>
                      </div>
                    )}
                    <p className="break-words text-sm leading-snug text-[var(--hz-text)]">
                      {msg.text}
                    </p>
                  </div>
                ))
              )}
              <div ref={listEndRef} />
            </div>

            {/* Safe Quick Phrases */}
            <div className="border-t border-[var(--hz-border)] bg-[var(--hz-surface)]/80 px-4 pt-3 pb-[max(0.75rem,env(safe-area-inset-bottom))]">
              <p className="mb-2 text-[10px] font-semibold uppercase tracking-wider text-[var(--hz-text-muted)]">
                Quick Phrases
              </p>
              <div className="flex flex-wrap gap-1.5">
                {QUICK_PHRASES.map((phrase) => (
                  <button
                    key={phrase.id}
                    type="button"
                    onClick={() => onSendQuickPhrase?.(phrase.id)}
                    className="rounded-full border border-[var(--hz-border-strong)] bg-[var(--hz-surface-elevated)] px-2.5 py-1 text-xs font-medium text-[var(--hz-text)] transition-colors hover:border-[var(--hz-accent)]/60 hover:bg-[var(--hz-accent-soft)] hz-focus-ring"
                  >
                    {phrase.text}
                  </button>
                ))}
              </div>

              {/* Optional Free-Text Input (strictly gated by allowFreeChat) */}
              {allowFreeChat ? (
                <form onSubmit={handleSubmit} className="mt-3 flex gap-2">
                  <input
                    type="text"
                    value={draft}
                    onChange={(e) => setDraft(e.target.value)}
                    maxLength={200}
                    placeholder="Send a message…"
                    aria-label="Chat message"
                    className="min-w-0 flex-1 rounded-xl border border-[var(--hz-border-strong)] bg-[var(--hz-surface-elevated)] px-3 py-2 text-sm text-[var(--hz-text)] placeholder:text-[var(--hz-text-muted)] focus:border-[var(--hz-accent)] focus:outline-none"
                  />
                  <button
                    type="submit"
                    disabled={draft.trim().length === 0}
                    aria-label="Send message"
                    className="inline-flex items-center justify-center rounded-xl bg-[var(--hz-accent)] px-3.5 py-2 text-[var(--hz-accent-text)] transition-opacity hover:opacity-95 disabled:cursor-not-allowed disabled:opacity-40 hz-focus-ring"
                  >
                    <Send className="h-4 w-4" />
                  </button>
                </form>
              ) : (
                <div className="mt-3 flex items-center gap-1.5 rounded-xl border border-[var(--hz-border)] bg-[var(--hz-surface-subtle)] px-3 py-2 text-[11px] text-[var(--hz-text-muted)]">
                  <Lock className="h-3.5 w-3.5 shrink-0" />
                  <span>Free-text chat is disabled by the host.</span>
                </div>
              )}
            </div>
          </motion.aside>
        </motion.div>
      )}
    </AnimatePresence>
  );
}
