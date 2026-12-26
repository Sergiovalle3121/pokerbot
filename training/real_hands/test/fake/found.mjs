// What there is to find in some made-up hands: counted again from the plan (its annexes A, B, D, E and F) with the
// hands as they have to be read, without looking at how the program does it.
import { beatsOf } from "./cards.mjs";
import { ROWS, foresee } from "./foreseen.mjs";

/** FNV-1a of 32 bits: the number that stands for each player. */
export function fnv(text) {
  let h = 2166136261;
  for (const x of Buffer.from(text)) h = Math.imul(h ^ x, 16777619);
  return h >>> 0;
}

// --- Annex B: the forty boxes --------------------------------------------------------------------------------------

const STREETS = ["flop", "turn", "river"];
export const BOXES = [
  "pre nadie ha subido", "pre una subida", "pre dos o mas", "pre ciega grande gratis",
  ...STREETS.flatMap((s) => ["lleva", "no lleva"].flatMap((l) => ["uno", "varios"].map((n) => `${s} gratis, ${l}, ${n}`))),
  ...STREETS.flatMap((s) => ["chica", "media", "grande", "otra vez"].flatMap((z) => ["uno", "varios"].map((n) => `${s} ante ${z}, ${n}`))),
];
const boxOf = Object.fromEntries(BOXES.map((name, k) => [name, k]));
/** Small, medium or big: `x` is what has to be paid out of what there was in the pot without it. */
const sizeOf = (x) => (x <= 0.36 ? "chica" : x >= 0.9 ? "grande" : "media");

export function box({ street, raises, owes, share, leads, rivals }) {
  if (street === 0) return boxOf[raises > 1 ? "pre dos o mas" : raises === 1 ? "pre una subida" : owes > 0 ? "pre nadie ha subido" : "pre ciega grande gratis"];
  const s = STREETS[street - 1], n = rivals > 1 ? "varios" : "uno";
  if (owes === 0) return boxOf[`${s} gratis, ${leads ? "lleva" : "no lleva"}, ${n}`];
  return boxOf[`${s} ante ${raises > 1 ? "otra vez" : sizeOf(share)}, ${n}`];
}
/** What was done: 0 to fold, 1 to check or call, 2 to bet or raise. */
const didOf = ({ kind }) => (kind === "fold" ? 0 : kind === "check" || kind === "call" ? 1 : 2);

// --- Annex A: the memory of each player and what is read in it ----------------------------------------------------------

const EMPTY = { hands: 0, entered: 0, raised: 0, faced: 0, folded: 0, reraised: 0, later: 0, bets: 0, facedBet: 0, foldedBet: 0, jammed: 0 };
export const TALLIES = Object.keys(EMPTY);

/** The eleven tallies of memory.rs after one more hand. */
function remember(memory, who, { acts }) {
  let street = 0, raises = 0, entered = 0, raised = 0, jammed = 0;
  for (const act of acts) {
    if (act.street !== street) [street, raises] = [act.street, 0];
    const did = didOf(act);
    if (act.who === who) {
      if (street === 0) {
        if (act.kind === "call" || did === 2) entered = 1;
        if (did === 2) raised = 1;
        if (raises > 0) {
          memory.faced++;
          memory.folded += did === 0;
          memory.reraised += did === 2;
        }
      } else {
        memory.later++;
        memory.bets += did === 2;
        if (raises > 0) {
          memory.facedBet++;
          memory.foldedBet += did === 0;
        }
      }
      if (did === 2 && act.allIn) jammed = 1;
    }
    raises += did === 2;
  }
  memory.hands++;
  memory.entered += entered;
  memory.raised += raised;
  memory.jammed += jammed;
}
const STRONG = [[0.665, 0.149, 0.186, 0.662, 0.23, 0.108, 0.285, 0.534, 0.046], [0.552, 0.27, 0.178, 0.538, 0.339, 0.123, 0.365, 0.276, 0.115],
  [0.627, 0.136, 0.237, 0.645, 0.247, 0.108, 0.331, 0.326, 0.05], [0.616, 0.147, 0.236, 0.702, 0.175, 0.124, 0.304, 0.444, 0.057],
  [0.648, 0.096, 0.256, 0.642, 0.2, 0.158, 0.321, 0.296, 0.029]];
