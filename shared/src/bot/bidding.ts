import {
  SUITS,
  type BidCall,
  type BidLevel,
  type Card,
  type HandzLevel,
  type SanitizedGameView,
  type Seat,
  type Strain,
  type Suit,
} from '../types.js';
import { calculateHcp } from '../engine/deck.js';
import { getLevelConfig, isSideVulnerable } from '../engine/levels.js';
import {
  isContractBid,
  makeStrainBid,
  parseContractBid,
} from '../engine/auction.js';
import { partnerOf, partnershipOf } from '../engine/rules.js';

const SUIT_TIE_PRIORITY: Record<Suit, number> = {
  S: 4,
  H: 3,
  D: 2,
  C: 1,
};

export function countSuits(cards: readonly Card[]): Record<Suit, number> {
  const counts: Record<Suit, number> = { S: 0, H: 0, D: 0, C: 0 };
  for (const card of cards) {
    counts[card.suit] += 1;
  }
  return counts;
}

export function countHonors(cards: readonly Card[]): number {
  let honors = 0;
  for (const card of cards) {
    if (card.rank >= 10) honors += 1;
  }
  return honors;
}

export function countAces(cards: readonly Card[]): number {
  let aces = 0;
  for (const card of cards) {
    if (card.rank === 14) aces += 1;
  }
  return aces;
}

export function suitHcp(cards: readonly Card[], suit: Suit): number {
  let pts = 0;
  for (const c of cards) {
    if (c.suit !== suit) continue;
    if (c.rank === 14) pts += 4;
    else if (c.rank === 13) pts += 3;
    else if (c.rank === 12) pts += 2;
    else if (c.rank === 11) pts += 1;
  }
  return pts;
}

function countSuitHonors(cards: readonly Card[], suit: Suit): number {
  let honors = 0;
  for (const c of cards) {
    if (c.suit === suit && c.rank >= 10) honors += 1;
  }
  return honors;
}

export function hasStopper(cards: readonly Card[], suit: Suit): boolean {
  const inSuit = cards.filter((c) => c.suit === suit);
  if (inSuit.some((c) => c.rank === 14)) return true;
  if (inSuit.some((c) => c.rank === 13) && inSuit.length >= 2) return true;
  if (inSuit.some((c) => c.rank === 12) && inSuit.length >= 3) return true;
  return false;
}

export function isBalanced(counts: Record<Suit, number>): boolean {
  let doubletons = 0;
  for (const suit of SUITS) {
    if (counts[suit] <= 1) return false;
    if (counts[suit] === 2) doubletons += 1;
  }
  return doubletons <= 1;
}

function isBalancedForNt(
  own: Record<Suit, number>,
  partner: Record<Suit, number>,
): boolean {
  if (isBalanced(own) && isBalanced(partner)) return true;
  const noShortness = SUITS.every((s) => own[s] >= 2 && partner[s] >= 2);
  return noShortness && SUITS.every((s) => own[s] + partner[s] >= 5);
}

/**
 * Returns true if our hand has a completely worthless short suit (len <= 2, 0 HCP)
 * and partner lacks enough excess HCP (>= 14) to reliably cover that suit in NT.
 */
function hasUnstoppedShortSuitRisk(
  ownHand: readonly Card[] | undefined,
  own: Record<Suit, number>,
  partnerHcp: number | undefined,
): boolean {
  if (!ownHand || ownHand.length === 0) return false;
  if ((partnerHcp ?? 0) >= 14) return false;
  for (const suit of SUITS) {
    if (own[suit] <= 2 && suitHcp(ownHand, suit) === 0) {
      return true;
    }
  }
  return false;
}

export function evaluateCombinedFit(
  own: Record<Suit, number>,
  partner: Record<Suit, number>,
): { strain: Strain; fitLength: number } {
  let bestSuit: Suit | null = null;
  let bestLen = 7;

  for (const suit of SUITS) {
    const combined = own[suit] + partner[suit];
    if (combined >= 8) {
      if (
        combined > bestLen ||
        (combined === bestLen &&
          bestSuit !== null &&
          SUIT_TIE_PRIORITY[suit] > SUIT_TIE_PRIORITY[bestSuit])
      ) {
        bestLen = combined;
        bestSuit = suit;
      }
    }
  }

  return bestSuit
    ? { strain: bestSuit, fitLength: bestLen }
    : { strain: 'NT', fitLength: 0 };
}

/**
 * Selects the optimal partnership strain considering the active Handz scoring tier.
 * - Levels 1–3 (`level1_flat`, `level2_game`): all strains score 30/trick and game is level 4+, so pick longest 8+ fit.
 * - Levels 4–10 (`level3_strains_slams`, `full_bridge`): prioritize 8+ Major fits over 8–9 card minor fits, and prefer 3NT over
 *   an 8-card (or balanced game-zone 9-card) minor fit on balanced 25+ HCP hands.
 */
export function selectBestStrain(
  own: Record<Suit, number>,
  partner: Record<Suit, number>,
  combinedHcp: number,
  handzLevel: HandzLevel,
  ownHand?: readonly Card[],
  partnerHcp?: number,
): { strain: Strain; fitLength: number } {
  const config = getLevelConfig(handzLevel);
  if (
    config.scoringTier === 'level1_flat' ||
    config.scoringTier === 'level2_game'
  ) {
    return evaluateCombinedFit(own, partner);
  }

  const spades = own.S + partner.S;
  const hearts = own.H + partner.H;
  const diamonds = own.D + partner.D;
  const clubs = own.C + partner.C;

  let bestMajor: Suit | null = null;
  let bestMajorLen = 7;
  if (spades >= 8 && spades >= hearts) {
    bestMajor = 'S';
    bestMajorLen = spades;
  } else if (hearts >= 8) {
    bestMajor = 'H';
    bestMajorLen = hearts;
  }

  let bestMinor: Suit | null = null;
  let bestMinorLen = 7;
  if (diamonds >= 8 && diamonds >= clubs) {
    bestMinor = 'D';
    bestMinorLen = diamonds;
  } else if (clubs >= 8) {
    bestMinor = 'C';
    bestMinorLen = clubs;
  }

  // Prefer an 8+ card Major fit unless a minor fit is at least 2 cards longer (e.g. 10 vs 8)
  if (bestMajor !== null) {
    if (bestMinor !== null && bestMinorLen >= bestMajorLen + 2) {
      return { strain: bestMinor, fitLength: bestMinorLen };
    }
    return { strain: bestMajor, fitLength: bestMajorLen };
  }

  if (bestMinor !== null) {
    // On balanced 25+ HCP hands with no major fit, prefer 3NT (9 tricks for Game)
    // over stopping in 3m or straining for 5m (11 tricks), unless our hand has
    // a worthless short suit (len <= 2, 0 HCP) and partner lacks excess HCP (>= 14).
    if (
      combinedHcp >= 25 &&
      isBalancedForNt(own, partner) &&
      (bestMinorLen === 8 || (bestMinorLen === 9 && combinedHcp < 28)) &&
      !hasUnstoppedShortSuitRisk(ownHand, own, partnerHcp)
    ) {
      return { strain: 'NT', fitLength: 0 };
    }
    return { strain: bestMinor, fitLength: bestMinorLen };
  }

  return { strain: 'NT', fitLength: 0 };
}

function shortnessPointsForTrump(
  counts: Record<Suit, number>,
  trump: Suit,
): number {
  let shortPts = 0;
  for (const suit of SUITS) {
    if (suit === trump) continue;
    const len = counts[suit];
    if (len === 0) shortPts += 3;
    else if (len === 1) shortPts += 2;
    else if (len === 2) shortPts += 1;
  }
  return shortPts;
}

/**
 * Manual p. 9 Distributional Values:
 * When holding an 8+ card trump fit, add shortness points (void=3, singleton=2,
 * doubleton=1) primarily in the short trump hand (or the shorter-side-suit hand
 * on a symmetric 4-4 fit), plus +1 per trump beyond 8.
 */
export function calculateDistributionalBonus(
  own: Record<Suit, number>,
  partner: Record<Suit, number>,
  strain: Strain,
  fitLength: number,
): number {
  if (strain === 'NT' || fitLength < 8) return 0;

  // Identify the short trump hand (ruffing hand); symmetric on equal trump lengths
  let shortPts: number;
  if (own[strain] < partner[strain]) {
    shortPts = shortnessPointsForTrump(own, strain);
  } else if (partner[strain] < own[strain]) {
    shortPts = shortnessPointsForTrump(partner, strain);
  } else {
    shortPts = Math.max(
      shortnessPointsForTrump(own, strain),
      shortnessPointsForTrump(partner, strain),
    );
  }

  const extraTrumps = Math.max(0, fitLength - 8);
  // Cap distributional adjustment so weak hands don't wildly overbid
  return Math.min(5, shortPts + extraTrumps);
}

export function gameLevelForStrain(strain: Strain, level: HandzLevel): BidLevel {
  const config = getLevelConfig(level);
  if (
    config.scoringTier === 'level1_flat' ||
    config.scoringTier === 'level2_game'
  ) {
    return 4;
  }
  if (strain === 'NT') return 3;
  if (strain === 'S' || strain === 'H') return 4;
  return 5;
}

export function requiredHcpForContract(bidLevel: BidLevel, strain: Strain): number {
  if (bidLevel >= 7) return 37;
  if (bidLevel === 6) return 33;
  if (strain === 'NT') {
    if (bidLevel >= 3) return 25;
    if (bidLevel === 2) return 22;
    return 19;
  }
  if (strain === 'S' || strain === 'H') {
    if (bidLevel >= 4) return 25;
    if (bidLevel === 3) return 23;
    if (bidLevel === 2) return 20;
    return 18;
  }
  if (bidLevel >= 5) return 28;
  if (bidLevel === 4) return 26;
  if (bidLevel === 3) return 23;
  if (bidLevel === 2) return 21;
  return 19;
}

export function targetLevelForStrength(
  effectivePts: number,
  strain: Strain,
  handzLevel: HandzLevel,
): number {
  const config = getLevelConfig(handzLevel);
  if (
    config.scoringTier === 'level1_flat' ||
    config.scoringTier === 'level2_game'
  ) {
    if (strain !== 'NT' && effectivePts >= 25) return 4;
    if (strain === 'NT' && effectivePts >= 27) return 4;
    if (effectivePts >= 23) return 3;
    if (effectivePts >= 20) return 2;
    if (effectivePts >= 18) return 1;
    return 0;
  }

  if (effectivePts >= 37) return 7;
  if (effectivePts >= 33) return 6;

  if (strain === 'NT') {
    if (effectivePts >= 25) return 3;
    if (effectivePts >= 22) return 2;
    if (effectivePts >= 19) return 1;
    return 0;
  }

  if (strain === 'S' || strain === 'H') {
    if (effectivePts >= 25) return 4;
    if (effectivePts >= 23) return 3;
    if (effectivePts >= 20) return 2;
    if (effectivePts >= 18) return 1;
    return 0;
  }

  if (effectivePts >= 28) return 5;
  if (effectivePts >= 24) return 3;
  if (effectivePts >= 21) return 2;
  if (effectivePts >= 19) return 1;
  return 0;
}

function cheapestLegalStrainBid(
  legalBids: readonly BidCall[],
  strain: Strain,
  maxLevel: number,
): BidCall | null {
  for (let lvl = 1; lvl <= Math.min(7, maxLevel); lvl++) {
    const call = makeStrainBid(lvl as BidLevel, strain);
    if (legalBids.includes(call)) {
      return call;
    }
  }
  return null;
}

function chooseBidLevel1(view: SanitizedGameView): BidCall {
  const seat = view.currentTurn;
  const partner = partnerOf(seat);
  const ownCounts = countSuits(view.yourHand);
  const partnerSuits = view.factSheets?.[partner]?.suits;
  const fit = partnerSuits
    ? evaluateCombinedFit(ownCounts, partnerSuits).fitLength >= 8
    : SUITS.some((s) => ownCounts[s] >= 5);

  const honors = countHonors(view.yourHand);
  let maxBid = 0;
  if (fit) {
    if (honors >= 7) maxBid = 3;
    else if (honors >= 6) maxBid = 2;
    else if (honors >= 5) maxBid = 1;
  } else if (honors >= 6) {
    maxBid = 1;
  }

  const highest = view.highestBid;
  const mySide = partnershipOf(seat);
  const partnerWinning = highest !== null && partnershipOf(highest.seat) === mySide;
  const myPriorBids = view.auction.filter(
    (e) => e.seat === seat && isContractBid(e.bid),
  ).length;

  if (partnerWinning) {
    if (myPriorBids > 0 || !fit) return 'P';
    const raiseCap = honors >= 6 ? 4 : honors >= 5 ? 3 : honors >= 4 ? 2 : 0;
    const nextLvl = highest.level + 1;
    if (nextLvl <= raiseCap) {
      const candidate = String(nextLvl) as BidCall;
      if (view.legalBids.includes(candidate)) return candidate;
    }
    return 'P';
  }

  if (maxBid >= 1) {
    const desired = highest ? highest.level + 1 : 1;
    if (desired <= maxBid) {
      const candidate = String(desired) as BidCall;
      if (view.legalBids.includes(candidate)) return candidate;
    }
  }

  return 'P';
}

/**
 * Sanity-checks Ace coverage before bidding slams (Levels 4–9) using fair-information
 * own Aces + partner's visible HCP. Prevents jumping to 6-level off two Aces or
 * 7-level without likely coverage of all 4 Aces.
 */
export function applySlamAceCheck(
  targetLevel: number,
  gameLvl: BidLevel,
  ownAces: number,
  partnerHcp: number,
): number {
  let lvl = targetLevel;
  if (lvl >= 7) {
    const missingFor7 = Math.max(0, 4 - ownAces);
    const hasAll4Likely =
      missingFor7 === 0 || partnerHcp >= missingFor7 * 6 + 4;
    if (!hasAll4Likely) {
      lvl = 6;
    }
  }
  if (lvl === 6) {
    const neededFor6 = Math.max(0, 3 - ownAces);
    const has3AcesLikely = neededFor6 === 0 || partnerHcp >= neededFor6 * 6;
    if (!has3AcesLikely) {
      lvl = gameLvl;
    }
  }
  return lvl;
}

