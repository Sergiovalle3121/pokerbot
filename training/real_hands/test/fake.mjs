// Made-up hands whose truth is known, in files like those of HandHQ: to try the whole program without the data.
//
//   node fake.mjs <folder> [set ...] [--seed 1] [--size 1] [--files]
//
// People that somebody invented sit at money tables and play with random cards; a name is always the same person.
// Each set goes to its own folder: `hands.zip`, what the program gets; `hands.jsonl.gz`, how each hand has to be
// read, with everybody's cards and who each one is; and `truth.json`, what has to be found (see truth.mjs). With
// `--files`, the files are also out of the zip, in `files`.
//
//   mixed      all kinds of people and of sites, without anything odd
//   odd        the same with odd hands, hands to skip, broken files and a zip written the hard way
//   few        a few hands of mixed. Here, and in odd, the truth also has what each of the ten would do in each box
//   careful    everybody is a stranger like the normal one, but folds more; and in loose, less
//   only-0...  a single person at every table, one set for each of the ten: what is foreseen for it has to happen
import fs from "node:fs";
import path from "node:path";
import { gzipSync } from "node:zlib";
import { fileURLToPath } from "node:url";
import { beatsOf, keepFlops, takeFlops } from "./fake/cards.mjs";
import { fnv, truthOf } from "./fake/found.mjs";
import { SITES, asRead, fileOf, print, sheet } from "./fake/handhq.mjs";
import { KEPT, SPOILED } from "./fake/odd.mjs";
import { PEOPLE, STRANGERS, cardsOf, chances } from "./fake/people.mjs";
import { CALL, FOLD, SHOWN, Table, look } from "./fake/table.mjs";
import { readZip, writeZip } from "./fake/zip.mjs";

/** How often a person does not bet exactly one of the sizes of the bot: ODD_SIZES in people.py. */
const ODD_SIZES = 0.5;

/** Random numbers from 0 to 1, always the same ones for the same text (the generator is known as sfc32). */
function generator(text) {
  let [a, b, c, d] = ["a", "b", "c", "d"].map((letter) => fnv(text + letter) | 0);
  const next = () => {
    const t = (((a + b) | 0) + d) | 0;
    d = (d + 1) | 0;
    a = b ^ (b >>> 9);
    b = (c + (c << 3)) | 0;
    c = ((c << 21) | (c >>> 11)) + t | 0;
    return (t >>> 0) / 4294967296;
  };
  for (let k = 0; k < 20; k++) next();
  return next;
}
const below = (random, n) => Math.floor(random() * n);
const some = (random, list) => list[below(random, list.length)];

// --- The people -----------------------------------------------------------------------------------------------

/** 22 letters that stand for 16 bytes, like those of the files. */
const nameOf = (random) => Buffer.from(Array.from({ length: 16 }, () => below(random, 256))).toString("base64").slice(0, 22);

/** Somebody of this kind. The one that changes is normal for 25 hands and wild after that, as in people.py. */
function somebody(kind, name, random) {
  const self = { name, kind, hands: 0, often: 0.3 + random() };
  if (kind === "cambia") self.plays = (rules) => PEOPLE[self.hands < 25 ? "normal" : "loca"](rules);
  else self.plays = PEOPLE[kind] ?? STRANGERS[kind](random);
  return self;
}

// --- A hand -----------------------------------------------------------------------------------------------------

/** What a person means by a raise is not always one of the sizes of the bot, exactly as in `apply` of sim.rs. */
function nudge(table, to, least, random) {
  const i = table.turn, most = table.put[i] + table.chips[i];
  if (random() >= ODD_SIZES || to >= most) return to;
  const nudged = table.current + Math.floor((to - table.current) * (0.8 + 0.5 * random()));
  return nudged > 0.92 * most ? most : Math.max(nudged, least);
}

