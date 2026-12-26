// The answers to the smallest bet, one by one: those of the players to whom the bot would make it. With them it can be seen what
// the bet would be worth without some of those who bet, or in the places where people meet the bot, without going back to the hands.
import { SITES } from "./phh.mjs";
import { GROUPS, longer } from "./players.mjs";
import { FOLD, RAISE } from "./replay.mjs";
import { CELLS } from "./tally.mjs";

// Of each answer: the site; the box; the number of who bets; the group of who answers and what he weighs; what he does; how often
// the nine together would fold there, and how often they would raise; whether he has the lead; and his chips, as in tally.mjs.
const EACH = 10, CELL = 1, BETTOR = 2, GROUP = 3, WEIGHT = 4, DID = 5, FOLDS = 6, RAISES = 7, LEADS = 8, DEEP = 9;

export class Answers {
  constructor() {
    this.numbers = new Float32Array(64 * EACH);
    this.size = 0;
  }

  add({ site, cell, bettor, seat, did, folds, raises, leads }) {
    if (this.size === this.numbers.length) this.numbers = longer(this.numbers, 2 * this.size);
    this.numbers.set([SITES.indexOf(site), cell, bettor, seat.group, seat.weight, did, folds, raises, leads ? 1 : 0, seat.deep], this.size);
    this.size += EACH;
  }

  result() {
    return this.numbers.slice(0, this.size);
  }
}

/** Calls `see` with each answer: the box, who bets, what it weighs, whether who answers has the lead, his chips, and where it is. */
function each(rows, see) {
  for (let at = 0; at < rows.length; at += EACH) {
    see(rows[at + CELL], rows[at + BETTOR], rows[at + WEIGHT], rows[at + LEADS] === 1, rows[at + DEEP], at);
  }
}

/** Them all in the eight boxes, as answers.mjs takes them. `weigh(box, who bets, lead, chips)` says how much each one counts for. */
export function inCells(rows, weigh = () => 1) {
  const sums = () => new Float64Array(GROUPS);
  const cells = CELLS.map(() => ({ n: 0, whole: sums(), folds: sums(), raises: sums(), said: { folds: sums(), raises: sums() } }));
  each(rows, (c, bettor, weight, leads, deep, at) => {
    const much = weight * weigh(c, bettor, leads, deep), cell = cells[c], group = rows[at + GROUP];
    if (much === 0) return;
    cell.n++;
    cell.whole[group] += much;
    if (rows[at + DID] === FOLD) cell.folds[group] += much;
    if (rows[at + DID] === RAISE) cell.raises[group] += much;
    cell.said.folds[group] += much * rows[at + FOLDS];
    cell.said.raises[group] += much * rows[at + RAISES];
  });
  return cells;
}

/**
 * Who makes these bets, from who makes the most to who makes the fewest: `[number, what their answers weigh]`. Those without a name
 * are not here.
 */
export function bettorsOf(rows) {
  const all = new Map();
  each(rows, (_, bettor, weight) => { if (bettor >= 0) all.set(bettor, (all.get(bettor) ?? 0) + weight); });
  return [...all].sort((a, b) => b[1] - a[1] || a[0] - b[0]);
}

/** In each box, how often who answers has the lead. Null if there are no answers. */
export function leadsOf(rows) {
  const all = CELLS.map(() => 0), leading = CELLS.map(() => 0);
  each(rows, (c, _, weight, leads) => {
    all[c] += weight;
    if (leads) leading[c] += weight;
  });
  return all.map((weight, c) => (weight > 0 ? leading[c] / weight : null));
}