function chooseBidWithKnownPartner(
  view: SanitizedGameView,
  partnerSuits: Record<Suit, number>,
  partnerHcp: number,
): BidCall {
  const seat = view.currentTurn;
  const partner = partnerOf(seat);
  const config = getLevelConfig(view.level);
  const ownCounts = countSuits(view.yourHand);
  const ownHcp = calculateHcp(view.yourHand);
  const combinedHcp = ownHcp + partnerHcp;
  const { strain: bestStrain, fitLength } = selectBestStrain(
    ownCounts,
    partnerSuits,
    combinedHcp,
    view.level,
    view.yourHand,
    partnerHcp,
  );
  const distBonus =
    config.auctionKind === 'level_strain'
      ? calculateDistributionalBonus(ownCounts, partnerSuits, bestStrain, fitLength)
      : fitLength >= 9
        ? fitLength - 8
        : 0;
  const effectivePts = combinedHcp + distBonus;
  const rawTargetLevel = targetLevelForStrength(
    effectivePts,
    bestStrain,
    view.level,
  );
  const gameLvl = gameLevelForStrain(bestStrain, view.level);
  const hasSlams =
    config.scoringTier === 'level3_strains_slams' ||
    config.scoringTier === 'full_bridge';
  const targetLevel = hasSlams
    ? applySlamAceCheck(
        rawTargetLevel,
        gameLvl,
        countAces(view.yourHand),
        partnerHcp,
      )
    : rawTargetLevel;

  const highest = view.highestBid;
  const mySide = partnershipOf(seat);
  const oppSide = mySide === 'NS' ? 'EW' : 'NS';
  const myVul =
    config.hasVulnerability && isSideVulnerable(view.vulnerability, mySide);
  const oppVul =
    config.hasVulnerability && isSideVulnerable(view.vulnerability, oppSide);
  const partnerWinning = highest !== null && partnershipOf(highest.seat) === mySide;

  // Law of Total Tricks: compete to 3-level with a 9+ fit when opps bid at 2-level
  let competitiveCap = targetLevel;
  if (
    highest &&
    !partnerWinning &&
    bestStrain !== 'NT' &&
    fitLength >= 9 &&
    highest.level <= 2 &&
    effectivePts >= (myVul ? 19 : 17)
  ) {
    competitiveCap = Math.max(competitiveCap, 3);
  }

  if (config.auctionKind === 'level_only') {
    if (competitiveCap <= 0) return 'P';

    if (partnerWinning) {
      if (targetLevel >= gameLvl && highest.level < targetLevel) {
        const jump = String(targetLevel) as BidCall;
        if (view.legalBids.includes(jump)) return jump;
      }
      return 'P';
    }

    if (targetLevel >= gameLvl) {
      const jump = String(targetLevel) as BidCall;
      if (view.legalBids.includes(jump)) return jump;
    }
    const desired = highest ? highest.level + 1 : 1;
    if (desired <= competitiveCap) {
      const candidate = String(desired) as BidCall;
      if (view.legalBids.includes(candidate)) return candidate;
    }
    return 'P';
  }

  // Levels 5–9 (partner sheet known): level + strain + vul-aware X/XX
  if (highest && !partnerWinning) {
    if (view.legalBids.includes('X') && highest.strain) {
      const oppSeats: Seat[] = mySide === 'NS' ? ['E', 'W'] : ['N', 'S'];
      const oppSheetA = view.factSheets?.[oppSeats[0]!];
      const oppSheetB = view.factSheets?.[oppSeats[1]!];
      if (oppSheetA?.hcp != null && oppSheetB?.hcp != null) {
        const oppHcp = oppSheetA.hcp + oppSheetB.hcp;
        const oppFit =
          highest.strain !== 'NT' && oppSheetA.suits && oppSheetB.suits
            ? oppSheetA.suits[highest.strain] + oppSheetB.suits[highest.strain]
            : 0;
        const oppEffectiveHcp = oppHcp + (oppFit >= 9 ? (oppFit - 8) * 2 : 0);
        const needed = requiredHcpForContract(highest.level, highest.strain);
        // More willing to double vulnerable opponents or high-level bids; avoid risky 1-level doubles
        const marginNeeded =
          highest.level === 1
            ? 7
            : oppVul
              ? highest.level >= 3
                ? 3
                : 4
              : highest.level >= 3
                ? 4
                : 5;
        if (needed - oppEffectiveHcp >= marginNeeded) {
          return 'X';
        }
      }

      // Trump-stack Penalty Double in Levels 6–9: 4+ trumps with >= 5 HCP in opp's trump suit at 2+ level
      if (
        highest.strain !== 'NT' &&
        highest.level >= 2 &&
        ownCounts[highest.strain] >= 4 &&
        suitHcp(view.yourHand, highest.strain) >= 5 &&
        targetLevel < 6 &&
        (combinedHcp >= 19 ||
          (ownCounts[highest.strain] >= 5 && combinedHcp >= 16))
      ) {
        return 'X';
      }
    }

    // Identify who placed the penalty double on the current highest bid (survives opponent's XX)
    let doubledByUsSeat: Seat | null = null;
    if (highest.doubled === 'X' || highest.doubled === 'XX') {
      for (let i = view.auction.length - 1; i >= 0; i--) {
        const entry = view.auction[i]!;
        if (isContractBid(entry.bid)) break;
        if (entry.bid === 'X') {
          doubledByUsSeat = entry.seat;
          break;
        }
      }
    }

    // Sit for partner's penalty double unless we have a game of our own, and never pull
    // our side's penalty double after opponents Redouble (XX) when holding a trump stack
    // or without a game of our own.
    const hasTrumpStackAgainstHighest =
      highest.strain !== undefined &&
      highest.strain !== 'NT' &&
      ownCounts[highest.strain] >= 4;
    if (
      (highest.doubled === 'X' &&
        (doubledByUsSeat === partner ||
          (doubledByUsSeat === null && highest.doubledBy === partner)) &&
        targetLevel < gameLvl) ||
      (highest.doubled === 'XX' &&
        (doubledByUsSeat === seat ||
          targetLevel < gameLvl ||
          hasTrumpStackAgainstHighest))
    ) {
      return 'P';
    }

    if (targetLevel >= gameLvl) {
      const gameCall = makeStrainBid(targetLevel as BidLevel, bestStrain);
      if (view.legalBids.includes(gameCall)) return gameCall;
    }
    const competitive = cheapestLegalStrainBid(
      view.legalBids,
      bestStrain,
      competitiveCap,
    );
    return competitive ?? 'P';
  }

  if (partnerWinning && highest) {
    if (
      highest.doubled === 'X' &&
      view.legalBids.includes('XX') &&
      highest.strain &&
      effectivePts >= requiredHcpForContract(highest.level, highest.strain) + 3
    ) {
      return 'XX';
    }

    if (targetLevel <= 0) return 'P';

    if (highest.strain === bestStrain) {
      if (targetLevel >= gameLvl && highest.level < targetLevel) {
        const gameCall = makeStrainBid(targetLevel as BidLevel, bestStrain);
        if (view.legalBids.includes(gameCall)) return gameCall;
      }
      return 'P';
    }

    if (targetLevel >= gameLvl) {
      const gameCall = makeStrainBid(targetLevel as BidLevel, bestStrain);
      if (view.legalBids.includes(gameCall)) return gameCall;
    }
    const switchCall = cheapestLegalStrainBid(
      view.legalBids,
      bestStrain,
      targetLevel,
    );
    return switchCall ?? 'P';
  }

  if (targetLevel <= 0) return 'P';

  if (targetLevel >= gameLvl) {
    const gameCall = makeStrainBid(targetLevel as BidLevel, bestStrain);
    if (view.legalBids.includes(gameCall)) return gameCall;
  }
  const opening = cheapestLegalStrainBid(view.legalBids, bestStrain, targetLevel);
  return opening ?? 'P';
}

function chooseNaturalOpening(
  counts: Record<Suit, number>,
  hcp: number,
  legalBids: readonly BidCall[],
): BidCall {
  const bal = isBalanced(counts);
  const hasFiveMajor = counts.S >= 5 || counts.H >= 5;

  if (hcp >= 22 && legalBids.includes('2C')) return '2C';
  if (hcp >= 20 && hcp <= 21 && bal && !hasFiveMajor && legalBids.includes('2NT')) {
    return '2NT';
  }
  if (hcp >= 15 && hcp <= 17 && bal && !hasFiveMajor && legalBids.includes('1NT')) {
    return '1NT';
  }

  if (hcp >= 12) {
    if (counts.S >= 5 && counts.S >= counts.H && legalBids.includes('1S')) {
      return '1S';
    }
    if (counts.H >= 5 && legalBids.includes('1H')) {
      return '1H';
    }
    if (counts.D > counts.C || (counts.D === counts.C && counts.D >= 4)) {
      if (legalBids.includes('1D')) return '1D';
    }
    if (legalBids.includes('1C')) return '1C';
  }

  return 'P';
}

function choosePreemptOpening(
  hand: readonly Card[],
  counts: Record<Suit, number>,
  hcp: number,
  legalBids: readonly BidCall[],
): BidCall {
  if (hcp < 6 || hcp > 10) return 'P';

  // 3-level preempt: 6–10 HCP, 7+ card suit with decent quality
  let bestPreemptSuit: Suit | null = null;
  let bestPreemptLen = 6;
  for (const suit of ['S', 'H', 'D', 'C'] as const) {
    const len = counts[suit];
    if (len < 7) continue;
    const sHcp = suitHcp(hand, suit);
    const honors = countSuitHonors(hand, suit);
    const goodQuality =
      (sHcp >= 4 && honors >= 2) || (sHcp >= 3 && honors >= 3);
    if (!goodQuality) continue;
    if (len > bestPreemptLen) {
      bestPreemptLen = len;
      bestPreemptSuit = suit;
    }
  }
  if (bestPreemptSuit !== null) {
    const call = makeStrainBid(3, bestPreemptSuit);
    if (legalBids.includes(call)) return call;
  }

  // Weak Two (2D / 2H / 2S — never 2C): 6–10 HCP, 6-card suit with >= 4 suit HCP
  // & >= 2 top honors, no void, and no side 4-card major
  const hasVoid = SUITS.some((s) => counts[s] === 0);
  if (!hasVoid) {
    for (const suit of ['S', 'H', 'D'] as const) {
      if (counts[suit] !== 6) continue;
      if (suit !== 'S' && counts.S >= 4) continue;
      if (suit !== 'H' && counts.H >= 4) continue;
      if (suitHcp(hand, suit) >= 4 && countSuitHonors(hand, suit) >= 2) {
        const call = makeStrainBid(2, suit);
        if (legalBids.includes(call)) return call;
      }
    }
  }

  return 'P';
}

function chooseOvercall(
  hand: readonly Card[],
  counts: Record<Suit, number>,
  hcp: number,
  oppStrain: Strain | undefined,
  legalBids: readonly BidCall[],
): BidCall {
  const bal = isBalanced(counts);

  // 1NT overcall: 15–18 balanced with stopper in opponent's suit
  if (
    hcp >= 15 &&
    hcp <= 18 &&
    bal &&
    oppStrain &&
    oppStrain !== 'NT' &&
    hasStopper(hand, oppStrain) &&
    legalBids.includes('1NT')
  ) {
    return '1NT';
  }

  // 5+ card suit overcall with decent suit quality (never cue-bidding opponent's suit)
  if (hcp >= 10) {
    for (const suit of ['S', 'H', 'D', 'C'] as const) {
      if (suit === oppStrain) continue;
      if (counts[suit] >= 5 && suitHcp(hand, suit) >= 3) {
        const maxLvl = hcp >= 13 ? 2 : 1;
        const call = cheapestLegalStrainBid(legalBids, suit, maxLvl);
        if (call) return call;
      }
    }
  }

  return 'P';
}

function chooseBidLevel8(view: SanitizedGameView): BidCall {
  const seat = view.currentTurn;
  const partner = partnerOf(seat);
  const partnerSheet = view.factSheets?.[partner];

  if (partnerSheet?.visible && partnerSheet.suits && partnerSheet.hcp != null) {
    return chooseBidWithKnownPartner(view, partnerSheet.suits, partnerSheet.hcp);
  }

  const ownCounts = countSuits(view.yourHand);
  const ownHcp = calculateHcp(view.yourHand);
  const myPriorBids = view.auction.filter(
    (e) => e.seat === seat && isContractBid(e.bid),
  ).length;

  // Manual p. 13: strong hand (15+) bids to remain hidden; weaker hand Reveals
  if (ownHcp >= 15 && myPriorBids === 0) {
    const natural =
      view.highestBid === null
        ? chooseNaturalOpening(ownCounts, ownHcp, view.legalBids)
        : chooseOvercall(
            view.yourHand,
            ownCounts,
            ownHcp,
            view.highestBid.strain,
            view.legalBids,
          );
    if (natural !== 'P') return natural;
  }

  if (view.legalBids.includes('R')) {
    return 'R';
  }

  return 'P';
}

export interface Level9AuctionInfo {
  firstContractEntry: { seat: Seat; level: BidLevel; strain: Strain } | null;
  myNaturalSuits: { level: BidLevel; suit: Suit }[];
  partnerNaturalSuits: { level: BidLevel; suit: Suit }[];
  oppBidSuits: Set<Suit>;
  hasNaturalSuitForSide: boolean;
  agreedSuit: Suit | null;
  knownFitLength: number;
  partnerMinHcp: number;
  sawBlackwood4NTByMe: boolean;
  sawBlackwood4NTByPartner: boolean;
}

