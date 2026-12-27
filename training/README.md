# PokerLab training

Python 3.12 package that trains and measures the bots of the private PokerLab
SNG6 simulator. It does **not** connect to poker sites. `pokerlab_training/selfplay/`
trained the bot the app plays with.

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

After the schedule a run goes on with its last and smallest steps. To hold other values,
give the same number to `--learning-rate` and `--final-learning-rate`, and to `--entropy`
and `--final-entropy`. Do not just make the schedule longer: that turns both up at once,
and the one time it was done the bot did not get better. `--until-rows` stops at a total
of decisions, so an interrupted command can be repeated as it is.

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

In the app it also has a rule that its network does not know: it takes the blinds of the players
who have left the table (`selfplay/absent_rule.py`). Its manifest asks for it, so whoever plays
with the checkpoint, as all the commands below do, plays without it. With everybody at the table
that hardly changes anything.

Its weak point: it folds the river too often to bets larger than the pot. A copy of it
that trained for 30 more minutes against it alone (`--against`, below) lives on that. It
wins +34.0 % (±1.6) among five copies of the bot, and was still improving when it stopped.
`tools/river_answers.py` shows the leak and what it costs, `tools/river_bets_and_raises.py`
tells apart its answers to bets and to raises, and `tools/bot_habits.py` counts the habits of a
policy beside those of Pluribus.

One attempt to fix it did not work. The bot trained for 218 million more decisions with
four versions of that rival among its opponents. The result beats that rival (+9.7 %
±3.0), but a new one, made the same way against it, wins +37.8 % (±1.7). It also only
ties with the bot that ships, so it is not included. A single rival teaches the bot to
beat that rival. `docs/continuar.md` lists what to try next.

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

With `--river-rule river_rule.v1` the manifest asks the app to play the network with that rule
of `selfplay/river_rule.py`, and with `--absent-rule absent_rule.v1`, with that of
`selfplay/absent_rule.py`; measure it with the same options of `evaluate`, or `publish` refuses
the results. The app does not know the second rule for the river yet. The export plays thousands
of positions with both networks and writes nothing if
they disagree. `crates/poker-batch-eval/README.md` explains the frozen protocol,
which alone can label a model `strong`. `python -m pokerlab_training.selfplay.publish`
writes the results the app shows; `--help` lists the files it needs.

With `--river-plan PLAN` it works out the rivers between two players as `selfplay/river_solve.py`
does with that plan. If the plan copies people, `--usual FILE` is what `selfplay/recognise.py`
says of them, and they go in `<agent_id>.people.json`, beside the network. Such a bot plays the
frozen protocol in two parts, its network alone and then the whole bot, and `publish` asks for the
reports of both. `evaluate` still measures its network alone, and what `publish` writes says so.
With `strong=read` in the plan, how much it copies depends on how likely the opponent is to be a
strong player, by what is remembered of him (`selfplay/reads.py`). `list=real.v1` compares him with
classes of real people too, and not only with the invented ones. `river_solve` can also put the
memories of real players in place of his (`--taken-for`), or add tables of the last street
(`--tables`): `real_hands/README.md` says where both come from.

Runs and tables belong outside the repository. What is needed to go on with the bot that
ships, its earlier versions and the rivals trained against it are in `entrenamiento/`,
with the scripts that measure and save a run.

## Are the invented people like real ones?

`real_hands/` compares the nine invented people of `selfplay/people.py`, who measure the bot, with 21.6
million real hands. It needs Node and nothing else. Its README has the commands, and
`docs/encargo-manos-reales.md` (in Spanish) the four questions and their limits, written before anybody
saw the data.

## Tests

In a window prepared as above:

```powershell
cd training
python -m pytest
```

Those that play tournaments are skipped if the simulator is not built or
`POKERLAB_STRENGTH_TABLE` is not set.
