//! Loopback-only API for the PokerLab local simulator.
//!
//! HTTP tournament responses deliberately use the React application's
//! `TournamentView` shape. Live responses contain only the acting hero's
//! [`poker_engine::Observation`]-derived private information.
//!
//! The one exception to loopback is the table for friends: while the owner
//! keeps one open, its own listener answers on this computer's private addresses.

mod api;
mod friends;
mod model;
mod model_evaluation;
mod model_status;
mod policy_agent;
mod river_plan;
mod state;
mod table;

pub use api::{build_router, is_loopback_origin};
pub use model::{
    ActionRequest, AgentSelection, ApiErrorBody, CompletedTournamentView, CreateTournamentRequest,
    EvaluationRequest, EvaluationSummary, HealthResponse, ReplayResponse, ServerEvent,
    SessionResponse, TournamentMode, TournamentView,
};
pub use model_status::{OnnxAgentError, OnnxModelStatus};
pub use poker_river::Rivers;
/// Minimal research API for offline evaluation with the exact local runtime.
/// The ORT sessions remain encapsulated.
pub use policy_agent::{ModelAgent, ModelFactory};
pub use state::{
    AppState, ServerConfig, DEFAULT_ALLOWED_ORIGIN, DEFAULT_DATABASE_PATH, DEFAULT_FRIENDS_PORT,
    DEFAULT_LISTEN_ADDRESS,
};
