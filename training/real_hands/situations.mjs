// The second round: what real people do, and what the invented ones would have done in the same situations.
//
// Everything that people do is counted in all the hands (tally.mjs). The ten invented people take much longer, so they only
// answer in a sample of the main group, always the same one, and besides in every hand where somebody has to answer a small
// bet, because there are few of those. What they say in these other hands only counts for that bet: if it went to the rest
// too, there would be more small bets than there are.
import { fileURLToPath } from "node:url";
import { isMainThread, workerData } from "node:worker_threads";
import { gzipSync } from "node:zlib";
import { Answers } from "./bets.mjs";
import { NINE_TOGETHER, NUMBERS, People, ROWS, TEN } from "./people.mjs";
import { parseFile } from "./phh.mjs";
import { GROUPS, longer, Players } from "./players.mjs";
import { CALL, FOLD, RAISE } from "./replay.mjs";
import { isYes, numberOf, OF_WHAT_IS_DONE, Rows, SEVEN } from "./rivers.mjs";
import {
  BOXES, CELLS, cellOf, count, Counts, Grid, join, Ledger, LIKE_PEOPLE, LIKES, SMALLEST_BET, Tally, UP_TO_QUARTER, whomOf,
} from "./tally.mjs";
import { plain, serve, shareOut, textsOf, Zip } from "./zip.mjs";

/** In these sums `who` is first what was done, and after it what each of the twelve rows of `People` would do. */
export const DONE = 0, SAID = 1, WHO = SAID + ROWS;
/** What somebody would do less often than this, he would never do. */
const NEVER = 0.02;
/** The hands where somebody of the first groups plays are kept whole, to make measured people with. */
const KEPT_GROUPS = 4;

/** What is known of the sample, and of the small bets, in some batches of a site. */
export class Foreseen {
  constructor() {
    /** `folks`: 1 if the bot took him for people. What is done is, as always: 0, fold; 1, check or call; 2, bet or raise. */
    this.boxes = new Grid({ box: BOXES.length, folks: 2, group: GROUPS, who: WHO, did: 3 });
    /** How many decisions there are, to know if they are enough. */
    this.times = new Grid({ box: BOXES.length, folks: 2 });
    /** The same without groups, by the chips that he began the hand with: 0, up to 75 big blinds; 1, more. */
    this.stacks = new Grid({ deep: 2, box: BOXES.length, who: WHO, did: 3 });
    /** How many times each of the ten would never do what was done. */
    this.never = new Grid({ box: BOXES.length, person: TEN.length });
    /** What the nine would answer to the small bets, with the names of `Counts.small`. */
    this.small = new Grid({ cell: CELLS.length, bet: 2, who: 3, group: GROUPS, did: 3 });
    /**
     * What those who would get the small bet do before the other ones of the flop and the turn. `what`: 0, how many times; 1, what
     * they weigh; 2, the folds; 3, those that the nine would make there.
     */
    this.others = new Grid({ what: 4, group: GROUPS });
    /** The seven numbers of the last street, only what was done. `what`: 0, how many times; 1, what they weigh. */
    this.seven = new Grid({ folks: 2, number: SEVEN.length, yes: 2, what: 2 });
    /** How many hands the people have looked at, and in how many they could not. */
    this.hands = { sample: 0, small: 0, unasked: 0, kept: 0 };
  }

  #grids() {
    return [this.boxes, this.times, this.stacks, this.never, this.small, this.others, this.seven];
  }

  /** What there is inside, to send it to another thread or to write it down. */
  parts() {
    return { sums: this.#grids().map(({ numbers }) => numbers), hands: this.hands };
  }

  /** Adds what comes from another one. */
  add({ sums, hands }) {
    this.#grids().forEach((grid, k) => grid.merge(sums[k]));
    join(this.hands, hands);
    return this;
  }
}

/** A number from 0 to 999 for each hand, that is always the same: the FNV-1a, of 32 bits, of "file#number". */
export function drawOf({ file, index }) {
  let hash = 2166136261;
  for (const letter of Buffer.from(`${file}#${index}`)) hash = Math.imul(hash ^ letter, 16777619);
  return (hash >>> 0) % 1000;
}

/** All these files could be read in the first round. If one cannot be read now, what comes out would not be what was checked. */
function lost({ name }, { message }) {
  throw new Error(`${plain(name)} se leía en la primera vuelta y ahora no (${plain(message)}). El zip ha cambiado o el disco falla. `
    + "Cuando esté bien, la misma orden sigue desde donde iba.");
}

/** A hand without names: each player is the number that stands for his. */
const nameless = ({ site, day, bigBlind, sb, stacks, blinds, dead, late, acts, board, shown }, level, who) => (
  { site, level, day, bigBlind, sb, who, stacks, blinds, dead, late, acts, board, shown }
);

/** What a thread does with each batch. `least`: the hands whose number is lower than this one are in the sample. */
class SecondRound {
  constructor({ path, players, tables, least, people }) {
    this.zip = new Zip(path);
    this.players = Players.open(players);
    this.people = new People({ tables, numbers: NUMBERS[people] });
    this.least = least;
    /** The first hand where the people could not answer because the program fails, and how. */
    this.failed = null;
  }

