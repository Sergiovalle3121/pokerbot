// The twins: the hands of a test dealt again. Whoever sat there is changed for a measured person, always the same one,
// and they play with the same tables, chips and blinds. Then the same program, that of the report (tally.mjs), counts
// the
// real hands and those of the twins. So one sees if they play like people, and not only if the fit is well done.
import { closeSync, openSync, readSync, renameSync, writeSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { isMainThread, workerData } from "node:worker_threads";
import { gunzipSync, gzipSync } from "node:zlib";
import { lookUpBoard, PAIRS, pairOf } from "../boards.mjs";
import { NINE_TOGETHER, NUMBERS, People, ROWS } from "../people.mjs";
import { parseFile } from "../phh.mjs";
import { canCount, GROUPS, Players } from "../players.mjs";
import { RAISE, replay } from "../replay.mjs";
import { isYes, numberOf, OF_WHAT_IS_DONE, SEVEN, STRENGTHS } from "../rivers.mjs";
import { drawOf } from "../situations.mjs";
import { BOXES, Counts, Grid, Tally } from "../tally.mjs";
import { serve, shareOut, textsOf, Zip } from "../zip.mjs";
import { CELLS, KINDS, SITS_BEFORE, WHATS } from "./model.mjs";
import { useBoards } from "./store.mjs";
import { dice, play } from "./world.mjs";

/** Whoever has less than this, in big blinds and with what he has put, plays before the flop in another way. */
const SHORT = 20;
/** The nine invented people take long to answer: they do it in this many of each thousand hands. */
const ASKED = 250;
/** Of each player: his group, four counts of the report, and what the bot thought of him with 25 hands, or NaN. */
export const FOLK = { group: 0, hands: 1, entered: 2, facedBet: 3, foldedToBet: 4, at25: 5, size: 6 };
const COUNTED = [0, 1, 8, 9], TALLIES = 11, MONEY = 6, AT_25 = 4; // where those are in what a `Tally` gives

/** FNV-1a of 32 bits. */
export function fnv(text) {
  let hash = 2166136261;
  for (const letter of Buffer.from(text)) hash = Math.imul(hash ^ letter, 16777619);
  return hash >>> 0;
}

const bell = (random) => Math.sqrt(-2 * Math.log(1 - random())) * Math.cos(2 * Math.PI * random());

// --- The counts ------------------------------------------------------------------------------------------------------

/** What is counted in some hands, real or not. In all of it, `group` is that of the player (players.mjs). */
export class Facts {
  constructor() {
    this.counts = new Counts();
    /** Before the flop, by the chips that he began with: `short`, less than twenty big blinds. */
    this.before = new Grid({ box: 4, short: 2, did: 3, group: GROUPS });
    /** The seven numbers of the last street between two (rivers.mjs), of everybody. */
    this.seven = new Grid({ number: SEVEN.length, yes: 2, group: GROUPS });
    /** The cards of who made the only bet of that street and was called. `big`: of 0.9 pots or more. */
    this.shown = new Grid({ big: 2, strength: STRENGTHS.length, group: GROUPS });
    /** Of some hands, `what` was done, 0, and what the nine invented people would have done there, 1. */
    this.nine = new Grid({ box: BOXES.length, what: 2, did: 3, group: GROUPS });
    /**
     * How many decisions there are in each of the seven, without weights, by half of the players: 0, those of the even
     * groups.
     */
    this.sevenTimes = new Grid({ number: SEVEN.length, half: 2 });
    /** One list for each time that the hands were played, with `FOLK.size` numbers for each player. */
    this.folk = [];
  }

  #grids() {
    return [this.before, this.seven, this.sevenTimes, this.shown, this.nine];
  }

  /** What there is inside, to send it to another thread or to write it down: `new Facts().add(parts)` is the same. */
  parts() {
    return { counts: this.counts.parts(), grids: this.#grids().map(({ numbers }) => numbers), folk: this.folk };
  }

  add({ counts, grids, folk }) {
    this.counts.add(counts);
    this.#grids().forEach((grid, k) => grid.merge(grids[k]));
    this.folk.push(...folk);
    return this;
  }
}

/** Counts hands in their order, as if the bot had seen them all one after another. */
export class Counter {
  /** `players`: who everybody is. `people`: those of people.mjs, to ask the nine too, or null. */
  constructor(players, { tables, people = null }) {
    this.players = players;
    // of the main group; those that were twice are already out
    this.tally = new Tally(players, { level: 0, number: -1 });
    this.facts = new Facts();
    this.tables = tables;
    this.people = people;
    this.beats = new Uint8Array(PAIRS);
    this.marks = new Uint8Array(PAIRS);
  }

  /** False if the hand does not count. */
  add(hand) {
    const seen = this.tally.add(hand);
    if (seen === null) return false;
    this.#before(hand, seen);
    this.#lastStreet(hand, seen);
    if (this.people !== null && drawOf(hand) < ASKED) this.#nine(hand, seen);
    return true;
  }

  result() {
    const { players: who, tallies, money } = this.tally.result(), folk = new Float64Array(FOLK.size * who.length);
    who.forEach((player, k) => {
      const at = FOLK.size * k;
      folk[at + FOLK.group] = this.players.groupOf(player);
      COUNTED.forEach((tally, i) => { folk[at + FOLK.hands + i] = tallies[TALLIES * k + tally]; });
      folk[at + FOLK.at25] = money[MONEY * k + AT_25];
    });
    this.facts.counts = this.tally.counts;
    this.facts.folk = [folk];
    return this.facts;
  }

  /** Those of the box, but for the chips: here from 3 to 150 big blinds, as in the fit. */
  #before(hand, { again: { decisions }, seats }) {
    for (const { who, street, did, toCall, raises, start } of decisions) {
      const seat = seats[who];
      if (street > 0) break;
      if (seat === null || !(start >= 3 && start <= 150) || hand.late?.includes(who)) continue;
      this.facts.before.add(seat.weight, toCall === 0 ? 3 : Math.min(raises, 2), start < SHORT ? 1 : 0, did,
        seat.group);
    }
  }

  #lastStreet({ board, shown }, { again: { decisions, showdown }, seats, boxes }) {
    const from = decisions.findIndex(({ street }) => street === 3), { seven, sevenTimes, shown: cards } = this.facts;
    if (from < 0 || decisions[from].alive.length !== 2) return;
    for (let k = from; k < decisions.length; k++) {
      const { who, did, toCall, raises, size } = decisions[k], number = boxes[k] < 0 ? -1 : numberOf(boxes[k]);
      if (number < 0) continue;
      const { weight, group } = seats[who], add = (what, yes) => {
        seven.add(weight, what, yes ? 1 : 0, group);
        sevenTimes.add(1, what, group % 2);
      };
      add(number, isYes(number, did));
      // He made the first bet, was called, and his cards were seen.
      const called = did === RAISE && toCall === 0 && raises === 0 && k === decisions.length - 2
        && decisions[k + 1].did === 1;
      if (!called || !showdown || shown[who] === null) continue;
      lookUpBoard(this.tables, board, this.beats, this.marks);
      const beats = this.beats[pairOf(...shown[who])] / 255, big = size >= 0.9 ? 1 : 0;
      const strength = beats < 0.5 ? 0 : beats < 0.75 ? 1 : beats < 0.9 ? 2 : 3;
      add(OF_WHAT_IS_DONE + big, strength === 0);
      cards.add(weight, big, strength, group);
    }
  }

  #nine(hand, { again: { decisions }, seats, boxes }) {
    const said = this.people.follow(hand);
    if (said === null) return;
    decisions.forEach(({ who, did }, k) => {
      if (boxes[k] < 0) return;
      const { weight, group } = seats[who], from = 3 * (ROWS * k + NINE_TOGETHER);
      this.facts.nine.add(weight, boxes[k], 0, did, group);
      for (let j = 0; j < 3; j++) this.facts.nine.add(weight * said.q[from + j], boxes[k], 1, j, group);
    });
  }
}

