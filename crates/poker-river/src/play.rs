//! The river as a player at the table plays it: from what it sees to what it does.
//!
//! When its first turn of a river comes, a [`Player`] works out all of it from its start, with
//! the hands that its own network would bring until there in its seat and in the other one.
//! From then on it goes on with that. If the other one bets a size that was not in the tree,
//! that size goes into the tree, and what is left of the river is worked out again. The two
//! have there the hands that the first solution leaves them, and what each pair of the other
//! one won in it is what that pair should not go over.
//!
//! The network plays the whole river as always if it is not one between two players, if there
//! is no time, or if some pair would win more than it wins from the network.

use super::{
    scale, Limits, Next, Plan, Plays, River, Solution, Spot, ACTION_COUNT, FEATURE_COUNT, PAIRS,
};
use crate::solve::Rival;
use poker_engine::{Card, Observation, PlayerAction, Street};
use poker_policy::memory::TableMemory;
use poker_policy::strength::{every_strength, Strength};

/// How much more than from the network a pair of the other one may win, in pots.
const LIMIT: f64 = 0.01;
/// The network is not asked what it would do with a hand that it brings less often than this.
const RARE: f64 = 1e-6;
/// How many decisions the network is asked about at once. Between them there may be no time.
const ROWS: usize = 256;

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

    /// Whether there is still time to go on.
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

/// Somebody who works out its rivers. It remembers the last one, to go on with it.
pub struct Player {
    plan: Plan,
    last: Option<Last>,
}

/// The river that was looked at last, and all that had been done in its hand.
struct Last {
    hand: u64,
    history: Vec<(usize, PlayerAction)>,
    worked: Result<Worked, Why>,
}

/// A river that has been worked out, and how far it has been played.
struct Worked {
    river: River,
    me: usize,
    /// How each of the two plays in it.
    solutions: [Solution; 2],
    /// The pairs that the other one may choose when it is nobody that we know.
    allowed: Vec<bool>,
    /// The decision that comes now, and how likely each of the two is to be there with each
    /// pair of cards.
    node: usize,
    reach: [Vec<f64>; 2],
    /// How much of what was done in the river goes before this tree, and how much has been
    /// followed.
    from: usize,
    done: usize,
    /// How many big blinds more than it did before the pair of the other one that gains most
    /// from this wins.
    more: f64,
}

impl Player {
    /// Of the mixture of the plan there is only one way to play that brings hands: that of its
    /// own network.
    pub fn new(plan: Plan) -> Self {
        Self { plan, last: None }
    }

    /// What the one who has to act does, as how likely each of the actions of a network is.
    pub fn play(
        &mut self,
        seen: &Observation,
        memory: &TableMemory,
        help: &mut impl Help,
    ) -> Result<[f32; ACTION_COUNT], Why> {
        let last = self.last.take();
        if seen.street != Street::River {
            return Err(Why::NotADuel);
        }
        let history = seen.action_history.iter();
        let earlier = history.filter(|past| past.street != Street::River).count();
        let history = seen.action_history.iter();
        let history: Vec<_> = history.map(|past| (past.seat, past.action)).collect();
        let done: Vec<_> = history[earlier..]
            .iter()
            .map(|(_, action)| *action)
            .collect();
        let worked = match last {
            Some(last) if last.hand == seen.hand_number && history.starts_with(&last.history) => {
                last.worked
            }
            _ => self.begin(seen, memory, help),
        };
        let worked = worked.and_then(|worked| worked.follow(&done, &self.plan, help));
        let chances = match &worked {
            Ok(worked) => worked.chances(seen.hero_hole_cards),
            Err(why) => Err(why.clone()),
        };
        self.last = Some(Last {
            hand: seen.hand_number,
            history,
            worked,
        });
        chances
    }

    /// Works out the river of the one who has to act now for the first time in it.
    fn begin(
        &self,
        seen: &Observation,
        memory: &TableMemory,
        help: &mut impl Help,
    ) -> Result<Worked, Why> {
        let blind = |seen: &Observation| help.blind(seen, memory);
        let (spot, done) = Spot::seen(seen, memory, blind).ok_or(Why::NotADuel)?;
        let me = usize::from(seen.acting_seat == spot.seats[1]);
        // The one who speaks second already knows what the other one did.
        let first = &done[..me.min(done.len())];
        let (limits, roles) = (Limits::OFFICIAL, only(1 - me));
        let strengths = |board: &[Card]| help.strengths(board);
        let mut river = River::new(spot, first, limits, roles, 1, strengths)?;
        loop {
            let count = river.ask_only(RARE, only(me))?;
            if count == 0 {
                break;
            }
            let mut features = vec![0; count * FEATURE_COUNT];
            river.write_wanted(&mut features, &mut vec![0; count]);
            let mut answers = Vec::with_capacity(count * ACTION_COUNT);
            for rows in features.chunks(ROWS * FEATURE_COUNT) {
                answers.extend(help.answer(rows)?);
                if !help.goes_on() {
                    return Err(Why::NoTime);
                }
            }
            river.put(&answers)?;
        }
        let limit = LIMIT * river.spot.pot();
        let (own, rival) = river.meeting(me, &self.plan)?;
        let worked = Worked::new(river, me, own, rival, 0, &self.plan, help)?;
        if worked.more > limit {
            return Err(Why::TooMuch);
        }
        Ok(worked)
    }
}

