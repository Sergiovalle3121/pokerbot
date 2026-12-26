//! The turn between two players, worked out with all the rivers that may come after it.
//!
//! It is what [`solve`](super::solve) does on the river, with one more card to come. Whenever the
//! turn ends without a fold there are 48 rivers after it. They all have the same decisions, and
//! only who wins there changes, so there is a tree for the turn, another one for what comes after
//! each way to end it, and for each card the order of the pairs. In every round the two play the
//! turn and some of the rivers, of all the ranks and suits, and in every few rounds each river
//! once. For those that are not played counts what they gave the last time.
//!
//! On these rivers there is one size to bet, and to go all in. They are only there to know what
//! the turn is worth: when the river comes it is worked out from its start with all the sizes.
//!
//! One of the two may also play the turn as a network does, or as it was worked out before, and
//! learn only the rivers. So it can be told what a way to play the turn is worth when the rivers
//! after it are played well: see [`Turn::judge`].

mod front;
mod lessons;

use super::solve::{Line, Room, Shape, Solver, Tree, LANES};
use super::{
    on_street, scale, End, Hands, Limits, Next, Order, Person, Solution, Spot, ACTION_COUNT,
    ALL_IN, CHECK_OR_CALL, FEATURE_COUNT,
};
use poker_engine::{Card, EngineError, Observation, PlayerAction, Street, Tournament};
use poker_policy::eval::{card_mask, cards_mask, evaluate, CardMask};
use poker_policy::features::{action_at, encode_with_strength, CARD_FEATURES};
use poker_policy::strength::{Strength, COMBO_COUNT, STRENGTH_LEN};
use poker_policy::styles::SplitMix64;

pub use front::Meeting;

/// Cards that are not on the board on the turn, and the pairs that a player may have.
const LIVE: usize = 48;
pub const TURN_PAIRS: usize = LIVE * (LIVE - 1) / 2;
const WIDE: usize = TURN_PAIRS.next_multiple_of(LANES);
/// How many of those cards may be the river when the two have two each.
const RIVERS: f32 = (LIVE - 4) as f32;
/// The action that raises as much as there is in the pot.
const POT: usize = 6;
/// How many of the ways for the turn to end are worked out at the same time on a river. With more
/// of them what has to be at hand would not be near the processor.
const TOGETHER: usize = 4;
/// See [`super::solve`].
const LEAST: [f64; 2] = [5e-3, 5e-4];

/// How much each round counts for the average play. There are fewer rounds than on the river, so
/// the first ones have to be forgotten sooner: with the square of the round there was a fifth
/// more left to win.
fn counted(round: usize) -> f32 {
    (round as f32).powi(5)
}

/// What the two may do besides to fold, check or call. What was really done is always there.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Sizes {
    /// To bet first on the turn, and to raise that. After a raise there is only to go all in.
    pub bets: [bool; ACTION_COUNT],
    pub raises: [bool; ACTION_COUNT],
    /// To bet first on the rivers. After a bet there is only to go all in, or to raise as much as
    /// there is in the pot if that would be too much.
    pub rivers: [bool; ACTION_COUNT],
    /// Nobody goes all in for more than so many pots. It hardly ever wins anything, and whoever
    /// learns has to find out first that it does not.
    pub all_in: f64,
}

/// How to work out a turn.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct TurnPlan {
    pub rounds: usize,
    /// How many of the 48 rivers are played in each round. It has to divide them.
    pub rivers: usize,
    /// What it costs the one who computes to do something else than its network: see
    /// [`Plan::near`](super::Plan::near).
    pub near: f64,
    pub threads: usize,
}

/// How one of the two plays the turn. The rivers are always learned.
#[derive(Clone, Copy)]
pub enum Does<'a> {
    Learns,
    /// As the networks do in one of the ways to play.
    Network(usize),
    Solved(&'a Solution),
}

/// What each of the two gets with its hands when both have learned, in its big blinds.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Judged {
    /// If both do what they have done on average.
    pub worth: [f64; 2],
    /// If one of them knows that of the other one, and does the best that the tree has. Whoever
    /// does not learn the turn can only do better on the rivers.
    pub best: [f64; 2],
}

/// A decision of the turn.
struct Node {
    player: usize,
    /// The inputs of the network, with those of the cards still to be written.
    features: [u8; FEATURE_COUNT],
    plays: [Option<PlayerAction>; ACTION_COUNT],
    next: [Option<Next>; ACTION_COUNT],
    meant: Meant,
}

/// Where goes what somebody does, also with the sizes that are not in the tree: how much of each
/// action to each one of those that are.
type Meant = Vec<(usize, usize, f64)>;

/// What comes when there is nothing more to do on the turn.
enum After {
    Folded(End),
    /// The rivers, from this place on among what is done on all of them.
    Rivers(Next),
}

/// A decision of the rivers, whatever the card is.
struct Ahead {
    player: usize,
    features: [u8; FEATURE_COUNT],
    next: Vec<(usize, Next)>,
    meant: Meant,
}

/// What may be done on the rivers.
#[derive(Default)]
struct Later {
    nodes: Vec<Ahead>,
    ends: Vec<End>,
}

impl Tree for Later {
    fn player(&self, node: usize) -> usize {
        self.nodes[node].player
    }

    fn next(&self, node: usize) -> Vec<(usize, Next)> {
        self.nodes[node].next.clone()
    }

    fn end(&self, end: usize) -> Option<[[f64; 3]; 2]> {
        Some(self.ends[end].0)
    }
}

/// All that may happen from the start of a turn.
pub struct Turn {
    spot: Spot<4>,
    /// Those of each of the two.
    sizes: [Sizes; 2],
    pairs: Vec<[Card; 2]>,
    /// By the number of cards on the board: none, three and four.
    hands: [Option<Hands>; 3],
    /// The pairs as they come, for what has nothing to do with who wins.
    all: Order,
    nodes: Vec<Node>,
    ends: Vec<After>,
    later: Later,
    /// For each card that may be the river, the pairs without it from the worst to the best.
    rivers: Vec<Order>,
    /// What the networks do, for each way to play: the earlier decisions of the two with every
    /// hand, and then the nodes. And which of them they are being asked for.
    policies: Vec<Vec<f32>>,
    wanted: Vec<usize>,
    /// What they have been asked for: nothing, what came before the turn, or that and the turn.
    asked: usize,
    /// Those that may be copied.
    people: Vec<Person>,
    /// What the other one really does on the rivers, for whoever measures.
    truth: front::Truth,
}

impl Tree for Turn {
    fn player(&self, node: usize) -> usize {
        self.nodes[node].player
    }

    fn next(&self, node: usize) -> Vec<(usize, Next)> {
        let next = self.nodes[node].next.iter().enumerate();
        next.filter_map(|(action, next)| Some((action, (*next)?)))
            .collect()
    }

    fn end(&self, end: usize) -> Option<[[f64; 3]; 2]> {
        match &self.ends[end] {
            After::Folded(end) => Some(end.0),
            After::Rivers(_) => None,
        }
    }
}

/// How much is raised over a call, in pots after it.
fn part_of_the_pot(seen: &Observation, action: PlayerAction) -> f64 {
    let PlayerAction::RaiseTo(to) = action else {
        return 0.0;
    };
    let call = seen.to_call.min(seen.players[seen.acting_seat].stack);
    to.saturating_sub(seen.current_bet) as f64 / (seen.pot + call) as f64
}

/// A size that is not there is now one of the two next to it and now the other one, so that who
/// has to answer it loses the least. `sizes` go from the smallest one, to check or to call, on.
fn split(sizes: &[(usize, f64)], size: f64) -> Vec<(usize, f64)> {
    let above = sizes.partition_point(|(_, known)| *known < size);
    match (sizes.get(above.wrapping_sub(1)), sizes.get(above)) {
        (Some((low, small)), Some((high, large))) if size < *large => {
            let share = (large - size) * (1.0 + small) / ((large - small) * (1.0 + size));
            vec![(*low, share), (*high, 1.0 - share)]
        }
        (_, Some((high, _))) => vec![(*high, 1.0)],
        (Some((low, _)), None) => vec![(*low, 1.0)],
        (None, None) => Vec::new(),
    }
}

