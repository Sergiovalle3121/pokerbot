// The people: their rules against people.py, some of them worked out by hand; and what they say of a whole hand, against
// the same thing written as the plan says it, one pair of cards at a time.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { DRAW, NOBODY, OWN, PAIRS, RANK, WORTH, FIRST, SECOND, boardTables, lookUpBoard, pairOf, valuesOf } from "../boards.mjs";
import { looksOf, sizeOf } from "../look.mjs";
import { FOUR, FOUR_TOGETHER, NINE, NINE_TOGETHER, NUMBERS, PEOPLE, People, ROWS, TEN, boxOf, chancesOf, withSizes } from "../people.mjs";

const { people: names, hands } = JSON.parse(readFileSync(new URL("people.json", import.meta.url), "utf8"));
const card = (text) => 13 * "cdhs".indexOf(text[1]) + "23456789TJQKA".indexOf(text[0]), cards = (text) => text.split(" ").map(card);
const tables = boardTables();
const close = (a, b, what, room = 1e-9) => assert.ok(Math.abs(a - b) <= room, `${what}: ${a} and not ${b}`);
const act = (who, street, kind, adds = 0) => ({ who, street, kind, adds });
const { "73901f3": THEN, today: TODAY } = NUMBERS;
/** The person that a name of those files is about, and if it has already turned wild: "cambia" does it from the hand 26 on. */
const personOf = (name) => (name.startsWith("cambia,") ? { person: PEOPLE.cambia, wild: true } : { person: PEOPLE[name], wild: false });

test("they do the same as people.py when the plan was written", () => {
  const used = new Map(names.map((name) => [name, new Set()]));
  for (const { hand, decisions } of hands) {
    looksOf(hand).forEach((look, i) => {
      const seen = decisions[i], mine = { worth: seen.worth, rank: seen.rank, beats: (seen.beats ?? 0) / 255, own: seen.own ?? false, draw: seen.draw ?? false };
      assert.deepEqual([WORTH[pairOf(...seen.cards)], RANK[pairOf(...seen.cards)]], [seen.worth, seen.rank]);
      for (const [wanted, who] of seen.chances) for (const k of who) {
        const { person, wild } = personOf(names[k]);
        chancesOf(person, { ...withSizes(look), wild }, mine, THEN).forEach((chance, action) => {
          close(chance, wanted[action] ?? 0, `${names[k]}, action ${action}, decision ${i} of ${JSON.stringify(hand)}`, 1e-6);
          if (chance > 0) used.get(names[k]).add(action);
        });
      }
    });
  }
  for (const [name, actions] of used) assert.ok(actions.size > 5, `${name} only does ${[...actions]}`);
});

test("they do the same as people.py today", () => {
  const { people, cases } = JSON.parse(readFileSync(new URL("people-today.json", import.meta.url), "utf8")), changed = new Set();
  for (const { legal, chances, price, beats, ...where } of cases) {
    const options = [...legal].map((yes) => (yes === "1" ? 1 : -1)), look = { ...where, price: price / 255, canFold: legal[0] === "1", size: (wanted) => sizeOf(options, wanted) };
    for (const [wanted, who] of chances) for (const k of who) {
      const { person, wild } = personOf(people[k]), of = (numbers) => [...chancesOf(person, { ...look, wild }, { ...where, beats: beats / 255 }, numbers)], mine = of(TODAY);
      mine.forEach((chance, action) => close(chance, wanted[action] ?? 0, `${people[k]}, action ${action}, ${JSON.stringify({ legal, price, beats, ...where })}`, 1e-5));
      if (of(THEN).some((chance, action) => Math.abs(chance - mine[action]) > 0.01)) changed.add(people[k]);
    }
  }
  assert.deepEqual([...changed].sort(), [...people].sort()); // there is something new in what every one of them does
});

test("who they are", () => {
  assert.deepEqual(TEN, ["normal", "se rinde", "solo paga", "farolero", "farolero sin faroles", "loca", "no suelta una pareja", "líder que aprieta", "tramposo", "casi no se retira"]);
  assert.deepEqual(NINE.map((k) => TEN[k]), TEN.slice(0, 9));
  assert.deepEqual(FOUR.map((k) => TEN[k]), ["normal", "loca", "casi no se retira", "tramposo"]); // whose last round the bot copies
});

