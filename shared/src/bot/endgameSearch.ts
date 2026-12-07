import {
  RANKS,
  SEATS,
  SUITS,
  type Card,
  type Partnership,
  type Rank,
  type SanitizedGameView,
  type Seat,
  type Strain,
  type Suit,
  type TrickPlay,
} from '../types.js';
import { cardEquals, cardHcp, cardKey, mulberry32 } from '../engine/deck.js';
import { getLevelConfig } from '../engine/levels.js';
import { parseContractBid } from '../engine/auction.js';
import { partnerOf, partnershipOf } from '../engine/rules.js';
import { scoreHand } from '../engine/scoring.js';
import type { CardTracker } from './cardTracker.js';

export const ENDGAME_MAX_TRICKS = 6;
export const ENDGAME_COACH_MAX_TRICKS = 7;

const SEAT_TO_IDX: Record<Seat, number> = { N: 0, E: 1, S: 2, W: 3 };
const SUIT_TO_IDX: Record<Suit, number> = { S: 0, H: 1, D: 2, C: 3 };

// ============================================================================
// Precomputed Bitboard Tables, Zobrist Keys & Reusable Transposition Table
// ============================================================================

const POPCOUNT13 = new Uint8Array(8192);
for (let i = 1; i < 8192; i++) {
  POPCOUNT13[i] = (POPCOUNT13[i >> 1]! + (i & 1)) & 0xff;
}

// High-card-point lookup for bit position 0..12 (ranks 2..14)
const BIT_HCP = new Uint8Array([0, 0, 0, 0, 0, 0, 0, 0, 0, 1, 2, 3, 4]);

// Deterministic 64-bit Zobrist keys (split into two 32-bit ints, zero BigInt alloc)
const ZOBRIST_LO = new Int32Array(4 * 52);
const ZOBRIST_HI = new Int32Array(4 * 52);
const TURN_ZOBRIST_LO = new Int32Array(4);
const TURN_ZOBRIST_HI = new Int32Array(4);
{
  const rng = mulberry32(0x9e3779b9);
  for (let i = 0; i < ZOBRIST_LO.length; i++) {
    ZOBRIST_LO[i] = Math.floor(rng() * 0x100000000) | 0;
    ZOBRIST_HI[i] = Math.floor(rng() * 0x100000000) | 0;
  }
  for (let s = 0; s < 4; s++) {
    TURN_ZOBRIST_LO[s] = Math.floor(rng() * 0x100000000) | 0;
    TURN_ZOBRIST_HI[s] = Math.floor(rng() * 0x100000000) | 0;
  }
}

// Per-world Transposition Table (reused across all root candidates in a world,
// cleared in O(1) via generation bump between worlds).
const TT_SIZE = 1 << 15; // 32768 entries
const TT_MASK = TT_SIZE - 1;
const ttKeyLo = new Int32Array(TT_SIZE);
const ttKeyHi = new Int32Array(TT_SIZE);
const ttGen = new Uint32Array(TT_SIZE);
const ttBounds = new Uint8Array(TT_SIZE); // (upper << 4) | lower
const ttBestMove = new Uint8Array(TT_SIZE);
let ttGeneration = 1;

function clearTT(): void {
  ttGeneration = (ttGeneration + 1) >>> 0;
  if (ttGeneration === 0) {
    ttGen.fill(0);
    ttGeneration = 1;
  }
}

// Pre-allocated recursion scratch buffers (zero heap allocation inside search!)
const MAX_PLY = 32;
const MOVE_STRIDE = 16;
const MOVE_BUF = new Uint8Array(MAX_PLY * MOVE_STRIDE);
const SCORE_BUF = new Int16Array(MAX_PLY * MOVE_STRIDE);

// Mutable search state (single-threaded JS, zero per-node object allocations)
const searchHands = new Int32Array(16);
const trickSuitMasks = new Int32Array(4);
let searchHashLo = 0;
let searchHashHi = 0;
let searchTrump = -1;
let searchMaxSide = 0;
let searchNodesLeft = 0;
let searchDeadlineMs = 0;
let searchAborted = false;

// QuickTricks output registers (avoids returning tuples/objects)
let qtOutMin = 0;
let qtOutMax = 0;

// Reusable DP scratch buffer for exact HCP subset sampling
// Max dimensions: (n+1 <= 13) * (k+1 <= 13) * (targetHcp+1 <= 41) = 6929
const HCP_DP_BUF = new Uint32Array(13 * 13 * 41);

function nowMs(): number {
  const perf = (globalThis as { performance?: { now(): number } }).performance;
  return perf ? perf.now() : Date.now();
}

// ============================================================================
// Pure Bitwise Equivalence Pruning & Card Bitboard Helpers
// ============================================================================

/**
 * Pure bitwise equivalence pruning within a single suit:
 * Collapses touching cards in `myMask` that have no separating active bit in
 * `sepMask` (`otherHands | trickSuitMask`) into the lowest representative bit.
 */
function pruneSuitMaskLow(myMask: number, sepMask: number): number {
  if ((myMask & (myMask - 1)) === 0) return myMask; // 0 or 1 card
  let prevBit = myMask & -myMask;
  let out = prevBit;
  let rem = myMask ^ prevBit;
  while (rem !== 0) {
    const curBit = rem & -rem;
    rem ^= curBit;
    // (curBit - (prevBit << 1)) is the exact bitmask strictly between prevBit and curBit
    if (((curBit - (prevBit << 1)) & sepMask) !== 0) {
      out |= curBit;
    }
    prevBit = curBit;
  }
  return out;
}

/**
 * Collapses touching cards in the same suit (where no unplayed card lies strictly
 * between them) into a single representative card so alpha-beta never searches
 * strategically identical plays.
 */
export function pruneEquivalentCards(
  legalCards: readonly Card[],
  unplayedBySuit: Record<Suit, readonly Rank[]>,
): Card[] {
  if (legalCards.length <= 1) return [...legalCards];

  let legal0 = 0;
  let legal1 = 0;
  let legal2 = 0;
  let legal3 = 0;
  for (let i = 0; i < legalCards.length; i++) {
    const c = legalCards[i]!;
    const bit = 1 << (c.rank - 2);
    if (c.suit === 'S') legal0 |= bit;
    else if (c.suit === 'H') legal1 |= bit;
    else if (c.suit === 'D') legal2 |= bit;
    else legal3 |= bit;
  }

  const legalMasks = [legal0, legal1, legal2, legal3];
  const distinct: Card[] = [];

  for (let s = 0; s < 4; s++) {
    const myMask = legalMasks[s]!;
    if (myMask === 0) continue;
    const suit = SUITS[s]!;
    const unplayed = unplayedBySuit[suit];
    let unplayedMask = 0;
    for (let i = 0; i < unplayed.length; i++) {
      unplayedMask |= 1 << (unplayed[i]! - 2);
    }
    const sepMask = unplayedMask & ~myMask;
    let pruned = pruneSuitMaskLow(myMask, sepMask);
    while (pruned !== 0) {
      const lsb = pruned & -pruned;
      pruned ^= lsb;
      const bit = 31 - Math.clz32(lsb);
      distinct.push({ suit, rank: (bit + 2) as Rank });
    }
  }

  return distinct;
}

/**
 * Counts bits in `mask` strictly higher than the highest bit in `oppMask`.
 */
function countBitsAbove(mask: number, oppMask: number): number {
  if (mask === 0) return 0;
  if (oppMask === 0) return POPCOUNT13[mask]!;
  const topOpp = 31 - Math.clz32(oppMask);
  return POPCOUNT13[mask >>> (topOpp + 1)]!;
}

/**
 * Packs a Record<Seat, readonly Card[]> into an Int32Array(16) bitboard.
 */
export function packHandsBitboard(
  hands: Record<Seat, readonly Card[]>,
  target = new Int32Array(16),
): Int32Array {
  target.fill(0);
  for (let s = 0; s < 4; s++) {
    const seat = SEATS[s]!;
    const list = hands[seat];
    const base = s << 2;
    for (let i = 0; i < list.length; i++) {
      const c = list[i]!;
      target[base | SUIT_TO_IDX[c.suit]]! |= 1 << (c.rank - 2);
    }
  }
  return target;
}

/**
 * Unpacks an Int32Array(16) bitboard back into Record<Seat, Card[]>.
 */
export function unpackHandsBitboard(bits: Int32Array): Record<Seat, Card[]> {
  const out: Record<Seat, Card[]> = { N: [], E: [], S: [], W: [] };
  for (let s = 0; s < 4; s++) {
    const seat = SEATS[s]!;
    const base = s << 2;
    for (let su = 0; su < 4; su++) {
      let m = bits[base | su]!;
      const suit = SUITS[su]!;
      while (m !== 0) {
        const bit = 31 - Math.clz32(m);
        m ^= 1 << bit;
        out[seat].push({ suit, rank: (bit + 2) as Rank });
      }
    }
  }
  return out;
}

// ============================================================================
// Bitboard Double-Dummy Alpha-Beta Solver (Zero-Alloc Recursion)
// ============================================================================

/**
 * Resolves the final trick (remTricks === 1, trickLen === 0) directly in O(1)
 * without recursion.
 */
function resolveLastTrick(leader: number): number {
  const lBase = leader << 2;
  let leadSuit = 0;
  let leadBit = 0;
  for (let s = 0; s < 4; s++) {
    const m = searchHands[lBase | s]!;
    if (m !== 0) {
      leadSuit = s;
      leadBit = 31 - Math.clz32(m);
      break;
    }
  }

  let winSeat = leader;
  let winStr = leadSuit === searchTrump ? 16 + leadBit : leadBit + 1;

  for (let off = 1; off < 4; off++) {
    const seat = (leader + off) & 3;
    const base = seat << 2;
    let m = searchHands[base | leadSuit]!;
    let str = 0;
    if (m !== 0) {
      const bit = 31 - Math.clz32(m);
      str = leadSuit === searchTrump ? 16 + bit : bit + 1;
    } else if (searchTrump >= 0) {
      m = searchHands[base | searchTrump]!;
      if (m !== 0) {
        const bit = 31 - Math.clz32(m);
        str = 16 + bit;
      }
    }
    if (str > winStr) {
      winStr = str;
      winSeat = seat;
    }
  }

  return (winSeat & 1) === searchMaxSide ? 1 : 0;
}

/**
 * Computes 100% sound lower and upper bounds (`qtOutMin`, `qtOutMax`) on the
 * remaining tricks `searchMaxSide` will win from a trick-boundary position
 * (`trickLen === 0`, `remTricks >= 2`).
 */
function computeQuickTricksBounds(leader: number, remTricks: number): void {
  const partner = leader ^ 2;
  const lho = (leader + 1) & 3;
  const rho = (leader + 3) & 3;
  const lBase = leader << 2;
  const pBase = partner << 2;
  const o1Base = lho << 2;
  const o2Base = rho << 2;

  let lb = 0; // guaranteed tricks for leader's side
  let ub = remTricks; // max tricks for leader's side

  const trump = searchTrump;
  let oppTrumps = 0;

  if (trump >= 0) {
    const lT = searchHands[lBase | trump]!;
    const pT = searchHands[pBase | trump]!;
    const o1T = searchHands[o1Base | trump]!;
    const o2T = searchHands[o2Base | trump]!;
    const ourT = lT | pT;
    oppTrumps = o1T | o2T;

    // Master trumps in a single hand are 100% unbeatable on distinct tricks
    const ourMasterL = countBitsAbove(lT, oppTrumps);
    const ourMasterP = countBitsAbove(pT, oppTrumps);
    const ourMaster = ourMasterL > ourMasterP ? ourMasterL : ourMasterP;
    if (ourMaster > lb) lb = ourMaster;

    const oppMaster1 = countBitsAbove(o1T, ourT);
    const oppMaster2 = countBitsAbove(o2T, ourT);
    const oppMaster = oppMaster1 > oppMaster2 ? oppMaster1 : oppMaster2;
    if (remTricks - oppMaster < ub) ub = remTricks - oppMaster;
  }

  if (trump < 0 || oppTrumps === 0) {
    // NT or opponents have zero trumps: no opponent ruffs possible.
    const lT = trump >= 0 ? searchHands[lBase | trump]! : 0;
    const pT = trump >= 0 ? searchHands[pBase | trump]! : 0;
    let leaderSelfCash = 0;
    let partnerAllCash = 0;
    let canWinOne = lT !== 0;

    for (let s = 0; s < 4; s++) {
      const mL = searchHands[lBase | s]!;
      const mP = searchHands[pBase | s]!;
      const mO = searchHands[o1Base | s]! | searchHands[o2Base | s]!;

      if (mL !== 0) {
        if (pT === 0) {
          // Partner holds no trumps, so partner cannot be forced to ruff leader's winners
          leaderSelfCash += countBitsAbove(mL, mO | mP);
        }
        const topOur = mL | mP;
        if (
          mO === 0 ||
          31 - Math.clz32(topOur) > 31 - Math.clz32(mO) ||
          (trump >= 0 && s !== trump && mP === 0 && pT !== 0)
        ) {
          canWinOne = true;
        }
      }
      if (mP !== 0 && lT === 0) {
        partnerAllCash += countBitsAbove(mP, mO | mL);
      }
    }

    if (pT === 0 && leaderSelfCash > lb) lb = leaderSelfCash;

    // Check immediate 1-trick transfer to partner when leader holds no trumps
    // (so leader cannot be forced to ruff partner's side-suit cashers)
    if (lT === 0 && partnerAllCash + 1 > lb) {
      for (let s = 0; s < 4; s++) {
        const mL = searchHands[lBase | s]!;
        const mP = searchHands[pBase | s]!;
        if (mL === 0 || mP === 0) continue;
        const mO = searchHands[o1Base | s]! | searchHands[o2Base | s]!;
        const topP = 31 - Math.clz32(mP);
        const lowL = 31 - Math.clz32(mL & -mL);
        if (topP > lowL && (mO === 0 || topP > 31 - Math.clz32(mO))) {
          const topL = 31 - Math.clz32(mL);
          const alreadyCounted = topP > topL;
          const transferCash = alreadyCounted
            ? partnerAllCash
            : partnerAllCash + 1;
          if (transferCash > lb) lb = transferCash;
        }
      }
    }

    if (canWinOne) {
      if (lb < 1) lb = 1;
    } else {
      if (remTricks - 1 < ub) ub = remTricks - 1;
    }
  } else {
    // Trump contract with opponents still holding trumps
    const o1T = searchHands[o1Base | trump]!;
    const o2T = searchHands[o2Base | trump]!;
    const pT = searchHands[pBase | trump]!;
    const topOppTrump = 31 - Math.clz32(oppTrumps);
    let canWinOne = false;
    let guaranteedOne = false;

    for (let s = 0; s < 4; s++) {
      const mL = searchHands[lBase | s]!;
      if (mL === 0) continue;
      const mP = searchHands[pBase | s]!;
      const mO1 = searchHands[o1Base | s]!;
      const mO2 = searchHands[o2Base | s]!;
      const mO = mO1 | mO2;

      if (s === trump) {
        if (mO === 0 || (31 - Math.clz32(mL | mP)) > topOppTrump) {
          canWinOne = true;
          guaranteedOne = true;
        }
      } else {
        const lhoCanRuff = mO1 === 0 && o1T !== 0;
        const rhoCanRuff = mO2 === 0 && o2T !== 0;
        const partnerCanRuff = mP === 0 && pT !== 0;
        const beatsSuit = mO === 0 || (31 - Math.clz32(mL | mP)) > (31 - Math.clz32(mO));

        if (beatsSuit || partnerCanRuff) {
          canWinOne = true;
          if (!lhoCanRuff && !rhoCanRuff) {
            guaranteedOne = true;
          } else if (partnerCanRuff && (31 - Math.clz32(pT)) > topOppTrump) {
            guaranteedOne = true;
          }
        }
      }
    }

    if (guaranteedOne && lb < 1) lb = 1;
    if (!canWinOne && remTricks - 1 < ub) ub = remTricks - 1;
  }

  if (lb > remTricks) lb = remTricks;
  if (ub < lb) ub = lb;

  if ((leader & 1) === searchMaxSide) {
    qtOutMin = lb;
    qtOutMax = ub;
  } else {
    qtOutMin = remTricks - ub;
    qtOutMax = remTricks - lb;
  }
}

