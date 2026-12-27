// All the figures of the report, out of the sums of the two rounds: the checks, the four answers and what is behind each one.
// They go to cifras.json as they are, and the report is written with them and nothing else.
import {
  AFTER_THE_FLOP, against, asksForPeople, distanceOf, enoughOf, exam, lastRound, LIMITS, NO_LEAST, outOf100, reading, smallBet, worthOf,
} from "./answers.mjs";
import { FOUR, FOUR_TOGETHER, NINE, NINE_TOGETHER, TEN } from "./people.mjs";
import { SITES } from "./phh.mjs";
import { classOf, GROUPS } from "./players.mjs";
import { FOLD, RAISE } from "./replay.mjs";
import { isYes, numberOf, OF_WHAT_IS_DONE, SEVEN, SHOWN, STRENGTHS } from "./rivers.mjs";
import { DONE, SAID } from "./situations.mjs";
import {
  BOTH, BOXES, CALLED, CELLS, INVENTED, LIKE_PEOPLE, LIKE_STRONG, LISTS, LOST, MANY_HANDS, MOMENTS, ratesOf, REAL, rowOf, shareOf, SIZES,
  SMALLEST_BET, TALLIES, UP_TO_QUARTER, UP_TO_THIRD,
} from "./tally.mjs";

/** The levels of the tables, by their class (players.mjs). */
const LEVELS = ["baratas", "medianas", "caras"];
/** With fewer hands than these nobody can tell who a player is like. */
const KNOWN_AFTER = 75;
/** To see how much players differ from each other: the bets that each one has to have answered, and the hands. */
const BETS_ANSWERED = 20, HANDS_PLAYED = 30;
/** The twelve rows of `People`: each of the ten, the four together and the nine together. */
const ROWS = [...TEN.keys(), FOUR_TOGETHER, NINE_TOGETHER];

const sum = (list) => list.reduce((a, b) => a + b, 0);
const plus = (lists) => lists[0].map((_, g) => lists.reduce((all, list) => all + list[g], 0));
/** Some numbers as shares of a hundred, or null if there is nothing. */
const shares = (row) => (sum(row) > 0 ? row.map((x) => (100 * x) / sum(row)) : null);
/** A share with its margin, or none if there is nothing to share. */
const shareIn = (part, all) => (sum(all) > 0 ? outOf100(shareOf(part, all)) : { points: null, margin: null });

// --- The sums, in the shape that answers.mjs takes --------------------------------------------------------------------------

/** The forty boxes: how many decisions, what they weigh by group, what was done, and what each row of the people would do. */
function boxesOf({ boxes, times }, where = {}) {
  const n = times.sum(["box"], where), sums = boxes.sum(["box", "who", "did", "group"], where);
  return sums.map((rows, k) => ({ n: n[k], whole: plus(rows[DONE]), done: rows[DONE], said: rows.slice(SAID) }));
}

/** The answers to the small bets in the eight boxes, from each of the sources of answers.mjs. */
function answersOf({ small }, foreseen) {
  const sides = ["cell", "did", "group"], sources = [{ bet: SMALLEST_BET, who: BOTH }, { bet: SMALLEST_BET }, { bet: UP_TO_QUARTER, who: BOTH }];
  const from = sources.map((where) => ({
    n: small.times.sum(["cell"], where), real: small.weighted.sum(sides, where), said: foreseen.small.sum(sides, where),
  }));
  return CELLS.map((_, c) => from.map(({ n, real, said }) => ({
    n: n[c], whole: plus(real[c]), folds: real[c][FOLD], raises: real[c][RAISE], said: { folds: said[c][FOLD], raises: said[c][RAISE] },
  })));
}

/** How much more they fold to the other bets of the flop and the turn than the nine would. With few of them nobody knows. */
function othersOf(foreseen, least) {
  const [times, whole, folds, said] = foreseen.others.sum(["what", "group"]);
  return sum(times) >= least ? { whole, off: folds.map((x, g) => x - said[g]) } : null;
}

