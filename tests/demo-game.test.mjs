import assert from "node:assert/strict";
import test from "node:test";
import { applyDemoAction, createDemoHand } from "../app/demo-game.ts";

const name = (card) => card.rank + card.suit;

test("la mano de demostración no repite cartas", (context) => {
  // The deck depends on the clock.
  context.mock.timers.enable({ apis: ["Date"], now: 1_000 });
  for (let hand = 0; hand < 400; hand += 1) {
    context.mock.timers.setTime(1_000 + hand);
    let game = createDemoHand();
    const own = game.seats[game.heroSeat].cards;
    const kinds = ["check_call", "raise", "all_in", "fold"];
    while (!game.completed) {
      game = applyDemoAction(game, game.street === "preflop" ? "check_call" : kinds[hand % 4], 60);
      const cards = [...own, ...game.board].map(name);
      assert.equal(new Set(cards).size, cards.length, cards.join(" "));
    }
    assert.equal(game.board.length, 5);
  }
});
