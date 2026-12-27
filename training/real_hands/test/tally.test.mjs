// The counts: against another program that did them on its own over the same two thousand hands, and by hand.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { parseFile } from "../phh.mjs";
import { Census, Players } from "../players.mjs";
import { firstRound } from "../reading.mjs";
import {
  BETWEEN, BOTH, BOXES, boxOf, bytesOf, CALLED, cellOf, CELLS, Counts, Grid, Ledger, LIKE_PEOPLE, LIKE_STRONG, LOST, NOT_PEOPLE, ONLY_PEOPLE, ratesOf, readOf, rowOf, shareOf, sizeOf, SIZES, SMALLEST_BET,
  INVENTED, REAL, strongOf, Tally, TALLIES, UP_TO_QUARTER, UP_TO_THIRD,
} from "../tally.mjs";
import { shareOut, textsOf, Zip } from "../zip.mjs";

const near = (a, b, room = 1e-9, what = "") => assert.ok(Math.abs(a - b) <= room, `${what}: ${a} and not ${b}`);
const PATH = fileURLToPath(new URL("mix-2000.zip", import.meta.url)), { batches, players: everybody } = await firstRound({ path: PATH });

// --- What the bot thinks of each one ---------------------------------------------------------------------------------

test("the eight numbers of a rival, as the app writes them", () => {
  // The bytes are those of the hand engine, which plays like the app.
  for (const [counts, bytes] of [
    [[0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0], [77, 51, 38, 153, 89, 115, 20, 0]], [[1, 1, 1, 1, 0, 1, 0, 0, 0, 0, 1], [102, 80, 69, 131, 89, 115, 54, 16]],
    [[6, 5, 1, 3, 2, 0, 7, 2, 3, 1, 0], [145, 47, 26, 159, 80, 105, 10, 73]], [[19, 4, 3, 8, 6, 1, 12, 5, 4, 3, 1], [59, 43, 35, 175, 101, 145, 15, 143]],
    [[35, 20, 2, 12, 7, 0, 40, 11, 16, 5, 2], [136, 20, 13, 150, 73, 89, 15, 179]], [[75, 40, 13, 55, 29, 3, 68, 22, 27, 14, 0], [132, 45, 16, 136, 83, 129, 2, 213]],
  ]) {
    assert.deepEqual(bytesOf(counts), bytes);
    assert.deepEqual(bytesOf([9, 9, 9, ...counts], 3), bytes);
  }
});

test("P of the examples that are written in the plan", () => {
  for (const [bytes, strong, read] of [
    [[77, 51, 38, 153, 89, 115, 20, 0], 0.3, LIKE_PEOPLE], [[126, 61, 16, 138, 82, 100, 5, 146], 0.026, LIKE_PEOPLE], [[126, 61, 16, 138, 82, 53, 5, 146], 0.095, LIKE_PEOPLE],
    [[88, 51, 23, 165, 79, 123, 8, 185], 0.502, BETWEEN], [[76, 51, 35, 175, 76, 120, 15, 146], 0.852, LIKE_STRONG], [[110, 45, 34, 146, 91, 79, 30, 185], 0.983, LIKE_STRONG],
  ]) {
    near(strongOf(bytes), strong, 0.0006, bytes.join(" "));
    assert.equal(readOf(strongOf(bytes)), read);
  }
});

