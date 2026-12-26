//! A way to play the river that is worked out instead of remembered.
//!
//! With two players left and no card to come, the way to play in which nobody can do better
//! is within reach: the two of them play the same river some hundreds of times, and after
//! each one every hand moves towards what would have been better for it. This is discounted
//! CFR: the two learn in turns, old regrets fade and later rounds count more. It gets as far
//! as CFR+ in half the rounds.
//!
//! What hands the other player has is only known for the players that we know. A play that
//! is perfect against those hands can be a gift to somebody who brings others, so the other
//! player is three in one. Some of the time it has the hands of a mixture of known players
//! and plays them as well as it can. Some of the time it is one of those players, mistakes
//! and all: only this part wins from them. The rest of the time it chooses the pair that it
//! brings, and what counts is how much more that pair wins than its best answer wins from the
//! network today. The first two parts look for what there is to win; the last one keeps every
//! pair from winning more than it does now, so that being wrong about them is not dear.
//!
//! The network also knows something that is not here: how it has learned to play against
//! somebody who has done what the other one did so far. So a plan may leave it only for what
//! is worth it, and then of two plays that win much the same the choice is that of the network.
//!
//! With three or more players left in the tournament the two do not play for the same prizes,
//! so nothing of this is certain there. What each pair can win is always worked out again
//! against the finished play: see [`River::by_pair`].

use super::{
    add, Next, Order, Plays, Reach, River, Side, Walk, ACTION_COUNT, CHECK_OR_CALL, PAIRS,
};
use std::ops::Range;

/// Ends that are added up at the same time.
pub(super) const LANES: usize = 16;
pub(super) const WIDTH: usize = PAIRS.next_multiple_of(LANES);
/// The least that the other player does each thing that it may do, at first and in the end.
/// What it never did would be left without an answer.
const LEAST: [f64; 2] = [5e-3, 5e-4];
/// What the network does less often than this costs the same as this.
const HARDLY: f64 = 0.01;
/// A pair that meets a hand of ours less often than this cannot be there. To be chosen as often as
/// any other it would have to weigh so much that the sums, which keep seven digits, would lose
/// all the rest.
const MET: f64 = 1e-5;

/// How much of what each play regretted is left after a round, if it is above and below zero.
fn remembered(round: usize) -> [f32; 2] {
    // The square root is the same number on every computer, and other powers are not.
    let power = (round as f64 * (round as f64).sqrt()) as f32;
    [power / (power + 1.0), 0.5]
}

/// How much each round counts for the average play.
fn counted(round: usize) -> f32 {
    (round as f32).powi(2)
}

/// How to work out a way to play the river.
#[derive(Clone, Debug, PartialEq)]
pub struct Plan {
    pub iterations: usize,
    /// The actions that the one who computes may choose, besides to fold, check or call. The
    /// other player has all of those that [`Limits`](super::Limits) allow.
    pub plays: [bool; ACTION_COUNT],
    /// How often each way to play brings its hands to the mixture. What is missing up to one
    /// brings all the pairs alike.
    pub mixture: Vec<f64>,
    /// How often the other player has the hands of the mixture and plays them as well as it
    /// can.
    pub known: f64,
    /// How often it is each of the ways to play and does as that one does. The rest of the
    /// time it chooses its pair.
    pub copied: Vec<f64>,
    /// Those shares, and the ones of the mixture, are from before the hand began, so whoever
    /// would hardly have played it like this counts less now.
    pub recognised: bool,
    /// Of that time, how often it gets any pair instead of the one that it chooses.
    pub any: f64,
    /// It only chooses among the pairs that some player of the mixture brings at least so
    /// often, where one is as often as all the others.
    pub least: f64,
    /// It may also stay out and take what a pair wins today and so much more, in pots. Then
    /// a pair does not count while it wins less than that, and what is left to look for is
    /// all in the mixture.
    pub exit: Option<f64>,
    /// What it costs the one who computes to do something else than its network, in pots: so
    /// many times minus the logarithm of how often the network does it with that pair. It is
    /// only there to choose, so nobody wins that, and with zero it does not matter.
    pub near: f64,
}

/// What one of the two does in its decisions of the river, for each pair of cards.
#[derive(Clone, Debug, PartialEq)]
pub struct Solution {
    /// How many pairs of cards there are.
    pub(super) pairs: usize,
    /// Where the probabilities of each action are, in the nodes that were worked out.
    pub(super) places: Vec<Option<[u32; ACTION_COUNT]>>,
    /// The first of them are zeros, for what it never does.
    pub(super) chances: Vec<f32>,
}

impl Solution {
    /// `None` in the decisions that were not worked out.
    pub(super) fn chances(&self, node: usize, action: usize) -> Option<&[f32]> {
        let place = self.places[node]?[action] as usize;
        Some(&self.chances[place * self.pairs..][..self.pairs])
    }
}

/// A number for each pair of cards. On the river they go from the weakest pair to the strongest.
#[derive(Clone)]
#[repr(align(64))]
pub(super) struct Line<const W: usize = WIDTH>(pub(super) [f32; W]);

impl<const W: usize> Line<W> {
    pub(super) const ZERO: Self = Self([0.0; W]);

    pub(super) fn read(order: &Order, values: &[f64]) -> Self {
        let mut line = Self::ZERO;
        for (place, (_, pair)) in line.0.iter_mut().zip(&order.sorted) {
            *place = values[usize::from(*pair)] as f32;
        }
        line
    }

    /// The pairs that are not among those of `order` have nothing.
    pub(super) fn write(&self, order: &Order, pairs: usize) -> Vec<f64> {
        let mut values = vec![0.0; pairs];
        for (value, (_, pair)) in self.0.iter().zip(&order.sorted) {
            values[usize::from(*pair)] = f64::from(*value);
        }
        values
    }
}

/// Decisions that two players may have to take, as somebody else has them.
pub(super) trait Tree {
    fn player(&self, node: usize) -> usize;

    /// What may be done in a node, and what comes after each of those things.
    fn next(&self, node: usize) -> Vec<(usize, Next)>;

    /// What each of the two gets at an end if it wins, ties or loses. `None` if that is not
    /// for the cards on the board to say.
    fn end(&self, end: usize) -> Option<[[f64; 3]; 2]>;
}

/// A river where only some things may be done.
pub(super) struct Allowed<'a, F> {
    pub(super) river: &'a River,
    pub(super) allow: F,
}

impl<F: Fn(usize, usize) -> bool> Tree for Allowed<'_, F> {
    fn player(&self, node: usize) -> usize {
        self.river.nodes[node].player
    }

    fn next(&self, node: usize) -> Vec<(usize, Next)> {
        (0..ACTION_COUNT)
            .filter(|action| (self.allow)(node, *action))
            .filter_map(|action| Some((action, self.river.nodes[node].next[action]?)))
            .collect()
    }

    fn end(&self, end: usize) -> Option<[[f64; 3]; 2]> {
        Some(self.river.ends[end].0)
    }
}

/// One of the plays of a [`Moment`].
struct Play {
    action: usize,
    /// Which line has what it is worth: that of the next moment, or its own if the hand ends.
    value: usize,
}

/// A decision that is worked out.
struct Moment {
    node: usize,
    player: usize,
    plays: Range<usize>,
    /// For each of the two, the line that says how often it gets here.
    above: [usize; 2],
}

/// The ways for the hand to end that a player meets with the same hands of the other one:
/// where to leave what each of them is worth, and how much that is.
#[derive(Clone, Default)]
struct Ends {
    reach: usize,
    fold: Option<(usize, f32)>,
    show: Option<(usize, [f32; 3])>,
}

/// An end that somebody else has to say what it is worth.
pub(super) struct Outside {
    /// Which one it is in the tree.
    pub end: usize,
    /// For each of the two, the line that says how often it gets there.
    pub above: [usize; 2],
    /// The line for what it is worth.
    pub value: usize,
}

/// The decisions of a tree in the order in which they are worked out. It does not depend on the
/// cards of the board, so several rivers may share it.
pub(super) struct Shape {
    moments: Vec<Moment>,
    plays: Vec<Play>,
    /// For each of the two when it learns.
    ends: [Vec<Ends>; 2],
    pub outside: Vec<Outside>,
    /// The tree may begin in several places at once. The line for what each of them is worth.
    pub tops: Vec<usize>,
    /// How many lines there are for that.
    values: usize,
}

