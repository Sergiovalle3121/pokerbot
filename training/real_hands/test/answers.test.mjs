// The four answers, with figures where it is known what has to come out: the examples of the plan, and each row of its tables.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { asksForPeople, distanceOf, exam, lastRound, LIMITS, mixtures, NO_LEAST, reading, smallBet, WORTH, worthOf } from "../answers.mjs";
import { Answers } from "../bets.mjs";
import { FOUR, NINE_TOGETHER, ROWS, TEN } from "../people.mjs";
import { SITES } from "../phh.mjs";
import { GROUPS } from "../players.mjs";
import { Rows } from "../rivers.mjs";
import { BOXES } from "../tally.mjs";

const near = (got, right, room = 0.005) => assert.ok(Math.abs(got - right) <= room, `${got} is not ${right}`);
const sum = (list) => list.reduce((a, b) => a + b, 0);
const spread = (all, groups = GROUPS) => Float64Array.from({ length: GROUPS }, (_, g) => (g < groups ? all / groups : 0));

// --- 1. The small bet ----------------------------------------------------------------------------------------------------

/** Answers with these folds and raises of each hundred, the same in all the groups, where the nine would do `nine`. */
const answers = (folds, raises, n = 1000, nine = [folds, raises]) => ({
  n, whole: spread(n), folds: spread((n * folds) / 100), raises: spread((n * raises) / 100), said: { folds: spread((n * nine[0]) / 100), raises: spread((n * nine[1]) / 100) },
});
const none = answers(0, 0, 0);
/** To the other bets, they fold this many times more than the nine, of each hundred. */
const others = (points) => ({ whole: spread(5000), off: spread(50 * points) });
/** The eight boxes with the same answers, and only of those that fulfil both conditions. */
const everywhere = (folds, raises, n, nine) => ({ cells: WORTH.map(() => [answers(folds, raises, n, nine), none, none]), others: others(0) });
const all = WORTH.map(() => true);

test("what the small bet is worth: the examples of the plan", () => {
  const worth = (folds, raises, on = null) => worthOf(WORTH.map(() => answers(folds, raises)), false, on), off = ({ each }) => each.filter((cell) => !cell.on).length;
  near(worth(25, 10).total, 2.04);
  near(worth(15, 15).total, 0.75);
  assert.equal(off(worth(15, 15)), 3);
  near(worth(15, 15, all).total, 0.36);
  near(worth(0, 0).total, 0.64);
  assert.equal(off(worth(0, 0)), 2);
  near(worthOf(WORTH.map(({ nine }) => answers(...nine)), false).total, 3.94);
  // With the eight boxes on, 5 raises of each hundred need 11 folds; 15, 21; and 25, 32.
  for (const [raises, folds] of [[5, 11], [15, 21], [25, 32]]) assert.deepEqual([folds - 1, folds].map((some) => worth(some, raises, all).total >= LIMITS.smallBet.total), [false, true], `${raises} raises`);
});

test("the second way: those of the nine in the laboratory, and how much people differ from them in the same places", () => {
  // Where these answers were, the nine would have folded 40 of each hundred times and raised 5: people fold 10 less and raise 5 more.
  const cells = WORTH.map(() => answers(30, 10, 1000, [40, 5])), { each } = worthOf(cells, true);
  each.forEach(({ folds, raises, value }, k) => {
    near(folds, WORTH[k].nine[0] - 10, 1e-9);
    near(raises, WORTH[k].nine[1] + 5, 1e-9);
    near(value, WORTH[k].level + WORTH[k].folds * folds - WORTH[k].raises * raises, 1e-9);
  });
  // The worse of the two ways is the one that counts.
  assert.equal(smallBet(everywhere(30, 10, 1000, [20, 12]), {}).way, 0);
  assert.equal(smallBet(everywhere(50, 2, 1000, [60, 1]), {}).way, 1);
});