/** Deals and plays. `quits` is how often somebody folds when it could go on for free; `capped`, that nobody bets after the first street. */
function play(hand, random, { quits = 0, capped = false } = {}) {
  const deck = Array.from({ length: 52 }, (_, c) => c), n = hand.names.length;
  for (let k = 0; k < 5 + 2 * n; k++) {
    const other = k + below(random, 52 - k);
    [deck[k], deck[other]] = [deck[other], deck[k]];
  }
  hand.board = deck.slice(0, 5);
  hand.holes = hand.names.map((_, i) => [deck[5 + 2 * i], deck[6 + 2 * i]].sort((a, b) => (b % 13) - (a % 13)));
  hand.acts = [];
  const { stacks, big, first, posts, antes } = hand;
  const table = new Table({ stacks, big, first, live: posts.map((post) => post.live), dead: posts.map((post, i) => post.dead + antes[i]) });
  hand.table = table;
  while (!table.over && !(capped && table.street > 0)) {
    const i = table.turn, seen = look(table), board = hand.board.slice(0, SHOWN[table.street]), own = hand.holes[i];
    const often = chances(hand.people[i].plays, seen, cardsOf(own, board, board.length ? beatsOf(...own, board) : 0));
    let left = random() * often.reduce((a, b) => a + b, 0), action = often.findLastIndex((share) => share > 0);
    for (let k = 0; k < 10; k++) {
      if (left < often[k]) {
        action = k;
        break;
      }
      left -= often[k];
    }
    if (quits && table.owes(i) === 0 && random() < quits) action = FOLD;
    hand.acts.push(table.act(action, action > CALL ? nudge(table, seen.legal[action], seen.legal.least, random) : 0));
  }
  if (!capped) return true;
  if (table.over || table.alive().some((i) => table.chips[i] === 0)) return false;
  table.street = 3; // the cards that are left come out all the same
  hand.capped = true;
  return true;
}

/** iPoker does not tell who is all in: if the others go on betting, PokerKit makes up calls and nobody can tell what happened. */
const clear = ({ site, acts }) =>
  site !== "IPN" || !acts.some(({ allIn, street }, k) => allIn && acts.slice(k + 1).some(({ street: later, kind }) => later > street || kind === "raise"));

// --- A table ----------------------------------------------------------------------------------------------------

const TOWNS = ["RIVERTON", "ASHFORD", "MILL CREEK", "OAKDALE", "STONY POINT", "EASTGATE"];
const HOUR = 3600;

/** Some chairs, who sits on them and with how much. Everybody keeps its chips from one hand to the next. */
class Room {
  constructor({ site, level, size, fewest, crowd, shorts }, random) {
    Object.assign(this, { site, level, size, fewest, crowd, shorts, random, big: level, small: level === 25 ? 10 : level / 2 });
    this.label = site === "IPN" ? "HandHQ" : site === "ABS" ? some(random, TOWNS) : site === "PTY" ? `Table ${125000 + below(random, 900)}` : nameOf(random);
    this.seats = new Array(size).fill(null);
    this.button = below(random, size);
    const wants = fewest + Math.max(below(random, size - fewest + 1), below(random, size - fewest + 1));
    while (this.filled().length < wants) this.sit();
  }
  filled() {
    return this.seats.filter(Boolean);
  }
  /** Half of them with a hundred big blinds, and the others with anything from twenty to two hundred and fifty. */
  buys() {
    const { random, big, shorts } = this;
    if (random() < shorts) return Math.round(big * (3 + 12 * random()));
    return random() < 0.5 ? 100 * big : Math.round(big * (20 + 230 * random()));
  }
  sit() {
    const { random, crowd, seats } = this, here = new Set(this.filled().map(({ who }) => who));
    let who;
    do who = some(random, crowd);
    while (here.has(who) || random() > who.often);
    const chairs = seats.map((_, k) => k).filter((k) => !seats[k]);
    seats[some(random, chairs)] = { who, chips: this.buys() };
  }
  leave(seat) {
    this.seats[seat] = null;
    if (this.filled().length < this.fewest) this.sit();
  }
  /** Whoever is left with little buys more, and whoever has a lot goes home with it. */
  after({ order, left }) {
    const { random, big, seats, shorts } = this;
    order.forEach((seat, i) => {
      seats[seat].chips = left[i];
      seats[seat].who.hands++;
      if (left[i] < (shorts ? 3 : 20) * big) seats[seat].chips = Math.max(this.buys(), left[i]);
      else if (left[i] > 250 * big) this.leave(seat);
    });
    if (random() < 0.12) this.leave(some(random, seats.map((_, k) => k).filter((k) => seats[k])));
    if (random() < 0.15 && this.filled().length < this.size) this.sit();
  }
  /** The button goes to the next one, who is the last of the list. */
  next() {
    const { seats, size } = this;
    do this.button = (this.button + 1) % size;
    while (!seats[this.button]);
    this.order = Array.from({ length: size }, (_, k) => (this.button + 1 + k) % size).filter((k) => seats[k]);
  }
  /** The hand before the cards. */
  hand() {
    const { site, seats, big, small, order } = this, n = order.length, posts = order.map(() => ({ live: 0, dead: 0, text: 0 }));
    // The first one after the button has the small blind; between two, the button has it.
    Object.assign(posts[n === 2 ? 1 : 0], { live: small, text: small });
    Object.assign(posts[n === 2 ? 0 : 1], { live: big, text: big });
    return {
      site, big, small, order, posts, room: this, first: n === 2 ? 1 : 2 % n, antes: order.map(() => 0), seats: order.map((k) => k + 1),
      stacks: order.map((k) => seats[k].chips), people: order.map((k) => seats[k].who), names: order.map((k) => seats[k].who.name),
    };
  }
}

