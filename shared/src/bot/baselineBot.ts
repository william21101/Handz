import type {
  BidCall,
  Card,
  SanitizedGameView,
  Strain,
} from '../types.js';
import type { BotStrategy } from './types.js';
import { cardEquals } from '../engine/deck.js';
import { chooseSmartBid, chooseSmartStrain } from './bidding.js';
import { buildCardTracker, chooseHeuristicCard } from './cardPlay.js';
import { chooseEndgameCard } from './endgameSearch.js';

/**
 * Smart fair-information Handz bot (default for Solo & Multiplayer).
 * Operates strictly on `SanitizedGameView` — never peeks at hidden hands or sheets.
 *
 * - Bidding (Levels 1–9): Fact-Sheet fit + distributional shortness evaluation,
 *   vulnerability-aware X/XX, Level 8 Reveal strategy, Level 9 Takeout Doubles & Stayman.
 * - Card Play (Tricks 1–9): Card counting & void inference from `completedTricks`,
 *   declarer trump drawing / finessing / short-hand ruffing, defender sequence/singleton/
 *   4th-best opening leads, 2nd hand low, cover an honor, 3rd hand high (lowest of equals).
 * - Endgame (Tricks 10–13): Constrained deterministic world sampling + exact Alpha-Beta
 *   minimax with equivalence pruning.
 */
export const baselineBot: BotStrategy = {
  name: 'baseline',

  chooseBid(view: SanitizedGameView): BidCall {
    return chooseSmartBid(view);
  },

  chooseStrain(view: SanitizedGameView): Strain {
    return chooseSmartStrain(view);
  },

  chooseCard(view: SanitizedGameView): Card {
    const { legalCards } = view;
    if (legalCards.length === 0) {
      throw new Error('baselineBot.chooseCard called with no legal cards');
    }
    if (legalCards.length === 1) {
      return { suit: legalCards[0]!.suit, rank: legalCards[0]!.rank };
    }

    const tracker = buildCardTracker(view);
    const heuristic = chooseHeuristicCard(view, tracker);
    const endgame = chooseEndgameCard(view, tracker, heuristic);
    const chosen = endgame ?? heuristic;

    // Hard safety fallback: guarantee strictly legal card
    const validated =
      legalCards.find((c) => cardEquals(c, chosen)) ?? legalCards[0]!;
    return { suit: validated.suit, rank: validated.rank };
  },
};
