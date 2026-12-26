// What cards are on a board: against hands counted one by one, and against what people.py says, worked out by hand.
import test from "node:test";
import assert from "node:assert/strict";
import { DRAW, NOBODY, OWN, PAIRS, RANK, WORTH, FIRST, SECOND, boardTables, bySuit, handValue, lookUpBoard, pairOf, readBoard, valuesOf } from "../boards.mjs";

const card = (text) => 13 * "cdhs".indexOf(text[1]) + "23456789TJQKA".indexOf(text[0]);
const cards = (text) => text.split(" ").map(card);
const value = (text) => handValue(...bySuit(cards(text)));
function random(seed) {
  return () => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    return seed / 2 ** 32;
  };
}
function deal(next, n) {
  const deck = Array.from({ length: 52 }, (_, i) => i);
  for (let i = 0; i < n; i++) {
    const j = i + Math.floor(next() * (52 - i));
    [deck[i], deck[j]] = [deck[j], deck[i]];
  }
  return deck.slice(0, n);
}

test("from the worst hand to the best", () => {
  const order = [
    "2c 4d 5h 7s 9c Jd Qh", // a queen
    "2c 4d 5h 7s 9c Jd Kh",
    "2c 2d 5h 7s 9c Jd Kh", // a pair
    "2c 2d 5h 7s 9c Jd Ah",
    "Kc Kd 5h 5s 8c 8d 2h", // three pairs are two
    "Kc Kd 5h 5s 8c 8d Ah",
    "Kc Kd 9h 9s 3c 4d 6h",
    "2c 2d 2h 7s 9c Jd Kh", // three of a kind
    "Ac 2d 3h 4s 5c Kd Kh", // the lowest straight
    "2c 3d 4h 5s 6c Kd Kh",
    "2c 5c 7c 9c Jc Ad Ah", // a flush
    "2c 5c 7c 9c Qc Ad Ah",
    "Ac Kc Qc Jc 9c Td 2h", // a flush, although there is also a straight
    "9c 9d 9h 5s 5c 5d 2h", // twice three of a kind is a full house
    "9c 9d 9h 8s 8c 5d 2h",
    "7c 7d 7h 7s Kc Kd 2h", // four of a kind
    "7c 7d 7h 7s Ac 3d 2h",
    "Ac 2c 3c 4c 5c 9d 9h", // a straight flush
    "2c 3c 4c 5c 6c 9d 9h",
    "Tc Jc Qc Kc Ac 9c 8c",
  ].map(value);
  for (let i = 1; i < order.length; i++) assert.ok(order[i] > order[i - 1], `the hand ${i + 1} does not win`);
  assert.equal(value("Th Jh Qh Kh Ah 2c 3d"), value("Th Jh Qh Kh Ah 9s 9c"));
  assert.equal(value("2c 4d 6h 8s Tc Qd Kh"), value("3c 5d 6h 8s Tc Qd Kh")); // only the best five count
});

test("starting hands", () => {
  const worth = (text) => WORTH[pairOf(...cards(text))];
  // From the table of the app: twice what it wins against any hand, and once against good ones and against high cards.
  assert.deepEqual(["Ac Ad", "Kc Kd", "Ac Kc", "Ac Kd", "Tc 9c", "7c 2d"].map(worth), [866, 837, 684, 667, 466, 324]);
  assert.equal(worth("Ks As"), worth("Ac Kc"));
  assert.equal(RANK[pairOf(...cards("As Ah"))], 217); // 85 of every 100
  assert.equal(Math.max(...WORTH), worth("Ac Ad"));
});

/** Counts all the hands of the other and all the cards to come. */
function share(a, b, board) {
  const free = Array.from({ length: 52 }, (_, c) => c).filter((c) => c !== a && c !== b && !board.includes(c));
  let won = 0, all = 0;
  const count = (whole, rest) => {
    const suits = bySuit(whole), own = [...suits];
    for (const c of [a, b]) own[(c / 13) | 0] |= 1 << c % 13;
    const mine = handValue(...own);
    for (let i = 1; i < rest.length; i++) for (let j = 0; j < i; j++) {
      const theirs = [...suits];
      for (const c of [rest[i], rest[j]]) theirs[(c / 13) | 0] |= 1 << c % 13;
      const other = handValue(...theirs);
      won += mine > other ? 2 : mine === other ? 1 : 0;
      all += 2;
    }
  };
  const without = (...out) => free.filter((c) => !out.includes(c));
  if (board.length === 5) count(board, free);
  if (board.length === 4) for (const x of free) count([...board, x], without(x));
  if (board.length === 3) for (let i = 1; i < free.length; i++) for (let j = 0; j < i; j++) count([...board, free[i], free[j]], without(free[i], free[j]));
  return Math.round((won / all) * 255);
}

