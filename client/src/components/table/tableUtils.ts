import {
  RANK_LABELS,
  cardEquals,
  cardKey,
  determineTrickWinner,
  getSuitDisplayOrder,
  partnerOf,
  partnershipOf,
  type BidEntry,
  type Card,
  type CompletedTrick,
  type Contract,
  type GameMode,
  type HandScore,
  type HandzLevel,
  type Partnership,
  type Phase,
  type Rank,
  type Seat,
  type Strain,
  type Suit,
  type TrickPlay,
} from '@handz/shared';

export { cardKey, getSuitDisplayOrder, partnerOf };

export type UiTheme = 'dark' | 'light';
export type AnimationSpeed = 'normal' | 'fast';

export interface TableUiPreferences {
  fourColorDeck: boolean;
  theme: UiTheme;
  animationSpeed: AnimationSpeed;
  tapToConfirm: boolean;
  autoPlaySingletons: boolean;
  soundEnabled: boolean;
}

export const DEFAULT_UI_PREFERENCES: TableUiPreferences = {
  fourColorDeck: false,
  theme: 'light',
  animationSpeed: 'normal',
  tapToConfirm: false,
  autoPlaySingletons: false,
  soundEnabled: true,
};

export interface HandHistoryEntry {
  id: string;
  dealNumber: number;
  seed: number;
  mode: GameMode;
  level: HandzLevel;
  dealer: Seat;
  auction: BidEntry[];
  score: HandScore;
  allHands: Record<Seat, Card[]>;
  completedTricks: CompletedTrick[];
}

export const SEAT_FULL_NAMES: Record<Seat, string> = {
  N: 'North',
  E: 'East',
  S: 'South',
  W: 'West',
};

export const SUIT_FULL_NAMES: Record<Suit, string> = {
  S: 'Spades',
  H: 'Hearts',
  D: 'Diamonds',
  C: 'Clubs',
};

export const STRAIN_FULL_NAMES: Record<Strain, string> = {
  S: 'Spades',
  H: 'Hearts',
  D: 'Diamonds',
  C: 'Clubs',
  NT: 'No Trump',
};

export const RANK_FULL_NAMES: Record<Rank, string> = {
  2: 'Two',
  3: 'Three',
  4: 'Four',
  5: 'Five',
  6: 'Six',
  7: 'Seven',
  8: 'Eight',
  9: 'Nine',
  10: 'Ten',
  11: 'Jack',
  12: 'Queen',
  13: 'King',
  14: 'Ace',
};

export interface RelativeSeatMap {
  bottom: Seat;
  left: Seat;
  top: Seat;
  right: Seat;
}

const CLOCKWISE_SEATS: readonly Seat[] = ['N', 'E', 'S', 'W'];

/**
 * Orients the 4 compass seats so `viewerSeat` sits at the bottom.
 * Spectators (`viewerSeat === null`) view from South's perspective.
 */
export function getRelativeSeatMap(viewerSeat: Seat | null): RelativeSeatMap {
  const anchor: Seat = viewerSeat ?? 'S';
  const idx = CLOCKWISE_SEATS.indexOf(anchor);
  const bottom = CLOCKWISE_SEATS[idx] ?? 'S';
  const left = CLOCKWISE_SEATS[(idx + 1) % 4] ?? 'W';
  const top = CLOCKWISE_SEATS[(idx + 2) % 4] ?? 'N';
  const right = CLOCKWISE_SEATS[(idx + 3) % 4] ?? 'E';
  return { bottom, left, top, right };
}

export function getRelativePosition(
  seat: Seat,
  viewerSeat: Seat | null,
): keyof RelativeSeatMap {
  const map = getRelativeSeatMap(viewerSeat);
  if (map.bottom === seat) return 'bottom';
  if (map.left === seat) return 'left';
  if (map.top === seat) return 'top';
  return 'right';
}

export function getPartnership(seat: Seat): Partnership {
  return partnershipOf(seat);
}

export function getDummySeat(contract: Contract | null): Seat | null {
  return contract ? partnerOf(contract.declarer) : null;
}

export function getTrickTarget(contract: Contract): number {
  return contract.level + 6;
}

export function cardsEqual(a: Card, b: Card): boolean {
  return cardEquals(a, b);
}

export function isCardInList(card: Card, list: readonly Card[]): boolean {
  return list.some((c) => cardEquals(c, card));
}

export function formatCardAriaLabel(card: Card): string {
  return `${RANK_FULL_NAMES[card.rank]} of ${SUIT_FULL_NAMES[card.suit]}`;
}

export function formatShortCard(card: Card): string {
  return `${RANK_LABELS[card.rank]}${card.suit}`;
}

export function groupCardsBySuit(
  cards: readonly Card[],
  trumpSuit: Suit | null = null,
  fourColorDeck = false,
): Array<{ suit: Suit; cards: Card[] }> {
  const order = getSuitDisplayOrder(trumpSuit, fourColorDeck);
  const buckets: Record<Suit, Card[]> = { S: [], H: [], D: [], C: [] };
  for (const card of cards) {
    buckets[card.suit].push(card);
  }
  for (const suit of order) {
    buckets[suit].sort((a, b) => b.rank - a.rank);
  }
  return order
    .map((suit) => ({ suit, cards: buckets[suit] }))
    .filter((group) => group.cards.length > 0);
}

export function sortCardsForDisplay(
  cards: readonly Card[],
  trumpSuit: Suit | null = null,
  fourColorDeck = false,
): Card[] {
  return groupCardsBySuit(cards, trumpSuit, fourColorDeck).flatMap((g) => g.cards);
}

/**
 * Determines which seat is currently winning an in-progress or completed trick.
 */
export function getTrickWinningSeat(
  plays: readonly TrickPlay[],
  strain: Strain | null,
): Seat | null {
  if (plays.length === 0) return null;
  return determineTrickWinner(plays, strain ?? 'NT');
}

export function getIllegalCardReason(
  card: Card,
  currentTrick: readonly TrickPlay[],
  phase: Phase,
  canAct: boolean,
  isTargetHandActive: boolean,
): string {
  if (phase !== 'playing') {
    return phase === 'bidding'
      ? 'Finish the auction before playing cards'
      : phase === 'choose_strain'
        ? 'Choose a Supersuit before playing cards'
        : 'This hand is complete';
  }
  if (!canAct) {
    return 'Wait for your turn';
  }
  if (!isTargetHandActive) {
    return 'Play from the highlighted active hand';
  }
  const leadPlay = currentTrick[0];
  if (leadPlay && leadPlay.card.suit !== card.suit) {
    return `Must follow ${SUIT_FULL_NAMES[leadPlay.card.suit]}`;
  }
  return 'That card cannot be played right now';
}

export function getMotionDuration(speed: AnimationSpeed, normalSec: number): number {
  return speed === 'fast' ? Math.max(0.08, normalSec * 0.52) : normalSec;
}
