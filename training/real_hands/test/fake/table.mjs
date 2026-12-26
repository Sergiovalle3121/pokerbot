// The betting of one hand of no-limit hold'em, in whole cents and for any number of players.
// The players go in the order of the files: the last one has the button, and after the flop the first one
// that is left speaks first. Between two that is all the same; only who posts what changes.

export const FOLD = 0, CALL = 1, ALL_IN = 9;
/** The sizes of the bot: the smallest raise and these shares of the pot, in ten thousandths. */
const SIZES = [3300, 5000, 7500, 10000, 15000, 20000];
export const SHOWN = [0, 3, 4, 5];

export class Table {
  /**
   * `live` is what each one posts that counts to match the bet, and `dead` what only goes to the pot, like the
   * antes. `first` speaks first. Whoever goes on before the flop has to match a whole big blind.
   */
  constructor({ stacks, big, live, dead, first }) {
    const each = (value) => stacks.map(() => value);
    this.n = stacks.length;
    this.big = big;
    this.start = [...stacks];
    this.chips = stacks.map((all, i) => all - live[i] - dead[i]);
    this.put = [...live];
    this.total = live.map((posts, i) => posts + dead[i]);
    this.dead = [...dead];
    this.folded = each(false);
    this.seen = each(-1); // the bet that each one answered last on this street
    this.did = stacks.map(() => [false, false, false, false]); // streets on which it bet or raised
    this.street = 0;
    this.current = Math.max(big, ...live);
    this.least = big; // the last whole raise: the least that can be raised again
    this.raises = [0, 0, 0, 0];
    this.last = [-1, -1, -1, -1]; // who bet or raised last on each street
    this.turn = -1;
    this.over = false;
    this.next(first);
  }

  alive() {
    return this.start.map((_, i) => i).filter((i) => !this.folded[i]);
  }
  canAct(i) {
    return !this.folded[i] && this.chips[i] > 0;
  }
  closed() {
    const act = this.start.map((_, i) => i).filter((i) => this.canAct(i));
    if (act.length === 1) return this.put[act[0]] >= this.current;
    return act.every((i) => this.put[i] === this.current && this.seen[i] === this.current);
  }
  /** Finds who speaks from `from` on, or goes to the next street, or ends. */
  next(from) {
    this.turn = -1;
    while (this.alive().length > 1) {
      if (!this.closed()) {
        for (let k = 0; k < this.n; k++) {
          const i = (from + k) % this.n;
          if (this.canAct(i) && (this.put[i] < this.current || this.seen[i] !== this.current)) {
            this.turn = i;
            return;
          }
        }
      }
      if (this.street === 3) break;
      this.street++;
      this.current = 0;
      this.least = this.big;
      this.put.fill(0);
      this.seen.fill(-1);
      from = 0;
    }
    this.over = true;
  }

  pot() {
    return this.total.reduce((a, b) => a + b, 0);
  }
  owes(i) {
    return Math.min(Math.max(0, this.current - this.put[i]), this.chips[i]);
  }
  /** The part of the pot that somebody can win: of each one, at most what this one will have put if it calls, and all the dead money. */
  winnable(i) {
    const { total, dead } = this, reach = total[i] - dead[i] + this.owes(i);
    return total.reduce((sum, all, j) => sum + Math.min(all - dead[j], reach) + dead[j], 0);
  }

  /** The ten actions of the bot: to how much each one takes, or -1 if it is not legal. Also the least raise. */
  options(i) {
    const to = new Array(10).fill(-1), all = this.put[i] + this.chips[i], owes = this.owes(i);
    if (this.current > this.put[i]) to[FOLD] = this.put[i];
    to[CALL] = this.put[i] + owes;
    // An all-in that is not a whole raise does not let raise again whoever had already answered.
    const open = this.seen[i] < 0 || this.current - this.seen[i] >= this.least;
    const answers = this.start.some((_, j) => j !== i && this.canAct(j) && this.put[j] + this.chips[j] > this.current);
    to.least = -1;
    if (all <= this.current || !open || !answers) return to;
    const least = this.current === 0 ? this.big : this.current + this.least, used = new Set();
    const add = (action, amount) => {
      const real = Math.min(amount, all);
      if (used.has(real)) return;
      used.add(real);
      to[real === all ? ALL_IN : action] = real;
    };
    if (all >= least) {
      const pot = this.pot() + owes;
      add(2, least);
      SIZES.forEach((part, k) => add(3 + k, Math.max(least, this.current + Math.floor((pot * part + 9999) / 10000))));
    }
    add(ALL_IN, all);
    to.least = Math.min(least, all);
    return to;
  }