// --- The rules, worked out by hand from people.py ------------------------------------------------------------------

// Any size is legal here, so the action that comes out is the one that is meant: 0, fold; 1, check or call; 4, half a
// pot; 5, 0.75; 6, one; 7, 1.5; 9, everything.
const anywhere = { street: 0, raises: 0, free: false, stack: 100, put: 1, callShare: 2, chipShare: 43, most: true, bet: 0.5, price: 0.3, leads: false, raised: false, canFold: true, size: (wanted) => wanted };
const nothing = { worth: 0, rank: 0, beats: 0, own: false, draw: false };
const does = (name, where, numbers = THEN) => Object.fromEntries([...chancesOf(PEOPLE[name], { ...anywhere, ...where }, { ...nothing, ...where }, numbers)].map((x, action) => [action, +x.toFixed(6)]).filter(([, x]) => x > 0));
const flop = { street: 1 }, turn = { street: 2 }, river = { street: 3 }, free = { free: true, canFold: false }, bet = { raises: 1 }, own = { own: true }, push = { chipShare: 64 };

test("every limit, at it and right beyond it", () => {
  // Who, where, what is looked at, its limit, what it does there and what it does one step below; or above, if the step is negative.
  const steps = { worth: 1, rank: 1, beats: 1 / 255, callShare: 1, chipShare: 1, bet: 0.001, stack: -0.01 };
  for (const [name, where, key, limit, there, beyond, step = steps[key]] of [
    ["normal", {}, "worth", 480, { 5: 1 }, { 1: 1 }],
    ["normal", {}, "worth", 410, { 1: 1 }, { 0: 1 }],
    ["normal", bet, "worth", 610, { 6: 1 }, { 1: 1 }],
    ["normal", bet, "worth", 430, { 1: 1 }, { 0: 1 }],
    ["normal", { raises: 2 }, "worth", 610, { 1: 1 }, { 0: 1 }],
    ["normal", { stack: 9 }, "worth", 496, { 9: 1 }, { 0: 1 }],
    ["normal", { worth: 480 }, "stack", 10, { 0: 1 }, { 5: 1 }], // up to ten big blinds it is short
    ["normal", { ...bet, callShare: 90 }, "worth", 543, { 9: 1 }, { 0: 1 }],
    ["normal", { ...bet, worth: 500 }, "callShare", 90, { 0: 1 }, { 1: 1 }], // 0.35 of its chips
    ["normal", { ...flop, ...free, leads: true }, "beats", 0.6, { 4: 1 }, { 4: 0.35, 1: 0.65 }],
    ["normal", { ...flop, ...free }, "beats", 0.65, { 4: 1 }, { 4: 0.12, 1: 0.88 }],
    ["normal", { ...flop, ...bet }, "beats", 0.85, { 6: 1 }, { 1: 0.3, 0: 0.7 }],
    ["normal", { ...flop, ...bet, ...own }, "bet", 0.9, { 1: 0.8, 0: 0.2 }, { 1: 0.9, 0: 0.1 }],
    ["se rinde", { ...flop, ...free }, "beats", 0.65, { 4: 1 }, { 1: 1 }],
    ["se rinde", { ...flop, ...bet }, "beats", 0.85, { 6: 1 }, { 0: 1 }],
    ["solo paga", {}, "worth", 450, { 1: 1 }, { 0: 1 }],
    ["solo paga", bet, "worth", 496, { 1: 1 }, { 0: 1 }],
    ["solo paga", { raises: 2 }, "worth", 610, { 1: 1 }, { 0: 1 }],
    ["solo paga", { worth: 420 }, "stack", 12, { 1: 1 }, { 0: 1 }], // up to twelve it is the normal one
    ["farolero", { ...river, ...free }, "beats", 0.9, { 7: 1 }, { 4: 1 }],
    ["farolero", { ...river, ...free }, "beats", 0.75, { 4: 1 }, { 1: 1 }],
    ["farolero", { ...river, ...free }, "beats", 0.4, { 1: 1 }, { 7: 0.8, 1: 0.2 }],
    ["loca", {}, "worth", 394, { 6: 1 }, { 0: 1 }],
    ["loca", bet, "worth", 496, { 6: 1 }, { 1: 1 }],
    ["loca", bet, "worth", 425, { 1: 1 }, { 0: 1 }],
    ["loca", { raises: 2 }, "worth", 543, { 9: 1 }, { 0: 1 }],
    ["loca", { ...flop, ...free }, "beats", 0.5, { 6: 1 }, { 6: 0.6, 1: 0.4 }],
    ["no suelta una pareja", { ...flop, ...free }, "beats", 0.7, { 4: 1 }, { 1: 1 }],
    ["no suelta una pareja", { ...flop, ...bet, ...own }, "beats", 0.85, { 6: 1 }, { 1: 1 }],
    ["líder que aprieta", push, "rank", 103, { 5: 1 }, { 0: 1 }],
    ["líder que aprieta", { ...push, ...bet }, "rank", 142, { 6: 1 }, { 0: 1 }],
    ["líder que aprieta", { rank: 103 }, "chipShare", 64, { 5: 1 }, { 0: 1 }], // a quarter of all the chips
    ["líder que aprieta", { ...push, ...river, ...free }, "beats", 0.55, { 5: 1 }, { 5: 0.5, 1: 0.5 }],
    ["tramposo", {}, "rank", 131, { 1: 1 }, { 0: 1 }],
    ["tramposo", bet, "rank", 142, { 1: 1 }, { 0: 1 }],
    ["tramposo", { raises: 2 }, "rank", 155, { 1: 1 }, { 0: 1 }],
    ["tramposo", { stack: 7 }, "rank", 142, { 9: 1 }, { 0: 1 }],
    ["tramposo", { rank: 142 }, "stack", 8, { 9: 1 }, { 1: 1 }],
    ["tramposo", { ...flop, ...bet, bet: 4 }, "beats", 0.7, { 1: 1 }, { 0: 1 }],
    ["tramposo", { ...turn, ...bet, bet: 4 }, "beats", 0.8, { 6: 1 }, { 0: 1 }],
    ["tramposo", { ...turn, ...bet }, "beats", 0.5, { 1: 1 }, { 0: 1 }],
    ["tramposo", { ...turn, ...bet, beats: 0.6 }, "bet", 0.77, { 1: 1 }, { 0: 1 }, -0.001],
  ]) {
    const at = key === "beats" ? Math.ceil(limit * 255 - 1e-9) / 255 : limit, say = `${name} ${JSON.stringify(where)}, ${key} ${limit}`; // the first byte that gets there
    assert.deepEqual(does(name, { ...where, [key]: at }), there, say);
    assert.deepEqual(does(name, { ...where, [key]: at - step }), beyond, `${say}, right beyond it`);
  }
});