impl Shape {
    pub(super) fn new(tree: &impl Tree, tops: &[Next]) -> Self {
        let mut shape = Self {
            moments: Vec::new(),
            plays: Vec::new(),
            ends: Default::default(),
            outside: Vec::new(),
            tops: vec![0; tops.len()],
            values: 0,
        };
        // What was done before each end, or where it begins if that is all.
        let mut ended = Vec::new();
        for (place, top) in tops.iter().enumerate() {
            let above = [2 * place, 2 * place + 1];
            match *top {
                Next::Node(node) => shape.tops[place] = shape.grow(tree, node, above, &mut ended),
                Next::End(end) => ended.push((Err(place), above, end)),
            }
        }
        shape.values = shape.moments.len() + ended.len();
        for (value, (after, above, end)) in (shape.moments.len()..).zip(ended) {
            match after {
                Ok(play) => {
                    let play: &mut Play = &mut shape.plays[play];
                    play.value = value;
                }
                Err(place) => shape.tops[place] = value,
            }
            let Some(worth) = tree.end(end) else {
                shape.outside.push(Outside { end, above, value });
                continue;
            };
            for (learner, worth) in worth.iter().enumerate() {
                let [won, tied, lost] = worth.map(|value| value as f32);
                let folded = won == tied && tied == lost;
                let reach = above[1 - learner];
                let free = |ends: &Ends| {
                    ends.reach == reach
                        && if folded {
                            ends.fold.is_none()
                        } else {
                            ends.show.is_none()
                        }
                };
                let known = &mut shape.ends[learner];
                let place = match known.iter().rposition(free) {
                    Some(place) => place,
                    None => {
                        known.push(Ends {
                            reach,
                            ..Ends::default()
                        });
                        known.len() - 1
                    }
                };
                if folded {
                    known[place].fold = Some((value, won));
                } else {
                    known[place].show = Some((value, [won, tied, lost]));
                }
            }
        }
        for ends in &mut shape.ends {
            // Those that end without showing the cards are simpler, so they go apart.
            ends.sort_by_key(|ends| ends.show.is_none());
        }
        shape
    }

    fn grow(
        &mut self,
        tree: &impl Tree,
        node: usize,
        above: [usize; 2],
        ended: &mut Vec<(Result<usize, usize>, [usize; 2], usize)>,
    ) -> usize {
        let index = self.moments.len();
        let first = self.plays.len();
        let player = tree.player(node);
        let next = tree.next(node);
        self.plays.extend(next.iter().map(|(action, _)| Play {
            action: *action,
            value: 0,
        }));
        self.moments.push(Moment {
            node,
            player,
            plays: first..self.plays.len(),
            above,
        });
        for (play, (_, next)) in (first..).zip(next) {
            let mut above = above;
            above[player] = self.place(play);
            match next {
                Next::End(end) => ended.push((Ok(play), above, end)),
                Next::Node(node) => self.plays[play].value = self.grow(tree, node, above, ended),
            }
        }
        index
    }

    fn actions(&self, moment: &Moment) -> Vec<usize> {
        let plays = self.plays[moment.plays.clone()].iter();
        plays.map(|play| play.action).collect()
    }

    /// The line that says how often a player does this. Before those are the ones of the hands
    /// with which each of the two begins, in each place where the tree does.
    fn place(&self, play: usize) -> usize {
        2 * self.tops.len() + play
    }
}

/// Sums of weights for several ends at once: see [`super::Sums`].
struct Sums {
    all: [f32; LANES],
    /// One for each card, and some more so that no place has to be checked.
    with: [[f32; LANES]; 64],
}

impl Sums {
    fn new() -> Self {
        Self {
            all: [0.0; LANES],
            with: [[0.0; LANES]; 64],
        }
    }

    #[inline(always)]
    fn add(&mut self, cards: [u8; 2], weights: &[f32; LANES]) {
        for (sum, weight) in self.all.iter_mut().zip(weights) {
            *sum += weight;
        }
        for card in cards {
            for (sum, weight) in self.with[usize::from(card & 63)].iter_mut().zip(weights) {
                *sum += weight;
            }
        }
    }

    #[inline(always)]
    fn without(&self, [low, high]: [u8; 2]) -> [f32; LANES] {
        let (low, high) = (
            &self.with[usize::from(low & 63)],
            &self.with[usize::from(high & 63)],
        );
        std::array::from_fn(|lane| self.all[lane] - low[lane] - high[lane])
    }
}

type Wide<const W: usize> = [[f32; LANES]; W];

/// The same as `max(0.0)`, which WebAssembly only does one by one.
#[inline(always)]
fn positive(value: f32) -> f32 {
    if value > 0.0 {
        value
    } else {
        0.0
    }
}

/// What is only good for one round, so several rivers may use the same room for it.
pub(super) struct Room<const W: usize = WIDTH> {
    /// How often each player gets to where the tree begins and through each of its plays.
    pub reach: Vec<Line<W>>,
    /// What each moment and each end is worth to the one who learns.
    pub values: Vec<Line<W>>,
}

impl<const W: usize> Room<W> {
    /// With place for any of these, but only for one at a time.
    pub(super) fn new(shapes: &[&Shape]) -> Self {
        let most = |of: fn(&Shape) -> usize| shapes.iter().map(|shape| of(shape)).max();
        let reach = most(|shape| shape.place(shape.plays.len()));
        let values = most(|shape| shape.values);
        Self {
            reach: vec![Line::ZERO; reach.unwrap_or(0)],
            values: vec![Line::ZERO; values.unwrap_or(0)],
        }
    }
}

/// Two players who learn to play the decisions of a [`Shape`] against each other.
pub(super) struct Solver<const W: usize = WIDTH> {
    /// What to add to how often a player gets to each place, for the times when it only does as
    /// somebody that is known. Nothing, if there are none.
    copied: [Vec<Line<W>>; 2],
    /// What each play costs the one who computes, for not being what its network does. It is
    /// below zero. Nothing, if that does not matter.
    costs: Vec<Line<W>>,
    chances: Vec<Line<W>>,
    regrets: Vec<Line<W>>,
    /// Nothing, if nobody will ask what they have done on average.
    totals: Vec<Line<W>>,
}

impl<const W: usize> Solver<W> {
    pub(super) fn new(shape: &Shape, remembers: bool) -> Self {
        let count = shape.plays.len();
        let mut chances = vec![Line::ZERO; count];
        for moment in &shape.moments {
            let alike = 1.0 / moment.plays.len() as f32;
            for chances in &mut chances[moment.plays.clone()] {
                chances.0 = [alike; W];
            }
        }
        Self {
            copied: Default::default(),
            costs: Vec::new(),
            chances,
            regrets: vec![Line::ZERO; count],
            totals: vec![Line::ZERO; if remembers { count } else { 0 }],
        }
    }

    /// Has `player` do what `does` says in each node for each of these actions, unless it says
    /// nothing.
    pub(super) fn fix(
        &mut self,
        shape: &Shape,
        player: usize,
        mut does: impl FnMut(usize, &[usize]) -> Option<Vec<Line<W>>>,
    ) {
        let mine = shape.moments.iter();
        for moment in mine.filter(|moment| moment.player == player) {
            if let Some(chances) = does(moment.node, &shape.actions(moment)) {
                for (own, chances) in self.chances[moment.plays.clone()].iter_mut().zip(chances) {
                    *own = chances;
                }
            }
        }
    }

    /// How often `player` gets to each place when it starts with the hands that are already in
    /// the room, does each thing at least so often and otherwise plays as it has learned. That
    /// counts `weight` times for its average play.
    pub(super) fn spread(
        &mut self,
        shape: &Shape,
        room: &mut Room<W>,
        player: usize,
        least: f32,
        weight: f32,
    ) {
        for moment in shape
            .moments
            .iter()
            .filter(|moment| moment.player == player)
        {
            let rest = 1.0 - least * moment.plays.len() as f32;
            for play in moment.plays.clone() {
                let (before, after) = room.reach.split_at_mut(shape.place(play));
                let (from, to) = (&before[moment.above[player]].0, &mut after[0].0);
                let chances = &self.chances[play].0;
                for ((to, from), chance) in to.iter_mut().zip(from).zip(chances) {
                    *to = from * (rest * chance + least);
                }
                if let Some(totals) = self.totals.get_mut(play).filter(|_| weight > 0.0) {
                    for (total, reach) in totals.0.iter_mut().zip(to) {
                        *total += weight * *reach;
                    }
                }
            }
        }
    }

