// Whether real people notice who they play with: if somebody bets all the time, do they fold less to him once that they have
// seen him for a while?
//
//   node notice.mjs --zip FILE [--out FOLDER] [--threads 3] [--sites PS,PTY]
//
// Somebody who folds less to who bets a lot may do it because he has noticed, or because at the tables of those who bet a lot
// there is another kind of people. So the same is asked of those who have just met him, who cannot know, and of those who have
// played many hands with him: what changes from the first to the second is what they notice. And of each one it is asked how much
// less he folds than he usually does, not how much he folds.
//
// It goes over the zip twice, like compare.mjs, and leaves `se-dan-cuenta.json` in the folder: only sums, nothing of any player.
import { mkdirSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { isMainThread, workerData } from "node:worker_threads";
import { parseFile, SITES } from "./phh.mjs";
import { Index, longer, Players } from "./players.mjs";
import { firstRound, isLaunched } from "./reading.mjs";
import { FOLD, RAISE } from "./replay.mjs";
import { Grid, shareOf, Tally } from "./tally.mjs";
import { serve, shareOut, textsOf, Zip } from "./zip.mjs";

/** What is answered: the first raise before the flop, or the first bet of a street after it. */
export const ASKED = ["una subida antes del flop", "una apuesta después"];
/** How often the one who bets does it: raises, of all his hands; or bets and raises, of all that he does after the flop. */
export const OFTEN = [[0.1, 0.18, 0.26, 0.36, 0.5], [0.2, 0.3, 0.4, 0.5, 0.6]];
/** How many hands they have played together before this one. */
export const TOGETHER = [5, 15, 40, 100, 250];
/** Of those who have done less than this, it is not known how often they bet. */
const ENOUGH = 60;
/** The margins come from this many groups of players, in each half: 0, to adjust with, and 1, to test with. */
const PARTS = 10;
/** Situations that are only compared with themselves: before the flop, by what it costs; after it, by street, size, who leads and how many. */
const PLACES = 36, KINDS = 11;
const HANDS = 0, RAISED = 2, FACED_RAISE = 3, FOLDED_TO_RAISE = 4, LATER_ACTIONS = 6, LATER_BETS = 7, FACED_BET = 8, FOLDED_TO_BET = 9;
/** What is summed of each answer: what he weighs, if he folds, if he raises, and how much he usually folds. */
const SUMS = ["whole", "folds", "raises", "usual"];

export const bandOf = (value, cuts) => cuts.reduce((band, cut) => band + (value >= cut ? 1 : 0), 0);
/** The sums of the answers, empty. */
export const empty = () => new Grid({ asked: ASKED.length, often: 6, together: 6, place: PLACES, half: 2, part: PARTS, sum: SUMS.length });

/** In which of the places is an answer: only those of the same place are compared with each other. */
function placeOf({ street, x, toCall, on, rivals }, leads) {
  if (street === 0) return 3 * bandOf(toCall, [1.6, 2.6, 4.1]) + (on === 0 ? 0 : on < 1 ? 1 : 2);
  return 12 * (street - 1) + 4 * bandOf(x, [0.36, 0.9]) + 2 * (leads ? 1 : 0) + (rivals > 1 ? 1 : 0);
}

/** The answers of a batch, until it is known how often each one of them bets and folds in it. */
export class Answers {
  constructor() {
    this.pairs = new Index();
    /** The hands that each pair has played together. */
    this.together = new Int32Array(1024);
    this.rows = [];
  }

  /** A hand, as `Tally.add` gives it. */
  look({ again: { decisions }, seats, boxes }) {
    const mine = seats.map(() => new Int32Array(KINDS));
    for (const { who, street, did, raises } of decisions) {
      const counts = mine[who], folded = did === FOLD ? 1 : 0, raised = did === RAISE ? 1 : 0;
      if (street === 0) {
        counts[RAISED] |= raised;
        counts[FACED_RAISE] += raises > 0 ? 1 : 0;
        counts[FOLDED_TO_RAISE] += raises > 0 ? folded : 0;
      } else {
        counts[LATER_ACTIONS]++;
        counts[LATER_BETS] += raised;
        counts[FACED_BET] += raises > 0 ? 1 : 0;
        counts[FOLDED_TO_BET] += raises > 0 ? folded : 0;
      }
    }
    const leading = new Map();
    decisions.forEach((decision, k) => {
      const { who, street, did, raises, leads, first } = decision;
      if (did === RAISE && raises === 0) leading.set(street, leads);
      if (raises !== 1 || boxes[k] < 0 || first === null) return;
      const seat = seats[who], other = seats[first.who];
      if (seat === null || other === null) return;
      const pair = this.pairs.find(seat.place, other.place), asked = street === 0 ? 0 : 1, [a, b] = asked ? [FACED_BET, FOLDED_TO_BET] : [FACED_RAISE, FOLDED_TO_RAISE];
      const [c, d] = asked ? [LATER_ACTIONS, LATER_BETS] : [HANDS, RAISED], his = mine[first.who];
      this.rows.push([
        seat, other.place, asked, pair < 0 ? 0 : this.together[pair], placeOf(decision, leading.get(street)), did,
        a, b, mine[who][a], mine[who][b], c, d, asked ? his[c] : 1, his[d],
      ]);
    });
    for (const one of seats) {
      for (const other of seats) {
        if (one === null || other === null || one === other) continue;
        const pair = this.pairs.add(one.place, other.place);
        if (pair >= this.together.length) this.together = longer(this.together, 2 * this.together.length);
        this.together[pair]++;
      }
    }
  }

  /** The sums, with the counts of everybody in the batch. What each one does in the hand that is looked at does not count in how he plays. */
  sums(all) {
    const grid = empty();
    for (const [seat, other, asked, together, place, did, a, b, facedNow, foldedNow, c, d, actedNow, betNow] of this.rows) {
      const tries = all[KINDS * other + c] - actedNow, faced = all[KINDS * seat.place + a] - facedNow;
      if (tries < ENOUGH || faced < ENOUGH / 3) continue;
      const often = bandOf((all[KINDS * other + d] - betNow) / tries, OFTEN[asked]), usual = (all[KINDS * seat.place + b] - foldedNow) / faced;
      const where = [asked, often, bandOf(together, TOGETHER), place, seat.group % 2, (seat.group >> 1) % PARTS];
      [1, did === FOLD ? 1 : 0, did === RAISE ? 1 : 0, usual].forEach((much, sum) => { if (much > 0) grid.add(seat.weight * much, ...where, sum); });
    }
    return grid;
  }
}

function lookAt(zip, players, batch) {
  const tally = new Tally(players, batch), answers = new Answers();
  for (const [file, text] of textsOf(zip, batch, (damaged) => { throw new Error(`${damaged.name}: ${damaged.message}`); })) {
    for (const hand of parseFile(text, { file: file.name })) {
      const seen = tally.add(hand);
      if (seen?.main) answers.look(seen);
    }
  }
  return { numbers: answers.sums(tally.memory.all).numbers };
}

/**
 * How much less than usual each one folds, or how much he raises, in points: by how often the other one bets and by the hands that they
 * have played together. Each place counts the same in all of them, what it weighs in `asked`.
 */
export function tableOf(grid, asked, { half = [0, 1], what = "folds" } = {}) {
  const halves = [half].flat(), sum = (where, by) => grid.sum(by, { asked, half: halves, ...where });
  const everywhere = sum({ sum: 0 }, ["place"]), k = SUMS.indexOf(what);
  return OFTEN[asked].concat(1).map((_, often) => [...TOGETHER, Infinity].map((__, together) => {
    const [whole, did, usual] = [0, k, 3].map((one) => sum({ often, together, sum: one }, ["place", "part"]));
    const there = everywhere.map((much, place) => (whole[place].some((x) => x > 0) ? much : 0)), all = there.reduce((a, b) => a + b, 0);
    if (all === 0) return null;
    // Each group of players has a part of the difference; how much they differ says how sure it is.
    const parts = new Float64Array(PARTS), wholes = new Float64Array(PARTS);
    there.forEach((much, place) => {
      if (much === 0) return;
      const here = whole[place].reduce((a, b) => a + b, 0);
      for (let part = 0; part < PARTS; part++) {
        const share = (much / all) / here;
        wholes[part] += share * whole[place][part];
        parts[part] += share * (did[place][part] - (what === "folds" ? usual[place][part] : 0));
      }
    });
    const { share, margin } = shareOf(parts, wholes);
    return { points: 100 * share, margin: 100 * margin };
  }));
}

/** How often those of each band bet, more or less, to see how much it changes with that. The first and the last ones have no other end. */
const MIDDLES = OFTEN.map((cuts, asked) => [cuts[0] * (asked ? 0.8 : 0.7), ...cuts.slice(1).map((cut, k) => (cut + cuts[k]) / 2), cuts.at(-1) * 1.1]);
const oddsOf = (share) => Math.log(share / (1 - share));
/** Those who have just met, and those who have played these hands together or more. */
const JUST_MET = [0], KNOWN = [3, 4, 5];

/**
 * What those who know him change for each unit of the logarithm of the odds of how often he bets, without what is also seen in those who
 * have just met him: that is not because of him. Also in logarithms of odds.
 */
export function changeOf(grid, asked, { half = [0, 1], what = "folds" } = {}) {
  const k = SUMS.indexOf(what), where = { asked, half }, all = grid.sum(["together", "place", "often", "part", "sum"], where);
  const slope = (together, parts) => {
    let both = 0, alone = 0, done = 0, whole = 0;
    for (let place = 0; place < PLACES; place++) {
      const rows = MIDDLES[asked].map((middle, often) => {
        const sums = SUMS.map((_, sum) => together.reduce((a, one) => a + parts.reduce((b, part) => b + all[one][place][often][part][sum], 0), 0));
        return { weight: sums[0], x: oddsOf(middle), y: sums[k] - (what === "folds" ? sums[3] : 0), did: sums[k] };
      }), much = rows.reduce((a, { weight }) => a + weight, 0);
      if (much === 0) continue;
      const mean = rows.reduce((a, { weight, x }) => a + weight * x, 0) / much;
      for (const { weight, x, y, did } of rows) {
        both += (x - mean) * y;
        alone += weight * (x - mean) ** 2;
        done += did;
        whole += weight;
      }
    }
    return [both / alone, done / whole];
  };
  const change = (parts) => {
    const [known, often] = slope(KNOWN, parts);
    return (known - slope(JUST_MET, parts)[0]) / (often * (1 - often));
  };
  const every = Array.from({ length: PARTS }, (_, part) => part), found = change(every);
  const apart = every.map((out) => change(every.filter((part) => part !== out)) - found).reduce((sum, x) => sum + x * x, 0);
  return { change: found, margin: 1.96 * Math.sqrt(((PARTS - 1) / PARTS) * apart) };
}

/** How many answers there are in each cell, by what they weigh. */
export const weightsOf = (grid, asked) => grid.sum(["often", "together"], { asked, sum: 0 });

const told = (cell) => (cell === null ? "-" : `${cell.points.toFixed(1)} ±${cell.margin.toFixed(1)}`);
const bandsOf = (cuts, name = (x) => x) => [...cuts.map((cut, k) => (k === 0 ? `menos de ${name(cut)}` : `${name(cuts[k - 1])} a ${name(cut)}`)), `${name(cuts.at(-1))} o más`];

export function reportOf(grid) {
  const lines = [];
  ASKED.forEach((name, asked) => {
    for (const [what, title] of [["folds", "se retira, sobre lo que suele"], ["raises", "resube"]]) {
      lines.push(`\nA ${name}: ${title}, en puntos. Filas, cada cuántas veces apuesta el otro; columnas, manos juntos antes.`);
      lines.push(["".padEnd(16), ...bandsOf(TOGETHER).map((band) => band.padStart(14))].join(""));
      const table = tableOf(grid, asked, { what }), rows = bandsOf(OFTEN[asked], (x) => `${Math.round(100 * x)} %`);
      table.forEach((row, often) => lines.push([rows[often].padEnd(16), ...row.map((cell) => told(cell).padStart(14))].join("")));
      const { change, margin } = changeOf(grid, asked, { what });
      lines.push(`Por cada unidad del logaritmo de cuánto apuesta, el de cuánto ${what === "folds" ? "se retira" : "resube"} cambia ${change.toFixed(3)} ±${margin.toFixed(3)}.`);
    }
    lines.push(`Respuestas, por lo que pesa cada uno: ${weightsOf(grid, asked).map((row) => row.map(Math.round).join(" ")).join(" | ")}`);
  });
  return lines.join("\n");
}

/** Everything, from the zip to the file. */
export async function notice({ zip: path, out, threads = 3, sites = SITES, say = console.log }) {
  const { batches, players } = await firstRound({ path, threads, sites });
  say(`${batches.length} tandas. Ahora miro quién se da cuenta.`);
  const grid = empty(), data = { round: "notice", path, players: players.share() };
  await shareOut({ worker: fileURLToPath(import.meta.url), data, jobs: batches, threads, each: ({ numbers }) => grid.merge(numbers) });
  mkdirSync(out, { recursive: true });
  const file = join(out, "se-dan-cuenta.json"), numbers = [...grid.numbers].map((x) => +x.toFixed(3));
  const sides = Object.fromEntries(grid.names.map((name, k) => [name, grid.sizes[k]]));
  writeFileSync(`${file}.new`, JSON.stringify({ asked: ASKED, often: OFTEN, together: TOGETHER, sums: SUMS, sides, numbers }));
  renameSync(`${file}.new`, file);
  return grid;
}

if (!isMainThread && workerData?.round === "notice") {
  serve(({ path, players }) => {
    const zip = new Zip(path), everybody = Players.open(players);
    return (batch) => lookAt(zip, everybody, batch);
  });
}

if (isLaunched(import.meta.url)) {
  const text = { type: "string" }, { values } = parseArgs({
    options: { zip: text, out: { ...text, default: "outputs/real-hands" }, threads: { ...text, default: "3" }, sites: { ...text, default: SITES.join(",") } },
  });
  if (values.zip === undefined) throw new Error("node notice.mjs --zip ARCHIVO [--out CARPETA] [--threads 3] [--sites PS,PTY]");
  const grid = await notice({ zip: values.zip, out: values.out, threads: Number(values.threads), sites: values.sites.split(",") });
  console.log(reportOf(grid));
}
