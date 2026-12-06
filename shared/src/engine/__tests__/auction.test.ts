import { describe, expect, it } from 'vitest';
import {
  applyBid,
  applyChooseStrain,
  assignAutoContract,
  getAuctionStatus,
  getLegalBids,
  isAuctionComplete,
} from '../auction.js';
import { createGame } from '../rules.js';
import type { BidEntry, Card, Rank, Suit } from '../../types.js';

function makeCards(specs: Array<[Suit, Rank]>): Card[] {
  return specs.map(([suit, rank]) => ({ suit, rank }));
}

describe('auction', () => {
  describe('assignAutoContract', () => {
    it('picks 8+ card major fit over minor fit on tie (S > H > D > C)', () => {
      const north = makeCards([
        ['S', 14], ['S', 13], ['S', 5], ['S', 2],
        ['H', 12], ['H', 6], ['H', 3],
        ['D', 8], ['D', 4],
        ['C', 14], ['C', 9], ['C', 5], ['C', 2],
      ]);
      const south = makeCards([
        ['S', 12], ['S', 10], ['S', 7], ['S', 3],
        ['H', 14], ['H', 9], ['H', 4],
        ['D', 13], ['D', 7],
        ['C', 13], ['C', 10], ['C', 6], ['C', 3],
      ]);

      const contract = assignAutoContract(north, south);
      expect(contract.strain).toBe('S');
      expect(contract.declarer).toBe('S');
      expect(contract.level).toBe(4);
    });

    it('picks 9-card minor fit over 8-card major fit when minor is strictly longer', () => {
      const north = makeCards([
        ['S', 14], ['S', 10], ['S', 5], ['S', 2],
        ['H', 8], ['H', 3],
        ['D', 14], ['D', 13], ['D', 9], ['D', 5], ['D', 2],
        ['C', 7], ['C', 4],
      ]);
      const south = makeCards([
        ['S', 13], ['S', 9], ['S', 6], ['S', 3],
        ['H', 12], ['H', 5], ['H', 2],
        ['D', 12], ['D', 10], ['D', 7], ['D', 3],
        ['C', 9], ['C', 6],
      ]);

      const contract = assignAutoContract(north, south);
      expect(contract.strain).toBe('D');
      expect(contract.declarer).toBe('S');
    });

    it('selects NT when there is no 8+ card fit', () => {
      const north = makeCards([
        ['S', 14], ['S', 10], ['S', 6], ['S', 2],
        ['H', 13], ['H', 8], ['H', 4],
        ['D', 12], ['D', 7], ['D', 3],
        ['C', 11], ['C', 5], ['C', 2],
      ]);
      const south = makeCards([
        ['S', 12], ['S', 7], ['S', 3],
        ['H', 14], ['H', 10], ['H', 6], ['H', 2],
        ['D', 13], ['D', 12], ['D', 4],
        ['C', 14], ['C', 8], ['C', 3],
      ]);

      const contract = assignAutoContract(north, south);
      expect(contract.strain).toBe('NT');
      expect(contract.declarer).toBe('S');
      expect(contract.level).toBe(3);
    });

    it('maps grand slam strength to level 7', () => {
      const north = makeCards([
        ['S', 14], ['S', 13], ['S', 12], ['S', 11],
        ['H', 14], ['H', 13], ['H', 12],
        ['D', 14], ['D', 13], ['D', 12],
        ['C', 14], ['C', 13], ['C', 12],
      ]);
      const south = makeCards([
        ['S', 10], ['S', 9], ['S', 8],
        ['H', 11], ['H', 10], ['H', 9],
        ['D', 11], ['D', 10], ['D', 9],
        ['C', 11], ['C', 10], ['C', 9], ['C', 8],
      ]);

      const contract = assignAutoContract(north, south);
      expect(contract).toEqual({
        level: 7,
        strain: 'NT',
        declarer: 'S',
        doubled: 'none',
        vulnerable: false,
      });
    });

    it('prefers 3NT over an 8-card minor fit on balanced 25+ HCP hands', () => {
      // North: 3S-3H-4D-3C (13 HCP), South: 3S-3H-4D-3C (13 HCP) -> 26 HCP, 8-card D fit
      const north = makeCards([
        ['S', 14], ['S', 8], ['S', 3],
        ['H', 13], ['H', 7], ['H', 2],
        ['D', 13], ['D', 12], ['D', 9], ['D', 4],
        ['C', 11], ['C', 6], ['C', 2],
      ]);
      const south = makeCards([
        ['S', 13], ['S', 9], ['S', 4],
        ['H', 14], ['H', 8], ['H', 5],
        ['D', 14], ['D', 11], ['D', 7], ['D', 3],
        ['C', 10], ['C', 5], ['C', 3],
      ]);

      const contract = assignAutoContract(north, south);
      expect(contract.strain).toBe('NT');
      expect(contract.level).toBe(3);

      // Unbalanced 25+ HCP hand with a singleton still plays the minor fit
      const unbalNorth = makeCards([
        ['S', 14],
        ['H', 13], ['H', 12], ['H', 7], ['H', 2],
        ['D', 14], ['D', 13], ['D', 9], ['D', 5], ['D', 2],
        ['C', 11], ['C', 6], ['C', 2],
      ]);
      const unbalSouth = makeCards([
        ['S', 13], ['S', 9], ['S', 4],
        ['H', 14], ['H', 8], ['H', 5],
        ['D', 12], ['D', 11], ['D', 7],
        ['C', 10], ['C', 5], ['C', 4], ['C', 3],
      ]);
      const unbalContract = assignAutoContract(unbalNorth, unbalSouth);
      expect(unbalContract.strain).toBe('D');
    });
  });

  describe('Level 1 (play-only, no auction)', () => {
    it('returns empty legal bids and starts directly in playing phase', () => {
      expect(getLegalBids([], 1)).toEqual([]);
      expect(getLegalBids([], 1, 'S')).toEqual([]);

      const l1 = createGame({ mode: 'bidding', level: 1, dealer: 'S', seed: 101 });
      expect(l1.mode).toBe('bidding');
      expect(l1.level).toBe(1);
      expect(l1.phase).toBe('playing');
      expect(l1.contract).not.toBeNull();
      expect(() => applyBid(l1, l1.currentTurn, 'P')).toThrow();
    });
  });

  describe('Levels 2–4 (level-only auction)', () => {
    it('allows Pass and 1..7 on empty auction and restricts strictly ascending levels', () => {
      expect(getLegalBids([], 2)).toEqual(['P', '1', '2', '3', '4', '5', '6', '7']);
      expect(isAuctionComplete([])).toBe(false);

      const auction: BidEntry[] = [
        { seat: 'S', bid: '2' },
        { seat: 'W', bid: 'P' },
        { seat: 'N', bid: '4' },
      ];
      expect(getLegalBids(auction, 3)).toEqual(['P', '5', '6', '7']);
      expect(isAuctionComplete(auction)).toBe(false);

      expect(getLegalBids([{ seat: 'S', bid: '7' }], 4)).toEqual(['P']);
    });

    it('detects 4 initial passes as all_pass and requires 3 passes after a bid', () => {
      const threePasses: BidEntry[] = [
        { seat: 'S', bid: 'P' },
        { seat: 'W', bid: 'P' },
        { seat: 'N', bid: 'P' },
      ];
      expect(isAuctionComplete(threePasses)).toBe(false);

      const fourPasses: BidEntry[] = [...threePasses, { seat: 'E', bid: 'P' }];
      expect(getAuctionStatus(fourPasses)).toBe('all_pass');
      expect(getLegalBids(fourPasses, 2)).toEqual([]);

      const openedFourth: BidEntry[] = [
        ...threePasses,
        { seat: 'E', bid: '1' },
        { seat: 'S', bid: 'P' },
        { seat: 'W', bid: 'P' },
      ];
      expect(isAuctionComplete(openedFourth)).toBe(false);

      const ended: BidEntry[] = [...openedFourth, { seat: 'N', bid: 'P' }];
      expect(getAuctionStatus(ended)).toBe('contract');
    });

    it('redeals cleanly on 4 initial passes and transitions to choose_strain on contract', () => {
      const initial = createGame({ mode: 'bidding', level: 2, dealer: 'S', seed: 101 });
      let s = applyBid(initial, 'S', 'P');
      s = applyBid(s, 'W', 'P');
      s = applyBid(s, 'N', 'P');
      s = applyBid(s, 'E', 'P');

      expect(s.phase).toBe('bidding');
      expect(s.dealNumber).toBe(2);
      expect(s.dealer).toBe('W');
      expect(s.currentTurn).toBe('W');
      expect(s.level).toBe(2);
      expect(s.hands).not.toEqual(initial.hands);

      let b = createGame({ mode: 'bidding', level: 4, dealer: 'S', seed: 202 });
      b = applyBid(b, 'S', '2');
      b = applyBid(b, 'W', '3');
      b = applyBid(b, 'N', 'P');
      b = applyBid(b, 'E', 'P');
      b = applyBid(b, 'S', 'P');

      expect(b.phase).toBe('choose_strain');
      expect(b.highestBid).toEqual({ seat: 'W', level: 3, strain: undefined, doubled: 'none' });
      expect(() => applyChooseStrain(b, 'S', 'H')).toThrow();

      const playing = applyChooseStrain(b, 'W', 'H');
      expect(playing.phase).toBe('playing');
      expect(playing.contract).toEqual({
        level: 3,
        strain: 'H',
        declarer: 'W',
        doubled: 'none',
        vulnerable: false,
      });
      expect(playing.currentTurn).toBe('N');
    });
  });

  describe('Levels 5–10 (level + strain, X/XX, Reveal, declarer rule)', () => {
    it('Level 5 enforces ascending strain order (C < D < H < S < NT) and skips choose_strain', () => {
      let s = createGame({ mode: 'bidding', level: 5, dealer: 'S', seed: 404 });
      const openLegal = getLegalBids(s.auction, 5, 'S');
      expect(openLegal).toContain('1C');
      expect(openLegal).toContain('7NT');
      expect(openLegal).not.toContain('X');
      expect(openLegal).not.toContain('R');

      s = applyBid(s, 'S', '1S');
      const wLegal = getLegalBids(s.auction, 5, 'W');
      expect(wLegal).not.toContain('1H');
      expect(wLegal).not.toContain('1S');
      expect(wLegal).toContain('1NT');
      expect(wLegal).toContain('2C');

      s = applyBid(s, 'W', 'P');
      s = applyBid(s, 'N', '4S'); // North is final bidder (Levels 5–8: final bidder declares)
      s = applyBid(s, 'E', 'P');
      s = applyBid(s, 'S', 'P');
      s = applyBid(s, 'W', 'P');

      expect(s.phase).toBe('playing');
      expect(s.contract).toEqual({
        level: 4,
        strain: 'S',
        declarer: 'N',
        doubled: 'none',
        vulnerable: false,
      });
      expect(s.currentTurn).toBe('E'); // Left of North
    });

    it('Level 6 supports Double (X), Redouble (XX), and resets doubled state on new bid', () => {
      let s = createGame({ mode: 'bidding', level: 6, dealer: 'S', seed: 505 });
      expect(getLegalBids(s.auction, 6, 'S')).not.toContain('X');

      s = applyBid(s, 'S', '2S');
      // Opponent W can Double
      expect(getLegalBids(s.auction, 6, 'W')).toContain('X');
      s = applyBid(s, 'W', 'X');
      expect(s.highestBid?.doubled).toBe('X');

      // Partner of South (N) can Redouble; cannot Double again
      const nLegal = getLegalBids(s.auction, 6, 'N');
      expect(nLegal).toContain('XX');
      expect(nLegal).not.toContain('X');
      s = applyBid(s, 'N', 'XX');
      expect(s.highestBid?.doubled).toBe('XX');

      // Running to a higher bid clears doubled state
      s = applyBid(s, 'E', '3C');
      expect(s.highestBid?.doubled).toBe('none');
      s = applyBid(s, 'S', 'X');
      s = applyBid(s, 'W', 'P');
      s = applyBid(s, 'N', 'P');
      s = applyBid(s, 'E', 'P');

      expect(s.phase).toBe('playing');
      expect(s.contract).toEqual({
        level: 3,
        strain: 'C',
        declarer: 'E',
        doubled: 'X',
        vulnerable: false,
      });
    });

    it('Level 9 supports one-time Reveal (R), resets pass count, and uses first-strain-bidder declarer rule', () => {
      let s = createGame({ mode: 'bidding', level: 9, dealer: 'S', seed: 808, dealNumber: 2 });
      // Deal 2 -> NS vulnerable
      expect(s.vulnerability).toBe('NS');
      expect(getLegalBids(s.auction, 9, 'S', s.revealedSeats)).toContain('R');

      s = applyBid(s, 'S', '1H');
      s = applyBid(s, 'W', 'P');
      // North chooses Reveal
      s = applyBid(s, 'N', 'R');
      expect(s.revealedSeats).toEqual(['N']);
      expect(s.phase).toBe('bidding');

      s = applyBid(s, 'E', 'P');
      // South still gets a turn after North's Reveal (only 1 pass since Reveal)
      expect(s.currentTurn).toBe('S');
      s = applyBid(s, 'S', '2H');
      s = applyBid(s, 'W', 'P');
      // North cannot Reveal a second time
      expect(getLegalBids(s.auction, 9, 'N', s.revealedSeats)).not.toContain('R');
      s = applyBid(s, 'N', '4H'); // North makes final bid in Hearts, but South bid Hearts FIRST!
      s = applyBid(s, 'E', 'P');
      s = applyBid(s, 'S', 'P');
      s = applyBid(s, 'W', 'P');

      expect(s.phase).toBe('playing');
      expect(s.contract).toEqual({
        level: 4,
        strain: 'H',
        declarer: 'S', // First NS bidder of Hearts!
        doubled: 'none',
        vulnerable: true,
      });
      expect(s.currentTurn).toBe('W');
    });

    it('Level 9 redeals cleanly if someone Reveals and 3 players pass with no contract bid', () => {
      let s = createGame({ mode: 'bidding', level: 9, dealer: 'S', seed: 809 });
      s = applyBid(s, 'S', 'R');
      s = applyBid(s, 'W', 'P');
      s = applyBid(s, 'N', 'P');
      s = applyBid(s, 'E', 'P');

      expect(s.phase).toBe('bidding');
      expect(s.dealNumber).toBe(2);
      expect(s.dealer).toBe('W');
      expect(s.revealedSeats).toEqual([]);
    });

    it('rejects out-of-turn bids, illegal lower bids, and bidding in wrong phase', () => {
      const initial = createGame({ mode: 'bidding', level: 2, dealer: 'S', seed: 303 });
      expect(() => applyBid(initial, 'W', '1')).toThrow();

      const after3 = applyBid(initial, 'S', '3');
      expect(() => applyBid(after3, 'W', '3')).toThrow();
      expect(() => applyBid(after3, 'W', '2')).toThrow();

      const quick = createGame({ mode: 'quick', seed: 303 });
      expect(() => applyBid(quick, 'W', 'P')).toThrow();

      const level1 = createGame({ mode: 'bidding', level: 1, seed: 303 });
      expect(() => applyBid(level1, 'W', 'P')).toThrow();
    });
  });
});
