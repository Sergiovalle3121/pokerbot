// Reads the .phhs files of HandHQ: text in, hands out, in big blinds and with the cards as numbers.
//
// How these files are written, and why each rule is the way it is, is in `formato.md`. There are sixteen gigabytes of
// them, so the text is gone over once, letter by letter, and only the fields that matter are looked at.
//
// Nothing is mended in silence. A hand that does not add up comes out with a reason in `skipped` and nothing else; what
// can be read but is not what one expects goes in and is counted in `info.notes`.
//
// The sums are done in whole cents, because with decimals "has no chips left" is sometimes wrong. Every amount is
// divided by the big blind only once, when it goes into the hand.

/** Why a hand is skipped. */
export const REASONS = ["variant", "bad-fields", "unknown-action", "turn-order", "bad-raise", "over-stack", "bad-cards", "incomplete"];
export const SITES = ["ABS", "FTP", "IPN", "ONG", "PS", "PTY"];
const VENUES = new Map([
  ["Absolute Poker", "ABS"], ["Full Tilt Poker", "FTP"], ["iPoker Network", "IPN"],
  ["Ongame Network", "ONG"], ["PokerStars", "PS"], ["PartyPoker", "PTY"],
]);
/** The folder says the site and the level, and the one inside it the big blind. They can hang from anywhere. */
const FOLDER = /(?:^|\/)(ABS|FTP|IPN|ONG|PS|PTY)-\d{4}-[^/]*(?:\/([\d.]+)\/)?/;

const MOST_PLAYERS = 10;
/** Big blinds: a late blind or two is what is left, and what somebody has to put for that to be strange. */
const FEW_CHIPS = 1.5, MUCH = 10;
const TAB = 9, RETURN = 13, SPACE = 32, HASH = 35, QUOTE = 39, COMMA = 44, MINUS = 45, DOT = 46, ZERO = 48, NINE = 57, EQUALS = 61;
const MARK = 63, OPENS = 91, CLOSES = 93, A = 97, B = 98, C = 99, D = 100, F = 102, H = 104, M = 109, P = 112, R = 114, S = 115, T = 116;
const V = 118, W = 119;
const UNKNOWN = -1;
const RANK = new Int8Array(128).fill(UNKNOWN), SUIT = new Int8Array(128).fill(UNKNOWN);
[..."23456789TJQKA"].forEach((letter, i) => { RANK[letter.charCodeAt(0)] = i; });
[..."cdhs"].forEach((letter, i) => { SUIT[letter.charCodeAt(0)] = i; });

/** Not an Error: thousands of hands are skipped, and nobody will ask where each one was thrown. */
class Skip {
  constructor(reason) { this.reason = reason; }
}
const skip = (reason) => { throw new Skip(reason); };

// --- What is known of the hand being read. It stays here from one hand to the next, so as not to ask for memory. -----

const VARIANT = 0, ANTES = 1, BLINDS = 2, BIG = 3, STACKS = 4, ACTIONS = 5, VENUE = 6, DAY = 7, ID = 8, PLAYERS = 9, FINISHING = 10;
const WINNINGS = 11, TABLE = 12;
/** Where the value of each field begins and ends in the text; -1 if the hand does not have it. */
const from = new Int32Array(13), to = new Int32Array(13);
/** Whether the hand has a field twice. That cannot be: two hands have been mixed, or nobody knows which one is good. */
let twice = false;
let text = "", notes = {};

const amountsOf = () => new Float64Array(MOST_PLAYERS);
const antes = amountsOf(), blinds = amountsOf(), stacks = amountsOf(), left = amountsOf(), on = amountsOf(), prizes = amountsOf();
const oneCard = new Int8Array(MOST_PLAYERS), otherCard = new Int8Array(MOST_PLAYERS);
/** The last hand in which each card was seen: it cannot be in two places. */
const usedIn = new Float64Array(52);
let handsRead = 0;