test("P with the real people among those that he is compared with: the table of docs/encargo-lectura-con-gente-real.md", () => {
  for (const [bytes, today, real] of [
    [[77, 51, 38, 153, 89, 115, 20, 0], 0.3000, 0.3000], [[61, 35, 23, 168, 87, 118, 8, 102], 0.4151, 0.2589],
    [[53, 20, 8, 199, 59, 159, 2, 204], 0.7628, 0.0101], [[45, 35, 29, 179, 45, 120, 8, 102], 0.7249, 0.1800],
    [[46, 32, 14, 187, 71, 174, 2, 204], 0.9971, 0.0422], [[124, 19, 19, 119, 100, 150, 8, 102], 0.0137, 0.0097],
    [[84, 20, 17, 164, 53, 152, 6, 204], 0.0550, 0.0414], [[61, 35, 19, 98, 129, 132, 8, 102], 0.1522, 0.1465],
    [[65, 43, 48, 143, 51, 146, 10, 204], 0.9952, 0.7291], [[81, 59, 49, 163, 67, 133, 37, 159], 0.9816, 0.8336],
    [[104, 36, 43, 128, 61, 63, 33, 204], 0.9998, 0.9646], [[94, 59, 37, 179, 97, 69, 2, 232], 1.0000, 0.9207],
    [[137, 129, 46, 169, 151, 148, 8, 185], 0.0000, 0.0738], [[93, 7, 10, 176, 83, 139, 14, 185], 0.0000, 0.0043],
  ]) {
    near(strongOf(bytes), today, 6e-5, bytes.join(" "));
    near(strongOf(bytes, INVENTED), today, 6e-5, bytes.join(" "));
    near(strongOf(bytes, REAL), real, 6e-5, bytes.join(" "));
  }
});

// --- The places ------------------------------------------------------------------------------------------------------

test("each decision has its place among the forty", () => {
  const of = (more) => BOXES[boxOf({ street: 1, toCall: 0, raises: 0, x: 0, leads: false, rivals: 1, ...more })], facing = (x, more) => of({ toCall: 1, raises: 1, x, ...more });
  assert.deepEqual([of({ street: 0, toCall: 1 }), of({ street: 0, toCall: 1, raises: 1 }), of({ street: 0, toCall: 1, raises: 4 }), of({ street: 0 })], BOXES.slice(0, 4));
  assert.deepEqual([of({ leads: true }), of({ rivals: 2 }), of({ street: 3, leads: true, rivals: 4 })], ["flop gratis, lleva, uno", "flop gratis, no lleva, varios", "river gratis, lleva, varios"]);
  assert.deepEqual([0.36, 0.3601, 0.8999, 0.9, 40].map((x) => facing(x)), ["chica", "media", "media", "grande", "grande"].map((bet) => `flop ante ${bet}, uno`));
  assert.equal(facing(0.1, { street: 3, raises: 2, rivals: 3 }), "river ante otra vez, varios");
  assert.equal(new Set(BOXES).size, 40);
});

test("the eight places of the smallest bet, and the sizes", () => {
  const of = (street, rivals, pot) => CELLS[cellOf(street, { rivals, pot })] ?? null;
  assert.deepEqual([2.9, 3, 9.9, 10].map((pot) => of(1, 1, pot)), ["flop 1 <3", "flop 1 3-10", "flop 1 3-10", "flop 1 10+"]);
  assert.deepEqual([4.9, 5, 9.9, 10].map((pot) => of(2, 1, pot)), ["turn 1 <5", "turn 1 5-10", "turn 1 5-10", "turn 1 10+"]);
  assert.deepEqual([of(1, 2, 9), of(1, 2, 10), of(2, 2, 10), of(1, 3, 10), of(3, 1, 10)], [null, "flop 2 10+", "turn 2 10+", null, null]);
  assert.deepEqual([0.15, 0.2, 0.36, 0.5, 0.89, 0.9, 1.31].map((x) => SIZES[sizeOf(x)]), SIZES);
});

// --- Sums ------------------------------------------------------------------------------------------------------------

test("sums by some of their sides", () => {
  const grid = new Grid({ a: 2, b: 3, c: 4 }), all = [];
  for (let a = 0; a < 2; a++) for (let b = 0; b < 3; b++) for (let c = 0; c < 4; c++) {
    grid.add(a + 10 * b + 100 * c + 1, a, b, c);
    all.push([a, b, c, a + 10 * b + 100 * c + 1]);
  }
  const slow = (test) => all.filter(([a, b, c]) => test(a, b, c)).reduce((sum, [, , , x]) => sum + x, 0);
  assert.deepEqual(grid.sum(["c", "a"], { b: [0, 2] }), [0, 1, 2, 3].map((c) => [0, 1].map((a) => slow((x, y, z) => x === a && y !== 1 && z === c))));
  assert.deepEqual(grid.sum(["b"], { a: 1 }), [0, 1, 2].map((b) => slow((x, y) => x === 1 && y === b)));
  assert.equal(grid.sum([]), slow(() => true));
  assert.throws(() => grid.sum(["d"]), /no "d"/);
  assert.throws(() => grid.sum(["a"], { d: 1 }), /no "d"/);
  const other = new Grid({ a: 2, b: 3, c: 4 });
  other.merge(grid.numbers);
  other.merge(grid.numbers);
  assert.equal(other.sum([]), 2 * slow(() => true));
});

