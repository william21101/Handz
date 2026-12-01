import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import type {
  BidEntry,
  Card,
  CompletedTrick,
  HandScore,
  Seat,
  SeatInfo,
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
});
