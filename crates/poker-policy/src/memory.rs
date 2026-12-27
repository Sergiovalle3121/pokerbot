//! What a careful player remembers about the others: public betting only.

use crate::features::quantise;
use crate::icm::MAX_SEATS;
use poker_engine::{CompletedBetting, PlayerAction, Street};
use serde::{Deserialize, Serialize};

/// Betting tallies of one seat across the hands completed in a tournament.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct SeatTally {
    pub hands: u16,
    /// Hands with voluntary money before the flop.
    pub entered: u16,
    /// Hands raised before the flop.
    pub raised: u16,
    /// Decisions facing a raise before the flop, and how they ended.
    pub faced_raise: u16,
    pub folded_to_raise: u16,
    pub reraised: u16,
    /// Decisions after the flop, bets among them, and responses to a bet.
    pub later_actions: u16,
    pub later_bets: u16,
    pub faced_bet: u16,
    pub folded_to_bet: u16,
    /// Hands in which the seat itself bet or raised all of its chips.
    pub jammed: u16,
    /// Hands in a row, up to the last one, in which all that it did was to check or to fold.
    /// The network does not see it: it is for [`crate::absent_rule`].
    pub idle: u16,
    /// Times that it opened the flop or the turn with the smallest bet and somebody raised it on
    /// that street. The network does not see it either: whoever makes that bet with nothing, as
    /// `reads.py` does, has to stop when they notice.
    pub punished: u16,
}

/// Opponent model shared by every policy at a table.
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct TableMemory {
    seats: [SeatTally; MAX_SEATS],
    last_hand: u64,
}

pub const READ_LEN: usize = 8;

impl TableMemory {
    pub fn new() -> Self {
        Self::default()
    }

    /// For whoever has counted all that on its own, with one for each seat.
    pub fn counted(seats: [SeatTally; MAX_SEATS]) -> Self {
        Self {
            seats,
            last_hand: 0,
        }
    }

    pub fn seat(&self, seat: usize) -> &SeatTally {
        &self.seats[seat]
    }

    /// Adds a completed hand. Repeated calls for the same hand are ignored, so
    /// callers may simply offer the latest one before every decision.
    pub fn record(&mut self, hand: &CompletedBetting<'_>) {
        if hand.hand_number <= self.last_hand || hand.starting_stacks.len() > MAX_SEATS {
            return;
        }
        self.last_hand = hand.hand_number;

        let mut remaining = [0u64; MAX_SEATS];
        remaining[..hand.starting_stacks.len()].copy_from_slice(&hand.starting_stacks);
        for (seat, stack) in remaining.iter_mut().enumerate() {
            self.seats[seat].hands += u16::from(*stack > 0);
            *stack = stack.saturating_sub(hand.ante);
        }
        for (seat, blind) in [
            (hand.small_blind_seat, hand.small_blind),
            (hand.big_blind_seat, hand.big_blind),
        ] {
            remaining[seat] = remaining[seat].saturating_sub(blind);
        }

        let mut played = [false; MAX_SEATS];
        let mut entered = [false; MAX_SEATS];
        let mut raised = [false; MAX_SEATS];
        let mut jammed = [false; MAX_SEATS];
        let mut street = Street::Preflop;
        let mut raises = 0u32;
        // Who opened this street with the smallest bet, until somebody raises it.
        let mut small: Option<usize> = None;
        for record in hand.actions {
            if record.street != street {
                street = record.street;
                raises = 0;
                small = None;
            }
            let seat = record.seat;
            if let PlayerAction::RaiseTo(amount) = record.action {
                if let Some(first) = small.take() {
                    self.seats[first].punished += 1;
                } else if raises == 0
                    && matches!(street, Street::Flop | Street::Turn)
                    && amount <= hand.big_blind
                {
                    small = Some(seat);
                }
            }
            let tally = &mut self.seats[seat];
            let is_raise = matches!(record.action, PlayerAction::RaiseTo(_));
            let plays = !matches!(record.action, PlayerAction::Fold | PlayerAction::Check);
            played[seat] |= plays;
            if street == Street::Preflop {
                entered[seat] |= plays;
                raised[seat] |= is_raise;
                if raises > 0 {
                    tally.faced_raise += 1;
                    tally.folded_to_raise += u16::from(record.action == PlayerAction::Fold);
                    tally.reraised += u16::from(is_raise);
                }
            } else {
                tally.later_actions += 1;
                tally.later_bets += u16::from(is_raise);
                if raises > 0 {
                    tally.faced_bet += 1;
                    tally.folded_to_bet += u16::from(record.action == PlayerAction::Fold);
                }
            }
            raises += u32::from(is_raise);
            remaining[seat] = remaining[seat].saturating_sub(record.paid);
            jammed[seat] |= is_raise && remaining[seat] == 0;
        }
        for (seat, tally) in self.seats.iter_mut().enumerate() {
            tally.entered += u16::from(entered[seat]);
            tally.raised += u16::from(raised[seat]);
            tally.jammed += u16::from(jammed[seat]);
            if played[seat] {
                tally.idle = 0;
            } else if hand
                .starting_stacks
                .get(seat)
                .is_some_and(|stack| *stack > 0)
            {
                tally.idle += 1;
            }
        }
    }

