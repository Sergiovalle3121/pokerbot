// Counts what real people do: in the forty places of the plan, when somebody bets the least, and with each size; and what
// the bot would think of each one. The rules are those of the annexes A, B, D and F of the plan.
//
// Each thread takes the `Tally` of a batch, hand by hand and in order, and gives its `result()`. The sums go to a `Counts`
// and the players to a `Ledger`, in the order of the batches: so they are the same, to the last digit, with one thread
// as with many.
import { canCount, GROUPS, hasAntes, hidesChips, Index, longer, weightFor } from "./players.mjs";
import { FOLD, RAISE, replay } from "./replay.mjs";

// --- The places ------------------------------------------------------------------------------------------------------

const STREETS = ["flop", "turn", "river"];
/** The forty kinds of decisions, with the names that the reports use. */
export const BOXES = [
  "pre nadie ha subido", "pre una subida", "pre dos o mas", "pre ciega grande gratis",
  ...STREETS.flatMap((street) => ["lleva", "no lleva"].flatMap((leads) => ["uno", "varios"].map((many) => `${street} gratis, ${leads}, ${many}`))),
  ...STREETS.flatMap((street) => ["chica", "media", "grande", "otra vez"].flatMap((bet) => ["uno", "varios"].map((many) => `${street} ante ${bet}, ${many}`))),
];
/** In which of the forty is a decision, as `replay` gives it. */
export function boxOf({ street, toCall, raises, x, leads, rivals }) {
  const many = rivals > 1 ? 1 : 0;
  if (street === 0) return toCall === 0 ? 3 : Math.min(raises, 2);
  if (toCall === 0) return 4 * street + (leads ? 0 : 2) + many;
  return 8 + 8 * street + 2 * (raises > 1 ? 3 : x <= 0.36 ? 0 : x < 0.9 ? 1 : 2) + many;
}

/** Where the smallest bet can be made: the street, how many rivals the bettor has, and the pot before it. */
export const CELLS = ["flop 1 <3", "flop 1 3-10", "flop 1 10+", "turn 1 <5", "turn 1 5-10", "turn 1 10+", "flop 2 10+", "turn 2 10+"];
/** In which of the eight is a first bet, or -1. */
export function cellOf(street, { rivals, pot }) {
  if (street > 2 || rivals > 2 || (rivals === 2 && pot < 10)) return -1;
  if (rivals === 2) return 5 + street;
  return street === 1 ? (pot < 3 ? 0 : pot < 10 ? 1 : 2) : pot < 5 ? 3 : pot < 10 ? 4 : 5;
}
/** The most that the smallest bet can be, in big blinds. */
const SMALLEST = 1.05;

/** The sizes of a bet, in pots. The fifth one ends just before 0.9, where the boxes begin to call it big. */
export const SIZES = ["hasta 0.15", "hasta 0.25", "hasta 0.36", "hasta 0.62", "menos de 0.9", "hasta 1.3", "más de 1.3"];
export const sizeOf = (x) => (x <= 0.15 ? 0 : x <= 0.25 ? 1 : x <= 0.36 ? 2 : x <= 0.62 ? 3 : x < 0.9 ? 4 : x <= 1.3 ? 5 : 6);

// --- What the bot remembers of each one, and what it thinks of him ---------------------------------------------------

/** The counts of memory.rs, with its names. */
export const TALLIES = [
  "hands", "entered", "raised", "faced_raise", "folded_to_raise", "reraised", "later_actions", "later_bets", "faced_bet", "folded_to_bet", "jammed",
];
const HANDS = 0, ENTERED = 1, RAISED = 2, FACED_RAISE = 3, FOLDED_TO_RAISE = 4, RERAISED = 5, LATER_ACTIONS = 6, LATER_BETS = 7, FACED_BET = 8;
const FOLDED_TO_BET = 9, JAMMED = 10, KINDS = 11;

// With 32 bits all along, like the app: with 75 hands, for example, the last number is 213, and with 64 it is 212.
const f = Math.fround;
const byte = (share) => Math.trunc(f(f(share * 255) + 0.5));
/** A rate of somebody unknown is that of a normal player, and it takes some hands to move it. */
const rate = (hits, tries, usual) => byte(f(f(hits + f(f(usual) * 6)) / f(tries + 6)));
/** The eight numbers that the bot sees of a rival, from 0 to 255, out of the eleven that begin at `from`. */
export function bytesOf(counts, from = 0) {
  const at = (k) => counts[from + k], hands = at(HANDS);
  return [
    rate(at(ENTERED), hands, 0.3), rate(at(RAISED), hands, 0.2), rate(at(RERAISED), at(FACED_RAISE), 0.15), rate(at(FOLDED_TO_RAISE), at(FACED_RAISE), 0.6),
    rate(at(LATER_BETS), at(LATER_ACTIONS), 0.35), rate(at(FOLDED_TO_BET), at(FACED_BET), 0.45), rate(at(JAMMED), hands, 0.08), byte(f(hands / f(hands + 15))),
  ];
}

