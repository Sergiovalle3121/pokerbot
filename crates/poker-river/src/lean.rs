//! Another way to play: that of a network, but doing each thing more or less often than it.
//!
//! Nobody has the network of a person, but everybody at the table sees how often they bet or
//! fold. If the chances of the network are multiplied by the same number everywhere, it does
//! that as often as they do and still with the hands with which it makes the most sense.
//! People who bet seldom begin by not bluffing, so the bets of the worst hands may move more.

use poker_policy::features::{feature_names, ACTION_COUNT, CARD_FEATURES, FOLD};

use super::River;

/// Before the flop, until somebody raises and after that. After the flop, with nothing to call
/// and with something.
pub const KINDS: usize = 4;

/// In each kind of decision, how many times likelier it is to fold, and to bet or raise, than
/// the network, when both are compared with checking or calling. That is with the best hand:
/// with one that beats nobody, the bets move as many times that much as the last value says.
pub type Leaning = [[f64; 3]; KINDS];

/// Where the network sees something, by its name.
fn place(wanted: &str) -> usize {
    let names = feature_names();
    let found = names.iter().position(|name| name == wanted);
    found.expect("the network sees it")
}

impl River {
    /// Adds the way to play of the networks of another one, with each of the two players
    /// leaning in its own way, and says which one it is.
    pub fn lean(&mut self, way: usize, leanings: [Leaning; 2]) -> Result<usize, String> {
        if leanings
            .iter()
            .flatten()
            .flatten()
            .any(|times| !times.is_finite() || *times < 0.0)
        {
            return Err("nothing can be done less often than never".to_owned());
        }
        let mut policy = self
            .policies
            .get(way)
            .ok_or("there is no such way to play")?
            .clone();
        let quiet = place("raises_this_street[0]");
        let beats = place("strength[0]") - CARD_FEATURES.start;
        // The rows are the earlier decisions, with every hand, and then those of the river.
        let earlier = self.spot.decisions.iter().map(|past| {
            let later = usize::from(past.shown > 0);
            let kind = 2 * later + usize::from(past.features[quiet] == 0);
            let player = usize::from(past.seat == self.spot.seats[1]);
            (past.shown, player, kind)
        });
        let river = self.nodes.iter().map(|node| {
            let kind = 2 + usize::from(node.raises > 0);
            (5, node.player, kind)
        });
        let mut rows = policy.chunks_exact_mut(ACTION_COUNT);
        for (shown, player, kind) in earlier.chain(river) {
            let [folds, raises, worst] = leanings[player][kind];
            let inputs = &self.hands(shown).inputs;
            // The hands go first: the other way round, a row would be lost at the end.
            for (input, row) in inputs.iter().zip(rows.by_ref()) {
                let loses = 1.0 - f64::from(input[beats]) / 255.0;
                let raises = raises.powf(1.0 + (worst - 1.0) * loses);
                let mut chances = [0.0; ACTION_COUNT];
                for (action, (new, chance)) in chances.iter_mut().zip(&*row).enumerate() {
                    *new = f64::from(*chance) * [folds, 1.0, raises][action.min(2)];
                }
                let mut total: f64 = chances.iter().sum();
                if total <= 0.0 {
                    // It would never do any of what the network does here.
                    (chances[FOLD + 1], total) = (1.0, 1.0);
                }
                for (chance, new) in row.iter_mut().zip(chances) {
                    *chance = (new / total) as f32;
                }
            }
        }
        self.policies.push(policy);
        Ok(self.policies.len() - 1)
    }
}

#[cfg(test)]
mod tests {
    use super::super::tests::{legal, play, rivers, whims, whole};
    use super::*;
    use crate::{Decision, PAIRS};

    #[test]
    fn whoever_leans_does_each_thing_as_many_times_likelier() {
        for spot in rivers(&[400; 3], 31, 6) {
            let mut river = whole(spot);
            play(&mut river, 0.0, whims);
            let usual = [[1.0, 1.0, 4.0]; KINDS];
            let same = river.lean(0, [usual; 2]).unwrap();
            let one = [
                [1.0, 1.0, 1.0],
                [3.0, 1.0, 1.0],
                [1.0, 0.0, 1.0],
                [0.5, 2.0, 2.0],
            ];
            let leans = river.lean(0, [one, usual]).unwrap();
            assert_eq!((same, leans), (1, 2));
            for (new, old) in river.policies[same].iter().zip(&river.policies[0]) {
                assert!((new - old).abs() < 1e-6);
            }
            let (width, past) = (river.hands(5).inputs.len(), river.past());
            let mut features = [0; poker_policy::features::FEATURE_COUNT];
            for (index, node) in river.nodes.iter().enumerate() {
                for hand in 0..width {
                    let row = past + index * width + hand;
                    let [old, new] = [0, leans].map(|way| {
                        let start = row * ACTION_COUNT;
                        &river.policies[way][start..start + ACTION_COUNT]
                    });
                    assert!((new.iter().sum::<f32>() - 1.0).abs() < 1e-5);
                    river.write_row(row, &mut features);
                    let faced = legal(&features, FOLD);
                    assert_eq!(faced, node.raises > 0);
                    if node.player == 1 {
                        assert!(new
                            .iter()
                            .zip(old)
                            .all(|(new, old)| (new - old).abs() < 1e-6));
                    } else if !faced {
                        assert!(new[2..].iter().all(|chance| *chance == 0.0));
                    } else {
                        // Twice with a hand that beats all of them, and four times with none.
                        let ratio = |row: &[f32], action: usize| row[action] / row[1];
                        let beats = f32::from(features[place("strength[0]")]) / 255.0;
                        let more = 2f32.powf(2.0 - beats);
                        assert!((ratio(new, 0) - 0.5 * ratio(old, 0)).abs() < 1e-3);
                        assert!((ratio(new, 9) - more * ratio(old, 9)).abs() < 1e-3);
                    }
                }
            }
            // The hands that it brings are others, and those of the other player are not.
            let seldom = [usual[0], usual[0], [1.0, 0.3, 1.0], usual[0]];
            let leans = river.lean(0, [seldom, usual]).unwrap();
            let moved = |me: usize| -> f64 {
                let [old, new] = [0, leans].map(|way| river.range(way, me).unwrap());
                (0..PAIRS).map(|pair| (old[pair] - new[pair]).abs()).sum()
            };
            assert!(moved(1) < 1e-6, "{}", moved(1));
            let first = river.spot.seats[0];
            let quiet = |past: &&Decision| past.seat == first && past.shown > 0;
            let decided = river.spot.decisions.iter().filter(quiet).count();
            assert_eq!(moved(0) > 1e-3, decided > 0, "{} {decided}", moved(0));
            assert!(river.lean(9, [one; 2]).is_err());
            assert!(river.lean(0, [[[-1.0; 3]; KINDS]; 2]).is_err());
        }
    }
}