test("the margin of the small bet comes from how much the players differ, and from how much the table is off", () => {
  const even = answers(30, 5), odd = answers(30, 5);
  for (let g = 0; g < GROUPS; g += 2) {
    odd.folds[g] += odd.folds[g + 1]; // half of the groups fold twice as much, and the others never
    odd.folds[g + 1] = 0;
  }
  const margin = (one) => worthOf([one, ...WORTH.slice(1).map(() => null)], false).margin;
  near(margin(even), 0, 1e-9);
  // Each group is 1/200 of the answers, and moves 30 points up or down: 1.96 · times · a · 30 · √(200/199 · 200) / 200.
  near(margin(odd), (1.96 * 1.99 * 0.012 * 30 * Math.sqrt((200 / 199) * 200)) / 200, 1e-9);
  // All the players do the same, but the table is not exact.
  near(smallBet(everywhere(30, 5), {}).margin, LIMITS.smallBet.error, 1e-9);
  assert.deepEqual([[17, 15], [30, 5]].map((how) => { const { total, near: doubt } = smallBet(everywhere(...how), {}); return [Math.abs(total - 1) < LIMITS.smallBet.error, doubt]; }), [[true, true], [false, false]]);
});

test("who folds less than the nine to the other bets makes the bot lose; and who folds more, does not make it win", () => {
  const cells = WORTH.map(() => answers(30, 5)), how = (some) => worthOf(cells, false, all, some), plainly = worthOf(cells, false, all);
  near(how(others(0)).total, plainly.total, 1e-9);
  how(others(-20)).each.forEach(({ value }, k) => near(value, plainly.each[k].value - 20 * WORTH[k].others, 1e-9));
  assert.ok(WORTH.every((box) => box.others >= 0) && how(others(-20)).total < plainly.total - 0.5);
  assert.deepEqual([how(others(20)).total, how(others(20)).margin], [plainly.total, plainly.margin]);
  // The groups that fold more to those bets are not the ones that fold more to the small one: the margin has both things.
  const uneven = others(-20), much = sum(WORTH.map((box) => box.times * box.others));
  uneven.off.forEach((off, g) => { uneven.off[g] = g % 2 === 0 ? 2 * off : 0; });
  near(how(uneven).total, how(others(-20)).total, 1e-9);
  near(how(uneven).margin, (1.96 * much * 20 * Math.sqrt((200 / 199) * 200)) / 200, 1e-9);
});

/**
 * What the bot won with the small bet in the laboratory, against ten kinds of people who fold less or more than the nine to every
 * bet, or only to the others: in each box, how they answered and what each bet was worth. `others` is what this program finds.
 */
const LAB = JSON.parse(readFileSync(new URL("lab.json", import.meta.url)));

test("the table says what the laboratory saw with people who fold less and more to every bet", () => {
  const off = LAB.map(({ name, others: more, boxes }) => {
    const cells = boxes.map(({ folds, raises }, k) => answers(folds, raises, 1000, WORTH[k].nine)), won = (on) => sum(boxes.map(({ worth }, k) => (on[k] ? WORTH[k].times * worth : 0)));
    const [now, before] = [others(more), null].map((some) => worthOf(cells, false, all, some).total - won(all));
    // Nothing is approved that did not win there; and what won clearly is approved.
    const { decision, total, cells: found } = smallBet({ cells: cells.map((one) => [one, none, none]), others: others(more) }, {}), on = found.map((cell) => cell.on), right = won(on);
    assert.ok(Math.abs(total - right) <= LIMITS.smallBet.error, `${name}: ${total} is not ${right}`);
    if (decision === "stays" || decision === "some") assert.ok(right >= LIMITS.smallBet.total, `${name}: ${decision}, and it won ${right}`);
    else assert.ok(right < LIMITS.smallBet.total + LIMITS.smallBet.error, `${name}: ${decision}, and it won ${right}`);
    return { more, now, before };
  });
  const typical = (list) => Math.sqrt(sum(list.map((x) => x * x)) / list.length), less = off.filter(({ more }) => more < 0);
  assert.ok(typical(off.map(({ now }) => now)) <= 0.55, "it is off by more than what the plan says");
  assert.ok(typical(less.map(({ before }) => before)) > 1.2, "without the folds to the other bets it was off by much more");
});

