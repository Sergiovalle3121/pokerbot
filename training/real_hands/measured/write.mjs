// What comes out: the classes for people.py (gente-medida.json), the same on the last street for the app
// (tabla-del-river.json), and a text for whoever does not know about this (gente-medida.txt). There is nothing of any
// player.
import { readFileSync } from "node:fs";
import { SMALLEST } from "../look.mjs";
import { BOXES } from "../tally.mjs";
import { farFrom } from "./fit.mjs";
import {
  ALL_SIZES, BOX, CELLS, CUTS, emptyClass, KINDS, KINDS_AFTER, OUTS, partOf, SITS, SITS_BEFORE, SIZES, sizesAt, WHATS,
} from "./model.mjs";

export const VERSION = 1;
/** With fewer decisions or players than this, a cell only says what the step before it does (section 8 of the plan). */
const DECISIONS = 50, PLAYERS = 20;
const NOW = new URL("../../../crates/poker-river/src/people/tables.json", import.meta.url), REAL = "gente real";
const sum = (list) => list.reduce((a, b) => a + b, 0);
const thousandths = (x) => Math.round(1000 * x);

// --- The classes -----------------------------------------------------------------------------------------------------

/**
 * A class as it is written: `tabla`, by situation and kind of hand, how often it folds and how often it bets or raises,
 * in
 * thousandths (the rest, it checks or calls); `tamaños`, by group of situations and strength, how often each of the
 * eight bets;
 * and in `pocas_veces` there is a 1 for each kind of hand of which little is known.
 */
export function written({ table, sizes, before }, { did = null, players = null } = {}) {
  const tabla = [], few = [];
  for (let sit = 0; sit < SITS; sit++) {
    const row = [], marks = [];
    for (let kind = 0; kind < (sit < SITS_BEFORE ? KINDS : KINDS_AFTER); kind++) {
      const at = WHATS * (sit * KINDS + kind), times = did ? did[at] + did[at + 1] + did[at + 2] : Infinity;
      const little = times < DECISIONS || (players !== null && players[sit] < PLAYERS), from = little && before ? before
        : table;
      const folds = thousandths(from[at]);
      row.push([folds, Math.min(1000 - folds, thousandths(from[at + 2]))]);
      marks.push(little ? 1 : 0);
    }
    tabla.push(row);
    few.push(marks.join(""));
  }
  const groups = [];
  for (let from = 0; from < ALL_SIZES; from += SIZES) groups.push(Array.from(sizes.subarray(from, from + SIZES),
    thousandths));
  return { tabla, tamaños: groups, pocas_veces: few };
}

/**
 * The same class again, as model.mjs has it: what the twins and the persons play is what is written, and not what was
 * before.
 */
export function readBack({ tabla, tamaños }) {
  const { table, sizes } = emptyClass();
  table.fill(1 / WHATS);
  tabla.forEach((row, sit) => row.forEach(([folds, raises], kind) => {
    table.set([folds / 1000, (1000 - folds - raises) / 1000, raises / 1000], WHATS * (sit * KINDS + kind));
  }));
  tamaños.forEach((row, k) => {
    const all = sum(row);
    row.forEach((x, i) => { sizes[SIZES * k + i] = all > 0 ? x / all : 1 / SIZES; });
  });
  return { table, sizes };
}

/** Three decimals that add up to one. */
export function parts(shares) {
  const all = shares.map(thousandths), most = all.indexOf(Math.max(...all));
  all[most] += 1000 - sum(all);
  return all.map((x) => x / 1000);
}

/** A set of classes: `weights` is what `weightsOf` gives, and `players`, what `playersIn` does. */
export function setOf(name, { classes, counts }, weights, players = null) {
  const [each, table, end] = [weights.players, weights.table, weights.end].map(parts);
  return {
    clases: classes.map((one, c) => ({
      nombre: `${name} ${c + 1}`, jugadores: each[c], en_la_mesa: table[c], en_el_final: end[c],
      ...written(one, { did: counts[c].table, players: players && players.subarray(c * SITS, (c + 1) * SITS) }),
    })),
    mueve: null,
  };
}

