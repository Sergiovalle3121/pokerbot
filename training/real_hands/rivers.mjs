// The last street between two, player by player. With these rows the seven numbers of the plan (its annex E) can be worked
// out for any mixture of people without going back to the hands, and it can be asked which mixture explains them best.
import { NINE_TOGETHER, ROWS, TEN } from "./people.mjs";
import { SITES } from "./phh.mjs";
import { GROUPS } from "./players.mjs";
import { FOLD, RAISE } from "./replay.mjs";
import { BOXES } from "./tally.mjs";

/** The seven numbers: how often he folds to the first bet, how often he bets when it is free, and how many of the bets are bluffs. */
export const SEVEN = [
  "se retira ante una apuesta chica", "se retira ante una media", "se retira ante una grande", "apuesta si es gratis, llevando",
  "apuesta si es gratis, sin llevar", "faroles si apuesta menos de 0.9 botes", "faroles si apuesta 0.9 o más",
];
/** The first ones are about what is done, and the last two, about the cards. */
export const OF_WHAT_IS_DONE = 5;
const PLACES = [
  "river ante chica, uno", "river ante media, uno", "river ante grande, uno", "river gratis, lleva, uno", "river gratis, no lleva, uno",
];
const NUMBER = BOXES.map((name) => PLACES.indexOf(name));
/** In which of the seven numbers a decision is, by its box; -1 if it is in none. */
export const numberOf = (box) => NUMBER[box];
/** Whether what was done is what that number counts. */
export const isYes = (number, did) => did === (number < 3 ? FOLD : RAISE);

/** The cards that are seen at the end, by the last thing that he did: he made the first bet and was called, or he called it. */
export const SHOWN = ["apuesta menos de 0.9 botes", "apuesta 0.9 o más", "paga menos de 0.9 botes", "paga 0.9 o más"];
/** What those cards beat of all the others. */
export const STRENGTHS = ["menos de 0.50", "de 0.50 a 0.75", "de 0.75 a 0.90", "0.90 o más"];

// Each row is some numbers one after another: how many they are; the site; the group of the player; what he weighs; his
// decisions; which of SHOWN he is in, or -1; which of STRENGTHS, or -1; and, for each of the ten people, the logarithm of
// how much more likely it makes his cards than nobody in particular. Then come his decisions: the box, what he did, if it
// is a big bet, how often each of the ten and the nine together would fold, how often they would bet or raise, and how
// likely each of the ten makes it. And if he is in SHOWN, how often each of them would have cards of each strength.
const PEOPLE = TEN.length, ALL = PEOPLE + 1, HEAD = 7 + PEOPLE, EACH = 3 + 2 * ALL + PEOPLE, ENDS = STRENGTHS.length;
const TOGETHER = [...TEN.keys(), NINE_TOGETHER];

export class Rows {
  constructor() {
    this.numbers = new Float32Array(4096);
    this.size = 0;
  }

  #put(value) {
    this.numbers[this.size++] = value;
  }

  /**
   * A player on the last street: his seat, the numbers of his decisions, what the people say of them (`People.follow`) and
   * of his cards (`People.atShowdown`, or null), and in which of SHOWN he is, or -1.
   */
  add({ site, seat, mine, said, end, shown }) {
    const from = this.size, most = from + HEAD + EACH * mine.length + ALL * ENDS;
    if (most > this.numbers.length) {
      const more = new Float32Array(2 * most);
      more.set(this.numbers);
      this.numbers = more;
    }
    this.#put(0);
    this.#put(SITES.indexOf(site));
    this.#put(seat.group);
    this.#put(seat.weight);
    this.#put(mine.length);
    this.#put(shown);
    this.#put(shown < 0 ? -1 : end.group);
    for (let k = 0; k < PEOPLE; k++) this.#put(end === null ? 0 : end.ln[k]);
    for (const i of mine) {
      this.#put(said.box[i]);
      this.#put(said.did[i]);
      this.#put(said.big[i]);
      for (const r of TOGETHER) this.#put(said.q[3 * (ROWS * i + r)]);
      for (const r of TOGETHER) this.#put(said.q[3 * (ROWS * i + r) + 2]);
      for (let k = 0; k < PEOPLE; k++) this.#put(said.like[ROWS * i + k]);
    }
    if (shown >= 0) for (const r of TOGETHER) for (let g = 0; g < ENDS; g++) this.#put(end.groups[ENDS * r + g]);
    this.numbers[from] = this.size - from;
  }

  result() {
    return this.numbers.slice(0, this.size);
  }
}

