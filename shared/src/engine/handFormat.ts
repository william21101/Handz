import {
  RANK_LABELS,
  RANKS,
  SEATS,
  SUITS,
  type BidLevel,
  type Card,
  type Contract,
  type DoubledState,
  type Rank,
  type Seat,
  type Strain,
  type Suit,
  type Vulnerability,
} from '../types.js';
import { createDeck, sortHand } from './deck.js';

export type BridgeDealFormat = 'bbo_url' | 'lin' | 'pbn' | 'handz_code';

export interface ParsedBridgeDeal {
  hands: Record<Seat, Card[]>;
  dealer: Seat;
  vulnerability?: Vulnerability;
  title?: string;
  notes?: string[];
  sourceFormat: BridgeDealFormat;
}

export interface ParseBridgeDealOptions {
  allowPartial?: boolean;
}

export interface TeachingDealUrlPayload {
  hands: Record<Seat, Card[]>;
  dealer?: Seat;
  level?: number;
  contract?: Contract;
  title?: string;
  ruleNotes?: string[];
  adviceNotes?: string[];
}

const DEAL_CODE_PREFIX = 'hz1_';
const DEAL_CODE_BYTES = 13; // 52 cards * 2 bits = 104 bits = 13 bytes
const DEAL_CODE_B64_LEN = 18; // ceil(104 / 6) = 18 unpadded base64url chars

const BASE64URL_ALPHABET =
  'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_';

const BASE64URL_LOOKUP: ReadonlyMap<string, number> = new Map(
  Array.from(BASE64URL_ALPHABET, (ch, idx) => [ch, idx]),
);

const SUIT_SYMBOLS: Record<Suit, string> = {
  S: '♠',
  H: '♥',
  D: '♦',
  C: '♣',
};

const SUIT_INDEX: Record<Suit, number> = {
  S: 0,
  H: 1,
  D: 2,
  C: 3,
};

const SEAT_INDEX: Record<Seat, number> = {
  N: 0,
  E: 1,
  S: 2,
  W: 3,
};

const LIN_DEALER_MAP: Record<string, Seat> = {
  '1': 'S',
  '2': 'W',
  '3': 'N',
  '4': 'E',
};

const LIN_SEAT_ORDER: readonly Seat[] = ['S', 'W', 'N', 'E'];

const PBN_RANK_CHARS: Record<Rank, string> = {
  2: '2',
  3: '3',
  4: '4',
  5: '5',
  6: '6',
  7: '7',
  8: '8',
  9: '9',
  10: 'T',
  11: 'J',
  12: 'Q',
  13: 'K',
  14: 'A',
};

const SINGLE_CHAR_RANKS: Record<string, Rank> = {
  '2': 2,
  '3': 3,
  '4': 4,
  '5': 5,
  '6': 6,
  '7': 7,
  '8': 8,
  '9': 9,
  T: 10,
  J: 11,
  Q: 12,
  K: 13,
  A: 14,
};

function isSuit(value: string): value is Suit {
  return value === 'S' || value === 'H' || value === 'D' || value === 'C';
}

function isSeat(value: string): value is Seat {
  return value === 'N' || value === 'E' || value === 'S' || value === 'W';
}

function isStrain(value: string): value is Strain {
  return (
    value === 'S' ||
    value === 'H' ||
    value === 'D' ||
    value === 'C' ||
    value === 'NT'
  );
}

function isValidRank(rank: number): rank is Rank {
  return Number.isInteger(rank) && rank >= 2 && rank <= 14;
}

function formatCardSymbol(card: Card): string {
  return `${RANK_LABELS[card.rank]}${SUIT_SYMBOLS[card.suit]}`;
}

function cardKeyInternal(card: Card): string {
  return `${card.suit}-${card.rank}`;
}

function parseSeat(raw: string, context: string): Seat {
  const normalized = raw.trim().toUpperCase();
  if (isSeat(normalized)) {
    return normalized;
  }
  throw new Error(`Invalid ${context} "${raw}": expected N, E, S, or W.`);
}

function parseVulnerability(raw: string): Vulnerability {
  const normalized = raw.trim().toLowerCase();
  switch (normalized) {
    case 'o':
    case '0':
    case '-':
    case 'none':
    case 'love':
      return 'none';
    case 'n':
    case 'ns':
    case 'n-s':
      return 'NS';
    case 'e':
    case 'ew':
    case 'e-w':
      return 'EW';
    case 'b':
    case 'both':
    case 'all':
      return 'both';
    default:
      throw new Error(
        `Invalid vulnerability "${raw}": expected none/o/-, NS/n, EW/e, or both/b.`,
      );
  }
}

