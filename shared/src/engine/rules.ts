import {
  SEATS,
  SUITS,
  type Card,
  type CompletedTrick,
  type Contract,
  type FactSheetEntry,
  type GameMode,
  type GameState,
  type HandzLevel,
  type Partnership,
  type SanitizedGameView,
  type Seat,
  type SeatInfo,
  type Strain,
  type Suit,
  type TrickPlay,
} from '../types.js';
import { assignAutoContract, getLegalBids } from './auction.js';
import {
  calculateHcp,
  cardEquals,
  cloneHands,
  dealHands,
  sortHand,
} from './deck.js';
import {
  getBoardVulnerability,
  getLevelConfig,
  isSideVulnerable,
} from './levels.js';
import { scoreHand } from './scoring.js';

export const SEAT_ORDER: readonly Seat[] = SEATS;

export interface CreateGameOptions {
  mode: GameMode;
  level?: HandzLevel;
  dealer?: Seat;
  dealNumber?: number;
  seed?: number;
  hands?: Record<Seat, Card[]>;
  contract?: Contract;
}

/**
 * Returns the next seat clockwise (N -> E -> S -> W -> N).
 */
export function nextSeat(seat: Seat): Seat {
  const idx = SEAT_ORDER.indexOf(seat);
  return SEAT_ORDER[(idx + 1) % 4]!;
}

/**
 * Returns the partner across the table (N <-> S, E <-> W).
 */
export function partnerOf(seat: Seat): Seat {
  const idx = SEAT_ORDER.indexOf(seat);
  return SEAT_ORDER[(idx + 2) % 4]!;
}

/**
 * Returns the dummy seat (partner of declarer).
 */
export function dummyOf(declarer: Seat): Seat {
  return partnerOf(declarer);
}

/**
 * Returns the partnership ('NS' or 'EW') for a seat.
 */
export function partnershipOf(seat: Seat): Partnership {
  return seat === 'N' || seat === 'S' ? 'NS' : 'EW';
}

/**
 * Returns true if the seat belongs to the North-South partnership.
 */
export function isNs(seat: Seat): boolean {
  return seat === 'N' || seat === 'S';
}

/**
 * When a bot wins the auction while partnered with a human player,
 * transfers declarer play to the human partner at the start of play
 * so the human plays both hands instead of sitting idle as dummy.
 */
export function transferBotDeclarerToHuman(
  state: GameState,
  seats: Record<Seat, Pick<SeatInfo, 'type'>>,
): GameState {
  if (
    state.phase !== 'playing' ||
    !state.contract ||
    state.completedTricks.length > 0 ||
    state.currentTrick.length > 0
  ) {
    return state;
  }

  const declarer = state.contract.declarer;
  const partner = partnerOf(declarer);
  if (seats[declarer].type === 'bot' && seats[partner].type === 'human') {
    return {
      ...state,
      contract: {
        ...state.contract,
        declarer: partner,
      },
      currentTurn: nextSeat(partner),
    };
  }

  return state;
}

/**
 * Returns which seat controls actions for `seat`.
 * During play, declarer controls both their own hand and dummy's hand.
 */
export function controllerOf(seat: Seat, contract: Contract | null): Seat {
  if (contract !== null && seat === dummyOf(contract.declarer)) {
    return contract.declarer;
  }
  return seat;
}

function countSuits(hand: readonly Card[]): Record<Suit, number> {
  const counts: Record<Suit, number> = { S: 0, H: 0, D: 0, C: 0 };
  for (const card of hand) {
    counts[card.suit] += 1;
  }
  return counts;
}

/**
 * Initializes a new GameState in either 'quick' or 'bidding' (Handz Levels 1–10) mode.
 */
