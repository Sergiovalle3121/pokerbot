// The fit: K classes of people, each one a table of what it does in each situation with each kind of hand, by maximum
// likelihood (EM). The cards that nobody saw are shared out among those that he could have, by what the same table says
// of everything that he did in that hand.
//
//   pass(store, classes, share)       one turn: how likely each class makes each player, and what each class did
//   tablesFrom(counts)                from what each class did to the classes
//   fit(store, K, options)            a whole fit
//   fitAll({ store, jobs, folder })   many of them, one in each thread, that are written down as they end
//   choose(fits, store)               how many classes, by how likely they make other players
//   comparisonOf(one, other)          whether they are people or only pieces: the same classes in the two halves
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { isMainThread, workerData } from "node:worker_threads";
import { serve, shareOut } from "../zip.mjs";
import {
  ALL_SIZES, BOX, CELLS, KINDS, KINDS_AFTER, kindBefore, OUTS, PAID_ONLY, partOf, partsOf, SITS, SITS_BEFORE, SIZES,
    sizesAt, STREET, TYPES,
  whatOf, WHATS,
} from "./model.mjs";
import { readLists, writeLists } from "./store.mjs";
import { dice } from "./world.mjs";

/**
 * What is asked of a fit in the plan: how many decisions a step is worth, how steep the first table is, turns and
 * starts.
 */
export const KAPPA = 20, TILT = 12, TURNS = 20, STARTS = 5, MOST_CLASSES = 6;
const FIRST_TURNS = 12, STILL = 1e-5, TINY = 1e-7, NOTHING = 1e-4;
// Inside a turn there is one more thing that is done: whoever paid without being able to raise.
const DID = OUTS + 1, ALL = SITS * DID * KINDS, STREETS = 4;
const WAYS = new Float64Array(KINDS);
for (const kind of kindBefore) WAYS[kind]++;
const PAIRS = kindBefore.length;

// --- A turn ----------------------------------------------------------------------------------------------------------
/** How often a class does each thing in each situation, with the kinds of hands one after another. */
function spread({ table, sizes }) {
  const all = new Float64Array(ALL);
  for (let sit = 0; sit < SITS; sit++) {
    for (let kind = 0; kind < KINDS; kind++) {
      const at = (sit * KINDS + kind) * WHATS, from = sizesAt(sit, kind),
        put = (out, x) => { all[(sit * DID + out) * KINDS + kind] = Math.max(TINY, x); };
      put(0, table[at]);
      put(1, table[at + 1]);
      for (let k = 0; k < SIZES; k++) put(2 + k, table[at + 2] * sizes[from + k]);
      put(PAID_ONLY, table[at + 1] + table[at + 2]);
    }
  }
  return all;
}

/**
 * What was done, by situation, kind of hand and thing done, as a class is written: `{ table, sizes }`, but in
 * decisions.
 */
function gathered(did, { table }) {
  const counts = { table: new Float64Array(CELLS * WHATS), sizes: new Float64Array(ALL_SIZES) };
  for (let sit = 0; sit < SITS; sit++) {
    for (let kind = 0; kind < KINDS; kind++) {
      const at = (sit * KINDS + kind) * WHATS, from = sizesAt(sit, kind),
        of = (out) => did[(sit * DID + out) * KINDS + kind];
      for (let out = 0; out < OUTS; out++) counts.table[at + whatOf(out)] += of(out);
      for (let k = 0; k < SIZES; k++) counts.sizes[from + k] += of(2 + k);
      // Whoever could only pay would have raised as often as the table says. Of the size that he would have chosen
      // nothing is known.
      const raises = table[at + 2] / Math.max(TINY, table[at + 1] + table[at + 2]);
      counts.table[at + 1] += of(PAID_ONLY) * (1 - raises);
      counts.table[at + 2] += of(PAID_ONLY) * raises;
    }
  }
  return counts;
}

/**
 * One turn over all the hands. `share`, players x classes, says how much of each player is of each class. Gives `ln`,
 * players x classes: the logarithm of how likely each class makes everything that each player did; and `counts`, one
 * for each class. With `blind`, as if nobody had ever shown his cards.
 */
