// The sample, and the sums of the second round. That what they say is right is in compare.test.mjs, with hands whose truth is known.
import test from "node:test";
import assert from "node:assert/strict";
import { drawOf, Foreseen, Sums } from "../situations.mjs";

test("the sample is always the same, and it is what is asked for", () => {
  const fnv = (text) => Buffer.from(text).reduce((hash, byte) => Math.imul(hash ^ byte, 16777619), 2166136261) >>> 0;
  let inside = 0;
  for (let index = 0; index < 20_000; index++) {
    const hand = { file: "poker-hand-histories/data/handhq/PS/ñ.phhs", index }, draw = drawOf(hand);
    assert.equal(draw, fnv(`${hand.file}#${index}`) % 1000);
    inside += draw < 247;
  }
  assert.ok(Math.abs(inside / 20_000 - 0.247) < 0.01, `${inside}`);
});

test("what is foreseen can be written down and added", () => {
  const some = new Foreseen(), other = new Foreseen();
  some.boxes.add(2, 7, 1, 30, 0, 2);
  other.boxes.add(3, 7, 1, 30, 0, 2);
  other.hands.sample = 5;
  some.add(structuredClone(other.parts()));
  assert.equal(some.boxes.sum(["did"], { box: 7, folks: 1, group: 30, who: 0 })[2], 5);
  assert.equal(some.hands.sample, 5);
  const sums = new Sums({ sites: [["PS", some.parts()], ["ABS", other.parts()]], ledger: undefined });
  assert.equal(sums.foreseenIn(["PS", "FTP"]).boxes.sum(["did"])[2], 5); // of a site that is not there, nothing
  assert.equal(sums.foreseenIn().boxes.sum(["did"])[2], 8);
  assert.deepEqual([...new Sums(structuredClone(sums.parts())).sites.keys()], ["PS", "ABS"]);
});