// Five strong networks and five people that the bot knows. Of each: does not enter, enters without raising, raises; before
// a raise folds, calls, raises again; after the flop bets, folds to a bet; goes all in.
const STRONG_ONES = [
  [0.665, 0.149, 0.186, 0.662, 0.230, 0.108, 0.285, 0.534, 0.046], [0.552, 0.270, 0.178, 0.538, 0.339, 0.123, 0.365, 0.276, 0.115],
  [0.627, 0.136, 0.237, 0.645, 0.247, 0.108, 0.331, 0.326, 0.050], [0.616, 0.147, 0.236, 0.702, 0.175, 0.124, 0.304, 0.444, 0.057],
  [0.648, 0.096, 0.256, 0.642, 0.200, 0.158, 0.321, 0.296, 0.029],
];
const PEOPLE = [
  [0.505, 0.245, 0.250, 0.583, 0.354, 0.064, 0.320, 0.405, 0.027], [0.542, 0.229, 0.229, 0.582, 0.351, 0.067, 0.287, 0.551, 0.029],
  [0.685, 0.292, 0.023, 0.664, 0.328, 0.008, 0.336, 0.404, 0.020], [0.525, 0.249, 0.226, 0.566, 0.384, 0.050, 0.292, 0.470, 0.035],
  [0.453, 0.064, 0.483, 0.573, 0.176, 0.251, 0.507, 0.232, 0.046],
];
/** The four kinds of real people of `Ledger.styles`, out of a report of this program, and how many there are of each. */
const REAL_PEOPLE = [
  [0.809, 0.136, 0.055, 0.812, 0.167, 0.021, 0.231, 0.573, 0.009], [0.818, 0.048, 0.134, 0.843, 0.110, 0.047, 0.268, 0.597, 0.007],
  [0.562, 0.336, 0.102, 0.567, 0.393, 0.040, 0.278, 0.477, 0.025], [0.624, 0.140, 0.236, 0.646, 0.271, 0.083, 0.332, 0.483, 0.028],
];
const MANY_OF_EACH = [0.125, 0.090, 0.511, 0.174], EACH_INVENTED = 0.020;
/** What each thing that he does or does not do is for one of them. Nothing is done less often than 2 of each hundred times. */
const sharesOf = ([out, calls, raises, folds, answers, again, bets, gives, jams]) =>
  Float64Array.of(out, calls, raises, folds, answers, again, bets, 1 - bets, gives, 1 - gives, jams, 1 - jams).map((share) => Math.max(0.02, share));
/** What each of those things counts for each of the ten. */
const WORTH = [...STRONG_ONES, ...PEOPLE].map((row) => sharesOf(row).map(Math.log));
const times = new Float64Array(12), likes = new Float64Array(10);

/** With whom the bot compares each one: with the strong ones and the invented people, or also with the real ones, that is `real.v1`. */
export const INVENTED = 0, REAL = 1, LISTS = ["", "real.v1"];

/** The logarithm of the gamma function, with the series of Stirling from eight on. */
function lnGamma(x) {
  let before = 0;
  for (; x < 8; x++) before += Math.log(x);
  const y = 1 / (x * x);
  return (x - 0.5) * Math.log(x) - x + 0.5 * Math.log(2 * Math.PI) + (1 / 12 - y * (1 / 360 - y * (1 / 1260 - y * (1 / 1680 - y / 1188)))) / x - before;
}

/** The things that are done instead of each other. What somebody of a kind does is as if it had been seen thirty times, and not for sure. */
const WAYS = [[0, 1, 2], [3, 4, 5], [6, 7], [8, 9], [10, 11]], TIMES_SEEN = 30, total = (list, some) => some.reduce((sum, i) => sum + list[i], 0);
/** Those of `real.v1`: whether it is a strong one, what was seen of it, and what does not change with whoever is looked at. */
const KINDS_OF_REAL = [
  ...STRONG_ONES.map((row) => [1, 1 / STRONG_ONES.length, row]), ...REAL_PEOPLE.map((row, k) => [0, MANY_OF_EACH[k], row]),
  ...PEOPLE.map((row) => [0, EACH_INVENTED, row]),
].map(([strong, many, row]) => {
  const seen = sharesOf(row).map((share) => TIMES_SEEN * share), whole = WAYS.map((some) => total(seen, some));
  return { strong, seen, whole, always: Math.log(many) + whole.reduce((sum, x) => sum + lnGamma(x), 0) - seen.reduce((sum, x) => sum + lnGamma(x), 0) };
});

