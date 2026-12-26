// What a right program HAS to find in the hands of fake.mjs, and what fails when it does not.
//
//   node truth.mjs <folder of a set>                    reads the hands with ../phh.mjs and plays them again with ../replay.mjs
//   node truth.mjs <folder of a set> <report.json>      looks at the figures of the report about those hands
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { gunzipSync } from "node:zlib";
import { readZip } from "./fake/zip.mjs";

/** The hands of a set as they have to be read, its files and what there is to find. */
export function load(folder) {
  const read = (name) => fs.readFileSync(path.join(folder, name));
  return {
    truth: JSON.parse(read("truth.json").toString()),
    lines: gunzipSync(read("hands.jsonl.gz")).toString().split("\n").map((line) => JSON.parse(line)),
    files: readZip(read("hands.zip")),
  };
}

// --- The reader, hand by hand ---------------------------------------------------------------------------------------

const FOLDER = /(ABS|FTP|IPN|ONG|PS|PTY)-2009-07-01_2009-07-23_\d+NLH_OBFU\/.*\.phhs$/;
const NEAR = 1e-6;
const same = (a, b) => {
  if (typeof a === "number" && typeof b === "number") return a === b || Math.abs(a - b) <= NEAR;
  if (Array.isArray(a) && Array.isArray(b)) return a.length === b.length && a.every((x, i) => same(x, b[i]));
  if (a && b && typeof a === "object" && typeof b === "object") return Object.keys(a).every((key) => same(a[key], b[key]));
  return a === b;
};
const sorted = (pair) => (pair ? [...pair].sort((a, b) => a - b) : null);

/** What `replay` says before each decision, by its names and by mine. The chips are those that are left in front of each one. */
const BEFORE = { who: "who", street: "street", pot: "pot", winnable: "winnable", toCall: "owes", x: "share", stack: "chips", alive: "alive", rivals: "rivals", raises: "raises", leads: "leads", raised: "raised" };

/**
 * Reads every file with `parseFile`, plays the hands again with `replay` if it is given, and compares each one with what
 * it has to be. It gives what fails, with an example of each thing, and nothing if everything is right.
 */
export function checkReader({ parseFile, replay }, { lines, files }) {
  const wrong = new Map(), where = new Map();
  for (const line of lines) where.set(line.read.file, [...(where.get(line.read.file) ?? []), line]);
  const fail = (what, example) => {
    const seen = wrong.get(what) ?? wrong.set(what, { times: 0, example }).get(what);
    seen.times++;
  };
  let hands = 0;
  for (const { name, text } of files) {
    const site = name.match(FOLDER)?.[1];
    if (!site || text === null) continue; // the program has to leave those out, or it cannot open them
    const file = name.slice(name.lastIndexOf(`/${site}-`) + 1), wanted = where.get(file) ?? [];
    let got;
    try {
      got = [...parseFile(text, { file: name, site })];
    } catch (error) {
      fail(`el lector se para: ${error.message}`, file);
      continue;
    }
    if (got.length !== wanted.length) fail(`salen ${got.length < wanted.length ? "menos" : "más"} manos de las que hay`, `${file}: ${got.length} en vez de ${wanted.length}`);
    wanted.forEach(({ read, tag, before }, k) => {
      const hand = got[k], example = `${file}, mano ${read.index}${tag ? ` (${tag})` : ""}`;
      if (!hand) return;
      hands++;
      if ((hand.skipped ?? null) !== read.skipped) {
        fail(read.skipped ? `no se salta por «${read.skipped}» sino por «${hand.skipped ?? "nada"}»` : `se salta por «${hand.skipped}» una mano buena`, example);
        return;
      }
      for (const key of read.skipped ? ["index", "site"] : Object.keys(read)) {
        if (key === "file" || key === "skipped") continue;
        let [mine, other] = [read[key], hand[key]];
        if (key === "stacks") mine = mine.map((all) => all ?? Infinity);
        if (key === "shown") [mine, other] = [mine.map(sorted), other?.map(sorted)];
        if (key === "id") other = String(other);
        if (!same(mine, other)) fail(`${key} no es lo que tenía que ser`, `${example}: ${JSON.stringify(other)?.slice(0, 200)} en vez de ${JSON.stringify(mine).slice(0, 200)}`);
      }
      if (!replay || read.skipped || !before.length) return;
      const { skipped, decisions } = replay(hand);
      if (skipped || decisions.length !== before.length) {
        fail(`no se puede volver a jugar (${skipped ?? "otras decisiones"})`, example);
        return;
      }
      decisions.forEach((state, d) => {
        for (const [theirs, mine] of Object.entries(BEFORE)) {
          if (!same(before[d][mine] ?? Infinity, state[theirs])) fail(`${theirs} no es lo que había antes de decidir`, `${example}, decisión ${d + 1}: ${state[theirs]} en vez de ${before[d][mine] ?? Infinity}`);
        }
        const least = state.canRaise ? Math.min(state.minRaise, state.maxRaise) : null;
        if (!same(before[d].least, least)) fail("lo menos que se puede subir no es lo que era", `${example}, decisión ${d + 1}: ${least} en vez de ${before[d].least}`);
      });
    });
  }
  if (!hands) fail("no se ha leído ninguna mano", "");
  return [...wrong].map(([what, { times, example }]) => `Lectura: ${what} (${times} veces). Por ejemplo, ${example}`);
}

