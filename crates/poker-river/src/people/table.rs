//! People who play the river as a table says, by what there is to call and by how many of the
//! other hands theirs beats. The numbers are in `tables.json`, for this and for `people.py`.
//!
//! Nobody has seen how they play before that. In each decision they may do what some of the
//! other people would, any of them.

use super::{Look, Person, ACTION_COUNT, CALL, FOLD, RIVER};
use serde::Deserialize;
use std::collections::BTreeMap;
use std::sync::OnceLock;

/// The numbers of all of them, as a text.
pub const TABLES: &str = include_str!("tables.json");

/// In so many parts are the hands told apart.
const PARTS: usize = 8;
/// A bet of so many pots is small, and one of so many is large.
const SMALL: f32 = 0.36;
const LARGE: f32 = 0.9;

/// How many times it does each thing: whatever they add up to is always.
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Numbers {
    /// The people that it may be before the river.
    before: Vec<String>,
    /// From how many of the other hands on each part of its own beats, but the first one.
    beats: [f32; PARTS - 1],
    /// Checks, bets little and bets much: when it did not lead until there and when it did.
    first: [[[f64; 3]; PARTS]; 2],
    /// Folds, calls and raises: to a small bet, to a medium one, to a large one and to a raise.
    to_a_bet: [[[f64; 3]; PARTS]; 4],
    /// Which action is each of those, one number for each of them.
    little: [f64; ACTION_COUNT],
    much: [f64; ACTION_COUNT],
    raise: [f64; ACTION_COUNT],
}

/// Somebody who plays the river like that.
#[derive(Debug, PartialEq)]
pub struct ByTable {
    before: Vec<Person>,
    beats: [f32; PARTS - 1],
    /// How often it means to do each thing, by situation and by part of the hands.
    does: Vec<[[f32; ACTION_COUNT]; PARTS]>,
}

fn whole<const N: usize>(numbers: [f64; N]) -> [f64; N] {
    let sum: f64 = numbers.iter().sum();
    numbers.map(|number| number / sum)
}

impl ByTable {
    /// The one that has this name.
    pub(super) fn named(name: &str) -> Option<&'static Self> {
        static ALL: OnceLock<BTreeMap<String, ByTable>> = OnceLock::new();
        let all = ALL.get_or_init(|| {
            let all: BTreeMap<String, Numbers> =
                serde_json::from_str(TABLES).expect("the tables are well written");
            let all = all.into_iter();
            all.map(|(name, numbers)| (name, Self::new(&numbers)))
                .collect()
        });
        all.get(name)
    }

    fn new(of: &Numbers) -> Self {
        let only =
            |action: usize| std::array::from_fn(|other| f64::from(u8::from(other == action)));
        let [little, much, raise] = [of.little, of.much, of.raise].map(whole);
        let first = of.first.iter().map(|row| (row, [only(CALL), little, much]));
        let to_a_bet = of.to_a_bet.iter();
        let to_a_bet = to_a_bet.map(|row| (row, [only(FOLD), only(CALL), raise]));
        let does = first.chain(to_a_bet).map(|(row, kinds)| {
            row.map(|often| {
                let often = whole(often);
                std::array::from_fn(|action| {
                    let parts = often.iter().zip(&kinds);
                    parts.map(|(often, kind)| often * kind[action]).sum::<f64>() as f32
                })
            })
        });
        let before = of.before.iter().map(|name| Person::by_rules(name));
        Self {
            before: before
                .collect::<Option<_>>()
                .expect("somebody has that name"),
            beats: of.beats,
            does: does.collect(),
        }
    }

    pub(super) fn answer(&self, look: &Look) -> [f32; ACTION_COUNT] {
        let mut chances = [0.0; ACTION_COUNT];
        if look.street < RIVER {
            for who in &self.before {
                for (chance, one) in chances.iter_mut().zip(who.answer(look)) {
                    *chance += one / self.before.len() as f32;
                }
            }
            return chances;
        }
        let situation = match look {
            _ if look.free => usize::from(look.leads),
            _ if look.raises >= 2 => 5,
            _ => 2 + usize::from(look.bet > SMALL) + usize::from(look.bet >= LARGE),
        };
        let part = self.beats.iter().filter(|least| look.beats >= **least);
        let does = &self.does[situation][part.count()];
        for (action, often) in does.iter().enumerate().filter(|(_, often)| **often > 0.0) {
            chances[look.meant(action)] += often;
        }
        chances
    }
}
