//! The river as a player at the table plays it: from what it sees to what it does.
//!
//! When its first turn of a river comes, a [`Player`] works out all of it from its start, with
//! the hands that its own network would bring until there in its seat and in the other one.
//! From then on it goes on with that. If the other one bets a size that was not in the tree,
//! that size goes into the tree, and what is left of the river is worked out again. The two
//! have there the hands that the first solution leaves them, and what each pair of the other
//! one won in it is what that pair should not go over.
//!
//! It may also know some people, with their mistakes. Then part of the other one does as they
//! do, those most who are the most like it by what it has done in the tournament and in the
//! hand: see [`Company`]. Or it copies the same few of them the more, the less the other one
//! seems a strong player: see [`poker_policy::reads`].
//!
//! If it also works out the turn, see [`Turns`], the hands that the two bring to the river are
//! those that would have played that turn like this.
//!
//! The network plays the whole river as always if it is not one between two players, if it
//! takes too much work, or if some pair would win more than it wins from the network. None of
//! that depends on how fast the computer is: only where somebody waits there is a clock as well.
//! What a network says may still differ by a millionth from one processor to another, and that
//! is enough to move a chance here by a hundredth, sometimes more.

mod sizes;
mod turn;

use super::{
    scale, Company, Limits, Next, Person, Plan, Plays, River, Solution, Spot, ACTION_COUNT,
    FEATURE_COUNT, PAIRS,
};
use crate::solve::Rival;
use poker_engine::{Card, Observation, PlayerAction, Street};
use poker_policy::eval::cards_mask;
use poker_policy::memory::{TableMemory, READ_LEN};
use poker_policy::reads::{strong_in_front, List};
use poker_policy::strength::{every_strength, Strength};
use std::sync::Arc;
use turn::Turning;

pub use turn::Turns;

/// How a manifest names the way of playing the river that is in this file, the same for one
/// that copies people, and for one that reads first how strong the other one is.
pub const RIVER_PLAN_VERSION: &str = "river_plan.v1";
pub const COPYING_PLAN_VERSION: &str = "river_plan.v2";
pub const READING_PLAN_VERSION: &str = "river_plan.v3";
/// The last of them, for one that works out the turn as well.
pub const TURNING_PLAN_VERSION: &str = "river_plan.v4";

/// How much more than from the network a pair of the other one may win, in pots.
const LIMIT: f64 = 0.01;
/// The network is not asked what it would do with a hand that it brings less often than this.
const RARE: f64 = 1e-6;
/// How many decisions the network is asked about at once. Between them there may be no time.
const ROWS: usize = 256;
/// A river where the network would have to be asked about more decisions of a player than this
/// is not worked out. The rest of the work has its limits already: the rounds are those of the
/// plan, and with [`Limits::OFFICIAL`] a tree has some hundreds of decisions at most.
const MOST_ASKED: usize = 80_000;

/// What a player needs from outside to work out a river.
pub trait Help {
    /// What its network does in each of these decisions: the probabilities of all its actions,
    /// one decision after another.
    fn answer(&mut self, features: &[u8]) -> Result<Vec<f32>, String>;

    /// Whether a rule decides here instead of the network, whatever the cards are. Then what
    /// was done says nothing about them.
    fn blind(&self, _seen: &Observation, _memory: &TableMemory) -> bool {
        false
    }

    /// Whether there is still time to go on, where somebody waits. Whoever measures something
    /// never says no: with a clock, what is played would depend on the computer.
    fn goes_on(&mut self) -> bool;

    /// See [`every_strength`], which takes a while on the flop. Whoever keeps a table of it
    /// can look there.
    fn strengths(&self, board: &[Card]) -> Vec<Strength> {
        every_strength(board)
    }
}

/// Why the network plays a river.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum Why {
    /// It is not a river that began between two players with chips.
    NotADuel,
    /// The network would have to be asked too much.
    TooBig,
    NoTime,
    /// Some pair of the other one would win more than it wins from the network.
    TooMuch,
    Failed(String),
}

impl From<String> for Why {
    fn from(error: String) -> Self {
        Self::Failed(error)
    }
}

/// What has become of the rivers of a player that began between two with chips.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct Rivers {
    pub worked_out: u32,
    /// How many times it worked out what was left of one, because of a size that was not in
    /// the tree.
    pub again: u32,
    /// Those that the network plays, at least from some moment on, for each of the reasons.
    pub too_much: u32,
    pub too_big: u32,
    pub no_time: u32,
    pub failed: u32,
}

/// Those that a player copies.
enum Copied {
    Nobody,
    /// The most like the other one.
    Alike(Arc<Company>),
    Same(Same),
}

/// Always the same people, each of them so many times, but less if the other one seems strong.
#[derive(Default)]
struct Same {
    people: Vec<(Person, f64)>,
    /// With whom the other one is compared, and how strong it can seem.
    with: List,
    most: f64,
}

impl Same {
    fn people(&self) -> Vec<Person> {
        self.people.iter().map(|(who, _)| who.clone()).collect()
    }

    /// How strong somebody seems, and how often it does as each of the people.
    fn shares(&self, seen: &[u8; READ_LEN]) -> (f64, Vec<f64>) {
        let strong = strong_in_front(seen, self.with).min(self.most);
        let all: f64 = self.people.iter().map(|(_, times)| times).sum();
        let each = self.people.iter();
        let each = each.map(|(_, times)| (1.0 - strong) * times / all);
        (strong, each.collect())
    }
}

