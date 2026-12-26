// The measured people: their situations, their hands in numbers and the fit, with people whose truth is known.
// All of it takes two minutes. How many classes there are is tried with few hands; with MEASURED=slow, with as many as
// in the plan.
import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { lookUpBoard, pairOf, PAIRS, valuesOf } from "../boards.mjs";
import { looksOf } from "../look.mjs";
import { choose, comparisonOf, fit, fitAll, likelihoodOf, pass, weightsOf } from "../measured/fit.mjs";
import {
  BOX, CELLS, chancesOf, FEW, kindAfter, kindBefore, KINDS, outcomeOf, PAID_ONLY, partOf, SITS, SITS_BEFORE,
    situationOf, SIT_NAMES, SIZES,
  sizesAt, STREET, throughLog, whatOf, WHATS, withMore,
} from "../measured/model.mjs";
import { boards, keepBoards, openBoards, Store } from "../measured/store.mjs";
import { dice, play, World } from "../measured/world.mjs";
import { replay } from "../replay.mjs";

const SLOW = process.env.MEASURED === "slow", THREADS = Number(process.env.THREADS ?? 2);
const near = (got, right, room = 1e-9) => assert.ok(Math.abs(got - right) <= room, `${got} is not ${right}`);
// The flops and turns take a minute the first time. They stay with the rubbish of the computer for the next one.
const known = path.join(os.tmpdir(), "gente-medida-mesas.bin");
try { openBoards(known); } catch { rmSync(known, { force: true }); }
test.after(() => keepBoards(known));

const act = (who, street, kind, to = 0, adds = 0, allIn = false) => ({ who, street, kind, to, adds, allIn });
const table = (stacks, acts, more = {}) => ({
  bigBlind: 1, sb: 0.5, names: stacks.map((_, i) => `p${i}`), stacks, blinds: stacks.map((_, i) => [0.5, 1][i] ?? 0),
    antes: stacks.map(() => 0),
  dead: stacks.map(() => 0), late: [], button: stacks.length - 1, acts, board: [], shown: stacks.map(() => null),
    skipped: null, ...more,
});
const looked = (hand) => withMore(hand, looksOf(hand)), names = (hand) => looked(hand).map(
  (look) => SIT_NAMES[situationOf(look)]);

test("the situations have the names of the plan", () => {
  assert.equal(SITS, 114);
  assert.equal(SIT_NAMES.length, SITS);
  assert.equal(new Set(SIT_NAMES).size, SITS);
  // One enters, the next one raises to four, and whoever had entered pays two more: he had already entered, and it is
  // not the big blind.
  const hand = table([100, 100, 100, 18, 100], [
    act(2, 0, "call", 1, 1), act(3, 0, "raise", 4, 4), act(4, 0, "fold"), act(0, 0, "fold", 0.5),
      act(1, 0, "call", 4, 3), act(2, 0, "call", 4, 3),
    act(1, 1, "check"), act(2, 1, "bet", 3, 3), act(3, 1, "raise", 14, 14, true),
  ]);
  assert.deepEqual(names(hand), [
    "nadie ha subido, nadie ha entrado, primeros", "nadie ha subido, alguien ha entrado, últimos, menos de 20 ciegas",
    "una subida de más de 3 ciegas, fuera", "una subida de más de 3 ciegas, ciega pequeña",
      "una subida de 3 ciegas o menos, ciega grande",
    "una subida de 3 ciegas o menos, ya había entrado",
    "flop gratis, no lleva, varios", "flop gratis, no lleva, varios", "flop ante chica, varios, poco detrás",
  ]);
  // A dead blind makes the pot bigger, but nobody has entered; and whoever posts it late does not have the big blind.
  const dead = table([100, 100, 100, 100], [act(2, 0, "fold"), act(3, 0, "check", 1), act(0, 0, "raise", 3, 2.5)],
    { blinds: [0.5, 1, 0, 1.5], dead: [0, 0, 0, 0.5], late: [3] });
  assert.deepEqual(names(dead).map((name) => name.split(", ")[1]),
    ["nadie ha entrado", "uno", "nadie ha entrado"].map((x, k) => (k === 1 ? "varios" : x)));
  assert.equal(looked(dead)[1].isBig, false);
  // To pay exactly three is read as a little more, and it is still three or less.
  assert.ok(throughLog(3) > 3 && throughLog(3) < 3.25);
  // The chips of the rivals count: with a hundred behind, and only two to play for, there is little behind.
  const short = table([100, 12, 100], [act(2, 0, "raise", 10, 10), act(0, 0, "fold", 0.5), act(1, 0, "call", 10, 9),
    act(1, 1, "check"), act(2, 1, "bet", 2, 2)]);
  assert.ok(looked(short)[4].behind < 1);
});

