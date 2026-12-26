//! What somebody wins on the river with a table small enough to learn by heart.
//!
//! The best answer to a network is out of reach for a person, but a habit is not: in such a
//! situation, with such a hand, do this. A table has one play for each kind of decision and
//! each tenth of the hands, from the worst ones to the best ones. [`River::cells`] says what
//! each of its cells is worth, and [`River::follow`] plays a whole table, so that it can be
//! measured like any other way to play.

use super::{
    product, Next, Node, Plays, River, Side, Solution, Walk, ACTION_COUNT, CHECK_OR_CALL, LINES,
    PAIRS,
};

/// Parts of the same size that the hands are told apart in.
pub const GRADES: usize = 10;
pub const CELLS: usize = LINES.len() * GRADES;

/// Which tenth of the hands one is in, if it beats this share of them, in 255 parts.
pub(super) fn grade(share: u8) -> u8 {
    (usize::from(share) * GRADES / 255).min(GRADES - 1) as u8
}

/// The first bet of the river of one player, for one of its sizes.
#[derive(Clone, Copy, Debug, Default, PartialEq)]
pub struct Bet {
    /// How often it bets that much, in all and with a hand that would lose to most of those
    /// of the other one.
    pub often: f64,
    pub bluffs: f64,
    /// How much the bet is, in pots.
    pub size: f64,
    /// The share of bluffs with which a hand that beats nothing else gets the same by calling
    /// as by folding. It counts prizes and not chips.
    pub needed: f64,
}

impl River {
    /// The play of a node that is meant by an action: the nearest smaller size if that one is
    /// not there, and otherwise the smallest one. `None` if there is nothing like that.
    fn meant(&self, node: usize, action: usize) -> Option<usize> {
        let node = &self.nodes[node];
        let there = |action: &usize| {
            node.next[*action].is_some() && self.limits.allow(node.raises, *action)
        };
        if action <= CHECK_OR_CALL {
            return Some(action).filter(there);
        }
        let smaller = (CHECK_OR_CALL + 1..=action).rev().find(there);
        smaller.or_else(|| (action + 1..ACTION_COUNT).find(there))
    }

    /// What player `me` would gain with each action in each cell of a table if it did that
    /// there, instead of what its side does, and then played in the best way. The actions go
    /// together, and before them the grades. Where an action is not possible it gains nothing.
    pub fn cells(&self, sides: [Side; 2], me: usize) -> Result<Vec<f64>, String> {
        let (_, cells) = self.walk(sides, me, true)?;
        Ok(cells)
    }

    /// Adds up the cells of one decision, when `each` has what its plays give in the best way.
    pub(super) fn fill(
        &self,
        cells: &mut [f64],
        node: usize,
        own: &[f64],
        each: &[(usize, Vec<f64>)],
        now: &[f64],
    ) {
        let first = self.nodes[node].line * GRADES;
        for action in 0..ACTION_COUNT {
            // What is never there says nothing: it would only lend its name to another play.
            if !self.limits.allow(self.nodes[node].raises, action) {
                continue;
            }
            let Some(meant) = self.meant(node, action) else {
                continue;
            };
            let place = each.iter().find(|(action, _)| *action == meant);
            let (_, best) = place.expect("every play of the node was valued");
            for pair in 0..PAIRS {
                let cell = first + usize::from(self.grades[pair]);
                cells[cell * ACTION_COUNT + action] += own[pair] * (best[pair] - now[pair]);
            }
        }
    }

