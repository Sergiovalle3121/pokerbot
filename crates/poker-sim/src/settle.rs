//! Prize-money value of a finished hand.
//!
//! When the betting ends before the river the remaining cards are pure luck.
//! Averaging over the possible runouts, instead of learning from the one that
//! happened, removes most of the noise in the training signal without biasing
//! it.  The tournament itself always continues from the engine's real result.

use poker_engine::{HandState, SeatState, Street};
use poker_policy::eval::{card_mask, evaluate, CardMask};
use poker_policy::icm::{settled_equities, MAX_SEATS};
use poker_policy::styles::SplitMix64;

/// Random runouts for hands decided before the flop; later streets are exact.
const PREFLOP_RUNOUTS: usize = 256;

/// Everything about a showdown except the cards still to come.
pub struct Pots {
    pub seats: usize,
    pub button: usize,
    pub contributed: [u64; MAX_SEATS],
    pub behind: [u64; MAX_SEATS],
    pub live: [bool; MAX_SEATS],
    pub holes: [CardMask; MAX_SEATS],
}

impl Pots {
    pub fn read(hand: &HandState) -> Self {
        let mut pots = Self {
            seats: hand.players.len(),
            button: hand.button,
            contributed: [0; MAX_SEATS],
            behind: [0; MAX_SEATS],
            live: [false; MAX_SEATS],
            holes: [0; MAX_SEATS],
        };
        for player in &hand.players {
            let seat = player.seat;
            pots.contributed[seat] = player.total_contribution;
            pots.behind[seat] = player.stack_at_start - player.total_contribution;
            pots.live[seat] = matches!(player.state, SeatState::InHand | SeatState::AllIn);
            if let Some([first, second]) = player.hole_cards {
                pots.holes[seat] = card_mask(first.index()) | card_mask(second.index());
            }
        }
        pots
    }

    /// Stacks after a showdown, with the engine's side-pot and odd-chip rules.
    pub fn settle(&self, values: &[u32; MAX_SEATS]) -> [u64; MAX_SEATS] {
        let mut stacks = self.behind;
        let clockwise = |seat: usize| (seat + self.seats - self.button - 1) % self.seats;
        let mut paid = 0u64;
        let mut pending: (u32, u64) = (0, 0);
        let mut award = |(winners, amount): (u32, u64)| {
            if winners == 0 {
                return;
            }
            let count = u64::from(winners.count_ones());
            let first = (0..self.seats)
                .filter(|seat| winners & (1 << seat) != 0)
                .min_by_key(|seat| clockwise(*seat))
                .expect("a pot has a winner");
            for seat in (0..self.seats).filter(|seat| winners & (1 << seat) != 0) {
                stacks[seat] += amount / count;
            }
            stacks[first] += amount % count;
        };
        // Each layer is capped by the smallest contribution not yet paid out.
        while let Some(cap) = self.contributed[..self.seats]
            .iter()
            .copied()
            .filter(|value| *value > paid)
            .min()
        {
            let inside = |seat: &usize| self.contributed[*seat] >= cap;
            let amount = (cap - paid) * (0..self.seats).filter(inside).count() as u64;
            let eligible = || {
                (0..self.seats)
                    .filter(inside)
                    .filter(|seat| self.live[*seat])
            };
            let best = eligible().map(|seat| values[seat]).max().unwrap_or(0);
            let winners = eligible()
                .filter(|seat| values[*seat] == best)
                .fold(0u32, |mask, seat| mask | 1 << seat);
            if winners == pending.0 {
                pending.1 += amount;
            } else {
                award(pending);
                pending = (winners, amount);
            }
            paid = cap;
        }
        award(pending);
        stacks
    }

    pub fn values(&self, board: CardMask) -> [u32; MAX_SEATS] {
        let mut values = [0; MAX_SEATS];
        for (seat, value) in values.iter_mut().enumerate().take(self.seats) {
            if self.live[seat] {
                *value = evaluate(board | self.holes[seat]);
            }
        }
        values
    }
}

/// Board as it stood when the last betting decision was made.
fn decided_board(hand: &HandState) -> &[poker_engine::Card] {
    let shown = match hand.action_history.last().map(|record| record.street) {
        None | Some(Street::Preflop) => 0,
        Some(Street::Flop) => 3,
        Some(Street::Turn) => 4,
        Some(Street::River | Street::Complete) => 5,
    };
    &hand.board[..shown.min(hand.board.len())]
}

