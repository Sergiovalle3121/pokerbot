//! Who is in front of the one that works out a turn: somebody that plays as well as it can, and now
//! and then one of some people that are known, who play the turn and the rivers with their
//! mistakes.
//!
//! What those people do is looked up on every river before the first round. It never changes, so
//! after that it only adds the hands that they bring to each place.

use super::{
    gather, scale, Does, Hands, Known, Line, Meant, Person, Solver, Turn, TurnPlan, Work,
    ACTION_COUNT, FEATURE_COUNT, LIVE, TURN_PAIRS,
};
use crate::Look;
use poker_policy::features::CARD_FEATURES;
use poker_policy::strength::every_strength;

/// What the one that works out a turn knows when it begins: the hands that it brings there, and
/// whom it has in front.
#[derive(Clone, Debug)]
pub struct Meeting {
    own: Vec<f64>,
    /// How often the other one has each pair and plays it as well as it can.
    learns: Vec<f64>,
    /// How often it has each pair and does as one of the people of the turn, for each of those.
    copied: Vec<(usize, Vec<f64>)>,
}

impl Meeting {
    /// When `me` and somebody that plays as well as it can have these hands.
    pub fn between(ranges: &[Vec<f64>; 2], me: usize) -> Self {
        Self {
            own: ranges[me].clone(),
            learns: ranges[1 - me].clone(),
            copied: Vec::new(),
        }
    }
}

/// What somebody does on a river: for each of its decisions there, how often it does each of the
/// things that are in the tree with each pair.
type Played = Vec<Vec<Line>>;

/// What the other one really does on the rivers. Nobody that plays knows it.
#[derive(Default)]
pub(super) struct Truth {
    /// The river and the player that somebody is being asked for, and the hands there.
    asked: Option<(usize, usize, Hands)>,
    /// By river, for one of the two.
    played: Vec<Option<(usize, Played)>>,
}

/// How often somebody does each of these actions with each pair, if it answers like this with
/// each hand.
fn lines<const W: usize>(
    actions: impl Iterator<Item = usize>,
    meant: &Meant,
    of_pair: &[u16],
    answers: &[[f32; ACTION_COUNT]],
) -> Vec<Line<W>> {
    let each = actions.map(|action| {
        let parts: Vec<_> = meant.iter().filter(|(_, to, _)| *to == action).collect();
        let of_hand = |row: &[f32; ACTION_COUNT]| -> f32 {
            let parts = parts.iter();
            parts
                .map(|(from, _, share)| *share as f32 * row[*from])
                .sum()
        };
        let by_hand: Vec<f32> = answers.iter().map(of_hand).collect();
        let mut line = Line::ZERO;
        for (chance, hand) in line.0.iter_mut().zip(of_pair) {
            *chance = by_hand[usize::from(*hand)];
        }
        line
    });
    each.collect()
}

impl Turn {
    /// From now on the other one may be one of these people: see [`Turn::meeting`].
    pub fn knowing(self, people: Vec<Person>) -> Self {
        Self { people, ..self }
    }

    pub fn people(&self) -> usize {
        self.people.len()
    }

