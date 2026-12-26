// The people of people.py in the same situations as somebody real. In each decision of a hand each one says what it
// would have done, over all the cards that it could have, and how likely it makes what was done. The more likely some
// cards make it, the more they weigh in the next decisions of that player.
//
//   const people = new People();
//   const seen = people.follow(hand);      // everything about each of hand.acts
//   const end = people.atShowdown(player); // and about the cards of a player, if there was a showdown
//
// These people play tournaments. What there is not at a cash table:
// - Prizes: none of them looks at them.
// - The one who pushes when it has the most chips goes by those that each one has on the table when the hand begins.
// - "cambia" turns wild after 25 hands. Of somebody real nobody knows which was the first one, so its place is taken by
//   "loca", who is wild from the start; the first half of "cambia" is the normal player.
import { DRAW, OWN, NOBODY, PAIRS, RANK, WORTH, boardTables, lookUpBoard, pairOf, valuesOf } from "./boards.mjs";
import { ALL_IN, CALL, FOLD, HALF, HALF_MORE, MOST_OF_IT, POT, SMALLEST, looksOf, optionsOf, sizeOf } from "./look.mjs";

/**
 * All the numbers of the rules, by what they are compared with: those of
 * training/pokerlab_training/selfplay/people.py at 73901f3. The plan was written with them, and so were the hands that
 * go with the program. With -1, null or infinity, a rule that they did not have yet is about nobody.
 */
const FIRST = {
  worth: { // of a starting hand, from 0 to 1,020
    enters: 410, raises: 480, again: 610, answers: 430, shortPushes: 496, dearPushes: 543,
    callerEnters: 450, callerAnswers: 496, callerGoesOn: 610,
    wildRaises: 394, wildRaisesAgain: 496, wildAnswers: 425, wildPushes: 543,
  },
  rank: { // the starting hands that it beats, in 255 parts
    leaderRaises: 103, leaderRaisesAgain: 142, trapPushes: 142, trapEnters: 131, trapAnswers: 142, trapGoesOn: 155,
  },
  beats: { // the share of all the hands that it beats on a board
    strong: 0.85, leading: 0.6, following: 0.65, best: 0.9, good: 0.75, worst: 0.4,
    wild: 0.5, keeper: 0.7, leader: 0.55, trapWaits: 0.7, trapRaises: 0.8, trapCalls: 0.5,
  },
  stack: { short: 10, caller: 12, trapShort: 8, wildShort: -1 }, // in big blinds
  bet: { big: 0.9, trapCalls: 0.75 + 0.02, cheap: -1, cheapForRaiser: -1 }, // in pots; the last two, in what there is after calling
  share: { dear: 0.35 * 255, half: Infinity, leader: 64 }, // of its chips and of all the chips, in 255 parts
  often: {
    folds: [0, 0.1, 0.25, 0.35], givesUp: [0, 0.7, 0.7, 0.7], givesUpToBig: null, leading: 0.35, following: 0.12,
    bluffs: 0.8, neverBluffs: 0, wildBluffs: 0.6, wildFolds: 0.5, leaderBluffs: 0.5, seldomFolds: 1 / 3,
  },
  wildStays: null, // if what it has put in is at least one of so many parts of what it has left
};
/** Those of people.py today, that the bot is measured with and that it copies. */
const TODAY = {
  ...FIRST,
  worth: { ...FIRST.worth, callerEnters: FIRST.worth.enters, callerAnswers: FIRST.worth.answers },
  stack: { ...FIRST.stack, wildShort: 10 },
  bet: { ...FIRST.bet, cheap: 0.12, cheapForRaiser: 0.25 },
  share: { ...FIRST.share, half: 0.5 * 255 },
  often: { ...FIRST.often, givesUp: [0, 0.62, 0.78, 0.9], givesUpToBig: [0, 0.8, 0.92, 0.98] },
  wildStays: 2,
};
export const NUMBERS = { "73901f3": FIRST, today: TODAY };

// --- The rules, in the order and with the names of people.py ---------------------------------------------------

const FLOP = 1, RIVER = 3;

