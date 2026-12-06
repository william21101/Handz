import { useState } from 'react';
import {
  ArrowLeft,
  Bot,
  Check,
  Copy,
  Crown,
  Lock,
  Moon,
  Play,
  Sun,
  Unlock,
  UserMinus,
} from 'lucide-react';
import {
  HANDZ_LEVELS,
  LEVEL_CONFIGS,
  type HandzLevel,
  type RoomSnapshot,
  type Seat,
  type SeatInfo,
} from '@handz/shared';
import { Toast } from '../components/common/Toast';
import { SEAT_FULL_NAMES } from '../components/table/tableUtils';
import { remoteRoomController } from '../controllers/RemoteRoomController';
import type { ConnectionStatus, ControllerToast } from '../controllers/types';
import { useAppStore } from '../store/useAppStore';

export interface RoomLobbyPageProps {
  room: RoomSnapshot;
  connectionStatus: ConnectionStatus;
  errorToast: ControllerToast | null;
  onLeave: () => void;
}

interface CompassSeatCardProps {
  seat: Seat;
  info: SeatInfo;
  partnershipLabel: string;
  isHostViewer: boolean;
  isHostSeat: boolean;
  isYourSeat: boolean;
  seatsLocked: boolean;
  onTakeSeat: (seat: Seat) => void;
  onLeaveSeat: () => void;
  onSetSeatBot: (seat: Seat, enabled: boolean) => void;
  onKickPlayer: (playerId: string) => void;
}