test("the margin is that of the groups of players, not that of the hands", () => {
  const yes = [30, 0, 55, 8], all = [100, 0, 90, 10], p = 93 / 200;
  const { share, margin, groups } = shareOf(yes, all);
  near(share, p);
  near(margin, (1.96 * Math.sqrt((3 / 2) * ((30 - p * 100) ** 2 + (55 - p * 90) ** 2 + (8 - p * 10) ** 2))) / 200);
  assert.equal(groups, 3);
  assert.equal(shareOf([1], [2]).margin, Infinity); // with a single one nobody knows
});

// --- Two thousand hands ----------------------------------------------------------------------------------------------

const wanted = JSON.parse(readFileSync(new URL("mix-2000.json", import.meta.url), "utf8"));
/** Counts batches one after another, and calls `each` with every hand and what comes out of it. */
function count(players, each = () => {}) {
  const zip = new Zip(PATH), results = batches.map((batch) => {
    const tally = new Tally(players, batch);
    for (const [file, text] of textsOf(zip, batch, assert.fail)) for (const hand of parseFile(text, { file: file.name })) each(hand, tally.add(hand), tally);
    return tally.result();
  });
  zip.close();
  return results;
}
const joined = (results) => results.reduce((all, one) => all.add(one), new Counts());

test("the same as another program that counted them on its own", () => {
  const atTwentyFive = [], full = [];
  const { real, small, bets, reading } = joined(count(everybody, (hand, { seats }, { memory }) => seats.forEach(({ place }, i) => {
    const counts = [...memory.now.subarray(11 * place, 11 * (place + 1))];
    if (counts[0] === 25) atTwentyFive.push(memory.seen[place].strong);
    if (counts[0] === 75) full.push([hand.names[i], ...counts]);
  })));
  assert.deepEqual(real.times.sum(["box", "did"]), wanted.real);
  assert.deepEqual(real.times.sum(["box", "did"], { read: LIKE_PEOPLE }), wanted.realP);
  assert.deepEqual(small.times.sum(["cell", "did"], { bet: SMALLEST_BET }), wanted.small);
  assert.deepEqual(small.times.sum(["cell", "did"], { bet: SMALLEST_BET, who: BOTH }), wanted.smallP);
  const river = bets.times.sum(["size"], { street: 2 });
  assert.deepEqual([[river.slice(0, 5).reduce((a, b) => a + b), river[5] + river[6]]], wanted.size);
  const order = (list) => [...list].sort((a, b) => a - b), byName = (list) => new Map(list.map(([name, ...counts]) => [name, counts]));
  assert.equal(atTwentyFive.length, wanted.p25.length);
  order(atTwentyFive).forEach((strong, k) => near(strong, order(wanted.p25)[k], 1e-3)); // it rounded the halves in another way
  assert.deepEqual(byName(full), byName(wanted.seen));
  assert.deepEqual([reading.hands, reading.counted, reading.skipped], [2000, 2000, {}]);
});

/** What memory.rs remembers of a player after these hands, counted in the plain way. `mine` are his places in them. */
function remembered(hands) {
  const counts = new Array(11).fill(0), add = (name) => { counts[TALLIES.indexOf(name)]++; };
  for (const [hand, me] of hands) {
    let street = 0, raises = 0, entered = false, raisedBefore = false, jammed = false;
    for (const { who, street: now, kind, allIn } of hand.acts) {
      if (now !== street) [street, raises] = [now, 0];
      const raise = kind === "bet" || kind === "raise";
      if (who === me) {
        if (street === 0) {
          if (raise || kind === "call") entered = true;
          if (raise) raisedBefore = true;
          if (raises > 0) add("faced_raise");
          if (raises > 0 && kind === "fold") add("folded_to_raise");
          if (raises > 0 && raise) add("reraised");
        } else {
          add("later_actions");
          if (raise) add("later_bets");
          if (raises > 0) add("faced_bet");
          if (raises > 0 && kind === "fold") add("folded_to_bet");
        }
        if (raise && allIn) jammed = true;
      }
      if (raise) raises++;
    }
    add("hands");
    if (entered) add("entered");
    if (raisedBefore) add("raised");
    if (jammed) add("jammed");
  }
  return counts;
}

