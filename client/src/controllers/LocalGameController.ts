import {
  applyBid,
  applyChooseStrain,
  applyClaimRemainingTricks,
  applyPlayCard,
  baselineBot,
  cloneHands,
  controllerOf,
  createGame,
  getLegalBids,
  getLegalCards,
  getLevelConfig,
  nextSeat,
  replayGame,
  sanitizeViewForSeat,
  transferBotDeclarerToHuman,
  type BidValue,
  type BotStrategy,
  type Card,
  type CompletedTrick,
  type Contract,
  type GameMode,
  type GameState,
  type HandScore,
  type HandzLevel,
  type SanitizedGameView,
  type Seat,
  type SeatInfo,
  type SessionScore,
  type Strain,
} from '@handz/shared';
import {
  SEAT_FULL_NAMES,
  type AnimationSpeed,
  type HandHistoryEntry,
} from '../components/table/tableUtils';
import type { ControllerToast, GameController } from './types';

export interface LocalGameSnapshot {
  view: SanitizedGameView;
  seats: Record<Seat, SeatInfo>;
  mode: GameMode;
  level: HandzLevel;
  isTrickPaused: boolean;
  sessionScore: SessionScore;
  handHistory: HandHistoryEntry[];
  errorToast: ControllerToast | null;
}

export interface LocalGameTimings {
  botMoveMs: number;
  trickPauseMs: number;
  singletonPlayMs: number;
  trivialBotMoveMs?: number;
  postTrickLeadMs?: number;
}

interface ResolvedLocalGameTimings {
  botMoveMs: number;
  trickPauseMs: number;
  singletonPlayMs: number;
  trivialBotMoveMs: number;
  postTrickLeadMs: number;
}

export interface LocalGameControllerOptions {
  mode: GameMode;
  level?: HandzLevel;
  nickname?: string;
  animationSpeed?: AnimationSpeed;
  autoPlaySingletons?: boolean;
  seed?: number;
  dealer?: Seat;
  /** Optional preset deal hands (useful for deterministic tests and teaching hands). */
  hands?: Record<Seat, Card[]>;
  /** Optional fixed contract for play-only deals (e.g. Level 1 teaching hands). */
  contract?: Contract;
  bot?: BotStrategy;
  /** Optional explicit timer overrides (useful for deterministic tests). */
  timings?: Partial<LocalGameTimings>;
  onHandScored?: (result: {
    made: boolean;
    pointsDelta: number;
    score: HandScore;
  }) => void;
}

const HUMAN_SEAT: Seat = 'S';

const SPEED_TIMINGS: Record<AnimationSpeed, ResolvedLocalGameTimings> = {
  normal: {
    botMoveMs: 450,
    trickPauseMs: 1300,
    singletonPlayMs: 260,
    trivialBotMoveMs: 90,
    postTrickLeadMs: 40,
  },
  fast: {
    botMoveMs: 150,
    trickPauseMs: 500,
    singletonPlayMs: 130,
    trivialBotMoveMs: 45,
    postTrickLeadMs: 20,
  },
  turbo: {
    botMoveMs: 40,
    trickPauseMs: 180,
    singletonPlayMs: 40,
    trivialBotMoveMs: 15,
    postTrickLeadMs: 10,
  },
};

function cloneGameState(state: GameState): GameState {
  return {
    ...state,
    hands: cloneHands(state.hands),
    initialHands: cloneHands(state.initialHands),
    auction: state.auction.map((e) => ({ ...e })),
    highestBid: state.highestBid ? { ...state.highestBid } : null,
    revealedSeats: [...state.revealedSeats],
    contract: state.contract ? { ...state.contract } : null,
    currentTrick: state.currentTrick.map((p) => ({
      seat: p.seat,
      card: { suit: p.card.suit, rank: p.card.rank },
    })),
    completedTricks: state.completedTricks.map((t) => ({
      ...t,
      plays: t.plays.map((p) => ({
        seat: p.seat,
        card: { suit: p.card.suit, rank: p.card.rank },
      })),
    })),
    score: state.score
      ? {
          ...state.score,
          contract: { ...state.score.contract },
          breakdown: state.score.breakdown.map((b) => ({ ...b })),
        }
      : null,
  };
}

