//! A small bet against those who fold too much.
//!
//! On the flop and on the turn, when nobody has bet and the network was going to check a hand
//! that is not good, it bets as little as it can. Only when everybody who is left seems to be
//! like the people of [`crate::reads`] and folds often, and while hardly anybody has raised that
//! bet in this tournament: it never has a good hand, so whoever notices can raise it with
//! anything. It was measured with `training/pokerlab_training/selfplay/reads.py`, and a test of
//! that folder compares what both do.
//!
//! All but the last thing comes from the bytes that the network sees. A model plays with the
//! rule if its manifest says so.

use crate::features::{feature_names, ACTION_COUNT, CHECK_OR_CALL, FEATURE_COUNT};
use crate::memory::READ_LEN;
use crate::reads::{strong, List, STRONG_AT_FIRST};
use std::sync::OnceLock;

/// How a manifest names the rule. With other numbers it needs another name.
pub const SMALL_BET_VERSION: &str = "small_bet.v1";

/// The smallest bet or raise.
const SMALLEST: usize = 2;
/// How often somebody has to fold to a bet, of 255 times.
const FOLDS_ENOUGH: u8 = 90;
/// A hand that beats so many of the others is checked, or bet, as the network wants.
const GOOD: f32 = 0.65;
/// With two opponents it needs a pot of ten big blinds, as `pot_log` says it: in a small one
/// whoever hides its good hands wins too much.
const POT_OF_TWO: u8 = 100;
/// It is over for this tournament when so many of those bets have been raised.
const RAISES_TO_STOP: u16 = 2;

/// Where the inputs are that the rule reads. Those with several values begin there.
struct Places {
    flop: usize,
    turn: usize,
    raises: usize,
    opponents: usize,
    to_call: usize,
    pot: usize,
    beats: usize,
    legal: usize,
    live: Vec<usize>,
    read: Vec<usize>,
}

fn places() -> &'static Places {
    static PLACES: OnceLock<Places> = OnceLock::new();
    PLACES.get_or_init(|| {
        let all = |wanted: &str| -> Vec<usize> {
            let named = feature_names().iter().enumerate();
            let found = named.filter(|(_, name)| *name == wanted);
            found.map(|(place, _)| place).collect()
        };
        let first = |name: &str| all(name)[0];
        Places {
            flop: first("street[1]"),
            turn: first("street[2]"),
            raises: first("raises_this_street[0]"),
            opponents: first("live_opponents[0]"),
            to_call: first("to_call_log[0]"),
            pot: first("pot_log[0]"),
            beats: first("strength[0]"),
            legal: first("legal[0]"),
            live: all("rival_live[0]"),
            read: all("rival_read[0]"),
        }
    })
}

/// Whether it is over, when it has been raised so many times.
pub fn is_over(punished: u16) -> bool {
    punished >= RAISES_TO_STOP
}

/// Whether, in the decision that these inputs encode, that bet is better than to check.
pub fn is_worth_it(features: &[u8; FEATURE_COUNT]) -> bool {
    let at = places();
    let set = |place: usize| features[place] > 0;
    let few = set(at.opponents) || set(at.opponents + 1) && features[at.pot] >= POT_OF_TWO;
    let turn_to_bet = (set(at.flop) || set(at.turn)) && set(at.raises) && !set(at.to_call);
    turn_to_bet
        && few
        && f32::from(features[at.beats]) / 255.0 < GOOD
        && set(at.legal + SMALLEST)
        && at.live.iter().zip(&at.read).all(|(live, read)| {
            let read = &features[*read..][..READ_LEN];
            let read: &[u8; READ_LEN] = read.try_into().expect("they are together");
            // A bit more than what it is at first, which is not exact.
            // It was measured with the invented people, and nobody makes it any more.
            !set(*live)
                || read[5] >= FOLDS_ENOUGH
                    && strong(read, List::Invented) <= STRONG_AT_FIRST + 0.001
        })
}

/// What somebody does who bets there instead of checking.
pub fn bets(chances: &mut [f32; ACTION_COUNT]) {
    chances[SMALLEST] += std::mem::take(&mut chances[CHECK_OR_CALL]);
}

#[cfg(test)]
mod tests {
    use super::*;

    /// The flop with somebody who has been seen in 60 hands and folds a lot.
    fn decision() -> [u8; FEATURE_COUNT] {
        let at = places();
        let mut features = [0; FEATURE_COUNT];
        for place in [
            at.flop,
            at.raises,
            at.opponents,
            at.legal + SMALLEST,
            at.live[2],
        ] {
            features[place] = 255;
        }
        features[at.beats] = 100;
        // It enters many hands, as «normal» does.
        let read = [125, 62, 24, 150, 83, 130, 8, 204];
        features[at.read[2]..][..READ_LEN].copy_from_slice(&read);
        features
    }

    #[test]
    fn it_only_bets_where_it_was_measured() {
        let at = places();
        assert!(is_worth_it(&decision()));
        // The changes that end it, one by one: what is there, and what it becomes.
        let changes = [
            (at.flop, 0),
            (at.raises, 0),
            (at.to_call, 40),
            (at.beats, 166),
            (at.legal + SMALLEST, 0),
            (at.opponents, 0),
            (at.read[2] + 5, 89),
            // It hardly enters any hand, as the strong ones.
            (at.read[2], 70),
            // Somebody else is there, and it never folds.
            (at.live[0], 255),
        ];
        for (place, value) in changes {
            let mut other = decision();
            other[place] = value;
            assert!(!is_worth_it(&other), "{}", feature_names()[place]);
        }
        let mut two = decision();
        (two[at.opponents], two[at.opponents + 1]) = (0, 255);
        for (pot, worth) in [(99, false), (100, true)] {
            two[at.pot] = pot;
            assert_eq!(is_worth_it(&two), worth);
        }
        assert!(!is_over(1) && is_over(2));
        let mut chances = [0.0; ACTION_COUNT];
        chances[1..4].copy_from_slice(&[0.5, 0.25, 0.25]);
        bets(&mut chances);
        assert_eq!(chances[1..4], [0.0, 0.75, 0.25]);
    }
}
