import {
  RANK_LABELS,
  SEATS,
  SUITS,
  calculateHcp,
  determineTrickWinner,
  getLevelConfig,
  parseContractBid,
  partnerOf,
  partnershipOf,
  type Card,
  type HandzLevel,
  type SanitizedGameView,
  type Seat,
  type SeatInfo,
  type Strain,
  type Suit,
} from '@handz/shared';
import {
  SEAT_FULL_NAMES,
  STRAIN_FULL_NAMES,
  SUIT_FULL_NAMES,
} from './tableUtils';

export interface RuleItem {
  id: string;
  title: string;
  summary: string;
  /** Renders A > K > Q > J > 10 > ... > 2 visual strip */
  visualRankStrip?: boolean;
  levelRelevant?: boolean;
}

export interface AdviceItem {
  id: string;
  title: string;
  body: string;
}

export interface TeachingHelpContext {
  title: string;
  concept?: string;
  contributor?: string;
  ruleNotes?: string[];
  adviceNotes?: string[];
}

export const CARD_RANK_ORDER: readonly string[] = [
  'A',
  'K',
  'Q',
  'J',
  '10',
  '9',
  '8',
  '7',
  '6',
  '5',
  '4',
  '3',
  '2',
];

const SUIT_SYMBOLS: Record<Suit, string> = {
  S: '♠',
  H: '♥',
  D: '♦',
  C: '♣',
};

const SUIT_TIE_PRIORITY: Record<Suit, number> = {
  S: 4,
  H: 3,
  D: 2,
  C: 1,
};

function formatCardShort(card: Card): string {
  return `${RANK_LABELS[card.rank]}${SUIT_SYMBOLS[card.suit]}`;
}

function formatStrainShort(strain: Strain): string {
  return strain === 'NT' ? 'NT' : SUIT_SYMBOLS[strain];
}

function countHandSuits(hand: readonly Card[]): Record<Suit, number> {
  const counts: Record<Suit, number> = { S: 0, H: 0, D: 0, C: 0 };
  for (const card of hand) {
    counts[card.suit] += 1;
  }
  return counts;
}

function formatSuitShape(counts: Record<Suit, number>): string {
  return `${counts.S}♠ ${counts.H}♥ ${counts.D}♦ ${counts.C}♣`;
}

function isBalancedShape(counts: Record<Suit, number>): boolean {
  let doubletons = 0;
  for (const suit of SUITS) {
    if (counts[suit] <= 1) return false;
    if (counts[suit] === 2) doubletons += 1;
  }
  return doubletons <= 1;
}

function cardTrickStrength(
  card: Card,
  leadSuit: Suit,
  trumpSuit: Suit | null,
): number {
  if (trumpSuit !== null && card.suit === trumpSuit) {
    return 100 + card.rank;
  }
  if (card.suit === leadSuit) {
    return card.rank;
  }
  return 0;
}

function describeSeat(
  seat: Seat,
  viewerSeat: Seat | null,
  seats: Record<Seat, SeatInfo>,
): string {
  if (viewerSeat !== null) {
    if (seat === viewerSeat) return 'You';
    if (seat === partnerOf(viewerSeat)) return 'Partner';
  }
  const nickname = seats[seat]?.nickname?.trim();
  if (nickname && nickname !== SEAT_FULL_NAMES[seat]) {
    return `${SEAT_FULL_NAMES[seat]} (${nickname})`;
  }
  return SEAT_FULL_NAMES[seat];
}

function getLevelRuleCard(view: SanitizedGameView): RuleItem {
  if (view.mode === 'quick') {
    return {
      id: 'current-level-rule',
      title: 'Quick Play Rules',
      summary:
        'Skip the auction and jump straight into trick play with an auto-assigned contract. Target tricks = 6 + contract level.',
      levelRelevant: true,
    };
  }

  const config = getLevelConfig(view.level);
  const summaries: Record<HandzLevel, string> = {
    1: 'Jump straight into trick play with an assigned contract and large live-decrementing suit counters. Win 6 + contract level tricks. Flat scoring: +30/trick over 6, +50 making bonus, −50/undertrick.',
    2: 'Open starting suit counts and simple 1–7 level bidding (target = 6 + level tricks). The highest bidder chooses the Supersuit (Trump) or No Trump. Flat scoring: +30/trick, +50 making, −50/undertrick.',
    3: 'Fact Sheets add High Card Points (A=4, K=3, Q=2, J=1; 40 total). Bid levels 1–7 and choose your Supersuit after winning. Bidding & making Level 4+ earns a +250 Game bonus.',
    4: '1–7 level bidding followed by Supersuit choice, now with full strain scoring: Minors (♣/♦) 20/trick (5m Game), Majors (♥/♠) 30/trick (4M Game), NT 40 first + 30 each (3NT Game), plus +500 Small Slam (6) and +500 extra Grand Slam (7).',
    5: 'Bid level and strain directly (1♣ through 7NT) in strict strain rank order: ♣ < ♦ < ♥ < ♠ < NT. A higher-ranking strain outbids a lower strain at the same level (e.g., 2♠ beats 2♥).',
    6: 'Strain bidding (♣ < ♦ < ♥ < ♠ < NT) plus Double (X) to challenge an opponent’s contract (×2 trick score & steeper undertrick penalties) and Redouble (XX) to double back (×4).',
    7: 'Adds duplicate board Vulnerability rotation (None, NS, EW, Both) with complete bridge scoring. Vulnerable contracts pay higher Game (+450) and Slam (+750) bonuses, but cost more when defeated.',
    8: 'Memory Flip: full strain bidding, Doubles/Redoubles, and Vulnerability — and Fact Sheets flip face-down right after Trick 1 completes so you practice card counting.',
    9: 'Pass, Bid, Reveal: Fact Sheets start hidden. Once per deal during the auction you may choose Reveal (R) to show your suit counts and HCP. Declarer is the first partner who bid the final strain.',
    10: 'Bridge Graduation: full Contract Bridge with no Fact Sheets, strain rank order ♣ < ♦ < ♥ < ♠ < NT, Doubles/Redoubles, Vulnerability, first-bidder declarer rule, and an optional Bidding Guide.',
  };

  return {
    id: 'current-level-rule',
    title: `Level ${view.level} — ${config.title}`,
    summary: summaries[view.level],
    levelRelevant: true,
  };
}