export function analyzeLevel9Auction(
  view: SanitizedGameView,
  seat: Seat,
  partner: Seat,
  ownCounts: Record<Suit, number>,
): Level9AuctionInfo {
  const mySide = partnershipOf(seat);
  let firstContractEntry: { seat: Seat; level: BidLevel; strain: Strain } | null =
    null;
  const firstBidBySeat: Partial<
    Record<Seat, { level: BidLevel; strain: Strain }>
  > = {};
  const staymanBySeat = new Set<Seat>();
  const myNaturalSuits: { level: BidLevel; suit: Suit }[] = [];
  const partnerNaturalSuits: { level: BidLevel; suit: Suit }[] = [];
  const partnerSuitMinLen: Partial<Record<Suit, number>> = {};
  const oppBidSuits = new Set<Suit>();

  let hasNaturalSuitForSide = false;
  let hasSharedNaturalSuit = false;
  let oppHasContractBid = false;
  let sawBlackwood4NTByMe = false;
  let sawBlackwood4NTByPartner = false;
  let partnerMinHcp = 0;
  let partnerContractCount = 0;
  let lastContractBid: { seat: Seat; level: BidLevel; strain: Strain } | null =
    null;
  let lastOurSideBid: {
    level: BidLevel;
    strain: Strain;
    isArtificial: boolean;
  } | null = null;

  const updatePartnerMin = (pts: number) => {
    if (pts > partnerMinHcp) partnerMinHcp = pts;
  };
  const updatePartnerSuitLen = (suit: Suit, len: number) => {
    const prev = partnerSuitMinLen[suit] ?? 0;
    if (len > prev) partnerSuitMinLen[suit] = len;
  };

  for (const entry of view.auction) {
    if (entry.bid === 'X') {
      // Turn-1 Takeout Double by partner shows 12+ HCP
      if (
        entry.seat === partner &&
        firstBidBySeat[partner] === undefined &&
        firstBidBySeat[seat] === undefined &&
        firstContractEntry !== null &&
        partnershipOf(firstContractEntry.seat) !== mySide &&
        firstContractEntry.level <= 2 &&
        firstContractEntry.strain !== 'NT'
      ) {
        updatePartnerMin(12);
      }
      continue;
    }
    const parsed = parseContractBid(entry.bid);
    if (!parsed?.strain) continue;

    const eSeat = entry.seat;
    const ePartner = partnerOf(eSeat);
    const eSide = partnershipOf(eSeat);
    const prevOwnFirst = firstBidBySeat[eSeat] ?? null;
    const prevPartnerFirst = firstBidBySeat[ePartner] ?? null;
    const isOpening = firstContractEntry === null;

    if (isOpening) {
      firstContractEntry = {
        seat: eSeat,
        level: parsed.level,
        strain: parsed.strain,
      };
    }

    if (eSide !== mySide) {
      oppHasContractBid = true;
    }

    // Detect artificial Level 9 bids
    let isArtificial = false;
    if (
      eSide === mySide &&
      (sawBlackwood4NTByMe || sawBlackwood4NTByPartner) &&
      parsed.level === 5 &&
      parsed.strain !== 'NT'
    ) {
      // Blackwood Ace response (5C/5D/5H/5S)
      isArtificial = true;
    } else if (
      eSide === mySide &&
      parsed.level === 4 &&
      parsed.strain === 'NT' &&
      (hasSharedNaturalSuit ||
        (lastOurSideBid !== null &&
          !lastOurSideBid.isArtificial &&
          lastOurSideBid.strain !== 'NT'))
    ) {
      isArtificial = true;
      if (eSeat === seat) sawBlackwood4NTByMe = true;
      else sawBlackwood4NTByPartner = true;
    } else if (isOpening && parsed.level === 2 && parsed.strain === 'C') {
      isArtificial = true; // Strong 2C
    } else if (
      prevOwnFirst === null &&
      firstContractEntry?.seat === ePartner &&
      firstContractEntry.level === 2 &&
      firstContractEntry.strain === 'C' &&
      parsed.level === 2 &&
      parsed.strain === 'D'
    ) {
      isArtificial = true; // Artificial 2D waiting over strong 2C
    } else if (
      prevOwnFirst === null &&
      prevPartnerFirst?.level === 1 &&
      prevPartnerFirst.strain === 'NT' &&
      parsed.level === 2 &&
      parsed.strain === 'C'
    ) {
      isArtificial = true; // Stayman 2C
      staymanBySeat.add(eSeat);
    } else if (
      prevOwnFirst?.level === 1 &&
      prevOwnFirst.strain === 'NT' &&
      staymanBySeat.has(ePartner) &&
      parsed.level === 2 &&
      parsed.strain === 'D'
    ) {
      isArtificial = true; // Stayman 2D denial
    }

    if (!isArtificial && parsed.strain !== 'NT') {
      const suit = parsed.strain;
      if (eSide !== mySide) {
        oppBidSuits.add(suit);
      } else {
        hasNaturalSuitForSide = true;
        if (eSeat === seat) {
          if (partnerNaturalSuits.some((b) => b.suit === suit)) {
            hasSharedNaturalSuit = true;
          }
          myNaturalSuits.push({ level: parsed.level, suit });
        } else {
          if (myNaturalSuits.some((b) => b.suit === suit)) {
            hasSharedNaturalSuit = true;
          }
          const alreadyBidSuit = partnerNaturalSuits.some(
            (b) => b.suit === suit,
          );
          partnerNaturalSuits.push({ level: parsed.level, suit });

          // Infer partner's minimum length in this natural suit
          if (isOpening) {
            if (parsed.level === 3) updatePartnerSuitLen(suit, 7);
            else if (parsed.level === 2) updatePartnerSuitLen(suit, 6);
            else if (suit === 'S' || suit === 'H') updatePartnerSuitLen(suit, 5);
            else if (suit === 'D') updatePartnerSuitLen(suit, 4);
            else updatePartnerSuitLen(suit, 3);
          } else if (
            firstContractEntry !== null &&
            partnershipOf(firstContractEntry.seat) !== mySide &&
            prevOwnFirst === null &&
            prevPartnerFirst === null
          ) {
            // Partner overcalled
            updatePartnerSuitLen(suit, 5);
          } else if (alreadyBidSuit) {
            updatePartnerSuitLen(suit, 6);
          } else if (prevOwnFirst === null) {
            // Partner's first bid responding to our opening / overcall
            if (
              firstContractEntry?.seat === ePartner &&
              prevPartnerFirst?.level === 2 &&
              prevPartnerFirst.strain === 'C'
            ) {
              updatePartnerSuitLen(suit, 5);
            } else if (
              prevPartnerFirst?.level === 1 &&
              prevPartnerFirst.strain === 'NT'
            ) {
              updatePartnerSuitLen(suit, 5);
            } else if (prevPartnerFirst?.strain === suit) {
              // Raising our suit
              if (
                prevPartnerFirst.level === 1 &&
                (suit === 'C' || suit === 'D')
              ) {
                updatePartnerSuitLen(suit, suit === 'D' ? 4 : 5);
              } else {
                updatePartnerSuitLen(suit, 3);
              }
            } else if (parsed.level >= 2) {
              // 2-over-1 new suit response
              updatePartnerSuitLen(suit, 5);
            } else {
              // 1-level new suit response (1D/1H/1S)
              updatePartnerSuitLen(suit, 4);
            }
          } else if (
            prevOwnFirst.level === 1 &&
            prevOwnFirst.strain === 'NT' &&
            prevPartnerFirst?.strain === suit
          ) {
            // Preference back to our 1M after 1NT response: promises 2
            updatePartnerSuitLen(suit, 2);
          } else {
            // Rebid of a new 4+ suit or Stayman 2H/2S answer or raise of our 1M
            updatePartnerSuitLen(suit, 4);
          }
        }
      }
    }

    // Track partner's minimum promised HCP strictly from partner's auction calls
    if (eSeat === partner) {
      if (isOpening) {
        if (parsed.level === 2 && parsed.strain === 'C') updatePartnerMin(22);
        else if (parsed.level === 2 && parsed.strain === 'NT')
          updatePartnerMin(20);
        else if (parsed.level === 1 && parsed.strain === 'NT')
          updatePartnerMin(15);
        else if (parsed.level === 1) updatePartnerMin(12);
        else updatePartnerMin(6); // Weak Two or 3-level preempt
      } else if (prevOwnFirst === null && prevPartnerFirst === null) {
        // Partner overcalled opponent's bid
        if (parsed.level === 1 && parsed.strain === 'NT') updatePartnerMin(15);
        else if (parsed.level >= 2) updatePartnerMin(13);
        else updatePartnerMin(10);
      } else if (prevOwnFirst === null && prevPartnerFirst !== null) {
        // Partner's first response to our opening/overcall
        if (prevPartnerFirst.level === 1 && prevPartnerFirst.strain === 'NT') {
          if (parsed.level === 6) updatePartnerMin(17);
          else if (
            parsed.level === 4 ||
            (parsed.level === 3 && parsed.strain === 'NT')
          )
            updatePartnerMin(10);
          else if (parsed.level === 2 && parsed.strain === 'C')
            updatePartnerMin(8);
          else if (
            parsed.level === 3 ||
            (parsed.level === 2 && parsed.strain === 'NT')
          )
            updatePartnerMin(8);
        } else if (
          prevPartnerFirst.level === 2 &&
          prevPartnerFirst.strain === 'NT'
        ) {
          if (parsed.level === 6) updatePartnerMin(13);
          else if (parsed.level >= 3) updatePartnerMin(5);
        } else if (
          firstContractEntry?.seat === seat &&
          prevPartnerFirst.level === 2 &&
          prevPartnerFirst.strain === 'C'
        ) {
          if (parsed.level === 2 && parsed.strain !== 'D') updatePartnerMin(8);
        } else if (prevPartnerFirst.level === 1) {
          if (parsed.level === 4 && parsed.strain === prevPartnerFirst.strain)
            updatePartnerMin(13);
          else if (parsed.level === 3 && parsed.strain === 'NT')
            updatePartnerMin(13);
          else if (parsed.level === 2 && parsed.strain === 'NT')
            updatePartnerMin(11);
          else if (
            parsed.level === 3 &&
            parsed.strain === prevPartnerFirst.strain
          )
            updatePartnerMin(
              firstContractEntry?.seat === seat && !oppHasContractBid ? 10 : 5,
            );
          else if (
            parsed.level === 2 &&
            parsed.strain !== 'NT' &&
            parsed.strain !== prevPartnerFirst.strain
          )
            updatePartnerMin(10); // 2-over-1 new suit
          else updatePartnerMin(6);
        } else if (prevPartnerFirst.level >= 2) {
          // Response to our Weak Two / Preempt / 2-level overcall
          if (
            parsed.level >= 4 ||
            (parsed.level === 3 && parsed.strain === 'NT')
          )
            updatePartnerMin(13);
          else updatePartnerMin(6);
        }
      } else if (prevOwnFirst !== null && !isArtificial) {
        const partnerOpened = firstContractEntry?.seat === partner;
        const prevBidLevel = lastContractBid?.level ?? 1;
        const prevBidWasMyInvite =
          lastContractBid?.seat === seat &&
          ((lastContractBid.level === 3 &&
            (lastContractBid.strain === 'S' || lastContractBid.strain === 'H')) ||
            (lastContractBid.level === 2 && lastContractBid.strain === 'NT'));

        if (partnerContractCount === 1) {
          // Partner's first rebid (distinguish true jumps from minimum rebids/acceptances!)
          if (
            partnerOpened &&
            prevOwnFirst.level === 1 &&
            prevOwnFirst.strain !== 'NT'
          ) {
            if (prevBidWasMyInvite) {
              // Partner simply accepted our game invite (3M -> 4M or 2NT -> 3NT): promises ~14
              if (parsed.level === 4 || (parsed.level === 3 && parsed.strain === 'NT')) {
                updatePartnerMin(14);
              }
            } else if (prevBidLevel === 1) {
              // Partner rebid over our 1-level response (1S/1H/1D/1NT)
              if (parsed.level === 3 && parsed.strain === 'NT') updatePartnerMin(20);
              else if (
                parsed.level === 4 &&
                (parsed.strain === 'S' || parsed.strain === 'H')
              )
                updatePartnerMin(19);
              else if (parsed.level === 2 && parsed.strain === 'NT')
                updatePartnerMin(18);
              else if (parsed.level === 3 && parsed.strain !== 'NT')
                updatePartnerMin(
                  prevPartnerFirst?.strain === 'NT' &&
                    parsed.strain !== prevOwnFirst.strain
                    ? 19
                    : 16,
                );
              else if (
                parsed.level === 2 &&
                parsed.strain === 'S' &&
                prevOwnFirst.strain !== 'S' &&
                prevPartnerFirst?.strain === 'H'
              )
                updatePartnerMin(19);
            } else if (prevBidLevel === 2) {
              // Partner rebid over our 2-level response (2m/2M raise or 2-over-1)
              const myFirstWasRaise = prevPartnerFirst?.strain === prevOwnFirst.strain;
              if (myFirstWasRaise) {
                if (parsed.level === 4 && (parsed.strain === 'S' || parsed.strain === 'H'))
                  updatePartnerMin(18);
                else if (parsed.level === 3 && parsed.strain === 'NT')
                  updatePartnerMin(18);
                else if (parsed.level === 3) updatePartnerMin(16);
                else if (parsed.level === 2 && parsed.strain === 'NT')
                  updatePartnerMin(16);
              } else {
                // Over 2-over-1 new suit (10+ HCP)
                if (parsed.level === 4 && parsed.strain === prevOwnFirst.strain)
                  updatePartnerMin(17);
                else if (parsed.level === 4) updatePartnerMin(14);
                else if (parsed.level === 3 && parsed.strain === 'NT')
                  updatePartnerMin(15);
                else if (parsed.level === 3 && parsed.strain === prevOwnFirst.strain)
                  updatePartnerMin(15);
                // Note: 3X single raise of responder's 2X only promises 12!
              }
            }
          } else if (!partnerOpened) {
            // Responder's second bid
            if (prevBidWasMyInvite) {
              // Responder accepted our 3M or 2NT invite: promises ~8–9 (not 13!)
              if (parsed.level === 4) updatePartnerMin(9);
              else if (parsed.level === 3 && parsed.strain === 'NT')
                updatePartnerMin(7);
            } else if (prevBidLevel <= 2) {
              if (
                parsed.level === 4 ||
                (parsed.level === 3 && parsed.strain === 'NT')
              )
                updatePartnerMin(13);
              else if (parsed.level === 2 && parsed.strain === 'NT')
                updatePartnerMin(10);
              else if (parsed.level === 3) updatePartnerMin(10);
            }
          }
        } else {
          // Partner's 3rd+ bid (typically accepting an invite after already limiting hand)
          if (partnerOpened && prevBidWasMyInvite) {
            const opened1NT =
              prevOwnFirst.level === 1 && prevOwnFirst.strain === 'NT';
            updatePartnerMin(opened1NT ? 16 : 14);
          }
        }
      }
      partnerContractCount += 1;
    }

    lastContractBid = {
      seat: eSeat,
      level: parsed.level,
      strain: parsed.strain,
    };

    if (eSide === mySide) {
      lastOurSideBid = {
        level: parsed.level,
        strain: parsed.strain,
        isArtificial,
      };
    }

    if (firstBidBySeat[eSeat] === undefined) {
      firstBidBySeat[eSeat] = { level: parsed.level, strain: parsed.strain };
    }
  }

  // Determine agreed trump suit and known combined fit length
  let agreedSuit: Suit | null = null;
  let knownFitLength = 0;

  // 1. Suit bid naturally by BOTH partners (most recent shared suit first)
  for (let i = partnerNaturalSuits.length - 1; i >= 0; i--) {
    const pSuit = partnerNaturalSuits[i]!.suit;
    if (myNaturalSuits.some((m) => m.suit === pSuit)) {
      const pLen = partnerSuitMinLen[pSuit] ?? 3;
      const fit = ownCounts[pSuit] + pLen;
      if (fit >= 8) {
        agreedSuit = pSuit;
        knownFitLength = fit;
        break;
      }
    }
  }

  // 2. Partner bid a natural suit and our hand directly supports it to 8+
  if (agreedSuit === null) {
    for (let i = partnerNaturalSuits.length - 1; i >= 0; i--) {
      const pSuit = partnerNaturalSuits[i]!.suit;
      const pLen = partnerSuitMinLen[pSuit] ?? 3;
      const fit = ownCounts[pSuit] + pLen;
      if (fit >= 8) {
        agreedSuit = pSuit;
        knownFitLength = fit;
        break;
      }
    }
  }

  // 3. Partner opened 1NT/2NT (promises >= 2 in every suit) and we hold a 6+ suit we bid
  if (agreedSuit === null) {
    const pFirst = firstBidBySeat[partner];
    if (pFirst?.strain === 'NT' && myNaturalSuits.length > 0) {
      const mSuit = myNaturalSuits[myNaturalSuits.length - 1]!.suit;
      if (ownCounts[mSuit] >= 6) {
        agreedSuit = mSuit;
        knownFitLength = ownCounts[mSuit] + 2;
      }
    }
  }

  return {
    firstContractEntry,
    myNaturalSuits,
    partnerNaturalSuits,
    oppBidSuits,
    hasNaturalSuitForSide,
    agreedSuit,
    knownFitLength,
    partnerMinHcp,
    sawBlackwood4NTByMe,
    sawBlackwood4NTByPartner,
  };
}

function chooseBlackwoodAnswer(
  hand: readonly Card[],
  legalBids: readonly BidCall[],
): BidCall {
  const aces = countAces(hand);
  const answer: BidCall =
    aces === 1 ? '5D' : aces === 2 ? '5H' : aces === 3 ? '5S' : '5C';
  return legalBids.includes(answer) ? answer : 'P';
}

function chooseBlackwoodFollowUp(
  hand: readonly Card[],
  ownCounts: Record<Suit, number>,
  ownHcp: number,
  info: Level9AuctionInfo,
  partnerAnswerBid: BidCall,
  highest: NonNullable<SanitizedGameView['highestBid']>,
  legalBids: readonly BidCall[],
): BidCall {
  const trumpSuit: Suit =
    info.agreedSuit ??
    info.partnerNaturalSuits[info.partnerNaturalSuits.length - 1]?.suit ??
    info.myNaturalSuits[info.myNaturalSuits.length - 1]?.suit ??
    (['S', 'H', 'D', 'C'] as const).reduce((best, s) =>
      ownCounts[s] > ownCounts[best] ? s : best,
    );

  const ownAces = countAces(hand);
  let partnerAces = 0;
  if (partnerAnswerBid === '5D') partnerAces = 1;
  else if (partnerAnswerBid === '5H') partnerAces = 2;
  else if (partnerAnswerBid === '5S') partnerAces = 3;
  else if (partnerAnswerBid === '5C') {
    // 5C = 0 or 4 Aces; if we hold any Ace it must be 0.
    // With 0 Aces ourselves, the entire remaining deck has at most 24 - ownHcp non-Ace HCP,
    // so if partnerMinHcp >= 19 OR ownHcp + partnerMinHcp > 24, partner cannot hold 0 Aces -> 4 Aces!
    partnerAces =
      ownAces === 0 &&
      (info.partnerMinHcp >= 19 || ownHcp + info.partnerMinHcp > 24)
        ? 4
        : 0;
  }

  const totalAces = ownAces + partnerAces;
  const shortPts = Math.min(3, shortnessPointsForTrump(ownCounts, trumpSuit));
  const extraTrumps = Math.max(0, info.knownFitLength - 8);
  const distBonus = Math.min(4, shortPts + extraTrumps);
  // Each confirmed Ace in partner's hand is worth 4 HCP, giving a hard floor on partner's HCP
  const effectivePartnerMinHcp = Math.max(info.partnerMinHcp, partnerAces * 4);
  const estCombined = ownHcp + distBonus + effectivePartnerMinHcp;

  if (totalAces >= 4 && estCombined >= 37) {
    const grand = makeStrainBid(7, trumpSuit);
    if (legalBids.includes(grand)) return grand;
  }
  if (totalAces >= 3) {
    const smallSlam = makeStrainBid(6, trumpSuit);
    if (legalBids.includes(smallSlam)) return smallSlam;
  }

  // Missing 2+ Aces: sign off at the 5-level in trumpSuit if legal, otherwise Pass (NEVER 5NT!)
  if (highest.level === 5 && highest.strain === trumpSuit) {
    return 'P';
  }
  const signOff = makeStrainBid(5, trumpSuit);
  if (legalBids.includes(signOff)) return signOff;
  return 'P';
}

