// Compares the invented people with those of the big zip of real hands, and answers the four questions of the plan.
//
//   node compare.mjs --zip FILE [--out FOLDER] [--threads 3] [--sites PS,PTY] [--sample 0.02] [--people today]
//                    [--anyway] [--made-up]
//
// It goes over the hands twice: first to see whether they are read well and who plays, and then to count and to ask the
// invented people. If it is stopped, the same command goes on from where it was. What comes out, and what each option
// does, is in README.md.
import { createHash } from "node:crypto";
import {
  appendFileSync, existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, statSync, truncateSync, writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { deserialize, serialize } from "node:v8";
import { LIMITS } from "./answers.mjs";
import { boardTables } from "./boards.mjs";
import { figuresOf, firstChecks, labFigures } from "./figures.mjs";
import { NUMBERS } from "./people.mjs";
import { SITES } from "./phh.mjs";
import { Players } from "./players.mjs";
import { batchesOf, firstRound, isLaunched, Reading, without } from "./reading.mjs";
import { reportOf } from "./report.mjs";
import { secondRound, Sums } from "./situations.mjs";
import { Zip } from "./zip.mjs";

/** The people take long to answer: they do it in this many hands of the main group, at most. */
const LOOKED = 2_000_000;
const HERE = new URL(".", import.meta.url);
/** What comes out, and where it is written down how far it has got. */
const FILES = {
  report: "informe.txt", figures: "cifras.json", boxes: "casillas.json", rows: "rios.bin", bets: "chicas.bin", players: "jugadores.jsonl",
  kept: "muestra.jsonl.gz", saved: "a-medias.bin",
};

const sum = (list) => list.reduce((a, b) => a + b, 0);
const thousands = (x) => x.toLocaleString("en-US");
const minutes = (seconds) => (seconds < 90 ? `${Math.ceil(seconds)} segundos` : `${Math.round(seconds / 60)} minutos`);

/** Tells now and then how a round goes, and how long it will still take: some batches cost more than others. */
function progress(say, what, costs, every, done = 0) {
  const all = sum(costs), before = sum(costs.slice(0, done)), began = Date.now();
  let told = began, gone = before;
  return () => {
    gone += costs[done++];
    if (Date.now() - told < 1000 * every || done === costs.length) return;
    told = Date.now();
    const left = ((told - began) / 1000 / (gone - before)) * (all - gone);
    say(`${what}: ${Math.floor((100 * gone) / all)} %. Faltan unos ${minutes(left)}.`);
  };
}

/** The first check of the plan: the hands that go with the program, whose answers are known. They were made by the first people. */
async function tryKnown({ threads, tables, say }) {
  say("Pruebo el programa con manos fabricadas, cuyas respuestas se saben.");
  const known = [];
  for (const { name, zip, right } of JSON.parse(readFileSync(new URL("known/answers.json", HERE)))) {
    // The players of those tables change every 75 hands, so batches of three files do not cut anybody's memory.
    const path = fileURLToPath(new URL(`known/${zip}`, HERE)), sums = new Sums();
    const { batches, players } = await firstRound({ path, threads, files: 3 }), each = (result, batch) => sums.add(result, batch);
    await secondRound({ path, batches, threads, players: players.share(), tables, least: 1000, people: "73901f3", each });
    known.push({ name, got: labFigures(sums), right });
  }
  return known;
}

/** The first round, again if some site has to go out or if the names do not come back. */
async function readAll({ path, sites, threads, madeUp, say, every }) {
  let asked = sites, out = [], apart = false;
  for (let what = "Primera vuelta"; ; what = "Primera vuelta otra vez") {
    const costs = batchesOf(path, asked).map(({ files }) => files.length);
    if (costs.length === 0) throw new Error("en ese zip no hay manos de esos sitios");
    const first = { ...await firstRound({ path, threads, sites: asked, apart, each: progress(say, what, costs, every) }), out };
    if (madeUp) return first;
    const bad = first.reading.checks().filter(({ check, ok }) => check === "2" && ok === false).map(({ site }) => site);
    if (bad.length > 0 && bad.length < asked.length) {
      say(`${bad.join(", ")}: se saltan más de ${LIMITS.checks.skipped} manos de cada 100. Lo repito sin eso.`);
      out = [...out, ...bad];
      asked = asked.filter((site) => !bad.includes(site));
    } else if (!apart && first.players.withHands(LIMITS.checks.hands) < LIMITS.checks.players) {
      say("Los nombres no se repiten de un archivo a otro. Lo repito como si cada archivo tuviera otra gente.");
      apart = true;
    } else return first;
  }
}

/** What tells one comparison from another: the hands, the options that change the figures, and the program itself. */
function printOf(path, options) {
  const hash = createHash("sha256").update(JSON.stringify(options)), zip = new Zip(path);
  for (const { name, crc } of zip.entries) hash.update(`${name} ${crc}\n`);
  zip.close();
  for (const name of readdirSync(HERE).filter((file) => file.endsWith(".mjs")).sort()) hash.update(readFileSync(new URL(name, HERE)));
  return hash.digest("hex");
}

/** Writes a file at once, so that nobody finds it half done. */
function writeWhole(file, content) {
  writeFileSync(`${file}.new`, content);
  renameSync(`${file}.new`, file);
}
/** What was written down when it was stopped, or null if there is nothing or if it cannot be read. */
function openSaved(file, say) {
  if (!existsSync(file)) return null;
  try {
    return deserialize(readFileSync(file));
  } catch {
    say("Lo que había a medias en esa carpeta no se puede leer. Empiezo de nuevo.");
    return null;
  }
}
/** Some figures with four decimals, that are more than enough. */
const rounded = (value) => JSON.parse(JSON.stringify(value, (_, x) => (Number.isFinite(x) && !Number.isInteger(x) ? +x.toFixed(4) : x)));
const listed = ({ names, sizes, numbers }) => ({
  sides: Object.fromEntries(names.map((name, k) => [name, sizes[k]])), numbers: Array.from(numbers, (x) => +x.toFixed(4)),
});

/** The numbers that a file was left with. */
function numbersOf(file) {
  const bytes = readFileSync(file);
  return new Float32Array(bytes.buffer, bytes.byteOffset, bytes.length / 4);
}

/** What stays where the data are: the sums by group of players, and the players one by one. */
function writeTheRest(place, { sums, players }) {
  const about = "What the players weigh, added up. Each list has a number for each place in all its sides, and the last side is the one that "
    + "changes first. situations.mjs and tally.mjs say what each side is.";
  const sites = Object.fromEntries([...sums.sites].map(([site, { boxes, small }]) => {
    const { weighted } = sums.countsOf((folder) => folder.site === site && players.isMain(folder.level)).small;
    return [site, { boxes: listed(boxes), smallBets: listed(weighted), nineInSmallBets: listed(small) }];
  }));
  writeWhole(place(FILES.boxes), JSON.stringify({ about, sites }));

  const file = place(FILES.players), lines = [], flush = () => appendFileSync(file, lines.splice(0).join(""));
  writeFileSync(file, "");
  for (const row of sums.ledger.rows(players)) if (lines.push(`${JSON.stringify(rounded(row))}\n`) === 10_000) flush();
  flush();
}

/**
 * Everything, from the zip to the report. It gives the figures. `say` gets what there is to tell; `every`, how many seconds
 * go by from one time to the next that it tells how it goes and writes down where it is; and `watch` is called after each
 * batch.
 */
export async function compare({
  zip: path, out, threads = 3, sites = SITES, sample = null, people = "today", madeUp = false, anyway = false,
  say = console.log, every = 60, tables = boardTables(), watch = () => {},
}) {
  const began = Date.now(), print = printOf(path, { sites, sample, people, madeUp }), place = (name) => join(out, name);
  /** These grow batch by batch. `lengths`: how long they were when it was last written down where it is. */
  const files = [FILES.rows, FILES.bets, FILES.kept].map(place);
  const sizes = () => files.map((file) => (existsSync(file) ? statSync(file).size : 0));
  let first, known, sums, next = 0, lengths = files.map(() => 0);

  mkdirSync(out, { recursive: true });
  let saved = openSaved(place(FILES.saved), say);
  if (saved && (saved.print !== print || sizes().some((size, k) => size < saved.lengths[k]))) {
    say("Lo que había a medias en esa carpeta era de otras manos, de otras opciones o de otro programa. Empiezo de nuevo.");
    saved = null;
  }
  if (saved) {
    ({ known, next, lengths } = saved);
    const { asked, damaged, out: left } = saved;
    first = {
      batches: without(damaged, batchesOf(path, asked)), players: Players.open(saved.players),
      reading: new Reading(asked).join(saved.reading), damaged, out: left,
    };
    sums = new Sums(saved.sums);
    saved = null; // so that its memory is free
    say(`Sigo donde se quedó: ${thousands(next)} tandas hechas de ${thousands(first.batches.length)}.`);
  } else {
    known = madeUp ? null : await tryKnown({ threads, tables, say });
    first = await readAll({ path, sites, threads, madeUp, say, every });
    sums = new Sums();
    for (const file of files) writeFileSync(file, "");
  }
  files.forEach((file, k) => truncateSync(file, lengths[k])); // what was written after that does not count
  const { batches, players, reading, damaged } = first, shared = players.share();

  const save = () => {
    lengths = sizes();
    writeWhole(place(FILES.saved), serialize({
      print, known, asked: reading.asked, players: players.copy(), reading: reading.result(), damaged, out: first.out,
      next, sums: sums.parts(), lengths,
    }));
  };
  const finish = (all) => {
    const figures = rounded(all);
    writeWhole(place(FILES.figures), `${JSON.stringify(figures, null, 1)}\n`);
    writeWhole(place(FILES.report), reportOf(figures, reading.text()));
    return figures;
  };

  const checks = firstChecks({ known, checks: reading.checks(), out: first.out, madeUp });
  if (!madeUp && !anyway && checks.some(({ ok }) => ok === false)) {
    save(); // with --anyway it goes on from here
    say(`Falla una comprobación y no sigo: mira ${place(FILES.report)}. Para seguir de todos modos, la misma orden con --anyway.`);
    return finish({ madeUp, stopped: true, checks, damaged });
  }

  const main = sum(players.all.filter((_, k) => players.main[k]));
  const least = Math.min(1000, Math.ceil(1000 * (sample ?? LOOKED / Math.max(1, main)) - 1e-9));
  if (next === 0) {
    save();
    say(`Cuentan ${thousands(main)} manos del grupo principal. Las personas contestan en ${thousands(least)} de cada 1,000.`);
  }
  // A hand where the people answer takes ten times as long as one that is only counted.
  const costs = batches.map(({ level, files: some }) => some.length * (players.isMain(level) ? 1 + least / 100 : 1));
  const tell = progress(say, "Segunda vuelta", costs, every, next);
  let written = Date.now(), failed = false;
  await secondRound({
    path, batches, next, threads, players: shared, tables, least, people,
    each(result, batch) {
      if (result.failed && !failed) say(`Las personas no han podido contestar: ${result.failed}. Sigo con las demás manos.`);
      failed ||= result.failed !== null;
      sums.add(result, batch);
      [result.rows, result.bets, result.kept].forEach((list, k) => {
        appendFileSync(files[k], new Uint8Array(list.buffer, list.byteOffset, list.byteLength));
      });
      next++;
      if (Date.now() - written >= 1000 * every && next < batches.length) {
        save();
        written = Date.now();
      }
      tell();
      watch(next, batches.length);
    },
  });

  const [rows, bets] = files.map((file, k) => (k < 2 ? numbersOf(file) : null));
  const figures = finish(figuresOf({ first, sums, rows, bets, known, least, people, madeUp }));
  writeTheRest(place, { sums, players });
  rmSync(place(FILES.saved), { force: true });
  say(`Hecho en ${minutes((Date.now() - began) / 1000)}. El informe está en ${place(FILES.report)}.`);
  return figures;
}

/** The options of the command, or what is wrong with them. */
function optionsOf(words) {
  const text = { type: "string" }, yes = { type: "boolean", default: false };
  const { values } = parseArgs({
    args: words,
    options: {
      zip: text, out: { ...text, default: "outputs/real-hands" }, threads: { ...text, default: "3" }, sites: { ...text, default: SITES.join(",") },
      sample: text, people: { ...text, default: "today" }, anyway: yes, "made-up": yes,
    },
  });
  const asked = values.sites.toUpperCase().split(","), threads = Number(values.threads), sample = values.sample === undefined ? null : Number(values.sample);
  if (values.zip === undefined) throw new Error("falta --zip");
  if (!asked.every((site) => SITES.includes(site))) throw new Error(`--sites: algunos de ${SITES.join(",")}`);
  if (!(Number.isInteger(threads) && threads > 0)) throw new Error("--threads: un número");
  if (sample !== null && !(sample > 0 && sample <= 1)) throw new Error("--sample: más de 0 y como mucho 1");
  if (!(values.people in NUMBERS)) throw new Error(`--people: ${Object.keys(NUMBERS).join(" o ")}`);
  const sites = SITES.filter((site) => asked.includes(site));
  return { zip: values.zip, out: values.out, threads, sites, sample, people: values.people, anyway: values.anyway, madeUp: values["made-up"] };
}

if (isLaunched(import.meta.url)) {
  let options = null;
  try {
    options = optionsOf(process.argv.slice(2));
  } catch (error) {
    console.error(`${error.message}\nnode compare.mjs --zip ARCHIVO [--out CARPETA] [--threads 3] [--sites PS,PTY] [--sample 0.02] [--people today] [--anyway] [--made-up]`);
    process.exitCode = 2;
  }
  if (options !== null && (await compare(options)).stopped) process.exitCode = 1;
}