/**
 * What somebody does in a decision with some cards (`worth`, `rank`, `beats`, `own` and `draw`). The first rule about
 * it counts, and what one does only now and then leaves the rest of the time to the next ones.
 */
class Rules {
  constructor(look, cards, numbers) {
    this.look = look;
    this.cards = cards;
    this.numbers = numbers;
    this.left = 1;
    this.chances = new Float64Array(10);
  }
  when(where, action, often = 1) {
    if (!where) return;
    const { look } = this, play = action >= SMALLEST ? look.size(action) : action === FOLD && look.canFold ? FOLD : CALL;
    const share = this.left * often;
    this.chances[play] += share;
    this.left -= share;
  }
}

/** Nobody folds what costs next to nothing. */
function foldsBeforeTheFlop(rules, where) {
  const { look, numbers: { bet } } = rules;
  rules.when(where && (look.price <= bet.cheap || (look.raised && look.price <= bet.cheapForRaiser)), CALL);
  rules.when(where, FOLD);
}

function betsBeforeTheFlop(rules) {
  const { look, cards: { worth }, numbers: { worth: W, stack, share } } = rules;
  const start = look.street === 0, unraised = look.raises === 0, short = look.stack <= stack.short, dear = look.callShare >= share.dear;
  rules.when(start && short && unraised && worth >= W.shortPushes, ALL_IN);
  foldsBeforeTheFlop(rules, start && short && unraised);
  rules.when(start && !unraised && dear && worth >= W.dearPushes, ALL_IN);
  foldsBeforeTheFlop(rules, start && !unraised && dear);
  rules.when(start && unraised && worth >= W.raises, MOST_OF_IT);
  rules.when(start && unraised && worth >= W.enters, CALL);
  rules.when(start && look.raises === 1 && worth >= W.again, POT);
  rules.when(start && look.raises === 1 && worth >= W.answers, CALL);
  rules.when(start && worth >= W.again, CALL);
  foldsBeforeTheFlop(rules, start);
}

function betsFirst(rules) {
  const { look, cards: { beats }, numbers: { beats: B, often } } = rules, free = look.street >= FLOP && look.free;
  rules.when(free && look.leads && beats >= B.leading, HALF);
  rules.when(free && look.leads, HALF, often.leading);
  rules.when(free && beats >= B.following, HALF);
  rules.when(free && !look.leads, HALF, often.following);
  rules.when(free, CALL);
}

/** `folds` makes it fold more or less often than a normal player; but with nothing, big bets are the same for both. */
function answersBets(rules, folds = 1) {
  const { look, cards: { beats, own, draw }, numbers: { beats: B, bet, share, often } } = rules, faced = look.street >= FLOP && !look.free;
  rules.when(faced && beats >= B.strong && !look.raised && look.raises === 1, POT);
  rules.when(faced && beats >= B.strong, CALL);
  const doubt = often.folds[look.street] * (look.bet >= bet.big ? 2 : 1) * folds;
  rules.when(faced && own, CALL, 1 - doubt);
  rules.when(faced && own, FOLD);
  rules.when(faced && draw && look.street < RIVER, CALL);
  const big = often.givesUpToBig !== null && (look.bet >= bet.big || look.callShare >= share.half);
  rules.when(faced, CALL, 1 - (big ? often.givesUpToBig[look.street] : often.givesUp[look.street] * folds));
}

function normal(rules) {
  betsBeforeTheFlop(rules);
  betsFirst(rules);
  answersBets(rules);
}

/** Folds whatever is neither a pair nor a draw, and does not bluff if it did not lead. */
function givesUp(rules) {
  const { look, cards: { beats, own, draw }, numbers: { beats: B } } = rules, later = look.street >= FLOP;
  rules.when(later && !look.free && !own && !(draw && look.street < RIVER) && beats < B.strong, FOLD);
  rules.when(later && look.free && !look.leads && beats < B.following, CALL);
  normal(rules);
}

