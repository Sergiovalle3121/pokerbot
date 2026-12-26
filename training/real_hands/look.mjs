// What the people of people.py look at in each decision of a hand, except for the cards: the same as `Look`, with
// the same bytes as in the app (features.rs). Bets are counted in whole cents, so that nothing is lost in decimals.

export const FOLD = 0, CALL = 1, SMALLEST = 2, HALF = 4, MOST_OF_IT = 5, POT = 6, HALF_MORE = 7, ALL_IN = 9;
/** What the bot can bet or raise, from the third to the eighth action: parts of the pot, out of 10,000. */
const SIZES = [3300, 5000, 7500, 10000, 15000, 20000];

const f = Math.fround;
/** A share as the app writes it: from 0 to 255. */
export const toByte = (share) => Math.min(255, Math.max(0, Math.trunc(f(f(f(share) * 255) + 0.5))));
const KNOTS = [0, 1, 2.5, 4, 6, 9, 13, 18, 25, 40, 75, 200], LOG = Math.log(451);
/**
 * Some big blinds as `Look.stack` reads them, out of the two bytes in which the app writes them. It matters in the
 * limits: ten big blinds are read as 10.004, which is not "ten or less".
 */
export function readStack(blinds) {
  const last = KNOTS.length - 1, value = Math.min(Math.max(f(blinds), 0), KNOTS[last]);
  let high = 1;
  while (high < last && value >= KNOTS[high]) high++;
  const part = toByte(f(value - KNOTS[high - 1]) / (KNOTS[high] - KNOTS[high - 1]));
  return f(f(f((255 - part) / 255) * KNOTS[high - 1]) + f(f(part / 255) * KNOTS[high]));
}

/**
 * The decisions of a hand, in order, one for each of `hand.acts`; null if it does not say everybody's chips.
 *
 * - For the rules, with the names of people.py: `street`, `raises` (three at most), `free`, `stack`, `bet`, `put` (what
 *   it has put in the pot in this hand, in big blinds), `leads` and `raised`; `price`, the part that a call would be of
 *   the pot after it; and the bytes `callShare` (the part of its chips that a call costs) and `chipShare` (its part of
 *   all the chips of the table), and `most`, if nobody has more. What they call "free" is also a byte: a call of less
 *   than 0.012 big blinds is free.
 * - `canFold` and `canRaise`; and `others`, how many opponents are left, also those who are all in.
 * - Exact, in cents: `owes`, what is missing to call, up to its chips; `pot`, what it can win, without that; `whole`,
 *   all that there is; `on`, what it has bet on this street; `current`, the bet; `least`, to how much it has to raise
 *   at least; and `all`, to how much it goes with all its chips.
 *
 * Dead blinds go to the pot and nobody has to match them. Before the flop, whoever goes on matches a whole big blind,
 * even if nobody could post it. A raise that these rules would not let make is taken as good if somebody made it.
 */
