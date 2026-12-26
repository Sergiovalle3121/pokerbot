// The hands in numbers: what each player did, and which cards he could have. No name goes in, only the number of each
// player.
//
// Of whoever did not see a flop there is only his line of decisions (there are some hundreds of different ones) and how
// many times he did it. Of the others there is a row: his decisions and the groups of pairs of cards that he could
// have. A group is all the pairs that are of the same kind on every street, and those of a hand are the same for all
// its players.
import { closeSync, existsSync, openSync, readSync, renameSync, writeSync } from "node:fs";
import { boardTables, FIRST, lookUpBoard, PAIRS, pairOf, SECOND, valuesOf } from "../boards.mjs";
import { looksOf } from "../look.mjs";
import { kindAfter, kindBefore, outcomeOf, PAID_ONLY, situationOf, STREET, withMore } from "./model.mjs";

// --- Files of lists ------------------------------------------------------------------------------------------------
const TYPES = { Uint8Array, Uint16Array, Uint32Array, Int32Array, Float64Array }, ALIGN = 8, PIECE = 1 << 28;

/** Writes some lists of numbers, `{ name: list }`, in one file and at once, so that nobody finds it half done. */
export function writeLists(file, lists, note = null) {
  let at = 0;
  const names = Object.entries(lists).map(([name, list]) => {
    const from = at;
    at = Math.ceil((at + list.byteLength) / ALIGN) * ALIGN;
    return [name, list.constructor.name, from, list.length];
  });
  const head = Buffer.from(JSON.stringify({ note, names })), size = Buffer.alloc(8), begins = 8 + head.length;
  size.writeUInt32LE(head.length);
  const place = openSync(`${file}.new`, "w");
  try {
    writeSync(place, Buffer.concat([size, head]), 0, begins, 0);
    names.forEach(([name, , from]) => {
      const { buffer, byteOffset, byteLength } = lists[name];
      for (let k = 0; k < byteLength; k += PIECE) {
        const length = Math.min(PIECE, byteLength - k);
        writeSync(place, new Uint8Array(buffer, byteOffset + k, length), 0, length, begins + from + k);
      }
    });
  } finally {
    closeSync(place);
  }
  renameSync(`${file}.new`, file);
}

/** The lists of a file whose names begin like that, without it, in memory that the threads can share. And its note. */
export function readLists(file, begin = "") {
  const place = openSync(file, "r"), size = Buffer.alloc(8), lists = {};
  try {
    readSync(place, size, 0, 8, 0);
    const head = Buffer.alloc(size.readUInt32LE());
    readSync(place, head, 0, head.length, 8);
    const { note, names } = JSON.parse(head.toString());
    for (const [name, type, from, length] of names) {
      if (!name.startsWith(begin)) continue;
      const list = lists[name.slice(begin.length)] = new TYPES[type](
        new SharedArrayBuffer(length * TYPES[type].BYTES_PER_ELEMENT));
      const bytes = new Uint8Array(list.buffer);
      for (let k = 0; k < bytes.length; ) {
        const read = readSync(place, bytes, k, Math.min(PIECE, bytes.length - k), 8 + head.length + from + k);
        if (read === 0) throw new Error("the file is cut");
        k += read;
      }
    }
    return { lists, note };
  } finally {
    closeSync(place);
  }
}

// --- The boards ------------------------------------------------------------------------------------------------------
let tables = null;
/**
 * The flops and turns that this thread uses. The first one asks for the room, and the others are given it with
 * `useBoards`.
 */
export const boards = () => (tables ??= boardTables());
export const useBoards = (shared) => (tables = shared);
/** All of them take a minute; in a file, they are there for the next time. */
export function openBoards(file) {
  if (existsSync(file)) for (const [name, list] of Object.entries(readLists(file).lists)) boards()[name].set(list);
  return boards();
}
export const keepBoards = (file) => writeLists(file, boards());

// --- A hand ----------------------------------------------------------------------------------------------------------
/** With how many big blinds has to begin whoever counts. */
export const LEAST_CHIPS = 3, MOST_CHIPS = 150;
const STREETS = 4, RAISES = new Set(["bet", "raise"]);
const beats = [1, 2, 3].map(() => new Uint8Array(PAIRS)), marks = [1, 2, 3].map(() => new Uint8Array(PAIRS));
/**
 * Of the hand that was read last: the group of each pair of cards, or -1 if it cannot be; and what each one is worth at
 * the end.
 */
