// Playing the hands again: against the engine of the game, against sums made by hand, and what it has to refuse.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { handValue } from "../cards.mjs";
import { parseFile } from "../phh.mjs";
import { CALL, FOLD, RAISE, REASONS, replay } from "../replay.mjs";

const read = (name) => readFileSync(new URL(name, import.meta.url), "utf8");
const near = (a, b, what) => assert.ok(a === b || Math.abs(a - b) < 1e-6, `${what}: ${a} and not ${b}`);
const nearAll = (a, b, what) => {
  assert.equal(a.length, b.length, what);
  a.forEach((x, i) => near(x, b[i], `${what}, ${i}`));
};
const cards = (text) => (text ? text.split(" ").map((card) => 13 * "cdhs".indexOf(card[1]) + "23456789TJQKA".indexOf(card[0])) : []);

/** A hand as the reader gives it: `acts` is a list of "who kind [to]" for each street, and the last player has the button. */
function hand({ stacks, blinds = [0.5, 1], dead, antes, streets, board = "", shown = {}, bigBlind = 1, ...more }) {
  const zeros = stacks.map(() => 0), posted = [...blinds, ...zeros].slice(0, stacks.length), late = dead ?? zeros;
  const left = stacks.map((all, i) => all - posted[i] - (antes?.[i] ?? 0)), acts = [];
  let on = posted.map((much, i) => much - late[i]), current = Math.max(1, ...on);
  streets.forEach((street, k) => {
    if (k > 0) [on, current] = [[...zeros], 0];
    for (const [who, kind, total] of street.split(", ").map((words) => words.split(" "))) {
      const i = Number(who), to = kind === "call" ? Math.min(current, on[i] + left[i]) : total ? Number(total) : on[i], adds = to - on[i];
      left[i] -= adds;
      on[i] = to;
      current = Math.max(current, to);
      acts.push({ who: i, street: k, kind, to, adds, allIn: adds > 0 && left[i] === 0 });
    }
  });
  return {
    file: "", index: 1, site: "PS", bigBlind, sb: 0.5, antes: antes ?? zeros, names: stacks.map((_, i) => `player ${i}`), stacks: [...stacks], blinds: posted, dead: late, late: [],
    button: stacks.length - 1, acts, board: cards(board), shown: stacks.map((_, i) => (shown[i] ? cards(shown[i]) : null)), winnings: null, finishing: null, skipped: null, ...more,
  };
}
const play = (of) => {
  const again = replay(of);
  assert.equal(again.skipped, null);
  return again;
};

test("random hands of the engine of the game: the same before each decision, and the same winners", () => {
  const seen = { decisions: 0, sidePots: 0, closed: 0, shortBig: 0 };
  JSON.parse(read("engine.json")).forEach(({ before, profit, acts, ...rest }, k) => {
    const again = play({ site: "PS", dead: rest.stacks.map(() => 0), acts: acts.map(([who, street, kind, to, adds, allIn]) => ({ who, street, kind, to, adds, allIn })), winnings: null, skipped: null, ...rest });
    assert.equal(again.decisions.length, before.length);
    again.decisions.forEach((now, i) => {
      const [pot, winnable, toCall, stack, least, most, alive] = before[i], what = `hand ${k}, decision ${i}`;
      if (pot !== null) { // with a short big blind, the engine does not even ask for what is going to come back
        near(now.pot, pot, `${what}, the pot`);
        near(now.winnable, winnable, `${what}, what he can win`);
      }
      near(now.toCall, toCall, `${what}, what is left to pay`);
      near(now.stack, stack, `${what}, his chips`);
      assert.equal(now.canRaise, least !== null, `${what}, if he can raise`);
      near(now.minRaise, least, `${what}, the least`);
      near(now.maxRaise, most, `${what}, the most`);
      assert.deepEqual(now.alive, alive, `${what}, who is left`);
      seen.decisions++;
      if (!now.canRaise && now.stack > now.toCall && now.current > 0) seen.closed++;
    });
    nearAll(again.profit, profit, `hand ${k}, what each one wins`);
    if (again.pots.length > 1) seen.sidePots++;
    if (before.some(([pot]) => pot === null)) seen.shortBig++;
  });
  assert.ok(seen.decisions > 500 && seen.sidePots > 10 && seen.closed > 10 && seen.shortBig > 5, JSON.stringify(seen)); // the difficult things are there
});

