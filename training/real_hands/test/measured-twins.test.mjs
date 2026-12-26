// The measured people play the hands again, and what comes out is judged and written: tests 5, 8 and 9 of the plan
// (docs/encargo-gente-medida.md). Without the flops and turns in a file the first time takes some minutes.
import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { answerOf, failsOnlyInSpread, judge, likelier } from "../measured/judge.mjs";
import { measure, mended, mixtureOf, tryTwins } from "../measured/measured.mjs";
import { CELLS, emptyClass, KINDS, sizesAt, SITS_BEFORE, WHATS } from "../measured/model.mjs";
import { boards, keepBoards, openBoards, Store } from "../measured/store.mjs";
import { countAll, handsIn, movedClass, pieceOf } from "../measured/twins.mjs";
import { openFit } from "../measured/fit.mjs";
import { readBack, written } from "../measured/write.mjs";

import { GROUPS } from "../players.mjs";
import { firstRound } from "../reading.mjs";

const THREADS = Number(process.env.THREADS ?? 2), TABLES = path.join(os.tmpdir(), "gente-medida-mesas.bin");
const ZIP = fileURLToPath(new URL("../known/flex-20000.zip", import.meta.url));
const folder = mkdtempSync(path.join(os.tmpdir(), "gente-medida-"));
openBoards(TABLES);
test.after(() => {
  keepBoards(TABLES);
  rmSync(folder, { recursive: true });
});

test("a class is the same after it is written, and who moves enters and folds more", () => {
  const one = emptyClass();
  for (let cell = 0; cell < CELLS; cell++) one.table.set([(cell % 9) / 10, 0.05, 0.95 - (cell % 9) / 10], WHATS * cell);
  one.sizes.fill(1 / 8);
  const back = readBack(JSON.parse(JSON.stringify(written(one))));
  for (let cell = 0; cell < SITS_BEFORE * KINDS; cell++) for (let j = 0; j < WHATS;
  j++) assert.ok(Math.abs(back.table[WHATS * cell + j] - one.table[WHATS * cell + j]) < 1e-9);
  assert.equal(back.sizes[sizesAt(50, 3)], 1 / 8);
  const moved = movedClass(one, { enters: 0.5, folds: 0.5 }), after = WHATS * SITS_BEFORE * KINDS + WHATS;
  assert.ok(moved.table[WHATS] < one.table[WHATS] && moved.table[after] > one.table[after]);
  for (let cell = 0; cell < CELLS; cell++) assert.ok(Math.abs(moved.table[WHATS * cell] + moved.table[WHATS * cell + 1]
    + moved.table[WHATS * cell + 2] - 1) < 1e-9);
  assert.equal(moved.table[0], 0); // whoever never folds goes on without folding
});

test("a cell with few decisions says what the step before it does, and is marked", () => {
  const one = { ...emptyClass(), before: new Float64Array(CELLS * WHATS) }, did = new Float64Array(CELLS * WHATS),
    players = new Uint32Array(CELLS / KINDS).fill(20);
  one.table.fill(1 / 3);
  one.before[0] = 1;
  did[0] = 49;
  did[WHATS] = 50;
  const { tabla, pocas_veces: few } = written(one, { did, players });
  assert.deepEqual([tabla[0][0], tabla[0][1], few[0].slice(0, 2)], [[1000, 0], [333, 333], "10"]);
});

test("a margin comes out of the players, and a limit is passed, failed, or not known", () => {
  const people = Array.from({ length: 2000 }, (_, k) => k), decisions = people.map(() => 10), groups = people.map((k) =>
    k % GROUPS);
  const ask = (gain) => likelier("más probable", 0.005,
    { mine: people.map((k) => 10 * gain + (((k * 7919) % 101) - 50) / 100), theirs: people.map(() => 0), decisions,
    groups }, 1);
  const [good, bad] = [ask(0.05), ask(0)];
  assert.deepEqual([good.ok, good.near, bad.ok], [true, false, false]);
  assert.ok(good.margin > 0 && good.margin < 0.01);
  const unknown = { what: "otra", ok: null, near: false };
  assert.deepEqual([answerOf([good]).ok, answerOf([good, unknown]).ok, answerOf([good, unknown, bad]).ok],
    [true, null, false]);
});

test("the twins of the other half of the players play as they do", async (t) => {
  const { far, margin, ok, must } = await tryTwins({ folder, threads: THREADS, each() {} });
  t.diagnostic(`after the flop, ${far.toFixed(1)} ± ${margin.toFixed(1)}`);
  assert.ok(ok, `${far}`);
  assert.ok(must[1].points < 50, "nearer than half of what the nine invented people are");

  // With only one class they are too much alike; when each one moves, they differ as much as the real ones, and the
  // same people always.
  const { players } = await firstRound({ path: ZIP, threads: THREADS, files: 3 }), hands = path.join(folder,
    "conocidas.bin");
  const fits = path.join(folder, "conocidas"),
    one = openFit(path.join(fits, readdirSync(fits).find((name) => name.startsWith("1-"))));
  const play = async (move, times = 2) => (await countAll({
    jobs: [{ hands, game: { classes: one.classes, rows: [[1]], move }, times }], players: players.share(),
      tables: boards(), threads: 1,
  }))[0];
  const [real] = await countAll({ jobs: [{ hands }], players: players.share(), tables: boards(), threads: 1 });
  const twins = await play(null), alike = judge(real, twins, 1);
  const same = judge(real, real, 1);
  assert.ok(same.must.every(({ points }) => points === null || points === 0));
  const spreads = (must) => must.filter(({ more }) => more?.kind), { verdict: moved, move } = await mended(real, twins,
    (moving) => play(moving), spreads);
  t.diagnostic(`from one player to another, what they fold: real ${alike.spreads.folds.spread.toFixed(1)}, alike ${alike.others.folds.spread.toFixed(1)}, `
    + `moved ${moved.others.folds.spread.toFixed(1)}; what they enter, ${alike.spreads.enters.spread.toFixed(1)}, ${alike.others.enters.spread.toFixed(1)} and `
    + `${moved.others.enters.spread.toFixed(1)}. After the flop, ${alike.must[0].points.toFixed(1)} and ${moved.must[0].points.toFixed(1)}`);
  assert.ok(failsOnlyInSpread(spreads(alike.must)));
  for (const { points, what } of spreads(moved.must)) assert.ok(points <= 4, `${what}: ${points}`);
  assert.deepEqual((await play(move)).parts().folk, (await play(move)).parts().folk);
});