/// `whole` are the actions with their sizes that somebody may think of, and `known` those that are
/// in the tree.
fn meant(whole: &[(usize, f64)], known: &[(usize, f64)]) -> Meant {
    let bets = known.iter().filter(|(action, _)| *action > 0);
    let mut bets: Vec<_> = bets.copied().collect();
    bets.sort_by(|one, other| one.1.total_cmp(&other.1));
    let meant = whole.iter().flat_map(|(action, size)| {
        let there = known.iter().any(|(known, _)| known == action);
        let shares = if there {
            vec![(*action, 1.0)]
        } else {
            split(&bets, *size)
        };
        shares.into_iter().map(|(to, share)| (*action, to, share))
    });
    meant.collect()
}

impl Turn {
    /// `done` is what the first decisions of the turn were: each of those things takes the place
    /// of the nearest one that a network could have done there. Each of the two has its own
    /// `sizes`, and the networks may play in so many `ways`. `strengths` knows the flop and the turn, as
    /// [`every_strength`](poker_policy::strength::every_strength) does.
    pub fn new(
        spot: Spot<4>,
        done: &[PlayerAction],
        sizes: [Sizes; 2],
        ways: usize,
        strengths: impl Fn(&[Card]) -> Vec<Strength>,
    ) -> Result<Self, String> {
        let board = cards_mask(&spot.board);
        let live: Vec<Card> = (0..52)
            .map(Card)
            .filter(|card| board & card_mask(card.index()) == 0)
            .collect();
        let places = (1..LIVE as u8).flat_map(|high| (0..high).map(move |low| [low, high]));
        let places: Vec<([u8; 2], u16)> = places.zip(0..).collect();
        let pairs: Vec<[Card; 2]> = places
            .iter()
            .map(|(cards, _)| cards.map(|card| live[usize::from(card)]))
            .collect();
        let mut hands: [Option<Hands>; 3] = Default::default();
        for shown in [0, 3, 4] {
            if shown == 4 || spot.decisions.iter().any(|past| past.shown == shown) {
                let board = &spot.board[..shown];
                hands[super::street_of(shown)] = Some(Hands::new(&pairs, board, &strengths(board)));
            }
        }
        let rivers = (0..LIVE as u8).map(|river| {
            let with = board | card_mask(live[usize::from(river)].index());
            let places = places.iter().filter(|(cards, _)| !cards.contains(&river));
            let values: Vec<u32> = pairs
                .iter()
                .map(|pair| match cards_mask(pair) & with {
                    0 => evaluate(with | cards_mask(pair)),
                    _ => 0,
                })
                .collect();
            Order::of(places.copied().collect(), |pair| values[usize::from(pair)])
        });
        let mut turn = Self {
            sizes,
            hands,
            rivers: rivers.collect(),
            all: Order::of(places, |_| 0),
            pairs,
            nodes: Vec::new(),
            ends: Vec::new(),
            later: Later::default(),
            policies: Vec::new(),
            wanted: Vec::new(),
            asked: 0,
            people: Vec::new(),
            truth: front::Truth::default(),
            spot,
        };
        let game = turn.spot.game.clone();
        turn.grow(game, done)
            .map_err(|error| format!("the turn does not go on: {error}"))?;
        // Whoever is not asked checks or calls, which is always possible.
        let mut calm = [0.0; ACTION_COUNT];
        calm[CHECK_OR_CALL] = 1.0;
        turn.policies = vec![calm.repeat(turn.rows()); ways];
        Ok(turn)
    }

    /// The same turn when this is what was really done. What the networks have said of the
    /// earlier decisions is kept.
    pub fn again(mut self, done: &[PlayerAction]) -> Result<Self, String> {
        let past = self.past() * ACTION_COUNT;
        self.nodes.clear();
        self.ends.clear();
        self.later = Later::default();
        self.wanted.clear();
        self.asked = self.asked.min(1);
        let game = self.spot.game.clone();
        self.grow(game, done)
            .map_err(|error| format!("the turn does not go on: {error}"))?;
        let mut calm = [0.0; ACTION_COUNT];
        calm[CHECK_OR_CALL] = 1.0;
        let new = calm.repeat(self.nodes.len() * self.hands(4).inputs.len());
        for policy in &mut self.policies {
            policy.truncate(past);
            policy.extend(&new);
        }
        Ok(self)
    }

    /// Adds what may come after `game`, where all of `done` was done.
    fn grow(&mut self, game: Tournament, done: &[PlayerAction]) -> Result<Next, EngineError> {
        let Some(seat) = game.current_actor() else {
            let end = self.spot.end(&game);
            let [won, tied, lost] = end.0[0];
            self.ends.push(if won == tied && tied == lost {
                After::Folded(end)
            } else {
                self.later.ends.push(end);
                After::Rivers(Next::End(self.later.ends.len() - 1))
            });
            return Ok(Next::End(self.ends.len() - 1));
        };
        let seen = game.observation(seat)?;
        if seen.street == Street::River {
            let river = self.grow_river(game, 0)?;
            self.ends.push(After::Rivers(river));
            return Ok(Next::End(self.ends.len() - 1));
        }
        let mut features = [0; FEATURE_COUNT];
        let nothing = [0; STRENGTH_LEN];
        encode_with_strength(&seen, &self.spot.memory, &nothing, &mut features)
            .expect("engine observations are encodable");
        let index = self.nodes.len();
        let player = usize::from(seat == self.spot.seats[1]);
        self.nodes.push(Node {
            player,
            features,
            plays: [None; ACTION_COUNT],
            next: [None; ACTION_COUNT],
            meant: Vec::new(),
        });
        let raises = on_street(&seen, Street::Turn).1;
        let own = self.sizes[player];
        let sizes = match raises {
            0 => own.bets,
            1 => own.raises,
            _ => [false; ACTION_COUNT],
        };
        let real = done.first().copied();
        let nearest = real.and_then(|real| super::nearest(&seen.legal_actions, real));
        // The sizes of the network, and those that are in the tree.
        let (mut whole, mut known) = (Vec::new(), Vec::new());
        for (action, allowed) in sizes.into_iter().enumerate() {
            let Some(legal) = action_at(&seen.legal_actions, action) else {
                continue;
            };
            let size = part_of_the_pot(&seen, legal.action);
            whole.push((action, size));
            let (play, done) = match real {
                Some(real) if nearest == Some(action) => (real, &done[1..]),
                _ => (legal.action, &[][..]),
            };
            let all_in = raises < Limits::OFFICIAL.all_in && size <= own.all_in;
            let allowed = if action == ALL_IN { all_in } else { allowed };
            if action > CHECK_OR_CALL && !allowed && nearest != Some(action) {
                continue;
            }
            known.push((action, size));
            let mut after = game.clone();
            after.apply_action(seat, play)?;
            self.nodes[index].plays[action] = Some(play);
            self.nodes[index].next[action] = Some(self.grow(after, done)?);
        }
        self.nodes[index].meant = meant(&whole, &known);
        Ok(Next::Node(index))
    }

    /// The same on the river, after so many bets and raises.
    fn grow_river(&mut self, game: Tournament, raises: usize) -> Result<Next, EngineError> {
        let Some(seat) = game.current_actor() else {
            self.later.ends.push(self.spot.end(&game));
            return Ok(Next::End(self.later.ends.len() - 1));
        };
        let seen = game.observation(seat)?;
        let mut features = [0; FEATURE_COUNT];
        let nothing = [0; STRENGTH_LEN];
        encode_with_strength(&seen, &self.spot.memory, &nothing, &mut features)
            .expect("engine observations are encodable");
        let index = self.later.nodes.len();
        let player = usize::from(seat == self.spot.seats[1]);
        self.later.nodes.push(Ahead {
            player,
            features,
            next: Vec::new(),
            meant: Vec::new(),
        });
        let everything = action_at(&seen.legal_actions, ALL_IN);
        let everything = everything.map(|legal| part_of_the_pot(&seen, legal.action));
        let sizes = self.sizes[player];
        let too_much = everything.is_some_and(|size| size > sizes.all_in);
        let (mut whole, mut known) = (Vec::new(), Vec::new());
        for action in 0..ACTION_COUNT {
            let chosen = match (raises, action) {
                (_, 0 | CHECK_OR_CALL) => true,
                (0 | 1, ALL_IN) => !too_much,
                (0, _) => sizes.rivers[action],
                (1, POT) => too_much,
                _ => false,
            };
            let Some(legal) = action_at(&seen.legal_actions, action) else {
                continue;
            };
            let size = part_of_the_pot(&seen, legal.action);
            whole.push((action, size));
            if !chosen {
                continue;
            }
            known.push((action, size));
            let mut after = game.clone();
            after.apply_action(seat, legal.action)?;
            let raises = raises + usize::from(action > CHECK_OR_CALL);
            let next = self.grow_river(after, raises)?;
            self.later.nodes[index].next.push((action, next));
        }
        self.later.nodes[index].meant = meant(&whole, &known);
        Ok(Next::Node(index))
    }