export function pass(store, classes, share, { blind = false } = {}) {
  const K = classes.length, does = classes.map(spread), did = classes.map(() => new Float64Array(ALL)),
    ln = new Float64Array(store.size * K);
  const { lineFrom, lineSit, lineOut, timesWho, timesLine, times } = store, weight = new Float64Array(KINDS);
  // Whoever did not see a flop: each line once.
  const lines = lineFrom.length - 1, often = new Float64Array(lines * K);
  for (let k = 0; k < times.length; k++) for (let c = 0; c < K; c++)
    often[timesLine[k] * K + c] += times[k] * share[timesWho[k] * K + c];
  const likely = new Float64Array(lines * K);
  for (let line = 0; line < lines; line++) {
    for (let c = 0; c < K; c++) {
      const T = does[c], N = did[c];
      let all = 0;
      for (let kind = 0; kind < KINDS; kind++) {
        let x = WAYS[kind];
        for (let a = lineFrom[line]; a < lineFrom[line + 1]; a++)
          x *= T[(lineSit[a] * DID + lineOut[a]) * KINDS + kind];
        weight[kind] = x;
        all += x;
      }
      likely[line * K + c] = Math.log(all / PAIRS);
      const part = often[line * K + c] / all;
      if (part === 0) continue;
      for (let a = lineFrom[line]; a < lineFrom[line + 1]; a++) {
        const at = (lineSit[a] * DID + lineOut[a]) * KINDS;
        for (let kind = 0; kind < KINDS; kind++) N[at + kind] += weight[kind] * part;
      }
    }
  }
  for (let k = 0; k < times.length; k++) for (let c = 0; c < K; c++)
    ln[timesWho[k] * K + c] += times[k] * likely[timesLine[k] * K + c];

  // The others: the groups of hands that each one could have.
  const { rowWho, rowHand, rowFrom, rowTo, rowWays, rowActs, handFrom, handTo, handWays, sit, out, kinds,
    count } = store;
  const factors = Array.from({ length: STREETS }, () => new Float64Array(KINDS)),
    sums = Array.from({ length: STREETS }, () => new Float64Array(KINDS));
  const [F0, F1, F2, F3] = factors, spoke = new Uint8Array(STREETS), w = new Float64Array(PAIRS);
  for (let row = 0; row < rowWho.length; row++) {
    const player = rowWho[row] * K, hand = rowHand[row], a0 = rowActs[row], a1 = rowActs[row + 1];
    const from = blind ? handFrom[hand] : rowFrom[row], to = blind ? handTo[hand] : rowTo[row],
      ways = blind ? handWays[hand] : rowWays[row];
    for (let c = 0; c < K; c++) {
      const T = does[c];
      for (const factor of factors) factor.fill(1);
      spoke.fill(0);
      for (let a = a0; a < a1; a++) {
        const factor = factors[STREET[sit[a]]], at = (sit[a] * DID + out[a]) * KINDS;
        spoke[STREET[sit[a]]] = 1;
        for (let kind = 0; kind < KINDS; kind++) factor[kind] *= T[at + kind];
      }
      let all = 0;
      for (let g = from, k = 4 * from; g < to; g++, k += 4) {
        const x = count[g] * F0[kinds[k]] * F1[kinds[k + 1]] * F2[kinds[k + 2]] * F3[kinds[k + 3]];
        w[g - from] = x;
        all += x;
      }
      ln[player + c] += Math.log(all / ways);
      const part = share[player + c] / all;
      if (share[player + c] < NOTHING) continue;
      for (let s = 0; s < STREETS; s++) {
        if (spoke[s] === 0) continue;
        const sum = sums[s];
        sum.fill(0);
        for (let g = from, k = 4 * from + s; g < to; g++, k += 4) sum[kinds[k]] += w[g - from];
      }
      const N = did[c];
      for (let a = a0; a < a1; a++) {
        const sum = sums[STREET[sit[a]]], at = (sit[a] * DID + out[a]) * KINDS;
        for (let kind = 0; kind < KINDS; kind++) N[at + kind] += sum[kind] * part;
      }
    }
  }
  return { ln, counts: did.map((list, c) => gathered(list, classes[c])) };
}

// --- From what they did to the tables --------------------------------------------------------------------------------
// A table is made in steps: the box of annex B, the box and the part of strength, the box and the kind of hand, and the
// situation and the kind of hand. What is not known in a step is what there was in the one before, moved as everybody
// moves.
const cellsBy = (key) => Int32Array.from({ length: CELLS }, (_, cell) => key((cell / KINDS) | 0, cell % KINDS));
const BOXES = 40, PARTS = 10, IN_BOX = cellsBy((sit) => BOX[sit]),
  IN_PART = cellsBy((sit, kind) => BOX[sit] * PARTS + partOf(kind));
