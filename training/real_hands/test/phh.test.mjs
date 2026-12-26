// The reader: the sample hands, each reason to skip one, and the ways of writing that it has to put up with.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { parseFile, REASONS, SITES } from "../phh.mjs";

const read = (name) => readFileSync(new URL(name, import.meta.url), "utf8");
const same = (a, b) => {
  if (b === null && a === Infinity) return true; // chips that are not known, as JSON can write them
  if (typeof a === "number" && typeof b === "number") return Math.abs(a - b) < 1e-9;
  if (a === null || b === null || typeof a !== "object" || typeof b !== "object") return a === b;
  return (!Array.isArray(a) || a.length === b.length) && Object.keys(b).every((key) => same(a[key], b[key]));
};
const FILE = "data/handhq/PS-2009-07-01_2009-07-23_50NLH_OBFU/0.5/ps NLH handhq_1-OBFUSCATED.phhs";
const NAMES = ["aaaaaaaaaaaaaaaaaaaaaA", "bbbbbbbbbbbbbbbbbbbbbQ", "cccccccccccccccccccccg"];

/** Three players with fifty dollars and blinds of 0.25 and 0.50. `fields` changes what is written, and null takes it out. */
function write(fields = {}, end = "\n") {
  const all = {
    variant: "'NT'", ante_trimming_status: "false", antes: "[0, 0, 0]", blinds_or_straddles: "[0.25, 0.50, 0]", min_bet: "0.50", starting_stacks: "[50, 50, 50]",
    actions: ["d dh p1 ????", "d dh p2 ????", "d dh p3 ????", "p3 cbr 1.50", "p1 f", "p2 cc", "d db 2c7d9h", "p2 cc", "p3 cbr 2", "p2 cc", "d db Js", "p2 cc", "p3 cc", "d db 3c", "p2 cc", "p3 cc", "p2 sm AcKd", "p3 sm ????"],
    venue: "'PokerStars'", day: "3", hand: "59940000001", table: "'one'", players: `[${NAMES.map((name) => `'${name}'`).join(", ")}]`, winnings: "[0, 7.05, 0]", ...fields,
  };
  if (Array.isArray(all.actions)) all.actions = `[${all.actions.map((action) => `'${action}'`).join(", ")}]`;
  return ["[1]", ...Object.entries(all).filter(([, value]) => value !== null).map(([key, value]) => `${key} = ${value}`), ""].join(end);
}
const actions = (...list) => ({ actions: ["d dh p1 ????", "d dh p2 ????", "d dh p3 ????", ...list] });
const parse = (text, more) => { const notes = {}; return { hands: parseFile(text, { file: FILE, notes, ...more }), notes }; };
const one = (fields) => { const { hands, notes } = parse(write(fields)); assert.equal(hands.length, 1); return { hand: hands[0], notes }; };
const skipped = (fields) => one(fields).hand.skipped;

test("the sample hands come out as they were worked out by hand", () => {
  let hands = 0;
  for (const name of readdirSync(new URL("samples/", import.meta.url)).filter((file) => file.endsWith(".phhs"))) {
    const wanted = JSON.parse(read(`samples/${name.replace(".phhs", ".json")}`)), got = parseFile(read(`samples/${name}`), wanted.info);
    assert.equal(got.length, wanted.hands.length, name);
    wanted.hands.forEach(({ expected, extra }, i) => {
      hands++;
      assert.ok(same(got[i], expected), `${name}, hand ${expected.index}: ${JSON.stringify(got[i])}`);
      if (extra) assert.ok(same(got[i].dead, extra.dead) && got[i].id === extra.id && got[i].day === extra.day, `${name}, hand ${expected.index}`);
    });
  }
  assert.equal(hands, 46);
});

