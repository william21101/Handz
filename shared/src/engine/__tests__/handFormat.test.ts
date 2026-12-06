import { describe, expect, it, vi } from 'vitest';
import {
  decodeDealCode,
  decodeTeachingDealParams,
  encodeDealCode,
  encodeTeachingDealParams,
  formatContractCode,
  formatHandsAsPbn,
  parseBridgeDeal,
  parseContractCode,
  type TeachingDealUrlPayload,
} from '../handFormat.js';
import { cardKey, dealHands } from '../deck.js';
import { SEATS, type Card, type Contract, type Seat } from '../../types.js';

// Verified 52-card deal (every seat has 13 unique cards):
// N: AKJ2.Q84.762.T93
// E: 985.KJ3.AK4.KQ84
// S: QT74.AT96.953.A2
// W: 63.752.QJT8.J765
const SAMPLE_PBN_N =
  'N:AKJ2.Q84.762.T93 985.KJ3.AK4.KQ84 QT74.AT96.953.A2 63.752.QJT8.J765';
const SAMPLE_PBN_W =
  'W:63.752.QJT8.J765 AKJ2.Q84.762.T93 985.KJ3.AK4.KQ84 QT74.AT96.953.A2';

const SAMPLE_BBO_N = 'SAKJ2HQ84D762CT93';
const SAMPLE_BBO_E = 'S985HKJ3DAK4CKQ84';
const SAMPLE_BBO_S = 'SQT74HAT96D953CA2';
const SAMPLE_BBO_W = 'S63H752DQJT8CJ765';

// Verified 52-card deal where each seat has a void in a different suit:
// N: AKQJ2..9876.5432      (heart void)
// E: T987.AKQJT..9876      (diamond void)
// S: 6543.9876.AKQJT.      (club void)
// W: .5432.5432.AKQJT      (spade void)
const VOID_PBN_N =
  'N:AKQJ2..9876.5432 T987.AKQJT..9876 6543.9876.AKQJT. .5432.5432.AKQJT';

function expectFullValidDeal(hands: Record<Seat, Card[]>): void {
  const seen = new Set<string>();
  for (const seat of SEATS) {
    expect(hands[seat]).toHaveLength(13);
    for (const card of hands[seat]) {
      seen.add(cardKey(card));
    }
  }
  expect(seen.size).toBe(52);
}

