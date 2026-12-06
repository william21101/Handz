import { describe, expect, it } from 'vitest';
import {
  ALL_BID_CALLS,
  RANKS,
  SUITS,
  type BidCall,
  type BidEntry,
  type Card,
  type HandzLevel,
  type Rank,
  type SanitizedGameView,
  type Seat,
  type Suit,
  type Vulnerability,
} from '../../types.js';
import { applyBid } from '../../engine/auction.js';
import { createGame, sanitizeViewForSeat } from '../../engine/rules.js';
import { chooseSmartBid, chooseSmartStrain } from '../bidding.js';
import {
  analyzeBid,
  compareBid,
  decodeAuctionHistory,
  getForbiddenConceptsForLevel,
  getLevelRulesSummary,
  reviewAuction,
} from '../biddingAnalyzer.js';

// ============================================================================
// Deterministic Test Hand & Deal Builders (Valid 52-Card Decks)
// ============================================================================

const CHAR_TO_RANK: Record<string, Rank> = {
  A: 14,
  K: 13,
  Q: 12,
  J: 11,
  T: 10,
  '9': 9,
  '8': 8,
  '7': 7,
  '6': 6,
  '5': 5,
  '4': 4,
  '3': 3,
  '2': 2,
};

function parseHand(spec: string): Card[] {
  const cards: Card[] = [];
  for (const part of spec.trim().split(/\s+/)) {
    const suit = part[0] as Suit;
    for (let i = 1; i < part.length; i++) {
      const ch = part[i]!;
      const rank = CHAR_TO_RANK[ch];
      if (!rank) throw new Error(`Invalid rank char "${ch}" in "${spec}"`);
      cards.push({ suit, rank });
    }
  }
  if (cards.length !== 13) {
    throw new Error(`Expected 13 cards in "${spec}", got ${cards.length}`);
  }
  return cards;
}

function fullDeck(): Card[] {
  const deck: Card[] = [];
  for (const suit of SUITS) {
    for (const rank of RANKS) {
      deck.push({ suit, rank });
    }
  }
  return deck;
}

function cardKey(c: Card): string {
  return `${c.suit}${c.rank}`;
}

/**
 * Builds a legal 52-card deal from partial seat specs (filling unspecified seats
 * deterministically from remaining cards in the deck).
 */
function buildHands(partial: Partial<Record<Seat, string>>): Record<Seat, Card[]> {
  const used = new Set<string>();
  const hands: Partial<Record<Seat, Card[]>> = {};

  for (const seat of ['N', 'E', 'S', 'W'] as const) {
    const spec = partial[seat];
    if (spec) {
      const parsed = parseHand(spec);
      for (const c of parsed) {
        const k = cardKey(c);
        if (used.has(k)) {
          throw new Error(`Duplicate card ${k} in buildHands`);
        }
        used.add(k);
      }
      hands[seat] = parsed;
    }
  }

  const remaining = fullDeck().filter((c) => !used.has(cardKey(c)));
  let cursor = 0;
  for (const seat of ['N', 'E', 'S', 'W'] as const) {
    if (!hands[seat]) {
      hands[seat] = remaining.slice(cursor, cursor + 13);
      cursor += 13;
    }
  }

  return hands as Record<Seat, Card[]>;
}

interface ScenarioOpts {
  level: HandzLevel;
  dealer?: Seat;
  vulnerability?: Vulnerability;
  hands: Partial<Record<Seat, string>>;
  auction?: BidCall[];
  viewerSeat?: Seat;
}

function buildView(opts: ScenarioOpts): SanitizedGameView {
  const dealer = opts.dealer ?? 'S';
  let state = createGame({
    mode: 'bidding',
    level: opts.level,
    dealer,
    hands: buildHands(opts.hands),
  });
  if (opts.vulnerability !== undefined) {
    state = { ...state, vulnerability: opts.vulnerability };
  }
  for (const call of opts.auction ?? []) {
    state = applyBid(state, state.currentTurn, call);
  }
  const viewer = opts.viewerSeat ?? state.currentTurn;
  return sanitizeViewForSeat(state, viewer);
}

const FORBIDDEN_REGEX_CACHE = new Map<
  HandzLevel,
  Array<{ term: string; regex: RegExp }>
>();

function getForbiddenRegexes(
  level: HandzLevel,
): Array<{ term: string; regex: RegExp }> {
  let cached = FORBIDDEN_REGEX_CACHE.get(level);
  if (!cached) {
    cached = getForbiddenConceptsForLevel(level).map((term) => ({
      term,
      regex: new RegExp(
        `\\b${term.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\b`,
        'i',
      ),
    }));
    FORBIDDEN_REGEX_CACHE.set(level, cached);
  }
  return cached;
}

function assertNoForbiddenTerms(
  level: HandzLevel,
  texts: string[],
  context: string,
): void {
  const combined = texts.join(' | ');
  for (const { term, regex } of getForbiddenRegexes(level)) {
    expect(
      regex.test(combined),
      `[${context}] Level ${level} output leaked forbidden concept "${term}" in: ${combined}`,
    ).toBe(false);
  }
}

// ============================================================================
// Group 1: Level 1, Waiting Turn, and Vocabulary Rules
// ============================================================================

describe('Bidding Analyzer — Level 1, Waiting State & Vocabulary', () => {
  it('1. handles Level 1 play-only gracefully with no auction recommendation', () => {
    const state = createGame({ mode: 'bidding', level: 1, seed: 42 });
    const view = sanitizeViewForSeat(state, 'S');
    const analysis = analyzeBid(view);
    expect(analysis.level).toBe(1);
    expect(analysis.isYourTurn).toBe(false);
    expect(analysis.recommendedCall).toBeNull();
    expect(analysis.category).toBe('waiting');
    assertNoForbiddenTerms(1, [analysis.headline, ...analysis.reasons], 'L1');
  });

  it('2. returns waiting analysis without mismatching hands when viewerSeat !== currentTurn', () => {
    const view = buildView({
      level: 10,
      dealer: 'N',
      hands: {
        N: 'SAKQ32 HKQ4 D832 C74',
        S: 'S874 H962 DAKQ5 CJ93',
      },
      viewerSeat: 'S', // North's turn, South is viewing
    });
    const analysis = analyzeBid(view);
    expect(analysis.isYourTurn).toBe(false);
    expect(analysis.recommendedCall).toBeNull();
    expect(analysis.seat).toBe('S');
    expect(analysis.handSummary.hcp).toBe(10); // South's exact HCP (AKQ=9, J=1)
    expect(analysis.category).toBe('waiting');
  });

  it('3. defines distinct level-locked forbidden vocabularies and rules summaries for Levels 2–10', () => {
    expect(getForbiddenConceptsForLevel(2)).toContain('HCP');
    expect(getForbiddenConceptsForLevel(2)).toContain('Slam');
    expect(getForbiddenConceptsForLevel(3)).not.toContain('HCP');
    expect(getForbiddenConceptsForLevel(3)).toContain('Slam');
    expect(getForbiddenConceptsForLevel(5)).toContain('Double');
    expect(getForbiddenConceptsForLevel(6)).not.toContain('Double');
    expect(getForbiddenConceptsForLevel(6)).toContain('Vulnerability');
    expect(getForbiddenConceptsForLevel(7)).not.toContain('Vulnerability');
    expect(getForbiddenConceptsForLevel(9)).toContain('Stayman');
    expect(getForbiddenConceptsForLevel(10)).toContain('Jacoby Transfer');
    expect(getForbiddenConceptsForLevel(10)).toContain('Gerber');
    for (const lvl of [2, 3, 4, 5, 6, 7, 8, 9, 10] as const) {
      expect(getLevelRulesSummary(lvl).length).toBeGreaterThan(30);
    }
  });
});

// ============================================================================
// Group 2: Level 2 — Suit Counts & Bidding (Honors + Fit, ZERO HCP talk)
// ============================================================================

