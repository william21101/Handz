import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import type {
  BidEntry,
  Card,
  HandScore,
  RoomSnapshot,
  SanitizedGameView,
  Seat,
  SeatInfo,
} from '@handz/shared';
import { AuctionHistoryPopover } from '../table/AuctionHistoryPopover';
import { BiddingDock } from '../table/BiddingDock';
import { DummyPanel } from '../table/DummyPanel';
import { FactSheetPill } from '../table/FactSheetPill';
import { GameTable } from '../table/GameTable';
import { HandFan } from '../table/HandFan';
import { PlayedCardsRow } from '../table/PlayedCardsRow';
import { ScoringSheet } from '../table/ScoringSheet';
import { StrainPicker } from '../table/StrainPicker';
import { TableChatDrawer } from '../table/TableChatDrawer';
import { TopBarHud } from '../table/TopBarHud';
import { TutorialCoach } from '../tutorial/TutorialCoach';
import { TUTORIAL_LESSONS } from '../tutorial/tutorialData';
import { RoomLobbyPage } from '../../pages/RoomLobbyPage';
import {
  DEFAULT_UI_PREFERENCES,
  getSuitDisplayOrder,
  type HandHistoryEntry,
} from '../table/tableUtils';
import * as soundUtils from '../../utils/sound';
import {
  playAlertSound,
  playBidSound,
  playCardSound,
  playTrickWinSound,
  playTurnPingSound,
} from '../../utils/sound';

afterEach(() => {
  cleanup();
});

const SEATS_FIXTURE: Record<Seat, SeatInfo> = {
  N: { seat: 'N', type: 'bot', playerId: null, nickname: 'Partner', connected: true },
  E: { seat: 'E', type: 'bot', playerId: null, nickname: 'East Bot', connected: true },
  S: { seat: 'S', type: 'human', playerId: 'me', nickname: 'You', connected: true },
  W: { seat: 'W', type: 'bot', playerId: null, nickname: 'West Bot', connected: true },
};

function makeBaseView(
  overrides: Partial<SanitizedGameView> = {},
): SanitizedGameView {
  return {
    viewerSeat: 'S',
    yourHand: [
      { suit: 'S', rank: 14 },
      { suit: 'H', rank: 13 },
      { suit: 'D', rank: 12 },
      { suit: 'C', rank: 11 },
    ],
    dummySeat: 'N',
    dummyHand: null,
    allHands: null,
    cardCounts: { N: 4, E: 4, S: 4, W: 4 },
    factSheets: null,
    factSheetsFlipped: false,
    legalCards: [{ suit: 'S', rank: 14 }],
    legalBids: [],
    canAct: true,
    activeControlSeat: 'S',
    contract: { level: 4, strain: 'S', declarer: 'S', doubled: 'none', vulnerable: false },
    auction: [
      { seat: 'S', bid: '1S' },
      { seat: 'W', bid: 'P' },
      { seat: 'N', bid: '4S' },
      { seat: 'E', bid: 'P' },
      { seat: 'S', bid: 'P' },
      { seat: 'W', bid: 'P' },
    ],
    highestBid: { seat: 'N', level: 4, strain: 'S', doubled: 'none' },
    currentTurn: 'S',
    currentTrick: [],
    lastTrick: {
      index: 0,
      leader: 'W',
      winner: 'S',
      plays: [
        { seat: 'W', card: { suit: 'C', rank: 5 } },
        { seat: 'N', card: { suit: 'C', rank: 8 } },
        { seat: 'E', card: { suit: 'C', rank: 9 } },
        { seat: 'S', card: { suit: 'C', rank: 11 } },
      ],
    },
    completedTricks: [],
    completedTricksCount: 1,
    dummyRevealed: true,
    nsTricks: 1,
    ewTricks: 0,
    score: null,
    mode: 'bidding',
    level: 5,
    vulnerability: 'none',
    phase: 'playing',
    dealer: 'S',
    dealNumber: 1,
    seed: 12345,
    ...overrides,
  };
}

describe('FactSheetPill', () => {
  it('shows suit counts only in Level 1, HCP + suits in Level 2+, and hidden labels for Level 7/8', () => {
    const { rerender } = render(
      <FactSheetPill
        entry={{ suits: { S: 5, H: 3, D: 3, C: 2 }, hcp: null, visible: true, revealedByAction: false }}
        fourColorDeck={false}
      />,
    );
    expect(screen.getByTestId('fact-sheet-open').textContent).not.toContain('HCP');
    expect(screen.getByTestId('fact-sheet-open').getAttribute('aria-label')).toContain('Spades 5');

    rerender(
      <FactSheetPill
        entry={{ suits: { S: 4, H: 4, D: 3, C: 2 }, hcp: 14, visible: true, revealedByAction: true }}
        fourColorDeck={false}
      />,
    );
    expect(screen.getByTestId('fact-sheet-open').textContent).toContain('14');
    expect(screen.getByTestId('fact-sheet-open').textContent).toContain('HCP');

    rerender(
      <FactSheetPill
        entry={{ suits: null, hcp: null, visible: false, revealedByAction: false }}
        flipped
        fourColorDeck={false}
      />,
    );
    expect(screen.getByTestId('fact-sheet-hidden').textContent).toContain('Hidden · Memory');

    rerender(
      <FactSheetPill
        entry={{ suits: null, hcp: null, visible: false, revealedByAction: false }}
        flipped={false}
        fourColorDeck={false}
      />,
    );
    expect(screen.getByTestId('fact-sheet-hidden').textContent).toContain('Unrevealed');
  });
});

describe('BiddingDock across Handz Levels', () => {
  it('renders Level 2–4 level-only buttons and Level 5–10 strain bidding box with X/XX, Reveal, and Guide', () => {
    const onMakeBid = vi.fn();
    const { rerender } = render(
      <BiddingDock
        auction={[]}
        dealer="S"
        currentTurn="S"
        highestBid={null}
        legalBids={['P', '1', '2', '3', '4', '5', '6', '7']}
        canAct
        seats={SEATS_FIXTURE}
        level={2}
        onMakeBid={onMakeBid}
      />,
    );
    expect(screen.queryByTestId('strain-bidding-box')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: /Bid level 2/i }));
    expect(onMakeBid).toHaveBeenCalledWith('2');

    // Level 6: Strain bidding box + Double button
    rerender(
      <BiddingDock
        auction={[{ seat: 'W', bid: '2S' }]}
        dealer="W"
        currentTurn="S"
        highestBid={{ seat: 'W', level: 2, strain: 'S', doubled: 'none' }}
        legalBids={['P', 'X', '2NT', '3C', '3D', '3H', '3S', '3NT']}
        canAct
        seats={SEATS_FIXTURE}
        level={6}
        onMakeBid={onMakeBid}
      />,
    );
    expect(screen.getByTestId('strain-bidding-box')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Double (X)' }));
    expect(onMakeBid).toHaveBeenCalledWith('X');

    // Level 9: Reveal button
    rerender(
      <BiddingDock
        auction={[]}
        dealer="S"
        currentTurn="S"
        highestBid={null}
        legalBids={['P', 'R', '1C', '1D', '1H', '1S', '1NT']}
        canAct
        seats={SEATS_FIXTURE}
        level={9}
        onMakeBid={onMakeBid}
      />,
    );
    fireEvent.click(screen.getByRole('button', { name: 'Reveal' }));
    expect(onMakeBid).toHaveBeenCalledWith('R');

    // Level 10: Collapsible Bidding Guide
    rerender(
      <BiddingDock
        auction={[]}
        dealer="S"
        currentTurn="S"
        highestBid={null}
        legalBids={['P', '1C', '1D', '1H', '1S', '1NT']}
        canAct
        seats={SEATS_FIXTURE}
        level={10}
        onMakeBid={onMakeBid}
      />,
    );
    expect(screen.queryByTestId('level9-bidding-guide')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Guide' }));
    expect(screen.getByTestId('level9-bidding-guide')).toBeTruthy();
  });

  it('does NOT get stuck on Level 7 when canAct cycles true -> false -> true', () => {
    const onMakeBid = vi.fn();
    const { rerender } = render(
      <BiddingDock
        auction={[]}
        dealer="S"
        currentTurn="S"
        highestBid={null}
        legalBids={[
          'P',
          '1C', '1D', '1H', '1S', '1NT',
          '2C', '2D', '2H', '2S', '2NT',
          '7C', '7D', '7H', '7S', '7NT',
        ]}
        canAct
        seats={SEATS_FIXTURE}
        level={5}
        onMakeBid={onMakeBid}
      />,
    );

    // Initially on Level 1
    expect(screen.getByRole('button', { name: '1' }).getAttribute('aria-pressed')).toBe('true');
    expect(screen.getByRole('button', { name: 'Bid 1 Hearts' })).toBeTruthy();

    // Opponent's turn: canAct becomes false and legalBids becomes []
    rerender(
      <BiddingDock
        auction={[{ seat: 'S', bid: '1H' }]}
        dealer="S"
        currentTurn="W"
        highestBid={{ seat: 'S', level: 1, strain: 'H', doubled: 'none' }}
        legalBids={[]}
        canAct={false}
        seats={SEATS_FIXTURE}
        level={5}
        onMakeBid={onMakeBid}
      />,
    );

    // Turn returns to South after W bids 1S, N passes, E passes:
    // Lowest legal strain level is 1 (1NT) — must NOT be locked to Level 7!
    rerender(
      <BiddingDock
        auction={[
          { seat: 'S', bid: '1H' },
          { seat: 'W', bid: '1S' },
          { seat: 'N', bid: 'P' },
          { seat: 'E', bid: 'P' },
        ]}
        dealer="S"
        currentTurn="S"
        highestBid={{ seat: 'W', level: 1, strain: 'S', doubled: 'none' }}
        legalBids={[
          'P',
          '1NT',
          '2C', '2D', '2H', '2S', '2NT',
          '3C', '3D', '3H', '3S', '3NT',
          '7C', '7D', '7H', '7S', '7NT',
        ]}
        canAct={true}
        seats={SEATS_FIXTURE}
        level={5}
        onMakeBid={onMakeBid}
      />,
    );

    expect(screen.getByRole('button', { name: '1' }).getAttribute('aria-pressed')).toBe('true');
    expect(screen.getByRole('button', { name: '7' }).getAttribute('aria-pressed')).toBe('false');
    expect(screen.getByRole('button', { name: 'Bid 1 No Trump' })).toBeTruthy();

    // User switches to Level 3 manually, then loses turn and regains turn at Level 2 -> resets to 2
    fireEvent.click(screen.getByRole('button', { name: '3' }));
    expect(screen.getByRole('button', { name: '3' }).getAttribute('aria-pressed')).toBe('true');

    rerender(
      <BiddingDock
        auction={[
          { seat: 'S', bid: '1H' },
          { seat: 'W', bid: '1S' },
          { seat: 'N', bid: 'P' },
          { seat: 'E', bid: 'P' },
          { seat: 'S', bid: 'P' },
        ]}
        dealer="S"
        currentTurn="W"
        highestBid={{ seat: 'W', level: 1, strain: 'S', doubled: 'none' }}
        legalBids={[]}
        canAct={false}
        seats={SEATS_FIXTURE}
        level={5}
        onMakeBid={onMakeBid}
      />,
    );

    rerender(
      <BiddingDock
        auction={[
          { seat: 'S', bid: '1H' },
          { seat: 'W', bid: '1S' },
          { seat: 'N', bid: '2C' },
          { seat: 'E', bid: 'P' },
        ]}
        dealer="S"
        currentTurn="S"
        highestBid={{ seat: 'N', level: 2, strain: 'C', doubled: 'none' }}
        legalBids={[
          'P',
          '2D', '2H', '2S', '2NT',
          '3C', '3D', '3H', '3S', '3NT',
          '7C', '7D', '7H', '7S', '7NT',
        ]}
        canAct={true}
        seats={SEATS_FIXTURE}
        level={5}
        onMakeBid={onMakeBid}
      />,
    );

    expect(screen.getByRole('button', { name: '2' }).getAttribute('aria-pressed')).toBe('true');
  });
});

