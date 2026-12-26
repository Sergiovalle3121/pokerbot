// The people measured in real hands, from the zip to the three files that are used: everything, in order.
//
//   node measured.mjs --zip FILE --out FOLDER [--threads 3] [--hands 300000] [--made-up]
//
// It begins by trying itself with people that are known, and stops if it does not find them. If it is stopped, the same
// command goes
// on from where it was. Everything in the folder `hojas` is of real players and stays there; the three files next to it
// have
// nothing of anybody. `--made-up` is for hands that are not real: it takes all of them for everything, and passes no
// judgement.
// The plan is docs/encargo-gente-medida.md, and the limits are in judge.mjs.
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { deserialize, serialize } from "node:v8";
import { SITES } from "../phh.mjs";
import { firstRound, isLaunched } from "../reading.mjs";
import {
  choose, comparisonOf, eachDecision, fitAll, likelihoodOf, MOST_CLASSES, pairedWith, pass, playersIn, STARTS, timesOf,
    weightsOf,
  whoIsWho,
} from "./fit.mjs";
import { answerOf, failsOnlyInSpread, judge, likelier, LIMITS, moveFor } from "./judge.mjs";
import { BOX, CELLS, KINDS, partOf, SITS_BEFORE, WHATS } from "./model.mjs";
import { boards, openBoards, keepBoards, Store } from "./store.mjs";
import { SETS, take } from "./take.mjs";
import { bucketOf, countAll, Facts, gather, handsIn } from "./twins.mjs";
import { World } from "./world.mjs";
import { farFromNow, parts, peopleText, readBack, riverTable, riverText, setOf, textOf, VERSION } from "./write.mjs";

/**
 * How many times the hands of a test are looked at to compare the twins: with 60,000 the last street has too few (it is
 * chance).
 */
const LOOKED = 4, DRAWS = 1000;
/**
 * Those who play more may be of other classes: how many there are of each one is counted by how many hands they have.
 */
const CUTS = [30, 100, 300], AS_EVERYBODY = 20;
/** The other two first tables, and how many times the move of each person can be tried. */
const OTHER_TILTS = [2, 25], TRIES = 3;
const FILES = { people: "gente-medida.json", text: "gente-medida.txt", river: "tabla-del-river.json", hidden: "hojas" };
/** What has to come out of the people that are known (section 9 of the plan). */
const PARTS = 10, KNOWN = { hands: 20_000, classes: 5, far: 5, weight: 4, right: 85, twins: 4 };
const HERE = new URL(".", import.meta.url), sum = (list) => list.reduce((a, b) => a + b, 0);

const programOf = () => {
  const hash = createHash("sha256");
  for (const folder of ["../", "./"]) {
    const names = readdirSync(new URL(folder, HERE)).filter((name) => name.endsWith(".mjs")).sort();
    for (const name of names) hash.update(readFileSync(new URL(folder + name, HERE)));
  }
  return hash.digest("hex").slice(0, 16);
};

/** Tells every minute how something goes, if it takes long. `tell(done, all)` is what it is told. */
async function during(say, what, every, work) {
  let how = "";
  const clock = setInterval(() => say(`${what}: ${how || "sigo"}.`), 1000 * every);
  say(`${what}.`);
  try {
    return await work((done, all) => { how = `${Math.floor((100 * done) / all)} %`; });
  } finally {
    clearInterval(clock);
  }
}

/** Does something once: if it is already in its file, of the same hands and the same program, that is what it gives. */
function keeper(folder, print) {
  return async (name, make) => {
    const file = path.join(folder, `${name}.bin`);
    if (existsSync(file)) {
      try {
        const kept = deserialize(readFileSync(file));
        if (kept.print === print) return kept.value;
      } catch { /* it is half done, or of another version: again */ }
    }
    const value = await make();
    writeFileSync(`${file}.new`, serialize({ print, value }));
    renameSync(`${file}.new`, file);
    return value;
  };
}

// --- People that are known
// --------------------------------------------------------------------------------------------

/** What `parts` gives, in memory that the threads share. */
export function shared(parts) {
  return Object.fromEntries(Object.entries(parts).map(([name, list]) => {
    const copy = new list.constructor(new SharedArrayBuffer(list.byteLength));
    copy.set(list);
    return [name, copy];
  }));
}

/**
 * How far a class is from the people that it should be, after the flop, in points, by box and part of the hands: the
 * same as in
 * test/measured-fit.test.mjs. `truth` is one of those of `World`.
 */
