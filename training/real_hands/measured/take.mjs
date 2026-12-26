// From the zip to the hands in numbers that the fit and its tests need (section 5 of docs/encargo-gente-medida.md).
//
//   await take({ zip, out, threads })
//   -> { sets, batches, players, damaged, print }
//      sets      those of SETS, each one also with `among` (the players whose `playerDrawOf` is lower are in), `least`
//                (the same number of hands, but with everybody: those whose `drawOf` is lower), `file` (what
//                `Store.open` takes), `taken` (hands with somebody who counts), `decisions`,
//                `people` (how many players) and `each` (how many hands of each one)
//      batches   the batches of files that could be read, and `players`, the `Players` of all of them (players.mjs)
//      print     what tells these hands from others
//
// What is drawn is the players, and not the hands: of each one who is in, all his hands (up to 300) are. With a few hands
// of everybody nobody could tell who is like whom: with eight of each one, the fit puts half of them in their class; with
// 150, 88 of each hundred.
//
// The zip is gone over twice, as in the report: first, who everybody is and how many hands there are; then, the hands.
// What comes out of each batch is written down, so that whoever stops this only loses the batches that were being read.
// It gives the same files with any number of threads. Everything in `out` stays where the data are.
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { isMainThread, workerData } from "node:worker_threads";
import { deserialize, serialize } from "node:v8";
import { parseFile } from "../phh.mjs";
import { canCount, Census, Players } from "../players.mjs";
import { batchesOf, without } from "../reading.mjs";
import { replay } from "../replay.mjs";
import { drawOf } from "../situations.mjs";
import { serve, shareOut, textsOf, Zip } from "../zip.mjs";
import { boards, keepBoards, openBoards, readLists, Store, useBoards, writeLists } from "./store.mjs";

const CHEAP_SITES = ["PS", "PTY"], OTHER_SITES = ["FTP", "ABS"], FIT = 300_000, TEST = 60_000;
/**
 * `half`: 0, the players of the even groups; 1, those of the odd ones; null, all. `from` and `to` are days, both
 * included.
 */
export const SETS = [
  { name: "ajuste A", sites: CHEAP_SITES, from: 1, to: 15, half: 0, hands: FIT },
  { name: "prueba 1", sites: CHEAP_SITES, from: 1, to: 15, half: 1, hands: TEST },
  { name: "prueba 2", sites: CHEAP_SITES, from: 16, to: 31, half: 1, hands: TEST },
  { name: "prueba 3", sites: OTHER_SITES, from: 0, to: 31, half: null, hands: TEST },
  { name: "ajuste B", sites: CHEAP_SITES, from: 1, to: 15, half: 1, hands: FIT },
  { name: "prueba B", sites: CHEAP_SITES, from: 1, to: 15, half: 0, hands: TEST },
];
const DRAWS = 1000, isOf = ({ sites, from, to }, { site, day }) => sites.includes(site) && day >= from && day <= to;

/**
 * A number from 0 to 1 for each seat of each hand, that is always the same: the FNV-1a, of 32 bits, of
 * "file#number#seat".
 */
export function seatDrawOf({ file, index }, seat) {
  let hash = 2166136261;
  for (const letter of Buffer.from(`${file}#${index}#${seat}`)) hash = Math.imul(hash ^ letter, 16777619);
  return (hash >>> 0) / 2 ** 32;
}

/** A number from 0 to 999 for each player, that is always the same and has nothing to do with his group. */
export function playerDrawOf(players, player) {
  let code = players.codeOf(player);
  code = Math.imul(code ^ (code >>> 16), 0x45d9f3b);
  code = Math.imul(code ^ (code >>> 16), 0x45d9f3b);
  return ((code ^ (code >>> 16)) >>> 0) % DRAWS;
}

/** Writes a file at once, so that nobody finds it half done. */
function writeWhole(file, content) {
  writeFileSync(`${file}.new`, content);
  renameSync(`${file}.new`, file);
}
const pieceIn = (folder, { number }) => path.join(folder, `${String(number).padStart(5, "0")}.bin`);

// --- What a thread does ----------------------------------------------------------------------------------------------
/**
 * The first round of a batch: who is in each hand, of which sets it is (`of`, a bit for each one), and how many hands
 * of each set there are for each number of the draw.
 */
function countBatch(zip, batch, { sets, apart }) {
  const census = new Census(apart), damaged = [], of = [],
    draws = sets.map(() => new Uint32Array(DRAWS));
  for (const [file, text] of textsOf(zip, batch, ({ name }, { message }) => damaged.push({ name, message }))) {
    let hands;
    try {
      hands = parseFile(text, { file: file.name }).map((hand) => ({ hand, good: replay(hand).skipped === null }));
    } catch ({ message }) {
      // nobody expects it, but one hand among millions must not stop everything
      damaged.push({ name: file.name, message });
      continue;
    }
    for (const { hand, good } of hands) {
      census.add(hand, good);
      let bits = 0;
      if (good && canCount(hand)) sets.forEach((set, k) => {
        if (!isOf(set, hand)) return;
        draws[k][drawOf(hand)]++;
        bits |= 1 << k;
      });
      of.push(bits);
    }
  }
  return { census: census.result(), damaged, draws, of: Uint8Array.from(of) };
}