test("each row of the table of the small bet", () => {
  const decide = (some, sites = {}) => { const { decision, total } = smallBet(some, sites); return [decision, +total.toFixed(2)]; }, bad = everywhere(0, 25, 1000, [40, 5]);
  assert.deepEqual(decide(everywhere(30, 5)), ["stays", 3.17]);
  const change = (some, box, list) => ({ ...some, cells: some.cells.map((had, k) => (k === box ? list : had)) });
  const { decision, total, cells } = smallBet(change(everywhere(30, 5), 0, [answers(0, 30), none, none]), {}); // this one loses
  assert.equal(decision, "some");
  assert.deepEqual([cells.map(({ on }) => on), cells.map(({ loses }) => loses)], [[false, ...all.slice(1)], [true, ...all.slice(1).map(() => false)]]);
  near(total, 3.17 - 1.99 * (-0.11 + 0.012 * 30 - 0.017 * 5));
  assert.deepEqual(decide(everywhere(15, 15)), ["off", 0.75]);
  // It is worth it, but in most of the sites it is not: only those with 400 answers are looked at.
  const good = everywhere(40, 5), few = everywhere(0, 25, 40, [40, 5]);
  assert.equal(decide(good, { PS: good, FTP: bad, PTY: bad })[0], "off");
  assert.equal(decide(good, { PS: good, FTP: bad })[0], "stays"); // half of them is not most of them
  assert.equal(decide(good, { PS: good, FTP: few, PTY: few })[0], "stays");
  assert.deepEqual(smallBet(good, { PS: good, FTP: few }).sites.map(({ answers: many, counts }) => [many, counts]), [[8000, true], [320, false]]);
  // A box of a site with less than 50 answers takes those of all of them.
  near(smallBet(good, { FTP: few }).sites[0].total, smallBet(good, {}).total, 1e-9);
  // Who folds much less, or much more, than anybody in the laboratory is somebody that has not been tried.
  const [least, top] = LIMITS.smallBet.tried;
  assert.deepEqual([least - 1, least + 1, top - 1, top + 1].map((points) => smallBet({ ...good, others: others(points) }, {}).decision === "measured"), [true, false, false, true]);
  assert.equal(smallBet({ ...good, others: null }, {}).decision, null); // and nobody knows of whom this is not known
});

test("a box that loses, but not more than its margin, does not change the plan", () => {
  // Only sixteen groups answer, and one of them always folds: 6.25 of each hundred, and the bet is worth -0.035.
  const some = everywhere(30, 5), few = (which) => Float64Array.from({ length: GROUPS }, (_, g) => (g < which ? 25 : 0)), zero = spread(0);
  some.cells[0] = [{ n: 400, whole: few(16), folds: few(1), raises: zero, said: { folds: few(1), raises: zero } }, none, none];
  const { decision, cells: [first] } = smallBet(some, {});
  assert.deepEqual([first.on, first.near, first.loses, decision], [false, true, false, "stays"]);
});

test("whose answers count when there are few", () => {
  const box = (...ns) => ns.map((n, k) => answers(20 + 10 * k, 5, n)), bet = (list) => smallBet({ cells: WORTH.map(() => list), others: others(0) }, {}), from = (list) => bet(list).cells[0];
  assert.deepEqual([box(400, 900, 900), box(399, 400, 900), box(399, 399, 400), box(399, 399, 399)].map((list) => from(list).from), ["both", "everybody", "quarter", null]);
  assert.deepEqual([box(400, 900, 900), box(399, 400, 900), box(399, 399, 400)].map((list) => Math.round(from(list).ways[0].folds)), [20, 30, 40]);
  assert.equal(from(box(399, 399, 399)).on, false);
  // Without answers nobody knows. With those of a box that loses, and the others empty, neither: they could be enough.
  assert.equal(bet(box(399, 399, 399)).decision, null);
  const one = everywhere(0, 0, 0);
  one.cells[0] = [answers(0, 30), none, none];
  assert.deepEqual([smallBet(one, {}).decision, smallBet(one, {}).could > 1], [null, true]);
  one.cells = one.cells.map((list, k) => (k === 4 ? list : [answers(0, 30), none, none])); // with only one empty it cannot get there
  assert.equal(smallBet(one, {}).decision, "off");
});

