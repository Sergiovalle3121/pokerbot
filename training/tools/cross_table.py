#!/usr/bin/env python3
"""What each of several rivals wins from each of several bots, alone against five copies.

A rival trained against a bot only shows the least that can be won from it. Another one, that
never met that bot, may win more. So a bot is as hard to beat as the best of all of them says:

    python training/tools/cross_table.py --json table.json \\
        --bot "bot=entrenamiento/bot/checkpoint.pt" \\
        --bot "bot with v1=entrenamiento/bot/checkpoint.pt+v1" \\
        --rival "rival-1=entrenamiento/rival-1/snapshots/000144.pt" \\
        --rival "rival-2=entrenamiento/rival-2/snapshots/000131.pt"

All the matches have the same seed, though not the same cards: only the first tournament of each
table begins alike, because what the players do uses up its randomness. Each match is written to
the file as it ends, and those that are already there are not played again, so a table can grow.

A player is a checkpoint or a snapshot, with ``+v1`` if it plays with that rule of
``river_rule.py``. Another one can decide for it in some places, after ``@`` and the place:

    A@turn:B     B plays from the turn on, whatever the number of opponents; also flop, river
    A@duel:B     B plays the river against a single opponent
    A@short:B    B plays the hands that begin with 20 big blinds or less
    A@people:B   B plays while everybody who is left is surely like people, by ``reads.py``

With ``--seats`` the tournaments begin with fewer players: the rival and as many copies of the
bot as there is room for. With ``--cash`` they are not tournaments, and what a session leaves is
in parts of 100 big blinds. With ``--small-bet`` all the bots make the one of ``reads.py``.
"""

from __future__ import annotations

import argparse
import json
import sys
import time
from collections.abc import Callable, Collection, Mapping, Sequence
from pathlib import Path
from typing import Any

import torch
from torch import Tensor

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from pokerlab_training.selfplay import hands  # noqa: E402
from pokerlab_training.selfplay.evaluate import load_policy, play  # noqa: E402
from pokerlab_training.selfplay.people import Look  # noqa: E402
from pokerlab_training.selfplay.reads import only_people_left  # noqa: E402
from pokerlab_training.selfplay.river_rule import (  # noqa: E402
    RULES,
    Player,
    river_duels,
    short_hands,
    switched,
    with_rule,
)
from pokerlab_training.selfplay.simulator import Table, feature_names  # noqa: E402

RIVAL, BOT = 0, 1
STREETS = {"flop": 1, "turn": 2, "river": 3}


def place(
    name: str, names: Sequence[str], without: Collection[str] = ()
) -> Callable[[Tensor], Tensor]:
    """Which decisions belong to a place: see the top of this file. ``without`` leaves out some
    of those with whom ``reads.py`` compares everybody."""
    at = list(names).index
    if name in STREETS:
        later = [at(f"street[{street}]") for street in range(STREETS[name], 4)]
        return lambda features: (features[:, later] != 0).any(dim=1)
    if name == "duel":
        return river_duels(names)
    if name == "short":
        return short_hands(names)
    if name == "people":
        return lambda features: only_people_left(Look(features), without)
    places = ", ".join((*STREETS, "duel", "short"))
    raise ValueError(f"{name!r} is not a place; there are {places} and people")


def parts(text: str) -> list[tuple[str | None, Path, str | None]]:
    """Place, file and rule of each of the networks of a player."""
    rules = {rule.rpartition(".")[2]: rule for rule in RULES}
    output = []
    for index, part in enumerate(text.split("@")):
        # Only the first colon: in Windows there may be another one in the path.
        where, _, part = part.partition(":") if index else (None, "", part)
        path, _, rule = part.rpartition("+")
        if rule in rules:
            output.append((where, Path(path), rules[rule]))
        else:
            output.append((where, Path(part), None))
    return output


def same_player(one: str, other: str) -> bool:
    """Whether two texts seat the same networks, as long as their files are the same: with the
    same rules and in the same places."""
    return [part[::2] for part in parts(one)] == [part[::2] for part in parts(other)]


def seat(
    text: str, names: Sequence[str], without: Collection[str] = ()
) -> tuple[Player, list[str]]:
    """The player that a text describes, and the SHA-256 of its files."""
    player: Player | None = None
    digests = []
    for where, path, rule in parts(text):
        there = None if where is None else place(where, names, without)
        network, digest = load_policy(path)
        digests.append(digest)
        part = with_rule(network, names, rule) if rule else network
        player = switched(player, part, there) if player else part
    assert player is not None
    return player, digests


def show(cells: Mapping[str, Mapping[str, Mapping[str, float]]], rivals: Sequence[str]) -> str:
    """Big blinds per 100 hands that each rival wins: a line for each bot, with the most and
    the average of its rivals first."""
    width = max(map(len, cells))
    titles = [f"{name:>{max(12, len(name))}s}" for name in ("most", "average", *rivals)]
    lines = [" " * width + "  " + "  ".join(titles)]
    for bot, row in cells.items():
        won = [row[name] for name in rivals if name in row]
        most = max(won, key=lambda cell: cell["bb_per_100"])
        average = sum(cell["bb_per_100"] for cell in won) / len(won)
        texts = [f"{most['bb_per_100']:.1f} ±{most['bb_per_100_ci95']:.1f}", f"{average:.1f}"]
        for name in rivals:
            cell = row.get(name)
            texts.append(
                f"{cell['bb_per_100']:.1f} ±{cell['bb_per_100_ci95']:.1f}" if cell else "-"
            )
        cells_text = (f"{text:>{len(title)}s}" for text, title in zip(texts, titles))
        lines.append(f"{bot:{width}s}  " + "  ".join(cells_text))
    return "\n".join(lines)