function getSuitCountersRuleCard(view: SanitizedGameView): RuleItem | null {
  if (view.factSheets === null) return null;
  const config = getLevelConfig(view.level);

  if (config.liveSuitCounts) {
    return {
      id: 'suit-counters',
      title: 'Live Suit Counters (Level 1)',
      summary:
        'Each seat displays large suit counters that automatically count down as cards are played. Watch for a 0 — that player is void in that suit and can ruff with the Supersuit!',
      levelRelevant: true,
    };
  }

  if (config.factSheetMode === 'suits_only') {
    return {
      id: 'suit-counters',
      title: 'Suit Counters (Fact Sheets)',
      summary:
        'Fact Sheets show each seat’s starting 13-card suit distribution. Add your suit length to Partner’s to spot an 8+ card Supersuit fit.',
      levelRelevant: true,
    };
  }

  if (config.factSheetMode === 'hide_after_trick_1') {
    return {
      id: 'suit-counters',
      title: 'Suit Counters — Memory Flip (Level 8)',
      summary: view.factSheetsFlipped
        ? 'Fact Sheets have flipped face-down after Trick 1. Use the starting shapes and HCP you observed during the auction and Trick 1 to count remaining cards.'
        : 'Fact Sheets show starting suit lengths and HCP (A=4, K=3, Q=2, J=1) during the auction and Trick 1, then flip hidden as soon as Trick 1 finishes.',
      levelRelevant: true,
    };
  }

  if (config.factSheetMode === 'reveal_action') {
    return {
      id: 'suit-counters',
      title: 'Suit Counters — Reveal Action (Level 9)',
      summary:
        'Fact Sheets start hidden. During the auction, each player may choose Reveal (R) once to open their suit counts and HCP without raising the bid level.',
      levelRelevant: true,
    };
  }

  return {
    id: 'suit-counters',
    title: 'Suit Counters & HCP (Fact Sheets)',
    summary:
      'Fact Sheets display each seat’s starting suit lengths and High Card Points (A=4, K=3, Q=2, J=1; 40 HCP in the deck). Combined 25+ HCP is the benchmark for bidding Game.',
    levelRelevant: true,
  };
}

/**
 * Returns crisp, beginner-friendly Dark Green rule cards tailored to the active
 * Handz level and phase. Strictly static curated rules — zero LLM calls.
 */
export function getRulesForView(view: SanitizedGameView): RuleItem[] {
  const contractNote = view.contract
    ? view.contract.strain === 'NT'
      ? ' Active contract is No Trump — there is no Supersuit on this deal.'
      : ` Active Supersuit: ${STRAIN_FULL_NAMES[view.contract.strain]} (${SUIT_SYMBOLS[view.contract.strain]}).`
    : '';

  const orderOfCards: RuleItem = {
    id: 'order-of-cards',
    title: 'Order of Cards',
    summary:
      'Within every suit, Ace is highest and 2 is lowest. Compare cards from left (Ace) to right (2).',
    visualRankStrip: true,
    levelRelevant: view.level <= 2 || view.phase === 'playing',
  };

  const followingSuit: RuleItem = {
    id: 'following-suit',
    title: 'Following Suit',
    summary:
      'You must play a card of the suit led to the trick if you hold any — dimmed cards are locked by rule. If you have none of that suit (a void), any card in your hand becomes legal.',
    levelRelevant: view.phase === 'playing',
  };

  const winningTrickAndTrump: RuleItem = {
    id: 'winning-trick-trump',
    title: 'Winning a Trick & Supersuit (Trump)',
    summary: `The highest card in the led suit wins the trick unless someone plays the Supersuit (Trump), which beats every non-trump card (highest trump wins). In No Trump (NT), only the led suit can win.${contractNote}`,
    levelRelevant: view.phase === 'playing' || view.phase === 'choose_strain',
  };

  const controllingDummy: RuleItem = {
    id: 'controlling-dummy',
    title: 'Controlling Dummy',
    summary:
      'After the opening lead, Declarer’s partner lays their hand face-up as Dummy. Declarer plays cards from both their own hand and Dummy’s open hand whenever either hand is highlighted.',
    levelRelevant: view.phase === 'playing',
  };

  const suitCounters = getSuitCountersRuleCard(view);
  const currentLevelRule = getLevelRuleCard(view);

  if (view.phase === 'bidding' || view.phase === 'choose_strain') {
    const items: RuleItem[] = [currentLevelRule];
    if (suitCounters) items.push(suitCounters);
    items.push(
      orderOfCards,
      followingSuit,
      winningTrickAndTrump,
      controllingDummy,
    );
    return items;
  }

  const items: RuleItem[] = [
    orderOfCards,
    followingSuit,
    winningTrickAndTrump,
    controllingDummy,
  ];
  if (suitCounters) items.push(suitCounters);
  items.push(currentLevelRule);
  return items;
}