const IN_KIND = cellsBy((sit, kind) => BOX[sit] * KINDS + kind), IN_SIT = cellsBy((sit) => sit);
const IS_KIND = cellsBy((sit, kind) => (kind < (sit < SITS_BEFORE ? KINDS : KINDS_AFTER) ? 1 : 0));
const LITTLE = 1e-3, EVERYBODYS = 5; // what the first step of everybody is worth, in decisions

/** Adds up the three things that are done, by some key of each cell. */
function summed(list, key, size) {
  const all = new Float64Array(size * WHATS);
  for (let cell = 0; cell < CELLS; cell++) for (let j = 0; j < WHATS; j++)
    all[WHATS * key[cell] + j] += list[WHATS * cell + j];
  return all;
}
const timesIn = (list, at) => list[WHATS * at] + list[WHATS * at + 1] + list[WHATS * at + 2];
const shareIn = (list, at, j, times = timesIn(list, at)) => (times > 0 ? list[WHATS * at + j] / times : 0);

/**
 * Leaves in `into[at]` what there was in the step before, `own[from]`, moved as everybody moves from `before[from]` to
 * `now[at]`.
 */
function move(own, before, from, now, into, at) {
  let all = 0;
  for (let j = 0; j < WHATS; j++) {
    const moved = (shareIn(now, at, j) + LITTLE) / (shareIn(before, from, j) + LITTLE);
    all += into[WHATS * at + j] = own[WHATS * from + j] * moved + 1e-9;
  }
  for (let j = 0; j < WHATS; j++) into[WHATS * at + j] /= all;
}
/** Puts what was done on top of what was thought, that is worth `kappa` decisions. */
function blend(into, at, did, kappa) {
  const times = timesIn(did, at);
  for (let j = 0; j < WHATS; j++)
    into[WHATS * at + j] = (did[WHATS * at + j] + kappa * into[WHATS * at + j]) / (times + kappa);
}

/**
 * The nearest table where, inside each type of hand, a better one never folds more: the neighbours that go backwards
 * are put together.
 */
export function neverFoldsMore(table, sit, did) {
  for (let type = 0; type < TYPES; type++) {
    const blocks = [];
    for (let part = 0; part < partsOf(sit); part++) {
      const cell = sit * KINDS + TYPES * part + type, w = timesIn(did, cell) + 1;
      blocks.push({ sum: table[WHATS * cell] * w, w, n: 1 });
      for (let k = blocks.length - 1; k > 0 && blocks[k].sum * blocks[k - 1].w > blocks[k - 1].sum * blocks[k].w; k--) {
        const { sum, w: more, n } = blocks.pop();
        blocks[k - 1].sum += sum;
        blocks[k - 1].w += more;
        blocks[k - 1].n += n;
      }
    }
    let part = 0;
    for (const { sum, w, n } of blocks) {
      if (n === 1) {
        part++;
        continue;
      }
      for (const end = part + n; part < end; part++) {
        const at = WHATS * (sit * KINDS + TYPES * part + type), rest = table[at + 1] + table[at + 2],
          more = rest > 0 ? (1 - sum / w) / rest : 0;
        table[at] = sum / w;
        table[at + 1] *= more;
        table[at + 2] *= more;
      }
    }
  }
}

/**
 * The classes, from what each one did. Each one also says in `before` what the table would be without the last step.
 */
