// What each of the 1,326 pairs of cards is before the flop and on a board: how good it is, and what people.py looks at.
// A card is a number from 0 to 51: suit x 13 + rank. Suits: clubs, diamonds, hearts, spades. Ranks: from the two to
// the ace. All of it is exact, and comes out in the same bytes as in the app: strength.rs, features.rs and
// preflop_table.rs, in crates/poker-policy/src.

export const PAIRS = 1326;
/** The number of a pair of cards, from 0 to 1,325, in whatever order they come. */
export const pairOf = (a, b) => (a < b ? (b * (b - 1)) / 2 + a : (a * (a - 1)) / 2 + b);
/** The two cards of each pair, the lower number first. */
export const FIRST = new Uint8Array(PAIRS), SECOND = new Uint8Array(PAIRS);
for (let b = 1; b < 52; b++) for (let a = 0; a < b; a++) [FIRST[pairOf(a, b)], SECOND[pairOf(a, b)]] = [a, b];

// --- Starting hands -------------------------------------------------------------------------------------------

// Three numbers for each of the 169: what it wins against any hand, against good ones and against high cards.
const STARTING = Buffer.from(
  "gG5+UklUVUpVV0tWV0dSWEVPXklPZEtOaktDcUdKeUtZgVNzjGOOXFNeiW+AWk5ZXE9aXEtWXUlTYElPZkxPbUxEc0hLe0xag1Rz" +
  "jmSPXlNfY1dikXCBYVJdYU5ZYkxXZUxTaE1Pb01FdklMfU1bhVV0kWWPYVRfZVhjaltmmnKDZlFcZ09aalBWbVBScU1FeEpMgE5b" +
  "iFZ0k2WPYFFcZVRfaVdjblploXKEbFFbblJZcVJVdk9IekpMgk5bilZ0k2KOYU9ZZlJda1Vgb1hjdFplqXiGc1RbdlVXelJKf0xO" +
  "hE5bjVZ1lmSPZ1JZaFJZbVZdcllgdltiel1ksIeIe1tZf1hMg1JPiVNdj1l1mWeQbFVYblZZcFZZdVlceVtefV5hgmNjuJaLg11O" +
  "iFdRjVlfk154m2uRclROdVVPd1ZQeFZQfVlSgVtUhWFWimZYv5+bjV1Nkl5pmGOSoHOqeVFUe1JVfVNWf1RWgVNWhVZXiltZjmBb" +
  "k2ZWxqq2lFuEmmKpooKqgFViglZjhFdkh1hliVhkildkj1xmk2JomGdxmmSKzL3JnXK2pJqoiF16il17jF58jl98kF98k198lWJ9" +
  "mWd/nmuXoGuuonm50sXcp6KrkmyVlG2Vl22VmW6VmWuUnG2VnnCWoHOXpXqup4iuqZ+sq6ev2djY", "base64");
/** What `Look.worth` and `Look.rank` of people.py say of each pair of cards. */
export const WORTH = new Uint16Array(PAIRS), RANK = new Uint8Array(PAIRS);
for (let q = 0; q < PAIRS; q++) {
  const high = Math.max(FIRST[q] % 13, SECOND[q] % 13), low = Math.min(FIRST[q] % 13, SECOND[q] % 13);
  const suited = ((FIRST[q] / 13) | 0) === ((SECOND[q] / 13) | 0), at = 3 * (suited ? high * 13 + low : low * 13 + high);
  WORTH[q] = 2 * STARTING[at] + STARTING[at + 1] + STARTING[at + 2];
  RANK[q] = STARTING[at];
}

// --- Which hand wins ------------------------------------------------------------------------------------------

