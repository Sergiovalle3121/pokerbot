//! Loopback-only API for the PokerLab local simulator.
//!
//! HTTP tournament responses deliberately use the React application's
//! `TournamentView` shape. Live responses contain only the acting hero's
//! [`poker_engine::Observation`]-derived private information.

mod api;
mod model;
mod model_agent;
mod model_evaluation;
mod onnx_agent;
mod policy_agent;
mod state;
mod table;

pub use api::{build_router, is_loopback_origin};
pub use model::{
    ActionRequest, AgentSelection, ApiErrorBody, CompletedTournamentView, CreateTournamentRequest,
    EvaluationRequest, EvaluationSummary, HealthResponse, ReplayResponse, ServerEvent,
    SessionResponse, TournamentMode, TournamentView,
};
/// Minimal research API for offline evaluation with the exact local runtime.
/// The ORT sessions, workers and recurrent state remain encapsulated.
pub use model_agent::{ModelAgent, ModelFactory};
pub use onnx_agent::{
    OnnxAgent, OnnxAgentError, OnnxAgentFactory, OnnxModelStatus, ACTION_SCHEMA_VERSION,
    FEATURE_SCHEMA_VERSION,
};
pub use policy_agent::{PolicyAgent, PolicyAgentFactory};
pub use state::{
    AppState, ServerConfig, DEFAULT_ALLOWED_ORIGIN, DEFAULT_DATABASE_PATH, DEFAULT_LISTEN_ADDRESS,
};

#[cfg(test)]
mod public_onnx_api_tests {
    use std::path::Path;
    use std::time::Duration;

    use poker_engine::{BaselineStyle, Bot};

    use super::{OnnxAgent, OnnxAgentError, OnnxAgentFactory, OnnxModelStatus};

    #[test]
    fn exported_onnx_agent_is_a_bot_and_factory_surface_is_stable() {
        fn assert_bot<T: Bot>() {}
        assert_bot::<OnnxAgent>();

        let _: fn(&Path, &Path, Duration) -> Result<OnnxAgentFactory, OnnxAgentError> =
            OnnxAgentFactory::load;
        let _: fn(&OnnxAgentFactory, u64, BaselineStyle) -> OnnxAgent =
            OnnxAgentFactory::create_agent;
        let _: fn(&OnnxAgentFactory) -> OnnxModelStatus = OnnxAgentFactory::status;
    }
}