/// Somebody who works out its rivers. It remembers the last one, to go on with it.
pub struct Player {
    plan: Plan,
    knows: Copied,
    /// How much more than from the network a pair of the other one may win, in pots.
    limit: f64,
    most_asked: usize,
    last: Option<Last<Worked>>,
    rivers: Rivers,
    /// How it works out the turn, if it does.
    works: Option<Turns>,
    before: Option<Last<Turning>>,
    turns: Rivers,
}

/// The river or the turn that was looked at last, and all that had been done in its hand.
struct Last<T> {
    hand: u64,
    board: Vec<Card>,
    history: Vec<(usize, PlayerAction)>,
    worked: Result<T, Why>,
}

impl<T> Last<T> {
    /// Whether what somebody sees comes after it, or is the same.
    fn is_of(&self, seen: &Observation, history: &[(usize, PlayerAction)]) -> bool {
        self.hand == seen.hand_number
            && seen.board.starts_with(&self.board)
            && history.starts_with(&self.history)
    }
}

/// All that has been done in the hand, and how much of it before the last street.
fn history(seen: &Observation) -> (Vec<(usize, PlayerAction)>, usize) {
    let past = seen.action_history.iter();
    let earlier = past.clone().filter(|past| past.street != seen.street);
    let earlier = earlier.count();
    (past.map(|past| (past.seat, past.action)).collect(), earlier)
}

/// A river that has been worked out, and how far it has been played.
struct Worked {
    river: River,
    me: usize,
    /// The plan, with a share for each of those that it copies.
    plan: Plan,
    /// How each of the two plays in it.
    solutions: [Solution; 2],
    /// The pairs that the other one may choose when it is nobody that we know.
    allowed: Vec<bool>,
    /// How much of what was done in the river goes before this tree.
    from: usize,
    now: Place,
}

/// A decision of a river that has been worked out, and who may get there.
#[derive(Clone)]
struct Place {
    node: usize,
    /// How likely each of the two is to be there with each pair of cards.
    reach: [Vec<f64>; 2],
    /// The same for each of those that it copies, if they are the other one.
    copied: Vec<(usize, Vec<f64>)>,
    /// How much of what was done in the river goes before it.
    done: usize,
}

impl Player {
    /// Of the mixture of the plan there is only one way to play that brings hands: that of its
    /// own network. So it copies nobody.
    pub fn new(plan: Plan) -> Self {
        Self {
            plan,
            knows: Copied::Nobody,
            limit: LIMIT,
            most_asked: MOST_ASKED,
            last: None,
            rivers: Rivers::default(),
            works: None,
            before: None,
            turns: Rivers::default(),
        }
    }

    /// The same for one that knows some people. `plan.copied` has two shares then: how often
    /// the other one does as its own network does, and how often as one of them.
    pub fn knowing(plan: Plan, company: Arc<Company>) -> Self {
        Self {
            knows: Copied::Alike(company),
            // The network has to say what each of the two would do, and not just one.
            most_asked: 2 * MOST_ASKED,
            ..Self::new(plan)
        }
    }

    /// The same for one that reads how likely the other one is to be a strong player.
    /// `plan.known` is for somebody who is strong for sure and `plan.copied`, for somebody who
    /// is not: how often it does as its own network does, and how often as one of these people.
    /// What it reads, comparing the other one `with` those, says how much of each there is, and
    /// nobody seems stronger than `most`.
    /// Whoever is there several times is copied so many times as much. Nobody knows them well,
    /// so before the river they are copied [`Person::Roughly`]. A pair may win `limit` more than
    /// from the network.
    pub fn reading(plan: Plan, people: Vec<Person>, with: List, most: f64, limit: f64) -> Self {
        let mut several: Vec<(Person, f64)> = Vec::new();
        for who in people {
            let who = Person::Roughly(Box::new(who));
            match several.iter_mut().find(|(other, _)| *other == who) {
                Some((_, times)) => *times += 1.0,
                None => several.push((who, 1.0)),
            }
        }
        Self {
            knows: Copied::Same(Same {
                people: several,
                with,
                most,
            }),
            limit,
            ..Self::new(plan)
        }
    }

    /// The same for one that works out its turns too.
    pub fn with_turns(self, turns: Turns) -> Self {
        Self {
            works: Some(turns),
            ..self
        }
    }

    /// What has become of its rivers until now.
    pub fn rivers(&self) -> Rivers {
        self.rivers
    }

    /// The same of its turns.
    pub fn turns(&self) -> Rivers {
        self.turns
    }

    /// The hand is over, and what it kept takes a lot of room.
    pub fn hand_completed(&mut self) {
        self.last = None;
        self.before = None;
    }