function CompassSeatCard({
  seat,
  info,
  partnershipLabel,
  isHostViewer,
  isHostSeat,
  isYourSeat,
  seatsLocked,
  onTakeSeat,
  onLeaveSeat,
  onSetSeatBot,
  onKickPlayer,
}: CompassSeatCardProps) {
  return (
    <div
      data-testid={`lobby-seat-${seat}`}
      className={`flex flex-col justify-between rounded-xl border p-3.5 transition-colors ${
        isYourSeat
          ? 'border-[1.5px] border-[var(--hz-highlight)] bg-[var(--hz-surface)] shadow-[var(--hz-card-shadow)]'
          : 'border-[var(--hz-border)] bg-[var(--hz-surface)]'
      }`}
    >
      <div>
        <div className="flex items-center justify-between text-xs">
          <span className="font-semibold text-[var(--hz-text)]">
            {SEAT_FULL_NAMES[seat]}
          </span>
          <span className="text-[11px] text-[var(--hz-text-muted)]">
            {partnershipLabel}
          </span>
        </div>

        <div className="mt-1.5 flex items-center gap-1.5 text-xs">
          {info.type === 'human' && (
            <>
              <span
                role="img"
                aria-label={info.connected ? 'Connected' : 'Disconnected'}
                className={`h-1.5 w-1.5 shrink-0 rounded-full ${
                  info.connected ? 'bg-[var(--hz-highlight)]' : 'bg-[var(--hz-danger)]'
                }`}
              />
              <span className="truncate font-medium text-[var(--hz-text)]">
                {info.nickname ?? 'Player'}
              </span>
              {!info.connected && (
                <span
                  data-testid={`seat-offline-${seat}`}
                  className="shrink-0 rounded-full bg-[var(--hz-danger-soft)] px-1.5 py-0.5 text-[10px] font-semibold text-[var(--hz-danger)]"
                >
                  Offline
                </span>
              )}
              {isYourSeat && (
                <span className="text-[11px] font-semibold text-[var(--hz-highlight)]">
                  (You)
                </span>
              )}
              {isHostSeat && (
                <Crown
                  aria-label="Room host"
                  className="h-3 w-3 shrink-0 text-[var(--hz-text-secondary)]"
                />
              )}
            </>
          )}

          {info.type === 'bot' && (
            <span className="inline-flex items-center gap-1 text-[var(--hz-text-secondary)]">
              <Bot className="h-3.5 w-3.5" />
              {info.nickname ?? `${SEAT_FULL_NAMES[seat]} Bot`}
            </span>
          )}

          {info.type === 'open' && (
            <span className="text-[var(--hz-text-muted)]">Open</span>
          )}
        </div>
      </div>

      <div className="mt-3 flex flex-wrap items-center gap-1.5">
        {isYourSeat && (
          <button
            type="button"
            onClick={onLeaveSeat}
            data-testid={`stand-seat-${seat}`}
            className="flex-1 rounded-full border border-[var(--hz-border-strong)] px-2.5 py-1.5 text-xs font-semibold text-[var(--hz-text)] transition-colors hover:bg-[var(--hz-surface-subtle)] hz-focus-ring"
          >
            Stand
          </button>
        )}

        {(info.type === 'open' || (info.type === 'bot' && !isYourSeat)) &&
          (!seatsLocked || isHostViewer) && (
            <button
              type="button"
              onClick={() => onTakeSeat(seat)}
              data-testid={`sit-seat-${seat}`}
              className="flex-1 rounded-full bg-[var(--hz-accent)] px-2.5 py-1.5 text-xs font-semibold text-[var(--hz-accent-text)] transition-opacity hover:opacity-88 hz-focus-ring"
            >
              Sit
            </button>
          )}

        {isHostViewer && info.type === 'open' && (
          <button
            type="button"
            onClick={() => onSetSeatBot(seat, true)}
            data-testid={`bot-seat-${seat}`}
            className="rounded-full border border-[var(--hz-border)] px-2.5 py-1.5 text-xs font-medium text-[var(--hz-text-secondary)] transition-colors hover:border-[var(--hz-border-strong)] hover:text-[var(--hz-text)] hz-focus-ring"
          >
            Bot
          </button>
        )}

        {isHostViewer && info.type === 'bot' && (
          <button
            type="button"
            onClick={() => onSetSeatBot(seat, false)}
            data-testid={`clear-bot-${seat}`}
            className="rounded-full border border-[var(--hz-border)] px-2.5 py-1.5 text-xs font-medium text-[var(--hz-text-secondary)] transition-colors hover:border-[var(--hz-border-strong)] hover:text-[var(--hz-text)] hz-focus-ring"
          >
            Remove Bot
          </button>
        )}

        {isHostViewer &&
          info.type === 'human' &&
          !isYourSeat &&
          info.playerId && (
            <button
              type="button"
              onClick={() => onKickPlayer(info.playerId!)}
              data-testid={`kick-seat-${seat}`}
              className="rounded-full px-2.5 py-1.5 text-xs font-medium text-[var(--hz-danger)] transition-colors hover:bg-[var(--hz-danger-soft)] hz-focus-ring"
            >
              Kick
            </button>
          )}
      </div>
    </div>
  );
}