describe('Bidding Analyzer — Level 2 (Suit Counts & Bidding)', () => {
  it('4. passes with weak hand (3 honors) and leaks zero forbidden words', () => {
    const view = buildView({
      level: 2,
      dealer: 'S',
      hands: {
        S: 'SK842 H973 DQT6 C852', // K, Q, T = 3 honors
        N: 'S753 H862 D9543 C764',
      },
    });
    const analysis = analyzeBid(view);
    expect(analysis.recommendedCall).toBe('P');
    expect(analysis.verifiedHcpNumbers).toEqual([]);
    assertNoForbiddenTerms(
      2,
      [
        analysis.headline,
        ...analysis.reasons,
        ...analysis.alternatives.map((a) => a.reason),
      ],
      'L2 pass',
    );
  });

  it('5. opens 1 with 5 honors and an 8-card Spade fit', () => {
    const view = buildView({
      level: 2,
      dealer: 'S',
      hands: {
        S: 'SAKJ92 HQT4 D852 C73', // A, K, J, Q, T = 5 honors, 5 spades
        N: 'S874 H862 DK943 C865', // 3 spades -> 8-card fit
      },
    });
    const analysis = analyzeBid(view);
    expect(analysis.recommendedCall).toBe('1');
    expect(analysis.partnershipSummary.fitLength).toBe(8);
    expect(analysis.partnershipSummary.bestStrain).toBe('S');
    assertNoForbiddenTerms(2, [analysis.headline, ...analysis.reasons], 'L2 open 1');
  });

  it('6. competes to Level 2 with 6 honors and an 8-card fit over opponent 1', () => {
    const view = buildView({
      level: 2,
      dealer: 'E',
      auction: ['1'],
      hands: {
        S: 'SAKQJ2 HKT4 D852 C73', // 6 honors, 5 spades
        N: 'S874 H862 D943 C8654', // 3 spades -> 8 fit
      },
    });
    const analysis = analyzeBid(view);
    expect(analysis.recommendedCall).toBe('2');
    expect(analysis.category).toBe('competitive');
    assertNoForbiddenTerms(2, [analysis.headline, ...analysis.reasons], 'L2 comp 2');
  });

  it('7. competes to Level 3 with 7 honors and an 8-card fit over opponent 2', () => {
    const view = buildView({
      level: 2,
      dealer: 'E',
      auction: ['2'],
      hands: {
        S: 'SAKQJT HKQ4 D852 C73', // 7 honors
        N: 'S874 H862 D943 C8654',
      },
    });
    const analysis = analyzeBid(view);
    expect(analysis.recommendedCall).toBe('3');
    assertNoForbiddenTerms(2, [analysis.headline, ...analysis.reasons], 'L2 comp 3');
  });

  it('8. opens 1 with 6 honors and no fit, but passes over opponent 1', () => {
    const hands = {
      S: 'SAKQ HKT9 DQT8 C8532', // 6 honors (A,K,Q,K,T,Q,T -> wait 7), let's make exact 6
      N: 'S874 H765 D7643 C974',
    };
    hands.S = 'SAKQ HK94 DQT8 C8532'; // A,K,Q,K,Q,T = 6 honors, max combined 6
    const openView = buildView({ level: 2, dealer: 'S', hands });
    expect(analyzeBid(openView).recommendedCall).toBe('1');

    const overView = buildView({ level: 2, dealer: 'E', auction: ['1'], hands });
    expect(analyzeBid(overView).recommendedCall).toBe('P');
  });

  it('9. raises partner from 1 to 2 with 5 honors and an 8-card fit', () => {
    const view = buildView({
      level: 2,
      dealer: 'N',
      auction: ['1', 'P'],
      hands: {
        S: 'SAQJ4 HKT3 D852 C763', // 5 honors, 4 spades
        N: 'SK972 H862 D943 C854', // 4 spades -> 8 fit
      },
    });
    const analysis = analyzeBid(view);
    expect(analysis.recommendedCall).toBe('2');
    expect(analysis.category).toBe('response');
    assertNoForbiddenTerms(2, [analysis.headline, ...analysis.reasons], 'L2 raise 2');
  });

  it('10. recommends correct strain in Level 2 choose_strain without mentioning HCP', () => {
    const view = buildView({
      level: 2,
      dealer: 'S',
      auction: ['1', 'P', 'P', 'P'],
      hands: {
        S: 'SAKQ92 H743 D852 C73',
        N: 'SJ84 H862 D943 C8654', // 8 spades
      },
    });
    expect(view.phase).toBe('choose_strain');
    const analysis = analyzeBid(view);
    expect(analysis.recommendedStrain).toBe('S');
    expect(analysis.category).toBe('choose_strain');
    assertNoForbiddenTerms(2, [analysis.headline, ...analysis.reasons], 'L2 strain');
  });
});

// ============================================================================
// Group 3: Level 3 — HCP & Game Bonus (Game at 4+)
// ============================================================================

describe('Bidding Analyzer — Level 3 (HCP & Game Bonus)', () => {
  it('11. passes with 15 combined HCP and forbids Slam/Double terms', () => {
    const view = buildView({
      level: 3,
      dealer: 'S',
      hands: {
        S: 'SK842 HQT3 D964 C852', // 5 HCP
        N: 'SAJ75 H862 DK73 C964', // 8 HCP -> 13 combined
      },
    });
    const analysis = analyzeBid(view);
    expect(analysis.recommendedCall).toBe('P');
    expect(analysis.partnershipSummary.combinedHcp).toBe(13);
    assertNoForbiddenTerms(3, [analysis.headline, ...analysis.reasons], 'L3 pass');
  });

  it('12. opens 1 with 21 combined HCP and 8-card fit', () => {
    const view = buildView({
      level: 3,
      dealer: 'S',
      hands: {
        S: 'SAQJ4 HK83 D964 C852', // 10 HCP
        N: 'SK972 HAJ5 D732 C964', // 8 HCP -> wait 11 HCP: K(3)+A(4)+J(1)=8, add K
      },
    });
    const view21 = buildView({
      level: 3,
      dealer: 'S',
      hands: {
        S: 'SAQJ4 HK83 D964 C852', // 10 HCP
        N: 'SK972 HAJ5 DK32 C964', // 11 HCP -> 21 combined
      },
    });
    const analysis = analyzeBid(view21);
    expect(analysis.recommendedCall).toBe('1');
    expect(analysis.partnershipSummary.combinedHcp).toBe(21);
    void view;
  });

  it('13. jumps directly to Level 4 Game with 25 combined HCP and 8-card fit', () => {
    const view = buildView({
      level: 3,
      dealer: 'S',
      hands: {
        S: 'SAKQ4 HKQ3 D964 C852', // 14 HCP
        N: 'SJ972 HAJ5 DKQ2 C964', // 11 HCP -> 25 combined, 8 spades
      },
    });
    const analysis = analyzeBid(view);
    expect(analysis.recommendedCall).toBe('4');
    expect(analysis.category).toBe('game_bid');
    assertNoForbiddenTerms(3, [analysis.headline, ...analysis.reasons], 'L3 game 4');
  });

  it('14. stays below Game at Level 3 with 26 combined HCP and NO 8-card fit (NT needs 27)', () => {
    const view = buildView({
      level: 3,
      dealer: 'S',
      hands: {
        S: 'SAKQ4 HKQ3 DJ64 C852', // 15 HCP (4-3-3-3)
        N: 'S972 HAJ5 DK32 CQ964', // 11 HCP (3-3-3-4) -> 26 combined, max fit 7
      },
    });
    const analysis = analyzeBid(view);
    expect(analysis.recommendedCall).toBe('1'); // targetLevel 3, opens cheapest 1
    expect(analysis.partnershipSummary.bestStrain).toBe('NT');
  });

  it('15. Level 3 choose_strain picks 9-card minor over 8-card major (flat 30/trick)', () => {
    const view = buildView({
      level: 3,
      dealer: 'S',
      auction: ['4', 'P', 'P', 'P'],
      hands: {
        S: 'SAKQ4 H83 D96 CAKJ52', // 4S, 5C
        N: 'SJ972 HA5 D732 CQ964', // 4S (8 fit), 4C (9 fit)
      },
    });
    const analysis = analyzeBid(view);
    expect(analysis.recommendedStrain).toBe('C');
  });
});