test("what was done becomes one of the ten that were legal", () => {
  const hand = table([100, 100, 100], [act(2, 0, "raise", 3, 3), act(0, 0, "fold", 0.5), act(1, 0, "call", 3, 2),
    act(1, 1, "check"), act(2, 1, "bet", 3.4, 3.4), act(1, 1, "raise", 97, 97, true)]);
  const looks = looked(hand), outs = hand.acts.map((one, k) => outcomeOf(looks[k], one));
  assert.deepEqual(outs, [5, 0, 1, 1, 4, 9]); // three is nearer to 2.875, three quarters of the pot, than to 3.5
  assert.equal(outcomeOf(looks[3], act(1, 1, "fold")), 1); // to fold what is free
});

test("a person does what is legal, and does not fold what costs next to nothing", () => {
  const one = { table: new Float64Array(CELLS * WHATS), sizes: new Float64Array(16 * 4 * SIZES) };
  for (let cell = 0; cell < CELLS; cell++) one.table.set([0.5, 0.2, 0.3], WHATS * cell);
  for (let k = 0; k < one.sizes.length; k += SIZES) one.sizes.set([0.1, 0.1, 0.1, 0.1, 0.1, 0.1, 0.1, 0.3], k);
  const says = (hand, k) => { const look = looked(hand)[k]; return chancesOf(one, look, situationOf(look), 3); };
  const hand = table([100, 5, 100], [act(2, 0, "raise", 8, 8), act(0, 0, "call", 8, 7.5),
    act(1, 0, "call", 5, 4, true), act(0, 1, "check"), act(2, 1, "check")]);
  near(says(hand, 0)[0], 0.5);
  // everybody has more, but it takes all his chips
  assert.deepEqual([...says(hand, 2)].map((x) => +x.toFixed(9)), [0.5, 0.5, 0, 0, 0, 0, 0, 0, 0, 0]);
  assert.equal(says(hand, 3)[0], 0);
  near(says(hand, 3)[1], 0.7);
  const cheap = table([100, 100, 100], [act(2, 0, "raise", 2, 2), act(0, 0, "raise", 20, 19.5),
    act(1, 0, "call", 20, 19), act(2, 0, "raise", 25, 23), act(0, 0, "call", 25, 5)]);
  assert.equal(says(cheap, 4)[0], 0); // he had raised and it costs less than a quarter of the pot
  for (const [h, k] of [[hand, 0], [hand, 2], [hand, 3], [cheap, 4]]) near(says(h, k).reduce((a, b) => a + b, 0), 1);
});

