//! Who is somebody like, by what they have done so far?
//!
//! A bot remembers a few things about everybody at its table: how many hands each one enters,
//! how often it folds to a bet... Everybody that it knows has its own usual numbers, so whoever
//! has done much the same is probably like that one, and is copied more. It is what
//! `training/pokerlab_training/selfplay/recognise.py` does.

use crate::people::Person;
use poker_policy::memory::SeatTally;

/// What everybody at the table remembers of a player: how often it did each of these things
/// in the hands before this one, and how often it could.
pub const HABITS: [&str; 7] = [
    "entered",
    "raised",
    "raised again",
    "folded to a raise",
    "bet later",
    "folded to a bet",
    "all in",
];

/// How often somebody does each of the [`HABITS`].
pub type Usual = [f64; HABITS.len()];

/// How often somebody did each of them, and how often it could.
pub type Done = [[u16; 2]; HABITS.len()];

/// How many times the usual numbers of a player count for. The same one does things more or
/// less often from one table to the next, so they are never exact.
const WORTH: f64 = 30.0;

/// See [`HABITS`].
pub fn habits(seen: &SeatTally) -> Done {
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

/// How likely somebody with these usual numbers is to have done that, as a logarithm. What is
/// the same for everybody is left out.
fn likely(done: &Done, usual: &Usual) -> f64 {
    // With beta-binomial numbers, one more time that it did it is as likely as this.
    let times = |many: u16, often: f64| -> f64 {
        (0..many)
            .map(|time| libm::log(WORTH * often + f64::from(time)))
            .sum()
    };
    let each = done.iter().zip(usual);
    each.map(|([did, could], often)| times(*did, *often) + times(could - did, 1.0 - often))
        .sum()
}

/// The same for each of these people.
fn compared<'a>(done: &Done, people: &'a [(Person, Usual)]) -> Vec<(&'a Person, f64)> {
    let each = people.iter();
    each.map(|(who, usual)| (who, likely(done, usual)))
        .collect()
}

/// Everybody that a bot knows, and how often each one does things.
#[derive(Clone, Debug, PartialEq)]
pub struct Company {
    /// The bot itself.
    pub bot: Usual,
    /// Those that always count.
    pub known: Vec<(Person, Usual)>,
    /// Many more, of whom only the `nearest` count: the most like the one in front.
    pub crowd: Vec<(Person, Usual)>,
    pub nearest: usize,
}

impl Company {
    /// Who the one in front may be, and how often it is each one of them. `own` is how often it
    /// would be the bot if nothing was known of it, and `others`, how often anybody else. In
    /// the end they are as many as in the beginning. The first number is that of the bot.
    pub fn meets(&self, seen: &SeatTally, own: f64, others: f64) -> (f64, Vec<(&Person, f64)>) {
        let done = habits(seen);
        let mut near = compared(&done, &self.crowd);
        near.sort_by(|one, other| other.1.total_cmp(&one.1));
        near.truncate(self.nearest);
        let mut there = compared(&done, &self.known);
        there.append(&mut near);
        let bot = likely(&done, &self.bot);
        let most = there.iter().map(|(_, like)| *like).fold(bot, f64::max);
        // Before anything was known of it, it could be any of them, the far ones too.
        let each = others / (self.known.len() + self.crowd.len()).max(1) as f64;
        let bot = own * libm::exp(bot - most);
        for (_, share) in &mut there {
            *share = each * libm::exp(*share - most);
        }
        let all = bot + there.iter().map(|(_, share)| share).sum::<f64>();
        let scale = (own + others) / all.max(1e-300);
        for (_, share) in &mut there {
            *share *= scale;
        }
        (bot * scale, there)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::people::tests::somebody;

    /// Somebody who has seen so many hands and did everything as often as this.
    fn after(hands: u16, usual: &Usual) -> SeatTally {
        let times = |often: f64, could: u16| (often * f64::from(could)).round() as u16;
        SeatTally {
            hands,
            entered: times(usual[0], hands),
            raised: times(usual[1], hands),
            faced_raise: hands / 2,
            reraised: times(usual[2], hands / 2),
            folded_to_raise: times(usual[3], hands / 2),
            later_actions: hands,
            later_bets: times(usual[4], hands),
            faced_bet: hands / 3,
            folded_to_bet: times(usual[5], hands / 3),
            jammed: times(usual[6], hands),
            ..SeatTally::default()
        }
    }

    fn company() -> Company {
        // The people after the first two are drawn, and each one enters a little more.
        let usual = |enters: f64, folds: f64| [enters, 0.15, 0.05, folds, 0.3, 0.4, 0.05];
        let drawn = |place: u32| {
            let enters = 0.1 + 0.04 * f64::from(place);
            (somebody(place), usual(enters, 0.5))
        };
        Company {
            bot: usual(0.3, 0.6),
            known: vec![
                (Person::Normal, usual(0.45, 0.3)),
                (Person::GivesUp, usual(0.45, 0.8)),
            ],
            crowd: (0..20).map(drawn).collect(),
            nearest: 4,
        }
    }

    #[test]
    fn whoever_has_done_the_same_is_the_one_in_front() {
        let company = company();
        let everybody = company.known.iter().chain(&company.crowd);
        for (who, usual) in everybody {
            let (_, there) = company.meets(&after(300, usual), 0.05, 0.2);
            let most = there.iter().max_by(|one, other| one.1.total_cmp(&other.1));
            assert!(most.unwrap().0 == who, "{who:?}: {there:?}");
        }
        let (bot, there) = company.meets(&after(300, &company.bot), 0.05, 0.2);
        assert!(there.iter().all(|(_, share)| *share < bot / 5.0));
    }

    #[test]
    fn in_the_end_they_are_as_many_as_in_the_beginning() {
        let company = company();
        for hands in [0, 1, 7, 40, 2_000] {
            let (bot, there) = company.meets(&after(hands, &company.crowd[3].1), 0.05, 0.2);
            let all = bot + there.iter().map(|(_, share)| share).sum::<f64>();
            assert!(
                (all - 0.25).abs() < 1e-12 && there.len() == 6,
                "{hands}: {all}"
            );
            assert!(there.iter().all(|(_, share)| *share >= 0.0));
        }
        // When nothing is known they only differ in how many people there are of each kind.
        let (bot, there) = company.meets(&SeatTally::default(), 0.05, 0.2);
        for (_, share) in there {
            assert!((share / bot - 0.2 / 22.0 / 0.05).abs() < 1e-12);
        }
    }
}
