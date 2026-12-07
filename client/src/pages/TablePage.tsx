import {
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type FormEvent,
} from 'react';
import { Link, useNavigate, useParams, useSearchParams } from 'react-router-dom';
import {
  AlertTriangle,
  ArrowRight,
  Bot,
  Check,
  Copy,
  Library,
  Loader2,
  SlidersHorizontal,
  UserCheck,
  WifiOff,
} from 'lucide-react';
import {
  HANDZ_LEVELS,
  LEVEL_CONFIGS,
  SEATS,
  decodeTeachingDealParams,
  encodeTeachingDealParams,
  parseBridgeDeal,
  type Card,
  type Contract,
  type GameMode,
  type HandzLevel,
  type Seat,
  type TeachingDealUrlPayload,
} from '@handz/shared';
import { GameTable } from '../components/table/GameTable';
import type { TeachingHelpContext } from '../components/table/liveHelpEngine';
import { TeachingHandsModal } from '../components/table/TeachingHandsModal';
import { SEAT_FULL_NAMES } from '../components/table/tableUtils';
import { getTeachingHandById, type TeachingHand } from '../data/teachingHands';
import { LocalGameController } from '../controllers/LocalGameController';
import { remoteRoomController } from '../controllers/RemoteRoomController';
import { getSanitizedNickname, useAppStore } from '../store/useAppStore';
import { RoomLobbyPage } from './RoomLobbyPage';

const pendingRoomLeaveTimers = new Map<string, ReturnType<typeof setTimeout>>();

function parseLevelParam(
  raw: string | null,
  fallback: HandzLevel = 1,
): HandzLevel {
  if (raw === null || raw.trim().length === 0) return fallback;
  const num = Number(raw);
  if (Number.isInteger(num) && num >= 1 && num <= 10) {
    return num as HandzLevel;
  }
  return fallback;
}

function parseSeedParam(raw: string | null): number | undefined {
  if (!raw || raw.trim().length === 0) return undefined;
  const num = Number(raw);
  if (Number.isInteger(num) && Number.isFinite(num) && num > 0) {
    return num;
  }
  return undefined;
}

interface ResolvedCustomDeal {
  key: string;
  hands: Record<Seat, Card[]>;
  dealer: Seat;
  level: HandzLevel;
  contract?: Contract;
  teachingContext: TeachingHelpContext | null;
  shareQuery: string;
}

function resolveCustomDealFromParams(
  params: URLSearchParams,
  fallbackLevel: HandzLevel,
): ResolvedCustomDeal | null {
  const teachingId = params.get('teaching')?.trim();
  if (teachingId) {
    const hand = getTeachingHandById(teachingId);
    if (hand) {
      try {
        const parsed = parseBridgeDeal(hand.deal);
        return {
          key: `teaching:${hand.id}`,
          hands: parsed.hands,
          dealer: hand.dealer,
          level: hand.level,
          contract: hand.fixedContract,
          teachingContext: {
            title: hand.title,
            concept: hand.concept,
            contributor: hand.contributor,
            ruleNotes: hand.ruleNotes,
            adviceNotes: hand.adviceNotes,
          },
          shareQuery: `teaching=${encodeURIComponent(hand.id)}`,
        };
      } catch {
        return null;
      }
    }
  }

  if (params.has('deal')) {
    try {
      const payload = decodeTeachingDealParams(params);
      if (payload) {
        const lvl =
          payload.level !== undefined &&
          Number.isInteger(payload.level) &&
          payload.level >= 1 &&
          payload.level <= 10
            ? (payload.level as HandzLevel)
            : fallbackLevel;
        const hasNotes = Boolean(
          payload.title ||
            (payload.ruleNotes && payload.ruleNotes.length > 0) ||
            (payload.adviceNotes && payload.adviceNotes.length > 0),
        );
        const canonicalParams = encodeTeachingDealParams({
          ...payload,
          level: lvl,
        });
        return {
          key: `deal:${canonicalParams.toString()}`,
          hands: payload.hands,
          dealer: payload.dealer ?? 'S',
          level: lvl,
          contract: payload.contract,
          teachingContext: hasNotes
            ? {
                title: payload.title ?? 'Imported Teaching Hand',
                ruleNotes: payload.ruleNotes,
                adviceNotes: payload.adviceNotes,
              }
            : null,
          shareQuery: canonicalParams.toString(),
        };
      }
    } catch {
      return null;
    }
  }

  return null;
}