test("what the bot thinks of somebody never counts the hand that is being looked at, and begins again every 75", () => {
  const before = new Map();
  let looks = 0;
  count(everybody, (hand, { seats }) => seats.forEach((seat, i) => {
    const his = before.get(seat.player) ?? before.set(seat.player, []).get(seat.player);
    if (his.length === 75) his.length = 0;
    if (looks++ % 7 === 0) {
      const bytes = bytesOf(remembered(his));
      assert.deepEqual(seat.bytes, bytes);
      assert.equal(seat.strong, strongOf(bytes));
      assert.deepEqual([seat.read, seat.both], [readOf(seat.strong), seat.strong <= 0.301 && bytes[5] >= 90]);
    }
    his.push([hand, i]);
  }));
  assert.ok(looks > 8000);
});

test("the sums are the same, to the last digit, with one thread and with several", async () => {
  const alone = count(everybody), several = [];
  await shareOut({ worker: fileURLToPath(new URL("second-round.mjs", import.meta.url)), data: { path: PATH, players: everybody.share() }, jobs: batches, threads: 3, each: (result) => several.push(result) });
  assert.deepEqual(several, alone);
  // Put together in another order, or in halves, only the last digits could change.
  const all = joined(alone).parts();
  assert.deepEqual(new Counts().add(all).parts(), all);
});

test("each decision weighs what its player does", () => {
  const players = Object.assign(Object.create(Players.prototype), everybody, { weightOf: (player) => 1 / (1 + (player % 3)) }), by = new Float64Array(200);
  const { real } = joined(count(players, (hand, { boxes, seats, again }) => boxes.forEach((box, k) => {
    if (box !== 5) return;
    const { player, group } = seats[again.decisions[k].who];
    by[group] += 1 / (1 + (player % 3));
  })));
  real.weighted.sum(["group"], { box: 5 }).forEach((sum, group) => near(sum, by[group], 1e-6));
  assert.deepEqual(real.times.sum(["did"], { box: 5 }), wanted.real[5]);
  // The even groups are to adjust and the odd ones to test.
  const { real: plain } = joined(count(Object.assign(Object.create(Players.prototype), everybody, { weightOf: () => 1 }))), groups = plain.weighted.sum(["group"]);
  assert.deepEqual(plain.times.sum(["half"]), [0, 1].map((half) => groups.filter((_, group) => group % 2 === half).reduce((a, b) => a + b, 0)));
});

// --- Hands made by hand ----------------------------------------------------------------------------------------------

const NAMES = ["a", "b", "c", "d", "e", "f", "g"].map((letter) => letter.repeat(22)), BATCH = { site: "PS", level: 50, number: 0 };
let made = 0;
/** Everybody has a hundred big blinds: 2 raises to 3, 1 calls, 1 checks, 2 bets on the flop and 1 answers. */
function hand({ bet = 1, answer = "fold", stacks = [100, 100, 100], ...more } = {}) {
  const act = (who, street, kind, to = 0, adds = to) => ({ who, street, kind, to, adds, allIn: false }), folds = answer === "fold";
  const acts = [act(2, 0, "raise", 3), act(0, 0, "fold", 0.5, 0), act(1, 0, "call", 3, 2), act(1, 1, "check"), act(2, 1, "bet", bet), folds ? act(1, 1, "fold") : act(1, 1, "call", bet)];
  if (!folds) for (const street of [2, 3]) acts.push(act(1, street, "check"), act(2, street, "check"));
  return {
    file: "one", index: made, site: "PS", bigBlind: 0.5, sb: 0.5, antes: stacks.map(() => 0), names: NAMES.slice(0, stacks.length), stacks, blinds: [0.5, 1, 0], dead: [0, 0, 0], late: [], button: 2,
    acts, board: folds ? [0, 5, 10] : [0, 5, 10, 20, 30], shown: [null, null, null], winnings: null, finishing: null, id: `${made++}`, table: "", skipped: null, ...more,
  };
}
/** The first six, as if the first round had seen a hundred hands of them. */
const six = new Players(), census = new Census();
for (let k = 0; k < 100; k++) census.add({ ...hand(), names: NAMES.slice(0, 6), antes: NAMES.slice(0, 6).map(() => 0), stacks: NAMES.slice(0, 6).map(() => 100) });
six.add(census.result(), BATCH);
six.decide();
const tallyOf = (...hands) => { const tally = new Tally(six, BATCH), out = hands.map((one) => tally.add(one)); return { out, ...joined([tally.result()]), result: tally.result() }; };