test("the samples: what each one puts, what comes back, the pot and who is left, as it was worked out by hand", () => {
  let hands = 0;
  for (const name of readdirSync(new URL("samples/", import.meta.url)).filter((file) => file.endsWith(".phhs"))) {
    const { info, hands: wanted } = JSON.parse(read(`samples/${name.replace(".phhs", ".json")}`));
    parseFile(read(`samples/${name}`), info).forEach((one, i) => {
      const again = replay(one), { extra } = wanted[i], what = `${name}, hand ${one.index}`;
      assert.equal(again.skipped, one.skipped, what);
      if (one.skipped) return;
      hands++;
      nearAll(again.put, extra.put, `${what}, what they put`);
      near(again.pot, extra.pot, `${what}, the pot`);
      assert.equal(again.returned?.who, extra.returned?.who, what);
      near(again.returned?.amount ?? 0, extra.returned?.amount ?? 0, `${what}, what comes back`);
      assert.deepEqual([again.alive, again.showdown], [extra.alive, extra.showdown], what);
      if (again.profit) near(again.profit.reduce((a, b) => a + b, 0), 0, `${what}, what some win the others lose`);
    });
  }
  assert.ok(hands >= 30);
});

test("side pots: each one wins from the others as much as he has put", () => {
  const again = play(hand({
    stacks: [10, 30, 100, 100], streets: ["2 raise 3, 3 call, 0 raise 10, 1 raise 30, 2 call, 3 fold"], board: "2c 7d 9h Js 3c",
    shown: { 0: "Ac Ad", 1: "Kc Kd", 2: "Qc Qd" },
  }));
  assert.deepEqual(again.pots, [{ amount: 33, players: [0, 1, 2] }, { amount: 40, players: [1, 2] }]); // the 3 of who left are in the first one
  assert.deepEqual([again.winners, again.profit], [[0, 1], [23, 10, -30, -3]]);
  // Who has ten chips can win ten of each one: that is his pot, not everything that is in the middle.
  const short = play(hand({ stacks: [10, 50, 50], blinds: [0.5, 1, 0], streets: ["2 raise 20, 0 call, 1 call", "1 bet 30, 2 fold"], board: "2c 7d 9h Js 3c", shown: { 0: "Ac Ad", 1: "Kc Kd" } }));
  assert.deepEqual([short.decisions[1].pot, short.decisions[1].winnable, short.decisions[1].toCall], [21.5, 11.5, 9.5]);
  assert.equal(short.decisions[1].x, 9.5 / 2);
  assert.deepEqual(short.returned, { who: 1, amount: 30 });
});

test("an all in that is not a whole raise does not let who has already spoken raise again", () => {
  const { decisions } = play(hand({ stacks: [100, 100, 13, 100], streets: ["2 fold, 3 fold, 0 call, 1 check", "0 bet 10, 1 call", "0 check, 1 check", "0 check, 1 check"], board: "2c 7d 9h Js 3c" }));
  assert.equal(decisions[5].canRaise, true);
  const three = play(hand({ stacks: [14, 100, 100], streets: ["2 call, 0 call, 1 check", "0 check, 1 bet 10, 2 call, 0 raise 13, 1 call, 2 call", "1 check, 2 check", "1 check, 2 check"], board: "2c 7d 9h Js 3c" })).decisions;
  assert.deepEqual([three[6].canRaise, three[6].minRaise, three[6].maxRaise], [true, 13, 13]); // he only has thirteen, and needs twenty
  assert.deepEqual([three[7].canRaise, three[7].toCall, three[8].canRaise], [false, 3, false]);
  // If two halves make a whole one, he can; but not when nobody is left who could answer.
  const twice = (last) => play(hand({ stacks: [16, 22, 100, 100], streets: ["2 call, 3 call, 0 call, 1 check", `0 check, 1 check, 2 bet 10, 3 call, 0 raise 15, 1 raise 21, ${last}`], board: "2c 7d 9h Js 3c" })).decisions;
  const after = twice("2 call, 3 fold");
  assert.deepEqual([after[10].canRaise, after[10].minRaise, after[11].canRaise], [true, 31, true]);
  assert.equal(twice("2 fold, 3 fold")[11].canRaise, false);
});

test("dead blinds are in the pot and do not count to match", () => {
  const { decisions, pots, put } = play(hand({ stacks: [50, 50, 50, 50], blinds: [0.5, 1, 1.5, 0], dead: [0, 0, 0.5, 0], streets: ["3 raise 3, 0 fold, 1 fold, 2 call", "2 check, 3 bet 5, 2 fold"], board: "2c 7d 9h" }));
  assert.deepEqual([decisions[0].pot, decisions[0].winnable], [3, 3]);
  assert.deepEqual([decisions[3].on, decisions[3].toCall, decisions[3].pot], [1, 2, 6]);
  assert.deepEqual([pots, put], [[{ amount: 8, players: [3] }], [0.5, 1, 3.5, 8]]);
});