/** P with the real people among those that he is compared with, by what is in `times`. */
function strongAmongReal() {
  const alike = KINDS_OF_REAL.map(({ seen, whole, always }) => {
    let ln = always;
    for (let i = 0; i < times.length; i++) ln += lnGamma(seen[i] + times[i]);
    WAYS.forEach((some, k) => { ln -= lnGamma(whole[k] + total(times, some)); });
    return ln;
  }), most = Math.max(...alike), both = [0, 0];
  alike.forEach((ln, k) => { both[KINDS_OF_REAL[k].strong] += Math.exp(ln - most); });
  return (0.3 * both[1]) / (0.3 * both[1] + 0.7 * both[0]);
}

/**
 * P: how likely it is that somebody with these eight bytes is a strong player, compared with one of LISTS. With the first one it is
 * `leer` of the other plan.
 */
export function strongOf(bytes, list = INVENTED) {
  const hands = Math.round((15 * bytes[7]) / (255 - bytes[7])), raised = 0.37 * hands, later = 0.95 * hands, bet = 0.35 * hands;
  const back = (k, usual, tries) => Math.min(tries, Math.max(0, ((tries + 6) * bytes[k]) / 255 - 6 * usual));
  const enters = back(0, 0.3, hands), raises = Math.min(enters, back(1, 0.2, hands)), jams = back(6, 0.08, hands);
  let folds = back(3, 0.6, raised), again = back(2, 0.15, raised);
  if (folds + again > raised) {
    const less = raised / (folds + again);
    folds *= less;
    again *= less;
  }
  const bets = back(4, 0.35, later), gives = back(5, 0.45, bet);
  times.set([hands - enters, enters - raises, raises, folds, raised - folds - again, again, bets, later - bets, gives, bet - gives, jams, hands - jams]);
  if (list === REAL) return strongAmongReal();
  let most = -Infinity;
  for (let k = 0; k < likes.length; k++) {
    likes[k] = 0;
    for (let i = 0; i < times.length; i++) likes[k] += times[i] * WORTH[k][i];
    most = Math.max(most, likes[k]);
  }
  let strong = 0, people = 0;
  for (let k = 0; k < 5; k++) {
    strong += Math.exp(likes[k] - most);
    people += Math.exp(likes[5 + k] - most);
  }
  return (0.3 * strong) / (0.3 * strong + 0.7 * people);
}

/** What the bot takes each one for: like people, neither one thing nor the other, or strong. */
export const LIKE_PEOPLE = 0, BETWEEN = 1, LIKE_STRONG = 2;
export const readOf = (strong) => (strong <= 0.301 ? LIKE_PEOPLE : strong >= 0.7 ? LIKE_STRONG : BETWEEN);
/** The bot only makes the smallest bet to whoever folds to bets at least this often, in 255 parts. */
const FOLDS_ENOUGH = 90;

/** The eleven counts of many players as one of those rows of nine. */
export function rowOf([hands, entered, raised, faced, folded, again, later, bets, facedBet, gives, jams]) {
  return [(hands - entered) / hands, (entered - raised) / hands, raised / hands, folded / faced, (faced - folded - again) / faced, again / faced, bets / later, gives / facedBet, jams / hands];
}
/** How many times a hand somebody has to answer a raise before the flop, to decide after it, and to answer a bet: 0.37, 0.95 and 0.35 for `leer`. */
export const ratesOf = (counts) => [FACED_RAISE, LATER_ACTIONS, FACED_BET].map((k) => counts[k] / counts[HANDS]);

// --- Sums ------------------------------------------------------------------------------------------------------------

/** Sums with several sides that have names: `new Grid({ box: 40, did: 3 })`. */
export class Grid {
  constructor(sides) {
    this.names = Object.keys(sides);
    this.sizes = Object.values(sides);
    this.numbers = new Float64Array(this.sizes.reduce((all, size) => all * size, 1));
  }

  /** Where the sum is for these values of its sides, in their order. */
  placeOf(where) {
    let at = 0;
    for (let k = 0; k < where.length; k++) at = at * this.sizes[k] + where[k];
    return at;
  }

  add(much, ...where) {
    this.numbers[this.placeOf(where)] += much;
  }

  merge(numbers) {
    for (let k = 0; k < numbers.length; k++) this.numbers[k] += numbers[k];
  }

