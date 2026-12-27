//! Lockstep tables, training rows and per-policy tallies.

use crate::kept::Kept;
use crate::settle::hand_equities;
use crate::{deep, full};
use poker_engine::{
    blind_level_for_hand, BaselineBot, BaselineStyle, Bot, HandState, LegalAction, Observation,
    PlayerAction, SeatState, Street, Tournament, TournamentConfig, TournamentStatus,
};
use poker_policy::absent_rule::takes_the_blinds;
use poker_policy::eval::{card_mask, category, evaluate, CardMask};
use poker_policy::features::{
    action_at, encode_with_strength, winnable_pot, ACTION_COUNT, CHECK_OR_CALL, FEATURE_COUNT,
    OPPONENT_SLOTS,
};
use poker_policy::icm::{stakes, MAX_SEATS};
use poker_policy::memory::TableMemory;
use poker_policy::strength::{Strength, StrengthTable, STRENGTH_LEN};
use poker_policy::styles::{SplitMix64, Style, REFERENCE_STYLES};
use poker_river::{duel, Decision};
use std::sync::Arc;

/// Bytes per opponent and for the acting seat in the critic-only view.
const PRIVILEGED_SLOT: usize = 4 + 2 * STRENGTH_LEN;
const PRIVILEGED_HERO: usize = 3;
pub const PRIVILEGED_COUNT: usize = PRIVILEGED_HERO + OPPONENT_SLOTS * PRIVILEGED_SLOT;
/// Decisions are grouped by street and size to normalise their advantages.
pub const GROUP_COUNT: usize = 32;
const SHARE_RUNOUTS: usize = 48;

/// Seat controllers: `0..` are network slots (0 is the learner), the rest are
/// scripted players.
pub type SeatCode = i8;
pub const CODE_COUNT: usize = 64;
const CODE_OFFSET: i32 = 32;
/// A fresh random [`Style`] for every tournament.
pub const RANDOM_STYLE: SeatCode = -20;
/// In a lineup, a seat where nobody sits. Its tables begin with fewer players.
pub const EMPTY: SeatCode = SeatCode::MIN + 1;
/// Shown instead of a seat code by a table that has played its quota.
pub const IDLE: SeatCode = SeatCode::MIN;
/// Shown instead of a raise if [`takes_the_blinds`] is not about the decision.
pub const NO_RAISE: u8 = u8::MAX;

/// Tally slot of a seat controller.
pub fn code_index(code: SeatCode) -> usize {
    (i32::from(code) + CODE_OFFSET) as usize
}

#[derive(Clone, Debug, PartialEq)]
pub struct Lineup {
    pub weight: f32,
    pub codes: [SeatCode; MAX_SEATS],
    /// They do not play tournaments but sessions of [`SESSION`] hands, where the chips are worth
    /// what they are: the blinds never go up, there are no prizes, and in the next hand everybody
    /// has chips again.
    pub cash: bool,
    /// What each player puts in before the blinds of every hand, in big blinds; or 0, if this
    /// lineup does not say that there is an ante. See [`Options::ante_share`].
    pub ante: f32,
}

/// Hands of a session. Their players stay in their seats, and remember what the others do.
pub const SESSION: u64 = 100;
/// Big blinds that each player begins each of those hands with, when they count as results.
const BUY_IN: u64 = 100;

#[derive(Clone, Debug, PartialEq)]
pub struct Options {
    /// Store the learner's decisions as training rows.
    pub collect: bool,
    /// Chance that a table starts from a random mid-tournament position.
    pub random_start: f32,
    /// Chance that a raise by anyone but the learner uses an in-between size,
    /// as people do, instead of one of the ten standard ones.
    pub odd_sizes: f32,
    /// Chance that a table plays with an ante for practice, of any size in [`ANTES`], if its
    /// lineup does not say that there is one.
    pub ante_share: f32,
    /// The networks that see a deep hand as [`deep`] shows it: a bit for the slot of each one.
    pub deep_patch: u32,
    /// Those that see a table of three to five without a tournament as [`full`] shows it.
    pub full_table: u32,
    /// Tournaments each table plays before it goes idle; 0 for no limit.
    ///
    /// Results must be read this way. Stopping every table at one moment would
    /// leave out the tournaments still being played, which are the long ones,
    /// and those are the ones that went well.
    pub quota: u32,
}

impl Default for Options {
    fn default() -> Self {
        Self {
            collect: true,
            random_start: 0.0,
            odd_sizes: 0.0,
            ante_share: 0.0,
            deep_patch: 0,
            full_table: 0,
            quota: 0,
        }
    }
}

/// The least and the most that each player puts in before the blinds at a table that has an ante
/// for practice, in big blinds. It is as often from 0.1 to 0.3 as from 0.3 to 1.
const ANTES: [f32; 2] = [0.1, 1.0];

/// Which rivers between two networks a simulator sets aside, for [`poker_river`], or which turns.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Watch {
    /// Chance of each one, drawn apart from the game so that it goes on just the same.
    pub probability: f32,
    pub seed: u64,
    /// Only those that a player with this code gets to.
    pub code: SeatCode,
    /// Whether the one with code 0 plays with [`takes_the_blinds`]. What a rule decides says
    /// nothing of the cards.
    pub absent_rule: bool,
    /// Whether it is about the turns.
    pub turns: bool,
}

impl Watch {
    /// How many cards the board has when what is set aside begins.
    fn shown(&self) -> usize {
        5 - usize::from(self.turns)
    }
}

/// What a table counts while its rivers are watched, or its turns.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Watched {
    /// Hands that each code was dealt, and rivers that it began against a single network,
    /// both with chips. They are counted by player, as in [`Tally`].
    pub hands: [u32; CODE_COUNT],
    pub duels: [u32; CODE_COUNT],
    /// Rivers of more players that came down to two of those later on.
    pub reduced: u32,
}

impl Default for Watched {
    fn default() -> Self {
        Self {
            hands: [0; CODE_COUNT],
            duels: [0; CODE_COUNT],
            reduced: 0,
        }
    }
}

/// Finished decisions, contiguous per seat and hand and in playing order.
#[derive(Default)]
pub struct Batch {
    pub features: Vec<u8>,
    pub privileged: Vec<u8>,
    pub action: Vec<u8>,
    pub log_probability: Vec<f32>,
    /// Prize-equity change of the whole hand, in big blinds.
    pub result: Vec<f32>,
    /// Size of the decision in big blinds; see [`typical_swing`].
    pub scale: Vec<f32>,
    pub group: Vec<u8>,
    /// Set on the seat's last decision of the hand.
    pub last: Vec<u8>,
}

impl Batch {
    pub fn rows(&self) -> usize {
        self.action.len()
    }

    pub fn clear(&mut self) {
        self.features.clear();
        self.privileged.clear();
        self.action.clear();
        self.log_probability.clear();
        self.result.clear();
        self.scale.clear();
        self.group.clear();
        self.last.clear();
    }
}

