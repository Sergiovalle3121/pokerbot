//! Where one way to play the river wins or loses compared with another one.
//!
//! What one of them wins more is the sum of what each of its decisions adds, if from there on
//! the player went back to the other way. [`River::changes`] tells those parts apart by what
//! the other way would do, by what is done instead and by how good the hand is.

use super::table::GRADES;
use super::{add, product, Next, Plays, River, Side, CHECK_OR_CALL, PAIRS};

/// What can be done: fold, check, call, bet up to half a pot, bet more than that, and raise.
pub const DEEDS: usize = 6;
/// With a bit more, because chips cannot be split.
const HALF_A_POT: f64 = 0.51;

/// A value for each deed, each one that is done instead of it and each grade of the hand.
#[derive(Clone, Debug, PartialEq)]
pub struct Changes {
    /// How often. What stays the same is here too.
    pub often: Vec<f64>,
    /// What it adds, in big blinds.
    pub gain: Vec<f64>,
}

struct Comparison<'a> {
    river: &'a River,
    me: usize,
    before: Plays<'a>,
    now: Plays<'a>,
    other: Plays<'a>,
    found: Changes,
}

impl River {
    /// What player `me` gains because it plays as its side says, and not as a solution with
    /// this number or, without one, as its network.
    pub fn changes(
        &self,
        sides: [Side; 2],
        me: usize,
        before: Option<usize>,
    ) -> Result<Changes, String> {
        let before = Side {
            solution: before,
            ..sides[me]
        };
        let own = self.possible(&self.range(sides[me].way, me)?);
        let other = self.possible(&self.range(sides[1 - me].way, 1 - me)?);
        let total = self.order.met(&own, &other);
        if total <= 0.0 {
            return Err("the two players cannot have reached this river".to_owned());
        }
        let nothing = vec![0.0; DEEDS * DEEDS * GRADES];
        let mut comparison = Comparison {
            river: self,
            me,
            before: self.plays(before)?,
            now: self.plays(sides[me])?,
            other: self.plays(sides[1 - me])?,
            found: Changes {
                often: nothing.clone(),
                gain: nothing,
            },
        };
        comparison.worth(Next::Node(0), &own, &other);
        let mut found = comparison.found;
        for value in found.often.iter_mut().chain(&mut found.gain) {
            *value /= total;
        }
        Ok(found)
    }

    /// The plays of a decision that are in the tree, and how likely each pair makes them. What
    /// is left out counts as a call.
    fn in_tree(&self, plays: &Plays<'_>, node: usize) -> Vec<(usize, Next, Vec<f64>)> {
        let mut left_out = vec![0.0; PAIRS];
        let mut found = Vec::new();
        for (action, next) in self.nodes[node].next.iter().enumerate() {
            let chances = self.chances(plays, node, action);
            match next {
                Some(next) if self.limits.allow(self.nodes[node].raises, action) => {
                    found.push((action, *next, chances));
                }
                _ => add(&mut left_out, &chances),
            }
        }
        for (action, _, chances) in &mut found {
            if *action == CHECK_OR_CALL {
                add(chances, &left_out);
            }
        }
        found
    }

    fn deed(&self, node: usize, action: usize) -> usize {
        let node = &self.nodes[node];
        match (action, node.raises) {
            (0, _) => 0,
            (CHECK_OR_CALL, 0) => 1,
            (CHECK_OR_CALL, _) => 2,
            (_, 0) => match node.next[action] {
                Some(Next::Node(next)) if self.nodes[next].size > HALF_A_POT => 4,
                _ => 3,
            },
            _ => 5,
        }
    }
}