function findBestPartnershipFit(
  yourSuits: Record<Suit, number>,
  partnerSuits: Record<Suit, number>,
): {
  bestFitSuit: Suit | null;
  bestFitLen: number;
  longestSuit: Suit;
  longestLen: number;
} {
  let bestFitSuit: Suit | null = null;
  let bestFitLen = 7;
  let longestSuit: Suit = 'S';
  let longestLen = -1;

  for (const suit of SUITS) {
    const combined = yourSuits[suit] + partnerSuits[suit];
    if (
      combined > longestLen ||
      (combined === longestLen &&
        SUIT_TIE_PRIORITY[suit] > SUIT_TIE_PRIORITY[longestSuit])
    ) {
      longestLen = combined;
      longestSuit = suit;
    }
    if (combined >= 8) {
      if (
        combined > bestFitLen ||
        (combined === bestFitLen &&
          bestFitSuit !== null &&
          SUIT_TIE_PRIORITY[suit] > SUIT_TIE_PRIORITY[bestFitSuit])
      ) {
        bestFitLen = combined;
        bestFitSuit = suit;
      }
    }
  }

  return { bestFitSuit, bestFitLen, longestSuit, longestLen };
}

function findPartnerBidSuit(view: SanitizedGameView, partnerSeat: Seat): Suit | null {
  for (const entry of view.auction) {
    if (entry.seat !== partnerSeat) continue;
    const parsed = parseContractBid(entry.bid);
    if (parsed?.strain && parsed.strain !== 'NT') {
      return parsed.strain;
    }
  }
  return null;
}

function findTouchingSequenceLead(hand: readonly Card[], excludeSuit: Suit | null): Card | null {
  for (const suit of SUITS) {
    if (suit === excludeSuit) continue;
    const inSuit = hand
      .filter((c) => c.suit === suit)
      .sort((a, b) => b.rank - a.rank);
    for (let i = 0; i < inSuit.length - 1; i++) {
      const top = inSuit[i]!;
      const next = inSuit[i + 1]!;
      if (top.rank >= 11 && top.rank - next.rank === 1) {
        return top;
      }
    }
  }
  return null;
}