// --- The files ----------------------------------------------------------------------------------------------------

/** Everything that a set is made of, with its own random numbers so that no set depends on another. */
class Maker {
  constructor(set, seed) {
    this.set = set;
    this.random = generator(`${seed}/${set.name}`);
    this.lines = [];
    this.ids = {};
    this.used = {}; // how many odd hands of each kind there are in each site
    this.again = []; // hands that will be another time in a later file
    this.crowds = this.people(set.crowd);
  }

  /** The same people in all the levels of a site. One name is in two sites, and there it is not the same person. */
  people({ kinds, each }) {
    const { random } = this, crowds = {}, sites = [...new Set(this.set.files.map(({ site }) => site))];
    let next = 0;
    for (const site of sites) {
      crowds[site] = Array.from({ length: each[site] ?? each.other }, () => somebody(kinds[next++ % kinds.length], nameOf(random), random));
    }
    if (crowds.FTP && crowds.ABS && kinds.length > 1) {
      const caller = crowds.FTP.find(({ kind }) => kind === "solo paga"), wild = crowds.ABS.find(({ kind }) => kind === "loca");
      if (caller && wild) Object.assign(wild, { name: caller.name, often: 1.3 });
      if (caller) caller.often = 1.3;
    }
    return crowds;
  }

  id(site) {
    this.ids[site] = (this.ids[site] ?? SITES[site].id) + 1 + below(this.random, 900);
    return site === "ONG" ? `R5-${3911111 + below(this.random, 40)}-${this.ids[site]}` : this.ids[site];
  }

  /** The odd thing that happens in this hand: of those that can be, the one that has happened less so far. */
  odd(hand) {
    const { random, used } = this, { site } = hand, seen = (used[site] ??= {});
    const all = random() < 0.6
      ? Object.entries(KEPT).filter(([, way]) => way.sites.includes(site) && way.fits(hand)).map(([name, way]) => ({ ...way, tag: `odd: ${name}` }))
      : SPOILED.map((way) => ({ ...way, tag: `skip: ${way.name}` }));
    const times = all.map(({ tag }) => (seen[tag] ?? 0) + random()), way = all[times.indexOf(Math.min(...times))];
    seen[way.tag] = (seen[way.tag] ?? 0) + 1;
    return way;
  }