function farFromTruth({ table: does }, { table: did, times }) {
  const places = new Map();
  let far = 0, n = 0;
  for (let cell = SITS_BEFORE * KINDS; cell < CELLS; cell++) {
    if (times[cell] === 0) continue;
    const key = PARTS * BOX[(cell / KINDS) | 0] + partOf(cell % KINDS), off = places.get(key) ?? [0, 0, 0];
    for (let j = 0; j < WHATS; j++) off[j] += did[WHATS * cell + j] - times[cell] * does[WHATS * cell + j];
    places.set(key, off);
    n += times[cell];
  }
  for (const off of places.values()) far += Math.max(...off.map(Math.abs));
  return (100 * far) / n;
}

/**
 * Test 4: people of five kinds that were made here. Are they found, who is who, and are the cards that are seen of any
 * use?
 */
export async function tryPeople({ folder, threads, hands = KNOWN.hands, each }) {
  const crowd = { crowd: "five", players: 600, seed: 1 }, world = new World(crowd), store = new Store();
  for (let k = 0; k < hands; k++) {
    const hand = world.hand();
    store.add(hand, hand.who);
  }
  const all = Store.open(shared(store.parts())), K = KNOWN.classes, print = JSON.stringify({ ...crowd, hands });
  const jobs = [1, 2].flatMap((seed) => [{ K, seed }, { K, seed, blind: true }]);
  let done = 0;
  const fits = await fitAll({ store: all, jobs, folder, print, threads, each: () => each(++done, jobs.length + 2) });
  const kindOf = (player) => world.people[all.who[player]].kind, shares = world.truth.map(() => 0);
  for (let p = 0; p < all.size; p++) shares[kindOf(p)] += 1 / all.size;
  const classes = world.truth.map(({ table, times }) =>
    ({ table: table.map((x, k) => (times[(k / WHATS) | 0] > 0 ? x / times[(k / WHATS) | 0] : 1 / WHATS)) }));
  const times = world.truth.reduce((most, one) => most.map((x, k) => x + one.times[k]), new Float64Array(CELLS));
  const against = (fit) => {
    const pairs = pairedWith({ classes, alpha: shares }, fit, times);
    const far = sum(pairs.map((c, k) => shares[k] * farFromTruth(fit.classes[c], world.truth[k])));
    let right = 0;
    for (let p = 0; p < all.size; p++) {
      const mine = fit.share.subarray(p * K, p * K + K);
      if (mine.indexOf(Math.max(...mine)) === pairs[kindOf(p)]) right += 100 / all.size;
    }
    return { far, right, weight: 100 * Math.max(...pairs.map((c, k) => Math.abs(fit.alpha[c] - shares[k]))) };
  };
  const seen = against(fits.best((job) => job.K === K && !job.blind)),
    blind = against(fits.best((job) => job.K === K && job.blind));
  const ok = seen.far <= KNOWN.far && seen.weight <= KNOWN.weight && seen.right >= KNOWN.right && blind.far > seen.far;
  return { ...seen, blind: blind.far, ok };
}

/**
 * Test 5: learns from half of the players of the hands that go with the program, and looks at the twins of the other
 * half.
 */
export async function tryTwins({ folder, threads, classes = 4, each }) {
  const zip = fileURLToPath(new URL("../known/flex-20000.zip", import.meta.url)), hands = path.join(folder,
    "conocidas.bin");
  const { batches, players } = await firstRound({ path: zip, threads, files: 3 }), known = players.share();
  await gather({ path: zip, batches, players: known, sets: [{ sites: [...SITES], least: DRAWS }], paths: [hands],
    threads });
  each(1, 4);
  const store = new Store();
  for (const hand of handsIn(hands)) {
    store.add(hand, hand.names.map((name) => {
      const player = players.whoIs(hand, name);
      return player >= 0 && players.groupOf(player) % 2 === 0 ? player : -1;
    }));
  }
  each(2, 4);
  const all = Store.open(shared(store.parts())), jobs = [{ K: classes, seed: 1 }];
  const fits = await fitAll({ store: all, jobs, folder: path.join(folder, "conocidas"), print: "flex", threads }),
    fit = fits.open(jobs[0]);
  each(3, 4);
  const game = { classes: fit.classes, ...castOf(all, fit, players) };
  const [real, twins] = await countAll({ jobs: [{ hands }, { hands, game, times: 3 }], players: known, tables: boards(),
    threads });
  const { must } = judge(real, twins, 1), { points, margin } = must[0];
  return { far: points, margin, ok: points !== null && points <= KNOWN.twins, must };
}

