//! Evaluation, replay, and SQLite storage primitives for PokerLab.
//!
//! This crate intentionally does not depend on the poker engine. Its public
//! types are versioned, serializable adapters that can be populated by any
//! rules implementation without exposing hidden information to agents.

pub mod batch;
pub mod metrics;
pub mod model;
pub mod replay;
pub mod rotation;
pub mod storage;

pub use batch::{
    apply_batch_protocol_gate, assess_batch_protocol, assess_batch_protocol_with_audits,
    BatchEvaluationPlan, BatchGateAssessment, BatchProtocolError, BatchRotationAudit,
    CandidateBackend, CandidatePlan, LineupDefinition, PairedBaselinePlan,
    PrecommittedEvaluationPlan, BATCH_PLAN_SCHEMA_VERSION, FROZEN_BATCH_PROTOCOL_ID,
    REQUIRED_BATCH_LINEUPS, REQUIRED_TOURNAMENTS_PER_LINEUP, REQUIRED_WHOLE_BOT_ROI,
    WHOLE_BOT_SEED_BLOCKS,
};
pub use metrics::{
    bootstrap_mean_ci, build_evaluation_report, fingerprint_samples, BootstrapConfig,
    EvaluationError, PromotionRules,
};
pub use model::{
    AgentManifest, BaselineComparison, ConfidenceInterval, EvaluationMetadata, EvaluationReport,
    EvaluationSample, LineupMetrics, PairedBaselineSample, PromotionAssessment, PromotionCriterion,
    PromotionLabel, ReportMetrics, AGENT_MANIFEST_SCHEMA_VERSION, REPORT_SCHEMA_VERSION,
};
pub use replay::{
    ReplayDocument, ReplayEvent, ReplaySeat, ReplayValidationError, ReplayVisibility,
    REPLAY_SCHEMA_VERSION,
};
pub use rotation::{RotationError, RotationSchedule, SeatRotation, ROTATION_SCHEMA_VERSION};
pub use storage::{
    ActionRecord, CompletedTournamentSummary, EvaluationRunRecord, EvaluationRunStatus, HandRecord,
    SqliteStore, StorageError, TournamentRecord, TournamentStatus, LATEST_SCHEMA_VERSION,
};
