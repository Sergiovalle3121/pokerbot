//! `observation.v2`: the fixed-width view a feed-forward policy acts on.
//!
//! Version 1 exposed eight numbers per seat and marked a player as `active`
//! whenever it was still in the tournament, so a folded opponent and a live one
//! were indistinguishable.  Version 2 describes the betting, the stacks, the
//! prize pressure and the hand itself, and keeps what is known about each
//! opponent across hands.
//!
//! Every feature is a share in `[0, 1]` stored as one byte.  Quantising here,
//! instead of inside each consumer, is what guarantees that the trainer, the
//! server and the evaluator feed the network the same bits.

use crate::eval::{card_mask, cards_mask, category, evaluate, CardMask};
use crate::icm::{seat_equity, MAX_SEATS};
use crate::memory::{TableMemory, READ_LEN};
use crate::strength::{hand_strength, Strength, CLUSTER_COUNT, STRENGTH_LEN};
use poker_engine::{
    blind_level_for_hand, ActionBucket, Card, LegalAction, Observation, PlayerAction, SeatState,
    Street, TournamentConfig,
};
use sha2::{Digest, Sha256};
use std::ops::Range;
use std::sync::OnceLock;

pub const FEATURE_SCHEMA_VERSION: &str = "observation.v2";
/// Same ten sizes as `discrete_bets.v1`, but any raise for the whole stack is
/// the last action; see [`action_index`].
pub const ACTION_SCHEMA_VERSION: &str = "discrete_bets.v2";
pub const ACTION_COUNT: usize = 10;
pub const FOLD: usize = 0;
/// The one action that is always available.
pub const CHECK_OR_CALL: usize = 1;
/// Opponents are listed clockwise from the acting seat, skipping seats that
/// were not dealt in, so "the player on my left" is always the same input.
pub const OPPONENT_SLOTS: usize = MAX_SEATS - 1;
pub const FEATURE_COUNT: usize = 546;
/// The inputs that depend on the cards of the player who acts. All the others are public:
/// they would be the same with any other two cards.
pub const CARD_FEATURES: Range<usize> = 362..536;

/// Bet size behind each network output.
pub const ACTION_ORDER: [ActionBucket; ACTION_COUNT] = [
    ActionBucket::Fold,
    ActionBucket::CheckCall,
    ActionBucket::RaiseMin,
    ActionBucket::Pot33,
    ActionBucket::Pot50,
    ActionBucket::Pot75,
    ActionBucket::Pot100,
    ActionBucket::Pot150,
    ActionBucket::Pot200,
    ActionBucket::AllIn,
];

#[derive(Clone, Debug, PartialEq, Eq)]
pub enum EncodeError {
    /// The observation belongs to a structure this schema was not built for.
    UnsupportedPreset(String),
    Malformed(&'static str),
}

impl std::fmt::Display for EncodeError {
    fn fmt(&self, formatter: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            Self::UnsupportedPreset(preset) => {
                write!(formatter, "observation.v2 does not cover preset {preset}")
            }
            Self::Malformed(reason) => write!(formatter, "malformed observation: {reason}"),
        }
    }
}

impl std::error::Error for EncodeError {}

fn preset() -> &'static TournamentConfig {
    static CONFIG: OnceLock<TournamentConfig> = OnceLock::new();
    CONFIG.get_or_init(TournamentConfig::default)
}

/// Legal network outputs of an observation.
pub fn legal_mask(observation: &Observation) -> [bool; ACTION_COUNT] {
    let mut mask = [false; ACTION_COUNT];
    for index in observation.legal_actions.iter().filter_map(action_index) {
        mask[index] = true;
    }
    mask
}

/// The same, read from the features of a decision.
pub fn legal_in(features: &[u8; FEATURE_COUNT]) -> [bool; ACTION_COUNT] {
    std::array::from_fn(|index| features[FEATURE_COUNT - ACTION_COUNT + index] != 0)
}

/// Network output that stands for an engine action.
///
/// The engine names a raise after the first size that reaches its amount, so
/// the same all-in is a "minimum raise" with 2 big blinds, a "pot raise" with 3
/// and an "all-in" only from 6.5.  The network always finds it in the last
/// output, whatever the stack.
pub fn action_index(legal: &LegalAction) -> Option<usize> {
    if legal.is_all_in && matches!(legal.action, PlayerAction::RaiseTo(_)) {
        return Some(ACTION_COUNT - 1);
    }
    ACTION_ORDER
        .iter()
        .position(|bucket| *bucket == legal.bucket)
}

/// Engine action behind a network output, if it is legal now.
pub fn action_at(options: &[LegalAction], index: usize) -> Option<&LegalAction> {
    options
        .iter()
        .find(|legal| action_index(legal) == Some(index))
}

/// Chips the acting player can win.
///
/// A bigger stack may have put in more than the player is able to match.  That
/// part goes back to its owner or to a side pot, so counting it would make a
/// call for the whole stack look far cheaper than it is.
pub fn winnable_pot(observation: &Observation) -> u64 {
    let me = &observation.players[observation.acting_seat];
    let reach = me.total_contribution + observation.to_call.min(me.stack);
    observation
        .players
        .iter()
        .map(|player| player.total_contribution.min(reach))
        .sum()
}

/// Receives features in layout order.  One implementation stores bytes, the
/// other records names, so the documented layout cannot drift from the code.
trait Sink {
    fn put(&mut self, name: &'static str, index: usize, value: u8);
}

struct Bytes<'a> {
    output: &'a mut [u8],
    length: usize,
}

impl Sink for Bytes<'_> {
    #[inline(always)]
    fn put(&mut self, _: &'static str, _: usize, value: u8) {
        self.output[self.length] = value;
        self.length += 1;
    }
}

struct Names(Vec<String>);

impl Sink for Names {
    fn put(&mut self, name: &'static str, index: usize, _: u8) {
        self.0.push(format!("{name}[{index}]"));
    }
}

/// Nearest byte for a share; out-of-range shares saturate.
#[inline(always)]
pub(crate) fn quantise(share: f32) -> u8 {
    (share * 255.0 + 0.5) as u8
}

/// Writes scalars and small encodings on top of a [`Sink`].
struct Writer<S: Sink>(S);

impl<S: Sink> Writer<S> {
    #[inline(always)]
    fn scalar(&mut self, name: &'static str, share: f32) {
        self.0.put(name, 0, quantise(share));
    }

    #[inline(always)]
    fn flag(&mut self, name: &'static str, value: bool) {
        self.0.put(name, 0, 255 * u8::from(value));
    }

    /// One-hot over `size` classes; larger values saturate into the last one.
    #[inline(always)]
    fn one_hot(&mut self, name: &'static str, size: usize, value: Option<usize>) {
        let hot = value.map_or(size, |value| value.min(size - 1));
        for index in 0..size {
            self.0.put(name, index, 255 * u8::from(index == hot));
        }
    }

    /// Piecewise-linear bins.  They give a small network the resolution to
    /// treat 8 and 12 big blinds as different games.
    #[inline(always)]
    fn bins<const N: usize>(&mut self, name: &'static str, knots: &[f32; N], value: f32) {
        for (index, share) in bin_shares(knots, value).into_iter().enumerate() {
            self.0.put(name, index, share);
        }
    }