export function tablesFrom(counts, { kappa = KAPPA, shape = true } = {}) {
  const pool = new Float64Array(CELLS * WHATS), poolSizes = new Float64Array(ALL_SIZES),
    base = new Float64Array(CELLS * WHATS);
  for (const { table, sizes } of counts) {
    for (let k = 0; k < pool.length; k++) pool[k] += table[k];
    for (let k = 0; k < poolSizes.length; k++) poolSizes[k] += sizes[k];
  }
  // Everybody: each kind of hand in its box, and then in its situation, moved as the whole situation is.
  const allBox = summed(pool, IN_BOX, BOXES), allKind = summed(pool, IN_KIND, BOXES * KINDS),
    allSit = summed(pool, IN_SIT, SITS), first = new Float64Array(CELLS * WHATS);
  const mixed = (list, at, j, prior, k) => (list[WHATS * at + j] + k * prior) / (timesIn(list, at) + k);
  for (let cell = 0; cell < CELLS; cell++) {
    let all = 0;
    for (let j = 0; j < WHATS; j++) {
      const inBox = mixed(allBox, IN_BOX[cell], j, 1 / WHATS, LITTLE),
        inKind = mixed(allKind, IN_KIND[cell], j, inBox, EVERYBODYS);
      all += first[WHATS * cell + j] = (inKind * mixed(allSit, IN_SIT[cell], j, inBox, kappa)) / inBox + 1e-12;
    }
    for (let j = 0; j < WHATS; j++)
      base[WHATS * cell + j] = mixed(pool, cell, j, (first[WHATS * cell + j] /= all), kappa);
  }
  const heavy = base.map((x, k) => x * (timesIn(pool, (k / WHATS) | 0) + 0.01));
  const basePart = summed(heavy, IN_PART, BOXES * PARTS), baseKind = summed(heavy, IN_KIND, BOXES * KINDS);

  return counts.map(({ table: did, sizes: bets }) => {
    let table = base.slice(), before = first.slice();
    if (counts.length > 1) {
      const [inBox, inPart, inKind] = [[IN_BOX, BOXES], [IN_PART, BOXES * PARTS],
        [IN_KIND, BOXES * KINDS]].map(([key, size]) => summed(did, key, size));
      const [byBox, byPart, byKind] = [inBox, inPart, inKind].map(({ length }) => new Float64Array(length)),
        ready = [new Set(), new Set()];
      for (let box = 0; box < BOXES; box++) for (let j = 0; j < WHATS; j++)
        byBox[WHATS * box + j] = mixed(inBox, box, j, mixed(allBox, box, j, 1 / WHATS, LITTLE), kappa);
      for (let cell = 0; cell < CELLS; cell++) {
        if (!IS_KIND[cell]) continue;
        const box = IN_BOX[cell], part = IN_PART[cell], kind = IN_KIND[cell];
        if (!ready[0].has(part)) {
          ready[0].add(part);
          move(byBox, allBox, box, basePart, byPart, part);
          blend(byPart, part, inPart, kappa);
        }
        if (!ready[1].has(kind)) {
          ready[1].add(kind);
          move(byPart, basePart, part, baseKind, byKind, kind);
          blend(byKind, kind, inKind, kappa);
        }
        move(byKind, baseKind, kind, base, before, cell);
        for (let j = 0; j < WHATS; j++) table[WHATS * cell + j] = before[WHATS * cell + j];
        blend(table, cell, did, kappa);
      }
    }
    for (let cell = 0; cell < CELLS; cell++) if (!IS_KIND[cell]) for (const list of [table, before])
      list.fill(1 / WHATS, WHATS * cell, WHATS * cell + WHATS);
    if (shape) for (let sit = 0; sit < SITS; sit++) for (const list of [table, before]) neverFoldsMore(list, sit, did);
    const sizes = new Float64Array(ALL_SIZES);
    for (let from = 0; from < ALL_SIZES; from += SIZES) {
      const times = sum(bets.subarray(from, from + SIZES)), all = sum(poolSizes.subarray(from, from + SIZES));
      for (let k = from; k < from + SIZES; k++)
        sizes[k] = (bets[k] + (kappa * (poolSizes[k] + 0.5)) / (all + SIZES / 2)) / (times + kappa);
    }
    return { table, sizes, before };
  });
}
const sum = (list) => {
  let all = 0;
  for (const x of list) all += x;
  return all;
};

// --- Where it starts -------------------------------------------------------------------------------------------------
/** Goes over every decision of a store: `each(player, sit, out, times)`. */
export function eachDecision(store, each) {
  const { timesWho, timesLine, times, lineFrom, lineSit, lineOut, rowWho, rowActs, sit, out } = store;
  for (let k = 0; k < times.length; k++) {
    for (let a = lineFrom[timesLine[k]]; a < lineFrom[timesLine[k] + 1]; a++)
      each(timesWho[k], lineSit[a], lineOut[a], times[k]);
  }
  for (let row = 0; row < rowWho.length; row++) for (let a = rowActs[row]; a < rowActs[row + 1]; a++)
    each(rowWho[row], sit[a], out[a], 1);
}
/** How many hands each player has. */
export function handsOf(store) {
  const hands = new Float64Array(store.size);
  store.timesWho.forEach((player, k) => { hands[player] += store.times[k]; });
  for (const player of store.rowWho) hands[player]++;
  return hands;
}