function note(what) {
  notes[what] = (notes[what] ?? 0) + 1;
}

// --- Words, amounts and lists ----------------------------------------------------------------------------------------

const isBlank = (letter) => letter === SPACE || letter === TAB;

/** The number of the head of a hand, like "[12]", perhaps with spaces inside or a comment behind. If it is not that, -1. */
function headOf(at, end) {
  let i = at + 1, number = 0;
  while (isBlank(text.charCodeAt(i))) i++;
  const start = i;
  for (let c = text.charCodeAt(i); c >= ZERO && c <= NINE; c = text.charCodeAt(++i)) number = number * 10 + c - ZERO;
  if (i === start) return -1;
  while (isBlank(text.charCodeAt(i))) i++;
  if (i >= end || text.charCodeAt(i) !== CLOSES) return -1;
  do i++; while (i < end && isBlank(text.charCodeAt(i)));
  return i === end || text.charCodeAt(i) === HASH ? number : -1;
}

/** Remembers where the value is if the line from `at` to `end` is `key = value`. */
function keep(field, key, at, end) {
  if (!text.startsWith(key, at)) return;
  let i = at + key.length;
  while (isBlank(text.charCodeAt(i))) i++;
  if (text.charCodeAt(i) !== EQUALS) return;
  do i++; while (isBlank(text.charCodeAt(i)));
  if (from[field] >= 0) twice = true;
  from[field] = i;
  to[field] = Math.max(i, end);
}

/** The text of a field without its quotes, or "" if there is none. */
function word(field) {
  const start = from[field], end = to[field];
  if (start < 0) return "";
  const quoted = end - start > 1 && text.charCodeAt(start) === QUOTE && text.charCodeAt(end - 1) === QUOTE;
  return quoted ? text.slice(start + 1, end - 1) : text.slice(start, end);
}

let next = 0;
/** Reads the amount at `i`, in cents, and leaves in `next` where it ends. NaN if there is none. */
function amount(source, i) {
  let c = source.charCodeAt(i), value = 0;
  const negative = c === MINUS;
  if (negative) c = source.charCodeAt(++i);
  const start = i;
  while (c >= ZERO && c <= NINE) {
    value = value * 10 + c - ZERO;
    c = source.charCodeAt(++i);
  }
  let digits = i - start;
  value *= 100;
  if (c === DOT) {
    const dot = i;
    let unit = 10;
    c = source.charCodeAt(++i);
    while (c >= ZERO && c <= NINE) {
      value += (c - ZERO) * unit;
      unit = unit === 10 ? 1 : 0;
      c = source.charCodeAt(++i);
    }
    const decimals = i - dot - 1;
    digits += decimals;
    if (decimals > 2) {
      value = Math.round(Number(source.slice(start, i)) * 100);
      note("more than two decimals");
    }
  } else if (digits === 0 && !negative && source.startsWith("inf", i)) {
    next = i + 3;
    return Infinity;
  }
  next = i;
  return digits === 0 ? NaN : negative ? -value : value;
}

/** Whether a field is a list, from bracket to bracket. A file that was cut has one that never closes. */
function isList(field) {
  return from[field] >= 0 && to[field] - from[field] > 1 && text.charCodeAt(from[field]) === OPENS && text.charCodeAt(to[field] - 1) === CLOSES;
}

/** Reads `[0.10, 0.25, 0]` into `into`. How many there are, or -1 if it is anything but a list of amounts. */
function amounts(field, into) {
  if (!isList(field)) return -1;
  let i = from[field] + 1, c = text.charCodeAt(i);
  const end = to[field] - 1;
  for (let n = 0; ; n++) {
    while (c === SPACE || c === COMMA) c = text.charCodeAt(++i);
    if (i === end) return n;
    if (n === MOST_PLAYERS) return -1;
    into[n] = amount(text, i);
    i = next;
    c = text.charCodeAt(i);
    if (Number.isNaN(into[n]) || (c !== COMMA && c !== SPACE && i !== end)) return -1;
  }
}

