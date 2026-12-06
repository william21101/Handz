import {
  BID_STRAIN_ORDER,
  LEVEL_ONLY_BIDS,
  SEATS,
  STRAINS,
  STRAIN_BIDS,
  SUITS,
  type BidCall,
  type BidEntry,
  type BidLevel,
  type Card,
  type Contract,
  type DeclarerRule,
  type GameState,
  type HandzLevel,
  type HighestBid,
  type Seat,
  type Strain,
  type StrainBid,
  type Suit,
} from '../types.js';
import {
  calculateHcp,
  cloneHands,
  dealHands,
  sortHand,
} from './deck.js';
import {
  getBoardVulnerability,
  getLevelConfig,
  isSideVulnerable,
} from './levels.js';

export type AuctionStatus = 'in_progress' | 'all_pass' | 'contract';

const SUIT_TIE_PRIORITY: Record<Suit, number> = {
  S: 4,
  H: 3,
  D: 2,
  C: 1,
};

function nextClockwiseSeat(seat: Seat): Seat {
  const idx = SEATS.indexOf(seat);
  return SEATS[(idx + 1) % 4]!;
}

function isSamePartnership(a: Seat, b: Seat): boolean {
  return (a === 'N' || a === 'S') === (b === 'N' || b === 'S');
}

function countSuitLengths(hand: readonly Card[]): Record<Suit, number> {
  const counts: Record<Suit, number> = { S: 0, H: 0, D: 0, C: 0 };
  for (const card of hand) {
    counts[card.suit] += 1;
  }
  return counts;
}

function calculateLengthPoints(lengths: Record<Suit, number>): number {
  let pts = 0;
  for (const suit of SUITS) {
    if (lengths[suit] > 4) {
      pts += lengths[suit] - 4;
    }
  }
  return pts;
}

function isBalancedSuitCounts(counts: Record<Suit, number>): boolean {
  let doubletons = 0;
  for (const suit of SUITS) {
    if (counts[suit] <= 1) return false;
    if (counts[suit] === 2) doubletons += 1;
  }
  return doubletons <= 1;
}

function mapStrengthToLevel(totalPoints: number, strain: Strain): BidLevel {
  if (strain === 'NT') {
    if (totalPoints >= 37) return 7;
    if (totalPoints >= 33) return 6;
    if (totalPoints >= 32) return 5;
    if (totalPoints >= 30) return 4;
    if (totalPoints >= 25) return 3;
    if (totalPoints >= 21) return 2;
    return 1;
  }

  // Suit contract (Major or Minor)
  if (totalPoints >= 36) return 7;
  if (totalPoints >= 32) return 6;
  if (totalPoints >= 29) return 5;
  if (totalPoints >= 25) return 4;
  if (totalPoints >= 23) return 3;
  if (totalPoints >= 20) return 2;
  return 1;
}

/**
 * Auto-assigns a realistic contract for Quick Play based on combined
 * North + South HCP and length distribution points.
 *
 * - Picks the best 8+ card fit (majors beat minors on tie, S > H > D > C), else 'NT'.
 * - Maps total combined strength to a realistic level 1–7.
 * - Always assigns South as declarer.
 */
export function assignAutoContract(
  north: readonly Card[],
  south: readonly Card[],
): Contract {
  const northCounts = countSuitLengths(north);
  const southCounts = countSuitLengths(south);

  let bestSuit: Suit | null = null;
  let bestLength = 7;

  for (const suit of SUITS) {
    const combined = northCounts[suit] + southCounts[suit];
    if (combined >= 8) {
      if (
        combined > bestLength ||
        (combined === bestLength &&
          bestSuit !== null &&
          SUIT_TIE_PRIORITY[suit] > SUIT_TIE_PRIORITY[bestSuit])
      ) {
        bestLength = combined;
        bestSuit = suit;
      }
    }
  }

  const combinedHcp = calculateHcp(north) + calculateHcp(south);
  const lengthPoints =
    calculateLengthPoints(northCounts) + calculateLengthPoints(southCounts);

  // On balanced 25+ HCP hands with only an 8-card minor fit (no 8+ major fit),
  // prefer 3NT (game in 9 tricks) over a minor contract (game requires 11 tricks).
  const noShortness = SUITS.every(
    (s) => northCounts[s] >= 2 && southCounts[s] >= 2,
  );
  const balancedForNt =
    (isBalancedSuitCounts(northCounts) && isBalancedSuitCounts(southCounts)) ||
    (noShortness &&
      SUITS.every((s) => northCounts[s] + southCounts[s] >= 5));
  const preferNtOverMinor =
    bestSuit !== null &&
    (bestSuit === 'C' || bestSuit === 'D') &&
    bestLength === 8 &&
    combinedHcp >= 25 &&
    balancedForNt;

  const strain: Strain = preferNtOverMinor ? 'NT' : (bestSuit ?? 'NT');

  // Extra fit bonus when holding a 9+ card trump fit
  const fitBonus =
    strain !== 'NT' && bestSuit !== null && bestLength >= 9
      ? bestLength - 8
      : 0;
  const totalPoints = combinedHcp + lengthPoints + fitBonus;
  const level = mapStrengthToLevel(totalPoints, strain);

  return {
    level,
    strain,
    declarer: 'S',
    doubled: 'none',
    vulnerable: false,
  };
}