    pub fn spot(&self) -> &Spot<4> {
        &self.spot
    }

    /// Decisions of the turn, ways for it to go on into the rivers, and decisions in each of
    /// those.
    pub fn size(&self) -> [usize; 3] {
        let on = |after: &&After| matches!(after, After::Rivers(_));
        let on = self.ends.iter().filter(on).count();
        [self.nodes.len(), on, self.later.nodes.len()]
    }

    /// The cards that may be the river, as they come.
    fn live(&self) -> impl Iterator<Item = Card> {
        let board = cards_mask(&self.spot.board);
        let all = (0..52).map(Card);
        all.filter(move |card| board & card_mask(card.index()) == 0)
    }

    fn hands(&self, shown: usize) -> &Hands {
        self.hands[super::street_of(shown)]
            .as_ref()
            .expect("the streets with decisions are prepared")
    }

    /// How many of the decisions that the networks answer are earlier than the turn.
    fn past(&self) -> usize {
        let shown = self.spot.decisions.iter().map(|past| past.shown);
        shown.map(|shown| self.hands(shown).inputs.len()).sum()
    }

    fn rows(&self) -> usize {
        self.past() + self.nodes.len() * self.hands(4).inputs.len()
    }

    /// Looks for the next decisions that the networks have to answer, and says how many they
    /// are: first those that tell what hands each player may have, then those of the turn of
    /// these players, with the hands that are at least so likely, and then none.
    pub fn ask(&mut self, least: f64, of: [bool; 2]) -> usize {
        let past = self.past();
        self.wanted.clear();
        if self.asked == 0 {
            self.asked = 1;
            self.wanted.extend(0..past);
        }
        if self.asked == 1 && self.wanted.is_empty() {
            self.asked = 2;
            let hands = self.hands(4);
            let width = hands.inputs.len();
            let mut there = [vec![false; width], vec![false; width]];
            for way in 0..self.policies.len() {
                for (there, range) in there.iter_mut().zip(self.ranges(way)) {
                    let mut weights = vec![0.0; width];
                    for (weight, hand) in range.iter().zip(&hands.of_pair) {
                        weights[usize::from(*hand)] += weight;
                    }
                    for (there, weight) in there.iter_mut().zip(weights) {
                        *there |= weight > least;
                    }
                }
            }
            let nodes = self.nodes.iter().enumerate();
            let nodes = nodes.filter(|(_, node)| of[node.player]);
            let rows = nodes.flat_map(|(index, node)| {
                let there = there[node.player].iter().enumerate();
                let there = there.filter(|(_, there)| **there);
                there.map(move |(hand, _)| past + index * width + hand)
            });
            self.wanted = rows.collect();
        }
        self.wanted.len()
    }

    /// Writes the decisions that were asked for, and which of the two takes each one.
    pub fn write_wanted(&self, features: &mut [u8], players: &mut [usize]) {
        assert_eq!(players.len(), self.wanted.len());
        let places = features.chunks_exact_mut(FEATURE_COUNT).zip(players);
        for (row, (features, player)) in self.wanted.iter().zip(places) {
            *player = self.write_row(*row, features);
        }
    }

    fn write_row(&self, row: usize, features: &mut [u8]) -> usize {
        let mut hand = row;
        for past in &self.spot.decisions {
            let hands = self.hands(past.shown);
            if let Some(input) = hands.inputs.get(hand) {
                features.copy_from_slice(&past.features);
                features[CARD_FEATURES].copy_from_slice(input);
                return usize::from(past.seat == self.spot.seats[1]);
            }
            hand -= hands.inputs.len();
        }
        let inputs = &self.hands(4).inputs;
        let node = &self.nodes[hand / inputs.len()];
        features.copy_from_slice(&node.features);
        features[CARD_FEATURES].copy_from_slice(&inputs[hand % inputs.len()]);
        node.player
    }

    /// Takes the answers to those decisions: the probabilities of the ten actions in each one,
    /// all of the first way to play and then all of the next.
    pub fn put(&mut self, answers: &[f32]) -> Result<(), String> {
        let count = self.wanted.len() * ACTION_COUNT;
        if answers.len() != count * self.policies.len() {
            return Err("there is an answer missing".to_owned());
        }
        for row in answers.chunks_exact(ACTION_COUNT) {
            let total: f32 = row.iter().sum();
            if (total - 1.0).abs() > 1e-3 || row.iter().any(|chance| *chance < 0.0) {
                return Err(format!("{row:?} are not probabilities"));
            }
        }
        for (way, policy) in self.policies.iter_mut().enumerate() {
            let answers = answers[way * count..].chunks_exact(ACTION_COUNT);
            for (row, answer) in self.wanted.iter().zip(answers) {
                policy[row * ACTION_COUNT..][..ACTION_COUNT].copy_from_slice(answer);
            }
        }
        Ok(())
    }

    /// How likely each player is to have each pair of cards if it plays as the networks do in one
    /// of the ways. They add up to one, or are all zero for one that never does what it did.
    pub fn ranges(&self, way: usize) -> [Vec<f64>; 2] {
        let policy = &self.policies[way];
        let mut ranges = [vec![1.0; TURN_PAIRS], vec![1.0; TURN_PAIRS]];
        ranges.iter_mut().for_each(|range| {
            scale(range);
        });
        let mut first = 0;
        for past in &self.spot.decisions {
            let hands = self.hands(past.shown);
            let range = &mut ranges[usize::from(past.seat == self.spot.seats[1])];
            for (weight, hand) in range.iter_mut().zip(&hands.of_pair) {
                let row = first + usize::from(*hand);
                *weight *= f64::from(policy[row * ACTION_COUNT + usize::from(past.action)]);
            }
            scale(range);
            first += hands.inputs.len();
        }
        ranges
    }

    /// The hands that `me` has if it plays in the first way, and those that it expects of the
    /// other one: so often those of each way to play, and the rest of the time any two cards.
    pub fn expected(&self, me: usize, mixture: &[f64]) -> Result<[Vec<f64>; 2], String> {
        let rest = 1.0 - mixture.iter().sum::<f64>();
        if mixture.len() > self.policies.len() || rest < -1e-9 {
            return Err("the mixture has more than there is".to_owned());
        }
        let mut ranges = self.ranges(0);
        let mut other = vec![rest.max(0.0) / TURN_PAIRS as f64; TURN_PAIRS];
        for (way, share) in mixture.iter().enumerate() {
            for (total, chance) in other.iter_mut().zip(&self.ranges(way)[1 - me]) {
                *total += share * chance;
            }
        }
        ranges[1 - me] = other;
        Ok(ranges)
    }

    /// Probability of an action of the tree in a node for each pair of cards, in one of the ways
    /// to play.
    fn chances(&self, way: usize, node: usize, action: usize) -> Vec<f64> {
        let hands = self.hands(4);
        let rows = (self.past() + node * hands.inputs.len()) * ACTION_COUNT;
        let rows = &self.policies[way][rows..];
        let meant = self.nodes[node].meant.iter();
        let meant: Vec<_> = meant.filter(|(_, to, _)| *to == action).collect();
        let of_hand = |hand: &u16| {
            let row = &rows[usize::from(*hand) * ACTION_COUNT..];
            let parts = meant
                .iter()
                .map(|(from, _, share)| share * f64::from(row[*from]));
            parts.sum()
        };
        hands.of_pair.iter().map(of_hand).collect()
    }

