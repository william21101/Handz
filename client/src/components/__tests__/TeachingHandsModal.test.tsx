import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import {
  SEATS,
  calculateHcp,
  cardKey,
  decodeTeachingDealParams,
  parseBridgeDeal,
  type Card,
  type Suit,
} from '@handz/shared';
import {
  TEACHING_HANDS,
  getTeachingHandById,
  type TeachingHand,
} from '../../data/teachingHands';
import { TeachingHandsModal } from '../table/TeachingHandsModal';

// Real BBO Handviewer ?lin=... URL (3 hands provided; East auto-deduced by parseBridgeDeal)
// N: AKJ2.Q84.762.T93 (10 HCP)
// E: 985.KJ3.AK4.KQ84 (16 HCP)
// S: QT74.AT96.953.A2 (10 HCP)
// W: 63.752.QJT8.J765 (4 HCP)
const REAL_BBO_LIN =
  'st||md|3SQT74HAT96D953CA2,S63H752DQJT8CJ765,SAKJ2HQ84D762CT93,|rh||ah|BBO Finesse Lesson|sv|n|nt|Lead toward your honors and watch suit counts!|';
const REAL_BBO_URL = `https://www.bridgebase.com/tools/handviewer.html?lin=${encodeURIComponent(REAL_BBO_LIN)}`;

function countSuit(cards: readonly Card[], suit: Suit): number {
  return cards.filter((c) => c.suit === suit).length;
}

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe('TEACHING_HANDS curated library', () => {
  it('parses every curated teaching hand as a valid 52-card deal with zero duplicates and 40 total HCP', () => {
    expect(TEACHING_HANDS).toHaveLength(8);

    const seenIds = new Set<string>();

    for (const hand of TEACHING_HANDS) {
      expect(seenIds.has(hand.id)).toBe(false);
      seenIds.add(hand.id);

      expect(getTeachingHandById(hand.id)).toEqual(hand);
      expect(hand.ruleNotes.length).toBeGreaterThan(0);
      expect(hand.adviceNotes.length).toBeGreaterThan(0);
      expect(hand.postHandTakeaway.trim().length).toBeGreaterThan(0);

      const parsed = parseBridgeDeal(hand.deal);
      expect(parsed.sourceFormat).toBe('pbn');

      const deckCards = new Set<string>();
      let totalHcp = 0;

      for (const seat of SEATS) {
        expect(parsed.hands[seat]).toHaveLength(13);
        totalHcp += calculateHcp(parsed.hands[seat]);
        for (const card of parsed.hands[seat]) {
          const key = cardKey(card);
          expect(deckCards.has(key)).toBe(false);
          deckCards.add(key);
        }
      }

      expect(deckCards.size).toBe(52);
      expect(totalHcp).toBe(40);
    }

    expect(getTeachingHandById('does-not-exist')).toBeUndefined();
  });

  it('matches each curated hand’s pedagogical shape, HCP, and contract design', () => {
    // 1. Level 1 follow-suit-nt: 1NT by South
    const h1 = getTeachingHandById('follow-suit-nt')!;
    expect(h1.level).toBe(1);
    expect(h1.fixedContract).toEqual({ level: 1, strain: 'NT', declarer: 'S' });

    // 2. Level 1 void-ruff-spades: 2S by South, South has 2 Diamonds
    const h2 = getTeachingHandById('void-ruff-spades')!;
    expect(h2.level).toBe(1);
    expect(h2.fixedContract).toEqual({ level: 2, strain: 'S', declarer: 'S' });
    const h2Hands = parseBridgeDeal(h2.deal).hands;
    expect(countSuit(h2Hands.S, 'D')).toBe(2);

    // 3. Level 1 draw-trumps-hearts: 3H by South, NS hold 9 Hearts with A K Q split
    const h3 = getTeachingHandById('draw-trumps-hearts')!;
    expect(h3.level).toBe(1);
    expect(h3.fixedContract).toEqual({ level: 3, strain: 'H', declarer: 'S' });
    const h3Hands = parseBridgeDeal(h3.deal).hands;
    expect(countSuit(h3Hands.N, 'H') + countSuit(h3Hands.S, 'H')).toBe(9);
    const nsHeartRanks = [...h3Hands.N, ...h3Hands.S]
      .filter((c) => c.suit === 'H')
      .map((c) => c.rank);
    expect(nsHeartRanks).toEqual(expect.arrayContaining([14, 13, 12]));

    // 4. Level 2 level2-find-fit: NS have 9 Spades
    const h4 = getTeachingHandById('level2-find-fit')!;
    expect(h4.level).toBe(2);
    const h4Hands = parseBridgeDeal(h4.deal).hands;
    expect(countSuit(h4Hands.N, 'S') + countSuit(h4Hands.S, 'S')).toBe(9);

    // 5. Level 3 level3-game-26hcp: South 14 HCP, North 12 HCP, 9 Hearts
    const h5 = getTeachingHandById('level3-game-26hcp')!;
    expect(h5.level).toBe(3);
    const h5Hands = parseBridgeDeal(h5.deal).hands;
    expect(calculateHcp(h5Hands.S)).toBe(14);
    expect(calculateHcp(h5Hands.N)).toBe(12);
    expect(countSuit(h5Hands.N, 'H') + countSuit(h5Hands.S, 'H')).toBe(9);

    // 6. Level 5 level5-outrank-strain: East deals with Hearts, NS have Spade fit
    const h6 = getTeachingHandById('level5-outrank-strain')!;
    expect(h6.level).toBe(5);
    expect(h6.dealer).toBe('E');
    const h6Hands = parseBridgeDeal(h6.deal).hands;
    expect(countSuit(h6Hands.E, 'H')).toBeGreaterThanOrEqual(5);
    expect(countSuit(h6Hands.N, 'S') + countSuit(h6Hands.S, 'S')).toBeGreaterThanOrEqual(8);

    // 7. Level 6 level6-penalty-double: South holds strong Heart stack behind East
    const h7 = getTeachingHandById('level6-penalty-double')!;
    expect(h7.level).toBe(6);
    const h7Hands = parseBridgeDeal(h7.deal).hands;
    expect(countSuit(h7Hands.E, 'H')).toBeGreaterThanOrEqual(5);
    expect(countSuit(h7Hands.S, 'H')).toBeGreaterThanOrEqual(4);

    // 8. Level 9 level9-strategic-reveal: South has modest values with 4-card Spade fit
    const h8 = getTeachingHandById('level9-strategic-reveal')!;
    expect(h8.level).toBe(9);
    const h8Hands = parseBridgeDeal(h8.deal).hands;
    expect(calculateHcp(h8Hands.S)).toBeLessThanOrEqual(11);
    expect(countSuit(h8Hands.N, 'S') + countSuit(h8Hands.S, 'S')).toBeGreaterThanOrEqual(8);
  });
});

