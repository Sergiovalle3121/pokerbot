//! The statistics of `crates/poker-eval`, from its own source files, without the
//! database that a browser cannot run.

#[path = "../../../crates/poker-eval/src/metrics.rs"]
pub mod metrics;
#[path = "../../../crates/poker-eval/src/model.rs"]
pub mod model;
#[path = "../../../crates/poker-eval/src/replay.rs"]
pub mod replay;

pub use metrics::{build_evaluation_report, BootstrapConfig, PromotionRules};
pub use model::{
    AgentManifest, EvaluationMetadata, EvaluationReport, EvaluationSample, PromotionLabel,
};
pub use replay::ReplayDocument;
