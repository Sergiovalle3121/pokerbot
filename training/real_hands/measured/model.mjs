// What the measured people are made of: the situations, the kinds of hands and the ten things that they can do. The
// same as in selfplay/measured.py, and with the same names in both.
//
// A class of people is `{ table, sizes }`, two plain lists of shares (Float64Array, or what comes out of a JSON):
//   - `table`, SITS x KINDS x WHATS: how often it folds, checks or calls, and bets or raises, in each situation and
// with each kind of hand. `table[(sit * KINDS + kind) * WHATS + what]`. Kinds of 24 and more are only before the flop.
//   - `sizes`, SIZE_GROUPS x STRENGTHS x SIZES: when it bets or raises, how often with each of the eight actions of the
//     bot from the third to the last. `sizes[sizesAt(sit, kind) + action - 2]`.
import { FIRST, PAIRS, SECOND, WORTH } from "../boards.mjs";
import { CALL, FOLD, optionsOf, SMALLEST, sizeOf, toByte } from "../look.mjs";

// --- Kinds of hands ----------------------------------------------------------------------------------------------
export const KINDS = 30, KINDS_AFTER = 24, TYPES = 3;
/**
 * After the flop: eight parts of `Look.beats`; and in each one nothing, a draw, or a pair of its own without a draw.
 */
export const CUTS = [0.3, 0.42, 0.54, 0.65, 0.75, 0.85, 0.93];
/** Before the flop: ten parts of `Look.worth`; and in each one two suits, one suit, or a pair. */
export const CUTS_BEFORE = [350, 385, 410, 440, 480, 515, 543, 610, 700];
const partIn = (cuts, value) => cuts.filter((cut) => value >= cut).length;
const PART = Uint8Array.from({ length: 256 }, (_, byte) => partIn(CUTS, byte / 255));
/** `beats` is the byte and `mark` the bits (DRAW, OWN) that boards.mjs gives. */
export const kindAfter = (beats, mark) => TYPES * PART[beats] + (mark & 1 ? 1 : mark & 2 ? 2 : 0);
/** A list: the kind of each of the 1,326 pairs of cards. */
export const kindBefore = Uint8Array.from({ length: PAIRS }, (_, q) => {
  const a = FIRST[q], b = SECOND[q], type = a % 13 === b % 13 ? 2 : ((a / 13) | 0) === ((b / 13) | 0) ? 1 : 0;
  return TYPES * partIn(CUTS_BEFORE, WORTH[q]) + type;
});
export const partOf = (kind) => (kind / TYPES) | 0;
export const partsOf = (sit) => (sit < SITS_BEFORE ? 10 : 8);

// --- What is done ------------------------------------------------------------------------------------------------
/** The ten actions of the bot: fold, check or call, and eight bets or raises. */
export const OUTS = 10, WHATS = 3, SIZES = OUTS - SMALLEST;
/** Whoever paid without being able to raise does not say that he did not want to. It is only in the counts. */
export const PAID_ONLY = OUTS;
export const whatOf = (out) => (out === PAID_ONLY ? CALL : Math.min(out, 2));

const DONE = { fold: FOLD, check: CALL, call: CALL };
/**
 * Which of the ten was what somebody did: of the legal bets, the one that goes nearest to as much, all in, as many
 * times. `look` is one of `withMore`.
 */
export function outcomeOf(look, act) {
  const done = DONE[act.kind];
  if (done === FOLD) return look.canFold && !look.free ? FOLD : CALL; // to fold what is free is to check
  if (done === CALL) return CALL;
  if (act.allIn) return OUTS - 1;
  const options = optionsOf(look), to = look.on + Math.round(act.adds * look.big);
  let best = OUTS - 1, least = Infinity;
  for (let k = SMALLEST; k < OUTS; k++) {
    const far = options[k] > 0 ? Math.abs(Math.log(to / options[k])) : Infinity;
    if (far < least) [best, least] = [k, far];
  }
  return best;
}

// --- Situations ----------------------------------------------------------------------------------------------------
/**
 * 21 before the flop, twice: with 20 big blinds or more, and with less. And 36 after it, twice: far from all in, and
 * near.
 */
export const BEFORE = 21, SITS_BEFORE = 2 * BEFORE, SITS = SITS_BEFORE + 72;
export const FEW_CHIPS = 20, NOT_THREE = 3.25, QUARTER = 64, IN_ALREADY = 0.9, LATE = 3;

const LOG = Math.log(451), RATIO_KNOTS = [0, 0.33, 0.7, 1.2, 2, 3.5, 6, 12].map(Math.fround), f = Math.fround;
/** Big blinds after going through the byte of a logarithm, as `to_call_log` and `total_contribution_log`. */
export const throughLog = (blinds) => Math.expm1((toByte(f(Math.log1p(blinds) / LOG)) / 255) * LOG);
/** Pots after going through the two bytes of `stack_to_pot`, as `Look.behind`. */
export function throughPots(pots) {
  const last = RATIO_KNOTS.length - 1, value = Math.min(Math.max(f(pots), 0), RATIO_KNOTS[last]);
  let high = 1;
  while (high < last && value >= RATIO_KNOTS[high]) high++;
  const part = toByte(f(f(value - RATIO_KNOTS[high - 1]) / f(RATIO_KNOTS[high] - RATIO_KNOTS[high - 1])));
  return ((255 - part) * RATIO_KNOTS[high - 1] + part * RATIO_KNOTS[high]) / 255;
}