  /** Plays the hand until it can be told in a file, and gives its text and what has to be read there. */
  deal(room, when) {
    const { random, set } = this, way = random() < (set.odd ?? 0) ? this.odd(room.hand()) : {};
    for (let tries = 0; tries < 300; tries++) {
      const hand = Object.assign(room.hand(), when);
      way.deal?.(hand, random);
      if (!play(hand, random, way.play) || !clear(hand)) continue;
      hand.id = this.id(room.site);
      const page = sheet(hand, random);
      if (way.write?.(hand, page) === false || way.spoil?.(hand, page) === false) continue;
      try {
        const { hand: read, before } = way.spoil ? { hand: { site: room.site, skipped: way.reason }, before: [] } : asRead(hand);
        const late = hand.posts.flatMap(({ text }, i) => (text < 0 ? [i] : [])); // who had to pay a blind that it owed
        return { hand, page, line: { tag: way.tag ?? null, who: hand.people.map(({ kind }) => kind), cards: hand.holes, late, before, read } };
      } catch {
        // A blind that was lost, or chips that are not told, and then somebody all in: there is no reading that.
      }
    }
    return null;
  }

  /** A file of the archive: two tables at once, so that nobody trusts the order of the hands. */
  file({ site, level, number, hands, size = 6, fewest = 2, day }) {
    const { random, set, again } = this, name = fileOf(site, level, number), text = [], folder = `${site} ${level}`;
    const rooms = [1, 2].map(() => new Room({ site, level, size, fewest, crowd: this.crowds[site], shorts: set.shorts ?? 0 }, random));
    const add = (page, line) => {
      text.push(print({ ...page, index: text.length + 1 }));
      this.lines.push({ ...line, level, number, read: { ...line.read, file: name, index: text.length } });
    };
    let clock = below(random, 20 * HOUR);
    while (text.length < hands) {
      const room = some(random, rooms);
      room.next();
      clock += 15 + below(random, 60);
      const done = this.deal(room, { day, time: clock % (24 * HOUR) });
      if (!done) continue;
      add(done.page, done.line);
      room.after(done.hand);
      // Some hands are twice in the archive, and only the first one counts.
      if (done.line.read.skipped === null && random() < (set.twice ?? 0)) again.push({ folder, ...done, line: { ...done.line, tag: "odd: again" } });
      const old = random() < 0.05 ? again.findIndex((one) => one.folder === folder) : -1;
      if (old >= 0) {
        const [{ page, line }] = again.splice(old, 1);
        add(page, line);
      }
    }
    return { name, data: text.join("\n\n") };
  }

  make() {
    const { set, lines } = this, entries = [];
    for (const plan of set.files) {
      plan.numbers.forEach((number, k) => entries.push(this.file({ ...plan, number, day: 1 + Math.floor((22 * k) / plan.numbers.length) })));
    }
    entries.sort((a, b) => (a.name < b.name ? -1 : 1)); // in an archive, 10 goes before 2
    return set.pack ? set.pack(entries, lines, this.random) : { lines, zip: writeZip(entries.map(({ name, data }) => ({ name: `data/handhq/${name}`, data }))) };
  }
}

// --- The hard archive --------------------------------------------------------------------------------------------------