/** Reads `['one', 'another']`, or null if it is not that. */
function words(field) {
  if (!isList(field)) return null;
  let i = from[field] + 1, c = text.charCodeAt(i);
  const end = to[field] - 1, found = [];
  for (;;) {
    while (c === SPACE || c === COMMA) c = text.charCodeAt(++i);
    if (i === end) return found;
    const close = c === QUOTE ? text.indexOf("'", i + 1) : -1;
    if (close < 0 || close >= end) return null;
    found.push(text.slice(i + 1, close));
    i = close + 1;
    c = text.charCodeAt(i);
  }
}

// --- Cards -----------------------------------------------------------------------------------------------------------

/** The card at `i` as 0..51, suit x 13 + rank, or UNKNOWN if it is `??`. */
function card(source, i) {
  const rank = source.charCodeAt(i), suit = source.charCodeAt(i + 1);
  if (rank === MARK && suit === MARK) return UNKNOWN;
  if (!(RANK[rank] >= 0 && SUIT[suit] >= 0)) skip("bad-cards");
  return SUIT[suit] * 13 + RANK[rank];
}

function see(which) {
  if (usedIn[which] === handsRead) skip("bad-cards");
  usedIn[which] = handsRead;
}

/** The two cards of a player. They can be told several times: when they are dealt, before the last card, at the end. */
function learn(who, source, i, end) {
  if (end - i !== 4) skip("bad-cards");
  const a = card(source, i), b = card(source, i + 2);
  if (a === UNKNOWN || b === UNKNOWN) return;
  if (oneCard[who] === UNKNOWN) {
    see(a);
    see(b);
    oneCard[who] = a;
    otherCard[who] = b;
  } else if (Math.min(a, b) !== Math.min(oneCard[who], otherCard[who]) || Math.max(a, b) !== Math.max(oneCard[who], otherCard[who])) skip("bad-cards");
}

// --- Actions ---------------------------------------------------------------------------------------------------------

const NOTHING = 0, FOLDS = 1, CALLS = 2, RAISES = 3, SHOWS = 4, DEALS = 5, BOARD = 6;
/** Of the action that `understand` has just read: who does it, and where what follows begins. */
let actor = -1, rest = 0;

/** What follows an action is one word, amount or cards. If there is more, it is a comment or it is not known. */
function oneWord(source, i, end) {
  while (i < end && source.charCodeAt(i) !== SPACE) i++;
  return i === end;
}

/** Which action is written from `i` to `end`, or NOTHING if it is none of those of these files. */
function understand(source, i, end) {
  const deals = source.charCodeAt(i) === D;
  if (deals) { // "d dh p2 ????" or "d db 7cTdJs"
    if (source.charCodeAt(i + 1) !== SPACE || source.charCodeAt(i + 2) !== D || source.charCodeAt(i + 4) !== SPACE) return NOTHING;
    const what = source.charCodeAt(i + 3);
    i += 5;
    rest = i;
    if (what === B) return oneWord(source, i, end) ? BOARD : NOTHING;
    if (what !== H) return NOTHING;
  }
  let c = source.charCodeAt(i), number = 0;
  if (c !== P) return NOTHING;
  for (c = source.charCodeAt(++i); c >= ZERO && c <= NINE; c = source.charCodeAt(++i)) number = number * 10 + c - ZERO;
  actor = number - 1;
  if (c !== SPACE) return NOTHING;
  c = source.charCodeAt(++i);
  rest = i;
  if (deals) return oneWord(source, i, end) ? DEALS : NOTHING;
  if (c === F) return i + 1 === end ? FOLDS : NOTHING;
  const second = source.charCodeAt(i + 1), third = source.charCodeAt(i + 2);
  if (c === C && second === C) return i + 2 === end ? CALLS : NOTHING;
  if (c === C && second === B && third === R && source.charCodeAt(i + 3) === SPACE) {
    rest = i + 4;
    return oneWord(source, rest, end) ? RAISES : NOTHING;
  }
  if (c === S && second === M && (i + 2 === end || third === SPACE)) {
    rest = Math.min(i + 3, end);
    return oneWord(source, rest, end) ? SHOWS : NOTHING;
  }
  return NOTHING;
}

