// Plays a hand again with the rules of the game, to know what each one had in front of him when he decided.
//
// The file says who did what. The pot, what was left to pay, the least raise, who could still raise and who wins are
// worked out here from the chips, without asking the reader how he understood it. If both do not agree on every amount
// and every turn, the hand is not used.
import { handValue } from "./cards.mjs";

/** Why a hand cannot be played again: somebody out of turn, an amount that is not that one, or an end that is not one. */
export const REASONS = ["replay-turn", "replay-amount", "replay-end"];
/** What was done, in the three things that are told apart: fold, check or call, and bet or raise. */
export const FOLD = 0, CALL = 1, RAISE = 2;
const DID = { fold: FOLD, check: CALL, call: CALL, bet: RAISE, raise: RAISE };
const CARDS = [0, 3, 4, 5], MOST_PLAYERS = 10;

// The hand that is being played, in whole cents. It stays here from one to the next, so as not to ask for memory.
const amounts = () => new Float64Array(MOST_PLAYERS);
const start = amounts(), left = amounts(), on = amounts();
/** What each one has put in the hand, except for the dead blinds: those are in `dead`, all together. */
const put = amounts(), over = amounts();
/** The bet that each one has answered on this street, or -1 if he has not spoken. */
const answered = amounts();
let n = 0, alive = 0, current = 0, dead = 0;

const has = (set, who) => ((set >> who) & 1) === 1;
const several = (set) => (set & (set - 1)) !== 0;
const speaks = (i) => has(alive, i) && left[i] > 0 && (on[i] < current || answered[i] !== current);

/** The next one who has to speak after `from`, or -1. */
function following(from) {
  for (let k = 1; k <= n; k++) if (speaks((from + k) % n)) return (from + k) % n;
  return -1;
}

/** Those who are left and have chips. */
function able() {
  let set = 0;
  for (let i = 0; i < n; i++) if (has(alive, i) && left[i] > 0) set |= 1 << i;
  return set;
}

/** Whether the street is over: everybody has answered, or only one has chips and he covers what the others have put. */
function closed() {
  const who = able();
  if (who === 0) return true;
  if (several(who)) return following(0) < 0;
  const only = 31 - Math.clz32(who);
  for (let i = 0; i < n; i++) if (has(alive, i) && on[i] > on[only]) return false;
  return true;
}

/** Whether anybody else could answer a bet that is higher than this one. */
function somebodyCanAnswer(who) {
  for (let i = 0; i < n; i++) if (i !== who && has(alive, i) && left[i] > 0 && on[i] + left[i] > current) return true;
  return false;
}

function members(set) {
  const found = [];
  for (let i = 0; i < n; i++) if (has(set, i)) found.push(i);
  return found;
}

/** What nobody has called goes back to whoever put it. It is taken out of `put`, and told. */
function giveBack() {
  let most = 0, second = 0, who = -1;
  for (let i = 0; i < n; i++) {
    if (on[i] > most) {
      second = most;
      most = on[i];
      who = i;
    } else if (on[i] > second) second = on[i];
  }
  if (most === second) return null;
  put[who] -= most - second;
  return { who, amount: most - second };
}

/**
 * The main pot and the side ones: how much is in each, and who can win it. Each one wins from the others as much as he
 * has put. The dead blinds go to the main pot, and what nobody who is left has matched, to the last one.
 */
function potsOf(players) {
  const heights = [...new Set(players.map((i) => put[i]))].sort((a, b) => a - b), pots = [];
  let below = 0;
  heights.forEach((height, k) => {
    const top = k === heights.length - 1 ? Infinity : height;
    let amount = k === 0 ? dead : 0;
    for (let i = 0; i < n; i++) if (put[i] > below) amount += Math.min(put[i], top) - below;
    if (amount > 0) pots.push({ amount, players: players.filter((i) => put[i] >= height) });
    below = height;
  });
  return pots;
}

/**
 * What each one takes from the pots, or null if it cannot be known. Whoever keeps his cards should have seen that he
 * loses, so the best of those that were seen wins; if in some pot none was seen, nobody knows.
 */
