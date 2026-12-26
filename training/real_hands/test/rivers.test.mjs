// The last street between two: the seven numbers for any mixture of people, and which mixture explains the players best.
import test from "node:test";
import assert from "node:assert/strict";
import { NINE_TOGETHER, ROWS, TEN } from "../people.mjs";
import { SITES } from "../phh.mjs";
import { FOLD, RAISE } from "../replay.mjs";
import { only, Rows, sevenOf, SEVEN, weightsOf } from "../rivers.mjs";
import { BOXES } from "../tally.mjs";

const near = (got, right, room = 1e-6) => assert.ok(Math.abs(got - right) <= room, `${got} is not ${right}`);
const box = (name) => BOXES.indexOf(name), everybody = new Set(SITES.keys()), PS = SITES.indexOf("PS");
/** What the people say of some decisions, `[box, did, big, folds, raises, likes]`, where each of the last three has a number for each person; the nine together would do like the first one. */
function said(decisions) {
  const all = { box: Uint8Array.from(decisions, ([where]) => box(where)), did: Uint8Array.from(decisions, ([, did]) => did), big: Uint8Array.from(decisions, ([, , big]) => big), q: new Float32Array(3 * ROWS * decisions.length), like: new Float32Array(ROWS * decisions.length) };
  decisions.forEach(([, , , folds, raises, likes], i) => {
    for (const r of [...TEN.keys(), NINE_TOGETHER]) {
      const k = r === NINE_TOGETHER ? 0 : r;
      all.q.set([folds[k], 1 - folds[k] - raises[k], raises[k]], 3 * (ROWS * i + r));
      if (r !== NINE_TOGETHER) all.like[ROWS * i + r] = likes[k];
    }
  });
  return all;
}
const each = (first, others) => TEN.map((_, k) => (k === 0 ? first : others));
const add = (rows, { site = "PS", group = 1, weight = 1, decisions, shown = -1, end = null }) => rows.add({ site, seat: { group, weight }, mine: decisions.map((_, i) => i), said: said(decisions), end, shown });
/** The cards that he showed: of `STRENGTHS[strength]`, and each person would have them so often. */
const cards = (strength, weak) => ({ group: strength, ln: TEN.map(() => 0), groups: Float32Array.from({ length: 4 * ROWS }, (_, i) => (i % 4 === 0 ? weak[Math.min(i >> 2, 9)] : (1 - weak[Math.min(i >> 2, 9)]) / 3)) });

test("the seven numbers: what was done, and what a mixture would do after what he has already done", () => {
  const rows = new Rows();
  // First he checks when it is free, and then he folds to a big bet. The first person says that he would have bet there nine times of ten.
  add(rows, { group: 3, weight: 0.5, decisions: [["river gratis, no lleva, uno", 1, 0, each(0, 0), each(0.9, 0.3), each(0.1, 0.7)], ["river ante grande, uno", FOLD, 0, each(1, 0.4), each(0, 0), each(1, 0.4)]] });
  add(rows, { group: 4, decisions: [["river ante grande, uno", RAISE, 0, each(1, 0.4), each(0, 0.1), each(0.03, 0.1)]] });
  const all = rows.result(), two = only([0, 1]), { times, whole, done, said: foreseen } = sevenOf(all, two, { bluffs: everybody, losers: everybody });
  assert.deepEqual(times, [[0, 0], [0, 0], [1, 1], [0, 0], [0, 1], [0, 0], [0, 0]]); // to adjust with, and to test with
  assert.deepEqual([whole[4][3], done[4][3], whole[2][3], done[2][3], whole[2][4], done[2][4]], [0.5, 0, 0.5, 0.5, 1, 0]);
  near(foreseen[4][3], 0.5 * (0.9 + 0.3) / 2);
  // After that check, the first one counts for a tenth and the other for seven: it is hardly him.
  near(foreseen[2][3], 0.5 * (0.1 * 1 + 0.7 * 0.4) / 0.8);
  near(foreseen[2][4], (1 + 0.4) / 2);
  // The nine together count for the whole hand: here, as much as the first person.
  near(sevenOf(all, null, { bluffs: everybody, losers: everybody }).said[4][3], 0.5 * 0.9);
});

test("the bluffs and the cards of who loses only count in the sites where they are seen", () => {
  const rows = new Rows(), bet = [["river gratis, lleva, uno", RAISE, 1, each(0, 0), each(0.5, 0.5), each(0.5, 0.5)]], call = [["river ante media, uno", 1, 0, each(0.3, 0.3), each(0, 0), each(0.7, 0.7)]];
  add(rows, { decisions: bet, shown: 1, end: cards(0, each(0.2, 0.6)) });
  add(rows, { decisions: bet, shown: 1, end: cards(3, each(0.2, 0.6)) });
  add(rows, { site: "ONG", decisions: bet, shown: 1, end: cards(0, each(0.2, 0.6)) });
  add(rows, { decisions: call, shown: 2, end: cards(1, each(0.2, 0.6)) });
  const all = rows.result(), look = (bluffs, losers) => sevenOf(all, only([0, 1]), { bluffs: new Set(bluffs), losers: new Set(losers) });
  const some = look([PS], []), last = SEVEN.length - 1;
  assert.deepEqual([some.times[last], some.whole[last][1], some.done[last][1]], [[0, 2], 2, 1]);
  near(some.said[last][1], 2 * (0.2 + 0.6) / 2);
  assert.deepEqual(some.cards.times, [0, 2, 0, 0]);
  assert.deepEqual([...some.cards.done[1]], [1, 0, 0, 1]);
  assert.deepEqual(look(SITES.keys(), [PS]).cards.times, [0, 3, 1, 0]);
});

test("the weights are those of the people who play, and only the players to adjust with count", () => {
  // Two people who bet nine times of ten and two of ten. In the even groups a third of the players is the first one; in the others, all of them.
  const rows = new Rows(), who = [5, 7], likes = (bets) => TEN.map((_, k) => { const often = k === 5 ? 0.9 : k === 7 ? 0.2 : 0.5; return bets ? often : 1 - often; });
  let seed = 1;
  /** From 0 to 1, always the same ones (mulberry32). */
  const random = () => {
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 2 ** 32;
  };
  for (let k = 0; k < 6000; k++) {
    const even = k % 2 === 0, often = !even || (k / 2) % 3 === 0 ? 0.9 : 0.2, decisions = [];
    for (let i = 0; i < 3; i++) {
      const yes = random() < often;
      decisions.push(["river gratis, no lleva, uno", yes ? RAISE : 1, 0, each(0, 0), each(0.5, 0.5), likes(yes)]);
    }
    add(rows, { group: even ? 10 : 11, decisions });
  }
  const [first, second] = weightsOf(rows.result(), who);
  near(first + second, 1);
  near(first, 1 / 3, 0.03);
  assert.deepEqual(weightsOf(new Float32Array(0), [1, 2, 3, 4]), [0.25, 0.25, 0.25, 0.25]);
});