export const HABITS = 5;
/**
 * What can be counted of each player without his cards, HABITS pairs of `could, did`: he enters when nobody has raised,
 * raises then, pays a raise, folds to a bet after the flop, and bets when it is free.
 */
export function habitsOf(store) {
  const habits = new Float64Array(store.size * 2 * HABITS);
  eachDecision(store, (player, sit, out, times) => {
    const box = BOX[sit], what = whatOf(out), add = (k, did) => {
      habits[2 * (HABITS * player + k)] += times;
      if (did) habits[2 * (HABITS * player + k) + 1] += times;
    };
    if (box === 0) {
      add(0, what > 0);
      add(1, what > 1);
    } else if (box === 1) add(2, what > 0);
    else if (box >= 16) add(3, what === 0);
    else if (box >= 4) add(4, what > 1);
  });
  return habits;
}

const ENOUGH = 30, WIDE = 0.6;
/**
 * How much of each player is of each class at the beginning: those with enough hands, by who is like them (k-means);
 * the others, of all.
 */
export function startOf(store, K, seed) {
  const { size } = store, habits = habitsOf(store), hands = handsOf(store), random = dice(seed),
    X = new Float64Array(size * HABITS), who = [];
  const share = new Float64Array(size * K).fill(1 / K);
  for (let k = 0; k < HABITS; k++) {
    let could = 0, did = 0, squares = 0, n = 0;
    for (let p = 0; p < size; p++) {
      could += habits[2 * (HABITS * p + k)];
      did += habits[2 * (HABITS * p + k) + 1];
    }
    const mean = did / Math.max(1, could);
    for (let p = 0; p < size; p++) {
      const times = habits[2 * (HABITS * p + k)],
        x = X[HABITS * p + k] = (habits[2 * (HABITS * p + k) + 1] + 5 * mean) / (times + 5) - mean;
      if (times <= 20) continue;
      squares += x * x;
      n++;
    }
    const wide = Math.sqrt(squares / Math.max(1, n)) || 1;
    for (let p = 0; p < size; p++) X[HABITS * p + k] /= wide;
  }
  for (let p = 0; p < size; p++) if (hands[p] >= ENOUGH) who.push(p);
  if (who.length < K) { // too few to look for who is like whom
    for (let p = 0; p < size; p++) {
      const some = Float64Array.from({ length: K }, random), all = sum(some);
      share.set(some.map((x) => x / all), p * K);
    }
    return share;
  }
  const row = (p) => Array.from(X.subarray(HABITS * p, HABITS * p + HABITS)),
    means = [row(who[Math.floor(random() * who.length)])];
  const far = (p, mean) => mean.reduce((all, x, k) => all + (X[HABITS * p + k] - x) ** 2, 0);
  while (means.length < K) { // the seeds, far from one another
    const away = who.map((p) => Math.min(...means.map((mean) => far(p, mean))));
    let left = random() * sum(away), k = 0;
    while (k < away.length - 1 && (left -= away[k]) > 0) k++;
    means.push(row(who[k]));
  }
  for (let turn = 0; turn < 30; turn++) {
    const sums = means.map(() => new Float64Array(HABITS + 1));
    for (const p of who) {
      const away = means.map((mean) => far(p, mean)), mine = sums[away.indexOf(Math.min(...away))];
      for (let k = 0; k < HABITS; k++) mine[k] += X[HABITS * p + k];
      mine[HABITS]++;
    }
    sums.forEach((mine, c) => {
      if (mine[HABITS] > 0) means[c] = Array.from(mine.subarray(0, HABITS), (x) => x / mine[HABITS]);
    });
  }
  for (const p of who) {
    const near = means.map((mean) => Math.exp(-far(p, mean) / WIDE) + 1e-9), all = sum(near);
    near.forEach((x, c) => { share[p * K + c] = x / all; });
  }
  return share;
}

/**
 * The first table of everybody: what is done in each situation, and with better hands less folding and more raising.
 */
function firstTable(store, tilt, options) {
  const counts = { table: new Float64Array(CELLS * WHATS), sizes: new Float64Array(ALL_SIZES) };
  eachDecision(store, (_, sit, out, times) => {
    const parts = partsOf(sit), what = whatOf(out);
    for (let kind = 0; kind < TYPES * parts; kind++) {
      const good = partOf(kind) / (parts - 1) - 0.5, much = (times / (TYPES * parts)) * Math.exp(
        what === 0 ? -tilt * good : what > 1 ? tilt * good : 0);
      counts.table[(sit * KINDS + kind) * WHATS + what] += much;
      if (what > 1) counts.sizes[sizesAt(sit, kind) + out - 2] += much;
    }
  });
  return tablesFrom([counts], options);
}

