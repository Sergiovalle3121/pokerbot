//! What the server says about the model it plays with, or about why it has none.

use serde::Serialize;
use serde_json::Value;
use thiserror::Error;

use crate::model_evaluation::ModelEvaluation;

/// Versions under which every database stores the bots of fixed rules; it would not
/// accept them with others. The status shows them too when there is no model.
pub(crate) const FEATURE_SCHEMA_VERSION: &str = "observation.v1";
pub(crate) const ACTION_SCHEMA_VERSION: &str = "discrete_bets.v1";

#[derive(Debug, Error)]
pub enum OnnxAgentError {
    #[error("could not read model artifact: {0}")]
    Io(#[from] std::io::Error),
    #[error("could not parse canonical model manifest: {0}")]
    ManifestJson(#[from] serde_json::Error),
    #[error("canonical model manifest failed validation: {0}")]
    InvalidManifest(&'static str),
    #[error("model SHA-256 does not match its canonical manifest")]
    ModelHashMismatch,
    #[error("ONNX Runtime backend failed: {0}")]
    Backend(String),
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct OnnxModelStatus {
    pub available: bool,
    pub backend: &'static str,
    pub agent_id: Option<String>,
    pub model_sha256: Option<String>,
    pub manifest_sha256: Option<String>,
    pub artifact_status: Option<String>,
    pub trained: bool,
    /// A manifest alone is never sufficient to claim strength.
    pub strength_label: &'static str,
    pub feature_schema_version: &'static str,
    pub action_schema_version: &'static str,
    pub error: Option<String>,
}

impl OnnxModelStatus {
    pub(crate) fn disabled() -> Self {
        Self {
            available: false,
            backend: "onnxruntime-cpu",
            agent_id: None,
            model_sha256: None,
            manifest_sha256: None,
            artifact_status: None,
            trained: false,
            strength_label: "experimental",
            feature_schema_version: FEATURE_SCHEMA_VERSION,
            action_schema_version: ACTION_SCHEMA_VERSION,
            error: Some("disabled".to_owned()),
        }
    }

    pub(crate) fn unavailable(error: &OnnxAgentError) -> Self {
        Self {
            error: Some(error.to_string()),
            ..Self::disabled()
        }
    }
}

/// Everything the app tells people about the loaded model.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ModelView {
    #[serde(flatten)]
    pub status: OnnxModelStatus,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub description: Option<String>,
    /// How it was trained, as recorded in its manifest.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub training: Option<Value>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub evaluation: Option<ModelEvaluation>,
}

impl From<OnnxModelStatus> for ModelView {
    fn from(status: OnnxModelStatus) -> Self {
        Self {
            status,
            description: None,
            training: None,
            evaluation: None,
        }
    }
}