/**
 * Solo Play tabletop route (`/play?mode=bidding&level=1..10&seed=...`, `/play?mode=quick&seed=...`,
 * `/play?teaching=<id>`, or `/play?deal=<hz1_...>`).
 * Runs the full `@handz/shared` engine + baselineBot locally via `LocalGameController`.
 */
export function SoloTablePage() {
  const navigate = useNavigate();
  const [searchParams, setSearchParams] = useSearchParams();
  const nickname = useAppStore((s) => s.nickname);
  const lastLevel = useAppStore((s) => s.lastLevel);
  const setLastLevel = useAppStore((s) => s.setLastLevel);
  const prefs = useAppStore((s) => s.prefs);
  const updatePrefs = useAppStore((s) => s.updatePrefs);
  const recordSoloHandResult = useAppStore((s) => s.recordSoloHandResult);

  const [teachingModalOpen, setTeachingModalOpen] = useState(false);

  const customDeal = useMemo(
    () => resolveCustomDealFromParams(searchParams, lastLevel),
    [searchParams, lastLevel],
  );

  const modeParam: GameMode =
    !customDeal && searchParams.get('mode') === 'quick' ? 'quick' : 'bidding';
  const rawLevelParam = searchParams.get('level');
  const levelParam: HandzLevel = customDeal
    ? customDeal.level
    : modeParam === 'quick'
      ? 4
      : parseLevelParam(rawLevelParam, lastLevel);
  const initialSeedParam = customDeal
    ? undefined
    : parseSeedParam(searchParams.get('seed'));

  // Sync explicit URL level parameter into persisted lastLevel
  useEffect(() => {
    if (customDeal) {
      setLastLevel(customDeal.level);
      return;
    }
    if (modeParam === 'bidding' && rawLevelParam !== null) {
      const num = Number(rawLevelParam);
      if (Number.isInteger(num) && num >= 1 && num <= 10) {
        setLastLevel(num as HandzLevel);
      }
    }
  }, [customDeal, modeParam, rawLevelParam, setLastLevel]);

  // Create controller once per mount, pause/resume safely across StrictMode cycles
  const controllerRef = useRef<LocalGameController | null>(null);
  if (!controllerRef.current) {
    controllerRef.current = new LocalGameController({
      mode: modeParam,
      level: levelParam,
      seed: initialSeedParam,
      hands: customDeal?.hands,
      dealer: customDeal?.dealer,
      contract: customDeal?.contract,
      nickname: getSanitizedNickname(nickname),
      animationSpeed: prefs.animationSpeed,
      autoPlaySingletons: prefs.autoPlaySingletons,
      onHandScored: ({ made, pointsDelta }) => {
        recordSoloHandResult({ made, pointsDelta });
      },
    });
  }
  const controller = controllerRef.current;

  useEffect(() => {
    controller.resume();
    return () => {
      controller.pause();
    };
  }, [controller]);

  useEffect(() => {
    controller.setNickname(getSanitizedNickname(nickname));
  }, [controller, nickname]);

  useEffect(() => {
    controller.setAnimationSpeed(prefs.animationSpeed);
  }, [controller, prefs.animationSpeed]);

  useEffect(() => {
    controller.setAutoPlaySingletons(prefs.autoPlaySingletons);
  }, [controller, prefs.autoPlaySingletons]);

  const lastAppliedUrlSeedRef = useRef<number | undefined>(initialSeedParam);
  const lastAppliedCustomKeyRef = useRef<string | null>(
    customDeal?.key ?? null,
  );

  useEffect(() => {
    if (customDeal) {
      if (customDeal.key !== lastAppliedCustomKeyRef.current) {
        lastAppliedCustomKeyRef.current = customDeal.key;
        lastAppliedUrlSeedRef.current = undefined;
        controller.loadCustomDeal({
          mode: 'bidding',
          level: customDeal.level,
          hands: customDeal.hands,
          dealer: customDeal.dealer,
          contract: customDeal.contract,
        });
      }
      return;
    }

    lastAppliedCustomKeyRef.current = null;
    const seedChanged =
      initialSeedParam !== undefined &&
      initialSeedParam !== lastAppliedUrlSeedRef.current;
    if (seedChanged) {
      lastAppliedUrlSeedRef.current = initialSeedParam;
      controller.setMode(modeParam, levelParam, initialSeedParam);
    } else {
      controller.setMode(modeParam, levelParam);
    }
  }, [controller, customDeal, modeParam, levelParam, initialSeedParam]);

  const snap = useSyncExternalStore(
    controller.subscribe,
    controller.getSnapshot,
  );

  const handleSelectModeOrLevel = (value: string) => {
    lastAppliedUrlSeedRef.current = undefined;
    lastAppliedCustomKeyRef.current = null;
    if (value === 'quick') {
      setSearchParams({ mode: 'quick' }, { replace: true });
      controller.setMode('quick', 4);
    } else {
      const nextLevel = parseLevelParam(value, lastLevel);
      setLastLevel(nextLevel);
      setSearchParams(
        { mode: 'bidding', level: String(nextLevel) },
        { replace: true },
      );
      controller.setMode('bidding', nextLevel);
    }
  };

  const handleNextHand = () => {
    if (
      searchParams.has('seed') ||
      searchParams.has('teaching') ||
      searchParams.has('deal')
    ) {
      lastAppliedUrlSeedRef.current = undefined;
      lastAppliedCustomKeyRef.current = null;
      const nextParams = new URLSearchParams();
      nextParams.set('mode', snap.mode);
      if (snap.mode === 'bidding') {
        nextParams.set('level', String(snap.level));
      }
      setSearchParams(nextParams, { replace: true });
    }
    controller.nextHand();
  };

  const handlePlayTeachingHand = (hand: TeachingHand) => {
    setTeachingModalOpen(false);
    setLastLevel(hand.level);
    setSearchParams({ teaching: hand.id }, { replace: true });
  };

  const handlePlayCustomDeal = (payload: TeachingDealUrlPayload) => {
    setTeachingModalOpen(false);
    const params = encodeTeachingDealParams(payload);
    setSearchParams(params, { replace: true });
  };

  const handleExit = () => {
    controller.dispose();
    navigate('/');
  };

  const dealShareUrl = useMemo(() => {
    if (typeof window === 'undefined') return null;
    if (customDeal) {
      return `${window.location.origin}/play?${customDeal.shareQuery}`;
    }
    if (snap.view.seed === null) return null;
    const params = new URLSearchParams();
    params.set('mode', snap.mode);
    if (snap.mode === 'bidding') {
      params.set('level', String(snap.level));
    }
    params.set('seed', String(snap.view.seed));
    return `${window.location.origin}/play?${params.toString()}`;
  }, [customDeal, snap.mode, snap.level, snap.view.seed]);

  const headerControls = (
    <div className="flex w-full min-w-0 items-center gap-1.5 sm:w-auto">
      <select
        aria-label="Select Handz level or Quick Play"
        data-testid="solo-level-switcher"
        value={snap.mode === 'quick' ? 'quick' : String(snap.level)}
        onChange={(e) => handleSelectModeOrLevel(e.target.value)}
        className="min-w-0 flex-1 max-w-none cursor-pointer truncate rounded-full border border-[var(--hz-border)] bg-[var(--hz-surface)] px-2.5 py-1 text-xs font-medium text-[var(--hz-text)] hover:border-[var(--hz-border-strong)] sm:flex-initial hz-focus-ring"
      >
        {HANDZ_LEVELS.map((lvl) => (
          <option key={lvl} value={String(lvl)}>
            Lvl {lvl} · {LEVEL_CONFIGS[lvl].title}
          </option>
        ))}
        <option value="quick">Quick Play (No Bidding)</option>
      </select>

      <button
        type="button"
        onClick={() => setTeachingModalOpen(true)}
        data-testid="open-teaching-hands-btn"
        title="Lesson Hands & Import from BBO"
        className="inline-flex shrink-0 cursor-pointer items-center gap-1 rounded-full border border-[var(--hz-border)] bg-[var(--hz-surface)] px-2.5 py-1 text-xs font-semibold text-[var(--hz-text-secondary)] transition-colors hover:border-[var(--hz-border-strong)] hover:text-[var(--hz-text)] hz-focus-ring"
      >
        <Library className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
        <span>Hands</span>
      </button>
    </div>
  );

  return (
    <>
      <GameTable
        view={snap.view}
        seats={snap.seats}
        prefs={prefs}
        onChangePrefs={updatePrefs}
        onMakeBid={controller.makeBid}
        onChooseStrain={controller.chooseStrain}
        onPlayCard={controller.playCard}
        onNextHand={handleNextHand}
        onReplayHand={controller.replayHand}
        onClaimTricks={controller.claimTricks}
        onReplayFromTrick={controller.replayFromTrick}
        sessionScore={snap.sessionScore}
        handHistory={snap.handHistory}
        dealShareUrl={dealShareUrl}
        onExit={handleExit}
        onSkipTrickPause={controller.skipTrickPause}
        isTrickPaused={snap.isTrickPaused}
        canControlDeal={true}
        allowAdvice={true}
        teachingContext={customDeal?.teachingContext ?? null}
        headerExtra={headerControls}
        externalToast={snap.errorToast}
      />

      <TeachingHandsModal
        open={teachingModalOpen}
        fourColorDeck={prefs.fourColorDeck}
        initialLevelFilter={snap.mode === 'bidding' ? snap.level : 'all'}
        onPlayTeachingHand={handlePlayTeachingHand}
        onPlayCustomDeal={handlePlayCustomDeal}
        onClose={() => setTeachingModalOpen(false)}
      />
    </>
  );
}