test("some rules by hand", () => {
  for (const [name, where, wanted] of [
    ["normal", { ...free, worth: 409 }, { 1: 1 }], // nobody folds what is free
    ["cambia", { worth: 394 }, { 0: 1 }],
    ["cambia", { worth: 394, wild: true }, { 6: 1 }],
    ["tramposo", { worth: 866, rank: 217 }, { 1: 1 }],
    ["líder que aprieta", { ...push, rank: 103, most: false }, { 0: 1 }],
    ["líder que aprieta", { ...push, ...flop, ...free }, { 5: 1 }],
    ["farolero sin faroles", { ...river, ...free, beats: 0.3 }, { 1: 1 }],
    ["tramposo", { ...flop, ...free, beats: 0.95 }, { 1: 1 }], // it waits for the turn
    ["tramposo", { ...turn, ...free, beats: 0.95 }, { 6: 1 }],
    ["tramposo", { ...turn, raises: 2, beats: 0.95 }, { 1: 1 }],
    ["tramposo", { ...turn, ...bet, ...own, bet: 0.79, beats: 0.5 }, { 0: 1 }],
    ["tramposo", { ...turn, ...bet, draw: true }, { 1: 1 }],
    // To answer a bet with a pair of its own: it folds 10, 25 and 35 of each 100, and twice as many to a big one.
    ["normal", { ...flop, ...bet, ...own, beats: 0.5 }, { 1: 0.9, 0: 0.1 }],
    ["normal", { ...turn, ...bet, ...own, beats: 0.5 }, { 1: 0.75, 0: 0.25 }],
    ["normal", { ...river, ...bet, ...own, beats: 0.5 }, { 1: 0.65, 0: 0.35 }],
    ["normal", { ...river, ...bet, ...own, beats: 0.5, bet: 1 }, { 1: 0.3, 0: 0.7 }],
    ["normal", { ...turn, ...bet, draw: true }, { 1: 1 }],
    ["normal", { ...river, ...bet, draw: true }, { 1: 0.3, 0: 0.7 }], // no more cards are to come
    ["normal", { ...turn, raises: 2, beats: 0.86 }, { 1: 1 }],
    ["normal", { ...turn, ...bet, raised: true, beats: 0.86 }, { 1: 1 }],
    ["se rinde", { ...flop, ...bet, ...own, beats: 0.5 }, { 1: 0.9, 0: 0.1 }],
    ["se rinde", { ...flop, ...bet, draw: true }, { 1: 1 }],
    ["se rinde", { ...flop, ...free, leads: true, beats: 0.3 }, { 4: 0.35, 1: 0.65 }],
    ["loca", { ...river, ...bet }, { 1: 0.65, 0: 0.35 }], // half as many folds, and nothing else after that
    ["loca", { ...turn, ...bet, ...own, beats: 0.5 }, { 1: 0.875, 0: 0.125 }],
    ["casi no se retira", { ...river, ...bet }, { 1: 0.766667, 0: 0.233333 }],
    ["casi no se retira", { ...turn, ...bet, ...own, bet: 1, beats: 0.5 }, { 1: 0.833333, 0: 0.166667 }],
    ["no suelta una pareja", { ...river, ...bet, ...own, bet: 4, beats: 0.4 }, { 1: 1 }],
    ["no suelta una pareja", { ...river, ...bet, beats: 0.4 }, { 1: 0.3, 0: 0.7 }],
  ]) assert.deepEqual(does(name, where), wanted, `${name} ${JSON.stringify(where)}`);
});

