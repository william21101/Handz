import {
  RANKS,
  SEATS,
  SUITS,
  type Card,
  type Rank,
  type SanitizedGameView,
  type Seat,
  type Suit,
} from '../types.js';
import { cardKey } from '../engine/deck.js';
import { partnerOf } from '../engine/rules.js';

export interface CardTracker {
  playedKeys: Set<string>;
  voidSeats: Record<Seat, Set<Suit>>;
  unplayedBySuit: Record<Suit, Rank[]>;
  unseenBySuit: Record<Suit, Rank[]>;
  partnerFirstLeadSuit: Suit | null;
}

export function cardStrength(
  card: Card,
  leadSuit: Suit,
  trumpSuit: Suit | null,
): number {
  if (trumpSuit !== null && card.suit === trumpSuit) {
    return 100 + card.rank;
  }
  if (card.suit === leadSuit) {
    return card.rank;
  }
  return 0;
}

export function groupBySuit(cards: readonly Card[]): Record<Suit, Card[]> {
  const grouped: Record<Suit, Card[]> = { S: [], H: [], D: [], C: [] };
  for (const card of cards) {
    grouped[card.suit].push(card);
  }
  for (const suit of SUITS) {
    grouped[suit].sort((a, b) => b.rank - a.rank);
  }
  return grouped;
}

export function lowestByRank(cards: readonly Card[]): Card {
  let best = cards[0]!;
  for (let i = 1; i < cards.length; i++) {
    if (cards[i]!.rank < best.rank) best = cards[i]!;
  }
  return best;
}

export function highestByRank(cards: readonly Card[]): Card {
  let best = cards[0]!;
  for (let i = 1; i < cards.length; i++) {
    if (cards[i]!.rank > best.rank) best = cards[i]!;
  }
  return best;
}

/**
 * Builds fair-information card-counting and void-inference state strictly from
 * `SanitizedGameView` (completedTricks, currentTrick, yourHand, dummyHand).
 */
export function buildCardTracker(view: SanitizedGameView): CardTracker {
  const playedKeys = new Set<string>();
  const voidSeats: Record<Seat, Set<Suit>> = {
    N: new Set<Suit>(),
    E: new Set<Suit>(),
    S: new Set<Suit>(),
    W: new Set<Suit>(),
  };

  const partner = partnerOf(view.currentTurn);
  let partnerFirstLeadSuit: Suit | null = null;

  const allTricks = [
    ...(view.completedTricks ?? (view.lastTrick ? [view.lastTrick] : [])),
  ];

  for (const trick of allTricks) {
    const leadSuit = trick.plays[0]?.card.suit;
    if (
      partnerFirstLeadSuit === null &&
      trick.leader === partner &&
      leadSuit
    ) {
      partnerFirstLeadSuit = leadSuit;
    }
    for (const play of trick.plays) {
      playedKeys.add(cardKey(play.card));
      if (leadSuit && play.card.suit !== leadSuit) {
        voidSeats[play.seat].add(leadSuit);
      }
    }
  }

  if (view.currentTrick.length > 0) {
    const leadSuit = view.currentTrick[0]!.card.suit;
    if (
      partnerFirstLeadSuit === null &&
      view.currentTrick[0]!.seat === partner
    ) {
      partnerFirstLeadSuit = leadSuit;
    }
    for (const play of view.currentTrick) {
      playedKeys.add(cardKey(play.card));
      if (play.card.suit !== leadSuit) {
        voidSeats[play.seat].add(leadSuit);
      }
    }
  }

  // Known visible remaining cards (own hand + revealed dummy hand)
  const visibleRemaining = new Set<string>();
  for (const c of view.yourHand) visibleRemaining.add(cardKey(c));
  if (view.dummyRevealed && view.dummyHand) {
    for (const c of view.dummyHand) visibleRemaining.add(cardKey(c));
  }

  const unplayedBySuit: Record<Suit, Rank[]> = { S: [], H: [], D: [], C: [] };
  const unseenBySuit: Record<Suit, Rank[]> = { S: [], H: [], D: [], C: [] };

  for (const suit of SUITS) {
    for (let i = RANKS.length - 1; i >= 0; i--) {
      const rank = RANKS[i]!;
      const key = `${suit}-${rank}`;
      if (!playedKeys.has(key)) {
        unplayedBySuit[suit].push(rank);
        if (!visibleRemaining.has(key)) {
          unseenBySuit[suit].push(rank);
        }
      }
    }
  }

  // Also record voids for seats whose remaining card count is 0
  for (const s of SEATS) {
    if (view.cardCounts[s] === 0) {
      for (const suit of SUITS) voidSeats[s].add(suit);
    }
  }

  return {
    playedKeys,
    voidSeats,
    unplayedBySuit,
    unseenBySuit,
    partnerFirstLeadSuit,
  };
}

/**
 * True if no higher card in `card.suit` remains unseen in opponents' hands
 * (or overall unplayed).
 */
export function isMasterAgainstUnseen(
  card: Card,
  tracker: CardTracker,
): boolean {
  const unseen = tracker.unseenBySuit[card.suit];
  return unseen.length === 0 || card.rank > unseen[0]!;
}

/**
 * True if `card` is the highest remaining unplayed card in its suit anywhere.
 */
export function isAbsoluteMaster(card: Card, tracker: CardTracker): boolean {
  const unplayed = tracker.unplayedBySuit[card.suit];
  return unplayed.length === 0 || card.rank >= unplayed[0]!;
}