// --- The report --------------------------------------------------------------------------------------------------------

/**
 * What `check` looks at. If something is not there it says so ("Falta..."): what has not been looked at is not right yet.
 *
 *   reading   { PS: { hands, skipped: { "bad-cards": 3, ... }, repeated, antes, noChips, otherTables, counted }, ... }: all the hands of
 *             the files, those that are skipped by their reason, and those that count
 *   people    the names of the ten, in the order of the lists of below
 *   boxes     [{ name, n, real, pred, four, nine }], the forty of the plan: `n` decisions, and for what was done (`real`), for
 *             what each of the ten would do (`pred`, a list), and for the four and the nine together, three numbers: folds,
 *             checks or calls, and bets or raises. They can be sums or shares: only their proportion counts.
 *   players   [{ who, hands, tally, like }]: `who` is the FNV-1a of "site|name", `hands` those of the main group, `tally` the
 *             eleven counts of memory.rs by the names below, and `like` the sum of logarithms of each of the ten
 *   small     { everybody, folks }: for all the players, and for those that look like people, a list with the eight boxes of
 *             the smallest bet, with `n` and `real` as in the forty
 *   seven     the same with the seven numbers of the last street; there `real` is [yes, no]
 *   folksAt25 the share, out of a hundred, of players that look like people after 25 hands
 *   smallBet  { chances, rest, looks }: how often in a hundred hands the smallest bet could be made to those that look like people
 *             and fold enough, in each of the eight boxes; how many points more than the nine those fold to the other bets of the flop
 *             and the turn (`rest.points`); and how many players make them the smallest one (`looks.makers`), with the share of the
 *             ten who make the most (`looks.share`) and how often, from 0 to 1, who answers has the lead in each box (`looks.leads`)
 *   exam      { spreads: { folds, enters } }: how much players differ in how often they fold to a bet, with `least` bets or more, and
 *             in how often they enter, with `least` hands or more: `players`, `mean` and `spread`
 */
export const TALLY = ["hands", "entered", "raised", "faced", "folded", "reraised", "later", "bets", "facedBet", "foldedBet", "jammed"];
/** The same tallies with the names of memory.rs and with the short ones of the reference. */
const ALIASES = [
  ["hands", "entered", "raised", "faced_raise", "folded_to_raise", "reraised", "later_actions", "later_bets", "faced_bet", "folded_to_bet", "jammed"],
  ["hands", "entered", "raised", "fr", "ffr", "rr", "la", "lb", "fb", "ffb", "jam"],
];
const plain = (name) => name.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase();
const total = (row) => row.reduce((a, b) => a + b, 0);
const shares = (row) => (row && total(row) > 0 ? row.map((x) => (100 * x) / total(row)) : null);
const apart = (a, b) => Math.max(...a.map((x, k) => Math.abs(x - b[k])));
const say = (row) => row.map((x) => x.toFixed(1)).join(" / ");
const inBoxes = (n) => (n === 1 ? "una casilla" : `${n} casillas`);