describe('ScoringSheet net viewer swing', () => {
  it('displays red negative score when declarer goes down instead of green +0', () => {
    const downScore: HandScore = {
      contract: { level: 4, strain: 'S', declarer: 'S', doubled: 'none', vulnerable: false },
      declarerSide: 'NS',
      targetTricks: 10,
      tricksWon: 8,
      made: false,
      overtricks: 0,
      undertricks: 2,
      declarerPoints: -100,
      nsDelta: 0,
      ewDelta: 100,
      breakdown: [{ label: 'Undertricks (-2)', points: -100 }],
    };

    const { rerender } = render(
      <ScoringSheet
        score={downScore}
        allHands={null}
        seats={SEATS_FIXTURE}
        viewerSeat="S"
        fourColorDeck={false}
      />,
    );

    const deltaEl = screen.getByTestId('scoring-viewer-delta');
    expect(deltaEl.textContent).toBe('-100');
    expect(deltaEl.className).toContain('text-[var(--hz-danger)]');

    // From opponent (East) perspective, setting declarer is +100 green
    rerender(
      <ScoringSheet
        score={downScore}
        allHands={null}
        seats={SEATS_FIXTURE}
        viewerSeat="E"
        fourColorDeck={false}
      />,
    );
    expect(screen.getByTestId('scoring-viewer-delta').textContent).toBe('+100');
    expect(screen.getByTestId('scoring-viewer-delta').className).toContain('text-[var(--hz-highlight)]');
  });

  it('displays red negative score when opponents make their contract', () => {
    const oppMadeScore: HandScore = {
      contract: { level: 3, strain: 'NT', declarer: 'E', doubled: 'none', vulnerable: false },
      declarerSide: 'EW',
      targetTricks: 9,
      tricksWon: 9,
      made: true,
      overtricks: 0,
      undertricks: 0,
      declarerPoints: 400,
      nsDelta: 0,
      ewDelta: 400,
      breakdown: [{ label: 'Contract tricks (3NT)', points: 400 }],
    };

    render(
      <ScoringSheet
        score={oppMadeScore}
        allHands={null}
        seats={SEATS_FIXTURE}
        viewerSeat="S"
        fourColorDeck={false}
      />,
    );

    const deltaEl = screen.getByTestId('scoring-viewer-delta');
    expect(deltaEl.textContent).toBe('-400');
    expect(deltaEl.className).toContain('text-[var(--hz-danger)]');
  });

  it('shows spectator footer copy when canControlDeal is false', () => {
    const madeScore: HandScore = {
      contract: { level: 3, strain: 'NT', declarer: 'S', doubled: 'none', vulnerable: false },
      declarerSide: 'NS',
      targetTricks: 9,
      tricksWon: 9,
      made: true,
      overtricks: 0,
      undertricks: 0,
      declarerPoints: 400,
      nsDelta: 400,
      ewDelta: 0,
      breakdown: [{ label: 'Contract tricks (3NT)', points: 400 }],
    };

    render(
      <ScoringSheet
        score={madeScore}
        allHands={null}
        seats={SEATS_FIXTURE}
        viewerSeat={null}
        fourColorDeck={false}
        canControlDeal={false}
        onNextHand={() => {}}
        onReplayHand={() => {}}
      />,
    );

    expect(
      screen.getByText('Spectating — seated players can deal the next hand'),
    ).toBeTruthy();
  });
});

describe('HandFan tap-to-confirm and trump sorting', () => {
  const sampleCards: Card[] = [
    { suit: 'C', rank: 10 },
    { suit: 'D', rank: 12 },
    { suit: 'H', rank: 14 },
    { suit: 'S', rank: 13 },
  ];

  it('requires two taps when tapToConfirm is enabled and plays in one tap by default', () => {
    const onPlayCard = vi.fn();
    const { rerender } = render(
      <HandFan
        cards={sampleCards}
        legalCards={sampleCards}
        isActiveTurn
        fourColorDeck={false}
        tapToConfirm={true}
        onPlayCard={onPlayCard}
      />,
    );

    const aceHearts = screen.getByRole('button', { name: 'Ace of Hearts (playable)' });
    const kingSpades = screen.getByRole('button', { name: 'King of Spades (playable)' });

    // First tap selects without playing, and cue pill clears lifted card (z-50 + mb-5)
    fireEvent.click(aceHearts);
    expect(onPlayCard).not.toHaveBeenCalled();
    const cue = screen.getByTestId('tap-to-confirm-cue');
    expect(cue.textContent).toContain('Tap again to play');
    expect(cue.className).toContain('z-50');
    expect(cue.className).toContain('mb-5');

    // Tapping a different card switches selection without playing
    fireEvent.click(kingSpades);
    expect(onPlayCard).not.toHaveBeenCalled();
    expect(screen.getByTestId('tap-to-confirm-cue').getAttribute('aria-label')).toContain('King of Spades');

    // Second tap on the selected card plays it
    fireEvent.click(kingSpades);
    expect(onPlayCard).toHaveBeenCalledTimes(1);
    expect(onPlayCard).toHaveBeenCalledWith({ suit: 'S', rank: 13 });
    expect(screen.queryByTestId('tap-to-confirm-cue')).toBeNull();

    // Default mode (tapToConfirm=false) plays in a single click
    onPlayCard.mockClear();
    rerender(
      <HandFan
        cards={sampleCards}
        legalCards={sampleCards}
        isActiveTurn
        fourColorDeck={false}
        tapToConfirm={false}
        onPlayCard={onPlayCard}
      />,
    );
    fireEvent.click(screen.getByRole('button', { name: 'Ace of Hearts (playable)' }));
    expect(onPlayCard).toHaveBeenCalledTimes(1);
    expect(onPlayCard).toHaveBeenCalledWith({ suit: 'H', rank: 14 });
  });

  it('sorts trump suit leftmost with alternating suit colors in 2-color mode', () => {
    render(
      <HandFan
        cards={sampleCards}
        legalCards={sampleCards}
        isActiveTurn
        fourColorDeck={false}
        trumpSuit="H"
        onPlayCard={() => {}}
      />,
    );

    const buttons = screen.getAllByRole('button');
    const suits = buttons.map((b) => b.getAttribute('data-suit'));
    // Hearts trump -> H (red), S (black), D (red), C (black)
    expect(suits).toEqual(['H', 'S', 'D', 'C']);
  });

  it('uses mobile overlap spacing that preserves rank 10 readability on 13-card hands', () => {
    const fullHand: Card[] = [
      { suit: 'S', rank: 14 },
      { suit: 'S', rank: 10 },
      { suit: 'S', rank: 7 },
      { suit: 'S', rank: 3 },
      { suit: 'H', rank: 13 },
      { suit: 'H', rank: 10 },
      { suit: 'H', rank: 5 },
      { suit: 'D', rank: 12 },
      { suit: 'D', rank: 10 },
      { suit: 'D', rank: 4 },
      { suit: 'C', rank: 11 },
      { suit: 'C', rank: 10 },
      { suit: 'C', rank: 2 },
    ];
    const { container } = render(
      <HandFan
        cards={fullHand}
        legalCards={fullHand}
        isActiveTurn
        fourColorDeck={false}
        onPlayCard={() => {}}
      />,
    );

    const overlappedCardWrappers = Array.from(
      container.querySelectorAll('[class*="-ml-[29px]"]'),
    );
    expect(overlappedCardWrappers).toHaveLength(9);
    // Mobile base overlap must not be -ml-[34px] (md:-ml-[34px] is desktop-only)
    expect(
      overlappedCardWrappers.some((el) => el.classList.contains('-ml-[34px]')),
    ).toBe(false);
    const suitGapWrappers = container.querySelectorAll('[class*="-ml-[27px]"]');
    expect(suitGapWrappers.length).toBe(3);
  });
});