    /// Another way to play for `me`: that of its network, but for what a table says. It has
    /// an action for each of its cells, or something else to leave it to the network. The
    /// network has to be asked for every hand before, also for those that it never brings.
    pub fn follow(&mut self, way: usize, me: usize, table: &[i8]) -> Result<usize, String> {
        if table.len() != CELLS {
            return Err(format!("a table has {CELLS} cells"));
        }
        let network = self.plays(Side::of(way))?;
        let mut places = vec![None; self.nodes.len()];
        let mut chances = vec![0.0; PAIRS];
        for (index, node) in self.nodes.iter().enumerate() {
            if node.player != me {
                continue;
            }
            let wanted: [Option<usize>; GRADES] = std::array::from_fn(|grade| {
                let action = usize::try_from(table[node.line * GRADES + grade]).ok()?;
                self.meant(index, action)
            });
            let mut place = [0; ACTION_COUNT];
            for (action, place) in place.iter_mut().enumerate() {
                let start = chances.len();
                let usual = self.chances(&network, index, action);
                chances.extend(
                    usual.iter().zip(&self.grades).map(|(chance, grade)| {
                        match wanted[usize::from(*grade)] {
                            Some(wanted) => f32::from(u8::from(wanted == action)),
                            None => *chance as f32,
                        }
                    }),
                );
                if chances[start..].iter().all(|chance| *chance == 0.0) {
                    chances.truncate(start);
                } else {
                    *place = (start / PAIRS) as u32;
                }
            }
            places[index] = Some(place);
        }
        self.solutions.push(Solution {
            pairs: PAIRS,
            places,
            chances,
        });
        Ok(self.solutions.len() - 1)
    }

    /// The first bets of player `me`, one for each action, times how often it gets there.
    pub fn bets(&self, sides: [Side; 2], me: usize) -> Result<[Bet; ACTION_COUNT], String> {
        let plays: [Plays<'_>; 2] = [self.plays(sides[0])?, self.plays(sides[1])?];
        let mut reach = Vec::new();
        for (player, side) in sides.iter().enumerate() {
            reach.push(self.possible(&self.range(side.way, player)?));
        }
        let total = self.order.met(&reach[0], &reach[1]);
        let mut node = 0;
        if me == 1 {
            reach[0] = product(&reach[0], &self.chances(&plays[0], 0, CHECK_OR_CALL));
            match self.nodes[0].next[CHECK_OR_CALL] {
                Some(Next::Node(next)) => node = next,
                _ => return Err("the second one never speaks".to_owned()),
            }
        }
        let (mut met, mut share) = (vec![0.0; PAIRS], vec![0.0; PAIRS]);
        self.order.fold(1.0, &reach[1 - me], &mut met);
        self.order.show([1.0, 0.5, 0.0], &reach[1 - me], &mut share);
        let mut bets = [Bet::default(); ACTION_COUNT];
        for (action, bet) in bets.iter_mut().enumerate().skip(CHECK_OR_CALL + 1) {
            let Some(Next::Node(next)) = self.nodes[node].next[action] else {
                continue;
            };
            bet.size = self.nodes[next].size;
            bet.needed = self.needed(next)?;
            let chances = self.chances(&plays[me], node, action);
            for (pair, weight) in product(&reach[me], &chances).into_iter().enumerate() {
                let often = weight * met[pair] / total;
                bet.often += often;
                if share[pair] < 0.5 * met[pair] {
                    bet.bluffs += often;
                }
            }
        }
        Ok(bets)
    }

    /// See [`Bet::needed`], for the one who answers the first bet in this node.
    fn needed(&self, node: usize) -> Result<f64, String> {
        let Node { player, next, .. } = &self.nodes[node];
        let end = |action: usize| match next[action] {
            Some(Next::End(end)) => Ok(self.ends[end].0[*player]),
            _ => Err("the hand does not end there".to_owned()),
        };
        let ([left, ..], [won, _, lost]) = (end(0)?, end(CHECK_OR_CALL)?);
        Ok((left - lost) / (won - lost))
    }
}

impl Walk<'_> {
    pub(super) fn wants_cells(&self) -> bool {
        !self.cells.is_empty()
    }
}

#[cfg(test)]
mod tests {
    use super::super::tests::{heads_up, only, play, rivers, whims, whole};
    use super::*;
    use poker_policy::features::{feature_names, FEATURE_COUNT};

