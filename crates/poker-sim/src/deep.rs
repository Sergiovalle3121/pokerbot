//! A deep hand, shown to a network that does not know them as if it were one that it does.
//!
//! The networks learned in tournaments, where three or four players hardly ever have more than 75
//! big blinds each. With more, they enter with any two cards and go all in for many pots. The
//! program of the owner shows them the hand in another way, and plays what they answer: that is
//! `escritorio/nucleo/hondo.mjs`, and this is the same thing, so that a rival can practise against
//! it. Whoever changes one of them has to change the other: `golden/deep.mjs` writes what that one
//! does in some hands, and the test at the end of this file says whether this one agrees.

use std::sync::LazyLock;

use poker_engine::{
    blind_level_for_hand, ActionBucket, LegalAction, Observation, ObservedPlayer, PlayerAction,
    SeatState, Street, TournamentConfig,
};
use poker_policy::features::{
    encode_with_strength, feature_names, EncodeError, ACTION_COUNT, ACTION_ORDER, FEATURE_COUNT,
};
use poker_policy::memory::TableMemory;
use poker_policy::strength::Strength;

/// Big blinds in play that make a hand deep, and how many there seem to be then.
const DEEP: u64 = 75;
const SEEM: u64 = 60;
/// Nobody goes all in for more pots than these.
const POTS: u64 = 3;
/// Before the flop, a pot is large once somebody has put in more big blinds than these.
const LARGE: u64 = 20;
/// After it, a pot is small while there are this many of them left to play for, counting only the
/// chips that there seem to be.
const LEFT: u64 = 4;
/// Raises of the network, from the smallest one to all in.
const SMALLEST: usize = 2;
const ALL_IN: usize = ACTION_COUNT - 1;
/// What each raise in between adds, in hundredths of a percent of the pot once the bet is called.
const SHARES: [u64; 6] = [3_300, 5_000, 7_500, 10_000, 15_000, 20_000];

/// A deep hand as the network sees it.
pub struct Shown {
    observation: Observation,
    /// Whether it is the big blind that seems larger, and not the players that seem to have less.
    larger: bool,
    /// What each answer of the network does at the table.
    pub options: Vec<LegalAction>,
}

fn live(player: &ObservedPlayer) -> bool {
    matches!(player.state, SeatState::InHand | SeatState::AllIn)
}

/// The most that the one who acts can play for with somebody, where `chips` are those of each.
fn in_play(observation: &Observation, chips: impl Fn(&ObservedPlayer) -> u64) -> u64 {
    let me = observation.acting_seat;
    let others = observation.players.iter();
    let most = others.filter(|player| player.seat != me && live(player));
    let most = most.map(&chips).max().unwrap_or(0);
    chips(&observation.players[me]).min(most)
}

/// How far each raise of the network gets on this street, as the engine counts it. `minimum` is
/// the smallest one, or none if the chips are not enough for it.
fn raises(hand: &Observation, minimum: Option<u64>) -> [Option<u64>; ACTION_COUNT] {
    let me = &hand.players[hand.acting_seat];
    let (bet, most) = (hand.current_bet, me.street_contribution + me.stack);
    let mut output = [None; ACTION_COUNT];
    let answered = hand.players.iter().any(|player| {
        player.seat != me.seat
            && player.state == SeatState::InHand
            && player.street_contribution + player.stack > bet
    });
    if most <= bet || !answered {
        return output;
    }
    if let Some(minimum) = minimum.filter(|minimum| *minimum <= most) {
        let called = hand.pot + hand.to_call.min(me.stack);
        let sizes = SHARES.map(|share| (bet + (called * share).div_ceil(10_000)).max(minimum));
        let mut before = 0;
        for (index, target) in std::iter::once(minimum).chain(sizes).enumerate() {
            // They go up, so one that is repeated is the same as the one before.
            let target = target.min(most);
            if target > before && target < most {
                output[SMALLEST + index] = Some(target);
            }
            before = target;
        }
    }
    output[ALL_IN] = Some(most);
    output
}

