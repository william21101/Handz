import {
  RANKS,
  SEATS,
  SUITS,
  type Card,
  type Rank,
  type Seat,
  type Strain,
  type Suit,
} from '../types.js';

export interface DealHandsOptions {
  minNsHcp?: number;
  seed?: number;
  maxAttempts?: number;
}

export interface DealResult {
  hands: Record<Seat, Card[]>;
  seed: number;
}

const DEFAULT_SUIT_ORDER: readonly Suit[] = ['S', 'H', 'C', 'D'];
const FOUR_COLOR_SUIT_ORDER: readonly Suit[] = ['S', 'H', 'D', 'C'];

const TRUMP_SUIT_ORDERS: Record<Suit, readonly Suit[]> = {
  S: ['S', 'H', 'C', 'D'],
  H: ['H', 'S', 'D', 'C'],
  D: ['D', 'S', 'H', 'C'],
  C: ['C', 'H', 'S', 'D'],
};

/**
 * Returns the canonical display order of the 4 suits for hand fans and dummy panels.
 * - In 2-color mode (`fourColorDeck = false`): places `trumpSuit` first and strictly
 *   alternates black/red suits (defaulting to `['S', 'H', 'C', 'D']` when no trump).
 * - In 4-color mode (`fourColorDeck = true`): uses `['S', 'H', 'D', 'C']` with
 *   `trumpSuit` moved to index 0 if set.
 */
export function getSuitDisplayOrder(
  trumpSuit?: Suit | null,
  fourColorDeck = false,
): Suit[] {
  if (fourColorDeck) {
    if (!trumpSuit) {
      return [...FOUR_COLOR_SUIT_ORDER];
    }
    return [
      trumpSuit,
      ...FOUR_COLOR_SUIT_ORDER.filter((s) => s !== trumpSuit),
    ];
  }

  return trumpSuit ? [...TRUMP_SUIT_ORDERS[trumpSuit]] : [...DEFAULT_SUIT_ORDER];
}

/**
 * Deterministic 32-bit PRNG (Mulberry32) returning floats in [0, 1).
 */
export function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/**
 * Creates a fresh standard 52-card deck.
 */
export function createDeck(): Card[] {
  const deck: Card[] = [];
  for (const suit of SUITS) {
    for (const rank of RANKS) {
      deck.push({ suit, rank });
    }
  }
  return deck;
}

/**
 * Returns a new Fisher-Yates shuffled copy of the deck using the given seed.
 */
export function shuffleDeck(deck: readonly Card[], seed: number): Card[] {
  const copy: Card[] = deck.map((c) => ({ suit: c.suit, rank: c.rank }));
  const rand = mulberry32(seed);
  for (let i = copy.length - 1; i > 0; i--) {
    const j = Math.floor(rand() * (i + 1));
    const tmp = copy[i]!;
    copy[i] = copy[j]!;
    copy[j] = tmp;
  }
  return copy;
}

/**
 * High Card Points: A=4, K=3, Q=2, J=1.
 */
export function cardHcp(rank: Rank): number {
  if (rank === 14) return 4;
  if (rank === 13) return 3;
  if (rank === 12) return 2;
  if (rank === 11) return 1;
  return 0;
}

/**
 * Calculates total High Card Points for a hand (A=4, K=3, Q=2, J=1).
 */
export function calculateHcp(hand: readonly Card[]): number {
  let total = 0;
  for (const card of hand) {
    total += cardHcp(card.rank);
  }
  return total;
}

/**
 * Sorts a hand high-to-low within each suit.
 * Default suit order alternates black/red (S, H, C, D).
 * When a trump suit is provided, trump goes first followed by alternating colors.
 */
export function sortHand(cards: readonly Card[], trump?: Strain): Card[] {
  const suitOrder =
    trump && trump !== 'NT' ? TRUMP_SUIT_ORDERS[trump] : DEFAULT_SUIT_ORDER;
  const suitPriority: Record<Suit, number> = {
    S: suitOrder.indexOf('S'),
    H: suitOrder.indexOf('H'),
    D: suitOrder.indexOf('D'),
    C: suitOrder.indexOf('C'),
  };

  return cards
    .map((c) => ({ suit: c.suit, rank: c.rank }))
    .sort((a, b) => {
      const suitDiff = suitPriority[a.suit] - suitPriority[b.suit];
      if (suitDiff !== 0) return suitDiff;
      return b.rank - a.rank;
    });
}

/**
 * Deep-clones all 4 hands so engine transitions stay strictly immutable.
 */
export function cloneHands(
  hands: Record<Seat, readonly Card[]>,
): Record<Seat, Card[]> {
  return {
    N: hands.N.map((c) => ({ suit: c.suit, rank: c.rank })),
    E: hands.E.map((c) => ({ suit: c.suit, rank: c.rank })),
    S: hands.S.map((c) => ({ suit: c.suit, rank: c.rank })),
    W: hands.W.map((c) => ({ suit: c.suit, rank: c.rank })),
  };
}

/**
 * Generates a positive 31-bit integer seed using Web Crypto when available,
 * falling back to Math.random() in non-crypto environments.
 */
export function randomSeed(): number {
  const cryptoApi = globalThis.crypto;
  if (cryptoApi && typeof cryptoApi.getRandomValues === 'function') {
    const buf = new Uint32Array(1);
    cryptoApi.getRandomValues(buf);
    return (buf[0]! & 0x7fffffff) || 1;
  }
  return Math.floor(Math.random() * 0x7ffffffe) + 1;
}

function dealOnce(seed: number): Record<Seat, Card[]> {
  const shuffled = shuffleDeck(createDeck(), seed);
  const hands: Record<Seat, Card[]> = {
    N: [],
    E: [],
    S: [],
    W: [],
  };

  for (let i = 0; i < 52; i++) {
    const seat = SEATS[i % 4]!;
    hands[seat].push(shuffled[i]!);
  }

  return {
    N: sortHand(hands.N),
    E: sortHand(hands.E),
    S: sortHand(hands.S),
    W: sortHand(hands.W),
  };
}

/**
 * Deals 4 hands of 13 sorted cards each.
 * When `minNsHcp` is specified, deterministically advances the seed until
 * combined North+South HCP meets the threshold (capped by `maxAttempts`).
 */
export function dealHands(options: DealHandsOptions = {}): DealResult {
  const baseSeed =
    options.seed !== undefined ? Math.trunc(options.seed) : randomSeed();
  const minNsHcp = options.minNsHcp ?? 0;
  const maxAttempts = Math.max(1, options.maxAttempts ?? 250);

  let bestResult: DealResult | null = null;
  let bestHcp = -1;

  for (let attempt = 0; attempt < maxAttempts; attempt++) {
    const attemptSeed = baseSeed + attempt;
    const hands = dealOnce(attemptSeed);
    const nsHcp = calculateHcp(hands.N) + calculateHcp(hands.S);

    if (nsHcp >= minNsHcp) {
      return { hands, seed: attemptSeed };
    }

    if (nsHcp > bestHcp) {
      bestHcp = nsHcp;
      bestResult = { hands, seed: attemptSeed };
    }
  }

  return bestResult!;
}

/**
 * Compares two cards by suit and rank.
 */
export function cardEquals(a: Card, b: Card): boolean {
  return a.suit === b.suit && a.rank === b.rank;
}

/**
 * Stable unique string key for a card (e.g. "S-14" for Ace of Spades).
 */
export function cardKey(c: Card): string {
  return `${c.suit}-${c.rank}`;
}
