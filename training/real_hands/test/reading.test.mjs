// The checks of the reading: each one passes with hands that are well read and fails when what it looks for is wrong.
import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { parseFile, REASONS } from "../phh.mjs";
import { firstRound, readBatch, Reading, SPANISH } from "../reading.mjs";
import { REASONS as REPLAY_REASONS, replay } from "../replay.mjs";

const VENUES = { ABS: "Absolute Poker", FTP: "Full Tilt Poker", IPN: "iPoker Network", ONG: "Ongame Network", PS: "PokerStars", PTY: "PartyPoker" };
const NAMES = ["aaaaaaaaaaaaaaaaaaaaaA", "bbbbbbbbbbbbbbbbbbbbbQ", "cccccccccccccccccccccg"], MIX = fileURLToPath(new URL("mix-2000.zip", import.meta.url));
let made = 0;
/** Three players with a hundred dollars and blinds of 0.50 and 1. The last one raises to 3 and the others fold. */
function write(site, { actions = ["p3 cbr 3", "p1 f", "p2 f"], ...fields } = {}) {
  const all = {
    variant: "'NT'", antes: "[0, 0, 0]", blinds_or_straddles: "[0.50, 1, 0]", min_bet: "1", starting_stacks: "[100, 100, 100]",
    actions: `[${["d dh p1 ????", "d dh p2 ????", "d dh p3 ????", ...actions].map((action) => `'${action}'`).join(", ")}]`,
    venue: `'${VENUES[site]}'`, day: "3", hand: `${made++}`, table: `'${made}'`, players: `['${NAMES.join("', '")}']`, ...fields,
  };
  return `[${made}]\n${Object.entries(all).map(([key, value]) => `${key} = ${value}\n`).join("")}`;
}
const FLOP = ["p3 cbr 3", "p1 f", "p2 cc", "d db 2c7d9h", "p2 cc", "p3 cbr 5", "p2 f"]; // 6.50 in the middle, and five that come back
/** What the first round finds in these hands, in a single file. */
function look(site, texts, level = 100) {
  const reading = new Reading(), file = `${site}-2009-07-01_2009-07-23_${level}NLH_OBFU/1/x.phhs`, notes = reading.notesOf(site);
  for (const hand of parseFile(texts.join("\n"), { file, notes })) reading.add(hand, replay(hand, notes), level);
  return reading;
}
const many = (n, site, fields) => Array.from({ length: n }, () => write(site, fields));
/** Whether a check passes: `true`, `false`, or null if there are too few hands. */
const passes = (reading, check) => { const [site] = Object.keys(reading.sites); return reading.checks().filter((one) => one.site === site && one.check === check).map((one) => one.ok); };

test("the prize of a hand that ends before the flop: to the cent, and each site counts it in its own way", () => {
  const prize = { PS: 2.5, FTP: 2.5, ABS: 2.5, PTY: 4.5 };
  for (const [site, right] of Object.entries(prize)) {
    const d = (much) => { const reading = look(site, many(120, site, { winnings: `[0, 0, ${much}]` })); return [...passes(reading, "d"), ...passes(reading, "e")]; };
    assert.deepEqual(d(right), [true, true], site);
    assert.deepEqual(d(right - 0.1), [false, false], site);
    for (const late of [0.5, 1, 1.5]) assert.deepEqual(d(right + late), [false, true], site); // a blind that the file has lost
  }
  // At Absolute the big blind that wins without a word gets all that it had put.
  assert.deepEqual(passes(look("ABS", many(120, "ABS", { actions: ["p3 f", "p1 f"], winnings: "[0, 1.50, 0]" })), "d"), [true]);
  assert.deepEqual(passes(look("PS", many(120, "PS", { winnings: "[0, 0, 0]" })), "d"), []); // zero is that it does not say it
  assert.deepEqual(passes(look("PS", many(99, "PS", { winnings: "[0, 0, 2.5]" })), "d"), [null]);
});

test("with a flop, the house takes from nothing to three dollars and a half", () => {
  const f = (much) => passes(look("PS", many(120, "PS", { actions: FLOP, winnings: `[0, 0, ${much}]` })), "f")[0];
  assert.deepEqual([6.5, 6.2, 3, 2.9, 6.6].map(f), [true, true, true, false, false]);
  // If somebody has to show his cards, the prize of some sites is not good.
  const shown = [...FLOP.slice(0, -1), "p2 cc", "d db Js", "p2 cc", "p3 cc", "d db 3c", "p2 cc", "p3 cc", "p2 sm AcKd"];
  assert.deepEqual(passes(look("PTY", many(120, "PTY", { actions: shown, winnings: "[0, 1, 0]" })), "f"), []);
});