  /**
   * The sums by some of its sides, one list inside another: `sum(["box", "did"], { read: 0, group: [1, 3] })`. `where`
   * says which values of the others count, one or a list; of those that are not named, all.
   */
  sum(by, where = {}) {
    const { names, sizes, numbers } = this;
    for (const name of [...by, ...Object.keys(where)]) if (!names.includes(name)) throw new Error(`these sums have no "${name}"`);
    const values = names.map((name, k) => (name in where ? [where[name]].flat() : Array.from({ length: sizes[k] }, (_, value) => value)));
    const shape = by.map((name) => sizes[names.indexOf(name)]), steps = names.map(() => 0);
    let size = 1;
    for (let k = by.length - 1; k >= 0; k--) {
      steps[names.indexOf(by[k])] = size;
      size *= shape[k];
    }
    const found = new Float64Array(size), last = names.length;
    const go = (k, at, to) => {
      if (k === last) found[to] += numbers[at];
      else for (const value of values[k]) go(k + 1, at * sizes[k] + value, to + value * steps[k]);
    };
    go(0, 0, 0);
    const nest = (k, at, length) => (k === shape.length ? found[at] : Array.from({ length: shape[k] }, (_, i) => nest(k + 1, at + (i * length) / shape[k], length / shape[k])));
    return nest(0, 0, size);
  }
}

/** The same sums twice: with what each player weighs, by group, to have margins; and how many times, to know if they are enough. */
class Sums {
  constructor(sides) {
    this.weighted = new Grid({ ...sides, group: GROUPS });
    /** `half`: 0, players to adjust with; 1, players to test with. */
    this.times = new Grid({ ...sides, half: 2 });
  }

  add({ weight, group }, much, ...where) {
    const at = this.weighted.placeOf(where); // of all its sides but the last one, which is the player's
    this.weighted.numbers[at * GROUPS + group] += much * weight;
    this.times.numbers[at * 2 + (group % 2)] += much;
  }
}

/**
 * How much a part is of the whole, with its margin of 95 %, out of what each group of players has of both. A thousand
 * hands of the same player are not a thousand tests, so what counts is how much the groups differ. It also does for a
 * difference: then `part` is the sum of the differences.
 */
export function shareOf(part, whole) {
  let yes = 0, all = 0, groups = 0, apart = 0;
  for (let g = 0; g < whole.length; g++) {
    yes += part[g];
    all += whole[g];
    if (whole[g] > 0) groups++;
  }
  const share = yes / all;
  for (let g = 0; g < whole.length; g++) apart += (part[g] - share * whole[g]) ** 2;
  return { share, margin: groups > 1 ? (1.96 * Math.sqrt((groups / (groups - 1)) * apart)) / all : Infinity, groups };
}

export const count = (into, what, much = 1) => { into[what] = (into[what] ?? 0) + much; };
/** Adds some counters to others with the same names, also those that are inside. */
export function join(into, from) {
  for (const [name, value] of Object.entries(from)) {
    if (typeof value === "number") count(into, name, value);
    else join((into[name] ??= {}), value);
  }
}

/** The moments when the bot looks at what it thinks of each one: hands that it remembers of him. */
export const MOMENTS = [10, 25, 50, 75];
/** Players with many hands are also counted apart. */
export const MANY_HANDS = 1000;
/** The bets that count in the eight cells: the smallest one, and those of up to 0.25 and 0.36 pots, whatever they are. */
export const SMALLEST_BET = 0, UP_TO_QUARTER = 1, UP_TO_THIRD = 2;
/** To whom that bet is made: somebody who is not like people, who is but does not fold enough, or who is both things. */
export const NOT_PEOPLE = 0, ONLY_PEOPLE = 1, BOTH = 2;
export const whomOf = ({ read, both }) => (both ? BOTH : read === LIKE_PEOPLE ? ONLY_PEOPLE : NOT_PEOPLE);
/** Whose cards are seen at the end: who bet last on the river and was called, and who called and lost. */
export const CALLED = 0, LOST = 1;

/** Everything that is counted in some batches. In all of it, `read` is what the bot thought of him before that hand. */
export class Counts {
  constructor() {
    /** What is done in each box: 0, fold; 1, check or call; 2, bet or raise. `deep`: 0, he began the hand with 15 to 75 big blinds; 1, up to 150. */
    this.real = new Sums({ box: BOXES.length, did: 3, read: 3, deep: 2 });
    /** The answers to a small bet: `bet` and `who` are those of above. */
    this.small = new Sums({ cell: CELLS.length, bet: 3, did: 3, who: 3 });
    /** The answers to the first bet of a street, by its size, and which sizes people use for it. `street`: 0, the flop. */
    this.answers = new Sums({ street: 3, size: SIZES.length, did: 3, read: 3 });
    this.bets = new Sums({ street: 3, size: SIZES.length, leads: 2, read: 3 });
    /** What the bot thinks of each one at each moment, with each of LISTS; `many`: 1 if he has a thousand hands or more. */
    this.reads = new Sums({ list: LISTS.length, moment: MOMENTS.length, read: 3, many: 2 });
    /** The eleven counts, all together. */
    this.tallies = new Sums({ tally: KINDS });
    /** `seen`: 1 if his cards were. */
    this.cards = new Grid({ who: 2, seen: 2 });
    /**
     * How often the bot could make the smallest bet if it was in the place of one of them, by what he weighs: nobody has bet, and all
     * his rivals would get it.
     */
    this.chances = new Grid({ cell: CELLS.length });
    /** How many hands there are and why some do not count. Those with two reasons are in both. */
    this.reading = { files: 0, hands: 0, skipped: {}, repeated: 0, antes: 0, noChips: 0, otherTables: 0, counted: 0 };
    /** Everything else that was odd, or was left out. */
    this.notes = {};
  }