    /// Smoothed frequencies in `[0, 1]`, ending with the sample's weight. The
    /// priors describe an ordinary six-handed player, so an unknown opponent
    /// looks average rather than extreme.
    pub fn read(&self, seat: usize) -> [f32; READ_LEN] {
        let tally = &self.seats[seat];
        let rate = |hits: u16, tries: u16, prior: f32| {
            const PRIOR_WEIGHT: f32 = 6.0;
            (f32::from(hits) + prior * PRIOR_WEIGHT) / (f32::from(tries) + PRIOR_WEIGHT)
        };
        let hands = f32::from(tally.hands);
        [
            rate(tally.entered, tally.hands, 0.30),
            rate(tally.raised, tally.hands, 0.20),
            rate(tally.reraised, tally.faced_raise, 0.15),
            rate(tally.folded_to_raise, tally.faced_raise, 0.60),
            rate(tally.later_bets, tally.later_actions, 0.35),
            rate(tally.folded_to_bet, tally.faced_bet, 0.45),
            rate(tally.jammed, tally.hands, 0.08),
            hands / (hands + 15.0),
        ]
    }

    /// The same as a network sees it.
    pub fn seen(&self, seat: usize) -> [u8; READ_LEN] {
        self.read(seat).map(quantise)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use poker_engine::ActionRecord;

    fn record(street: Street, seat: usize, action: PlayerAction, paid: u64) -> ActionRecord {
        ActionRecord {
            sequence: 0,
            street,
            seat,
            action,
            paid,
            bet_to: 0,
            pot_after: 0,
            full_raise: false,
            decision_model_hash: None,
            decision_latency_micros: None,
        }
    }

    #[test]
    fn tallies_follow_public_betting() {
        let actions = [
            record(Street::Preflop, 0, PlayerAction::RaiseTo(60), 60),
            record(Street::Preflop, 1, PlayerAction::Fold, 0),
            record(Street::Preflop, 2, PlayerAction::RaiseTo(180), 160),
            record(Street::Preflop, 0, PlayerAction::Call, 120),
            record(Street::Flop, 2, PlayerAction::Check, 0),
            record(Street::Flop, 0, PlayerAction::RaiseTo(1_320), 1_320),
            record(Street::Flop, 2, PlayerAction::Fold, 0),
        ];
        let hand = CompletedBetting {
            hand_number: 1,
            small_blind_seat: 1,
            big_blind_seat: 2,
            small_blind: 10,
            big_blind: 20,
            ante: 0,
            starting_stacks: vec![1_500, 1_500, 1_500],
            actions: &actions,
        };
        let mut memory = TableMemory::new();
        memory.record(&hand);
        memory.record(&hand);
        let opener = memory.seat(0);
        assert_eq!((opener.hands, opener.entered, opener.raised), (1, 1, 1));
        assert_eq!((opener.faced_raise, opener.folded_to_raise), (1, 0));
        assert_eq!((opener.later_actions, opener.later_bets), (1, 1));
        assert_eq!(opener.jammed, 1);
        let blind = memory.seat(1);
        assert_eq!((blind.entered, blind.folded_to_raise), (0, 1));
        let defender = memory.seat(2);
        assert_eq!((defender.reraised, defender.jammed), (1, 0));
        assert_eq!((defender.faced_bet, defender.folded_to_bet), (1, 1));
        assert_eq!(memory.seat(3).hands, 0);
        assert_eq!(
            [0, 1, 2, 3].map(|seat| memory.seat(seat).idle),
            [0, 1, 0, 0]
        );
    }

    #[test]
    fn whoever_has_paid_an_ante_goes_all_in_with_the_rest() {
        let mut memory = TableMemory::new();
        let mut jammed = |hand_number, stacks: [u64; 3], all: u64| {
            memory.record(&CompletedBetting {
                hand_number,
                small_blind_seat: 1,
                big_blind_seat: 2,
                small_blind: 10,
                big_blind: 20,
                ante: 5,
                starting_stacks: stacks.to_vec(),
                actions: &[record(Street::Preflop, 0, PlayerAction::RaiseTo(all), all)],
            });
            [0, 1, 2].map(|seat| (memory.seat(seat).hands, memory.seat(seat).jammed))
        };
        assert_eq!(jammed(1, [900; 3], 895), [(1, 1), (1, 0), (1, 0)]);
        assert_eq!(jammed(2, [900; 3], 890), [(2, 1), (2, 0), (2, 0)]);
        // The ante was all that the big blind had, but it was dealt in.
        assert_eq!(jammed(3, [900, 900, 4], 895), [(3, 2), (3, 0), (3, 0)]);
    }

    #[test]
    fn whoever_only_checks_and_folds_is_idle_until_they_play_again() {
        let mut memory = TableMemory::new();
        let mut idle = |hand_number, actions: &[ActionRecord], stacks: [u64; 3]| {
            memory.record(&CompletedBetting {
                hand_number,
                small_blind_seat: 1,
                big_blind_seat: 2,
                small_blind: 10,
                big_blind: 20,
                ante: 0,
                starting_stacks: stacks.to_vec(),
                actions,
            });
            [0, 1, 2].map(|seat| memory.seat(seat).idle)
        };
        let folds = |seat| record(Street::Preflop, seat, PlayerAction::Fold, 0);
        let checks = |street, seat| record(street, seat, PlayerAction::Check, 0);
        // The big blind has nothing to do when the others fold, and it was dealt in.
        assert_eq!(idle(1, &[folds(0), folds(1)], [900; 3]), [1, 1, 1]);
        // To check on the way to the river is not to play either.
        let calls = record(Street::Preflop, 1, PlayerAction::Call, 10);
        let all = [
            folds(0),
            calls,
            checks(Street::Preflop, 2),
            checks(Street::Flop, 1),
        ];
        assert_eq!(idle(2, &all, [900; 3]), [2, 0, 2]);
        // To bet in a hand that was seen for nothing is.
        let bets = record(Street::Turn, 2, PlayerAction::RaiseTo(40), 40);
        assert_eq!(idle(3, &[folds(0), bets], [900; 3]), [3, 1, 0]);
        // Who has no chips left is not dealt in.
        assert_eq!(idle(4, &[folds(0)], [900, 0, 900]), [4, 1, 1]);
    }

    #[test]
    fn a_small_bet_is_punished_when_somebody_raises_it_on_its_street() {
        let bets =
            |street, seat, amount| record(street, seat, PlayerAction::RaiseTo(amount), amount);
        let calls = |street, seat| record(street, seat, PlayerAction::Call, 20);
        let checks = |street, seat| record(street, seat, PlayerAction::Check, 0);
        let mut memory = TableMemory::new();
        let mut punished = |hand_number, actions: &[ActionRecord]| {
            memory.record(&CompletedBetting {
                hand_number,
                small_blind_seat: 1,
                big_blind_seat: 2,
                small_blind: 10,
                big_blind: 20,
                ante: 0,
                starting_stacks: vec![900; 3],
                actions,
            });
            [0, 1, 2].map(|seat| memory.seat(seat).punished)
        };
        use Street::{Flop, Preflop, River, Turn};
        // On the flop, once, whatever happens afterwards.
        let flop = [
            checks(Flop, 1),
            bets(Flop, 0, 20),
            bets(Flop, 1, 80),
            bets(Flop, 0, 200),
            bets(Flop, 1, 500),
        ];
        assert_eq!(punished(1, &flop), [1, 0, 0]);
        // And on the turn, although whoever raises has called one on the flop.
        let turn = [
            bets(Flop, 0, 20),
            calls(Flop, 2),
            checks(Turn, 2),
            bets(Turn, 0, 20),
            bets(Turn, 2, 100),
        ];
        assert_eq!(punished(2, &turn), [2, 0, 0]);
        // Not a larger bet, nor before the flop or on the river, nor on the next street.
        let others: [&[ActionRecord]; 4] = [
            &[bets(Flop, 0, 40), bets(Flop, 1, 120)],
            &[bets(Preflop, 0, 20), bets(Preflop, 1, 60)],
            &[bets(River, 0, 20), bets(River, 1, 60)],
            &[
                bets(Flop, 0, 20),
                calls(Flop, 1),
                bets(Turn, 1, 60),
                bets(Turn, 0, 180),
            ],
        ];
        for (hand, actions) in (3..).zip(others) {
            assert_eq!(punished(hand, actions), [2, 0, 0], "{hand}");
        }
    }

    #[test]
    fn an_unknown_player_looks_average() {
        let read = TableMemory::new().read(4);
        assert!((read[0] - 0.30).abs() < 1e-6);
        assert_eq!(read[READ_LEN - 1], 0.0);
    }
}