/** Two classes made at random, that add up to one. */
function classes(random) {
  return [0, 1].map(() => {
    const share = (list, n) => { for (let k = 0; k < list.length; k += n) { const x = Array.from({ length: n },
      () => 0.05 + random()), all = x.reduce((a, b) => a + b, 0); list.set(x.map((y) => y / all), k); } return list; };
    return { table: share(new Float64Array(CELLS * WHATS), WHATS),
      sizes: share(new Float64Array(16 * 4 * SIZES), SIZES) };
  });
}
/** The same as `pass` for one seat of one hand, with the 1,326 pairs one by one. */
function byHand(hand, seat, { table: does, sizes }, counts, part) {
  const looks = looked(hand), others = hand.shown.filter((two, i) => two && i !== seat),
    streets = Math.max(0, hand.board.length - 2);
  const beats = [0, 1, 2].map(() => new Uint8Array(PAIRS)), marks = [0, 1, 2].map(() => new Uint8Array(PAIRS));
  for (let s = 0; s < streets; s++) lookUpBoard(boards(), hand.board.slice(0, 3 + s), beats[s], marks[s]);
  const gone = hand.acts.some(({ who, kind }) => who === seat && kind === "fold"),
    alive = hand.names.length - hand.acts.filter(({ kind }) => kind === "fold").length;
  const lost = !hand.shown[seat] && !gone && alive > 1 && hand.board.length === 5 && others.length > 0,
    values = lost ? valuesOf(hand.board) : null;
  const best = lost ? Math.max(...others.map((two) => values[pairOf(...two)])) : 0, weights = [];
  let all = 0, ways = 0;
  const mine = hand.acts.flatMap((one, k) => {
    if (one.who !== seat) return [];
    const out = outcomeOf(looks[k], one);
    return [{ sit: situationOf(looks[k]), s: one.street, out: !looks[k].canRaise && out === 1 ? PAID_ONLY : out }];
  });
  // Of whoever did not see a flop nobody remembers the board: he did not see it either.
  const onlyBefore = !hand.shown[seat] && !lost && mine.every(({ s }) => s === 0);
  const kindOn = (q, s) => (s ? kindAfter(beats[s - 1][q], marks[s - 1][q]) : kindBefore[q]);
  for (let b = 1; b < 52; b++) for (let a = 0; a < b; a++) {
    const q = pairOf(a, b);
    if (!onlyBefore && (hand.board.includes(a) || hand.board.includes(b))) continue;
    if (hand.shown[seat] && q !== pairOf(...hand.shown[seat])) continue;
    if (lost && (values[q] >= best || others.flat().includes(a) || others.flat().includes(b))) continue;
    let x = 1;
    for (const { sit, s, out } of mine) {
      const at = WHATS * (sit * KINDS + kindOn(q, s)), size = sizes[sizesAt(sit, kindOn(q, s)) + out - 2];
      x *= out === PAID_ONLY ? does[at + 1] + does[at + 2] : out > 1 ? does[at + 2] * size : does[at + out];
    }
    weights.push([q, x]);
    all += x;
    ways++;
  }
  for (const [q, x] of weights) for (const { sit, s, out } of mine) {
    const at = WHATS * (sit * KINDS + kindOn(q, s)), much = (part * x) / all;
    if (out === PAID_ONLY) for (const j of [1, 2])
      counts.table[at + j] += (much * does[at + j]) / (does[at + 1] + does[at + 2]);
    else counts.table[at + whatOf(out)] += much;
    if (out > 1 && out !== PAID_ONLY) counts.sizes[sizesAt(sit, kindOn(q, s)) + out - 2] += much;
  }
  return Math.log(all / ways);
}
test("a turn gives the same as the 1,326 pairs one by one", () => {
  const world = new World({ players: 30, seed: 5, shorts: 0.4 }), hands = [], random = dice(3);
  // somebody loses without showing, somebody pays and could not have raised, and somebody folds after the flop
  const wanted = [
    (hand) => hand.board.length === 5 && hand.shown.some((two, i) => !two
      && !hand.acts.some(({ who, kind }) => who === i && kind === "fold")),
    (hand) => hand.acts.some(({ kind, allIn, street }, k) => street > 0 && kind === "call" && allIn
      && !looksOf(hand)[k].canRaise),
    (hand) => hand.board.length === 4,
  ];
  while (hands.length < 3) {
    const hand = world.hand();
    if (wanted[hands.length](hand)) hands.push(hand);
  }
  const two = classes(random), store = new Store();
  hands.forEach((hand, h) => store.add(hand, hand.names.map((_, i) => 10 * h + i)));
  const open = Store.open(store.parts()), share = Float64Array.from({ length: 2 * open.size },
    (_, k) => (k % 2 ? 0.3 : 0.7)), { ln, counts } = pass(open, two, share);
  const right = two.map(() => ({ table: new Float64Array(CELLS * WHATS), sizes: new Float64Array(16 * 4 * SIZES) }));
  open.who.forEach((player, p) => two.forEach((one, c) => near(ln[2 * p + c],
    byHand(hands[(player / 10) | 0], player % 10, one, right[c], c ? 0.3 : 0.7))));
  right.forEach(({ table: did, sizes }, c) => {
    did.forEach((x, k) => near(counts[c].table[k], x));
    sizes.forEach((x, k) => near(counts[c].sizes[k], x));
  });
});

test("whoever is paid did not lose, although his cards are not in the file", () => {
  const card = (rank, suit) => 13 * suit + rank, board = [card(0, 0), card(5, 1), card(7, 2), card(9, 3), card(11, 0)],
    acts = [act(2, 0, "call", 1, 1), act(0, 0, "call", 1, 0.5), act(1, 0, "check", 1),
      act(0, 1, "check"), act(1, 1, "check"), act(2, 1, "check")];
  const seen = (winnings) => {
    const store = new Store();
    store.add(table([100, 100, 100], acts, { board, shown: [null, [card(9, 0), card(2, 1)], null], winnings }), [0, 1, 2]);
    return [...store.parts().rowSeen];
  };
  assert.deepEqual(seen(null), [2, 1, 2]);
  assert.deepEqual(seen([0, 3, 0]), [2, 1, 2]);
  assert.deepEqual(seen([3, 0, 0]), [0, 1, 0]); // the other one lost, but not to the cards that are seen
  assert.deepEqual(seen([1, 2, 0]), [0, 1, 2]);
});