test("after 75 hands of somebody the bot begins again with him", () => {
  const { out, reads } = tallyOf(...Array.from({ length: 77 }, () => hand())), bytes = out.map(({ seats }) => seats[0].bytes);
  assert.deepEqual([bytes[74][7], bytes[75], bytes[76]], [212, bytes[0], bytes[1]]);
  for (const list of [INVENTED, REAL]) assert.deepEqual(reads.times.sum(["moment", "many"], { list }), [[3, 0], [3, 0], [3, 0], [3, 0]]);
  // Those with a thousand hands or more are also counted apart.
  const [a, b, c] = NAMES.map((name) => six.find("PS", name)), regular = Object.assign(Object.create(Players.prototype), six, { handsOf: (player) => ({ [a]: 999, [b]: 1000, [c]: 5000 })[player] }), tally = new Tally(regular, BATCH);
  for (let k = 0; k < 10; k++) tally.add(hand());
  assert.deepEqual(tally.counts.reads.times.sum(["list", "many"]), [[1, 2], [1, 2]]);
});

test("whether a hand is of the main group, and who leads when somebody bets", () => {
  const cheap = Object.assign(Object.create(Players.prototype), six, { main: [true, false, false] }), main = (level) => new Tally(cheap, { ...BATCH, level }).add(hand()).main;
  assert.deepEqual([50, 100, 400].map(main), [true, false, false]);
  const leads = hand(), other = hand(); // 2 has raised before the flop; in the other one it is 1 who bets
  other.acts.splice(3, 3, { ...leads.acts[4], who: 1 }, { ...leads.acts[5], who: 2 });
  assert.deepEqual(tallyOf(leads, leads, other).bets.times.sum(["leads", "size"], { street: 0 }).map((row) => row[1]), [1, 2]); // one blind of 6.5
});

test("why a hand does not count, and how many there are of each", () => {
  const twice = new Tally(Object.assign(Object.create(Players.prototype), six, { repeated: [Uint32Array.of(1)] }), BATCH);
  const hands = [hand(), hand(), { file: "two", index: 3, site: "PS", skipped: "variant" }, hand({ antes: [0.1, 0.1, 0.1] }), hand({ stacks: [100, Infinity, 100] }), hand({ stacks: [100, 100] }), hand({ board: [0, 5] })];
  assert.deepEqual(hands.map((one) => twice.add(one) !== null), [true, false, false, false, false, false, false]);
  assert.deepEqual(twice.counts.reading, { files: 3, hands: 7, skipped: { variant: 1, "replay-end": 1 }, repeated: 1, antes: 1, noChips: 1, otherTables: 1, counted: 1 });
});

test("only whoever began the hand with 15 to 150 big blinds is counted, and those of up to 75 apart", () => {
  const boxes = (...stacks) => tallyOf(hand({ stacks })).out[0].seats.map((seat) => seat.deep);
  assert.deepEqual([boxes(14.98, 15, 75), boxes(75.02, 150, 150.02)], [[-1, 0, 0], [1, 1, -1]]);
  const { real, notes, tallies, out: [{ boxes: places }] } = tallyOf(hand({ stacks: [100, 60, 151] }));
  assert.deepEqual(places.map((box) => (box < 0 ? null : BOXES[box])), [null, "pre una subida", "pre una subida", "flop gratis, no lleva, uno", null, "flop ante chica, uno"]);
  assert.deepEqual(real.times.sum(["deep"]), [3, 1]);
  assert.equal(notes["decisions with less than 15 big blinds or more than 150"], 2);
  assert.equal(tallies.times.sum(["tally"])[0], 3); // the bot remembers them all the same
});

