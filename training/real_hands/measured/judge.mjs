// Whether the measured people are good enough: the limits of the plan (its section 7), each one with what came out and
// its
// margin of 95 %, out of taking out the players of one group at a time. They were written before anybody saw the data,
// and they do not move. What only gets printed is here too.
import { GROUPS } from "../players.mjs";
import { SEVEN, STRENGTHS } from "../rivers.mjs";
import { BOTH, BOXES, SIZES, SMALLEST_BET } from "../tally.mjs";
import { FOLK } from "./twins.mjs";

export const LIMITS = {
  /**
   * In points: the distance after the flop, and before a bet; the seven numbers; the smallest bet; the part with P up
   * to 0.30.
   */
  after: 4, facing: 6, spread: 4, seven: 6, smallest: 5, folks: 10,
  /** The distance, in hundredths of that of the nine invented people. */
  ofTheNine: 50,
  /**
   * How much likelier, in each decision: than the table of everybody, and than the same classes without seeing any
   * card.
   */
  likelier: 0.005, seeing: 0.01,
};
/** With fewer than this nobody knows: decisions of a box, answers, or players. */
const LEAST = 100;
/** From how many times on it is known how often somebody does something: the first of these with enough players. */
const TIMES = { folds: [20, 10, 5], enters: [30, 20, 10] }, ENOUGH_PLAYERS = 300;
const AFTER = 4, FACING = 16;
const range = (from, to) => Array.from({ length: to - from }, (_, k) => from + k);
const sum = (list) => list.reduce((a, b) => a + b, 0);

// --- Margins ---------------------------------------------------------------------------------------------------------

/** Which groups of players are looked at: 0, the even ones; 1, the odd ones; null, all. */
const groupsOf = (half) => range(0, GROUPS).filter((g) => half === null || g % 2 === half);

/**
 * A number with its margin. `value(w)` works it out if each group of players counts as many times as `w` says, or gives
 * null if it cannot be known; here each group is left out once.
 */
export function withMargin(value, half = 1) {
  const some = groupsOf(half), w = new Float64Array(GROUPS);
  for (const g of some) w[g] = 1;
  const points = value(w);
  if (points === null || !Number.isFinite(points)) return { points: null, margin: null };
  const without = some.map((g) => {
    w[g] = 0;
    const one = value(w);
    w[g] = 1;
    return one ?? points;
  });
  const mean = sum(without) / some.length, apart = sum(without.map((x) => (x - mean) ** 2));
  return { points, margin: 1.96 * Math.sqrt(((some.length - 1) / some.length) * apart) };
}
const dot = (list, w) => {
  let all = 0;
  for (let g = 0; g < GROUPS; g++) all += list[g] * w[g];
  return all;
};

/** Whether it passes: `ok` is null if nobody knows, and `near`, if the limit is inside the margin. */
function verdict(what, limit, { points, margin }, { atLeast = false, n = null, more = null } = {}) {
  const ok = points === null ? null : atLeast ? points >= limit : points <= limit;
  return { what, points, margin, limit, atLeast, n, ok, near: points !== null && Math.abs(points - limit) <= margin,
    more };
}

// --- What is compared
// --------------------------------------------------------------------------------------------------

/**
 * How far two ways of playing are: in each place the largest difference, in points, and of all, the mean by what they
 * weigh.
 */
function distance(places, w) {
  let far = 0, whole = 0;
  for (const { mine, theirs } of places) {
    const real = mine.map((list) => dot(list, w)), said = theirs.map((list) => dot(list, w)), all = sum(real),
      other = sum(said);
    if (!(all > 0 && other > 0)) continue;
    far += all * Math.max(...real.map((x, k) => Math.abs(x / all - said[k] / other)));
    whole += all;
  }
  return whole > 0 ? (100 * far) / whole : null;
}

/** How often something is done, out of what is done by group: `[how often not, how often]`. */
const shareIn = ([no, yes], w) => {
  const did = dot(yes, w), all = did + dot(no, w);
  return all > 0 ? (100 * did) / all : null;
};
const minus = (a, b) => (a === null || b === null ? null : a - b);

