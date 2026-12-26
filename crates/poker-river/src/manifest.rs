//! What a manifest says about how to work out the rivers between two players.

use std::path::Path;
use std::sync::Arc;

use poker_policy::features::ACTION_COUNT;
use serde::{Deserialize, Serialize};

use crate::{
    Company, Drawn, Person, Plan, Player, Usual, COPYING_PLAN_VERSION, READING_PLAN_VERSION,
    RIVER_PLAN_VERSION,
};

/// See [`Plan`].
#[derive(Debug, Clone, Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub struct RiverPlan {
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
    /// The second version has this, and the others do not.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub copies: Option<Copies>,
    /// And this is what the third one has.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub reads: Option<Reads>,
}

/// How strong the other player seems says how much of it plays as well as it can, up to
/// `known`, and how much does as one of some people, up to `others`: see [`poker_policy::reads`].
#[derive(Debug, Clone, Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub struct Reads {
    pub others: f64,
    /// Their names. All of them are copied as much.
    pub people: Vec<String>,
    pub near: f64,
    /// How much more than from the network a pair of the other one may win, in pots.
    pub limit: f64,
}

/// Part of the other player does as somebody that the bot knows, with all the mistakes.
#[derive(Debug, Clone, Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub struct Copies {
    /// How often it does as the network of the bot, and how often as one of the people.
    pub own: f64,
    pub others: f64,
    /// Of those drawn at random only so many count, the ones who are the most like it.
    pub nearest: usize,
    pub near: f64,
    /// [`People`], in a file that goes with the model.
    #[serde(default)]
    pub people_file: String,
    #[serde(default)]
    pub people_sha256: String,
}

impl RiverPlan {
    pub fn is_valid(&self) -> bool {
        let share = 0.0..=1.0;
        let version = match (&self.copies, &self.reads) {
            (None, None) => RIVER_PLAN_VERSION,
            (Some(_), None) => COPYING_PLAN_VERSION,
            (None, Some(_)) => READING_PLAN_VERSION,
            (Some(_), Some(_)) => return false,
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
            && self.reads.as_ref().is_none_or(Reads::are_valid)
    }

    /// Who works out the rivers like this. `company` are the people of the second version.
    pub fn player(&self, company: Option<&Arc<Company>>) -> Player {
        let plan = self.plan();
        match (&self.reads, company) {
            (Some(reads), _) => Player::reading(plan, reads.people(), reads.limit),
            (None, Some(company)) => Player::knowing(plan, company.clone()),
            (None, None) => Player::new(plan),
        }
    }

    fn plan(&self) -> Plan {
        let copies = self
            .copies
            .as_ref()
            .map(|of| (vec![of.own, of.others], of.near));
        let reads = self
            .reads
            .as_ref()
            .map(|of| (vec![0.0, of.others], of.near));
        let (copied, near) = copies.or(reads).unwrap_or_default();
        Plan {
            iterations: self.iterations,
            plays: std::array::from_fn(|action| self.plays.contains(&action)),
            mixture: vec![self.own_hands],
            known: self.known,
            copied,
            recognised: self.copies.is_some(),
            any: self.any,
            least: self.least,
            exit: self.exit,
            near,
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

impl Reads {
    fn are_valid(&self) -> bool {
        self.others > 0.0
            && self.others <= 1.0
            && (0.0..=1.0).contains(&self.near)
            && (0.0..=1.0).contains(&self.limit)
            && !self.people.is_empty()
            && self.people().len() == self.people.len()
    }

    /// Those that this code knows.
    fn people(&self) -> Vec<Person> {
        let people = self.people.iter();
        people.filter_map(|name| Person::named(name)).collect()
    }
}

/// The people that a bot knows and how often each one does each of [`crate::HABITS`].
#[derive(Debug, Clone, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct People {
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
