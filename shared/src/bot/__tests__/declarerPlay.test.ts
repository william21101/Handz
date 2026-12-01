import { describe, expect, it } from 'vitest';
import { baselineBot } from '../baselineBot.js';
import { buildCardTracker, chooseHeuristicCard } from '../cardPlay.js';
import type {
  Card,
  CompletedTrick,
  Rank,
  SanitizedGameView,
  Seat,
  Suit,
} from '../../types.js';

function c(suit: Suit, rank: Rank): Card {
  return { suit, rank };
}

function makeDeclarerView(
  overrides: Partial<SanitizedGameView>,
): SanitizedGameView {
  return {
    viewerSeat: 'S',
    yourHand: [],
    dummySeat: 'N',
    dummyHand: [],
    allHands: null,
    cardCounts: { N: 8, E: 8, S: 8, W: 8 },
    factSheets: null,
    factSheetsFlipped: false,
    legalCards: [],
    legalBids: [],
    canAct: true,
    activeControlSeat: 'S',
    contract: {
      level: 4,
      strain: 'S',
      declarer: 'S',
      doubled: 'none',
      vulnerable: false,
    },
    auction: [],
    highestBid: null,
    currentTurn: 'S',
    currentTrick: [],
    lastTrick: null,
    completedTricks: [],
    completedTricksCount: 1,
    dummyRevealed: true,
    nsTricks: 1,
    ewTricks: 0,
    score: null,
    mode: 'bidding',
    level: 9,
    vulnerability: 'none',
    phase: 'playing',
    dealer: 'S',
    dealNumber: 1,
    seed: null,
    ...overrides,
  };
}

/**
 * Helper to construct completed tricks containing specific cards so CardTracker
 * knows exactly which cards have been played (and optionally which seats are void).
 */
function makeCompletedTrick(
  index: number,
  leader: Seat,
  winner: Seat,
  plays: Array<{ seat: Seat; card: Card }>,
): CompletedTrick {
  return { index, leader, winner, plays };
}

