import type { BidValue, Card, SanitizedGameView, Strain } from '../types.js';

/**
 * Pluggable bot strategy interface.
 * Implementations receive only a fair-information SanitizedGameView
 * and must never peek at hidden hands.
 */
export interface BotStrategy {
  readonly name: string;
  chooseBid(view: SanitizedGameView): BidValue;
  chooseStrain(view: SanitizedGameView): Strain;
  chooseCard(view: SanitizedGameView): Card;
}