const FOLKS = [[0.505, 0.245, 0.25, 0.583, 0.354, 0.064, 0.32, 0.405, 0.027], [0.542, 0.229, 0.229, 0.582, 0.351, 0.067, 0.287, 0.551, 0.029],
  [0.685, 0.292, 0.023, 0.664, 0.328, 0.008, 0.336, 0.404, 0.02], [0.525, 0.249, 0.226, 0.566, 0.384, 0.05, 0.292, 0.47, 0.035],
  [0.453, 0.064, 0.483, 0.573, 0.176, 0.251, 0.507, 0.232, 0.046]];
/** The eight bytes that the bot sees of a rival. The app works them out with 32 bits, and one in each hundred is another one. */
export function readOf(m) {
  const f = Math.fround, rate = (hits, tries, before) => f(f(hits + f(6 * f(before))) / f(tries + 6));
  return [rate(m.entered, m.hands, 0.3), rate(m.raised, m.hands, 0.2), rate(m.reraised, m.faced, 0.15), rate(m.folded, m.faced, 0.6),
    rate(m.bets, m.later, 0.35), rate(m.foldedBet, m.facedBet, 0.45), rate(m.jammed, m.hands, 0.08), f(m.hands / (m.hands + 15))].map((x) => Math.floor(f(f(255 * x) + 0.5)));
}
/** How likely it is that somebody with these eight bytes is a strong player: `leer` of the other plan. */
export function strongOf(bytes) {
  const r = bytes.map((x) => x / 255), h = Math.round((15 * r[7]) / (1 - r[7])), [fr, la, fb] = [0.37 * h, 0.95 * h, 0.35 * h];
  const k = (i, before, n) => Math.min(n, Math.max(0, (n + 6) * r[i] - 6 * before)), ln = (x) => Math.log(Math.max(0.02, x));
  const en = k(0, 0.3, h), ja = k(6, 0.08, h), ra = Math.min(en, k(1, 0.2, h)), be = k(4, 0.35, la), fd = k(5, 0.45, fb);
  let fo = k(3, 0.6, fr), re = k(2, 0.15, fr);
  if (fo + re > fr) [fo, re] = [(fo * fr) / (fo + re), (re * fr) / (fo + re)];
  const like = (f) => (h - en) * ln(f[0]) + (en - ra) * ln(f[1]) + ra * ln(f[2]) + fo * ln(f[3]) + (fr - fo - re) * ln(f[4]) + re * ln(f[5])
    + be * ln(f[6]) + (la - be) * ln(1 - f[6]) + fd * ln(f[7]) + (fb - fd) * ln(1 - f[7]) + ja * ln(f[8]) + (h - ja) * ln(1 - f[8]);
  const s = STRONG.map(like), g = FOLKS.map(like), top = Math.max(...s, ...g), mean = (list) => list.reduce((sum, x) => sum + Math.exp(x - top), 0) / 5;
  return (0.3 * mean(s)) / (0.3 * mean(s) + 0.7 * mean(g));
}
const LOOKS_LIKE_FOLKS = 0.301;

// --- Annexes D and E: the smallest bet and the last street ----------------------------------------------------------------

