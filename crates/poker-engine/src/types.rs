use crate::{Card, HandValue, SCHEMA_VERSION};
use serde::{Deserialize, Serialize};
use std::collections::HashSet;

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct BlindLevel {
    pub small_blind: u64,
    pub big_blind: u64,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct TournamentConfig {
    pub schema_version: u32,
    pub preset_id: String,
    pub max_players: usize,
    pub initial_stack: u64,
    pub entry_fee: u64,
    pub payouts: Vec<u64>,
    pub hands_per_level: u64,
    pub blind_levels: Vec<BlindLevel>,
    pub ante: u64,
}

impl TournamentConfig {
    /// Certified v1 structure.  Values are deliberately integral so simulations
    /// never depend on floating-point rounding.
    pub fn sng6_regular_65_35_v1() -> Self {
        let levels = [
            (10, 20),
            (15, 30),
            (25, 50),
            (40, 80),
            (60, 120),
            (100, 200),
            (150, 300),
            (250, 500),
            (400, 800),
            (600, 1_200),
            (1_000, 2_000),
            (1_500, 3_000),
            (2_500, 5_000),
            (4_000, 8_000),
        ];
        Self {
            schema_version: SCHEMA_VERSION,
            preset_id: "sng6_regular_65_35_v1".to_owned(),
            max_players: 6,
            initial_stack: 1_500,
            entry_fee: 100,
            payouts: vec![390, 210],
            hands_per_level: 12,
            blind_levels: levels
                .into_iter()
                .map(|(small_blind, big_blind)| BlindLevel {
                    small_blind,
                    big_blind,
                })
                .collect(),
            ante: 0,
        }
    }
}

impl Default for TournamentConfig {
    fn default() -> Self {
        Self::sng6_regular_65_35_v1()
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Street {
    Preflop,
    Flop,
    Turn,
    River,
    Complete,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum SeatState {
    InHand,
    Folded,
    AllIn,
    Eliminated,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "kind", content = "amount", rename_all = "snake_case")]
pub enum PlayerAction {
    Fold,
    Check,
    Call,
    RaiseTo(u64),
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum ActionBucket {
    Fold,
    CheckCall,
    RaiseMin,
    Pot33,
    Pot50,
    Pot75,
    Pot100,
    Pot150,
    Pot200,
    AllIn,
    Custom,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct LegalAction {
    pub bucket: ActionBucket,
    pub action: PlayerAction,
    /// Total chips committed by the seat on this street after the action.
    pub amount_to: Option<u64>,
    pub is_all_in: bool,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct ActionProbability {
    pub bucket: ActionBucket,
    pub probability: f32,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct Decision {
    pub schema_version: u32,
    pub action: PlayerAction,
    pub bucket: ActionBucket,
    pub probabilities: Vec<ActionProbability>,
    pub latency_micros: u64,
    pub model_hash: String,
}

impl Decision {
    pub fn baseline(action: PlayerAction, bucket: ActionBucket, model_hash: String) -> Self {
        Self {
            schema_version: SCHEMA_VERSION,
            action,
            bucket,
            probabilities: vec![ActionProbability {
                bucket,
                probability: 1.0,
            }],
            latency_micros: 0,
            model_hash,
        }
    }

    /// Validates the serialized decision contract and binds it to the exact
    /// legal action advertised in the acting seat's observation.
    pub fn validate_for(&self, observation: &Observation) -> Result<(), String> {
        if self.schema_version != SCHEMA_VERSION {
            return Err(format!(
                "decision schema {} does not match {}",
                self.schema_version, SCHEMA_VERSION
            ));
        }
        if self.model_hash.len() != 64
            || !self.model_hash.bytes().all(|byte| byte.is_ascii_hexdigit())
        {
            return Err("decision model_hash must be a SHA-256 hex digest".to_owned());
        }
        if self.latency_micros >= 2_000_000 {
            return Err("decision latency must remain below two seconds".to_owned());
        }
        if self.probabilities.is_empty() {
            return Err("decision probability distribution is empty".to_owned());
        }

        let mut buckets = HashSet::with_capacity(self.probabilities.len());
        let mut total = 0.0f32;
        for entry in &self.probabilities {
            if !entry.probability.is_finite() || !(0.0..=1.0).contains(&entry.probability) {
                return Err("decision probability is not finite and bounded".to_owned());
            }
            if !buckets.insert(entry.bucket) {
                return Err("decision probability buckets must be unique".to_owned());
            }
            if entry.probability > 0.0
                && !observation
                    .legal_actions
                    .iter()
                    .any(|legal| legal.bucket == entry.bucket)
            {
                return Err("illegal action bucket has positive probability".to_owned());
            }
            total += entry.probability;
        }
        if (total - 1.0).abs() > 1.0e-5 {
            return Err("decision probabilities must sum to one".to_owned());
        }
        if !self
            .probabilities
            .iter()
            .any(|entry| entry.bucket == self.bucket && entry.probability > 0.0)
        {
            return Err("selected bucket must have positive probability".to_owned());
        }
        if !observation
            .legal_actions
            .iter()
            .any(|legal| legal.bucket == self.bucket && legal.action == self.action)
        {
            return Err("decision action/bucket pair is not legal".to_owned());
        }
        Ok(())
    }
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct ObservedPlayer {
    pub seat: usize,
    pub name: String,
    pub stack: u64,
    pub state: SeatState,
    pub street_contribution: u64,
    pub total_contribution: u64,
    pub is_button: bool,
}

/// The complete legal information set for one acting seat.
///
/// There is intentionally no opponent-hole-card field.  Private state is only
/// available in the engine and in full replays after a hand has completed.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct Observation {
    pub schema_version: u32,
    pub preset_id: String,
    pub hand_number: u64,
    pub acting_seat: usize,
    pub hero_hole_cards: [Card; 2],
    pub board: Vec<Card>,
    pub street: Street,
    pub button: usize,
    pub small_blind_seat: usize,
    pub big_blind_seat: usize,
    pub small_blind: u64,
    pub big_blind: u64,
    pub pot: u64,
    pub current_bet: u64,
    pub to_call: u64,
    pub minimum_raise_to: Option<u64>,
    pub maximum_raise_to: u64,
    pub players_remaining: usize,
    pub payouts: Vec<u64>,
    pub players: Vec<ObservedPlayer>,
    pub legal_actions: Vec<LegalAction>,
    pub action_history: Vec<ActionRecord>,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct ActionRecord {
    pub sequence: u64,
    pub street: Street,
    pub seat: usize,
    pub action: PlayerAction,
    pub paid: u64,
    pub bet_to: u64,
    pub pot_after: u64,
    pub full_raise: bool,
    pub decision_model_hash: Option<String>,
    pub decision_latency_micros: Option<u64>,
}

/// Public betting record of a completed hand; see
/// [`crate::Tournament::completed_betting`].
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct CompletedBetting<'a> {
    pub hand_number: u64,
    pub small_blind_seat: usize,
    pub big_blind_seat: usize,
    pub small_blind: u64,
    pub big_blind: u64,
    /// What each of them put in before the blinds, if they had that much.
    pub ante: u64,
    /// Zero for seats that were already eliminated.
    pub starting_stacks: Vec<u64>,
    pub actions: &'a [ActionRecord],
}

/// Hand turned face up at a showdown; see [`crate::Tournament::shown_hands`].
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct ShownHand {
    pub seat: usize,
    pub cards: [Card; 2],
    pub value: HandValue,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct AgentManifest {
    pub schema_version: u32,
    pub agent_id: String,
    pub model_sha256: String,
    pub model_format: String,
    pub feature_version: String,
    pub action_version: String,
    pub parameter_count: u64,
    pub training_run_id: String,
    pub trained_preset_ids: Vec<String>,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct LineupResult {
    pub lineup_id: String,
    pub tournaments: u64,
    pub roi: f64,
    pub expected_prize: f64,
    pub first_place_rate: f64,
    pub cash_rate: f64,
    pub mean_finish: f64,
    pub roi_ci95: [f64; 2],
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct EvaluationReport {
    pub schema_version: u32,
    pub evaluation_id: String,
    pub preset_id: String,
    pub agent_model_hash: String,
    pub created_unix_ms: u64,
    pub lineups: Vec<LineupResult>,
    pub aggregate_roi: f64,
    pub aggregate_roi_ci95: [f64; 2],
    pub label: String,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct TournamentPlayer {
    pub seat: usize,
    pub name: String,
    pub stack: u64,
    pub eliminated: bool,
    pub place: Option<usize>,
    pub prize: u64,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct HandPlayer {
    pub seat: usize,
    pub stack_at_start: u64,
    pub stack: u64,
    pub state: SeatState,
    pub hole_cards: Option<[Card; 2]>,
    pub street_contribution: u64,
    pub total_contribution: u64,
    /// Bet level at which this player last acted.  It is also used to decide
    /// whether cumulative short all-ins have reopened raising.
    pub acted_at_bet: Option<u64>,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct SidePotResult {
    pub amount: u64,
    pub contributors: Vec<usize>,
    pub eligible: Vec<usize>,
    pub winners: Vec<usize>,
    pub winning_hand: Option<HandValue>,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct HandResult {
    pub hand_number: u64,
    pub board: Vec<Card>,
    pub pots: Vec<SidePotResult>,
    pub eliminated: Vec<usize>,
    pub stack_total: u64,
}

impl HandResult {
    /// Seats that had to show their cards to win or lose a pot. Someone who
    /// folded, or who took the pot because everyone else folded, never shows.
    pub fn shown_seats(&self) -> Vec<usize> {
        let mut seats: Vec<usize> = self
            .pots
            .iter()
            .filter(|pot| pot.winning_hand.is_some() && pot.eligible.len() > 1)
            .flat_map(|pot| pot.eligible.iter().copied())
            .collect();
        seats.sort_unstable();
        seats.dedup();
        seats
    }
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "type", rename_all = "snake_case")]
pub enum ReplayEvent {
    TournamentStarted {
        preset_id: String,
        config: TournamentConfig,
        seed: u64,
        seats: Vec<String>,
    },
    HandStarted {
        hand_number: u64,
        level_index: usize,
        button: usize,
        small_blind_seat: usize,
        big_blind_seat: usize,
        small_blind: u64,
        big_blind: u64,
        deck_commitment: String,
    },
    HoleCardsDealt {
        hand_number: u64,
        cards_by_seat: Vec<(usize, [Card; 2])>,
    },
    ForcedBet {
        hand_number: u64,
        seat: usize,
        amount: u64,
        label: String,
    },
    Action {
        hand_number: u64,
        record: ActionRecord,
    },
    BoardDealt {
        hand_number: u64,
        street: Street,
        cards: Vec<Card>,
        /// Hidden in public events: a burn card is never shown at the table.
        burn: Option<Card>,
    },
    PotAwarded {
        hand_number: u64,
        result: SidePotResult,
    },
    PlayersEliminated {
        hand_number: u64,
        seats: Vec<usize>,
    },
    HandEnded {
        result: HandResult,
    },
    TournamentEnded {
        placements: Vec<(usize, usize, u64)>,
    },
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct HandState {
    pub hand_number: u64,
    pub level_index: usize,
    pub street: Street,
    pub button: usize,
    pub small_blind_seat: usize,
    pub big_blind_seat: usize,
    pub small_blind: u64,
    pub big_blind: u64,
    pub board: Vec<Card>,
    pub burned: Vec<Card>,
    pub players: Vec<HandPlayer>,
    pub current_bet: u64,
    pub last_full_raise: u64,
    pub actor: Option<usize>,
    pub action_history: Vec<ActionRecord>,
    pub deck: Vec<Card>,
    pub deck_cursor: usize,
    pub result: Option<HandResult>,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum TournamentStatus {
    Ready,
    HandInProgress,
    BetweenHands,
    Complete,
}