// --- Who sits where --------------------------------------------------------------------------------------------------

/** In which of the parts that `cuts` make is somebody with so many hands. */
export const bucketOf = (cuts, hands) => cuts.filter((cut) => hands >= cut).length;

/**
 * Which class each player is, always the same one. `weights` says how many of each hundred players are of each; if it
 * has
 * several rows, there is one for whoever has fewer hands than each of `cuts`, and another one for the rest: those who
 * play
 * a lot may be of other classes, and they are in more hands. `move`, in logits, is how much each one changes what he
 * enters and what he folds (section 7 of the plan), or null.
 */
export class Casting {
  constructor(players, { rows, cuts = [], move = null }) {
    Object.assign(this, { players, rows, cuts, move });
    this.known = new Map();
  }

  of(player, seat) {
    const key = player < 0 ? -1 - seat : player, known = this.known.get(key);
    if (known) return known;
    const { players, rows, cuts, move } = this,
      random = dice(fnv(player < 0 ? `seat ${seat}` : `twin ${players.codeOf(player)}`));
    const hands = player < 0 ? 0 : players.handsOf(player, 0),
      row = rows[Math.min(rows.length - 1, bucketOf(cuts, hands))];
    let left = random() * row.reduce((a, b) => a + b, 0), kind = row.findLastIndex((share) => share > 0);
    for (let c = 0; c < row.length; c++) if ((left -= row[c]) < 0) { kind = c; break; }
    const one = { kind, enters: move ? move.enters * bell(random) : 0, folds: move ? move.folds * bell(random) : 0 };
    this.known.set(key, one);
    return one;
  }
}