describe('PlayedCardsRow (duplicate-style quitted cards)', () => {
  const trick = (index: number, winner: Seat, southCard: Card) => ({
    index,
    leader: 'W' as Seat,
    winner,
    plays: [
      { seat: 'W' as Seat, card: { suit: 'C' as const, rank: 2 as const } },
      { seat: 'N' as Seat, card: { suit: 'C' as const, rank: 3 as const } },
      { seat: 'E' as Seat, card: { suit: 'C' as const, rank: 4 as const } },
      { seat: 'S' as Seat, card: southCard },
    ],
  });

  it('turns won tricks vertical and lost tricks horizontal, from the viewer side', () => {
    const onPeek = vi.fn();
    render(
      <PlayedCardsRow
        tricks={[
          trick(0, 'N', { suit: 'C', rank: 9 }), // partner won -> our side
          trick(1, 'E', { suit: 'D', rank: 5 }), // opponent won
          trick(2, 'S', { suit: 'S', rank: 14 }), // we won
        ]}
        viewerSeat="S"
        fourColorDeck={false}
        animationSpeed="normal"
        onPeekLastTrick={onPeek}
      />,
    );

    expect(screen.getByTestId('played-card-0').getAttribute('data-orientation')).toBe('vertical');
    expect(screen.getByTestId('played-card-1').getAttribute('data-orientation')).toBe('horizontal');
    expect(screen.getByTestId('played-card-2').getAttribute('data-orientation')).toBe('vertical');
    expect(screen.getByTestId('played-cards-row').getAttribute('aria-label')).toContain(
      '2 won (vertical), 1 lost (horizontal)',
    );

    // Only the latest card is peekable
    const peekButtons = screen.getAllByTestId('peek-last-trick-btn');
    expect(peekButtons).toHaveLength(1);
    expect(screen.getByTestId('played-card-2').contains(peekButtons[0]!)).toBe(true);
    fireEvent.click(peekButtons[0]!);
    expect(onPeek).toHaveBeenCalledTimes(1);
  });

  it('flips orientation for East/West viewers', () => {
    render(
      <PlayedCardsRow
        tricks={[trick(0, 'N', { suit: 'C', rank: 9 })]}
        viewerSeat="E"
        fourColorDeck={false}
        animationSpeed="fast"
      />,
    );
    expect(screen.getByTestId('played-card-0').getAttribute('data-orientation')).toBe('horizontal');
    expect(screen.queryByTestId('peek-last-trick-btn')).toBeNull();
  });

  it('does not remount or flash previous cards when a new trick turns over', () => {
    const t0 = trick(0, 'S', { suit: 'C', rank: 11 });
    const t1 = trick(1, 'W', { suit: 'H', rank: 6 });
    const { rerender } = render(
      <PlayedCardsRow
        tricks={[t0]}
        viewerSeat="S"
        fourColorDeck={false}
        animationSpeed="normal"
        onPeekLastTrick={() => {}}
      />,
    );

    const firstCardBody = screen.getByTestId('played-card-0').firstElementChild;
    expect(firstCardBody).toBeTruthy();

    rerender(
      <PlayedCardsRow
        tricks={[t0, t1]}
        viewerSeat="S"
        fourColorDeck={false}
        animationSpeed="normal"
        onPeekLastTrick={() => {}}
      />,
    );

    // Same DOM node stays mounted (no remount -> no flip-animation replay) and no face markup remains
    const firstCardAfter = screen.getByTestId('played-card-0');
    expect(firstCardAfter.firstElementChild).toBe(firstCardBody);
    expect(firstCardAfter.textContent).toBe('');
  });

  it('GameTable shows last trick as a small inline indicator without replacing current PlayArena cards', async () => {
    const t0 = trick(0, 'S', { suit: 'C', rank: 11 });
    const t1 = trick(1, 'W', { suit: 'H', rank: 6 });
    const liveLead = { seat: 'W' as Seat, card: { suit: 'S' as const, rank: 10 as const } };
    const { rerender } = render(
      <GameTable
        view={makeBaseView({ completedTricks: [t0, t1], completedTricksCount: 2, lastTrick: t1 })}
        seats={SEATS_FIXTURE}
        prefs={DEFAULT_UI_PREFERENCES}
        onChangePrefs={() => {}}
        isTrickPaused={true}
      />,
    );

    // Trick 2 is still displayed in the arena, so only trick 1 is turned down
    expect(screen.getByTestId('played-card-0')).toBeTruthy();
    expect(screen.queryByTestId('played-card-1')).toBeNull();

    rerender(
      <GameTable
        view={makeBaseView({
          completedTricks: [t0, t1],
          completedTricksCount: 2,
          lastTrick: t1,
          currentTrick: [liveLead],
        })}
        seats={SEATS_FIXTURE}
        prefs={DEFAULT_UI_PREFERENCES}
        onChangePrefs={() => {}}
        isTrickPaused={false}
      />,
    );
    expect(screen.getByTestId('played-card-1').getAttribute('data-orientation')).toBe('horizontal');

    // The top-bar Last Trick button is gone; clicking the latest card shows a compact inline indicator
    expect(screen.queryByRole('button', { name: 'Last trick' })).toBeNull();
    const peekBtn = screen.getByTestId('peek-last-trick-btn');
    fireEvent.click(peekBtn);
    expect(screen.queryByTestId('last-trick-popover')).toBeNull();
    expect(screen.queryByRole('dialog')).toBeNull();

    const indicator = screen.getByTestId('last-trick-indicator');
    expect(indicator.getAttribute('data-layout')).toBe('mini-compass');
    expect(indicator.textContent).toContain('Last #2');
    // Spatial compass slots match viewerSeat="S": N on top, W on left, E on right, S on bottom
    expect(indicator.querySelector('[data-mini-slot="top"]')?.getAttribute('data-seat')).toBe('N');
    expect(indicator.querySelector('[data-mini-slot="left"]')?.getAttribute('data-seat')).toBe('W');
    expect(indicator.querySelector('[data-mini-slot="right"]')?.getAttribute('data-seat')).toBe('E');
    expect(indicator.querySelector('[data-mini-slot="bottom"]')?.getAttribute('data-seat')).toBe('S');
    expect(indicator.querySelector('[data-mini-slot="left"]')?.getAttribute('data-winner')).toBe('true');
    expect(peekBtn.getAttribute('aria-pressed')).toBe('true');
    // Anchored directly above the clicked card inside played-cards-row with downward caret
    expect(screen.getByTestId('played-cards-row').contains(indicator)).toBe(true);
    expect(screen.getByTestId('last-trick-caret')).toBeTruthy();

    // Us/Them trick counter sits alongside the bottom viewer badge & played-cards row (not in the top header)
    const meter = screen.getByTestId('contract-progress-meter');
    expect(meter.closest('header')).toBeNull();
    expect(meter.parentElement?.contains(screen.getByTestId('played-cards-row'))).toBe(true);

    // Current live card in PlayArena stays visible and untouched, and the middle arena does not scroll
    const arena = screen.getByTestId('play-arena');
    expect(arena.querySelector('[data-card="S-10"]')).toBeTruthy();
    expect(arena.parentElement?.className ?? '').not.toContain('overflow-y-auto');

    // Clicking the dismiss button closes the indicator
    fireEvent.click(screen.getByTestId('dismiss-last-trick-btn'));
    await waitFor(() => {
      expect(screen.queryByTestId('last-trick-indicator')).toBeNull();
    });

    // Clicking the latest card again shows it, and Escape dismisses
    fireEvent.click(peekBtn);
    expect(screen.getByTestId('last-trick-indicator')).toBeTruthy();
    fireEvent.keyDown(window, { key: 'Escape' });
    await waitFor(() => {
      expect(screen.queryByTestId('last-trick-indicator')).toBeNull();
    });
  });

  it('is hidden for spectators and during the auction', () => {
    const { rerender } = render(
      <GameTable
        view={makeBaseView({ viewerSeat: null, yourHand: [] })}
        seats={SEATS_FIXTURE}
        prefs={DEFAULT_UI_PREFERENCES}
        onChangePrefs={() => {}}
      />,
    );
    expect(screen.queryByTestId('played-cards-row')).toBeNull();

    rerender(
      <GameTable
        view={makeBaseView({ phase: 'bidding', contract: null, legalBids: ['P'] })}
        seats={SEATS_FIXTURE}
        prefs={DEFAULT_UI_PREFERENCES}
        onChangePrefs={() => {}}
      />,
    );
    expect(screen.queryByTestId('played-cards-row')).toBeNull();
  });
});