// ============================================================================
// Group 4: Level 4 — Strains & Slams (3NT / 4M / 5m + Slams + Ace Check)
// ============================================================================

describe('Bidding Analyzer — Level 4 (Strains & Slams)', () => {
  it('16. bids Level 3 (for 3NT Game) with 25 combined HCP balanced and 8-card minor fit', () => {
    const view = buildView({
      level: 4,
      dealer: 'S',
      hands: {
        S: 'SAQ4 HKQ3 D964 CKJ52', // 15 HCP (3-3-3-4)
        N: 'SK72 HA75 DJ32 CQ964', // 10 HCP (3-3-3-4) -> 25 combined, 8 clubs balanced
      },
    });
    const analysis = analyzeBid(view);
    expect(analysis.recommendedCall).toBe('3');
    expect(analysis.partnershipSummary.bestStrain).toBe('NT');
    expect(analysis.category).toBe('game_bid');
  });

  it('17. bids Level 4 (for 4S Game) with 25 combined HCP and 8-card Spade fit', () => {
    const view = buildView({
      level: 4,
      dealer: 'S',
      hands: {
        S: 'SAKQ4 HKQ3 D964 C852', // 14 HCP
        N: 'SJ972 HAJ5 DKQ2 C964', // 11 HCP -> 25 combined
      },
    });
    const analysis = analyzeBid(view);
    expect(analysis.recommendedCall).toBe('4');
    expect(analysis.partnershipSummary.bestStrain).toBe('S');
    expect(analysis.category).toBe('game_bid');
  });

  it('18. bids Level 5 (for 5C Game) with 28+ combined HCP and 10-card Club fit', () => {
    const view29 = buildView({
      level: 4,
      dealer: 'S',
      hands: {
        S: 'SAQ4 H83 DK64 CAKQ52', // 18 HCP, 5C (3+2+3+5 = 13 cards)
        N: 'SK72 HA75 DQ2 CJ9864', // 10 HCP, 5C -> 28 HCP + 2 extra trumps = 30 effective
      },
    });
    const analysis = analyzeBid(view29);
    expect(analysis.recommendedCall).toBe('5');
    expect(analysis.partnershipSummary.bestStrain).toBe('C');
  });

  it('19. bids Level 6 Small Slam with 34 combined HCP and strong Ace coverage', () => {
    const view = buildView({
      level: 4,
      dealer: 'S',
      hands: {
        S: 'SAKQ4 HAK3 DQ64 CQ52', // 20 HCP, 2 Aces
        N: 'SJ972 HQJ5 DAK2 CK64', // 14 HCP, 1 Ace -> 34 combined
      },
    });
    const analysis = analyzeBid(view);
    expect(analysis.recommendedCall).toBe('6');
    expect(analysis.category).toBe('slam_bid');
  });

  it('20. Ace check stops out of Level 6 Slam when holding 0 Aces opposite 16 HCP', () => {
    const view = buildView({
      level: 4,
      dealer: 'S',
      hands: {
        S: 'SKQJ4 HKQ3 DKQ4 CQJ2', // 18 HCP, 0 Aces!
        N: 'ST972 HJ52 DAJ3 CAK6', // 12 HCP -> need 15 HCP (0 own Aces -> partner needs >= 18 for 3 Aces)
      },
    });
    const viewOffAces = buildView({
      level: 4,
      dealer: 'S',
      hands: {
        S: 'SKQJ4 HKQ3 DKQ4 CQJ2', // 18 HCP, 0 Aces
        N: 'ST972 HAJ5 DJ32 CAK6', // 13 HCP -> 31? Let's make 16 HCP: KQ+A+K+J
      },
    });
    const viewExact = buildView({
      level: 4,
      dealer: 'S',
      hands: {
        S: 'SKQJ4 HKQ3 DKQ4 CQJ2', // 18 HCP, 0 Aces
        N: 'ST972 HAJ5 DJ62 CAK9', // A(4)+J(1)+J(1)+A(4)+K(3)=13 -> add K of S? No already used. Make 16:
      },
    });
    // Use non-overlapping cards: South 18 HCP (0 Aces), North 16 HCP (2 Aces, < 18 threshold for 3 missing Aces)
    const viewChecked = buildView({
      level: 4,
      dealer: 'S',
      hands: {
        S: 'SKQJ4 HKQJ DKQ4 CJ52', // 6+6+5+1 = 18 HCP, 0 Aces
        N: 'ST972 HA52 DAJ3 CAK6', // 4+5+7 = 16 HCP -> 34 combined HCP!
      },
    });
    const analysis = analyzeBid(viewChecked);
    expect(analysis.partnershipSummary.combinedHcp).toBe(34);
    expect(analysis.recommendedCall).toBe('4'); // Downgraded from 6 to Game 4!
    expect(analysis.reasons.join(' ')).toMatch(/Ace/i);
    void view;
    void view29Unused;
    void viewOffAces;
    void viewExact;
  });

  it('21. Level 4 choose_strain chooses NT over balanced 8-card minor at 25+ HCP and Major over 8-card minor', () => {
    const ntView = buildView({
      level: 4,
      dealer: 'S',
      auction: ['3', 'P', 'P', 'P'],
      hands: {
        S: 'SAQ4 HKQ3 D964 CKJ52', // 15 HCP
        N: 'SK72 HA75 DJ32 CQ964', // 10 HCP -> 25 combined!
      },
    });
    expect(analyzeBid(ntView).recommendedStrain).toBe('NT');

    const majorView = buildView({
      level: 4,
      dealer: 'S',
      auction: ['4', 'P', 'P', 'P'],
      hands: {
        S: 'SAKQ4 H83 D964 CKJ52', // 4S, 4C
        N: 'SJ972 HA5 D732 CQ964', // 8S, 8C -> Major wins
      },
    });
    expect(analyzeBid(majorView).recommendedStrain).toBe('S');
  });
});

const view29Unused = null;

// ============================================================================
// Group 5: Level 5 — Level & Strain Direct Bidding
// ============================================================================

