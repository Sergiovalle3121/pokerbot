//! The turn as a player at the table plays it, when it works that out too.
//!
//! When its first decision of a turn comes it works out all of the turn from its start, with
//! the rivers after it. If the other one bets a size that was not in the tree, that size goes
//! into the tree, and the turn is worked out again from its start. What the bot had already done
//! there it did as the first time, with every hand, so only the rest of it is new.
//!
//! When the river comes it is worked out from its start as always. The two bring to it the
//! hands that they had at the start of the turn and that do all that they did there.
//!
//! Whoever copies always the same people on its rivers does it here too: the less the other one
//! seems a strong player, the more.

use super::{consult, only, Asks, Help, Same, Why};
use crate::{turn, Next, Sizes, Solution, Spot, Turn, TurnPlan, ACTION_COUNT};
use poker_engine::{Card, Observation, PlayerAction};
use poker_policy::memory::TableMemory;

/// How a player works out its turns.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Turns {
    pub sizes: Sizes,
    pub plan: TurnPlan,
    /// How often the other one has the hands that the network of the bot would bring. The rest
    /// of the time it may have any two cards.
    pub own: f64,
    /// How often somebody who is not strong at all is one of the people that the bot copies: see
    /// [`poker_policy::reads::strong_in_front`]. The rest of the time it plays well.
    pub copied: f64,
}

/// A turn that has been worked out, and how far it has been played.
pub(super) struct Turning {
    turn: Turn,
    me: usize,
    /// How often the other one is each of the people that the bot copies.
    copied: Vec<f64>,
    /// How each of the two plays in it.
    solutions: [Solution; 2],
    /// The decision that comes now.
    node: usize,
}

impl Asks for Turn {
    fn ask(&mut self, least: f64, of: [bool; 2]) -> Result<usize, String> {
        Ok(Self::ask(self, least, of))
    }

    fn write_wanted(&self, features: &mut [u8], players: &mut [usize]) {
        Self::write_wanted(self, features, players);
    }

    fn put(&mut self, answers: &[f32]) -> Result<(), String> {
        Self::put(self, answers)
    }
}

impl Turns {
    /// Works out the turn of the one who has to act now for the first time in it.
    pub(super) fn begin(
        &self,
        seen: &Observation,
        memory: &TableMemory,
        people: &Same,
        most_asked: usize,
        help: &mut impl Help,
    ) -> Result<Turning, Why> {
        let blind = |seen: &Observation| help.blind(seen, memory);
        let (spot, done) = Spot::seen(seen, memory, blind)?.ok_or(Why::NotADuel)?;
        if !help.goes_on() {
            return Err(Why::NoTime);
        }
        let me = usize::from(seen.acting_seat == spot.seats[1]);
        let strengths = |board: &[Card]| help.strengths(board);
        let (_, each) = people.shares(&spot.memory.seen(spot.seats[1 - me]));
        let copied = each.into_iter().map(|share| self.copied * share).collect();
        let turn = Turn::new(spot, &done, [self.sizes; 2], 1, strengths)?;
        let mut turn = turn.knowing(people.people());
        let of = [0, 1].map(|player| self.plan.near > 0.0 && only(me)[player]);
        consult(&mut turn, of, most_asked, help)?;
        self.solve(turn, me, copied, &done, &[], help)
    }

    fn solve(
        &self,
        turn: Turn,
        me: usize,
        copied: Vec<f64>,
        done: &[PlayerAction],
        before: &[(usize, turn::Settled)],
        help: &mut impl Help,
    ) -> Result<Turning, Why> {
        let meeting = turn.meeting(me, &[self.own], &copied)?;
        let solutions = turn.solve_from(&meeting, me, &self.plan, before, || help.goes_on())?;
        let solutions = solutions.ok_or(Why::NoTime)?;
        let Some((Next::Node(node), _)) = turn.follow(done) else {
            return Err("nobody has to decide after that".to_owned().into());
        };
        Ok(Turning {
            turn,
            me,
            copied,
            solutions,
            node,
        })
    }