  go(batch) {
    this.tally = new Tally(this.players, batch);
    this.foreseen = new Foreseen();
    this.rows = new Rows();
    this.bets = new Answers();
    this.likes = new Float64Array(LIKES * 256);
    const kept = [];
    for (const [file, text] of textsOf(this.zip, batch, lost)) {
      for (const hand of parseFile(text, { file: file.name })) {
        const seen = this.tally.add(hand);
        if (seen === null || !seen.main) continue;
        if (seen.seats.some((seat) => seat !== null && seat.group < KEPT_GROUPS)) {
          const codes = seen.seats.map((seat) => seat && this.players.codeOf(seat.player));
          kept.push(`${JSON.stringify(nameless(hand, batch.level, codes))}\n`);
        }
        this.#ask(hand, seen);
      }
    }
    const counts = this.tally.result(), size = LIKES * counts.players.length;
    this.foreseen.hands.kept = kept.length;
    return {
      counts: { ...counts, likes: longer(this.likes, size).slice(0, size) }, foreseen: this.foreseen.parts(), rows: this.rows.result(),
      bets: this.bets.result(), kept: new Uint8Array(kept.length > 0 ? gzipSync(kept.join("")) : 0), failed: this.failed,
    };
  }

  /** What the ten would have done in this hand, if it is one of those that they look at. */
  #ask(hand, seen) {
    const { hands, small } = this.foreseen, { again: { decisions }, seats, boxes, cells } = seen, chosen = drawOf(hand) < this.least;
    // The answers to a small bet: those to the smallest one, and those to any of up to a quarter of the pot.
    const quarters = decisions.map(({ street, raises, x, first }, k) => (
      boxes[k] >= 0 && raises === 1 && street > 0 && x <= 0.25 ? cellOf(street, first) : -1
    ));
    const some = cells.some((cell) => cell >= 0) || quarters.some((cell) => cell >= 0);
    if (!chosen && !some) return;
    const said = this.#follow(hand);
    if (said === null) return count(hands, "unasked");
    if (chosen) {
      hands.sample++;
      this.#decisions(seen, said);
      this.#lastStreet(hand, seen, said);
    }
    if (!some) return;
    hands.small++;
    decisions.forEach(({ who, did: done, first, leads }, k) => {
      if (cells[k] >= 0 && seats[who].both) {
        const nine = 3 * (ROWS * k + NINE_TOGETHER), folds = said.q[nine + FOLD], raises = said.q[nine + RAISE];
        this.bets.add({
          site: hand.site, cell: cells[k], bettor: seats[first.who]?.player ?? -1, seat: seats[who], did: done, folds, raises, leads,
        });
      }
      for (const [bet, cell] of [[SMALLEST_BET, cells[k]], [UP_TO_QUARTER, quarters[k]]]) {
        if (cell < 0) continue;
        const { group, weight } = seats[who], whom = whomOf(seats[who]), from = 3 * (ROWS * k + NINE_TOGETHER);
        for (let did = 0; did < 3; did++) small.add(weight * said.q[from + did], cell, bet, whom, group, did);
      }
    });
  }

  /** What the people say of a hand. If the program fails with one, the others go on: it is counted, and the first one is told. */
  #follow(hand) {
    try {
      return this.people.follow(hand);
    } catch ({ message }) {
      this.failed ??= `${hand.file}, mano ${hand.index}: ${message}`;
      return null;
    }
  }

  /** What was done in each decision that counts, next to what each one would have done. */
  #decisions({ again: { decisions }, seats, boxes, cells }, { q, like }) {
    const { foreseen } = this, looked = new Set();
    decisions.forEach(({ who, did, street, toCall }, k) => {
      const box = boxes[k], seat = seats[who];
      if (box < 0) return;
      const { place, group, weight, deep, read } = seat, folks = read === LIKE_PEOPLE ? 1 : 0;
      foreseen.times.add(1, box, folks);
      if (seat.both && (street === 1 || street === 2) && toCall > 0 && cells[k] < 0) {
        const folds = q[3 * (ROWS * k + NINE_TOGETHER) + FOLD];
        [1, weight, did === FOLD ? weight : 0, weight * folds].forEach((much, what) => foreseen.others.add(much, what, group));
      }
      for (const [grid, at] of [[foreseen.boxes, [box, folks, group]], [foreseen.stacks, [deep, box]]]) {
        const { numbers } = grid, from = 3 * WHO * grid.placeOf(at);
        numbers[from + did] += weight;
        for (let i = 0; i < 3 * ROWS; i++) numbers[from + 3 + i] += weight * q[3 * ROWS * k + i];
      }
      if (LIKES * (place + 1) > this.likes.length) this.likes = longer(this.likes, 2 * LIKES * (place + 1));
      for (let p = 0; p < TEN.length; p++) {
        if (q[3 * (ROWS * k + p) + did] < NEVER) foreseen.never.add(1, box, p);
        this.likes[LIKES * place + p] += Math.log(like[ROWS * k + p]);
      }
      if (!looked.has(place)) this.likes[LIKES * place + TEN.length]++;
      looked.add(place);
    });
  }

  /** The last street, if there are exactly two when it begins: a row for each one who decides something and looks like people. */
  #lastStreet({ site, shown }, { again: { decisions, showdown, winners }, seats, boxes }, said) {
    const from = decisions.findIndex(({ street }) => street === 3), { seven } = this.foreseen;
    if (from < 0 || decisions[from].alive.length !== 2) return;
    for (const who of decisions[from].alive) {
      const seat = seats[who], mine = [];
      for (let k = from; k < decisions.length; k++) if (decisions[k].who === who && boxes[k] >= 0) mine.push(k);
      if (mine.length === 0) continue;
      const folks = seat.read === LIKE_PEOPLE ? 1 : 0, cards = showdown && shown[who] !== null;
      const kind = cards ? endOf(decisions, mine.at(-1), said) : -1;
      const end = showdown && (folks === 1 || kind >= 0) ? this.people.atShowdown(who) : null;
      // Whose cards are not seen lost to those that are, unless nobody knows who won.
      if (end !== null && !cards && winners === null) end.ln.fill(0);
      const say = (number, yes) => {
        seven.add(1, folks, number, yes ? 1 : 0, 0);
        seven.add(seat.weight, folks, number, yes ? 1 : 0, 1);
      };
      for (const k of mine) if (numberOf(boxes[k]) >= 0) say(numberOf(boxes[k]), isYes(numberOf(boxes[k]), decisions[k].did));
      if (kind === 0 || kind === 1) say(OF_WHAT_IS_DONE + kind, end.group === 0);
      if (folks === 1) this.rows.add({ site, seat, mine, said, end, shown: kind });
    }
  }
}