fn only(player: usize) -> [bool; 2] {
    [player == 0, player == 1]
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
        plan: &Plan,
        help: &mut impl Help,
    ) -> Result<Self, Why> {
        let solver = river.work_out(me, plan, &own, &rival, || help.goes_on())?;
        let solver = solver.ok_or(Why::NoTime)?;
        let nodes = river.nodes.len();
        let solutions = [0, 1].map(|player| solver.average(&river.order, player, nodes));
        let [now, _] = river.by_pair_from(0, both(&solutions), own.clone(), 1 - me);
        let there = (0..PAIRS).filter(|pair| rival.met[*pair] > 0.0);
        let more = there.fold(f64::MIN, |most, pair| {
            most.max(now[pair] - rival.today[pair])
        });
        // What the network does has already been used, and it takes a lot of room.
        river.policies.clear();
        let mut reach = [own, rival.mixture];
        reach.swap(0, me);
        Ok(Self {
            river,
            me,
            solutions,
            allowed: rival.allowed,
            node: 0,
            reach,
            from,
            done: from,
            more,
        })
    }

    /// Goes on until the last thing that has been done in the river.
    fn follow(
        mut self,
        done: &[PlayerAction],
        plan: &Plan,
        help: &mut impl Help,
    ) -> Result<Self, Why> {
        while let Some(action) = done.get(self.done) {
            let node = &self.river.nodes[self.node];
            if node.player != self.me && !node.plays.contains(&Some(*action)) {
                self = self.again(done, plan, help)?;
            }
            let node = &self.river.nodes[self.node];
            let player = node.player;
            let place = node.plays.iter().position(|play| *play == Some(*action));
            let place = place.ok_or_else(|| "it did something that it never does".to_owned())?;
            let chances = self.solutions[player].chances(self.node, place);
            let chances = chances.ok_or_else(|| "that was not worked out".to_owned())?;
            for (reach, chance) in self.reach[player].iter_mut().zip(chances) {
                *reach *= f64::from(*chance);
            }
            self.node = match node.next[place] {
                Some(Next::Node(next)) => next,
                _ => return Err("the hand had already ended".to_owned().into()),
            };
            self.done += 1;
        }
        Ok(self)
    }

    /// Works out what is left of the river, now that the other one is about to do something
    /// that was not in the tree. If some pair wins more with that than it could before, there
    /// is no way back: the hands that the bot has here are those of what it worked out first.
    fn again(self, done: &[PlayerAction], plan: &Plan, help: &mut impl Help) -> Result<Self, Why> {
        let (me, other) = (self.me, 1 - self.me);
        let mut reach = self.reach;
        for (player, reach) in reach.iter_mut().enumerate() {
            scale(reach).map_err(|error| format!("{player}: {error}"))?;
        }
        let [own, mixture] = [me, other].map(|player| std::mem::take(&mut reach[player]));
        let (river, plays) = (&self.river, both(&self.solutions));
        let [today, met] = river.by_pair_from(self.node, plays, own.clone(), other);
        let spot = river.spot.after(&done[self.from..self.done]);
        let spot = spot.ok_or_else(|| "the river cannot be played again".to_owned())?;
        let next = &done[self.done..=self.done];
        let river = River::new(spot, next, river.limits, river.roles, 0, every_strength)?;
        let rival = Rival {
            mixture,
            allowed: self.allowed,
            today,
            met,
        };
        Self::new(river, me, own, rival, self.done, plan, help)
    }

    fn chances(&self, hole: [Card; 2]) -> Result<[f32; ACTION_COUNT], Why> {
        let pair = self.river.pair(hole);
        let pair = pair.ok_or_else(|| "those cards are on the board".to_owned())?;
        let mut chances = [0.0; ACTION_COUNT];
        for (action, chance) in chances.iter_mut().enumerate() {
            let known = self.solutions[self.me].chances(self.node, action);
            *chance = known.ok_or_else(|| "it is not its turn".to_owned())?[pair];
        }
        let total: f32 = chances.iter().sum();
        Ok(chances.map(|chance| chance / total))
    }
}