def main() -> None:
    def named(text: str) -> tuple[str, str]:
        name, separator, player = text.partition("=")
        if not separator:
            raise argparse.ArgumentTypeError("write it as NAME=PLAYER")
        return name, player

    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    which = {"type": named, "action": "append", "required": True, "metavar": "NAME=PLAYER"}
    parser.add_argument("--bot", **which, help="copies of it take all the seats but one")
    parser.add_argument("--rival", **which, help="plays alone against them")
    Table.options(parser)
    parser.add_argument("--tournaments", type=int, default=10_000, help="per match")
    parser.add_argument("--seed", type=int, default=1)
    parser.add_argument("--threads", type=int, default=4)
    parser.add_argument(
        "--small-bet", action="store_true", help="the bots make the one of reads.py"
    )
    parser.add_argument(
        "--deep-patch",
        action="store_true",
        help="the bots see a deep hand as the program of the owner shows it to them: see "
        "crates/poker-sim/src/deep.rs",
    )
    parser.add_argument("--rival-deep-patch", action="store_true", help="the same for the rivals")
    parser.add_argument(
        "--full-table",
        action="store_true",
        help="without tournaments, the bots see a table of three to five players as one of six "
        "where the first ones have folded: see crates/poker-sim/src/full.rs",
    )
    parser.add_argument(
        "--parts",
        action="store_true",
        help="also how much of what the rival wins, in %% of an entry and in big blinds per 100 "
        "hands, comes from the hands with each number of players and of big blinds",
    )
    parser.add_argument("--json", type=Path, help="keeps the matches, and goes on with them")
    options = parser.parse_args()
    bots, rivals = dict(options.bot), dict(options.rival)
    if len(bots) < len(options.bot) or len(rivals) < len(options.rival):
        parser.error("two of them have the same name")
    torch.set_num_threads(options.threads)
    names = feature_names()
    about: dict[str, Any] = {"tournaments": options.tournaments, "seed": options.seed}
    kind = Table.of(options)
    if options.full_table and not options.cash:
        parser.error("a table is only filled where nobody plays a tournament: add --cash")
    given = ("small_bet", "deep_patch", "rival_deep_patch", "full_table")
    said = {name: True for name in given if getattr(options, name)}
    deep = {BOT: options.deep_patch, RIVAL: options.rival_deep_patch}
    all_about = {**about, **kind.about(), **said}
    table: dict[str, Any] = {**all_about, "matches": {}}
    if options.json and options.json.exists():
        table = json.loads(options.json.read_text(encoding="utf-8"))
        if {key: value for key, value in table.items() if key != "matches"} != all_about:
            parser.error(f"{options.json} has matches of other tournaments")
    seated = {text: seat(text, names) for text in (*rivals.values(), *bots.values())}
    for bot, bot_text in bots.items():
        row = table["matches"].setdefault(bot, {})
        for rival, rival_text in rivals.items():
            (alone, its_files), (five, their_files) = seated[rival_text], seated[bot_text]
            files = {"rival": its_files, "bot": their_files}
            if rival in row:
                if row[rival]["files"] != files:
                    parser.error(f"{rival} against {bot} was played with other files")
                if not all(map(same_player, row[rival]["players"], (rival_text, bot_text))):
                    parser.error(f"{rival} against {bot} was played with other rules or places")
                if options.parts and "parts" not in row[rival]:
                    print(
                        f"{rival} against {bot} was played without --parts, so there are none; "
                        "take it out of the file to play it again"
                    )
                continue
            began = time.monotonic()
            lineup = kind.one_among(RIVAL, BOT)
            seen: list[hands.Hands] = []
            played = play(
                {RIVAL: alone, BOT: five},
                {rival: lineup},
                **about,
                threads=options.threads,
                small_bets=(BOT,) if options.small_bet else (),
                deep_patch=[code for code, patched in deep.items() if patched],
                full_table=(BOT,) if options.full_table else (),
                rows=(lambda rows, seen=seen: seen.append(hands.note(rows)))
                if options.parts
                else None,
            )
            row[rival] = {**played[rival], "players": [rival_text, bot_text], "files": files}
            where = {}
            if options.parts:
                whole, entries = hands.joined(seen), row[rival]["tournaments"]
                where = {
                    "players": hands.by_players(whole, entries),
                    "big blinds": hands.by_stack(whole, entries),
                }
                row[rival]["parts"] = where
            print(
                f"{rival} against {bot}: {row[rival]['bb_per_100']:+.1f} "
                f"±{row[rival]['bb_per_100_ci95']:.1f} bb/100, {100 * row[rival]['roi']:+.1f} % "
                f"±{100 * row[rival]['roi_ci95']:.1f} per {'session' if kind.cash else 'tournament'}, "
                f"{time.monotonic() - began:.0f} s",
                *(f"  by {name}: {hands.shown(parts)}" for name, parts in where.items()),
                sep="\n",
                flush=True,
            )
            if options.json:
                options.json.parent.mkdir(parents=True, exist_ok=True)
                text = json.dumps(table, indent=1, ensure_ascii=False)
                options.json.write_text(text + "\n", encoding="utf-8")
    print(show({bot: table["matches"][bot] for bot in bots}, list(rivals)))


if __name__ == "__main__":
    main()