function onlyCalls(rules) {
  const { look, cards: { worth }, numbers: { worth: W, stack } } = rules, start = look.street === 0 && look.stack > stack.caller;
  rules.when(start && look.raises === 0 && worth >= W.callerEnters, CALL);
  rules.when(start && look.raises === 1 && worth >= W.callerAnswers, CALL);
  rules.when(start && look.raises >= 2 && worth >= W.callerGoesOn, CALL);
  foldsBeforeTheFlop(rules, start);
  normal(rules);
}

function bigOnTheRiver(rules, bluffs) {
  const { look, cards: { beats }, numbers: { beats: B } } = rules, last = look.street === RIVER && look.free;
  rules.when(last && beats >= B.best, HALF_MORE);
  rules.when(last && beats >= B.good, HALF);
  rules.when(last && beats < B.worst, HALF_MORE, bluffs);
  rules.when(last, CALL);
  normal(rules);
}

/** A normal player and, from some hand on, a wild one. */
function changes(rules, wild = rules.look.wild === true) {
  const { look, cards: { worth, beats }, numbers: { worth: W, beats: B, stack, often, wildStays } } = rules, start = wild && look.street === 0;
  rules.when(start && look.stack <= stack.wildShort && worth >= W.wildRaises, ALL_IN);
  rules.when(start && look.raises === 0 && worth >= W.wildRaises, POT);
  rules.when(start && look.raises === 1 && worth >= W.wildRaisesAgain, POT);
  rules.when(start && look.raises === 1 && worth >= W.wildAnswers, CALL);
  rules.when(start && look.raises >= 2 && worth >= W.wildPushes, ALL_IN);
  rules.when(start && look.raises >= 2 && wildStays !== null && wildStays * look.put >= look.stack, CALL);
  foldsBeforeTheFlop(rules, start);
  const later = wild && look.street >= FLOP, free = later && look.free;
  rules.when(free && beats >= B.wild, POT);
  rules.when(free, POT, often.wildBluffs);
  rules.when(free, CALL);
  if (later) { // the rest is an answer to a bet, up to the end: half as many folds
    answersBets(rules, often.wildFolds);
    rules.when(true, FOLD);
  }
  normal(rules);
}

function keepsItsPair(rules) {
  const { look, cards: { beats, own }, numbers: { beats: B } } = rules, later = look.street >= FLOP;
  rules.when(later && !look.free && own && beats >= B.strong && !look.raised && look.raises === 1, POT);
  rules.when(later && !look.free && own, CALL);
  rules.when(later && look.free && beats >= B.keeper, HALF);
  rules.when(later && look.free, CALL);
  normal(rules);
}

/** A normal player who pushes everybody around when it has the most chips. */
function leadsAndPushes(rules) {
  const { look, cards: { rank, beats }, numbers: { rank: R, beats: B, share, often } } = rules, first = look.most && look.chipShare >= share.leader;
  const start = first && look.street === 0, free = first && look.street >= FLOP && look.free;
  rules.when(start && look.raises === 0 && rank >= R.leaderRaises, MOST_OF_IT);
  rules.when(start && look.raises === 1 && rank >= R.leaderRaisesAgain, POT);
  rules.when(free && look.street < RIVER, MOST_OF_IT);
  rules.when(free && beats >= B.leader, MOST_OF_IT);
  rules.when(free, MOST_OF_IT, often.leaderBluffs);
  rules.when(free, CALL);
  normal(rules);
}

/** Never raises before the flop, unless it is short and goes all in, waits on it with a good hand and raises later. */
function traps(rules) {
  const { look, cards: { rank, beats, draw }, numbers: { rank: R, beats: B, stack, bet } } = rules;
  const start = look.street === 0, short = look.stack <= stack.trapShort, later = look.street > FLOP;
  rules.when(start && short && rank >= R.trapPushes, ALL_IN);
  foldsBeforeTheFlop(rules, start && short);
  rules.when(start && look.raises === 0 && rank >= R.trapEnters, CALL);
  rules.when(start && look.raises === 1 && rank >= R.trapAnswers, CALL);
  rules.when(start && look.raises >= 2 && rank >= R.trapGoesOn, CALL);
  foldsBeforeTheFlop(rules, start);
  rules.when(look.street === FLOP && beats >= B.trapWaits, CALL);
  rules.when(later && beats >= B.trapRaises && look.raises < 2, POT);
  rules.when(later && beats >= B.trapRaises, CALL);
  rules.when(look.free, CALL);
  rules.when(beats >= B.trapCalls && look.bet <= bet.trapCalls, CALL);
  rules.when(draw && look.street < RIVER, CALL);
  rules.when(look.street >= FLOP, FOLD);
}

