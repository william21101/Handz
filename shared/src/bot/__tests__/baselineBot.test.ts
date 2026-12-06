import { describe, expect, it } from 'vitest';
import { baselineBot } from '../baselineBot.js';
import {
  applyBid,
  applyChooseStrain,
  applyPlayCard,
  cardEquals,
  controllerOf,
  createGame,
  getLegalBids,
  sanitizeViewForSeat,
} from '../../engine/index.js';
import { SanitizedGameViewSchema } from '../../protocol.js';
import {
  HANDZ_LEVELS,
  type Card,
  type SanitizedGameView,
  type Suit,
} from '../../types.js';

function makeView(overrides: Partial<SanitizedGameView>): SanitizedGameView {
  return {
    viewerSeat: 'E',
    yourHand: [],
    dummySeat: 'N',
    dummyHand: [],
    allHands: null,
    cardCounts: { N: 4, E: 4, S: 4, W: 4 },
    factSheets: null,
    factSheetsFlipped: false,
    legalCards: [],
    legalBids: [],
    canAct: true,
    activeControlSeat: 'E',
    contract: { level: 4, strain: 'S', declarer: 'S', doubled: 'none', vulnerable: false },
    auction: [],
    highestBid: null,
    currentTurn: 'E',
    currentTrick: [],
    lastTrick: null,
    completedTricks: [],
    completedTricksCount: 0,
    dummyRevealed: true,
    nsTricks: 0,
    ewTricks: 0,
    score: null,
    mode: 'quick',
    level: 4,
    vulnerability: 'none',
    phase: 'playing',
    dealer: 'S',
    dealNumber: 1,
    seed: 1,
    ...overrides,
  };
}

