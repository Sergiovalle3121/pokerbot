// The first thing to do with the hands: to see whether they are read well. How people play is not looked at here.
//
//   node reading.mjs <zip> [threads]
//
// The checks and their limits are those of `formato.md`, section 9: they were written before seeing any data. If one of
// them fails, the reader understands something wrong, and nothing that comes later is worth anything.
//
// The same round also finds out who plays and how much (players.mjs), because everything has to be read for that too.
import { existsSync, realpathSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { isMainThread, workerData } from "node:worker_threads";
import { parseFile, SITES } from "./phh.mjs";
import { Census, Players } from "./players.mjs";
import { FOLD, RAISE, replay } from "./replay.mjs";
import { count, join } from "./tally.mjs";
import { handFiles, inBatches, plain, serve, shareOut, textsOf, Zip } from "./zip.mjs";

/** The hands that others counted in each folder of these same files: there have to be as many. */
const HANDS = {
  ABS: { 50: 389834, 100: 323464, 200: 309176, 400: 142072, 600: 39282, 1000: 66830 },
  FTP: { 50: 520255, 600: 399053, 1000: 380195 },
  IPN: { 100: 2032655, 200: 1785828, 400: 1129964, 600: 380880, 1000: 667418 },
  ONG: { 400: 984256, 600: 340289, 1000: 323220 },
  PS: { 25: 4364476, 50: 1230390, 200: 1197459, 400: 851459, 600: 333367, 1000: 321567 },
  PTY: { 25: 1603516, 400: 747890, 600: 300565, 1000: 440727 },
};
/** Where there is a broken file there are fewer hands, but at least these of each hundred. */
const MOST_OF_THEM = 90;
/** What is told of a file that has no hand. */
const EMPTY = "no tiene ninguna mano";
/** The three checks of the money. */
const MONEY = {
  c: "las fichas finales de todos cuadran", d: "sin flop, la comisión es cero",
  f: "con flop y sin enfrentamiento, la comisión es de 0 a 3.50 dólares",
};
/** Why a hand is skipped and what is odd in the others, for the report. */
export const SPANISH = {
  variant: "no son de este juego", "bad-fields": "falta un dato o está mal escrito", "unknown-action": "una acción que no se conoce",
  "turn-order": "habla quien no toca", "bad-raise": "una subida que no sube", "over-stack": "pone más de lo que tiene",
  "bad-cards": "cartas repetidas o de más", incomplete: "no está entera",
  "replay-turn": "al volver a jugarla, habla quien no toca", "replay-amount": "al volver a jugarla, no cuadra lo que pone",
  "replay-end": "al volver a jugarla, no acaba bien",
  "more than two decimals": "cantidades con más de dos decimales", "late: more than the big blind": "ciega atrasada de más de una grande",
  "late: the big blind": "ciega atrasada de una grande", "late: the small blind": "ciega atrasada de una pequeña",
  "late: all that he had": "ciega atrasada con todo lo que tenía",
  "late blinds where they are not told": "ciegas atrasadas donde no se suelen escribir",
  "an unusual blind": "una ciega de otro tamaño", "more than two blinds": "más de dos ciegas", antes: "todos ponen algo antes de empezar",
  "unreadable prizes": "premios que no se entienden", "an unusual name": "un nombre que no tiene 22 letras",
  "unknown stacks": "no dice las fichas de alguien", "stacks where they are not told": "dice las fichas donde no se suelen escribir",
  "another big blind than its folder": "otra ciega grande que la de su carpeta", "another venue than its folder": "otro sitio que el de su carpeta",
  "nobody posts the whole big blind": "nadie pone la ciega grande entera",
  "a head that is not understood": "no se entiende dónde empieza la mano", "the same field twice": "un dato sale dos veces en la misma mano",
  "folds for free": "se retira pudiendo pasar gratis", "calls a big blind that is short": "iguala a una ciega grande que no llega a una entera",
  "a raise that may say what it adds": "una subida que quizá dice lo que añade y no el total",
  "all in without all the cards": "todo dentro y no están todas las cartas",
  "nobody speaks on the river": "nadie habla en la última ronda", "puts almost everything and then only checks": "pone casi todo y luego solo pasa",
  "raises when he could not": "sube cuando no tenía derecho", "raises less than the least": "sube menos del mínimo",
  "the file pays somebody who should lose": "cobra alguien que debía perder",
};
/** The most that a site can take from a pot, in cents. */
const MOST_RAKE = 350;
/** A thousand dollars, in cents. */
const THOUSAND = 100_000;
/** What the hands of Ongame do not tell, though they seem to: seen in the data. */
const TIE = "no se comprueba: nadie cobra", THOUSANDS = "no se comprueba: sin los miles";
/** With fewer hands than these, a check says nothing. */
const FEWEST = 100;
const total = (counts) => Object.values(counts).reduce((a, b) => a + b, 0);

/** What the hands of each site say of how they are read. A thread does it for a batch, and then they are put together. */
export class Reading {
  /** `asked`: only these sites have to be there. */
  constructor(asked = SITES) {
    this.asked = asked;
    this.sites = {};
    this.tables = new Map();
    this.file = null;
  }

  #of(site) {
    return (this.sites[site] ??= { levels: {}, broken: {}, skipped: {}, notes: {}, seen: {} });
  }

  /** A file that cannot be read: nobody knows how many hands it had. */
  broke({ site, level }) {
    count(this.#of(site).broken, level);
  }

  /** The oddities that the reader and the replay find in this site: it goes to them as `notes`. */
  notesOf(site) {
    return this.#of(site).notes;
  }

  /** Every hand of a file, in order, and the same one played again. */
  add(hand, again, level) {
    const { levels, skipped, seen } = this.#of(hand.site);
    count(levels, level);
    if (again.skipped !== null) {
      this.tables.clear(); // nobody knows with how much each one came out of it
      return count(skipped, again.skipped);
    }
    const see = (what, ok, late = false) => {
      for (const who of hand.names.length === 2 ? ["", " entre dos"] : [""]) {
        count(seen, `${what}${who}`);
        if (ok) count(seen, `${what}${who}: bien`);
        else if (late) count(seen, `${what}${who}: ciega atrasada`);
      }
    };
    this.#money(hand, again, see, seen);
    this.#nextHand(hand, again, seen);
    this.#firstRaise(hand, again, seen);
  }

  /** The prizes that the site tells have to be what we say that there was in the middle. */
  #money(hand, { put, returned, pot, decisions, alive, showdown, winners, told }, see, seen) {
    const { site, stacks, winnings, finishing, board } = hand, big = Math.round(hand.bigBlind * 100), cents = (blinds) => Math.round(blinds * big);
    if (showdown) {
      count(seen, "enfrentamientos");
      if (winners === null) count(seen, "enfrentamientos: no se sabe quién gana");
    }
    if (site === "IPN" || stacks.includes(Infinity)) return;
    const small = cents(hand.sb), late = [small, big, small + big]; // the blinds of whoever comes back, that some files lose

    if (site === "ONG") {
      if (finishing === null || winnings === null) return;
      // In a tie the file says that nobody takes anything, so there is nothing to compare the final chips with.
      if (winnings.every((prize) => prize === 0)) return count(seen, TIE);
      const net = stacks.map((_, i) => (returned?.who === i ? cents(returned.amount) : 0) + cents(winnings[i]) - cents(put[i]));
      const off = stacks.map((stack, i) => cents(stack) + net[i] - cents(finishing[i]));
      // And of some of those who began with a thousand dollars or more it only read the thousands: 1,060 dollars were 1, and at
      // the end he has 1 and what he won, or 0 if he lost it.
      const cut = (stack, i) => off[i] !== 0 && cents(stack) >= THOUSAND
        && cents(finishing[i]) === Math.max(0, 100 * Math.floor(cents(stack) / THOUSAND) + net[i]);
      if (stacks.some(cut)) return count(seen, THOUSANDS);
      see("c", off.every((x) => x === 0), off.every((x) => x === 0 || late.includes(x)));
      // A small blind that somebody pays late does not count to match, or so we read it. The chips tell: if it did
      // count, he has it left at the end.
      for (const i of hand.late) {
        const dead = cents(hand.dead[i]), plays = decisions.some(({ who, did }) => who === i && did !== FOLD);
        if (dead > 0 && dead < big && plays) {
          count(seen, `pequeña atrasada: ${off[i] === 0 ? "muerta" : off[i] === -dead ? "contaba" : "no se sabe"}`);
        }
      }
      return;
    }
    if (told === null || alive.length > 1) return;
    const rake = cents(pot) - told.reduce((sum, prize) => sum + cents(prize), 0);
    if (board.length === 0) see("d", rake === 0, late.includes(-rake));
    else see("f", rake >= 0 && rake <= MOST_RAKE);
  }

  /** Whoever folded has to begin his next hand at that table with what he had left, or with more if he bought. */
  #nextHand(hand, { put, alive }, seen) {
    if (hand.file !== this.file) {
      this.file = hand.file;
      this.tables.clear();
    }
    if (hand.site === "IPN") return;
    if (hand.table === "") { // PokerStars does not always say it: then this may be the next hand of any of them
      for (const seats of this.tables.values()) for (const name of hand.names) seats.delete(name);
      return;
    }
    const money = (blinds) => Math.round(blinds * hand.bigBlind * 100);
    let seats = this.tables.get(hand.table);
    if (!seats) this.tables.set(hand.table, seats = new Map());
    hand.names.forEach((name, i) => {
      const left = seats.get(name), has = money(hand.stacks[i]);
      if (left !== undefined) count(seen, `mano siguiente: ${has === left ? "lo mismo" : has > left ? "más" : "menos"}`);
      if (alive.includes(i)) seats.delete(name);
      else seats.set(name, has - money(put[i]));
    });
  }

  /** If at some site a raise said what is added, those of who already had a blind in would be lower, just by that blind. */
  #firstRaise(hand, { decisions }, seen) {
    const k = decisions.findIndex(({ street, did }) => street === 0 && did === RAISE), first = decisions[k];
    if (!first || hand.late.includes(first.who)) return;
    const had = first.on === 0 ? "sin ciega" : first.on < 1 ? "con la pequeña" : "con la grande";
    count(seen, `primera subida ${had}`);
    count(seen, `primera subida ${had}: ciegas`, hand.acts[k].to);
  }

  result() {
    return this.sites;
  }

  /** Adds what comes from another one. */
  join(sites) {
    for (const [site, seen] of Object.entries(sites)) join(this.#of(site), seen);
    return this;
  }

  /**
   * All the checks, site by site: `{ site, check, what, value, limit, ok }`, with shares out of 100. `ok` is null if there are
   * too few hands to know. `check` is its letter in `formato.md`; "2" is the second one of the plan.
   */
  checks() {
    const list = [];
    for (const site of this.asked) {
      const say = (check, what, value, limit, ok) => list.push({ site, check, what, value, limit, ok });
      /** `part` of `whole` has to be at least, or at most, `limit` out of a hundred. */
      const share = (check, what, part, whole, limit, ok) => {
        if (whole > 0) say(check, what, (100 * part) / whole, limit, whole < FEWEST ? null : ok(100 * part, limit * whole));
      };
      const atLeast = (a, b) => a >= b, atMost = (a, b) => a <= b;
      const { levels = {}, broken = {}, skipped = {}, notes = {}, seen = {} } = this.sites[site] ?? {}, of = (what) => seen[what] ?? 0;
      const hands = total(levels), lost = total(skipped);
      const others = (notes["another venue than its folder"] ?? 0) + (notes["another big blind than its folder"] ?? 0);
      const unplayed = Object.entries(skipped).reduce((sum, [reason, times]) => sum + (reason.startsWith("replay-") ? times : 0), 0);
      // If a folder has a broken file there have to be a few hands less. That is told apart: it is not that they are read badly.
      const fewer = (level, there = levels[level] ?? 0, all = HANDS[site][level]) => (
        broken[level] > 0 && there < all && 100 * there >= MOST_OF_THEM * all
      );
      const wrong = Object.keys({ ...HANDS[site], ...levels }).filter((level) => levels[level] !== HANDS[site][level] && !fewer(level));
      const all = total(broken) > 0 ? "manos de cada carpeta, sin los archivos rotos" : "manos de cada carpeta";
      say("a", wrong.length > 0 ? `carpetas con otro número de manos: ${wrong.join(", ")}` : all, hands, total(HANDS[site]), wrong.length === 0);
      if (hands === 0) continue;
      say("b", "manos de otro sitio o con otra ciega que su carpeta", others, 0, others === 0);
      for (const who of ["", " entre dos"]) for (const [check, what] of Object.entries(MONEY)) {
        const times = of(`${check}${who}`), good = of(`${check}${who}: bien`), late = of(`${check}${who}: ciega atrasada`);
        share(check, `${what}${who}`, good, times, 90, atLeast);
        if (check !== "f") share("e", `de la prueba ${check}, fallan y no es por una ciega atrasada${who}`, times - good - late, times, 2, atMost);
      }
      share("g", "manos saltadas al leer", lost - unplayed, hands, 1, atMost);
      share("2", "manos saltadas al leer o al volver a jugar", lost, hands, 2, atMost);
      const [same, more, less] = ["lo mismo", "más", "menos"].map((what) => of(`mano siguiente: ${what}`));
      share("mano siguiente", "quien se retiró empieza la siguiente con menos de lo que le quedaba", less, same + more + less, 5, atMost);
    }
    return list;
  }

  /** Everything, in Spanish, for the report. */
  text() {
    const n = (x) => x.toLocaleString("en-US", { maximumFractionDigits: 2 });
    const list = (counts) => {
      const most = Object.entries(counts).sort((a, b) => b[1] - a[1]);
      return most.map(([what, times]) => `${SPANISH[what] ?? what} (${n(times)})`).join("; ");
    };
    const limits = { a: "tiene que ser", b: "tiene que ser", c: "al menos", d: "al menos", f: "al menos" }, checks = this.checks(), lines = [];
    for (const site of this.asked) {
      const { levels = {}, skipped = {}, notes = {}, seen = {} } = this.sites[site] ?? {}, of = (what) => seen[what] ?? 0;
      lines.push(`${site}: ${n(total(levels))} manos`);
      for (const { check, what, value, limit, ok } of checks.filter((one) => one.site === site)) {
        const mark = ok === null ? "POCAS" : ok ? "bien " : "FALLA", letter = check.length === 1 ? `${check}) ` : "";
        lines.push(`  ${mark}  ${letter}${what}: ${n(value)} (${limits[check] ?? "como mucho"} ${n(limit)})`);
      }
      if (total(skipped) > 0) lines.push(`  saltadas: ${list(skipped)}`);
      if (total(notes) > 0) lines.push(`  cosas raras: ${list(notes)}`);
      const raises = ["sin ciega", "con la pequeña", "con la grande"].map((had) => `primera subida ${had}`).filter((what) => of(what) > 0);
      const blinds = raises.map((what) => `${what}, ${n(of(`${what}: ciegas`) / of(what))}`);
      if (blinds.length > 0) lines.push(`  en ciegas grandes: ${blinds.join("; ")}`);
      const late = of("c: ciega atrasada") + of("d: ciega atrasada");
      if (late > 0) lines.push(`  ciegas atrasadas que no están escritas: ${n(late)} de ${n(of("c") + of("d"))} manos en que se puede saber`);
      if (of(TIE) > 0) lines.push(`  fichas finales que no se pueden comprobar, porque en los empates no dice lo que cobra nadie: ${n(of(TIE))}`);
      if (of(THOUSANDS) > 0) lines.push(`  y porque a quien tenía 1,000 dólares o más le ha quitado los miles: ${n(of(THOUSANDS))}`);
      const small = Object.entries(seen).filter(([what]) => what.startsWith("pequeña atrasada"));
      if (small.length > 0) lines.push(`  ${list(Object.fromEntries(small))}`);
      const ends = of("enfrentamientos"), unknown = (100 * of("enfrentamientos: no se sabe quién gana")) / ends;
      if (ends > 0) lines.push(`  no se sabe quién gana en ${n(unknown)} de cada 100 de los ${n(ends)} enfrentamientos`);
    }
    return lines.join("\n");
  }
}

