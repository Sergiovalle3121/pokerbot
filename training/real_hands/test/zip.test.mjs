// The zip: files of all kinds, also those that only a very big zip has, and what happens when something is damaged. And
// the threads: the results in order, whatever each one takes, and nothing left hanging when one goes wrong.
import test, { after } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { deflateRawSync } from "node:zlib";
import { parseFile } from "../phh.mjs";
import { handFiles, inBatches, plain, shareOut, textsOf, Zip } from "../zip.mjs";

function crc32(bytes) {
  let crc = -1;
  for (const byte of bytes) {
    crc ^= byte;
    for (let k = 0; k < 8; k++) crc = crc & 1 ? (crc >>> 1) ^ 0xedb88320 : crc >>> 1;
  }
  return ~crc >>> 0;
}
const record = (length, fields) => {
  const bytes = Buffer.alloc(length);
  for (const [at, size, value] of fields) {
    if (size === 8) bytes.writeBigUInt64LE(BigInt(value), at);
    else bytes.writeUIntLE(value, at, size);
  }
  return bytes;
};
const FULL = 0xffffffff;
/**
 * A zip with these files: `{ name, text, stored, locked, big, spoil }`. `big` writes the numbers as if they did not fit in
 * four bytes, and `spoil` changes the bytes that were kept. `huge` also does the first with those of the whole zip.
 */
function makeZip(files, { huge = false, comment = "" } = {}) {
  const pieces = [], list = [];
  let at = 0;
  const put = (bytes) => { pieces.push(bytes); at += bytes.length; };
  for (const { name, text = "", stored = false, locked = false, big = false, spoil } of files) {
    const bytes = Buffer.from(text), kept = stored ? Buffer.from(bytes) : deflateRawSync(bytes), title = Buffer.from(name), crc = crc32(bytes), offset = at;
    spoil?.(kept);
    // The place says other extra things than the list, as in the zips that are made in one go.
    const common = (k) => [[k, 2, locked ? 1 : 0], [k + 2, 2, stored ? 0 : 8], [k + 8, 4, crc], [k + 12, 4, big ? FULL : kept.length], [k + 16, 4, big ? FULL : bytes.length], [k + 20, 2, title.length]];
    put(Buffer.concat([record(30, [[0, 4, 0x04034b50], [4, 2, 20], ...common(6), [28, 2, 7]]), title, Buffer.alloc(7), kept]));
    const other = record(9, [[0, 2, 0x5455], [2, 2, 5]]), wide = big ? record(28, [[0, 2, 1], [2, 2, 24], [4, 8, bytes.length], [12, 8, kept.length], [20, 8, offset]]) : Buffer.alloc(0);
    list.push(record(46, [[0, 4, 0x02014b50], [4, 2, 20], [6, 2, 20], ...common(8), [30, 2, other.length + wide.length], [32, 2, 3], [42, 4, big ? FULL : offset]]), title, other, wide, Buffer.from("say"));
  }
  const all = Buffer.concat(list), start = at;
  put(all);
  if (huge) {
    const where = at;
    put(record(56, [[0, 4, 0x06064b50], [4, 8, 44], [24, 8, files.length], [32, 8, files.length], [40, 8, all.length], [48, 8, start]]));
    put(record(20, [[0, 4, 0x07064b50], [8, 8, where], [16, 4, 1]]));
  }
  const [many, size, from] = huge ? [0xffff, FULL, FULL] : [files.length, all.length, start];
  put(Buffer.concat([record(22, [[0, 4, 0x06054b50], [8, 2, many], [10, 2, many], [12, 4, size], [16, 4, from], [20, 2, comment.length]]), Buffer.from(comment)]));
  return Buffer.concat(pieces);
}

const folder = mkdtempSync(path.join(tmpdir(), "real-hands-"));
after(() => rmSync(folder, { recursive: true }));
let made = 0;
/** Runs `look` with the zip open. */
function open(bytes, look) {
  const file = path.join(folder, `${made++}.zip`);
  writeFileSync(file, bytes);
  const zip = new Zip(file);
  try {
    return look(zip);
  } finally {
    zip.close();
  }
}
const long = Array.from({ length: 5000 }, (_, k) => `line ${k * k}`).join("\n"), text = (zip, name) => zip.read(zip.entries.find((entry) => entry.name === name)).toString();

