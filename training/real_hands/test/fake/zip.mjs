// Writes a zip like the real one, in every way that the format allows, and reads back only those that it wrote.
import { deflateRawSync, inflateRawSync } from "node:zlib";

const TABLE = new Uint32Array(256).map((_, n) => {
  for (let k = 0; k < 8; k++) n = n & 1 ? (n >>> 1) ^ 0xedb88320 : n >>> 1;
  return n;
});
export function crc32(data) {
  let c = ~0;
  for (const x of data) c = (c >>> 8) ^ TABLE[(c ^ x) & 255];
  return ~c >>> 0;
}
const u16 = (...values) => Buffer.from(Uint16Array.from(values).buffer);
const u32 = (...values) => Buffer.from(Uint32Array.from(values).buffer);
const u64 = (...values) => Buffer.from(BigUint64Array.from(values.map(BigInt)).buffer);
const FULL = 0xffffffff, WHEN = (18 << 11) | (30 << 5), DAY = ((2024 - 1980) << 9) | (10 << 5) | 27;

/**
 * `entries` are `{ name, data }`, and each one can say `store` (not compressed), `later` (its sizes come after the
 * data, as when a program writes without looking back) or `spoil` (its data are broken on purpose). With `big`,
 * everything is written as in an archive of more than 4 GB. `note` is the comment at the end.
 */
export function writeZip(entries, { big = false, note = "" } = {}) {
  const parts = [], index = [];
  let at = 0;
  const push = (list, ...buffers) => list.push(...buffers);
  for (const { name, data, store, later, spoil } of entries) {
    const file = Buffer.from(name), raw = Buffer.from(data), packed = store || name.endsWith("/") ? raw : deflateRawSync(raw, { level: 6 });
    const method = packed === raw ? 0 : 8, sum = crc32(raw), flags = (later ? 8 : 0) | 0x800, need = big ? 45 : 20;
    if (spoil) packed.fill(255, 0, 64); // it cannot even be started
    const start = at, sizes = [packed.length, raw.length];
    // In a local header, an archive of this kind has to give both sizes in the extra field, even if they come later.
    const extra = big ? Buffer.concat([u16(1, 16), later ? u64(0, 0) : u64(raw.length, packed.length)]) : Buffer.alloc(0);
    const local = Buffer.concat([
      u32(0x04034b50), u16(need, flags, method, WHEN, DAY), u32(later ? 0 : sum, ...(big ? [FULL, FULL] : later ? [0, 0] : sizes)),
      u16(file.length, extra.length), file, extra, packed,
      later ? Buffer.concat([u32(0x08074b50, sum), big ? u64(...sizes) : u32(...sizes)]) : Buffer.alloc(0),
    ]);
    const more = big ? Buffer.concat([u16(1, 24), u64(raw.length, packed.length, start)]) : Buffer.alloc(0);
    push(index, Buffer.concat([
      u32(0x02014b50), u16(0x31e, need, flags, method, WHEN, DAY), u32(sum), big ? u32(FULL, FULL) : u32(...sizes),
      u16(file.length, more.length, 0, 0, 0), u32((name.endsWith("/") ? 0o40755 : 0o100644) * 65536, big ? FULL : start), file, more,
    ]));
    push(parts, local);
    at += local.length;
  }
  const central = Buffer.concat(index), n = entries.length, end = [];
  if (big) {
    push(end, u32(0x06064b50), u64(44), u16(0x31e, 45), u32(0, 0), u64(n, n, central.length, at));
    push(end, u32(0x07064b50, 0), u64(at + central.length), u32(1));
  }
  const few = big ? 0xffff : n;
  push(end, u32(0x06054b50), u16(0, 0, few, few), big ? u32(FULL, FULL) : u32(central.length, at), u16(note.length), Buffer.from(note));
  return Buffer.concat([...parts, central, ...end]);
}

/** The entries of one of these archives, `{ name, text }`. What cannot be opened has `text: null`. */
export function readZip(zip) {
  const note = zip.lastIndexOf(u32(0x06054b50)), wide = zip.readUInt16LE(note + 8) === 0xffff;
  const far = wide ? Number(zip.readBigUInt64LE(note - 12)) : 0; // the end of the big ones
  const n = wide ? Number(zip.readBigUInt64LE(far + 24)) : zip.readUInt16LE(note + 8), out = [];
  let at = wide ? Number(zip.readBigUInt64LE(far + 48)) : zip.readUInt32LE(note + 16);
  for (let k = 0; k < n; k++) {
    const names = zip.readUInt16LE(at + 28), extra = zip.readUInt16LE(at + 30), name = zip.toString("utf8", at + 46, at + 46 + names);
    let packed = zip.readUInt32LE(at + 20), start = zip.readUInt32LE(at + 42);
    if (packed === FULL) [packed, start] = [Number(zip.readBigUInt64LE(at + 46 + names + 12)), Number(zip.readBigUInt64LE(at + 46 + names + 20))];
    const from = start + 30 + zip.readUInt16LE(start + 26) + zip.readUInt16LE(start + 28), data = zip.subarray(from, from + packed);
    let raw = null;
    try {
      raw = zip.readUInt16LE(at + 10) === 0 ? data : inflateRawSync(data);
      if (crc32(raw) !== zip.readUInt32LE(at + 16)) raw = null;
    } catch {
      raw = null;
    }
    out.push({ name, text: raw && raw.toString("utf8") });
    at += 46 + names + extra;
  }
  return out;
}