    /// How each of the two should play the turn when they have these hands. If the plan has them
    /// stay near a network, `me` stays near what it does in the first way to play. Before each
    /// round it asks whether it goes on, and if it does not there is no result.
    pub fn solve(
        &self,
        ranges: &[Vec<f64>; 2],
        me: usize,
        plan: &TurnPlan,
        goes_on: impl FnMut() -> bool,
    ) -> Result<Option<[Solution; 2]>, String> {
        let meeting = Meeting::between(ranges, me);
        self.solve_from(&meeting, me, plan, &[], goes_on)
    }

    /// The same when `me` knows more about who is in front, and has perhaps decided something
    /// already. It did it as `before` says, so there it has nothing more to learn: those are nodes
    /// of this tree, with what it did in each of them with each pair.
    pub fn solve_from(
        &self,
        meeting: &Meeting,
        me: usize,
        plan: &TurnPlan,
        before: &[(usize, Settled)],
        goes_on: impl FnMut() -> bool,
    ) -> Result<Option<[Solution; 2]>, String> {
        let mut work = Work::of(self, meeting, me, [Does::Learns; 2], plan, false)?;
        work.settled = before.to_vec();
        work.settle(me);
        if plan.near > 0.0 {
            let near = plan.near * self.spot.pot();
            let does = |node, action| self.chances(0, node, action);
            work.solver
                .stay_near(&work.shape, &self.all, me, near, does);
        }
        let done = work.play(goes_on);
        let (solver, shape, nodes) = (&work.solver, &work.shape, self.nodes.len());
        let average = |player| solver.average(shape, &self.all, player, nodes);
        Ok(done.then(|| [average(0), average(1)]))
    }

    /// What each of the two gets with these hands when it plays the turn like this and both have
    /// learned the rest.
    pub fn judge(
        &self,
        ranges: &[Vec<f64>; 2],
        plays: [Does<'_>; 2],
        plan: &TurnPlan,
    ) -> Result<Judged, String> {
        let mut work = Work::new(self, ranges, plays, plan, true)?.begins()?;
        work.play(|| true);
        Ok(work.judged())
    }

    /// Where the hand is when all this has been done, and the nodes and the actions that lead
    /// there. `None` if something of it is not in the tree.
    pub(super) fn follow(&self, done: &[PlayerAction]) -> Option<(Next, Vec<(usize, usize)>)> {
        let mut at = Next::Node(0);
        let mut path = Vec::with_capacity(done.len());
        for action in done {
            let Next::Node(node) = at else {
                return None;
            };
            let plays = &self.nodes[node].plays;
            let place = plays.iter().position(|play| *play == Some(*action))?;
            path.push((node, place));
            at = self.nodes[node].next[place]?;
        }
        Some((at, path))
    }

    /// What somebody does in a node if it plays as this solution.
    pub(super) fn settled(&self, solution: &Solution, node: usize) -> Settled {
        std::array::from_fn(|action| {
            let chances = solution.chances(node, action);
            let there = self.nodes[node].next[action].is_some();
            let chances = chances.filter(|_| there)?;
            Some(chances.iter().map(|chance| f64::from(*chance)).collect())
        })
    }

    /// Who decides in a node.
    pub(super) fn player(&self, node: usize) -> usize {
        self.nodes[node].player
    }

    /// How often each of the two does all that is in a path with each two cards, by their
    /// [`place`](super::place).
    pub(super) fn did(
        &self,
        solutions: &[Solution; 2],
        path: &[(usize, usize)],
    ) -> Option<[Vec<f64>; 2]> {
        let mut did = [0, 1].map(|_| vec![0.0; COMBO_COUNT]);
        for pair in &self.pairs {
            did.iter_mut().for_each(|did| did[super::place(pair)] = 1.0);
        }
        for (node, action) in path {
            let player = self.nodes[*node].player;
            let chances = solutions[player].chances(*node, *action)?;
            for (pair, chance) in self.pairs.iter().zip(chances) {
                did[player][super::place(pair)] *= f64::from(*chance);
            }
        }
        Some(did)
    }

    /// What somebody does in a node with two cards.
    pub fn with_cards(
        &self,
        solution: &Solution,
        node: usize,
        hole: CardMask,
    ) -> Result<[f32; ACTION_COUNT], String> {
        let pair = self.pairs.iter().position(|pair| cards_mask(pair) == hole);
        let pair = pair.ok_or_else(|| "those cards are not among the pairs".to_owned())?;
        let mut chances = [0.0; ACTION_COUNT];
        for (action, chance) in chances.iter_mut().enumerate() {
            let known = solution.chances(node, action);
            *chance = known.ok_or_else(|| "that decision is of the other one".to_owned())?[pair];
        }
        let total: f32 = chances.iter().sum();
        Ok(chances.map(|chance| chance / total))
    }
}

/// Some of the ways for the turn to end, which are worked out together on every river.
struct Batch {
    shape: Shape,
    /// The first one of them among all those of the turn.
    first: usize,
}

/// What has been learned about one river.
struct Known {
    solvers: Vec<Solver>,
    /// How many times it has been played.
    times: usize,
    /// What each way to end the turn was worth there to each of the two the last time.
    worth: [Vec<Line<WIDE>>; 2],
}

/// How often somebody does each thing in a node with each pair.
pub type Settled = [Option<Vec<f64>>; ACTION_COUNT];

/// Two players who learn a turn and its rivers.
struct Work<'a> {
    turn: &'a Turn,
    plan: TurnPlan,
    /// What has already been decided in some nodes, and nobody learns there.
    settled: Vec<(usize, Settled)>,
    /// With what hands each of them begins.
    begin: [Line<WIDE>; 2],
    /// Whether each of the two learns the turn.
    learns: [bool; 2],
    /// How often the two meet with those hands.
    met: f64,
    shape: Shape,
    solver: Solver<WIDE>,
    room: Room<WIDE>,
    batches: Vec<Batch>,
    rivers: Vec<Known>,
    /// The sums of what they were worth the last time.
    sums: [Vec<Line<WIDE>>; 2],
    /// For each river of a round, how much more it is worth than the last time.
    news: Vec<Vec<Line<WIDE>>>,
    /// One for each thread.
    rooms: Vec<Room>,
    picks: Picks,
}

/// Which rivers are played in each round.
struct Picks {
    /// The live cards by rank, and then by suit.
    cards: Vec<usize>,
    each: usize,
    random: SplitMix64,
    order: Vec<usize>,
}

impl Picks {
    fn new(turn: &Turn, each: usize) -> Self {
        let live: Vec<Card> = turn.live().collect();
        let mut cards: Vec<usize> = (0..LIVE).collect();
        cards.sort_by_key(|card| (live[*card].rank(), live[*card].index()));
        Self {
            cards,
            each,
            random: SplitMix64(1),
            order: (0..LIVE / each).collect(),
        }
    }

    /// Those of a round, counted from zero.
    fn of(&mut self, round: usize) -> Vec<usize> {
        let count = self.order.len();
        let now = round % count;
        if now == 0 {
            for last in (1..count).rev() {
                self.order.swap(last, self.random.below(last + 1));
            }
        }
        // In each group of cards that are alike it is another one, so that all suits are there.
        let picked = (0..self.each).map(|group| {
            let place = self.order[(now + group) % count];
            self.cards[group * count + place]
        });
        picked.collect()
    }
}

/// What the hands of the turn are among those of a river.
fn gather(from: &Line<WIDE>, order: &Order, to: &mut Line) {
    for (to, (_, pair)) in to.0.iter_mut().zip(&order.sorted) {
        *to = from.0[usize::from(*pair)];
    }
}

/// Adds what the hands of a river are worth there to those of the turn.
fn scatter(from: &Line, order: &Order, to: &mut Line<WIDE>) {
    for (from, (_, pair)) in from.0.iter().zip(&order.sorted) {
        to.0[usize::from(*pair)] += from / RIVERS;
    }
}