/**
 * How many hands each number of the draw of the players brings to each set: those with one of its players and with nobody
 * whose number is lower. It is what is expected, because whoever has more than 300 hands is only in some of them.
 */
function broughtBy({ census: { one, two, players: many, seats }, of }, { number, level }, players, sets, brought) {
  const who = Array.from(one, (a, k) => players.index.find(a, two[k])), twice = new Set(players.repeated[number]);
  const draw = who.map((player) => playerDrawOf(players, player)), odd = who.map((player) => players.groupOf(player) % 2),
    weight = who.map((player) => players.weightOf(player, level));
  for (let k = 0, at = 0; k < many.length; k++) {
    const from = at;
    at += Math.max(0, many[k] - 1);
    if (of[k] === 0 || twice.has(k)) continue;
    const here = Array.from(seats.subarray(from, at)).sort((a, b) => draw[a] - draw[b]);
    sets.forEach(({ half }, s) => {
      if (!(of[k] & (1 << s))) return;
      let without = 1; // how likely it is that nobody has brought it yet
      for (const i of here) {
        if (half !== null && odd[i] !== half) continue;
        brought[s][draw[i]] += without * weight[i];
        without *= 1 - weight[i];
      }
    });
  }
}

/** The second one: the hands of each set, in numbers. */
function takeBatch(zip, batch, { sets, players }) {
  const stores = sets.map(() => new Store()), twice = new Set(players.repeated[batch.number]);
  let place = 0;
  const lost = ({ name }, { message }) => {
    throw new Error(`${name} could be read in the first round and now it cannot: ${message}`);
  };
  if (!players.isMain(batch.level)) return stores;
  for (const [file, text] of textsOf(zip, batch, lost)) {
    for (const hand of parseFile(text, { file: file.name })) {
      if (twice.has(place++) || !canCount(hand)) continue;
      const mine = sets.map((set) => isOf(set, hand));
      if (!mine.includes(true)) continue;
      // Whoever has many hands is only in some of them: then each hand counts the same.
      const who = hand.names.map((name, seat) => {
        const player = players.whoIs(hand, name);
        return player >= 0 && seatDrawOf(hand, seat) < players.weightOf(player, batch.level) ? player : -1;
      });
      const draws = who.map((player) => (player < 0 ? DRAWS : playerDrawOf(players, player)));
      const seats = sets.map(({ half, among }, k) => who.map((player, seat) => (
        mine[k] && draws[seat] < among && (half === null || players.groupOf(player) % 2 === half) ? player : -1
      )));
      const some = seats.map((list) => list.some((player) => player >= 0));
      if (!some.includes(true) || replay(hand).skipped !== null) continue;
      seats.forEach((list, k) => { if (some[k]) stores[k].add(hand, list); });
    }
  }
  return stores;
}

if (!isMainThread && workerData?.round === "take-count") {
  serve(({ path: from, folder, sets, apart }) => {
    const zip = new Zip(from);
    return (batch) => {
      writeWhole(pieceIn(folder, batch), serialize(countBatch(zip, batch, { sets, apart })));
      return null;
    };
  });
} else if (!isMainThread && workerData?.round === "take-hands") {
  serve(({ path: from, folder, sets, players, tables }) => {
    const zip = new Zip(from), known = Players.open(players);
    useBoards(tables);
    return (batch) => {
      const lists = {}, sizes = [];
      takeBatch(zip, batch, { sets, players: known }).forEach((store, k) => {
        const parts = store.parts({ whole: false });
        sizes.push(Object.fromEntries(Object.entries(parts).map(([name, { length }]) => [name, length])));
        for (const [name, list] of Object.entries(parts)) lists[`${k}/${name}`] = list;
      });
      writeLists(pieceIn(folder, batch), lists, sizes);
      return null;
    };
  });
}

// --- The two rounds --------------------------------------------------------------------------------------------------
/** What tells some hands from others: the zip, what is asked, and the programs that read it. */
function printOf(zip, asked) {
  const hash = createHash("sha256").update(JSON.stringify(asked)), here = new URL("./", import.meta.url),
    file = new Zip(zip);
  for (const { name, crc } of file.entries) hash.update(`${name} ${crc}\n`);
  file.close();
  const programs = ["phh", "cards", "replay", "look", "boards", "players", "situations", "zip"];
  for (const name of [...programs.map((one) => `../${one}`), "model", "store", "take"]) {
    hash.update(readFileSync(new URL(`${name}.mjs`, here)));
  }
  return hash.digest("hex");
}