function getPlayingAdvice(
  view: SanitizedGameView,
  seats: Record<Seat, SeatInfo>,
): AdviceItem[] {
  const items: AdviceItem[] = [];
  const viewerSeat = view.viewerSeat ?? 'S';
  const partnerSeat = partnerOf(viewerSeat);
  const viewerSide = partnershipOf(viewerSeat);
  const contract = view.contract;
  const strain: Strain = contract?.strain ?? 'NT';
  const trumpSuit: Suit | null = strain === 'NT' ? null : strain;
  const isDeclarerSide = contract
    ? partnershipOf(contract.declarer) === viewerSide
    : false;
  const config = getLevelConfig(view.level);

  if (!view.canAct) {
    const turnOwner =
      view.currentTurn === view.dummySeat && contract
        ? `${describeSeat(contract.declarer, viewerSeat, seats)} (playing Dummy)`
        : describeSeat(view.currentTurn, viewerSeat, seats);

    let watchTip =
      'Track high honors (Aces & Kings) as they fall and count remaining cards in the Supersuit or your longest suit.';
    if (config.liveSuitCounts) {
      watchTip =
        'Watch the large Level 1 live suit counters drop as cards are played — spotting a 0 warns you when an opponent is void and could ruff.';
    } else if (config.factSheetMode === 'hide_after_trick_1' && !view.factSheetsFlipped) {
      watchTip =
        'Level 8 Memory Flip: memorize each seat’s Fact Sheet now — they flip face-down right after Trick 1 completes.';
    }

    items.push({
      id: 'advice-waiting',
      title: `Waiting for ${turnOwner}`,
      body: watchTip,
    });
    return items;
  }

  const playingDummy =
    view.currentTurn === view.dummySeat && view.dummyHand !== null;
  const activeHand =
    playingDummy && view.dummyHand ? view.dummyHand : view.yourHand;
  const handOwnerLabel = playingDummy ? 'Dummy' : 'your hand';
  const legal = view.legalCards.length > 0 ? view.legalCards : activeHand;

  if (view.currentTrick.length > 0) {
    const leadPlay = view.currentTrick[0]!;
    const leadSuit = leadPlay.card.suit;
    const winningSeat = determineTrickWinner(view.currentTrick, strain);
    const winningPlay =
      view.currentTrick.find((p) => p.seat === winningSeat) ?? leadPlay;
    const winStrength = cardTrickStrength(winningPlay.card, leadSuit, trumpSuit);
    const activeSide = partnershipOf(view.currentTurn);
    const partnerIsWinning = partnershipOf(winningSeat) === activeSide;
    const isLastToPlay = view.currentTrick.length === 3;
    const mustFollow = activeHand.some((c) => c.suit === leadSuit);

    const sortedLegalByRank = [...legal].sort((a, b) => a.rank - b.rank);
    const lowestLegal = sortedLegalByRank[0];
    const highestLegal = sortedLegalByRank[sortedLegalByRank.length - 1];

    const beatingCards = legal
      .filter((c) => cardTrickStrength(c, leadSuit, trumpSuit) > winStrength)
      .sort(
        (a, b) =>
          cardTrickStrength(a, leadSuit, trumpSuit) -
          cardTrickStrength(b, leadSuit, trumpSuit),
      );

    if (mustFollow) {
      if (legal.length === 1 && lowestLegal) {
        items.push({
          id: 'advice-forced-follow',
          title: `Forced follow: ${formatCardShort(lowestLegal)}`,
          body: `You must follow ${SUIT_FULL_NAMES[leadSuit]} and ${formatCardShort(lowestLegal)} is the only ${SUIT_FULL_NAMES[leadSuit].slice(0, -1)} card in ${handOwnerLabel}.`,
        });
      } else if (partnerIsWinning && lowestLegal) {
        const partnerLabel = describeSeat(winningSeat, viewerSeat, seats);
        if (isLastToPlay) {
          items.push({
            id: 'advice-partner-winning-low',
            title: `Partner is winning — play low (${formatCardShort(lowestLegal)})`,
            body: `${partnerLabel} already holds the trick with ${formatCardShort(winningPlay.card)} and no opponent plays after you. Follow low with ${formatCardShort(lowestLegal)} from ${handOwnerLabel} to save higher cards.`,
          });
        } else if (winningPlay.card.rank >= 13) {
          items.push({
            id: 'advice-partner-high-honor',
            title: `Save honors under ${formatCardShort(winningPlay.card)}`,
            body: `${partnerLabel} led a strong ${formatCardShort(winningPlay.card)}. Play low (${formatCardShort(lowestLegal)}) from ${handOwnerLabel} so you don’t overtake your own side’s winner.`,
          });
        } else {
          items.push({
            id: 'advice-third-hand',
            title: `Follow ${SUIT_FULL_NAMES[leadSuit]} — third-hand choice`,
            body: `${partnerLabel} is currently winning with ${formatCardShort(winningPlay.card)}, with one opponent still to play. Play high (${highestLegal ? formatCardShort(highestLegal) : formatCardShort(lowestLegal)}) to win or force out a higher honor, or duck low (${formatCardShort(lowestLegal)}) if you prefer to keep control.`,
          });
        }
      } else if (beatingCards.length > 0) {
        const cheapestWinner = beatingCards[0]!;
        const winnerLabel = describeSeat(winningSeat, viewerSeat, seats);
        if (isLastToPlay) {
          items.push({
            id: 'advice-win-cheaply',
            title: `Win cheaply with ${formatCardShort(cheapestWinner)}`,
            body: `${winnerLabel} is winning with ${formatCardShort(winningPlay.card)} and you play last. Play ${formatCardShort(cheapestWinner)} from ${handOwnerLabel} — it takes the trick without wasting a higher honor.`,
          });
        } else {
          items.push({
            id: 'advice-can-win',
            title: `Follow ${SUIT_FULL_NAMES[leadSuit]} — ${formatCardShort(cheapestWinner)} beats ${formatCardShort(winningPlay.card)}`,
            body: `${winnerLabel} leads the trick with ${formatCardShort(winningPlay.card)}. You can overtake with ${formatCardShort(cheapestWinner)} from ${handOwnerLabel}${lowestLegal && lowestLegal !== cheapestWinner ? `, or play low (${formatCardShort(lowestLegal)}) to preserve honors for later` : ''}.`,
          });
        }
      } else if (lowestLegal) {
        const winnerLabel = describeSeat(winningSeat, viewerSeat, seats);
        items.push({
          id: 'advice-play-low',
          title: `Can’t beat ${formatCardShort(winningPlay.card)} — play low (${formatCardShort(lowestLegal)})`,
          body: `None of your ${SUIT_FULL_NAMES[leadSuit]} can beat ${winnerLabel}’s ${formatCardShort(winningPlay.card)}. Follow with your lowest card (${formatCardShort(lowestLegal)}) from ${handOwnerLabel} to protect higher cards.`,
        });
      }
    } else {
      // Void in led suit!
      const nonTrumpDiscards = legal
        .filter((c) => c.suit !== trumpSuit)
        .sort((a, b) => a.rank - b.rank);
      const bestDiscard = nonTrumpDiscards[0] ?? lowestLegal;

      if (trumpSuit !== null) {
        const beatingTrumps = beatingCards.filter((c) => c.suit === trumpSuit);
        if (partnerIsWinning && bestDiscard) {
          const partnerLabel = describeSeat(winningSeat, viewerSeat, seats);
          items.push({
            id: 'advice-void-partner-winning',
            title: `Void in ${SUIT_FULL_NAMES[leadSuit]} — discard a loser (${formatCardShort(bestDiscard)})`,
            body: `${partnerLabel} is already winning with ${formatCardShort(winningPlay.card)}. ${isLastToPlay ? 'Don’t waste a trump — ' : 'Unless you expect an opponent behind you to beat it, '}discard ${formatCardShort(bestDiscard)} from ${handOwnerLabel}.`,
          });
        } else if (beatingTrumps.length > 0) {
          const cheapestRuff = beatingTrumps[0]!;
          const alreadyTrumped = winningPlay.card.suit === trumpSuit;
          const winnerLabel = describeSeat(winningSeat, viewerSeat, seats);
          items.push({
            id: alreadyTrumped ? 'advice-void-overruff' : 'advice-void-ruff',
            title: alreadyTrumped
              ? `Void in ${SUIT_FULL_NAMES[leadSuit]} — overruff with ${formatCardShort(cheapestRuff)}`
              : `Void in ${SUIT_FULL_NAMES[leadSuit]} — ruff with ${formatCardShort(cheapestRuff)}!`,
            body: alreadyTrumped
              ? `${winnerLabel} trumped with ${formatCardShort(winningPlay.card)}. You can overruff with ${formatCardShort(cheapestRuff)} (${SUIT_FULL_NAMES[trumpSuit]} Supersuit)${bestDiscard ? ` or save your trump and discard ${formatCardShort(bestDiscard)}` : ''}.`
              : `You have no ${SUIT_FULL_NAMES[leadSuit]} left. You can ruff with ${formatCardShort(cheapestRuff)} (the ${SUIT_FULL_NAMES[trumpSuit]} Supersuit) to beat ${formatCardShort(winningPlay.card)}${bestDiscard ? `, or discard a loser like ${formatCardShort(bestDiscard)}` : ''}.`,
          });
        } else if (bestDiscard) {
          items.push({
            id: 'advice-void-discard',
            title: `Void in ${SUIT_FULL_NAMES[leadSuit]} — discard ${formatCardShort(bestDiscard)}`,
            body: `You are void in ${SUIT_FULL_NAMES[leadSuit]} and cannot beat ${formatCardShort(winningPlay.card)}. Pitch a low non-winner like ${formatCardShort(bestDiscard)} from ${handOwnerLabel} to protect your high cards.`,
          });
        }
      } else if (bestDiscard) {
        items.push({
          id: 'advice-void-nt-discard',
          title: `Void in ${SUIT_FULL_NAMES[leadSuit]} — discard ${formatCardShort(bestDiscard)}`,
          body: `In No Trump you cannot ruff. Discard a low card you don’t need (such as ${formatCardShort(bestDiscard)}) from ${handOwnerLabel} while keeping Aces, Kings, and long-suit winners.`,
        });
      }
    }
  } else {
    // Leading a fresh trick
    if (view.canClaimRemaining) {
      items.push({
        id: 'advice-claim',
        title: 'You can claim all remaining tricks',
        body: 'Your partnership is guaranteed to win every remaining trick regardless of defense. Use Claim Remaining to wrap up the hand right away.',
      });
    }

    if (isDeclarerSide && trumpSuit !== null && view.dummyRevealed && view.dummyHand) {
      const completed = view.completedTricks ?? [];
      let playedTrumps = 0;
      for (const trick of completed) {
        for (const p of trick.plays) {
          if (p.card.suit === trumpSuit) playedTrumps += 1;
        }
      }
      const ourTrumps =
        view.yourHand.filter((c) => c.suit === trumpSuit).length +
        view.dummyHand.filter((c) => c.suit === trumpSuit).length;
      const oppTrumpsOut = Math.max(0, 13 - playedTrumps - ourTrumps);
      const activeTrumps = activeHand
        .filter((c) => c.suit === trumpSuit)
        .sort((a, b) => b.rank - a.rank);

      if (oppTrumpsOut > 0 && activeTrumps.length > 0) {
        const topTrump = activeTrumps[0]!;
        items.push({
          id: 'advice-draw-trumps',
          title: `Consider drawing ${SUIT_FULL_NAMES[trumpSuit]} (${oppTrumpsOut} opponent ${oppTrumpsOut === 1 ? 'trump' : 'trumps'} out)`,
          body: `Opponents still hold ${oppTrumpsOut} ${SUIT_FULL_NAMES[trumpSuit]} ${oppTrumpsOut === 1 ? 'card' : 'cards'}. Leading ${formatCardShort(topTrump)} from ${handOwnerLabel} helps pull their trumps so they can’t ruff your side-suit winners.`,
        });
      } else if (oppTrumpsOut === 0) {
        items.push({
          id: 'advice-trumps-drawn',
          title: 'Opponents are out of trumps',
          body: `All opponent ${SUIT_FULL_NAMES[trumpSuit]} are gone! It’s safe to cash your Aces, Kings, and established side-suit winners.`,
        });
      }
    }

    // Concrete lead suggestion from activeHand
    const aces = activeHand.filter((c) => c.rank === 14);
    const nonTrumpAce = aces.find((c) => c.suit !== trumpSuit);
    const sequenceLead = findTouchingSequenceLead(activeHand, trumpSuit);
    const partnerSuit = !isDeclarerSide
      ? findPartnerBidSuit(view, partnerSeat)
      : null;
    const partnerSuitCards = partnerSuit
      ? activeHand
          .filter((c) => c.suit === partnerSuit)
          .sort((a, b) => b.rank - a.rank)
      : [];

    if (!isDeclarerSide && partnerSuit && partnerSuitCards.length > 0) {
      const leadPick = partnerSuitCards[0]!;
      items.push({
        id: 'advice-lead-partner-suit',
        title: `Lead Partner’s suit (${SUIT_FULL_NAMES[partnerSuit]})`,
        body: `Partner bid ${SUIT_FULL_NAMES[partnerSuit]} during the auction. Leading ${formatCardShort(leadPick)} helps set up Partner’s winners.`,
      });
    } else if (sequenceLead) {
      items.push({
        id: 'advice-lead-sequence',
        title: `Lead top of a sequence (${formatCardShort(sequenceLead)})`,
        body: `Leading ${formatCardShort(sequenceLead)} from touching honors in ${handOwnerLabel} is safe and builds tricks without giving away free finesses.`,
      });
    } else if (nonTrumpAce) {
      items.push({
        id: 'advice-lead-ace',
        title: `Cash a top winner (${formatCardShort(nonTrumpAce)})`,
        body: `You hold ${formatCardShort(nonTrumpAce)} in ${handOwnerLabel} — a guaranteed top card unless an opponent is void in ${SUIT_FULL_NAMES[nonTrumpAce.suit]} and can ruff.`,
      });
    } else {
      const counts = countHandSuits(activeHand);
      const longestSuit = [...SUITS]
        .filter((s) => counts[s] > 0)
        .sort((a, b) => {
          const aNonTrump = a === trumpSuit ? 0 : 1;
          const bNonTrump = b === trumpSuit ? 0 : 1;
          if (bNonTrump !== aNonTrump) return bNonTrump - aNonTrump;
          return counts[b] - counts[a];
        })[0];
      if (longestSuit) {
        const suitCards = activeHand
          .filter((c) => c.suit === longestSuit)
          .sort((a, b) => b.rank - a.rank);
        const suggestion = suitCards[suitCards.length - 1] ?? suitCards[0]!;
        items.push({
          id: 'advice-lead-long-suit',
          title: `Work on your longest suit (${SUIT_FULL_NAMES[longestSuit]})`,
          body: `You hold ${counts[longestSuit]} ${SUIT_FULL_NAMES[longestSuit]} in ${handOwnerLabel}. Leading ${formatCardShort(suggestion)} helps establish your long suit for extra tricks later.`,
        });
      }
    }
  }

  // Level 1 live suit count void pointer (strictly fair-information from visible remainingSuits)
  if (config.liveSuitCounts && view.factSheets) {
    const oppVoids: string[] = [];
    for (const seat of SEATS) {
      if (partnershipOf(seat) === viewerSide) continue;
      const sheet = view.factSheets[seat];
      if (!sheet?.visible || !sheet.remainingSuits) continue;
      for (const suit of SUITS) {
        if (sheet.remainingSuits[suit] === 0 && suit !== trumpSuit) {
          const viewerHasSuit =
            view.yourHand.some((c) => c.suit === suit) ||
            (view.dummyHand?.some((c) => c.suit === suit) ?? false);
          if (viewerHasSuit) {
            oppVoids.push(`${SEAT_FULL_NAMES[seat]} has 0 ${SUIT_FULL_NAMES[suit]}`);
          }
        }
      }
    }

    if (oppVoids.length > 0) {
      const preview = oppVoids.slice(0, 2).join('; ');
      items.push({
        id: 'advice-live-void-alert',
        title: 'Opponent void spotted (Live Counts)',
        body:
          trumpSuit !== null
            ? `${preview}. Be careful leading that suit while they still hold ${SUIT_FULL_NAMES[trumpSuit]} (Supersuit) to ruff!`
            : `${preview}. They will have to discard if you lead that suit.`,
      });
    } else {
      items.push({
        id: 'advice-live-counts-tip',
        title: 'Use Live Suit Counters',
        body: 'Watch each opponent’s live suit counters drop as tricks are played — spotting a 0 warns you before they can ruff a winner.',
      });
    }
  }

  return items;
}