    /// What the one who has to act does, as how likely each of the actions of a network is.
    pub fn play(
        &mut self,
        seen: &Observation,
        memory: &TableMemory,
        help: &mut impl Help,
    ) -> Result<[f32; ACTION_COUNT], Why> {
        let last = self.last.take();
        if seen.street == Street::Turn {
            return self.play_turn(seen, memory, help);
        } else if seen.street != Street::River {
            return Err(Why::NotADuel);
        }
        let (history, earlier) = history(seen);
        let done: Vec<_> = history[earlier..]
            .iter()
            .map(|(_, action)| *action)
            .collect();
        let last = last.filter(|last| last.is_of(seen, &history));
        let begins = last.is_none();
        let worked = match last {
            Some(last) => last.worked,
            None => self.begin(seen, memory, help),
        };
        let (ready, from) = match &worked {
            Ok(worked) => (true, worked.from),
            Err(_) => (false, 0),
        };
        self.rivers.worked_out += u32::from(begins && ready);
        let found = worked.and_then(|worked| {
            let worked = worked.follow(&done, self.most_asked, help)?;
            let chances = worked.chances(seen.hero_hole_cards)?;
            Ok((worked, chances))
        });
        let (worked, chances) = match found {
            Ok((worked, chances)) => {
                self.rivers.again += u32::from(worked.from > from);
                (Ok(worked), Ok(chances))
            }
            Err(why) => {
                if begins || ready {
                    self.rivers.count(&why);
                }
                (Err(why.clone()), Err(why))
            }
        };
        self.last = Some(Last {
            hand: seen.hand_number,
            board: seen.board.clone(),
            history,
            worked,
        });
        chances
    }

    /// The same on the turn, if it works that out.
    fn play_turn(
        &mut self,
        seen: &Observation,
        memory: &TableMemory,
        help: &mut impl Help,
    ) -> Result<[f32; ACTION_COUNT], Why> {
        let last = self.before.take();
        let Some(works) = self.works else {
            return Err(Why::NotADuel);
        };
        let (history, earlier) = history(seen);
        let done: Vec<_> = history[earlier..]
            .iter()
            .map(|(_, action)| *action)
            .collect();
        let last = last.filter(|last| last.is_of(seen, &history));
        let begins = last.is_none();
        let worked = match last {
            Some(last) => last.worked,
            None => {
                let nobody = Same::default();
                let copied = match &self.knows {
                    Copied::Same(people) => people,
                    _ => &nobody,
                };
                works.begin(seen, memory, copied, self.most_asked, help)
            }
        };
        let ready = worked.is_ok();
        self.turns.worked_out += u32::from(begins && ready);
        let found = worked.and_then(|worked| {
            let (worked, again) = works.follow(worked, &done, self.most_asked, help)?;
            self.turns.again += u32::from(again);
            let chances = worked.chances(seen.hero_hole_cards)?;
            Ok((worked, chances))
        });
        let (worked, chances) = match found {
            Ok((worked, chances)) => (Ok(worked), Ok(chances)),
            Err(why) => {
                if begins || ready {
                    self.turns.count(&why);
                }
                (Err(why.clone()), Err(why))
            }
        };
        self.before = Some(Last {
            hand: seen.hand_number,
            board: seen.board.clone(),
            history,
            worked,
        });
        chances
    }

    /// How often each of the two did what it did on the turn with each two cards, if that turn
    /// was worked out and nobody did there anything else.
    fn turned(&self, seen: &Observation) -> Option<[Vec<f64>; 2]> {
        let (history, _) = history(seen);
        let last = self.before.as_ref();
        let last = last.filter(|last| last.is_of(seen, &history))?;
        let done = seen.action_history.iter();
        let done = done.filter(|past| past.street == Street::Turn);
        let done: Vec<_> = done.map(|past| past.action).collect();
        last.worked.as_ref().ok()?.did(&done)
    }

    /// Works out the river of the one who has to act now for the first time in it.
    fn begin(
        &self,
        seen: &Observation,
        memory: &TableMemory,
        help: &mut impl Help,
    ) -> Result<Worked, Why> {
        let blind = |seen: &Observation| help.blind(seen, memory);
        let (spot, done) = Spot::seen(seen, memory, blind)?.ok_or(Why::NotADuel)?;
        if !help.goes_on() {
            return Err(Why::NoTime);
        }
        let me = usize::from(seen.acting_seat == spot.seats[1]);
        // The one who speaks second already knows what the other one did.
        let first = &done[..me.min(done.len())];
        let (limits, roles) = (Limits::OFFICIAL, only(1 - me));
        let strengths = |board: &[Card]| help.strengths(board);
        let mut river = River::new(spot, first, limits, roles, 1, strengths)?;
        if let Some(did) = self.turned(seen) {
            river = river.after_turn(&did);
        }
        let plan = self.against_this_one(&mut river, me)?;
        let of = if copies_the_network(&river, me, &plan) {
            [true; 2]
        } else {
            only(me)
        };
        consult(&mut river, of, self.most_asked, help)?;
        let limit = self.limit * river.spot.pot();
        let (own, rival) = river.meeting(me, &plan)?;
        let today = rival.today.clone();
        let worked = Worked::new(river, me, own.clone(), rival, 0, plan, help)?;
        let plays = both(&worked.solutions);
        let [now, met] = worked.river.by_pair_from(0, plays, own, 1 - me);
        let mut there = (0..PAIRS).filter(|pair| met[*pair] > 0.0);
        if there.any(|pair| now[pair] - today[pair] > limit) {
            return Err(Why::TooMuch);
        }
        Ok(worked)
    }

