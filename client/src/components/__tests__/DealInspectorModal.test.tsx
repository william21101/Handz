import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import {
  RANKS,
  SUITS,
  type BidEntry,
  type Card,
  type CompletedTrick,
  type HandScore,
  type Rank,
  type Seat,
  type SeatInfo,
  type Suit,
} from '@handz/shared';
import { DealInspectorModal } from '../table/DealInspectorModal';

afterEach(() => {
  cleanup();
});

const SEATS: Record<Seat, SeatInfo> = {
  N: { seat: 'N', type: 'bot', playerId: null, nickname: 'Partner', connected: true },
  E: { seat: 'E', type: 'bot', playerId: null, nickname: 'East Bot', connected: true },
  S: { seat: 'S', type: 'human', playerId: 'me', nickname: 'Player', connected: true },
  W: { seat: 'W', type: 'bot', playerId: null, nickname: 'West Bot', connected: true },
};

const HANDS: Record<Seat, Card[]> = {
  N: [
    { suit: 'S', rank: 14 },
    { suit: 'H', rank: 12 },
  ],
  E: [
    { suit: 'S', rank: 10 },
    { suit: 'H', rank: 9 },
  ],
  S: [
    { suit: 'S', rank: 13 },
    { suit: 'H', rank: 14 },
  ],
  W: [
    { suit: 'S', rank: 5 },
    { suit: 'H', rank: 4 },
  ],
};

const TRICKS: CompletedTrick[] = [
  {
    index: 0,
    leader: 'W',
    winner: 'N',
    plays: [
      { seat: 'W', card: { suit: 'S', rank: 5 } },
      { seat: 'N', card: { suit: 'S', rank: 14 } },
      { seat: 'E', card: { suit: 'S', rank: 10 } },
      { seat: 'S', card: { suit: 'S', rank: 13 } },
    ],
  },
  {
    index: 1,
    leader: 'N',
    winner: 'S',
    plays: [
      { seat: 'N', card: { suit: 'H', rank: 12 } },
      { seat: 'E', card: { suit: 'H', rank: 9 } },
      { seat: 'S', card: { suit: 'H', rank: 14 } },
      { seat: 'W', card: { suit: 'H', rank: 4 } },
    ],
  },
];

const AUCTION: BidEntry[] = [
  { seat: 'S', bid: '1S' },
  { seat: 'W', bid: 'P' },
  { seat: 'N', bid: 'P' },
  { seat: 'E', bid: 'P' },
];

const SCORE: HandScore = {
  contract: { level: 1, strain: 'S', declarer: 'S', doubled: 'none', vulnerable: false },
  declarerSide: 'NS',
  targetTricks: 7,
  tricksWon: 8,
  made: true,
  overtricks: 1,
  undertricks: 0,
  declarerPoints: 110,
  nsDelta: 110,
  ewDelta: 0,
  breakdown: [{ label: 'Contract made', points: 110 }],
};