// --- The whole fit ---------------------------------------------------------------------------------------------------
/**
 * Who each player is, by how likely each class makes him; `each`, the logarithm of how likely the mixture does; and the
 * new weights.
 */
export function whoIsWho(ln, alpha) {
  const K = alpha.length, size = ln.length / K, share = new Float64Array(size * K), each = new Float64Array(size),
    own = new Array(K).fill(0);
  for (let p = 0; p < size; p++) {
    let most = -Infinity, all = 0;
    for (let c = 0; c < K; c++) most = Math.max(most, Math.log(alpha[c]) + ln[p * K + c]);
    for (let c = 0; c < K; c++) all += share[p * K + c] = Math.exp(Math.log(alpha[c]) + ln[p * K + c] - most);
    for (let c = 0; c < K; c++) own[c] += share[p * K + c] /= all;
    each[p] = most + Math.log(all);
  }
  return { share, each, alpha: own.map((x) => (x + 1) / (size + K)) };
}
/**
 * How likely some classes make the players of a store, by decision; and `each`, the logarithm of each player with all
 * his hands.
 */
export function likelihoodOf(store, { classes, alpha }, { blind = false } = {}) {
  const { ln } = pass(store, classes, new Float64Array(store.size * classes.length), { blind }),
    { each, share } = whoIsWho(ln, alpha);
  return { value: sum(each) / store.decisions, each, share };
}

/**
 * A whole fit of K classes. `first` is the table of everybody, if somebody made it already with the same `tilt` and
 * `blind`. With `share` and `learn: false`, who is who is known. `log(turn, value)` is told how likely it goes. Gives
 * `classes`, `alpha` (the weight of each class by players), `share`, `value` (how likely, by decision), `turns`,
 * `counts` and `first`.
 */
export function fit(store, K, {
  turns = TURNS, seed = 1, tilt = TILT, kappa = KAPPA, shape = true, blind = false, first = null, share = null,
    learn = true, log = null,
} = {}) {
  const options = { kappa, shape }, everybody = new Float64Array(store.size).fill(1);
  if (first === null) {
    first = firstTable(store, tilt, options);
    for (let turn = 0; turn < FIRST_TURNS; turn++) {
      const { ln, counts } = pass(store, first, everybody, { blind });
      if (K === 1) log?.(turn, sum(ln) / store.decisions);
      first = tablesFrom(counts, options);
    }
  }
  if (K === 1) {
    const { ln, counts } = pass(store, first, everybody, { blind });
    return { classes: first, alpha: [1], share: everybody, value: sum(ln) / store.decisions, turns: FIRST_TURNS,
      counts, first };
  }
  share ??= startOf(store, K, seed);
  let alpha = new Array(K).fill(1 / K), value = -Infinity, turn = 0, classes,
    made = pass(store, Array.from({ length: K }, () => first[0]), share, { blind });
  while (turn < turns) {
    classes = tablesFrom(made.counts, options);
    made = pass(store, classes, share, { blind });
    const now = whoIsWho(made.ln, alpha), before = value;
    value = sum(now.each) / store.decisions;
    if (learn) ({ share, alpha } = now);
    log?.(turn, value);
    turn++;
    if (turn > 5 && Math.abs(value - before) < STILL) break;
  }
  return { classes, alpha, share, value, turns: turn, counts: made.counts, first };
}

// --- Many fits, in threads -------------------------------------------------------------------------------------------
const nameOf = ({ K, seed, tilt, blind }) => (
  `${K}-clases-${seed}${tilt === TILT ? "" : `-inclina-${tilt}`}${blind ? "-tapadas" : ""}.bin`
);
const jobOf = ({ K, seed = 1, tilt = TILT, blind = false }) => ({ K, seed: K === 1 ? 1 : seed, tilt, blind });
/** What tells the program that fits from another one. */
const PROGRAM = () => ["fit.mjs", "model.mjs", "store.mjs", "world.mjs"].reduce((hash, name) => (
  hash.update(readFileSync(new URL(name, import.meta.url)))
), createHash("sha256")).digest("hex").slice(0, 16);