    /// The plan for whoever is in front of `me`, with a share for each of those that it copies.
    /// They go into the river too.
    fn against_this_one(&self, river: &mut River, me: usize) -> Result<Plan, String> {
        let mut plan = self.plan.clone();
        if matches!(self.knows, Copied::Nobody) {
            return Ok(plan);
        }
        let [own, others] = plan.copied[..] else {
            return Err("a plan that copies has two shares".to_owned());
        };
        let seat = river.spot.seats[1 - me];
        match &self.knows {
            Copied::Nobody => {}
            Copied::Alike(company) => {
                let (own, there) = company.meets(river.spot.memory.seat(seat), own, others);
                let shares = there.iter().map(|(_, share)| *share);
                plan.copied = std::iter::once(own).chain(shares).collect();
                river.people = there.into_iter().map(|(who, _)| who.clone()).collect();
            }
            Copied::Same(people) => {
                let (strong, each) = people.shares(&river.spot.memory.seen(seat));
                let each = each.into_iter().map(|share| others * share);
                plan.copied = std::iter::once((1.0 - strong) * own).chain(each).collect();
                plan.known *= strong;
                river.people = people.people();
            }
        }
        Ok(plan)
    }
}

/// Whether the other one does as the network of `me` now and then. If nobody that it copies
/// could have got to the river like this, it is the only one that is left.
fn copies_the_network(river: &River, me: usize, plan: &Plan) -> bool {
    let Some((own, shares)) = plan.copied.split_first() else {
        return false;
    };
    let mut others = shares
        .iter()
        .zip(&river.people)
        .filter(|(share, _)| **share > 0.0);
    *own > 0.0 || others.all(|(_, who)| river.reached_by(who, 1 - me).1 <= 0.0)
}

impl Rivers {
    fn count(&mut self, why: &Why) {
        let reason = match why {
            Why::NotADuel => return,
            Why::TooBig => &mut self.too_big,
            Why::NoTime => &mut self.no_time,
            Why::TooMuch => &mut self.too_much,
            Why::Failed(_) => &mut self.failed,
        };
        *reason += 1;
    }
}

fn only(player: usize) -> [bool; 2] {
    [player == 0, player == 1]
}

/// A river or a turn that a network has to say something about.
trait Asks {
    /// How many decisions it asks for now, and none in the end. First come those before it and
    /// then its own, `of` each of the two, with the hands that are at least so likely.
    fn ask(&mut self, least: f64, of: [bool; 2]) -> Result<usize, String>;
    fn write_wanted(&self, features: &mut [u8], players: &mut [usize]);
    fn put(&mut self, answers: &[f32]) -> Result<(), String>;
}

impl Asks for River {
    fn ask(&mut self, least: f64, of: [bool; 2]) -> Result<usize, String> {
        self.ask_only(least, of)
    }

    fn write_wanted(&self, features: &mut [u8], players: &mut [usize]) {
        Self::write_wanted(self, features, players);
    }

    fn put(&mut self, answers: &[f32]) -> Result<(), String> {
        Self::put(self, answers)
    }
}

/// Asks the network what it does in the decisions `of` each of the two.
fn consult(
    round: &mut impl Asks,
    of: [bool; 2],
    most_asked: usize,
    help: &mut impl Help,
) -> Result<(), Why> {
    let mut asked = 0;
    loop {
        let count = round.ask(RARE, of)?;
        asked += count;
        if count == 0 {
            return Ok(());
        } else if asked > most_asked {
            return Err(Why::TooBig);
        }
        let mut features = vec![0; count * FEATURE_COUNT];
        round.write_wanted(&mut features, &mut vec![0; count]);
        let mut answers = Vec::with_capacity(count * ACTION_COUNT);
        for rows in features.chunks(ROWS * FEATURE_COUNT) {
            answers.extend(help.answer(rows)?);
            if !help.goes_on() {
                return Err(Why::NoTime);
            }
        }
        round.put(&answers)?;
    }
}

fn both(solutions: &[Solution; 2]) -> [Plays<'_>; 2] {
    [0, 1].map(|player| Plays {
        policy: &[],
        solution: Some(&solutions[player]),
    })
}

impl Worked {
    /// Works out a river where `me` has these hands.
    fn new(
        mut river: River,
        me: usize,
        own: Vec<f64>,
        rival: Rival,
        from: usize,
        plan: Plan,
        help: &mut impl Help,
    ) -> Result<Self, Why> {
        let solver = river.work_out(me, &plan, &own, &rival, || help.goes_on())?;
        let solver = solver.ok_or(Why::NoTime)?;
        let nodes = river.nodes.len();
        let solutions = [0, 1].map(|player| solver.average(&river.order, player, nodes));
        if rival.copied.is_empty() {
            // What the network does has already been used, and it takes a lot of room.
            river.policies.clear();
        }
        let mut reach = [own, rival.mixture];
        reach.swap(0, me);
        Ok(Self {
            river,
            me,
            plan,
            solutions,
            allowed: rival.allowed,
            from,
            now: Place {
                node: 0,
                reach,
                copied: rival.copied,
                done: from,
            },
        })
    }

    /// Goes on until the last thing that has been done in the river.
    fn follow(
        mut self,
        done: &[PlayerAction],
        most_asked: usize,
        help: &mut impl Help,
    ) -> Result<Self, Why> {
        while let Some(action) = done.get(self.now.done) {
            let node = &self.river.nodes[self.now.node];
            if node.player != self.me && !node.plays.contains(&Some(*action)) {
                let before = &done[self.from..self.now.done];
                self = self.again(&self.now, before, *action, most_asked, help)?;
            }
            self.now = self.after(&self.now, *action)?;
        }
        Ok(self)
    }