function prizesOf(pots, { board, shown }) {
  const won = new Array(n).fill(0);
  for (const { amount, players } of pots) {
    let winners = players;
    if (players.length > 1) {
      const seen = players.filter((i) => shown[i] !== null);
      if (seen.length === 0) return null;
      const values = seen.map((i) => handValue([...shown[i], ...board])), best = Math.max(...values);
      winners = seen.filter((_, k) => values[k] === best);
    }
    for (const i of winners) won[i] += amount / winners.length;
  }
  return won;
}

/**
 * What the file says that each one takes from the pots, or null if it does not say it. PartyPoker also counts what
 * nobody called, and Absolute the whole big blind of who wins with it without a bet.
 */
function toldPrizes({ site, winnings, acts }, big, back) {
  if (!winnings?.some((prize) => prize > 0)) return null;
  const told = winnings.map((prize) => Math.round(prize * big));
  if (back && (site === "PTY" || (site === "ABS" && acts.every(({ kind }) => kind === "fold")))) told[back.who] -= back.amount;
  return told;
}

/**
 * Everything about a hand as the reader gives it, in big blinds: `{ skipped, decisions, put, returned, pot, pots, alive,
 * showdown, winners, profit, told }`. If `skipped` says a reason, the hand cannot be used and there is nothing else.
 *
 * `decisions` has one for each of `hand.acts`, with what there was before it:
 *   - `who`, `street`, and `did`: FOLD, CALL (also to check) or RAISE (also to bet).
 *   - `pot`: all that there is in the middle. `winnable`: what he can win of it, that is, from each one up to what he
 *     will have put himself if he calls, and the dead blinds. `toCall`: what is left to pay, up to his chips. `x`: what
 *     is left to pay in parts of the pot without it; 0 if it is free.
 *   - `stack`, his chips; `start`, those he began the hand with; `on`, what he has put on this street; `current`, the bet.
 *   - `canRaise`: also false if nobody else has chips to answer, or if he had already spoken and the last raise was not
 *     a whole one. `minRaise` and `maxRaise`: to how much, or null.
 *   - `alive`: who is left, also those who are all in; `rivals`: how many without him. Do not change that list.
 *   - `raises`: how many bets and raises there have been on this street. `leads`: he made the last one of the nearest
 *     street before this one that had any. `raised`: he has already bet or raised on this one.
 *   - `size`: if he is the first one to bet after the flop, how much, in parts of the pot; if not, null.
 *   - `first`: the first bet of this street, `{ who, to, pot, rivals }`, as it was before that bet; null if there is none.
 *
 * And of the end: `put`, all that each one has put; `returned`, `{ who, amount }` of what nobody called, or null; `pot`
 * without it; `pots`, `[{ amount, players }]`; `winners`, who takes something from them; `profit`, what each one is up or
 * down, as if the house took nothing; and `told`, what the file says that each one takes from the pots, or null.
 *
 * `winners` and `profit` are null if nobody knows who won: the cards that win were not seen, or the file pays somebody
 * who loses by those that were.
 *
 * A raise that these rules would not let make is taken as good, because it was made, and is counted in `notes`.
 */
