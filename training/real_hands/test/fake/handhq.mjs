// How a finished hand is written in the files of HandHQ, with what each site does its own way, and what a
// reader should make of it. The rules are those of formato.md; the numbers of its sections are given here.
import { code, scoreOf } from "./cards.mjs";
import { CALL, FOLD, SHOWN, Table, look } from "./table.mjs";

/** `bettor` is how often one sees the cards of who bets last and is called; Ongame hides many here on purpose. */
export const SITES = {
  PS: { venue: "PokerStars", zone: "ET", id: 30100000000, bettor: 0.985 },
  FTP: { venue: "Full Tilt Poker", zone: "ET", id: 13300000000, bettor: 0.985 },
  ABS: { venue: "Absolute Poker", zone: "ET", id: 1700000000, bettor: 0.985 },
  IPN: { venue: "iPoker Network", id: 1900000000, bettor: 0.985, currency: true },
  ONG: { venue: "Ongame Network", zone: "GMT-0910", id: 100000, bettor: 0.6 },
  PTY: { venue: "PartyPoker", zone: "BRT", id: 8200000000, bettor: 0.985, currency: true },
};
export const folderOf = (site, level) => `${site}-2009-07-01_2009-07-23_${level}NLH_OBFU/${level / 100}`;
export const fileOf = (site, level, number) => `${folderOf(site, level)}/${site.toLowerCase()} NLH handhq_${number}-OBFUSCATED.phhs`;

/** Dollars as the sites write them: whole ones without decimals and the others with two. */
export const money = (cents) => (cents < 0 ? "-" : "") + (cents % 100 ? (Math.abs(cents) / 100).toFixed(2) : Math.abs(cents) / 100);
const list = (values) => `[${values.join(", ")}]`;
const quote = (text) => `'${text}'`;
const two = (n) => String(n).padStart(2, "0");
const cards = (list) => list.map(code).join("");

// --- The end of the hand ------------------------------------------------------------------------------------

/** Whose chips the file does not tell: at iPoker nobody's, and elsewhere only in an odd hand. */
const hidden = ({ site, hides }, i) => site === "IPN" || hides === i;

/** What nobody called, the rake, and what each one takes. Dead money goes to the main pot. */
export function settle(hand) {
  const { table, holes, board } = hand, alive = table.alive(), seen = SHOWN[table.street] > 0;
  const live = table.total.map((all, i) => all - table.dead[i]), order = live.map((_, i) => i).sort((a, b) => live[b] - live[a]);
  const [most, next] = order, back = live[most] - live[next], own = [...live];
  own[most] -= back;
  const pots = [];
  let before = 0, dead = table.dead.reduce((a, b) => a + b, 0);
  for (const height of [...new Set(alive.map((i) => own[i]))].sort((a, b) => a - b)) {
    const size = own.reduce((sum, all) => sum + Math.max(0, Math.min(all, height) - before), 0) + dead;
    if (size > 0) pots.push({ size, who: alive.filter((i) => own[i] >= height) });
    [before, dead] = [height, 0];
  }
  const whole = pots.reduce((sum, pot) => sum + pot.size, 0);
  let rake = seen ? Math.min(300, Math.floor(whole / 20)) : 0; // no flop, no rake
  const won = live.map(() => 0), paid = rake;
  for (const { size, who } of pots) {
    const taken = Math.min(rake, size), values = who.map((i) => (alive.length > 1 ? scoreOf([...holes[i], ...board]) : 1));
    const best = who.filter((_, k) => values[k] === Math.max(...values)), share = Math.floor((size - taken) / best.length);
    rake -= taken;
    best.forEach((i, k) => { won[i] += share + (k === 0 ? size - taken - share * best.length : 0); });
  }
  return { alive, showdown: alive.length > 1, back: back > 0 ? { who: most, amount: back } : null, won, rake: paid, flop: seen };
}

/** The prizes that each site writes (section 9), or null if there is no such line. */
function prizes(hand, random) {
  const { site, table, end: { alive, showdown, back, won } } = hand, none = won.map(() => 0), n = won.length;
  const all = won.map((x, i) => x + (back?.who === i ? back.amount : 0));
  if (site === "IPN") return none;
  if (site === "ONG") return won;
  if (site === "PTY") return all; // also what nobody called
  const walk = !showdown && table.raises[0] === 0 && table.street === 0; // the big blind wins without a word
  if (site === "ABS") return showdown ? null : walk ? all : won;
  const blind = hand.posts[alive[0]].text > 0 || alive[0] === n - 1;
  if (!showdown && !blind) return won;
  if (site === "FTP" && showdown && random() < 0.4) return random() < 0.7 ? won : won.map((x) => Math.floor(x * 0.8));
  return site === "FTP" || random() < 0.5 ? none : null;
}