/** The sets of players are the bits of a number. */
const several = (set) => (set & (set - 1)) !== 0;
const has = (set, who) => ((set >> who) & 1) === 1;

/**
 * Whether somebody still has to speak. If only one of those who are left has chips and he already covers what the
 * others have put, he has nothing to say.
 */
function open(pending, alive, able, n) {
  if (pending === 0) return false;
  if (several(alive & able)) return true;
  const one = 31 - Math.clz32(alive & able);
  for (let i = 0; i < n; i++) if (i !== one && has(alive, i) && on[i] > on[one]) return true;
  return false;
}

/** The small blind that goes with a big one, in cents. */
const smallOf = (big) => (big === 25 ? 10 : big / 2);

/**
 * The big blind that was being played. `min_bet` is only the largest one that somebody posted: if nobody posts the big one whole,
 * because whoever had to was not there or did not have that much, it falls short, and the one that counts is that of the folder.
 */
function bigBlind(told, folderBig, n) {
  if (!(folderBig > 0) || told === folderBig) return told;
  let missing = told < folderBig;
  for (let i = 0; i < n; i++) if (blinds[i] > 0 && blinds[i] !== smallOf(folderBig) && blinds[i] < left[i]) missing = false;
  note(missing ? "nobody posts the whole big blind" : "another big blind than its folder");
  return missing ? folderBig : told;
}

/** Posts the blinds: leaves `on`, `left` and `dead` ready, and says how much the small one was. */
function post(n, big, dead, late) {
  const usual = smallOf(big);
  let posted = 0, bigs = 0, small = 0;
  for (let i = 0; i < n; i++) {
    const written = blinds[i], paid = Math.min(Math.abs(written), left[i]), all = paid === left[i];
    if (written < 0) {
      // Whoever comes back to the table pays the blind that he missed. A big one counts; what is beyond it, or a small
      // one alone, only goes to the pot. When a small one is all that he has, it does count.
      late.push(i);
      if (paid > big) {
        dead[i] = paid - big;
        note("late: more than the big blind");
      } else if (paid === big) note("late: the big blind");
      else if (all) note("late: all that he had");
      else {
        dead[i] = paid;
        note("late: the small blind");
      }
    } else if (written > 0) {
      posted++;
      if (written === big) bigs++;
      else if (!all && written !== usual) note("an unusual blind");
      // Whoever goes all in with the small blind does not say how much it was. Between two, the last one posts it.
      if (written < big && !all && (small === 0 || n === 2)) small = written;
    }
    blinds[i] = paid;
    on[i] = paid - dead[i];
    left[i] -= paid;
  }
  if (posted === 0) skip("bad-fields");
  if (posted > 2 || bigs > 1) note("more than two blinds");
  return small > 0 ? small : usual;
}

/** The first `n` of a list of cents, in big blinds. */
function inBlinds(cents, n, big) {
  const found = new Array(n);
  for (let i = 0; i < n; i++) found[i] = cents[i] / big;
  return found;
}

/** The prizes and the final chips only serve to check the rest: a hand is not skipped for them. */
function checks(field, n, big) {
  if (from[field] < 0) return null;
  if (amounts(field, prizes) === n) return inBlinds(prizes, n, big);
  note("unreadable prizes");
  return null;
}

