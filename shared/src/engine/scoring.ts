import type {
  Contract,
  DoubledState,
  HandScore,
  HandzLevel,
  Partnership,
  ScoreBreakdownItem,
  Seat,
  Strain,
  Vulnerability,
} from '../types.js';
import { getLevelConfig, isSideVulnerable } from './levels.js';

export interface ScoreHandOptions {
  level?: HandzLevel;
  vulnerability?: Vulnerability;
}

function getPartnership(seat: Seat): Partnership {
  return seat === 'N' || seat === 'S' ? 'NS' : 'EW';
}

function isMinor(strain: Strain): boolean {
  return strain === 'C' || strain === 'D';
}

function strainLabel(strain: Strain): string {
  switch (strain) {
    case 'S':
      return '♠';
    case 'H':
      return '♥';
    case 'D':
      return '♦';
    case 'C':
      return '♣';
    case 'NT':
      return 'NT';
  }
}

function computeDoubledUndertrickPenalty(
  undertricks: number,
  vulnerable: boolean,
  doubled: DoubledState,
): number {
  if (undertricks <= 0) return 0;

  if (doubled === 'none') {
    return undertricks * (vulnerable ? 100 : 50);
  }

  let penalty: number;
  if (vulnerable) {
    // Vul doubled: 200 for 1st, 300 for each additional
    penalty = 200 + Math.max(0, undertricks - 1) * 300;
  } else {
    // Non-vul doubled: 100 for 1st, 200 for 2nd & 3rd, 300 for 4th+
    if (undertricks === 1) {
      penalty = 100;
    } else if (undertricks === 2) {
      penalty = 300;
    } else if (undertricks === 3) {
      penalty = 500;
    } else {
      penalty = 500 + (undertricks - 3) * 300;
    }
  }

  return doubled === 'XX' ? penalty * 2 : penalty;
}

/**
 * Computes Handz score with itemized additive breakdown matching the active level:
 *
 * - Levels 1–2 (`level1_flat`):
 *   - Made: 30/trick over 6 + 50 making bonus (flat for all strains)
 *   - Down: -50/undertrick
 * - Level 3 (`level2_game`):
 *   - Same as Levels 1–2 + 250 Game bonus for bidding & making level 4+
 * - Levels 4–5 (`level3_strains_slams`):
 *   - Minors 20/trick, Majors 30/trick, NT +10; +50 making; +250 Game (trick score >= 100);
 *     +500 Small Slam (bid 6); +500 additional Grand Slam (bid 7)
 * - Levels 6–10 (`full_bridge`):
 *   - Adds Double (×2) / Redouble (×4) trick score, insult bonus (+50 X / +100 XX),
 *     doubled overtricks & escalating undertricks, and Vulnerability (Level 7+):
 *     Vul Game +450, Vul Small Slam +750, Vul Grand Slam +750, Vul penalties & overtricks.
 */
