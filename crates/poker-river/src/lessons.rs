//! Decisions that have been worked out, for a network to learn from them.
//!
//! It takes a while to work out a street, and a network answers thousands of decisions in a
//! second. With a network that has learned what is worked out, somebody can be trained to win
//! against a bot that works it out.

use super::solve::{Allowed, Tree};
use super::*;
use poker_policy::styles::SplitMix64;

/// How often the other one bets, raises or calls without looking at its cards. What it should
/// never do has to be answered too.
const STRANGE: f64 = 0.5;

/// Each decision of `me`, and how often it comes with each pair, when the two begin with these
/// hands. `does` is how likely whoever decides in a node is to do something there with each
/// pair, and `meets` is how often each pair meets some hands.
pub(super) fn met(
    tree: &impl Tree,
    ranges: &[Vec<f64>; 2],
    me: usize,
    does: impl Fn(usize, usize) -> Result<Vec<f64>, String>,
    meets: impl Fn(&[f64]) -> Vec<f64>,
) -> Result<Vec<(usize, Vec<f64>)>, String> {
    let mut decisions = Vec::new();
    let mut left = vec![(0, ranges.clone())];
    while let Some((node, reach)) = left.pop() {
        let player = tree.player(node);
        if player == me {
            let mut often = meets(&reach[1 - me]);
            for (often, own) in often.iter_mut().zip(&reach[me]) {
                *often = (*often * own).max(0.0);
            }
            decisions.push((node, often));
        }
        let next = tree.next(node);
        let open = next.iter().filter(|(action, _)| *action > 0).count();
        for (action, next) in next {
            let Next::Node(after) = next else {
                continue;
            };
            let does = does(node, action)?;
            let mut reach = reach.clone();
            for (reach, chance) in reach[player].iter_mut().zip(does) {
                *reach *= if player == me {
                    chance
                } else {
                    (1.0 - STRANGE) * chance + STRANGE / open as f64
                };
            }
            left.push((after, reach));
        }
    }
    Ok(decisions)
}

/// Draws so many of those decisions, each one with a pair, by how often they come.
pub(super) fn draw(
    decisions: &[(usize, Vec<f64>)],
    count: usize,
    random: &mut SplitMix64,
) -> Option<Vec<(usize, usize)>> {
    let total: f64 = decisions.iter().flat_map(|(_, often)| often).sum();
    if total <= 0.0 {
        return None;
    }
    // They are drawn at the same distance from each other, so that all kinds are there.
    let step = total / count as f64;
    let (mut sum, mut next) = (0.0, step * f64::from(random.unit()));
    let mut drawn = Vec::with_capacity(count);
    for (node, often) in decisions {
        for (pair, often) in often.iter().enumerate() {
            sum += often;
            while next < sum && drawn.len() < count {
                drawn.push((*node, pair));
                next += step;
            }
        }
    }
    // The sums are not exact.
    let last = drawn.last().copied();
    drawn.resize(count, last.expect("something is drawn before all of it"));
    Some(drawn)
}