test("who pays a late blind did not choose to be there before the flop", () => {
  const { out: [{ boxes }], notes } = tallyOf(hand({ late: [1] }));
  assert.deepEqual(boxes.map((box) => box >= 0), [true, true, false, true, true, true]);
  assert.equal(notes["decisions before the flop of who paid a late blind"], 1);
});

test("the answers to a small bet: how small, and to whom it is made", () => {
  const { out: [{ cells }], small } = tallyOf(...[1, 1.06, 1.6, 4].map((bet) => hand({ bet })), ...[1.04, 2].map((bet) => hand({ bet, answer: "call" })));
  assert.deepEqual(cells, [-1, -1, -1, -1, -1, 1]); // 6.5 big blinds in the pot
  assert.deepEqual(small.times.sum(["bet", "did"], { cell: 1 }), [[1, 1, 0], [3, 1, 0], [3, 2, 0]]); // the one of four is more than a third of the pot
  assert.deepEqual([SMALLEST_BET, UP_TO_QUARTER, UP_TO_THIRD], [0, 1, 2]);
  assert.equal(small.times.sum([]), small.times.sum([], { who: BOTH })); // nobody knows them yet: they are taken for people that fold
  // Of who never folds to a bet, the bot thinks that he does not fold enough.
  const calls = Array.from({ length: 20 }, () => hand({ bet: 1, answer: "call" })), who = tallyOf(...calls).small.times.sum(["who"], { bet: SMALLEST_BET });
  assert.ok(who[BOTH] > 0 && who[ONLY_PEOPLE] + who[NOT_PEOPLE] > 0, `${who}`);
  assert.equal(who[BOTH] + who[ONLY_PEOPLE] + who[NOT_PEOPLE], 20);
});

test("how often the smallest bet could be made: nobody has bet yet, and only to those who would get it", () => {
  const chances = (...hands) => tallyOf(...hands).chances.sum(["cell"]);
  assert.deepEqual(chances(hand()), [0, 2, 0, 0, 0, 0, 0, 0]); // on the flop one checks and the other bets: both could
  assert.deepEqual(chances(hand({ stacks: [100, 5, 100] })), [0, 2, 0, 0, 0, 0, 0, 0]); // the chips do not matter
  assert.equal(chances(hand({ names: [NAMES[0], "?", NAMES[2]] }))[1], 0); // of who has no name nobody knows whether he would get it
  // Who never folds to a bet stops getting it; who always raises is not taken for a strong player, but he is never asked to fold.
  const calls = chances(...Array.from({ length: 20 }, () => hand({ answer: "call" })));
  assert.ok(calls[1] >= 20 && calls[1] < 40, `${calls}`);
});

test("whose cards are seen at the end of the hand", () => {
  const act = (who, street, kind, to = 0) => ({ who, street, kind, to, adds: to, allIn: false }), base = hand({ answer: "call" });
  const river = (shown, winnings = null) => ({ ...base, id: `${made++}`, acts: [...base.acts.slice(0, -2), act(1, 3, "check"), act(2, 3, "bet", 5), act(1, 3, "call", 5)], shown, winnings });
  const ace = [12, 25], king = [11, 24], { cards } = tallyOf(river([null, king, ace]), river([null, null, ace]), river([null, ace, king]), river([null, king, null], [0, 0, 18]), hand({ answer: "call" }));
  assert.deepEqual(cards.sum(["who", "seen"]), [[1, 3], [1, 1]]);
  assert.deepEqual([CALLED, LOST], [0, 1]);
});

test("a player with an odd name is not counted, and the rest are", () => {
  const { out: [{ seats, boxes }], tallies, notes } = tallyOf(hand({ names: [NAMES[0], "?", NAMES[2]] }));
  assert.equal(seats[1], null);
  assert.deepEqual(boxes.map((box) => box >= 0), [true, true, false, false, true, false]);
  assert.deepEqual([tallies.times.sum(["tally"])[0], notes["seats of somebody without a usable name"]], [2, 1]);
});

// --- The players, one by one -----------------------------------------------------------------------------------------