    /// Goes on until the last thing that has been done in the turn, and says whether it had to
    /// be worked out again.
    pub(super) fn follow(
        &self,
        turning: Turning,
        done: &[PlayerAction],
        most_asked: usize,
        help: &mut impl Help,
    ) -> Result<(Turning, bool), Why> {
        if let Some((Next::Node(node), _)) = turning.turn.follow(done) {
            return Ok((Turning { node, ..turning }, false));
        }
        let Turning {
            turn,
            me,
            copied,
            solutions,
            ..
        } = turning;
        // What it has decided until now, as long as all that was in the tree.
        let known = (0..=done.len())
            .rev()
            .find_map(|count| turn.follow(&done[..count]));
        let (_, path) = known.ok_or_else(|| "the turn does not begin".to_owned())?;
        let settled: Vec<_> = path
            .iter()
            .enumerate()
            .filter(|(_, (node, _))| turn.player(*node) == me)
            .map(|(step, (node, _))| (step, turn.settled(&solutions[me], *node)))
            .collect();
        let mut turn = turn.again(done)?;
        let Some((_, path)) = turn.follow(done) else {
            return Err("the turn cannot be played again".to_owned().into());
        };
        let of = [0, 1].map(|player| self.plan.near > 0.0 && only(me)[player]);
        consult(&mut turn, of, most_asked, help)?;
        let settled = settled.into_iter();
        let before: Vec<_> = settled.map(|(step, does)| (path[step].0, does)).collect();
        Ok((self.solve(turn, me, copied, done, &before, help)?, true))
    }
}

impl Turning {
    pub(super) fn chances(&self, hole: [Card; 2]) -> Result<[f32; ACTION_COUNT], Why> {
        let (solution, hole) = (
            &self.solutions[self.me],
            poker_policy::eval::cards_mask(&hole),
        );
        Ok(self.turn.with_cards(solution, self.node, hole)?)
    }

    /// How often each of the two does all of this with each two cards, if it is in the tree.
    pub(super) fn did(&self, done: &[PlayerAction]) -> Option<[Vec<f64>; 2]> {
        let (_, path) = self.turn.follow(done)?;
        self.turn.did(&self.solutions, &path)
    }
}

#[cfg(test)]
mod tests {
    use super::super::tests::{copied, look, plan, players, Whims};
    use super::super::{Player, RARE};
    use super::*;
    use crate::tests::{play, played, played_to, quick, whims, BOTH};
    use crate::{place, Limits, River, ALL_IN, CHECK_OR_CALL};
    use poker_engine::{Street, Tournament};
    use poker_policy::eval::cards_mask;
    use poker_policy::features::{action_at, legal_mask};
    use poker_policy::strength::COMBO_COUNT;
    use poker_policy::styles::SplitMix64;

    fn turns() -> Turns {
        let these = |actions: &[usize]| std::array::from_fn(|action| actions.contains(&action));
        Turns {
            sizes: Sizes {
                bets: these(&[5]),
                raises: these(&[]),
                rivers: these(&[5]),
                all_in: 4.0,
            },
            plan: TurnPlan {
                rounds: 24,
                rivers: 12,
                near: 0.0,
                threads: 1,
            },
            own: 0.95,
            copied: 0.6,
        }
    }

    /// Answers all that a turn asks.
    fn consulted(turn: &mut Turn) {
        consult(turn, [false; 2], usize::MAX, &mut Whims::new()).unwrap();
    }

    fn act(game: &mut Tournament, action: PlayerAction) {
        let seat = game.current_actor().unwrap();
        game.apply_action(seat, action).unwrap();
    }