    /// What `learner` gets where the hand ends, times how often the other one is there.
    pub(super) fn finish(&self, order: &Order, shape: &Shape, room: &mut Room<W>, learner: usize) {
        let sorted = &order.sorted[..];
        let ends = &shape.ends[learner];
        let shown = ends.partition_point(|ends| ends.show.is_some());
        let mut wide = Box::new([[0.0; LANES]; W]);
        let mut outputs = Box::new([[[0.0; LANES]; W]; 2]);
        for (index, together) in ends[..shown]
            .chunks(LANES)
            .chain(ends[shown..].chunks(LANES))
            .enumerate()
        {
            let show = index * LANES < shown;
            load(&mut wide, &room.reach, &self.copied[1 - learner], together);
            let mut all = Sums::new();
            for ((cards, _), weights) in sorted.iter().zip(wide.iter()) {
                all.add(*cards, weights);
            }
            let folded: [f32; LANES] = lanes(together, |ends| ends.fold.map(|(_, value)| value));
            let [showed, folds] = &mut *outputs;
            if show {
                let worth = |outcome: usize| {
                    lanes(together, |ends| {
                        ends.show.map(|(_, values)| values[outcome])
                    })
                };
                let (won, tied, lost) = (worth(0), worth(1), worth(2));
                let (above, below): ([f32; LANES], [f32; LANES]) = (
                    std::array::from_fn(|lane| won[lane] - tied[lane]),
                    std::array::from_fn(|lane| tied[lane] - lost[lane]),
                );
                let mut worse = Sums::new();
                let mut start = 0;
                for end in &order.groups {
                    let group = start..*end;
                    start = *end;
                    for pair in group.clone() {
                        showed[pair] = worse.without(sorted[pair].0);
                    }
                    for pair in group.clone() {
                        worse.add(sorted[pair].0, &wide[pair]);
                    }
                    for pair in group {
                        let not_better = worse.without(sorted[pair].0);
                        let met = all.without(sorted[pair].0);
                        for lane in 0..LANES {
                            let own = wide[pair][lane];
                            let met = met[lane] + own;
                            folds[pair][lane] = folded[lane] * met;
                            showed[pair][lane] = above[lane] * showed[pair][lane]
                                + below[lane] * (not_better[lane] + own)
                                + lost[lane] * met;
                        }
                    }
                }
                store(&mut room.values, showed, together, |ends| {
                    ends.show.map(|(place, _)| place)
                });
            } else {
                for (pair, (cards, _)) in sorted.iter().enumerate() {
                    let met = all.without(*cards);
                    for lane in 0..LANES {
                        folds[pair][lane] = folded[lane] * (met[lane] + wide[pair][lane]);
                    }
                }
            }
            store(&mut room.values, folds, together, |ends| {
                ends.fold.map(|(place, _)| place)
            });
        }
    }

    /// How often each pair meets a hand of the other player, when that one gets to a place.
    fn met(order: &Order, room: &Room<W>, place: usize, copied: &[Line<W>]) -> Line<W> {
        let mut weights = room.reach[place].clone();
        if let Some(more) = copied.get(place) {
            for (weight, more) in weights.0.iter_mut().zip(&more.0) {
                *weight += more;
            }
        }
        let (mut all, mut with) = (0.0, [0.0; 64]);
        for (([low, high], _), weight) in order.sorted.iter().zip(&weights.0) {
            all += weight;
            with[usize::from(low & 63)] += weight;
            with[usize::from(high & 63)] += weight;
        }
        for (([low, high], _), weight) in order.sorted.iter().zip(&mut weights.0) {
            *weight += all - with[usize::from(low & 63)] - with[usize::from(high & 63)];
        }
        weights
    }

    /// Takes those values back to the first decision, while `learner` moves towards what
    /// would have been better with each pair. If it is the one who computes, `costly`, its
    /// plays cost it what it is to be far from its network.
    pub(super) fn learn(
        &mut self,
        order: &Order,
        shape: &Shape,
        room: &mut Room<W>,
        learner: usize,
        round: usize,
        costly: bool,
    ) {
        let [above, below] = remembered(round);
        for (index, moment) in shape.moments.iter().enumerate().rev() {
            if costly && moment.player == learner && !self.costs.is_empty() {
                let above = moment.above[1 - learner];
                let met = Self::met(order, room, above, &self.copied[1 - learner]);
                for play in moment.plays.clone() {
                    let worth = room.values[shape.plays[play].value].0.iter_mut();
                    for ((worth, cost), met) in worth.zip(&self.costs[play].0).zip(&met.0) {
                        *worth += cost * met;
                    }
                }
            }
            let (before, after) = room.values.split_at_mut(index + 1);
            let total = &mut before[index].0;
            *total = [0.0; W];
            let worth = |play: usize| &after[shape.plays[play].value - index - 1].0;
            if moment.player != learner {
                for play in moment.plays.clone() {
                    for (total, value) in total.iter_mut().zip(worth(play)) {
                        *total += value;
                    }
                }
                continue;
            }
            for play in moment.plays.clone() {
                let chances = &self.chances[play].0;
                for ((total, value), chance) in total.iter_mut().zip(worth(play)).zip(chances) {
                    *total += value * chance;
                }
            }
            let mut sum = Line::<W>::ZERO;
            for play in moment.plays.clone() {
                let regrets = self.regrets[play].0.iter_mut().zip(&mut sum.0);
                for (((regret, sum), value), total) in regrets.zip(worth(play)).zip(&*total) {
                    let left = if *regret > 0.0 { above } else { below };
                    *regret = *regret * left + value - total;
                    *sum += positive(*regret);
                }
            }
            let alike = 1.0 / moment.plays.len() as f32;
            for play in moment.plays.clone() {
                let regrets = self.regrets[play].0.iter().zip(&sum.0);
                for (chance, (regret, sum)) in self.chances[play].0.iter_mut().zip(regrets) {
                    *chance = if *sum > 0.0 {
                        positive(*regret) / sum
                    } else {
                        alike
                    };
                }
            }
        }
    }

    /// How likely whoever decides in a node is to do each thing there with the pair in a place.
    #[cfg(test)]
    pub(super) fn now(&self, shape: &Shape, node: usize, place: usize) -> Vec<f64> {
        let mut moments = shape.moments.iter();
        let moment = moments.find(|moment| moment.node == node).unwrap();
        let plays = self.chances[moment.plays.clone()].iter();
        plays.map(|chances| f64::from(chances.0[place])).collect()
    }

    /// From now on the two do what they have done on average.
    pub(super) fn settle(&mut self, shape: &Shape) {
        for moment in &shape.moments {
            let mut sum = Line::<W>::ZERO;
            for totals in &self.totals[moment.plays.clone()] {
                for (sum, total) in sum.0.iter_mut().zip(&totals.0) {
                    *sum += total;
                }
            }
            for play in moment.plays.clone() {
                let totals = self.totals[play].0.iter().zip(&sum.0);
                for (chance, (total, sum)) in self.chances[play].0.iter_mut().zip(totals) {
                    if *sum > 0.0 {
                        *chance = total / sum;
                    }
                }
            }
        }
    }

    /// Takes the values of the ends back to the first decision, if `me` does what it does now or
    /// the best that there is for each pair.
    pub(super) fn judge(&self, shape: &Shape, room: &mut Room<W>, me: usize, best: bool) {
        for (index, moment) in shape.moments.iter().enumerate().rev() {
            let (before, after) = room.values.split_at_mut(index + 1);
            let total = &mut before[index].0;
            *total = [if best && moment.player == me {
                f32::MIN
            } else {
                0.0
            }; W];
            for play in moment.plays.clone() {
                let worth = &after[shape.plays[play].value - index - 1].0;
                let each = total.iter_mut().zip(worth).zip(&self.chances[play].0);
                for ((total, worth), chance) in each {
                    *total = match (moment.player == me, best) {
                        (false, _) => *total + worth,
                        (true, false) => *total + worth * chance,
                        (true, true) => total.max(*worth),
                    };
                }
            }
        }
    }

    /// The average of all that `player` has done.
    pub(super) fn average(
        &self,
        shape: &Shape,
        order: &Order,
        player: usize,
        nodes: usize,
    ) -> Solution {
        let pairs = order.sorted.len();
        let mut places = vec![None; nodes];
        let mut chances = vec![0.0; pairs];
        for moment in shape
            .moments
            .iter()
            .filter(|moment| moment.player == player)
        {
            let mut sum = Line::<W>::ZERO;
            for play in moment.plays.clone() {
                for (sum, total) in sum.0.iter_mut().zip(&self.totals[play].0) {
                    *sum += total;
                }
            }
            let mut place = [0; ACTION_COUNT];
            for play in moment.plays.clone() {
                place[shape.plays[play].action] = (chances.len() / pairs) as u32;
                let start = chances.len();
                chances.resize(start + pairs, 0.0);
                for (index, (_, pair)) in order.sorted.iter().enumerate() {
                    let sum = sum.0[index];
                    // It never gets here with this pair.
                    let now = self.chances[play].0[index];
                    let average = self.totals[play].0[index] / sum;
                    chances[start + usize::from(*pair)] = if sum > 0.0 { average } else { now };
                }
            }
            places[moment.node] = Some(place);
        }
        Solution {
            pairs,
            places,
            chances,
        }
    }
}

