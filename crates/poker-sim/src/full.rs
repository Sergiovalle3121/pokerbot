//! A table of three, four or five without a tournament, shown to a network as if it were one of
//! six where the first ones have already folded.
//!
//! It is the same hand, but for the cards that those would have had. The networks practised with
//! six more than with anything else, and with fewer almost always near the prizes, where they
//! have to fold more. The program of the owner may show them such a table in this way: that is
//! `escritorio/nucleo/llena.mjs`, and this is the same thing, so that a rival can practise against
//! it. Whoever changes one of them has to change the other: `golden/full.mjs` writes what that one
//! does in some hands, and a test at the end of this file says whether this one agrees.
//!
//! With two it cannot be done, because then it is the button who posts the small blind. In a
//! tournament neither, because with six the prizes are others. And there cannot be an ante: the
//! program takes it away before this. A deep hand is shown as [`crate::deep`] says after this.

use poker_engine::{ActionRecord, Observation, ObservedPlayer, PlayerAction, SeatState, Street};
use poker_policy::memory::TableMemory;

/// Seats of the table that is shown.
const SEATS: usize = 6;

/// The hand at the table of six, and what is remembered of who sits there.
pub struct Full {
    pub observation: Observation,
    pub memory: TableMemory,
}

/// The same hand at a table of six, or none if it cannot be shown like that: the small blind has
/// the first seat and the big one the second. After them come those who are missing, who have
/// folded, and the button is the last one.
pub fn seated(real: &Observation, memory: &TableMemory) -> Option<Full> {
    let seats = real.players.len();
    let order: Vec<usize> = (0..seats)
        .map(|step| (real.small_blind_seat + step) % seats)
        .filter(|seat| real.players[*seat].state != SeatState::Eliminated)
        .collect();
    let blinds = order.get(1) == Some(&real.big_blind_seat);
    if !(3..SEATS).contains(&order.len()) || !blinds || order.last() != Some(&real.button) {
        return None;
    }
    let missing = SEATS - order.len();
    let place = |seat: usize| {
        let step = order.iter().position(|one| *one == seat);
        let step = step.expect("whoever plays has a seat");
        step + if step < 2 { 0 } else { missing }
    };

    // Those who are missing have as much as the one in the middle.
    let mut chips: Vec<u64> = order
        .iter()
        .map(|seat| real.players[*seat].stack + real.players[*seat].total_contribution)
        .collect();
    chips.sort_unstable();
    let usual = chips[chips.len() / 2];
    let mut players: Vec<ObservedPlayer> = (0..SEATS)
        .map(|seat| ObservedPlayer {
            seat,
            name: String::new(),
            stack: usual,
            state: SeatState::Folded,
            street_contribution: 0,
            total_contribution: 0,
            is_button: false,
        })
        .collect();
    let mut tallies = std::array::from_fn(|_| Default::default());
    for seat in order.iter().copied() {
        let there = place(seat);
        players[there] = ObservedPlayer {
            seat: there,
            ..real.players[seat].clone()
        };
        tallies[there] = memory.seat(seat).clone();
    }

    let history = &real.action_history;
    let posted = history
        .first()
        .map_or(real.pot, |first| first.pot_after - first.paid);
    let folds = (0..missing).map(|step| ActionRecord {
        sequence: step as u64,
        street: Street::Preflop,
        seat: 2 + step,
        action: PlayerAction::Fold,
        paid: 0,
        bet_to: 0,
        pot_after: posted,
        full_raise: false,
        decision_model_hash: None,
        decision_latency_micros: None,
    });
    let played = history.iter().map(|record| ActionRecord {
        sequence: record.sequence + missing as u64,
        seat: place(record.seat),
        ..record.clone()
    });
    let observation = Observation {
        acting_seat: place(real.acting_seat),
        button: SEATS - 1,
        small_blind_seat: 0,
        big_blind_seat: 1,
        players_remaining: SEATS,
        players,
        action_history: folds.chain(played).collect(),
        ..real.clone()
    };
    Some(Full {
        observation,
        memory: TableMemory::counted(tallies),
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::deep::{
        shown,
        tests::{digest, Case},
    };
    use poker_engine::LegalAction;
    use poker_policy::features::{encode_with_strength, FEATURE_COUNT};
    use poker_policy::memory::SeatTally;
    use poker_policy::strength::hand_strength;

    /// What a network that sees this hand is given, also if it is deep, and what it can answer.
    fn row(seen: &Observation, memory: &TableMemory) -> ([u8; FEATURE_COUNT], Vec<LegalAction>) {
        let strength = hand_strength(seen.hero_hole_cards, &seen.board).unwrap();
        let mut row = [0; FEATURE_COUNT];
        match shown(seen) {
            Some(deep) => {
                deep.encode(memory, &strength, &mut row).unwrap();
                (row, deep.options)
            }
            None => {
                encode_with_strength(seen, memory, &strength, &mut row).unwrap();
                (row, seen.legal_actions.clone())
            }
        }
    }

    #[test]
    fn a_table_is_filled_as_in_the_program_of_the_owner() {
        let cases = include_str!("../golden/full.jsonl").lines();
        let mut deep = 0;
        for (number, line) in cases.enumerate() {
            let case: Case = serde_json::from_str(line).unwrap();
            let real = case.played();
            let full = seated(&real, &TableMemory::new()).expect("some of them are missing");
            let (seen, options) = row(&full.observation, &full.memory);
            assert_eq!(digest(&seen), case.inputs, "what is seen of hand {number}");
            case.check(&options, &seen, &format!("hand {number}"));
            deep += usize::from(shown(&full.observation).is_some());
        }
        assert!((50..150).contains(&deep), "{deep} of them are deep");
    }

    /// The same hand played by six, where those who are missing fold before anybody else speaks.
    #[test]
    fn it_is_what_is_seen_when_the_first_ones_of_six_have_folded() {
        for line in include_str!("../golden/full.jsonl").lines() {
            let case: Case = serde_json::from_str(line).unwrap();
            let playing = case.stacks.len();
            let first = (case.button + 1) % playing;
            let turned = |step: usize| case.stacks[(first + step) % playing];
            let mut chips = case.stacks.clone();
            chips.sort_unstable();
            let mut six = case.clone();
            six.stacks = (0..2).map(turned).collect();
            six.stacks.resize(SEATS - playing + 2, chips[playing / 2]);
            six.stacks.extend((2..playing).map(turned));
            six.button = SEATS - 1;
            six.actions = vec!["fold".into(); SEATS - playing];
            six.actions.extend(case.actions.iter().cloned());

            let mut there = six.played();
            let full = seated(&case.played(), &TableMemory::new()).unwrap();
            // Only the names are of the table where it is played, and what nobody else counts.
            for player in &mut there.players {
                player.name.clear();
            }
            assert_eq!(full.observation, there);
        }
    }

    #[test]
    fn each_one_keeps_what_is_remembered_of_him() {
        let case: Case =
            serde_json::from_str(include_str!("../golden/full.jsonl").lines().next().unwrap())
                .unwrap();
        let real = case.played();
        let tallies = std::array::from_fn(|seat| SeatTally {
            hands: 10 + seat as u16,
            ..SeatTally::default()
        });
        let full = seated(&real, &TableMemory::counted(tallies)).unwrap();
        let playing = real.players.len();
        for seat in 0..SEATS {
            let missing = (2..2 + SEATS - playing).contains(&seat);
            let step = if seat < 2 {
                seat
            } else {
                seat + playing - SEATS
            };
            let hands = if missing {
                0
            } else {
                10 + ((real.small_blind_seat + step) % playing) as u16
            };
            assert_eq!(full.memory.seat(seat).hands, hands, "seat {seat}");
        }
    }

    #[test]
    fn the_others_are_shown_as_they_are() {
        let line = include_str!("../golden/full.jsonl").lines().next().unwrap();
        let hand = |players: usize| {
            let mut case: Case = serde_json::from_str(line).unwrap();
            case.stacks = vec![2_000; players];
            case.button = 0;
            case.preflop()
        };
        let nobody = TableMemory::new();
        assert!((3..6).all(|players| seated(&hand(players), &nobody).is_some()));
        assert!([2, 6]
            .into_iter()
            .all(|players| seated(&hand(players), &nobody).is_none()));
        // The button or a blind where nobody is.
        let mut moved = hand(4);
        moved.button = 3;
        assert!(seated(&moved, &nobody).is_none());
        let mut moved = hand(4);
        moved.big_blind_seat = 3;
        assert!(seated(&moved, &nobody).is_none());
    }
}
