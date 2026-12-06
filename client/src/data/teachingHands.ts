import type { Contract, HandzLevel, Seat } from '@handz/shared';

export interface TeachingHand {
  id: string;
  title: string;
  level: HandzLevel;
  concept: string;
  contributor?: string;
  dealer: Seat;
  deal: string; // Valid 52-card PBN string (N:...)
  fixedContract?: Contract; // Used for Level 1 play-only hands
  ruleNotes: string[]; // Shown in Dark Green (Rules)
  adviceNotes: string[]; // Shown in Light Green (Advice)
  postHandTakeaway: string;
}

/**
 * Curated 52-card Handz teaching deals spanning Levels 1 through 9.
 * Every deal is verified to contain all 52 distinct cards across N / E / S / W.
 */
export const TEACHING_HANDS: readonly TeachingHand[] = [
  {
    id: 'follow-suit-nt',
    title: 'High Cards & Following Suit',
    level: 1,
    concept:
      'Learn Ace-high card ranking, following the led suit, and watching live opponent suit counts drop in a No-Trump contract.',
    contributor: 'Handz Curriculum',
    dealer: 'S',
    // N: 8 HCP | E: 11 HCP | S: 14 HCP | W: 7 HCP (NS 22 HCP, balanced 1NT)
    deal: 'N:KJ4.A86.T852.954 T83.Q743.KJ6.KQ2 AQ72.K95.A93.J86 965.JT2.Q74.AT73',
    fixedContract: { level: 1, strain: 'NT', declarer: 'S' },
    ruleNotes: [
      'Cards rank Ace high down to Two: A > K > Q > J > 10 > 9 > 8 > 7 > 6 > 5 > 4 > 3 > 2.',
      'You must follow the led suit if you hold any card in it. In No-Trump (NT), there is no Supersuit, so only the highest card of the led suit can win.',
      'Watch the live suit counters beside each seat: every time a card is played, that seat’s remaining count drops by 1.',
    ],
    adviceNotes: [
      'Count your sure high-card winners right away: A-K-Q-J of Spades (4 tricks), A-K of Hearts (2 tricks), and the Ace of Diamonds (1 trick) = 7 tricks to make 1NT!',
      'Cash your Spades starting with the Ace and Queen, then cross to North’s King-Jack while watching East and West’s Spade counters fall to 0.',
    ],
    postHandTakeaway:
      'In No-Trump, high cards rule and following suit is mandatory—counting your sure Aces and Kings first gives you a clear plan for the hand.',
  },
  {
    id: 'void-ruff-spades',
    title: 'Spotting a Void & Ruffing',
    level: 1,
    concept:
      'Use live-decrementing suit counts to notice when your short Diamond suit hits 0, then win the trick by ruffing with the Spade Supersuit.',
    contributor: 'Handz Curriculum',
    dealer: 'S',
    // N: 10 HCP (4 Diamonds) | E: 6 HCP | S: 13 HCP (5 Spades, 2 Diamonds) | W: 11 HCP (AKQT Diamonds)
    deal: 'N:Q62.A62.9752.A74 975.KT84.J63.Q85 AKJ84.Q73.84.K92 T3.J95.AKQT.JT63',
    fixedContract: { level: 2, strain: 'S', declarer: 'S' },
    ruleNotes: [
      'Spades (♠) is the Supersuit (Trump) for this deal: any Spade beats even an Ace in Hearts, Diamonds, or Clubs—but ONLY when you have 0 cards left in the led suit.',
      'When a suit counter reaches 0 (dimmed), that seat is void and can either ruff with a Supersuit card or discard a loser.',
    ],
    adviceNotes: [
      'South starts with only 2 Diamonds (♦8, ♦4) while West holds strong Diamonds. Follow suit on the first two Diamond tricks and watch South’s Diamond count drop 2 → 1 → 0.',
      'Once South is void in Diamonds (0 left), ruff the third Diamond with a small Spade (♠4) to steal the trick from West’s winner!',
    ],
    postHandTakeaway:
      'A short suit becomes a weapon in a trump contract: once your suit count hits 0, even your lowest Supersuit card beats an opponent’s Ace.',
  },
  {
    id: 'draw-trumps-hearts',
    title: "Drawing Opponents' Trumps",
    level: 1,
    concept:
      'With a 9-card Heart fit split across North and South, pull opponents’ trumps until both East and West show 0 Hearts before cashing side winners.',
    contributor: 'Handz Curriculum',
    dealer: 'S',
    // N: 13 HCP (4 Hearts KJ82) | E: 9 HCP (2 Hearts) | S: 14 HCP (5 Hearts AQ964) | W: 4 HCP (2 Hearts)
    deal: 'N:KQ8.KJ82.963.A84 J953.T7.AQ52.Q96 A62.AQ964.74.KJ2 T74.53.KJT8.T753',
    fixedContract: { level: 3, strain: 'H', declarer: 'S' },
    ruleNotes: [
      'Declarer (South) plays both South’s hand and partner North’s open Dummy hand.',
      'In a 3♥ contract, you need 6 + 3 = 9 tricks. Any opponent who runs out of Spades or Clubs can ruff your side Aces if they still hold Hearts.',
    ],
    adviceNotes: [
      'North and South hold 9 Hearts together (A-K-Q-J split between both hands), leaving only 4 Hearts for East and West (2 each).',
      'As soon as you win the lead, play your high Hearts first and watch East and West’s Heart counters drop 2 → 1 → 0. Once both show 0 ♥, cash your Spade and Club winners safely!',
    ],
    postHandTakeaway:
      'Drawing opponents’ trumps to 0 protects your side Aces and Kings from being ruffed—and live suit counters show you the exact moment the coast is clear.',
  },
  {
    id: 'level2-find-fit',
    title: 'Finding an 8-Card Fit',
    level: 2,
    concept:
      'Read open starting suit counts on the Fact Sheets to spot a 9-card Spade fit, bid a safe level, and name Spades as your Supersuit.',
    contributor: 'Handz Curriculum',
    dealer: 'S',
    // N: 10 HCP (4 Spades) | E: 14 HCP | S: 13 HCP (5 Spades) | W: 3 HCP -> NS 9 Spades, 23 HCP
    deal: 'N:QJ83.K64.A72.965 T5.AQ92.K85.AJ72 AK974.853.QJ4.K8 62.JT7.T963.QT43',
    ruleNotes: [
      'In Level 2, Fact Sheets show starting suit lengths (no HCP yet) and everyone bids a level from 1 to 7 (target tricks = 6 + level).',
      'Whoever wins the auction chooses the Supersuit (or No-Trump) before Trick 1 begins.',
    ],
    adviceNotes: [
      'Add your 5 Spades to North’s 4 Spades on the Fact Sheet: 5 + 4 = 9 Spades! Eight or more combined cards in one suit is a strong trump fit.',
      'Bid up to Level 2 or 3 to win the auction, then choose Spades (♠) as your Supersuit so your high Spades control the hand.',
    ],
    postHandTakeaway:
      'Always scan your partner’s Fact Sheet for an 8+ card combined suit—finding a trump fit is the foundation of winning bridge auctions.',
  },
  {
    id: 'level3-game-26hcp',
    title: '26 Combined HCP for Game',
    level: 3,
    concept:
      'Add your 14 HCP to North’s 12 HCP on the Fact Sheet (26 total) alongside a 9-card Heart fit to bid Level 4 and claim the +250 Game bonus.',
    contributor: 'Handz Curriculum',
    dealer: 'S',
    // N: 12 HCP (4 Hearts KJ72) | E: 7 HCP | S: 14 HCP (5 Hearts AQ864) | W: 7 HCP -> NS 26 HCP, 9 Hearts
    deal: 'N:K94.KJ72.Q85.K73 QJ82.95.T743.A96 A63.AQ864.K92.J4 T75.T3.AJ6.QT852',
    ruleNotes: [
      'High Card Points (HCP): Ace = 4, King = 3, Queen = 2, Jack = 1 (40 HCP in the entire deck).',
      'In Level 3, making a bid of Level 4 or higher earns a huge +250 Game bonus on top of trick points.',
    ],
    adviceNotes: [
      'Your hand has 14 HCP and North’s Fact Sheet shows 12 HCP: 14 + 12 = 26 combined HCP—right in the 25+ Game zone!',
      'With 5 Hearts in South + 4 Hearts in North (9-card fit), bid Level 4 and choose Hearts (♥) to target 10 tricks and score the +250 Game bonus.',
    ],
    postHandTakeaway:
      'Combined 25–26+ HCP with an 8+ card fit is the classic recipe for Game—don’t stop in a partscore when the Fact Sheets add up to 26!',
  },
  {
    id: 'level5-outrank-strain',
    title: 'Outranking at the Same Level',
    level: 5,
    concept:
      'After East opens 1♥, outrank Hearts at the 1-level by bidding 1♠—using official bridge strain rank order (♣ < ♦ < ♥ < ♠ < NT).',
    contributor: 'Handz Curriculum',
    dealer: 'E',
    // N: 8 HCP (4 Spades) | E: 13 HCP (5 Hearts) | S: 12 HCP (5 Spades) | W: 7 HCP (3 Hearts)
    deal: 'N:KT83.94.Q863.K65 92.AKJ83.K74.Q84 AQJ74.T75.A95.J3 65.Q62.JT2.AT972',
    ruleNotes: [
      'In Level 5, each bid names both a level and a strain together (1♣ through 7NT).',
      'Strains rank from lowest to highest: Clubs (♣) < Diamonds (♦) < Hearts (♥) < Spades (♠) < No-Trump (NT). A higher strain outranks a lower strain at the exact same level.',
    ],
    adviceNotes: [
      'East starts with Hearts (1♥), but Spades outrank Hearts—so you can bid 1♠ right over 1♥ without jumping to the 2-level!',
      'With 5 Spades in South + 4 Spades in North (9-card fit) and 20 combined HCP, compete in Spades and enjoy the rank advantage of holding the boss suit.',
    ],
    postHandTakeaway:
      'Because Spades sit above Hearts, Diamonds, and Clubs, holding Spades lets you win competitive auctions one full level cheaper than opponents.',
  },
  {
    id: 'level6-penalty-double',
    title: 'Doubling an Overbid',
    level: 6,
    concept:
      'When opponents bid Hearts and you hold a strong Heart trump stack (K-Q-J-9) sitting right behind the bidder, click Double (X) to maximize defensive points.',
    contributor: 'Handz Curriculum',
    dealer: 'E',
    // N: 5 HCP (♦AJ) | E: 15 HCP (6 Hearts AT8743) | S: 15 HCP (4 Hearts KQJ9 + ♠AK) | W: 5 HCP (2 Hearts)
    deal: 'N:T963.5.AJ84.8542 85.AT8743.K9.AKJ AK72.KQJ9.763.Q7 QJ4.62.QT52.T963',
    ruleNotes: [
      'In Level 6, you can Double (X) an opponent’s active bid to raise the stakes: setting a doubled contract earns 100+ points per undertrick instead of 50.',
      'Doubling works both ways—if opponents make a doubled contract, they earn extra trick points plus a +50 insult bonus, so double only when you expect to defeat them.',
    ],
    adviceNotes: [
      'Look at your Hearts: ♥K-Q-J-9 sits directly behind East’s 6-card Heart suit, plus you hold ♠A-K and partner has ♦A-J!',
      'Instead of bidding your own poor fit, consider clicking Double (X) when East bids Hearts—your four trumps behind declarer will turn East’s suit into a trap.',
    ],
    postHandTakeaway:
      'Long, strong trumps sitting directly behind the opponent who bid that suit are the prime signal for a profitable penalty Double (X).',
  },
  {
    id: 'level9-strategic-reveal',
    title: 'When to Reveal Your Fact Sheet',
    level: 9,
    concept:
      'In Level 9, Fact Sheets start hidden—use Reveal (R) with a modest 10 HCP and 4-card Spade fit so partner can evaluate Game accurately.',
    contributor: 'Handz Curriculum',
    dealer: 'N',
    // N: 15 HCP (5 Spades AKJ82) | E: 8 HCP | S: 10 HCP (4 Spades Q753, singleton Diamond) | W: 7 HCP -> NS 25 HCP, 9 Spades
    deal: 'N:AKJ82.K94.Q85.Q7 T4.QJ82.AJ42.965 Q753.A63.6.KJ842 96.T75.KT973.AT3',
    ruleNotes: [
      'In Level 9, all Fact Sheets start hidden. On your turn during the auction, you may Pass (P), Bid, or Reveal (R) your own Fact Sheet to the table without raising the bidding level.',
      'Starting at Level 9, standard bridge Declarer rules apply: the FIRST partner to name the winning strain becomes Declarer.',
    ],
    adviceNotes: [
      'North opens 1♠, and you hold 10 HCP with 4 Spades and a singleton Diamond—enough to make 4♠ if North has extra strength, without overcommitting blindly.',
      'Click Reveal (R) to show North your exact 4-3-1-5 shape and 10 HCP. Remember opponents see it too, so reveal when accurate game sizing helps your side most!',
    ],
    postHandTakeaway:
      'Strategic Reveal (R) bridges the gap between open Fact Sheets and blind Contract Bridge—share your facts when partner is best positioned to place the final contract.',
  },
];

export function getTeachingHandById(id: string): TeachingHand | undefined {
  return TEACHING_HANDS.find((hand) => hand.id === id);
}
