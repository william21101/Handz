import { AnimatePresence, motion } from 'framer-motion';
import { AlertCircle, CheckCircle2, Info, X } from 'lucide-react';

export type ToastTone = 'info' | 'warning' | 'success' | 'error';

export interface ToastProps {
  message: string | null;
  tone?: ToastTone;
  onDismiss?: () => void;
  className?: string;
}

const TONE_STYLES: Record<ToastTone, { border: string; iconColor: string }> = {
  info: {
    border: 'border-[var(--hz-info)]/40',
    iconColor: 'text-[var(--hz-info)]',
  },
  warning: {
    border: 'border-[var(--hz-accent)]/50',
    iconColor: 'text-[var(--hz-accent)]',
  },
  success: {
    border: 'border-[var(--hz-success)]/45',
    iconColor: 'text-[var(--hz-success)]',
  },
  error: {
    border: 'border-[var(--hz-danger)]/50',
    iconColor: 'text-[var(--hz-danger)]',
  },
};

export function Toast({
  message,
  tone = 'warning',
  onDismiss,
  className = '',
}: ToastProps) {
  const styles = TONE_STYLES[tone];

  return (
    <div
      aria-live="polite"
      aria-atomic="true"
      className={`pointer-events-none fixed inset-x-0 top-[4.75rem] z-50 flex justify-center px-4 md:top-16 ${className}`}
    >
      <AnimatePresence>
        {message && (
          <motion.div
            key={message}
            initial={{ opacity: 0, y: -10, scale: 0.96 }}
            animate={{ opacity: 1, y: 0, scale: 1 }}
            exit={{ opacity: 0, y: -8, scale: 0.97 }}
            transition={{ duration: 0.18 }}
            role="status"
            className={`pointer-events-auto flex max-w-sm items-center gap-2 rounded-full border-[1.5px] border-[var(--hz-border-strong)] bg-[var(--hz-surface-elevated)] px-4 py-2 text-xs font-semibold text-[var(--hz-text)] shadow-[var(--hz-sheet-shadow)]`}
          >
            {tone === 'success' ? (
              <CheckCircle2 className={`h-4 w-4 shrink-0 ${styles.iconColor}`} />
            ) : tone === 'info' ? (
              <Info className={`h-4 w-4 shrink-0 ${styles.iconColor}`} />
            ) : (
              <AlertCircle className={`h-4 w-4 shrink-0 ${styles.iconColor}`} />
            )}
            <span className="leading-snug">{message}</span>
            {onDismiss && (
              <button
                type="button"
                onClick={onDismiss}
                aria-label="Dismiss notification"
                className="ml-1 rounded-full p-0.5 text-[var(--hz-text-muted)] transition-colors hover:bg-[var(--hz-surface-hover)] hover:text-[var(--hz-text)] hz-focus-ring"
              >
                <X className="h-3.5 w-3.5" />
              </button>
            )}
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
}
