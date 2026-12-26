// Cards for the made-up hands: which hand wins and how good each one is, in the same bytes as the app.
// A card is suit x 13 + rank, with suits c d h s and ranks 2 to A: 2c is 0 and As is 51.
// It is written apart from the program on purpose: a mistake made in both places would go unseen.

const RANKS = "23456789TJQKA", SUITS = "cdhs";
export const card = (text) => SUITS.indexOf(text[1]) * 13 + RANKS.indexOf(text[0]);
export const code = (c) => RANKS[c % 13] + SUITS[(c / 13) | 0];

// The cards of one suit are 13 bits. Of each such number: how many, the highest, the best five, and
// how far its best straight goes (0 if there is none; the ace also goes before the two).
const COUNT = new Uint8Array(8192), TOP = new Uint16Array(8192), FIVE = new Uint16Array(8192), RUN = new Uint8Array(8192);
for (let m = 1; m < 8192; m++) {
  COUNT[m] = COUNT[m >> 1] + (m & 1);
  TOP[m] = 1 << (31 - Math.clz32(m));
  FIVE[m] = m;
  while (COUNT[FIVE[m]] > 5) FIVE[m] &= FIVE[m] - 1;
  const low = (m << 1) | (m >> 12), run = low & (low >> 1) & (low >> 2) & (low >> 3) & (low >> 4);
  RUN[m] = run ? 32 - Math.clz32(run) : 0;
}
export const bits = (m) => COUNT[m];
export const straight = (ranks) => RUN[ranks];

/** What a hand of five to seven cards is worth, by suits. The higher wins; the same value ties. */
export function score(c, d, h, s) {
  const flush = COUNT[c] > 4 ? c : COUNT[d] > 4 ? d : COUNT[h] > 4 ? h : COUNT[s] > 4 ? s : 0;
  if (flush) return RUN[flush] ? (8 << 26) | RUN[flush] : (5 << 26) | FIVE[flush];
  const any = c | d | h | s, cd = c & d, hs = h & s;
  const two = cd | hs | ((c | d) & (h | s)), three = (cd & (h | s)) | (hs & (c | d)), four = cd & hs;
  if (four) return (7 << 26) | (four << 13) | TOP[any & ~four];
  if (three) {
    const best = TOP[three], other = two & ~best;
    if (other) return (6 << 26) | (best << 13) | TOP[other];
  }
  if (RUN[any]) return (4 << 26) | RUN[any];
  let rest = any & ~two, kicker = TOP[rest];
  if (three) return (3 << 26) | (three << 13) | kicker | TOP[rest & ~kicker];
  if (two && two !== TOP[two]) {
    const high = TOP[two], pairs = high | TOP[two & ~high];
    return (2 << 26) | (pairs << 13) | TOP[any & ~pairs];
  }
  if (two) {
    let best = 0;
    for (let k = 0; k < 3; k++, kicker = TOP[rest]) {
      best |= kicker;
      rest &= ~kicker;
    }
    return (1 << 26) | (two << 13) | best;
  }
  return FIVE[any];
}
export function lanes(cards) {
  const suits = [0, 0, 0, 0];
  for (const c of cards) suits[(c / 13) | 0] |= 1 << c % 13;
  return suits;
}
export const scoreOf = (cards) => score(...lanes(cards));

// --- All the pairs of cards --------------------------------------------------------------------------

export const PAIRS = 1326;
export const pairOf = (a, b) => (a > b ? (a * (a - 1)) / 2 + b : (b * (b - 1)) / 2 + a);
export const HIGH = new Uint8Array(PAIRS), LOW = new Uint8Array(PAIRS);
for (let a = 1; a < 52; a++) for (let b = 0; b < a; b++) [HIGH[pairOf(a, b)], LOW[pairOf(a, b)]] = [a, b];
const LANE = [0, 1, 2, 3].map((s) => Int32Array.from({ length: PAIRS }, (_, p) => lanes([HIGH[p], LOW[p]])[s]));