    #[inline(always)]
    fn bytes(&mut self, name: &'static str, values: &[u8]) {
        for (index, value) in values.iter().enumerate() {
            self.0.put(name, index, *value);
        }
    }

    #[inline(always)]
    fn ranks(&mut self, name: &'static str, mask: u32) {
        for rank in 0..13 {
            self.0.put(name, rank, 255 * ((mask >> rank) & 1) as u8);
        }
    }
}

/// Splits a value between the two knots around it.
#[inline(always)]
fn bin_shares<const N: usize>(knots: &[f32; N], value: f32) -> [u8; N] {
    let mut output = [0; N];
    let value = value.clamp(knots[0], knots[N - 1]);
    let upper = (1..N - 1)
        .find(|index| value < knots[*index])
        .unwrap_or(N - 1);
    let share = (value - knots[upper - 1]) / (knots[upper] - knots[upper - 1]);
    output[upper] = quantise(share);
    output[upper - 1] = 255 - output[upper];
    output
}

const STACK_KNOTS: [f32; 12] = [
    0.0, 1.0, 2.5, 4.0, 6.0, 9.0, 13.0, 18.0, 25.0, 40.0, 75.0, 200.0,
];
const POT_KNOTS: [f32; 9] = [1.5, 2.5, 4.0, 6.0, 10.0, 16.0, 30.0, 60.0, 150.0];
const RATIO_KNOTS: [f32; 8] = [0.0, 0.33, 0.7, 1.2, 2.0, 3.5, 6.0, 12.0];
const BET_KNOTS: [f32; 8] = [0.0, 0.25, 0.4, 0.6, 0.85, 1.25, 2.0, 4.0];
const FIELD_KNOTS: [f32; 8] = [1.0, 6.0, 12.0, 20.0, 35.0, 60.0, 120.0, 450.0];
const SHARE_KNOTS: [f32; 11] = [0.0, 0.1, 0.2, 0.3, 0.4, 0.5, 0.6, 0.7, 0.8, 0.9, 1.0];
const RANGE_KNOTS: [f32; 6] = [0.0, 0.2, 0.4, 0.6, 0.8, 1.0];
const SLOT_KNOTS: [f32; 7] = [0.0, 3.0, 7.0, 12.0, 20.0, 40.0, 100.0];

/// Logarithmic share of a big-blind amount; 450 BB is every chip at level one.
#[inline(always)]
fn log_bb(amount: f64) -> f32 {
    (amount.ln_1p() / 451f64.ln()) as f32
}

const CHECKED: u8 = 1;
const CALLED: u8 = 2;
const RAISED: u8 = 4;
const RERAISED: u8 = 8;

/// Betting state that has to be reconstructed from the public action log.
struct Betting {
    /// Bit flags of what each seat did on each street.
    did: [[u8; 4]; MAX_SEATS],
    raises: [usize; 4],
    last_aggressor: [Option<usize>; 4],
    callers_since_raise: usize,
    /// Seats that already answered the current bet.
    answered: [bool; MAX_SEATS],
    /// Pot right before the last bet or raise of the current street.
    pot_before_bet: u64,
}

fn street_index(street: Street) -> Option<usize> {
    match street {
        Street::Preflop => Some(0),
        Street::Flop => Some(1),
        Street::Turn => Some(2),
        Street::River => Some(3),
        Street::Complete => None,
    }
}

impl Betting {
    fn read(observation: &Observation, street: usize) -> Result<Self, EncodeError> {
        let mut betting = Self {
            did: [[0; 4]; MAX_SEATS],
            raises: [0; 4],
            last_aggressor: [None; 4],
            callers_since_raise: 0,
            answered: [false; MAX_SEATS],
            pot_before_bet: 0,
        };
        for record in &observation.action_history {
            let when =
                street_index(record.street).ok_or(EncodeError::Malformed("action street"))?;
            if record.seat >= observation.players.len() || when > street {
                return Err(EncodeError::Malformed("action record"));
            }
            let current = when == street;
            betting.did[record.seat][when] |= match record.action {
                PlayerAction::Fold => 0,
                PlayerAction::Check => CHECKED,
                PlayerAction::Call => CALLED,
                PlayerAction::RaiseTo(_) if betting.raises[when] == 0 => RAISED,
                PlayerAction::RaiseTo(_) => RERAISED,
            };
            match record.action {
                PlayerAction::RaiseTo(_) => {
                    betting.raises[when] += 1;
                    betting.last_aggressor[when] = Some(record.seat);
                    if current {
                        betting.callers_since_raise = 0;
                        betting.answered = [false; MAX_SEATS];
                        betting.pot_before_bet = record.pot_after.saturating_sub(record.paid);
                    }
                }
                PlayerAction::Call if current => betting.callers_since_raise += 1,
                _ => {}
            }
            if current {
                betting.answered[record.seat] = true;
            }
        }
        Ok(betting)
    }
}

/// Encodes one decision, enumerating the hand strength on demand.
pub fn encode(
    observation: &Observation,
    memory: &TableMemory,
    output: &mut [u8; FEATURE_COUNT],
) -> Result<(), EncodeError> {
    let strength = hand_strength(observation.hero_hole_cards, &observation.board)
        .ok_or(EncodeError::Malformed("cards"))?;
    encode_with_strength(observation, memory, &strength, output)
}

/// Same as [`encode`] with strength features already known, for callers that
/// hold a [`crate::strength::StrengthTable`] or decide twice on one street.
pub fn encode_with_strength(
    observation: &Observation,
    memory: &TableMemory,
    strength: &Strength,
    output: &mut [u8; FEATURE_COUNT],
) -> Result<(), EncodeError> {
    let mut writer = Writer(Bytes {
        output: output.as_mut_slice(),
        length: 0,
    });
    write_features(observation, memory, strength, &mut writer)?;
    debug_assert_eq!(writer.0.length, FEATURE_COUNT);
    Ok(())
}

/// The [`CARD_FEATURES`] of a player with these cards and this strength on a board. To ask
/// what it would do with each hand that it may have, the rest is encoded only once.
pub fn encode_cards(hole: [Card; 2], board: &[Card], strength: &Strength, output: &mut [u8]) {
    let mut writer = Writer(Bytes { output, length: 0 });
    write_cards(hole, board, strength, &mut writer);
    debug_assert_eq!(writer.0.length, CARD_FEATURES.len());
}

