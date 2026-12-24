import assert from "node:assert/strict";
import test from "node:test";
import {
  advance,
  clampRaise,
  currentFrame,
  frameDelay,
  raisePresets,
  reattach,
  receive,
  receiveSnapshot,
  skip,
  visibleLogs,
} from "../app/table-state.ts";

const log = (id) => ({ id, hand: 1, text: id });
const seat = (overrides = {}) => ({ seat: 0, isHuman: true, status: "active", ...overrides });
const frame = (id, overrides = {}) => ({ message: id, seats: [seat()], logs: [log(id)], ...overrides });
const result = { winners: [], shown: [], eliminated: [] };
const game = (overrides = {}) => ({ tournamentId: "t", decisionRevision: 4, logs: [log("old")], ...overrides });

test("las jugadas se muestran en orden y el registro no se adelanta", () => {
  const before = receive(null, game());
  assert.equal(currentFrame(before), null);
  let state = receive(before, game({
    decisionRevision: 7,
    frames: [frame("a"), frame("b", { logs: [log("b1"), log("b2")] })],
    logs: [log("b2"), log("b1"), log("a"), log("old")],
  }));
  assert.equal(currentFrame(state).message, "a");
  assert.deepEqual(visibleLogs(state).map((entry) => entry.id), ["a", "old"]);
  state = advance(state);
  assert.deepEqual(visibleLogs(state).map((entry) => entry.id), ["b2", "b1", "a", "old"]);
  state = advance(state);
  assert.equal(currentFrame(state), null);
  assert.deepEqual(visibleLogs(state), state.game.logs);
  assert.equal(advance(state), state);
});

test("una partida nueva no arrastra el registro de la anterior", () => {
  const state = receive(receive(null, game()), game({ tournamentId: "u", frames: [frame("a")] }));
  assert.deepEqual(visibleLogs(state).map((entry) => entry.id), ["a"]);
});

test("saltar nunca se come el resultado de una mano", () => {
  const frames = [frame("a"), frame("b"), frame("end 1", { result }), frame("c"), frame("end 2", { result }), frame("d")];
  let state = receive(null, game({ frames }));
  const stops = [];
  while ((state = skip(state)).playback) stops.push(currentFrame(state).message);
  assert.deepEqual(stops, ["end 1", "end 2"]);
});

test("una copia atrasada o de otra partida no toca la mesa", () => {
  const state = receive(null, game({ decisionRevision: 7, frames: [frame("a")] }));
  assert.equal(receiveSnapshot(state, game({ decisionRevision: 7 })), state);
  assert.equal(receiveSnapshot(state, game({ decisionRevision: 3 })), state);
  assert.equal(receiveSnapshot(state, game({ tournamentId: "u", decisionRevision: 9 })), state);
  const newer = receiveSnapshot(state, game({ decisionRevision: 8 }));
  assert.equal(newer.game.decisionRevision, 8);
  assert.equal(currentFrame(newer), null);
  assert.equal(receiveSnapshot(null, game()), null);
});

test("al volver a encontrar el motor no se pierde lo que hay en la mesa", () => {
  const playing = receive(null, game({ decisionRevision: 7, frames: [frame("a")] }));
  assert.equal(reattach(playing, game({ decisionRevision: 7 })), playing);
  assert.equal(reattach(playing, game({ decisionRevision: 9 })).game.decisionRevision, 9);
  assert.equal(reattach(playing, null), null);
  // The standings need nothing from the engine.
  const ended = receive(null, game({ completed: true }));
  assert.equal(reattach(ended, null), ended);
  assert.equal(reattach(ended, game({ tournamentId: "u" })), ended);
  // A page that has just been loaded.
  assert.equal(reattach(null, game()).game.tournamentId, "t");
  assert.equal(reattach(null, null), null);
});

test("el final de una mano espera cuando hay varias personas", () => {
  const end = frame("end", { result });
  assert.equal(frameDelay(end, "fast", 2), null);
  assert.equal(frameDelay(end, "step", 1), null);
  const plain = frameDelay(end, "normal", 1);
  const showdown = frameDelay(frame("end", { result: { ...result, shown: [{}] } }), "normal", 1);
  assert.ok(plain > 0 && showdown > plain);
  const playing = frameDelay(frame("a"), "normal", 1);
  const watching = frameDelay(frame("a", { seats: [seat({ status: "folded" })] }), "normal", 1);
  assert.ok(watching < playing);
  assert.ok(frameDelay(frame("a"), "fast", 3) < watching);
});

test("los tamaños de apuesta son legales y no se repiten", () => {
  const legal = { canRaise: true, callAmount: 20, minRaiseTo: 40, maxRaiseTo: 1500 };
  assert.deepEqual(raisePresets(legal, 0, 30), [
    { label: "Mínimo", raiseTo: 40 },
    { label: "½ pozo", raiseTo: 45 },
    { label: "Pozo", raiseTo: 70 },
    { label: "Todo", raiseTo: 1500 },
  ]);
  // Half the pot is less than the minimum, and the whole pot more than the stack.
  const short = { ...legal, minRaiseTo: 100, maxRaiseTo: 130 };
  assert.deepEqual(raisePresets(short, 0, 120).map((preset) => preset.label), ["Mínimo", "Todo"]);
  assert.equal(clampRaise(legal, 5), 40);
  assert.equal(clampRaise(legal, 9999), 1500);
  assert.equal(clampRaise(legal, 61.4), 61);
});
