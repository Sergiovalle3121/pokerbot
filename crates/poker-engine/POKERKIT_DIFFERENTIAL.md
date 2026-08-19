# Differential validation with PokerKit 0.7.4

This harness checks PokerLab's hand state transitions against PokerKit 0.7.4.
It is an executable acceptance test, not a pre-certified correctness claim.

## What one trace means

One trace is **one complete six-seat no-limit Texas Hold'em hand**. All six
seats start live with deterministic pseudo-random unequal stacks. The Rust
engine shuffles and deals from a recorded seed. At every decision it chooses
one entry from `Tournament::legal_actions`; no action is invented, repaired, or
filtered by the Python validator. A trace ends after the pot is awarded and the
final stacks are known.

The seed passed to the generator controls all per-trace hand seeds, stacks, and
action choices. A failure reports both the master command context and a compact
`COUNTEREXAMPLE_JSON` containing the exact cards and actions.

## Compared boundaries

The Python process independently constructs a PokerKit state, rotates the
stable PokerLab seat IDs to PokerKit's small-blind-first positional numbering,
and replays the exact private cards, burn cards, board cards, and actions. It
checks:

- acting seat and street before every action;
- action actor, raise target, and chips paid;
- stacks and committed pot whenever another actor remains;
- the board after every deal;
- canonical side-pot amounts and eligible seats before hand killing;
- total awards for each winner set;
- final stacks, final board, and chip conservation.

The summary prints the number of hands, actions, snapshots, board deals, pot
layers, award checks, and side-pot traces actually compared.

## Explicit representation exclusions

- PokerKit returns an unmatched final bet during collection; PokerLab records
  it as a one-contributor layer before returning it through the award. Such
  layers are canonicalized out, while final stacks still check the refund.
- For an uncontested pot, PokerKit leaves the winner's own wager in `bets` and
  reports only opponent chips in `pots`/`ChipsPushing`; PokerLab reports the
  whole pot. The validator subtracts that known contribution from the Rust
  award view, while final stacks independently check the complete transfer.
- PokerKit merges adjacent layers with identical eligible seats. The Rust view
  is merged the same way before comparing side pots.
- PokerKit can retain or recompute push boundaries after losing hands are
  killed. Pot amount/eligibility boundaries are checked before killing, and
  award values are then compared after aggregation by winner set.
- PokerKit's public push operation does not retain each original contributor
  set, so contributor membership is not claimed as a differential comparison.
- A post-action snapshot that closes a street is deferred to the following
  board or final-state check because unmatched-bet refund timing differs.
- PokerKit requires a final zero-cost check when exactly one active player has
  chips and every opponent is all-in. PokerLab correctly auto-runs the board
  because no wager can be answered. The validator inserts only this constrained
  semantic no-op and reports how often it was needed.

These exclusions concern observable representation timing. They do not exclude
action legality, winners, final chip ownership, or side-pot eligibility.

## Reproducible setup and commands

From the workspace root on Windows:

```powershell
py -3.12 -m venv crates/poker-engine/.venv-pokerkit
crates/poker-engine/.venv-pokerkit/Scripts/python.exe -m pip install pokerkit==0.7.4
$env:Path = "$env:USERPROFILE\.cargo\bin;$env:Path"
cargo build --release -p poker-engine --bin generate_pokerkit_traces
crates/poker-engine/.venv-pokerkit/Scripts/python.exe crates/poker-engine/tools/validate_pokerkit.py --traces 1000 --seed 20260817
```

The acceptance-size run is:

```powershell
crates/poker-engine/.venv-pokerkit/Scripts/python.exe crates/poker-engine/tools/validate_pokerkit_parallel.py --traces 100000 --seed 20260817 --workers 4
```

Each trace's random stream depends only on `(master seed, trace_id)`. The
parallel runner partitions the half-open trace-ID range into disjoint chunks,
validates each chunk in a separate process, and adds the comparison counters.
Changing worker or chunk counts does not change any generated trace.

Only a final JSON document with `"status": "PASS"` and
`"traces": 100000` establishes that this checkout passed that run. If a trace
fails, the validator exits immediately and prints the complete counterexample;
passing earlier traces must not be reported as an acceptance pass.

## Executed acceptance run

The checkout was validated on 2026-08-17 with PokerKit 0.7.4, master seed
`20260817`, trace IDs `[0, 100000)`, minimum stack 1, 12 workers, and 100 chunks.
It passed all 100,000 traces in 517.589 seconds. The run compared 944,643 legal
actions, 258,242 canonical pot layers, 162,962 award operations, 100,000 exact
final stack vectors, and 86,116 traces containing side pots. PokerKit required
27 constrained terminal no-op checks described above.

The machine-readable result is
[`pokerkit_acceptance_2026-08-17.json`](pokerkit_acceptance_2026-08-17.json).