function chooseLevel9PenaltyDouble(
  view: SanitizedGameView,
  hand: readonly Card[],
  ownCounts: Record<Suit, number>,
  ownHcp: number,
  info: Level9AuctionInfo,
  ourSideHasBid: boolean,
): BidCall | null {
  const highest = view.highestBid;
  const seat = view.currentTurn;
  const mySide = partnershipOf(seat);
  const oppSide = mySide === 'NS' ? 'EW' : 'NS';
  const oppVul = isSideVulnerable(view.vulnerability, oppSide);

  if (
    !highest ||
    partnershipOf(highest.seat) === mySide ||
    !highest.strain ||
    !view.legalBids.includes('X')
  ) {
    return null;
  }

  // On Turn 1 (neither we nor partner has acted), NEVER steal 1- or 2-level suit
  // bids from Takeout Double logic!
  if (!ourSideHasBid) {
    const oppContractBids = view.auction.filter(
      (e) => partnershipOf(e.seat) !== mySide && isContractBid(e.bid),
    );
    if (highest.strain === 'NT') {
      // Only double a direct 1NT opening with 16+ (never double 1X - 1NT when both opps bid!)
      if (highest.level === 1 && oppContractBids.length === 1 && ownHcp >= 16) {
        return 'X';
      }
      if (highest.level === 2 && ownHcp >= (oppContractBids.length === 1 ? 16 : 18)) {
        return 'X';
      }
      if (highest.level >= 3 && ownHcp >= 17) {
        return 'X';
      }
      return null;
    }
    if (highest.level >= 3) {
      if (
        ownCounts[highest.strain] >= 4 &&
        suitHcp(hand, highest.strain) >= 5 &&
        ownHcp >= 13
      ) {
        return 'X';
      }
      if (highest.level >= 4 && ownHcp >= 17) return 'X';
      if (
        highest.level === 3 &&
        ownHcp >= 18 &&
        ownCounts[highest.strain] >= 3
      ) {
        return 'X';
      }
    }
    return null;
  }

  // Our side has already opened or bid — doubles at 2+ level are Penalty Doubles
  const estOurHcp = ownHcp + info.partnerMinHcp;

  if (highest.strain === 'NT') {
    if (highest.level >= 3 && estOurHcp >= 23) return 'X';
    if (highest.level === 2 && estOurHcp >= 24) return 'X';
    if (highest.level === 1 && estOurHcp >= 26) return 'X';
    return null;
  }

  const oppSuit = highest.strain;
  const trumpLen = ownCounts[oppSuit];
  const trumpHcp = suitHcp(hand, oppSuit);

  // Strong trump stack penalty double at 2+ level
  if (highest.level >= 2 && trumpLen >= 4 && trumpHcp >= 5 && estOurHcp >= 21) {
    return 'X';
  }
  if (highest.level >= 3 && trumpLen >= 4 && trumpHcp >= 4 && estOurHcp >= 19) {
    return 'X';
  }

  // High-card superiority penalty double when opponents overbid at 3+ level
  if (highest.level >= 4 && estOurHcp >= 23) return 'X';
  if (highest.level === 3 && estOurHcp >= 27) return 'X';
  if (highest.level === 3 && estOurHcp >= 25 && (trumpLen >= 3 || oppVul)) {
    return 'X';
  }

  return null;
}