/** Who has each blind, `{ small, big }`, by the seat; -1 if nobody. Whoever pays a late one does not have it. */
export function blindsOf({ blinds, dead = null, late = null }) {
  const n = blinds.length, live = (i) => blinds[i] - (dead?.[i] ?? 0), order = n === 2 ? [1, 0] : [...blinds.keys()];
  const posts = order.filter((i) => live(i) > 0 && !late?.includes(i)),
    whole = posts.findIndex((i) => live(i) > IN_ALREADY);
  // The big one may be short. If there is only one and it is short, it is the small one.
  const k = whole >= 0 ? whole : posts.length > 1 ? 1 : -1;
  return { big: posts[k] ?? -1, small: k === 0 ? -1 : posts[0] ?? -1 };
}

/**
 * The decisions of a hand as `looksOf` gives them, each one with what a situation needs and is not there:
 * `big`, the big blind in cents; `cost`, the big blinds that a call costs, as `Look` reads them; `later`, how many can
 * still speak after him (`still_to_act`); `callers`, who paid since the last raise of this street; `behind`, the pots
 * that can still be played for after calling, with the chips of the rivals too; and `isSmall` and `isBig`.
 */
export function withMore(hand, looks) {
  const n = hand.stacks.length, cents = (blinds) => Math.round(blinds * hand.bigBlind * 100), big = cents(1);
  const { small, big: blind } = blindsOf(hand), on = new Array(n).fill(0), left = new Array(n),
    out = new Array(n).fill(false);
  const answered = new Array(n).fill(false);
  for (let i = 0; i < n; i++) {
    const posts = cents(hand.blinds[i]);
    on[i] = posts - cents(hand.dead?.[i] ?? 0);
    left[i] = cents(hand.stacks[i]) - posts - cents(hand.antes?.[i] ?? 0);
  }
  let street = 0, callers = 0;
  hand.acts.forEach(({ who: i, kind, adds }, k) => {
    const look = looks[k], raises = kind === "bet" || kind === "raise";
    if (look.street !== street) {
      street = look.street;
      callers = 0;
      on.fill(0);
      answered.fill(false);
    }
    let able = 0, reach = 0, later = 0;
    for (let j = 0; j < n; j++) {
      if (j === i || out[j]) continue;
      if (left[j] > 0) able++;
      reach = Math.max(reach, left[j] + on[j] - look.current);
    }
    const ends = look.owes >= left[i] && able === 1; // to call would end the betting
    for (let j = 0; j < n; j++) {
      if (j !== i && !out[j] && left[j] > 0 && (on[j] < look.current || !(answered[j] || ends))) later++;
    }
    look.big = big;
    look.cost = throughLog(look.owes / big);
    look.later = Math.min(later, 5);
    look.callers = callers;
    look.behind = throughPots(Math.min(reach, left[i] - look.owes) / Math.max(1, look.pot + look.owes));
    look.isSmall = i === small;
    look.isBig = i === blind;

    const paid = cents(adds);
    on[i] += paid;
    left[i] -= paid;
    if (kind === "fold") out[i] = true;
    if (kind === "call") callers++;
    if (raises) {
      callers = 0;
      answered.fill(false);
    }
    answered[i] = true;
  });
  return looks;
}

/**
 * In which of the forty boxes of annex B is a decision, by the bytes that the bot sees. `boxOf` of tally.mjs is the
 * exact one.
 */
export function boxHere({ street, raises, free, leads, others, bet }) {
  const many = others > 1 ? 1 : 0;
  if (street === 0) return free ? 3 : Math.min(raises, 2);
  if (free) return 4 * street + (leads ? 0 : 2) + many;
  return 8 + 8 * street + 2 * (raises > 1 ? 3 : bet <= 0.36 ? 0 : bet < 0.9 ? 1 : 2) + many;
}

/**
 * The situation, from 0 to SITS - 1. `look` is a decision of `looksOf`, and `more`, what `withMore` adds to it (the
 * same object, if it is not given).
 */
export function situationOf(look, more = look) {
  const box = boxHere(look), dear = look.callShare >= QUARTER;
  if (box > 3) return SITS_BEFORE + 2 * (box - 4) + (more.behind < 1 ? 1 : 0);
  let sit;
  if (box === 0) sit = (more.isSmall ? 2 : more.later <= LATE ? 1 : 0) + (more.callers > 0 ? 3 : 0);
  else if (box === 1) {
    const place = more.isBig ? 3 : look.put > IN_ALREADY ? 1 : more.isSmall ? 2 : 0;
    sit = dear ? 14 : 6 + place + (more.cost > NOT_THREE ? 4 : 0);
  } else if (box === 2) sit = 15 + (dear ? 2 : 0) + (look.raised ? 1 : 0);
  else sit = 19 + (look.others > 1 ? 1 : 0);
  return sit + (look.stack + look.put < FEW_CHIPS ? BEFORE : 0);
}