test("hands played here can be read as if they were real, and two stores together are the same as one", () => {
  const world = new World({ players: 60, seed: 9, shorts: 0.3 }), all = new Store(),
    halves = [new Store(), new Store()];
  for (let h = 0; h < 600; h++) {
    const hand = world.hand();
    assert.equal(replay(hand).skipped, null);
    all.add(hand, hand.who);
    halves[h < 300 ? 0 : 1].add(hand, hand.who);
  }
  const joined = new Store().join(halves[0].parts()).join(halves[1].parts());
  assert.deepEqual(joined.parts(), all.parts());
});

// --- The fit ---------------------------------------------------------------------------------------------------------
/** A store that the threads can share. */
const shared = (store) => Store.open(Object.fromEntries(Object.entries(store.parts()).map(([name, list]) => {
  const copy = new list.constructor(new SharedArrayBuffer(list.byteLength));
  copy.set(list);
  return [name, copy];
})));
/**
 * How far each class is from the kind of people that most of its players are, in points, by box and part of strength;
 * and who is well placed.
 */
function truthOf(world, store, { classes: found, share }) {
  const K = found.length, mix = found.map(() => world.kinds.map(() => 0)),
    kinds = Array.from(store.who, (who) => world.people[who].kind);
  kinds.forEach((kind, p) => { for (let c = 0; c < K; c++) mix[c][kind] += share[p * K + c]; });
  const mine = mix.map((row) => row.indexOf(Math.max(...row)));
  const right = kinds.filter((kind,
    p) => { const row = [...share.subarray(p * K, p * K + K)]; return mine[row.indexOf(Math.max(
    ...row))] === kind; }).length / store.size;
  const error = (where) => {
    let far = 0, n = 0;
    found.forEach(({ table: does }, c) => {
      const { table: did, times } = world.truth[mine[c]], boxes = new Map();
      for (let cell = 0; cell < CELLS; cell++) {
        const sit = (cell / KINDS) | 0, key = BOX[sit] * 10 + partOf(cell % KINDS);
        if (times[cell] === 0 || !where(sit)) continue;
        if (!boxes.has(key)) boxes.set(key, [0, 0, 0, 0]);
        const box = boxes.get(key);
        for (let j = 0; j < WHATS; j++) box[j] += did[WHATS * cell + j] - times[cell] * does[WHATS * cell + j];
        box[3] += times[cell];
      }
      for (const [a, b, d, times_] of boxes.values()) {
        far += 100 * Math.max(Math.abs(a), Math.abs(b), Math.abs(d));
        n += times_;
      }
    });
    return far / n;
  };
  return { mine, right, after: error((sit) => sit >= SITS_BEFORE), before: error((sit) => sit < SITS_BEFORE),
    few: error((sit) => sit < SITS_BEFORE && FEW[sit] === 1) };
}

test("five known kinds of people come out of 20,000 hands, and worse without seeing any cards", (t) => {
  const world = new World({ players: 600, seed: 1 }), seen = new Store();
  for (let h = 0; h < 20_000; h++) {
    const hand = world.hand();
    seen.add(hand, hand.who);
  }
  const store = Store.open(seen.parts()), goes = [];
  let best = null, first = null;
  for (let seed = 1; seed <= 2; seed++) {
    const one = fit(store, 5, { seed, first, log: (_, value) => goes.push([seed, value]) });
    first = one.first;
    if (best === null || one.value > best.value) best = one;
  }
  // From one turn to the next one it is never less likely, but for what the tables are smoothed.
  goes.forEach(([seed, value], k) => { if (k > 0 && goes[k - 1][0] === seed) assert.ok(value >= goes[k - 1][1] - 1e-4,
    `${goes[k - 1][1]} and then ${value}`); });
  const { mine, right, after, before, few } = truthOf(world, store, best);
  t.diagnostic(`after the flop ${after.toFixed(1)}, before ${before.toFixed(1)}, with few chips ${few.toFixed(1)}`);
  t.diagnostic(`${(100 * right).toFixed(1)} of 100 in their class`);
  assert.ok(after <= 5, `${after}`);
  assert.ok(right >= 0.85, `${right}`);
  const really = world.kinds.map((_, kind) => Array.from(store.who).filter(
    (who) => world.people[who].kind === kind).length / store.size);
  really.forEach((share, kind) => near(best.alpha.reduce((all, x, c) => all + (mine[c] === kind ? x : 0), 0), share,
    0.04));
  // By hands there are more of those who play a lot, but it is the same people.
  const { table: atTheTable, end } = weightsOf(store, best);
  near(atTheTable.reduce((a, b) => a + b), 1);
  near(end.reduce((a, b) => a + b), 1);

  const covered = fit(store, 5, { seed: 1, blind: true }), told = truthOf(world, store, covered);
  t.diagnostic(`without cards: after the flop ${told.after.toFixed(1)}, before ${told.before.toFixed(1)}`);
  assert.ok(told.after > after + 1);
  const fresh = new World({ players: 600, seed: 1001 }), others = new Store();
  for (let h = 0; h < 4000; h++) {
    const hand = fresh.hand();
    others.add(hand, hand.who);
  }
  const test_ = Store.open(others.parts()), gain = likelihoodOf(test_, best).value - likelihoodOf(test_, covered).value;
  t.diagnostic(`how likely new people are, by decision: ${gain.toFixed(3)} more with the cards`);
  assert.ok(gain >= 0.01);
});

