import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import { AnimatePresence, motion } from 'framer-motion';
import { CheckCircle2 } from 'lucide-react';
import {
  BID_STRAIN_ORDER,
  getLevelConfig,
  makeStrainBid,
  type BidCall,
  type BidLevel,
  type BidValue,
  type Card,
  type ChatMessage,
  type QuickPhraseId,
  type SanitizedGameView,
  type Seat,
  type SeatInfo,
  type SessionScore,
  type Strain,
  type Suit,
} from '@handz/shared';
import {
  playAlertSound,
  playBidSound,
  playCardSound,
  playTrickWinSound,
  playTurnPingSound,
} from '../../utils/sound';
import { StaticPlayingCard } from '../cards/StaticPlayingCard';
import { Toast, type ToastTone } from '../common/Toast';
import { AuctionHistoryPopover } from './AuctionHistoryPopover';
import { BiddingDock } from './BiddingDock';
import { DummyPanel } from './DummyPanel';
import { FactSheetPill } from './FactSheetPill';
import { HandFan } from './HandFan';
import { HandHistoryDrawer } from './HandHistoryDrawer';
import { HelpOverlay, type HelpTab } from './HelpOverlay';
import { LastTrickMiniPopup } from './LastTrickMiniPopup';
import type { TeachingHelpContext } from './liveHelpEngine';
import { PlayArena } from './PlayArena';
import { PlayedCardsRow } from './PlayedCardsRow';
import { ScoringSheet } from './ScoringSheet';
import { SeatBadge } from './SeatBadge';
import { ShortcutsModal } from './ShortcutsModal';
import { StrainPicker } from './StrainPicker';
import { TableChatDrawer } from './TableChatDrawer';
import { TopBarHud } from './TopBarHud';
import { TurnBanner } from './TurnBanner';
import {
  SEAT_FULL_NAMES,
  cardKey,
  getDummySeat,
  getIllegalCardReason,
  getPartnership,
  getRelativeSeatMap,
  getTrickTarget,
  groupCardsBySuit,
  type HandHistoryEntry,
  type TableUiPreferences,
} from './tableUtils';

export interface GameTableProps {
  view: SanitizedGameView;
  seats: Record<Seat, SeatInfo>;
  prefs: TableUiPreferences;
  onChangePrefs: (patch: Partial<TableUiPreferences>) => void;
  onMakeBid?: (bid: BidValue) => void;
  onChooseStrain?: (strain: Strain) => void;
  onPlayCard?: (card: Card) => void;
  onNextHand?: () => void;
  onReplayHand?: () => void;
  onExit?: () => void;
  onSkipTrickPause?: () => void;
  isTrickPaused?: boolean;
  /** Optional claim, replay-from-trick, session score & share link hooks */
  onClaimTricks?: () => void;
  onReplayFromTrick?: (trickIndex: number) => void;
  sessionScore?: SessionScore | null;
  handHistory?: HandHistoryEntry[];
  dealShareUrl?: string | null;
  /** Multiplayer chat support */
  showChat?: boolean;
  allowFreeChat?: boolean;
  chatMessages?: ChatMessage[];
  unreadChatCount?: number;
  onSendChat?: (text: string) => void;
  onSendQuickPhrase?: (phraseId: QuickPhraseId) => void;
  onChatOpenChange?: (open: boolean) => void;
  /** Whether viewer is allowed to advance/replay deal (e.g., host in multiplayer or always true in solo) */
  canControlDeal?: boolean;
  /** Optional slot in TopBarHud (e.g., room code pill or tutorial step pill) */
  headerExtra?: ReactNode;
  /** Optional floating overlay (e.g., TutorialCoach) */
  overlay?: ReactNode;
  /** Optional cards to highlight with a spotlight ring (e.g., tutorial target card) */
  highlightedCards?: Card[];
  /** Optional externally driven toast message */
  externalToast?: { id: string; message: string; tone?: ToastTone } | null;
  /** Optional custom banner text override */
  customBannerText?: string;
  /** Whether to show the on-command Help (Rules & Advice) toggle (default: true; set false in Tutorial) */
  showHelp?: boolean;
  /** Whether Solo Advice (Light Green) is enabled inside HelpOverlay (default: true in Solo, false when showChat is true) */
  allowAdvice?: boolean;
  /** Optional teaching-hand context displayed in HelpOverlay */
  teachingContext?: TeachingHelpContext | null;
}

/**
 * BBO-style visual open-dummy cards for side opponents (Left or Right seat):
 * 4 upright horizontal overlapping suit rows stacked vertically (trump on top,
 * alternating colors in 2-color mode), left-to-right high-to-low so every rank
 * stays effortlessly readable without head-tilting.
 */
