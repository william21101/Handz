import {
  RANK_LABELS,
  applyBid,
  applyChooseStrain,
  applyClaimRemainingTricks,
  applyPlayCard,
  baselineBot,
  calculateHcp,
  cloneHands,
  controllerOf,
  createGame,
  determineTrickWinner,
  getLegalCards,
  nextSeat,
  parseContractBid,
  partnerOf,
  partnershipOf,
  replayGame,
  sanitizeViewForSeat,
  transferBotDeclarerToHuman,
  type BidValue,
  type BotStrategy,
  type Card,
  type CompletedTrick,
  type GameMode,
  type GameState,
  type HandScore,
  type HandzLevel,
  type SanitizedGameView,
  type Seat,
  type SeatInfo,
  type SessionScore,
  type Strain,
  type Suit,
} from '@handz/shared';
import {
  STRAIN_FULL_NAMES,
  SUIT_FULL_NAMES,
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
  canUndoTrick: boolean;
  sessionScore: SessionScore;
  handHistory: HandHistoryEntry[];
  hintCard: Card | null;
  errorToast: ControllerToast | null;
}

export interface LocalGameTimings {
  botMoveMs: number;
  trickPauseMs: number;
  singletonPlayMs: number;
}

export interface LocalGameControllerOptions {
  mode: GameMode;
  level?: HandzLevel;
  nickname?: string;
  animationSpeed?: AnimationSpeed;
  autoPlaySingletons?: boolean;
  seed?: number;
  dealer?: Seat;
  /** Optional preset deal hands (useful for deterministic tests). */
  hands?: Record<Seat, Card[]>;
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

const SPEED_TIMINGS: Record<AnimationSpeed, LocalGameTimings> = {
  normal: { botMoveMs: 450, trickPauseMs: 1300, singletonPlayMs: 260 },
  fast: { botMoveMs: 150, trickPauseMs: 500, singletonPlayMs: 130 },
};

const SUIT_SYMBOLS: Record<Suit, string> = {
  S: '♠',
  H: '♥',
  D: '♦',
  C: '♣',
};

function formatStrainCompact(strain: Strain): string {
  return strain === 'NT' ? 'NT' : SUIT_SYMBOLS[strain];
}

function formatCardCompact(card: Card): string {
  return `${RANK_LABELS[card.rank]}${SUIT_SYMBOLS[card.suit]}`;
}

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
 * undo/replay-from-trick, claim remaining, coach hints, and singleton auto-play.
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
  private hintCard: Card | null = null;
  private errorToast: ControllerToast | null = null;
  private toastCounter = 0;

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
    this.scheduleNextAction();
  };

  claimTricks = (): void => {
    if (this.disposed) return;
    if (this.pausedTrick || this.state.phase !== 'playing') return;
    try {
      const nextState = applyClaimRemainingTricks(this.state, HUMAN_SEAT);
      this.clearTimers();
      this.pausedTrick = null;
      this.hintCard = null;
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

  undoTrick = (): void => {
    if (this.disposed) return;
    const targetIdx = this.getUndoTargetTrickIndex();
    if (targetIdx === null) return;
    const saved = this.trickSnapshots[targetIdx];
    if (!saved) return;

    this.clearTimers();
    this.pausedTrick = null;
    this.hintCard = null;
    this.state = cloneGameState(saved);
    this.trickSnapshots.length = targetIdx + 1;
    this.setToast(`Rewound to Trick ${targetIdx + 1}`, 'info');
    this.emit();
    this.scheduleNextAction();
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

    this.clearTimers();
    this.pausedTrick = null;
    this.hintCard = null;
    this.isReplayDeal = true;
    this.state = targetState;
    this.trickSnapshots.length = targetIdx + 1;
    this.setToast(`Replaying from Trick ${targetIdx + 1}`, 'info');
    this.emit();
    this.scheduleNextAction();
  };

  requestHint = (): void => {
    if (this.disposed) return;
    if (this.pausedTrick || this.state.phase === 'scored') return;

    const view = sanitizeViewForSeat(this.state, HUMAN_SEAT);
    if (!view.canAct) {
      this.hintCard = null;
      this.showToast('Wait for your turn to request a hint.', 'info');
      return;
    }

    const { message, card } = this.buildCoachHint(view);
    this.hintCard = card ? { suit: card.suit, rank: card.rank } : null;
    this.showToast(message, 'info', 5200);
  };

  nextHand = (): void => {
    if (this.disposed) return;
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
    if (this.pausedTrick) {
      this.scheduleTrickPauseEnd();
    } else {
      this.scheduleNextAction();
    }
  };

  dispose = (): void => {
    if (this.disposed) return;
    this.disposed = true;
    this.paused = true;
    this.clearTimers();
    this.clearToastTimer();
    this.listeners.clear();
  };

  // ---------------------------------------------------------------------------
  // Internal State Transitions & Timers
  // ---------------------------------------------------------------------------

  private getTimings(): LocalGameTimings {
    const base = SPEED_TIMINGS[this.animationSpeed];
    return {
      botMoveMs: this.timingOverrides?.botMoveMs ?? base.botMoveMs,
      trickPauseMs: this.timingOverrides?.trickPauseMs ?? base.trickPauseMs,
      singletonPlayMs:
        this.timingOverrides?.singletonPlayMs ?? base.singletonPlayMs,
    };
  }

  private recordTrickSnapshotIfReady(): void {
    if (this.state.phase === 'playing' && this.state.currentTrick.length === 0) {
      const idx = this.state.completedTricks.length;
      this.trickSnapshots[idx] = cloneGameState(this.state);
      this.trickSnapshots.length = idx + 1;
    }
  }

  private getUndoTargetTrickIndex(): number | null {
    if (this.state.phase !== 'playing' && !this.pausedTrick) return null;
    if (this.pausedTrick) {
      const idx = this.pausedTrick.index;
      return this.trickSnapshots[idx] ? idx : null;
    }
    const completed = this.state.completedTricks.length;
    const humanPlayedInCurrentTrick = this.state.currentTrick.some(
      (p) => controllerOf(p.seat, this.state.contract) === HUMAN_SEAT,
    );
    if (humanPlayedInCurrentTrick) {
      return this.trickSnapshots[completed] ? completed : null;
    }
    if (completed > 0 && this.trickSnapshots[completed - 1]) {
      return completed - 1;
    }
    return null;
  }

  private executeCardPlay(actorSeat: Seat, card: Card): void {
    try {
      const prevCompletedCount = this.state.completedTricks.length;
      const nextState = applyPlayCard(this.state, actorSeat, card);
      this.clearBotTimer();
      this.clearSingletonTimer();
      this.hintCard = null;
      this.state = nextState;

      if (nextState.completedTricks.length > prevCompletedCount) {
        this.recordTrickSnapshotIfReady();

        if (
          nextState.level === 7 &&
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
      this.scheduleNextAction();
    }, trickPauseMs);
  }

  private scheduleNextAction(): void {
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

    const { botMoveMs } = this.getTimings();
    this.botTimer = setTimeout(() => {
      this.botTimer = null;
      if (this.disposed || this.paused || this.pausedTrick) return;
      this.runBotTurn(actor);
    }, botMoveMs);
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
      const card = this.bot.chooseCard(botView);
      this.executeCardPlay(botSeat, card);
    }
  }

  private buildCoachHint(view: SanitizedGameView): {
    message: string;
    card: Card | null;
  } {
    const hcp = calculateHcp(view.yourHand);
    const partner = partnerOf(HUMAN_SEAT);
    const partnerSheet = view.factSheets?.[partner] ?? null;
    const partnerHcp =
      partnerSheet && partnerSheet.visible && partnerSheet.hcp !== null
        ? partnerSheet.hcp
        : null;
    const combinedHcp = partnerHcp !== null ? hcp + partnerHcp : null;

    if (view.phase === 'bidding') {
      const recommended = this.bot.chooseBid(view);
      if (recommended === 'P') {
        return {
          message:
            combinedHcp !== null
              ? `Coach: Pass — ${combinedHcp} combined HCP (${hcp} yours) suggests stopping here.`
              : `Coach: Pass — with ${hcp} HCP, better to hold off for now.`,
          card: null,
        };
      }
      if (recommended === 'R') {
        return {
          message: `Coach: Reveal (R) — share your ${hcp} HCP and suit lengths so Partner can place the contract.`,
          card: null,
        };
      }
      if (recommended === 'X') {
        const partnerHasActed = view.auction.some(
          (e) => e.seat === partner && e.bid !== 'P',
        );
        const isTakeoutDouble =
          view.level === 9 &&
          !partnerHasActed &&
          view.highestBid !== null &&
          partnershipOf(view.highestBid.seat) !== partnershipOf(HUMAN_SEAT) &&
          view.highestBid.strain !== undefined &&
          view.highestBid.strain !== 'NT' &&
          view.highestBid.level <= 2;
        if (isTakeoutDouble) {
          return {
            message:
              'Coach: Takeout Double (X) — 12+ HCP with support for unbid suits; asks Partner to bid their best suit.',
            card: null,
          };
        }
        return {
          message: `Coach: Double (X) — your ${hcp} HCP puts opponents in danger of going down.`,
          card: null,
        };
      }
      if (recommended === 'XX') {
        return {
          message: `Coach: Redouble (XX) — your ${hcp} HCP suggests the contract is solid.`,
          card: null,
        };
      }

      if (view.level === 9 && recommended === '2C') {
        const hasPriorContractBid = view.auction.some(
          (e) => parseContractBid(e.bid) !== null,
        );
        if (!hasPriorContractBid) {
          return {
            message:
              'Coach: Open 2♣ — artificial strong forcing opening (22+ HCP).',
            card: null,
          };
        }
        const myPriorNonPass = view.auction.some(
          (e) => e.seat === HUMAN_SEAT && e.bid !== 'P',
        );
        const partnerFirstContract = view.auction.find(
          (e) => e.seat === partner && parseContractBid(e.bid) !== null,
        );
        if (!myPriorNonPass && partnerFirstContract?.bid === '1NT') {
          return {
            message:
              'Coach: Bid 2♣ (Stayman) — asks Partner if they hold a 4-card major.',
            card: null,
          };
        }
      }

      const parsed = parseContractBid(recommended);
      if (parsed && !parsed.strain) {
        const strengthNote =
          combinedHcp !== null
            ? `${combinedHcp} combined HCP`
            : `${hcp} HCP`;
        return {
          message: `Coach: Bid Level ${parsed.level} (${parsed.level + 6} tricks) — ${strengthNote} supports this contract.`,
          card: null,
        };
      }

      if (parsed && parsed.strain) {
        const label = `${parsed.level}${formatStrainCompact(parsed.strain)}`;
        if (parsed.strain === 'NT') {
          const strengthNote =
            combinedHcp !== null
              ? `${combinedHcp} combined HCP`
              : `${hcp} HCP`;
          return {
            message: `Coach: Bid ${label} — balanced strength (${strengthNote}) favors No Trump.`,
            card: null,
          };
        }
        const mySuitLen = view.yourHand.filter((c) => c.suit === parsed.strain).length;
        const partnerLen =
          partnerSheet?.visible && partnerSheet.suits
            ? partnerSheet.suits[parsed.strain]
            : null;
        const fitNote =
          partnerLen !== null
            ? `${mySuitLen + partnerLen}-card ${SUIT_FULL_NAMES[parsed.strain]} fit`
            : `${mySuitLen} ${SUIT_FULL_NAMES[parsed.strain]}`;
        return {
          message: `Coach: Bid ${label} — ${hcp} HCP with ${fitNote}.`,
          card: null,
        };
      }

      return { message: `Coach: Try ${recommended}.`, card: null };
    }

    if (view.phase === 'choose_strain') {
      const strain = this.bot.chooseStrain(view);
      if (strain === 'NT') {
        return {
          message: `Coach: Choose No Trump — balanced shape with ${hcp} HCP and no clear suit fit.`,
          card: null,
        };
      }
      const mySuitLen = view.yourHand.filter((c) => c.suit === strain).length;
      const partnerLen =
        partnerSheet?.visible && partnerSheet.suits
          ? partnerSheet.suits[strain]
          : null;
      const fitNote =
        partnerLen !== null
          ? `${mySuitLen + partnerLen}-card partnership fit`
          : `${mySuitLen} cards in your hand`;
      return {
        message: `Coach: Choose ${STRAIN_FULL_NAMES[strain]} (${SUIT_SYMBOLS[strain]}) — your strongest trump suit (${fitNote}).`,
        card: null,
      };
    }

    // Playing phase
    const card = this.bot.chooseCard(view);
    const label = formatCardCompact(card);
    const fromDummy =
      view.dummySeat !== null && view.currentTurn === view.dummySeat
        ? ' from Dummy'
        : '';

    if (view.legalCards.length === 1) {
      return {
        message: `Coach: Play ${label}${fromDummy} — only legal card.`,
        card,
      };
    }

    const trumpSuit: Suit | null =
      view.contract && view.contract.strain !== 'NT'
        ? view.contract.strain
        : null;

    if (view.currentTrick.length === 0) {
      if (trumpSuit && card.suit === trumpSuit) {
        return {
          message: `Coach: Lead ${label}${fromDummy} — draw opponents’ trumps.`,
          card,
        };
      }
      if (card.rank >= 13) {
        return {
          message: `Coach: Lead ${label}${fromDummy} — cash a high winner.`,
          card,
        };
      }
      return {
        message: `Coach: Lead ${label}${fromDummy} — build tricks in ${SUIT_FULL_NAMES[card.suit]}.`,
        card,
      };
    }

    const leadSuit = view.currentTrick[0]!.card.suit;
    if (card.suit !== leadSuit) {
      if (trumpSuit && card.suit === trumpSuit) {
        return {
          message: `Coach: Play ${label}${fromDummy} — ruff with trump to take the trick.`,
          card,
        };
      }
      return {
        message: `Coach: Discard ${label}${fromDummy} — void in ${SUIT_FULL_NAMES[leadSuit]}, pitch a loser.`,
        card,
      };
    }

    const wouldWin =
      view.contract !== null &&
      determineTrickWinner(
        [...view.currentTrick, { seat: view.currentTurn, card }],
        view.contract.strain,
      ) === view.currentTurn;

    if (wouldWin) {
      return {
        message: `Coach: Play ${label}${fromDummy} — follow ${SUIT_FULL_NAMES[leadSuit]} high to win the trick.`,
        card,
      };
    }
    return {
      message: `Coach: Play ${label}${fromDummy} — follow ${SUIT_FULL_NAMES[leadSuit]} low and conserve honors.`,
      card,
    };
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
    this.clearToastTimer();
    this.toastTimer = setTimeout(() => {
      this.toastTimer = null;
      if (this.disposed) return;
      this.errorToast = null;
      this.hintCard = null;
      this.emit();
    }, durationMs);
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
    this.errorToast = null;
    this.hintCard = null;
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
      canUndoTrick: this.getUndoTargetTrickIndex() !== null,
      sessionScore: this.sessionScore,
      handHistory: this.handHistory,
      hintCard:
        this.pausedTrick || this.state.phase !== 'playing'
          ? null
          : this.hintCard,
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
