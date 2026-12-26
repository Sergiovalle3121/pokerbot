//! What the best answer to a player wins on the river, worked out exactly.
//!
//! A rival trained against a bot shows how much can be won from it, but it takes most of
//! an hour and brings the luck of its own training. On the river there is no luck left:
//! with two players and no card to come, the network can be asked what it does with each of
//! the hands it may have, and the best answer to all of that is a sum.
//!
//! A [`Spot`] is the start of such a river as anybody at the table sees it. A [`River`] is all
//! that may happen from there. It says which decisions a network has to answer, and with the
//! answers it tells what each of the two players would win by playing the best way it can,
//! instead of as it does, while the other one stays as it is.
//!
//! The one who deviates knows what a player at the table would: its own two cards and how
//! the other one plays. It does not know what the folded hands were, although they do say
//! which hands are possible, so its play is chosen without them and valued with them.
//!
//! A [`Solution`] is another way to play the river, worked out for one of the two instead of
//! answered by a network. It is measured just like a network.

mod changes;
mod company;
pub mod manifest;
mod people;
mod play;
mod solve;
mod spot;
mod table;
mod turn;

pub use changes::{Changes, DEEDS};
pub use company::{habits, Company, Done, Usual, HABITS};
pub use people::{Drawn, Look, Person};
pub use play::{
    Help, Player, Rivers, Why, COPYING_PLAN_VERSION, READING_PLAN_VERSION, RIVER_PLAN_VERSION,
};
pub use solve::{Plan, Solution};
pub use spot::{duel, Decision, Spot};
pub use table::{Bet, CELLS, GRADES};
pub use turn::{Does, Judged, Sizes, Turn, TurnPlan, TURN_PAIRS};

use poker_engine::{Card, EngineError, Observation, PlayerAction, Street, Tournament};
use poker_policy::eval::{card_mask, cards_mask, category, evaluate, CardMask};
use poker_policy::features::{
    action_at, encode_cards, encode_with_strength, winnable_pot, ACTION_COUNT, CARD_FEATURES,
    CHECK_OR_CALL, FEATURE_COUNT,
};
use poker_policy::strength::{combo_index, every_strength, Strength, STRENGTH_LEN};
use spot::nearest;
use std::borrow::Cow;
use std::collections::HashMap;

/// Cards that are not on the board, and the pairs a player may have among them.
const LIVE: usize = 47;
pub const PAIRS: usize = LIVE * (LIVE - 1) / 2;
const CARD_INPUTS: usize = CARD_FEATURES.end - CARD_FEATURES.start;
const ALL_IN: usize = ACTION_COUNT - 1;
/// Two plays that differ by less than this, in big blinds, are worth the same.
const SAME: f64 = 1e-10;

/// How a decision of the river comes about.
pub const LINES: [&str; 9] = [
    "speaks first",
    "after a check",
    "bet up to 0.42 pots",
    "bet of 0.42 to 0.62",
    "bet of 0.62 to 0.95",
    "bet of 0.95 to 1.25",
    "bet of 1.25 to 2.1",
    "bet over 2.1 pots",
    "after a raise",
];
const BET_SIZES: [f64; 5] = [0.42, 0.62, 0.95, 1.25, 2.1];
/// Kinds of made hand, from a high card to a straight flush.
pub const MADE: usize = 9;

/// What the one who deviates may do. The other one keeps every play of its network: with
/// one less it would be somebody else.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Limits {
    /// All the sizes, while the round has fewer bets and raises than this.
    pub sizes: usize,
    /// Then only to go all in, while it has fewer than this. Then, to fold or call.
    pub all_in: usize,
}

impl Limits {
    pub const OFFICIAL: Self = Self {
        sizes: 2,
        all_in: 3,
    };

    fn allow(self, raises: usize, action: usize) -> bool {
        action <= CHECK_OR_CALL || raises < self.sizes || (raises < self.all_in && action == ALL_IN)
    }
}

#[derive(Clone, Copy, Debug)]
enum Next {
    Node(usize),
    End(usize),
}

/// A decision of one of the two players.
struct Node {
    /// 0 for the one who spoke first on the river.
    player: usize,
    /// The last decision of this player on the river, and what it did there.
    earlier: Option<(usize, usize)>,
    /// How many of its decisions on the river there are up to this one.
    level: usize,
    /// Bets and raises since the river of this tree begins.
    raises: usize,
    line: usize,
    /// The bet or raise that it answers, in the pots that were there before it.
    size: f64,
    /// The inputs of the network, with those of the cards still to be written.
    features: [u8; FEATURE_COUNT],
    /// What each action is here, and what comes after it.
    plays: [Option<PlayerAction>; ACTION_COUNT],
    next: [Option<Next>; ACTION_COUNT],
}

/// What each of the two gets if it wins, ties or loses, in its own big blinds. All three
/// are the same after a fold.
struct End([[f64; 3]; 2]);

/// The pairs of cards as a network tells them apart on one street. Those that only differ
/// in suits that do not matter there have the same inputs, and need a single answer.
struct Hands {
    inputs: Vec<[u8; CARD_INPUTS]>,
    of_pair: Vec<u16>,
}

impl Hands {
    /// `strengths` are those of [`every_strength`] on that board.
    fn new(pairs: &[[Card; 2]], board: &[Card], strengths: &[Strength]) -> Self {
        let mut known = HashMap::new();
        let mut inputs = Vec::new();
        let of_pair = pairs
            .iter()
            .map(|pair| {
                let mut input = [0; CARD_INPUTS];
                encode_cards(*pair, board, &strengths[place(pair)], &mut input);
                *known.entry(input).or_insert_with(|| {
                    inputs.push(input);
                    (inputs.len() - 1) as u16
                })
            })
            .collect();
        Self { inputs, of_pair }
    }
}

/// Where the strength of a pair is among those of [`every_strength`].
fn place(pair: &[Card; 2]) -> usize {
    combo_index(pair[0].index(), pair[1].index())
}

/// Everything that may happen on the river from a [`Spot`].
pub struct River {
    spot: Spot,
    /// The cards of those who folded, if whoever measures this knows them.
    folded: CardMask,
    limits: Limits,
    /// Whether each of the two is asked for its best answer.
    roles: [bool; 2],
    pairs: Vec<[Card; 2]>,
    /// By the number of cards on the board: none, three, four and five.
    hands: [Option<Hands>; 4],
    order: Order,
    made: Vec<u8>,
    /// Which tenth of all the hands each pair is in, by how many of them it beats.
    grades: Vec<u8>,
    nodes: Vec<Node>,
    ends: Vec<End>,
    /// What the networks do, for each way to play that is compared: the probability of each
    /// action in each decision. The rows are the earlier decisions of the two, with every
    /// hand that they might have, and then those of the nodes.
    policies: Vec<Vec<f32>>,
    /// Others who play in it, as rules. They come after the networks among the ways to play, and
    /// nobody has to ask them: what they do is looked up when it matters.
    people: Vec<Person>,
    /// How likely each of the two is to have each pair of cards before the first of the earlier
    /// decisions, if that is known. It does not have to add up to one.
    began: Option<[Vec<f64>; 2]>,
    /// How often each of the two did all that it did on the turn with each pair, if it plays as
    /// the networks but that turn was worked out. Then the networks do not have to say it.
    turned: Option<[Vec<f64>; 2]>,
    /// What has been worked out for one of the two, to play it instead of its network.
    solutions: Vec<Solution>,
    /// The level of the decisions that are being asked for, and which ones they are.
    level: usize,
    wanted: Vec<usize>,
}

fn street_of(shown: usize) -> usize {
    shown.saturating_sub(2)
}

/// What has been done on a street until now, and how much of that is to bet or to raise.
fn on_street(seen: &Observation, street: Street) -> (usize, usize) {
    let done = seen.action_history.iter();
    let done = done.filter(|past| past.street == street);
    let raises = done.clone();
    let raises = raises.filter(|past| matches!(past.action, PlayerAction::RaiseTo(_)));
    (done.count(), raises.count())
}