impl<'a> Work<'a> {
    /// If it `remembers`, the average of the rivers can be asked for as well.
    fn new(
        turn: &'a Turn,
        ranges: &[Vec<f64>; 2],
        plays: [Does<'_>; 2],
        plan: &TurnPlan,
        remembers: bool,
    ) -> Result<Self, String> {
        if plan.rivers == 0 || !LIVE.is_multiple_of(plan.rivers) {
            return Err("the rivers of a round have to divide all of them".to_owned());
        }
        let shape = Shape::new(turn, &[Next::Node(0)]);
        let tops = shape.outside.iter();
        let tops = tops.map(|outside| match &turn.ends[outside.end] {
            After::Rivers(next) => *next,
            After::Folded(_) => unreachable!("a fold is worth the same on every river"),
        });
        let tops: Vec<Next> = tops.collect();
        let batches: Vec<Batch> = tops
            .chunks(TOGETHER)
            .enumerate()
            .map(|(index, tops)| Batch {
                shape: Shape::new(&turn.later, tops),
                first: index * TOGETHER,
            })
            .collect();
        let nothing = || vec![Line::ZERO; tops.len()];
        let rivers = (0..LIVE).map(|_| Known {
            solvers: batches
                .iter()
                .map(|batch| Solver::new(&batch.shape, remembers))
                .collect(),
            times: 0,
            worth: [nothing(), nothing()],
        });
        let mut solver = Solver::new(&shape, true);
        for (player, does) in plays.iter().enumerate() {
            let read = |chances: Vec<f64>| Line::read(&turn.all, &chances);
            solver.fix(&shape, player, |node, actions| match does {
                Does::Learns => None,
                Does::Network(way) => {
                    let each = actions
                        .iter()
                        .map(|action| turn.chances(*way, node, *action));
                    Some(each.map(read).collect())
                }
                Does::Solved(known) => {
                    let each = actions.iter().map(|action| {
                        let chances = known.chances(node, *action)?.iter();
                        Some(read(chances.map(|chance| f64::from(*chance)).collect()))
                    });
                    each.collect()
                }
            });
        }
        let shapes: Vec<&Shape> = batches.iter().map(|batch| &batch.shape).collect();
        let threads = plan.threads.clamp(1, plan.rivers);
        Ok(Self {
            begin: [0, 1].map(|player| Line::read(&turn.all, &ranges[player])),
            learns: plays.map(|does| matches!(does, Does::Learns)),
            met: turn.all.met(&ranges[0], &ranges[1]),
            room: Room::new(&[&shape]),
            solver,
            rivers: rivers.collect(),
            sums: [nothing(), nothing()],
            news: (0..plan.rivers).map(|_| nothing()).collect(),
            rooms: (0..threads).map(|_| Room::new(&shapes)).collect(),
            batches,
            shape,
            picks: Picks::new(turn, plan.rivers),
            settled: Vec::new(),
            plan: *plan,
            turn,
        })
    }

    /// Only if the two can have got here with those hands.
    fn begins(self) -> Result<Self, String> {
        if self.met > 0.0 {
            Ok(self)
        } else {
            Err("the two players cannot have reached this turn".to_owned())
        }
    }

    /// Has a player do again what it has already done.
    fn settle(&mut self, player: usize) {
        for (place, does) in &self.settled {
            self.solver.fix(&self.shape, player, |node, actions| {
                let each = actions.iter().map(|action| {
                    let chances = does[*action].as_ref().filter(|_| node == *place)?;
                    Some(Line::read(&self.turn.all, chances))
                });
                each.collect()
            });
        }
    }

    /// Lets the two play. Before each round it asks whether it goes on, and says if it did until
    /// the end.
    fn play(&mut self, mut goes_on: impl FnMut() -> bool) -> bool {
        let rounds = self.plan.rounds;
        for round in 1..=rounds {
            if !goes_on() {
                return false;
            }
            let picked = self.picks.of(round - 1);
            let least = LEAST[0] * libm::pow(LEAST[1] / LEAST[0], round as f64 / rounds as f64);
            for river in &picked {
                self.rivers[*river].times += 1;
            }
            for learner in 0..2 {
                self.half(learner, round, &picked, least as f32);
            }
        }
        true
    }

    /// One of the two learns from what the other one does now.
    fn half(&mut self, learner: usize, round: usize, picked: &[usize], least: f32) {
        let other = 1 - learner;
        let order = &self.turn.all;
        // Whoever only does what it does, does nothing else now and then.
        let turn_least = if self.learns[other] { least } else { 0.0 };
        self.room.reach[other] = self.begin[other].clone();
        self.solver.spread(
            &self.shape,
            &mut self.room,
            other,
            turn_least,
            counted(round),
        );
        self.visit(learner, picked, least);
        self.solver
            .finish(order, &self.shape, &mut self.room, learner);
        if self.learns[learner] {
            self.solver
                .learn(order, &self.shape, &mut self.room, learner, round, true);
            self.settle(learner);
        }
    }

    /// Plays some of the rivers and says what the ends of the turn are worth to `learner`.
    fn visit(&mut self, learner: usize, picked: &[usize], least: f32) {
        let (turn, batches, shape) = (self.turn, &self.batches, &self.shape);
        let reach = &self.room.reach;
        let known = self.rivers.iter_mut().zip(&turn.rivers).enumerate();
        let known = known.filter(|(river, _)| picked.contains(river));
        let known = known.map(|(_, known)| known);
        let mut jobs: Vec<_> = known.zip(&mut self.news).collect();
        let play = |((known, order), news): &mut ((&mut Known, &Order), &mut Vec<Line<WIDE>>),
                    room: &mut Room| {
            for (batch, solver) in batches.iter().zip(&mut known.solvers) {
                let tops = &shape.outside[batch.first..][..batch.shape.tops.len()];
                for (top, outside) in tops.iter().enumerate() {
                    let from = &reach[outside.above[1 - learner]];
                    gather(from, order, &mut room.reach[2 * top + 1 - learner]);
                }
                let (shape, times) = (&batch.shape, known.times);
                solver.spread(shape, room, 1 - learner, least, counted(times));
                solver.finish(order, shape, room, learner);
                solver.learn(order, shape, room, learner, times, false);
                for (top, value) in shape.tops.iter().enumerate() {
                    let place = batch.first + top;
                    let last = &mut known.worth[learner][place];
                    let mut now = Line::ZERO;
                    scatter(&room.values[*value], order, &mut now);
                    let more = news[place].0.iter_mut().zip(&now.0).zip(&last.0);
                    for ((more, now), last) in more {
                        *more = now - last;
                    }
                    *last = now;
                }
            }
        };
        let each = jobs.len().div_ceil(self.rooms.len());
        if let [room] = &mut self.rooms[..] {
            jobs.iter_mut().for_each(|job| play(job, room));
        } else {
            std::thread::scope(|scope| {
                for (jobs, room) in jobs.chunks_mut(each).zip(&mut self.rooms) {
                    let play = &play;
                    scope.spawn(move || jobs.iter_mut().for_each(|job| play(job, room)));
                }
            });
        }
        // Those that were played stand for the ones that were not.
        let times = (LIVE / picked.len()) as f32;
        for (place, outside) in self.shape.outside.iter().enumerate() {
            let mut more = Line::<WIDE>::ZERO;
            for news in &self.news {
                for (more, new) in more.0.iter_mut().zip(&news[place].0) {
                    *more += new;
                }
            }
            let sum = &mut self.sums[learner][place];
            let worth = &mut self.room.values[outside.value];
            for ((worth, sum), more) in worth.0.iter_mut().zip(&mut sum.0).zip(&more.0) {
                *worth = *sum + times * more;
                *sum += more;
            }
        }
    }

    /// What the two get with the average of all that they have done. It has to remember, and it
    /// does not learn any more after this.
    fn judged(&mut self) -> Judged {
        self.stop();
        let [worth, best] = [false, true].map(|best| [0, 1].map(|me| self.whole(me, best)));
        Judged { worth, best }
    }

    /// From now on the two do what they have done on average.
    fn stop(&mut self) {
        self.solver.settle(&self.shape);
        for known in &mut self.rivers {
            for (batch, solver) in self.batches.iter().zip(&mut known.solvers) {
                solver.settle(&batch.shape);
            }
        }
    }

    /// What `me` gets if it does what it does now or the best that there is, on all the rivers.
    fn whole(&mut self, me: usize, best: bool) -> f64 {
        let turn = self.turn;
        self.room.reach[1 - me] = self.begin[1 - me].clone();
        self.solver
            .spread(&self.shape, &mut self.room, 1 - me, 0.0, 0.0);
        self.solver
            .finish(&turn.all, &self.shape, &mut self.room, me);
        for outside in &self.shape.outside {
            self.room.values[outside.value] = Line::ZERO;
        }
        let room = &mut self.rooms[0];
        for (known, order) in self.rivers.iter_mut().zip(&turn.rivers) {
            for (batch, solver) in self.batches.iter().zip(&mut known.solvers) {
                let shape = &batch.shape;
                let tops = &self.shape.outside[batch.first..][..shape.tops.len()];
                for (top, outside) in tops.iter().enumerate() {
                    let from = &self.room.reach[outside.above[1 - me]];
                    gather(from, order, &mut room.reach[2 * top + 1 - me]);
                }
                solver.spread(shape, room, 1 - me, 0.0, 0.0);
                solver.finish(order, shape, room, me);
                solver.judge(shape, room, me, best);
                for (outside, value) in tops.iter().zip(&shape.tops) {
                    let total = &mut self.room.values[outside.value];
                    scatter(&room.values[*value], order, total);
                }
            }
        }
        let best = best && self.learns[me];
        self.solver.judge(&self.shape, &mut self.room, me, best);
        let own = self.begin[me].0.iter().zip(&self.room.values[0].0);
        own.map(|(own, worth)| f64::from(*own) * f64::from(*worth))
            .sum::<f64>()
            / self.met
    }
}

#[cfg(test)]
mod tests {
    use super::super::tests::{calm_until, heads_up_to, only, played_to, quick, whims};
    use super::*;
    use poker_policy::features::encode;
    use poker_policy::icm::settled_equities;