/** Reads one hand from the places where `parseFile` has found its fields. */
function read(file, index, site, folderBig) {
  if (to[VARIANT] - from[VARIANT] !== 4 || !text.startsWith("'NT'", from[VARIANT])) skip("variant");
  const names = words(PLAYERS), n = names === null ? 0 : names.length;
  if (n < 2 || n > MOST_PLAYERS) skip("bad-fields");
  if (amounts(ANTES, antes) !== n || amounts(BLINDS, blinds) !== n || amounts(STACKS, stacks) !== n) skip("bad-fields");
  const told = from[BIG] < 0 ? NaN : amount(text, from[BIG]);
  if (!(told > 0 && told < Infinity) || next !== to[BIG] || !isList(ACTIONS)) skip("bad-fields");
  let unknown = 0, withAnte = false;
  for (let i = 0; i < n; i++) {
    if (!(stacks[i] > 0) || !(antes[i] >= 0 && antes[i] < Infinity) || Math.abs(blinds[i]) === Infinity) skip("bad-fields");
    for (let j = 0; j < i; j++) if (names[i] === names[j]) skip("bad-fields");
    if (names[i].length !== 22) note("an unusual name");
    if (stacks[i] === Infinity) unknown++;
    if (antes[i] > 0) withAnte = true;
  }
  if (withAnte) note("antes");
  if (site === "IPN" ? unknown < n : unknown > 0) note(site === "IPN" ? "stacks where they are not told" : "unknown stacks");
  if (VENUES.get(word(VENUE)) !== site) note("another venue than its folder");

  // The last one has the button. Between two he is the small blind, but the lists of what each one pays still go
  // [small, big], so they are read backwards.
  if (n === 2) {
    [antes[0], antes[1]] = [antes[1], antes[0]];
    [blinds[0], blinds[1]] = [blinds[1], blinds[0]];
  }
  const dead = new Array(n), late = [];
  for (let i = 0; i < n; i++) {
    antes[i] = Math.min(antes[i], stacks[i]);
    left[i] = stacks[i] - antes[i];
    dead[i] = 0;
    oneCard[i] = otherCard[i] = UNKNOWN;
  }
  handsRead++;
  const big = bigBlind(told, folderBig, n), small = post(n, big, dead, late);
  if (late.length > 0 && (site === "ABS" || site === "FTP")) note("late blinds where they are not told");

  // `able` have chips; `pending` have not answered the last bet yet. To go on before the flop one has to match the
  // whole big blind, even if whoever posted it had less.
  const everybody = (1 << n) - 1, board = [], acts = [];
  let alive = everybody, able = 0, dealt = 0, street = 0, current = 0, last = -1, lastMoney = 0;
  for (let i = 0; i < n; i++) {
    if (left[i] > 0) able |= 1 << i;
    current = Math.max(current, on[i]);
  }
  let pending = able, shortBig = current < big;
  current = Math.max(current, big);

  let i = from[ACTIONS] + 1;
  const end = to[ACTIONS] - 1;
  for (;;) {
    let c = text.charCodeAt(i);
    while (c === SPACE || c === COMMA) c = text.charCodeAt(++i);
    if (i === end) break;
    let source = text, begins = i + 1, close = c === QUOTE ? text.indexOf("'", begins) : -1;
    if (close < 0 || close >= end) skip("bad-fields");
    i = close + 1;
    let what = understand(source, begins, close);
    if (what === NOTHING) { // perhaps there is a comment, or more spaces than usual
      source = text.slice(begins, close).split("#", 1)[0].trim().replace(/\s+/g, " ");
      if (source === "") continue;
      begins = 0;
      close = source.length;
      what = understand(source, begins, close);
      if (what === NOTHING) skip("unknown-action");
    }

    if (what === BOARD) {
      const cards = board.length === 0 ? 3 : 1;
      if (close - rest !== 2 * cards || board.length === 5) skip("bad-cards");
      if (!several(alive) || open(pending, alive, able, n)) skip("turn-order");
      for (let k = rest; k < close; k += 2) {
        const which = card(source, k);
        if (which === UNKNOWN) skip("bad-cards");
        see(which);
        board.push(which);
      }
      street++;
      current = 0;
      on.fill(0);
      last = n - 1; // after the flop the first one that is left speaks first
      pending = several(alive & able) ? alive & able : 0;
      continue;
    }
    if (what === DEALS) {
      if (actor < 0 || actor >= n || has(dealt, actor)) skip("bad-fields");
      dealt |= 1 << actor;
      learn(actor, source, rest, close);
      continue;
    }
    if (actor < 0 || actor >= n) skip("unknown-action");
    if (what === SHOWS) { // "sm" and "sm -" show nothing
      if (rest < close && !(close - rest === 1 && source.charCodeAt(rest) === MINUS)) learn(actor, source, rest, close);
      continue;
    }

    if (!has(pending, actor) || !several(alive)) skip("turn-order");
    if (last >= 0) { // nobody who has to speak can be jumped over; only who begins before the flop is taken as written
      let turn = last;
      do turn = turn + 1 === n ? 0 : turn + 1; while (!has(pending, turn));
      if (turn !== actor) skip("turn-order");
    }
    last = actor;
    const bit = 1 << actor, owes = current - on[actor];
    pending &= ~bit;
    let kind = "fold", adds = 0;
    if (what === FOLDS) {
      alive &= ~bit;
      if (owes <= 0) note("folds for free");
    } else if (what === CALLS) {
      kind = owes > 0 ? "call" : "check";
      if (owes > 0) adds = Math.min(owes, left[actor]);
      if (shortBig && street === 0 && current === big && owes > 0) {
        note("calls a big blind that is short");
        shortBig = false; // once in a hand
      }
    } else {
      const total = amount(source, rest);
      if (!(total < Infinity) || next !== close) skip("bad-fields");
      if (!(total > current)) skip("bad-raise");
      kind = current > 0 ? "raise" : "bet"; // before the flop there are always the blinds
      adds = total - on[actor];
      if (adds > left[actor]) skip("over-stack");
      if (on[actor] > 0 && left[actor] - adds === on[actor]) note("a raise that may say what it adds");
      current = total;
    }
    if (adds > 0) {
      on[actor] += adds;
      left[actor] -= adds;
      lastMoney = street;
      if (left[actor] === 0) able &= ~bit;
    }
    if (what === RAISES) pending = alive & able & ~bit;
    acts.push({ who: actor, street, kind, to: on[actor] / big, adds: adds / big, allIn: adds > 0 && left[actor] === 0 });
  }

  if (several(alive)) {
    const waiting = open(pending, alive, able, n), lastSpoken = acts.length > 0 ? acts[acts.length - 1].street : -1;
    if (board.length < 5) {
      if (!waiting) note("all in without all the cards");
      skip("incomplete");
    }
    if (waiting) {
      if (lastSpoken === 3) skip("incomplete");
      // Five cards and nobody speaks on the river: there were no chips left to bet. The checks in between were put
      // there by the tool that wrote the files, because it did not know.
      while (acts.length > 0 && acts[acts.length - 1].street > lastMoney) acts.pop();
      note("nobody speaks on the river");
    } else if (lastSpoken > lastMoney) {
      // Perhaps he was all in, but for a blind that the file has lost, and those checks were made up as well.
      for (let k = 0; k < n; k++) {
        if (!has(alive & able, k) || left[k] > FEW_CHIPS * big || stacks[k] - left[k] < MUCH * big) continue;
        note("puts almost everything and then only checks");
        break;
      }
    }
  }
  if (dealt !== everybody) skip("bad-fields");

  const shown = new Array(n);
  for (let k = 0; k < n; k++) shown[k] = oneCard[k] === UNKNOWN ? null : [oneCard[k], otherCard[k]];
  return {
    file, index, site, bigBlind: big / 100, sb: small / big, antes: inBlinds(antes, n, big), names, stacks: inBlinds(stacks, n, big),
    blinds: inBlinds(blinds, n, big), button: n - 1, acts, board, shown, skipped: null,
    dead: inBlinds(dead, n, big), late, id: word(ID), day: Number(word(DAY)) || 0, table: word(TABLE),
    winnings: checks(WINNINGS, n, big), finishing: checks(FINISHING, n, big),
  };
}

