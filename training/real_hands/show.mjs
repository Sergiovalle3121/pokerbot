// Shows hands as they are written in the zip: at each site, the first one that is read well, and the first one of each reason to skip
// it and of each oddity. If the checks of the reading fail, it is the way to see who is wrong, the hand or the reader.
//
//   node show.mjs <zip> [sites] [files]
//
// It looks in the first ten files of each folder, or in as many as it is told: what happens often is soon found. The hands come out
// whole, with the names that the data have, so they are to look at and not to keep.
import { parseFile, SITES } from "./phh.mjs";
import { isLaunched, SPANISH } from "./reading.mjs";
import { replay } from "./replay.mjs";
import { handFiles, plain, textsOf, Zip } from "./zip.mjs";

/** What cannot be seen in a text is written with its number: it may be just what the reader does not expect. */
export const visible = (text) => text.replace(/[^\P{C}\n]/gu, (letter) => `<${letter.codePointAt(0).toString(16)}>`);

/**
 * The first hand of each thing in some files, given as [file, text]: a Map by site, with how many hands were looked at, the first one
 * that has nothing odd (`good`), and another Map from the reason or the oddity to `{ times, skips, file, text }`.
 */
export function firstOnes(files) {
  const sites = new Map();
  for (const [{ name, site }, text] of files) {
    if (!sites.has(site)) sites.set(site, { hands: 0, good: null, things: new Map() });
    const seen = sites.get(site);
    for (const piece of text.split(/^(?=[ \t]*\[)/m)) { // each hand begins with its number in brackets
      const notes = {};
      for (const hand of parseFile(piece, { file: name, notes })) {
        const { skipped } = replay(hand, notes);
        seen.hands++;
        if (skipped === null && Object.keys(notes).length === 0) seen.good ??= { file: name, text: piece };
        for (const what of [...(skipped === null ? [] : [skipped]), ...Object.keys(notes)]) {
          const one = seen.things.get(what);
          if (one) one.times++;
          else seen.things.set(what, { times: 1, skips: what === skipped, file: name, text: piece });
        }
      }
    }
  }
  return sites;
}

/** The first files of each folder, one by one. */
function* someOf(zip, sites, most) {
  const taken = new Map();
  for (const file of handFiles(zip)) {
    const folder = `${file.site} ${file.level}`, had = taken.get(folder) ?? 0;
    if (had >= most || !sites.includes(file.site)) continue;
    taken.set(folder, had + 1);
    yield* textsOf(zip, { files: [file] }, ({ name }, { message }) => console.log(`No se ha leído ${plain(name)}: ${plain(message)}\n`));
  }
}

if (isLaunched(import.meta.url)) {
  const [path, asked = SITES.join(","), most = "10"] = process.argv.slice(2);
  if (!path) throw new Error("node show.mjs <zip> [sites] [files]");
  const n = (x) => x.toLocaleString("en-US");
  const say = (what, { file, text }) => {
    console.log(`--- ${what}, en\n--- ${visible(file.split("/").slice(-3).join("/"))}\n\n${visible(text).trim()}\n`);
  };
  for (const [site, { hands, good, things }] of firstOnes(someOf(new Zip(path), asked.toUpperCase().split(","), Number(most)))) {
    console.log(`=== ${site}: ${n(hands)} manos miradas\n`);
    if (good) say("La primera que se lee bien y no tiene nada raro", good);
    for (const [what, one] of [...things].sort(([, a], [, b]) => b.skips - a.skips || b.times - a.times)) {
      say(`${one.skips ? "SE SALTA: " : ""}${SPANISH[what] ?? what} (${what}). Hay ${n(one.times)}. La primera`, one);
    }
  }
}