const PARTS_OF_A_CLASS = ["table", "sizes", "before"];
/** Writes a fit down, or opens it: the same as `fit` gives, without `first`. */
export function keepFit(file, { classes, alpha, share, counts, value, turns }, note = {}) {
  const lists = { alpha: Float64Array.from(alpha), share };
  classes.forEach((one, c) => PARTS_OF_A_CLASS.forEach((part) => { lists[`${c}/${part}`] = one[part]; }));
  counts.forEach(({ table, sizes }, c) => Object.assign(lists, { [`${c}/did`]: table, [`${c}/bets`]: sizes }));
  writeLists(file, lists, { ...note, value, turns });
}
export function openFit(file) {
  const { lists, note } = readLists(file), each = (give) => Array.from(lists.alpha, (_, c) => give(c));
  return {
    ...note, alpha: Array.from(lists.alpha), share: lists.share,
      counts: each((c) => ({ table: lists[`${c}/did`], sizes: lists[`${c}/bets`] })),
    classes: each((c) => Object.fromEntries(PARTS_OF_A_CLASS.map((part) => [part, lists[`${c}/${part}`]]))),
  };
}
/**
 * Whether a fit was written down with the same hands and the same program. If the file cannot be read, it is done
 * again.
 */
function isDone(file, print) {
  try {
    return existsSync(file) && readLists(file, "nothing").note.print === print;
  } catch {
    return false;
  }
}

/**
 * Many fits of the same store, each one whole in a thread. `jobs` are `{ K, seed, tilt, blind }`; `print`, what tells
 * these hands from others. Each fit is written in `folder` when it ends, and is not done twice: if this is stopped, the
 * same call goes on. With any number of threads the files are the same. To see what the first table decides, only
 * `tilt` has to change: with another seed the classes are others anyway. Gives a function that opens a job, and
 * `best(where)`, the most likely of some of them.
 */
export async function fitAll({ store, jobs, folder, print = "", threads = 1, turns = TURNS, each = () => {} }) {
  const all = new Map(), whole = `${print} ${PROGRAM()} ${turns}`, place = (job) => path.join(folder, nameOf(job));
  // each needs its table of everybody
  for (const job of jobs.map(jobOf)) for (const one of [{ ...job, K: 1, seed: 1 }, job]) all.set(nameOf(one), one);
  mkdirSync(folder, { recursive: true });
  for (const round of [(job) => job.K === 1, (job) => job.K > 1]) {
    const left = [...all.values()].filter((job) => round(job) && !isDone(place(job), whole));
    left.sort((a, b) => b.K - a.K); // the longest ones first, so that no thread waits for the last one
    await shareOut({
      worker: fileURLToPath(import.meta.url), data: { round: "fit", store, folder, print: whole, turns }, jobs: left,
        threads,
      each: (told, job) => each(job, told),
    });
  }
  const open = (job) => openFit(place(jobOf(job)));
  const best = (where) => [...all.values()].filter(where).map(
    (job) => ({ job, value: readLists(place(job), "nothing").note.value }))
    .reduce((a, b) => (b.value > a.value ? b : a)).job;
  return { open, best: (where) => open(best(where)) };
}
if (!isMainThread && workerData?.round === "fit") {
  serve(({ store, folder, print, turns }) => (job) => {
    const first = job.K === 1 ? null : openFit(path.join(folder, nameOf({ ...job, K: 1, seed: 1 }))).classes;
    const made = fit(store, job.K, { ...job, turns, first });
    keepFit(path.join(folder, nameOf(job)), made, { print, job });
    return { value: made.value, turns: made.turns };
  });
}

// --- How many, and whether they are people ---------------------------------------------------------------------------
/** Not worth another class, by decision; and what a class has to weigh at least. */
export const ENOUGH_BETTER = 0.001, LEAST_WEIGHT = 0.05;
/**
 * How many classes: the fewest that make some other players almost as likely as the best. `fits` has the best one of
 * each K. Gives the one chosen, and `held`, of each one, how likely it makes them by decision.
 */
export function choose(fits, store, { blind = false } = {}) {
  const held = fits.map((one) => ({
    K: one.alpha.length, least: Math.min(...one.alpha), value: likelihoodOf(store, one, { blind }).value,
  })), can = held.filter(({ K, least }) => K === 1 || least >= LEAST_WEIGHT),
    best = Math.max(...can.map(({ value }) => value));
  const { K } = can.filter(({ value }) => value >= best - ENOUGH_BETTER).reduce((a, b) => (b.K < a.K ? b : a));
  return { K, chosen: fits.find(({ alpha }) => alpha.length === K), held };
}

