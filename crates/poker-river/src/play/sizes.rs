//! What there is to win from a [`Player`] with bets that are not in its tree.
//!
//! The tree of a river has the sizes of a network, and from the third bet or raise on only that
//! of going all in. If the other one does something else, the player works out what is left of
//! the river again. No pair of cards has a limit there: the hands that the player brings are
//! those of what it had worked out first, and it is late to change them. This says how much
//! that is for somebody who knows everything about the player, and it is only here to measure.

use super::{both, Help, Place, Player, Why, Worked};
use crate::{product, Next, ACTION_COUNT, PAIRS};
use poker_engine::{Observation, PlayerAction};
use poker_policy::memory::TableMemory;

/// Where a player gets less often than this, nobody looks for more.
const SELDOM: f64 = 0.01;

impl Player {
    /// What each pair of the other one would win more, in pots, if its best answer could also
    /// bet or raise these sizes once this player has done something: only from the third bet or
    /// raise on, and anywhere. Before that comes how likely it is to have that pair. The pot is
    /// that of the start of the river, but for a size, which counts what is there and what has
    /// to be called. `seen` is the first turn of this player.
    pub fn more_with_sizes(
        &self,
        seen: &Observation,
        memory: &TableMemory,
        sizes: &[f64],
        help: &mut impl Help,
    ) -> Result<Vec<[f64; 3]>, Why> {
        let worked = self.begin(seen, memory, help)?;
        let (me, other) = (worked.me, 1 - worked.me);
        let start = &worked.now;
        let mut met = vec![0.0; PAIRS];
        worked.river.order.fold(1.0, &start.reach[me], &mut met);
        let mut search = Search {
            worked: &worked,
            sizes,
            most_asked: self.most_asked,
            path: Vec::new(),
        };
        let [usual, late, best] = search.best(start, false, help)?;
        let pairs = (0..PAIRS).filter(|pair| met[*pair] >= SELDOM);
        let found = pairs.map(|pair| {
            let pot = worked.river.spot.pot();
            let more = |best: &[f64]| (best[pair] - usual[pair]) / met[pair] / pot;
            [
                start.reach[other][pair] * met[pair],
                more(&late),
                more(&best),
            ]
        });
        Ok(found.collect())
    }
}

struct Search<'a> {
    worked: &'a Worked,
    sizes: &'a [f64],
    most_asked: usize,
    /// All that has been done since the first decision of the tree.
    path: Vec<PlayerAction>,
}

impl Search<'_> {
    /// What the best answer of the other one wins from here on with each pair, times how often
    /// that pair meets a hand: with what the tree has, with those sizes from the third bet or
    /// raise on, and with them anywhere.
    fn best(
        &mut self,
        at: &Place,
        acted: bool,
        help: &mut impl Help,
    ) -> Result<[Vec<f64>; 3], Why> {
        let Worked {
            river,
            me,
            solutions,
            ..
        } = self.worked;
        let (me, other, node) = (*me, 1 - *me, &river.nodes[at.node]);
        let mine = node.player == me;
        let start = if mine { 0.0 } else { f64::NEG_INFINITY };
        let mut found = [(); 3].map(|()| vec![start; PAIRS]);
        for action in 0..ACTION_COUNT {
            let (Some(play), Some(next)) = (node.plays[action], node.next[action]) else {
                continue;
            };
            let mut own = at.reach[me].clone();
            if mine {
                let chances = solutions[me].chances(at.node, action);
                let chances = chances.ok_or_else(|| "that was not worked out".to_owned())?;
                let chances: Vec<f64> = chances.iter().map(|chance| f64::from(*chance)).collect();
                own = product(&own, &chances);
                if own.iter().all(|weight| *weight == 0.0) {
                    continue;
                }
            }
            let worth = match next {
                Next::End(end) => {
                    let mut worth = vec![0.0; PAIRS];
                    river.order.end(river.ends[end].0[other], &own, &mut worth);
                    [worth.clone(), worth.clone(), worth]
                }
                Next::Node(_) => {
                    let after = self.worked.after(at, play)?;
                    self.path.push(play);
                    let worth = self.best(&after, acted || mine, help)?;
                    self.path.pop();
                    worth
                }
            };
            for (found, worth) in found.iter_mut().zip(&worth) {
                for (found, worth) in found.iter_mut().zip(worth) {
                    *found = if mine {
                        *found + worth
                    } else {
                        found.max(*worth)
                    };
                }
            }
        }
        let often: f64 = at.reach[me].iter().sum();
        if mine || !acted || often < SELDOM {
            return Ok(found);
        }
        let late = node.raises >= river.limits.sizes;
        for action in self.odd(at)? {
            let again = self
                .worked
                .again(at, &self.path, action, self.most_asked, help)?;
            // Had it done something else there, nothing would have been worked out again.
            let Place { node, reach, .. } = again.after(&again.now, action)?;
            let plays = both(&again.solutions);
            let [worth, met] = again
                .river
                .by_pair_from(node, plays, reach[me].clone(), other);
            for found in &mut found[if late { 1 } else { 2 }..] {
                for (found, (worth, met)) in found.iter_mut().zip(worth.iter().zip(&met)) {
                    if *met > 0.0 {
                        *found = found.max(worth * met * often);
                    }
                }
            }
        }
        Ok(found)
    }

    /// The bets or raises of those sizes that can be made here and are not in the tree.
    fn odd(&self, at: &Place) -> Result<Vec<PlayerAction>, String> {
        let river = &self.worked.river;
        let spot = river.spot.after(&self.path);
        let seen = spot.ok_or("the river cannot be played again")?.start;
        let Some(least) = seen.minimum_raise_to else {
            return Ok(Vec::new());
        };
        let there = &river.nodes[at.node].plays;
        let raises = self.sizes.iter().map(|size| {
            let more = size * (seen.pot + seen.to_call) as f64;
            seen.current_bet + more.round() as u64
        });
        let raises = raises.filter(|raise| (least..seen.maximum_raise_to).contains(raise));
        let mut odd: Vec<_> = raises.map(PlayerAction::RaiseTo).collect();
        odd.retain(|raise| !there.contains(&Some(*raise)));
        odd.dedup();
        Ok(odd)
    }
}
