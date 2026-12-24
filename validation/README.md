# Validation utilities

`sng6-selfplay-v1-plan.json` and `sng6-selfplay-v1-report.json` are the plan and the
official report of the frozen protocol for the bot that ships
(`docs/frozen-batch-evaluation.md`). The plan names the model by its SHA-256 and by its
path on the machine that ran it. `frozen-baseline-evaluation-plan.json` is a plan for
the fixed TAG bot that has not been run.

`openspiel_small_games.py` runs CFR+ in Kuhn and Leduc poker using OpenSpiel.
It measures exact exploitability only for these small two-player zero-sum
diagnostics. Passing does not imply that six-player SNG Hold'em is solved.

Example from the workspace root:

```powershell
D:\PokerBotData\venvs\openspiel314\Scripts\python.exe validation\openspiel_small_games.py `
  --output docs\openspiel-small-games.json
```