    /// The other one does whatever it wants, also things that are not in the tree.
    #[test]
    fn a_turn_is_played_as_it_was_worked_out() {
        let mut random = SplitMix64(3);
        let (mut first, mut again, mut rivers) = (0, 0, 0);
        for (number, found) in played_to::<4>(&[1_500; 6], 0, 24).into_iter().enumerate() {
            let (mut game, spot, me) = (found.game, found.spot, number % 2);
            let (memory, seats) = (spot.memory.clone(), spot.seats);
            // Some of them copy people, and one of those people several times.
            let copies = number % 4 == 3;
            let which = if copies { 2 } else { 0 };
            let (mut plan, player) = players().into_iter().nth(which).unwrap();
            let mut player = player.with_turns(turns());
            let (people, strong, each) = copied(&memory, seats[1 - me]);
            let mut help = Whims::new();
            let mut done = Vec::new();
            let mut before: Option<Vec<f64>> = None;
            while let Some(seat) = game.current_actor() {
                let seen = look(&game);
                if seen.street != Street::Turn {
                    break;
                }
                let action = if seat == seats[me] {
                    let known = player.turns();
                    let found = player.play(&seen, &memory, &mut help).unwrap();
                    let turning = player.before.as_ref().unwrap().worked.as_ref();
                    let turning = turning.unwrap_or_else(|why| panic!("{why:?}"));
                    if let Some(before) = before {
                        // It goes on from what it did, also if it had to think again.
                        let did = &turning.did(&done).unwrap()[me];
                        for (now, before) in did.iter().zip(before) {
                            assert!((now - before).abs() < 0.02, "{now} {before}");
                        }
                        again += player.turns().again - known.again;
                    } else {
                        let mut turn =
                            Turn::new(spot.clone(), &done, [turns().sizes; 2], 1, quick).unwrap();
                        consulted(&mut turn);
                        let turn = turn.knowing(people.clone());
                        let each = if copies { &each[..] } else { &[] };
                        let meeting = turn.meeting(me, &[0.95], each).unwrap();
                        let solved = turn.solve_from(&meeting, me, &turns().plan, &[], || true);
                        let (Next::Node(node), _) = turn.follow(&done).unwrap() else {
                            panic!("somebody has to decide");
                        };
                        let hole = cards_mask(&seen.hero_hole_cards);
                        let solved = &solved.unwrap().unwrap()[me];
                        assert_eq!(found, turn.with_cards(solved, node, hole).unwrap());
                        first += 1;
                    }
                    let legal = legal_mask(&seen);
                    assert!((0..ACTION_COUNT).all(|action| found[action] == 0.0 || legal[action]));
                    assert!((found.iter().sum::<f32>() - 1.0).abs() < 1e-5);
                    // Something that it may do, and rather not to fold.
                    let open = (1..ACTION_COUNT).filter(|action| found[*action] > 0.0);
                    let open: Vec<usize> = open.collect();
                    let chosen = open[random.below(open.len())];
                    let action = action_at(&seen.legal_actions, chosen).unwrap().action;
                    let mut whole = done.clone();
                    whole.push(action);
                    before = Some(turning.did(&whole).unwrap()[me].clone());
                    action
                } else {
                    let all_in = action_at(&seen.legal_actions, ALL_IN).map(|legal| legal.action);
                    let call = action_at(&seen.legal_actions, CHECK_OR_CALL)
                        .unwrap()
                        .action;
                    match all_in {
                        // A few chips more than what a network would do.
                        Some(PlayerAction::RaiseTo(most)) if random.below(3) > 0 => {
                            let least = seen.minimum_raise_to.unwrap_or(most);
                            PlayerAction::RaiseTo((least + 7).min(most))
                        }
                        _ => call,
                    }
                };
                act(&mut game, action);
                done.push(action);
            }
            // And the river begins with the hands that do all that.
            if game.current_actor().is_none() || look(&game).street != Street::River {
                continue;
            }
            if look(&game).acting_seat != seats[me] {
                let seen = look(&game);
                act(
                    &mut game,
                    action_at(&seen.legal_actions, CHECK_OR_CALL)
                        .unwrap()
                        .action,
                );
            }
            let seen = look(&game);
            let did = player.before.as_ref().unwrap().worked.as_ref();
            let did = did.map_err(|why| format!("{why:?}")).unwrap();
            let did = did.did(&done).unwrap();
            let (spot, now) = Spot::seen(&seen, &memory, |_| false).unwrap().unwrap();
            let river = || {
                let river = River::new(spot.clone(), &now, Limits::OFFICIAL, BOTH, 1, quick);
                river.unwrap()
            };
            // What they did on the turn is known, so it is not asked.
            let asks = |mut river: River| river.ask(RARE).unwrap();
            assert!(asks(river().after_turn(&did)) < asks(river()));
            let mut river = river().after_turn(&did);
            play(&mut river, RARE, whims);
            if copies {
                river.people = people;
                plan.known *= strong;
                plan.copied = std::iter::once(0.0).chain(each).collect();
            }
            let solution = river.solve(me, &plan).unwrap();
            let hole = cards_mask(&seen.hero_hole_cards);
            let known = river.choices(solution, &vec![CHECK_OR_CALL; now.len()], hole);
            match player.play(&seen, &memory, &mut help) {
                Ok(found) => {
                    for (found, known) in found.iter().zip(known.unwrap()) {
                        assert!((found - known).abs() < 1e-5, "{found} {known}");
                    }
                    rivers += 1;
                }
                Err(why) => assert_eq!(why, Why::TooMuch),
            }
        }
        assert!(
            first > 20 && again > 3 && rivers > 3,
            "{first} {again} {rivers}"
        );
    }