    const ALL_IN: usize = ACTION_COUNT - 1;
    const NETWORK: [i8; CELLS] = [-1; CELLS];

    /// What `me` gets with a table in its hands, compared with its network.
    fn gain(river: &mut River, me: usize, table: &[i8; CELLS]) -> f64 {
        let mut sides = [Side::of(0); 2];
        let usual = river.compare(sides, me).unwrap().usual;
        sides[me].solution = Some(river.follow(0, me, table).unwrap());
        river.compare(sides, me).unwrap().usual - usual
    }

    #[test]
    fn a_table_with_nothing_in_it_is_the_network() {
        for spot in rivers(&[1_500; 6], 300, 2) {
            let mut river = whole(spot);
            play(&mut river, 0.0, whims);
            for me in 0..2 {
                assert!(gain(&mut river, me, &NETWORK).abs() < 1e-6);
            }
        }
    }

    #[test]
    fn a_cell_is_worth_what_playing_it_gives_if_nothing_comes_after() {
        // After a bet of everything all that is left is to fold or to call.
        let mut river = whole(heads_up(0, 200, 900));
        play(&mut river, 0.0, whims);
        let cells = river.cells([Side::of(0); 2], 1).unwrap();
        let all_in = LINES.len() - 2;
        let mut seen = 0;
        for grade in 0..GRADES {
            let cell = all_in * GRADES + grade;
            for action in [0, CHECK_OR_CALL] {
                let mut table = NETWORK;
                table[cell] = action as i8;
                let (worth, real) = (
                    cells[cell * ACTION_COUNT + action],
                    gain(&mut river, 1, &table),
                );
                assert!(
                    (worth - real).abs() < 1e-6,
                    "{grade} {action}: {worth} {real}"
                );
                seen += usize::from(worth.abs() > 1e-4);
            }
        }
        assert!(seen > 10, "{seen}");
        // The worst hands lose by calling, and the best ones by folding.
        let of = |grade: usize, action| cells[(all_in * GRADES + grade) * ACTION_COUNT + action];
        assert!(of(0, 0) > 0.0 && of(0, CHECK_OR_CALL) < 0.0);
        assert!(of(GRADES - 1, 0) < 0.0 && of(GRADES - 1, CHECK_OR_CALL) > 0.0);
    }

    #[test]
    fn a_table_wins_no_more_than_the_best_answer() {
        for spot in rivers(&[1_500; 6], 340, 3) {
            let mut river = whole(spot);
            play(&mut river, 0.0, whims);
            for me in 0..2 {
                let answer = river.compare([Side::of(0); 2], me).unwrap();
                let cells = river.cells([Side::of(0); 2], me).unwrap();
                let table: [i8; CELLS] = std::array::from_fn(|cell| {
                    let values = &cells[cell * ACTION_COUNT..][..ACTION_COUNT];
                    let best = (0..ACTION_COUNT).max_by(|a, b| values[*a].total_cmp(&values[*b]));
                    best.filter(|best| values[*best] > 0.0)
                        .map_or(-1, |best| best as i8)
                });
                let won = gain(&mut river, me, &table);
                let most = answer.best - answer.usual;
                assert!(won > 0.3 * most && won < most + 1e-6, "{won} {most}");
            }
        }
    }

    #[test]
    fn a_play_that_is_not_there_is_the_nearest_smaller_one() {
        // With less than a pot behind, a bet of one is all in.
        let river = whole(heads_up(0, 600, 400));
        assert_eq!(river.meant(0, 0), None);
        assert_eq!(river.meant(0, CHECK_OR_CALL), Some(CHECK_OR_CALL));
        let legal = |action: usize| river.nodes[0].next[action].is_some();
        assert!(legal(4) && !legal(5) && !legal(6) && legal(ALL_IN));
        assert_eq!(river.meant(0, 6), Some(4));
        assert_eq!(river.meant(0, ALL_IN), Some(ALL_IN));
        // Whoever answers to that has no raise at all.
        let Some(Next::Node(facing)) = river.nodes[0].next[ALL_IN] else {
            panic!("the other one answers")
        };
        assert_eq!(river.meant(facing, 5), None);
        assert_eq!(river.meant(facing, 0), Some(0));
    }

