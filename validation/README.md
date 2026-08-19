# Validation utilities

`openspiel_small_games.py` runs CFR+ in Kuhn and Leduc poker using OpenSpiel.
It measures exact exploitability only for these small two-player zero-sum
diagnostics. Passing does not imply that six-player SNG Hold'em is solved.

Example from the workspace root:

```powershell
D:\PokerBotData\venvs\openspiel314\Scripts\python.exe validation\openspiel_small_games.py `
  --output docs\openspiel-small-games.json
```