const order = new Float64Array(PAIRS), worth = new Int32Array(PAIRS), ids = new Int32Array(PAIRS);
const below = new Int32Array(52), level = new Int32Array(52);
/** Adds to each pair twice the pairs that it beats on a full board and once those that it ties with. */
function sweep(board, sums) {
  const [c, d, h, s] = lanes(board), [pc, pd, ph, ps] = LANE, used = new Uint8Array(52);
  for (const x of board) used[x] = 1;
  let n = 0;
  for (let p = 0; p < PAIRS; p++) {
    if (used[HIGH[p]] || used[LOW[p]]) continue;
    worth[p] = score(c | pc[p], d | pd[p], h | ph[p], s | ps[p]);
    order[n++] = worth[p] * 2048 + p;
  }
  const sorted = order.subarray(0, n).sort();
  for (let i = 0; i < n; i++) ids[i] = sorted[i] - Math.floor(sorted[i] / 2048) * 2048;
  below.fill(0);
  // Pairs that share a card with this one are not against it: they are taken away card by card.
  for (let from = 0, to; from < n; from = to) {
    const value = worth[ids[from]];
    for (to = from; to < n && worth[ids[to]] === value; to++) {
      level[HIGH[ids[to]]]++;
      level[LOW[ids[to]]]++;
    }
    for (let i = from; i < to; i++) {
      const p = ids[i], a = HIGH[p], b = LOW[p];
      sums[p] += 2 * (from - below[a] - below[b]) + (to - from - level[a] - level[b] + 1);
    }
    for (let i = from; i < to; i++) {
      const a = HIGH[ids[i]], b = LOW[ids[i]];
      below[a]++;
      below[b]++;
      level[a] = level[b] = 0;
    }
  }
}

const free = (board) => Array.from({ length: 52 }, (_, c) => c).filter((c) => !board.includes(c));
/** How much each pair wins on average against any other, in 255 parts, counting every way to end. */
function count(board) {
  const sums = new Int32Array(PAIRS), rest = free(board), missing = 5 - board.length;
  if (missing === 0) sweep(board, sums);
  else if (missing === 1) for (const x of rest) sweep([...board, x], sums);
  else for (let i = 1; i < rest.length; i++) for (let j = 0; j < i; j++) sweep([...board, rest[i], rest[j]], sums);
  const ways = [1, 46, 1081][missing] * 990 * 2;
  return Uint8Array.from(sums, (sum) => Math.round((sum / ways) * 255));
}

// Flops take a tenth of a second each, and there are only 1,755 that are not the same with other suits.
const flops = new Map(), SHUFFLES = [];
for (let n = 0; n < 256; n++) {
  const suits = [n & 3, (n >> 2) & 3, (n >> 4) & 3, n >> 6];
  if (new Set(suits).size === 4) SHUFFLES.push(suits);
}
const moved = (suits, c) => suits[(c / 13) | 0] * 13 + (c % 13);
function flop(board) {
  let key = Infinity, suits = null;
  for (const way of SHUFFLES) {
    const [x, y, z] = board.map((c) => moved(way, c)).sort((a, b) => a - b), here = x * 2704 + y * 52 + z;
    if (here < key) [key, suits] = [here, way];
  }
  if (!flops.has(key)) flops.set(key, count([Math.floor(key / 2704), Math.floor(key / 52) % 52, key % 52]));
  return { known: flops.get(key), suits };
}
/** The bytes of all the pairs on a board, by `pairOf`. Those that share a card with it have nothing. */
export function strengths(board) {
  if (board.length > 3) return count(board);
  const { known, suits } = flop(board);
  return Uint8Array.from({ length: PAIRS }, (_, p) => known[pairOf(moved(suits, HIGH[p]), moved(suits, LOW[p]))]);
}
/** The same byte for a single hand. */
export function beatsOf(a, b, board) {
  if (board.length === 3) {
    const { known, suits } = flop(board);
    return known[pairOf(moved(suits, a), moved(suits, b))];
  }
  const rest = free([...board, a, b]), [pc, pd, ph, ps] = LANE, mine = pairOf(a, b), ends = board.length === 5 ? [-1] : rest;
  let points = 0;
  for (const x of ends) {
    const [c, d, h, s] = lanes(x < 0 ? board : [...board, x]), own = score(c | pc[mine], d | pd[mine], h | ph[mine], s | ps[mine]);
    for (let i = 1; i < rest.length; i++) {
      if (rest[i] === x) continue;
      for (let j = 0; j < i; j++) {
        if (rest[j] === x) continue;
        const p = pairOf(rest[i], rest[j]), other = score(c | pc[p], d | pd[p], h | ph[p], s | ps[p]);
        if (other <= own) points += other < own ? 2 : 1;
      }
    }
  }
  return Math.round((points / (ends.length * 1980)) * 255);
}