function checkReading({ reading }, truth) {
  if (!reading) return ["Falta: cuántas manos se leen y se saltan en cada sitio."];
  const wrong = [];
  for (const [site, want] of Object.entries(truth.reading)) {
    const got = reading[site];
    if (!got) {
      wrong.push(`Lectura: no hay nada de ${site}, y tiene ${want.hands} manos.`);
      continue;
    }
    const names = { hands: "manos", repeated: "manos repetidas", antes: "manos con antes", noChips: "manos sin las fichas de alguien", otherTables: "manos de otras mesas", counted: "manos que cuentan" };
    for (const [key, name] of Object.entries(names)) {
      if (got[key] === undefined) wrong.push(`Falta: cuántas ${name} hay en ${site}.`);
      else if (got[key] !== want[key]) wrong.push(`Lectura: en ${site} salen ${got[key]} ${name} y son ${want[key]}.`);
    }
    for (const reason of new Set([...Object.keys(want.skipped), ...Object.keys(got.skipped ?? {})])) {
      const [a, b] = [got.skipped?.[reason] ?? 0, want.skipped[reason] ?? 0];
      if (a !== b) wrong.push(`Lectura: en ${site} se saltan ${a} manos por «${reason}» y son ${b}.`);
    }
  }
  return wrong;
}

function checkBoxes({ boxes }, truth) {
  if (!boxes) return ["Falta: lo que hizo la gente en las 40 casillas."];
  const wrong = [], byName = new Map(boxes.map((box) => [plain(box.name), box]));
  let unweighted = 0, looked = 0;
  truth.boxes.forEach((name, k) => {
    const box = byName.get(plain(name)), want = total(truth.real[k]), doubt = truth.doubt[k];
    if (!box) {
      if (want > doubt) wrong.push(`Casillas: falta «${name}», con ${want} decisiones.`);
      return;
    }
    if (box.n !== undefined && Math.abs(box.n - want) > doubt) {
      wrong.push(`Casillas: en «${name}» salen ${box.n} decisiones y son ${want}${doubt ? ` (o ${doubt} menos)` : ""}.`);
      return;
    }
    const got = shares(box.real), right = shares(truth.weighted[k]), room = 0.15 + (want ? (100 * doubt) / want : 0);
    if (right && !got && want > doubt) wrong.push(`Falta: lo que hizo la gente en «${name}».`);
    if (!got || !right) return;
    looked++;
    if (apart(got, right) <= room) return;
    if (apart(got, shares(truth.real[k])) <= room) unweighted++;
    else wrong.push(`Casillas: en «${name}» la gente hace ${say(got)} y es ${say(right)} (se retira / pasa o paga / apuesta).`);
  });
  if (unweighted) wrong.push(`Casillas: en ${unweighted} de ${looked} no se ha contado que cada jugador pesa como mucho 300 manos.`);
  return wrong;
}

function checkPlayers({ players }, truth) {
  if (!players) return ["Falta: las cuentas de cada jugador."];
  const wrong = [], got = new Map(players.map((player) => [Number(player.who), player])), bad = {};
  const fail = (what, example) => { (bad[what] ??= []).push(example); };
  for (const want of truth.players) {
    const player = got.get(want.who), name = `${want.site}|${want.name}`;
    if (!player) {
      fail("no está", name);
      continue;
    }
    if (player.hands !== want.hands) fail("no tiene las manos que jugó", `${name}: ${player.hands} en vez de ${want.hands}`);
    if (!player.tally) {
      fail("no tiene las once cuentas", name);
      continue;
    }
    const names = [TALLY, ...ALIASES].find((list) => list.every((key) => key in player.tally));
    if (!names) return ["Jugadores: las once cuentas no llevan los nombres que se esperan."];
    TALLY.forEach((key, k) => {
      if (player.tally[names[k]] !== want.tally[key]) fail(`tiene mal la cuenta «${ALIASES[0][k]}»`, `${name}: ${player.tally[names[k]]} en vez de ${want.tally[key]}`);
    });
  }
  if (got.size > truth.players.length) wrong.push(`Jugadores: salen ${got.size} y son ${truth.players.length}.`);
  for (const [what, list] of Object.entries(bad)) wrong.push(`Jugadores: ${list.length} de ${truth.players.length}, ${what}. Por ejemplo, ${list[0]}`);
  return wrong;
}