    fn these(actions: &[usize]) -> [bool; ACTION_COUNT] {
        std::array::from_fn(|action| actions.contains(&action))
    }

    pub(super) fn sizes(bets: &[usize], raises: &[usize], rivers: &[usize]) -> Sizes {
        let [bets, raises, rivers] = [bets, raises, rivers].map(these);
        Sizes {
            bets,
            raises,
            rivers,
            all_in: 4.0,
        }
    }

    pub(super) fn plan(rounds: usize, rivers: usize, threads: usize) -> TurnPlan {
        TurnPlan {
            rounds,
            rivers,
            near: 0.0,
            threads,
        }
    }

    /// Two players who only called until the turn, and what they may do there.
    pub(super) fn heads_up(pot: u64, behind: u64, sizes: Sizes, ways: usize) -> Turn {
        let spot = heads_up_to(calm_until(4, 5, 0, pot, behind), pot);
        Turn::new(spot, &[], [sizes; 2], ways, quick).unwrap()
    }

    /// So many pairs of cards for each of the two, each one as often as it comes out.
    pub(super) fn some_hands(random: &mut SplitMix64, count: usize) -> [Vec<f64>; 2] {
        [0, 1].map(|_| {
            let mut range = vec![0.0; TURN_PAIRS];
            for _ in 0..count {
                range[random.below(TURN_PAIRS)] = f64::from(random.unit()) + 0.1;
            }
            scale(&mut range);
            range
        })
    }

    fn any_two() -> [Vec<f64>; 2] {
        [0, 1].map(|_| vec![1.0 / TURN_PAIRS as f64; TURN_PAIRS])
    }

    /// Answers all that it asks as a network would, and tells how many decisions they were.
    pub(super) fn play(turn: &mut Turn, choose: impl Fn(&[u8]) -> [f32; ACTION_COUNT]) -> usize {
        let mut asked = 0;
        loop {
            let count = turn.ask(0.0, [true; 2]);
            if count == 0 {
                return asked;
            }
            asked += count;
            let mut features = vec![0; count * FEATURE_COUNT];
            turn.write_wanted(&mut features, &mut vec![0; count]);
            let rows = features.chunks_exact(FEATURE_COUNT);
            let answers: Vec<f32> = rows.flat_map(&choose).collect();
            turn.put(&answers).unwrap();
        }
    }

    /// Plays a hand to the end as the tree says, and checks that each decision of the turn has
    /// the inputs that its player sees. Then come the values and, if there was a decision on the
    /// river, its board.
    fn follow<'a>(
        turn: &'a Turn,
        game: &mut Tournament,
        random: &mut SplitMix64,
    ) -> (&'a End, Option<CardMask>) {
        let mut at = Next::Node(0);
        let mut later = loop {
            let index = match at {
                Next::Node(index) => index,
                Next::End(index) => match &turn.ends[index] {
                    After::Folded(end) => return (end, None),
                    After::Rivers(next) => break *next,
                },
            };
            let (node, seat) = (&turn.nodes[index], game.current_actor().unwrap());
            assert_eq!(seat, turn.spot.seats[node.player]);
            let observation = game.observation(seat).unwrap();
            let mut seen = [0; FEATURE_COUNT];
            encode(&observation, &turn.spot.memory, &mut seen).unwrap();
            let hole = cards_mask(&observation.hero_hole_cards);
            let pair = turn.pairs.iter().position(|pair| cards_mask(pair) == hole);
            let hands = turn.hands(4);
            let row = index * hands.inputs.len() + usize::from(hands.of_pair[pair.unwrap()]);
            let mut features = [0; FEATURE_COUNT];
            let player = turn.write_row(turn.past() + row, &mut features);
            assert_eq!(player, node.player);
            // How strong the cards are is not asked in these tests.
            features[CARD_FEATURES].copy_from_slice(&seen[CARD_FEATURES]);
            assert_eq!(features, seen);
            let next = turn.next(index);
            let (action, next) = next[random.below(next.len())];
            game.apply_action(seat, node.plays[action].unwrap())
                .unwrap();
            at = next;
        };
        let mut board = None;
        loop {
            let index = match later {
                Next::Node(index) => index,
                Next::End(index) => return (&turn.later.ends[index], board),
            };
            let node = &turn.later.nodes[index];
            let seat = game.current_actor().unwrap();
            assert_eq!(seat, turn.spot.seats[node.player]);
            let observation = game.observation(seat).unwrap();
            assert_eq!(observation.street, Street::River);
            board = Some(cards_mask(&observation.board));
            let mut seen = [0; FEATURE_COUNT];
            encode(&observation, &turn.spot.memory, &mut seen).unwrap();
            let [river, hole] =
                [&observation.board[4..], &observation.hero_hole_cards].map(cards_mask);
            let river = turn
                .live()
                .position(|card| card_mask(card.index()) == river);
            let (river, mut features) = (river.unwrap(), node.features);
            let pairs = turn.rivers[river].sorted.iter();
            let mut pairs = pairs.map(|(_, pair)| cards_mask(&turn.pairs[usize::from(*pair)]));
            let hands = turn.shown(river);
            let hand = hands.of_pair[pairs.position(|pair| pair == hole).unwrap()];
            features[CARD_FEATURES].copy_from_slice(&hands.inputs[usize::from(hand)]);
            assert_eq!(seen, features);
            let (action, next) = node.next[random.below(node.next.len())];
            let play = action_at(&observation.legal_actions, action).unwrap();
            game.apply_action(seat, play.action).unwrap();
            later = next;
        }
    }