/** The file: numbers in lines that are not too long, so that it can be read and compared. */
export function peopleText({ juegos, ...rest }) {
  const line = (value) => JSON.stringify(value);
  const one = ({ tabla, tamaños, pocas_veces: few, ...about }) => [
    `{${line(about).slice(1, -1)},`,
    `"tabla":[\n${tabla.map(line).join(",\n")}\n],`, `"tamaños":[\n${tamaños.map(line).join(",\n")}\n],`,
      `"pocas_veces":${line(few)}}`,
  ].join("\n");
  const sets = Object.entries(juegos).map(([name, { clases, ...about }]) => (
    `${line(name)}:{${line(about).slice(1, -1)},"clases":[\n${clases.map(one).join(",\n")}\n]}`
  ));
  return `{${line(rest).slice(1, -1)},"juegos":{\n${sets.join(",\n")}\n}}\n`;
}

// --- The last street, for the app
// -----------------------------------------------------------------------------------------

const FIRST_BOXES = ["river gratis, no lleva, uno", "river gratis, lleva, uno"].map((name) => BOXES.indexOf(name));
const FACED_BOXES = ["chica", "media", "grande", "otra vez"].map((bet) => BOXES.indexOf(`river ante ${bet}, uno`));
const LITTLE = 4, PARTS = CUTS.length + 1; // the first bets that are little: those of less than 0.9 pots
/** What is not known of a part of the hands is what everybody does there, that counts as so many decisions. */
const PRIOR = 5;

/**
 * What was done on the river between two, by box and part of the hands: folds, calls, little bets, large ones. And each
 * size.
 */
function endsOf({ classes, counts }, some) {
  const did = new Map([...FIRST_BOXES, ...FACED_BOXES].map((box) =>
    [box, Array.from({ length: PARTS }, () => [0, 0, 0, 0])]));
  const bets = new Float64Array(OUTS), raises = new Float64Array(OUTS);
  for (let sit = SITS_BEFORE; sit < SITS; sit++) {
    const rows = did.get(BOX[sit]);
    if (rows === undefined) continue;
    for (let kind = 0; kind < KINDS_AFTER; kind++) for (const c of some) {
      const at = WHATS * (sit * KINDS + kind), from = sizesAt(sit, kind), row = rows[partOf(kind)],
        { table } = counts[c];
      row[0] += table[at];
      row[1] += table[at + 1];
      for (let k = 0; k < SIZES; k++) {
        const much = table[at + 2] * classes[c].sizes[from + k];
        row[k < LITTLE ? 2 : 3] += much;
        (FIRST_BOXES.includes(BOX[sit]) ? bets : raises)[SMALLEST + k] += much;
      }
    }
  }
  return { did, bets, raises };
}

/** How those people play the river, with the shape of tables.json in crates/poker-river/src/people. */
export function riverTable(fit) {
  const everybody = fit.classes.map((_, c) => c), all = endsOf(fit, everybody),
    now = JSON.parse(readFileSync(NOW, "utf8"))[REAL];
  const sizesIn = (list, where) => {
    const some = Array.from(list, (x, k) => (where(k) ? x : 0)), whole = sum(some);
    return whole > 0 ? some.map((x) => thousandths(x / whole)) : null;
  };
  const tableOf = ({ did, bets, raises }) => {
    const rows = (boxes, shape) => boxes.map((box) => did.get(box).map((row, part) => {
      const mine = shape(row), usual = shape(all.did.get(box)[part]), whole = sum(usual) || 1, n = sum(mine);
      return mine.map((x, k) => thousandths((x + (PRIOR * (usual[k] + 1e-9)) / whole) / (n + PRIOR)));
    }));
    const isLittle = (k) => k < SMALLEST + LITTLE, or = (one, other) => one ?? other;
    return {
      before: now.before, beats: CUTS, first: rows(FIRST_BOXES, ([folds, checks, little, much]) =>
        [folds + checks, little, much]),
      to_a_bet: rows(FACED_BOXES, ([folds, calls, little, much]) => [folds, calls, little + much]),
      little: or(sizesIn(bets, isLittle), now.little), much: or(sizesIn(bets, (k) => !isLittle(k)), now.much),
        raise: or(sizesIn(raises, () => true), now.raise),
    };
  };
  return { [REAL]: tableOf(all),
    ...Object.fromEntries(everybody.map((c) => [`medida ${c + 1}`, tableOf(endsOf(fit, [c]))])) };
}