describe('TeachingHandsModal', () => {
  it('filters curated lesson hands by level and invokes onPlayTeachingHand when Play Hand is clicked', () => {
    const onPlayTeachingHand = vi.fn();
    const onPlayCustomDeal = vi.fn();
    const onClose = vi.fn();

    render(
      <TeachingHandsModal
        open
        fourColorDeck={false}
        onPlayTeachingHand={onPlayTeachingHand}
        onPlayCustomDeal={onPlayCustomDeal}
        onClose={onClose}
      />,
    );

    // All 8 lesson hands render initially
    expect(screen.getByTestId('tab-lesson-hands').getAttribute('aria-selected')).toBe('true');
    for (const hand of TEACHING_HANDS) {
      expect(screen.getByTestId(`teaching-hand-card-${hand.id}`)).toBeTruthy();
    }

    // Rule (Dark Green) & Advice (Light Green) preview chips render on cards
    const firstCard = screen.getByTestId('teaching-hand-card-follow-suit-nt');
    expect(firstCard.querySelector('[data-note-kind="rule"]')).toBeTruthy();
    expect(firstCard.querySelector('[data-note-kind="advice"]')).toBeTruthy();

    // Filter to Level 1 -> only the 3 Level 1 hands remain
    fireEvent.click(screen.getByTestId('level-filter-1'));
    expect(screen.getByTestId('teaching-hand-card-follow-suit-nt')).toBeTruthy();
    expect(screen.getByTestId('teaching-hand-card-void-ruff-spades')).toBeTruthy();
    expect(screen.getByTestId('teaching-hand-card-draw-trumps-hearts')).toBeTruthy();
    expect(screen.queryByTestId('teaching-hand-card-level3-game-26hcp')).toBeNull();

    // Filter to Level 3 -> only level3-game-26hcp remains
    fireEvent.click(screen.getByTestId('level-filter-3'));
    expect(screen.getByTestId('teaching-hand-card-level3-game-26hcp')).toBeTruthy();
    expect(screen.queryByTestId('teaching-hand-card-follow-suit-nt')).toBeNull();

    // Click Play Hand -> invokes onPlayTeachingHand with exact TeachingHand
    fireEvent.click(screen.getByTestId('play-teaching-hand-level3-game-26hcp'));
    expect(onPlayTeachingHand).toHaveBeenCalledTimes(1);
    expect(onPlayTeachingHand).toHaveBeenCalledWith(
      getTeachingHandById('level3-game-26hcp'),
    );
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('closes on Escape key press', () => {
    const onClose = vi.fn();
    render(
      <TeachingHandsModal
        open
        fourColorDeck={false}
        onPlayTeachingHand={vi.fn()}
        onPlayCustomDeal={vi.fn()}
        onClose={onClose}
      />,
    );

    fireEvent.keyDown(document, { key: 'Escape' });
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('parses a BBO Handviewer ?lin= URL, renders 4-hand preview with HCP, and enables actions', () => {
    render(
      <TeachingHandsModal
        open
        fourColorDeck={false}
        initialTab="import"
        onPlayTeachingHand={vi.fn()}
        onPlayCustomDeal={vi.fn()}
        onClose={vi.fn()}
      />,
    );

    // Buttons start disabled before a valid deal is pasted
    const playBtn = screen.getByTestId('import-play-now-btn') as HTMLButtonElement;
    const copyLinkBtn = screen.getByTestId('import-copy-link-btn') as HTMLButtonElement;
    const copyJsonBtn = screen.getByTestId('import-copy-json-btn') as HTMLButtonElement;
    expect(playBtn.disabled).toBe(true);
    expect(copyLinkBtn.disabled).toBe(true);
    expect(copyJsonBtn.disabled).toBe(true);

    // Paste real BBO Handviewer URL
    const textarea = screen.getByTestId('bbo-import-input');
    fireEvent.change(textarea, { target: { value: REAL_BBO_URL } });

    // Format badge & 4-seat compass preview with exact HCP
    expect(screen.getByTestId('import-format-badge').textContent).toBe('BBO URL');
    expect(screen.getByTestId('import-preview-N')).toBeTruthy();
    expect(screen.getByTestId('import-preview-E')).toBeTruthy();
    expect(screen.getByTestId('import-preview-S')).toBeTruthy();
    expect(screen.getByTestId('import-preview-W')).toBeTruthy();
    expect(screen.getByTestId('import-hcp-N').textContent).toBe('10 HCP');
    expect(screen.getByTestId('import-hcp-E').textContent).toBe('16 HCP');
    expect(screen.getByTestId('import-hcp-S').textContent).toBe('10 HCP');
    expect(screen.getByTestId('import-hcp-W').textContent).toBe('4 HCP');

    // Pre-populated title & advice note from ah| and nt|
    expect((screen.getByTestId('import-title-input') as HTMLInputElement).value).toBe(
      'BBO Finesse Lesson',
    );
    expect(
      (screen.getByTestId('import-advice-note-input') as HTMLTextAreaElement).value,
    ).toBe('Lead toward your honors and watch suit counts!');

    // Action buttons are now enabled
    expect(playBtn.disabled).toBe(false);
    expect(copyLinkBtn.disabled).toBe(false);
    expect(copyJsonBtn.disabled).toBe(false);
  });

  it('shows a clear validation error when an invalid or duplicate deal is pasted', () => {
    render(
      <TeachingHandsModal
        open
        fourColorDeck={false}
        onPlayTeachingHand={vi.fn()}
        onPlayCustomDeal={vi.fn()}
        onClose={vi.fn()}
      />,
    );

    fireEvent.click(screen.getByTestId('tab-import-bbo'));

    // Duplicate Ace of Spades across North and East
    const duplicatePbn =
      'N:AKJ2.Q84.762.T93 A85.KJ3.AK4.KQ84 QT74.AT96.953.A2 63.752.QJT8.J765';
    fireEvent.change(screen.getByTestId('bbo-import-input'), {
      target: { value: duplicatePbn },
    });

    const errorBanner = screen.getByTestId('bbo-import-error');
    expect(errorBanner.textContent).toMatch(/duplicate/i);
    expect(screen.queryByTestId('import-compass-preview')).toBeNull();
    expect((screen.getByTestId('import-play-now-btn') as HTMLButtonElement).disabled).toBe(
      true,
    );
  });

  it('invokes onPlayCustomDeal with parsed hands, selected level, dealer, and custom rule/advice notes', () => {
    const onPlayCustomDeal = vi.fn();
    const onClose = vi.fn();

    render(
      <TeachingHandsModal
        open
        fourColorDeck={false}
        initialTab="import"
        onPlayTeachingHand={vi.fn()}
        onPlayCustomDeal={onPlayCustomDeal}
        onClose={onClose}
      />,
    );

    fireEvent.change(screen.getByTestId('bbo-import-input'), {
      target: { value: REAL_BBO_URL },
    });

    // Change Level to 3, Dealer to S, edit Title, Rule Note, and Advice Note
    fireEvent.change(screen.getByTestId('import-level-select'), {
      target: { value: '3' },
    });
    expect(screen.queryByTestId('import-level1-contract-picker')).toBeNull();

    fireEvent.click(screen.getByTestId('import-dealer-S'));
    fireEvent.change(screen.getByTestId('import-title-input'), {
      target: { value: 'Custom HCP Drill' },
    });
    fireEvent.change(screen.getByTestId('import-rule-note-input'), {
      target: { value: 'Ace = 4, King = 3, Queen = 2, Jack = 1.' },
    });
    fireEvent.change(screen.getByTestId('import-advice-note-input'), {
      target: { value: 'Add partner HCP before bidding Game.' },
    });

    fireEvent.click(screen.getByTestId('import-play-now-btn'));

    expect(onPlayCustomDeal).toHaveBeenCalledTimes(1);
    const payload = onPlayCustomDeal.mock.calls[0]![0];
    expect(payload.level).toBe(3);
    expect(payload.dealer).toBe('S');
    expect(payload.contract).toBeUndefined();
    expect(payload.title).toBe('Custom HCP Drill');
    expect(payload.ruleNotes).toEqual(['Ace = 4, King = 3, Queen = 2, Jack = 1.']);
    expect(payload.adviceNotes).toEqual(['Add partner HCP before bidding Game.']);
    expect(payload.hands.N).toHaveLength(13);
    expect(payload.hands.E).toHaveLength(13);
    expect(payload.hands.S).toHaveLength(13);
    expect(payload.hands.W).toHaveLength(13);
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('copies a /play?deal=hz1_... shareable link and valid TeachingHand JSON to the clipboard', () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, 'clipboard', {
      value: { writeText },
      configurable: true,
    });

    render(
      <TeachingHandsModal
        open
        fourColorDeck={false}
        initialTab="import"
        onPlayTeachingHand={vi.fn()}
        onPlayCustomDeal={vi.fn()}
        onClose={vi.fn()}
      />,
    );

    // Use the 1-click sample BBO hand helper button
    fireEvent.click(screen.getByTestId('try-sample-bbo-btn'));
    expect(screen.getByTestId('import-compass-preview')).toBeTruthy();

    // Configure a Level 1 custom contract (2S by S) and custom Rule Note
    fireEvent.click(screen.getByTestId('import-contract-custom'));
    fireEvent.click(screen.getByTestId('import-contract-level-2'));
    fireEvent.click(screen.getByTestId('import-contract-strain-S'));
    fireEvent.click(screen.getByTestId('import-contract-declarer-S'));
    fireEvent.change(screen.getByTestId('import-rule-note-input'), {
      target: { value: 'Spades is the Supersuit.' },
    });

    // Copy Shareable Link
    const copyLinkBtn = screen.getByTestId('import-copy-link-btn');
    fireEvent.click(copyLinkBtn);
    expect(copyLinkBtn.textContent).toContain('Copied!');
    expect(writeText).toHaveBeenCalledTimes(1);

    const copiedUrl = writeText.mock.calls[0]![0] as string;
    expect(copiedUrl).toContain('/play?deal=hz1_');
    const urlObj = new URL(copiedUrl);
    const decoded = decodeTeachingDealParams(urlObj.searchParams);
    expect(decoded).not.toBeNull();
    expect(decoded!.level).toBe(1);
    expect(decoded!.contract).toEqual({ level: 2, strain: 'S', declarer: 'S' });
    expect(decoded!.ruleNotes).toEqual(['Spades is the Supersuit.']);

    // Copy JSON
    const copyJsonBtn = screen.getByTestId('import-copy-json-btn');
    fireEvent.click(copyJsonBtn);
    expect(copyJsonBtn.textContent).toContain('Copied JSON!');
    expect(writeText).toHaveBeenCalledTimes(2);

    const copiedJson = JSON.parse(writeText.mock.calls[1]![0] as string) as TeachingHand;
    expect(copiedJson.level).toBe(1);
    expect(copiedJson.fixedContract).toEqual({ level: 2, strain: 'S', declarer: 'S' });
    expect(copiedJson.deal.startsWith('N:')).toBe(true);
    expect(parseBridgeDeal(copiedJson.deal).hands.S).toHaveLength(13);
  });
});