    #[test]
    fn the_tree_is_what_the_engine_does_with_the_real_cards() {
        let mut random = SplitMix64(12);
        let (mut folded, mut early, mut late, mut odd) = (0, 0, 0, 0);
        let sizes = sizes(&[3, 5, 7], &[2, 5], &[5]);
        for found in [&[1_500; 6][..], &[300, 900, 4_000, 150, 2_500], &[800, 700]]
            .into_iter()
            .flat_map(|stacks| played_to::<4>(stacks, 20, 60))
        {
            // The first bet of the turn may have been of any size.
            let start = &found.spot.start;
            let done = start.minimum_raise_to.map(|least| {
                let more = start.maximum_raise_to - least;
                PlayerAction::RaiseTo(least + random.below(more as usize + 1) as u64)
            });
            let done: Vec<PlayerAction> = done.into_iter().collect();
            let turn = Turn::new(found.spot, &done, [sizes; 2], 0, quick).unwrap();
            assert!(
                turn.nodes[0]
                    .plays
                    .iter()
                    .flatten()
                    .any(|play| Some(play) == done.first())
                    || done.is_empty()
            );
            let spot = &turn.spot;
            let holes = spot.seats.map(|seat| {
                let hole = found.game.own_cards(seat).unwrap();
                cards_mask(&hole)
            });
            for _ in 0..6 {
                let mut game = found.game.clone();
                let (end, board) = follow(&turn, &mut game, &mut random);
                assert!(game.current_actor().is_none());
                let betting = game.completed_betting().unwrap();
                let settled: Vec<u64> = game.players.iter().map(|player| player.stack).collect();
                let payouts: Vec<f64> = spot
                    .start
                    .payouts
                    .iter()
                    .map(|prize| *prize as f64)
                    .collect();
                let button = spot.start.button;
                let after = settled_equities(&betting.starting_stacks, &settled, button, &payouts);
                let gains = spot
                    .seats
                    .map(|seat| (after[seat] - spot.before[seat]) / spot.unit[seat]);
                let same = |outcome: usize| {
                    let known = [end.0[0][outcome], end.0[1][2 - outcome]];
                    known
                        .iter()
                        .zip(gains)
                        .all(|(known, gain)| (known - gain).abs() < 1e-9)
                };
                let nobody_shows = end.0[0][0] == end.0[0][1] && end.0[0][1] == end.0[0][2];
                match board {
                    _ if nobody_shows => {
                        folded += 1;
                        assert!(same(0));
                    }
                    Some(board) => {
                        late += 1;
                        let [mine, theirs] = holes.map(|hole| evaluate(board | hole));
                        let outcome = usize::from(mine <= theirs) + usize::from(mine < theirs);
                        assert!(same(outcome), "{gains:?} {:?}", end.0);
                    }
                    // The river came when nobody could bet any more.
                    None => {
                        early += 1;
                        assert!((0..3).any(same), "{gains:?} {:?}", end.0);
                    }
                }
                odd += u32::from(
                    betting
                        .actions
                        .iter()
                        .any(|past| Some(&past.action) == done.first()),
                );
            }
        }
        let seen = [folded, early, late, odd];
        assert!(seen.iter().all(|count| *count > 50), "{seen:?}");
    }

    #[test]
    fn the_hands_of_the_two_are_those_that_play_like_this() {
        for found in played_to::<4>(&[1_500; 6], 70, 6) {
            let sizes = [sizes(&[], &[], &[]); 2];
            let mut turn = Turn::new(found.spot, &[], sizes, 1, quick).unwrap();
            play(&mut turn, whims);
            let ranges = turn.ranges(0);
            for (player, range) in ranges.iter().enumerate() {
                let mut chances = vec![1.0; TURN_PAIRS];
                let mut features = [0; FEATURE_COUNT];
                let mut first = 0;
                for past in &turn.spot.decisions {
                    let hands = turn.hands(past.shown);
                    if past.seat == turn.spot.seats[player] {
                        for (chance, hand) in chances.iter_mut().zip(&hands.of_pair) {
                            turn.write_row(first + usize::from(*hand), &mut features);
                            *chance *= f64::from(whims(&features)[usize::from(past.action)]);
                        }
                    }
                    first += hands.inputs.len();
                }
                let total: f64 = chances.iter().sum();
                for (chance, found) in chances.iter().zip(range) {
                    assert!((chance / total - found).abs() < 1e-6);
                }
            }
            let expected = turn.expected(0, &[0.7]).unwrap();
            assert_eq!(expected[0], ranges[0]);
            for (chance, own) in expected[1].iter().zip(&ranges[1]) {
                assert!((chance - 0.7 * own - 0.3 / TURN_PAIRS as f64).abs() < 1e-12);
            }
            assert!(turn.expected(0, &[1.1]).is_err() && turn.expected(0, &[0.5; 2]).is_err());
        }
    }

    /// What a pair wins from another one if nobody bets any more: on average over the rivers
    /// that may come, and not at all if they share a card.
    fn all_the_way(turn: &Turn, values: [f64; 3], pair: usize, other: usize) -> Option<f64> {
        let [mine, theirs] = [pair, other].map(|pair| cards_mask(&turn.pairs[pair]));
        let board = cards_mask(&turn.spot.board);
        let seen = board | mine | theirs;
        let rivers = (0..52).map(|card| card_mask(Card(card).index()));
        let rivers = rivers.filter(|card| seen & card == 0).map(|card| {
            let [mine, theirs] = [mine, theirs].map(|hole| evaluate(board | card | hole));
            values[usize::from(mine <= theirs) + usize::from(mine < theirs)]
        });
        (mine & theirs == 0).then(|| rivers.sum::<f64>() / f64::from(RIVERS))
    }

    #[test]
    fn a_call_of_all_the_chips_is_worth_what_all_the_rivers_say() {
        let mut turn = heads_up(400, 300, sizes(&[], &[], &[]), 1);
        // The first one goes all in, and the other one calls.
        play(&mut turn, |row| {
            only(if row[FEATURE_COUNT - 1] != 0 {
                ALL_IN
            } else {
                CHECK_OR_CALL
            })
        });
        let end = turn.ends.iter().find_map(|after| match after {
            After::Rivers(Next::End(end)) => Some(turn.later.ends[*end].0),
            _ => None,
        });
        let end = end.unwrap();
        let mut random = SplitMix64(4);
        for _ in 0..4 {
            let ranges = some_hands(&mut random, 12);
            let (mut worth, mut met) = ([0.0; 2], 0.0);
            for (pair, mine) in ranges[0].iter().enumerate().filter(|(_, own)| **own > 0.0) {
                for (other, theirs) in ranges[1].iter().enumerate().filter(|(_, own)| **own > 0.0) {
                    let values = [
                        all_the_way(&turn, end[0], pair, other),
                        all_the_way(&turn, end[1], other, pair),
                    ];
                    if let [Some(one), Some(two)] = values {
                        worth[0] += mine * theirs * one;
                        worth[1] += mine * theirs * two;
                        met += mine * theirs;
                    }
                }
            }
            let does = [Does::Network(0); 2];
            for (rounds, rivers, threads) in [(1, 48, 1), (4, 12, 1), (6, 8, 3)] {
                let judged = turn
                    .judge(&ranges, does, &plan(rounds, rivers, threads))
                    .unwrap();
                for (found, worth) in judged.worth.iter().zip(worth) {
                    assert!(
                        (found - worth / met).abs() < 1e-4,
                        "{found} {}",
                        worth / met
                    );
                }
            }
        }
    }

    /// What somebody gets from a place on, if it is known how likely each thing is in each node
    /// and what each end is worth.
    fn by_hand(
        tree: &impl Tree,
        next: Next,
        chances: &impl Fn(usize) -> Vec<f64>,
        ends: &impl Fn(usize) -> f64,
    ) -> f64 {
        let node = match next {
            Next::End(end) => return ends(end),
            Next::Node(node) => node,
        };
        let plays = tree.next(node).into_iter().zip(chances(node));
        plays
            .map(|((_, next), chance)| chance * by_hand(tree, next, chances, ends))
            .sum()
    }