test("at Ongame, the chips that everybody has at the end", () => {
  const c = (finishing) => { const reading = look("ONG", many(120, "ONG", { winnings: "[0, 0, 2.5]", finishing_stacks: `[${finishing}]` })); return [...passes(reading, "c"), ...passes(reading, "e")]; };
  assert.deepEqual(c("99.50, 99, 101.50"), [true, true]);
  assert.deepEqual(c("99.50, 99, 101.49"), [false, false]);
  assert.deepEqual(c("99.50, 98, 101.50"), [false, true]);
});

test("at Ongame, what the file does not tell is not a mistake of the reader, and it is said", () => {
  const c = (fields) => { const reading = look("ONG", many(120, "ONG", fields)); return [[...passes(reading, "c"), ...passes(reading, "e")], reading.text().match(/no se pueden comprobar|le ha quitado los miles/g)]; };
  // A tie: each one loses half of what the house takes, and nobody seems to be paid.
  const tie = ["p3 f", "p1 cc", "p2 cc", "d db 2c7d9h", "p1 cc", "p2 cc", "d db Js", "p1 cc", "p2 cc", "d db 3c", "p1 cc", "p2 cc", "p1 sm AcKd", "p2 sm AsKh"];
  assert.deepEqual(c({ actions: tie, winnings: "[0, 0, 0]", finishing_stacks: "[99.95, 99.95, 100]" }), [[], ["no se pueden comprobar"]]);
  // Whoever has 1,240 dollars ends with 1 and what he won, or with nothing if he lost.
  const rich = (finishing, stacks = "100, 100, 1240") => c({ starting_stacks: `[${stacks}]`, winnings: "[0, 0, 2.5]", finishing_stacks: `[${finishing}]` });
  assert.deepEqual(rich("99.50, 99, 2.50"), [[], ["le ha quitado los miles"]]);
  assert.deepEqual(rich("0.50, 99, 101.50", "1240, 100, 100"), [[], ["le ha quitado los miles"]]);
  assert.deepEqual(rich("99.50, 99, 1241.50"), [[true, true], null]);
  assert.deepEqual(rich("99.50, 99, 3.50"), [[false, false], null]); // any other thing is a mistake
  assert.deepEqual(rich("99.50, 99, 1.50", "100, 100, 990"), [[false, false], null]);
});

test("between two they are also looked at apart: a mistake there would be lost among the others", () => {
  const two = (much) => ({ antes: "[0, 0]", blinds_or_straddles: "[0.50, 1]", starting_stacks: "[100, 100]", players: `['${NAMES[0]}', '${NAMES[1]}']`, winnings: `[0, ${much}]` });
  const texts = (much) => [...many(2000, "PTY", { winnings: "[0, 0, 4.5]" }), ...Array.from({ length: 120 }, () => write("PTY", two(much)).replace("'d dh p3 ????', 'p3 cbr 3', 'p1 f', 'p2 f'", "'p2 cbr 3', 'p1 f'"))];
  assert.deepEqual(passes(look("PTY", texts(4)), "d"), [true, true]);
  assert.deepEqual(passes(look("PTY", texts(3)), "d"), [true, false]); // as if the blinds were not written backwards
});

test("folders, and hands that are skipped", () => {
  const good = many(120, "PS"), reading = look("PS", good);
  assert.deepEqual(["a", "b", "g", "2"].map((check) => passes(reading, check)[0]), [false, true, true, true]); // there should be eight million
  assert.equal(passes(look("PS", good, 50), "b")[0], true); // only what the hand and the inside folder say counts
  assert.equal(passes(look("PS", many(1, "PTY")), "b")[0], false);
  const bad = (n) => look("PS", [...many(200 - n, "PS"), ...many(n, "PS", { variant: "'PO'" })]);
  assert.deepEqual([2, 3, 4, 5].map((n) => [...passes(bad(n), "g"), ...passes(bad(n), "2")]), [[true, true], [false, true], [false, true], [false, false]]);
  // As many hands as there have to be in each folder; one that is not expected is also wrong, and so is a site that is not there.
  const all = (more) => new Reading().join({ FTP: { levels: { 50: 520255, 600: 399053, 1000: 380195, ...more }, skipped: { "bad-cards": 9 }, notes: {}, seen: {} } });
  assert.deepEqual([{}, { 50: 520254 }, { 25: 1 }].map((more) => passes(all(more), "a")[0]), [true, false, false]);
  assert.deepEqual(all().checks().filter((one) => one.check === "a").map((one) => one.ok), [false, true, false, false, false, false]);
  // Where there is a broken file there are a few less, and that is not a mistake; many less, more, or less in another folder, is.
  const broken = [[{ 50: 520000 }, 50], [{ 50: 468230 }, 50], [{ 50: 468229 }, 50], [{ 50: 520256 }, 50], [{ 50: 520000 }, 600]].map(([more, level]) => {
    const reading = all(more);
    reading.broke({ site: "FTP", level });
    return passes(reading, "a")[0];
  });
  assert.deepEqual(broken, [true, true, false, false, false]);
});

