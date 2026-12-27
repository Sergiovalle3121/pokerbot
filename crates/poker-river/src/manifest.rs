//! What a manifest says about how to work out the rivers between two players, and their turns.

use std::path::Path;
use std::sync::Arc;

use poker_engine::Street;
use poker_policy::features::ACTION_COUNT;
use poker_policy::memory::READ_LEN;
use poker_policy::reads::{strong_in_front, List, LEAST, MOST};
use serde::{Deserialize, Serialize};

use crate::{
    Company, Drawn, Person, Plan, Player, Sizes, TurnPlan, Turns, Usual, COPYING_PLAN_VERSION,
    READING_PLAN_VERSION, RIVER_PLAN_VERSION, TURNING_PLAN_VERSION,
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
    /// The fourth one is the third one with this.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub turns: Option<TurnWork>,
}

/// How to work out the turn as well: see [`Turns`]. The hands and the people are those of the
/// rivers.
#[derive(Debug, Clone, Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub struct TurnWork {
    pub rounds: usize,
    /// How many of the 48 rivers are played in each round.
    pub rivers: usize,
    /// The sizes of the first bet of the turn, of the one that answers it, and of the first bet
    /// of the rivers: see [`Sizes`].
    pub bets: Vec<usize>,
    pub raises: Vec<usize>,
    pub later: Vec<usize>,
    pub all_in: f64,
    /// How often somebody who is not strong at all does as one of the people.
    pub others: f64,
    pub near: f64,
}

/// How strong the other player seems says how much of it plays as well as it can, up to
/// `known`, and how much does as one of some people, up to `others`: see [`poker_policy::reads`].
#[derive(Debug, Clone, Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub struct Reads {
    pub others: f64,
    /// Their names. All of them are copied as much, and whoever is there twice, twice as much.
    pub people: Vec<String>,
    pub near: f64,
    /// How much more than from the network a pair of the other one may win, in pots.
    pub limit: f64,
    /// Nobody is taken for a strong player with more certainty than this: [`MOST`] if it is
    /// missing.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub most: Option<f64>,
    /// With whom the other one is compared, [`List::REAL`]: with the invented people if it is
    /// missing.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub list: Option<String>,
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
        let version = match (&self.copies, &self.reads, &self.turns) {
            (None, None, None) => RIVER_PLAN_VERSION,
            (Some(_), None, None) => COPYING_PLAN_VERSION,
            (None, Some(_), None) => READING_PLAN_VERSION,
            (None, Some(_), Some(_)) => TURNING_PLAN_VERSION,
            _ => return false,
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
            && self.turns.as_ref().is_none_or(TurnWork::is_valid)
    }

    /// Whether what is done on a street is worked out when there are only two players left.
    pub fn works_out(&self, street: Street) -> bool {
        street == Street::River || street == Street::Turn && self.turns.is_some()
    }

    /// Who works out the rivers like this. `company` are the people of the second version.
    pub fn player(&self, company: Option<&Arc<Company>>) -> Player {
        let plan = self.plan();
        let player = match (&self.reads, company) {
            (Some(reads), _) => {
                let with = reads.list().unwrap_or_default();
                Player::reading(plan, reads.people(), with, reads.most(), reads.limit)
            }
            (None, Some(company)) => Player::knowing(plan, company.clone()),
            (None, None) => Player::new(plan),
        };
        match &self.turns {
            Some(turns) => player.with_turns(turns.turns(self.own_hands)),
            None => player,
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

impl TurnWork {
    fn is_valid(&self) -> bool {
        let mut sizes = [&self.bets, &self.raises, &self.later]
            .into_iter()
            .flatten();
        (1..=1_000).contains(&self.rounds)
            && self.rivers > 0
            && 48usize.is_multiple_of(self.rivers)
            && !self.bets.is_empty()
            && !self.later.is_empty()
            && sizes.all(|size| (2..ACTION_COUNT - 1).contains(size))
            && self.all_in.is_finite()
            && self.all_in > 0.0
            && [self.others, self.near]
                .iter()
                .all(|part| (0.0..=1.0).contains(part))
    }

    /// `own` is how often the other one has the hands that the network of the bot would bring.
    fn turns(&self, own: f64) -> Turns {
        let [bets, raises, rivers] = [&self.bets, &self.raises, &self.later]
            .map(|sizes| std::array::from_fn(|action| sizes.contains(&action)));
        Turns {
            sizes: Sizes {
                bets,
                raises,
                rivers,
                all_in: self.all_in,
            },
            plan: TurnPlan {
                rounds: self.rounds,
                rivers: self.rivers,
                near: self.near,
                // Whoever plays has other things to do at the same time.
                threads: 1,
            },
            own,
            copied: self.others,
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
            && (LEAST..=MOST).contains(&self.most())
            && self.list().is_some()
            && !self.people.is_empty()
            && self.people().len() == self.people.len()
    }

    fn most(&self) -> f64 {
        self.most.unwrap_or(MOST)
    }

    /// None if this code does not know it.
    fn list(&self) -> Option<List> {
        match &self.list {
            Some(name) => List::named(name),
            None => Some(List::Invented),
        }
    }

    /// How likely somebody is to be a strong player, for whoever plays like this.
    pub fn strong(&self, seen: &[u8; READ_LEN]) -> f64 {
        strong_in_front(seen, self.list().unwrap_or_default()).min(self.most())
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
