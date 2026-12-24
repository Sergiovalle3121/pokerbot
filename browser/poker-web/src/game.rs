//! What the server does with each request, without its database, its network and
//! its threads. The seats, the bots, the turns and the quick test are its own code:
//! `prepare.py` cuts them out of `state.rs` and `api.rs`.

// Some of it serves only the server's database.
#![allow(dead_code)]

use poker_engine::{
    play_tournament, ActionBucket, BaselineBot, EngineError, Observation, PlayerAction,
    ReplayEvent, Tournament, TournamentConfig, TournamentStatus, SCHEMA_VERSION,
};
use poker_eval::{
    build_evaluation_report, AgentManifest, BootstrapConfig, EvaluationMetadata, EvaluationSample,
    PromotionLabel, PromotionRules,
};

use crate::model::{
    ActionKind, ActionRequest, AgentSelection, ApiErrorBody as AppError, CreateTournamentRequest,
    EvaluationRequest, EvaluationStatus, EvaluationSummary, LegalActionsView, TournamentView,
};
use crate::policy::ModelFactory;
pub(crate) use state::ManagedTournament;
use state::{player_names, Candidate, LocalBot, BASELINE_STYLES};

mod state {
    use poker_engine::{
        baseline_model_hash, BaselineBot, BaselineStyle, Bot, CompletedBetting, EngineError,
        PlayerAction, Tournament, TournamentConfig, TournamentStatus,
    };
    use poker_eval::AgentManifest;
    use poker_policy::features::{ACTION_SCHEMA_VERSION, FEATURE_SCHEMA_VERSION};

    use crate::model::{AgentSelection, TournamentMode};
    use crate::policy::{ModelAgent, ModelFactory};
    use crate::table::TableTracker;

    include!("../../generated/state.rs");
}

include!("../../generated/api.rs");

/// As `max_actions_per_tournament` in `ServerConfig::default`.
const MAX_ACTIONS: usize = 200_000;

impl AppError {
    fn bad_request(code: &'static str, message: impl Into<String>) -> Self {
        Self {
            code,
            error: message.into(),
        }
    }

    fn internal(code: &'static str, message: impl Into<String>) -> Self {
        Self::bad_request(code, message)
    }

    fn engine(error: EngineError) -> Self {
        Self::internal("engine_error", error.to_string())
    }
}

/// Only a report that nobody reads here has the date.
fn now_utc() -> String {
    String::new()
}

fn required_seed(seed: Option<u64>) -> Result<u64, AppError> {
    seed.ok_or_else(|| AppError::bad_request("missing_seed", "Falta la semilla."))
}

pub fn create(
    id: String,
    request: &CreateTournamentRequest,
    model: &ModelFactory,
) -> Result<(ManagedTournament, TournamentView), AppError> {
    let people = player_names(&request.players)
        .map_err(|reason| AppError::bad_request("invalid_players", reason))?;
    let mut table = ManagedTournament::new(
        id,
        request.mode,
        required_seed(request.seed)?,
        request.agent,
        Some(model),
        &people,
    )
    .map_err(AppError::engine)?;
    let view = play_on(&mut table)?;
    Ok((table, view))
}

pub fn view(table: &ManagedTournament) -> Result<TournamentView, AppError> {
    tournament_view(table)
}

pub fn act(
    table: &mut ManagedTournament,
    request: &ActionRequest,
) -> Result<TournamentView, AppError> {
    if request.expected_revision != table.decision_revision {
        return Err(AppError::bad_request(
            "stale_decision",
            "La decisión ya cambió; actualice el estado antes de actuar.",
        ));
    }
    let seat = table
        .acting_human()
        .ok_or_else(|| AppError::bad_request("tournament_complete", "El torneo ya terminó."))?;
    let observation = table
        .tournament
        .observation(seat)
        .map_err(AppError::engine)?;
    let action = resolve_action(&observation, request)?;
    table.play_human(seat, action).map_err(AppError::engine)?;
    play_on(table)
}

/// Lets the bots play and tells what happened until somebody has to decide.
fn play_on(table: &mut ManagedTournament) -> Result<TournamentView, AppError> {
    table.drive(MAX_ACTIONS).map_err(AppError::engine)?;
    let view = tournament_view(table)?;
    Ok(TournamentView {
        frames: table.table.take_frames(),
        ..view
    })
}

pub fn evaluate(
    request: &EvaluationRequest,
    model: &ModelFactory,
) -> Result<EvaluationSummary, AppError> {
    let candidate = match request.agent {
        AgentSelection::Baseline => Candidate::Tag,
        AgentSelection::Trained => Candidate::Model(model.clone()),
    };
    let computation = compute_evaluation(
        "web".to_owned(),
        &candidate,
        request.tournaments,
        required_seed(request.seed)?,
        request.bootstrap_iterations.unwrap_or(2_000),
        MAX_ACTIONS,
    )?;
    Ok(computation.summary)
}