    /// Whoever does on the turn what its network does brings the hands of its network.
    #[test]
    fn the_hands_of_the_river_are_those_that_played_the_turn_like_this() {
        let mut turns = 0;
        for found in played(&[1_500; 6], 7, 6) {
            let spot = found.spot;
            let river = || {
                let river = River::new(spot.clone(), &[], Limits::OFFICIAL, BOTH, 1, quick);
                river.unwrap()
            };
            let mut usual = river();
            play(&mut usual, RARE, whims);
            let mut did = [0, 1].map(|_| vec![1.0; COMBO_COUNT]);
            let mut rows = &usual.policies[0][..];
            for past in &spot.decisions {
                let hands = usual.hands(past.shown);
                if past.shown == 4 {
                    let did = &mut did[usize::from(past.seat == spot.seats[1])];
                    for (pair, hand) in usual.pairs.iter().zip(&hands.of_pair) {
                        let row = &rows[usize::from(*hand) * ACTION_COUNT..];
                        did[place(pair)] *= f64::from(row[usize::from(past.action)]);
                    }
                    turns += 1;
                }
                rows = &rows[hands.inputs.len() * ACTION_COUNT..];
            }
            let mut known = river().after_turn(&did);
            play(&mut known, RARE, whims);
            for player in 0..2 {
                let (known, _) = known.brings(0, player).unwrap();
                for (known, usual) in known.iter().zip(usual.brings(0, player).unwrap().0) {
                    assert!((known - usual).abs() <= 1e-9 * usual, "{known} {usual}");
                }
            }
        }
        assert!(turns > 6, "{turns}");
    }

    #[test]
    fn a_turn_without_time_is_left_to_the_network() {
        let found = played_to::<4>(&[1_500; 6], 40, 1).remove(0);
        let (game, memory) = (found.game, found.spot.memory.clone());
        let seen = look(&game);
        let mut help = Whims::new();
        let mut player = Player::new(plan()).with_turns(turns());
        help.rounds = 10;
        assert_eq!(player.play(&seen, &memory, &mut help), Err(Why::NoTime));
        help.rounds = usize::MAX;
        // It does not begin again in the middle of a turn.
        assert_eq!(player.play(&seen, &memory, &mut help), Err(Why::NoTime));
        assert_eq!(player.turns().no_time, 1);
        assert!(player.turned(&seen).is_none());
        // And whoever only works out its rivers does not even look at the turn.
        let mut player = Player::new(plan());
        assert_eq!(player.play(&seen, &memory, &mut help), Err(Why::NotADuel));
        assert_eq!(player.turns(), Default::default());
    }
}