/** The batches that are not in their folder yet, in threads. */
const goOn = ({ data, folder, batches, threads, each }) => {
  mkdirSync(folder, { recursive: true });
  const left = batches.filter((batch) => !existsSync(pieceIn(folder, batch)));
  let done = batches.length - left.length;
  return shareOut({ worker: fileURLToPath(import.meta.url), data: { ...data, folder }, jobs: left, threads,
    each: () => each(++done, batches.length) });
};

/** Up to which number of a draw there are at least so many hands. */
function leastFor(draws, hands) {
  let all = 0;
  for (let k = 0; k < DRAWS; k++) if ((all += draws[k]) >= hands) return k + 1;
  return DRAWS;
}

/**
 * `sets`, if they are not those of the plan; `files`, how many go in each batch; `apart`, as in reading.mjs; and
 * `tables`, a file with the flops and turns, so as not to work them out again. `each(round, done, all)` is told how it
 * goes.
 */
export async function take({ zip, out, threads = 1, sets = SETS, files = 40, apart = false,
  tables = path.join(out, "mesas.bin"), each = () => {} }) {
  const sites = [...new Set(sets.flatMap((set) => set.sites))], print = printOf(zip, { sets, files, apart });
  const folder = path.join(out, "manos"), place = (name) => path.join(folder, name), index = place("manos.bin"),
    fileOf = (k) => place(`juego-${k + 1}.bin`);
  /** What is there already, if it is of these hands. */
  const open = () => {
    try {
      const { print: other, players, sets: asked, ...rest } = deserialize(readFileSync(index));
      if (other !== print) return null;
      const placed = asked.map((set, k) => ({ ...set, file: fileOf(k) }));
      return { print, players: Players.open(players), sets: placed, ...rest };
    } catch {
      return null;
    }
  };
  const keep = (what) => writeWhole(index, serialize(
    { ...what, players: what.players.copy(), sets: what.sets.map((set) => ({ ...set, file: undefined })) }));
  let known = open();
  if (known?.whole) return known;
  if (known === null && existsSync(place("de-quien.txt")) && readFileSync(place("de-quien.txt"), "utf8") !== print)
    rmSync(folder, { recursive: true });
  mkdirSync(folder, { recursive: true });
  writeWhole(place("de-quien.txt"), print);

  if (known === null) {
    const batches = batchesOf(zip, sites, files), first = place("primera"), players = new Players(apart), damaged = [],
      found = [];
    await goOn({ data: { round: "take-count", path: zip, sets, apart }, folder: first, batches, threads,
      each: (done, all) => each(1, done, all) });
    for (const batch of batches) {
      const { census, damaged: broken, draws } = deserialize(readFileSync(pieceIn(first, batch)));
      players.add(census, batch);
      damaged.push(...broken);
      found.push(draws);
    }
    players.decide();
    const brought = sets.map(() => new Float64Array(DRAWS));
    for (const batch of batches) if (players.isMain(batch.level))
      broughtBy(deserialize(readFileSync(pieceIn(first, batch))), batch, players, sets, brought);
    const asked = sets.map((set, k) => {
      const all = new Float64Array(DRAWS);
      batches.forEach(({ level }, b) => {
        if (players.isMain(level)) found[b][k].forEach((n, draw) => { all[draw] += n; });
      });
      return { ...set, among: leastFor(brought[k], set.hands), least: leastFor(all, set.hands),
        there: all.reduce((a, b) => a + b, 0), file: fileOf(k) };
    });
    known = { print, players, batches: without(damaged, batches), damaged, sets: asked };
    keep(known);
    rmSync(first, { recursive: true });
  }

  const second = place("segunda"), { players, batches } = known;
  openBoards(tables);
  await goOn({
    data: { round: "take-hands", path: zip, sets: known.sets, players: players.share(), tables: boards() },
    folder: second, batches, threads, each: (done, all) => each(2, done, all),
  });
  keepBoards(tables);
  const pieces = batches.map((batch) => pieceIn(second, batch)),
    sizes = pieces.map((piece) => readLists(piece, "nothing").note);
  known.sets.forEach((set, k) => { // one after another, so as not to have them all in memory
    const all = {}, store = new Store();
    for (const size of sizes) for (const [name, length] of Object.entries(size[k]))
      all[name] = (all[name] ?? 0) + length;
    store.expect(all);
    for (const piece of pieces) store.join(readLists(piece, `${k}/`).lists);
    writeLists(set.file, store.parts({ whole: false }));
    const people = store.who.length, seats = store.rowWho.length + [...store.did.values()].reduce((a, b) => a + b, 0);
    Object.assign(set, { taken: store.hands, decisions: store.decisions, people, each: seats / Math.max(1, people) });
  });
  known.whole = true;
  keep(known);
  rmSync(second, { recursive: true });
  return known;
}