/** The nine of people.py, by its names, and the two that are only here. */
export const PEOPLE = {
  "normal": normal,
  "se rinde": givesUp,
  "solo paga": onlyCalls,
  "farolero": (rules) => bigOnTheRiver(rules, rules.numbers.often.bluffs),
  "farolero sin faroles": (rules) => bigOnTheRiver(rules, rules.numbers.often.neverBluffs),
  "cambia": changes, // wild only if the look says `wild: true`
  "no suelta una pareja": keepsItsPair,
  "líder que aprieta": leadsAndPushes,
  "tramposo": traps,
  "loca": (rules) => changes(rules, true), // the second half of "cambia", from the first hand
  "casi no se retira": (rules) => {
    betsBeforeTheFlop(rules);
    betsFirst(rules);
    answersBets(rules, rules.numbers.often.seldomFolds);
  },
};
/** Those who are compared with somebody real, in this order. */
export const TEN = ["normal", "se rinde", "solo paga", "farolero", "farolero sin faroles", "loca", "no suelta una pareja", "líder que aprieta", "tramposo", "casi no se retira"];
/** The nine that the bot is measured with, and the four whose last round it copies. */
export const NINE = [0, 1, 2, 3, 4, 5, 6, 7, 8], FOUR = [0, 5, 9, 8];
/** The rows of all the results: the ten, the four together and the nine together. */
export const ROWS = 12, FOUR_TOGETHER = 10, NINE_TOGETHER = 11;

/** How often somebody does each of the ten actions of the bot, if `look` comes with `size`. For a single hand of cards. */
export function chancesOf(person, look, cards, numbers = TODAY) {
  const rules = new Rules(look, cards, numbers);
  person(rules);
  rules.when(true, FOLD); // whatever no rule is about is folded, or checked if that is free
  return rules.chances;
}
/** The same look, with the sizes that the bot could bet there. */
export function withSizes(look) {
  const options = optionsOf(look);
  return { ...look, options, size: (wanted) => sizeOf(options, wanted) };
}

// --- What they would have done in a real hand ------------------------------------------------------------------

const SLIP = 0.1; // how often anybody does any of the legal things without thinking
const isBig = (bet, pot) => 10 * bet >= 9 * pot; // 0.9 pots or more, in whole cents
const N = TEN.length, SEATS = 10, KINDS = 64; // room for the kinds of hands
const sorted = (numbers) => [...new Set(Object.values(numbers))].sort((a, b) => a - b);
const over = (cuts, value) => cuts.filter((cut) => value >= cut).length;
/** The strength groups of the hands that are shown: less than half of the others, less than 0.75, less than 0.9, or more. */
const GROUPS = [0.5, 0.75, 0.9];
const GROUP = Uint8Array.from({ length: 256 }, (_, byte) => over(GROUPS, byte / 255));

/** The place of a decision among the 40 of the plan: the street, what was bet, who led and how many are left. */
export function boxOf({ street, raises, owes, pot, leads, others }) {
  const many = others > 1 ? 1 : 0, before = pot - owes; // what there was before what has to be called
  if (street === 0) return owes === 0 ? 3 : Math.min(raises, 2);
  if (owes === 0) return 4 * street + (leads ? 0 : 2) + many;
  const size = raises > 1 ? 3 : owes * 100 <= before * 36 ? 0 : owes * 10 < before * 9 ? 1 : 2;
  return 8 + 8 * street + 2 * size + many;
}