function getBiddingAdvice(
  view: SanitizedGameView,
  seats: Record<Seat, SeatInfo>,
): AdviceItem[] {
  const items: AdviceItem[] = [];
  const viewerSeat = view.viewerSeat ?? 'S';
  const partnerSeat = partnerOf(viewerSeat);
  const config = getLevelConfig(view.level);

  const yourHcp = calculateHcp(view.yourHand);
  const yourSuits = countHandSuits(view.yourHand);
  const balanced = isBalancedShape(yourSuits);
  const longestOwnSuit = [...SUITS].sort(
    (a, b) =>
      yourSuits[b] - yourSuits[a] || SUIT_TIE_PRIORITY[b] - SUIT_TIE_PRIORITY[a],
  )[0]!;

  items.push({
    id: 'advice-your-hand',
    title: `Your Hand: ${yourHcp} HCP · ${formatSuitShape(yourSuits)}`,
    body: balanced
      ? `Balanced hand with ${yourHcp} High Card Points (A=4, K=3, Q=2, J=1). Balanced shapes often play well in No Trump if you don’t have an 8-card fit.`
      : `Unbalanced hand with ${yourHcp} HCP and a ${yourSuits[longestOwnSuit]}-card ${SUIT_FULL_NAMES[longestOwnSuit]} suit — long suits gain extra ruffing power as a Supersuit.`,
  });

  const partnerSheet = view.factSheets?.[partnerSeat];
  if (partnerSheet?.visible && partnerSheet.suits) {
    const { bestFitSuit, bestFitLen, longestSuit, longestLen } =
      findBestPartnershipFit(yourSuits, partnerSheet.suits);
    const combinedHcp =
      partnerSheet.hcp !== null ? yourHcp + partnerSheet.hcp : null;

    const fitSentence = bestFitSuit
      ? `You & Partner have a ${bestFitLen}-card ${SUIT_FULL_NAMES[bestFitSuit]} fit (${yourSuits[bestFitSuit]} + ${partnerSheet.suits[bestFitSuit]})!`
      : `No 8+ card fit with Partner (longest combined suit is ${longestLen} ${SUIT_FULL_NAMES[longestSuit]}) — No Trump may fit best.`;

    let strengthSentence = '';
    if (combinedHcp !== null) {
      if (combinedHcp >= 37) {
        strengthSentence = ` Combined ${combinedHcp} HCP (${yourHcp} + ${partnerSheet.hcp}) is Grand Slam territory (Level 7)!`;
      } else if (combinedHcp >= 33) {
        strengthSentence = ` Combined ${combinedHcp} HCP (${yourHcp} + ${partnerSheet.hcp}) is Small Slam territory (Level 6)!`;
      } else if (combinedHcp >= 25) {
        if (config.scoringTier === 'level2_game') {
          strengthSentence = ` Combined ${combinedHcp} HCP (${yourHcp} + ${partnerSheet.hcp}) reaches 25+ HCP — aim for Level 4+ to earn the +250 Game bonus!`;
        } else {
          const gameTarget =
            bestFitSuit === 'S' || bestFitSuit === 'H'
              ? `4${SUIT_SYMBOLS[bestFitSuit]}`
              : bestFitSuit === 'C' || bestFitSuit === 'D'
                ? `3NT or 5${SUIT_SYMBOLS[bestFitSuit]}`
                : '3NT';
          strengthSentence = ` Combined ${combinedHcp} HCP (${yourHcp} + ${partnerSheet.hcp}) reaches 25+ HCP for Game — aim for ${gameTarget}!`;
        }
      } else if (combinedHcp >= 20) {
        strengthSentence = ` Combined ${combinedHcp} HCP (${yourHcp} + ${partnerSheet.hcp}) is part-score strength (Levels 1–3).`;
      } else {
        strengthSentence = ` Combined ${combinedHcp} HCP (${yourHcp} + ${partnerSheet.hcp}) puts opponents ahead in points — passing or competing cautiously is usually safest.`;
      }
    }

    items.push({
      id: 'advice-partnership-fit',
      title:
        combinedHcp !== null
          ? `Partnership: ${combinedHcp} HCP${bestFitSuit ? ` · ${bestFitLen}-card ${SUIT_SYMBOLS[bestFitSuit]} fit` : ''}`
          : bestFitSuit
            ? `${bestFitLen}-card ${SUIT_FULL_NAMES[bestFitSuit]} fit with Partner`
            : 'Partnership Fit Check',
      body: `${fitSentence}${strengthSentence}`,
    });
  }

  if (config.factSheetMode === 'reveal_action') {
    const canReveal = view.legalBids.includes('R');
    items.push({
      id: 'advice-level9-reveal',
      title: 'When to use Reveal (R)',
      body: canReveal
        ? 'You can press Reveal (R) once this auction to show Partner your exact HCP and suit counts without raising the level — ideal on modest (6–11 HCP) or tricky hands when Partner opened.'
        : 'You have already revealed your Fact Sheet this deal. Use any revealed sheets and auction bids to place the final contract.',
    });
  }

  if (config.allowDoubleRedouble && view.legalBids.includes('X') && view.highestBid) {
    const oppStrain = view.highestBid.strain;
    const trumpsInOppSuit =
      oppStrain && oppStrain !== 'NT' ? yourSuits[oppStrain] : 0;
    if (trumpsInOppSuit >= 4 || yourHcp >= 15) {
      items.push({
        id: 'advice-double-opportunity',
        title: 'Consider Double (X)',
        body: `Opponents bid ${view.highestBid.level}${oppStrain ? formatStrainShort(oppStrain) : ''} and you hold ${yourHcp} HCP${oppStrain && oppStrain !== 'NT' ? ` with ${trumpsInOppSuit} ${SUIT_FULL_NAMES[oppStrain]}` : ''}. Double (X) raises the stakes if you expect to defeat their contract.`,
      });
    }
  }

  if (config.showBiddingGuide) {
    let openerHint = '';
    if (view.canAct && !view.highestBid) {
      if (yourHcp >= 22) {
        openerHint = ' Your 22+ HCP qualifies for a strong forcing 2♣ opening.';
      } else if (balanced && yourHcp >= 20 && yourHcp <= 21) {
        openerHint = ' Your 20–21 HCP balanced hand matches a 2NT opening.';
      } else if (balanced && yourHcp >= 15 && yourHcp <= 17) {
        openerHint = ' Your 15–17 HCP balanced hand matches a 1NT opening.';
      } else if (yourHcp >= 12) {
        if (yourSuits.S >= 5 && yourSuits.S >= yourSuits.H) {
          openerHint = ' With 12–20 HCP and 5+ Spades, open 1♠.';
        } else if (yourSuits.H >= 5) {
          openerHint = ' With 12–20 HCP and 5+ Hearts, open 1♥.';
        } else {
          const minor = yourSuits.D > yourSuits.C ? '1♦' : '1♣';
          openerHint = ` With 12–20 HCP and no 5-card major, open your longer minor (${minor}).`;
        }
      } else {
        openerHint = ' With fewer than 12 HCP, Pass is standard as an opening call.';
      }
    }

    items.push({
      id: 'advice-level10-guide',
      title: 'Standard American Opening Reminders',
      body: `1NT = 15–17 balanced · 2NT = 20–21 balanced · 1♥/1♠ = 12–20 w/ 5+ suit · 1♣/1♦ = 12–20, longer minor · 2♣ = 22+ forcing.${openerHint}`,
    });
  }

  if (!view.canAct) {
    items.push({
      id: 'advice-bidding-turn',
      title: `Waiting for ${describeSeat(view.currentTurn, viewerSeat, seats)} to bid`,
      body: 'Use this pause to tally your partnership fit and combined HCP before your next turn.',
    });
  }

  return items;
}