/** The answers one by one: `[box, who bets, folds, leads, deep, times]`. */
function oneByOne(list) {
  const rows = new Answers();
  for (const [cell, bettor, did, leads, deep, times] of list) {
    for (let k = 0; k < times; k++) rows.add({ site: "PS", cell, bettor, seat: { group: k % GROUPS, weight: 1, deep }, did, folds: 0.4, raises: 0.05, leads });
  }
  return rows.result();
}

test("if it hangs on the ten who bet most, nobody knows; and what it would be with other places and other chips", () => {
  const boxes = WORTH.map((_, k) => k), some = everywhere(40, 5, 1000, [40, 5]);
  // To twenty players who bet a lot they fold always, and to a hundred who do it less, never.
  const mine = (often) => boxes.flatMap((box) => [...Array.from({ length: often }, (_, k) => [box, k, 0, false, 1, 40]), ...Array.from({ length: 100 }, (_, k) => [box, 100 + k, 1, false, 1, 6])]);
  const { decision, looks } = smallBet({ ...some, rows: oneByOne(mine(10)) }, {});
  assert.deepEqual([decision, looks.makers, looks.share], [null, 110, 40]);
  near(looks.without, worthOf(WORTH.map(() => answers(0, 0, 1000, [40, 5])), true).total, 1e-6);
  assert.equal(smallBet({ ...some, rows: oneByOne(mine(40)) }, {}).decision, "stays");
  // In the order of the plan: with people so far from what has been tried, that is said first.
  assert.equal(smallBet({ ...some, others: others(LIMITS.smallBet.tried[0] - 1), rows: oneByOne(mine(10)) }, {}).decision, "measured");
  // In the second box, who has the lead always folds and who has not, never: half and half here, and 63 of each hundred against the bot.
  const { looks: places } = smallBet({ ...some, rows: oneByOne([[1, 7, 0, true, 1, 500], [1, 8, 1, false, 0, 500]]) }, {}), box = WORTH[1];
  assert.deepEqual([places.leads[1], places.leads[0]], [0.5, null]);
  near(places.leading - smallBet(some, {}).total, box.times * (box.folds * (63 - 40) + box.raises * 5), 1e-6); // and nobody raises
  near(places.fewChips - smallBet(some, {}).total, box.times * (box.folds * -40 + box.raises * 5), 1e-6);
});

test("how much it would be with the times that people give to do it", () => {
  const some = everywhere(30, 5), chances = WORTH.map((box) => box.chances);
  near(smallBet({ ...some, chances }, {}).here, smallBet(some, {}).total, 1e-9);
  near(smallBet({ ...some, chances: chances.map((times) => times / 3) }, {}).here, smallBet(some, {}).total / 3, 1e-9);
  near(smallBet({ ...some, chances: chances.map((times) => 3 * times) }, {}).here, smallBet(some, {}).total, 1e-9); // the bot bets as often as it wants
  near(smallBet(some, {}).apiece, smallBet(some, {}).total / sum(WORTH.map(({ times }) => times)), 1e-9);
});

// --- 2. The last round ---------------------------------------------------------------------------------------------------

test("every mixture of four people, in tenths", () => {
  const some = mixtures(4);
  assert.deepEqual([some.length, new Set(some.map(String)).size], [84, 84]);
  assert.ok(some.every((weights) => weights.length === 4 && Math.min(...weights) >= 0.1 && Math.abs(sum(weights) - 1) < 1e-9));
  assert.deepEqual(mixtures(2, 3), [[0.1, 0.2], [0.2, 0.1]]);
});

const RIVER = ["river ante chica, uno", "river ante media, uno", "river ante grande, uno", "river gratis, lleva, uno", "river gratis, no lleva, uno"].map((name) => BOXES.indexOf(name));
/**
 * Rows of players who decide once in each of the five places, or in some, and do what the number counts in `real` of each hundred of
 * them. Each of the four people would do it `foreseen[k]` of each hundred times. With `bluffs`, they all show one, that nobody foresees.
 */
