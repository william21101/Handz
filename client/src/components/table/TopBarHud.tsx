import { useEffect, useRef, useState, type ReactNode } from 'react';
import {
  ArrowLeft,
  BookOpen,
  FastForward,
  Gavel,
  Keyboard,
  Lightbulb,
  ListChecks,
  MessageSquare,
  Moon,
  MousePointerClick,
  Palette,
  Settings2,
  Sparkles,
  Sun,
  Volume2,
  VolumeX,
  Zap,
} from 'lucide-react';
import {
  getLevelConfig,
  type SanitizedGameView,
  type SessionScore,
  type Vulnerability,
} from '@handz/shared';
import { SuitIcon } from '../cards/SuitIcon';
import {
  SEAT_FULL_NAMES,
  type AnimationSpeed,
  type TableUiPreferences,
} from './tableUtils';

export interface TopBarHudProps {
  view: SanitizedGameView;
  prefs: TableUiPreferences;
  onChangePrefs: (patch: Partial<TableUiPreferences>) => void;
  onOpenAuctionHistory?: () => void;
  onOpenShortcuts?: () => void;
  sessionScore?: SessionScore | null;
  handHistoryCount?: number;
  onOpenHandHistory?: () => void;
  showChat?: boolean;
  unreadChatCount?: number;
  onToggleChat?: () => void;
  /** Active floating drawer panel ('advice' for Solo AI Coach/Advice, 'rules' for Rules) */
  activePanel?: 'advice' | 'rules' | null;
  /** Solo-only AI Coach / Advice button toggle (omit in Multiplayer) */
  onToggleCoach?: () => void;
  /** Rules button toggle (available in Solo & Multiplayer) */
  onToggleRules?: () => void;
  onExit?: () => void;
  headerExtra?: ReactNode;
}

function nextAnimationSpeed(speed: AnimationSpeed): AnimationSpeed {
  if (speed === 'normal') return 'fast';
  if (speed === 'fast') return 'turbo';
  return 'normal';
}

function formatAnimationSpeedLabel(speed: AnimationSpeed): string {
  if (speed === 'turbo') return 'Turbo';
  if (speed === 'fast') return 'Fast';
  return 'Normal';
}

function formatVulnerability(vul: Vulnerability): {
  label: string;
  shortLabel: string;
  isRed: boolean;
} {
  switch (vul) {
    case 'none':
      return { label: 'None Vul', shortLabel: 'NV', isRed: false };
    case 'NS':
      return { label: 'NS Vul', shortLabel: 'NS V', isRed: true };
    case 'EW':
      return { label: 'EW Vul', shortLabel: 'EW V', isRed: true };
    case 'both':
      return { label: 'All Vul', shortLabel: 'All V', isRed: true };
  }
}

/**
 * Crisp NYT Editorial responsive tabletop header:
 * Single row on desktop; compact two-row grid on mobile so headerExtra
 * (Solo level switcher / Multiplayer room invite) is always visible.
 */
