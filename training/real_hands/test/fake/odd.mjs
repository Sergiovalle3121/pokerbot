// The odd hands: those that have to be understood all the same, and those that have to be skipped and counted.
// What is to be made of each one comes from formato.md, sections 6, 7, 11 and 13.
import { code } from "./cards.mjs";
import { money } from "./handhq.mjs";

const some = (random, list) => list[Math.floor(random() * list.length)];

/** Somebody comes back to the table and pays the blinds that it owes. `post` says how much and how it is written. */
const late = (sites, post) => ({
  sites,
  fits: (hand) => hand.names.length > 2,
  deal(hand, random) {
    const who = 2 + Math.floor(random() * (hand.names.length - 2));
    hand.posts[who] = post(hand, random, who);
  },
});
/** Whoever has to put this blind has less than that, and is all in before seeing its cards. */
const short = (which) => ({
  sites: ["PS", "FTP", "ABS", "ONG", "PTY"],
  fits: (hand) => hand.names.length > 2,
  deal(hand, random) {
    const has = 1 + Math.floor(random() * (hand.posts[which].live - 1));
    hand.stacks[which] = has;
    hand.posts[which] = { live: has, dead: 0, text: has };
  },
});
const shows = (word) => / sm /.test(word);

/**
 * Hands that count. `deal` changes how the hand starts, `play` how it is played, and `write` what the file says of
 * it. `sites` are those where it can happen, as far as we know.
 */
export const KEPT = {
  "late small blind": late(["PS", "PTY", "ONG"], ({ small }) => ({ live: 0, dead: small, text: -small })),
  "late big blind": late(["PS", "PTY", "ONG", "IPN"], ({ big }) => ({ live: big, dead: 0, text: -big })),
  "both late blinds": late(["IPN"], ({ big, small }) => ({ live: big, dead: small, text: -big - small })),
  // PokerKit loses the late blinds of two sites, and in the others those of who pays both at once.
  "late blinds that are lost": late(["ABS", "FTP", "PS", "PTY", "ONG"], ({ site, big, small }, random) => {
    const both = { live: big, dead: small, text: 0 }, one = [{ live: 0, dead: small, text: 0 }, { live: big, dead: 0, text: 0 }];
    return site === "ABS" || site === "FTP" ? some(random, [both, ...one]) : both;
  }),
  "late blind with all that it has": late(["PS", "PTY", "ONG"], (hand, random, who) => {
    const has = 1 + Math.floor(random() * (hand.small - 1));
    hand.stacks[who] = has;
    return { live: has, dead: 0, text: -has };
  }),
  "no small blind": {
    sites: ["PS", "FTP", "ABS", "ONG", "PTY", "IPN"],
    fits: (hand) => hand.names.length > 2,
    deal(hand) {
      [hand.posts[0], hand.posts[1]] = [hand.posts[1], hand.posts[0]];
      hand.posts[1] = { live: 0, dead: 0, text: 0 };
      hand.first = 1;
    },
  },
  "a third blind": {
    sites: ["PS", "ONG", "PTY"],
    fits: (hand) => hand.names.length > 3,
    deal(hand) {
      hand.posts[2] = { live: hand.big, dead: 0, text: hand.big };
      hand.first = 3;
    },
  },
  "antes": {
    sites: ["ABS"],
    fits: (hand) => hand.big % 4 === 0,
    deal: (hand) => hand.antes.fill(hand.big / 4),
  },
  "short small blind": short(0),
  "short big blind": short(1),
  "blinds the other way round": {
    sites: ["PTY"],
    fits: (hand) => hand.names.length === 2,
    deal(hand) {
      hand.posts.reverse();
      hand.first = 0;
    },
  },
  "chips that are not known": {
    sites: ["PS", "FTP", "ABS", "PTY"],
    fits: () => true,
    deal: (hand, random) => { hand.hides = Math.floor(random() * hand.names.length); },
  },
  "another blind in the folder": {
    sites: ["PS", "FTP", "ABS", "PTY"],
    fits: (hand) => hand.big === 25,
    deal(hand) {
      [hand.big, hand.small] = [50, 25];
      hand.posts[hand.names.length === 2 ? 1 : 0] = { live: 25, dead: 0, text: 25 };
      hand.posts[hand.names.length === 2 ? 0 : 1] = { live: 50, dead: 0, text: 50 };
    },
  },
  "folds for free": { sites: ["PS", "FTP", "ABS", "PTY", "ONG", "IPN"], fits: () => true, play: { quits: 0.5 } },
  // The site stops the bets at some point, and PokerKit goes on with checks until there are no more cards.
  "a table with a limit": { sites: ["FTP"], fits: () => true, play: { capped: true } },
  "shows after folding": {
    sites: ["PS", "FTP", "ABS", "PTY"],
    fits: () => true,
    write(hand, page) {
      const who = hand.table.folded.indexOf(true);
      if (who < 0) return false;
      page.actions.push(`p${who + 1} sm ${hand.holes[who].map(code).join("")}`);
      hand.seen[who] = hand.holes[who];
    },
  },
  "shows a single card": {
    sites: ["PS", "FTP", "ABS", "PTY", "ONG"],
    fits: () => true,
    write(hand, page) {
      const at = page.actions.findIndex((word) => shows(word) && !word.endsWith("????"));
      if (at < 0) return false;
      page.actions[at] = `${page.actions[at].slice(0, -2)}??`;
      hand.seen[parseInt(page.actions[at].slice(1), 10) - 1] = null;
    },
  },
  "nobody shows": {
    sites: ["PS", "FTP", "ABS", "PTY", "ONG"],
    fits: () => true,
    write(hand, page) {
      if (!page.actions.some(shows)) return false;
      page.actions = page.actions.filter((word) => !shows(word));
      hand.seen.fill(null);
    },
  },
  "whole dollars with decimals": {
    sites: ["PS", "FTP", "ABS", "PTY", "ONG"],
    fits: () => true,
    write(hand, page) {
      const whole = (text) => text.replace(/(?<![\w.])\d+(?![\w.?])/g, "$&.00");
      page.fields.set("starting_stacks", whole(page.fields.get("starting_stacks")));
      page.actions = page.actions.map((word) => (/ cbr /.test(word) ? whole(word) : word));
    },
  },
};