/** How many decisions there are in each cell, of all the classes together. */
export const timesOf = ({ counts }) => Float64Array.from({ length: CELLS },
  (_, cell) => counts.reduce((all, { table }) => all + timesIn(table, cell), 0));
/**
 * How far one class is from another, in points: of the three things that are done, the one that changes most, on
 * average over the decisions of everybody. After the flop, if `where` does not say another thing.
 */
export function farFrom(one, other, times, where = (sit) => sit >= SITS_BEFORE) {
  let far = 0, n = 0;
  for (let cell = 0; cell < CELLS; cell++) {
    if (times[cell] === 0 || !where((cell / KINDS) | 0)) continue;
    let most = 0;
    for (let j = 0; j < WHATS; j++)
      most = Math.max(most, Math.abs(one.table[WHATS * cell + j] - other.table[WHATS * cell + j]));
    far += times[cell] * most;
    n += times[cell];
  }
  return n > 0 ? (100 * far) / n : 0;
}
/**
 * Which class of another fit is each one, so that all together are as near as they can: `[class of the other one,
 * ...]`.
 */
export function pairedWith(one, other, times = timesOf(one)) {
  const far = one.classes.map((mine) => other.classes.map((his) => farFrom(mine, his, times))), K = far.length;
  let best = null, least = Infinity;
  const go = (taken, all) => {
    if (all >= least) return;
    if (taken.length === K) [best, least] = [taken, all];
    else for (let d = 0; d < K; d++) {
      if (!taken.includes(d)) go([...taken, d], all + one.alpha[taken.length] * far[taken.length][d]);
    }
  };
  go([], 0);
  return best;
}
/**
 * To call them people, the classes have to be so many times as far from one another as each one is from itself in the
 * other half.
 */
export const TIMES_AS_FAR = 1.5;
/**
 * The two halves of the players: `between` classes, `halves` (the same class in each one), and whether they are
 * `people` or pieces.
 */
export function comparisonOf(one, other) {
  const times = timesOf(one), pairs = pairedWith(one, other, times), { alpha, classes } = one;
  let between = 0, weight = 0;
  for (let c = 0; c < alpha.length; c++) {
    for (let d = 0; d < c; d++) {
      between += alpha[c] * alpha[d] * farFrom(classes[c], classes[d], times);
      weight += alpha[c] * alpha[d];
    }
  }
  if (weight > 0) between /= weight;
  const apart = pairs.map((d, c) => alpha[c] * farFrom(classes[c], other.classes[d], times));
  const halves = sum(apart) / sum(alpha);
  return { between, halves, pairs, people: alpha.length > 1 && between >= TIMES_AS_FAR * halves };
}

/**
 * How much of each class there is: `players`, by players; `table`, by hands, which is who sits at a table; and `end`,
 * among those who get to decide something on the river with a single rival. Each one adds up to one.
 */
export function weightsOf(store, { share, alpha }) {
  const K = alpha.length, hands = handsOf(store), table = new Array(K).fill(0), end = new Array(K).fill(0),
    { rowWho, rowActs, sit } = store;
  const part = (list) => (sum(list) > 0 ? list.map((x) => x / sum(list)) : [...alpha]);
  for (let p = 0; p < store.size; p++) for (let c = 0; c < K; c++) table[c] += hands[p] * share[p * K + c];
  for (let row = 0; row < rowWho.length; row++) {
    const last = sit[rowActs[row + 1] - 1];
    if (STREET[last] === 3 && BOX[last] % 2 === 0) for (let c = 0; c < K; c++) end[c] += share[rowWho[row] * K + c];
  }
  return { players: [...alpha], table: part(table), end: part(end) };
}
/**
 * How many players of each class, those that are more of it than of the rest, have decided something in each situation:
 * K x SITS.
 */
export function playersIn(store, { share, alpha }) {
  const K = alpha.length, seen = new Uint8Array(store.size * SITS), players = new Uint32Array(K * SITS);
  eachDecision(store, (player, sit) => { seen[player * SITS + sit] = 1; });
  for (let p = 0; p < store.size; p++) {
    const c = Array.from({ length: K }, (_, k) => k).find((k) => share[p * K + k] > 0.5);
    if (c !== undefined) for (let sit = 0; sit < SITS; sit++) players[c * SITS + sit] += seen[p * SITS + sit];
  }
  return players;
}