function makeSoloSeats(nickname: string): Record<Seat, SeatInfo> {
  const cleanName = nickname.trim() || 'Player';
  return {
    N: {
      seat: 'N',
      type: 'bot',
      playerId: null,
      nickname: 'Partner Bot',
      connected: true,
    },
    E: {
      seat: 'E',
      type: 'bot',
      playerId: null,
      nickname: 'East Bot',
      connected: true,
    },
    S: {
      seat: 'S',
      type: 'human',
      playerId: 'solo-human',
      nickname: cleanName,
      connected: true,
    },
    W: {
      seat: 'W',
      type: 'bot',
      playerId: null,
      nickname: 'West Bot',
      connected: true,
    },
  };
}

/**
 * Local single-player controller driving `@handz/shared` + `baselineBot`
 * directly in the browser with natural pacing, completed-trick pauses,
 * replay-from-trick, claim remaining, and singleton auto-play.
 */
export class LocalGameController implements GameController {
  private state: GameState;
  private seats: Record<Seat, SeatInfo>;
  private animationSpeed: AnimationSpeed;
  private autoPlaySingletons: boolean;
  private readonly bot: BotStrategy;
  private readonly timingOverrides?: Partial<LocalGameTimings>;
  private readonly onHandScored?: LocalGameControllerOptions['onHandScored'];

  private pausedTrick: CompletedTrick | null = null;
  private errorToast: ControllerToast | null = null;
  private toastCounter = 0;
  private toastExpiresAt: number | null = null;

  private isReplayDeal = false;
  private recordedDealKey: string | null = null;

  private sessionScore: SessionScore = { ns: 0, ew: 0, handsPlayed: 0 };
  private handHistory: HandHistoryEntry[] = [];
  private trickSnapshots: GameState[] = [];

  private botTimer: ReturnType<typeof setTimeout> | null = null;
  private trickPauseTimer: ReturnType<typeof setTimeout> | null = null;
  private singletonTimer: ReturnType<typeof setTimeout> | null = null;
  private toastTimer: ReturnType<typeof setTimeout> | null = null;

  private disposed = false;
  private paused = false;
  private listeners = new Set<() => void>();
  private snapshot: LocalGameSnapshot;