/// How often somebody that is known does each of these things with each pair, if `chances` says
/// it for each action. As everywhere else, what is not among them becomes a call.
fn does(actions: &[usize], chances: impl Fn(usize) -> Vec<f64>) -> Vec<Vec<f64>> {
    let mut missing = vec![0.0; chances(CHECK_OR_CALL).len()];
    for action in (0..ACTION_COUNT).filter(|action| !actions.contains(action)) {
        add(&mut missing, &chances(action));
    }
    let each = actions.iter().map(|action| {
        let mut chances = chances(*action);
        if *action == CHECK_OR_CALL {
            add(&mut chances, &missing);
        }
        chances
    });
    each.collect()
}

impl<const W: usize> Solver<W> {
    /// From now on it costs `player` so much to do something else than this.
    pub(super) fn stay_near(
        &mut self,
        shape: &Shape,
        order: &Order,
        player: usize,
        near: f64,
        chances: impl Fn(usize, usize) -> Vec<f64>,
    ) {
        let mut costs = vec![Line::ZERO; shape.plays.len()];
        for moment in shape
            .moments
            .iter()
            .filter(|moment| moment.player == player)
        {
            let does = does(&shape.actions(moment), |action| {
                chances(moment.node, action)
            });
            for (play, chances) in moment.plays.clone().zip(does) {
                let cost = |chance: &f64| near * libm::log(chance.max(HARDLY));
                let of_pair: Vec<f64> = chances.iter().map(cost).collect();
                costs[play] = Line::read(order, &of_pair);
            }
        }
        self.costs = costs;
    }

    /// How often `player` gets to each place as somebody that is known, when it brings these
    /// hands to each of those where the tree begins. `does` says how often it does each of some
    /// actions in a node.
    pub(super) fn carried(
        shape: &Shape,
        player: usize,
        tops: &[Line<W>],
        mut does: impl FnMut(usize, &[usize]) -> Vec<Line<W>>,
    ) -> Vec<Line<W>> {
        let mut reach = vec![Line::ZERO; shape.place(shape.plays.len())];
        for (hands, top) in tops.iter().zip(reach.iter_mut().skip(player).step_by(2)) {
            *top = hands.clone();
        }
        for moment in shape
            .moments
            .iter()
            .filter(|moment| moment.player == player)
        {
            let does = does(moment.node, &shape.actions(moment));
            for (play, chances) in moment.plays.clone().zip(does) {
                let (before, after) = reach.split_at_mut(shape.place(play));
                let from = before[moment.above[player]].0.iter().zip(&chances.0);
                for (to, (from, chance)) in after[0].0.iter_mut().zip(from) {
                    *to = from * chance;
                }
            }
        }
        reach
    }

    /// Adds the times when `player` gets to each place as somebody that is known.
    pub(super) fn copy(&mut self, player: usize, reach: Vec<Line<W>>) {
        if self.copied[player].is_empty() {
            self.copied[player] = reach;
            return;
        }
        for (total, reach) in self.copied[player].iter_mut().zip(&reach) {
            for (total, weight) in total.0.iter_mut().zip(&reach.0) {
                *total += weight;
            }
        }
    }

    /// From now on nobody is copied.
    pub(super) fn stop_copying(&mut self) {
        self.copied = Default::default();
    }
}

fn lanes(together: &[Ends], value: impl Fn(&Ends) -> Option<f32>) -> [f32; LANES] {
    std::array::from_fn(|lane| together.get(lane).and_then(&value).unwrap_or(0.0))
}

/// Puts the hands that the other player brings to each end side by side.
fn load<const W: usize>(
    wide: &mut Wide<W>,
    reach: &[Line<W>],
    copied: &[Line<W>],
    together: &[Ends],
) {
    for (block, rows) in wide.chunks_exact_mut(LANES).enumerate() {
        for (lane, ends) in together.iter().enumerate() {
            let from = &reach[ends.reach].0[block * LANES..][..LANES];
            for (row, weight) in rows.iter_mut().zip(from) {
                row[lane] = *weight;
            }
            if let Some(more) = copied.get(ends.reach) {
                let from = &more.0[block * LANES..][..LANES];
                for (row, weight) in rows.iter_mut().zip(from) {
                    row[lane] += *weight;
                }
            }
        }
        for lane in together.len()..LANES {
            rows.iter_mut().for_each(|row| row[lane] = 0.0);
        }
    }
}

fn store<const W: usize>(
    values: &mut [Line<W>],
    wide: &Wide<W>,
    together: &[Ends],
    place: impl Fn(&Ends) -> Option<usize>,
) {
    for (lane, ends) in together.iter().enumerate() {
        if let Some(place) = place(ends) {
            for (value, row) in values[place].0.iter_mut().zip(wide) {
                *value = row[lane];
            }
        }
    }
}

/// A river that has been worked out.
pub(super) struct Found {
    shape: Shape,
    solver: Solver,
}

impl Found {
    /// The average of all that `player` has done.
    pub(super) fn average(&self, order: &Order, player: usize, nodes: usize) -> Solution {
        self.solver.average(&self.shape, order, player, nodes)
    }
}

/// The other player when it chooses which pair to bring.
struct Choice {
    /// The pairs that it may choose, how much each one regrets not having been chosen, and
    /// how often it is. The last one is to stay out.
    allowed: Vec<bool>,
    regrets: Vec<f64>,
    chances: Vec<f64>,
}

impl Choice {
    fn new(mut allowed: Vec<bool>, exit: bool) -> Self {
        allowed.push(exit);
        let mut choice = Self {
            regrets: vec![0.0; allowed.len()],
            chances: vec![0.0; allowed.len()],
            allowed,
        };
        choice.choose();
        choice
    }

    fn choose(&mut self) {
        let total: f64 = self.regrets.iter().map(|regret| regret.max(0.0)).sum();
        let count = self.allowed.iter().filter(|allowed| **allowed).count();
        for (pair, chance) in self.chances.iter_mut().enumerate() {
            *chance = match (self.allowed[pair], total > 0.0) {
                (false, _) => 0.0,
                (true, true) => self.regrets[pair].max(0.0) / total,
                (true, false) => 1.0 / count as f64,
            };
        }
    }

    /// `margins` is how much more each pair wins than today, and then what it is to stay out.
    fn learn(&mut self, margins: &[f64], round: usize) {
        let [above, below] = remembered(round).map(f64::from);
        let average: f64 = self.chances.iter().zip(margins).map(|(a, b)| a * b).sum();
        for (pair, regret) in self.regrets.iter_mut().enumerate() {
            if self.allowed[pair] {
                let left = if *regret > 0.0 { above } else { below };
                *regret = *regret * left + margins[pair] - average;
            }
        }
        self.choose();
    }
}

impl River {
    /// What the best answer of player `me` wins with each pair of cards from the other one,
    /// when it plays as `side`, and how often that pair meets a hand of it: both are zero for
    /// one that hardly ever does. Nobody knows here which cards were folded.
    pub fn by_pair(&self, side: Side, me: usize) -> Result<[Vec<f64>; 2], String> {
        if side.way >= self.policies.len() || !self.roles[me] {
            return Err("that best answer was not asked for".to_owned());
        }
        let range = self.range(side.way, 1 - me)?;
        Ok(self.by_pair_from(0, [self.plays(side)?; 2], range, me))
    }

    /// The same from a node on, when the other one gets there with each pair so often. That
    /// adds up to one.
    pub(super) fn by_pair_from(
        &self,
        node: usize,
        plays: [Plays<'_>; 2],
        range: Vec<f64>,
        me: usize,
    ) -> [Vec<f64>; 2] {
        let mut met = vec![0.0; PAIRS];
        self.order.fold(1.0, &range, &mut met);
        let hardly = met.iter_mut().filter(|met| **met < MET);
        hardly.for_each(|met| *met = 0.0);
        let mut walk = Walk {
            river: self,
            me,
            plays,
            answer: Default::default(),
            cells: Vec::new(),
        };
        let rival = Reach {
            open: range.clone(),
            known: range,
        };
        let worth = walk.worth(Next::Node(node), &rival, &vec![0.0; PAIRS]);
        let each = worth.open.iter().zip(&met);
        let each = each.map(|(worth, met)| if *met > 0.0 { worth / met } else { 0.0 });
        [each.collect(), met]
    }

    /// How likely a player is to have each pair of cards when it plays in one of the ways, and
    /// how likely it was to do all that it did, before it saw them. Both are zero if that way
    /// to play never does it.
    pub fn brings(&self, way: usize, player: usize) -> Result<(Vec<f64>, f64), String> {
        if let Some(who) = self.people.get(way.wrapping_sub(self.policies.len())) {
            return Ok(self.reached_by(who, player));
        }
        let policy = self.policies.get(way).ok_or("there is no such way")?;
        let ([one, other], often) = self.reaches(policy);
        Ok((if player == 0 { one } else { other }, often[player]))
    }

    /// Those pairs, for a player that must have done it.
    pub fn range(&self, way: usize, player: usize) -> Result<Vec<f64>, String> {
        match self.brings(way, player)? {
            (_, 0.0) => Err("a player did what it never does".to_owned()),
            (range, _) => Ok(range),
        }
    }

    /// Adds what the networks of another river that began in the same way do.
    pub fn take(&mut self, other: &mut River) -> Result<(), String> {
        if other.nodes.len() != self.nodes.len() || other.rows() != self.rows() {
            return Err("those are two different rivers".to_owned());
        }
        self.policies.append(&mut other.policies);
        Ok(())
    }

    /// Decisions of the river that a plan works out.
    fn allowed(&self, me: usize, plan: &Plan) -> impl Fn(usize, usize) -> bool + '_ {
        let plays = plan.plays;
        move |node: usize, action: usize| {
            let node = &self.nodes[node];
            self.limits.allow(node.raises, action)
                && (node.player != me || action <= CHECK_OR_CALL || plays[action])
        }
    }

