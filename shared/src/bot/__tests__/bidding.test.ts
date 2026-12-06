import { describe, expect, it } from 'vitest';
import { baselineBot } from '../baselineBot.js';
import { selectBestStrain } from '../bidding.js';
import {
  applyBid,
  applyChooseStrain,
  createGame,
  getHighestBid,
  getLegalBids,
  sanitizeViewForSeat,
} from '../../engine/index.js';
import {
  HANDZ_LEVELS,
  type BidEntry,
  type Card,
  type HandzLevel,
  type Rank,
  type SanitizedGameView,
  type Seat,
  type Suit,
} from '../../types.js';

const RANK_MAP: Record<string, Rank> = {
  '2': 2,
  '3': 3,
  '4': 4,
  '5': 5,
  '6': 6,
  '7': 7,
  '8': 8,
  '9': 9,
  T: 10,
  J: 11,
  Q: 12,
  K: 13,
  A: 14,
};

/** Compact hand builder, e.g. hand('AKQ42', 'KJ3', 'Q84', '72') */
function makeHand(s: string, h: string, d: string, c: string): Card[] {
  const out: Card[] = [];
  const pairs: [Suit, string][] = [
    ['S', s],
    ['H', h],
    ['D', d],
    ['C', c],
  ];
  for (const [suit, str] of pairs) {
    for (const ch of str) {
      const rank = RANK_MAP[ch];
      if (!rank) throw new Error(`Unknown rank char "${ch}"`);
      out.push({ suit, rank });
    }
  }
  if (out.length !== 13) {
    throw new Error(`Expected 13 cards, got ${out.length}`);
  }
  return out;
}

function makeBiddingView(
  seat: Seat,
  hand: Card[],
  auction: BidEntry[],
  level: HandzLevel = 10,
  overrides: Partial<SanitizedGameView> = {},
): SanitizedGameView {
  const highest = getHighestBid(auction);

  return {
    viewerSeat: seat,
    yourHand: hand,
    dummySeat: null,
    dummyHand: null,
    allHands: null,
    cardCounts: { N: 13, E: 13, S: 13, W: 13 },
    factSheets: null,
    factSheetsFlipped: false,
    legalCards: [],
    legalBids: getLegalBids(auction, level, seat),
    canAct: true,
    activeControlSeat: seat,
    contract: null,
    auction,
    highestBid: highest,
    currentTurn: seat,
    currentTrick: [],
    lastTrick: null,
    completedTricks: [],
    completedTricksCount: 0,
    dummyRevealed: false,
    nsTricks: 0,
    ewTricks: 0,
    score: null,
    mode: 'bidding',
    level,
    vulnerability: 'none',
    phase: 'bidding',
    dealer: 'N',
    dealNumber: 1,
    seed: 1,
    ...overrides,
  };
}