pub const TALLY_FIELDS: usize = 16;

/// Results of one seat controller within one lineup.
#[derive(Clone, Copy, Default, Debug)]
pub struct Tally {
    pub tournaments: f64,
    pub prize: f64,
    pub prize_squared: f64,
    pub wins: f64,
    pub cashes: f64,
    pub hands: f64,
    /// Prize equity won per hand, in big blinds, with all-in luck averaged out.
    pub gain: f64,
    pub gain_squared: f64,
    pub entered: f64,
    pub raised: f64,
    pub jammed: f64,
    pub later_actions: f64,
    pub later_bets: f64,
    pub faced_bet: f64,
    pub folded_to_bet: f64,
    pub decisions: f64,
}

impl Tally {
    pub fn as_array(&self) -> [f64; TALLY_FIELDS] {
        [
            self.tournaments,
            self.prize,
            self.prize_squared,
            self.wins,
            self.cashes,
            self.hands,
            self.gain,
            self.gain_squared,
            self.entered,
            self.raised,
            self.jammed,
            self.later_actions,
            self.later_bets,
            self.faced_bet,
            self.folded_to_bet,
            self.decisions,
        ]
    }

    fn add(&mut self, other: &Self) {
        self.tournaments += other.tournaments;
        self.prize += other.prize;
        self.prize_squared += other.prize_squared;
        self.wins += other.wins;
        self.cashes += other.cashes;
        self.hands += other.hands;
        self.gain += other.gain;
        self.gain_squared += other.gain_squared;
        self.entered += other.entered;
        self.raised += other.raised;
        self.jammed += other.jammed;
        self.later_actions += other.later_actions;
        self.later_bets += other.later_bets;
        self.faced_bet += other.faced_bet;
        self.folded_to_bet += other.folded_to_bet;
        self.decisions += other.decisions;
    }
}

enum Scripted {
    Baseline(BaselineBot),
    Style(Style),
}

fn scripted(code: SeatCode, random: &mut SplitMix64) -> Option<Scripted> {
    let baseline = |style, random: &mut SplitMix64| {
        Some(Scripted::Baseline(BaselineBot::new(
            style,
            random.next_u64(),
        )))
    };
    match code {
        0.. => None,
        -1 => baseline(BaselineStyle::Random, random),
        -2 => baseline(BaselineStyle::Nit, random),
        -3 => baseline(BaselineStyle::Tag, random),
        -4 => baseline(BaselineStyle::Lag, random),
        -5 => baseline(BaselineStyle::CallingStation, random),
        -6 => baseline(BaselineStyle::Shove, random),
        -16..=-11 => Some(Scripted::Style(REFERENCE_STYLES[(-11 - code) as usize].1)),
        _ => Some(Scripted::Style(Style::random(random))),
    }
}

/// Whether a seat code has a controller behind it.
pub fn is_known_code(code: SeatCode) -> bool {
    matches!(code, 0..=31 | -6..=-1 | -16..=-11 | RANDOM_STYLE)
}

#[derive(Clone, Copy)]
struct Row {
    seat: u8,
    action: u8,
    group: u8,
    log_probability: f32,
    scale: f32,
}

struct Env {
    random: SplitMix64,
    game: Tournament,
    /// The one that the game was made with.
    seed: u64,
    memory: TableMemory,
    lineup: usize,
    /// Players of the lineup. A random start may have fewer: the others are already out.
    places: usize,
    cash: bool,
    /// What each player puts in before the blinds, in big blinds.
    ante: f32,
    /// Hands of this session, and big blinds that each seat has won in it.
    dealt: u64,
    won: [f64; MAX_SEATS],
    finished: u32,
    /// Standard starts count towards tournament results; random ones do not.
    standard: bool,
    codes: [SeatCode; MAX_SEATS],
    players: [Option<Scripted>; MAX_SEATS],
    strengths: [[Option<Strength>; 4]; MAX_SEATS],
    before: [f64; MAX_SEATS],
    /// Prize value of one big blind for each seat, so that every hand is
    /// learned on the same scale whatever the level.
    unit: [f64; MAX_SEATS],
    hand_open: bool,
    /// Hands that it has dealt in all its tournaments.
    hands: u32,
    rows: Vec<Row>,
    row_bytes: Vec<u8>,
    seat: usize,
    group: u8,
    scale: f32,
    /// What the pending seat may do, kept from the observation it was shown.
    options: Vec<LegalAction>,
    limits: RaiseLimits,
    runouts: Runouts,
    river: RiverWatch,
}

/// What one table keeps to set rivers aside.
struct RiverWatch {
    table: usize,
    random: SplitMix64,
    /// Decisions of the networks before the river of this hand.
    decisions: Vec<Decision>,
    /// Whether this river has begun with too many players, and whether it is counted.
    crowded: bool,
    counted: bool,
    /// Whether the last river set aside is that of the hand being played.
    open: bool,
    seen: Watched,
}

#[derive(Clone, Copy, Default)]
struct RaiseLimits {
    current_bet: u64,
    minimum: Option<u64>,
    maximum: u64,
}

impl RaiseLimits {
    fn of(observation: &Observation) -> Self {
        Self {
            current_bet: observation.current_bet,
            minimum: observation.minimum_raise_to,
            maximum: observation.maximum_raise_to,
        }
    }
}

/// Showdown values of every dealt hand on sampled runouts of one street, so
/// that all decisions of the street share the same evaluation work.
#[derive(Clone)]
struct Runouts {
    /// Board length these values belong to, if any.
    board_len: Option<usize>,
    count: usize,
    values: [[u32; SHARE_RUNOUTS]; MAX_SEATS],
}

impl Default for Runouts {
    fn default() -> Self {
        Self {
            board_len: None,
            count: 0,
            values: [[0; SHARE_RUNOUTS]; MAX_SEATS],
        }
    }
}

/// What is played for at a table.
struct Format {
    config: TournamentConfig,
    payouts: Vec<f64>,
}

impl Format {
    /// A tournament that begins with some number of players: each of them pays the same entry,
    /// and the prizes are always the same part of what they have paid.
    fn tournament(places: usize) -> Self {
        let mut config = TournamentConfig::default();
        for prize in &mut config.payouts {
            *prize = *prize * places as u64 / MAX_SEATS as u64;
        }
        Self::with(config)
    }

    /// No tournament. With a single prize, whoever has a part of the chips has that part of the
    /// prize. Between two players the two prizes of a tournament say the same, and that is what
    /// the networks have seen.
    fn cash(places: usize) -> Self {
        let mut config = Self::tournament(places).config;
        if places > 2 {
            config.payouts = vec![config.payouts.iter().sum()];
        }
        Self::with(config)
    }

    fn with(config: TournamentConfig) -> Self {
        Self {
            payouts: config.payouts.iter().map(|prize| *prize as f64).collect(),
            config,
        }
    }
}