    /// Works out how player `me` should play, when its hands are those that its network
    /// brings in the first way to play, and says which solution it is.
    pub fn solve(&mut self, me: usize, plan: &Plan) -> Result<usize, String> {
        let (own, rival) = self.meeting(me, plan)?;
        let solver = self.work_out(me, plan, &own, &rival, || true)?;
        let solver = solver.expect("there is always time");
        let solution = solver.average(&self.order, me, self.nodes.len());
        self.solutions.push(solution);
        Ok(self.solutions.len() - 1)
    }

    /// The hands that player `me` brings, and what is known of the other one.
    pub(super) fn meeting(&self, me: usize, plan: &Plan) -> Result<(Vec<f64>, Rival), String> {
        let other = 1 - me;
        let [today, met] = self.by_pair(Side::of(0), other)?;
        let brought = (0..plan.mixture.len().max(plan.copied.len()))
            .map(|way| self.brings(way, other))
            .collect::<Result<Vec<_>, _>>()?;
        // Who never plays the hand like this is not here, and who hardly does it is less so.
        let now = |shares: &[f64]| -> Vec<f64> {
            let whole: f64 = shares.iter().sum();
            let here = shares.iter().zip(&brought).map(|(share, (_, often))| {
                share
                    * if plan.recognised {
                        *often
                    } else {
                        f64::from(*often > 0.0)
                    }
            });
            let mut here: Vec<f64> = here.collect();
            let left: f64 = here.iter().sum();
            if left > 0.0 {
                here.iter_mut().for_each(|share| *share *= whole / left);
            } else if let Some(network) = here.first_mut() {
                // Nobody does it, so all that is known is what the network would bring.
                *network = whole;
            }
            here
        };
        let mut rest = 1.0;
        let mut mixture = vec![0.0; PAIRS];
        let mut allowed = vec![false; PAIRS];
        for (share, (hands, _)) in now(&plan.mixture).iter().zip(&brought) {
            rest -= share;
            for (pair, chance) in hands.iter().enumerate() {
                mixture[pair] += share * chance;
                allowed[pair] |= *share > 0.0 && chance * PAIRS as f64 >= plan.least;
            }
        }
        if rest < -1e-9 {
            return Err("the mixture has more than there is".to_owned());
        }
        for weight in &mut mixture {
            *weight += rest.max(0.0) / PAIRS as f64;
        }
        let mut copied = Vec::new();
        for (way, share) in now(&plan.copied).into_iter().enumerate() {
            if share > 0.0 {
                let hands = brought[way].0.iter().map(|chance| share * chance);
                copied.push((way, hands.collect()));
            }
        }
        let rival = Rival {
            mixture,
            allowed,
            today,
            met,
            copied,
        };
        Ok((self.range(0, me)?, rival))
    }

    /// Lets the two play when `me` has these hands and the other one is this one. Before each
    /// round it asks whether it goes on, and if it does not there is no result.
    pub(super) fn work_out(
        &self,
        me: usize,
        plan: &Plan,
        own: &[f64],
        rival: &Rival,
        mut goes_on: impl FnMut() -> bool,
    ) -> Result<Option<Found>, String> {
        let other = 1 - me;
        let Rival {
            mixture,
            allowed,
            today,
            met,
            copied,
        } = rival;
        let copies: f64 = plan.copied.iter().sum();
        let alone = 1.0 - plan.known - copies;
        let shares = [plan.known, copies, plan.any];
        if alone < -1e-9 || shares.iter().any(|share| !(0.0..=1.0).contains(share)) {
            return Err("those shares do not make a whole".to_owned());
        }
        // How often some hands are dealt together with one of ours.
        let deals = |hands: &[f64]| hands.iter().zip(met).map(|(a, b)| a * b).sum::<f64>();
        let mixed = deals(mixture);
        let copying: f64 = copied.iter().map(|(_, hands)| deals(hands)).sum();
        if mixed <= 0.0 || copies > 0.0 && copying <= 0.0 {
            return Err("the two players cannot have reached this river".to_owned());
        }
        let there = allowed.iter().zip(met);
        let allowed = there.map(|(allowed, met)| *allowed && *met > 0.0).collect();
        let any = plan.any / met.iter().filter(|met| **met > 0.0).count() as f64;
        let bring = |choice: &Choice| -> Vec<f64> {
            let chosen = |pair: usize| match met[pair] > 0.0 {
                true => ((1.0 - plan.any) * choice.chances[pair] + any) / met[pair],
                false => 0.0,
            };
            (0..PAIRS)
                .map(|pair| plan.known * mixture[pair] / mixed + alone.max(0.0) * chosen(pair))
                .collect()
        };

        let allow = self.allowed(me, plan);
        let shape = Shape::new(&Allowed { river: self, allow }, &[Next::Node(0)]);
        let mut solver = Solver::new(&shape, true);
        let mut room = Room::new(&[&shape]);
        for (way, hands) in copied {
            let hands: Vec<f64> = hands.iter().map(|hand| copies * hand / copying).collect();
            let policy = self.policy(*way, other)?;
            let plays = Plays {
                policy: &policy,
                solution: None,
            };
            let hands = [Line::read(&self.order, &hands)];
            let reach = Solver::carried(&shape, other, &hands, |node, actions| {
                let does = does(actions, |action| self.chances(&plays, node, action));
                does.iter()
                    .map(|does| Line::read(&self.order, does))
                    .collect()
            });
            solver.copy(other, reach);
        }
        if plan.near > 0.0 {
            let network = self.plays(Side::of(0))?;
            let near = plan.near * self.spot.pot();
            solver.stay_near(&shape, &self.order, me, near, |node, action| {
                self.chances(&network, node, action)
            });
        }
        let own = Line::read(&self.order, own);
        let mut choice = Choice::new(allowed, plan.exit.is_some());
        let exit = plan.exit.unwrap_or(0.0) * self.spot.pot();
        let rounds = plan.iterations as f64;
        for round in 1..=plan.iterations {
            if !goes_on() {
                return Ok(None);
            }
            let least = LEAST[0] * libm::pow(LEAST[1] / LEAST[0], round as f64 / rounds);
            room.reach[other] = Line::read(&self.order, &bring(&choice));
            solver.spread(&shape, &mut room, other, least as f32, counted(round));
            solver.finish(&self.order, &shape, &mut room, me);
            solver.learn(&self.order, &shape, &mut room, me, round, true);
            room.reach[me] = own.clone();
            solver.spread(&shape, &mut room, me, 0.0, counted(round));
            solver.finish(&self.order, &shape, &mut room, other);
            solver.learn(&self.order, &shape, &mut room, other, round, false);
            if alone > 0.0 {
                let worth = room.values[0].write(&self.order, PAIRS);
                let margin = |pair: usize| match met[pair] > 0.0 {
                    true => worth[pair] / met[pair] - today[pair],
                    false => 0.0,
                };
                let margins = (0..PAIRS).map(margin).chain([exit]);
                choice.learn(&margins.collect::<Vec<_>>(), round);
            }
        }
        Ok(Some(Found { shape, solver }))
    }
}

/// The other player, as far as it is known.
pub(super) struct Rival {
    /// How likely it is to have each pair when it is one of those that we know.
    pub mixture: Vec<f64>,
    /// The pairs that it may choose when it is not.
    pub allowed: Vec<bool>,
    /// What its best answer wins today with each pair, and how often that pair meets a hand
    /// of ours.
    pub today: Vec<f64>,
    pub met: Vec<f64>,
    /// Those to copy: which of the ways to play each one is, and how likely it is to have each
    /// pair.
    pub copied: Vec<(usize, Vec<f64>)>,
}

