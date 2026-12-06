import type {
  FactSheetMode,
  HandzLevel,
  LevelConfig,
  Partnership,
  Vulnerability,
} from '../types.js';

export const LEVEL_CONFIGS: Record<HandzLevel, LevelConfig> = {
  1: {
    level: 1,
    title: 'Trick Play & Live Counts',
    tagline: 'Play right away with large, live-decrementing suit counts.',
    factSheetMode: 'suits_only',
    liveSuitCounts: true,
    prominentSuitCounts: true,
    auctionKind: 'none',
    allowDoubleRedouble: false,
    hasVulnerability: false,
    declarerRule: 'final_bidder',
    scoringTier: 'level1_flat',
    showBiddingGuide: false,
  },
  2: {
    level: 2,
    title: 'Suit Counts & Bidding',
    tagline: 'Open starting suit lengths, 1–7 level bidding, flat trick scoring.',
    factSheetMode: 'suits_only',
    liveSuitCounts: false,
    prominentSuitCounts: false,
    auctionKind: 'level_only',
    allowDoubleRedouble: false,
    hasVulnerability: false,
    declarerRule: 'final_bidder',
    scoringTier: 'level1_flat',
    showBiddingGuide: false,
  },
  3: {
    level: 3,
    title: 'HCP & Game Bonus',
    tagline: 'High Card Points on Fact Sheets plus +250 Game bonus at 4+.',
    factSheetMode: 'full_open',
    liveSuitCounts: false,
    prominentSuitCounts: false,
    auctionKind: 'level_only',
    allowDoubleRedouble: false,
    hasVulnerability: false,
    declarerRule: 'final_bidder',
    scoringTier: 'level2_game',
    showBiddingGuide: false,
  },
  4: {
    level: 4,
    title: 'Strains & Slams',
    tagline: 'Minor/Major/NT scoring (3NT, 4M, 5m games) & Slam bonuses.',
    factSheetMode: 'full_open',
    liveSuitCounts: false,
    prominentSuitCounts: false,
    auctionKind: 'level_only',
    allowDoubleRedouble: false,
    hasVulnerability: false,
    declarerRule: 'final_bidder',
    scoringTier: 'level3_strains_slams',
    showBiddingGuide: false,
  },
  5: {
    level: 5,
    title: 'Level & Strain',
    tagline: 'Bid level + strain directly (1♣ through 7NT) in suit rank order.',
    factSheetMode: 'full_open',
    liveSuitCounts: false,
    prominentSuitCounts: false,
    auctionKind: 'level_strain',
    allowDoubleRedouble: false,
    hasVulnerability: false,
    declarerRule: 'final_bidder',
    scoringTier: 'level3_strains_slams',
    showBiddingGuide: false,
  },
  6: {
    level: 6,
    title: 'Doubles & Redoubles',
    tagline: 'Challenge opponents with Double (X) and Redouble (XX).',
    factSheetMode: 'full_open',
    liveSuitCounts: false,
    prominentSuitCounts: false,
    auctionKind: 'level_strain',
    allowDoubleRedouble: true,
    hasVulnerability: false,
    declarerRule: 'final_bidder',
    scoringTier: 'full_bridge',
    showBiddingGuide: false,
  },
  7: {
    level: 7,
    title: 'Vulnerability',
    tagline: 'Board vulnerability rotation & complete duplicate bridge scoring.',
    factSheetMode: 'full_open',
    liveSuitCounts: false,
    prominentSuitCounts: false,
    auctionKind: 'level_strain',
    allowDoubleRedouble: true,
    hasVulnerability: true,
    declarerRule: 'final_bidder',
    scoringTier: 'full_bridge',
    showBiddingGuide: false,
  },
  8: {
    level: 8,
    title: 'Memory Flip',
    tagline: 'Fact Sheets flip hidden after Trick 1 to train card counting.',
    factSheetMode: 'hide_after_trick_1',
    liveSuitCounts: false,
    prominentSuitCounts: false,
    auctionKind: 'level_strain',
    allowDoubleRedouble: true,
    hasVulnerability: true,
    declarerRule: 'final_bidder',
    scoringTier: 'full_bridge',
    showBiddingGuide: false,
  },
  9: {
    level: 9,
    title: 'Pass, Bid, Reveal',
    tagline: 'Fact Sheets start hidden; reveal strategically & 1st bidder declares.',
    factSheetMode: 'reveal_action',
    liveSuitCounts: false,
    prominentSuitCounts: false,
    auctionKind: 'level_strain',
    allowDoubleRedouble: true,
    hasVulnerability: true,
    declarerRule: 'first_strain_bidder',
    scoringTier: 'full_bridge',
    showBiddingGuide: false,
  },
  10: {
    level: 10,
    title: 'Bridge Graduation',
    tagline: 'Full Contract Bridge with no Fact Sheets & optional Bidding Guide.',
    factSheetMode: 'none',
    liveSuitCounts: false,
    prominentSuitCounts: false,
    auctionKind: 'level_strain',
    allowDoubleRedouble: true,
    hasVulnerability: true,
    declarerRule: 'first_strain_bidder',
    scoringTier: 'full_bridge',
    showBiddingGuide: true,
  },
};

export function getLevelConfig(level: HandzLevel): LevelConfig {
  return LEVEL_CONFIGS[level];
}

/**
 * Standard 16-board duplicate bridge vulnerability cycle (1-indexed).
 * Board 1: None, 2: NS, 3: EW, 4: Both, 5: NS, 6: EW, 7: Both, 8: None,
 * Board 9: EW, 10: Both, 11: None, 12: NS, 13: Both, 14: None, 15: NS, 16: EW.
 */
const DUPLICATE_VULNERABILITY_CYCLE: readonly Vulnerability[] = [
  'none',
  'NS',
  'EW',
  'both',
  'NS',
  'EW',
  'both',
  'none',
  'EW',
  'both',
  'none',
  'NS',
  'both',
  'none',
  'NS',
  'EW',
];

export function getBoardVulnerability(dealNumber: number): Vulnerability {
  const idx = (((Math.trunc(dealNumber) - 1) % 16) + 16) % 16;
  return DUPLICATE_VULNERABILITY_CYCLE[idx] ?? 'none';
}

export function isSideVulnerable(
  vulnerability: Vulnerability,
  side: Partnership,
): boolean {
  return vulnerability === 'both' || vulnerability === side;
}

export function factSheetShowsHcp(mode: FactSheetMode): boolean {
  return mode !== 'suits_only' && mode !== 'none';
}