test("a plain hand, field by field", () => {
  const { hand, notes } = one();
  assert.deepEqual({ ...hand, acts: null }, {
    file: FILE, index: 1, site: "PS", bigBlind: 0.5, sb: 0.5, antes: [0, 0, 0], names: NAMES, stacks: [100, 100, 100], blinds: [0.5, 1, 0], button: 2, acts: null,
    board: [0, 18, 33, 48, 1], shown: [null, [12, 24], null], skipped: null, dead: [0, 0, 0], late: [], id: "59940000001", day: 3, table: "one", winnings: [0, 14.1, 0], finishing: null,
  });
  assert.deepEqual(hand.acts.map(({ who, street, kind, to, adds, allIn }) => `${who} ${street} ${kind} ${to} ${adds} ${allIn}`), [
    "2 0 raise 3 3 false", "0 0 fold 0.5 0 false", "1 0 call 3 2 false", "1 1 check 0 0 false", "2 1 bet 4 4 false", "1 1 call 4 4 false",
    "1 2 check 0 0 false", "2 2 check 0 0 false", "1 3 check 0 0 false", "2 3 check 0 0 false",
  ]);
  assert.deepEqual(notes, {});
});

test("each reason to skip a hand", () => {
  const cases = {
    variant: [{ variant: "'PO'" }, { variant: null }],
    "bad-fields": [
      { antes: "[0, 0]" }, { starting_stacks: "[50, 0, 50]" }, { starting_stacks: "[50, x, 50]" }, { blinds_or_straddles: "[0.25, inf, 0]" }, { min_bet: "0" }, { min_bet: null },
      { players: "['a', 'a', 'b']" }, { players: null }, { actions: "[" }, { actions: ["d dh p1 ????", "d dh p2 ????", "p3 f", "p1 f"] }, actions("p3 cbr much"),
    ],
    "unknown-action": [actions("p3 dances"), actions("p4 f"), actions("p3 cbr")],
    "turn-order": [
      actions("p3 f", "p2 cc", "p1 f"), actions("p3 cc", "p1 cc", "d db 2c7d9h"), actions("p3 f", "p1 f", "p2 cc"), actions("p3 f", "p1 f", "d db 2c7d9h"),
      actions("p3 cc", "p1 cc", "p2 cc", "d db 2c7d9h", "p2 cc"),
    ],
    "bad-raise": [actions("p3 cbr 0.50"), actions("p3 cbr 1.50", "p1 cbr 1.50")],
    "over-stack": [actions("p3 cbr 50.01")],
    "bad-cards": [
      actions("p3 cc", "p1 cc", "p2 cc", "d db 2c7d"), actions("p3 cc", "p1 cc", "p2 cc", "d db 2c7d2c"), actions("p3 cc", "p1 cc", "p2 cc", "d db 2c7dXh"),
      { actions: ["d dh p1 AcAc", "d dh p2 ????", "d dh p3 ????", "p3 f", "p1 f"] },
    ],
    incomplete: [
      actions("p3 cbr 1.50", "p1 f", "p2 cc", "d db 2c7d9h", "p2 cc", "p3 cc", "d db Js", "p2 cc", "p3 cc", "d db 3c", "p2 cbr 5"), actions("p3 cc", "p1 cc"), actions("p3 cc", "p1 cc", "p2 cc"), actions("p3 cc", "p1 cc", "p2 cc", "d db 2c7d9h", "p1 cc"),
    ],
  };
  for (const [reason, list] of Object.entries(cases)) for (const fields of list) assert.equal(skipped(fields), reason, JSON.stringify(fields));
  assert.deepEqual(Object.keys(cases).sort(), [...REASONS].sort());
  // Of a hand that is skipped only the place and the reason are kept: no name, and no amount that nobody checked.
  assert.deepEqual(one({ min_bet: "0" }).hand, { file: FILE, index: 1, site: "PS", skipped: "bad-fields" });
});

test("ways of writing that it puts up with", () => {
  const plain = parse(write()).hands;
  const text = write();
  for (const other of [write({}, "\r\n"), `\ufeff${text}`, `# a file\n\n${text}`, text.replace(/^/gm, "  "), text.replaceAll(" = ", "\t=\t").replace(/^/gm, "\t"), text.replace("'p1 f'", "'p1 f # thinks a lot'"), text.replace("'p1 f'", "'# nobody is in a hurry', 'p1   f'"), text.trimEnd()]) {
    assert.deepEqual(parse(other).hands, plain, JSON.stringify(other.slice(0, 80)));
  }
  assert.deepEqual(parse("").hands, []);
  assert.deepEqual(parse("rubbish\n= 3\n").hands, []);
});

