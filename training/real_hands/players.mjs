// Who is who, without writing any name down.
//
// A name only serves to put together the hands of the same player. Here it becomes two numbers made out of its letters
// and then a third one, the order in which it came out, which is the one that everything else uses. A million players
// take fifty-three megabytes, and all the threads look at the same ones.
//
// The hands are gone over twice. In the first round each thread takes the `Census` of a batch, and `Players` puts them
// together: how many hands each one has, which says how much each of them weighs, and which hands are twice in the
// files. In the second round the threads only look at it.

/** The groups that the margins are made with. The even ones are to adjust and the odd ones to test. */
export const GROUPS = 200;
/** Nobody counts for more than these hands. */
const MOST_HANDS = 300;
/** What each hand of somebody weighs, if he has these. */
export const weightFor = (hands) => Math.min(1, MOST_HANDS / hands);
/** With fewer hands than these, the main group takes the next level. */
const FEWEST_HANDS = 600_000;
/** Levels by the big blind: up to half a dollar, up to two, and more. */
export const LOW = 0, MIDDLE = 1, HIGH = 2;
export const classOf = (level) => (level <= 50 ? LOW : level <= 200 ? MIDDLE : HIGH);

const START = 2166136261, PRIME = 16777619, LETTERS = 22; // the first two are those of FNV-1a, of 32 bits
// The two numbers of the last text that was read. With one of 32 bits some of the 278,000 players would be the same.
let one = 0, two = 0;
/** Goes on reading letters, after those of `one` and `two`. These texts only have letters and digits of one byte. */
function read(text) {
  for (let i = 0; i < text.length; i++) {
    const letter = text.charCodeAt(i);
    one = Math.imul(one ^ letter, PRIME);
    two = Math.imul(two ^ letter, 0x5bd1e995);
    two ^= two >>> 15;
  }
  one >>>= 0;
  two >>>= 0;
}
const begins = new Map();
/** Leaves in `one` the FNV-1a of "home|text", and in `two` another number of the same. */
function mark(home, text) {
  let start = begins.get(home);
  if (start === undefined) {
    [one, two] = [START, 0];
    read(`${home}|`);
    begins.set(home, start = [one, two]);
  }
  [one, two] = start;
  read(text);
}

/** Gives a number to each pair of numbers, from zero on and in the order in which they come. */
export class Index {
  constructor({ slots = new Int32Array(2048), one = new Uint32Array(1024), two = new Uint32Array(1024), size = 0 } = {}) {
    Object.assign(this, { slots, one, two, size });
  }

  /** The number of a pair, or -1 if it has none. */
  find(a, b) {
    const { slots, one, two } = this, last = slots.length - 1;
    for (let i = a & last; ; i = (i + 1) & last) {
      const number = slots[i] - 1;
      if (number < 0 || (one[number] === a && two[number] === b)) return number;
    }
  }

  /** The number of a pair, a new one if it had none. */
  add(a, b) {
    const known = this.find(a, b);
    if (known >= 0) return known;
    if (this.size === this.one.length) this.#grow();
    const number = this.size++;
    this.one[number] = a;
    this.two[number] = b;
    this.#put(number);
    return number;
  }

  #put(number) {
    const { slots } = this, last = slots.length - 1;
    let i = this.one[number] & last;
    while (slots[i] !== 0) i = (i + 1) & last;
    slots[i] = number + 1;
  }

  #grow() {
    this.one = longer(this.one, 2 * this.size);
    this.two = longer(this.two, 2 * this.size);
    this.slots = new Int32Array(4 * this.size);
    for (let k = 0; k < this.size; k++) this.#put(k);
  }
}

/** The same list with room for more. */
export function longer(list, length) {
  if (length <= list.length) return list;
  const more = new list.constructor(length);
  more.set(list);
  return more;
}

/** Of those that were read, which hands count: with everybody's chips, without antes, and from three to six players. */
export const hasAntes = (hand) => hand.antes.some((ante) => ante > 0);
export const hidesChips = (hand) => hand.stacks.includes(Infinity);
export const isOfThreeToSix = (hand) => hand.names.length >= 3 && hand.names.length <= 6;
export const canCount = (hand) => hand.skipped === null && isOfThreeToSix(hand) && !hidesChips(hand) && !hasAntes(hand);

/**
 * Where a name is always the same person: at his site. If the names did not come back in other files (`apart`), only in
 * his file, as if each one had other people.
 */
const homeOf = ({ site, file }, apart) => (apart ? file : site);

/** The first round of a batch: who plays in each hand that counts, and which hand it is. */
export class Census {
  constructor(apart = false) {
    this.apart = apart;
    this.index = new Index();
    this.ids = [];
    this.players = [];
    this.seats = [];
  }

  /** Every hand of the batch, in order, also those that were skipped. `good`: whether it could be played again. */
  add(hand, good = true) {
    let players = 0;
    [one, two] = [0, 0];
    if (hand.skipped === null && hand.id) mark(hand.site, hand.id);
    this.ids.push(one, two);
    if (good && canCount(hand)) {
      for (const name of hand.names) {
        if (name.length !== LETTERS) continue;
        mark(homeOf(hand, this.apart), name);
        this.seats.push(this.index.add(one, two));
        players++;
      }
    }
    // Zero says that the hand does not count. One where nobody has a usable name counts as a hand all the same.
    this.players.push(good && canCount(hand) ? players + 1 : 0);
  }