test("packed or as they are, with the numbers of a small zip or with those of a huge one", () => {
  const files = [{ name: "a/packed.txt", text: long }, { name: "stored ñ.txt", text: long, stored: true }, { name: "big.txt", text: long, big: true }, { name: "empty.txt" }, { name: "empty too", stored: true, big: true }];
  for (const options of [{}, { huge: true }, { comment: "made by hand" }, { huge: true, comment: "PK\x05\x06 is not the end, only a joke about it" }]) {
    open(makeZip(files, options), (zip) => {
      assert.deepEqual(zip.entries.map((entry) => entry.name), files.map((file) => file.name));
      for (const file of files) assert.equal(text(zip, file.name), file.text ?? "", file.name);
    });
  }
  open(makeZip([]), (zip) => assert.deepEqual(zip.entries, []));
});

test("a file that is damaged, or that cannot be opened, says so, and the others can be read", () => {
  const files = [
    { name: "good", text: long }, { name: "other letters", text: long, stored: true, spoil: (kept) => { kept[7] ^= 1; } }, { name: "nonsense", text: long, spoil: (kept) => { kept.fill(255, 0, 9); } },
    { name: "locked", text: long, locked: true }, { name: "good too", text: "yes" },
  ];
  open(makeZip(files), (zip) => {
    assert.equal(text(zip, "good"), long);
    assert.throws(() => text(zip, "other letters"), /damaged/);
    assert.throws(() => text(zip, "nonsense"));
    assert.throws(() => text(zip, "locked"), /cannot open/);
    assert.equal(text(zip, "good too"), "yes");
    const batch = { files: zip.entries }, told = [];
    assert.deepEqual([...textsOf(zip, batch, (entry, error) => told.push([entry.name, error instanceof Error]))].map(([entry]) => entry.name), ["good", "good too"]);
    assert.deepEqual(told, [["other letters", true], ["nonsense", true], ["locked", true]]);
  });
});

test("something much bigger than a file of hands is not opened: it would eat the memory", () => {
  open(makeZip([{ name: "good", text: "yes" }]), (zip) => {
    const [good] = zip.entries;
    for (const more of [{ size: 9e6 }, { packed: 9e6 }]) assert.throws(() => zip.read({ ...good, ...more }), /cannot open good/);
    assert.equal(zip.read(good).toString(), "yes");
  });
});

test("a zip that is cut, or that is not one, is not opened", () => {
  const whole = makeZip([{ name: "a", text: long }, { name: "b", text: long }]);
  assert.throws(() => open(whole.subarray(0, whole.length - 30), () => {}), /not a zip/);
  assert.throws(() => open(whole.subarray(500), () => {}), /damaged|cut/); // the beginning is missing: nothing is in its place
  const huge = makeZip([{ name: "a", text: long }], { huge: true });
  huge[huge.length - 22 - 20 - 56] ^= 1; // the record with the big numbers is not one
  assert.throws(() => open(huge, () => {}), /damaged|cut/);
  assert.throws(() => open(Buffer.from("this is only text"), () => {}), /not a zip/);
  assert.throws(() => open(Buffer.alloc(0), () => {}), /not a zip/);
});

const HERE = "poker-hand-histories/data/handhq/", name = (site, level, file, deep = "0.5/") => `${HERE}${site}-2009-07-01_2009-07-23_${level}NLH_OBFU/${deep}${file}.phhs`;