/**
 * Every hand of a file, in its order. `info.file` is its path, that says the site and the level; `info.notes`, if it is
 * given, is an object where the oddities are counted.
 *
 * A hand is `{ file, index, site, bigBlind, sb, antes, names, stacks, blinds, button, acts, board, shown, skipped }`,
 * with a list of one thing per player from the first one after the button to the button itself:
 *   - `bigBlind` is money; `sb`, `antes`, `stacks` (before posting) and `blinds` (what each one posts) are big blinds.
 *   - `acts`: `{ who, street, kind, to, adds, allIn }`; `to` is what he has put on that street, without antes or dead money.
 *   - `shown`: the two cards of whoever was seen, or null.
 *   - `skipped`: null, or one of REASONS; then there is only `file`, `index` and `site`. A hand whose head is not understood
 *     has the number that follows that of the one before.
 *   - `dead`: the part of `blinds` that does not count to match. `late`: who posted out of his turn.
 *   - `id`, `day` and `table`, as written; `winnings` and `finishing`, in big blinds or null, only to check the reading.
 *
 * The names are pieces of `source`: to keep one is to keep the whole file in memory.
 */
export function parseFile(source, info) {
  text = source;
  notes = info.notes ?? {};
  const [, folder = info.site ?? null, level] = FOLDER.exec(info.file) ?? [], folderBig = Math.round(Number(level ?? 0) * 100);
  const hands = [];
  /** The number of the hand, and whether it is the one that its head says. */
  let index = -1, known = false;
  const start = (number) => {
    from.fill(-1);
    twice = false;
    known = number >= 0;
    index = known ? number : index + 1;
  };
  const finish = () => {
    if (index < 0 && from.every((place) => place < 0)) return; // before the first head there is usually nothing
    const site = folder ?? VENUES.get(word(VENUE)) ?? null;
    try {
      // It is better to lose a hand and to tell it than to give one that is made out of two.
      if (!known) note("a head that is not understood");
      if (twice) note("the same field twice");
      if (!known || twice) skip("bad-fields");
      hands.push(read(info.file, index, site, folderBig));
    } catch (error) {
      if (!(error instanceof Skip)) throw error;
      hands.push({ file: info.file, index, site, skipped: error.reason });
    }
  };

  from.fill(-1);
  twice = false;
  let at = text.charCodeAt(0) === 0xfeff ? 1 : 0;
  while (at < text.length) {
    let end = text.indexOf("\n", at);
    if (end < 0) end = text.length;
    const following = end + 1;
    while (isBlank(text.charCodeAt(at))) at++;
    while (end > at && (text.charCodeAt(end - 1) === RETURN || isBlank(text.charCodeAt(end - 1)))) end--;
    // By name and not by place: some fields are missing in some hands.
    switch (text.charCodeAt(at)) {
      case OPENS: // a line like "[12]" begins a hand, and one that only looks like it, a hand that cannot be read
        finish();
        start(headOf(at, end));
        break;
      case A:
        keep(ANTES, "antes", at, end);
        keep(ACTIONS, "actions", at, end);
        break;
      case B: keep(BLINDS, "blinds_or_straddles", at, end); break;
      case D: keep(DAY, "day", at, end); break;
      case F: keep(FINISHING, "finishing_stacks", at, end); break;
      case H: keep(ID, "hand", at, end); break;
      case M: keep(BIG, "min_bet", at, end); break;
      case P: keep(PLAYERS, "players", at, end); break;
      case S: keep(STACKS, "starting_stacks", at, end); break;
      case T: keep(TABLE, "table", at, end); break;
      case V:
        keep(VARIANT, "variant", at, end);
        keep(VENUE, "venue", at, end);
        break;
      case W: keep(WINNINGS, "winnings", at, end); break;
      default:
    }
    at = following;
  }
  finish();
  text = "";
  return hands;
}