function checkSmall({ small, seven, folksAt25 }, truth) {
  const wrong = [], rows = [
    ["la apuesta mínima", small, truth.cells, (set, k) => [truth.small[set][k], truth.smallWeighted[set][k]]],
    ["la última ronda", seven, truth.sevenNames, (set, k) => {
      const { times, yes, weight, weighted } = truth.seven.all[set][k];
      return [[yes, times - yes], [weighted, weight - weighted]];
    }],
  ];
  for (const [what, got, names, want] of rows) {
    if (!got) wrong.push(`Falta: lo que hizo la gente en ${what}.`);
    for (const [set, who] of got ? [["everybody", "todos"], ["folks", "los que parecen gente"]] : []) {
      if (!got[set]) wrong.push(`Falta: lo que hicieron ${who} en ${what}.`);
      names.forEach((name, k) => {
        const row = got[set]?.[k], [plainly, weighted] = want(set, k);
        if (!row) return;
        if (row.n !== total(plainly)) wrong.push(`En ${what}, «${name}», ${who}: salen ${row.n} veces y son ${total(plainly)}.`);
        else if (row.real && total(plainly) && Math.min(apart(shares(row.real), shares(plainly)), apart(shares(row.real), shares(weighted))) > 0.2) {
          wrong.push(`En ${what}, «${name}», ${who}: sale ${say(shares(row.real))} y es ${say(shares(weighted))}.`);
        }
      });
    }
  }
  const { first, every } = truth.folksAt25;
  if (folksAt25 === undefined) wrong.push("Falta: cuántos parecen gente con 25 manos.");
  else if (Math.min(Math.abs(folksAt25 - first), Math.abs(folksAt25 - every)) > 2) wrong.push(`Lectura de los rivales: con 25 manos parecen gente ${folksAt25} de cada 100 y son ${first}.`);
  return wrong;
}

/** What decides whether the smallest bet is worth it, besides how it is answered. */
function checkBet({ smallBet }, { cells, chances, others, makers, leads, foreseen }) {
  if (!smallBet) return ["Falta: lo que rodea a la apuesta mínima."];
  const wrong = [], { rest, looks } = smallBet;
  cells.forEach((name, k) => {
    if (leads[k] !== null && !(Math.abs(looks?.leads[k] - leads[k]) <= 0.001)) wrong.push(`Apuesta mínima: en «${name}» quien contesta lleva la iniciativa ${looks?.leads[k]} y es ${leads[k]}.`);
    if (!(Math.abs(smallBet.chances?.[k] - chances[k]) <= 0.01)) wrong.push(`Apuesta mínima: en «${name}» se podría hacer ${smallBet.chances?.[k]} veces cada 100 manos y son ${chances[k]}.`);
  });
  // If nobody makes them there is nothing to look at: `looks` is null.
  if ((looks?.makers ?? 0) !== makers.all || (makers.all > 0 && !(Math.abs(looks.share - makers.top) <= 0.01))) {
    wrong.push(`Apuesta mínima: la hacen ${looks?.makers} jugadores, y los diez que más, el ${looks?.share} %; son ${makers.all}, y el ${makers.top} %.`);
  }
  if (foreseen && others.times >= 100) {
    const right = (100 * (others.folds - others.nine)) / others.weight;
    if (!(Math.abs(rest?.points - right) <= SAME)) wrong.push(`Apuesta mínima: ante las demás apuestas se retiran ${rest?.points} puntos más que las nueve y son ${right.toFixed(2)}.`);
  }
  return wrong;
}

/** How much the players differ from each other, worked out again: what they are apart, less what they would be by chance. */
function checkSpread({ exam }, { players }) {
  const wrong = [];
  for (const [what, did, all] of [["folds", "foldedBet", "facedBet"], ["enters", "entered", "hands"]]) {
    const got = exam?.spreads?.[what];
    if (!got) {
      wrong.push("Falta: cuánto cambia la gente de un jugador a otro.");
      continue;
    }
    const some = players.map(({ tally }) => [tally[did], tally[all]]).filter(([, n]) => n >= got.least), mean = total(some.map(([yes]) => yes)) / total(some.map(([, n]) => n));
    const seen = total(some.map(([yes, n]) => (yes / n - mean) ** 2)) / some.length, chance = total(some.map(([yes, n]) => ((yes + 1) * (n - yes + 1)) / ((n + 2) ** 2 * n))) / some.length;
    const right = 100 * Math.sqrt(Math.max(0, seen - chance));
    if (got.players !== some.length || Math.abs(got.mean - 100 * mean) > 0.01 || Math.abs(got.spread - right) > 0.01) {
      wrong.push(`Jugadores: en «${what}» salen ${got.players}, con media ${got.mean} y ${got.spread} de uno a otro; son ${some.length}, ${(100 * mean).toFixed(2)} y ${right.toFixed(2)}.`);
    }
  }
  return wrong;
}

// --- The people ------------------------------------------------------------------------------------------------------------

/**
 * How wrong a right program can be, in points: here nobody slips, and the plan supposes that everybody does one time in
 * ten. They come from what `fake/foreseen.mjs` says of these sets, made with three seeds.
 */
