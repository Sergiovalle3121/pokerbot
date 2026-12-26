// Goes over the files of hands inside the big zip without unpacking it on disk, and shares them out among threads.
//
// Unpacked they take sixteen gigabytes, so each one is opened in memory when its turn comes, and forgotten. The list of
// what the zip holds is at its end; from there on, every thread reads its own files.
import { closeSync, fstatSync, openSync, readSync } from "node:fs";
import { parentPort, Worker, workerData } from "node:worker_threads";
import * as zlib from "node:zlib";

const END = 0x06054b50, END_64 = 0x06064b50, WHERE_64 = 0x07064b50, IN_LIST = 0x02014b50, IN_PLACE = 0x04034b50;
const FULL_16 = 0xffff, FULL_32 = 0xffffffff;
/** The files have a megabyte at most. Something much bigger is not one of them, and it would eat the memory. */
const MOST_BYTES = 1 << 23;
/** Their names have around ninety letters. Only a zip that is broken or made on purpose has names much longer. */
const LONGEST_NAME = 300;

/** A name as it can be shown: whoever made the zip can have put anything in it, also what moves the cursor of the screen. */
export function plain(name) {
  const clean = name.replace(/[\p{C}\p{Zl}\p{Zp}]/gu, "?");
  return clean.length > 100 ? `${clean.slice(0, 100)}...` : clean;
}

const CRC = new Uint32Array(256).map((_, byte) => {
  for (let k = 0; k < 8; k++) byte = byte & 1 ? (byte >>> 1) ^ 0xedb88320 : byte >>> 1;
  return byte;
});
function slowCrc32(bytes) {
  let crc = -1;
  for (let i = 0; i < bytes.length; i++) crc = CRC[(crc ^ bytes[i]) & 255] ^ (crc >>> 8);
  return ~crc >>> 0;
}
/** Not every Node that has to run this has its own. */
const crc32 = zlib.crc32 ?? slowCrc32;

export class Zip {
  constructor(path) {
    this.path = path;
    this.handle = openSync(path, "r");
    this.size = fstatSync(this.handle).size;
    this.entries = this.#list();
  }

  close() {
    closeSync(this.handle);
  }

  #bytes(at, length) {
    if (at < 0 || at + length > this.size) throw new Error("the zip is cut or damaged");
    const bytes = Buffer.allocUnsafe(length);
    for (let got = 0; got < length;) {
      const more = readSync(this.handle, bytes, got, length - got, at + got);
      if (more === 0) throw new Error("the zip is cut or damaged");
      got += more;
    }
    return bytes;
  }

  /** What there is in the zip: the name, the size and the place of each file. */
  #list() {
    const length = Math.min(this.size, 22 + FULL_16), start = this.size - length, tail = this.#bytes(start, length);
    let end = length - 22;
    while (end >= 0 && !(tail.readUInt32LE(end) === END && end + 22 + tail.readUInt16LE(end + 20) <= length)) end--;
    if (end < 0) throw new Error("this is not a zip, or it is cut");
    let count = tail.readUInt16LE(end + 10), size = tail.readUInt32LE(end + 12), at = tail.readUInt32LE(end + 16);
    // With many files, or beyond four gigabytes, the numbers that do not fit are in another record.
    if (start + end >= 20) {
      const where = this.#bytes(start + end - 20, 20);
      if (where.readUInt32LE(0) === WHERE_64) {
        const big = this.#bytes(Number(where.readBigUInt64LE(8)), 56);
        if (big.readUInt32LE(0) !== END_64) throw new Error("the zip is cut or damaged");
        [count, size, at] = [32, 40, 48].map((k) => Number(big.readBigUInt64LE(k)));
      }
    }

    const list = this.#bytes(at, size), entries = [];
    for (let i = 0, k = 0; k < count; k++) {
      if (i + 46 > size || list.readUInt32LE(i) !== IN_LIST) throw new Error("the list of the zip is damaged");
      const nameLength = list.readUInt16LE(i + 28), extraLength = list.readUInt16LE(i + 30), extra = i + 46 + nameLength;
      const entry = {
        name: list.toString("utf8", i + 46, extra), method: list.readUInt16LE(i + 10), locked: (list.readUInt16LE(i + 8) & 1) === 1, crc: list.readUInt32LE(i + 16),
        packed: list.readUInt32LE(i + 20), size: list.readUInt32LE(i + 24), offset: list.readUInt32LE(i + 42),
      };
      for (let j = extra; j + 4 <= extra + extraLength; j += 4 + list.readUInt16LE(j + 2)) {
        if (list.readUInt16LE(j) !== 1) continue; // the big numbers, only those that did not fit, and in this order
        let next = j + 4;
        for (const key of ["size", "packed", "offset"]) {
          if (entry[key] !== FULL_32) continue;
          entry[key] = Number(list.readBigUInt64LE(next));
          next += 8;
        }
      }
      entries.push(entry);
      i = extra + extraLength + list.readUInt16LE(i + 32);
    }
    return entries;
  }

  /** The bytes of one of its files. It complains if they are not the ones that were kept. */
  read({ name, method, locked, crc, packed, size, offset }) {
    if (locked || (method !== 0 && method !== 8) || Math.max(size, packed) > MOST_BYTES) throw new Error(`cannot open ${name}`);
    const head = this.#bytes(offset, 30);
    if (head.readUInt32LE(0) !== IN_PLACE) throw new Error(`${name} is not where the zip says`);
    const kept = this.#bytes(offset + 30 + head.readUInt16LE(26) + head.readUInt16LE(28), packed);
    const bytes = method === 0 ? kept : zlib.inflateRawSync(kept, { maxOutputLength: size + 1 });
    if (bytes.length !== size || crc32(bytes) !== crc) throw new Error(`${name} is damaged`);
    return bytes;
  }
}

