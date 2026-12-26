// The four questions of the plan, and the limits that decide each one. They were written before anybody saw the data: a
// number of LIMITS or of WORTH only changes if it changes in the plan too, and never after looking at the results.
//
// The number decides, not its margin. If the limit is inside the margin, the answer says `near`, and a yes that is near asks for
// measured people too.
import { bettorsOf, inCells, leadsOf } from "./bets.mjs";
import { FOUR, NINE_TOGETHER, TEN } from "./people.mjs";
import { GROUPS } from "./players.mjs";
import { OF_WHAT_IS_DONE, only, sevenOf, weightsOf } from "./rivers.mjs";
import { LIKE_PEOPLE, LIKE_STRONG, shareOf } from "./tally.mjs";

export const LIMITS = {
  /**
   * Before believing anything: how far from what is known, in points; the hands that a site can skip, out of 100; how many
   * players have to have so many hands; and the cards that have to be seen, out of 100.
   */
  checks: { apart: 0.2, skipped: 2, players: 1000, hands: 100, seen: 95 },
  /**
   * Big blinds in each hundred hands; answers that a box needs, and those that it needs in a single site; how much the table can be
   * off, in all; from how many points less than the nine to how many more it has been tried that they fold to the other bets; and how
   * many of those who make most of these bets are taken out, to see if the answer hangs on them.
   */
  smallBet: { total: 1, answers: 400, ofASite: 50, error: 0.8, tried: [-25, 17], most: 10 },
  /** The most that a number of what is done can be off, how much nearer other weights have to be, and how many times each number needs. */
  lastRound: { worst: 17, nearer: 2, times: 1000 },
  /**
   * How far the nine can be from people: after the flop, and there only when there is a bet in front, each one with a second limit;
   * and before the flop. How much players can differ in how often they fold to a bet, and in how often they enter. And what is needed.
   */
  exam: { far: 8, veryFar: 12, facing: 12, veryFacing: 18, before: 15, folds: 15, enters: 18, decisions: 1000, players: 300 },
  /** Of each hundred players, how many have to look like people after 25 hands. */
  reading: { enough: 45, some: 25, players: 1000 },
};
/** With made-up hands there are few of everything, and nothing is asked for: they are there to try the program. */
export const NO_LEAST = {
  ...LIMITS, smallBet: { ...LIMITS.smallBet, answers: 1, ofASite: 1 }, lastRound: { ...LIMITS.lastRound, times: 1 },
  exam: { ...LIMITS.exam, decisions: 100, players: 1 }, reading: { ...LIMITS.reading, players: 1 },
};

const sum = (list) => list.reduce((a, b) => a + b, 0);
const minus = (a, b) => a.map((x, g) => x - b[g]);
/** A share of `shareOf`, out of 100. */
export const outOf100 = ({ share, margin }) => ({ points: 100 * share, margin: 100 * margin });
/** Whether a limit is inside the margin of a number. */
const isNear = ({ points, margin }, limit) => margin !== null && Math.abs(points - limit) <= margin;
/** The answers of the first two questions with which something goes on in the plan; and those that settle the first one. */
const YES = new Set(["stays", "some", "weights"]), SETTLED = new Set(["stays", "some", "off"]);
/** Whether an answer needs measured people: because it says so, or because it says yes by a little, and with them it has to be seen. */
export const asksForPeople = ({ decision, near }) => decision === "measured" || (near && YES.has(decision));

// --- How far two behaviours are ----------------------------------------------------------------------------------------

/**
 * How many times more or less, of each hundred, people do something than what was foreseen. In a box it is the largest difference
 * between what was done and what was foreseen; in several, the mean of theirs by how much they weigh. Each box has `whole`, what its
 * decisions weigh by group of players, and `off`, for each thing that can be done, what was done minus what was foreseen. Null if
 * there are none.
 */
export function distanceOf(boxes) {
  if (boxes.length === 0) return null;
  const part = new Float64Array(GROUPS), whole = new Float64Array(GROUPS);
  const each = boxes.map((box) => {
    const shares = box.off.map((off) => outOf100(shareOf(off, box.whole))), far = shares.map(({ points }) => Math.abs(points));
    const which = far.indexOf(Math.max(...far)), sign = Math.sign(shares[which].points);
    for (let g = 0; g < GROUPS; g++) {
      part[g] += sign * box.off[which][g];
      whole[g] += box.whole[g];
    }
    return { points: far[which], margin: shares[which].margin };
  });
  return { ...outOf100(shareOf(part, whole)), each, part, whole };
}