/**
 * How far the table of everybody is from the one that the app has now, in points, in each of the six situations by
 * eight parts.
 */
export function farFromNow(tables) {
  const now = JSON.parse(readFileSync(NOW, "utf8"))[REAL], mine = tables[REAL];
  const names = ["sin llevar, gratis", "llevando, gratis", "ante una chica", "ante una media", "ante una grande",
    "ante una subida"];
  const [a, b] = [mine, now].map(({ first, to_a_bet: faced }) => [...first, ...faced]);
  return names.map((name, k) => ({
    name, points: a[k].map((row, part) =>
      100 * Math.max(...row.map((x, i) => Math.abs(x / sum(row) - b[k][part][i] / sum(b[k][part]))))),
  }));
}
/** Those tables as the ones of the app are written. */
export function riverText(tables) {
  const line = (value) => JSON.stringify(value).replaceAll(",", ", ").replaceAll("], [", "], [");
  const list = (name, value) => `    "${name}": ${line(value)}`, rows = (name, value) =>
    `    "${name}": [\n${value.map((row) => `      ${line(row)}`).join(",\n")}\n    ]`;
  const one = ({ before, beats, first, to_a_bet: faced, little, much, raise }) => [
    list("before", before), list("beats", beats), rows("first", first), rows("to_a_bet", faced), list("little", little),
      list("much", much), list("raise", raise),
  ].join(",\n");
  return `{\n${Object.entries(tables).map(([name, table]) => `  ${JSON.stringify(name)}: {\n${one(table)}\n  }`).join(",\n")}\n}\n`;
}

// --- How each class plays, in words
// ----------------------------------------------------------------------------------------

/**
 * Five numbers of what somebody did, out of 100: how often he enters, raises, pays a raise, folds to a bet, and bets if
 * it is free.
 */
export function habitsOf({ table }) {
  const boxes = Array.from({ length: BOXES.length }, () => [0, 0, 0]);
  for (let cell = 0; cell < CELLS; cell++) for (let what = 0; what < WHATS;
  what++) boxes[BOX[(cell / KINDS) | 0]][what] += table[WHATS * cell + what];
  const inBoxes = (from, to) => [0, 1, 2].map((what) => sum(boxes.slice(from, to).map((row) => row[what])));
  const share = (row, ...whats) => (sum(row) > 0 ? (100 * sum(whats.map((what) => row[what]))) / sum(row) : null);
  const [start, raised, free, faced] = [inBoxes(0, 1), inBoxes(1, 2), inBoxes(4, 16), inBoxes(16, 40)];
  return { enters: share(start, 1, 2), raises: share(start, 2), pays: share(raised, 1, 2), folds: share(faced, 0),
    bets: share(free, 2) };
}

/** The same in two lines, against what everybody does. */
export function inWords(mine, all) {
  const than = (what, room, [less, same, more]) => (mine[what] === null || all[what] === null ? same
    : mine[what] < all[what] - room ? less : mine[what] > all[what] + room ? more : same);
  const often = mine.enters > 0 ? mine.raises / mine.enters : 0;
  const first = than("enters", 5, ["Juega pocas manos", "Juega las manos que juega la mayoría", "Juega muchas manos"]);
  const how = often < 0.3 ? "casi siempre entra solo pagando" : often < 0.6
    ? "unas veces entra pagando y otras subiendo" : "cuando entra, casi siempre sube";
  const raise = than("pays", 5, ["Si otro sube, se quita más que los demás", "Si otro sube, hace lo que la mayoría",
    "Si otro sube, sigue más que los demás"]);
  const bet = than("folds", 4, ["ante una apuesta se retira poco", "ante una apuesta se retira lo normal",
    "ante una apuesta se retira mucho"]);
  const free = than("bets", 4, ["apuesta poco por su cuenta", "apuesta lo normal por su cuenta",
    "apuesta mucho por su cuenta"]);
  return [`${first}, y ${how}.`, `${raise}; ${bet}, y ${free}.`];
}

// --- The text
// ------------------------------------------------------------------------------------------------------------------

const number = (x, places = 1) => (x === null || x === undefined ? "—" : x.toFixed(places)), wide = (text, size) =>
  `${text}`.padStart(size);
