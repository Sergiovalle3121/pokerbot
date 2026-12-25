# Ideas de un panel de revisores (diciembre de 2026)

Tres revisores independientes leyeron el código, los registros y `docs/continuar.md` el 24 de
diciembre de 2026, cada uno con una mirada: medición, equilibrio y búsqueda, y estrategia de
póker. Un cuarto (ingeniería del entrenamiento) y la segunda ronda, en la que otro revisor
iba a comprobar cada idea, se cortaron antes de terminar.

**Nada de esto está medido.** Son propuestas: cada una dice cómo comprobarla. El resumen, con
lo que sí se comprobó después contra el código y los datos, está en la sección 8 de
`docs/continuar.md`. Los números de línea son de ese día y pueden haberse movido. El texto
de cada propuesta está en inglés, como se escribió.

Dos datos posteriores que cambian algunas lecturas: el promedio con la regla en el código
midió 7.3 (un revisor esperaba entre 8 y 12), y el bot con la semilla 3 midió 17.2.

## Medición

### 1. Before experiment 2: test its premise with the snapshots already saved, and score each arm by its average

**Qué.** First, without training: distil two averages from `entrenamiento/bot/snapshots`, iterations 1000–1480 and 1520–1880, and measure both beside promedio. If experiment 2 still runs: score each arm by the distilled average of its new snapshots, not by its final checkpoint; drop `iman` or anchor it to a frozen promedio; check the two 10-minute gates on a mid-run snapshot; and do not read fold_to_bet or bet_share as progress.

**Por qué.** In v1's own log the over-folding arrives late: among copies fold_to_bet is 0.37–0.40 up to 400 M decisions and 0.43–0.45 after, once the entropy weight is under about 0.006. Promedio mixes 13 snapshots from before with 10 from after. Experiment 2's final checkpoints are 62-iteration averages, comparable to v1 (19.2), not to promedio (11.4): 'at least 2 below the start' would fail even a real improvement, and experiment 3, which does average, would never run.

**En qué se apoya.** entrenamiento/bot/metrics.jsonl, in bins of 50 M decisions: fold_to_bet 0.380, 0.405, 0.433, 0.447 and bet_share 0.355, 0.339, 0.296, 0.292 for 300–350, 350–400, 400–450 and 450–505 M. At entropy weight 0.018–0.022 (50–150 M) the same log shows fold_to_bet 0.37–0.38 and bet_share 0.38, so the 'good sign' of docs/continuar.md:137-138 follows from the setting itself. entrenamiento/experimento-2.sh:19-22 measures `$run/checkpoint.pt`; its `average` is a moving average of weights, 0.9995 per update at 32 updates per iteration (training/pokerlab_training/selfplay/train.py:109, 408, 439-445), and the magnet pulls toward that same moving average (train.py:389-393, 406, 430-433). entrenamiento/experimento-721m/metrics.jsonl line 1: that run restarted at learning_rate 0.0002 and entropy_weight 0.01, and measured 25.3. Pass rule: docs/continuar.md:135-136.

**Efecto esperado.** It separates two explanations of the only success so far (19.2 to 11.4): averaging as such, or including versions from before the over-folding. If the early average reads clearly below the late one (I give it 50 %), the early average is a free candidate (my guess: 10–25 % under 11.4), `azar` has a real chance, and experiment 3 should not end at entropy 0.006. If both read like promedio, averaging is what matters and experiment 2's final checkpoints will fail its rule by construction. As written, experiment 2 looks like a waste of most of its five hours: I expect `iman` within noise of `azar`, and the pass rule cannot tell a good brake from a bad one.

**Costo.** No new code for the split: two distils of 25 min and two rivals of 35–60 min. For experiment 2: +25 min of distil per arm, and 2.5 h saved if `iman` is dropped.

**Riesgo.** Earlier versions lose to v1 head-to-head (v1 wins +3.6 % among five copies of its 297 M version, README.md:98), so the early average may fail the 2 % gate: decide beforehand what that is worth. Each half holds fewer versions than promedio (13 and 10 against 23), which may cost something by itself. With single-seed readings only a gap above roughly 30 % counts.

**Cómo comprobarlo.** `python -m pokerlab_training.selfplay.distill entrenamiento/bot/checkpoint.pt <snapshots> --output <dir>` for each half, then `entrenamiento/rival.sh` on each. `evaluate.py --groups rivals` against v1 for the 2 % gate and `--groups protocol` for the scripted players; `training/tools/river_answers.py` for the river folds.

### 2. Give the solo measure an error bar; decide on ratios, not fixed gaps

**Qué.** Let the seed-3 replicates of v1 and of the candidate run on to 75.6 M decisions (`rival.sh … 3 7.56e7` resumes). Pool the SD of ln(measure) over same-target seed pairs (s; trust it from 5 pairs, assume 0.12 until then). Call B better than A only if the ratio of geometric means is below exp(−2·s·√(1/nA+1/nB)). Quote confirmation runs, never the run that selected. Replace '8, then 10 with another seed' by 'mean of two at most 9'.

**Por qué.** Hand-sampling error of the window mean is only 0.2–0.5 bb; the rest is the rival's path, unknown until replicated, and two seeds fix σ only within ×0.45 to ×32. No curve flattens. The 721m rival's curve is v1's moved 5 M decisions earlier, while promedio's is v1's scaled by 0.6: the first kind of gap may close with a longer rival. 12.3 against 11.4 is noise: those two curves cross three times after 31 M.

**En qué se apoya.** entrenamiento/medida.py:13-19 and entrenamiento/rival.sh:9-12. entrenamiento/rival-*/metrics.jsonl: second differences give 0.4–1.0 bb of scatter per logged point (four points in the window); slopes over the last eight points are 0.38–1.04 bb/100 per million decisions; best fit of rival-1 to rival-2 is a 5.0 M shift (rms 1.22, against 1.56 for a scale factor), of rival-promedio to rival-1 a factor 0.55–0.6 (rms 1.21, against 2.02 for a shift). At 13.1 M the v1 and promedio rivals read 3.8 and 3.4. The promedio-regla rival leads promedio's at 24 of 28 points yet ends at 14.2 against 14.7 with half the slope. run.json: rival-1 and rival-2 used seed 20261224, the promedio rivals seed 2. Rules replaced: docs/continuar.md:116-123, 135-136, 164-166.

**Efecto esperado.** No change to the bot; fewer wrong turns. If one SD between seeds is 1.5 bb (my guess; unknown), '2 below the start' on single runs passes an arm that changed nothing 17 % of the time (27 % for either of two arms sharing one baseline) and misses a real 2-bb gain half the time. With s = 0.12 the ratio rule asks for 8.1 or less from 11.4 on single runs and 9.0 with two seeds each; '4 below the bot' (15.2) is then about right with two seeds each. 'Mean of two at most 9' accepts a true 8 in 83 % of cases, the two-step rule in 45 %. 'Below 11.4 makes it the candidate' is a coin flip for the river rule: keep the rule unless its reading is clearly worse (above about 15). Quoting the reading that picked the lower of two equal candidates flatters it by about 0.56 SD. I give 70 % that promedio's 0.6 ratio to v1 survives at 75 M.

**Costo.** 1–2 h once (two runs extended by 37.8 M decisions each); about 15 lines in medida.py (ratio, decisions needed to reach 10 bb, one row per iteration).

**Riesgo.** Curves may still be rising at 75 M, so the number stays a lower bound. Several short rivals are no substitute: nothing separates v1 from promedio before about 18 M decisions. A critic baseline would only shrink the small hand-sampling part.

