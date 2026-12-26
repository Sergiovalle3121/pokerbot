// Who is who: without names, the same for all the threads, and with each hand counted once.
import test from "node:test";
import assert from "node:assert/strict";
import { canCount, Census, classOf, HIGH, Index, LOW, MIDDLE, Players } from "../players.mjs";

/** FNV-1a of 32 bits, as others write it: the groups of the plan come out of it. */
const fnv1a = (text) => Buffer.from(text).reduce((hash, byte) => Math.imul(hash ^ byte, 16777619), 2166136261) >>> 0;

const name = (letter) => letter.repeat(22), BASE = { file: "", site: "PS", skipped: null, antes: [0, 0, 0], stacks: [50, 50, 50] };
let made = 0;
const hand = (letters, more = {}) => ({ ...BASE, names: [...letters].map(name), antes: [...letters].map(() => 0), stacks: [...letters].map(() => 50), id: `${made++}`, ...more });
/** The first round over some batches: `[site, level, hands]`. */
function round(...batches) {
  const players = new Players();
  batches.forEach(([site, level, hands], number) => {
    const census = new Census();
    for (const one of hands) census.add({ ...one, site });
    players.add(census.result(), { site, level, number });
  });
  return players.decide();
}

test("the index gives each pair its number, also when the first halves are alike", () => {
  const index = new Index(), wanted = new Map();
  for (let k = 0; k < 20000; k++) {
    const a = (Math.imul(k % 7000, 2654435761) & 0xfffff000) >>> 0, b = k % 9000; // many begin in the same place
    const key = `${a} ${b}`;
    if (!wanted.has(key)) {
      assert.equal(index.find(a, b), -1);
      wanted.set(key, wanted.size);
    }
    assert.equal(index.add(a, b), wanted.get(key));
  }
  assert.equal(index.size, wanted.size);
  for (const [key, number] of wanted) assert.equal(index.find(...key.split(" ").map(Number)), number);
});

test("a player is a site and a name, and outside he is a number", () => {
  const players = round(["PS", 25, [hand("abc"), hand("abd")]], ["PTY", 25, [hand("abc")]]);
  assert.equal(players.size, 7);
  const a = players.find("PS", name("a"));
  assert.notEqual(a, players.find("PTY", name("a")));
  assert.deepEqual([players.handsOf(a, 25), players.handsOf(players.find("PTY", name("a")), 25), players.handsOf(players.find("PS", name("d")), 25)], [2, 1, 1]);
  assert.deepEqual(["", "a", "foobar"].map(fnv1a), [0x811c9dc5, 0xe40c292c, 0xbf9cf968]);
  assert.equal(players.codeOf(a), fnv1a(`PS|${name("a")}`));
  assert.equal(players.groupOf(a), fnv1a(`PS|${name("a")}`) % 200);
  assert.deepEqual([players.find("PS", name("x")), players.find("PS", "short")], [-1, -1]);
});

test("which hands count", () => {
  assert.ok(canCount(hand("abc")) && canCount(hand("abcdef")));
  const not = [hand("ab"), hand("abcdefg"), hand("abc", { skipped: "variant" }), hand("abc", { antes: [0.1, 0.1, 0.1] }), hand("abc", { stacks: [50, Infinity, 50] })];
  for (const one of not) assert.ok(!canCount(one));
  const players = round(["PS", 25, [...not, hand("abc")]]);
  assert.deepEqual([players.all, players.size], [[1, 0, 0], 3]);
  const some = new Census(), unplayed = new Players();
  some.add(hand("abc"));
  some.add(hand("abd"), false); // it could be read, but not played again
  unplayed.add(some.result(), { site: "PS", level: 25, number: 0 });
  assert.deepEqual([unplayed.decide().all, unplayed.size], [[1, 0, 0], 3]);
  // One where nobody can tell who somebody is counts all the same, without him.
  const odd = round(["PS", 25, [hand("abc", { names: ["?", name("b"), name("c")] })]]);
  assert.deepEqual([odd.all, odd.size], [[1, 0, 0], 2]);
});

test("a hand that is twice in the files of a site counts once: the first one that can be used", () => {
  const same = { id: "77" }, players = round(
    ["PS", 25, [hand("abc", same), hand("abc"), hand("abc", same)]], ["PS", 50, [hand("abc", same)]], ["PTY", 25, [hand("abc", same), hand("abc", { id: "" }), hand("abc", { id: "" })]],
    ["PTY", 50, [{ file: "", site: "PTY", index: 1, skipped: "variant" }, hand("abc", same)]],
  );
  assert.deepEqual(players.repeated.map((list) => [...list]), [[2], [0], [], [1]]); // without a number nobody knows
  assert.equal(players.handsOf(players.find("PS", name("a")), 25), 2);
});