function parseRankSequence(raw: string, suit: Suit, context: string): Card[] {
  const upper = raw.toUpperCase();
  const cards: Card[] = [];

  for (let i = 0; i < upper.length; i++) {
    const ch = upper[i]!;
    if (ch === '1') {
      if (upper[i + 1] === '0') {
        cards.push({ suit, rank: 10 });
        i++;
        continue;
      }
      throw new Error(
        `Invalid rank token "${upper.slice(i, i + 2)}" in ${context}.`,
      );
    }

    const rank = SINGLE_CHAR_RANKS[ch];
    if (rank === undefined) {
      throw new Error(`Invalid rank token "${ch}" in ${context}.`);
    }
    cards.push({ suit, rank });
  }

  return cards;
}

/**
 * Parses a BBO/LIN hand string such as `SAKJ2HQ84D762CT93` or `SAKJ2HQ84D762C1093`.
 * Case-insensitive; supports `10` or `T`, omitted void suits, empty suit sections,
 * and `-` as a void marker immediately following a suit letter.
 */
function parseBboHandString(raw: string, seatLabel: string): Card[] {
  const cleaned = raw.trim();
  if (!cleaned) {
    return [];
  }

  const upper = cleaned.toUpperCase();
  const cards: Card[] = [];
  const seenSuits = new Set<Suit>();

  let currentSuit: Suit | null = null;
  let cardsInCurrentSuit = 0;
  let voidMarkedInCurrentSuit = false;

  for (let i = 0; i < upper.length; i++) {
    const ch = upper[i]!;
    if (ch === ' ' || ch === '\t' || ch === '\n' || ch === '\r') {
      continue;
    }

    if (isSuit(ch)) {
      if (seenSuits.has(ch)) {
        throw new Error(
          `Duplicate suit "${ch}" in ${seatLabel} hand "${raw}".`,
        );
      }
      seenSuits.add(ch);
      currentSuit = ch;
      cardsInCurrentSuit = 0;
      voidMarkedInCurrentSuit = false;
      continue;
    }

    if (currentSuit === null) {
      throw new Error(
        `Invalid ${seatLabel} hand "${raw}": expected suit letter (S, H, D, C) before "${ch}".`,
      );
    }

    if (ch === '-') {
      if (cardsInCurrentSuit > 0 || voidMarkedInCurrentSuit) {
        throw new Error(
          `Invalid void marker "-" in ${seatLabel} hand "${raw}".`,
        );
      }
      voidMarkedInCurrentSuit = true;
      continue;
    }

    if (voidMarkedInCurrentSuit) {
      throw new Error(
        `Unexpected rank "${ch}" after void marker "-" in ${seatLabel} hand "${raw}".`,
      );
    }

    if (ch === '1') {
      if (upper[i + 1] === '0') {
        cards.push({ suit: currentSuit, rank: 10 });
        cardsInCurrentSuit++;
        i++;
        continue;
      }
      throw new Error(
        `Invalid rank token "${upper.slice(i, i + 2)}" in ${seatLabel} hand "${raw}".`,
      );
    }

    const rank = SINGLE_CHAR_RANKS[ch];
    if (rank === undefined) {
      throw new Error(
        `Invalid rank token "${ch}" in ${seatLabel} hand "${raw}".`,
      );
    }

    cards.push({ suit: currentSuit, rank });
    cardsInCurrentSuit++;
  }

  return cards;
}

/**
 * Parses a single PBN hand token (`S.H.D.C`), e.g. `AK32.Q94.J82.T5` or `AKQJ2..9876.5432`.
 * Supports `10` or `T`, empty string or `-` for a void suit, and `-` for an omitted hand.
 */
function parsePbnHandString(raw: string, seatLabel: string): Card[] {
  const trimmed = raw.trim();
  if (!trimmed || trimmed === '-') {
    return [];
  }

  const parts = trimmed.split('.');
  if (parts.length !== 4) {
    throw new Error(
      `Invalid PBN hand for ${seatLabel} "${raw}": expected 4 dot-separated suits (S.H.D.C).`,
    );
  }

  const cards: Card[] = [];
  for (let i = 0; i < 4; i++) {
    const suit = SUITS[i]!;
    const part = parts[i]!;
    if (part === '' || part === '-') {
      continue;
    }
    const suitCards = parseRankSequence(
      part,
      suit,
      `${seatLabel} ${suit} suit ("${raw}")`,
    );
    cards.push(...suitCards);
  }

  return cards;
}