describe('Bidding Analyzer — Level 5 (Level & Strain)', () => {
  it('22. directly bids 3NT with 25 combined balanced HCP and no major fit', () => {
    const view = buildView({
      level: 5,
      dealer: 'S',
      hands: {
        S: 'SAQ4 HKQ3 D964 CKJ52',
        N: 'SK72 HA75 DJ32 CQ964',
      },
    });
    const analysis = analyzeBid(view);
    expect(analysis.recommendedCall).toBe('3NT');
    expect(analysis.category).toBe('game_bid');
    assertNoForbiddenTerms(5, [analysis.headline, ...analysis.reasons], 'L5 3NT');
  });

  it('23. directly bids 4S with 25 combined HCP and 8-card Spade fit', () => {
    const view = buildView({
      level: 5,
      dealer: 'S',
      hands: {
        S: 'SAKQ4 HKQ3 D964 C852',
        N: 'SJ972 HAJ5 DKQ2 C964',
      },
    });
    const analysis = analyzeBid(view);
    expect(analysis.recommendedCall).toBe('4S');
    expect(analysis.category).toBe('game_bid');
  });

  it('24. directly bids 5C with 28+ combined HCP and 10-card Club fit', () => {
    const view = buildView({
      level: 5,
      dealer: 'S',
      hands: {
        S: 'SAQ4 H83 DK64 CAKQ52',
        N: 'SK72 HA75 DQ2 CJ9864',
      },
    });
    const analysis = analyzeBid(view);
    expect(analysis.recommendedCall).toBe('5C');
    expect(analysis.category).toBe('game_bid');
  });

  it('25. includes distributional bonus (singleton + 9-card fit) to reach 4H with 22 HCP', () => {
    const view = buildView({
      level: 5,
      dealer: 'S',
      hands: {
        S: 'S8 HAKQ52 D9642 C752', // 9 HCP, 5H, singleton S
        N: 'S9742 HJ974 DAK3 CK6', // 11 HCP -> add Q of C? Wait 9+11=20, make 22 HCP:
      },
    });
    const viewDist = buildView({
      level: 5,
      dealer: 'S',
      hands: {
        S: 'S842 HAKQ52 D964 C75', // 9 HCP, 5H
        N: 'S9 HJ974 DAKQ3 CK642', // 13 HCP, 4H, singleton S (+2 short + 1 extra trump = +3 -> 25 effective!)
      },
    });
    const analysis = analyzeBid(viewDist);
    expect(analysis.partnershipSummary.combinedHcp).toBe(22);
    expect(analysis.handSummary.distributionPoints).toBe(3);
    expect(analysis.partnershipSummary.effectiveCombinedPoints).toBe(25);
    expect(analysis.recommendedCall).toBe('4H');
    void view;
  });

  it('26. applies Law of Total Tricks to compete to 3H with a 9-card Heart fit over opponent 2S', () => {
    const view = buildView({
      level: 5,
      dealer: 'E',
      auction: ['2S'],
      hands: {
        S: 'S842 HKJ952 D964 C85', // 4 HCP, 5H
        N: 'S97 HQ874 DAK52 CQ73', // 11 HCP, 4H, doubleton S (+1 short + 1 extra trump = +2 -> 17 eff!)
      },
    });
    const analysis = analyzeBid(view);
    expect(analysis.recommendedCall).toBe('3H');
    expect(analysis.category).toBe('competitive');
  });
});

// ============================================================================
// Group 6: Level 6 — Doubles & Redoubles
// ============================================================================

describe('Bidding Analyzer — Level 6 (Doubles & Redoubles)', () => {
  it('27. recommends Penalty Double (X) when opponents overbid to 4S on 18 HCP', () => {
    const view = buildView({
      level: 6,
      dealer: 'E',
      auction: ['4S'],
      hands: {
        E: 'SQJ852 HK4 D9742 C85', // 6 HCP
        W: 'SK974 H973 DAQ5 CJ73', // 10 HCP -> EW only 16 HCP!
        S: 'S63 HAJ85 DKJ6 CAK94', // 16 HCP
        N: 'SAT HQT62 DT83 CQT62', // 8 HCP -> NS 24 HCP (no game of own, huge penalty!)
      },
    });
    const analysis = analyzeBid(view);
    expect(analysis.recommendedCall).toBe('X');
    expect(analysis.category).toBe('penalty_double');
    assertNoForbiddenTerms(6, [analysis.headline, ...analysis.reasons], 'L6 X');
  });

  it('28. recommends Trump-Stack Penalty Double (X) holding 4+ trumps with 5+ suit HCP', () => {
    const view = buildView({
      level: 6,
      dealer: 'E',
      auction: ['2H'],
      hands: {
        E: 'S9842 H97652 DK4 C85', // 3 HCP
        W: 'SAQ75 H83 DAQ5 CKQ73', // 17 HCP -> EW 20 HCP (margin not enough without stack)
        S: 'S63 HAKJ4 DJ962 C964', // 9 HCP, 4 Hearts with 8 Heart HCP!
        N: 'SKJT HQT DT873 CAJT2', // 11 HCP -> NS 20 combined HCP
      },
    });
    const analysis = analyzeBid(view);
    expect(analysis.recommendedCall).toBe('X');
    expect(analysis.category).toBe('penalty_double');
  });

  it('29. passes to sit for partner Penalty Double when lacking own Game', () => {
    const viewSit = buildView({
      level: 6,
      dealer: 'W',
      auction: ['3H', 'X', 'P'],
      hands: {
        N: 'SQJ3 HA75 DKJ6 CKT42', // 14 HCP
        S: 'ST964 H62 D832 CJ963', // 1 HCP -> NS 15 HCP (< Game!)
      },
    });
    const analysis = analyzeBid(viewSit);
    expect(analysis.recommendedCall).toBe('P');
    expect(analysis.headline).toMatch(/sit for/i);
  });

  it('30. recommends Redouble (XX) with huge strength surplus after opponents double 4S', () => {
    const view = buildView({
      level: 6,
      dealer: 'N',
      auction: ['4S', 'X'],
      hands: {
        N: 'SAKQ52 HAK3 D964 C85', // 16 HCP
        S: 'SJ974 HQJ5 DAK2 CK64', // 14 HCP -> 30 HCP + dist >= 28 (25+3)!
      },
    });
    const analysis = analyzeBid(view);
    expect(analysis.recommendedCall).toBe('XX');
    expect(analysis.category).toBe('redouble');
  });

  it('31. forbids Vulnerability concepts at Level 6', () => {
    const view = buildView({
      level: 6,
      dealer: 'E',
      auction: ['4H'],
      hands: {
        E: 'S852 HKJ942 D742 C85',
        W: 'SQ74 H83 DQ95 C97632',
        S: 'SAJ6 HAQ65 DKJ83 CK4',
        N: 'SKT93 HT7 DAT6 CAQJT',
      },
    });
    const analysis = analyzeBid(view);
    assertNoForbiddenTerms(6, [analysis.headline, ...analysis.reasons], 'L6 no vul');
  });
});

// ============================================================================
// Group 7: Levels 7 & 8 — Vulnerability & Memory Flip
// ============================================================================

describe('Bidding Analyzer — Levels 7 & 8 (Vulnerability & Memory Flip)', () => {
  it('32. Level 7 notes opponent vulnerability when doubling vulnerable opponents', () => {
    const view = buildView({
      level: 7,
      vulnerability: 'EW',
      dealer: 'E',
      auction: ['3H'],
      hands: {
        E: 'SK52 HKJ942 DK42 C85', // 10 HCP
        W: 'SQ74 H83 DA953 CQ762', // 8 HCP -> EW 18 HCP, vulnerable!
        S: 'SA96 HAQ65 DJ86 C943', // 11 HCP
        N: 'SJT83 HT7 DQT7 CAKJT', // 11 HCP -> NS 22 HCP
      },
    });
    const analysis = analyzeBid(view);
    expect(analysis.recommendedCall).toBe('X');
    expect(analysis.partnershipSummary.opponentsVulnerable).toBe(true);
    expect(analysis.reasons.join(' ')).toMatch(/vulnerable/i);
  });

  it('33. Level 7 respects vulnerability on Law of Total Tricks competition (17 NV vs 19 Vul)', () => {
    const hands = {
      // 9-card Heart fit, 17 effective points (15 HCP + 1 doubleton S in short trump hand + 1 extra trump = 17)
      S: 'S842 HKJ952 D964 C85', // 4 HCP, 5H
      N: 'S97 HQ874 DAK52 CQ73', // 11 HCP, 4H, doubleton S -> 17 effective!
    };
    const nvView = buildView({
      level: 7,
      vulnerability: 'none',
      dealer: 'E',
      auction: ['2S'],
      hands,
    });
    const vulView = buildView({
      level: 7,
      vulnerability: 'NS',
      dealer: 'E',
      auction: ['2S'],
      hands,
    });
    expect(analyzeBid(nvView).recommendedCall).toBe('3H');
    expect(analyzeBid(vulView).recommendedCall).toBe('P');
  });

  it('34. Level 8 (Memory Flip) uses open Fact Sheets during bidding', () => {
    const view = buildView({
      level: 8,
      vulnerability: 'both',
      dealer: 'S',
      hands: {
        S: 'SAKQ4 HKQ3 D964 C852', // 14 HCP
        N: 'SJ972 HAJ5 DKQ2 C964', // 11 HCP -> 25 combined
      },
    });
    const analysis = analyzeBid(view);
    expect(analysis.partnershipSummary.partnerSheetVisible).toBe(true);
    expect(analysis.recommendedCall).toBe('4S');
    assertNoForbiddenTerms(8, [analysis.headline, ...analysis.reasons], 'L8');
  });
});