/** In a hundred hands of somebody, how often the bot could make the smallest bet if it was in his place, in each of the eight boxes. */
function chancesOf({ chances, tallies }) {
  const [hands] = tallies.weighted.sum(["tally"]);
  return hands > 0 ? chances.sum(["cell"]).map((times) => (100 * times) / hands) : null;
}

// --- The checks ----------------------------------------------------------------------------------------------------------

/**
 * The same numbers that the laboratory worked out for the hands that go with the program, in its own way: with every player,
 * and without a least number of answers.
 */
export function labFigures(sums) {
  const foreseen = sums.foreseenIn(), everybody = boxesOf(foreseen), folks = boxesOf(foreseen, { folks: 1 });
  const answers = answersOf(sums.countsOf(), foreseen), reads = sums.ledger.readAt25({ groupOf: () => 0 }).sum(["read"]);
  const far = (boxes, row, ...range) => distanceOf(enoughOf(against(boxes, row), LIMITS.exam.decisions, ...range)).points;
  const five = folks.flatMap(({ whole, done, said }, k) => {
    const number = numberOf(k), did = [FOLD, RAISE].find((what) => isYes(number, what));
    return number < 0 ? [] : [{ n: sum(whole), off: Math.abs(sum(done[did]) - sum(said[FOUR_TOGETHER][did])) }];
  });
  const bets = (which) => {
    const some = answers.map((list) => (list[which].n > 0 ? list[which] : null));
    return [false, true].map((second) => worthOf(some, second).total);
  };
  return {
    nine: far(everybody, NINE_TOGETHER), four: far(everybody, FOUR_TOGETHER), folks: far(folks, NINE_TOGETHER),
    before: far(everybody, NINE_TOGETHER, 0, AFTER_THE_FLOP), lastRound: (100 * sum(five.map(({ off }) => off))) / sum(five.map(({ n }) => n)),
    smallBet: bets(0), smallBetEverybody: bets(1), people: shares(reads)[LIKE_PEOPLE],
  };
}

/** Whether the hands that go with the program give what is known of them. `known` has what came out of each set, and what had to. */
function checkKnown(known) {
  const right = (got, wanted) => [wanted].flat().every((x, k) => Math.abs([got].flat()[k] - x) <= LIMITS.checks.apart);
  const ok = known && known.every((set) => Object.entries(set.right).every(([what, wanted]) => right(set.got[what], wanted)));
  return { check: 1, ok, sets: known };
}

/**
 * The first two checks, that can be made before looking at how people play. `checks` are those of reading.mjs, and `out`, the
 * sites that are left out because they skip too many hands. There are never enough made-up hands in a folder.
 */
export function firstChecks({ known, checks, out, madeUp = false }) {
  const failing = checks.filter(({ check, ok }) => ok === false && !(madeUp && check === "a"));
  return [checkKnown(known), { check: 2, ok: failing.length === 0, failing, out }];
}

/** The last check: how many of those that bet at the end and were called show their cards. And the same of who called and lost. */
function cardsSeen(counts) {
  const [bettors, losers] = [CALLED, LOST].map((who) => {
    const [not, yes] = counts.cards.sum(["seen"], { who });
    return { n: not + yes, seen: not + yes > 0 ? (100 * yes) / (not + yes) : null };
  });
  return { bettors, losers };
}

// --- What is behind the answers --------------------------------------------------------------------------------------------

/** Each of the forty boxes, and whether people do there something that none of the nine does. */
function boxFigures(boxes, least) {
  const versus = against(boxes, NINE_TOGETHER);
  return boxes.map(({ n, done, said }, k) => {
    const real = shares(done.map(sum)), of = (row) => shares(said[row].map(sum)), nine = NINE.map(of);
    const isOutside = (x, did) => { const theirs = nine.map((row) => row[did]); return x < Math.min(...theirs) || x > Math.max(...theirs); };
    const { points = null, margin = null } = n > 0 ? distanceOf([versus[k]]) : {};
    return {
      name: BOXES[k], n, real, pred: TEN.map((_, row) => of(row)), four: of(FOUR_TOGETHER), nine: of(NINE_TOGETHER),
      points, margin, outside: n > 0 && real.some(isOutside), enough: n >= least,
    };
  });
}