test("what is new in the people of today, by hand", () => {
  for (const [name, where, wanted] of [
    // Before the flop anybody calls what is at most 0.12 of the pot, and whoever has raised already, up to 0.25.
    ["normal", { ...bet, price: 0.12 }, { 1: 1 }],
    ["normal", { ...bet, price: 0.13 }, { 0: 1 }],
    ["tramposo", { ...bet, price: 0.25, raised: true }, { 1: 1 }],
    ["loca", { ...bet, price: 0.26, raised: true }, { 0: 1 }],
    // With nothing they fold 62, 78 and 90 of each 100, and 80, 92 and 98 to a big bet or to one that costs half of the chips.
    ["normal", { ...flop, ...bet }, { 1: 0.38, 0: 0.62 }],
    ["normal", { ...turn, ...bet }, { 1: 0.22, 0: 0.78 }],
    ["normal", { ...river, ...bet }, { 1: 0.1, 0: 0.9 }],
    ["normal", { ...river, ...bet, bet: 0.9 }, { 1: 0.02, 0: 0.98 }],
    ["normal", { ...turn, ...bet, callShare: 128 }, { 1: 0.08, 0: 0.92 }],
    ["normal", { ...turn, ...bet, callShare: 127 }, { 1: 0.22, 0: 0.78 }],
    ["loca", { ...river, ...bet }, { 1: 0.55, 0: 0.45 }], // half as often, but not to big bets
    ["loca", { ...river, ...bet, bet: 1 }, { 1: 0.02, 0: 0.98 }],
    ["casi no se retira", { ...river, ...bet }, { 1: 0.7, 0: 0.3 }],
    ["normal", { ...turn, ...bet, ...own, callShare: 200, beats: 0.5 }, { 1: 0.75, 0: 0.25 }], // a pair of its own only looks at the size
    ["solo paga", { worth: 410 }, { 1: 1 }], // the hands of the normal one
    ["solo paga", { ...bet, worth: 429 }, { 0: 1 }],
    ["loca", { stack: 10, worth: 394 }, { 9: 1 }],
    ["loca", { raises: 2, stack: 20, put: 10 }, { 1: 1 }], // it does not leave a third of its chips there
    ["loca", { raises: 2, stack: 20, put: 9.9 }, { 0: 1 }],
  ]) assert.deepEqual(does(name, where, TODAY), wanted, `${name} ${JSON.stringify(where)}`);
});

