import {
  calculateHcp,
  getHighestBid,
  getLegalBids,
  nextSeat,
  type BidEntry,
  type BidValue,
  type Card,
  type CompletedTrick,
  type FactSheetEntry,
  type SanitizedGameView,
  type Seat,
  type SeatInfo,
  type Strain,
  type Suit,
  type TrickPlay,
} from '@handz/shared';
import { cardsEqual } from '../table/tableUtils';

export type TutorialLessonId =
  | 'follow-suit'
  | 'trump-overruff'
  | 'dummy-control'
  | 'bidding-mini-hand'
  | 'fact-sheets-hcp'
  | 'strain-and-doubles'
  | 'memory-and-reveal';

export interface TutorialStepExpectedAction {
  kind: 'play_card' | 'make_bid' | 'choose_strain';
  /** Accepted cards (when kind === 'play_card'). Empty array accepts any legal card. */
  acceptedCards?: Card[];
  /** Recommended cards to highlight on the tabletop */
  highlightedCards?: Card[];
  /** Accepted bids (when kind === 'make_bid') */
  acceptedBids?: BidValue[];
  /** Accepted strains (when kind === 'choose_strain') */
  acceptedStrains?: Strain[];
}

export interface TutorialStep {
  id: string;
  headline: string;
  instruction: string;
  hintOnWrongAction: string;
  successMessage: string;
  view: SanitizedGameView;
  expected: TutorialStepExpectedAction;
}

export interface TutorialLesson {
  id: TutorialLessonId;
  number: number;
  title: string;
  shortTitle: string;
  goalSummary: string;
  steps: TutorialStep[];
}

export const TUTORIAL_SEATS: Record<Seat, SeatInfo> = {
  N: { seat: 'N', type: 'bot', playerId: null, nickname: 'Partner (North)', connected: true },
  E: { seat: 'E', type: 'bot', playerId: null, nickname: 'East Bot', connected: true },
  S: { seat: 'S', type: 'human', playerId: 'tutorial-user', nickname: 'You', connected: true },
  W: { seat: 'W', type: 'bot', playerId: null, nickname: 'West Bot', connected: true },
};

function card(suit: Card['suit'], rank: Card['rank']): Card {
  return { suit, rank };
}

function makeFactSheet(
  suits: Record<Suit, number>,
  hcp: number | null,
  revealedByAction = false,
): FactSheetEntry {
  return {
    suits,
    hcp,
    visible: true,
    revealedByAction,
  };
}

const HIDDEN_FACT_SHEET: FactSheetEntry = {
  suits: null,
  hcp: null,
  visible: false,
  revealedByAction: false,
};

function countHandSuits(hand: readonly Card[]): Record<Suit, number> {
  const counts: Record<Suit, number> = { S: 0, H: 0, D: 0, C: 0 };
  for (const c of hand) {
    counts[c.suit] += 1;
  }
  return counts;
}

function makeTutorialView(
  overrides: Partial<SanitizedGameView> & {
    yourHand: Card[];
    legalCards: Card[];
    currentTurn: Seat;
    phase: SanitizedGameView['phase'];
  },
): SanitizedGameView {
  const {
    yourHand,
    legalCards,
    currentTurn,
    phase,
    dummyHand = null,
    ...rest
  } = overrides;

  return {
    viewerSeat: 'S',
    yourHand,
    dummySeat: 'N',
    dummyHand,
    allHands: null,
    cardCounts: {
      N: dummyHand ? dummyHand.length : yourHand.length,
      E: yourHand.length,
      S: yourHand.length,
      W: yourHand.length,
    },
    factSheets: null,
    factSheetsFlipped: false,
    legalCards,
    legalBids: [],
    canAct: true,
    activeControlSeat: 'S',
    contract: { level: 1, strain: 'NT', declarer: 'S', doubled: 'none', vulnerable: false },
    auction: [],
    highestBid: null,
    currentTurn,
    currentTrick: [],
    lastTrick: null,
    completedTricks: [],
    completedTricksCount: 0,
    dummyRevealed: dummyHand !== null,
    nsTricks: 0,
    ewTricks: 0,
    score: null,
    mode: 'quick',
    level: 1,
    vulnerability: 'none',
    phase,
    dealer: 'W',
    dealNumber: 1,
    seed: 42,
    ...rest,
  };
}