const group = new Int32Array(PAIRS), values = new Int32Array(PAIRS);
let last = null;

/**
 * The decisions of a hand, in numbers, and its groups, that are only made if somebody asks. They stay for the next one
 * who asks.
 */
function read(hand) {
  if (last?.hand === hand) return last;
  const looks = looksOf(hand), n = hand.stacks.length, mine = Array.from({ length: n }, () => []), folded = new Set();
  if (looks === null) return (last = { hand, mine: null });
  withMore(hand, looks);
  hand.acts.forEach((act, k) => {
    const look = looks[k], { who, kind, street } = act, stack = hand.stacks[who];
    if (kind === "fold") folded.add(who);
    // Whoever had to pay a blind that he had missed did not choose to be there.
    if (!(stack >= LEAST_CHIPS && stack <= MOST_CHIPS) || (street === 0 && hand.late?.includes(who))) return;
    const out = outcomeOf(look, act);
    mine[who].push([situationOf(look), !look.canRaise && !RAISES.has(kind) && out === 1 ? PAID_ONLY : out]);
  });
  return (last = { hand, mine, folded, groups: null, valued: false });
}

/**
 * The groups of the hand that was read: the four kinds of each one, one after another, how many pairs it has, and how
 * many in all.
 */
function groupsOf(seen) {
  if (seen.groups) return seen.groups;
  const { board } = seen.hand, streets = Math.max(0, board.length - 2), places = new Map(), kinds = [], count = [];
  for (let s = 0; s < streets; s++) lookUpBoard(boards(), board.slice(0, 3 + s), beats[s], marks[s]);
  let ways = 0;
  for (let q = 0; q < PAIRS; q++) {
    group[q] = -1;
    if (streets > 0 && marks[streets - 1][q] === 255) continue;
    let key = kindBefore[q];
    for (let s = 0; s < streets; s++) key |= kindAfter(beats[s][q], marks[s][q]) << (5 * (s + 1));
    let place = places.get(key);
    if (place === undefined) {
      places.set(key, (place = count.length));
      for (let s = 0; s < STREETS; s++) kinds.push((key >> (5 * s)) & 31);
      count.push(0);
    }
    group[q] = place;
    count[place]++;
    ways++;
  }
  return (seen.groups = { kinds, count, ways });
}

/**
 * How many pairs of each group lose to the best hand that is seen, for whoever lost and showed nothing. Null if none is
 * seen; or if the file pays him, or nobody that is seen: then he did not lose, or not to those cards.
 */
function losing(seen, me) {
  const { hand } = seen, others = hand.shown.filter((two, i) => two && i !== me), { count } = groupsOf(seen);
  if (others.length === 0) return null;
  const { winnings: paid } = hand;
  if (paid?.some((prize) => prize > 0) && (paid[me] > 0 || !hand.shown.some((two, i) => two && paid[i] > 0))) return null;
  if (!seen.valued) valuesOf(hand.board, values);
  seen.valued = true;
  const best = Math.max(...others.map(([a, b]) => values[pairOf(a, b)])), used = new Set(others.flat()),
    some = new Array(count.length).fill(0);
  let ways = 0;
  for (let q = 0; q < PAIRS; q++) {
    if (group[q] < 0 || values[q] >= best || used.has(FIRST[q]) || used.has(SECOND[q])) continue;
    some[group[q]]++;
    ways++;
  }
  return ways > 0 ? { some, ways } : null;
}

// --- The store -------------------------------------------------------------------------------------------------------
/**
 * The lists, all of them of numbers:
 *   - `who`: of each player of the store, the number that he has outside.
 *   - `lineFrom`: where each line begins in `lineSit` and `lineOut`, and one more. `timesWho`, `timesLine` and `times`:
 *     how many times a player did a line.
 * - `handFrom`, `handTo` and `handWays`: of each hand with rows, its groups in `kinds` and `count`, and how many pairs
 *     they have.
 * - `rowWho`, `rowHand`; `rowFrom`, `rowTo` and `rowWays`, his groups; `rowActs`, where his decisions begin (and one
 *     more);
 *     and `rowSeen`: 0, nobody saw his cards; 1, he showed them; 2, he lost without showing them.
 *   - `sit` and `out`, one for each decision; `kinds`, four for each group; and `count`.
 *   - `sums`: hands and decisions.
 */
