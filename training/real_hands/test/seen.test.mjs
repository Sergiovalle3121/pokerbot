// What the bot remembers of the players of the test hands, and how they play the last street between two.
import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { parseFile } from "../phh.mjs";
import { firstRound } from "../reading.mjs";
import { CALL, FOLD, RAISE } from "../replay.mjs";
import { handsIn, LastStreets, PLACES, readsIn, seen, some, WHO } from "../seen.mjs";
import { INVENTED, LIKE_STRONG, MOMENTS, readOf, REAL, strongOf, Tally } from "../tally.mjs";
import { textsOf, Zip } from "../zip.mjs";

const FEW = fileURLToPath(new URL("few/hands.zip", import.meta.url)), place = mkdtempSync(path.join(tmpdir(), "seen-"));
test.after(() => rmSync(place, { recursive: true, force: true }));
const run = (out, more = {}) => seen({ zip: FEW, out: path.join(place, out), threads: 2, say: () => {}, ...more });
const left = (out) => Object.fromEntries(readdirSync(path.join(place, out)).sort().map((name) => [name, readFileSync(path.join(place, out, name), "utf8")]));

/** One who seems strong, one like people, and the first one when the bot has only seen him for ten hands. */
const STRONG = [94, 59, 37, 179, 97, 69, 2, 212], LIKE = [137, 129, 46, 169, 151, 148, 8, 185], SOON = [45, 73, 58, 171, 40, 74, 29, 102];
const seat = (bytes, more = {}) => ({ group: 3, weight: 1, bytes, strong: strongOf(bytes), ...more });
const step = (who, did, more = {}) => ({ who, did, street: 3, alive: [0, 2], leads: false, raises: 0, size: null, ...more });
const [FREE, SMALL, AGAIN] = ["gratis, lleva", "ante chica", "ante otra vez"].map((name) => `river ${name}, uno`);

test("the last street of two goes to whom each one is", async () => {
  const { BOXES } = await import("../tally.mjs"), box = (name) => BOXES.indexOf(name);
  const hand = { site: "PS", board: [0, 14, 28, 42, 5], shown: [[1, 16], null, [12, 25]] }; // 2-2-2-2: whoever has less than an ace has little
  const look = (first, second, decisions, boxes, more = {}) => {
    const streets = new LastStreets();
    streets.look({ ...hand, ...more }, { again: { decisions, showdown: true }, seats: [first, null, second], boxes });
    return streets;
  };
  const played = [step(0, RAISE, { leads: true, size: 1 }), step(2, CALL, { raises: 1 })], boxes = [box(FREE), box(SMALL)];
  const streets = look(seat(STRONG), seat(LIKE), played, boxes), done = (who) => streets.done.sum(["place", "did"], { who });
  assert.deepEqual(done(0)[PLACES.indexOf("gratis, lleva")], [0, 0, 1]);
  assert.deepEqual(done(1)[PLACES.indexOf("ante chica")], [0, 1, 0]);
  assert.equal(streets.done.sum([], { who: 0 }), 1);
  assert.deepEqual(streets.bets.sum(["leads", "size"], { who: 0 })[1], [0, 0, 0, 0, 0, 1, 0]);
  assert.equal(streets.shown.sum([], { who: 0, big: 1 }), 1);
  assert.equal(streets.shown.sum([], { who: 1 }), 0); // he only called

  // Somebody who has been seen for a few hands is one of the rest, although he seems strong.
  assert.equal(readOf(strongOf(SOON)), LIKE_STRONG);
  assert.deepEqual([STRONG, SOON].map(handsIn), [74, 10]);
  assert.equal(look(seat(SOON), seat(LIKE), played, boxes).done.sum([], { who: 0 }), 0);
  // What does not have a place, or a raise after the bet, is not of a bet that was called.
  const again = [...played.slice(0, 1), step(2, RAISE, { raises: 1 }), step(0, CALL, { raises: 2 })];
  assert.equal(look(seat(STRONG), seat(LIKE), again, [box(FREE), box(SMALL), box(AGAIN)]).shown.sum([]), 0);
  assert.equal(look(seat(STRONG), seat(LIKE), played, [-1, -1]).done.sum([]), 0);
  // With three, or if it is over before, there is nothing to look at.
  assert.equal(look(seat(STRONG), seat(LIKE), played.map((one) => ({ ...one, alive: [0, 1, 2] })), boxes).done.sum([]), 0);
  assert.equal(look(seat(STRONG), seat(LIKE), played.map((one) => ({ ...one, street: 2 })), boxes).done.sum([]), 0);
  // The parts of two threads add up.
  const both = new LastStreets().add(streets.parts()).add(streets.parts());
  assert.equal(both.done.sum([]), 4);
});