function finalizeHands(
  rawHands: Record<Seat, readonly Card[]>,
  options?: ParseBridgeDealOptions,
): Record<Seat, Card[]> {
  const working: Record<Seat, Card[]> = {
    N: [],
    E: [],
    S: [],
    W: [],
  };

  const seen = new Map<string, Seat>();

  for (const seat of SEATS) {
    for (const card of rawHands[seat]) {
      if (!isSuit(card.suit) || !isValidRank(card.rank)) {
        throw new Error(
          `Invalid card in ${seat} hand: suit=${String(card.suit)}, rank=${String(card.rank)}.`,
        );
      }
      const key = cardKeyInternal(card);
      const existingSeat = seen.get(key);
      if (existingSeat !== undefined) {
        throw new Error(
          `Duplicate card: ${formatCardSymbol(card)} (in ${existingSeat} and ${seat}).`,
        );
      }
      seen.set(key, seat);
      working[seat].push({ suit: card.suit, rank: card.rank });
    }
  }

  // Auto-deduce missing 4th hand when exactly 3 hands have 13 cards and 1 seat is empty.
  const emptySeats = SEATS.filter((seat) => working[seat].length === 0);
  const nonEmptySeats = SEATS.filter((seat) => working[seat].length > 0);
  if (
    emptySeats.length === 1 &&
    nonEmptySeats.length === 3 &&
    nonEmptySeats.every((seat) => working[seat].length === 13)
  ) {
    const missingSeat = emptySeats[0]!;
    for (const card of createDeck()) {
      if (!seen.has(cardKeyInternal(card))) {
        working[missingSeat].push(card);
      }
    }
  }

  const totalCards = SEATS.reduce((sum, seat) => sum + working[seat].length, 0);

  if (options?.allowPartial) {
    if (totalCards === 0) {
      throw new Error('Bridge deal contains no cards.');
    }
    for (const seat of SEATS) {
      if (working[seat].length > 13) {
        throw new Error(
          `Invalid hand size for ${seat}: cannot exceed 13 cards (got ${working[seat].length}).`,
        );
      }
    }
  } else {
    for (const seat of SEATS) {
      if (working[seat].length !== 13) {
        throw new Error(
          `Invalid hand size for ${seat}: expected 13 cards, got ${working[seat].length} (total ${totalCards}/52).`,
        );
      }
    }
  }

  return {
    N: sortHand(working.N),
    E: sortHand(working.E),
    S: sortHand(working.S),
    W: sortHand(working.W),
  };
}

interface LinToken {
  tag: string;
  value: string;
}

function tokenizeLin(input: string): LinToken[] {
  const tokens: LinToken[] = [];
  let i = 0;
  const len = input.length;

  while (i < len) {
    while (i < len && /\s/.test(input[i]!)) {
      i++;
    }
    if (i >= len) break;

    const tagEnd = input.indexOf('|', i);
    if (tagEnd === -1) break;

    const tag = input.slice(i, tagEnd).trim().toLowerCase();
    const valStart = tagEnd + 1;
    const valEnd = input.indexOf('|', valStart);

    if (valEnd === -1) {
      tokens.push({ tag, value: input.slice(valStart) });
      break;
    }

    tokens.push({ tag, value: input.slice(valStart, valEnd) });
    i = valEnd + 1;
  }

  return tokens;
}

function parseLinDeal(
  input: string,
  sourceFormat: 'lin' | 'bbo_url',
  options?: ParseBridgeDealOptions,
): ParsedBridgeDeal {
  const tokens = tokenizeLin(input);
  const mdToken = tokens.find((t) => t.tag === 'md');
  if (!mdToken) {
    throw new Error('Invalid LIN string: missing "md|" deal tag.');
  }

  const mdValue = mdToken.value.trim();
  if (mdValue.length < 2) {
    throw new Error(`Invalid LIN "md|" tag value: "${mdToken.value}".`);
  }

  const dealerDigit = mdValue[0]!;
  const dealer = LIN_DEALER_MAP[dealerDigit];
  if (!dealer) {
    throw new Error(
      `Invalid LIN dealer digit "${dealerDigit}": expected 1 (S), 2 (W), 3 (N), or 4 (E).`,
    );
  }

  const handParts = mdValue.slice(1).split(',');
  if (handParts.length > 4) {
    throw new Error(
      `Invalid LIN "md|" tag: expected at most 4 comma-separated hands, got ${handParts.length}.`,
    );
  }
  if (!options?.allowPartial && handParts.length < 3) {
    throw new Error(
      `Invalid LIN "md|" tag: expected at least 3 comma-separated hands, got ${handParts.length}.`,
    );
  }

  const rawHands: Record<Seat, Card[]> = {
    N: [],
    E: [],
    S: [],
    W: [],
  };

  for (let idx = 0; idx < handParts.length; idx++) {
    const seat = LIN_SEAT_ORDER[idx]!;
    const part = handParts[idx]!;
    rawHands[seat] = parseBboHandString(part, seat);
  }

  const hands = finalizeHands(rawHands, options);

  let vulnerability: Vulnerability | undefined;
  const svToken = tokens.find((t) => t.tag === 'sv' && t.value.trim() !== '');
  if (svToken) {
    vulnerability = parseVulnerability(svToken.value);
  }

  let title: string | undefined;
  const ahToken = tokens.find((t) => t.tag === 'ah' && t.value.trim() !== '');
  if (ahToken) {
    title = ahToken.value.trim();
  }

  const notes: string[] = [];
  for (const token of tokens) {
    if (token.tag === 'nt') {
      const trimmedNote = token.value.trim();
      if (trimmedNote.length > 0) {
        notes.push(trimmedNote);
      }
    }
  }

  const result: ParsedBridgeDeal = {
    hands,
    dealer,
    sourceFormat,
  };
  if (vulnerability !== undefined) result.vulnerability = vulnerability;
  if (title !== undefined) result.title = title;
  if (notes.length > 0) result.notes = notes;
  return result;
}