export function TopBarHud({
  view,
  prefs,
  onChangePrefs,
  onOpenAuctionHistory,
  onOpenShortcuts,
  sessionScore = null,
  handHistoryCount = 0,
  onOpenHandHistory,
  showChat = false,
  unreadChatCount = 0,
  onToggleChat,
  activePanel = null,
  onToggleCoach,
  onToggleRules,
  onExit,
  headerExtra,
}: TopBarHudProps) {
  const [settingsOpen, setSettingsOpen] = useState(false);
  const settingsRef = useRef<HTMLDivElement>(null);
  const settingsBtnRef = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    if (!settingsOpen) return;
    const handlePointerDown = (e: PointerEvent) => {
      if (settingsRef.current && !settingsRef.current.contains(e.target as Node)) {
        setSettingsOpen(false);
      }
    };
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        setSettingsOpen(false);
        settingsBtnRef.current?.focus();
      }
    };
    document.addEventListener('pointerdown', handlePointerDown);
    document.addEventListener('keydown', handleKeyDown);
    return () => {
      document.removeEventListener('pointerdown', handlePointerDown);
      document.removeEventListener('keydown', handleKeyDown);
    };
  }, [settingsOpen]);

  const contract = view.contract;

  const levelConfig = getLevelConfig(view.level);
  const showVulBadge = view.mode === 'bidding' && levelConfig.hasVulnerability;
  const vulInfo = formatVulnerability(view.vulnerability);

  const showAuctionButton =
    Boolean(onOpenAuctionHistory) &&
    view.auction.length > 0 &&
    view.phase !== 'bidding';
  const hasSessionScore = Boolean(sessionScore && sessionScore.handsPlayed > 0);
  const showHistoryFallback =
    !hasSessionScore && handHistoryCount > 0 && Boolean(onOpenHandHistory);

  const isAiCoachActive =
    view.phase === 'playing' ||
    (view.level >= 2 &&
      (view.phase === 'bidding' || view.phase === 'choose_strain'));
  const coachAriaLabel =
    view.phase === 'playing'
      ? 'AI Play Coach'
      : view.level >= 2 &&
          (view.phase === 'bidding' || view.phase === 'choose_strain')
        ? 'AI Bidding Coach'
        : 'Solo Advice';
  const coachOpen = activePanel === 'advice';
  const rulesOpen = activePanel === 'rules';

  return (
    <header className="relative z-30 w-full shrink-0 border-b border-[var(--hz-border)] bg-[var(--hz-bg)]">
      <div className="mx-auto grid max-w-6xl grid-cols-[minmax(0,1fr)_auto] items-center gap-x-2 gap-y-1.5 px-3 py-1.5 sm:px-6 md:flex md:h-13 md:flex-nowrap md:justify-between md:gap-3 md:py-0">
        {/* Left: Exit + Contract / Level + Vulnerability */}
        <div
          className={`col-start-1 row-start-1 flex min-w-0 items-center gap-1.5 sm:gap-2.5 md:order-1 ${
            !headerExtra ? 'md:mr-auto' : ''
          }`}
        >
          {onExit && (
            <button
              type="button"
              onClick={onExit}
              aria-label="Exit table"
              title="Exit table"
              className="inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-full text-[var(--hz-text-secondary)] transition-colors hover:bg-[var(--hz-surface-hover)] hover:text-[var(--hz-text)] sm:h-9 sm:w-9 hz-focus-ring"
            >
              <ArrowLeft className="h-4 w-4" />
            </button>
          )}

          {contract ? (
            <div
              data-testid="contract-pill"
              className="flex shrink-0 items-center gap-1.5 rounded-full border-[1.5px] border-[var(--hz-border-strong)] bg-[var(--hz-surface)] px-2.5 py-0.5 shadow-[var(--hz-card-shadow)] sm:gap-2.5 sm:px-4 sm:py-1"
            >
              <span className="inline-flex items-center gap-0.5 text-sm font-extrabold tabular-nums text-[var(--hz-text)] sm:gap-1 sm:text-xl">
                {contract.level}
                <SuitIcon
                  suit={contract.strain}
                  fourColorDeck={prefs.fourColorDeck}
                  surface="ui"
                  size={17}
                />
                {contract.doubled && contract.doubled !== 'none' && (
                  <span className="ml-0.5 text-xs font-extrabold text-[var(--hz-danger)] sm:text-lg">
                    {contract.doubled}
                  </span>
                )}
              </span>
              <span className="h-3.5 w-px bg-[var(--hz-border)] sm:h-4" aria-hidden="true" />
              <span className="truncate text-xs font-semibold text-[var(--hz-text-secondary)] sm:text-sm">
                <span className="hidden sm:inline">
                  {SEAT_FULL_NAMES[contract.declarer]}
                </span>
                <span className="sm:hidden">{contract.declarer}</span>
              </span>
            </div>
          ) : (
            <div className="flex min-w-0 items-center gap-1.5 text-sm font-semibold text-[var(--hz-text)] sm:gap-2">
              <span className="font-editorial truncate text-lg font-bold sm:text-xl">
                {view.mode === 'bidding' ? `Level ${view.level}` : 'Quick Play'}
              </span>
              <span className="shrink-0 tabular-nums text-[var(--hz-text-muted)]">
                #{view.dealNumber}
              </span>
            </div>
          )}

          {showVulBadge && (
            <span
              data-testid="vulnerability-badge"
              title={vulInfo.label}
              className={`inline-flex shrink-0 items-center rounded-full border px-1.5 py-0.5 text-[10px] font-semibold sm:px-2.5 sm:text-xs ${
                vulInfo.isRed
                  ? 'border-[var(--hz-danger)] bg-[var(--hz-danger-soft)] text-[var(--hz-danger)]'
                  : 'border-[var(--hz-border)] bg-[var(--hz-surface)] text-[var(--hz-text-muted)]'
              }`}
            >
              <span className="hidden sm:inline">{vulInfo.label}</span>
              <span className="sm:hidden">{vulInfo.shortLabel}</span>
            </span>
          )}
        </div>

        {/* Header Extra (always visible on mobile & desktop — single DOM mount) */}
        {headerExtra && (
          <div
            data-testid="header-extra-slot"
            className="col-span-2 col-start-1 row-start-2 flex min-w-0 items-center gap-1.5 md:order-2 md:mr-auto [&_select]:max-w-full [&_select]:truncate md:[&_select]:max-w-[180px] lg:[&_select]:max-w-none"
          >
            {headerExtra}
          </div>
        )}

        {/* Center Brand Wordmark (desktop/tablet) */}
        <div
          aria-hidden="true"
          data-testid="topbar-brand"
          className="hidden select-none items-center gap-1.5 font-editorial text-xl font-bold text-[var(--hz-text)] md:order-3 md:mx-auto md:inline-flex"
        >
          <SuitIcon
            suit="S"
            fourColorDeck={prefs.fourColorDeck}
            surface="ui"
            size={16}
          />
          <span>Handz</span>
        </div>

        {/* Right: Session Score Pill & Minimal Ghost Icon Actions */}
        <div className="col-start-2 row-start-1 flex shrink-0 items-center gap-0.5 justify-self-end sm:gap-1 md:order-4 md:ml-auto">
          {hasSessionScore && sessionScore && (
            <button
              type="button"
              onClick={onOpenHandHistory}
              disabled={!onOpenHandHistory}
              data-testid="session-score-pill"
              title={`Session score (${sessionScore.handsPlayed} ${
                sessionScore.handsPlayed === 1 ? 'hand' : 'hands'
              }) — open hand history`}
              aria-label={`Session score: North South ${sessionScore.ns}, East West ${sessionScore.ew}. Open hand history`}
              className="mr-0.5 inline-flex items-center gap-0.5 rounded-full border border-[var(--hz-border)] bg-[var(--hz-surface)] px-1.5 py-0.5 text-[10px] font-semibold tabular-nums text-[var(--hz-text)] transition-colors hover:border-[var(--hz-border-strong)] disabled:cursor-default sm:gap-1 sm:px-2.5 sm:py-1 sm:text-xs hz-focus-ring"
            >
              <span className="hidden text-[var(--hz-text-muted)] sm:inline">NS</span>
              <span>{sessionScore.ns}</span>
              <span className="text-[var(--hz-text-muted)]">/</span>
              <span className="hidden text-[var(--hz-text-muted)] sm:inline">EW</span>
              <span>{sessionScore.ew}</span>
            </button>
          )}

          {showHistoryFallback && (
            <button
              type="button"
              onClick={onOpenHandHistory}
              data-testid="hand-history-btn"
              title="Hand history"
              aria-label="Hand history"
              className="inline-flex h-7 w-7 items-center justify-center rounded-full text-[var(--hz-text-secondary)] transition-colors hover:bg-[var(--hz-surface-hover)] hover:text-[var(--hz-text)] sm:h-8 sm:w-8 hz-focus-ring"
            >
              <ListChecks className="h-4 w-4" />
            </button>
          )}

          {showAuctionButton && (
            <button
              type="button"
              onClick={onOpenAuctionHistory}
              data-testid="auction-history-btn"
              title="Auction history (A)"
              aria-label="Auction history"
              className="inline-flex h-7 w-7 items-center justify-center rounded-full text-[var(--hz-text-secondary)] transition-colors hover:bg-[var(--hz-surface-hover)] hover:text-[var(--hz-text)] sm:h-8 sm:w-8 hz-focus-ring"
            >
              <Gavel className="h-4 w-4" />
            </button>
          )}

          {showChat && onToggleChat && (
            <button
              type="button"
              onClick={onToggleChat}
              aria-label={
                unreadChatCount > 0
                  ? `Table chat (${unreadChatCount} unread)`
                  : 'Table chat'
              }
              title="Table chat"
              className="relative inline-flex h-7 w-7 items-center justify-center rounded-full text-[var(--hz-text-secondary)] transition-colors hover:bg-[var(--hz-surface-hover)] hover:text-[var(--hz-text)] sm:h-8 sm:w-8 hz-focus-ring"
            >
              <MessageSquare className="h-4 w-4" />
              {unreadChatCount > 0 && (
                <span className="absolute right-0.5 top-0.5 flex h-3.5 min-w-3.5 items-center justify-center rounded-full bg-[var(--hz-highlight)] px-1 text-[9px] font-bold tabular-nums text-white">
                  {unreadChatCount > 9 ? '9+' : unreadChatCount}
                </span>
              )}
            </button>
          )}

          {onToggleCoach && (
            <button
              type="button"
              onClick={onToggleCoach}
              data-testid="toggle-coach-btn"
              aria-expanded={coachOpen}
              aria-label={coachAriaLabel}
              title={`${coachAriaLabel} (H)`}
              className={`inline-flex h-7 items-center justify-center gap-1 rounded-full border px-2 text-[11px] font-bold transition-colors sm:h-8 sm:px-2.5 sm:text-xs hz-focus-ring ${
                coachOpen
                  ? 'border-[var(--hz-advice-border)] bg-[var(--hz-advice-badge-bg)] text-[var(--hz-advice-badge-text)] shadow-xs'
                  : 'border-[var(--hz-advice-border)]/75 bg-[var(--hz-advice-bg)] text-[var(--hz-advice-text)] hover:border-[var(--hz-advice-border)] hover:bg-[var(--hz-advice-badge-bg)] hover:text-[var(--hz-advice-badge-text)]'
              }`}
            >
              {isAiCoachActive ? (
                <Sparkles className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
              ) : (
                <Lightbulb className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
              )}
              <span className="whitespace-nowrap">
                {isAiCoachActive ? 'AI Coach' : 'Advice'}
              </span>
            </button>
          )}

          {onToggleRules && (
            <button
              type="button"
              onClick={onToggleRules}
              data-testid="toggle-rules-btn"
              aria-expanded={rulesOpen}
              aria-label="Game Rules"
              title="Game Rules"
              className={`inline-flex h-7 items-center justify-center gap-1 rounded-full border px-2 text-[11px] font-bold transition-colors sm:h-8 sm:px-2.5 sm:text-xs hz-focus-ring ${
                rulesOpen
                  ? 'border-[var(--hz-rule-border)] bg-[var(--hz-rule-badge-bg)] text-[var(--hz-rule-badge-text)] shadow-xs'
                  : 'border-[var(--hz-rule-border)]/50 bg-[var(--hz-rule-bg)] text-[var(--hz-rule-text)] hover:border-[var(--hz-rule-border)] hover:bg-[var(--hz-rule-badge-bg)] hover:text-[var(--hz-rule-badge-text)]'
              }`}
            >
              <BookOpen className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
              <span className="whitespace-nowrap">Rules</span>
            </button>
          )}

          {/* Settings popover */}
          <div className="relative" ref={settingsRef}>
            <button
              ref={settingsBtnRef}
              type="button"
              onClick={() => setSettingsOpen((prev) => !prev)}
              aria-expanded={settingsOpen}
              aria-haspopup="dialog"
              aria-label="Table settings"
              title="Settings"
              className={`inline-flex h-7 w-7 items-center justify-center rounded-full transition-colors sm:h-8 sm:w-8 hz-focus-ring ${
                settingsOpen
                  ? 'bg-[var(--hz-surface-hover)] text-[var(--hz-text)]'
                  : 'text-[var(--hz-text-secondary)] hover:bg-[var(--hz-surface-hover)] hover:text-[var(--hz-text)]'
              }`}
            >
              <Settings2 className="h-4 w-4" />
            </button>

            {settingsOpen && (
              <div
                role="dialog"
                aria-label="Display settings"
                data-testid="settings-popover"
                className="absolute right-0 mt-2 w-64 rounded-xl border-[1.5px] border-[var(--hz-border-strong)] bg-[var(--hz-surface-elevated)] p-2 shadow-[var(--hz-sheet-shadow)]"
              >
                <div className="space-y-0.5">
                  <button
                    type="button"
                    role="switch"
                    aria-checked={prefs.fourColorDeck}
                    onClick={() =>
                      onChangePrefs({ fourColorDeck: !prefs.fourColorDeck })
                    }
                    className="flex w-full items-center justify-between rounded-lg px-2.5 py-2 text-left text-xs font-medium text-[var(--hz-text)] transition-colors hover:bg-[var(--hz-surface-subtle)] hz-focus-ring"
                  >
                    <span className="flex items-center gap-2">
                      <Palette className="h-3.5 w-3.5 text-[var(--hz-text-secondary)]" />
                      4-Color Deck
                    </span>
                    <span className="text-[11px] font-semibold text-[var(--hz-text-secondary)]">
                      {prefs.fourColorDeck ? 'On' : 'Off'}
                    </span>
                  </button>

                  <button
                    type="button"
                    onClick={() =>
                      onChangePrefs({
                        theme: prefs.theme === 'dark' ? 'light' : 'dark',
                      })
                    }
                    className="flex w-full items-center justify-between rounded-lg px-2.5 py-2 text-left text-xs font-medium text-[var(--hz-text)] transition-colors hover:bg-[var(--hz-surface-subtle)] hz-focus-ring"
                  >
                    <span className="flex items-center gap-2">
                      {prefs.theme === 'dark' ? (
                        <Sun className="h-3.5 w-3.5 text-[var(--hz-text-secondary)]" />
                      ) : (
                        <Moon className="h-3.5 w-3.5 text-[var(--hz-text-secondary)]" />
                      )}
                      Theme
                    </span>
                    <span className="text-[11px] font-semibold text-[var(--hz-text-secondary)]">
                      {prefs.theme === 'dark' ? 'Dark' : 'Paper'}
                    </span>
                  </button>

                  <button
                    type="button"
                    data-testid="speed-toggle-btn"
                    onClick={() =>
                      onChangePrefs({
                        animationSpeed: nextAnimationSpeed(prefs.animationSpeed),
                      })
                    }
                    className="flex w-full items-center justify-between rounded-lg px-2.5 py-2 text-left text-xs font-medium text-[var(--hz-text)] transition-colors hover:bg-[var(--hz-surface-subtle)] hz-focus-ring"
                  >
                    <span className="flex items-center gap-2">
                      <Zap className="h-3.5 w-3.5 text-[var(--hz-text-secondary)]" />
                      Speed
                    </span>
                    <span className="text-[11px] font-semibold text-[var(--hz-text-secondary)]">
                      {formatAnimationSpeedLabel(prefs.animationSpeed)}
                    </span>
                  </button>

                  <div
                    className="my-1 border-t border-[var(--hz-border)]"
                    aria-hidden="true"
                  />

                  <button
                    type="button"
                    role="switch"
                    aria-checked={prefs.tapToConfirm}
                    onClick={() =>
                      onChangePrefs({ tapToConfirm: !prefs.tapToConfirm })
                    }
                    className="flex w-full items-center justify-between rounded-lg px-2.5 py-2 text-left text-xs font-medium text-[var(--hz-text)] transition-colors hover:bg-[var(--hz-surface-subtle)] hz-focus-ring"
                  >
                    <span className="flex items-center gap-2">
                      <MousePointerClick className="h-3.5 w-3.5 text-[var(--hz-text-secondary)]" />
                      Tap to Confirm
                    </span>
                    <span className="text-[11px] font-semibold text-[var(--hz-text-secondary)]">
                      {prefs.tapToConfirm ? 'On' : 'Off'}
                    </span>
                  </button>

                  <button
                    type="button"
                    role="switch"
                    aria-checked={prefs.autoPlaySingletons}
                    onClick={() =>
                      onChangePrefs({
                        autoPlaySingletons: !prefs.autoPlaySingletons,
                      })
                    }
                    className="flex w-full items-center justify-between rounded-lg px-2.5 py-2 text-left text-xs font-medium text-[var(--hz-text)] transition-colors hover:bg-[var(--hz-surface-subtle)] hz-focus-ring"
                  >
                    <span className="flex items-center gap-2">
                      <FastForward className="h-3.5 w-3.5 text-[var(--hz-text-secondary)]" />
                      Auto-Play Singletons
                    </span>
                    <span className="text-[11px] font-semibold text-[var(--hz-text-secondary)]">
                      {prefs.autoPlaySingletons ? 'On' : 'Off'}
                    </span>
                  </button>

                  <button
                    type="button"
                    role="switch"
                    aria-checked={prefs.soundEnabled}
                    onClick={() =>
                      onChangePrefs({ soundEnabled: !prefs.soundEnabled })
                    }
                    className="flex w-full items-center justify-between rounded-lg px-2.5 py-2 text-left text-xs font-medium text-[var(--hz-text)] transition-colors hover:bg-[var(--hz-surface-subtle)] hz-focus-ring"
                  >
                    <span className="flex items-center gap-2">
                      {prefs.soundEnabled ? (
                        <Volume2 className="h-3.5 w-3.5 text-[var(--hz-text-secondary)]" />
                      ) : (
                        <VolumeX className="h-3.5 w-3.5 text-[var(--hz-text-secondary)]" />
                      )}
                      Sound
                    </span>
                    <span className="text-[11px] font-semibold text-[var(--hz-text-secondary)]">
                      {prefs.soundEnabled ? 'On' : 'Off'}
                    </span>
                  </button>

                  {onOpenShortcuts && (
                    <>
                      <div
                        className="my-1 border-t border-[var(--hz-border)]"
                        aria-hidden="true"
                      />

                      <button
                        type="button"
                        data-testid="open-shortcuts-btn"
                        onClick={() => {
                          setSettingsOpen(false);
                          onOpenShortcuts();
                        }}
                        className="flex w-full items-center justify-between rounded-lg px-2.5 py-2 text-left text-xs font-medium text-[var(--hz-text)] transition-colors hover:bg-[var(--hz-surface-subtle)] hz-focus-ring"
                      >
                        <span className="flex items-center gap-2">
                          <Keyboard className="h-3.5 w-3.5 text-[var(--hz-text-secondary)]" />
                          Keyboard Shortcuts
                        </span>
                        <kbd className="rounded border border-[var(--hz-border-strong)] bg-[var(--hz-bg)] px-1.5 py-0.5 font-mono text-[10px] font-semibold leading-none text-[var(--hz-text-secondary)]">
                          ?
                        </kbd>
                      </button>
                    </>
                  )}
                </div>
              </div>
            )}
          </div>
        </div>
      </div>
    </header>
  );
}