/// The hand that the network has to see instead of this one, or none if it is not deep.
///
/// While the pot is small, nobody seems to have more than 60 big blinds. When it is large it is the
/// big blind that seems larger, so that the pot and what is left to play for keep their proportion.
pub fn shown(real: &Observation) -> Option<Shown> {
    let me = &real.players[real.acting_seat];
    let deep = in_play(real, |player| player.stack + player.total_contribution);
    if deep <= DEEP * real.big_blind {
        return None;
    }
    let called = real.pot + real.to_call.min(me.stack);
    let paid = real.players.iter().map(|player| player.total_contribution);
    let (paid, seem) = (paid.max().unwrap_or(0), SEEM * real.big_blind);
    let larger = if real.street == Street::Preflop {
        paid > LARGE * real.big_blind
    } else {
        seem < paid + LEFT * called
    };
    let mut seen = real.clone();
    let mut minimum = real.minimum_raise_to;
    if larger {
        // The first bet of a street is of a big blind, and so is what a raise adds, at least.
        let blind = deep.div_ceil(SEEM);
        let bet = real.current_bet;
        minimum = minimum.map(|minimum| match bet {
            0 => blind,
            _ => bet + blind.max(minimum - bet),
        });
    } else {
        for player in &mut seen.players {
            let left = seem.saturating_sub(player.total_contribution);
            player.stack = player.stack.min(left);
        }
    }
    let raised = |legal: &&LegalAction| matches!(legal.action, PlayerAction::RaiseTo(_));
    // A raise that did not reach a whole one does not let those who had spoken raise again.
    let may_raise = real.legal_actions.iter().any(|legal| raised(&legal));
    let targets = if may_raise {
        raises(&seen, minimum)
    } else {
        [None; ACTION_COUNT]
    };
    let others = real.legal_actions.iter().filter(|legal| !raised(legal));
    let options: Vec<LegalAction> = others
        .cloned()
        .chain((SMALLEST..ACTION_COUNT).filter_map(|index| {
            targets[index].map(|target| LegalAction {
                bucket: ACTION_ORDER[index],
                action: PlayerAction::RaiseTo(target),
                amount_to: Some(target),
                is_all_in: index == ALL_IN,
            })
        }))
        .collect();
    seen.legal_actions.clone_from(&options);
    if larger {
        // A 60th of the chips in play, without fractions: everything else is 60 times what it is.
        seen.big_blind = deep;
        seen.small_blind = deep / 2;
        for amount in [&mut seen.pot, &mut seen.current_bet, &mut seen.to_call] {
            *amount *= SEEM;
        }
        for player in &mut seen.players {
            player.stack *= SEEM;
            player.street_contribution *= SEEM;
            player.total_contribution *= SEEM;
        }
        for record in &mut seen.action_history {
            record.paid *= SEEM;
            record.bet_to *= SEEM;
            record.pot_after *= SEEM;
        }
    }
    Some(Shown {
        observation: seen,
        larger,
        options: for_real(real, options),
    })
}

/// What the network can answer to the hand that it is shown, in the hand that is being played. If
/// to go all in is for more than three pots, it is the largest of the other raises instead.
fn for_real(real: &Observation, mut options: Vec<LegalAction>) -> Vec<LegalAction> {
    let me = &real.players[real.acting_seat];
    let (bet, most) = (real.current_bet, real.maximum_raise_to);
    let least = real.minimum_raise_to.unwrap_or(most);
    let called = real.pot + real.to_call.min(me.stack);
    let reach = in_play(real, |player| player.street_contribution + player.stack);
    let too_much = reach > DEEP * real.big_blind && reach > bet + POTS * called;
    let mut largest = None;
    for option in &mut options {
        let PlayerAction::RaiseTo(target) = option.action else {
            continue;
        };
        let target = if option.bucket != ActionBucket::AllIn {
            let target = target.max(least).min(most);
            largest = Some(target);
            target
        } else if too_much {
            largest.unwrap_or_else(|| (bet + 2 * called).max(least).min(most))
        } else {
            most
        };
        (option.action, option.amount_to) = (PlayerAction::RaiseTo(target), Some(target));
    }
    options
}

impl Shown {
    /// What [`encode_with_strength`] writes of the hand that the network sees.
    pub fn encode(
        &self,
        memory: &TableMemory,
        strength: &Strength,
        output: &mut [u8; FEATURE_COUNT],
    ) -> Result<(), EncodeError> {
        encode_with_strength(&self.observation, memory, strength, output)?;
        if self.larger {
            // The blinds of the next level seem larger too, and as many times.
            static GROWTH: LazyLock<usize> = LazyLock::new(|| {
                let names = feature_names().iter();
                let at = names
                    .into_iter()
                    .position(|name| name == "next_blind_growth[0]");
                at.expect("it is one of the inputs")
            });
            output[*GROWTH] = growth(self.observation.hand_number);
        }
        Ok(())
    }
}

/// The input that says how much the blinds go up in the next level, in the hand with this number.
fn growth(hand_number: u64) -> u8 {
    static LEVELS: LazyLock<TournamentConfig> = LazyLock::new(TournamentConfig::default);
    let completed = hand_number.saturating_sub(1);
    let blind = |completed: u64| {
        let (_, level) = blind_level_for_hand(&LEVELS, completed).expect("the preset has levels");
        level.big_blind as f32
    };
    let growth = blind(completed + LEVELS.hands_per_level) / blind(completed) - 1.0;
    (growth / 1.5 * 255.0 + 0.5) as u8
}

#[cfg(test)]
pub(crate) mod tests {
    use super::*;
    use poker_engine::{Card, Tournament};
    use poker_policy::features::{action_index, legal_in};
    use poker_policy::strength::hand_strength;
    use serde::Deserialize;
    use serde_json::Value;