test("whoever weighs more is kept more often, and always the same ones", () => {
  const rows = Array.from({ length: 4000 }, (_, k) => ({ k, weight: k % 2 === 0 ? 1 : 0.25 })), kept = some(rows, 500);
  assert.equal(kept.length, 500);
  assert.deepEqual(kept, some(rows, 500));
  assert.deepEqual(kept.map(({ k }) => k), kept.map(({ k }) => k).sort((a, b) => a - b));
  const heavy = kept.filter(({ weight }) => weight === 1).length / 500;
  assert.ok(heavy > 0.73 && heavy < 0.87, `${heavy}`); // four of each five
  assert.equal(some(rows.slice(0, 7), 500).length, 7);
});

test("from the zip to the three files, without a name and the same with any number of threads", async () => {
  const figures = await run("whole");
  await run("alone", { threads: 1 });
  const files = left("whole");
  assert.deepEqual(Object.keys(files), ["lecturas-fuertes.json", "lecturas.json", "rios-por-lectura.json"]);
  assert.deepEqual(left("alone"), files);

  // The same with the two halves of the players and everything at once, one hand after another.
  const { batches, players } = await firstRound({ path: FEW, threads: 2 }), zip = new Zip(FEW), names = new Set();
  const rows = MOMENTS.map(() => []), times = [0, 1].map(() => PLACES.map(() => 0)), did = PLACES.map(() => [0, 0, 0]);
  const { BOXES } = await import("../tally.mjs");
  for (const batch of batches) {
    const tally = new Tally(players, batch, ({ moment, seat: { group }, bytes }) => {
      if (players.isMain(batch.level) && group % 2 === 1) rows[moment].push([...bytes]);
    });
    for (const [file, text] of textsOf(zip, batch, assert.fail)) for (const hand of parseFile(text, { file: file.name })) {
      for (const name of hand.names ?? []) names.add(name);
      const one = tally.add(hand);
      if (!one?.main) continue;
      const last = one.again.decisions.filter(({ street }) => street === 3);
      if (last.length === 0 || last[0].alive.length !== 2) continue;
      one.again.decisions.forEach((decision, k) => {
        if (one.boxes[k] < 0 || decision.street !== 3) return;
        const at = PLACES.findIndex((name) => BOXES[one.boxes[k]] === `river ${name}, uno`);
        times[one.seats[decision.who].group % 2][at]++;
        did[at][decision.did]++;
      });
    }
  }
  zip.close();
  assert.ok(names.size > 50 && rows[0].length > 10, `${names.size} ${rows[0].length}`);
  for (const [file, text] of Object.entries(files)) for (const name of names) assert.ok(!text.includes(name), `${name} is in ${file}`);

  const { moments } = JSON.parse(files["lecturas.json"]), strong = JSON.parse(files["lecturas-fuertes.json"]).moments;
  assert.deepEqual(moments, MOMENTS.map((hands, k) => ({ hands, players: rows[k] })).filter((one) => one.players.length > 0));
  for (const { hands, players: some } of moments) for (const bytes of some) assert.ok(Math.abs(handsIn(bytes) - hands) <= 1); // a byte is not exact
  const strongest = moments.map((one) => ({ ...one, players: one.players.filter((bytes) => readOf(strongOf(bytes)) === LIKE_STRONG) }));
  assert.deepEqual(strong, strongest.filter((one) => one.players.length > 0));

  const all = figures.streets;
  assert.deepEqual(Object.keys(all), WHO);
  for (const half of [0, 1]) {
    assert.deepEqual(PLACES.map((_, k) => all[WHO[0]][half].done[k].n + all[WHO[1]][half].done[k].n), times[half]);
  }
  assert.ok(did[PLACES.indexOf("gratis, lleva")][FOLD] === 0 && did.every((row) => row[CALL] + row[RAISE] > 0));
  assert.deepEqual(JSON.parse(files["rios-por-lectura.json"]), JSON.parse(JSON.stringify(figures)));
});

test("how the bot takes them, with each list", () => {
  const rows = [STRONG, LIKE].map((bytes, k) => ({ group: 2 * k + 1, weight: k === 0 ? 1 : 3, bytes }));
  for (const list of [INVENTED, REAL]) {
    const { n, people, strong } = readsIn(rows, list);
    assert.deepEqual([n, people.points, strong.points], [2, 75, 25]);
  }
});
