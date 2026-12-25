//! One rule for the blinds of the players who are not there.
//!
//! Whoever leaves a table goes on losing blinds: the table checks or folds for them. In
//! self-play nobody ever leaves, so when only such players are left to speak the network
//! still folds many of the hands with which it would win those blinds for nothing. The rule:
//! before the flop, if nobody has entered and everybody who is left to speak has done
//! nothing but check and fold for a dozen hands or more, it raises as little as it can.
//!
//! Those hands are counted in a row, so it also knows who leaves in the middle of a
//! tournament, and it forgets it as soon as they play again. The network does not see that
//! count. A model plays with the rule if its manifest says so.

use crate::features::{action_index, CHECK_OR_CALL};
use crate::memory::TableMemory;
use poker_engine::{Observation, PlayerAction, SeatState, Street};

/// How a manifest names the rule. If it changes, so does its name.
pub const ABSENT_RULE_VERSION: &str = "absent_rule.v1";

/// Hands in a row that somebody has to be idle before it is said to be absent.
const HANDS: u16 = 12;

/// The raise that the rule makes in this decision, as an output of the network, if it is
/// about it. With too few chips for the smallest raise it is to go all in.
pub fn takes_the_blinds(observation: &Observation, memory: &TableMemory) -> Option<usize> {
    let mut before = observation.action_history.iter();
    if observation.street != Street::Preflop
        || !before.all(|record| record.action == PlayerAction::Fold)
    {
        return None;
    }
    // Nobody has entered, so all the others who are still in the hand are left to speak.
    let mut left = 0;
    for player in &observation.players {
        match player.state {
            SeatState::Folded | SeatState::Eliminated => {}
            _ if player.seat == observation.acting_seat => {}
            SeatState::InHand if memory.seat(player.seat).idle >= HANDS => left += 1,
            // Somebody who is there, or whose last chips are already in the pot.
            SeatState::InHand | SeatState::AllIn => return None,
        }
    }
    let options = observation.legal_actions.iter().filter_map(action_index);
    let raises = options.filter(|index| *index > CHECK_OR_CALL);
    raises.min().filter(|_| left > 0)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::features::{action_at, ACTION_COUNT, FOLD};
    use poker_engine::{Tournament, TournamentConfig};

    /// Six players. Those of `away` leave after so many hands, and the others call every
    /// blind and no raise. Each decision goes to `see`, with the hands that were dealt
    /// before, and it may choose another action, as an output of the network.
    fn play(
        away: [Option<u64>; 6],
        hands: u64,
        mut see: impl FnMut(&Observation, &TableMemory, u64) -> Option<usize>,
    ) -> Tournament {
        let names = (0..6).map(|seat| format!("P{seat}")).collect();
        let mut game = Tournament::new(TournamentConfig::default(), names, 7).unwrap();
        let mut memory = TableMemory::new();
        for dealt in 0..hands {
            if game.start_next_hand().is_err() {
                break;
            }
            while let Some(seat) = game.current_actor() {
                let observation = game.observation(seat).unwrap();
                let other = see(&observation, &memory, dealt);
                let options = &observation.legal_actions;
                let gone = away[seat].is_some_and(|after| dealt >= after);
                let action = if let Some(index) = other {
                    action_at(options, index).unwrap().action
                } else if observation.to_call == 0 {
                    PlayerAction::Check
                } else if gone || observation.current_bet > observation.big_blind {
                    PlayerAction::Fold
                } else {
                    PlayerAction::Call
                };
                game.apply_action(seat, action).unwrap();
            }
            memory.record(&game.completed_betting().unwrap());
        }
        game
    }

    #[test]
    fn it_takes_the_blinds_of_whoever_left_in_the_middle_of_a_tournament() {
        let away = [None, Some(9), Some(9), Some(9), Some(9), Some(9)];
        let mut first = None;
        let mut taken = 0;
        play(away, 60, |observation, memory, dealt| {
            let raise = takes_the_blinds(observation, memory);
            if observation.acting_seat != 0 {
                // The others could be raising against the one who is there.
                assert_eq!(raise, None);
                return None;
            }
            // From then on whenever it speaks: nobody else ever enters.
            assert_eq!(raise.is_some(), dealt >= 21, "{dealt}");
            if let Some(index) = raise {
                first = first.or(Some(dealt));
                taken += 1;
                let action = action_at(&observation.legal_actions, index).unwrap().action;
                let smallest = observation.minimum_raise_to.unwrap();
                assert_eq!(action, PlayerAction::RaiseTo(smallest));
            }
            raise
        });
        assert_eq!(first, Some(21));
        assert!(taken > 25, "{taken}");
    }

    #[test]
    fn somebody_who_is_there_is_not_taken_for_absent() {
        // Seat 3 never leaves, and seat 5 does it too late for anybody to notice.
        let away = [None, Some(0), Some(0), None, Some(0), Some(50)];
        let mut taken = 0;
        play(away, 60, |observation, memory, dealt| {
            let raise = takes_the_blinds(observation, memory);
            let left = |seat: usize| {
                seat != observation.acting_seat
                    && observation.players[seat].state == SeatState::InHand
            };
            let entered = observation.current_bet > observation.big_blind
                || observation.pot > observation.small_blind + observation.big_blind;
            if raise.is_some() {
                taken += 1;
                assert!(dealt >= 12 && !entered && !left(0) && !left(3) && !left(5));
                assert!([1, 2, 4].into_iter().any(left));
            }
            // They are there, and they play one hand in three.
            let folds = !(dealt + observation.acting_seat as u64).is_multiple_of(3);
            (observation.to_call > 0 && folds).then_some(FOLD)
        });
        assert!(taken > 10, "{taken}");
    }

    #[test]
    fn with_few_chips_it_goes_all_in_and_later_in_the_hand_it_says_nothing() {
        let config = TournamentConfig::default;
        let names = || (0..3).map(|seat| format!("P{seat}")).collect::<Vec<_>>();
        let mut memory = TableMemory::new();
        let mut game = Tournament::new(config(), names(), 1).unwrap();
        // Twelve hands in which the other two never do anything.
        for _ in 0..12 {
            game.start_next_hand().unwrap();
            while let Some(seat) = game.current_actor() {
                let observation = game.observation(seat).unwrap();
                let action = if seat != 0 && observation.to_call > 0 {
                    PlayerAction::Fold
                } else if observation.to_call > 0 {
                    PlayerAction::RaiseTo(observation.minimum_raise_to.unwrap())
                } else {
                    PlayerAction::Check
                };
                game.apply_action(seat, action).unwrap();
            }
            memory.record(&game.completed_betting().unwrap());
        }
        assert_eq!([1, 2].map(|seat| memory.seat(seat).idle), [12, 12]);
        let mut seen = 0;
        for button in 0..6 {
            // Seat 0 has a blind and a half.
            let mut game =
                Tournament::new_with_stacks(config(), names(), vec![30, 1_500, 1_500], button)
                    .unwrap();
            game.start_next_hand().unwrap();
            let seat = game.current_actor().unwrap();
            let observation = game.observation(seat).unwrap();
            let raise = takes_the_blinds(&observation, &memory);
            if seat == 0 && observation.big_blind_seat != 0 {
                seen += 1;
                assert_eq!(raise, Some(ACTION_COUNT - 1));
            }
            // Somebody calls: it is over, whoever is next.
            if raise.is_some() {
                continue;
            }
            game.apply_action(seat, PlayerAction::Call).unwrap();
            while let Some(seat) = game.current_actor() {
                let observation = game.observation(seat).unwrap();
                assert_eq!(takes_the_blinds(&observation, &memory), None);
                let check = observation.to_call == 0;
                let action = if check {
                    PlayerAction::Check
                } else {
                    PlayerAction::Call
                };
                game.apply_action(seat, action).unwrap();
            }
        }
        assert!(seen > 0);
    }
}