    /// The decision that comes when this is done in another one.
    fn after(&self, at: &Place, action: PlayerAction) -> Result<Place, String> {
        let node = &self.river.nodes[at.node];
        let player = node.player;
        let place = node.plays.iter().position(|play| *play == Some(action));
        let place = place.ok_or("it did something that it never does")?;
        let Some(Next::Node(next)) = node.next[place] else {
            return Err("the hand had already ended".to_owned());
        };
        let chances = self.solutions[player].chances(at.node, place);
        let chances = chances.ok_or("that was not worked out")?;
        let mut after = at.clone();
        for (reach, chance) in after.reach[player].iter_mut().zip(chances) {
            *reach *= f64::from(*chance);
        }
        if player != self.me {
            for (way, hands) in &mut after.copied {
                let chances = self.river.does(*way, at.node, place)?;
                for (hand, chance) in hands.iter_mut().zip(&chances) {
                    *hand *= chance;
                }
            }
        }
        after.node = next;
        after.done += 1;
        Ok(after)
    }

    /// Works out what is left of the river when the other one is about to do something there
    /// that was not in the tree, after all that was done `before` in this tree. If some pair
    /// wins more with that than it could, there is no way back: the hands that the bot has
    /// there are those of what it worked out first.
    fn again(
        &self,
        at: &Place,
        before: &[PlayerAction],
        action: PlayerAction,
        most_asked: usize,
        help: &mut impl Help,
    ) -> Result<Self, Why> {
        let (me, other) = (self.me, 1 - self.me);
        let mut reach = at.reach.clone();
        if reach.iter_mut().any(|reach| scale(reach) <= 0.0) {
            return Err("one of the two did what it never does".to_owned().into());
        }
        let [own, mixture] = [me, other].map(|player| std::mem::take(&mut reach[player]));
        let (river, plays) = (&self.river, both(&self.solutions));
        let [today, met] = river.by_pair_from(at.node, plays, own.clone(), other);
        let spot = river.spot.after(before);
        let spot = spot.ok_or_else(|| "the river cannot be played again".to_owned())?;
        let ways = usize::from(!at.copied.is_empty());
        let (limits, roles) = (river.limits, river.roles);
        let mut again = River::new(spot, &[action], limits, roles, ways, every_strength)?;
        let (mut plan, mut copied) = (self.plan.clone(), at.copied.clone());
        if let Some((way, hands)) = at.copied.first() {
            let mut began = [own.clone(), hands.clone()];
            began.swap(0, me);
            again.began = Some(began);
            again.people = river.people.clone();
            let of = if *way == 0 { [true; 2] } else { only(me) };
            consult(&mut again, of, most_asked, help)?;
        }
        let mut hands = copied.iter().flat_map(|(_, hands)| hands.iter().zip(&met));
        if hands.all(|(hand, met)| hand * met <= 0.0) {
            // None of those that it copies would be here, so it is somebody else.
            copied.clear();
            plan.copied.clear();
        }
        let rival = Rival {
            mixture,
            allowed: self.allowed.clone(),
            today,
            met,
            copied,
        };
        Self::new(again, me, own, rival, at.done, plan, help)
    }

    fn chances(&self, hole: [Card; 2]) -> Result<[f32; ACTION_COUNT], Why> {
        let (solution, hole) = (&self.solutions[self.me], cards_mask(&hole));
        Ok(self.river.with_cards(solution, self.now.node, hole)?)
    }
}

#[cfg(test)]
mod tests {
    use super::super::people::tests::somebody;
    use super::super::solve::tests::{hands, met};
    use super::super::tests::{calm, cards, heads_up, play, played, quick, whims, Played, BOTH};
    use super::super::{Person, Side};
    use super::*;
    use poker_engine::{Tournament, TournamentConfig};
    use poker_policy::features::{action_at, legal_mask, CHECK_OR_CALL};
    use poker_policy::styles::SplitMix64;

    /// A network that says whatever comes to its mind, and some rounds to think.
    pub(super) struct Whims {
        asked: usize,
        pub(super) rounds: usize,
        /// Whether a rule does all that comes before the river.
        ruled: bool,
    }

    impl Whims {
        pub(super) fn new() -> Self {
            Self {
                asked: 0,
                rounds: usize::MAX,
                ruled: false,
            }
        }
    }

    impl Help for Whims {
        fn answer(&mut self, features: &[u8]) -> Result<Vec<f32>, String> {
            self.asked += 1;
            Ok(features.chunks(FEATURE_COUNT).flat_map(whims).collect())
        }

        fn blind(&self, seen: &Observation, _: &TableMemory) -> bool {
            assert!(seen.street != Street::River);
            self.ruled
        }

        fn goes_on(&mut self) -> bool {
            self.rounds = self.rounds.saturating_sub(1);
            self.rounds > 0
        }

        fn strengths(&self, board: &[Card]) -> Vec<Strength> {
            quick(board)
        }
    }

    pub(super) fn plan() -> Plan {
        Plan {
            iterations: 100,
            plays: std::array::from_fn(|action| [3, 5, 7, 9].contains(&action)),
            mixture: vec![0.95],
            known: 0.35,
            copied: Vec::new(),
            recognised: false,
            any: 0.05,
            least: 0.0,
            exit: Some(0.0),
            near: 0.0,
        }
    }