// --- The parts
// ---------------------------------------------------------------------------------------------------------

/**
 * How many there are of each class, by how many hands the players have: `rows` and `cuts` of the `Casting` of the
 * twins.
 */
function castOf(store, { share, alpha }, players) {
  const K = alpha.length, rows = [...CUTS, 0].map(() => alpha.map((part) => AS_EVERYBODY * part));
  for (let p = 0; p < store.size; p++) {
    const row = rows[bucketOf(CUTS, players.handsOf(store.who[p], 0))];
    for (let c = 0; c < K; c++) row[c] += share[p * K + c];
  }
  return { rows, cuts: CUTS };
}

/** The logarithm of each player with some classes, his decisions and his group, for `likelier`. */
function likelyOf(store, players, mine, theirs) {
  const decisions = new Float64Array(store.size), groups = Array.from(store.who, (player) => players.groupOf(player));
  eachDecision(store, (player, sit, out, times) => { decisions[player] += times; });
  return { mine: likelihoodOf(store, mine).each, theirs: likelihoodOf(store, theirs).each, decisions, groups };
}

/**
 * The first test, and the only thing that can be mended: if all that fails is how much players differ, each person
 * moves a little, more or
 * less until they differ as much as the real ones. `play(move, turn)` gives the twins with a move. Gives the last
 * `verdict` and `move`.
 */
export async function mended(real, alike, play, which = (must) => must) {
  const first = judge(real, alike, 1);
  let verdict = first, move = null;
  for (let turn = 1; turn <= TRIES && failsOnlyInSpread(which(verdict.must)); turn++) {
    move = moveFor(verdict.spreads, verdict.others, move && { move, twins: first.others });
    verdict = judge(real, await play(move, turn), 1);
  }
  return { verdict, move };
}

/** With the same classes, how many players of other sites are of each one. */
export function mixtureOf(store, fit) {
  const { ln } = pass(store, fit.classes, new Float64Array(store.size * fit.alpha.length));
  let alpha = fit.alpha, made = null;
  for (let turn = 0; turn < 50; turn++) {
    made = whoIsWho(ln, alpha);
    alpha = made.alpha;
  }
  return weightsOf(store, { share: made.share, alpha });
}

/** The sets of the plan with so many hands; and for hands that are not real, all of them, whatever their day is. */
const setsFor = (hands, madeUp) => SETS.map((set) => ({
  ...set, hands: set.name.startsWith("ajuste") ? hands : Math.ceil(hands / 5),
    ...(madeUp ? { sites: [...SITES], from: 0, to: 31, half: set.half ?? 1 } : {}),
}));

/**
 * Everything. `say` is told how it goes, every so many seconds if it takes long. `tries` are the two tests that go
 * first, or null.
 * `tables`, a file with the flops and turns. Gives what is in the text.
 */
