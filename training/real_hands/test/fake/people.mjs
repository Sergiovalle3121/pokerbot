// Who sits at the made-up tables: the people of `people.py`, written rule by rule from that file, and some
// strangers that are none of them. Each one answers a decision with how often it does each of the ten actions.
import { holding, start } from "./cards.mjs";

const FOLD = 0, CALL = 1, SMALLEST = 2, HALF = 4, MOST_OF_IT = 5, POT = 6, HALF_MORE = 7, ALL_IN = 9;
const FLOP = 1, RIVER = 3;

/** What `Look` says of the cards: `beats` are the 255 parts of the other hands that this one beats. */
export function cardsOf([a, b], board, beats) {
  return { ...start(a, b), beats: beats / 255, ...holding(a, b, board, beats / 255) };
}

/** The first rule about a decision counts; what is done only now and then leaves the rest to the next ones. */
class Rules {
  constructor(look, cards) {
    Object.assign(this, { look, cards, left: 1, chances: new Float64Array(10) });
  }
  when(where, action, often = 1) {
    if (!where) return;
    const { look } = this, play = action >= SMALLEST ? look.size(action) : action === FOLD && look.legal[FOLD] >= 0 ? FOLD : CALL;
    const share = this.left * often;
    this.chances[play] += share;
    this.left -= share;
  }
}

/** The numbers of the normal player, all in one place so that a stranger can have others. */
export const NORMAL = { enters: 410, raises: 480, again: 610, folds: [0, 0.1, 0.25, 0.35], givesUp: 0.7, leading: 0.35, probing: 0.12 };

function betsBeforeTheFlop(rules, N) {
  const { look, cards: { worth } } = rules, start = look.street === 0, unraised = look.raises === 0;
  const short = look.stack <= 10, dear = look.dear;
  rules.when(start && short && unraised && worth >= 496, ALL_IN);
  rules.when(start && short && unraised, FOLD);
  rules.when(start && !unraised && dear && worth >= 543, ALL_IN);
  rules.when(start && !unraised && dear, FOLD);
  rules.when(start && unraised && worth >= N.raises, MOST_OF_IT);
  rules.when(start && unraised && worth >= N.enters, CALL);
  rules.when(start && look.raises === 1 && worth >= N.again, POT);
  rules.when(start && look.raises === 1 && worth >= N.enters + 20, CALL);
  rules.when(start && worth >= N.again, CALL);
  rules.when(start, FOLD);
}

function betsFirst(rules, N) {
  const { look, cards: { beats } } = rules, free = look.street >= FLOP && look.free;
  rules.when(free && look.leads && beats >= 0.6, HALF);
  rules.when(free && look.leads, HALF, N.leading);
  rules.when(free && beats >= 0.65, HALF);
  rules.when(free && !look.leads, HALF, N.probing);
  rules.when(free, CALL);
}

function answersBets(rules, N, folds = 1) {
  const { look, cards: { beats, own, draw } } = rules, faced = look.street >= FLOP && !look.free;
  rules.when(faced && beats >= 0.85 && !look.raised && look.raises === 1, POT);
  rules.when(faced && beats >= 0.85, CALL);
  const doubt = N.folds[look.street] * (look.bet >= 0.9 ? 2 : 1) * folds;
  rules.when(faced && own, CALL, 1 - doubt);
  rules.when(faced && own, FOLD);
  rules.when(faced && draw && look.street < RIVER, CALL);
  rules.when(faced, CALL, 1 - N.givesUp * folds);
}

export function normal(rules, N = NORMAL) {
  betsBeforeTheFlop(rules, N);
  betsFirst(rules, N);
  answersBets(rules, N);
}

function givesUp(rules) {
  const { look, cards: { beats, own, draw } } = rules, later = look.street >= FLOP;
  rules.when(later && !look.free && !own && !(draw && look.street < RIVER) && beats < 0.85, FOLD);
  rules.when(later && look.free && !look.leads && beats < 0.65, CALL);
  normal(rules);
}

function onlyCalls(rules) {
  const { look, cards: { worth } } = rules, start = look.street === 0 && look.stack > 12;
  rules.when(start && look.raises === 0 && worth >= 450, CALL);
  rules.when(start && look.raises === 1 && worth >= 496, CALL);
  rules.when(start && look.raises >= 2 && worth >= 610, CALL);
  rules.when(start, FOLD);
  normal(rules);
}

function bigOnTheRiver(rules, bluffs) {
  const { look, cards: { beats } } = rules, last = look.street === RIVER && look.free;
  rules.when(last && beats >= 0.9, HALF_MORE);
  rules.when(last && beats >= 0.75, HALF);
  rules.when(last && beats < 0.4, HALF_MORE, bluffs);
  rules.when(last, CALL);
  normal(rules);
}