function players(real, foreseen, { many = 2400, places = RIVER, bluffs = false } = {}) {
  const rows = new Rows(), q = new Float32Array(3 * ROWS * places.length), box = Uint8Array.from(places), did = new Uint8Array(places.length), like = new Float32Array(ROWS * places.length), big = new Uint8Array(places.length);
  const end = bluffs ? { group: 0, ln: TEN.map(() => 0), groups: Float32Array.from({ length: 4 * ROWS }, (_, i) => (i % 4 === 3 ? 1 : 0)) } : null;
  for (let who = 0; who < many; who++) {
    places.forEach((_, i) => {
      const yes = (who * [7, 1009, 1453, 1901, 2203][i]) % many < (many * real) / 100, which = i < 3 ? 0 : 2; // each place with other players
      did[i] = yes ? which : 1;
      for (let r = 0; r < ROWS; r++) {
        const chance = foreseen[FOUR.indexOf(r)] ?? 50;
        for (let j = 0; j < 3; j++) q[3 * (ROWS * i + r) + j] = j === which ? chance / 100 : j === 1 ? 1 - chance / 100 : 0;
        like[ROWS * i + r] = yes ? chance / 100 : 1 - chance / 100;
      }
    });
    rows.add({ site: "PS", seat: { group: who % GROUPS, weight: 1 }, mine: places.map((_, i) => i), said: { box, did, big, q, like }, end, shown: bluffs ? 0 : -1 });
  }
  return rows.result();
}
const seen = { bluffs: new Set([SITES.indexOf("PS")]), losers: new Set() };

test("each row of the table of the last round", () => {
  // The four do the same as people: nothing changes.
  const same = lastRound(players(40, [40, 40, 40, 40]), seen);
  assert.deepEqual([same.decision, same.near], ["stays", false]);
  near(same.now.worst.points, 0, 1);
  assert.deepEqual(same.now.numbers.map((one) => one?.who ?? null), ["test", "test", "test", "test", "test", null, null]); // nobody showed a bluff
  // Only one of them does what people do. Equal parts are 22 points off; with seven tenths of that one it is 9: other weights.
  const other = lastRound(players(50, [50, 20, 20, 20]), seen);
  assert.deepEqual([other.decision, other.tried], ["weights", [0.7, 0.1, 0.1, 0.1]]);
  near(other.now.worst.points, 22.5, 1);
  near(other.moved.worst.points, 9, 1);
  near(other.nearer.points, other.now.distance.points - other.moved.distance.points, 1e-9);
  assert.ok(other.nearer.points > 10);
  // Nobody does it: measured people.
  assert.equal(lastRound(players(80, [50, 20, 20, 20]), seen).decision, "measured");
  // Equal parts do, so they stay, even if there is something nearer: they are what has been measured.
  const enough = lastRound(players(40, [40, 25, 25, 25]), seen);
  assert.deepEqual([enough.decision, enough.tried], ["stays", [0.7, 0.1, 0.1, 0.1]]);
  assert.ok(enough.nearer.points > 2 * LIMITS.lastRound.nearer && enough.moved.fits);
  // Without decisions there is no answer.
  assert.equal(lastRound(new Float32Array(0), seen).decision, null);
});

test("if one of the numbers of what is done is missing, nobody knows if the four do; but if another one is far, they do not", () => {
  const four = RIVER.slice(0, 4), missing = lastRound(players(40, [40, 40, 40, 40], { places: four }), seen);
  assert.deepEqual([missing.decision, missing.near, missing.now.fits, missing.now.numbers[4]], [null, false, true, null]);
  assert.equal(lastRound(players(80, [50, 20, 20, 20], { places: four }), seen).decision, "measured");
});

test("the bluffs are told, and they do not decide", () => {
  const { decision, now } = lastRound(players(40, [40, 40, 40, 40], { bluffs: true }), seen);
  assert.deepEqual([decision, Math.round(now.numbers[5].points), now.numbers[5].real], ["stays", 100, 100]);
  near(now.worst.points, 0, 1);
  near(now.distance.points, 0, 1);
});