/** The flops counted so far, to keep them in a file: 4 bytes that say which, and one byte for each pair. */
export function keepFlops() {
  const out = Buffer.alloc(flops.size * (4 + PAIRS));
  let at = 0;
  for (const [key, bytes] of flops) {
    out.writeUInt32LE(key, at);
    out.set(bytes, at + 4);
    at += 4 + PAIRS;
  }
  return out;
}
export function takeFlops(file) {
  for (let at = 0; at + 4 + PAIRS <= file.length; at += 4 + PAIRS) {
    flops.set(file.readUInt32LE(at), Uint8Array.from(file.subarray(at + 4, at + 4 + PAIRS)));
  }
  return flops.size;
}

// --- What a hand is on its board ------------------------------------------------------------------------

/**
 * What the rules of `people.py` ask about two cards and a board, besides how much they beat: whether there is
 * at least a pair with a card of its own (`own`), and whether it is one card away from a flush, or from a
 * straight in two ways (`draw`). It follows `Look.own` and `Look.draw` step by step.
 */
export function holding(a, b, board, beats) {
  if (board.length < 3) return { own: false, draw: false };
  const mine = lanes([a, b]), table = lanes(board), value = scoreOf([a, b, ...board]), made = value >>> 26;
  const high = Math.max(a % 13, b % 13), low = Math.min(a % 13, b % 13), pocket = high === low;
  const ranks = table[0] | table[1] | table[2] | table[3], all = ranks | (1 << high) | (1 << low);
  const has = (rank) => ((ranks >> rank) & 1) === 1;
  let paired = 0;
  for (let k = 0; k < 13; k++) if (table.filter((suit) => (suit >> k) & 1).length > 1) paired |= 1 << k;

  // What the board is by itself, from how often its ranks come out.
  const pairs = COUNT[paired], missing = board.length - COUNT[ranks];
  let alone = 0;
  if (pairs === 1 && missing === 1) alone = 1;
  if (pairs === 2 && missing === 2) alone = 2;
  if (pairs === 1 && missing === 2) alone = 3;
  if (RUN[ranks]) alone = 4;
  if (table.some((suit) => COUNT[suit] >= 5)) alone = 5;
  if (pairs === 2 && missing === 3) alone = 6;
  if (pairs === 1 && missing === 3) alone = 7;
  let better = made > alone;
  if (made === 2 && alone === 2) {
    // On a board with two pairs, a better one of its own.
    const lower = 31 - Math.clz32(paired & -paired);
    for (const mineRank of [high, low]) if (has(mineRank) && !((paired >> mineRank) & 1) && mineRank > lower) better = true;
    if (pocket && high > lower) better = true;
  }
  // Whoever only has a straight or more of the board ties with almost everybody.
  if (made === alone && alone >= 4 && beats > 0.55) better = true;
  const pair = made === 1 && (pocket || has(high) || has(low));

  let draw = false;
  if (board.length < 5) {
    for (let s = 0; s < 4; s++) if (mine[s] && table[s] && COUNT[mine[s] | table[s]] === 4) draw = true;
    let ways = 0;
    for (let k = 0; k < 13; k++) {
      if ((all >> k) & 1) continue;
      const then = RUN[all | (1 << k)];
      if (then > RUN[all] && then > RUN[ranks | (1 << k)]) ways++;
    }
    if (ways >= 2) draw = true;
  }
  return { own: pair || (made >= 2 && better), draw };
}