impl Comparison<'_> {
    /// What the rest of the hand gives to each pair of `me` in the old way, times how often the
    /// other one gets there. `own` is how often each pair gets there in the new one.
    fn worth(&mut self, next: Next, own: &[f64], other: &[f64]) -> Vec<f64> {
        let river = self.river;
        let mut worth = vec![0.0; PAIRS];
        let index = match next {
            Next::Node(index) => index,
            Next::End(index) => {
                let values = river.ends[index].0[self.me];
                river.order.end(values, other, &mut worth);
                return worth;
            }
        };
        if river.nodes[index].player != self.me {
            for (_, next, chances) in river.in_tree(&self.other, index) {
                let other = product(other, &chances);
                if other.iter().any(|weight| *weight > 0.0) {
                    add(&mut worth, &self.worth(next, own, &other));
                }
            }
            return worth;
        }

        let before = river.in_tree(&self.before, index);
        let now = river.in_tree(&self.now, index);
        let mut each = Vec::new();
        for ((_, next, now), (_, _, before)) in now.iter().zip(&before) {
            let part = self.worth(*next, &product(own, now), other);
            add(&mut worth, &product(&part, before));
            each.push(part);
        }
        let deed: Vec<usize> = now
            .iter()
            .map(|(action, ..)| river.deed(index, *action))
            .collect();
        let mut met = vec![0.0; PAIRS];
        river.order.fold(1.0, other, &mut met);
        for pair in (0..PAIRS).filter(|pair| own[*pair] > 0.0) {
            let grade = usize::from(river.grades[pair]);
            let place = |from: usize, to: usize| (deed[from] * DEEDS + deed[to]) * GRADES + grade;
            let chances = now.iter().zip(&before);
            let chances: Vec<[f64; 2]> = chances
                .map(|(now, before)| [before.2[pair], now.2[pair]])
                .collect();
            let more = |play: usize| (chances[play][1] - chances[play][0]).max(0.0);
            let moved: f64 = (0..chances.len()).map(more).sum();
            for (from, [before, now]) in chances.iter().enumerate() {
                self.found.often[place(from, from)] += own[pair] * before.min(*now) * met[pair];
                if now >= before || moved <= 0.0 {
                    continue;
                }
                // What it does less goes to all that it does more, in proportion.
                for (to, value) in each.iter().enumerate() {
                    let share = own[pair] * (before - now) * more(to) / moved;
                    self.found.often[place(from, to)] += share * met[pair];
                    self.found.gain[place(from, to)] += share * (value[pair] - each[from][pair]);
                }
            }
        }
        worth
    }
}

#[cfg(test)]
mod tests {
    use super::super::tests::{heads_up, only, play, rivers, whims, whole};
    use super::super::{ACTION_COUNT, CELLS, LINES};
    use super::*;

    const ALL_IN: usize = ACTION_COUNT - 1;

    fn seated(me: usize, solution: usize) -> [Side; 2] {
        let mut sides = [Side::of(0); 2];
        sides[me].solution = Some(solution);
        sides
    }

    #[test]
    fn what_each_decision_adds_is_all_that_changes() {
        for spot in rivers(&[1_500; 6], 90, 4) {
            let mut river = whole(spot);
            play(&mut river, 0.0, whims);
            let usual = river.values([Side::of(0); 2]).unwrap().worth;
            for (me, usual) in usual.into_iter().enumerate() {
                // Something else with every hand, and different from one grade to the next.
                let table: [i8; CELLS] = std::array::from_fn(|cell| (cell * 7 % 11) as i8 - 1);
                let first = river.follow(0, me, &table).unwrap();
                let table: [i8; CELLS] = std::array::from_fn(|cell| (cell * 3 % 11) as i8 - 1);
                let second = river.follow(0, me, &table).unwrap();
                let worth = |solution| river.values(seated(me, solution)).unwrap().worth[me];
                let sum = |found: &Changes| found.gain.iter().sum::<f64>();
                let found = river.changes(seated(me, first), me, None).unwrap();
                assert!((sum(&found) - (worth(first) - usual)).abs() < 1e-6);
                let between = river.changes(seated(me, second), me, Some(first)).unwrap();
                assert!((sum(&between) - (worth(second) - worth(first))).abs() < 1e-6);
                // The first decision is always there, and the others only now and then.
                assert!(found.often.iter().sum::<f64>() > 1.0 - 1e-6 || me == 1);
                let same = river.changes(seated(me, first), me, Some(first)).unwrap();
                assert!(same.gain.iter().all(|gain| gain.abs() < 1e-12));
            }
        }
    }

    #[test]
    fn who_bets_its_best_hands_gains_with_them() {
        // Nobody ever bets, and nobody ever folds.
        let mut river = whole(heads_up(0, 200, 900));
        play(&mut river, 0.0, |_| only(CHECK_OR_CALL));
        // The first one goes all in with the best tenth of the hands, and with the worst one.
        let mut table = [-1; CELLS];
        let opens = 0;
        table[opens * GRADES] = ALL_IN as i8;
        table[opens * GRADES + GRADES - 1] = ALL_IN as i8;
        assert_eq!(LINES[opens], "speaks first");
        let solution = river.follow(0, 0, &table).unwrap();
        let found = river.changes(seated(0, solution), 0, None).unwrap();
        let (check, bet) = (1, 4);
        for (place, (gain, often)) in found.gain.iter().zip(&found.often).enumerate() {
            let (from, to, grade) = (
                place / GRADES / DEEDS,
                place / GRADES % DEEDS,
                place % GRADES,
            );
            let bets = [0, GRADES - 1].contains(&grade);
            let moved = from == check && to == bet && bets;
            let stays = from == check && to == check && !bets;
            assert_eq!(*often > 0.0, moved || stays, "{place}");
            match grade {
                0 if moved => assert!(*gain < -1.0, "{gain}"),
                _ if moved => assert!(*gain > 1.0, "{gain}"),
                _ => assert_eq!(*gain, 0.0),
            }
        }
    }
}