test("the players to test with decide; if they are few, everybody; and if not even so, that number does not", () => {
  const who = (many) => lastRound(players(40, [40, 40, 40, 40], { many }), seen).now.numbers[0]?.who ?? null;
  assert.deepEqual([2000, 1998, 1000, 998].map(who), ["test", "everybody", "everybody", null]);
  // Those who are only to adjust with do not move what is compared, but they do choose the mixture.
  const { now } = lastRound(players(40, [40, 40, 40, 40]), seen);
  assert.equal(now.numbers[0].n, 1200);
  // Those to adjust with do what the first one does, and those to test with, what the second one does.
  const [first, second] = [players(50, [50, 20, 20, 20]), players(20, [50, 20, 20, 20])], mixed = [];
  for (const [rows, half] of [[first, 0], [second, 1]]) for (let at = 0; at < rows.length; at += rows[at]) if (rows[at + 2] % 2 === half) mixed.push(...rows.subarray(at, at + rows[at]));
  const { tried, moved } = lastRound(Float32Array.from(mixed), seen);
  assert.equal(tried[0], 0.7);
  near(moved.worst.points, 21, 1);
});

// --- 3. The exam -----------------------------------------------------------------------------------------------------------

/** The forty boxes. The nine fold 30 of each hundred times, and people, this much more: before the flop, when it is free, and before a bet. */
const forty = ({ before = 0, free = 0, facing = 0 }, n = 5000) => BOXES.map((_, k) => {
  const said = Array.from({ length: ROWS }, () => [spread(0), spread(100), spread(0)]), more = k < 4 ? before : k < 16 ? free : facing, all = k < 16 ? 300 : 100;
  said[NINE_TOGETHER] = [spread(0.3 * all), spread(0.7 * all), spread(0)];
  return { n, whole: spread(all), done: [spread(((30 + more) * all) / 100), spread(((70 - more) * all) / 100), spread(0)], said };
});
const alike = { folds: { players: 5000, spread: 9 }, enters: { players: 5000, spread: 8 } };

test("the distance of a box is its largest difference, and that of several, their mean", () => {
  const box = (off, whole) => ({ whole: spread(whole), off: off.map((x) => spread((x * whole) / 100)) });
  const { points, margin, each } = distanceOf([box([-10, 4, 6], 300), box([1, -3, 2], 100)]);
  assert.deepEqual(each.map((one) => +one.points.toFixed(6)), [10, 3]);
  near(points, (300 * 10 + 100 * 3) / 400, 1e-9);
  near(margin, 0, 1e-9);
  assert.equal(distanceOf([]), null);
});

test("each row of the exam: what is looked at, and the worst of it decides", () => {
  const { exam: limits } = LIMITS, decide = (more, spreads = alike, asked = false, n = 5000) => exam(forty(more, n), spreads, asked);
  const over = ({ decision, looks }) => [decision, looks.filter((one) => one.over > 0).map(({ what }) => what).join()];
  assert.deepEqual(over(decide({ before: 14.9, free: 7.9, facing: 7.9 })), ["stays", ""]);
  // After the flop, in everything: one limit, and the second one.
  assert.deepEqual(over(decide({ free: 8.1, facing: 8.1 })), ["measured", "after"]);
  assert.deepEqual(over(decide({ free: 11.9, facing: 11.9 })), ["measured", "after"]);
  assert.deepEqual(over(decide({ free: 12.1, facing: 11.9 })), ["strict", "after"].map((x, k) => (k === 0 ? (decide({ free: 12.1, facing: 11.9 }).distance.points > limits.veryFar ? x : "measured") : x)));
  assert.deepEqual(over(decide({ free: 12.5, facing: 11.9 })), ["strict", "after"]);
  // If nobody has bet they do the same, and that hides what they do before a bet: in everything it is only two fifths of it.
  const hidden = decide({ facing: 12.1 });
  assert.deepEqual(over(hidden), ["measured", "facing"]);
  near(hidden.distance.points, 12.1 * 0.4, 1e-6);
  assert.deepEqual(over(decide({ facing: 17.9 })), ["measured", "facing"]);
  assert.deepEqual(over(decide({ facing: 18.1 })), ["strict", "facing"]);
  // Before the flop, and how much a player is different from another, only ask for measured people.
  assert.deepEqual(over(decide({ before: 15.1 })), ["measured", "before"]);
  assert.deepEqual(over(decide({ before: 60 })), ["measured", "before"]);
  const apart = (what, points, many = 5000) => decide({}, { ...alike, [what]: { players: many, spread: points } });
  assert.deepEqual([apart("folds", 14.9), apart("folds", 15.1), apart("enters", 17.9), apart("enters", 18.1)].map(over), [["stays", ""], ["measured", "folds"], ["stays", ""], ["measured", "enters"]]);
  // Another question asks for it.
  assert.deepEqual(over(decide({}, alike, true)), ["measured", ""]);
  // What cannot be looked at is not right: nobody knows. But if something else is far, that is enough.
  assert.deepEqual(over(apart("folds", 40, 299)), [null, ""]);
  assert.deepEqual(over(decide({}, alike, false, 999)), [null, ""]);
  assert.deepEqual(over(decide({}, { ...alike, folds: { players: 10, spread: 3 }, enters: { players: 5000, spread: 30 } })), ["measured", "enters"]);
  assert.equal(decide({}).boxes, 36);
});

