"""A rule to take the blinds of the players who are not there.

Whoever leaves a table goes on losing blinds: the table checks or folds for it. In self-play
nobody ever leaves, so when only such players are left to speak the bot still folds many of
the hands with which it would win those blinds for nothing. The rule: before the flop, if
nobody has entered and everybody who is left to speak has done nothing but check and fold for
a dozen hands in a row, it raises as little as it can.

The rule itself is ``crates/poker-policy/src/absent_rule.rs``. The app plays with it if the
manifest of its model says so, and the simulator asks that same code about each decision.
"""

from __future__ import annotations

import numpy as np

from .simulator import LEARNER, Simulator

RULE = "absent_rule.v1"
"""How a manifest names it."""
NO_RAISE = 255
"""In ``Simulator.blinds``, where the rule says nothing."""


def takes_the_blinds(simulator: Simulator, actions: np.ndarray, code: int = LEARNER) -> None:
    """Changes the actions of the players with that code to what the rule says."""
    there = (simulator.policy == code) & (simulator.blinds != NO_RAISE)
    actions[there] = simulator.blinds[there]