describe('bidding engine upgrades — Level 10', () => {
  describe('1M - 1NT opener rebids and responder follow-ups', () => {
    const oneSOneNT: BidEntry[] = [
      { seat: 'N', bid: '1S' },
      { seat: 'E', bid: 'P' },
      { seat: 'S', bid: '1NT' },
      { seat: 'W', bid: 'P' },
    ];
    const oneHOneNT: BidEntry[] = [
      { seat: 'N', bid: '1H' },
      { seat: 'E', bid: 'P' },
      { seat: 'S', bid: '1NT' },
      { seat: 'W', bid: 'P' },
    ];

    it('rebids 6+ card major at 2M (12–15), 3M (16–18), and 4M (19+)', () => {
      // 13 HCP, 6 Spades -> 2S
      const sixS13 = makeHand('AQJ752', 'K83', 'K6', '94');
      expect(baselineBot.chooseBid(makeBiddingView('N', sixS13, oneSOneNT))).toBe('2S');

      // 17 HCP, 6 Spades -> 3S
      const sixS17 = makeHand('AKQ752', 'A83', 'K6', 'J4');
      expect(baselineBot.chooseBid(makeBiddingView('N', sixS17, oneSOneNT))).toBe('3S');

      // 19 HCP, 6 Spades -> 4S
      const sixS19 = makeHand('AKQ752', 'A83', 'K6', 'K4');
      expect(baselineBot.chooseBid(makeBiddingView('N', sixS19, oneSOneNT))).toBe('4S');
    });

    it('bids a 2nd 4+ lower suit when unbalanced, and jumps to 3-level with 19+', () => {
      // 14 HCP, 5S-4H-3D-1C -> 2H
      const unbal2H = makeHand('AQ852', 'KJ74', 'K83', '5');
      expect(baselineBot.chooseBid(makeBiddingView('N', unbal2H, oneSOneNT))).toBe('2H');

      // 14 HCP, 5H-3S-4D-1C -> 2D
      const unbal2D = makeHand('K83', 'AQ852', 'KJ74', '5');
      expect(baselineBot.chooseBid(makeBiddingView('N', unbal2D, oneHOneNT))).toBe('2D');

      // 14 HCP, 5S-2H-2D-4C -> 2C
      const unbal2C = makeHand('AK852', '83', 'Q6', 'KJ74');
      expect(baselineBot.chooseBid(makeBiddingView('N', unbal2C, oneSOneNT))).toBe('2C');

      // 19 HCP, 5S-4D-3H-1C -> 3D (game-forcing jump shift)
      const unbal3D = makeHand('AKQ52', 'A83', 'KQJ4', '5');
      expect(baselineBot.chooseBid(makeBiddingView('N', unbal3D, oneSOneNT))).toBe('3D');
    });

    it('raises 1NT to 2NT (18–19 bal) and 3NT (20+ bal), passing 12–17 bal', () => {
      // 14 HCP, 5-3-3-2 balanced -> Pass
      const bal14 = makeHand('AQ852', 'K74', 'Q83', 'K5');
      expect(baselineBot.chooseBid(makeBiddingView('N', bal14, oneSOneNT))).toBe('P');

      // 18 HCP, 5-3-3-2 balanced -> 2NT
      const bal18 = makeHand('AKQ52', 'A74', 'K83', 'Q5');
      expect(baselineBot.chooseBid(makeBiddingView('N', bal18, oneSOneNT))).toBe('2NT');

      // 20 HCP, 5-3-3-2 balanced -> 3NT
      const bal20 = makeHand('AKQ52', 'A74', 'A83', 'K5');
      expect(baselineBot.chooseBid(makeBiddingView('N', bal20, oneSOneNT))).toBe('3NT');
    });

    it('handles responder follow-ups after opener rebids over 1NT', () => {
      // 1S - 1NT - 2NT: accept with 8 HCP -> 3NT, decline with 6 HCP -> P
      const after2NT: BidEntry[] = [
        ...oneSOneNT,
        { seat: 'N', bid: '2NT' },
        { seat: 'E', bid: 'P' },
      ];
      const resp8 = makeHand('84', 'KJ63', 'Q972', 'J65');
      const resp6 = makeHand('84', 'K763', 'Q972', '865');
      expect(baselineBot.chooseBid(makeBiddingView('S', resp8, after2NT))).toBe('3NT');
      expect(baselineBot.chooseBid(makeBiddingView('S', resp6, after2NT))).toBe('P');

      // 1S - 1NT - 3S: accept with 8 HCP -> 4S, decline with 6 HCP singleton Spade -> P
      const after3S: BidEntry[] = [
        ...oneSOneNT,
        { seat: 'N', bid: '3S' },
        { seat: 'E', bid: 'P' },
      ];
      const resp6SingS = makeHand('4', 'K763', 'Q972', 'J865');
      expect(baselineBot.chooseBid(makeBiddingView('S', resp8, after3S))).toBe('4S');
      expect(baselineBot.chooseBid(makeBiddingView('S', resp6SingS, after3S))).toBe('P');

      // 1S - 1NT - 2D: give preference to 2S with 2 Spades and <= 3 Diamonds
      const after2D: BidEntry[] = [
        ...oneSOneNT,
        { seat: 'N', bid: '2D' },
        { seat: 'E', bid: 'P' },
      ];
      const pref2S = makeHand('94', 'K763', 'Q82', 'J865');
      expect(baselineBot.chooseBid(makeBiddingView('S', pref2S, after2D))).toBe('2S');

      // 1S - 1NT - 2H: invite 3H with 4 Hearts and 9 HCP
      const after2H: BidEntry[] = [
        ...oneSOneNT,
        { seat: 'N', bid: '2H' },
        { seat: 'E', bid: 'P' },
      ];
      const inv3H = makeHand('84', 'KJ73', 'Q972', 'K65');
      expect(baselineBot.chooseBid(makeBiddingView('S', inv3H, after2H))).toBe('3H');

      // 1S - 1NT - 3D (GF): bid 4S with 2 Spades, 3NT with 1 Spade
      const after3D: BidEntry[] = [
        ...oneSOneNT,
        { seat: 'N', bid: '3D' },
        { seat: 'E', bid: 'P' },
      ];
      expect(baselineBot.chooseBid(makeBiddingView('S', pref2S, after3D))).toBe('4S');
      expect(baselineBot.chooseBid(makeBiddingView('S', resp6SingS, after3D))).toBe('3NT');
    });
  });

  describe('1m - 1H - 1S rebid and responder continuation', () => {
    const oneCOneH: BidEntry[] = [
      { seat: 'N', bid: '1C' },
      { seat: 'E', bid: 'P' },
      { seat: 'S', bid: '1H' },
      { seat: 'W', bid: 'P' },
    ];

    it('rebids 1S with 4 Spades instead of 1NT (and jump-shifts 2S with 19+)', () => {
      // 13 HCP balanced with 4 Spades, 2 Hearts -> 1S (not 1NT!)
      const fourS13 = makeHand('KQ84', '73', 'A95', 'Q842');
      expect(baselineBot.chooseBid(makeBiddingView('N', fourS13, oneCOneH))).toBe('1S');

      // 19 HCP with 4 Spades, 2 Hearts -> 2S
      const fourS19 = makeHand('AKQ4', '73', 'AK5', 'K842');
      expect(baselineBot.chooseBid(makeBiddingView('N', fourS19, oneCOneH))).toBe('2S');
    });

    it('finds 4-4 Spade fit in responder continuation after 1C - 1H - 1S', () => {
      const after1S: BidEntry[] = [
        ...oneCOneH,
        { seat: 'N', bid: '1S' },
        { seat: 'E', bid: 'P' },
      ];
      // 7 HCP with 4S-4H -> 2S
      const resp7 = makeHand('K962', 'Q854', 'J73', '84');
      expect(baselineBot.chooseBid(makeBiddingView('S', resp7, after1S))).toBe('2S');

      // 11 HCP with 4S-4H -> 3S
      const resp11 = makeHand('KQ62', 'AJ54', '873', '84');
      expect(baselineBot.chooseBid(makeBiddingView('S', resp11, after1S))).toBe('3S');

      // 13 HCP with 4S-4H -> 4S
      const resp13 = makeHand('KQ62', 'AK54', 'J73', '84');
      expect(baselineBot.chooseBid(makeBiddingView('S', resp13, after1S))).toBe('4S');

      // 13 HCP without 4 Spades -> 3NT
      const respNoS13 = makeHand('K6', 'AK54', 'QJ73', '842');
      expect(baselineBot.chooseBid(makeBiddingView('S', respNoS13, after1S))).toBe('3NT');
    });
  });

  describe('2-level new-suit responses, 1D over 1C, and minor raises', () => {
    it('bids 2-level new suits (10+ HCP, 5+ suit) over 1S, 1H, and 1D', () => {
      const oneS: BidEntry[] = [
        { seat: 'N', bid: '1S' },
        { seat: 'E', bid: 'P' },
      ];
      const oneH: BidEntry[] = [
        { seat: 'N', bid: '1H' },
        { seat: 'E', bid: 'P' },
      ];
      const oneD: BidEntry[] = [
        { seat: 'N', bid: '1D' },
        { seat: 'E', bid: 'P' },
      ];

      // 1S - 2H (11 HCP, 5 Hearts, 2 Spades)
      const hand2H = makeHand('84', 'AQJ73', 'K84', '962');
      expect(baselineBot.chooseBid(makeBiddingView('S', hand2H, oneS))).toBe('2H');

      // 1H - 2D (11 HCP, 5 Diamonds, 2 Hearts, 3 Spades)
      const hand2D = makeHand('K84', '73', 'AQJ84', '962');
      expect(baselineBot.chooseBid(makeBiddingView('S', hand2D, oneH))).toBe('2D');

      // 1H - 2C (11 HCP, 5 Clubs, 2 Hearts, 3 Spades)
      const hand2C = makeHand('K84', '73', '962', 'AQJ84');
      expect(baselineBot.chooseBid(makeBiddingView('S', hand2C, oneH))).toBe('2C');

      // 1D - 2C (11 HCP, 5 Clubs, no 4-card major)
      expect(baselineBot.chooseBid(makeBiddingView('S', hand2C, oneD))).toBe('2C');

      // Opener raises 1S - 2H to 4H with 14+ HCP and 3 Hearts (never passes!)
      const oneSTwoH: BidEntry[] = [
        ...oneS,
        { seat: 'S', bid: '2H' },
        { seat: 'W', bid: 'P' },
      ];
      const opener15With3H = makeHand('AKJ73', 'K84', 'Q62', 'A5');
      expect(
        baselineBot.chooseBid(makeBiddingView('N', opener15With3H, oneSTwoH)),
      ).toBe('4H');
    });

    it('bids 1D over 1C and raises minors with 4–5+ support and no 4-card major', () => {
      const oneC: BidEntry[] = [
        { seat: 'N', bid: '1C' },
        { seat: 'E', bid: 'P' },
      ];
      const oneD: BidEntry[] = [
        { seat: 'N', bid: '1D' },
        { seat: 'E', bid: 'P' },
      ];

      // 1C - 1D (8 HCP, 4 Diamonds, no 4-card major)
      const hand1D = makeHand('K74', '852', 'QJ84', '963');
      expect(baselineBot.chooseBid(makeBiddingView('S', hand1D, oneC))).toBe('1D');

      // 1D - 2D (7 HCP, 4 Diamonds, no 4-card major)
      const handRaise2D = makeHand('Q74', '852', 'KJ84', '963');
      expect(baselineBot.chooseBid(makeBiddingView('S', handRaise2D, oneD))).toBe('2D');

      // 1D - 3D (11 HCP, 5 Diamonds, no 4-card major)
      const handRaise3D = makeHand('K74', '85', 'AQ842', 'J63');
      expect(baselineBot.chooseBid(makeBiddingView('S', handRaise3D, oneD))).toBe('3D');

      // 1C - 2C (7 HCP, 5 Clubs, no 4-card major)
      const handRaise2C = makeHand('Q74', '852', '96', 'KJ843');
      expect(baselineBot.chooseBid(makeBiddingView('S', handRaise2C, oneC))).toBe('2C');

      // 1C - 3C (11 HCP, 5 Clubs, no 4-card major)
      const handRaise3C = makeHand('K74', '85', 'J63', 'AQ842');
      expect(baselineBot.chooseBid(makeBiddingView('S', handRaise3C, oneC))).toBe('3C');
    });
  });

  describe('Weak Two openings, 3-level preempts, and responder raises', () => {
    it('opens valid Weak Twos (2D/2H/2S) and rejects voids, side 4-card majors, weak suits, or 2C', () => {
      // Valid 2S: 8 HCP, 6 Spades with KQ (5 suit HCP), no void, no side 4H
      const weak2S = makeHand('KQ9642', '753', 'A8', '63');
      expect(baselineBot.chooseBid(makeBiddingView('N', weak2S, []))).toBe('2S');

      // Valid 2H: 8 HCP, 6 Hearts with AJ (5 suit HCP), no void, no side 4S
      const weak2H = makeHand('753', 'AJ9642', 'K8', '63');
      expect(baselineBot.chooseBid(makeBiddingView('N', weak2H, []))).toBe('2H');

      // Valid 2D: 7 HCP, 6 Diamonds with KJ10 (4 suit HCP, 3 honors), no void, no side 4M
      const weak2D = makeHand('75', 'Q83', 'KJT842', '63');
      expect(baselineBot.chooseBid(makeBiddingView('N', weak2D, []))).toBe('2D');

      // Rejects void in Clubs
      const withVoid = makeHand('KQ9642', '753', 'A863', '');
      expect(baselineBot.chooseBid(makeBiddingView('N', withVoid, []))).toBe('P');

      // Rejects side 4-card major
      const side4H = makeHand('KQ9642', '8753', 'A8', '6');
      expect(baselineBot.chooseBid(makeBiddingView('N', side4H, []))).toBe('P');

      // Rejects ragged suit (< 4 suit HCP)
      const raggedSuit = makeHand('987642', 'A53', 'K8', 'Q3');
      expect(baselineBot.chooseBid(makeBiddingView('N', raggedSuit, []))).toBe('P');

      // Never opens Weak 2C with 6 Clubs (2C is strong artificial 22+)
      const sixClubs = makeHand('753', 'A8', '63', 'KQ9642');
      expect(baselineBot.chooseBid(makeBiddingView('N', sixClubs, []))).toBe('P');
    });

    it('opens 3-level preempts (3C/3D/3H/3S) with 7+ decent suit and 6–10 HCP', () => {
      const preempt3C = makeHand('53', '82', 'Q4', 'KQJ8642');
      expect(baselineBot.chooseBid(makeBiddingView('N', preempt3C, []))).toBe('3C');

      const preempt3H = makeHand('5', 'KQT9642', '842', 'Q3');
      expect(baselineBot.chooseBid(makeBiddingView('N', preempt3H, []))).toBe('3H');
    });

    it('responds sensibly to partner Weak Twos and 3-level preempts, and opener passes raises', () => {
      const p2S: BidEntry[] = [
        { seat: 'N', bid: '2S' },
        { seat: 'E', bid: 'P' },
      ];
      // Game raise 4S with 15 HCP and 3 Spades
      const strong3S = makeHand('A73', 'KQ4', 'AJ82', 'K63');
      expect(baselineBot.chooseBid(makeBiddingView('S', strong3S, p2S))).toBe('4S');

      // Preemptive raise 3S with 7 HCP and 3 Spades
      const pre3S = makeHand('J73', 'K842', 'Q95', '842');
      expect(baselineBot.chooseBid(makeBiddingView('S', pre3S, p2S))).toBe('3S');

      // Pass with 8 HCP and singleton Spade
      const misfit = makeHand('4', 'KQ84', 'J975', 'Q842');
      expect(baselineBot.chooseBid(makeBiddingView('S', misfit, p2S))).toBe('P');

      // Weak Two opener passes after partner raises 2S -> 3S
      const weak2S = makeHand('KQ9642', '753', 'A8', '63');
      const raised2S: BidEntry[] = [
        ...p2S,
        { seat: 'S', bid: '3S' },
        { seat: 'W', bid: 'P' },
      ];
      expect(baselineBot.chooseBid(makeBiddingView('N', weak2S, raised2S))).toBe('P');

      // Responder bids 3NT over Weak 2D with 17 HCP and stoppers in S/H/C
      const p2D: BidEntry[] = [
        { seat: 'N', bid: '2D' },
        { seat: 'E', bid: 'P' },
      ];
      const stoppers17 = makeHand('AQ5', 'KJ74', '83', 'AQ62');
      expect(baselineBot.chooseBid(makeBiddingView('S', stoppers17, p2D))).toBe('3NT');

      // Responder raises 3H preempt to 4H with 15 HCP and 2 Hearts
      const p3H: BidEntry[] = [
        { seat: 'N', bid: '3H' },
        { seat: 'E', bid: 'P' },
      ];
      const raise4H = makeHand('AK74', 'A8', 'KJ52', 'Q63');
      expect(baselineBot.chooseBid(makeBiddingView('S', raise4H, p3H))).toBe('4H');
    });
  });

  describe('4NT Blackwood & slam bidding', () => {
    it('asks 4NT with 33+ combined and an agreed 8+ trump fit', () => {
      // 1NT - 2C - 2S - 4NT (17 HCP + 4 Spades + singleton Club = 19 + 15 = 34)
      const staymanFitAuction: BidEntry[] = [
        { seat: 'N', bid: '1NT' },
        { seat: 'E', bid: 'P' },
        { seat: 'S', bid: '2C' },
        { seat: 'W', bid: 'P' },
        { seat: 'N', bid: '2S' },
        { seat: 'E', bid: 'P' },
      ];
      const slamResp = makeHand('AKQ4', 'AK82', 'Q974', '5'); // 18 HCP, 2 Aces
      expect(
        baselineBot.chooseBid(makeBiddingView('S', slamResp, staymanFitAuction)),
      ).toBe('4NT');

      // 1S - 4S - 4NT (opener has 20 HCP + 2 dist = 22 + 13 = 35)
      const oneSFourS: BidEntry[] = [
        { seat: 'N', bid: '1S' },
        { seat: 'E', bid: 'P' },
        { seat: 'S', bid: '4S' },
        { seat: 'W', bid: 'P' },
      ];
      const strongOpener = makeHand('AKQ84', 'AK6', 'AQ72', '5'); // 22? Wait: 9+7+6=22 (or 20 HCP)
      const opener20 = makeHand('AKQ84', 'AJ6', 'KQ72', '5'); // 9+5+5 = 19 + 2 dist + 13 = 34
      expect(baselineBot.chooseBid(makeBiddingView('N', opener20, oneSFourS))).toBe('4NT');
      expect(baselineBot.chooseBid(makeBiddingView('N', strongOpener, oneSFourS))).toBe('4NT');
    });

    it('answers 4NT with exact Ace count: 0/4=5C, 1=5D, 2=5H, 3=5S', () => {
      const bwAuction: BidEntry[] = [
        { seat: 'N', bid: '1S' },
        { seat: 'E', bid: 'P' },
        { seat: 'S', bid: '4NT' },
        { seat: 'W', bid: 'P' },
      ];

      const zeroAces = makeHand('KQJ84', 'KQ6', 'QJ7', 'K5');
      const oneAce = makeHand('AKJ84', 'KQ6', 'QJ7', '85');
      const twoAces = makeHand('AKJ84', 'AQ6', 'QJ7', '85');
      const threeAces = makeHand('AKJ84', 'AQ6', 'AJ7', '85');
      const fourAces = makeHand('AJ854', 'A62', 'A73', 'A5');

      expect(baselineBot.chooseBid(makeBiddingView('N', zeroAces, bwAuction))).toBe('5C');
      expect(baselineBot.chooseBid(makeBiddingView('N', oneAce, bwAuction))).toBe('5D');
      expect(baselineBot.chooseBid(makeBiddingView('N', twoAces, bwAuction))).toBe('5H');
      expect(baselineBot.chooseBid(makeBiddingView('N', threeAces, bwAuction))).toBe('5S');
      expect(baselineBot.chooseBid(makeBiddingView('N', fourAces, bwAuction))).toBe('5C');
    });

    it('bids 6-level missing <= 1 Ace, 7-level with all 4 Aces & 37+, and signs off at 5-level off 2 Aces', () => {
      const baseBW: BidEntry[] = [
        { seat: 'N', bid: '1NT' },
        { seat: 'E', bid: 'P' },
        { seat: 'S', bid: '2C' },
        { seat: 'W', bid: 'P' },
        { seat: 'N', bid: '2S' },
        { seat: 'E', bid: 'P' },
        { seat: 'S', bid: '4NT' },
        { seat: 'W', bid: 'P' },
      ];

      // Own 1 Ace + partner 5H (2 Aces) = 3 Aces -> 6S
      const oneAce19 = makeHand('AKQ4', 'KQ82', 'KQ74', '5'); // 19 HCP, 1 Ace
      const ans5H: BidEntry[] = [...baseBW, { seat: 'N', bid: '5H' }, { seat: 'E', bid: 'P' }];
      expect(baselineBot.chooseBid(makeBiddingView('S', oneAce19, ans5H))).toBe('6S');

      // Own 1 Ace + partner 5D (1 Ace) = 2 Aces (missing 2!) -> signs off in 5S!
      const ans5D: BidEntry[] = [...baseBW, { seat: 'N', bid: '5D' }, { seat: 'E', bid: 'P' }];
      expect(baselineBot.chooseBid(makeBiddingView('S', oneAce19, ans5D))).toBe('5S');

      // Own 2 Aces + partner 5C (0 Aces) = 2 Aces (missing 2!) -> signs off in 5S!
      const twoAces19 = makeHand('AKQ4', 'AK82', 'QJ74', '5');
      const ans5C: BidEntry[] = [...baseBW, { seat: 'N', bid: '5C' }, { seat: 'E', bid: 'P' }];
      expect(baselineBot.chooseBid(makeBiddingView('S', twoAces19, ans5C))).toBe('5S');

      // Own 2 Aces + partner 5H (2 Aces) = 4 Aces & 21+ HCP + 15 + dist >= 37 -> 7S!
      const twoAces21 = makeHand('AKQ4', 'AK82', 'KQJ4', '5'); // 22 HCP, 2 Aces
      expect(baselineBot.chooseBid(makeBiddingView('S', twoAces21, ans5H))).toBe('7S');

      // Hearts agreed, own 0 Aces + partner 5H (2 Aces) = missing 2 Aces -> passes 5H cleanly!
      const heartsBW5H: BidEntry[] = [
        { seat: 'N', bid: '1NT' },
        { seat: 'E', bid: 'P' },
        { seat: 'S', bid: '2C' },
        { seat: 'W', bid: 'P' },
        { seat: 'N', bid: '2H' },
        { seat: 'E', bid: 'P' },
        { seat: 'S', bid: '4NT' },
        { seat: 'W', bid: 'P' },
        { seat: 'N', bid: '5H' },
        { seat: 'E', bid: 'P' },
      ];
      const zeroAces18 = makeHand('KQ4', 'KQJ2', 'KQJ4', 'Q5'); // 18 HCP, 0 Aces
      expect(baselineBot.chooseBid(makeBiddingView('S', zeroAces18, heartsBW5H))).toBe('P');
    });
  });

  describe('Competitive raises & Penalty Doubles (preserving Takeout Double)', () => {
    it('raises partner overcalls with 3+ support and competes to 3-level with 9+ fit', () => {
      // Opp opens 1D, partner overcalls 1S, RHO passes
      const overcall1S: BidEntry[] = [
        { seat: 'E', bid: '1D' },
        { seat: 'S', bid: '1S' },
        { seat: 'W', bid: 'P' },
      ];
      // 7 HCP, 3 Spades -> 2S
      const supp3 = makeHand('Q84', 'K752', '863', 'J94');
      expect(baselineBot.chooseBid(makeBiddingView('N', supp3, overcall1S))).toBe('2S');

      // 6 HCP, 4 Spades (9-card fit, Law of Total Tricks!) -> 3S
      const supp4 = makeHand('Q842', 'K75', '863', '974');
      expect(baselineBot.chooseBid(makeBiddingView('N', supp4, overcall1S))).toBe('3S');

      // 14 HCP, 3 Spades -> 4S
      const supp3Strong = makeHand('A84', 'KQ52', '863', 'AJ4');
      expect(baselineBot.chooseBid(makeBiddingView('N', supp3Strong, overcall1S))).toBe('4S');

      // Compete to 3S when opponents bid 3D over 1S - 2S and opener holds 6 Spades (9-card fit)
      const compAuction: BidEntry[] = [
        { seat: 'N', bid: '1S' },
        { seat: 'E', bid: 'P' },
        { seat: 'S', bid: '2S' },
        { seat: 'W', bid: '3D' },
      ];
      const sixS13 = makeHand('AQJ752', 'K83', '62', 'K4');
      expect(baselineBot.chooseBid(makeBiddingView('N', sixS13, compAuction))).toBe('3S');
    });

    it('makes Level 10 Penalty Doubles on trump stacks without breaking Turn-1 Takeout Doubles', () => {
      // Partner opened 1S, RHO overcalled 2H, we hold 4 Hearts with 6 HCP in Hearts (10 HCP total) -> X!
      const overcall2H: BidEntry[] = [
        { seat: 'N', bid: '1S' },
        { seat: 'E', bid: '2H' },
      ];
      const trumpStack = makeHand('74', 'AQ95', 'K842', 'J63'); // 10 HCP, 6 in Hearts
      expect(baselineBot.chooseBid(makeBiddingView('S', trumpStack, overcall2H))).toBe('X');

      // Opener sits for partner's Penalty Double of 2H (does NOT treat it as Takeout Double!)
      const afterPenX: BidEntry[] = [
        ...overcall2H,
        { seat: 'S', bid: 'X' },
        { seat: 'W', bid: 'P' },
      ];
      const opener1S = makeHand('AKJ73', '62', 'Q84', 'K95');
      expect(baselineBot.chooseBid(makeBiddingView('N', opener1S, afterPenX))).toBe('P');

      // Turn-1 Penalty Double against opponent's 3H preempt with trump stack
      const opp3H: BidEntry[] = [{ seat: 'E', bid: '3H' }];
      const turn1Stack = makeHand('A84', 'KQJ5', 'K72', 'J83'); // 14 HCP, 6 in Hearts
      expect(baselineBot.chooseBid(makeBiddingView('S', turn1Stack, opp3H))).toBe('X');

      // Partner sits for Turn-1 Penalty Double of 3H (never pulls 3-level X!)
      const after3HX: BidEntry[] = [
        { seat: 'E', bid: '3H' },
        { seat: 'S', bid: 'X' },
        { seat: 'W', bid: 'P' },
      ];
      const weakPartner = makeHand('9854', '62', 'J843', '752');
      expect(baselineBot.chooseBid(makeBiddingView('N', weakPartner, after3HX))).toBe('P');

      // Turn-1 Takeout Double of 1D STILL works!
      const opp1D: BidEntry[] = [{ seat: 'E', bid: '1D' }];
      const takeout1D = makeHand('AQ84', 'KJ73', '5', 'A942');
      expect(baselineBot.chooseBid(makeBiddingView('S', takeout1D, opp1D))).toBe('X');
    });
  });

  describe('Regression fixes — Overcallers, Blackwood, Opener reopening, 3M & 1NT-6NT', () => {
    it('[P1 #9] distinguishes overcallers from openers (2C overcall, 2H overcall, 1S-1NT overcaller rebid)', () => {
      // (a) Natural 2C overcall must NOT be mistaken for Strong 2C (do NOT blast 3NT with 13 HCP & no Heart stopper)
      const overcall2CAuction: BidEntry[] = [
        { seat: 'W', bid: '1H' },
        { seat: 'N', bid: '2C' },
        { seat: 'E', bid: 'P' },
        { seat: 'S', bid: '3C' },
        { seat: 'W', bid: 'P' },
      ];
      const overcall2CHand = makeHand('AQ6', '543', 'Q8', 'KQ974'); // 13 HCP, 5C, H:543
      expect(
        baselineBot.chooseBid(makeBiddingView('N', overcall2CHand, overcall2CAuction)),
      ).toBe('P');

      // (b) Strong 2H overcall (17 HCP, 6H) must NOT be mistaken for Weak Two -> raises 3H to 4H!
      const overcall2HAuction: BidEntry[] = [
        { seat: 'W', bid: '1S' },
        { seat: 'N', bid: '2H' },
        { seat: 'E', bid: 'P' },
        { seat: 'S', bid: '3H' },
        { seat: 'W', bid: 'P' },
      ];
      const strong2HOvercall = makeHand('K4', 'AKJ962', 'AQ3', '74'); // 17 HCP, 6H
      expect(
        baselineBot.chooseBid(makeBiddingView('N', strong2HOvercall, overcall2HAuction)),
      ).toBe('4H');

      // (c) 1S overcaller over 1C hits overcaller rebid after 1NT (passes 10 HCP 5S-4H, does NOT bid 2H!)
      const overcall1S1NTAuction: BidEntry[] = [
        { seat: 'E', bid: '1C' },
        { seat: 'S', bid: '1S' },
        { seat: 'W', bid: 'P' },
        { seat: 'N', bid: '1NT' },
        { seat: 'E', bid: 'P' },
      ];
      const overcall1S10 = makeHand('KQ964', 'K873', 'Q4', '83'); // 10 HCP, 5S-4H-2-2
      expect(
        baselineBot.chooseBid(makeBiddingView('S', overcall1S10, overcall1S1NTAuction)),
      ).toBe('P');

      // Strong 1S overcaller invites 2NT (16 HCP) and rebids 6-card 2S (14 HCP) via overcaller rebid block
      const overcall1S16 = makeHand('AKJ64', 'K873', 'Q4', 'K3'); // 16 HCP
      expect(
        baselineBot.chooseBid(makeBiddingView('S', overcall1S16, overcall1S1NTAuction)),
      ).toBe('2NT');
      const overcall1S6Card14 = makeHand('AKJ964', 'Q83', 'K4', 'J3'); // 14 HCP, 6S
      expect(
        baselineBot.chooseBid(makeBiddingView('S', overcall1S6Card14, overcall1S1NTAuction)),
      ).toBe('2S');

      // 1NT overcaller still answers Stayman 2C cleanly
      const ntOvercallStayman: BidEntry[] = [
        { seat: 'E', bid: '1D' },
        { seat: 'S', bid: '1NT' },
        { seat: 'W', bid: 'P' },
        { seat: 'N', bid: '2C' },
        { seat: 'E', bid: 'P' },
      ];
      const ntOvercaller4H = makeHand('K94', 'AQ73', 'KJ5', 'Q82'); // 15 HCP, 4H
      expect(
        baselineBot.chooseBid(makeBiddingView('S', ntOvercaller4H, ntOvercallStayman)),
      ).toBe('2H');
    });

    it('[P1 #10] Blackwood 4NT: decodes 5C as 4 Aces on 24+0A, never bids 5NT off 2 Aces, and guards quantitative 4NT', () => {
      // (a) S:1S (16 HCP, 4 Aces) N:4NT (24 HCP, 0 Aces) S:5C -> N MUST bid 7S (not 5S!)
      const oneSFourNT: BidEntry[] = [
        { seat: 'S', bid: '1S' },
        { seat: 'W', bid: 'P' },
        { seat: 'N', bid: '4NT' },
        { seat: 'E', bid: 'P' },
      ];
      const fourAces1S = makeHand('A9752', 'A84', 'A63', 'A2'); // 16 HCP, 4 Aces, 5S
      expect(
        baselineBot.chooseBid(makeBiddingView('S', fourAces1S, oneSFourNT)),
      ).toBe('5C');

      const bw5CAuction: BidEntry[] = [
        ...oneSFourNT,
        { seat: 'S', bid: '5C' },
        { seat: 'W', bid: 'P' },
      ];
      // Works even with 3-card Spade support (0 distBonus) because 4 partner Aces = >= 16 HCP floor!
      const zeroAces24_3S = makeHand('KQJ', 'KQJ4', 'KQJ', 'KQJ'); // 24 HCP, 0 Aces, 3S
      const zeroAces24_4S = makeHand('KQJ4', 'KQJ', 'KQJ', 'KQJ'); // 24 HCP, 0 Aces, 4S
      expect(
        baselineBot.chooseBid(makeBiddingView('N', zeroAces24_3S, bw5CAuction)),
      ).toBe('7S');
      expect(
        baselineBot.chooseBid(makeBiddingView('N', zeroAces24_4S, bw5CAuction)),
      ).toBe('7S');

      // (b) Minor fit Blackwood safety: never launch 4NT in Clubs with 0 Aces, and never sign off in 5NT off 2 Aces!
      const minorFitAuction: BidEntry[] = [
        { seat: 'S', bid: '1D' },
        { seat: 'W', bid: 'P' },
        { seat: 'N', bid: '2C' },
        { seat: 'E', bid: 'P' },
        { seat: 'S', bid: '3C' },
        { seat: 'W', bid: 'P' },
      ];
      const zeroAces19_6C = makeHand('KQ4', 'KQ', 'QJ', 'KQJ864'); // 19 HCP, 0 Aces, 6C unbalanced
      expect(
        baselineBot.chooseBid(makeBiddingView('N', zeroAces19_6C, minorFitAuction)),
      ).toBe('5C');

      // Even if 4NT was already asked and partner answered 5H (past 5C, off 2 Aces), pass instead of 5NT!
      const trapped5HAuction: BidEntry[] = [
        ...minorFitAuction,
        { seat: 'N', bid: '4NT' },
        { seat: 'E', bid: 'P' },
        { seat: 'S', bid: '5H' },
        { seat: 'W', bid: 'P' },
      ];
      expect(
        baselineBot.chooseBid(makeBiddingView('N', zeroAces19_6C, trapped5HAuction)),
      ).toBe('P');

      // With 2 own Aces in Clubs, 4NT Blackwood IS safe (0 from partner = pass 5C; 1+ = 6C/7C)
      const twoAces19_6C = makeHand('AQ4', 'KQ', '98', 'AKJ864'); // 19 HCP, 2 Aces, 6C
      expect(
        baselineBot.chooseBid(makeBiddingView('N', twoAces19_6C, minorFitAuction)),
      ).toBe('4NT');

      // (c) Quantitative 4NT is NEVER answered as Blackwood!
      const quant1C1NTAuction: BidEntry[] = [
        { seat: 'S', bid: '1C' },
        { seat: 'W', bid: 'P' },
        { seat: 'N', bid: '1NT' },
        { seat: 'E', bid: 'P' },
        { seat: 'S', bid: '4NT' },
        { seat: 'W', bid: 'P' },
      ];
      const quant1NTResp8 = makeHand('A84', 'A73', '9652', '842'); // 8 HCP, 2 Aces
      const quant1NTResp10 = makeHand('A84', 'A73', 'Q652', '842'); // 10 HCP, 2 Aces
      expect(
        baselineBot.chooseBid(makeBiddingView('N', quant1NTResp8, quant1C1NTAuction)),
      ).toBe('P');
      expect(
        baselineBot.chooseBid(makeBiddingView('N', quant1NTResp10, quant1C1NTAuction)),
      ).toBe('6NT');

      const quant1NTAuction: BidEntry[] = [
        { seat: 'S', bid: '1NT' },
        { seat: 'W', bid: 'P' },
        { seat: 'N', bid: '4NT' },
        { seat: 'E', bid: 'P' },
      ];
      const opener1NT15_2A = makeHand('A84', 'AQ7', 'K963', 'Q52'); // 15 HCP, 2 Aces
      const opener1NT17_3A = makeHand('A84', 'AQ7', 'K963', 'A52'); // 17 HCP, 3 Aces
      expect(
        baselineBot.chooseBid(makeBiddingView('S', opener1NT15_2A, quant1NTAuction)),
      ).toBe('P');
      expect(
        baselineBot.chooseBid(makeBiddingView('S', opener1NT17_3A, quant1NTAuction)),
      ).toBe('6NT');

      const quant2NTAuction: BidEntry[] = [
        { seat: 'S', bid: '2NT' },
        { seat: 'W', bid: 'P' },
        { seat: 'N', bid: '4NT' },
        { seat: 'E', bid: 'P' },
      ];
      const opener2NT20_3A = makeHand('AK4', 'AJ7', 'KJ63', 'A52'); // 20 HCP, 3 Aces
      const opener2NT21_3A = makeHand('AK4', 'AQ7', 'KJ63', 'A52'); // 21 HCP, 3 Aces
      expect(
        baselineBot.chooseBid(makeBiddingView('S', opener2NT20_3A, quant2NTAuction)),
      ).toBe('P');
      expect(
        baselineBot.chooseBid(makeBiddingView('S', opener2NT21_3A, quant2NTAuction)),
      ).toBe('6NT');

      const quantStaymanDenial: BidEntry[] = [
        { seat: 'S', bid: '1NT' },
        { seat: 'W', bid: 'P' },
        { seat: 'N', bid: '2C' },
        { seat: 'E', bid: 'P' },
        { seat: 'S', bid: '2D' },
        { seat: 'W', bid: 'P' },
        { seat: 'N', bid: '4NT' },
        { seat: 'E', bid: 'P' },
      ];
      expect(
        baselineBot.chooseBid(makeBiddingView('S', opener1NT15_2A, quantStaymanDenial)),
      ).toBe('P');
    });

    it('[P1 #11] strong openers act over cheap opponent overcalls even when partner passes', () => {
      // Strong 2C (27 HCP) vs 2H overcall when partner passes -> NEVER sells out undoubled!
      const strong2COvercalled: BidEntry[] = [
        { seat: 'S', bid: '2C' },
        { seat: 'W', bid: '2H' },
        { seat: 'N', bid: 'P' },
        { seat: 'E', bid: 'P' },
      ];
      const monster2C27Bal = makeHand('AKQ4', 'AK', 'AKJ3', 'K72'); // 27 HCP, balanced, H-AK
      expect(
        baselineBot.chooseBid(makeBiddingView('S', monster2C27Bal, strong2COvercalled)),
      ).toBe('3NT');

      const monster2C27Stack = makeHand('AKJ', 'AKQ2', 'AK3', 'K72'); // 27 HCP, 4H AKQ2
      expect(
        baselineBot.chooseBid(makeBiddingView('S', monster2C27Stack, strong2COvercalled)),
      ).toBe('X');

      const monster2C27_6S = makeHand('AKQJ54', 'AK', 'AK3', 'K2'); // 27 HCP, 6S
      expect(
        baselineBot.chooseBid(makeBiddingView('S', monster2C27_6S, strong2COvercalled)),
      ).toBe('4S');

      // Strong 1-level openers (18+ HCP) reopen with 6-card suit, 2nd suit, 2NT, or penalty stack
      const oneSOver2D: BidEntry[] = [
        { seat: 'S', bid: '1S' },
        { seat: 'W', bid: '2D' },
        { seat: 'N', bid: 'P' },
        { seat: 'E', bid: 'P' },
      ];
      const opener1S19_6S = makeHand('AKQJ54', 'A83', 'KQ', '74'); // 19 HCP, 6S
      expect(
        baselineBot.chooseBid(makeBiddingView('S', opener1S19_6S, oneSOver2D)),
      ).toBe('2S');

      const oneHOver1S: BidEntry[] = [
        { seat: 'S', bid: '1H' },
        { seat: 'W', bid: '1S' },
        { seat: 'N', bid: 'P' },
        { seat: 'E', bid: 'P' },
      ];
      const opener1H18_5H4D = makeHand('Q4', 'AKQ73', 'AQJ4', '73'); // 18 HCP, 5H-4D
      expect(
        baselineBot.chooseBid(makeBiddingView('S', opener1H18_5H4D, oneHOver1S)),
      ).toBe('2D');

      const oneDOver1S: BidEntry[] = [
        { seat: 'S', bid: '1D' },
        { seat: 'W', bid: '1S' },
        { seat: 'N', bid: 'P' },
        { seat: 'E', bid: 'P' },
      ];
      const opener1D19Bal = makeHand('AQ4', 'AK3', 'KJ74', 'Q82'); // 19 HCP, bal, S-AQ
      expect(
        baselineBot.chooseBid(makeBiddingView('S', opener1D19Bal, oneDOver1S)),
      ).toBe('2NT');

      const oneSOver2H: BidEntry[] = [
        { seat: 'S', bid: '1S' },
        { seat: 'W', bid: '2H' },
        { seat: 'N', bid: 'P' },
        { seat: 'E', bid: 'P' },
      ];
      const opener1S18HStack = makeHand('AKJ54', 'AQJ2', 'K4', '73'); // 18 HCP, 4H AQJ2
      expect(
        baselineBot.chooseBid(makeBiddingView('S', opener1S18HStack, oneSOver2H)),
      ).toBe('X');

      // Minimum 1-level opener & Weak Two opener still pass safely
      const minOpener1H13 = makeHand('K84', 'AK753', 'Q62', 'J4'); // 13 HCP
      expect(
        baselineBot.chooseBid(makeBiddingView('S', minOpener1H13, oneHOver1S)),
      ).toBe('P');

      const weak2HOver2S: BidEntry[] = [
        { seat: 'S', bid: '2H' },
        { seat: 'W', bid: '2S' },
        { seat: 'N', bid: 'P' },
        { seat: 'E', bid: 'P' },
      ];
      const weak2HHand = makeHand('753', 'AJ9642', 'K8', '63');
      expect(
        baselineBot.chooseBid(makeBiddingView('S', weak2HHand, weak2HOver2S)),
      ).toBe('P');
    });

    it('[P1 #12] guards 3M -> 4M acceptance against competitive LOTT raises and non-1NT non-fits', () => {
      // Competitive LOTT raise over 1H overcall: 14 HCP must PASS (not bid 4H opposite 5-HCP LOTT 3H!)
      const lottOvercall3H: BidEntry[] = [
        { seat: 'W', bid: '1D' },
        { seat: 'N', bid: '1H' },
        { seat: 'E', bid: 'P' },
        { seat: 'S', bid: '3H' },
        { seat: 'W', bid: 'P' },
      ];
      const overcall1H14 = makeHand('A84', 'AK753', 'Q62', 'J4'); // 14 HCP, 5H
      expect(
        baselineBot.chooseBid(makeBiddingView('N', overcall1H14, lottOvercall3H)),
      ).toBe('P');

      // Competitive LOTT raise over 1H opening after 2D overcall: 14 HCP passes
      const lottOpener3H: BidEntry[] = [
        { seat: 'N', bid: '1H' },
        { seat: 'E', bid: '2D' },
        { seat: 'S', bid: '3H' },
        { seat: 'W', bid: 'P' },
      ];
      expect(
        baselineBot.chooseBid(makeBiddingView('N', overcall1H14, lottOpener3H)),
      ).toBe('P');

      // Uncontested 1H - 3H limit raise (10–12 dummyPts): 14 HCP STILL accepts -> 4H!
      const uncontested3H: BidEntry[] = [
        { seat: 'N', bid: '1H' },
        { seat: 'E', bid: 'P' },
        { seat: 'S', bid: '3H' },
        { seat: 'W', bid: 'P' },
      ];
      expect(
        baselineBot.chooseBid(makeBiddingView('N', overcall1H14, uncontested3H)),
      ).toBe('4H');

      // Non-1NT 3H rebid (1C - 1H - 1NT - 3H promises 6+ H): singleton H passes (6-1 fit), doubleton H accepts (6-2 = 8 fit)
      const rebid3HAuction: BidEntry[] = [
        { seat: 'N', bid: '1C' },
        { seat: 'E', bid: 'P' },
        { seat: 'S', bid: '1H' },
        { seat: 'W', bid: 'P' },
        { seat: 'N', bid: '1NT' },
        { seat: 'E', bid: 'P' },
        { seat: 'S', bid: '3H' },
        { seat: 'W', bid: 'P' },
      ];
      const opener1C14SingH = makeHand('AQ84', '7', 'KJ62', 'KJ84'); // 14 HCP, 1H
      const opener1C14TwoH = makeHand('AQ84', '72', 'KJ6', 'KJ84'); // 14 HCP, 2H
      expect(
        baselineBot.chooseBid(makeBiddingView('N', opener1C14SingH, rebid3HAuction)),
      ).toBe('P');
      expect(
        baselineBot.chooseBid(makeBiddingView('N', opener1C14TwoH, rebid3HAuction)),
      ).toBe('4H');
    });

    it('[P2 #13] does not blast direct 1NT - 6NT on 17 HCP with <= 1 Ace (invites 4NT instead)', () => {
      const ntAuction: BidEntry[] = [
        { seat: 'S', bid: '1NT' },
        { seat: 'W', bid: 'P' },
      ];
      // Exact repro: 17 HCP with only 1 Ace invites quantitatively with 4NT (never jumps straight to 6NT!)
      const resp17_1A_Bal = makeHand('KQJ', 'A84', 'J63', 'KQJ2'); // 17 HCP, 1 Ace
      expect(
        baselineBot.chooseBid(makeBiddingView('N', resp17_1A_Bal, ntAuction)),
      ).toBe('4NT');

      // Minimum 15 HCP 1NT opener with 1 Ace declines quantitative 4NT -> plays 4NT safely!
      const oneNT15_1A = makeHand('A84', 'KQJ', 'KQ63', '952'); // 15 HCP, 1 Ace
      const afterQuant4NT: BidEntry[] = [
        ...ntAuction,
        { seat: 'N', bid: '4NT' },
        { seat: 'E', bid: 'P' },
      ];
      expect(
        baselineBot.chooseBid(makeBiddingView('S', oneNT15_1A, afterQuant4NT)),
      ).toBe('P');

      // Stayman denial 1NT - 2C - 2D with 17 HCP & 1 Ace also invites 4NT (not 6NT!)
      const staymanDenialAuction: BidEntry[] = [
        { seat: 'S', bid: '1NT' },
        { seat: 'W', bid: 'P' },
        { seat: 'N', bid: '2C' },
        { seat: 'E', bid: 'P' },
        { seat: 'S', bid: '2D' },
        { seat: 'W', bid: 'P' },
      ];
      const resp17_1A_4S = makeHand('KQJ4', 'A84', 'J63', 'KQJ'); // 17 HCP, 1 Ace, 4S
      expect(
        baselineBot.chooseBid(makeBiddingView('N', resp17_1A_4S, staymanDenialAuction)),
      ).toBe('4NT');

      // 18+ HCP (even 1 Ace) or 17 HCP with 2+ Aces still bids 6NT directly
      const resp18_1A_Bal = makeHand('KQJ', 'A84', 'Q63', 'KQJ2'); // 18 HCP, 1 Ace
      const resp17_2A_Bal = makeHand('AQJ', 'A84', '863', 'KQJ2'); // 17 HCP, 2 Aces
      expect(
        baselineBot.chooseBid(makeBiddingView('N', resp18_1A_Bal, ntAuction)),
      ).toBe('6NT');
      expect(
        baselineBot.chooseBid(makeBiddingView('N', resp17_2A_Bal, ntAuction)),
      ).toBe('6NT');
    });
  });
});

