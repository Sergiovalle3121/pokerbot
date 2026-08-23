from __future__ import annotations

from dataclasses import dataclass, field
from enum import StrEnum
import random
from typing import Iterable, Mapping


class MemberKind(StrEnum):
    RECENT = "recent"
    HISTORICAL = "historical"
    BASELINE = "baseline"
    ATTACKER = "attacker"


@dataclass(frozen=True, slots=True)
class LeagueMember:
    member_id: str
    kind: MemberKind
    artifact: str
    generation: int = 0
    frozen: bool = True
    metadata: Mapping[str, str] = field(default_factory=dict)


@dataclass(slots=True)
class MatchupRecord:
    games: int = 0
    score_sum: float = 0.0

    @property
    def win_rate(self) -> float:
        return self.score_sum / self.games if self.games else 0.5

    def update(self, score: float) -> None:
        if not 0 <= score <= 1:
            raise ValueError("score must be in [0, 1]")
        self.games += 1
        self.score_sum += score


@dataclass(frozen=True, slots=True)
class PFSPConfig:
    recent_probability: float = 0.60
    historical_probability: float = 0.30
    baseline_probability: float = 0.10
    hardness_power: float = 2.0
    exploration_floor: float = 0.05

    def __post_init__(self) -> None:
        total = self.recent_probability + self.historical_probability + self.baseline_probability
        if abs(total - 1.0) > 1e-9:
            raise ValueError("league bucket probabilities must sum to one")
        if self.hardness_power <= 0 or self.exploration_floor <= 0:
            raise ValueError("PFSP power and floor must be positive")


class League:
    def __init__(self, members: Iterable[LeagueMember] = (), config: PFSPConfig | None = None) -> None:
        self.members = {member.member_id: member for member in members}
        self.config = config or PFSPConfig()
        self.matchups: dict[tuple[str, str], MatchupRecord] = {}

    def add(self, member: LeagueMember) -> None:
        if member.member_id in self.members:
            raise ValueError(f"duplicate league member {member.member_id}")
        self.members[member.member_id] = member

    def record(self, learner_id: str, opponent_id: str, score: float) -> None:
        self.matchups.setdefault((learner_id, opponent_id), MatchupRecord()).update(score)

    def bucket_probabilities(self) -> dict[MemberKind, float]:
        present = {
            MemberKind.RECENT: any(item.kind is MemberKind.RECENT for item in self.members.values()),
            MemberKind.HISTORICAL: any(
                item.kind in (MemberKind.HISTORICAL, MemberKind.ATTACKER) for item in self.members.values()
            ),
            MemberKind.BASELINE: any(item.kind is MemberKind.BASELINE for item in self.members.values()),
        }
        configured = {
            MemberKind.RECENT: self.config.recent_probability,
            MemberKind.HISTORICAL: self.config.historical_probability,
            MemberKind.BASELINE: self.config.baseline_probability,
        }
        denominator = sum(probability for kind, probability in configured.items() if present[kind])
        if denominator == 0:
            raise ValueError("the league has no opponents")
        return {kind: (probability / denominator if present[kind] else 0.0) for kind, probability in configured.items()}

    def _sample_weighted(self, rng: random.Random, candidates: list[LeagueMember], weights: list[float]) -> LeagueMember:
        return rng.choices(candidates, weights=weights, k=1)[0]

    def sample(self, learner_id: str, rng: random.Random) -> LeagueMember:
        buckets = self.bucket_probabilities()
        chosen_bucket = rng.choices(list(buckets), weights=list(buckets.values()), k=1)[0]
        if chosen_bucket is MemberKind.HISTORICAL:
            candidates = sorted((
                item for item in self.members.values() if item.kind in (MemberKind.HISTORICAL, MemberKind.ATTACKER)
            ), key=lambda item: item.member_id)
        else:
            candidates = sorted(
                (item for item in self.members.values() if item.kind is chosen_bucket),
                key=lambda item: item.member_id,
            )
        weights = []
        for candidate in candidates:
            learner_win_rate = self.matchups.get((learner_id, candidate.member_id), MatchupRecord()).win_rate
            hardness = max(self.config.exploration_floor, 1.0 - learner_win_rate)
            weights.append(hardness**self.config.hardness_power)
        return self._sample_weighted(rng, candidates, weights)

    def sample_lineup(self, learner_id: str, seats: int, rng: random.Random) -> tuple[LeagueMember, ...]:
        if seats < 1:
            raise ValueError("seats must be positive")
        return tuple(self.sample(learner_id, rng) for _ in range(seats))