impl River {
    /// `done` is what the first decisions of the river were: each of those things takes the
    /// place of the nearest one that a network could have done there. `roles` says whose best
    /// answer will be asked for. Before that, the networks have to answer all that
    /// [`Self::ask`] asks, in as many `ways` as are compared. `strengths` knows the flop and
    /// the turn, as [`every_strength`] does.
    pub fn new(
        spot: Spot,
        done: &[PlayerAction],
        limits: Limits,
        roles: [bool; 2],
        ways: usize,
        strengths: impl Fn(&[Card]) -> Vec<Strength>,
    ) -> Result<Self, String> {
        let board = spot.board;
        let on_board = cards_mask(&board);
        let live: Vec<Card> = (0..52)
            .map(Card)
            .filter(|card| on_board & card_mask(card.index()) == 0)
            .collect();
        let pairs: Vec<[Card; 2]> = (1..LIVE)
            .flat_map(|high| (0..high).map(move |low| (low, high)))
            .map(|(low, high)| [live[low], live[high]])
            .collect();
        let now = every_strength(&board);
        let mut hands: [Option<Hands>; 4] = Default::default();
        hands[street_of(5)] = Some(Hands::new(&pairs, &board, &now));
        for shown in [0, 3, 4] {
            if spot.decisions.iter().any(|past| past.shown == shown) {
                let board = &board[..shown];
                hands[street_of(shown)] = Some(Hands::new(&pairs, board, &strengths(board)));
            }
        }
        let values: Vec<u32> = pairs
            .iter()
            .map(|pair| evaluate(on_board | cards_mask(pair)))
            .collect();
        let grades = pairs
            .iter()
            .map(|pair| table::grade(now[place(pair)][0]))
            .collect();
        let mut river = Self {
            folded: 0,
            limits,
            roles,
            order: Order::new(&values),
            made: values.iter().map(|value| category(*value) as u8).collect(),
            grades,
            pairs,
            hands,
            nodes: Vec::new(),
            ends: Vec::new(),
            policies: Vec::new(),
            people: Vec::new(),
            began: None,
            turned: None,
            solutions: Vec::new(),
            level: 0,
            wanted: Vec::new(),
            spot,
        };
        let game = river.spot.game.clone();
        river
            .grow(game, done, roles, [None; 2])
            .map_err(|error| format!("the river does not go on: {error}"))?;
        // Whoever is not asked checks or calls, which is always possible.
        let mut calm = [0.0; ACTION_COUNT];
        calm[CHECK_OR_CALL] = 1.0;
        river.policies = vec![calm.repeat(river.rows()); ways];
        Ok(river)
    }

    /// The same river for somebody who knows the cards of those who folded, to measure what
    /// the two win with them out of the way. No play is worked out with that.
    pub fn knowing(mut self, folded: CardMask) -> Self {
        self.folded = folded;
        self
    }

    pub fn spot(&self) -> &Spot {
        &self.spot
    }

    /// The same river after a turn that was worked out: `did` is how often each of the two did
    /// all that it did there with each two cards, by their [`place`].
    fn after_turn(mut self, did: &[Vec<f64>; 2]) -> Self {
        let of = |did: &Vec<f64>| self.pairs.iter().map(|pair| did[place(pair)]).collect();
        self.turned = Some(did.each_ref().map(of));
        self
    }

    /// Whether the networks do not have to say what somebody did in this decision.
    fn is_known(&self, past: &Decision) -> bool {
        self.turned.is_some() && past.shown == 4
    }

    /// What a player does with two cards in the decision that comes after all of `path`, whose
    /// steps are actions of a network, if it plays as this solution.
    pub fn choices(
        &self,
        solution: usize,
        path: &[usize],
        hole: CardMask,
    ) -> Result<[f32; ACTION_COUNT], String> {
        let solution = self.solutions.get(solution);
        let solution = solution.ok_or_else(|| "nobody worked that out".to_owned())?;
        let mut node = 0;
        for action in path {
            node = match self.nodes[node].next.get(*action) {
                Some(Some(Next::Node(next))) => *next,
                _ => return Err("nobody has to decide after that".to_owned()),
            };
        }
        self.with_cards(solution, node, hole)
    }

    /// Where two cards are among the pairs, unless one of them is on the board.
    fn pair(&self, hole: CardMask) -> Option<usize> {
        self.pairs.iter().position(|pair| cards_mask(pair) == hole)
    }

    fn with_cards(
        &self,
        solution: &Solution,
        node: usize,
        hole: CardMask,
    ) -> Result<[f32; ACTION_COUNT], String> {
        let pair = self.pair(hole);
        let pair = pair.ok_or_else(|| "those cards are not among the pairs".to_owned())?;
        let mut chances = [0.0; ACTION_COUNT];
        for (action, chance) in chances.iter_mut().enumerate() {
            let known = solution.chances(node, action);
            *chance = known.ok_or_else(|| "that decision is of the other one".to_owned())?[pair];
        }
        let total: f32 = chances.iter().sum();
        Ok(chances.map(|chance| chance / total))
    }

    /// Whether each of the two players is asked for its best answer.
    pub fn roles(&self) -> [bool; 2] {
        self.roles
    }

    /// Adds what may come after `game`, where all of `done` was done. `within` tells for whose
    /// best answer it matters, and `earlier` is the last decision of each of the two.
    fn grow(
        &mut self,
        game: Tournament,
        done: &[PlayerAction],
        within: [bool; 2],
        earlier: [Option<(usize, usize)>; 2],
    ) -> Result<Next, EngineError> {
        let Some(seat) = game.current_actor() else {
            self.ends.push(self.spot.end(&game));
            return Ok(Next::End(self.ends.len() - 1));
        };
        let observation = game.observation(seat)?;
        let player = usize::from(seat == self.spot.seats[1]);
        let mut features = [0; FEATURE_COUNT];
        encode_with_strength(
            &observation,
            &self.spot.memory,
            &[0; STRENGTH_LEN],
            &mut features,
        )
        .expect("engine observations are encodable");
        let (actions, raises) = on_street(&observation, Street::River);
        let price = observation.to_call.min(observation.players[seat].stack);
        let size = price as f64 / (winnable_pot(&observation) - price).max(1) as f64;
        let line = match (actions, raises) {
            (0, _) => 0,
            (_, 0) => 1,
            (_, 1) => 2 + BET_SIZES.iter().filter(|limit| size >= **limit).count(),
            _ => LINES.len() - 1,
        };
        let raises = raises - on_street(&self.spot.start, Street::River).1;
        let index = self.nodes.len();
        self.nodes.push(Node {
            player,
            earlier: earlier[player],
            level: 1 + earlier[player].map_or(0, |(node, _)| self.nodes[node].level),
            raises,
            line,
            size,
            features,
            plays: [None; ACTION_COUNT],
            next: [None; ACTION_COUNT],
        });
        let real = done.first().copied();
        let nearest = real.and_then(|real| nearest(&observation.legal_actions, real));
        for action in 0..ACTION_COUNT {
            let Some(legal) = action_at(&observation.legal_actions, action) else {
                continue;
            };
            let mut within = within;
            within[player] &= self.limits.allow(raises, action);
            if within == [false; 2] {
                continue;
            }
            let mut earlier = earlier;
            earlier[player] = Some((index, action));
            let (play, done) = match real {
                Some(real) if nearest == Some(action) => (real, &done[1..]),
                _ => (legal.action, &[][..]),
            };
            let mut after = game.clone();
            after.apply_action(seat, play)?;
            self.nodes[index].plays[action] = Some(play);
            self.nodes[index].next[action] = Some(self.grow(after, done, within, earlier)?);
        }
        Ok(Next::Node(index))
    }

    fn hands(&self, shown: usize) -> &Hands {
        self.hands[street_of(shown)]
            .as_ref()
            .expect("the streets with decisions are prepared")
    }

    /// Decisions of the two players, with each hand that they might have in them.
    pub fn rows(&self) -> usize {
        self.past() + self.nodes.len() * self.hands(5).inputs.len()
    }

    /// How many of those are earlier than the river. They go first.
    fn past(&self) -> usize {
        let shown = self.spot.decisions.iter().map(|past| past.shown);
        shown.map(|shown| self.hands(shown).inputs.len()).sum()
    }

    /// Decisions of the river in it, and ways for the river to end.
    pub fn size(&self) -> [usize; 2] {
        [self.nodes.len(), self.ends.len()]
    }

    /// Looks for the next decisions that the networks have to answer, once they have
    /// answered the last ones, and says how many they are: none in the end. First come all
    /// the earlier ones, which tell what hands each player may have, and then those of the
    /// river, the first one of each player, its second one... What it would do with a hand
    /// that is less likely than `least` to be the one it has there is not asked: it checks
    /// or calls, and that changes the result by no more than so much of what is at stake.
    pub fn ask(&mut self, least: f64) -> Result<usize, String> {
        self.ask_only(least, [true; 2])
    }

