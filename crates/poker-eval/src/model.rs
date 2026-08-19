use std::collections::BTreeMap;

use serde::{Deserialize, Serialize};
use serde_json::Value;
use sha2::{Digest, Sha256};

pub const REPORT_SCHEMA_VERSION: u32 = 1;
pub const AGENT_MANIFEST_SCHEMA_VERSION: u32 = 1;

/// Engine-neutral description of a policy artifact.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct AgentManifest {
    pub schema_version: u32,
    pub agent_id: String,
    pub display_name: String,
    pub model_hash: String,
    pub model_format: String,
    pub feature_version: String,
    pub action_space_version: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub training_run_id: Option<String>,
    #[serde(default)]
    pub metadata: BTreeMap<String, Value>,
}

impl AgentManifest {
    pub fn new(
        agent_id: impl Into<String>,
        display_name: impl Into<String>,
        model_hash: impl Into<String>,
        model_format: impl Into<String>,
        feature_version: impl Into<String>,
        action_space_version: impl Into<String>,
    ) -> Self {
        Self {
            schema_version: AGENT_MANIFEST_SCHEMA_VERSION,
            agent_id: agent_id.into(),
            display_name: display_name.into(),
            model_hash: model_hash.into(),
            model_format: model_format.into(),
            feature_version: feature_version.into(),
            action_space_version: action_space_version.into(),
            training_run_id: None,
            metadata: BTreeMap::new(),
        }
    }

    pub fn canonical_hash_sha256(&self) -> Result<String, serde_json::Error> {
        let encoded = serde_json::to_vec(self)?;
        Ok(format!("{:x}", Sha256::digest(encoded)))
    }
}

/// One paired baseline observation from the same evaluation seed/rotation.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct PairedBaselineSample {
    pub baseline_agent_id: String,
    pub payout: f64,
    pub entry_fee: f64,
}

/// The candidate's result in one tournament.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct EvaluationSample {
    pub sample_id: String,
    pub seed: u64,
    pub lineup_id: String,
    pub candidate_seat: u8,
    pub finish_position: u8,
    pub payout: f64,
    pub entry_fee: f64,
    pub cashed: bool,
    #[serde(default)]
    pub paired_baselines: Vec<PairedBaselineSample>,
}

#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct ConfidenceInterval {
    pub confidence: f64,
    pub lower: f64,
    pub upper: f64,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct ReportMetrics {
    pub tournaments: u64,
    pub total_entry_fees: f64,
    pub total_payout: f64,
    pub expected_payout: f64,
    pub roi: f64,
    pub roi_ci: ConfidenceInterval,
    pub first_place_rate: f64,
    pub cash_rate: f64,
    pub mean_finish: f64,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct LineupMetrics {
    pub lineup_id: String,
    pub metrics: ReportMetrics,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct BaselineComparison {
    pub baseline_agent_id: String,
    pub paired_samples: u64,
    pub candidate_roi_on_pairs: f64,
    pub baseline_roi: f64,
    pub roi_delta: f64,
    pub roi_delta_ci: ConfidenceInterval,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum PromotionLabel {
    Strong,
    Experimental,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct PromotionCriterion {
    pub key: String,
    pub passed: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub observed: Option<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub threshold: Option<f64>,
    pub detail: String,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct PromotionAssessment {
    pub label: PromotionLabel,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub best_baseline_agent_id: Option<String>,
    pub criteria: Vec<PromotionCriterion>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct EvaluationMetadata {
    pub evaluation_id: String,
    pub generated_at_utc: String,
    pub config_id: String,
    pub config_version: u32,
    pub candidate_agent_id: String,
    pub evaluation_seed: u64,
    pub paid_places: u8,
    pub expected_seats: u8,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct EvaluationReport {
    pub schema_version: u32,
    pub metadata: EvaluationMetadata,
    pub aggregate: ReportMetrics,
    pub lineups: Vec<LineupMetrics>,
    pub baseline_comparisons: Vec<BaselineComparison>,
    pub seat_rotation_complete: bool,
    pub sample_fingerprint_sha256: String,
    pub promotion: PromotionAssessment,
}
