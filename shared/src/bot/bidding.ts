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

function countHonors(cards: readonly Card[]): number {
  let honors = 0;
  for (const card of cards) {
    if (card.rank >= 10) honors += 1;
  }
  return honors;
}

function suitHcp(cards: readonly Card[], suit: Suit): number {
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

function hasStopper(cards: readonly Card[], suit: Suit): boolean {
  const inSuit = cards.filter((c) => c.suit === suit);
  if (inSuit.some((c) => c.rank === 14)) return true;
  if (inSuit.some((c) => c.rank === 13) && inSuit.length >= 2) return true;
  if (inSuit.some((c) => c.rank === 12) && inSuit.length >= 3) return true;
  return false;
}

function isBalanced(counts: Record<Suit, number>): boolean {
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
 * - Levels 1–2: all strains score 30/trick and game is level 4+, so pick longest 8+ fit.
 * - Levels 3–9: prioritize 8+ Major fits over 8–9 card minor fits, and prefer 3NT over
 *   an 8-card (or balanced game-zone 9-card) minor fit on balanced 25+ HCP hands.
 */
export function selectBestStrain(
  own: Record<Suit, number>,
  partner: Record<Suit, number>,
  combinedHcp: number,
  handzLevel: HandzLevel,
): { strain: Strain; fitLength: number } {
  if (handzLevel <= 2) {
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
    // over stopping in 3m or straining for 5m (11 tricks).
    if (
      combinedHcp >= 25 &&
      isBalancedForNt(own, partner) &&
      (bestMinorLen === 8 || (bestMinorLen === 9 && combinedHcp < 28))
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
function calculateDistributionalBonus(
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

function gameLevelForStrain(strain: Strain, level: HandzLevel): BidLevel {
  if (level <= 2) return 4;
  if (strain === 'NT') return 3;
  if (strain === 'S' || strain === 'H') return 4;
  return 5;
}

function requiredHcpForContract(bidLevel: BidLevel, strain: Strain): number {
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

function targetLevelForStrength(
  effectivePts: number,
  strain: Strain,
  handzLevel: HandzLevel,
): number {
  if (handzLevel === 2) {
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

function chooseBidWithKnownPartner(
  view: SanitizedGameView,
  partnerSuits: Record<Suit, number>,
  partnerHcp: number,
): BidCall {
  const seat = view.currentTurn;
  const config = getLevelConfig(view.level);
  const ownCounts = countSuits(view.yourHand);
  const ownHcp = calculateHcp(view.yourHand);
  const combinedHcp = ownHcp + partnerHcp;
  const { strain: bestStrain, fitLength } = selectBestStrain(
    ownCounts,
    partnerSuits,
    combinedHcp,
    view.level,
  );
  const distBonus =
    view.level >= 4
      ? calculateDistributionalBonus(ownCounts, partnerSuits, bestStrain, fitLength)
      : fitLength >= 9
        ? fitLength - 8
        : 0;
  const effectivePts = combinedHcp + distBonus;
  const targetLevel = targetLevelForStrength(effectivePts, bestStrain, view.level);
  const gameLvl = gameLevelForStrain(bestStrain, view.level);

  const highest = view.highestBid;
  const mySide = partnershipOf(seat);
  const oppSide = mySide === 'NS' ? 'EW' : 'NS';
  const oppVul =
    config.hasVulnerability && isSideVulnerable(view.vulnerability, oppSide);
  const partnerWinning = highest !== null && partnershipOf(highest.seat) === mySide;

  if (config.auctionKind === 'level_only') {
    if (targetLevel <= 0) return 'P';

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
    if (desired <= targetLevel) {
      const candidate = String(desired) as BidCall;
      if (view.legalBids.includes(candidate)) return candidate;
    }
    return 'P';
  }

  // Levels 4–8 (partner sheet known): level + strain + vul-aware X/XX
  if (highest && !partnerWinning) {
    if (view.legalBids.includes('X') && highest.strain) {
      const oppSeats: Seat[] = mySide === 'NS' ? ['E', 'W'] : ['N', 'S'];
      const oppSheetA = view.factSheets?.[oppSeats[0]!];
      const oppSheetB = view.factSheets?.[oppSeats[1]!];
      if (oppSheetA?.hcp != null && oppSheetB?.hcp != null) {
        const oppHcp = oppSheetA.hcp + oppSheetB.hcp;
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
        if (needed - oppHcp >= marginNeeded) {
          return 'X';
        }
      }
    }

    if (targetLevel >= gameLvl) {
      const gameCall = makeStrainBid(targetLevel as BidLevel, bestStrain);
      if (view.legalBids.includes(gameCall)) return gameCall;
    }
    const competitive = cheapestLegalStrainBid(
      view.legalBids,
      bestStrain,
      targetLevel,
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

function chooseBidLevel9(view: SanitizedGameView): BidCall {
  const seat = view.currentTurn;
  const partner = partnerOf(seat);
  const mySide = partnershipOf(seat);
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

  // Cap at 3 non-pass calls to guarantee crisp termination
  if (myNonPassCalls.length >= 3) {
    return 'P';
  }

  // -------------------------------------------------------------------------
  // 1. Responding to partner's active Takeout Double (partner doubled opp's bid)
  // -------------------------------------------------------------------------
  if (
    myNonPassCalls.length === 0 &&
    partnerNonPassCalls.length === 1 &&
    partnerNonPassCalls[0]!.bid === 'X' &&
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
    const suitPool = unbidSuits.length > 0 ? unbidSuits : SUITS.filter((s) => s !== oppSuit);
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

    if (ownHcp >= 12 && (bestSuit === 'S' || bestSuit === 'H') && ownCounts[bestSuit] >= 4) {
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
  // 2. First action when partner hasn't acted: Open, Takeout Double, or Overcall
  // -------------------------------------------------------------------------
  if (myNonPassCalls.length === 0 && partnerNonPassCalls.length === 0) {
    if (!highest) {
      return chooseNaturalOpening(ownCounts, ownHcp, view.legalBids);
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

    return chooseOvercall(hand, ownCounts, ownHcp, highest.strain, view.legalBids);
  }

  // -------------------------------------------------------------------------
  // 3. Responding to Partner's Opening (including 1NT Stayman & 1S over 1H!)
  // -------------------------------------------------------------------------
  if (myNonPassCalls.length === 0 && partnerContractBids.length >= 1) {
    const pFirst = parseContractBid(partnerContractBids[0]!.bid);
    if (!pFirst?.strain) return 'P';

    // Partner opened 1NT (15–17)
    if (pFirst.strain === 'NT' && pFirst.level === 1) {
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
      if (ownHcp >= 8 && (has4H || has4S) && !has5M && view.legalBids.includes('2C')) {
        return '2C';
      }
      if (ownHcp >= 16 && view.legalBids.includes('6NT')) return '6NT';
      if (ownHcp >= 10) {
        if (preferredFiveMajor) {
          const game = makeStrainBid(4, preferredFiveMajor);
          if (view.legalBids.includes(game)) return game;
        }
        if (view.legalBids.includes('3NT')) return '3NT';
      } else if (ownHcp >= 8) {
        // 8–9 HCP with 5+ card major: natural invitational 3H/3S
        if (preferredFiveMajor) {
          const invite = makeStrainBid(3, preferredFiveMajor);
          if (view.legalBids.includes(invite)) return invite;
        }
        if (view.legalBids.includes('2NT')) return '2NT';
      } else if (preferredFiveMajor) {
        // 0–7 HCP with 5+ card major: natural weak sign-off 2H/2S
        const signOff = makeStrainBid(2, preferredFiveMajor);
        if (view.legalBids.includes(signOff)) return signOff;
      }
      return 'P';
    }

    // Partner opened 2NT (20–21)
    if (pFirst.strain === 'NT' && pFirst.level === 2) {
      if (ownHcp >= 13 && view.legalBids.includes('6NT')) return '6NT';
      if (ownHcp >= 5) {
        if (ownCounts.S >= 5 && view.legalBids.includes('4S')) return '4S';
        if (ownCounts.H >= 5 && view.legalBids.includes('4H')) return '4H';
        if (view.legalBids.includes('3NT')) return '3NT';
      }
      return 'P';
    }

    // Partner opened 1H / 1S (5+ major, 12–21)
    if (pFirst.strain === 'S' || pFirst.strain === 'H') {
      const support = ownCounts[pFirst.strain];
      if (support >= 3) {
        // Add shortness bonus when supporting partner's major
        let shortPts = 0;
        for (const s of SUITS) {
          if (s === pFirst.strain) continue;
          if (ownCounts[s] === 0) shortPts += 3;
          else if (ownCounts[s] === 1) shortPts += 2;
          else if (ownCounts[s] === 2) shortPts += 1;
        }
        const dummyPts = ownHcp + Math.min(3, shortPts);
        if (dummyPts >= 13) {
          const game = makeStrainBid(4, pFirst.strain);
          if (view.legalBids.includes(game)) return game;
        }
        if (dummyPts >= 10) {
          const invite = makeStrainBid(3, pFirst.strain);
          if (view.legalBids.includes(invite)) return invite;
        }
        if (dummyPts >= 6) {
          const raise = makeStrainBid(2, pFirst.strain);
          if (view.legalBids.includes(raise)) return raise;
        }
      }
      // Show 4+ Spades over 1H BEFORE jumping to NT so we never bypass a Spade fit!
      if (
        ownHcp >= 6 &&
        pFirst.strain === 'H' &&
        ownCounts.S >= 4 &&
        view.legalBids.includes('1S')
      ) {
        return '1S';
      }
      if (ownHcp >= 13 && view.legalBids.includes('3NT')) return '3NT';
      if (ownHcp >= 11 && view.legalBids.includes('2NT')) return '2NT';
      if (ownHcp >= 6 && view.legalBids.includes('1NT')) return '1NT';
      return 'P';
    }

    // Partner opened 2C (strong 22+)
    if (pFirst.level === 2 && pFirst.strain === 'C') {
      if (ownHcp >= 8) {
        if (ownCounts.S >= 5 && view.legalBids.includes('2S')) return '2S';
        if (ownCounts.H >= 5 && view.legalBids.includes('2H')) return '2H';
        if (view.legalBids.includes('2NT')) return '2NT';
      }
      if (view.legalBids.includes('2D')) return '2D';
      return 'P';
    }

    // Partner opened 1C / 1D
    if (ownHcp < 6) return 'P';
    if (ownCounts.H >= 4 && ownCounts.H > ownCounts.S && view.legalBids.includes('1H')) {
      return '1H';
    }
    if (ownCounts.S >= 4 && view.legalBids.includes('1S')) {
      return '1S';
    }
    if (ownCounts.H >= 4 && view.legalBids.includes('1H')) {
      return '1H';
    }
    if (ownHcp >= 13 && view.legalBids.includes('3NT')) return '3NT';
    if (ownHcp >= 11 && view.legalBids.includes('2NT')) return '2NT';
    if (view.legalBids.includes('1NT')) return '1NT';
    return 'P';
  }

  // -------------------------------------------------------------------------
  // 4. Opener Rebids, Stayman Answers/Follow-Ups, Responder Continuations & Invites
  // -------------------------------------------------------------------------
  if (myContractBids.length >= 1 && partnerContractBids.length >= 1) {
    const myFirstIdx = view.auction.findIndex(
      (e) => e.seat === seat && isContractBid(e.bid),
    );
    const pFirstIdx = view.auction.findIndex(
      (e) => e.seat === partner && isContractBid(e.bid),
    );
    const iOpened = myFirstIdx !== -1 && (pFirstIdx === -1 || myFirstIdx < pFirstIdx);

    const myFirst = parseContractBid(myContractBids[0]!.bid);
    const pFirst = parseContractBid(partnerContractBids[0]!.bid);
    const pLast = parseContractBid(
      partnerContractBids[partnerContractBids.length - 1]!.bid,
    );
    if (!myFirst?.strain || !pFirst?.strain || !pLast?.strain) return 'P';

    if (myContractBids.length === 1) {
      // Answer partner's Stayman 2C over our 1NT opening
      if (
        iOpened &&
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
        !iOpened &&
        myFirst.level === 2 &&
        myFirst.strain === 'C' &&
        pFirst.level === 1 &&
        pFirst.strain === 'NT'
      ) {
        if (
          (pLast.strain === 'H' || pLast.strain === 'S') &&
          ownCounts[pLast.strain] >= 4
        ) {
          const target: BidLevel = ownHcp >= 16 ? 6 : ownHcp >= 10 ? 4 : 3;
          const call = makeStrainBid(target, pLast.strain);
          if (view.legalBids.includes(call)) return call;
        } else {
          const ntCall: BidCall =
            ownHcp >= 16 ? '6NT' : ownHcp >= 10 ? '3NT' : '2NT';
          if (view.legalBids.includes(ntCall)) return ntCall;
        }
      }

      // Opener rebid after our strong 2C opening (22+ HCP) — never pass artificial 2D!
      if (iOpened && myFirst.level === 2 && myFirst.strain === 'C') {
        if (
          (pLast.strain === 'S' || pLast.strain === 'H') &&
          ownCounts[pLast.strain] >= 3
        ) {
          const target: BidLevel = ownHcp >= 25 ? 6 : 4;
          const call = makeStrainBid(target, pLast.strain);
          if (view.legalBids.includes(call)) return call;
        }
        if (bal && ownCounts.S < 5 && ownCounts.H < 5) {
          if (pLast.strain === 'NT' && ownHcp >= 25 && view.legalBids.includes('6NT')) {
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
        if (bal) {
          if (ownHcp >= 20 && view.legalBids.includes('3NT')) return '3NT';
          if (ownHcp >= 18 && view.legalBids.includes('2NT')) return '2NT';
          if (view.legalBids.includes('1NT')) return '1NT';
        }
        if (ownHcp >= 18 && view.legalBids.includes('2NT')) return '2NT';
        if (view.legalBids.includes('2H')) return '2H';
        if (view.legalBids.includes('1NT')) return '1NT';
      }

      // Opener rebid after 1m -> 1M response (Manual p. 14 exact balanced ranges!)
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
        if (bal) {
          if (ownHcp >= 20 && view.legalBids.includes('3NT')) return '3NT';
          if (ownHcp >= 18 && view.legalBids.includes('2NT')) return '2NT';
          if (view.legalBids.includes('1NT')) return '1NT';
        }
        if (ownCounts[myFirst.strain] >= 6) {
          const rebid = makeStrainBid(2, myFirst.strain);
          if (view.legalBids.includes(rebid)) return rebid;
        }
        if (view.legalBids.includes('1NT')) return '1NT';
      }

      // Responder continuation after our 1M response to opener's 1-level bid
      if (
        !iOpened &&
        myFirst.level === 1 &&
        (myFirst.strain === 'H' || myFirst.strain === 'S') &&
        highest &&
        highest.seat === partner &&
        highest.strain
      ) {
        if (highest.strain === myFirst.strain) {
          if (highest.level === 2) {
            if (ownHcp >= 13) {
              const game = makeStrainBid(4, myFirst.strain);
              if (view.legalBids.includes(game)) return game;
            }
            if (ownHcp >= 10) {
              const inv = makeStrainBid(3, myFirst.strain);
              if (view.legalBids.includes(inv)) return inv;
            }
          } else if (highest.level === 3 && ownHcp >= 9) {
            const game = makeStrainBid(4, myFirst.strain);
            if (view.legalBids.includes(game)) return game;
          }
          return 'P';
        }
        if (highest.strain === 'NT') {
          if (highest.level === 1) {
            if (ownHcp >= 13 && view.legalBids.includes('3NT')) return '3NT';
            if (ownHcp >= 11 && view.legalBids.includes('2NT')) return '2NT';
          } else if (highest.level === 2 && ownHcp >= 7) {
            if (view.legalBids.includes('3NT')) return '3NT';
          }
          return 'P';
        }
        if (highest.strain === 'H' || highest.strain === 'S') {
          if (highest.level === 2) {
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
        if (highest.level === 2 && (highest.strain === 'C' || highest.strain === 'D')) {
          if (ownHcp >= 13 && view.legalBids.includes('3NT')) return '3NT';
          if (ownHcp >= 11 && view.legalBids.includes('2NT')) return '2NT';
          return 'P';
        }
      }
    }

    // Accept partner's game invitations (works on 2nd or 3rd bid, e.g. Stayman 1NT-2C-2H-3H!)
    if (
      highest &&
      highest.seat === partner &&
      partnershipOf(highest.seat) === mySide &&
      highest.strain
    ) {
      const opened1NT = iOpened && myFirst.level === 1 && myFirst.strain === 'NT';
      if (highest.strain === 'NT' && highest.level === 2) {
        const threshold = opened1NT ? 16 : 14;
        if (ownHcp >= threshold && view.legalBids.includes('3NT')) {
          return '3NT';
        }
      }
      if (
        (highest.strain === 'S' || highest.strain === 'H') &&
        highest.level === 3
      ) {
        const threshold = opened1NT ? 16 : 14;
        const direct1NT3MFitAccept =
          opened1NT &&
          myContractBids.length === 1 &&
          ownCounts[highest.strain] >= 3 &&
          ownHcp >= 15;
        if (ownHcp >= threshold || direct1NT3MFitAccept) {
          const game = makeStrainBid(4, highest.strain);
          if (view.legalBids.includes(game)) return game;
        }
      }
      if (
        iOpened &&
        !opened1NT &&
        (highest.strain === 'S' || highest.strain === 'H') &&
        highest.level === 2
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

  if (view.level === 1) {
    chosen = chooseBidLevel1(view);
  } else if (view.level >= 2 && view.level <= 7) {
    if (partnerSheet?.visible && partnerSheet.suits && partnerSheet.hcp != null) {
      chosen = chooseBidWithKnownPartner(
        view,
        partnerSheet.suits,
        partnerSheet.hcp,
      );
    } else {
      chosen = 'P';
    }
  } else if (view.level === 8) {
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
    const combinedHcp =
      partnerSheet?.hcp != null
        ? calculateHcp(view.yourHand) + partnerSheet.hcp
        : 0;
    return selectBestStrain(ownCounts, partnerSuits, combinedHcp, view.level)
      .strain;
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
