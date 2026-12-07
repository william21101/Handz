import { useEffect, useMemo, useRef, useState } from 'react';
import { AnimatePresence, motion } from 'framer-motion';
import {
  AlertCircle,
  BookOpen,
  Check,
  Code2,
  Lightbulb,
  Link2,
  Play,
  Sparkles,
  Upload,
  X,
} from 'lucide-react';
import {
  BID_LEVELS,
  HANDZ_LEVELS,
  LEVEL_CONFIGS,
  RANK_LABELS,
  SEATS,
  STRAINS,
  SUITS,
  calculateHcp,
  decodeTeachingDealParams,
  encodeDealCode,
  encodeTeachingDealParams,
  formatContractCode,
  formatHandsAsPbn,
  parseBridgeDeal,
  type BidLevel,
  type BridgeDealFormat,
  type Card,
  type Contract,
  type HandzLevel,
  type ParsedBridgeDeal,
  type Seat,
  type Strain,
  type Suit,
  type TeachingDealUrlPayload,
} from '@handz/shared';
import { TEACHING_HANDS, type TeachingHand } from '../../data/teachingHands';
import { SuitIcon } from '../cards/SuitIcon';
import { useFocusTrap } from '../common/useFocusTrap';
import { SEAT_FULL_NAMES, SUIT_FULL_NAMES } from './tableUtils';

export interface TeachingHandsModalProps {
  open: boolean;
  fourColorDeck: boolean;
  initialTab?: 'lessons' | 'import';
  initialLevelFilter?: HandzLevel | 'all';
  onPlayTeachingHand: (hand: TeachingHand) => void;
  onPlayCustomDeal: (payload: TeachingDealUrlPayload) => void;
  onClose: () => void;
}

const FORMAT_LABELS: Record<BridgeDealFormat, string> = {
  bbo_url: 'BBO URL',
  lin: 'LIN',
  pbn: 'PBN',
  handz_code: 'Handz Code',
};

const VULNERABILITY_LABELS: Record<string, string> = {
  none: 'None',
  NS: 'N–S Vul',
  EW: 'E–W Vul',
  both: 'Both Vul',
};

// Verified 52-card BBO Handviewer sample URL with title (ah|) & commentary note (nt|)
const SAMPLE_BBO_LIN =
  'st||md|3SQT74HAT96D953CA2,S63H752DQJT8CJ765,SAKJ2HQ84D762CT93,|rh||ah|Counting Suits & Finesse|sv|o|nt|Watch opponents’ suit counters drop before deciding how to play your high cards.|';
const SAMPLE_BBO_URL = `https://www.bridgebase.com/tools/handviewer.html?lin=${encodeURIComponent(SAMPLE_BBO_LIN)}`;

function isHandzLevel(value: number): value is HandzLevel {
  return (
    Number.isInteger(value) &&
    value >= HANDZ_LEVELS[0] &&
    value <= HANDZ_LEVELS[HANDZ_LEVELS.length - 1]!
  );
}

function splitNonEmptyLines(text: string): string[] {
  return text
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line.length > 0);
}

function slugifyTitle(raw: string): string {
  return raw
    .toLowerCase()
    .trim()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 48);
}

function copyTextToClipboard(text: string): void {
  try {
    const result = navigator.clipboard?.writeText?.(text);
    if (result && typeof result.catch === 'function') {
      result.catch(() => {});
    }
  } catch {
    // Ignore clipboard errors in restricted environments
  }
}

function tryDecodeHandzShareUrl(input: string): TeachingDealUrlPayload | null {
  const trimmed = input.trim();
  if (!trimmed.includes('deal=')) {
    return null;
  }
  try {
    const qIdx = trimmed.indexOf('?');
    const queryStr = qIdx >= 0 ? trimmed.slice(qIdx + 1) : trimmed;
    const hashIdx = queryStr.indexOf('#');
    const cleanQuery = hashIdx >= 0 ? queryStr.slice(0, hashIdx) : queryStr;
    return decodeTeachingDealParams(new URLSearchParams(cleanQuery));
  } catch {
    return null;
  }
}

function PreviewSeatBox({
  seat,
  cards,
  isDealer,
  fourColorDeck,
}: {
  seat: Seat;
  cards: readonly Card[];
  isDealer: boolean;
  fourColorDeck: boolean;
}) {
  const bySuit = useMemo(() => {
    const map: Record<Suit, Card[]> = { S: [], H: [], D: [], C: [] };
    for (const card of cards) {
      map[card.suit].push(card);
    }
    for (const suit of SUITS) {
      map[suit].sort((a, b) => b.rank - a.rank);
    }
    return map;
  }, [cards]);

  const hcp = useMemo(() => calculateHcp(cards), [cards]);
  const shapeLabel = useMemo(
    () => SUITS.map((suit) => bySuit[suit].length).join('-'),
    [bySuit],
  );

  return (
    <div
      data-testid={`import-preview-${seat}`}
      className="rounded-xl border border-[var(--hz-border)] bg-[var(--hz-surface)] px-3 py-2"
    >
      <div className="mb-1.5 flex flex-wrap items-center justify-between gap-x-2 gap-y-0.5 text-xs">
        <div className="flex items-center gap-1.5">
          <span className="font-mono text-[11px] font-bold text-[var(--hz-text-muted)]">
            {seat}
          </span>
          <span className="font-semibold text-[var(--hz-text)]">
            {SEAT_FULL_NAMES[seat]}
          </span>
          {isDealer && (
            <span className="rounded bg-[var(--hz-accent)] px-1.5 py-0.25 text-[10px] font-bold uppercase text-[var(--hz-accent-text)]">
              Dealer
            </span>
          )}
        </div>
        <div className="flex items-center gap-1.5 tabular-nums">
          <span
            data-testid={`import-shape-${seat}`}
            className="font-mono text-[10px] text-[var(--hz-text-muted)]"
            title="Suit lengths (♠-♥-♦-♣)"
          >
            {shapeLabel}
          </span>
          <span
            data-testid={`import-hcp-${seat}`}
            className="text-[11px] font-bold text-[var(--hz-text-secondary)]"
          >
            {hcp} HCP
          </span>
        </div>
      </div>

      <div className="space-y-0.5 text-xs tabular-nums">
        {SUITS.map((suit) => {
          const suitCards = bySuit[suit];
          return (
            <div
              key={suit}
              className="flex items-center justify-between gap-2 leading-snug"
            >
              <div className="flex min-w-0 items-center gap-1.5">
                <SuitIcon
                  suit={suit}
                  fourColorDeck={fourColorDeck}
                  surface="ui"
                  size={12}
                />
                <div className="flex flex-wrap items-center gap-x-1 font-bold text-[var(--hz-text)]">
                  {suitCards.length === 0 ? (
                    <span className="font-normal text-[var(--hz-text-muted)]/50">
                      —
                    </span>
                  ) : (
                    suitCards.map((c) => (
                      <span key={`${c.suit}-${c.rank}`}>
                        {RANK_LABELS[c.rank]}
                      </span>
                    ))
                  )}
                </div>
              </div>
              <span
                aria-label={`${suitCards.length} ${SUIT_FULL_NAMES[suit]}`}
                className={`shrink-0 font-mono text-[10px] font-semibold ${
                  suitCards.length === 0
                    ? 'text-[var(--hz-text-muted)]/40'
                    : 'text-[var(--hz-text-muted)]'
                }`}
              >
                {suitCards.length}
              </span>
            </div>
          );
        })}
      </div>
    </div>
  );
}