    /// Three people who always count, and some more of whom only two do.
    fn company() -> Arc<Company> {
        let usual = |enters: f64| [enters, 0.2, 0.1, 0.5, 0.3, 0.4, 0.05];
        let known = [Person::Normal, Person::GivesUp, Person::Bluffs];
        Arc::new(Company {
            bot: usual(0.4),
            known: known.into_iter().map(|who| (who, usual(0.4))).collect(),
            crowd: (0..6)
                .map(|number| (somebody(number), usual(0.2 + 0.1 * f64::from(number))))
                .collect(),
            nearest: 2,
        })
    }

    /// Those that one copies who reads how strong the other one is, one of them three times.
    fn some_people() -> Vec<Person> {
        let names = ["normal", "gente real", "loca", "gente real", "gente real"];
        names.map(|name| Person::named(name).unwrap()).to_vec()
    }

    /// However strong the other one seems, that one takes it for this.
    const MOST_STRONG: f64 = 0.50;

    /// The same ones as they are copied, what that one makes of the other one, and how often
    /// that is each of them if six of every ten that are not strong are.
    pub(super) fn copied(memory: &TableMemory, other: usize) -> (Vec<Person>, f64, [f64; 3]) {
        let people = ["normal", "gente real", "loca"].map(|name| Person::named(name).unwrap());
        let people = people.map(|who| Person::Roughly(Box::new(who)));
        let strong = strong_in_front(&memory.seen(other), List::Real).min(MOST_STRONG);
        let each = [0.2, 0.6, 0.2].map(|share| 0.6 * share * (1.0 - strong));
        (people.to_vec(), strong, each)
    }

    /// One that copies nobody, one that copies these, and one that reads the other one first.
    pub(super) fn players() -> [(Plan, Player); 3] {
        let copies = Plan {
            known: 0.1,
            copied: vec![0.05, 0.2],
            recognised: true,
            near: 0.02,
            ..plan()
        };
        let mut knows = Player::knowing(copies.clone(), company());
        // A network that says whatever comes to its mind brings every hand everywhere.
        knows.most_asked *= 3;
        let reads = Plan {
            known: 0.6,
            copied: vec![0.0, 0.6],
            near: 0.02,
            ..plan()
        };
        let with = (List::Real, MOST_STRONG);
        let mut reader = Player::reading(reads.clone(), some_people(), with.0, with.1, 0.2);
        reader.most_asked *= 2;
        [
            (plan(), Player::new(plan())),
            (copies, knows),
            (reads, reader),
        ]
    }

    impl Player {
        fn solutions(&self) -> &[Solution; 2] {
            &self
                .last
                .as_ref()
                .unwrap()
                .worked
                .as_ref()
                .unwrap()
                .solutions
        }
    }

    pub(super) fn look(game: &Tournament) -> Observation {
        game.observation(game.current_actor().unwrap()).unwrap()
    }

    /// As long as the other one only does what the tree has.
    #[test]
    fn what_was_worked_out_is_what_is_played() {
        let mut random = SplitMix64(2);
        let (mut turns, mut later, mut believed) = ([0; 3], [0; 3], [0; 2]);
        for (number, found) in played(&[1_500; 6], 0, 72).into_iter().enumerate() {
            let copies = number / 6 % 3;
            let Played {
                mut game, mut spot, ..
            } = found;
            let mut help = Whims::new();
            // If a rule did all that came before, the two may have any hand.
            help.ruled = number % 3 == 2;
            if help.ruled {
                spot.decisions.clear();
            }
            let memory = spot.memory.clone();
            let me = number % 2;
            let mut river = River::new(spot, &[], Limits::OFFICIAL, BOTH, 1, quick).unwrap();
            play(&mut river, RARE, whims);
            let (mut plan, mut player) = players().into_iter().nth(copies).unwrap();
            let company = company();
            let other = river.spot.seats[1 - me];
            if copies == 1 {
                let other = memory.seat(other);
                let (own, there) = company.meets(other, plan.copied[0], plan.copied[1]);
                river.people = there.iter().map(|(who, _)| (*who).clone()).collect();
                let shares = there.iter().map(|(_, share)| *share);
                plan.copied = std::iter::once(own).chain(shares).collect();
            } else if copies == 2 {
                let (people, strong, each) = copied(&memory, other);
                river.people = people;
                plan.known = 0.6 * strong;
                plan.copied = std::iter::once(0.0).chain(each).collect();
                believed[usize::from(strong < MOST_STRONG)] += 1;
            }
            let solution = river.solve(me, &plan).unwrap();
            let [today, met] = river.by_pair(Side::of(0), 1 - me).unwrap();
            let side = Side {
                way: 0,
                solution: Some(solution),
            };
            let [now, _] = river.by_pair(side, 1 - me).unwrap();
            let there = (0..PAIRS).filter(|pair| met[*pair] > 0.0);
            let most = there.fold(f64::MIN, |most, pair| most.max(now[pair] - today[pair]));
            let refused = most > [LIMIT, LIMIT, 0.2][copies] * river.spot.pot();

            let mut next = Next::Node(0);
            let mut path = Vec::new();
            let mut turn = 0;
            while let Next::Node(node) = next {
                let seen = look(&game);
                let node = &river.nodes[node];
                let mut open: Vec<usize> = (0..ACTION_COUNT)
                    .filter(|action| node.next[*action].is_some())
                    .filter(|action| river.limits.allow(node.raises, *action))
                    .collect();
                if node.player == me {
                    let found = player.play(&seen, &memory, &mut help);
                    if refused {
                        assert_eq!(found, Err(Why::TooMuch));
                        break;
                    }
                    let found = found.unwrap();
                    let hole = cards_mask(&seen.hero_hole_cards);
                    let known = river.choices(solution, &path, hole).unwrap();
                    for (chance, known) in found.iter().zip(known) {
                        assert!((chance - known).abs() < 1e-5, "{chance} {known}");
                    }
                    open.retain(|action| found[*action] > 0.0);
                    turns[copies] += 1;
                    later[copies] += u32::from(turn > 0);
                    turn += 1;
                }
                // Something that leaves more to play, if there is any.
                let goes_on = |action: &&usize| matches!(node.next[**action], Some(Next::Node(_)));
                let more: Vec<usize> = open.iter().filter(goes_on).copied().collect();
                let open = if more.is_empty() { open } else { more };
                let chosen = open[random.below(open.len())];
                game.apply_action(seen.acting_seat, node.plays[chosen].unwrap())
                    .unwrap();
                next = node.next[chosen].unwrap();
                path.push(chosen);
            }
        }
        for (turns, later) in turns.into_iter().zip(later) {
            assert!(turns > 24 && later > 5, "{turns} {later}");
        }
        assert!(believed.iter().all(|count| *count > 3), "{believed:?}");
    }

