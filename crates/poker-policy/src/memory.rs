//! What a careful player remembers about the others: public betting only.

use crate::icm::MAX_SEATS;
use poker_engine::{CompletedBetting, PlayerAction, Street};

/// Betting tallies of one seat across the hands completed in a tournament.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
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
        for (seat, stack) in remaining.iter().enumerate() {
            self.seats[seat].hands += u16::from(*stack > 0);
        }
        for (seat, blind) in [
            (hand.small_blind_seat, hand.small_blind),
            (hand.big_blind_seat, hand.big_blind),
        ] {
            remaining[seat] = remaining[seat].saturating_sub(blind);
        }

        let mut entered = [false; MAX_SEATS];
        let mut raised = [false; MAX_SEATS];
        let mut jammed = [false; MAX_SEATS];
        let mut street = Street::Preflop;
        let mut raises = 0u32;
        for record in hand.actions {
            if record.street != street {
                street = record.street;
                raises = 0;
            }
            let seat = record.seat;
            let tally = &mut self.seats[seat];
            let is_raise = matches!(record.action, PlayerAction::RaiseTo(_));
            if street == Street::Preflop {
                entered[seat] |= !matches!(record.action, PlayerAction::Fold | PlayerAction::Check);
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
        for seat in 0..MAX_SEATS {
            self.seats[seat].entered += u16::from(entered[seat]);
            self.seats[seat].raised += u16::from(raised[seat]);
            self.seats[seat].jammed += u16::from(jammed[seat]);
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
    }

    #[test]
    fn an_unknown_player_looks_average() {
        let read = TableMemory::new().read(4);
        assert!((read[0] - 0.30).abs() < 1e-6);
        assert_eq!(read[READ_LEN - 1], 0.0);
    }
}