// --- 1. Is the small bet worth it? -------------------------------------------------------------------------------------

/**
 * What the smallest bet is worth in each of the eight boxes, in big blinds: `level + folds · F − raises · R − others · G`. F and R are
 * the folds and the raises of each hundred answers, and G, how many points less than the nine they fold to the other bets of the flop
 * and the turn: the bot goes on betting after they call, and who calls that too makes it lose. If they fold more it wins no more, so G
 * is never below 0. The rest is what happens in the laboratory, against the nine: how many of these bets the bot makes in a hundred
 * hands (`times`), how often they fold and raise (`nine`), and how often who answers has the lead (`leads`). `chances`: in the made-up
 * hands of the nine, how often in a hundred it could be made.
 */
export const WORTH = [
  { times: 1.99, level: -0.11, folds: 0.012, raises: 0.017, others: 0.039, nine: [46, 3], leads: 0, chances: 1.53 },
  { times: 1.21, level: 0.22, folds: 0.03, raises: 0.029, others: 0, nine: [44, 6], leads: 0.63, chances: 4.27 },
  { times: 0.14, level: 0.66, folds: 0.064, raises: 0.057, others: 0.007, nine: [38, 8], leads: 0.19, chances: 1.09 },
  { times: 0.15, level: 0, folds: 0.019, raises: 0.023, others: 0.014, nine: [25, 13], leads: 0.02, chances: 1 },
  { times: 0.27, level: 0.04, folds: 0.031, raises: 0.026, others: 0.024, nine: [28, 10], leads: 0.07, chances: 1.91 },
  { times: 0.27, level: 0.63, folds: 0.086, raises: 0.056, others: 0.03, nine: [28, 11], leads: 0.08, chances: 3.3 },
  { times: 0.09, level: 0.83, folds: 0.057, raises: 0.088, others: 0.023, nine: [42, 5], leads: 0.77, chances: 1.6 },
  { times: 0.05, level: 0.6, folds: 0.037, raises: 0.084, others: 0, nine: [23, 10], leads: 0.12, chances: 1.22 },
];
/** Whose answers count in a box, the first ones that are enough: those of the plan, those of everybody, or those to other small bets. */
const SOURCES = ["both", "everybody", "quarter"];

/**
 * What the bet is worth with these answers. There are two ways to count them: as they are, or (`second`) those of the nine in
 * the laboratory and, on top, how much people differ from them in the same situations. A box where it is not worth more than
 * nothing is off, unless `on` says which ones count. `others` has the folds to the other bets: what they weigh by group of players
 * (`whole`) and how many more there are than those of the nine (`off`); without it, as many.
 */
export function worthOf(cells, second, on = null, others = null) {
  const moves = new Float64Array(GROUPS), there = new Set(), rest = others === null ? 0 : shareOf(others.off, others.whole).share;
  const spread = (list, groups) => (groups > 1 ? 1.96 * Math.sqrt((groups / (groups - 1)) * sum(list.map((x) => x * x))) : Infinity);
  let total = 0;
  const each = cells.map((answers, c) => {
    if (answers === null) return null;
    const { times, level, nine, ...worth } = WORTH[c], { whole, said } = answers, all = sum(whole), move = new Float64Array(GROUPS);
    let value = level;
    const [folds, raises] = ["folds", "raises"].map((what, i) => {
      const yes = second ? minus(answers[what], said[what]) : answers[what], share = sum(yes) / all;
      const rate = 100 * share + (second ? nine[i] : 0), much = what === "folds" ? worth.folds : -worth.raises;
      value += much * rate;
      for (let g = 0; g < GROUPS; g++) move[g] += (100 * much * (yes[g] - share * whole[g])) / all;
      return rate;
    });
    if (rest < 0) {
      const weight = sum(others.whole);
      value += 100 * worth.others * rest;
      for (let g = 0; g < GROUPS; g++) move[g] += (100 * worth.others * (others.off[g] - rest * others.whole[g])) / weight;
    }
    const counts = on === null ? value > 0 : on[c];
    const groups = [...whole.keys()].filter((g) => whole[g] > 0 || (rest < 0 && others.whole[g] > 0));
    if (counts) {
      total += times * value;
      for (const g of groups) {
        moves[g] += times * move[g];
        there.add(g);
      }
    }
    return { folds, raises, value, margin: spread(move, groups.length), on: counts };
  });
  return { total, margin: there.size > 0 ? spread(moves, there.size) : 0, each };
}