/** Who shows its cards at the end, and the words for it. `seen` are the cards that can be known. */
function ending(hand, random) {
  const { site, table, holes, board, acts, end: { alive, showdown } } = hand, seen = holes.map(() => null), words = [];
  const says = (i, shows) => {
    if (shows) seen[i] = holes[i];
    words.push(`p${i + 1} sm ${shows ? cards(holes[i]) : "????"}`);
  };
  const flip = (street) => words.push(`d db ${cards(board.slice(SHOWN[street - 1], SHOWN[street]))}`);
  const { street } = acts.at(-1), from = (first) => [...alive.filter((i) => i >= first), ...alive.filter((i) => i < first)];
  if (!showdown) {
    // Now and then the winner shows them because it wants to: there are cards, but nobody called.
    if (site !== "IPN" && random() < 0.06) says(alive[0], true);
    return { words, seen };
  }
  const { bettor } = SITES[site], last = Math.max(0, table.last[3]);
  if (site === "IPN" || hand.capped) {
    // PokerKit does not know that nobody can bet, and makes up a check for everybody until the last card.
    for (let s = street + 1; s < 4; s++) {
      flip(s);
      if (s < 3) for (const i of alive) words.push(`p${i + 1} cc`);
    }
    if (hand.capped) return { words, seen };
    // The cards of iPoker go with the deal.
    if (street === 3) for (const i of from(last)) words.push(`p${i + 1} sm ????`);
    for (const i of alive) if (random() < bettor) seen[i] = holes[i];
    return { words, seen };
  }
  if (street < 3) {
    // Nobody can bet any more. The cards are seen with the board complete; at Full Tilt, before the last one.
    const when = site !== "FTP" ? 3 : random() < 0.5 ? 2 : street;
    for (let s = street; s < 4; s++) {
      if (s > street) flip(s);
      if (s <= when) for (const i of s > street ? alive : from(Math.max(0, table.last[s]))) says(i, s === when && random() < 0.95);
    }
    return { words, seen };
  }
  let best = 0;
  for (const [k, i] of from(last).entries()) {
    const value = scoreOf([...holes[i], ...board]), wins = value >= best;
    says(i, random() < (k === 0 ? bettor : wins ? 0.985 : 0.12)); // whoever loses last does not usually show
    best = Math.max(best, value);
  }
  return { words, seen };
}

// --- The text ---------------------------------------------------------------------------------------------------