function chooseBidLevel9(view: SanitizedGameView): BidCall {
  const seat = view.currentTurn;
  const partner = partnerOf(seat);
  const mySide = partnershipOf(seat);
  const myVul = isSideVulnerable(view.vulnerability, mySide);
  const hand = view.yourHand;
  const ownCounts = countSuits(hand);
  const ownHcp = calculateHcp(hand);
  const bal = isBalanced(ownCounts);

  const myNonPassCalls = view.auction.filter(
    (e) => e.seat === seat && e.bid !== 'P',
  );
  const myContractBids = view.auction.filter(
    (e) => e.seat === seat && isContractBid(e.bid),
  );
  const partnerNonPassCalls = view.auction.filter(
    (e) => e.seat === partner && e.bid !== 'P',
  );
  const partnerContractBids = view.auction.filter(
    (e) => e.seat === partner && isContractBid(e.bid),
  );
  const highest = view.highestBid;
  const info = analyzeLevel9Auction(view, seat, partner, ownCounts);

  const oppActiveSuit: Suit | null =
    highest &&
    partnershipOf(highest.seat) !== mySide &&
    highest.strain &&
    highest.strain !== 'NT'
      ? highest.strain
      : null;
  const oppSuitsStopped =
    info.oppBidSuits.size === 0 ||
    Array.from(info.oppBidSuits).every((s) => hasStopper(hand, s));

  // -------------------------------------------------------------------------
  // 0. Blackwood 4NT Answer & Follow-Up (never capped — must never pass 4NT or 5C/5D/5H/5S!)
  // -------------------------------------------------------------------------
  if (
    info.sawBlackwood4NTByPartner &&
    highest &&
    highest.seat === partner &&
    highest.level === 4 &&
    highest.strain === 'NT'
  ) {
    return chooseBlackwoodAnswer(hand, view.legalBids);
  }

  if (
    info.sawBlackwood4NTByMe &&
    myContractBids.length >= 1 &&
    myContractBids[myContractBids.length - 1]!.bid === '4NT' &&
    highest &&
    highest.seat === partner &&
    highest.level === 5 &&
    highest.strain &&
    highest.strain !== 'NT'
  ) {
    const pLastBid = partnerContractBids[partnerContractBids.length - 1]!.bid;
    return chooseBlackwoodFollowUp(
      hand,
      ownCounts,
      ownHcp,
      info,
      pLastBid,
      highest,
      view.legalBids,
    );
  }

  // Cap non-Blackwood calls at 5 to guarantee crisp termination
  if (myNonPassCalls.length >= 5) {
    return 'P';
  }

  // -------------------------------------------------------------------------
  // 1. Responding to partner's active Takeout Double (Turn-1 X of 1- or 2-level suit,
  //    or opener's 1-level reopening X unless we hold a penalty trump stack)
  // -------------------------------------------------------------------------
  const isPartnerTurn1TakeoutX =
    partnerNonPassCalls.length === 1 &&
    partnerNonPassCalls[0]!.bid === 'X' &&
    highest !== null &&
    highest.level <= 2;
  const isPartnerReopening1LevelX =
    partnerContractBids.length === 1 &&
    partnerNonPassCalls.length === 2 &&
    partnerNonPassCalls[1]!.bid === 'X' &&
    highest !== null &&
    highest.level === 1 &&
    highest.strain !== undefined &&
    highest.strain !== 'NT' &&
    !(ownCounts[highest.strain] >= 4 && suitHcp(hand, highest.strain) >= 4);

  if (
    myNonPassCalls.length === 0 &&
    (isPartnerTurn1TakeoutX || isPartnerReopening1LevelX) &&
    highest &&
    highest.doubled === 'X' &&
    highest.doubledBy === partner &&
    partnershipOf(highest.seat) !== mySide &&
    highest.strain &&
    highest.strain !== 'NT'
  ) {
    const oppSuit = highest.strain;
    const oppBidSuits = new Set<Suit>();
    for (const entry of view.auction) {
      if (partnershipOf(entry.seat) !== mySide) {
        const parsed = parseContractBid(entry.bid);
        if (parsed?.strain && parsed.strain !== 'NT') {
          oppBidSuits.add(parsed.strain);
        }
      }
    }
    // Choose best unbid suit (preferring 4+ major)
    const unbidSuits = SUITS.filter((s) => !oppBidSuits.has(s));
    const suitPool =
      unbidSuits.length > 0 ? unbidSuits : SUITS.filter((s) => s !== oppSuit);
    let bestSuit = suitPool[0]!;
    for (const s of suitPool) {
      const isMajorS = s === 'S' || s === 'H';
      const isMajorBest = bestSuit === 'S' || bestSuit === 'H';
      if (
        ownCounts[s] > ownCounts[bestSuit] ||
        (ownCounts[s] === ownCounts[bestSuit] && isMajorS && !isMajorBest) ||
        (ownCounts[s] === ownCounts[bestSuit] &&
          isMajorS === isMajorBest &&
          SUIT_TIE_PRIORITY[s] > SUIT_TIE_PRIORITY[bestSuit])
      ) {
        bestSuit = s;
      }
    }

    if (
      ownHcp >= 12 &&
      (bestSuit === 'S' || bestSuit === 'H') &&
      ownCounts[bestSuit] >= 4
    ) {
      const game = makeStrainBid(4, bestSuit);
      if (view.legalBids.includes(game)) return game;
    }
    if (ownHcp >= 12 && hasStopper(hand, oppSuit) && ownCounts[bestSuit] < 4) {
      if (view.legalBids.includes('3NT')) return '3NT';
    }
    const cheapest = cheapestLegalStrainBid(view.legalBids, bestSuit, 3);
    if (ownHcp >= 9 && ownHcp <= 11 && cheapest) {
      const cheapestParsed = parseContractBid(cheapest);
      if (cheapestParsed && cheapestParsed.level < 3) {
        const jump = makeStrainBid(
          (cheapestParsed.level + 1) as BidLevel,
          bestSuit,
        );
        if (view.legalBids.includes(jump)) return jump;
      }
    }
    return cheapest ?? 'P';
  }

  // Sit for partner's Penalty Double (any X by partner that is NOT a Turn-1 Takeout Double)
  if (
    highest &&
    highest.doubled === 'X' &&
    highest.doubledBy === partner &&
    partnershipOf(highest.seat) !== mySide
  ) {
    return 'P';
  }

  // -------------------------------------------------------------------------
  // 1b. Doubler's rebid after partner responded to our Takeout Double
  // -------------------------------------------------------------------------
  if (
    myNonPassCalls.length === 1 &&
    myNonPassCalls[0]!.bid === 'X' &&
    myContractBids.length === 0 &&
    partnerContractBids.length >= 1
  ) {
    const pResp = parseContractBid(
      partnerContractBids[partnerContractBids.length - 1]!.bid,
    );
    if (
      pResp?.strain &&
      (pResp.strain === 'S' || pResp.strain === 'H') &&
      highest &&
      partnershipOf(highest.seat) === mySide &&
      ownCounts[pResp.strain] >= 4
    ) {
      if (pResp.level >= 4) return 'P';
      if (pResp.level === 3 && ownHcp >= 15) {
        const game = makeStrainBid(4, pResp.strain);
        if (view.legalBids.includes(game)) return game;
      }
      if (pResp.level === 2 && ownHcp >= 16) {
        const target: BidLevel = ownHcp >= 18 ? 4 : 3;
        const call = makeStrainBid(target, pResp.strain);
        if (view.legalBids.includes(call)) return call;
      }
      if (pResp.level === 1 && ownHcp >= 16) {
        const target: BidLevel = ownHcp >= 19 ? 4 : 2;
        const call = makeStrainBid(target, pResp.strain);
        if (view.legalBids.includes(call)) return call;
      }
    }
    return 'P';
  }

  // -------------------------------------------------------------------------
  // 2. First action when partner hasn't acted: Open (Natural / Preempt), Takeout X, Penalty X, or Overcall
  // -------------------------------------------------------------------------
  if (myNonPassCalls.length === 0 && partnerNonPassCalls.length === 0) {
    if (!highest) {
      const natural = chooseNaturalOpening(ownCounts, ownHcp, view.legalBids);
      if (natural !== 'P') return natural;
      return choosePreemptOpening(hand, ownCounts, ownHcp, view.legalBids);
    }

    // Check Takeout Double of an opponent's 1- or 2-level suit opening (Manual p. 14)
    if (
      partnershipOf(highest.seat) !== mySide &&
      highest.strain &&
      highest.strain !== 'NT' &&
      highest.level <= 2 &&
      view.legalBids.includes('X') &&
      ownHcp >= 12
    ) {
      const oppSuit = highest.strain;
      const unbidSuits = SUITS.filter((s) => s !== oppSuit);
      const shortInOpp = ownCounts[oppSuit] <= 2;
      const supportAllUnbid = unbidSuits.every((s) => ownCounts[s] >= 3);
      if (shortInOpp && supportAllUnbid) {
        return 'X';
      }
    }

    // Turn-1 Penalty Double against opponent's 3+ level bid or NT opening
    const turn1Penalty = chooseLevel9PenaltyDouble(
      view,
      hand,
      ownCounts,
      ownHcp,
      info,
      false,
    );
    if (turn1Penalty) return turn1Penalty;

    return chooseOvercall(hand, ownCounts, ownHcp, highest.strain, view.legalBids);
  }

  // Helper: check if we should initiate 4NT Blackwood for an agreed 8+ trump fit (33+ combined)
  const shouldAskBlackwood = (
    suit: Suit,
    fitLen: number,
    partnerPts: number,
  ): boolean => {
    if (fitLen < 8) return false;
    if (info.sawBlackwood4NTByMe || info.sawBlackwood4NTByPartner) return false;
    if (!view.legalBids.includes('4NT')) return false;
    // Avoid launching 4NT Blackwood in a minor fit if a low Ace reply could trap us
    // past 5m while missing 2 cashing Aces (Clubs needs >= 2 own Aces; Diamonds >= 1).
    const ownAces = countAces(hand);
    if (suit === 'C' && ownAces < 2) return false;
    if (suit === 'D' && ownAces < 1) return false;
    const shortPts = Math.min(3, shortnessPointsForTrump(ownCounts, suit));
    const extraTrumps = Math.max(0, fitLen - 8);
    const distBonus = Math.min(4, shortPts + extraTrumps);
    const minRawHcp = fitLen >= 9 ? 30 : 31;
    return ownHcp + partnerPts >= minRawHcp && ownHcp + distBonus + partnerPts >= 33;
  };

  // -------------------------------------------------------------------------
  // 3. Responding to Partner's Opening OR Partner's Overcall (first call by us)
  // -------------------------------------------------------------------------
  if (myNonPassCalls.length === 0 && partnerContractBids.length >= 1) {
    const pFirst = parseContractBid(partnerContractBids[0]!.bid);
    if (!pFirst?.strain) return 'P';

    const partnerOvercalled =
      info.firstContractEntry !== null &&
      partnershipOf(info.firstContractEntry.seat) !== mySide;

    // 3a. Responding to Partner's Suit Overcall (Law of Total Tricks + Raises!)
    if (partnerOvercalled && pFirst.strain !== 'NT') {
      const pSuit = pFirst.strain;
      const support = ownCounts[pSuit];

      // Penalty double if opponents overbid into our trump stack / superiority
      // (unless we have a making major game with partner's overcall at 2-level)
      const hasMajorGameWithOvercall =
        (pSuit === 'S' || pSuit === 'H') &&
        support >= 3 &&
        ownHcp + Math.min(3, shortnessPointsForTrump(ownCounts, pSuit)) >=
          (pFirst.level >= 2 ? 12 : 14);
      if (!hasMajorGameWithOvercall) {
        const penX = chooseLevel9PenaltyDouble(
          view,
          hand,
          ownCounts,
          ownHcp,
          info,
          true,
        );
        if (penX) return penX;
      }

      if (support >= 3) {
        const shortPts = shortnessPointsForTrump(ownCounts, pSuit);
        const dummyPts = ownHcp + Math.min(3, shortPts);
        if (pSuit === 'S' || pSuit === 'H') {
          const gameThreshold = pFirst.level >= 2 ? 12 : 14;
          if (
            dummyPts >= gameThreshold ||
            (support >= 4 && dummyPts >= gameThreshold - 1)
          ) {
            const game = makeStrainBid(4, pSuit);
            if (view.legalBids.includes(game)) return game;
          }
          // Law of Total Tricks: 9+ fit (support >= 4) competes to 3-level; or 10+ invitational
          if (dummyPts >= 10 || (support >= 4 && ownHcp >= 5)) {
            const raise3 = makeStrainBid(3, pSuit);
            if (view.legalBids.includes(raise3)) return raise3;
          }
          if (dummyPts >= 6 || (support >= 3 && ownHcp >= 5)) {
            const raise2 = makeStrainBid(2, pSuit);
            if (view.legalBids.includes(raise2)) return raise2;
          }
        } else {
          // Minor overcall raise
          if (ownHcp >= 13 && oppSuitsStopped && view.legalBids.includes('3NT')) {
            return '3NT';
          }
          if (ownHcp >= 11 && oppSuitsStopped && view.legalBids.includes('2NT')) {
            return '2NT';
          }
          if (dummyPts >= 11 || (support >= 4 && ownHcp >= 6)) {
            const raise3 = makeStrainBid(3, pSuit);
            if (view.legalBids.includes(raise3)) return raise3;
          }
          if (ownHcp >= 6) {
            const raise2 = makeStrainBid(2, pSuit);
            if (view.legalBids.includes(raise2)) return raise2;
          }
        }
      }

      // No 3+ support for partner's overcall: bid NT with stoppers or a good unbid major
      if (oppSuitsStopped) {
        if (ownHcp >= 14 && view.legalBids.includes('3NT')) return '3NT';
        if (ownHcp >= 11 && view.legalBids.includes('2NT')) return '2NT';
        if (ownHcp >= 8 && view.legalBids.includes('1NT')) return '1NT';
      }
      if (ownHcp >= 10) {
        for (const major of ['S', 'H'] as const) {
          if (
            major !== pSuit &&
            !info.oppBidSuits.has(major) &&
            ownCounts[major] >= 5 &&
            suitHcp(hand, major) >= 3
          ) {
            const call = cheapestLegalStrainBid(view.legalBids, major, 2);
            if (call) return call;
          }
        }
      }
      return 'P';
    }

    // 3b. Partner opened 1NT (15–17) or overcalled 1NT (15–18)
    if (pFirst.strain === 'NT' && pFirst.level === 1) {
      // Penalty double if opponents intervened at 2+ level into our trump stack
      const penX = chooseLevel9PenaltyDouble(
        view,
        hand,
        ownCounts,
        ownHcp,
        info,
        true,
      );
      if (penX) return penX;

      const has4H = ownCounts.H === 4;
      const has4S = ownCounts.S === 4;
      const preferredFiveMajor: Suit | null =
        ownCounts.S >= 5 || ownCounts.H >= 5
          ? ownCounts.S >= ownCounts.H
            ? 'S'
            : 'H'
          : null;
      const has5M = preferredFiveMajor !== null;

      // Stayman 2C with 8+ HCP and a 4-card major
      if (
        ownHcp >= 8 &&
        (has4H || has4S) &&
        !has5M &&
        view.legalBids.includes('2C')
      ) {
        return '2C';
      }
      const ownAces = countAces(hand);
      // Direct 6NT requires 18+ HCP (guaranteed >= 33 HCP and >= 3 Aces opposite 15–17)
      // or 17 HCP with at least 2 Aces; otherwise invite quantitatively with 4NT.
      if (
        (ownHcp >= 18 || (ownHcp >= 17 && ownAces >= 2)) &&
        view.legalBids.includes('6NT')
      ) {
        return '6NT';
      }
      if (
        !has5M &&
        (ownHcp === 17 || (ownHcp === 16 && ownAces >= 2)) &&
        view.legalBids.includes('4NT')
      ) {
        return '4NT';
      }
      if (ownHcp >= 10) {
        if (preferredFiveMajor) {
          const game = makeStrainBid(4, preferredFiveMajor);
          if (view.legalBids.includes(game)) return game;
        }
        if (
          (!oppActiveSuit || hasStopper(hand, oppActiveSuit)) &&
          view.legalBids.includes('3NT')
        ) {
          return '3NT';
        }
      } else if (ownHcp >= 8) {
        // 8–9 HCP with 5+ card major: natural invitational 3H/3S
        if (preferredFiveMajor) {
          const invite = makeStrainBid(3, preferredFiveMajor);
          if (view.legalBids.includes(invite)) return invite;
        }
        if (
          (!oppActiveSuit || hasStopper(hand, oppActiveSuit)) &&
          view.legalBids.includes('2NT')
        ) {
          return '2NT';
        }
      } else if (preferredFiveMajor) {
        // 0–7 HCP with 5+ card major: natural weak sign-off 2H/2S
        const signOff = makeStrainBid(2, preferredFiveMajor);
        if (view.legalBids.includes(signOff)) return signOff;
      }
      return 'P';
    }

    // 3c. Partner opened 2NT (20–21)
    if (pFirst.strain === 'NT' && pFirst.level === 2) {
      const penX = chooseLevel9PenaltyDouble(
        view,
        hand,
        ownCounts,
        ownHcp,
        info,
        true,
      );
      if (penX) return penX;

      if (ownHcp >= 13 && view.legalBids.includes('6NT')) return '6NT';
      if (ownHcp >= 5) {
        if (ownCounts.S >= 5 && view.legalBids.includes('4S')) return '4S';
        if (ownCounts.H >= 5 && view.legalBids.includes('4H')) return '4H';
        if (view.legalBids.includes('3NT')) return '3NT';
      }
      return 'P';
    }

    // 3d. Partner opened 2C (strong 22+)
    if (pFirst.level === 2 && pFirst.strain === 'C') {
      if (partnerContractBids.length >= 2) {
        const pLast = parseContractBid(
          partnerContractBids[partnerContractBids.length - 1]!.bid,
        );
        if (pLast?.strain && highest && highest.seat === partner) {
          if (pLast.strain === 'NT' && pLast.level === 2 && ownHcp >= 3) {
            if (ownCounts.S >= 5 && view.legalBids.includes('4S')) return '4S';
            if (ownCounts.H >= 5 && view.legalBids.includes('4H')) return '4H';
            if (view.legalBids.includes('3NT')) return '3NT';
          }
          if (
            (pLast.strain === 'S' || pLast.strain === 'H') &&
            pLast.level <= 3 &&
            ownCounts[pLast.strain] >= 3 &&
            ownHcp >= 3
          ) {
            const game = makeStrainBid(4, pLast.strain);
            if (view.legalBids.includes(game)) return game;
          }
          if (
            (pLast.strain === 'C' || pLast.strain === 'D') &&
            pLast.level === 3 &&
            ownHcp >= 4 &&
            oppSuitsStopped &&
            view.legalBids.includes('3NT')
          ) {
            return '3NT';
          }
        }
        return 'P';
      }
      if (ownHcp >= 8) {
        if (ownCounts.S >= 5 && view.legalBids.includes('2S')) return '2S';
        if (ownCounts.H >= 5 && view.legalBids.includes('2H')) return '2H';
        if (view.legalBids.includes('2NT')) return '2NT';
      }
      if (view.legalBids.includes('2D')) return '2D';
      return 'P';
    }

    // 3e. Partner opened a Weak Two (2D / 2H / 2S: 6–10 HCP, 6 cards)
    if (
      pFirst.level === 2 &&
      (pFirst.strain === 'D' || pFirst.strain === 'H' || pFirst.strain === 'S')
    ) {
      const pSuit = pFirst.strain;
      const support = ownCounts[pSuit];

      const penX = chooseLevel9PenaltyDouble(
        view,
        hand,
        ownCounts,
        ownHcp,
        info,
        true,
      );
      if (penX) return penX;

      if (pSuit === 'H' || pSuit === 'S') {
        // Bid game with strong hand + fit, or preemptive raise to 3M with 3+ support
        if (
          (support >= 3 && ownHcp >= 14) ||
          (support >= 4 && ownHcp >= 12) ||
          (support >= 2 && ownHcp >= 16)
        ) {
          if (shouldAskBlackwood(pSuit, support + 6, 6)) {
            return '4NT';
          }
          const game = makeStrainBid(4, pSuit);
          if (view.legalBids.includes(game)) return game;
        }
        if (support >= 3 && ownHcp >= 5) {
          const raise3 = makeStrainBid(3, pSuit);
          if (view.legalBids.includes(raise3)) return raise3;
        }
        if (support <= 1 && ownHcp >= 17 && bal && oppSuitsStopped) {
          if (view.legalBids.includes('3NT')) return '3NT';
        }
        return 'P';
      }

      // Partner opened Weak 2D
      if (
        ownHcp >= 16 &&
        hasStopper(hand, 'S') &&
        hasStopper(hand, 'H') &&
        hasStopper(hand, 'C') &&
        view.legalBids.includes('3NT')
      ) {
        return '3NT';
      }
      if (support >= 3 && ownHcp >= 19 && view.legalBids.includes('5D')) {
        return '5D';
      }
      if (support >= 3 && ownHcp >= 5 && view.legalBids.includes('3D')) {
        return '3D';
      }
      return 'P';
    }

    // 3f. Partner opened a 3-level Preempt (3C / 3D / 3H / 3S: 6–10 HCP, 7+ cards)
    if (pFirst.level === 3 && pFirst.strain !== 'NT') {
      const pSuit = pFirst.strain;
      const support = ownCounts[pSuit];

      const penX = chooseLevel9PenaltyDouble(
        view,
        hand,
        ownCounts,
        ownHcp,
        info,
        true,
      );
      if (penX) return penX;

      if (pSuit === 'H' || pSuit === 'S') {
        if (
          (support >= 2 && ownHcp >= 14) ||
          (support >= 3 && ownHcp >= 11) ||
          (support >= 4 && ownHcp >= 8) ||
          ownHcp >= 16
        ) {
          if (shouldAskBlackwood(pSuit, support + 7, 6)) {
            return '4NT';
          }
          const game = makeStrainBid(4, pSuit);
          if (view.legalBids.includes(game)) return game;
        }
        return 'P';
      }

      // 3C / 3D preempt
      if (
        ownHcp >= 16 &&
        hasStopper(hand, 'S') &&
        hasStopper(hand, 'H') &&
        oppSuitsStopped &&
        view.legalBids.includes('3NT')
      ) {
        return '3NT';
      }
      if (support >= 3 && ownHcp >= 18) {
        const game = makeStrainBid(5, pSuit);
        if (view.legalBids.includes(game)) return game;
      }
      return 'P';
    }

    // 3g. Partner opened 1H / 1S (5+ major, 12–21)
    if (pFirst.level === 1 && (pFirst.strain === 'S' || pFirst.strain === 'H')) {
      const pSuit = pFirst.strain;
      const support = ownCounts[pSuit];
      const shortPts = shortnessPointsForTrump(ownCounts, pSuit);
      const dummyPts = ownHcp + Math.min(3, shortPts);

      // Penalty double of opponent's intervention when we don't have a major game fit
      if (!(support >= 3 && dummyPts >= 13)) {
        const penX = chooseLevel9PenaltyDouble(
          view,
          hand,
          ownCounts,
          ownHcp,
          info,
          true,
        );
        if (penX) return penX;
      }

      if (support >= 3) {
        // Slam try via 4NT Blackwood when 33+ combined with guaranteed 8+ fit
        if (shouldAskBlackwood(pSuit, support + 5, 12)) {
          return '4NT';
        }
        if (dummyPts >= 13) {
          const game = makeStrainBid(4, pSuit);
          if (view.legalBids.includes(game)) return game;
        }
        if (dummyPts >= 10) {
          const invite = makeStrainBid(3, pSuit);
          if (view.legalBids.includes(invite)) return invite;
        }
        if (dummyPts >= 6) {
          const raise = makeStrainBid(2, pSuit);
          if (view.legalBids.includes(raise)) return raise;
          // Law of Total Tricks: if opponents intervened at 2-level so 2M isn't legal,
          // compete to 3M with 4+ support (9+ fit) and 6+ HCP!
          if (support >= 4 && ownHcp >= 6) {
            const comp3 = makeStrainBid(3, pSuit);
            if (view.legalBids.includes(comp3)) return comp3;
          }
        }
      }

      // Show 4+ Spades over 1H BEFORE 2-level new suits or NT so we never bypass a Spade fit!
      if (
        ownHcp >= 6 &&
        pSuit === 'H' &&
        ownCounts.S >= 4 &&
        view.legalBids.includes('1S')
      ) {
        return '1S';
      }

      // 2-level new-suit responses (10+ HCP, 5+ lower suit: 1S-2H/2D/2C, 1H-2D/2C)
      if (ownHcp >= 10) {
        const lowerSuits: Suit[] =
          pSuit === 'S' ? ['H', 'D', 'C'] : ['D', 'C'];
        let bestNewSuit: Suit | null = null;
        let bestNewLen = 4;
        for (const s of lowerSuits) {
          if (ownCounts[s] >= 5 && ownCounts[s] > bestNewLen) {
            bestNewLen = ownCounts[s];
            bestNewSuit = s;
          }
        }
        if (bestNewSuit !== null) {
          const call = makeStrainBid(2, bestNewSuit);
          if (view.legalBids.includes(call)) return call;
        }
      }

      if (!oppActiveSuit || hasStopper(hand, oppActiveSuit)) {
        if (ownHcp >= 13 && view.legalBids.includes('3NT')) return '3NT';
        if (ownHcp >= 11 && view.legalBids.includes('2NT')) return '2NT';
        if (ownHcp >= 6 && view.legalBids.includes('1NT')) return '1NT';
      }
      return 'P';
    }

    // 3h. Partner opened 1C / 1D (12–21)
    if (pFirst.level === 1 && (pFirst.strain === 'C' || pFirst.strain === 'D')) {
      const pMinor = pFirst.strain;
      const penX = chooseLevel9PenaltyDouble(
        view,
        hand,
        ownCounts,
        ownHcp,
        info,
        true,
      );
      if (penX) return penX;

      if (ownHcp < 6) return 'P';

      // 1-level major responses first (4+ cards; up the line 1H with 4-4 majors!)
      if (
        ownCounts.H >= 4 &&
        ownCounts.H >= ownCounts.S &&
        view.legalBids.includes('1H')
      ) {
        return '1H';
      }
      if (ownCounts.S >= 4 && view.legalBids.includes('1S')) {
        return '1S';
      }
      if (ownCounts.H >= 4 && view.legalBids.includes('1H')) {
        return '1H';
      }

      // 1D response over 1C (4+ Diamonds, no 4-card major, and not strictly longer 5+ Clubs)
      if (
        pMinor === 'C' &&
        ownCounts.D >= 4 &&
        !(ownCounts.C >= 5 && ownCounts.C > ownCounts.D) &&
        view.legalBids.includes('1D')
      ) {
        return '1D';
      }

      // 2C response over 1D (10+ HCP, 5+ Clubs, no 4-card major)
      if (
        pMinor === 'D' &&
        ownHcp >= 10 &&
        ownCounts.C >= 5 &&
        view.legalBids.includes('2C')
      ) {
        return '2C';
      }

      // Minor raises over 1C (5+ Clubs, or 4+ unbalanced) / 1D (4+ Diamonds) with no 4-card major
      const minSupport = pMinor === 'D' ? 4 : bal ? 5 : 4;
      if (ownCounts[pMinor] >= minSupport) {
        // Balanced 13+ with only 4-card minor support prefers 3NT (9 tricks vs 11 tricks)
        if (!(bal && ownHcp >= 13 && ownCounts[pMinor] <= 4)) {
          if (ownHcp >= 10) {
            const invRaise = makeStrainBid(3, pMinor);
            if (view.legalBids.includes(invRaise)) return invRaise;
          }
          if (ownHcp >= 6) {
            const simpleRaise = makeStrainBid(2, pMinor);
            if (view.legalBids.includes(simpleRaise)) return simpleRaise;
          }
        }
      }

      if (!oppActiveSuit || hasStopper(hand, oppActiveSuit)) {
        if (ownHcp >= 13 && view.legalBids.includes('3NT')) return '3NT';
        if (ownHcp >= 11 && view.legalBids.includes('2NT')) return '2NT';
        if (view.legalBids.includes('1NT')) return '1NT';
      }
      return 'P';
    }

    return 'P';
  }

  // -------------------------------------------------------------------------
  // 4. Opener Rebids, Stayman Answers/Follow-Ups, Responder Continuations,
  //    Blackwood Slam Tries, Competitive Raises & Penalty Doubles
  // -------------------------------------------------------------------------
  if (myContractBids.length >= 1 && partnerContractBids.length >= 1) {
    const myFirstIdx = view.auction.findIndex(
      (e) => e.seat === seat && isContractBid(e.bid),
    );
    const pFirstIdx = view.auction.findIndex(
      (e) => e.seat === partner && isContractBid(e.bid),
    );
    const iActedFirstForSide =
      myFirstIdx !== -1 && (pFirstIdx === -1 || myFirstIdx < pFirstIdx);
    const iOpened = info.firstContractEntry?.seat === seat;
    const iOvercalled = iActedFirstForSide && !iOpened;
    const partnerOpened = info.firstContractEntry?.seat === partner;

    const myFirst = parseContractBid(myContractBids[0]!.bid);
    const pFirst = parseContractBid(partnerContractBids[0]!.bid);
    const pLast = parseContractBid(
      partnerContractBids[partnerContractBids.length - 1]!.bid,
    );
    if (!myFirst?.strain || !pFirst?.strain || !pLast?.strain) return 'P';

    // 4a. Opponents currently hold the highest bid: Penalty Double or Law-of-Total-Tricks Competition
    if (highest && partnershipOf(highest.seat) !== mySide) {
      const penX = chooseLevel9PenaltyDouble(
        view,
        hand,
        ownCounts,
        ownHcp,
        info,
        true,
      );
      if (penX) return penX;

      // Compete to 3-level with a known 9+ trump fit (Law of Total Tricks)
      if (info.agreedSuit !== null && info.knownFitLength >= 9) {
        const minCompHcp = iActedFirstForSide ? 10 : myVul ? 7 : 6;
        if (highest.level <= 3 && ownHcp >= minCompHcp) {
          const comp3 = makeStrainBid(3, info.agreedSuit);
          if (view.legalBids.includes(comp3)) return comp3;
        }
        if (
          info.knownFitLength >= 10 &&
          (info.agreedSuit === 'S' || info.agreedSuit === 'H') &&
          highest.level <= 3 &&
          ownHcp >= (myVul ? 10 : 8)
        ) {
          const comp4 = makeStrainBid(4, info.agreedSuit);
          if (view.legalBids.includes(comp4)) return comp4;
        }
      }
    }

    // 4b. Weak Two / Preempt opener has already described their hand — pass unless Blackwood (handled in #0)
    if (
      iOpened &&
      ((myFirst.level === 2 && myFirst.strain !== 'C' && myFirst.strain !== 'NT') ||
        myFirst.level === 3)
    ) {
      return 'P';
    }

    // 4b-2. Partner's Quantitative 4NT invitation (when 4NT is NOT Blackwood)
    if (
      !info.sawBlackwood4NTByPartner &&
      highest &&
      highest.seat === partner &&
      highest.level === 4 &&
      highest.strain === 'NT'
    ) {
      const myLast = parseContractBid(
        myContractBids[myContractBids.length - 1]!.bid,
      );
      const ownAces = countAces(hand);
      let acceptQuant = false;
      if (iActedFirstForSide && myFirst.level === 1 && myFirst.strain === 'NT') {
        // 1NT opener/overcaller (15–17): accept with 17, or 16 with 2+ Aces
        acceptQuant = ownHcp >= 17 || (ownHcp === 16 && ownAces >= 2);
      } else if (iOpened && myFirst.level === 2 && myFirst.strain === 'NT') {
        // 2NT opener (20–21): accept with 21
        acceptQuant = ownHcp >= 21;
      } else if (myLast?.strain === 'NT') {
        if (!iActedFirstForSide && myLast.level === 1) {
          // Responder's 1NT (6–10): accept with 9+
          acceptQuant = ownHcp >= 9;
        } else if (iOpened && myLast.level === 1) {
          // Opener's 1NT rebid (12–14): accept with 14
          acceptQuant = ownHcp >= 14;
        } else if (iOpened && myLast.level === 2) {
          // Opener's 2NT rebid (18–19): accept with 19
          acceptQuant = ownHcp >= 19;
        } else if (!iActedFirstForSide && myLast.level === 2) {
          // Responder's 2NT (11–12): accept with 12
          acceptQuant = ownHcp >= 12;
        }
      }
      if (acceptQuant && view.legalBids.includes('6NT')) return '6NT';
      return 'P';
    }

    // 4b-3. Opener's rebid after partner answered our 1-level reopening Takeout Double
    if (
      iOpened &&
      myContractBids.length === 1 &&
      myNonPassCalls.length === 2 &&
      myNonPassCalls[1]!.bid === 'X' &&
      partnerContractBids.length === 1
    ) {
      if (
        highest &&
        highest.seat === partner &&
        (pLast.strain === 'S' || pLast.strain === 'H') &&
        ownCounts[pLast.strain] >= 4 &&
        pLast.level <= 2 &&
        ownHcp >= 20
      ) {
        const inv = makeStrainBid(3, pLast.strain);
        if (view.legalBids.includes(inv)) return inv;
      }
      return 'P';
    }

    // 4c. Slam Blackwood initiation when a fit is agreed and combined strength >= 33
    if (
      highest &&
      partnershipOf(highest.seat) === mySide &&
      info.agreedSuit !== null &&
      info.knownFitLength >= 8 &&
      shouldAskBlackwood(info.agreedSuit, info.knownFitLength, info.partnerMinHcp)
    ) {
      // Only ask when the auction has already established the fit (or after Stayman/2C)
      const isNaturalAgreedFit =
        info.myNaturalSuits.some((m) => m.suit === info.agreedSuit) ||
        (iOpened && myFirst.level === 2 && myFirst.strain === 'C') ||
        (!iActedFirstForSide &&
          pFirst.level === 1 &&
          pFirst.strain === 'NT' &&
          myFirst.level === 2 &&
          myFirst.strain === 'C');
      if (isNaturalAgreedFit) {
        return '4NT';
      }
    }

    if (myContractBids.length === 1) {
      // Answer partner's Stayman 2C over our 1NT opening/overcall
      if (
        iActedFirstForSide &&
        myFirst.strain === 'NT' &&
        myFirst.level === 1 &&
        pLast.level === 2 &&
        pLast.strain === 'C'
      ) {
        if (ownCounts.H >= 4 && view.legalBids.includes('2H')) return '2H';
        if (ownCounts.S >= 4 && view.legalBids.includes('2S')) return '2S';
        if (view.legalBids.includes('2D')) return '2D';
      }

      // Follow up our own Stayman 2C after opener's 2D / 2H / 2S reply
      if (
        !iActedFirstForSide &&
        myFirst.level === 2 &&
        myFirst.strain === 'C' &&
        pFirst.level === 1 &&
        pFirst.strain === 'NT'
      ) {
        if (
          (pLast.strain === 'H' || pLast.strain === 'S') &&
          ownCounts[pLast.strain] >= 4
        ) {
          if (shouldAskBlackwood(pLast.strain, ownCounts[pLast.strain] + 4, 15)) {
            return '4NT';
          }
          const target: BidLevel = ownHcp >= 10 ? 4 : 3;
          const call = makeStrainBid(target, pLast.strain);
          if (view.legalBids.includes(call)) return call;
        } else {
          const ownAces = countAces(hand);
          let ntCall: BidCall;
          if (ownHcp >= 18 || (ownHcp >= 17 && ownAces >= 2)) {
            ntCall = '6NT';
          } else if (
            pLast.strain === 'D' &&
            (ownHcp === 17 || (ownHcp === 16 && ownAces >= 2))
          ) {
            ntCall = '4NT';
          } else if (ownHcp >= 10) {
            ntCall = '3NT';
          } else {
            ntCall = '2NT';
          }
          if (view.legalBids.includes(ntCall)) return ntCall;
        }
      }

      // Opener rebid after our strong 2C opening (22+ HCP) — never pass artificial 2D!
      if (iOpened && myFirst.level === 2 && myFirst.strain === 'C') {
        if (
          (pLast.strain === 'S' || pLast.strain === 'H') &&
          ownCounts[pLast.strain] >= 3
        ) {
          if (shouldAskBlackwood(pLast.strain, ownCounts[pLast.strain] + 5, 8)) {
            return '4NT';
          }
          const call = makeStrainBid(4, pLast.strain);
          if (view.legalBids.includes(call)) return call;
        }
        if (bal && ownCounts.S < 5 && ownCounts.H < 5) {
          if (
            pLast.strain === 'NT' &&
            ownHcp >= 25 &&
            view.legalBids.includes('6NT')
          ) {
            return '6NT';
          }
          if (pLast.strain === 'NT' && view.legalBids.includes('3NT')) {
            return '3NT';
          }
          if (ownHcp >= 25 && view.legalBids.includes('3NT')) return '3NT';
          if (view.legalBids.includes('2NT')) return '2NT';
        }
        // Bid longest 5+ suit (or game in major if partner showed 8+ HCP)
        const bestSuit = (['S', 'H', 'D', 'C'] as const).reduce((best, s) =>
          ownCounts[s] > ownCounts[best] ? s : best,
        );
        if (
          (bestSuit === 'S' || bestSuit === 'H') &&
          ownCounts[bestSuit] >= 5 &&
          pLast.strain !== 'D'
        ) {
          const game = makeStrainBid(4, bestSuit);
          if (view.legalBids.includes(game)) return game;
        }
        const naturalRebid = cheapestLegalStrainBid(view.legalBids, bestSuit, 3);
        if (naturalRebid) return naturalRebid;
        if (view.legalBids.includes('3NT')) return '3NT';
      }

      // Responder continuation after 2C - 2D waiting - opener's rebid
      if (
        partnerOpened &&
        pFirst.level === 2 &&
        pFirst.strain === 'C' &&
        myFirst.level === 2 &&
        myFirst.strain === 'D' &&
        highest &&
        highest.seat === partner &&
        highest.strain
      ) {
        if (highest.strain === 'NT' && highest.level === 2) {
          if (ownHcp >= 3) {
            if (ownCounts.S >= 5 && view.legalBids.includes('4S')) return '4S';
            if (ownCounts.H >= 5 && view.legalBids.includes('4H')) return '4H';
            if (view.legalBids.includes('3NT')) return '3NT';
          }
          return 'P';
        }
        if (
          (highest.strain === 'S' || highest.strain === 'H') &&
          highest.level <= 3
        ) {
          if (ownCounts[highest.strain] >= 3 && ownHcp >= 3) {
            const game = makeStrainBid(4, highest.strain);
            if (view.legalBids.includes(game)) return game;
          }
          if (ownHcp >= 4 && view.legalBids.includes('3NT')) return '3NT';
          return 'P';
        }
        if (
          (highest.strain === 'C' || highest.strain === 'D') &&
          highest.level === 3 &&
          ownHcp >= 3 &&
          view.legalBids.includes('3NT')
        ) {
          return '3NT';
        }
        return 'P';
      }

      // Opener rebid after 1M -> 1NT response!
      if (
        iOpened &&
        myFirst.level === 1 &&
        (myFirst.strain === 'H' || myFirst.strain === 'S') &&
        pLast.level === 1 &&
        pLast.strain === 'NT'
      ) {
        const myMajor = myFirst.strain;
        // 1. 6+ card major: 2M (12–15), 3M (16–18), 4M (19+)
        if (ownCounts[myMajor] >= 6) {
          const lvl: BidLevel = ownHcp >= 19 ? 4 : ownHcp >= 16 ? 3 : 2;
          const call = makeStrainBid(lvl, myMajor);
          if (view.legalBids.includes(call)) return call;
        }
        // 2. Balanced (5-3-3-2): 3NT (20+), 2NT (18–19), else pass 1NT
        if (bal) {
          if (ownHcp >= 20 && view.legalBids.includes('3NT')) return '3NT';
          if (ownHcp >= 18 && view.legalBids.includes('2NT')) return '2NT';
          return 'P';
        }
        // 3. Unbalanced with a 2nd 4+ lower suit (2C / 2D / 2H; jump to 3-level with 19+)
        const secondSuitCandidates: Suit[] =
          myMajor === 'S' ? ['H', 'D', 'C'] : ['D', 'C'];
        let bestSecond: Suit | null = null;
        let bestSecondLen = 3;
        for (const s of secondSuitCandidates) {
          if (ownCounts[s] >= 4 && ownCounts[s] > bestSecondLen) {
            bestSecondLen = ownCounts[s];
            bestSecond = s;
          }
        }
        if (bestSecond !== null) {
          const lvl: BidLevel = ownHcp >= 19 ? 3 : 2;
          const call = makeStrainBid(lvl, bestSecond);
          if (view.legalBids.includes(call)) return call;
        }
        // 4. Strong unbalanced without a lower 4-card suit (e.g. 5H-4S-2D-2C with 18+)
        if (ownHcp >= 20 && view.legalBids.includes('3NT')) return '3NT';
        if (ownHcp >= 18 && view.legalBids.includes('2NT')) return '2NT';
        return 'P';
      }

      // Responder follow-up after 1M -> 1NT -> opener's rebid!
      if (
        !iActedFirstForSide &&
        myFirst.level === 1 &&
        myFirst.strain === 'NT' &&
        pFirst.level === 1 &&
        (pFirst.strain === 'H' || pFirst.strain === 'S') &&
        highest &&
        highest.seat === partner &&
        highest.strain
      ) {
        const openerMajor = pFirst.strain;
        // Opener raised NT: 2NT (18–19 bal) -> 3NT with 7+; 3NT -> pass
        if (highest.strain === 'NT') {
          if (highest.level === 2 && ownHcp >= 7 && view.legalBids.includes('3NT')) {
            return '3NT';
          }
          return 'P';
        }
        // Opener rebid their 6+ major: 2M (12–15), 3M (16–18), 4M (19+)
        if (highest.strain === openerMajor) {
          if (highest.level === 3) {
            if (ownHcp >= 8 || (ownHcp >= 7 && ownCounts[openerMajor] >= 2)) {
              const game = makeStrainBid(4, openerMajor);
              if (view.legalBids.includes(game)) return game;
            }
          } else if (
            highest.level === 2 &&
            ownHcp >= 10 &&
            ownCounts[openerMajor] >= 2
          ) {
            const inv = makeStrainBid(3, openerMajor);
            if (view.legalBids.includes(inv)) return inv;
          }
          return 'P';
        }
        // Opener jump-shifted to a 2nd suit at 3-level (19+, game forcing!)
        if (highest.level === 3) {
          if (ownCounts[openerMajor] >= 2) {
            const gameM = makeStrainBid(4, openerMajor);
            if (view.legalBids.includes(gameM)) return gameM;
          }
          if (highest.strain === 'H' && ownCounts.H >= 4 && view.legalBids.includes('4H')) {
            return '4H';
          }
          if (view.legalBids.includes('3NT')) return '3NT';
          return 'P';
        }
        // Opener bid a 2nd suit at 2-level (2C / 2D / 2H, 12–18)
        if (highest.level === 2) {
          const secondSuit = highest.strain;
          if (secondSuit === 'H' && ownCounts.H >= 4) {
            if (ownHcp >= 9 && view.legalBids.includes('3H')) return '3H';
            return 'P';
          }
          // Prefer opener's 5-card major (5-2 fit) over a 4-3 or worse 2nd suit
          if (ownCounts[openerMajor] >= 2 && ownCounts[secondSuit] <= 3) {
            const pref = makeStrainBid(2, openerMajor);
            if (view.legalBids.includes(pref)) return pref;
          }
          if (ownHcp >= 9 && view.legalBids.includes('2NT')) {
            return '2NT';
          }
          return 'P';
        }
      }

      // Opener rebid after 1M -> 2-level new suit response (10+ HCP, 5+ suit, forcing 1 round!)
      if (
        iOpened &&
        myFirst.level === 1 &&
        (myFirst.strain === 'H' || myFirst.strain === 'S') &&
        pLast.level === 2 &&
        pLast.strain !== 'NT' &&
        pLast.strain !== myFirst.strain &&
        !(myFirst.strain === 'H' && pLast.strain === 'S')
      ) {
        const myMajor = myFirst.strain;
        const respSuit = pLast.strain;
        // Support partner's 5+ Hearts after 1S - 2H
        if (respSuit === 'H' && ownCounts.H >= 3) {
          if (shouldAskBlackwood('H', ownCounts.H + 5, 10)) {
            return '4NT';
          }
          const lvl: BidLevel = ownHcp >= 14 ? 4 : 3;
          const call = makeStrainBid(lvl, 'H');
          if (view.legalBids.includes(call)) return call;
        }
        // Rebid 6+ major
        if (ownCounts[myMajor] >= 6) {
          const lvl: BidLevel = ownHcp >= 17 ? 4 : ownHcp >= 15 ? 3 : 2;
          const call = makeStrainBid(lvl, myMajor);
          if (view.legalBids.includes(call)) return call;
        }
        // Show 4+ Hearts after 1S - 2C/2D
        if (
          myMajor === 'S' &&
          respSuit !== 'H' &&
          ownCounts.H >= 4 &&
          view.legalBids.includes('2H')
        ) {
          return '2H';
        }
        // Show 4+ Spades (reverse, 15+) after 1H - 2C/2D
        if (
          myMajor === 'H' &&
          ownCounts.S >= 4 &&
          ownHcp >= 15 &&
          view.legalBids.includes('2S')
        ) {
          return '2S';
        }
        // Support partner's 5+ minor with 4+ cards if unbalanced, or bid NT if balanced
        if (bal) {
          if (ownHcp >= 15 && view.legalBids.includes('3NT')) return '3NT';
          if (view.legalBids.includes('2NT')) return '2NT';
        }
        if ((respSuit === 'D' || respSuit === 'C') && ownCounts[respSuit] >= 4) {
          if (ownHcp >= 15 && view.legalBids.includes('3NT')) return '3NT';
          const raise = makeStrainBid(3, respSuit);
          if (view.legalBids.includes(raise)) return raise;
        }
        // Never pass a forcing 2-level new suit response
        const rebidM = makeStrainBid(2, myMajor);
        if (view.legalBids.includes(rebidM)) return rebidM;
        if (ownHcp >= 15 && view.legalBids.includes('3NT')) return '3NT';
        if (view.legalBids.includes('2NT')) return '2NT';
      }

      // Opener rebid after 1D -> 2C (10+ HCP, 5+ Clubs, forcing 1 round)
      if (
        iOpened &&
        myFirst.level === 1 &&
        myFirst.strain === 'D' &&
        pLast.level === 2 &&
        pLast.strain === 'C'
      ) {
        if (bal) {
          if (ownHcp >= 15 && view.legalBids.includes('3NT')) return '3NT';
          if (view.legalBids.includes('2NT')) return '2NT';
        }
        if (ownCounts.C >= 4) {
          if (ownHcp >= 15 && view.legalBids.includes('3NT')) return '3NT';
          if (view.legalBids.includes('3C')) return '3C';
        }
        if (ownCounts.D >= 6 && view.legalBids.includes('2D')) return '2D';
        if (ownHcp >= 15 && view.legalBids.includes('3NT')) return '3NT';
        if (view.legalBids.includes('2NT')) return '2NT';
        if (view.legalBids.includes('2D')) return '2D';
      }

      // Opener rebid after 1C -> 1D response (6+ HCP, 4+ Diamonds, denies 4-card major)
      if (
        iOpened &&
        myFirst.level === 1 &&
        myFirst.strain === 'C' &&
        pLast.level === 1 &&
        pLast.strain === 'D'
      ) {
        if (bal) {
          if (ownHcp >= 20 && view.legalBids.includes('3NT')) return '3NT';
          if (ownHcp >= 18 && view.legalBids.includes('2NT')) return '2NT';
          if (view.legalBids.includes('1NT')) return '1NT';
        }
        if (ownCounts.D >= 4) {
          const lvl: BidLevel = ownHcp >= 16 ? 3 : 2;
          const call = makeStrainBid(lvl, 'D');
          if (view.legalBids.includes(call)) return call;
        }
        if (ownCounts.C >= 6) {
          const lvl: BidLevel = ownHcp >= 16 ? 3 : 2;
          const call = makeStrainBid(lvl, 'C');
          if (view.legalBids.includes(call)) return call;
        }
        if (ownCounts.H >= 4 && view.legalBids.includes('1H')) return '1H';
        if (ownCounts.S >= 4 && view.legalBids.includes('1S')) return '1S';
        if (view.legalBids.includes('1NT')) return '1NT';
      }

      // Overcaller's rebid after partner's 1NT response (8–10 HCP + stopper)
      if (
        iOvercalled &&
        myFirst.strain !== 'NT' &&
        pLast.level === 1 &&
        pLast.strain === 'NT'
      ) {
        if (ownHcp >= 17 && view.legalBids.includes('3NT')) return '3NT';
        if (ownHcp >= 15 && view.legalBids.includes('2NT')) return '2NT';
        if (ownCounts[myFirst.strain] >= 6 && ownHcp >= 13) {
          const call = makeStrainBid(2, myFirst.strain);
          if (view.legalBids.includes(call)) return call;
        }
        return 'P';
      }

      // Overcaller's rebid after partner's 2-level new major bid (10+ HCP, 5+ major)
      if (
        iOvercalled &&
        myFirst.strain !== 'NT' &&
        pLast.level === 2 &&
        (pLast.strain === 'H' || pLast.strain === 'S') &&
        pLast.strain !== myFirst.strain
      ) {
        if (ownCounts[pLast.strain] >= 3) {
          if (ownHcp >= 15) {
            const game = makeStrainBid(4, pLast.strain);
            if (view.legalBids.includes(game)) return game;
          }
          if (ownHcp >= 13) {
            const inv = makeStrainBid(3, pLast.strain);
            if (view.legalBids.includes(inv)) return inv;
          }
        } else if (ownCounts[myFirst.strain] >= 6 && ownCounts[pLast.strain] <= 1) {
          const rebid = makeStrainBid(2, myFirst.strain);
          if (view.legalBids.includes(rebid)) return rebid;
        }
        return 'P';
      }

      // Opener rebid after 1m -> 1NT response
      if (
        iOpened &&
        myFirst.level === 1 &&
        (myFirst.strain === 'C' || myFirst.strain === 'D') &&
        pLast.level === 1 &&
        pLast.strain === 'NT'
      ) {
        if (ownHcp >= 20 && view.legalBids.includes('3NT')) return '3NT';
        if (ownHcp >= 18 && view.legalBids.includes('2NT')) return '2NT';
        if (ownCounts[myFirst.strain] >= 6) {
          const lvl: BidLevel = ownHcp >= 16 ? 3 : 2;
          const rebid = makeStrainBid(lvl, myFirst.strain);
          if (view.legalBids.includes(rebid)) return rebid;
        }
        return 'P';
      }

      // Responder follow-up after 1m / Overcall -> 1NT -> 2NT invite
      if (
        !iActedFirstForSide &&
        myFirst.level === 1 &&
        myFirst.strain === 'NT' &&
        pFirst.level === 1 &&
        (pFirst.strain === 'C' || pFirst.strain === 'D') &&
        highest &&
        highest.seat === partner &&
        highest.strain === 'NT' &&
        highest.level === 2
      ) {
        if (ownHcp >= 7 && view.legalBids.includes('3NT')) return '3NT';
        return 'P';
      }

      // Opener rebid after 1m -> 2m / 3m minor raise
      if (
        iOpened &&
        myFirst.level === 1 &&
        (myFirst.strain === 'C' || myFirst.strain === 'D') &&
        pLast.strain === myFirst.strain &&
        (pLast.level === 2 || pLast.level === 3)
      ) {
        const majorStoppers = hasStopper(hand, 'S') && hasStopper(hand, 'H');
        if (pLast.level === 2) {
          if (ownHcp >= 18 && (bal || majorStoppers) && view.legalBids.includes('3NT')) {
            return '3NT';
          }
          if (ownHcp >= 16 && (bal || majorStoppers) && view.legalBids.includes('2NT')) {
            return '2NT';
          }
          if (ownHcp >= 20) {
            const gameM = makeStrainBid(5, myFirst.strain);
            if (view.legalBids.includes(gameM)) return gameM;
          }
          if (ownHcp >= 18) {
            const invM = makeStrainBid(3, myFirst.strain);
            if (view.legalBids.includes(invM)) return invM;
          }
          return 'P';
        }
        // pLast.level === 3 (invitational 10–12 or strong unbalanced minor raise)
        if (ownHcp >= 14 && (bal || majorStoppers) && view.legalBids.includes('3NT')) {
          return '3NT';
        }
        if (ownHcp >= 16) {
          const gameM = makeStrainBid(5, myFirst.strain);
          if (view.legalBids.includes(gameM)) return gameM;
        }
        return 'P';
      }

      // Responder follow-up after 1m -> 2m -> 3m invitation (opener shows 18+)
      if (
        partnerOpened &&
        myFirst.level === 2 &&
        (myFirst.strain === 'C' || myFirst.strain === 'D') &&
        pFirst.level === 1 &&
        pFirst.strain === myFirst.strain &&
        highest &&
        highest.seat === partner &&
        highest.level === 3 &&
        highest.strain === myFirst.strain
      ) {
        if (ownHcp >= 8) {
          if (
            (bal || (hasStopper(hand, 'S') && hasStopper(hand, 'H'))) &&
            view.legalBids.includes('3NT')
          ) {
            return '3NT';
          }
          const gameM = makeStrainBid(5, myFirst.strain);
          if (view.legalBids.includes(gameM)) return gameM;
        }
        return 'P';
      }

      // Opener rebid after 1H -> 1S forcing response
      if (
        iOpened &&
        myFirst.level === 1 &&
        myFirst.strain === 'H' &&
        pLast.level === 1 &&
        pLast.strain === 'S'
      ) {
        if (ownCounts.S >= 4) {
          const lvl: BidLevel = ownHcp >= 19 ? 4 : ownHcp >= 16 ? 3 : 2;
          const call = makeStrainBid(lvl, 'S');
          if (view.legalBids.includes(call)) return call;
        }
        if (ownCounts.H >= 6) {
          const lvl: BidLevel = ownHcp >= 19 ? 4 : ownHcp >= 16 ? 3 : 2;
          const call = makeStrainBid(lvl, 'H');
          if (view.legalBids.includes(call)) return call;
        }
        if (ownHcp >= 20 && view.legalBids.includes('3NT')) return '3NT';
        if (ownHcp >= 18 && view.legalBids.includes('2NT')) return '2NT';
        if (bal && view.legalBids.includes('1NT')) return '1NT';
        // Unbalanced 5H with a 4+ minor: show 2D/2C (jump to 3D/3C with 19+ already handled by 2NT/3NT above)
        if (ownCounts.D >= 4 && ownCounts.D >= ownCounts.C && view.legalBids.includes('2D')) {
          return '2D';
        }
        if (ownCounts.C >= 4 && view.legalBids.includes('2C')) return '2C';
        if (view.legalBids.includes('2H')) return '2H';
        if (view.legalBids.includes('1NT')) return '1NT';
      }

      // Opener rebid after 1m -> 1M response (includes 1m - 1H - 1S with 4 Spades!)
      if (
        iOpened &&
        (myFirst.strain === 'C' || myFirst.strain === 'D') &&
        myFirst.level === 1 &&
        (pLast.strain === 'H' || pLast.strain === 'S') &&
        pLast.level === 1
      ) {
        if (ownCounts[pLast.strain] >= 4) {
          const lvl: BidLevel = ownHcp >= 19 ? 4 : ownHcp >= 16 ? 3 : 2;
          const call = makeStrainBid(lvl, pLast.strain);
          if (view.legalBids.includes(call)) return call;
        }
        // Show 4+ Spades after 1m - 1H instead of bypassing a 4-4 Spade fit into 1NT!
        if (pLast.strain === 'H' && ownCounts.S >= 4) {
          const call: BidCall = ownHcp >= 19 ? '2S' : '1S';
          if (view.legalBids.includes(call)) return call;
          if (view.legalBids.includes('1S')) return '1S';
        }
        if (ownHcp >= 20 && view.legalBids.includes('3NT')) return '3NT';
        if (ownHcp >= 18 && view.legalBids.includes('2NT')) return '2NT';
        if (bal && view.legalBids.includes('1NT')) return '1NT';
        if (
          myFirst.strain === 'D' &&
          ownCounts.C >= 4 &&
          view.legalBids.includes('2C')
        ) {
          return '2C';
        }
        if (ownCounts[myFirst.strain] >= 6) {
          const lvl: BidLevel = ownHcp >= 16 ? 3 : 2;
          const rebid = makeStrainBid(lvl, myFirst.strain);
          if (view.legalBids.includes(rebid)) return rebid;
        }
        if (view.legalBids.includes('1NT')) return '1NT';
      }

      // Responder continuation after our 1M or 1D response to opener's 1-level bid
      if (
        !iActedFirstForSide &&
        myFirst.level === 1 &&
        (myFirst.strain === 'H' ||
          myFirst.strain === 'S' ||
          myFirst.strain === 'D') &&
        highest &&
        highest.seat === partner &&
        highest.strain
      ) {
        if (highest.strain === myFirst.strain) {
          if (myFirst.strain === 'H' || myFirst.strain === 'S') {
            if (highest.level === 2) {
              if (shouldAskBlackwood(myFirst.strain, ownCounts[myFirst.strain] + 4, 12)) {
                return '4NT';
              }
              if (ownHcp >= 13) {
                const game = makeStrainBid(4, myFirst.strain);
                if (view.legalBids.includes(game)) return game;
              }
              if (ownHcp >= 10) {
                const inv = makeStrainBid(3, myFirst.strain);
                if (view.legalBids.includes(inv)) return inv;
              }
            } else if (highest.level === 3) {
              if (shouldAskBlackwood(myFirst.strain, ownCounts[myFirst.strain] + 4, 16)) {
                return '4NT';
              }
              if (ownHcp >= 9) {
                const game = makeStrainBid(4, myFirst.strain);
                if (view.legalBids.includes(game)) return game;
              }
            }
          } else {
            // Opener raised our 1D response to 2D / 3D
            if (highest.level === 2) {
              if (ownHcp >= 13 && view.legalBids.includes('3NT')) return '3NT';
              if (ownHcp >= 11 && view.legalBids.includes('2NT')) return '2NT';
            } else if (highest.level === 3) {
              if (ownHcp >= 9 && view.legalBids.includes('3NT')) return '3NT';
              if (ownHcp >= 12 && view.legalBids.includes('5D')) return '5D';
            }
          }
          return 'P';
        }
        if (highest.strain === 'NT') {
          if (highest.level === 1) {
            // Rebid 6+ card major over opener's 1NT rebid
            if (
              (myFirst.strain === 'H' || myFirst.strain === 'S') &&
              ownCounts[myFirst.strain] >= 6
            ) {
              const lvl: BidLevel =
                ownHcp >= 13 ? 4 : ownHcp >= 10 ? 3 : 2;
              const call = makeStrainBid(lvl, myFirst.strain);
              if (view.legalBids.includes(call)) return call;
            }
            if (ownHcp >= 13 && view.legalBids.includes('3NT')) return '3NT';
            if (ownHcp >= 11 && view.legalBids.includes('2NT')) return '2NT';
          } else if (highest.level === 2 && ownHcp >= 7) {
            if (view.legalBids.includes('3NT')) return '3NT';
          }
          return 'P';
        }
        if (highest.strain === 'H' || highest.strain === 'S') {
          // Handle 1m - 1H - 1S (or 1C - 1D - 1H/1S)!
          if (highest.level === 1) {
            if (ownCounts[highest.strain] >= 4) {
              if (shouldAskBlackwood(highest.strain, ownCounts[highest.strain] + 4, 12)) {
                return '4NT';
              }
              const lvl: BidLevel =
                ownHcp >= 13 ? 4 : ownHcp >= 10 ? 3 : 2;
              const raise = makeStrainBid(lvl, highest.strain);
              if (view.legalBids.includes(raise)) return raise;
            }
            if (
              (myFirst.strain === 'H' || myFirst.strain === 'S') &&
              ownCounts[myFirst.strain] >= 6
            ) {
              const lvl: BidLevel =
                ownHcp >= 13 ? 4 : ownHcp >= 10 ? 3 : 2;
              const rebid = makeStrainBid(lvl, myFirst.strain);
              if (view.legalBids.includes(rebid)) return rebid;
            }
            if (ownHcp >= 13 && view.legalBids.includes('3NT')) return '3NT';
            if (ownHcp >= 11 && view.legalBids.includes('2NT')) return '2NT';
            if (view.legalBids.includes('1NT')) return '1NT';
            return 'P';
          }
          if (highest.level === 2) {
            // Check 1m - 1H - 2S jump shift (19+ HCP, 4 Spades!)
            const isJumpShift2S =
              myFirst.strain === 'H' &&
              highest.strain === 'S' &&
              (pFirst.strain === 'C' || pFirst.strain === 'D');
            if (isJumpShift2S) {
              if (ownCounts.S >= 4) {
                if (shouldAskBlackwood('S', ownCounts.S + 4, 19)) return '4NT';
                if (view.legalBids.includes('4S')) return '4S';
              }
              if (ownCounts.H >= 6 && view.legalBids.includes('4H')) return '4H';
              if (view.legalBids.includes('3NT')) return '3NT';
            }
            if (ownCounts[highest.strain] >= 2 && ownHcp >= 13) {
              const game = makeStrainBid(4, highest.strain);
              if (view.legalBids.includes(game)) return game;
            }
            if (ownHcp >= 13 && view.legalBids.includes('3NT')) return '3NT';
            if (ownHcp >= 11 && view.legalBids.includes('2NT')) return '2NT';
          } else if (highest.level === 3 && ownHcp >= 9) {
            if (ownCounts[highest.strain] >= 2) {
              const game = makeStrainBid(4, highest.strain);
              if (view.legalBids.includes(game)) return game;
            }
            if (view.legalBids.includes('3NT')) return '3NT';
          }
          return 'P';
        }
        if (
          (highest.level === 2 || highest.level === 3) &&
          (highest.strain === 'C' || highest.strain === 'D')
        ) {
          if (
            (myFirst.strain === 'H' || myFirst.strain === 'S') &&
            ownCounts[myFirst.strain] >= 6
          ) {
            const lvl: BidLevel =
              ownHcp >= 13 || highest.level === 3 ? 4 : ownHcp >= 10 ? 3 : 2;
            const call = makeStrainBid(lvl, myFirst.strain);
            if (view.legalBids.includes(call)) return call;
          }
          if (
            (ownHcp >= 13 || (highest.level === 3 && ownHcp >= 9)) &&
            view.legalBids.includes('3NT')
          ) {
            return '3NT';
          }
          if (highest.level === 2 && ownHcp >= 11 && view.legalBids.includes('2NT')) {
            return '2NT';
          }
          return 'P';
        }
      }

      // Responder continuation after our 2-level new-suit response (10+ HCP, 5+ suit)
      if (
        !iActedFirstForSide &&
        myFirst.level === 2 &&
        myFirst.strain !== 'NT' &&
        pFirst.level === 1 &&
        pFirst.strain !== 'NT' &&
        myFirst.strain !== pFirst.strain &&
        highest &&
        highest.seat === partner &&
        highest.strain
      ) {
        if (highest.strain === 'NT') {
          if (highest.level === 2 && ownHcp >= 12 && view.legalBids.includes('3NT')) {
            return '3NT';
          }
          return 'P';
        }
        if (highest.strain === myFirst.strain) {
          if (
            (myFirst.strain === 'H' || myFirst.strain === 'S') &&
            highest.level === 3
          ) {
            if (shouldAskBlackwood(myFirst.strain, ownCounts[myFirst.strain] + 3, 12)) {
              return '4NT';
            }
            if (ownHcp >= 12) {
              const game = makeStrainBid(4, myFirst.strain);
              if (view.legalBids.includes(game)) return game;
            }
          } else if (highest.level === 3) {
            // Opener raised our minor to 3m
            if (ownHcp >= 13 && bal && view.legalBids.includes('3NT')) return '3NT';
            if (ownHcp >= 16) {
              const gameM = makeStrainBid(5, myFirst.strain);
              if (view.legalBids.includes(gameM)) return gameM;
            }
          }
          return 'P';
        }
        if (highest.strain === pFirst.strain && (pFirst.strain === 'H' || pFirst.strain === 'S')) {
          if (highest.level === 2) {
            if (ownCounts[pFirst.strain] >= 2) {
              const lvl: BidLevel = ownHcp >= 13 ? 4 : 3;
              if (ownHcp >= 11) {
                const call = makeStrainBid(lvl, pFirst.strain);
                if (view.legalBids.includes(call)) return call;
              }
            }
            if (ownHcp >= 13 && view.legalBids.includes('3NT')) return '3NT';
            if (ownHcp >= 11 && view.legalBids.includes('2NT')) return '2NT';
          } else if (highest.level === 3 && (ownHcp >= 11 || ownCounts[pFirst.strain] >= 2)) {
            const game = makeStrainBid(4, pFirst.strain);
            if (view.legalBids.includes(game)) return game;
          }
          return 'P';
        }
        if (highest.strain === 'H' || highest.strain === 'S') {
          if (ownCounts[highest.strain] >= 4) {
            if (shouldAskBlackwood(highest.strain, ownCounts[highest.strain] + 4, 12)) {
              return '4NT';
            }
            const lvl: BidLevel = ownHcp >= 13 ? 4 : 3;
            const call = makeStrainBid(lvl, highest.strain);
            if (view.legalBids.includes(call)) return call;
          }
          if (ownHcp >= 13 && view.legalBids.includes('3NT')) return '3NT';
          if (ownHcp >= 11 && view.legalBids.includes('2NT')) return '2NT';
          return 'P';
        }
        return 'P';
      }
    }

    // Opener's 3rd bid after 1m - 1H - 1S - 1NT (if opener had 18+ balanced)
    if (
      iOpened &&
      myContractBids.length === 2 &&
      highest &&
      highest.seat === partner &&
      highest.level === 1 &&
      highest.strain === 'NT'
    ) {
      if (ownHcp >= 20 && view.legalBids.includes('3NT')) return '3NT';
      if (ownHcp >= 18 && view.legalBids.includes('2NT')) return '2NT';
      return 'P';
    }

    // Accept partner's game invitations (works on 2nd or 3rd bid, e.g. Stayman 1NT-2C-2H-3H!)
    if (
      highest &&
      highest.seat === partner &&
      partnershipOf(highest.seat) === mySide &&
      highest.strain
    ) {
      const bid1NTFirst =
        iActedFirstForSide && myFirst.level === 1 && myFirst.strain === 'NT';
      const partnerBid1NT = pFirst.level === 1 && pFirst.strain === 'NT';
      const oppMadeContractBid = view.auction.some(
        (e) => partnershipOf(e.seat) !== mySide && isContractBid(e.bid),
      );
      if (highest.strain === 'NT' && highest.level === 2) {
        const threshold = bid1NTFirst ? 16 : partnerBid1NT ? 15 : 14;
        if (ownHcp >= threshold && view.legalBids.includes('3NT')) {
          return '3NT';
        }
      }
      if (
        (highest.strain === 'S' || highest.strain === 'H') &&
        highest.level === 3
      ) {
        if (bid1NTFirst) {
          // 1NT - 3M (and Stayman 1NT - 2C - 2M - 3M):
          // accept with 16+ HCP (or 15 HCP with 3+ trump support on direct 1NT - 3M)
          const direct1NT3MFitAccept =
            myContractBids.length === 1 &&
            ownCounts[highest.strain] >= 3 &&
            ownHcp >= 15;
          if (ownHcp >= 16 || direct1NT3MFitAccept) {
            const game = makeStrainBid(4, highest.strain);
            if (view.legalBids.includes(game)) return game;
          }
        } else if (info.agreedSuit === highest.strain) {
          // Guard non-1NT 3M invites: require an 8+ agreed fit, and in competitive
          // auctions (where 3M can be a weak 5-HCP Law-of-Total-Tricks preempt),
          // require strong extra values (17+ HCP) instead of accepting on 14 HCP.
          const threshold = oppMadeContractBid ? 17 : 14;
          if (ownHcp >= threshold) {
            const game = makeStrainBid(4, highest.strain);
            if (view.legalBids.includes(game)) return game;
          }
        }
      }
      if (
        iActedFirstForSide &&
        !bid1NTFirst &&
        (highest.strain === 'S' || highest.strain === 'H') &&
        highest.level === 2 &&
        info.agreedSuit === highest.strain
      ) {
        if (ownHcp >= 18) {
          const game = makeStrainBid(4, highest.strain);
          if (view.legalBids.includes(game)) return game;
        }
        if (ownHcp >= 16) {
          const invite = makeStrainBid(3, highest.strain);
          if (view.legalBids.includes(invite)) return invite;
        }
      }
    }
  }

  // -------------------------------------------------------------------------
  // 5. Opener acting when opponents overcall and partner has passed
  // -------------------------------------------------------------------------
  if (
    myContractBids.length >= 1 &&
    partnerContractBids.length === 0 &&
    highest &&
    partnershipOf(highest.seat) !== mySide &&
    highest.strain
  ) {
    const iOpened = info.firstContractEntry?.seat === seat;
    const myFirst = parseContractBid(myContractBids[0]!.bid);
    if (!myFirst?.strain) return 'P';

    // Weak Two / Preempt openers have already described their weak hand
    if (
      iOpened &&
      ((myFirst.level === 2 && myFirst.strain !== 'C' && myFirst.strain !== 'NT') ||
        myFirst.level === 3)
    ) {
      return 'P';
    }

    const oppSuit = highest.strain !== 'NT' ? highest.strain : null;

    // Penalty double on a trump stack or high-card superiority
    if (view.legalBids.includes('X')) {
      const penX = chooseLevel9PenaltyDouble(
        view,
        hand,
        ownCounts,
        ownHcp,
        info,
        true,
      );
      if (penX) return penX;

      if (oppSuit !== null && highest.level >= 2) {
        const tLen = ownCounts[oppSuit];
        const tHcp = suitHcp(hand, oppSuit);
        if (
          (tLen >= 5 && tHcp >= 5 && ownHcp >= 15) ||
          (tLen >= 4 && tHcp >= 6 && ownHcp >= 17) ||
          (highest.level >= 4 && ownHcp >= 19) ||
          (highest.level === 3 && ownHcp >= 20 && tLen >= 3)
        ) {
          return 'X';
        }
      } else if (highest.strain === 'NT' && highest.level >= 2 && ownHcp >= 20) {
        return 'X';
      }
    }

    // Reopen at most once after opening to guarantee crisp termination when partner passes
    if (!iOpened || myNonPassCalls.length > 1) {
      return 'P';
    }

    // 5a. Strong 2C opener (22+ HCP) must never sell out undoubled to a cheap overcall
    if (myFirst.level === 2 && myFirst.strain === 'C') {
      const bestSuit = (['S', 'H', 'D', 'C'] as const).reduce((best, s) =>
        ownCounts[s] > ownCounts[best] ? s : best,
      );
      if (
        (bestSuit === 'S' || bestSuit === 'H') &&
        ownCounts[bestSuit] >= 6 &&
        ownHcp >= 25
      ) {
        const game = makeStrainBid(4, bestSuit);
        if (view.legalBids.includes(game)) return game;
      }
      if (oppSuitsStopped) {
        if (
          ownHcp >= 25 &&
          (bal || (ownCounts.S < 5 && ownCounts.H < 5)) &&
          view.legalBids.includes('3NT')
        ) {
          return '3NT';
        }
        if (
          bal &&
          ownCounts.S < 5 &&
          ownCounts.H < 5 &&
          view.legalBids.includes('2NT')
        ) {
          return '2NT';
        }
      }
      if (ownCounts[bestSuit] >= 5 && bestSuit !== oppSuit) {
        const natural = cheapestLegalStrainBid(
          view.legalBids,
          bestSuit,
          ownHcp >= 25 ? 4 : 3,
        );
        if (natural) return natural;
      }
      if (oppSuitsStopped && ownHcp >= 25 && view.legalBids.includes('3NT')) {
        return '3NT';
      }
      if (oppSuitsStopped && view.legalBids.includes('2NT')) {
        return '2NT';
      }
      for (const major of ['S', 'H'] as const) {
        if (major !== oppSuit && ownCounts[major] >= 4) {
          const call = cheapestLegalStrainBid(view.legalBids, major, 2);
          if (call) return call;
        }
      }
      if (view.legalBids.includes('X')) return 'X';
      return 'P';
    }

    // 5b. Strong 1-level opener reopening over a cheap opponent overcall
    if (myFirst.level === 1 && myFirst.strain !== 'NT') {
      const mySuit = myFirst.strain;
      if (ownCounts[mySuit] >= 6 && ownHcp >= 15) {
        const maxLvl = ownHcp >= 18 ? 3 : 2;
        const rebid = cheapestLegalStrainBid(view.legalBids, mySuit, maxLvl);
        if (rebid) return rebid;
      }

      if (ownHcp >= 18) {
        if (bal && oppSuitsStopped && view.legalBids.includes('2NT')) {
          return '2NT';
        }
        const secondCandidates = (['S', 'H', 'D', 'C'] as const).filter(
          (s) =>
            s !== mySuit &&
            s !== oppSuit &&
            !info.oppBidSuits.has(s) &&
            ownCounts[s] >= 4,
        );
        if (secondCandidates.length > 0) {
          secondCandidates.sort((a, b) => {
            if (ownCounts[b] !== ownCounts[a]) return ownCounts[b] - ownCounts[a];
            return SUIT_TIE_PRIORITY[b] - SUIT_TIE_PRIORITY[a];
          });
          const bestSecond = secondCandidates[0]!;
          const call = cheapestLegalStrainBid(view.legalBids, bestSecond, 2);
          if (call) return call;
        }
        // 1-level reopening Takeout Double with 18+ HCP and shortness in opponent's suit
        if (
          oppSuit !== null &&
          highest.level === 1 &&
          ownCounts[oppSuit] <= 2 &&
          SUITS.filter((s) => s !== oppSuit).every((s) => ownCounts[s] >= 3) &&
          view.legalBids.includes('X')
        ) {
          return 'X';
        }
        if (ownCounts[mySuit] >= 5) {
          const rebid2 = cheapestLegalStrainBid(view.legalBids, mySuit, 2);
          if (rebid2) return rebid2;
        }
        if (oppSuitsStopped && view.legalBids.includes('2NT')) {
          return '2NT';
        }
      }
    }
  }

  return 'P';
}