describe('baselineBot — upgraded bidding & card play', () => {
  it('Level 10: makes Takeout Doubles and responds in best unbid major, plus plays 1NT Stayman', () => {
    // 1. Takeout Double of opponent's 1C with 14 HCP and 4-4-4-1 (singleton Club)
    const takeoutHand: Card[] = [
      { suit: 'S', rank: 14 }, { suit: 'S', rank: 11 }, { suit: 'S', rank: 8 }, { suit: 'S', rank: 4 },
      { suit: 'H', rank: 13 }, { suit: 'H', rank: 12 }, { suit: 'H', rank: 7 }, { suit: 'H', rank: 3 },
      { suit: 'D', rank: 14 }, { suit: 'D', rank: 10 }, { suit: 'D', rank: 6 }, { suit: 'D', rank: 2 },
      { suit: 'C', rank: 5 },
    ];
    const takeoutAuction = [{ seat: 'S' as const, bid: '1C' as const }];
    const takeoutCall = baselineBot.chooseBid(
      makeView({
        mode: 'bidding',
        level: 10,
        phase: 'bidding',
        viewerSeat: 'W',
        currentTurn: 'W',
        yourHand: takeoutHand,
        auction: takeoutAuction,
        highestBid: { seat: 'S', level: 1, strain: 'C', doubled: 'none' },
        legalBids: getLegalBids(takeoutAuction, 10, 'W'),
      }),
    );
    expect(takeoutCall).toBe('X');

    // 2. Partner responds to Takeout Double with 4-card Spades
    const respHand: Card[] = [
      { suit: 'S', rank: 13 }, { suit: 'S', rank: 9 }, { suit: 'S', rank: 6 }, { suit: 'S', rank: 2 },
      { suit: 'H', rank: 8 }, { suit: 'H', rank: 5 }, { suit: 'H', rank: 2 },
      { suit: 'D', rank: 11 }, { suit: 'D', rank: 7 }, { suit: 'D', rank: 4 },
      { suit: 'C', rank: 9 }, { suit: 'C', rank: 6 }, { suit: 'C', rank: 3 },
    ];
    const respAuction = [
      { seat: 'S' as const, bid: '1C' as const },
      { seat: 'W' as const, bid: 'X' as const },
      { seat: 'N' as const, bid: 'P' as const },
    ];
    const respCall = baselineBot.chooseBid(
      makeView({
        mode: 'bidding',
        level: 10,
        phase: 'bidding',
        viewerSeat: 'E',
        currentTurn: 'E',
        yourHand: respHand,
        auction: respAuction,
        highestBid: { seat: 'S', level: 1, strain: 'C', doubled: 'X', doubledBy: 'W' },
        legalBids: getLegalBids(respAuction, 10, 'E'),
      }),
    );
    expect(respCall).toBe('1S');

    // 3. Stayman 2C over partner's 1NT opening with 10 HCP and 4 Hearts
    const staymanHand: Card[] = [
      { suit: 'S', rank: 13 }, { suit: 'S', rank: 8 }, { suit: 'S', rank: 4 },
      { suit: 'H', rank: 14 }, { suit: 'H', rank: 11 }, { suit: 'H', rank: 7 }, { suit: 'H', rank: 3 },
      { suit: 'D', rank: 12 }, { suit: 'D', rank: 9 }, { suit: 'D', rank: 5 },
      { suit: 'C', rank: 11 }, { suit: 'C', rank: 6 }, { suit: 'C', rank: 2 },
    ];
    const ntAuction = [
      { seat: 'N' as const, bid: '1NT' as const },
      { seat: 'E' as const, bid: 'P' as const },
    ];
    const staymanCall = baselineBot.chooseBid(
      makeView({
        mode: 'bidding',
        level: 10,
        phase: 'bidding',
        viewerSeat: 'S',
        currentTurn: 'S',
        yourHand: staymanHand,
        auction: ntAuction,
        highestBid: { seat: 'N', level: 1, strain: 'NT', doubled: 'none' },
        legalBids: getLegalBids(ntAuction, 10, 'S'),
      }),
    );
    expect(staymanCall).toBe('2C');
  });

  it('prefers 3NT over an 8-card minor fit on balanced 25+ HCP hands in Levels 4–9', () => {
    const balancedHand: Card[] = [
      { suit: 'S', rank: 14 }, { suit: 'S', rank: 8 }, { suit: 'S', rank: 3 },
      { suit: 'H', rank: 13 }, { suit: 'H', rank: 7 }, { suit: 'H', rank: 2 },
      { suit: 'D', rank: 13 }, { suit: 'D', rank: 12 }, { suit: 'D', rank: 9 }, { suit: 'D', rank: 4 },
      { suit: 'C', rank: 11 }, { suit: 'C', rank: 6 }, { suit: 'C', rank: 2 },
    ]; // 13 HCP, 3S-3H-4D-3C
    const openSheets = {
      N: { suits: { S: 3, H: 3, D: 4, C: 3 }, hcp: 13, visible: true, revealedByAction: false },
      E: { suits: { S: 4, H: 3, D: 3, C: 3 }, hcp: 7, visible: true, revealedByAction: false },
      S: { suits: { S: 3, H: 3, D: 4, C: 3 }, hcp: 13, visible: true, revealedByAction: false },
      W: { suits: { S: 3, H: 4, D: 2, C: 4 }, hcp: 7, visible: true, revealedByAction: false },
    };

    // Level 5: bids 3NT directly instead of stopping in 3D partscore
    const l5Call = baselineBot.chooseBid(
      makeView({
        mode: 'bidding',
        level: 5,
        phase: 'bidding',
        viewerSeat: 'S',
        currentTurn: 'S',
        yourHand: balancedHand,
        factSheets: openSheets,
        legalBids: getLegalBids([], 5, 'S'),
      }),
    );
    expect(l5Call).toBe('3NT');

    // Level 4 chooseStrain also picks NT (not D)
    const l4Strain = baselineBot.chooseStrain(
      makeView({
        mode: 'bidding',
        level: 4,
        phase: 'choose_strain',
        viewerSeat: 'S',
        currentTurn: 'S',
        yourHand: balancedHand,
        factSheets: openSheets,
      }),
    );
    expect(l4Strain).toBe('NT');
  });

  it('Level 10: responds 1S over 1H with 13+ HCP, rebids over 1H->1S & 2C->2D, accepts Stayman invites, and avoids bad overcalls/takeout overbids', () => {
    // 1. 13 HCP with 4 Spades over partner's 1H MUST bid 1S (not jump to 3NT!)
    const strongSpadesResp: Card[] = [
      { suit: 'S', rank: 14 }, { suit: 'S', rank: 12 }, { suit: 'S', rank: 8 }, { suit: 'S', rank: 4 },
      { suit: 'H', rank: 7 }, { suit: 'H', rank: 3 },
      { suit: 'D', rank: 13 }, { suit: 'D', rank: 11 }, { suit: 'D', rank: 6 }, { suit: 'D', rank: 2 },
      { suit: 'C', rank: 13 }, { suit: 'C', rank: 9 }, { suit: 'C', rank: 5 },
    ]; // 13 HCP, 4S-2H-4D-3C
    const oneHAuction = [
      { seat: 'N' as const, bid: '1H' as const },
      { seat: 'E' as const, bid: 'P' as const },
    ];
    expect(
      baselineBot.chooseBid(
        makeView({
          mode: 'bidding',
          level: 10,
          phase: 'bidding',
          viewerSeat: 'S',
          currentTurn: 'S',
          yourHand: strongSpadesResp,
          auction: oneHAuction,
          highestBid: { seat: 'N', level: 1, strain: 'H', doubled: 'none' },
          legalBids: getLegalBids(oneHAuction, 10, 'S'),
        }),
      ),
    ).toBe('1S');

    // 2. Opener with 4 Spades & 14 HCP raises partner's forcing 1S response to 2S (never passes!)
    const oneH4SOpener: Card[] = [
      { suit: 'S', rank: 13 }, { suit: 'S', rank: 11 }, { suit: 'S', rank: 7 }, { suit: 'S', rank: 2 },
      { suit: 'H', rank: 14 }, { suit: 'H', rank: 13 }, { suit: 'H', rank: 10 }, { suit: 'H', rank: 6 }, { suit: 'H', rank: 3 },
      { suit: 'D', rank: 13 }, { suit: 'D', rank: 5 },
      { suit: 'C', rank: 9 }, { suit: 'C', rank: 4 },
    ]; // 14 HCP, 4S-5H-2D-2C
    const oneHOneSAuction = [
      { seat: 'N' as const, bid: '1H' as const },
      { seat: 'E' as const, bid: 'P' as const },
      { seat: 'S' as const, bid: '1S' as const },
      { seat: 'W' as const, bid: 'P' as const },
    ];
    expect(
      baselineBot.chooseBid(
        makeView({
          mode: 'bidding',
          level: 10,
          phase: 'bidding',
          viewerSeat: 'N',
          currentTurn: 'N',
          yourHand: oneH4SOpener,
          auction: oneHOneSAuction,
          highestBid: { seat: 'S', level: 1, strain: 'S', doubled: 'none' },
          legalBids: getLegalBids(oneHOneSAuction, 10, 'N'),
        }),
      ),
    ).toBe('2S');

    // 3. Strong 2C opener NEVER passes artificial 2D waiting response
    const strong2COpener: Card[] = [
      { suit: 'S', rank: 14 }, { suit: 'S', rank: 13 }, { suit: 'S', rank: 12 }, { suit: 'S', rank: 4 },
      { suit: 'H', rank: 14 }, { suit: 'H', rank: 13 }, { suit: 'H', rank: 5 },
      { suit: 'D', rank: 14 }, { suit: 'D', rank: 12 }, { suit: 'D', rank: 3 },
      { suit: 'C', rank: 13 }, { suit: 'C', rank: 8 }, { suit: 'C', rank: 2 },
    ]; // 25 HCP balanced
    const twoCAuction = [
      { seat: 'N' as const, bid: '2C' as const },
      { seat: 'E' as const, bid: 'P' as const },
      { seat: 'S' as const, bid: '2D' as const },
      { seat: 'W' as const, bid: 'P' as const },
    ];
    expect(
      baselineBot.chooseBid(
        makeView({
          mode: 'bidding',
          level: 10,
          phase: 'bidding',
          viewerSeat: 'N',
          currentTurn: 'N',
          yourHand: strong2COpener,
          auction: twoCAuction,
          highestBid: { seat: 'S', level: 2, strain: 'D', doubled: 'none' },
          legalBids: getLegalBids(twoCAuction, 10, 'N'),
        }),
      ),
    ).toBe('3NT');

    // 4. Stayman opener with max 17 HCP accepts 3H invitation on their 3rd bid!
    const max1NTOpener: Card[] = [
      { suit: 'S', rank: 14 }, { suit: 'S', rank: 12 }, { suit: 'S', rank: 5 },
      { suit: 'H', rank: 14 }, { suit: 'H', rank: 13 }, { suit: 'H', rank: 9 }, { suit: 'H', rank: 4 },
      { suit: 'D', rank: 13 }, { suit: 'D', rank: 8 }, { suit: 'D', rank: 3 },
      { suit: 'C', rank: 11 }, { suit: 'C', rank: 7 }, { suit: 'C', rank: 2 },
    ]; // 17 HCP, 3S-4H-3D-3C
    const staymanInviteAuction = [
      { seat: 'N' as const, bid: '1NT' as const },
      { seat: 'E' as const, bid: 'P' as const },
      { seat: 'S' as const, bid: '2C' as const },
      { seat: 'W' as const, bid: 'P' as const },
      { seat: 'N' as const, bid: '2H' as const },
      { seat: 'E' as const, bid: 'P' as const },
      { seat: 'S' as const, bid: '3H' as const },
      { seat: 'W' as const, bid: 'P' as const },
    ];
    expect(
      baselineBot.chooseBid(
        makeView({
          mode: 'bidding',
          level: 10,
          phase: 'bidding',
          viewerSeat: 'N',
          currentTurn: 'N',
          yourHand: max1NTOpener,
          auction: staymanInviteAuction,
          highestBid: { seat: 'S', level: 3, strain: 'H', doubled: 'none' },
          legalBids: getLegalBids(staymanInviteAuction, 10, 'N'),
        }),
      ),
    ).toBe('4H');

    // 5. Minimum 14 HCP Takeout Doubler passes partner's forced 1S response (never jumps to 4S!)
    const minDoubler: Card[] = [
      { suit: 'S', rank: 14 }, { suit: 'S', rank: 11 }, { suit: 'S', rank: 8 }, { suit: 'S', rank: 4 },
      { suit: 'H', rank: 13 }, { suit: 'H', rank: 12 }, { suit: 'H', rank: 7 }, { suit: 'H', rank: 3 },
      { suit: 'D', rank: 14 }, { suit: 'D', rank: 10 }, { suit: 'D', rank: 6 }, { suit: 'D', rank: 2 },
      { suit: 'C', rank: 5 },
    ];
    const doublerRebidAuction = [
      { seat: 'S' as const, bid: '1C' as const },
      { seat: 'W' as const, bid: 'X' as const },
      { seat: 'N' as const, bid: 'P' as const },
      { seat: 'E' as const, bid: '1S' as const },
      { seat: 'S' as const, bid: 'P' as const },
    ];
    expect(
      baselineBot.chooseBid(
        makeView({
          mode: 'bidding',
          level: 10,
          phase: 'bidding',
          viewerSeat: 'W',
          currentTurn: 'W',
          yourHand: minDoubler,
          auction: doublerRebidAuction,
          highestBid: { seat: 'E', level: 1, strain: 'S', doubled: 'none' },
          legalBids: getLegalBids(doublerRebidAuction, 10, 'W'),
        }),
      ),
    ).toBe('P');

    // 6. Never overcalls 1NT without a stopper in opponent's suit, or 1D on 4 cards over 1C
    const noClubStopper16: Card[] = [
      { suit: 'S', rank: 14 }, { suit: 'S', rank: 13 }, { suit: 'S', rank: 6 },
      { suit: 'H', rank: 14 }, { suit: 'H', rank: 12 }, { suit: 'H', rank: 5 },
      { suit: 'D', rank: 13 }, { suit: 'D', rank: 9 }, { suit: 'D', rank: 7 }, { suit: 'D', rank: 4 },
      { suit: 'C', rank: 8 }, { suit: 'C', rank: 5 }, { suit: 'C', rank: 2 },
    ]; // 16 HCP, 3S-3H-4D-3C, NO Club stopper and not short in Clubs for X
    const opp1C = [{ seat: 'S' as const, bid: '1C' as const }];
    expect(
      baselineBot.chooseBid(
        makeView({
          mode: 'bidding',
          level: 10,
          phase: 'bidding',
          viewerSeat: 'W',
          currentTurn: 'W',
          yourHand: noClubStopper16,
          auction: opp1C,
          highestBid: { seat: 'S', level: 1, strain: 'C', doubled: 'none' },
          legalBids: getLegalBids(opp1C, 10, 'W'),
        }),
      ),
    ).toBe('P');
  });

  it('Level 10: responds 2M (sign-off) and 3M (invitational) over 1NT with 5+ major, and 1NT opener passes 2M / accepts 3M appropriately', () => {
    const ntAuction = [
      { seat: 'N' as const, bid: '1NT' as const },
      { seat: 'E' as const, bid: 'P' as const },
    ];

    // 1. Weak 5 HCP with 5 Spades -> 2S sign-off
    const weak5Spades: Card[] = [
      { suit: 'S', rank: 13 }, { suit: 'S', rank: 9 }, { suit: 'S', rank: 7 }, { suit: 'S', rank: 4 }, { suit: 'S', rank: 2 },
      { suit: 'H', rank: 12 }, { suit: 'H', rank: 6 }, { suit: 'H', rank: 3 },
      { suit: 'D', rank: 8 }, { suit: 'D', rank: 5 }, { suit: 'D', rank: 2 },
      { suit: 'C', rank: 7 }, { suit: 'C', rank: 4 },
    ];
    expect(
      baselineBot.chooseBid(
        makeView({
          mode: 'bidding',
          level: 10,
          phase: 'bidding',
          viewerSeat: 'S',
          currentTurn: 'S',
          yourHand: weak5Spades,
          auction: ntAuction,
          highestBid: { seat: 'N', level: 1, strain: 'NT', doubled: 'none' },
          legalBids: getLegalBids(ntAuction, 10, 'S'),
        }),
      ),
    ).toBe('2S');

    // 2. Weak 6 HCP with 6 Hearts and 5 Spades -> 2H (longer major)
    const weak6H5S: Card[] = [
      { suit: 'S', rank: 13 }, { suit: 'S', rank: 9 }, { suit: 'S', rank: 6 }, { suit: 'S', rank: 4 }, { suit: 'S', rank: 2 },
      { suit: 'H', rank: 13 }, { suit: 'H', rank: 10 }, { suit: 'H', rank: 8 }, { suit: 'H', rank: 6 }, { suit: 'H', rank: 4 }, { suit: 'H', rank: 2 },
      { suit: 'D', rank: 5 },
      { suit: 'C', rank: 3 },
    ];
    expect(
      baselineBot.chooseBid(
        makeView({
          mode: 'bidding',
          level: 10,
          phase: 'bidding',
          viewerSeat: 'S',
          currentTurn: 'S',
          yourHand: weak6H5S,
          auction: ntAuction,
          highestBid: { seat: 'N', level: 1, strain: 'NT', doubled: 'none' },
          legalBids: getLegalBids(ntAuction, 10, 'S'),
        }),
      ),
    ).toBe('2H');

    // 3. Weak 4 HCP with 5 Spades and 5 Hearts -> 2S (Spades on tie)
    const weak5S5H: Card[] = [
      { suit: 'S', rank: 14 }, { suit: 'S', rank: 9 }, { suit: 'S', rank: 6 }, { suit: 'S', rank: 4 }, { suit: 'S', rank: 2 },
      { suit: 'H', rank: 10 }, { suit: 'H', rank: 8 }, { suit: 'H', rank: 6 }, { suit: 'H', rank: 4 }, { suit: 'H', rank: 2 },
      { suit: 'D', rank: 7 }, { suit: 'D', rank: 3 },
      { suit: 'C', rank: 5 },
    ];
    expect(
      baselineBot.chooseBid(
        makeView({
          mode: 'bidding',
          level: 10,
          phase: 'bidding',
          viewerSeat: 'S',
          currentTurn: 'S',
          yourHand: weak5S5H,
          auction: ntAuction,
          highestBid: { seat: 'N', level: 1, strain: 'NT', doubled: 'none' },
          legalBids: getLegalBids(ntAuction, 10, 'S'),
        }),
      ),
    ).toBe('2S');

    // 4. 1NT opener with MAX 17 HCP & 4-card support MUST PASS partner's weak 2S sign-off!
    const opener17With4S: Card[] = [
      { suit: 'S', rank: 14 }, { suit: 'S', rank: 12 }, { suit: 'S', rank: 8 }, { suit: 'S', rank: 4 },
      { suit: 'H', rank: 14 }, { suit: 'H', rank: 9 }, { suit: 'H', rank: 5 },
      { suit: 'D', rank: 13 }, { suit: 'D', rank: 11 }, { suit: 'D', rank: 6 },
      { suit: 'C', rank: 13 }, { suit: 'C', rank: 7 }, { suit: 'C', rank: 2 },
    ];
    const signOff2SAuction = [
      { seat: 'N' as const, bid: '1NT' as const },
      { seat: 'E' as const, bid: 'P' as const },
      { seat: 'S' as const, bid: '2S' as const },
      { seat: 'W' as const, bid: 'P' as const },
    ];
    expect(
      baselineBot.chooseBid(
        makeView({
          mode: 'bidding',
          level: 10,
          phase: 'bidding',
          viewerSeat: 'N',
          currentTurn: 'N',
          yourHand: opener17With4S,
          auction: signOff2SAuction,
          highestBid: { seat: 'S', level: 2, strain: 'S', doubled: 'none' },
          legalBids: getLegalBids(signOff2SAuction, 10, 'N'),
        }),
      ),
    ).toBe('P');

    // 5. Invitational 8 HCP with 5 Hearts -> 3H (not 2NT!)
    const inv8H: Card[] = [
      { suit: 'S', rank: 12 }, { suit: 'S', rank: 8 }, { suit: 'S', rank: 4 },
      { suit: 'H', rank: 14 }, { suit: 'H', rank: 10 }, { suit: 'H', rank: 8 }, { suit: 'H', rank: 5 }, { suit: 'H', rank: 2 },
      { suit: 'D', rank: 12 }, { suit: 'D', rank: 7 }, { suit: 'D', rank: 3 },
      { suit: 'C', rank: 9 }, { suit: 'C', rank: 4 },
    ];
    expect(
      baselineBot.chooseBid(
        makeView({
          mode: 'bidding',
          level: 10,
          phase: 'bidding',
          viewerSeat: 'S',
          currentTurn: 'S',
          yourHand: inv8H,
          auction: ntAuction,
          highestBid: { seat: 'N', level: 1, strain: 'NT', doubled: 'none' },
          legalBids: getLegalBids(ntAuction, 10, 'S'),
        }),
      ),
    ).toBe('3H');

    // 6. Invitational 9 HCP with 5 Spades and 5 Hearts -> 3S (Spades on tie)
    const inv9S5H: Card[] = [
      { suit: 'S', rank: 14 }, { suit: 'S', rank: 11 }, { suit: 'S', rank: 8 }, { suit: 'S', rank: 5 }, { suit: 'S', rank: 2 },
      { suit: 'H', rank: 13 }, { suit: 'H', rank: 11 }, { suit: 'H', rank: 9 }, { suit: 'H', rank: 6 }, { suit: 'H', rank: 3 },
      { suit: 'D', rank: 7 }, { suit: 'D', rank: 4 },
      { suit: 'C', rank: 6 },
    ];
    expect(
      baselineBot.chooseBid(
        makeView({
          mode: 'bidding',
          level: 10,
          phase: 'bidding',
          viewerSeat: 'S',
          currentTurn: 'S',
          yourHand: inv9S5H,
          auction: ntAuction,
          highestBid: { seat: 'N', level: 1, strain: 'NT', doubled: 'none' },
          legalBids: getLegalBids(ntAuction, 10, 'S'),
        }),
      ),
    ).toBe('3S');

    // 7. 1NT opener with 15 HCP & 3-card Spade support accepts 3S -> 4S
    const opener15With3S: Card[] = [
      { suit: 'S', rank: 13 }, { suit: 'S', rank: 10 }, { suit: 'S', rank: 5 },
      { suit: 'H', rank: 14 }, { suit: 'H', rank: 9 }, { suit: 'H', rank: 4 },
      { suit: 'D', rank: 14 }, { suit: 'D', rank: 12 }, { suit: 'D', rank: 7 }, { suit: 'D', rank: 3 },
      { suit: 'C', rank: 12 }, { suit: 'C', rank: 8 }, { suit: 'C', rank: 2 },
    ];
    const invite3SAuction = [
      { seat: 'N' as const, bid: '1NT' as const },
      { seat: 'E' as const, bid: 'P' as const },
      { seat: 'S' as const, bid: '3S' as const },
      { seat: 'W' as const, bid: 'P' as const },
    ];
    expect(
      baselineBot.chooseBid(
        makeView({
          mode: 'bidding',
          level: 10,
          phase: 'bidding',
          viewerSeat: 'N',
          currentTurn: 'N',
          yourHand: opener15With3S,
          auction: invite3SAuction,
          highestBid: { seat: 'S', level: 3, strain: 'S', doubled: 'none' },
          legalBids: getLegalBids(invite3SAuction, 10, 'N'),
        }),
      ),
    ).toBe('4S');

    // 8. 1NT opener with 16 HCP & 2-card Heart support accepts 3H -> 4H
    const opener16With2H: Card[] = [
      { suit: 'S', rank: 14 }, { suit: 'S', rank: 12 }, { suit: 'S', rank: 9 }, { suit: 'S', rank: 4 },
      { suit: 'H', rank: 13 }, { suit: 'H', rank: 7 },
      { suit: 'D', rank: 14 }, { suit: 'D', rank: 10 }, { suit: 'D', rank: 6 }, { suit: 'D', rank: 3 },
      { suit: 'C', rank: 13 }, { suit: 'C', rank: 8 }, { suit: 'C', rank: 2 },
    ];
    const invite3HAuction = [
      { seat: 'N' as const, bid: '1NT' as const },
      { seat: 'E' as const, bid: 'P' as const },
      { seat: 'S' as const, bid: '3H' as const },
      { seat: 'W' as const, bid: 'P' as const },
    ];
    expect(
      baselineBot.chooseBid(
        makeView({
          mode: 'bidding',
          level: 10,
          phase: 'bidding',
          viewerSeat: 'N',
          currentTurn: 'N',
          yourHand: opener16With2H,
          auction: invite3HAuction,
          highestBid: { seat: 'S', level: 3, strain: 'H', doubled: 'none' },
          legalBids: getLegalBids(invite3HAuction, 10, 'N'),
        }),
      ),
    ).toBe('4H');

    // 9. 1NT opener with min 15 HCP & only 2-card Spade support declines 3S -> Pass
    const opener15With2S: Card[] = [
      { suit: 'S', rank: 13 }, { suit: 'S', rank: 5 },
      { suit: 'H', rank: 14 }, { suit: 'H', rank: 10 }, { suit: 'H', rank: 8 }, { suit: 'H', rank: 4 },
      { suit: 'D', rank: 14 }, { suit: 'D', rank: 12 }, { suit: 'D', rank: 7 }, { suit: 'D', rank: 3 },
      { suit: 'C', rank: 12 }, { suit: 'C', rank: 8 }, { suit: 'C', rank: 2 },
    ];
    expect(
      baselineBot.chooseBid(
        makeView({
          mode: 'bidding',
          level: 10,
          phase: 'bidding',
          viewerSeat: 'N',
          currentTurn: 'N',
          yourHand: opener15With2S,
          auction: invite3SAuction,
          highestBid: { seat: 'S', level: 3, strain: 'S', doubled: 'none' },
          legalBids: getLegalBids(invite3SAuction, 10, 'N'),
        }),
      ),
    ).toBe('P');
  });

  it('chooses best combined fit using Fact Sheets in chooseStrain', () => {
    const balanced: Card[] = [
      { suit: 'S', rank: 14 }, { suit: 'S', rank: 9 }, { suit: 'S', rank: 5 }, { suit: 'S', rank: 2 },
      { suit: 'H', rank: 13 }, { suit: 'H', rank: 8 }, { suit: 'H', rank: 3 },
      { suit: 'D', rank: 12 }, { suit: 'D', rank: 7 }, { suit: 'D', rank: 4 },
      { suit: 'C', rank: 11 }, { suit: 'C', rank: 6 }, { suit: 'C', rank: 2 },
    ];
    expect(baselineBot.chooseStrain(makeView({ yourHand: balanced }))).toBe('NT');

    expect(
      baselineBot.chooseStrain(
        makeView({
          viewerSeat: 'S',
          yourHand: balanced,
          factSheets: {
            N: { suits: { S: 2, H: 5, D: 3, C: 3 }, hcp: 11, visible: true, revealedByAction: false },
            E: { suits: { S: 3, H: 3, D: 4, C: 3 }, hcp: 9, visible: true, revealedByAction: false },
            S: { suits: { S: 4, H: 3, D: 3, C: 3 }, hcp: 10, visible: true, revealedByAction: false },
            W: { suits: { S: 4, H: 2, D: 3, C: 4 }, hcp: 10, visible: true, revealedByAction: false },
          },
        }),
      ),
    ).toBe('H');
  });

  it('plays core bridge card-play tactics (2nd hand low, cover honor, 3rd hand finesse & equals, sequence opening lead, trump drawing)', () => {
    // 1. Second hand low on a small card lead (don't fly up with K)
    const secondLow = baselineBot.chooseCard(
      makeView({
        currentTurn: 'E',
        currentTrick: [{ seat: 'N', card: { suit: 'H', rank: 4 } }],
        legalCards: [
          { suit: 'H', rank: 13 },
          { suit: 'H', rank: 6 },
          { suit: 'H', rank: 3 },
        ],
      }),
    );
    expect(secondLow).toEqual({ suit: 'H', rank: 3 });

    // 2. Second hand covers an honor (Q) with an honor (K)
    const coverHonor = baselineBot.chooseCard(
      makeView({
        currentTurn: 'E',
        currentTrick: [{ seat: 'N', card: { suit: 'H', rank: 12 } }],
        legalCards: [
          { suit: 'H', rank: 13 },
          { suit: 'H', rank: 6 },
          { suit: 'H', rank: 3 },
        ],
      }),
    );
    expect(coverHonor).toEqual({ suit: 'H', rank: 13 });

    // 3. Third hand takes AQ finesse when K is still unseen
    const aqFinesse = baselineBot.chooseCard(
      makeView({
        viewerSeat: 'S',
        currentTurn: 'S',
        contract: { level: 3, strain: 'NT', declarer: 'S' },
        currentTrick: [
          { seat: 'N', card: { suit: 'D', rank: 4 } },
          { seat: 'E', card: { suit: 'D', rank: 6 } },
        ],
        legalCards: [
          { suit: 'D', rank: 14 },
          { suit: 'D', rank: 12 },
          { suit: 'D', rank: 2 },
        ],
      }),
    );
    expect(aqFinesse).toEqual({ suit: 'D', rank: 12 });

    // 4. Third hand plays lowest of touching equals (Q from KQ)
    const lowestEqual = baselineBot.chooseCard(
      makeView({
        currentTurn: 'E',
        currentTrick: [
          { seat: 'W', card: { suit: 'C', rank: 4 } },
          { seat: 'N', card: { suit: 'C', rank: 7 } },
        ],
        legalCards: [
          { suit: 'C', rank: 13 },
          { suit: 'C', rank: 12 },
          { suit: 'C', rank: 3 },
        ],
      }),
    );
    expect(lowestEqual).toEqual({ suit: 'C', rank: 12 });

    // 5. Opening lead: top of honor sequence KQJ -> K (not underleading Ace)
    const openingLead = baselineBot.chooseCard(
      makeView({
        viewerSeat: 'W',
        currentTurn: 'W',
        dummyRevealed: false,
        dummyHand: null,
        completedTricksCount: 0,
        contract: { level: 4, strain: 'S', declarer: 'S' },
        currentTrick: [],
        legalCards: [
          { suit: 'H', rank: 13 },
          { suit: 'H', rank: 12 },
          { suit: 'H', rank: 11 },
          { suit: 'D', rank: 14 },
          { suit: 'D', rank: 8 },
          { suit: 'D', rank: 4 },
          { suit: 'D', rank: 2 },
        ],
      }),
    );
    expect(openingLead).toEqual({ suit: 'H', rank: 13 });

    // 6. Declarer draws trumps when opponents still hold trumps and our side controls trumps
    const drawTrump = baselineBot.chooseCard(
      makeView({
        viewerSeat: 'S',
        currentTurn: 'S',
        contract: { level: 4, strain: 'S', declarer: 'S' },
        yourHand: [
          { suit: 'S', rank: 14 }, { suit: 'S', rank: 13 }, { suit: 'S', rank: 8 }, { suit: 'S', rank: 5 },
          { suit: 'H', rank: 9 }, { suit: 'H', rank: 4 },
        ],
        dummyHand: [
          { suit: 'S', rank: 10 }, { suit: 'S', rank: 7 }, { suit: 'S', rank: 3 },
          { suit: 'H', rank: 11 }, { suit: 'H', rank: 6 }, { suit: 'C', rank: 8 },
        ],
        legalCards: [
          { suit: 'S', rank: 14 }, { suit: 'S', rank: 13 }, { suit: 'S', rank: 8 }, { suit: 'S', rank: 5 },
          { suit: 'H', rank: 9 }, { suit: 'H', rank: 4 },
        ],
        currentTrick: [],
        completedTricksCount: 3,
      }),
    );
    expect(drawTrump).toEqual({ suit: 'S', rank: 14 });

    // 7. Defender leads THROUGH dummy's strength (West: W->N->E->S) and UP TO dummy's weakness (East: E->S->W->N)
    const dummyForThroughUpTo: Card[] = [
      { suit: 'H', rank: 13 }, { suit: 'H', rank: 6 }, { suit: 'H', rank: 3 }, // vulnerable Kxx
      { suit: 'D', rank: 9 }, { suit: 'D', rank: 5 }, { suit: 'D', rank: 2 },   // weakness <= 10
    ];
    const defenderCards: Card[] = [
      { suit: 'H', rank: 8 }, { suit: 'H', rank: 4 }, { suit: 'H', rank: 2 },
      { suit: 'D', rank: 8 }, { suit: 'D', rank: 4 }, { suit: 'D', rank: 3 },
    ];
    // West sits BEFORE dummy (North) -> must lead Hearts THROUGH dummy's K
    const westLead = baselineBot.chooseCard(
      makeView({
        viewerSeat: 'W',
        currentTurn: 'W',
        dummySeat: 'N',
        dummyRevealed: true,
        dummyHand: dummyForThroughUpTo,
        yourHand: defenderCards,
        legalCards: defenderCards,
        contract: { level: 3, strain: 'NT', declarer: 'S' },
        completedTricksCount: 2,
        currentTrick: [],
      }),
    );
    expect(westLead.suit).toBe('H');

    // East sits AFTER dummy (North) -> must lead Diamonds UP TO dummy's weakness
    const eastLead = baselineBot.chooseCard(
      makeView({
        viewerSeat: 'E',
        currentTurn: 'E',
        dummySeat: 'N',
        dummyRevealed: true,
        dummyHand: dummyForThroughUpTo,
        yourHand: defenderCards,
        legalCards: defenderCards,
        contract: { level: 3, strain: 'NT', declarer: 'S' },
        completedTricksCount: 2,
        currentTrick: [],
      }),
    );
    expect(eastLead.suit).toBe('D');

    // 8. Declarer does not crash dummy's singleton Ace when leading from Kx
    const noCrash = baselineBot.chooseCard(
      makeView({
        viewerSeat: 'S',
        currentTurn: 'S',
        dummySeat: 'N',
        dummyRevealed: true,
        contract: { level: 3, strain: 'NT', declarer: 'S' },
        yourHand: [
          { suit: 'D', rank: 13 }, { suit: 'D', rank: 5 },
          { suit: 'C', rank: 6 }, { suit: 'C', rank: 4 },
        ],
        dummyHand: [
          { suit: 'D', rank: 14 },
          { suit: 'C', rank: 8 }, { suit: 'C', rank: 3 }, { suit: 'C', rank: 2 },
        ],
        legalCards: [
          { suit: 'D', rank: 13 }, { suit: 'D', rank: 5 },
          { suit: 'C', rank: 6 }, { suit: 'C', rank: 4 },
        ],
        completedTricksCount: 5,
        currentTrick: [],
      }),
    );
    expect(noCrash).toEqual({ suit: 'D', rank: 5 });
  });

  it("leads partner's natural bid suit on opening lead and skips artificial Level 10 bids (Stayman 2C, strong 2C, waiting 2D)", () => {
    const partnerBidDiamondsAuction = [
      { seat: 'N' as const, bid: '1C' as const },
      { seat: 'E' as const, bid: '1D' as const },
      { seat: 'S' as const, bid: '1S' as const },
      { seat: 'W' as const, bid: 'P' as const },
      { seat: 'N' as const, bid: '4S' as const },
      { seat: 'E' as const, bid: 'P' as const },
      { seat: 'S' as const, bid: 'P' as const },
      { seat: 'W' as const, bid: 'P' as const },
    ];

    // 1. Doubleton in partner's bid suit: leads top of doubleton ahead of singleton / 4th-best
    const doubletonPartnerHand: Card[] = [
      { suit: 'S', rank: 8 }, { suit: 'S', rank: 5 }, { suit: 'S', rank: 3 },
      { suit: 'H', rank: 13 }, { suit: 'H', rank: 10 }, { suit: 'H', rank: 7 }, { suit: 'H', rank: 4 }, { suit: 'H', rank: 2 },
      { suit: 'D', rank: 9 }, { suit: 'D', rank: 4 },
      { suit: 'C', rank: 6 },
    ];
    expect(
      baselineBot.chooseCard(
        makeView({
          mode: 'bidding',
          level: 10,
          viewerSeat: 'W',
          currentTurn: 'W',
          dummyRevealed: false,
          dummyHand: null,
          completedTricksCount: 0,
          contract: { level: 4, strain: 'S', declarer: 'S' },
          auction: partnerBidDiamondsAuction,
          currentTrick: [],
          yourHand: doubletonPartnerHand,
          legalCards: doubletonPartnerHand,
        }),
      ),
    ).toEqual({ suit: 'D', rank: 9 });

    // 2. Ace in partner's bid suit against a suit contract: cash Ace (never underlead it)
    const acePartnerHand: Card[] = [
      { suit: 'S', rank: 7 }, { suit: 'S', rank: 4 },
      { suit: 'H', rank: 13 }, { suit: 'H', rank: 9 }, { suit: 'H', rank: 7 }, { suit: 'H', rank: 4 }, { suit: 'H', rank: 2 },
      { suit: 'D', rank: 14 }, { suit: 'D', rank: 8 }, { suit: 'D', rank: 3 },
      { suit: 'C', rank: 8 }, { suit: 'C', rank: 6 }, { suit: 'C', rank: 2 },
    ];
    expect(
      baselineBot.chooseCard(
        makeView({
          mode: 'bidding',
          level: 10,
          viewerSeat: 'W',
          currentTurn: 'W',
          dummyRevealed: false,
          dummyHand: null,
          completedTricksCount: 0,
          contract: { level: 4, strain: 'S', declarer: 'S' },
          auction: partnerBidDiamondsAuction,
          currentTrick: [],
          yourHand: acePartnerHand,
          legalCards: acePartnerHand,
        }),
      ),
    ).toEqual({ suit: 'D', rank: 14 });

    // 3. 3+ cards in partner's suit: top of touching honors (KQ5 -> K), else lowest / 4th-best
    const partnerBidHeartsNT = [
      { seat: 'N' as const, bid: '1C' as const },
      { seat: 'E' as const, bid: '1H' as const },
      { seat: 'S' as const, bid: '3NT' as const },
      { seat: 'W' as const, bid: 'P' as const },
      { seat: 'N' as const, bid: 'P' as const },
      { seat: 'E' as const, bid: 'P' as const },
    ];
    const touchingHonorsPartnerHand: Card[] = [
      { suit: 'H', rank: 13 }, { suit: 'H', rank: 12 }, { suit: 'H', rank: 5 },
      { suit: 'D', rank: 10 }, { suit: 'D', rank: 8 }, { suit: 'D', rank: 6 }, { suit: 'D', rank: 3 }, { suit: 'D', rank: 2 },
    ];
    expect(
      baselineBot.chooseCard(
        makeView({
          mode: 'bidding',
          level: 10,
          viewerSeat: 'W',
          currentTurn: 'W',
          dummyRevealed: false,
          dummyHand: null,
          completedTricksCount: 0,
          contract: { level: 3, strain: 'NT', declarer: 'S' },
          auction: partnerBidHeartsNT,
          currentTrick: [],
          yourHand: touchingHonorsPartnerHand,
          legalCards: touchingHonorsPartnerHand,
        }),
      ),
    ).toEqual({ suit: 'H', rank: 13 });

    const threeLowPartnerHand: Card[] = [
      { suit: 'H', rank: 13 }, { suit: 'H', rank: 8 }, { suit: 'H', rank: 4 },
      { suit: 'D', rank: 10 }, { suit: 'D', rank: 8 }, { suit: 'D', rank: 6 }, { suit: 'D', rank: 3 }, { suit: 'D', rank: 2 },
    ];
    expect(
      baselineBot.chooseCard(
        makeView({
          mode: 'bidding',
          level: 10,
          viewerSeat: 'W',
          currentTurn: 'W',
          dummyRevealed: false,
          dummyHand: null,
          completedTricksCount: 0,
          contract: { level: 3, strain: 'NT', declarer: 'S' },
          auction: partnerBidHeartsNT,
          currentTrick: [],
          yourHand: threeLowPartnerHand,
          legalCards: threeLowPartnerHand,
        }),
      ),
    ).toEqual({ suit: 'H', rank: 4 });

    // 4. AK/KQJ honor sequence still takes priority over partner's bid suit
    const sequenceOverPartnerHand: Card[] = [
      { suit: 'S', rank: 8 }, { suit: 'S', rank: 5 },
      { suit: 'H', rank: 13 }, { suit: 'H', rank: 12 }, { suit: 'H', rank: 11 }, { suit: 'H', rank: 5 },
      { suit: 'D', rank: 9 }, { suit: 'D', rank: 4 },
      { suit: 'C', rank: 8 }, { suit: 'C', rank: 6 }, { suit: 'C', rank: 3 },
    ];
    expect(
      baselineBot.chooseCard(
        makeView({
          mode: 'bidding',
          level: 10,
          viewerSeat: 'W',
          currentTurn: 'W',
          dummyRevealed: false,
          dummyHand: null,
          completedTricksCount: 0,
          contract: { level: 4, strain: 'S', declarer: 'S' },
          auction: partnerBidDiamondsAuction,
          currentTrick: [],
          yourHand: sequenceOverPartnerHand,
          legalCards: sequenceOverPartnerHand,
        }),
      ),
    ).toEqual({ suit: 'H', rank: 13 });

    // 5. Skips artificial Stayman 2C (W opened 1NT, E bid Stayman 2C, opps play 4S)
    const staymanAuction = [
      { seat: 'W' as const, bid: '1NT' as const },
      { seat: 'N' as const, bid: 'P' as const },
      { seat: 'E' as const, bid: '2C' as const },
      { seat: 'S' as const, bid: '2S' as const },
      { seat: 'W' as const, bid: 'P' as const },
      { seat: 'N' as const, bid: '4S' as const },
      { seat: 'E' as const, bid: 'P' as const },
      { seat: 'S' as const, bid: 'P' as const },
      { seat: 'W' as const, bid: 'P' as const },
    ];
    const staymanLeadHand: Card[] = [
      { suit: 'S', rank: 7 }, { suit: 'S', rank: 5 }, { suit: 'S', rank: 2 },
      { suit: 'H', rank: 8 }, { suit: 'H', rank: 6 }, { suit: 'H', rank: 3 },
      { suit: 'D', rank: 13 }, { suit: 'D', rank: 10 }, { suit: 'D', rank: 7 }, { suit: 'D', rank: 4 }, { suit: 'D', rank: 2 },
      { suit: 'C', rank: 9 }, { suit: 'C', rank: 4 },
    ];
    expect(
      baselineBot.chooseCard(
        makeView({
          mode: 'bidding',
          level: 10,
          viewerSeat: 'W',
          currentTurn: 'W',
          dummyRevealed: false,
          dummyHand: null,
          completedTricksCount: 0,
          contract: { level: 4, strain: 'S', declarer: 'S' },
          auction: staymanAuction,
          currentTrick: [],
          yourHand: staymanLeadHand,
          legalCards: staymanLeadHand,
        }),
      ),
    ).toEqual({ suit: 'D', rank: 4 });

    // 6. Skips artificial strong 2C opening and artificial 2D waiting response
    const strong2CAuction = [
      { seat: 'E' as const, bid: '2C' as const },
      { seat: 'S' as const, bid: '2S' as const },
      { seat: 'W' as const, bid: 'P' as const },
      { seat: 'N' as const, bid: '4S' as const },
      { seat: 'E' as const, bid: 'P' as const },
      { seat: 'S' as const, bid: 'P' as const },
      { seat: 'W' as const, bid: 'P' as const },
    ];
    expect(
      baselineBot.chooseCard(
        makeView({
          mode: 'bidding',
          level: 10,
          viewerSeat: 'W',
          currentTurn: 'W',
          dummyRevealed: false,
          dummyHand: null,
          completedTricksCount: 0,
          contract: { level: 4, strain: 'S', declarer: 'S' },
          auction: strong2CAuction,
          currentTrick: [],
          yourHand: staymanLeadHand,
          legalCards: staymanLeadHand,
        }),
      ),
    ).toEqual({ suit: 'D', rank: 4 });

    const waiting2DAuction = [
      { seat: 'W' as const, bid: '2C' as const },
      { seat: 'N' as const, bid: 'P' as const },
      { seat: 'E' as const, bid: '2D' as const },
      { seat: 'S' as const, bid: '2S' as const },
      { seat: 'W' as const, bid: 'P' as const },
      { seat: 'N' as const, bid: '4S' as const },
      { seat: 'E' as const, bid: 'P' as const },
      { seat: 'S' as const, bid: 'P' as const },
      { seat: 'W' as const, bid: 'P' as const },
    ];
    const waitingLeadHand: Card[] = [
      { suit: 'S', rank: 7 }, { suit: 'S', rank: 5 }, { suit: 'S', rank: 2 },
      { suit: 'H', rank: 13 }, { suit: 'H', rank: 10 }, { suit: 'H', rank: 7 }, { suit: 'H', rank: 4 }, { suit: 'H', rank: 2 },
      { suit: 'D', rank: 9 }, { suit: 'D', rank: 4 },
      { suit: 'C', rank: 8 }, { suit: 'C', rank: 6 }, { suit: 'C', rank: 3 },
    ];
    expect(
      baselineBot.chooseCard(
        makeView({
          mode: 'bidding',
          level: 10,
          viewerSeat: 'W',
          currentTurn: 'W',
          dummyRevealed: false,
          dummyHand: null,
          completedTricksCount: 0,
          contract: { level: 4, strain: 'S', declarer: 'S' },
          auction: waiting2DAuction,
          currentTrick: [],
          yourHand: waitingLeadHand,
          legalCards: waitingLeadHand,
        }),
      ),
    ).toEqual({ suit: 'H', rank: 4 });
  });

  it('endgame alpha-beta solver finds exact winning cash order in a 2-trick endgame', () => {
    // 2 tricks left (completedTricksCount = 11), 3NT by South, South on lead!
    // South holds: D-A (winner) and S-2 (entry to Dummy's S-A? Wait: Dummy holds S-A and C-2).
    // East/West hold S-K, D-K, C-A, C-K.
    // If South cashes D-A first then plays S-2 to Dummy's S-A -> wins BOTH tricks (2/2)!
    // If South plays S-2 first -> Dummy wins S-A, then Dummy is stuck with C-2 and loses trick 2 to C-A (only 1/2)!
    // Wait: both orders work unless Dummy has C-2 and South has D-A + S-2 while Dummy has S-A + C-2:
    //   Order A: lead D-A (S wins), then lead S-2 -> N wins S-A => 2 tricks!
    //   Order B: lead S-2 -> N wins S-A, then N MUST lead C-2 -> opponents win C-A => only 1 trick!
    // Construct played cards so ONLY those 8 cards remain unplayed:
    const remaining = new Set(['D-14', 'S-2', 'S-14', 'C-2', 'S-13', 'D-13', 'C-14', 'C-13']);
    const fakeTricks = [];
    const played: Card[] = [];
    for (const s of ['S', 'H', 'D', 'C'] as const) {
      for (const r of [2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14] as const) {
        if (!remaining.has(`${s}-${r}`)) played.push({ suit: s, rank: r });
      }
    }
    for (let i = 0; i < 11; i++) {
      fakeTricks.push({
        index: i,
        leader: 'S' as const,
        winner: 'S' as const,
        plays: [
          { seat: 'S' as const, card: played[i * 4]! },
          { seat: 'W' as const, card: played[i * 4 + 1]! },
          { seat: 'N' as const, card: played[i * 4 + 2]! },
          { seat: 'E' as const, card: played[i * 4 + 3]! },
        ],
      });
    }

    const endgameView = makeView({
      viewerSeat: 'S',
      currentTurn: 'S',
      dummySeat: 'N',
      contract: { level: 3, strain: 'NT', declarer: 'S' },
      yourHand: [{ suit: 'D', rank: 14 }, { suit: 'S', rank: 2 }],
      dummyHand: [{ suit: 'S', rank: 14 }, { suit: 'C', rank: 2 }],
      legalCards: [{ suit: 'D', rank: 14 }, { suit: 'S', rank: 2 }],
      cardCounts: { N: 2, E: 2, S: 2, W: 2 },
      completedTricks: fakeTricks,
      completedTricksCount: 11,
      currentTrick: [],
      seed: 42,
    });

    // Solver MUST cash D-A first to avoid stranding D-A in hand!
    const play = baselineBot.chooseCard(endgameView);
    expect(play).toEqual({ suit: 'D', rank: 14 });
  });

  it('endgame alpha-beta does NOT prune a winning card separated by a rank already on the current trick', () => {
    // 2 tricks left (completedTricksCount = 11), 3NT by South.
    // Trick 12: W led H-10, N played H-2, E (3rd hand) holds H-A, H-J, and S-2? Wait: 2 cards left -> E holds H-J, H-9!
    // Wait: make it 3 tricks left so E holds H-A, H-J, H-9; W led H-10 (from H-10, S-2, D-2), N played H-2 (from H-2, S-3, D-3),
    // S holds H-Q, H-3, C-2 (so H-A beats H-Q, while H-J loses to H-Q... wait: give S H-8, C-A, D-A and W H-10, H-4, C-2, N H-2, D-3, C-3, E H-A, H-J, H-9).
    // Even cleaner: 2 tricks left, E (4th hand!) is last to play!
    // W led H-4, N played H-10, E? No, order is N -> E -> S -> W.
    // Suppose N led H-10, E played H-2, S holds H-A, H-J, H-9? (3 tricks left!)
    // Remaining 12 cards (3 tricks left):
    //   N (just led H-10): left with C-2, D-2
    //   E (just played H-2): left with C-3, D-3
    //   S (to play 3rd): H-A, H-J, H-9 (3 cards!)
    //   W (plays 4th): H-8, C-A, D-A (3 cards!)
    // Look at S's choice:
    //   - If S plays H-9 -> N's H-10 WINS? Wait N is partner! Make W lead H-10, N play H-2, E play H-3, S (4th hand!) has H-A, H-J, H-9!
    //   - W led H-10, left with H-8, C-A (2 cards)
    //   - N played H-2, left with D-2, C-2 (2 cards)
    //   - E played H-3, left with H-Q, D-A (2 cards) -> wait: if E has H-Q, then H-Q is still unplayed, separating H-A and H-J.
    //   - Instead: W has H-8, C-A (led H-10), E has C-3, D-A (played H-3), N has C-2, D-2 (played H-2), S (4th hand!) has H-A, H-J, H-9!
    //     Remaining hearts in hands: H-A, H-J, H-9 (in S), H-8 (in W). H-Q and H-K were ALREADY played!
    //     On the current trick: W led H-10!
    //     Notice:
    //     - If S plays H-9 -> W's H-10 wins! Then W cashes C-A and E wins D-A -> S gets only 1 trick (or 0)!
    //     - If S plays H-J -> S wins Trick 11 AND still holds H-A (master!) to win Trick 12 -> 2 tricks!
    //     - If S plays H-A -> S wins Trick 11, then leads H-J (beats H-8!) -> 2 tricks!
    //     Now make W hold H-Q (wait no, if W holds H-Q, H-Q separates J and A; give W H-K? No, if S holds H-J and H-9 and C-2 (3 cards: H-J, H-9, C-2) while W holds H-8, C-A (led H-10), E holds C-3, D-A (played H-3), N holds C-2? No duplicate C-2 -> N holds S-A, D-2 (played H-2)!):
    //     Let's trace THAT!
    //     - Current trick (Trick 11, 3 tricks left, completedTricksCount = 10):
    //       W led H-10 (remaining W: H-8, C-A)
    //       N played H-2 (remaining N: S-A, D-2)
    //       E played H-3 (remaining E: C-3, D-A)
    //       S (4th hand, to act!) holds: H-J, H-9, S-2!
    //     Without the fix:
    //       H-10 is NOT in tracker.unplayedBySuit.H (which is [11, 9, 8] — wait: S holds 11, 9 and W holds 8!).
    //       Between H-9 (9) and H-J (11), NO rank in [11, 9, 8] lies strictly between 9 and 11!
    //       So `pruneEquivalentCards([H-9, H-11], unplayed)` collapsed them into `[H-9]` and PRUNED `H-J`!
    //       Now give S a 3rd legal heart? No, even with `[H-A, H-J, H-9]`? Wait: with `[H-J, H-9]` alone, `candidates.length === 1` fell back to heuristic at root, whereas INSIDE `alphaBeta` (depth >= 1) `H-J` was pruned and search returned WRONG score!
    //       AND at root, if S holds `H-A, H-J, H-9` while `H-Q` is STILL IN W (W has `H-Q, C-A`, led `H-10` — wait then `H-J` wins trick 11, then S leads `H-A` to catch `H-Q` -> 2 tricks! Whereas if S plays `H-A` on trick 11, `H-Q` beats `H-J` on trick 12 -> only 1 trick!! And if S plays `H-9`, `H-10` wins trick 11 -> only 1 trick!!):
    //       OH!! THAT POSITION IS PURE GOLD!!
    //       Verify:
    //       - Trick 11 (completedTricksCount = 10, 3 tricks left, NT):
    //         W led H-10 (remaining W: H-Q, C-A)
    //         N played H-2 (remaining N: D-2, C-2)
    //         E played H-3 (remaining E: D-A, C-3)
    //         S (4th hand, to act!) holds: H-A, H-J, H-9!
    //       - Outcomes for S:
    //         - Play H-9: W's H-10 wins Trick 11, W cashes C-A, E wins D-A -> 0/3 (or 1/3 if W leads H-Q) -> max 1/3!
    //         - Play H-A: S wins Trick 11, then S must lead H-J or H-9 into W's H-Q -> W wins H-Q + C-A -> only 1/3!
    //         - Play H-J: S wins Trick 11! Then S cashes H-A (dropping W's H-Q!) -> 2/3!!
    //       - WITHOUT THE FIX: `H-Q` separates `H-A` from `H-J`, while NOTHING in unplayed separates `H-9` from `H-J` -> `pruneEquivalentCards` outputs `[H-9, H-A]`, COMPLETELY PRUNING THE UNIQUE WINNING CARD `H-J`!
    const currentTrick = [
      { seat: 'W' as const, card: { suit: 'H' as const, rank: 10 as const } },
      { seat: 'N' as const, card: { suit: 'H' as const, rank: 2 as const } },
      { seat: 'E' as const, card: { suit: 'H' as const, rank: 3 as const } },
    ];
    const unplayedOrCurrent = new Set([
      'H-10', 'H-2', 'H-3',
      'H-12', 'C-14',
      'D-2', 'C-2',
      'D-14', 'C-3',
      'H-14', 'H-11', 'H-9',
    ]);
    const played: Card[] = [];
    for (const s of ['S', 'H', 'D', 'C'] as const) {
      for (const r of [2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14] as const) {
        if (!unplayedOrCurrent.has(`${s}-${r}`)) played.push({ suit: s, rank: r });
      }
    }
    const fakeTricks = [];
    for (let i = 0; i < 10; i++) {
      fakeTricks.push({
        index: i,
        leader: 'S' as const,
        winner: 'S' as const,
        plays: [
          { seat: 'S' as const, card: played[i * 4]! },
          { seat: 'W' as const, card: played[i * 4 + 1]! },
          { seat: 'N' as const, card: played[i * 4 + 2]! },
          { seat: 'E' as const, card: played[i * 4 + 3]! },
        ],
      });
    }

    const midTrickView = makeView({
      viewerSeat: 'S',
      currentTurn: 'S',
      dummySeat: 'N',
      contract: { level: 3, strain: 'NT', declarer: 'S' },
      yourHand: [{ suit: 'H', rank: 14 }, { suit: 'H', rank: 11 }, { suit: 'H', rank: 9 }],
      dummyHand: [{ suit: 'D', rank: 2 }, { suit: 'C', rank: 2 }],
      legalCards: [{ suit: 'H', rank: 14 }, { suit: 'H', rank: 11 }, { suit: 'H', rank: 9 }],
      cardCounts: { N: 2, E: 2, S: 3, W: 2 },
      completedTricks: fakeTricks,
      completedTricksCount: 10,
      currentTrick,
      seed: 77,
    });

    // ONLY H-J wins 2/3 tricks (H-9 loses to H-10; H-A strands H-J under H-Q)!
    expect(baselineBot.chooseCard(midTrickView)).toEqual({ suit: 'H', rank: 11 });
  });

  it('simulates full 4-bot deals across ALL 10 Handz levels with 0 illegal moves, strict sanitization, and fast execution', () => {
    let totalCompletedDeals = 0;
    let illegalMoves = 0;
    let antiCheatViolations = 0;

    for (const level of HANDZ_LEVELS) {
      for (let d = 0; d < 10; d++) {
        let state = createGame({
          mode: 'bidding',
          level,
          dealNumber: d + 1,
          seed: level * 1000 + d * 17 + 5,
        });

        let auctionSafety = 0;
        while (state.phase === 'bidding' && auctionSafety < 200) {
          const view = sanitizeViewForSeat(state, state.currentTurn);
          if (d === 0 && auctionSafety < 2) {
            SanitizedGameViewSchema.parse(view);
          }
          if (view.allHands !== null || !view.canAct) antiCheatViolations++;

          const bid = baselineBot.chooseBid(view);
          if (!view.legalBids.includes(bid)) illegalMoves++;
          state = applyBid(state, state.currentTurn, bid);
          auctionSafety++;
        }
        expect(auctionSafety).toBeLessThan(200);

        if (state.phase === 'choose_strain') {
          const winnerSeat = state.highestBid!.seat;
          const strainView = sanitizeViewForSeat(state, winnerSeat);
          if (strainView.allHands !== null) antiCheatViolations++;
          const chosenStrain = baselineBot.chooseStrain(strainView);
          state = applyChooseStrain(state, winnerSeat, chosenStrain);
        }

        expect(state.phase).toBe('playing');

        let playsThisHand = 0;
        while (state.phase === 'playing') {
          const controller = controllerOf(state.currentTurn, state.contract);
          const view = sanitizeViewForSeat(state, controller);

          if (view.allHands !== null || !view.canAct) antiCheatViolations++;
          if (level === 1 && !view.factSheets?.E.remainingSuits) {
            antiCheatViolations++;
          }
          if (level === 8 && playsThisHand >= 4) {
            if (
              !view.factSheetsFlipped ||
              view.factSheets?.E.visible ||
              view.factSheets?.E.remainingSuits !== null
            ) {
              antiCheatViolations++;
            }
          }

          const chosenCard = baselineBot.chooseCard(view);
          if (!view.legalCards.some((c) => cardEquals(c, chosenCard))) {
            illegalMoves++;
          }

          if (view.currentTrick.length > 0) {
            const leadSuit: Suit = view.currentTrick[0]!.card.suit;
            const activeHandHasLead = state.hands[state.currentTurn].some(
              (c) => c.suit === leadSuit,
            );
            if (activeHandHasLead && chosenCard.suit !== leadSuit) {
              illegalMoves++;
            }
          }

          state = applyPlayCard(state, controller, chosenCard);
          playsThisHand++;
        }

        expect(playsThisHand).toBe(52);
        expect(state.phase).toBe('scored');
        expect(state.score).not.toBeNull();
        const finalView = sanitizeViewForSeat(state, 'S');
        if (d === 0) SanitizedGameViewSchema.parse(finalView);
        if (finalView.allHands === null) antiCheatViolations++;

        totalCompletedDeals++;
      }
    }

    expect(totalCompletedDeals).toBe(100);
    expect(illegalMoves).toBe(0);
    expect(antiCheatViolations).toBe(0);
  }, 20000);
});