  constructor(options: LocalGameControllerOptions) {
    this.animationSpeed = options.animationSpeed ?? 'normal';
    this.autoPlaySingletons = options.autoPlaySingletons ?? false;
    this.bot = options.bot ?? baselineBot;
    this.timingOverrides = options.timings;
    this.onHandScored = options.onHandScored;
    this.seats = makeSoloSeats(options.nickname ?? 'Player');

    this.state = createGame({
      mode: options.mode,
      level: options.level,
      dealer: options.dealer ?? HUMAN_SEAT,
      dealNumber: 1,
      seed: options.seed,
      hands: options.hands,
      contract: options.contract,
    });

    this.recordTrickSnapshotIfReady();
    this.snapshot = this.buildSnapshot();
    this.scheduleNextAction();
  }

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };

  getSnapshot = (): LocalGameSnapshot => {
    return this.snapshot;
  };

  setNickname(nickname: string): void {
    if (this.disposed) return;
    this.seats = makeSoloSeats(nickname);
    this.emit();
  }

  setAnimationSpeed(speed: AnimationSpeed): void {
    this.animationSpeed = speed;
  }

  setAutoPlaySingletons(enabled: boolean): void {
    if (this.disposed) return;
    if (this.autoPlaySingletons === enabled) return;
    this.autoPlaySingletons = enabled;
    if (!enabled) {
      this.clearSingletonTimer();
    } else {
      this.scheduleNextAction();
    }
  }

  setMode(mode: GameMode, level?: HandzLevel, seed?: number): void {
    if (this.disposed) return;
    const nextLevel = level ?? this.state.level;
    if (
      this.state.mode === mode &&
      this.state.level === nextLevel &&
      (seed === undefined || seed === this.state.seed)
    ) {
      return;
    }
    this.flushPendingScoredHand();
    this.clearTimers();
    this.clearToast();
    this.pausedTrick = null;
    this.isReplayDeal = false;
    this.recordedDealKey = null;
    this.trickSnapshots = [];
    this.state = createGame({
      mode,
      level: nextLevel,
      dealer: HUMAN_SEAT,
      dealNumber: 1,
      seed,
    });
    this.recordTrickSnapshotIfReady();
    this.emit();
    this.scheduleNextAction();
  }

  setLevel(level: HandzLevel): void {
    this.setMode('bidding', level);
  }

  loadCustomDeal = (options: {
    mode: GameMode;
    level: HandzLevel;
    hands: Record<Seat, Card[]>;
    dealer?: Seat;
    contract?: Contract;
  }): void => {
    if (this.disposed) return;
    this.flushPendingScoredHand();
    this.clearTimers();
    this.clearToast();
    this.pausedTrick = null;
    this.isReplayDeal = false;
    this.recordedDealKey = null;
    this.trickSnapshots = [];
    this.state = createGame({
      mode: options.mode,
      level: options.level,
      hands: options.hands,
      dealer: options.dealer ?? HUMAN_SEAT,
      contract: options.contract,
      dealNumber: 1,
    });
    this.recordTrickSnapshotIfReady();
    this.emit();
    this.scheduleNextAction();
  };

  makeBid = (bid: BidValue): void => {
    if (this.disposed) return;
    if (this.state.phase !== 'bidding' || this.state.currentTurn !== HUMAN_SEAT) {
      return;
    }
    try {
      this.clearToast();
      const prevDealNumber = this.state.dealNumber;
      const rawNext = applyBid(this.state, HUMAN_SEAT, bid);
      const nextState = transferBotDeclarerToHuman(rawNext, this.seats);
      const tookOverFromPartner =
        rawNext.contract?.declarer !== nextState.contract?.declarer;
      this.clearBotTimer();
      this.state = nextState;

      if (nextState.dealNumber !== prevDealNumber) {
        this.isReplayDeal = false;
        this.recordedDealKey = null;
        this.trickSnapshots = [];
        this.setToast(
          `Everyone passed — dealing hand #${nextState.dealNumber}`,
          'info',
        );
      } else {
        if (nextState.phase === 'playing') {
          this.trickSnapshots = [];
          this.recordTrickSnapshotIfReady();
        }
        if (tookOverFromPartner) {
          this.setToast('Partner won the auction — you play the hand!', 'info');
        }
      }

      this.emit();
      this.scheduleNextAction();
    } catch (err) {
      this.showToast(
        err instanceof Error ? err.message : 'Unable to place that bid',
        'warning',
      );
    }
  };

  chooseStrain = (strain: Strain): void => {
    if (this.disposed) return;
    if (
      this.state.phase !== 'choose_strain' ||
      this.state.highestBid?.seat !== HUMAN_SEAT
    ) {
      return;
    }
    try {
      this.clearToast();
      this.clearBotTimer();
      this.state = applyChooseStrain(this.state, HUMAN_SEAT, strain);
      this.trickSnapshots = [];
      this.recordTrickSnapshotIfReady();
      this.emit();
      this.scheduleNextAction();
    } catch (err) {
      this.showToast(
        err instanceof Error ? err.message : 'Unable to choose that Supersuit',
        'warning',
      );
    }
  };

  playCard = (card: Card): void => {
    if (this.disposed) return;
    if (this.pausedTrick) return;
    if (this.state.phase !== 'playing') return;

    const controller = controllerOf(this.state.currentTurn, this.state.contract);
    if (controller !== HUMAN_SEAT) return;

    this.clearToast();
    this.clearSingletonTimer();
    this.executeCardPlay(HUMAN_SEAT, card);
  };

  skipTrickPause = (): void => {
    if (this.disposed || !this.pausedTrick) return;
    this.clearTrickPauseTimer();
    this.pausedTrick = null;
    this.maybeRecordScore();
    this.emit();
    this.scheduleNextAction(true);
  };

  claimTricks = (): void => {
    if (this.disposed) return;
    if (this.pausedTrick || this.state.phase !== 'playing') return;
    try {
      const nextState = applyClaimRemainingTricks(this.state, HUMAN_SEAT);
      this.clearTimers();
      this.pausedTrick = null;
      this.state = nextState;
      this.maybeRecordScore();
      this.setToast('Remaining tricks claimed!', 'info');
      this.emit();
    } catch (err) {
      this.showToast(
        err instanceof Error ? err.message : 'Cannot claim remaining tricks right now',
        'warning',
      );
    }
  };

  replayFromTrick = (trickIndex: number): void => {
    if (this.disposed) return;
    const targetIdx = Math.max(0, Math.trunc(trickIndex));
    let targetState: GameState | null = this.trickSnapshots[targetIdx]
      ? cloneGameState(this.trickSnapshots[targetIdx]!)
      : null;

    // Fallback reconstruction (e.g., if tricks were completed via Claim)
    if (!targetState && this.trickSnapshots[0] && targetIdx <= this.state.completedTricks.length) {
      let reconstructed = cloneGameState(this.trickSnapshots[0]);
      const rebuiltSnapshots: GameState[] = [cloneGameState(reconstructed)];
      try {
        for (let i = 0; i < targetIdx; i++) {
          const trick = this.state.completedTricks[i];
          if (!trick) break;
          for (const play of trick.plays) {
            const actor = controllerOf(play.seat, reconstructed.contract);
            reconstructed = applyPlayCard(reconstructed, actor, play.card);
          }
          if (reconstructed.phase === 'playing' && reconstructed.currentTrick.length === 0) {
            rebuiltSnapshots[i + 1] = cloneGameState(reconstructed);
          }
        }
        if (rebuiltSnapshots[targetIdx]) {
          this.trickSnapshots = rebuiltSnapshots;
          targetState = cloneGameState(rebuiltSnapshots[targetIdx]!);
        }
      } catch {
        targetState = null;
      }
    }

    if (!targetState) {
      this.showToast('Unable to replay from that trick.', 'warning');
      return;
    }

    this.flushPendingScoredHand();
    this.clearTimers();
    this.pausedTrick = null;
    this.isReplayDeal = true;
    this.state = targetState;
    this.trickSnapshots.length = targetIdx + 1;
    this.setToast(`Replaying from Trick ${targetIdx + 1}`, 'info');
    this.emit();
    this.scheduleNextAction();
  };

  nextHand = (): void => {
    if (this.disposed) return;
    this.flushPendingScoredHand();
    this.clearTimers();
    this.clearToast();
    this.pausedTrick = null;
    this.isReplayDeal = false;
    this.recordedDealKey = null;
    this.trickSnapshots = [];
    this.state = createGame({
      mode: this.state.mode,
      level: this.state.level,
      dealer: nextSeat(this.state.dealer),
      dealNumber: this.state.dealNumber + 1,
    });
    this.recordTrickSnapshotIfReady();
    this.emit();
    this.scheduleNextAction();
  };

  replayHand = (): void => {
    if (this.disposed) return;
    this.flushPendingScoredHand();
    this.clearTimers();
    this.clearToast();
    this.pausedTrick = null;
    this.isReplayDeal = true;
    this.trickSnapshots = [];
    this.state = replayGame(this.state);
    this.recordTrickSnapshotIfReady();
    this.emit();
    this.scheduleNextAction();
  };

  /**
   * Pauses pending bot/trick/singleton timers without permanently disposing the controller.
   * Safe for React StrictMode mount -> cleanup -> remount cycles.
   */
  pause = (): void => {
    if (this.disposed || this.paused) return;
    this.paused = true;
    this.clearTimers();
    this.clearToastTimer();
  };

  /**
   * Resumes bot/trick/singleton scheduling after a pause.
   */
  resume = (): void => {
    if (this.disposed) return;
    if (!this.paused) {
      this.reconcileToastOnResume();
      if (this.pausedTrick && this.trickPauseTimer === null) {
        this.scheduleTrickPauseEnd();
      } else if (
        !this.pausedTrick &&
        this.botTimer === null &&
        this.singletonTimer === null
      ) {
        this.scheduleNextAction();
      }
      return;
    }
    this.paused = false;
    this.reconcileToastOnResume();
    if (this.pausedTrick) {
      this.scheduleTrickPauseEnd();
    } else {
      this.scheduleNextAction();
    }
  };

  dispose = (): void => {
    if (this.disposed) return;
    const flushed = this.flushPendingScoredHand();
    this.disposed = true;
    this.paused = true;
    this.clearTimers();
    this.clearToastTimer();
    this.toastExpiresAt = null;
    this.listeners.clear();
    if (flushed) {
      this.snapshot = this.buildSnapshot();
    }
  };

  // ---------------------------------------------------------------------------
  // Internal State Transitions & Timers
  // ---------------------------------------------------------------------------

  private getTimings(): ResolvedLocalGameTimings {
    const base = SPEED_TIMINGS[this.animationSpeed];
    const botMoveMs = this.timingOverrides?.botMoveMs ?? base.botMoveMs;
    const trickPauseMs = this.timingOverrides?.trickPauseMs ?? base.trickPauseMs;
    const singletonPlayMs =
      this.timingOverrides?.singletonPlayMs ?? base.singletonPlayMs;
    const trivialBotMoveMs =
      this.timingOverrides?.trivialBotMoveMs ??
      Math.min(botMoveMs, base.trivialBotMoveMs);
    const postTrickLeadMs =
      this.timingOverrides?.postTrickLeadMs ??
      Math.min(botMoveMs, base.postTrickLeadMs);
    return {
      botMoveMs,
      trickPauseMs,
      singletonPlayMs,
      trivialBotMoveMs,
      postTrickLeadMs,
    };
  }

  private isTrivialBotAction(): boolean {
    if (this.state.phase === 'playing') {
      const activeHand = this.state.hands[this.state.currentTurn];
      if (activeHand.length <= 1) return true;
      const legal = getLegalCards(activeHand, this.state.currentTrick);
      return legal.length <= 1;
    }
    if (this.state.phase === 'bidding') {
      const legalBids = getLegalBids(
        this.state.auction,
        this.state.level,
        this.state.currentTurn,
        this.state.revealedSeats,
      );
      return legalBids.length <= 1;
    }
    return false;
  }

  private recordTrickSnapshotIfReady(): void {
    if (this.state.phase === 'playing' && this.state.currentTrick.length === 0) {
      const idx = this.state.completedTricks.length;
      this.trickSnapshots[idx] = cloneGameState(this.state);
      this.trickSnapshots.length = idx + 1;
    }
  }

  private executeCardPlay(actorSeat: Seat, card: Card): void {
    try {
      const prevCompletedCount = this.state.completedTricks.length;
      const nextState = applyPlayCard(this.state, actorSeat, card);
      this.clearBotTimer();
      this.clearSingletonTimer();
      this.state = nextState;

      if (nextState.completedTricks.length > prevCompletedCount) {
        this.recordTrickSnapshotIfReady();

        if (
          getLevelConfig(nextState.level).factSheetMode === 'hide_after_trick_1' &&
          nextState.mode === 'bidding' &&
          prevCompletedCount === 0 &&
          nextState.completedTricks.length === 1
        ) {
          this.setToast(
            'Trick 1 complete — Fact Sheets flipped hidden!',
            'info',
          );
        }
        const latestTrick =
          nextState.completedTricks[nextState.completedTricks.length - 1] ?? null;
        if (latestTrick) {
          this.pausedTrick = latestTrick;
          this.emit();
          this.scheduleTrickPauseEnd();
          return;
        }
      }

      this.maybeRecordScore();
      this.emit();
      this.scheduleNextAction();
    } catch (err) {
      if (actorSeat === HUMAN_SEAT) {
        this.showToast(
          err instanceof Error ? err.message : 'That card cannot be played',
          'warning',
        );
      }
    }
  }

  private scheduleTrickPauseEnd(): void {
    this.clearTrickPauseTimer();
    if (this.disposed || this.paused) return;
    const { trickPauseMs } = this.getTimings();
    this.trickPauseTimer = setTimeout(() => {
      this.trickPauseTimer = null;
      if (this.disposed || this.paused) return;
      this.pausedTrick = null;
      this.maybeRecordScore();
      this.emit();
      this.scheduleNextAction(true);
    }, trickPauseMs);
  }

  private scheduleNextAction(afterTrickPause = false): void {
    this.clearBotTimer();
    this.clearSingletonTimer();
    if (this.disposed || this.paused || this.pausedTrick) return;
    if (this.state.phase === 'scored') return;

    const actor = this.getActiveControllerSeat();
    if (actor === null) return;

    if (actor === HUMAN_SEAT) {
      if (this.autoPlaySingletons && this.state.phase === 'playing') {
        const legal = getLegalCards(
          this.state.hands[this.state.currentTurn],
          this.state.currentTrick,
        );
        if (legal.length === 1) {
          const onlyCard = legal[0]!;
          const { singletonPlayMs } = this.getTimings();
          this.singletonTimer = setTimeout(() => {
            this.singletonTimer = null;
            if (
              this.disposed ||
              this.paused ||
              this.pausedTrick ||
              !this.autoPlaySingletons ||
              this.state.phase !== 'playing'
            ) {
              return;
            }
            const currentController = controllerOf(
              this.state.currentTurn,
              this.state.contract,
            );
            if (currentController !== HUMAN_SEAT) return;
            const currentLegal = getLegalCards(
              this.state.hands[this.state.currentTurn],
              this.state.currentTrick,
            );
            if (currentLegal.length === 1) {
              this.executeCardPlay(HUMAN_SEAT, currentLegal[0] ?? onlyCard);
            }
          }, singletonPlayMs);
        }
      }
      return;
    }

    const timings = this.getTimings();
    const trivial = this.isTrivialBotAction();
    let delayMs: number;
    if (
      afterTrickPause &&
      this.state.phase === 'playing' &&
      this.state.currentTrick.length === 0
    ) {
      delayMs = trivial
        ? Math.min(timings.postTrickLeadMs, timings.trivialBotMoveMs)
        : timings.postTrickLeadMs;
    } else if (trivial) {
      delayMs = timings.trivialBotMoveMs;
    } else {
      delayMs = timings.botMoveMs;
    }

    this.botTimer = setTimeout(() => {
      this.botTimer = null;
      if (this.disposed || this.paused || this.pausedTrick) return;
      this.runBotTurn(actor);
    }, delayMs);
  }

  private getActiveControllerSeat(): Seat | null {
    if (this.state.phase === 'scored') return null;
    if (this.state.phase === 'bidding') return this.state.currentTurn;
    if (this.state.phase === 'choose_strain') {
      return this.state.highestBid?.seat ?? this.state.currentTurn;
    }
    return controllerOf(this.state.currentTurn, this.state.contract);
  }

  private runBotTurn(botSeat: Seat): void {
    if (this.state.phase === 'bidding') {
      if (this.state.currentTurn !== botSeat) return;
      const botView = sanitizeViewForSeat(this.state, botSeat);
      const bid = this.bot.chooseBid(botView);
      const prevDealNumber = this.state.dealNumber;
      const rawNext = applyBid(this.state, botSeat, bid);
      const nextState = transferBotDeclarerToHuman(rawNext, this.seats);
      const tookOverFromPartner =
        rawNext.contract?.declarer !== nextState.contract?.declarer;
      this.state = nextState;
      if (this.state.dealNumber !== prevDealNumber) {
        this.isReplayDeal = false;
        this.recordedDealKey = null;
        this.trickSnapshots = [];
        this.setToast(
          `Everyone passed — dealing hand #${this.state.dealNumber}`,
          'info',
        );
      } else {
        if (this.state.phase === 'playing') {
          this.trickSnapshots = [];
          this.recordTrickSnapshotIfReady();
        }
        if (tookOverFromPartner) {
          this.setToast('Partner won the auction — you play the hand!', 'info');
        }
      }
      this.emit();
      this.scheduleNextAction();
      return;
    }

    if (this.state.phase === 'choose_strain') {
      if ((this.state.highestBid?.seat ?? this.state.currentTurn) !== botSeat) {
        return;
      }
      const botView = sanitizeViewForSeat(this.state, botSeat);
      const strain = this.bot.chooseStrain(botView);
      const rawNext = applyChooseStrain(this.state, botSeat, strain);
      const nextState = transferBotDeclarerToHuman(rawNext, this.seats);
      const tookOverFromPartner =
        rawNext.contract?.declarer !== nextState.contract?.declarer;
      this.state = nextState;
      if (this.state.phase === 'playing') {
        this.trickSnapshots = [];
        this.recordTrickSnapshotIfReady();
      }
      if (tookOverFromPartner) {
        this.setToast('Partner won the auction — you play the hand!', 'info');
      }
      this.emit();
      this.scheduleNextAction();
      return;
    }

    if (this.state.phase === 'playing') {
      const controller = controllerOf(this.state.currentTurn, this.state.contract);
      if (controller !== botSeat) return;
      const botView = sanitizeViewForSeat(this.state, botSeat);
      if (
        this.state.currentTrick.length === 0 &&
        this.state.contract?.declarer === botSeat &&
        botView.canClaimRemaining
      ) {
        const remainingTricks = this.state.hands[botSeat].length;
        try {
          const nextState = applyClaimRemainingTricks(this.state, botSeat);
          this.clearTimers();
          this.pausedTrick = null;
          this.state = nextState;
          this.maybeRecordScore();
          const botName =
            this.seats[botSeat].nickname ?? `${SEAT_FULL_NAMES[botSeat]} Bot`;
          this.setToast(
            `${botName} claimed the remaining ${remainingTricks} tricks!`,
            'info',
          );
          this.emit();
          return;
        } catch {
          // Fall back to regular card play if claim unexpectedly fails
        }
      }
      const card = this.bot.chooseCard(botView);
      this.executeCardPlay(botSeat, card);
    }
  }

  private flushPendingScoredHand(): boolean {
    if (this.state.phase !== 'scored') return false;
    const hadPausedTrick = this.pausedTrick !== null;
    if (hadPausedTrick) {
      this.clearTrickPauseTimer();
      this.pausedTrick = null;
    }
    const prevHands = this.sessionScore.handsPlayed;
    this.maybeRecordScore();
    return hadPausedTrick || this.sessionScore.handsPlayed !== prevHands;
  }

  private maybeRecordScore(): void {
    if (this.pausedTrick) return;
    if (this.state.phase !== 'scored' || !this.state.score) return;
    if (this.isReplayDeal) return;

    const dealKey = `${this.state.dealNumber}:${this.state.seed}`;
    if (this.recordedDealKey === dealKey) return;
    this.recordedDealKey = dealKey;

    const score = this.state.score;
    const nsMade = score.declarerSide === 'NS' ? score.made : !score.made;
    const pointsDelta = score.nsDelta - score.ewDelta;

    this.sessionScore = {
      ns: this.sessionScore.ns + score.nsDelta,
      ew: this.sessionScore.ew + score.ewDelta,
      handsPlayed: this.sessionScore.handsPlayed + 1,
    };

    const entry: HandHistoryEntry = {
      id: `local-${this.state.dealNumber}-${this.state.seed}-${this.handHistory.length + 1}`,
      dealNumber: this.state.dealNumber,
      seed: this.state.seed,
      mode: this.state.mode,
      level: this.state.level,
      vulnerability: this.state.vulnerability,
      dealer: this.state.dealer,
      auction: this.state.auction.map((e) => ({ ...e })),
      score: {
        ...score,
        contract: { ...score.contract },
        breakdown: score.breakdown.map((b) => ({ ...b })),
      },
      allHands: cloneHands(this.state.initialHands),
      completedTricks: this.state.completedTricks.map((t) => ({
        ...t,
        plays: t.plays.map((p) => ({
          seat: p.seat,
          card: { suit: p.card.suit, rank: p.card.rank },
        })),
      })),
    };
    this.handHistory = [...this.handHistory, entry];

    this.onHandScored?.({
      made: nsMade,
      pointsDelta,
      score,
    });
  }

  private setToast(
    message: string,
    tone: ControllerToast['tone'] = 'warning',
    durationMs = 3200,
  ): void {
    this.toastCounter += 1;
    this.errorToast = {
      id: `local-toast-${this.toastCounter}`,
      message,
      tone,
    };
    this.toastExpiresAt = Date.now() + durationMs;
    this.scheduleToastDismiss(durationMs);
  }

  private scheduleToastDismiss(delayMs: number): void {
    this.clearToastTimer();
    if (this.disposed || this.paused) return;
    this.toastTimer = setTimeout(() => {
      this.toastTimer = null;
      this.toastExpiresAt = null;
      if (this.disposed) return;
      this.errorToast = null;
      this.emit();
    }, delayMs);
  }

  private reconcileToastOnResume(): void {
    if (this.errorToast === null || this.toastTimer !== null) return;
    const remainingMs =
      this.toastExpiresAt !== null ? this.toastExpiresAt - Date.now() : 3200;
    if (remainingMs <= 0) {
      this.errorToast = null;
      this.toastExpiresAt = null;
      this.emit();
    } else {
      this.scheduleToastDismiss(remainingMs);
    }
  }

  private showToast(
    message: string,
    tone: ControllerToast['tone'] = 'warning',
    durationMs = 3200,
  ): void {
    this.setToast(message, tone, durationMs);
    this.emit();
  }

  private clearBotTimer(): void {
    if (this.botTimer !== null) {
      clearTimeout(this.botTimer);
      this.botTimer = null;
    }
  }

  private clearTrickPauseTimer(): void {
    if (this.trickPauseTimer !== null) {
      clearTimeout(this.trickPauseTimer);
      this.trickPauseTimer = null;
    }
  }

  private clearSingletonTimer(): void {
    if (this.singletonTimer !== null) {
      clearTimeout(this.singletonTimer);
      this.singletonTimer = null;
    }
  }

  private clearToastTimer(): void {
    if (this.toastTimer !== null) {
      clearTimeout(this.toastTimer);
      this.toastTimer = null;
    }
  }

  private clearToast(): void {
    this.clearToastTimer();
    this.toastExpiresAt = null;
    this.errorToast = null;
  }

  private clearTimers(): void {
    this.clearBotTimer();
    this.clearTrickPauseTimer();
    this.clearSingletonTimer();
  }

  private buildSnapshot(): LocalGameSnapshot {
    const baseView = sanitizeViewForSeat(this.state, HUMAN_SEAT);

    // While pausing on a completed 4-card trick, keep all 4 cards visible on PlayArena
    // with the winning highlight and lock player input until the pause clears/skips.
    const view: SanitizedGameView = this.pausedTrick
      ? {
          ...baseView,
          phase: 'playing',
          currentTrick: this.pausedTrick.plays.map((p) => ({
            seat: p.seat,
            card: { suit: p.card.suit, rank: p.card.rank },
          })),
          currentTurn: this.pausedTrick.winner,
          canAct: false,
          canClaimRemaining: false,
          legalCards: [],
          legalBids: [],
          score: null,
          allHands: null,
        }
      : baseView;

    return {
      view,
      seats: this.seats,
      mode: this.state.mode,
      level: this.state.level,
      isTrickPaused: this.pausedTrick !== null,
      sessionScore: this.sessionScore,
      handHistory: this.handHistory,
      errorToast: this.errorToast,
    };
  }

  private emit(): void {
    if (this.disposed) return;
    this.snapshot = this.buildSnapshot();
    for (const listener of this.listeners) {
      listener();
    }
  }
}