/**
 * The first answer. `people` and each of `sites` have:
 *   - `cells`: for each of the eight boxes, the answers of each of SOURCES: how many there are (`n`), what they weigh, how many are
 *     folds and raises, and how many the nine would have made (`said`), by group of players.
 *   - `others`: the folds to the other bets, as `worthOf` takes them, or null if they are not enough.
 * And `people`, besides, `rows`, the answers one by one (bets.mjs), and `chances`, how often in a hundred hands the bot could bet.
 */
export function smallBet({ cells, others, rows = null, chances = null }, sites, limits = LIMITS.smallBet) {
  const from = cells.map((list) => list.findIndex(({ n }) => n >= limits.answers)), used = cells.map((list, c) => list[from[c]] ?? null);
  const ways = [worthOf(used, false, null, others), worthOf(used, true, null, others)], way = ways[1].total < ways[0].total ? 1 : 0;
  const { total, each } = ways[way], margin = Math.hypot(ways[way].margin, limits.error), on = each.map((cell) => cell?.on ?? false);
  const reaches = (worth) => worth >= limits.total;

  const bySite = Object.entries(sites).map(([site, theirs]) => {
    const own = used.map((all, c) => (all !== null && theirs.cells[c][from[c]].n >= limits.ofASite ? theirs.cells[c][from[c]] : all));
    const { total: worth, margin: room } = worthOf(own, way === 1, on, theirs.others ?? others);
    const answers = sum(theirs.cells.map(([both]) => both.n));
    return { site, answers, total: worth, margin: room, counts: answers >= limits.answers };
  });
  const enough = bySite.filter(({ counts }) => counts), fails = 2 * enough.filter((one) => one.total <= 0).length > enough.length;

  /** The same with the answers counted in another way, for what may not be so against the bot. */
  const again = (weigh) => {
    const some = inCells(rows, weigh);
    return worthOf(used.map((all, c) => (from[c] === 0 && some[c].n >= limits.ofASite ? some[c] : all)), way === 1, null, others).total;
  };
  const makers = bettorsOf(rows ?? []), most = makers.slice(0, limits.most), names = new Set(most.map(([who]) => who));
  const leads = leadsOf(rows ?? []);
  /** What an answer counts for if who has the lead comes out as often as against the bot. */
  const asInTheLab = (c, _, leading) => {
    const real = leads[c], wanted = WORTH[c].leads;
    return real > 0 && real < 1 ? (leading ? wanted / real : (1 - wanted) / (1 - real)) : 1;
  };
  const looks = makers.length === 0 ? null : {
    makers: makers.length, share: (100 * sum(most.map(([, weight]) => weight))) / sum(makers.map(([, weight]) => weight)),
    without: again((_, who) => (names.has(who) ? 0 : 1)), leading: again(asInTheLab),
    fewChips: again((c, who, leading, deep) => (deep === 0 ? 1 : 0)), leads,
  };

  const rest = others && outOf100(shareOf(others.off, others.whole)), [least, top] = limits.tried;
  // In the boxes without enough answers they could be those of the nine: if with that it would pay, what is missing is answers.
  const less = Math.min(0, rest?.points ?? 0);
  const asTheNine = ({ level, folds, raises, others: more, nine }) => level + folds * nine[0] - raises * nine[1] + more * less;
  const could = total + sum(WORTH.map((box, c) => (used[c] === null ? box.times * Math.max(0, asTheNine(box)) : 0)));
  const pays = reaches(total), loses = each.map((cell) => cell !== null && !cell.on && cell.value + cell.margin < 0);
  let decision;
  if (rest === null) decision = null;
  else if (rest.points < least || rest.points > top) decision = "measured";
  else if (!pays && reaches(could)) decision = null;
  else if (looks !== null && reaches(looks.without) !== pays) decision = null;
  else if (!pays || fails) decision = "off";
  else decision = used.some((answers, c) => answers === null || loses[c]) ? "some" : "stays";
  return {
    decision, near: SETTLED.has(decision) && isNear({ points: total, margin }, limits.total),
    total, margin, way, pays, fails, could, rest, looks,
    apiece: on.some(Boolean) ? total / sum(WORTH.map(({ times }, c) => (on[c] ? times : 0))) : null,
    // With fewer chances than those that the nine give, the bot bets less. With more, it does not bet more than in the laboratory.
    here: chances && total * Math.min(1, sum(chances) / sum(WORTH.map((box) => box.chances))),
    ways: ways.map((one) => ({ total: one.total, margin: one.margin })),
    cells: used.map((answers, c) => ({
      from: SOURCES[from[c]] ?? null, n: (answers ?? cells[c][0]).n, on: on[c], loses: loses[c],
      near: each[c] !== null && isNear({ points: each[c].value, margin: each[c].margin }, 0),
      nine: answers && ["folds", "raises"].map((what) => (100 * sum(answers.said[what])) / sum(answers.whole)),
      ways: ways.map((one) => one.each[c]),
    })),
    sites: bySite,
  };
}