// The cards of a suit are a number of 13 bits. For each of those numbers: how many cards there are, the highest,
// the five highest and how far their straight goes.
const COUNT = new Uint8Array(8192), TOP = new Uint16Array(8192), FIVE = new Uint16Array(8192), STRAIGHT = new Uint8Array(8192);
for (let m = 1; m < 8192; m++) {
  COUNT[m] = COUNT[m >> 1] + (m & 1);
  TOP[m] = 1 << (31 - Math.clz32(m));
  let best = m;
  while (COUNT[best] > 5) best &= best - 1;
  FIVE[m] = best;
  const ranks = (m << 1) | (m >> 12), run = ranks & (ranks >> 1) & (ranks >> 2) & (ranks >> 3) & (ranks >> 4); // the ace is also below the two
  STRAIGHT[m] = run === 0 ? 0 : 35 - Math.clz32(run);
}
const flushValue = (m) => (STRAIGHT[m] > 0 ? (8 << 26) | STRAIGHT[m] : (5 << 26) | FIVE[m]);

/** The value of five to seven cards, by suits: the higher one wins. From bit 26 on, what it is: 0, a high card; 8, a straight flush. */
export function handValue(c, d, h, s) {
  const flush = COUNT[c] >= 5 ? c : COUNT[d] >= 5 ? d : COUNT[h] >= 5 ? h : COUNT[s] >= 5 ? s : 0;
  if (flush !== 0) return flushValue(flush); // with seven cards there is no full house next to a flush
  const all = c | d | h | s, black = c ^ d, blacks = c & d, red = h ^ s, reds = h & s;
  const odd = black ^ red, two = blacks ^ reds ^ (black & red), four = blacks & reds, three = odd & two, pairs = two & ~odd;
  if (four !== 0) return (7 << 26) | (four << 13) | TOP[all ^ four];
  if (three !== 0) {
    const best = TOP[three], rest = (three ^ best) | pairs;
    if (rest !== 0) return (6 << 26) | (best << 13) | TOP[rest];
  }
  if (STRAIGHT[all] > 0) return (4 << 26) | STRAIGHT[all];
  if (three !== 0) {
    const rest = all ^ three, next = TOP[rest];
    return (3 << 26) | (three << 13) | next | TOP[rest ^ next];
  }
  if (pairs !== 0) {
    const high = TOP[pairs];
    if (pairs !== high) {
      const both = high | TOP[pairs ^ high];
      return (2 << 26) | (both << 13) | TOP[all ^ both];
    }
    const rest = all ^ high, next = TOP[rest], third = TOP[rest ^ next];
    return (1 << 26) | (high << 13) | next | third | TOP[rest ^ next ^ third];
  }
  return FIVE[all];
}

/** The cards of each suit, as four numbers of 13 bits. */
export function bySuit(cards, out = [0, 0, 0, 0]) {
  out[0] = out[1] = out[2] = out[3] = 0;
  for (const card of cards) out[(card / 13) | 0] |= 1 << card % 13;
  return out;
}
/** The value of each pair of cards with this board, of three to five cards; -1 if it cannot be. */
export function valuesOf(board, out = new Int32Array(PAIRS)) {
  const suits = bySuit(board);
  for (let b = 1, q = 0; b < 52; b++) {
    const sb = (b / 13) | 0, bit = 1 << b % 13, taken = suits[sb] & bit;
    suits[sb] |= bit;
    for (let a = 0; a < b; a++, q++) {
      const sa = (a / 13) | 0, other = 1 << a % 13;
      if (taken || suits[sa] & other) {
        out[q] = -1;
        continue;
      }
      suits[sa] |= other;
      out[q] = handValue(suits[0], suits[1], suits[2], suits[3]);
      suits[sa] ^= other;
    }
    if (!taken) suits[sb] ^= bit;
  }
  return out;
}

// --- How many hands each one beats when all the cards are out --------------------------------------------------