    /// A hand as `golden/deep.mjs` and `golden/full.mjs` write it, and what the program does in it.
    #[derive(Clone, Deserialize)]
    pub(crate) struct Case {
        pub stacks: Vec<u64>,
        pub button: usize,
        completed: u64,
        prizes: Vec<u64>,
        pub actions: Vec<Value>,
        cards: [u8; 2],
        board: Vec<u8>,
        pub larger: bool,
        pub inputs: String,
        /// Each answer of the network, and how far it gets on this street.
        answers: Vec<(usize, u64)>,
    }

    impl Case {
        /// Whether the network can answer that, and nothing else.
        pub fn check(&self, options: &[LegalAction], row: &[u8; FEATURE_COUNT], what: &str) {
            let answers = options.iter();
            let answers: Vec<_> = answers
                .map(|legal| (action_index(legal).unwrap(), legal.amount_to.unwrap_or(0)))
                .collect();
            let expected = self.answers.iter().map(|(index, target)| match index {
                0 => (0, 0),
                _ => (*index, *target),
            });
            assert_eq!(answers, expected.collect::<Vec<_>>(), "{what}");
            for (index, legal) in legal_in(row).into_iter().enumerate() {
                let answer = answers.iter().any(|(answer, _)| *answer == index);
                assert_eq!(legal, answer, "output {index} in {what}");
            }
        }

        /// The same players before anybody has spoken.
        pub fn preflop(mut self) -> Observation {
            self.actions.clear();
            self.board.clear();
            self.played()
        }

        pub fn played(&self) -> Observation {
            let seats = self.stacks.len();
            let config = TournamentConfig {
                payouts: self.prizes.clone(),
                ..TournamentConfig::default()
            };
            let names = vec![String::new(); seats];
            let mut game =
                Tournament::new_with_stacks(config, names, self.stacks.clone(), 1).unwrap();
            game.completed_hands = self.completed;
            game.button = Some((self.button + seats - 1) % seats);
            game.start_next_hand().unwrap();
            for action in &self.actions {
                let seat = game.current_actor().unwrap();
                let action = match action.as_u64() {
                    Some(target) => PlayerAction::RaiseTo(target),
                    None if action == "fold" => PlayerAction::Fold,
                    None if game.observation(seat).unwrap().to_call == 0 => PlayerAction::Check,
                    None => PlayerAction::Call,
                };
                game.apply_action(seat, action).unwrap();
            }
            let mut seen = game.observation(game.current_actor().unwrap()).unwrap();
            assert_eq!(seen.button, self.button);
            assert_eq!(seen.board.len(), self.board.len());
            seen.hero_hole_cards = self.cards.map(Card);
            seen.board = self.board.iter().copied().map(Card).collect();
            seen
        }
    }

    /// The one of `golden/deep.mjs`.
    pub(crate) fn digest(row: &[u8]) -> String {
        let mixed = row.iter().fold(0xcbf2_9ce4_8422_2325, |digest: u64, byte| {
            (digest ^ u64::from(*byte)).wrapping_mul(0x100_0000_01b3)
        });
        format!("{mixed:016x}")
    }

    #[test]
    fn a_deep_hand_is_shown_as_in_the_program_of_the_owner() {
        let cases = include_str!("../golden/deep.jsonl").lines();
        let mut replaced = 0;
        for (number, line) in cases.enumerate() {
            let case: Case = serde_json::from_str(line).unwrap();
            let real = case.played();
            let shown = shown(&real).expect("it is a deep hand");
            assert_eq!(shown.larger, case.larger, "hand {number}");

            let strength = hand_strength(real.hero_hole_cards, &real.board).unwrap();
            let mut row = [0; FEATURE_COUNT];
            let memory = TableMemory::new();
            shown.encode(&memory, &strength, &mut row).unwrap();
            assert_eq!(digest(&row), case.inputs, "what is seen of hand {number}");

            case.check(&shown.options, &row, &format!("hand {number}"));
            let all_in = case.answers.iter().find(|(index, _)| *index == ALL_IN);
            replaced += usize::from(all_in.is_some_and(|(_, to)| *to < real.maximum_raise_to));
        }
        assert!(replaced > 50, "all in is another raise in {replaced} hands");
    }

    #[test]
    fn the_others_are_shown_as_they_are() {
        let hand = |stacks: &[u64]| {
            Case {
                stacks: stacks.to_vec(),
                button: 0,
                completed: 0,
                prizes: vec![600],
                actions: Vec::new(),
                cards: [0, 1],
                board: Vec::new(),
                larger: false,
                inputs: String::new(),
                answers: Vec::new(),
            }
            .played()
        };
        assert!(shown(&hand(&[1_500; 4])).is_none());
        assert!(shown(&hand(&[1_501; 4])).is_some());
        // What is played for is what the second one has, or what the one who acts has.
        assert!(shown(&hand(&[1_500, 1_500, 1_500, 9_000])).is_none());
        assert!(shown(&hand(&[5_000, 5_000, 5_000, 600])).is_none());
    }
}