function extractUrlSearchParams(input: string): URLSearchParams {
  if (/^https?:\/\//i.test(input)) {
    try {
      return new URL(input).searchParams;
    } catch {
      // Fallback below for URLs with raw unescaped characters
    }
  } else if (input.startsWith('//')) {
    try {
      return new URL(`https:${input}`).searchParams;
    } catch {
      // Fallback below
    }
  }

  const qIndex = input.indexOf('?');
  const rawQuery = qIndex >= 0 ? input.slice(qIndex + 1) : input;
  const hashIndex = rawQuery.indexOf('#');
  const queryOnly = hashIndex >= 0 ? rawQuery.slice(0, hashIndex) : rawQuery;
  return new URLSearchParams(queryOnly);
}

function getParamCI(params: URLSearchParams, ...names: string[]): string | null {
  const wanted = new Set(names.map((n) => n.toLowerCase()));
  for (const [key, value] of params.entries()) {
    if (wanted.has(key.toLowerCase())) {
      return value;
    }
  }
  return null;
}

function parseBboUrlDeal(
  input: string,
  options?: ParseBridgeDealOptions,
): ParsedBridgeDeal {
  const params = extractUrlSearchParams(input);

  const linParam = getParamCI(params, 'lin');
  if (linParam !== null && linParam.trim().length > 0) {
    let decodedLin = linParam;
    if (!decodedLin.includes('|') && /%7c/i.test(decodedLin)) {
      try {
        decodedLin = decodeURIComponent(decodedLin);
      } catch {
        // Keep original string if percent-decoding fails
      }
    }
    return parseLinDeal(decodedLin, 'bbo_url', options);
  }

  const seatParams: Record<Seat, string | null> = {
    N: getParamCI(params, 'n'),
    E: getParamCI(params, 'e'),
    S: getParamCI(params, 's'),
    W: getParamCI(params, 'w'),
  };

  const providedSeats = SEATS.filter(
    (seat) => seatParams[seat] !== null && seatParams[seat]!.trim().length > 0,
  );

  if (providedSeats.length === 0) {
    // Also support Handz shareable URLs carrying ?deal=hz1_...
    const dealParam = getParamCI(params, 'deal');
    if (dealParam && dealParam.trim().startsWith(DEAL_CODE_PREFIX)) {
      const payload = decodeTeachingDealParams(params);
      if (!payload) {
        throw new Error(`Invalid Handz deal URL parameter "${dealParam}".`);
      }
      const notes = [
        ...(payload.ruleNotes ?? []),
        ...(payload.adviceNotes ?? []),
      ];
      const result: ParsedBridgeDeal = {
        hands: payload.hands,
        dealer: payload.dealer ?? 'N',
        sourceFormat: 'handz_code',
      };
      if (payload.title !== undefined) result.title = payload.title;
      if (notes.length > 0) result.notes = notes;
      return result;
    }

    throw new Error(
      'Unrecognized BBO Handviewer URL: expected "lin" or seat ("n", "e", "s", "w") query parameters.',
    );
  }

  if (!options?.allowPartial && providedSeats.length < 3) {
    throw new Error(
      `BBO Handviewer URL must provide at least 3 seat hands (got ${providedSeats.length}: ${providedSeats.join(', ')}).`,
    );
  }

  const rawHands: Record<Seat, Card[]> = {
    N: parseBboHandString(seatParams.N ?? '', 'N'),
    E: parseBboHandString(seatParams.E ?? '', 'E'),
    S: parseBboHandString(seatParams.S ?? '', 'S'),
    W: parseBboHandString(seatParams.W ?? '', 'W'),
  };

  const hands = finalizeHands(rawHands, options);

  const dealerParam = getParamCI(params, 'd', 'dealer');
  const dealer: Seat =
    dealerParam !== null && dealerParam.trim().length > 0
      ? parseSeat(dealerParam, 'dealer')
      : 'N';

  const vulnParam = getParamCI(params, 'v', 'vul', 'vulnerability');
  const vulnerability =
    vulnParam !== null && vulnParam.trim().length > 0
      ? parseVulnerability(vulnParam)
      : undefined;

  const titleParam = getParamCI(params, 'title', 't');
  const boardParam = getParamCI(params, 'b');
  let title: string | undefined;
  if (titleParam !== null && titleParam.trim().length > 0) {
    title = titleParam.trim();
  } else if (boardParam !== null && boardParam.trim().length > 0) {
    title = `Board ${boardParam.trim()}`;
  }

  const notes: string[] = [];
  const auctionParam = getParamCI(params, 'a');
  if (auctionParam !== null && auctionParam.trim().length > 0) {
    notes.push(`Auction: ${auctionParam.trim()}`);
  }
  const messageParam = getParamCI(params, 'm', 'nt');
  if (messageParam !== null && messageParam.trim().length > 0) {
    notes.push(messageParam.trim());
  }

  const result: ParsedBridgeDeal = {
    hands,
    dealer,
    sourceFormat: 'bbo_url',
  };
  if (vulnerability !== undefined) result.vulnerability = vulnerability;
  if (title !== undefined) result.title = title;
  if (notes.length > 0) result.notes = notes;
  return result;
}