struct Shared {
    /// Tournaments and what is not one, by the number of players that a table begins with.
    formats: [[Format; MAX_SEATS + 1]; 2],
    lineups: Vec<Lineup>,
    options: Options,
    watch: Option<Watch>,
    table: Arc<StrengthTable>,
}

/// Mutable outputs owned by one worker thread.
struct Outputs<'a> {
    features: &'a mut [u8],
    privileged: &'a mut [u8],
    policy: &'a mut [SeatCode],
    blinds: &'a mut [u8],
    punished: &'a mut [u8],
    batch: &'a mut Batch,
    tallies: &'a mut [Tally],
    spots: &'a mut Vec<Kept>,
    turns: &'a mut Vec<Kept<4>>,
}

const ROW_BYTES: usize = FEATURE_COUNT + PRIVILEGED_COUNT;

impl Env {
    fn new(table: usize, seed: u64, shared: &Shared) -> Self {
        let mut env = Self {
            random: SplitMix64(seed),
            game: Tournament::new(
                TournamentConfig::default(),
                vec![String::new(); MAX_SEATS],
                0,
            )
            .expect("the default preset is valid"),
            memory: TableMemory::new(),
            seed: 0,
            lineup: 0,
            places: MAX_SEATS,
            cash: false,
            ante: 0.0,
            dealt: 0,
            won: [0.0; MAX_SEATS],
            finished: 0,
            standard: true,
            codes: [0; MAX_SEATS],
            players: Default::default(),
            strengths: Default::default(),
            before: [0.0; MAX_SEATS],
            unit: [1.0; MAX_SEATS],
            hand_open: false,
            hands: 0,
            rows: Vec::with_capacity(32),
            row_bytes: Vec::with_capacity(32 * ROW_BYTES),
            seat: 0,
            group: 0,
            scale: 1.0,
            options: Vec::with_capacity(ACTION_COUNT),
            limits: RaiseLimits::default(),
            runouts: Runouts::default(),
            river: RiverWatch {
                table,
                random: SplitMix64(0),
                decisions: Vec::new(),
                crowded: false,
                counted: false,
                open: false,
                seen: Watched::default(),
            },
        };
        env.reset(shared);
        env
    }

