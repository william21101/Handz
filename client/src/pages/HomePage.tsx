import { useState, type FormEvent } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { ArrowRight, BookOpen, Moon, Plus, Sun, Users } from 'lucide-react';
import { encodeTeachingDealParams, type TeachingDealUrlPayload } from '@handz/shared';
import { StaticPlayingCard } from '../components/cards/StaticPlayingCard';
import { SuitIcon } from '../components/cards/SuitIcon';
import { Toast } from '../components/common/Toast';
import { PlayLevelSplitButton } from '../components/home/PlayLevelSplitButton';
import { TeachingHandsModal } from '../components/table/TeachingHandsModal';
import type { TeachingHand } from '../data/teachingHands';
import { getSanitizedNickname, useAppStore } from '../store/useAppStore';

const HERO_CARDS = [
  { suit: 'S' as const, rank: 14 as const, rotate: -9, x: -34, y: 6 },
  { suit: 'H' as const, rank: 13 as const, rotate: 0, x: 0, y: 0 },
  { suit: 'D' as const, rank: 12 as const, rotate: 9, x: 34, y: 6 },
];

export function HomePage() {
  const navigate = useNavigate();
  const nickname = useAppStore((s) => s.nickname);
  const setNickname = useAppStore((s) => s.setNickname);
  const lastLevel = useAppStore((s) => s.lastLevel);
  const setLastLevel = useAppStore((s) => s.setLastLevel);
  const prefs = useAppStore((s) => s.prefs);
  const updatePrefs = useAppStore((s) => s.updatePrefs);
  const soloStats = useAppStore((s) => s.soloStats);
  const resetSoloStats = useAppStore((s) => s.resetSoloStats);

  const [editingNick, setEditingNick] = useState(false);
  const [confirmingReset, setConfirmingReset] = useState(false);
  const [joinCode, setJoinCode] = useState('');
  const [creatingRoom, setCreatingRoom] = useState(false);
  const [teachingModalOpen, setTeachingModalOpen] = useState(false);
  const [toastMsg, setToastMsg] = useState<string | null>(null);

  const handlePlayTeachingHand = (hand: TeachingHand) => {
    setTeachingModalOpen(false);
    setLastLevel(hand.level);
    navigate(`/play?teaching=${encodeURIComponent(hand.id)}`);
  };

  const handlePlayCustomDeal = (payload: TeachingDealUrlPayload) => {
    setTeachingModalOpen(false);
    const params = encodeTeachingDealParams(payload);
    navigate(`/play?${params.toString()}`);
  };

  const handleJoinByCode = (e: FormEvent) => {
    e.preventDefault();
    const cleaned = joinCode.trim().toUpperCase().replace(/[^A-Z0-9]/g, '');
    if (cleaned.length < 4) {
      setToastMsg('Enter a valid room code (e.g. K7MX9P).');
      return;
    }
    navigate(`/room/${cleaned}`);
  };

  const handleQuickCreatePrivate = async () => {
    if (creatingRoom) return;
    setCreatingRoom(true);
    setToastMsg(null);
    try {
      const { remoteRoomController } = await import(
        '../controllers/RemoteRoomController'
      );
      const code = await remoteRoomController.createRoom(
        getSanitizedNickname(nickname),
        'bidding',
        'private',
        lastLevel,
      );
      navigate(`/room/${code}`);
    } catch (err) {
      setToastMsg(
        err instanceof Error ? err.message : 'Could not create room right now.',
      );
    } finally {
      setCreatingRoom(false);
    }
  };

  const makeRate =
    soloStats.handsPlayed > 0
      ? Math.round((soloStats.contractsMade / soloStats.handsPlayed) * 100)
      : 0;

  return (
    <div
      data-theme={prefs.theme}
      className="hz-table-canvas flex min-h-dvh w-full flex-col overflow-x-hidden"
    >
      {/* Editorial Masthead */}
      <header className="w-full shrink-0 border-b border-[var(--hz-border)]">
        <div className="mx-auto flex h-12 max-w-4xl items-center justify-end px-5">
          <div className="flex items-center gap-3">
            {editingNick ? (
              <input
                type="text"
                autoFocus
                aria-label="Your display name"
                value={nickname}
                maxLength={24}
                onChange={(e) => setNickname(e.target.value)}
                onBlur={() => {
                  setNickname(getSanitizedNickname(nickname));
                  setEditingNick(false);
                }}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' || e.key === 'Escape') {
                    setNickname(getSanitizedNickname(nickname));
                    setEditingNick(false);
                  }
                }}
                className="w-28 rounded-md border border-[var(--hz-border-strong)] bg-[var(--hz-surface)] px-2 py-1 text-xs font-medium text-[var(--hz-text)] outline-none"
              />
            ) : (
              <button
                type="button"
                onClick={() => setEditingNick(true)}
                title="Edit your display name"
                className="max-w-[140px] truncate text-xs font-medium text-[var(--hz-text-secondary)] underline decoration-[var(--hz-border)] underline-offset-4 transition-colors hover:text-[var(--hz-text)] hz-focus-ring rounded"
              >
                {getSanitizedNickname(nickname)}
              </button>
            )}

            <button
              type="button"
              onClick={() =>
                updatePrefs({ theme: prefs.theme === 'dark' ? 'light' : 'dark' })
              }
              aria-label={`Switch to ${prefs.theme === 'dark' ? 'light' : 'dark'} theme`}
              className="inline-flex h-8 w-8 items-center justify-center rounded-full text-[var(--hz-text-secondary)] transition-colors hover:bg-[var(--hz-surface-hover)] hover:text-[var(--hz-text)] hz-focus-ring"
            >
              {prefs.theme === 'dark' ? (
                <Sun className="h-4 w-4" />
              ) : (
                <Moon className="h-4 w-4" />
              )}
            </button>
          </div>
        </div>
      </header>

      {/* Centered Editorial Column */}
      <main className="mx-auto flex min-h-0 w-full max-w-[390px] flex-1 flex-col justify-center px-5 py-4">
        <div className="flex flex-col items-center text-center">
          <div
            aria-hidden="true"
            className="relative mb-3.5 flex h-[86px] w-44 items-center justify-center"
          >
            {HERO_CARDS.map((item, idx) => (
              <div
                key={`${item.suit}-${item.rank}`}
                style={{
                  transform: `translateX(${item.x}px) translateY(${item.y}px) rotate(${item.rotate}deg)`,
                  zIndex: idx + 1,
                }}
                className="absolute"
              >
                <StaticPlayingCard
                  card={{ suit: item.suit, rank: item.rank }}
                  size="sm"
                  fourColorDeck={prefs.fourColorDeck}
                />
              </div>
            ))}
          </div>

          <h1 className="inline-flex items-center justify-center gap-2.5 font-editorial text-5xl font-bold leading-none tracking-tight text-[var(--hz-text)] sm:text-6xl">
            <SuitIcon
              suit="S"
              fourColorDeck={prefs.fourColorDeck}
              surface="ui"
              size={32}
              className="h-8 w-8 sm:h-9 sm:w-9"
            />
            <span>Handz</span>
          </h1>
          <p className="mt-2.5 text-sm leading-snug text-[var(--hz-text-secondary)]">
            Simple bridge, solo or with friends.
          </p>
        </div>

        {/* NYT Pill CTAs */}
        <div className="mt-5 space-y-2">
          <Link
            to="/play?mode=quick"
            data-testid="cta-solo-quick"
            className="inline-flex w-full items-center justify-center gap-2 rounded-full border-[1.5px] border-[var(--hz-border-strong)] bg-[var(--hz-accent)] px-5 py-2.5 text-sm font-semibold text-[var(--hz-accent-text)] transition-opacity hover:opacity-88 hz-focus-ring"
          >
            Quick Play
            <ArrowRight className="h-4 w-4" />
          </Link>

          <PlayLevelSplitButton
            level={lastLevel}
            getPlayHref={(lvl) => `/play?mode=bidding&level=${lvl}`}
            onSelectLevel={setLastLevel}
          />
        </div>

        <hr className="my-4 border-[var(--hz-border)]" />

        {/* Multiplayer Controls */}
        <div className="space-y-2">
          <div className="grid grid-cols-2 gap-2">
            <Link
              to="/lobby"
              data-testid="cta-open-lobby"
              className="inline-flex items-center justify-center gap-1.5 rounded-full border border-[var(--hz-border)] bg-[var(--hz-surface)] px-3 py-2 text-xs font-semibold text-[var(--hz-text)] transition-colors hover:border-[var(--hz-border-strong)] hz-focus-ring"
            >
              <Users className="h-3.5 w-3.5 text-[var(--hz-text-secondary)]" />
              Open Tables
            </Link>

            <button
              type="button"
              onClick={handleQuickCreatePrivate}
              disabled={creatingRoom}
              data-testid="cta-quick-create"
              className="inline-flex items-center justify-center gap-1.5 rounded-full border border-[var(--hz-border)] bg-[var(--hz-surface)] px-3 py-2 text-xs font-semibold text-[var(--hz-text)] transition-colors hover:border-[var(--hz-border-strong)] disabled:opacity-50 hz-focus-ring"
            >
              <Plus className="h-3.5 w-3.5 text-[var(--hz-text-secondary)]" />
              {creatingRoom ? 'Creating…' : 'Private Table'}
            </button>
          </div>

          <form onSubmit={handleJoinByCode} className="flex gap-2">
            <input
              type="text"
              value={joinCode}
              onChange={(e) => setJoinCode(e.target.value.toUpperCase())}
              placeholder="Enter room code"
              maxLength={8}
              aria-label="Room invite code"
              className="min-w-0 flex-1 rounded-full border border-[var(--hz-border)] bg-[var(--hz-surface)] px-4 py-1.5 font-mono text-xs uppercase tracking-wider text-[var(--hz-text)] placeholder:font-sans placeholder:normal-case placeholder:tracking-normal placeholder:text-[var(--hz-text-muted)] focus:border-[var(--hz-border-strong)] focus:outline-none"
            />
            <button
              type="submit"
              className="rounded-full border border-[var(--hz-border-strong)] bg-[var(--hz-surface)] px-4 py-1.5 text-xs font-semibold text-[var(--hz-text)] transition-colors hover:bg-[var(--hz-surface-subtle)] hz-focus-ring"
            >
              Join
            </button>
          </form>
        </div>

        {/* Tutorial & Teaching Hands Links */}
        <div className="mt-4 flex flex-col items-center gap-1 text-center">
          <Link
            to="/tutorial"
            data-testid="cta-tutorial"
            className="inline-flex items-center gap-1.5 text-xs font-medium text-[var(--hz-text-secondary)] underline decoration-[var(--hz-border)] underline-offset-4 transition-colors hover:text-[var(--hz-text)] hover:decoration-[var(--hz-text)] hz-focus-ring rounded px-2 py-1"
          >
            New to Bridge? Try the interactive tutorial
            <ArrowRight className="h-3.5 w-3.5" />
          </Link>
          <button
            type="button"
            onClick={() => setTeachingModalOpen(true)}
            data-testid="cta-teaching-hands"
            className="inline-flex cursor-pointer items-center gap-1.5 text-xs font-medium text-[var(--hz-text-secondary)] underline decoration-[var(--hz-border)] underline-offset-4 transition-colors hover:text-[var(--hz-text)] hover:decoration-[var(--hz-text)] hz-focus-ring rounded px-2 py-1"
          >
            <BookOpen className="h-3.5 w-3.5" />
            Lesson Hands &amp; Import from BBO
          </button>
        </div>

        {/* Quiet Solo Stats Line */}
        {soloStats.handsPlayed > 0 && (
          <div
            aria-label="Your solo session statistics"
            data-testid="solo-stats-strip"
            className="mt-3 flex flex-wrap items-center justify-center gap-2 text-xs tabular-nums text-[var(--hz-text-muted)]"
          >
            <span>{soloStats.handsPlayed} hands</span>
            <span>·</span>
            <span>{makeRate}% made</span>
            <span>·</span>
            <span
              className={
                soloStats.totalPoints >= 0
                  ? 'font-medium text-[var(--hz-highlight)]'
                  : 'font-medium text-[var(--hz-danger)]'
              }
            >
              {soloStats.totalPoints >= 0
                ? `+${soloStats.totalPoints}`
                : soloStats.totalPoints}{' '}
              pts
            </span>
            <span>·</span>
            {confirmingReset ? (
              <span className="inline-flex items-center gap-1.5">
                <button
                  type="button"
                  data-testid="confirm-reset-solo-stats"
                  onClick={() => {
                    resetSoloStats();
                    setConfirmingReset(false);
                  }}
                  className="rounded font-semibold text-[var(--hz-danger)] underline underline-offset-2 transition-opacity hover:opacity-80 hz-focus-ring"
                >
                  Confirm
                </button>
                <button
                  type="button"
                  data-testid="cancel-reset-solo-stats"
                  onClick={() => setConfirmingReset(false)}
                  className="rounded text-[var(--hz-text-muted)] transition-colors hover:text-[var(--hz-text)] hz-focus-ring"
                >
                  Cancel
                </button>
              </span>
            ) : (
              <button
                type="button"
                data-testid="reset-solo-stats"
                onClick={() => setConfirmingReset(true)}
                aria-label="Reset solo statistics"
                className="rounded text-[var(--hz-text-muted)] underline decoration-[var(--hz-border)] underline-offset-2 transition-colors hover:text-[var(--hz-text)] hover:decoration-[var(--hz-text)] hz-focus-ring"
              >
                Reset
              </button>
            )}
          </div>
        )}
      </main>

      <TeachingHandsModal
        open={teachingModalOpen}
        fourColorDeck={prefs.fourColorDeck}
        initialLevelFilter={lastLevel}
        onPlayTeachingHand={handlePlayTeachingHand}
        onPlayCustomDeal={handlePlayCustomDeal}
        onClose={() => setTeachingModalOpen(false)}
      />

      <Toast
        message={toastMsg}
        tone="warning"
        onDismiss={() => setToastMsg(null)}
      />
    </div>
  );
}