test("whoever could not raise does not teach that people do not want to", (t) => {
  // Everybody raises half of the times whatever he has, and at some tables all his rivals are all in or he has little.
  const one = { table: new Float64Array(CELLS * WHATS), sizes: new Float64Array(16 * 4 * SIZES).fill(1 / SIZES) },
    random = dice(8);
  for (let cell = 0; cell < CELLS; cell++) one.table.set([0.2, 0.4, 0.4], WHATS * cell);
  const store = new Store();
  let could = 0;
  for (let h = 0; h < 6000; h++) {
    const n = 3 + Math.floor(3 * random()), hand = play(
      table(Array.from({ length: n }, () => 3 + Math.round(1000 * random()) / 100), []), new Array(n).fill(one),
      random);
    store.add(hand, hand.names.map((_, i) => i));
    looksOf(hand).forEach((look, k) => { if (!look.canRaise && hand.acts[k].kind === "call") could++; });
  }
  const { classes: [found], counts: [did] } = fit(Store.open(store.parts()), 1);
  let raises = 0, times = 0;
  for (let cell = 0; cell < CELLS; cell++) {
    const sit = (cell / KINDS) | 0,
      n = did.table[WHATS * cell] + did.table[WHATS * cell + 1] + did.table[WHATS * cell + 2];
    if (STREET[sit] === 0 && BOX[sit] !== 2) continue; // where it happens
    raises += n * found.table[WHATS * cell + 2];
    times += n;
  }
  t.diagnostic(`${could} could not raise; the table says ${((100 * raises) / times).toFixed(1)} of 100`);
  assert.ok(could > 1000);
  near(raises / times, 0.4, 0.02);
});

test("how many classes: about five of five kinds, and one or two of a single one, never called people", async (t) => {
  const folder = mkdtempSync(path.join(os.tmpdir(), "gente-medida-")), many = SLOW ? 20_000 : 8000;
  try {
    for (const [crowd, right] of [["five", [4, 5, 6]], ["one", [1, 2]]]) {
      const world = new World({ crowd, players: SLOW ? 1200 : 500, seed: 2 }), halves = [new Store(), new Store()];
      for (let h = 0; h < 2 * many; h++) {
        const hand = world.hand();
        halves.forEach((store, half) => store.add(hand, hand.who.map((who) => (who % 2 === half ? who : -1))));
      }
      const [A, B] = halves.map(shared), jobs = [1, 2, 3, 4, 5, 6].flatMap((K) => [1, 2].map((seed) => ({ K, seed })));
      const inA = await fitAll({ store: A, jobs, folder: path.join(folder, `${crowd}-a`), threads: THREADS });
      const { K, chosen, held } = choose([1, 2, 3, 4, 5, 6].map((k) => inA.best((job) => job.K === k)), B);
      t.diagnostic(`${crowd}: ${K} classes; ${held.map(({ value }) => value.toFixed(4)).join(" ")}`);
      assert.ok(right.includes(K), `${K} classes`);
      if (K === 1) continue;
      const inB = await fitAll({ store: B, jobs: jobs.filter((job) => job.K === K),
        folder: path.join(folder, `${crowd}-b`), threads: THREADS });
      const { between, halves: same, people } = comparisonOf(chosen, inB.best((job) => job.K === K));
      t.diagnostic(`between classes ${between.toFixed(1)}, and the same one in the two halves ${same.toFixed(1)}`);
      if (crowd === "one") assert.equal(people, false);
      else assert.ok(between > same);
    }
    assert.ok(existsSync(folder));
  } finally {
    rmSync(folder, { recursive: true });
  }
});