/** The first round of a batch, inside a thread. `damaged`: the files of it that could not be read. */
export function readBatch(zip, batch, apart, damaged = []) {
  const reading = new Reading(), census = new Census(apart), broken = ({ name }, { message }) => damaged.push({ name, message });
  for (const [file, text] of textsOf(zip, batch, broken)) {
    const notes = reading.notesOf(file.site);
    try {
      const hands = parseFile(text, { file: file.name, notes });
      if (hands.length === 0) broken(file, { message: EMPTY });
      for (const hand of hands) {
        const again = replay(hand, notes);
        census.add(hand, again.skipped === null);
        reading.add(hand, again, file.level);
      }
    } catch (error) {
      // Nobody expects it, but one hand among millions must not stop everything: the batch begins again without that file.
      broken(file, error);
      return readBatch(zip, without(damaged, [batch])[0], apart, damaged);
    }
  }
  // One without hands is not broken: if they are missing it is because the reader does not see them.
  damaged.forEach(({ message }) => message !== EMPTY && reading.broke(batch));
  return { census: census.result(), reading: reading.result(), damaged };
}

/** The batches of a zip, only with the files of some sites. Both rounds go over the same ones. */
export function batchesOf(path, sites = SITES, files = 40) {
  const zip = new Zip(path), batches = inBatches(handFiles(zip).filter(({ site }) => sites.includes(site)), files);
  zip.close();
  return batches;
}