**Cómo comprobarlo.** medida.py on the extended runs: the ratio promedio/v1 at 30–34 M and at 70–75 M; recompute s whenever a target gets a second seed. For the hard-rule reading now running, compare the whole curve with rival-promedio's: a later takeoff with an equal or steeper slope at the end is a delay, not a gain.

### 3. One rival, two targets: read the difference between two candidates in a single run

**Qué.** Add a second target to `--against` runs: slot 2 loads candidate B (with its own rule flag), and the lineups are `(me,1,1,1,1,1)` and `(me,2,2,2,2,2)` at weight 0.5 each. `metrics.jsonl` then carries one gain per lineup; `medida.py` prints the mean of gain_B − gain_A from 17 M decisions on. Use it for diffuse A/B questions (azar vs iman, a new average vs promedio), twice, starting the learner from each side.

**Por qué.** A solo reading sits on a slope: all four saved curves still climb 3–6 % per million decisions at the end, so a takeoff two or three million decisions earlier or later moves it by 1–3 bb, and that timing is the rival's own luck. One learner facing both targets has a single path; it cancels in the difference and mostly hand-sampling noise is left. Giving two runs the same seed pairs nothing.

**En qué se apoya.** Under training/pokerlab_training/selfplay/train.py: 147-148 (one lineup when `against` is set), 60 and 208 (three frozen slots exist), 223-226 (all of them loaded with the same target), 228-230 (the rule wraps every slot), 485-500 (one `gain_<lineup>` per lineup is already logged). entrenamiento/medida.py:15 reads only gain_target. Tallies are kept per lineup in crates/poker-sim/src/sim.rs:649.

**Efecto esperado.** No change to the bot. Resolution for A/B decisions goes from roughly ±4 bb (two single-seed solo rivals, if the seed SD is about 1.5 bb, my guess) to roughly ±0.5–1 bb in one run, judging by the scatter of the saved curves. It measures the loss to one adversary who studies both bots, not each bot's own worst case.

**Costo.** About 20 lines of Python, no Rust. One rival run (35–60 min) per comparison instead of two, plus one run once for the check below.

**Riesgo.** It flatters a targeted patch: the rival keeps a trick that still pays against the unpatched half and loses with it against the patched half. Rule on/off therefore still needs a solo rival. Each target gets half the tables, so each single curve is noisier.

**Cómo comprobarlo.** The same checkpoint on both slots must give a difference of 0 within its scatter, which also gives the error bar. Then v1 against promedio must reproduce the known order (19.2 against 11.4).

### 4. Paired matches on common cards for every 'not worse' question

**Qué.** In `evaluate.play`, draw the sampling noise for every table at each step and index it by table, and play in blocks with `tables = tournaments`, so that each tournament's seats and decks depend only on seed and table. Play both arms on the same block seeds and report the mean and t-interval of the per-block differences (20 blocks). Decide 'not worse than v1' as: 95 % lower bound of the paired difference above −3 %.

**Por qué.** The same seed pairs nothing today: each next tournament's seed comes from a per-table stream that play consumes at a varying rate, and noise is dealt by position among the tables waiting. So 'the rule is free in normal play' rests on −1.8 ± 4.2 against −2.1 ± 3.8. Paired, tournaments where both arms act alike are identical and cancel. The present gate (estimate at least −2 % in 40,000) passes a bot 2 % worse half the time.

**En qué se apoya.** crates/poker-sim/src/sim.rs:326-358 (seat turn and tournament seed drawn from the table's running stream), 578-582 and 641 (draws whose number depends on play), 1027-1035 (tallies are totals, hence per-block differences); training/pokerlab_training/selfplay/evaluate.py:102 and 113-116 (tables and quota), 131-139 (noise by position), 160 (return interval); crates/poker-engine/src/engine.rs:294 (each hand's deck follows from the tournament seed); docs/continuar.md:108-109, 122-123. The Rust protocol already pairs by seed and seat (docs/frozen-batch-evaluation.md:13-37), with margins 12–18 % too narrow (docs/revision-2026-12.md:36-38).

**Efecto esperado.** Rule on/off, probe on/off and search on/off: intervals several times narrower (my guess 3–10 times, since few decisions differ). Candidate against v1: perhaps 1.2–1.5 times. With 40,000 tournaments the present gate already rejects a bot 3.3 % worse 95 % of the time; the paired form says so explicitly. Experiment 4's two tests as written need a few million searched decisions (my estimate), months at the plan's one second each; pairing and searching only in large pots are what could make them fit.

**Costo.** About 40 lines of Python, no Rust, the same playing time.

**Riesgo.** One tournament per table wastes some batching: use blocks of 2,000–4,000 tables. In half precision a table's result may depend on which tables share its batch: run paired matches in single precision. The +158.6 % gate needs none of this (the margin is about 15 standard errors), but it measures winnings from scripted players, which a less exploitable bot may partly give up: run its 10-minute copy (evaluate.py:81-86) early.

**Cómo comprobarlo.** The same policy in both arms must give a difference of exactly 0 in every block. Then the rule on and off, as the candidate among five v1: the paired interval should be well inside today's ±4.

### 5. Probes: one-trick exploiters built from the candidate itself

**Qué.** A tool that seats, among five copies of the candidate, the candidate itself plus one override written like `with_rule`: on the river against one opponent, bet two pots with the weakest X % of hands, or only with the best Y %; open any two cards from the button; always bet the flop after raising; never fold the river to half a pot or less. Three settings each, paired as above. Report the best probe's return with its interval.

**Por qué.** Friends will not train for 37.8 M decisions; they repeat simple tricks. A hard rule is readable at the table, and its natural answer, overbetting only the best hands, is one that PPO, starting as a copy that rarely overbets, may not find within the budget. A probe prices each trick in minutes, and each one that pays names the next rule. The saved-rival rows cannot do this: they reward any change from what those rivals trained against.