test("hands go to a file and come back as they were", () => {
  const hand = { file: "a", index: 1, names: ["x", "y"], stacks: [10, 20], acts: [], board: [], shown: [null, null] },
    file = path.join(folder, "unas.bin");
  writeFileSync(file, Buffer.concat([pieceOf([hand, hand]), pieceOf([hand])]));
  const back = [...handsIn(file)];
  assert.equal(back.length, 3);
  assert.deepEqual([back[2].names, back[2].stacks, back[2].skipped], [hand.names, hand.stacks, null]);
});

test("it does not look at any hand if it does not know the people that it should", async () => {
  const good = async () => ({ far: 1, right: 90, ok: true }), bad = async () => ({ far: 9, right: 50, ok: false }),
    calls = [];
  const run = (people, twins) => measure({
    zip: "there-is-no-such-file.zip", out: mkdtempSync(path.join(folder, "no-")), tries: { people, twins },
      tables: TABLES, say: (text) => calls.push(text),
  });
  await assert.rejects(run(bad, good), /no encuentro bien a la gente/);
  await assert.rejects(run(good, bad), /no juegan como ellas/);
  assert.ok(!calls.some((text) => text.startsWith("Leo las manos")));
  await assert.rejects(run(good, good), /there-is-no-such-file/); // and if both go well, it goes on to the hands
});

test("if the zip has no hands for one of the tests, it stops and says so", () => assert.rejects(measure({
  zip: ZIP, out: path.join(folder, "falta"), threads: THREADS, tries: null, starts: 1, most: 1, tables: TABLES, say() {},
}), /no hay ninguna mano para prueba 2/));

test("what is published has nothing of any player, and it is the same if it is done again", async () => {
  const out = path.join(folder, "todo"), files = ["gente-medida.json", "gente-medida.txt", "tabla-del-river.json"],
    said = [];
  const go = () => measure({ zip: ZIP, out, threads: THREADS, madeUp: true, tries: null, starts: 1, most: 2,
    tables: TABLES, say: (text) => said.push(text) });
  const { about } = await go(), texts = files.map((name) => readFileSync(path.join(out, name), "utf8"));
  assert.deepEqual(readdirSync(out).sort(), [...files, "hojas"].sort());
  const { players } = await firstRound({ path: ZIP, threads: THREADS, files: 3 }),
    words = new Set(texts.flatMap((text) => text.match(/[\p{L}\p{N}_-]+/gu)));
  const names = new Set();
  for (const hand of handsIn(path.join(out, "hojas", "prueba-1.bin"))) for (const name of hand.names) names.add(name);
  assert.ok(names.size > 500 && players.size > 1000);
  for (const name of names) assert.ok(!words.has(name) && !texts.some((text) => text.includes(`"${name}"`)), name);
  for (let player = 0; player < players.size; player++) assert.ok(!words.has(String(players.codeOf(player))));

  const people = JSON.parse(texts[0]), river = JSON.parse(texts[2]);
  assert.deepEqual([people.version, people.k, people.inventada, people.juegos.B.clases[0].nombre],
    [1, about.k, true, "medida B 1"]);
  for (const weight of ["jugadores", "en_la_mesa", "en_el_final"]) {
    assert.ok(Math.abs(people.juegos.A.clases.reduce((all, one) => all + one[weight], 0) - 1) < 1e-9);
  }
  // The same shape as the tables that the app has now.
  const now = JSON.parse(readFileSync(new URL("../../../crates/poker-river/src/people/tables.json", import.meta.url),
    "utf8"))["gente real"];
  const shape = (value) => (Array.isArray(value) ? value.map(shape) : typeof value);
  for (const table of Object.values(river)) {
    assert.deepEqual(Object.keys(table), Object.keys(now));
    for (const name of Object.keys(now)) assert.deepEqual(shape(table[name]), shape(now[name]), name);
  }
  // How many there are of each class in other sites comes out of their hands, with the same classes.
  const other = mixtureOf(Store.open(path.join(out, "hojas", "manos", "juego-1.bin")), about.sets.A.fit);
  other.players.forEach((share, c) => assert.ok(Math.abs(share - about.sets.A.fit.alpha[c]) < 0.05));

  await go(); // everything is done already
  assert.deepEqual(files.map((name) => readFileSync(path.join(out, name), "utf8")), texts);
});
