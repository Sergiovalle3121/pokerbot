// What the bot remembers of real players when it has seen them for a while, and how they play the last street by what it
// thinks of them. Both are to test another way to read them: docs/encargo-lectura-con-gente-real.md.
//
//   node seen.mjs --zip FILE [--out FOLDER] [--threads 3] [--sites PS,PTY]
//
// It goes over the zip twice, like compare.mjs, and leaves three files in the folder:
//
//   lecturas.json          the eight bytes of some players at each of MOMENTS: only those to test with, of the main group. It is
//                          what `--taken-for` of river_solve.py takes. It has no names, but it stays where the data are
//   lecturas-fuertes.json  the same, only of those that the bot takes for strong today
//   rios-por-lectura.json  sums of the last street between two, of those that it takes for strong today and of the rest, each
//                          with the players to adjust with and those to test with. It has nothing of any player
import { mkdirSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { isMainThread, workerData } from "node:worker_threads";
import { pairOf, PAIRS, readBoard } from "./boards.mjs";
import { parseFile, SITES } from "./phh.mjs";
import { GROUPS, Players } from "./players.mjs";
import { firstRound, isLaunched } from "./reading.mjs";
import { CALL, FOLD, RAISE } from "./replay.mjs";
import { BOXES, Grid, INVENTED, LIKE_STRONG, LISTS, MOMENTS, readOf, REAL, shareOf, SIZES, sizeOf, strongOf, Tally } from "./tally.mjs";
import { serve, shareOut, textsOf, Zip } from "./zip.mjs";

/** Whom each table is of: those that the bot takes for strong today, once that it has seen them for these hands, and the rest. */
export const WHO = ["los que parecen fuertes", "los demás"], SEEN_FOR = 25;
/** What there is to answer on the last street between two, and to whom the first two are free: who does not lead, and who does. */
export const PLACES = ["gratis, no lleva", "gratis, lleva", "ante chica", "ante media", "ante grande", "ante otra vez"];
const PLACE = BOXES.map((name) => PLACES.findIndex((place) => name === `river ${place}, uno`));
/** What the cards of who bet first and was called beat of all the others, in parts of 255, for a bluff to be one. */
const BLUFF = 127.5;
/** Each time that the bot has seen somebody for as long as one of MOMENTS says, these numbers. */
const EACH = 11;
/** How many players of each moment are kept. */
const KEPT = 2000;

/** How many hands it has seen of somebody, out of the last of his eight bytes. */
export const handsIn = (bytes) => Math.round((15 * bytes[7]) / (255 - bytes[7]));

/** Sums of the last street, by whom they are of and by the group of the player. */
export class LastStreets {
  constructor() {
    const who = WHO.length;
    /** What is done in each place: 0, fold; 1, check or call; 2, bet or raise. */
    this.done = new Grid({ who, place: PLACES.length, did: 3, group: GROUPS });
    /** The size of the first bet, by whether he leads. */
    this.bets = new Grid({ who, leads: 2, size: SIZES.length, group: GROUPS });
    /** Of the first bets that were called with cards to see, how many are bluffs. `big`: 0.9 pots or more. */
    this.shown = new Grid({ who, site: SITES.length, big: 2, bluff: 2, group: GROUPS });
    /** How many times, without what each one weighs. */
    this.times = new Grid({ who, place: PLACES.length, half: 2 });
    this.timesShown = new Grid({ who, big: 2, half: 2 });
  }

  /** The same sums as lists, to send them to another thread. */
  parts() {
    return Object.values(this).map(({ numbers }) => numbers);
  }

  add(parts) {
    Object.values(this).forEach((grid, k) => grid.merge(parts[k]));
    return this;
  }

  /** The last street of a hand, as `Tally.add` gives it, if there are two when it begins. */
  look({ site, board, shown }, { again: { decisions, showdown }, seats, boxes }) {
    const from = decisions.findIndex(({ street }) => street === 3);
    if (from < 0 || decisions[from].alive.length !== 2) return;
    for (const player of decisions[from].alive) {
      const seat = seats[player];
      if (seat === null) continue;
      const who = readOf(seat.strong) === LIKE_STRONG && handsIn(seat.bytes) >= SEEN_FOR ? 0 : 1, { group, weight } = seat;
      let called = null;
      for (let k = from; k < decisions.length; k++) {
        const { did, leads, raises, size } = decisions[k], place = boxes[k] < 0 ? -1 : PLACE[boxes[k]], first = did === RAISE && raises === 0;
        if (decisions[k].who !== player || place < 0) continue;
        this.done.add(weight, who, place, did, group);
        this.times.add(1, who, place, group % 2);
        if (first) this.bets.add(weight, who, leads ? 1 : 0, sizeOf(size), group);
        called = first && decisions[k + 1]?.did === CALL ? size : null;
      }
      if (called === null || !showdown || shown[player] === null) continue;
      const big = called < 0.9 ? 0 : 1, bluff = beatenBy(board, shown[player]) < BLUFF ? 1 : 0;
      this.shown.add(weight, who, SITES.indexOf(site), big, bluff, group);
      this.timesShown.add(1, who, big, group % 2);
    }
  }
}

const beats = new Uint8Array(PAIRS), marks = new Uint8Array(PAIRS);
/** What two cards beat of all the others that can be there, in parts of 255. */
function beatenBy(board, [a, b]) {
  readBoard(board, beats, marks);
  return beats[pairOf(a, b)];
}

/** A batch: every time that the bot has seen somebody for long enough, and the last streets. */
function lookAt(zip, players, batch) {
  const rows = [], streets = new LastStreets(), main = players.isMain(batch.level);
  const tally = new Tally(players, batch, ({ moment, seat, bytes }) => {
    if (main && seat.group % 2 === 1) rows.push(moment, seat.group, seat.weight, ...bytes);
  });
  for (const [file, text] of textsOf(zip, batch, (damaged) => { throw new Error(`${damaged.name}: ${damaged.message}`); })) {
    for (const hand of parseFile(text, { file: file.name })) {
      const seen = tally.add(hand);
      if (seen?.main) streets.look(hand, seen);
    }
  }
  return { rows: Float32Array.from(rows), streets: streets.parts() };
}

/** A number from 0 to 1 that is always the same for each place in a list. */
function drawOf(place) {
  let code = Math.imul(place + 1, 0x9e3779b1);
  code = Math.imul(code ^ (code >>> 16), 0x45d9f3b);
  code = Math.imul(code ^ (code >>> 16), 0x45d9f3b);
  return ((code ^ (code >>> 16)) >>> 0) / 2 ** 32;
}

/** `most` of those rows, each one as likely as it weighs, and always the same ones: those whose draw to the power of 1 / weight is highest. */
export function some(rows, most = KEPT) {
  return rows.map((row, k) => [Math.log(drawOf(k) + 1e-12) / row.weight, k]).sort((a, b) => b[0] - a[0] || a[1] - b[1]).slice(0, most)
    .map(([, k]) => k).sort((a, b) => a - b).map((k) => rows[k]);
}

/** How the bot takes those rows, out of 100, with one of LISTS: as people and as strong ones. */
export function readsIn(rows, list) {
  const whole = new Float64Array(GROUPS), as = [0, 1, 2].map(() => new Float64Array(GROUPS));
  for (const { group, weight, bytes } of rows) {
    whole[group] += weight;
    as[readOf(strongOf(bytes, list))][group] += weight;
  }
  const part = (k) => {
    const { share, margin } = shareOf(as[k], whole);
    return { points: 100 * share, margin: 100 * margin };
  };
  return { n: rows.length, people: part(0), strong: part(LIKE_STRONG) };
}

/** The sums in numbers that can be read: of each half of the players, 0 to adjust with and 1 to test with. */
function figuresOf(streets, sites) {
  const of = (half) => Array.from({ length: GROUPS / 2 }, (_, k) => 2 * k + half), sum = (list) => list.reduce((a, b) => a + b, 0);
  const shares = (list) => (sum(list) > 0 ? list.map((x) => (100 * x) / sum(list)) : null), seen = sites.map((site) => SITES.indexOf(site));
  return Object.fromEntries(WHO.map((name, who) => [name, [0, 1].map((half) => {
    const where = { who, group: of(half) }, n = streets.times.sum(["place"], { who, half });
    const done = streets.done.sum(["place", "did"], where), groups = streets.done.sum(["place", "did", "group"], where);
    const used = streets.bets.sum(["leads", "size"], where), bluffs = streets.shown.sum(["big", "bluff"], { ...where, site: seen });
    return {
      done: PLACES.map((place, k) => {
        const whole = groups[k][0].map((_, g) => groups[k][FOLD][g] + groups[k][CALL][g] + groups[k][RAISE][g]);
        return { place, n: n[k], did: shares(done[k]), margins: groups[k].map((part) => 100 * shareOf(part, whole).margin) };
      }),
      sizes: { names: SIZES, "no lleva": shares(used[0]), lleva: shares(used[1]), all: shares(used[0].map((x, k) => x + used[1][k])) },
      bluffs: { n: streets.timesShown.sum(["big"], { who, half }), small: shares(bluffs[0])?.[1] ?? null, big: shares(bluffs[1])?.[1] ?? null },
    };
  })]));
}

const rounded = (value) => JSON.parse(JSON.stringify(value, (_, x) => (Number.isFinite(x) && !Number.isInteger(x) ? +x.toFixed(4) : x)));
/** Writes a file at once, so that nobody finds it half done. */
function writeWhole(file, content) {
  writeFileSync(`${file}.new`, content);
  renameSync(`${file}.new`, file);
}

/** Everything, from the zip to the three files. `shown`: in which sites the cards of who bets and is called are seen. */
export async function seen({ zip: path, out, threads = 3, sites = SITES, shown = sites, say = console.log }) {
  const { batches, players } = await firstRound({ path, threads, sites });
  say(`${batches.length} tandas. Ahora miro qué recuerda el bot de cada uno.`);
  const rows = MOMENTS.map(() => []), streets = new LastStreets(), data = { round: "seen", path, players: players.share() };
  await shareOut({
    worker: fileURLToPath(import.meta.url), data, jobs: batches, threads,
    each(result) {
      for (let at = 0; at < result.rows.length; at += EACH) {
        const [moment, group, weight, ...bytes] = result.rows.subarray(at, at + EACH);
        rows[moment].push({ group, weight, bytes });
      }
      streets.add(result.streets);
    },
  });

  mkdirSync(out, { recursive: true });
  const about = "Los ocho números que el bot recuerda de jugadores de verdad (grupos impares), después de tantas manos. No se publica.";
  const keep = (name, which) => writeWhole(join(out, name), JSON.stringify({
    about, moments: MOMENTS.map((hands, k) => ({ hands, players: some(rows[k].filter(which)).map(({ bytes }) => bytes) })).filter((one) => one.players.length > 0),
  }));
  keep("lecturas.json", () => true);
  keep("lecturas-fuertes.json", ({ bytes }) => readOf(strongOf(bytes)) === LIKE_STRONG);
  const figures = rounded({
    who: WHO, seenFor: SEEN_FOR, shown, reads: MOMENTS.map((hands, k) => ({
      hands, ...Object.fromEntries([INVENTED, REAL].map((list) => [LISTS[list] || "hoy", readsIn(rows[k], list)])),
    })),
    streets: figuresOf(streets, shown),
  });
  writeWhole(join(out, "rios-por-lectura.json"), `${JSON.stringify(figures, null, 1)}\n`);
  return figures;
}

if (!isMainThread && workerData?.round === "seen") {
  serve(({ path, players }) => {
    const zip = new Zip(path), everybody = Players.open(players);
    return (batch) => lookAt(zip, everybody, batch);
  });
}

if (isLaunched(import.meta.url)) {
  const text = { type: "string" }, { values } = parseArgs({
    options: { zip: text, out: { ...text, default: "outputs/real-hands" }, threads: { ...text, default: "3" }, sites: { ...text, default: SITES.join(",") }, shown: text },
  });
  if (values.zip === undefined) throw new Error("node seen.mjs --zip ARCHIVO [--out CARPETA] [--threads 3] [--sites PS,PTY] [--shown PS]");
  const sites = values.sites.split(","), { reads } = await seen({ zip: values.zip, out: values.out, threads: Number(values.threads), sites, shown: values.shown?.split(",") });
  for (const { hands, ...lists } of reads) {
    const told = Object.entries(lists).map(([name, { people, strong }]) => (
      `${name}: parece gente ${people.points.toFixed(1)} ±${people.margin.toFixed(1)}, fuerte ${strong.points.toFixed(1)} ±${strong.margin.toFixed(1)}`
    ));
    console.log(`con ${hands} manos, de cada 100, ${told.join("; ")}`);
  }
}