// On a whole board only one suit can make a flush. Two cards of the same rank are worth the same, and are missing
// from as many hands, if both are of that suit or neither is: that leaves 26 kinds of cards and 351 kinds of pairs
// instead of 1,326, and it is what makes counting all the flops quick enough.
const KINDS = 351, kindOf = (t, u) => (u * (u + 1)) / 2 + t; // for t <= u; from 13 on, the cards of the suit
const LOWER = new Uint8Array(KINDS), UPPER = new Uint8Array(KINDS), SUITED = new Uint8Array(KINDS);
for (let u = 0; u < 26; u++) for (let t = 0; t <= u; t++) {
  LOWER[kindOf(t, u)] = t;
  UPPER[kindOf(t, u)] = u;
  SUITED[kindOf(t, u)] = (t > 12 ? 1 : 0) + (u > 12 ? 1 : 0);
}
/** The kind of each pair of cards, by the suit that matters. */
const KIND = Array.from({ length: 4 }, (_, suit) => Uint16Array.from({ length: PAIRS }, (_, q) => {
  const kind = (card) => (((card / 13) | 0) === suit ? 13 : 0) + (card % 13), t = kind(FIRST[q]), u = kind(SECOND[q]);
  return kindOf(Math.min(t, u), Math.max(t, u));
}));
// What decides the value of a hand: its two ranks (0 to 90), or its cards of the suit if they make a flush, which
// are two or one (91 to 181, with the same rank twice) or none if the whole flush is on the board (182).
const RANKS = 91, WAYS = 2 * RANKS + 1;
const WHO = Array.from({ length: WAYS }, () => []);
for (let kind = 0; kind < KINDS; kind++) {
  const t = LOWER[kind], u = UPPER[kind], x = Math.min(t % 13, u % 13), y = Math.max(t % 13, u % 13);
  WHO[kindOf(x, y)].push(kind);
  if (SUITED[kind] === 2 && x !== y) WHO[RANKS + kindOf(x, y)].push(kind);
  if (SUITED[kind] === 1) WHO[RANKS + kindOf(u - 13, u - 13)].push(kind);
  if (SUITED[kind] === 0) WHO[WAYS - 1].push(kind);
}
const FROM = new Uint16Array(WAYS + 1), MEMBERS = Uint16Array.from(WHO.flat());
WHO.forEach((kinds, way) => { FROM[way + 1] = FROM[way] + kinds.length; });

// Of each kind of card: how many are left, how many worse hands have one of them, and how many worse or equal ones.
const left = new Int32Array(26), low = new Int32Array(26), upTo = new Int32Array(26);
const score = new Int32Array(KINDS), order = new Float64Array(WAYS), worth = new Int32Array(WAYS), way = new Uint8Array(WAYS);
const plain = new Int32Array(4), live = new Uint8Array(52), free1 = new Int8Array(13), free2 = new Int8Array(13);

/**
 * Adds to each pair of cards, for a whole board given by suits, what it gets against each of the other 990 hands:
 * two if it wins and one if it ties.
 */
