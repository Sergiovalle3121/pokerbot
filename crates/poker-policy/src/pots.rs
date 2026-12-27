//! Who gets what of a pot, for hands that are valued without playing them to the end.

use crate::icm::MAX_SEATS;
use poker_engine::{CompletedBetting, PlayerAction};

/// Everything about a showdown except the cards.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Pots {
    pub seats: usize,
    pub button: usize,
    pub contributed: [u64; MAX_SEATS],
    pub behind: [u64; MAX_SEATS],
    pub live: [bool; MAX_SEATS],
}

impl Pots {
    /// What everybody saw go into the pot of a hand that has ended.
    pub fn of(betting: &CompletedBetting<'_>, button: usize) -> Self {
        let stacks = &betting.starting_stacks;
        let mut pots = Self {
            seats: stacks.len(),
            button,
            contributed: std::array::from_fn(|seat| {
                stacks.get(seat).map_or(0, |stack| betting.ante.min(*stack))
            }),
            behind: [0; MAX_SEATS],
            live: std::array::from_fn(|seat| stacks.get(seat).is_some_and(|stack| *stack > 0)),
        };
        for (seat, blind) in [
            (betting.small_blind_seat, betting.small_blind),
            (betting.big_blind_seat, betting.big_blind),
        ] {
            pots.contributed[seat] += blind.min(stacks[seat] - pots.contributed[seat]);
        }
        for record in betting.actions {
            pots.contributed[record.seat] += record.paid;
            pots.live[record.seat] &= record.action != PlayerAction::Fold;
        }
        for (seat, stack) in stacks.iter().enumerate() {
            pots.behind[seat] = stack - pots.contributed[seat];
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
}