export class People {
  /**
   * `tables` are those of `boardTables`, to share them among threads. The first time that a flop comes out it takes
   * some hundredths of a second, so the first thousands of hands are slow.
   */
  constructor({ tables = boardTables(), numbers = TODAY } = {}) {
    this.tables = tables;
    this.numbers = numbers;
    // The rules only look at whether a hand passes some limits. All those that pass the same ones are of one kind, and
    // are answered at once. `hands` has one of each kind: before the flop, and after it.
    const worth = sorted(numbers.worth), rank = sorted(numbers.rank), beats = sorted(numbers.beats), kinds = new Map();
    this.hands = [[], []];
    this.kindOf = Uint8Array.from({ length: 256 }, (_, byte) => 4 * over(beats, byte / 255));
    for (const least of [0, ...beats]) for (let mark = 0; mark < 4; mark++) this.hands[1].push({ worth: 0, rank: 0, beats: least, own: (mark & OWN) > 0, draw: (mark & DRAW) > 0 });
    // Two cards that have been of the same kinds on all the streets weigh the same for everybody. They make a group: on
    // each street, `group` is that of each two cards, and `of[s]` and `count`, the kind of each group on the street `s`
    // and how many it has. On a flop there are about a hundred groups instead of 1,326 hands.
    this.boards = Array.from({ length: 4 }, () => ({
      known: false, beats: new Uint8Array(PAIRS), marks: new Uint8Array(PAIRS), group: new Uint16Array(PAIRS),
      groups: 0, count: new Float64Array(PAIRS), of: Array.from({ length: 4 }, () => new Uint8Array(PAIRS)),
    }));
    this.place = new Int16Array(PAIRS * KINDS).fill(-1);
    const [first] = this.boards;
    for (let q = 0; q < PAIRS; q++) {
      const passes = over(worth, WORTH[q]) * 100 + over(rank, RANK[q]);
      if (!kinds.has(passes)) {
        kinds.set(passes, first.groups);
        first.of[0][first.groups] = first.groups++;
        this.hands[0].push({ worth: WORTH[q], rank: RANK[q], beats: 0, own: false, draw: false });
      }
      first.group[q] = kinds.get(passes);
      first.count[first.group[q]]++;
    }
    first.known = true;
    if (Math.max(...this.hands.map((list) => list.length)) > KINDS) throw new Error("too many kinds of hands");
    this.answers = new Map();
    // Of each player: how much each kind of hand weighed when the street began, and by how much that has been
    // multiplied on each street. The whole weight of two cards is the product of those of its kinds.
    this.start = new Float64Array(SEATS * N * KINDS);
    this.times = new Float64Array(SEATS * 4 * N * KINDS);
    this.acted = new Uint8Array(SEATS * 4);
    this.whole = new Float64Array(SEATS * N); // how likely each one makes all that the player has done
    this.last = new Float64Array(SEATS * N); // the same, only on the last street
    this.weight = new Float64Array(PAIRS);
    this.values = new Int32Array(PAIRS);
    this.hand = null;
    this.#room(64);
  }