export function createGame(options: CreateGameOptions): GameState {
  const dealer = options.dealer ?? 'S';
  const dealNumber = options.dealNumber ?? 1;
  const level: HandzLevel =
    options.level ?? (options.mode === 'quick' ? 4 : 1);
  const config = getLevelConfig(level);
  const skipAuction = options.mode === 'quick' || config.auctionKind === 'none';
  const vulnerability = config.hasVulnerability
    ? getBoardVulnerability(dealNumber)
    : 'none';

  let baseHands: Record<Seat, Card[]>;
  let seed: number;

  if (options.hands) {
    baseHands = {
      N: sortHand(options.hands.N),
      E: sortHand(options.hands.E),
      S: sortHand(options.hands.S),
      W: sortHand(options.hands.W),
    };
    seed = options.seed !== undefined ? Math.trunc(options.seed) : 1;
  } else if (skipAuction) {
    const dealt = dealHands({ minNsHcp: 17, seed: options.seed });
    baseHands = dealt.hands;
    seed = dealt.seed;
  } else {
    const dealt = dealHands({ seed: options.seed });
    baseHands = dealt.hands;
    seed = dealt.seed;
  }

  if (skipAuction) {
    const baseContract =
      options.contract ?? assignAutoContract(baseHands.N, baseHands.S);
    const contract: Contract = {
      ...baseContract,
      doubled: options.contract?.doubled ?? 'none',
      vulnerable:
        options.contract?.vulnerable ??
        (config.hasVulnerability &&
          isSideVulnerable(vulnerability, partnershipOf(baseContract.declarer))),
    };
    const sortedHands: Record<Seat, Card[]> = {
      N: sortHand(baseHands.N, contract.strain),
      E: sortHand(baseHands.E, contract.strain),
      S: sortHand(baseHands.S, contract.strain),
      W: sortHand(baseHands.W, contract.strain),
    };

    return {
      mode: options.mode,
      level,
      vulnerability,
      phase: 'playing',
      dealNumber,
      seed,
      dealer,
      hands: cloneHands(sortedHands),
      initialHands: cloneHands(sortedHands),
      auction: [],
      highestBid: null,
      revealedSeats: [],
      contract,
      currentTurn: nextSeat(contract.declarer),
      currentTrick: [],
      completedTricks: [],
      dummyRevealed: false,
      nsTricks: 0,
      ewTricks: 0,
      score: null,
    };
  }

  return {
    mode: 'bidding',
    level,
    vulnerability,
    phase: 'bidding',
    dealNumber,
    seed,
    dealer,
    hands: cloneHands(baseHands),
    initialHands: cloneHands(baseHands),
    auction: [],
    highestBid: null,
    revealedSeats: [],
    contract: null,
    currentTurn: dealer,
    currentTrick: [],
    completedTricks: [],
    dummyRevealed: false,
    nsTricks: 0,
    ewTricks: 0,
    score: null,
  };
}

/**
 * Restarts the exact same deal (initialHands, seed, mode, level, dealer, dealNumber).
 * Preserves the assigned contract on play-only deals (Quick Play / Level 1).
 */
export function replayGame(state: GameState): GameState {
  const skipAuction =
    state.mode === 'quick' || getLevelConfig(state.level).auctionKind === 'none';
  return createGame({
    mode: state.mode,
    level: state.level,
    dealer: state.dealer,
    dealNumber: state.dealNumber,
    seed: state.seed,
    hands: cloneHands(state.initialHands),
    contract:
      skipAuction && state.contract ? { ...state.contract } : undefined,
  });
}

/**
 * Returns all cards in `hand` that are legal to play to `currentTrick`.
 * Must follow lead suit if held; otherwise any card in hand is legal.
 */
export function getLegalCards(
  hand: readonly Card[],
  currentTrick: readonly TrickPlay[],
): Card[] {
  if (hand.length === 0) {
    return [];
  }

  if (currentTrick.length === 0) {
    return hand.map((c) => ({ suit: c.suit, rank: c.rank }));
  }

  const leadSuit = currentTrick[0]!.card.suit;
  const following = hand.filter((c) => c.suit === leadSuit);
  const pool = following.length > 0 ? following : hand;
  return pool.map((c) => ({ suit: c.suit, rank: c.rank }));
}

/**
 * Computes the winning seat of a trick (partial or complete).
 * Trump strictly outranks non-trump; otherwise highest rank in lead suit wins;
 * off-suit non-trump discards never win.
 */
export function determineTrickWinner(
  plays: readonly TrickPlay[],
  strain: Strain,
): Seat {
  if (plays.length === 0) {
    throw new Error('Cannot determine winner of an empty trick');
  }

  const leadSuit = plays[0]!.card.suit;
  const trumpSuit: Suit | null = strain === 'NT' ? null : strain;

  let bestPlay = plays[0]!;
  let bestStrength = -1;

  for (const play of plays) {
    let strength = 0;
    if (trumpSuit !== null && play.card.suit === trumpSuit) {
      strength = 100 + play.card.rank;
    } else if (play.card.suit === leadSuit) {
      strength = play.card.rank;
    }

    if (strength > bestStrength) {
      bestStrength = strength;
      bestPlay = play;
    }
  }

  return bestPlay.seat;
}

/**
 * Applies a card play from `actorSeat` for `state.currentTurn`.
 * Validates phase, controller authorization (declarer controls both declarer & dummy),
 * card ownership, and follow-suit legality.
 */