test("whoever folds begins the next hand at that table with what he had left", () => {
  const next = (first, second = 100) => {
    const texts = Array.from({ length: 60 }, (_, k) => [write("PS", { table: `'${k}'` }), write("PS", { table: `'${k}'`, starting_stacks: `[${first}, ${second}, 100]` })]).flat(), reading = look("PS", texts);
    return [reading.sites.PS.seen, passes(reading, "mano siguiente")[0]];
  };
  // The first one paid the small blind and the second one the big one. Of who wins nobody can tell, because of the house.
  assert.deepEqual([next("99.50", 99)[1], next("99.50", 99)[0]["mano siguiente: lo mismo"], next("99.50", 200)[0]["mano siguiente: más"]], [true, 120, 60]);
  assert.deepEqual([next("99.49", 99)[1], next("99.49", 99)[0]["mano siguiente: menos"]], [false, 60]);
  // After a hand that cannot be read, or that does not say its table, nobody knows.
  const gap = (middle) => look("PS", [write("PS", { table: "'1'" }), middle, write("PS", { table: "'1'", starting_stacks: "[50, 50, 50]" })]).sites.PS.seen["mano siguiente: menos"];
  assert.deepEqual([gap(write("PS", { variant: "'PO'" })), gap(write("PS", { table: "''" })), gap(write("PS", { table: "'2'" }))], [undefined, undefined, 2]);
  // Nor from one file to another.
  const files = new Reading();
  for (const file of ["one", "two"]) for (const hand of parseFile(write("PS", { table: "'1'", starting_stacks: file === "one" ? "[100, 100, 100]" : "[50, 50, 50]" }), { file, site: "PS" })) files.add(hand, replay(hand), 100);
  assert.deepEqual(Object.keys(files.sites.PS.seen).filter((what) => what.startsWith("mano")), []);
});

test("whether a raise of who already had a blind is written like that of the others", () => {
  const raises = (site) => look(site, [write(site), write(site, { actions: ["p3 f", "p1 cbr 2.50", "p2 f"] }), write(site, { actions: ["p3 cc", "p1 cc", "p2 cbr 4", "p3 f", "p1 f"] })]).sites[site].seen;
  const { "primera subida sin ciega: ciegas": none, "primera subida con la pequeña: ciegas": small, "primera subida con la grande: ciegas": big } = raises("PS");
  assert.deepEqual([none, small, big], [3, 2.5, 4]);
  // Of who paid a late blind nobody expects a raise like the others.
  const late = look("PS", [write("PS", { antes: "[0, 0, 0, 0]", blinds_or_straddles: "[0.50, 1, -1, 0]", starting_stacks: "[100, 100, 100, 100]", players: `['${NAMES.join("', '")}', 'dddddddddddddddddddddw']` })
    .replace("'d dh p3 ????', 'p3 cbr 3', 'p1 f', 'p2 f'", "'d dh p3 ????', 'd dh p4 ????', 'p3 cbr 3', 'p4 f', 'p1 f', 'p2 f'")]).sites.PS;
  assert.deepEqual([late.skipped, Object.keys(late.seen).filter((what) => what.startsWith("primera"))], [{}, []]);
});

test("nobody's name comes out, and there is no number that is not one", () => {
  const reading = look("PS", [...many(3, "PS", { winnings: "[0, 0, 2.5]" }), write("PS", { variant: "'PO'" }), write("PS", { players: `['short', '${NAMES[1]}', '${NAMES[2]}']` })]), text = reading.text();
  assert.match(text, /PS: 5 manos/);
  assert.match(text, /saltadas: no son de este juego \(1\)/);
  assert.match(text, /cosas raras: un nombre que no tiene 22 letras \(1\)/);
  assert.doesNotMatch(text + JSON.stringify(reading.result()), new RegExp(`${NAMES.join("|")}|short|NaN|undefined|Infinity`));
});

