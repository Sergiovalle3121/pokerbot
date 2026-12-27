"""Whether somebody seems a strong player, and a small bet for those who do not.

A network remembers eight numbers of each opponent: how many hands it enters, how often it folds
to a bet... Some strong networks and some people of ``people.py`` have done each of those things
so many times. From that comes how likely it is that somebody plays like the first ones.

The small bet: on the flop and on the turn, when nobody has bet and the network was going to
check a hand that is not good, it bets as little as it can. Only when everybody who is left
seems to be like those people and folds often, and while hardly anybody has raised that bet in
this tournament: it never has a good hand, so whoever notices can raise it with anything.

And another network for them: one that has only practised against people wins more from people
and is easy to beat for somebody strong. It only plays while everybody who is left is surely like
people.
"""

from __future__ import annotations

import json
from collections.abc import Callable, Collection
from pathlib import Path

import numpy as np
import torch
from torch import Tensor

from .network import ILLEGAL_LOGIT
from .people import CALL, FLOP, OPPONENTS, RIVER, SMALLEST, UNKNOWN, Look, remembering
from .river_rule import Player, switched

STRONG = {
    "promedio": (0.665, 0.149, 0.186, 0.662, 0.230, 0.108, 0.285, 0.534, 0.046),
    "rival-autojuego-largo": (0.552, 0.270, 0.178, 0.538, 0.339, 0.123, 0.365, 0.276, 0.115),
    "rival-promedio": (0.627, 0.136, 0.237, 0.645, 0.247, 0.108, 0.331, 0.326, 0.050),
    "rival-1": (0.616, 0.147, 0.236, 0.702, 0.175, 0.124, 0.304, 0.444, 0.057),
    "rival-promedio-v2": (0.648, 0.096, 0.256, 0.642, 0.200, 0.158, 0.321, 0.296, 0.029),
}
OTHERS = {
    "normal": (0.505, 0.245, 0.250, 0.583, 0.354, 0.064, 0.320, 0.405, 0.027),
    "se rinde": (0.542, 0.229, 0.229, 0.582, 0.351, 0.067, 0.287, 0.551, 0.029),
    "solo paga": (0.685, 0.292, 0.023, 0.664, 0.328, 0.008, 0.336, 0.404, 0.020),
    "farolero": (0.525, 0.249, 0.226, 0.566, 0.384, 0.050, 0.292, 0.470, 0.035),
    "loca": (0.453, 0.064, 0.483, 0.573, 0.176, 0.251, 0.507, 0.232, 0.046),
}
"""How often each of them does what it can. Of all the hands, before the flop: it does not enter,
it calls and it raises. To a raise there: it folds, it calls and it raises again. After the flop:
it bets, and it folds to a bet. And of all the hands, those in which it goes all in."""
REAL = {
    "real que entra poco y paga": (0.809, 0.136, 0.055, 0.812, 0.167, 0.021, 0.231, 0.573, 0.009),
    "real que entra poco y sube": (0.818, 0.048, 0.134, 0.843, 0.110, 0.047, 0.268, 0.597, 0.007),
    "real que entra mucho y paga": (0.562, 0.336, 0.102, 0.567, 0.393, 0.040, 0.278, 0.477, 0.025),
    "real que entra mucho y sube": (0.624, 0.140, 0.236, 0.646, 0.271, 0.083, 0.332, 0.483, 0.028),
}
"""The same of four kinds of people of the real hands of ``docs/manos-reales``: they fold and wait
more than those that are invented, and in that they are like the networks."""
KINDS_OF_REAL = dict(zip(REAL, (0.125, 0.090, 0.511, 0.174)))
EACH_INVENTED = 0.020
"""How many of those who are not strong are of each kind, and like each of the invented ones."""
TIMES_SEEN = 30.0
"""Those of one kind are alike, but not the same: with the real ones, what one of them does is as
if it had been seen so many times, and not for sure."""
INVENTED, WITH_REAL = "", "real.v1"
LISTS = (INVENTED, WITH_REAL)
"""With whom somebody is compared: the strong ones and the invented people, or the real ones too.
The second is how the plan of a bot names it: see ``docs/encargo-lectura-con-gente-real.md``."""
SURE = 0.02
"""Nothing is done less often than this: somebody who never did it may do it once."""
STRONG_AT_FIRST = 0.30
"""How likely it is to be a strong player before it has been seen."""
LEAST, MOST = 0.15, 0.95
"""A read is never so sure that somebody is one thing or the other."""