export function looksOf(hand) {
  const n = hand.stacks.length;
  if (!hand.stacks.every(Number.isFinite)) return null;
  const cents = (blinds) => Math.round(blinds * hand.bigBlind * 100), big = cents(1), start = hand.stacks.map(cents);
  const zeros = () => new Array(n).fill(0), on = zeros(), put = zeros(), left = zeros(), folded = new Array(n).fill(false);
  const answered = new Array(n).fill(-1), raised = new Array(n).fill(false); // the bet that each one answered last on this street; if it raised
  let dead = 0, chips = 0, street = 0, raises = 0, last = -1, before = -1, highest = 0, step = big;
  for (let i = 0; i < n; i++) {
    const over = cents(hand.dead?.[i] ?? 0), ante = cents(hand.antes?.[i] ?? 0), posts = cents(hand.blinds[i]);
    on[i] = posts - over;
    put[i] = on[i] + ante;
    left[i] = start[i] - posts - ante;
    dead += over;
    chips += start[i];
    highest = Math.max(highest, on[i]);
  }
  const looks = [];
  for (const { who: i, street: now, kind, adds } of hand.acts) {
    for (; street < now; street++) {
      if (last >= 0) before = last; // who bet or raised last on the nearest street where somebody did
      on.fill(0);
      answered.fill(-1);
      raised.fill(false);
      last = -1;
      raises = highest = 0;
      step = big;
    }
    const paid = cents(adds);
    let current = highest;
    if (street === 0 && raises === 0 && highest < big) {
      // The big blind is short: the bet is a whole one, or as far as two players get, as in the app. But if somebody
      // paid more than that, or folded with nothing to pay, there it was a whole one.
      const reach = on.map((x, j) => (folded[j] ? 0 : x + left[j])).sort((x, y) => y - x);
      current = Math.max(highest, Math.min(big, reach[1]));
      if (kind === "fold" ? on[i] >= current : kind === "call" && on[i] + paid > current) current = big;
    }
    const all = on[i] + left[i], owes = Math.min(Math.max(0, current - on[i]), left[i]), mine = put[i] + owes, raising = kind === "bet" || kind === "raise";
    let pot = dead, whole = dead, others = 0, most = true, someone = false;
    for (let j = 0; j < n; j++) {
      pot += Math.min(put[j], mine);
      whole += put[j];
      if (start[j] > start[i]) most = false;
      if (j === i || folded[j]) continue;
      others++;
      if (left[j] > 0 && on[j] + left[j] > current) someone = true;
    }
    // An all-in that is not a whole raise does not let those who had already answered raise again.
    const open = answered[i] < 0 || current - answered[i] >= step, odds = toByte(f(owes) / f(Math.max(pot + owes, 1))) / 255;
    looks.push({
      street, raises: Math.min(3, raises), leads: before === i, raised: raised[i],
      free: toByte(Math.log1p(owes / big) / LOG) === 0,
      stack: readStack(left[i] / big),
      bet: odds / Math.max(0.004, 1 - 2 * odds), price: odds,
      put: Math.expm1((toByte(f(Math.log1p(put[i] / big) / LOG)) / 255) * LOG),
      callShare: toByte(f(owes) / f(Math.max(left[i], 1))),
      chipShare: toByte(f(start[i]) / f(Math.max(chips, 1))), most,
      canFold: current > on[i],
      canRaise: raising || (all > current && open && someone),
      owes, pot, whole, on: on[i], current, least: current === 0 ? big : current + step, all, others,
    });

    on[i] += paid;
    put[i] += paid;
    left[i] -= paid;
    highest = Math.max(highest, on[i]);
    if (kind === "fold") folded[i] = true;
    if (raising) {
      const more = on[i] - current;
      if ((current === 0 && on[i] >= big) || more >= step) step = Math.max(more, big);
      raises++;
      raised[i] = true;
      last = i;
    }
    answered[i] = raising ? on[i] : current;
  }
  return looks;
}

/** To how much each of the ten actions of the bot would take in that decision, or -1 if it is not legal. */
export function optionsOf({ owes, whole, on, current, least, all, canFold, canRaise }) {
  const to = new Array(10).fill(-1);
  if (canFold) to[FOLD] = on;
  to[CALL] = on + owes;
  if (!canRaise) return to;
  const add = (action, amount) => {
    amount = Math.min(amount, all);
    if (!to.includes(amount, SMALLEST)) to[amount === all ? ALL_IN : action] = amount;
  };
  if (all >= least) {
    add(SMALLEST, least);
    SIZES.forEach((part, k) => add(3 + k, Math.max(least, current + Math.floor(((whole + owes) * part + 9999) / 10000))));
  }
  add(ALL_IN, all);
  return to;
}
/** `Look.size`: the raise that is meant by an action is the nearest smaller one that is legal, or the smallest, or a call. */
export function sizeOf(options, wanted) {
  for (let k = wanted; k >= SMALLEST; k--) if (options[k] >= 0) return k;
  for (let k = wanted + 1; k <= ALL_IN; k++) if (options[k] >= 0) return k;
  return CALL;
}