describe('bidding engine upgrades — Levels 1–9', () => {
  it('NT stopper awareness: avoids 3NT over 8-card minor fit with worthless short suit when partnerHcp < 14', () => {
    // Own hand: 15 HCP, 2S(74, 0 HCP!)-3H-4D-4C; Partner: 11 HCP, 3S-3H-4D-3C -> combined 26, 8D fit
    const worthlessDoubletonS = makeHand('74', 'AK3', 'KQ94', 'AJ62');
    const ownCounts = { S: 2, H: 3, D: 4, C: 4 };
    const partnerSuits = { S: 3, H: 3, D: 4, C: 3 };

    // Partner has only 11 HCP (< 14): must NOT choose NT!
    expect(
      selectBestStrain(ownCounts, partnerSuits, 26, 5, worthlessDoubletonS, 11).strain,
    ).toBe('D');

    // Level 5 bidding avoids blasting 3NT
    const sheets11 = {
      N: { suits: partnerSuits, hcp: 11, visible: true, revealedByAction: false },
      E: { suits: { S: 4, H: 4, D: 2, C: 3 }, hcp: 7, visible: true, revealedByAction: false },
      S: { suits: ownCounts, hcp: 15, visible: true, revealedByAction: false },
      W: { suits: { S: 4, H: 3, D: 3, C: 3 }, hcp: 7, visible: true, revealedByAction: false },
    };
    const l5Call = baselineBot.chooseBid(
      makeBiddingView('S', worthlessDoubletonS, [], 5, { factSheets: sheets11 }),
    );
    expect(l5Call).not.toBe('3NT');
    expect(l5Call.endsWith('D')).toBe(true);

    // Same hand shape, but partner has 15 HCP (>= 14): likely holds Spade stopper -> picks NT!
    const worthlessDoubleton12 = makeHand('74', 'KQ3', 'KQ94', 'Q862'); // 12 HCP
    expect(
      selectBestStrain(ownCounts, partnerSuits, 27, 5, worthlessDoubleton12, 15).strain,
    ).toBe('NT');
  });

  it('Slam Ace check: caps at game when off likely two Aces, and checks all 4 Aces for 7-level', () => {
    // 18 HCP with ZERO Aces (all K/Q/J!), 5 Spades; partner has 15 HCP, 4 Spades (effective 33+3=36)
    const zeroAces18 = makeHand('KQJ84', 'KQJ', 'KQ7', 'Q5'); // 18 HCP, 0 Aces
    const sheets15 = {
      N: { suits: { S: 4, H: 3, D: 3, C: 3 }, hcp: 15, visible: true, revealedByAction: false },
      E: { suits: { S: 2, H: 4, D: 4, C: 3 }, hcp: 4, visible: true, revealedByAction: false },
      S: { suits: { S: 5, H: 3, D: 3, C: 2 }, hcp: 18, visible: true, revealedByAction: false },
      W: { suits: { S: 2, H: 3, D: 3, C: 5 }, hcp: 3, visible: true, revealedByAction: false },
    };
    // ownAces === 0 && partnerHcp = 15 < 18 -> must cap at game 4S (NOT 6S)!
    expect(
      baselineBot.chooseBid(
        makeBiddingView('S', zeroAces18, [], 7, { factSheets: sheets15 }),
      ),
    ).toBe('4S');

    // Same 0 Aces hand, partner has 18 HCP -> 6S allowed
    const sheets18 = {
      ...sheets15,
      N: { suits: { S: 4, H: 3, D: 3, C: 3 }, hcp: 18, visible: true, revealedByAction: false },
    };
    expect(
      baselineBot.chooseBid(
        makeBiddingView('S', zeroAces18, [], 7, { factSheets: sheets18 }),
      ),
    ).toBe('6S');

    // 7-level check: combined effectivePts >= 37, ownAces === 2 & partnerHcp = 14 (< 16) -> downgrade to 6S!
    const twoAces22 = makeHand('AKQ84', 'AKQ', 'KQ7', 'J5'); // 23 HCP, 2 Aces
    const sheets14 = {
      ...sheets15,
      N: { suits: { S: 4, H: 3, D: 3, C: 3 }, hcp: 14, visible: true, revealedByAction: false },
    };
    expect(
      baselineBot.chooseBid(
        makeBiddingView('S', twoAces22, [], 7, { factSheets: sheets14 }),
      ),
    ).toBe('6S');

    // With all 4 Aces and 37+ combined -> bids 7S!
    const fourAces24 = makeHand('AKQ84', 'AQ3', 'AK7', 'A5'); // 24 HCP, 4 Aces
    expect(
      baselineBot.chooseBid(
        makeBiddingView('S', fourAces24, [], 7, { factSheets: sheets14 }),
      ),
    ).toBe('7S');
  });

  it('Law of Total Tricks in Levels 5–9: competes to 3-level with 9+ fit over opponent 2-level bid', () => {
    // Combined HCP = 19 (10 + 9) + 2 distBonus = 21 (normally targetLevel 2), 9-card Heart fit!
    // Opponents bid 2S -> must compete to 3H!
    const hand9Fit = makeHand('84', 'KQ974', 'A85', 'J62'); // 10 HCP, 5H
    const sheets = {
      N: { suits: { S: 2, H: 4, D: 4, C: 3 }, hcp: 9, visible: true, revealedByAction: false },
      E: { suits: { S: 5, H: 2, D: 3, C: 3 }, hcp: 11, visible: true, revealedByAction: false },
      S: { suits: { S: 2, H: 5, D: 3, C: 3 }, hcp: 10, visible: true, revealedByAction: false },
      W: { suits: { S: 4, H: 2, D: 3, C: 4 }, hcp: 10, visible: true, revealedByAction: false },
    };
    const auction: BidEntry[] = [{ seat: 'E', bid: '2S' }];
    expect(
      baselineBot.chooseBid(
        makeBiddingView('S', hand9Fit, auction, 7, { factSheets: sheets }),
      ),
    ).toBe('3H');
  });

  it('Levels 6–9 trump-stack Penalty Double: doubles 2+ level suit contract with 4+ trumps & >= 5 trump HCP', () => {
    // Opponents have 19 HCP (needed for 2H is 20 -> margin 1, so HCP-only rule does NOT double!).
    // South holds 4 Hearts with AQ105 (6 HCP in Hearts) and combined HCP = 21 -> MUST double 2H!
    const stackHand = makeHand('K84', 'AQT5', 'Q73', '962'); // 11 HCP, 6 in Hearts
    const sheets = {
      N: { suits: { S: 4, H: 1, D: 4, C: 4 }, hcp: 10, visible: true, revealedByAction: false },
      E: { suits: { S: 3, H: 5, D: 3, C: 2 }, hcp: 11, visible: true, revealedByAction: false },
      S: { suits: { S: 3, H: 4, D: 3, C: 3 }, hcp: 11, visible: true, revealedByAction: false },
      W: { suits: { S: 3, H: 3, D: 3, C: 4 }, hcp: 8, visible: true, revealedByAction: false },
    };
    const auction: BidEntry[] = [{ seat: 'E', bid: '2H' }];
    expect(
      baselineBot.chooseBid(
        makeBiddingView('S', stackHand, auction, 7, { factSheets: sheets }),
      ),
    ).toBe('X');

    // Partner sits for South's Penalty Double of 2H (does not pull to 2S/3D partscore)
    const partnerHand = makeHand('AJ73', '6', 'KJ84', 'Q842'); // 10 HCP
    const afterX: BidEntry[] = [
      { seat: 'E', bid: '2H' },
      { seat: 'S', bid: 'X' },
      { seat: 'W', bid: 'P' },
    ];
    expect(
      baselineBot.chooseBid(
        makeBiddingView('N', partnerHand, afterX, 7, { factSheets: sheets }),
      ),
    ).toBe('P');
  });

  it('Levels 6–9 penalty doubler stands ground and passes after opponent Redoubles (XX)', () => {
    // South doubled 2H for penalty holding 5 Hearts (H:KQ952), and East redoubled (XX).
    // South MUST stand ground and pass 2H XX (never pull own penalty double to 2S!).
    const stackHand = makeHand('AJ94', 'KQ952', '84', '63'); // 10 HCP, 5 Hearts (5 trump HCP)
    const partnerHand = makeHand('KQ72', '7', 'QJ93', 'J852'); // 9 HCP, 4 Spades (8-card Spade fit)
    const sheets = {
      N: { suits: { S: 4, H: 1, D: 4, C: 4 }, hcp: 9, visible: true, revealedByAction: false },
      E: { suits: { S: 2, H: 5, D: 3, C: 3 }, hcp: 13, visible: true, revealedByAction: false },
      S: { suits: { S: 4, H: 5, D: 2, C: 2 }, hcp: 10, visible: true, revealedByAction: false },
      W: { suits: { S: 3, H: 2, D: 4, C: 4 }, hcp: 8, visible: true, revealedByAction: false },
    };
    const afterXXForS: BidEntry[] = [
      { seat: 'E', bid: '2H' },
      { seat: 'S', bid: 'X' },
      { seat: 'W', bid: 'P' },
      { seat: 'N', bid: 'P' },
      { seat: 'E', bid: 'XX' },
    ];
    expect(
      baselineBot.chooseBid(
        makeBiddingView('S', stackHand, afterXXForS, 9, { factSheets: sheets }),
      ),
    ).toBe('P');

    // Partner also stands ground after opponent Redoubles South's penalty double
    const afterXXForN: BidEntry[] = [
      { seat: 'E', bid: '2H' },
      { seat: 'S', bid: 'X' },
      { seat: 'W', bid: 'XX' },
    ];
    expect(
      baselineBot.chooseBid(
        makeBiddingView('N', partnerHand, afterXXForN, 9, { factSheets: sheets }),
      ),
    ).toBe('P');

    // Exact natural Level 9 seed 108255 (dealer W, dealNumber 16): South must NOT pull own X after XX
    let state = createGame({
      mode: 'bidding',
      level: 9,
      dealer: 'W',
      dealNumber: 16,
      seed: 108255,
    });
    let steps = 0;
    while (state.phase === 'bidding' && steps < 60) {
      const view = sanitizeViewForSeat(state, state.currentTurn);
      const bid = baselineBot.chooseBid(view);
      expect(view.legalBids).toContain(bid);
      state = applyBid(state, state.currentTurn, bid);
      steps++;
    }
    expect(state.phase).toBe('playing');
    const xxIdx = state.auction.findIndex((e) => e.bid === 'XX');
    if (xxIdx !== -1) {
      // After opponent's XX of our penalty double, the doubler must pass rather than pull
      expect(state.auction[xxIdx + 1]?.bid).toBe('P');
    }
  });

  it('terminates cleanly with 0 illegal bids and 0 anti-cheat leaks across 200 full deals (Levels 1–10)', () => {
    let completed = 0;
    let illegal = 0;
    let maxLen = 0;

    for (const level of HANDZ_LEVELS) {
      for (let d = 0; d < 20; d++) {
        let state = createGame({
          mode: 'bidding',
          level,
          dealNumber: d + 1,
          seed: 70000 + level * 1000 + d * 43,
        });
        let steps = 0;
        while (state.phase === 'bidding' && steps < 60) {
          const view = sanitizeViewForSeat(state, state.currentTurn);
          expect(view.allHands).toBeNull();
          const bid = baselineBot.chooseBid(view);
          if (!view.legalBids.includes(bid)) illegal++;
          state = applyBid(state, state.currentTurn, bid);
          steps++;
        }
        expect(steps).toBeLessThan(60);
        maxLen = Math.max(maxLen, state.auction.length);

        if (state.phase === 'choose_strain') {
          const winner = state.highestBid!.seat;
          const strain = baselineBot.chooseStrain(sanitizeViewForSeat(state, winner));
          state = applyChooseStrain(state, winner, strain);
        }
        expect(state.phase).toBe('playing');
        completed++;
      }
    }

    expect(completed).toBe(200);
    expect(illegal).toBe(0);
    expect(maxLen).toBeLessThan(40);
  });
});