FOLDS_ENOUGH = 90
"""How often somebody has to fold to a bet, of 255 times, to make the small one."""
GOOD = 0.65
"""A hand that beats so many of the others is checked, or bet, as the network wants."""
POT_OF_TWO = 100
"""With two opponents it needs a pot of ten big blinds, as ``pot_log`` says it: in a small one
whoever hides its good hands wins too much."""
SMALL_BET = "small_bet.v1"
"""How the manifest of a bot names it: see ``crates/poker-policy/src/small_bet.rs``."""
RAISES_TO_STOP = 2
"""It is over for this tournament when so many of those bets have been raised."""


def counts(reads: Tensor) -> tuple[Tensor, Tensor]:
    """How many times each player has done the things of ``STRONG``, and how many it could, from
    the eight bytes that are remembered of it. How often it had a raise or a bet to answer, or
    spoke after the flop, is not remembered: it is what is usual in so many hands."""
    seen = reads.double() / 255
    known = seen[..., 7].clamp(max=254 / 255)
    hands = torch.round(15 * known / (1 - known))

    def times(place: int, usual: float, most: Tensor) -> Tensor:
        """What is remembered begins with six times that are the ``usual`` ones."""
        found = (most + 6) * seen[..., place] - 6 * usual
        return found.clamp(min=0).minimum(most)

    raises, later, bets = 0.37 * hands, 0.95 * hands, 0.35 * hands
    enters, jams = times(0, 0.30, hands), times(6, 0.08, hands)
    opens = enters.minimum(times(1, 0.20, hands))
    folds, again = times(3, 0.60, raises), times(2, 0.15, raises)
    fits = (raises / (folds + again).clamp(min=1e-9)).clamp(max=1)
    folds, again = folds * fits, again * fits
    leads, gives_up = times(4, 0.35, later), times(5, 0.45, bets)
    did = (hands - enters, enters - opens, opens, folds, raises - folds - again, again)
    return (
        torch.stack((*did, leads, gives_up, jams), dim=-1),
        torch.stack((*(hands,) * 3, *(raises,) * 3, later, bets, hands), dim=-1),
    )


def strong(reads: Tensor, without: Collection[str] = (), people: str = INVENTED) -> Tensor:
    """How likely each player is to be a strong one, from the eight bytes that a network sees of
    it. ``without`` leaves out some of those that it is compared with, and ``people`` is one of
    ``LISTS``."""
    if people not in LISTS:
        raise ValueError(f"there is no list {people!r}")
    if missing := {*without} - {*STRONG, *OTHERS, *(REAL if people else ())}:
        raise ValueError(f"nobody is compared with {', '.join(sorted(missing))}")
    if people:
        return _strong_among_real(*counts(reads), without)
    did, could = counts(reads)
    # Three ways to end are told apart in the first six numbers. The others happen or not.
    alone = torch.cat((did, (could - did)[..., 6:]), dim=-1)

    def alike(those: dict[str, tuple[float, ...]]) -> Tensor:
        rows = [row for name, row in those.items() if name not in without]
        often = torch.tensor(rows, dtype=torch.float64)
        often = torch.cat((often, 1 - often[:, 6:]), dim=-1).clamp(min=SURE).log()
        return alone @ often.T

    ours, theirs = alike(STRONG), alike(OTHERS)
    best = torch.cat((ours, theirs), dim=-1).amax(dim=-1, keepdim=True)
    ours, theirs = (ours - best).exp().mean(dim=-1), (theirs - best).exp().mean(dim=-1)
    ours, theirs = STRONG_AT_FIRST * ours, (1 - STRONG_AT_FIRST) * theirs
    return ours / (ours + theirs)