// --- Hands to skip ----------------------------------------------------------------------------------------------

const without = (field) => (hand, page) => page.fields.delete(field);
const field = (name, change) => (hand, page) => page.fields.set(name, change(page.fields.get(name), hand));
const values = (text) => text.slice(1, -1).split(", ");
const back = (list) => `[${list.join(", ")}]`;
/** Changes the first action that is like this. */
const action = (like, change) => (hand, page) => {
  const at = page.actions.findIndex((word) => like.test(word));
  if (at < 0) return false;
  page.actions[at] = change(page.actions[at], page.actions);
};
const plays = (word) => /^p\d+ (f|cc|cbr)/.test(word);
/** Changes to how much the first raise before the flop goes: there, there is always something to raise. */
const raise = (amount) => (hand, page) => {
  const at = page.actions.findIndex((word) => / cbr /.test(word)), flop = page.actions.findIndex((word) => word.startsWith("d db"));
  if (at < 0 || (flop >= 0 && flop < at)) return false;
  const who = parseInt(page.actions[at].slice(1), 10), to = amount(hand, who - 1);
  if (to === null) return false;
  page.actions[at] = `p${who} cbr ${money(to)}`;
};

/** One defect in each, the reason to skip the hand, and how a good hand is spoiled. If it says `false`, it cannot be. */
export const SPOILED = [
  ["variant", "another game", field("variant", () => "'FT'")],
  ["bad-fields", "no players", without("players")],
  ["bad-fields", "no chips", without("starting_stacks")],
  ["bad-fields", "no blinds", without("blinds_or_straddles")],
  ["bad-fields", "no big blind", without("min_bet")],
  ["bad-fields", "a longer list", field("starting_stacks", (text) => back([...values(text), "25"]))],
  ["bad-fields", "a shorter list", field("players", (text) => back(values(text).slice(1)))],
  ["bad-fields", "a list without an end", field("blinds_or_straddles", (text) => text.slice(0, -1))],
  ["bad-fields", "a name twice", field("players", (text) => back([values(text)[1], ...values(text).slice(1)]))],
  ["bad-fields", "somebody without chips", field("starting_stacks", (text) => back([...values(text).slice(0, -1), "0"]))],
  ["bad-fields", "nobody puts a blind", field("blinds_or_straddles", (text) => back(values(text).map(() => 0)))],
  ["bad-fields", "somebody without cards", (hand, page) => page.actions.splice(hand.names.length - 1, 1)],
  ["bad-fields", "alone", (hand, page) => {
    for (const name of ["antes", "blinds_or_straddles", "starting_stacks", "seats", "players"]) page.fields.set(name, back([values(page.fields.get(name))[0]]));
    for (const name of ["winnings", "finishing_stacks"]) page.fields.delete(name);
    page.actions = page.actions.slice(0, 1);
  }],
  ["bad-fields", "eleven at the table", (hand, page) => {
    const more = 11 - hand.names.length, fill = { antes: 0, blinds_or_straddles: 0, starting_stacks: 25 };
    if (more < 1 || hand.names.length < 3) return false;
    for (const [name, value] of Object.entries(fill)) page.fields.set(name, back([...values(page.fields.get(name)), ...new Array(more).fill(value)]));
    page.fields.set("seats", back([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11]));
    page.fields.set("players", back([...values(page.fields.get("players")), ...Array.from({ length: more }, (_, k) => `'${String.fromCharCode(97 + k).repeat(21)}A'`)]));
    for (const name of ["winnings", "finishing_stacks"]) page.fields.delete(name);
    const all = Array.from({ length: 11 }, (_, k) => k + 1);
    page.actions = [...all.map((k) => `d dh p${k} ????`), ...[...all.slice(2), 1].map((k) => `p${k} f`)];
  }],
  ["unknown-action", "a word that is not in the list", action(/^p\d+ f$/, (word) => word.replace(" f", " ax 1.50"))],
  ["unknown-action", "another word that is not in the list", action(/^p\d+ cc$/, (word) => word.replace(" cc", " sd 7c"))],
  ["turn-order", "who folded speaks again", (hand, page) => {
    const at = page.actions.findIndex((word) => / f$/.test(word)), next = page.actions.findIndex((word, k) => k > at && plays(word));
    if (at < 0 || next < 0) return false;
    page.actions.splice(at + 1, 0, page.actions[at].replace(" f", " cc"));
  }],
  ["turn-order", "two speak in the wrong order", (hand, page) => {
    const at = page.actions.findIndex((word, k, all) => k > 0 && plays(all[k - 1]) && plays(word) && plays(all[k + 1] ?? ""));
    if (at < 0) return false;
    [page.actions[at], page.actions[at + 1]] = [page.actions[at + 1], page.actions[at]];
  }],
  ["turn-order", "somebody does not speak before the flop", (hand, page) => {
    const flop = page.actions.findIndex((word) => word.startsWith("d db"));
    if (flop < 0 || !/ (f|cc)$/.test(page.actions[flop - 1])) return false;
    page.actions.splice(flop - 1, 1);
  }],
  ["bad-raise", "a raise that does not raise", raise((hand) => hand.big)],
  ["bad-raise", "a raise to less than the bet", raise((hand) => hand.small)],
  ["over-stack", "more than it has", raise((hand, who) => (hand.site === "IPN" ? null : hand.stacks[who] + 725))],
  ["bad-cards", "a card twice", action(/^d db ..$/, (word, words) => `d db ${words.find((w) => w.startsWith("d db")).slice(5, 7)}`)],
  ["bad-cards", "a card that does not exist", action(/^d db ....../, (word) => `d db 1${word.slice(6)}`)],
  ["bad-cards", "a flop of two cards", action(/^d db ....../, (word) => word.slice(0, -2))],
  ["bad-cards", "a sixth card", (hand, page) => {
    if (hand.acts.at(-1).street < 3) return false; // if nobody spoke with the five cards, that is a defect too
    const used = new Set(hand.board), extra = Array.from({ length: 52 }, (_, c) => c).find((c) => !used.has(c) && !hand.holes.flat().includes(c));
    page.actions.push(`d db ${code(extra)}`);
  }],
  ["incomplete", "it stops in the middle", (hand, page) => {
    const at = page.actions.findIndex((word) => / cbr /.test(word));
    if (at < 0) return false;
    page.actions.length = at + 1;
  }],
  ["incomplete", "all in, and there are cards missing", (hand, page) => {
    if (hand.table.alive().length < 2 || hand.acts.at(-1).street === 3) return false;
    page.actions.length = page.actions.findLastIndex((word) => word.startsWith("d db"));
  }],
].map(([reason, name, spoil]) => ({ reason, name, spoil: (hand, page) => spoil(hand, page) !== false }));
