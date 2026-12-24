use serde::{Deserialize, Serialize};

use poker_eval::ReplayDocument;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum TournamentMode {
    Human,
    Auto,
}

/// Who plays the seats without a person. A model can only be requested by what
/// its manifest declares, so an untrained one never passes for a trained one.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum AgentSelection {
    #[default]
    Baseline,
    OnnxSmoke,
    Trained,
}

#[derive(Debug, Clone, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct CreateTournamentRequest {
    pub mode: TournamentMode,
    #[serde(default)]
    pub agent: AgentSelection,
    #[serde(default)]
    pub seed: Option<u64>,
    /// Names of the people at this computer, one to six, in `human` mode. They
    /// take turns on the same screen and bots fill the other seats.
    #[serde(default)]
    pub players: Vec<String>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum ActionKind {
    Fold,
    CheckCall,
    Raise,
    AllIn,
}

#[derive(Debug, Clone, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ActionRequest {
    pub kind: ActionKind,
    pub expected_revision: u64,
    #[serde(default)]
    pub raise_to: Option<u64>,
}

#[derive(Debug, Clone, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct EvaluationRequest {
    pub tournaments: u32,
    /// `baseline` measures the scripted TAG, the others the loaded model.
    #[serde(default)]
    pub agent: AgentSelection,
    #[serde(default)]
    pub seed: Option<u64>,
    #[serde(default)]
    pub bootstrap_iterations: Option<u32>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct HealthResponse {
    pub status: &'static str,
    pub service: &'static str,
    pub schema_version: u32,
    pub database_schema_version: u32,
}

#[derive(Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SessionResponse {
    pub access_token: String,
    pub token_type: &'static str,
    pub websocket_protocol: String,
    pub allowed_origin: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CardView {
    pub rank: String,
    pub suit: &'static str,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum StreetView {
    Preflop,
    Flop,
    Turn,
    River,
    Showdown,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
pub enum SeatStatusView {
    #[serde(rename = "active")]
    Active,
    #[serde(rename = "folded")]
    Folded,
    #[serde(rename = "all-in")]
    AllIn,
    #[serde(rename = "out")]
    Out,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SeatView {
    pub seat: usize,
    pub name: String,
    pub stack: u64,
    pub bet: u64,
    pub status: SeatStatusView,
    pub is_human: bool,
    pub is_dealer: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub cards: Option<Vec<CardView>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub last_action: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub place: Option<usize>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub prize: Option<u64>,
}

/// Chips a seat won in a hand, without its own uncalled bet.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct WinnerView {
    pub seat: usize,
    pub amount: u64,
    /// Name of the winning hand, when it had to be shown.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub hand: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ShownHandView {
    pub seat: usize,
    pub cards: Vec<CardView>,
    pub hand: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct EliminationView {
    pub seat: usize,
    pub place: usize,
    pub prize: u64,
}

/// How a hand ended, as everyone at the table saw it.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct HandResultView {
    pub winners: Vec<WinnerView>,
    pub shown: Vec<ShownHandView>,
    pub eliminated: Vec<EliminationView>,
}

/// One step of the game between two human decisions: a blind, a bot's action,
/// a new street or the end of a hand. Clients play them back in order.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TableFrame {
    pub hand_index: u64,
    pub level_index: usize,
    pub street: StreetView,
    pub button_seat: usize,
    /// Seat whose action this frame shows.
    pub acting_seat: Option<usize>,
    pub pot: u64,
    pub board: Vec<CardView>,
    pub seats: Vec<SeatView>,
    pub message: String,
    pub logs: Vec<ActionLogView>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub result: Option<HandResultView>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ActionLogView {
    pub id: String,
    pub hand: u64,
    pub text: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub tone: Option<&'static str>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LegalActionsView {
    pub can_fold: bool,
    pub can_check_call: bool,
    pub can_raise: bool,
    pub can_all_in: bool,
    pub call_amount: u64,
    pub min_raise_to: u64,
    pub max_raise_to: u64,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CompletedTournamentView {
    pub tournament_id: String,
    pub ruleset_id: String,
    pub ruleset_version: u32,
    pub replay_hash: String,
    pub started_at_utc: String,
    pub completed_at_utc: String,
}

/// Directly compatible with `app/types.ts::TournamentView`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TournamentView {
    pub schema_version: u32,
    pub tournament_id: String,
    pub ruleset_id: String,
    /// Decimal seed only after completion; exactly `redacted` while live.
    pub seed: String,
    pub mode: TournamentMode,
    pub agent_selection: AgentSelection,
    pub agent_label: String,
    /// Bot decisions taken by the scripted substitute because the model failed.
    pub fallback_decisions: u64,
    /// Optimistic-concurrency nonce for the current human decision boundary.
    pub decision_revision: u64,
    pub hand_index: u64,
    pub level_index: usize,
    pub street: StreetView,
    pub button_seat: usize,
    pub acting_seat: Option<usize>,
    pub pot: u64,
    pub board: Vec<CardView>,
    pub seats: Vec<SeatView>,
    pub hero_seat: Option<usize>,
    pub legal_actions: Option<LegalActionsView>,
    pub logs: Vec<ActionLogView>,
    pub completed: bool,
    pub message: String,
    /// What happened since the previous human decision. Only the response to
    /// that decision carries it; a later read returns the current state alone.
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub frames: Vec<TableFrame>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "kebab-case")]
pub enum EvaluationStatus {
    NotRun,
    Experimental,
    Strong,
}

/// Directly compatible with `app/types.ts::EvaluationSummary` plus an id.
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct EvaluationSummary {
    pub evaluation_id: String,
    /// Identifies the policy that was measured against the scripted bots.
    pub candidate_agent_id: String,
    pub tournaments: u64,
    pub roi: f64,
    pub roi_low: f64,
    pub roi_high: f64,
    pub first_rate: f64,
    pub cash_rate: f64,
    pub avg_place: f64,
    pub status: EvaluationStatus,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ReplayResponse {
    pub replay_hash: String,
    pub replay: ReplayDocument,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(
    tag = "type",
    rename_all = "snake_case",
    rename_all_fields = "camelCase"
)]
pub enum ServerEvent {
    Connected { schema_version: u32 },
    Snapshot { tournament: Box<TournamentView> },
    EvaluationCompleted { evaluation: EvaluationSummary },
    ResyncRequired,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ApiErrorBody {
    pub code: &'static str,
    pub error: String,
}