/**
 * Returns true if the call is a contract bid ('1'..'7' or '1C'..'7NT'),
 * rather than a special call ('P', 'R', 'X', 'XX').
 */
export function isContractBid(call: BidCall): boolean {
  return call !== 'P' && call !== 'R' && call !== 'X' && call !== 'XX';
}

/**
 * Parses a contract bid into its level (1..7) and optional strain ('C'|'D'|'H'|'S'|'NT').
 * Returns null for special calls ('P', 'R', 'X', 'XX').
 */
export function parseContractBid(
  call: BidCall,
): { level: BidLevel; strain?: Strain } | null {
  if (!isContractBid(call)) return null;
  const levelNum = Number(call[0]) as BidLevel;
  if (call.length === 1) {
    return { level: levelNum };
  }
  const strain = call.slice(1) as Strain;
  return { level: levelNum, strain };
}

/**
 * Builds a StrainBid string such as '1H' or '3NT'.
 */
export function makeStrainBid(level: BidLevel, strain: Strain): StrainBid {
  return `${level}${strain}` as StrainBid;
}

/**
 * Numeric rank (0..34) for comparing Level 5–10 strain bids:
 * 1C=0, 1D=1, 1H=2, 1S=3, 1NT=4, 2C=5, ..., 7NT=34.
 */
export function strainBidOrderIndex(level: BidLevel, strain: Strain): number {
  return (level - 1) * 5 + BID_STRAIN_ORDER.indexOf(strain);
}

/**
 * Returns the highest contract bid placed so far (along with its current doubled state),
 * or null if no contract bid has been made yet.
 */
export function getHighestBid(auction: readonly BidEntry[]): HighestBid | null {
  let highest: HighestBid | null = null;
  for (const entry of auction) {
    if (entry.bid === 'P' || entry.bid === 'R') {
      continue;
    }
    if (entry.bid === 'X') {
      if (highest !== null) {
        const prev: HighestBid = highest;
        highest = { ...prev, doubled: 'X', doubledBy: entry.seat };
      }
      continue;
    }
    if (entry.bid === 'XX') {
      if (highest !== null) {
        const prev: HighestBid = highest;
        highest = { ...prev, doubled: 'XX', doubledBy: entry.seat };
      }
      continue;
    }
    const parsed = parseContractBid(entry.bid);
    if (parsed) {
      highest = {
        seat: entry.seat,
        level: parsed.level,
        strain: parsed.strain,
        doubled: 'none',
      };
    }
  }
  return highest;
}

/**
 * Classifies the auction state:
 * - 'all_pass': 4 initial passes with no non-pass call, OR 3 consecutive passes
 *   after a Reveal ('R') with no contract bid placed
 * - 'contract': 3 consecutive passes following any non-pass call when a contract bid exists
 * - 'in_progress': auction still active
 */
export function getAuctionStatus(auction: readonly BidEntry[]): AuctionStatus {
  if (auction.length < 4) {
    return 'in_progress';
  }

  let lastNonPassIndex = -1;
  let hasContractBid = false;

  for (let i = 0; i < auction.length; i++) {
    const entry = auction[i]!;
    if (entry.bid !== 'P') {
      lastNonPassIndex = i;
      if (isContractBid(entry.bid)) {
        hasContractBid = true;
      }
    }
  }

  if (lastNonPassIndex === -1) {
    return auction.length >= 4 ? 'all_pass' : 'in_progress';
  }

  const trailingPasses = auction.length - 1 - lastNonPassIndex;
  if (trailingPasses < 3) {
    return 'in_progress';
  }

  return hasContractBid ? 'contract' : 'all_pass';
}

/**
 * Returns true when the auction has ended.
 */
export function isAuctionComplete(auction: readonly BidEntry[]): boolean {
  return getAuctionStatus(auction) !== 'in_progress';
}

/**
 * Returns all legal calls for the current auction state and Handz level.
 */
