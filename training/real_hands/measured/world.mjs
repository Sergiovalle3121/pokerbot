// Hands that are played here: by people made of tables, or by invented ones whose truth is known.
//
//   play(table, persons, dice, { odd = 0.5, each } = {}) -> hand
//     table    a hand of phh.mjs, or its same fields: bigBlind, stacks, blinds, dead, late, names, button. Who speaks
//              first is who speaks first in its `acts`, if it has them; if not, the one after the big blind. Whatever
//              else it has (file, index, site, day...) goes to the new hand as it is.
//     persons  for each seat, a class `{ table, sizes }` of model.mjs, or a function `(look, cards, legal) => the ten
//              chances`, where `cards` is `{ q, kind, worth, rank, beats, own, draw }`.
//     dice     a function that gives numbers from 0 to 1, like the one that `dice(seed)` makes.
//     hand     as phh.mjs gives it, so that `replay`, `looksOf` and `Tally` take it, with other `acts`, `board` and
//              `shown` (what would have been seen at the end), and `holes`, the cards of everybody.
import { RANK, PAIRS, pairOf, lookUpBoard, OWN, DRAW, valuesOf, WORTH } from "../boards.mjs";
import { ALL_IN, CALL, FOLD, looksOf, optionsOf, sizeOf } from "../look.mjs";
import { STRANGERS, chances } from "../test/fake/people.mjs";
import {
  blindsOf, CELLS, chancesOf, kindAfter, kindBefore, KINDS, OUTS, situationOf, WHATS, withMore,
} from "./model.mjs";
import { boards } from "./store.mjs";