export function applyPlayCard(
  state: GameState,
  actorSeat: Seat,
  card: Card,
): GameState {
  if (state.phase !== 'playing') {
    throw new Error(`Cannot play a card during phase "${state.phase}"`);
  }

  if (!state.contract) {
    throw new Error('Cannot play a card without an active contract');
  }

  const expectedController = controllerOf(state.currentTurn, state.contract);
  if (actorSeat !== expectedController) {
    throw new Error(
      `Seat ${actorSeat} cannot play for ${state.currentTurn}; expected controller ${expectedController}`,
    );
  }

  const activeSeat = state.currentTurn;
  const activeHand = state.hands[activeSeat];

  const cardIndex = activeHand.findIndex((c) => cardEquals(c, card));
  if (cardIndex === -1) {
    throw new Error(
      `Card ${card.suit}-${card.rank} is not in ${activeSeat}'s hand`,
    );
  }

  const legalCards = getLegalCards(activeHand, state.currentTrick);
  const isLegal = legalCards.some((c) => cardEquals(c, card));
  if (!isLegal) {
    const leadSuit = state.currentTrick[0]?.card.suit ?? '?';
    throw new Error(
      `Illegal card ${card.suit}-${card.rank}: must follow suit ${leadSuit}`,
    );
  }

  const nextHands = cloneHands(state.hands);
  nextHands[activeSeat].splice(cardIndex, 1);

  const nextTrick: TrickPlay[] = [
    ...state.currentTrick.map((p) => ({
      seat: p.seat,
      card: { suit: p.card.suit, rank: p.card.rank },
    })),
    { seat: activeSeat, card: { suit: card.suit, rank: card.rank } },
  ];

  // Dummy is revealed immediately after the opening lead (very first card of the deal)
  const dummyRevealed = true;

  if (nextTrick.length < 4) {
    return {
      ...state,
      hands: nextHands,
      initialHands: cloneHands(state.initialHands),
      auction: state.auction.map((e) => ({ ...e })),
      highestBid: state.highestBid ? { ...state.highestBid } : null,
      revealedSeats: [...state.revealedSeats],
      contract: { ...state.contract },
      currentTurn: nextSeat(activeSeat),
      currentTrick: nextTrick,
      completedTricks: state.completedTricks.map((t) => ({
        ...t,
        plays: t.plays.map((p) => ({
          seat: p.seat,
          card: { suit: p.card.suit, rank: p.card.rank },
        })),
      })),
      dummyRevealed,
    };
  }

  const winner = determineTrickWinner(nextTrick, state.contract.strain);
  const completedTrick: CompletedTrick = {
    index: state.completedTricks.length,
    leader: nextTrick[0]!.seat,
    plays: nextTrick,
    winner,
  };

  const completedTricks: CompletedTrick[] = [
    ...state.completedTricks.map((t) => ({
      ...t,
      plays: t.plays.map((p) => ({
        seat: p.seat,
        card: { suit: p.card.suit, rank: p.card.rank },
      })),
    })),
    completedTrick,
  ];

  const nsTricks = state.nsTricks + (isNs(winner) ? 1 : 0);
  const ewTricks = state.ewTricks + (isNs(winner) ? 0 : 1);

  const allHandsEmpty = SEAT_ORDER.every((s) => nextHands[s].length === 0);
  const dealFinished = completedTricks.length === 13 || allHandsEmpty;

  const score = dealFinished
    ? scoreHand(state.contract, nsTricks, ewTricks, {
        level: state.level,
        vulnerability: state.vulnerability,
      })
    : null;

  return {
    ...state,
    phase: dealFinished ? 'scored' : 'playing',
    hands: nextHands,
    initialHands: cloneHands(state.initialHands),
    auction: state.auction.map((e) => ({ ...e })),
    highestBid: state.highestBid ? { ...state.highestBid } : null,
    revealedSeats: [...state.revealedSeats],
    contract: { ...state.contract },
    currentTurn: winner,
    currentTrick: [],
    completedTricks,
    dummyRevealed,
    nsTricks,
    ewTricks,
    score,
  };
}

// ============================================================================
// Deterministic Claim Remaining Tricks (Zero-Leak Worst-Case Verifier)
// ============================================================================

interface ClaimStep {
  leaderSeat: Seat;
  leadCard: Card;
  partnerSeat: Seat;
  partnerCard: Card;
}

interface DeclarerLeadClaimPlan {
  kind: 'declarer_lead';
  steps: ClaimStep[];
}

interface OpponentLeadClaimPlan {
  kind: 'opponent_lead';
  byLeadSuit: Partial<
    Record<
      Suit,
      {
        declarerCard: Card;
        dummyCard: Card;
        steps: ClaimStep[];
      }
    >
  >;
}

type ClaimPlan = DeclarerLeadClaimPlan | OpponentLeadClaimPlan;

const CLAIM_SEARCH_NODE_LIMIT = 500;

function maxRank(ranks: readonly number[]): number {
  return ranks.length > 0 ? ranks[0]! : 0;
}

function dropLowestRank(
  oppRanks: Record<Suit, number[]>,
  suit: Suit,
): Record<Suit, number[]> {
  if (oppRanks[suit].length === 0) return oppRanks;
  return {
    S: suit === 'S' ? oppRanks.S.slice(0, -1) : oppRanks.S,
    H: suit === 'H' ? oppRanks.H.slice(0, -1) : oppRanks.H,
    D: suit === 'D' ? oppRanks.D.slice(0, -1) : oppRanks.D,
    C: suit === 'C' ? oppRanks.C.slice(0, -1) : oppRanks.C,
  };
}