function addScores(b0, b1, b2, b3, sums) {
  const which = COUNT[b0] >= 3 ? 0 : COUNT[b1] >= 3 ? 1 : COUNT[b2] >= 3 ? 2 : COUNT[b3] >= 3 ? 3 : -1;
  const suit = Math.max(which, 0), own = suit === 0 ? b0 : suit === 1 ? b1 : suit === 2 ? b2 : b3;
  const needs = which < 0 ? 3 : 5 - COUNT[own]; // how many cards of the suit make a flush; three is never
  // The same board with other suits, so that no flush gets in the way of the hands that are worth their ranks.
  plain[0] = plain[1] = plain[2] = plain[3] = 0;
  let at = 0;
  for (let r = 0; r < 13; r++) {
    const bit = 1 << r;
    let n = ((b0 >> r) & 1) + ((b1 >> r) & 1) + ((b2 >> r) & 1) + ((b3 >> r) & 1);
    left[13 + r] = own & bit ? 0 : 1;
    left[r] = 4 - n - left[13 + r];
    for (; n > 0; n--, at++) plain[at & 3] |= bit;
    let first = 0;
    while (first < 3 && plain[first] & bit) first++;
    let second = first + 1;
    while (second < 3 && plain[second] & bit) second++;
    free1[r] = first; // two suits without that rank, for the cards of the hand
    free2[r] = second;
  }
  let ways = 0;
  for (let y = 0; y < 13 && needs > 0; y++) {
    const cards = left[y] + left[13 + y];
    if (cards === 0) continue;
    plain[free1[y]] |= 1 << y;
    for (let x = 0; x < y; x++) {
      if (left[x] + left[13 + x] === 0) continue;
      plain[free1[x]] |= 1 << x;
      order[ways++] = handValue(plain[0], plain[1], plain[2], plain[3]) * 256 + kindOf(x, y);
      plain[free1[x]] ^= 1 << x;
    }
    if (cards > 1) {
      plain[free2[y]] |= 1 << y;
      order[ways++] = handValue(plain[0], plain[1], plain[2], plain[3]) * 256 + kindOf(y, y);
      plain[free2[y]] ^= 1 << y;
    }
    plain[free1[y]] ^= 1 << y;
  }
  if (needs < 3) {
    for (let y = 0; y < 13; y++) {
      if (left[13 + y] === 0) continue;
      const one = own | (1 << y);
      if (needs < 2) order[ways++] = flushValue(one) * 256 + RANKS + kindOf(y, y);
      for (let x = 0; x < y; x++) if (left[13 + x] !== 0) order[ways++] = flushValue(one | (1 << x)) * 256 + RANKS + kindOf(x, y);
    }
    if (needs === 0) order[ways++] = flushValue(own) * 256 + WAYS - 1;
  }
  order.subarray(0, ways).sort();
  for (let i = 0; i < ways; i++) {
    worth[i] = Math.floor(order[i] / 256);
    way[i] = order[i] - worth[i] * 256;
  }
  // From the worst to the best. What a hand does not beat because they share a card is taken away.
  low.fill(0);
  upTo.fill(0);
  let worse = 0, soFar = 0;
  for (let i = 0; i < ways; ) {
    const value = worth[i];
    let j = i;
    for (; j < ways && worth[j] === value; j++) {
      const most = way[j] < RANKS ? needs : 3; // with more cards of the suit it is a flush, and counts there
      for (let k = FROM[way[j]]; k < FROM[way[j] + 1]; k++) {
        const kind = MEMBERS[k], t = LOWER[kind], u = UPPER[kind];
        if (SUITED[kind] >= most) continue;
        score[kind] = worse - low[t] - low[u];
        if (t === u) {
          soFar += (left[t] * (left[t] - 1)) / 2;
          upTo[t] += left[t] - 1;
        } else {
          soFar += left[t] * left[u];
          upTo[t] += left[u];
          upTo[u] += left[t];
        }
      }
    }
    for (; i < j; i++) {
      const most = way[i] < RANKS ? needs : 3;
      for (let k = FROM[way[i]]; k < FROM[way[i] + 1]; k++) {
        const kind = MEMBERS[k], t = LOWER[kind], u = UPPER[kind];
        if (SUITED[kind] >= most) continue;
        score[kind] += soFar - upTo[t] - upTo[u] + 1; // the hand itself was taken away twice
        low[t] = upTo[t];
        low[u] = upTo[u];
      }
    }
    worse = soFar;
  }
  let n = 0;
  for (let c = 0; c < 52; c++) {
    const lane = c < 13 ? b0 : c < 26 ? b1 : c < 39 ? b2 : b3;
    if (!((lane >> c % 13) & 1)) live[n++] = c;
  }
  const kinds = KIND[suit];
  for (let i = 1; i < n; i++) {
    const row = (live[i] * (live[i] - 1)) / 2;
    for (let j = 0; j < i; j++) sums[row + live[j]] += score[kinds[row + live[j]]];
  }
}

// --- What each pair of cards is on a board --------------------------------------------------------------------

const sums = new Float64Array(PAIRS), values = new Int32Array(PAIRS), outs = new Uint8Array(RANKS);
/** In the marks of a pair of cards: it has a pair of its own, or it is one card away. `NOBODY`, if it cannot be. */
export const OWN = 2, DRAW = 1, NOBODY = 255;
const MORE_THAN_HALF = 140; // 0.55 of 255: whoever has only what is on the board ties with almost everybody