test("the players: what each one did in each folder, and his money", () => {
  const ledger = new Ledger(), part = (n, ...more) => tallyOf(...Array.from({ length: n }, () => hand()), ...more).result;
  ledger.add(part(74), BATCH).add(part(80, hand({ answer: "call" })), BATCH).add(part(3), { site: "PS", level: 400 });
  const rows = [...ledger.rows(six)], of = (letter, level) => rows.find((row) => row.level === level && row.who === six.codeOf(six.find("PS", NAMES["abc".indexOf(letter)])));
  assert.equal(rows.length, 6);
  const c = of("c", 50);
  assert.deepEqual([c.hands, c.tally.raised, c.tally.later_actions, c.tally.later_bets], [155, 155, 157, 155]);
  assert.deepEqual([c.won, c.known], [154 * 3.5, 154]); // of the hand that nobody showed, nobody knows
  assert.deepEqual([c.later, c.laterKnown], [5 * 3.5, 5]); // in the first batch he did not get to 75 in a row
  assert.ok(c.at25 < 0.01 && c.at75 < 0.01, `${c.at25} ${c.at75}`); // he raises every hand: that is somebody mad
  assert.deepEqual([of("a", 400).hands, of("a", 400).at25, of("a", 400).at75, of("a", 50).won], [3, null, null, -154 * 0.5]);
  assert.ok(!JSON.stringify(rows).includes(NAMES[0]));

  const all = ledger.joined(six); // there are few hands: the three levels are in the main group
  assert.deepEqual([all.size, [...all.rows(six)].map((row) => row.hands)], [3, [158, 158, 158]]);
  const cheap = Object.assign(Object.create(Players.prototype), six, { main: [true, false, false] });
  assert.deepEqual([...ledger.joined(cheap).rows(six)].map((row) => row.hands), [155, 155, 155]);
  assert.deepEqual(all.readAt25(six).sum(["read"]).reduce((a, b) => a + b), 3);
  const money = all.moneyLater(six, 158).sum(["what", "read"]);
  assert.deepEqual(money.map((row) => row.reduce((a, b) => a + b)).slice(1), [3 * 8, 3]);
  near(money[0].reduce((a, b) => a + b), 0); // what some win the others lose
  assert.equal(all.moneyLater(six, 159).sum([]), 0);
});

test("the money that comes later goes on from one batch to another", () => {
  const part = (n) => tallyOf(...Array.from({ length: n }, () => hand())).result, ledger = new Ledger().add(part(75), BATCH);
  assert.equal(ledger.moneyLater(six, 75).sum([]), 0); // nobody has played anything later
  const [row] = ledger.add(part(10), BATCH).add(part(80), BATCH).rows(six);
  assert.deepEqual([row.hands, row.known, row.laterKnown], [165, 165, 90]);
  assert.equal(ledger.add(part(3), { ...BATCH, site: "PTY" }).size, 6); // the same level at another site is another folder
});

test("nobody counts for more than three hundred hands, neither in the money nor in the rows for new people", () => {
  const even = [0, 1, 2, 3, 4, 5].filter((player) => six.groupOf(player) % 2 === 0), [one, two] = [even[0], even[1]];
  // One won 1 a hand in 1,200, and the other lost 1 in 300: both began with an evening like people. What each one weighs is the same.
  const money = Float64Array.of(1200, 1200, 1125, 1125, 0.1, 0.1, -300, 300, -225, 225, 0.1, 0.1);
  const tallies = Int32Array.of(1200, 120, 0, 0, 0, 0, 0, 0, 0, 0, 0, 300, 60, 0, 0, 0, 0, 0, 0, 0, 0, 0);
  const ledger = new Ledger().add({ players: Int32Array.of(one, two), tallies, money }, BATCH);
  const [[won], [hands], [players]] = ledger.moneyLater(six, 300).sum(["what", "read"]);
  near(won, 1125 / 4 - 225);
  near(hands, 1125 / 4 + 225);
  assert.equal(players, 2);
  const [row] = ledger.styles(six).sum(["style", "what"]);
  assert.deepEqual([row[0], row[1], row[11]], [600, 90, 2]);
});

