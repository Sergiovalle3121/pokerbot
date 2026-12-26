// What people look at in each decision: worked out by hand, and as the app sees it.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { looksOf, optionsOf, readStack, sizeOf, toByte } from "../look.mjs";

const act = (who, street, kind, adds = 0) => ({ who, street, kind, adds });
/** A hand with a big blind of two dollars. */
const hand = (stacks, blinds, acts, more = {}) => ({ bigBlind: 2, stacks, blinds, antes: stacks.map(() => 0), dead: stacks.map(() => 0), acts, board: [], shown: stacks.map(() => null), skipped: null, ...more });

test("a hand by hand", () => {
  // The third one had missed the blinds: it posts a big one, and half of one that is dead.
  const looks = looksOf(hand([100, 50, 80, 120], [0.5, 1, 1.5, 0], [
    act(2, 0, "check"), act(3, 0, "raise", 4), act(0, 0, "fold"), act(1, 0, "call", 3), act(2, 0, "call", 3),
    act(1, 1, "check"), act(2, 1, "bet", 6.5), act(3, 1, "raise", 20), act(1, 1, "fold"), act(2, 1, "call", 13.5),
    act(2, 2, "check"), act(3, 2, "bet", 96), act(2, 2, "call", 55.5),
  ], { dead: [0, 0, 0.5, 0] }));
  const no = false, yes = true;
  // owes and pot in cents, raises, others, leads, raised, can fold, can raise
  assert.deepEqual(looks.map((l) => [l.owes, l.pot, l.raises, l.others, l.leads, l.raised, l.canFold, l.canRaise]), [
    [0, 600, 0, 3, no, no, no, yes], // half, one, one and the dead half
    [200, 600, 0, 3, no, no, yes, yes],
    [700, 1400, 1, 3, no, no, yes, yes],
    [600, 1400, 1, 2, no, no, yes, yes],
    [600, 2000, 1, 2, no, no, yes, yes],
    [0, 2600, 0, 2, no, no, no, yes],
    [0, 2600, 0, 2, no, no, no, yes],
    [1300, 3900, 1, 2, yes, no, yes, yes],
    [4000, 7900, 2, 2, no, no, yes, yes],
    [2700, 7900, 2, 1, no, yes, yes, yes],
    [0, 10600, 0, 1, no, no, no, yes],
    [0, 10600, 0, 1, yes, no, no, yes],
    [11100, 21700, 1, 1, no, no, yes, no], // only what it can win: the other one has put 40.5 blinds more
  ]);
  assert.deepEqual(looks.map((l) => l.least), [400, 400, 1400, 1400, 1400, 200, 200, 2600, 6700, 6700, 200, 200, 38400]);
  // In bytes: a call of half a pot is a quarter of what there is after it, 64 of 255; the chips are 80 and 120 of 350.
  assert.equal(looks[1].bet, 64 / 255 / (1 - 128 / 255));
  assert.deepEqual([looks[0].chipShare, looks[0].most, looks[1].chipShare, looks[1].most], [58, false, 87, true]);
  assert.deepEqual([looks[7].callShare, looks[12].callShare], [toByte(6.5 / 116), 255]);
  assert.equal(looks[0].stack, readStack(78.5));
});

test("some big blinds in two bytes", () => {
  assert.deepEqual([0, 1, 8, 100, 200, 350].map(readStack), [0, 1, 8, 100, 200, 200]);
  assert.ok(readStack(10) > 10 && readStack(12) < 12 && readStack(9.99) < 10); // where the rules have a limit
});

test("who can raise", () => {
  // The second all-in is only five more than the bet of ten, so the first one cannot raise again and the third one can.
  const acts = [act(2, 0, "call", 1), act(0, 0, "call", 0.5), act(1, 0, "check"), act(0, 1, "bet", 10), act(1, 1, "raise", 15), act(2, 1, "call", 15), act(0, 1, "call", 5)];
  const looks = looksOf(hand([100, 16, 100], [0.5, 1, 0], acts));
  assert.deepEqual(looks.slice(4).map((l) => l.canRaise), [true, true, false]);
  // If somebody real did it anyway, it was possible.
  assert.equal(looksOf(hand([100, 16, 100], [0.5, 1, 0], [...acts.slice(0, 6), act(0, 1, "raise", 30)])).at(-1).canRaise, true);
  // Nobody can answer a raise if the only other one is all in.
  assert.equal(looksOf(hand([100, 30], [1, 0.5], [act(1, 0, "raise", 29.5), act(0, 0, "call", 29)])).at(-1).canRaise, false);
});