function parsePbnDeal(
  input: string,
  options?: ParseBridgeDealOptions,
): ParsedBridgeDeal {
  let dealBody = input.trim();
  let explicitDealer: Seat | undefined;
  let vulnerability: Vulnerability | undefined;
  let title: string | undefined;

  const dealTagMatch = /\[Deal\s+"([^"]+)"\]/i.exec(input);
  if (dealTagMatch) {
    dealBody = dealTagMatch[1]!.trim();

    const dealerTagMatch = /\[Dealer\s+"([^"]+)"\]/i.exec(input);
    if (dealerTagMatch && dealerTagMatch[1]!.trim().length > 0) {
      explicitDealer = parseSeat(dealerTagMatch[1]!, 'PBN Dealer');
    }

    const vulnTagMatch = /\[Vulnerable\s+"([^"]+)"\]/i.exec(input);
    if (vulnTagMatch && vulnTagMatch[1]!.trim().length > 0) {
      vulnerability = parseVulnerability(vulnTagMatch[1]!);
    }

    const eventTagMatch = /\[Event\s+"([^"]+)"\]/i.exec(input);
    const boardTagMatch = /\[Board\s+"([^"]+)"\]/i.exec(input);
    if (eventTagMatch && eventTagMatch[1]!.trim().length > 0) {
      title = eventTagMatch[1]!.trim();
    } else if (boardTagMatch && boardTagMatch[1]!.trim().length > 0) {
      title = `Board ${boardTagMatch[1]!.trim()}`;
    }
  }

  let firstSeat: Seat = 'N';
  let handsSection = dealBody;

  const colonIdx = dealBody.indexOf(':');
  if (colonIdx !== -1) {
    const prefix = dealBody.slice(0, colonIdx).trim();
    firstSeat = parseSeat(prefix, 'PBN deal seat prefix');
    handsSection = dealBody.slice(colonIdx + 1).trim();
  }

  const tokens = handsSection.split(/\s+/).filter((t) => t.length > 0);
  if (tokens.length > 4) {
    throw new Error(
      `Invalid PBN deal: expected 4 space-separated hands, got ${tokens.length}.`,
    );
  }
  if (!options?.allowPartial && tokens.length !== 4) {
    throw new Error(
      `Invalid PBN deal: expected 4 space-separated hands, got ${tokens.length}.`,
    );
  }
  if (tokens.length === 0) {
    throw new Error('Invalid PBN deal: no hands found.');
  }

  const startIndex = SEAT_INDEX[firstSeat];
  const rawHands: Record<Seat, Card[]> = {
    N: [],
    E: [],
    S: [],
    W: [],
  };

  for (let i = 0; i < tokens.length; i++) {
    const seat = SEATS[(startIndex + i) % 4]!;
    rawHands[seat] = parsePbnHandString(tokens[i]!, seat);
  }

  const hands = finalizeHands(rawHands, options);

  const result: ParsedBridgeDeal = {
    hands,
    dealer: explicitDealer ?? firstSeat,
    sourceFormat: 'pbn',
  };
  if (vulnerability !== undefined) result.vulnerability = vulnerability;
  if (title !== undefined) result.title = title;
  return result;
}