/** Breaks some files and adds everything else that there may be in the archive. What is lost is taken out of the truth. */
function hardArchive(entries, lines, random) {
  const root = "poker-hand-histories/data/", junk = (n) => Buffer.from(Array.from({ length: n }, () => below(random, 256)));
  const of = (site, level) => entries.filter(({ name }) => name.startsWith(`${site}-`) && name.includes(`_${level}NLH_`));
  const [cut, foreign, ended] = [of("PTY", 25)[0], of("PS", 25)[0], of("ABS", 50)[0]];

  // The file ends in the middle of a hand: that one has to be skipped, and the others are good.
  cut.data = cut.data.slice(0, cut.data.lastIndexOf("actions = [") + 60);
  const last = lines.findLast(({ read }) => read.file === cut.name);
  Object.assign(last, { tag: "skip: the file is cut", before: [], read: { file: cut.name, index: last.read.index, site: "PTY", skipped: "bad-fields" } });
  // Written by another program: the line ends of Windows, a mark at the start, and comments.
  foreign.data = `\ufeff# a comment\n${foreign.data.replaceAll(" f', ", " f # it thinks, and goes away', ")}`.replaceAll("\n", "\r\n");
  ended.data += "\n\n";

  const [broken] = of("FTP", 50), lost = new Set([broken.name]);
  const ways = [{}, { later: true }, { store: true }], files = entries.map(({ name, data }, k) => ({ name: `${root}handhq/${name}`, data, ...(lost.has(name) ? { spoil: true } : ways[k % 3]) }));
  const folders = new Set(files.flatMap(({ name }) => name.split("/").slice(0, -1).map((_, k, parts) => `${parts.slice(0, k + 1).join("/")}/`)));
  const [, one] = files[1].data.toString().split("\n\n");
  const others = [
    { name: `${root}handhq/${fileOf("PS", 50, 91)}`, data: "" },
    { name: `${root}handhq/${fileOf("PS", 50, 92)}`, data: junk(3000) },
    { name: `${root}.DS_Store`, data: junk(6148) },
    { name: `${root}handhq/${fileOf("PS", 50, 1).replace(/[^/]*$/, ".DS_Store")}`, data: junk(6148) },
    { name: `__MACOSX/${root}handhq/${fileOf("PS", 50, 1).replace(/([^/]*)$/, "._$1")}`, data: junk(212) },
    { name: `${root}pluribus/100/1.phh`, data: one.slice(one.indexOf("\n") + 1) },
    { name: `${root}wsop/2023/43/5.phhs`, data: one },
    { name: "poker-hand-histories/README.md", data: "# Not a hand\n" },
  ];
  const all = [...[...folders].map((name) => ({ name, data: "" })), ...files, ...others].sort((a, b) => (a.name < b.name ? -1 : 1));
  return { lines: lines.filter(({ read }) => !lost.has(read.file)), zip: writeZip(all, { big: true, note: "not the real one" }) };
}

// --- The sets -----------------------------------------------------------------------------------------------------------

const range = (from, to) => Array.from({ length: to - from + 1 }, (_, k) => from + k);
const TEN = Object.keys(PEOPLE);
export const SETS = [
  {
    name: "mixed",
    crowd: { kinds: [...TEN, "cambia", ...Object.keys(STRANGERS)], each: { PS: 48, other: 16 } },
    files: [
      // The numbers have gaps, and here the first forty files are the same counting them or by their number.
      { site: "PS", level: 25, numbers: [...range(1, 40), ...range(51, 70)], hands: 70 },
      { site: "PS", level: 50, numbers: range(1, 12), hands: 80 },
      { site: "PS", level: 200, numbers: range(1, 8), hands: 80 },
      { site: "PTY", level: 25, numbers: range(3, 22), hands: 80 },
      { site: "FTP", level: 50, numbers: [...range(1, 9), ...range(11, 16)], hands: 80 },
      { site: "ABS", level: 50, numbers: range(1, 15), hands: 80 },
      { site: "ONG", level: 400, numbers: range(1, 15), hands: 80 },
      { site: "IPN", level: 100, numbers: range(1, 8), hands: 80 },
    ],
  },
  {
    name: "few", foreseen: true, shorts: 0.15, crowd: { kinds: [...TEN, "cambia", ...Object.keys(STRANGERS)], each: { other: 24 } },
    files: [["PS", 25, 3], ["PTY", 25, 1], ["FTP", 50, 1], ["ABS", 50, 1], ["ONG", 400, 1], ["IPN", 100, 1]].map(([site, level, n]) => ({ site, level, numbers: range(1, n), hands: 60 })),
  },
  {
    name: "odd", foreseen: true, odd: 0.4, twice: 0.03, shorts: 0.15, pack: hardArchive,
    crowd: { kinds: [...TEN, "cambia", ...Object.keys(STRANGERS)], each: { other: 24 } },
    files: [
      { site: "PS", level: 25, numbers: range(1, 6), hands: 100 },
      { site: "PS", level: 50, numbers: range(1, 4), hands: 100, size: 9, fewest: 6 },
      { site: "PTY", level: 25, numbers: range(1, 5), hands: 100 },
      { site: "PTY", level: 400, numbers: range(1, 2), hands: 100, size: 10, fewest: 7 },
      { site: "FTP", level: 50, numbers: range(1, 5), hands: 100 },
      { site: "ABS", level: 50, numbers: range(1, 3), hands: 100 },
      { site: "ABS", level: 400, numbers: range(1, 3), hands: 100 },
      { site: "ONG", level: 600, numbers: range(1, 5), hands: 100 },
      { site: "IPN", level: 100, numbers: range(1, 4), hands: 100, size: 10 },
    ],
  },
  { name: "careful", folds: "more", crowd: { kinds: ["cauta"], each: { other: 24 } } },
  { name: "loose", folds: "less", crowd: { kinds: ["suelta"], each: { other: 24 } } },
  ...TEN.map((kind, k) => ({ name: `only-${k}`, only: kind, crowd: { kinds: [kind], each: { other: 24 } } })),
];
for (const set of SETS) {
  set.files ??= [["PS", 25, 15], ["PTY", 25, 10], ["FTP", 50, 10]].map(([site, level, n]) => ({ site, level, numbers: range(1, n), hands: 100, fewest: 3 }));
}