export const CELLS = ["flop 1 <3", "flop 1 3-10", "flop 1 10+", "turn 1 <5", "turn 1 5-10", "turn 1 10+", "flop 2 10+", "turn 2 10+"];
function cellOf(street, rivals, pot) {
  if (rivals > 2 || (rivals === 2 && pot < 10)) return -1;
  if (rivals === 2) return street === 1 ? 6 : 7;
  return street === 1 ? (pot < 3 ? 0 : pot < 10 ? 1 : 2) : pot < 5 ? 3 : pot < 10 ? 4 : 5;
}
export const SEVEN = ["se retira ante chica", "se retira ante media", "se retira ante grande", "apuesta gratis, lleva", "apuesta gratis, no lleva", "faroles, apuesta chica", "faroles, apuesta grande"];
/** Some sites, like Ongame, hide who bluffed: the plan only counts the bluffs of those where 95 % of who bet last on the river and was called shows. */
function hidesBluffs(hands) {
  const seen = {};
  for (const { read: { site, acts, names, shown } } of hands) {
    const gone = new Set(acts.filter((act) => act.kind === "fold").map((act) => act.who)), last = acts.findLast((act) => act.street === 3 && didOf(act) === 2);
    if (!last || names.length - gone.size < 2) continue;
    const row = (seen[site] ??= [0, 0]);
    row[shown[last.who] ? 1 : 0]++;
  }
  return new Set(Object.keys(seen).filter((site) => seen[site][1] < 0.95 * (seen[site][0] + seen[site][1])));
}

// --- Everything --------------------------------------------------------------------------------------------------------------

const HAND = 300, EVENING = 75, FILES = 40;
const three = (n) => Array.from({ length: n }, () => [0, 0, 0]);

/**
 * All that a right program has to find. `lines` are those of `hands.jsonl`, by folder, by file and in their order. With
 * `foreseen`, also what each of the ten would do in each box: that takes some milliseconds for each decision.
 */