/** How far everybody is, seen in several ways. `far(boxes, row)`: the distance to one of the rows of the people. */
function distancesOf(foreseen, boxes, far) {
  // By the chips there are no groups, and so no margins.
  const [fewChips, manyChips] = foreseen.stacks.sum(["deep", "box", "who", "did"]).map((list) => {
    const some = list.slice(AFTER_THE_FLOP).filter((rows) => sum(rows[DONE]) > 0);
    const off = some.map((rows) => Math.max(...rows[DONE].map((x, did) => Math.abs(x - rows[SAID + NINE_TOGETHER][did]))));
    return some.length > 0 ? (100 * sum(off)) / sum(some.map((rows) => sum(rows[DONE]))) : null;
  });
  const decisions = sum(boxes.map(({ n }) => n));
  return {
    afterTheFlop: ROWS.map((row) => far(boxes, row)), beforeTheFlop: far(boxes, NINE_TOGETHER, 0, AFTER_THE_FLOP),
    folks: far(boxesOf(foreseen, { folks: 1 }), NINE_TOGETHER), fewChips, manyChips,
    never: foreseen.never.sum(["person"]).map((times) => (decisions > 0 ? (100 * times) / decisions : null)),
  };
}

/** What was done in the seven numbers of the last street: how many times, and what the yes and the no weigh. */
function sevenFigures(foreseen, whereSeen) {
  const [all, seen] = [foreseen, whereSeen].map(({ seven }) => seven.sum(["folks", "number", "yes", "what"]));
  const of = (which) => SEVEN.map((name, k) => {
    const from = k < OF_WHAT_IS_DONE ? all : seen;
    const [no, yes] = [0, 1].map((did) => plus(which.map((folks) => from[folks][k][did])));
    return { name, n: no[0] + yes[0], real: [yes[1], no[1]] };
  });
  return { everybody: of([0, 1]), folks: of([1]) };
}

/** How the bot takes people at each moment, out of 100, each time that it happens. `half`: 1, only the players to test with. */
function readsOf({ reads }, { half, ...where }) {
  const some = half === undefined ? {} : { group: Array.from({ length: GROUPS / 2 }, (_, k) => 2 * k + half) };
  const n = reads.times.sum(["moment"], half === undefined ? where : { ...where, half });
  const groups = reads.weighted.sum(["moment", "read", "group"], { ...where, ...some });
  return MOMENTS.map((hands, m) => {
    if (n[m] === 0) return { hands, n: 0 };
    const all = plus(groups[m]);
    return { hands, n: n[m], people: shareIn(groups[m][LIKE_PEOPLE], all), strong: shareIn(groups[m][LIKE_STRONG], all) };
  });
}

/** What people do with each size of bet: how they answer, and which ones they make. */
function sizesOf({ answers, bets }) {
  const [n, made] = [answers, bets].map(({ times }) => times.sum(["street", "size"]));
  const did = answers.weighted.sum(["street", "size", "did"]), used = bets.weighted.sum(["street", "size"]);
  return ["flop", "turn", "river"].map((street, s) => ({
    street,
    sizes: SIZES.map((size, k) => ({ size, answers: n[s][k], did: shares(did[s][k]), bets: made[s][k], used: shares(used[s])?.[k] ?? null })),
  }));
}

/** How the smallest bets are answered in the eight boxes, and those of up to a third of the pot. */
function smallFigures({ small }) {
  const of = (where) => {
    const n = small.times.sum(["cell"], where), did = small.weighted.sum(["cell", "did"], where);
    return CELLS.map((name, c) => ({ name, n: n[c], real: did[c] }));
  };
  return { everybody: of({ bet: SMALLEST_BET }), folks: of({ bet: SMALLEST_BET, who: BOTH }), upToAThird: of({ bet: UP_TO_THIRD }) };
}