    /// When `me` has the hands of the first way to play and the other one plays well with those
    /// that `mixture` says, see [`Turn::expected`], or so often is each of its people. Those that
    /// would hardly have played the hand like this count less, and none if nobody would.
    pub fn meeting(&self, me: usize, mixture: &[f64], people: &[f64]) -> Result<Meeting, String> {
        let [one, two] = self.expected(me, mixture)?;
        let (own, mut learns) = if me == 0 { (one, two) } else { (two, one) };
        let whole: f64 = people.iter().sum();
        if people.len() > self.people.len() || !(0.0..=1.0 + 1e-9).contains(&whole) {
            return Err("those shares of its people do not make a whole".to_owned());
        }
        let there = people.iter().zip(&self.people).enumerate();
        let there = there.filter(|(_, (share, _))| **share > 0.0);
        let there = there.map(|(who, (share, person))| {
            let (mut hands, often) = self.brought_by(person, 1 - me);
            hands.iter_mut().for_each(|hand| *hand *= share * often);
            (who, hands)
        });
        let mut copied: Vec<(usize, Vec<f64>)> = there.collect();
        // How often some hands are dealt together with one of ours.
        let deals = |hands: &[f64]| self.all.met(&own, hands);
        let copying: f64 = copied.iter().map(|(_, hands)| deals(hands)).sum();
        let copies = if copying > 0.0 { whole.min(1.0) } else { 0.0 };
        let grow = |hands: &mut [f64], share: f64| hands.iter_mut().for_each(|hand| *hand *= share);
        for (_, hands) in &mut copied {
            grow(hands, if copies > 0.0 { copies / copying } else { 0.0 });
        }
        if copies < 1.0 {
            let mixed = deals(&learns);
            if mixed <= 0.0 {
                return Err("the two players cannot have reached this turn".to_owned());
            }
            grow(&mut learns, (1.0 - copies) / mixed);
        } else {
            learns.fill(0.0);
        }
        Ok(Meeting {
            own,
            learns,
            copied,
        })
    }

    /// How likely somebody is to have each pair in the place of a player, and how likely it was
    /// to do all that was done there before the turn.
    fn brought_by(&self, who: &Person, player: usize) -> (Vec<f64>, f64) {
        let mut range = vec![1.0; TURN_PAIRS];
        let mut often = scale(&mut range) / TURN_PAIRS as f64;
        let past = self.spot.decisions.iter();
        for past in past.filter(|past| past.seat == self.spot.seats[player]) {
            let hands = self.hands(past.shown);
            let answers = who.with_each(&past.features, hands);
            for (weight, hand) in range.iter_mut().zip(&hands.of_pair) {
                *weight *= f64::from(answers[usize::from(*hand)][usize::from(past.action)]);
            }
            often *= scale(&mut range);
        }
        (range, often)
    }

    /// The pairs that a river leaves as they are told apart there, in its order.
    pub(super) fn shown(&self, river: usize) -> Hands {
        let mut board = self.spot.board.to_vec();
        board.extend(self.live().nth(river));
        let pairs = self.rivers[river].sorted.iter();
        let pairs: Vec<_> = pairs
            .map(|(_, pair)| self.pairs[usize::from(*pair)])
            .collect();
        Hands::new(&pairs, &board, &every_strength(&board))
    }

    /// What a player does on a river if it answers like this in each decision with each hand.
    fn played(
        &self,
        player: usize,
        hands: &Hands,
        mut answers: impl FnMut(&[u8; FEATURE_COUNT]) -> Vec<[f32; ACTION_COUNT]>,
    ) -> Played {
        let nodes = self.later.nodes.iter();
        let each = nodes.map(|node| {
            if node.player != player {
                return Vec::new();
            }
            let actions = node.next.iter().map(|(action, _)| *action);
            lines(
                actions,
                &node.meant,
                &hands.of_pair,
                &answers(&node.features),
            )
        });
        each.collect()
    }

    /// Asks what a player really does on a river, in each of its decisions there with each hand,
    /// and says how many they are: see [`Turn::against`].
    pub fn ask_river(&mut self, river: usize, player: usize) -> usize {
        let hands = self.shown(river);
        let nodes = self.later.nodes.iter();
        let count = nodes.filter(|node| node.player == player).count() * hands.inputs.len();
        self.truth.asked = Some((river, player, hands));
        count
    }

    /// Writes those decisions.
    pub fn write_river(&self, features: &mut [u8]) {
        let (_, player, hands) = self.truth.asked.as_ref().expect("a river is asked first");
        let nodes = self
            .later
            .nodes
            .iter()
            .filter(|node| node.player == *player);
        let rows = nodes.flat_map(|node| hands.inputs.iter().map(move |input| (node, input)));
        for ((node, input), row) in rows.zip(features.chunks_exact_mut(FEATURE_COUNT)) {
            row.copy_from_slice(&node.features);
            row[CARD_FEATURES].copy_from_slice(input);
        }
    }

