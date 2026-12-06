import { describe, expect, it } from 'vitest';
import { scoreHand } from '../scoring.js';
import { HandScoreSchema } from '../../protocol.js';
import type { Contract, HandzLevel } from '../../types.js';

describe('scoring', () => {
  it('Levels 1–2: scores flat 50 + 30/trick over 6 for all strains with no game/slam bonus', () => {
    for (const lvl of [1, 2] as const) {
      // 4C made 10 -> 4*30 + 50 = 170 (no minor reduction, no game bonus)
      const s4c = scoreHand({ level: 4, strain: 'C', declarer: 'S' }, 10, 3, { level: lvl });
      expect(s4c.declarerPoints).toBe(170);
      expect(HandScoreSchema.parse(s4c)).toBeTruthy();

      // 1NT +2 (9 tricks) -> 3*30 + 50 = 140
      const s1nt = scoreHand({ level: 1, strain: 'NT', declarer: 'S' }, 9, 4, { level: lvl });
      expect(s1nt.declarerPoints).toBe(140);

      // Down 2 -> -100
      const down2 = scoreHand({ level: 3, strain: 'S', declarer: 'S' }, 7, 6, { level: lvl });
      expect(down2.declarerPoints).toBe(-100);
      expect(down2.ewDelta).toBe(100);
    }
  });

  it('Level 3: adds +250 Game bonus for bidding and making level 4+', () => {
    // Bid 3, take 10 tricks -> 3*30 + 1*30 + 50 = 170 (no game bonus because bid < 4)
    const s3 = scoreHand({ level: 3, strain: 'S', declarer: 'S' }, 10, 3, { level: 3 });
    expect(s3.declarerPoints).toBe(170);

    // Bid 4, take 10 tricks -> 4*30 + 50 + 250 = 420
    const s4 = scoreHand({ level: 4, strain: 'D', declarer: 'S' }, 10, 3, { level: 3 });
    expect(s4.declarerPoints).toBe(420);
  });

  it('Levels 4–5 (and default level 4): scores NT, Major, Minor, Game, and Slams accurately', () => {
    expect(scoreHand({ level: 1, strain: 'NT', declarer: 'S' }, 7, 6).declarerPoints).toBe(90);
    expect(scoreHand({ level: 1, strain: 'NT', declarer: 'S' }, 7, 6, { level: 4 }).declarerPoints).toBe(90);
    expect(scoreHand({ level: 1, strain: 'NT', declarer: 'S' }, 8, 5, { level: 4 }).declarerPoints).toBe(120);
    expect(scoreHand({ level: 3, strain: 'NT', declarer: 'N' }, 9, 4, { level: 4 }).declarerPoints).toBe(400);
    expect(scoreHand({ level: 6, strain: 'NT', declarer: 'S' }, 12, 1, { level: 4 }).declarerPoints).toBe(990);
    expect(scoreHand({ level: 7, strain: 'NT', declarer: 'E' }, 0, 13, { level: 4 }).declarerPoints).toBe(1520);

    expect(scoreHand({ level: 2, strain: 'H', declarer: 'S' }, 8, 5, { level: 5 }).declarerPoints).toBe(110);
    expect(scoreHand({ level: 4, strain: 'S', declarer: 'S' }, 10, 3, { level: 5 }).declarerPoints).toBe(420);
    expect(scoreHand({ level: 4, strain: 'S', declarer: 'S' }, 11, 2, { level: 5 }).declarerPoints).toBe(450);
    expect(scoreHand({ level: 3, strain: 'C', declarer: 'S' }, 9, 4, { level: 5 }).declarerPoints).toBe(110);
    expect(scoreHand({ level: 5, strain: 'D', declarer: 'W' }, 2, 11, { level: 5 }).declarerPoints).toBe(400);
    expect(scoreHand({ level: 6, strain: 'S', declarer: 'S' }, 12, 1, { level: 5 }).declarerPoints).toBe(980);
    expect(scoreHand({ level: 7, strain: 'C', declarer: 'S' }, 13, 0, { level: 5 }).declarerPoints).toBe(1440);
  });

  it('Level 6: scores non-vulnerable Doubles (X) and Redoubles (XX) accurately', () => {
    // 2S X made 8 -> 120 + 50 (making) + 50 (insult) + 250 (game) = 470
    const s2sx = scoreHand(
      { level: 2, strain: 'S', declarer: 'S', doubled: 'X' },
      8,
      5,
      { level: 6 },
    );
    expect(s2sx.declarerPoints).toBe(470);

    // 1S XX made 7 -> 120 + 50 + 100 + 250 = 520
    const s1sxx = scoreHand(
      { level: 1, strain: 'S', declarer: 'S', doubled: 'XX' },
      7,
      6,
      { level: 6 },
    );
    expect(s1sxx.declarerPoints).toBe(520);

    // Non-vul doubled undertricks: 100, 300, 500, 800, 1100
    const expectedNVX = [100, 300, 500, 800, 1100];
    expectedNVX.forEach((pen, idx) => {
      const under = idx + 1;
      const res = scoreHand(
        { level: 4, strain: 'S', declarer: 'S', doubled: 'X' },
        10 - under,
        3 + under,
        { level: 6 },
      );
      expect(res.declarerPoints).toBe(-pen);
      expect(res.ewDelta).toBe(pen);
    });

    // Non-vul redoubled undertricks = 2x doubled
    const down2xx = scoreHand(
      { level: 4, strain: 'S', declarer: 'S', doubled: 'XX' },
      8,
      5,
      { level: 6 },
    );
    expect(down2xx.declarerPoints).toBe(-600);
  });

  it('Levels 7–10: scores vulnerable Game, Slams (manual 2210 example), X/XX, and Vul penalties', () => {
    // Manual p. 11 example: Vul 7S = 210 + 50 + 450 + 750 + 750 = 2210
    const vul7s = scoreHand(
      { level: 7, strain: 'S', declarer: 'S', doubled: 'none', vulnerable: true },
      13,
      0,
      { level: 7, vulnerability: 'NS' },
    );
    expect(vul7s.declarerPoints).toBe(2210);
    expect(HandScoreSchema.parse(vul7s)).toBeTruthy();

    // Vul 3NT X +1 (10 tricks) -> 200 + 200 (ot) + 50 + 50 + 450 = 950
    const vul3ntx = scoreHand(
      { level: 3, strain: 'NT', declarer: 'S', doubled: 'X', vulnerable: true },
      10,
      3,
      { level: 7, vulnerability: 'both' },
    );
    expect(vul3ntx.declarerPoints).toBe(950);

    // Vul undoubled down 2 -> -200
    const vulDown2 = scoreHand(
      { level: 4, strain: 'H', declarer: 'S', vulnerable: true },
      8,
      5,
      { level: 7, vulnerability: 'NS' },
    );
    expect(vulDown2.declarerPoints).toBe(-200);

    // Vul doubled undertricks: 200, 500, 800, 1100
    const expectedVX = [200, 500, 800, 1100];
    expectedVX.forEach((pen, idx) => {
      const under = idx + 1;
      const res = scoreHand(
        { level: 4, strain: 'S', declarer: 'S', doubled: 'X', vulnerable: true },
        10 - under,
        3 + under,
        { level: 7, vulnerability: 'NS' },
      );
      expect(res.declarerPoints).toBe(-pen);
    });

    // Vul redoubled down 2 -> -1000
    const vulDown2xx = scoreHand(
      { level: 4, strain: 'S', declarer: 'S', doubled: 'XX', vulnerable: true },
      8,
      5,
      { level: 10, vulnerability: 'NS' },
    );
    expect(vulDown2xx.declarerPoints).toBe(-1000);
  });

  it('breakdown items always sum exactly to declarerPoints across all levels', () => {
    const cases: Array<[Contract, number, number, HandzLevel]> = [
      [{ level: 1, strain: 'C', declarer: 'S' }, 9, 4, 1],
      [{ level: 1, strain: 'C', declarer: 'S' }, 9, 4, 2],
      [{ level: 4, strain: 'D', declarer: 'S' }, 11, 2, 3],
      [{ level: 3, strain: 'NT', declarer: 'N' }, 11, 2, 4],
      [{ level: 6, strain: 'H', declarer: 'W' }, 1, 12, 5],
      [{ level: 2, strain: 'S', declarer: 'S', doubled: 'X' }, 9, 4, 6],
      [{ level: 7, strain: 'S', declarer: 'E', vulnerable: true }, 0, 13, 7],
      [{ level: 4, strain: 'S', declarer: 'S', doubled: 'XX', vulnerable: true }, 7, 6, 9],
      [{ level: 4, strain: 'S', declarer: 'S', doubled: 'XX', vulnerable: true }, 7, 6, 10],
    ];

    for (const [contract, ns, ew, level] of cases) {
      const score = scoreHand(contract, ns, ew, { level });
      const sum = score.breakdown.reduce((acc, item) => acc + item.points, 0);
      expect(sum).toBe(score.declarerPoints);
    }
  });
});