test("with a short big blind one still has to match a whole one, and what is over comes back", () => {
  const again = play(hand({ stacks: [50, 0.4, 50], blinds: [0.5, 0.4, 0], streets: ["2 fold, 0 call"], board: "2c 7d 9h Js 3c", shown: { 0: "Ac Ad", 1: "Kc Kd" } }));
  assert.deepEqual([again.decisions[0].toCall, again.decisions[1].toCall], [1, 0.5]);
  assert.deepEqual([again.returned, again.pot, again.winners], [{ who: 0, amount: 0.6 }, 0.8, [0]]);
});

test("who leads, how many raises there are and what the first bet was", () => {
  const { decisions } = play(hand({
    stacks: [100, 100, 100], board: "2c 7d 9h Js 3c",
    streets: ["2 raise 3, 0 fold, 1 raise 9, 2 call", "1 bet 10, 2 raise 25, 1 call", "1 check, 2 check", "1 check, 2 bet 34.25, 1 fold"],
  }));
  const of = (key) => decisions.map((one) => one[key]);
  assert.deepEqual(of("did"), [RAISE, FOLD, RAISE, CALL, RAISE, RAISE, CALL, CALL, CALL, CALL, RAISE, FOLD]);
  assert.deepEqual(of("raises"), [0, 1, 1, 2, 0, 1, 2, 0, 0, 0, 0, 1]);
  assert.deepEqual(of("rivals"), [2, 2, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1]);
  assert.deepEqual(of("leads"), [false, false, false, false, true, false, true, false, true, false, true, false]); // nobody bet on the turn
  assert.deepEqual(of("raised"), [false, false, false, true, false, false, true, false, false, false, false, false]);
  assert.deepEqual(of("size").map((x) => x && Number(x.toFixed(6))), [null, null, null, null, 0.540541, null, null, null, null, null, 0.5, null]);
  assert.deepEqual(decisions[5].first, { who: 1, to: 10, pot: 18.5, rivals: 1 });
  assert.equal(decisions[5].first, decisions[6].first);
  assert.equal(decisions[7].first, null);
});

test("nobody guesses who wins", () => {
  const called = { stacks: [50, 50, 50], streets: ["2 raise 3, 0 fold, 1 call", "1 check, 2 check", "1 check, 2 check", "1 check, 2 bet 5, 1 call"], board: "2c 7d 9h Js 3c" };
  const of = (more) => { const { winners, profit, told } = play(hand({ ...called, ...more })); return { winners, profit, told }; };
  assert.deepEqual(of({ shown: { 1: "Kc Kd", 2: "Qc Qd" } }), { winners: [1], profit: [-0.5, 8.5, -8], told: null });
  assert.deepEqual(of({ shown: { 2: "Qc Qd" } }), { winners: [2], profit: [-0.5, -8, 8.5], told: null }); // who has seen that he loses does not show
  assert.deepEqual(of({}), { winners: null, profit: null, told: null });
  // The file pays the one who did not show: then he had something better.
  assert.deepEqual(of({ shown: { 2: "Qc Qd" }, winnings: [0, 16, 0] }), { winners: null, profit: null, told: [0, 16, 0] });
  assert.deepEqual(of({ shown: { 2: "Qc Qd" }, winnings: [0, 0, 16] }).winners, [2]);
  // Of two that have the same, half for each one.
  assert.deepEqual(of({ shown: { 1: "Kc Kd", 2: "Kh Ks" } }).profit, [-0.5, 0.25, 0.25]);
});

test("PartyPoker also counts as a prize what nobody called, and Absolute the big blind that wins alone", () => {
  const won = (site, winnings, streets = ["2 raise 3, 0 fold, 1 fold"]) => play(hand({ stacks: [50, 50, 50], streets, site, winnings })).told;
  assert.deepEqual(won("PTY", [0, 0, 4.5]), [0, 0, 2.5]);
  assert.deepEqual(won("ABS", [0, 0, 2.5]), [0, 0, 2.5]);
  assert.deepEqual(won("ABS", [0, 1.5, 0], ["2 fold, 0 fold"]), [0, 1, 0]);
  assert.deepEqual(won("ONG", [0, 1, 0], ["2 fold, 0 fold"]), [0, 1, 0]);
  assert.equal(won("PS", [0, 0, 0]), null);
});

