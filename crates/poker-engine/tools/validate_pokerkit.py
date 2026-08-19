#!/usr/bin/env python3
"""Differential replay of PokerLab hands against PokerKit 0.7.4.

The Rust generator is the system under test.  It creates complete hands using
only actions returned by ``Tournament::legal_actions`` and emits the cards and
public event stream.  This program replays those events through an independent
PokerKit state machine and checks every observable boundary described below.
"""

from __future__ import annotations

import argparse
import importlib.metadata
import json
import subprocess
import sys
import time
from collections import Counter
from pathlib import Path
from typing import Any, Iterable

from pokerkit import Automation, ChipsPushing, NoLimitTexasHoldem


EXPECTED_POKERKIT_VERSION = "0.7.4"
TRACE_DEFINITION = (
    "one complete six-seat NLHE hand driven only by Rust legal_actions"
)
STREET_INDEX = {"preflop": 0, "flop": 1, "turn": 2, "river": 3}
AUTOMATIONS = (
    Automation.ANTE_POSTING,
    Automation.BET_COLLECTION,
    Automation.BLIND_OR_STRADDLE_POSTING,
    Automation.RUNOUT_COUNT_SELECTION,
)


class DifferentialFailure(AssertionError):
    """A reproducible semantic difference between the two engines."""


def require_equal(label: str, actual: Any, expected: Any) -> None:
    if actual != expected:
        raise DifferentialFailure(
            f"{label}: PokerKit={actual!r}, PokerLab={expected!r}"
        )


def card_codes(cards: Iterable[Any]) -> list[str]:
    # PokerKit's repr is the stable two-character notation (``Js``), while
    # str is intentionally descriptive (``JACK OF SPADES (Js)``).
    return [repr(card) for card in cards]


def public_board(state: Any) -> list[str]:
    try:
        return card_codes(state.get_board_cards(0))
    except ValueError:
        return []


def rust_to_pokerkit_seat(rust_seat: int, player_count: int) -> int:
    """Rotate button-based Rust seats to PokerKit's small-blind-first order."""

    return (rust_seat - 1) % player_count


def pokerkit_to_rust_seat(pokerkit_seat: int, player_count: int) -> int:
    return (pokerkit_seat + 1) % player_count


def stacks_in_rust_order(state: Any, player_count: int) -> list[int]:
    return [
        int(state.stacks[rust_to_pokerkit_seat(seat, player_count)])
        for seat in range(player_count)
    ]


def canonical_rust_pots(
    raw_pots: list[dict[str, Any]], street_contributions: list[int]
) -> list[dict[str, Any]]:
    """Match PokerKit's documented pot representation.

    PokerKit returns an unmatched final bet during bet collection instead of
    exposing a one-contributor pot.  It also merges adjacent layers that have
    the same eligible players.  These are representation differences, not
    differences in chip ownership, so the Rust layers are canonicalized before
    comparing amounts and eligible seats.
    """

    if (
        len(raw_pots) == 1
        and not raw_pots[0]["is_showdown"]
        and len(raw_pots[0]["winners"]) == 1
    ):
        # In an uncontested hand PokerKit leaves the winner's own wager in
        # ``bets`` and reports only chips won from opponents in ``pots`` and
        # ``ChipsPushing``. PokerLab's single award includes the whole pot.
        winner = int(raw_pots[0]["winners"][0])
        return [
            {
                "amount": int(raw_pots[0]["amount"])
                - street_contributions[winner],
                "eligible": (winner,),
                "winners": (winner,),
            }
        ]

    canonical: list[dict[str, Any]] = []
    for raw in raw_pots:
        if len(raw["contributors"]) == 1:
            continue
        item = {
            "amount": int(raw["amount"]),
            "eligible": tuple(sorted(int(value) for value in raw["eligible"])),
            "winners": tuple(sorted(int(value) for value in raw["winners"])),
        }
        if canonical and canonical[-1]["eligible"] == item["eligible"]:
            require_equal(
                "merged Rust pot winner set",
                item["winners"],
                canonical[-1]["winners"],
            )
            canonical[-1]["amount"] += item["amount"]
        else:
            canonical.append(item)
    return canonical