  /** The one whose turn it is folds, checks or calls, or raises to `to` in all on this street. */
  act(action, to = 0) {
    const i = this.turn, street = this.street, before = this.current, first = this.raises[street] === 0;
    let kind = "fold", adds = 0;
    if (action === FOLD) this.folded[i] = true;
    else if (action === CALL) {
      kind = before > this.put[i] ? "call" : "check";
      adds = this.owes(i);
    } else {
      kind = street > 0 && first ? "bet" : "raise";
      adds = to - this.put[i];
      if (to <= before || adds > this.chips[i]) throw new Error(`a raise to ${to} from ${before}`);
      if ((before === 0 && to >= this.big) || to - before >= this.least) this.least = Math.max(to - before, this.big);
      this.current = to;
      this.raises[street]++;
      this.last[street] = i;
      this.did[i][street] = true;
    }
    this.chips[i] -= adds;
    this.put[i] += adds;
    this.total[i] += adds;
    this.seen[i] = this.current;
    const done = { who: i, street, kind, to: this.put[i], adds, allIn: adds > 0 && this.chips[i] === 0 };
    this.next(i + 1);
    return done;
  }
}

// --- What the app would show of a decision --------------------------------------------------------------

const f = Math.fround;
/** The nearest of the 256 values that a network sees of a share, rounded as in `features.rs`. */
export const byte = (share) => Math.min(255, Math.max(0, Math.trunc(f(f(f(share) * 255) + 0.5))));
const KNOTS = [0, 1, 2.5, 4, 6, 9, 13, 18, 25, 40, 75, 200].map(f);
const LOG = Math.log(451);

/** An amount in big blinds after going through its two bytes and back, as `Look.stack` reads it. */
function throughKnots(amount) {
  const value = Math.min(f(amount), 200);
  let high = 1;
  while (high < KNOTS.length - 1 && value >= KNOTS[high]) high++;
  const part = byte(f(value - KNOTS[high - 1]) / f(KNOTS[high] - KNOTS[high - 1]));
  return (KNOTS[high - 1] * (255 - part) + KNOTS[high] * part) / 255;
}

/** The public part of `Look` for whoever has the turn. `exact` are the same things without rounding. */
export function look(table) {
  const i = table.turn, { street, big } = table, owes = table.owes(i), pot = table.winnable(i), legal = table.options(i);
  const chips = table.chips[i], all = table.start.reduce((a, b) => a + b, 0), rivals = table.alive().length - 1;
  const odds = byte(f(owes) / f(Math.max(1, pot + owes))) / 255;
  let before = -1; // who bet or raised last on the streets before this one
  for (let s = 0; s < street; s++) if (table.last[s] >= 0) before = table.last[s];
  return {
    street, legal,
    raises: Math.min(3, table.raises[street]),
    free: byte(Math.log1p(owes / big) / LOG) === 0,
    bet: odds / Math.max(0.004, 1 - 2 * odds),
    stack: throughKnots(chips / big),
    dear: byte(f(owes) / f(Math.max(1, chips))) >= 0.35 * 255,
    leads: before === i,
    raised: table.did[i][street],
    first: table.start.every((other) => other <= table.start[i]) && byte(f(table.start[i]) / f(all)) >= 64,
    several: rivals > 1,
    exact: { owes, pot, chips, rivals, share: owes ? owes / (pot - owes) : 0 },
    /** The raise that an action means: the nearest smaller one that is legal, or the smallest, or a call. */
    size(wanted) {
      for (let k = wanted; k > CALL; k--) if (legal[k] >= 0) return k;
      for (let k = wanted + 1; k < 10; k++) if (legal[k] >= 0) return k;
      return CALL;
    },
  };
}