test("a hand that does not add up is skipped, with its reason", () => {
  const good = { stacks: [50, 50, 50], streets: ["2 raise 3, 0 fold, 1 call", "1 check, 2 bet 4, 1 call", "1 check, 2 check", "1 check, 2 check"], board: "2c 7d 9h Js 3c" };
  const broken = (change) => { const one = hand(good); change(one); const again = replay(one); assert.deepEqual(again.decisions, []); return again.skipped; };
  assert.equal(play(hand(good)).decisions.length, 10);
  assert.equal(broken(({ acts }) => { acts[1].who = 1; }), "replay-turn"); // the small blind had to speak
  assert.equal(broken(({ acts }) => { acts.splice(5, 1); }), "replay-turn"); // nobody answered the bet of the flop
  assert.equal(broken(({ acts }) => { acts[3].street = 2; }), "replay-turn"); // where is the flop?
  assert.equal(broken(({ acts }) => { acts[4].adds = 3; }), "replay-amount");
  assert.equal(broken(({ acts }) => { acts[2].to = acts[2].adds = 2; }), "replay-amount"); // calls less than what is asked for
  assert.equal(broken(({ acts }) => { acts[0].allIn = true; }), "replay-amount");
  assert.equal(broken((one) => { one.stacks[1] = 5; }), "replay-amount"); // he puts more than what he has
  assert.equal(broken((one) => { one.stacks[2] = 2; }), "replay-amount");
  assert.equal(broken(({ acts }) => { acts[2].kind = "check"; }), "replay-amount"); // and he owes two
  assert.equal(broken(({ acts }) => { acts[0].kind = "bet"; }), "replay-amount");
  assert.equal(broken(({ board }) => { board.pop(); }), "replay-end");
  assert.equal(broken(({ acts }) => { acts.pop(); }), "replay-end"); // the last one has not spoken
  assert.equal(broken((one) => { one.skipped = "bad-cards"; }), "bad-cards");
  // Nobody can bet if the only other one that is left is all in.
  const alone = (more) => replay(hand({ stacks: [10, 50], blinds: [1, 0.5], streets: ["1 raise 10, 0 call", ...more], board: "2c 7d 9h Js 3c" })).skipped;
  assert.deepEqual([alone([]), alone(["1 bet 5"])], [null, "replay-turn"]);
  // Who has nothing left after his blind cannot speak, and an all in has to be answered.
  assert.equal(replay(hand({ stacks: [0.5, 50, 50], streets: ["0 fold, 1 check, 2 fold"] })).skipped, "replay-turn");
  assert.equal(replay(hand({ stacks: [10, 50], blinds: [1, 0.5], streets: ["1 call, 0 raise 10"], board: "2c 7d 9h Js 3c" })).skipped, "replay-end");
  assert.deepEqual(REASONS, ["replay-turn", "replay-amount", "replay-end"]);
});

test("a raise that the rules would not allow was made all the same: it is taken, and counted", () => {
  const notes = {}, one = hand({ stacks: [50, 50, 50], streets: ["2 raise 3, 0 raise 4, 1 fold, 2 call", "0 check, 2 check", "0 check, 2 check", "0 check, 2 check"], board: "2c 7d 9h Js 3c" });
  assert.equal(replay(one, notes).skipped, null);
  assert.deepEqual(notes, { "raises less than the least": 1 });
});

test("which hand wins", () => {
  const order = [
    "Ac Kd 9h 7s 4c 3d 2h", "2c 2d Ah Kc Qd 9s 7h", "3c 3d 5h 5c Ad Ks 9h", "4c 4d 4h Ac Kd 9s 7h", "Ac 2d 3h 4c 5d Ks Kh", "2c 3d 4h 5c 6d Ks Kh", "Tc Jd Qh Kc Ad 2s 2h",
    "2c 4c 6c 8c Tc As Ad", "2c 2d 2h 3c 3d Ks Ah", "3c 3d 3h 2c 2d Ks 2h", "2c 2d 2h 2s 3d Ks Ah", "Ac 2c 3c 4c 5c Kd Kh", "9s Ts Js Qs Ks Ad Ah", "Ts Js Qs Ks As 2d 2h",
  ].map((text) => handValue(cards(text)));
  for (let k = 1; k < order.length; k++) assert.ok(order[k] > order[k - 1], `${k}`);
  // The kickers count, up to five cards and no more.
  assert.ok(handValue(cards("Ac Ad Kh 9c 8d 3s 2h")) > handValue(cards("Ah As Qh 9d 8c 3c 2s")));
  assert.equal(handValue(cards("Ac Ad Kh 9c 8d 3s 2h")), handValue(cards("Ah As Kd 9d 8c 4c 2s")));
  assert.equal(handValue(cards("Ac Ad Kh Kc 8d 8s 2h")), handValue(cards("Ah As Kd Ks 8c 3c 2s"))); // the third pair is worth nothing
});
