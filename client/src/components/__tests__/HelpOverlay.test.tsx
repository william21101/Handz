import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import type {
  Card,
  FactSheetEntry,
  HandScore,
  SanitizedGameView,
  Seat,
  SeatInfo,
  Suit,
} from '@handz/shared';
import { HelpOverlay } from '../table/HelpOverlay';
import {
  CARD_RANK_ORDER,
  getRulesForView,
  getSoloAdviceForView,
  type TeachingHelpContext,
} from '../table/liveHelpEngine';
import { ShortcutsModal } from '../table/ShortcutsModal';
import { TopBarHud } from '../table/TopBarHud';
import { DEFAULT_UI_PREFERENCES } from '../table/tableUtils';
import { TutorialCoach } from '../tutorial/TutorialCoach';
import { TUTORIAL_LESSONS } from '../tutorial/tutorialData';

afterEach(() => {
  cleanup();
});

const SEATS: Record<Seat, SeatInfo> = {
  N: { seat: 'N', type: 'bot', playerId: null, nickname: 'Partner', connected: true },
  E: { seat: 'E', type: 'bot', playerId: null, nickname: 'East Bot', connected: true },
  S: { seat: 'S', type: 'human', playerId: 'me', nickname: 'You', connected: true },
  W: { seat: 'W', type: 'bot', playerId: null, nickname: 'West Bot', connected: true },
};

function card(suit: Suit, rank: Card['rank']): Card {
  return { suit, rank };
}

function makeFactSheet(
  suits: Record<Suit, number>,
  hcp: number | null,
  remainingSuits: Record<Suit, number> | null = null,
): FactSheetEntry {
  return {
    suits,
    remainingSuits,
    hcp,
    visible: true,
    revealedByAction: false,
  };
}

function makeView(overrides: Partial<SanitizedGameView> = {}): SanitizedGameView {
  return {
    viewerSeat: 'S',
    yourHand: [
      card('S', 14),
      card('S', 13),
      card('S', 7),
      card('H', 14),
      card('H', 6),
      card('D', 12),
      card('C', 5),
    ],
    dummySeat: 'N',
    dummyHand: [
      card('S', 12),
      card('S', 4),
      card('H', 9),
      card('D', 14),
      card('C', 10),
    ],
    allHands: null,
    cardCounts: { N: 5, E: 5, S: 7, W: 5 },
    factSheets: {
      N: makeFactSheet({ S: 4, H: 3, D: 3, C: 3 }, null, { S: 2, H: 1, D: 1, C: 1 }),
      E: makeFactSheet({ S: 2, H: 4, D: 3, C: 4 }, null, { S: 1, H: 2, D: 1, C: 1 }),
      S: makeFactSheet({ S: 5, H: 3, D: 3, C: 2 }, null, { S: 3, H: 2, D: 1, C: 1 }),
      W: makeFactSheet({ S: 2, H: 3, D: 4, C: 4 }, null, { S: 1, H: 0, D: 2, C: 2 }),
    },
    factSheetsFlipped: false,
    legalCards: [card('H', 14), card('H', 6)],
    legalBids: [],
    canAct: true,
    canClaimRemaining: false,
    activeControlSeat: 'S',
    contract: { level: 3, strain: 'S', declarer: 'S', doubled: 'none', vulnerable: false },
    auction: [],
    highestBid: null,
    currentTurn: 'S',
    currentTrick: [
      { seat: 'W', card: card('H', 10) },
      { seat: 'N', card: card('H', 4) },
      { seat: 'E', card: card('H', 11) },
    ],
    lastTrick: null,
    completedTricks: [],
    completedTricksCount: 0,
    dummyRevealed: true,
    nsTricks: 0,
    ewTricks: 0,
    score: null,
    mode: 'bidding',
    level: 1,
    vulnerability: 'none',
    phase: 'playing',
    dealer: 'W',
    dealNumber: 1,
    seed: null,
    ...overrides,
  };
}