    /// Something that a player may do, often in a size that nobody offers.
    fn anything(seen: &Observation, random: &mut SplitMix64) -> PlayerAction {
        let most = seen.maximum_raise_to;
        match seen.minimum_raise_to {
            Some(least) if random.unit() < 0.6 => {
                PlayerAction::RaiseTo(least + random.below((most - least) as usize + 1) as u64)
            }
            _ => {
                action_at(&seen.legal_actions, CHECK_OR_CALL)
                    .unwrap()
                    .action
            }
        }
    }

    #[test]
    fn a_river_is_played_to_the_end_whatever_the_other_one_does() {
        let mut random = SplitMix64(6);
        let (mut turns, mut later, mut again) = ([0; 3], [0; 3], [0; 3]);
        let none = Rivers::default();
        for number in 0..84 {
            let (seed, copies) = (number / 3, number as usize % 3);
            let fresh = || players().into_iter().nth(copies).unwrap().1;
            let mut game = calm(seed, 0, 80 + 40 * seed, 2_000);
            let memory = TableMemory::new();
            let me = (seed % 2) as usize;
            let mut player = fresh();
            let mut help = Whims::new();
            let (mut asked, mut times) = (0, 0);
            let mut turn = 0;
            while let Some(seat) = game.current_actor() {
                let seen = look(&game);
                if seat != me {
                    game.apply_action(seat, anything(&seen, &mut random))
                        .unwrap();
                    continue;
                }
                let chances = match player.play(&seen, &memory, &mut help) {
                    Ok(chances) => chances,
                    Err(Why::TooMuch) if turn == 0 => {
                        assert_eq!(
                            player.rivers(),
                            Rivers {
                                too_much: 1,
                                ..none
                            }
                        );
                        break;
                    }
                    Err(why) => panic!("{why:?}"),
                };
                let legal = legal_mask(&seen);
                assert!((chances.iter().sum::<f32>() - 1.0).abs() < 1e-5);
                assert!((0..ACTION_COUNT).all(|action| chances[action] == 0.0 || legal[action]));
                // Whoever sits down now, knowing the same, plays the same. With other cards,
                // what it works out is the same too: its own are only looked at in the end.
                let same = fresh().play(&seen, &memory, &mut Whims::new());
                assert_eq!(same, Ok(chances));
                let mut others = (0..52).map(Card).filter(|card| {
                    !seen.board.contains(card) && !seen.hero_hole_cards.contains(card)
                });
                let mut other = seen.clone();
                other.hero_hole_cards = [others.next().unwrap(), others.next().unwrap()];
                let mut neighbour = fresh();
                neighbour.play(&other, &memory, &mut Whims::new()).unwrap();
                assert!(neighbour.solutions() == player.solutions());
                // The later turns are told from what was worked out in the first one. Whoever
                // copies its network has to ask it again for a size that was not in the tree.
                if turn == 0 || copies > 0 && player.rivers().again > times {
                    assert!(help.asked > asked);
                    asked = help.asked;
                }
                assert_eq!(help.asked, asked);
                times = player.rivers().again;
                turn += 1;
                turns[copies] += 1;
                later[copies] += u32::from(turn > 1);
                assert_eq!(
                    (player.rivers().worked_out, player.rivers().too_much),
                    (1, 0)
                );
                again[copies] += player.rivers().again.min(1);
                // If something that it does leaves more to play, it does that.
                let after = (0..ACTION_COUNT).filter(|action| chances[*action] > 0.0);
                let after = after.map(|action| {
                    let mut after = game.clone();
                    let action = action_at(&seen.legal_actions, action).unwrap().action;
                    after.apply_action(seat, action).unwrap();
                    after
                });
                let mut after: Vec<Tournament> = after.collect();
                after.sort_by_key(|game| game.current_actor().is_none());
                let more = after.partition_point(|game| game.current_actor().is_some());
                game = after.swap_remove(random.below(more.max(1)));
            }
        }
        for copies in 0..3 {
            let found = [turns[copies], later[copies], again[copies]];
            assert!(found[0] > 20 && found[1] >= 5 && found[2] >= 5, "{found:?}");
        }
    }