    /// The same, but of the decisions of the river it asks only for those of these players.
    fn ask_only(&mut self, least: f64, of: [bool; 2]) -> Result<usize, String> {
        if self.level == 0 && self.wanted.is_empty() {
            let mut first = 0;
            for past in &self.spot.decisions {
                let next = first + self.hands(past.shown).inputs.len();
                if !self.is_known(past) {
                    self.wanted.extend(first..next);
                }
                first = next;
            }
            if !self.wanted.is_empty() {
                return Ok(self.wanted.len());
            }
        }
        self.level += 1;
        self.wanted.clear();
        let (past, width) = (self.past(), self.hands(5).inputs.len());
        let mut wanted = vec![false; self.nodes.len() * width];
        for policy in &self.policies {
            let ranges = self.reaches(policy).0.map(|range| {
                let mut weights = vec![0.0; width];
                for (weight, hand) in range.iter().zip(&self.hands(5).of_pair) {
                    weights[usize::from(*hand)] += weight;
                }
                weights
            });
            for (index, node) in self.nodes.iter().enumerate() {
                if node.level != self.level || !of[node.player] {
                    continue;
                }
                let mut weights = ranges[node.player].clone();
                let mut earlier = node.earlier;
                while let Some((node, action)) = earlier {
                    let rows = policy[(past + node * width) * ACTION_COUNT..].chunks(ACTION_COUNT);
                    for (weight, row) in weights.iter_mut().zip(rows) {
                        *weight *= f64::from(row[action]);
                    }
                    earlier = self.nodes[node].earlier;
                }
                let places = wanted[index * width..].iter_mut();
                for (wanted, weight) in places.zip(weights) {
                    *wanted |= weight > least;
                }
            }
        }
        let places = wanted.iter().enumerate();
        self.wanted.extend(
            places
                .filter(|(_, wanted)| **wanted)
                .map(|(place, _)| past + place),
        );
        Ok(self.wanted.len())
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
        let inputs = &self.hands(5).inputs;
        let node = &self.nodes[hand / inputs.len()];
        features.copy_from_slice(&node.features);
        features[CARD_FEATURES].copy_from_slice(&inputs[hand % inputs.len()]);
        node.player
    }

    /// Takes the answers to those decisions: the probabilities of the ten actions in each
    /// one, all of the first way to play and then all of the next.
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

    /// How likely each player is to have each pair of cards: as likely as it was to do
    /// with them what it did. They add up to one. And how likely it was to do all that before
    /// it saw its cards. Everything is zero for one that never does it.
    fn reaches(&self, policy: &[f32]) -> ([Vec<f64>; 2], [f64; 2]) {
        let whole = || [vec![1.0; PAIRS], vec![1.0; PAIRS]];
        let mut ranges = self.began.clone().unwrap_or_else(whole);
        let mut often = [1.0; 2];
        for (range, often) in ranges.iter_mut().zip(&mut often) {
            *often = scale(range) / PAIRS as f64;
        }
        let mut first = 0;
        for past in &self.spot.decisions {
            let hands = self.hands(past.shown);
            let player = usize::from(past.seat == self.spot.seats[1]);
            if !self.is_known(past) {
                for (weight, hand) in ranges[player].iter_mut().zip(&hands.of_pair) {
                    let row = first + usize::from(*hand);
                    *weight *= f64::from(policy[row * ACTION_COUNT + usize::from(past.action)]);
                }
                often[player] *= scale(&mut ranges[player]);
            }
            first += hands.inputs.len();
        }
        if let Some(turned) = &self.turned {
            for ((range, often), did) in ranges.iter_mut().zip(&mut often).zip(turned) {
                for (weight, did) in range.iter_mut().zip(did) {
                    *weight *= did;
                }
                *often *= scale(range);
            }
        }
        (ranges, often)
    }

    /// What somebody does in a decision with each of these hands.
    fn answers(
        &self,
        who: &Person,
        features: &[u8; FEATURE_COUNT],
        hands: &Hands,
    ) -> Vec<[f32; ACTION_COUNT]> {
        let mut row = *features;
        let inputs = hands.inputs.iter();
        let each = inputs.map(|input| {
            row[CARD_FEATURES].copy_from_slice(input);
            who.answer(&Look::new(&row))
        });
        each.collect()
    }

    /// The same as [`Self::reaches`] for one of the two, if it is this person.
    fn reached_by(&self, who: &Person, player: usize) -> (Vec<f64>, f64) {
        let began = self.began.as_ref();
        let mut range = began.map_or_else(|| vec![1.0; PAIRS], |began| began[player].clone());
        let mut often = scale(&mut range) / PAIRS as f64;
        let past = self.spot.decisions.iter();
        for past in past.filter(|past| past.seat == self.spot.seats[player]) {
            let hands = self.hands(past.shown);
            let answers = self.answers(who, &past.features, hands);
            for (weight, hand) in range.iter_mut().zip(&hands.of_pair) {
                *weight *= f64::from(answers[usize::from(*hand)][usize::from(past.action)]);
            }
            often *= scale(&mut range);
        }
        (range, often)
    }

    /// The best answer of player `me` when the networks play in one of the ways.
    pub fn answer(&self, way: usize, me: usize) -> Result<Answer, String> {
        self.compare([Side::of(way); 2], me)
    }

    /// The best answer of player `me` to these two. Its side says what hands it brings and
    /// what it is compared with.
    pub fn compare(&self, sides: [Side; 2], me: usize) -> Result<Answer, String> {
        Ok(self.walk(sides, me, false)?.0)
    }

    /// The same, and what each cell of a table would give, if somebody wants to know.
    fn walk(&self, sides: [Side; 2], me: usize, cells: bool) -> Result<(Answer, Vec<f64>), String> {
        if sides.iter().any(|side| side.way >= self.policies.len()) || !self.roles[me] {
            return Err("that best answer was not asked for".to_owned());
        }
        let plays = [self.plays(sides[0])?, self.plays(sides[1])?];
        let [one, other] = [0, 1].map(|player| self.range(sides[player].way, player));
        self.best_answer(&[one?, other?], plays, me, cells)
    }

    /// What each of the two gets when both play as their side says.
    pub fn values(&self, sides: [Side; 2]) -> Result<Values, String> {
        let plays = [self.plays(sides[0])?, self.plays(sides[1])?];
        let ([one, _], [often, _]) = self.reaches(&self.policies[sides[0].way]);
        let ([_, other], [_, other_often]) = self.reaches(&self.policies[sides[1].way]);
        let reach = [self.possible(&one), self.possible(&other)];
        let total = self.order.met(&reach[0], &reach[1]);
        if total <= 0.0 {
            return Err("the two players cannot have reached this river".to_owned());
        }
        let mut found = [[0.0; 2]; 2];
        self.meet(Next::Node(0), &plays, reach, &mut found);
        let [worth, missing] = found.map(|values| values.map(|value| value / total));
        Ok(Values {
            worth,
            missing,
            often: often * other_often * total,
        })
    }

    fn meet(
        &self,
        next: Next,
        plays: &[Plays<'_>; 2],
        reach: [Vec<f64>; 2],
        found: &mut [[f64; 2]; 2],
    ) {
        let index = match next {
            Next::Node(index) => index,
            Next::End(index) => {
                let [one, other] = &self.ends[index].0;
                if one[0] == one[1] && one[1] == one[2] {
                    let met = self.order.met(&reach[0], &reach[1]);
                    found[0][0] += one[0] * met;
                    found[0][1] += other[0] * met;
                } else {
                    let often = self.order.outcomes(&reach[0], &reach[1]);
                    for outcome in 0..3 {
                        found[0][0] += one[outcome] * often[outcome];
                        found[0][1] += other[2 - outcome] * often[outcome];
                    }
                }
                return;
            }
        };
        let node = &self.nodes[index];
        let chances = |action| self.chances(&plays[node.player], index, action);
        let mut calls = chances(CHECK_OR_CALL);
        for action in (0..ACTION_COUNT).filter(|action| !self.limits.allow(node.raises, *action)) {
            let left_out = chances(action);
            let mine = product(&reach[node.player], &left_out);
            found[1][node.player] += self.order.met(&mine, &reach[1 - node.player]);
            add(&mut calls, &left_out);
        }
        for action in (0..ACTION_COUNT).filter(|action| self.limits.allow(node.raises, *action)) {
            let Some(next) = node.next[action] else {
                continue;
            };
            let mine = if action == CHECK_OR_CALL {
                product(&reach[node.player], &calls)
            } else {
                product(&reach[node.player], &chances(action))
            };
            if mine.iter().any(|weight| *weight > 0.0) {
                let mut reach = reach.clone();
                reach[node.player] = mine;
                self.meet(next, plays, reach, found);
            }
        }
    }

    /// How likely one of the ways to play is to do something in a decision of the river, with
    /// each pair of cards.
    fn does(&self, way: usize, node: usize, action: usize) -> Result<Vec<f64>, String> {
        let hands = self.hands(5);
        let Some(who) = self.people.get(way.wrapping_sub(self.policies.len())) else {
            return Ok(self.chances(&self.plays(Side::of(way))?, node, action));
        };
        let answers = self.answers(who, &self.nodes[node].features, hands);
        let of_hand = |hand: &u16| f64::from(answers[usize::from(*hand)][action]);
        Ok(hands.of_pair.iter().map(of_hand).collect())
    }

    /// What one of the ways to play does in the decisions of `player` on the river, as in
    /// [`Plays::policy`].
    fn policy(&self, way: usize, player: usize) -> Result<Cow<'_, [f32]>, String> {
        if let Some(policy) = self.policies.get(way) {
            return Ok(Cow::Borrowed(&policy[self.past() * ACTION_COUNT..]));
        }
        let who = self.people.get(way - self.policies.len());
        let who = who.ok_or("there is no such way to play")?;
        let hands = self.hands(5);
        let width = hands.inputs.len() * ACTION_COUNT;
        let mut policy = vec![0.0; self.nodes.len() * width];
        let nodes = self.nodes.iter().zip(policy.chunks_exact_mut(width));
        for (node, rows) in nodes.filter(|(node, _)| node.player == player) {
            let answers = self.answers(who, &node.features, hands);
            rows.copy_from_slice(answers.as_flattened());
        }
        Ok(Cow::Owned(policy))
    }