/**
 * Fast quick-tricks static estimate used ONLY when node/time budget runs out.
 * Always clamped strictly to proven bounds `[lo, hi]`.
 */
function staticEstimateFromTrickBoundary(
  leader: number,
  remTricks: number,
  lo: number,
  hi: number,
): number {
  if (remTricks <= 0) return 0;
  if (remTricks === 1) {
    const v = resolveLastTrick(leader);
    return v < lo ? lo : v > hi ? hi : v;
  }
  computeQuickTricksBounds(leader, remTricks);
  const effLo = qtOutMin > lo ? qtOutMin : lo;
  const effHi = qtOutMax < hi ? qtOutMax : hi;
  if (effLo >= effHi) return effLo;

  // Estimate remaining uncertain tricks by high-card masters & trump control
  let maxScore = 0;
  let minScore = 0;
  const trump = searchTrump;

  for (let s = 0; s < 4; s++) {
    const nsMask = searchHands[s]! | searchHands[8 | s]!;
    const ewMask = searchHands[4 | s]! | searchHands[12 | s]!;
    const allMask = nsMask | ewMask;
    if (allMask === 0) continue;

    const maxMask = searchMaxSide === 0 ? nsMask : ewMask;

    const top1 = 31 - Math.clz32(allMask);
    const weight1 = s === trump ? 4 : 3;
    if ((maxMask & (1 << top1)) !== 0) maxScore += weight1;
    else minScore += weight1;

    const withoutTop1 = allMask ^ (1 << top1);
    if (withoutTop1 !== 0) {
      const top2 = 31 - Math.clz32(withoutTop1);
      const weight2 = s === trump ? 3 : 2;
      if ((maxMask & (1 << top2)) !== 0) maxScore += weight2;
      else minScore += weight2;
    }

    if (s === trump) {
      const maxLen =
        searchMaxSide === 0
          ? Math.max(POPCOUNT13[searchHands[s]!]!, POPCOUNT13[searchHands[8 | s]!]!)
          : Math.max(POPCOUNT13[searchHands[4 | s]!]!, POPCOUNT13[searchHands[12 | s]!]!);
      const minLen =
        searchMaxSide === 0
          ? Math.max(POPCOUNT13[searchHands[4 | s]!]!, POPCOUNT13[searchHands[12 | s]!]!)
          : Math.max(POPCOUNT13[searchHands[s]!]!, POPCOUNT13[searchHands[8 | s]!]!);
      if (maxLen > minLen) maxScore += (maxLen - minLen) * 3;
      else if (minLen > maxLen) minScore += (minLen - maxLen) * 3;
    }
  }

  // Slight tempo advantage for side on lead
  if ((leader & 1) === searchMaxSide) maxScore += 1;
  else minScore += 1;

  const total = maxScore + minScore;
  const frac = total > 0 ? maxScore / total : 0.5;
  const est = effLo + Math.round((effHi - effLo) * frac);
  return est < effLo ? effLo : est > effHi ? effHi : est;
}

/**
 * Fast static estimate from a mid-trick position (only when root search aborts).
 */
function staticEstimateMidTrick(
  turn: number,
  remTricks: number,
  trickLen: number,
  leadSuit: number,
  winSeat: number,
  winStr: number,
  lo: number,
  hi: number,
): number {
  let estWinSeat = winSeat;
  let estWinStr = winStr;
  const trump = searchTrump;

  // Greedily project who wins the current incomplete trick
  let seat = turn;
  for (let p = trickLen; p < 4; p++) {
    const base = seat << 2;
    const follow = searchHands[base | leadSuit]!;
    if (follow !== 0) {
      const top = 31 - Math.clz32(follow);
      const str = leadSuit === trump ? 16 + top : top + 1;
      if (str > estWinStr) {
        estWinStr = str;
        estWinSeat = seat;
      }
    } else if (trump >= 0) {
      const tr = searchHands[base | trump]!;
      if (tr !== 0) {
        const top = 31 - Math.clz32(tr);
        const str = 16 + top;
        if (str > estWinStr) {
          estWinStr = str;
          estWinSeat = seat;
        }
      }
    }
    seat = (seat + 1) & 3;
  }

  const curPoint = (estWinSeat & 1) === searchMaxSide ? 1 : 0;
  const remAfter = remTricks - 1;
  if (remAfter <= 0) {
    return curPoint < lo ? lo : curPoint > hi ? hi : curPoint;
  }

  // Use quick-tricks / strength estimate on current remaining hands (approx)
  const sub = staticEstimateFromTrickBoundary(
    estWinSeat,
    remAfter,
    Math.max(0, lo - curPoint),
    Math.min(remAfter, hi - curPoint),
  );
  const est = curPoint + sub;
  return est < lo ? lo : est > hi ? hi : est;
}

/**
 * Tiny in-place descending insertion sort on MOVE_BUF / SCORE_BUF slice.
 */
function sortMovesDescending(offset: number, count: number): void {
  for (let i = 1; i < count; i++) {
    const move = MOVE_BUF[offset + i]!;
    const score = SCORE_BUF[offset + i]!;
    let j = i - 1;
    while (j >= 0 && SCORE_BUF[offset + j]! < score) {
      MOVE_BUF[offset + j + 1] = MOVE_BUF[offset + j]!;
      SCORE_BUF[offset + j + 1] = SCORE_BUF[offset + j]!;
      j--;
    }
    MOVE_BUF[offset + j + 1] = move;
    SCORE_BUF[offset + j + 1] = score;
  }
}

/**
 * Generates and orders legal lead moves at a trick boundary (trickLen === 0).
 * On lead: TT best move first, then masters/high cards, then entries to partner's masters.
 */
function generateLeadMoves(
  leader: number,
  ttMove: number,
  offset: number,
): number {
  const lBase = leader << 2;
  const pBase = (leader ^ 2) << 2;
  const o1Base = ((leader + 1) & 3) << 2;
  const o2Base = ((leader + 3) & 3) << 2;
  const trump = searchTrump;
  const o1T = trump >= 0 ? searchHands[o1Base | trump]! : 0;
  const o2T = trump >= 0 ? searchHands[o2Base | trump]! : 0;

  let count = 0;

  for (let s = 0; s < 4; s++) {
    const myMask = searchHands[lBase | s]!;
    if (myMask === 0) continue;

    const mP = searchHands[pBase | s]!;
    const mO1 = searchHands[o1Base | s]!;
    const mO2 = searchHands[o2Base | s]!;
    const mO = mO1 | mO2;
    const otherMask = mP | mO;

    const oppTop = mO !== 0 ? 31 - Math.clz32(mO) : -1;
    const partnerHasMaster = mP !== 0 && (31 - Math.clz32(mP)) > oppTop;
    const oppCanRuff =
      trump >= 0 &&
      s !== trump &&
      ((mO1 === 0 && o1T !== 0) || (mO2 === 0 && o2T !== 0));
    const lowMyBit = 31 - Math.clz32(myMask & -myMask);

    let pruned = pruneSuitMaskLow(myMask, otherMask);
    while (pruned !== 0) {
      const lsb = pruned & -pruned;
      pruned ^= lsb;
      const bit = 31 - Math.clz32(lsb);
      const move = (s << 4) | bit;

      let score = bit * 4;
      if (move === ttMove) {
        score = 10000;
      } else {
        if (bit > oppTop && !oppCanRuff) {
          // Master card casher!
          score += 500 + bit * 8;
        } else if (partnerHasMaster && bit === lowMyBit && !oppCanRuff) {
          // Low lead toward partner's master
          score += 360;
        } else if (s === trump && (o1T | o2T) !== 0) {
          score += 40;
        }
        if (oppCanRuff) {
          score -= 120;
        }
      }

      MOVE_BUF[offset + count] = move;
      SCORE_BUF[offset + count] = score;
      count++;
    }
  }

  if (count > 1) sortMovesDescending(offset, count);
  return count;
}

/**
 * Generates and orders legal moves in mid-trick (2nd, 3rd, or 4th seat).
 * - 2nd seat: low first unless covering a high honor.
 * - 3rd seat: low if partner is already winning strongly, else cheapest/highest winner first.
 * - 4th seat: cheapest winner first (or lowest loser if partner winning / cannot win).
 */
function generateMidTrickMoves(
  turn: number,
  trickLen: number,
  leadSuit: number,
  winSeat: number,
  winStr: number,
  offset: number,
): number {
  const base = turn << 2;
  const trump = searchTrump;
  const partnerWinning = winSeat === (turn ^ 2);
  const leadMask = searchHands[base | leadSuit]!;
  let count = 0;

  if (leadMask !== 0) {
    // Must follow suit
    const allSuit =
      searchHands[leadSuit]! |
      searchHands[4 | leadSuit]! |
      searchHands[8 | leadSuit]! |
      searchHands[12 | leadSuit]!;
    const sepMask = (allSuit ^ leadMask) | trickSuitMasks[leadSuit]!;
    let pruned = pruneSuitMaskLow(leadMask, sepMask);

    while (pruned !== 0) {
      const lsb = pruned & -pruned;
      pruned ^= lsb;
      const bit = 31 - Math.clz32(lsb);
      const move = (leadSuit << 4) | bit;
      const str = leadSuit === trump ? 16 + bit : bit + 1;
      const beats = str > winStr;

      let score = 0;
      if (trickLen === 3) {
        // 4th seat: partner winning -> lowest loser first; opponent winning -> cheapest winner, then lowest loser
        if (partnerWinning) {
          score = beats ? 100 - bit : 600 - bit * 4;
        } else {
          score = beats ? 800 - bit * 4 : 300 - bit * 4;
        }
      } else if (trickLen === 1) {
        // 2nd seat: low first unless covering an honor (rank >= J, winStr >= 10)
        const ledHonor = winStr >= 10 && winStr < 16;
        if (ledHonor && beats) {
          score = 700 - bit * 4; // cheapest cover
        } else {
          score = 500 - bit * 4; // 2nd hand low
        }
      } else {
        // 3rd seat (trickLen === 2)
        if (partnerWinning && winStr >= 11) {
          score = beats ? 200 - bit : 600 - bit * 4;
        } else if (beats) {
          score = 700 + bit * 4; // 3rd hand high
        } else {
          score = 300 - bit * 4; // lowest loser
        }
      }

      MOVE_BUF[offset + count] = move;
      SCORE_BUF[offset + count] = score;
      count++;
    }
  } else {
    // Void in leadSuit: may ruff or discard from any held suit
    for (let s = 0; s < 4; s++) {
      if (s === leadSuit) continue;
      const myMask = searchHands[base | s]!;
      if (myMask === 0) continue;

      const allSuit =
        searchHands[s]! |
        searchHands[4 | s]! |
        searchHands[8 | s]! |
        searchHands[12 | s]!;
      const sepMask = (allSuit ^ myMask) | trickSuitMasks[s]!;
      let pruned = pruneSuitMaskLow(myMask, sepMask);
      const isTrump = s === trump;

      while (pruned !== 0) {
        const lsb = pruned & -pruned;
        pruned ^= lsb;
        const bit = 31 - Math.clz32(lsb);
        const move = (s << 4) | bit;
        const str = isTrump ? 16 + bit : 0;
        const beats = str > winStr;

        let score = 0;
        if (isTrump) {
          if (!partnerWinning && beats) {
            // Cheapest winning ruff!
            score = trickLen === 3 ? 850 - bit * 4 : 650 - bit * 4;
          } else {
            // Avoid wasting trumps when partner winning or cannot overruff
            score = 50 - bit * 4;
          }
        } else {
          // Non-trump discard: prefer lowest cards
          score = 400 - bit * 5;
        }

        MOVE_BUF[offset + count] = move;
        SCORE_BUF[offset + count] = score;
        count++;
      }
    }
  }

  if (count > 1) sortMovesDescending(offset, count);
  return count;
}

/**
 * Trick-boundary null-window alpha-beta search (trickLen === 0, beta = alpha + 1).
 */