def canonical_awards(pots: list[dict[str, Any]]) -> list[dict[str, Any]]:
    """Aggregate value awarded to each winner set.

    PokerKit can recompute or retain pot boundaries depending on whether an
    all-in showdown started before the river. Pot amount/eligibility boundaries
    are checked separately before hand killing; this view checks the resulting
    winner sets without relying on that internal lifecycle detail.
    """

    totals: Counter[tuple[int, ...]] = Counter()
    for pot in pots:
        totals[pot["winners"]] += pot["amount"]
    return [
        {"amount": amount, "winners": winners}
        for winners, amount in sorted(totals.items())
    ]


def replay_trace(trace: dict[str, Any], counts: Counter[str]) -> None:
    require_equal("trace format", trace.get("format_version"), 1)
    require_equal("trace definition", trace.get("definition"), TRACE_DEFINITION)
    require_equal("button", trace["button"], 0)

    player_count = len(trace["starting_stacks"])
    require_equal("player count", player_count, 6)
    require_equal("small blind seat", trace["small_blind_seat"], 1)
    require_equal("big blind seat", trace["big_blind_seat"], 2)
    # PokerKit's positional index 0 is the small blind and its last index is
    # the button. Rust keeps stable tournament seat IDs with button=0 here.
    pokerkit_starting_stacks = tuple(
        trace["starting_stacks"][pokerkit_to_rust_seat(seat, player_count)]
        for seat in range(player_count)
    )
    state = NoLimitTexasHoldem.create_state(
        AUTOMATIONS,
        False,
        0,
        (trace["small_blind"], trace["big_blind"]),
        trace["big_blind"],
        pokerkit_starting_stacks,
        player_count,
    )

    expected_stacks = [int(value) for value in pokerkit_starting_stacks]
    rust_street_contributions = [0] * player_count
    expected_stacks[0] -= min(expected_stacks[0], trace["small_blind"])
    expected_stacks[1] -= min(expected_stacks[1], trace["big_blind"])
    rust_street_contributions[trace["small_blind_seat"]] = min(
        trace["starting_stacks"][trace["small_blind_seat"]],
        trace["small_blind"],
    )
    rust_street_contributions[trace["big_blind_seat"]] = min(
        trace["starting_stacks"][trace["big_blind_seat"]],
        trace["big_blind"],
    )
    expected_board: list[str] = []

    for rust_seat, cards in enumerate(trace["hole_cards"]):
        pokerkit_seat = rust_to_pokerkit_seat(rust_seat, player_count)
        operation = state.deal_hole("".join(cards), pokerkit_seat)
        require_equal("hole deal seat", operation.player_index, pokerkit_seat)
        require_equal("hole cards", card_codes(operation.cards), cards)
        counts["hole_deals"] += 1

    require_equal("stacks after blinds", list(state.stacks), expected_stacks)
    counts["stack_snapshots"] += 1

    for event_index, event in enumerate(trace["events"]):
        event_type = event["type"]
        if event_type == "action":
            rust_seat = int(event["seat"])
            pokerkit_seat = rust_to_pokerkit_seat(rust_seat, player_count)
            require_equal(
                f"event {event_index} actor", state.actor_index, pokerkit_seat
            )
            require_equal(
                f"event {event_index} street",
                state.street_index,
                STREET_INDEX[event["street"]],
            )
            require_equal(
                f"event {event_index} board before action",
                public_board(state),
                expected_board,
            )
            require_equal(
                f"event {event_index} stacks before action",
                list(state.stacks),
                expected_stacks,
            )
            counts["actor_checks"] += 1
            counts["street_checks"] += 1
            counts["board_snapshots"] += 1
            counts["stack_snapshots"] += 1

            before_stack = state.stacks[pokerkit_seat]
            kind = event["kind"]
            if kind == "fold":
                operation = state.fold()
            elif kind in ("check", "call"):
                operation = state.check_or_call()
            elif kind == "raise_to":
                operation = state.complete_bet_or_raise_to(event["amount_to"])
                require_equal(
                    f"event {event_index} raise target",
                    operation.amount,
                    event["amount_to"],
                )
            else:
                raise DifferentialFailure(f"unknown action kind {kind!r}")

            require_equal(
                f"event {event_index} action seat",
                operation.player_index,
                pokerkit_seat,
            )
            paid = before_stack - state.stacks[pokerkit_seat]
            require_equal(f"event {event_index} paid", paid, event["paid"])
            expected_stacks[pokerkit_seat] -= int(event["paid"])
            rust_street_contributions[rust_seat] += int(event["paid"])
            counts["actions"] += 1
            counts[f"actions_{kind}"] += 1

            # When an actor remains, no automatic uncalled-bet refund or award
            # has happened. This makes the complete stack/pot snapshot directly
            # comparable. At street closure the two engines intentionally expose
            # unmatched chips at different moments; final stacks cover that case.
            if state.actor_index is not None:
                require_equal(
                    f"event {event_index} stacks after action",
                    list(state.stacks),
                    expected_stacks,
                )
                committed = sum(trace["starting_stacks"]) - sum(state.stacks)
                require_equal(
                    f"event {event_index} committed pot",
                    committed,
                    event["pot_after"],
                )
                counts["stack_snapshots"] += 1
                counts["pot_snapshots"] += 1
            else:
                counts["street_closure_snapshots_excluded"] += 1

        elif event_type == "board":
            # PokerKit exposes all-in hole-card showing before the remaining
            # community runout. PokerLab records the same private cards at hand
            # start, so explicitly show them here and then continue the board.
            while not state.can_burn_card():
                active_with_chips = [
                    index
                    for index, status in enumerate(state.statuses)
                    if status and state.stacks[index] > 0
                ]
                if (
                    state.actor_index is not None
                    and active_with_chips == [state.actor_index]
                    and state.can_check_or_call()
                    and state.checking_or_calling_amount == 0
                    and not state.can_complete_bet_or_raise_to()
                ):
                    # PokerKit requires the lone player with chips to check its
                    # preflop option. PokerLab auto-runs out because no opponent
                    # can answer a wager. The check is a semantic no-op.
                    state.check_or_call()
                    counts["pokerkit_terminal_noop_checks"] += 1
                    continue
                if state.can_show_or_muck_hole_cards():
                    state.show_or_muck_hole_cards(True)
                    counts["hole_shows"] += 1
                    continue
                break
            if not state.can_burn_card():
                raise DifferentialFailure(
                    f"event {event_index}: PokerKit cannot burn before {event['street']}; "
                    f"status={state.status} street_index={state.street_index} "
                    f"actor={state.actor_index} statuses={state.statuses} "
                    f"showdown_indices={list(state.showdown_indices)} "
                    f"can_show={state.can_show_or_muck_hole_cards()}"
                )
            burn = state.burn_card(event["burn"])
            require_equal(f"event {event_index} burn", repr(burn.card), event["burn"])
            if not state.can_deal_board():
                raise DifferentialFailure(
                    f"event {event_index}: PokerKit cannot deal {event['street']}"
                )
            dealt = state.deal_board("".join(event["cards"]))
            require_equal(
                f"event {event_index} dealt cards",
                card_codes(dealt.cards),
                event["cards"],
            )
            expected_board.extend(event["cards"])
            rust_street_contributions = [0] * player_count
            require_equal(
                f"event {event_index} public board",
                public_board(state),
                expected_board,
            )
            counts["board_events"] += 1
            counts["board_snapshots"] += 1
        else:
            raise DifferentialFailure(f"unknown trace event {event_type!r}")

    require_equal("final board (Rust trace)", expected_board, trace["final_board"])

    rust_pots = canonical_rust_pots(trace["pots"], rust_street_contributions)
    # Showing/mucking and hand killing are intentionally manual. Querying here
    # preserves every seat that was eligible at showdown; PokerKit otherwise
    # removes losing hands before its public ``pots`` iterator is inspected.
    pokerkit_pots = [
        {
            "amount": int(pot.amount),
            "eligible": tuple(
                sorted(
                    pokerkit_to_rust_seat(int(value), player_count)
                    for value in pot.player_indices
                )
            ),
        }
        for pot in state.pots
    ]
    require_equal(
        "side-pot amounts and eligible seats",
        pokerkit_pots,
        [
            {"amount": pot["amount"], "eligible": pot["eligible"]}
            for pot in rust_pots
        ],
    )
    counts["pot_layers"] += len(rust_pots)
    if len(rust_pots) > 1:
        counts["side_pot_traces"] += 1

    while state.can_show_or_muck_hole_cards():
        state.show_or_muck_hole_cards(True)
    while state.can_kill_hand():
        state.kill_hand()

    pushed: list[dict[str, Any]] = []
    while state.can_push_chips():
        operation = state.push_chips()
        if not isinstance(operation, ChipsPushing):
            raise DifferentialFailure("PokerKit returned a non-push operation")
        pushed.append(
            {
                "amount": int(sum(operation.amounts)),
                "winners": tuple(
                    sorted(
                        pokerkit_to_rust_seat(index, player_count)
                        for index, amount in enumerate(operation.amounts)
                        if amount > 0
                    )
                ),
            }
        )
    rust_awards = canonical_awards(rust_pots)
    require_equal(
        "pot awards and winner seats",
        canonical_awards(pushed),
        rust_awards,
    )
    counts["award_checks"] += len(pushed)

    while state.can_pull_chips():
        state.pull_chips()

    require_equal("final board", public_board(state), trace["final_board"])
    require_equal(
        "final stacks",
        stacks_in_rust_order(state, player_count),
        trace["final_stacks"],
    )
    require_equal(
        "final chip conservation",
        sum(state.stacks),
        sum(trace["starting_stacks"]),
    )
    counts["final_stack_checks"] += 1
    counts["traces"] += 1
    if len(trace["final_board"]) == 5:
        counts["runouts_to_river"] += 1
    if not trace["events"] or all(
        event["type"] != "action" for event in trace["events"]
    ):
        counts["zero_action_traces"] += 1