    fn format<'shared>(&self, shared: &'shared Shared) -> &'shared Format {
        &shared.formats[usize::from(self.cash)][self.places]
    }

    fn reset(&mut self, shared: &Shared) {
        let total: f32 = shared.lineups.iter().map(|lineup| lineup.weight).sum();
        let mut ticket = self.random.unit() * total;
        self.lineup = shared
            .lineups
            .iter()
            .position(|lineup| {
                ticket -= lineup.weight;
                ticket < 0.0
            })
            .unwrap_or(0);
        self.standard = self.random.unit() >= shared.options.random_start;
        let lineup = &shared.lineups[self.lineup];
        self.cash = lineup.cash;
        self.ante = lineup.ante;
        if self.ante == 0.0 && shared.options.ante_share > 0.0 {
            self.ante = practice_ante(&mut self.random, shared.options.ante_share);
        }
        (self.dealt, self.won) = (0, [0.0; MAX_SEATS]);
        let mut chosen = lineup.codes.to_vec();
        chosen.retain(|code| *code != EMPTY);
        self.places = chosen.len();
        let seats = if self.standard || self.cash {
            self.places
        } else {
            2 + self.random.below(self.places - 1)
        };
        // With fewer seats, keep turning until a network is still at the table: the one that
        // learns, if the table is small from the start.
        let network = |code: &SeatCode| *code >= 0 && (self.places == MAX_SEATS || *code == 0);
        loop {
            let turn = self.random.below(self.places);
            self.codes = [EMPTY; MAX_SEATS];
            for (seat, code) in self.codes[..self.places].iter_mut().enumerate() {
                *code = chosen[(seat + turn) % self.places];
            }
            if self.codes[..seats].iter().any(network) || !chosen.iter().any(network) {
                break;
            }
        }
        self.players = Default::default();
        for (player, code) in self.players.iter_mut().zip(&self.codes[..self.places]) {
            *player = scripted(*code, &mut self.random);
        }
        let names = vec![String::new(); seats];
        self.seed = self.random.next_u64();
        let config = self.format(shared).config.clone();
        self.game = if self.standard || self.cash {
            Tournament::new(config, names, self.seed)
        } else {
            let chips = config.initial_stack * self.places as u64;
            let stacks = random_stacks(&mut self.random, seats, chips);
            Tournament::new_with_stacks(config, names, stacks, self.seed)
        }
        .expect("generated tables are valid");
        if !self.standard && !self.cash {
            // Short-handed play happens late; two players with 200 big blinds
            // each would only teach a game this structure never reaches.
            let missing = self.places - seats;
            let played = missing * 9 + self.random.below(48 + missing * 7);
            self.game.completed_hands = played as u64;
        }
        self.memory = TableMemory::new();
        self.hand_open = false;
        self.rows.clear();
        self.row_bytes.clear();
    }

    fn is_idle(&self, shared: &Shared) -> bool {
        shared.options.quota != 0 && self.finished >= shared.options.quota
    }

    /// Plays scripted seats until a network has to decide.
    fn advance(&mut self, shared: &Shared, slot: usize, out: &mut Outputs<'_>) {
        loop {
            let Some(seat) = self.game.current_actor() else {
                if self.hand_open {
                    self.finish_hand(shared, out);
                    let network_alive = (0..self.game.players.len())
                        .any(|seat| self.codes[seat] >= 0 && !self.game.players[seat].eliminated);
                    let watching = self.codes.iter().any(|code| *code >= 0);
                    let over = if self.cash {
                        self.dealt == SESSION
                    } else {
                        self.game.status == TournamentStatus::Complete
                            || (watching && !network_alive)
                    };
                    if over {
                        self.finish_tournament(shared, out);
                        self.finished += 1;
                        if self.is_idle(shared) {
                            out.policy[slot] = IDLE;
                            return;
                        }
                        self.reset(shared);
                    }
                }
                self.begin_hand(shared);
                continue;
            };
            let observation = self.game.observation(seat).expect("the actor can observe");
            if let Some(watch) = &shared.watch {
                self.watch_river(watch, &observation, out);
            }
            let code = self.codes[seat];
            if code >= 0 {
                self.present(shared, seat, observation, slot, out);
                return;
            }
            let action = self.scripted_action(shared, seat, &observation);
            self.apply(shared, seat, RaiseLimits::of(&observation), action);
        }
    }

    /// Nobody goes home from a game that is no tournament: they all bring chips again. Each hand
    /// is the first one for the network, that would take any other for one with higher blinds.
    fn bring_chips(&mut self) {
        self.dealt += 1;
        let game = &mut self.game;
        let brought = if self.standard {
            [BUY_IN as f32; MAX_SEATS]
        } else {
            practice_stacks(&mut self.random, game.players.len())
        };
        let big_blind = game.config.blind_levels[0].big_blind;
        game.completed_hands = 0;
        for player in &mut game.players {
            player.stack = (big_blind as f32 * brought[player.seat]) as u64;
            (player.eliminated, player.place, player.prize) = (false, None, 0);
        }
        game.total_chips = game.players.iter().map(|player| player.stack).sum();
        game.finish_order.clear();
        game.status = TournamentStatus::BetweenHands;
    }

    fn begin_hand(&mut self, shared: &Shared) {
        if self.cash {
            self.bring_chips();
        }
        let seats = self.game.players.len();
        let mut stacks = [0.0; MAX_SEATS];
        for player in &self.game.players {
            stacks[player.seat] = player.stack as f64;
        }
        if self.ante > 0.0 {
            // It goes up with the blinds, and it is never less than a chip.
            let (_, blinds) = blind_level_for_hand(&self.game.config, self.game.completed_hands)
                .expect("the default preset has blinds");
            let chips = (self.ante * blinds.big_blind as f32).round();
            self.game.config.ante = chips.max(1.0) as u64;
        }
        self.game.start_next_hand().expect("a live table deals");
        let big_blind = self
            .game
            .privileged_hand()
            .map_or(1.0, |hand| hand.big_blind as f64);
        let payouts = &self.format(shared).payouts;
        [self.before, self.unit] = stakes(&stacks[..seats], payouts, big_blind);
        self.strengths = Default::default();
        self.runouts.board_len = None;
        self.hand_open = true;
        self.hands += 1;
        self.river.decisions.clear();
        self.river.crowded = false;
        self.river.counted = false;
        self.river.open = false;
    }

    /// Counts the rivers that two networks play alone, and sets some aside as they begin.
    fn watch_river(&mut self, watch: &Watch, seen: &Observation, out: &mut Outputs<'_>) {
        if seen.board.len() < watch.shown() || self.river.counted {
            return;
        }
        let networks = duel(seen).filter(|seats| seats.iter().all(|seat| self.codes[*seat] >= 0));
        let Some(seats) = networks else {
            self.river.crowded = true;
            return;
        };
        self.river.counted = true;
        if self.river.crowded {
            self.river.seen.reduced += 1;
            return;
        }
        for seat in seats {
            self.river.seen.duels[code_index(self.codes[seat])] += 1;
        }
        if seats.iter().any(|seat| self.codes[*seat] == watch.code)
            && self.river.random.unit() < watch.probability
        {
            self.river.open = if watch.turns {
                self.keep(seen, out.turns)
            } else {
                self.keep(seen, out.spots)
            };
        }
    }

    fn keep<const BOARD: usize>(&self, seen: &Observation, to: &mut Vec<Kept<BOARD>>) -> bool {
        let kept = Kept::new(
            seen,
            self.game.privileged_hand().expect("a hand is open"),
            &self.memory,
            self.codes,
            &self.river.decisions,
            self.river.table,
        );
        let open = kept.is_some();
        to.extend(kept);
        open
    }

    fn strength(&mut self, shared: &Shared, seat: usize) -> Strength {
        let hand = self.game.privileged_hand().expect("a hand is open");
        let street = hand.board.len().saturating_sub(2);
        if let Some(strength) = self.strengths[seat][street] {
            return strength;
        }
        let hole = hand.players[seat]
            .hole_cards
            .expect("the seat was dealt in");
        let strength = shared
            .table
            .hand_strength(hole, &hand.board)
            .expect("engine cards are distinct");
        self.strengths[seat][street] = Some(strength);
        strength
    }

    fn present(
        &mut self,
        shared: &Shared,
        seat: usize,
        observation: Observation,
        slot: usize,
        out: &mut Outputs<'_>,
    ) {
        let strength = self.strength(shared, seat);
        let features: &mut [u8; FEATURE_COUNT] = (&mut out.features
            [slot * FEATURE_COUNT..(slot + 1) * FEATURE_COUNT])
            .try_into()
            .expect("slot width");
        let code = self.codes[seat] as u32;
        let is_one = |codes: u32| codes.checked_shr(code).unwrap_or(0) & 1 == 1;
        let full = (self.cash && is_one(shared.options.full_table))
            .then(|| full::seated(&observation, &self.memory))
            .flatten();
        let (seen, memory) = full.as_ref().map_or((&observation, &self.memory), |full| {
            (&full.observation, &full.memory)
        });
        let deep = is_one(shared.options.deep_patch)
            .then(|| deep::shown(seen))
            .flatten();
        match &deep {
            Some(shown) => shown.encode(memory, &strength, features),
            None => encode_with_strength(seen, memory, &strength, features),
        }
        .expect("engine observations are encodable");
        out.policy[slot] = self.codes[seat];
        out.blinds[slot] =
            takes_the_blinds(&observation, &self.memory).map_or(NO_RAISE, |raise| raise as u8);
        out.punished[slot] = self.memory.seat(seat).punished.min(u8::MAX.into()) as u8;
        self.seat = seat;
        self.scale = typical_swing(&observation);
        let size = ((self.scale / 1.5).max(1.0).log2() as usize).min(7);
        let street = observation.board.len().saturating_sub(2);
        self.group = (street * 8 + size) as u8;
        if self.codes[seat] == 0 && shared.options.collect {
            let privileged =
                &mut out.privileged[slot * PRIVILEGED_COUNT..(slot + 1) * PRIVILEGED_COUNT];
            self.write_privileged(shared, seat, privileged);
        }
        self.limits = RaiseLimits::of(&observation);
        self.options = deep.map_or(observation.legal_actions, |shown| shown.options);
    }

    /// Critic-only view: who is really ahead, now and on the coming board.
    fn write_privileged(&mut self, shared: &Shared, hero: usize, output: &mut [u8]) {
        output.fill(0);
        let hand = self.game.privileged_hand().expect("a hand is open");
        let seats = hand.players.len();
        let mut holes = [0; MAX_SEATS];
        let mut live = [false; MAX_SEATS];
        for player in &hand.players {
            if let Some([first, second]) = player.hole_cards {
                holes[player.seat] = card_mask(first.index()) | card_mask(second.index());
                live[player.seat] = matches!(player.state, SeatState::InHand | SeatState::AllIn);
            }
        }
        let board = hand
            .board
            .iter()
            .fold(0, |mask, card| mask | card_mask(card.index()));
        let final_board = coming_board(hand);
        if self.runouts.board_len != Some(hand.board.len()) {
            self.runouts
                .sample(&mut self.random, board, hand.board.len(), &holes);
        }
        let shares = self.runouts.shares(&live, hero);
        let value = |seat: usize| evaluate(final_board | holes[seat]);
        let mine = value(hero);
        let best_other = (0..seats)
            .filter(|seat| *seat != hero && live[*seat])
            .map(value)
            .max()
            .unwrap_or(0);
        let byte = |share: f32| (share.clamp(0.0, 1.0) * 255.0).round() as u8;
        output[0] = byte(shares[hero]);
        output[1] = match mine.cmp(&best_other) {
            std::cmp::Ordering::Greater => 255,
            std::cmp::Ordering::Equal => 128,
            std::cmp::Ordering::Less => 0,
        };
        output[2] = byte(category(mine) as f32 / 8.0);
        let dealt: [bool; MAX_SEATS] = std::array::from_fn(|seat| seat < seats && holes[seat] != 0);
        let mut cursor = PRIVILEGED_HERO;
        for rival in (1..seats).map(|offset| (hero + offset) % seats) {
            if !dealt[rival] {
                continue;
            }
            if live[rival] {
                let theirs = value(rival);
                let strength = self.strength(shared, rival);
                let hole = self.game.privileged_hand().expect("a hand is open").players[rival]
                    .hole_cards
                    .expect("the seat was dealt in");
                let preflop = poker_policy::strength::hand_strength(hole, &[])
                    .expect("engine cards are distinct");
                let slot = &mut output[cursor..cursor + PRIVILEGED_SLOT];
                slot[0] = byte(shares[rival]);
                slot[1] = 255 * u8::from(mine > theirs);
                slot[2] = 255 * u8::from(mine == theirs);
                slot[3] = byte(category(theirs) as f32 / 8.0);
                slot[4..4 + STRENGTH_LEN].copy_from_slice(&strength);
                slot[4 + STRENGTH_LEN..].copy_from_slice(&preflop);
            }
            cursor += PRIVILEGED_SLOT;
        }
    }

    fn scripted_action(
        &mut self,
        shared: &Shared,
        seat: usize,
        observation: &Observation,
    ) -> PlayerAction {
        if matches!(self.players[seat], Some(Scripted::Style(_))) {
            let strength = self.strength(shared, seat);
            let Some(Scripted::Style(style)) = &self.players[seat] else {
                unreachable!("checked above");
            };
            return style
                .choose(observation, &strength, &mut self.random)
                .action;
        }
        match &mut self.players[seat] {
            Some(Scripted::Baseline(bot)) => bot.decide(observation).action,
            _ => unreachable!("scripted seats have a controller"),
        }
    }

    fn apply(&mut self, shared: &Shared, seat: usize, limits: RaiseLimits, action: PlayerAction) {
        let action = match action {
            PlayerAction::RaiseTo(target)
                if self.codes[seat] != 0
                    && self.random.unit() < shared.options.odd_sizes
                    && target < limits.maximum =>
            {
                let added = target.saturating_sub(limits.current_bet) as f32;
                let nudged = limits.current_bet + (added * self.random.between(0.8, 1.3)) as u64;
                let minimum = limits.minimum.unwrap_or(target);
                // Leaving crumbs behind is never what a person means.
                if nudged as f32 > 0.92 * limits.maximum as f32 {
                    PlayerAction::RaiseTo(limits.maximum)
                } else {
                    PlayerAction::RaiseTo(nudged.max(minimum))
                }
            }
            other => other,
        };
        self.game
            .apply_action(seat, action)
            .expect("advertised actions are legal");
    }

    /// Applies the network's choice for the pending seat.
    fn act(
        &mut self,
        shared: &Shared,
        slot: usize,
        action: u8,
        log_probability: f32,
        out: &Outputs<'_>,
    ) -> bool {
        let seat = self.seat;
        if let Some(watch) = &shared.watch {
            let hand = self.game.privileged_hand().expect("a hand is open");
            let ruled = watch.absent_rule && self.codes[seat] == 0 && out.blinds[slot] != NO_RAISE;
            if hand.board.len() < watch.shown() && !ruled {
                self.river.decisions.push(Decision {
                    seat,
                    action,
                    shown: hand.board.len(),
                    features: out.features[slot * FEATURE_COUNT..(slot + 1) * FEATURE_COUNT]
                        .try_into()
                        .expect("slot width"),
                });
            }
        }
        let chosen = action_at(&self.options, usize::from(action));
        let legal = chosen.is_some();
        let choice = chosen
            .or_else(|| action_at(&self.options, CHECK_OR_CALL))
            .expect("check or call is always available")
            .action;
        if self.codes[seat] == 0 && shared.options.collect {
            self.rows.push(Row {
                seat: seat as u8,
                action,
                group: self.group,
                log_probability,
                scale: self.scale,
            });
            self.row_bytes
                .extend_from_slice(&out.features[slot * FEATURE_COUNT..(slot + 1) * FEATURE_COUNT]);
            self.row_bytes.extend_from_slice(
                &out.privileged[slot * PRIVILEGED_COUNT..(slot + 1) * PRIVILEGED_COUNT],
            );
        }
        self.apply(shared, seat, self.limits, choice);
        legal
    }

    fn finish_hand(&mut self, shared: &Shared, out: &mut Outputs<'_>) {
        self.hand_open = false;
        if let Some(mut betting) = self.game.completed_betting() {
            if self.cash {
                // They are all the first one for the network, and a repeated hand is not
                // remembered.
                betting.hand_number = self.dealt;
            }
            self.memory.record(&betting);
        }
        let hand = self.game.privileged_hand().expect("a hand just ended");
        let payouts = &shared.formats[usize::from(self.cash)][self.places].payouts;
        let after = hand_equities(hand, payouts, &mut self.random);
        let mut gains = [0.0f64; MAX_SEATS];
        for player in &hand.players {
            let seat = player.seat;
            if player.stack_at_start == 0 {
                continue;
            }
            self.won[seat] +=
                (player.stack as f64 - player.stack_at_start as f64) / hand.big_blind as f64;
            gains[seat] = (after[seat] - self.before[seat]) / self.unit[seat];
            let tally = &mut out.tallies[self.lineup * CODE_COUNT + code_index(self.codes[seat])];
            tally.hands += 1.0;
            tally.gain += gains[seat];
            tally.gain_squared += gains[seat] * gains[seat];
            if shared.watch.is_some() {
                self.river.seen.hands[code_index(self.codes[seat])] += 1;
            }
        }
        if self.river.open {
            let turns = shared.watch.is_some_and(|watch| watch.turns);
            if turns {
                end(out.turns, self.river.table, &gains);
            } else {
                end(out.spots, self.river.table, &gains);
            }
        }
        if self.rows.is_empty() {
            return;
        }
        for (seat, gain) in gains.iter().enumerate() {
            let mut previous = None;
            for (index, row) in self.rows.iter().enumerate() {
                if usize::from(row.seat) != seat {
                    continue;
                }
                let bytes = &self.row_bytes[index * ROW_BYTES..(index + 1) * ROW_BYTES];
                out.batch
                    .features
                    .extend_from_slice(&bytes[..FEATURE_COUNT]);
                out.batch
                    .privileged
                    .extend_from_slice(&bytes[FEATURE_COUNT..]);
                out.batch.action.push(row.action);
                out.batch.log_probability.push(row.log_probability);
                out.batch.result.push(*gain as f32);
                out.batch.scale.push(row.scale);
                out.batch.group.push(row.group);
                out.batch.last.push(0);
                previous = Some(out.batch.last.len() - 1);
            }
            if let Some(last) = previous {
                out.batch.last[last] = 1;
            }
        }
        self.rows.clear();
        self.row_bytes.clear();
    }

    fn finish_tournament(&mut self, shared: &Shared, out: &mut Outputs<'_>) {
        for player in &self.game.players {
            let seat = player.seat;
            let tally = &mut out.tallies[self.lineup * CODE_COUNT + code_index(self.codes[seat])];
            let read = self.memory.seat(seat);
            tally.entered += f64::from(read.entered);
            tally.raised += f64::from(read.raised);
            tally.jammed += f64::from(read.jammed);
            tally.later_actions += f64::from(read.later_actions);
            tally.later_bets += f64::from(read.later_bets);
            tally.faced_bet += f64::from(read.faced_bet);
            tally.folded_to_bet += f64::from(read.folded_to_bet);
            // Tables stop once no network is left, so only networks have a
            // finishing place that is always known.
            if !self.standard || self.codes[seat] < 0 {
                continue;
            }
            let prize = if self.cash {
                // What a session leaves, for 100 of what a player brings to a hand.
                self.game.config.entry_fee as f64 * (1.0 + self.won[seat] / BUY_IN as f64)
            } else {
                player
                    .place
                    .and_then(|place| self.format(shared).payouts.get(place - 1))
                    .copied()
                    .unwrap_or(0.0)
            };
            tally.tournaments += 1.0;
            tally.prize += prize;
            tally.prize_squared += prize * prize;
            let place = player.place.filter(|_| !self.cash);
            tally.wins += f64::from(u8::from(place == Some(1)));
            tally.cashes += f64::from(u8::from(place.is_some() && prize > 0.0));
        }
    }
}