test("how much players differ from each other, without what is only chance", () => {
  let seed = 7;
  /** From 0 to 1, always the same ones (mulberry32). */
  const random = () => {
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 2 ** 32;
  };
  /** Many players that have answered to `bets` bets, and fold to each one as often as `often` says. */
  const people = (often, bets, many = 4000) => {
    const tallies = new Int32Array(11 * many);
    for (let k = 0; k < many; k++) {
      tallies.set([100, 0, 0, 0, 0, 0, 0, 0, bets(k), 0, 0], 11 * k);
      for (let i = 0; i < bets(k); i++) tallies[11 * k + 9] += random() < often(k) ? 1 : 0;
    }
    return new Ledger().add({ players: Int32Array.from({ length: many }, (_, k) => k), tallies, money: new Float64Array(6 * many) }, BATCH).spread("folded_to_bet", "faced_bet", 20);
  };
  // Half of them fold three of each ten times, and the other half, five: each one is ten points from the mean. With 25 bets, chance alone is another nine.
  const two = people((k) => (k % 2 === 0 ? 0.3 : 0.5), () => 25);
  assert.equal(two.players, 4000);
  near(two.mean, 40, 1);
  near(two.spread, 10, 0.7);
  assert.ok(people(() => 0.4, () => 25).spread < 2.5); // all of them are the same one
  assert.deepEqual(people(() => 0.4, (k) => (k % 4 === 0 ? 20 : 19)).players, 1000);
  assert.deepEqual(people(() => 0.4, () => 19), { least: 20, players: 0, mean: null, spread: null });
});

test("what the bot thinks with 25 hands is of the first ones, also if it begins again", () => {
  const act = (who, street, kind, to = 0, adds = to) => ({ who, street, kind, to, adds, allIn: false }), quiet = () => hand({ acts: [act(2, 0, "fold"), act(0, 0, "fold", 0.5, 0)], board: [] });
  const of = (...hands) => [...new Ledger().add(tallyOf(...hands).result, BATCH).rows(six)][2].at25, mad = Array.from({ length: 75 }, () => hand()), calm = Array.from({ length: 30 }, quiet);
  assert.ok(of(...mad) < 0.01 && of(...calm) > 0.4, `${of(...mad)} ${of(...calm)}`);
  assert.equal(of(...mad, ...calm), of(...mad));
});

test("rows for new people come only from the players to adjust, in four kinds", () => {
  const ledger = new Ledger().add(tallyOf(...Array.from({ length: 10 }, () => hand())).result, BATCH), styles = ledger.styles(six).sum(["style", "what"]);
  const even = ["a", "b", "c"].map((_, k) => six.find("PS", NAMES[k])).map((player, k) => [six.groupOf(player) % 2 === 0, [0, 2, 3][k]]).filter(([yes]) => yes); // a never enters; b calls; c raises
  const people = [0, 0, 0, 0];
  for (const [, style] of even) people[style]++;
  assert.deepEqual(styles.map((row) => row[11]), people);
  assert.deepEqual(styles.map((row) => row[0]), people.map((n) => 10 * n));
  // A quarter of the hands is already in the second half, and so is half of the raises.
  const kinds = (entered, raised) => new Ledger().add({ players: Int32Array.of([0, 1, 2, 3, 4, 5].find((player) => six.groupOf(player) % 2 === 0)), tallies: Int32Array.of(100, entered, raised, 0, 0, 0, 0, 0, 0, 0, 0), money: new Float64Array(6) }, BATCH)
    .styles(six).sum(["style"], { what: 11 }).indexOf(1);
  assert.deepEqual([kinds(24, 11), kinds(24, 12), kinds(25, 12), kinds(26, 13), kinds(0, 0)], [0, 1, 2, 3, 0]);
  const [row, rates] = [rowOf([100, 40, 10, 50, 20, 5, 200, 60, 40, 10, 2]), ratesOf([100, 40, 10, 50, 20, 5, 200, 60, 40, 10, 2])];
  [0.6, 0.3, 0.1, 0.4, 0.5, 0.1, 0.3, 0.25, 0.02].forEach((x, k) => near(row[k], x));
  assert.deepEqual(rates, [0.5, 2, 0.4]);
});