const LIMITS = {
  right: 1.3, // the person that they are, on average after the flop, besides chance
  box: 3, // the same in a single box
  narrow: 8, // and in one where only those that have already bet get to: there, a slip in ten weighs a lot
  nearer: 1, // how much nearer another person can be: two of them do the same in most situations
  folds: 7, // how much more, or less, a stranger folds than the normal one, that has the same rules with other numbers
  known: { "solo paga": 1, other: 0.7 }, // of the players with 200 hands, how many are like who they are
};

/** In the sets that have it, what each of the ten would do is known to the decimal: it is not a matter of chance. */
function checkForeseen({ people, boxes }, truth) {
  if (!truth.foreseen || !people || !boxes?.some(({ pred }) => pred)) return [];
  const names = people.map(plain), byName = new Map(boxes.map((box) => [plain(box.name), box])), bad = {}, missing = {};
  truth.boxes.forEach((name, k) => {
    const box = byName.get(plain(name)), n = total(truth.real[k]);
    if (!box || n <= truth.doubt[k]) return;
    truth.rows.forEach((who, r) => {
      const right = shares(truth.foreseen[k][r]), got = shares(r < 10 ? box.pred?.[names.indexOf(plain(who))] : box[who]);
      if (!got) missing[who] = (missing[who] ?? 0) + 1;
      else if (apart(got, right) > SAME + (100 * truth.doubt[k]) / n) (bad[who] ??= []).push({ far: apart(got, right), say: `en «${name}» sale ${say(got)} y es ${say(right)}` });
    });
  });
  const who = { four: "las cuatro juntas", nine: "las nueve juntas" };
  return [
    ...Object.entries(missing).map(([row, times]) => `Falta: lo que haría «${who[row] ?? row}» en ${inBoxes(times)}.`),
    ...Object.entries(bad).map(([row, list]) => {
      const worst = list.reduce((a, b) => (b.far > a.far ? b : a));
      return `Personas: lo que haría «${who[row] ?? row}» está mal en ${inBoxes(list.length)}. La peor, ${worst.say} (se retira / pasa o paga / apuesta).`;
    }),
  ];
}

/** How much each part moves by chance, in points: the players do not count the same, and the plan caps what each one weighs. */
const noise = (parts, weights, squares) => parts.map((p) => Math.sqrt(p * (100 - p) * squares) / weights);
const SAME = 0.2; // what two right programs can differ in what somebody would do, in points: the plan asks for the same
const LEAST = 200; // hands that a player needs before anything is asked about who it is

/** The mean distance of the plan between what was done and what somebody would do, after the flop, and the one that chance makes. */
function distance(truth, boxes, of) {
  let sum = 0, chance = 0, all = 0;
  truth.boxes.forEach((name, k) => {
    const real = shares(truth.weighted[k]), said = shares(of(boxes.get(plain(name)) ?? {})), n = total(truth.weighted[k]);
    if (k < 4 || !real || !said || total(truth.real[k]) < 100) return;
    sum += n * apart(real, said);
    chance += n * 0.8 * Math.max(...noise(real, n, truth.squares[k]));
    all += n;
  });
  return all ? { points: sum / all, chance: chance / all } : null;
}