    /// Three strong hands and nine bluffs against aces. A bluff of four pots wins nothing if
    /// it is called once in five times, and nobody in the tree bets that: of what there is,
    /// the nearest is to go all in, five pots, which is called once in six times.
    #[test]
    fn a_size_that_was_not_in_the_tree_is_called_as_often_as_it_should() {
        let mut spot = heads_up(0, 40, 200);
        spot.board = cards("Ks Qd 7h 4c 2s");
        let river = || River::new(spot.clone(), &[], Limits::OFFICIAL, only(1), 1, quick).unwrap();
        let there = river();
        let aces = hands(&there, &["Ah Ad", "Ah Ac", "Ad Ac"], 1.0);
        let mut bets = hands(&there, &["Kh Kd", "Kh Kc", "Kd Kc"], 0.25);
        let bluffs = [
            "6s 5s", "6s 5h", "6s 5d", "6h 5s", "6h 5h", "6h 5d", "6d 5s", "6d 5h", "6d 5d",
        ];
        for (weight, more) in bets.iter_mut().zip(hands(&there, &bluffs, 0.75)) {
            *weight += more;
        }
        let plan = Plan {
            iterations: 2_000,
            known: 1.0,
            any: 0.0,
            exit: None,
            ..plan()
        };
        for (bet, expected) in [(160, 1.0 / 5.0), (200, 1.0 / 6.0)] {
            let rival = Rival {
                mixture: bets.clone(),
                allowed: vec![true; PAIRS],
                today: vec![0.0; PAIRS],
                met: met(&there, &aces),
                copied: Vec::new(),
            };
            let mut help = Whims::new();
            let (river, own, plan) = (river(), aces.clone(), plan.clone());
            let worked = Worked::new(river, 0, own, rival, 0, plan, &mut help).unwrap();
            let done = [PlayerAction::Check, PlayerAction::RaiseTo(bet)];
            let worked = worked.follow(&done, MOST_ASKED, &mut help).unwrap();
            assert_eq!(worked.from, usize::from(bet < 200));
            let chances = worked.chances(cards("Ah Ad")).unwrap();
            let called = f64::from(chances[CHECK_OR_CALL]);
            assert!((called - expected).abs() < 0.01, "{bet}: {chances:?}");
        }
    }

    #[test]
    fn without_time_or_with_too_much_to_ask_the_network_plays_the_whole_river() {
        let found = played(&[1_500; 6], 40, 1).pop().unwrap();
        let Played { mut game, spot, .. } = found;
        let memory = spot.memory;
        let mut player = Player::new(plan());
        let mut help = Whims::new();
        help.rounds = 50;
        let seen = look(&game);
        assert_eq!(player.play(&seen, &memory, &mut help), Err(Why::NoTime));
        // It does not try again in the middle of it.
        help = Whims::new();
        assert_eq!(player.play(&seen, &memory, &mut help), Err(Why::NoTime));
        let mut hurried = Player::new(plan());
        hurried.most_asked = 100;
        let answer = hurried.play(&seen, &memory, &mut Whims::new());
        assert_eq!(answer, Err(Why::TooBig));
        for _ in 0..2 {
            let seen = look(&game);
            let bets = seen.legal_actions.last().unwrap().action;
            let checks = action_at(&seen.legal_actions, CHECK_OR_CALL)
                .unwrap()
                .action;
            let first =
                seen.to_call == 0 && seen.action_history.last().unwrap().street != Street::River;
            game.apply_action(seen.acting_seat, if first { checks } else { bets })
                .unwrap();
        }
        let seen = look(&game);
        assert_eq!(player.play(&seen, &memory, &mut help), Err(Why::NoTime));
        assert_eq!(help.asked, 0);
        assert_eq!(hurried.play(&seen, &memory, &mut help), Err(Why::TooBig));
        // Each of them has had one river, and not worked out any.
        let none = Rivers::default();
        assert_eq!(player.rivers(), Rivers { no_time: 1, ..none });
        assert_eq!(hurried.rivers(), Rivers { too_big: 1, ..none });
    }

    #[test]
    fn a_river_that_does_not_begin_between_two_is_for_the_network() {
        let names = vec![String::new(); 3];
        let mut game = Tournament::new(TournamentConfig::default(), names, 1).unwrap();
        game.start_next_hand().unwrap();
        let mut player = Player::new(plan());
        let mut seen = look(&game);
        while seen.street != Street::River {
            let answer = player.play(&seen, &TableMemory::new(), &mut Whims::new());
            assert_eq!(answer, Err(Why::NotADuel));
            let calm = action_at(&seen.legal_actions, CHECK_OR_CALL)
                .unwrap()
                .action;
            game.apply_action(seen.acting_seat, calm).unwrap();
            seen = look(&game);
        }
        // Not even when one of the three has left.
        let bet = seen.legal_actions[3].action;
        for action in [bet, PlayerAction::Fold] {
            game.apply_action(look(&game).acting_seat, action).unwrap();
        }
        let answer = player.play(&look(&game), &TableMemory::new(), &mut Whims::new());
        assert_eq!(answer, Err(Why::NotADuel));
        assert_eq!(player.rivers(), Rivers::default());
    }
}
