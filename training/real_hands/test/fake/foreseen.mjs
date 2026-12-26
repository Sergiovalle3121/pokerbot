// What each of the ten would do where the players of a made-up hand were: annex C of the plan, written again
// without looking at how the program does it. The cards of a player are not seen, so a person answers with all those
// that it could have, and the ones with which it would have done the same until then weigh more.
import { HIGH, LOW, PAIRS, holding, start, strengths } from "./cards.mjs";
import { CUTS, PEOPLE, chances } from "./people.mjs";
import { CALL, SHOWN, Table, look } from "./table.mjs";

const RIVER = 3, SLIP = 0.1, BIG = 0.9, GONE = 65535, PERSONS = Object.values(PEOPLE);
const total = (list) => list.reduce((a, b) => a + b, 0);

/** The names of the rows: the ten, the four that the bot copies on the last street, and all but the last one together. */
export const ROWS = [...Object.keys(PEOPLE), "four", "nine"];
const FOUR = ["normal", "loca", "casi no se retira", "tramposo"].map((name) => ROWS.indexOf(name)), NINE = [0, 1, 2, 3, 4, 5, 6, 7, 8];

/** The pairs that get the same answer, to ask it only once: which class each one is in, and the cards of each class. */
function classesOf(board) {
  const beats = board.length ? strengths(board) : null, of = new Uint16Array(PAIRS), cards = [], ids = new Map();
  for (let p = 0; p < PAIRS; p++) {
    const [a, b] = [HIGH[p], LOW[p]];
    if (board.includes(a) || board.includes(b)) {
      of[p] = GONE;
      continue;
    }
    // Before the flop the rules only look at how good the start is, and after it at what is between two of the cuts.
    const share = beats ? beats[p] / 255 : 0, { own, draw } = beats ? holding(a, b, board, share) : { own: false, draw: false }, good = start(a, b);
    const key = beats ? `${CUTS.filter((cut) => share >= cut).length} ${own} ${draw}` : `${good.worth} ${good.rank}`;
    if (!ids.has(key)) ids.set(key, cards.push({ ...good, beats: share, own, draw }) - 1);
    of[p] = ids.get(key);
  }
  return { of, cards };
}
const START = classesOf([]);

/** For each decision of a hand, a row for each of `ROWS`: how often they would fold, check or call, and bet or raise. */
export function foresee({ names, stacks, blinds, dead, board, acts, bigBlind }) {
  const cents = (x) => Math.round(x * bigBlind * 100), classes = [START], each = (value) => names.map(() => PERSONS.map(value));
  const table = new Table({ big: cents(1), first: acts[0].who, stacks: stacks.map(cents), live: blinds.map((x, i) => cents(x - dead[i])), dead: dead.map(cents) });
  const weights = each(() => new Float64Array(PAIRS).fill(1)), nine = each(() => 1), four = each(() => 1), arrived = new Set();
  return acts.map(({ who: i, kind, to, adds }) => {
    const { street } = table, seen = look(table), { owes, pot } = seen.exact, { of, cards } = (classes[street] ??= classesOf(board.slice(0, SHOWN[street])));
    const did = kind === "fold" ? 0 : kind === "bet" || kind === "raise" ? 2 : 1, ways = 1 + (owes > 0) + seen.legal.some((least, k) => k > CALL && least >= 0);
    const opens = street === RIVER && kind === "bet", big = cents(adds) / pot >= BIG;
    // The bot forgets which of the four it has in front when the last street begins, and starts to learn it there.
    if (street === RIVER && !arrived.has(i)) four[i].fill(1);
    if (street === RIVER) arrived.add(i);
    const moved = [], rows = PERSONS.map((person, k) => {
      const mine = weights[i][k], inClass = new Float64Array(cards.length), said = [0, 0, 0];
      for (let p = 0; p < PAIRS; p++) if (of[p] !== GONE) inClass[of[p]] += mine[p];
      let all = 0, kept = 0;
      const same = cards.map((own, c) => {
        const often = chances(person, seen, own), bets = often.slice(CALL + 1), three = [often[0], often[1], total(bets)];
        let likely = (1 - SLIP) * three[did] + SLIP / ways;
        if (opens) {
          const bigOnes = total(bets.filter((_, a) => seen.legal[a + CALL + 1] / pot >= BIG));
          likely *= 0.9 * (three[2] > 0 ? (big ? bigOnes : three[2] - bigOnes) / three[2] : 0.5) + 0.05;
        }
        three.forEach((x, j) => { said[j] += inClass[c] * x; });
        all += inClass[c];
        kept += inClass[c] * likely;
        return likely;
      });
      for (let p = 0; p < PAIRS; p++) mine[p] = of[p] === GONE ? 0 : mine[p] * same[of[p]];
      moved.push(kept / all);
      return said.map((x) => x / all);
    });
    const together = (list, likes) => [0, 1, 2].map((j) => total(list.map((k) => likes[k] * rows[k][j])) / total(list.map((k) => likes[k])));
    const out = [...rows, together(FOUR, four[i]), together(NINE, nine[i])];
    moved.forEach((x, k) => {
      nine[i][k] *= x;
      four[i][k] *= x;
    });
    table.act(did, cents(to));
    return out;
  });
}