const LESSON_1: TutorialLesson = {
  id: 'follow-suit',
  number: 1,
  title: 'Follow Suit & Win Tricks',
  shortTitle: 'Follow Suit',
  goalSummary: 'Follow the suit led and play the highest card to win the trick.',
  steps: [
    {
      id: 'l1-follow-win',
      headline: 'Follow Hearts to win the trick',
      instruction:
        'West led the 9♥ and East played the J♥. You must follow Hearts — tap your Ace of Hearts (A♥) to win the trick!',
      hintOnWrongAction:
        'Your 5♥ follows suit, but East’s J♥ still wins. Play your Ace of Hearts (A♥) to beat it!',
      successMessage:
        'Great play! A♥ is the highest Heart, so North–South wins the trick.',
      expected: {
        kind: 'play_card',
        acceptedCards: [card('H', 14)],
        highlightedCards: [card('H', 14)],
      },
      view: makeTutorialView({
        phase: 'playing',
        currentTurn: 'S',
        contract: { level: 1, strain: 'NT', declarer: 'S' },
        yourHand: [card('H', 14), card('H', 5), card('S', 13), card('C', 2)],
        dummyHand: [card('S', 10), card('D', 8), card('C', 7)],
        legalCards: [card('H', 14), card('H', 5)],
        currentTrick: [
          { seat: 'W', card: card('H', 9) },
          { seat: 'N', card: card('H', 4) },
          { seat: 'E', card: card('H', 11) },
        ],
        cardCounts: { N: 3, E: 3, S: 4, W: 3 },
      }),
    },
  ],
};

const LESSON_2: TutorialLesson = {
  id: 'trump-overruff',
  number: 2,
  title: 'The Supersuit (Trump) & Overruff',
  shortTitle: 'Trump & Overruff',
  goalSummary:
    'When void in the led suit, play a trump card to beat any non-trump — or overruff a lower trump.',
  steps: [
    {
      id: 'l2-ruff',
      headline: 'Trump West’s King of Diamonds',
      instruction:
        'Spades (♠) are the Supersuit (Trump). You have zero Diamonds, so you can ruff! Play 6♠ to beat West’s K♦.',
      hintOnWrongAction:
        'Discarding a Club won’t beat K♦. Play a Spade (6♠) — any trump beats every non-trump card!',
      successMessage:
        'Boom! Even a small 6♠ beats the King of Diamonds because Spades are the Supersuit.',
      expected: {
        kind: 'play_card',
        acceptedCards: [card('S', 6), card('S', 12)],
        highlightedCards: [card('S', 6)],
      },
      view: makeTutorialView({
        phase: 'playing',
        currentTurn: 'S',
        contract: { level: 3, strain: 'S', declarer: 'S' },
        yourHand: [card('S', 12), card('S', 6), card('C', 8), card('C', 4)],
        dummyHand: [card('S', 9), card('H', 10), card('C', 5)],
        legalCards: [card('S', 12), card('S', 6), card('C', 8), card('C', 4)],
        currentTrick: [
          { seat: 'W', card: card('D', 13) },
          { seat: 'N', card: card('D', 3) },
          { seat: 'E', card: card('D', 7) },
        ],
        cardCounts: { N: 3, E: 3, S: 4, W: 3 },
      }),
    },
    {
      id: 'l2-overruff',
      headline: 'Overruff East’s trump',
      instruction:
        'West led A♦, and East trumped with 8♠! Beat East’s trump by overruffing with your Queen of Spades (Q♠).',
      hintOnWrongAction:
        'You need a trump higher than East’s 8♠. Tap your Queen of Spades (Q♠) to overruff!',
      successMessage:
        'Textbook overruff! Your Q♠ tops East’s 8♠ and takes the trick.',
      expected: {
        kind: 'play_card',
        acceptedCards: [card('S', 12)],
        highlightedCards: [card('S', 12)],
      },
      view: makeTutorialView({
        phase: 'playing',
        currentTurn: 'S',
        contract: { level: 3, strain: 'S', declarer: 'S' },
        nsTricks: 1,
        completedTricksCount: 1,
        yourHand: [card('S', 12), card('S', 4), card('C', 8)],
        dummyHand: [card('S', 9), card('H', 10)],
        legalCards: [card('S', 12), card('S', 4), card('C', 8)],
        currentTrick: [
          { seat: 'W', card: card('D', 14) },
          { seat: 'N', card: card('D', 5) },
          { seat: 'E', card: card('S', 8) },
        ],
        lastTrick: {
          index: 0,
          leader: 'W',
          winner: 'S',
          plays: [
            { seat: 'W', card: card('D', 13) },
            { seat: 'N', card: card('D', 3) },
            { seat: 'E', card: card('D', 7) },
            { seat: 'S', card: card('S', 6) },
          ],
        },
        cardCounts: { N: 2, E: 2, S: 3, W: 2 },
      }),
    },
  ],
};