**En qué se apoya.** training/pokerlab_training/selfplay/evaluate.py:43-56 and 265-267 (any callable can take a seat); training/pokerlab_training/selfplay/river_rule.py:66-77 (the override pattern) and 23-26 (the rule's limits); training/tools/river_answers.py:157-177; training/tools/bot_habits.py:48-50 (action numbers and bet sizes); entrenamiento/README.md:11 (the half-learned rule cut what rival-1 would take from 283 to 203, yet the main measure read 12.3 against 11.4).

**Efecto esperado.** A second, cheaper measure: the return per tournament of the best simple trick. My guess is 0–3 further leaks worth a rule. I promise no effect on the main measure: in the one case on file the rival simply switched route (it goes all-in in 2.2 % of hands against promedio-regla, 7.2 % against promedio, and wins the same).

**Costo.** About 120 lines of Python; about an hour for 25 probes at 5,000 paired tournaments each.

**Riesgo.** Probes only test what someone thought of, so passing them proves little. Rules pile up in the bot's code, and each needs its own check in normal play.

**Cómo comprobarlo.** The river-bluff probe must win clearly against v1 and promedio and lose against the rule; the best-hands-only probe shows what the rule costs.

### 6. Rivals from more than one start; report the best one, re-measured frozen

**Qué.** Add `--start <checkpoint>`: the learner's policy, average and critic come from it (v1, for example) while the five seats stay the target. For finalists train a copy-start and a v1-start rival, keep the better, and report its frozen result from evaluate.py on fresh seeds (return per tournament and BB/100, with margins). First use: a v1-start rival against experimento-721m.

**Por qué.** A copy inherits its target's habits and explores only near them, at entropy weight 0.004. The 721m copy already bets more than v1's (bet_share 0.29 against 0.24 at the start) and its curve is v1's moved 5 M decisions earlier, so '25.3, worse' may be a head start. That run also restarted at five times the learning rate, which confounds 'a few rivals do not help'. The main measure does not reward differing from v1; the saved-rival rows do.

**En qué se apoya.** training/pokerlab_training/selfplay/train.py:128-133 (the rival's entropy is fixed at final_entropy) and 222-224 (policy, average, critic and all five seats come from the target); entrenamiento/rival-1 and rival-2 metrics.jsonl (iteration 5: bet_share 0.240 and 0.291); entrenamiento/experimento-721m/run.json and metrics.jsonl line 1; docs/continuar.md:68-70. The training-time reading comes from the exploring policy on a mix with 25 % random starts (train.py:227, 324-326; crates/poker-sim/src/sim.rs:337, 642-653), while evaluate.py plays whole tournaments (training/pokerlab_training/selfplay/simulator.py:196).

**Efecto esperado.** A tighter lower bound for every finalist: any trained rival is a lower bound, and the best of several is the closest. I give 40 % that a v1-start rival does no better against 721m than against v1, which would reopen training against fresh rivals, today the plan's last resort.

**Costo.** About 8 lines; 35–60 min per extra rival; 10 min per frozen re-measure.

**Riesgo.** A v1-start rival carries v1's critic and habits, so it may suit targets near v1 better than distant ones. Keeping the better of two rivals biases the training-time reading upward; the frozen re-measure on fresh seeds removes that.

**Cómo comprobarlo.** `evaluate.py --groups rivals` for each rival's final snapshot against five copies of its target, 40,000 tournaments.

### Problemas que vio en el código

- `entrenamiento/medida.py`, línea 15 (confianza: high). The window mean takes every logged row with 30 ≤ M < 34.2 (lines 15-16). A run that is killed rather than stopped with Ctrl+C (train.py:521-523 only catches KeyboardInterrupt) resumes from the last checkpoint, written every 20 iterations (train.py:563-564), and logs the lost iterations a second time into the append-only metrics.jsonl (train.py:515, 557). entrenamiento/experimento-721m/metrics.jsonl holds iterations 2461-2463 twice. **Consecuencia:** For a rival cut between 28.9 and 34.2 M decisions the measure averages two trajectories and counts the later, higher points twice (my estimate: +0.2 to +0.5 bb), silently. The upper edge is also fragile: the fourth sample (iteration 130) lands at 34.14-34.15 M, 0.15 % under 34.2; one point fewer would read 0.5-1 bb lower.

- `entrenamiento/experimento-2.sh`, línea 22 (confianza: medium). Each arm is measured through `$run/checkpoint.pt`, whose `average` is a moving average of weights over about 62 iterations (train.py:109, 439-445). docs/continuar.md:135-136 then compares that reading with the start, promedio, which is a distilled average of 23 snapshots spanning 230 M decisions. **Consecuencia:** The pass rule compares a last iterate with a strategy average. On the only pair measured that gap is 19.2 against 11.4, so both arms are likely to be rejected whatever the brake does, and experiment 3 would not run.

- `training/pokerlab_training/selfplay/train.py`, línea 182 (confianza: medium). On every resume the trainer builds a new simulator with seed + iteration (lines 182-195). A new simulator starts each table's first tournament from a random mid-tournament position with probability 0.85 instead of the configured 0.25 (crates/poker-sim/src/sim.rs:899-911), and `gain` counts those hands like any others (sim.rs:642-653). **Consecuencia:** A rival resumed shortly before or inside the 30-34.2 M window is measured on a different mix of situations than one that ran through. rival.sh and experimento-2.sh are meant to be cut and repeated, so this varies by candidate. Size not measured; my guess is under 0.5 bb.

- `training/pokerlab_training/selfplay/river_rule.py`, línea 74 (confianza: medium). `with_rule` forbids FOLD after `Policy.forward` has already removed every action rarer than `minimum_probability` (network.py:87-89). Where fold was the only action left, all ten logits are equal and the sampler picks uniformly among all ten, legal or not. Traced in the code, not run. **Consecuencia:** `--target-minimum-probability` together with `--target-river-rule` (train.py:225-230), or a published bot with both, would raise at random in exactly the rule's spots, or stop the run with 'the policy chose an illegal action' (train.py:540-541). Not triggered today: the manifest has minimum_probability 0.0.

## Equilibrio y búsqueda

### 1. Before experiment 2, measure the pre-drift half of the run that already exists

**Qué.** Version 1's own log has two regimes. Snapshots 001000 to 001440 fold to bets 0.37-0.40 and bet 0.33-0.37 of the time, exactly the 'good sign' experiment 2 waits for; from about 390 M decisions on it is 0.42-0.46 and 0.27-0.33. Measure snapshot 001200 with rival.sh (the bot's checkpoint with that snapshot as `average`), then distil 001000 to 001440 alone and measure that average.

**Por qué.** It tells in 30 to 90 minutes, with no training, whether the cooling of the schedule is what made the bot exploitable. If the old snapshot is clearly better, the pre-drift average is the candidate for version 2 and the start of experiment 2, because `promedio` is half over-folding versions. If it is not, averaging itself is what helped, and those frequencies are a sign of nothing.

**En qué se apoya.** entrenamiento/bot/metrics.jsonl, means over 50 iterations of fold_to_bet / bet_share among copies: iterations 1001-1450 (entropy weight 0.0103 to 0.0064) 0.367-0.400 / 0.335-0.365; iterations 1451-1900 (0.0064 to 0.0040) 0.424-0.459 / 0.275-0.332. docs/continuar.md:137-138 gives fold_to_bet < 0.40 and bet_share > 0.34 as the good sign. entrenamiento/bot/snapshots holds 001000 to 001880: 12 of the 23 versions in `promedio` are pre-drift, 11 are not. training/pokerlab_training/selfplay/train.py:220-224 is what `--against` reads (`critic`, `average`), so a snapshot needs the bot's checkpoint around it. Warming up did not undo the drift: entrenamiento/experimento-721m/metrics.jsonl stays at 0.40-0.44 while its entropy weight is 0.0094 to 0.0077.

**Efecto esperado.** Main measure: if the drift is the cause, a candidate below 11.4 for about an hour of machine time; I give that roughly 40 %. Otherwise no gain, but it removes a false indicator from experiment 2 and says that the variety of the averaged versions is the lever.

**Costo.** 0.5 h for the snapshot; 1 h more for the 12-version average (distil 25 min, rival 30 min). About 6 lines of Python to write the checkpoint; nothing in the trainer changes.

**Riesgo.** One seed against a noise that is not known yet: read it against the same-seed number of version 1. Frequencies among copies need not track what a rival can win.

**Cómo comprobarlo.** s = torch.load('entrenamiento/bot/checkpoint.pt', weights_only=True); s['average'] = s['policy'] = torch.load('entrenamiento/bot/snapshots/001200.pt', weights_only=True); torch.save(s, '<new folder>/checkpoint.pt'). Then `bash entrenamiento/rival.sh <new folder>/checkpoint.pt <rival folder> <seed of the version-1 run being measured now>`. Then `python -m pokerlab_training.selfplay.distill entrenamiento/bot/checkpoint.pt <the 12 files 001000.pt to 001440.pt> --output <folder>` and rival.sh on its checkpoint.pt.

### 2. Experiments 2 and 3: judge the time-average at a constant temperature; skip `iman` as written or freeze its anchor

**Qué.** Experiment 2: for each arm measure the distilled average of its ~19 new snapshots (also once with `--target-minimum-probability 0.03`), not `checkpoint.pt`. Skip `iman`; if a magnet arm is wanted, pull toward a frozen copy of the policy that is replaced every ~50 M decisions. Experiment 3: keep the entropy that won (lower only the learning rate, if anything; do not cool to 0.006) and average every snapshot of the constant stretch, not the last 15.

**Por qué.** Policy-gradient self-play orbits around its equilibrium; only its time-average approaches it (proved for two players, and it is what worked here: 19.2 to 11.4). `checkpoint.pt` averages just 16 M decisions. `--magnet` pulls toward that same moving average: at rest the term vanishes, so its fixed points are those of `azar` and it only adds inertia. Convergence results for magnetic mirror descent and R-NaD assume an anchor that stands still while the policy settles.

**En qué se apoya.** entrenamiento/experimento-2.sh:22 measures `$run/checkpoint.pt`; its `average` (training/pokerlab_training/selfplay/train.py:220-224) is the weight average of :439-445: decay 0.9995 (:109) at 32 updates per iteration (:90-92, :408) = 62 iterations = 16 M decisions. Magnet: :389-393, :406, :430-433, a KL to `self.average` with weight 0.1 (experimento-2.sh:26) beside entropy 0.02. With the anchor held the policy is anchor^0.83 x exp(advantage/0.12), so where the game gives no gradient it relaxes with a time constant of about 6 x 62 iterations = 100 M decisions, half the arm; the first fallback of docs/continuar.md:139-140 (magnet 0.3, entropy 0.014) gives about 370 M and would mostly hand back its starting point. Entropy: a fixed entropy term is the right kind of regulariser; 0.02 is in units of advantages scaled to unit RMS per street and pot size (train.py:348-368), a mild temperature. Version 1 was in the healthy regime at weights from about 0.024 down to 0.0065, and 0.01 from the cold bot was not enough (entrenamiento/experimento-721m/metrics.jsonl), so I would not go below 0.02 in experiment 2. Re-cooling: experimento-721m/run.json and its log (learning rate 2e-4 to 4e-5, entropy 0.01 to 0.004 by iteration 2598) end at fold_to_bet 0.44 and measured 25.3; continuar.md:156 cools to 0.006, and version 1's drift began at weight 0.0064. Why it circles: KL per iteration is 0.001-0.003 for most of the run and 0.0008 at the end, against target_kl 0.02 (train.py:103): the schedule froze the policy, it did not converge.

**Efecto esperado.** Mainly it prevents a false negative: a last iterate at a constant rate is noisier than `promedio` even if its regime is better. If the warm regime is better, its average should measure a few bb/100 under 11.4; I give that about even odds. Skipping `iman` saves about 2.5 h. A frozen anchor is the variant with theory behind it; its effect is unknown.

**Costo.** No code for the averages: +55 min per arm (distil 25, rival 30). Frozen anchor: about 20 lines in train.py (a second frozen Policy, refreshed and saved in the checkpoint) and the 200 M decisions `iman` would have used. Experiment 3 costs what was planned; add `--snapshot-limit 120` so that no snapshot of the stretch is thinned (train.py:289-292).

**Riesgo.** A warm policy pays for its randomness. Pruning rare actions when measuring and in the manifest (training/pokerlab_training/selfplay/network.py:87-89) is the usual cure, but pruning an average can also hurt, so measure both. A frozen anchor keeps its own leaks wherever the game gives no gradient.

**Cómo comprobarlo.** `python -m pokerlab_training.selfplay.distill <run>/checkpoint.pt $(ls <run>/snapshots/*.pt | tail -19) --output <run>-promedio`, then `bash entrenamiento/rival.sh <run>-promedio/checkpoint.pt <folder>`, and once more with `2 3.78e7 --target-minimum-probability 0.03` after the folder. Compare with the measure of the arm's last checkpoint.

### 3. Make the main measure cheaper and learn its noise before using thresholds of 2

**Qué.** For runs that collect rows, end a tournament as soon as no learner seat is alive (sim.rs:390). Read every candidate with the same seeds as its reference: today 19.2 and 25.3 come from seed 20261224, 11.4 and 12.3 from seed 2. For a finalist, let one rival run to about 150 M decisions to see where its curve bends.

**Por qué.** Every decision in the plan is a difference of this number. All four saved rival curves still rise 0.5-1.0 bb/100 per million decisions inside the window, so it reads how fast a rival learns, from four points (9.2, 10.5, 13.8, 11.9 for `promedio`). A leak that is slow to learn is not seen, and a structural change such as the rule can move the rival to another leak of the same size, as 12.3 against 11.4 suggests.

**En qué se apoya.** crates/poker-sim/src/sim.rs:390-395: a table goes on while any seat with a code >= 0 is alive, and the five targets of `--against` (training/pokerlab_training/selfplay/train.py:147-148) have code 1; sim.rs:345-353 can deal a random start with no learner. Play is 68-70 % of the wall-clock (play_seconds, learn_seconds in entrenamiento/rival-1/metrics.jsonl and the other three rivals). Window: entrenamiento/medida.py:15-16. Seeds: entrenamiento/rival-1/run.json and rival-2/run.json (20261224), rival-promedio/run.json and rival-promedio-regla/run.json (2). Rising curves: rival-1 reads 18.2, 19.0, 19.7, 19.9 in the window and 22.9 at 36.8 M; rival-promedio 14.7 at 36.8 M. Another leak: the rival of promedio-regla ends jamming 2.2 % of hands and folding to 32 % of bets, the rival of promedio 7.2 % and 23 %.

**Efecto esperado.** None on strength directly. Each measurement about 15-25 % shorter with the same distribution of learner decisions (my estimate, not measured: a quarter to a third of the simulated decisions have no learner at the table), which pays for a second seed per candidate. The seed-to-seed spread decides whether 'at least 2 lower' (docs/continuar.md:135) can be read from one run at all.

**Costo.** About 15 lines of Rust and a rebuild; one 25-minute rival of version 1 to confirm the number does not move beyond noise. The long rival: about 2 h per finalist, only before publishing.

**Riesgo.** The early stop must stay off for `distill`, where all six seats are different networks (training/pokerlab_training/selfplay/distill.py:79-86), and seats still alive at the stop must not be tallied as finished (sim.rs:700-712).

**Cómo comprobarlo.** Run `bash entrenamiento/rival.sh entrenamiento/bot/checkpoint.pt <folder> 2` before and after the change: the same value within the seed spread, and fewer play_seconds per million decisions in metrics.jsonl.

### 4. If rivals are added to training, give them a controlled dose and publish the average

**Qué.** Run this only after the averaged `azar` result. Each round: train a rival of the current average (that is the measurement); give every saved rival its own network slot and its own lineup `(rival, me, me, me, me, me)`, 25-30 % of tables in all, taken from `self`, with more weight for rivals that still win; train 60-100 M decisions; distil the average of all rounds' snapshots. Publish the average.

**Por qué.** The measure is the gain of a best response, and this descends it directly on whatever the rival found, not only the river: exploitability descent with the rivals as a growing population and the average as the output. The earlier attempt cannot count against it: about 3 % of seats, one generation, the last iterate measured, and learning rate and entropy warmed up and cooled again in the same run.

**En qué se apoya.** docs/continuar.md:139-143 (the fallback as written) and :68-70. training/pokerlab_training/selfplay/train.py:60 gives three slots; :151 seats three different snapshots with three learners; :294-305 fills each slot half from the last five files and half from all. The simulator already allows more: 32 network codes (crates/poker-sim/src/sim.rs:201-203), any number of lineups with weights changed in flight (training/pokerlab_training/selfplay/simulator.py:260-271), gain per code and lineup (simulator.py:327-328, train.py:485-500). The confound: entrenamiento/experimento-721m/run.json has learning_rate 0.01798, entropy 0.1295 and schedule_rows 683144260, which is 2e-4 and 0.01 at 503 M decisions.

**Efecto esperado.** Uncertain. If it behaves as adversarial training usually does, the measure falls round by round against rivals of this recipe; I would not expect more than a third off in three rounds. A 2025 comparison (Rudolph et al., 'Reevaluating policy gradient methods for imperfect-information games') found fictitious-play, double-oracle and CFR-based deep methods no better than tuned entropy-regularised policy gradients, so this complements the averaged self-play; it does not replace it.

**Costo.** About 2.5 h per round (rival 0.5 h, training 1-1.5 h, distil 25 min); 60-80 lines in train.py. Three rounds before judging.

**Riesgo.** The bot can learn to recognise a rival by its `rival_read` statistics (crates/poker-policy/src/features.rs:672-679) instead of closing the leak, as 721m probably did. Keeping every generation and measuring with a new rival each round is the guard. It is tuned to rivals of one recipe, which is also the recipe of the measure.

**Cómo comprobarlo.** The round's own rival.sh number on the distilled average, and every rival of earlier rounds with `python -m pokerlab_training.selfplay.evaluate <rival snapshot> --groups rivals --rival nuevo=<average>/checkpoint.pt --tournaments 40000`: none of them may win again.

### 5. Make the river rule follow the bot's own range in each line

**Qué.** Only if the rival of the hard-coded rule still earns from big river bets. Fit a small network on the average's own play, with forced big bets as in `distill --river-bets`: public inputs (hole-card columns zeroed) to quantiles of the caller's own river strength. The rule then forbids folding the top pot/(pot+bet) of that range, instead of any hand that beats a fixed share of all hands.

**Por qué.** Calling with the top pot/(pot+bet) of one's actual range is what leaves a bluff with no profit whatever the bettor holds; it is the equilibrium answer of the polarised river game. `ENOUGH` applies the pooled version to every line, so it under-defends where the bot's range is capped and over-calls where it is strong, and a new rival can pick those lines. It costs one small forward pass, so it fits inside rival.sh and the browser.

**En qué se apoya.** training/pokerlab_training/selfplay/river_rule.py:23-28 (one table for all lines, 'from the river hands of the bot's average') and :56-61 (compares `strength[0]` with it); crates/poker-policy/src/strength.rs:10 (`strength[0]` is the share against a uniformly random hand, not against a range); training/pokerlab_training/selfplay/distill.py:119-128 (forced bets do not depend on the bettor's hand, so the caller's range at that node is unbiased); crates/poker-policy/src/features.rs:706-835 (only the inputs of `write_cards` depend on the hole cards); training/pokerlab_training/selfplay/train.py:228-230 (a rule wrapped around the target is already measurable).

**Efecto esperado.** On rivals that live on river bets: closes what the pooled rule leaves in capped lines. On the main measure: unknown, possibly nothing, since the rival of promedio-regla found another leak of the same size. Decide with the measurement that is running now.

**Costo.** About 150-200 lines of Python, 25 min to fit, 30 min per measurement. In the app: a second small ONNX file and a few lines beside the rule.

**Riesgo.** The quantile model must be fitted again for every new network. A rival that bets big only for value is paid more than at equilibrium; that loss is bounded by how often it holds such a hand.

**Cómo comprobarlo.** `bash entrenamiento/rival.sh <bot>/checkpoint.pt <folder> 2 3.78e7 --target-river-rule` with the new rule behind that flag, against the same run with the pooled rule; and training/tools/river_answers.py with the rule applied to the answering seats, read by bet size.

### 6. Do not build experiment 4 as written; the useful search is a heads-up river solve used as a teacher

**Qué.** Keep its first step (the same public hand with other hole cards, which gives inputs for all 1,326 holdings). Use it offline: sample heads-up rivers from the average's play, get both ranges by Bayes over the policy's earlier decisions, solve the river with CFR on the ten-action tree with prize-equity payoffs, and distil the solved answers of every holding at every node into the network.

**Por qué.** Rollouts against the network's own model compute a best response to the bot: the searcher learns to make the big river bluffs, not to stop paying them, and its two tests cost weeks at one second per decision. A solve returns a balanced strategy for the whole range and answers to bets nobody makes: dense counterfactual targets exactly where on-policy learning has almost no samples.

**En qué se apoya.** docs/continuar.md:172-184 (design and tests; :175 one second per decision) and :79-80 (one improvement step on critic values did not beat the bot). A rival run makes the five targets decide about 2 x 10^8 times (entrenamiento/rival.sh:11-12, training/pokerlab_training/selfplay/train.py:147-148), and 40,000 tournaments of one searching seat are 1-2 million searched decisions, so neither test of :183-184 is affordable. train.py:325-326 (learning only from sampled actions); training/pokerlab_training/selfplay/distill.py:10-12 (versions hardly ever bet several pots). Feasible: crates/poker-engine/src/engine.rs:152-153 (`Tournament` is `Clone`), crates/poker-policy/src/features.rs:706-835 (only `write_cards` depends on the hole cards), crates/poker-policy/src/icm.rs:65-77 (payoffs).

**Efecto esperado.** Large on river-based rivals (the hard-coded rule already turns +14.7 % into -12.7 %), and it balances the bot's own river bets too, which no rule does. On the main measure unknown: if the rule measurement running now shows no drop, river work will not move it and this should wait.

**Costo.** The largest item: roughly 800-1,200 new lines (Rust: inputs for other hole cards and a river CFR; Python: ranges, teacher data, a distillation option). About 2-3 h of machine per teacher set, then 1 h to distil and measure.

**Riesgo.** With prize equity the two-player river is not zero-sum, so CFR has no guarantee there. Ranges assumed from the bot's own policy are wrong against a rival that takes other lines: mix every range with a few percent of uniform. Sharp river thresholds distilled poorly once (the rule: 47 % of those hands still folded).

**Cómo comprobarlo.** training/tools/river_answers.py on the saved rivals (folds by bet size and by hand band), then rival.sh on the student. Never a searching bot inside the measure.

### Problemas que vio en el código

- `crates/poker-sim/src/sim.rs`, línea 390 (confianza: high). A table plays on while any network seat is alive (`codes[seat] >= 0`), not while a learner is. In `--against` runs the five targets are network seats (train.py:147-148), so they finish every tournament among themselves after the learner is out; `reset` (line 348) can also deal a random start with no learner. The same holds for the `past` lineup. **Consecuencia:** No bias, but wasted time in every main-measure run: by my estimate (not measured) a quarter to a third of the simulated decisions produce no training row, and play is 68-70 % of the wall-clock of the saved rival runs. Ending the tournament when no learner is left, only when rows are collected, keeps the distribution of learner decisions.

- `training/pokerlab_training/selfplay/train.py`, línea 302 (confianza: high). Opponent slots are filled by position in the sorted list of snapshots/ (half from the last five, half from all), and line 291 deletes a random older file once there are more than 60. docs/continuar.md:139-143 plans to drop rivals into that folder, but rival snapshots are named by their own iteration (000144.pt, entrenamiento/guardar.sh:30): they sort first, are never among the recent five, collide with each other and can be deleted. **Consecuencia:** The planned 'real dose' would again be about 1 % of seats (4 rivals among 46 files at 40 % of tables), or, if renamed to sort last, about 9 % that falls back to 1 % after five new snapshots. Rivals need their own slots and lineups.

- `training/pokerlab_training/selfplay/distill.py`, línea 96 (confianza: medium). All tables share the same six versions for 8 blocks (2.1 M decisions), then all six are redrawn. In a 60 M run each of 23 versions is seated 7.6 times on average with a spread of 2.7, so versions are not 'counted alike' (line 176), and the student follows a target that changes 29 times while its learning rate falls (line 135). **Consecuencia:** The average is a lumpy mixture, tilted by the draw and by when each version was seated; the logged `distance` is to the six seated versions, not to the average. It gets worse with more versions. One lineup per table over up to 32 network codes (crates/poker-sim/src/sim.rs:201-203) would make every minibatch the true mixture. The size of the effect on the measure is not known.

## Estrategia de póker

### 1. Replace the river rule's absolute thresholds with a floor on folding measured in the bot's own range, on every street

**Qué.** Train a small range head: public inputs only (the 362 non-card values plus 58 board values) -> histogram of the bot's own strength[0], on self-play rows with practice bets on every street. At decision time forbid folding when the hand's percentile in that range is at least 1 - k/(1+bet/pot): k=1 on the river, 0.8 turn, 0.7 flop, per-defender share multiway, scaled down by rival_risk_premium. First cut without a net: split ENOUGH by the bot's own line.

**Por qué.** ENOUGH is an absolute share of all hands, fitted on the bot's average river range. Where its own line is capped (checked streets) few of its hands reach the threshold, so a pure bluff still wins there; and the rule is silent on the turn, below 0.95 pot and multiway. A floor on the share of its own range that continues leaves no public spot where a zero-equity bet profits, so the rival cannot move the same bluff elsewhere.

**En qué se apoya.** training/pokerlab_training/selfplay/river_rule.py:23-28 (thresholds are shares of all hands, 'from the river hands of the bot's average'), :34-35 (river, exactly one live opponent: index 0 of the one-hot at crates/poker-policy/src/features.rs:416), :50 (bets of 0.95 pot or more only), :56-61 (reads pot_odds[0] and strength[0], nothing else). features.rs:683 (hole cards enter only through write_cards, so the 362 inputs before it are public), :745-761 (board part of the card block), :477-482 (the bot's own check/call/raise flags per street, for the first cut), :655-671 (rival_risk_premium). Saved logs, mean of the 30-34.2 M window: the rival of promedio-regla goes all-in in 0.028 of hands and bets 0.28 of its postflop actions, the rival of promedio 0.062 and 0.36, yet they win 12.3 and 11.4, the first raising before the flop 0.279 against 0.246 (entrenamiento/rival-promedio-regla/metrics.jsonl, entrenamiento/rival-promedio/metrics.jsonl): the profit moved, the total did not (or the taught net got weaker elsewhere; one seed each). v1 folds to 0.45 of the bets it faces among copies (entrenamiento/bot/metrics.jsonl lines 1800-1900); its four rivals fold to 0.24-0.33 of the bot's bets and enter 0.38-0.44 of hands against the bot's 0.30. That capped lines escape the rule is my inference from the thresholds, not a measurement.

**Efecto esperado.** Saved rivals: about what the river rule does today (+19.5 % to +1.4 %; +14.7 % to -12.7 %), plus the capped lines. Main measure: my prediction for the hard-coded river rule now being measured is 8-12, close to promedio's 11.4, because of the re-routing above; the floor should take a further 2-4 bb/100 off whatever that number is. Low-to-medium confidence: if the new rival's profit is mostly made before the flop, the gain is near zero.

**Costo.** First cut: about 30 lines (river_rule.py and river_answers.py), minutes of tools and one rival.sh (35 min). Range head: about 200 lines of Python reusing the play loop of distill.py, 25 min to train on 60 M rows, 35 min per rival.sh; some 2.5 machine hours in all. For the app: one more small output or a second ONNX file of about 0.5 MB, and about 30 lines where the bot masks the fold.

**Riesgo.** It pays off a rival who bets big only for value; that loss is bounded by how often the rival holds such hands, and rival.sh prices it. Minimum defence overstates the right answer where the bettor's range is far stronger or bluffs keep equity (hence k<1 before the river; the values are starting points) and near the bubble (hence the premium). Multiway the share per defender is 1 - (b/(1+b))^(1/n). The rest of the net was learned without the floor: once it is fixed, run self-play with it on for every seat.

**Cómo comprobarlo.** 0) No code, two minutes each when the cores are free: bot_habits.py and river_answers.py with rival=<new rival> --others bot=<target>; the bot's 'against a bet' rows where folds exceed what a bluff needs set the scope. bot_habits.py counts only the first level with six players (training/tools/bot_habits.py:123); let it count later levels too, since the extra preflop raising may be paid there. 1) Let the answers table of river_answers.py run with the rule on (today --rule returns before it, training/tools/river_answers.py:157-177, and the table path uses plain others, 179-188) and split it by whether the bot checked the turn: if bets of 1.3 pots or more still earn above zero in checked lines, the inference holds. 2) On held-out rows the percentile of the hand actually held must be uniform. 3) A --target-floor flag beside --target-river-rule (training/pokerlab_training/selfplay/train.py:125-126, 228-230), then rival.sh with seed 2 against 11.4 and against the hard-coded rule's number. 4) evaluate among five plain copies: within the noise of the rule's -2.1 % +/-3.8.

