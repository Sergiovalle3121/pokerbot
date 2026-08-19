# poker-engine

Deterministic, UI-independent no-limit Texas Hold'em tournament core for
PokerLab. It supports the certified `sng6_regular_65_35_v1` structure, complete
betting rounds, short all-ins and reopening, side pots, showdown, tournament
placements, reproducible replays, and six deliberately simple baseline styles.

The security boundary is `Bot::decide(&Observation)`: an observation contains
the acting seat's two cards and public table state, but no opponent cards, deck,
RNG state, or shuffle seed. `public_replay()` also seals the current private deal
and the master seed. The seed-bearing replay is released by `full_replay()` only
after the tournament completes.

```rust
use poker_engine::{
    play_baseline_tournament, BaselineBot, BaselineStyle, Tournament,
    TournamentConfig,
};

let names = (1..=6).map(|n| format!("Bot {n}")).collect();
let mut tournament = Tournament::new(TournamentConfig::default(), names, 42)?;
let mut bots: Vec<_> = (0..6)
    .map(|seat| BaselineBot::new(BaselineStyle::Tag, 100 + seat))
    .collect();
play_baseline_tournament(&mut tournament, &mut bots, 100_000)?;
# Ok::<(), poker_engine::EngineError>(())
```

Run the crate tests from this directory with `cargo test`. No system toolchain is
bootstrapped by the project.

## Independent evaluator validation

`eval_seven` is a low-overhead line protocol: send seven card codes on each
stdin line and receive the numeric category, category name, and five comparison
kickers separated by tabs. Build it with:

```text
cargo build --release --bin eval_seven --target-dir target
```

`tools/validate_evaluator.py` generates reproducible unique-card hands and
compares category and total ordering against the independent Treys evaluator in
bounded batches. Treys must be installed in the active Python 3.12 environment.

```text
python -m pip install treys
python tools/validate_evaluator.py --hands 1000
python tools/validate_evaluator.py --hands 1000000
```

The million-hand command is an acceptance run, not a pre-certified claim. Only
the script's final `PASS hands=1000000 ...` output establishes that it passed on
the current code and toolchain.

## PokerKit state-machine differential

`generate_pokerkit_traces` produces deterministic complete hands driven only
by the Rust engine's legal-action mask. `tools/validate_pokerkit.py` replays
those hands through PokerKit 0.7.4 and compares actors, streets, action costs,
boards, stacks, canonical side pots, winners, and final chip ownership.

See [POKERKIT_DIFFERENTIAL.md](POKERKIT_DIFFERENTIAL.md) for the exact trace
definition, representation exclusions, setup, and acceptance command. A run is
certified only by its own final `status: PASS` summary.