const firstBefore = [0, 6, 15, 19, BEFORE];
/**
 * Of each situation: its box of annex B, its street, and whether there are few chips (or little left, after the flop).
 */
export const BOX = Uint8Array.from({ length: SITS }, (_, sit) => (
  sit >= SITS_BEFORE ? 4 + ((sit - SITS_BEFORE) >> 1) : firstBefore.findIndex((from) => from > sit % BEFORE) - 1
));
export const STREET = BOX.map((box) => (box < 4 ? 0 : box < 16 ? box >> 2 : (box - 8) >> 3));
export const FEW = Uint8Array.from({ length: SITS }, (_, sit) => (
  sit < SITS_BEFORE ? (sit < BEFORE ? 0 : 1) : (sit - SITS_BEFORE) & 1
));

const PLACES = ["fuera", "ya había entrado", "ciega pequeña", "ciega grande"];
const NAMES_BEFORE = [
  ...["nadie ha entrado", "alguien ha entrado"].flatMap((some) => ["primeros", "últimos", "ciega pequeña"].map(
    (who) => `nadie ha subido, ${some}, ${who}`)),
  ...["3 ciegas o menos", "más de 3 ciegas"].flatMap((cost) => PLACES.map((who) => `una subida de ${cost}, ${who}`)),
  "una subida que cuesta la cuarta parte de sus fichas",
  ...["", ", y cuesta la cuarta parte de sus fichas"].flatMap(
    (cost) => ["no había subido", "ya había subido"].map((did) => `dos subidas o más, ${did}${cost}`)),
  "gratis, uno", "gratis, varios",
];
const STREETS = ["flop", "turn", "river"], BOXES_AFTER = [
  ...STREETS.flatMap((street) => ["lleva", "no lleva"].flatMap((leads) => (
    ["uno", "varios"].map((many) => `${street} gratis, ${leads}, ${many}`)
  ))),
  ...STREETS.flatMap((street) => ["chica", "media", "grande", "otra vez"].flatMap((bet) => (
    ["uno", "varios"].map((many) => `${street} ante ${bet}, ${many}`)
  ))),
];
/** What each situation is called, in Spanish, for whoever reads the tables. */
export const SIT_NAMES = [
  ...["", ", menos de 20 ciegas"].flatMap((few) => NAMES_BEFORE.map((name) => name + few)),
  ...BOXES_AFTER.flatMap((name) => ["", ", poco detrás"].map((few) => name + few)),
];

// --- Sizes --------------------------------------------------------------------------------------------------------
/**
 * The sizes are not learnt for each situation: by street, first bet or raise, few chips, and four parts of strength.
 */
export const SIZE_GROUPS = 16, STRENGTHS = 4, ALL_SIZES = SIZE_GROUPS * STRENGTHS * SIZES;
const raising = (box) => (box < 4 ? box === 1 || box === 2 : box >= 16);
export const sizeGroupOf = (sit) => 4 * STREET[sit] + (raising(BOX[sit]) ? 2 : 0) + FEW[sit];
export const strengthOf = (sit, kind) => Math.min(STRENGTHS - 1, (partOf(kind) / (sit < SITS_BEFORE ? 2.5 : 2)) | 0);
/** Where the eight sizes of a situation and a kind of hand begin, in `sizes`. */
export const sizesAt = (sit, kind) => (sizeGroupOf(sit) * STRENGTHS + strengthOf(sit, kind)) * SIZES;

export const CELLS = SITS * KINDS;
/** A class with nothing in it, to be filled. */
export const emptyClass = () => ({ table: new Float64Array(CELLS * WHATS), sizes: new Float64Array(ALL_SIZES) });

// --- A person --------------------------------------------------------------------------------------------------------
const CHEAP = 0.12, INVESTED = 0.25; // of `_folds_before_the_flop`, in people.py
/**
 * What somebody of a class does in a decision, in the ten actions: exactly what selfplay/measured.py does. A size that
 * is not legal becomes the one that `Look.size` says, whoever cannot raise calls, nobody folds what is free, and before
 * the flop nobody folds what costs next to nothing. What is missing to add up to one is also called.
 */
export function chancesOf({ table, sizes }, look, sit, kind, options = optionsOf(look)) {
  const says = new Float64Array(OUTS), at = (sit * KINDS + kind) * WHATS, from = sizesAt(sit, kind);
  const cheap = look.street === 0 && (look.price <= CHEAP || (look.raised && look.price <= INVESTED));
  if (options[FOLD] >= 0 && !cheap) says[FOLD] = table[at];
  let left = 1 - says[FOLD];
  for (let k = 0; k < SIZES; k++) {
    const share = table[at + 2] * sizes[from + k], play = sizeOf(options, SMALLEST + k);
    if (play === CALL) continue;
    says[play] += share;
    left -= share;
  }
  says[CALL] = Math.max(0, left);
  return says;
}