const LESSON_3: TutorialLesson = {
  id: 'dummy-control',
  number: 3,
  title: 'Controlling Dummy',
  shortTitle: 'Dummy Control',
  goalSummary:
    'As Declarer, you play cards from BOTH your hand (South) and your partner’s open hand (Dummy / North).',
  steps: [
    {
      id: 'l3-lead-south',
      headline: 'Lead from your own hand first',
      instruction:
        'You are Declarer. Your partner North’s hand (Dummy) is laid open at the top. Start by leading your Ace of Clubs (A♣).',
      hintOnWrongAction:
        'Let’s cash your high Ace of Clubs (A♣) from South first!',
      successMessage:
        'Nice lead! Watch the green highlight move up to Dummy (North) next.',
      expected: {
        kind: 'play_card',
        acceptedCards: [card('C', 14)],
        highlightedCards: [card('C', 14)],
      },
      view: makeTutorialView({
        phase: 'playing',
        currentTurn: 'S',
        contract: { level: 2, strain: 'S', declarer: 'S' },
        yourHand: [card('S', 14), card('C', 14), card('C', 6)],
        dummyHand: [card('S', 9), card('C', 13), card('C', 3)],
        legalCards: [card('S', 14), card('C', 14), card('C', 6)],
        currentTrick: [],
        cardCounts: { N: 3, E: 3, S: 3, W: 3 },
      }),
    },
    {
      id: 'l3-play-dummy',
      headline: 'Play from Dummy (North)',
      instruction:
        'Now it’s Dummy’s turn — notice the green highlight at the top! Your A♣ is already winning, so save Dummy’s King and play 3♣.',
      hintOnWrongAction:
        'Don’t spend K♣ under your own Ace! Play 3♣ from Dummy so K♣ wins the next trick.',
      successMessage:
        'Smart partnership play! Saving K♣ in Dummy earns you two Club tricks instead of one.',
      expected: {
        kind: 'play_card',
        acceptedCards: [card('C', 3)],
        highlightedCards: [card('C', 3)],
      },
      view: makeTutorialView({
        phase: 'playing',
        currentTurn: 'N',
        contract: { level: 2, strain: 'S', declarer: 'S' },
        yourHand: [card('S', 14), card('C', 6)],
        dummyHand: [card('S', 9), card('C', 13), card('C', 3)],
        legalCards: [card('C', 13), card('C', 3)],
        currentTrick: [
          { seat: 'S', card: card('C', 14) },
          { seat: 'W', card: card('C', 4) },
        ],
        cardCounts: { N: 3, E: 3, S: 2, W: 2 },
      }),
    },
  ],
};

const LESSON_4_FACT_SHEETS: Record<Seat, FactSheetEntry> = {
  N: makeFactSheet({ S: 2, H: 1, D: 1, C: 0 }, null),
  E: makeFactSheet({ S: 2, H: 1, D: 0, C: 1 }, null),
  S: makeFactSheet({ S: 2, H: 1, D: 1, C: 0 }, null),
  W: makeFactSheet({ S: 2, H: 1, D: 0, C: 1 }, null),
};

const MINI_LAST_TRICK_1: CompletedTrick = {
  index: 0,
  leader: 'W',
  winner: 'S',
  plays: [
    { seat: 'W', card: card('H', 10) },
    { seat: 'N', card: card('H', 6) },
    { seat: 'E', card: card('H', 8) },
    { seat: 'S', card: card('H', 14) },
  ],
};

const MINI_LAST_TRICK_2: CompletedTrick = {
  index: 1,
  leader: 'S',
  winner: 'S',
  plays: [
    { seat: 'S', card: card('S', 14) },
    { seat: 'W', card: card('S', 5) },
    { seat: 'N', card: card('S', 7) },
    { seat: 'E', card: card('S', 9) },
  ],
};