    /// Takes the probabilities of the ten actions in each of them.
    pub fn put_river(&mut self, answers: &[f32]) -> Result<(), String> {
        let asked = self.truth.asked.take();
        let (river, player, hands) = asked.ok_or_else(|| "no river was asked".to_owned())?;
        let nodes = self.later.nodes.iter();
        let count = nodes.filter(|node| node.player == player).count() * hands.inputs.len();
        if answers.len() != count * ACTION_COUNT {
            return Err("there is an answer missing".to_owned());
        }
        let mut rows = answers.chunks_exact(ACTION_COUNT);
        let played = self.played(player, &hands, |_| {
            let rows = rows.by_ref().take(hands.inputs.len());
            rows.map(|row| row.try_into().expect("ten of them"))
                .collect()
        });
        self.truth.played.resize_with(LIVE, || None);
        self.truth.played[river] = Some((player, played));
        Ok(())
    }

    /// What each of the two gets when the other one really plays in one of the ways, also on the
    /// rivers, which have been asked. `me` learns to play those against whom it expects to have in
    /// front, when that one plays the turn well as `plays` says.
    pub fn against(
        &self,
        meeting: &Meeting,
        me: usize,
        plays: [Does<'_>; 2],
        way: usize,
        plan: &TurnPlan,
    ) -> Result<[f64; 2], String> {
        let other = 1 - me;
        let mut work = Work::of(self, meeting, me, plays, plan, true)?;
        work.play(|| true);
        work.stop();
        let hands = &self.ranges(way)[other];
        work.met = self.all.met(&meeting.own, hands);
        let mut work = work.begins()?;
        work.begin[other] = Line::read(&self.all, hands);
        work.solver.stop_copying();
        work.solver.fix(&work.shape, other, |node, actions| {
            let each = actions
                .iter()
                .map(|action| self.chances(way, node, *action));
            Some(
                each.map(|chances| Line::read(&self.all, &chances))
                    .collect(),
            )
        });
        for (river, known) in work.rivers.iter_mut().enumerate() {
            let played = self.truth.played.get(river).and_then(Option::as_ref);
            let played = played.filter(|(player, _)| *player == other);
            let (_, played) = played.ok_or_else(|| "a river was not asked".to_owned())?;
            for (batch, solver) in work.batches.iter().zip(&mut known.solvers) {
                solver.stop_copying();
                solver.fix(&batch.shape, other, |node, _| Some(played[node].clone()));
            }
        }
        Ok([0, 1].map(|who| work.whole(who, false)))
    }
}

impl<'a> Work<'a> {
    /// The same as [`Work::new`] for whoever knows this about the other one.
    pub(super) fn of(
        turn: &'a Turn,
        meeting: &Meeting,
        me: usize,
        plays: [Does<'_>; 2],
        plan: &TurnPlan,
        remembers: bool,
    ) -> Result<Self, String> {
        let mut ranges = [meeting.own.clone(), meeting.own.clone()];
        ranges[1 - me].clone_from(&meeting.learns);
        let mut work = Self::new(turn, &ranges, plays, plan, remembers)?;
        let copied = meeting.copied.iter();
        let copied = copied.map(|(_, hands)| turn.all.met(&meeting.own, hands));
        work.met += copied.sum::<f64>();
        let mut work = work.begins()?;
        work.copy(1 - me, &meeting.copied);
        Ok(work)
    }

    /// Adds the times when `player` is one of the people of the turn, with these hands.
    fn copy(&mut self, player: usize, copied: &[(usize, Vec<f64>)]) {
        let turn = self.turn;
        let carried = copied.iter().map(|(who, hands)| {
            let who = &turn.people[*who];
            let hands = [Line::read(&turn.all, hands)];
            let reach = Solver::carried(&self.shape, player, &hands, |node, actions| {
                let (node, hands) = (&turn.nodes[node], turn.hands(4));
                let answers = who.with_each(&node.features, hands);
                let actions = actions.iter().copied();
                lines(actions, &node.meant, &hands.of_pair, &answers)
            });
            (who, reach)
        });
        let carried: Vec<_> = carried.collect();
        let (batches, shape) = (&self.batches, &self.shape);
        let copy = |river: usize, known: &mut Known| {
            let hands = turn.shown(river);
            // The cards look the same in all the decisions of a river.
            let mut row = turn.later.nodes.first().map(|node| node.features);
            let looks = hands.inputs.iter().filter_map(|input| {
                let row = row.as_mut()?;
                row[CARD_FEATURES].copy_from_slice(input);
                Some(Look::new(row))
            });
            let looks: Vec<Look> = looks.collect();
            for (who, reach) in &carried {
                let played = turn.played(player, &hands, |features| {
                    let look = Look::new(features);
                    let each = looks.iter().map(|cards| who.answer(&look.holding(cards)));
                    each.collect()
                });
                for (batch, solver) in batches.iter().zip(&mut known.solvers) {
                    let tops = shape.outside[batch.first..][..batch.shape.tops.len()].iter();
                    let tops = tops.map(|outside| {
                        let mut hands = Line::ZERO;
                        let from = &reach[outside.above[player]];
                        gather(from, &turn.rivers[river], &mut hands);
                        hands
                    });
                    let tops: Vec<Line> = tops.collect();
                    let does = |node: usize, _: &[usize]| played[node].clone();
                    solver.copy(player, Solver::carried(&batch.shape, player, &tops, does));
                }
            }
        };
        if carried.is_empty() {
            return;
        }
        let each = LIVE.div_ceil(self.rooms.len());
        let mut rivers: Vec<_> = self.rivers.iter_mut().enumerate().collect();
        if self.rooms.len() == 1 {
            for (river, known) in rivers {
                copy(river, known);
            }
        } else {
            std::thread::scope(|scope| {
                for rivers in rivers.chunks_mut(each) {
                    let copy = &copy;
                    scope.spawn(move || {
                        for (river, known) in rivers {
                            copy(*river, known);
                        }
                    });
                }
            });
        }
        for (_, reach) in carried {
            self.solver.copy(player, reach);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::super::tests::{heads_up, plan, play, sizes};
    use super::super::{Tree, CHECK_OR_CALL};
    use super::*;
    use crate::people::tests::somebody;

    fn says(who: &Person) -> impl Fn(&[u8]) -> [f32; ACTION_COUNT] + '_ {
        |row| who.answer(&Look::new(row.try_into().unwrap()))
    }

    /// A turn whose first way to play is what this person does, also on the rivers. It knows how
    /// to copy that one and somebody else.
    fn with_somebody(who: &Person, player: usize) -> Turn {
        let turn = heads_up(300, 900, sizes(&[5], &[], &[5]), 1);
        let mut turn = turn.knowing(vec![Person::OnlyCalls, who.clone()]);
        play(&mut turn, says(who));
        for river in 0..LIVE {
            let count = turn.ask_river(river, player);
            let mut features = vec![0; count * FEATURE_COUNT];
            turn.write_river(&mut features);
            let answers: Vec<f32> = features
                .chunks_exact(FEATURE_COUNT)
                .flat_map(says(who))
                .collect();
            assert!(turn.put_river(&answers[ACTION_COUNT..]).is_err());
            turn.ask_river(river, player);
            turn.put_river(&answers).unwrap();
        }
        turn
    }

    #[test]
    fn who_is_copied_does_what_it_really_does() {
        for me in 0..2 {
            let who = somebody(3);
            let turn = with_somebody(&who, 1 - me);
            let sure = turn.meeting(me, &[1.0], &[0.0, 1.0]).unwrap();
            let play = |threads: usize| {
                let plan = plan(16, 12, threads);
                let mut work = Work::of(&turn, &sure, me, [Does::Learns; 2], &plan, true).unwrap();
                work.play(|| true);
                work.stop();
                [0, 1].map(|who| work.whole(who, false))
            };
            let believed = play(2);
            assert_eq!(play(1), believed);
            // The one that is there only has to be what the other one expects.
            let plan = plan(16, 12, 2);
            let solved = turn.solve_from(&sure, me, &plan, &[], || true);
            let solved = solved.unwrap().unwrap();
            let plays = [Does::Solved(&solved[0]), Does::Solved(&solved[1])];
            let judged = turn.against(&sure, me, plays, 0, &plan).unwrap();
            let same = (judged[me] - believed[me]).abs();
            assert!(same < 0.01 * turn.spot.pot(), "{judged:?} {believed:?}");
            // And to learn from it is worth more than to play as if it played well.
            let well = turn.meeting(me, &[1.0], &[]).unwrap();
            let careful = turn.solve_from(&well, me, &plan, &[], || true);
            let careful = careful.unwrap().unwrap();
            let plays = [Does::Solved(&careful[0]), Does::Solved(&careful[1])];
            let without = turn.against(&well, me, plays, 0, &plan).unwrap();
            let more = judged[me] - without[me];
            assert!(more > 0.02 * turn.spot.pot(), "{judged:?} {without:?}");
        }
    }

    #[test]
    fn each_of_them_counts_as_often_as_it_would_have_got_there() {
        let who = somebody(2);
        let turn = heads_up(300, 900, sizes(&[], &[], &[]), 1);
        let mut turn = turn.knowing(vec![Person::OnlyCalls, who.clone(), Person::Wild]);
        play(&mut turn, says(&who));
        for me in 0..2 {
            let meeting = turn.meeting(me, &[0.9], &[0.2, 0.0, 0.3]).unwrap();
            let met = |hands: &[f64]| turn.all.met(&meeting.own, hands);
            assert!((met(&meeting.learns) - 0.5).abs() < 1e-9);
            let [(0, one), (2, other)] = &meeting.copied[..] else {
                panic!("it is one of those two");
            };
            assert!((met(one) + met(other) - 0.5).abs() < 1e-9);
            let often = [&Person::OnlyCalls, &Person::Wild].map(|who| {
                let (hands, often) = turn.brought_by(who, 1 - me);
                often * met(&hands)
            });
            let share = 0.2 * often[0] / (0.2 * often[0] + 0.3 * often[1]);
            assert!((met(one) - 0.5 * share).abs() < 1e-9);
            // The first way to play is that of a person, so the two have the same hands.
            let (hands, _) = turn.brought_by(&who, me);
            for (own, hand) in meeting.own.iter().zip(hands) {
                assert!((own - hand).abs() < 1e-6);
            }
            assert!(turn.meeting(me, &[1.0], &[0.5, 0.6]).is_err());
            assert!(turn.meeting(me, &[1.0], &[0.1; 4]).is_err());
        }
    }

    #[test]
    fn what_somebody_does_is_all_that_it_would_do_with_the_sizes_that_there_are() {
        let who = somebody(5);
        let turn = heads_up(300, 900, sizes(&[3, 7], &[5], &[5]), 0);
        let hands = turn.shown(7);
        let played = turn.played(1, &hands, |features| who.with_each(features, &hands));
        let mut seen = 0;
        for (node, played) in played.iter().enumerate() {
            assert_eq!(played.is_empty(), turn.later.player(node) != 1);
            if played.is_empty() {
                continue;
            }
            let count = turn.rivers[7].sorted.len();
            for place in 0..count {
                let all: f32 = played.iter().map(|does| does.0[place]).sum();
                assert!((all - 1.0).abs() < 1e-5, "{all}");
            }
            let next = turn.later.next(node);
            let calls = next.iter().position(|(action, _)| *action == CHECK_OR_CALL);
            seen += usize::from(
                played[calls.unwrap()].0[..count]
                    .iter()
                    .any(|one| *one < 0.9),
            );
        }
        assert!(seen > 3, "{seen}");
    }
}
