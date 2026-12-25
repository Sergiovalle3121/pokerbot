//! One rule for the river that self-play does not find on its own.
//!
//! Against a single opponent who bets about the pot or more, a hand that beats enough of
//! all hands is not folded. How many it has to beat grows with the bet. The reasons are in
//! `training/pokerlab_training/selfplay/river_rule.py`, where the rule was measured.
//!
//! The rule only reads the bytes that the network sees, and its table is the one that
//! Python wrote, not another calculation of the same. A model plays with it if its
//! manifest says so.

use crate::features::FEATURE_COUNT;

/// How a manifest names the rule. With another table it needs another name.
pub const RIVER_RULE_VERSION: &str = "river_rule.v1";

/// For each value of `pot_odds[0]`, the lowest of `strength[0]` that is not folded, or
/// 256 if the rule is not about that bet.
const LIMITS: [u16; 256] = include!("../golden/river_rule.v1.json");

/// Where the encoder writes what the rule reads. A test compares them with its names.
const ON_THE_RIVER: usize = 3;
const ONE_OPPONENT: usize = 9;
const TO_CALL: usize = 63;
const POT_ODDS: usize = 64;
const STRENGTH: usize = 407;

/// Whether the rule takes the fold away from the decision that these inputs encode.
pub fn forbids_fold(features: &[u8; FEATURE_COUNT]) -> bool {
    features[ON_THE_RIVER] > 0
        && features[ONE_OPPONENT] > 0
        && features[TO_CALL] > 0
        && u16::from(features[STRENGTH]) >= LIMITS[usize::from(features[POT_ODDS])]
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::features::feature_names;

    /// The river, a single opponent who bet `odds`, and a hand of this strength.
    fn decision(odds: u8, strength: u8) -> [u8; FEATURE_COUNT] {
        let mut features = [0; FEATURE_COUNT];
        features[ON_THE_RIVER] = 255;
        features[ONE_OPPONENT] = 255;
        features[TO_CALL] = 90;
        features[POT_ODDS] = odds;
        features[STRENGTH] = strength;
        features
    }

    #[test]
    fn the_rule_reads_the_inputs_that_python_reads() {
        for (at, name) in [
            (ON_THE_RIVER, "street[3]"),
            (ONE_OPPONENT, "live_opponents[0]"),
            (TO_CALL, "to_call_log[0]"),
            (POT_ODDS, "pot_odds[0]"),
            (STRENGTH, "strength[0]"),
        ] {
            let found = feature_names().iter().position(|other| other == name);
            assert_eq!(found, Some(at), "{name}");
        }
    }

    #[test]
    fn the_hand_to_keep_grows_with_the_bet() {
        assert!(LIMITS.windows(2).skip(84).all(|pair| pair[0] <= pair[1]));
        // The price, in parts of 255, of a bet of so many pots, and what to beat with it.
        for (odds, percent) in [(85, 73), (91, 78), (102, 82), (109, 88), (127, 94)] {
            let limit = (255.0 * f64::from(percent) / 100.0).round() as u8;
            assert!(forbids_fold(&decision(odds, limit)), "{odds}");
            assert!(forbids_fold(&decision(odds, 255)), "{odds}");
            assert!(!forbids_fold(&decision(odds, limit - 1)), "{odds}");
        }
        // It says nothing of a bet of 0.94 pots, whatever the hand.
        assert!(!forbids_fold(&decision(83, 255)));
    }

    #[test]
    fn the_rule_is_only_for_a_bet_of_one_opponent_on_the_river() {
        let bet = decision(102, 220);
        assert!(forbids_fold(&bet));
        for (at, instead) in [(ON_THE_RIVER, 2), (ONE_OPPONENT, 10), (TO_CALL, 0)] {
            let mut other = bet;
            other[at] = 0;
            if instead > 0 {
                other[instead] = 255; // the turn, or two opponents
            }
            assert!(!forbids_fold(&other), "{at}");
        }
    }
}