fn write_features<S: Sink>(
    observation: &Observation,
    memory: &TableMemory,
    strength: &Strength,
    writer: &mut Writer<S>,
) -> Result<(), EncodeError> {
    let config = preset();
    if observation.preset_id != config.preset_id {
        return Err(EncodeError::UnsupportedPreset(
            observation.preset_id.clone(),
        ));
    }
    let players = &observation.players;
    let seats = players.len();
    let hero = observation.acting_seat;
    if !(2..=MAX_SEATS).contains(&seats) || hero >= seats || observation.big_blind == 0 {
        return Err(EncodeError::Malformed("table"));
    }
    let street = street_index(observation.street).ok_or(EncodeError::Malformed("street"))?;
    let betting = Betting::read(observation, street)?;

    let bb = observation.big_blind as f64;
    let in_bb = |chips: u64| chips as f64 / bb;
    let live = |seat: usize| matches!(players[seat].state, SeatState::InHand | SeatState::AllIn);
    let dealt = |seat: usize| players[seat].state != SeatState::Eliminated;
    let starting = |seat: usize| players[seat].stack + players[seat].total_contribution;
    let mut slots = [None; OPPONENT_SLOTS];
    let mut slot_count = 0;
    for seat in (1..seats).map(|offset| (hero + offset) % seats) {
        if dealt(seat) {
            slots[slot_count] = Some(seat);
            slot_count += 1;
        }
    }
    let opponents = || slots.iter().flatten().copied();
    let dealt_count = slot_count + 1;
    let live_opponents = opponents().filter(|seat| live(*seat)).count();
    let can_act = |seat: usize| players[seat].state == SeatState::InHand && players[seat].stack > 0;
    // A call that puts hero all-in closes the betting when the only opponent
    // left with chips has already matched the bet.
    let call_ends_betting = observation.to_call >= players[hero].stack
        && opponents().filter(|seat| can_act(*seat)).count() == 1;
    let pending = |seat: usize| {
        can_act(seat)
            && (players[seat].street_contribution < observation.current_bet
                || !(betting.answered[seat] || call_ends_betting))
    };
    let pending_count = opponents().filter(|seat| pending(*seat)).count();
    // Seats dealt in between the button and `seat`, walking clockwise.
    let position = |seat: usize| {
        (1..=seats)
            .map(|offset| (observation.button + offset) % seats)
            .filter(|candidate| dealt(*candidate))
            .position(|candidate| candidate == seat)
            .map_or(0, |order| (order + 1) % dealt_count)
    };
    let hero_position = position(hero);

    let me = &players[hero];
    let pot = winnable_pot(observation);
    let to_call = observation.to_call.min(me.stack);
    let pot_after_call = pot + to_call;
    let behind = me.stack - to_call;
    let deepest_live = opponents()
        .filter(|seat| live(*seat))
        .map(starting)
        .max()
        .unwrap_or(0);
    let effective_start = starting(hero).min(deepest_live);
    // Chips still playable against the deepest opponent once hero has called.
    let effective_behind = opponents()
        .filter(|seat| live(*seat))
        .map(|seat| {
            (players[seat].stack + players[seat].street_contribution)
                .saturating_sub(observation.current_bet)
        })
        .max()
        .unwrap_or(0)
        .min(behind);

    // --- Table and position -------------------------------------------------
    writer.one_hot("street", 4, Some(street));
    writer.one_hot("dealt_in", 5, Some(dealt_count - 2));
    writer.one_hot("live_opponents", 5, live_opponents.checked_sub(1));
    writer.one_hot("still_to_act", 6, Some(pending_count));
    writer.one_hot("position_from_button", 6, Some(hero_position));
    writer.flag("is_small_blind", observation.small_blind_seat == hero);
    writer.flag("is_big_blind", observation.big_blind_seat == hero);

    // --- Money --------------------------------------------------------------
    writer.scalar("stack_log", log_bb(in_bb(me.stack)));
    writer.bins("stack", &STACK_KNOTS, in_bb(me.stack) as f32);
    writer.bins(
        "effective_stack",
        &STACK_KNOTS,
        in_bb(effective_start) as f32,
    );
    writer.scalar("pot_log", log_bb(in_bb(pot)));
    writer.bins("pot", &POT_KNOTS, in_bb(pot) as f32);
    writer.scalar("to_call_log", log_bb(in_bb(to_call)));
    writer.scalar("pot_odds", to_call as f32 / pot_after_call.max(1) as f32);
    writer.scalar(
        "call_share_of_stack",
        to_call as f32 / me.stack.max(1) as f32,
    );
    writer.scalar("current_bet_log", log_bb(in_bb(observation.current_bet)));
    writer.scalar(
        "street_contribution_log",
        log_bb(in_bb(me.street_contribution)),
    );
    writer.scalar(
        "total_contribution_log",
        log_bb(in_bb(me.total_contribution)),
    );
    writer.scalar(
        "invested_share",
        me.total_contribution as f32 / starting(hero).max(1) as f32,
    );
    writer.bins(
        "stack_to_pot",
        &RATIO_KNOTS,
        effective_behind as f32 / pot_after_call.max(1) as f32,
    );
    // What hero has to match of the bet being faced, measured against the pot
    // it was made into.
    let faced = if betting.raises[street] == 0 {
        0.0
    } else {
        to_call as f32 / betting.pot_before_bet.max(1) as f32
    };
    writer.bins("faced_bet", &BET_KNOTS, faced);

    // --- Betting so far -----------------------------------------------------
    writer.one_hot("raises_this_street", 4, Some(betting.raises[street]));
    writer.one_hot("raises_preflop", 4, Some(betting.raises[0]));
    writer.one_hot("raises_flop", 3, Some(betting.raises[1]));
    writer.one_hot("raises_turn", 3, Some(betting.raises[2]));
    writer.one_hot("callers_since_raise", 4, Some(betting.callers_since_raise));
    for when in 0..4 {
        writer.flag(
            "hero_last_aggressor",
            betting.last_aggressor[when] == Some(hero),
        );
    }
    for when in 0..4 {
        let did = betting.did[hero][when];
        writer.flag("hero_checked", did & CHECKED != 0);
        writer.flag("hero_called", did & CALLED != 0);
        writer.flag("hero_raised", did & (RAISED | RERAISED) != 0);
    }
    let aggressor = betting.last_aggressor[street].filter(|seat| *seat != hero && live(*seat));
    writer.flag(
        "facing_all_in",
        to_call > 0 && aggressor.is_some_and(|seat| players[seat].state == SeatState::AllIn),
    );

    // --- Tournament pressure --------------------------------------------------
    let completed = observation.hand_number.saturating_sub(1);
    let into_level = completed % config.hands_per_level;
    let (_, next_level) =
        blind_level_for_hand(config, completed - into_level + config.hands_per_level)
            .map_err(|_| EncodeError::Malformed("blind level"))?;
    let chips: u64 = (0..seats).map(starting).sum();
    let paid = observation.payouts.len();
    writer.scalar(
        "level_progress",
        into_level as f32 / config.hands_per_level as f32,
    );
    writer.scalar(
        "next_blind_growth",
        (next_level.big_blind as f32 / observation.big_blind as f32 - 1.0) / 1.5,
    );
    writer.bins("table_chips", &FIELD_KNOTS, in_bb(chips) as f32);
    writer.scalar("chip_share", starting(hero) as f32 / chips.max(1) as f32);
    writer.one_hot(
        "larger_stacks",
        6,
        Some(
            opponents()
                .filter(|seat| starting(*seat) > starting(hero))
                .count(),
        ),
    );
    writer.flag("in_the_money", dealt_count <= paid);
    writer.flag("on_the_bubble", dealt_count == paid + 1);

    let mut payouts = [0.0f64; MAX_SEATS];
    for (slot, prize) in payouts.iter_mut().zip(&observation.payouts) {
        *slot = *prize as f64;
    }
    let payouts = &payouts[..paid.min(MAX_SEATS)];
    let pool: f64 = payouts.iter().sum::<f64>().max(1.0);
    let mut stacks = [0.0f64; MAX_SEATS];
    for (seat, stack) in stacks.iter_mut().enumerate().take(seats) {
        *stack = starting(seat) as f64;
    }
    let equity_of =
        |stacks: &[f64; MAX_SEATS]| seat_equity(&stacks[..seats], payouts, dealt_count, hero);
    let now = equity_of(&stacks);
    writer.scalar("icm_equity", (now / pool) as f32);

    // What a call, or a call plus the remaining stacks, risks and earns in
    // prize money against the player who matters most in this pot.
    let rival = aggressor.or_else(|| {
        opponents()
            .filter(|seat| live(*seat))
            .max_by_key(|seat| players[*seat].stack)
    });
    let (mut call_price, mut jam_price, mut jam_risk) = (0.0, 0.0, 0.0);
    let mut jam_chip_price = 0.0;
    if let Some(rival) = rival {
        let mut settled = [0.0f64; MAX_SEATS];
        for (seat, stack) in settled.iter_mut().enumerate().take(seats) {
            *stack = players[seat].stack as f64;
        }
        let outcome = |hero_chips: f64, rival_chips: f64| {
            let mut stacks = settled;
            stacks[hero] = hero_chips;
            stacks[rival] = rival_chips;
            equity_of(&stacks)
        };
        let (own, behind) = (settled[hero], settled[rival]);
        // Whatever hero cannot match stays with the rival in every case.
        let other = behind + observation.pot.saturating_sub(pot) as f64;
        let (pot, call) = (pot as f64, to_call as f64);
        let extra = (own - call).min(behind).max(0.0);
        let folded = outcome(own, other + pot);
        let price = |won: f64, lost: f64| {
            if won - lost > 1e-9 {
                ((folded - lost) / (won - lost)) as f32
            } else {
                0.0
            }
        };
        call_price = price(
            outcome(own + pot, other),
            outcome(own - call, other + pot + call),
        );
        let jam_lost = outcome(own - call - extra, other + pot + call + extra);
        jam_price = price(outcome(own + pot + extra, other - extra), jam_lost);
        jam_risk = if folded > 0.0 {
            ((folded - jam_lost) / folded) as f32
        } else {
            0.0
        };
        jam_chip_price = ((call + extra) / (pot + 2.0 * extra + call).max(1.0)) as f32;
    }
    writer.scalar("call_price", call_price);
    writer.bins("call_price_bins", &RANGE_KNOTS, call_price);
    writer.scalar("jam_price", jam_price);
    writer.scalar("jam_chip_price", jam_chip_price);
    writer.scalar("jam_risk", jam_risk);

    // --- Opponents ------------------------------------------------------------
    let earlier_aggressor = (0..street)
        .rev()
        .find_map(|when| betting.last_aggressor[when]);
    writer.flag(
        "hero_has_initiative",
        street > 0 && earlier_aggressor == Some(hero),
    );
    for slot in slots {
        let seat = slot.unwrap_or(hero);
        let here = slot.is_some();
        let player = &players[seat];
        let show = |share: f32| if here { share } else { 0.0 };
        writer.flag("rival_dealt", here);
        writer.flag("rival_live", here && live(seat));
        writer.flag("rival_all_in", here && player.state == SeatState::AllIn);
        writer.flag("rival_to_act", here && pending(seat));
        // Position from the button wraps so that the button acts last.
        let last = |value: usize| if value == 0 { MAX_SEATS } else { value };
        writer.flag(
            "rival_in_position",
            here && last(position(seat)) > last(hero_position),
        );
        writer.flag("rival_button", here && player.is_button);
        writer.flag(
            "rival_small_blind",
            here && observation.small_blind_seat == seat,
        );
        writer.flag(
            "rival_big_blind",
            here && observation.big_blind_seat == seat,
        );
        writer.scalar("rival_stack_log", show(log_bb(in_bb(player.stack))));
        let effective = in_bb(starting(seat).min(starting(hero))) as f32;
        let effective = bin_shares(&SLOT_KNOTS, effective);
        writer.bytes(
            "rival_effective_stack",
            if here {
                &effective
            } else {
                &[0; SLOT_KNOTS.len()]
            },
        );
        writer.flag("rival_covers", here && starting(seat) >= starting(hero));
        writer.scalar(
            "rival_street_contribution",
            show(log_bb(in_bb(player.street_contribution))),
        );
        writer.scalar(
            "rival_total_contribution",
            show(log_bb(in_bb(player.total_contribution))),
        );
        writer.flag(
            "rival_last_aggressor",
            here && betting.last_aggressor[street] == Some(seat),
        );
        writer.flag(
            "rival_has_initiative",
            here && street > 0 && earlier_aggressor == Some(seat),
        );
        let did = if here { betting.did[seat] } else { [0; 4] };
        writer.flag("rival_preflop_called", did[0] & CALLED != 0);
        writer.flag("rival_preflop_raised", did[0] & RAISED != 0);
        writer.flag("rival_preflop_reraised", did[0] & RERAISED != 0);
        for when in did.iter().skip(1) {
            writer.flag("rival_postflop_checked", when & CHECKED != 0);
            writer.flag("rival_postflop_called", when & CALLED != 0);
            writer.flag("rival_postflop_raised", when & (RAISED | RERAISED) != 0);
        }
        // Zero when chips and prize money coincide, towards one when losing to
        // this player costs far more than beating them earns.
        let mut premium = 0.0;
        if here {
            let shared = starting(seat).min(starting(hero)) as f64;
            let swing = |sign: f64| {
                let mut after = stacks;
                after[hero] += sign * shared;
                after[seat] -= sign * shared;
                equity_of(&after)
            };
            let (gain, loss) = (swing(1.0) - now, now - swing(-1.0));
            if loss > 1e-9 {
                premium = (1.0 - gain / loss) as f32;
            }
        }
        writer.scalar("rival_risk_premium", premium);
        let read = if here {
            memory.read(seat)
        } else {
            [0.0; READ_LEN]
        };
        for (index, share) in read.into_iter().enumerate() {
            writer.0.put("rival_read", index, quantise(share));
        }
    }

    // --- Cards ------------------------------------------------------------------
    write_cards(
        observation.hero_hole_cards,
        &observation.board,
        strength,
        writer,
    );

    for (index, legal) in legal_mask(observation).into_iter().enumerate() {
        writer.0.put("legal", index, 255 * u8::from(legal));
    }
    Ok(())
}