/**
 * How much players differ in how often they do something, without what is only chance: the same as `Ledger.spread`, but
 * it can be
 * worked out without some of the groups. `did` and `could` are places of FOLK.
 */
export function spreadsOf(folk, did, could, least) {
  // players, times, done, rates, their squares, chance
  const of = Array.from({ length: 6 }, () => new Float64Array(GROUPS));
  for (const list of folk) for (let at = 0; at < list.length; at += FOLK.size) {
    const all = list[at + could], yes = list[at + did], g = list[at + FOLK.group];
    if (all < least) continue;
    const rate = yes / all, usual = (yes + 1) / (all + 2);
    [1, all, yes, rate, rate * rate, (usual * (1 - usual)) / all].forEach((much, k) => { of[k][g] += much; });
  }
  return (w) => {
    const [players, times, done, rates, squares, chance] = of.map((list) => dot(list, w));
    if (!(players > 0 && times > 0)) return { players: 0, mean: null, spread: null };
    const mean = done / times, apart = squares - 2 * mean * rates + players * mean * mean - chance;
    return { players: players / folk.length, mean: 100 * mean, spread: 100 * Math.sqrt(Math.max(0, apart / players)) };
  };
}
const only = (half) => Float64Array.from({ length: GROUPS }, (_, g) => (half === null || g % 2 === half ? 1 : 0));

/**
 * Of somebody's hands, how much players differ in what they fold to a bet and in what they enter; and out of how many
 * times.
 */
export function spreadsIn(facts, half = 1, like = null) {
  const places = { folds: [FOLK.foldedToBet, FOLK.facedBet], enters: [FOLK.entered, FOLK.hands] };
  return Object.fromEntries(Object.entries(places).map(([what, [did, could]]) => {
    const tries = like ? [like[what].least] : TIMES[what], w = only(half);
    let least = tries.at(-1), of = null;
    for (const times of tries) {
      of = spreadsOf(facts.folk, did, could, times);
      least = times;
      if (of(w).players >= ENOUGH_PLAYERS) break;
    }
    return [what, { least, of, ...of(w) }];
  }));
}

/** By group, how many players the bot takes for people with 25 hands, and for anything else. */
function folksOf({ folk }) {
  const found = [new Float64Array(GROUPS), new Float64Array(GROUPS)]; // no, yes
  for (const list of folk) for (let at = 0; at < list.length; at += FOLK.size) {
    const strong = list[at + FOLK.at25];
    if (!Number.isNaN(strong)) found[strong <= 0.301 ? 1 : 0][list[at + FOLK.group]]++;
  }
  return found;
}

/**
 * The limits that look at how the twins play, and what is only told. `real` and `twins` are `Facts` of the same hands,
 * and
 * `half`, the players that are looked at: 1, those of the odd groups; 0, the even ones; null, all.
 */