  #room(size) {
    const bytes = () => new Uint8Array(size), rows = (each) => new Float64Array(size * each);
    this.seen = { n: 0, looks: null, box: bytes(), did: bytes(), first: bytes(), big: bytes(), q: rows(ROWS * 3), like: rows(ROWS), bigPart: rows(ROWS) };
  }

  /** What each of the ten answers in a situation with each kind of hand. It is worked out once for all the alike ones. */
  #answersTo(look) {
    const { stack, bet, share, wildStays } = this.numbers, first = look.street === RIVER && look.current === 0;
    let key = look.street + 4 * look.raises + 16 * look.free + 32 * look.canFold + 64 * look.canRaise + 128 * (look.most && look.chipShare >= share.leader);
    // Only what matters on that street, so that there are few different ones.
    if (look.street === 0) {
      key += 256 * (look.callShare >= share.dear) + 512 * (look.stack > stack.short) + 1024 * (look.stack > stack.caller) + 2048 * (look.stack > stack.trapShort);
      key += 2 ** 17 * (look.price <= bet.cheap || (look.raised && look.price <= bet.cheapForRaiser)) + 2 ** 18 * (look.stack > stack.wildShort);
      key += 2 ** 19 * (wildStays !== null && wildStays * look.put >= look.stack);
    } else if (look.free) key += 256 * look.leads;
    else key += 256 * look.raised + 512 * (look.bet >= bet.big) + 1024 * (look.bet <= bet.trapCalls) + 2048 * (look.callShare >= share.half);
    let large = null;
    if (first && look.canRaise) { // of each size, if it is a big bet
      const options = optionsOf(look);
      large = [HALF, MOST_OF_IT, POT, HALF_MORE, ALL_IN].map((wanted) => isBig(options[sizeOf(options, wanted)], look.whole));
      large.forEach((yes, i) => { key += yes * 2 ** (12 + i); });
    }
    const known = this.answers.get(key);
    if (known) return known;

    const hands = this.hands[look.street === 0 ? 0 : 1], n = hands.length, legal = 1 + look.canFold + look.canRaise, rows = () => new Float64Array(N * KINDS);
    const table = { n, folds: rows(), calls: rows(), raises: rows(), big: rows(), gain: [rows(), rows(), rows(), rows()] };
    // The rules ask for a size: here it only matters whether it is big, so all the others are taken as half a pot.
    const at = [HALF, MOST_OF_IT, POT, HALF_MORE, ALL_IN], sizes = { ...look, size: (wanted) => (!look.canRaise ? CALL : large?.[at.indexOf(wanted)] ? POT : HALF) };
    TEN.forEach((name, k) => hands.forEach((cards, h) => {
      const p = chancesOf(PEOPLE[name], sizes, cards, this.numbers), i = k * KINDS + h, raises = p[HALF] + p[POT];
      table.folds[i] = p[FOLD];
      table.calls[i] = p[CALL];
      table.raises[i] = raises;
      table.big[i] = p[POT];
      const part = raises > 0 ? p[POT] / raises : 0.5, slip = (chance, of) => (1 - SLIP) * chance + SLIP / of;
      table.gain[0][i] = slip(p[FOLD], legal);
      table.gain[1][i] = slip(p[CALL], legal);
      table.gain[2][i] = slip(raises, legal) * (first ? slip(1 - part, 2) : 1);
      table.gain[3][i] = slip(raises, legal) * (first ? slip(part, 2) : 1);
    }));
    this.answers.set(key, table);
    return table;
  }

  /** The board of a street, with what each two cards are on it and their groups. */
  #board(street) {
    const board = this.boards[street];
    if (board.known) return board;
    const before = this.#board(street - 1), { beats, marks, group, of, count } = board, { place, kindOf } = this;
    lookUpBoard(this.tables, this.hand.board.slice(0, street + 2), beats, marks);
    let n = 0;
    for (let q = 0; q < PAIRS; q++) {
      if (marks[q] === NOBODY) continue;
      const kind = kindOf[beats[q]] + marks[q], was = before.group[q], key = was * KINDS + kind;
      if (place[key] < 0) {
        place[key] = n;
        for (let s = 0; s < street; s++) of[s][n] = before.of[s][was];
        of[street][n] = kind;
        count[n++] = 0;
      }
      group[q] = place[key];
      count[group[q]]++;
    }
    for (let q = 0; q < PAIRS; q++) if (marks[q] !== NOBODY) place[before.group[q] * KINDS + of[street][group[q]]] = -1;
    board.groups = n;
    board.known = true;
    return board;
  }

  /** In `weight`, what a person makes of each group of a board after all that the player did before a street. */
  #weigh({ groups, of }, player, person, street) {
    const { weight, times, acted } = this;
    weight.fill(1, 0, groups);
    for (let s = 0; s < street; s++) {
      if (!acted[player * 4 + s]) continue;
      const kinds = of[s], at = ((player * 4 + s) * N + person) * KINDS;
      for (let g = 0; g < groups; g++) weight[g] *= times[at + kinds[g]];
    }
  }

  /** The first decision of a player on a street: the weight of each kind of hand, without those that touch the board. */
  #begin(player, street) {
    const board = this.#board(street), { groups, count } = board, kinds = board.of[street], { start, times, weight } = this;
    for (let k = 0; k < N; k++) {
      const at = (player * N + k) * KINDS, to = ((player * 4 + street) * N + k) * KINDS;
      this.#weigh(board, player, k, street);
      start.fill(0, at, at + KINDS);
      times.fill(1, to, to + KINDS);
      for (let g = 0; g < groups; g++) start[at + kinds[g]] += count[g] * weight[g];
    }
    this.acted[player * 4 + street] = 1;
  }

  /**
   * What each one would have done in each decision of a hand, or null if it cannot be: it was skipped, there are more
   * than ten players or it does not say everybody's chips. The answer is used again for the next hand. Of each
   * decision `i` of `hand.acts`:
   * - `looks[i]`, the situation (look.mjs), and `box[i]`, its place among the 40 of the plan;
   * - `did[i]`, what was really done: 0, fold; 1, check or call; 2, bet or raise;
   * - `first[i]`, if nobody had bet yet on the last street; then, `big[i]` says if it was bet, and 0.9 pots or more;
   * and for each row `r` of the twelve:
   * - `q[(12 * i + r) * 3 + j]`, how often it would do each of those three things;
   * - `like[12 * i + r]`, how likely it makes what was done, with a tenth of slips and, if `first[i]` and it bet, with
   *   the size. It is what multiplies the weight of that person;
   * - `bigPart[12 * i + r]`, if `first[i]`: how often it would bet 0.9 pots or more.
   */
  follow(hand) {
    const looks = hand.skipped || hand.stacks.length > SEATS ? null : looksOf(hand), n = hand.acts?.length ?? 0;
    this.hand = looks ? hand : null;
    if (!looks) return null;
    if (n > this.seen.box.length) this.#room(2 * n);
    const { seen, acted, start, times, whole, last } = this, { q, like, bigPart } = seen;
    seen.n = n;
    seen.looks = looks;
    acted.fill(0);
    whole.fill(1);
    last.fill(1);
    for (let street = 1; street < 4; street++) this.boards[street].known = false;

    for (let i = 0; i < n; i++) {
      const look = looks[i], { who, kind } = hand.acts[i], { street } = look;
      const did = kind === "fold" ? 0 : kind === "bet" || kind === "raise" ? 2 : 1, first = street === RIVER && look.current === 0;
      const big = first && did === 2 && isBig(Math.round(hand.acts[i].adds * hand.bigBlind * 100), look.whole);
      seen.box[i] = boxOf(look);
      seen.did[i] = did;
      seen.first[i] = first;
      seen.big[i] = big;
      if (!acted[who * 4 + street]) this.#begin(who, street);
      const answers = this.#answersTo(look), gain = answers.gain[did + big], row = i * ROWS, kinds = answers.n;
      for (let k = 0; k < N; k++) {
        const at = (who * N + k) * KINDS, to = ((who * 4 + street) * N + k) * KINDS, from = k * KINDS;
        let all = 0, folds = 0, calls = 0, raises = 0, large = 0, likely = 0;
        for (let h = 0; h < kinds; h++) {
          const w = start[at + h] * times[to + h], g = gain[from + h];
          all += w;
          folds += w * answers.folds[from + h];
          calls += w * answers.calls[from + h];
          raises += w * answers.raises[from + h];
          large += w * answers.big[from + h];
          likely += w * g;
          times[to + h] *= g;
        }
        const r = row + k;
        q[3 * r] = folds / all;
        q[3 * r + 1] = calls / all;
        q[3 * r + 2] = raises / all;
        bigPart[r] = large / all;
        like[r] = likely / all;
      }
      this.#together(row + FOUR_TOGETHER, row, FOUR, street === RIVER ? last : whole, who);
      this.#together(row + NINE_TOGETHER, row, NINE, whole, who);
      for (let k = 0; k < N; k++) {
        whole[who * N + k] *= like[row + k];
        if (street === RIVER) last[who * N + k] *= like[row + k];
      }
    }
    return seen;
  }

  /** Some of them as one: each one counts by how likely it makes what the player has done. */
  #together(to, row, some, weights, who) {
    const { q, like, bigPart } = this.seen;
    let all = 0, folds = 0, calls = 0, raises = 0, large = 0, likely = 0;
    for (const k of some) {
      const w = weights[who * N + k], r = row + k;
      all += w;
      folds += w * q[3 * r];
      calls += w * q[3 * r + 1];
      raises += w * q[3 * r + 2];
      large += w * bigPart[r];
      likely += w * like[r];
    }
    q[3 * to] = folds / all;
    q[3 * to + 1] = calls / all;
    q[3 * to + 2] = raises / all;
    bigPart[to] = large / all;
    like[to] = likely / all;
  }

  /**
   * After `follow`: what each one makes of the cards of a player at the end. Null if there was no showdown or the
   * player had folded.
   * - `shown`, if they are seen; then, `group` is the group of their strength on the last board, from 0 to 3: it beats
   *   less than half of the others, less than 0.75, less than 0.9, or more; and `weight[k]`, the weight of those cards
   *   for each of the ten, where 1 is that of any two cards when nothing is known;
   * - `groups[4 * r + g]`, for each of the twelve rows, the weight of each of the four groups;
   * - `ln[k]`, for each of the ten, the logarithm of how much more likely it makes these cards than nobody in particular.
   *   If they are not seen but those of the winner are, they are some of those that lost. If nothing is seen, 0.
   */
  atShowdown(player) {
    const { hand, weight, whole, last } = this, { acts, board: cards, shown } = hand;
    const gone = new Set(acts.filter((act) => act.kind === "fold").map((act) => act.who)), n = hand.stacks.length;
    if (cards.length < 5 || gone.has(player) || n - gone.size < 2) return null;
    const river = this.#board(RIVER), { beats, marks, group } = river, mine = shown[player], own = mine ? pairOf(mine[0], mine[1]) : -1;
    const end = { shown: own >= 0, group: own >= 0 ? GROUP[beats[own]] : -1, weight: new Float64Array(N), groups: new Float64Array(ROWS * 4), ln: new Float64Array(N) };
    const { groups } = end;

    // The best of the others that are seen: it has to be the winner, because whoever wins shows.
    const others = shown.map((two, i) => (two && i !== player && !gone.has(i) ? two : null)).filter(Boolean), { values } = this;
    let best = -1, two = null, lost = 0, left = 0;
    if (own < 0 && others.length > 0) {
      valuesOf(cards, values);
      for (const [a, b] of others) if (values[pairOf(a, b)] > best) [best, two] = [values[pairOf(a, b)], [a, b]];
      for (let b = 1, q = 0; b < 52; b++) for (let a = 0; a < b; a++, q++) {
        if (two.includes(a) || two.includes(b)) values[q] = -1;
        if (values[q] < 0) continue;
        left++;
        if (values[q] < best) lost++;
      }
    }
    for (let k = 0; k < N; k++) {
      this.#weigh(river, player, k, 4);
      let all = 0, losing = 0, among = 0;
      for (let q = 0; q < PAIRS; q++) {
        if (marks[q] === NOBODY) continue;
        const w = weight[group[q]];
        all += w;
        groups[4 * k + GROUP[beats[q]]] += w;
        if (left > 0 && values[q] >= 0) {
          among += w;
          if (values[q] < best) losing += w;
        }
      }
      for (let g = 0; g < 4; g++) groups[4 * k + g] /= all;
      if (own >= 0) {
        end.weight[k] = (1081 * weight[group[own]]) / all;
        end.ln[k] = Math.log(end.weight[k]);
      } else if (lost > 0) end.ln[k] = Math.log(losing / among / (lost / left));
    }
    for (const [row, some, weights] of [[FOUR_TOGETHER, FOUR, last], [NINE_TOGETHER, NINE, whole]]) {
      let all = 0;
      for (const k of some) {
        const w = weights[player * N + k];
        all += w;
        for (let g = 0; g < 4; g++) groups[4 * row + g] += w * groups[4 * k + g];
      }
      for (let g = 0; g < 4; g++) groups[4 * row + g] /= all;
    }
    return end;
  }
}