def _strong_among_real(did: Tensor, could: Tensor, without: Collection[str]) -> Tensor:
    """The same with the real people. Each one does each thing with its own chance, which is near
    that of its kind, so having seen it for long is not to be sure of what it is."""
    times = torch.cat((did, (could - did)[..., 6:]), dim=-1)[..., None, :]
    ways = ((0, 1, 2), (3, 4, 5), (6, 9), (7, 10), (8, 11))

    def whole(shares: dict[str, float], those: dict[str, tuple[float, ...]]) -> Tensor:
        """The logarithm of how likely it is that one of those does what has been seen."""
        some = [name for name in those if name not in without]
        often = torch.tensor([those[name] for name in some], dtype=torch.float64)
        often = torch.cat((often, 1 - often[:, 6:]), dim=-1)
        before = TIMES_SEEN * often.clamp(min=SURE)
        alike = (torch.lgamma(before + times) - torch.lgamma(before)).sum(dim=-1)
        for way in ways:
            began, seen = before[:, way].sum(dim=-1), times[..., way].sum(dim=-1)
            alike = alike + torch.lgamma(began) - torch.lgamma(began + seen)
        share = torch.tensor([shares[name] for name in some], dtype=torch.float64)
        return (alike + (share / share.sum()).log()).logsumexp(dim=-1)

    ours = whole(dict.fromkeys(STRONG, 1.0), STRONG)
    theirs = whole(KINDS_OF_REAL | dict.fromkeys(OTHERS, EACH_INVENTED), REAL | OTHERS)
    odds = torch.tensor(STRONG_AT_FIRST / (1 - STRONG_AT_FIRST), dtype=torch.float64).log()
    return (ours - theirs + odds).sigmoid()


def seen_of_each(look: Look) -> Tensor:
    """The eight bytes of each opponent, in the order in which a network sees them."""
    slots = [[look.seen("rival_read", place, slot) for place in range(8)] for slot in range(5)]
    return torch.stack([torch.stack(slot, dim=-1) for slot in slots], dim=1)


class SeenPlayers:
    """Real players that somebody had seen for a while: the eight bytes that it remembered of each
    one. They come in a file that ``training/real_hands`` leaves where the data are, and serve to
    read a rival as if it was one of them, always the same one in the same river."""

    def __init__(self, path: Path, seed: int = 1) -> None:
        moments = json.loads(path.read_text("utf-8"))["moments"]
        self.seed = seed
        self.hands = torch.tensor([moment["hands"] for moment in moments], dtype=torch.float64)
        self.players = [torch.tensor(moment["players"]) for moment in moments]
        if not moments or any(some.shape[1:] != (8,) or not len(some) for some in self.players):
            raise ValueError(f"{path} does not have eight bytes of some players at each moment")

    def of(self, river: int) -> Callable[[Tensor], Tensor]:
        """Who is there in one river instead of whoever is: somebody who had been seen for about
        as long."""
        lot = np.random.default_rng((self.seed, river)).random()

        def instead(seen: Tensor) -> Tensor:
            known = seen[:, 7].double().clamp(max=254)
            apart = (15 * known / (255 - known))[:, None] - self.hands
            some = [self.players[moment] for moment in apart.abs().argmin(dim=-1).tolist()]
            return torch.stack([players[int(lot * len(players))] for players in some])

        return instead


def strong_in_front(
    look: Look,
    without: Collection[str] = (),
    people: str = INVENTED,
    taken_for: Callable[[Tensor], Tensor] | None = None,
) -> Tensor:
    """How likely the only opponent that is left is to be a strong player, for each decision,
    but never too sure. ``taken_for`` says for whom it is taken, from what is remembered of it."""
    live = torch.stack([look.flag("rival_live", 0, slot) for slot in range(OPPONENTS)], dim=-1)
    if (live.sum(dim=-1) != 1).any():
        raise ValueError("somebody has more than one opponent left, or none")
    seen = seen_of_each(look)[live]
    seen = seen if taken_for is None else taken_for(seen)
    return strong(seen, without, people).clamp(LEAST, MOST)


