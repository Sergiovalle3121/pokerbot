# Real hands

Are the nine invented people of `people.py` like real ones? This program goes over 21.6 million real
hands, asks those people what they would have done in each situation, compares it with what was done, and
answers the four questions of the plan (`docs/encargo-manos-reales.md`, in Spanish). The questions and their
limits were written before anybody saw the data. They are in `answers.mjs`, and they do not move.

It needs Node 18.3 or more and nothing else. The hands are those of `poker-hand-histories.zip`, version 2 of
*A Dataset of Poker Hand Histories* (zenodo 13997158, 1.9 GB, CC BY 4.0). It is read as it is, without
unpacking it. `formato.md` says how they are written. Before anything else, see that the file is whole: what
`md5sum` says of it has to be `0918a30f97bda0129897b7e0f1ec895a`.

## How to use it

From the root of the repository and with the zip in `work/`, because it is big, what comes out is big too, and git only
ignores `outputs/` and `work/` there. The first time, see whether the hands are read well. It takes a few minutes:

```bash
node training/real_hands/reading.mjs work/poker-hand-histories.zip 3
```

There cannot be any `FALLA`. If there is one, the reader has to be mended: it is `phh.mjs`. This shows, at a site, a hand
that is read well and the first one of each thing that is odd or that is not understood, as they are written:

```bash
node training/real_hands/show.mjs work/poker-hand-histories.zip PS
```

And then, everything:

```bash
node training/real_hands/compare.mjs --zip work/poker-hand-histories.zip --out outputs/real-hands
```

| Option | |
|---|---|
| `--zip` | the zip |
| `--out` | the folder for what comes out; `outputs/real-hands` if it is not given |
| `--threads` | 3 if it is not given |
| `--sites` | only some of `ABS,FTP,IPN,ONG,PS,PTY` |
| `--sample` | the part of the main group where the people answer, like `0.02`; if it is not given, what makes two million hands |
| `--people` | `today`, the people of `people.py` as they are now, or `73901f3`, as they were when the plan was written |
| `--anyway` | go on although one of the first two checks fails |
| `--made-up` | the hands are not real: no minimum of anything is asked for, and no check stops it |

It tells how it goes every minute, and writes down where it is. **If it is stopped, the same command goes
on from there**; if the zip, the options or the program have changed, it begins again. A broken file is told
and skipped. The result is the same, to the last digit, with any number of threads.

First it tries itself with the hands of `known/`, whose answers are known: they were made by the people of
`73901f3`, so it always asks those. Then it goes over the zip twice:
once to see whether the hands are read well and who plays, and once to count. If the answers are not the
known ones, or the hands are not read well, it stops there with exit code 1, and the report only has the
checks: that has to be mended before looking at how people play.

It should take from 10 to 25 minutes with three threads, less than 2 GB of memory and about 1 GB of disk
(worked out from 400,000 made-up hands on a laptop).

## What comes out

| File | |
|---|---|
| `informe.txt` | the four answers, what has to be done next and what is behind them, in Spanish |
| `cifras.json` | all the figures, with their margins |
| `casillas.json` | the sums of the forty boxes and of the small bets, by group of players |
| `rios.bin` | the last streets between two, to try other weights without the zip (`rivers.mjs` says how to read it) |
| `chicas.bin` | the answers to the smallest bet, one by one (`bets.mjs` says how to read it) |
| `jugadores.jsonl` | each player at each level, with a number instead of his name |
| `muestra.jsonl.gz` | whole hands of one player in fifty, without names, to make measured people with |

The first two have nothing of any single player and can be kept in the repository. The others stay where
the data are.

## What each file does