/// Roughly how much a decision can move a stack, in big blinds: the pot after
/// a call plus a tenth of what could still go in. Values and advantages are
/// learned relative to it, so deep and short stacks look alike to the critic.
fn typical_swing(observation: &Observation) -> f32 {
    let hero = &observation.players[observation.acting_seat];
    let call = observation.to_call.min(hero.stack);
    let covered = observation
        .players
        .iter()
        .filter(|player| {
            player.seat != hero.seat && matches!(player.state, SeatState::InHand | SeatState::AllIn)
        })
        .map(|player| {
            (player.stack + player.street_contribution).saturating_sub(hero.street_contribution)
        })
        .max()
        .unwrap_or(0);
    let behind = hero.stack.min(covered);
    ((winnable_pot(observation) + call) as f32 + 0.1 * behind as f32) / observation.big_blind as f32
}

/// Big blinds that each player brings to a hand of a session that is only for practice. What
/// tournaments hardly ever show is a few players with many chips, so it is most of it: in three
/// hands of ten they all bring as many, from 50 to 125; in another three, from 125 to 300; and in
/// the others each brings its own, from 10 to 300, but two of them at least 100.
fn practice_stacks(random: &mut SplitMix64, seats: usize) -> [f32; MAX_SEATS] {
    match random.below(10) {
        0..3 => [log_between(random, 50.0, 125.0); MAX_SEATS],
        3..6 => [log_between(random, 125.0, 300.0); MAX_SEATS],
        _ => {
            let mut stacks = [0.0; MAX_SEATS].map(|_: f32| log_between(random, 10.0, 300.0));
            let one = random.below(seats);
            for seat in [one, (one + 1 + random.below(seats - 1)) % seats] {
                stacks[seat] = log_between(random, 100.0, 300.0);
            }
            stacks
        }
    }
}