test("the first round says the same with one thread and with several", async () => {
  const told = [], [one, three] = [await firstRound({ path: MIX, files: 1 }), await firstRound({ path: MIX, files: 1, threads: 3, each: (batch, all) => told.push([batch.number, all]) })];
  assert.deepEqual(told, [[0, 2], [1, 2]]);
  assert.deepEqual(three.reading.sites, one.reading.sites);
  assert.deepEqual([three.players.size, three.players.all, three.damaged], [130, [0, 2000, 0], []]);
  assert.deepEqual([three.players.index.one, three.players.hands], [one.players.index.one, one.players.hands]);
  assert.deepEqual(Object.values(one.reading.sites).map(({ levels }) => levels), [{ 200: 2000 }]);
});

test("the report says in Spanish every reason and every oddity that there can be", () => {
  const odd = ["phh", "replay"].flatMap((name) => [...readFileSync(new URL(`../${name}.mjs`, import.meta.url), "utf8").matchAll(/note\((.*)\);/g)].flatMap(([, what]) => what.match(/"[^"]{4,}"/g) ?? []).map((what) => what.slice(1, -1)));
  assert.ok(odd.length > 20);
  assert.deepEqual(new Set([...odd, ...REASONS, ...REPLAY_REASONS]), new Set(Object.keys(SPANISH)));
});

test("a file that cannot be opened is told, and the others are read", async () => {
  const folder = mkdtempSync(path.join(tmpdir(), "real-hands-")), bytes = readFileSync(MIX), spoiled = path.join(folder, "spoiled.zip");
  try {
    writeFileSync(spoiled, bytes.fill(255, 1000, 1200));
    const { reading, damaged, players } = await firstRound({ path: spoiled, threads: 2 });
    assert.deepEqual([damaged.length, Object.keys(damaged[0]), players.all], [1, ["name", "message"], [0, 1000, 0]]);
    assert.deepEqual(Object.values(reading.sites).map(({ levels, broken }) => [levels, broken]), [[{ 200: 1000 }, { 200: 1 }]]);
  } finally {
    rmSync(folder, { recursive: true });
  }
});

test("if the program fails in the middle of a file, the batch is read again without it", () => {
  const file = (name) => ({ name, site: "PS", level: 100 }), of = (...names) => ({ site: "PS", level: 100, files: names.map(file) });
  const hands = many(3, "PS").join("\n"), text = { a: hands, b: hands.replaceAll("hand = ", "hand = 1"), c: hands.replaceAll("hand = ", "hand = 2") };
  // The one that fails is not even a text. Another one cannot be opened.
  const zip = { read({ name }) { if (name === "d") throw new Error("broken"); return { toString: () => (name === "b" ? null : text[name]) }; } };
  const { census, reading, damaged } = readBatch(zip, of("d", "a", "b", "c"), false), right = readBatch(zip, of("a", "c"), false);
  assert.deepEqual(damaged.map(({ name }) => name), ["d", "b"]);
  assert.deepEqual([census, right.census.players.length], [right.census, 6]);
  assert.deepEqual(reading, { PS: { ...right.reading.PS, broken: { 100: 2 } } });
});

test("a file without hands is told, but it is not an excuse for those that are missing", () => {
  const texts = { a: many(2, "PS").join("\n"), b: "this is something else" }, zip = { read: ({ name }) => texts[name] };
  const { reading, damaged } = readBatch(zip, { site: "PS", level: 100, files: ["a", "b"].map((name) => ({ name, site: "PS", level: 100 })) }, false);
  assert.deepEqual(damaged, [{ name: "b", message: "no tiene ninguna mano" }]);
  assert.deepEqual([reading.PS.levels, reading.PS.broken], [{ 100: 2 }, {}]);
});

test("only the files of the sites that are asked for are read, and each one can have its own people", async () => {
  const none = await firstRound({ path: MIX, sites: ["IPN"] });
  assert.deepEqual([none.batches.length, none.players.size, none.reading.checks().map((one) => [one.site, one.ok])], [0, 0, [["IPN", false]]]); // what was asked for and is not there fails
  const site = (await firstRound({ path: MIX, files: 1 })).batches[0].site, [same, apart] = [await firstRound({ path: MIX, sites: [site] }), await firstRound({ path: MIX, sites: [site], apart: true })];
  assert.deepEqual([same.players.all, apart.players.all], [[0, 2000, 0], [0, 2000, 0]]);
  assert.ok(apart.players.size >= same.players.size);
  // What was found can be written down and taken up again.
  const again = new Reading([site]).join(structuredClone(same.reading.result()));
  assert.equal(again.text(), same.reading.text());
});