fn suit_lane(mask: CardMask, suit: usize) -> u32 {
    ((mask >> (16 * suit)) & 0x1fff) as u32
}

fn rank_mask(mask: CardMask) -> u32 {
    (0..4).fold(0, |ranks, suit| ranks | suit_lane(mask, suit))
}

/// Highest card (as a count above the lowest possible) of the best straight.
fn straight_high(ranks: u32) -> u32 {
    let with_low_ace = (ranks << 1) | (ranks >> 12);
    let run = (1..5).fold(with_low_ace, |run, shift| run & (with_low_ace >> shift));
    32 - run.leading_zeros()
}

fn write_cards<S: Sink>(
    hole: [Card; 2],
    board: &[Card],
    strength: &Strength,
    writer: &mut Writer<S>,
) {
    let (first, second) = (hole[0].index(), hole[1].index());
    let (high, low) = {
        let (a, b) = (first % 13, second % 13);
        (a.max(b) as usize, a.min(b) as usize)
    };
    let hero = card_mask(first) | card_mask(second);
    let shown = board;
    let board = cards_mask(shown);
    let board_len = shown.len();
    let postflop = board_len >= 3;
    let pocket_pair = high == low;

    writer.one_hot("hole_high", 13, Some(high));
    writer.one_hot("hole_low", 13, Some(low));
    writer.flag("hole_pair", pocket_pair);
    writer.flag("hole_suited", first / 13 == second / 13);
    writer.one_hot("hole_gap", 5, (!pocket_pair).then(|| high - low - 1));
    let preflop = hand_strength(hole, &[]).unwrap_or([0; STRENGTH_LEN]);
    writer.bytes("preflop_strength", &preflop);
    writer.bytes("strength", strength);
    let share = |index: usize| f32::from(strength[index]) / 255.0;
    writer.bins("strength_bins", &SHARE_KNOTS, share(0));
    writer.bins("strength_now_bins", &RANGE_KNOTS, share(1));
    writer.bins("strength_vs_premium_bins", &RANGE_KNOTS, share(4));
    writer.bins("strength_vs_strong_bins", &RANGE_KNOTS, share(5));
    debug_assert_eq!(4 + CLUSTER_COUNT, STRENGTH_LEN);

    // Board texture.
    let board_ranks = rank_mask(board);
    let paired = (0..13u32).fold(0, |ranks, rank| {
        let copies = (0..4)
            .filter(|suit| suit_lane(board, *suit) & (1 << rank) != 0)
            .count();
        ranks | u32::from(copies >= 2) << rank
    });
    writer.ranks("board_ranks", board_ranks);
    writer.ranks("board_paired_ranks", paired);
    let dealt_rank = |position: usize| shown.get(position).map(|card| (card.index() % 13) as usize);
    writer.one_hot("turn_rank", 13, dealt_rank(3));
    writer.one_hot("river_rank", 13, dealt_rank(4));
    let suit_counts: [u32; 4] = std::array::from_fn(|suit| suit_lane(board, suit).count_ones());
    // Among equally common suits prefer the one hero can use.
    let main_suit = (0..4)
        .max_by_key(|suit| (suit_counts[*suit], suit_lane(hero, *suit).count_ones()))
        .unwrap_or(0);
    let main_count = suit_counts[main_suit] as usize;
    writer.one_hot("board_main_suit", 6, postflop.then_some(main_count));
    writer.one_hot(
        "hole_in_main_suit",
        3,
        postflop.then(|| suit_lane(hero, main_suit).count_ones() as usize),
    );

    // Made hand, and where a pair sits on the board.
    let full = board | hero;
    let made = postflop.then(|| category(evaluate(full)));
    writer.one_hot("made_hand", 9, made);
    let above = |rank: usize| (board_ranks >> (rank + 1)).count_ones() as usize;
    let on_board = |rank: usize| board_ranks & (1 << rank) != 0;
    let paired_rank = [high, low].into_iter().find(|rank| on_board(*rank));
    let relation = match made {
        Some(1) if pocket_pair => Some(match above(high) {
            0 => 0, // overpair
            1 => 4, // pocket pair under the top card
            _ => 5, // small pocket pair
        }),
        Some(1) => Some(match paired_rank {
            Some(rank) => 1 + above(rank).min(2), // top, second, lower pair
            None => 6,                            // the board's own pair
        }),
        Some(0) => Some(7),
        _ => None,
    };
    writer.one_hot("pair_kind", 8, relation);
    let kicker = match (relation, paired_rank) {
        (Some(1..=3), Some(rank)) => (if rank == high { low } else { high }) as f32 / 12.0,
        _ => 0.0,
    };
    writer.scalar("pair_kicker", kicker);

    // Draws; pointless once the river is out.
    let drawing = (3..5).contains(&board_len);
    let mut flush_draw = false;
    let mut backdoor = false;
    let mut nut_suit = false;
    for suit in 0..4 {
        let own = suit_lane(hero, suit);
        let shown = suit_lane(board, suit);
        if own == 0 || shown == 0 {
            continue;
        }
        let total = (own | shown).count_ones();
        let best = 31 - own.leading_zeros();
        // Nut potential: every higher card of the suit is already on the board.
        let missing_above = !(own | shown) & 0x1fff & !((1 << (best + 1)) - 1);
        if total >= 4 {
            flush_draw |= drawing && total == 4;
            nut_suit |= missing_above == 0;
        }
        backdoor |= board_len == 3 && total == 3;
    }
    writer.flag("flush_draw", flush_draw);
    writer.flag("backdoor_flush_draw", backdoor);
    writer.flag("nut_flush_card", nut_suit);
    let ranks = rank_mask(full);
    let straight_cards = (0..13)
        .filter(|rank| {
            let card = 1 << rank;
            let improved = straight_high(ranks | card);
            ranks & card == 0
                && improved > straight_high(ranks)
                && improved > straight_high(board_ranks | card)
        })
        .count();
    writer.one_hot("straight_draw", 3, drawing.then_some(straight_cards));
    let overcards = [high, low]
        .into_iter()
        .filter(|rank| above(*rank) == 0 && !on_board(*rank))
        .count();
    writer.one_hot("overcards", 3, postflop.then_some(overcards));
}

