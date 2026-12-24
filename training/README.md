# PokerLab training

Python 3.12 package that trains and measures the bots of the private PokerLab
SNG6 simulator. It does **not** connect to poker sites.

- `pokerlab_training/selfplay/` trained the bot the app plays with. Use this one.
- The rest is the earlier recurrent trainer. It works end to end but does not
  produce a useful player; `docs/revision-2026-12.md` lists the reasons.

To improve the bot that ships, start with `docs/continuar.md` (in Spanish): what is done,
what did not work and the next experiments, with their commands.

## Train a bot

On Linux, `source scripts/training-linux.sh` prepares any terminal, and from then on the
Python commands below work as written, with paths of that machine. On Windows, from the
repository root, once:

```powershell
cargo build --release -p poker-sim
py -3.12 -m venv work\training-venv
work\training-venv\Scripts\python -m pip install -e "training[test]"
```

In every new window, also from the repository root:

```powershell
$env:Path = "$PWD\work\training-venv\Scripts;$env:Path"
$env:POKERLAB_STRENGTH_TABLE = "D:\PokerBotData\strength_v1.bin"
```

The first run creates the strength table (290 MB). On a machine that only runs
its own build, `$env:RUSTFLAGS = "-C target-cpu=native"` before `cargo build`
makes the simulator faster.

```powershell
# Start, and later continue where it stopped. Ctrl+C also saves what was learned.
python -m pokerlab_training.selfplay.train --run-directory D:\PokerBotData\runs\a --minutes 120
python -m pokerlab_training.selfplay.train --run-directory D:\PokerBotData\runs\a --minutes 120 --resume
```

Learning rate and entropy fall over 500 million decisions (`--schedule-rows`):
about four hours on four cores of a Xeon server with AMX, and roughly three times
as long on four cores of a laptop without it. It takes 4.5 GB of memory and no
GPU. `metrics.jsonl` grows by one line per iteration; `gain_*` is what the bot wins
per hand, in big blinds, against each kind of opponent.

After the schedule a run goes on with its last and smallest steps. To take a finished
one much further, such as the bot that ships, add a longer schedule to the first
`--resume`, for example `--schedule-rows 1000000000`. It explores more again, so it can
play worse than before until that schedule ends too.

How it learns:

- Every seat of most tables is the current policy. The others are past versions
  of it, built-in bots and players with random habits that change every
  tournament.
- A hand is rewarded with the prize money it was worth (ICM), averaged over the
  runouts that were still possible once the betting ended.
- The critic sees every card while training. The policy never does: it receives
  `observation.v2`, the same bytes the app computes when it plays.
- The exported policy is a running average of the trained one, which plays more
  evenly than any single moment of the run.

## The bot that ships

`models/sng6_selfplay_v1` is one run with the default options (seed 20261224):
503 million decisions in 4.0 hours on four cores of that server. Its first 180
million were played before a fault in the inputs was fixed: a bet larger than the
player's stack made calling look cheaper than it is. The run went on with the same
weights and the corrected inputs, so a new run will not end in exactly the same bot.

Its weak point: with 25 big blinds or more it plays too few hands and folds both blinds
too often. A copy of it that trained for 30 more minutes against it alone (`--against`,
below) wins +34.0 % (±1.6) among five copies of it, and was still improving when it
stopped.

One attempt to fix it did not work. The bot trained for 218 million more decisions with
four versions of that rival among its opponents. The result beats that rival (+9.7 %
±3.0), but a new one, made the same way against it, wins +37.8 % (±1.7). It also only
ties with the bot that ships, so it is not included. A single rival teaches the bot to
beat that rival; the next thing to try is a new one every so often.

## Measure and export

```powershell
# The rivals of the frozen protocol, then styles whose settings were kept out of training.
python -m pokerlab_training.selfplay.evaluate D:\PokerBotData\runs\a\checkpoint.pt
# The scale for those numbers: a player that waits without ever betting.
python -m pokerlab_training.selfplay.evaluate never-bets
# Five copies of an earlier version, or of another bot; the name is optional.
python -m pokerlab_training.selfplay.evaluate <checkpoint> --groups rivals --rival "Version 1=<snapshot>"

# A rival that starts as this bot and then studies only it, and what it wins.
python -m pokerlab_training.selfplay.train --run-directory D:\PokerBotData\runs\rival `
  --minutes 30 --against <checkpoint>
python -m pokerlab_training.selfplay.evaluate D:\PokerBotData\runs\rival\checkpoint.pt `
  --groups rivals --rival "The bot=D:\PokerBotData\runs\rival\target.pt"

# The model the app and the frozen protocol use.
python -m pokerlab_training.selfplay.export <checkpoint> --agent-id my_bot_v1 --description "..."
powershell -ExecutionPolicy Bypass -File scripts\start-local.ps1 -Model my_bot_v1
```

The export plays thousands of positions with both networks and writes nothing if
they disagree. `crates/poker-batch-eval/README.md` explains the frozen protocol,
which alone can label a model `strong`. `python -m pokerlab_training.selfplay.publish`
writes the results the app shows; `--help` lists the files it needs.