// --- The files of hands ----------------------------------------------------------------------------------------------

const HANDS = /(?:^|\/)((ABS|FTP|IPN|ONG|PS|PTY)-2009-07-01_2009-07-23_(\d+)NLH_OBFU)\/(?:.*\/)?([^/.][^/]*)\.phhs$/;

/**
 * The files of HandHQ, by site, level and number. The zip also has hands from other places, and rubbish: a Mac can leave
 * a hidden twin of each file, with a dot in front. The numbers have gaps: what counts is what there is.
 */
export function handFiles(zip) {
  const files = [];
  for (const entry of zip.entries) {
    const found = entry.name.length <= LONGEST_NAME && HANDS.exec(entry.name);
    if (!found) continue;
    const [, folder, site, level, name] = found;
    files.push({ ...entry, folder, site, level: Number(level), number: Number(/(\d+)\D*$/.exec(name)?.[1] ?? 0) });
  }
  const order = (a, b) => (a < b ? -1 : a > b ? 1 : 0);
  return files.sort((a, b) => order(a.site, b.site) || a.level - b.level || a.number - b.number || order(a.name, b.name));
}

/**
 * Batches of files that go one after another in the same folder. One thread does a whole batch and what is remembered
 * of the players begins again in each one, so the results are the same with one thread as with many.
 */
export function inBatches(files, most = 40) {
  const batches = [];
  for (const file of files) {
    let batch = batches[batches.length - 1];
    if (!batch || batch.folder !== file.folder || batch.files.length === most) {
      batch = { number: batches.length, folder: file.folder, site: file.site, level: file.level, files: [] };
      batches.push(batch);
    }
    batch.files.push(file);
  }
  return batches;
}

/** Each file of a batch with its text. One that cannot be opened is told to `damaged` and the rest go on. */
export function* textsOf(zip, batch, damaged) {
  for (const file of batch.files) {
    let text;
    try {
      text = zip.read(file).toString("utf8");
    } catch (error) {
      damaged(file, error);
      continue;
    }
    yield [file, text];
  }
}

// --- Threads ---------------------------------------------------------------------------------------------------------

/** The memory of the lists of numbers inside a result: it changes hands instead of being copied. */
function pieces(value, found = new Set()) {
  if (ArrayBuffer.isView(value)) {
    if (value.buffer instanceof ArrayBuffer && value.byteLength === value.buffer.byteLength && !Buffer.isBuffer(value)) found.add(value.buffer);
  } else if (value !== null && typeof value === "object") for (const part of Object.values(value)) pieces(part, found);
  return found;
}

/**
 * What a thread does. The file that `shareOut` is given calls this with a function that receives `data` once and returns
 * another one, that receives each job and returns its result.
 */
export function serve(prepare) {
  if (parentPort === null) return;
  const work = prepare(workerData);
  parentPort.on("message", async ({ number, job }) => {
    const result = await work(job);
    parentPort.postMessage({ number, result }, [...pieces(result)]);
  });
}

/**
 * Shares the jobs out among threads that run the file `worker`. Whoever is free takes the next one, but `each` gets the
 * results in the order of the jobs: sums with decimals depend on it.
 */
export function shareOut({ worker, data, jobs, threads, each }) {
  return new Promise((resolve, reject) => {
    const crew = [], ready = new Map(), idle = new Set(), most = 3 * threads;
    let given = 0, done = 0, over = false;
    const finish = (error) => {
      if (over) return;
      over = true;
      Promise.all(crew.map((one) => one.terminate())).then(() => (error ? reject(error) : resolve()));
    };
    const give = (one) => {
      // Results wait for the slowest one. If there are too many already, whoever is free waits too.
      if (given === jobs.length || given - done >= most) return idle.add(one);
      one.postMessage({ number: given, job: jobs[given] });
      given++;
      return idle.delete(one);
    };
    if (jobs.length === 0) return finish();
    for (let k = 0; k < Math.min(threads, jobs.length); k++) {
      const one = new Worker(worker, { workerData: data });
      crew.push(one);
      one.on("error", finish);
      one.on("exit", (code) => finish(new Error(`a thread stopped (${code})`)));
      one.on("message", ({ number, result }) => {
        if (over) return;
        ready.set(number, result);
        try {
          for (; ready.has(done); done++) {
            each(ready.get(done), jobs[done]);
            ready.delete(done);
          }
        } catch (error) {
          return finish(error);
        }
        if (done === jobs.length) return finish();
        idle.add(one);
        for (const other of [...idle]) give(other);
      });
      give(one);
    }
  });
}