test("the exam says when a limit is by a little", () => {
  const boxes = forty({ free: 7.5, facing: 7.5 });
  assert.equal(exam(boxes, alike, false).near, false);
  for (const { done, whole } of boxes) for (let g = 0; g < GROUPS; g++) { const more = (g % 2 === 0 ? 0.3 : -0.3) * whole[g]; done[0][g] += more; done[1][g] -= more; } // each group is on one side or the other
  const { near: doubt, looks: [after], decision } = exam(boxes, alike, false);
  assert.deepEqual([doubt, after.near, after.over, decision], [true, true, 0, "measured"]); // and by a little it is not good enough
});

test("a yes by a little asks for measured people, and a no by a little is still a no", () => {
  const asks = (decision, near) => asksForPeople({ decision, near });
  assert.deepEqual(["stays", "some", "weights", "measured", "off", null].map((decision) => [asks(decision, false), asks(decision, true)]), [
    [false, true], [false, true], [false, true], [true, true], [false, false], [false, false],
  ]);
  // Where there is nothing to say by a little, it is not said.
  assert.deepEqual([others(LIMITS.smallBet.tried[0] - 1), null].map((some) => smallBet({ ...everywhere(17, 15), others: some }, {}).near), [false, false]);
});

// --- 4. The reading --------------------------------------------------------------------------------------------------------

test("each row of the reading, and when it is by a little", () => {
  /** `people` of each hundred players, one in each ten groups or in all of them, look like people, and the others, strong. */
  const reads = (people, players = 2000) => { const whole = spread(players), yes = spread((players * people) / 100); return [yes, spread(0), whole.map((x, g) => x - yes[g])]; };
  const decide = (...how) => reading(reads(...how)).decision;
  assert.deepEqual([45, 44.9, 25, 24.9].map((people) => decide(people)), ["enough", "some", "some", "rows"]);
  assert.equal(decide(90, 999), null);
  const { people, strong, players: many } = reading(reads(60));
  assert.deepEqual([many, people.points, strong.points].map(Math.round), [2000, 60, 40]);
  assert.equal(reading(reads(60)).near, false);
  // The same number, but each player is one thing or the other: now the margin is of some points.
  const apart = [0, 1, 2].map((kind) => Float64Array.from({ length: GROUPS }, (_, g) => ((g % 100 < 47 ? 0 : 2) === kind ? 10 : 0)));
  const doubtful = reading(apart);
  assert.deepEqual([doubtful.decision, doubtful.near], ["enough", true]);
  near(doubtful.people.margin, 1.96 * Math.sqrt((200 / 199) * 200 * 0.47 * 0.53) / 200 * 100, 0.01);
});

test("with made-up hands the limits are the same, and only the least numbers are not", () => {
  for (const [question, limits] of Object.entries(LIMITS)) {
    const changed = Object.keys(limits).filter((what) => String(limits[what]) !== String(NO_LEAST[question][what]));
    assert.ok(changed.every((what) => ["answers", "ofASite", "times", "decisions", "players"].includes(what)), `${question}: ${changed}`);
  }
  assert.equal(TEN.length, 10);
});