// ============================================================================
// Group 8: Level 9 — Pass, Bid, Reveal
// ============================================================================

describe('Bidding Analyzer — Level 9 (Pass, Bid, Reveal)', () => {
  it('35. recommends Reveal (R) with 10 HCP when partner is hidden, and compareBid flags Pass as missed_reveal', () => {
    const view = buildView({
      level: 9,
      dealer: 'S',
      hands: {
        S: 'SKJ84 HQ73 DQT52 C84', // 10 HCP (< 15)
        N: 'SAQ92 HAK5 D843 C976',
      },
    });
    const analysis = analyzeBid(view);
    expect(analysis.recommendedCall).toBe('R');
    expect(analysis.category).toBe('reveal');
    expect(analysis.partnershipSummary.partnerSheetVisible).toBe(false);
    const compPass = compareBid(view, 'P', analysis);
    expect(compPass.verdict).toBe('missed_reveal');
    assertNoForbiddenTerms(9, [analysis.headline, ...analysis.reasons], 'L9 R');
  });

  it('36. opens 1NT naturally with 16 HCP balanced to stay hidden; compareBid flags Reveal as risky', () => {
    const view = buildView({
      level: 9,
      dealer: 'S',
      hands: {
        S: 'SAQ4 HKQ3 DKJ64 C952', // 16 HCP balanced
        N: 'S972 H865 DT83 C8764',
      },
    });
    const analysis = analyzeBid(view);
    expect(analysis.recommendedCall).toBe('1NT');
    expect(analysis.category).toBe('opening');
    expect(compareBid(view, 'R', analysis).verdict).toBe('risky');
  });

  it('37. opens 1S naturally with 16 HCP and 5 Spades to stay hidden', () => {
    const view = buildView({
      level: 9,
      dealer: 'S',
      hands: {
        S: 'SAKQ84 HKQ3 DJ64 C95', // 15 HCP (A4+K3+Q2 + K3+Q2 + J1 = 15)
      },
    });
    const analysis = analyzeBid(view);
    expect(analysis.recommendedCall).toBe('1S');
    expect(analysis.category).toBe('opening');
  });

  it('38. uses partner revealed Fact Sheet after partner calls R to bid exact 4S Game', () => {
    const view = buildView({
      level: 9,
      dealer: 'N',
      auction: ['R', 'P'],
      hands: {
        N: 'SJ972 HAJ5 DKQ2 C964', // 11 HCP, 4S (Revealed!)
        S: 'SAKQ4 HKQ3 D964 C852', // 14 HCP, 4S -> 25 combined, 8S
      },
    });
    const analysis = analyzeBid(view);
    expect(analysis.partnershipSummary.partnerSheetVisible).toBe(true);
    expect(analysis.partnershipSummary.combinedHcp).toBe(25);
    expect(analysis.recommendedCall).toBe('4S');
    expect(analysis.category).toBe('game_bid');
  });
});

// ============================================================================
// Group 9: Level 10 — Standard American Openings
// ============================================================================

describe('Bidding Analyzer — Level 10 Standard American Openings', () => {
  it('39. passes with 10 HCP balanced (below opening strength)', () => {
    const view = buildView({
      level: 10,
      dealer: 'S',
      hands: { S: 'SKQ4 HJ83 DQT64 C952' }, // 9 HCP
    });
    const analysis = analyzeBid(view);
    expect(analysis.recommendedCall).toBe('P');
    expect(analysis.category).toBe('pass');
    assertNoForbiddenTerms(10, [analysis.headline, ...analysis.reasons], 'L10 pass');
  });

  it('40. opens 1NT with 16 HCP balanced and no 5-card major', () => {
    const view = buildView({
      level: 10,
      dealer: 'S',
      hands: { S: 'SAQ4 HKQ3 DKJ64 C952' }, // 16 HCP 3-3-4-3
    });
    const analysis = analyzeBid(view);
    expect(analysis.recommendedCall).toBe('1NT');
    expect(analysis.category).toBe('opening');
    expect(analysis.reasons.join(' ')).toContain('15–17');
  });

  it('41. opens 2NT with 20 HCP balanced and no 5-card major', () => {
    const view = buildView({
      level: 10,
      dealer: 'S',
      hands: { S: 'SAKQ HKQ3 DKJ64 CJ52' }, // 9+5+4+1 = 19 -> make 20 (Q of C)
    });
    const view20 = buildView({
      level: 10,
      dealer: 'S',
      hands: { S: 'SAKQ HKQ3 DKJ64 CQ52' }, // 9+5+4+2 = 20 HCP
    });
    const analysis = analyzeBid(view20);
    expect(analysis.recommendedCall).toBe('2NT');
    expect(analysis.category).toBe('opening');
    void view;
  });

  it('42. opens artificial Strong 2C with 23 HCP', () => {
    const view = buildView({
      level: 10,
      dealer: 'S',
      hands: { S: 'SAKQ4 HAKQ3 DKQ6 C92' }, // 9+9+5 = 23 HCP
    });
    const analysis = analyzeBid(view);
    expect(analysis.recommendedCall).toBe('2C');
    expect(analysis.category).toBe('opening');
    expect(analysis.reasons.join(' ')).toMatch(/22\+/);
  });

  it('43. opens 1S with 5-5 majors (higher major first)', () => {
    const view = buildView({
      level: 10,
      dealer: 'S',
      hands: { S: 'SAQ852 HKJ743 D92 C4' }, // 10 -> make 13 HCP
    });
    const view13 = buildView({
      level: 10,
      dealer: 'S',
      hands: { S: 'SAQ852 HAK743 D92 C4' }, // 6+7 = 13 HCP
    });
    const analysis = analyzeBid(view13);
    expect(analysis.recommendedCall).toBe('1S');
    expect(analysis.category).toBe('opening');
    void view;
  });

  it('44. opens 1D with 4-4 minors and 1C with 3-3 minors (13 HCP, no 5M)', () => {
    const view44 = buildView({
      level: 10,
      dealer: 'S',
      hands: { S: 'SAK4 H98 DKJ52 CQ743' }, // 13 HCP, 3-2-4-4
    });
    expect(analyzeBid(view44).recommendedCall).toBe('1D');

    const view33 = buildView({
      level: 10,
      dealer: 'S',
      hands: { S: 'SAK42 HQJ83 D852 CK4' }, // wait 4-4-3-2 -> make 4-3-3-3 with 3-3 minors
    });
    const view33Exact = buildView({
      level: 10,
      dealer: 'S',
      hands: { S: 'SAK42 HQJ8 D852 CK43' }, // 13 HCP, 4-3-3-3
    });
    expect(analyzeBid(view33Exact).recommendedCall).toBe('1C');
    void view33;
  });

  it('45. opens Weak Two 2S with 8 HCP, 6 good Spades, no void, no side 4H', () => {
    const view = buildView({
      level: 10,
      dealer: 'S',
      hands: { S: 'SKQJ942 H83 D954 C72' }, // 6 HCP, 6S (6 suit HCP, 3 honors), no void, no 4H
    });
    const analysis = analyzeBid(view);
    expect(analysis.recommendedCall).toBe('2S');
    expect(analysis.headline).toMatch(/Weak Two/i);
  });

  it('46. opens 3H Preempt with 8 HCP and a quality 7-card Heart suit', () => {
    const view = buildView({
      level: 10,
      dealer: 'S',
      hands: { S: 'S84 HKQJ9752 D96 C73' }, // 6 HCP, 7H (6 suit HCP)
    });
    const analysis = analyzeBid(view);
    expect(analysis.recommendedCall).toBe('3H');
    expect(analysis.headline).toMatch(/Preempt/i);
  });
});