| File | |
|---|---|
| `compare.mjs` | everything, from the zip to the report |
| `zip.mjs` | opens the zip and shares its files out among threads |
| `phh.mjs`, `cards.mjs` | text in, hands out |
| `replay.mjs` | plays each hand again: the pot, what was left to pay, who won |
| `reading.mjs` | the first round, and whether the hands are read well |
| `show.mjs` | the first hand of each kind, as it is written |
| `players.mjs` | who is who, without names, and how much each one weighs |
| `situations.mjs` | the second round, and which hands are in the sample |
| `tally.mjs` | what real people do, and what the bot would think of each one, with both of its lists |
| `people.mjs`, `look.mjs`, `boards.mjs` | the people of `people.py` in the same situations |
| `rivers.mjs` | the last street between two, with any mixture of people |
| `bets.mjs` | the answers to the smallest bet, one by one |
| `answers.mjs` | the four questions and their limits |
| `figures.mjs`, `report.mjs` | the figures, and the report that is written with them |
| `seen.mjs` | apart from `compare.mjs`: what the bot remembers of real players, and how they play the last street |
| `notice.mjs` | apart too: whether they fold less to who bets all the time, once that they know him |
| `tablas-por-lectura.json` | the last street of those that it takes for strong today, and of the rest |

## What the bot remembers of them

The bot remembers eight bytes of each opponent, and works out of them how likely he is to be a strong player
(`strongOf` in `tally.mjs`, the same as `reads.py`). Today it compares him with the invented people, and with real ones
it is often wrong. The other list, `real.v1`, has four classes of real people too: see
[encargo-lectura-con-gente-real.md](../../docs/encargo-lectura-con-gente-real.md). The report counts what each one thinks
of real players. To test the bot with what it would remember of them:

```bash
node training/real_hands/seen.mjs --zip work/poker-hand-histories.zip --out outputs/lectura-real
```

| File | |
|---|---|
| `lecturas.json` | the eight bytes of 2,000 players after 10, 25, 50 and 75 hands. `river_solve --taken-for` puts them in place of those of the opponent. It is of real players, and stays where the data are |
| `lecturas-fuertes.json` | the same, only of those that today's list takes for strong |
| `rios-por-lectura.json` | the sums of the last street, of those that today's list takes for strong and of the rest |

`tablas-por-lectura.json` came out of those sums: it is the table of `gente real` of
`crates/poker-river/src/people/tables.json`, moved as much as each of the two groups is away from everybody.
`river_solve --tables` reads it, and somebody can play the last street by one of them: «normal hasta el turn y los que
parecen fuertes».

## Measured people

`measured/` makes from one to six classes of people out of the same hands: tables of what each one does in each
situation with each kind of hand. They are to train the bot, to examine it, and to be copied on the river. The plan,
the limits and what each file does are in [encargo-gente-medida.md](../../docs/encargo-gente-medida.md).
**With the real hands they do not pass their limits, so nothing uses them** (section 13 there).

```bash
node training/real_hands/measured/measured.mjs --zip work/poker-hand-histories.zip --out outputs/gente-medida
```

`--threads` are 3 and `--hands`, for each fit, 300000, if they are not given. `--made-up` is for hands that are not real.
It first tries itself with people that are known, and stops if it does not find them. If it is stopped, the same command
goes on. With the real hands it took 11 minutes.

| File | |
|---|---|
| `gente-medida.txt` | whether they are good enough, and how each class plays, in Spanish |
| `gente-medida.json` | the classes; it becomes `pokerlab_training/selfplay/measured.json`, whose numbers are invented until then |
| `tabla-del-river.json` | the last street, with the shape of `crates/poker-river/src/people/tables.json` |
| `hojas/` | what it needs to go on. It is of real players, and stays where the data are |

## How it is tested

```bash
node --test training/real_hands/test/*.test.mjs
```

It takes about ten minutes, and most of it is for `measured/`. `test/fake.mjs` makes hands of invented people, in files like the real ones,
and `test/truth.mjs` says what has to be found in them. To try the whole program with one of its sets:

```bash
node training/real_hands/test/fake.mjs work/fake mixed
node training/real_hands/compare.mjs --made-up --zip work/fake/mixed/hands.zip --out work/fake/out
```

`known/answers.json` was worked out by another program, from the same hands and the same rules. `test/lab.json` is what the
laboratory saw of the small bet, with people who fold less and more to the other bets.