def default_generator() -> Path:
    crate_root = Path(__file__).resolve().parent.parent
    workspace_root = crate_root.parent.parent
    suffix = ".exe" if sys.platform == "win32" else ""
    return workspace_root / "target" / "release" / (
        "generate_pokerkit_traces" + suffix
    )


def parse_args() -> argparse.Namespace:
    parser = argparse.ArgumentParser(
        description="Replay deterministic PokerLab hands through PokerKit 0.7.4."
    )
    parser.add_argument("--traces", type=int, default=1_000)
    parser.add_argument("--start-trace", type=int, default=0)
    parser.add_argument("--seed", type=int, default=20_260_817)
    parser.add_argument(
        "--minimum-stack",
        type=int,
        default=1,
        help="clamp generated stacks; the acceptance run uses the default 1",
    )
    parser.add_argument("--generator", type=Path, default=default_generator())
    parser.add_argument("--progress-every", type=int, default=10_000)
    return parser.parse_args()


def main() -> int:
    args = parse_args()
    if args.traces <= 0:
        raise SystemExit("--traces must be positive")
    if args.start_trace < 0:
        raise SystemExit("--start-trace must be non-negative")
    if args.minimum_stack <= 0:
        raise SystemExit("--minimum-stack must be positive")
    version = importlib.metadata.version("pokerkit")
    if version != EXPECTED_POKERKIT_VERSION:
        raise SystemExit(
            f"PokerKit {EXPECTED_POKERKIT_VERSION} is required; found {version}"
        )
    generator = args.generator.resolve()
    if not generator.is_file():
        raise SystemExit(
            f"generator not found: {generator}\n"
            "Build it with: cargo build --release -p poker-engine "
            "--bin generate_pokerkit_traces"
        )

    command = [
        str(generator),
        "--traces",
        str(args.traces),
        "--start-trace",
        str(args.start_trace),
        "--seed",
        str(args.seed),
        "--minimum-stack",
        str(args.minimum_stack),
    ]
    started = time.perf_counter()
    process = subprocess.Popen(
        command,
        stdout=subprocess.PIPE,
        stderr=subprocess.PIPE,
        text=True,
        encoding="utf-8",
        bufsize=1024 * 1024,
    )
    assert process.stdout is not None
    counts: Counter[str] = Counter()
    try:
        for line_number, line in enumerate(process.stdout, 1):
            trace = json.loads(line)
            try:
                replay_trace(trace, counts)
            except Exception as error:
                process.kill()
                print(
                    "FAIL "
                    f"trace_id={trace.get('trace_id')} seed={trace.get('seed')} "
                    f"event_count={len(trace.get('events', []))}: {error}",
                    file=sys.stderr,
                )
                print(
                    "COUNTEREXAMPLE_JSON="
                    + json.dumps(trace, separators=(",", ":"), sort_keys=True),
                    file=sys.stderr,
                )
                return 1
            if args.progress_every > 0 and line_number % args.progress_every == 0:
                elapsed = time.perf_counter() - started
                print(
                    f"progress traces={line_number} actions={counts['actions']} "
                    f"elapsed_s={elapsed:.2f}",
                    file=sys.stderr,
                    flush=True,
                )
    finally:
        if process.stdout:
            process.stdout.close()

    stderr = process.stderr.read() if process.stderr else ""
    return_code = process.wait()
    if return_code != 0:
        print(
            f"trace generator exited with {return_code}: {stderr.strip()}",
            file=sys.stderr,
        )
        return 2
    require_equal("generated trace count", counts["traces"], args.traces)

    elapsed = time.perf_counter() - started
    summary = {
        "status": "PASS",
        "pokerkit": version,
        "minimum_stack": args.minimum_stack,
        "seed": args.seed,
        "start_trace": args.start_trace,
        "trace_definition": TRACE_DEFINITION,
        "elapsed_seconds": round(elapsed, 3),
        "traces": counts["traces"],
        "actions": counts["actions"],
        "folds": counts["actions_fold"],
        "checks": counts["actions_check"],
        "calls": counts["actions_call"],
        "raises": counts["actions_raise_to"],
        "board_events": counts["board_events"],
        "runouts_to_river": counts["runouts_to_river"],
        "canonical_pot_layers": counts["pot_layers"],
        "side_pot_traces": counts["side_pot_traces"],
        "actor_checks": counts["actor_checks"],
        "street_checks": counts["street_checks"],
        "stack_snapshots": counts["stack_snapshots"],
        "pot_snapshots": counts["pot_snapshots"],
        "board_snapshots": counts["board_snapshots"],
        "award_checks": counts["award_checks"],
        "final_stack_checks": counts["final_stack_checks"],
        "street_closure_snapshots_excluded": counts[
            "street_closure_snapshots_excluded"
        ],
        "zero_action_traces": counts["zero_action_traces"],
        "pokerkit_terminal_noop_checks": counts[
            "pokerkit_terminal_noop_checks"
        ],
        "representation_exclusions": [
            "one-contributor unmatched-bet layers are returned by PokerKit and canonicalized out",
            "uncontested PokerKit pushes report opponent chips only; the winner's retained wager is subtracted from the Rust award view",
            "adjacent Rust layers with identical eligible seats are merged as PokerKit documents",
            "contributor membership is not exposed by PokerKit ChipsPushing and is not compared",
            "award values are aggregated by winner set because PokerKit may recompute pot boundaries after hand killing",
            "PokerKit-only terminal zero-cost checks are normalized when exactly one active player has chips and no raise is possible",
            "post-action snapshots at street closure are deferred to board/final checks because automatic refund timing differs",
        ],
    }
    print(json.dumps(summary, indent=2, sort_keys=True))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