describe('AuctionHistoryPopover', () => {
  it('renders dealer, final contract, and N/E/S/W auction grid and closes on Escape', () => {
    const onClose = vi.fn();
    const auction: BidEntry[] = [
      { seat: 'E', bid: '1H' },
      { seat: 'S', bid: '1S' },
      { seat: 'W', bid: 'X' },
      { seat: 'N', bid: 'P' },
      { seat: 'E', bid: 'P' },
      { seat: 'S', bid: 'P' },
    ];

    render(
      <AuctionHistoryPopover
        open
        auction={auction}
        dealer="E"
        contract={{ level: 1, strain: 'S', declarer: 'S', doubled: 'X', vulnerable: true }}
        seats={SEATS_FIXTURE}
        fourColorDeck={false}
        onClose={onClose}
      />,
    );

    expect(screen.getByTestId('auction-history-popover')).toBeTruthy();
    expect(screen.getByTestId('auction-final-contract').textContent).toContain('South');
    expect(screen.getByTestId('auction-final-contract').textContent).toContain('Vul');
    expect(screen.getByTestId('auction-grid').textContent).toContain('Pass');
    expect(screen.getByTestId('auction-grid').textContent).toContain('X');

    fireEvent.keyDown(document, { key: 'Escape' });
    expect(onClose).toHaveBeenCalledTimes(1);
  });
});