/** Only what the twins need of a hand, and the counts. */
export const plainHand = ({ file, index, site, day, bigBlind, sb, names, stacks, blinds, dead, late, acts, board,
  shown }) => (
  { file, index, site, day, bigBlind, sb, names, stacks, blinds, dead, late, acts, board, shown }
);
/** The same hand to read it as if it came from the file. */
const asRead = (hand) => ({ ...hand, antes: hand.stacks.map(() => 0), skipped: null, winnings: null, finishing: null });

// --- The hands of a test, in a file ----------------------------------------------------------------------------------

/** Many hands in one piece, to put it after others in a file. */
export function pieceOf(hands) {
  const body = gzipSync(JSON.stringify(hands), { level: 4 }), head = Buffer.alloc(4);
  head.writeUInt32LE(body.length);
  return new Uint8Array(Buffer.concat([head, body]));
}
/** The hands of that file, in order and without having them all in memory. */
export function* handsIn(path) {
  const file = openSync(path, "r"), head = Buffer.alloc(4);
  try {
    while (readSync(file, head, 0, 4) === 4) {
      const body = Buffer.alloc(head.readUInt32LE());
      if (readSync(file, body, 0, body.length) < body.length) throw new Error("the hands of a test are cut");
      for (const hand of JSON.parse(gunzipSync(body).toString("utf8"))) yield asRead(hand);
    }
  } finally {
    closeSync(file);
  }
}

/**
 * Of each batch, the hands of each test: `sets` has `{ sites, from, to, least }`, with `least` as in `drawOf`, by days.
 */
class Gathering {
  constructor({ path, players, sets }) {
    this.zip = new Zip(path);
    this.players = Players.open(players);
    this.sets = sets;
  }

  go(batch) {
    const found = this.sets.map(() => []), twice = new Set(this.players.repeated[batch.number]);
    if (!this.players.isMain(batch.level)) return found.map(() => null);
    let place = 0;
    for (const [file, text] of textsOf(this.zip, batch,
      ({ name }, { message }) => { throw new Error(`${name}: ${message}`); })) {
      for (const hand of parseFile(text, { file: file.name })) {
        if (twice.has(place++) || !canCount(hand) || replay(hand).skipped !== null) continue;
        const draw = drawOf(hand);
        this.sets.forEach(({ sites, from = 0, to = Infinity, least }, k) => {
          if (sites.includes(hand.site) && hand.day >= from && hand.day <= to
            && draw < least) found[k].push(plainHand(hand));
        });
      }
    }
    return found.map((hands) => (hands.length > 0 ? { hands: hands.length, piece: pieceOf(hands) } : null));
  }
}