function searchTrickStart(
  leader: number,
  remTricks: number,
  alpha: number,
  beta: number,
  ply: number,
): number {
  if (remTricks <= 0) return 0;
  if (remTricks === 1) return resolveLastTrick(leader);

  // 1. Transposition Table lookup
  const keyLo = searchHashLo ^ TURN_ZOBRIST_LO[leader]!;
  const keyHi = searchHashHi ^ TURN_ZOBRIST_HI[leader]!;
  const slot = keyLo & TT_MASK;
  let ttMove = 0xff;
  let hasTT = false;
  let prevLo = 0;
  let prevHi = remTricks;

  if (
    ttGen[slot] === ttGeneration &&
    ttKeyLo[slot] === keyLo &&
    ttKeyHi[slot] === keyHi
  ) {
    hasTT = true;
    const b = ttBounds[slot]!;
    prevLo = b & 0x0f;
    prevHi = b >>> 4;
    ttMove = ttBestMove[slot]!;
    if (prevLo >= beta) return prevLo;
    if (prevHi <= alpha) return prevHi;
  }

  // 2. Sound QuickTricks lower/upper bound cutoffs
  computeQuickTricksBounds(leader, remTricks);
  const qtLo = qtOutMin;
  const qtHi = qtOutMax;
  if (qtLo >= beta) return qtLo;
  if (qtHi <= alpha) return qtHi;
  if (qtLo === qtHi) {
    ttKeyLo[slot] = keyLo;
    ttKeyHi[slot] = keyHi;
    ttGen[slot] = ttGeneration;
    ttBounds[slot] = ((qtHi & 0x0f) << 4) | (qtLo & 0x0f);
    ttBestMove[slot] = 0xff;
    return qtLo;
  }

  // 3. Node / time budget check
  searchNodesLeft--;
  if (
    searchNodesLeft <= 0 ||
    ((searchNodesLeft & 255) === 0 && nowMs() >= searchDeadlineMs)
  ) {
    searchAborted = true;
    return alpha;
  }

  // 4. Generate & order lead moves (zero allocation)
  const offset = ply * MOVE_STRIDE;
  const moveCount = generateLeadMoves(leader, ttMove, offset);
  const isMax = (leader & 1) === searchMaxSide;
  const next = (leader + 1) & 3;
  const lBase = leader << 2;
  const zSeatBase = leader * 52;

  let best = isMax ? -1 : 100;
  let bestMove = 0xff;

  for (let i = 0; i < moveCount; i++) {
    const move = MOVE_BUF[offset + i]!;
    const suit = move >>> 4;
    const bit = move & 15;
    const bitMask = 1 << bit;
    const zIdx = zSeatBase + suit * 13 + bit;

    // Play card
    searchHands[lBase | suit]! ^= bitMask;
    searchHashLo ^= ZOBRIST_LO[zIdx]!;
    searchHashHi ^= ZOBRIST_HI[zIdx]!;
    trickSuitMasks[suit] = bitMask;

    const winStr = suit === searchTrump ? 16 + bit : bit + 1;
    const val = searchMidTrick(
      next,
      remTricks,
      1,
      suit,
      leader,
      winStr,
      alpha,
      beta,
      ply + 1,
    );

    // Unplay card
    trickSuitMasks[suit] = 0;
    searchHands[lBase | suit]! ^= bitMask;
    searchHashLo ^= ZOBRIST_LO[zIdx]!;
    searchHashHi ^= ZOBRIST_HI[zIdx]!;

    if (searchAborted) return alpha;

    if (isMax) {
      if (val > best) {
        best = val;
        bestMove = move;
      }
      if (best >= beta) break;
    } else {
      if (val < best) {
        best = val;
        bestMove = move;
      }
      if (best <= alpha) break;
    }
  }

  // 5. Store sound bounds in TT (never store on abort!)
  let newLo = hasTT ? (prevLo > qtLo ? prevLo : qtLo) : qtLo;
  let newHi = hasTT ? (prevHi < qtHi ? prevHi : qtHi) : qtHi;

  if (best >= beta) {
    if (best > newLo) newLo = best;
  } else if (best <= alpha) {
    if (best < newHi) newHi = best;
  } else {
    newLo = best;
    newHi = best;
  }
  if (newLo < 0) newLo = 0;
  if (newHi > remTricks) newHi = remTricks;
  if (newLo > newHi) newLo = newHi;

  ttKeyLo[slot] = keyLo;
  ttKeyHi[slot] = keyHi;
  ttGen[slot] = ttGeneration;
  ttBounds[slot] = ((newHi & 0x0f) << 4) | (newLo & 0x0f);
  if (bestMove !== 0xff) {
    ttBestMove[slot] = bestMove;
  } else if (!hasTT) {
    ttBestMove[slot] = 0xff;
  }

  return best;
}

/**
 * Mid-trick null-window alpha-beta search (trickLen = 1, 2, or 3).
 */
function searchMidTrick(
  turn: number,
  remTricks: number,
  trickLen: number,
  leadSuit: number,
  winSeat: number,
  winStr: number,
  alpha: number,
  beta: number,
  ply: number,
): number {
  searchNodesLeft--;
  if (
    searchNodesLeft <= 0 ||
    ((searchNodesLeft & 255) === 0 && nowMs() >= searchDeadlineMs)
  ) {
    searchAborted = true;
    return alpha;
  }

  const offset = ply * MOVE_STRIDE;
  const moveCount = generateMidTrickMoves(
    turn,
    trickLen,
    leadSuit,
    winSeat,
    winStr,
    offset,
  );
  const isMax = (turn & 1) === searchMaxSide;
  const base = turn << 2;
  const zSeatBase = turn * 52;
  const trump = searchTrump;

  let best = isMax ? -1 : 100;

  if (trickLen === 3) {
    // 4th seat completes the trick!
    const remAfter = remTricks - 1;
    const tm0 = trickSuitMasks[0]!;
    const tm1 = trickSuitMasks[1]!;
    const tm2 = trickSuitMasks[2]!;
    const tm3 = trickSuitMasks[3]!;

    for (let i = 0; i < moveCount; i++) {
      const move = MOVE_BUF[offset + i]!;
      const suit = move >>> 4;
      const bit = move & 15;
      const str =
        suit === trump ? 16 + bit : suit === leadSuit ? bit + 1 : 0;
      const finalWinner = str > winStr ? turn : winSeat;
      const point = (finalWinner & 1) === searchMaxSide ? 1 : 0;

      let val: number;
      if (remAfter === 0) {
        val = point;
      } else if (point >= beta) {
        val = point;
      } else if (point + remAfter <= alpha) {
        val = point + remAfter;
      } else {
        const bitMask = 1 << bit;
        const zIdx = zSeatBase + suit * 13 + bit;

        searchHands[base | suit]! ^= bitMask;
        searchHashLo ^= ZOBRIST_LO[zIdx]!;
        searchHashHi ^= ZOBRIST_HI[zIdx]!;
        trickSuitMasks[0] = 0;
        trickSuitMasks[1] = 0;
        trickSuitMasks[2] = 0;
        trickSuitMasks[3] = 0;

        val =
          point +
          searchTrickStart(
            finalWinner,
            remAfter,
            alpha - point,
            beta - point,
            ply + 1,
          );

        trickSuitMasks[0] = tm0;
        trickSuitMasks[1] = tm1;
        trickSuitMasks[2] = tm2;
        trickSuitMasks[3] = tm3;
        searchHands[base | suit]! ^= bitMask;
        searchHashLo ^= ZOBRIST_LO[zIdx]!;
        searchHashHi ^= ZOBRIST_HI[zIdx]!;

        if (searchAborted) return alpha;
      }

      if (isMax) {
        if (val > best) best = val;
        if (best >= beta) break;
      } else {
        if (val < best) best = val;
        if (best <= alpha) break;
      }
    }
    return best;
  }

  // 2nd or 3rd seat (trickLen === 1 or 2)
  const next = (turn + 1) & 3;
  const nextTrickLen = trickLen + 1;

  for (let i = 0; i < moveCount; i++) {
    const move = MOVE_BUF[offset + i]!;
    const suit = move >>> 4;
    const bit = move & 15;
    const bitMask = 1 << bit;
    const zIdx = zSeatBase + suit * 13 + bit;
    const str = suit === trump ? 16 + bit : suit === leadSuit ? bit + 1 : 0;
    const nextWinSeat = str > winStr ? turn : winSeat;
    const nextWinStr = str > winStr ? str : winStr;

    searchHands[base | suit]! ^= bitMask;
    searchHashLo ^= ZOBRIST_LO[zIdx]!;
    searchHashHi ^= ZOBRIST_HI[zIdx]!;
    trickSuitMasks[suit]! |= bitMask;

    const val = searchMidTrick(
      next,
      remTricks,
      nextTrickLen,
      leadSuit,
      nextWinSeat,
      nextWinStr,
      alpha,
      beta,
      ply + 1,
    );

    trickSuitMasks[suit]! ^= bitMask;
    searchHands[base | suit]! ^= bitMask;
    searchHashLo ^= ZOBRIST_LO[zIdx]!;
    searchHashHi ^= ZOBRIST_HI[zIdx]!;

    if (searchAborted) return alpha;

    if (isMax) {
      if (val > best) best = val;
      if (best >= beta) break;
    } else {
      if (val < best) best = val;
      if (best <= alpha) break;
    }
  }

  return best;
}

function computeInitialHash(): void {
  let lo = 0;
  let hi = 0;
  for (let seat = 0; seat < 4; seat++) {
    const base = seat << 2;
    const zSeatBase = seat * 52;
    for (let s = 0; s < 4; s++) {
      let m = searchHands[base | s]!;
      const zSuitBase = zSeatBase + s * 13;
      while (m !== 0) {
        const lsb = m & -m;
        m ^= lsb;
        const bit = 31 - Math.clz32(lsb);
        const zIdx = zSuitBase + bit;
        lo ^= ZOBRIST_LO[zIdx]!;
        hi ^= ZOBRIST_HI[zIdx]!;
      }
    }
  }
  searchHashLo = lo;
  searchHashHi = hi;
}

/**
 * Evaluates a single root candidate card in the current world (which shares the
 * active TT across all candidates in that world) using null-window binary search
 * on trick target. Returns remaining tricks won by `maxSide` (`0..remainingTricks`).
 */
function evaluateRootCandidateInWorld(
  worldHands: Int32Array,
  currentTurnIdx: number,
  candidateSuit: number,
  candidateBit: number,
  currentTrick: readonly TrickPlay[],
  remainingTricks: number,
  hint: number,
  nodeBudget: number,
  deadlineMs: number,
): { tricks: number; nodesUsed: number; aborted: boolean } {
  searchHands.set(worldHands);
  const candMask = 1 << candidateBit;
  const turnSlot = (currentTurnIdx << 2) | candidateSuit;
  if ((searchHands[turnSlot]! & candMask) === 0) {
    return { tricks: 0, nodesUsed: 0, aborted: false };
  }
  searchHands[turnSlot]! ^= candMask;
  computeInitialHash();

  trickSuitMasks[0] = 0;
  trickSuitMasks[1] = 0;
  trickSuitMasks[2] = 0;
  trickSuitMasks[3] = 0;

  let leadSuit = candidateSuit;
  let winSeat = currentTurnIdx;
  let winStr =
    candidateSuit === searchTrump ? 16 + candidateBit : candidateBit + 1;

  if (currentTrick.length > 0) {
    const first = currentTrick[0]!;
    leadSuit = SUIT_TO_IDX[first.card.suit];
    winSeat = SEAT_TO_IDX[first.seat];
    const firstBit = first.card.rank - 2;
    winStr = leadSuit === searchTrump ? 16 + firstBit : firstBit + 1;
    trickSuitMasks[leadSuit]! |= 1 << firstBit;

    for (let i = 1; i < currentTrick.length; i++) {
      const p = currentTrick[i]!;
      const pSuit = SUIT_TO_IDX[p.card.suit];
      const pBit = p.card.rank - 2;
      trickSuitMasks[pSuit]! |= 1 << pBit;
      const pStr =
        pSuit === searchTrump ? 16 + pBit : pSuit === leadSuit ? pBit + 1 : 0;
      if (pStr > winStr) {
        winStr = pStr;
        winSeat = SEAT_TO_IDX[p.seat];
      }
    }

    // Apply candidate play onto currentTrick
    trickSuitMasks[candidateSuit]! |= candMask;
    const candStr =
      candidateSuit === searchTrump
        ? 16 + candidateBit
        : candidateSuit === leadSuit
          ? candidateBit + 1
          : 0;
    if (candStr > winStr) {
      winStr = candStr;
      winSeat = currentTurnIdx;
    }
  } else {
    trickSuitMasks[candidateSuit] = candMask;
  }

  const nextTrickLen = currentTrick.length + 1;
  searchNodesLeft = nodeBudget;
  searchDeadlineMs = deadlineMs;
  searchAborted = false;

  // Case A: Candidate completed the current trick (4th seat at root!)
  if (nextTrickLen === 4) {
    const point = (winSeat & 1) === searchMaxSide ? 1 : 0;
    const remAfter = remainingTricks - 1;
    if (remAfter === 0) {
      return { tricks: point, nodesUsed: 0, aborted: false };
    }
    trickSuitMasks[0] = 0;
    trickSuitMasks[1] = 0;
    trickSuitMasks[2] = 0;
    trickSuitMasks[3] = 0;

    if (remAfter === 1) {
      return {
        tricks: point + resolveLastTrick(winSeat),
        nodesUsed: 0,
        aborted: false,
      };
    }

    // Tighten initial bounds with QuickTricks before binary search!
    computeQuickTricksBounds(winSeat, remAfter);
    let lo = qtOutMin;
    let hi = qtOutMax;
    let useHint = hint >= 0;
    const subHint = hint - point;

    while (lo < hi) {
      let target: number;
      if (useHint && subHint > lo && subHint <= hi) {
        target = subHint;
        useHint = false;
      } else {
        useHint = false;
        target = (lo + hi + 1) >> 1;
      }

      const res = searchTrickStart(winSeat, remAfter, target - 1, target, 0);
      if (searchAborted) {
        const est = staticEstimateFromTrickBoundary(winSeat, remAfter, lo, hi);
        return {
          tricks: point + est,
          nodesUsed: nodeBudget - searchNodesLeft,
          aborted: true,
        };
      }
      if (res >= target) {
        lo = res > hi ? hi : res;
      } else {
        hi = res < lo ? lo : res;
      }
    }

    return {
      tricks: point + lo,
      nodesUsed: nodeBudget - searchNodesLeft,
      aborted: false,
    };
  }

  // Case B: Mid-trick after root candidate play (nextTrickLen = 1, 2, or 3)
  const nextTurn = (currentTurnIdx + 1) & 3;
  let lo = 0;
  let hi = remainingTricks;
  let useHint = hint >= 0;

  while (lo < hi) {
    let target: number;
    if (useHint && hint > lo && hint <= hi) {
      target = hint;
      useHint = false;
    } else {
      useHint = false;
      target = (lo + hi + 1) >> 1;
    }

    const res = searchMidTrick(
      nextTurn,
      remainingTricks,
      nextTrickLen,
      leadSuit,
      winSeat,
      winStr,
      target - 1,
      target,
      0,
    );

    if (searchAborted) {
      const est = staticEstimateMidTrick(
        nextTurn,
        remainingTricks,
        nextTrickLen,
        leadSuit,
        winSeat,
        winStr,
        lo,
        hi,
      );
      return {
        tricks: est,
        nodesUsed: nodeBudget - searchNodesLeft,
        aborted: true,
      };
    }

    if (res >= target) {
      lo = res > hi ? hi : res;
    } else {
      hi = res < lo ? lo : res;
    }
  }

  return {
    tricks: lo,
    nodesUsed: nodeBudget - searchNodesLeft,
    aborted: false,
  };
}

