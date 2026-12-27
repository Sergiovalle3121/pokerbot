// Whether people notice who bets all the time: with answers that were made to notice it, and with those of the test hands.
import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { Answers, ASKED, bandOf, changeOf, empty, notice, OFTEN, reportOf, tableOf, TOGETHER } from "../notice.mjs";
import { CALL, FOLD, RAISE } from "../replay.mjs";

const MIX = fileURLToPath(new URL("mix-2000.zip", import.meta.url)), place = mkdtempSync(path.join(tmpdir(), "notice-"));
test.after(() => rmSync(place, { recursive: true, force: true }));
const near = (value, other, far) => assert.ok(Math.abs(value - other) <= far, `${value} is not near ${other}`);
const odds = (share) => Math.log(share / (1 - share)), often = (x) => 1 / (1 + Math.exp(-x));

/** Answers of those who fold half the times, and `notices` less for each unit of how often he bets, once they know him. Those who bet a lot meet people who fold `less`. */
function made({ notices, less = 0 }) {
  const grid = empty(), middles = [0.16, 0.25, 0.35, 0.45, 0.55, 0.66];
  for (let band = 0; band < 6; band++) {
    for (let together = 0; together < 6; together++) {
      for (const where of [0, 7, 30]) {
        for (let half = 0; half < 2; half++) {
          for (let part = 0; part < 10; part++) {
            const usual = often(0.1 * where / 30), bets = odds(middles[band]);
            const folds = often(odds(usual) - less * bets - (together >= 3 ? notices * bets : 0) + 0.02 * (part % 3 - 1));
            [100, 100 * folds, 10, 100 * usual].forEach((much, sum) => grid.add(much * (1 + where % 2), 1, band, together, where, half, part, sum));
          }
        }
      }
    }
  }
  return grid;
}

test("what they notice is told from who they are", () => {
  near(changeOf(made({ notices: 0.2 }), 1).change, -0.2, 0.01);
  // If those who have just met him also fold less, it is not because of what he does.
  const other = changeOf(made({ notices: 0, less: 0.3 }), 1);
  near(other.change, 0, 1e-9);
  near(changeOf(made({ notices: 0.2, less: 0.3 }), 1).change, -0.2, 0.015);
  near(changeOf(made({ notices: 0.2 }), 1, { what: "raises" }).change, 0, 1e-9);

  const table = tableOf(made({ notices: 0.2 }), 1);
  assert.deepEqual([table.length, table[0].length], [6, 6]);
  near(table[0][0].points, table[5][0].points, 0.2);
  near(table[5][4].points - table[0][4].points, 100 * -0.25 * 0.2 * (odds(0.66) - odds(0.16)), 0.5);
  assert.ok(table[5][4].margin > 0 && table[5][4].margin < 2);
  assert.equal(tableOf(made({ notices: 0 }), 0)[0][0], null); // nobody answered a raise before the flop
});

test("each answer goes with who bets, how often he does it in the other hands, and how much they have played", () => {
  const answers = new Answers(), seats = [0, 1, 2].map((place) => ({ place, group: place + 4, weight: 0.5 })), first = { who: 0 };
  const act = (who, did, more) => ({ who, did, street: 1, raises: 0, leads: false, rivals: 2, x: 0, toCall: 0, on: 0, first: null, ...more });
  // The first one bets half a pot, the second one folds, and the third one has no name.
  const hand = { again: { decisions: [act(0, RAISE), act(1, FOLD, { raises: 1, x: 0.5, first }), act(2, CALL, { raises: 1, x: 0.5, first })] }, boxes: [5, 9, 9], seats };
  for (let k = 0; k < 6; k++) answers.look(k < 5 ? hand : { ...hand, seats: [seats[0], seats[1], null] });
  // In the batch he has done something a hundred times after the flop, and he bet in half of them; the second one has folded to 30 bets of 50.
  const all = new Int32Array(33);
  [all[6], all[7]] = [100, 50];
  [all[11 + 8], all[11 + 9]] = [50, 30];
  [all[22 + 8], all[22 + 9]] = [10, 5]; // too few to know how often he folds
  const grid = answers.sums(all), found = grid.sum(["often", "together", "sum"], { asked: 1 });
  const band = bandOf(49 / 99, OFTEN[1]);
  assert.deepEqual(found[band][0], [2.5, 2.5, 0, 2.5 * (29 / 49)]);
  assert.deepEqual(found[band][1], [0.5, 0.5, 0, 0.5 * (29 / 49)]); // the last one, after five hands together
  assert.equal(grid.sum([], { asked: 1, sum: 0 }), 3);
  assert.equal(grid.sum([], { asked: 1, sum: 0, half: 1, part: 2 }), 3);
  assert.equal(grid.sum([], { asked: 0 }), 0);
});

test("the same comes out with one thread as with two, and it is told", async () => {
  const run = (out, threads) => notice({ zip: MIX, out: path.join(place, out), threads, say: () => {} });
  const [one, two] = [await run("one", 1), await run("two", 2)];
  assert.deepEqual(one.numbers, two.numbers);
  const [first, second] = ["one", "two"].map((out) => readFileSync(path.join(place, out, "se-dan-cuenta.json"), "utf8"));
  assert.equal(first, second);
  const { sides, numbers, together } = JSON.parse(first);
  assert.deepEqual(together, TOGETHER);
  assert.equal(numbers.length, Object.values(sides).reduce((all, size) => all * size, 1));
  const told = reportOf(one);
  for (const name of ASKED) assert.ok(told.includes(`A ${name}: se retira`));
  // Those people do not remember anybody.
  for (const asked of [0, 1]) {
    const { change, margin } = changeOf(one, asked);
    near(change, 0, 2 * margin);
  }
});