test("one bad hand does not spoil the others, and a file that is cut only loses the last one", () => {
  const three = [write(), write({ variant: "'PO'" }), write()].map((text, i) => text.replace("[1]", `[${i + 7}]`)).join("\n");
  assert.deepEqual(parse(three).hands.map(({ index, skipped: why }) => [index, why]), [[7, null], [8, "variant"], [9, null]]);
  assert.deepEqual(parse(three.slice(0, three.lastIndexOf("p2 sm"))).hands.map((hand) => hand.skipped), [null, "variant", "bad-fields"]);
});

test("a hand whose head is not understood, or that has something twice, is skipped and told: two hands never make one", () => {
  const two = (head) => `${write()}\n${write({ hand: "59940000002" }).replace("[1]", head)}`;
  const of = (text) => { const { hands, notes } = parse(text); return [hands.map((hand) => hand.skipped ?? hand.id), notes]; };
  for (const head of ["[2]", "[ 2 ]", "\t[2]\t", "[2] # another one", "[2]#"]) assert.deepEqual(of(two(head)), [["59940000001", "59940000002"], {}], head);
  for (const head of ["[2a]", "[[2]]", "['2']", "[]", "[-2]", "[2.1]", "[2", "[2] 3"]) assert.deepEqual(of(two(head)), [["59940000001", "bad-fields"], { "a head that is not understood": 1 }], head);
  assert.deepEqual(of(two("")), [["bad-fields"], { "the same field twice": 1 }]);
  assert.deepEqual(of(write().replace("[1]\n", "")), [["bad-fields"], { "a head that is not understood": 1 }]);
  assert.deepEqual(parse(`[7x]\n${write()}`).hands.map(({ index }) => index), [0, 1]);
  assert.deepEqual(parse("# nothing").hands, []); // nor does anything stay from one file to the next
});

test("the site is that of the folder, wherever it hangs from, and if there is none, that of the hand", () => {
  const site = (file) => parseFile(write(), { file })[0].site;
  assert.equal(site("a/b/PTY-2009-07-01_2009-07-23_50NLH_OBFU/0.5/x.phhs"), "PTY");
  assert.deepEqual([site("x.phhs"), parseFile(write(), { file: "x.phhs", site: "ONG" })[0].site], ["PS", "ONG"]);
  assert.deepEqual(parse(write(), { file: FILE.replace("PS-", "ONG-") }).notes, { "another venue than its folder": 1 });
  assert.deepEqual(parse(write(), { file: FILE.replace("/0.5/", "/1/") }).notes, { "another big blind than its folder": 1 });
  assert.equal(SITES.length, 6);
});