  result() {
    const { index: { one, two, size }, ids, players, seats } = this;
    return { one: one.slice(0, size), two: two.slice(0, size), ids: Uint32Array.from(ids), players: Uint8Array.from(players), seats: Uint32Array.from(seats) };
  }
}

const shared = (list, length) => {
  const copy = new list.constructor(new SharedArrayBuffer(length * list.BYTES_PER_ELEMENT));
  copy.set(list.subarray(0, length));
  return copy;
};

export class Players {
  constructor(apart = false) {
    this.apart = apart;
    this.index = new Index();
    /** The hands that count of each one, in each class of levels, and how many hands there are in all. */
    this.hands = [LOW, MIDDLE, HIGH].map(() => new Uint32Array(1024));
    this.all = [0, 0, 0];
    /** Whether each class of levels is in the main group. */
    this.main = [true, false, false];
    /** Of each batch, the places of the hands that had already come out. */
    this.repeated = [];
    this.site = null;
    this.known = null;
  }

  /** The census of a batch. They have to come in order and site by site: of a hand that is twice, the first one counts. */
  add({ one, two, ids, players, seats }, { site, level, number }) {
    if (site !== this.site) {
      this.site = site;
      this.known = new Index();
    }
    const numbers = Int32Array.from(one, (a, k) => this.index.add(a, two[k])), c = classOf(level), again = [];
    const hands = this.hands[c] = longer(this.hands[c], this.index.one.length);
    for (let k = 0, at = 0; k < players.length; k++) {
      const [a, b] = [ids[2 * k], ids[2 * k + 1]], end = at + Math.max(0, players[k] - 1), before = this.known.size;
      const twice = (a !== 0 || b !== 0) && this.known.add(a, b) < before;
      if (twice) again.push(k);
      else if (players[k] > 0) {
        this.all[c]++;
        for (let i = at; i < end; i++) hands[numbers[seats[i]]]++;
      }
      at = end;
    }
    this.repeated[number] = Uint32Array.from(again);
  }

  /** After the first round: which levels are the main group. The cheap ones, and the next ones only if there are few hands. */
  decide() {
    const { all, main } = this;
    if (all[LOW] < FEWEST_HANDS) main[MIDDLE] = true;
    if (main[MIDDLE] && all[LOW] + all[MIDDLE] < FEWEST_HANDS) main[HIGH] = true;
    this.hands = this.hands.map((list) => longer(list, this.size));
    this.known = null;
    return this;
  }

  /** What the threads need, to make it `Players.open(...)` again. It is not copied for each one. */
  share() {
    const { apart, index, hands, all, main, repeated } = this, { size } = index;
    this.index = new Index({ slots: shared(index.slots, index.slots.length), one: shared(index.one, size), two: shared(index.two, size), size });
    this.hands = hands.map((list) => shared(list, size));
    return { apart, index: { ...this.index }, hands: this.hands, all, main, repeated };
  }

  /** The same on its own, to write it down and open it another day. */
  copy() {
    const { apart, index: { slots, one, two, size }, hands, all, main, repeated } = this;
    return { apart, index: { slots: slots.slice(), one: one.slice(), two: two.slice(), size }, hands: hands.map((list) => list.slice()), all, main, repeated };
  }

  static open({ index, ...rest }) {
    return Object.assign(new Players(), rest, { index: new Index(index) });
  }

  get size() {
    return this.index.size;
  }

  /** The number of a player, or -1: if he was not in the first round, or if his name is not one of theirs. */
  find(home, name) {
    if (name.length !== LETTERS) return -1;
    mark(home, name);
    return this.index.find(one, two);
  }

  /** The number of who has this name in a hand, or -1. */
  whoIs(hand, name) {
    return this.find(homeOf(hand, this.apart), name);
  }

  /** What stands for his name outside: FNV-1a of "site|name". A few players share it. */
  codeOf(player) {
    return this.index.one[player];
  }

  groupOf(player) {
    return this.index.one[player] % GROUPS;
  }

  isMain(level) {
    return this.main[classOf(level)];
  }

  /** His hands in the main group, or in the levels like this one if it is not in it. */
  handsOf(player, level) {
    if (!this.isMain(level)) return this.hands[classOf(level)][player];
    let sum = 0;
    for (let c = LOW; c <= HIGH; c++) if (this.main[c]) sum += this.hands[c][player];
    return sum;
  }

  /** How much each of his decisions weighs. */
  weightOf(player, level) {
    return weightFor(this.handsOf(player, level));
  }

  /** How many players have at least these hands that count in some classes of levels, or in the main group. */
  withHands(least, levels = [LOW, MIDDLE, HIGH].filter((c) => this.main[c])) {
    let count = 0;
    for (let k = 0; k < this.size; k++) if (levels.reduce((sum, c) => sum + this.hands[c][k], 0) >= least) count++;
    return count;
  }
}