const MINI_LAST_TRICK_3: CompletedTrick = {
  index: 2,
  leader: 'S',
  winner: 'S',
  plays: [
    { seat: 'S', card: card('S', 13) },
    { seat: 'W', card: card('S', 8) },
    { seat: 'N', card: card('S', 12) },
    { seat: 'E', card: card('S', 10) },
  ],
};

const LESSON_4: TutorialLesson = {
  id: 'bidding-mini-hand',
  number: 4,
  title: 'Handz Bidding & Mini-Hand',
  shortTitle: 'Level 2 Bidding',
  goalSummary:
    'Read Level 2 suit-count Fact Sheets, bid a simple level, pick your Supersuit, and win the mini-hand.',
  steps: [
    {
      id: 'l4-bid',
      headline: 'Place a Level 2 Handz bid',
      instruction:
        'Notice the Fact Sheets beside each seat showing everyone’s suit counts! In Level 2 you only bid a number (1–7). You hold A♠ K♠ A♥ K♦ and Partner shows 2 Spades — tap Level 1 to win the auction.',
      hintOnWrongAction:
        'You have a strong hand! Tap Level 1 (or higher) instead of Pass to declare this hand.',
      successMessage:
        'Auction won! Because you made the highest bid, you get to name the Supersuit.',
      expected: {
        kind: 'make_bid',
        acceptedBids: ['1', '2', '3', '4', '5', '6', '7'],
      },
      view: makeTutorialView({
        phase: 'bidding',
        mode: 'bidding',
        level: 2,
        currentTurn: 'S',
        contract: null,
        dummySeat: null,
        dummyHand: null,
        dummyRevealed: false,
        factSheets: LESSON_4_FACT_SHEETS,
        auction: [
          { seat: 'W', bid: 'P' },
          { seat: 'N', bid: 'P' },
          { seat: 'E', bid: 'P' },
        ],
        legalBids: ['P', '1', '2', '3', '4', '5', '6', '7'],
        yourHand: [card('S', 14), card('S', 13), card('H', 14), card('D', 13)],
        legalCards: [],
        cardCounts: { N: 4, E: 4, S: 4, W: 4 },
      }),
    },
    {
      id: 'l4-strain',
      headline: 'Pick your Supersuit',
      instruction:
        'You hold Ace-King of Spades and Partner’s Fact Sheet shows 2 more Spades! Tap Spades (♠) to lock in Spades as your Supersuit.',
      hintOnWrongAction:
        'Spades (♠) is your strongest fit with A♠ and K♠ — choose Spades!',
      successMessage:
        'Contract set: 1♠! Now let’s play a 4-trick mini-hand to seal the deal.',
      expected: {
        kind: 'choose_strain',
        acceptedStrains: ['S'],
      },
      view: makeTutorialView({
        phase: 'choose_strain',
        mode: 'bidding',
        level: 2,
        currentTurn: 'S',
        contract: null,
        dummySeat: null,
        dummyHand: null,
        dummyRevealed: false,
        factSheets: LESSON_4_FACT_SHEETS,
        highestBid: { seat: 'S', level: 1, doubled: 'none' },
        auction: [
          { seat: 'W', bid: 'P' },
          { seat: 'N', bid: 'P' },
          { seat: 'E', bid: 'P' },
          { seat: 'S', bid: '1' },
          { seat: 'W', bid: 'P' },
          { seat: 'N', bid: 'P' },
          { seat: 'E', bid: 'P' },
        ],
        yourHand: [card('S', 14), card('S', 13), card('H', 14), card('D', 13)],
        legalCards: [],
        cardCounts: { N: 4, E: 4, S: 4, W: 4 },
      }),
    },
    {
      id: 'l4-trick-1',
      headline: 'Trick 1 of 4 — Win the opening lead',
      instruction:
        'West led 10♥, Dummy played 6♥, and East played 8♥. Win trick #1 with your Ace of Hearts (A♥)!',
      hintOnWrongAction: 'Tap your Ace of Hearts (A♥) to follow suit and win.',
      successMessage: '1 trick won! You’re on lead for Trick 2.',
      expected: {
        kind: 'play_card',
        acceptedCards: [card('H', 14)],
        highlightedCards: [card('H', 14)],
      },
      view: makeTutorialView({
        phase: 'playing',
        mode: 'bidding',
        level: 2,
        currentTurn: 'S',
        contract: { level: 1, strain: 'S', declarer: 'S' },
        factSheets: LESSON_4_FACT_SHEETS,
        yourHand: [card('S', 14), card('S', 13), card('H', 14), card('D', 13)],
        dummyHand: [card('S', 12), card('S', 7), card('D', 4)],
        legalCards: [card('H', 14)],
        currentTrick: [
          { seat: 'W', card: card('H', 10) },
          { seat: 'N', card: card('H', 6) },
          { seat: 'E', card: card('H', 8) },
        ],
        cardCounts: { N: 3, E: 3, S: 4, W: 3 },
      }),
    },
    {
      id: 'l4-trick-2',
      headline: 'Trick 2 of 4 — Draw trumps',
      instruction:
        'Lead your Ace of Spades (A♠) to pull out the opponents’ trumps!',
      hintOnWrongAction:
        'Lead A♠ first so opponents can’t ruff your winners later.',
      successMessage: '2 tricks won! Opponents’ trumps are almost gone.',
      expected: {
        kind: 'play_card',
        acceptedCards: [card('S', 14)],
        highlightedCards: [card('S', 14)],
      },
      view: makeTutorialView({
        phase: 'playing',
        mode: 'bidding',
        level: 2,
        currentTurn: 'S',
        contract: { level: 1, strain: 'S', declarer: 'S' },
        factSheets: LESSON_4_FACT_SHEETS,
        nsTricks: 1,
        completedTricksCount: 1,
        lastTrick: MINI_LAST_TRICK_1,
        yourHand: [card('S', 14), card('S', 13), card('D', 13)],
        dummyHand: [card('S', 12), card('S', 7), card('D', 4)],
        legalCards: [card('S', 14), card('S', 13), card('D', 13)],
        currentTrick: [],
        cardCounts: { N: 3, E: 3, S: 3, W: 3 },
      }),
    },
    {
      id: 'l4-trick-3',
      headline: 'Trick 3 of 4 — Cash your King of Spades',
      instruction:
        'Play your King of Spades (K♠) to clear the last opponent trump.',
      hintOnWrongAction: 'Tap K♠ to draw the remaining trumps cleanly.',
      successMessage: '3 tricks won! One final trick left.',
      expected: {
        kind: 'play_card',
        acceptedCards: [card('S', 13)],
        highlightedCards: [card('S', 13)],
      },
      view: makeTutorialView({
        phase: 'playing',
        mode: 'bidding',
        level: 2,
        currentTurn: 'S',
        contract: { level: 1, strain: 'S', declarer: 'S' },
        factSheets: LESSON_4_FACT_SHEETS,
        nsTricks: 2,
        completedTricksCount: 2,
        lastTrick: MINI_LAST_TRICK_2,
        yourHand: [card('S', 13), card('D', 13)],
        dummyHand: [card('S', 12), card('D', 4)],
        legalCards: [card('S', 13), card('D', 13)],
        currentTrick: [],
        cardCounts: { N: 2, E: 2, S: 2, W: 2 },
      }),
    },
    {
      id: 'l4-trick-4',
      headline: 'Trick 4 of 4 — Finish strong!',
      instruction:
        'Play your final card, the King of Diamonds (K♦), to complete your mini-hand!',
      hintOnWrongAction: 'Play K♦ to wrap up the 4-trick mini-hand.',
      successMessage:
        'You swept the mini-hand! Next, let’s explore Levels 3–10.',
      expected: {
        kind: 'play_card',
        acceptedCards: [card('D', 13)],
        highlightedCards: [card('D', 13)],
      },
      view: makeTutorialView({
        phase: 'playing',
        mode: 'bidding',
        level: 2,
        currentTurn: 'S',
        contract: { level: 1, strain: 'S', declarer: 'S' },
        factSheets: LESSON_4_FACT_SHEETS,
        nsTricks: 3,
        completedTricksCount: 3,
        lastTrick: MINI_LAST_TRICK_3,
        yourHand: [card('D', 13)],
        dummyHand: [card('D', 4)],
        legalCards: [card('D', 13)],
        currentTrick: [],
        cardCounts: { N: 1, E: 1, S: 1, W: 1 },
      }),
    },
  ],
};