function isBboUrlInput(trimmed: string): boolean {
  return (
    /^https?:\/\//i.test(trimmed) ||
    trimmed.startsWith('//') ||
    trimmed.startsWith('?') ||
    /handviewer\.html/i.test(trimmed) ||
    /[?&]lin=/i.test(trimmed) ||
    /^lin=/i.test(trimmed)
  );
}

function isLinInput(trimmed: string): boolean {
  return /(?:^|[\s|])md\|/i.test(trimmed);
}

/**
 * Auto-detects and parses a bridge deal from:
 * - Compact Handz deal codes (`hz1_...`)
 * - BBO Handviewer URLs (`?lin=...` or `?n=...&e=...&s=...&w=...`)
 * - Raw BBO LIN strings (`md|...`)
 * - PBN deal strings (`[Deal "N:..."]`, `N:...`, or 4 bare space-separated hands)
 */
export function parseBridgeDeal(
  input: string,
  options?: ParseBridgeDealOptions,
): ParsedBridgeDeal {
  const trimmed = input.trim();
  if (!trimmed) {
    throw new Error('Bridge deal input is empty.');
  }

  if (trimmed.startsWith(DEAL_CODE_PREFIX)) {
    return {
      hands: decodeDealCode(trimmed),
      dealer: 'N',
      sourceFormat: 'handz_code',
    };
  }

  if (isBboUrlInput(trimmed)) {
    return parseBboUrlDeal(trimmed, options);
  }

  if (isLinInput(trimmed)) {
    return parseLinDeal(trimmed, 'lin', options);
  }

  return parsePbnDeal(trimmed, options);
}

/**
 * Formats 4 hands as a PBN deal string clockwise from `firstSeat`
 * (e.g. `N:AK32.Q94.J82.T5 ...`), sorted high-to-low per suit (`S.H.D.C`) using `T` for 10.
 */
export function formatHandsAsPbn(
  hands: Record<Seat, readonly Card[]>,
  firstSeat: Seat = 'N',
): string {
  const startIndex = SEAT_INDEX[firstSeat];
  const seatOrder: Seat[] = [0, 1, 2, 3].map(
    (offset) => SEATS[(startIndex + offset) % 4]!,
  );

  const formattedHands = seatOrder.map((seat) => {
    const bySuit: Record<Suit, Rank[]> = { S: [], H: [], D: [], C: [] };
    for (const card of hands[seat]) {
      bySuit[card.suit].push(card.rank);
    }

    return SUITS.map((suit) =>
      bySuit[suit]
        .slice()
        .sort((a, b) => b - a)
        .map((rank) => PBN_RANK_CHARS[rank])
        .join(''),
    ).join('.');
  });

  return `${firstSeat}:${formattedHands.join(' ')}`;
}

function bytesToBase64Url(bytes: Uint8Array): string {
  let out = '';
  for (let i = 0; i < bytes.length; i += 3) {
    const b0 = bytes[i]!;
    const hasB1 = i + 1 < bytes.length;
    const hasB2 = i + 2 < bytes.length;
    const b1 = hasB1 ? bytes[i + 1]! : 0;
    const b2 = hasB2 ? bytes[i + 2]! : 0;

    out += BASE64URL_ALPHABET[b0 >> 2]!;
    out += BASE64URL_ALPHABET[((b0 & 0x03) << 4) | (b1 >> 4)]!;
    if (hasB1) {
      out += BASE64URL_ALPHABET[((b1 & 0x0f) << 2) | (b2 >> 6)]!;
    }
    if (hasB2) {
      out += BASE64URL_ALPHABET[b2 & 0x3f]!;
    }
  }
  return out;
}