  #grids() {
    const { real, small, answers, bets, reads, tallies, cards, chances } = this;
    return [...[real, small, answers, bets, reads, tallies].flatMap(({ weighted, times: plain }) => [weighted, plain]), cards, chances];
  }

  /** What there is inside, to send it to another thread. */
  parts() {
    return { sums: this.#grids().map(({ numbers }) => numbers), reading: this.reading, notes: this.notes };
  }

  /** Adds what comes from another one. */
  add({ sums, reading, notes }) {
    this.#grids().forEach((grid, k) => grid.merge(sums[k]));
    join(this.reading, reading);
    join(this.notes, notes);
    return this;
  }
}

// --- The hands of a batch --------------------------------------------------------------------------------------------

/** After these hands the bot begins again with everybody, as if it was another evening. */
const EVENING = 75;
/**
 * What is known of the money of a player: won, in how many hands that is known; the same after the first evening that he
 * completed; and what the bot thought of him the first time that it had 25 hands of him, and at the end of that evening.
 */
const WON = 0, KNOWN = 1, LATER = 2, LATER_KNOWN = 3, AT_25 = 4, AT_75 = 5, MONEY = 6;
/** What the bot thinks of somebody that it has never seen. */
const NOBODY = { bytes: bytesOf(new Array(KINDS).fill(0)) };
NOBODY.strong = strongOf(NOBODY.bytes);
/** What a hand adds to the counts of each of its players. */
const adds = new Int32Array(KINDS * 6);

/** The players of a batch: the eleven counts that the bot has of each one now, and those of all his hands. */
class Memory {
  constructor() {
    this.places = new Map();
    this.players = [];
    this.now = new Int32Array(KINDS * 256);
    this.all = new Int32Array(KINDS * 256);
    this.money = new Float64Array(MONEY * 256);
    this.seen = [];
  }

  /** Where the counts of a player are. */
  placeOf(player) {
    let place = this.places.get(player);
    if (place === undefined) {
      place = this.players.length;
      this.places.set(player, place);
      this.players.push(player);
      this.seen.push(NOBODY);
      if (KINDS * (place + 1) > this.now.length) for (const list of ["now", "all", "money"]) this[list] = longer(this[list], 2 * this[list].length);
      this.money[MONEY * place + AT_25] = this.money[MONEY * place + AT_75] = NaN;
    } else if (this.now[KINDS * place] === EVENING) {
      this.now.fill(0, KINDS * place, KINDS * (place + 1));
      this.seen[place] = NOBODY;
    }
    return place;
  }
}

export class Tally {
  /**
   * For a batch: who everybody is, after the first round, and of which files. `watch` gets, each time that the bot has as many hands
   * of somebody as one of MOMENTS says, `{ moment, seat, bytes, strong }`, that is what it remembers and thinks of him then.
   */
  constructor(players, { level, number }, watch = () => {}) {
    this.players = players;
    this.watch = watch;
    this.level = level;
    this.repeated = new Set(players.repeated[number]);
    this.counts = new Counts();
    this.memory = new Memory();
    this.hands = 0;
    this.file = null;
  }

  /** What there is of the batch, to put it together with the others. It cannot go on after this. */
  result() {
    const { players, all, money } = this.memory, size = players.length;
    return { ...this.counts.parts(), players: Int32Array.from(players), tallies: all.slice(0, KINDS * size), money: money.slice(0, MONEY * size) };
  }