/**
 * Direct exact double-dummy solver for a complete 4-hand position (exported for
 * unit tests and verification). Returns remaining tricks won by `maxSide`.
 */
export function solveDoubleDummyTricks(
  hands: Record<Seat, readonly Card[]>,
  turn: Seat,
  currentTrick: readonly TrickPlay[],
  strain: Strain,
  maxSide: Partnership,
  nodeBudget = 200_000,
): number {
  const bits = packHandsBitboard(hands);
  const totalCards =
    hands.N.length + hands.E.length + hands.S.length + hands.W.length;
  const remainingTricks = Math.floor((totalCards + currentTrick.length) / 4);
  if (remainingTricks <= 0) return 0;

  clearTT();
  searchHands.set(bits);
  computeInitialHash();
  searchTrump = strain === 'NT' ? -1 : SUIT_TO_IDX[strain];
  searchMaxSide = maxSide === 'NS' ? 0 : 1;
  searchNodesLeft = nodeBudget;
  searchDeadlineMs = nowMs() + 5000;
  searchAborted = false;

  trickSuitMasks[0] = 0;
  trickSuitMasks[1] = 0;
  trickSuitMasks[2] = 0;
  trickSuitMasks[3] = 0;

  const turnIdx = SEAT_TO_IDX[turn];

  if (currentTrick.length === 0) {
    if (remainingTricks === 1) return resolveLastTrick(turnIdx);
    computeQuickTricksBounds(turnIdx, remainingTricks);
    let lo = qtOutMin;
    let hi = qtOutMax;
    while (lo < hi) {
      const target = (lo + hi + 1) >> 1;
      const res = searchTrickStart(
        turnIdx,
        remainingTricks,
        target - 1,
        target,
        0,
      );
      if (searchAborted) {
        return staticEstimateFromTrickBoundary(turnIdx, remainingTricks, lo, hi);
      }
      if (res >= target) lo = res > hi ? hi : res;
      else hi = res < lo ? lo : res;
    }
    return lo;
  }

  const first = currentTrick[0]!;
  const leadSuit = SUIT_TO_IDX[first.card.suit];
  let winSeat = SEAT_TO_IDX[first.seat];
  const firstBit = first.card.rank - 2;
  let winStr = leadSuit === searchTrump ? 16 + firstBit : firstBit + 1;
  trickSuitMasks[leadSuit]! |= 1 << firstBit;

  for (let i = 1; i < currentTrick.length; i++) {
    const p = currentTrick[i]!;
    const pSuit = SUIT_TO_IDX[p.card.suit];
    const pBit = p.card.rank - 2;
    trickSuitMasks[pSuit]! |= 1 << pBit;
    const pStr =
      pSuit === searchTrump ? 16 + pBit : pSuit === leadSuit ? pBit + 1 : 0;
    if (pStr > winStr) {
      winStr = pStr;
      winSeat = SEAT_TO_IDX[p.seat];
    }
  }

  let lo = 0;
  let hi = remainingTricks;
  while (lo < hi) {
    const target = (lo + hi + 1) >> 1;
    const res = searchMidTrick(
      turnIdx,
      remainingTricks,
      currentTrick.length,
      leadSuit,
      winSeat,
      winStr,
      target - 1,
      target,
      0,
    );
    if (searchAborted) {
      return staticEstimateMidTrick(
        turnIdx,
        remainingTricks,
        currentTrick.length,
        leadSuit,
        winSeat,
        winStr,
        lo,
        hi,
      );
    }
    if (res >= target) lo = res > hi ? hi : res;
    else hi = res < lo ? lo : res;
  }
  return lo;
}

// ============================================================================
// Auction Constraint Inference (Level 10 Standard American & unrevealed Level 9)
// ============================================================================

export interface SeatAuctionConstraint {
  minHcp: number;
  maxHcp: number;
  minSuitLen: Record<Suit, number>;
  maxSuitLen: Record<Suit, number>;
  hasInfo: boolean;
}

function createEmptySeatConstraint(): SeatAuctionConstraint {
  return {
    minHcp: 0,
    maxHcp: 40,
    minSuitLen: { S: 0, H: 0, D: 0, C: 0 },
    maxSuitLen: { S: 13, H: 13, D: 13, C: 13 },
    hasInfo: false,
  };
}

function tightenMinHcp(c: SeatAuctionConstraint, v: number): void {
  if (v > c.minHcp) {
    c.minHcp = v;
    if (c.maxHcp < c.minHcp) c.maxHcp = c.minHcp;
    c.hasInfo = true;
  }
}

function tightenMaxHcp(c: SeatAuctionConstraint, v: number): void {
  if (v < c.maxHcp) {
    c.maxHcp = v < c.minHcp ? c.minHcp : v;
    c.hasInfo = true;
  }
}

function tightenMinSuit(c: SeatAuctionConstraint, suit: Suit, v: number): void {
  if (v > c.minSuitLen[suit]) {
    c.minSuitLen[suit] = v;
    if (c.maxSuitLen[suit] < v) c.maxSuitLen[suit] = v;
    c.hasInfo = true;
  }
}

function tightenMaxSuit(c: SeatAuctionConstraint, suit: Suit, v: number): void {
  if (v < c.maxSuitLen[suit]) {
    c.maxSuitLen[suit] = v < c.minSuitLen[suit] ? c.minSuitLen[suit] : v;
    c.hasInfo = true;
  }
}

function applyBalancedConstraint(c: SeatAuctionConstraint): void {
  for (const s of SUITS) {
    tightenMinSuit(c, s, 2);
    tightenMaxSuit(c, s, 5);
  }
}

function strainOrderIdx(strain: Strain): number {
  switch (strain) {
    case 'C':
      return 0;
    case 'D':
      return 1;
    case 'H':
      return 2;
    case 'S':
      return 3;
    case 'NT':
      return 4;
  }
}

/**
 * Parses `view.auction` (fair public information) to infer initial-hand
 * `[minHcp, maxHcp]` and suit length ranges for each seat.
 *
 * - Levels 1–8 (`suits_only`, `full_open`, `hide_after_trick_1`): skipped, because
 *   Fact Sheets are open during the auction and players bid combined partnership
 *   strength (e.g., 12 HCP opening `3NT` opposite partner's visible 18-HCP sheet).
 * - Level 9 (`reveal_action`): ONLY infers safe single-hand constraints from a
 *   seat's first contract bid placed BEFORE partner revealed (`'R'`).
 * - Level 10 (`none`): full Standard American auction inference.
 */
export function inferAuctionConstraints(
  view: SanitizedGameView,
): Record<Seat, SeatAuctionConstraint> {
  const out: Record<Seat, SeatAuctionConstraint> = {
    N: createEmptySeatConstraint(),
    E: createEmptySeatConstraint(),
    S: createEmptySeatConstraint(),
    W: createEmptySeatConstraint(),
  };

  if (view.auction.length === 0) {
    return out;
  }

  const levelConfig = getLevelConfig(view.level);
  if (
    levelConfig.auctionKind !== 'level_strain' ||
    (levelConfig.factSheetMode !== 'none' &&
      levelConfig.factSheetMode !== 'reveal_action')
  ) {
    return out;
  }

  if (levelConfig.factSheetMode === 'reveal_action') {
    const revealedSeats = new Set<Seat>();
    const actedContractSeats = new Set<Seat>();
    let highestLevel = 0;
    let highestStrain: Strain | null = null;

    for (const entry of view.auction) {
      const { seat, bid } = entry;
      if (bid === 'R') {
        revealedSeats.add(seat);
        continue;
      }
      const parsed = parseContractBid(bid);
      if (!parsed || !parsed.strain) continue;

      const { level, strain } = parsed;
      const partnerRevealed = revealedSeats.has(partnerOf(seat));
      const firstContractBid = !actedContractSeats.has(seat);

      // In Level 9, ONLY a seat's first contract bid placed while partner's Fact Sheet
      // was NOT yet revealed reflects a single-hand natural opening or overcall.
      if (firstContractBid && !partnerRevealed) {
        const c = out[seat];
        if (highestLevel === 0) {
          if (level === 1 && strain === 'NT') {
            tightenMinHcp(c, 15);
            tightenMaxHcp(c, 17);
            applyBalancedConstraint(c);
          } else if (level === 2 && strain === 'NT') {
            tightenMinHcp(c, 20);
            tightenMaxHcp(c, 21);
            applyBalancedConstraint(c);
          } else if (level === 2 && strain === 'C') {
            tightenMinHcp(c, 22);
          } else if (level === 1 && (strain === 'H' || strain === 'S')) {
            tightenMinHcp(c, 12);
            tightenMaxHcp(c, 21);
            tightenMinSuit(c, strain, 5);
          } else if (level === 1 && (strain === 'C' || strain === 'D')) {
            tightenMinHcp(c, 12);
            tightenMaxHcp(c, 21);
            tightenMinSuit(c, strain, 3);
          }
        } else {
          if (level === 1 && strain === 'NT') {
            tightenMinHcp(c, 15);
            tightenMaxHcp(c, 18);
            applyBalancedConstraint(c);
          } else if (level === 1 && strain !== 'NT') {
            tightenMinHcp(c, 8);
            tightenMinSuit(c, strain, 5);
          } else if (level === 2 && strain !== 'NT') {
            const isJumpOvercall =
              highestLevel === 1 &&
              highestStrain !== null &&
              strainOrderIdx(strain) > strainOrderIdx(highestStrain);
            if (!isJumpOvercall) {
              tightenMinHcp(c, 10);
              tightenMinSuit(c, strain, 5);
            }
          }
        }
      }

      actedContractSeats.add(seat);
      highestLevel = level;
      highestStrain = strain;
    }

    return out;
  }

  let openerSeat: Seat | null = null;
  let openingLevel = 0;
  let openingStrain: Strain | null = null;
  let highestBidSeat: Seat | null = null;
  let highestLevel = 0;
  let highestStrain: Strain | null = null;

  const actedSeats = new Set<Seat>();
  const passedBeforeOpen = new Set<Seat>();
  const naturalSuitsBid: Record<Seat, Set<Suit>> = {
    N: new Set(),
    E: new Set(),
    S: new Set(),
    W: new Set(),
  };

  let pendingStaymanOpener = null as Seat | null;
  let pendingStrong2COpener = null as Seat | null;
  let pendingBlackwoodResponder = null as Seat | null;

  for (const entry of view.auction) {
    const { seat, bid } = entry;
    const c = out[seat];

    if (bid === 'R') continue;

    if (bid === 'P') {
      if (openerSeat === null) {
        passedBeforeOpen.add(seat);
        tightenMaxHcp(c, 11);
      } else if (
        !actedSeats.has(seat) &&
        seat === partnerOf(openerSeat) &&
        highestBidSeat === openerSeat
      ) {
        // Uncontested pass of partner's 1-level opening
        if (openingLevel === 1 && openingStrain === 'NT') {
          tightenMaxHcp(c, 7);
        } else if (openingLevel === 1) {
          tightenMaxHcp(c, 5);
        }
      }
      continue;
    }

    const firstAction = !actedSeats.has(seat);

    if (bid === 'X') {
      actedSeats.add(seat);
      if (
        highestBidSeat !== null &&
        partnershipOf(seat) !== partnershipOf(highestBidSeat)
      ) {
        const partnerActed = actedSeats.has(partnerOf(seat));
        if (
          firstAction &&
          !partnerActed &&
          highestLevel <= 2 &&
          highestStrain !== null &&
          highestStrain !== 'NT'
        ) {
          // Takeout Double!
          tightenMinHcp(c, passedBeforeOpen.has(seat) ? 9 : 12);
          tightenMaxSuit(c, highestStrain, 2);
          if (highestStrain !== 'S') tightenMinSuit(c, 'S', 3);
          if (highestStrain !== 'H') tightenMinSuit(c, 'H', 3);
        } else if (firstAction && highestLevel === 1 && highestStrain === 'NT') {
          // Penalty double of 1NT
          tightenMinHcp(c, 15);
        } else if (highestLevel >= 3) {
          tightenMinHcp(c, 10);
        }
      }
      continue;
    }

    if (bid === 'XX') {
      actedSeats.add(seat);
      if (!passedBeforeOpen.has(seat)) {
        tightenMinHcp(c, 10);
      }
      continue;
    }

    const parsed = parseContractBid(bid);
    if (!parsed || !parsed.strain) continue;

    const { level, strain } = parsed;

    // 1. Handle artificial conventions first so we don't misread suit lengths
    if (
      seat === pendingBlackwoodResponder &&
      level === 5 &&
      strain !== 'NT'
    ) {
      pendingBlackwoodResponder = null;
      actedSeats.add(seat);
      highestBidSeat = seat;
      highestLevel = level;
      highestStrain = strain;
      continue;
    }

    if (
      level === 4 &&
      strain === 'NT' &&
      openerSeat !== null &&
      (naturalSuitsBid[seat].size > 0 ||
        naturalSuitsBid[partnerOf(seat)].size > 0)
    ) {
      tightenMinHcp(c, 15);
      pendingBlackwoodResponder = partnerOf(seat);
      actedSeats.add(seat);
      highestBidSeat = seat;
      highestLevel = level;
      highestStrain = strain;
      continue;
    }

    if (seat === pendingStaymanOpener && level === 2 && strain !== 'NT') {
      pendingStaymanOpener = null;
      if (strain === 'H' || strain === 'S') {
        tightenMinSuit(c, strain, 4);
        naturalSuitsBid[seat].add(strain);
      } else if (strain === 'D') {
        tightenMaxSuit(c, 'H', 3);
        tightenMaxSuit(c, 'S', 3);
      }
      actedSeats.add(seat);
      highestBidSeat = seat;
      highestLevel = level;
      highestStrain = strain;
      continue;
    }

    if (
      pendingStrong2COpener !== null &&
      seat === partnerOf(pendingStrong2COpener) &&
      firstAction &&
      level === 2 &&
      strain === 'D'
    ) {
      // Artificial 2D waiting response over strong 2C
      pendingStrong2COpener = null;
      actedSeats.add(seat);
      highestBidSeat = seat;
      highestLevel = level;
      highestStrain = strain;
      continue;
    }

    // 2. Opening bid
    if (openerSeat === null) {
      openerSeat = seat;
      openingLevel = level;
      openingStrain = strain;

      if (level === 1 && strain === 'NT') {
        tightenMinHcp(c, 15);
        tightenMaxHcp(c, 17);
        applyBalancedConstraint(c);
      } else if (level === 2 && strain === 'NT') {
        tightenMinHcp(c, 20);
        tightenMaxHcp(c, 21);
        applyBalancedConstraint(c);
      } else if (level === 3 && strain === 'NT') {
        tightenMinHcp(c, 25);
        tightenMaxHcp(c, 27);
        applyBalancedConstraint(c);
      } else if (level === 2 && strain === 'C') {
        // Strong artificial 2C opening
        tightenMinHcp(c, 22);
        pendingStrong2COpener = seat;
      } else if (level === 1 && (strain === 'H' || strain === 'S')) {
        tightenMinHcp(c, 12);
        tightenMaxHcp(c, 21);
        tightenMinSuit(c, strain, 5);
        naturalSuitsBid[seat].add(strain);
      } else if (level === 1 && (strain === 'C' || strain === 'D')) {
        tightenMinHcp(c, 12);
        tightenMaxHcp(c, 21);
        tightenMinSuit(c, strain, 3);
        naturalSuitsBid[seat].add(strain);
      } else if (
        level === 2 &&
        (strain === 'D' || strain === 'H' || strain === 'S')
      ) {
        // Weak Two opening
        tightenMinHcp(c, 5);
        tightenMaxHcp(c, 11);
        tightenMinSuit(c, strain, 6);
        naturalSuitsBid[seat].add(strain);
      } else if (level === 3 && strain !== 'NT') {
        // 3-level preempt
        tightenMinHcp(c, 5);
        tightenMaxHcp(c, 10);
        tightenMinSuit(c, strain, 7);
        naturalSuitsBid[seat].add(strain);
      } else if (level >= 4 && strain !== 'NT') {
        tightenMinSuit(c, strain, 7);
        naturalSuitsBid[seat].add(strain);
      }
    } else if (
      firstAction &&
      partnershipOf(seat) !== partnershipOf(openerSeat)
    ) {
      // 3. Direct or balancing overcall by opposing side
      if (level === 1 && strain === 'NT') {
        tightenMinHcp(c, 15);
        tightenMaxHcp(c, 18);
        applyBalancedConstraint(c);
      } else if (level === 2 && strain === 'NT') {
        tightenMinHcp(c, 19);
        tightenMaxHcp(c, 21);
        applyBalancedConstraint(c);
      } else if (level === 1 && strain !== 'NT') {
        tightenMinHcp(c, 8);
        tightenMaxHcp(c, 17);
        tightenMinSuit(c, strain, 5);
        naturalSuitsBid[seat].add(strain);
      } else if (level === 2 && strain !== 'NT') {
        const isJumpOvercall =
          highestLevel === 1 &&
          highestStrain !== null &&
          strainOrderIdx(strain) > strainOrderIdx(highestStrain);
        if (isJumpOvercall) {
          tightenMinHcp(c, 5);
          tightenMaxHcp(c, 11);
          tightenMinSuit(c, strain, 6);
        } else {
          tightenMinHcp(c, 10);
          tightenMaxHcp(c, 17);
          tightenMinSuit(c, strain, 5);
        }
        naturalSuitsBid[seat].add(strain);
      } else if (level >= 3 && strain !== 'NT') {
        tightenMinSuit(c, strain, 6);
        naturalSuitsBid[seat].add(strain);
      }
    } else if (firstAction && seat === partnerOf(openerSeat)) {
      // 4. Responder's first bid
      if (openingLevel === 1 && openingStrain === 'NT') {
        if (level === 2 && strain === 'C') {
          // Stayman! Artificial (do not require Clubs)
          tightenMinHcp(c, 8);
          pendingStaymanOpener = openerSeat;
        } else if (level === 2 && strain !== 'NT') {
          // Handz natural sign-off over 1NT
          tightenMaxHcp(c, 7);
          tightenMinSuit(c, strain, 5);
          naturalSuitsBid[seat].add(strain);
        } else if (level === 2 && strain === 'NT') {
          tightenMinHcp(c, 8);
          tightenMaxHcp(c, 9);
        } else if (level === 3 && (strain === 'H' || strain === 'S')) {
          tightenMinHcp(c, 8);
          tightenMaxHcp(c, 9);
          tightenMinSuit(c, strain, 5);
          naturalSuitsBid[seat].add(strain);
        } else if (level === 3 && strain === 'NT') {
          tightenMinHcp(c, 10);
          tightenMaxHcp(c, 15);
        } else if (level === 4 && (strain === 'H' || strain === 'S')) {
          tightenMinHcp(c, 10);
          tightenMinSuit(c, strain, 6);
          naturalSuitsBid[seat].add(strain);
        }
      } else if (openingLevel === 1 && openingStrain !== null) {
        if (strain === openingStrain && strain !== 'NT') {
          if (level === 2) {
            tightenMinHcp(c, 6);
            tightenMaxHcp(c, 10);
            tightenMinSuit(
              c,
              strain,
              strain === 'H' || strain === 'S' ? 3 : 4,
            );
          } else if (level === 3) {
            tightenMinHcp(c, 10);
            tightenMaxHcp(c, 12);
            tightenMinSuit(c, strain, 4);
          } else if (level === 4 && (strain === 'H' || strain === 'S')) {
            tightenMinHcp(c, 12);
            tightenMinSuit(c, strain, 3);
          }
        } else if (level === 1 && strain === 'NT') {
          tightenMinHcp(c, 6);
          tightenMaxHcp(c, 10);
        } else if (level === 2 && strain === 'NT') {
          tightenMinHcp(c, 11);
          tightenMaxHcp(c, 12);
        } else if (level === 3 && strain === 'NT') {
          tightenMinHcp(c, 13);
          tightenMaxHcp(c, 15);
        } else if (level === 1 && strain !== 'NT') {
          tightenMinHcp(c, 6);
          tightenMinSuit(c, strain, 4);
          naturalSuitsBid[seat].add(strain);
        } else if (level === 2 && strain !== 'NT') {
          tightenMinHcp(c, 10);
          tightenMinSuit(c, strain, strain === 'H' ? 5 : 4);
          naturalSuitsBid[seat].add(strain);
        }
      }
    } else {
      // 5. Rebids and competitive continuations
      if (strain !== 'NT') {
        if (naturalSuitsBid[seat].has(strain)) {
          // Rebidding own suit implies 6+ cards
          tightenMinSuit(c, strain, 6);
        } else if (level <= 3) {
          tightenMinSuit(c, strain, 4);
          naturalSuitsBid[seat].add(strain);
        }
      } else if (
        seat === openerSeat &&
        openingLevel === 1 &&
        openingStrain !== 'NT'
      ) {
        if (level === 1) {
          tightenMinHcp(c, 12);
          tightenMaxHcp(c, 14);
        } else if (level === 2) {
          tightenMinHcp(c, 18);
          tightenMaxHcp(c, 19);
        }
      }
    }

    actedSeats.add(seat);
    highestBidSeat = seat;
    highestLevel = level;
    highestStrain = strain;
  }

  return out;
}