function removeCardFromHand(hand: readonly Card[], card: Card): Card[] {
  const idx = hand.findIndex((c) => cardEquals(c, card));
  if (idx === -1) return [...hand];
  return [...hand.slice(0, idx), ...hand.slice(idx + 1)];
}

function claimCardStrength(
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

function evaluateGuaranteedPair(
  leadCard: Card,
  partnerCard: Card,
  leader: 'declarer' | 'dummy',
  trumpSuit: Suit | null,
  oppRanks: Record<Suit, number[]>,
): {
  winnerSide: 'declarer' | 'dummy';
  nextOppRanks: Record<Suit, number[]>;
} | null {
  const leadSuit = leadCard.suit;
  const leadStr = claimCardStrength(leadCard, leadSuit, trumpSuit);
  const partnerStr = claimCardStrength(partnerCard, leadSuit, trumpSuit);
  const leaderWins = leadStr >= partnerStr;
  const winCard = leaderWins ? leadCard : partnerCard;
  const winnerSide: 'declarer' | 'dummy' = leaderWins
    ? leader
    : leader === 'declarer'
      ? 'dummy'
      : 'declarer';

  const oppTrumpsRemain = trumpSuit !== null && oppRanks[trumpSuit].length > 0;

  if (trumpSuit !== null && winCard.suit === trumpSuit) {
    // Winning with trump: must strictly beat every remaining opponent trump
    if (winCard.rank <= maxRank(oppRanks[trumpSuit])) {
      return null;
    }
    // Leading trump pulls at least 1 opponent trump; ruffing pulls at least 1 in leadSuit
    return {
      winnerSide,
      nextOppRanks: dropLowestRank(oppRanks, leadSuit),
    };
  }

  // Non-trump win: unsafe if opponents could still hold a trump to ruff
  if (oppTrumpsRemain) {
    return null;
  }

  // Must strictly beat every remaining opponent card in leadSuit
  if (winCard.rank <= maxRank(oppRanks[leadSuit])) {
    return null;
  }

  return {
    winnerSide,
    nextOppRanks: dropLowestRank(oppRanks, leadSuit),
  };
}

function buildDiscardCandidates(
  hand: readonly Card[],
  trumpSuit: Suit | null,
  oppRanks: Record<Suit, number[]>,
): Card[] {
  const candidates: Array<{ card: Card; priority: number }> = [];
  for (const suit of SUITS) {
    const inSuit = hand
      .filter((c) => c.suit === suit)
      .sort((a, b) => a.rank - b.rank);
    if (inSuit.length === 0) continue;
    const lowest = inSuit[0]!;
    const highest = inSuit[inSuit.length - 1]!;
    let priority = 0;
    if (suit === trumpSuit) {
      priority -= 100;
    } else if (highest.rank <= maxRank(oppRanks[suit])) {
      // Pure loser suit — ideal to pitch first
      priority += 60;
    } else if (lowest.rank <= maxRank(oppRanks[suit])) {
      priority += 25;
    }
    priority += 15 - lowest.rank;
    candidates.push({ card: lowest, priority });
  }
  candidates.sort((a, b) => b.priority - a.priority);
  return candidates.map((c) => c.card);
}

function searchClaimLine(
  declarer: Seat,
  dummy: Seat,
  trumpSuit: Suit | null,
  declarerHand: readonly Card[],
  dummyHand: readonly Card[],
  leader: 'declarer' | 'dummy',
  oppRanks: Record<Suit, number[]>,
  budget: { nodes: number },
): ClaimStep[] | null {
  if (declarerHand.length === 0 && dummyHand.length === 0) {
    return [];
  }
  if (budget.nodes <= 0) {
    return null;
  }
  budget.nodes -= 1;

  const leaderHand = leader === 'declarer' ? declarerHand : dummyHand;
  const partnerHand = leader === 'declarer' ? dummyHand : declarerHand;
  const leaderSeat = leader === 'declarer' ? declarer : dummy;
  const partnerSeat = leader === 'declarer' ? dummy : declarer;
  const oppTrumpsRemain = trumpSuit !== null && oppRanks[trumpSuit].length > 0;

  interface CandidateMove {
    leadCard: Card;
    partnerCard: Card;
    winnerSide: 'declarer' | 'dummy';
    nextOppRanks: Record<Suit, number[]>;
    priority: number;
  }

  const moves: CandidateMove[] = [];
  const seenPairs = new Set<string>();

  const tryAdd = (
    leadCard: Card,
    partnerCard: Card,
    basePriority: number,
  ): void => {
    const key = `${leadCard.suit}${leadCard.rank}|${partnerCard.suit}${partnerCard.rank}`;
    if (seenPairs.has(key)) return;
    seenPairs.add(key);

    const evalRes = evaluateGuaranteedPair(
      leadCard,
      partnerCard,
      leader,
      trumpSuit,
      oppRanks,
    );
    if (!evalRes) return;

    let priority = basePriority;
    if (oppTrumpsRemain && trumpSuit !== null && leadCard.suit === trumpSuit) {
      priority += 120;
    }
    if (evalRes.winnerSide === leader) {
      priority += 20;
    }
    moves.push({
      leadCard,
      partnerCard,
      winnerSide: evalRes.winnerSide,
      nextOppRanks: evalRes.nextOppRanks,
      priority,
    });
  };

  for (const suit of SUITS) {
    const lCards = leaderHand
      .filter((c) => c.suit === suit)
      .sort((a, b) => b.rank - a.rank);
    if (lCards.length === 0) continue;

    const pCards = partnerHand
      .filter((c) => c.suit === suit)
      .sort((a, b) => b.rank - a.rank);

    if (pCards.length > 0) {
      // Option A: leader plays highest, partner follows lowest (keeps lead or unblocks)
      tryAdd(lCards[0]!, pCards[pCards.length - 1]!, 40);
      // Option B: leader plays lowest, partner overtakes with highest (transfers lead)
      if (pCards[0]!.rank > lCards[lCards.length - 1]!.rank) {
        tryAdd(lCards[lCards.length - 1]!, pCards[0]!, 30);
      }
    } else {
      // Partner is void in leadSuit
      // Option A: leader cashes high card, partner discards a loser
      const discards = buildDiscardCandidates(partnerHand, trumpSuit, oppRanks);
      for (let i = 0; i < discards.length; i++) {
        tryAdd(lCards[0]!, discards[i]!, 45 - i * 5);
      }
      // Option B: partner ruffs with lowest winning trump
      if (trumpSuit !== null && suit !== trumpSuit) {
        const oppMaxTrump = maxRank(oppRanks[trumpSuit]);
        const winTrumps = partnerHand
          .filter((c) => c.suit === trumpSuit && c.rank > oppMaxTrump)
          .sort((a, b) => a.rank - b.rank);
        if (winTrumps.length > 0) {
          tryAdd(lCards[lCards.length - 1]!, winTrumps[0]!, 35);
        }
      }
    }
  }

  moves.sort((a, b) => b.priority - a.priority);

  for (const move of moves) {
    const nextDeclarerHand =
      leader === 'declarer'
        ? removeCardFromHand(declarerHand, move.leadCard)
        : removeCardFromHand(declarerHand, move.partnerCard);
    const nextDummyHand =
      leader === 'declarer'
        ? removeCardFromHand(dummyHand, move.partnerCard)
        : removeCardFromHand(dummyHand, move.leadCard);

    const tail = searchClaimLine(
      declarer,
      dummy,
      trumpSuit,
      nextDeclarerHand,
      nextDummyHand,
      move.winnerSide,
      move.nextOppRanks,
      budget,
    );
    if (tail !== null) {
      return [
        {
          leaderSeat,
          leadCard: move.leadCard,
          partnerSeat,
          partnerCard: move.partnerCard,
        },
        ...tail,
      ];
    }
  }

  return null;
}

function buildFollowOrDiscardResponses(
  hand: readonly Card[],
  leadSuit: Suit,
  trumpSuit: Suit | null,
  oppRanks: Record<Suit, number[]>,
): Card[] {
  const following = hand
    .filter((c) => c.suit === leadSuit)
    .sort((a, b) => b.rank - a.rank);
  if (following.length > 0) {
    if (following.length === 1) return [following[0]!];
    return [following[0]!, following[following.length - 1]!];
  }

  const options: Card[] = [];
  if (trumpSuit !== null) {
    const oppMaxTrump = maxRank(oppRanks[trumpSuit]);
    const winTrumps = hand
      .filter((c) => c.suit === trumpSuit && c.rank > oppMaxTrump)
      .sort((a, b) => a.rank - b.rank);
    if (winTrumps.length > 0) {
      options.push(winTrumps[0]!);
    }
  }
  const discards = buildDiscardCandidates(hand, trumpSuit, oppRanks);
  for (const d of discards) {
    if (!options.some((c) => cardEquals(c, d))) {
      options.push(d);
    }
  }
  return options;
}

function findClaimPlan(state: GameState, actorSeat: Seat): ClaimPlan | null {
  if (
    state.phase !== 'playing' ||
    state.contract === null ||
    state.currentTrick.length !== 0 ||
    !state.dummyRevealed ||
    actorSeat !== state.contract.declarer
  ) {
    return null;
  }

  const declarer = state.contract.declarer;
  const dummy = dummyOf(declarer);
  const declarerHand = state.hands[declarer];
  const dummyHand = state.hands[dummy];

  if (declarerHand.length < 2 || dummyHand.length !== declarerHand.length) {
    return null;
  }

  const oppLeft = nextSeat(declarer);
  const oppRight = partnerOf(oppLeft);
  if (
    state.hands[oppLeft].length !== declarerHand.length ||
    state.hands[oppRight].length !== declarerHand.length
  ) {
    return null;
  }

  const trumpSuit: Suit | null =
    state.contract.strain === 'NT' ? null : state.contract.strain;

  // Build combined opponent rank pool (zero-leak: never inspects which opponent holds which card!)
  const oppRanks: Record<Suit, number[]> = { S: [], H: [], D: [], C: [] };
  for (const c of state.hands[oppLeft]) oppRanks[c.suit].push(c.rank);
  for (const c of state.hands[oppRight]) oppRanks[c.suit].push(c.rank);
  for (const suit of SUITS) {
    oppRanks[suit].sort((a, b) => b - a);
  }

  if (state.currentTurn === declarer || state.currentTurn === dummy) {
    const leader: 'declarer' | 'dummy' =
      state.currentTurn === declarer ? 'declarer' : 'dummy';
    const budget = { nodes: CLAIM_SEARCH_NODE_LIMIT };
    const steps = searchClaimLine(
      declarer,
      dummy,
      trumpSuit,
      declarerHand,
      dummyHand,
      leader,
      oppRanks,
      budget,
    );
    return steps ? { kind: 'declarer_lead', steps } : null;
  }

  // Opponent is on lead: declarer's side must provably win Trick 1 AND all remaining tricks
  // against EVERY suit present in the combined opponent pool (zero-leak!).
  const oppSuits = SUITS.filter((s) => oppRanks[s].length > 0);
  if (oppSuits.length === 0) return null;

  const byLeadSuit: OpponentLeadClaimPlan['byLeadSuit'] = {};
  const oppTrumpsRemain = trumpSuit !== null && oppRanks[trumpSuit].length > 0;
  const oppMaxTrump = trumpSuit !== null ? maxRank(oppRanks[trumpSuit]) : 0;

  for (const leadSuit of oppSuits) {
    const oppLeadMax = maxRank(oppRanks[leadSuit]);
    const declOpts = buildFollowOrDiscardResponses(
      declarerHand,
      leadSuit,
      trumpSuit,
      oppRanks,
    );
    const dummyOpts = buildFollowOrDiscardResponses(
      dummyHand,
      leadSuit,
      trumpSuit,
      oppRanks,
    );

    let solvedSuit = false;
    const budget = { nodes: Math.floor(CLAIM_SEARCH_NODE_LIMIT / oppSuits.length) };

    for (const dCard of declOpts) {
      if (solvedSuit) break;
      for (const nCard of dummyOpts) {
        const dStr = claimCardStrength(dCard, leadSuit, trumpSuit);
        const nStr = claimCardStrength(nCard, leadSuit, trumpSuit);
        const declWins = dStr >= nStr;
        const winCard = declWins ? dCard : nCard;
        const winnerSide: 'declarer' | 'dummy' = declWins ? 'declarer' : 'dummy';

        if (trumpSuit !== null && winCard.suit === trumpSuit) {
          if (winCard.rank <= oppMaxTrump) continue;
        } else {
          if (oppTrumpsRemain) continue;
          if (winCard.suit !== leadSuit || winCard.rank <= oppLeadMax) continue;
        }

        const nextOppRanks = dropLowestRank(oppRanks, leadSuit);
        const nextDecl = removeCardFromHand(declarerHand, dCard);
        const nextDummy = removeCardFromHand(dummyHand, nCard);
        const steps = searchClaimLine(
          declarer,
          dummy,
          trumpSuit,
          nextDecl,
          nextDummy,
          winnerSide,
          nextOppRanks,
          budget,
        );
        if (steps !== null) {
          byLeadSuit[leadSuit] = {
            declarerCard: dCard,
            dummyCard: nCard,
            steps,
          };
          solvedSuit = true;
          break;
        }
      }
    }

    if (!solvedSuit) {
      return null;
    }
  }

  return { kind: 'opponent_lead', byLeadSuit };
}

function pickDeterministicLowestLegal(state: GameState, seat: Seat): Card {
  const legal = getLegalCards(state.hands[seat], state.currentTrick);
  let best = legal[0]!;
  for (let i = 1; i < legal.length; i++) {
    if (legal[i]!.rank < best.rank) {
      best = legal[i]!;
    }
  }
  return best;
}

/**
 * Returns true ONLY when `actorSeat` is declarer, we are between tricks in `'playing'` phase
 * with at least 2 cards left, and declarer's side is provably guaranteed to win ALL remaining
 * tricks against every possible opponent split and play (zero-leak conservative check).
 */
export function canClaimRemainingTricks(
  state: GameState,
  actorSeat: Seat,
): boolean {
  return findClaimPlan(state, actorSeat) !== null;
}

/**
 * Deterministically completes all remaining tricks for a verified declarer claim,
 * leaving `completedTricks.length === 13`, all hands empty, `nsTricks + ewTricks === 13`,
 * computed `scoreHand`, and `phase: 'scored'`.
 * Throws if `canClaimRemainingTricks(state, actorSeat)` is false.
 */
export function applyClaimRemainingTricks(
  state: GameState,
  actorSeat: Seat,
): GameState {
  const plan = findClaimPlan(state, actorSeat);
  if (!plan || !state.contract) {
    throw new Error('Cannot claim remaining tricks in the current game state');
  }

  const declarer = state.contract.declarer;
  const dummy = dummyOf(declarer);
  const declarerSide = partnershipOf(declarer);
  const remainingCount = state.hands[declarer].length;
  const startDeclarerTricks =
    declarerSide === 'NS' ? state.nsTricks : state.ewTricks;

  let current = state;
  let steps: ClaimStep[];

  if (plan.kind === 'opponent_lead') {
    const oppLeadSeat = current.currentTurn;
    const oppCard = pickDeterministicLowestLegal(current, oppLeadSeat);
    const entry = plan.byLeadSuit[oppCard.suit];
    if (!entry) {
      throw new Error('Claim verification mismatch on opponent lead');
    }
    current = applyPlayCard(current, oppLeadSeat, oppCard);

    for (let p = 0; p < 3; p++) {
      const turn = current.currentTurn;
      if (turn === declarer) {
        current = applyPlayCard(current, declarer, entry.declarerCard);
      } else if (turn === dummy) {
        current = applyPlayCard(current, declarer, entry.dummyCard);
      } else {
        const oppFollow = pickDeterministicLowestLegal(current, turn);
        current = applyPlayCard(current, turn, oppFollow);
      }
    }
    steps = entry.steps;
  } else {
    steps = plan.steps;
  }

  for (const step of steps) {
    if (current.phase !== 'playing' || current.currentTurn !== step.leaderSeat) {
      throw new Error('Claim execution deviated from expected leader');
    }
    current = applyPlayCard(current, declarer, step.leadCard);

    for (let p = 0; p < 3; p++) {
      const turn = current.currentTurn;
      if (turn === step.partnerSeat) {
        current = applyPlayCard(current, declarer, step.partnerCard);
      } else {
        const oppCard = pickDeterministicLowestLegal(current, turn);
        current = applyPlayCard(current, turn, oppCard);
      }
    }
  }

  const endDeclarerTricks =
    declarerSide === 'NS' ? current.nsTricks : current.ewTricks;

  const expectedCompletedTricks =
    state.completedTricks.length + remainingCount;
  const allHandsEmpty = SEAT_ORDER.every(
    (s) => current.hands[s].length === 0,
  );

  if (
    current.phase !== 'scored' ||
    !allHandsEmpty ||
    current.completedTricks.length !== expectedCompletedTricks ||
    endDeclarerTricks - startDeclarerTricks !== remainingCount
  ) {
    throw new Error('Claim execution failed to verify all remaining tricks');
  }

  return current;
}

/**
 * Builds fair-information Fact Sheets from `state.initialHands` according to the active level.
 * Strictly strips hidden/flipped values so clients cannot peek at hidden information.
 */
function buildFactSheets(state: GameState): {
  factSheets: Record<Seat, FactSheetEntry> | null;
  factSheetsFlipped: boolean;
} {
  if (state.mode === 'quick') {
    return { factSheets: null, factSheetsFlipped: false };
  }

  const config = getLevelConfig(state.level);

  if (config.factSheetMode === 'none') {
    return { factSheets: null, factSheetsFlipped: false };
  }

  const makeEntry = (
    seat: Seat,
    visible: boolean,
    includeHcp: boolean,
    revealedByAction: boolean,
  ): FactSheetEntry => {
    if (!visible) {
      return {
        suits: null,
        remainingSuits: null,
        hcp: null,
        visible: false,
        revealedByAction,
      };
    }
    const hand = state.initialHands[seat];
    return {
      suits: countSuits(hand),
      remainingSuits: config.liveSuitCounts ? countSuits(state.hands[seat]) : null,
      hcp: includeHcp ? calculateHcp(hand) : null,
      visible: true,
      revealedByAction,
    };
  };

  if (config.factSheetMode === 'suits_only') {
    return {
      factSheets: {
        N: makeEntry('N', true, false, false),
        E: makeEntry('E', true, false, false),
        S: makeEntry('S', true, false, false),
        W: makeEntry('W', true, false, false),
      },
      factSheetsFlipped: false,
    };
  }

  if (config.factSheetMode === 'full_open') {
    return {
      factSheets: {
        N: makeEntry('N', true, true, false),
        E: makeEntry('E', true, true, false),
        S: makeEntry('S', true, true, false),
        W: makeEntry('W', true, true, false),
      },
      factSheetsFlipped: false,
    };
  }

  if (config.factSheetMode === 'hide_after_trick_1') {
    const flipped =
      state.completedTricks.length >= 1 && state.phase !== 'scored';
    const visible = !flipped;
    return {
      factSheets: {
        N: makeEntry('N', visible, true, false),
        E: makeEntry('E', visible, true, false),
        S: makeEntry('S', visible, true, false),
        W: makeEntry('W', visible, true, false),
      },
      factSheetsFlipped: flipped,
    };
  }

  // 'reveal_action' (Level 9)
  const buildRevealSeat = (seat: Seat): FactSheetEntry => {
    const revealed = state.revealedSeats.includes(seat);
    const visible = revealed || state.phase === 'scored';
    return makeEntry(seat, visible, true, revealed);
  };

  return {
    factSheets: {
      N: buildRevealSeat('N'),
      E: buildRevealSeat('E'),
      S: buildRevealSeat('S'),
      W: buildRevealSeat('W'),
    },
    factSheetsFlipped: false,
  };
}

/**
 * Produces a fair-information SanitizedGameView for `viewerSeat` (or null for spectator).
 * Strictly hides other players' hands, hidden/flipped fact sheets, and the deal seed until scored.
 */
export function sanitizeViewForSeat(
  state: GameState,
  viewerSeat: Seat | null,
): SanitizedGameView {
  const yourHand: Card[] = viewerSeat
    ? state.hands[viewerSeat].map((c) => ({ suit: c.suit, rank: c.rank }))
    : [];

  const dummySeat: Seat | null = state.contract
    ? dummyOf(state.contract.declarer)
    : null;

  const dummyHand: Card[] | null =
    dummySeat !== null && (state.dummyRevealed || viewerSeat === dummySeat)
      ? state.hands[dummySeat].map((c) => ({ suit: c.suit, rank: c.rank }))
      : null;

  const allHands: Record<Seat, Card[]> | null =
    state.phase === 'scored' ? cloneHands(state.initialHands) : null;

  const cardCounts: Record<Seat, number> = {
    N: state.hands.N.length,
    E: state.hands.E.length,
    S: state.hands.S.length,
    W: state.hands.W.length,
  };

  const { factSheets, factSheetsFlipped } = buildFactSheets(state);

  let activeControlSeat: Seat | null;
  if (state.phase === 'scored') {
    activeControlSeat = null;
  } else if (state.phase === 'playing') {
    activeControlSeat = controllerOf(state.currentTurn, state.contract);
  } else if (state.phase === 'choose_strain') {
    activeControlSeat = state.highestBid
      ? state.highestBid.seat
      : state.currentTurn;
  } else {
    activeControlSeat = state.currentTurn;
  }

  const canAct = viewerSeat !== null && activeControlSeat === viewerSeat;
  const canClaimRemaining =
    viewerSeat !== null && canClaimRemainingTricks(state, viewerSeat);

  const legalBids =
    state.phase === 'bidding' && canAct
      ? getLegalBids(
          state.auction,
          state.level,
          state.currentTurn,
          state.revealedSeats,
        )
      : [];

  const legalCards =
    state.phase === 'playing' && canAct
      ? getLegalCards(state.hands[state.currentTurn], state.currentTrick)
      : [];

  const lastCompleted =
    state.completedTricks.length > 0
      ? state.completedTricks[state.completedTricks.length - 1]!
      : null;

  const lastTrick: CompletedTrick | null = lastCompleted
    ? {
        index: lastCompleted.index,
        leader: lastCompleted.leader,
        winner: lastCompleted.winner,
        plays: lastCompleted.plays.map((p) => ({
          seat: p.seat,
          card: { suit: p.card.suit, rank: p.card.rank },
        })),
      }
    : null;

  const completedTricks: CompletedTrick[] = state.completedTricks.map((t) => ({
    index: t.index,
    leader: t.leader,
    winner: t.winner,
    plays: t.plays.map((p) => ({
      seat: p.seat,
      card: { suit: p.card.suit, rank: p.card.rank },
    })),
  }));

  return {
    viewerSeat,
    yourHand,
    dummySeat,
    dummyHand,
    allHands,
    cardCounts,
    factSheets,
    factSheetsFlipped,
    legalCards,
    legalBids,
    canAct,
    canClaimRemaining,
    activeControlSeat,
    contract: state.contract ? { ...state.contract } : null,
    auction: state.auction.map((e) => ({ ...e })),
    highestBid: state.highestBid ? { ...state.highestBid } : null,
    currentTurn: state.currentTurn,
    currentTrick: state.currentTrick.map((p) => ({
      seat: p.seat,
      card: { suit: p.card.suit, rank: p.card.rank },
    })),
    lastTrick,
    completedTricks,
    completedTricksCount: state.completedTricks.length,
    dummyRevealed: state.dummyRevealed,
    nsTricks: state.nsTricks,
    ewTricks: state.ewTricks,
    score: state.score
      ? {
          ...state.score,
          contract: { ...state.score.contract },
          breakdown: state.score.breakdown.map((b) => ({ ...b })),
        }
      : null,
    mode: state.mode,
    level: state.level,
    vulnerability: state.vulnerability,
    phase: state.phase,
    dealer: state.dealer,
    dealNumber: state.dealNumber,
    seed: state.phase === 'scored' ? state.seed : null,
  };
}