#[cfg(test)]
pub(super) mod tests {
    use super::super::tests::{cards, heads_up, legal, only, play, rivers, whims, whole};
    use super::super::*;
    use super::*;
    use poker_engine::TournamentConfig;
    use poker_policy::memory::TableMemory;
    use poker_policy::styles::SplitMix64;

    const EVERY_PLAY: [bool; ACTION_COUNT] = [true; ACTION_COUNT];

    /// The other player is only the mixture.
    fn against(iterations: usize) -> Plan {
        Plan {
            iterations,
            plays: EVERY_PLAY,
            mixture: Vec::new(),
            known: 1.0,
            copied: Vec::new(),
            recognised: false,
            any: 0.0,
            least: 0.0,
            exit: None,
            near: 0.0,
        }
    }

    /// The same weight for each of these pairs, `share` in all.
    pub fn hands(river: &River, texts: &[&str], share: f64) -> Vec<f64> {
        let mut weights = vec![0.0; PAIRS];
        for text in texts {
            let pair = cards_mask(&cards::<2>(text));
            let place = river
                .pairs
                .iter()
                .position(|known| cards_mask(known) == pair);
            weights[place.unwrap()] = share / texts.len() as f64;
        }
        weights
    }

    pub fn met(river: &River, own: &[f64]) -> Vec<f64> {
        let mut met = vec![0.0; PAIRS];
        river.order.fold(1.0, own, &mut met);
        met
    }

    /// How `me` plays with those hands when it knows those of the other one.
    fn known(river: &River, me: usize, own: &[f64], other: &[f64], iterations: usize) -> Solution {
        let rival = Rival {
            mixture: other.to_vec(),
            allowed: vec![true; PAIRS],
            today: vec![0.0; PAIRS],
            met: met(river, own),
            copied: Vec::new(),
        };
        let plan = against(iterations);
        let solver = river.work_out(me, &plan, own, &rival, || true).unwrap();
        solver.unwrap().average(&river.order, me, river.nodes.len())
    }

    /// How often it does something in a node, on average over the hands that it has there.
    fn share(solution: &Solution, node: usize, action: usize, hands: &[f64]) -> f64 {
        let chances = solution.chances(node, action).unwrap().iter();
        let done: f64 = chances
            .zip(hands)
            .map(|(chance, weight)| f64::from(*chance) * weight)
            .sum();
        done / hands.iter().sum::<f64>()
    }

    fn after(river: &River, node: usize, action: usize) -> usize {
        match river.nodes[node].next[action] {
            Some(Next::Node(next)) => next,
            _ => panic!("the hand goes on"),
        }
    }

    #[test]
    fn many_ends_at_once_are_worth_the_same_as_each_one() {
        let mut random = SplitMix64(4);
        for spot in rivers(&[1_500; 6], 50, 4) {
            let river = whole(spot);
            let everything = Allowed {
                river: &river,
                allow: |_, _| true,
            };
            let shape = Shape::new(&everything, &[Next::Node(0)]);
            let solver: Solver = Solver::new(&shape, true);
            let mut room = Room::new(&[&shape]);
            let mut seen = 0;
            for learner in 0..2 {
                let reach: Vec<Vec<f64>> = (0..room.reach.len())
                    .map(|_| (0..PAIRS).map(|_| f64::from(random.unit())).collect())
                    .collect();
                for (line, reach) in room.reach.iter_mut().zip(&reach) {
                    *line = Line::read(&river.order, reach);
                }
                solver.finish(&river.order, &shape, &mut room, learner);
                for ends in &shape.ends[learner] {
                    let folded = ends
                        .fold
                        .map(|(place, value)| (place, [f64::from(value); 3]));
                    let shown = ends
                        .show
                        .map(|(place, values)| (place, values.map(f64::from)));
                    for (place, values) in folded.into_iter().chain(shown) {
                        let mut slow = vec![0.0; PAIRS];
                        river.order.end(values, &reach[ends.reach], &mut slow);
                        let fast = room.values[place].write(&river.order, PAIRS);
                        for (fast, slow) in fast.iter().zip(&slow) {
                            let size = values
                                .iter()
                                .fold(0.0, |most: f64, value| most.max(value.abs()));
                            assert!(
                                (fast - slow).abs() < 2e-3 * size,
                                "{fast} {slow} {values:?}"
                            );
                        }
                        seen += 1;
                    }
                }
            }
            assert!(seen > river.ends.len(), "{seen}");
        }
    }

    #[test]
    fn three_strong_hands_and_nine_bluffs_against_aces() {
        // The bet of a pot is all that they have left.
        let mut spot = heads_up(0, 40, 40);
        spot.board = cards("Ks Qd 7h 4c 2s");
        let river = whole(spot);
        let kings = hands(&river, &["Kh Kd", "Kh Kc", "Kd Kc"], 3.0 / 12.0);
        let bluffs = [
            "6s 5s", "6s 5h", "6s 5d", "6h 5s", "6h 5h", "6h 5d", "6d 5s", "6d 5h", "6d 5d",
        ];
        let bluffs = hands(&river, &bluffs, 9.0 / 12.0);
        let mut bets = kings.clone();
        add(&mut bets, &bluffs);
        let aces = hands(
            &river,
            &["Ah Ad", "Ah Ac", "Ah As", "Ad Ac", "Ad As", "Ac As"],
            1.0,
        );

        let bettor = known(&river, 0, &bets, &aces, 1_000);
        let caller = known(&river, 1, &aces, &bets, 1_000);
        let shove = after(&river, 0, ALL_IN);
        assert!((share(&bettor, 0, ALL_IN, &kings) - 1.0).abs() < 0.02);
        // A bluff and a half for the three that are not.
        let bluffed = share(&bettor, 0, ALL_IN, &bluffs);
        assert!((bluffed - 1.5 / 9.0).abs() < 0.01, "{bluffed}");
        let called = share(&caller, shove, CHECK_OR_CALL, &aces);
        assert!((called - 0.5).abs() < 0.02, "{called}");

        // Neither of them can do better, and the one who bets has 0.375 pots of two blinds,
        // after the one that it had put in.
        let mut river = river;
        play(&mut river, 0.0, |_| only(CHECK_OR_CALL));
        river.solutions = vec![bettor, caller];
        let sides = [0, 1].map(|index| Side {
            way: 0,
            solution: Some(index),
        });
        let plays = sides.map(|side| river.plays(side).unwrap());
        for me in 0..2 {
            let answer = river
                .best_answer(&[bets.clone(), aces.clone()], plays, me, false)
                .unwrap()
                .0;
            let expected = [0.375 * 2.0 - 1.0, 0.625 * 2.0 - 1.0][me];
            assert!((answer.usual - expected).abs() < 0.01, "{answer:?}");
            assert!(answer.best - answer.usual < 0.01, "{answer:?}");
        }
    }

    #[test]
    fn a_call_begins_when_there_are_enough_bluffs() {
        let mut spot = heads_up(0, 40, 40);
        spot.board = cards("Ks Qd 7h 4c 2s");
        let river = whole(spot);
        let aces = hands(&river, &["Ah Ad", "Ac As"], 1.0);
        for (more, expected) in [(0.16, 0.0), (0.17, 0.5)] {
            // Four strong hands for each bluff, and some more bluffs: with 0.16 more they are
            // 0.328 of all the bets, and with 0.17 they are 0.336. A third is enough.
            let mut bets = hands(&river, &["Kh Kd", "Kh Kc", "Kd Kc"], 0.8 * (1.0 - more));
            add(
                &mut bets,
                &hands(&river, &["6h 5h", "6d 5d"], 0.2 * (1.0 - more) + more),
            );
            let caller = known(&river, 1, &aces, &bets, 4_000);
            let called = share(&caller, after(&river, 0, ALL_IN), CHECK_OR_CALL, &aces);
            assert!((called - expected).abs() < 0.03, "{more}: {called}");
        }
    }

