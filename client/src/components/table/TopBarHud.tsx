import { useEffect, useRef, useState, type ReactNode } from 'react';
import {
  ArrowLeft,
  FastForward,
  Gavel,
  History,
  Keyboard,
  ListChecks,
  MessageSquare,
  Moon,
  MousePointerClick,
  Palette,
  Settings2,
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
  getPartnership,
  getTrickTarget,
  type TableUiPreferences,
} from './tableUtils';

export interface TopBarHudProps {
  view: SanitizedGameView;
  prefs: TableUiPreferences;
  onChangePrefs: (patch: Partial<TableUiPreferences>) => void;
  onOpenLastTrick: () => void;
  onOpenAuctionHistory?: () => void;
  onOpenShortcuts?: () => void;
  sessionScore?: SessionScore | null;
  handHistoryCount?: number;
  onOpenHandHistory?: () => void;
  showChat?: boolean;
  unreadChatCount?: number;
  onToggleChat?: () => void;
  onExit?: () => void;
  headerExtra?: ReactNode;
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
  onOpenLastTrick,
  onOpenAuctionHistory,
  onOpenShortcuts,
  sessionScore = null,
  handHistoryCount = 0,
  onOpenHandHistory,
  showChat = false,
  unreadChatCount = 0,
  onToggleChat,
  onExit,
  headerExtra,
}: TopBarHudProps) {
  const [settingsOpen, setSettingsOpen] = useState(false);
  const settingsRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!settingsOpen) return;
    const handlePointerDown = (e: PointerEvent) => {
      if (settingsRef.current && !settingsRef.current.contains(e.target as Node)) {
        setSettingsOpen(false);
      }
    };
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setSettingsOpen(false);
    };
    document.addEventListener('pointerdown', handlePointerDown);
    document.addEventListener('keydown', handleKeyDown);
    return () => {
      document.removeEventListener('pointerdown', handlePointerDown);
      document.removeEventListener('keydown', handleKeyDown);
    };
  }, [settingsOpen]);

  const viewerSide = view.viewerSeat ? getPartnership(view.viewerSeat) : 'NS';
  const ourTricks = viewerSide === 'NS' ? view.nsTricks : view.ewTricks;
  const theirTricks = viewerSide === 'NS' ? view.ewTricks : view.nsTricks;

  const contract = view.contract;
  const declarerSide = contract ? getPartnership(contract.declarer) : null;
  const targetTricks = contract ? getTrickTarget(contract) : null;
  const defenseTarget = targetTricks ? 14 - targetTricks : null;
  const weAreDeclaring = declarerSide === viewerSide;
  const ourGoal =
    targetTricks !== null && defenseTarget !== null
      ? weAreDeclaring
        ? targetTricks
        : defenseTarget
      : null;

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
  const hasTrickCounter = Boolean(contract && ourGoal !== null);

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
            className={`col-start-1 row-start-2 flex min-w-0 items-center gap-1.5 md:order-2 md:mr-auto [&_select]:max-w-full [&_select]:truncate md:[&_select]:max-w-[180px] lg:[&_select]:max-w-none ${
              !hasTrickCounter ? 'col-span-2' : ''
            }`}
          >
            {headerExtra}
          </div>
        )}

        {/* Center: Clean Tabular Trick Count */}
        {hasTrickCounter && ourGoal !== null && (
          <div
            data-testid="contract-progress-meter"
            className={`${
              headerExtra
                ? 'col-start-2 row-start-2 justify-self-end'
                : 'col-span-2 row-start-2 justify-self-center'
            } flex shrink-0 items-center gap-1.5 text-xs font-medium tabular-nums sm:gap-2 sm:text-sm md:order-3 md:mx-auto md:text-base`}
            aria-label={`Tricks: Us ${ourTricks} of ${ourGoal} needed, Them ${theirTricks}`}
          >
            <span className="text-[var(--hz-text-secondary)]">
              Us{' '}
              <strong
                className={
                  ourTricks >= ourGoal
                    ? 'text-[var(--hz-highlight)]'
                    : 'text-[var(--hz-text)]'
                }
              >
                {ourTricks}
              </strong>
              <span className="text-[var(--hz-text-muted)]">/{ourGoal}</span>
            </span>
            <span className="text-[var(--hz-text-muted)]">·</span>
            <span className="text-[var(--hz-text-secondary)]">
              Them <strong className="text-[var(--hz-text)]">{theirTricks}</strong>
            </span>
          </div>
        )}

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

          <button
            type="button"
            onClick={onOpenLastTrick}
            disabled={!view.lastTrick}
            title={view.lastTrick ? 'Last trick (L)' : 'No completed trick yet'}
            aria-label="Last trick"
            className="inline-flex h-7 w-7 items-center justify-center rounded-full text-[var(--hz-text-secondary)] transition-colors hover:bg-[var(--hz-surface-hover)] hover:text-[var(--hz-text)] disabled:cursor-not-allowed disabled:opacity-30 sm:h-8 sm:w-8 hz-focus-ring"
          >
            <History className="h-4 w-4" />
          </button>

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

          {/* Settings popover */}
          <div className="relative" ref={settingsRef}>
            <button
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
                    onClick={() =>
                      onChangePrefs({
                        animationSpeed:
                          prefs.animationSpeed === 'normal' ? 'fast' : 'normal',
                      })
                    }
                    className="flex w-full items-center justify-between rounded-lg px-2.5 py-2 text-left text-xs font-medium text-[var(--hz-text)] transition-colors hover:bg-[var(--hz-surface-subtle)] hz-focus-ring"
                  >
                    <span className="flex items-center gap-2">
                      <Zap className="h-3.5 w-3.5 text-[var(--hz-text-secondary)]" />
                      Speed
                    </span>
                    <span className="text-[11px] font-semibold text-[var(--hz-text-secondary)]">
                      {prefs.animationSpeed === 'fast' ? 'Fast' : 'Normal'}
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