export function truthOf(lines, { foreseen = false } = {}) {
  const reading = {}, seen = new Set(), counts = [], files = {};
  for (const { read, before, late, level, who } of lines) {
    const site = (reading[read.site] ??= { files: 0, hands: 0, skipped: {}, repeated: 0, antes: 0, noChips: 0, otherTables: 0, counted: 0 }), folder = `${read.site} ${level}`;
    const list = (files[folder] ??= []);
    if (list.at(-1) !== read.file) {
      list.push(read.file);
      site.files++;
    }
    site.hands++;
    if (read.skipped) {
      site.skipped[read.skipped] = (site.skipped[read.skipped] ?? 0) + 1;
      continue;
    }
    const key = `${read.site}|${read.id}`, again = seen.has(key), antes = read.antes.some((x) => x > 0), dark = read.stacks.includes(null);
    seen.add(key);
    site.repeated += again;
    site.antes += antes;
    site.noChips += dark;
    const other = read.names.length < 3 || read.names.length > 6;
    site.otherTables += other;
    if (again || antes || dark || other) continue;
    site.counted++;
    counts.push({ read, before, late, who, evening: `${folder}/${Math.floor((list.length - 1) / FILES)}` });
  }

  const players = new Map();
  for (const { read, who } of counts) {
    read.names.forEach((name, i) => {
      const id = `${read.site}|${name}`, group = fnv(id) % 200;
      if (!players.has(id)) players.set(id, { site: read.site, name, kind: who[i], hands: 0, group, half: group % 2 ? "test" : "fit", tally: { ...EMPTY }, at: {} });
      players.get(id).hands++;
    });
  }

  const plain = three(40), weighted = three(40), folks = three(40), bySite = {}, byKind = {}, doubt = new Array(40).fill(0);
  const weigh = (id) => Math.min(1, HAND / players.get(id).hands);
  // Each of these is counted for everybody and for who looks like people, and in the last street for each half of the players.
  const small = { everybody: three(8), folks: three(8) }, smallWeighted = { everybody: three(8), folks: three(8) };
  // Of who looks like people and folds enough: how often he has only others like him in front and nobody has bet, in each of the eight
  // places; what he does before the other bets of the flop and the turn, and what the nine would do; and who makes him the smallest ones.
  const chances = new Array(8).fill(0), others = { times: 0, weight: 0, folds: 0, nine: 0 }, makers = new Map(), leads = CELLS.map(() => [0, 0]);
  const numbers = () => SEVEN.map(() => ({ times: 0, yes: 0, weight: 0, weighted: 0 }));
  const seven = Object.fromEntries(["all", "fit", "test"].map((half) => [half, { everybody: numbers(), folks: numbers() }]));
  const river = (k, yes, id, strong) => {
    for (const half of ["all", players.get(id).half]) {
      for (const set of ["everybody", ...(strong <= LOOKS_LIKE_FOLKS ? ["folks"] : [])]) {
        const row = seven[half][set][k];
        row.times++;
        row.yes += yes;
        row.weight += weigh(id);
        row.weighted += yes * weigh(id);
      }
    }
  };
  const hides = hidesBluffs(counts), said = foreseen ? BOXES.map(() => three(ROWS.length)) : null;
  const squares = new Array(40).fill(0); // of the weights: with them one knows how much chance there is in each box
  let evening = null, memory = null, decisions = 0;
  for (const { read, before, late, evening: here, who } of counts) {
    if (here !== evening) [evening, memory] = [here, new Map()]; // it starts from nothing in each forty files
    const ids = read.names.map((name) => `${read.site}|${name}`), now = ids.map((id) => {
      if (!memory.has(id) || memory.get(id).hands === EVENING) memory.set(id, { ...EMPTY });
      return readOf(memory.get(id));
    });
    const strong = now.map(strongOf), counted = read.stacks.map((all) => all >= 15 && all <= 150);
    const theirs = said && foresee(read), softs = ids.map((_, i) => strong[i] <= LOOKS_LIKE_FOLKS && now[i][5] >= 90), smallest = new Set();
    before.forEach(({ street, owes, alive, rivals, pot }, k) => {
      const { who: i } = read.acts[k], cell = street === 1 || street === 2 ? cellOf(street, rivals, pot) : -1;
      if (cell >= 0 && owes === 0 && alive.every((j) => j === i || softs[j])) chances[cell] += weigh(ids[i]);
    });
    before.forEach((state, k) => {
      const act = read.acts[k], i = act.who, did = didOf(act), at = box(state), w = weigh(ids[i]);
      if (!counted[i]) return;
      decisions++;
      squares[at] += w * w;
      const tables = [[plain, 1], [weighted, w], [(bySite[read.site] ??= three(40)), 1], [(byKind[who[i]] ??= three(40)), 1]];
      if (strong[i] <= LOOKS_LIKE_FOLKS) tables.push([folks, w]);
      for (const [table, n] of tables) table[at][did] += n;
      if (said) said[at].forEach((row, who) => theirs[k][who].forEach((x, j) => { row[j] += w * x; }));
      // Whoever had to pay a late blind did not choose to play: formato.md would rather not count what it does before the flop.
      if (state.street === 0 && late.includes(i)) doubt[at]++;
    });
    for (const street of [1, 2]) {
      const first = read.acts.findIndex((act) => act.street === street && act.kind === "bet");
      if (first < 0 || read.acts[first].to > 1.05 + 1e-9) continue;
      const { pot, rivals } = before[first], cell = cellOf(street, rivals, pot), answered = new Set();
      for (let k = first + 1; cell >= 0 && read.acts[k]?.street === street; k++) {
        const { who: i } = read.acts[k], did = didOf(read.acts[k]);
        if (!answered.has(i)) smallest.add(k);
        if (!answered.has(i) && counted[i] && softs[i]) {
          const { who: maker } = read.acts[first], w = weigh(ids[i]);
          makers.set(ids[maker], (makers.get(ids[maker]) ?? 0) + w);
          leads[cell][0] += w;
          if (before[k].leads) leads[cell][1] += w;
        }
        if (!answered.has(i) && counted[i]) {
          for (const set of ["everybody", ...(strong[i] <= LOOKS_LIKE_FOLKS && now[i][5] >= 90 ? ["folks"] : [])]) {
            small[set][cell][did]++;
            smallWeighted[set][cell][did] += weigh(ids[i]);
          }
        }
        answered.add(i);
        if (did === 2) break;
      }
    }
    before.forEach(({ street, owes }, k) => {
      const { who: i } = read.acts[k], w = weigh(ids[i]);
      if (street < 1 || street > 2 || owes === 0 || !counted[i] || !softs[i] || smallest.has(k)) return;
      others.times++;
      others.weight += w;
      if (didOf(read.acts[k]) === 0) others.folds += w;
      if (theirs) others.nine += w * theirs[k].at(-1)[0];
    });
    const last = read.acts.findIndex((act) => act.street === 3);
    if (last >= 0 && before[last].alive.length === 2) {
      for (let k = last; k < read.acts.length; k++) {
        const { who: i } = read.acts[k], did = didOf(read.acts[k]), { owes, raises, share, leads, pot } = before[k];
        if (!counted[i]) continue;
        if (owes > 0 && raises === 1) river(["chica", "media", "grande"].indexOf(sizeOf(share)), did === 0, ids[i], strong[i]);
        if (owes > 0) continue;
        river(leads ? 3 : 4, did === 2, ids[i], strong[i]);
        const answer = read.acts[k + 1];
        if (did !== 2 || answer?.kind !== "call" || !read.shown[i] || hides.has(read.site)) continue;
        river(read.acts[k].adds / pot >= 0.9 ? 6 : 5, beatsOf(...read.shown[i], read.board) / 255 < 0.5, ids[i], strong[i]);
      }
    }
    ids.forEach((id, i) => {
      const mine = memory.get(id), player = players.get(id);
      remember(mine, i, read);
      remember(player.tally, i, read);
      if ([10, 25, 50, 75].includes(mine.hands)) (player.at[mine.hands] ??= []).push(+strongOf(readOf(mine)).toFixed(4));
    });
  }

  const round = (table) => table.map((row) => row.map((x) => +x.toFixed(4)));
  for (const half of Object.values(seven)) {
    for (const row of Object.values(half).flat()) [row.weight, row.weighted] = [+row.weight.toFixed(4), +row.weighted.toFixed(4)];
  }
  const weighs = [...players.values()].reduce((sum, { hands }) => sum + Math.min(hands, HAND), 0), made = [...makers.values()].sort((a, b) => b - a);
  const inAHundred = chances.map((x) => +((100 * x) / weighs).toFixed(4)), top = made.slice(0, 10).reduce((a, b) => a + b, 0);
  const kinds = {};
  for (const { kind } of players.values()) kinds[kind] = (kinds[kind] ?? 0) + 1;
  const share = (list) => (list.length ? +((100 * list.filter((p) => p <= LOOKS_LIKE_FOLKS).length) / list.length).toFixed(2) : null);
  const with25 = [...players.values()].filter((player) => player.at[25]);
  return {
    reading, decisions, boxes: BOXES, real: plain, weighted: round(weighted), squares: squares.map((x) => +x.toFixed(4)), folks: round(folks), doubt, bySite, byKind,
    cells: CELLS, small, smallWeighted, chances: inAHundred, others, makers: { all: made.length, top: +((100 * top) / made.reduce((a, b) => a + b, 0)).toFixed(4) },
    leads: leads.map(([all, leading]) => (all > 0 ? +(leading / all).toFixed(4) : null)), sevenNames: SEVEN, seven,
    // The share that looks like folks with 25 hands, once for each player or each time that its memory gets there.
    folksAt25: { players: with25.length, first: share(with25.map((player) => player.at[25][0])), every: share(with25.flatMap((player) => player.at[25])) },
    rows: said && ROWS, foreseen: said && said.map(round),
    kinds, players: [...players.entries()].map(([id, player]) => ({ who: fnv(id), ...player })),
  };
}