// --- 2. Whom does the last round copy? -----------------------------------------------------------------------------------

/** Every way of sharing ten tenths out among some people, with one at least for each: for four, eighty-four. */
export function mixtures(people, tenths = 10) {
  if (people === 1) return [[tenths / 10]];
  const first = Array.from({ length: tenths - people + 1 }, (_, k) => k + 1);
  return first.flatMap((some) => mixtures(people - 1, tenths - some).map((rest) => [some / 10, ...rest]));
}

/**
 * `rows` are those of rivers.mjs, and `sites`, where the cards are seen. Equal parts go first, because they are what the laboratory
 * has measured: other weights are only looked for if those do not do. The players to adjust with choose them, and those to test with
 * judge, if they are enough. The two numbers of the bluffs are told and do not decide: what the bot wins hardly hangs on them.
 */
export function lastRound(rows, sites, limits = LIMITS.lastRound) {
  const equal = sevenOf(rows, only(FOUR), sites);
  const whose = equal.times.map(([adjust, test]) => (test >= limits.times ? "test" : adjust + test >= limits.times ? "everybody" : null));
  const judge = ({ times, whole, done, said, cards }, half = 1) => { // the odd groups are those to test with
    const numbers = whose.map((who, k) => {
      if (who === null || (who === "test" && times[k][half] === 0)) return null;
      const theirs = (list) => (who === "everybody" ? list : list.map((x, g) => (g % 2 === half ? x : 0)));
      const [weigh, yes, foreseen] = [whole[k], done[k], said[k]].map(theirs), off = minus(yes, foreseen);
      const { points, margin } = outOf100(shareOf(off, weigh)), n = who === "everybody" ? sum(times[k]) : times[k][half];
      const [real, copied] = [yes, foreseen].map((list) => (100 * sum(list)) / sum(weigh));
      return { who, n, real, said: copied, points: Math.abs(points), margin, whole: weigh, off };
    });
    const known = numbers.slice(0, OF_WHAT_IS_DONE).filter((one) => one !== null);
    const worst = known.length > 0 ? known.reduce((a, b) => (b.points > a.points ? b : a)) : null;
    const distance = distanceOf(known.map((one) => ({ whole: one.whole, off: [one.off] })));
    return { numbers, worst, distance, cards, fits: worst !== null && worst.points <= limits.worst };
  };
  const everybody = [...TEN.keys()], judgeOf = (who, half) => judge(sevenOf(rows, who, sites), half);
  const now = judge(equal), ofTen = weightsOf(rows, everybody), alone = everybody.map((k) => judgeOf(only([k])));
  // The nearest one of those that do; if none does, the nearest one.
  const better = (a, b) => (a.fits === b.fits ? a.distance.points < b.distance.points : a.fits);
  const none = now.worst === null || judge(equal, 0).worst === null, equally = [FOUR.map(() => 1 / FOUR.length)];
  const tries = (none ? equally : mixtures(FOUR.length)).map((weights) => ({ weights, ...(none ? null : judgeOf(only(FOUR, weights), 0)) }));
  const tried = tries.reduce((best, one) => (better(one, best) ? one : best)).weights;
  const moved = judgeOf(only(FOUR, tried));
  const nearer = now.distance && outOf100(shareOf(minus(now.distance.part, moved.distance.part), now.distance.whole));

  let decision = null, near = false;
  if (now.worst !== null) {
    if (!now.fits) decision = moved.fits && nearer.points >= limits.nearer ? "weights" : "measured";
    else if (now.numbers.slice(0, OF_WHAT_IS_DONE).every((one) => one !== null)) decision = "stays"; // if one is missing, nobody knows
    const other = isNear(moved.worst, limits.worst) || (moved.fits && isNear(nearer, limits.nearer));
    near = decision !== null && (isNear(now.worst, limits.worst) || (!now.fits && other));
  }
  const best = alone.reduce((least, one, k) => (one.distance?.points < alone[least].distance?.points ? k : least), 0);
  return {
    decision, near, tried, now, moved, nearer, nine: judgeOf(null), ten: { ...judgeOf(only(everybody, ofTen)), weights: ofTen },
    best: now.distance === null ? null : { person: best, ...alone[best] },
  };
}