export function getLegalBids(
  auction: readonly BidEntry[],
  level: HandzLevel = 1,
  seat?: Seat,
  revealedSeats: readonly Seat[] = [],
): BidCall[] {
  if (isAuctionComplete(auction)) {
    return [];
  }

  const config = getLevelConfig(level);
  if (config.auctionKind === 'none') {
    return [];
  }
  const highest = getHighestBid(auction);
  const legal: BidCall[] = ['P'];

  // Level 9: Reveal option (once per seat during the auction)
  if (
    config.factSheetMode === 'reveal_action' &&
    seat !== undefined &&
    !revealedSeats.includes(seat)
  ) {
    legal.push('R');
  }

  // Level 6+: Double / Redouble
  if (config.allowDoubleRedouble && highest && seat !== undefined) {
    if (highest.doubled === 'none' && !isSamePartnership(seat, highest.seat)) {
      legal.push('X');
    } else if (
      highest.doubled === 'X' &&
      highest.doubledBy !== undefined &&
      !isSamePartnership(seat, highest.doubledBy)
    ) {
      legal.push('XX');
    }
  }

  // Contract bids
  if (config.auctionKind === 'level_only') {
    const minLevel = highest ? highest.level + 1 : 1;
    for (const lvlBid of LEVEL_ONLY_BIDS) {
      if (Number(lvlBid) >= minLevel) {
        legal.push(lvlBid);
      }
    }
  } else {
    const minRank =
      highest && highest.strain
        ? strainBidOrderIndex(highest.level, highest.strain) + 1
        : 0;
    for (const strainBid of STRAIN_BIDS) {
      const parsed = parseContractBid(strainBid)!;
      if (strainBidOrderIndex(parsed.level, parsed.strain!) >= minRank) {
        legal.push(strainBid);
      }
    }
  }

  return legal;
}

/**
 * Determines declarer for a completed Level 5–10 auction:
 * - 'final_bidder' (Levels 5–8): the seat that made the final contract bid
 * - 'first_strain_bidder' (Levels 9–10): the first partner on the declaring side
 *   who bid the final strain (standard bridge rule)
 */
export function resolveDeclarer(
  auction: readonly BidEntry[],
  highest: HighestBid,
  declarerRule: DeclarerRule,
): Seat {
  if (declarerRule === 'final_bidder' || !highest.strain) {
    return highest.seat;
  }

  for (const entry of auction) {
    if (!isSamePartnership(entry.seat, highest.seat)) continue;
    const parsed = parseContractBid(entry.bid);
    if (parsed?.strain === highest.strain) {
      return entry.seat;
    }
  }

  return highest.seat;
}

/**
 * Applies a call during the 'bidding' phase.
 * - On 'R' (Level 9): reveals seat's fact sheet and passes turn clockwise.
 * - On passed-out auction: cleanly redeals with dealNumber + 1 and rotated dealer.
 * - On completed contract:
 *   - Levels 2–4: enters 'choose_strain' with highest bidder's turn.
 *   - Levels 5–10: resolves declarer, locks contract, sorts hands, and enters 'playing'.
 */
