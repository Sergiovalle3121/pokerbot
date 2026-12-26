// The answers to the smallest bet, one by one.
import test from "node:test";
import assert from "node:assert/strict";
import { Answers, bettorsOf, inCells, leadsOf } from "../bets.mjs";
import { FOLD, RAISE } from "../replay.mjs";

const near = (got, right, room = 1e-6) => assert.ok(Math.abs(got - right) <= room, `${got} is not ${right}`);
const answer = (more) => ({ site: "PS", cell: 1, bettor: 7, seat: { group: 3, weight: 0.5, deep: 0 }, did: FOLD, folds: 0.4, raises: 0.1, leads: false, ...more });
const of = (...list) => { const rows = new Answers(); for (const one of list) rows.add(answer(one)); return rows.result(); };

test("one by one they are the same as all together, also when they are many", () => {
  const list = Array.from({ length: 300 }, (_, k) => ({ cell: k % 8, did: k % 3, seat: { group: k % 200, weight: 1, deep: 1 } })), cells = inCells(of(...list));
  cells.forEach(({ n, whole, folds, raises, said }, c) => {
    const mine = list.filter(({ cell }) => cell === c), sum = (numbers) => numbers.reduce((a, b) => a + b, 0), how = (what) => mine.filter(({ did }) => did === what).length;
    assert.deepEqual([n, sum(whole), sum(folds), sum(raises)], [mine.length, mine.length, how(FOLD), how(RAISE)]);
    near(sum(said.folds), 0.4 * mine.length, 1e-4);
    near(sum(said.raises), 0.1 * mine.length, 1e-4);
  });
  assert.equal(inCells(of()).every(({ n }) => n === 0), true);
});

test("some of them can count for more or for nothing", () => {
  const rows = of({}, { bettor: 8, did: RAISE }, { bettor: 9, leads: true, seat: { group: 3, weight: 1, deep: 1 } }), [, cell] = inCells(rows, (box, who, leads, deep) => (who === 8 ? 0 : leads && deep === 1 && box === 1 ? 3 : 1));
  assert.deepEqual([cell.n, cell.whole[3], cell.folds[3], cell.raises[3]], [2, 3.5, 3.5, 0]);
  near(cell.said.folds[3], 0.4 * 3.5);
});

test("who makes these bets, and how often who answers has the lead", () => {
  const rows = of({ bettor: 5 }, { bettor: 5, leads: true }, { bettor: 9, seat: { group: 1, weight: 0.75, deep: -1 } }, { bettor: -1, cell: 6, leads: true }); // the last one has no usable name
  assert.deepEqual(bettorsOf(rows), [[5, 1], [9, 0.75]]);
  const leads = leadsOf(rows);
  near(leads[1], 0.5 / 1.75);
  assert.deepEqual([leads[0], leads[6]], [null, 1]);
});