// --- 3. With whom is the bot measured? -----------------------------------------------------------------------------------

/** What a row of the people would do in the forty boxes, against what was done, in the shape that `distanceOf` takes. */
export const against = (boxes, row) => boxes.map(({ n, whole, done, said }) => (
  { n, whole, off: done.map((list, did) => minus(list, said[row][did])) }
));
/** The first box of after the flop, and the first one of those where there is a bet in front. They count if they have enough decisions. */
export const AFTER_THE_FLOP = 4, FACING_A_BET = 16;
export const enoughOf = (boxes, least, from = AFTER_THE_FLOP, to = Infinity) => boxes.filter(({ n }, k) => k >= from && k < to && n >= least);

/**
 * `boxes` are the forty, with all the players; `spreads`, how much they differ in how often they fold to a bet and in how often they
 * enter (`Ledger.spread`); and `asked`, if another question needs measured people. The worst of all that is looked at decides: what
 * is done when nobody has bet, or a mean of people who are all different, can hide the rest.
 */
export function exam(boxes, { folds = null, enters = null }, asked, limits = LIMITS.exam) {
  const all = against(boxes, NINE_TOGETHER), far = (...range) => distanceOf(enoughOf(all, limits.decisions, ...range)), distance = far();
  const spread = (one) => (one !== null && one.players >= limits.players ? { points: one.spread, margin: null } : null);
  const looks = [
    ["after", distance, limits.far, limits.veryFar], ["facing", far(FACING_A_BET), limits.facing, limits.veryFacing],
    ["before", far(0, AFTER_THE_FLOP), limits.before], ["folds", spread(folds), limits.folds], ["enters", spread(enters), limits.enters],
  ].map(([what, one, limit, second = null]) => {
    const { points, margin } = one ?? { points: null, margin: null };
    const over = points === null || points <= limit ? 0 : second !== null && points > second ? 2 : 1;
    const near = points !== null && [limit, second].some((one) => one !== null && isNear({ points, margin }, one));
    return { what, points, margin, limit, second, over, near };
  });
  const over = Math.max(...looks.map((one) => one.over), asked ? 1 : 0), close = looks.some((one) => one.near);
  const unknown = looks.some(({ points }) => points === null);
  const decision = over > 0 ? [null, "measured", "strict"][over] : unknown ? null : close ? "measured" : "stays";
  return { decision, near: decision !== null && close, distance, looks, boxes: enoughOf(all, limits.decisions).length };
}

// --- 4. Does the bot tell who is a person? ---------------------------------------------------------------------------------

/** `reads` are the players by what the bot thinks of them with 25 hands, and by group: each one counts once. */
export function reading(reads, limits = LIMITS.reading) {
  const whole = reads[0].map((_, g) => reads[0][g] + reads[1][g] + reads[2][g]), players = sum(whole);
  if (players === 0) return { decision: null, near: false, players, people: null, strong: null };
  const people = outOf100(shareOf(reads[LIKE_PEOPLE], whole)), strong = outOf100(shareOf(reads[LIKE_STRONG], whole));
  const decision = players < limits.players ? null : people.points >= limits.enough ? "enough" : people.points >= limits.some ? "some" : "rows";
  return { decision, near: [limits.enough, limits.some].some((limit) => isNear(people, limit)), players, people, strong };
}