// Lesson 5: Reading Fact Sheets & HCP (Level 3)
const LESSON_5_HAND: Card[] = [
  card('S', 14), card('S', 13), card('S', 10), card('S', 7), card('S', 4),
  card('H', 14), card('H', 8), card('H', 3),
  card('D', 13), card('D', 9), card('D', 5),
  card('C', 6), card('C', 2),
];

const LESSON_5_AUCTION: BidEntry[] = [
  { seat: 'W', bid: 'P' },
  { seat: 'N', bid: '2' },
  { seat: 'E', bid: 'P' },
];

const LESSON_5: TutorialLesson = {
  id: 'fact-sheets-hcp',
  number: 5,
  title: 'Reading Fact Sheets & HCP',
  shortTitle: 'HCP & Game',
  goalSummary:
    'Add your HCP to Partner’s Fact Sheet — 25+ combined HCP and an 8+ fit is enough for a Level 4 Game bonus.',
  steps: [
    {
      id: 'l5-bid-game',
      headline: 'Spot 26 combined HCP and bid Game',
      instruction:
        'In Level 3, Fact Sheets add High Card Points (A=4, K=3, Q=2, J=1). You hold 14 HCP and Partner shows 12 HCP (26 total!) plus a 9-card Spade fit. Tap Level 4 to bid Game for the +250 bonus.',
      hintOnWrongAction:
        'With 25+ combined HCP and a 9-card fit, stopping at 2 or 3 misses the +250 Game bonus. Tap Level 4!',
      successMessage:
        'Game bid! Reaching Level 4 (10 tricks) with 25+ HCP earns the +250 Game bonus.',
      expected: {
        kind: 'make_bid',
        acceptedBids: ['4'],
      },
      view: makeTutorialView({
        phase: 'bidding',
        mode: 'bidding',
        level: 3,
        currentTurn: 'S',
        contract: null,
        dummySeat: null,
        dummyHand: null,
        dummyRevealed: false,
        highestBid: { seat: 'N', level: 2, doubled: 'none' },
        auction: LESSON_5_AUCTION,
        legalBids: getLegalBids(LESSON_5_AUCTION, 3, 'S', []),
        factSheets: {
          N: makeFactSheet({ S: 4, H: 3, D: 3, C: 3 }, 12),
          E: makeFactSheet({ S: 2, H: 3, D: 3, C: 5 }, 7),
          S: makeFactSheet({ S: 5, H: 3, D: 3, C: 2 }, 14),
          W: makeFactSheet({ S: 2, H: 4, D: 4, C: 3 }, 7),
        },
        yourHand: LESSON_5_HAND,
        legalCards: [],
        cardCounts: { N: 13, E: 13, S: 13, W: 13 },
      }),
    },
  ],
};