/** The same without the files that the first round could not read: the second one does not even open them. */
export function without(damaged, batches) {
  const names = new Set(damaged.map(({ name }) => name));
  return batches.map((batch) => ({ ...batch, files: batch.files.filter(({ name }) => !names.has(name)) }));
}

/**
 * The first round over the whole zip: who plays and how much, whether everything is read well, and which files cannot be
 * opened. Only the files of `sites` are read; and with `apart`, the same name in another file is another player.
 */
export async function firstRound({ path, threads = 1, files = 40, sites = SITES, apart = false, each = () => {} }) {
  const batches = batchesOf(path, sites, files), players = new Players(apart), reading = new Reading(sites), damaged = [];
  await shareOut({
    worker: fileURLToPath(import.meta.url), data: { round: "reading", path, apart }, jobs: batches, threads,
    each(result, batch) {
      players.add(result.census, batch);
      reading.join(result.reading);
      damaged.push(...result.damaged);
      each(batch, batches.length);
    },
  });
  return { batches: without(damaged, batches), players: players.decide(), reading, damaged };
}

/** Whether a module is the one that was launched, even if it was through a link to its folder. */
export function isLaunched(url) {
  const [, path] = process.argv;
  return isMainThread && path !== undefined && existsSync(path) && realpathSync(path) === realpathSync(fileURLToPath(url));
}