    fn plays(&self, side: Side) -> Result<Plays<'_>, String> {
        let policy = self.policies.get(side.way);
        let policy = policy.ok_or("there is no such way to play")?;
        let solution = side.solution.map(|index| self.solutions.get(index));
        if solution == Some(None) {
            return Err("that solution was not worked out".to_owned());
        }
        Ok(Plays {
            policy: &policy[self.past() * ACTION_COUNT..],
            solution: solution.flatten(),
        })
    }

    /// The same with these ranges, when what they play is only about the river.
    fn best_answer(
        &self,
        ranges: &[Vec<f64>; 2],
        plays: [Plays<'_>; 2],
        me: usize,
        cells: bool,
    ) -> Result<(Answer, Vec<f64>), String> {
        let own = self.possible(&ranges[me]);
        let rival = Reach {
            known: self.possible(&ranges[1 - me]),
            open: ranges[1 - me].clone(),
        };
        let sum = |values: &[f64]| -> f64 { own.iter().zip(values).map(|(a, b)| a * b).sum() };
        let mut met = vec![0.0; PAIRS];
        self.order.fold(1.0, &rival.known, &mut met);
        let total = sum(&met);
        if total <= 0.0 {
            return Err("the two players cannot have reached this river".to_owned());
        }
        let mut share = vec![0.0; PAIRS];
        self.order.show([1.0, 0.5, 0.0], &rival.known, &mut share);
        let mut walk = Walk {
            river: self,
            me,
            plays,
            answer: Answer::default(),
            cells: vec![0.0; if cells { CELLS * ACTION_COUNT } else { 0 }],
        };
        let worth = walk.worth(Next::Node(0), &rival, &own);
        let Walk {
            mut answer,
            mut cells,
            ..
        } = walk;
        cells.iter_mut().for_each(|value| *value /= total);
        answer.best = sum(&worth.best);
        answer.usual = sum(&worth.usual);
        answer.share = sum(&share);
        answer.for_each(|value| *value /= total);
        Ok((answer, cells))
    }
}

impl River {
    /// The same weights without the pairs that have a card of the folded hands.
    fn possible(&self, range: &[f64]) -> Vec<f64> {
        let possible = |pair: &[Card; 2]| cards_mask(pair) & self.folded == 0;
        let weights = range.iter().zip(&self.pairs);
        weights
            .map(|(weight, pair)| if possible(pair) { *weight } else { 0.0 })
            .collect()
    }

    /// Probability of an action in a node for each pair of cards.
    fn chances(&self, plays: &Plays<'_>, node: usize, action: usize) -> Vec<f64> {
        if let Some(chances) = plays.solution.and_then(|known| known.chances(node, action)) {
            return chances.iter().map(|chance| f64::from(*chance)).collect();
        }
        let hands = self.hands(5);
        let rows = &plays.policy[node * hands.inputs.len() * ACTION_COUNT..];
        let of_hand = |hand: &u16| f64::from(rows[usize::from(*hand) * ACTION_COUNT + action]);
        hands.of_pair.iter().map(of_hand).collect()
    }
}

/// One of the two players: its hands are those that a network would bring, and it plays as
/// that network or as something that was worked out for it.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Side {
    pub way: usize,
    pub solution: Option<usize>,
}

impl Side {
    pub fn of(way: usize) -> Self {
        Self {
            way,
            solution: None,
        }
    }
}

/// What one of the two does in its decisions of the river.
#[derive(Clone, Copy)]
struct Plays<'a> {
    /// The part of the answers of its network that is about the nodes.
    policy: &'a [f32],
    /// It comes before the network where it has something to say.
    solution: Option<&'a Solution>,
}

/// Makes some weights add up to one, unless they are all zero, and says how much they were.
fn scale(weights: &mut [f64]) -> f64 {
    let total: f64 = weights.iter().sum();
    if total > 0.0 {
        weights.iter_mut().for_each(|weight| *weight /= total);
    }
    total
}

/// What two players get when nobody looks for the best answer.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Values {
    /// What each of the two gets, in big blinds.
    pub worth: [f64; 2],
    /// How often each one chooses a size that [`Limits`] leaves out, which counts as a call
    /// here too.
    pub missing: [f64; 2],
    /// How likely those two were to do all that they did before. It is only good to compare
    /// two players in the same river.
    pub often: f64,
}

/// What the best answer of one player is worth, in its big blinds per hand.
#[derive(Clone, Debug, PartialEq)]
pub struct Answer {
    /// What the hand gives it with the best answer, and with what its network does. The
    /// difference is what there is to win; it can be negative in one river, because the
    /// best answer is chosen without the folded cards.
    pub best: f64,
    pub usual: f64,
    /// How often its network chooses a size that [`Limits`] leaves out. It counts as a call.
    pub missing: f64,
    /// Share of the pot that it should win if there were no more bets.
    pub share: f64,
    /// Where that difference comes from: what its network gives up in each kind of
    /// decision, by the play that would have been the best one. It adds up exactly.
    pub lines: [[f64; ACTION_COUNT]; LINES.len()],
    /// The same by the hand it has.
    pub made: [f64; MADE],
}

impl Default for Answer {
    fn default() -> Self {
        Self {
            best: 0.0,
            usual: 0.0,
            missing: 0.0,
            share: 0.0,
            lines: [[0.0; ACTION_COUNT]; LINES.len()],
            made: [0.0; MADE],
        }
    }
}

impl Answer {
    pub const FIELDS: usize = 4 + LINES.len() * ACTION_COUNT + MADE;

    fn for_each(&mut self, change: impl FnMut(&mut f64)) {
        [
            &mut self.best,
            &mut self.usual,
            &mut self.missing,
            &mut self.share,
        ]
        .into_iter()
        .chain(self.lines.iter_mut().flatten())
        .chain(&mut self.made)
        .for_each(change);
    }

    /// Names of the values of [`Self::as_array`].
    pub fn names() -> Vec<String> {
        let lines = LINES
            .iter()
            .flat_map(|line| (0..ACTION_COUNT).map(move |action| format!("line/{line}/{action}")));
        ["best", "usual", "missing", "share"]
            .map(str::to_owned)
            .into_iter()
            .chain(lines)
            .chain((0..MADE).map(|kind| format!("made/{kind}")))
            .collect()
    }

    /// In the order of the fields.
    pub fn as_array(&self) -> [f64; Self::FIELDS] {
        let mut output = [0.0; Self::FIELDS];
        let mut places = output.iter_mut();
        self.clone()
            .for_each(|value| *places.next().expect("as many as fields") = *value);
        output
    }
}

/// How often a player gets to a point with each pair of cards, as seen by one who does
/// not know the folded hands and by one who does.
struct Reach {
    open: Vec<f64>,
    known: Vec<f64>,
}

/// What the rest of the hand gives to each pair of cards of the one who deviates, times how
/// often the other one gets there.
struct Worth {
    /// The best that it can expect without knowing the folded hands.
    open: Vec<f64>,
    /// What that gives, with those hands, and what its network gets.
    best: Vec<f64>,
    usual: Vec<f64>,
}

struct Walk<'a> {
    river: &'a River,
    me: usize,
    /// Of the first to speak and of the other one.
    plays: [Plays<'a>; 2],
    answer: Answer,
    /// Empty if nobody wants to know: see [`River::cells`].
    cells: Vec<f64>,
}