// Lesson 6: Level + Strain & Doubles (Levels 5–6)
const LESSON_6_STEP1_HAND: Card[] = [
  card('S', 14), card('S', 13), card('S', 11), card('S', 8), card('S', 3),
  card('H', 6), card('H', 2),
  card('D', 13), card('D', 10), card('D', 4),
  card('C', 12), card('C', 9), card('C', 5),
];

const LESSON_6_STEP1_AUCTION: BidEntry[] = [
  { seat: 'W', bid: 'P' },
  { seat: 'N', bid: 'P' },
  { seat: 'E', bid: '2H' },
];

const LESSON_6_STEP2_HAND: Card[] = [
  card('S', 14), card('S', 9), card('S', 4),
  card('H', 14), card('H', 13), card('H', 12), card('H', 10),
  card('D', 12), card('D', 7), card('D', 3),
  card('C', 8), card('C', 5), card('C', 2),
];

const LESSON_6_STEP2_AUCTION: BidEntry[] = [
  { seat: 'W', bid: 'P' },
  { seat: 'N', bid: 'P' },
  { seat: 'E', bid: '4H' },
];

const LESSON_6: TutorialLesson = {
  id: 'strain-and-doubles',
  number: 6,
  title: 'Level + Strain & Doubles',
  shortTitle: 'Strains & X',
  goalSummary:
    'Bid level + strain directly in suit rank order (♣ < ♦ < ♥ < ♠ < NT) and Double (X) opponents who overbid.',
  steps: [
    {
      id: 'l6-bid-2s',
      headline: 'Outrank 2♥ with 2♠ at the same level',
      instruction:
        'From Level 5 onward you bid level + strain together (♣ < ♦ < ♥ < ♠ < NT). East bid 2♥, but you and Partner have 9 Spades and 23 HCP. Because ♠ outranks ♥, bid 2♠ right at the 2-level!',
      hintOnWrongAction:
        'Spades outrank Hearts, so you don’t need to climb to the 3-level. Tap 2♠!',
      successMessage:
        'Spot on! 2♠ outranks 2♥ at the same level, keeping your contract safe at 8 tricks.',
      expected: {
        kind: 'make_bid',
        acceptedBids: ['2S'],
      },
      view: makeTutorialView({
        phase: 'bidding',
        mode: 'bidding',
        level: 5,
        currentTurn: 'S',
        contract: null,
        dummySeat: null,
        dummyHand: null,
        dummyRevealed: false,
        highestBid: { seat: 'E', level: 2, strain: 'H', doubled: 'none' },
        auction: LESSON_6_STEP1_AUCTION,
        legalBids: getLegalBids(LESSON_6_STEP1_AUCTION, 5, 'S', []),
        factSheets: {
          N: makeFactSheet({ S: 4, H: 3, D: 3, C: 3 }, 10),
          E: makeFactSheet({ S: 2, H: 5, D: 3, C: 3 }, 11),
          S: makeFactSheet({ S: 5, H: 2, D: 3, C: 3 }, 13),
          W: makeFactSheet({ S: 2, H: 3, D: 4, C: 4 }, 6),
        },
        yourHand: LESSON_6_STEP1_HAND,
        legalCards: [],
        cardCounts: { N: 13, E: 13, S: 13, W: 13 },
      }),
    },
    {
      id: 'l6-double',
      headline: 'Double (X) an opponent overbid',
      instruction:
        'In Level 6, you can Double (X) an opponent’s bid to raise the stakes. East jumped to 4♥ with only 16 combined HCP while you hold A♥ K♥ Q♥ 10♥! Tap Double (X) to collect extra penalty points.',
      hintOnWrongAction:
        'East–West are far too high in Hearts and you hold their top trumps. Tap Double (X)!',
      successMessage:
        'Sharp Double! Defeating a doubled contract scores big undertrick penalties for your side.',
      expected: {
        kind: 'make_bid',
        acceptedBids: ['X'],
      },
      view: makeTutorialView({
        phase: 'bidding',
        mode: 'bidding',
        level: 6,
        currentTurn: 'S',
        contract: null,
        dummySeat: null,
        dummyHand: null,
        dummyRevealed: false,
        highestBid: { seat: 'E', level: 4, strain: 'H', doubled: 'none' },
        auction: LESSON_6_STEP2_AUCTION,
        legalBids: getLegalBids(LESSON_6_STEP2_AUCTION, 6, 'S', []),
        factSheets: {
          N: makeFactSheet({ S: 4, H: 2, D: 4, C: 3 }, 9),
          E: makeFactSheet({ S: 3, H: 5, D: 2, C: 3 }, 11),
          S: makeFactSheet({ S: 3, H: 4, D: 3, C: 3 }, 15),
          W: makeFactSheet({ S: 3, H: 2, D: 4, C: 4 }, 5),
        },
        yourHand: LESSON_6_STEP2_HAND,
        legalCards: [],
        cardCounts: { N: 13, E: 13, S: 13, W: 13 },
      }),
    },
  ],
};