/**
 * Multiplayer room route (`/room/:code`).
 * - Prompts direct-link visitors whose display name is still uncustomized `'Player'`.
 * - Handles auto-reconnect via sessionStorage token (`RECONNECT_ROOM`) or fresh `JOIN_ROOM`.
 * - Renders `RoomLobbyPage` when `room.status === 'waiting'`.
 * - Renders `GameTable` wired to `RemoteRoomController` when `room.status === 'playing'`.
 */
export function RoomTablePage() {
  const { code } = useParams<{ code: string }>();
  const navigate = useNavigate();
  const normalizedCode = (code ?? '').trim().toUpperCase();

  const nickname = useAppStore((s) => s.nickname);
  const nicknameCustomized = useAppStore((s) => s.nicknameCustomized);
  const setNickname = useAppStore((s) => s.setNickname);
  const markNicknameCustomized = useAppStore((s) => s.markNicknameCustomized);
  const getSessionToken = useAppStore((s) => s.getSessionToken);
  const prefs = useAppStore((s) => s.prefs);
  const updatePrefs = useAppStore((s) => s.updatePrefs);

  const remote = useSyncExternalStore(
    remoteRoomController.subscribe,
    remoteRoomController.getSnapshot,
  );

  const [copied, setCopied] = useState(false);
  const [draftName, setDraftName] = useState('');
  const [confirmedCode, setConfirmedCode] = useState<string | null>(null);

  const hasSavedToken = normalizedCode
    ? getSessionToken(normalizedCode) !== null
    : false;
  const alreadyInRoom = remote.room?.code === normalizedCode;
  const needsNamePrompt =
    Boolean(normalizedCode) &&
    !alreadyInRoom &&
    !hasSavedToken &&
    !remote.roomError &&
    !remote.kickedReason &&
    !nicknameCustomized &&
    getSanitizedNickname(nickname) === 'Player' &&
    confirmedCode !== normalizedCode;

  useEffect(() => {
    if (!normalizedCode) {
      navigate('/lobby', { replace: true });
      return;
    }
    if (needsNamePrompt) {
      return;
    }
    remoteRoomController.enterRoom(
      normalizedCode,
      getSanitizedNickname(nickname),
    );
  }, [normalizedCode, navigate, nickname, needsNamePrompt]);

  // Clean up room membership on route exit (e.g., browser Back) without breaking React StrictMode
  useEffect(() => {
    if (!normalizedCode) return;
    const existingTimer = pendingRoomLeaveTimers.get(normalizedCode);
    if (existingTimer !== undefined) {
      clearTimeout(existingTimer);
      pendingRoomLeaveTimers.delete(normalizedCode);
    }

    return () => {
      const leavingCode = normalizedCode;
      const timer = setTimeout(() => {
        pendingRoomLeaveTimers.delete(leavingCode);
        if (typeof window === 'undefined') return;
        const currentPath = window.location.pathname
          .replace(/\/+$/, '')
          .toUpperCase();
        if (currentPath !== `/ROOM/${leavingCode}`) {
          if (remoteRoomController.isAttachedToRoom(leavingCode)) {
            remoteRoomController.leaveRoom();
          } else {
            remoteRoomController.clearRoomError();
            remoteRoomController.clearKicked();
          }
        }
      }, 0);
      pendingRoomLeaveTimers.set(leavingCode, timer);
    };
  }, [normalizedCode]);

  // Optional Auto-Play Singletons in live multiplayer when it is your playing turn
  const activeView = remote.view;
  const singletonCard =
    prefs.autoPlaySingletons &&
    activeView !== null &&
    activeView.phase === 'playing' &&
    activeView.canAct &&
    !remote.isTrickPaused &&
    activeView.legalCards.length === 1
      ? activeView.legalCards[0]!
      : null;

  useEffect(() => {
    if (!singletonCard) return;
    const delayMs =
      prefs.animationSpeed === 'turbo'
        ? 40
        : prefs.animationSpeed === 'fast'
          ? 130
          : 260;
    const timer = window.setTimeout(() => {
      remoteRoomController.playCard(singletonCard);
    }, delayMs);
    return () => {
      window.clearTimeout(timer);
    };
  }, [
    singletonCard?.suit,
    singletonCard?.rank,
    prefs.animationSpeed,
    activeView?.dealNumber,
    activeView?.completedTricksCount,
    activeView?.currentTrick.length,
    activeView?.currentTurn,
  ]);

  const handleConfirmJoinName = (e: FormEvent) => {
    e.preventDefault();
    const cleaned = getSanitizedNickname(draftName);
    setNickname(cleaned);
    markNicknameCustomized();
    setConfirmedCode(normalizedCode);
  };

  const handleLeave = () => {
    remoteRoomController.leaveRoom();
    navigate('/lobby');
  };

  const handleCopyInvite = async () => {
    const inviteUrl = `${window.location.origin}/room/${normalizedCode}`;
    try {
      if (navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(inviteUrl);
      }
    } catch {
      // Ignore clipboard permission errors
    }
    setCopied(true);
    window.setTimeout(() => setCopied(false), 2000);
  };

  // Invite link name prompt for direct visitors with uncustomized default name
  if (needsNamePrompt) {
    return (
      <div
        data-theme={prefs.theme}
        className="hz-table-canvas flex min-h-dvh items-center justify-center p-6"
      >
        <form
          onSubmit={handleConfirmJoinName}
          data-testid="invite-name-prompt"
          className="w-full max-w-sm rounded-xl border-[1.5px] border-[var(--hz-border-strong)] bg-[var(--hz-surface)] p-6 shadow-[var(--hz-sheet-shadow)]"
        >
          <p className="font-mono text-xs font-semibold uppercase tracking-widest text-[var(--hz-text-muted)]">
            Table {normalizedCode}
          </p>
          <h1 className="mt-1 font-editorial text-2xl font-bold text-[var(--hz-text)]">
            Join Table {normalizedCode}
          </h1>
          <p className="mt-1.5 text-xs leading-relaxed text-[var(--hz-text-secondary)]">
            Choose the display name other players will see at the table.
          </p>

          <div className="mt-4">
            <label
              htmlFor="invite-display-name"
              className="mb-1 block text-xs font-medium text-[var(--hz-text-secondary)]"
            >
              Display name
            </label>
            <input
              id="invite-display-name"
              type="text"
              autoFocus
              maxLength={24}
              value={draftName}
              onChange={(e) => setDraftName(e.target.value)}
              placeholder="Player"
              className="w-full rounded-lg border border-[var(--hz-border)] bg-[var(--hz-bg)] px-3 py-2 text-sm text-[var(--hz-text)] placeholder:text-[var(--hz-text-muted)] focus:border-[var(--hz-border-strong)] focus:outline-none"
            />
          </div>

          <div className="mt-5 flex items-center gap-2">
            <button
              type="submit"
              data-testid="invite-join-submit"
              className="inline-flex flex-1 items-center justify-center gap-1.5 rounded-full border-[1.5px] border-[var(--hz-border-strong)] bg-[var(--hz-accent)] px-4 py-2 text-sm font-semibold text-[var(--hz-accent-text)] transition-opacity hover:opacity-88 hz-focus-ring"
            >
              Join Table
              <ArrowRight className="h-4 w-4" />
            </button>
            <Link
              to="/"
              className="rounded-full border border-[var(--hz-border)] bg-[var(--hz-surface)] px-4 py-2 text-xs font-semibold text-[var(--hz-text-secondary)] transition-colors hover:border-[var(--hz-border-strong)] hover:text-[var(--hz-text)] hz-focus-ring"
            >
              Cancel
            </Link>
          </div>
        </form>
      </div>
    );
  }

  // Kicked screen
  if (remote.kickedReason) {
    return (
      <div
        data-theme={prefs.theme}
        className="hz-table-canvas flex min-h-dvh items-center justify-center p-6"
      >
        <div
          data-testid="kicked-notice"
          className="w-full max-w-md rounded-xl border-[1.5px] border-[var(--hz-border-strong)] bg-[var(--hz-surface)] p-6 text-center shadow-[var(--hz-sheet-shadow)]"
        >
          <div className="mx-auto flex h-11 w-11 items-center justify-center rounded-full bg-[var(--hz-danger-soft)] text-[var(--hz-danger)]">
            <AlertTriangle className="h-5 w-5" />
          </div>
          <h1 className="mt-3.5 font-editorial text-2xl font-bold text-[var(--hz-text)]">
            Removed from Table
          </h1>
          <p className="mt-1.5 text-xs leading-relaxed text-[var(--hz-text-secondary)]">
            {remote.kickedReason}
          </p>
          <div className="mt-5 flex justify-center gap-2">
            <button
              type="button"
              onClick={() => {
                remoteRoomController.clearKicked();
                navigate('/lobby');
              }}
              className="rounded-full border-[1.5px] border-[var(--hz-border-strong)] bg-[var(--hz-accent)] px-5 py-2 text-xs font-semibold text-[var(--hz-accent-text)] transition-opacity hover:opacity-88 hz-focus-ring"
            >
              Back to Open Tables
            </button>
          </div>
        </div>
      </div>
    );
  }

  // Room not found / fatal join error screen
  if (remote.roomError && !remote.room) {
    return (
      <div
        data-theme={prefs.theme}
        className="hz-table-canvas flex min-h-dvh items-center justify-center p-6"
      >
        <div
          data-testid="room-error-notice"
          className="w-full max-w-md rounded-xl border-[1.5px] border-[var(--hz-border-strong)] bg-[var(--hz-surface)] p-6 text-center shadow-[var(--hz-sheet-shadow)]"
        >
          <div className="mx-auto flex h-11 w-11 items-center justify-center rounded-full bg-[var(--hz-danger-soft)] text-[var(--hz-danger)]">
            <AlertTriangle className="h-5 w-5" />
          </div>
          <h1 className="mt-3.5 font-editorial text-2xl font-bold text-[var(--hz-text)]">
            Couldn’t Join Table {normalizedCode}
          </h1>
          <p className="mt-1.5 text-xs leading-relaxed text-[var(--hz-text-secondary)]">
            {remote.roomError.message}
          </p>
          <div className="mt-5 flex justify-center gap-2">
            <Link
              to="/lobby"
              onClick={remoteRoomController.clearRoomError}
              className="rounded-full border-[1.5px] border-[var(--hz-border-strong)] bg-[var(--hz-accent)] px-4 py-2 text-xs font-semibold text-[var(--hz-accent-text)] transition-opacity hover:opacity-88 hz-focus-ring"
            >
              Open Tables Lobby
            </Link>
            <Link
              to="/"
              onClick={remoteRoomController.clearRoomError}
              className="rounded-full border-[1.5px] border-[var(--hz-border-strong)] bg-[var(--hz-surface)] px-4 py-2 text-xs font-semibold text-[var(--hz-text)] transition-colors hover:bg-[var(--hz-surface-subtle)] hz-focus-ring"
            >
              Home
            </Link>
          </div>
        </div>
      </div>
    );
  }

  // Loading / connecting state before ROOM_STATE arrives
  if (!remote.room || remote.room.code !== normalizedCode) {
    return (
      <div
        data-theme={prefs.theme}
        className="hz-table-canvas flex min-h-dvh items-center justify-center p-6"
      >
        <div className="flex w-full max-w-xs flex-col items-center gap-3 rounded-xl border-[1.5px] border-[var(--hz-border-strong)] bg-[var(--hz-surface)] px-7 py-6 text-center shadow-[var(--hz-sheet-shadow)]">
          <Loader2 className="h-6 w-6 animate-spin text-[var(--hz-accent)]" />
          <p className="font-editorial text-lg font-bold text-[var(--hz-text)]">
            Connecting to{' '}
            <span className="font-mono text-base tracking-wider">
              {normalizedCode}
            </span>
          </p>
          <button
            type="button"
            onClick={handleLeave}
            className="mt-1 rounded-full border border-[var(--hz-border)] px-4 py-1 text-xs font-semibold text-[var(--hz-text-secondary)] transition-colors hover:border-[var(--hz-border-strong)] hover:text-[var(--hz-text)] hz-focus-ring"
          >
            Cancel
          </button>
        </div>
      </div>
    );
  }

  // Waiting lobby
  if (remote.room.status === 'waiting') {
    return (
      <RoomLobbyPage
        room={remote.room}
        connectionStatus={remote.connectionStatus}
        errorToast={remote.errorToast}
        onLeave={handleLeave}
      />
    );
  }

  // Playing state (awaiting initial GAME_VIEW right after START_GAME)
  if (!remote.view) {
    return (
      <div
        data-theme={prefs.theme}
        className="hz-table-canvas flex min-h-dvh items-center justify-center p-6"
      >
        <div className="flex w-full max-w-xs flex-col items-center gap-3 rounded-xl border-[1.5px] border-[var(--hz-border-strong)] bg-[var(--hz-surface)] px-7 py-6 text-center shadow-[var(--hz-sheet-shadow)]">
          <Loader2 className="h-6 w-6 animate-spin text-[var(--hz-accent)]" />
          <p className="font-editorial text-lg font-bold text-[var(--hz-text)]">
            Dealing cards…
          </p>
        </div>
      </div>
    );
  }

  const room = remote.room;
  const view = remote.view;
  const isHost = room.hostId === room.yourPlayerId;
  const disconnectedSeats = SEATS.filter((s) => {
    const info = room.seats[s];
    return info.type === 'human' && !info.connected;
  });
  const reclaimableBotSeats =
    room.yourSeat === null && (!room.seatsLocked || isHost)
      ? SEATS.filter((s) => room.seats[s].type === 'bot')
      : [];

  const headerExtra = (
    <div className="flex items-center gap-1.5">
      <button
        type="button"
        onClick={handleCopyInvite}
        title="Copy room invite link"
        className="inline-flex items-center gap-1.5 rounded-full border border-[var(--hz-border)] bg-[var(--hz-surface)] px-2.5 py-0.5 font-mono text-[11px] font-semibold tracking-wider text-[var(--hz-text-secondary)] transition-colors hover:border-[var(--hz-border-strong)] hover:text-[var(--hz-text)] hz-focus-ring"
      >
        <span>{room.code}</span>
        {copied ? (
          <Check className="h-3 w-3 text-[var(--hz-success)]" />
        ) : (
          <Copy className="h-3 w-3" />
        )}
      </button>

      {isHost && (
        <button
          type="button"
          onClick={remoteRoomController.returnToLobby}
          data-testid="host-return-lobby"
          title="Return to Room Lobby to adjust seats or level"
          className="inline-flex items-center gap-1 rounded-full border border-[var(--hz-border)] bg-[var(--hz-surface)] px-2.5 py-0.5 text-[11px] font-semibold text-[var(--hz-text-secondary)] transition-colors hover:border-[var(--hz-border-strong)] hover:text-[var(--hz-text)] hz-focus-ring"
        >
          <SlidersHorizontal className="h-3 w-3" />
          <span>Lobby</span>
        </button>
      )}
    </div>
  );

  const hasOverlay =
    remote.connectionStatus === 'reconnecting' ||
    (isHost && disconnectedSeats.length > 0) ||
    reclaimableBotSeats.length > 0;

  const overlay = hasOverlay ? (
    <div className="pointer-events-none fixed inset-x-0 top-[5.25rem] md:top-14 z-30 flex flex-col items-center gap-2 px-3">
      {remote.connectionStatus === 'reconnecting' && (
        <div className="pointer-events-auto inline-flex items-center gap-2 rounded-full border-[1.5px] border-[var(--hz-border-strong)] bg-[var(--hz-surface-elevated)] px-3.5 py-1.5 text-xs font-semibold text-[var(--hz-text)] shadow-[var(--hz-sheet-shadow)]">
          <WifiOff className="h-3.5 w-3.5 text-[var(--hz-accent)]" />
          Reconnecting to table {room.code}…
        </div>
      )}

      {isHost && disconnectedSeats.length > 0 && (
        <div
          data-testid="host-disconnected-bar"
          className="pointer-events-auto flex flex-wrap items-center justify-center gap-2 rounded-xl border-[1.5px] border-[var(--hz-border-strong)] bg-[var(--hz-surface-elevated)] px-3.5 py-2 text-xs shadow-[var(--hz-sheet-shadow)]"
        >
          <span className="font-semibold text-[var(--hz-text-secondary)]">
            Disconnected seat:
          </span>
          {disconnectedSeats.map((seat) => (
            <button
              key={seat}
              type="button"
              onClick={() => remoteRoomController.setSeatBot(seat, true)}
              data-testid={`sub-bot-${seat}`}
              className="inline-flex items-center gap-1.5 rounded-full bg-[var(--hz-accent)] px-3 py-1 text-xs font-semibold text-[var(--hz-accent-text)] transition-opacity hover:opacity-88 hz-focus-ring"
            >
              <Bot className="h-3.5 w-3.5" />
              Sub in Bot ({SEAT_FULL_NAMES[seat]})
            </button>
          ))}
        </div>
      )}

      {reclaimableBotSeats.length > 0 && (
        <div
          data-testid="reclaim-bot-seat-bar"
          className="pointer-events-auto flex flex-wrap items-center justify-center gap-2 rounded-xl border-[1.5px] border-[var(--hz-border-strong)] bg-[var(--hz-surface-elevated)] px-3.5 py-2 text-xs shadow-[var(--hz-sheet-shadow)]"
        >
          <span className="font-semibold text-[var(--hz-text-secondary)]">
            Take a bot seat:
          </span>
          {reclaimableBotSeats.map((seat) => (
            <button
              key={seat}
              type="button"
              onClick={() => remoteRoomController.takeSeat(seat)}
              data-testid={`reclaim-bot-${seat}`}
              className="inline-flex items-center gap-1.5 rounded-full border border-[var(--hz-border-strong)] bg-[var(--hz-accent)] px-3 py-1 text-xs font-semibold text-[var(--hz-accent-text)] transition-opacity hover:opacity-88 hz-focus-ring"
            >
              <UserCheck className="h-3.5 w-3.5" />
              Sit {SEAT_FULL_NAMES[seat]}
            </button>
          ))}
        </div>
      )}
    </div>
  ) : undefined;

  return (
    <GameTable
      view={view}
      seats={room.seats}
      prefs={prefs}
      onChangePrefs={updatePrefs}
      onMakeBid={remoteRoomController.makeBid}
      onChooseStrain={remoteRoomController.chooseStrain}
      onPlayCard={remoteRoomController.playCard}
      onNextHand={remoteRoomController.nextHand}
      onReplayHand={remoteRoomController.replayHand}
      onClaimTricks={remoteRoomController.claimTricks}
      sessionScore={room.sessionScore ?? null}
      handHistory={remote.handHistory}
      onExit={handleLeave}
      onSkipTrickPause={remoteRoomController.skipTrickPause}
      isTrickPaused={remote.isTrickPaused}
      showChat={true}
      allowAdvice={false}
      allowFreeChat={room.allowFreeChat}
      chatMessages={remote.chatMessages}
      unreadChatCount={remote.unreadChatCount}
      onSendChat={remoteRoomController.sendChat}
      onSendQuickPhrase={remoteRoomController.sendQuickPhrase}
      onChatOpenChange={remoteRoomController.setChatOpen}
      canControlDeal={isHost || (view.phase === 'scored' && room.yourSeat !== null)}
      headerExtra={headerExtra}
      overlay={overlay}
      externalToast={remote.errorToast}
    />
  );
}

export interface TablePageProps {
  mode: 'solo' | 'room';
}

export function TablePage({ mode }: TablePageProps) {
  return mode === 'solo' ? <SoloTablePage /> : <RoomTablePage />;
}