/**
 * Editorial Teaching Hands library & BBO Handviewer / LIN / PBN deal importer.
 */
export function TeachingHandsModal({
  open,
  fourColorDeck,
  initialTab = 'lessons',
  initialLevelFilter = 'all',
  onPlayTeachingHand,
  onPlayCustomDeal,
  onClose,
}: TeachingHandsModalProps) {
  const [activeTab, setActiveTab] = useState<'lessons' | 'import'>(initialTab);
  const [levelFilter, setLevelFilter] = useState<HandzLevel | 'all'>(
    initialLevelFilter,
  );

  // Import tab state
  const [rawInput, setRawInput] = useState('');
  const [selectedLevel, setSelectedLevel] = useState<HandzLevel>(1);
  const [dealer, setDealer] = useState<Seat>('N');
  const [contractMode, setContractMode] = useState<'auto' | 'custom'>('auto');
  const [contractLevel, setContractLevel] = useState<BidLevel>(1);
  const [contractStrain, setContractStrain] = useState<Strain>('NT');
  const [contractDeclarer, setContractDeclarer] = useState<Seat>('S');
  const [customTitle, setCustomTitle] = useState('');
  const [ruleNoteText, setRuleNoteText] = useState('');
  const [adviceNoteText, setAdviceNoteText] = useState('');
  const [copiedLink, setCopiedLink] = useState(false);
  const [copiedJson, setCopiedJson] = useState(false);

  const dialogRef = useRef<HTMLDivElement>(null);
  const copyLinkTimerRef = useRef<number | null>(null);
  const copyJsonTimerRef = useRef<number | null>(null);

  useFocusTrap(dialogRef, open);

  useEffect(() => {
    if (open) {
      setActiveTab(initialTab);
      setLevelFilter(initialLevelFilter);
      setCopiedLink(false);
      setCopiedJson(false);
    }
  }, [open, initialTab, initialLevelFilter]);

  useEffect(() => {
    return () => {
      if (copyLinkTimerRef.current !== null) {
        window.clearTimeout(copyLinkTimerRef.current);
      }
      if (copyJsonTimerRef.current !== null) {
        window.clearTimeout(copyJsonTimerRef.current);
      }
    };
  }, []);

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        onClose();
      }
    };
    document.addEventListener('keydown', onKeyDown);
    return () => document.removeEventListener('keydown', onKeyDown);
  }, [open, onClose]);

  // Available levels represented in TEACHING_HANDS (sorted ascending)
  const availableLevels = useMemo(() => {
    const set = new Set<HandzLevel>();
    for (const hand of TEACHING_HANDS) {
      set.add(hand.level);
    }
    return HANDZ_LEVELS.filter((lvl) => set.has(lvl));
  }, []);

  const filteredHands = useMemo(() => {
    if (levelFilter === 'all') {
      return TEACHING_HANDS;
    }
    return TEACHING_HANDS.filter((hand) => hand.level === levelFilter);
  }, [levelFilter]);

  // Live parse BBO URL / LIN / PBN / Handz code
  const { parsedDeal, parseError } = useMemo<{
    parsedDeal: ParsedBridgeDeal | null;
    parseError: string | null;
  }>(() => {
    const trimmed = rawInput.trim();
    if (!trimmed) {
      return { parsedDeal: null, parseError: null };
    }
    try {
      const parsed = parseBridgeDeal(trimmed);
      return { parsedDeal: parsed, parseError: null };
    } catch (err) {
      const message =
        err instanceof Error ? err.message : 'Unable to parse bridge deal.';
      return { parsedDeal: null, parseError: message };
    }
  }, [rawInput]);

  const handleImportInputChange = (nextValue: string) => {
    setRawInput(nextValue);
    setCopiedLink(false);
    setCopiedJson(false);

    const trimmed = nextValue.trim();
    if (!trimmed) {
      return;
    }

    try {
      const parsed = parseBridgeDeal(trimmed);
      setDealer(parsed.dealer);

      const handzParams =
        parsed.sourceFormat === 'handz_code'
          ? tryDecodeHandzShareUrl(trimmed)
          : null;

      if (handzParams) {
        if (handzParams.level !== undefined && isHandzLevel(handzParams.level)) {
          setSelectedLevel(handzParams.level);
        }
        if (handzParams.contract) {
          setContractMode('custom');
          setContractLevel(handzParams.contract.level);
          setContractStrain(handzParams.contract.strain);
          setContractDeclarer(handzParams.contract.declarer);
        } else {
          setContractMode('auto');
        }
        setCustomTitle(handzParams.title ?? '');
        setRuleNoteText((handzParams.ruleNotes ?? []).join('\n'));
        setAdviceNoteText((handzParams.adviceNotes ?? []).join('\n'));
      } else {
        setCustomTitle(parsed.title ?? '');
        setRuleNoteText('');
        setAdviceNoteText((parsed.notes ?? []).join('\n'));
      }
    } catch {
      // Keep user's current form settings while input is incomplete or invalid
    }
  };

  const handleClearImport = () => {
    setRawInput('');
    setCustomTitle('');
    setRuleNoteText('');
    setAdviceNoteText('');
    setContractMode('auto');
    setCopiedLink(false);
    setCopiedJson(false);
  };

  const activeCustomContract: Contract | undefined =
    selectedLevel === 1 && contractMode === 'custom'
      ? {
          level: contractLevel,
          strain: contractStrain,
          declarer: contractDeclarer,
        }
      : undefined;

  const buildCustomPayload = (): TeachingDealUrlPayload | null => {
    if (!parsedDeal) return null;
    const trimmedTitle = customTitle.trim();
    const ruleNotes = splitNonEmptyLines(ruleNoteText);
    const adviceNotes = splitNonEmptyLines(adviceNoteText);

    const payload: TeachingDealUrlPayload = {
      hands: parsedDeal.hands,
      dealer,
      level: selectedLevel,
    };
    if (activeCustomContract) {
      payload.contract = activeCustomContract;
    }
    if (trimmedTitle.length > 0) {
      payload.title = trimmedTitle;
    }
    if (ruleNotes.length > 0) {
      payload.ruleNotes = ruleNotes;
    }
    if (adviceNotes.length > 0) {
      payload.adviceNotes = adviceNotes;
    }
    return payload;
  };

  const handlePlayCustomDeal = () => {
    const payload = buildCustomPayload();
    if (!payload) return;
    onPlayCustomDeal(payload);
    onClose();
  };

  const handleCopyShareLink = () => {
    const payload = buildCustomPayload();
    if (!payload) return;
    const params = encodeTeachingDealParams(payload);
    const url = `${window.location.origin}/play?${params.toString()}`;
    copyTextToClipboard(url);
    setCopiedLink(true);
    if (copyLinkTimerRef.current !== null) {
      window.clearTimeout(copyLinkTimerRef.current);
    }
    copyLinkTimerRef.current = window.setTimeout(() => {
      setCopiedLink(false);
      copyLinkTimerRef.current = null;
    }, 2000);
  };

  const handleCopyJson = () => {
    if (!parsedDeal) return;
    const trimmedTitle = customTitle.trim();
    const ruleNotes = splitNonEmptyLines(ruleNoteText);
    const adviceNotes = splitNonEmptyLines(adviceNoteText);
    const dealCode = encodeDealCode(parsedDeal.hands);
    const fallbackSlug = `custom-${dealCode.slice(4, 10).toLowerCase()}`;

    const teachingHandObj: TeachingHand = {
      id: slugifyTitle(trimmedTitle) || fallbackSlug,
      title: trimmedTitle || 'Custom Teaching Hand',
      level: selectedLevel,
      concept: LEVEL_CONFIGS[selectedLevel].title,
      dealer,
      deal: formatHandsAsPbn(parsedDeal.hands, 'N'),
      ...(activeCustomContract ? { fixedContract: activeCustomContract } : {}),
      ruleNotes,
      adviceNotes,
      postHandTakeaway:
        adviceNotes[0] ??
        'Inspect all four hands and replay key tricks to compare lines of play.',
    };

    copyTextToClipboard(JSON.stringify(teachingHandObj, null, 2));
    setCopiedJson(true);
    if (copyJsonTimerRef.current !== null) {
      window.clearTimeout(copyJsonTimerRef.current);
    }
    copyJsonTimerRef.current = window.setTimeout(() => {
      setCopiedJson(false);
      copyJsonTimerRef.current = null;
    }, 2000);
  };

  return (
    <AnimatePresence>
      {open && (
        <motion.div
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          exit={{ opacity: 0 }}
          transition={{ duration: 0.14 }}
          onClick={onClose}
          className="fixed inset-0 z-50 flex items-center justify-center bg-[var(--hz-overlay)] p-2 sm:p-4"
        >
          <motion.div
            ref={dialogRef}
            tabIndex={-1}
            role="dialog"
            aria-modal="true"
            aria-label="Teaching hands and BBO hand import"
            data-testid="teaching-hands-modal"
            initial={{ opacity: 0, scale: 0.97 }}
            animate={{ opacity: 1, scale: 1 }}
            exit={{ opacity: 0, scale: 0.98 }}
            transition={{ duration: 0.15 }}
            onClick={(e) => e.stopPropagation()}
            className="flex max-h-[92dvh] w-full max-w-4xl flex-col overflow-hidden rounded-xl border-[1.5px] border-[var(--hz-border-strong)] bg-[var(--hz-bg)] shadow-[var(--hz-sheet-shadow)] focus:outline-none"
          >
            {/* Header */}
            <div className="flex shrink-0 items-start justify-between gap-3 border-b border-[var(--hz-border)] bg-[var(--hz-surface)] px-4 py-3 sm:px-5">
              <div>
                <h2 className="font-editorial text-lg font-bold text-[var(--hz-text)] sm:text-xl">
                  Teaching Hands &amp; BBO Import
                </h2>
                <p className="mt-0.5 text-xs text-[var(--hz-text-secondary)]">
                  Practice curated lesson deals or import any hand from Bridge
                  Base Online.
                </p>
              </div>
              <button
                type="button"
                onClick={onClose}
                aria-label="Close teaching hands modal"
                className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-full text-[var(--hz-text-secondary)] transition-colors hover:bg-[var(--hz-surface-hover)] hover:text-[var(--hz-text)] hz-focus-ring"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            {/* Tabs */}
            <div
              role="tablist"
              aria-label="Teaching hands views"
              className="flex shrink-0 items-center gap-1 border-b border-[var(--hz-border)] bg-[var(--hz-surface)] px-4 py-2 sm:px-5"
            >
              <button
                type="button"
                role="tab"
                aria-selected={activeTab === 'lessons'}
                data-testid="tab-lesson-hands"
                onClick={() => setActiveTab('lessons')}
                className={`inline-flex items-center gap-1.5 rounded-full border px-3.5 py-1.5 text-xs font-semibold transition-colors hz-focus-ring ${
                  activeTab === 'lessons'
                    ? 'border-[var(--hz-border-strong)] bg-[var(--hz-accent)] text-[var(--hz-accent-text)]'
                    : 'border-[var(--hz-border)] bg-[var(--hz-bg)] text-[var(--hz-text-secondary)] hover:border-[var(--hz-border-strong)] hover:text-[var(--hz-text)]'
                }`}
              >
                <BookOpen className="h-3.5 w-3.5" />
                <span>Lesson Hands</span>
                <span
                  className={`rounded-full px-1.5 py-0.25 text-[10px] font-bold tabular-nums ${
                    activeTab === 'lessons'
                      ? 'bg-white/20 text-[var(--hz-accent-text)]'
                      : 'bg-[var(--hz-surface-subtle)] text-[var(--hz-text-muted)]'
                  }`}
                >
                  {TEACHING_HANDS.length}
                </span>
              </button>

              <button
                type="button"
                role="tab"
                aria-selected={activeTab === 'import'}
                data-testid="tab-import-bbo"
                onClick={() => setActiveTab('import')}
                className={`inline-flex items-center gap-1.5 rounded-full border px-3.5 py-1.5 text-xs font-semibold transition-colors hz-focus-ring ${
                  activeTab === 'import'
                    ? 'border-[var(--hz-border-strong)] bg-[var(--hz-accent)] text-[var(--hz-accent-text)]'
                    : 'border-[var(--hz-border)] bg-[var(--hz-bg)] text-[var(--hz-text-secondary)] hover:border-[var(--hz-border-strong)] hover:text-[var(--hz-text)]'
                }`}
              >
                <Upload className="h-3.5 w-3.5" />
                <span>Import from BBO</span>
              </button>
            </div>

            {/* Body */}
            <div
              className={`min-h-0 flex-1 overflow-y-auto px-4 pt-4 sm:px-5 sm:pt-5 hz-scroll ${
                activeTab === 'lessons'
                  ? 'pb-[max(1rem,env(safe-area-inset-bottom))] sm:pb-[max(1.25rem,env(safe-area-inset-bottom))]'
                  : 'pb-4 sm:pb-5'
              }`}
            >
              {activeTab === 'lessons' ? (
                <div className="space-y-4">
                  {/* Level Filter Pills */}
                  <div
                    role="group"
                    aria-label="Filter lesson hands by level"
                    className="flex flex-wrap items-center gap-1.5"
                  >
                    <button
                      type="button"
                      data-testid="level-filter-all"
                      aria-pressed={levelFilter === 'all'}
                      onClick={() => setLevelFilter('all')}
                      className={`rounded-full border px-3 py-1 text-xs font-semibold transition-colors hz-focus-ring ${
                        levelFilter === 'all'
                          ? 'border-[var(--hz-border-strong)] bg-[var(--hz-accent)] text-[var(--hz-accent-text)]'
                          : 'border-[var(--hz-border)] bg-[var(--hz-surface)] text-[var(--hz-text-secondary)] hover:border-[var(--hz-border-strong)] hover:text-[var(--hz-text)]'
                      }`}
                    >
                      All
                    </button>
                    {availableLevels.map((lvl) => {
                      const active = levelFilter === lvl;
                      return (
                        <button
                          key={lvl}
                          type="button"
                          data-testid={`level-filter-${lvl}`}
                          aria-pressed={active}
                          onClick={() => setLevelFilter(lvl)}
                          className={`rounded-full border px-3 py-1 text-xs font-semibold tabular-nums transition-colors hz-focus-ring ${
                            active
                              ? 'border-[var(--hz-border-strong)] bg-[var(--hz-accent)] text-[var(--hz-accent-text)]'
                              : 'border-[var(--hz-border)] bg-[var(--hz-surface)] text-[var(--hz-text-secondary)] hover:border-[var(--hz-border-strong)] hover:text-[var(--hz-text)]'
                          }`}
                        >
                          Lvl {lvl}
                        </button>
                      );
                    })}
                  </div>

                  {/* Curated Lesson Cards */}
                  {filteredHands.length === 0 ? (
                    <div className="rounded-xl border border-[var(--hz-border)] bg-[var(--hz-surface)] p-6 text-center">
                      <p className="text-sm font-semibold text-[var(--hz-text)]">
                        No curated lesson hands for Level {levelFilter} yet.
                      </p>
                      <p className="mt-1 text-xs text-[var(--hz-text-secondary)]">
                        Browse all curated hands or import your own deal from
                        BBO.
                      </p>
                      <button
                        type="button"
                        onClick={() => setLevelFilter('all')}
                        className="mt-3 rounded-full border border-[var(--hz-border-strong)] bg-[var(--hz-accent)] px-3.5 py-1.5 text-xs font-semibold text-[var(--hz-accent-text)] hz-focus-ring"
                      >
                        Show All Hands
                      </button>
                    </div>
                  ) : (
                    <div className="space-y-3">
                      {filteredHands.map((hand) => {
                        const levelInfo = LEVEL_CONFIGS[hand.level];
                        return (
                          <article
                            key={hand.id}
                            data-testid={`teaching-hand-card-${hand.id}`}
                            className="rounded-xl border border-[var(--hz-border)] bg-[var(--hz-surface)] p-4 transition-colors hover:border-[var(--hz-border-strong)]/60"
                          >
                            <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
                              <div className="min-w-0 flex-1 space-y-1.5">
                                {/* Metadata badges */}
                                <div className="flex flex-wrap items-center gap-1.5">
                                  <span className="inline-flex items-center rounded-full border border-[var(--hz-border-strong)] bg-[var(--hz-bg)] px-2 py-0.5 text-[11px] font-bold tabular-nums text-[var(--hz-text)]">
                                    Lvl {hand.level}
                                  </span>
                                  <span className="text-[11px] font-medium text-[var(--hz-text-muted)]">
                                    {levelInfo.title}
                                  </span>

                                  {hand.fixedContract && (
                                    <span
                                      data-testid={`teaching-hand-contract-${hand.id}`}
                                      className="inline-flex items-center gap-1 rounded-full border border-[var(--hz-border)] bg-[var(--hz-surface-subtle)] px-2 py-0.5 text-[11px] font-bold tabular-nums text-[var(--hz-text)]"
                                    >
                                      {hand.fixedContract.level}
                                      <SuitIcon
                                        suit={hand.fixedContract.strain}
                                        fourColorDeck={fourColorDeck}
                                        surface="ui"
                                        size={12}
                                      />
                                      <span className="font-medium text-[var(--hz-text-muted)]">
                                        by {SEAT_FULL_NAMES[hand.fixedContract.declarer]}
                                      </span>
                                    </span>
                                  )}

                                  {hand.contributor && (
                                    <span className="text-[11px] text-[var(--hz-text-muted)]">
                                      · {hand.contributor}
                                    </span>
                                  )}
                                </div>

                                {/* Title & concept */}
                                <h3 className="font-editorial text-base font-bold text-[var(--hz-text)] sm:text-lg">
                                  {hand.title}
                                </h3>
                                <p className="text-xs leading-relaxed text-[var(--hz-text-secondary)] sm:text-sm">
                                  {hand.concept}
                                </p>
                              </div>

                              <button
                                type="button"
                                data-testid={`play-teaching-hand-${hand.id}`}
                                onClick={() => {
                                  onPlayTeachingHand(hand);
                                  onClose();
                                }}
                                className="inline-flex shrink-0 items-center justify-center gap-1.5 self-start rounded-full border border-[var(--hz-border-strong)] bg-[var(--hz-accent)] px-4 py-2 text-xs font-semibold text-[var(--hz-accent-text)] transition-opacity hover:opacity-88 hz-focus-ring"
                              >
                                <Play className="h-3.5 w-3.5 fill-current" />
                                <span>Play Hand</span>
                              </button>
                            </div>

                            {/* Rule (Dark Green) & Advice (Light Green) note preview chips */}
                            {(hand.ruleNotes.length > 0 ||
                              hand.adviceNotes.length > 0) && (
                              <div className="mt-3 grid grid-cols-1 gap-2 sm:grid-cols-2">
                                {hand.ruleNotes[0] && (
                                  <div
                                    data-note-kind="rule"
                                    className="flex items-start gap-2 rounded-lg border border-[var(--hz-rule-border,#164a28)] bg-[var(--hz-rule-bg,#e7f3eb)] px-2.5 py-2 text-xs text-[var(--hz-rule-text,#0f2e1a)]"
                                  >
                                    <span className="mt-0.5 inline-flex shrink-0 items-center gap-1 rounded bg-[var(--hz-rule-badge-bg,#164a28)] px-1.5 py-0.5 text-[10px] font-bold uppercase tracking-wide text-[var(--hz-rule-badge-text,#ffffff)]">
                                      <BookOpen className="h-2.5 w-2.5" />
                                      Rule
                                    </span>
                                    <span className="leading-snug">
                                      {hand.ruleNotes[0]}
                                    </span>
                                  </div>
                                )}

                                {hand.adviceNotes[0] && (
                                  <div
                                    data-note-kind="advice"
                                    className="flex items-start gap-2 rounded-lg border border-[var(--hz-advice-border,#68b874)] bg-[var(--hz-advice-bg,#eefaf0)] px-2.5 py-2 text-xs text-[var(--hz-advice-text,#1b4326)]"
                                  >
                                    <span className="mt-0.5 inline-flex shrink-0 items-center gap-1 rounded bg-[var(--hz-advice-badge-bg,#cdeed2)] px-1.5 py-0.5 text-[10px] font-bold uppercase tracking-wide text-[var(--hz-advice-badge-text,#184a26)]">
                                      <Lightbulb className="h-2.5 w-2.5" />
                                      Advice
                                    </span>
                                    <span className="leading-snug">
                                      {hand.adviceNotes[0]}
                                    </span>
                                  </div>
                                )}
                              </div>
                            )}
                          </article>
                        );
                      })}
                    </div>
                  )}
                </div>
              ) : (
                <div className="space-y-4">
                  {/* Instructions & Input */}
                  <div className="space-y-2">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <p className="text-xs leading-relaxed text-[var(--hz-text-secondary)] sm:text-sm">
                        Paste a Bridge Base Online (BBO) Handviewer link, LIN
                        string, or PBN deal to play it in Handz or share it as a
                        teaching hand.
                      </p>
                      <div className="flex items-center gap-1.5">
                        <button
                          type="button"
                          data-testid="try-sample-bbo-btn"
                          onClick={() => handleImportInputChange(SAMPLE_BBO_URL)}
                          className="inline-flex items-center gap-1 rounded-full border border-[var(--hz-border-strong)]/40 bg-[var(--hz-surface)] px-2.5 py-1 text-[11px] font-semibold text-[var(--hz-text)] transition-colors hover:border-[var(--hz-border-strong)] hover:bg-[var(--hz-surface-subtle)] hz-focus-ring"
                        >
                          <Sparkles className="h-3 w-3 text-[var(--hz-highlight)]" />
                          <span>Try Sample BBO Hand</span>
                        </button>
                        {rawInput.length > 0 && (
                          <button
                            type="button"
                            onClick={handleClearImport}
                            className="rounded-full border border-[var(--hz-border)] bg-[var(--hz-surface)] px-2.5 py-1 text-[11px] font-semibold text-[var(--hz-text-secondary)] transition-colors hover:border-[var(--hz-border-strong)] hover:text-[var(--hz-text)] hz-focus-ring"
                          >
                            Clear
                          </button>
                        )}
                      </div>
                    </div>

                    <textarea
                      id="bbo-import-textarea"
                      data-testid="bbo-import-input"
                      aria-label="BBO Handviewer URL, LIN string, or PBN deal"
                      rows={3}
                      value={rawInput}
                      onChange={(e) => handleImportInputChange(e.target.value)}
                      placeholder="https://www.bridgebase.com/tools/handviewer.html?lin=st%7C%7Cmd%7C3... or N:AKJ2.Q84.762.T93 ..."
                      className="w-full rounded-xl border border-[var(--hz-border-strong)]/40 bg-[var(--hz-surface)] px-3 py-2.5 font-mono text-xs text-[var(--hz-text)] placeholder:text-[var(--hz-text-muted)] focus:border-[var(--hz-border-strong)] focus:outline-none hz-focus-ring"
                    />

                    {parseError && (
                      <div
                        role="alert"
                        data-testid="bbo-import-error"
                        className="flex items-start gap-2 rounded-lg border border-[var(--hz-danger)]/50 bg-[var(--hz-danger-soft)] px-3 py-2 text-xs text-[var(--hz-danger)]"
                      >
                        <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" />
                        <span>{parseError}</span>
                      </div>
                    )}
                  </div>

                  {/* Parsed Deal Compass Preview & Configuration */}
                  {parsedDeal && (
                    <div className="space-y-4">
                      {/* 4-Seat Compass Preview */}
                      <section aria-label="Parsed 4-hand preview">
                        <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
                          <h3 className="text-[11px] font-bold uppercase tracking-wider text-[var(--hz-text-muted)]">
                            Parsed Deal Preview (52 Cards)
                          </h3>
                          <div className="flex flex-wrap items-center gap-1.5">
                            <span
                              data-testid="import-format-badge"
                              className="inline-flex items-center rounded-full border border-[var(--hz-border-strong)] bg-[var(--hz-surface)] px-2.5 py-0.5 text-[11px] font-bold text-[var(--hz-text)]"
                            >
                              {FORMAT_LABELS[parsedDeal.sourceFormat]}
                            </span>
                            {parsedDeal.vulnerability && (
                              <span className="rounded-full border border-[var(--hz-border)] bg-[var(--hz-surface-subtle)] px-2 py-0.5 text-[11px] font-semibold text-[var(--hz-text-secondary)]">
                                {VULNERABILITY_LABELS[parsedDeal.vulnerability] ??
                                  parsedDeal.vulnerability}
                              </span>
                            )}
                          </div>
                        </div>

                        <div
                          data-testid="import-compass-preview"
                          className="grid grid-cols-1 gap-2 sm:grid-cols-3 sm:items-center"
                        >
                          <div className="sm:col-start-2 sm:row-start-1">
                            <PreviewSeatBox
                              seat="N"
                              cards={parsedDeal.hands.N}
                              isDealer={dealer === 'N'}
                              fourColorDeck={fourColorDeck}
                            />
                          </div>

                          <div className="sm:col-start-1 sm:row-start-2">
                            <PreviewSeatBox
                              seat="W"
                              cards={parsedDeal.hands.W}
                              isDealer={dealer === 'W'}
                              fourColorDeck={fourColorDeck}
                            />
                          </div>

                          {/* Compass Center Summary */}
                          <div className="flex flex-col items-center justify-center rounded-xl border border-dashed border-[var(--hz-border)] bg-[var(--hz-surface-subtle)]/50 px-3 py-3 text-center sm:col-start-2 sm:row-start-2">
                            <span className="text-[10px] font-bold uppercase tracking-wider text-[var(--hz-text-muted)]">
                              NS / EW HCP
                            </span>
                            <span className="mt-0.5 font-editorial text-lg font-bold tabular-nums text-[var(--hz-text)]">
                              {calculateHcp(parsedDeal.hands.N) +
                                calculateHcp(parsedDeal.hands.S)}{' '}
                              –{' '}
                              {calculateHcp(parsedDeal.hands.E) +
                                calculateHcp(parsedDeal.hands.W)}
                            </span>
                            <span className="mt-1 text-[11px] text-[var(--hz-text-secondary)]">
                              Dealer:{' '}
                              <strong className="text-[var(--hz-text)]">
                                {SEAT_FULL_NAMES[dealer]}
                              </strong>
                            </span>
                            {activeCustomContract && (
                              <span className="mt-1 inline-flex items-center gap-1 rounded-full border border-[var(--hz-border-strong)]/40 bg-[var(--hz-surface)] px-2 py-0.5 text-[11px] font-bold tabular-nums text-[var(--hz-text)]">
                                {activeCustomContract.level}
                                <SuitIcon
                                  suit={activeCustomContract.strain}
                                  fourColorDeck={fourColorDeck}
                                  surface="ui"
                                  size={11}
                                />
                                <span>· {activeCustomContract.declarer}</span>
                              </span>
                            )}
                          </div>

                          <div className="sm:col-start-3 sm:row-start-2">
                            <PreviewSeatBox
                              seat="E"
                              cards={parsedDeal.hands.E}
                              isDealer={dealer === 'E'}
                              fourColorDeck={fourColorDeck}
                            />
                          </div>

                          <div className="sm:col-start-2 sm:row-start-3">
                            <PreviewSeatBox
                              seat="S"
                              cards={parsedDeal.hands.S}
                              isDealer={dealer === 'S'}
                              fourColorDeck={fourColorDeck}
                            />
                          </div>
                        </div>
                      </section>

                      {/* Level, Dealer & Level 1 Contract Settings */}
                      <section className="space-y-3 rounded-xl border border-[var(--hz-border)] bg-[var(--hz-surface)] p-3.5">
                        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                          <div>
                            <label
                              htmlFor="import-level-select"
                              className="mb-1 block text-[11px] font-bold uppercase tracking-wider text-[var(--hz-text-muted)]"
                            >
                              Handz Level (1–10)
                            </label>
                            <select
                              id="import-level-select"
                              data-testid="import-level-select"
                              value={selectedLevel}
                              onChange={(e) => {
                                const parsedNum = Number(e.target.value);
                                if (isHandzLevel(parsedNum)) {
                                  setSelectedLevel(parsedNum);
                                }
                              }}
                              className="w-full rounded-lg border border-[var(--hz-border)] bg-[var(--hz-bg)] px-2.5 py-1.5 text-xs font-semibold text-[var(--hz-text)] focus:border-[var(--hz-border-strong)] focus:outline-none hz-focus-ring"
                            >
                              {HANDZ_LEVELS.map((lvl) => (
                                <option key={lvl} value={lvl}>
                                  Level {lvl} — {LEVEL_CONFIGS[lvl].title}
                                </option>
                              ))}
                            </select>
                          </div>

                          <div>
                            <span className="mb-1 block text-[11px] font-bold uppercase tracking-wider text-[var(--hz-text-muted)]">
                              Dealer
                            </span>
                            <div
                              role="group"
                              aria-label="Select dealer"
                              className="grid grid-cols-4 gap-1"
                            >
                              {SEATS.map((seat) => {
                                const active = dealer === seat;
                                return (
                                  <button
                                    key={seat}
                                    type="button"
                                    data-testid={`import-dealer-${seat}`}
                                    aria-pressed={active}
                                    onClick={() => setDealer(seat)}
                                    className={`rounded-lg border py-1.5 text-xs font-bold transition-colors hz-focus-ring ${
                                      active
                                        ? 'border-[var(--hz-border-strong)] bg-[var(--hz-accent)] text-[var(--hz-accent-text)]'
                                        : 'border-[var(--hz-border)] bg-[var(--hz-bg)] text-[var(--hz-text-secondary)] hover:border-[var(--hz-border-strong)] hover:text-[var(--hz-text)]'
                                    }`}
                                  >
                                    {seat}
                                  </button>
                                );
                              })}
                            </div>
                          </div>
                        </div>

                        {/* Optional Level 1 Contract Picker */}
                        {selectedLevel === 1 && (
                          <div
                            data-testid="import-level1-contract-picker"
                            className="space-y-2.5 border-t border-[var(--hz-border)] pt-3"
                          >
                            <div className="flex flex-wrap items-center justify-between gap-2">
                              <span className="text-[11px] font-bold uppercase tracking-wider text-[var(--hz-text-muted)]">
                                Level 1 Contract
                              </span>
                              <div className="inline-flex items-center gap-1">
                                <button
                                  type="button"
                                  data-testid="import-contract-auto"
                                  aria-pressed={contractMode === 'auto'}
                                  onClick={() => setContractMode('auto')}
                                  className={`rounded-full border px-2.5 py-0.5 text-[11px] font-semibold transition-colors hz-focus-ring ${
                                    contractMode === 'auto'
                                      ? 'border-[var(--hz-border-strong)] bg-[var(--hz-accent)] text-[var(--hz-accent-text)]'
                                      : 'border-[var(--hz-border)] bg-[var(--hz-bg)] text-[var(--hz-text-secondary)] hover:border-[var(--hz-border-strong)]'
                                  }`}
                                >
                                  Auto
                                </button>
                                <button
                                  type="button"
                                  data-testid="import-contract-custom"
                                  aria-pressed={contractMode === 'custom'}
                                  onClick={() => setContractMode('custom')}
                                  className={`rounded-full border px-2.5 py-0.5 text-[11px] font-semibold transition-colors hz-focus-ring ${
                                    contractMode === 'custom'
                                      ? 'border-[var(--hz-border-strong)] bg-[var(--hz-accent)] text-[var(--hz-accent-text)]'
                                      : 'border-[var(--hz-border)] bg-[var(--hz-bg)] text-[var(--hz-text-secondary)] hover:border-[var(--hz-border-strong)]'
                                  }`}
                                >
                                  Custom
                                </button>
                              </div>
                            </div>

                            {contractMode === 'custom' && (
                              <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-3">
                                {/* Level 1–7 */}
                                <div>
                                  <span className="mb-1 block text-[10px] font-semibold text-[var(--hz-text-muted)]">
                                    Level
                                  </span>
                                  <div className="flex flex-wrap gap-1">
                                    {BID_LEVELS.map((lvl) => (
                                      <button
                                        key={lvl}
                                        type="button"
                                        data-testid={`import-contract-level-${lvl}`}
                                        aria-pressed={contractLevel === lvl}
                                        onClick={() => setContractLevel(lvl)}
                                        className={`h-7 w-7 rounded-md border text-xs font-bold tabular-nums transition-colors hz-focus-ring ${
                                          contractLevel === lvl
                                            ? 'border-[var(--hz-border-strong)] bg-[var(--hz-accent)] text-[var(--hz-accent-text)]'
                                            : 'border-[var(--hz-border)] bg-[var(--hz-bg)] text-[var(--hz-text)] hover:border-[var(--hz-border-strong)]'
                                        }`}
                                      >
                                        {lvl}
                                      </button>
                                    ))}
                                  </div>
                                </div>

                                {/* Strain */}
                                <div>
                                  <span className="mb-1 block text-[10px] font-semibold text-[var(--hz-text-muted)]">
                                    Strain
                                  </span>
                                  <div className="flex flex-wrap gap-1">
                                    {STRAINS.map((strain) => (
                                      <button
                                        key={strain}
                                        type="button"
                                        data-testid={`import-contract-strain-${strain}`}
                                        aria-pressed={contractStrain === strain}
                                        onClick={() => setContractStrain(strain)}
                                        className={`inline-flex h-7 min-w-[2.1rem] items-center justify-center rounded-md border px-1.5 text-xs font-bold transition-colors hz-focus-ring ${
                                          contractStrain === strain
                                            ? 'border-[var(--hz-border-strong)] bg-[var(--hz-surface-subtle)] ring-1 ring-[var(--hz-border-strong)]'
                                            : 'border-[var(--hz-border)] bg-[var(--hz-bg)] hover:border-[var(--hz-border-strong)]'
                                        }`}
                                      >
                                        <SuitIcon
                                          suit={strain}
                                          fourColorDeck={fourColorDeck}
                                          surface="ui"
                                          size={13}
                                        />
                                      </button>
                                    ))}
                                  </div>
                                </div>

                                {/* Declarer */}
                                <div>
                                  <div className="mb-1 flex items-center justify-between">
                                    <span className="text-[10px] font-semibold text-[var(--hz-text-muted)]">
                                      Declarer
                                    </span>
                                    {activeCustomContract && (
                                      <span className="font-mono text-[10px] font-bold text-[var(--hz-text-secondary)]">
                                        {formatContractCode(activeCustomContract)}
                                      </span>
                                    )}
                                  </div>
                                  <div className="grid grid-cols-4 gap-1">
                                    {SEATS.map((seat) => (
                                      <button
                                        key={seat}
                                        type="button"
                                        data-testid={`import-contract-declarer-${seat}`}
                                        aria-pressed={contractDeclarer === seat}
                                        onClick={() => setContractDeclarer(seat)}
                                        className={`h-7 rounded-md border text-xs font-bold transition-colors hz-focus-ring ${
                                          contractDeclarer === seat
                                            ? 'border-[var(--hz-border-strong)] bg-[var(--hz-accent)] text-[var(--hz-accent-text)]'
                                            : 'border-[var(--hz-border)] bg-[var(--hz-bg)] text-[var(--hz-text)] hover:border-[var(--hz-border-strong)]'
                                        }`}
                                      >
                                        {seat}
                                      </button>
                                    ))}
                                  </div>
                                </div>
                              </div>
                            )}
                          </div>
                        )}
                      </section>

                      {/* Optional Title & Rule/Advice Notes */}
                      <section className="space-y-3 rounded-xl border border-[var(--hz-border)] bg-[var(--hz-surface)] p-3.5">
                        <div>
                          <label
                            htmlFor="import-title-input"
                            className="mb-1 block text-[11px] font-bold uppercase tracking-wider text-[var(--hz-text-muted)]"
                          >
                            Title (Optional)
                          </label>
                          <input
                            id="import-title-input"
                            data-testid="import-title-input"
                            type="text"
                            value={customTitle}
                            onChange={(e) => setCustomTitle(e.target.value)}
                            placeholder="e.g., Drawing Trumps Before Side Winners"
                            className="w-full rounded-lg border border-[var(--hz-border)] bg-[var(--hz-bg)] px-2.5 py-1.5 text-xs text-[var(--hz-text)] placeholder:text-[var(--hz-text-muted)] focus:border-[var(--hz-border-strong)] focus:outline-none hz-focus-ring"
                          />
                        </div>

                        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                          <div>
                            <label
                              htmlFor="import-rule-note-input"
                              className="mb-1 flex items-center gap-1.5 text-[11px] font-bold text-[var(--hz-rule-text,#0f2e1a)]"
                            >
                              <span className="inline-flex items-center gap-1 rounded bg-[var(--hz-rule-badge-bg,#164a28)] px-1.5 py-0.5 text-[10px] font-bold uppercase text-[var(--hz-rule-badge-text,#ffffff)]">
                                <BookOpen className="h-2.5 w-2.5" />
                                Rule Note
                              </span>
                              <span className="font-medium text-[var(--hz-text-muted)]">
                                Dark Green (Optional)
                              </span>
                            </label>
                            <textarea
                              id="import-rule-note-input"
                              data-testid="import-rule-note-input"
                              rows={2}
                              value={ruleNoteText}
                              onChange={(e) => setRuleNoteText(e.target.value)}
                              placeholder="Objective rule reminder shown in Help → Rules..."
                              className="w-full rounded-lg border border-[var(--hz-rule-border,#164a28)]/60 bg-[var(--hz-rule-bg,#e7f3eb)]/60 px-2.5 py-1.5 text-xs text-[var(--hz-text)] placeholder:text-[var(--hz-text-muted)] focus:border-[var(--hz-rule-border,#164a28)] focus:outline-none hz-focus-ring"
                            />
                          </div>

                          <div>
                            <label
                              htmlFor="import-advice-note-input"
                              className="mb-1 flex items-center gap-1.5 text-[11px] font-bold text-[var(--hz-advice-text,#1b4326)]"
                            >
                              <span className="inline-flex items-center gap-1 rounded bg-[var(--hz-advice-badge-bg,#cdeed2)] px-1.5 py-0.5 text-[10px] font-bold uppercase text-[var(--hz-advice-badge-text,#184a26)]">
                                <Lightbulb className="h-2.5 w-2.5" />
                                Advice Note
                              </span>
                              <span className="font-medium text-[var(--hz-text-muted)]">
                                Light Green (Solo Only)
                              </span>
                            </label>
                            <textarea
                              id="import-advice-note-input"
                              data-testid="import-advice-note-input"
                              rows={2}
                              value={adviceNoteText}
                              onChange={(e) => setAdviceNoteText(e.target.value)}
                              placeholder="Strategic tip shown in Help → Advice (Solo mode)..."
                              className="w-full rounded-lg border border-[var(--hz-advice-border,#68b874)]/70 bg-[var(--hz-advice-bg,#eefaf0)]/60 px-2.5 py-1.5 text-xs text-[var(--hz-text)] placeholder:text-[var(--hz-text-muted)] focus:border-[var(--hz-advice-border,#68b874)] focus:outline-none hz-focus-ring"
                            />
                          </div>
                        </div>
                      </section>
                    </div>
                  )}
                </div>
              )}
            </div>

            {/* Sticky Import Action Footer */}
            {activeTab === 'import' && (
              <div className="flex shrink-0 flex-wrap items-center justify-end gap-2 border-t border-[var(--hz-border)] bg-[var(--hz-surface)] px-4 pt-3 pb-[max(0.75rem,env(safe-area-inset-bottom))] sm:px-5">
                <button
                  type="button"
                  data-testid="import-copy-json-btn"
                  disabled={!parsedDeal}
                  onClick={handleCopyJson}
                  className="inline-flex items-center gap-1.5 rounded-full border border-[var(--hz-border)] bg-[var(--hz-surface)] px-3.5 py-2 text-xs font-semibold text-[var(--hz-text-secondary)] transition-colors hover:border-[var(--hz-border-strong)] hover:text-[var(--hz-text)] disabled:cursor-not-allowed disabled:opacity-40 hz-focus-ring"
                >
                  {copiedJson ? (
                    <>
                      <Check className="h-3.5 w-3.5 text-[var(--hz-success)]" />
                      <span className="text-[var(--hz-success)]">
                        Copied JSON!
                      </span>
                    </>
                  ) : (
                    <>
                      <Code2 className="h-3.5 w-3.5" />
                      <span>Copy JSON</span>
                    </>
                  )}
                </button>

                <button
                  type="button"
                  data-testid="import-copy-link-btn"
                  disabled={!parsedDeal}
                  onClick={handleCopyShareLink}
                  className="inline-flex items-center gap-1.5 rounded-full border border-[var(--hz-border-strong)] bg-[var(--hz-surface)] px-3.5 py-2 text-xs font-semibold text-[var(--hz-text)] transition-colors hover:bg-[var(--hz-surface-subtle)] disabled:cursor-not-allowed disabled:opacity-40 hz-focus-ring"
                >
                  {copiedLink ? (
                    <>
                      <Check className="h-3.5 w-3.5 text-[var(--hz-success)]" />
                      <span className="text-[var(--hz-success)]">
                        Copied!
                      </span>
                    </>
                  ) : (
                    <>
                      <Link2 className="h-3.5 w-3.5" />
                      <span>Copy Shareable Link</span>
                    </>
                  )}
                </button>

                <button
                  type="button"
                  data-testid="import-play-now-btn"
                  disabled={!parsedDeal}
                  onClick={handlePlayCustomDeal}
                  className="inline-flex items-center gap-1.5 rounded-full border border-[var(--hz-border-strong)] bg-[var(--hz-accent)] px-4 py-2 text-xs font-semibold text-[var(--hz-accent-text)] transition-opacity hover:opacity-88 disabled:cursor-not-allowed disabled:opacity-40 hz-focus-ring"
                >
                  <Play className="h-3.5 w-3.5 fill-current" />
                  <span>Play Hand Now</span>
                </button>
              </div>
            )}
          </motion.div>
        </motion.div>
      )}
    </AnimatePresence>
  );
}
