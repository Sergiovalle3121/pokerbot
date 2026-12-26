// The whole program, from the zip to the report, with made-up hands whose truth is known (see fake.mjs and truth.mjs).
import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
  closeSync, copyFileSync, existsSync, mkdtempSync, openSync, readdirSync, readFileSync, rmSync, symlinkSync, unlinkSync, writeFileSync, writeSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { gunzipSync } from "node:zlib";
import { boardTables } from "../boards.mjs";
import { compare } from "../compare.mjs";
import { parseFile } from "../phh.mjs";
import { reportOf } from "../report.mjs";
import { handFiles, Zip } from "../zip.mjs";
import { check } from "./truth.mjs";

const FEW = fileURLToPath(new URL("few/hands.zip", import.meta.url)), truth = JSON.parse(readFileSync(new URL("few/truth.json", import.meta.url)));
const place = mkdtempSync(path.join(tmpdir(), "compare-")), tables = boardTables(), quiet = () => {};
test.after(() => rmSync(place, { recursive: true, force: true }));
/** The hands were made by the first people, and what has to be found in them is what those would do. */
const run = (out, more = {}) => compare({ zip: FEW, out: path.join(place, out), threads: 2, people: "73901f3", madeUp: true, say: quiet, tables, ...more });
/** Everything that a run leaves, by the name of the file. */
const left = (out) => Object.fromEntries(readdirSync(path.join(place, out)).sort().map((name) => [name, readFileSync(path.join(place, out, name))]));
const report = (out) => readFileSync(path.join(place, out, "informe.txt"), "utf8");
/** The figures of the first of these tests. */
const figuresOfWhole = () => JSON.parse(left("whole")["cifras.json"]);

/** The players of jugadores.jsonl, each one with everything that he did: there he has a line for each level. */
function playersOf(text) {
  const players = new Map();
  for (const row of text.trim().split("\n").map((line) => JSON.parse(line))) {
    const had = players.get(row.who);
    if (!had) {
      players.set(row.who, row);
      continue;
    }
    had.hands += row.hands;
    for (const what in row.tally) had.tally[what] += row.tally[what];
    had.like = had.like && row.like ? had.like.map((x, k) => x + row.like[k]) : had.like ?? row.like;
  }
  return [...players.values()];
}