// ============================================================================
// Constrained World Sampler (Exact Voids + Fact Sheet Suits & HCP + Auction)
// ============================================================================

interface PlayedSeatStats {
  suits: Record<Seat, Record<Suit, number>>;
  hcp: Record<Seat, number>;
  complete: boolean;
}

function computePlayedSeatStats(view: SanitizedGameView): PlayedSeatStats {
  const suits: Record<Seat, Record<Suit, number>> = {
    N: { S: 0, H: 0, D: 0, C: 0 },
    E: { S: 0, H: 0, D: 0, C: 0 },
    S: { S: 0, H: 0, D: 0, C: 0 },
    W: { S: 0, H: 0, D: 0, C: 0 },
  };
  const hcp: Record<Seat, number> = { N: 0, E: 0, S: 0, W: 0 };

  const tricks = view.completedTricks ?? [];
  const complete = tricks.length === view.completedTricksCount;
  if (!complete) {
    return { suits, hcp, complete: false };
  }

  for (let i = 0; i < tricks.length; i++) {
    const plays = tricks[i]!.plays;
    for (let j = 0; j < plays.length; j++) {
      const p = plays[j]!;
      suits[p.seat][p.card.suit] += 1;
      hcp[p.seat] += cardHcp(p.card.rank);
    }
  }
  for (let j = 0; j < view.currentTrick.length; j++) {
    const p = view.currentTrick[j]!;
    suits[p.seat][p.card.suit] += 1;
    hcp[p.seat] += cardHcp(p.card.rank);
  }

  return { suits, hcp, complete: true };
}

function computeRemainingSuitTargets(
  view: SanitizedGameView,
  seat: Seat,
  stats: PlayedSeatStats,
): Record<Suit, number> | null {
  if (!stats.complete) return null;
  const sheet = view.factSheets?.[seat];
  if (!sheet?.visible || !sheet.suits) return null;

  const remaining: Record<Suit, number> = {
    S: sheet.suits.S - stats.suits[seat].S,
    H: sheet.suits.H - stats.suits[seat].H,
    D: sheet.suits.D - stats.suits[seat].D,
    C: sheet.suits.C - stats.suits[seat].C,
  };
  if (
    remaining.S < 0 ||
    remaining.H < 0 ||
    remaining.D < 0 ||
    remaining.C < 0
  ) {
    return null;
  }
  const sum = remaining.S + remaining.H + remaining.D + remaining.C;
  return sum === view.cardCounts[seat] ? remaining : null;
}

function computeRemainingHcpTarget(
  view: SanitizedGameView,
  seat: Seat,
  stats: PlayedSeatStats,
): number | null {
  if (!stats.complete) return null;
  const sheet = view.factSheets?.[seat];
  if (!sheet?.visible || sheet.hcp === null) return null;
  const rem = sheet.hcp - stats.hcp[seat];
  return rem >= 0 ? rem : null;
}

function derivePublicViewSeed(view: SanitizedGameView): number {
  let h = (2166136261 ^ view.dealNumber) >>> 0;
  const mix = (n: number): void => {
    h = Math.imul(h ^ (n >>> 0), 16777619) >>> 0;
  };
  const mixCard = (card: Card): void => {
    const suitIdx = SUIT_TO_IDX[card.suit] + 1;
    mix((suitIdx << 4) | card.rank);
  };

  mix(view.completedTricksCount);
  for (let i = 0; i < view.yourHand.length; i++) {
    mixCard(view.yourHand[i]!);
  }
  if (view.dummyHand) {
    mix(0xff);
    for (let i = 0; i < view.dummyHand.length; i++) {
      mixCard(view.dummyHand[i]!);
    }
  }
  mix(0xfe);
  for (let i = 0; i < view.currentTrick.length; i++) {
    const play = view.currentTrick[i]!;
    mix(SEAT_TO_IDX[play.seat] + 1);
    mixCard(play.card);
  }
  return h || 1;
}

/**
 * Uniformly samples a subset of `k` cards from `cards` (size n <= 12) whose
 * exact total HCP equals `targetHcp`. Returns bitmask over indices `0..n-1`,
 * or -1 if infeasible.
 */
function sampleExactHcpIndexMask(
  cards: readonly Card[],
  k: number,
  targetHcp: number,
  rand: () => number,
): number {
  const n = cards.length;
  if (k < 0 || k > n || targetHcp < 0 || targetHcp > 40) return -1;
  if (k === 0) return targetHcp === 0 ? 0 : -1;
  if (k === n) {
    let sum = 0;
    for (let i = 0; i < n; i++) sum += cardHcp(cards[i]!.rank);
    return sum === targetHcp ? (1 << n) - 1 : -1;
  }

  const strideC = targetHcp + 1;
  const strideI = (k + 1) * strideC;
  const totalCells = (n + 1) * strideI;
  const dp =
    totalCells <= HCP_DP_BUF.length ? HCP_DP_BUF : new Uint32Array(totalCells);
  dp.fill(0, 0, totalCells);
  dp[n * strideI] = 1; // ways[n][0][0] = 1

  for (let i = n - 1; i >= 0; i--) {
    const hv = cardHcp(cards[i]!.rank);
    const maxC = Math.min(k, n - i);
    const curBase = i * strideI;
    const nxtBase = (i + 1) * strideI;
    for (let c = 0; c <= maxC; c++) {
      const cOff = curBase + c * strideC;
      const nOff = nxtBase + c * strideC;
      const takeOff = c > 0 ? nxtBase + (c - 1) * strideC : 0;
      for (let h = 0; h <= targetHcp; h++) {
        let w = dp[nOff + h]!;
        if (c > 0 && h >= hv) {
          w += dp[takeOff + h - hv]!;
        }
        dp[cOff + h] = w;
      }
    }
  }

  const totalWays = dp[k * strideC + targetHcp]!;
  if (totalWays === 0) return -1;

  let chosenMask = 0;
  let remC = k;
  let remH = targetHcp;
  for (let i = 0; i < n && remC > 0; i++) {
    const hv = cardHcp(cards[i]!.rank);
    const nxtBase = (i + 1) * strideI;
    const takeWays =
      remH >= hv ? dp[nxtBase + (remC - 1) * strideC + (remH - hv)]! : 0;
    const skipWays = dp[nxtBase + remC * strideC + remH]!;
    const ways = takeWays + skipWays;
    if (takeWays > 0 && rand() * ways < takeWays) {
      chosenMask |= 1 << i;
      remC--;
      remH -= hv;
    }
  }
  return chosenMask;
}

/**
 * Counts how many ways `k` cards can be chosen from `cards` to sum to each
 * HCP `0..10` within a single suit.
 */
function computeSuitHcpWays(
  cards: readonly Card[],
  k: number,
  outWays: Uint32Array,
): void {
  outWays.fill(0);
  const n = cards.length;
  if (k < 0 || k > n) return;
  if (k === 0) {
    outWays[0] = 1;
    return;
  }
  // Small 0/1 knapsack over c = 0..k, h = 0..10
  const dp = new Uint32Array((k + 1) * 11);
  dp[0] = 1;
  for (let i = 0; i < n; i++) {
    const hv = cardHcp(cards[i]!.rank);
    const maxC = Math.min(k, i + 1);
    for (let c = maxC; c >= 1; c--) {
      const dst = c * 11;
      const src = (c - 1) * 11;
      for (let h = 10; h >= hv; h--) {
        dp[dst + h]! += dp[src + h - hv]!;
      }
    }
  }
  const base = k * 11;
  for (let h = 0; h <= 10; h++) {
    outWays[h] = dp[base + h]!;
  }
}

/**
 * Finds the closest achievable HCP to `target` given a ways array `ways[0..maxH]`.
 */
function findClosestFeasibleHcp(
  ways: Uint32Array,
  maxH: number,
  target: number,
): number {
  const clamped = target < 0 ? 0 : target > maxH ? maxH : target;
  if (ways[clamped]! > 0) return clamped;
  for (let d = 1; d <= maxH; d++) {
    if (clamped - d >= 0 && ways[clamped - d]! > 0) return clamped - d;
    if (clamped + d <= maxH && ways[clamped + d]! > 0) return clamped + d;
  }
  return -1;
}