/** What some people together would do: each one counts for its `v`. Their numbers are in `rows`, one every `step`. */
function mixed(rows, at, step, v) {
  let sum = 0, all = 0;
  for (let k = 0; k < PEOPLE; k++) {
    sum += v[k] * rows[at + step * k];
    all += v[k];
  }
  return sum / all;
}

/** Some of the ten, each one with its weight and the others with none. */
export function only(some, weights = some.map(() => 1 / some.length)) {
  const start = new Float64Array(PEOPLE);
  some.forEach((k, i) => { start[k] = weights[i]; });
  return start;
}

/**
 * The seven numbers, by group of players: what was done and what the ten would do together, if each one counts for `start`
 * when the street begins and then for how likely it makes what the player does. Without `start`, what the nine would do,
 * that count for the whole hand. The bluffs are only counted in the sites of `bluffs` (by their place in SITES), and what
 * whoever calls has, in those of `losers`: there the cards are seen, also those that lose.
 *
 * `times` has how many there are among the players to adjust with and among those to test with; `whole`, their weight;
 * `done` and `said`, what is a yes, as it was and as it was foreseen. `cards` has the same of the cards that were shown.
 */
export function sevenOf(rows, start, { bluffs, losers }) {
  const list = () => SEVEN.map(() => new Float64Array(GROUPS)), table = () => SHOWN.map(() => new Float64Array(ENDS));
  const times = SEVEN.map(() => [0, 0]), whole = list(), done = list(), said = list(), v = new Float64Array(PEOPLE);
  const cards = { times: SHOWN.map(() => 0), done: table(), said: table() };
  for (let at = 0; at < rows.length; at += rows[at]) {
    const site = rows[at + 1], group = rows[at + 2], weight = rows[at + 3], decisions = rows[at + 4], shown = rows[at + 5], strength = rows[at + 6];
    const count = (number, yes, foreseen) => {
      times[number][group % 2]++;
      whole[number][group] += weight;
      if (yes) done[number][group] += weight;
      said[number][group] += weight * foreseen;
    };
    if (start) v.set(start);
    let here = at + HEAD;
    for (let i = 0; i < decisions; i++, here += EACH) {
      const number = NUMBER[rows[here]], from = here + 3 + (number < 3 ? 0 : ALL);
      if (number >= 0) count(number, isYes(number, rows[here + 1]), start ? mixed(rows, from, 1, v) : rows[from + PEOPLE]);
      for (let k = 0; k < PEOPLE; k++) v[k] *= rows[here + 3 + 2 * ALL + k];
    }
    if (shown < 0) continue;
    const having = (g) => (start ? mixed(rows, here + g, ENDS, v) : rows[here + ENDS * PEOPLE + g]);
    if (shown < 2 && bluffs.has(site)) count(OF_WHAT_IS_DONE + shown, strength === 0, having(0));
    if (!(shown < 2 ? bluffs : losers).has(site)) continue;
    cards.times[shown]++;
    cards.done[shown][strength] += weight;
    for (let g = 0; g < ENDS; g++) cards.said[shown][g] += weight * having(g);
  }
  return { times, whole, done, said, cards };
}

/**
 * How much of each of these people there is among those who play: the weights that make what they did on the last street,
 * and the cards that they had, most likely. Only with the players to adjust with, those of the even groups.
 */
export function weightsOf(rows, some, rounds = 200) {
  const likes = [], weights = [];
  for (let at = 0; at < rows.length; at += rows[at]) {
    if (rows[at + 2] % 2 === 1) continue;
    const mine = some.map((k) => {
      let ln = rows[at + 7 + k];
      for (let i = 0; i < rows[at + 4]; i++) ln += Math.log(rows[at + HEAD + EACH * i + 3 + 2 * ALL + k]);
      return ln;
    }), most = Math.max(...mine);
    for (const ln of mine) likes.push(Math.exp(ln - most)); // only their proportion counts
    weights.push(rows[at + 3]);
  }
  const total = weights.reduce((a, b) => a + b, 0);
  let shares = some.map(() => 1 / some.length);
  if (total === 0) return shares;
  for (let round = 0; round < rounds; round++) {
    const next = some.map(() => 0);
    weights.forEach((weight, i) => {
      let all = 0;
      for (let k = 0; k < some.length; k++) all += shares[k] * likes[some.length * i + k];
      for (let k = 0; k < some.length; k++) next[k] += (weight * shares[k] * likes[some.length * i + k]) / all;
    });
    shares = next.map((sum) => sum / total);
  }
  return shares;
}
