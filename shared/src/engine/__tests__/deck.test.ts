import { describe, expect, it, vi } from 'vitest';
import {
  calculateHcp,
  cardEquals,
  cardKey,
  createDeck,
  dealHands,
  getSuitDisplayOrder,
  mulberry32,
  randomSeed,
  shuffleDeck,
  sortHand,
} from '../deck.js';
import { SEATS, type Card } from '../../types.js';

describe('deck', () => {
  it('createDeck creates 52 unique cards', () => {
    const deck = createDeck();
    expect(deck).toHaveLength(52);
    const keys = new Set(deck.map(cardKey));
    expect(keys.size).toBe(52);
  });

  it('mulberry32 is deterministic and stays in [0, 1)', () => {
    const a = mulberry32(12345);
    const b = mulberry32(12345);
    for (let i = 0; i < 50; i++) {
      const va = a();
      const vb = b();
      expect(va).toBe(vb);
      expect(va).toBeGreaterThanOrEqual(0);
      expect(va).toBeLessThan(1);
    }
  });

  it('shuffleDeck is deterministic, immutable, and preserves all 52 cards', () => {
    const original = createDeck();
    const s1 = shuffleDeck(original, 42);
    const s2 = shuffleDeck(original, 42);
    const s3 = shuffleDeck(original, 99);

    expect(s1).toEqual(s2);
    expect(s1).not.toEqual(s3);
    expect(s1).not.toEqual(original);
    expect(new Set(s1.map(cardKey)).size).toBe(52);
    // Original deck untouched
    expect(original[0]).toEqual({ suit: 'S', rank: 2 });
  });

  it('calculateHcp computes standard A=4, K=3, Q=2, J=1 points', () => {
    const hand: Card[] = [
      { suit: 'S', rank: 14 },
      { suit: 'H', rank: 13 },
      { suit: 'D', rank: 12 },
      { suit: 'C', rank: 11 },
      { suit: 'S', rank: 10 },
      { suit: 'H', rank: 2 },
    ];
    expect(calculateHcp(hand)).toBe(10);
    expect(calculateHcp(createDeck())).toBe(40);
  });

  it('sortHand sorts high-to-low with alternating suit colors and trump first', () => {
    const cards: Card[] = [
      { suit: 'D', rank: 5 },
      { suit: 'S', rank: 10 },
      { suit: 'C', rank: 14 },
      { suit: 'H', rank: 7 },
      { suit: 'S', rank: 14 },
      { suit: 'H', rank: 13 },
    ];

    const defaultSorted = sortHand(cards);
    expect(defaultSorted.map(cardKey)).toEqual([
      'S-14',
      'S-10',
      'H-13',
      'H-7',
      'C-14',
      'D-5',
    ]);

    const ntSorted = sortHand(cards, 'NT');
    expect(ntSorted).toEqual(defaultSorted);

    const heartTrump = sortHand(cards, 'H');
    expect(heartTrump.map((c) => c.suit)).toEqual([
      'H',
      'H',
      'S',
      'S',
      'D',
      'C',
    ]);

    const diamondTrump = sortHand(cards, 'D');
    expect(diamondTrump.map((c) => c.suit)).toEqual([
      'D',
      'S',
      'S',
      'H',
      'H',
      'C',
    ]);

    const clubTrump = sortHand(cards, 'C');
    expect(clubTrump.map((c) => c.suit)).toEqual([
      'C',
      'H',
      'H',
      'S',
      'S',
      'D',
    ]);
  });

  it('dealHands produces 4x13 disjoint hands and honors minNsHcp & seed reproducibility', () => {
    for (let seed = 1; seed <= 30; seed++) {
      const dealt = dealHands({ minNsHcp: 17, seed });
      const allCards: Card[] = [];
      for (const seat of SEATS) {
        expect(dealt.hands[seat]).toHaveLength(13);
        allCards.push(...dealt.hands[seat]);
      }
      expect(new Set(allCards.map(cardKey)).size).toBe(52);
      const nsHcp = calculateHcp(dealt.hands.N) + calculateHcp(dealt.hands.S);
      expect(nsHcp).toBeGreaterThanOrEqual(17);

      // Re-dealing with returned seed reproduces the exact same hands
      const replay = dealHands({ seed: dealt.seed });
      expect(replay.hands).toEqual(dealt.hands);
    }
  });

  it('cardEquals and cardKey identify cards accurately', () => {
    const a: Card = { suit: 'S', rank: 14 };
    const b: Card = { suit: 'S', rank: 14 };
    const c: Card = { suit: 'H', rank: 14 };
    expect(cardEquals(a, b)).toBe(true);
    expect(cardEquals(a, c)).toBe(false);
    expect(cardKey(a)).toBe('S-14');
  });

  it('getSuitDisplayOrder alternates colors in 2-color mode and prioritizes trump in both modes', () => {
    const isRed = (s: string) => s === 'H' || s === 'D';

    // Default 2-color order
    expect(getSuitDisplayOrder()).toEqual(['S', 'H', 'C', 'D']);
    expect(getSuitDisplayOrder(null, false)).toEqual(['S', 'H', 'C', 'D']);

    // 2-color trump orders: trump first + strictly alternating black/red
    for (const trump of ['S', 'H', 'D', 'C'] as const) {
      const order = getSuitDisplayOrder(trump, false);
      expect(order[0]).toBe(trump);
      expect(new Set(order).size).toBe(4);
      for (let i = 0; i < 3; i++) {
        expect(isRed(order[i]!)).not.toBe(isRed(order[i + 1]!));
      }
    }
    expect(getSuitDisplayOrder('S', false)).toEqual(['S', 'H', 'C', 'D']);
    expect(getSuitDisplayOrder('H', false)).toEqual(['H', 'S', 'D', 'C']);
    expect(getSuitDisplayOrder('D', false)).toEqual(['D', 'S', 'H', 'C']);
    expect(getSuitDisplayOrder('C', false)).toEqual(['C', 'H', 'S', 'D']);

    // 4-color mode: ['S', 'H', 'D', 'C'] with trump moved to index 0
    expect(getSuitDisplayOrder(null, true)).toEqual(['S', 'H', 'D', 'C']);
    expect(getSuitDisplayOrder('S', true)).toEqual(['S', 'H', 'D', 'C']);
    expect(getSuitDisplayOrder('H', true)).toEqual(['H', 'S', 'D', 'C']);
    expect(getSuitDisplayOrder('D', true)).toEqual(['D', 'S', 'H', 'C']);
    expect(getSuitDisplayOrder('C', true)).toEqual(['C', 'S', 'H', 'D']);

    // Returned array is a fresh copy
    const arr = getSuitDisplayOrder('H', false);
    arr.reverse();
    expect(getSuitDisplayOrder('H', false)).toEqual(['H', 'S', 'D', 'C']);
  });

  it('randomSeed uses Web Crypto for positive 31-bit seeds and falls back when crypto is unavailable', () => {
    for (let i = 0; i < 20; i++) {
      const s = randomSeed();
      expect(Number.isInteger(s)).toBe(true);
      expect(s).toBeGreaterThanOrEqual(1);
      expect(s).toBeLessThanOrEqual(0x7fffffff);
    }

    const cases: Array<[number, number]> = [
      [0x00000000, 1],
      [0x80000000, 1],
      [0x8000002a, 42],
      [0xffffffff, 0x7fffffff],
    ];
    for (const [raw, expected] of cases) {
      const getRandomValues = vi.fn((arr: Uint32Array) => {
        arr[0] = raw;
        return arr;
      });
      vi.stubGlobal('crypto', { getRandomValues });
      try {
        expect(randomSeed()).toBe(expected);
        expect(getRandomValues).toHaveBeenCalledTimes(1);
      } finally {
        vi.unstubAllGlobals();
      }
    }

    vi.stubGlobal('crypto', undefined);
    try {
      const fallback = randomSeed();
      expect(Number.isInteger(fallback)).toBe(true);
      expect(fallback).toBeGreaterThanOrEqual(1);
      expect(fallback).toBeLessThanOrEqual(0x7fffffff);
    } finally {
      vi.unstubAllGlobals();
    }
  });
});