function getChooseStrainAdvice(
  view: SanitizedGameView,
  seats: Record<Seat, SeatInfo>,
): AdviceItem[] {
  const viewerSeat = view.viewerSeat ?? 'S';
  const partnerSeat = partnerOf(viewerSeat);

  if (!view.canAct) {
    return [
      {
        id: 'advice-strain-waiting',
        title: `Waiting for ${describeSeat(view.currentTurn, viewerSeat, seats)}`,
        body: 'The auction winner is choosing the Supersuit (Trump) or No Trump for this contract.',
      },
    ];
  }

  const yourSuits = countHandSuits(view.yourHand);
  const partnerSheet = view.factSheets?.[partnerSeat];

  if (partnerSheet?.visible && partnerSheet.suits) {
    const { bestFitSuit, bestFitLen, longestSuit, longestLen } =
      findBestPartnershipFit(yourSuits, partnerSheet.suits);

    if (bestFitSuit) {
      const minorAtThreeLevel =
        view.level >= 4 &&
        view.highestBid?.level === 3 &&
        (bestFitSuit === 'C' || bestFitSuit === 'D') &&
        isBalancedShape(yourSuits) &&
        isBalancedShape(partnerSheet.suits);

      const items: AdviceItem[] = [
        {
          id: 'advice-choose-fit',
          title: minorAtThreeLevel
            ? `Consider 3NT or ${SUIT_FULL_NAMES[bestFitSuit]} (${bestFitLen}-card fit)`
            : `Pick ${SUIT_FULL_NAMES[bestFitSuit]} (${SUIT_SYMBOLS[bestFitSuit]}) — ${bestFitLen}-card fit!`,
          body: minorAtThreeLevel
            ? `You and Partner have an ${bestFitLen}-card ${SUIT_FULL_NAMES[bestFitSuit]} fit, but at Level 4+ 3NT earns the Game bonus in 9 tricks whereas Minors need Level 5 (11 tricks). Both hands are balanced, so 3NT is a strong option.`
            : `You hold ${yourSuits[bestFitSuit]} ${SUIT_FULL_NAMES[bestFitSuit]} and Partner’s Fact Sheet shows ${partnerSheet.suits[bestFitSuit]} more (${bestFitLen} combined!). An 8+ card trump fit gives you strong control over the deal.`,
        },
      ];
      return items;
    }

    return [
      {
        id: 'advice-choose-nt',
        title: 'Pick No Trump (NT)',
        body: `You and Partner don’t have an 8-card suit fit (your longest combined suit is ${longestLen} ${SUIT_FULL_NAMES[longestSuit]}). No Trump avoids giving opponents a long trump stack when hands are balanced.`,
      },
    ];
  }

  const longestOwn = [...SUITS].sort(
    (a, b) =>
      yourSuits[b] - yourSuits[a] || SUIT_TIE_PRIORITY[b] - SUIT_TIE_PRIORITY[a],
  )[0]!;

  if (yourSuits[longestOwn] >= 5) {
    return [
      {
        id: 'advice-choose-own-longest',
        title: `Consider ${SUIT_FULL_NAMES[longestOwn]} (${SUIT_SYMBOLS[longestOwn]})`,
        body: `Your longest suit is ${yourSuits[longestOwn]} ${SUIT_FULL_NAMES[longestOwn]}, making it your natural Supersuit candidate.`,
      },
    ];
  }

  return [
    {
      id: 'advice-choose-balanced-nt',
      title: 'Consider No Trump (NT)',
      body: 'Your hand is balanced with no 5-card suit, so No Trump is a steady choice.',
    },
  ];
}