    #[test]
    fn with_prizes_at_stake_there_are_more_bluffs_and_fewer_calls() {
        // Both have 1,000 chips behind a pot of 1,000, and somebody who folded has 6,000.
        let mut spot = None;
        for large in 0..3 {
            let mut stacks = vec![1_500; 3];
            stacks[large] = 6_000;
            let names = vec![String::new(); 3];
            let mut game =
                Tournament::new_with_stacks(TournamentConfig::default(), names, stacks, 5).unwrap();
            game.start_next_hand().unwrap();
            let blind = game.observation(game.current_actor().unwrap()).unwrap();
            if blind.players[large].total_contribution > 0 {
                continue;
            }
            loop {
                let seat = game.current_actor().unwrap();
                let observation = game.observation(seat).unwrap();
                if observation.board.len() == 5 {
                    assert_eq!(observation.pot, 1_000);
                    spot = Spot::seen(&observation, &TableMemory::new(), |_| false).unwrap();
                    break;
                }
                let action = if seat == large {
                    PlayerAction::Fold
                } else if observation.board.is_empty() && observation.current_bet < 500 {
                    PlayerAction::RaiseTo(500)
                } else {
                    action_at(&observation.legal_actions, CHECK_OR_CALL)
                        .unwrap()
                        .action
                };
                game.apply_action(seat, action).unwrap();
            }
        }
        let (mut spot, _) = spot.unwrap();
        spot.board = cards("Ks Qd 7h 4c 2s");
        spot.decisions.clear();
        let river = whole(spot);
        let kings = hands(&river, &["Kh Kd", "Kh Kc", "Kd Kc"], 0.25);
        let bluffs = hands(&river, &["6h 5h", "6d 5d", "6h 5d", "6d 5h"], 0.75);
        let aces = hands(&river, &["Ah Ad", "Ac As"], 1.0);
        let mut bets = kings.clone();
        add(&mut bets, &bluffs);
        // Only a pot, which is all they have, or nothing.
        let mut plan = against(4_000);
        plan.plays = std::array::from_fn(|action| action == ALL_IN);
        let rival = |own: &[f64], other: &[f64]| Rival {
            mixture: other.to_vec(),
            allowed: vec![true; PAIRS],
            today: vec![0.0; PAIRS],
            met: met(&river, own),
            copied: Vec::new(),
        };
        let solver = river.work_out(0, &plan, &bets, &rival(&bets, &aces), || true);
        let bettor = solver.unwrap().unwrap();
        let bettor = bettor.average(&river.order, 0, river.nodes.len());
        let caller = known(&river, 1, &aces, &bets, 4_000);
        let called = share(&caller, after(&river, 0, ALL_IN), CHECK_OR_CALL, &aces);
        assert!((called - 0.4798).abs() < 0.02, "{called}");
        let [strong, weak] = [(&kings, 0.25), (&bluffs, 0.75)]
            .map(|(hands, share_of_all)| share_of_all * share(&bettor, 0, ALL_IN, hands));
        assert!(
            (weak / (weak + strong) - 0.3580).abs() < 0.01,
            "{weak} {strong}"
        );

        let mut river = river;
        play(&mut river, 0.0, |_| only(CHECK_OR_CALL));
        river.solutions = vec![bettor, caller];
        let plays = [0, 1].map(|index| {
            let solution = Some(index);
            river.plays(Side { way: 0, solution }).unwrap()
        });
        let (answer, _) = river.best_answer(&[bets, aces], plays, 0, false).unwrap();
        let seat = river.spot.seats[0];
        let money = answer.usual * river.spot.unit[seat] + river.spot.before[seat];
        assert!((money - 129.05).abs() < 0.3, "{money}");
        // In chips a third would do: one pot to win two.
        let needed = river.bets([Side::of(0); 2], 0).unwrap()[ALL_IN].needed;
        assert!((needed - 0.3580).abs() < 1e-3, "{needed}");
    }

    #[test]
    fn no_pair_wins_more_than_from_the_network() {
        for spot in rivers(&[1_500; 2], 70, 4) {
            let mut river = whole(spot);
            play(&mut river, 0.0, whims);
            for me in 0..2 {
                let [today, met] = river.by_pair(Side::of(0), 1 - me).unwrap();
                // How much more the pairs win, in pots: the luckiest one and all of them.
                let mut found = Vec::new();
                // Whoever is copied does not look for its best answer. To win from it, the pairs
                // are left closer to what they win today, so on average they lose less.
                for (known, copied, exit, less) in [
                    (0.0, 0.0, None, 0.05),
                    (0.2, 0.0, Some(0.0), 0.05),
                    (0.0, 0.2, Some(0.0), 0.03),
                ] {
                    let plan = Plan {
                        known,
                        copied: vec![copied],
                        exit,
                        mixture: vec![1.0],
                        ..against(400)
                    };
                    let solution = Some(river.solve(me, &plan).unwrap());
                    let [now, _] = river.by_pair(Side { way: 0, solution }, 1 - me).unwrap();
                    let more: Vec<f64> = (0..PAIRS)
                        .filter(|pair| met[*pair] > 0.0)
                        .map(|pair| (now[pair] - today[pair]) / river.spot.pot())
                        .collect();
                    let most = more.iter().copied().fold(f64::MIN, f64::max);
                    let average = more.iter().sum::<f64>() / more.len() as f64;
                    assert!(most < 0.015 && average < -less, "{most} {average}");
                    found.push(most);
                }
                // The first way only looks after the pair that wins the most.
                assert!(found[0] < found[1].min(found[2]) + 0.01, "{found:?}");
            }
        }
    }

    #[test]
    fn a_pair_that_can_hardly_be_there_changes_nothing() {
        for spot in rivers(&[1_500; 2], 70, 4) {
            let mut river = whole(spot);
            play(&mut river, 0.0, whims);
            for me in 0..2 {
                // All the hands that it brings have the same card, but for a few that are as
                // unlikely as this. Who has that card would hardly meet any of them.
                let card = card_mask(river.pairs[PAIRS - 1][0].index());
                let [without, with] = [0.0, 1e-8].map(|unlikely| {
                    let mut own = river.range(0, me).unwrap();
                    for (weight, pair) in own.iter_mut().zip(&river.pairs) {
                        if cards_mask(pair) & card == 0 {
                            *weight *= unlikely;
                        }
                    }
                    scale(&mut own);
                    let network = river.plays(Side::of(0)).unwrap();
                    let [today, met] = river.by_pair_from(0, [network; 2], own.clone(), 1 - me);
                    let rival = Rival {
                        mixture: river.range(0, 1 - me).unwrap(),
                        allowed: vec![true; PAIRS],
                        today: today.clone(),
                        met: met.clone(),
                        copied: Vec::new(),
                    };
                    let plan = Plan {
                        known: 0.35,
                        any: 0.05,
                        exit: Some(0.0),
                        mixture: vec![1.0],
                        ..against(400)
                    };
                    let solver = river.work_out(me, &plan, &own, &rival, || true).unwrap();
                    let solution = solver.unwrap().average(&river.order, me, river.nodes.len());
                    let plays = Plays {
                        solution: Some(&solution),
                        ..network
                    };
                    let [now, _] = river.by_pair_from(0, [plays; 2], own, 1 - me);
                    let there = (0..PAIRS).filter(|pair| met[*pair] > 0.0);
                    let more = there.map(|pair| (now[pair] - today[pair]) / river.spot.pot());
                    let more: Vec<f64> = more.collect();
                    (more.len(), more.into_iter().fold(f64::MIN, f64::max))
                });
                assert_eq!(without.0, with.0);
                assert!((without.1 - with.1).abs() < 1e-3, "{without:?} {with:?}");
            }
        }
    }

    #[test]
    fn when_it_costs_a_lot_each_hand_does_what_the_network_does_most() {
        for spot in rivers(&[1_500; 2], 70, 2) {
            let mut river = whole(spot);
            play(&mut river, 0.0, whims);
            for me in 0..2 {
                let own = river.range(0, me).unwrap();
                let mut same = Vec::new();
                for near in [0.0, 0.02, 100.0] {
                    let plan = Plan {
                        known: 0.2,
                        exit: Some(0.0),
                        mixture: vec![1.0],
                        near,
                        ..against(400)
                    };
                    let index = river.solve(me, &plan).unwrap();
                    let network = river.plays(Side::of(0)).unwrap();
                    let allow = river.allowed(me, &plan);
                    let tree = Allowed {
                        river: &river,
                        allow,
                    };
                    let shape = Shape::new(&tree, &[Next::Node(0)]);
                    let (mut done, mut count) = (0.0, 0.0);
                    for moment in shape.moments.iter().filter(|moment| moment.player == me) {
                        let usual = does(&shape.actions(moment), |action| {
                            river.chances(&network, moment.node, action)
                        });
                        let now = moment.plays.clone().map(|play| {
                            let action = shape.plays[play].action;
                            river.solutions[index].chances(moment.node, action).unwrap()
                        });
                        let now: Vec<_> = now.collect();
                        for pair in (0..PAIRS).filter(|pair| own[*pair] > 0.0) {
                            let most = (0..usual.len())
                                .max_by(|a, b| usual[*a][pair].total_cmp(&usual[*b][pair]));
                            done += f64::from(now[most.unwrap()][pair]);
                            count += 1.0;
                        }
                    }
                    same.push(done / count);
                }
                // With a little it is on the way.
                assert!(same[0] < same[1] && same[1] < same[2], "{same:?}");
                assert!(same[2] > 0.95, "{same:?}");
            }
        }
    }