impl Walk<'_> {
    fn chances(&self, node: usize, action: usize) -> Vec<f64> {
        let player = self.river.nodes[node].player;
        self.river.chances(&self.plays[player], node, action)
    }

    /// `own` is how often the network of the one who deviates gets here.
    fn worth(&mut self, next: Next, rival: &Reach, own: &[f64]) -> Worth {
        let order = &self.river.order;
        let index = match next {
            Next::Node(index) => index,
            Next::End(index) => {
                let values = self.river.ends[index].0[self.me];
                let (mut open, mut best) = (vec![0.0; PAIRS], vec![0.0; PAIRS]);
                order.end(values, &rival.open, &mut open);
                order.end(values, &rival.known, &mut best);
                return Worth {
                    open,
                    usual: best.clone(),
                    best,
                };
            }
        };
        let node = &self.river.nodes[index];
        let plays = (0..ACTION_COUNT).filter_map(|action| Some((action, node.next[action]?)));
        if node.player != self.me {
            let mut total = Worth {
                open: vec![0.0; PAIRS],
                best: vec![0.0; PAIRS],
                usual: vec![0.0; PAIRS],
            };
            for (action, next) in plays {
                let chances = self.chances(index, action);
                let reach = Reach {
                    open: product(&rival.open, &chances),
                    known: product(&rival.known, &chances),
                };
                if reach.open.iter().all(|weight| *weight == 0.0) {
                    continue;
                }
                let part = self.worth(next, &reach, own);
                add(&mut total.open, &part.open);
                add(&mut total.best, &part.best);
                add(&mut total.usual, &part.usual);
            }
            return total;
        }

        // What its network would do with a size that is not in the tree becomes a call.
        let allowed = |action: &usize| self.river.limits.allow(node.raises, *action);
        let mut missing = vec![0.0; PAIRS];
        for action in (0..ACTION_COUNT).filter(|action| !allowed(action)) {
            add(&mut missing, &self.chances(index, action));
        }
        let mut met = vec![0.0; PAIRS];
        order.fold(1.0, &rival.known, &mut met);
        for (pair, share) in missing.iter().enumerate() {
            self.answer.missing += own[pair] * share * met[pair];
        }

        let mut chosen = vec![CHECK_OR_CALL; PAIRS];
        let mut total: Option<Worth> = None;
        // What its network gets if it plays the best way from the next decision on.
        let mut then_best = vec![0.0; PAIRS];
        let mut each = Vec::new();
        // The check or call goes first, so that it is the one that wins a tie.
        let mut plays: Vec<_> = plays.filter(|(action, _)| allowed(action)).collect();
        plays.sort_by_key(|(action, _)| *action != CHECK_OR_CALL);
        for (action, next) in plays {
            let mut chances = self.chances(index, action);
            if action == CHECK_OR_CALL {
                add(&mut chances, &missing);
            }
            let part = self.worth(next, rival, &product(own, &chances));
            add(&mut then_best, &product(&part.best, &chances));
            if self.wants_cells() {
                each.push((action, part.best.clone()));
            }
            let usual = product(&part.usual, &chances);
            let Some(total) = &mut total else {
                total = Some(Worth { usual, ..part });
                continue;
            };
            add(&mut total.usual, &usual);
            for (pair, chosen) in chosen.iter_mut().enumerate() {
                if part.open[pair] > total.open[pair] + SAME {
                    total.open[pair] = part.open[pair];
                    total.best[pair] = part.best[pair];
                    *chosen = action;
                }
            }
        }
        let total = total.expect("check or call is always available");
        if self.wants_cells() {
            self.river
                .fill(&mut self.cells, index, own, &each, &then_best);
        }
        for pair in 0..PAIRS {
            let lost = own[pair] * (total.best[pair] - then_best[pair]);
            self.answer.lines[node.line][chosen[pair]] += lost;
            self.answer.made[usize::from(self.river.made[pair])] += lost;
        }
        total
    }
}

fn product(one: &[f64], other: &[f64]) -> Vec<f64> {
    one.iter().zip(other).map(|(a, b)| a * b).collect()
}

fn add(total: &mut [f64], part: &[f64]) {
    total.iter_mut().zip(part).for_each(|(a, b)| *a += b);
}

/// The pairs of cards from the worst to the best on one board.
struct Order {
    /// The two cards of each pair, as places among the [`LIVE`] ones, and its own place.
    sorted: Vec<([u8; 2], u16)>,
    /// Where each group of equally good pairs ends.
    groups: Vec<usize>,
}

/// Weights added up, in all and by card, to take out in one step the pairs that share a
/// card with another one.
struct Sums {
    all: f64,
    /// On the turn there is one more.
    with: [f64; LIVE + 1],
}

impl Sums {
    fn new() -> Self {
        Self {
            all: 0.0,
            with: [0.0; LIVE + 1],
        }
    }

    fn add(&mut self, [low, high]: [u8; 2], weight: f64) {
        self.all += weight;
        self.with[usize::from(low)] += weight;
        self.with[usize::from(high)] += weight;
    }

    /// The weight of the pairs without any of these two cards. If this very pair is among
    /// the added ones it comes out twice, and has to be put back once.
    fn without(&self, [low, high]: [u8; 2]) -> f64 {
        self.all - self.with[usize::from(low)] - self.with[usize::from(high)]
    }
}

impl Order {
    /// `values` has one for each pair: the larger one wins.
    fn new(values: &[u32]) -> Self {
        let places = (1..LIVE as u8).flat_map(|high| (0..high).map(move |low| [low, high]));
        Self::of(places.zip(0..).collect(), |pair| values[usize::from(pair)])
    }

    /// The same for some pairs, each one with its cards and its place among all of them.
    fn of(mut sorted: Vec<([u8; 2], u16)>, value: impl Fn(u16) -> u32) -> Self {
        sorted.sort_by_key(|(_, pair)| value(*pair));
        let value = |place: usize| value(sorted[place].1);
        let groups = (1..=sorted.len())
            .filter(|end| *end == sorted.len() || value(*end) != value(*end - 1))
            .collect();
        Self { sorted, groups }
    }

    /// What each pair gets on average over the hands of the other player, times how much
    /// all of those weigh. `reach` is their weight.
    fn end(&self, values: [f64; 3], reach: &[f64], output: &mut [f64]) {
        if values[0] == values[1] && values[1] == values[2] {
            self.fold(values[0], reach, output);
        } else {
            self.show(values, reach, output);
        }
    }

    /// How often two players with these hands meet.
    fn met(&self, one: &[f64], other: &[f64]) -> f64 {
        let mut all = Sums::new();
        for (cards, pair) in &self.sorted {
            all.add(*cards, other[usize::from(*pair)]);
        }
        let pairs = self.sorted.iter().map(|(cards, pair)| {
            let pair = usize::from(*pair);
            one[pair] * (all.without(*cards) + other[pair])
        });
        pairs.sum()
    }

    /// How often the first one of them wins, ties and loses.
    fn outcomes(&self, one: &[f64], other: &[f64]) -> [f64; 3] {
        let mut worse = Sums::new();
        let (mut won, mut not_lost) = (0.0, 0.0);
        let mut start = 0;
        for end in &self.groups {
            let group = &self.sorted[start..*end];
            for (cards, pair) in group {
                won += one[usize::from(*pair)] * worse.without(*cards);
            }
            for (cards, pair) in group {
                worse.add(*cards, other[usize::from(*pair)]);
            }
            for (cards, pair) in group {
                let pair = usize::from(*pair);
                not_lost += one[pair] * (worse.without(*cards) + other[pair]);
            }
            start = *end;
        }
        // All the weights have been added by now.
        let pairs = self.sorted.iter().map(|(cards, pair)| {
            let pair = usize::from(*pair);
            one[pair] * (worse.without(*cards) + other[pair])
        });
        [won, not_lost - won, pairs.sum::<f64>() - not_lost]
    }

    fn fold(&self, value: f64, reach: &[f64], output: &mut [f64]) {
        let mut all = Sums::new();
        for (cards, pair) in &self.sorted {
            all.add(*cards, reach[usize::from(*pair)]);
        }
        for (cards, pair) in &self.sorted {
            let pair = usize::from(*pair);
            output[pair] = value * (all.without(*cards) + reach[pair]);
        }
    }