/** The second half of `changes`, the wild one. */
function wild(rules) {
  const { look, cards: { worth, beats } } = rules, start = look.street === 0, free = look.street >= FLOP && look.free;
  rules.when(start && look.raises === 0 && worth >= 394, POT);
  rules.when(start && look.raises === 1 && worth >= 496, POT);
  rules.when(start && look.raises === 1 && worth >= 425, CALL);
  rules.when(start && look.raises >= 2 && worth >= 543, ALL_IN);
  rules.when(start, FOLD);
  rules.when(free && beats >= 0.5, POT);
  rules.when(free, POT, 0.6);
  rules.when(free, CALL);
  answersBets(rules, NORMAL, 0.5);
}

function keepsItsPair(rules) {
  const { look, cards: { beats, own } } = rules, later = look.street >= FLOP;
  const strong = beats >= 0.85 && !look.raised && look.raises === 1;
  rules.when(later && !look.free && own && strong, POT);
  rules.when(later && !look.free && own, CALL);
  rules.when(later && look.free && beats >= 0.7, HALF);
  rules.when(later && look.free, CALL);
  normal(rules);
}

function leadsAndPushes(rules) {
  const { look, cards: { rank, beats } } = rules, start = look.first && look.street === 0;
  const free = look.first && look.street >= FLOP && look.free;
  rules.when(start && look.raises === 0 && rank >= 103, MOST_OF_IT);
  rules.when(start && look.raises === 1 && rank >= 142, POT);
  rules.when(free && look.street < RIVER, MOST_OF_IT);
  rules.when(free && beats >= 0.55, MOST_OF_IT);
  rules.when(free, MOST_OF_IT, 0.5);
  rules.when(free, CALL);
  normal(rules);
}

function traps(rules) {
  const { look, cards: { rank, beats, draw } } = rules, start = look.street === 0, later = look.street > FLOP;
  rules.when(start && look.stack <= 8 && rank >= 142, ALL_IN);
  rules.when(start && look.stack <= 8, FOLD);
  rules.when(start && look.raises === 0 && rank >= 131, CALL);
  rules.when(start && look.raises === 1 && rank >= 142, CALL);
  rules.when(start && look.raises >= 2 && rank >= 155, CALL);
  rules.when(start, FOLD);
  rules.when(look.street === FLOP && beats >= 0.7, CALL);
  rules.when(later && beats >= 0.8 && look.raises < 2, POT);
  rules.when(later && beats >= 0.8, CALL);
  rules.when(look.free, CALL);
  rules.when(beats >= 0.5 && look.bet <= 0.75 + 0.02, CALL);
  rules.when(draw && look.street < RIVER, CALL);
  rules.when(look.street >= FLOP, FOLD);
}

function almostNeverFolds(rules) {
  betsBeforeTheFlop(rules, NORMAL);
  betsFirst(rules, NORMAL);
  answersBets(rules, NORMAL, 1 / 3);
}

/** Where some rule about `beats` changes: two hands between the same cuts get the same answer. */
export const CUTS = [0.4, 0.5, 0.55, 0.6, 0.65, 0.7, 0.75, 0.8, 0.85, 0.9];

/** The ten that the program compares everybody with, by the names of `people.py` and of the plan. */
export const PEOPLE = {
  "normal": normal,
  "se rinde": givesUp,
  "solo paga": onlyCalls,
  "farolero": (rules) => bigOnTheRiver(rules, 0.8),
  "farolero sin faroles": (rules) => bigOnTheRiver(rules, 0),
  "loca": wild,
  "no suelta una pareja": keepsItsPair,
  "líder que aprieta": leadsAndPushes,
  "tramposo": traps,
  "casi no se retira": almostNeverFolds,
};

// --- Strangers -----------------------------------------------------------------------------------------------

const sigmoid = (x) => 1 / (1 + Math.exp(-Math.max(-60, Math.min(60, x)))), logit = (p) => Math.log(p / (1 - p));
/** The share of the starting hands that are worse than one of this `worth`, by the table of the plan. */
const WORSE = [[321, 0], [330, 0.036], [350, 0.09], [370, 0.202], [385, 0.288], [400, 0.379], [410, 0.434], [420, 0.477], [430, 0.531],
  [440, 0.566], [450, 0.584], [465, 0.633], [480, 0.677], [496, 0.721], [515, 0.748], [543, 0.821], [575, 0.89], [610, 0.922],
  [650, 0.953], [700, 0.982], [760, 0.986], [850, 0.995], [866, 1]];
function worse(worth) {
  if (worth <= WORSE[0][0]) return 0;
  const k = WORSE.findIndex(([at]) => at >= worth);
  if (k < 0) return 1;
  const [[a, p], [b, q]] = [WORSE[k - 1], WORSE[k]];
  return p + ((q - p) * (worth - a)) / (b - a);
}