describe('HelpOverlay & liveHelpEngine', () => {
  it('renders Dark Green Rules including Order of Cards rank strip, Following Suit, Supersuit, and level rules without redundant internal tab bar', () => {
    const view = makeView({ level: 1, phase: 'playing' });
    const { rerender } = render(
      <HelpOverlay
        open
        view={view}
        seats={SEATS}
        fourColorDeck={false}
        allowAdvice
        onClose={() => {}}
      />,
    );

    // Internal segmented tab bar is removed (panel switching is driven via TopBarHud / activeTab prop)
    expect(screen.queryByRole('tablist')).toBeNull();
    expect(screen.queryByTestId('help-advice-tab')).toBeNull();
    expect(screen.queryByTestId('help-rules-tab')).toBeNull();

    // Default panel in Solo is Advice; switch to Rules via activeTab prop
    expect(screen.getByTestId('help-advice-panel')).toBeTruthy();
    rerender(
      <HelpOverlay
        open
        view={view}
        seats={SEATS}
        fourColorDeck={false}
        allowAdvice
        activeTab="rules"
        onClose={() => {}}
      />,
    );
    expect(screen.queryByTestId('help-advice-panel')).toBeNull();

    const ruleCards = screen.getAllByTestId('help-rule-card');
    expect(ruleCards.length).toBeGreaterThanOrEqual(5);
    for (const cardEl of ruleCards) {
      expect(cardEl.getAttribute('data-help-kind')).toBe('rule');
    }

    const panelText = screen.getByTestId('help-rules-panel').textContent ?? '';
    expect(panelText).toContain('Order of Cards');
    expect(panelText).toContain('Following Suit');
    expect(panelText).toContain('Winning a Trick & Supersuit (Trump)');
    expect(panelText).toContain('Controlling Dummy');
    expect(panelText).toContain('Live Suit Counters (Level 1)');
    expect(panelText).toContain('Level 1 — Trick Play & Live Counts');

    const rankStrip = screen.getByTestId('card-rank-strip');
    for (const rank of CARD_RANK_ORDER) {
      expect(rankStrip.textContent).toContain(rank);
    }
    expect(rankStrip.textContent).toContain('A>K>Q>J>10');
  });

  it('tailors getRulesForView across Quick Play, Memory Flip (Level 8), Reveal (Level 9), and Level 10', () => {
    const quickRules = getRulesForView(
      makeView({ mode: 'quick', factSheets: null }),
    );
    expect(quickRules.some((r) => r.title === 'Quick Play Rules')).toBe(true);
    expect(quickRules.some((r) => r.id === 'suit-counters')).toBe(false);

    const level8FlippedRules = getRulesForView(
      makeView({ level: 8, factSheetsFlipped: true }),
    );
    expect(
      level8FlippedRules.find((r) => r.id === 'suit-counters')?.summary,
    ).toContain('flipped face-down');

    const level9Rules = getRulesForView(
      makeView({ level: 9, phase: 'bidding' }),
    );
    expect(level9Rules[0]?.title).toContain('Level 9');
    expect(
      level9Rules.find((r) => r.id === 'suit-counters')?.summary,
    ).toContain('Reveal (R)');

    const level10Rules = getRulesForView(
      makeView({ level: 10, phase: 'bidding', factSheets: null }),
    );
    expect(level10Rules.some((r) => r.id === 'suit-counters')).toBe(false);
    expect(
      level10Rules.find((r) => r.id === 'current-level-rule')?.summary,
    ).toContain('♣ < ♦ < ♥ < ♠ < NT');
  });

  it('renders non-spoiling Solo PlayCoachPanel across playing phases (Level 1 live voids, 2nd hand low, finesses, Why-not & Q&A) and resets cleanly', async () => {
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(async (_url, init) => {
      const body = JSON.parse(String(init?.body ?? '{}')) as {
        candidateCard?: Card;
        question?: string;
      };
      return new Response(
        JSON.stringify({
          analysis: {
            phase: 'playing',
            level: 1,
            canAct: true,
            role: 'declarer',
            activeSeat: 'S',
            trickNumber: 1,
            trickPosition: 4,
            planSummary: {
              contractText: '3♠ by South',
              strain: 'S',
              trumpSuit: 'S',
              role: 'declarer',
              activeSeat: 'S',
              trickNumber: 1,
              trickPosition: 4,
              ourTricks: 0,
              theirTricks: 0,
              goalTricks: 9,
              tricksNeeded: 9,
              remainingTricks: 13,
              opponentsTrumpsOut: 5,
              knownVoids: [{ seat: 'W', suit: 'H' }],
              sureWinners: 4,
              finesseOpportunities: [],
              partnerBidSuit: null,
              partnerFirstLeadSuit: null,
              currentTrickSummary: '4th seat — West led 10♥; East winning with J♥',
            },
            recommendedCard: card('H', 14),
            equivalentCards: [card('H', 14)],
            ruleTag: 'fourth_hand_win_cheaply',
            principleLabel: '4th Hand Cheap Win',
            confidence: 'tactical_rule',
            endgameSummary: null,
            headline: 'Win cheaply in 4th seat — play A♥',
            explanation: 'You play last to this trick, so A♥ wins cleanly.',
            keyPoints: ['In 4th seat, win as cheaply as possible.'],
            alternativeCards: [card('H', 6)],
            forbiddenConcepts: ['HCP'],
            allowedCardsInFacts: ['A♥', '6♥'],
          },
          comparison: body.candidateCard
            ? {
                candidateCard: body.candidateCard,
                recommendedCard: card('H', 14),
                verdict: 'blunder',
                headline: '6♥ gives away a trick you can win',
                explanation: 'Playing 6♥ concedes a trick A♥ wins cleanly.',
              }
            : undefined,
          narration: {
            headline: 'Win cheaply in 4th seat — play A♥',
            explanation: 'Since you play last, A♥ beats East’s J♥ right now.',
            keyPoints: ['Play A♥ in 4th seat to capture the trick.'],
            alternativeNote: body.candidateCard
              ? 'Ducking with 6♥ concedes a trick you can win.'
              : undefined,
            answerToQuestion: body.question
              ? 'Play A♥ because you are last to play in 4th seat.'
              : undefined,
          },
          source: 'gemini_grounded',
          cached: false,
        }),
        { status: 200, headers: { 'content-type': 'application/json' } },
      );
    });

    try {
      // 1. Level 1 playing phase: non-spoiling PlayPlanSummary + live void pill, 0 fetches before click
      const followView = makeView({
        level: 1,
        phase: 'playing',
        legalCards: [card('H', 14), card('H', 6)],
      });
      const { rerender } = render(
        <HelpOverlay
          open
          view={followView}
          seats={SEATS}
          fourColorDeck={false}
          allowAdvice
          onClose={() => {}}
        />,
      );

      expect(screen.queryByTestId('help-advice-tab')).toBeNull();
      expect(screen.queryByTestId('help-rules-tab')).toBeNull();
      expect(screen.queryByTestId('help-rules-panel')).toBeNull();
      expect(screen.getByTestId('play-coach-panel')).toBeTruthy();
      expect(screen.getByTestId('play-plan-summary').textContent).toContain('West void');
      expect(screen.getByTestId('play-coach-analyze-btn')).toBeTruthy();
      expect(screen.queryByTestId('play-coach-recommendation-card')).toBeNull();
      expect(fetchSpy).not.toHaveBeenCalled();

      // Click Analyze My Play -> reveals A♥ and upgrades to Verified Coach
      fireEvent.click(screen.getByTestId('play-coach-analyze-btn'));
      expect(screen.getByTestId('play-coach-recommended-card').textContent).toContain('A');
      await waitFor(() => {
        expect(screen.getByTestId('play-coach-source-badge').textContent).toContain(
          'Verified Coach',
        );
      });

      // Click "Why not 6♥?" chip
      fireEvent.click(screen.getByTestId('play-coach-why-not-H6'));
      await waitFor(() => {
        expect(screen.getByTestId('play-coach-alt-comparison').textContent).toContain(
          'Ducking with 6♥',
        );
      });

      // Ask follow-up question
      fireEvent.change(screen.getByTestId('play-coach-question-input'), {
        target: { value: 'Why play A♥ here?' },
      });
      fireEvent.click(screen.getByTestId('play-coach-question-submit'));
      await waitFor(() => {
        expect(screen.getByTestId('play-coach-qa-answer').textContent).toContain(
          'last to play in 4th seat',
        );
      });

      // 2. Advancing to a new trick resets reveal state cleanly and shows 2nd Hand Low!
      const secondHandView = makeView({
        level: 6,
        phase: 'playing',
        contract: { level: 4, strain: 'H', declarer: 'W', doubled: 'none', vulnerable: false },
        dummySeat: 'E',
        yourHand: [card('S', 13), card('S', 8), card('S', 3), card('C', 4)],
        legalCards: [card('S', 13), card('S', 8), card('S', 3)],
        currentTrick: [{ seat: 'W', card: card('S', 4) }],
        completedTricksCount: 2,
      });
      rerender(
        <HelpOverlay
          open
          view={secondHandView}
          seats={SEATS}
          fourColorDeck={false}
          allowAdvice
          onClose={() => {}}
        />,
      );

      expect(screen.queryByTestId('play-coach-recommendation-card')).toBeNull();
      expect(screen.getByTestId('play-plan-summary').textContent).toContain('2nd Seat');
    } finally {
      fetchSpy.mockRestore();
    }
  });

  it('produces accurate deterministic Solo Advice for bidding, choose_strain, and scored phases', () => {
    // Bidding phase: Level 3 with 14 HCP + Partner 12 HCP = 26 HCP & 9-card Spade fit -> Game!
    const biddingView = makeView({
      level: 3,
      phase: 'bidding',
      contract: null,
      dummySeat: null,
      dummyHand: null,
      dummyRevealed: false,
      currentTrick: [],
      legalCards: [],
      legalBids: ['P', '3', '4', '5', '6', '7'],
      yourHand: [
        card('S', 14), card('S', 13), card('S', 10), card('S', 7), card('S', 4),
        card('H', 14), card('H', 8), card('H', 3),
        card('D', 13), card('D', 9), card('D', 5),
        card('C', 6), card('C', 2),
      ],
      factSheets: {
        N: makeFactSheet({ S: 4, H: 3, D: 3, C: 3 }, 12),
        E: makeFactSheet({ S: 2, H: 3, D: 3, C: 5 }, 7),
        S: makeFactSheet({ S: 5, H: 3, D: 3, C: 2 }, 14),
        W: makeFactSheet({ S: 2, H: 4, D: 4, C: 3 }, 7),
      },
    });
    const biddingAdvice = getSoloAdviceForView(biddingView, SEATS);
    const biddingJoined = biddingAdvice.map((a) => `${a.title} ${a.body}`).join(' ');
    expect(biddingJoined).toContain('14 HCP');
    expect(biddingJoined).toContain('9-card Spades fit');
    expect(biddingJoined).toContain('26 HCP');
    expect(biddingJoined).toContain('Level 4+');

    // Level 9 Reveal reminder
    const level9BidAdvice = getSoloAdviceForView(
      makeView({
        level: 9,
        phase: 'bidding',
        contract: null,
        legalBids: ['P', 'R', '1S', '2H'],
        factSheets: {
          N: { suits: null, hcp: null, visible: false, revealedByAction: false },
          E: { suits: null, hcp: null, visible: false, revealedByAction: false },
          S: { suits: null, hcp: null, visible: false, revealedByAction: false },
          W: { suits: null, hcp: null, visible: false, revealedByAction: false },
        },
      }),
      SEATS,
    );
    expect(level9BidAdvice.some((a) => a.title.includes('Reveal (R)'))).toBe(true);

    // Level 10 Standard American guide reminder
    const level10BidAdvice = getSoloAdviceForView(
      makeView({
        level: 10,
        phase: 'bidding',
        contract: null,
        factSheets: null,
        highestBid: null,
        legalBids: ['P', '1C', '1D', '1H', '1S', '1NT'],
        yourHand: [
          card('S', 14), card('S', 12), card('S', 6),
          card('H', 13), card('H', 11), card('H', 5),
          card('D', 14), card('D', 9), card('D', 4), card('D', 2),
          card('C', 13), card('C', 8), card('C', 3),
        ],
      }),
      SEATS,
    );
    const l10Text = level10BidAdvice.map((a) => `${a.title} ${a.body}`).join(' ');
    expect(l10Text).toContain('1NT = 15–17 balanced');
    expect(l10Text).toContain('1NT opening');

    // Choose Strain: 9-card Heart fit -> Pick Hearts
    const chooseStrainFitAdvice = getSoloAdviceForView(
      makeView({
        level: 3,
        phase: 'choose_strain',
        contract: null,
        highestBid: { seat: 'S', level: 4, doubled: 'none' },
        yourHand: [
          card('S', 9), card('S', 5),
          card('H', 14), card('H', 13), card('H', 11), card('H', 8), card('H', 3),
          card('D', 13), card('D', 7), card('D', 4),
          card('C', 10), card('C', 6), card('C', 2),
        ],
        factSheets: {
          N: makeFactSheet({ S: 3, H: 4, D: 3, C: 3 }, 12),
          E: makeFactSheet({ S: 4, H: 2, D: 4, C: 3 }, 8),
          S: makeFactSheet({ S: 2, H: 5, D: 3, C: 3 }, 14),
          W: makeFactSheet({ S: 4, H: 2, D: 3, C: 4 }, 6),
        },
      }),
      SEATS,
    );
    expect(chooseStrainFitAdvice[0]?.title).toContain('Hearts');
    expect(chooseStrainFitAdvice[0]?.title).toContain('9-card fit');

    // Choose Strain: Balanced with no 8-card fit -> Pick No Trump
    const chooseStrainNtAdvice = getSoloAdviceForView(
      makeView({
        level: 3,
        phase: 'choose_strain',
        contract: null,
        highestBid: { seat: 'S', level: 3, doubled: 'none' },
        yourHand: [
          card('S', 14), card('S', 10), card('S', 4),
          card('H', 13), card('H', 9), card('H', 5),
          card('D', 14), card('D', 8), card('D', 3), card('D', 2),
          card('C', 12), card('C', 7), card('C', 6),
        ],
        factSheets: {
          N: makeFactSheet({ S: 4, H: 3, D: 3, C: 3 }, 12),
          E: makeFactSheet({ S: 3, H: 4, D: 3, C: 3 }, 7),
          S: makeFactSheet({ S: 3, H: 3, D: 4, C: 3 }, 13),
          W: makeFactSheet({ S: 3, H: 3, D: 3, C: 4 }, 8),
        },
      }),
      SEATS,
    );
    expect(chooseStrainNtAdvice[0]?.title).toContain('No Trump (NT)');

    // Scored phase: summarizes tricks vs target and takeaway
    const score: HandScore = {
      contract: { level: 4, strain: 'S', declarer: 'S', doubled: 'none', vulnerable: false },
      declarerSide: 'NS',
      targetTricks: 10,
      tricksWon: 9,
      made: false,
      overtricks: 0,
      undertricks: 1,
      declarerPoints: -50,
      nsDelta: 0,
      ewDelta: 50,
      breakdown: [{ label: 'Undertrick (-1)', points: -50 }],
    };
    const scoredAdvice = getSoloAdviceForView(
      makeView({
        phase: 'scored',
        contract: score.contract,
        score,
        nsTricks: 9,
        ewTricks: 4,
      }),
      SEATS,
    );
    const scoredText = scoredAdvice.map((a) => `${a.title} ${a.body}`).join(' ');
    expect(scoredText).toContain('9/10 tricks');
    expect(scoredText).toContain('Inspect Deal');
    expect(scoredText).toContain('Replay from Trick');
  });

  it('STRICTLY hides Advice panel and Advice cards when allowAdvice={false} (Multiplayer), even when activeTab="advice" and teachingContext adviceNotes are passed', () => {
    const teachingContext: TeachingHelpContext = {
      title: 'Ruffing Losers',
      concept: 'Trump Control',
      ruleNotes: ['A trump card beats any card of a non-trump suit.'],
      adviceNotes: ['Secret solo tip that must never appear in Multiplayer!'],
    };

    render(
      <HelpOverlay
        open
        view={makeView()}
        seats={SEATS}
        fourColorDeck={false}
        allowAdvice={false}
        activeTab="advice"
        teachingContext={teachingContext}
        onClose={() => {}}
      />,
    );

    expect(screen.queryByTestId('help-advice-tab')).toBeNull();
    expect(screen.queryByTestId('help-rules-tab')).toBeNull();
    expect(screen.queryByTestId('help-advice-card')).toBeNull();
    expect(screen.queryByTestId('help-advice-panel')).toBeNull();
    expect(screen.queryByTestId('play-coach-panel')).toBeNull();
    expect(document.querySelectorAll('[data-help-kind="advice"]')).toHaveLength(0);
    expect(screen.queryByText(/Secret solo tip/)).toBeNull();

    // Dark Green Rules (including teaching ruleNotes) ARE shown
    expect(screen.getByTestId('help-rules-panel')).toBeTruthy();
    const ruleCards = screen.getAllByTestId('help-rule-card');
    expect(ruleCards.length).toBeGreaterThanOrEqual(5);
    expect(screen.getByText('A trump card beats any card of a non-trump suit.')).toBeTruthy();
  });

  it('displays teachingContext custom ruleNotes (Dark Green) and adviceNotes (Light Green) in Solo mode', () => {
    const teachingContext: TeachingHelpContext = {
      title: 'Overruffing the Ace',
      concept: 'Supersuit Play',
      contributor: 'Coach Dick',
      ruleNotes: ['When void in the led suit, you may play a higher trump to overruff.'],
      adviceNotes: ['Play your Queen of Spades to beat East’s 8 of Spades cleanly.'],
    };

    const { rerender } = render(
      <HelpOverlay
        open
        view={makeView()}
        seats={SEATS}
        fourColorDeck
        allowAdvice
        activeTab="advice"
        teachingContext={teachingContext}
        onClose={() => {}}
      />,
    );

    // Advice panel active -> custom Light Green teaching advice note at top
    const firstAdvice = screen.getAllByTestId('help-advice-card')[0]!;
    expect(firstAdvice.getAttribute('data-help-kind')).toBe('advice');
    expect(firstAdvice.getAttribute('data-teaching-note')).toBe('true');
    expect(firstAdvice.textContent).toContain('Overruffing the Ace');
    expect(firstAdvice.textContent).toContain('Coach Dick');
    expect(firstAdvice.textContent).toContain('Queen of Spades');

    // Switch to Rules via activeTab prop -> custom Dark Green teaching rule note at top
    rerender(
      <HelpOverlay
        open
        view={makeView()}
        seats={SEATS}
        fourColorDeck
        allowAdvice
        activeTab="rules"
        teachingContext={teachingContext}
        onClose={() => {}}
      />,
    );
    const firstRule = screen.getAllByTestId('help-rule-card')[0]!;
    expect(firstRule.getAttribute('data-help-kind')).toBe('rule');
    expect(firstRule.getAttribute('data-teaching-note')).toBe('true');
    expect(firstRule.textContent).toContain('Overruffing the Ace');
    expect(firstRule.textContent).toContain('higher trump to overruff');
  });

  it('closes cleanly on Close button, Escape, and mobile-only backdrop tap, with safe-area positioning and nothing rendered when closed', () => {
    const onClose = vi.fn();
    const { rerender } = render(
      <HelpOverlay
        open
        view={makeView()}
        seats={SEATS}
        fourColorDeck={false}
        allowAdvice
        onClose={onClose}
      />,
    );

    const overlay = screen.getByTestId('help-overlay');
    expect(overlay).toBeTruthy();
    expect(overlay.className).toContain('bottom-[max(0.75rem,env(safe-area-inset-bottom))]');
    expect(overlay.className).toContain('sm:bottom-auto');
    expect(overlay.className).toContain('sm:top-[4.25rem]');
    expect(overlay.className).toContain('sm:right-4');

    // Mobile-only backdrop sits below TopBarHud (z-30) and hides completely on desktop (sm:hidden)
    const backdrop = screen.getByTestId('help-overlay-backdrop');
    expect(backdrop.getAttribute('aria-hidden')).toBe('true');
    expect(backdrop.className).toContain('sm:hidden');
    expect(backdrop.className).toContain('z-[29]');
    expect(backdrop.className).toContain('bg-[var(--hz-overlay)]');

    fireEvent.click(backdrop);
    expect(onClose).toHaveBeenCalledTimes(1);

    fireEvent.click(screen.getByRole('button', { name: 'Close help' }));
    expect(onClose).toHaveBeenCalledTimes(2);

    fireEvent.keyDown(document, { key: 'Escape' });
    expect(onClose).toHaveBeenCalledTimes(3);

    rerender(
      <HelpOverlay
        open={false}
        view={makeView()}
        seats={SEATS}
        fourColorDeck={false}
        allowAdvice
        onClose={onClose}
      />,
    );
    expect(screen.queryByTestId('help-overlay')).toBeNull();
    expect(screen.queryByTestId('help-overlay-backdrop')).toBeNull();
  });

  it('integrates direct AI Coach / Advice and Rules TopBarHud buttons (with no Help button), ShortcutsModal, and TutorialCoach', () => {
    const onToggleCoach = vi.fn();
    const onToggleRules = vi.fn();
    const { rerender: rerenderHud } = render(
      <TopBarHud
        view={makeView({ level: 10, phase: 'bidding', contract: null })}
        prefs={DEFAULT_UI_PREFERENCES}
        onChangePrefs={() => {}}
        activePanel="advice"
        onToggleCoach={onToggleCoach}
        onToggleRules={onToggleRules}
      />,
    );

    // Generic Help button is completely removed
    expect(screen.queryByTestId('toggle-help-btn')).toBeNull();

    // Direct AI Coach (Light Green) & Rules (Dark Green) pills are immediately visible
    const coachBtn = screen.getByTestId('toggle-coach-btn');
    expect(coachBtn.getAttribute('aria-expanded')).toBe('true');
    expect(coachBtn.textContent).toContain('AI Coach');
    fireEvent.click(coachBtn);
    expect(onToggleCoach).toHaveBeenCalledTimes(1);

    const rulesBtn = screen.getByTestId('toggle-rules-btn');
    expect(rulesBtn.getAttribute('aria-expanded')).toBe('false');
    expect(rulesBtn.textContent).toContain('Rules');
    fireEvent.click(rulesBtn);
    expect(onToggleRules).toHaveBeenCalledTimes(1);

    // During trick play in Solo, Light Green button says "AI Coach"; when omitted (Multiplayer), only Rules appears
    rerenderHud(
      <TopBarHud
        view={makeView({ level: 1, phase: 'playing' })}
        prefs={DEFAULT_UI_PREFERENCES}
        onChangePrefs={() => {}}
        activePanel="advice"
        onToggleCoach={onToggleCoach}
        onToggleRules={onToggleRules}
      />,
    );
    expect(screen.getByTestId('toggle-coach-btn').textContent).toContain('AI Coach');

    rerenderHud(
      <TopBarHud
        view={makeView({ level: 1, phase: 'playing' })}
        prefs={DEFAULT_UI_PREFERENCES}
        onChangePrefs={() => {}}
        activePanel="rules"
        onToggleRules={onToggleRules}
      />,
    );
    expect(screen.queryByTestId('toggle-coach-btn')).toBeNull();
    expect(screen.getByTestId('toggle-rules-btn').getAttribute('aria-expanded')).toBe('true');

    cleanup();

    render(<ShortcutsModal open onClose={() => {}} />);
    const shortcutsText = screen.getByTestId('shortcuts-modal').textContent ?? '';
    expect(shortcutsText).toContain('Reveal (Level 9)');
    expect(shortcutsText).toContain('Toggle AI Coach / Rules');

    cleanup();

    // TutorialCoach unified Dark Green Rule + Light Green Advice + 10-level copy
    const { rerender } = render(
      <TutorialCoach
        lessonIndex={0}
        stepIndex={0}
        status="hint"
        onSelectLesson={() => {}}
        onNext={() => {}}
        onRestartCourse={() => {}}
        onFinishToSolo={() => {}}
      />,
    );
    expect(document.querySelector('[data-help-kind="rule"]')).toBeTruthy();
    expect(document.querySelector('[data-help-kind="advice"]')).toBeTruthy();

    rerender(
      <TutorialCoach
        lessonIndex={TUTORIAL_LESSONS.length - 1}
        stepIndex={0}
        status="course_complete"
        onSelectLesson={() => {}}
        onNext={() => {}}
        onRestartCourse={() => {}}
        onFinishToSolo={() => {}}
      />,
    );
    const coachText = screen.getByTestId('tutorial-coach').textContent ?? '';
    expect(coachText).toContain('Level 9 Reveal');
    expect(coachText).toContain('all 10 Handz levels');

    // Verify tutorialData Flat 1–10 level alignment & legalBids
    const lesson4 = TUTORIAL_LESSONS.find((l) => l.id === 'bidding-mini-hand')!;
    const lesson5 = TUTORIAL_LESSONS.find((l) => l.id === 'fact-sheets-hcp')!;
    const lesson6 = TUTORIAL_LESSONS.find((l) => l.id === 'strain-and-doubles')!;
    const lesson7 = TUTORIAL_LESSONS.find((l) => l.id === 'memory-and-reveal')!;
    expect(lesson4.steps[0]!.view.level).toBe(2);
    expect(lesson5.steps[0]!.view.level).toBe(3);
    expect(lesson5.steps[0]!.view.legalBids).toContain('4');
    expect(lesson6.steps[0]!.view.level).toBe(5);
    expect(lesson6.steps[0]!.view.legalBids).toContain('2S');
    expect(lesson6.steps[1]!.view.level).toBe(6);
    expect(lesson6.steps[1]!.view.legalBids).toContain('X');
    expect(lesson7.steps[0]!.view.level).toBe(9);
    expect(lesson7.steps[0]!.view.legalBids).toContain('R');
  });

  it('renders non-spoiling Solo BiddingCoachPanel on Levels 2–10, reveals on click, supports Why-not & Q&A, resets on auction advance, and is strictly omitted in Multiplayer', async () => {
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(async (_url, init) => {
      const body = JSON.parse(String(init?.body ?? '{}')) as {
        candidateBid?: string;
        question?: string;
      };
      return new Response(
        JSON.stringify({
          analysis: { recommendedCall: '4S' },
          comparison: body.candidateBid
            ? {
                candidateBid: body.candidateBid,
                isLegal: true,
                matchesRecommendation: false,
                verdict: 'underbid',
                headline: 'Passing misses Game.',
                explanation: 'With 25 combined HCP and 8 Spades, bid 4♠.',
                keyDifferences: [],
              }
            : undefined,
          narration: {
            headline: 'Bid 4♠ — 25 combined HCP and an 8-card Spade fit.',
            explanation:
              'Your 14 HCP plus partner’s 11 HCP reaches Game cleanly in Spades.',
            keyPoints: ['25 combined HCP.', '8-card Spade fit.'],
            alternativeNote: body.candidateBid
              ? `Skipping 4♠ for ${body.candidateBid} leaves Game bonus behind.`
              : undefined,
            answerToQuestion: body.question
              ? 'Bid 4♠ because an 8-card major fit scores Game in 10 tricks.'
              : undefined,
          },
          source: 'gemini_grounded',
          cached: false,
        }),
        { status: 200, headers: { 'content-type': 'application/json' } },
      );
    });

    try {
      // 1. Level 2: shows Honors (no HCP!) and non-spoiling Analyze My Bid button
      const level2View = makeView({
        level: 2,
        phase: 'bidding',
        contract: null,
        dummySeat: null,
        dummyHand: null,
        dummyRevealed: false,
        currentTrick: [],
        legalCards: [],
        legalBids: ['P', '1', '2', '3', '4', '5', '6', '7'],
        yourHand: [
          card('S', 14), card('S', 13), card('S', 11), card('S', 9), card('S', 2),
          card('H', 12), card('H', 10), card('H', 4),
          card('D', 8), card('D', 5), card('D', 2),
          card('C', 7), card('C', 3),
        ],
        factSheets: {
          N: makeFactSheet({ S: 3, H: 3, D: 4, C: 3 }, null),
          E: makeFactSheet({ S: 2, H: 4, D: 3, C: 4 }, null),
          S: makeFactSheet({ S: 5, H: 3, D: 3, C: 2 }, null),
          W: makeFactSheet({ S: 3, H: 3, D: 3, C: 4 }, null),
        },
      });

      const { rerender } = render(
        <HelpOverlay
          open
          view={level2View}
          seats={SEATS}
          fourColorDeck={false}
          allowAdvice
          onClose={() => {}}
        />,
      );

      expect(screen.getByTestId('bidding-coach-panel')).toBeTruthy();
      expect(screen.getByTestId('bidding-coach-panel').textContent).toContain('5 Honors');
      expect(screen.getByTestId('bidding-coach-panel').textContent).not.toMatch(/\bHCP\b/);
      expect(screen.getByTestId('coach-analyze-btn')).toBeTruthy();
      expect(screen.queryByTestId('coach-recommendation-card')).toBeNull();
      expect(fetchSpy).not.toHaveBeenCalled();

      // 2. Level 5 with 25 combined HCP & 8-card Spade fit -> click Analyze My Bid -> upgrades to Verified Coach
      const level5View = makeView({
        level: 5,
        phase: 'bidding',
        contract: null,
        dummySeat: null,
        dummyHand: null,
        dummyRevealed: false,
        currentTrick: [],
        legalCards: [],
        legalBids: ['P', '1C', '1D', '1H', '1S', '1NT', '2S', '3S', '3NT', '4S'],
        auction: [{ seat: 'W', bid: 'P' }],
        yourHand: [
          card('S', 14), card('S', 13), card('S', 12), card('S', 4),
          card('H', 13), card('H', 12), card('H', 3),
          card('D', 9), card('D', 6), card('D', 4),
          card('C', 8), card('C', 5), card('C', 2),
        ],
        factSheets: {
          N: makeFactSheet({ S: 4, H: 3, D: 3, C: 3 }, 11),
          E: makeFactSheet({ S: 2, H: 4, D: 3, C: 4 }, 8),
          S: makeFactSheet({ S: 4, H: 3, D: 3, C: 3 }, 14),
          W: makeFactSheet({ S: 3, H: 3, D: 4, C: 3 }, 7),
        },
      });

      rerender(
        <HelpOverlay
          open
          view={level5View}
          seats={SEATS}
          fourColorDeck={false}
          allowAdvice
          onClose={() => {}}
        />,
      );

      expect(screen.getByTestId('coach-auction-decoded').textContent).toContain('W:');
      expect(screen.queryByTestId('coach-recommendation-card')).toBeNull();

      fireEvent.click(screen.getByTestId('coach-analyze-btn'));
      expect(screen.getByTestId('coach-recommended-bid').textContent).toContain('4♠');

      await waitFor(() => {
        expect(screen.getByTestId('coach-source-badge').textContent).toContain(
          'Verified Coach',
        );
      });

      // Click "Why not Pass?" chip
      fireEvent.click(screen.getByTestId('coach-why-not-P'));
      await waitFor(() => {
        expect(screen.getByTestId('coach-comparison-result').textContent).toContain(
          'leaves Game bonus behind',
        );
      });

      // Ask a natural-language question
      fireEvent.change(screen.getByTestId('coach-question-input'), {
        target: { value: 'Why 4S instead of 3NT?' },
      });
      fireEvent.click(screen.getByTestId('coach-question-submit'));
      await waitFor(() => {
        expect(screen.getByTestId('coach-qa-answer').textContent).toContain(
          '8-card major fit scores Game',
        );
      });

      // Advancing auction resets back to non-spoiling hidden state
      rerender(
        <HelpOverlay
          open
          view={{
            ...level5View,
            auction: [
              { seat: 'W', bid: 'P' },
              { seat: 'N', bid: '1S' },
              { seat: 'E', bid: 'P' },
            ],
            highestBid: { seat: 'N', level: 1, strain: 'S', doubled: 'none' },
          }}
          seats={SEATS}
          fourColorDeck={false}
          allowAdvice
          onClose={() => {}}
        />,
      );
      expect(screen.queryByTestId('coach-recommendation-card')).toBeNull();
      expect(screen.getByTestId('coach-analyze-btn')).toBeTruthy();

      // 3. Multiplayer (allowAdvice={false}): BiddingCoachPanel MUST NEVER render even if activeTab="advice" is passed
      rerender(
        <HelpOverlay
          open
          view={level5View}
          seats={SEATS}
          fourColorDeck={false}
          allowAdvice={false}
          activeTab="advice"
          onClose={() => {}}
        />,
      );
      expect(screen.queryByTestId('bidding-coach-panel')).toBeNull();
      expect(screen.queryByTestId('coach-analyze-btn')).toBeNull();
      expect(screen.queryByTestId('help-advice-panel')).toBeNull();
      expect(document.querySelectorAll('[data-help-kind="advice"]')).toHaveLength(0);
      expect(screen.getByTestId('help-rules-panel')).toBeTruthy();
    } finally {
      fetchSpy.mockRestore();
    }
  });
});