describe('GameTable keyboard shortcuts, action pills, and session history', () => {
  it('handles Space/L/A shortcuts, bidding shortcuts, action pills, and HandHistoryDrawer', async () => {
    const onSkipTrickPause = vi.fn();
    const onMakeBid = vi.fn();
    const onClaimTricks = vi.fn();

    const historyEntry: HandHistoryEntry = {
      id: 'deal-1',
      dealNumber: 1,
      seed: 100,
      mode: 'bidding',
      level: 5,
      dealer: 'S',
      auction: [{ seat: 'S', bid: '1S' }, { seat: 'W', bid: 'P' }, { seat: 'N', bid: 'P' }, { seat: 'E', bid: 'P' }],
      score: {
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
      },
      allHands: {
        N: [{ suit: 'S', rank: 14 }],
        E: [{ suit: 'S', rank: 10 }],
        S: [{ suit: 'S', rank: 13 }],
        W: [{ suit: 'S', rank: 5 }],
      },
      completedTricks: [],
    };

    const { rerender } = render(
      <GameTable
        view={makeBaseView({ canClaimRemaining: true })}
        seats={SEATS_FIXTURE}
        prefs={DEFAULT_UI_PREFERENCES}
        onChangePrefs={() => {}}
        onSkipTrickPause={onSkipTrickPause}
        isTrickPaused={true}
        onClaimTricks={onClaimTricks}
        sessionScore={{ ns: 110, ew: 0, handsPlayed: 1 }}
        handHistory={[historyEntry]}
      />,
    );

    // Claim Remaining works; Undo Trick and Coach/Hint buttons are removed
    fireEvent.click(screen.getByTestId('claim-tricks-btn'));
    expect(onClaimTricks).toHaveBeenCalledTimes(1);
    expect(screen.queryByTestId('undo-trick-btn')).toBeNull();
    expect(screen.queryByTestId('hint-btn')).toBeNull();

    // Space skips trick pause
    fireEvent.keyDown(window, { key: ' ' });
    expect(onSkipTrickPause).toHaveBeenCalledTimes(1);

    // L toggles compact inline Last Trick indicator without opening a modal
    fireEvent.keyDown(window, { key: 'l' });
    expect(screen.getByTestId('last-trick-indicator')).toBeTruthy();
    expect(screen.queryByTestId('last-trick-popover')).toBeNull();
    fireEvent.keyDown(window, { key: 'l' });
    await waitFor(() => {
      expect(screen.queryByTestId('last-trick-indicator')).toBeNull();
    });

    // A opens Auction History and A again closes it
    fireEvent.keyDown(window, { key: 'a' });
    expect(screen.getByTestId('auction-history-popover')).toBeTruthy();
    fireEvent.keyDown(window, { key: 'a' });
    await waitFor(() => {
      expect(screen.queryByTestId('auction-history-popover')).toBeNull();
    });

    // Session score pill opens HandHistoryDrawer
    fireEvent.click(screen.getByTestId('session-score-pill'));
    expect(screen.getByTestId('hand-history-drawer')).toBeTruthy();
    expect(screen.getByTestId('history-entry-deal-1')).toBeTruthy();
    fireEvent.keyDown(document, { key: 'Escape' });
    await waitFor(() => {
      expect(screen.queryByTestId('hand-history-drawer')).toBeNull();
    });

    // Switch to bidding phase: 2 then S bids 2S, P passes
    rerender(
      <GameTable
        view={makeBaseView({
          phase: 'bidding',
          contract: null,
          auction: [],
          highestBid: null,
          legalBids: ['P', '1C', '1D', '1H', '1S', '1NT', '2C', '2D', '2H', '2S', '2NT'],
          canAct: true,
        })}
        seats={SEATS_FIXTURE}
        prefs={DEFAULT_UI_PREFERENCES}
        onChangePrefs={() => {}}
        onMakeBid={onMakeBid}
      />,
    );

    fireEvent.keyDown(window, { key: '2' });
    fireEvent.keyDown(window, { key: 's' });
    expect(onMakeBid).toHaveBeenCalledWith('2S');

    fireEvent.keyDown(window, { key: 'p' });
    expect(onMakeBid).toHaveBeenCalledWith('P');
  });

  it('keeps headerExtra visible on mobile (no hidden md:flex), renders new Settings switches, supports DummyPanel tap-to-confirm, and keeps sound.ts safe in jsdom', () => {
    const onChangePrefs = vi.fn();
    render(
      <TopBarHud
        view={makeBaseView()}
        prefs={DEFAULT_UI_PREFERENCES}
        onChangePrefs={onChangePrefs}
        headerExtra={<span data-testid="custom-extra">Lvl 4</span>}
      />,
    );

    const extraSlot = screen.getByTestId('header-extra-slot');
    expect(extraSlot.className).not.toContain('hidden');
    expect(screen.getByTestId('custom-extra')).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: 'Table settings' }));
    fireEvent.click(screen.getByRole('switch', { name: /Tap to Confirm/i }));
    expect(onChangePrefs).toHaveBeenCalledWith({ tapToConfirm: true });
    fireEvent.click(screen.getByRole('switch', { name: /Auto-Play Singletons/i }));
    expect(onChangePrefs).toHaveBeenCalledWith({ autoPlaySingletons: true });
    fireEvent.click(screen.getByRole('switch', { name: /Sound/i }));
    expect(onChangePrefs).toHaveBeenCalledWith({ soundEnabled: false });

    cleanup();

    // DummyPanel vertical suit columns + tap-to-confirm
    const onDummyPlay = vi.fn();
    const dummyCards: Card[] = [
      { suit: 'S', rank: 14 },
      { suit: 'S', rank: 13 },
      { suit: 'H', rank: 12 },
    ];
    render(
      <DummyPanel
        seat="N"
        seatInfo={SEATS_FIXTURE.N}
        cardCount={3}
        dummyHand={dummyCards}
        dummyRevealed
        isDummySeat
        isDeclarerSeat={false}
        isDealer={false}
        isActiveTurn
        canPlayFromDummy
        legalCards={dummyCards}
        trumpSuit="S"
        fourColorDeck={false}
        tapToConfirm
        onPlayCard={onDummyPlay}
      />,
    );
    expect(screen.getByTestId('dummy-panel').querySelector('[data-dummy-layout="vertical-columns"]')).toBeTruthy();
    expect(screen.getByTestId('dummy-suit-col-S').className).toContain('flex-col');
    expect(screen.getByTestId('dummy-suit-col-H').className).toContain('flex-col');
    const dummyAce = screen.getByRole('button', { name: 'Ace of Spades (playable)' });
    // Interactive dummy buttons must anchor their top index to the top edge (not vertically centered)
    expect(dummyAce.className).toContain('justify-start');
    fireEvent.click(dummyAce);
    expect(onDummyPlay).not.toHaveBeenCalled();
    expect(screen.getByTestId('dummy-tap-to-confirm-cue')).toBeTruthy();
    fireEvent.click(dummyAce);
    expect(onDummyPlay).toHaveBeenCalledWith({ suit: 'S', rank: 14 });

    // Alternating 2-color suit display orders for all 4 trump suits
    expect(getSuitDisplayOrder('S', false)).toEqual(['S', 'H', 'C', 'D']);
    expect(getSuitDisplayOrder('H', false)).toEqual(['H', 'S', 'D', 'C']);
    expect(getSuitDisplayOrder('D', false)).toEqual(['D', 'S', 'H', 'C']);
    expect(getSuitDisplayOrder('C', false)).toEqual(['C', 'H', 'S', 'D']);
    expect(getSuitDisplayOrder('D', true)).toEqual(['D', 'S', 'H', 'C']);

    // Sound helpers safely no-op in jsdom
    expect(() => {
      playCardSound();
      playTrickWinSound();
      playBidSound();
      playAlertSound();
      playTurnPingSound();
    }).not.toThrow();
  });

  it('wires choose_strain keys (S, N), Enter to deal next hand, and ?/Escape ShortcutsModal', async () => {
    const onChooseStrain = vi.fn();
    const onNextHand = vi.fn();

    const { rerender } = render(
      <GameTable
        view={makeBaseView({
          level: 1,
          phase: 'choose_strain',
          contract: null,
          highestBid: { seat: 'S', level: 3, doubled: 'none' },
          canAct: true,
        })}
        seats={SEATS_FIXTURE}
        prefs={DEFAULT_UI_PREFERENCES}
        onChangePrefs={() => {}}
        onChooseStrain={onChooseStrain}
        onNextHand={onNextHand}
      />,
    );

    // Choose strain keyboard shortcuts
    fireEvent.keyDown(window, { key: 's' });
    expect(onChooseStrain).toHaveBeenCalledWith('S');

    fireEvent.keyDown(window, { key: 'N' });
    expect(onChooseStrain).toHaveBeenCalledWith('NT');

    fireEvent.keyDown(window, { key: 'c' });
    expect(onChooseStrain).toHaveBeenCalledWith('C');

    // ? opens ShortcutsModal, ? again closes it
    expect(screen.queryByTestId('shortcuts-modal')).toBeNull();
    fireEvent.keyDown(window, { key: '?' });
    expect(screen.getByTestId('shortcuts-modal')).toBeTruthy();

    // While ShortcutsModal is open, choose_strain shortcuts are suppressed
    onChooseStrain.mockClear();
    fireEvent.keyDown(window, { key: 'h' });
    expect(onChooseStrain).not.toHaveBeenCalled();

    // Pressing ? again toggles it closed
    fireEvent.keyDown(window, { key: '?' });
    await waitFor(() => {
      expect(screen.queryByTestId('shortcuts-modal')).toBeNull();
    });

    // Opening via Settings popover button and closing with Escape
    fireEvent.click(screen.getByRole('button', { name: 'Table settings' }));
    fireEvent.click(screen.getByTestId('open-shortcuts-btn'));
    expect(screen.getByTestId('shortcuts-modal')).toBeTruthy();

    fireEvent.keyDown(document, { key: 'Escape' });
    await waitFor(() => {
      expect(screen.queryByTestId('shortcuts-modal')).toBeNull();
    });

    // Enter during scored phase triggers onNextHand when not targeting a button/input
    const scoredScore: HandScore = {
      contract: { level: 3, strain: 'NT', declarer: 'S', doubled: 'none', vulnerable: false },
      declarerSide: 'NS',
      targetTricks: 9,
      tricksWon: 9,
      made: true,
      overtricks: 0,
      undertricks: 0,
      declarerPoints: 400,
      nsDelta: 400,
      ewDelta: 0,
      breakdown: [{ label: 'Contract tricks (3NT)', points: 400 }],
    };

    rerender(
      <GameTable
        view={makeBaseView({
          phase: 'scored',
          canAct: false,
          score: scoredScore,
        })}
        seats={SEATS_FIXTURE}
        prefs={DEFAULT_UI_PREFERENCES}
        onChangePrefs={() => {}}
        onNextHand={onNextHand}
        canControlDeal={true}
      />,
    );

    // Targeting a button must NOT fire the global Enter shortcut
    const nextBtn = screen.getByRole('button', { name: /Next Hand/i });
    fireEvent.keyDown(nextBtn, { key: 'Enter' });
    expect(onNextHand).not.toHaveBeenCalled();

    // Pressing Enter outside interactive controls triggers onNextHand
    fireEvent.keyDown(document.body, { key: 'Enter' });
    expect(onNextHand).toHaveBeenCalledTimes(1);

    // Spectators (canControlDeal=false) cannot trigger onNextHand via Enter
    onNextHand.mockClear();
    rerender(
      <GameTable
        view={makeBaseView({
          phase: 'scored',
          canAct: false,
          score: scoredScore,
        })}
        seats={SEATS_FIXTURE}
        prefs={DEFAULT_UI_PREFERENCES}
        onChangePrefs={() => {}}
        onNextHand={onNextHand}
        canControlDeal={false}
      />,
    );
    fireEvent.keyDown(document.body, { key: 'Enter' });
    expect(onNextHand).not.toHaveBeenCalled();
  });

  it('plays turn ping in multiplayer on canAct false -> true transition on the same deal, and dismisses popovers on pointerdown', () => {
    const pingSpy = vi.spyOn(soundUtils, 'playTurnPingSound').mockImplementation(() => {});

    try {
      const { rerender } = render(
        <GameTable
          view={makeBaseView({ canAct: true, dealNumber: 1, seed: 500 })}
          seats={SEATS_FIXTURE}
          prefs={{ ...DEFAULT_UI_PREFERENCES, soundEnabled: true }}
          onChangePrefs={() => {}}
          showChat={true}
        />,
      );

      // Should not play on initial mount
      expect(pingSpy).not.toHaveBeenCalled();

      // Control leaves viewer
      rerender(
        <GameTable
          view={makeBaseView({ canAct: false, dealNumber: 1, seed: 500 })}
          seats={SEATS_FIXTURE}
          prefs={{ ...DEFAULT_UI_PREFERENCES, soundEnabled: true }}
          onChangePrefs={() => {}}
          showChat={true}
        />,
      );
      expect(pingSpy).not.toHaveBeenCalled();

      // Control returns to viewer on the same deal -> plays ping!
      rerender(
        <GameTable
          view={makeBaseView({ canAct: true, dealNumber: 1, seed: 500 })}
          seats={SEATS_FIXTURE}
          prefs={{ ...DEFAULT_UI_PREFERENCES, soundEnabled: true }}
          onChangePrefs={() => {}}
          showChat={true}
        />,
      );
      expect(pingSpy).toHaveBeenCalledTimes(1);

      // Transition on a new deal does not play ping
      rerender(
        <GameTable
          view={makeBaseView({ canAct: false, dealNumber: 1, seed: 500 })}
          seats={SEATS_FIXTURE}
          prefs={{ ...DEFAULT_UI_PREFERENCES, soundEnabled: true }}
          onChangePrefs={() => {}}
          showChat={true}
        />,
      );
      rerender(
        <GameTable
          view={makeBaseView({ canAct: true, dealNumber: 2, seed: 501 })}
          seats={SEATS_FIXTURE}
          prefs={{ ...DEFAULT_UI_PREFERENCES, soundEnabled: true }}
          onChangePrefs={() => {}}
          showChat={true}
        />,
      );
      expect(pingSpy).toHaveBeenCalledTimes(1);

      // Settings popover closes on outside pointerdown
      fireEvent.click(screen.getByRole('button', { name: 'Table settings' }));
      expect(screen.getByTestId('settings-popover')).toBeTruthy();
      fireEvent.pointerDown(document.body);
      expect(screen.queryByTestId('settings-popover')).toBeNull();
    } finally {
      pingSpy.mockRestore();
    }
  });

  it('waits for suspended AudioContext.resume() before scheduling sound playback', async () => {
    const startMock = vi.fn();
    const stopMock = vi.fn();
    let resolveResume!: () => void;
    const resumePromise = new Promise<void>((resolve) => {
      resolveResume = resolve;
    });

    const fakeCtx = {
      state: 'suspended' as AudioContextState,
      currentTime: 0.5,
      destination: {},
      resume: vi.fn(() => {
        fakeCtx.state = 'running';
        return resumePromise;
      }),
      createOscillator: vi.fn(() => ({
        type: 'sine',
        frequency: {
          setValueAtTime: vi.fn(),
          exponentialRampToValueAtTime: vi.fn(),
          linearRampToValueAtTime: vi.fn(),
        },
        connect: vi.fn(),
        start: startMock,
        stop: stopMock,
      })),
      createGain: vi.fn(() => ({
        gain: {
          setValueAtTime: vi.fn(),
          linearRampToValueAtTime: vi.fn(),
          exponentialRampToValueAtTime: vi.fn(),
        },
        connect: vi.fn(),
      })),
    };

    const originalAudioContext = window.AudioContext;
    vi.resetModules();
    Object.defineProperty(window, 'AudioContext', {
      configurable: true,
      writable: true,
      value: vi.fn(() => fakeCtx),
    });

    try {
      const freshSound = await import('../../utils/sound');
      freshSound.playTurnPingSound();

      // Must wait for resume() before scheduling oscillator playback
      expect(fakeCtx.resume).toHaveBeenCalledTimes(1);
      expect(startMock).not.toHaveBeenCalled();

      resolveResume();
      await waitFor(() => {
        expect(startMock).toHaveBeenCalledTimes(1);
        expect(stopMock).toHaveBeenCalledTimes(1);
      });
    } finally {
      Object.defineProperty(window, 'AudioContext', {
        configurable: true,
        writable: true,
        value: originalAudioContext,
      });
      vi.resetModules();
    }
  });

  it('does not create AudioContext before a user gesture when userActivation is inactive, and unlocks after pointerdown', async () => {
    const startMock = vi.fn();
    const stopMock = vi.fn();
    const fakeCtx = {
      state: 'running' as AudioContextState,
      currentTime: 0.25,
      destination: {},
      resume: vi.fn(),
      createOscillator: vi.fn(() => ({
        type: 'sine',
        frequency: {
          setValueAtTime: vi.fn(),
          exponentialRampToValueAtTime: vi.fn(),
          linearRampToValueAtTime: vi.fn(),
        },
        connect: vi.fn(),
        start: startMock,
        stop: stopMock,
      })),
      createGain: vi.fn(() => ({
        gain: {
          setValueAtTime: vi.fn(),
          linearRampToValueAtTime: vi.fn(),
          exponentialRampToValueAtTime: vi.fn(),
        },
        connect: vi.fn(),
      })),
    };

    const audioCtor = vi.fn(() => fakeCtx);
    const originalAudioContext = window.AudioContext;
    const originalUserActivation = Object.getOwnPropertyDescriptor(
      navigator,
      'userActivation',
    );
    vi.resetModules();
    Object.defineProperty(window, 'AudioContext', {
      configurable: true,
      writable: true,
      value: audioCtor,
    });
    Object.defineProperty(navigator, 'userActivation', {
      configurable: true,
      value: { hasBeenActive: false, isActive: false },
    });

    try {
      const freshSound = await import('../../utils/sound');
      freshSound.playBidSound();
      expect(audioCtor).not.toHaveBeenCalled();
      expect(startMock).not.toHaveBeenCalled();

      // First user gesture unlocks AudioContext creation & playback
      fireEvent.pointerDown(window);
      freshSound.playBidSound();
      expect(audioCtor).toHaveBeenCalledTimes(1);
      expect(startMock).toHaveBeenCalledTimes(1);
      expect(stopMock).toHaveBeenCalledTimes(1);
    } finally {
      Object.defineProperty(window, 'AudioContext', {
        configurable: true,
        writable: true,
        value: originalAudioContext,
      });
      if (originalUserActivation) {
        Object.defineProperty(navigator, 'userActivation', originalUserActivation);
      } else {
        delete (navigator as { userActivation?: unknown }).userActivation;
      }
      vi.resetModules();
    }
  });

  it('TableChatDrawer uses accurate chat status copy without assuming table visibility', () => {
    const { rerender } = render(
      <TableChatDrawer
        open
        messages={[]}
        allowFreeChat={true}
        onClose={() => {}}
        onSendChat={() => {}}
      />,
    );

    const drawer = screen.getByTestId('table-chat-drawer');
    expect(drawer.textContent).toContain('Quick phrases & free chat');
    expect(drawer.textContent).not.toContain('Private table');
    expect(drawer.textContent).not.toContain('Public table');
    expect(drawer.textContent).not.toContain('public tables');

    rerender(
      <TableChatDrawer
        open
        messages={[]}
        allowFreeChat={false}
        onClose={() => {}}
        onSendChat={() => {}}
      />,
    );

    const lockedDrawer = screen.getByTestId('table-chat-drawer');
    expect(lockedDrawer.textContent).toContain('Quick phrases only');
    expect(lockedDrawer.textContent).toContain('Free-text chat is disabled by the host.');
    expect(lockedDrawer.textContent).not.toContain('Private table');
    expect(lockedDrawer.textContent).not.toContain('Public table');
    expect(lockedDrawer.textContent).not.toContain('public tables');
  });

  it('TopBarHud restores focus to the Settings toggle button when closing Settings popover with Escape', () => {
    render(
      <TopBarHud
        view={makeBaseView()}
        prefs={DEFAULT_UI_PREFERENCES}
        onChangePrefs={() => {}}
      />,
    );

    const settingsBtn = screen.getByRole('button', { name: 'Table settings' });
    fireEvent.click(settingsBtn);
    expect(screen.getByTestId('settings-popover')).toBeTruthy();

    // Move focus inside the popover before dismissing with Escape
    const fourColorSwitch = screen.getByRole('switch', { name: /4-Color Deck/i });
    fourColorSwitch.focus();
    expect(document.activeElement).toBe(fourColorSwitch);

    fireEvent.keyDown(document, { key: 'Escape' });
    expect(screen.queryByTestId('settings-popover')).toBeNull();
    expect(document.activeElement).toBe(settingsBtn);
  });

  it('TutorialCoach avoids occluding Dummy on mobile and HandFan on desktop, and supports collapse/expand everywhere', () => {
    const firstStep = TUTORIAL_LESSONS[0]!.steps[0]!;
    const { rerender } = render(
      <TutorialCoach
        lessonIndex={0}
        stepIndex={0}
        status="prompt"
        onSelectLesson={() => {}}
        onNext={() => {}}
        onRestartCourse={() => {}}
        onFinishToSolo={() => {}}
      />,
    );

    // Lesson 1 has open Dummy cards -> mobile anchors below Dummy; desktop anchors top-right (above HandFan)
    const coachWrapper = screen.getByTestId('tutorial-coach');
    expect(coachWrapper.getAttribute('data-mobile-anchor')).toBe('below-dummy');
    expect(coachWrapper.className).toContain('top-[13.25rem]');
    expect(coachWrapper.className).toContain('bottom-auto');
    expect(coachWrapper.className).toContain('sm:top-[4.25rem]');
    expect(coachWrapper.className).toContain('sm:right-4');
    expect(coachWrapper.className).toContain('sm:bottom-auto');
    expect(coachWrapper.className).not.toContain('sm:bottom-5');

    // Collapse/expand toggle is available on both mobile and desktop (not sm:hidden)
    const toggleBtn = screen.getByTestId('tutorial-coach-toggle');
    expect(toggleBtn.className).not.toContain('sm:hidden');
    expect(toggleBtn.getAttribute('aria-expanded')).toBe('true');
    expect(screen.getByText(firstStep.instruction)).toBeTruthy();

    // Collapse
    fireEvent.click(toggleBtn);
    expect(toggleBtn.getAttribute('aria-expanded')).toBe('false');
    expect(screen.queryByText(firstStep.instruction)).toBeNull();

    // Expand back
    fireEvent.click(toggleBtn);
    expect(toggleBtn.getAttribute('aria-expanded')).toBe('true');
    expect(screen.getByText(firstStep.instruction)).toBeTruthy();

    // Collapsing then receiving step_complete auto-expands so learner sees Continue
    fireEvent.click(toggleBtn);
    expect(toggleBtn.getAttribute('aria-expanded')).toBe('false');
    rerender(
      <TutorialCoach
        lessonIndex={0}
        stepIndex={0}
        status="step_complete"
        onSelectLesson={() => {}}
        onNext={() => {}}
        onRestartCourse={() => {}}
        onFinishToSolo={() => {}}
      />,
    );
    expect(screen.getByTestId('tutorial-coach-toggle').getAttribute('aria-expanded')).toBe('true');
    expect(screen.getByRole('button', { name: /Continue|Next/i })).toBeTruthy();

    // Lesson 3 Step 2 (Dummy's turn) -> anchors at bottom on mobile so playable Dummy cards stay uncovered
    rerender(
      <TutorialCoach
        lessonIndex={2}
        stepIndex={1}
        status="prompt"
        onSelectLesson={() => {}}
        onNext={() => {}}
        onRestartCourse={() => {}}
        onFinishToSolo={() => {}}
      />,
    );
    const dummyTurnWrapper = screen.getByTestId('tutorial-coach');
    expect(dummyTurnWrapper.getAttribute('data-mobile-anchor')).toBe('bottom');
    expect(dummyTurnWrapper.className).toContain('bottom-3');
    expect(dummyTurnWrapper.className).toContain('top-auto');

    // Lesson 5 (bidding, no open Dummy) -> anchors below TopBarHud on mobile and top-right on desktop
    rerender(
      <TutorialCoach
        lessonIndex={4}
        stepIndex={0}
        status="prompt"
        onSelectLesson={() => {}}
        onNext={() => {}}
        onRestartCourse={() => {}}
        onFinishToSolo={() => {}}
      />,
    );
    const biddingWrapper = screen.getByTestId('tutorial-coach');
    expect(biddingWrapper.getAttribute('data-mobile-anchor')).toBe('top');
    expect(biddingWrapper.className).toContain('top-[6.25rem]');
    expect(biddingWrapper.className).toContain('sm:top-[4.25rem]');
  });

  it('StrainPicker renders NT label once without duplicating NT on the No Trump button', () => {
    const onChooseStrain = vi.fn();
    render(
      <StrainPicker
        highestBid={{ seat: 'S', level: 2, doubled: 'none' }}
        currentTurn="S"
        canAct
        yourHand={[
          { suit: 'S', rank: 14 },
          { suit: 'S', rank: 13 },
          { suit: 'H', rank: 12 },
          { suit: 'D', rank: 10 },
        ]}
        seats={SEATS_FIXTURE}
        fourColorDeck={false}
        onChooseStrain={onChooseStrain}
      />,
    );

    const ntBtn = screen.getByRole('button', { name: 'Choose No Trump' });
    expect(ntBtn.textContent?.trim()).toBe('NT');
    const spadesBtn = screen.getByRole('button', { name: 'Choose Spades' });
    expect(spadesBtn.textContent?.trim()).toBe('2');

    fireEvent.click(ntBtn);
    expect(onChooseStrain).toHaveBeenCalledWith('NT');
  });

  it('GameTable plays Trick 13 win sound and avoids remounting PlayedCardsRow when seed transitions null -> integer at scored', () => {
    const trickWinSpy = vi
      .spyOn(soundUtils, 'playTrickWinSound')
      .mockImplementation(() => {});

    const makeCompletedTrick = (index: number) => ({
      index,
      leader: 'W' as Seat,
      winner: 'S' as Seat,
      plays: [
        { seat: 'W' as Seat, card: { suit: 'C' as const, rank: 2 as const } },
        { seat: 'N' as Seat, card: { suit: 'C' as const, rank: 3 as const } },
        { seat: 'E' as Seat, card: { suit: 'C' as const, rank: 4 as const } },
        { seat: 'S' as Seat, card: { suit: 'C' as const, rank: 14 as const } },
      ],
    });

    const first12Tricks = Array.from({ length: 12 }, (_, idx) => makeCompletedTrick(idx));
    const all13Tricks = [...first12Tricks, makeCompletedTrick(12)];
    const finalScore: HandScore = {
      contract: { level: 4, strain: 'S', declarer: 'S', doubled: 'none', vulnerable: false },
      declarerSide: 'NS',
      targetTricks: 10,
      tricksWon: 13,
      made: true,
      overtricks: 3,
      undertricks: 0,
      declarerPoints: 510,
      nsDelta: 510,
      ewDelta: 0,
      breakdown: [{ label: 'Contract made (+3)', points: 510 }],
    };

    try {
      const { rerender } = render(
        <GameTable
          view={makeBaseView({
            dealNumber: 5,
            seed: null,
            phase: 'playing',
            completedTricksCount: 12,
            completedTricks: first12Tricks,
            lastTrick: first12Tricks[11]!,
            nsTricks: 12,
            ewTricks: 0,
          })}
          seats={SEATS_FIXTURE}
          prefs={{ ...DEFAULT_UI_PREFERENCES, soundEnabled: true }}
          onChangePrefs={() => {}}
        />,
      );

      expect(trickWinSpy).not.toHaveBeenCalled();
      const firstPlayedCardNode = screen.getByTestId('played-card-0').firstElementChild;
      expect(firstPlayedCardNode).toBeTruthy();

      // Trick 13 finishes: phase -> scored and seed unmasks from null -> 987654
      rerender(
        <GameTable
          view={makeBaseView({
            dealNumber: 5,
            seed: 987654,
            phase: 'scored',
            canAct: false,
            completedTricksCount: 13,
            completedTricks: all13Tricks,
            lastTrick: all13Tricks[12]!,
            nsTricks: 13,
            ewTricks: 0,
            score: finalScore,
          })}
          seats={SEATS_FIXTURE}
          prefs={{ ...DEFAULT_UI_PREFERENCES, soundEnabled: true }}
          onChangePrefs={() => {}}
        />,
      );

      expect(trickWinSpy).toHaveBeenCalledTimes(1);
      // PlayedCardsRow stays mounted (same DOM node) across seed unmasking
      expect(screen.getByTestId('played-card-0').firstElementChild).toBe(
        firstPlayedCardNode,
      );
    } finally {
      trickWinSpy.mockRestore();
    }
  });

  it('RoomLobbyPage marks connection status dots with role=img and displays Offline badges for disconnected players', () => {
    const roomFixture: RoomSnapshot = {
      code: 'K7MX9P',
      visibility: 'private',
      mode: 'bidding',
      level: 5,
      status: 'waiting',
      hostId: 'p1',
      seatsLocked: false,
      allowFreeChat: true,
      yourPlayerId: 'p1',
      yourSeat: 'S',
      createdAt: Date.now(),
      seats: {
        N: { seat: 'N', type: 'human', playerId: 'p2', nickname: 'Alex', connected: false },
        E: { seat: 'E', type: 'bot', playerId: null, nickname: 'East Bot', connected: true },
        S: { seat: 'S', type: 'human', playerId: 'p1', nickname: 'Sam', connected: true },
        W: { seat: 'W', type: 'open', playerId: null, nickname: null, connected: false },
      },
      members: [
        { playerId: 'p1', nickname: 'Sam', seat: 'S', connected: true, isHost: true },
        { playerId: 'p2', nickname: 'Alex', seat: 'N', connected: false, isHost: false },
      ],
    };

    render(
      <RoomLobbyPage
        room={roomFixture}
        connectionStatus="connected"
        errorToast={null}
        onLeave={() => {}}
      />,
    );

    const connectedDots = screen.getAllByRole('img', { name: 'Connected' });
    const disconnectedDots = screen.getAllByRole('img', { name: 'Disconnected' });
    expect(connectedDots.length).toBe(2);
    expect(disconnectedDots.length).toBe(2);

    expect(screen.getByTestId('seat-offline-N').textContent).toBe('Offline');
    expect(screen.queryByTestId('seat-offline-S')).toBeNull();
    expect(screen.getByTestId('member-offline-p2').textContent).toBe('Offline');
    expect(screen.queryByTestId('member-offline-p1')).toBeNull();
  });

  it('GameTable renders opponent dummy cards in BBO-style upright horizontal suit rows', () => {
    const oppDummyCards: Card[] = [
      { suit: 'H', rank: 14 },
      { suit: 'H', rank: 13 },
      { suit: 'S', rank: 12 },
      { suit: 'C', rank: 10 },
      { suit: 'D', rank: 7 },
    ];

    // 1. East declares 4H -> West (left seat) is Dummy, hidden before opening lead
    const { rerender } = render(
      <GameTable
        view={makeBaseView({
          viewerSeat: 'S',
          contract: { level: 4, strain: 'H', declarer: 'E', doubled: 'none', vulnerable: false },
          dummySeat: 'W',
          dummyHand: null,
          dummyRevealed: false,
          currentTurn: 'S',
        })}
        seats={SEATS_FIXTURE}
        prefs={DEFAULT_UI_PREFERENCES}
        onChangePrefs={() => {}}
      />,
    );
    expect(screen.queryByTestId('side-dummy-panel-left')).toBeNull();
    expect(screen.queryByTestId('side-dummy-panel-right')).toBeNull();
    expect(screen.queryByTestId('side-dummy-panel-mobile')).toBeNull();

    // 2. After opening lead, West (left) Dummy renders 4 upright horizontal rows (trump H on top, left-aligned)
    rerender(
      <GameTable
        view={makeBaseView({
          viewerSeat: 'S',
          contract: { level: 4, strain: 'H', declarer: 'E', doubled: 'none', vulnerable: false },
          dummySeat: 'W',
          dummyHand: oppDummyCards,
          dummyRevealed: true,
          currentTurn: 'W',
        })}
        seats={SEATS_FIXTURE}
        prefs={DEFAULT_UI_PREFERENCES}
        onChangePrefs={() => {}}
      />,
    );
    const leftDummy = screen.getByTestId('side-dummy-panel-left');
    expect(leftDummy.getAttribute('data-side-dummy-seat')).toBe('W');
    expect(leftDummy.getAttribute('data-side-dummy-layout')).toBe('horizontal-rows');
    expect(leftDummy.className).toContain('items-start');
    const leftRows = Array.from(leftDummy.querySelectorAll('[data-side-dummy-suit-row]'));
    expect(leftRows.map((el) => el.getAttribute('data-side-dummy-suit-row'))).toEqual([
      'H',
      'S',
      'D',
      'C',
    ]);
    expect(leftRows[0]!.className).toContain('flex-row');
    expect(leftDummy.querySelector('[data-card="H-14"]')).toBeTruthy();
    expect(leftDummy.querySelector('[data-testid="trump-dot"]')).toBeNull();
    expect(leftDummy.querySelector('[data-card="S-12"]')).toBeTruthy();
    expect(leftDummy.querySelector('[data-card="C-10"]')).toBeTruthy();
    expect(screen.getByTestId('side-dummy-panel-mobile').querySelector('[data-card="H-14"]')).toBeTruthy();
    expect(screen.queryByTestId('side-dummy-panel-right')).toBeNull();

    // 3. West declares 4H -> East (right) Dummy renders 4 upright horizontal rows (trump H on top, right-aligned)
    rerender(
      <GameTable
        view={makeBaseView({
          viewerSeat: 'S',
          contract: { level: 4, strain: 'H', declarer: 'W', doubled: 'none', vulnerable: false },
          dummySeat: 'E',
          dummyHand: oppDummyCards,
          dummyRevealed: true,
          currentTurn: 'E',
        })}
        seats={SEATS_FIXTURE}
        prefs={DEFAULT_UI_PREFERENCES}
        onChangePrefs={() => {}}
      />,
    );
    const rightDummy = screen.getByTestId('side-dummy-panel-right');
    expect(rightDummy.getAttribute('data-side-dummy-seat')).toBe('E');
    expect(rightDummy.getAttribute('data-side-dummy-layout')).toBe('horizontal-rows');
    expect(rightDummy.className).toContain('items-end');
    const rightRows = Array.from(rightDummy.querySelectorAll('[data-side-dummy-suit-row]'));
    expect(rightRows.map((el) => el.getAttribute('data-side-dummy-suit-row'))).toEqual([
      'H',
      'S',
      'D',
      'C',
    ]);
    expect(rightRows[0]!.className).toContain('flex-row');
    expect(rightDummy.querySelector('[data-card="H-14"]')).toBeTruthy();
    expect(rightDummy.querySelector('[data-card="D-7"]')).toBeTruthy();
    expect(screen.queryByTestId('side-dummy-panel-left')).toBeNull();
  });

  it('renders Level 1 live vertical side counters and Level 2 static horizontal pills, plus Solo-only Help Advice vs Multiplayer Rules-only', () => {
    const level1View = makeBaseView({
      level: 1,
      mode: 'bidding',
      phase: 'playing',
      factSheets: {
        N: {
          suits: { S: 4, H: 3, D: 3, C: 3 },
          remainingSuits: { S: 3, H: 2, D: 2, C: 1 },
          hcp: null,
          visible: true,
          revealedByAction: false,
        },
        E: {
          suits: { S: 3, H: 4, D: 3, C: 3 },
          remainingSuits: { S: 2, H: 0, D: 3, C: 3 },
          hcp: null,
          visible: true,
          revealedByAction: false,
        },
        S: {
          suits: { S: 4, H: 3, D: 3, C: 3 },
          remainingSuits: { S: 2, H: 2, D: 2, C: 2 },
          hcp: null,
          visible: true,
          revealedByAction: false,
        },
        W: {
          suits: { S: 2, H: 3, D: 4, C: 4 },
          remainingSuits: { S: 1, H: 2, D: 3, C: 2 },
          hcp: null,
          visible: true,
          revealedByAction: false,
        },
      },
    });

    const { rerender } = render(
      <GameTable
        view={level1View}
        seats={SEATS_FIXTURE}
        prefs={DEFAULT_UI_PREFERENCES}
        onChangePrefs={() => {}}
      />,
    );

    const openSheets = screen.getAllByTestId('fact-sheet-open');
    const verticalSheets = openSheets.filter(
      (el) => el.getAttribute('data-orientation') === 'vertical',
    );
    expect(verticalSheets).toHaveLength(2);
    expect(
      openSheets.every((el) => el.getAttribute('data-live-counts') === 'true'),
    ).toBe(true);
    // East has 0 remaining Hearts -> void marker rendered
    expect(document.querySelector('[data-suit-void="H"]')).toBeTruthy();

    // Press H in Solo mode -> opens HelpOverlay on Advice without redundant internal tab bar
    fireEvent.keyDown(window, { key: 'h' });
    expect(screen.getByTestId('help-overlay')).toBeTruthy();
    expect(screen.getByTestId('help-advice-panel')).toBeTruthy();
    expect(screen.queryByTestId('help-rules-panel')).toBeNull();
    expect(screen.queryByTestId('help-advice-tab')).toBeNull();
    expect(screen.queryByTestId('help-rules-tab')).toBeNull();
    expect(screen.getByTestId('toggle-coach-btn').getAttribute('aria-expanded')).toBe('true');
    expect(screen.getByTestId('toggle-rules-btn').getAttribute('aria-expanded')).toBe('false');

    // Switch between Rules & Advice via TopBarHud buttons
    fireEvent.click(screen.getByTestId('toggle-rules-btn'));
    expect(screen.getByTestId('help-rules-panel')).toBeTruthy();
    expect(screen.queryByTestId('help-advice-panel')).toBeNull();
    expect(screen.getByTestId('toggle-rules-btn').getAttribute('aria-expanded')).toBe('true');
    expect(screen.getByTestId('toggle-coach-btn').getAttribute('aria-expanded')).toBe('false');

    fireEvent.click(screen.getByTestId('toggle-coach-btn'));
    expect(screen.getByTestId('help-advice-panel')).toBeTruthy();
    expect(screen.queryByTestId('help-rules-panel')).toBeNull();
    expect(screen.getByTestId('toggle-coach-btn').getAttribute('aria-expanded')).toBe('true');

    // Mobile backdrop dismisses the sheet; reopen via top-bar Coach button before switching to Multiplayer
    const backdrop = screen.getByTestId('help-overlay-backdrop');
    expect(backdrop.className).toContain('sm:hidden');
    fireEvent.click(backdrop);
    expect(screen.queryByTestId('help-overlay')).toBeNull();
    fireEvent.click(screen.getByTestId('toggle-coach-btn'));
    expect(screen.getByTestId('help-advice-panel')).toBeTruthy();

    // Switch to Level 2 (static starting counts) + Multiplayer (showChat=true) -> horizontal pills & strictly Rules-only
    rerender(
      <GameTable
        view={{
          ...level1View,
          level: 2,
          factSheets: {
            N: { suits: { S: 4, H: 3, D: 3, C: 3 }, remainingSuits: null, hcp: null, visible: true, revealedByAction: false },
            E: { suits: { S: 3, H: 4, D: 3, C: 3 }, remainingSuits: null, hcp: null, visible: true, revealedByAction: false },
            S: { suits: { S: 4, H: 3, D: 3, C: 3 }, remainingSuits: null, hcp: null, visible: true, revealedByAction: false },
            W: { suits: { S: 2, H: 3, D: 4, C: 4 }, remainingSuits: null, hcp: null, visible: true, revealedByAction: false },
          },
        }}
        seats={SEATS_FIXTURE}
        prefs={DEFAULT_UI_PREFERENCES}
        onChangePrefs={() => {}}
        showChat={true}
      />,
    );

    const lvl2Sheets = screen.getAllByTestId('fact-sheet-open');
    expect(
      lvl2Sheets.every((el) => el.getAttribute('data-orientation') === 'horizontal'),
    ).toBe(true);
    expect(
      lvl2Sheets.every((el) => el.getAttribute('data-live-counts') === 'false'),
    ).toBe(true);
    expect(screen.queryByTestId('toggle-coach-btn')).toBeNull();
    expect(screen.getByTestId('toggle-rules-btn').getAttribute('aria-expanded')).toBe('true');
    expect(screen.queryByTestId('help-advice-tab')).toBeNull();
    expect(screen.queryByTestId('help-rules-tab')).toBeNull();
    expect(screen.queryByTestId('help-advice-panel')).toBeNull();
    expect(document.querySelector('[data-help-kind="advice"]')).toBeNull();
    expect(screen.getByTestId('help-rules-panel')).toBeTruthy();
    expect(document.querySelector('[data-help-kind="rule"]')).toBeTruthy();
  });
});