    fn show(&self, [won, tied, lost]: [f64; 3], reach: &[f64], output: &mut [f64]) {
        let mut all = Sums::new();
        for (cards, pair) in &self.sorted {
            all.add(*cards, reach[usize::from(*pair)]);
        }
        let mut worse = Sums::new();
        let mut start = 0;
        for end in &self.groups {
            let group = &self.sorted[start..*end];
            for (cards, pair) in group {
                output[usize::from(*pair)] = worse.without(*cards);
            }
            for (cards, pair) in group {
                worse.add(*cards, reach[usize::from(*pair)]);
            }
            for (cards, pair) in group {
                let pair = usize::from(*pair);
                let beaten = output[pair];
                let not_better = worse.without(*cards) + reach[pair];
                let met = all.without(*cards) + reach[pair];
                output[pair] =
                    won * beaten + tied * (not_better - beaten) + lost * (met - not_better);
            }
            start = *end;
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use poker_engine::{TournamentConfig, TournamentStatus};
    use poker_policy::features::{action_index, encode};
    use poker_policy::icm::settled_equities;
    use poker_policy::memory::TableMemory;
    use poker_policy::pots::Pots;
    use poker_policy::styles::SplitMix64;

    /// Nobody asks for the flop and the turn in these tests, except for the real hand.
    pub(super) fn quick(_: &[Card]) -> Vec<Strength> {
        every_strength(&[])
    }

    pub(super) const BOTH: [bool; 2] = [true; 2];

    /// A river in a hand played at random, with the whole game behind it. Or a turn.
    pub(super) struct Played<const BOARD: usize = 5> {
        pub game: Tournament,
        pub spot: Spot<BOARD>,
        /// What each player that was still there had decided, and what it saw then.
        pub decisions: Vec<Decision>,
        /// The cards of those who folded.
        pub folded: CardMask,
    }

    pub(super) fn played(stacks: &[u64], seed: u64, count: usize) -> Vec<Played> {
        played_to(stacks, seed, count)
    }

    pub(super) fn played_to<const BOARD: usize>(
        stacks: &[u64],
        seed: u64,
        count: usize,
    ) -> Vec<Played<BOARD>> {
        let mut found = Vec::new();
        for seed in seed.. {
            if found.len() >= count {
                break;
            }
            let mut random = SplitMix64(seed);
            let names = vec![String::new(); stacks.len()];
            let mut game = Tournament::new_with_stacks(
                TournamentConfig::default(),
                names,
                stacks.to_vec(),
                seed,
            )
            .unwrap();
            let mut memory = TableMemory::new();
            while game.status != TournamentStatus::Complete {
                game.start_next_hand().unwrap();
                let mut decisions = Vec::new();
                let mut waiting = true;
                while let Some(seat) = game.current_actor() {
                    let observation = game.observation(seat).unwrap();
                    if waiting && observation.board.len() == BOARD {
                        waiting = false;
                        let seen = Spot::seen(&observation, &memory, |_| false);
                        if let Some((spot, done)) = seen.unwrap() {
                            assert!(done.is_empty());
                            found.push(played_until(&game, spot, &decisions));
                        }
                    }
                    let mut features = [0; FEATURE_COUNT];
                    encode(&observation, &memory, &mut features).unwrap();
                    let legal = &observation.legal_actions;
                    let calm = random.unit() < 0.5;
                    let chosen = if calm {
                        action_at(legal, CHECK_OR_CALL).unwrap()
                    } else {
                        &legal[random.below(legal.len())]
                    };
                    decisions.push(Decision {
                        seat,
                        action: action_index(chosen).unwrap() as u8,
                        shown: observation.board.len(),
                        features,
                    });
                    game.apply_action(seat, chosen.action).unwrap();
                }
                if let Some(betting) = game.completed_betting() {
                    memory.record(&betting);
                }
            }
        }
        found.truncate(count);
        found
    }

    fn played_until<const BOARD: usize>(
        game: &Tournament,
        spot: Spot<BOARD>,
        decisions: &[Decision],
    ) -> Played<BOARD> {
        let cards = (0..spot.start.players.len())
            .filter(|seat| !spot.seats.contains(seat))
            .filter_map(|seat| game.own_cards(seat));
        let of_the_two = |past: &&Decision| spot.seats.contains(&past.seat);
        Played {
            game: game.clone(),
            decisions: decisions.iter().filter(of_the_two).cloned().collect(),
            folded: cards.fold(0, |mask, cards| mask | cards_mask(&cards)),
            spot,
        }
    }

    /// So many starts of rivers in hands played at random.
    pub(super) fn rivers(stacks: &[u64], seed: u64, count: usize) -> Vec<Spot> {
        let found = played(stacks, seed, count).into_iter();
        found.map(|river| river.spot).collect()
    }

    pub(super) fn whole(spot: Spot) -> River {
        River::new(spot, &[], Limits::OFFICIAL, BOTH, 1, quick).unwrap()
    }

    /// The best answer with these hands when nobody has decided anything before the river.
    fn with_hands(river: &River, ranges: &[Vec<f64>; 2], me: usize) -> Answer {
        let plays = [river.plays(Side::of(0)).unwrap(); 2];
        river.best_answer(ranges, plays, me, false).unwrap().0
    }

    pub(super) fn cards<const N: usize>(text: &str) -> [Card; N] {
        let cards: Vec<Card> = text
            .split_whitespace()
            .map(|code| Card::parse(code).unwrap())
            .collect();
        cards.try_into().unwrap()
    }

    /// Answers every decision of a river as a network would, but for those that are less
    /// likely than `least`, and tells how many they were.
    pub(super) fn play(
        river: &mut River,
        least: f64,
        choose: impl Fn(&[u8]) -> [f32; ACTION_COUNT],
    ) -> usize {
        let mut asked = 0;
        loop {
            let count = river.ask(least).unwrap();
            if count == 0 {
                return asked;
            }
            asked += count;
            let mut features = vec![0; count * FEATURE_COUNT];
            river.write_wanted(&mut features, &mut vec![0; count]);
            let rows = features.chunks_exact(FEATURE_COUNT);
            let answers: Vec<f32> = rows.flat_map(&choose).collect();
            river.put(&answers).unwrap();
        }
    }

    pub(super) fn legal(row: &[u8], action: usize) -> bool {
        row[FEATURE_COUNT - ACTION_COUNT + action] != 0
    }

    pub(super) fn only(action: usize) -> [f32; ACTION_COUNT] {
        std::array::from_fn(|index| f32::from(u8::from(index == action)))
    }

    /// Some answer or other to each decision, always the same one to the same.
    pub(super) fn whims(row: &[u8]) -> [f32; ACTION_COUNT] {
        let seed = row.iter().fold(7u64, |seed, byte| {
            (seed ^ u64::from(*byte)).wrapping_mul(0x100_0000_01b3)
        });
        let mut random = SplitMix64(seed);
        let weights: [f32; ACTION_COUNT] = std::array::from_fn(|action| {
            let weight = random.unit().powi(3);
            if legal(row, action) {
                weight + 0.01
            } else {
                0.0
            }
        });
        let total: f32 = weights.iter().sum();
        weights.map(|weight| weight / total)
    }

    #[test]
    fn what_the_two_decided_before_is_told_from_what_one_of_them_sees() {
        let mut checked = 0;
        for (number, found) in played(&[1_500; 6], 0, 60).into_iter().enumerate() {
            let river = whole(found.spot);
            let mut first = 0;
            for (real, told) in found.decisions.iter().zip(&river.spot.decisions) {
                let what = |past: &Decision| (past.seat, past.action, past.shown);
                assert_eq!(what(told), what(real));
                let hole = found.game.own_cards(real.seat).unwrap();
                let hands = river.hands(real.shown);
                let hand = usize::from(hands.of_pair[river.pair(cards_mask(&hole)).unwrap()]);
                let mut features = [0; FEATURE_COUNT];
                assert_eq!(
                    river.write_row(first + hand, &mut features),
                    usize::from(real.seat == river.spot.seats[1])
                );
                // How strong the cards were on the flop and on the turn is not asked here.
                if real.shown > 0 {
                    features[CARD_FEATURES].copy_from_slice(&real.features[CARD_FEATURES]);
                }
                assert_eq!(features, real.features, "{number}");
                first += hands.inputs.len();
                checked += 1;
            }
            assert_eq!(found.decisions.len(), river.spot.decisions.len());
        }
        assert!(checked > 200, "{checked}");
    }

    /// Plays a hand to the end as the tree says, and checks that each decision has the inputs
    /// that its player sees.
    fn follow<'a>(river: &'a River, game: &mut Tournament, random: &mut SplitMix64) -> &'a End {
        let mut at = Next::Node(0);
        loop {
            let index = match at {
                Next::Node(index) => index,
                Next::End(index) => return &river.ends[index],
            };
            let (node, seat) = (&river.nodes[index], game.current_actor().unwrap());
            assert_eq!(seat, river.spot.seats[node.player]);
            let observation = game.observation(seat).unwrap();
            let mut seen = [0; FEATURE_COUNT];
            encode(&observation, &river.spot.memory, &mut seen).unwrap();
            let pair = river
                .pair(cards_mask(&observation.hero_hole_cards))
                .unwrap();
            let hands = river.hands(5);
            let row = index * hands.inputs.len() + usize::from(hands.of_pair[pair]);
            let mut features = [0; FEATURE_COUNT];
            river.write_row(river.past() + row, &mut features);
            assert_eq!(features, seen);
            let plays: Vec<usize> = (0..ACTION_COUNT)
                .filter(|action| node.next[*action].is_some())
                .collect();
            let action = plays[random.below(plays.len())];
            game.apply_action(seat, node.plays[action].unwrap())
                .unwrap();
            at = node.next[action].unwrap();
        }
    }