export function judge(real, twins, half = 1) {
  const counted = (at) => (half === null ? sum(at) : at[half]), one = only(half);
  const boxesOf = (facts) => {
    const did = facts.counts.real.weighted.sum(["box", "did", "group"]),
      n = facts.counts.real.times.sum(["box", "half"]);
    return did.map((lists, box) => ({ did: lists, n: counted(n[box]) }));
  };
  const [mine, theirs] = [real, twins].map(boxesOf);
  const enough = (from, to, which = () => true) => range(from, to).filter((box) => which(box) && mine[box].n >= LEAST
    && theirs[box].n >= LEAST);
  const far = (boxes) => (w) => distance(boxes.map((box) => ({ mine: mine[box].did, theirs: theirs[box].did })), w);
  const nine = real.nine.sum(["box", "what", "did", "group"]), after = enough(AFTER, BOXES.length),
    facing = enough(FACING, BOXES.length);
  const ofNine = (w) => distance(after.map((box) => ({ mine: nine[box][0], theirs: nine[box][1] })), w);
  const measure = (value) => withMargin(value, half), times = (boxes) => sum(boxes.map((box) => mine[box].n));

  const must = [
    verdict("distancia después del flop", LIMITS.after, measure(far(after)), { n: times(after) }),
    verdict("la misma, de cada 100 que se separan las nueve inventadas", LIMITS.ofTheNine, measure((w) => {
      const [ours, invented] = [far(after)(w), ofNine(w)];
      return ours === null || !invented ? null : (100 * ours) / invented;
    }), { n: times(after), more: { nine: ofNine(one) } }),
    verdict("distancia ante una apuesta", LIMITS.facing, measure(far(facing)), { n: times(facing) }),
  ];

  const spreads = spreadsIn(real, half), others = spreadsIn(twins, half, spreads);
  for (const [what, name] of [["folds", "lo que se retira ante una apuesta"], ["enters", "las manos que juega"]]) {
    const [a, b] = [spreads[what], others[what]], known = a.players >= LEAST && b.players >= LEAST;
    must.push(verdict(`de un jugador a otro, ${name}`, LIMITS.spread,
      measure((w) => (known ? Math.abs(a.of(w).spread - b.of(w).spread) : null)), {
      n: Math.round(a.players), more: { kind: what, real: a.spread, twins: b.spread, mean: b.mean, least: a.least },
    }));
  }

  const [seven, copied] = [real, twins].map(({ seven: grid }) => grid.sum(["number", "yes", "group"]));
  const [had, have] = [real, twins].map(({ sevenTimes }) => sevenTimes.sum(["number", "half"]).map(counted));
  SEVEN.forEach((name, k) => {
    const known = had[k] >= LEAST && have[k] >= LEAST, off = (w) =>
      (known ? Math.abs(minus(shareIn(seven[k], w), shareIn(copied[k], w))) : null);
    must.push(verdict(`última ronda: ${name}`, LIMITS.seven, measure(off),
      { n: had[k], more: { real: shareIn(seven[k], one), twins: shareIn(copied[k], one) } }));
  });

  const least = (facts) => {
    const where = { bet: SMALLEST_BET, who: BOTH }, { weighted, times: plain } = facts.counts.small;
    return { did: weighted.sum(["cell", "did", "group"], where), n: plain.sum(["cell", "half"], where).map(counted) };
  };
  const [small, smallTwins] = [real, twins].map(least);
  ["de menos de 3 ciegas", "de 3 a 10"].forEach((pot, cell) => {
    const known = small.n[cell] >= LEAST && smallTwins.n[cell] >= LEAST,
      places = [{ mine: small.did[cell], theirs: smallTwins.did[cell] }];
    must.push(verdict(`apuesta mínima en el flop, bote ${pot}`, LIMITS.smallest,
      measure((w) => (known ? distance(places, w) : null)), {
      n: small.n[cell], more: { real: sharesOf(small.did[cell], one), twins: sharesOf(smallTwins.did[cell], one) },
    }));
  });

  const [folks, folksTwins] = [real, twins].map(folksOf), readers = sum(folks.map((list) => dot(list, one)));
  must.push(verdict("los que el bot toma por gente (P de 0.30 o menos)", LIMITS.folks, measure((w) => (
    readers >= LEAST ? Math.abs(minus(shareIn(folks, w), shareIn(folksTwins, w))) : null
  )), { n: readers, more: { real: shareIn(folks, one), twins: shareIn(folksTwins, one) } }));

  return { must, told: toldOf(real, twins, { half, one, mine, theirs, enough, far, measure }), spreads, others };
}

/** Three numbers, or as many as there are, out of 100. */
function sharesOf(lists, w) {
  const each = lists.map((list) => dot(list, w)), all = sum(each);
  return all > 0 ? each.map((x) => (100 * x) / all) : null;
}