test("only the hands of the six sites, by site, level and number", () => {
  const names = [
    name("PS", 200, "ps NLH handhq_10-OBFUSCATED"), name("PS", 200, "ps NLH handhq_9-OBFUSCATED"), name("PS", 25, "ps NLH handhq_100-OBFUSCATED"), name("ABS", 1000, "abs NLH handhq_1-OBFUSCATED"),
    name("PTY", 25, "pty NLH handhq_3-OBFUSCATED", ""), `${HERE}README.md`, "data/pluribus/30/1.phh", name("XYZ", 25, "xyz NLH handhq_1-OBFUSCATED"), name("PS", 25, "ps NLH handhq_7-OBFUSCATED").replace(".phhs", ".txt"),
    `__MACOSX/${name("PS", 25, "._ps NLH handhq_100-OBFUSCATED")}`,
  ];
  open(makeZip(names.map((one) => ({ name: one, text: one }))), (zip) => {
    const files = handFiles(zip);
    assert.deepEqual(files.map(({ site, level, number }) => `${site} ${level} ${number}`), ["ABS 1000 1", "PS 25 100", "PS 200 9", "PS 200 10", "PTY 25 3"]);
    for (const file of files) assert.equal(zip.read(file).toString(), file.name);
  });
});

test("names that cannot be theirs, and how a strange one is shown", () => {
  assert.deepEqual(handFiles({ entries: [{ name: name("PS", 25, `${"1".repeat(400)}x`) }] }), []); // with some thousands of numbers it would take minutes
  assert.equal(plain("one\ntwo\u001b[31m\u2028\u202e ñ.phhs"), "one?two?[31m?? ñ.phhs");
  assert.equal(plain("x".repeat(500)), `${"x".repeat(100)}...`);
});

test("batches do not mix folders", () => {
  const files = [...Array.from({ length: 5 }, (_, k) => ({ folder: "a", site: "PS", level: 25, k })), { folder: "b", site: "PS", level: 50, k: 5 }], batches = inBatches(files, 2);
  assert.deepEqual(batches.map(({ number, site, level, files: some }) => [number, site, level, some.map(({ k }) => k)]), [[0, "PS", 25, [0, 1]], [1, "PS", 25, [2, 3]], [2, "PS", 25, [4]], [3, "PS", 50, [5]]]);
  assert.deepEqual(inBatches([]), []);
});

test("two thousand hands inside a real zip", () => {
  const zip = new Zip(fileURLToPath(new URL("mix-2000.zip", import.meta.url)));
  let hands = 0;
  for (const batch of inBatches(handFiles(zip))) for (const [file, words] of textsOf(zip, batch, assert.fail)) hands += parseFile(words, { file: file.name }).filter((hand) => hand.skipped === null).length;
  zip.close();
  assert.equal(hands, 2000);
});

const worker = fileURLToPath(new URL("crew.mjs", import.meta.url));

test("the results come in the order of the jobs, with one thread or with several", async () => {
  for (const threads of [1, 4]) {
    const got = [], used = new Set(), jobs = Array.from({ length: 30 }, (_, value) => ({ value, wait: value % 5 === 0 ? 30 : 0 })); // the slow ones hold the others back
    await shareOut({ worker, data: { plus: 100 }, jobs, threads, each: ({ value, list, inside, threadId }, job) => {
      assert.equal(value, job.value + 100);
      assert.deepEqual([[...list], [...inside.more[0]]], [[job.value, 0.5], [job.value]]);
      got.push(job.value);
      used.add(threadId);
    } });
    assert.deepEqual(got, jobs.map((job) => job.value));
    assert.equal(used.size, threads);
  }
  await shareOut({ worker, data: {}, jobs: [], threads: 3, each: assert.fail });
});

test("if something goes wrong in a thread, or with a result, everything stops and it is told", async () => {
  const run = (bad, each = () => {}) => shareOut({ worker, data: { plus: 0 }, jobs: Array.from({ length: 12 }, (_, value) => ({ value, ...(value === 5 ? bad : {}) })), threads: 3, each });
  await assert.rejects(run({ fails: true }), /this job is wrong/);
  await assert.rejects(run({ stops: true }), /a thread stopped \(3\)/);
  await assert.rejects(run({}, ({ value }) => { if (value === 7) throw new Error("this sum is wrong"); }), /this sum is wrong/);
});