describe('DealInspectorModal', () => {
  it('displays all 4 hands in NSEW compass layout and walks through tricks with buttons and keyboard', () => {
    const onClose = vi.fn();
    render(
      <DealInspectorModal
        open
        score={SCORE}
        allHands={HANDS}
        completedTricks={TRICKS}
        seats={SEATS}
        fourColorDeck={false}
        onClose={onClose}
      />,
    );

    // All 4 NSEW hands rendered
    expect(screen.getByTestId('inspector-hand-N')).toBeTruthy();
    expect(screen.getByTestId('inspector-hand-S')).toBeTruthy();
    expect(screen.getByTestId('inspector-hand-E')).toBeTruthy();
    expect(screen.getByTestId('inspector-hand-W')).toBeTruthy();
    expect(screen.getByTestId('inspector-step-label').textContent).toBe('Full Deal');

    // Step to Trick 1 via Next button
    fireEvent.click(screen.getByRole('button', { name: 'Next trick' }));
    expect(screen.getByTestId('inspector-step-label').textContent).toBe('Trick 1 / 2');
    expect(screen.getByTestId('inspector-trick-summary').textContent).toContain('Won by North');

    // Play-order badges 1..4 rendered on the trick plays (W=1, N=2, E=3, S=4)
    const stage = screen.getByTestId('inspector-center-stage');
    expect(stage.querySelector('[data-inspector-play="W"] [data-play-order="1"]')).toBeTruthy();
    expect(stage.querySelector('[data-inspector-play="N"] [data-play-order="2"]')).toBeTruthy();
    expect(stage.querySelector('[data-inspector-play="E"] [data-play-order="3"]')).toBeTruthy();
    expect(stage.querySelector('[data-inspector-play="S"] [data-play-order="4"]')).toBeTruthy();

    // North's Ace of Spades should be highlighted as current-trick
    const northHand = screen.getByTestId('inspector-hand-N');
    const currentTrickCards = northHand.querySelectorAll('[data-card-state="current-trick"]');
    expect(currentTrickCards).toHaveLength(1);
    expect(currentTrickCards[0]?.textContent).toBe('A');

    // Step to Trick 2 via ArrowRight keyboard shortcut
    fireEvent.keyDown(document, { key: 'ArrowRight' });
    expect(screen.getByTestId('inspector-step-label').textContent).toBe('Trick 2 / 2');
    expect(screen.getByTestId('inspector-trick-summary').textContent).toContain('Won by South');

    // Ace of Spades is now marked as previously played, Q of Hearts is current-trick
    expect(northHand.querySelectorAll('[data-card-state="played"]')).toHaveLength(1);
    expect(northHand.querySelectorAll('[data-card-state="current-trick"]')[0]?.textContent).toBe('Q');

    // Jump directly to Trick 1 via trick pill
    fireEvent.click(screen.getByTestId('inspector-trick-pill-1'));
    expect(screen.getByTestId('inspector-step-label').textContent).toBe('Trick 1 / 2');

    // Escape closes the modal
    fireEvent.keyDown(document, { key: 'Escape' });
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('supports collapsible auction history, Copy Deal Link, and Replay from Trick N', () => {
    const onClose = vi.fn();
    const onReplayFromTrick = vi.fn();

    render(
      <DealInspectorModal
        open
        score={SCORE}
        allHands={HANDS}
        completedTricks={TRICKS}
        auction={AUCTION}
        dealer="S"
        dealShareUrl="/play?mode=bidding&level=4&seed=999"
        onReplayFromTrick={onReplayFromTrick}
        seats={SEATS}
        fourColorDeck={false}
        onClose={onClose}
      />,
    );

    // Auction toggle expands and collapses auction grid
    expect(screen.queryByTestId('inspector-auction-panel')).toBeNull();
    fireEvent.click(screen.getByTestId('inspector-toggle-auction'));
    expect(screen.getByTestId('inspector-auction-panel')).toBeTruthy();
    expect(screen.getByTestId('auction-grid').textContent).toContain('Pass');

    // Copy Deal Link button renders and updates label on click
    const copyBtn = screen.getByTestId('copy-deal-link-btn');
    expect(copyBtn.textContent).toContain('Copy Deal Link');
    fireEvent.click(copyBtn);
    expect(copyBtn.textContent).toContain('Copied!');

    // Replay from Trick N is hidden at Full Deal (step 0)
    expect(screen.queryByTestId('replay-from-trick-btn')).toBeNull();

    // Jump to Trick 2 -> Replay from Trick 2 calls onReplayFromTrick(1) and closes
    fireEvent.click(screen.getByTestId('inspector-trick-pill-2'));
    const replayBtn = screen.getByTestId('replay-from-trick-btn');
    expect(replayBtn.textContent).toContain('Replay from Trick 2');
    fireEvent.click(replayBtn);
    expect(onReplayFromTrick).toHaveBeenCalledWith(1);
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('keeps seat full names non-truncating and wraps header badges when HCP, Dummy, and Lead all appear', () => {
    const eastDeclaresScore: HandScore = {
      ...SCORE,
      contract: { level: 3, strain: 'S', declarer: 'E', doubled: 'none', vulnerable: false },
      declarerSide: 'EW',
    };

    render(
      <DealInspectorModal
        open
        score={eastDeclaresScore}
        allHands={HANDS}
        completedTricks={TRICKS}
        seats={SEATS}
        fourColorDeck={false}
        onClose={() => {}}
      />,
    );

    // Step to Trick 1 where West is both Dummy (East declared) and Lead
    fireEvent.click(screen.getByRole('button', { name: 'Next trick' }));
    const westBox = screen.getByTestId('inspector-hand-W');
    expect(westBox.textContent).toContain('West');
    expect(westBox.textContent).toContain('Dummy');
    expect(westBox.textContent).toContain('Lead');

    const seatNameEl = Array.from(westBox.querySelectorAll('span')).find(
      (el) => el.textContent === 'West',
    );
    expect(seatNameEl).toBeTruthy();
    expect(seatNameEl?.className).toContain('shrink-0');
    expect(seatNameEl?.className).not.toContain('truncate');

    // Header row uses flex-wrap so badges never squeeze "West" into "W..."
    const headerRow = westBox.firstElementChild;
    expect(headerRow?.className).toContain('flex-wrap');
  });

  it('supports deterministic fair-information Review My Bids in Solo and hides it in Multiplayer', () => {
    const rankMap: Record<string, Rank> = {
      A: 14, K: 13, Q: 12, J: 11, T: 10,
      '9': 9, '8': 8, '7': 7, '6': 6, '5': 5, '4': 4, '3': 3, '2': 2,
    };
    const parse = (spec: string): Card[] => {
      const out: Card[] = [];
      for (const token of spec.split(/\s+/)) {
        const suit = token[0] as Suit;
        for (let i = 1; i < token.length; i++) {
          out.push({ suit, rank: rankMap[token[i]!]! });
        }
      }
      return out;
    };
    const north = parse('SAQ4 HKQ3 DKJ64 CJ52'); // 16 HCP balanced (1NT)
    const south = parse('SK82 HJ74 DQT5 CKQ63'); // 11 HCP balanced (should bid 3NT!)
    const used = new Set([...north, ...south].map((c) => `${c.suit}${c.rank}`));
    const rem: Card[] = [];
    for (const s of SUITS) {
      for (const r of RANKS) {
        if (!used.has(`${s}${r}`)) rem.push({ suit: s, rank: r });
      }
    }
    const fullHands: Record<Seat, Card[]> = {
      N: north,
      S: south,
      E: rem.slice(0, 13),
      W: rem.slice(13, 26),
    };
    const l10Auction: BidEntry[] = [
      { seat: 'N', bid: '1NT' },
      { seat: 'E', bid: 'P' },
      { seat: 'S', bid: '2NT' }, // Underbid! Best is 3NT
      { seat: 'W', bid: 'P' },
      { seat: 'N', bid: '3NT' },
      { seat: 'E', bid: 'P' },
      { seat: 'S', bid: 'P' }, // Optimal stop
      { seat: 'W', bid: 'P' },
    ];

    const { rerender } = render(
      <DealInspectorModal
        open
        score={SCORE}
        allHands={fullHands}
        completedTricks={TRICKS}
        auction={l10Auction}
        dealer="N"
        level={10}
        vulnerability="none"
        viewerSeat="S"
        allowAdvice={true}
        seats={SEATS}
        fourColorDeck={false}
        onClose={() => {}}
      />,
    );

    fireEvent.click(screen.getByTestId('inspector-toggle-auction'));
    const reviewBtn = screen.getByTestId('inspector-review-bids-btn');
    expect(reviewBtn.textContent).toContain('Review My Bids');

    fireEvent.click(reviewBtn);
    const list = screen.getByTestId('inspector-bid-review-list');
    expect(list.textContent).toContain('1/2 Optimal');
    expect(screen.getByTestId('inspector-bid-review-item-0').textContent).toContain('Underbid');
    expect(screen.getByTestId('inspector-bid-review-item-0').textContent).toContain('3NT');
    expect(screen.getByTestId('inspector-bid-review-item-1').textContent).toContain('Optimal');

    // Strictly omitted when allowAdvice={false} (Multiplayer)
    rerender(
      <DealInspectorModal
        open
        score={SCORE}
        allHands={fullHands}
        completedTricks={TRICKS}
        auction={l10Auction}
        dealer="N"
        level={10}
        vulnerability="none"
        viewerSeat="S"
        allowAdvice={false}
        seats={SEATS}
        fourColorDeck={false}
        onClose={() => {}}
      />,
    );
    expect(screen.queryByTestId('inspector-review-bids-btn')).toBeNull();
    expect(screen.queryByTestId('inspector-bid-review-list')).toBeNull();
  });
});