test("who only plays in hands that are twice is not a player", () => {
  const players = round(["PS", 25, [hand("abc", { id: "77" }), hand("xyz", { id: "77" })]], ["PS", 400, [hand("abd")]]);
  players.main = [true, false, false];
  assert.deepEqual([players.size, players.withHands(1, [LOW, MIDDLE, HIGH]), players.withHands(1), players.withHands(2, [LOW, HIGH])], [7, 4, 3, 2]);
});

test("the main group takes the next levels only if there are few hands", () => {
  assert.deepEqual([25, 50, 100, 200, 400, 1000].map(classOf), [LOW, LOW, MIDDLE, MIDDLE, HIGH, HIGH]);
  const many = (hands) => ({ one: new Uint32Array(0), two: new Uint32Array(0), ids: new Uint32Array(2 * hands), players: new Uint8Array(hands).fill(1), seats: new Uint32Array(0) });
  const main = (...hands) => {
    const players = new Players();
    hands.forEach((n, number) => players.add(many(n), { site: "PS", level: [25, 100, 400][number], number }));
    return players.decide().main;
  };
  assert.deepEqual(main(600_000, 10, 10), [true, false, false]);
  assert.deepEqual(main(599_999, 1, 10), [true, true, false]);
  assert.deepEqual(main(599_998, 1, 10), [true, true, true]);
});

test("nobody weighs more than three hundred hands", () => {
  const players = new Players(), times = (k, n) => Array.from({ length: n }, () => hand(k));
  [[25, times("abc", 400)], [100, times("abd", 200)]].forEach(([level, hands], number) => {
    const census = new Census();
    for (const one of hands) census.add(one);
    players.add(census.result(), { site: "PS", level, number });
  });
  players.decide();
  const [a, c, d] = ["a", "c", "d"].map((letter) => players.find("PS", name(letter)));
  assert.deepEqual([players.weightOf(a, 25), players.weightOf(c, 25), players.weightOf(d, 100)], [300 / 600, 300 / 400, 1]); // there are few hands: all the levels are in
  players.main = [true, false, false];
  assert.deepEqual([players.weightOf(a, 25), players.weightOf(a, 100), players.weightOf(c, 100)], [300 / 400, 1, 1]); // out of it, those of that level
  assert.deepEqual([players.withHands(400), players.withHands(401)], [3, 0]);
});

test("the other threads see the same players", () => {
  const players = round(["PS", 25, Array.from({ length: 3000 }, (_, k) => hand("abc", { names: [0, 1, 2].map((i) => `${k * 3 + i}`.padStart(22, "x")) }))]);
  const there = Players.open(structuredClone(players.share())); // as they get it
  assert.equal(there.size, 9000);
  for (let k = 0; k < 9000; k += 7) {
    const who = `${k}`.padStart(22, "x"), player = players.find("PS", who);
    assert.ok(player >= 0);
    assert.equal(there.find("PS", who), player);
    assert.equal(there.weightOf(player, 25), 1);
  }
  assert.ok(there.index.slots.buffer instanceof SharedArrayBuffer);
  assert.ok(!JSON.stringify(players.share()).includes("xxxx")); // and nobody's name goes along
});

test("if the names do not come back, the same name in another file is another player", () => {
  const files = ["one.phhs", "two.phhs"].map((file) => hand("abc", { file })), census = (apart) => files.reduce((all, one) => { all.add(one); return all; }, new Census(apart)).result();
  const [same, others] = [false, true].map((apart) => {
    const players = new Players(apart);
    players.add(census(apart), { site: "PS", level: 25, number: 0 });
    return players.decide();
  });
  assert.deepEqual([same.size, others.size], [3, 6]);
  const seen = [same, others].map((players) => files.map((one) => players.whoIs(one, name("a"))));
  assert.equal(seen[0][0], seen[0][1]);
  assert.notEqual(seen[1][0], seen[1][1]);
  assert.deepEqual(seen.flat().map((player, k) => [same, others][k >> 1].handsOf(player, 25)), [2, 2, 1, 1]);
  assert.equal(Players.open(others.share()).whoIs(files[1], name("a")), seen[1][1]); // the other threads know it too
});

test("what is written down of the players is enough to go on, and has no names", () => {
  const players = round(["PS", 25, Array.from({ length: 50 }, (_, k) => hand("abc", { names: [0, 1, 2].map((i) => `${k * 2 + i}`.padStart(22, "x")) }))]);
  const there = Players.open(structuredClone(players.copy())), who = `${7}`.padStart(22, "x");
  assert.deepEqual([there.size, there.all, there.main, there.withHands(1)], [players.size, players.all, players.main, players.withHands(1)]);
  assert.deepEqual([there.find("PS", who), there.handsOf(there.find("PS", who), 25)], [players.find("PS", who), 2 - (7 % 2)]);
  assert.ok(!JSON.stringify(players.copy()).includes("xxxx"));
});