    #[test]
    fn who_is_copied_pays_for_its_mistakes() {
        // It leaves the hand whenever it can, and never bets.
        let quits = |row: &[u8]| only(if legal(row, 0) { 0 } else { CHECK_OR_CALL });
        let mut spot = heads_up(0, 40, 40);
        spot.board = cards("Ks Qd 7h 4c 2s");
        let mut river = whole(spot);
        play(&mut river, 0.0, quits);
        let own = river.range(0, 0).unwrap();
        let mut wins = Vec::new();
        for (known, copied) in [(1.0, 0.0), (0.0, 1.0), (0.5, 0.5)] {
            let plan = Plan {
                known,
                copied: vec![copied],
                mixture: vec![1.0],
                ..against(400)
            };
            let index = river.solve(0, &plan).unwrap();
            let bets = 1.0 - share(&river.solutions[index], 0, CHECK_OR_CALL, &own);
            let sides = [
                Side {
                    way: 0,
                    solution: Some(index),
                },
                Side::of(0),
            ];
            wins.push((bets, river.values(sides).unwrap().worth[0]));
        }
        // Against somebody who plays well it checks many hands. The other one gives up the
        // whole pot of two blinds, one of them ours, as soon as it is bet.
        let [(cautious, some), (always, all), (half, most)] = wins[..] else {
            unreachable!()
        };
        assert!(cautious < 0.7 && always > 0.99, "{wins:?}");
        assert!((all - 1.0).abs() < 0.01 && some < all - 0.1, "{wins:?}");
        assert!(cautious < half && some < most, "{wins:?}");
    }

    #[test]
    fn who_is_copied_alone_pays_all_that_there_is_to_win() {
        // It calls or checks most of the time, whatever it has.
        let calls = |row: &[u8]| {
            let whims = whims(row);
            std::array::from_fn(|action| {
                0.3 * whims[action] + if action == CHECK_OR_CALL { 0.7 } else { 0.0 }
            })
        };
        let mut most = 0.0_f64;
        for spot in rivers(&[1_500; 2], 70, 6) {
            let mut river = whole(spot.clone());
            play(&mut river, 0.0, whims);
            let mut other = whole(spot);
            play(&mut other, 0.0, calls);
            river.take(&mut other).unwrap();
            for me in 0..2 {
                let plan = Plan {
                    known: 0.0,
                    copied: vec![0.0, 1.0],
                    exit: Some(0.0),
                    ..against(400)
                };
                let solution = Some(river.solve(me, &plan).unwrap());
                let mut sides = [Side::of(1); 2];
                sides[me] = Side::of(0);
                let best = river.compare(sides, me).unwrap();
                sides[me].solution = solution;
                let found = river.values(sides).unwrap().worth[me];
                let pot = river.spot.pot();
                let missed = (best.best - found) / pot;
                assert!(missed.abs() < 0.01, "{missed} of {best:?}");
                most = most.max((best.best - best.usual) / pot);
            }
        }
        assert!(most > 0.1, "{most}");
    }

    #[test]
    fn who_would_not_have_come_is_not_here() {
        // One of the two has bet or raised before the river, and the other one never did.
        let raised = |spot: &Spot, player: usize| {
            let mut past = spot.decisions.iter();
            past.any(|past| past.seat == spot.seats[player] && past.action > 1)
        };
        let mut found = rivers(&[1_500; 2], 70, 40).into_iter();
        let spot = found
            .find(|spot| raised(spot, 0) != raised(spot, 1))
            .unwrap();
        let me = usize::from(raised(&spot, 0));
        let mut river = whole(spot.clone());
        play(&mut river, 0.0, whims);
        // One of these never raises and the other one does it half of the time.
        let calm: fn(&[u8]) -> [f32; ACTION_COUNT] = |_| only(CHECK_OR_CALL);
        let wild: fn(&[u8]) -> [f32; ACTION_COUNT] = |row| {
            let sizes = || (2..ACTION_COUNT).filter(|action| legal(row, *action));
            let count = sizes().count();
            let mut chances = [0.0; ACTION_COUNT];
            for action in sizes() {
                chances[action] = 0.5 / count as f32;
            }
            chances[CHECK_OR_CALL] = if count == 0 { 1.0 } else { 0.5 };
            chances
        };
        for plays in [calm, wild] {
            let mut other = whole(spot.clone());
            play(&mut other, 0.0, plays);
            river.take(&mut other).unwrap();
        }
        let often = [0, 1, 2].map(|way| river.brings(way, 1 - me).unwrap().1);
        assert!(
            often[1] == 0.0 && often[0] > 0.0 && often[2] > 0.0,
            "{often:?}"
        );
        assert!(river.range(1, 1 - me).is_err() && river.range(1, me).is_ok());

        let mut chances = |copied: &[f64], recognised| {
            let plan = Plan {
                known: 0.3,
                mixture: vec![1.0],
                copied: copied.to_vec(),
                recognised,
                exit: Some(0.0),
                ..against(100)
            };
            let index = river.solve(me, &plan).unwrap();
            river.solutions[index].chances.clone()
        };
        let apart = |one: &[f32], other: &[f32]| {
            let pairs = one.iter().zip(other);
            pairs.map(|(a, b)| (a - b).abs()).fold(0.0, f32::max)
        };
        let alone = chances(&[0.4], false);
        assert!(apart(&alone, &chances(&[0.1, 0.3], false)) < 0.05);
        assert!(apart(&alone, &chances(&[0.0, 0.4], false)) < 0.05);
        // What it did says which of the other two it is likely to be.
        let whole = 0.2 * often[0] + 0.2 * often[2];
        let shares = [
            0.4 * 0.2 * often[0] / whole,
            0.0,
            0.4 * 0.2 * often[2] / whole,
        ];
        let two = chances(&[0.2, 0.0, 0.2], true);
        assert!(apart(&two, &chances(&shares, false)) < 0.05);
        assert!(apart(&two, &chances(&[0.2, 0.0, 0.2], false)) > 0.1);
    }

    #[test]
    fn what_is_worked_out_is_a_way_to_play() {
        for spot in rivers(&[1_500; 6], 80, 4) {
            let mut river = whole(spot);
            play(&mut river, 0.0, whims);
            let mut plan = Plan {
                known: 0.2,
                any: 0.05,
                least: 0.01,
                mixture: vec![0.9],
                ..against(30)
            };
            plan.plays = std::array::from_fn(|action| [4, 6, ALL_IN].contains(&action));
            for me in 0..2 {
                let index = river.solve(me, &plan).unwrap();
                let solution = &river.solutions[index];
                let mut decisions = 0;
                for (node, place) in solution.places.iter().enumerate() {
                    if place.is_none() {
                        continue;
                    }
                    assert_eq!(river.nodes[node].player, me);
                    let chances: Vec<&[f32]> = (0..ACTION_COUNT)
                        .map(|action| solution.chances(node, action).unwrap())
                        .collect();
                    for pair in 0..PAIRS {
                        let total: f32 = chances.iter().map(|chances| chances[pair]).sum();
                        assert!((total - 1.0).abs() < 1e-4, "{total}");
                        assert!([2, 3, 5, 7, 8]
                            .iter()
                            .all(|action| chances[*action][pair] == 0.0));
                    }
                    decisions += 1;
                }
                assert!(decisions > 0 && solution.chances(0, 1).is_some() == (me == 0));
            }
        }
    }

    #[test]
    fn two_who_know_each_other_have_nothing_more_to_win() {
        // The two have some more to bet in all of these.
        let behind = |spot: &Spot| {
            let players = spot.start.players.iter();
            let least = players.map(|player| player.stack).min().unwrap();
            least as f64 / spot.start.big_blind as f64
        };
        let deep = |spot: &Spot| behind(spot) > spot.pot() / 3.0;
        let found = rivers(&[1_500; 2], 30, 20).into_iter();
        for spot in found.filter(deep).take(3) {
            let behind = spot.start.players[spot.seats[0]].stack as f64;
            let behind = behind / spot.start.big_blind as f64;
            let mut river = whole(spot);
            play(&mut river, 0.0, whims);
            let pot = river.spot.pot();
            // The deeper they are, the more there is to be wrong about.
            let stake = (pot * (pot + behind)).sqrt();
            let plan = Plan {
                mixture: vec![1.0],
                ..against(400)
            };
            let sides = [0, 1].map(|me| Side {
                way: 0,
                solution: Some(river.solve(me, &plan).unwrap()),
            });
            let today = [0, 1].map(|me| river.answer(0, me).unwrap());
            let now = [0, 1].map(|me| river.compare(sides, me).unwrap());
            for (today, now) in today.iter().zip(&now) {
                assert!(now.best - now.usual < 0.005 * stake, "{now:?} in {pot}");
                assert!(today.best - today.usual > 0.05 * pot, "{today:?} in {pot}");
            }
        }
    }
}