const LISTS = {
  who: Int32Array, lineFrom: Uint32Array, lineSit: Uint8Array, lineOut: Uint8Array,
  timesWho: Int32Array, timesLine: Uint32Array, times: Uint32Array,
  handFrom: Uint32Array, handTo: Uint32Array, handWays: Uint16Array,
  rowWho: Int32Array, rowHand: Uint32Array, rowFrom: Uint32Array, rowTo: Uint32Array, rowWays: Uint16Array,
  rowActs: Uint32Array, rowSeen: Uint8Array,
  sit: Uint8Array, out: Uint8Array, kinds: Uint8Array, count: Uint16Array, sums: Float64Array,
};
const FROM = ["lineFrom", "rowActs"]; // these have one more
const LINE = 65536;

/** A list that grows. */
class Growing {
  constructor(Type, room = 64) {
    this.data = new Type(room);
    this.length = 0;
  }
  room(more) {
    if (this.length + more <= this.data.length) return;
    const next = new this.data.constructor(Math.max(2 * this.data.length, this.length + more));
    next.set(this.data.subarray(0, this.length));
    this.data = next;
  }
  push(value) {
    this.room(1);
    this.data[this.length++] = value;
  }
  /** Puts another list behind, with so much added to each number. */
  join(list, more = 0) {
    this.room(list.length);
    if (more === 0) this.data.set(list, this.length);
    else for (let k = 0; k < list.length; k++) this.data[this.length + k] = list[k] + more;
    this.length += list.length;
  }
  list(whole = true) {
    return whole ? this.data.slice(0, this.length) : this.data.subarray(0, this.length);
  }
}

export class Store {
  constructor() {
    for (const [name, Type] of Object.entries(LISTS)) this[name] = new Growing(Type);
    for (const name of FROM) this[name].push(0);
    this.players = new Map();
    this.lines = new Map();
    this.did = new Map(); // player * LINE + line
    this.hands = this.decisions = 0;
  }