    #[test]
    fn bets_are_counted_with_the_hands_that_make_them() {
        let mut river = whole(heads_up(0, 200, 2_000));
        // Everybody bets the pot, and then nobody goes on.
        play(&mut river, 0.0, |row| {
            only(if row[FEATURE_COUNT - ACTION_COUNT] == 0 {
                6
            } else {
                0
            })
        });
        let bets = river.bets([Side::of(0); 2], 0).unwrap();
        assert!((bets[6].often - 1.0).abs() < 1e-6 && (bets[6].size - 1.0).abs() < 1e-6);
        // With any hand at all, half of them are worse than half of the others.
        assert!((bets[6].bluffs - 0.5).abs() < 0.05, "{:?}", bets[6]);
        assert!(bets
            .iter()
            .enumerate()
            .all(|(action, bet)| action == 6 || bet.often == 0.0));
        // Nobody checks, so the second one never has the chance.
        assert_eq!(river.bets([Side::of(0); 2], 1).unwrap()[6].often, 0.0);
    }

    #[test]
    fn a_bet_with_the_worst_hands_is_a_bluff_and_with_the_best_ones_it_is_not() {
        let names = feature_names();
        let strength = names.iter().position(|name| name == "strength[0]").unwrap();
        for (worst, bluffs) in [(true, 1.0), (false, 0.0)] {
            let mut river = whole(heads_up(0, 200, 2_000));
            // A third of the hands bet the pot, and then nobody goes on.
            play(&mut river, 0.0, |row| {
                let bets = if worst {
                    row[strength] < 85
                } else {
                    row[strength] > 170
                };
                only(match row[FEATURE_COUNT - ACTION_COUNT] {
                    0 if bets => 6,
                    0 => CHECK_OR_CALL,
                    _ => 0,
                })
            });
            let bet = river.bets([Side::of(0); 2], 0).unwrap()[6];
            assert!(bet.often > 0.2 && bet.often < 0.45, "{bet:?}");
            assert!((bet.bluffs / bet.often - bluffs).abs() < 1e-6, "{bet:?}");
            // With two players left all the chips are worth the same: one pot to win two.
            assert!((bet.needed - 1.0 / 3.0).abs() < 1e-6, "{bet:?}");
        }
    }

    #[test]
    fn a_play_that_is_never_there_has_no_cell() {
        let mut river = whole(heads_up(0, 200, 4_000));
        play(&mut river, 0.0, whims);
        let cells = river.cells([Side::of(0); 2], 0).unwrap();
        // After a raise all that is left is to fold, to call or to go all in.
        let raised = &cells[(LINES.len() - 1) * GRADES * ACTION_COUNT..];
        let mut each = [0.0f64; ACTION_COUNT];
        for (place, value) in raised.iter().enumerate() {
            each[place % ACTION_COUNT] += value.abs();
        }
        let there: Vec<_> = (0..ACTION_COUNT).filter(|at| each[*at] > 0.0).collect();
        assert_eq!(there, [0, CHECK_OR_CALL, ALL_IN]);
    }

    #[test]
    fn a_way_to_play_that_is_not_there_is_an_error() {
        let mut river = whole(heads_up(0, 200, 900));
        play(&mut river, 0.0, whims);
        assert!(river.follow(1, 0, &NETWORK).is_err());
        assert!(river.bets([Side::of(0), Side::of(1)], 0).is_err());
        assert!(river.values([Side::of(1), Side::of(0)]).is_err());
    }
}
