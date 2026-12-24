//! One interface over every model format the project has published.

use std::path::Path;
use std::sync::Arc;
use std::time::Duration;

use poker_engine::{BaselineStyle, Bot, CompletedBetting, Decision, Observation};
use poker_eval::AgentManifest;
use poker_policy::strength::StrengthTable;
use serde::{Deserialize, Serialize};
use serde_json::Value;

use crate::model_evaluation::ModelEvaluation;
use crate::onnx_agent::{OnnxAgent, OnnxAgentError, OnnxAgentFactory, OnnxModelStatus};
use crate::policy_agent::{self, PolicyAgent, PolicyAgentFactory};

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

/// A verified model of any supported version, chosen by its manifest.
#[derive(Clone)]
pub enum ModelFactory {
    /// Recurrent policy over `observation.v1`.
    Recurrent(OnnxAgentFactory),
    /// Feed-forward policy over `observation.v2`.
    Policy(PolicyAgentFactory),
}

impl ModelFactory {
    /// `timeout` limits each inference of the recurrent model, which runs on a
    /// thread of its own. The feed-forward one answers in under a millisecond.
    pub fn load(
        model_path: &Path,
        manifest_path: &Path,
        timeout: Duration,
    ) -> Result<Self, OnnxAgentError> {
        #[derive(Deserialize)]
        struct Version {
            manifest_version: String,
        }
        let version: Version = serde_json::from_slice(&std::fs::read(manifest_path)?)?;
        if version.manifest_version == policy_agent::MANIFEST_VERSION {
            PolicyAgentFactory::load(model_path, manifest_path).map(Self::Policy)
        } else {
            OnnxAgentFactory::load(model_path, manifest_path, timeout).map(Self::Recurrent)
        }
    }

    /// Precomputed hand strengths, for callers that play many tournaments.
    pub fn with_strength_table(self, table: Arc<StrengthTable>) -> Self {
        match self {
            Self::Policy(factory) => Self::Policy(factory.with_strength_table(table)),
            recurrent => recurrent,
        }
    }

    /// The same model for another thread, so that threads do not wait for one
    /// another. The recurrent model already runs on a thread of its own.
    pub fn for_worker(&self) -> Result<Self, OnnxAgentError> {
        match self {
            Self::Recurrent(factory) => Ok(Self::Recurrent(factory.clone())),
            Self::Policy(factory) => factory.for_worker().map(Self::Policy),
        }
    }

    pub fn create_agent(&self, seed: u64, fallback_style: BaselineStyle) -> ModelAgent {
        match self {
            Self::Recurrent(factory) => {
                ModelAgent::Recurrent(Box::new(factory.create_agent(seed, fallback_style)))
            }
            Self::Policy(factory) => {
                ModelAgent::Policy(Box::new(factory.create_agent(seed, fallback_style)))
            }
        }
    }

    pub fn status(&self) -> OnnxModelStatus {
        match self {
            Self::Recurrent(factory) => factory.status(),
            Self::Policy(factory) => factory.status(),
        }
    }

    /// Identity under which decisions are stored. The database keeps every
    /// agent forever, so a retrained model that keeps its name needs a new id.
    pub(crate) fn storage_manifest(&self) -> AgentManifest {
        let mut manifest = match self {
            Self::Recurrent(factory) => factory.storage_manifest(),
            Self::Policy(factory) => factory.storage_manifest(),
        };
        manifest.agent_id = format!("{}@{}", manifest.agent_id, &self.manifest_hash()[..12]);
        manifest
    }

    pub(crate) fn manifest_hash(&self) -> &str {
        match self {
            Self::Recurrent(factory) => factory.manifest_hash(),
            Self::Policy(factory) => factory.manifest_hash(),
        }
    }

    pub(crate) fn view(&self) -> ModelView {
        match self {
            Self::Recurrent(factory) => factory.status().into(),
            Self::Policy(factory) => factory.view(),
        }
    }
}

/// One seat played by a [`ModelFactory`]'s model.
pub enum ModelAgent {
    Recurrent(Box<OnnxAgent>),
    Policy(Box<PolicyAgent>),
}

impl Bot for ModelAgent {
    fn decide(&mut self, observation: &Observation) -> Decision {
        match self {
            Self::Recurrent(agent) => agent.decide(observation),
            Self::Policy(agent) => agent.decide(observation),
        }
    }

    fn hand_completed(&mut self, betting: &CompletedBetting<'_>) {
        match self {
            Self::Recurrent(agent) => agent.hand_completed(betting),
            Self::Policy(agent) => agent.hand_completed(betting),
        }
    }
}
