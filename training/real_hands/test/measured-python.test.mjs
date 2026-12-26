// The measured people do the same here and in people of Python (test 1 of docs/encargo-gente-medida.md): the same
// situation, the same kind of hand and the same ten chances, in some 2,000 decisions of the simulator.
//
// They are written by `python tests/test_measured.py --save`, in training, where there is torch. Until somebody does it,
// and whenever measured.json changes, there is nothing to compare: that test is left out, and it is said.
import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { DRAW, FIRST, OWN, PAIRS, SECOND, WORTH } from "../boards.mjs";
import { ALL_IN, FOLD } from "../look.mjs";
import { chancesOf, KINDS, KINDS_AFTER, kindAfter, kindBefore, SITS, SITS_BEFORE, situationOf } from "../measured/model.mjs";
import { dice, play } from "../measured/world.mjs";
import { readBack } from "../measured/write.mjs";

const SAVED = new URL("measured-decisions.json", import.meta.url);
const { juegos } = JSON.parse(readFileSync(new URL("../../pokerlab_training/selfplay/measured.json", import.meta.url), "utf8"));
const classes = new Map(Object.values(juegos).flatMap(({ clases }) => clases.map((one) => [one.nombre, readBack(one)])));
const LOG = Math.log(451), STACKS = [0, 1, 2.5, 4, 6, 9, 13, 18, 25, 40, 75, 200], POTS = [0, 0.33, 0.7, 1.2, 2, 3.5, 6, 12];

test("the tables of Python are whole", () => {
  for (const { clases } of Object.values(juegos)) {
    for (const { tabla, tamaños } of clases) {
      assert.deepEqual([tabla.length, tamaños.length], [SITS, 64]);
      tabla.forEach((row, sit) => {
        assert.equal(row.length, sit < SITS_BEFORE ? KINDS : KINDS_AFTER);
        for (const [folds, raises] of row) assert.ok(folds >= 0 && raises >= 0 && folds + raises <= 1000);
      });
    }
    for (const weight of ["jugadores", "en_la_mesa", "en_el_final"]) {
      assert.ok(Math.abs(clases.reduce((all, one) => all + one[weight], 0) - 1) < 1e-9);
    }
  }
});

/** The kind of a hand, from what Python saw of its cards. */
function kindOf({ worth, pair, suited, beats, own, draw }, street) {
  if (street > 0) return kindAfter(beats, (own ? OWN : 0) | (draw ? DRAW : 0));
  for (let q = 0; q < PAIRS; q++) {
    const [a, b] = [FIRST[q], SECOND[q]], isPair = a % 13 === b % 13, isSuited = Math.floor(a / 13) === Math.floor(b / 13);
    if (WORTH[q] === worth && isPair === !!pair && isSuited === !!suited) return kindBefore[q];
  }
  return -1;
}
function compare(saved, look, options, where) {
  const sit = situationOf(look), kind = kindOf(saved, look.street);
  assert.deepEqual([sit, kind], [saved.sit, saved.kind], where);
  chancesOf(classes.get(saved.who), look, sit, kind, options).forEach((chance, action) => {
    const said = saved.does[action] ?? 0;
    assert.ok(Math.abs(chance - said) <= 1e-6, `${where}, ${saved.who}, action ${action}: ${chance} and not ${said}`);
  });
  return sit;
}

/** A decision of the simulator, as `looksOf` and `withMore` give it, from the bytes that the app shows. */
function lookOf(one) {
  const { price: odds, stack, behind, put, cost, legal, ...rest } = one, price = odds / 255;
  const between = (shares, knots) => shares.reduce((all, share, k) => all + (share / 255) * knots[k], 0);
  return {
    ...rest, price, free: !!one.free, leads: !!one.leads, raised: !!one.raised, isSmall: !!one.isSmall, isBig: !!one.isBig,
    bet: price / Math.max(0.004, 1 - 2 * price), stack: between(stack, STACKS), behind: between(behind, POTS),
    put: Math.expm1((put / 255) * LOG), cost: Math.expm1((cost / 255) * LOG),
  };
}

const there = existsSync(SAVED) ? false : "nobody has saved the decisions yet: python tests/test_measured.py --save";
test("they see and do the same as in Python", { skip: there }, (t) => {
  const { hands, single } = JSON.parse(readFileSync(SAVED, "utf8")), seen = new Set();
  let decisions = 0;
  hands.forEach(({ players: n, acts }, k) => {
    // Seat 0 posts the small blind and the last one has the button; between two, the button posts it. Everybody has
    // 100 big blinds of 20 chips, and here the cent is the chip.
    const seats = Array.from({ length: n }, (_, i) => i), blinds = seats.map((i) => (n === 2 ? [1, 0.5][i] : [0.5, 1][i] ?? 0));
    let at = 0;
    const person = (seat) => (look, cards, options) => {
      const saved = acts[at], where = `hand ${k}, decision ${at++}`, says = new Float64Array(ALL_IN + 1);
      assert.equal(saved?.seat, seat, where);
      assert.ok(options[saved.action] >= 0, `${where}: ${saved.action} is not legal`);
      seen.add(compare(saved, look, options, where));
      says[saved.action] = 1;
      return says;
    };
    play({
      bigBlind: 0.2, sb: 0.1, names: seats.map(String), stacks: seats.map(() => 100), blinds, antes: seats.map(() => 0),
      dead: seats.map(() => 0), late: [], button: n - 1,
    }, seats.map(person), dice(k), { odd: 0 });
    assert.equal(at, acts.length, `hand ${k} is as long as there`);
    decisions += at;
  });
  single.forEach((one, k) => {
    const options = one.legal.map((yes) => (yes ? 1 : -1));
    assert.ok(options[FOLD] >= 0 || one.free);
    seen.add(compare(one, lookOf(one), options, `single decision ${k}`));
    decisions++;
  });
  t.diagnostic(`${decisions} decisions, of ${seen.size} of the ${SITS} situations`);
  assert.ok(decisions >= 1500 && seen.size >= 90, `${decisions}, ${seen.size}`);
});