test("it beats as many hands as if they are counted one by one", () => {
  const next = random(7), beats = new Uint8Array(PAIRS), marks = new Uint8Array(PAIRS);
  const boards = ["2c 5c 8c Jc Kc", "3h 4h 5h 6h 7h", "9c 9d 4h 4s Kc", "2s 7s Ts Jd Jh", "Ac Kd Qh Js Tc", "Kc Kd Kh 2s 2c"].map(cards); // where it is easy to go wrong
  for (let i = 0; i < 4; i++) boards.push(deal(next, 5));
  for (const board of boards) {
    readBoard(board, beats, marks);
    for (let q = i7(next); q < PAIRS; q += 7) if (marks[q] !== NOBODY) assert.equal(beats[q], share(FIRST[q], SECOND[q], board));
  }
  for (const board of [cards("2c 5c 8c Jd"), cards("9c 9d 4h 4s"), deal(next, 4)]) {
    readBoard(board, beats, marks);
    for (let q = i7(next); q < PAIRS; q += 97) if (marks[q] !== NOBODY) assert.equal(beats[q], share(FIRST[q], SECOND[q], board));
  }
  const flop = cards("8h 9h Jc");
  readBoard(flop, beats, marks);
  for (const two of ["Th 7h", "Ac Ad"]) assert.equal(beats[pairOf(...cards(two))], share(...cards(two), flop));
});
const i7 = (next) => Math.floor(next() * 7);

test("a pair of its own, and one card away", () => {
  const beats = new Uint8Array(PAIRS), marks = new Uint8Array(PAIRS);
  const own = true, draw = true, no = false;
  for (const [two, board, has, away] of [
    ["Ah Kd", "As 7c 2d", own, no],
    ["Qh Qd", "Ks 7c 2d", own, no],
    ["Qh Jd", "7s 7c 2d", no, no], // the pair is on the board
    ["Qh Qd", "7s 7c 2d", own, no],
    ["7h Kd", "7s 7c 2d", own, no],
    ["Ah Kd", "8s 8c 8d", no, no], // so are the three
    ["Ah Ad", "8s 8c 8d", own, no],
    ["Ah Kd", "9s 9c 4d 4h", no, no], // two pairs on the board
    ["Th Td", "9s 9c 4d 4h", own, no],
    ["3h 3d", "9s 9c 4d 4h", no, no], // a third pair that is worse than both
    ["6h 6d", "9s 9c 4d 4h", own, no], // it takes the place of the fours
    ["Kd 2c", "9s 9c 4d 4h Kc", own, no],
    ["3d Ah", "9s 9c 4d 4h 3c", no, no],
    ["4c Ah", "9s 9c 4d 4h 3c", own, no], // a full house
    ["Ah Kd", "5c 6d 7h 8s 9c", no, no], // everybody has that straight
    ["Th 2d", "5c 6d 7h 8s 9c", own, no],
    ["4h 2d", "5c 6d 7h 8s 9c", no, no],
    ["3d 4h", "2c 5c 8c Jc Kc", no, no], // and that flush
    ["Ac 3d", "2c 5c 8c Jc Kc", own, no],
    ["Ah Kh", "2h 7h 9c", no, draw],
    ["Ah Kd", "2h 7h 9h", no, draw],
    ["Ah Ks", "2h 7h 9h", no, draw],
    ["Ac Kd", "2h 7h 9h", no, no], // the three hearts are not his
    ["Kh Qh", "2h 7c 9c", no, no],
    ["8c 7d", "9h 6s 2c", no, draw], // a five or a ten
    ["8c 7d", "Jh Ts 2c", no, no], // only a nine
    ["9c 7d", "Jh 8s 5c", no, draw], // a six or a ten
    ["Ac Kd", "5h 6s 7d 8h", no, no], // a four or a nine would be for everybody
    ["9c 2d", "5h 6s 7d 8h", own, no], // it has a straight, and only a ten would make a better one
    ["Ah Kh", "2h 7h 9c 3s 4d", no, no], // no more cards are to come
  ]) {
    readBoard(cards(board), beats, marks);
    const mark = marks[pairOf(...cards(two))];
    assert.deepEqual([(mark & OWN) > 0, (mark & DRAW) > 0], [has, away], `${two} on ${board}`);
  }
});

test("the names of the suits and the order of the cards change nothing", () => {
  const next = random(3), tables = boardTables(), found = [new Uint8Array(PAIRS), new Uint8Array(PAIRS)], counted = [new Uint8Array(PAIRS), new Uint8Array(PAIRS)];
  assert.equal(tables.known.length, 1755 + 16432);
  for (const n of [3, 4, 4, 5]) {
    const board = deal(next, n), order = deal(next, 4 * 13).filter((c) => c < 4); // another name for each suit
    for (const same of [board, [...board].reverse(), board.map((c) => order[(c / 13) | 0] * 13 + (c % 13))]) {
      lookUpBoard(tables, same, ...found);
      readBoard(same, ...counted);
      assert.deepEqual(found, counted);
    }
  }
  assert.equal(tables.known.reduce((a, b) => a + b), 3); // each board was counted only once
});

test("who cannot have those cards", () => {
  const board = cards("2c 5c 8c Jc Kc"), marks = new Uint8Array(PAIRS), values = valuesOf(board);
  readBoard(board, new Uint8Array(PAIRS), marks);
  for (let q = 0; q < PAIRS; q++) {
    const taken = board.includes(FIRST[q]) || board.includes(SECOND[q]);
    assert.equal(marks[q] === NOBODY, taken);
    assert.equal(values[q] === -1, taken);
  }
});