### 2. Polar big-bet drill for the opponent seats of self-play, as the second arm of experiment 2 in place of `iman`

**Qué.** Wrap the snapshot seats the way with_rule wraps the target (train.py:227-230): slots two and three sometimes replace their action by a legal pot, 1.5-pot, 2-pot or all-in bet or raise on flop, turn and river, with strong hands (strength[0] >= 0.85) and, a little more often than balance asks, with weak ones (<= 0.35); slot one never does. Move 0.24 of the tables from `self` to `past`. Run 200 M decisions at fixed entropy 0.02.

**Por qué.** Among copies big river bets are rare (0.1 % of decisions for 2.5 pots or more) and under-bluffed: calling with its best hands wins 43 % and needs 40 %, so the net never learns to; scripted styles never bet past about 1.6 pots. When network ranges fire balanced big bets often, folding the top of its range costs prize equity in the learner's own returns on every street, and keeping strong hands among its checks starts to pay.

**En qué se apoya.** docs/continuar.md:81-88 (no gradient among copies; 0.1 % of decisions; after 60 M decisions of imitation with weight 10 the net still folds 47 %), :153-155 (the lineup shift is already the guide's fallback). crates/poker-policy/src/styles.rs:159 and :271-277 (scripted bet 0.33-1.25 pot times 0.75-1.3; all-in only when the stack is under 0.9 pot). training/pokerlab_training/selfplay/train.py:149-161 (56 % all-learner tables; snapshots hold 8 % of seats), :60 and :227-230 (three snapshot slots, plain callables, already wrapped once for the rule), :313-332 (collect needs no change). training/pokerlab_training/selfplay/distill.py:35-37 and :119-128 (practice bets exist only in distillation, on the river, heads-up). crates/poker-policy/src/memory.rs:120-122 (bet share, fold-to-bet and all-in rate are read per opponent, so different drill rates per slot are visible to the learner). entrenamiento/experimento-2.sh:25-26 (the two arms; `iman` is `azar` plus the magnet).

**Efecto esperado.** With no rule in the code, folds with hands beating 80-90 % against river bets of a pot or more should fall from 82 % to under 40 %, and likewise on the turn. Main measure: 2-5 bb/100 below the `azar` arm from the same start; medium-low confidence, since imitation only reached 47 % and the rival may re-route before the flop. It is the directed form of what entropy 0.02 does by noise, without leaving noise in every other decision.

**Costo.** About 40 lines of Python (a wrapper module like river_rule.py, one flag, two lineup weights); no Rust. 200 M decisions is about 2.5 h plus 35 min of rival.sh: the slot the plan gives to `iman`, so no extra machine time.

**Riesgo.** Too many bluffs in the drill and the net becomes a calling station against big bets (bounded, and rival.sh shows it); too frequent and the whole strategy bends toward trapping: start with drilled bets on at most 10 % of the drilled seats' postflop decisions. Fewer pure self-play rows per hour.

**Cómo comprobarlo.** 1) The drill itself: river_answers.py with the wrapped snapshot as bettor must show 'weak hands, %' of 35-45 from 0.9 pots up (training/tools/river_answers.py:106) and 'a call earns' near zero in the 60-80 rows. 2) river_answers.py rival=entrenamiento/rival-1/snapshots/000144.pt --others bot=<run>/checkpoint.pt: folds in the 80-90 row against 82 % today, and 'a bluff earns' in the big-size rows. 3) bot_habits.py bot=<run>: folds against bets no higher than what a bluff needs on flop and turn. 4) rival.sh on both arms, raw and pruned (next proposal).