/// Human-readable layout, produced by the encoder itself.
pub fn feature_names() -> &'static [String] {
    static NAMES: OnceLock<Vec<String>> = OnceLock::new();
    NAMES.get_or_init(|| {
        let mut table = poker_engine::Tournament::new(
            TournamentConfig::default(),
            (0..MAX_SEATS).map(|seat| format!("seat-{seat}")).collect(),
            0,
        )
        .expect("the default preset is valid");
        table.start_next_hand().expect("a fresh table deals");
        let seat = table.current_actor().expect("a fresh table has an actor");
        let observation = table.observation(seat).expect("the actor can observe");
        let mut writer = Writer(Names(Vec::with_capacity(FEATURE_COUNT)));
        write_features(
            &observation,
            &TableMemory::new(),
            &[0; STRENGTH_LEN],
            &mut writer,
        )
        .expect("the default preset is supported");
        writer.0 .0
    })
}

/// Encoded decisions from a few fixed hands. A test keeps the encoder true to
/// them, and they are part of [`layout_sha256`].
const GOLDEN: &[u8] = include_bytes!("../golden/observation.v2.bin");

/// Fingerprint of the inputs, their order and what they mean, and of the version
/// of the outputs. A model manifest stores it, so a network trained on another
/// layout is rejected instead of silently misread.
pub fn layout_sha256() -> &'static str {
    static HASH: OnceLock<String> = OnceLock::new();
    HASH.get_or_init(|| {
        let mut digest = Sha256::new();
        digest.update(FEATURE_SCHEMA_VERSION);
        digest.update("\n");
        digest.update(ACTION_SCHEMA_VERSION);
        for name in feature_names() {
            digest.update("\n");
            digest.update(name);
        }
        digest.update("\n");
        digest.update(GOLDEN);
        format!("{:x}", digest.finalize())
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use poker_engine::{Tournament, TournamentStatus};

    fn table(stacks: &[u64], seed: u64) -> Tournament {
        let names = (0..stacks.len()).map(|seat| format!("p{seat}")).collect();
        let mut table =
            Tournament::new_with_stacks(TournamentConfig::default(), names, stacks.to_vec(), seed)
                .unwrap();
        table.start_next_hand().unwrap();
        table
    }

    fn encoded(observation: &Observation) -> [u8; FEATURE_COUNT] {
        let mut output = [0; FEATURE_COUNT];
        encode(observation, &TableMemory::new(), &mut output).unwrap();
        output
    }

    /// All values recorded under `name`, in layout order.
    fn values(features: &[u8; FEATURE_COUNT], name: &str) -> Vec<f32> {
        let prefix = format!("{name}[");
        let found: Vec<f32> = feature_names()
            .iter()
            .zip(features)
            .filter(|(candidate, _)| candidate.starts_with(&prefix))
            .map(|(_, value)| f32::from(*value) / 255.0)
            .collect();
        assert!(!found.is_empty(), "unknown feature {name}");
        found
    }

    fn with_cards(hole: &str, board: &str) -> Observation {
        let parse = |codes: &str| -> Vec<Card> {
            codes
                .split_whitespace()
                .map(|code| Card::parse(code).unwrap())
                .collect()
        };
        let table = table(&[1_500; 6], 9);
        let mut observation = table.observation(table.current_actor().unwrap()).unwrap();
        let hole = parse(hole);
        observation.hero_hole_cards = [hole[0], hole[1]];
        observation.board = parse(board);
        observation.street = match observation.board.len() {
            0 => Street::Preflop,
            3 => Street::Flop,
            4 => Street::Turn,
            _ => Street::River,
        };
        observation
    }

    fn hot(features: &[u8; FEATURE_COUNT], name: &str) -> Option<usize> {
        values(features, name)
            .iter()
            .position(|value| *value == 1.0)
    }

    #[test]
    fn layout_length_is_declared_and_names_are_distinct_enough() {
        assert_eq!(feature_names().len(), FEATURE_COUNT);
        assert_eq!(layout_sha256().len(), 64);
        assert_eq!(ACTION_ORDER.len(), ACTION_COUNT);
    }

    /// One in four decisions of a six-handed tournament played mostly by calling
    /// and folding, which runs through the blinds, the table sizes and the stacks.
    /// Then hands where everybody goes all in, and boards that chance seldom deals.
    fn golden_decisions() -> Vec<u8> {
        let mut output = Vec::new();
        let mut game = table(&[1_500; 6], 4);
        let mut memory = TableMemory::new();
        let mut random = 81u64;
        for decision in 0.. {
            while game.current_actor().is_none() && game.status != TournamentStatus::Complete {
                memory.record(&game.completed_betting().unwrap());
                game.start_next_hand().unwrap();
            }
            let Some(seat) = game.current_actor() else {
                break;
            };
            let observation = game.observation(seat).unwrap();
            if decision % 4 == 0 {
                let mut features = [0; FEATURE_COUNT];
                encode(&observation, &memory, &mut features).unwrap();
                output.extend_from_slice(&features);
            }
            random = random
                .wrapping_mul(6_364_136_223_846_793_005)
                .wrapping_add(1);
            let options = &observation.legal_actions;
            let choice = match random >> 60 {
                0..=6 => action_at(options, CHECK_OR_CALL),
                7..=12 => options.first(),
                13..=14 => action_at(options, 2),
                _ => options.get((random >> 33) as usize % options.len()),
            };
            let action = choice.unwrap_or(&options[0]).action;
            game.apply_action(seat, action).unwrap();
        }
        for stacks in [
            &[30; 6][..],
            &[15; 3],
            &[4_400, 200, 4_400],
            &[18, 5_982], // the last call of one of the two closes the betting
            &[5_982, 18],
        ] {
            let mut game = table(stacks, 4);
            while let Some(seat) = game.current_actor() {
                let observation = game.observation(seat).unwrap();
                output.extend_from_slice(&encoded(&observation));
                let largest = observation.legal_actions.last().unwrap().action;
                game.apply_action(seat, largest).unwrap();
            }
        }
        for (hole, board) in [
            ("As Ks", "Qs 7s 2d"),       // the best flush draw
            ("9s 8s", "Qs 7s 2d"),       // another one
            ("Ks 8s", "As 7s 2d"),       // the best one without an ace
            ("Qs Qd", "Js 7d 2c"),       // pair above the board
            ("9s 9d", "Js 7d 2c"),       // and inside it
            ("As 7d", "Ac 7h 2d"),       // two pair
            ("7s 7d", "Ac 7h 2d Kc"),    // three of a kind
            ("As 3d", "2c 4h 9d"),       // a draw that needs the ace as the lowest card
            ("9s 8d", "7c 6h 5d"),       // straight
            ("As Kd", "8c 7h 6d 5s"),    // a draw to straights that everybody makes
            ("2h 3h", "As Qs 7s 5s 2s"), // flush on the board
            ("2s 2d", "9c 9h 4d Kc 9s"), // full house
            ("As Kd", "Jc Jd Jh Js Qd"), // four of a kind
            ("9s 8s", "7s 6s 5s 2d Ah"), // straight flush
        ] {
            output.extend_from_slice(&encoded(&with_cards(hole, board)));
        }
        output
    }

    /// If this fails, an input changed its meaning. Networks trained before the
    /// change must not be used after it, so rewrite the file with
    /// `POKERLAB_WRITE_GOLDEN=1`: that changes the layout's fingerprint.
    #[test]
    fn inputs_keep_their_meaning() {
        let current = golden_decisions();
        if std::env::var_os("POKERLAB_WRITE_GOLDEN").is_some() {
            let path = concat!(env!("CARGO_MANIFEST_DIR"), "/golden/observation.v2.bin");
            std::fs::write(path, &current).unwrap();
            return;
        }
        assert_eq!(current.len(), GOLDEN.len());
        for (index, (now, then)) in current.iter().zip(GOLDEN).enumerate() {
            // Logarithms may round differently on another platform.
            assert!(
                now.abs_diff(*then) <= 1,
                "{} in decision {}: {now} instead of {then}",
                feature_names()[index % FEATURE_COUNT],
                index / FEATURE_COUNT,
            );
        }
    }

    /// A change to an input that never varies in the file would go unnoticed.
    #[test]
    fn only_the_inputs_of_the_cards_depend_on_them() {
        let names = feature_names();
        assert_eq!(names[CARD_FEATURES.start], "hole_high[0]");
        assert_eq!(names[CARD_FEATURES.end], "legal[0]");
        let mut game = table(&[1_500; 6], 4);
        let mut memory = TableMemory::new();
        let mut boards = [0; 6];
        for turn in 0..300 {
            while game.current_actor().is_none() {
                memory.record(&game.completed_betting().unwrap());
                game.start_next_hand().unwrap();
            }
            let seat = game.current_actor().unwrap();
            let observation = game.observation(seat).unwrap();
            let mut seen = [0; FEATURE_COUNT];
            encode(&observation, &memory, &mut seen).unwrap();
            let board = &observation.board;
            let free: Vec<Card> = (0..52)
                .map(Card)
                .filter(|card| !board.contains(card))
                .collect();
            for (low, high) in [(0, 1), (3, 17), (12, 40), (21, 46), (25, 38)] {
                let mut other = observation.clone();
                other.hero_hole_cards = [free[low], free[high]];
                let mut row = [0; FEATURE_COUNT];
                encode(&other, &memory, &mut row).unwrap();
                assert!(row[..CARD_FEATURES.start] == seen[..CARD_FEATURES.start]);
                assert!(row[CARD_FEATURES.end..] == seen[CARD_FEATURES.end..]);
                // And they can be written without all the others.
                let strength = hand_strength(other.hero_hole_cards, board).unwrap();
                let mut cards = vec![0; CARD_FEATURES.len()];
                encode_cards(other.hero_hole_cards, board, &strength, &mut cards);
                assert!(row[CARD_FEATURES] == cards);
            }
            boards[board.len()] += 1;
            let options = &observation.legal_actions;
            let raise = (turn % 7 == 6).then(|| action_at(options, 2)).flatten();
            let chosen = raise.or(action_at(options, CHECK_OR_CALL)).unwrap();
            game.apply_action(seat, chosen.action).unwrap();
        }
        assert!(
            [0, 3, 4, 5].iter().all(|shown| boards[*shown] > 20),
            "{boards:?}"
        );
    }

    #[test]
    fn golden_decisions_exercise_the_inputs() {
        let still: Vec<&str> = (0..FEATURE_COUNT)
            .filter(|index| {
                let mut column = GOLDEN.iter().skip(*index).step_by(FEATURE_COUNT);
                let first = column.next();
                column.all(|value| Some(value) == first)
            })
            .map(|index| feature_names()[index].as_str())
            .collect();
        assert_eq!(
            still,
            [
                "hero_last_aggressor[0]",   // on the river there is nothing left to decide
                "call_price_bins[5]",       // no call here has to win that often
                "rival_dealt[0]",           // there is always an opponent
                "rival_postflop_called[0]", // one of its fifteen places
                "board_main_suit[0]",       // a board always has a suit
                "legal[1]",                 // checking or calling is always allowed
            ]
        );
    }

    /// The order is not part of the fingerprint: another one needs another
    /// `ACTION_SCHEMA_VERSION`.
    #[test]
    fn outputs_keep_their_meaning() {
        let order = ACTION_ORDER.map(|bucket| format!("{bucket:?}")).join(" ");
        assert_eq!(
            (ACTION_SCHEMA_VERSION, order.as_str()),
            (
                "discrete_bets.v2",
                "Fold CheckCall RaiseMin Pot33 Pot50 Pot75 Pot100 Pot150 Pot200 AllIn"
            )
        );
    }

    #[test]
    fn chips_that_cannot_be_matched_do_not_make_a_call_cheaper() {
        // The button shoves 5,000 and the big blind has 950 behind: a call
        // risks those to win 1,075, whatever else the button has put in.
        let mut game = table(&[5_000, 1_000, 1_000, 1_000, 1_000], 4);
        let shover = 0;
        while game.current_actor() != Some(shover) {
            let seat = game.current_actor().unwrap();
            game.apply_action(seat, PlayerAction::Fold).unwrap();
        }
        game.apply_action(shover, PlayerAction::RaiseTo(5_000))
            .unwrap();
        let caller = game.current_actor().unwrap();
        let observation = game.observation(caller).unwrap();
        let me = &observation.players[caller];
        let blinds: u64 = observation.players[1..]
            .iter()
            .map(|player| player.total_contribution)
            .sum();
        assert!(observation.to_call > me.stack);
        assert_eq!(winnable_pot(&observation), 1_000 + blinds);
        let features = encoded(&observation);
        let odds = me.stack as f32 / (1_000 + blinds + me.stack) as f32;
        assert!((values(&features, "pot_odds")[0] - odds).abs() < 0.003);
        assert!(values(&features, "call_price")[0] > odds);

        // Heads-up, being covered is the same as facing an equal stack.
        let price = |stacks: &[u64; 2]| {
            let mut game = table(stacks, 4);
            let first = game.current_actor().unwrap();
            let shove = game.observation(first).unwrap().maximum_raise_to;
            game.apply_action(first, PlayerAction::RaiseTo(shove))
                .unwrap();
            let observation = game.observation(game.current_actor().unwrap()).unwrap();
            let features = encoded(&observation);
            [
                "pot_log",
                "pot_odds",
                "stack_to_pot",
                "faced_bet",
                "call_price",
                "jam_price",
            ]
            .map(|name| values(&features, name))
        };
        assert_eq!(price(&[7_500, 1_500]), price(&[1_500, 1_500]));
        assert_eq!(price(&[1_500, 7_500]), price(&[1_500, 1_500]));
    }

    #[test]
    fn every_legal_action_has_its_own_output_and_a_shove_is_always_the_last() {
        let mut shoves = 0;
        for stack in (30..1_500).step_by(7) {
            // Chips always add up to the 9,000 of the real structure.
            let rest = 9_000 - stack;
            let mut game = table(
                &[stack; 1]
                    .iter()
                    .copied()
                    .chain([rest / 5; 4])
                    .chain([rest - rest / 5 * 4])
                    .collect::<Vec<_>>(),
                stack,
            );
            for _ in 0..4 {
                let Some(seat) = game.current_actor() else {
                    break;
                };
                let observation = game.observation(seat).unwrap();
                let options = &observation.legal_actions;
                let mask = legal_mask(&observation);
                assert_eq!(mask.iter().filter(|legal| **legal).count(), options.len());
                assert!(mask[CHECK_OR_CALL]);
                let mut features = [0; FEATURE_COUNT];
                encode(&observation, &TableMemory::new(), &mut features).unwrap();
                assert_eq!(legal_in(&features), mask);
                for (index, legal) in mask.into_iter().enumerate() {
                    assert_eq!(action_at(options, index).is_some(), legal);
                }
                if let Some(shove) = options.iter().find(|legal| {
                    legal.is_all_in && matches!(legal.action, PlayerAction::RaiseTo(_))
                }) {
                    assert_eq!(action_at(options, ACTION_COUNT - 1), Some(shove));
                    shoves += u32::from(shove.bucket != ActionBucket::AllIn);
                }
                game.apply_action(seat, options[0].action).unwrap();
            }
        }
        assert!(shoves > 10, "the renamed all-ins were never exercised");
    }

    #[test]
    fn bins_split_a_value_between_its_neighbours() {
        for step in 0..2_000 {
            let value = step as f32 * 0.07 - 5.0;
            let shares = bin_shares(&SLOT_KNOTS, value);
            assert_eq!(
                shares.iter().map(|share| u32::from(*share)).sum::<u32>(),
                255
            );
            let mean: f32 = shares
                .iter()
                .zip(SLOT_KNOTS)
                .map(|(share, knot)| f32::from(*share) / 255.0 * knot)
                .sum();
            assert!(
                (mean - value.clamp(0.0, 100.0)).abs() < 0.13,
                "{value} {mean}"
            );
        }
        assert_eq!(bin_shares(&SLOT_KNOTS, 7.0)[2], 255);
    }

    /// Plays random tournaments and checks, at every decision, that the encoder
    /// predicted correctly whether anybody still had to respond to a call.
    #[test]
    fn pending_opponents_agree_with_the_engine_at_every_decision() {
        let mut decisions = 0;
        let mut random = 0x1234_5678u64;
        for seed in 0..60 {
            let mut game = table(&[1_500; 6], seed);
            while game.status != TournamentStatus::Complete {
                let Some(seat) = game.current_actor() else {
                    game.start_next_hand().unwrap();
                    continue;
                };
                let observation = game.observation(seat).unwrap();
                let mut features = [0; FEATURE_COUNT];
                let unused = [0; STRENGTH_LEN];
                encode_with_strength(&observation, &TableMemory::new(), &unused, &mut features)
                    .unwrap();
                let waiting = hot(&features, "still_to_act").unwrap();
                if observation.to_call <= observation.players[seat].stack {
                    assert_eq!(winnable_pot(&observation), observation.pot);
                }
                let call = observation
                    .legal_actions
                    .iter()
                    .find(|legal| legal.bucket == ActionBucket::CheckCall)
                    .unwrap();
                let mut branch = game.clone();
                branch.apply_action(seat, call.action).unwrap();
                let same_round = branch.status == TournamentStatus::HandInProgress
                    && branch.current_actor().is_some_and(|next| {
                        branch.observation(next).unwrap().street == observation.street
                    });
                assert_eq!(waiting > 0, same_round, "{observation:#?}");
                decisions += 1;

                random = random
                    .wrapping_mul(6_364_136_223_846_793_005)
                    .wrapping_add(1);
                let options = &observation.legal_actions;
                let choice = &options[(random >> 33) as usize % options.len()];
                game.apply_action(seat, choice.action).unwrap();
            }
        }
        assert!(decisions > 1_000);
    }

    #[test]
    fn a_folded_opponent_no_longer_looks_live() {
        let mut game = table(&[1_500; 6], 3);
        let first = game.current_actor().unwrap();
        game.apply_action(first, PlayerAction::Fold).unwrap();
        let second = game.current_actor().unwrap();
        let features = encoded(&game.observation(second).unwrap());
        // Clockwise from the actor, the player who just folded is the last slot.
        assert_eq!(values(&features, "rival_dealt"), [1.0; 5]);
        assert_eq!(values(&features, "rival_live"), [1.0, 1.0, 1.0, 1.0, 0.0]);
        assert_eq!(hot(&features, "live_opponents"), Some(3));
    }

    #[test]
    fn eliminated_seats_do_not_leave_gaps() {
        // Seat 1 cannot post the blind out of nothing: it is skipped entirely.
        let mut observation = {
            let game = table(&[3_000, 3_000, 3_000], 5);
            game.observation(game.current_actor().unwrap()).unwrap()
        };
        let three_handed = encoded(&observation);
        assert_eq!(
            values(&three_handed, "rival_dealt"),
            [1.0, 1.0, 0.0, 0.0, 0.0]
        );
        // The same table with an extra, already eliminated seat reads the same.
        let mut gone = observation.players[2].clone();
        gone.seat = 3;
        gone.stack = 0;
        gone.state = SeatState::Eliminated;
        gone.is_button = false;
        gone.street_contribution = 0;
        gone.total_contribution = 0;
        observation.players.push(gone);
        assert_eq!(encoded(&observation), three_handed);
    }

    #[test]
    fn heads_up_prices_reduce_to_chip_odds() {
        let mut game = table(&[4_500, 4_500], 11);
        let opener = game.current_actor().unwrap();
        game.apply_action(opener, PlayerAction::RaiseTo(60))
            .unwrap();
        let defender = game.current_actor().unwrap();
        let observation = game.observation(defender).unwrap();
        let features = encoded(&observation);
        let odds = 40.0 / 120.0;
        assert!((values(&features, "pot_odds")[0] - odds).abs() < 0.003);
        assert!((values(&features, "call_price")[0] - odds).abs() < 0.003);
        assert_eq!(
            values(&features, "jam_price"),
            values(&features, "jam_chip_price")
        );
        assert_eq!(values(&features, "rival_risk_premium")[0], 0.0);
    }

    #[test]
    fn the_bubble_makes_stacking_off_expensive() {
        let game = table(&[3_000, 3_000, 3_000], 5);
        let features = encoded(&game.observation(game.current_actor().unwrap()).unwrap());
        assert_eq!(values(&features, "on_the_bubble"), [1.0]);
        assert!(values(&features, "rival_risk_premium")[0] > 0.2);
        assert!(values(&features, "jam_price")[0] > values(&features, "jam_chip_price")[0]);
    }

    #[test]
    fn reads_the_hand_like_a_player_would() {
        let kind = |hole, board| hot(&encoded(&with_cards(hole, board)), "pair_kind");
        assert_eq!(kind("Qs Qd", "Js 7d 2c"), Some(0)); // overpair
        assert_eq!(kind("As Jd", "Js 7d 2c"), Some(1)); // top pair
        assert_eq!(kind("As 7s", "Js 7d 2c"), Some(2)); // second pair
        assert_eq!(kind("As 2s", "Js 7d 2c"), Some(3)); // bottom pair
        assert_eq!(kind("9s 9d", "Js 7d 2c"), Some(4)); // under the top card
        assert_eq!(kind("3s 3d", "Js 7d 5c"), Some(5)); // small pocket pair
        assert_eq!(kind("As Kd", "Js Jd 2c"), Some(6)); // the board's pair
        assert_eq!(kind("As Kd", "Js 7d 2c"), Some(7)); // nothing yet

        let draw = encoded(&with_cards("As Ks", "Qs 7s 2d"));
        assert_eq!(values(&draw, "flush_draw"), [1.0]);
        assert_eq!(values(&draw, "nut_flush_card"), [1.0]);
        assert_eq!(hot(&draw, "overcards"), Some(2));
        let open_ended = encoded(&with_cards("9s 8d", "7c 6h 2d"));
        assert_eq!(hot(&open_ended, "straight_draw"), Some(2));
        let gutshot = encoded(&with_cards("9s 8d", "6c 5h Kd"));
        assert_eq!(hot(&gutshot, "straight_draw"), Some(1));
        let river = encoded(&with_cards("As Ks", "Qs 7s 2d 3d 9c"));
        assert_eq!(values(&river, "flush_draw"), [0.0]);
        assert_eq!(hot(&river, "straight_draw"), None);
    }

    #[test]
    fn suits_are_interchangeable() {
        assert_eq!(
            encoded(&with_cards("As Ks", "Qs 7s 2d 3c")),
            encoded(&with_cards("Ah Kh", "Qh 7h 2c 3d"))
        );
    }

    #[test]
    fn rejects_other_structures_and_broken_observations() {
        let mut observation = with_cards("As Ks", "");
        let mut output = [0; FEATURE_COUNT];
        observation.preset_id = "cash_game".to_owned();
        assert!(matches!(
            encode(&observation, &TableMemory::new(), &mut output),
            Err(EncodeError::UnsupportedPreset(_))
        ));
        let mut repeated = with_cards("As Ks", "As 7s 2d");
        repeated.street = Street::Flop;
        assert!(encode(&repeated, &TableMemory::new(), &mut output).is_err());
    }
}