function base64UrlToBytes(input: string): Uint8Array {
  const len = input.length;
  if (len % 4 === 1) {
    throw new Error('Malformed base64url payload length.');
  }

  const outLen = Math.floor((len * 3) / 4);
  const out = new Uint8Array(outLen);
  let outIdx = 0;

  for (let i = 0; i < len; i += 4) {
    const v0 = BASE64URL_LOOKUP.get(input[i]!);
    const v1 = BASE64URL_LOOKUP.get(input[i + 1]!);
    if (v0 === undefined || v1 === undefined) {
      throw new Error('Malformed base64url character in deal code.');
    }

    const remaining = len - i;
    if (remaining === 2) {
      if ((v1 & 0x0f) !== 0) {
        throw new Error('Malformed base64url padding bits in deal code.');
      }
      out[outIdx++] = (v0 << 2) | (v1 >> 4);
    } else if (remaining === 3) {
      const v2 = BASE64URL_LOOKUP.get(input[i + 2]!);
      if (v2 === undefined) {
        throw new Error('Malformed base64url character in deal code.');
      }
      if ((v2 & 0x03) !== 0) {
        throw new Error('Malformed base64url padding bits in deal code.');
      }
      out[outIdx++] = (v0 << 2) | (v1 >> 4);
      out[outIdx++] = ((v1 & 0x0f) << 4) | (v2 >> 2);
    } else {
      const v2 = BASE64URL_LOOKUP.get(input[i + 2]!);
      const v3 = BASE64URL_LOOKUP.get(input[i + 3]!);
      if (v2 === undefined || v3 === undefined) {
        throw new Error('Malformed base64url character in deal code.');
      }
      out[outIdx++] = (v0 << 2) | (v1 >> 4);
      out[outIdx++] = ((v1 & 0x0f) << 4) | (v2 >> 2);
      out[outIdx++] = ((v2 & 0x03) << 6) | v3;
    }
  }

  return out;
}

/**
 * Deterministically encodes a complete 52-card deal into a compact 22-character
 * URL-safe Handz deal code (`hz1_...`): 2 bits per card in canonical deck order
 * (`S,H,D,C` × `2..14`) packed into 13 bytes -> unpadded base64url.
 */
export function encodeDealCode(hands: Record<Seat, readonly Card[]>): string {
  const validated = finalizeHands(hands);
  const bytes = new Uint8Array(DEAL_CODE_BYTES);

  for (const seat of SEATS) {
    const seatBits = SEAT_INDEX[seat];
    for (const card of validated[seat]) {
      const cardIdx = SUIT_INDEX[card.suit] * 13 + (card.rank - 2);
      const byteIdx = cardIdx >> 2;
      const bitShift = (3 - (cardIdx & 3)) * 2;
      bytes[byteIdx] = (bytes[byteIdx]! | (seatBits << bitShift)) & 0xff;
    }
  }

  return `${DEAL_CODE_PREFIX}${bytesToBase64Url(bytes)}`;
}

/**
 * Decodes a compact `hz1_...` deal code back into 4 sorted 13-card hands.
 */
export function decodeDealCode(code: string): Record<Seat, Card[]> {
  const trimmed = code.trim();
  if (!trimmed.startsWith(DEAL_CODE_PREFIX)) {
    throw new Error(
      `Invalid Handz deal code "${code}": must start with "${DEAL_CODE_PREFIX}".`,
    );
  }

  const payload = trimmed.slice(DEAL_CODE_PREFIX.length);
  if (payload.length !== DEAL_CODE_B64_LEN) {
    throw new Error(
      `Invalid Handz deal code "${code}": expected ${DEAL_CODE_B64_LEN} base64url characters after "${DEAL_CODE_PREFIX}", got ${payload.length}.`,
    );
  }

  const bytes = base64UrlToBytes(payload);
  if (bytes.length !== DEAL_CODE_BYTES) {
    throw new Error(
      `Invalid Handz deal code "${code}": decoded ${bytes.length} bytes instead of ${DEAL_CODE_BYTES}.`,
    );
  }

  const rawHands: Record<Seat, Card[]> = {
    N: [],
    E: [],
    S: [],
    W: [],
  };

  let cardIdx = 0;
  for (const suit of SUITS) {
    for (const rank of RANKS) {
      const byteIdx = cardIdx >> 2;
      const bitShift = (3 - (cardIdx & 3)) * 2;
      const seatCode = (bytes[byteIdx]! >> bitShift) & 0x03;
      const seat = SEATS[seatCode]!;
      rawHands[seat].push({ suit, rank });
      cardIdx++;
    }
  }

  for (const seat of SEATS) {
    if (rawHands[seat].length !== 13) {
      throw new Error(
        `Invalid Handz deal code "${code}": decoded seat counts must be 13 each (got N:${rawHands.N.length}, E:${rawHands.E.length}, S:${rawHands.S.length}, W:${rawHands.W.length}).`,
      );
    }
  }

  return {
    N: sortHand(rawHands.N),
    E: sortHand(rawHands.E),
    S: sortHand(rawHands.S),
    W: sortHand(rawHands.W),
  };
}

/**
 * Formats a contract as a compact code, e.g. `4S-S`, `3NT-N`, `4SX-S`, `6NTXX-E`.
 */
export function formatContractCode(contract: Contract): string {
  const doubledSuffix =
    contract.doubled === 'X' || contract.doubled === 'XX'
      ? contract.doubled
      : '';
  return `${contract.level}${contract.strain}${doubledSuffix}-${contract.declarer}`;
}