export function chooseSmartBid(view: SanitizedGameView): BidCall {
  if (view.legalBids.length === 0) {
    return 'P';
  }

  let chosen: BidCall = 'P';
  const seat = view.currentTurn;
  const partner = partnerOf(seat);
  const partnerSheet = view.factSheets?.[partner];
  const config = getLevelConfig(view.level);

  if (config.auctionKind === 'none') {
    return 'P';
  } else if (config.factSheetMode === 'suits_only') {
    chosen = chooseBidLevel1(view);
  } else if (
    config.factSheetMode === 'full_open' ||
    config.factSheetMode === 'hide_after_trick_1'
  ) {
    if (partnerSheet?.visible && partnerSheet.suits && partnerSheet.hcp != null) {
      chosen = chooseBidWithKnownPartner(
        view,
        partnerSheet.suits,
        partnerSheet.hcp,
      );
    } else {
      chosen = 'P';
    }
  } else if (config.factSheetMode === 'reveal_action') {
    chosen = chooseBidLevel8(view);
  } else {
    chosen = chooseBidLevel9(view);
  }

  if (view.legalBids.includes(chosen)) {
    return chosen;
  }
  return view.legalBids.includes('P') ? 'P' : view.legalBids[0]!;
}

export function chooseSmartStrain(view: SanitizedGameView): Strain {
  const seat = view.viewerSeat ?? view.currentTurn;
  const partner = partnerOf(seat);
  const partnerSheet = view.factSheets?.[partner];
  const partnerSuits = partnerSheet?.suits;

  if (partnerSuits) {
    const ownCounts = countSuits(view.yourHand);
    const partnerHcp = partnerSheet?.hcp ?? undefined;
    const combinedHcp =
      partnerHcp != null ? calculateHcp(view.yourHand) + partnerHcp : 0;
    return selectBestStrain(
      ownCounts,
      partnerSuits,
      combinedHcp,
      view.level,
      view.yourHand,
      partnerHcp,
    ).strain;
  }

  const counts = countSuits(view.yourHand);
  let bestSuit: Suit | null = null;
  let bestLen = 4;
  let bestHcp = -1;

  for (const suit of SUITS) {
    const len = counts[suit];
    if (len < 5) continue;
    const hcp = suitHcp(view.yourHand, suit);
    if (
      len > bestLen ||
      (len === bestLen && hcp > bestHcp) ||
      (len === bestLen &&
        hcp === bestHcp &&
        bestSuit !== null &&
        SUIT_TIE_PRIORITY[suit] > SUIT_TIE_PRIORITY[bestSuit])
    ) {
      bestSuit = suit;
      bestLen = len;
      bestHcp = hcp;
    }
  }

  return bestSuit ?? 'NT';
}
