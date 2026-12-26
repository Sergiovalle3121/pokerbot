//! Decisions of a turn that has been worked out, for a network to learn from them.
//!
//! To work out a turn takes seconds, and a network answers thousands of decisions in one: see
//! `crate::lessons`.

use super::{Solution, Turn, ACTION_COUNT, FEATURE_COUNT, TURN_PAIRS};
use crate::lessons::{draw, met};
use poker_policy::styles::SplitMix64;

impl Turn {
    /// Draws decisions that `me` takes on this turn, by how often they come when the two begin
    /// it with these hands and play it as `solutions`, and writes the inputs of a network in each
    /// one and what `me` does there.
    pub fn lessons(
        &self,
        ranges: &[Vec<f64>; 2],
        me: usize,
        solutions: &[Solution; 2],
        random: &mut SplitMix64,
        features: &mut [u8],
        chances: &mut [f32],
    ) -> Result<(), String> {
        let count = chances.len() / ACTION_COUNT;
        assert_eq!(features.len(), count * FEATURE_COUNT);
        let drawn = draw(&self.met(ranges, me, solutions)?, count, random);
        let drawn = drawn.ok_or_else(|| "it has nothing to decide on this turn".to_owned())?;
        let hands = self.hands(4);
        let rows = features.chunks_exact_mut(FEATURE_COUNT);
        let rows = rows.zip(chances.chunks_exact_mut(ACTION_COUNT));
        for ((node, pair), (features, chances)) in drawn.into_iter().zip(rows) {
            let hand = usize::from(hands.of_pair[pair]);
            self.write_row(self.past() + node * hands.inputs.len() + hand, features);
            for (action, chance) in chances.iter_mut().enumerate() {
                let does = solutions[me].chances(node, action);
                *chance = does.expect("the solution is of whoever decides there")[pair];
            }
            let whole: f32 = chances.iter().sum();
            chances.iter_mut().for_each(|chance| *chance /= whole);
        }
        Ok(())
    }

    /// Each decision of `me`, and how often it comes with each pair.
    fn met(
        &self,
        ranges: &[Vec<f64>; 2],
        me: usize,
        solutions: &[Solution; 2],
    ) -> Result<Vec<(usize, Vec<f64>)>, String> {
        let does = |node: usize, action| {
            let does = solutions[self.nodes[node].player].chances(node, action);
            let does = does.ok_or_else(|| "a solution is of the other one".to_owned())?;
            Ok(does.iter().map(|chance| f64::from(*chance)).collect())
        };
        let meets = |reach: &[f64]| {
            let mut often = vec![0.0; TURN_PAIRS];
            self.all.fold(1.0, reach, &mut often);
            often
        };
        met(self, ranges, me, does, meets)
    }
}

#[cfg(test)]
mod tests {
    use super::super::tests::{heads_up, plan, sizes, some_hands};
    use super::*;
    use std::collections::HashMap;

    #[test]
    fn the_lessons_are_what_the_solution_does_as_often_as_it_comes() {
        let mut random = SplitMix64(4);
        let turn = heads_up(300, 900, sizes(&[3, 5], &[], &[5]), 1);
        let ranges = some_hands(&mut random, 40);
        let solutions = turn.solve(&ranges, 0, &plan(20, 12, 1), || true);
        let solutions = solutions.unwrap().unwrap();
        for me in 0..2 {
            const COUNT: usize = 6_000;
            let mut features = vec![0; COUNT * FEATURE_COUNT];
            let mut chances = vec![0.0; COUNT * ACTION_COUNT];
            let (given, taken) = (&mut features, &mut chances);
            turn.lessons(&ranges, me, &solutions, &mut random, given, taken)
                .unwrap();
            let mut seen: HashMap<&[u8], (usize, &[f32])> = HashMap::new();
            let rows = features.chunks(FEATURE_COUNT);
            for (row, does) in rows.zip(chances.chunks(ACTION_COUNT)) {
                let known = seen.entry(row).or_insert((0, does));
                known.0 += 1;
            }
            let decisions = turn.met(&ranges, me, &solutions).unwrap();
            let total: f64 = decisions.iter().flat_map(|(_, often)| often).sum();
            let (hands, mut there) = (turn.hands(4), 0);
            for (node, often) in &decisions {
                assert_eq!(turn.nodes[*node].player, me);
                // Hands that a network cannot tell apart are the same row.
                let mut of_hand = vec![(0.0, 0.0, 0); hands.inputs.len()];
                for (pair, often) in often.iter().enumerate() {
                    let of_hand = &mut of_hand[usize::from(hands.of_pair[pair])];
                    of_hand.0 += often / total;
                    if *often > of_hand.1 {
                        *of_hand = (of_hand.0, *often, pair);
                    }
                }
                for (hand, (often, most, pair)) in of_hand.into_iter().enumerate() {
                    let mut row = [0; FEATURE_COUNT];
                    turn.write_row(turn.past() + node * hands.inputs.len() + hand, &mut row);
                    let (times, does) = seen.remove(&row[..]).unwrap_or((0, &[]));
                    let (times, often) = (times as f64, often * COUNT as f64);
                    assert!((times - often).abs() < 40.0, "{times} {often}");
                    let alone = hands.of_pair.iter().enumerate();
                    let mut alone = alone.filter(|(pair, of)| {
                        usize::from(**of) == hand && ranges[me][*pair] > 0.0 && most > 0.0
                    });
                    if times > 0.0 && alone.nth(1).is_none() {
                        let known = turn.with_cards(
                            &solutions[me],
                            *node,
                            poker_policy::eval::cards_mask(&turn.pairs[pair]),
                        );
                        assert_eq!(does, known.unwrap());
                        there += 1;
                    }
                }
            }
            assert!(seen.is_empty() && there > 30, "{} {there}", seen.len());
        }
    }
}