/**
 * For each pair of cards, on a board of three to five: in `beats`, the share of all the other hands that it beats
 * at the end, in 255 parts (`Look.beats` of people.py); in `marks`, `OWN` and `DRAW` (`Look.own` and `Look.draw`).
 */
export function readBoard(board, beats, marks, at = 0) {
  const suits = bySuit(board), [b0, b1, b2, b3] = suits, n = board.length;
  sums.fill(0);
  let ends = 1;
  if (n === 5) addScores(b0, b1, b2, b3, sums);
  else {
    ends = n === 4 ? 46 : 1081;
    for (let x = 0; x < 52; x++) {
      const sx = (x / 13) | 0, bit = 1 << x % 13;
      if (suits[sx] & bit) continue;
      suits[sx] |= bit;
      if (n === 4) addScores(suits[0], suits[1], suits[2], suits[3], sums);
      else {
        for (let y = 0; y < x; y++) {
          const sy = (y / 13) | 0, other = 1 << y % 13;
          if (suits[sy] & other) continue;
          suits[sy] |= other;
          addScores(suits[0], suits[1], suits[2], suits[3], sums);
          suits[sy] ^= other;
        }
      }
      suits[sx] ^= bit;
    }
  }

  const ranks = b0 | b1 | b2 | b3;
  let paired = 0;
  for (let r = 0; r < 13; r++) if (((b0 >> r) & 1) + ((b1 >> r) & 1) + ((b2 >> r) & 1) + ((b3 >> r) & 1) > 1) paired |= 1 << r;
  const single = ranks & ~paired, pairs = COUNT[paired], missing = n - COUNT[ranks], lowest = paired === 0 ? 99 : 31 - Math.clz32(paired & -paired);
  // What the board is by itself, in the order of people.py: a straight flush counts there as a flush.
  let alone = 0;
  if (pairs === 1 && missing === 1) alone = 1;
  if (pairs === 2 && missing === 2) alone = 2;
  if (pairs === 1 && missing === 2) alone = 3;
  if (STRAIGHT[ranks] > 0) alone = 4;
  if (COUNT[b0] === 5 || COUNT[b1] === 5 || COUNT[b2] === 5 || COUNT[b3] === 5) alone = 5;
  if (pairs === 2 && missing === 3) alone = 6;
  if (pairs === 1 && missing === 3) alone = 7;
  // How many ranks would give a better straight than the one of the board: only the ranks of the hand matter.
  if (n < 5) {
    for (let y = 0; y < 13; y++) for (let x = 0; x <= y; x++) {
      const all = ranks | (1 << x) | (1 << y);
      let useful = 0;
      for (let r = 0; r < 13; r++) {
        if ((all >> r) & 1) continue;
        const then = STRAIGHT[all | (1 << r)];
        if (then > STRAIGHT[all] && then > STRAIGHT[ranks | (1 << r)]) useful++;
      }
      outs[kindOf(x, y)] = useful;
    }
  }
  valuesOf(board, values);
  for (let q = 0; q < PAIRS; q++) {
    if (values[q] < 0) {
      beats[at + q] = 0;
      marks[at + q] = NOBODY;
      continue;
    }
    beats[at + q] = Math.round((sums[q] / (2 * 990 * ends)) * 255);
    const a = FIRST[q], b = SECOND[q], ra = a % 13, rb = b % 13, high = Math.max(ra, rb), less = Math.min(ra, rb), made = values[q] >>> 26;
    let own = false;
    if (made === 1) own = high === less || ((ranks >> high) & 1) === 1 || ((ranks >> less) & 1) === 1;
    else if (made > 1) {
      own = made > alone;
      if (made === 2 && alone === 2) { // two pairs on the board: a better one of its own
        own = (((single >> high) & 1) === 1 && high > lowest) || (((single >> less) & 1) === 1 && less > lowest) || (high === less && high > lowest);
      }
      if (made === alone && alone >= 4) own = beats[at + q] > MORE_THAN_HALF;
    }
    let draw = false;
    if (n < 5) {
      const sa = (a / 13) | 0, sb = (b / 13) | 0;
      if (sa === sb) draw = COUNT[suits[sa]] === 2;
      else draw = COUNT[suits[sa]] === 3 || COUNT[suits[sb]] === 3;
      draw = draw || outs[kindOf(less, high)] >= 2;
    }
    marks[at + q] = (own ? OWN : 0) + (draw ? DRAW : 0);
  }
}