if (!isMainThread && workerData?.round === "reading") {
  serve(({ path, apart }) => {
    const zip = new Zip(path);
    return (batch) => readBatch(zip, batch, apart);
  });
} else if (isLaunched(import.meta.url)) {
  const [path, threads = "4"] = process.argv.slice(2), began = Date.now();
  if (!path) throw new Error("node reading.mjs <zip> [threads]");
  const { batches, players, reading, damaged } = await firstRound({ path, threads: Number(threads) });
  const n = (x) => x.toLocaleString("en-US"), levels = ["baratas", "medianas", "caras"], main = levels.filter((_, k) => players.main[k]).join(", ");
  const each = levels.map((level, k) => `${level}, ${n(players.all[k])}`).join("; ");
  console.log(reading.text());
  for (const { name, message } of damaged) console.log(`No se ha leído ${plain(name)}: ${plain(message)}`);
  console.log(`En ${n(batches.length)} tandas cuentan ${n(total(players.all))} manos (${each}) de `
    + `${n(players.withHands(1, [0, 1, 2]))} jugadores.`);
  console.log(`Repetidas: ${n(players.repeated.reduce((sum, list) => sum + list.length, 0))} manos.`);
  console.log(`Grupo principal: mesas ${main}. En él, ${n(players.withHands(100))} jugadores tienen 100 manos o más (hacen falta 1,000).`);
  console.log(`Ha tardado ${((Date.now() - began) / 1000).toFixed(1)} segundos.`);
}