### 3. Re-plan the queue: two 35-minute measurements first; cut `iman`, the 0.006 stage and search as specified

**Qué.** Before experiment 2: (1) rival.sh on v1's snapshot 001000 (entropy weight 0.0103), wrapped as a checkpoint; (2) rival.sh on promedio with --target-minimum-probability 0.03. Then judge every hot-trained net both raw and pruned, and publish with the pruning in the manifest. Cut: the `iman` arm; the last stage of experiment 3 (entropy 0.006); experiment 4 as specified. Spend nothing now on push/fold, bubble or heads-up.

**Por qué.** v1's log has fold_to_bet 0.37 and bet_share 0.37 at entropy weight 0.02 and 0.45/0.29 at 0.004: the guide's midway sign is produced by entropy alone and proves nothing. Measuring one hotter snapshot tells whether promedio's 11.4 comes from heat or from averaging, which decides how experiment 3 should end. A net trained at 0.02 plays noise the rival is paid for; pruning removes it. A magnet toward an average that has the leak slows the learning `azar` is for.

**En qué se apoya.** entrenamiento/bot/metrics.jsonl, means over lines 300-420 (entropy weight 0.022-0.019): bet_share 0.370, fold_to_bet 0.366; lines 950-1050 (0.011-0.010): 0.350 / 0.399; lines 1500-1600 (0.0061-0.0054): 0.316 / 0.431; lines 1800-1900 (0.0044-0.0040): 0.294 / 0.448; policy entropy 0.68 nats at line 360 against 0.26 at line 1900. docs/continuar.md:150-151 (the sign), :169 (stage three at 0.006; with a snapshot every 40 iterations, training/pokerlab_training/selfplay/train.py:114, 5 or 6 of the 15 distilled snapshots come from it), :84-87 and :109-111 (promedio, an average of snapshots made at weights 0.010-0.004, keeps the river leak at 80 %, so heat down to 0.01 did not prevent it; only 0.02 is untested). train.py:123 and :225-226 (a target can be measured pruned today), training/pokerlab_training/selfplay/network.py:87-89, models/sng6_selfplay_v1.manifest.json line 10 (0.0 today). train.py:389-393 and :429-433 with entrenamiento/experimento-2.sh:26 (the magnet pulls toward the run's own average at five times the entropy weight). Experiment 4, continuar.md:193-194: a rival's cards are drawn by what the net itself would have bet, which at a 2.5-pot river bet is almost only value, so search would fold more, not less; it needs a uniform share of about a quarter in those weights, and proposal 1 covers the same spots at no cost per decision. continuar.md:94-95: 88-91 % of the rival's profit is made with 25 blinds or more; the reward is the hand's own prize-equity change with no look-ahead (train.py:63-82), so short-stack play ignores the blinds about to arrive, a real but small error. Also: 19.2 and 11.4 come from different rival seeds (20261224 in entrenamiento/rival-1/run.json, 2 in entrenamiento/rival-promedio/run.json).

**Efecto esperado.** No direct effect on the bot; it decides where about 15 machine hours go and prevents two wrong readings. If snapshot 001000 measures like promedio (11-13), heat protects and experiment 3 must not cool to 0.006; if it measures like v1 (about 19), averaging did the work and the final distillation is the part of experiment 3 that matters. Pruning: I expect 0-2 bb/100 on promedio and more on a net trained at 0.02. Medium confidence that `iman` adds nothing that `azar` plus distillation does not.

**Costo.** Two rival.sh runs of 35 min. Five lines to save the bot's checkpoint with snapshot 001000 as its 'average', because --against reads the 'average' and 'critic' keys (train.py:222-224). The rest is deleting planned work: about 2.5 h (`iman`) and 1-2 h (stage three).

**Riesgo.** Snapshot 001000 is also younger (265 M decisions), so a bad number could be youth, not heat; that v1 beats its own 403 M version by only +0.5 % +/-3.0 limits that worry. Pruning at 0.03 can delete rare calls or bluffs that were doing a job, which is why it is measured and not assumed.

**Cómo comprobarlo.** bash entrenamiento/rival.sh <wrapped 001000> <new folder> 2, and bash entrenamiento/rival.sh entrenamiento/promedio/checkpoint.pt <new folder> 2 3.78e7 --target-minimum-probability 0.03, read with medida.py against 19.2 and 11.4. One run's window is four tallies on a rising curve (9.2, 10.5, 13.8, 11.9 for rival-promedio; entrenamiento/medida.py:16), so the plan's threshold of 2 (continuar.md:148) is inside the noise: require 4, or two seeds. Before distilling experiment 3, run river_answers.py on the last snapshot of each stage. After any restart skip the first three tallies of entered/raised/jammed (see code problems).

### 4. Bet sizes: audit the bot's own for tells and pool them; check the sizes a person would bet

**Qué.** (a) Read 'weak hands, %' per size in river_answers.py bot=<target> (river, six copies). If the big sizes are far from the balanced share, add a decision-time wrapper that pools 33/50, 75/100 and 150/200 into one size each (sum the probabilities), and measure it. (b) Make the 0.8-1.3 nudge of sim.rs:585 an option; train opponents and run evaluate with 0.3-2.0.

**Por qué.** Eight raise sizes with no search means eight ranges to balance at every node, and PPO balances a size only if opponents punish it. Pooling sizes hides what the rival conditions on and costs little: solver strategies with one or two sizes lose very little. Separately, the rival that defines the measure never leaves the ten actions and trained opponents only nudge them by 0.8-1.3, while a person at the table can type any amount.

**En qué se apoya.** crates/poker-policy/src/features.rs:37-48 (ten actions, eight of them raises); crates/poker-engine/src/engine.rs:1356-1363 (33/50/75/100/150/200 % of the pot after calling: six open sizes from 2 to 6 blinds). training/tools/river_answers.py:106 (the share of weak hands per size is already printed; no tool shows hand strength by size before the river). training/pokerlab_training/selfplay/train.py:128-133 (measuring a target switches odd sizes off); crates/poker-sim/src/sim.rs:580-585 (only non-learner seats, 0.8-1.3 of the added chips: nothing between a minimum bet and about a quarter pot, and no bet above about 2.6 pots short of all-in, is ever seen); crates/poker-engine/src/types.rs:111 (people can bet a custom amount). That a tell exists is a suspicion, not a measurement.

**Efecto esperado.** Unknown until the one-minute audit. If a tell shows, pooling could be worth 0-3 bb/100 on the main measure (the rival sees exact sizes, so the measure prices tells) and more against people, who spot size tells quickly. Part (b) cannot move the main measure by construction; its value is knowing whether a friend can win with bets the bot has never seen.

**Costo.** (a) One minute of river_answers.py; if needed about 25 lines for the wrapper and its flag, plus 35 min of rival.sh. (b) About 15 lines of Rust and binding, a rebuild, and one evaluate run of some 10 minutes; retraining only if that run shows a loss.

**Riesgo.** Pooling removes sizes the net uses for a reason (small bets on dry boards): the pooled bot must not lose more than 2 % per tournament to five unpooled copies. The weak-hand share is a tell only for polar sizes (about a pot and up); small bets are merged ranges.

**Cómo comprobarlo.** python training/tools/river_answers.py bot=<target>: in the rows from 0.9 pots up compare 'weak hands, %' with 33-40, which is bet/(pot + 2 x bet); more than 10 points off is a tell. Then rival.sh with a --target-pool-sizes flag against the same target unpooled, same seed. For (b): evaluate one bot among five copies with odd_sizes 0 and with odd_sizes 1 at the wide range (training/pokerlab_training/selfplay/evaluate.py:97-107); a drop beyond the margin means human sizes need training.

### 5. Inputs v3, last: nut rank, blockers, paired boards, runout and earlier bet sizes

**Qué.** Add 45 inputs, river and turn first (no table rebuild): opponent combos that beat the hand, on a log scale; share of the board's best 30 combos blocked by the hole cards; pair relation, kicker and hole cards used on paired boards; the street where the flush and the board pair arrived, and whether a straight is possible; largest flop and turn bet as pot fractions; the range percentile of proposal 1. Warm-start with zero first-layer columns.

**Por qué.** It separates hands the net now sees as one. Strength is a share against uniform or preflop-class ranges in steps of 1/255 with one bin for the top 10 %: the nuts and a hand losing to eight combos sit two steps apart, where 75-blind stack-offs are decided. Only the nut-flush blocker is flagged; others move the number under 1 %. On paired boards (49 % of rivers) its own pair reads as two pair with no relation.

**En qué se apoya.** crates/poker-policy/src/strength.rs:8-14 (the twelve numbers), :35-44 (eight preflop classes), :46-47 (one 90 % threshold), :188 (rounding to 1/255, about four of 990 river combos). crates/poker-policy/src/features.rs:222 and :731 (bins 0.1 wide), :753-766 (turn and river ranks without suits; only the count of the main suit, at the current street), :775-793 (pair_kind and pair_kicker only when the seven-card hand is one pair or high card), :808-818 (nut_flush_card, the one blocker flag), :466-482 and :646-654 (earlier streets are flags, no sizes). training/pokerlab_training/selfplay/river_rule.py:56-61: the rule that removes the saved rivals' edge reads only pot_odds and strength[0], both already inputs, so the measured over-fold is a frequency error, not missing information.

**Efecto esperado.** Small on the main measure: 0 to -2 bb/100, and I would not promise that. The gain is in hands a person finds over time: paying off or folding the second nuts, bluffing without blockers, misreading paired boards. So: yes, strength hides blockers, the top of the range, texture history and range position; no, that is not why it over-folds. Do it after proposals 1-3, in the same layout change that the range percentile needs.

**Costo.** About 150 lines of Rust in features.rs with tests and a new layout name, about 30 lines to widen the first layer with zero columns (old snapshots are widened the same way), then 100-200 M decisions of self-play (1.5-2.5 h) and the usual rival.sh. The river numbers come from the pass that already computes strength; the blocker count is one more ranking of at most 1,081 holdings per river decision. The 290 MB flop/turn table stays as it is.

**Riesgo.** The warm start must reproduce the old outputs exactly before any training. The extra ranking slows the simulator (my estimate: under 10 %). More inputs can also just add noise at this training budget, which is why the cheap check comes first.

**Cómo comprobarlo.** Before any Rust: in river_answers.py split the top row of HANDS (0.9-1.01, training/tools/river_answers.py:41) into 0.90-0.95, 0.95-0.98 and 0.98-1.01, add a paired/unpaired split, and run rival-1 against the bot. If folds and 'a call earns' do not differ between the sub-rows, the net is not resolving the top of its range and the inputs are worth adding; if they do, drop this. Afterwards: the warm-started v3 against five copies of its parent with evaluate (40,000 tournaments), then rival.sh.

### Problemas que vio en el código

- `training/pokerlab_training/selfplay/train.py`, línea 493 (confianza: high). entered, raised and jammed are divided by the hands that ended in the interval (train.py:491-495; every hand is counted as it ends, crates/poker-sim/src/sim.rs:650) but are only added when a whole tournament ends (sim.rs:686-693). After every start or resume the two are out of step. **Consecuencia:** The first two tallies after a restart read far too low and the third too high: entrenamiento/bot/metrics.jsonl lines 685, 690, 695 show entered 0.129, 0.144, 0.409 against about 0.30 around them (again at lines 1555-1565, and five times in entrenamiento/experimento-721m/metrics.jsonl). Reading a new run, a stage of experiment 3 or the start of a rival by these columns misleads; bet_share and fold_to_bet are ratios taken at the same moment and stay usable.

- `training/pokerlab_training/selfplay/river_rule.py`, línea 56 (confianza: medium). The rule decides from pot_odds[0] (chips) and strength[0] alone. It ignores the prize-equity price of the same call (call_price, crates/poker-policy/src/features.rs:567-581) and rival_risk_premium (features.rs:655-671), which the input vector already carries. **Consecuencia:** Near the bubble (three players, prizes 390 and 210: crates/poker-engine/src/types.rs:50) it forbids folds that a net trained on prize equity would rightly make against a stack that covers it, and a rival can bet thin value there. Such river spots are rare with short stacks, and the -2.1 % +/-3.8 among copies bounds today's cost, not what a new rival can take.

- `crates/poker-policy/src/features.rs`, línea 775 (confianza: medium). pair_kind and pair_kicker are written only when the seven-card hand is exactly one pair or high card (arms Some(1) and Some(0), otherwise None: lines 775-787; kicker 789-793). On a paired board any pair of the hero's own makes the hand 'two pair', so both stay empty. **Consecuencia:** On 17 % of flops, 32 % of turns and 49 % of rivers, top pair, an overpair and an underpair look the same to these inputs (made_hand = two pair, no relation, kicker 0); only the strength bytes and the raw rank bits separate them. The cost in play is not measured.