// --- Whole hands -------------------------------------------------------------------------------------------------------

test("the first decision of a hand, by hand", () => {
  // Under the gun, somebody raises. The normal player would do it with all that is worth 480 or more.
  const people = new People({ tables }), hand = { bigBlind: 2, stacks: [100, 100, 100, 100, 100], blinds: [0.5, 1, 0, 0, 0], acts: [act(2, 0, "raise", 3), act(3, 0, "fold"), act(4, 0, "fold")], board: [], shown: [] };
  const { q, like, n } = people.follow(hand), count = (from) => WORTH.reduce((sum, worth) => sum + (worth >= from ? 1 : 0), 0) / PAIRS;
  assert.equal(n, 3);
  close(q[2], count(480), "it raises");
  close(q[1], count(410) - count(480), "it calls");
  close(q[0], 1 - count(410), "it folds");
  close(like[0], 0.9 * count(480) + 0.1 / 3, "the raise");
  // The next one is another player: to a raise, it calls from 430 on and raises from 610 on.
  close(q[3 * ROWS], 1 - count(430), "the next one folds");
  close(like[ROWS], 0.9 * (1 - count(430)) + 0.1 / 3, "the fold");
  // The nine together count the same at first: only later does each one weigh what it has made likely.
  close(q[3 * NINE_TOGETHER + 2], NINE.reduce((sum, k) => sum + q[3 * k + 2], 0) / 9, "the nine");
  close(q[3 * FOUR_TOGETHER + 2], FOUR.reduce((sum, k) => sum + q[3 * k + 2], 0) / 4, "the four");
  assert.equal(people.atShowdown(2), null);
});

/** Annex C of the plan as it is written, with all the pairs of cards one by one. */
function slowly(hand, numbers) {
  const looks = looksOf(hand).map(withSizes), beats = new Uint8Array(PAIRS), marks = new Uint8Array(PAIRS), out = [];
  const players = hand.stacks.map(() => ({ w: TEN.map(() => new Float64Array(PAIRS).fill(1)), v: TEN.map(() => 1), last: TEN.map(() => 1) }));
  hand.acts.forEach(({ who, kind, adds }, i) => {
    const look = looks[i], { w, v, last } = players[who], did = kind === "fold" ? 0 : kind === "bet" || kind === "raise" ? 2 : 1, G = 1 + look.canFold + look.canRaise;
    const first = look.street === 3 && look.current === 0, big = first && did === 2 && Math.round(adds * hand.bigBlind * 100) >= 0.9 * look.whole - 1e-6, rows = [], known = new Map();
    if (look.street > 0) lookUpBoard(tables, hand.board.slice(0, look.street + 2), beats, marks);
    else marks.fill(0);
    TEN.forEach((name, k) => {
      const sum = [0, 0, 0, 0, 0, 0];
      for (let q = 0; q < PAIRS; q++) {
        if (marks[q] === NOBODY) w[k][q] = 0;
        if (w[k][q] === 0) continue;
        const mine = { worth: WORTH[q], rank: RANK[q], beats: beats[q] / 255, own: (marks[q] & OWN) > 0, draw: (marks[q] & DRAW) > 0 }, key = look.street > 0 ? `${k} ${beats[q]} ${marks[q]}` : `${k} ${WORTH[q]} ${RANK[q]}`;
        if (!known.has(key)) {
          const p = chancesOf(PEOPLE[name], look, mine, numbers), raises = p.slice(2).reduce((a, b) => a + b, 0), large = p.reduce((a, x, j) => a + (j > 1 && look.options[j] >= 0.9 * look.whole - 1e-6 ? x : 0), 0);
          let s = 0.9 * [p[0], p[1], raises][did] + 0.1 / G;
          if (first && did === 2) s *= 0.9 * (raises === 0 ? 0.5 : (big ? large : raises - large) / raises) + 0.05;
          known.set(key, [p[0], p[1], raises, s, large]);
        }
        const [folds, calls, raises, s, large] = known.get(key), x = w[k][q];
        [folds, calls, raises, s, large].forEach((y, j) => { sum[j] += x * y; });
        sum[5] += x;
        w[k][q] *= s;
      }
      rows.push(sum.slice(0, 5).map((x) => x / sum[5]));
    });
    const together = (some, weights) => rows[0].map((_, j) => some.reduce((sum, k) => sum + weights[k] * rows[k][j], 0) / some.reduce((sum, k) => sum + weights[k], 0));
    const both = [together(FOUR, look.street === 3 ? last : v), together(NINE, v)];
    TEN.forEach((_, k) => {
      v[k] *= rows[k][3];
      if (look.street === 3) last[k] *= rows[k][3];
    });
    out.push([...rows, ...both]);
  });
  return { out, players };
}