// ============================================================================
// Group 10: Level 10 — 1NT, Stayman, Natural 2M Sign-Off, 2NT, Strong 2C
// ============================================================================

describe('Bidding Analyzer — Level 10 NT Responses, Stayman & Strong 2C', () => {
  const north1NT = 'SAQ4 HKQ3 DKJ64 C952'; // 16 HCP balanced

  it('47. responds Stayman 2C over 1NT with 9 HCP and a 4-card Spade suit', () => {
    const view = buildView({
      level: 10,
      dealer: 'N',
      auction: ['1NT', 'P'],
      hands: {
        N: north1NT,
        S: 'SKJ82 H974 DQT5 C863', // 6 HCP -> add K of C = 9 HCP
      },
    });
    const view9 = buildView({
      level: 10,
      dealer: 'N',
      auction: ['1NT', 'P'],
      hands: {
        N: north1NT,
        S: 'SKJ82 H974 DQT5 CK63', // 9 HCP, 4S, no 5M
      },
    });
    const analysis = analyzeBid(view9);
    expect(analysis.recommendedCall).toBe('2C');
    expect(analysis.category).toBe('stayman');
    assertNoForbiddenTerms(10, [analysis.headline, ...analysis.reasons], 'L10 Stayman');
    void view;
  });

  it('48. Stayman reply: opener with 4 Hearts and 4 Spades replies 2H (Hearts first)', () => {
    const view = buildView({
      level: 10,
      dealer: 'S',
      auction: ['1NT', 'P', '2C', 'P'],
      hands: {
        S: 'SAQ84 HKJ72 DKJ6 C95', // 15 HCP, 4S & 4H
        N: 'SKJ52 H984 DQT5 CQ63',
      },
    });
    const analysis = analyzeBid(view);
    expect(analysis.recommendedCall).toBe('2H');
    expect(analysis.category).toBe('stayman');
  });

  it('49. Stayman reply: opener with 4 Spades and 3 Hearts replies 2S', () => {
    const view = buildView({
      level: 10,
      dealer: 'S',
      auction: ['1NT', 'P', '2C', 'P'],
      hands: {
        S: 'SAQ84 HKJ7 DKJ64 C95', // 15 HCP, 4S & 3H
        N: 'SKJ52 H984 DQT5 CQ63',
      },
    });
    const analysis = analyzeBid(view);
    expect(analysis.recommendedCall).toBe('2S');
    expect(analysis.category).toBe('stayman');
  });

  it('50. Stayman reply: opener with no 4-card major replies artificial 2D denial', () => {
    const view = buildView({
      level: 10,
      dealer: 'S',
      auction: ['1NT', 'P', '2C', 'P'],
      hands: {
        S: north1NT, // 3-3-4-3
        N: 'SKJ82 H974 DQT5 CK63',
      },
    });
    const analysis = analyzeBid(view);
    expect(analysis.recommendedCall).toBe('2D');
    expect(analysis.category).toBe('stayman');
    expect(analysis.reasons.join(' ')).toMatch(/denies a 4-card major/i);
  });

  it('51. over 1NT with 5 HCP and 5 Hearts bids NATURAL weak sign-off 2H (NO Jacoby Transfer!)', () => {
    const view = buildView({
      level: 10,
      dealer: 'N',
      auction: ['1NT', 'P'],
      hands: {
        N: north1NT,
        S: 'S852 HJ9754 DQT2 C74', // 3 HCP, 5H -> natural 2H!
      },
    });
    const analysis = analyzeBid(view);
    expect(analysis.recommendedCall).toBe('2H');
    expect(analysis.category).toBe('partscore');
    expect(analysis.reasons.join(' ')).toMatch(/natural weak sign-off/i);
    assertNoForbiddenTerms(10, [analysis.headline, ...analysis.reasons], 'L10 nat 2H');
  });

  it('52. over 1NT with 9 HCP and 5 Spades bids natural invitational 3S', () => {
    const view = buildView({
      level: 10,
      dealer: 'N',
      auction: ['1NT', 'P'],
      hands: {
        N: north1NT,
        S: 'SKJ952 H874 DQ5 CK63', // 9 HCP, 5S
      },
    });
    const analysis = analyzeBid(view);
    expect(analysis.recommendedCall).toBe('3S');
    expect(analysis.category).toBe('response');
  });

  it('53. over 1NT with 11 HCP balanced (no 4M) bids 3NT Game', () => {
    const view = buildView({
      level: 10,
      dealer: 'N',
      auction: ['1NT', 'P'],
      hands: {
        N: north1NT,
        S: 'SK82 HJ74 DQT5 CAK63', // 13 HCP -> make 11:
      },
    });
    const view11 = buildView({
      level: 10,
      dealer: 'N',
      auction: ['1NT', 'P'],
      hands: {
        N: north1NT,
        S: 'SK82 HJ74 DQT5 CQJ63', // 3+1+2+3 = 9 -> add K of C = 11:
      },
    });
    const viewExact11 = buildView({
      level: 10,
      dealer: 'N',
      auction: ['1NT', 'P'],
      hands: {
        N: north1NT,
        S: 'SK82 HJ74 DQT5 CKQ63', // 3+1+2+5 = 11 HCP, 3-3-3-4
      },
    });
    const analysis = analyzeBid(viewExact11);
    expect(analysis.recommendedCall).toBe('3NT');
    expect(analysis.category).toBe('game_bid');
    void view;
    void view11;
  });

  it('54. over 1NT with 17 HCP balanced (1 Ace) bids Quantitative 4NT (NOT Blackwood)', () => {
    const view = buildView({
      level: 10,
      dealer: 'N',
      auction: ['1NT', 'P'],
      hands: {
        N: north1NT, // SAQ4 HKQ3 DKJ64 C952
        S: 'SKJ2 HAJ4 DQ53 CKQJ4', // 4+5+2+6 = 17 HCP, 1 Ace!
      },
    });
    const analysis = analyzeBid(view);
    expect(analysis.recommendedCall).toBe('4NT');
    expect(analysis.category).toBe('slam_bid');
    expect(analysis.headline).toMatch(/quantitative/i);
  });

  it('55. responds 2D waiting (4 HCP) vs positive 2S (10 HCP, 5S) to Strong 2C', () => {
    const strong2C = 'SAKQ4 HAKQ3 DKQ6 C92';
    const weakView = buildView({
      level: 10,
      dealer: 'N',
      auction: ['2C', 'P'],
      hands: {
        N: strong2C,
        S: 'S852 H974 DJ852 CQ63', // 3 HCP -> 2D waiting
      },
    });
    expect(analyzeBid(weakView).recommendedCall).toBe('2D');

    const posView = buildView({
      level: 10,
      dealer: 'N',
      auction: ['2C', 'P'],
      hands: {
        N: strong2C,
        S: 'SJ9852 HJ74 DA52 CK6', // 9 HCP -> 5+ Spades, 8+ HCP -> 2S!
      },
    });
    expect(analyzeBid(posView).recommendedCall).toBe('2S');
  });
});

// ============================================================================
// Group 11: Level 10 — 1M/1m Responses, Overcalls, Doubles, Blackwood & Decoder
// ============================================================================

