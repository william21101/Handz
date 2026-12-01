import { describe, expect, it } from 'vitest';
import { baselineBot } from '../baselineBot.js';
import {
  analyzeAuctionForDefense,
  buildDefenseSignals,
  selectStandardLeadCard,
} from '../defense.js';
import type { Card, SanitizedGameView } from '../../types.js';

function makeDefView(overrides: Partial<SanitizedGameView>): SanitizedGameView {
  return {
    viewerSeat: 'W',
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
    activeControlSeat: 'W',
    contract: { level: 4, strain: 'S', declarer: 'S', doubled: 'none', vulnerable: false },
    auction: [],
    highestBid: null,
    currentTurn: 'W',
    currentTrick: [],
    lastTrick: null,
    completedTricks: [],
    completedTricksCount: 0,
    dummyRevealed: true,
    nsTricks: 0,
    ewTricks: 0,
    score: null,
    mode: 'bidding',
    level: 9,
    vulnerability: 'none',
    phase: 'playing',
    dealer: 'S',
    dealNumber: 1,
    seed: 1,
    ...overrides,
  };
}

describe('Standard American defensive leads & carding', () => {
  describe('card selection within a suit (Suit vs No Trump)', () => {
    it('distinguishes 2-card honor sequences vs 4th-best between Suit and NT contracts', () => {
      const kqxx: Card[] = [
        { suit: 'H', rank: 13 },
        { suit: 'H', rank: 12 },
        { suit: 'H', rank: 7 },
        { suit: 'H', rank: 4 },
      ];
      // Against a Suit contract: King from KQxx
      expect(
        selectStandardLeadCard(kqxx, { isNoTrump: false, isOpeningLead: true }),
      ).toEqual({ suit: 'H', rank: 13 });
      // Against No Trump: 4th-best (4) from KQ74 (needs 3-card or broken sequence for honor lead!)
      expect(
        selectStandardLeadCard(kqxx, { isNoTrump: true, isOpeningLead: true }),
      ).toEqual({ suit: 'H', rank: 4 });

      const qjxx: Card[] = [
        { suit: 'D', rank: 12 },
        { suit: 'D', rank: 11 },
        { suit: 'D', rank: 7 },
        { suit: 'D', rank: 3 },
      ];
      expect(
        selectStandardLeadCard(qjxx, { isNoTrump: false, isOpeningLead: true }),
      ).toEqual({ suit: 'D', rank: 12 });
      expect(
        selectStandardLeadCard(qjxx, { isNoTrump: true, isOpeningLead: true }),
      ).toEqual({ suit: 'D', rank: 3 });

      const akxx: Card[] = [
        { suit: 'C', rank: 14 },
        { suit: 'C', rank: 13 },
        { suit: 'C', rank: 7 },
        { suit: 'C', rank: 3 },
      ];
      // Against Suit: Ace from AKxx; Against NT (4 cards, no Q/JT): 4th-best (3)
      expect(
        selectStandardLeadCard(akxx, { isNoTrump: false, isOpeningLead: true }),
      ).toEqual({ suit: 'C', rank: 14 });
      expect(
        selectStandardLeadCard(akxx, { isNoTrump: true, isOpeningLead: true }),
      ).toEqual({ suit: 'C', rank: 3 });

      // Against NT with 5-card AKxxx: Ace
      const akxxx: Card[] = [...akxx, { suit: 'C', rank: 2 }];
      expect(
        selectStandardLeadCard(akxxx, { isNoTrump: true, isOpeningLead: true }),
      ).toEqual({ suit: 'C', rank: 14 });
    });

    it('leads top of 3-card / broken sequences and interior sequences in NT and Suit', () => {
      // Broken 3-card sequence KQ10x -> K in NT
      expect(
        selectStandardLeadCard(
          [
            { suit: 'H', rank: 13 },
            { suit: 'H', rank: 12 },
            { suit: 'H', rank: 10 },
            { suit: 'H', rank: 4 },
          ],
          { isNoTrump: true, isOpeningLead: true },
        ),
      ).toEqual({ suit: 'H', rank: 13 });

      // Broken 3-card sequence QJ9x -> Q in NT
      expect(
        selectStandardLeadCard(
          [
            { suit: 'D', rank: 12 },
            { suit: 'D', rank: 11 },
            { suit: 'D', rank: 9 },
            { suit: 'D', rank: 2 },
          ],
          { isNoTrump: true, isOpeningLead: true },
        ),
      ).toEqual({ suit: 'D', rank: 12 });

      // Broken 3-card sequence J108x -> J in NT
      expect(
        selectStandardLeadCard(
          [
            { suit: 'C', rank: 11 },
            { suit: 'C', rank: 10 },
            { suit: 'C', rank: 8 },
            { suit: 'C', rank: 3 },
          ],
          { isNoTrump: true, isOpeningLead: true },
        ),
      ).toEqual({ suit: 'C', rank: 11 });

      // Interior sequences in NT: AQJx -> Q, AJ10x -> J, KJ10x -> J, Q109x -> 10
      expect(
        selectStandardLeadCard(
          [
            { suit: 'S', rank: 14 },
            { suit: 'S', rank: 12 },
            { suit: 'S', rank: 11 },
            { suit: 'S', rank: 5 },
          ],
          { isNoTrump: true, isOpeningLead: true },
        ),
      ).toEqual({ suit: 'S', rank: 12 });

      expect(
        selectStandardLeadCard(
          [
            { suit: 'S', rank: 14 },
            { suit: 'S', rank: 11 },
            { suit: 'S', rank: 10 },
            { suit: 'S', rank: 5 },
          ],
          { isNoTrump: true, isOpeningLead: true },
        ),
      ).toEqual({ suit: 'S', rank: 11 });

      // Against Suit: never underlead Ace from AJ10x -> cash Ace if forced to lead it
      expect(
        selectStandardLeadCard(
          [
            { suit: 'S', rank: 14 },
            { suit: 'S', rank: 11 },
            { suit: 'S', rank: 10 },
            { suit: 'S', rank: 5 },
          ],
          { isNoTrump: false, isOpeningLead: true },
        ),
      ).toEqual({ suit: 'S', rank: 14 });

      // KJ10x -> J and Q109x -> 10 against both Suit and NT
      expect(
        selectStandardLeadCard(
          [
            { suit: 'H', rank: 13 },
            { suit: 'H', rank: 11 },
            { suit: 'H', rank: 10 },
            { suit: 'H', rank: 4 },
          ],
          { isNoTrump: false, isOpeningLead: true },
        ),
      ).toEqual({ suit: 'H', rank: 11 });

      expect(
        selectStandardLeadCard(
          [
            { suit: 'D', rank: 12 },
            { suit: 'D', rank: 10 },
            { suit: 'D', rank: 9 },
            { suit: 'D', rank: 3 },
          ],
          { isNoTrump: false, isOpeningLead: true },
        ),
      ).toEqual({ suit: 'D', rank: 10 });
    });

    it('leads top of nothing from worthless suits, lowest from Hxx, and top of doubleton', () => {
      // 3 small -> top of nothing (8)
      expect(
        selectStandardLeadCard(
          [
            { suit: 'C', rank: 8 },
            { suit: 'C', rank: 5 },
            { suit: 'C', rank: 2 },
          ],
          { isNoTrump: false, isOpeningLead: true },
        ),
      ).toEqual({ suit: 'C', rank: 8 });

      // 4 small -> top of nothing (9)
      expect(
        selectStandardLeadCard(
          [
            { suit: 'D', rank: 9 },
            { suit: 'D', rank: 7 },
            { suit: 'D', rank: 4 },
            { suit: 'D', rank: 2 },
          ],
          { isNoTrump: true, isOpeningLead: true },
        ),
      ).toEqual({ suit: 'D', rank: 9 });

      // 3 cards with honor (K84) -> lowest (4)
      expect(
        selectStandardLeadCard(
          [
            { suit: 'H', rank: 13 },
            { suit: 'H', rank: 8 },
            { suit: 'H', rank: 4 },
          ],
          { isNoTrump: true, isOpeningLead: true },
        ),
      ).toEqual({ suit: 'H', rank: 4 });

      // Doubleton (94) -> top (9)
      expect(
        selectStandardLeadCard(
          [
            { suit: 'D', rank: 9 },
            { suit: 'D', rank: 4 },
          ],
          { isNoTrump: false, isOpeningLead: true },
        ),
      ).toEqual({ suit: 'D', rank: 9 });
    });
  });

  describe('opening lead suit selection', () => {
    it('leads 4th-best from longest unbid suit vs NT and avoids opponents bid suits', () => {
      // Opponents bid 1D - 1S - 3NT -> West avoids Diamonds & Spades, leads 4th-best Heart!
      const oppBidAuction = [
        { seat: 'N' as const, bid: '1D' as const },
        { seat: 'E' as const, bid: 'P' as const },
        { seat: 'S' as const, bid: '1S' as const },
        { seat: 'W' as const, bid: 'P' as const },
        { seat: 'N' as const, bid: '3NT' as const },
        { seat: 'E' as const, bid: 'P' as const },
        { seat: 'S' as const, bid: 'P' as const },
        { seat: 'W' as const, bid: 'P' as const },
      ];
      const hand: Card[] = [
        { suit: 'S', rank: 13 }, { suit: 'S', rank: 9 }, { suit: 'S', rank: 7 }, { suit: 'S', rank: 4 }, { suit: 'S', rank: 2 },
        { suit: 'H', rank: 12 }, { suit: 'H', rank: 9 }, { suit: 'H', rank: 6 }, { suit: 'H', rank: 3 },
        { suit: 'D', rank: 11 }, { suit: 'D', rank: 5 },
        { suit: 'C', rank: 8 }, { suit: 'C', rank: 4 },
      ];

      const lead = baselineBot.chooseCard(
        makeDefView({
          viewerSeat: 'W',
          currentTurn: 'W',
          dummyRevealed: false,
          dummyHand: null,
          completedTricksCount: 0,
          contract: { level: 3, strain: 'NT', declarer: 'N' },
          auction: oppBidAuction,
          yourHand: hand,
          legalCards: hand,
        }),
      );
      expect(lead).toEqual({ suit: 'H', rank: 3 });
    });

    it('leads King from KQxx against a suit contract instead of underleading', () => {
      const hand: Card[] = [
        { suit: 'S', rank: 8 }, { suit: 'S', rank: 5 }, { suit: 'S', rank: 2 },
        { suit: 'H', rank: 13 }, { suit: 'H', rank: 12 }, { suit: 'H', rank: 7 }, { suit: 'H', rank: 3 },
        { suit: 'D', rank: 14 }, { suit: 'D', rank: 9 }, { suit: 'D', rank: 6 }, { suit: 'D', rank: 2 },
        { suit: 'C', rank: 9 }, { suit: 'C', rank: 4 },
      ];
      const lead = baselineBot.chooseCard(
        makeDefView({
          viewerSeat: 'W',
          currentTurn: 'W',
          dummyRevealed: false,
          dummyHand: null,
          completedTricksCount: 0,
          contract: { level: 4, strain: 'S', declarer: 'S' },
          yourHand: hand,
          legalCards: hand,
        }),
      );
      expect(lead).toEqual({ suit: 'H', rank: 13 });
    });

    it('leads a safe trump against a 2-suited auction when side suits have dangerous tenaces', () => {
      const twoSuitedAuction = [
        { seat: 'S' as const, bid: '1H' as const },
        { seat: 'W' as const, bid: 'P' as const },
        { seat: 'N' as const, bid: '1S' as const },
        { seat: 'E' as const, bid: 'P' as const },
        { seat: 'S' as const, bid: '2H' as const },
        { seat: 'W' as const, bid: 'P' as const },
        { seat: 'N' as const, bid: '4H' as const },
        { seat: 'E' as const, bid: 'P' as const },
        { seat: 'S' as const, bid: 'P' as const },
        { seat: 'W' as const, bid: 'P' as const },
      ];
      const hand: Card[] = [
        { suit: 'S', rank: 14 }, { suit: 'S', rank: 12 }, { suit: 'S', rank: 6 }, // AQ6 in opp's bid suit
        { suit: 'H', rank: 8 }, { suit: 'H', rank: 4 }, // safe doubleton trump!
        { suit: 'D', rank: 14 }, { suit: 'D', rank: 9 }, { suit: 'D', rank: 5 }, { suit: 'D', rank: 2 }, // unsupported Ace
        { suit: 'C', rank: 13 }, { suit: 'C', rank: 11 }, { suit: 'C', rank: 6 }, { suit: 'C', rank: 3 }, // dangerous KJ tenace
      ];
      const lead = baselineBot.chooseCard(
        makeDefView({
          viewerSeat: 'W',
          currentTurn: 'W',
          dummyRevealed: false,
          dummyHand: null,
          completedTricksCount: 0,
          contract: { level: 4, strain: 'H', declarer: 'S' },
          auction: twoSuitedAuction,
          yourHand: hand,
          legalCards: hand,
        }),
      );
      // Safe trump lead (top of small doubleton 8-4)
      expect(lead).toEqual({ suit: 'H', rank: 8 });
    });

    it('skips artificial Blackwood 4NT Ace replies (5C/5D/5H/5S) in analyzeAuctionForDefense and still leads solid sequences in that suit', () => {
      // Regression test for P1 #13: 1S - 3S - 4NT - 5D (1 Ace) - 6S must NOT add D to opponentBidSuits
      // or set opponentsTwoSuited = true!
      const blackwood5DAuction = [
        { seat: 'S' as const, bid: '1S' as const },
        { seat: 'W' as const, bid: 'P' as const },
        { seat: 'N' as const, bid: '3S' as const },
        { seat: 'E' as const, bid: 'P' as const },
        { seat: 'S' as const, bid: '4NT' as const },
        { seat: 'W' as const, bid: 'P' as const },
        { seat: 'N' as const, bid: '5D' as const },
        { seat: 'E' as const, bid: 'P' as const },
        { seat: 'S' as const, bid: '6S' as const },
        { seat: 'W' as const, bid: 'P' as const },
        { seat: 'N' as const, bid: 'P' as const },
        { seat: 'E' as const, bid: 'P' as const },
      ];
      const info5D = analyzeAuctionForDefense(
        makeDefView({
          viewerSeat: 'W',
          currentTurn: 'W',
          contract: { level: 6, strain: 'S', declarer: 'S', doubled: 'none', vulnerable: false },
          auction: blackwood5DAuction,
        }),
        'S',
      );
      expect(Array.from(info5D.opponentBidSuits)).toEqual(['S']);
      expect(info5D.opponentsTwoSuited).toBe(false);

      // Direct Blackwood 1S - 4NT - 5C (0/4 Aces) - 7S and Stayman 1NT - 2C - 2H - 4NT - 5H - 6H
      const directBlackwood = analyzeAuctionForDefense(
        makeDefView({
          viewerSeat: 'W',
          currentTurn: 'W',
          contract: { level: 7, strain: 'S', declarer: 'S', doubled: 'none', vulnerable: false },
          auction: [
            { seat: 'S' as const, bid: '1S' as const },
            { seat: 'W' as const, bid: 'P' as const },
            { seat: 'N' as const, bid: '4NT' as const },
            { seat: 'E' as const, bid: 'P' as const },
            { seat: 'S' as const, bid: '5C' as const },
            { seat: 'W' as const, bid: 'P' as const },
            { seat: 'N' as const, bid: '7S' as const },
          ],
        }),
        'S',
      );
      expect(Array.from(directBlackwood.opponentBidSuits)).toEqual(['S']);
      expect(directBlackwood.opponentsTwoSuited).toBe(false);

      // End-to-end opening lead: West holds solid D: Q J 10 9 vs 1S - 3S - 4NT - 5D - 6S -> MUST lead D-Q!
      const westHand: Card[] = [
        { suit: 'S', rank: 6 }, { suit: 'S', rank: 3 },
        { suit: 'H', rank: 10 }, { suit: 'H', rank: 8 }, { suit: 'H', rank: 4 }, { suit: 'H', rank: 2 },
        { suit: 'D', rank: 12 }, { suit: 'D', rank: 11 }, { suit: 'D', rank: 10 }, { suit: 'D', rank: 9 },
        { suit: 'C', rank: 9 }, { suit: 'C', rank: 6 }, { suit: 'C', rank: 3 },
      ];
      const lead = baselineBot.chooseCard(
        makeDefView({
          viewerSeat: 'W',
          currentTurn: 'W',
          dummyRevealed: false,
          dummyHand: null,
          completedTricksCount: 0,
          contract: { level: 6, strain: 'S', declarer: 'S', doubled: 'none', vulnerable: false },
          auction: blackwood5DAuction,
          yourHand: westHand,
          legalCards: westHand,
        }),
      );
      expect(lead).toEqual({ suit: 'D', rank: 12 });
    });
  });

  describe('standard attitude signals (sending and reading)', () => {
    it('encourages with a high spot card holding Q on partner Ace lead, and discourages low without honors', () => {
      const trick = [
        { seat: 'W' as const, card: { suit: 'H' as const, rank: 14 as const } },
        { seat: 'N' as const, card: { suit: 'H' as const, rank: 3 as const } },
      ];

      // East holds Q, 8, 2 -> plays 8 (encouraging!)
      const encouragePlay = baselineBot.chooseCard(
        makeDefView({
          viewerSeat: 'E',
          currentTurn: 'E',
          contract: { level: 4, strain: 'S', declarer: 'S' },
          currentTrick: trick,
          yourHand: [
            { suit: 'S', rank: 7 },
            { suit: 'H', rank: 12 }, { suit: 'H', rank: 8 }, { suit: 'H', rank: 2 },
            { suit: 'D', rank: 9 }, { suit: 'D', rank: 4 },
            { suit: 'C', rank: 8 }, { suit: 'C', rank: 5 },
          ],
          legalCards: [
            { suit: 'H', rank: 12 }, { suit: 'H', rank: 8 }, { suit: 'H', rank: 2 },
          ],
        }),
      );
      expect(encouragePlay).toEqual({ suit: 'H', rank: 8 });

      // East holds 9, 6, 2 (no honor, 3 cards) -> plays 2 (discouraging!)
      const discouragePlay = baselineBot.chooseCard(
        makeDefView({
          viewerSeat: 'E',
          currentTurn: 'E',
          contract: { level: 4, strain: 'S', declarer: 'S' },
          currentTrick: trick,
          yourHand: [
            { suit: 'S', rank: 7 },
            { suit: 'H', rank: 9 }, { suit: 'H', rank: 6 }, { suit: 'H', rank: 2 },
            { suit: 'D', rank: 9 }, { suit: 'D', rank: 4 },
            { suit: 'C', rank: 8 }, { suit: 'C', rank: 5 },
          ],
          legalCards: [
            { suit: 'H', rank: 9 }, { suit: 'H', rank: 6 }, { suit: 'H', rank: 2 },
          ],
        }),
      );
      expect(discouragePlay).toEqual({ suit: 'H', rank: 2 });
    });

    it('encourages with high of doubleton for a ruff in a suit contract, but discourages in NT', () => {
      const trick = [
        { seat: 'W' as const, card: { suit: 'H' as const, rank: 14 as const } },
        { seat: 'N' as const, card: { suit: 'H' as const, rank: 3 as const } },
      ];
      const hand: Card[] = [
        { suit: 'S', rank: 7 }, { suit: 'S', rank: 4 },
        { suit: 'H', rank: 8 }, { suit: 'H', rank: 2 },
        { suit: 'D', rank: 9 }, { suit: 'D', rank: 5 },
        { suit: 'C', rank: 8 }, { suit: 'C', rank: 4 },
      ];
      const legal: Card[] = [
        { suit: 'H', rank: 8 }, { suit: 'H', rank: 2 },
      ];

      // In 4S (suit contract, holding trumps) -> play 8 (high-low for ruff!)
      expect(
        baselineBot.chooseCard(
          makeDefView({
            viewerSeat: 'E',
            currentTurn: 'E',
            contract: { level: 4, strain: 'S', declarer: 'S' },
            currentTrick: trick,
            yourHand: hand,
            legalCards: legal,
          }),
        ),
      ).toEqual({ suit: 'H', rank: 8 });

      // In 3NT (no ruff possible) -> play 2 (discouraging!)
      expect(
        baselineBot.chooseCard(
          makeDefView({
            viewerSeat: 'E',
            currentTurn: 'E',
            contract: { level: 3, strain: 'NT', declarer: 'S' },
            currentTrick: trick,
            yourHand: hand,
            legalCards: legal,
          }),
        ),
      ).toEqual({ suit: 'H', rank: 2 });
    });

    it('encourages when dummy wins partner 4th-best lead with Ace and 3rd hand holds King', () => {
      const trick = [
        { seat: 'W' as const, card: { suit: 'H' as const, rank: 4 as const } },
        { seat: 'N' as const, card: { suit: 'H' as const, rank: 14 as const } },
      ];
      const play = baselineBot.chooseCard(
        makeDefView({
          viewerSeat: 'E',
          currentTurn: 'E',
          contract: { level: 3, strain: 'NT', declarer: 'S' },
          currentTrick: trick,
          yourHand: [
            { suit: 'H', rank: 13 }, { suit: 'H', rank: 8 }, { suit: 'H', rank: 2 },
            { suit: 'D', rank: 9 }, { suit: 'D', rank: 5 },
            { suit: 'C', rank: 8 }, { suit: 'C', rank: 4 }, { suit: 'S', rank: 6 },
          ],
          legalCards: [
            { suit: 'H', rank: 13 }, { suit: 'H', rank: 8 }, { suit: 'H', rank: 2 },
          ],
        }),
      );
      expect(play).toEqual({ suit: 'H', rank: 8 });
    });

    it('partner reads encouraging attitude and continues the suit, or switches on discouragement', () => {
      // Trick 1: West led H-K (from KQ74), Dummy played H-3, East played H-8 (encourage), South won H-A.
      // Trick 2: South led D-2, West won D-A.
      // Trick 3: West on lead (no remaining absolute masters if H-Q isn't? Make West lead H-4 4th-best, Dummy won H-A, East played H-8!).
      const encourageTricks = [
        {
          index: 0,
          leader: 'W' as const,
          winner: 'N' as const,
          plays: [
            { seat: 'W' as const, card: { suit: 'H' as const, rank: 4 as const } },
            { seat: 'N' as const, card: { suit: 'H' as const, rank: 14 as const } },
            { seat: 'E' as const, card: { suit: 'H' as const, rank: 8 as const } },
            { seat: 'S' as const, card: { suit: 'H' as const, rank: 5 as const } },
          ],
        },
      ];
      const westHand: Card[] = [
        { suit: 'H', rank: 12 }, { suit: 'H', rank: 9 }, { suit: 'H', rank: 6 },
        { suit: 'D', rank: 9 }, { suit: 'D', rank: 5 }, { suit: 'D', rank: 2 },
        { suit: 'C', rank: 8 }, { suit: 'C', rank: 3 },
      ];
      const dummyHand: Card[] = [
        { suit: 'H', rank: 10 }, { suit: 'H', rank: 3 },
        { suit: 'D', rank: 13 }, { suit: 'D', rank: 7 }, { suit: 'D', rank: 4 },
        { suit: 'C', rank: 10 }, { suit: 'C', rank: 6 }, { suit: 'C', rank: 2 },
      ];

      // East encouraged Hearts (H-8) -> West continues Hearts (ahead of leading through Dummy's D-K!)
      const contLead = baselineBot.chooseCard(
        makeDefView({
          viewerSeat: 'W',
          currentTurn: 'W',
          contract: { level: 3, strain: 'NT', declarer: 'S' },
          completedTricks: encourageTricks,
          completedTricksCount: 1,
          yourHand: westHand,
          dummyHand,
          legalCards: westHand,
        }),
      );
      expect(contLead.suit).toBe('H');

      // Now if East discouraged Hearts with H-2 -> West switches to Diamonds (through Dummy's K)!
      const discourageTricks = [
        {
          index: 0,
          leader: 'W' as const,
          winner: 'N' as const,
          plays: [
            { seat: 'W' as const, card: { suit: 'H' as const, rank: 4 as const } },
            { seat: 'N' as const, card: { suit: 'H' as const, rank: 14 as const } },
            { seat: 'E' as const, card: { suit: 'H' as const, rank: 2 as const } },
            { seat: 'S' as const, card: { suit: 'H' as const, rank: 5 as const } },
          ],
        },
      ];
      const switchLead = baselineBot.chooseCard(
        makeDefView({
          viewerSeat: 'W',
          currentTurn: 'W',
          contract: { level: 3, strain: 'NT', declarer: 'S' },
          completedTricks: discourageTricks,
          completedTricksCount: 1,
          yourHand: westHand,
          dummyHand,
          legalCards: westHand,
        }),
      );
      expect(switchLead.suit).toBe('D');
    });

    it('does not misread a forced-lowest 7 as encouraging when 2-6 are already accounted for', () => {
      const tricks = [
        {
          index: 0,
          leader: 'W' as const,
          winner: 'W' as const,
          plays: [
            { seat: 'W' as const, card: { suit: 'H' as const, rank: 14 as const } },
            { seat: 'N' as const, card: { suit: 'H' as const, rank: 2 as const } },
            { seat: 'E' as const, card: { suit: 'H' as const, rank: 7 as const } },
            { seat: 'S' as const, card: { suit: 'H' as const, rank: 3 as const } },
          ],
        },
      ];
      const view = makeDefView({
        viewerSeat: 'W',
        currentTurn: 'W',
        completedTricks: tricks,
        completedTricksCount: 1,
        yourHand: [
          { suit: 'H', rank: 13 }, { suit: 'H', rank: 6 }, { suit: 'H', rank: 4 },
        ],
        dummyHand: [
          { suit: 'H', rank: 12 }, { suit: 'H', rank: 5 },
        ],
      });
      // 2, 3 played; 4, 6 in W; 5 in Dummy -> ALL cards below 7 are accounted for!
      const signals = buildDefenseSignals(view, 'S');
      expect(signals.partnerAttitude.H).toBeNull();
    });

    it('keeps Trick 1 forced-lowest follow as null even after own/dummy low cards are discarded on later tricks (P2 #12a)', () => {
      // Trick 1: West leads H-A from AK654, N plays H-2, E plays forced-lowest H-7, S plays H-3.
      // All lower Hearts (2,3,4,5,6) belonged to non-partner seats!
      // Trick 2: West leads D-2, N wins D-A.
      // Trick 3: N leads D-K, West discards H-4 (removing H-4 from view.yourHand!).
      // At Trick 4, Trick 1's H-7 must STILL be read as null (NOT retroactively flipped to 'encourage')!
      const trick1 = {
        index: 0,
        leader: 'W' as const,
        winner: 'W' as const,
        plays: [
          { seat: 'W' as const, card: { suit: 'H' as const, rank: 14 as const } },
          { seat: 'N' as const, card: { suit: 'H' as const, rank: 2 as const } },
          { seat: 'E' as const, card: { suit: 'H' as const, rank: 7 as const } },
          { seat: 'S' as const, card: { suit: 'H' as const, rank: 3 as const } },
        ],
      };
      const trick2 = {
        index: 1,
        leader: 'W' as const,
        winner: 'N' as const,
        plays: [
          { seat: 'W' as const, card: { suit: 'D' as const, rank: 2 as const } },
          { seat: 'N' as const, card: { suit: 'D' as const, rank: 14 as const } },
          { seat: 'E' as const, card: { suit: 'D' as const, rank: 3 as const } },
          { seat: 'S' as const, card: { suit: 'D' as const, rank: 4 as const } },
        ],
      };
      const trick3 = {
        index: 2,
        leader: 'N' as const,
        winner: 'N' as const,
        plays: [
          { seat: 'N' as const, card: { suit: 'D' as const, rank: 13 as const } },
          { seat: 'E' as const, card: { suit: 'D' as const, rank: 5 as const } },
          { seat: 'S' as const, card: { suit: 'D' as const, rank: 6 as const } },
          { seat: 'W' as const, card: { suit: 'H' as const, rank: 4 as const } }, // West discards H-4!
        ],
      };

      const viewAfterDiscard = makeDefView({
        viewerSeat: 'W',
        currentTurn: 'W',
        completedTricks: [trick1, trick2, trick3],
        completedTricksCount: 3,
        yourHand: [
          { suit: 'H', rank: 13 }, { suit: 'H', rank: 6 }, { suit: 'H', rank: 5 },
          { suit: 'C', rank: 8 }, { suit: 'S', rank: 5 },
        ],
        dummyHand: [
          { suit: 'H', rank: 12 },
          { suit: 'C', rank: 7 }, { suit: 'C', rank: 4 }, { suit: 'S', rank: 9 }, { suit: 'S', rank: 4 },
        ],
      });
      expect(buildDefenseSignals(viewAfterDiscard, 'S').partnerAttitude.H).toBeNull();

      // Converse: if PARTNER (East) held H-8 and H-2 (with 3-7 in non-partner hands/plays),
      // played H-8 on Trick 1 and later played H-2 on Trick 3, East's later H-2 MUST NOT be
      // added to knownNotPartnerBySuit before Trick 1 -> Trick 1 H-8 still reads 'encourage'!
      const partnerEchoView = makeDefView({
        viewerSeat: 'W',
        currentTurn: 'W',
        completedTricks: [
          {
            index: 0,
            leader: 'W' as const,
            winner: 'W' as const,
            plays: [
              { seat: 'W' as const, card: { suit: 'H' as const, rank: 14 as const } },
              { seat: 'N' as const, card: { suit: 'H' as const, rank: 3 as const } },
              { seat: 'E' as const, card: { suit: 'H' as const, rank: 8 as const } },
              { seat: 'S' as const, card: { suit: 'H' as const, rank: 4 as const } },
            ],
          },
          {
            index: 1,
            leader: 'S' as const,
            winner: 'S' as const,
            plays: [
              { seat: 'S' as const, card: { suit: 'D' as const, rank: 14 as const } },
              { seat: 'W' as const, card: { suit: 'D' as const, rank: 2 as const } },
              { seat: 'N' as const, card: { suit: 'D' as const, rank: 3 as const } },
              { seat: 'E' as const, card: { suit: 'H' as const, rank: 2 as const } },
            ],
          },
        ],
        completedTricksCount: 2,
        yourHand: [
          { suit: 'H', rank: 13 }, { suit: 'H', rank: 7 }, { suit: 'H', rank: 6 },
        ],
        dummyHand: [
          { suit: 'H', rank: 12 }, { suit: 'H', rank: 5 },
        ],
      });
      expect(buildDefenseSignals(partnerEchoView, 'S').partnerAttitude.H).toBe('encourage');
    });

    it('restricts high-low attitude echo detection strictly to ducking follows on OUR leads, not 3rd-hand-high or opponent-lead plays (P2 #12b)', () => {
      // 1. Trick 1: W leads H-4, N plays H-3, E plays 3rd-hand-high H-10 (from 10-7-2), S wins H-J.
      //    Trick 2: W leads H-A, N plays H-5, E plays H-2 under H-A, S plays H-8.
      //    H-10 (3rd-hand-high) then H-2 must NOT be misread as an encouraging high-low echo!
      const thirdHandHighView = makeDefView({
        viewerSeat: 'W',
        currentTurn: 'W',
        completedTricks: [
          {
            index: 0,
            leader: 'W' as const,
            winner: 'S' as const,
            plays: [
              { seat: 'W' as const, card: { suit: 'H' as const, rank: 4 as const } },
              { seat: 'N' as const, card: { suit: 'H' as const, rank: 3 as const } },
              { seat: 'E' as const, card: { suit: 'H' as const, rank: 10 as const } },
              { seat: 'S' as const, card: { suit: 'H' as const, rank: 11 as const } },
            ],
          },
          {
            index: 1,
            leader: 'W' as const,
            winner: 'W' as const,
            plays: [
              { seat: 'W' as const, card: { suit: 'H' as const, rank: 14 as const } },
              { seat: 'N' as const, card: { suit: 'H' as const, rank: 5 as const } },
              { seat: 'E' as const, card: { suit: 'H' as const, rank: 2 as const } },
              { seat: 'S' as const, card: { suit: 'H' as const, rank: 8 as const } },
            ],
          },
        ],
        completedTricksCount: 2,
        yourHand: [{ suit: 'H', rank: 13 }, { suit: 'H', rank: 9 }, { suit: 'C', rank: 5 }],
        dummyHand: [{ suit: 'H', rank: 12 }, { suit: 'H', rank: 6 }, { suit: 'D', rank: 4 }],
      });
      expect(buildDefenseSignals(thirdHandHighView, 'S').partnerAttitude.H).toBeNull();

      // 2. Opponent-led follow (even count H-8 on S's lead) then H-2 under our H-K must NOT
      //    be misread as an encouraging high-low echo on our suit!
      const oppLeadMixedView = makeDefView({
        viewerSeat: 'W',
        currentTurn: 'W',
        completedTricks: [
          {
            index: 0,
            leader: 'S' as const,
            winner: 'S' as const,
            plays: [
              { seat: 'S' as const, card: { suit: 'H' as const, rank: 14 as const } },
              { seat: 'W' as const, card: { suit: 'H' as const, rank: 3 as const } },
              { seat: 'N' as const, card: { suit: 'H' as const, rank: 4 as const } },
              { seat: 'E' as const, card: { suit: 'H' as const, rank: 8 as const } },
            ],
          },
          {
            index: 1,
            leader: 'W' as const,
            winner: 'W' as const,
            plays: [
              { seat: 'W' as const, card: { suit: 'H' as const, rank: 13 as const } },
              { seat: 'N' as const, card: { suit: 'H' as const, rank: 5 as const } },
              { seat: 'E' as const, card: { suit: 'H' as const, rank: 2 as const } },
              { seat: 'S' as const, card: { suit: 'H' as const, rank: 6 as const } },
            ],
          },
        ],
        completedTricksCount: 2,
        yourHand: [{ suit: 'H', rank: 10 }, { suit: 'C', rank: 5 }],
        dummyHand: [{ suit: 'H', rank: 9 }, { suit: 'D', rank: 4 }],
      });
      expect(buildDefenseSignals(oppLeadMixedView, 'S').partnerAttitude.H).toBeNull();

      // 3. Genuine high-low echo on OUR two leads (H-6 under H-A, then H-2 under H-K) DOES encourage!
      const genuineEchoView = makeDefView({
        viewerSeat: 'W',
        currentTurn: 'W',
        completedTricks: [
          {
            index: 0,
            leader: 'W' as const,
            winner: 'W' as const,
            plays: [
              { seat: 'W' as const, card: { suit: 'H' as const, rank: 14 as const } },
              { seat: 'N' as const, card: { suit: 'H' as const, rank: 3 as const } },
              { seat: 'E' as const, card: { suit: 'H' as const, rank: 6 as const } },
              { seat: 'S' as const, card: { suit: 'H' as const, rank: 4 as const } },
            ],
          },
          {
            index: 1,
            leader: 'W' as const,
            winner: 'W' as const,
            plays: [
              { seat: 'W' as const, card: { suit: 'H' as const, rank: 13 as const } },
              { seat: 'N' as const, card: { suit: 'H' as const, rank: 5 as const } },
              { seat: 'E' as const, card: { suit: 'H' as const, rank: 2 as const } },
              { seat: 'S' as const, card: { suit: 'H' as const, rank: 8 as const } },
            ],
          },
        ],
        completedTricksCount: 2,
        yourHand: [{ suit: 'H', rank: 10 }, { suit: 'C', rank: 5 }],
        dummyHand: [{ suit: 'H', rank: 9 }, { suit: 'D', rank: 4 }],
      });
      expect(buildDefenseSignals(genuineEchoView, 'S').partnerAttitude.H).toBe('encourage');
    });
  });

  describe('standard count signals on declarer leads', () => {
    it('signals high-low with even length and low-high with odd length when following to declarer', () => {
      const declarerLead = [
        { seat: 'S' as const, card: { suit: 'D' as const, rank: 14 as const } },
      ];

      // Even (4 cards: K 8 4 2) -> plays 8 (high!)
      const evenFirst = baselineBot.chooseCard(
        makeDefView({
          viewerSeat: 'W',
          currentTurn: 'W',
          contract: { level: 3, strain: 'NT', declarer: 'S' },
          currentTrick: declarerLead,
          yourHand: [
            { suit: 'D', rank: 13 }, { suit: 'D', rank: 8 }, { suit: 'D', rank: 4 }, { suit: 'D', rank: 2 },
            { suit: 'C', rank: 9 }, { suit: 'C', rank: 6 }, { suit: 'H', rank: 5 }, { suit: 'S', rank: 3 },
          ],
          legalCards: [
            { suit: 'D', rank: 13 }, { suit: 'D', rank: 8 }, { suit: 'D', rank: 4 }, { suit: 'D', rank: 2 },
          ],
        }),
      );
      expect(evenFirst).toEqual({ suit: 'D', rank: 8 });

      // Odd (3 cards: K 8 2) -> plays 2 (low!)
      const oddFirst = baselineBot.chooseCard(
        makeDefView({
          viewerSeat: 'W',
          currentTurn: 'W',
          contract: { level: 3, strain: 'NT', declarer: 'S' },
          currentTrick: declarerLead,
          yourHand: [
            { suit: 'D', rank: 13 }, { suit: 'D', rank: 8 }, { suit: 'D', rank: 2 },
            { suit: 'C', rank: 9 }, { suit: 'C', rank: 6 }, { suit: 'H', rank: 5 }, { suit: 'S', rank: 3 }, { suit: 'S', rank: 7 },
          ],
          legalCards: [
            { suit: 'D', rank: 13 }, { suit: 'D', rank: 8 }, { suit: 'D', rank: 2 },
          ],
        }),
      );
      expect(oddFirst).toEqual({ suit: 'D', rank: 2 });

      // On 2nd round after playing 8, completes high-low echo with lowest (2)
      const evenSecond = baselineBot.chooseCard(
        makeDefView({
          viewerSeat: 'W',
          currentTurn: 'W',
          contract: { level: 3, strain: 'NT', declarer: 'S' },
          completedTricks: [
            {
              index: 0,
              leader: 'S',
              winner: 'S',
              plays: [
                { seat: 'S', card: { suit: 'D', rank: 14 } },
                { seat: 'W', card: { suit: 'D', rank: 8 } },
                { seat: 'N', card: { suit: 'D', rank: 3 } },
                { seat: 'E', card: { suit: 'D', rank: 5 } },
              ],
            },
          ],
          completedTricksCount: 1,
          currentTrick: [{ seat: 'S', card: { suit: 'D', rank: 12 } }],
          yourHand: [
            { suit: 'D', rank: 13 }, { suit: 'D', rank: 4 }, { suit: 'D', rank: 2 },
            { suit: 'C', rank: 9 }, { suit: 'C', rank: 6 }, { suit: 'H', rank: 5 }, { suit: 'S', rank: 3 },
          ],
          legalCards: [
            { suit: 'D', rank: 4 }, { suit: 'D', rank: 2 },
          ],
        }),
      );
      expect(evenSecond).toEqual({ suit: 'D', rank: 2 });
    });
  });

  describe('standard discards and returning partner suit', () => {
    it('makes a high encouraging discard from a strong 4+ suit and partner switches to it', () => {
      // East is void in Spades on declarer's Spade lead in 3NT; holds KQJ8 of Clubs and weak 642 of Diamonds
      const eastHand: Card[] = [
        { suit: 'C', rank: 13 }, { suit: 'C', rank: 12 }, { suit: 'C', rank: 11 }, { suit: 'C', rank: 8 },
        { suit: 'D', rank: 6 }, { suit: 'D', rank: 4 }, { suit: 'D', rank: 2 },
        { suit: 'H', rank: 5 },
      ];
      const discard = baselineBot.chooseCard(
        makeDefView({
          viewerSeat: 'E',
          currentTurn: 'E',
          contract: { level: 3, strain: 'NT', declarer: 'S' },
          currentTrick: [
            { seat: 'S', card: { suit: 'S', rank: 14 } },
            { seat: 'W', card: { suit: 'S', rank: 3 } },
            { seat: 'N', card: { suit: 'S', rank: 2 } },
          ],
          yourHand: eastHand,
          legalCards: eastHand,
        }),
      );
      // Encouraging Club 8!
      expect(discard).toEqual({ suit: 'C', rank: 8 });

      // Now West gains the lead after East discarded C-8 -> West switches to Clubs!
      const westHand: Card[] = [
        { suit: 'C', rank: 9 }, { suit: 'C', rank: 4 },
        { suit: 'H', rank: 8 }, { suit: 'H', rank: 5 }, { suit: 'H', rank: 2 },
        { suit: 'D', rank: 9 }, { suit: 'D', rank: 6 }, { suit: 'D', rank: 3 },
      ];
      const westSwitch = baselineBot.chooseCard(
        makeDefView({
          viewerSeat: 'W',
          currentTurn: 'W',
          contract: { level: 3, strain: 'NT', declarer: 'S' },
          completedTricks: [
            {
              index: 0,
              leader: 'S',
              winner: 'S',
              plays: [
                { seat: 'S', card: { suit: 'S', rank: 14 } },
                { seat: 'W', card: { suit: 'S', rank: 3 } },
                { seat: 'N', card: { suit: 'S', rank: 2 } },
                { seat: 'E', card: { suit: 'C', rank: 8 } },
              ],
            },
          ],
          completedTricksCount: 1,
          yourHand: westHand,
          dummyHand: [
            { suit: 'C', rank: 7 }, { suit: 'C', rank: 2 },
            { suit: 'H', rank: 13 }, { suit: 'H', rank: 6 }, { suit: 'H', rank: 3 },
            { suit: 'D', rank: 10 }, { suit: 'D', rank: 5 }, { suit: 'D', rank: 2 },
          ],
          legalCards: westHand,
        }),
      );
      // West honors East's encouraging Club discard and leads top of doubleton C-9!
      expect(westSwitch).toEqual({ suit: 'C', rank: 9 });
    });

    it('returns high from remaining doubleton and lowest from 3+ cards in partner suit', () => {
      const trick1 = [
        {
          index: 0,
          leader: 'W' as const,
          winner: 'S' as const,
          plays: [
            { seat: 'W' as const, card: { suit: 'H' as const, rank: 4 as const } },
            { seat: 'N' as const, card: { suit: 'H' as const, rank: 3 as const } },
            { seat: 'E' as const, card: { suit: 'H' as const, rank: 11 as const } },
            { seat: 'S' as const, card: { suit: 'H' as const, rank: 14 as const } },
          ],
        },
      ];

      // East has 2 Hearts remaining (9, 5) -> returns high (9)!
      const rem2Hand: Card[] = [
        { suit: 'H', rank: 9 }, { suit: 'H', rank: 5 },
        { suit: 'D', rank: 8 }, { suit: 'D', rank: 4 }, { suit: 'D', rank: 2 },
        { suit: 'C', rank: 7 }, { suit: 'C', rank: 3 },
      ];
      expect(
        baselineBot.chooseCard(
          makeDefView({
            viewerSeat: 'E',
            currentTurn: 'E',
            contract: { level: 3, strain: 'NT', declarer: 'S' },
            completedTricks: trick1,
            completedTricksCount: 1,
            yourHand: rem2Hand,
            legalCards: rem2Hand,
          }),
        ),
      ).toEqual({ suit: 'H', rank: 9 });

      // East has 3 Hearts remaining (9, 6, 5) -> returns lowest (5)!
      const rem3Hand: Card[] = [
        { suit: 'H', rank: 9 }, { suit: 'H', rank: 6 }, { suit: 'H', rank: 5 },
        { suit: 'D', rank: 8 }, { suit: 'D', rank: 4 },
        { suit: 'C', rank: 7 }, { suit: 'C', rank: 3 },
      ];
      expect(
        baselineBot.chooseCard(
          makeDefView({
            viewerSeat: 'E',
            currentTurn: 'E',
            contract: { level: 3, strain: 'NT', declarer: 'S' },
            completedTricks: trick1,
            completedTricksCount: 1,
            yourHand: rem3Hand,
            legalCards: rem3Hand,
          }),
        ),
      ).toEqual({ suit: 'H', rank: 5 });
    });
  });

  describe('2nd-hand and 3rd-hand standard defensive tactics', () => {
    it('covers the LAST touching honor from Dummy, not the first, when holding Kxx', () => {
      // Dummy led H-Q and STILL holds H-J and H-10 -> East with K63 ducks first honor!
      const duckFirst = baselineBot.chooseCard(
        makeDefView({
          viewerSeat: 'E',
          currentTurn: 'E',
          dummySeat: 'N',
          dummyHand: [
            { suit: 'H', rank: 11 }, { suit: 'H', rank: 10 }, { suit: 'H', rank: 4 },
            { suit: 'C', rank: 7 }, { suit: 'D', rank: 5 },
          ],
          currentTrick: [{ seat: 'N', card: { suit: 'H', rank: 12 } }],
          yourHand: [
            { suit: 'H', rank: 13 }, { suit: 'H', rank: 6 }, { suit: 'H', rank: 3 },
            { suit: 'C', rank: 8 }, { suit: 'D', rank: 4 },
          ],
          legalCards: [
            { suit: 'H', rank: 13 }, { suit: 'H', rank: 6 }, { suit: 'H', rank: 3 },
          ],
        }),
      );
      expect(duckFirst).toEqual({ suit: 'H', rank: 3 });

      // Dummy led H-Q and has NO remaining H-J -> East covers with K!
      const coverLast = baselineBot.chooseCard(
        makeDefView({
          viewerSeat: 'E',
          currentTurn: 'E',
          dummySeat: 'N',
          dummyHand: [
            { suit: 'H', rank: 9 }, { suit: 'H', rank: 4 },
            { suit: 'C', rank: 7 }, { suit: 'D', rank: 5 },
          ],
          currentTrick: [{ seat: 'N', card: { suit: 'H', rank: 12 } }],
          yourHand: [
            { suit: 'H', rank: 13 }, { suit: 'H', rank: 6 }, { suit: 'H', rank: 3 },
            { suit: 'C', rank: 8 }, { suit: 'D', rank: 4 },
          ],
          legalCards: [
            { suit: 'H', rank: 13 }, { suit: 'H', rank: 6 }, { suit: 'H', rank: 3 },
          ],
        }),
      );
      expect(coverLast).toEqual({ suit: 'H', rank: 13 });
    });

    it('takes 3rd-hand finesse against Dummy remaining honor (AJ over Dummy Q)', () => {
      // West led H-4, Dummy (holding Q-7-3) played H-3 -> East with A-J-2 plays J!
      const play = baselineBot.chooseCard(
        makeDefView({
          viewerSeat: 'E',
          currentTurn: 'E',
          dummySeat: 'N',
          contract: { level: 3, strain: 'NT', declarer: 'S' },
          dummyHand: [
            { suit: 'H', rank: 12 }, { suit: 'H', rank: 7 },
            { suit: 'C', rank: 9 }, { suit: 'D', rank: 6 }, { suit: 'S', rank: 5 },
          ],
          currentTrick: [
            { seat: 'W', card: { suit: 'H', rank: 4 } },
            { seat: 'N', card: { suit: 'H', rank: 3 } },
          ],
          yourHand: [
            { suit: 'H', rank: 14 }, { suit: 'H', rank: 11 }, { suit: 'H', rank: 2 },
            { suit: 'C', rank: 8 }, { suit: 'D', rank: 4 }, { suit: 'S', rank: 7 },
          ],
          legalCards: [
            { suit: 'H', rank: 14 }, { suit: 'H', rank: 11 }, { suit: 'H', rank: 2 },
          ],
        }),
      );
      expect(play).toEqual({ suit: 'H', rank: 11 });
    });

    it('unblocks doubleton Ace over partner King and doubleton Queen over partner Ace in NT', () => {
      // Partner leads H-K in 3NT, Dummy plays low, East holds A-4 doubleton -> unblock A!
      expect(
        baselineBot.chooseCard(
          makeDefView({
            viewerSeat: 'E',
            currentTurn: 'E',
            contract: { level: 3, strain: 'NT', declarer: 'S' },
            currentTrick: [
              { seat: 'W', card: { suit: 'H', rank: 13 } },
              { seat: 'N', card: { suit: 'H', rank: 3 } },
            ],
            yourHand: [
              { suit: 'H', rank: 14 }, { suit: 'H', rank: 4 },
              { suit: 'C', rank: 8 }, { suit: 'D', rank: 7 }, { suit: 'S', rank: 5 },
            ],
            legalCards: [
              { suit: 'H', rank: 14 }, { suit: 'H', rank: 4 },
            ],
          }),
        ),
      ).toEqual({ suit: 'H', rank: 14 });

      // Partner leads H-A in 3NT, Dummy plays low, East holds Q-4 doubleton -> unblock Q!
      expect(
        baselineBot.chooseCard(
          makeDefView({
            viewerSeat: 'E',
            currentTurn: 'E',
            contract: { level: 3, strain: 'NT', declarer: 'S' },
            currentTrick: [
              { seat: 'W', card: { suit: 'H', rank: 14 } },
              { seat: 'N', card: { suit: 'H', rank: 3 } },
            ],
            yourHand: [
              { suit: 'H', rank: 12 }, { suit: 'H', rank: 4 },
              { suit: 'C', rank: 8 }, { suit: 'D', rank: 7 }, { suit: 'S', rank: 5 },
            ],
            legalCards: [
              { suit: 'H', rank: 12 }, { suit: 'H', rank: 4 },
            ],
          }),
        ),
      ).toEqual({ suit: 'H', rank: 12 });
    });

    it('overtakes partner Queen with Ace in 3rd seat to drop Dummy singleton King in 4th seat', () => {
      // East led H-Q, South played H-3, West (3rd hand) holds A-6-2, Dummy (North, 4th seat!) holds singleton H-K!
      const play = baselineBot.chooseCard(
        makeDefView({
          viewerSeat: 'W',
          currentTurn: 'W',
          dummySeat: 'N',
          contract: { level: 3, strain: 'NT', declarer: 'S' },
          dummyHand: [
            { suit: 'H', rank: 13 },
            { suit: 'C', rank: 9 }, { suit: 'D', rank: 7 }, { suit: 'S', rank: 5 },
          ],
          currentTrick: [
            { seat: 'E', card: { suit: 'H', rank: 12 } },
            { seat: 'S', card: { suit: 'H', rank: 3 } },
          ],
          yourHand: [
            { suit: 'H', rank: 14 }, { suit: 'H', rank: 6 }, { suit: 'H', rank: 2 },
            { suit: 'C', rank: 8 }, { suit: 'D', rank: 4 },
          ],
          legalCards: [
            { suit: 'H', rank: 14 }, { suit: 'H', rank: 6 }, { suit: 'H', rank: 2 },
          ],
        }),
      );
      expect(play).toEqual({ suit: 'H', rank: 14 });
    });
  });
});