export function scoreHand(
  contract: Contract,
  nsTricks: number,
  ewTricks: number,
  options: ScoreHandOptions = {},
): HandScore {
  const level: HandzLevel = options.level ?? 4;
  const config = getLevelConfig(level);
  const declarerSide = getPartnership(contract.declarer);
  const targetTricks = 6 + contract.level;
  const tricksWon = declarerSide === 'NS' ? nsTricks : ewTricks;
  const made = tricksWon >= targetTricks;
  const overtricks = made ? tricksWon - targetTricks : 0;
  const undertricks = made ? 0 : targetTricks - tricksWon;

  const doubled: DoubledState =
    config.scoringTier === 'full_bridge' ? (contract.doubled ?? 'none') : 'none';
  const vulnerable: boolean =
    config.hasVulnerability
      ? contract.vulnerable !== undefined
        ? contract.vulnerable
        : options.vulnerability !== undefined
          ? isSideVulnerable(options.vulnerability, declarerSide)
          : false
      : false;

  const breakdown: ScoreBreakdownItem[] = [];
  let declarerPoints = 0;

  const doubledSuffix =
    doubled === 'XX' ? ' XX' : doubled === 'X' ? ' X' : '';
  const contractTag = `${contract.level}${strainLabel(contract.strain)}${doubledSuffix}`;

  if (made) {
    if (
      config.scoringTier === 'level1_flat' ||
      config.scoringTier === 'level2_game'
    ) {
      const contractPoints = contract.level * 30;
      breakdown.push({
        label: `Contract tricks (${contractTag})`,
        points: contractPoints,
      });
      declarerPoints += contractPoints;

      if (overtricks > 0) {
        const overtrickPoints = overtricks * 30;
        breakdown.push({
          label:
            overtricks === 1 ? 'Overtrick (+1)' : `Overtricks (+${overtricks})`,
          points: overtrickPoints,
        });
        declarerPoints += overtrickPoints;
      }

      breakdown.push({ label: 'Making bonus', points: 50 });
      declarerPoints += 50;

      if (config.scoringTier === 'level2_game' && contract.level >= 4) {
        breakdown.push({ label: 'Game bonus (level 4+)', points: 250 });
        declarerPoints += 250;
      }
    } else {
      // Levels 4–5 (`level3_strains_slams`) & Levels 6–10 (`full_bridge`)
      const minor = isMinor(contract.strain);
      const perTrick = minor ? 20 : 30;
      const baseTrickPoints =
        contract.level * perTrick + (contract.strain === 'NT' ? 10 : 0);
      const multiplier = doubled === 'XX' ? 4 : doubled === 'X' ? 2 : 1;
      const trickPoints = baseTrickPoints * multiplier;

      const trickLabel =
        doubled !== 'none'
          ? `Contract tricks (${contractTag}, ×${multiplier})`
          : contract.strain === 'NT'
            ? `Contract tricks (${contractTag}, incl. +10 NT)`
            : `Contract tricks (${contractTag})`;

      breakdown.push({ label: trickLabel, points: trickPoints });
      declarerPoints += trickPoints;

      if (overtricks > 0) {
        const perOvertrick =
          doubled === 'XX'
            ? vulnerable
              ? 400
              : 200
            : doubled === 'X'
              ? vulnerable
                ? 200
                : 100
              : perTrick;
        const overtrickPoints = overtricks * perOvertrick;
        breakdown.push({
          label:
            overtricks === 1 ? 'Overtrick (+1)' : `Overtricks (+${overtricks})`,
          points: overtrickPoints,
        });
        declarerPoints += overtrickPoints;
      }

      // Handz additive bonuses: +50 making + (+250 NV / +450 V game) + slams
      breakdown.push({ label: 'Making bonus', points: 50 });
      declarerPoints += 50;

      if (doubled === 'X') {
        breakdown.push({ label: 'Doubled contract bonus', points: 50 });
        declarerPoints += 50;
      } else if (doubled === 'XX') {
        breakdown.push({ label: 'Redoubled contract bonus', points: 100 });
        declarerPoints += 100;
      }

      if (trickPoints >= 100) {
        const gameBonus = vulnerable ? 450 : 250;
        breakdown.push({
          label: vulnerable ? 'Game bonus (Vul)' : 'Game bonus',
          points: gameBonus,
        });
        declarerPoints += gameBonus;
      }

      if (contract.level >= 6) {
        const smallSlam = vulnerable ? 750 : 500;
        breakdown.push({
          label: vulnerable ? 'Small slam bonus (Vul)' : 'Small slam bonus',
          points: smallSlam,
        });
        declarerPoints += smallSlam;
      }

      if (contract.level === 7) {
        const grandSlam = vulnerable ? 750 : 500;
        breakdown.push({
          label: vulnerable ? 'Grand slam bonus (Vul)' : 'Grand slam bonus',
          points: grandSlam,
        });
        declarerPoints += grandSlam;
      }
    }
  } else {
    const penalty = computeDoubledUndertrickPenalty(
      undertricks,
      vulnerable,
      doubled,
    );
    declarerPoints = -penalty;
    const tagParts: string[] = [];
    if (vulnerable) tagParts.push('Vul');
    if (doubled !== 'none') tagParts.push(doubled);
    const suffix = tagParts.length > 0 ? `, ${tagParts.join(' ')}` : '';
    breakdown.push({
      label:
        undertricks === 1
          ? `Undertrick (-1${suffix})`
          : `Undertricks (-${undertricks}${suffix})`,
      points: declarerPoints,
    });
  }

  let nsDelta = 0;
  let ewDelta = 0;

  if (made) {
    if (declarerSide === 'NS') {
      nsDelta = declarerPoints;
    } else {
      ewDelta = declarerPoints;
    }
  } else {
    const defenderPoints = Math.abs(declarerPoints);
    if (declarerSide === 'NS') {
      ewDelta = defenderPoints;
    } else {
      nsDelta = defenderPoints;
    }
  }

  return {
    contract: {
      ...contract,
      doubled,
      vulnerable,
    },
    declarerSide,
    targetTricks,
    tricksWon,
    made,
    overtricks,
    undertricks,
    declarerPoints,
    nsDelta,
    ewDelta,
    breakdown,
  };
}