// Lesson 7: Pass, Bid, or Reveal (Level 9)
const LESSON_7_HAND: Card[] = [
  card('S', 12), card('S', 8), card('S', 3),
  card('H', 13), card('H', 7), card('H', 4),
  card('D', 11), card('D', 9), card('D', 6), card('D', 2),
  card('C', 11), card('C', 5), card('C', 3),
];

const LESSON_7_AUCTION: BidEntry[] = [
  { seat: 'W', bid: 'P' },
  { seat: 'N', bid: '1H' },
  { seat: 'E', bid: 'P' },
];

const LESSON_7: TutorialLesson = {
  id: 'memory-and-reveal',
  number: 7,
  title: 'Pass, Bid, or Reveal',
  shortTitle: 'Level 9 Reveal',
  goalSummary:
    'In Level 9, Fact Sheets start hidden — choose Reveal (R) on a modest hand so Partner sees your exact HCP and fit.',
  steps: [
    {
      id: 'l7-reveal',
      headline: 'Reveal your Fact Sheet for Partner',
      instruction:
        'In Level 9, Fact Sheets start hidden. Partner opened 1♥ and you hold a modest 7 HCP with 3-card Heart support (K♥ 7♥ 4♥). Tap Reveal (R) to show your HCP and suit counts without raising the level so Partner can place the final contract.',
      hintOnWrongAction:
        'Instead of guessing a bid or passing silently, tap Reveal (R) to share your 7 HCP and 3 Hearts with Partner!',
      successMessage:
        'Well played! Your Fact Sheet is now open, letting Partner decide whether to stop in 2♥ or invite Game.',
      expected: {
        kind: 'make_bid',
        acceptedBids: ['R'],
      },
      view: makeTutorialView({
        phase: 'bidding',
        mode: 'bidding',
        level: 9,
        currentTurn: 'S',
        contract: null,
        dummySeat: null,
        dummyHand: null,
        dummyRevealed: false,
        highestBid: { seat: 'N', level: 1, strain: 'H', doubled: 'none' },
        auction: LESSON_7_AUCTION,
        legalBids: getLegalBids(LESSON_7_AUCTION, 9, 'S', []),
        factSheets: {
          N: HIDDEN_FACT_SHEET,
          E: HIDDEN_FACT_SHEET,
          S: HIDDEN_FACT_SHEET,
          W: HIDDEN_FACT_SHEET,
        },
        yourHand: LESSON_7_HAND,
        legalCards: [],
        cardCounts: { N: 13, E: 13, S: 13, W: 13 },
      }),
    },
  ],
};