/// Equity of every seat after a completed hand, averaged over the runouts that
/// were still possible when the betting ended.
pub fn hand_equities(
    hand: &HandState,
    payouts: &[f64],
    random: &mut SplitMix64,
) -> [f64; MAX_SEATS] {
    let seats = hand.players.len();
    let starting: Vec<u64> = hand
        .players
        .iter()
        .map(|player| player.stack_at_start)
        .collect();
    let actual = || {
        let settled: Vec<u64> = hand.players.iter().map(|player| player.stack).collect();
        settled_equities(&starting, &settled, hand.button, payouts)
    };
    let pots = Pots::read(hand);
    let known = decided_board(hand);
    if known.len() == 5 || pots.live.iter().filter(|live| **live).count() < 2 {
        return actual();
    }

    let board = known
        .iter()
        .fold(0, |mask, card| mask | card_mask(card.index()));
    let dead = pots.holes.iter().fold(board, |mask, hole| mask | hole);
    let mut deck = [0u8; 52];
    let mut size = 0;
    for card in 0..52u8 {
        if dead & card_mask(card) == 0 {
            deck[size] = card;
            size += 1;
        }
    }
    let deck = &mut deck[..size];

    // Few orderings are possible, so each distinct one is valued only once.
    let mut outcomes: Vec<(u32, u32, [u32; MAX_SEATS])> = Vec::with_capacity(16);
    let mut runouts = 0u32;
    let mut visit = |full: CardMask| {
        let values = pots.values(full);
        let mut key = 0u32;
        for seat in 0..seats {
            let rank = if pots.live[seat] {
                1 + values[..seats]
                    .iter()
                    .filter(|other| **other < values[seat])
                    .count() as u32
            } else {
                0
            };
            key = key << 3 | rank;
        }
        runouts += 1;
        match outcomes.iter_mut().find(|(known, _, _)| *known == key) {
            Some((_, count, _)) => *count += 1,
            None => outcomes.push((key, 1, values)),
        }
    };
    match known.len() {
        4 => deck.iter().for_each(|card| visit(board | card_mask(*card))),
        3 => {
            for high in 1..size {
                for low in 0..high {
                    visit(board | card_mask(deck[high]) | card_mask(deck[low]));
                }
            }
        }
        _ => {
            for _ in 0..PREFLOP_RUNOUTS {
                let mut full = board;
                for drawn in 0..5 {
                    let pick = drawn + random.below(size - drawn);
                    deck.swap(drawn, pick);
                    full |= card_mask(deck[drawn]);
                }
                visit(full);
            }
        }
    }
    let mut output = [0.0; MAX_SEATS];
    for (_, count, values) in &outcomes {
        let settled = pots.settle(values);
        let equities = settled_equities(&starting, &settled[..seats], hand.button, payouts);
        for (total, value) in output.iter_mut().zip(equities) {
            *total += value * f64::from(*count) / f64::from(runouts);
        }
    }
    output
}

#[cfg(test)]
mod tests {
    use super::*;
    use poker_engine::{Tournament, TournamentConfig, TournamentStatus};

    /// The simulator re-implements pot settlement only to value hypothetical
    /// runouts, so on the board that was really dealt it must reproduce the
    /// certified engine chip for chip.
    #[test]
    fn settlement_matches_the_engine_on_every_real_showdown() {
        let mut random = SplitMix64(5);
        let (mut showdowns, mut multiway, mut splits) = (0, 0, 0);
        for seed in 0..1_500 {
            let mut game =
                Tournament::new(TournamentConfig::default(), vec![String::new(); 6], seed).unwrap();
            while game.status != TournamentStatus::Complete {
                game.start_next_hand().unwrap();
                while let Some(seat) = game.current_actor() {
                    let legal = game.legal_actions(seat).unwrap();
                    // Folding less often than uniformly keeps pots contested.
                    let skip = usize::from(legal.len() > 2 && random.unit() < 0.7);
                    let choice = &legal[skip + random.below(legal.len() - skip)];
                    game.apply_action(seat, choice.action).unwrap();
                }
                let Some(hand) = game.privileged_hand().filter(|hand| hand.result.is_some()) else {
                    continue;
                };
                let pots = Pots::read(hand);
                let live = pots.live.iter().filter(|live| **live).count();
                if live < 2 {
                    continue;
                }
                let board = hand
                    .board
                    .iter()
                    .fold(0, |mask, card| mask | card_mask(card.index()));
                let settled = pots.settle(&pots.values(board));
                for player in &hand.players {
                    assert_eq!(settled[player.seat], player.stack, "seed {seed}: {hand:#?}");
                }
                showdowns += 1;
                multiway += u32::from(live > 2);
                splits += u32::from(
                    hand.result
                        .as_ref()
                        .unwrap()
                        .pots
                        .iter()
                        .any(|pot| pot.winners.len() > 1),
                );
            }
        }
        assert!(
            showdowns > 5_000 && multiway > 1_000 && splits > 100,
            "{showdowns} {multiway} {splits}"
        );
    }

    #[test]
    fn averaging_runouts_is_unbiased_and_conserves_the_pool() {
        let payouts = [390.0, 210.0];
        let mut random = SplitMix64(8);
        let (mut averaged, mut realised, mut hands) = (0.0, 0.0, 0);
        for seed in 0..6_000 {
            let mut game = Tournament::new_with_stacks(
                TournamentConfig::default(),
                vec![String::new(); 3],
                vec![3_000, 2_000, 4_000],
                seed,
            )
            .unwrap();
            game.start_next_hand().unwrap();
            while let Some(seat) = game.current_actor() {
                let legal = game.legal_actions(seat).unwrap();
                game.apply_action(seat, legal.last().unwrap().action)
                    .unwrap();
            }
            let hand = game.privileged_hand().unwrap();
            let expected = hand_equities(hand, &payouts, &mut random);
            assert!((expected.iter().sum::<f64>() - 600.0).abs() < 1e-6);
            let settled: Vec<u64> = hand.players.iter().map(|player| player.stack).collect();
            let actual = settled_equities(&[3_000, 2_000, 4_000], &settled, hand.button, &payouts);
            averaged += expected[1];
            realised += actual[1];
            hands += 1;
        }
        let (averaged, realised) = (averaged / f64::from(hands), realised / f64::from(hands));
        // One seat's realised prize has a standard error near 2 over this sample.
        assert!((averaged - realised).abs() < 6.0, "{averaged} {realised}");
    }
}