    #[test]
    fn the_tree_is_what_the_engine_does_with_the_real_cards() {
        let mut random = SplitMix64(11);
        let (mut shown, mut folded, mut busted, mut uneven, mut odd) = (0, 0, 0, 0, 0);
        for found in [&[1_500; 6][..], &[300, 900, 4_000, 150, 2_500], &[800, 700]]
            .into_iter()
            .flat_map(|stacks| played(stacks, 20, 80))
        {
            // The first things are already done, and the last one of them in any size.
            let (mut game, mut done) = (found.game, Vec::new());
            for _ in 0..random.below(3) {
                let seat = game.current_actor().unwrap();
                let mut after = game.clone();
                let legal = game.legal_actions(seat).unwrap();
                let action = legal[random.below(legal.len())].action;
                after.apply_action(seat, action).unwrap();
                if after.current_actor().is_none() {
                    break;
                }
                done.push(action);
                game = after;
            }
            let spot = found.spot.after(&done).unwrap();
            let (least, most) = (spot.start.minimum_raise_to, spot.start.maximum_raise_to);
            let any = least.map(|least| least + random.below((most - least) as usize + 1) as u64);
            let last: Vec<PlayerAction> = any.map(PlayerAction::RaiseTo).into_iter().collect();
            let river = River::new(spot, &last, Limits::OFFICIAL, BOTH, 1, quick).unwrap();
            let offered = &river.spot.start.legal_actions;
            for (action, play) in river.nodes[0].plays.iter().enumerate() {
                let usual = action_at(offered, action).map(|legal| legal.action);
                assert!(*play == usual || play.as_ref() == last.first());
                odd += u32::from(*play != usual);
            }
            let raised = last.first().map(|last| nearest(offered, *last).unwrap());
            assert!(raised.is_none_or(|at| river.nodes[0].plays[at] == Some(last[0])));

            let holes = river.spot.seats.map(|seat| {
                let hole = game.own_cards(seat).unwrap();
                cards_mask(&hole)
            });
            for _ in 0..6 {
                let mut game = game.clone();
                let end = follow(&river, &mut game, &mut random);
                let betting = game.completed_betting().unwrap();
                let button = river.spot.start.button;
                let starting = &betting.starting_stacks;
                let settled: Vec<u64> = game.players.iter().map(|player| player.stack).collect();
                let after = settled_equities(starting, &settled, button, &[390.0, 210.0]);
                let board = cards_mask(&river.spot.board);
                let [mine, theirs] = holes.map(|hole| evaluate(board | hole));
                let outcome = match mine.cmp(&theirs) {
                    std::cmp::Ordering::Greater => 0,
                    std::cmp::Ordering::Equal => 1,
                    std::cmp::Ordering::Less => 2,
                };
                for (player, outcome) in [outcome, 2 - outcome].into_iter().enumerate() {
                    let seat = river.spot.seats[player];
                    let gain = (after[seat] - river.spot.before[seat]) / river.spot.unit[seat];
                    let found = end.0[player][outcome];
                    assert!((gain - found).abs() < 1e-9, "{gain} {found}: {betting:#?}");
                }
                let pots = Pots::of(&betting, button);
                let two = river.spot.seats;
                let live = two.iter().filter(|seat| pots.live[**seat]).count();
                shown += u32::from(live == 2);
                folded += u32::from(live == 1);
                busted += u32::from(two.iter().any(|seat| settled[*seat] == 0));
                uneven += u32::from(pots.contributed[two[0]] != pots.contributed[two[1]]);
            }
        }
        let seen = [shown, folded, busted, uneven, odd];
        assert!(seen.iter().all(|count| *count > 100), "{seen:?}");
    }

    #[test]
    fn after_some_raises_there_is_still_room_for_more() {
        let start = heads_up(24, 200, 4_000);
        let bets = [50, 150, 250].map(PlayerAction::RaiseTo);
        for count in 0..=bets.len() {
            let spot = start.after(&bets[..count]).unwrap();
            let river = River::new(spot, &[], Limits::OFFICIAL, BOTH, 1, quick).unwrap();
            let node = &river.nodes[0];
            assert_eq!((node.raises, node.player), (0, count % 2));
            assert!(node.next[3..].iter().all(Option::is_some));
            let more = river.nodes.iter().map(|node| node.raises).max();
            assert_eq!(more, Some(3));
        }
    }

    /// Values of a hand against all the others, one by one.
    fn by_hand(river: &River, values: [f64; 3], reach: &[f64], pair: usize) -> f64 {
        let board = cards_mask(&river.spot.board);
        let mine = cards_mask(&river.pairs[pair]);
        let own = evaluate(board | mine);
        let others = river.pairs.iter().zip(reach);
        others
            .filter(|(cards, _)| cards_mask(*cards) & mine == 0)
            .map(|(cards, weight)| {
                let other = evaluate(board | cards_mask(cards));
                let outcome = usize::from(own <= other) + usize::from(own < other);
                values[outcome] * weight
            })
            .sum()
    }

    #[test]
    fn fast_sums_are_the_slow_ones() {
        let mut random = SplitMix64(8);
        for spot in rivers(&[1_500; 6], 50, 12) {
            let river = whole(spot);
            let mut found = vec![0.0; PAIRS];
            river.order.fold(1.0, &vec![1.0; PAIRS], &mut found);
            assert!(found.iter().all(|met| (met - 990.0).abs() < 1e-9));
            let reach: Vec<f64> = (0..PAIRS)
                .map(|_| f64::from(random.unit() * f32::from(random.unit() < 0.4)))
                .collect();
            for values in [[2.5, 0.3, -1.7], [4.0; 3]] {
                river.order.end(values, &reach, &mut found);
                for (pair, fast) in found.iter().enumerate() {
                    let slow = by_hand(&river, values, &reach, pair);
                    assert!((fast - slow).abs() < 1e-9, "{fast} {slow}");
                }
            }
        }
    }

    #[test]
    fn what_is_lost_adds_up_and_the_best_answer_is_the_best() {
        let mut negative = 0;
        for (index, found) in played(&[1_500; 6], 60, 30).into_iter().enumerate() {
            let alone = found.folded == 0;
            let mut river = whole(found.spot).knowing(found.folded);
            assert_eq!(play(&mut river, -1.0, whims), river.rows());
            for me in 0..2 {
                let answer = river.answer(0, me).unwrap();
                let gain = answer.best - answer.usual;
                let lines: f64 = answer.lines.iter().flatten().sum();
                let made: f64 = answer.made.iter().sum();
                assert!((lines - gain).abs() < 1e-9 && (made - gain).abs() < 1e-9);
                assert!(gain >= -1e-9 || !alone, "{index}: {answer:?}");
                negative += u32::from(gain < 0.0);
                assert!((0.0..=1.0).contains(&answer.share) && answer.missing >= 0.0);
                assert!(answer.as_array()[..2] == [answer.best, answer.usual]);
                assert_eq!(Answer::names().len(), Answer::FIELDS);
            }
        }
        // Whoever plays at random is always far from the best answer.
        assert_eq!(negative, 0);
    }

    #[test]
    fn two_networks_get_what_their_best_answers_are_compared_with() {
        for (pot, behind) in [(240, 700), (400, 90), (600, 1_000)] {
            let spot = heads_up(0, pot, behind);
            // Without limits nobody has to call instead of what it would do.
            let limits = Limits {
                sizes: usize::MAX,
                all_in: usize::MAX,
            };
            let mut river = River::new(spot, &[], limits, BOTH, 1, quick).unwrap();
            play(&mut river, 0.0, whims);
            // Another one who does the same until the river and then only checks and calls.
            let mut calm = river.policies[0].clone();
            for chances in calm[river.past() * ACTION_COUNT..].chunks_exact_mut(ACTION_COUNT) {
                chances.copy_from_slice(&only(CHECK_OR_CALL));
            }
            river.policies.push(calm);
            for ways in [[0, 0], [0, 1], [1, 0]] {
                let sides = ways.map(Side::of);
                let values = river.values(sides).unwrap();
                assert_eq!(values.missing, [0.0; 2]);
                for (me, usual) in values.worth.into_iter().enumerate() {
                    let answer = river.compare(sides, me).unwrap();
                    assert!((usual - answer.usual).abs() < 1e-9, "{usual} {answer:?}");
                }
            }
        }
    }

    #[test]
    fn what_is_too_rare_to_be_asked_hardly_changes_the_answer() {
        for spot in rivers(&[1_500; 6], 90, 12) {
            let mut all = whole(spot.clone());
            let every = play(&mut all, -1.0, whims);
            for (least, difference) in [(1e-6, 2e-3), (1e-5, 2e-2)] {
                let mut river = whole(spot.clone());
                let asked = play(&mut river, least, whims);
                assert!(asked < every, "{asked} of {every}");
                for me in 0..2 {
                    let gains = [&all, &river].map(|river| {
                        let answer = river.answer(0, me).unwrap();
                        answer.best - answer.usual
                    });
                    assert!(
                        (gains[0] - gains[1]).abs() < difference * gains[0],
                        "{gains:?} with {asked} of {every}"
                    );
                }
            }
        }
    }

    /// Two players who only called until the river, with this pot and stacks in chips. The
    /// big blind is 20, or 50 after 24 hands.
    pub(super) fn heads_up(played: u64, pot: u64, behind: u64) -> Spot {
        heads_up_to(calm(5, played, pot, behind), pot)
    }

    /// The same from a game that has got there.
    pub(super) fn heads_up_to<const BOARD: usize>(game: Tournament, pot: u64) -> Spot<BOARD> {
        let seen = game.observation(game.current_actor().unwrap()).unwrap();
        let seen = Spot::seen(&seen, &TableMemory::new(), |_| false);
        let (mut spot, _) = seen.unwrap().unwrap();
        assert_eq!(spot.start.pot, pot);
        // Nobody asks what hands they may bring.
        spot.decisions.clear();
        spot
    }

    pub(super) fn calm(seed: u64, played: u64, pot: u64, behind: u64) -> Tournament {
        calm_until(5, seed, played, pot, behind)
    }