/** What is printed and does not decide. */
function toldOf(real, twins, { one, mine, theirs, enough, far, measure }) {
  const before = [real, twins].map((facts) => facts.before.sum(["short", "box", "did", "group"]));
  const starts = (short) => (w) =>
    distance(before[0][short].map((did, box) => ({ mine: did, theirs: before[1][short][box] })), w);
  const several = enough(AFTER, BOXES.length, (box) => box % 2 === 1), shown = [real, twins].map((facts) =>
    facts.shown.sum(["big", "strength", "group"]));
  const bets = [real, twins].map((facts) => facts.counts.bets.weighted.sum(["street", "size", "group"]));
  const answers = [real, twins].map((facts) => facts.counts.answers.weighted.sum(["street", "size", "did", "group"]));
  return {
    distances: [
      { what: "antes del flop, con 20 ciegas o más", ...measure(starts(0)) },
      { what: "antes del flop, con menos de 20 ciegas", ...measure(starts(1)) },
      { what: "después del flop, con varios rivales", ...measure(far(several)) },
    ],
    boxes: BOXES.map((name, box) => ({ name, n: mine[box].n, real: sharesOf(mine[box].did, one),
      twins: sharesOf(theirs[box].did, one) })),
    shown: ["de menos de 0.9 botes", "de 0.9 o más"].map((name, big) => (
      { name, parts: STRENGTHS, real: sharesOf(shown[0][big], one), twins: sharesOf(shown[1][big], one) }
    )),
    sizes: ["flop", "turn", "river"].map((name, street) => {
      const used = bets.map((all) => sharesOf(all[street], one)), folds = answers.map((all) => all[street].map((did) =>
        sharesOf(did, one)?.[0] ?? null));
      return { name, sizes: SIZES.map((size, k) => ({ size, bets: used.map((list) => list?.[k] ?? null),
        folds: folds.map((list) => list[k]) })) };
    }),
  };
}

/**
 * The whole answer: `ok` is false if a limit fails, null if none does but there are too few hands for some of them, and
 * if not, true;
 * and `near`, if one of those that pass could have failed.
 */
export function answerOf(must) {
  const those = (which) => must.filter(({ ok }) => ok === which).map(({ what }) => what), failed = those(false),
    unknown = those(null);
  return { ok: failed.length > 0 ? false : unknown.length > 0 ? null : true, near: must.some(({ ok, near }) => ok
    && near), failed, unknown };
}
/** If all that fails is how much players differ, there is something that can be done, once. */
export const failsOnlyInSpread = (must) => {
  const failed = must.filter(({ ok }) => ok === false);
  return failed.length > 0 && failed.every(({ more }) => more?.kind !== undefined && more.real > more.twins);
};

/**
 * How much each person has to move, in logits, for players to differ as much as real ones: `{ enters, folds }`. What a
 * logit moves is
 * about p · (1 − p). `before` is what they moved already, and how much they differed without moving.
 */
export function moveFor(real, twins, before = null) {
  const step = (what) => {
    const { spread, mean } = twins[what], wanted = Math.max(0, real[what].spread ** 2 - spread ** 2), p = mean / 100;
    if (before === null) return Math.sqrt(wanted) / (100 * p * (1 - p));
    // From the second time on it is known what a move does.
    const did = spread ** 2 - before.twins[what].spread ** 2,
      asked = real[what].spread ** 2 - before.twins[what].spread ** 2;
    return did > 0 && asked > 0 ? before.move[what] * Math.sqrt(Math.min(4, asked / did)) : before.move[what];
  };
  return { enters: step("enters"), folds: step("folds") };
}

// --- How likely
// ----------------------------------------------------------------------------------------------------------

/**
 * How much likelier some classes make each decision than others do. `mine` and `theirs` have the logarithm of each
 * player; `decisions`,
 * how many he took, and `groups`, his group.
 */
export function likelier(what, limit, { mine, theirs, decisions, groups }, half = 1) {
  const off = new Float64Array(GROUPS), all = new Float64Array(GROUPS);
  for (let p = 0; p < decisions.length; p++) {
    if (decisions[p] === 0) continue;
    off[groups[p]] += mine[p] - theirs[p];
    all[groups[p]] += decisions[p];
  }
  const { points, margin } = withMargin((w) => { const n = dot(all, w); return n > 0 ? dot(off, w) / n : null; }, half);
  return verdict(what, limit, { points, margin }, { atLeast: true, n: sum(all) });
}