#[cfg(test)]
mod tests {
    use super::super::tests::{calm, play, played, quick, whims, Played, BOTH};
    use super::super::Side;
    use super::*;
    use poker_engine::{Tournament, TournamentConfig};
    use poker_policy::features::{action_at, legal_mask, CHECK_OR_CALL};
    use poker_policy::styles::SplitMix64;

    /// A network that says whatever comes to its mind, and some rounds to think.
    struct Whims {
        asked: usize,
        rounds: usize,
        /// Whether a rule does all that comes before the river.
        ruled: bool,
    }

    impl Whims {
        fn new() -> Self {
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

    fn plan() -> Plan {
        Plan {
            iterations: 100,
            plays: std::array::from_fn(|action| [3, 5, 7, 9].contains(&action)),
            mixture: vec![0.95],
            known: 0.35,
            any: 0.05,
            least: 0.0,
            exit: Some(0.0),
        }
    }

    fn look(game: &Tournament) -> Observation {
        game.observation(game.current_actor().unwrap()).unwrap()
    }

    /// As long as the other one only does what the tree has.
    #[test]
    fn what_was_worked_out_is_what_is_played() {
        let mut random = SplitMix64(2);
        let (mut turns, mut later) = (0, 0);
        for (number, found) in played(&[1_500; 6], 0, 24).into_iter().enumerate() {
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
            let solution = river.solve(me, &plan()).unwrap();
            let [today, met] = river.by_pair(Side::of(0), 1 - me).unwrap();
            let side = Side {
                way: 0,
                solution: Some(solution),
            };
            let [now, _] = river.by_pair(side, 1 - me).unwrap();
            let there = (0..PAIRS).filter(|pair| met[*pair] > 0.0);
            let most = there.fold(f64::MIN, |most, pair| most.max(now[pair] - today[pair]));
            let refused = most > LIMIT * river.spot.pot();

            let mut player = Player::new(plan());
            let mut next = Next::Node(0);
            let mut turn = 0;
            while let Next::Node(node) = next {
                let seen = look(&game);
                let node = &river.nodes[node];
                let mut open: Vec<usize> = (0..ACTION_COUNT)
                    .filter(|action| node.next[*action].is_some())
                    .collect();
                if node.player == me {
                    let found = player.play(&seen, &memory, &mut help);
                    if refused {
                        assert_eq!(found, Err(Why::TooMuch));
                        break;
                    }
                    let found = found.unwrap();
                    let pair = river.pair(seen.hero_hole_cards).unwrap();
                    let Next::Node(at) = next else { unreachable!() };
                    for (action, chance) in found.iter().enumerate() {
                        let known = &river.solutions[solution].chances(at, action).unwrap();
                        let far = (chance - known[pair]).abs();
                        assert!(far < 1e-5, "{chance} {}", known[pair]);
                    }
                    open.retain(|action| found[*action] > 0.0);
                    turns += 1;
                    later += u32::from(turn > 0);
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
            }
        }
        assert!(turns > 24 && later > 5, "{turns} {later}");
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
        let (mut turns, mut later, mut again) = (0, 0, 0);
        for seed in 0..24 {
            let mut game = calm(seed, 0, 80 + 40 * seed, 2_000);
            let memory = TableMemory::new();
            let me = (seed % 2) as usize;
            let mut player = Player::new(plan());
            let mut help = Whims::new();
            let mut asked = 0;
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
                    Err(Why::TooMuch) if turn == 0 => break,
                    Err(why) => panic!("{why:?}"),
                };
                let legal = legal_mask(&seen);
                assert!((chances.iter().sum::<f32>() - 1.0).abs() < 1e-5);
                assert!((0..ACTION_COUNT).all(|action| chances[action] == 0.0 || legal[action]));
                // Whoever sits down now, knowing the same, plays the same.
                let fresh = Player::new(plan()).play(&seen, &memory, &mut Whims::new());
                assert_eq!(fresh, Ok(chances));
                // The later turns are told from what was worked out in the first one.
                if turn == 0 {
                    asked = help.asked;
                }
                assert_eq!(help.asked, asked);
                turn += 1;
                turns += 1;
                later += u32::from(turn > 1);
                let worked = player.last.as_ref().unwrap().worked.as_ref().unwrap();
                again += u32::from(worked.from > 0);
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
        assert!(
            turns > 20 && later > 5 && again > 5,
            "{turns} {later} {again}"
        );
    }

    #[test]
    fn without_time_the_network_plays_the_whole_river() {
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
        assert_eq!(
            player.play(&look(&game), &memory, &mut help),
            Err(Why::NoTime)
        );
        assert_eq!(help.asked, 0);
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
    }
}
