//! The rivers that a simulator sets aside, to work them out later.

use crate::sim::SeatCode;
use poker_engine::{HandState, Observation};
use poker_policy::eval::{cards_mask, evaluate, CardMask};
use poker_policy::icm::MAX_SEATS;
use poker_policy::memory::TableMemory;
use poker_river::{Decision, Spot};

/// What everybody at the table remembers of a player: how often it did each of these things
/// in the hands before this one, and how often it could.
const HABITS: [&str; 7] = [
    "entered",
    "raised",
    "raised again",
    "folded to a raise",
    "bet later",
    "folded to a bet",
    "all in",
];

/// The start of a river between two networks, and what only the simulator knows of it.
#[derive(Clone)]
pub struct Kept {
    pub spot: Spot,
    /// Whose play the two have, starting with the one who speaks first.
    pub codes: [SeatCode; 2],
    pub folded: CardMask,
    /// What the two really have, and what the hand gives them in the end. Both are only here
    /// to check what is worked out against what happens.
    pub holes: [CardMask; 2],
    pub gains: [f64; 2],
    /// Which table of the simulator it comes from.
    pub table: usize,
}

impl Kept {
    /// `seen` is what the first one to speak sees in this hand when the river begins, and
    /// `decisions` those that the networks have taken in it. `None` unless a river between two
    /// players with chips is about to begin.
    pub fn new(
        seen: &Observation,
        hand: &HandState,
        memory: &TableMemory,
        codes: [SeatCode; MAX_SEATS],
        decisions: &[Decision],
        table: usize,
    ) -> Option<Self> {
        let (mut spot, done) = Spot::seen(seen, memory, |_| false)?;
        if !done.is_empty() {
            return None;
        }
        // Whoever bets an odd size meant one of those that a network can choose, which may not
        // be the nearest one.
        let of_the_two = |past: &&Decision| spot.seats.contains(&past.seat);
        spot.decisions = decisions.iter().filter(of_the_two).cloned().collect();
        let cards = |seat: usize| {
            let hole = hand.players[seat].hole_cards;
            hole.map_or(0, |cards| cards_mask(&cards))
        };
        Some(Self {
            codes: spot.seats.map(|seat| codes[seat]),
            folded: (0..hand.players.len())
                .filter(|seat| !spot.seats.contains(seat))
                .fold(0, |mask, seat| mask | cards(seat)),
            holes: spot.seats.map(cards),
            gains: [f64::NAN; 2],
            table,
            spot,
        })
    }

    const ABOUT: [&'static str; 16] = [
        "table",
        "hand",
        "dealt in",
        "folded",
        "pot",
        "code/0",
        "code/1",
        "stack/0",
        "stack/1",
        "behind/0",
        "behind/1",
        "real share",
        "gain/0",
        "gain/1",
        "blind/0",
        "blind/1",
    ];

    /// Names of the values of [`Self::about`].
    pub fn names() -> Vec<String> {
        let habits = (0..2).flat_map(|player| {
            HABITS.iter().flat_map(move |habit| {
                ["did", "could"].map(|part| format!("{part}/{player}/{habit}"))
            })
        });
        let names = Self::ABOUT.iter().map(|name| (*name).to_owned());
        names.chain(habits).collect()
    }

    /// See [`HABITS`].
    fn habits(&self, seat: usize) -> [[u16; 2]; HABITS.len()] {
        let seen = self.spot.memory.seat(seat);
        [
            [seen.entered, seen.hands],
            [seen.raised, seen.hands],
            [seen.reraised, seen.faced_raise],
            [seen.folded_to_raise, seen.faced_raise],
            [seen.later_bets, seen.later_actions],
            [seen.folded_to_bet, seen.faced_bet],
            [seen.jammed, seen.hands],
        ]
    }

    /// Where this river comes from. Stacks are those of the beginning of the hand and what
    /// is left of them now, for the first to speak and for the other, in big blinds. The
    /// real share is what the first one would get of the pot with the cards that both have.
    /// Then comes what a big blind is worth to each of them, in prizes, and last what each of
    /// them did in this tournament before.
    pub fn about(&self) -> Vec<f64> {
        let Spot {
            start, seats, unit, ..
        } = &self.spot;
        let blinds = |chips: u64| chips as f64 / start.big_blind as f64;
        let players = seats.map(|seat| &start.players[seat]);
        let began = players.map(|player| blinds(player.stack + player.total_contribution));
        let dealt = start.players.iter();
        let dealt = dealt.filter(|player| player.stack + player.total_contribution > 0);
        let board = cards_mask(&self.spot.board);
        let [mine, theirs] = self.holes.map(|hole| evaluate(board | hole));
        let mut about = vec![
            self.table as f64,
            start.hand_number as f64,
            dealt.count() as f64,
            f64::from(self.folded.count_ones() / 2),
            self.spot.pot(),
            f64::from(self.codes[0]),
            f64::from(self.codes[1]),
            began[0],
            began[1],
            blinds(players[0].stack),
            blinds(players[1].stack),
            f64::from(u8::from(mine > theirs) + u8::from(mine >= theirs)) / 2.0,
            self.gains[0],
            self.gains[1],
            unit[seats[0]],
            unit[seats[1]],
        ];
        let habits = seats.iter().flat_map(|seat| self.habits(*seat));
        about.extend(habits.flatten().map(f64::from));
        about
    }
}
