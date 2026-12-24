//! Loopback-only API for the PokerLab local simulator.
//!
//! HTTP tournament responses deliberately use the React application's
//! `TournamentView` shape. Live responses contain only the acting hero's
//! [`poker_engine::Observation`]-derived private information.

mod api;
mod model;
mod model_evaluation;
mod model_status;
mod policy_agent;
mod state;
mod table;

pub use api::{build_router, is_loopback_origin};
pub use model::{
    ActionRequest, AgentSelection, ApiErrorBody, CompletedTournamentView, CreateTournamentRequest,
    EvaluationRequest, EvaluationSummary, HealthResponse, ReplayResponse, ServerEvent,
    SessionResponse, TournamentMode, TournamentView,
};
pub use model_status::{OnnxAgentError, OnnxModelStatus};
/// Minimal research API for offline evaluation with the exact local runtime.
/// The ORT sessions remain encapsulated.
pub use policy_agent::{ModelAgent, ModelFactory};
pub use state::{
    AppState, ServerConfig, DEFAULT_ALLOWED_ORIGIN, DEFAULT_DATABASE_PATH, DEFAULT_LISTEN_ADDRESS,
};