function SideDummyCards({
  seat,
  side,
  cards,
  trumpSuit,
  fourColorDeck,
  testId,
}: {
  seat: Seat;
  side: 'left' | 'right';
  cards: Card[];
  trumpSuit: Suit | null;
  fourColorDeck: boolean;
  testId?: string;
}) {
  const groups = groupCardsBySuit(cards, trumpSuit, fourColorDeck);
  if (groups.length === 0) return null;

  const rowOverlapMargin = 'calc(var(--hz-side-dummy-step) - var(--hz-side-dummy-w))';

  return (
    <div
      role="group"
      aria-label={`Dummy hand (${SEAT_FULL_NAMES[seat]}, ${cards.length} remaining)`}
      data-testid={testId}
      data-side-dummy-seat={seat}
      data-side-dummy-layout="horizontal-rows"
      className={`mt-1 flex max-w-full flex-col gap-1 sm:gap-1.5 ${
        side === 'left' ? 'items-start' : 'items-end'
      }`}
    >
      {groups.map((group) => {
        const isTrumpGroup = trumpSuit !== null && group.suit === trumpSuit;
        return (
          <div
            key={group.suit}
            data-side-dummy-suit-row={group.suit}
            className="flex flex-row items-center"
          >
            {group.cards.map((card, idxInGroup) => (
              <motion.div
                key={cardKey(card)}
                layout="position"
                transition={{
                  type: 'spring',
                  stiffness: 420,
                  damping: 30,
                }}
                style={{
                  zIndex: idxInGroup + 1,
                  marginLeft: idxInGroup > 0 ? rowOverlapMargin : undefined,
                }}
                className="relative shrink-0"
              >
                <StaticPlayingCard
                  card={card}
                  size="sideDummy"
                  fourColorDeck={fourColorDeck}
                  isTrump={isTrumpGroup}
                />
              </motion.div>
            ))}
          </div>
        );
      })}
    </div>
  );
}

/**
 * Complete responsive adaptive Bridge tabletop composed strictly from
 * presentational components typed against `@handz/shared`.
 * Reused identically across Solo Mode, Multiplayer Rooms, and the Playable Tutorial.
 */