export const TUTORIAL_LESSONS: readonly TutorialLesson[] = [
  LESSON_1,
  LESSON_2,
  LESSON_3,
  LESSON_4,
  LESSON_5,
  LESSON_6,
  LESSON_7,
];

export function isTutorialCardAccepted(
  step: TutorialStep,
  played: Card,
): boolean {
  if (step.expected.kind !== 'play_card') return false;
  const accepted = step.expected.acceptedCards;
  if (!accepted || accepted.length === 0) return true;
  return accepted.some((c) => cardsEqual(c, played));
}

export function isTutorialBidAccepted(
  step: TutorialStep,
  bid: BidValue,
): boolean {
  if (step.expected.kind !== 'make_bid') return false;
  const accepted = step.expected.acceptedBids;
  if (!accepted || accepted.length === 0) return true;
  return accepted.includes(bid);
}

export function isTutorialStrainAccepted(
  step: TutorialStep,
  strain: Strain,
): boolean {
  if (step.expected.kind !== 'choose_strain') return false;
  const accepted = step.expected.acceptedStrains;
  if (!accepted || accepted.length === 0) return true;
  return accepted.includes(strain);
}

/**
 * Helper for building a visual "trick completed" preview frame right after
 * the player clicks the right card in a tutorial step.
 */
export function appendTutorialPlayToView(
  view: SanitizedGameView,
  played: Card,
): SanitizedGameView {
  const play: TrickPlay = { seat: view.currentTurn, card: played };
  const nextYourHand =
    view.currentTurn === 'S'
      ? view.yourHand.filter((c) => !cardsEqual(c, played))
      : view.yourHand;
  const nextDummyHand =
    view.currentTurn === 'N' && view.dummyHand
      ? view.dummyHand.filter((c) => !cardsEqual(c, played))
      : view.dummyHand;

  return {
    ...view,
    yourHand: nextYourHand,
    dummyHand: nextDummyHand,
    cardCounts: {
      ...view.cardCounts,
      S: nextYourHand.length,
      N: nextDummyHand ? nextDummyHand.length : view.cardCounts.N,
    },
    currentTrick: [...view.currentTrick, play],
    canAct: false,
    legalCards: [],
  };
}

/**
 * Helper for previewing an accepted bid (including Level 9 Reveal) right after
 * the player makes the expected call in a tutorial step.
 */
export function appendTutorialBidToView(
  view: SanitizedGameView,
  bid: BidValue,
): SanitizedGameView {
  const nextAuction: BidEntry[] = [...view.auction, { seat: view.currentTurn, bid }];
  const nextTurnSeat = nextSeat(view.currentTurn);
  const nextHighest = getHighestBid(nextAuction);
  const nextFactSheets =
    bid === 'R' && view.factSheets
      ? {
          ...view.factSheets,
          S: makeFactSheet(
            countHandSuits(view.yourHand),
            calculateHcp(view.yourHand),
            true,
          ),
        }
      : view.factSheets;

  return {
    ...view,
    auction: nextAuction,
    highestBid: nextHighest ?? view.highestBid,
    currentTurn: nextTurnSeat,
    activeControlSeat: nextTurnSeat,
    factSheets: nextFactSheets,
    canAct: false,
    legalBids: [],
  };
}