test("the big blind is that of the folder when nobody posts it whole: the hand only says the largest one that was posted", () => {
  const of = (fields) => { const { hand, notes } = one({ winnings: null, ...fields }); return [hand.skipped, hand.bigBlind, hand.sb, hand.blinds, hand.acts?.map(({ adds }) => adds), Object.keys(notes)]; };
  const missing = "nobody posts the whole big blind", calls = ["p2 cc", "p3 cbr 1.50", "p1 f", "p2 f"];
  // Nobody is at that seat. To go on, one has to pay the whole big blind.
  assert.deepEqual(of({ blinds_or_straddles: "[0.25, 0, 0]", min_bet: "0.25", ...actions(...calls) }), [null, 0.5, 0.5, [0.5, 0, 0], [1, 3, 0, 0], [missing, "calls a big blind that is short"]]);
  // Whoever had to post it has less than that, or even less than the small one.
  for (const has of ["0.40", "0.04"]) {
    const short = of({ blinds_or_straddles: `[0.25, ${has}, 0]`, min_bet: has === "0.40" ? has : "0.25", starting_stacks: `[50, ${has}, 50]`, ...actions("p3 cbr 1.50", "p1 f", "d db 2c7d9h", "d db Js", "d db 3c", "p2 sm AcKd", "p3 sm QcQd") });
    assert.deepEqual(short, [null, 0.5, 0.5, [0.5, Number(has) * 2, 0], [3, 0], [missing]], has);
  }
  // Whoever comes back pays a late one, that is written with a minus.
  assert.deepEqual(of({ blinds_or_straddles: "[0.25, 0, -0.50]", min_bet: "0.25", ...actions("p2 f", "p3 cc", "p1 f") }), [null, 0.5, 0.5, [0.5, 0, 1], [0, 0, 0], [missing, "late: the big blind"]]);
  // Between two the list of the blinds is backwards.
  const two = { antes: "[0, 0]", players: `['${NAMES[0]}', '${NAMES[1]}']`, min_bet: "0.40", blinds_or_straddles: "[0.25, 0.40]", starting_stacks: "[0.40, 50]" };
  assert.deepEqual(of({ ...two, actions: ["d dh p1 ????", "d dh p2 ????", "p2 f"] }), [null, 0.5, 0.5, [0.8, 0.5], [0], [missing]]);
  // If the blinds are those of another table, the hand is the one that knows.
  assert.deepEqual(of({ blinds_or_straddles: "[0.10, 0.25, 0]", min_bet: "0.25", ...actions("p3 f", "p1 f") }).slice(1, 3), [0.25, 0.4]);
  assert.deepEqual(of({ blinds_or_straddles: "[0.50, 1, 0]", min_bet: "1", ...actions("p3 f", "p1 f") }).at(-1), ["another big blind than its folder"]);
});

test("between two, the button has the small blind and the lists of what they pay are backwards", () => {
  const names = `['${NAMES[0]}', '${NAMES[1]}']`, two = { antes: "[0, 0]", blinds_or_straddles: "[0.25, 0.50]", starting_stacks: "[50, 40]", players: names, winnings: null };
  const { hand } = one({ ...two, actions: ["d dh p1 ????", "d dh p2 ????", "p2 cbr 1.50", "p1 f"] });
  assert.deepEqual([hand.blinds, hand.stacks, hand.button], [[1, 0.5], [100, 80], 1]);
  assert.deepEqual(hand.acts.map(({ who, kind, adds }) => [who, kind, adds]), [[1, "raise", 2.5], [0, "fold", 0]]);
});

test("late blinds: up to a big one counts to match and the rest is dead", () => {
  const four = (posts, stack = "50") => ({
    antes: "[0, 0, 0, 0]", blinds_or_straddles: `[0.25, 0.50, ${posts}, 0]`, starting_stacks: `[50, 50, ${stack}, 50]`, winnings: null,
    players: `['${NAMES.join("', '")}', 'dddddddddddddddddddddw']`, actions: ["d dh p1 ????", "d dh p2 ????", "d dh p3 ????", "d dh p4 ????", "p3 cc", "p4 cbr 2", "p1 f", "p2 f", "p3 f"],
  });
  const of = (posts, stack) => { const { hand, notes } = one(four(posts, stack)); return [hand.skipped, hand.blinds?.[2], hand.dead?.[2], hand.late, hand.acts?.[0].kind, Object.keys(notes)]; };
  assert.deepEqual(of("-0.50"), [null, 1, 0, [2], "check", ["late: the big blind"]]);
  assert.deepEqual(of("-0.75"), [null, 1.5, 0.5, [2], "check", ["late: more than the big blind"]]);
  assert.deepEqual(of("-0.25"), [null, 0.5, 0.5, [2], "call", ["late: the small blind"]]); // it is dead: he still has to pay a whole one
});

test("whoever has fewer chips than the bet puts them all in", () => {
  const { hand } = one({ starting_stacks: "[50, 3, 50]", winnings: null, ...actions("p3 cbr 10", "p1 f", "p2 cc", "d db 2c7d9h", "d db Js", "d db 3c", "p2 sm AcKd", "p3 sm ????") });
  assert.deepEqual(hand.acts[2], { who: 1, street: 0, kind: "call", to: 6, adds: 5, allIn: true });
  assert.deepEqual([hand.acts.length, hand.board.length, hand.shown[1]], [3, 5, [12, 24]]);
});