// --- Starting hands ---------------------------------------------------------------------------------------

// Twelve bytes for each of the 169 starting hands, from crates/poker-policy/src/preflop_table.rs.
const START = Buffer.from(
  "gICOKVBuM4d+eYaHUlJyEjdJJlBUVFJZVVV0FDlKMlJVVFRcV1d3FDlLPVRWVlZgV1d1EjZHRVNSVlRiWFh0DzJFS1FPW1JoXl54" +
  "DzNJTVNPZFRzZGR7EDJLTlNOblWAamqAEjJLT1ZDeFeOcXGEFDZHT1dKgFuXeXmJFTlLTlZZhHKYgYGPFzlTTVZzhIqYjIyYGUJj" +
  "TmWOhpmaXFx9H0FTMVpeXFxiiYmVKVJvWY6Ae46UWlp6Fz1OPldZV1liXFx8GD5PSllaWVtmXFx6FDpLUldWWVhoXV16EjdJVlVT" +
  "XlduYGB5EDNJVVRPZVV2ZmZ+EDNMV1VPb1eDbW2CEjNMWFdEeVmSc3OGFDdIWFlLgV2ae3uLFjpMV1hahXSbg4ORFzpUVlhzhYyb" +
  "jo6bGkNkWGiPh5udXl5/IUJTPFxfXF5lY2OEI0ZXSGBiXmJqkZGcKVNwf5SBf5WfYWGBGkJSV15dWmBrYWF/GT5OX1xZXF1tYmJ/" +
  "FjtMYVpXY1xzZWV/EzdMYFhTalp7aGh/ETNNX1ZPcliFb2+EEzRNYVlFfVuUdnaIFDlJYFtMhl+dfX2OFjtNYFpbinadhYWTFztV" +
  "X1l0io6dkZGdGkRlYWqPjJ2fYWGBIUNUR15fXWBpZWWGJUdYU2JjYGRuamqKJ0tbYGdmYmhzmpqjKlRyppuDiZurZmaEG0JRbGFc" +
  "YGJzZ2eEGT9PbV9aZ2F4amqEFztQbF1Wb1+AbW2EFTdQaltSeF2LcXGGFDRNaVpFgFyXeHiLFTlKaVxMimOfgICQFjxOaFxbjnmg" +
  "iIiWGDxWaFt0jpGfk5OfG0VlanCPkJ+iYGCAH0BRT1xcXl1rZWWEIkRUW2FfYWJwaWmJJUhXZ2VjZGZ1bm6NJ0tadGllaGt6oaGp" +
  "K1RyzJ+El6G1bGyJHEJReWRbbGR+bm6JGz5Sd2JZdGOGcXGJGDtSdmBVfWGQdnaKFzhPdF9IhmCcenqMFjlKcV5MjmWhgoKSFj1O" +
  "cV5bk3yhioqYGD1WcV10k5Shk5OeGUJib3SOk56hYWF/HD1PVFpZY1xwZmaEH0BSX19dZmB2a2uII0RVaWNgamV6b2+MJkhYdGdj" +
  "b2mAdHSRKEtaf2xlc22FqamvLFR40KSGp6e+c3ONHUBUfWZbemeMdnaOHD1VfGRXg2WWenqPGzpSemNKi2Wif3+RGTxMd2FOk2yk" +
  "hISUFzxOdF5blYGjjY2aGDxWdV51lpmjlpahGEJkdIGPlqCkZ2eCHT1SVlxZbF17aGiEHT1SXl1ZbV99bW2IIUFWaGJdcWOCcnKM" +
  "JEVZc2ZgdmiHdnaRJ0hbfmtie2uMenqVKUpdg25kgW+SsLC1LFSH0KqIt67Ie3uTHj5bf2hZimmbf3+UHj1YfWdMkWmog4OWHD5S" +
  "e2VPl3SoiYmYGj5Td2Jdmoimj4+cGTxZdV91mZ6kmZmjGUJndY+QmaGlbGyFHjxVV11Ydl+Hbm6HHj1WX19Zd2GJcHCJHz1WZ19Z" +
  "emKLdXWNIkFZcmRcf2aReXmRJURbfGlehGqWfX2VKEZegmxhiW6bgoKaKkdjhXBjkHGguLi8LVSWz66LxbTRg4OZIj9dgGtOmW2t" +
  "iIibIEBXfWlRnXyqjY2dHkBZemZfn5Cpk5OhHD1ed2N4naWnm5ulGkFrdJ+RnKKncnKJHz1UWF9OgGGUdXWLID5VYGFPgWKXd3eN" +
  "ID9WaWJQhGSaeHiOIT9WcGNQh2WcfX2TJEJZe2hSjGmhgYGXJ0RbgGxUkW2nhYWbKkZhg29WlnGsioqfLkhmhnNYnnWxv7/CMFuf" +
  "z7ObybbajY2gJUNdgW9NoYStkpKiI0NefmxpnpasmJimIUBje2mSnKmqoKCrH0NzeK+qm6OqeXmNIEFRWGBUiGSde3uPIUJSYGJV" +
  "iWagfX2RIUNTaGRWjWiif3+TIkNUcWVWkGukgYGUIkNTeGdWlG6lhYWYJkVWfmpXmXSpioqdKUhbgW5ZnXysjo6hK0pgg3FbooOv" +
  "k5OmMExmh3dWp4qxxsbIMnGqz7S2y8DZlJSlJEdbfW6EnZypmpqoIkViemqpm7KnoqKtH0iCd7aqmqqmgICSIkNVV2BijHqdgoKU" +
  "IkRWX2JjjXyghISWI0VXaGNkkX6ih4eXI0ZYcGVllYCkiYmZI0dYeGdkmYOmioqbJEZXe2dkm4enj4+fJ0hcfmtmoI+qk5OjKUpi" +
  "gW5opJatmJioLk1nhHRxo5ywmpqqLlFkg3aKo6GtzMzONIe9z7TJytDYnZ2rI0hyeWq2mranpKSvIlCadriomK2liIiYI0NdVl96" +
  "jJCdioqZI0RdX2F7jZKgjIybJEZeZ2J8kZSijo6dJEZfb2R8lZekkJCfJEdfeGZ8mZqmk5OhJEdfe2d8nJ6olZWiJUZie2h9nqOp" +
  "mZmnKEdnfmt/o6qsnp6rLEprgXGXoq6uoKCtLE9rgXOuobWroqKwLVF5gHK5oLmr0tLUN6nFz7Pcyd/Xp6eyJW2idbmrmK+lkpKg" +
  "JUxsV26VjZ+flJSiJk1tYHCVjqGil5ejJk5taXKVkqKkmZmlJ09ucXeVlqSmmZmlJUxrdnyUmaOmnJynJUxte4eVnKWonp6pJUxw" +
  "e5WWn6aqoKCrJktze6OXoaerpaWwKk16frOuoaiup6eyKlKIfrmuoK6qqam0LFuffbusn7Gqq6u2L3WnfLyvnrOq2dnbTNTYz+rY" +
  "yNzY", "base64");

/** How good a starting hand is: `worth`, from 0 to 1,020, and `rank`, from 0 to 255, as in `Look`. */
export function start(a, b) {
  const high = Math.max(a % 13, b % 13), low = Math.min(a % 13, b % 13), suited = ((a / 13) | 0) === ((b / 13) | 0);
  const at = 12 * (suited ? high * 13 + low : low * 13 + high);
  return { worth: 2 * START[at] + START[at + 5] + START[at + 8], rank: START[at] };
}