    #[test]
    fn what_the_two_get_is_what_each_hand_gets_from_each_other() {
        let turn = heads_up(300, 500, sizes(&[5], &[], &[5]), 0);
        let mut random = SplitMix64(9);
        let ranges = some_hands(&mut random, 5);
        let learn = [Does::Learns; 2];
        let mut work = Work::new(&turn, &ranges, learn, &plan(5, 48, 2), true).unwrap();
        assert!(work.play(|| true));
        let judged = work.judged();
        // What a player gets from an end of the turn when the two have these pairs.
        let of_an_end = |end: usize, pairs: [usize; 2], me: usize| {
            let next = match &turn.ends[end] {
                After::Folded(end) => return end.0[me][0],
                After::Rivers(next) => *next,
            };
            let place = work.shape.outside.iter().position(|one| one.end == end);
            let batch = place.unwrap() / TOGETHER;
            let rivers = work.rivers.iter().zip(&turn.rivers);
            let each = rivers.filter_map(|(known, order)| {
                let place = |pair: usize| {
                    let mut sorted = order.sorted.iter();
                    sorted.position(|(_, own)| usize::from(*own) == pair)
                };
                let places = [place(pairs[0])?, place(pairs[1])?];
                let rank = |place: usize| order.groups.partition_point(|end| *end <= place);
                let [own, other] = [rank(places[me]), rank(places[1 - me])];
                let outcome = usize::from(own <= other) + usize::from(own < other);
                let shape = &work.batches[batch].shape;
                let chances = |node: usize| {
                    let place = places[turn.later.player(node)];
                    known.solvers[batch].now(shape, node, place)
                };
                let ends = |end: usize| turn.later.ends[end].0[me][outcome];
                Some(by_hand(&turn.later, next, &chances, &ends))
            });
            each.sum::<f64>() / f64::from(RIVERS)
        };
        let (mut worth, mut met) = ([0.0; 2], 0.0);
        for (one, first) in ranges[0].iter().enumerate() {
            for (two, second) in ranges[1].iter().enumerate() {
                let often = first * second;
                let [mine, theirs] = [one, two].map(|pair| cards_mask(&turn.pairs[pair]));
                if often == 0.0 || mine & theirs != 0 {
                    continue;
                }
                met += often;
                let pairs = [one, two];
                let chances = |node: usize| {
                    let pair = pairs[turn.player(node)];
                    work.solver.now(&work.shape, node, pair)
                };
                for (me, worth) in worth.iter_mut().enumerate() {
                    let ends = |end: usize| of_an_end(end, pairs, me);
                    *worth += often * by_hand(&turn, Next::Node(0), &chances, &ends);
                }
            }
        }
        let Judged { worth: found, best } = judged;
        for ((found, best), worth) in found.iter().zip(best).zip(worth) {
            assert!(
                (found - worth / met).abs() < 1e-4,
                "{found} {}",
                worth / met
            );
            assert!(best >= found - 1e-6);
        }
    }

    #[test]
    fn the_two_learn_to_play_well() {
        for (pot, behind, limit) in [(300, 900, 0.012), (900, 600, 0.004)] {
            let turn = heads_up(pot, behind, sizes(&[5], &[], &[5]), 0);
            let learn = |rounds: usize, rivers: usize, threads: usize| {
                let plan = plan(rounds, rivers, threads);
                turn.judge(&any_two(), [Does::Learns; 2], &plan).unwrap()
            };
            let all = learn(60, 48, 2);
            for me in 0..2 {
                let missing = (all.best[me] - all.worth[me]) / turn.spot.pot();
                assert!((-1e-4..limit).contains(&missing), "{pot}: {missing}");
            }
            // What one wins the other one loses, and the pot was from before.
            let total: f64 = all.worth.iter().sum();
            assert!(total.abs() < 1e-3, "{total}");
            // It does not matter how many threads there are, and hardly how many rivers.
            assert_eq!(learn(60, 48, 1), all);
            let some = learn(240, 12, 2);
            for (some, all) in some.worth.iter().zip(all.worth) {
                assert!((some - all).abs() < 0.01 * turn.spot.pot(), "{some} {all}");
            }
        }
    }

    #[test]
    fn who_cannot_learn_the_turn_loses_and_the_other_one_wins() {
        let mut turn = heads_up(300, 900, sizes(&[5], &[], &[5]), 1);
        play(&mut turn, whims);
        let plan = plan(40, 48, 2);
        let ranges = any_two();
        let both = turn.judge(&ranges, [Does::Learns; 2], &plan).unwrap();
        let whimsical = [Does::Network(0), Does::Learns];
        let judged = turn.judge(&ranges, whimsical, &plan).unwrap();
        let margin = 0.01 * turn.spot.pot();
        assert!(
            judged.best[1] > both.best[1] + margin,
            "{judged:?} {both:?}"
        );
        assert!(
            judged.worth[0] < both.worth[0] - margin,
            "{judged:?} {both:?}"
        );
        // It has learned the rivers, and that is all that it can do.
        let missing = judged.best[0] - judged.worth[0];
        assert!(missing > -1e-6 && missing < margin, "{judged:?}");
        // Whoever plays as it was worked out loses no more than who learns.
        let solved = turn.solve(&ranges, 0, &plan, || true).unwrap().unwrap();
        for me in 0..2 {
            let mut does = [Does::Learns; 2];
            does[me] = Does::Solved(&solved[me]);
            let judged = turn.judge(&ranges, does, &plan).unwrap();
            assert!(
                judged.best[1 - me] < both.best[1 - me] + margin,
                "{judged:?} {both:?}"
            );
        }
        // Somebody may have to stop.
        let mut left = 3;
        let stopped = turn.solve(&ranges, 0, &plan, || {
            left -= 1;
            left > 0
        });
        assert!(stopped.unwrap().is_none());
    }

    #[test]
    fn when_it_costs_a_lot_each_hand_does_what_the_network_does_most() {
        let mut turn = heads_up(300, 900, sizes(&[5], &[], &[5]), 1);
        play(&mut turn, whims);
        let plan = TurnPlan {
            near: 50.0,
            ..plan(30, 48, 2)
        };
        let solved = turn.solve(&any_two(), 0, &plan, || true).unwrap().unwrap();
        // Where what comes after costs nothing.
        let last = (0..turn.nodes.len()).filter(|node| {
            let ends = turn.next(*node);
            let ends = ends.iter().all(|(_, next)| matches!(next, Next::End(_)));
            ends && turn.player(*node) == 0
        });
        let mut checked = 0;
        for node in last {
            for pair in (0..TURN_PAIRS).step_by(37) {
                let hole = cards_mask(&turn.pairs[pair]);
                let does = turn.with_cards(&solved[0], node, hole).unwrap();
                let network = [0, CHECK_OR_CALL].map(|action| turn.chances(0, node, action)[pair]);
                if (network[0] - network[1]).abs() > 0.1 {
                    let most = usize::from(network[1] > network[0]);
                    assert!(does[most] > 0.95, "{does:?} {network:?}");
                    checked += 1;
                }
            }
        }
        assert!(checked > 40, "{checked}");
    }

    #[test]
    fn a_size_that_is_not_there_is_shared_between_the_two_next_to_it() {
        let sizes = [(1, 0.0), (3, 0.33), (5, 0.75), (9, 4.0)];
        let sum = |shares: &[(usize, f64)]| shares.iter().map(|(_, share)| share).sum::<f64>();
        for (size, low, high) in [(0.1, 1, 3), (0.5, 3, 5), (1.0, 5, 9), (3.9, 5, 9)] {
            let shares = split(&sizes, size);
            assert_eq!([shares[0].0, shares[1].0], [low, high]);
            assert!((sum(&shares) - 1.0).abs() < 1e-12);
        }
        // The nearer it is, the more often it counts as that one.
        let shares = [0.4, 0.5, 0.7].map(|size| split(&sizes, size)[0].1);
        assert!(shares[0] > shares[1] && shares[1] > shares[2]);
        assert_eq!(split(&sizes, 5.0), [(9, 1.0)]);
        assert_eq!(split(&sizes[1..], 0.1), [(3, 1.0)]);
        assert_eq!(split(&[], 0.1), []);
    }

    #[test]
    fn the_rivers_of_each_round_are_of_all_kinds_and_none_is_forgotten() {
        let turn = heads_up(300, 900, sizes(&[], &[], &[]), 0);
        for each in [6, 12, 16, 48] {
            let mut picks = Picks::new(&turn, each);
            for time in 0..5 {
                let mut times = [0; LIVE];
                for round in 0..LIVE / each {
                    let picked = picks.of(time * (LIVE / each) + round);
                    assert_eq!(picked.len(), each);
                    picked.iter().for_each(|river| times[*river] += 1);
                }
                assert_eq!(times, [1; LIVE]);
            }
        }
        let wrong = Work::new(&turn, &any_two(), [Does::Learns; 2], &plan(1, 10, 1), false);
        assert!(wrong.is_err());
    }
}