export function replay(hand, notes = {}) {
  if (hand.skipped) return { skipped: hand.skipped, decisions: [] };
  const no = (reason) => ({ skipped: reason, decisions: [] }), note = (what) => { notes[what] = (notes[what] ?? 0) + 1; };
  const big = Math.round(hand.bigBlind * 100), cents = (blinds) => Math.round(blinds * big);
  n = hand.stacks.length;
  alive = (1 << n) - 1;
  dead = current = 0;
  for (let i = 0; i < n; i++) {
    const ante = cents(hand.antes?.[i] ?? 0), posts = cents(hand.blinds[i]);
    start[i] = cents(hand.stacks[i]);
    over[i] = cents(hand.dead?.[i] ?? 0);
    on[i] = posts - over[i];
    put[i] = ante + on[i];
    left[i] = start[i] - ante - posts;
    answered[i] = -1;
    if (!(left[i] >= 0 && on[i] >= 0 && over[i] >= 0 && ante >= 0)) return no("replay-amount");
    dead += over[i];
    current = Math.max(current, on[i]);
  }
  // To go on before the flop one has to match a whole big blind, even if whoever posted it had less.
  current = Math.max(current, big);

  const decisions = [];
  let street = 0, turn = -1, raises = 0, raised = 0, last = -1, leader = -1, first = null, players = members(alive);
  /** The last whole raise: the least that can be raised again. */
  let step = big;
  for (const { who: i, street: now, kind, to, adds, allIn } of hand.acts) {
    if (!several(alive)) return no("replay-turn");
    if (now !== street) {
      if (now !== street + 1 || now > 3 || !closed() || !several(able())) return no("replay-turn");
      street = now;
      if (last >= 0) leader = last;
      last = -1;
      raises = raised = current = 0;
      first = null;
      step = big;
      for (let j = 0; j < n; j++) {
        on[j] = 0;
        answered[j] = -1;
      }
      turn = n - 1; // after the flop, the first one after the button speaks first
    }
    // Before the flop whoever the file says speaks first, because it depends on who posted what.
    if (turn < 0 ? !speaks(i) : following(turn) !== i) return no("replay-turn");

    const did = DID[kind], owes = Math.min(Math.max(0, current - on[i]), left[i]), all = on[i] + left[i], reach = put[i] + owes;
    const paid = cents(adds), total = cents(to);
    let pot = dead, winnable = dead;
    for (let j = 0; j < n; j++) {
      pot += put[j];
      winnable += Math.min(put[j], reach);
    }
    const open = answered[i] < 0 || current - answered[i] >= step, least = current === 0 ? big : current + step;
    let canRaise = all > current && open && somebodyCanAnswer(i);
    if (did === RAISE) {
      if (!canRaise) note("raises when he could not");
      else if (total < least && total < all) note("raises less than the least");
      canRaise = true;
    }
    decisions.push({
      who: i, street, did, pot: pot / big, winnable: winnable / big, toCall: owes / big, x: owes === 0 ? 0 : owes / (winnable - owes),
      stack: left[i] / big, start: start[i] / big, on: on[i] / big, current: current / big,
      canRaise, minRaise: canRaise ? Math.min(least, all) / big : null, maxRaise: canRaise ? all / big : null,
      alive: players, rivals: players.length - 1, raises, leads: leader === i, raised: has(raised, i), first,
      size: did === RAISE && current === 0 ? paid / pot : null,
    });

    // What the file says that he did has to be one of the things that he could do, and to cost that.
    if (did === undefined || total !== on[i] + paid) return no("replay-amount");
    if (did === RAISE) {
      if (!(total > current && paid <= left[i]) || (kind === "bet") !== (street > 0 && current === 0)) return no("replay-amount");
      if (first === null) first = { who: i, to: total / big, pot: pot / big, rivals: players.length - 1 };
      if ((current === 0 && total >= big) || total - current >= step) step = Math.max(total - current, big);
      current = total;
      raises++;
      raised |= 1 << i;
      last = i;
    } else if (did === CALL) {
      if (paid !== owes || (kind === "call") !== (owes > 0)) return no("replay-amount");
    } else {
      if (paid !== 0) return no("replay-amount");
      alive &= ~(1 << i);
      players = members(alive);
    }
    on[i] = total;
    put[i] += paid;
    left[i] -= paid;
    answered[i] = current;
    if (allIn !== (paid > 0 && left[i] === 0)) return no("replay-amount");
    turn = i;
  }

  // With two or more left there have to be five cards; the streets where nobody could bet, or did, are not told.
  const showdown = several(alive);
  if (hand.board.length !== (showdown ? 5 : CARDS[street]) || (showdown && !closed())) return no("replay-end");
  const all = new Array(n);
  for (let i = 0; i < n; i++) all[i] = (put[i] + over[i]) / big;
  const back = giveBack(), pots = potsOf(players), told = toldPrizes(hand, big, back);
  let pot = 0, won = prizesOf(pots, hand);
  for (const { amount } of pots) pot += amount;
  if (won && told && won.some((prize, i) => prize === 0 && told[i] > 0)) {
    note("the file pays somebody who should lose");
    won = null;
  }
  return {
    skipped: null, decisions, put: all, returned: back && { who: back.who, amount: back.amount / big }, pot: pot / big,
    pots: pots.map(({ amount, players: who }) => ({ amount: amount / big, players: who })), alive: players, showdown,
    winners: won && players.filter((i) => won[i] > 0), profit: won && won.map((prize, i) => (prize - put[i] - over[i]) / big),
    told: told && told.map((prize) => prize / big),
  };
}