// --- The command ----------------------------------------------------------------------------------------------------------

/** Makes one set in its folder and gives what there is to find in it. */
export function make(name, folder, { seed = 1, size = 1, unpacked = false } = {}) {
  const set = SETS.find((one) => one.name === name);
  if (!set) throw new Error(`there is no set called ${name}`);
  const files = set.files.map((plan) => ({ ...plan, hands: Math.max(5, Math.round(plan.hands * size)) }));
  const { lines, zip } = new Maker({ ...set, files }, seed).make(), truth = { set: name, seed, size, only: set.only ?? null, folds: set.folds ?? null, ...truthOf(lines, set) };
  fs.mkdirSync(folder, { recursive: true });
  fs.writeFileSync(path.join(folder, "hands.zip"), zip);
  fs.writeFileSync(path.join(folder, "hands.jsonl.gz"), gzipSync(lines.map((line) => JSON.stringify(line)).join("\n")));
  fs.writeFileSync(path.join(folder, "truth.json"), JSON.stringify(truth, null, 1));
  for (const { name: inside, text } of unpacked ? readZip(zip) : []) {
    if (text === null || inside.endsWith("/")) continue;
    const file = path.join(folder, "files", inside);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, text);
  }
  return { truth, lines, zip };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const words = process.argv.slice(2), option = (name, other) => (words.includes(name) ? Number(words.splice(words.indexOf(name), 2)[1]) : other);
  const seed = option("--seed", 1), size = option("--size", 1), unpacked = words.includes("--files"), [folder, ...names] = words.filter((word) => word !== "--files");
  if (!folder) {
    console.log("node fake.mjs <folder> [set ...] [--seed 1] [--size 1] [--files]");
    process.exit(); // without complaining: `node --test` runs everything that is in this folder
  }
  // The flops take some minutes the first time, and are kept for the next one.
  const flops = path.join(folder, "flops.bin");
  if (fs.existsSync(flops)) takeFlops(fs.readFileSync(flops));
  fs.mkdirSync(folder, { recursive: true });
  for (const { name } of SETS.filter((set) => !names.length || names.includes(set.name))) {
    const start = Date.now(), { lines, zip } = make(name, path.join(folder, name), { seed, size, unpacked });
    fs.writeFileSync(flops, keepFlops());
    console.log(`${name}: ${lines.length} hands, ${(zip.length / 1e6).toFixed(1)} MB, ${((Date.now() - start) / 1000).toFixed(0)} s`);
  }
}