/** The players of the main group: whom they are most like, whether those that look strong win more, and the rows of four styles. */
function playersOf(joined, players) {
  const like = TEN.map(() => 0);
  for (const row of joined.rows(players)) if (row.looked >= KNOWN_AFTER) like[row.like.indexOf(Math.max(...row.like))]++;
  const money = joined.moneyLater(players), [won, hands, many] = [0, 1, 2].map((what) => money.sum(["read", "group"], { what }));
  const styles = joined.styles(players).sum(["style", "what"]), LAST = TALLIES.length, all = sum(styles.map((row) => row[LAST]));
  return {
    like,
    money: { least: MANY_HANDS, reads: won.map((list, k) => ({ players: sum(many[k]), ...shareIn(list, hands[k]) })) },
    styles: styles.map((row) => ({ players: row[LAST], share: all > 0 ? (100 * row[LAST]) / all : 0, row: row[0] > 0 ? rowOf(row) : null })),
  };
}

/** What people do with each price of table: in all the hands, in the forty boxes, and as a row of nine numbers. */
function levelFigures({ level, main, counts: { real, tallies } }) {
  const n = real.times.sum(["box"]), did = real.weighted.sum(["box", "did"]), all = tallies.weighted.sum(["tally"]), some = all[0] > 0;
  return {
    everyHand: { level, main, boxes: BOXES.map((name, k) => ({ name, n: n[k], real: shares(did[k]) })) },
    row: { level, hands: tallies.times.sum(["tally"])[0], row: some ? rowOf(all) : null, rates: some ? ratesOf(all) : null },
  };
}

// --- All together --------------------------------------------------------------------------------------------------------

/**
 * Everything. `first` is what the first round gives, with the sites that were left `out`; `sums`, the second one; `rows`,
 * those of the last street; `bets`, the answers to the smallest bet one by one; `known`, what came out of the hands that go with the
 * program; `least`, the hands of each thousand that are in the sample; and `people`, which numbers the people have.
 */