/**
 * Leaves the hands of each test in its file, `paths[k]`, in their order. Gives how many there are of each one.
 * `players` is what
 * `Players.share()` gives.
 */
export async function gather({ path, batches, players, sets, paths, threads, each = () => {} }) {
  const files = paths.map((name) => openSync(`${name}.new`, "w")), hands = sets.map(() => 0);
  let done = 0;
  try {
    await shareOut({
      worker: fileURLToPath(import.meta.url), data: { round: "gather", path, players, sets }, jobs: batches, threads,
      each(found) {
        found.forEach((some, k) => {
          if (some === null) return;
          writeSync(files[k], some.piece);
          hands[k] += some.hands;
        });
        each(++done, batches.length);
      },
    });
  } finally {
    files.forEach(closeSync);
  }
  paths.forEach((name) => renameSync(`${name}.new`, name));
  return hands;
}

// --- The game --------------------------------------------------------------------------------------------------------

const often = (x) => 1 / (1 + Math.exp(-x));
/** Somebody of a class who enters more hands than the rest of it, and folds more to a bet, by so much, in logits. */
export function movedClass({ table, sizes }, { enters, folds }, into = new Float64Array(table.length)) {
  if (enters === 0 && folds === 0) return { table, sizes };
  into.set(table);
  for (let cell = 0; cell < CELLS; cell++) {
    const at = cell * WHATS, was = table[at];
    if (!(was > 0 && was < 1)) continue;
    const now = often(Math.log(was / (1 - was)) + (cell < SITS_BEFORE * KINDS ? -enters : folds)),
      rest = (1 - now) / (1 - was);
    into[at] = now;
    for (let what = 1; what < WHATS; what++) into[at + what] *= rest;
  }
  return { table: into, sizes };
}

/** The real hands of a file, counted. */
export function realFacts(path, { players, tables, people = null }) {
  const counter = new Counter(players, { tables, people });
  for (const hand of handsIn(path)) counter.add(hand);
  return counter.result();
}

/**
 * The same hands played by twins, `times` times. `game` is `{ classes, rows, cuts, move }`: the classes, each one
 * `{ table, sizes }`, and who is of each (see `Casting`). Each time the cards are others, and the people the same.
 */
export function twinFacts(path, { players, tables, game, times = 1 }) {
  const casting = new Casting(players, game), room = Array.from({ length: 10 }, () => new Float64Array(CELLS * WHATS)),
    all = new Facts();
  for (let time = 0; time < times; time++) {
    const counter = new Counter(players, { tables });
    for (const hand of handsIn(path)) {
      const persons = hand.names.map((name, i) => {
        const one = casting.of(players.whoIs(hand, name), i);
        return movedClass(game.classes[one.kind], one, room[i]);
      });
      counter.add(play(hand, persons, dice(fnv(`${hand.file}#${hand.index}#${time}`))));
    }
    all.add(counter.result().parts());
  }
  return all;
}

/**
 * Several of those at once. Each job is `{ hands, game, times }`; without `game`, the real hands are counted. `players`
 * is
 * what `Players.share()` gives, and `tables`, `boardTables()`. Gives the `Facts` in the order of the jobs.
 */
export async function countAll({ jobs, players, tables, threads, each = () => {} }) {
  const found = [];
  await shareOut({
    worker: fileURLToPath(import.meta.url), data: { round: "twins", players, tables }, jobs, threads,
    each(parts) {
      found.push(new Facts().add(parts));
      each(found.length, jobs.length);
    },
  });
  return found;
}

if (!isMainThread && workerData?.round === "gather") {
  serve((data) => {
    const gathering = new Gathering(data);
    return (batch) => gathering.go(batch);
  });
}
if (!isMainThread && workerData?.round === "twins") {
  serve(({ players: shared, tables }) => {
    useBoards(tables);
    const players = Players.open(shared);
    return ({ hands, game = null, times = 1 }) => (
      game ? twinFacts(hands, { players, tables, game, times })
        : realFacts(hands, { players, tables, people: new People({ tables, numbers: NUMBERS.today }) })
    ).parts();
  });
}