/** Numbers from 0 to 1, always the same ones for the same seed (the generator is known as mulberry32). */
export function dice(seed) {
  let a = seed | 0;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// --- A hand ------------------------------------------------------------------------------------------------------
// How often somebody bets a little more or less than one of the sizes of the bot is ODD_SIZES, as in people.py.
const CARDS = [0, 3, 4, 5], ODD_SIZES = 0.5;
const beats = [1, 2, 3].map(() => new Uint8Array(PAIRS)), marks = [1, 2, 3].map(() => new Uint8Array(PAIRS));
const values = new Int32Array(PAIRS);

/** One of the ten, as often as `says` says. */
function choose(says, random) {
  let left = random() * says.reduce((a, b) => a + b, 0);
  for (let k = 0; k < OUTS; k++) {
    if (left < says[k]) return k;
    left -= says[k];
  }
  return says.findLastIndex((share) => share > 0);
}

export function play(table, persons, random, { odd = ODD_SIZES, each = null } = {}) {
  const n = table.stacks.length, unit = Math.round(table.bigBlind * 100), cents = (blinds) => Math.round(blinds * unit);
  const on = table.blinds.map((posts, i) => cents(posts) - cents(table.dead?.[i] ?? 0));
  const left = table.stacks.map((all, i) => cents(all) - cents(table.blinds[i]) - cents(table.antes?.[i] ?? 0));
  const answered = new Array(n).fill(-1), folded = new Array(n).fill(false), acts = [];
  const deck = Array.from({ length: 52 }, (_, c) => c);
  for (let k = 0; k < 5 + 2 * n; k++) {
    const other = k + Math.floor(random() * (52 - k));
    [deck[k], deck[other]] = [deck[other], deck[k]];
  }
  const cards = deck.slice(0, 5), holes = on.map((_, i) => [deck[5 + 2 * i], deck[6 + 2 * i]]),
    q = holes.map(([a, b]) => pairOf(a, b));
  const { acts: before, ...rest } = table;
  const hand = { ...rest, acts, board: cards, shown: on.map(() => null), skipped: null, winnings: null,
    finishing: null, holes };

  let street = 0, current = Math.max(unit, ...on), alive = n, last = -1;
  const waits = (i) => !folded[i] && left[i] > 0 && (on[i] < current || answered[i] !== current);
  const next = (from) => {
    for (let k = 0; k < n; k++) if (waits((from + k) % n)) return (from + k) % n;
    return -1;
  };
  /** Nobody can bet any more: at most one has chips, and he covers what the others have put. */
  const closed = () => {
    const able = on.map((_, i) => i).filter((i) => !folded[i] && left[i] > 0);
    return able.length === 0 || (able.length === 1 && on.every((x, i) => folded[i] || x <= on[able[0]]));
  };
  const { big } = blindsOf(table);
  let turn = closed() ? -1 : next(before?.[0]?.who ?? (big < 0 ? 2 : big + 1) % n);
  while (alive > 1) {
    if (turn < 0) {
      if (street === 3) break;
      street++;
      on.fill(0);
      answered.fill(-1);
      current = 0;
      last = -1;
      if (closed()) break;
      lookUpBoard(boards(), cards.slice(0, CARDS[street]), beats[street - 1], marks[street - 1]);
      turn = next(0);
      continue;
    }
    const i = turn;
    // What he sees is what `looksOf` says of that decision, whatever he does then: here, that he calls a whole big
    // blind.
    acts.push({ who: i, street, kind: "call", to: 0, adds: 1, allIn: false });
    const look = withMore(hand, looksOf(hand)).at(-1), options = optionsOf(look), sit = situationOf(look);
    acts.pop();
    const strong = street ? beats[street - 1][q[i]] : 0, mark = street ? marks[street - 1][q[i]] : 0;
    const kind = street ? kindAfter(strong, mark) : kindBefore[q[i]], one = persons[i];
    const says = typeof one !== "function" ? chancesOf(one, look, sit, kind, options) : one(look, {
      q: q[i], kind, worth: WORTH[q[i]], rank: RANK[q[i]], beats: strong / 255, own: (mark & OWN) > 0,
        draw: (mark & DRAW) > 0,
    }, options);
    each?.(i, look, sit, kind, says);
    const action = choose(says, random), most = on[i] + left[i];
    let kindOfAct = "fold", to = on[i];
    if (action === CALL) {
      kindOfAct = look.owes > 0 ? "call" : "check";
      to = on[i] + look.owes;
    } else if (action !== FOLD) {
      kindOfAct = current === 0 ? "bet" : "raise";
      to = options[action];
      if (random() < odd && to < most) {
        const nudged = current + Math.floor((to - current) * (0.8 + 0.5 * random()));
        to = nudged > 0.92 * most ? most : Math.max(nudged, Math.min(look.least, most));
      }
      current = to;
      last = i;
    }
    const adds = to - on[i];
    left[i] -= adds;
    on[i] = to;
    answered[i] = current;
    if (kindOfAct === "fold") {
      folded[i] = true;
      alive--;
    }
    acts.push({ who: i, street, kind: kindOfAct, to: to / unit, adds: adds / unit, allIn: adds > 0 && left[i] === 0 });
    turn = closed() ? -1 : next(i + 1);
  }

  const reached = acts.at(-1)?.street ?? 0;
  if (alive === 1) hand.board = cards.slice(0, CARDS[reached]);
  else {
    // With nobody left to speak everybody shows. If not, the last one who bet; and after him, whoever wins what is
    // seen.
    valuesOf(cards, values);
    let best = -1;
    for (let k = 0; k < n; k++) {
      const i = (Math.max(0, last) + k) % n;
      if (folded[i] || (reached === 3 && values[q[i]] < best)) continue;
      best = Math.max(best, values[q[i]]);
      hand.shown[i] = holes[i];
    }
  }
  return hand;
}

// --- People whose truth is known -------------------------------------------------------------------------------------
const bell = (random) => Math.sqrt(-2 * Math.log(1 - random())) * Math.cos(2 * Math.PI * random());
/**
 * The flexible stranger of test/fake/people.mjs with these ten dials: it is given the random numbers that make them.
 */
function flexible(dials) {
  let k = 0;
  return STRANGERS.flexible(() => {
    const z = dials[k >> 1];
    return k++ % 2 === 0 ? 1 - Math.exp((-z * z) / 2) : z >= 0 ? 0 : 0.5;
  });
}
/** What people do and none of the invented ones: they fold more to several, and raise small bets. */
const likeReal = (plays) => (rules) => {
  plays(rules);
  const { look, cards, chances: p } = rules;
  if (look.street === 0 || look.free) return;
  const raise = look.size(6);
  if (look.several && cards.beats < 0.85) {
    p[FOLD] += 0.45 * p[CALL];
    p[CALL] *= 0.55;
  }
  if (raise !== CALL && look.bet <= 0.36 && look.raises === 1) {
    p[raise] += 0.15 * p[CALL];
    p[CALL] *= 0.85;
  }
};
/** Somebody of test/fake/people.mjs, who looks at the same things with other names. */
const invited = (plays) => (look, cards, legal) => chances(plays, {
  ...look, legal, dear: look.callShare >= 0.35 * 255, first: look.most && look.chipShare >= 64,
    several: look.others > 1,
  size: (wanted) => sizeOf(legal, wanted),
}, cards);

/**
 * How each of the five plays. The dials: enters, raises, folds, bluffs, bets good hands, raises bets, big, pairs,
 * sizes, river.
 */
const FIVE = {
  "floja que paga": [0.9, -1.5, -1.0, -0.8, -0.6, -1.0, -0.3, -0.3, -0.6, -0.3],
  "se retira": [-0.6, -0.8, 1.0, -1.0, -0.3, -0.8, -0.2, 0.3, 0.2, -0.5],
  "agresiva": [0.7, 1.2, -0.3, 1.2, 0.8, 0.8, 0.6, 0.0, 0.0, 0.6],
  "dura": [-1.2, 1.0, 0.5, 0.3, 0.8, 0.4, 0.3, 0.2, 0.4, 0.0],
  "media": [0.0, 0.0, 0.1, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0],
};
/** `share`: how many players are of each kind. */
export const CROWDS = {
  five: { kinds: Object.keys(FIVE), share: [0.3, 0.25, 0.12, 0.18, 0.15] },
  one: { kinds: ["media"], share: [1] },
};

/**
 * Players of known kinds that sit at tables of three to six. `shorts`: how many of the seats begin with 3 to 20 big
 * blinds. `truth[k].table` is how often those of the kind `k` would have folded, called and raised, added up, in each
 * situation and with each kind of hand; and `truth[k].times`, in how many decisions.
 */
export class World {
  constructor({ crowd = "five", players = 600, seed = 1, spread = 1.2, shorts = 0.1 } = {}) {
    const random = this.random = dice(seed * 7919 + 13), { kinds, share } = CROWDS[crowd];
    let sum = 0;
    this.kinds = kinds;
    this.shorts = shorts;
    this.people = Array.from({ length: players }, () => {
      let left = random();
      const kind = Math.max(0, share.findIndex((part) => (left -= part) < 0));
      return { kind, until: sum += Math.exp(spread * bell(random)) }; // some play a lot more than others
    });
    this.plays = kinds.map((kind) => invited(likeReal(flexible(FIVE[kind]))));
    this.truth = kinds.map(() => ({ table: new Float64Array(CELLS * WHATS), times: new Float64Array(CELLS) }));
  }

  #somebody() {
    const { people, random } = this, x = random() * people.at(-1).until;
    let low = 0, high = people.length - 1;
    while (low < high) {
      const middle = (low + high) >> 1;
      if (people[middle].until > x) high = middle;
      else low = middle + 1;
    }
    return low;
  }

  /** A hand as `play` gives it, and in `who` the number of each player. */
  hand() {
    const { random, people, plays, truth, shorts } = this, n = 3 + Math.floor(random() * 4), who = new Set();
    while (who.size < n) who.add(this.#somebody());
    const seats = [...who], stack = () => (
      random() < shorts ? 3 + Math.round(1700 * random()) / 100 : random() < 0.5
        ? 100 : Math.round(100 * (20 + 130 * random())) / 100
    );
    const table = {
      bigBlind: 1, sb: 0.5, names: seats.map((k) => `p${k}`), stacks: seats.map(stack),
        blinds: seats.map((_, i) => [0.5, 1][i] ?? 0),
      antes: seats.map(() => 0), dead: seats.map(() => 0), late: [], button: n - 1, who: seats,
    };
    return play(table, seats.map((k) => plays[people[k].kind]), random, {
      each: (i, _, sit, kind, says) => {
        const { table: sums, times } = truth[people[seats[i]].kind], cell = sit * KINDS + kind;
        sums[WHATS * cell] += says[FOLD];
        sums[WHATS * cell + 1] += says[CALL];
        for (let k = CALL + 1; k <= ALL_IN; k++) sums[WHATS * cell + 2] += says[k];
        times[cell]++;
      },
    });
  }
}