export function GameTable({
  view,
  seats,
  prefs,
  onChangePrefs,
  onMakeBid,
  onChooseStrain,
  onPlayCard,
  onNextHand,
  onReplayHand,
  onExit,
  onSkipTrickPause,
  isTrickPaused = false,
  onClaimTricks,
  onReplayFromTrick,
  sessionScore = null,
  handHistory = [],
  dealShareUrl = null,
  showChat = false,
  allowFreeChat = false,
  chatMessages = [],
  unreadChatCount = 0,
  onSendChat,
  onSendQuickPhrase,
  onChatOpenChange,
  canControlDeal = true,
  headerExtra,
  overlay,
  highlightedCards = [],
  externalToast = null,
  customBannerText,
  showHelp = true,
  allowAdvice,
  teachingContext = null,
}: GameTableProps) {
  const effectiveAllowAdvice = allowAdvice ?? !showChat;
  const [peekingLastTrick, setPeekingLastTrick] = useState(false);
  const [auctionOpen, setAuctionOpen] = useState(false);
  const [shortcutsOpen, setShortcutsOpen] = useState(false);
  const [historyOpen, setHistoryOpen] = useState(false);
  const [chatOpen, setChatOpen] = useState(false);
  const [activePanel, setActivePanel] = useState<HelpTab | null>(
    showHelp && teachingContext
      ? effectiveAllowAdvice
        ? 'advice'
        : 'rules'
      : null,
  );
  const lastTeachingTitleRef = useRef<string | null>(teachingContext?.title ?? null);

  useEffect(() => {
    const nextTitle = teachingContext?.title ?? null;
    if (showHelp && nextTitle && nextTitle !== lastTeachingTitleRef.current) {
      setActivePanel(effectiveAllowAdvice ? 'advice' : 'rules');
    }
    lastTeachingTitleRef.current = nextTitle;
  }, [showHelp, teachingContext?.title, effectiveAllowAdvice]);

  // Never keep Advice panel open if allowAdvice becomes false (e.g., Multiplayer)
  useEffect(() => {
    if (!effectiveAllowAdvice && activePanel === 'advice') {
      setActivePanel('rules');
    }
  }, [effectiveAllowAdvice, activePanel]);

  const handleToggleCoach = useCallback(() => {
    if (!effectiveAllowAdvice) return;
    setActivePanel((prev) => (prev === 'advice' ? null : 'advice'));
  }, [effectiveAllowAdvice]);

  const handleToggleRules = useCallback(() => {
    setActivePanel((prev) => (prev === 'rules' ? null : 'rules'));
  }, []);
  const [localToast, setLocalToast] = useState<{
    message: string;
    tone: ToastTone;
  } | null>(null);
  const toastTimerRef = useRef<number | null>(null);

  // Keyboard bidding level sync with BiddingDock
  const selectedBidLevelRef = useRef<BidLevel>(1);
  const externalLevelSeqRef = useRef(0);
  const [externalLevelRequest, setExternalLevelRequest] = useState<{
    level: BidLevel;
    seq: number;
  } | null>(null);

  const handleSelectedBidLevelChange = useCallback((lvl: BidLevel) => {
    selectedBidLevelRef.current = lvl;
  }, []);

  const showToast = useCallback((message: string, tone: ToastTone = 'warning') => {
    setLocalToast({ message, tone });
    if (toastTimerRef.current !== null) {
      window.clearTimeout(toastTimerRef.current);
    }
    toastTimerRef.current = window.setTimeout(() => {
      setLocalToast(null);
      toastTimerRef.current = null;
    }, 2600);
  }, []);

  useEffect(() => {
    return () => {
      if (toastTimerRef.current !== null) {
        window.clearTimeout(toastTimerRef.current);
      }
    };
  }, []);

  // Close auction popover if a new deal has no auction yet
  useEffect(() => {
    if (view.auction.length === 0 && auctionOpen) {
      setAuctionOpen(false);
    }
  }, [view.auction.length, auctionOpen]);

  // Subtle synthesized Web Audio feedback on game state transitions
  const dealKey = `${view.dealNumber}:${view.mode}:${view.level}:${view.dealer}`;

  // Dismiss inline last-trick indicator when the next trick completes, phase changes, or deal changes
  // (keeps it visible while a live trick is in progress so you can compare both side by side)
  useEffect(() => {
    setPeekingLastTrick(false);
  }, [dealKey, view.phase, view.completedTricksCount, isTrickPaused]);
  const prevSoundRef = useRef<{
    dealKey: string;
    auctionLen: number;
    trickLen: number;
    completedCount: number;
    factSheetsFlipped: boolean;
  } | null>(null);

  useEffect(() => {
    const prev = prevSoundRef.current;
    prevSoundRef.current = {
      dealKey,
      auctionLen: view.auction.length,
      trickLen: view.currentTrick.length,
      completedCount: view.completedTricksCount,
      factSheetsFlipped: view.factSheetsFlipped,
    };

    if (!prev || !prefs.soundEnabled) return;
    if (prev.dealKey !== dealKey) return;

    if (view.factSheetsFlipped && !prev.factSheetsFlipped) {
      playAlertSound();
    } else if (view.completedTricksCount > prev.completedCount) {
      playTrickWinSound();
    } else if (view.currentTrick.length > prev.trickLen) {
      playCardSound();
    } else if (view.auction.length > prev.auctionLen) {
      playBidSound();
    }
  }, [
    dealKey,
    view.auction.length,
    view.currentTrick.length,
    view.completedTricksCount,
    view.factSheetsFlipped,
    prefs.soundEnabled,
  ]);

  // Gentle "your turn" chime in multiplayer when control transitions to viewer on the same deal
  const prevTurnRef = useRef<{ dealKey: string; canAct: boolean } | null>(null);

  useEffect(() => {
    const prev = prevTurnRef.current;
    prevTurnRef.current = { dealKey, canAct: view.canAct };

    if (!prev || !showChat || !prefs.soundEnabled) return;
    if (prev.dealKey !== dealKey) return;

    if (!prev.canAct && view.canAct) {
      playTurnPingSound();
    }
  }, [dealKey, view.canAct, showChat, prefs.soundEnabled]);

  // Duplicate-style quitted cards: every completed trick, except one still on display in the arena
  const allCompletedTricks =
    view.completedTricks && view.completedTricks.length > 0
      ? view.completedTricks
      : view.lastTrick && view.completedTricksCount === 1
        ? [view.lastTrick]
        : [];
  const quittedTricks =
    isTrickPaused && allCompletedTricks.length > 0
      ? allCompletedTricks.slice(0, -1)
      : allCompletedTricks;
  const peekTrick = quittedTricks[quittedTricks.length - 1] ?? view.lastTrick ?? null;
  const canPeekLastTrick = view.phase === 'playing' && peekTrick !== null;

  // Tabletop keyboard shortcuts (suppressed inside form fields and open modals)
  useEffect(() => {
    const strainKeyMap: Record<string, Strain> = {
      c: 'C',
      d: 'D',
      h: 'H',
      s: 'S',
      n: 'NT',
    };

    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.metaKey || e.ctrlKey || e.altKey) return;
      const target = e.target instanceof HTMLElement ? e.target : null;
      if (
        target &&
        (target.tagName === 'INPUT' ||
          target.tagName === 'TEXTAREA' ||
          target.tagName === 'SELECT' ||
          target.isContentEditable)
      ) {
        return;
      }

      const key = e.key.toLowerCase();
      const dealInspectorOpen = Boolean(
        document.querySelector('[data-testid="all-hands-inspector"]'),
      );
      const teachingModalOpen = Boolean(
        document.querySelector('[data-testid="teaching-hands-modal"]'),
      );
      const otherModalOpen =
        historyOpen || chatOpen || dealInspectorOpen || teachingModalOpen;

      if (
        e.key === 'Escape' &&
        peekingLastTrick &&
        !otherModalOpen &&
        !auctionOpen &&
        !shortcutsOpen
      ) {
        e.preventDefault();
        setPeekingLastTrick(false);
        return;
      }

      const isQuestionMark = e.key === '?' || (e.shiftKey && e.key === '/');
      if (isQuestionMark && !otherModalOpen && !auctionOpen) {
        e.preventDefault();
        setPeekingLastTrick(false);
        setShortcutsOpen((prev) => !prev);
        return;
      }

      const isStrainKeyActive =
        (view.phase === 'choose_strain' && view.canAct) ||
        (view.phase === 'bidding' &&
          view.canAct &&
          getLevelConfig(view.level).auctionKind === 'level_strain');
      if (
        key === 'h' &&
        showHelp &&
        !isStrainKeyActive &&
        !otherModalOpen &&
        !auctionOpen &&
        !shortcutsOpen
      ) {
        e.preventDefault();
        setActivePanel((prev) =>
          prev !== null ? null : effectiveAllowAdvice ? 'advice' : 'rules',
        );
        return;
      }

      if (key === 'l' && !otherModalOpen && !auctionOpen && !shortcutsOpen) {
        if (peekingLastTrick) {
          e.preventDefault();
          setPeekingLastTrick(false);
        } else if (canPeekLastTrick) {
          e.preventDefault();
          setPeekingLastTrick(true);
        }
        return;
      }

      if (key === 'a' && !otherModalOpen && !shortcutsOpen) {
        if (auctionOpen) {
          e.preventDefault();
          setAuctionOpen(false);
        } else if (view.auction.length > 0 && view.phase !== 'bidding') {
          e.preventDefault();
          setPeekingLastTrick(false);
          setAuctionOpen(true);
        }
        return;
      }

      if (
        auctionOpen ||
        shortcutsOpen ||
        historyOpen ||
        chatOpen ||
        dealInspectorOpen ||
        teachingModalOpen
      ) {
        return;
      }

      if (
        e.key === 'Enter' &&
        !e.repeat &&
        view.phase === 'scored' &&
        canControlDeal &&
        onNextHand
      ) {
        if (
          target?.closest('button, a, input, select, textarea, [role="dialog"]')
        ) {
          return;
        }
        e.preventDefault();
        onNextHand();
        return;
      }

      if (e.key === ' ' && isTrickPaused && onSkipTrickPause) {
        if (target?.closest('header, [role="dialog"]')) return;
        e.preventDefault();
        onSkipTrickPause();
        return;
      }

      if (view.phase === 'choose_strain' && view.canAct && onChooseStrain) {
        const strain = strainKeyMap[key];
        if (strain) {
          e.preventDefault();
          onChooseStrain(strain);
        }
        return;
      }

      if (view.phase === 'bidding' && view.canAct && onMakeBid) {
        const legalSet = new Set<BidCall>(view.legalBids);
        const config = getLevelConfig(view.level);

        if (key === 'p') {
          if (legalSet.has('P')) {
            e.preventDefault();
            onMakeBid('P');
          }
          return;
        }

        if (key === 'x') {
          if (legalSet.has('XX')) {
            e.preventDefault();
            onMakeBid('XX');
          } else if (legalSet.has('X')) {
            e.preventDefault();
            onMakeBid('X');
          }
          return;
        }

        if (key === 'r') {
          if (legalSet.has('R')) {
            e.preventDefault();
            onMakeBid('R');
          }
          return;
        }

        if (key >= '1' && key <= '7') {
          if (config.auctionKind === 'level_only') {
            const call = key as BidCall;
            if (legalSet.has(call)) {
              e.preventDefault();
              onMakeBid(call);
            }
          } else {
            const lvl = Number(key) as BidLevel;
            const hasLegalAtLevel = BID_STRAIN_ORDER.some((strain) =>
              legalSet.has(makeStrainBid(lvl, strain)),
            );
            if (hasLegalAtLevel) {
              e.preventDefault();
              selectedBidLevelRef.current = lvl;
              externalLevelSeqRef.current += 1;
              setExternalLevelRequest({
                level: lvl,
                seq: externalLevelSeqRef.current,
              });
            }
          }
          return;
        }

        if (config.auctionKind === 'level_strain') {
          const strain = strainKeyMap[key];
          if (strain) {
            const call = makeStrainBid(selectedBidLevelRef.current, strain);
            if (legalSet.has(call)) {
              e.preventDefault();
              onMakeBid(call);
            }
          }
        }
      }
    };

    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [
    peekingLastTrick,
    canPeekLastTrick,
    auctionOpen,
    shortcutsOpen,
    historyOpen,
    chatOpen,
    showHelp,
    effectiveAllowAdvice,
    isTrickPaused,
    onSkipTrickPause,
    canControlDeal,
    onNextHand,
    view.auction.length,
    view.phase,
    view.canAct,
    view.legalBids,
    view.level,
    onChooseStrain,
    onMakeBid,
  ]);

  const handleToggleChat = () => {
    setChatOpen((prev) => {
      const next = !prev;
      onChatOpenChange?.(next);
      return next;
    });
  };

  const handleCloseChat = () => {
    setChatOpen(false);
    onChatOpenChange?.(false);
  };

  const seatMap = getRelativeSeatMap(view.viewerSeat);
  const dummySeat = view.dummySeat ?? getDummySeat(view.contract);
  const declarerSeat = view.contract?.declarer ?? null;
  const trumpSuit: Suit | null =
    view.contract && view.contract.strain !== 'NT' ? view.contract.strain : null;

  const isPlayingPhase = view.phase === 'playing';
  const canPlayFromTopDummy =
    isPlayingPhase &&
    view.canAct &&
    dummySeat === seatMap.top &&
    view.currentTurn === seatMap.top;

  const canPlayFromBottomHand =
    isPlayingPhase &&
    view.canAct &&
    view.viewerSeat !== null &&
    view.currentTurn === view.viewerSeat;

  const handleIllegalBottomClick = (card: Card) => {
    const reason = getIllegalCardReason(
      card,
      view.currentTrick,
      view.phase,
      view.canAct,
      canPlayFromBottomHand,
    );
    if (prefs.soundEnabled) playAlertSound();
    showToast(reason, 'warning');
  };

  const handleIllegalDummyClick = (card: Card) => {
    const reason = getIllegalCardReason(
      card,
      view.currentTrick,
      view.phase,
      view.canAct,
      canPlayFromTopDummy,
    );
    if (prefs.soundEnabled) playAlertSound();
    showToast(reason, 'warning');
  };

  const showPlayedCardsRow =
    view.viewerSeat !== null && (view.phase === 'playing' || view.phase === 'scored');

  const handlePlayCardFromTable = (card: Card) => {
    if (peekingLastTrick) setPeekingLastTrick(false);
    onPlayCard?.(card);
  };

  const canClaimRemaining = Boolean(
    view.canClaimRemaining && onClaimTricks && isPlayingPhase,
  );

  // Trick counter values shown alongside the bottom viewer badge & played-cards row
  const viewerSide = view.viewerSeat ? getPartnership(view.viewerSeat) : 'NS';
  const ourTricks = viewerSide === 'NS' ? view.nsTricks : view.ewTricks;
  const theirTricks = viewerSide === 'NS' ? view.ewTricks : view.nsTricks;
  const declarerSide = view.contract ? getPartnership(view.contract.declarer) : null;
  const targetTricks = view.contract ? getTrickTarget(view.contract) : null;
  const defenseTarget = targetTricks ? 14 - targetTricks : null;
  const ourGoal =
    targetTricks !== null && defenseTarget !== null
      ? declarerSide === viewerSide
        ? targetTricks
        : defenseTarget
      : null;
  const hasTrickCounter = Boolean(view.contract && ourGoal !== null);

  const activeToastMessage = externalToast?.message ?? localToast?.message ?? null;
  const activeToastTone = externalToast?.tone ?? localToast?.tone ?? 'warning';

  const levelConfig = getLevelConfig(view.level);
  const showRemainingFactSheets =
    view.mode !== 'quick' && levelConfig.liveSuitCounts;
  const prominentFactSheets =
    view.mode !== 'quick' && levelConfig.prominentSuitCounts;
  const leftShowsSideDummy = Boolean(
    view.dummyRevealed &&
      dummySeat === seatMap.left &&
      view.dummyHand &&
      view.dummyHand.length > 0,
  );
  const rightShowsSideDummy = Boolean(
    view.dummyRevealed &&
      dummySeat === seatMap.right &&
      view.dummyHand &&
      view.dummyHand.length > 0,
  );

  return (
    <div
      data-theme={prefs.theme}
      data-testid="game-table"
      className="hz-table-canvas relative flex h-dvh w-full max-w-full flex-col overflow-hidden"
    >
      {/* Top HUD */}
      <TopBarHud
        view={view}
        prefs={prefs}
        onChangePrefs={onChangePrefs}
        onOpenAuctionHistory={() => setAuctionOpen(true)}
        onOpenShortcuts={() => setShortcutsOpen(true)}
        activePanel={showHelp ? activePanel : null}
        onToggleCoach={
          showHelp && effectiveAllowAdvice ? handleToggleCoach : undefined
        }
        onToggleRules={showHelp ? handleToggleRules : undefined}
        sessionScore={sessionScore}
        handHistoryCount={handHistory.length}
        onOpenHandHistory={() => setHistoryOpen(true)}
        showChat={showChat}
        unreadChatCount={unreadChatCount}
        onToggleChat={handleToggleChat}
        onExit={onExit}
        headerExtra={headerExtra}
      />

      {/* Turn / Phase Banner + Subtle Tabletop Action Pills */}
      <div className="flex shrink-0 flex-wrap items-center justify-center gap-x-2 gap-y-0.5 px-3 pt-1 pb-0.5 sm:gap-x-3 sm:pt-1.5">
        <TurnBanner
          view={view}
          seats={seats}
          customText={customBannerText}
          embedded
        />

        {canClaimRemaining && onClaimTricks && (
          <div
            data-testid="table-action-pills"
            className="flex flex-wrap items-center justify-center gap-1.5"
          >
            <button
              type="button"
              onClick={onClaimTricks}
              data-testid="claim-tricks-btn"
              className="inline-flex cursor-pointer items-center gap-1 rounded-full border border-[var(--hz-highlight)] bg-[var(--hz-accent-soft)] px-2.5 py-0.5 text-[11px] font-bold text-[var(--hz-highlight)] transition-colors hover:bg-[var(--hz-highlight)] hover:text-white hz-focus-ring"
            >
              <CheckCircle2 className="h-3 w-3" />
              Claim Remaining
            </button>
          </div>
        )}
      </div>

      {/* Main Responsive Tabletop Stage (locked to viewport height — no page scroll) */}
      <main className="mx-auto flex min-h-0 w-full max-w-6xl flex-1 flex-col justify-between gap-1 px-3 pb-[max(0.5rem,env(safe-area-inset-bottom))] pt-0.5 sm:gap-1.5 sm:px-6 sm:pb-[max(0.75rem,env(safe-area-inset-bottom))]">
        {/* Top / Partner / Dummy Zone */}
        <DummyPanel
          seat={seatMap.top}
          seatInfo={seats[seatMap.top]}
          cardCount={view.cardCounts[seatMap.top]}
          dummyHand={dummySeat === seatMap.top ? view.dummyHand : null}
          dummyRevealed={view.dummyRevealed}
          isDummySeat={dummySeat === seatMap.top}
          isDeclarerSeat={declarerSeat === seatMap.top}
          isDealer={view.dealer === seatMap.top}
          isActiveTurn={view.phase !== 'scored' && view.currentTurn === seatMap.top}
          canPlayFromDummy={canPlayFromTopDummy}
          legalCards={canPlayFromTopDummy ? view.legalCards : []}
          trumpSuit={trumpSuit}
          fourColorDeck={prefs.fourColorDeck}
          factSheet={view.factSheets?.[seatMap.top] ?? null}
          factSheetsFlipped={view.factSheetsFlipped}
          showRemainingFactSheet={showRemainingFactSheets}
          prominentFactSheet={prominentFactSheets}
          highlightedCards={canPlayFromTopDummy ? highlightedCards : []}
          tapToConfirm={prefs.tapToConfirm}
          onPlayCard={handlePlayCardFromTable}
          onIllegalCardClick={handleIllegalDummyClick}
        />

        {/* Middle Stage: Left Opponent | Center Arena / Auction / Scoring | Right Opponent */}
        <div className="flex min-h-0 flex-1 flex-col items-center justify-between gap-1 sm:gap-2 lg:grid lg:grid-cols-[290px_minmax(0,1fr)_290px] lg:items-stretch lg:gap-4">
          {/* Mobile / tablet compact opponent row (< lg) */}
          <div className="flex w-full max-w-md shrink-0 flex-col gap-1 lg:hidden">
            <div className="grid w-full grid-cols-2 items-start gap-1.5">
              <div className="flex min-w-0 flex-col items-start gap-1">
                <SeatBadge
                  seat={seatMap.left}
                  info={seats[seatMap.left]}
                  cardCount={view.cardCounts[seatMap.left]}
                  isActiveTurn={
                    view.phase !== 'scored' && view.currentTurn === seatMap.left
                  }
                  isDeclarer={declarerSeat === seatMap.left}
                  isDummy={dummySeat === seatMap.left}
                  isDealer={view.dealer === seatMap.left}
                  compact
                />
                {view.factSheets?.[seatMap.left] && (
                  <FactSheetPill
                    entry={view.factSheets[seatMap.left]}
                    flipped={view.factSheetsFlipped}
                    fourColorDeck={prefs.fourColorDeck}
                    showRemaining={showRemainingFactSheets}
                    prominent={prominentFactSheets}
                    compact={!prominentFactSheets}
                  />
                )}
              </div>

              <div className="flex min-w-0 flex-col items-end gap-1">
                <SeatBadge
                  seat={seatMap.right}
                  info={seats[seatMap.right]}
                  cardCount={view.cardCounts[seatMap.right]}
                  isActiveTurn={
                    view.phase !== 'scored' && view.currentTurn === seatMap.right
                  }
                  isDeclarer={declarerSeat === seatMap.right}
                  isDummy={dummySeat === seatMap.right}
                  isDealer={view.dealer === seatMap.right}
                  compact
                />
                {view.factSheets?.[seatMap.right] && (
                  <FactSheetPill
                    entry={view.factSheets[seatMap.right]}
                    flipped={view.factSheetsFlipped}
                    fourColorDeck={prefs.fourColorDeck}
                    showRemaining={showRemainingFactSheets}
                    prominent={prominentFactSheets}
                    compact={!prominentFactSheets}
                  />
                )}
              </div>
            </div>

            {view.dummyRevealed &&
              view.dummyHand &&
              view.dummyHand.length > 0 &&
              (dummySeat === seatMap.left || dummySeat === seatMap.right) && (
                <div
                  className={`flex w-full ${
                    dummySeat === seatMap.left
                      ? 'justify-start'
                      : 'justify-end'
                  }`}
                >
                  <SideDummyCards
                    seat={dummySeat}
                    side={dummySeat === seatMap.left ? 'left' : 'right'}
                    cards={view.dummyHand}
                    trumpSuit={trumpSuit}
                    fourColorDeck={prefs.fourColorDeck}
                    testId="side-dummy-panel-mobile"
                  />
                </div>
              )}
          </div>

          {/* Desktop Left Seat (>= lg) */}
          <div className="hidden min-w-0 lg:flex lg:flex-col lg:items-start lg:justify-center lg:gap-1.5">
            <SeatBadge
              seat={seatMap.left}
              info={seats[seatMap.left]}
              cardCount={view.cardCounts[seatMap.left]}
              isActiveTurn={
                view.phase !== 'scored' && view.currentTurn === seatMap.left
              }
              isDeclarer={declarerSeat === seatMap.left}
              isDummy={dummySeat === seatMap.left}
              isDealer={view.dealer === seatMap.left}
            />
            {view.factSheets?.[seatMap.left] && (
              <FactSheetPill
                entry={view.factSheets[seatMap.left]}
                flipped={view.factSheetsFlipped}
                fourColorDeck={prefs.fourColorDeck}
                showRemaining={showRemainingFactSheets}
                prominent={prominentFactSheets}
                orientation={
                  prominentFactSheets && !leftShowsSideDummy
                    ? 'vertical'
                    : 'horizontal'
                }
              />
            )}
            {view.dummyRevealed &&
              dummySeat === seatMap.left &&
              view.dummyHand &&
              view.dummyHand.length > 0 && (
                <SideDummyCards
                  seat={seatMap.left}
                  side="left"
                  cards={view.dummyHand}
                  trumpSuit={trumpSuit}
                  fourColorDeck={prefs.fourColorDeck}
                  testId="side-dummy-panel-left"
                />
              )}
          </div>

          {/* Center Focal Point: PlayArena scales to fit with zero scroll; Bidding/Scoring scroll if needed */}
          {isPlayingPhase ? (
            <div className="flex h-full min-h-0 w-full flex-1 items-center justify-center overflow-visible py-0.5">
              <PlayArena
                currentTrick={view.currentTrick}
                viewerSeat={view.viewerSeat}
                activeTurn={view.currentTurn}
                strain={view.contract?.strain ?? null}
                fourColorDeck={prefs.fourColorDeck}
                animationSpeed={prefs.animationSpeed}
                isTrickPaused={isTrickPaused}
                onSkipTrickPause={onSkipTrickPause}
              />
            </div>
          ) : (
            <div className="flex min-h-0 w-full flex-1 flex-col items-center overflow-y-auto hz-scroll py-0.5 lg:max-h-full lg:flex-initial lg:self-center">
              <div className="my-auto flex w-full justify-center">
                {view.phase === 'bidding' && (
                  <BiddingDock
                    auction={view.auction}
                    dealer={view.dealer}
                    currentTurn={view.currentTurn}
                    highestBid={view.highestBid}
                    legalBids={view.legalBids}
                    canAct={view.canAct}
                    seats={seats}
                    level={view.level}
                    fourColorDeck={prefs.fourColorDeck}
                    onMakeBid={(bid) => onMakeBid?.(bid)}
                    externalLevelRequest={externalLevelRequest}
                    onSelectedLevelChange={handleSelectedBidLevelChange}
                    coachOpen={showHelp && effectiveAllowAdvice && activePanel === 'advice'}
                    onToggleCoach={
                      showHelp && effectiveAllowAdvice
                        ? handleToggleCoach
                        : undefined
                    }
                  />
                )}

                {view.phase === 'choose_strain' && (
                  <StrainPicker
                    highestBid={view.highestBid}
                    currentTurn={view.currentTurn}
                    canAct={view.canAct}
                    yourHand={view.yourHand}
                    seats={seats}
                    fourColorDeck={prefs.fourColorDeck}
                    onChooseStrain={(strain) => onChooseStrain?.(strain)}
                  />
                )}

                {view.phase === 'scored' && view.score && (
                  <ScoringSheet
                    score={view.score}
                    allHands={view.allHands}
                    completedTricks={view.completedTricks ?? null}
                    auction={view.auction}
                    dealer={view.dealer}
                    level={view.level}
                    vulnerability={view.vulnerability}
                    allowAdvice={effectiveAllowAdvice}
                    dealShareUrl={dealShareUrl}
                    onReplayFromTrick={onReplayFromTrick}
                    seats={seats}
                    viewerSeat={view.viewerSeat}
                    fourColorDeck={prefs.fourColorDeck}
                    canControlDeal={canControlDeal}
                    onNextHand={onNextHand}
                    onReplayHand={onReplayHand}
                  />
                )}
              </div>
            </div>
          )}

          {/* Desktop Right Seat (>= lg) */}
          <div className="hidden min-w-0 lg:flex lg:flex-col lg:items-end lg:justify-center lg:gap-1.5">
            <SeatBadge
              seat={seatMap.right}
              info={seats[seatMap.right]}
              cardCount={view.cardCounts[seatMap.right]}
              isActiveTurn={
                view.phase !== 'scored' && view.currentTurn === seatMap.right
              }
              isDeclarer={declarerSeat === seatMap.right}
              isDummy={dummySeat === seatMap.right}
              isDealer={view.dealer === seatMap.right}
            />
            {view.factSheets?.[seatMap.right] && (
              <FactSheetPill
                entry={view.factSheets[seatMap.right]}
                flipped={view.factSheetsFlipped}
                fourColorDeck={prefs.fourColorDeck}
                showRemaining={showRemainingFactSheets}
                prominent={prominentFactSheets}
                orientation={
                  prominentFactSheets && !rightShowsSideDummy
                    ? 'vertical'
                    : 'horizontal'
                }
              />
            )}
            {view.dummyRevealed &&
              dummySeat === seatMap.right &&
              view.dummyHand &&
              view.dummyHand.length > 0 && (
                <SideDummyCards
                  seat={seatMap.right}
                  side="right"
                  cards={view.dummyHand}
                  trumpSuit={trumpSuit}
                  fourColorDeck={prefs.fourColorDeck}
                  testId="side-dummy-panel-right"
                />
              )}
          </div>
        </div>

        {/* Bottom / Viewer Hand Zone */}
        <div className="relative flex shrink-0 flex-col items-center gap-1">
          {/* Fallback centered mini-compass popup when PlayedCardsRow has no anchored card (e.g. spectator pressing L) */}
          <AnimatePresence>
            {peekingLastTrick &&
              peekTrick &&
              isPlayingPhase &&
              (!showPlayedCardsRow || quittedTricks.length === 0) && (
                <div className="pointer-events-none absolute bottom-full left-1/2 z-30 mb-2 -translate-x-1/2">
                  <LastTrickMiniPopup
                    trick={peekTrick}
                    viewerSeat={view.viewerSeat}
                    seats={seats}
                    fourColorDeck={prefs.fourColorDeck}
                    onDismiss={() => setPeekingLastTrick(false)}
                  />
                </div>
              )}
          </AnimatePresence>

          <div className="flex flex-wrap items-center justify-center gap-x-2.5 gap-y-1">
            <SeatBadge
              seat={seatMap.bottom}
              info={seats[seatMap.bottom]}
              cardCount={view.cardCounts[seatMap.bottom]}
              isActiveTurn={
                view.phase !== 'scored' && view.currentTurn === seatMap.bottom
              }
              isDeclarer={declarerSeat === seatMap.bottom}
              isDummy={dummySeat === seatMap.bottom}
              isDealer={view.dealer === seatMap.bottom}
              isViewer={view.viewerSeat === seatMap.bottom}
              compact
            />
            {hasTrickCounter && ourGoal !== null && (
              <div
                data-testid="contract-progress-meter"
                className="flex shrink-0 items-center gap-1.5 text-xs font-medium tabular-nums sm:text-sm"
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
            {view.factSheets?.[seatMap.bottom] && (
              <FactSheetPill
                entry={view.factSheets[seatMap.bottom]}
                flipped={view.factSheetsFlipped}
                fourColorDeck={prefs.fourColorDeck}
                showRemaining={showRemainingFactSheets}
                prominent={prominentFactSheets}
              />
            )}
            {showPlayedCardsRow && view.viewerSeat !== null && (
              <PlayedCardsRow
                key={dealKey}
                tricks={quittedTricks}
                viewerSeat={view.viewerSeat}
                seats={seats}
                fourColorDeck={prefs.fourColorDeck}
                animationSpeed={prefs.animationSpeed}
                isPeekingLastTrick={peekingLastTrick && isPlayingPhase}
                onPeekLastTrick={
                  isPlayingPhase && quittedTricks.length > 0
                    ? () => setPeekingLastTrick((prev) => !prev)
                    : undefined
                }
                onDismissPeek={() => setPeekingLastTrick(false)}
              />
            )}
          </div>

          {view.phase === 'scored' ? null : view.viewerSeat !== null ? (
            <HandFan
              cards={view.yourHand}
              legalCards={canPlayFromBottomHand ? view.legalCards : []}
              isActiveTurn={canPlayFromBottomHand}
              fourColorDeck={prefs.fourColorDeck}
              trumpSuit={trumpSuit}
              highlightedCards={canPlayFromBottomHand ? highlightedCards : []}
              tapToConfirm={prefs.tapToConfirm}
              onPlayCard={handlePlayCardFromTable}
              onIllegalCardClick={handleIllegalBottomClick}
              label={
                dummySeat === view.viewerSeat
                  ? 'Your hand (Dummy)'
                  : 'Your hand'
              }
            />
          ) : (
            <div className="py-3 text-xs font-medium text-[var(--hz-text-muted)]">
              Spectator view — cards are hidden until hand completes
            </div>
          )}
        </div>
      </main>

      {/* Floating AI Coach / Advice (Solo-only, Light Green) & Rules (Dark Green) Panel */}
      {showHelp && (
        <HelpOverlay
          open={activePanel !== null}
          activeTab={activePanel ?? (effectiveAllowAdvice ? 'advice' : 'rules')}
          onTabChange={(nextTab) => setActivePanel(nextTab)}
          view={view}
          seats={seats}
          fourColorDeck={prefs.fourColorDeck}
          allowAdvice={effectiveAllowAdvice}
          teachingContext={teachingContext}
          onClose={() => setActivePanel(null)}
        />
      )}

      {/* Optional Tutorial Coach / Custom Overlay */}
      {overlay}

      {/* Auction History Modal */}
      <AuctionHistoryPopover
        open={auctionOpen}
        auction={view.auction}
        dealer={view.dealer}
        contract={view.contract}
        seats={seats}
        fourColorDeck={prefs.fourColorDeck}
        onClose={() => setAuctionOpen(false)}
      />

      {/* Keyboard Shortcuts Modal */}
      <ShortcutsModal
        open={shortcutsOpen}
        onClose={() => setShortcutsOpen(false)}
      />

      {/* Session Score & Hand History Drawer */}
      <HandHistoryDrawer
        open={historyOpen}
        sessionScore={sessionScore}
        handHistory={handHistory}
        seats={seats}
        viewerSeat={view.viewerSeat}
        fourColorDeck={prefs.fourColorDeck}
        allowAdvice={effectiveAllowAdvice}
        onClose={() => setHistoryOpen(false)}
      />

      {/* Multiplayer Chat Drawer */}
      {showChat && (
        <TableChatDrawer
          open={chatOpen}
          messages={chatMessages}
          allowFreeChat={allowFreeChat}
          onClose={handleCloseChat}
          onSendQuickPhrase={onSendQuickPhrase}
          onSendChat={onSendChat}
        />
      )}

      {/* Micro-Toast Feedback */}
      <Toast
        message={activeToastMessage}
        tone={activeToastTone}
        onDismiss={externalToast ? undefined : () => setLocalToast(null)}
      />
    </div>
  );
}