const three = (list) => (list === null ? wide("—", 14) : list.map((x) => wide(Math.round(x), 4)).join(" "));
/** Text in lines that fit on a screen. */
function paragraph(text, size = 100) {
  const lines = [""];
  for (const word of text.split(" ")) {
    if (lines.at(-1).length + word.length + 1 > size) lines.push(word);
    else lines[lines.length - 1] += (lines.at(-1) === "" ? "" : " ") + word;
  }
  return lines.join("\n");
}

const passes = ({ ok, near }) => (ok === null ? "no se sabe" : `${ok ? "sí" : "no"}${near ? ", por poco" : ""}`);
/** A limit in one line: what came out, its margin, the limit, and whether it passes. */
function limitLine(one) {
  const { what, points, margin, limit, atLeast, more } = one, places = atLeast ? 4 : 1;
  const both = Number.isFinite(more?.real) && Number.isFinite(more?.twins)
    ? ` (gente ${number(more.real)}, gemelos ${number(more.twins)})` : "";
  const came = points === null ? "hay muy pocas" : `${number(points, places)} ± ${number(margin, places)}`;
  return `  ${passes(one).padEnd(13)} ${what}: ${came}; ${atLeast ? "por lo menos" : "como mucho"} ${limit}${both}`;
}

/** What each class is like: how many there are, its two lines and its five numbers. */
function classLines({ made, fit }, everybody, name) {
  const all = habitsOf(everybody.counts[0]);
  return made.clases.flatMap(({ nombre, jugadores, en_la_mesa: table, en_el_final: end }, c) => {
    const mine = habitsOf(fit.counts[c]), [one, two] = inWords(mine, all);
    return [
      `${name} ${c + 1} (en los archivos, «${nombre}»): ${number(100 * jugadores, 0)} de cada 100 jugadores, y ${number(100 * table, 0)} de cada 100 que se sientan (contando como mucho 300 manos de cada uno).`,
      `  ${one}`, `  ${two}`,
      `  De cada 100 veces: entra ${number(mine.enters, 0)}, entra subiendo ${number(mine.raises, 0)}, sigue si otro subió ${number(mine.pays, 0)}, se retira ante una`,
      `  apuesta ${number(mine.folds, 0)} y apuesta si nadie lo hizo ${number(mine.bets, 0)}. En la última ronda entre dos son ${number(100 * end, 0)} de cada 100.`, "",
    ];
  });
}