export function figuresOf({ first, sums, rows, bets, known, least, people = "today", madeUp = false }) {
  const { players, reading: read, damaged, out } = first, limits = madeUp ? NO_LEAST : LIMITS;
  const inMain = ({ level }) => players.isMain(level), counts = sums.countsOf(inMain), foreseen = sums.foreseenIn();
  const sites = [...sums.sites.keys()].map((site) => {
    const theirs = sums.countsOf((folder) => folder.site === site && inMain(folder));
    return { site, counts: theirs, foreseen: sums.foreseenIn([site]), ...cardsSeen(theirs), read: sums.countsOf((folder) => folder.site === site).reading };
  });
  const bySite = (of) => Object.fromEntries(sites.map((one) => [one.site, of(one)]));
  const levels = LEVELS.map((level, k) => ({ level, main: players.main[k], counts: sums.countsOf((folder) => classOf(folder.level) === k) }));

  // The bluffs, and what who calls has, only count in the sites where those cards are seen.
  const enough = ({ seen }) => seen !== null && seen >= limits.checks.seen, often = players.withHands(limits.checks.hands);
  const seenIn = (who) => sites.filter((one) => enough(one[who])).map(({ site }) => site), indexes = (some) => new Set(some.map((site) => SITES.indexOf(site)));
  const checks = [
    ...firstChecks({ known, checks: read.checks(), out, madeUp }),
    { check: 3, ok: often >= limits.checks.players, players: often, apart: players.apart },
    {
      check: 4, ok: sites.every(({ bettors }) => bettors.n === 0 || enough(bettors)),
      sites: sites.map(({ site, bettors, losers }) => ({ site, bettors, losers })),
    },
  ];

  const boxes = boxesOf(foreseen), joined = sums.ledger.joined(players);
  const answered = (some, theirs) => ({ cells: answersOf(some, theirs), others: othersOf(theirs, limits.exam.decisions) });
  const inSites = bySite((one) => answered(one.counts, one.foreseen)), chances = chancesOf(counts), shown = seenIn("bettors");
  const bet = smallBet({ ...answered(counts, foreseen), rows: bets, chances }, inSites, limits.smallBet);
  const last = lastRound(rows, { bluffs: indexes(shown), losers: indexes(seenIn("losers")) }, limits.lastRound);
  const spreads = {
    folds: joined.spread("folded_to_bet", "faced_bet", BETS_ANSWERED), enters: joined.spread("entered", "hands", HANDS_PLAYED),
  };
  const measured = exam(boxes, spreads, [bet, last].some(asksForPeople), limits.exam);
  const told = reading(joined.readAt25(players).sum(["read", "group"]), limits.reading);
  const far = (some, row, from, to) => tidy(distanceOf(enoughOf(against(some, row), limits.exam.decisions, from, to))) ?? { points: null, margin: null };
  const { sample, ...hands } = foreseen.hands, prices = levels.map(levelFigures);
  const allReads = (list) => ({
    main: readsOf(counts, { list }), tested: readsOf(counts, { list, half: 1 }), many: readsOf(counts, { list, many: 1 }),
    byLevel: levels.map((one) => readsOf(one.counts, { list })), bySite: sites.map((one) => ({ site: one.site, moments: readsOf(one.counts, { list }) })),
  });

  return {
    madeUp, sites: sites.map(({ site }) => site), main: LEVELS.filter((_, k) => players.main[k]), apart: players.apart, sample: least / 1000, damaged,
    hands: {
      read: sum([...sums.folders.values()].map((folder) => folder.counts.reading.hands)), counted: sum(players.all),
      main: sum(players.all.filter((_, k) => players.main[k])), looked: sample, ...hands,
    },
    players: players.withHands(1, [...LEVELS.keys()]), leftOut: counts.notes, checks,
    smallBet: { ...bet, chances }, lastRound: { ...lastRoundFigures(last), cardsSeen: shown.length > 0 },
    exam: {
      ...measured, distance: tidy(measured.distance), spreads,
      bySite: sites.map((one) => ({ site: one.site, ...far(boxesOf(one.foreseen), NINE_TOGETHER) })),
    },
    read: told, people: TEN, numbers: people, folksAt25: told.people?.points,
    reading: bySite(({ read: { hands, skipped, repeated, antes, noChips, otherTables, counted } }) => (
      { hands, skipped, repeated, antes, noChips, otherTables, counted }
    )),
    boxes: boxFigures(boxes, limits.exam.decisions), small: smallFigures(counts), seven: sevenFigures(foreseen, sums.foreseenIn(shown)),
    distances: distancesOf(foreseen, boxes, far), everyHand: prices.map(({ everyHand }) => everyHand), sizes: sizesOf(counts), ...playersOf(joined, players),
    reads: allReads(INVENTED), readsWithReal: { list: LISTS[REAL], ...allReads(REAL) },
    rows: prices.map(({ row }) => row),
  };
}

/** A distance without what is only needed to add it to others. */
const tidy = (distance) => distance && { points: distance.points, margin: distance.margin };
/** The same with everything about the last round, and its tables with their names. */
function lastRoundFigures({ tried, now, moved, nine, ten, best, ...rest }) {
  const judged = ({ numbers, worst, distance, cards, fits }) => ({
    fits, worst: tidy(worst), distance: tidy(distance),
    numbers: numbers.map((one, k) => {
      const { who, n, real, said } = one ?? {};
      return { name: SEVEN[k], ...(one && { who, n, real, said, ...tidy(one) }) };
    }),
    cards: SHOWN.map((name, k) => ({ name, n: cards.times[k], real: shares([...cards.done[k]]), said: shares([...cards.said[k]]) })),
  });
  const named = (some, weights) => some.map((k, i) => ({ name: TEN[k], weight: weights[i] }));
  return {
    ...rest, tried: named(FOUR, tried), now: judged(now), moved: judged(moved), nine: judged(nine),
    ten: { ...judged(ten), weights: named([...TEN.keys()], ten.weights) }, best: best && { name: TEN[best.person], ...judged(best) },
    strengths: STRENGTHS,
  };
}
