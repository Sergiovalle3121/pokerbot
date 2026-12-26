// From the zip to the numbers: what goes in each set of hands, and that it comes out the same if it is stopped or with
// other threads.
import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { eachDecision, fitAll, handsOf } from "../measured/fit.mjs";
import { keepBoards, openBoards, Store } from "../measured/store.mjs";
import { playerDrawOf, seatDrawOf, SETS, take } from "../measured/take.mjs";
import { parseFile } from "../phh.mjs";
import { canCount } from "../players.mjs";
import { replay } from "../replay.mjs";
import { handFiles, textsOf, Zip } from "../zip.mjs";
import { fnv } from "./fake/found.mjs";

const zip = fileURLToPath(new URL("few/hands.zip", import.meta.url)),
  known = path.join(os.tmpdir(), "gente-medida-mesas.bin");
const sets = [
  { name: "pares", sites: ["PS", "PTY"], from: 0, to: 31, half: 0, hands: 1e6 },
    { name: "impares", sites: ["PS", "PTY"], from: 0, to: 31, half: 1, hands: 1e6 },
  { name: "otros", sites: ["FTP", "ABS"], from: 0, to: 31, half: null, hands: 40 },
];
try { openBoards(known); } catch { rmSync(known, { force: true }); }
test.after(() => keepBoards(known));

/** Runs something in a folder of its own, that goes away afterwards. */
async function apart(does) {
  const folder = mkdtempSync(path.join(os.tmpdir(), "gente-medida-"));
  try {
    return await does((name) => path.join(folder, name));
  } finally {
    rmSync(folder, { recursive: true, force: true, maxRetries: 5 });
  }
}
/**
 * Calls it until it ends. Each time it is told where to stop: after so many steps. With two threads, whoever goes ahead
 * may have done all the rest by then: so the third time there may be nothing left to stop.
 */
async function cutting(steps, does) {
  let cuts = 0;
  for (const most of [...steps, Infinity]) {
    let left = most;
    const step = () => { if (--left < 0) throw new Error("cut"); };
    try {
      const made = await does(step);
      return { made, cuts };
    } catch (error) {
      if (error.message !== "cut") throw error;
      cuts++;
    }
  }
  return null;
}

test("the sets of the plan: nobody who teaches is in the hands that judge", () => {
  const of = (name) => SETS.find((set) => set.name === name);
  assert.equal(SETS.length, 6);
  for (const [fits, tests] of [["ajuste A", ["prueba 1", "prueba 2"]], ["ajuste B", ["prueba B"]]])
    for (const name of tests) assert.equal(of(fits).half + of(name).half, 1);
  assert.ok(of("prueba 2").from > of("ajuste A").to);
});

test("each player goes where he has to, with everything that he did", () => apart(async (place) => {
  const { sets: made, damaged, players } = await take({ zip, out: place("a"), sets, tables: known });
  assert.deepEqual(damaged, []);
  // The same, worked out here from the hands: nobody has 300, so all of them are in.
  const file = new Zip(zip), right = [0, 0];
  for (const [entry, text] of textsOf(file,
    { files: handFiles(file).filter(({ site }) => sets[0].sites.includes(site)) }, assert.fail)) {
    for (const hand of parseFile(text, { file: entry.name })) {
      if (!canCount(hand) || replay(hand).skipped) continue;
      for (const { who, street } of hand.acts) {
        if (hand.stacks[who] < 3 || hand.stacks[who] > 150 || (street === 0 && hand.late.includes(who))
          || hand.names[who].length !== 22) continue;
        right[fnv(`${hand.site}|${hand.names[who]}`) % 200 % 2]++;
      }
    }
  }
  file.close();
  assert.deepEqual(made.slice(0, 2).map(({ decisions }) => decisions), right);
  assert.ok(made[2].taken >= 30 && made[2].least < 1000 && made[2].among < 1000);
  // Only some of the players are in, but with all their hands: with a few of everybody nobody knows who is like whom.
  const some = Store.open(made[2].file), hands = handsOf(some), all = players.withHands(1);
  assert.ok(some.size < all / 4, `${some.size} of ${all}`);
  some.who.forEach((player, k) => {
    assert.ok(playerDrawOf(players, player) < made[2].among);
    assert.ok(hands[k] >= 0.85 * players.handsOf(player, 50), `${hands[k]} of ${players.handsOf(player, 50)}`);
  });
  for (const [k, { file: name, decisions, half }] of made.entries()) {
    const store = Store.open(name);
    let n = 0;
    eachDecision(store, (_, sit, out, times) => {
      assert.ok(sit < 114 && out <= 10);
      n += times;
    });
    assert.equal(n, decisions);
    for (const player of store.who) if (half !== null)
      assert.equal(players.groupOf(player) % 2, half, `in the set ${k}`);
  }
}));

test("the seats of whoever has many hands are drawn evenly", () => {
  const draws = Array.from({ length: 20_000 }, (_, index) => seatDrawOf({ file: "a/b.phhs", index }, index % 6));
  for (const share of [0.1, 0.5, 0.9])
    assert.ok(Math.abs(draws.filter((x) => x < share).length / draws.length - share) < 0.02);
});

test("stopped two or three times, or with other threads, the hands and the fits are the same, byte by byte",
  () => apart(async (place) => {
  const all = { zip, sets, files: 1, tables: known }, jobs = [{ K: 2, seed: 1 }, { K: 3, seed: 1 }, { K: 2, seed: 2 },
    { K: 2, seed: 1, blind: true }, { K: 1, tilt: 2 }];
  const whole = await take({ ...all, out: place("whole"), threads: 1 });
  const { made: other, cuts } = await cutting([2, 5, 1], (step) => take(
    { ...all, out: place("cut"), threads: 2, each: step }));
  assert.ok(cuts >= 2, `${cuts}`);
  assert.equal(other.print, whole.print);
  whole.sets.forEach(({ file, ...told }, k) => {
    const { file: his, ...same } = other.sets[k];
    assert.deepEqual(same, told);
    assert.ok(readFileSync(file).equals(readFileSync(his)), `the set ${told.name}`);
  });
  // Once it is done it is not read again.
  await take({ ...all, out: place("cut"), each: () => assert.fail("it reads the zip again") });

  const store = Store.open(whole.sets[0].file), fits = (name, threads, each) => fitAll(
    { store, jobs, folder: place(name), print: whole.print, threads, turns: 6, each });
  await fits("fits", 1);
  const { cuts: again } = await cutting([1, 0, 2], (step) => fits("fits-cut", 2, step));
  assert.ok(again >= 2, `${again}`);
  const names = readdirSync(place("fits"));
  assert.equal(names.length, 7); // those that were asked for, and the two tables of everybody that they need
  assert.deepEqual(readdirSync(place("fits-cut")).filter((name) => !name.endsWith(".new")), names);
  for (const name of names) assert.ok(readFileSync(path.join(place("fits"), name)).equals(
    readFileSync(path.join(place("fits-cut"), name))), name);
}));