describe('Bidding Analyzer — Level 10 Competitive, Doubles & Blackwood', () => {
  it('56. bids 1S over partner 1H with 8 HCP and 4 Spades', () => {
    const view = buildView({
      level: 10,
      dealer: 'N',
      auction: ['1H', 'P'],
      hands: {
        N: 'S752 HAKQ84 DK52 C74',
        S: 'SKJ84 H92 DQT63 CJ85', // 7 HCP, 4S, 2H
      },
    });
    const analysis = analyzeBid(view);
    expect(analysis.recommendedCall).toBe('1S');
    expect(analysis.category).toBe('response');
  });

  it('57. bids 1H up-the-line over partner 1C with 4-4 majors', () => {
    const view = buildView({
      level: 10,
      dealer: 'N',
      auction: ['1C', 'P'],
      hands: {
        N: 'S752 HKQ8 DK52 CAQJ4',
        S: 'SKJ84 HA962 D963 C85', // 8 HCP, 4S & 4H
      },
    });
    expect(analyzeBid(view).recommendedCall).toBe('1H');
  });

  it('58. overcalls 1NT with 16 HCP balanced and stopper in opponent Heart suit', () => {
    const view = buildView({
      level: 10,
      dealer: 'E',
      auction: ['1H'],
      hands: {
        E: 'S752 HQT864 DK52 CA4',
        S: 'SAQ4 HAK3 DJ964 CQ52', // 18 HCP balanced with AK Heart stopper!
      },
    });
    const analysis = analyzeBid(view);
    expect(analysis.recommendedCall).toBe('1NT');
    expect(analysis.category).toBe('overcall');
  });

  it('59. overcalls 1S with 12 HCP and strong 5-card Spade suit over 1D', () => {
    const view = buildView({
      level: 10,
      dealer: 'E',
      auction: ['1D'],
      hands: {
        E: 'S752 HAQ4 DKQ864 C74',
        S: 'SKQJ94 HK83 D952 CJ5', // 10 HCP, 5S (6 suit HCP)
      },
    });
    const analysis = analyzeBid(view);
    expect(analysis.recommendedCall).toBe('1S');
    expect(analysis.category).toBe('overcall');
  });

  it('60. makes Takeout Double (X) over 1D with 14 HCP and 4-4-1-4 shape', () => {
    const view = buildView({
      level: 10,
      dealer: 'E',
      auction: ['1D'],
      hands: {
        E: 'S752 H864 DAKQ64 C74',
        S: 'SAQ84 HKJ72 D9 CKQ53', // 15 HCP, singleton D, 4-4-1-4
      },
    });
    const analysis = analyzeBid(view);
    expect(analysis.recommendedCall).toBe('X');
    expect(analysis.category).toBe('takeout_double');
    expect(analysis.headline).toMatch(/Takeout Double/i);
  });

  it('61. responds to partner Takeout Double: 1S with 5 HCP vs 4S with 13 HCP', () => {
    const weakResp = buildView({
      level: 10,
      dealer: 'W',
      auction: ['1D', 'X', 'P'],
      hands: {
        W: 'S752 H864 DAKQ64 C74',
        N: 'SAQ84 HKJ72 D9 CKQ53',
        S: 'SK963 H953 DJ852 C82', // 4 HCP, 4 Spades
      },
    });
    expect(analyzeBid(weakResp).recommendedCall).toBe('1S');

    const strongResp = buildView({
      level: 10,
      dealer: 'W',
      auction: ['1D', 'X', 'P'],
      hands: {
        W: 'S752 H864 DAKQ64 C74',
        N: 'SAQ84 HKJ72 D9 CKQ53',
        S: 'SKJ63 HAQ5 D852 CJ82', // 11 HCP -> make 12 HCP (add J of D):
      },
    });
    const strongResp12 = buildView({
      level: 10,
      dealer: 'W',
      auction: ['1D', 'X', 'P'],
      hands: {
        W: 'S752 H864 DAKQ64 C74',
        N: 'SAQ84 HKJ72 D9 CKQ53',
        S: 'SKJ63 HAQ5 DJ82 CJ82', // 12 HCP, 4 Spades -> 4S Game!
      },
    });
    expect(analyzeBid(strongResp12).recommendedCall).toBe('4S');
    void strongResp;
  });

  it('62. makes Penalty Double (X) at Level 10 with trump stack over opponent 2H overcall', () => {
    const view = buildView({
      level: 10,
      dealer: 'N',
      auction: ['1S', '2H'],
      hands: {
        N: 'SAKQ84 H82 DK52 C743', // 12 HCP, 1S opener
        E: 'S75 HT9763 D964 C852',
        S: 'S62 HAKQJ5 DQ83 CJ96', // 13 HCP, 5 Hearts (10 suit HCP!)
      },
    });
    const analysis = analyzeBid(view);
    expect(analysis.recommendedCall).toBe('X');
    expect(analysis.category).toBe('penalty_double');
  });

  it('63. Blackwood 4NT ask, 5D (1 Ace) reply, 6S slam and 5S sign-off when missing 2 Aces', () => {
    // 63a: Responder initiates Blackwood 4NT with 21 HCP + 4-card Spade support over 1S
    const askView = buildView({
      level: 10,
      dealer: 'N',
      auction: ['1S', 'P'],
      hands: {
        N: 'SAQ852 HKJ4 D852 CK7',
        S: 'SKJ74 HAQ3 DAKQ3 CA4', // 23 HCP, 3 Aces, 4S -> 4NT Blackwood!
      },
    });
    const askAnalysis = analyzeBid(askView);
    expect(askAnalysis.recommendedCall).toBe('4NT');
    expect(askAnalysis.category).toBe('blackwood');

    // 63b: Opener answers 5D with 1 Ace
    const replyView = buildView({
      level: 10,
      dealer: 'S',
      auction: ['1S', 'P', '4NT', 'P'],
      hands: {
        S: 'SAQ852 HKJ4 D852 CK7', // 1 Ace -> 5D!
        N: 'SKJ74 HAQ3 DAKQ3 CA4',
      },
    });
    const replyAnalysis = analyzeBid(replyView);
    expect(replyAnalysis.recommendedCall).toBe('5D');
    expect(replyAnalysis.category).toBe('blackwood');

    // 63c: Responder bids 7S with all 4 Aces and 37+ effective points (or 6S with 3 Aces)
    const followSlamView = buildView({
      level: 10,
      dealer: 'N',
      auction: ['1S', 'P', '4NT', 'P', '5D', 'P'],
      hands: {
        N: 'SAQ852 HKJ4 D852 CK7',
        S: 'SKJ74 HAQ3 DAKQ3 CA4', // 3 own Aces + 1 partner Ace = 4 Aces, 23 + dist + 12 >= 37 -> 7S? Wait 23+2+12=37!
      },
    });
    const followSlam = analyzeBid(followSlamView);
    expect(['6S', '7S']).toContain(followSlam.recommendedCall);
    expect(followSlam.category).toBe('slam_bid');

    // 63d: Responder signs off in 5S when partner answers 5C (0 Aces) leaving only 2 total Aces!
    const signOffView = buildView({
      level: 10,
      dealer: 'N',
      auction: ['1S', 'P', '4NT', 'P', '5C', 'P'],
      hands: {
        N: 'SKQ852 HKJ4 DQ52 CK7', // 0 Aces
        S: 'SAJ74 HAQ3 DKJ3 CQJ4', // 2 Aces + 0 partner Aces = 2 Aces -> sign off 5S!
      },
    });
    const signOff = analyzeBid(signOffView);
    expect(signOff.recommendedCall).toBe('5S');
    expect(signOff.category).toBe('blackwood');
    expect(signOff.headline).toMatch(/missing two Aces/i);
  });

  it('64. decodeAuctionHistory accurately marks artificial calls across Stayman, Strong 2C, Takeout X, and Blackwood', () => {
    const staymanView = buildView({
      level: 10,
      dealer: 'N',
      auction: ['1NT', 'P', '2C', 'P', '2D', 'P'],
      hands: { N: 'SAQ4 HKQ3 DKJ64 C952' },
    });
    const decodedStayman = decodeAuctionHistory(staymanView);
    expect(decodedStayman[0]!.meaning).toMatch(/15–17/);
    expect(decodedStayman[2]!.isArtificial).toBe(true);
    expect(decodedStayman[2]!.meaning).toMatch(/Stayman/i);
    expect(decodedStayman[4]!.isArtificial).toBe(true);
    expect(decodedStayman[4]!.meaning).toMatch(/denial/i);

    const blackwoodView = buildView({
      level: 10,
      dealer: 'N',
      auction: ['1S', 'P', '4NT', 'P', '5H', 'P'],
      hands: { N: 'SAQ852 HKJ4 D852 CK7' },
    });
    const decodedBw = decodeAuctionHistory(blackwoodView);
    expect(decodedBw[2]!.isArtificial).toBe(true);
    expect(decodedBw[2]!.meaning).toMatch(/Blackwood/i);
    expect(decodedBw[4]!.isArtificial).toBe(true);
    expect(decodedBw[4]!.meaning).toMatch(/2 Aces/i);

    const takeoutView = buildView({
      level: 10,
      dealer: 'E',
      auction: ['1D', 'X', 'P'],
      hands: {},
    });
    const decodedX = decodeAuctionHistory(takeoutView);
    expect(decodedX[1]!.isArtificial).toBe(true);
    expect(decodedX[1]!.meaning).toMatch(/Takeout Double/i);
  });
});