export function applyBid(
  state: GameState,
  seat: Seat,
  bid: BidCall,
): GameState {
  if (state.phase !== 'bidding') {
    throw new Error(`Cannot place a bid during phase "${state.phase}"`);
  }

  if (seat !== state.currentTurn) {
    throw new Error(
      `It is ${state.currentTurn}'s turn to bid, not ${seat}'s`,
    );
  }

  const legalBids = getLegalBids(
    state.auction,
    state.level,
    seat,
    state.revealedSeats,
  );
  if (!legalBids.includes(bid)) {
    throw new Error(`Illegal bid "${String(bid)}"`);
  }

  const config = getLevelConfig(state.level);
  const nextAuction: BidEntry[] = [...state.auction, { seat, bid }];
  const nextHighestBid = getHighestBid(nextAuction);
  const nextRevealedSeats =
    bid === 'R' && !state.revealedSeats.includes(seat)
      ? [...state.revealedSeats, seat]
      : [...state.revealedSeats];

  const status = getAuctionStatus(nextAuction);

  if (status === 'all_pass') {
    const nextDealer = nextClockwiseSeat(state.dealer);
    const nextDealNumber = state.dealNumber + 1;
    const nextSeed = ((Math.trunc(state.seed) + 7919) & 0x7fffffff) || 1;
    const dealt = dealHands({ seed: nextSeed });
    const nextVulnerability = config.hasVulnerability
      ? getBoardVulnerability(nextDealNumber)
      : 'none';

    return {
      mode: state.mode,
      level: state.level,
      vulnerability: nextVulnerability,
      phase: 'bidding',
      dealNumber: nextDealNumber,
      seed: dealt.seed,
      dealer: nextDealer,
      hands: cloneHands(dealt.hands),
      initialHands: cloneHands(dealt.hands),
      auction: [],
      highestBid: null,
      revealedSeats: [],
      contract: null,
      currentTurn: nextDealer,
      currentTrick: [],
      completedTricks: [],
      dummyRevealed: false,
      nsTricks: 0,
      ewTricks: 0,
      score: null,
    };
  }

  if (status === 'contract') {
    if (!nextHighestBid) {
      throw new Error('Auction completed with contract but highestBid is null');
    }

    if (config.auctionKind === 'level_only') {
      return {
        ...state,
        hands: cloneHands(state.hands),
        initialHands: cloneHands(state.initialHands),
        auction: nextAuction,
        highestBid: { ...nextHighestBid },
        revealedSeats: nextRevealedSeats,
        phase: 'choose_strain',
        currentTurn: nextHighestBid.seat,
      };
    }

    // Level 5–10: strain is already determined by the winning bid
    const strain = nextHighestBid.strain!;
    const declarer = resolveDeclarer(
      nextAuction,
      nextHighestBid,
      config.declarerRule,
    );
    const declarerSide = declarer === 'N' || declarer === 'S' ? 'NS' : 'EW';
    const contract: Contract = {
      level: nextHighestBid.level,
      strain,
      declarer,
      doubled: nextHighestBid.doubled,
      vulnerable:
        config.hasVulnerability &&
        isSideVulnerable(state.vulnerability, declarerSide),
    };

    const sortedHands: Record<Seat, Card[]> = {
      N: sortHand(state.hands.N, strain),
      E: sortHand(state.hands.E, strain),
      S: sortHand(state.hands.S, strain),
      W: sortHand(state.hands.W, strain),
    };

    const sortedInitialHands: Record<Seat, Card[]> = {
      N: sortHand(state.initialHands.N, strain),
      E: sortHand(state.initialHands.E, strain),
      S: sortHand(state.initialHands.S, strain),
      W: sortHand(state.initialHands.W, strain),
    };

    return {
      ...state,
      hands: sortedHands,
      initialHands: sortedInitialHands,
      auction: nextAuction,
      highestBid: { ...nextHighestBid },
      revealedSeats: nextRevealedSeats,
      contract,
      phase: 'playing',
      currentTurn: nextClockwiseSeat(declarer),
      currentTrick: [],
      completedTricks: [],
      dummyRevealed: false,
      nsTricks: 0,
      ewTricks: 0,
      score: null,
    };
  }

  return {
    ...state,
    hands: cloneHands(state.hands),
    initialHands: cloneHands(state.initialHands),
    auction: nextAuction,
    highestBid: nextHighestBid ? { ...nextHighestBid } : null,
    revealedSeats: nextRevealedSeats,
    currentTurn: nextClockwiseSeat(seat),
  };
}

/**
 * Locks the trump strain (or NT) after a Level 2–4 auction is won,
 * re-sorts hands with the chosen trump on the left, and begins trick play
 * with the opening lead from the player to the left of declarer.
 */
export function applyChooseStrain(
  state: GameState,
  seat: Seat,
  strain: Strain,
): GameState {
  if (state.phase !== 'choose_strain') {
    throw new Error(`Cannot choose strain during phase "${state.phase}"`);
  }

  if (!state.highestBid) {
    throw new Error('Cannot choose strain without a winning bid');
  }

  if (seat !== state.highestBid.seat) {
    throw new Error(
      `Only the auction winner (${state.highestBid.seat}) can choose strain, not ${seat}`,
    );
  }

  if (!STRAINS.includes(strain)) {
    throw new Error(`Invalid strain "${String(strain)}"`);
  }

  const config = getLevelConfig(state.level);
  const declarerSide = seat === 'N' || seat === 'S' ? 'NS' : 'EW';

  const contract: Contract = {
    level: state.highestBid.level,
    strain,
    declarer: seat,
    doubled: state.highestBid.doubled,
    vulnerable:
      config.hasVulnerability &&
      isSideVulnerable(state.vulnerability, declarerSide),
  };

  const sortedHands: Record<Seat, Card[]> = {
    N: sortHand(state.hands.N, strain),
    E: sortHand(state.hands.E, strain),
    S: sortHand(state.hands.S, strain),
    W: sortHand(state.hands.W, strain),
  };

  const sortedInitialHands: Record<Seat, Card[]> = {
    N: sortHand(state.initialHands.N, strain),
    E: sortHand(state.initialHands.E, strain),
    S: sortHand(state.initialHands.S, strain),
    W: sortHand(state.initialHands.W, strain),
  };

  return {
    ...state,
    hands: sortedHands,
    initialHands: sortedInitialHands,
    auction: state.auction.map((entry) => ({ ...entry })),
    highestBid: { ...state.highestBid },
    revealedSeats: [...state.revealedSeats],
    contract,
    phase: 'playing',
    currentTurn: nextClockwiseSeat(seat),
    currentTrick: [],
    completedTricks: [],
    dummyRevealed: false,
    nsTricks: 0,
    ewTricks: 0,
    score: null,
  };
}
