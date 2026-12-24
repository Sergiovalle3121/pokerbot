//! Published measurements of a model's playing strength.

use std::path::Path;

use poker_eval::{REQUIRED_BATCH_LINEUPS, REQUIRED_TOURNAMENTS_PER_LINEUP};
use serde::{Deserialize, Serialize};

const EVALUATION_VERSION: &str = "model_evaluation.v1";
/// Group that holds the results of the frozen protocol.
const PROTOCOL_GROUP: &str = "frozen_protocol";

/// Results of the offline runs that measured one exact model. They live in
/// `<model>.evaluation.json`, apart from the manifest, because the runs come
/// after the manifest and freeze its hash.
#[derive(Debug, Clone, Deserialize, Serialize)]
#[serde(deny_unknown_fields, rename_all(serialize = "camelCase"))]
pub struct ModelEvaluation {
    pub schema_version: String,
    pub model_sha256: String,
    pub manifest_sha256: String,
    pub strength_label: StrengthLabel,
    pub groups: Vec<EvaluationGroup>,
}

/// `Strong` means that the complete frozen protocol said so.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum StrengthLabel {
    Experimental,
    Strong,
}

/// One set of tournaments, with the names people read in the app.
#[derive(Debug, Clone, Deserialize, Serialize)]
#[serde(deny_unknown_fields, rename_all(serialize = "camelCase"))]
pub struct EvaluationGroup {
    pub id: String,
    pub title: String,
    pub description: String,
    /// Left out when an average over these opponents would mean nothing.
    pub total: Option<MeasuredResult>,
    pub opponents: Vec<MeasuredResult>,
    /// Other players in the same tournaments, to compare against.
    pub references: Vec<MeasuredResult>,
}

#[derive(Debug, Clone, Deserialize, Serialize)]
#[serde(deny_unknown_fields, rename_all(serialize = "camelCase"))]
pub struct MeasuredResult {
    pub name: String,
    pub tournaments: u64,
    pub roi: f64,
    /// Bounds of the 95 % confidence interval.
    pub roi_low: f64,
    pub roi_high: f64,
    pub first_rate: f64,
    pub cash_rate: f64,
}

impl ModelEvaluation {
    /// The published evaluation of this model, if it has one. A file about
    /// other weights says nothing about these, so it is ignored with a warning.
    pub(crate) fn beside(
        model_path: &Path,
        model_sha256: &str,
        manifest_sha256: &str,
    ) -> Option<Self> {
        let path = model_path.with_extension("evaluation.json");
        let bytes = std::fs::read(&path).ok()?;
        match serde_json::from_slice::<Self>(&bytes) {
            Ok(mut evaluation)
                if evaluation.schema_version == EVALUATION_VERSION
                    && evaluation.model_sha256 == model_sha256
                    && evaluation.manifest_sha256 == manifest_sha256 =>
            {
                if !evaluation.has_complete_protocol() {
                    evaluation.strength_label = StrengthLabel::Experimental;
                }
                Some(evaluation)
            }
            Ok(_) => {
                tracing::warn!(path = %path.display(), "the evaluation belongs to another model");
                None
            }
            Err(error) => {
                tracing::warn!(path = %path.display(), %error, "the evaluation is not readable");
                None
            }
        }
    }

    /// Whether the file shows the results that a `strong` label stands for.
    fn has_complete_protocol(&self) -> bool {
        self.groups.iter().any(|group| {
            group.id == PROTOCOL_GROUP
                && group.opponents.len() == REQUIRED_BATCH_LINEUPS.len()
                && group
                    .opponents
                    .iter()
                    .all(|result| result.tournaments >= REQUIRED_TOURNAMENTS_PER_LINEUP)
        })
    }
}