function shuffleCardsInPlace(cards: Card[], rand: () => number): void {
  for (let i = cards.length - 1; i > 0; i--) {
    const j = Math.floor(rand() * (i + 1));
    const tmp = cards[i]!;
    cards[i] = cards[j]!;
    cards[j] = tmp;
  }
}

function maskHcp(mask: number): number {
  let pts = 0;
  let hi = mask >>> 9; // bits 9..12 => J, Q, K, A
  let idx = 9;
  while (hi !== 0) {
    if ((hi & 1) !== 0) pts += BIT_HCP[idx]!;
    hi >>>= 1;
    idx++;
  }
  return pts;
}

export interface WeightedBitboardWorld {
  hands: Int32Array;
  weight: number;
}

interface RemainingAuctionBounds {
  minHcp: number;
  maxHcp: number;
  minSuit: [number, number, number, number];
  maxSuit: [number, number, number, number];
  active: boolean;
}

function buildRemainingAuctionBounds(
  raw: SeatAuctionConstraint,
  seat: Seat,
  stats: PlayedSeatStats,
): RemainingAuctionBounds {
  if (!raw.hasInfo || !stats.complete) {
    return {
      minHcp: 0,
      maxHcp: 40,
      minSuit: [0, 0, 0, 0],
      maxSuit: [13, 13, 13, 13],
      active: false,
    };
  }
  const playedHcp = stats.hcp[seat];
  const playedSuits = stats.suits[seat];
  const minHcp = Math.max(0, raw.minHcp - playedHcp);
  const maxHcp = Math.max(0, raw.maxHcp - playedHcp);
  const minSuit: [number, number, number, number] = [
    Math.max(0, raw.minSuitLen.S - playedSuits.S),
    Math.max(0, raw.minSuitLen.H - playedSuits.H),
    Math.max(0, raw.minSuitLen.D - playedSuits.D),
    Math.max(0, raw.minSuitLen.C - playedSuits.C),
  ];
  const maxSuit: [number, number, number, number] = [
    Math.max(0, raw.maxSuitLen.S - playedSuits.S),
    Math.max(0, raw.maxSuitLen.H - playedSuits.H),
    Math.max(0, raw.maxSuitLen.D - playedSuits.D),
    Math.max(0, raw.maxSuitLen.C - playedSuits.C),
  ];
  return { minHcp, maxHcp, minSuit, maxSuit, active: true };
}

function computeAuctionPenaltyForSeat(
  m0: number,
  m1: number,
  m2: number,
  m3: number,
  bounds: RemainingAuctionBounds,
): number {
  if (!bounds.active) return 0;
  let penalty = 0;

  const hcp = maskHcp(m0) + maskHcp(m1) + maskHcp(m2) + maskHcp(m3);
  if (hcp < bounds.minHcp) penalty += (bounds.minHcp - hcp) * 1.4;
  else if (hcp > bounds.maxHcp) penalty += (hcp - bounds.maxHcp) * 1.4;

  const l0 = POPCOUNT13[m0]!;
  const l1 = POPCOUNT13[m1]!;
  const l2 = POPCOUNT13[m2]!;
  const l3 = POPCOUNT13[m3]!;

  if (l0 < bounds.minSuit[0]) penalty += (bounds.minSuit[0] - l0) * 2.5;
  else if (l0 > bounds.maxSuit[0]) penalty += (l0 - bounds.maxSuit[0]) * 1.8;

  if (l1 < bounds.minSuit[1]) penalty += (bounds.minSuit[1] - l1) * 2.5;
  else if (l1 > bounds.maxSuit[1]) penalty += (l1 - bounds.maxSuit[1]) * 1.8;

  if (l2 < bounds.minSuit[2]) penalty += (bounds.minSuit[2] - l2) * 2.5;
  else if (l2 > bounds.maxSuit[2]) penalty += (l2 - bounds.maxSuit[2]) * 1.8;

  if (l3 < bounds.minSuit[3]) penalty += (bounds.minSuit[3] - l3) * 2.5;
  else if (l3 > bounds.maxSuit[3]) penalty += (l3 - bounds.maxSuit[3]) * 1.8;

  return penalty;
}

/**
 * Samples up to `maxDistinctWorlds` deduplicated, weighted 4-hand bitboard worlds
 * strictly respecting:
 * 1. Viewer's hand, revealed dummy hand, played cards, and remaining card counts.
 * 2. Strict known voids (`tracker.voidSeats`) — zero void leakage!
 * 3. Visible Fact Sheet exact remaining suit lengths (Levels 1–9).
 * 4. Visible Fact Sheet exact remaining HCP (Levels 3–9).
 * 5. Auction-inferred HCP and suit length ranges via importance weighting (Levels 9–10).
 */
function sampleWeightedBitboardWorlds(
  view: SanitizedGameView,
  tracker: CardTracker,
  maxDistinctWorlds: number,
): WeightedBitboardWorld[] {
  const knownHands: Partial<Record<Seat, readonly Card[]>> = {};
  if (view.viewerSeat) {
    knownHands[view.viewerSeat] = view.yourHand;
  }
  if (view.dummySeat && view.dummyRevealed && view.dummyHand) {
    knownHands[view.dummySeat] = view.dummyHand;
  }

  const baseBits = new Int32Array(16);
  for (let s = 0; s < 4; s++) {
    const seat = SEATS[s]!;
    const hand = knownHands[seat];
    if (!hand) continue;
    const base = s << 2;
    for (let i = 0; i < hand.length; i++) {
      const c = hand[i]!;
      baseBits[base | SUIT_TO_IDX[c.suit]]! |= 1 << (c.rank - 2);
    }
  }

  const unknownSeats = SEATS.filter((s) => !knownHands[s]);
  if (unknownSeats.length === 0) {
    return [{ hands: baseBits, weight: 1 }];
  }
  if (unknownSeats.length > 2) {
    return [];
  }

  // Collect all unseen remaining cards
  const knownKeys = new Set<string>(tracker.playedKeys);
  for (const s of SEATS) {
    const hand = knownHands[s];
    if (hand) {
      for (let i = 0; i < hand.length; i++) {
        knownKeys.add(cardKey(hand[i]!));
      }
    }
  }

  const unseenPool: Card[] = [];
  for (const suit of SUITS) {
    for (const rank of RANKS) {
      if (!knownKeys.has(`${suit}-${rank}`)) {
        unseenPool.push({ suit, rank });
      }
    }
  }

  const seatA = unknownSeats[0]!;
  const seatB = unknownSeats[1];
  const needA = view.cardCounts[seatA];
  const needB = seatB ? view.cardCounts[seatB] : 0;

  if (unseenPool.length !== needA + needB) {
    return [];
  }

  if (!seatB) {
    const onlyBits = new Int32Array(baseBits);
    const aBase = SEAT_TO_IDX[seatA] << 2;
    for (let i = 0; i < unseenPool.length; i++) {
      const c = unseenPool[i]!;
      onlyBits[aBase | SUIT_TO_IDX[c.suit]]! |= 1 << (c.rank - 2);
    }
    return [{ hands: onlyBits, weight: 1 }];
  }

  const seatAIdx = SEAT_TO_IDX[seatA];
  const seatBIdx = SEAT_TO_IDX[seatB];
  const aBase = seatAIdx << 2;
  const bBase = seatBIdx << 2;

  const stats = computePlayedSeatStats(view);
  const unseenBySuit: [Card[], Card[], Card[], Card[]] = [[], [], [], []];
  const unseenSuitMasks = [0, 0, 0, 0];
  let totalUnseenHcp = 0;
  for (let i = 0; i < unseenPool.length; i++) {
    const c = unseenPool[i]!;
    const su = SUIT_TO_IDX[c.suit];
    unseenBySuit[su]!.push(c);
    unseenSuitMasks[su]! |= 1 << (c.rank - 2);
    totalUnseenHcp += cardHcp(c.rank);
  }

  // 1. Check visible Fact Sheet remaining suit lengths
  const rawTargetsA = computeRemainingSuitTargets(view, seatA, stats);
  const rawTargetsB = computeRemainingSuitTargets(view, seatB, stats);
  let needSuitsA: [number, number, number, number] | null = null;

  const suitTargetsConsistentWithVoids = (
    cand: [number, number, number, number],
  ): boolean => {
    for (let s = 0; s < 4; s++) {
      const suit = SUITS[s]!;
      const totalInSuit = unseenBySuit[s]!.length;
      if (cand[s]! < 0 || cand[s]! > totalInSuit) return false;
      if (tracker.voidSeats[seatA].has(suit) && cand[s]! > 0) return false;
      if (tracker.voidSeats[seatB].has(suit) && cand[s]! < totalInSuit) {
        return false;
      }
    }
    return cand[0] + cand[1] + cand[2] + cand[3] === needA;
  };

  if (rawTargetsA) {
    const candidate: [number, number, number, number] = [
      rawTargetsA.S,
      rawTargetsA.H,
      rawTargetsA.D,
      rawTargetsA.C,
    ];
    if (suitTargetsConsistentWithVoids(candidate)) {
      needSuitsA = candidate;
    }
  } else if (rawTargetsB) {
    const candidate: [number, number, number, number] = [
      unseenBySuit[0].length - rawTargetsB.S,
      unseenBySuit[1].length - rawTargetsB.H,
      unseenBySuit[2].length - rawTargetsB.D,
      unseenBySuit[3].length - rawTargetsB.C,
    ];
    if (suitTargetsConsistentWithVoids(candidate)) {
      needSuitsA = candidate;
    }
  }

  // 2. Check visible Fact Sheet remaining HCP (Levels 3–9)
  const rawHcpA = computeRemainingHcpTarget(view, seatA, stats);
  const rawHcpB = computeRemainingHcpTarget(view, seatB, stats);
  let targetHcpA: number | null = null;
  if (rawHcpA !== null && rawHcpA <= totalUnseenHcp) {
    if (rawHcpB === null || rawHcpA + rawHcpB === totalUnseenHcp) {
      targetHcpA = rawHcpA;
    }
  } else if (rawHcpB !== null && rawHcpB <= totalUnseenHcp) {
    targetHcpA = totalUnseenHcp - rawHcpB;
  }

  // 3. Auction constraints (Levels 9–10; Fact-Sheet auctions in Levels 1–8 are skipped)
  const auctionConstraints = inferAuctionConstraints(view);
  const auctionBoundsA = buildRemainingAuctionBounds(
    auctionConstraints[seatA],
    seatA,
    stats,
  );
  const auctionBoundsB = buildRemainingAuctionBounds(
    auctionConstraints[seatB],
    seatB,
    stats,
  );
  const hasAuctionInfo = auctionBoundsA.active || auctionBoundsB.active;

  // 4. Deterministic PRNG seed derived strictly from public view info
  const seedBasis = view.seed ?? derivePublicViewSeed(view);
  const baseSeed =
    ((seedBasis ^
      Math.imul(view.completedTricksCount, 2654435761) ^
      Math.imul(view.currentTrick.length, 97)) >>>
      0) ||
    1;
  const rand = mulberry32(baseSeed);

  // Sample pool size: larger when filtering/weighting by auction constraints
  const sampleDraws = hasAuctionInfo
    ? Math.max(64, maxDistinctWorlds * 4)
    : Math.max(maxDistinctWorlds * 2, 24);

  interface WorldEntry {
    m0: number;
    m1: number;
    m2: number;
    m3: number;
    hits: number;
    penalty: number;
  }
  const byKey = new Map<number, WorldEntry>();

  const recordSample = (
    m0: number,
    m1: number,
    m2: number,
    m3: number,
  ): void => {
    const key = ((m0 << 13) | m1) * 67108864 + ((m2 << 13) | m3);
    const existing = byKey.get(key);
    if (existing) {
      existing.hits += 1;
      return;
    }
    const b0 = unseenSuitMasks[0]! ^ m0;
    const b1 = unseenSuitMasks[1]! ^ m1;
    const b2 = unseenSuitMasks[2]! ^ m2;
    const b3 = unseenSuitMasks[3]! ^ m3;
    const penalty = hasAuctionInfo
      ? computeAuctionPenaltyForSeat(m0, m1, m2, m3, auctionBoundsA) +
        computeAuctionPenaltyForSeat(b0, b1, b2, b3, auctionBoundsB)
      : 0;
    byKey.set(key, { m0, m1, m2, m3, hits: 1, penalty });
  };

  if (needSuitsA !== null) {
    // =========================================================================
    // CASE 1: Exact per-suit counts known from visible Fact Sheet!
    // (Voids are automatically satisfied since needSuitsA[s] === 0 / len[s])
    // =========================================================================
    if (targetHcpA !== null) {
      // Exact Fact Sheet suits + exact Fact Sheet remaining HCP via uniform DP!
      const suitWays: [Uint32Array, Uint32Array, Uint32Array, Uint32Array] = [
        new Uint32Array(11),
        new Uint32Array(11),
        new Uint32Array(11),
        new Uint32Array(11),
      ];
      for (let s = 0; s < 4; s++) {
        computeSuitHcpWays(unseenBySuit[s]!, needSuitsA[s]!, suitWays[s]!);
      }

      const maxTotalHcp = Math.min(40, totalUnseenHcp);
      const suffixWays: Uint32Array[] = [
        new Uint32Array(maxTotalHcp + 1),
        new Uint32Array(maxTotalHcp + 1),
        new Uint32Array(maxTotalHcp + 1),
        new Uint32Array(maxTotalHcp + 1),
        new Uint32Array(maxTotalHcp + 1),
      ];
      suffixWays[4]![0] = 1;
      for (let s = 3; s >= 0; s--) {
        const cur = suffixWays[s]!;
        const nxt = suffixWays[s + 1]!;
        const sw = suitWays[s]!;
        for (let h = 0; h <= maxTotalHcp; h++) {
          let sum = 0;
          const lim = h < 10 ? h : 10;
          for (let hs = 0; hs <= lim; hs++) {
            const w = sw[hs]!;
            if (w > 0) sum += w * nxt[h - hs]!;
          }
          cur[h] = sum;
        }
      }

      const effTargetHcp = findClosestFeasibleHcp(
        suffixWays[0]!,
        maxTotalHcp,
        targetHcpA,
      );

      if (effTargetHcp >= 0) {
        const totalWays = suffixWays[0]![effTargetHcp]!;
        const draws = totalWays === 1 ? 1 : sampleDraws;
        for (let d = 0; d < draws; d++) {
          let remH = effTargetHcp;
          let m0 = 0;
          let m1 = 0;
          let m2 = 0;
          let m3 = 0;

          for (let s = 0; s < 4; s++) {
            const sw = suitWays[s]!;
            const nxt = suffixWays[s + 1]!;
            const lim = remH < 10 ? remH : 10;
            let totalSuitW = 0;
            for (let hs = 0; hs <= lim; hs++) {
              totalSuitW += sw[hs]! * nxt[remH - hs]!;
            }
            let r = rand() * totalSuitW;
            let chosenHs = 0;
            for (let hs = 0; hs <= lim; hs++) {
              const w = sw[hs]! * nxt[remH - hs]!;
              if (w > 0) {
                if (r < w) {
                  chosenHs = hs;
                  break;
                }
                r -= w;
              }
            }
            remH -= chosenHs;

            const cardsS = unseenBySuit[s]!;
            const idxMask = sampleExactHcpIndexMask(
              cardsS,
              needSuitsA[s]!,
              chosenHs,
              rand,
            );
            let suitMask = 0;
            if (idxMask >= 0) {
              for (let i = 0; i < cardsS.length; i++) {
                if ((idxMask & (1 << i)) !== 0) {
                  suitMask |= 1 << (cardsS[i]!.rank - 2);
                }
              }
            }
            if (s === 0) m0 = suitMask;
            else if (s === 1) m1 = suitMask;
            else if (s === 2) m2 = suitMask;
            else m3 = suitMask;
          }
          recordSample(m0, m1, m2, m3);
        }
      }
    }

    // Levels 1–2 (suits only, no HCP) or fallback if HCP DP wasn't run
    if (byKey.size === 0) {
      const workSuits: [Card[], Card[], Card[], Card[]] = [
        [...unseenBySuit[0]],
        [...unseenBySuit[1]],
        [...unseenBySuit[2]],
        [...unseenBySuit[3]],
      ];
      // Check if completely deterministic (every suit need is 0 or all)
      const isUnique =
        (needSuitsA[0] === 0 || needSuitsA[0] === workSuits[0].length) &&
        (needSuitsA[1] === 0 || needSuitsA[1] === workSuits[1].length) &&
        (needSuitsA[2] === 0 || needSuitsA[2] === workSuits[2].length) &&
        (needSuitsA[3] === 0 || needSuitsA[3] === workSuits[3].length);
      const draws = isUnique ? 1 : sampleDraws;

      for (let d = 0; d < draws; d++) {
        let m0 = 0;
        let m1 = 0;
        let m2 = 0;
        let m3 = 0;
        for (let s = 0; s < 4; s++) {
          const arr = workSuits[s]!;
          const k = needSuitsA[s]!;
          if (k === 0) continue;
          if (k < arr.length) shuffleCardsInPlace(arr, rand);
          let suitMask = 0;
          for (let i = 0; i < k; i++) {
            suitMask |= 1 << (arr[i]!.rank - 2);
          }
          if (s === 0) m0 = suitMask;
          else if (s === 1) m1 = suitMask;
          else if (s === 2) m2 = suitMask;
          else m3 = suitMask;
        }
        recordSample(m0, m1, m2, m3);
      }
    }
  } else {
    // =========================================================================
    // CASE 2: No Fact Sheet suit lengths -> strict void-compliant partitioning!
    // Separate mustA (bVoid & !aVoid), mustB (aVoid & !bVoid), and flex.
    // Zero void leakage guaranteed whenever feasible!
    // =========================================================================
    const mustA: Card[] = [];
    const mustB: Card[] = [];
    const flex: Card[] = [];

    for (let i = 0; i < unseenPool.length; i++) {
      const c = unseenPool[i]!;
      const aVoid = tracker.voidSeats[seatA].has(c.suit);
      const bVoid = tracker.voidSeats[seatB].has(c.suit);
      if (aVoid && !bVoid) {
        mustB.push(c);
      } else if (bVoid && !aVoid) {
        mustA.push(c);
      } else {
        flex.push(c);
      }
    }

    // Defensive recovery only if an impossible synthetic state over-constrained voids
    while (mustA.length > needA) {
      flex.push(mustA.pop()!);
    }
    while (mustB.length > needB) {
      flex.push(mustB.pop()!);
    }

    const remNeedA = needA - mustA.length;
    let mustAMask0 = 0;
    let mustAMask1 = 0;
    let mustAMask2 = 0;
    let mustAMask3 = 0;
    let mustAHcp = 0;
    for (let i = 0; i < mustA.length; i++) {
      const c = mustA[i]!;
      const bit = 1 << (c.rank - 2);
      if (c.suit === 'S') mustAMask0 |= bit;
      else if (c.suit === 'H') mustAMask1 |= bit;
      else if (c.suit === 'D') mustAMask2 |= bit;
      else mustAMask3 |= bit;
      mustAHcp += cardHcp(c.rank);
    }

    if (remNeedA === 0 || remNeedA === flex.length) {
      // Uniquely determined by voids!
      let m0 = mustAMask0;
      let m1 = mustAMask1;
      let m2 = mustAMask2;
      let m3 = mustAMask3;
      if (remNeedA === flex.length) {
        for (let i = 0; i < flex.length; i++) {
          const c = flex[i]!;
          const bit = 1 << (c.rank - 2);
          if (c.suit === 'S') m0 |= bit;
          else if (c.suit === 'H') m1 |= bit;
          else if (c.suit === 'D') m2 |= bit;
          else m3 |= bit;
        }
      }
      recordSample(m0, m1, m2, m3);
    } else if (targetHcpA !== null) {
      // Exact HCP target over `flex` while strictly preserving mustA / mustB voids!
      const flexTargetHcp = targetHcpA - mustAHcp;
      // Check feasibility; if exact infeasible, find closest achievable HCP in flex
      const maxFlexHcp = flex.reduce((acc, c) => acc + cardHcp(c.rank), 0);
      let effFlexHcp = flexTargetHcp;
      if (
        sampleExactHcpIndexMask(flex, remNeedA, effFlexHcp, rand) < 0
      ) {
        effFlexHcp = -1;
        for (let d = 1; d <= Math.max(maxFlexHcp, Math.abs(flexTargetHcp)); d++) {
          if (
            flexTargetHcp - d >= 0 &&
            sampleExactHcpIndexMask(flex, remNeedA, flexTargetHcp - d, rand) >= 0
          ) {
            effFlexHcp = flexTargetHcp - d;
            break;
          }
          if (
            flexTargetHcp + d <= maxFlexHcp &&
            sampleExactHcpIndexMask(flex, remNeedA, flexTargetHcp + d, rand) >= 0
          ) {
            effFlexHcp = flexTargetHcp + d;
            break;
          }
        }
      }

      if (effFlexHcp >= 0) {
        for (let d = 0; d < sampleDraws; d++) {
          const idxMask = sampleExactHcpIndexMask(flex, remNeedA, effFlexHcp, rand);
          if (idxMask < 0) continue;
          let m0 = mustAMask0;
          let m1 = mustAMask1;
          let m2 = mustAMask2;
          let m3 = mustAMask3;
          for (let i = 0; i < flex.length; i++) {
            if ((idxMask & (1 << i)) !== 0) {
              const c = flex[i]!;
              const bit = 1 << (c.rank - 2);
              if (c.suit === 'S') m0 |= bit;
              else if (c.suit === 'H') m1 |= bit;
              else if (c.suit === 'D') m2 |= bit;
              else m3 |= bit;
            }
          }
          recordSample(m0, m1, m2, m3);
        }
      }
    }

    // Standard void-compliant random sampling (with auction importance weighting!)
    if (byKey.size === 0) {
      const workFlex = [...flex];
      for (let d = 0; d < sampleDraws; d++) {
        shuffleCardsInPlace(workFlex, rand);
        let m0 = mustAMask0;
        let m1 = mustAMask1;
        let m2 = mustAMask2;
        let m3 = mustAMask3;
        for (let i = 0; i < remNeedA; i++) {
          const c = workFlex[i]!;
          const bit = 1 << (c.rank - 2);
          if (c.suit === 'S') m0 |= bit;
          else if (c.suit === 'H') m1 |= bit;
          else if (c.suit === 'D') m2 |= bit;
          else m3 |= bit;
        }
        recordSample(m0, m1, m2, m3);
      }
    }
  }

  // Convert deduplicated entries into weighted worlds, shifting penalties by
  // minPenalty so importance weights never underflow even after non-standard bids.
  let minPenalty = Infinity;
  for (const entry of byKey.values()) {
    if (entry.penalty < minPenalty) minPenalty = entry.penalty;
  }
  if (!Number.isFinite(minPenalty)) minPenalty = 0;

  const ranked: Array<{ entry: WorldEntry; weight: number }> = [];
  for (const entry of byKey.values()) {
    const relPenalty = entry.penalty - minPenalty;
    const weight = entry.hits * Math.exp(-relPenalty);
    if (weight > 1e-6) {
      ranked.push({ entry, weight });
    }
  }

  // Prioritize highest-weight (most auction-consistent & probable) worlds first
  ranked.sort((a, b) => b.weight - a.weight);
  const limit = Math.min(ranked.length, maxDistinctWorlds);

  const worlds: WeightedBitboardWorld[] = [];
  for (let i = 0; i < limit; i++) {
    const { entry, weight } = ranked[i]!;
    const hands = new Int32Array(baseBits);
    hands[aBase | 0] = entry.m0;
    hands[aBase | 1] = entry.m1;
    hands[aBase | 2] = entry.m2;
    hands[aBase | 3] = entry.m3;
    hands[bBase | 0] = unseenSuitMasks[0]! ^ entry.m0;
    hands[bBase | 1] = unseenSuitMasks[1]! ^ entry.m1;
    hands[bBase | 2] = unseenSuitMasks[2]! ^ entry.m2;
    hands[bBase | 3] = unseenSuitMasks[3]! ^ entry.m3;
    worlds.push({ hands, weight });
  }

  return worlds;
}