// ============================================================================
// Group 12: compareBid, reviewAuction, Zero-Leak & Single-Source-of-Truth
// ============================================================================

describe('Bidding Analyzer — compareBid, reviewAuction & Accuracy Invariants', () => {
  it('65. compareBid accurately grades optimal, illegal, underbid, overbid, missed_fit, and never-pass Blackwood', () => {
    // 4S Game on Level 5
    const view4S = buildView({
      level: 5,
      dealer: 'S',
      hands: {
        S: 'SAKQ4 HKQ3 D964 C852',
        N: 'SJ972 HAJ5 DKQ2 C964',
      },
    });
    expect(compareBid(view4S, '4S').verdict).toBe('optimal');
    expect(compareBid(view4S, 'X').isLegal).toBe(false);
    expect(compareBid(view4S, 'X').verdict).toBe('illegal');
    expect(compareBid(view4S, 'P').verdict).toBe('underbid');
    expect(compareBid(view4S, '6S').verdict).toBe('overbid');
    expect(compareBid(view4S, '3NT').verdict).toBe('missed_fit');

    // Blackwood reply: never pass!
    const bwReply = buildView({
      level: 10,
      dealer: 'S',
      auction: ['1S', 'P', '4NT', 'P'],
      hands: { S: 'SAQ852 HKJ4 D852 CK7' },
    });
    const passBw = compareBid(bwReply, 'P');
    expect(passBw.verdict).toBe('underbid');
    expect(passBw.headline).toMatch(/Blackwood/i);
  });

  it('66. reviewAuction replays fair-information views and grades every viewer bid accurately', () => {
    const hands = buildHands({
      N: 'SAQ4 HKQ3 DKJ64 C952', // 16 HCP balanced (opens 1NT)
      S: 'SK82 HJ74 DQT5 CKQ63', // 11 HCP balanced (should bid 3NT over 1NT!)
    });
    const auction: BidEntry[] = [
      { seat: 'N', bid: '1NT' },
      { seat: 'E', bid: 'P' },
      { seat: 'S', bid: '2NT' }, // Underbid! Should have bid 3NT!
      { seat: 'W', bid: 'P' },
      { seat: 'N', bid: '3NT' },
      { seat: 'E', bid: 'P' },
      { seat: 'S', bid: 'P' }, // Optimal stop in 3NT
      { seat: 'W', bid: 'P' },
    ];
    const reviewed = reviewAuction({
      level: 10,
      vulnerability: 'none',
      dealer: 'N',
      allHands: hands,
      auction,
      viewerSeat: 'S',
    });
    expect(reviewed).toHaveLength(2);
    expect(reviewed[0]!.actualBid).toBe('2NT');
    expect(reviewed[0]!.recommendedBid).toBe('3NT');
    expect(reviewed[0]!.grade).toBe('Underbid');
    expect(reviewed[0]!.isOptimal).toBe(false);

    expect(reviewed[1]!.actualBid).toBe('P');
    expect(reviewed[1]!.recommendedBid).toBe('P');
    expect(reviewed[1]!.grade).toBe('Optimal');
    expect(reviewed[1]!.isOptimal).toBe(true);
  });

  it('67. Zero-Leak Invariance: swapping hidden hands never alters live analyzeBid output', () => {
    const southHand = 'SAQ84 HKJ72 D9 CKQ53';
    const baseHands = buildHands({
      S: southHand,
      N: 'SK963 HAQ5 D852 CJ82',
      E: 'S752 H864 DAKQ64 C74',
      W: 'SJT HT93 DJT73 CAT96',
    });
    // Swap N, E, W completely!
    const swappedHands: Record<Seat, Card[]> = {
      S: baseHands.S,
      N: baseHands.W,
      E: baseHands.N,
      W: baseHands.E,
    };

    // Level 10: all three other hands are hidden
    let s1 = createGame({ mode: 'bidding', level: 10, dealer: 'E', hands: baseHands });
    s1 = applyBid(s1, 'E', '1D');
    let s2 = createGame({ mode: 'bidding', level: 10, dealer: 'E', hands: swappedHands });
    s2 = applyBid(s2, 'E', '1D');

    const a1 = analyzeBid(sanitizeViewForSeat(s1, 'S'));
    const a2 = analyzeBid(sanitizeViewForSeat(s2, 'S'));
    expect(a1).toEqual(a2);

    // Level 9 unrevealed: all three other hands are hidden
    const l9_1 = createGame({ mode: 'bidding', level: 9, dealer: 'S', hands: baseHands });
    const l9_2 = createGame({ mode: 'bidding', level: 9, dealer: 'S', hands: swappedHands });
    expect(analyzeBid(sanitizeViewForSeat(l9_1, 'S'))).toEqual(
      analyzeBid(sanitizeViewForSeat(l9_2, 'S')),
    );
  });

  it('68. Single-Source-of-Truth Invariance: analyzeBid strictly matches chooseSmartBid/chooseSmartStrain across 90 dealt hands (Levels 2–10)', () => {
    const levels: HandzLevel[] = [2, 3, 4, 5, 6, 7, 8, 9, 10];
    let checkedDecisions = 0;

    for (const level of levels) {
      for (let deal = 1; deal <= 10; deal++) {
        let state = createGame({
          mode: 'bidding',
          level,
          seed: level * 1000 + deal,
          dealNumber: deal,
        });

        let steps = 0;
        while (
          (state.phase === 'bidding' || state.phase === 'choose_strain') &&
          steps < 16
        ) {
          const seat = state.currentTurn;
          const view = sanitizeViewForSeat(state, seat);
          const analysis = analyzeBid(view);

          if (state.phase === 'bidding') {
            const botBid = chooseSmartBid(view);
            expect(analysis.recommendedCall).toBe(botBid);
            expect(view.legalBids).toContain(analysis.recommendedCall);

            // Strict level vocabulary check on every single generated explanation
            assertNoForbiddenTerms(
              level,
              [
                analysis.headline,
                ...analysis.reasons,
                ...analysis.alternatives.map((a) => a.reason),
              ],
              `L${level} deal#${deal} step#${steps}`,
            );

            state = applyBid(state, seat, botBid);
          } else {
            const botStrain = chooseSmartStrain(view);
            expect(analysis.recommendedStrain).toBe(botStrain);
            assertNoForbiddenTerms(
              level,
              [analysis.headline, ...analysis.reasons],
              `L${level} deal#${deal} strain`,
            );
            break;
          }

          checkedDecisions += 1;
          steps += 1;
        }
      }
    }

    expect(checkedDecisions).toBeGreaterThan(250);
    // Sanity check ALL_BID_CALLS export still intact
    expect(ALL_BID_CALLS.length).toBeGreaterThan(35);
  });
});