impl River {
    /// Draws decisions that `me` takes when each of the two has the hands of its side and plays
    /// like it, by how often they come and how much there is to win in them, and writes the
    /// inputs of a network in each one and what `me` does there.
    pub fn lessons(
        &self,
        sides: [Side; 2],
        me: usize,
        random: &mut SplitMix64,
        features: &mut [u8],
        chances: &mut [f32],
    ) -> Result<(), String> {
        let count = chances.len() / ACTION_COUNT;
        assert_eq!(features.len(), count * FEATURE_COUNT);
        let plays = [self.plays(sides[0])?, self.plays(sides[1])?];
        let ranges = [self.range(sides[0].way, 0)?, self.range(sides[1].way, 1)?];
        let tree = Allowed {
            river: self,
            allow: |node: usize, action| self.limits.allow(self.nodes[node].raises, action),
        };
        let does = |node: usize, action| {
            let player = self.nodes[node].player;
            Ok(self.chances(&plays[player], node, action))
        };
        let meets = |reach: &[f64]| {
            let mut often = vec![0.0; PAIRS];
            self.order.fold(1.0, reach, &mut often);
            often
        };
        let mut decisions = met(&tree, &ranges, me, does, meets)?;
        for (node, often) in &mut decisions {
            let pot = self.nodes[*node].pot;
            often.iter_mut().for_each(|often| *often *= pot);
        }
        let drawn = draw(&decisions, count, random);
        let drawn = drawn.ok_or_else(|| "it has nothing to decide on this river".to_owned())?;

        let hands = self.hands(5);
        let rows = features.chunks_exact_mut(FEATURE_COUNT);
        let rows = rows.zip(chances.chunks_exact_mut(ACTION_COUNT));
        let mut there: Option<(usize, [Vec<f64>; ACTION_COUNT])> = None;
        for ((node, pair), (features, chances)) in drawn.into_iter().zip(rows) {
            let hand = usize::from(hands.of_pair[pair]);
            self.write_row(self.past() + node * hands.inputs.len() + hand, features);
            // Those of the same decision come together.
            if there.as_ref().is_none_or(|(known, _)| *known != node) {
                let each = |action| self.chances(&plays[me], node, action);
                there = Some((node, std::array::from_fn(each)));
            }
            let (_, does) = there.as_ref().expect("it has just been written");
            let whole: f64 = does.iter().map(|does| does[pair]).sum();
            for (chance, does) in chances.iter_mut().zip(does) {
                *chance = (does[pair] / whole) as f32;
            }
        }
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::super::tests::{heads_up, play, whims, whole};
    use super::*;
    use std::collections::HashMap;

    #[test]
    fn the_lessons_are_what_is_done_as_often_as_it_comes_and_for_as_much() {
        const COUNT: usize = 40_000;
        let mut river = whole(heads_up(0, 300, 900));
        play(&mut river, -1.0, whims);
        let plan = Plan {
            iterations: 30,
            plays: std::array::from_fn(|action| [3, 5, 9].contains(&action)),
            mixture: vec![1.0],
            known: 1.0,
            copied: Vec::new(),
            recognised: false,
            any: 0.0,
            least: 0.0,
            exit: None,
            near: 0.0,
        };
        let solution = Some(river.solve(0, &plan).unwrap());
        let sides = [Side { way: 0, solution }, Side::of(0)];
        let plays = sides.map(|side| river.plays(side).unwrap());

        // How often each of its pairs gets to each decision, against each pair of the other one.
        let ranges = [0, 1].map(|player| river.range(0, player).unwrap());
        let mut expected = HashMap::new();
        let mut left = vec![(0, ranges)];
        while let Some((node, reach)) = left.pop() {
            let here = &river.nodes[node];
            if here.player == 0 {
                let mut often = vec![0.0; river.hands(5).inputs.len()];
                for (pair, own) in reach[0].iter().enumerate() {
                    let cards = cards_mask(&river.pairs[pair]);
                    let others = river.pairs.iter().zip(&reach[1]);
                    let others = others.filter(|(other, _)| cards_mask(*other) & cards == 0);
                    let others: f64 = others.map(|(_, other)| other).sum();
                    let hand = usize::from(river.hands(5).of_pair[pair]);
                    often[hand] += own * others * here.pot;
                }
                for (hand, often) in often.into_iter().enumerate() {
                    let mut row = [0; FEATURE_COUNT];
                    river.write_row(
                        river.past() + node * river.hands(5).inputs.len() + hand,
                        &mut row,
                    );
                    expected.insert(row.to_vec(), (node, hand, often));
                }
            }
            let open: Vec<usize> = (0..ACTION_COUNT)
                .filter(|action| here.next[*action].is_some())
                .filter(|action| river.limits.allow(here.raises, *action))
                .collect();
            let strange = 0.5 / open.iter().filter(|action| **action > 0).count() as f64;
            for action in open {
                if let Some(Next::Node(after)) = here.next[action] {
                    let mut reach = reach.clone();
                    let does = river.chances(&plays[here.player], node, action);
                    for (reach, does) in reach[here.player].iter_mut().zip(does) {
                        *reach *= if here.player == 0 {
                            does
                        } else {
                            strange + 0.5 * does
                        };
                    }
                    left.push((after, reach));
                }
            }
        }

        let mut features = vec![0; COUNT * FEATURE_COUNT];
        let mut chances = vec![0.0; COUNT * ACTION_COUNT];
        let mut random = SplitMix64(3);
        river
            .lessons(sides, 0, &mut random, &mut features, &mut chances)
            .unwrap();
        let mut times: HashMap<&[u8], usize> = HashMap::new();
        let mut decisions = std::collections::HashSet::new();
        let rows = features.chunks(FEATURE_COUNT);
        for (row, done) in rows.zip(chances.chunks(ACTION_COUNT)) {
            *times.entry(row).or_default() += 1;
            let (node, hand, _) = expected[row];
            decisions.insert(node);
            let of_hand = river.hands(5).of_pair.iter();
            let pairs: Vec<usize> = of_hand
                .enumerate()
                .filter(|(_, of)| usize::from(**of) == hand)
                .map(|(pair, _)| pair)
                .collect();
            let known = pairs.iter().any(|pair| {
                done.iter().enumerate().all(|(action, done)| {
                    let does = river.chances(&plays[0], node, action)[*pair];
                    (does - f64::from(*done)).abs() < 1e-5
                })
            });
            assert!(known, "nobody does {done:?} there");
        }
        let total: f64 = expected.values().map(|(_, _, often)| often).sum();
        for (row, (node, _, often)) in &expected {
            let often = COUNT as f64 * often / total;
            let times = *times.get(row.as_slice()).unwrap_or(&0) as f64;
            assert!((times - often).abs() < 13.0, "{times} {often} in {node}");
        }
        assert!(decisions.len() > 10, "{}", decisions.len());
    }
}