/// What each player of a table puts in before the blinds, in big blinds, or 0 if they put nothing.
fn practice_ante(random: &mut SplitMix64, share: f32) -> f32 {
    if random.unit() < share {
        log_between(random, ANTES[0], ANTES[1])
    } else {
        0.0
    }
}

/// A size as often from 50 to 100 as from 100 to 200.
fn log_between(random: &mut SplitMix64, low: f32, high: f32) -> f32 {
    low * (high / low).powf(random.unit())
}

/// Splits the chips in play into anything from even to very lopsided stacks.
fn random_stacks(random: &mut SplitMix64, seats: usize, chips: u64) -> Vec<u64> {
    const SMALLEST: u64 = 40;
    let spread = random.between(0.2, 1.8);
    let weights: Vec<f32> = (0..seats)
        .map(|_| (-(1.0 - random.unit()).ln()).max(1e-3).powf(spread))
        .collect();
    let total: f32 = weights.iter().sum();
    let free = chips - SMALLEST * seats as u64;
    let mut stacks: Vec<u64> = weights
        .iter()
        .map(|weight| SMALLEST + (free as f32 * weight / total) as u64)
        .collect();
    let assigned: u64 = stacks.iter().sum();
    if assigned <= chips {
        stacks[0] += chips - assigned;
    } else {
        let largest = (0..seats).max_by_key(|seat| stacks[*seat]).unwrap_or(0);
        stacks[largest] -= assigned - chips;
    }
    stacks
}

/// What the hand gave to the two of the last river set aside at a table, or of the last turn.
fn end<const BOARD: usize>(kept: &mut [Kept<BOARD>], table: usize, gains: &[f64; MAX_SEATS]) {
    let kept = kept.iter_mut().rev().find(|kept| kept.table == table);
    let kept = kept.expect("this one was set aside");
    kept.gains = kept.spot.seats.map(|seat| gains[seat]);
}

/// The board this hand will show if it goes to the river.
fn coming_board(hand: &HandState) -> CardMask {
    let mut mask = hand
        .board
        .iter()
        .fold(0, |mask, card| mask | card_mask(card.index()));
    let mut cursor = hand.deck_cursor;
    let mut street = hand.street;
    loop {
        // One card is burned before each street.
        let (count, next) = match street {
            Street::Preflop => (3, Street::Flop),
            Street::Flop => (1, Street::Turn),
            Street::Turn => (1, Street::River),
            Street::River | Street::Complete => return mask,
        };
        for card in &hand.deck[cursor + 1..cursor + 1 + count] {
            mask |= card_mask(card.index());
        }
        cursor += 1 + count;
        street = next;
    }
}

impl Runouts {
    fn sample(
        &mut self,
        random: &mut SplitMix64,
        board: CardMask,
        board_len: usize,
        holes: &[CardMask; MAX_SEATS],
    ) {
        let dead = holes.iter().fold(board, |mask, hole| mask | hole);
        let mut deck = [0u8; 52];
        let mut size = 0;
        for card in 0..52u8 {
            if dead & card_mask(card) == 0 {
                deck[size] = card;
                size += 1;
            }
        }
        let missing = 5 - board_len;
        let mut boards = [0; SHARE_RUNOUTS];
        self.count = match missing {
            0 => {
                boards[0] = board;
                1
            }
            1 => {
                for (target, card) in boards.iter_mut().zip(&deck[..size]) {
                    *target = board | card_mask(*card);
                }
                size.min(SHARE_RUNOUTS)
            }
            _ => {
                for target in &mut boards {
                    *target = board;
                    for drawn in 0..missing {
                        let pick = drawn + random.below(size - drawn);
                        deck.swap(drawn, pick);
                        *target |= card_mask(deck[drawn]);
                    }
                }
                SHARE_RUNOUTS
            }
        };
        for (values, hole) in self.values.iter_mut().zip(holes) {
            if *hole != 0 {
                for (value, full) in values.iter_mut().zip(&boards[..self.count]) {
                    *value = evaluate(full | hole);
                }
            }
        }
        self.board_len = Some(board_len);
    }