export function RoomLobbyPage({
  room,
  connectionStatus,
  errorToast,
  onLeave,
}: RoomLobbyPageProps) {
  const prefs = useAppStore((s) => s.prefs);
  const updatePrefs = useAppStore((s) => s.updatePrefs);
  const [copied, setCopied] = useState(false);

  const isHost = room.hostId === room.yourPlayerId;
  const hostMember = room.members.find((m) => m.playerId === room.hostId);
  const isConnected = connectionStatus === 'connected';

  const handleCopyInvite = async () => {
    const inviteUrl = `${window.location.origin}/room/${room.code}`;
    try {
      if (navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(inviteUrl);
      }
    } catch {
      // ignore clipboard errors
    }
    setCopied(true);
    window.setTimeout(() => setCopied(false), 2000);
  };

  return (
    <div
      data-theme={prefs.theme}
      data-testid="room-lobby-page"
      className="hz-table-canvas flex min-h-dvh w-full flex-col overflow-x-hidden"
    >
      {/* Editorial Header */}
      <header className="w-full border-b border-[var(--hz-border)]">
        <div className="mx-auto flex h-13 max-w-4xl items-center justify-between gap-2 px-4 sm:px-6">
          <div className="flex items-center gap-2.5">
            <button
              type="button"
              onClick={onLeave}
              aria-label="Leave table"
              className="inline-flex h-8 w-8 items-center justify-center rounded-full text-[var(--hz-text-secondary)] transition-colors hover:bg-[var(--hz-surface-hover)] hover:text-[var(--hz-text)] hz-focus-ring"
            >
              <ArrowLeft className="h-4 w-4" />
            </button>

            <span
              data-testid="room-code-badge"
              className="font-mono text-sm font-bold tracking-widest text-[var(--hz-text)]"
            >
              {room.code}
            </span>

            <span
              data-testid="room-visibility-badge"
              className="text-xs capitalize text-[var(--hz-text-muted)]"
            >
              · {room.visibility}
            </span>
          </div>

          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={handleCopyInvite}
              data-testid="copy-invite-link"
              className="inline-flex items-center gap-1.5 rounded-full border border-[var(--hz-border-strong)] bg-[var(--hz-surface)] px-3.5 py-1.5 text-xs font-semibold text-[var(--hz-text)] transition-colors hover:bg-[var(--hz-surface-subtle)] hz-focus-ring"
            >
              {copied ? (
                <>
                  <Check className="h-3.5 w-3.5 text-[var(--hz-highlight)]" />
                  Copied
                </>
              ) : (
                <>
                  <Copy className="h-3.5 w-3.5 text-[var(--hz-text-secondary)]" />
                  Copy Link
                </>
              )}
            </button>

            <span className="hidden items-center gap-1.5 px-1 text-xs text-[var(--hz-text-muted)] sm:inline-flex">
              <span
                aria-hidden="true"
                className={`h-1.5 w-1.5 rounded-full ${
                  isConnected ? 'bg-[var(--hz-highlight)]' : 'bg-[var(--hz-text-muted)]'
                }`}
              />
              {isConnected ? 'Connected' : connectionStatus}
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

      {/* Main Content */}
      <main className="mx-auto grid w-full max-w-4xl flex-1 gap-8 px-4 py-7 sm:px-6 lg:grid-cols-[minmax(0,1fr)_280px]">
        {/* Left: 4-Seat Compass */}
        <section className="flex flex-col justify-center">
          <div className="mb-4 flex flex-wrap items-center justify-between gap-2">
            <div>
              <h1 className="font-editorial text-2xl font-bold text-[var(--hz-text)]">
                Choose a Seat
              </h1>
              <p className="text-xs text-[var(--hz-text-muted)]">
                Empty seats fill with bots when the game starts.
              </p>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              {room.sessionScore && room.sessionScore.handsPlayed > 0 && (
                <div
                  data-testid="lobby-session-score"
                  aria-label="Running session score"
                  className="inline-flex items-center gap-1.5 rounded-full border border-[var(--hz-border)] bg-[var(--hz-surface)] px-3 py-1 text-xs tabular-nums text-[var(--hz-text-secondary)]"
                >
                  <span className="font-semibold text-[var(--hz-text)]">
                    NS {room.sessionScore.ns}
                  </span>
                  <span className="text-[var(--hz-text-muted)]">·</span>
                  <span className="font-semibold text-[var(--hz-text)]">
                    EW {room.sessionScore.ew}
                  </span>
                  <span className="text-[var(--hz-text-muted)]">·</span>
                  <span className="text-[var(--hz-text-muted)]">
                    {room.sessionScore.handsPlayed}{' '}
                    {room.sessionScore.handsPlayed === 1 ? 'hand' : 'hands'}
                  </span>
                </div>
              )}
              {room.seatsLocked && (
                <span className="inline-flex items-center gap-1 text-xs font-semibold text-[var(--hz-highlight)]">
                  <Lock className="h-3 w-3" />
                  Locked
                </span>
              )}
            </div>
          </div>

          <div className="mx-auto grid w-full max-w-xl grid-cols-1 gap-3 sm:grid-cols-3 sm:grid-rows-3 sm:items-center">
            <div className="sm:col-start-2 sm:row-start-1">
              <CompassSeatCard
                seat="N"
                info={room.seats.N}
                partnershipLabel="N–S"
                isHostViewer={isHost}
                isHostSeat={room.seats.N.playerId === room.hostId}
                isYourSeat={room.yourSeat === 'N'}
                seatsLocked={room.seatsLocked}
                onTakeSeat={remoteRoomController.takeSeat}
                onLeaveSeat={remoteRoomController.leaveSeat}
                onSetSeatBot={remoteRoomController.setSeatBot}
                onKickPlayer={remoteRoomController.kickPlayer}
              />
            </div>

            <div className="sm:col-start-1 sm:row-start-2">
              <CompassSeatCard
                seat="W"
                info={room.seats.W}
                partnershipLabel="E–W"
                isHostViewer={isHost}
                isHostSeat={room.seats.W.playerId === room.hostId}
                isYourSeat={room.yourSeat === 'W'}
                seatsLocked={room.seatsLocked}
                onTakeSeat={remoteRoomController.takeSeat}
                onLeaveSeat={remoteRoomController.leaveSeat}
                onSetSeatBot={remoteRoomController.setSeatBot}
                onKickPlayer={remoteRoomController.kickPlayer}
              />
            </div>

            <div className="hidden sm:col-start-2 sm:row-start-2 sm:flex sm:flex-col sm:items-center sm:justify-center sm:text-center">
              <span className="font-mono text-xs font-semibold tracking-widest text-[var(--hz-text-muted)]">
                {room.code}
              </span>
              <span
                data-testid="compass-mode-level"
                className="mt-0.5 text-[11px] font-medium text-[var(--hz-text-secondary)]"
              >
                {room.mode === 'bidding'
                  ? LEVEL_CONFIGS[room.level].auctionKind === 'none'
                    ? `Lvl ${room.level} · ${LEVEL_CONFIGS[room.level].title}`
                    : `Bidding · Lvl ${room.level}`
                  : 'Quick Play'}
              </span>
              {room.mode === 'bidding' &&
                LEVEL_CONFIGS[room.level].auctionKind !== 'none' && (
                  <span className="mt-0.5 text-[10px] text-[var(--hz-text-muted)]">
                    {LEVEL_CONFIGS[room.level].title}
                  </span>
                )}
            </div>

            <div className="sm:col-start-3 sm:row-start-2">
              <CompassSeatCard
                seat="E"
                info={room.seats.E}
                partnershipLabel="E–W"
                isHostViewer={isHost}
                isHostSeat={room.seats.E.playerId === room.hostId}
                isYourSeat={room.yourSeat === 'E'}
                seatsLocked={room.seatsLocked}
                onTakeSeat={remoteRoomController.takeSeat}
                onLeaveSeat={remoteRoomController.leaveSeat}
                onSetSeatBot={remoteRoomController.setSeatBot}
                onKickPlayer={remoteRoomController.kickPlayer}
              />
            </div>

            <div className="sm:col-start-2 sm:row-start-3">
              <CompassSeatCard
                seat="S"
                info={room.seats.S}
                partnershipLabel="N–S"
                isHostViewer={isHost}
                isHostSeat={room.seats.S.playerId === room.hostId}
                isYourSeat={room.yourSeat === 'S'}
                seatsLocked={room.seatsLocked}
                onTakeSeat={remoteRoomController.takeSeat}
                onLeaveSeat={remoteRoomController.leaveSeat}
                onSetSeatBot={remoteRoomController.setSeatBot}
                onKickPlayer={remoteRoomController.kickPlayer}
              />
            </div>
          </div>
        </section>

        {/* Right: Settings & Members */}
        <aside className="flex flex-col gap-5">
          <section className="rounded-xl border border-[var(--hz-border)] bg-[var(--hz-surface)] p-4">
            <h2 className="text-xs font-semibold uppercase tracking-wider text-[var(--hz-text-muted)]">
              Settings
            </h2>

            <div className="mt-3 space-y-3">
              <div className="grid grid-cols-2 gap-1.5">
                {(['bidding', 'quick'] as const).map((m) => (
                  <button
                    key={m}
                    type="button"
                    disabled={!isHost}
                    onClick={() =>
                      remoteRoomController.updateRoomSettings({ mode: m })
                    }
                    className={`rounded-full border px-2.5 py-1.5 text-xs font-semibold transition-colors disabled:cursor-default hz-focus-ring ${
                      room.mode === m
                        ? 'border-[var(--hz-border-strong)] bg-[var(--hz-accent)] text-[var(--hz-accent-text)]'
                        : 'border-[var(--hz-border)] text-[var(--hz-text-secondary)] hover:border-[var(--hz-border-strong)] disabled:opacity-60'
                    }`}
                  >
                    {m === 'bidding' ? 'Bidding' : 'Quick Play'}
                  </button>
                ))}
              </div>

              {room.mode === 'bidding' && (
                <div>
                  <label
                    htmlFor="room-lobby-level"
                    className="mb-1 block text-[11px] font-medium text-[var(--hz-text-secondary)]"
                  >
                    Handz Level
                  </label>
                  <select
                    id="room-lobby-level"
                    data-testid="room-level-selector"
                    disabled={!isHost}
                    value={String(room.level)}
                    onChange={(e) =>
                      remoteRoomController.updateRoomSettings({
                        level: Number(e.target.value) as HandzLevel,
                      })
                    }
                    className="w-full cursor-pointer rounded-lg border border-[var(--hz-border)] bg-[var(--hz-bg)] px-2.5 py-1.5 text-xs font-medium text-[var(--hz-text)] focus:border-[var(--hz-border-strong)] focus:outline-none disabled:cursor-default disabled:opacity-75 hz-focus-ring"
                  >
                    {HANDZ_LEVELS.map((lvl) => (
                      <option key={lvl} value={String(lvl)}>
                        Lvl {lvl} · {LEVEL_CONFIGS[lvl].title}
                      </option>
                    ))}
                  </select>
                  <p
                    data-testid="room-level-tagline"
                    className="mt-1 text-[11px] leading-snug text-[var(--hz-text-muted)]"
                  >
                    {LEVEL_CONFIGS[room.level].tagline}
                  </p>
                </div>
              )}

              <div className="grid grid-cols-2 gap-1.5">
                {(['public', 'private'] as const).map((vis) => (
                  <button
                    key={vis}
                    type="button"
                    disabled={!isHost}
                    onClick={() =>
                      remoteRoomController.updateRoomSettings({ visibility: vis })
                    }
                    className={`rounded-full border px-2.5 py-1.5 text-xs font-semibold capitalize transition-colors disabled:cursor-default hz-focus-ring ${
                      room.visibility === vis
                        ? 'border-[var(--hz-border-strong)] bg-[var(--hz-accent)] text-[var(--hz-accent-text)]'
                        : 'border-[var(--hz-border)] text-[var(--hz-text-secondary)] hover:border-[var(--hz-border-strong)] disabled:opacity-60'
                    }`}
                  >
                    {vis}
                  </button>
                ))}
              </div>

              <button
                type="button"
                role="switch"
                aria-checked={room.allowFreeChat}
                disabled={!isHost}
                onClick={() =>
                  remoteRoomController.updateRoomSettings({
                    allowFreeChat: !room.allowFreeChat,
                  })
                }
                data-testid="toggle-free-chat"
                className="flex w-full items-center justify-between rounded-lg border border-[var(--hz-border)] px-3 py-2 text-left text-xs transition-colors hover:bg-[var(--hz-surface-subtle)] disabled:cursor-default disabled:opacity-75 hz-focus-ring"
              >
                <span className="font-medium text-[var(--hz-text)]">
                  Free-text chat
                </span>
                <span className="text-[11px] font-medium text-[var(--hz-text-secondary)]">
                  {room.allowFreeChat ? 'On' : 'Preset'}
                </span>
              </button>

              {isHost && (
                <button
                  type="button"
                  onClick={() => remoteRoomController.lockSeats(!room.seatsLocked)}
                  data-testid="toggle-lock-seats"
                  className="flex w-full items-center justify-between rounded-lg border border-[var(--hz-border)] px-3 py-2 text-left text-xs font-medium text-[var(--hz-text)] transition-colors hover:bg-[var(--hz-surface-subtle)] hz-focus-ring"
                >
                  <span className="inline-flex items-center gap-1.5">
                    {room.seatsLocked ? (
                      <Unlock className="h-3.5 w-3.5 text-[var(--hz-highlight)]" />
                    ) : (
                      <Lock className="h-3.5 w-3.5 text-[var(--hz-text-secondary)]" />
                    )}
                    {room.seatsLocked ? 'Unlock seats' : 'Lock seats'}
                  </span>
                  <span className="text-[11px] text-[var(--hz-text-muted)]">
                    {room.seatsLocked ? 'Locked' : 'Open'}
                  </span>
                </button>
              )}
            </div>

            <div className="mt-4">
              {isHost ? (
                <button
                  type="button"
                  onClick={remoteRoomController.startGame}
                  data-testid="start-game-button"
                  className="inline-flex w-full items-center justify-center gap-1.5 rounded-full border-[1.5px] border-[var(--hz-border-strong)] bg-[var(--hz-accent)] px-4 py-2.5 text-sm font-semibold text-[var(--hz-accent-text)] transition-opacity hover:opacity-88 hz-focus-ring"
                >
                  <Play className="h-3.5 w-3.5 fill-current" />
                  Start Game
                </button>
              ) : (
                <p className="py-2 text-center text-xs text-[var(--hz-text-secondary)]">
                  Waiting for {hostMember?.nickname ?? 'Host'} to start…
                </p>
              )}
            </div>
          </section>

          <section className="rounded-xl border border-[var(--hz-border)] bg-[var(--hz-surface)] p-4">
            <h2 className="text-xs font-semibold uppercase tracking-wider text-[var(--hz-text-muted)]">
              In Room ({room.members.length})
            </h2>

            <ul className="mt-2.5 divide-y divide-[var(--hz-border)]">
              {room.members.map((member) => {
                const isSelf = member.playerId === room.yourPlayerId;
                return (
                  <li
                    key={member.playerId}
                    className="flex items-center justify-between gap-2 py-2 text-xs"
                  >
                    <div className="flex min-w-0 items-center gap-2">
                      <span
                        role="img"
                        aria-label={member.connected ? 'Connected' : 'Disconnected'}
                        className={`h-1.5 w-1.5 shrink-0 rounded-full ${
                          member.connected
                            ? 'bg-[var(--hz-highlight)]'
                            : 'bg-[var(--hz-danger)]'
                        }`}
                      />
                      <span className="truncate font-medium text-[var(--hz-text)]">
                        {member.nickname}
                      </span>
                      {!member.connected && (
                        <span
                          data-testid={`member-offline-${member.playerId}`}
                          className="shrink-0 rounded-full bg-[var(--hz-danger-soft)] px-1.5 py-0.5 text-[10px] font-semibold text-[var(--hz-danger)]"
                        >
                          Offline
                        </span>
                      )}
                      {member.isHost && (
                        <Crown
                          aria-label="Room host"
                          className="h-3 w-3 shrink-0 text-[var(--hz-text-secondary)]"
                        />
                      )}
                    </div>

                    <div className="flex shrink-0 items-center gap-1.5">
                      <span className="text-[11px] text-[var(--hz-text-muted)]">
                        {member.seat ? SEAT_FULL_NAMES[member.seat] : 'Spectator'}
                      </span>

                      {isHost && !isSelf && (
                        <button
                          type="button"
                          onClick={() =>
                            remoteRoomController.kickPlayer(member.playerId)
                          }
                          aria-label={`Kick ${member.nickname}`}
                          data-testid={`kick-member-${member.playerId}`}
                          className="rounded p-1 text-[var(--hz-danger)] transition-colors hover:bg-[var(--hz-danger-soft)] hz-focus-ring"
                        >
                          <UserMinus className="h-3.5 w-3.5" />
                        </button>
                      )}
                    </div>
                  </li>
                );
              })}
            </ul>
          </section>
        </aside>
      </main>

      <Toast
        message={errorToast?.message ?? null}
        tone={errorToast?.tone ?? 'error'}
        onDismiss={remoteRoomController.clearErrorToast}
      />
    </div>
  );
}