  /**
   * Every hand of the batch, in order, also those that were skipped. Null if it does not count; if it does:
   *   - `again`: the hand played again (replay.mjs).
   *   - `main`: whether it is of the main group.
   *   - `seats`, one per player: `player`, his number; `group`; `weight`; `bytes`, what the bot saw of him before this hand;
   *     `strong`, P; `read`; `both`, if the bot would make the smallest bet to him; and `deep`, -1 if he began the hand
   *     with less than 15 big blinds or more than 150. Null if his name is not one of theirs: then he is not counted.
   *   - `boxes`, one per decision: in which of the forty it is, or -1 if it does not count.
   *   - `cells`, one per decision: in which of the eight it is, if it is an answer to the smallest bet, or -1.
   */
  add(hand) {
    const { reading, notes } = this.counts, place = this.hands++;
    reading.hands++;
    if (hand.file !== this.file) {
      this.file = hand.file;
      reading.files++;
    }
    if (hand.skipped !== null) {
      count(reading.skipped, hand.skipped);
      return null;
    }
    const twice = this.repeated.has(place), players = hand.names.length;
    if (twice) reading.repeated++;
    if (hasAntes(hand)) reading.antes++;
    if (hidesChips(hand)) reading.noChips++;
    if (players < 3 || players > 6) reading.otherTables++;
    if (twice || !canCount(hand)) return null;
    const again = replay(hand, notes);
    if (again.skipped !== null) {
      count(reading.skipped, again.skipped);
      return null;
    }
    reading.counted++;

    const seats = hand.names.map((name, i) => this.#seat(this.players.whoIs(hand, name), hand.stacks[i]));
    const boxes = new Array(again.decisions.length).fill(-1), cells = new Array(again.decisions.length).fill(-1);
    again.decisions.forEach((decision, k) => this.#decision(decision, k, hand, seats, boxes, cells));
    this.#remember(hand, again, seats);
    this.#cards(hand, again);
    return { again, main: this.players.isMain(this.level), seats, boxes, cells };
  }

  #seat(player, stack) {
    const { players, memory, level } = this;
    if (player < 0) {
      count(this.counts.notes, "seats of somebody without a usable name");
      return null;
    }
    const place = memory.placeOf(player), { bytes, strong } = memory.seen[place], read = readOf(strong);
    return {
      player, place, group: players.groupOf(player), weight: players.weightOf(player, level), bytes, strong, read,
      both: read === LIKE_PEOPLE && bytes[5] >= FOLDS_ENOUGH, deep: !(stack >= 15 && stack <= 150) ? -1 : stack <= 75 ? 0 : 1,
    };
  }

  #decision(decision, k, hand, seats, boxes, cells) {
    const { real, small, answers, bets, notes, chances } = this.counts, { who, street, did, raises, first, x } = decision, seat = seats[who];
    if (seat === null) return;
    if (street > 0 && raises === 0) { // each one has this decision once in a street, at most
      const chance = cellOf(street, decision);
      if (chance >= 0 && decision.alive.every((i) => i === who || seats[i]?.both)) chances.add(seat.weight, chance);
    }
    if (seat.deep < 0) {
      count(notes, "decisions with less than 15 big blinds or more than 150");
      return;
    }
    // Whoever had to pay a blind that he had missed did not choose to be there.
    if (street === 0 && hand.late?.includes(who)) {
      count(notes, "decisions before the flop of who paid a late blind");
      return;
    }
    boxes[k] = boxOf(decision);
    real.add(seat, 1, boxes[k], did, seat.read, seat.deep);
    if (street === 0) return;
    if (decision.size !== null) bets.add(seat, 1, street - 1, sizeOf(decision.size), decision.leads ? 1 : 0, seat.read);
    if (raises !== 1) return;
    // It is his answer to the first bet, while nobody has raised: each rival has only one.
    answers.add(seat, 1, street - 1, sizeOf(x), did, seat.read);
    const cell = cellOf(street, first);
    if (cell < 0) return;
    const whom = whomOf(seat);
    if (first.to <= SMALLEST) {
      cells[k] = cell;
      small.add(seat, 1, cell, SMALLEST_BET, did, whom);
    }
    if (x <= 0.25) small.add(seat, 1, cell, UP_TO_QUARTER, did, whom);
    if (x <= 0.36) small.add(seat, 1, cell, UP_TO_THIRD, did, whom);
  }