def looks_in_front(
    player: Player,
    found: dict[int, dict[str, float]],
    without: Collection[str] = (),
    lists: Collection[str] = (INVENTED,),
    taken_for: Callable[[Tensor], Tensor] | None = None,
) -> Player:
    """The same player in one river, which writes in ``found`` what ``strong_in_front`` says with
    each of these ``lists`` as soon as it has something to decide there. If both players of the
    river are this one, there are numbers for each: those of the first to speak are in 0."""

    def looks(features: Tensor) -> Tensor:
        if len(found) < 2:
            look = Look(features)
            river = look.street == RIVER
            speaks_later = [
                look.flag("rival_live", 0, slot) & look.flag("rival_in_position", 0, slot)
                for slot in range(OPPONENTS)
            ]
            first = torch.stack(speaks_later).any(dim=0)
            for me, mine in enumerate((river & first, river & ~first)):
                if me not in found and mine.any():
                    row = int(mine.int().argmax())
                    here = Look(features[row : row + 1])
                    found[me] = {
                        people: float(strong_in_front(here, without, people, taken_for))
                        for people in lists
                    }
        return player(features)

    return looks


def like_people(look: Look, without: Collection[str] = ()) -> Tensor:
    """Which opponents seem to be like people, for each decision. Somebody who has not been
    seen yet does."""
    # A bit more than what it is at first, which is not exact.
    return strong(seen_of_each(look), without) <= STRONG_AT_FIRST + 0.001


def surely_people(look: Look, without: Collection[str] = ()) -> Tensor:
    """Which opponents are like people almost surely, for each decision. Nobody who has hardly
    been seen is."""
    return strong(seen_of_each(look), without) <= LEAST


def only_people_left(look: Look, without: Collection[str] = ()) -> Tensor:
    """For each decision, whether everybody who is left in the hand is surely like people."""
    live = torch.stack([look.flag("rival_live", 0, slot) for slot in range(OPPONENTS)], dim=-1)
    return (~live | surely_people(look, without)).all(dim=-1)


def against_people(player: Player, other: Player, without: Collection[str] = ()) -> Player:
    """The same player, but ``other`` decides for it while only people are left in the hand."""
    return switched(player, other, lambda features: only_people_left(Look(features), without))


def forgetting_people(player: Player, without: Collection[str] = ()) -> Player:
    """The same player, but whoever is surely like people is somebody new to it. What it sees
    of the others, a network learned to use against networks: of people it misleads it."""
    forgets = remembering(UNKNOWN, whom=lambda look: surely_people(look, without))
    return lambda features: player(forgets(features))


def worth_a_small_bet(look: Look, without: Collection[str] = ()) -> Tensor:
    """Where the smallest bet is better than to check, for whoever was going to do that."""
    left = look.count("live_opponents", OPPONENTS) + 1
    where = (look.street >= FLOP) & (look.street < RIVER) & (look.raises == 0) & look.free
    where &= (look.beats < GOOD) & look.legal[:, SMALLEST]
    where &= (left == 1) | ((left == 2) & (look.seen("pot_log") >= POT_OF_TWO))
    if not where.any():
        return where
    some = Look(look.features[where])
    live = torch.stack([some.flag("rival_live", 0, slot) for slot in range(OPPONENTS)], dim=-1)
    folds = torch.stack([some.seen("rival_read", 5, slot) for slot in range(OPPONENTS)], dim=-1)
    where[where.clone()] = (~live | (like_people(some, without) & (folds >= FOLDS_ENOUGH))).all(-1)
    return where


def bets_small(
    features: Tensor,
    logits: Tensor,
    punished: Tensor | None = None,
    without: Collection[str] = (),
) -> Tensor:
    """What somebody answers who makes the small bet wherever it was going to check, with each
    hand that it may have. ``punished`` is how many times somebody has raised that bet to it in
    this tournament, which no network sees: after some of them it stops."""
    logits = logits.float().clone()
    where = worth_a_small_bet(Look(features), without)
    if punished is not None:
        where &= punished < RAISES_TO_STOP
    logits[where, SMALLEST] = logits[where][:, (CALL, SMALLEST)].logsumexp(dim=-1)
    logits[where, CALL] = ILLEGAL_LOGIT
    return logits


def small_bet(player: Player, without: Collection[str] = ()) -> Player:
    """The same player with the small bet, which it goes on making whoever raises it."""
    return lambda features: bets_small(features, player(features), without=without)