test("it finds what there is in the hands, and says it without a single name", async () => {
  await run("whole");
  const files = left("whole");
  assert.deepEqual(Object.keys(files), ["casillas.json", "chicas.bin", "cifras.json", "informe.txt", "jugadores.jsonl", "muestra.jsonl.gz", "rios.bin"]);
  assert.deepEqual(check({ ...JSON.parse(files["cifras.json"]), players: playersOf(files["jugadores.jsonl"].toString()) }, truth), []);
  const names = new Set(), zip = new Zip(FEW);
  for (const file of handFiles(zip)) {
    for (const hand of parseFile(zip.read(file).toString(), { file: file.name })) for (const name of hand.names ?? []) names.add(name);
  }
  zip.close();
  assert.ok(names.size > 50);
  files["muestra.jsonl.gz"] = gunzipSync(files["muestra.jsonl.gz"]);
  for (const [file, bytes] of Object.entries(files)) {
    const text = bytes.toString("latin1");
    for (const name of names) assert.ok(!text.includes(name), `${name} is in ${file}`);
  }
  // Each question has its answer, and nothing is missing in it.
  const answers = [
    /^1\. (DE )?LA APUESTA PEQUEÑA /m, /^2\. (LA ÚLTIMA RONDA|HACE FALTA GENTE MEDIDA)/m, /^3\. (EL|EN EL|DEL) EXAMEN DEL BOT /m, /^4\. (LA LECTURA VALE|HACEN FALTA)/m,
  ];
  for (const line of [...answers, /PRUEBA CON MANOS FABRICADAS/]) assert.match(report("whole"), line);
  assert.doesNotMatch(report("whole"), /undefined|NaN|null|Infinity|\[object/);
});

/** The report of that run as if its hands were real, with other answers: whole, and only what has to be done next. */
function told(change) {
  const figures = { ...figuresOfWhole(), madeUp: false }, good = { smallBet: { decision: "stays" }, lastRound: { decision: "stays" }, exam: { decision: "stays" }, read: { decision: "enough" } };
  for (const [question, more] of Object.entries({ ...good, ...change })) Object.assign(figures[question], more);
  const text = reportOf(figures, "");
  assert.doesNotMatch(text, /undefined|NaN|null|Infinity|\[object/, JSON.stringify(change));
  return { text, next: /QUÉ SE HACE AHORA\n=+\n\n([^]*?)\n\n\n/.exec(text)[1] };
}

test("each decision has its words, and what has to be done next", () => {
  assert.match(told({}).next, /^Nada cambia en el plan/);
  // How much it would be here is only said if they give fewer chances than the nine.
  const few = (here) => told({ smallBet: { decision: "stays", total: 3, here, chances: Array(8).fill(0.5) } }).text.replace(/\n {3}(?=\S)/g, " ");
  assert.match(few(1), /da menos ocasiones de hacerla que las nueve: 4\.0 de cada 100 manos, y no 15\.9\. Aquí serían unas 1\.00 ciegas\./);
  assert.doesNotMatch(few(3), /menos ocasiones/);
  for (const [change, answer, ...steps] of [
    [{ smallBet: { decision: "some" } }, /^1\. LA APUESTA PEQUEÑA SE LIMITA/m, /se apaga en las casillas/],
    [{ smallBet: { decision: "off" } }, /^1\. LA APUESTA PEQUEÑA SE QUITA/m, /sale del plan/],
    [{ smallBet: { decision: "measured" }, exam: { decision: "measured" } }, /^1\. LA APUESTA PEQUEÑA ESPERA/m, /Se hace la gente medida/, /Se repite el Paso 1 también contra la gente medida/, /Se repite el Paso 2c, con la gente medida/, /Lo que no gane contra la gente medida se quita/],
    [{ smallBet: { decision: null } }, /^1\. DE LA APUESTA PEQUEÑA NO SE PUEDE DECIR NADA/m, /se busca por qué/],
    [{ lastRound: { decision: "weights" } }, /^2\. LA ÚLTIMA RONDA CAMBIA DE PESOS/m, /Se repite el Paso 2c con los pesos nuevos\./],
    [{ lastRound: { decision: "measured" }, exam: { decision: "measured" } }, /^3\. EN EL EXAMEN .*GENTE MEDIDA, junto/m, /Se hace la gente medida/],
    [{ lastRound: { decision: null } }, /^2\. DE LA ÚLTIMA RONDA NO SE PUEDE DECIR NADA/m, /se busca por qué/],
    [ // a yes by a little asks for them too
      { smallBet: { decision: "stays", near: true }, lastRound: { decision: "stays", near: false }, exam: { decision: "measured" } },
      /^3\. EN EL EXAMEN .* La pide la pregunta 1 \(sale por poco\)/m, /Se hace la gente medida/,
    ],
    [{ exam: { decision: "strict" } }, /^3\. EN EL EXAMEN .*GENTE MEDIDA, y ninguna mejora/m, /Se hace la gente medida/],
    [{ exam: { decision: null } }, /^3\. DEL EXAMEN DEL BOT NO SE PUEDE DECIR NADA/m, /se busca por qué/],
    [{ read: { decision: "some" } }, /^4\. LA LECTURA VALE, PERO SE USARÁ POCO/m, /^Nada cambia en el plan/],
    [{ read: { decision: "rows" } }, /^4\. HACEN FALTA FILAS NUEVAS/m, /Se ponen las filas nuevas/, /Se repite el Paso 1\./],
    [{ read: { decision: null } }, /^4\. DE LA LECTURA NO SE PUEDE DECIR NADA/m, /se busca por qué/],
  ]) {
    const { text, next } = told(change);
    assert.match(text.replace(/\n {3}(?=\S)/g, " "), answer);
    for (const step of steps) assert.match(next.replace(/\s+/g, " "), step);
    if (!/^Nada/.test(next)) assert.match(next, /^1\. Mientras tanto no entra nada en la app\./);
  }
});

test("it warns of what could change an answer, and says why something is missing", () => {
  const { smallBet: { looks }, lastRound: { now }, reading } = figuresOfWhole(), text = (change) => told(change).text.replace(/\s+/g, " ");
  const bet = (others) => text({ smallBet: { decision: "stays", total: 2, pays: true, looks: { ...looks, makers: 80, share: 25, without: 2, leading: 2, fewChips: 2, ...others } } });
  assert.doesNotMatch(bet({}), /OJO/);
  assert.match(bet({ without: 0.5 }), /OJO: depende de muy pocos\. Los 10 que más hacen esta apuesta reciben el 25\.0 % de las respuestas; sin ellos saldría 0\.50\./);
  assert.match(bet({ leading: 0.5 }), /OJO: si quien contesta trajera la iniciativa tan a menudo como contra el bot, saldría 0\.50\./);
  assert.match(bet({ fewChips: 0.5 }), /OJO: solo con quien tiene de 15 a 75 ciegas, saldría 0\.50\./);
  // The two bluffs are missing because the cards are not seen, or because there are few: it is not the same.
  const numbers = now.numbers.map((number, k) => (k < 5 ? number : { name: number.name })), river = (cardsSeen) => text({ lastRound: { decision: "stays", cardsSeen, now: { ...now, numbers } } });
  assert.match(river(false), /faroles si apuesta 0\.9 o más \(no decide\) no se ven/);
  assert.match(river(true), /faroles si apuesta 0\.9 o más \(no decide\) pocas/);
  // Why many hands do not count.
  const others = Object.fromEntries(Object.entries(reading).map(([site, counts], k) => [site, { ...counts, otherTables: k === 0 ? 1579 : 0 }]));
  assert.match(text({ reading: others }), /No cuentan \(alguna tiene dos motivos\): 1,579 de mesas de dos o de más de seis/);
  // What could be taken for something else: that the app already has it, and that each player does as they do.
  const all = text({});
  assert.equal(all.split("Todavía no está en la app.").length, 3);
  assert.match(all, /cuántas más o menos se retira, paga o apuesta la gente que las personas, en promedio\./);
  assert.match(all, /no dice que cada jugador juegue como ellas/);
});

test("if it is stopped it goes on from where it was, and what comes out is the same", async () => {
  const right = left("whole"), stop = (after) => (next) => { if (next === after) throw new Error("stopped"); };
  for (const [out, every] of [["each", 0], ["once", 1e9]]) { // it writes down where it is after each batch, or only at the beginning
    const told = [];
    await assert.rejects(run(out, { every, watch: stop(3) }), /stopped/);
    assert.ok(existsSync(path.join(place, out, "a-medias.bin")) && !existsSync(path.join(place, out, "informe.txt")));
    await assert.rejects(run(out, { every, watch: stop(5) }), /stopped/);
    await run(out, { every, say: (line) => told.push(line), threads: 1 }); // and with another number of threads
    assert.match(told[0], every === 0 ? /^Sigo donde se quedó: 5 tandas/ : /^Sigo donde se quedó: 0 tandas/);
    const files = left(out);
    assert.deepEqual(Object.keys(files), Object.keys(right));
    for (const [name, bytes] of Object.entries(files)) assert.ok(bytes.equals(right[name]), `${out}: ${name}`);
  }
});

test("what was half done with other options or with other hands is not taken up", async () => {
  await assert.rejects(run("other", { watch: () => { throw new Error("stopped"); } }), /stopped/);
  const told = [];
  const { sample, hands } = await run("other", { sample: 0.2, say: (line) => told.push(line) });
  assert.match(told[0], /^Lo que había a medias/);
  assert.equal(sample, 0.2);
  assert.ok(hands.looked > 0 && hands.looked < hands.main / 2);
  assert.ok(left("other")["cifras.json"].length > 0 && !existsSync(path.join(place, "other", "a-medias.bin")));
});

test("if what was half done cannot be read, it says so and begins again", async () => {
  await assert.rejects(run("spoiled", { watch: () => { throw new Error("stopped"); } }), /stopped/);
  for (const bytes of ["", "this is not it"]) {
    const told = [];
    writeFileSync(path.join(place, "spoiled", "a-medias.bin"), bytes);
    await assert.rejects(run("spoiled", { say: (line) => told.push(line), watch: () => { throw new Error("stopped"); } }), /stopped/);
    assert.match(told[0], /^Lo que había a medias en esa carpeta no se puede leer/);
  }
});

test("a file that could be read and now cannot stops everything, and when it is well again it goes on", async () => {
  const copy = path.join(place, "copy.zip"), zip = new Zip(FEW), last = handFiles(zip).at(-1), bytes = readFileSync(FEW).subarray(last.offset + 200, last.offset + 260);
  zip.close();
  copyFileSync(FEW, copy);
  const put = (what) => { const file = openSync(copy, "r+"); writeSync(file, what, 0, what.length, last.offset + 200); closeSync(file); };
  await assert.rejects(run("lost", { zip: copy, threads: 1, watch: (next) => next === 1 && put(Buffer.alloc(60, 0xff)) }), /se leía en la primera vuelta y ahora no/);
  put(bytes);
  const told = [];
  await run("lost", { zip: copy, say: (line) => told.push(line) });
  assert.match(told[0], /^Sigo donde se quedó/);
  assert.ok(left("lost")["cifras.json"].equals(left("whole")["cifras.json"]));
});

test("it can be launched through a link to its folder", () => {
  const link = path.join(place, "link");
  symlinkSync(fileURLToPath(new URL("..", import.meta.url)), link, "junction");
  const { status, stderr } = spawnSync(process.execPath, [path.join(link, "compare.mjs")], { encoding: "utf8" });
  unlinkSync(link);
  assert.equal(status, 2);
  assert.match(stderr, /^falta --zip/);
});

test("a broken file is told, and the rest goes on", async () => {
  const bytes = readFileSync(FEW), zip = new Zip(FEW), [first] = handFiles(zip), broken = path.join(place, "broken.zip");
  zip.close();
  bytes.fill(0xff, first.offset + 200, first.offset + 260);
  writeFileSync(broken, bytes);
  const { damaged, hands } = await run("broken", { zip: broken });
  assert.deepEqual(damaged.map(({ name }) => name), [first.name]);
  assert.equal(hands.read, 480 - 60); // each file has sixty
  assert.match(report("broken"), /Un archivo no se ha podido leer/);
});

test("only the sites that are asked for", async () => {
  const { sites, hands, exam } = await run("sites", { sites: ["PS", "PTY"] });
  assert.deepEqual([sites, hands.read, exam.bySite.map(({ site }) => site)], [["PS", "PTY"], 240, ["PS", "PTY"]]);
  const zip = fileURLToPath(new URL("mix-2000.zip", import.meta.url)); // there is no hand of iPoker in it
  await assert.rejects(run("none", { zip, sites: ["IPN"] }), /no hay manos/);
});

test("with the real limits it tries itself first, and it does not go on if something fails; with `anyway` it does", async () => {
  const told = [], say = (line) => told.push(line), figures = await run("real", { madeUp: false, say });
  assert.equal(figures.stopped, true);
  // It is right where the answer is known, but here there are not twenty million hands.
  const [first, second] = figures.checks;
  assert.deepEqual([first.ok, second.ok, first.sets.length], [true, false, 2]);
  assert.match(report("real"), /^1\. BIEN/m);
  assert.match(report("real"), /TODAVÍA NO HAY RESPUESTAS[^]+«node show\.mjs ARCHIVO»/);
  assert.doesNotMatch(report("real"), /LAS CUATRO RESPUESTAS/);
  assert.match(told.at(-1), /--anyway/);
  const after = await run("real", { madeUp: false, anyway: true, say });
  assert.equal(told.filter((line) => line.startsWith("Pruebo el programa")).length, 1); // it did not have to try itself again
  assert.deepEqual([after.stopped, after.apart, after.checks.map(({ ok }) => ok)], [undefined, true, [true, false, false, false]]);
  assert.equal(after.read.decision, null); // there are not a thousand players
  assert.equal(after.smallBet.decision, null); // there are no answers
  assert.match(report("real"), /^OJO: FALLA UNA DE LAS DOS PRIMERAS COMPROBACIONES/m);
  assert.match(report("real"), /^4\. DE LA LECTURA NO SE PUEDE DECIR NADA/m);
  assert.doesNotMatch(report("real"), /undefined|NaN|null|Infinity|\[object/);
});