/**
 * Parses a compact contract code (`4S-S`, `3NT-N`, `4SX-S`, `4S-SX`, `4S-S-X`,
 * `3NTXX-N`, `3NT-N-XX`) into a `Contract`, or returns `null` if invalid.
 */
export function parseContractCode(raw: string): Contract | null {
  const trimmed = raw.trim().toUpperCase();
  if (!trimmed) {
    return null;
  }

  const match =
    /^([1-7])(NT|S|H|D|C)(XX|X)?-([NESW])(?:-?(XX|X))?$/.exec(trimmed);
  if (!match) {
    return null;
  }

  const levelStr = match[1]!;
  const strainStr = match[2]!;
  const preDoubled = match[3];
  const declarerStr = match[4]!;
  const postDoubled = match[5];

  if (preDoubled !== undefined && postDoubled !== undefined) {
    return null;
  }

  const levelNum = Number(levelStr) as BidLevel;
  if (!isStrain(strainStr) || !isSeat(declarerStr)) {
    return null;
  }

  const doubledRaw = preDoubled ?? postDoubled;
  const contract: Contract = {
    level: levelNum,
    strain: strainStr,
    declarer: declarerStr,
  };

  if (doubledRaw === 'X' || doubledRaw === 'XX') {
    contract.doubled = doubledRaw as DoubledState;
  }

  return contract;
}

/**
 * Encodes a teaching deal payload into clean, shareable `URLSearchParams`.
 * Uses repeated `rule` and `advice` parameters so notes remain pipe- and punctuation-safe.
 */
export function encodeTeachingDealParams(
  payload: TeachingDealUrlPayload,
): URLSearchParams {
  const params = new URLSearchParams();
  params.set('deal', encodeDealCode(payload.hands));

  if (payload.dealer !== undefined) {
    params.set('dealer', payload.dealer);
  }

  if (
    payload.level !== undefined &&
    Number.isInteger(payload.level) &&
    payload.level >= 1
  ) {
    params.set('level', String(payload.level));
  }

  if (payload.contract !== undefined) {
    params.set('contract', formatContractCode(payload.contract));
  }

  if (payload.title !== undefined) {
    const trimmedTitle = payload.title.trim();
    if (trimmedTitle.length > 0) {
      params.set('title', trimmedTitle);
    }
  }

  if (payload.ruleNotes !== undefined) {
    for (const note of payload.ruleNotes) {
      const trimmedNote = note.trim();
      if (trimmedNote.length > 0) {
        params.append('rule', trimmedNote);
      }
    }
  }

  if (payload.adviceNotes !== undefined) {
    for (const note of payload.adviceNotes) {
      const trimmedNote = note.trim();
      if (trimmedNote.length > 0) {
        params.append('advice', trimmedNote);
      }
    }
  }

  return params;
}

/**
 * Decodes teaching deal `URLSearchParams` produced by `encodeTeachingDealParams`.
 * Returns `null` if the `deal` parameter is missing or invalid.
 */
export function decodeTeachingDealParams(
  params: URLSearchParams,
): TeachingDealUrlPayload | null {
  const rawDeal = params.get('deal');
  if (!rawDeal) {
    return null;
  }

  let hands: Record<Seat, Card[]>;
  try {
    hands = decodeDealCode(rawDeal);
  } catch {
    return null;
  }

  const payload: TeachingDealUrlPayload = { hands };

  const rawDealer = params.get('dealer')?.trim().toUpperCase();
  if (rawDealer && isSeat(rawDealer)) {
    payload.dealer = rawDealer;
  }

  const rawLevel = params.get('level')?.trim();
  if (rawLevel && /^\d+$/.test(rawLevel)) {
    const parsedLevel = Number(rawLevel);
    if (Number.isSafeInteger(parsedLevel) && parsedLevel >= 1 && parsedLevel <= 10) {
      payload.level = parsedLevel;
    }
  }

  const rawContract = params.get('contract');
  if (rawContract !== null) {
    const parsedContract = parseContractCode(rawContract);
    if (parsedContract !== null) {
      payload.contract = parsedContract;
    }
  }

  const rawTitle = params.get('title')?.trim();
  if (rawTitle && rawTitle.length > 0) {
    payload.title = rawTitle;
  }

  const ruleNotes = params
    .getAll('rule')
    .map((s) => s.trim())
    .filter((s) => s.length > 0);
  if (ruleNotes.length > 0) {
    payload.ruleNotes = ruleNotes;
  }

  const adviceNotes = params
    .getAll('advice')
    .map((s) => s.trim())
    .filter((s) => s.length > 0);
  if (adviceNotes.length > 0) {
    payload.adviceNotes = adviceNotes;
  }

  return payload;
}