function getScoredAdvice(view: SanitizedGameView): AdviceItem[] {
  const score = view.score;
  const contract = score?.contract ?? view.contract;
  if (!score || !contract) {
    return [
      {
        id: 'advice-scored-generic',
        title: 'Deal Complete',
        body: 'Open Inspect Deal to review all four hands trick-by-trick, or start the Next Hand when ready.',
      },
    ];
  }

  const viewerSeat = view.viewerSeat ?? 'S';
  const viewerSide = partnershipOf(viewerSeat);
  const viewerDeclared = score.declarerSide === viewerSide;
  const contractLabel = `${contract.level}${formatStrainShort(contract.strain)}`;

  const summaryItem: AdviceItem = score.made
    ? {
        id: 'advice-scored-summary',
        title: `Contract Made: ${contractLabel} (${score.tricksWon}/${score.targetTricks} tricks)`,
        body: `${score.declarerSide} won ${score.tricksWon} tricks against the ${score.targetTricks}-trick target (6 + ${contract.level})${score.overtricks > 0 ? `, scoring ${score.overtricks} extra ${score.overtricks === 1 ? 'overtrick' : 'overtricks'}` : ''} for +${score.declarerPoints} pts.`,
      }
    : {
        id: 'advice-scored-summary',
        title: `Contract Down ${score.undertricks}: ${contractLabel} (${score.tricksWon}/${score.targetTricks} tricks)`,
        body: `${score.declarerSide} won ${score.tricksWon} tricks, falling ${score.undertricks} short of the ${score.targetTricks}-trick target (6 + ${contract.level}) for ${score.declarerPoints} pts.`,
      };

  let takeawayBody: string;
  if (viewerDeclared && !score.made) {
    takeawayBody =
      'Open Inspect Deal to check all 4 hands, then try Replay from Trick to see if drawing trumps sooner or leading toward honors makes the contract.';
  } else if (viewerDeclared && score.overtricks >= 2) {
    takeawayBody = `You made ${score.overtricks} overtricks! Open Inspect Deal to check whether your partnership had enough combined strength to bid higher or reach Game.`;
  } else if (!viewerDeclared && !score.made) {
    takeawayBody =
      'Strong defense! Open Inspect Deal to see which lead or trump play broke declarer’s contract.';
  } else {
    takeawayBody =
      'Use Inspect Deal to step through every trick with all 4 hands open, or use Replay from Trick to experiment with an alternate play.';
  }

  return [
    summaryItem,
    {
      id: 'advice-scored-takeaway',
      title: 'Takeaway for Next Deal',
      body: takeawayBody,
    },
  ];
}

/**
 * Purely deterministic, strictly fair-information contextual advice for Solo play.
 * NEVER reads hidden hands (`view.allHands` is untouched during active play/bidding)
 * and makes ZERO AI/LLM calls.
 */
export function getSoloAdviceForView(
  view: SanitizedGameView,
  seats: Record<Seat, SeatInfo>,
): AdviceItem[] {
  switch (view.phase) {
    case 'playing':
      return getPlayingAdvice(view, seats);
    case 'bidding':
      return getBiddingAdvice(view, seats);
    case 'choose_strain':
      return getChooseStrainAdvice(view, seats);
    case 'scored':
      return getScoredAdvice(view);
  }
}