describe('Declarer play heuristics (early & mid-game)', () => {
  describe('1. Short-hand ruffing before drawing trumps & lone master trump', () => {
    it('leads a non-master side-suit loser to ruff in the short trump hand BEFORE drawing trumps', () => {
      // 4S by South (5-3 fit): South holds AKQ85 of Spades and 2 Heart losers (9, 4);
      // Dummy (short trump hand, 3 Spades) is VOID in Hearts.
      // Drawing 3 rounds of trumps would strip Dummy's trumps — must ruff Hearts first!
      const southHand: Card[] = [
        c('S', 14), c('S', 13), c('S', 12), c('S', 8), c('S', 5),
        c('H', 9), c('H', 4),
        c('D', 14), c('D', 7),
        c('C', 8),
      ];
      const dummyHand: Card[] = [
        c('S', 7), c('S', 6), c('S', 3),
        // Void in Hearts!
        c('D', 13), c('D', 6), c('D', 3),
        c('C', 14), c('C', 9), c('C', 5), c('C', 2),
      ];

      const view = makeDeclarerView({
        contract: { level: 4, strain: 'S', declarer: 'S' },
        yourHand: southHand,
        dummyHand,
        legalCards: southHand,
        cardCounts: { N: 10, E: 10, S: 10, W: 10 },
        completedTricksCount: 3,
      });

      const play = baselineBot.chooseCard(view);
      expect(play).toEqual(c('H', 4));
    });

    it('ruffs in opposite hand before drawing trumps in an equal 4-4 trump fit with side void', () => {
      const southHand: Card[] = [
        c('S', 14), c('S', 13), c('S', 9), c('S', 5),
        c('D', 8), c('D', 3),
        c('H', 14), c('H', 6),
        c('C', 7),
      ];
      const dummyHand: Card[] = [
        c('S', 12), c('S', 10), c('S', 6), c('S', 2),
        // Void in Diamonds!
        c('H', 13), c('H', 5), c('H', 2),
        c('C', 14), c('C', 4),
      ];

      const view = makeDeclarerView({
        contract: { level: 4, strain: 'S', declarer: 'S' },
        yourHand: southHand,
        dummyHand,
        legalCards: southHand,
        cardCounts: { N: 9, E: 9, S: 9, W: 9 },
        completedTricksCount: 4,
      });

      expect(chooseHeuristicCard(view)).toEqual(c('D', 3));
    });

    it('does NOT waste a short-hand trump ruffing our own side-suit master; draws trumps instead', () => {
      // Dummy is void in Hearts, but South holds only H-A (already a master!) -> draw trumps!
      const southHand: Card[] = [
        c('S', 14), c('S', 13), c('S', 9), c('S', 5), c('S', 2),
        c('H', 14),
        c('D', 8), c('D', 4),
      ];
      const dummyHand: Card[] = [
        c('S', 10), c('S', 7), c('S', 3),
        c('D', 9), c('D', 5), c('D', 2),
        c('C', 8), c('C', 4),
      ];

      const view = makeDeclarerView({
        contract: { level: 4, strain: 'S', declarer: 'S' },
        yourHand: southHand,
        dummyHand,
        legalCards: southHand,
        cardCounts: { N: 8, E: 8, S: 8, W: 8 },
        completedTricksCount: 5,
      });

      expect(chooseHeuristicCard(view)).toEqual(c('S', 14));
    });

    it('does NOT interrupt trump drawing to ruff in the LONG trump hand', () => {
      // Dummy (short trump hand, 3 Spades) is on lead; South (LONG trump hand, 5 Spades) is void in Clubs.
      // Dummy should draw trumps instead of tapping South's long trump hand!
      const southHand: Card[] = [
        c('S', 14), c('S', 13), c('S', 12), c('S', 9), c('S', 5),
        c('H', 8), c('H', 4),
        c('D', 7),
      ];
      const dummyHand: Card[] = [
        c('S', 7), c('S', 6), c('S', 2),
        c('H', 9), c('H', 3),
        c('D', 8),
        c('C', 6), c('C', 3),
      ];

      const view = makeDeclarerView({
        viewerSeat: 'S',
        currentTurn: 'N', // Dummy on lead
        contract: { level: 4, strain: 'S', declarer: 'S' },
        yourHand: southHand,
        dummyHand,
        legalCards: dummyHand,
        cardCounts: { N: 8, E: 8, S: 8, W: 8 },
        completedTricksCount: 5,
      });

      const play = chooseHeuristicCard(view);
      expect(play.suit).toBe('S');
    });

    it('does NOT draw trumps when opponents hold only 1 remaining trump and it is a lone master (e.g., lone Ace vs QJ9)', () => {
      // All Spades except S-A (unseen) and our S: QJ9 + 86 have been played!
      // Specifically played Spades: K, 10, 7, 5, 4, 3, 2 (leaving unseen: [14] only!)
      const completedTricks: CompletedTrick[] = [
        makeCompletedTrick(0, 'S', 'S', [
          { seat: 'S', card: c('S', 13) },
          { seat: 'W', card: c('S', 4) },
          { seat: 'N', card: c('S', 2) },
          { seat: 'E', card: c('S', 5) },
        ]),
        makeCompletedTrick(1, 'S', 'S', [
          { seat: 'S', card: c('S', 10) },
          { seat: 'W', card: c('S', 3) },
          { seat: 'N', card: c('S', 7) },
          { seat: 'E', card: c('H', 2) }, // East showed out of Spades; West holds lone S-A!
        ]),
      ];

      const southHand: Card[] = [
        c('S', 12), c('S', 11), c('S', 9),
        c('D', 14), c('D', 13), c('D', 6),
        c('C', 8), c('C', 4),
      ];
      const dummyHand: Card[] = [
        c('S', 8), c('S', 6),
        c('D', 7), c('D', 4), c('D', 2),
        c('C', 9), c('C', 5), c('C', 3),
      ];

      const view = makeDeclarerView({
        contract: { level: 4, strain: 'S', declarer: 'S' },
        yourHand: southHand,
        dummyHand,
        legalCards: southHand,
        completedTricks,
        completedTricksCount: 2,
        cardCounts: { N: 8, E: 8, S: 8, W: 8 },
      });

      // Verify tracker sees exactly 1 unseen trump (S-A)
      const tracker = buildCardTracker(view);
      expect(tracker.unseenBySuit.S).toEqual([14]);

      // Must NOT crash two trumps into opponents' lone S-A — cash side winners (D-A) first!
      const play = baselineBot.chooseCard(view);
      expect(play).toEqual(c('D', 14));
    });

    it('DOES draw opponents lone remaining trump when we hold a higher master trump', () => {
      // Opponents hold lone S-K (13), while South holds S-A Q 9 (14 > 13) -> pull their King with S-A!
      const completedTricks: CompletedTrick[] = [
        makeCompletedTrick(0, 'S', 'S', [
          { seat: 'S', card: c('S', 11) },
          { seat: 'W', card: c('S', 4) },
          { seat: 'N', card: c('S', 2) },
          { seat: 'E', card: c('S', 5) },
        ]),
        makeCompletedTrick(1, 'S', 'S', [
          { seat: 'S', card: c('S', 10) },
          { seat: 'W', card: c('S', 3) },
          { seat: 'N', card: c('S', 7) },
          { seat: 'E', card: c('H', 2) },
        ]),
      ];

      const southHand: Card[] = [
        c('S', 14), c('S', 12), c('S', 9),
        c('D', 14), c('D', 13), c('D', 6),
        c('C', 8), c('C', 4),
      ];
      const dummyHand: Card[] = [
        c('S', 8), c('S', 6),
        c('D', 7), c('D', 4), c('D', 2),
        c('C', 9), c('C', 5), c('C', 3),
      ];

      const view = makeDeclarerView({
        contract: { level: 4, strain: 'S', declarer: 'S' },
        yourHand: southHand,
        dummyHand,
        legalCards: southHand,
        completedTricks,
        completedTricksCount: 2,
        cardCounts: { N: 8, E: 8, S: 8, W: 8 },
      });

      const tracker = buildCardTracker(view);
      expect(tracker.unseenBySuit.S).toEqual([13]);

      expect(chooseHeuristicCard(view)).toEqual(c('S', 14));
    });
  });

  describe('2. Unblocking & Entry Management', () => {
    it('cashes high honors from the SHORTER side first to unblock (KQ opposite AJ1092)', () => {
      // South holds D: KQ (short side) AND an unrelated master H-A; Dummy holds D: AJ1092 (long side)
      const southHand: Card[] = [
        c('D', 13), c('D', 12),
        c('H', 14), c('H', 5),
        c('S', 8), c('S', 4),
        c('C', 7), c('C', 3),
      ];
      const dummyHand: Card[] = [
        c('D', 14), c('D', 11), c('D', 10), c('D', 9), c('D', 2),
        c('H', 7), c('H', 3),
        c('C', 9),
      ];

      const view = makeDeclarerView({
        contract: { level: 3, strain: 'NT', declarer: 'S' },
        yourHand: southHand,
        dummyHand,
        legalCards: southHand,
        cardCounts: { N: 8, E: 8, S: 8, W: 8 },
        completedTricksCount: 5,
      });

      // Must cash D-K from the shorter side first to unblock Diamonds!
      expect(baselineBot.chooseCard(view)).toEqual(c('D', 13));
    });

    it('leads low from the LONGER side (AJ1092) to unblock partner shorter-hand KQ first', () => {
      // South (on lead) holds D: AJ1092 (long side); Dummy holds D: KQ (short side)
      const southHand: Card[] = [
        c('D', 14), c('D', 11), c('D', 10), c('D', 9), c('D', 2),
        c('H', 8), c('H', 4),
        c('C', 7),
      ];
      const dummyHand: Card[] = [
        c('D', 13), c('D', 12),
        c('H', 7), c('H', 3),
        c('S', 9), c('S', 5),
        c('C', 8), c('C', 4),
      ];

      const view = makeDeclarerView({
        contract: { level: 3, strain: 'NT', declarer: 'S' },
        yourHand: southHand,
        dummyHand,
        legalCards: southHand,
        cardCounts: { N: 8, E: 8, S: 8, W: 8 },
        completedTricksCount: 5,
      });

      // Must lead D-2 toward Dummy's KQ instead of blocking with D-A!
      expect(baselineBot.chooseCard(view)).toEqual(c('D', 2));
    });

    it('overtakes partner last honor in 3rd seat when partner has no outside entry, but ducks when an outside entry exists', () => {
      // Trick 1: South already cashed D-K. Trick 2: South leads last D-Q, West plays D-5.
      // Dummy (3rd seat) holds D: AJ109 (all masters against unseen 8,7,6,4,3).
      const trick1 = makeCompletedTrick(0, 'S', 'S', [
        { seat: 'S', card: c('D', 13) },
        { seat: 'W', card: c('D', 3) },
        { seat: 'N', card: c('D', 2) },
        { seat: 'E', card: c('D', 4) },
      ]);

      // Case A: South has NO outside entry to Dummy -> Dummy MUST overtake D-Q with D-A to run J109!
      const noEntryView = makeDeclarerView({
        viewerSeat: 'S',
        currentTurn: 'N',
        contract: { level: 3, strain: 'NT', declarer: 'S' },
        completedTricks: [trick1],
        completedTricksCount: 1,
        currentTrick: [
          { seat: 'S', card: c('D', 12) },
          { seat: 'W', card: c('D', 5) },
        ],
        yourHand: [
          c('H', 8), c('H', 4), c('S', 7), c('S', 3), c('C', 9), c('C', 5), c('C', 2),
        ],
        dummyHand: [
          c('D', 14), c('D', 11), c('D', 10), c('D', 9),
          c('H', 6), c('S', 5), c('C', 6), c('C', 4),
        ],
        legalCards: [c('D', 14), c('D', 11), c('D', 10), c('D', 9)],
      });
      expect(chooseHeuristicCard(noEntryView)).toEqual(c('D', 14));

      // Case B: South DOES have an outside entry (H-4 to Dummy's H-A) -> Dummy ducks D-9 to win all 5 Diamond tricks!
      const withEntryView = makeDeclarerView({
        viewerSeat: 'S',
        currentTurn: 'N',
        contract: { level: 3, strain: 'NT', declarer: 'S' },
        completedTricks: [trick1],
        completedTricksCount: 1,
        currentTrick: [
          { seat: 'S', card: c('D', 12) },
          { seat: 'W', card: c('D', 5) },
        ],
        yourHand: [
          c('H', 8), c('H', 4), c('S', 7), c('S', 3), c('C', 9), c('C', 5), c('C', 2),
        ],
        dummyHand: [
          c('D', 14), c('D', 11), c('D', 10), c('D', 9),
          c('H', 14), c('S', 5), c('C', 6), c('C', 4),
        ],
        legalCards: [c('D', 14), c('D', 11), c('D', 10), c('D', 9)],
      });
      expect(chooseHeuristicCard(withEntryView)).toEqual(c('D', 9));
    });

    it('avoids cashing our LAST entry (H-A) before establishing our long suit (C: KQJ109 missing A)', () => {
      // Dummy is on lead in 3NT with H-A 2 (sole outside entry!) and C: KQJ109 (C-A unseen!).
      // South holds singleton C-5 and H: 6 4.
      // Dummy MUST lead C-K to knock out C-A FIRST instead of cashing H-A!
      const southHand: Card[] = [
        c('H', 6), c('H', 4),
        c('C', 5),
        c('S', 14), c('S', 8), c('S', 5),
        c('D', 9), c('D', 6), c('D', 3),
      ];
      const dummyHand: Card[] = [
        c('H', 14), c('H', 2),
        c('C', 13), c('C', 12), c('C', 11), c('C', 10), c('C', 9),
        c('S', 7), c('S', 4),
      ];

      const view = makeDeclarerView({
        viewerSeat: 'S',
        currentTurn: 'N', // Dummy on lead
        contract: { level: 3, strain: 'NT', declarer: 'S' },
        yourHand: southHand,
        dummyHand,
        legalCards: dummyHand,
        cardCounts: { N: 9, E: 9, S: 9, W: 9 },
        completedTricksCount: 4,
      });

      expect(baselineBot.chooseCard(view)).toEqual(c('C', 13));
    });

    it('avoids crashing partner sole entry (singleton H-K) and crosses to run partner established long suit', () => {
      // C-A and C-K already played -> Dummy's C: QJ1098 are ALL established masters!
      // South is void in Clubs, holds H: A 4 opposite Dummy's singleton H-K (sole entry!).
      // South MUST lead H-4 to H-K (NOT cash H-A and crush H-K!).
      const trick1 = makeCompletedTrick(0, 'S', 'W', [
        { seat: 'S', card: c('C', 2) },
        { seat: 'W', card: c('C', 14) },
        { seat: 'N', card: c('C', 3) },
        { seat: 'E', card: c('C', 4) },
      ]);
      const trick2 = makeCompletedTrick(1, 'W', 'W', [
        { seat: 'W', card: c('C', 13) },
        { seat: 'N', card: c('C', 5) },
        { seat: 'E', card: c('C', 6) },
        { seat: 'S', card: c('D', 2) },
      ]);

      const southHand: Card[] = [
        c('H', 14), c('H', 4),
        c('D', 9), c('D', 6), c('D', 3),
        c('S', 8), c('S', 5), c('S', 2),
      ];
      const dummyHand: Card[] = [
        c('H', 13),
        c('C', 12), c('C', 11), c('C', 10), c('C', 9), c('C', 8),
        c('D', 7), c('D', 4),
      ];

      const view = makeDeclarerView({
        contract: { level: 3, strain: 'NT', declarer: 'S' },
        yourHand: southHand,
        dummyHand,
        legalCards: southHand,
        completedTricks: [trick1, trick2],
        completedTricksCount: 2,
        cardCounts: { N: 8, E: 8, S: 8, W: 8 },
      });

      expect(baselineBot.chooseCard(view)).toEqual(c('H', 4));
    });

    it('avoids burning partner sole outside entry suit before establishing partner long suit from declarer hand', () => {
      // South is on lead with H: A 4 (partner holds H: K 2 as sole entry!) and singleton C-5.
      // Dummy holds C: KQJ109 (C-A unseen!). South must lead C-5 first instead of touching Hearts!
      const southHand: Card[] = [
        c('H', 14), c('H', 4),
        c('C', 5),
        c('S', 8), c('S', 5), c('S', 2),
        c('D', 9), c('D', 6), c('D', 3),
      ];
      const dummyHand: Card[] = [
        c('H', 13), c('H', 2),
        c('C', 13), c('C', 12), c('C', 11), c('C', 10), c('C', 9),
        c('S', 7), c('D', 4),
      ];

      const view = makeDeclarerView({
        contract: { level: 3, strain: 'NT', declarer: 'S' },
        yourHand: southHand,
        dummyHand,
        legalCards: southHand,
        cardCounts: { N: 9, E: 9, S: 9, W: 9 },
        completedTricksCount: 4,
      });

      expect(baselineBot.chooseCard(view)).toEqual(c('C', 5));
    });
  });

  describe('3. No Trump Hold-Up Play (Tricks 1–2)', () => {
    it('ducks in 4th seat on Trick 1 with lone Axx stopper opposite xx when lacking 9 immediate winners', () => {
      // 3NT by South, Trick 1: West leads S-4, Dummy plays S-2 (from S: 6 2), East plays S-K.
      // South holds S: A 8 3 (combined 5 <= 6, no K/Q), all side suits stopped, only 5 top winners < 9.
      const southHand: Card[] = [
        c('S', 14), c('S', 8), c('S', 3),
        c('H', 13), c('H', 7), c('H', 4),
        c('D', 13), c('D', 12), c('D', 11), c('D', 5),
        c('C', 14), c('C', 6), c('C', 2),
      ];
      const dummyHandAfterT1: Card[] = [
        c('S', 6), // already played S-2
        c('H', 14), c('H', 5), c('H', 2),
        c('D', 10), c('D', 9), c('D', 3),
        c('C', 13), c('C', 8), c('C', 4), c('C', 3),
        c('H', 8),
      ];

      const view = makeDeclarerView({
        contract: { level: 3, strain: 'NT', declarer: 'S' },
        completedTricks: [],
        completedTricksCount: 0,
        nsTricks: 0,
        ewTricks: 0,
        cardCounts: { N: 12, E: 12, S: 13, W: 12 },
        currentTrick: [
          { seat: 'W', card: c('S', 4) },
          { seat: 'N', card: c('S', 2) },
          { seat: 'E', card: c('S', 13) },
        ],
        yourHand: southHand,
        dummyHand: dummyHandAfterT1,
        legalCards: [c('S', 14), c('S', 8), c('S', 3)],
      });

      // Hold up S-A -> play S-3!
      expect(baselineBot.chooseCard(view)).toEqual(c('S', 3));
    });

    it('ducks in 2nd seat on Trick 1 when LHO leads K (from KQJxx) into Dummy Axx opposite xx', () => {
      const southHand: Card[] = [
        c('S', 6), c('S', 2),
        c('H', 13), c('H', 7), c('H', 4),
        c('D', 13), c('D', 12), c('D', 11), c('D', 5),
        c('C', 14), c('C', 6), c('C', 5), c('C', 2),
      ];
      const dummyHand: Card[] = [
        c('S', 14), c('S', 8), c('S', 3),
        c('H', 14), c('H', 5), c('H', 2),
        c('D', 10), c('D', 9), c('D', 3),
        c('C', 13), c('C', 8), c('C', 4), c('C', 3),
      ];

      const view = makeDeclarerView({
        viewerSeat: 'S',
        currentTurn: 'N', // Dummy in 2nd seat
        contract: { level: 3, strain: 'NT', declarer: 'S' },
        completedTricks: [],
        completedTricksCount: 0,
        nsTricks: 0,
        ewTricks: 0,
        cardCounts: { N: 13, E: 13, S: 13, W: 12 },
        currentTrick: [{ seat: 'W', card: c('S', 13) }],
        yourHand: southHand,
        dummyHand,
        legalCards: [c('S', 14), c('S', 8), c('S', 3)],
      });

      // Hold up S-A in 2nd seat instead of covering S-K!
      expect(baselineBot.chooseCard(view)).toEqual(c('S', 3));
    });

    it('ducks on Trick 2 when defenders switch to a fresh suit where we hold Axx opposite xx', () => {
      const trick1 = makeCompletedTrick(0, 'W', 'E', [
        { seat: 'W', card: c('D', 4) },
        { seat: 'N', card: c('D', 3) },
        { seat: 'E', card: c('D', 14) },
        { seat: 'S', card: c('D', 5) },
      ]);
      const southHand: Card[] = [
        c('S', 14), c('S', 8), c('S', 3),
        c('H', 13), c('H', 7), c('H', 4),
        c('D', 13), c('D', 12), c('D', 11),
        c('C', 14), c('C', 6), c('C', 2),
      ];
      const dummyHand: Card[] = [
        c('S', 6), c('S', 2),
        c('H', 14), c('H', 5), c('H', 2),
        c('D', 10), c('D', 9),
        c('C', 13), c('C', 8), c('C', 4), c('C', 3), c('H', 8),
      ];

      // East switches to S-K on Trick 2 -> South sits in 2nd seat after East!
      const view = makeDeclarerView({
        viewerSeat: 'S',
        currentTurn: 'S',
        contract: { level: 3, strain: 'NT', declarer: 'S' },
        completedTricks: [trick1],
        completedTricksCount: 1,
        nsTricks: 0,
        ewTricks: 1,
        cardCounts: { N: 12, E: 11, S: 12, W: 12 },
        currentTrick: [{ seat: 'E', card: c('S', 13) }],
        yourHand: southHand,
        dummyHand,
        legalCards: [c('S', 14), c('S', 8), c('S', 3)],
      });

      expect(baselineBot.chooseCard(view)).toEqual(c('S', 3));
    });

    it('wins Ace IMMEDIATELY with doubleton Ax (no 3rd card in Ace hand)', () => {
      const southHand: Card[] = [
        c('S', 14), c('S', 3), // Only doubleton A-3!
        c('H', 13), c('H', 7), c('H', 4), c('H', 3),
        c('D', 13), c('D', 12), c('D', 11), c('D', 5),
        c('C', 14), c('C', 6), c('C', 2),
      ];
      const dummyHandAfterT1: Card[] = [
        c('S', 6),
        c('H', 14), c('H', 5), c('H', 2),
        c('D', 10), c('D', 9), c('D', 3), c('D', 2),
        c('C', 13), c('C', 8), c('C', 4), c('C', 3),
      ];

      const view = makeDeclarerView({
        contract: { level: 3, strain: 'NT', declarer: 'S' },
        completedTricksCount: 0,
        nsTricks: 0,
        ewTricks: 0,
        cardCounts: { N: 12, E: 12, S: 13, W: 12 },
        currentTrick: [
          { seat: 'W', card: c('S', 4) },
          { seat: 'N', card: c('S', 2) },
          { seat: 'E', card: c('S', 13) },
        ],
        yourHand: southHand,
        dummyHand: dummyHandAfterT1,
        legalCards: [c('S', 14), c('S', 3)],
      });

      expect(baselineBot.chooseCard(view)).toEqual(c('S', 14));
    });

    it('wins Ace IMMEDIATELY when declarer already has 9+ immediate top winners for 3NT', () => {
      // Immediate top winners: S-A (1) + H-AKQ (3) + D-AKQJ (4) + C-A (1) = 9!
      const southHand: Card[] = [
        c('S', 14), c('S', 8), c('S', 3),
        c('H', 14), c('H', 13), c('H', 12),
        c('D', 14), c('D', 13), c('D', 12), c('D', 11),
        c('C', 14), c('C', 6), c('C', 2),
      ];
      const dummyHandAfterT1: Card[] = [
        c('S', 6),
        c('H', 5), c('H', 4), c('H', 2),
        c('D', 5), c('D', 4), c('D', 3), c('D', 2),
        c('C', 13), c('C', 8), c('C', 4), c('C', 3),
      ];

      const view = makeDeclarerView({
        contract: { level: 3, strain: 'NT', declarer: 'S' },
        completedTricksCount: 0,
        nsTricks: 0,
        ewTricks: 0,
        cardCounts: { N: 12, E: 12, S: 13, W: 12 },
        currentTrick: [
          { seat: 'W', card: c('S', 4) },
          { seat: 'N', card: c('S', 2) },
          { seat: 'E', card: c('S', 13) },
        ],
        yourHand: southHand,
        dummyHand: dummyHandAfterT1,
        legalCards: [c('S', 14), c('S', 8), c('S', 3)],
      });

      expect(baselineBot.chooseCard(view)).toEqual(c('S', 14));
    });

    it('wins Ace IMMEDIATELY when another side suit is unstopped and dangerous', () => {
      // Hearts is completely unstopped (742 opposite 65 -> opponents hold AKQJT983)!
      // Must NOT duck Spades and allow a fatal Heart switch!
      const southHand: Card[] = [
        c('S', 14), c('S', 8), c('S', 3),
        c('H', 7), c('H', 4), c('H', 2),
        c('D', 13), c('D', 12), c('D', 11), c('D', 10), c('D', 5),
        c('C', 14), c('C', 6),
      ];
      const dummyHandAfterT1: Card[] = [
        c('S', 6),
        c('H', 6), c('H', 5),
        c('D', 9), c('D', 3),
        c('C', 13), c('C', 12), c('C', 11), c('C', 8), c('C', 4), c('C', 3), c('C', 2),
      ];

      const view = makeDeclarerView({
        contract: { level: 3, strain: 'NT', declarer: 'S' },
        completedTricksCount: 0,
        nsTricks: 0,
        ewTricks: 0,
        cardCounts: { N: 12, E: 12, S: 13, W: 12 },
        currentTrick: [
          { seat: 'W', card: c('S', 4) },
          { seat: 'N', card: c('S', 2) },
          { seat: 'E', card: c('S', 13) },
        ],
        yourHand: southHand,
        dummyHand: dummyHandAfterT1,
        legalCards: [c('S', 14), c('S', 8), c('S', 3)],
      });

      expect(baselineBot.chooseCard(view)).toEqual(c('S', 14));
    });

    it('wins immediately when combined length >= 7 or when able to win cheaply without spending Ace', () => {
      // 1. Combined 7 cards in Spades (A 8 5 3 opposite 7 6 2) -> Rule of 7 = 0 ducks -> win S-A!
      const len7View = makeDeclarerView({
        contract: { level: 3, strain: 'NT', declarer: 'S' },
        completedTricksCount: 0,
        nsTricks: 0,
        ewTricks: 0,
        cardCounts: { N: 12, E: 12, S: 13, W: 12 },
        currentTrick: [
          { seat: 'W', card: c('S', 4) },
          { seat: 'N', card: c('S', 2) },
          { seat: 'E', card: c('S', 13) },
        ],
        yourHand: [
          c('S', 14), c('S', 8), c('S', 5), c('S', 3),
          c('H', 13), c('H', 7), c('H', 4),
          c('D', 13), c('D', 12), c('D', 11),
          c('C', 14), c('C', 6), c('C', 2),
        ],
        dummyHand: [
          c('S', 7), c('S', 6),
          c('H', 14), c('H', 5), c('H', 2),
          c('D', 10), c('D', 9), c('D', 3),
          c('C', 13), c('C', 8), c('C', 4), c('C', 3),
        ],
        legalCards: [c('S', 14), c('S', 8), c('S', 5), c('S', 3)],
      });
      expect(baselineBot.chooseCard(len7View)).toEqual(c('S', 14));

      // 2. Can win cheaply with S-10 over East's S-7 while keeping S-A -> play S-10!
      const cheapWinView = makeDeclarerView({
        contract: { level: 3, strain: 'NT', declarer: 'S' },
        completedTricksCount: 0,
        nsTricks: 0,
        ewTricks: 0,
        cardCounts: { N: 12, E: 12, S: 13, W: 12 },
        currentTrick: [
          { seat: 'W', card: c('S', 4) },
          { seat: 'N', card: c('S', 2) },
          { seat: 'E', card: c('S', 7) },
        ],
        yourHand: [
          c('S', 14), c('S', 10), c('S', 3),
          c('H', 13), c('H', 7), c('H', 4),
          c('D', 13), c('D', 12), c('D', 11), c('D', 5),
          c('C', 14), c('C', 6), c('C', 2),
        ],
        dummyHand: [
          c('S', 6),
          c('H', 14), c('H', 5), c('H', 2), c('H', 8),
          c('D', 10), c('D', 9), c('D', 3),
          c('C', 13), c('C', 8), c('C', 4), c('C', 3),
        ],
        legalCards: [c('S', 14), c('S', 10), c('S', 3)],
      });
      expect(baselineBot.chooseCard(cheapWinView)).toEqual(c('S', 10));
    });
  });

  describe('4. Expanded & Void-Aware Finessing', () => {
    it('does NOT finesse Q from AQ in 3rd seat when 2nd seat is known void (4th seat must hold K)', () => {
      // North leads D-4, East (2nd seat) shows out (discards C-2) -> West MUST hold D-K!
      // South (3rd seat) with D: AQ2 must rise with D-A instead of finessing D-Q into D-K!
      const view = makeDeclarerView({
        contract: { level: 3, strain: 'NT', declarer: 'S' },
        currentTrick: [
          { seat: 'N', card: c('D', 4) },
          { seat: 'E', card: c('C', 2) },
        ],
        yourHand: [c('D', 14), c('D', 12), c('D', 2), c('H', 8), c('H', 5), c('S', 7), c('S', 3)],
        dummyHand: [c('D', 7), c('D', 3), c('H', 9), c('H', 4), c('S', 8), c('S', 4), c('C', 6)],
        legalCards: [c('D', 14), c('D', 12), c('D', 2)],
        completedTricksCount: 3,
      });

      expect(baselineBot.chooseCard(view)).toEqual(c('D', 14));
    });

    it('takes AJ10 double finesse in 3rd seat (plays 10) when K/Q unseen, and rises A if 2nd seat is void', () => {
      const normalView = makeDeclarerView({
        contract: { level: 3, strain: 'NT', declarer: 'S' },
        currentTrick: [
          { seat: 'N', card: c('D', 4) },
          { seat: 'E', card: c('D', 6) },
        ],
        yourHand: [c('D', 14), c('D', 11), c('D', 10), c('D', 2), c('H', 8), c('H', 5), c('S', 7)],
        dummyHand: [c('D', 7), c('D', 3), c('H', 9), c('H', 4), c('S', 8), c('S', 4), c('C', 6)],
        legalCards: [c('D', 14), c('D', 11), c('D', 10), c('D', 2)],
        completedTricksCount: 3,
      });
      expect(baselineBot.chooseCard(normalView)).toEqual(c('D', 10));

      // Now East (2nd seat) showed out earlier -> must rise with D-A!
      const voidView = makeDeclarerView({
        contract: { level: 3, strain: 'NT', declarer: 'S' },
        completedTricks: [
          makeCompletedTrick(0, 'N', 'N', [
            { seat: 'N', card: c('D', 5) },
            { seat: 'E', card: c('C', 3) }, // East void in Diamonds!
            { seat: 'S', card: c('D', 2) },
            { seat: 'W', card: c('D', 8) },
          ]),
        ],
        completedTricksCount: 1,
        currentTrick: [
          { seat: 'N', card: c('D', 4) },
          { seat: 'E', card: c('C', 2) },
        ],
        yourHand: [c('D', 14), c('D', 11), c('D', 10), c('H', 8), c('H', 5), c('S', 7), c('S', 3)],
        dummyHand: [c('D', 7), c('D', 3), c('H', 9), c('H', 4), c('S', 8), c('S', 4), c('C', 6)],
        legalCards: [c('D', 14), c('D', 11), c('D', 10)],
      });
      expect(baselineBot.chooseCard(voidView)).toEqual(c('D', 14));
    });

    it('takes KJ10 finesse in 3rd seat (plays 10) when Q unseen, and plays K from Kx vs 2nd hand low', () => {
      // KJ10 finesse when Q unseen
      const kj10View = makeDeclarerView({
        contract: { level: 3, strain: 'NT', declarer: 'S' },
        currentTrick: [
          { seat: 'N', card: c('H', 4) },
          { seat: 'E', card: c('H', 6) },
        ],
        yourHand: [c('H', 13), c('H', 11), c('H', 10), c('H', 2), c('D', 8), c('S', 7), c('C', 5)],
        dummyHand: [c('H', 14), c('H', 3), c('D', 9), c('D', 4), c('S', 8), c('S', 4), c('C', 6)],
        legalCards: [c('H', 13), c('H', 11), c('H', 10), c('H', 2)],
        completedTricksCount: 3,
      });
      expect(baselineBot.chooseCard(kj10View)).toEqual(c('H', 10));

      // Kx finesse against 2nd hand low when A is unseen -> plays K!
      const kxView = makeDeclarerView({
        contract: { level: 3, strain: 'NT', declarer: 'S' },
        currentTrick: [
          { seat: 'N', card: c('H', 4) },
          { seat: 'E', card: c('H', 6) },
        ],
        yourHand: [c('H', 13), c('H', 3), c('D', 8), c('D', 5), c('S', 7), c('C', 5), c('C', 2)],
        dummyHand: [c('H', 7), c('H', 2), c('D', 9), c('D', 4), c('S', 8), c('S', 4), c('C', 6)],
        legalCards: [c('H', 13), c('H', 3)],
        completedTricksCount: 3,
      });
      expect(baselineBot.chooseCard(kxView)).toEqual(c('H', 13));

      // Kx when 2nd seat IS void (4th seat guaranteed to hold A!) -> ducks low instead of sacrificing K!
      const kxVoidView = makeDeclarerView({
        contract: { level: 3, strain: 'NT', declarer: 'S' },
        currentTrick: [
          { seat: 'N', card: c('H', 4) },
          { seat: 'E', card: c('C', 2) }, // East void in Hearts!
        ],
        yourHand: [c('H', 13), c('H', 3), c('D', 8), c('D', 5), c('S', 7), c('C', 5), c('C', 3)],
        dummyHand: [c('H', 7), c('H', 2), c('D', 9), c('D', 4), c('S', 8), c('S', 4), c('C', 6)],
        legalCards: [c('H', 13), c('H', 3)],
        completedTricksCount: 3,
      });
      expect(baselineBot.chooseCard(kxVoidView)).toEqual(c('H', 3));
    });

    it('leads Q from QJx toward A10x to run a finesse, lets Q ride in 3rd seat, and avoids it when LHO is known void', () => {
      // South holds D: QJ4 opposite Dummy D: A105 (D-K unseen), plus longer weak Clubs (8642 vs 753)
      const southHand: Card[] = [
        c('D', 12), c('D', 11), c('D', 4),
        c('C', 8), c('C', 6), c('C', 4), c('C', 2),
        c('H', 7),
      ];
      const dummyHand: Card[] = [
        c('D', 14), c('D', 10), c('D', 5),
        c('C', 7), c('C', 5), c('C', 3),
        c('H', 9), c('H', 4),
      ];

      // 1. Lead Q from QJ4 toward A105
      const leadView = makeDeclarerView({
        contract: { level: 3, strain: 'NT', declarer: 'S' },
        yourHand: southHand,
        dummyHand,
        legalCards: southHand,
        completedTricksCount: 4,
      });
      expect(baselineBot.chooseCard(leadView)).toEqual(c('D', 12));

      // 2. When West (2nd seat) plays low D-6, Dummy (3rd seat) lets D-Q ride (plays D-5)
      const rideView = makeDeclarerView({
        viewerSeat: 'S',
        currentTurn: 'N',
        contract: { level: 3, strain: 'NT', declarer: 'S' },
        currentTrick: [
          { seat: 'S', card: c('D', 12) },
          { seat: 'W', card: c('D', 6) },
        ],
        yourHand: southHand.filter((card) => !(card.suit === 'D' && card.rank === 12)),
        dummyHand,
        legalCards: [c('D', 14), c('D', 10), c('D', 5)],
        completedTricksCount: 4,
      });
      expect(baselineBot.chooseCard(rideView)).toEqual(c('D', 5));

      // 3. If West (2nd seat) shows out on D-Q, East MUST hold D-K -> Dummy rises with D-A!
      const riseView = makeDeclarerView({
        viewerSeat: 'S',
        currentTurn: 'N',
        contract: { level: 3, strain: 'NT', declarer: 'S' },
        currentTrick: [
          { seat: 'S', card: c('D', 12) },
          { seat: 'W', card: c('H', 2) }, // West void in Diamonds!
        ],
        yourHand: southHand.filter((card) => !(card.suit === 'D' && card.rank === 12)),
        dummyHand,
        legalCards: [c('D', 14), c('D', 10), c('D', 5)],
        completedTricksCount: 4,
      });
      expect(baselineBot.chooseCard(riseView)).toEqual(c('D', 14));

      // 4. If West (LHO) was ALREADY known void in Diamonds before the lead -> do NOT lead D-Q!
      const lhoVoidLeadView = makeDeclarerView({
        contract: { level: 3, strain: 'NT', declarer: 'S' },
        completedTricks: [
          makeCompletedTrick(0, 'S', 'S', [
            { seat: 'S', card: c('D', 3) },
            { seat: 'W', card: c('S', 2) }, // West void in Diamonds!
            { seat: 'N', card: c('D', 9) },
            { seat: 'E', card: c('D', 7) },
          ]),
        ],
        completedTricksCount: 4,
        yourHand: southHand,
        dummyHand,
        legalCards: southHand,
      });
      expect(baselineBot.chooseCard(lhoVoidLeadView)).not.toEqual(c('D', 12));
    });
  });

  describe('5. Smarter Declarer Ruffing When Void', () => {
    it('refuses to ruff in the LONG trump hand when trump control is thin and discards a clean loser instead', () => {
      // 4S by South (ewTricks = 0, maxAllowedLosses = 3).
      // South (long trump hand) has 4 Spades (AK94) vs 5 unseen Spades (QJT85), void in Clubs,
      // and holds clean worthless Heart losers (H: 7 4).
      // West led C-K, Dummy played C-3, East played C-2.
      // Ruffing drops South to 3 trumps vs 5 unseen — discard clean loser H-4 instead!
      const southHand: Card[] = [
        c('S', 14), c('S', 13), c('S', 9), c('S', 4),
        c('H', 7), c('H', 4),
        c('D', 14), c('D', 13),
      ];
      const dummyHand: Card[] = [
        c('S', 7), c('S', 3),
        c('H', 6), c('H', 3),
        c('D', 8), c('D', 5), c('D', 2),
      ];

      const view = makeDeclarerView({
        contract: { level: 4, strain: 'S', declarer: 'S' },
        nsTricks: 2,
        ewTricks: 0,
        completedTricksCount: 2,
        currentTrick: [
          { seat: 'W', card: c('C', 13) },
          { seat: 'N', card: c('C', 3) },
          { seat: 'E', card: c('C', 2) },
        ],
        yourHand: southHand,
        dummyHand,
        legalCards: southHand,
      });

      const play = baselineBot.chooseCard(view);
      expect(play).toEqual(c('H', 4));
    });

    it('DOES ruff in the long trump hand when losing one more trick would set the contract', () => {
      // Exact same thin-trump position in 4S, EXCEPT ewTricks = 3 (already lost 3 tricks — 1 more sets 4S!)
      const southHand: Card[] = [
        c('S', 14), c('S', 13), c('S', 9), c('S', 4),
        c('H', 7), c('H', 4),
        c('D', 14), c('D', 13),
      ];
      const dummyHand: Card[] = [
        c('S', 7), c('S', 3),
        c('H', 6), c('H', 3),
        c('D', 8), c('D', 5), c('D', 2),
      ];

      const view = makeDeclarerView({
        contract: { level: 4, strain: 'S', declarer: 'S' },
        nsTricks: 2,
        ewTricks: 3, // Max allowed losses in 4S = 3 -> MUST RUFF!
        completedTricksCount: 5,
        currentTrick: [
          { seat: 'W', card: c('C', 13) },
          { seat: 'N', card: c('C', 3) },
          { seat: 'E', card: c('C', 2) },
        ],
        yourHand: southHand,
        dummyHand,
        legalCards: southHand,
      });

      expect(baselineBot.chooseCard(view)).toEqual(c('S', 4));
    });

    it('DOES ruff in the long trump hand when no clean loser exists (never throws away a master winner)', () => {
      // Only masters D-A, D-K outside trumps -> must ruff C-K rather than discarding a Diamond winner!
      const southHand: Card[] = [
        c('S', 14), c('S', 13), c('S', 9), c('S', 4),
        c('D', 14), c('D', 13), c('D', 12), c('D', 11),
      ];
      const dummyHand: Card[] = [
        c('S', 7), c('S', 3),
        c('H', 6), c('H', 3),
        c('D', 8), c('D', 5), c('D', 2),
      ];

      const view = makeDeclarerView({
        contract: { level: 4, strain: 'S', declarer: 'S' },
        nsTricks: 2,
        ewTricks: 0,
        completedTricksCount: 2,
        currentTrick: [
          { seat: 'W', card: c('C', 13) },
          { seat: 'N', card: c('C', 3) },
          { seat: 'E', card: c('C', 2) },
        ],
        yourHand: southHand,
        dummyHand,
        legalCards: southHand,
      });

      expect(baselineBot.chooseCard(view)).toEqual(c('S', 4));
    });

    it('does NOT ruff in 2nd seat when partner in 4th seat holds a sure master in the led suit', () => {
      // East led D-4, South (2nd seat, void in Diamonds) sees Dummy (4th seat) holds D-A!
      const southHand: Card[] = [
        c('S', 14), c('S', 13), c('S', 9), c('S', 5), c('S', 2),
        c('H', 8), c('H', 4),
        c('C', 7),
      ];
      const dummyHand: Card[] = [
        c('S', 7), c('S', 6), c('S', 3),
        c('D', 14), c('D', 6),
        c('H', 9), c('H', 3),
        c('C', 8),
      ];

      const view = makeDeclarerView({
        contract: { level: 4, strain: 'S', declarer: 'S' },
        completedTricksCount: 4,
        currentTrick: [{ seat: 'E', card: c('D', 4) }],
        yourHand: southHand,
        dummyHand,
        legalCards: southHand,
      });

      // Must discard a loser (NOT ruff while Dummy holds D-A!)
      const play = baselineBot.chooseCard(view);
      expect(play.suit).not.toBe('S');

      // Also when Dummy holds guarded D-K (K 7 3) in 4th seat and East leads low D-4,
      // South's long trump hand discards a clean loser instead of ruffing a non-winning card!
      const guardedKingView = makeDeclarerView({
        contract: { level: 4, strain: 'S', declarer: 'S' },
        nsTricks: 1,
        ewTricks: 0,
        completedTricksCount: 4,
        currentTrick: [{ seat: 'E', card: c('D', 4) }],
        yourHand: southHand,
        dummyHand: [
          c('S', 7), c('S', 6), c('S', 3),
          c('D', 13), c('D', 7), c('D', 3),
          c('H', 9), c('C', 8),
        ],
        legalCards: southHand,
      });
      const playOnLowLead = baselineBot.chooseCard(guardedKingView);
      expect(playOnLowLead.suit).not.toBe('S');
    });

    it('DOES ruff in 2nd seat when opponent leads D-A (or winning honor) even if 4th-seat partner holds D-K (next-highest card)', () => {
      // Regression test for P1 #7: buildCardTracker puts leadPlay.card (D-A) in playedKeys,
      // so isMasterAgainstUnseen(D-K) alone returned true and caused 2nd seat to discard
      // instead of ruffing opponent's winning Ace!
      // Contract: 3H by North; West leads D-A; North (2nd seat, void in Diamonds) holds 5 trumps,
      // Dummy (South, 4th seat) holds D-K 6 3 and 3 trumps.
      const northHand: Card[] = [
        c('H', 14), c('H', 13), c('H', 10), c('H', 7), c('H', 3),
        c('S', 9), c('S', 4),
        c('C', 13), c('C', 8), c('C', 5),
      ];
      const dummyHand: Card[] = [
        c('H', 12), c('H', 6), c('H', 2),
        c('D', 13), c('D', 6), c('D', 3),
        c('S', 14), c('S', 7),
        c('C', 14), c('C', 4),
      ];

      const aceLeadView = makeDeclarerView({
        viewerSeat: 'N',
        currentTurn: 'N',
        dummySeat: 'S',
        activeControlSeat: 'N',
        contract: { level: 3, strain: 'H', declarer: 'N', doubled: 'none', vulnerable: false },
        completedTricksCount: 2,
        nsTricks: 1,
        ewTricks: 1,
        cardCounts: { N: 10, E: 10, S: 10, W: 9 },
        currentTrick: [{ seat: 'W', card: c('D', 14) }],
        yourHand: northHand,
        dummyHand,
        legalCards: northHand,
      });

      // North MUST ruff West's D-A with lowest trump (H-3), NOT discard S-4!
      expect(chooseHeuristicCard(aceLeadView)).toEqual(c('H', 3));
      expect(baselineBot.chooseCard(aceLeadView)).toEqual(c('H', 3));

      // Also when D-A and D-K were already played, opponent leads winning D-Q, and Dummy holds D-J:
      // D-J does NOT beat D-Q, so 2nd seat MUST ruff D-Q!
      const queenLeadView = makeDeclarerView({
        viewerSeat: 'N',
        currentTurn: 'N',
        dummySeat: 'S',
        activeControlSeat: 'N',
        contract: { level: 3, strain: 'H', declarer: 'N', doubled: 'none', vulnerable: false },
        completedTricks: [
          makeCompletedTrick(0, 'W', 'W', [
            { seat: 'W', card: c('D', 14) },
            { seat: 'N', card: c('D', 2) },
            { seat: 'E', card: c('D', 4) },
            { seat: 'S', card: c('D', 5) },
          ]),
          makeCompletedTrick(1, 'W', 'W', [
            { seat: 'W', card: c('D', 13) },
            { seat: 'N', card: c('S', 2) },
            { seat: 'E', card: c('D', 7) },
            { seat: 'S', card: c('D', 8) },
          ]),
        ],
        completedTricksCount: 2,
        nsTricks: 0,
        ewTricks: 2,
        cardCounts: { N: 10, E: 10, S: 10, W: 9 },
        currentTrick: [{ seat: 'W', card: c('D', 12) }],
        yourHand: northHand,
        dummyHand: [
          c('H', 12), c('H', 6), c('H', 2),
          c('D', 11), c('D', 6), c('D', 3),
          c('S', 14), c('S', 7),
          c('C', 14), c('C', 4),
        ],
        legalCards: northHand,
      });
      expect(chooseHeuristicCard(queenLeadView)).toEqual(c('H', 3));

      // Sanity check: when opponent leads D-K and 4th-seat Dummy holds D-A (strictly higher!),
      // 2nd seat STILL discards instead of ruffing partner's sure Ace!
      const kingLeadIntoAceView = makeDeclarerView({
        ...aceLeadView,
        currentTrick: [{ seat: 'W', card: c('D', 13) }],
        dummyHand: [
          c('H', 12), c('H', 6), c('H', 2),
          c('D', 14), c('D', 6), c('D', 3),
          c('S', 14), c('S', 7),
          c('C', 14), c('C', 4),
        ],
      });
      expect(chooseHeuristicCard(kingLeadIntoAceView).suit).not.toBe('H');
    });

    it('ALWAYS ruffs cleanly in the SHORT trump hand and ruffs high over a known 4th-seat void when possible', () => {
      // 1. Short trump hand (Dummy has 2 Spades vs South's 4) ruffs opponent's C-K!
      const southHand: Card[] = [
        c('S', 14), c('S', 13), c('S', 9), c('S', 4),
        c('C', 7), c('C', 5),
        c('D', 8), c('D', 4),
      ];
      const dummyHand: Card[] = [
        c('S', 7), c('S', 3),
        c('H', 8), c('H', 4), c('H', 2),
        c('D', 9), c('D', 6), c('D', 3),
      ];

      const shortRuffView = makeDeclarerView({
        viewerSeat: 'S',
        currentTurn: 'N', // Dummy in 2nd seat (void in Clubs!)
        contract: { level: 4, strain: 'S', declarer: 'S' },
        nsTricks: 2,
        ewTricks: 0,
        completedTricksCount: 2,
        currentTrick: [{ seat: 'W', card: c('C', 13) }],
        yourHand: southHand,
        dummyHand,
        legalCards: dummyHand,
      });

      expect(baselineBot.chooseCard(shortRuffView)).toEqual(c('S', 3));

      // 2. Short hand in 3rd seat ruffs HIGH (S-A) when 4th seat (East) is known void in Hearts!
      const highRuffView = makeDeclarerView({
        viewerSeat: 'S',
        currentTurn: 'N', // Dummy in 3rd seat
        contract: { level: 4, strain: 'S', declarer: 'S' },
        completedTricks: [
          makeCompletedTrick(0, 'S', 'S', [
            { seat: 'S', card: c('H', 14) },
            { seat: 'W', card: c('H', 3) },
            { seat: 'N', card: c('H', 2) },
            { seat: 'E', card: c('D', 2) }, // East (4th seat after N!) is void in Hearts!
          ]),
        ],
        completedTricksCount: 1,
        currentTrick: [
          { seat: 'S', card: c('H', 5) },
          { seat: 'W', card: c('H', 9) },
        ],
        yourHand: [
          c('S', 13), c('S', 11), c('S', 9), c('S', 5),
          c('D', 14), c('D', 7), c('C', 6),
        ],
        dummyHand: [
          c('S', 14), c('S', 3), // Can ruff high with S-A to prevent overruff!
          c('D', 8), c('D', 4),
          c('C', 9), c('C', 5), c('C', 2),
        ],
        legalCards: [
          c('S', 14), c('S', 3),
          c('D', 8), c('D', 4),
          c('C', 9), c('C', 5), c('C', 2),
        ],
      });

      expect(baselineBot.chooseCard(highRuffView)).toEqual(c('S', 14));
    });
  });
});