test("if the big blind has less than a whole one, the others still have to match a whole one", () => {
  const { hand, notes } = one({ starting_stacks: "[50, 0.30, 50]", blinds_or_straddles: "[0.25, 0.30, 0]", winnings: null, ...actions("p3 cc", "p1 f", "d db 2c7d9h", "d db Js", "d db 3c", "p2 sm AcKd", "p3 sm ????") });
  assert.deepEqual([hand.skipped, hand.blinds, hand.acts[0]], [null, [0.5, 0.6, 0], { who: 2, street: 0, kind: "call", to: 1, adds: 1, allIn: false }]);
  assert.deepEqual(notes, { "calls a big blind that is short": 1 });
});

test("amounts with odd decimals: to the cent, and it is told", () => {
  const { hand, notes } = one({ starting_stacks: "[50.004, 50, 50]", ...actions("p3 cbr 1.499", "p1 f", "p2 f"), winnings: null });
  assert.deepEqual([hand.stacks[0], hand.acts[0].to], [100, 3]);
  assert.equal(notes["more than two decimals"], 2);
  // "Has no chips left" does not depend on how the decimals of a computer end.
  assert.equal(one({ starting_stacks: "[50, 50, 0.70]", ...actions("p3 cbr 0.70", "p1 f", "p2 f"), winnings: null }).hand.acts[0].allIn, true);
});

test("what is odd but can be read is counted", () => {
  const notes = (fields) => Object.keys(one(fields).notes);
  assert.deepEqual(notes({ antes: "[0.10, 0.10, 0.10]" }), ["antes"]);
  assert.deepEqual(notes({ starting_stacks: "[50, inf, 50]" }), ["unknown stacks"]);
  assert.deepEqual(notes({ players: "['short', 'bbbbbbbbbbbbbbbbbbbbbQ', 'cccccccccccccccccccccg']" }), ["an unusual name"]);
  assert.deepEqual(notes(actions("p3 cbr 1", "p1 f", "p2 cc", "d db 2c7d9h", "p2 f")), ["folds for free"]);
  // He has 0.25 in and 49.75 left. If "49.75" was what he adds and not the total, he would be all in: how many times does it happen?
  assert.deepEqual(notes(actions("p3 f", "p1 cbr 49.75", "p2 f")), ["a raise that may say what it adds"]);
  // Nineteen of his twenty dollars are in, and then there are only checks: perhaps he was all in, and the file has lost a blind.
  const left = (stack) => notes({ starting_stacks: `[50, ${stack}, 50]`, ...actions("p3 cbr 19.50", "p1 f", "p2 cc", "d db 2c7d9h", "p2 cc", "p3 cc", "d db Js", "p2 cc", "p3 cc", "d db 3c", "p2 cc", "p3 cc") });
  assert.deepEqual(left(20), ["puts almost everything and then only checks"]);
  assert.deepEqual(left(30), []);
});

test("iPoker does not tell the chips, and its last checks were made up", () => {
  const text = write({ venue: "'iPoker Network'", starting_stacks: "[inf, inf, inf]", winnings: "[0, 0, 0]", ...actions("p3 cbr 1.50", "p1 f", "p2 cc", "d db 2c7d9h", "p2 cbr 48.50", "p3 cc", "d db Js", "p2 cc", "p3 cc", "d db 3c") });
  const { hands: [hand], notes } = parse(text, { file: FILE.replace("PS-", "IPN-") });
  assert.deepEqual([hand.skipped, hand.stacks], [null, [Infinity, Infinity, Infinity]]);
  assert.deepEqual([hand.acts.length, hand.acts[4].street, hand.acts[4].kind], [5, 1, "call"]); // the two checks of the turn are out
  assert.deepEqual(notes, { "nobody speaks on the river": 1 });
});
