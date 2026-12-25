//! What a manifest says about how to work out the rivers between two players.

use std::path::Path;

use poker_policy::features::ACTION_COUNT;
use poker_river::{Company, Drawn, Person, Plan, Usual, COPYING_PLAN_VERSION, RIVER_PLAN_VERSION};
use serde::Deserialize;

/// See [`Plan`].
#[derive(Debug, Clone, Deserialize)]
#[cfg_attr(test, derive(serde::Serialize))]
#[serde(deny_unknown_fields)]
pub(crate) struct RiverPlan {
    pub version: String,
    pub iterations: usize,
    pub plays: Vec<usize>,
    /// How much of the mixture are the hands that the network of the bot would bring. The
    /// rest is any pair.
    pub own_hands: f64,
    pub known: f64,
    pub any: f64,
    pub least: f64,
    /// It has to be there even when it is nothing: without it, this would be another plan.
    #[serde(deserialize_with = "Option::deserialize")]
    pub exit: Option<f64>,
    /// The second version has this, and the first one does not.
    #[serde(default)]
    #[cfg_attr(test, serde(skip_serializing_if = "Option::is_none"))]
    pub copies: Option<Copies>,
}

/// Part of the other player does as somebody that the bot knows, with all the mistakes.
#[derive(Debug, Clone, Deserialize)]
#[cfg_attr(test, derive(serde::Serialize))]
#[serde(deny_unknown_fields)]
pub(crate) struct Copies {
    /// How often it does as the network of the bot, and how often as one of the people.
    pub own: f64,
    pub others: f64,
    /// Of those drawn at random only so many count, the ones who are the most like it.
    pub nearest: usize,
    pub near: f64,
    /// [`People`], in a file that goes with the model.
    #[cfg_attr(test, serde(default))]
    pub people_file: String,
    #[cfg_attr(test, serde(default))]
    pub people_sha256: String,
}

impl RiverPlan {
    pub fn is_valid(&self) -> bool {
        let share = 0.0..=1.0;
        let version = match self.copies {
            None => RIVER_PLAN_VERSION,
            Some(_) => COPYING_PLAN_VERSION,
        };
        self.version == version
            && (1..=2_000).contains(&self.iterations)
            && !self.plays.is_empty()
            && (self.plays.iter()).all(|play| (2..ACTION_COUNT).contains(play))
            && [self.own_hands, self.known, self.any]
                .iter()
                .all(|part| share.contains(part))
            && self.least >= 0.0
            && self.exit.is_none_or(f64::is_finite)
            && (self.copies.as_ref()).is_none_or(|copies| copies.are_valid(self.known))
    }

    pub fn plan(&self) -> Plan {
        let copies = self.copies.as_ref();
        Plan {
            iterations: self.iterations,
            plays: std::array::from_fn(|action| self.plays.contains(&action)),
            mixture: vec![self.own_hands],
            known: self.known,
            copied: copies.map_or_else(Vec::new, |copies| vec![copies.own, copies.others]),
            recognised: copies.is_some(),
            any: self.any,
            least: self.least,
            exit: self.exit,
            near: copies.map_or(0.0, |copies| copies.near),
        }
    }
}

impl Copies {
    fn are_valid(&self, known: f64) -> bool {
        let file = Path::new(&self.people_file);
        self.own >= 0.0
            && self.others > 0.0
            && known + self.own + self.others <= 1.0
            && (0.0..=1.0).contains(&self.near)
            // It goes with the model, and nowhere else.
            && file.file_name().is_some_and(|name| name == file)
    }
}

/// The people that a bot knows and how often each one does each of [`poker_river::HABITS`].
#[derive(Debug, Clone, Deserialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct People {
    bot: Usual,
    known: Vec<Known>,
    crowd: Vec<Stranger>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(deny_unknown_fields)]
struct Known {
    name: String,
    usual: Usual,
}

/// Somebody drawn at random, with what makes it different from the others: see [`Drawn`].
#[derive(Debug, Clone, Deserialize)]
#[serde(deny_unknown_fields)]
struct Stranger {
    numbers: [f64; Drawn::NUMBERS],
    usual: Usual,
}

impl People {
    /// All of them, as whoever plays needs them. `None` if there is somebody that this code
    /// does not know, or who cannot be.
    pub fn company(self, nearest: usize) -> Option<Company> {
        // Nobody does something always or never: then a single time would rule them out.
        let possible = |usual: &Usual| usual.iter().all(|often| *often > 0.0 && *often < 1.0);
        let known = self.known.iter();
        let known = known.map(|one| Some((Person::named(&one.name)?, one.usual)));
        let known: Vec<(Person, Usual)> = known.collect::<Option<_>>()?;
        let crowd = self.crowd.iter();
        let crowd = crowd.map(|one| Some((Person::Drawn(Drawn::new(one.numbers)?), one.usual)));
        let crowd: Vec<(Person, Usual)> = crowd.collect::<Option<_>>()?;
        let mut people = known.iter().chain(&crowd);
        let someone = !known.is_empty() || !crowd.is_empty() && nearest > 0;
        let possible = possible(&self.bot) && people.all(|(_, usual)| possible(usual));
        (possible && someone).then_some(Company {
            bot: self.bot,
            known,
            crowd,
            nearest,
        })
    }
}