    /// Showdown share of every live seat: against the acting seat alone, except
    /// for the acting seat itself, whose share is of the whole pot.
    fn shares(&self, live: &[bool; MAX_SEATS], hero: usize) -> [f32; MAX_SEATS] {
        let mine = &self.values[hero][..self.count];
        let mut beaten = [false; SHARE_RUNOUTS];
        let mut tied = [0u8; SHARE_RUNOUTS];
        let mut output = [0.0; MAX_SEATS];
        for seat in (0..MAX_SEATS).filter(|seat| *seat != hero && live[*seat]) {
            let mut total = 0u32;
            for (index, (own, other)) in mine.iter().zip(&self.values[seat]).enumerate() {
                total += u32::from(other > own) + u32::from(other >= own);
                beaten[index] |= other > own;
                tied[index] += u8::from(other == own);
            }
            output[seat] = total as f32 / (2 * self.count) as f32;
        }
        let whole: f32 = (0..self.count)
            .filter(|index| !beaten[*index])
            .map(|index| 1.0 / f32::from(1 + tied[index]))
            .sum();
        output[hero] = whole / self.count as f32;
        output
    }
}

/// Thousands of tables advanced together.
pub struct Simulator {
    shared: Shared,
    envs: Vec<Env>,
    threads: usize,
    pub features: Vec<u8>,
    pub privileged: Vec<u8>,
    pub policy: Vec<SeatCode>,
    /// The raise that [`takes_the_blinds`] would make, or [`NO_RAISE`]. Who plays with that
    /// rule and who does not is up to whoever chooses the actions.
    pub blinds: Vec<u8>,
    /// How many times somebody has raised the smallest bet of whoever decides, as
    /// [`poker_policy::memory::SeatTally::punished`] says.
    pub punished: Vec<u8>,
    batches: Vec<Batch>,
    tallies: Vec<Vec<Tally>>,
    spots: Vec<Vec<Kept>>,
    turns: Vec<Vec<Kept<4>>>,
    /// Network choices that were not legal; must stay at zero.
    pub illegal_actions: u64,
}

impl Simulator {
    pub fn new(
        table: Arc<StrengthTable>,
        tables: usize,
        threads: usize,
        seed: u64,
        lineups: Vec<Lineup>,
        options: Options,
    ) -> Result<Self, String> {
        validate_lineups(&lineups)?;
        if tables == 0 || threads == 0 {
            return Err("at least one table and one thread are required".to_owned());
        }
        if options.full_table != 0 {
            without_ante(&lineups, &options, FULL)?;
        }
        let requested = options.clone();
        let shared = Shared {
            formats: [Format::tournament, Format::cash].map(std::array::from_fn),
            lineups,
            options,
            watch: None,
            table,
        };
        let mut seeds = SplitMix64(seed);
        // Starting every table at hand one would show the learner nothing but
        // deep stacks for a while, so training begins spread over the clock.
        // With a quota somebody is measured, and those would not count.
        let first = Shared {
            options: Options {
                random_start: if shared.options.collect && shared.options.quota == 0 {
                    shared.options.random_start.max(0.85)
                } else {
                    shared.options.random_start
                },
                ..shared.options.clone()
            },
            ..shared
        };
        let envs = (0..tables)
            .map(|table| Env::new(table, seeds.next_u64(), &first))
            .collect();
        let shared = Shared {
            options: requested,
            ..first
        };
        let threads = threads.min(tables);
        let mut simulator = Self {
            tallies: vec![vec![Tally::default(); shared.lineups.len() * CODE_COUNT]; threads],
            shared,
            envs,
            threads,
            features: vec![0; tables * FEATURE_COUNT],
            privileged: vec![0; tables * PRIVILEGED_COUNT],
            policy: vec![0; tables],
            blinds: vec![NO_RAISE; tables],
            punished: vec![0; tables],
            batches: (0..threads).map(|_| Batch::default()).collect(),
            spots: vec![Vec::new(); threads],
            turns: vec![Vec::new(); threads],
            illegal_actions: 0,
        };
        simulator.run(None);
        Ok(simulator)
    }

    pub fn tables(&self) -> usize {
        self.envs.len()
    }

    /// Takes effect at each table's next tournament. Tallies start over because
    /// they are indexed by lineup.
    pub fn set_lineups(&mut self, lineups: Vec<Lineup>) -> Result<(), String> {
        validate_lineups(&lineups)?;
        if lineups.len() < self.shared.lineups.len() {
            return Err("running tables still refer to the removed lineups".to_owned());
        }
        if self.shared.watch.is_some() {
            without_ante(&lineups, &self.shared.options, AGAIN)?;
        }
        if self.shared.options.full_table != 0 {
            without_ante(&lineups, &self.shared.options, FULL)?;
        }
        self.shared.lineups = lineups;
        self.reset_tallies();
        Ok(())
    }

    /// Applies one action per table and stops at the next network decisions.
    pub fn step(&mut self, actions: &[u8], log_probabilities: &[f32]) {
        assert_eq!(actions.len(), self.envs.len());
        assert_eq!(log_probabilities.len(), self.envs.len());
        self.run(Some((actions, log_probabilities)));
    }

    fn run(&mut self, choices: Option<(&[u8], &[f32])>) {
        let size = self.envs.len().div_ceil(self.threads);
        let shared = &self.shared;
        let illegal: u64 = std::thread::scope(|scope| {
            let chunks = self
                .envs
                .chunks_mut(size)
                .zip(self.features.chunks_mut(size * FEATURE_COUNT))
                .zip(self.privileged.chunks_mut(size * PRIVILEGED_COUNT))
                .zip(self.policy.chunks_mut(size))
                .zip(
                    self.blinds
                        .chunks_mut(size)
                        .zip(self.punished.chunks_mut(size)),
                )
                .zip(self.batches.iter_mut().zip(self.tallies.iter_mut()))
                .zip(self.spots.iter_mut().zip(&mut self.turns));
            let workers: Vec<_> = chunks
                .enumerate()
                .map(|(worker, (chunk, (spots, turns)))| {
                    let (chunk, (batch, tallies)) = chunk;
                    let ((((envs, features), privileged), policy), (blinds, punished)) = chunk;
                    scope.spawn(move || {
                        let mut out = Outputs {
                            features,
                            privileged,
                            policy,
                            blinds,
                            punished,
                            batch,
                            tallies,
                            spots,
                            turns,
                        };
                        let mut illegal = 0;
                        for (slot, env) in envs.iter_mut().enumerate() {
                            if env.is_idle(shared) {
                                continue;
                            }
                            if let Some((actions, log_probabilities)) = choices {
                                let index = worker * size + slot;
                                let code = code_index(env.codes[env.seat]);
                                out.tallies[env.lineup * CODE_COUNT + code].decisions += 1.0;
                                let legal = env.act(
                                    shared,
                                    slot,
                                    actions[index],
                                    log_probabilities[index],
                                    &out,
                                );
                                illegal += u64::from(!legal);
                            }
                            env.advance(shared, slot, &mut out);
                        }
                        illegal
                    })
                })
                .collect();
            workers
                .into_iter()
                .map(|worker| worker.join().expect("simulator worker"))
                .sum()
        });
        self.illegal_actions += illegal;
    }

