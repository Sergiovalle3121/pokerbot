// The hands that are shown: the first one of each thing, as it is written.
import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { firstOnes, visible } from "../show.mjs";

const NAMES = ["aaaaaaaaaaaaaaaaaaaaaA", "bbbbbbbbbbbbbbbbbbbbbQ"];
/** Two players: the small blind raises and the other one folds. */
const write = (number, { variant = "'NT'", players = NAMES, end = "\n", action = "p2 cbr 3" } = {}) => [
  `[${number}]`, `variant = ${variant}`, "antes = [0, 0]", "blinds_or_straddles = [0.50, 1]", "min_bet = 1", "starting_stacks = [100, 100]",
  `actions = ['d dh p1 ????', 'd dh p2 ????', '${action}', 'p1 f']`, "venue = 'PokerStars'", "day = 3", `hand = ${number}`, "table = 'one'",
  `players = ['${players.join("', '")}']`, "",
].join(end);
const file = (name) => ({ name, site: "PS" });

test("the first hand that is good, and that of each reason and of each oddity, whole, with how many there are", () => {
  const omaha = { variant: "'PO'" }, short = { players: [NAMES[0], "short"] };
  const { hands, good, things } = firstOnes([
    [file("a"), `${write(1, omaha)}\n${write(2)}\n${write(3)}`],
    [file("b"), `${write(1, short)}\n${write(2, omaha)}\n${write(3, { action: "p2 cbr 1" })}`],
  ]).get("PS");
  assert.equal(hands, 6);
  assert.deepEqual(good, { file: "a", text: `${write(2)}\n` });
  assert.deepEqual([...things.keys()], ["variant", "an unusual name", "bad-raise"]);
  assert.deepEqual(things.get("variant"), { times: 2, skips: true, file: "a", text: `${write(1, omaha)}\n` });
  assert.deepEqual(things.get("an unusual name"), { times: 1, skips: false, file: "b", text: `${write(1, short)}\n` });
  assert.deepEqual([...firstOnes([[file("a"), write(1)]]).get("PS").things], []);
  assert.equal(firstOnes([[file("a"), write(1, omaha)]]).get("PS").good, null);
});

test("the command: only the sites that are asked for, and what cannot be seen is seen", () => {
  assert.equal(visible("\ufeff[1]\r\nvariant = 'NT'\t\u001b[31m"), "<feff>[1]<d>\nvariant = 'NT'<9><1b>[31m");
  const show = (...words) => spawnSync(process.execPath, [fileURLToPath(new URL("../show.mjs", import.meta.url)), ...words], { encoding: "utf8" });
  const few = fileURLToPath(new URL("few/hands.zip", import.meta.url)), { status, stdout } = show(few, "ipn", "2");
  assert.equal(status, 0);
  assert.match(stdout, /^=== IPN: 60 manos miradas\n\n--- La primera que se lee bien y no tiene nada raro, en\n--- IPN-/);
  assert.match(stdout, /^--- nadie habla en la última ronda \(nobody speaks on the river\)\. Hay 2\. La primera, en\n--- IPN-\S+\/1\/ipn NLH handhq_1-OBFUSCATED\.phhs\n\n\[\d+\]\nvariant = 'NT'\n/m);
  assert.doesNotMatch(stdout, /=== (?!IPN)/);
  assert.equal(show().status, 1);
});