test("the least raise begins again on each street", () => {
  // Before the flop somebody raised three big blinds; on it, the first one goes all in with half of one.
  const looks = looksOf(hand([4.5, 100, 100], [0.5, 1, 0], [act(2, 0, "raise", 4), act(0, 0, "call", 3.5), act(1, 0, "call", 3), act(0, 1, "bet", 0.5), act(1, 1, "raise", 1.5)]));
  assert.deepEqual(looks.map((l) => l.least), [400, 1400, 1400, 200, 300]);
});

test("a short big blind, and chips that nobody says", () => {
  const owes = (stacks, ...acts) => looksOf(hand(stacks, [0.5, 0.4, 0], acts)).map((l) => l.owes);
  assert.deepEqual(owes([100, 0.4, 100], act(2, 0, "call", 1), act(0, 0, "fold")), [200, 100]); // a whole one
  assert.deepEqual(owes([0.7, 0.4, 100], act(2, 0, "call", 0.7), act(0, 0, "call", 0.2)), [140, 40]); // or as far as two get
  assert.deepEqual(owes([0.7, 0.4, 100], act(2, 0, "call", 1), act(0, 0, "fold")), [200, 40]); // but this one paid it whole
  assert.deepEqual(owes([100, 0.4, 100], act(2, 0, "fold"), act(0, 0, "fold")), [200, 100]); // and this one could fold
  assert.equal(looksOf(hand([100, Infinity], [1, 0.5], [act(1, 0, "fold")])), null);
});

test("a call of almost nothing is free for them, but it can be folded", () => {
  const [, , look] = looksOf(hand([100, 1.01, 100], [0.5, 1, 0], [act(2, 0, "call", 1), act(0, 0, "raise", 0.51), act(2, 0, "call", 0.01)]));
  assert.deepEqual([look.owes, look.free, look.canFold], [2, true, true]);
});

test("the sizes of the bot", () => {
  const first = { owes: 0, on: 0, current: 0, least: 200, canFold: false, canRaise: true, whole: 2600 };
  const options = optionsOf({ ...first, all: 5000 });
  assert.deepEqual(options, [-1, 0, 200, 858, 1300, 1950, 2600, 3900, -1, 5000]);
  assert.deepEqual([4, 7, 8, 9].map((wanted) => sizeOf(options, wanted)), [4, 7, 7, 9]);
  assert.equal(sizeOf(optionsOf({ ...first, all: 2600 }), 6), 5); // the pot would be everything: three quarters
  assert.equal(sizeOf(optionsOf({ ...first, all: 150 }), 6), 9); // there is nothing but everything
  assert.equal(sizeOf(optionsOf({ ...first, all: 5000, canRaise: false }), 6), 1);
  // After a bet of 1,300, a raise of the pot is what there is after calling: 5,200 more.
  assert.equal(optionsOf({ owes: 1300, on: 0, current: 1300, least: 2600, canFold: true, canRaise: true, whole: 3900, all: 9000 })[6], 6500);
});

test("as the app sees it", () => {
  const { hands } = JSON.parse(readFileSync(new URL("people.json", import.meta.url), "utf8"));
  let decisions = 0;
  for (const { hand: one, decisions: seen } of hands) {
    looksOf(one).forEach((look, i) => {
      const want = seen[i];
      for (const key of ["street", "raises", "free", "callShare", "chipShare", "most", "leads", "raised"]) assert.equal(look[key], want[key], `${key} in the decision ${i} of ${JSON.stringify(one)}`);
      for (const key of ["stack", "bet"]) assert.ok(Math.abs(look[key] - want[key]) < 2e-5, `${key}: ${look[key]} and not ${want[key]}`);
      assert.equal(optionsOf(look).map((to) => (to >= 0 ? 1 : 0)).join(""), want.legal);
      const { who: his } = one.acts[i], before = one.antes[his] + one.blinds[his] + one.acts.slice(0, i).reduce((sum, { who, adds }) => sum + (who === his ? adds : 0), 0);
      assert.ok(Math.abs(look.put - before) < 0.013 * (1 + before), `put: ${look.put} and not ${before}`); // it is one byte
      assert.ok(Math.abs(look.price - look.owes / (look.pot + look.owes)) < 0.002, `price: ${look.price}`);
      decisions++;
    });
  }
  assert.ok(decisions > 300);
});