    /// Sets rivers aside from now on, or turns. It has to begin before the first [`Self::step`], or
    /// the hands being played would lack their first decisions.
    pub fn watch(&mut self, watch: Watch) -> Result<(), String> {
        without_ante(&self.shared.lineups, &self.shared.options, AGAIN)?;
        if self.shared.options.deep_patch != 0 || self.shared.options.full_table != 0 {
            let who = "a network that sees some hands as others";
            return Err(format!(
                "a hand of {who} cannot be set aside to be played again"
            ));
        }
        let mut seeds = SplitMix64(watch.seed);
        for env in &mut self.envs {
            env.river.random = SplitMix64(seeds.next_u64());
        }
        self.shared.watch = Some(watch);
        Ok(())
    }

    /// The rivers set aside so far, in no particular order.
    pub fn spots(&self) -> impl Iterator<Item = &Kept> {
        self.spots.iter().flatten()
    }

    /// The same for the turns.
    pub fn turns(&self) -> impl Iterator<Item = &Kept<4>> {
        self.turns.iter().flatten()
    }

    /// What is known of each of them, if they are rivers or if they are turns.
    pub fn about(&self) -> Vec<Vec<f64>> {
        let turns = self.turns().map(Kept::about);
        self.spots().map(Kept::about).chain(turns).collect()
    }

    /// The seed of the tournament of each table: see `sim_seeds`.
    pub fn seeds(&self) -> impl Iterator<Item = u64> + '_ {
        self.envs.iter().map(|env| env.seed)
    }

    /// How many hands each table has dealt. As long as it is the same, so is the hand.
    pub fn hands(&self) -> impl Iterator<Item = u32> + '_ {
        self.envs.iter().map(|env| env.hands)
    }

    /// What each table has counted since the rivers are watched.
    pub fn watched(&self) -> impl Iterator<Item = &Watched> {
        self.envs.iter().map(|env| &env.river.seen)
    }

    pub fn strength_table(&self) -> &Arc<StrengthTable> {
        &self.shared.table
    }

    pub fn ready_rows(&self) -> usize {
        self.batches.iter().map(Batch::rows).sum()
    }

    pub fn batches(&self) -> &[Batch] {
        &self.batches
    }

    pub fn clear_batches(&mut self) {
        self.batches.iter_mut().for_each(Batch::clear);
    }

    /// Results so far, indexed by `lineup * CODE_COUNT + code_index(code)`.
    pub fn tallies(&self) -> Vec<Tally> {
        let mut total = vec![Tally::default(); self.shared.lineups.len() * CODE_COUNT];
        for part in &self.tallies {
            for (target, source) in total.iter_mut().zip(part) {
                target.add(source);
            }
        }
        total
    }

    pub fn reset_tallies(&mut self) {
        let size = self.shared.lineups.len() * CODE_COUNT;
        for part in &mut self.tallies {
            part.clear();
            part.resize(size, Tally::default());
        }
    }
}

fn validate_lineups(lineups: &[Lineup]) -> Result<(), String> {
    if lineups.is_empty() || !lineups.iter().any(|lineup| lineup.weight > 0.0) {
        return Err("at least one lineup needs a positive weight".to_owned());
    }
    for lineup in lineups {
        if !lineup.weight.is_finite() || lineup.weight < 0.0 {
            return Err("lineup weights must be finite and non-negative".to_owned());
        }
        if !lineup.ante.is_finite() || lineup.ante < 0.0 {
            return Err("an ante must be finite and non-negative".to_owned());
        }
        let mut seated = lineup.codes.to_vec();
        seated.retain(|code| *code != EMPTY);
        if let Some(code) = seated.iter().find(|code| !is_known_code(**code)) {
            return Err(format!("unknown seat code {code}"));
        }
        if seated.len() < 2 {
            return Err("nobody can play alone".to_owned());
        }
        if lineup.codes.iter().all(|code| *code < 0) {
            return Err("every lineup needs at least one network seat".to_owned());
        }
    }
    Ok(())
}

/// What a hand with an ante cannot be: what a player sees does not say that some of the chips were
/// an ante, and whoever is missing at the table would have put in another one.
const AGAIN: &str = "set aside to be played again";
const FULL: &str = "shown as one of a table of six";

fn without_ante(lineups: &[Lineup], options: &Options, what: &str) -> Result<(), String> {
    if options.ante_share > 0.0 || lineups.iter().any(|lineup| lineup.ante > 0.0) {
        return Err(format!("a hand with an ante cannot be {what}"));
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn some_tables_practise_with_an_ante_of_any_size() {
        let mut random = SplitMix64(9);
        let antes: Vec<f32> = (0..4_000)
            .map(|_| practice_ante(&mut random, 0.5))
            .filter(|ante| *ante > 0.0)
            .collect();
        assert!((1_900..2_100).contains(&antes.len()), "{}", antes.len());
        assert!(antes.iter().all(|ante| (0.1..1.0001).contains(ante)));
        for (low, high) in [(0.1, 0.178), (0.178, 0.316), (0.316, 0.562), (0.562, 1.1)] {
            let some = antes.iter().filter(|ante| (low..high).contains(*ante));
            assert!((440..560).contains(&some.count()), "from {low} to {high}");
        }
    }

    #[test]
    fn whoever_practises_without_tournaments_meets_many_chips() {
        let mut random = SplitMix64(7);
        for seats in 2..=MAX_SEATS {
            let mut alike = [0; 2];
            for _ in 0..3_000 {
                let stacks = &practice_stacks(&mut random, seats)[..seats];
                assert!(stacks.iter().all(|stack| (10.0..300.1).contains(stack)));
                if stacks.iter().all(|stack| *stack == stacks[0]) {
                    assert!(stacks[0] >= 50.0);
                    alike[usize::from(stacks[0] >= 125.0)] += 1;
                } else {
                    let many = stacks.iter().filter(|stack| **stack >= 100.0).count();
                    assert!(many >= 2, "{stacks:?}");
                }
            }
            // Three hands of ten of each kind.
            assert!(
                alike.iter().all(|times| (800..1_000).contains(times)),
                "{alike:?}"
            );
        }
    }
}