for (const [version, numbers] of Object.entries(NUMBERS)) test(`a whole hand, as if the pairs of cards were looked at one by one: ${version}`, () => {
  const people = new People({ tables, numbers }), sizes = new Set();
  let checked = 0, shown = 0, hidden = 0;
  // One where the last street is bet, with several sizes: there are 19 big blinds in the pot, so 17.1 are exactly 0.9.
  const betting = (much, last = null) => ({ bigBlind: 0.5, stacks: [100, 60, 80], blinds: [0.4, 1, 0], board: cards("Kh 9h 4c 4s 2d"), shown: [null, cards("Kd 9d"), last], acts: [
    act(2, 0, "raise", 3), act(0, 0, "call", 2.6), act(1, 0, "call", 2), act(0, 1, "check"), act(1, 1, "check"), act(2, 1, "bet", 5), act(0, 1, "fold"), act(1, 1, "call", 5),
    act(1, 2, "check"), act(2, 2, "check"), act(1, 3, "bet", much), act(2, 3, "call", much)] });
  // And those of the sample that have more to see at the end.
  const long = hands.map((x) => x.hand).sort((a, b) => b.acts.length * (b.board.length - 2) - a.acts.length * (a.board.length - 2)).slice(0, 7);
  for (const hand of [betting(18), betting(17.1), betting(16.5), betting(6, cards("As Kc")), ...long]) {
    const seen = people.follow(hand), { out, players } = slowly(hand, numbers);
    assert.equal(seen.n, hand.acts.length);
    out.forEach((rows, i) => rows.forEach((row, r) => {
      const at = ROWS * i + r, mine = [seen.q[3 * at], seen.q[3 * at + 1], seen.q[3 * at + 2], seen.like[at], seen.bigPart[at]];
      row.forEach((x, j) => (j < 4 || seen.first[i]) && close(mine[j], x, `decision ${i}, row ${r}, number ${j}`));
      checked++;
    }));
    seen.first.slice(0, seen.n).forEach((first, i) => first && seen.did[i] === 2 && sizes.add(seen.big[i]));

    // The cards at the end.
    const beats = new Uint8Array(PAIRS), marks = new Uint8Array(PAIRS), gone = hand.acts.filter((x) => x.kind === "fold").map((x) => x.who);
    if (hand.board.length === 5) lookUpBoard(tables, hand.board, beats, marks);
    hand.stacks.forEach((_, who) => {
      const end = people.atShowdown(who), { w, v, last } = players[who];
      if (hand.board.length < 5 || gone.includes(who) || hand.stacks.length - gone.length < 2) return assert.equal(end, null);
      const all = w.map((list) => list.reduce((sum, x, q) => sum + (marks[q] === NOBODY ? 0 : x), 0)), group = (q) => [128, 192, 230].filter((x) => beats[q] >= x).length;
      const groups = w.map((list, k) => [0, 1, 2, 3].map((g) => list.reduce((sum, x, q) => sum + (marks[q] !== NOBODY && group(q) === g ? x : 0), 0) / all[k]));
      for (const [some, weights] of [[FOUR, last], [NINE, v]]) groups.push([0, 1, 2, 3].map((g) => some.reduce((sum, k) => sum + weights[k] * groups[k][g], 0) / some.reduce((sum, k) => sum + weights[k], 0)));
      groups.flat().forEach((x, j) => close(end.groups[j], x, `group ${j} of the player ${who}`));
      const mine = hand.shown[who];
      if (mine) {
        shown++;
        const q = pairOf(...mine);
        assert.deepEqual([end.shown, end.group], [true, group(q)]);
        w.forEach((list, k) => {
          close(end.weight[k], (1081 * list[q]) / all[k], "the cards");
          close(end.ln[k], Math.log((1081 * list[q]) / all[k]), "their logarithm");
        });
        return;
      }
      const seenCards = hand.shown.filter((two, i) => two && !gone.includes(i));
      assert.deepEqual([end.shown, end.group], [false, -1]);
      if (seenCards.length === 0) return assert.deepEqual([...end.ln], TEN.map(() => 0));
      hidden++;
      const values = valuesOf(hand.board), best = Math.max(...seenCards.map((two) => values[pairOf(...two)])), winner = seenCards.find((two) => values[pairOf(...two)] === best);
      const could = [...values.keys()].filter((q) => values[q] >= 0 && ![FIRST[q], SECOND[q]].some((c) => winner.includes(c))), lost = could.filter((q) => values[q] < best), sum = (list, some) => some.reduce((a, q) => a + list[q], 0);
      w.forEach((list, k) => close(end.ln[k], Math.log(sum(list, lost) / sum(list, could) / (lost.length / could.length)), "some of those that lost"));
    });
  }
  assert.ok(checked > 1000 && shown > 5 && hidden > 2, `${checked} rows, ${shown} shown and ${hidden} hidden`);
  assert.deepEqual([...sizes].sort(), [0, 1]); // there were small and big bets on the last street
});