    /// The same until the board has so many cards.
    pub(super) fn calm_until(
        shown: usize,
        seed: u64,
        played: u64,
        pot: u64,
        behind: u64,
    ) -> Tournament {
        let stacks = vec![behind + pot / 2; 2];
        let config = TournamentConfig::default();
        let mut game =
            Tournament::new_with_stacks(config, vec![String::new(); 2], stacks, seed).unwrap();
        game.completed_hands = played;
        game.start_next_hand().unwrap();
        if pot > 40 {
            let seat = game.current_actor().unwrap();
            game.apply_action(seat, PlayerAction::RaiseTo(pot / 2))
                .unwrap();
        }
        loop {
            let seat = game.current_actor().unwrap();
            let seen = game.observation(seat).unwrap();
            if seen.board.len() == shown {
                return game;
            }
            let calm = action_at(&seen.legal_actions, CHECK_OR_CALL).unwrap();
            game.apply_action(seat, calm.action).unwrap();
        }
    }

    #[test]
    fn the_tree_has_the_size_that_was_expected() {
        let nodes = |limits| {
            let spot = heads_up(24, 600, 2_000);
            let river = River::new(spot, &[], limits, BOTH, 1, quick).unwrap();
            river.size()[0]
        };
        assert_eq!(nodes(Limits::OFFICIAL), 244);
        let all = usize::MAX;
        assert_eq!(
            nodes(Limits {
                sizes: all,
                all_in: all
            }),
            1_452
        );
    }

    /// What it takes to work out a river goes with the size of its tree, and no river of a
    /// tournament has a bigger one for whoever works it out: only the other one is limited.
    #[test]
    fn no_tree_of_a_player_is_bigger_than_this() {
        let whole = 9_000;
        let mut most = 0;
        for pot in [40, 80, 120, 200, 300, 600, 1_200, 2_400] {
            for behind in [400, 1_600, 4_000, 4_480] {
                if pot + 2 * behind > whole {
                    continue;
                }
                for roles in [[true, false], [false, true]] {
                    let spot = heads_up(0, pot, behind);
                    let river = River::new(spot, &[], Limits::OFFICIAL, roles, 1, quick);
                    most = most.max(river.unwrap().size()[0]);
                }
            }
        }
        assert_eq!(most, 516);
    }

    #[test]
    fn against_one_who_never_bets_nor_calls_the_two_win_the_whole_pot() {
        for (pot, behind) in [(40, 600), (240, 800), (400, 90)] {
            let mut river = whole(heads_up(0, pot, behind));
            play(&mut river, 0.0, |row| only(usize::from(!legal(row, 0))));
            let gains = [0, 1].map(|me| {
                let answer = river.answer(0, me).unwrap();
                answer.best - answer.usual
            });
            let expected = pot as f64 / 20.0;
            assert!((gains[0] + gains[1] - expected).abs() < 1e-9, "{gains:?}");
        }
    }

    #[test]
    fn against_one_who_always_calls_each_hand_makes_its_best_bet() {
        let mut spot = heads_up(0, 240, 800);
        spot.board = cards("Ks Qd 7h 4c 2s");
        let mut river = whole(spot);
        play(&mut river, 0.0, |_| only(CHECK_OR_CALL));
        let reach = vec![1.0 / PAIRS as f64; PAIRS];
        for me in 0..2 {
            // Nothing or all of these sizes, in chips, and the pot was 240.
            let mut total = 0.0;
            for pair in 0..PAIRS {
                let bets = [0.0, 20.0, 80.0, 120.0, 180.0, 240.0, 360.0, 480.0, 800.0];
                let worth = bets.map(|bet| {
                    let won = (120.0 + bet) / 20.0;
                    by_hand(&river, [won, 0.0, -won], &reach, pair)
                });
                total += worth.into_iter().fold(f64::MIN, f64::max) / 990.0;
            }
            let answer = river.answer(0, me).unwrap();
            assert!(
                (answer.best - total).abs() < 1e-9,
                "{} {total}",
                answer.best
            );
            assert!(answer.usual.abs() < 1e-9, "{}", answer.usual);
        }
    }

    #[test]
    fn three_strong_hands_and_nine_bluffs_win_half_a_pot_from_aces_that_fold_too_much() {
        // The bet of a pot is all that they have left.
        let mut spot = heads_up(0, 40, 40);
        spot.board = cards("Ks Qd 7h 4c 2s");
        let mut river = whole(spot);
        // So many of the pairs of those two ranks, all as likely.
        let range = |high: u8, low: u8, limit: usize| -> Vec<f64> {
            let ranks = |pair: &[Card; 2]| {
                let (one, other) = (pair[0].index() % 13, pair[1].index() % 13);
                (one.max(other), one.min(other))
            };
            let mut weights = vec![0.0; PAIRS];
            (0..PAIRS)
                .filter(|pair| ranks(&river.pairs[*pair]) == (high, low))
                .take(limit)
                .for_each(|pair| weights[pair] = 1.0);
            assert_eq!(weights.iter().sum::<f64>(), limit as f64);
            weights
        };
        let mut value = range(11, 11, 3);
        add(&mut value, &range(4, 3, 9));
        scale(&mut value);
        let mut aces = range(12, 12, 6);
        scale(&mut aces);
        // The aces check, fold 60 % to a pot, and to less so much less that it wins less.
        let odds = feature("pot_odds[0]");
        play(&mut river, 0.0, |row| {
            if !legal(row, 0) {
                return only(CHECK_OR_CALL);
            }
            let price = f32::from(row[odds]) / 255.0;
            let bet = price / (1.0 - 2.0 * price);
            let calls = if bet > 0.9 {
                0.4
            } else {
                (0.39 / bet).min(1.0)
            };
            let mut chances = [0.0; ACTION_COUNT];
            (chances[0], chances[1]) = (1.0 - calls, calls);
            chances
        });
        for me in 0..2 {
            let mut ranges = [value.clone(), aces.clone()];
            ranges.swap(0, me);
            let answer = with_hands(&river, &ranges, me);
            // Half a pot of two big blinds, after the one that it had put in.
            assert!(
                (answer.best + 1.0 - 0.5 * 2.0).abs() < 1e-6,
                "{}",
                answer.best
            );
            assert!(
                (answer.usual + 1.0 - 0.25 * 2.0).abs() < 1e-6,
                "{}",
                answer.usual
            );
        }
    }

    #[test]
    fn a_pot_bet_with_a_third_of_bluffs_is_as_good_to_call_as_to_fold() {
        // The bet is all that they have, so nobody can raise it.
        let mut spot = heads_up(0, 40, 40);
        spot.board = cards("Ks Qd 7h 4c 2s");
        let mut river = whole(spot);
        let board = cards_mask(&river.spot.board);
        let hands = |river: &River, texts: &[&str], share: f64| -> Vec<f64> {
            let chosen: Vec<CardMask> = texts
                .iter()
                .map(|text| cards_mask(&cards::<2>(text)))
                .collect();
            let pairs = river
                .pairs
                .iter()
                .map(|pair| chosen.contains(&cards_mask(pair)));
            pairs
                .map(|inside| f64::from(u8::from(inside)) * share / texts.len() as f64)
                .collect()
        };
        let mut bets = hands(&river, &["Kh Kd", "Kh Kc", "Kd Kc", "7s 7d"], 2.0 / 3.0);
        add(&mut bets, &hands(&river, &["6h 5h", "6d 5d"], 1.0 / 3.0));
        let aces = hands(&river, &["Ah Ad", "Ac As"], 1.0);
        assert!(
            evaluate(board | cards_mask(&cards::<2>("Ah Ad")))
                > evaluate(board | cards_mask(&cards::<2>("6h 5h")))
        );
        // Whoever speaks first bets it all; the other one folds, or calls.
        for calls in [0.0, 1.0] {
            play(&mut river, -1.0, |row| {
                let mut chances = [0.0; ACTION_COUNT];
                if legal(row, 0) {
                    (chances[0], chances[1]) = (1.0 - calls, calls);
                } else {
                    chances = only(ALL_IN);
                }
                chances
            });
            let answer = with_hands(&river, &[bets.clone(), aces.clone()], 1);
            // It has already put a big blind in, which is what it loses either way.
            assert!(
                (answer.best + 1.0).abs() < 1e-9 && (answer.usual + 1.0).abs() < 1e-9,
                "{answer:?}"
            );
            // If it could see the cards it would call the bluffs, and win two thirds of a pot.
            let seen = hands(&river, &["6h 5h", "6d 5d"], 1.0);
            let answer = with_hands(&river, &[seen, aces.clone()], 1);
            assert!(
                ((answer.best + 1.0) / 3.0 / 2.0 - 2.0 / 3.0).abs() < 1e-9,
                "{answer:?}"
            );
            river = whole(river.spot);
        }
    }

    fn feature(name: &str) -> usize {
        let names = poker_policy::features::feature_names();
        names.iter().position(|other| other == name).unwrap()
    }
}