function checkPeople({ people, boxes, players }, truth) {
  if (!people || !boxes?.some(({ pred }) => pred)) return ["Falta: lo que haría cada una de las diez personas."];
  const wrong = [], names = people.map(plain), byName = new Map(boxes.map((box) => [plain(box.name), box])), me = truth.only ? names.indexOf(plain(truth.only)) : -1;
  const far = names.map((_, k) => distance(truth, byName, ({ pred }) => pred?.[k]));
  if (truth.only && !far[me]) return [`Personas: no hay nada previsto para «${truth.only}».`];

  if (truth.only) {
    // Everybody here is the same person: what is foreseen for it has to happen, and it has to be the nearest one.
    const { points, chance } = far[me], limit = LIMITS.right + 1.6 * chance;
    if (points > limit) wrong.push(`Personas: aquí todos son «${truth.only}», y lo que se prevé para ella falla en ${points.toFixed(1)} de cada 100 decisiones; el azar explica ${chance.toFixed(1)}.`);
    truth.boxes.forEach((name, k) => {
      const real = shares(truth.weighted[k]), said = shares(byName.get(plain(name))?.pred?.[me]), n = total(truth.weighted[k]);
      if (!real || !said || total(truth.real[k]) < 50) return;
      const room = /otra vez|, lleva,|dos o mas/.test(name) ? LIMITS.narrow : LIMITS.box, sigmas = noise(said, n, truth.squares[k]);
      const out = real.findIndex((x, j) => Math.abs(x - said[j]) > room + 4 * sigmas[j]);
      if (out >= 0) wrong.push(`Personas: «${truth.only}» en «${name}» hizo ${say(real)} y se prevé ${say(said)} (se retira / pasa o paga / apuesta).`);
    });
    far.forEach((other, k) => {
      if (other?.points < points - LIMITS.nearer) wrong.push(`Personas: aquí todos son «${truth.only}», y sale más cerca «${people[k]}» (${other.points.toFixed(1)} contra ${points.toFixed(1)}).`);
    });
  }
  if (truth.folds) {
    // Nobody here is one of the ten, but the normal one with other numbers. The program has to see that it is not the same.
    const bets = (of) => {
      const sum = [0, 0, 0];
      truth.boxes.forEach((name, k) => {
        if (/ante (chica|media|grande)/.test(name)) of(byName.get(plain(name)) ?? {}, k)?.forEach((x, j) => { sum[j] += x; });
      });
      return shares(sum)?.[0];
    };
    const real = bets((box, k) => truth.weighted[k]);
    const normal = bets(({ pred }, k) => shares(pred?.[names.indexOf("normal")])?.map((x) => x * total(truth.weighted[k])));
    if (normal === undefined || (truth.folds === "more" ? real - normal : normal - real) < LIMITS.folds) {
      wrong.push(`Personas: ante una apuesta esta gente se retira ${real.toFixed(1)} de cada 100 veces, y la normal lo haría ${normal?.toFixed(1)}: tenía que ser bastante ${truth.folds === "more" ? "menos" : "más"}.`);
    }
  }

  if (!players?.some(({ like }) => like)) return [...wrong, "Falta: a quién se parece cada jugador."];
  const got = new Map(players.map((player) => [Number(player.who), player])), rows = {}, sums = names.map(() => 0);
  let missing = 0;
  for (const { who, kind, hands } of truth.players) {
    // The one that changes is wild after 25 hands, and the strangers have nobody to be like.
    const like = got.get(who)?.like, right = names.indexOf(plain(kind === "cambia" ? "loca" : kind)), known = hands >= LEAST && right >= 0;
    like?.forEach((x, k) => { sums[k] += x; });
    missing += known && !like;
    if (!known || !like) continue;
    const row = (rows[kind] ??= { all: 0, right: 0, others: {} }), nearest = like.indexOf(Math.max(...like));
    row.all++;
    if (nearest === right) row.right++;
    else row.others[people[nearest]] = (row.others[people[nearest]] ?? 0) + 1;
  }
  for (const [kind, { all, right, others }] of Object.entries(rows)) {
    const least = Math.floor(all * (LIMITS.known[kind] ?? LIMITS.known.other));
    if (right < least) wrong.push(`Parecidos: de ${all} jugadores que son «${kind}» con ${LEAST} manos o más, ${right} se parecen más a ella que a ninguna, y tienen que ser ${least}. Los otros: ${JSON.stringify(others)}.`);
  }
  if (missing) wrong.push(`Falta: a quién se parecen ${missing} jugadores con ${LEAST} manos o más.`);
  if (truth.only && sums.indexOf(Math.max(...sums)) !== me) wrong.push(`Parecidos: aquí todos son «${truth.only}», y todos juntos se parecen más a «${people[sums.indexOf(Math.max(...sums))]}».`);
  return wrong;
}

/** Everything that fails in a report about these hands, in sentences. Nothing, if it is right. */
export function check(report, truth) {
  return [checkReading, checkBoxes, checkPlayers, checkSmall, checkBet, checkSpread, checkForeseen, checkPeople].flatMap((look) => look(report, truth));
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const [folder, report] = process.argv.slice(2);
  if (!folder) {
    console.log("node truth.mjs <folder of a set> [report.json]");
    process.exit(); // without complaining, as in fake.mjs
  }
  const data = load(folder), piece = (name) => import(new URL(`../${name}.mjs`, import.meta.url));
  const wrong = report ? check(JSON.parse(fs.readFileSync(report)), data.truth) : checkReader({ ...(await piece("phh")), ...(await piece("replay")) }, data);
  console.log(wrong.length ? wrong.join("\n") : "Todo bien.");
  process.exitCode = wrong.length ? 1 : 0;
}