/**
 * Exported helper returning sampled consistent worlds as card records with
 * importance weights (used for unit testing sampling invariants).
 */
export function sampleConsistentWorlds(
  view: SanitizedGameView,
  tracker: CardTracker,
  count: number,
): Array<{ hands: Record<Seat, Card[]>; weight: number }> {
  const bitWorlds = sampleWeightedBitboardWorlds(view, tracker, count);
  return bitWorlds.map((w) => ({
    hands: unpackHandsBitboard(w.hands),
    weight: w.weight,
  }));
}

// ============================================================================
// Adaptive Endgame Card Selection with Contract-Score Objective
// ============================================================================

function getAdaptiveBudget(remainingTricks: number): {
  maxWorlds: number;
  totalNodes: number;
  softTimeMs: number;
  hardTimeMs: number;
} {
  if (remainingTricks <= 3) {
    return {
      maxWorlds: 24,
      totalNodes: 30_000,
      softTimeMs: 4.5,
      hardTimeMs: 7.0,
    };
  }
  if (remainingTricks === 4) {
    return {
      maxWorlds: 20,
      totalNodes: 26_000,
      softTimeMs: 5.0,
      hardTimeMs: 7.5,
    };
  }
  if (remainingTricks === 5) {
    return {
      maxWorlds: 16,
      totalNodes: 28_000,
      softTimeMs: 5.5,
      hardTimeMs: 8.0,
    };
  }
  // remainingTricks === 6 (Trick 8)
  return {
    maxWorlds: 16,
    totalNodes: 30_000,
    softTimeMs: 5.5,
    hardTimeMs: 8.0,
  };
}

/**
 * Runs constrained Monte Carlo + bitboard Double-Dummy Alpha-Beta search during
 * endgames / late mid-games (`<= 6` tricks remaining, i.e., Tricks 8–13).
 *
 * Optimizes expected contract score (`scoreHand`) from the acting partnership's
 * perspective, breaking ties by expected tricks and `heuristicTieBreaker`.
 * Strictly fair-information — never peeks at hidden hands or hidden Fact Sheets.
 *
 * Returns the optimal legal card, or `null` if outside endgame range or if all
 * legal cards are rank-equivalent.
 */