  /** The hand goes into the memory of everybody, as in memory.rs, and into the money of each one. */
  #remember(hand, { decisions, profit }, seats) {
    const { memory, counts: { reads, tallies, notes } } = this, { now, all, money } = memory;
    adds.fill(0);
    decisions.forEach(({ who, street, did, raises }, k) => {
      const { kind, allIn } = hand.acts[k], at = KINDS * who, folded = did === FOLD ? 1 : 0, raised = did === RAISE ? 1 : 0;
      if (street === 0) {
        if (raised || kind === "call") adds[at + ENTERED] = 1;
        if (raised) adds[at + RAISED] = 1;
        if (raises > 0) {
          adds[at + FACED_RAISE]++;
          adds[at + FOLDED_TO_RAISE] += folded;
          adds[at + RERAISED] += raised;
        }
      } else {
        adds[at + LATER_ACTIONS]++;
        adds[at + LATER_BETS] += raised;
        if (raises > 0) {
          adds[at + FACED_BET]++;
          adds[at + FOLDED_TO_BET] += folded;
        }
      }
      if (raised && allIn) adds[at + JAMMED] = 1;
    });
    if (profit === null) count(notes, "hands where nobody knows who won");
    seats.forEach((seat, i) => {
      if (seat === null) return;
      const { place, player } = seat, from = KINDS * place, purse = MONEY * place;
      adds[KINDS * i + HANDS] = 1;
      for (let tally = 0; tally < KINDS; tally++) {
        const much = adds[KINDS * i + tally];
        if (much === 0) continue;
        now[from + tally] += much;
        all[from + tally] += much;
        tallies.add(seat, much, tally);
      }
      if (profit !== null) {
        const later = !Number.isNaN(money[purse + AT_75]);
        money[purse + WON] += profit[i];
        money[purse + KNOWN]++;
        if (later) {
          money[purse + LATER] += profit[i];
          money[purse + LATER_KNOWN]++;
        }
      }
      const bytes = bytesOf(now, from), strong = strongOf(bytes), moment = MOMENTS.indexOf(now[from]);
      memory.seen[place] = { bytes, strong };
      if (moment < 0) return;
      const many = this.players.handsOf(player, this.level) >= MANY_HANDS ? 1 : 0;
      LISTS.forEach((_, list) => reads.add(seat, 1, list, moment, readOf(list === INVENTED ? strong : strongOf(bytes, list)), many));
      this.watch({ moment, seat, bytes, strong });
      const first = MOMENTS[moment] === 25 ? AT_25 : MOMENTS[moment] === EVENING ? AT_75 : -1;
      if (first >= 0 && Number.isNaN(money[purse + first])) money[purse + first] = strong;
    });
  }

  /** On the river, whether one sees the cards of who bet last and was called, and those of who called and lost. */
  #cards(hand, { decisions, showdown, alive, winners }) {
    if (!showdown) return;
    let bettor = -1;
    for (const { who, street, did } of decisions) if (street === 3 && did === RAISE) bettor = who;
    if (bettor < 0) return;
    const { cards } = this.counts, seen = (i) => (hand.shown[i] === null ? 0 : 1);
    cards.add(1, CALLED, seen(bettor));
    if (winners !== null) for (const i of alive) if (i !== bettor && !winners.includes(i)) cards.add(1, LOST, seen(i));
  }
}

// --- The players, one by one -----------------------------------------------------------------------------------------

/** Of each player, how much he is like each of the ten people (a sum of logarithms), and in how many hands that was looked at. */
export const LIKES = 11;
/**
 * What there is of each player, by folder: the eleven counts, his money, what the bot thought of him, and who he is like.
 * Out of it come the list of players and what can only be known when all their hands have been seen.
 */
export class Ledger {
  constructor({ index, ...rest } = {}) {
    this.index = new Index(index);
    this.folders = [];
    this.tallies = new Int32Array(KINDS * 1024);
    this.money = new Float64Array(MONEY * 1024);
    this.likes = new Float64Array(LIKES * 1024);
    Object.assign(this, rest);
  }

  /** What there is inside, to write it down: `new Ledger(parts)` is the same one. */
  parts() {
    const { index, folders, tallies, money, likes } = this;
    return { index: { ...index }, folders, tallies, money, likes };
  }

  get size() {
    return this.index.size;
  }

  /**
   * The players of a batch, and who they are like if somebody has looked at it. They have to come in order, because of
   * each one some things are only looked at the first time.
   */
  add({ players, tallies, money, likes = null }, { site, level }) {
    let folder = this.folders.findIndex((one) => one.site === site && one.level === level);
    if (folder < 0) folder = this.folders.push({ site, level }) - 1;
    for (let k = 0; k < players.length; k++) this.#join(this.index.add(players[k], folder), tallies, KINDS * k, money, MONEY * k, likes, LIKES * k);
    return this;
  }