/**
 * How somebody got to show his cards, by his last decision on the last street: 0 or 1, he made the first bet, small or big,
 * and was called; 2 or 3, he called it; -1, in any other way.
 */
function endOf(decisions, k, { big }) {
  const { did, toCall, raises, x } = decisions[k], next = decisions[k + 1];
  if (did === RAISE && toCall === 0 && raises === 0 && next?.did === CALL) return big[k];
  if (did === CALL && toCall > 0 && raises === 1 && next === undefined) return x < 0.9 ? 2 : 3;
  return -1;
}

/** Everything that the second round leaves, except for what goes straight to the disk. The batches have to come in order. */
export class Sums {
  constructor({ folders = [], sites = [], ledger } = {}) {
    /** The counts of each folder, by its site and level; and what is foreseen in each site. */
    this.folders = new Map(folders.map(([folder, { site, level, parts }]) => [folder, { site, level, counts: new Counts().add(parts) }]));
    this.sites = new Map(sites.map(([site, parts]) => [site, new Foreseen().add(parts)]));
    this.ledger = new Ledger(ledger);
  }

  add({ counts, foreseen }, batch) {
    const { folder, site, level } = batch;
    if (!this.folders.has(folder)) this.folders.set(folder, { site, level, counts: new Counts() });
    if (!this.sites.has(site)) this.sites.set(site, new Foreseen());
    this.folders.get(folder).counts.add(counts);
    this.sites.get(site).add(foreseen);
    this.ledger.add(counts, batch);
  }

  /** What there is inside, to write it down: `new Sums(parts)` is the same. */
  parts() {
    return {
      folders: [...this.folders].map(([folder, { site, level, counts }]) => [folder, { site, level, parts: counts.parts() }]),
      sites: [...this.sites].map(([site, foreseen]) => [site, foreseen.parts()]), ledger: this.ledger.parts(),
    };
  }

  /** The counts of some folders together. */
  countsOf(where = () => true) {
    const all = new Counts();
    for (const { site, level, counts } of this.folders.values()) if (where({ site, level })) all.add(counts.parts());
    return all;
  }

  /** What is foreseen in some sites together. */
  foreseenIn(sites = [...this.sites.keys()]) {
    const all = new Foreseen();
    for (const site of sites) if (this.sites.has(site)) all.add(this.sites.get(site).parts());
    return all;
  }
}

/**
 * The second round over the batches from `next` on. `players` is what `Players.share()` gives, and `tables`, what
 * `boardTables()` does. `people` are some of `NUMBERS`. `each` gets the results in the order of the batches:
 * `{ counts, foreseen, rows, bets, kept, failed }`.
 */
export function secondRound({ path, batches, next = 0, threads, players, tables, least, people = "today", each }) {
  const data = { round: "situations", path, players, tables, least, people };
  return shareOut({ worker: fileURLToPath(import.meta.url), data, jobs: batches.slice(next), threads, each });
}

if (!isMainThread && workerData?.round === "situations") {
  serve((data) => {
    const round = new SecondRound(data);
    return (batch) => round.go(batch);
  });
}