  #player(outside) {
    let number = this.players.get(outside);
    if (number === undefined) {
      this.players.set(outside, (number = this.players.size));
      this.who.push(outside);
    }
    return number;
  }

  /** The number of a line of decisions, that comes as `sit, out, sit, out...` */
  #line(key) {
    const text = key.join(" ");
    let number = this.lines.get(text);
    if (number === undefined) {
      this.lines.set(text, (number = this.lines.size));
      for (let k = 0; k < key.length; k += 2) {
        this.lineSit.push(key[k]);
        this.lineOut.push(key[k + 1]);
      }
      this.lineFrom.push(this.lineSit.length);
      if (number >= LINE) throw new Error("too many different lines before the flop");
    }
    return number;
  }

  #times(player, line, times) {
    const at = player * LINE + line;
    this.did.set(at, (this.did.get(at) ?? 0) + times);
  }

  /**
   * Adds a hand of phh.mjs. `seats` has the number of the player of each seat, or -1 if what he did is not wanted here.
   * `see`: "real", the cards that were seen; "all", those of everybody (`hand.holes`); "none", those of nobody. Gives
   * whether there was something in it.
   */
  add(hand, seats, see = "real") {
    const seen = read(hand), { mine, folded } = seen;
    if (mine === null) return false;
    const showdown = hand.board.length === 5 && seats.length - folded.size > 1;
    let place = -1, some = false;
    seats.forEach((outside, i) => {
      if (outside < 0 || mine[i].length === 0) return;
      const player = this.#player(outside);
      some = true;
      this.decisions += mine[i].length;
      let cards = see === "all" ? hand.holes[i] : see === "real" ? hand.shown[i] : null;
      // They cannot be his if one of them is on the board.
      if (cards && (groupsOf(seen), group[pairOf(...cards)] < 0)) cards = null;
      const lost = see === "real" && !cards && showdown && !folded.has(i) ? losing(seen, i) : null;
      if (!cards && !lost && mine[i].every(([sit]) => STREET[sit] === 0))
        return this.#times(player, this.#line(mine[i].flat()), 1);

      const { kinds, count, ways } = groupsOf(seen);
      if (place < 0) {
        place = this.handWays.length;
        this.handFrom.push(this.count.length);
        this.kinds.join(kinds);
        this.count.join(count);
        this.handTo.push(this.count.length);
        this.handWays.push(ways);
      }
      let from = this.handFrom.data[place], to = this.handTo.data[place], all = ways;
      if (cards || lost) {
        // His own groups go before those of the next hand, and belong to nobody else.
        from = this.count.length;
        const many = lost ? lost.some : count.map((_, g) => (g === group[pairOf(...cards)] ? 1 : 0));
        many.forEach((x, g) => {
          if (x === 0) return;
          for (let s = 0; s < STREETS; s++) this.kinds.push(kinds[STREETS * g + s]);
          this.count.push(x);
        });
        to = this.count.length;
        all = lost ? lost.ways : 1;
      }
      this.rowWho.push(player);
      this.rowHand.push(place);
      this.rowFrom.push(from);
      this.rowTo.push(to);
      this.rowWays.push(all);
      this.rowSeen.push(cards ? 1 : lost ? 2 : 0);
      for (const [sit, out] of mine[i]) {
        this.sit.push(sit);
        this.out.push(out);
      }
      this.rowActs.push(this.sit.length);
    });
    if (some) this.hands++;
    return some;
  }

  /**
   * Everything, to give it to another thread. With `whole: false` it is only to look at it, or to write it down:
   * nothing is copied.
   */
  parts({ whole = true } = {}) {
    this.#sum();
    return Object.fromEntries(Object.keys(LISTS).map((name) => [name, this[name].list(whole)]));
  }

  #sum() {
    for (const name of ["timesWho", "timesLine", "times", "sums"]) this[name].length = 0;
    for (const [at, times] of [...this.did].sort(([a], [b]) => a - b)) {
      this.timesWho.push(Math.floor(at / LINE));
      this.timesLine.push(at % LINE);
      this.times.push(times);
    }
    this.sums.push(this.hands);
    this.sums.push(this.decisions);
  }

  /** Puts behind what another one has. In the same order it always gives the same. */
  join(parts) {
    const who = Array.from(parts.who, (outside) => this.#player(outside)), lines = [],
      { lineFrom, lineSit, lineOut } = parts;
    for (let k = 0; k + 1 < lineFrom.length; k++) {
      const key = [];
      for (let a = lineFrom[k]; a < lineFrom[k + 1]; a++) key.push(lineSit[a], lineOut[a]);
      lines.push(this.#line(key));
    }
    parts.times.forEach((times, k) => this.#times(who[parts.timesWho[k]], lines[parts.timesLine[k]], times));
    const hands = this.handWays.length, groups = this.count.length, acts = this.sit.length;
    for (const player of parts.rowWho) this.rowWho.push(who[player]);
    this.rowHand.join(parts.rowHand, hands);
    for (const name of ["handFrom", "handTo", "rowFrom", "rowTo"]) this[name].join(parts[name], groups);
    this.rowActs.join(parts.rowActs.subarray(1), acts);
    for (const name of ["handWays", "rowWays", "rowSeen", "sit", "out", "kinds", "count"]) this[name].join(parts[name]);
    this.hands += parts.sums[0];
    this.decisions += parts.sums[1];
    return this;
  }

  /** Room for so many numbers in each list, `{ name: how many }`, so as not to ask for it twice. */
  expect(sizes) {
    for (const [name, size] of Object.entries(sizes)) this[name]?.room?.(size);
    return this;
  }

  /**
   * What `parts` gives, or what is in a file, ready for the fit: the lists as they are, `hands`, `decisions` and
   * `size`, the players.
   */
  static open(parts) {
    const lists = typeof parts === "string" ? readLists(parts).lists : parts;
    return { ...lists, hands: lists.sums[0], decisions: lists.sums[1], size: lists.who.length };
  }
}
