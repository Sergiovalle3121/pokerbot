# PokerLab training

This directory is a Python 3.12 training package for the private PokerLab SNG6
simulator. It includes a small end-to-end PPO pilot connected to the real Rust
rules engine. It does **not** connect to poker sites and it does not contain a
trained or allegedly unbeatable agent.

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
- A JSONL subprocess bridge to `poker_training_driver`, which advances the real
  Rust tournament one legal bucket at a time and returns only the acting seat's
  information set.
- A sequential rollout loop, real Adam/PPO gradient updates, recurrent state per
  seat, deterministic action sampling, immutable snapshots, atomic checkpoints,
  optimizer/RNG restoration, and local resume.
- A live PFSP league: one learner seat rotates by tournament; the other seats
  are independently assigned frozen recent/historical snapshots or Rust style
  baselines. The inventory retains at most 8–12 snapshots as configured.
- A narrow vector-engine protocol and late-bound Sample Factory registration
  remain available for the future high-throughput implementation.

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
for this sequential pilot.

```powershell
python -m pip install -e ".[model]"
pokerlab-train train-phase `
  --phase pilot --run-id local-pilot-001 `
  --data-root D:\PokerBotData `
  --seed 20260816 --updates 1 --rollout-steps 8 `
  --device cpu
```

Safe defaults run one update, not an unattended large job. `--updates` means
additional updates in the current invocation. Each update writes:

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

Checkpoints contain model and optimizer state plus Python, PyTorch and action
generator RNG state, seed, tournament/decision counters, league inventory and
matchup statistics. Resume from a checkpoint directory or a run root:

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

## Honest pilot limits

- This loop is sequential and single-process. It is not Sample Factory, not a
  vectorized simulator and not evidence of the projected 100M-decision budget.
- PPO trains one rotating learner seat per tournament. Opponent snapshots are
  frozen and recurrent hidden state remains independent per seat, but policy
  inference is performed in Python and is intentionally slow.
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
repository. Strength labels are assigned only from the frozen holdout criteria
in `configs/evaluation_holdout_v1.json`.