  #join(row, tallies, from, money, purse, likes, like) {
    const known = KINDS * (row + 1) <= this.tallies.length && this.tallies[KINDS * row] > 0;
    if (KINDS * (row + 1) > this.tallies.length) {
      this.tallies = longer(this.tallies, 2 * this.tallies.length);
      this.money = longer(this.money, 2 * this.money.length);
      this.likes = longer(this.likes, 2 * this.likes.length);
    }
    const mine = this.money.subarray(MONEY * row, MONEY * (row + 1));
    if (!known) mine[AT_25] = mine[AT_75] = NaN;
    for (let k = 0; k < KINDS; k++) this.tallies[KINDS * row + k] += tallies[from + k];
    if (likes !== null) for (let k = 0; k < LIKES; k++) this.likes[LIKES * row + k] += likes[like + k];
    mine[WON] += money[purse + WON];
    mine[KNOWN] += money[purse + KNOWN];
    if (Number.isNaN(mine[AT_25])) mine[AT_25] = money[purse + AT_25];
    // Once that he has completed an evening, everything that comes is later.
    const later = Number.isNaN(mine[AT_75]) ? LATER : WON;
    if (later === LATER) mine[AT_75] = money[purse + AT_75];
    mine[LATER] += money[purse + later];
    mine[LATER_KNOWN] += money[purse + later + 1];
  }

  /** The same with a single row for each player, only with the folders of the main group. */
  joined(players) {
    const all = new Ledger(), here = this.folders.map(({ level }) => players.isMain(level));
    for (let row = 0; row < this.size; row++) {
      if (here[this.index.two[row]]) all.#join(all.index.add(this.index.one[row], 0), this.tallies, KINDS * row, this.money, MONEY * row, this.likes, LIKES * row);
    }
    return all;
  }

  /**
   * Each row, with a number that stands for the name. `at25` and `at75` are P, or null if he never had that many hands in a
   * row. `looked`: in how many hands the ten people were there; then, `like` is how much he is like each one.
   */
  *rows(players) {
    const { index, folders, tallies, money, likes } = this, orNull = (strong) => (Number.isNaN(strong) ? null : strong);
    for (let row = 0; row < index.size; row++) {
      const player = index.one[row], [won, known, later, laterKnown, at25, at75] = money.subarray(MONEY * row, MONEY * (row + 1));
      const like = [...likes.subarray(LIKES * row, LIKES * (row + 1))], looked = like.pop();
      yield {
        who: players.codeOf(player), group: players.groupOf(player), ...folders[index.two[row]], hands: tallies[KINDS * row],
        tally: Object.fromEntries(TALLIES.map((name, k) => [name, tallies[KINDS * row + k]])),
        at25: orNull(at25), at75: orNull(at75), won, known, later, laterKnown, looked, like: looked > 0 ? like : null,
      };
    }
  }

  /**
   * How much players differ in how often they do something, out of the times that they can (two of TALLIES), without what is only
   * chance: how many points they are from the mean. Only those that could at least `least` times count, each one the same.
   */
  spread(done, could, least) {
    const [yes, all] = [done, could].map((name) => TALLIES.indexOf(name)), some = [];
    for (let at = 0; at < KINDS * this.size; at += KINDS) {
      if (this.tallies[at + all] >= least) some.push([this.tallies[at + yes], this.tallies[at + all]]);
    }
    if (some.length === 0) return { least, players: 0, mean: null, spread: null };
    const mean = some.reduce((sum, [did]) => sum + did, 0) / some.reduce((sum, [, times]) => sum + times, 0);
    let apart = 0;
    for (const [did, times] of some) {
      const usual = (did + 1) / (times + 2);
      apart += (did / times - mean) ** 2 - (usual * (1 - usual)) / times;
    }
    return { least, players: some.length, mean: 100 * mean, spread: 100 * Math.sqrt(Math.max(0, apart / some.length)) };
  }

  /** How many players the bot takes for each thing with the first 25 hands in a row that it sees of them. Each one counts once. */
  readAt25(players) {
    const grid = new Grid({ read: 3, group: GROUPS });
    for (let row = 0; row < this.size; row++) {
      const strong = this.money[MONEY * row + AT_25];
      if (!Number.isNaN(strong)) grid.add(1, readOf(strong), players.groupOf(this.index.one[row]));
    }
    return grid;
  }

  /**
   * Whether those that the bot takes for strong win more: of who has many hands, by what it thought of him in his first
   * evening, what he won in all that came after. `what`: 0, big blinds won, and 1, in how many hands, both by what his
   * hands weigh; 2, how many players.
   */
  moneyLater(players, least = MANY_HANDS) {
    const grid = new Grid({ what: 3, read: 3, group: GROUPS });
    for (let row = 0; row < this.size; row++) {
      const [, , later, known, , strong] = this.money.subarray(MONEY * row, MONEY * (row + 1)), hands = this.tallies[KINDS * row];
      if (hands < least || Number.isNaN(strong) || known === 0) continue;
      const weight = weightFor(hands), read = readOf(strong), group = players.groupOf(this.index.one[row]);
      [weight * later, weight * known, 1].forEach((much, what) => grid.add(much, what, read, group));
    }
    return grid;
  }

  /**
   * Four kinds of people to make new rows with, only out of the players to adjust: who enters in less than a quarter of the
   * hands (0 and 1) or in more (2 and 3), and who raises less than half of those (0 and 2) or more (1 and 3). `what`: the
   * eleven counts, by what his hands weigh, and at the end how many players there are.
   */
  styles(players) {
    const grid = new Grid({ style: 4, what: KINDS + 1 });
    for (let row = 0; row < this.size; row++) {
      if (players.groupOf(this.index.one[row]) % 2 === 1) continue;
      const mine = this.tallies.subarray(KINDS * row, KINDS * (row + 1)), weight = weightFor(mine[HANDS]);
      const style = (4 * mine[ENTERED] < mine[HANDS] ? 0 : 2) + (mine[RAISED] > 0 && 2 * mine[RAISED] >= mine[ENTERED] ? 1 : 0);
      mine.forEach((much, k) => grid.add(weight * much, style, k));
      grid.add(1, style, KINDS);
    }
    return grid;
  }
}