describe('handFormat', () => {
  describe('BBO Handviewer ?lin=... URLs', () => {
    it('parses URL-encoded %7C pipes and auto-deduces missing 4th hand (East)', () => {
      // LIN md| order is S, W, N, [E]; dealer digit 3 = North
      const rawLin = `st||md|3${SAMPLE_BBO_S},${SAMPLE_BBO_W},${SAMPLE_BBO_N},|rh||ah|Board 1|sv|n|nt|Lead fourth best!|`;
      const url = `https://www.bridgebase.com/tools/handviewer.html?lin=${encodeURIComponent(rawLin)}`;
      expect(url).toContain('%7C');

      const parsed = parseBridgeDeal(url);
      expect(parsed.sourceFormat).toBe('bbo_url');
      expect(parsed.dealer).toBe('N');
      expect(parsed.vulnerability).toBe('NS');
      expect(parsed.title).toBe('Board 1');
      expect(parsed.notes).toEqual(['Lead fourth best!']);
      expectFullValidDeal(parsed.hands);
      expect(formatHandsAsPbn(parsed.hands)).toBe(SAMPLE_PBN_N);
    });

    it('parses raw-pipe and double-encoded ?lin= URLs as bbo_url', () => {
      const rawLin = `md|1${SAMPLE_BBO_S},${SAMPLE_BBO_W},${SAMPLE_BBO_N}|sv|b|ah|Slam Practice|`;
      const rawPipeUrl = `https://www.bridgebase.com/tools/handviewer.html?lin=${rawLin}`;
      const parsedRaw = parseBridgeDeal(rawPipeUrl);
      expect(parsedRaw.sourceFormat).toBe('bbo_url');
      expect(parsedRaw.dealer).toBe('S');
      expect(parsedRaw.vulnerability).toBe('both');
      expect(parsedRaw.title).toBe('Slam Practice');
      expect(formatHandsAsPbn(parsedRaw.hands)).toBe(SAMPLE_PBN_N);

      const doubleEncodedUrl = `handviewer.html?lin=${encodeURIComponent(encodeURIComponent(rawLin))}`;
      const parsedDouble = parseBridgeDeal(doubleEncodedUrl);
      expect(parsedDouble.sourceFormat).toBe('bbo_url');
      expect(formatHandsAsPbn(parsedDouble.hands)).toBe(SAMPLE_PBN_N);
    });
  });

  describe('BBO Handviewer seat-param URLs (?n=&e=&s=&w=)', () => {
    it('parses all 4 seat params with dealer, vulnerability, title, and auction note', () => {
      const url = `https://www.bridgebase.com/tools/handviewer.html?n=${SAMPLE_BBO_N}&e=${SAMPLE_BBO_E}&s=${SAMPLE_BBO_S}&w=${SAMPLE_BBO_W}&d=W&v=e&t=Finesse%20Timing&a=1NP3NPPP`;
      const parsed = parseBridgeDeal(url);

      expect(parsed.sourceFormat).toBe('bbo_url');
      expect(parsed.dealer).toBe('W');
      expect(parsed.vulnerability).toBe('EW');
      expect(parsed.title).toBe('Finesse Timing');
      expect(parsed.notes).toEqual(['Auction: 1NP3NPPP']);
      expectFullValidDeal(parsed.hands);
      expect(formatHandsAsPbn(parsed.hands)).toBe(SAMPLE_PBN_N);
    });

    it('auto-deduces missing 4th hand and supports 10 vs T and lowercase', () => {
      const nWith10 = 'sakj2hq84d762c1093';
      const sWith10 = 'sq1074ha1096d953ca2';
      // Omit West completely
      const url = `https://www.bridgebase.com/tools/handviewer.html?n=${nWith10}&e=${SAMPLE_BBO_E}&s=${sWith10}&d=E&v=-&title=Three%20Hand%20URL`;
      const parsed = parseBridgeDeal(url);

      expect(parsed.sourceFormat).toBe('bbo_url');
      expect(parsed.dealer).toBe('E');
      expect(parsed.vulnerability).toBe('none');
      expect(parsed.title).toBe('Three Hand URL');
      expectFullValidDeal(parsed.hands);
      expect(formatHandsAsPbn(parsed.hands)).toBe(SAMPLE_PBN_N);

      // Also works when North is omitted
      const missingNorthUrl = `?e=${SAMPLE_BBO_E}&s=${SAMPLE_BBO_S}&w=s63h752dqj108cj765&v=o`;
      const parsedMissingN = parseBridgeDeal(missingNorthUrl);
      expect(parsedMissingN.sourceFormat).toBe('bbo_url');
      expect(parsedMissingN.dealer).toBe('N');
      expect(parsedMissingN.vulnerability).toBe('none');
      expect(formatHandsAsPbn(parsedMissingN.hands)).toBe(SAMPLE_PBN_N);
    });

    it('handles void suits in BBO hand strings (omitted, empty suit letter, or dash)', () => {
      // N: heart void (empty H), E: diamond void (omitted D), S: club void (C-), W: spade void (omitted S)
      const url =
        'https://www.bridgebase.com/tools/handviewer.html' +
        '?n=SAKQJ2HD9876C5432' +
        '&e=ST987HAKQJTC9876' +
        '&s=S6543H9876DAKQJTC-' +
        '&w=H5432D5432CAKQJT';
      const parsed = parseBridgeDeal(url);
      expect(parsed.sourceFormat).toBe('bbo_url');
      expect(formatHandsAsPbn(parsed.hands)).toBe(VOID_PBN_N);
    });
  });

  describe('Raw BBO LIN strings', () => {
    it('parses md|, sv|, ah|, and multiple nt| notes with correct S,W,N,E seat order', () => {
      const lin =
        `pn|South,West,North,East|st||` +
        `md|4${SAMPLE_BBO_S},${SAMPLE_BBO_W},${SAMPLE_BBO_N},${SAMPLE_BBO_E}|` +
        `rh||ah|Board 12|sv|b|` +
        `nt|Count winners before playing to trick 1.|` +
        `nt||` +
        `nt|Preserve the club entry to dummy.|pg||`;

      const parsed = parseBridgeDeal(lin);
      expect(parsed.sourceFormat).toBe('lin');
      expect(parsed.dealer).toBe('E');
      expect(parsed.vulnerability).toBe('both');
      expect(parsed.title).toBe('Board 12');
      expect(parsed.notes).toEqual([
        'Count winners before playing to trick 1.',
        'Preserve the club entry to dummy.',
      ]);
      expectFullValidDeal(parsed.hands);
      expect(formatHandsAsPbn(parsed.hands)).toBe(SAMPLE_PBN_N);
    });

    it('maps all 4 LIN dealer digits (1=S, 2=W, 3=N, 4=E) and deduces any single missing seat', () => {
      const dealerCases: Array<[string, Seat]> = [
        ['1', 'S'],
        ['2', 'W'],
        ['3', 'N'],
        ['4', 'E'],
      ];
      for (const [digit, expectedSeat] of dealerCases) {
        const lin = `md|${digit}${SAMPLE_BBO_S},${SAMPLE_BBO_W},${SAMPLE_BBO_N}|`;
        const parsed = parseBridgeDeal(lin);
        expect(parsed.sourceFormat).toBe('lin');
        expect(parsed.dealer).toBe(expectedSeat);
        expect(formatHandsAsPbn(parsed.hands)).toBe(SAMPLE_PBN_N);
      }

      // Missing South (first slot empty)
      const missingSouthLin = `md|2,${SAMPLE_BBO_W},${SAMPLE_BBO_N},${SAMPLE_BBO_E}|sv|o|`;
      const parsedMissingSouth = parseBridgeDeal(missingSouthLin);
      expect(parsedMissingSouth.dealer).toBe('W');
      expect(parsedMissingSouth.vulnerability).toBe('none');
      expect(formatHandsAsPbn(parsedMissingSouth.hands)).toBe(SAMPLE_PBN_N);
    });
  });

  describe('PBN Deal strings', () => {
    it('parses N:, W:, bare 4-hand strings, and [Deal "..."] tags', () => {
      const fromN = parseBridgeDeal(SAMPLE_PBN_N);
      expect(fromN.sourceFormat).toBe('pbn');
      expect(fromN.dealer).toBe('N');
      expectFullValidDeal(fromN.hands);

      const fromW = parseBridgeDeal(SAMPLE_PBN_W);
      expect(fromW.sourceFormat).toBe('pbn');
      expect(fromW.dealer).toBe('W');
      expect(fromW.hands).toEqual(fromN.hands);

      const bare = parseBridgeDeal(
        'AKJ2.Q84.762.1093 985.KJ3.AK4.KQ84 Q1074.A1096.953.A2 63.752.QJ108.J765',
      );
      expect(bare.sourceFormat).toBe('pbn');
      expect(bare.dealer).toBe('N');
      expect(bare.hands).toEqual(fromN.hands);

      const tagged = parseBridgeDeal(`[Deal "${SAMPLE_PBN_W}"]`);
      expect(tagged.sourceFormat).toBe('pbn');
      expect(tagged.dealer).toBe('W');
      expect(tagged.hands).toEqual(fromN.hands);
    });

    it('parses multi-line PBN metadata tags alongside [Deal "..."]', () => {
      const pbnBlock = [
        '[Event "Evening Lesson"]',
        '[Dealer "S"]',
        '[Vulnerable "NS"]',
        `[Deal "${SAMPLE_PBN_N}"]`,
      ].join('\n');

      const parsed = parseBridgeDeal(pbnBlock);
      expect(parsed.sourceFormat).toBe('pbn');
      expect(parsed.dealer).toBe('S');
      expect(parsed.vulnerability).toBe('NS');
      expect(parsed.title).toBe('Evening Lesson');
      expect(formatHandsAsPbn(parsed.hands)).toBe(SAMPLE_PBN_N);
    });

    it('parses voids (empty segments and "-" markers) and 3-hand PBN with "-"', () => {
      const parsedEmptyVoids = parseBridgeDeal(VOID_PBN_N);
      expectFullValidDeal(parsedEmptyVoids.hands);
      expect(formatHandsAsPbn(parsedEmptyVoids.hands)).toBe(VOID_PBN_N);

      const dashVoids =
        'N:AKQJ2.-.9876.5432 T987.AKQJT.-.9876 6543.9876.AKQJT.- -.5432.5432.AKQJT';
      const parsedDashVoids = parseBridgeDeal(dashVoids);
      expect(parsedDashVoids.hands).toEqual(parsedEmptyVoids.hands);

      // Omitted 4th hand represented by '-'
      const threeHandPbn =
        'N:AKQJ2..9876.5432 T987.AKQJT..9876 6543.9876.AKQJT. -';
      const parsedThreeHand = parseBridgeDeal(threeHandPbn);
      expect(parsedThreeHand.hands).toEqual(parsedEmptyVoids.hands);
    });
  });

  describe('formatHandsAsPbn & compact hz1_ deal codec', () => {
    it('round-trips compact hz1_ codes and PBN across 50 seeded deals', () => {
      for (let seed = 1; seed <= 50; seed++) {
        const { hands } = dealHands({ seed });

        const code = encodeDealCode(hands);
        expect(code).toMatch(/^hz1_[A-Za-z0-9_-]{18}$/);

        const decoded = decodeDealCode(code);
        expect(decoded).toEqual(hands);

        const parsedViaAuto = parseBridgeDeal(code);
        expect(parsedViaAuto.sourceFormat).toBe('handz_code');
        expect(parsedViaAuto.dealer).toBe('N');
        expect(parsedViaAuto.hands).toEqual(hands);

        for (const seat of SEATS) {
          const pbn = formatHandsAsPbn(hands, seat);
          expect(pbn.startsWith(`${seat}:`)).toBe(true);
          const reparsed = parseBridgeDeal(pbn);
          expect(reparsed.sourceFormat).toBe('pbn');
          expect(reparsed.dealer).toBe(seat);
          expect(reparsed.hands).toEqual(hands);
        }
      }
    });

    it('produces identical hz1_ code regardless of card ordering inside hands and preserves input immutability', () => {
      const parsed = parseBridgeDeal(VOID_PBN_N);
      const reversed: Record<Seat, Card[]> = {
        N: [...parsed.hands.N].reverse(),
        E: [...parsed.hands.E].reverse(),
        S: [...parsed.hands.S].reverse(),
        W: [...parsed.hands.W].reverse(),
      };
      const snapshotN = reversed.N.map((c) => ({ ...c }));

      expect(encodeDealCode(reversed)).toBe(encodeDealCode(parsed.hands));
      expect(formatHandsAsPbn(reversed)).toBe(VOID_PBN_N);
      // Input arrays must not be mutated
      expect(reversed.N).toEqual(snapshotN);
    });
    it('works in browser-like environments without Node Buffer', () => {
      const { hands } = dealHands({ seed: 2026 });
      vi.stubGlobal('Buffer', undefined);
      try {
        const code = encodeDealCode(hands);
        expect(code).toMatch(/^hz1_[A-Za-z0-9_-]{18}$/);
        expect(decodeDealCode(code)).toEqual(hands);
      } finally {
        vi.unstubAllGlobals();
      }
    });
  });

  describe('formatContractCode & parseContractCode', () => {
    it('round-trips undoubled, doubled, and redoubled contracts', () => {
      const cases: Array<[Contract, string]> = [
        [{ level: 4, strain: 'S', declarer: 'S' }, '4S-S'],
        [{ level: 3, strain: 'NT', declarer: 'N' }, '3NT-N'],
        [{ level: 1, strain: 'C', declarer: 'W' }, '1C-W'],
        [{ level: 7, strain: 'NT', declarer: 'E' }, '7NT-E'],
        [{ level: 4, strain: 'H', declarer: 'N', doubled: 'X' }, '4HX-N'],
        [{ level: 6, strain: 'D', declarer: 'W', doubled: 'XX' }, '6DXX-W'],
      ];

      for (const [contract, expectedCode] of cases) {
        expect(formatContractCode(contract)).toBe(expectedCode);
        expect(parseContractCode(expectedCode)).toEqual(contract);
      }

      // 'none' doubled formats without suffix
      expect(
        formatContractCode({
          level: 2,
          strain: 'H',
          declarer: 'E',
          doubled: 'none',
        }),
      ).toBe('2H-E');
    });

    it('accepts trailing X/XX suffixes and case-insensitive input', () => {
      expect(parseContractCode('4s-s')).toEqual({
        level: 4,
        strain: 'S',
        declarer: 'S',
      });
      expect(parseContractCode(' 3nt-n ')).toEqual({
        level: 3,
        strain: 'NT',
        declarer: 'N',
      });
      expect(parseContractCode('4S-SX')).toEqual({
        level: 4,
        strain: 'S',
        declarer: 'S',
        doubled: 'X',
      });
      expect(parseContractCode('4S-S-X')).toEqual({
        level: 4,
        strain: 'S',
        declarer: 'S',
        doubled: 'X',
      });
      expect(parseContractCode('3NT-NXX')).toEqual({
        level: 3,
        strain: 'NT',
        declarer: 'N',
        doubled: 'XX',
      });
      expect(parseContractCode('3NT-N-XX')).toEqual({
        level: 3,
        strain: 'NT',
        declarer: 'N',
        doubled: 'XX',
      });
    });

    it('returns null for invalid contract codes', () => {
      const invalid = [
        '',
        '   ',
        '0S-N',
        '8S-N',
        '4X-N',
        '3N-N',
        '4S',
        '4S-Z',
        '4SX-SX',
        '4SXXX-S',
        'not-a-contract',
      ];
      for (const raw of invalid) {
        expect(parseContractCode(raw)).toBeNull();
      }
    });
  });

  describe('encodeTeachingDealParams & decodeTeachingDealParams', () => {
    it('round-trips full teaching deal payload including pipe/special chars in notes', () => {
      const { hands } = parseBridgeDeal(SAMPLE_PBN_N);
      const payload: TeachingDealUrlPayload = {
        hands,
        dealer: 'W',
        level: 6,
        contract: { level: 3, strain: 'NT', declarer: 'N', doubled: 'X' },
        title: 'Hold-Up Play | Lesson 4',
        ruleNotes: [
          'Count sure winners before touching trumps',
          'Pipe | & equals = stay intact',
        ],
        adviceNotes: ['Duck twice in ♠ to cut East-West communication'],
      };

      const params = encodeTeachingDealParams(payload);
      expect(params.get('deal')).toMatch(/^hz1_[A-Za-z0-9_-]{18}$/);
      expect(params.get('contract')).toBe('3NTX-N');

      // Serialize through query string and back
      const roundTripped = decodeTeachingDealParams(
        new URLSearchParams(params.toString()),
      );
      expect(roundTripped).toEqual(payload);

      // parseBridgeDeal also recognizes Handz share URLs containing ?deal=hz1_...
      const parsedFromShareUrl = parseBridgeDeal(
        `https://handz.app/play?${params.toString()}`,
      );
      expect(parsedFromShareUrl.sourceFormat).toBe('handz_code');
      expect(parsedFromShareUrl.hands).toEqual(hands);
      expect(parsedFromShareUrl.dealer).toBe('W');
      expect(parsedFromShareUrl.title).toBe('Hold-Up Play | Lesson 4');
    });

    it('round-trips minimal payload and returns null on missing/invalid deal param', () => {
      const { hands } = dealHands({ seed: 77 });
      const params = encodeTeachingDealParams({ hands });
      expect(decodeTeachingDealParams(params)).toEqual({ hands });

      expect(decodeTeachingDealParams(new URLSearchParams())).toBeNull();
      expect(
        decodeTeachingDealParams(new URLSearchParams('deal=hz1_invalid')),
      ).toBeNull();
    });

    it('ignores invalid optional fields while preserving valid deal', () => {
      const { hands } = dealHands({ seed: 12 });
      const dealCode = encodeDealCode(hands);
      const params = new URLSearchParams(
        `deal=${dealCode}&dealer=Z&level=99&contract=bad&title=Valid`,
      );
      expect(decodeTeachingDealParams(params)).toEqual({
        hands,
        title: 'Valid',
      });
    });
  });

  describe('error handling and partial hands', () => {
    it('rejects empty input', () => {
      expect(() => parseBridgeDeal('')).toThrow(/empty/i);
      expect(() => parseBridgeDeal('   \n\t  ')).toThrow(/empty/i);
    });

    it('throws clear error naming duplicate card across hands or within a hand', () => {
      // Duplicate A♠ in North and South
      const dupPbn =
        'N:AKJ2.Q84.762.T93 985.KJ3.AK4.KQ84 AT74.AT96.953.A2 63.752.QJT8.J765';
      expect(() => parseBridgeDeal(dupPbn)).toThrow(/Duplicate card: A♠/);

      // Duplicate 10♠ inside a single hand via T and 10
      const dupSameHand =
        `https://www.bridgebase.com/tools/handviewer.html?n=SAKT10HQ84D762CT93&e=${SAMPLE_BBO_E}&s=${SAMPLE_BBO_S}`;
      expect(() => parseBridgeDeal(dupSameHand)).toThrow(/Duplicate card: 10♠/);

      // Duplicate card in 3-hand LIN caught BEFORE auto-deduction
      const dupLin = `md|3SAQT74HAT96D953C2,${SAMPLE_BBO_W},${SAMPLE_BBO_N},|`;
      expect(() => parseBridgeDeal(dupLin)).toThrow(/Duplicate card: A♠/);
    });

    it('rejects missing cards or wrong hand sizes unless allowPartial is true', () => {
      // North has 12 cards, East has 14 cards (Wait: actually North missing 2♠ -> 12 cards, 51 total)
      const shortPbn =
        'N:AKJ.Q84.762.T93 985.KJ3.AK4.KQ84 QT74.AT96.953.A2 63.752.QJT8.J765';
      expect(() => parseBridgeDeal(shortPbn)).toThrow(/expected 13 cards, got 12/i);

      // Only 2 hands in BBO URL
      const twoHandUrl = `https://www.bridgebase.com/tools/handviewer.html?n=${SAMPLE_BBO_N}&s=${SAMPLE_BBO_S}`;
      expect(() => parseBridgeDeal(twoHandUrl)).toThrow(/at least 3 seat hands/i);

      // Only 3 space-separated hands in PBN (without '-')
      const threeTokenPbn = 'N:AKJ2.Q84.762.T93 985.KJ3.AK4.KQ84 QT74.AT96.953.A2';
      expect(() => parseBridgeDeal(threeTokenPbn)).toThrow(/expected 4 space-separated hands/i);
    });

    it('rejects invalid rank tokens, suit tokens, and LIN dealer digits', () => {
      // Invalid rank 'X' in PBN
      expect(() =>
        parseBridgeDeal(
          'N:AKX2.Q84.762.T93 985.KJ3.AK4.KQ84 QT74.AT96.953.A2 63.752.QJT8.J765',
        ),
      ).toThrow(/Invalid rank token/i);

      // Standalone '1' (not '10') in PBN
      expect(() =>
        parseBridgeDeal(
          'N:AK12.Q84.762.T93 985.KJ3.AK4.KQ84 QT74.AT96.953.A2 63.752.QJT8.J765',
        ),
      ).toThrow(/Invalid rank token/i);

      // Invalid rank in BBO URL
      expect(() =>
        parseBridgeDeal(
          `?n=SAKZ2HQ84D762CT93&e=${SAMPLE_BBO_E}&s=${SAMPLE_BBO_S}&w=${SAMPLE_BBO_W}`,
        ),
      ).toThrow(/Invalid rank token/i);

      // Rank before suit in BBO URL
      expect(() =>
        parseBridgeDeal(
          `?n=AKJ2HQ84D762CT93&e=${SAMPLE_BBO_E}&s=${SAMPLE_BBO_S}&w=${SAMPLE_BBO_W}`,
        ),
      ).toThrow(/expected suit letter/i);

      // Duplicate suit section in BBO hand
      expect(() =>
        parseBridgeDeal(
          `?n=SAKJHSQ84D762CT93&e=${SAMPLE_BBO_E}&s=${SAMPLE_BBO_S}&w=${SAMPLE_BBO_W}`,
        ),
      ).toThrow(/Duplicate suit/i);

      // Invalid LIN dealer digit
      expect(() =>
        parseBridgeDeal(`md|9${SAMPLE_BBO_S},${SAMPLE_BBO_W},${SAMPLE_BBO_N}|`),
      ).toThrow(/Invalid LIN dealer digit/i);

      // Unrecognized URL
      expect(() =>
        parseBridgeDeal('https://www.bridgebase.com/tools/handviewer.html?foo=bar'),
      ).toThrow(/Unrecognized BBO Handviewer URL/i);
    });

    it('rejects malformed hz1_ deal codes and invalid encodeDealCode inputs', () => {
      expect(() => decodeDealCode('bad_prefix')).toThrow(/must start with "hz1_"/);
      expect(() => decodeDealCode('hz1_short')).toThrow(/expected 18 base64url/);
      expect(() => decodeDealCode('hz1_!!!!!!!!!!!!!!!!!!')).toThrow(/base64url/i);
      // 18 'A's = 13 zero bytes = all 52 cards assigned to North (invalid seat counts!)
      expect(() => decodeDealCode('hz1_AAAAAAAAAAAAAAAAAA')).toThrow(
        /seat counts must be 13 each/i,
      );
      // Non-zero trailing 4 bits on 18th char ('B' = 0b000001 has low 4 bits = 1 != 0)
      const validCode = encodeDealCode(dealHands({ seed: 1 }).hands);
      const corruptedPadding = `${validCode.slice(0, -1)}B`;
      expect(() => decodeDealCode(corruptedPadding)).toThrow(/padding bits/i);

      // encodeDealCode rejects incomplete deals
      const partial = parseBridgeDeal('N:AK.Q.J.T 98.7.6.5 43.2.A.K QJ.T.9.8', {
        allowPartial: true,
      });
      expect(() => encodeDealCode(partial.hands)).toThrow(/expected 13 cards/i);
    });

    it('supports partial hands when allowPartial is true while still catching duplicates and invalid cards', () => {
      // Partial 5-card endgame in PBN (2+1+1+1 = 5 cards per seat)
      const partialPbn = parseBridgeDeal(
        'N:AK.Q.J.T 98.7.6.5 43.2.A.K QJ.T.9.8',
        { allowPartial: true },
      );
      expect(partialPbn.sourceFormat).toBe('pbn');
      expect(partialPbn.hands.N).toHaveLength(5);
      expect(partialPbn.hands.E).toHaveLength(5);
      expect(partialPbn.hands.S).toHaveLength(5);
      expect(partialPbn.hands.W).toHaveLength(5);

      // Partial 2-hand BBO URL
      const partialUrl = parseBridgeDeal(
        'https://www.bridgebase.com/tools/handviewer.html?n=SAKQ2H98&s=SJ1076HA3',
        { allowPartial: true },
      );
      expect(partialUrl.sourceFormat).toBe('bbo_url');
      expect(partialUrl.hands.N).toHaveLength(6);
      expect(partialUrl.hands.S).toHaveLength(6);
      expect(partialUrl.hands.E).toHaveLength(0);
      expect(partialUrl.hands.W).toHaveLength(0);

      // Partial LIN
      const partialLin = parseBridgeDeal('md|1SAKQH2,S987H3|', {
        allowPartial: true,
      });
      expect(partialLin.sourceFormat).toBe('lin');
      expect(partialLin.dealer).toBe('S');
      expect(partialLin.hands.S).toHaveLength(4);
      expect(partialLin.hands.W).toHaveLength(4);

      // Duplicates are STILL rejected even with allowPartial: true
      expect(() =>
        parseBridgeDeal('N:AK.Q.J.T AK.7.6.5 - -', { allowPartial: true }),
      ).toThrow(/Duplicate card: A♠/);

      // >13 cards in a single hand still rejected even with allowPartial: true
      expect(() =>
        parseBridgeDeal('N:AKQJT98765432.A.. - - -', { allowPartial: true }),
      ).toThrow(/cannot exceed 13 cards/i);

      // Empty deal rejected even with allowPartial: true
      expect(() =>
        parseBridgeDeal('N:- - - -', { allowPartial: true }),
      ).toThrow(/no cards/i);
    });
  });
});