/** A hand as its fields and its actions, still apart so that they can be spoiled one by one. */
export function sheet(hand, random) {
  const { site, table, posts, antes, acts, board, names, room } = hand, n = names.length, { venue, zone, currency } = SITES[site];
  hand.end = settle(hand);
  const { words, seen } = ending(hand, random), prize = prizes(hand, random);
  hand.seen = seen;
  const turned = (values) => (n === 2 ? [...values].reverse() : values); // between two, these two lists go backwards
  const words0 = names.map((_, i) => `d dh p${i + 1} ${site === "IPN" && seen[i] ? cards(seen[i]) : "????"}`);
  let street = 0;
  for (const { who, street: when, kind, to } of acts) {
    while (street < when) words0.push(`d db ${cards(board.slice(SHOWN[street], SHOWN[++street]))}`);
    words0.push(`p${who + 1} ${kind === "fold" ? "f" : kind === "check" || kind === "call" ? "cc" : `cbr ${money(to)}`}`);
  }
  const line = (name, value) => [name, value], known = random();
  const { back, won } = hand.end, left = hand.stacks.map((all, i) => all - table.total[i] + won[i] + (back?.who === i ? back.amount : 0));
  hand.left = left;
  return {
    index: 0,
    actions: [...words0, ...words],
    fields: new Map([
      line("variant", "'NT'"),
      line("ante_trimming_status", "false"),
      line("antes", list(turned(antes.map(money)))),
      line("blinds_or_straddles", list(turned(posts.map((post) => money(post.text))))),
      line("min_bet", money(hand.big)),
      line("starting_stacks", list(hand.stacks.map((all, i) => (hidden(hand, i) ? "inf" : money(all))))),
      line("actions", null), // written at the end, from the list
      line("venue", quote(venue)),
      line("time", [hand.time / 3600, (hand.time / 60) % 60, hand.time % 60].map((x) => two(Math.floor(x))).join(":")),
      line("day", hand.day),
      line("month", 7),
      line("year", 2009),
      line("hand", site === "ONG" ? quote(hand.id) : hand.id),
      line("seats", list(hand.seats)),
      ...((site === "PS" || site === "FTP") && n > 2 && known < 0.85 ? [line("seat_count", room.size)] : []),
      ...(site === "PS" && (n === 2 || known < 0.1) ? [] : [line("table", quote(room.label))]),
      line("players", list(names.map(quote))),
      ...(site === "ONG" ? [line("finishing_stacks", list(left.map((all) => all / 100)))] : []),
      ...(prize ? [line("winnings", list(prize.map(money)))] : []),
      ...(currency ? [line("currency", "'USD'")] : []),
      line("currency_symbol", "'$'"),
      ...(zone ? [line("time_zone_abbreviation", quote(zone))] : []),
    ]),
  };
}
export function print({ index, fields, actions }) {
  const lines = [`[${index}]`];
  for (const [name, value] of fields) lines.push(`${name} = ${name === "actions" ? list(actions.map(quote)) : value}`);
  return lines.join("\n");
}

// --- What has to be read ------------------------------------------------------------------------------------------

/**
 * The hand as the contract says that the reader gives it, in big blinds, and what there was before each decision.
 * It is played again only with what the file tells: a late blind that is not written looks like a call.
 */
export function asRead(hand) {
  const { site, big, names, posts, antes, acts, stacks } = hand, blind = (cents) => cents / big, n = names.length;
  const told = posts.map((post) => (post.text === 0 ? { live: 0, dead: 0 } : post)), known = stacks.map((_, i) => !hidden(hand, i));
  const before = [], done = [];
  if (site === "IPN") {
    // Without the chips, every call looks whole and nobody is ever all in.
    const put = told.map((post) => post.live);
    let street = 0, current = big;
    for (const act of acts) {
      if (act.street !== street) {
        [street, current] = [act.street, 0];
        put.fill(0);
      }
      const to = act.kind === "call" ? current : act.to;
      done.push({ ...act, to, adds: to - put[act.who] });
      put[act.who] = to;
      current = Math.max(current, to);
    }
  } else {
    const table = new Table({
      big, first: hand.first, stacks: stacks.map((all, i) => (known[i] ? all : 1e12)),
      live: told.map((post) => post.live), dead: told.map((post, i) => post.dead + antes[i]),
    });
    for (const { who, kind, to } of acts) {
      if (table.turn !== who) throw new Error("the file tells another hand");
      const { exact, legal, leads, raised } = look(table);
      before.push({
        who, street: table.street, pot: blind(table.pot()), winnable: blind(exact.pot), owes: blind(exact.owes), share: exact.share,
        least: legal.least < 0 ? null : blind(legal.least), chips: blind(exact.chips), alive: table.alive(), rivals: exact.rivals,
        raises: table.raises[table.street], leads, raised,
      });
      done.push(table.act(kind === "fold" ? FOLD : kind === "check" || kind === "call" ? CALL : 2, to));
    }
    if (!table.over && !hand.capped) throw new Error("the file tells a hand without an end");
  }
  return {
    hand: {
      site, bigBlind: big / 100, sb: big === 25 ? 0.4 : 0.5, antes: antes.map(blind), names,
      stacks: stacks.map((all, i) => (known[i] ? blind(all) : null)), // null is an infinity
      blinds: told.map((post) => blind(post.live + post.dead)), dead: told.map((post) => blind(post.dead)), button: n - 1,
      acts: done.map(({ who, street, kind, to, adds, allIn }) => ({ who, street, kind, to: blind(to), adds: blind(adds), allIn: allIn && known[who] })),
      board: hand.board.slice(0, SHOWN[hand.table.street]), shown: hand.seen, id: String(hand.id), day: hand.day, skipped: null,
    },
    before: known.every(Boolean) ? before : [], // without everybody's chips there is no telling what they saw
  };
}