Checkpoints, tables and runs belong outside the repository. Those of the bot that ships,
its earlier versions and the rivals trained against it are in
[pokerbot-entrenamiento](https://github.com/Sergiovalle3121/pokerbot-entrenamiento).

# Earlier recurrent trainer

Everything below describes `pokerlab-train train-phase`.

## What is implemented

- Versioned six-seat observation and tournament contracts with explicit
  private-information leak checks.
- Ten masked actions: fold, check/call, minimum raise, six pot fractions and
  all-in. Raise buckets are deduplicated after chip rounding/clamping.
- A roughly 1–3M-parameter shared PyTorch actor with card, scalar and per-seat
  encoders; a GRU-256; and policy, value and placement heads. Each seat owns its
  own hidden state and the caller resets it on every hand.
- PPO clipping/value/entropy/placement loss, exact six-player ICM utilities,
  gamma-one potential shaping at real hand boundaries, a 60/30/10 PFSP league,
  and frozen style baselines.
- Deterministic stochastic sampling, ONNX FP32 export and CPU parity checks.
- A backward-compatible JSONL bridge to `poker_training_driver`. Its
  `multi_env.v1` extension batches keyed environments, while a persistent Python
  pool shards them deterministically across independent Rust processes. Only the
  acting seat's information set crosses the boundary.
- A vectorized rollout loop with batched policy inference, real Adam/PPO updates,
  recurrent state and sampling streams per environment/seat, GAE and bootstrap
  per trajectory, immutable snapshots, atomic checkpoints and exact local resume.
- A live PFSP league: one learner seat rotates by tournament; the other seats
  are independently assigned frozen recent/historical snapshots or Rust style
  baselines. The inventory retains at most 8–12 snapshots as configured.
- Recurrent PPO optimization in configurable chunks with padding masks. Sample
  Factory registration remains optional and is not used by this trainer.

The checked-in `configs/` files are the reproducibility contract. Training runs
record seeds, league inventory, counters, model hashes and RNG state with each
checkpoint.

## Install and verify

From this directory, use a Python 3.12 virtual environment:

```powershell
py -3.12 -m venv .venv
.venv\Scripts\python -m pip install -U pip
.venv\Scripts\python -m pip install -e ".[test]"
.venv\Scripts\python -m pytest
```

Dependency groups are intentionally separate:

- `model`: NumPy and PyTorch only.
- `train`: model dependencies plus Gymnasium and Sample Factory.
- `export`: model dependencies plus ONNX and ONNX Runtime.
- `test`: CPU verification dependencies.

Equivalent pinned-range requirement files live under `requirements/`. No CUDA
package is required for tests. Validate the certified preset or inspect the
model with:

```powershell
python -m pokerlab_training.cli validate-config configs/sng6_regular_65_35_v1.json
python -m pokerlab_training.cli model-info
```

## Local end-to-end pilot

`train-phase` builds the Rust driver automatically when it is absent. Cargo,
NumPy and PyTorch are required; Gymnasium and Sample Factory are not required
for this vectorized pilot.

```powershell
python -m pip install -e ".[model]"
pokerlab-train train-phase `
  --phase pilot --run-id local-pilot-001 `
  --data-root D:\PokerBotData `
  --seed 20260816 --updates 1 --rollout-steps 8 `
  --environment-count 4 --engine-processes 2 `
  --recurrence 32 --batch-size 4096 `
  --device cpu
```

Safe defaults run one update, not an unattended large job. `--updates` means
additional updates in the current invocation. Every update writes a checkpoint;
immutable policy snapshots advance when the configured learner-decision interval
is crossed:

```text
<data-root>/runs/<run-id>/
  latest.json
  last_summary.json
  metrics.jsonl
  configs/                         # immutable copied reproducibility inputs
  checkpoints/checkpoint-XXXXXXXX/
    model.pt
    optimizer.pt
    state.json
    league.json
    agent.manifest.json
  snapshots/snapshot-XXXXXXXX.pt
```

Version-2 checkpoints contain model and optimizer state plus Python/PyTorch RNG
state, the stable per-tournament sampler contract, vector topology, recurrent
batch contract, seed, tournament/decision counters, league inventory and matchup
statistics. Resume from a checkpoint directory or a run root:

```powershell
pokerlab-train train-phase `
  --phase pilot --run-id local-pilot-001 `
  --data-root D:\PokerBotData --seed 20260816 `
  --updates 1 --resume D:\PokerBotData\runs\local-pilot-001
```

The seed must match. A new run ID may import a complete old run, including its
`snapshots/` directory; a lone model file is intentionally insufficient for an
exact league/optimizer resume.

Exporting a trained candidate uses the complete immutable checkpoint directory,
not its `model.pt` in isolation:

```powershell
python -m pokerlab_training.cli export-onnx `
  D:\PokerBotData\runs\local-pilot-001\checkpoints\checkpoint-00000002 `
  agent.onnx `
  --agent-id sng6-seed-20260816 --manifest agent.manifest.json
```

Before assigning `artifact_status: trained_candidate`, the command requires
`model.pt`, `optimizer.pt`, `state.json`, `league.json`, and
`agent.manifest.json`. It verifies the checkpoint/league schemas, run and phase,
update and decision counters, PPO/reward/config resume contract, PyTorch file
hash, stable tensor hash, parameter count, checkpoint manifest and league
provenance. When the directory remains under its original
`runs/<id>/checkpoints/` tree, it additionally verifies the copied config files
and every referenced snapshot. The ONNX manifest records these source hashes,
`training.trained: true`, run ID, phase, seed, updates and decisions; CPU ONNX
parity must pass before that manifest is written. `trained_candidate` is still
not a strength label.

A standalone `state_dict` remains useful for pipeline checks, but it can never
be promoted implicitly:

```powershell
python -m pokerlab_training.cli export-onnx loose-state-dict.pt smoke.onnx `
  --agent-id local-smoke
```

That path is loaded with `weights_only=True` and always emits
`artifact_status: untrained_smoke` plus `training.trained: false`, even if the
weights happened to originate in a training run. Use the complete verified
checkpoint directory to make a trained-candidate provenance claim.

To build the GPU-oriented container, use the repository root as context:

```powershell
docker build -f training/Dockerfile -t pokerlab-training:pilot .
```

The image contains Python 3.12, CUDA-enabled PyTorch and the release Rust
driver. Its concrete registry digest must still be created and approved by the
Cloud controller; a mutable local tag is not launch authorization.

## Performance measurement

The bridge benchmark compares complete scalar and vector workloads using the
same release executable and exact replay fingerprints:

```powershell
python training\tools\benchmark_bridge.py `
  --pairs 7 --tournaments 256 --warmup-tournaments 16 `
  --processes 4 --batch-size 16 --minimum-arm-seconds 10 `
  --require-speedup --output D:\PokerBotData\benchmarks\bridge.json
```

`training/tools/benchmark_learner.py` separately measures real learner
transitions with GRU/PPO. Bridge actions/s and learner transitions/s are never
treated as interchangeable. The Task 1 methodology and measured local results
are in `docs/task1-vectorization-report.md`.

## Honest pilot limits

- This loop is vectorized and multiprocess, but it is not Sample Factory and the
  local CPU measurement is not evidence that a 100M-decision GPU budget fits.
- PPO trains one rotating learner seat per tournament. Opponent snapshots are
  frozen and recurrent hidden state remains independent per environment and
  seat. Policies sharing weights are batched without sharing hidden state or RNG.
- The real rollout applies centered terminal prize plus telescoping ICM
  potential differences only when the Rust engine exposes a new hand. Hand
  stacks are reconstructed from public `stack + committed` values; the shaper
  never retains cards or an engine-private state. Gamma is fixed to one. When
  the learner has no action in a completed hand, that hand's term is attached
  to its nearest available learner transition; truncated rollouts still use
  value bootstrapping.
- `pilot`, `main`, `attackers`, and `evaluation` currently select provenance and
  output phase only; dedicated attacker/evaluation orchestration is not part of
  this command yet.
- Local checkpoints are written every update. The cloud startup stages resume
  data before the container, attempts a run-tree sync every five minutes while
  it is alive, and performs a final sync after exit. A hard Spot preemption can
  still lose work since the preceding successful sync (and can prevent the
  final trap from running); whole-run remote sync is not a transactional
  snapshot.
- Passing the smoke proves integration, weight mutation and exact resume state.
  It says nothing about poker strength, convergence or professional play.

Checkpoints, rollouts and datasets should live in `D:\PokerBotData`, not in the
repository. Strength labels are assigned only by `poker-batch-eval`, with the rules in
`crates/poker-eval/src/metrics.rs`. `configs/evaluation_holdout_v1.json` describes them,
but changing it changes no label, and nothing checks its latency and memory limits.

## Entrenador matemático sin PyTorch

Para máquinas CPU sin PyTorch se incluye un fallback de control Monte Carlo
completamente determinista y basado únicamente en la biblioteca estándar. No
sustituye al PPO recurrente ni acredita fuerza: produce una política tabular
experimental que permite entrenar y auditar retornos de torneo sin Colab, GPU o
dependencias de aprendizaje automático.

```bash
cargo build --manifest-path crates/poker-engine/Cargo.toml --bin poker_training_driver
python3.12 training/tools/train_tabular_policy.py \
  --driver target/debug/poker_training_driver \
  --tournaments 1000 --seed 20260826 --epsilon 0.15 \
  --output models/tabular_mc_sng6_1000_v1.json
```

El artefacto incluido recorrió 1,000 torneos reales, rotó el asiento learner y
actualizó valores acción-estado con el premio terminal centrado. Permanece
`experimental`: todavía necesita un adaptador de inferencia y superar la
evaluación congelada antes de poder compararse con el agente ONNX.