/** `gente-medida.txt`: first for anybody, and then the numbers. `about` is what measured.mjs has found. */
export function textOf(about) {
  const { madeUp, k, held, comparison, results, answers, verdict, move, sets, everybody, changes, river, times,
    otherSites } = about;
  const people = comparison?.people ?? false, name = people || k === 1 ? "Clase" : "Trozo", lines = ["GENTE MEDIDA",
    "============", ""];
  const say = (...texts) => lines.push(...texts.map((text) => paragraph(text)), "");
  if (madeUp) say("OJO: estas manos son fabricadas, para probar el programa. Nada de lo que sigue habla de gente de verdad.");
  const unsure = answers.slice(0, 2).every(({ ok }) => ok !== false);
  say(verdict.fails ? (
    unsure ? "Resultado: no se sabe si pasa los límites, porque de alguno hay muy pocas manos. Estas tablas no se usan."
      : "Resultado: NO pasa los límites. Estas tablas no se usan."
  ) : (
    `Resultado: pasa los límites${answers.slice(0, 2).some(({ near }) => near) ? ", aunque alguno por poco" : ""}. Los gemelos juegan como la gente de estas manos.`
  ));
  if (verdict.exam) say("Las clases del examen no pasan sus límites: con ellas no se puede examinar a ningún bot.");
  if (verdict.otherSites) {
    say("En los otros sitios no pasa. Hay que decirlo cada vez que se use, y para esos sitios vale otra mezcla de las mismas clases, que está en el archivo."
      + (otherSites ? ` De cada 100 que se sientan allí: ${otherSites.table.map((x, c) => `${number(100 * x, 0)} de la ${c + 1}`).join(", ")}.` : ""));
  }
  if (k === 1) say("Con una sola tabla basta: partir a la gente en clases no ayuda a saber qué va a hacer otra persona.");
  else if (people) say(`Salen ${k} clases, y son personas: con la otra mitad de los jugadores salen las mismas (entre clases hay ${number(comparison.between)} puntos, y entre las dos mitades, ${number(comparison.halves)}).`);
  else say(`Salen ${k} trozos. No son tipos de persona: con la otra mitad de los jugadores salen otros (entre ellos hay ${number(comparison.between)} puntos, y entre las dos mitades, ${number(comparison.halves)}).${verdict.fails ? "" : " Sirven igual, porque todos juntos juegan como la gente."}`);
  if (move) say(`Dentro de cada clase la gente se parecía demasiado. Por eso cada persona, al sentarse, cambia un poco lo que entra (${number(move.enters, 2)}) y lo que se retira (${number(move.folds, 2)}).`);

  lines.push("CÓMO JUEGA CADA UNA", "-------------------", "", ...classLines(sets.A, everybody, name),
    "Las del examen, que salen de otros jugadores:", "", ...classLines(sets.B, everybody, name));
  lines.push("LOS LÍMITES", "-----------", "");
  say("Se escribieron antes de ver los datos. Los gemelos son personas medidas que juegan las mismas mesas con otras cartas. «Por poco»: con otros jugadores podía haber salido lo contrario.");
  results.forEach(({ name: test, hands, must }, i) => {
    const { ok } = answers[i];
    lines.push(`${test} (${hands.toLocaleString("en-US")} manos): ${ok ? "pasa" : ok === null ? "no se sabe" : "NO pasa"}`, ...must.map(limitLine), "");
  });

  lines.push("LO QUE NO DECIDE", "----------------", "");
  for (const { name: test, told } of results) {
    lines.push(test, ...told.distances.map(({ what, points, margin }) =>
      `  distancia ${what}: ${number(points)} ± ${number(margin)}`));
    for (const { name: size, parts: strengths, real, twins } of told.shown) {
      lines.push(`  cartas enseñadas al apostar ${size} en la última ronda (${strengths.length} tramos, de flojas a fuertes): gente ${three(real)} | gemelos ${three(twins)}`);
    }
    lines.push("  tamaños: cuánto se usa cada uno y cuánto se retiran ante él (gente/gemelos)");
    for (const { name: street, sizes } of told.sizes) {
      lines.push(`    ${street.padEnd(6)}${sizes.map(({ bets, folds }) => `${number(bets[0], 0)}/${number(bets[1], 0)} ${number(folds[0], 0)}/${number(folds[1], 0)}`).join(" | ")}`);
    }
    lines.push("");
  }
  const { told } = results[0], boxOf = (tilt, box) => {
    const { pairs, classes } = changes.find((one) => one.tilt === tilt);
    return sum(sets.A.fit.classes.map((one, c) => sets.A.fit.alpha[c] * farFrom(one, classes[pairs[c]], times, (sit) =>
      BOX[sit] === box)));
  };
  const tilts = changes.map(({ tilt }) => tilt);
  lines.push("Casilla por casilla, en la prueba 1: se retira, pasa o paga, apuesta o sube. Al final, lo que cambia la tabla si se", `empieza de otra manera (${tilts.join(" y ")}): eso es lo que no se sabe.`);
  for (const [box, { name: which, n, real, twins }] of told.boxes.entries()) {
    lines.push(`  ${which.padEnd(38)} ${wide(n.toLocaleString("en-US"), 9)}  gente ${three(real)} | gemelos ${three(twins)} | ${tilts.map((tilt) => wide(number(boxOf(tilt, box)), 5)).join(" ")}`);
  }
  lines.push("", "Cuántas clases: lo probable que hace cada número a los jugadores de la prueba 1, por decisión.");
  for (const { K, value, least } of held) lines.push(`  ${K}: ${value.toFixed(4)}  (la más pequeña, ${number(100 * least, 0)} de cada 100)`);
  lines.push("", "La tabla de la última ronda para la app: cuántos puntos se separa de la que hay ahora, de manos flojas a fuertes.");
  for (const { name: which, points } of river) lines.push(`  ${which.padEnd(20)}${points.map((x) => wide(Math.round(x), 5)).join("")}`);
  lines.push("");
  say("Lo que estos datos no dicen: son mesas de dinero de 2009, sin mesas de dos ni torneos, y con menos de 20 ciegas hay pocas manos. Lo que cada uno hizo antes en la misma mano no está en la tabla.");
  return lines.join("\n");
}