export async function measure({
  zip, out, threads = 3, hands = 300_000, madeUp = false, tries = { people: tryPeople, twins: tryTwins },
    starts = STARTS, most = MOST_CLASSES,
  tables = path.join(out, FILES.hidden, "mesas.bin"), say = console.log, every = 60,
}) {
  const hidden = path.join(out, FILES.hidden), place = (name) => path.join(hidden, name), program = programOf(),
    go = (what, work) => during(say, what, every, work);
  mkdirSync(hidden, { recursive: true });
  openBoards(tables);

  if (tries !== null) {
    const once = keeper(hidden, program), people = await once("prueba-gente", () =>
      go("Me pruebo con gente fabricada que se conoce", (each) => (
      tries.people({ folder: place("gente-conocida"), threads, each })
    )));
    say(`Me equivoco ${people.far.toFixed(1)} puntos (como mucho ${KNOWN.far}) y pongo a ${people.right.toFixed(0)} de cada 100 en su clase.`);
    if (!people.ok) throw new Error("no encuentro bien a la gente que se conoce: paro aquí, sin mirar las manos");
    const twins = await once("prueba-gemelos", () => go("Me pruebo con las manos fabricadas que vienen con el programa",
      (each) => (
      tries.twins({ folder: hidden, threads, each })
    )));
    say(`Los gemelos se separan ${twins.far?.toFixed(1)} puntos (como mucho ${KNOWN.twins}).`);
    if (!twins.ok) throw new Error("los gemelos de las manos conocidas no juegan como ellas: paro aquí, sin mirar las manos");
    keepBoards(tables);
  }

  // The hands: once in numbers, for the fits, and those of the tests also as they are, to count them and to play them
  // again.
  const taken = await go("Leo las manos", (each) => take({
    zip, out: hidden, threads, sets: setsFor(hands, madeUp), tables, each: (round, done, all) =>
      each((round - 1) * all + done, 2 * all),
  }));
  const [forA, first, second, third, forB] = taken.sets, { players } = taken, known = players.share();
  const thousands = (x) => x.toLocaleString("en-US");
  for (const { name, there, taken: some, decisions, people, each } of taken.sets) {
    say(`  ${name}: ${thousands(some)} manos de las ${thousands(there)} que hay; ${thousands(people)} jugadores, con ${each.toFixed(0)} manos cada uno; ${thousands(decisions)} decisiones.`);
    if (decisions === 0) throw new Error(`no hay ninguna mano para ${name}: al zip le faltan sitios o días`);
  }
  const once = keeper(hidden, `${taken.print} ${program} ${starts} ${most}`), tests = [first, second, third],
    paths = tests.map((_, k) => place(`prueba-${k + 1}.bin`));
  const looked = await once("manos-de-pruebas", () => go("Aparto las manos de las pruebas", (each) => gather({
    path: zip, batches: taken.batches, players: known,
      sets: tests.map((set) => ({ ...set, least: Math.min(DRAWS, LOOKED * set.least) })), paths, threads, each,
  })));

  // The classes of A, and how many.
  const seeds = Array.from({ length: starts }, (_, k) => k + 1), jobsOf = (K, more = {}) =>
    seeds.map((seed) => ({ K, seed, ...more }));
  const fitted = (what, set, jobs) => {
    let done = 0;
    return go(what, (each) => fitAll({ store: Store.open(set.file), jobs, folder: place(set.name.replace(" ", "-")),
      print: taken.print, threads, each: () => each(++done, jobs.length) }));
  };
  const all = Array.from({ length: most }, (_, k) => k + 1), atFirst = await fitted("Ajusto las clases", forA,
    all.flatMap((K) => jobsOf(K)));
  const storeA = Store.open(forA.file), storeTest = Store.open(first.file), candidates = all.map((K) =>
    atFirst.best((job) => job.K === K));
  const { K, held } = choose(candidates, storeTest), fit = candidates[K - 1], everybody = candidates[0];
  say(`Salen ${K} ${K === 1 ? "clase" : "clases"}.`);
  const others = await fitted("Ajusto lo mismo sin ver ninguna carta, y con otros dos arranques", forA, [
    // Only the first table is another one: with another seed the classes would be others anyway.
    ...jobsOf(K, { blind: true }), ...OTHER_TILTS.map((tilt) => ({ K, seed: fit.job.seed, tilt })),
  ]);
  const likely = [
    ...(K > 1 ? [likelier("más probable que la tabla de todos, por decisión", LIMITS.likelier,
      likelyOf(storeTest, players, fit, everybody), 1)] : []),
    likelier("más probable que sin ver las cartas, por decisión", LIMITS.seeing, likelyOf(storeTest, players, fit,
      others.best(({ blind }) => blind)), 1),
  ];

  // The first test, and what can be mended.
  const made = setOf("medida", fit, weightsOf(storeA, fit), playersIn(storeA, fit)),
    gameA = { classes: made.clases.map(readBack), ...castOf(storeA, fit, players) };
  const count = async (name, hand, game) => new Facts().add(await once(name, async () => (
    await go(game ? "Juegan los gemelos" : "Cuento las manos reales", () =>
      countAll({ jobs: [{ hands: hand, game }], players: known, tables: boards(), threads }))
  )[0].parts()));
  const pair = async (k, name, game) => {
    // Both at once, if there is anything to do.
    const missing = [[`reales-${k + 1}`], [name, game]].filter(([file]) => !existsSync(place(`${file}.bin`)));
    if (missing.length === 2) {
      const [real, twins] = await go(`Cuento las manos de la prueba ${k + 1} y juegan sus gemelos`, () => (
        countAll({ jobs: [{ hands: paths[k] }, { hands: paths[k], game }], players: known, tables: boards(), threads })
      ));
      return [new Facts().add(await once(missing[0][0], () => real.parts())),
        new Facts().add(await once(name, () => twins.parts()))];
    }
    return [await count(`reales-${k + 1}`, paths[k]), await count(name, paths[k], game)];
  };
  const [real, alike] = await pair(0, "gemelos-1", gameA);
  const { verdict, move } = await mended(real, alike, (moving, turn) => count(`gemelos-1-movidos-${turn}`, paths[0],
    { ...gameA, move: moving }));
  const results = [{ name: "Prueba 1: otros jugadores, los mismos sitios y días", hands: looked[0], ...verdict,
    must: [...verdict.must, ...likely] }];
  const mueve = move && { entra: move.enters, se_retira: move.folds };

  // The classes of the exam, from the other half of the players, with nothing changed. And their test, with the players
  // of A.
  const fitsB = await fitted("Ajusto las clases del examen con la otra mitad", forB, jobsOf(K)),
    fitB = fitsB.best((job) => job.K === K), storeB = Store.open(forB.file);
  const madeB = setOf("medida B", fitB, weightsOf(storeB, fitB), playersIn(storeB, fitB)),
    gameB = { classes: madeB.clases.map(readBack), ...castOf(storeB, fitB, players), move };
  const exam = judge(real, await count("gemelos-B", paths[0], gameB), 0);

  // The other two, that are looked at once and change nothing.
  for (const [k, name] of [[1, "Prueba 2: otros jugadores y otros días"], [2, "Prueba 3: otros sitios"]]) {
    const [there, copies] = await pair(k, `gemelos-${k + 1}`, { ...gameA, move });
    results.push({ name, hands: looked[k], ...judge(there, copies, tests[k].half) });
  }
  results.push({ name: "Las clases del examen, con los jugadores de las otras", hands: looked[0], ...exam });

  const answers = results.map(({ must }) => answerOf(must)); // whoever cannot be judged does not pass
  const wrong = (from) => answers.some(({ ok }, k) => ok !== true && results[k].name.startsWith(from));
  const verdictOf = { fails: wrong("Prueba 1") || wrong("Prueba 2"), otherSites: wrong("Prueba 3"),
    exam: wrong("Las clases del examen") };
  const river = riverTable(fit), changes = OTHER_TILTS.map((tilt) => {
    const other = others.best((job) => job.tilt === tilt && !job.blind && job.K === K), pairs = pairedWith(fit, other);
    return { tilt, pairs, classes: other.classes };
  });
  const about = {
    madeUp, k: K, held, comparison: K > 1 ? comparisonOf(fit, fitB) : null, results, answers, verdict: verdictOf, move,
    sets: { A: { made, fit }, B: { made: madeB, fit: fitB } }, everybody, changes, river: farFromNow(river),
      times: timesOf(fit),
    otherSites: verdictOf.otherSites && third.decisions > 0 ? mixtureOf(Store.open(third.file), fit) : null,
  };
  const file = {
    version: VERSION, k: K, ...(madeUp ? { inventada: true,
      aviso: "No es gente real: sale de manos fabricadas, para probar." } : { vale: !verdictOf.fails }),
    juegos: { A: { ...made, mueve }, B: { ...madeB, mueve } },
  };
  if (about.otherSites) {
    const { players: each, table, end } = about.otherSites;
    file.otros_sitios = { jugadores: parts(each), en_la_mesa: parts(table), en_el_final: parts(end) };
  }
  const text = textOf(about);
  writeFileSync(path.join(out, FILES.people), peopleText(file));
  writeFileSync(path.join(out, FILES.river), riverText(river));
  writeFileSync(path.join(out, FILES.text), text);
  say(`Hecho. ${madeUp ? "Son manos fabricadas: no dice nada de la gente." : verdictOf.fails ? "No pasa los límites: no se usa." : "Pasa los límites."} Lee ${path.join(out, FILES.text)}.`);
  return { about, file, text };
}

if (isLaunched(import.meta.url)) {
  const { values } = parseArgs({
    options: {
      zip: { type: "string" }, out: { type: "string" }, threads: { type: "string", default: "3" },
        hands: { type: "string", default: "300000" },
      "made-up": { type: "boolean", default: false },
    },
  });
  const threads = Number(values.threads), hands = Number(values.hands);
  if (!values.zip || !values.out || !(threads >= 1) || !(hands >= 1)) {
    console.error("node measured.mjs --zip ARCHIVO --out CARPETA [--threads 3] [--hands 300000] [--made-up]");
    process.exitCode = 2;
  } else {
    try {
      await measure({ zip: values.zip, out: values.out, threads, hands, madeUp: values["made-up"] });
    } catch (error) {
      console.error(`No he podido terminar: ${error.message}.`);
      process.exitCode = 1;
    }
  }
}
