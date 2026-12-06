import { useEffect, useMemo, useState, useSyncExternalStore, type FormEvent } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import {
  ArrowLeft,
  ArrowRight,
  Lock,
  Moon,
  Plus,
  RefreshCw,
  Sun,
} from 'lucide-react';
import {
  HANDZ_LEVELS,
  LEVEL_CONFIGS,
  type GameMode,
  type HandzLevel,
  type RoomVisibility,
} from '@handz/shared';
import { Toast } from '../components/common/Toast';
import { remoteRoomController } from '../controllers/RemoteRoomController';
import { getSanitizedNickname, useAppStore } from '../store/useAppStore';

type LobbyFilter = 'all' | 'open' | 'bidding' | 'quick';

const LOBBY_FILTERS: ReadonlyArray<{ id: LobbyFilter; label: string }> = [
  { id: 'all', label: 'All' },
  { id: 'open', label: 'Open Seats' },
  { id: 'bidding', label: 'Bidding' },
  { id: 'quick', label: 'Quick Play' },
];

export function OpenLobbyPage() {
  const navigate = useNavigate();
  const nickname = useAppStore((s) => s.nickname);
  const setNickname = useAppStore((s) => s.setNickname);
  const lastLevel = useAppStore((s) => s.lastLevel);
  const setLastLevel = useAppStore((s) => s.setLastLevel);
  const prefs = useAppStore((s) => s.prefs);
  const updatePrefs = useAppStore((s) => s.updatePrefs);

  const remote = useSyncExternalStore(
    remoteRoomController.subscribe,
    remoteRoomController.getSnapshot,
  );

  const [visibility, setVisibility] = useState<RoomVisibility>('public');
  const [mode, setMode] = useState<GameMode>('bidding');
  const [filter, setFilter] = useState<LobbyFilter>('all');
  const [joinCode, setJoinCode] = useState('');
  const [creating, setCreating] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const [localError, setLocalError] = useState<string | null>(null);

  useEffect(() => {
    remoteRoomController.subscribeLobby();
    void remoteRoomController.fetchLobbyRoomsHttp();
    return () => {
      remoteRoomController.unsubscribeLobby();
    };
  }, []);

  const filteredRooms = useMemo(() => {
    return remote.lobbyRooms.filter((room) => {
      if (filter === 'open') {
        return room.openSeats > 0 && !room.seatsLocked;
      }
      if (filter === 'bidding') {
        return room.mode === 'bidding';
      }
      if (filter === 'quick') {
        return room.mode === 'quick';
      }
      return true;
    });
  }, [remote.lobbyRooms, filter]);

  const handleRefresh = async () => {
    setRefreshing(true);
    await remoteRoomController.fetchLobbyRoomsHttp();
    setRefreshing(false);
  };

  const handleCreateRoom = async (e: FormEvent) => {
    e.preventDefault();
    if (creating) return;
    const cleanNick = getSanitizedNickname(nickname);
    setNickname(cleanNick);
    setCreating(true);
    setLocalError(null);
    try {
      const code = await remoteRoomController.createRoom(
        cleanNick,
        mode,
        visibility,
        mode === 'bidding' ? lastLevel : undefined,
      );
      navigate(`/room/${code}`);
    } catch (err) {
      setLocalError(
        err instanceof Error ? err.message : 'Unable to create table.',
      );
    } finally {
      setCreating(false);
    }
  };

  const handleJoinCode = (e: FormEvent) => {
    e.preventDefault();
    const cleaned = joinCode.trim().toUpperCase().replace(/[^A-Z0-9]/g, '');
    if (cleaned.length < 4) {
      setLocalError('Please enter a valid invite code (4–8 characters).');
      return;
    }
    navigate(`/room/${cleaned}`);
  };

  const isConnected = remote.connectionStatus === 'connected';
  const toastMessage = localError ?? remote.errorToast?.message ?? remote.kickedReason;

  return (
    <div
      data-theme={prefs.theme}
      className="hz-table-canvas flex min-h-dvh w-full flex-col overflow-x-hidden"
    >
      {/* Editorial Header */}
      <header className="w-full border-b border-[var(--hz-border)]">
        <div className="mx-auto flex h-13 max-w-4xl items-center justify-between gap-3 px-4 sm:px-6">
          <div className="flex items-center gap-3">
            <Link
              to="/"
              aria-label="Back to home"
              className="inline-flex h-8 w-8 items-center justify-center rounded-full text-[var(--hz-text-secondary)] transition-colors hover:bg-[var(--hz-surface-hover)] hover:text-[var(--hz-text)] hz-focus-ring"
            >
              <ArrowLeft className="h-4 w-4" />
            </Link>
            <h1 className="font-editorial text-xl font-bold text-[var(--hz-text)]">
              Open Tables
            </h1>
          </div>

          <div className="flex items-center gap-2.5">
            <span
              data-testid="lobby-connection-status"
              className="inline-flex items-center gap-1.5 text-xs text-[var(--hz-text-muted)]"
            >
              <span
                className={`h-1.5 w-1.5 rounded-full ${
                  isConnected ? 'bg-[var(--hz-highlight)]' : 'bg-[var(--hz-text-muted)]'
                }`}
              />
              <span className="capitalize">
                {isConnected ? 'Live' : remote.connectionStatus}
              </span>
            </span>

            <button
              type="button"
              onClick={() =>
                updatePrefs({ theme: prefs.theme === 'dark' ? 'light' : 'dark' })
              }
              aria-label="Toggle theme"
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

      {/* Main Layout */}
      <main className="mx-auto grid w-full max-w-4xl flex-1 gap-8 px-4 py-7 sm:px-6 lg:grid-cols-[minmax(0,1fr)_300px]">
        {/* Left: Live Public Tables */}
        <section className="flex flex-col">
          <div className="mb-2.5 flex items-center justify-between gap-2">
            <h2 className="text-xs font-semibold uppercase tracking-wider text-[var(--hz-text-muted)]">
              Public Tables ({filteredRooms.length})
            </h2>
            <button
              type="button"
              onClick={handleRefresh}
              disabled={refreshing}
              aria-label="Refresh open tables"
              className="inline-flex items-center gap-1.5 rounded-full px-2.5 py-1 text-xs font-medium text-[var(--hz-text-secondary)] transition-colors hover:bg-[var(--hz-surface-hover)] hover:text-[var(--hz-text)] hz-focus-ring"
            >
              <RefreshCw
                className={`h-3.5 w-3.5 ${refreshing ? 'animate-spin' : ''}`}
              />
              Refresh
            </button>
          </div>

          {/* Compact Filter Pills */}
          <div
            role="group"
            aria-label="Filter public tables"
            data-testid="lobby-filter-pills"
            className="mb-3 flex flex-wrap items-center gap-1.5"
          >
            {LOBBY_FILTERS.map((item) => {
              const active = filter === item.id;
              return (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => setFilter(item.id)}
                  aria-pressed={active}
                  data-testid={`lobby-filter-${item.id}`}
                  className={`rounded-full border px-3 py-1 text-xs font-semibold transition-colors hz-focus-ring ${
                    active
                      ? 'border-[var(--hz-border-strong)] bg-[var(--hz-accent)] text-[var(--hz-accent-text)]'
                      : 'border-[var(--hz-border)] bg-[var(--hz-surface)] text-[var(--hz-text-secondary)] hover:border-[var(--hz-border-strong)] hover:text-[var(--hz-text)]'
                  }`}
                >
                  {item.label}
                </button>
              );
            })}
          </div>

          {remote.lobbyRooms.length === 0 ? (
            <div
              data-testid="empty-lobby"
              className="flex flex-1 flex-col items-center justify-center rounded-xl border border-dashed border-[var(--hz-border)] bg-[var(--hz-surface)] px-6 py-14 text-center"
            >
              <p className="font-editorial text-lg font-semibold text-[var(--hz-text)]">
                No public tables open
              </p>
              <p className="mt-1 text-xs text-[var(--hz-text-muted)]">
                Create a table or start a solo game right away.
              </p>
              <Link
                to="/play?mode=quick"
                className="mt-4 inline-flex items-center gap-1.5 rounded-full border-[1.5px] border-[var(--hz-border-strong)] bg-[var(--hz-surface)] px-4 py-2 text-xs font-semibold text-[var(--hz-text)] transition-colors hover:bg-[var(--hz-surface-subtle)] hz-focus-ring"
              >
                Play Solo
                <ArrowRight className="h-3.5 w-3.5" />
              </Link>
            </div>
          ) : filteredRooms.length === 0 ? (
            <div
              data-testid="empty-filtered-lobby"
              className="flex flex-1 flex-col items-center justify-center rounded-xl border border-dashed border-[var(--hz-border)] bg-[var(--hz-surface)] px-6 py-12 text-center"
            >
              <p className="font-editorial text-base font-semibold text-[var(--hz-text)]">
                No tables match this filter
              </p>
              <button
                type="button"
                onClick={() => setFilter('all')}
                className="mt-3 rounded-full border border-[var(--hz-border-strong)] bg-[var(--hz-surface)] px-3.5 py-1.5 text-xs font-semibold text-[var(--hz-text)] transition-colors hover:bg-[var(--hz-surface-subtle)] hz-focus-ring"
              >
                Show all ({remote.lobbyRooms.length})
              </button>
            </div>
          ) : (
            <ul
              data-testid="open-tables-list"
              className="divide-y divide-[var(--hz-border)] overflow-hidden rounded-xl border border-[var(--hz-border)] bg-[var(--hz-surface)]"
            >
              {filteredRooms.map((room) => (
                <li
                  key={room.code}
                  data-testid={`lobby-room-${room.code}`}
                  className="flex items-center justify-between gap-3 px-4 py-3.5"
                >
                  <div className="min-w-0">
                    <div className="flex items-center gap-2">
                      <span className="truncate text-sm font-semibold text-[var(--hz-text)]">
                        {room.hostNickname}’s Table
                      </span>
                      <span className="font-mono text-xs text-[var(--hz-text-muted)]">
                        {room.code}
                      </span>
                      {room.seatsLocked && (
                        <Lock className="h-3 w-3 text-[var(--hz-text-muted)]" />
                      )}
                    </div>

                    <div className="mt-0.5 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs tabular-nums text-[var(--hz-text-secondary)]">
                      <span>
                        {room.mode === 'bidding'
                          ? LEVEL_CONFIGS[room.level].auctionKind === 'none'
                            ? `Lvl ${room.level} · ${LEVEL_CONFIGS[room.level].title}`
                            : `Bidding · Lvl ${room.level}`
                          : 'Quick Play'}
                      </span>
                      <span>·</span>
                      <span>{room.humanCount}/4 players</span>
                      <span>·</span>
                      <span>{room.status === 'waiting' ? 'Waiting' : 'Playing'}</span>
                    </div>
                  </div>

                  <button
                    type="button"
                    onClick={() => navigate(`/room/${room.code}`)}
                    data-testid={`join-room-${room.code}`}
                    className="inline-flex shrink-0 items-center gap-1 rounded-full bg-[var(--hz-accent)] px-4 py-1.5 text-xs font-semibold text-[var(--hz-accent-text)] transition-opacity hover:opacity-88 hz-focus-ring"
                  >
                    Join
                  </button>
                </li>
              ))}
            </ul>
          )}
        </section>

        {/* Right: Create & Join */}
        <aside className="flex flex-col gap-5">
          <form
            onSubmit={handleCreateRoom}
            data-testid="create-table-form"
            className="rounded-xl border border-[var(--hz-border)] bg-[var(--hz-surface)] p-4"
          >
            <h2 className="font-editorial text-lg font-bold text-[var(--hz-text)]">
              New Table
            </h2>

            <div className="mt-3.5">
              <label
                htmlFor="lobby-nickname"
                className="mb-1 block text-xs font-medium text-[var(--hz-text-secondary)]"
              >
                Display name
              </label>
              <input
                id="lobby-nickname"
                type="text"
                value={nickname}
                maxLength={24}
                onChange={(e) => setNickname(e.target.value)}
                placeholder="Player"
                className="w-full rounded-lg border border-[var(--hz-border)] bg-[var(--hz-bg)] px-3 py-2 text-sm text-[var(--hz-text)] placeholder:text-[var(--hz-text-muted)] focus:border-[var(--hz-border-strong)] focus:outline-none"
              />
            </div>

            <div className="mt-3.5">
              <span className="mb-1 block text-xs font-medium text-[var(--hz-text-secondary)]">
                Visibility
              </span>
              <div className="grid grid-cols-2 gap-1.5">
                <button
                  type="button"
                  onClick={() => setVisibility('public')}
                  data-testid="visibility-public"
                  aria-pressed={visibility === 'public'}
                  className={`rounded-full border px-3 py-1.5 text-xs font-semibold transition-colors hz-focus-ring ${
                    visibility === 'public'
                      ? 'border-[var(--hz-border-strong)] bg-[var(--hz-accent)] text-[var(--hz-accent-text)]'
                      : 'border-[var(--hz-border)] text-[var(--hz-text-secondary)] hover:border-[var(--hz-border-strong)]'
                  }`}
                >
                  Public
                </button>
                <button
                  type="button"
                  onClick={() => setVisibility('private')}
                  data-testid="visibility-private"
                  aria-pressed={visibility === 'private'}
                  className={`rounded-full border px-3 py-1.5 text-xs font-semibold transition-colors hz-focus-ring ${
                    visibility === 'private'
                      ? 'border-[var(--hz-border-strong)] bg-[var(--hz-accent)] text-[var(--hz-accent-text)]'
                      : 'border-[var(--hz-border)] text-[var(--hz-text-secondary)] hover:border-[var(--hz-border-strong)]'
                  }`}
                >
                  Private
                </button>
              </div>
            </div>

            <div className="mt-3.5">
              <span className="mb-1 block text-xs font-medium text-[var(--hz-text-secondary)]">
                Mode
              </span>
              <div className="grid grid-cols-2 gap-1.5">
                <button
                  type="button"
                  onClick={() => setMode('bidding')}
                  data-testid="mode-bidding"
                  aria-pressed={mode === 'bidding'}
                  className={`rounded-full border px-3 py-1.5 text-xs font-semibold transition-colors hz-focus-ring ${
                    mode === 'bidding'
                      ? 'border-[var(--hz-border-strong)] bg-[var(--hz-accent)] text-[var(--hz-accent-text)]'
                      : 'border-[var(--hz-border)] text-[var(--hz-text-secondary)] hover:border-[var(--hz-border-strong)]'
                  }`}
                >
                  Bidding
                </button>
                <button
                  type="button"
                  onClick={() => setMode('quick')}
                  data-testid="mode-quick"
                  aria-pressed={mode === 'quick'}
                  className={`rounded-full border px-3 py-1.5 text-xs font-semibold transition-colors hz-focus-ring ${
                    mode === 'quick'
                      ? 'border-[var(--hz-border-strong)] bg-[var(--hz-accent)] text-[var(--hz-accent-text)]'
                      : 'border-[var(--hz-border)] text-[var(--hz-text-secondary)] hover:border-[var(--hz-border-strong)]'
                  }`}
                >
                  Quick Play
                </button>
              </div>
            </div>

            {mode === 'bidding' && (
              <div className="mt-3.5">
                <label
                  htmlFor="create-table-level"
                  className="mb-1 block text-xs font-medium text-[var(--hz-text-secondary)]"
                >
                  Handz Level
                </label>
                <select
                  id="create-table-level"
                  data-testid="create-table-level"
                  value={String(lastLevel)}
                  onChange={(e) => setLastLevel(Number(e.target.value) as HandzLevel)}
                  className="w-full cursor-pointer rounded-lg border border-[var(--hz-border)] bg-[var(--hz-bg)] px-3 py-2 text-xs font-medium text-[var(--hz-text)] focus:border-[var(--hz-border-strong)] focus:outline-none hz-focus-ring"
                >
                  {HANDZ_LEVELS.map((lvl) => (
                    <option key={lvl} value={String(lvl)}>
                      Lvl {lvl} · {LEVEL_CONFIGS[lvl].title}
                    </option>
                  ))}
                </select>
                <p className="mt-1 text-[11px] leading-snug text-[var(--hz-text-muted)]">
                  {LEVEL_CONFIGS[lastLevel].tagline}
                </p>
              </div>
            )}

            <button
              type="submit"
              disabled={creating}
              data-testid="submit-create-table"
              className="mt-4 inline-flex w-full items-center justify-center gap-1.5 rounded-full border-[1.5px] border-[var(--hz-border-strong)] bg-[var(--hz-accent)] px-4 py-2.5 text-sm font-semibold text-[var(--hz-accent-text)] transition-opacity hover:opacity-88 disabled:opacity-50 hz-focus-ring"
            >
              <Plus className="h-4 w-4" />
              {creating ? 'Creating…' : 'Create Table'}
            </button>
          </form>

          <form
            onSubmit={handleJoinCode}
            data-testid="join-by-code-form"
            className="rounded-xl border border-[var(--hz-border)] bg-[var(--hz-surface)] p-4"
          >
            <h2 className="font-editorial text-base font-bold text-[var(--hz-text)]">
              Join by Code
            </h2>
            <div className="mt-2.5 flex gap-2">
              <input
                type="text"
                value={joinCode}
                onChange={(e) => setJoinCode(e.target.value.toUpperCase())}
                placeholder="K7MX9P"
                maxLength={8}
                aria-label="Invite code"
                className="min-w-0 flex-1 rounded-full border border-[var(--hz-border)] bg-[var(--hz-bg)] px-3.5 py-2 font-mono text-xs uppercase tracking-wider text-[var(--hz-text)] placeholder:font-sans placeholder:normal-case placeholder:tracking-normal placeholder:text-[var(--hz-text-muted)] focus:border-[var(--hz-border-strong)] focus:outline-none"
              />
              <button
                type="submit"
                className="rounded-full border border-[var(--hz-border-strong)] bg-[var(--hz-surface)] px-4 py-2 text-xs font-semibold text-[var(--hz-text)] transition-colors hover:bg-[var(--hz-surface-subtle)] hz-focus-ring"
              >
                Join
              </button>
            </div>
          </form>
        </aside>
      </main>

      <Toast
        message={toastMessage}
        tone="error"
        onDismiss={() => {
          setLocalError(null);
          remoteRoomController.clearErrorToast();
          remoteRoomController.clearKicked();
        }}
      />
    </div>
  );
}