export function chooseEndgameCard(
  view: SanitizedGameView,
  tracker: CardTracker,
  heuristicTieBreaker: Card,
): Card | null {
  if (!view.contract || !view.dummyRevealed) return null;

  const remainingTricks = 13 - view.completedTricksCount;
  if (remainingTricks > ENDGAME_MAX_TRICKS || remainingTricks <= 0) {
    return null;
  }

  if (view.legalCards.length <= 1) return null;

  // Include currentTrick cards so ranks on the table separate legal cards cleanly
  const activeBySuit: Record<Suit, Rank[]> = {
    S: [...tracker.unplayedBySuit.S],
    H: [...tracker.unplayedBySuit.H],
    D: [...tracker.unplayedBySuit.D],
    C: [...tracker.unplayedBySuit.C],
  };
  for (let i = 0; i < view.currentTrick.length; i++) {
    const play = view.currentTrick[i]!;
    activeBySuit[play.card.suit].push(play.card.rank);
  }

  const candidates = pruneEquivalentCards(view.legalCards, activeBySuit);
  if (candidates.length <= 1) return null;

  const budget = getAdaptiveBudget(remainingTricks);
  const worlds = sampleWeightedBitboardWorlds(view, tracker, budget.maxWorlds);
  if (worlds.length === 0) return null;

  // Start the search wall-clock timer after sampling so setup/JIT overhead
  // never starves the first world.
  const startTime = nowMs();
  const softDeadline = startTime + budget.softTimeMs;
  const hardDeadline = startTime + budget.hardTimeMs;

  const strain = view.contract.strain;
  const maxSide = partnershipOf(view.currentTurn);
  const currentTurnIdx = SEAT_TO_IDX[view.currentTurn];

  searchTrump = strain === 'NT' ? -1 : SUIT_TO_IDX[strain];
  searchMaxSide = maxSide === 'NS' ? 0 : 1;

  // Precompute exact contract score for each possible remaining trick outcome (0..remainingTricks)
  const scoreByTricks = new Int32Array(remainingTricks + 1);
  for (let t = 0; t <= remainingTricks; t++) {
    const finalNs =
      maxSide === 'NS'
        ? view.nsTricks + t
        : view.nsTricks + (remainingTricks - t);
    const finalEw =
      maxSide === 'EW'
        ? view.ewTricks + t
        : view.ewTricks + (remainingTricks - t);
    const handScore = scoreHand(view.contract, finalNs, finalEw, {
      level: view.level,
      vulnerability: view.vulnerability,
    });
    scoreByTricks[t] =
      maxSide === 'NS'
        ? handScore.nsDelta - handScore.ewDelta
        : handScore.ewDelta - handScore.nsDelta;
  }

  const numCandidates = candidates.length;
  const candSuits = new Int8Array(numCandidates);
  const candBits = new Int8Array(numCandidates);
  for (let i = 0; i < numCandidates; i++) {
    const c = candidates[i]!;
    candSuits[i] = SUIT_TO_IDX[c.suit];
    candBits[i] = c.rank - 2;
  }

  const weightedScore = new Float64Array(numCandidates);
  const weightedTricks = new Float64Array(numCandidates);
  const worldTricks = new Int8Array(numCandidates);

  // Give a single unique world extra node budget so exact puzzles solve completely
  let remainingTotalNodes =
    worlds.length === 1 ? Math.max(budget.totalNodes, 45_000) : budget.totalNodes;
  let solvedWorldsCount = 0;

  for (let w = 0; w < worlds.length; w++) {
    if (w > 0) {
      if (remainingTotalNodes <= 0 || nowMs() >= softDeadline) {
        break;
      }
    }

    const world = worlds[w]!;
    // Share ONE Transposition Table across all root candidates in this world!
    clearTT();

    const worldsLeft = worlds.length - w;
    const perWorldNodes =
      worlds.length === 1
        ? remainingTotalNodes
        : Math.min(
            6000,
            Math.max(
              2400,
              Math.floor(remainingTotalNodes / Math.min(worldsLeft, 4)),
            ),
          );
    const perCandNodes = Math.max(
      1200,
      Math.floor(perWorldNodes / numCandidates),
    );

    let prevHint = -1;
    let worldTimedOut = false;

    for (let i = 0; i < numCandidates; i++) {
      // On w === 0, govern search deterministically by its bounded perCandNodes cap
      // (no premature wall-clock abort if an OS preemption or GC pauses the thread).
      // On w >= 1, enforce hardDeadline and discard any incomplete world so we never
      // accumulate partial/biased world scores.
      let candDeadline: number;
      if (w === 0) {
        candDeadline = Infinity;
      } else {
        if (nowMs() >= hardDeadline) {
          worldTimedOut = true;
          break;
        }
        candDeadline = hardDeadline;
      }

      const res = evaluateRootCandidateInWorld(
        world.hands,
        currentTurnIdx,
        candSuits[i]!,
        candBits[i]!,
        view.currentTrick,
        remainingTricks,
        prevHint,
        perCandNodes,
        candDeadline,
      );

      remainingTotalNodes -= res.nodesUsed;
      if (w > 0 && res.aborted && nowMs() >= hardDeadline) {
        worldTimedOut = true;
        break;
      }

      worldTricks[i] = res.tricks;
      prevHint = res.tricks;
    }

    if (worldTimedOut && solvedWorldsCount > 0) {
      break;
    }

    const weight = world.weight;
    for (let i = 0; i < numCandidates; i++) {
      const t = worldTricks[i]!;
      weightedScore[i]! += weight * scoreByTricks[t]!;
      weightedTricks[i]! += weight * t;
    }
    solvedWorldsCount++;
  }

  if (solvedWorldsCount === 0) return null;

  // Find maximum expected contract score, breaking ties by expected tricks
  const EPS = 1e-6;
  let bestScore = -Infinity;
  let bestTricks = -Infinity;

  for (let i = 0; i < numCandidates; i++) {
    const s = weightedScore[i]!;
    const t = weightedTricks[i]!;
    if (
      s > bestScore + EPS ||
      (Math.abs(s - bestScore) <= EPS && t > bestTricks + EPS)
    ) {
      bestScore = s;
      bestTricks = t;
    }
  }

  // Prefer heuristicTieBreaker (or its touching equivalent) if it achieves the best score & tricks
  const heuristicIdx = candidates.findIndex((c) => {
    if (cardEquals(c, heuristicTieBreaker)) return true;
    if (c.suit !== heuristicTieBreaker.suit) return false;
    const lo = Math.min(c.rank, heuristicTieBreaker.rank);
    const hi = Math.max(c.rank, heuristicTieBreaker.rank);
    const separated = activeBySuit[c.suit].some(
      (r) =>
        r > lo &&
        r < hi &&
        !view.legalCards.some((lc) => lc.suit === c.suit && lc.rank === r),
    );
    return !separated;
  });

  if (
    heuristicIdx !== -1 &&
    Math.abs(weightedScore[heuristicIdx]! - bestScore) <= EPS &&
    Math.abs(weightedTricks[heuristicIdx]! - bestTricks) <= EPS
  ) {
    return heuristicTieBreaker;
  }

  let bestIdx = 0;
  for (let i = 0; i < numCandidates; i++) {
    if (
      Math.abs(weightedScore[i]! - bestScore) <= EPS &&
      Math.abs(weightedTricks[i]! - bestTricks) <= EPS
    ) {
      bestIdx = i;
      break;
    }
  }

  return candidates[bestIdx] ?? null;
}

export interface EndgameCandidateEvaluation {
  card: Card;
  equivalentCards: Card[];
  /** Expected remaining tricks won by the acting partnership */
  expectedRemainingTricks: number;
  /** Expected total tricks (completed + remaining) for the acting partnership */
  expectedTotalTricks: number;
  /** Expected contract score delta from the acting partnership's perspective */
  expectedScore: number;
  /** Fraction (0..1) of solved worlds where the acting side meets its goal (makes contract for declarer, sets for defense) */
  goalSuccessRate: number;
  worldsSolved: number;
}

export interface EndgameAnalysisResult {
  bestCard: Card;
  candidates: EndgameCandidateEvaluation[];
  worldsSolved: number;
  remainingTricks: number;
  exactSingleWorld: boolean;
}

export interface EndgameCoachOptions {
  maxTricks?: number;
  maxWorlds?: number;
  totalNodes?: number;
  softTimeMs?: number;
  hardTimeMs?: number;
}

function getCoachBudget(
  remainingTricks: number,
  options?: EndgameCoachOptions,
): {
  maxWorlds: number;
  totalNodes: number;
  softTimeMs: number;
  hardTimeMs: number;
} {
  const defaults =
    remainingTricks <= 4
      ? { maxWorlds: 28, totalNodes: 90_000, softTimeMs: 70, hardTimeMs: 120 }
      : remainingTricks <= 6
        ? {
            maxWorlds: 24,
            totalNodes: 110_000,
            softTimeMs: 110,
            hardTimeMs: 180,
          }
        : {
            maxWorlds: 16,
            totalNodes: 140_000,
            softTimeMs: 140,
            hardTimeMs: 220,
          };

  return {
    maxWorlds: options?.maxWorlds ?? defaults.maxWorlds,
    totalNodes: options?.totalNodes ?? defaults.totalNodes,
    softTimeMs: options?.softTimeMs ?? defaults.softTimeMs,
    hardTimeMs: options?.hardTimeMs ?? defaults.hardTimeMs,
  };
}

function areRankEquivalentInLegal(
  a: Card,
  b: Card,
  legalCards: readonly Card[],
  activeBySuit: Record<Suit, readonly Rank[]>,
): boolean {
  if (cardEquals(a, b)) return true;
  if (a.suit !== b.suit) return false;
  const lo = Math.min(a.rank, b.rank);
  const hi = Math.max(a.rank, b.rank);
  const separated = activeBySuit[a.suit].some(
    (r) =>
      r > lo &&
      r < hi &&
      !legalCards.some((lc) => lc.suit === a.suit && lc.rank === r),
  );
  return !separated;
}

/**
 * On-demand coach evaluator returning per-candidate expected tricks, expected
 * contract score, and contract make/set probability across constrained fair-info
 * worlds during late mid-games & endgames (default: Tricks 7–13, `<= 7` tricks left).
 */
export function evaluateEndgameCandidates(
  view: SanitizedGameView,
  tracker: CardTracker,
  heuristicTieBreaker: Card,
  options?: EndgameCoachOptions,
): EndgameAnalysisResult | null {
  if (!view.contract || !view.dummyRevealed) return null;

  const maxTricks = options?.maxTricks ?? ENDGAME_COACH_MAX_TRICKS;
  const remainingTricks = 13 - view.completedTricksCount;
  if (remainingTricks > maxTricks || remainingTricks <= 0) {
    return null;
  }
  if (view.legalCards.length <= 1) return null;

  const activeBySuit: Record<Suit, Rank[]> = {
    S: [...tracker.unplayedBySuit.S],
    H: [...tracker.unplayedBySuit.H],
    D: [...tracker.unplayedBySuit.D],
    C: [...tracker.unplayedBySuit.C],
  };
  for (let i = 0; i < view.currentTrick.length; i++) {
    const play = view.currentTrick[i]!;
    activeBySuit[play.card.suit].push(play.card.rank);
  }

  const candidates = pruneEquivalentCards(view.legalCards, activeBySuit);
  if (candidates.length <= 1) return null;

  const budget = getCoachBudget(remainingTricks, options);
  const worlds = sampleWeightedBitboardWorlds(view, tracker, budget.maxWorlds);
  if (worlds.length === 0) return null;

  const startTime = nowMs();
  const softDeadline = startTime + budget.softTimeMs;
  const hardDeadline = startTime + budget.hardTimeMs;

  const strain = view.contract.strain;
  const maxSide = partnershipOf(view.currentTurn);
  const declarerSide = partnershipOf(view.contract.declarer);
  const isDeclarerSide = maxSide === declarerSide;
  const currentTurnIdx = SEAT_TO_IDX[view.currentTurn];
  const ourCurrentTricks = maxSide === 'NS' ? view.nsTricks : view.ewTricks;
  const targetTricks = 6 + view.contract.level;
  const goalTricksNeeded = isDeclarerSide ? targetTricks : 14 - targetTricks;

  searchTrump = strain === 'NT' ? -1 : SUIT_TO_IDX[strain];
  searchMaxSide = maxSide === 'NS' ? 0 : 1;

  const scoreByTricks = new Int32Array(remainingTricks + 1);
  for (let t = 0; t <= remainingTricks; t++) {
    const finalNs =
      maxSide === 'NS'
        ? view.nsTricks + t
        : view.nsTricks + (remainingTricks - t);
    const finalEw =
      maxSide === 'EW'
        ? view.ewTricks + t
        : view.ewTricks + (remainingTricks - t);
    const handScore = scoreHand(view.contract, finalNs, finalEw, {
      level: view.level,
      vulnerability: view.vulnerability,
    });
    scoreByTricks[t] =
      maxSide === 'NS'
        ? handScore.nsDelta - handScore.ewDelta
        : handScore.ewDelta - handScore.nsDelta;
  }

  const numCandidates = candidates.length;
  const candSuits = new Int8Array(numCandidates);
  const candBits = new Int8Array(numCandidates);
  for (let i = 0; i < numCandidates; i++) {
    const c = candidates[i]!;
    candSuits[i] = SUIT_TO_IDX[c.suit];
    candBits[i] = c.rank - 2;
  }

  const weightedScore = new Float64Array(numCandidates);
  const weightedTricks = new Float64Array(numCandidates);
  const weightedSuccess = new Float64Array(numCandidates);
  const worldTricks = new Int8Array(numCandidates);
  let totalWeight = 0;

  let remainingTotalNodes =
    worlds.length === 1
      ? Math.max(budget.totalNodes, 120_000)
      : budget.totalNodes;
  let solvedWorldsCount = 0;

  for (let w = 0; w < worlds.length; w++) {
    if (w > 0 && (remainingTotalNodes <= 0 || nowMs() >= softDeadline)) {
      break;
    }

    const world = worlds[w]!;
    clearTT();

    const worldsLeft = worlds.length - w;
    const perWorldNodes =
      worlds.length === 1
        ? remainingTotalNodes
        : Math.min(
            18_000,
            Math.max(
              4_000,
              Math.floor(remainingTotalNodes / Math.min(worldsLeft, 4)),
            ),
          );
    const perCandNodes = Math.max(
      2_000,
      Math.floor(perWorldNodes / numCandidates),
    );

    let prevHint = -1;
    let worldTimedOut = false;

    for (let i = 0; i < numCandidates; i++) {
      let candDeadline: number;
      if (w === 0) {
        candDeadline = Infinity;
      } else {
        if (nowMs() >= hardDeadline) {
          worldTimedOut = true;
          break;
        }
        candDeadline = hardDeadline;
      }

      const res = evaluateRootCandidateInWorld(
        world.hands,
        currentTurnIdx,
        candSuits[i]!,
        candBits[i]!,
        view.currentTrick,
        remainingTricks,
        prevHint,
        perCandNodes,
        candDeadline,
      );

      remainingTotalNodes -= res.nodesUsed;
      if (w > 0 && res.aborted && nowMs() >= hardDeadline) {
        worldTimedOut = true;
        break;
      }

      worldTricks[i] = res.tricks;
      prevHint = res.tricks;
    }

    if (worldTimedOut && solvedWorldsCount > 0) {
      break;
    }

    const weight = world.weight;
    totalWeight += weight;
    for (let i = 0; i < numCandidates; i++) {
      const t = worldTricks[i]!;
      weightedScore[i]! += weight * scoreByTricks[t]!;
      weightedTricks[i]! += weight * t;
      if (ourCurrentTricks + t >= goalTricksNeeded) {
        weightedSuccess[i]! += weight;
      }
    }
    solvedWorldsCount++;
  }

  if (solvedWorldsCount === 0 || totalWeight <= 0) return null;

  const evals: EndgameCandidateEvaluation[] = candidates.map((cand, idx) => {
    const eqCards = view.legalCards.filter((lc) =>
      areRankEquivalentInLegal(cand, lc, view.legalCards, activeBySuit),
    );
    // Prefer heuristicTieBreaker as the representative card if it belongs to this equivalence class
    const repCard =
      eqCards.find((lc) => cardEquals(lc, heuristicTieBreaker)) ?? cand;
    const expectedRemainingTricks = weightedTricks[idx]! / totalWeight;
    return {
      card: { suit: repCard.suit, rank: repCard.rank },
      equivalentCards: eqCards.map((c) => ({ suit: c.suit, rank: c.rank })),
      expectedRemainingTricks,
      expectedTotalTricks: ourCurrentTricks + expectedRemainingTricks,
      expectedScore: weightedScore[idx]! / totalWeight,
      goalSuccessRate: weightedSuccess[idx]! / totalWeight,
      worldsSolved: solvedWorldsCount,
    };
  });

  const EPS = 1e-6;
  evals.sort((a, b) => {
    if (Math.abs(b.expectedScore - a.expectedScore) > EPS) {
      return b.expectedScore - a.expectedScore;
    }
    if (Math.abs(b.expectedRemainingTricks - a.expectedRemainingTricks) > EPS) {
      return b.expectedRemainingTricks - a.expectedRemainingTricks;
    }
    const aIsHeuristic = cardEquals(a.card, heuristicTieBreaker) ? 1 : 0;
    const bIsHeuristic = cardEquals(b.card, heuristicTieBreaker) ? 1 : 0;
    return bIsHeuristic - aIsHeuristic;
  });

  return {
    bestCard: evals[0]!.card,
    candidates: evals,
    worldsSolved: solvedWorldsCount,
    remainingTricks,
    exactSingleWorld: worlds.length === 1 && solvedWorldsCount === 1,
  };
}