test("the 40 places of a decision", () => {
  const look = { street: 1, raises: 1, owes: 36, pot: 136, leads: false, others: 1 };
  assert.deepEqual([
    { street: 0, raises: 0 }, { street: 0, raises: 1 }, { street: 0, raises: 3 }, { street: 0, raises: 0, owes: 0 }, // before the flop
    { owes: 0, leads: true }, { owes: 0, others: 2 }, { street: 3, owes: 0 }, // nobody has bet
    {}, { owes: 37, pot: 137 }, { owes: 89, pot: 189 }, { owes: 90, pot: 190, others: 3 }, { raises: 2 }, { street: 3, raises: 2, others: 2 },
  ].map((x) => boxOf({ ...look, ...x })), [0, 1, 2, 3, 4, 7, 14, 16, 18, 18, 21, 22, 39]);
});

test("hands that they cannot answer", () => {
  const people = new People({ tables }), hand = { bigBlind: 1, stacks: [Infinity, Infinity], blinds: [1, 0.5], acts: [act(1, 0, "fold")], board: [], shown: [null, null] };
  assert.equal(people.follow(hand), null);
  assert.equal(people.follow({ file: "x", index: 1, site: "PS", skipped: "incomplete" }), null);
  // With a dead blind there is more in the pot; and with ten players everything has room.
  const ten = { ...hand, stacks: new Array(10).fill(100), blinds: [0.5, 1, 1.5, 0, 0, 0, 0, 0, 0, 0], dead: [0, 0, 0.5, 0, 0, 0, 0, 0, 0, 0], shown: new Array(10).fill(null), acts: [act(3, 0, "fold"), act(9, 0, "raise", 4)] };
  const seen = people.follow(ten);
  assert.deepEqual(seen.looks.map((l) => l.pot), [300, 300]);
  for (const x of seen.q.slice(0, 3 * ROWS * 2)) assert.ok(x >= 0 && x <= 1);
});