/** The flexible stranger of `docs/encargo-reconocer-rivales.md`: ten dials say how it is. */
function flexible([V, R, F, B, A, T, Z, G, E, Y], rules) {
  const { look: m, cards } = rules, { beats: wins } = cards, q = worse(cards.worth), last = m.street === RIVER;
  const draw = cards.draw && !last && !cards.own;
  let does, noise; // it folds, it checks or calls, its first size, the pot, everything
  if (m.street === 0) {
    const v = sigmoid(logit(0.55) + 0.6 * V), r = v * sigmoid(logit(0.46) + 0.9 * R), no = m.free ? 1 : 0;
    const takes = (part, wide) => sigmoid((q - 1 + part) / wide);
    does = [0, 0, 0, 0, 0];
    if (m.raises === 0 && m.stack <= 10) {
      does[4] = takes(Math.min(0.6, 0.75 * v), 0.05) * (m.free ? 0.6 : 1);
      does[no] = 1 - does[4];
    } else if (m.raises > 0 && m.dear) {
      does[4] = takes(0.12 + 0.22 * v, 0.04);
      does[0] = 1 - does[4];
    } else if (m.raises === 0) {
      does[2] = takes(r, 0.05);
      const enters = m.free ? 1 : Math.max(does[2], takes(v, 0.05));
      does[1] = enters - does[2];
      does[0] = 1 - enters;
    } else {
      const once = m.raises === 1;
      does[3] = takes((once ? 0.28 : 0.12) * r + 0.01, 0.03);
      const enters = Math.max(does[3], takes((once ? 0.8 : 0.3) * v, 0.05));
      does[1] = enters - does[3];
      does[0] = 1 - enters;
    }
    noise = m.free ? [0, 0.014, 0.006, 0, 0] : [0.01, 0.008, 0, 0, 0.002];
  } else if (m.free) {
    const good = sigmoid((wins - 0.64) / 0.04), value = sigmoid(logit(0.72) + 0.8 * A - 0.2 * m.several);
    let bluff = sigmoid(logit(0.13) + B + Y * last + 1.2 * m.leads + 0.6 * draw - 0.7 * m.several);
    if (last && wins >= 0.45) bluff *= 0.35;
    const bets = good * value + (1 - good) * bluff, big = sigmoid(logit(0.25) + Z + 0.9 * (wins >= 0.85));
    does = [0, 1 - bets, bets * (1 - big), bets * big, 0];
    noise = [0, 0.012, 0.004, 0.004, 0];
  } else {
    const i = m.street - 1, more = m.raises > 1;
    const base = cards.own ? logit([0.12, 0.25, 0.38][i]) + 0.45 * G : draw ? logit(0.15) : logit([0.6, 0.68, 0.76][i]) - 0.45 * G;
    const folds = sigmoid(base + Math.max(0, 1 + 0.7 * E) * Math.log(Math.max(0.15, m.bet) / 0.5) + 0.9 * F + 0.6 * more);
    const top = sigmoid((wins - 0.86) / 0.02), semi = cards.own ? 0 : sigmoid(logit(0.03) + B - more);
    const raises = top * sigmoid(T - 1.2 * more) + (1 - top) * semi, gone = (1 - raises) * (1 - top) * folds;
    does = [gone, 1 - raises - gone, 0, raises, 0];
    noise = [0.008, 0.008, 0, 0.004, 0];
  }
  const actions = [FOLD, CALL, m.street === 0 ? MOST_OF_IT : HALF, POT, ALL_IN], shares = does.map((x, k) => 0.98 * x + noise[k]);
  for (const k of [4, 3, 2, 0, 1]) rules.when(shares[k] > 0, actions[k], Math.min(1, shares[k] / Math.max(1e-12, rules.left)));
}

/** Bets the least that it can when nobody has bet on the flop or on the turn: so there are answers to that bet. */
function pinches(rules) {
  const { look } = rules, free = look.free && look.street >= FLOP && look.street < RIVER;
  rules.when(free, SMALLEST, 0.7);
  normal(rules);
}

/** Somebody whose connection fell: it checks if it can and folds if it cannot. */
const absent = (rules) => rules.when(true, FOLD);

const bell = (random) => Math.sqrt(-2 * Math.log(1 - random())) * Math.cos(2 * Math.PI * random());
/** They are none of the ten. `make` gives each one of them its own numbers. */
export const STRANGERS = {
  "cauta": () => (rules) => normal(rules, { ...NORMAL, enters: 500, raises: 540, again: 700, folds: [0, 0.2, 0.4, 0.5], givesUp: 0.92, probing: 0.05 }),
  "suelta": () => (rules) => normal(rules, { ...NORMAL, enters: 350, raises: 450, again: 560, givesUp: 0.4, leading: 0.6, probing: 0.35 }),
  "flexible": (random) => {
    const dials = Array.from({ length: 10 }, () => bell(random));
    return (rules) => flexible(dials, rules);
  },
  "pellizca": () => pinches,
  "ausente": () => absent,
};

/** How often it does each of the ten actions, from the public part of a decision and its own cards. */
export function chances(person, look, cards) {
  const rules = new Rules(look, cards);
  person(rules);
  rules.when(true, FOLD); // whatever no rule is about is folded, or checked if that is free
  return rules.chances;
}