// --- Flops and turns, counted once -----------------------------------------------------------------------------

// What the suits are called changes nothing: with them in order there are 1,755 flops and 16,432 turns, and each
// one is counted the first time that it comes out. A flop takes some 25 ms, a turn 1 and a river 0.05.
const FLOPS = 1755, TURNS = 16432;
const inOrder = [0, 0, 0, 0], these = [0, 0, 0, 0]; // the suits of the last board, from the one with the highest cards on
function sorted(suits) {
  for (let i = 0; i < 4; i++) {
    let j = i;
    for (; j > 0 && suits[i] > suits[inOrder[j - 1]]; j--) inOrder[j] = inOrder[j - 1];
    inOrder[j] = i;
  }
  return ((suits[inOrder[0]] * 8192 + suits[inOrder[1]]) * 8192 + suits[inOrder[2]]) * 8192 + suits[inOrder[3]];
}
/** Of each board with its suits in order, its place in the tables. */
const NUMBER = new Map();
function number(board) {
  const suits = bySuit(board, these);
  if (suits[0] >= suits[1] && suits[1] >= suits[2] && suits[2] >= suits[3]) NUMBER.set(sorted(suits), NUMBER.size);
}
for (let a = 0; a < 50; a++) for (let b = a + 1; b < 51; b++) for (let c = b + 1; c < 52; c++) number([a, b, c]);
for (let a = 0; a < 49; a++) for (let b = a + 1; b < 50; b++) for (let c = b + 1; c < 51; c++) for (let d = c + 1; d < 52; d++) number([a, b, c, d]);
/** For each way of calling the suits, where each pair of cards goes. */
const RENAMED = new Map();
function renamed() {
  const key = inOrder[0] * 64 + inOrder[1] * 16 + inOrder[2] * 4 + inOrder[3];
  let to = RENAMED.get(key);
  if (to === undefined) {
    const place = [0, 1, 2, 3].map((suit) => inOrder.indexOf(suit)), card = (c) => place[(c / 13) | 0] * 13 + (c % 13);
    RENAMED.set(key, (to = Uint16Array.from({ length: PAIRS }, (_, q) => pairOf(card(FIRST[q]), card(SECOND[q])))));
  }
  return to;
}

/**
 * Room for all the flops and turns (48 MB). Several threads can share it: what one counts is there for the others.
 * If two count the same board at once they write the same.
 */
export function boardTables() {
  const room = (size) => new Uint8Array(new SharedArrayBuffer(size));
  return { beats: room((FLOPS + TURNS) * PAIRS), marks: room((FLOPS + TURNS) * PAIRS), known: room(FLOPS + TURNS) };
}

/** The same as `readBoard`, out of the tables if the board has three or four cards. */
export function lookUpBoard(tables, board, beats, marks) {
  if (board.length === 5) return readBoard(board, beats, marks);
  const suits = bySuit(board, these), place = NUMBER.get(sorted(suits)), at = place * PAIRS, to = renamed();
  if (Atomics.load(tables.known, place) === 0) {
    const cards = inOrder.flatMap((suit, i) => Array.from({ length: 13 }, (_, r) => ((suits[suit] >> r) & 1 ? i * 13 + r : -1))).filter((c) => c >= 0);
    readBoard(cards, tables.beats, tables.marks, at);
    Atomics.store(tables.known, place, 1);
  }
  for (let q = 0; q < PAIRS; q++) {
    beats[q] = tables.beats[at + to[q]];
    marks[q] = tables.marks[at + to[q]];
  }
}
