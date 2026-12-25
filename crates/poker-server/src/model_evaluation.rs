//! Published measurements of a model's playing strength.

use std::collections::BTreeSet;
use std::path::Path;

use poker_eval::{
    PromotionRules, REQUIRED_BATCH_LINEUPS, REQUIRED_WHOLE_BOT_ROI, WHOLE_BOT_SEED_BLOCKS,
};
use serde::{Deserialize, Serialize};

const EVALUATION_VERSION: &str = "model_evaluation.v1";
/// Group that holds the results of the frozen protocol.
const PROTOCOL_GROUP: &str = "frozen_protocol";
/// The same for the part that the whole bot plays, if it works out its rivers. The other group
/// is about its network alone then.
const WHOLE_BOT_GROUP: &str = "whole_bot";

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
        works_out_rivers: bool,
    ) -> Option<Self> {
        let path = model_path.with_extension("evaluation.json");
        let bytes = std::fs::read(&path).ok()?;
        match serde_json::from_slice::<Self>(&bytes) {
            Ok(mut evaluation)
                if evaluation.schema_version == EVALUATION_VERSION
                    && evaluation.model_sha256 == model_sha256
                    && evaluation.manifest_sha256 == manifest_sha256 =>
            {
                if evaluation.strength_label == StrengthLabel::Strong
                    && !(evaluation.passes_protocol()
                        && (evaluation.passes_as_a_whole() || !works_out_rivers))
                {
                    tracing::warn!(path = %path.display(), "the results do not support the strong label");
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

    /// Whether the file shows the results that a `strong` label stands for: every
    /// line-up of the protocol, complete, and good enough to be promoted. The
    /// comparison with the baselines is not in the file, only in the report.
    fn passes_protocol(&self) -> bool {
        let rules = PromotionRules::default();
        self.groups.iter().any(|group| {
            let names: BTreeSet<_> = group.opponents.iter().map(|result| &result.name).collect();
            group.id == PROTOCOL_GROUP
                && group.opponents.len() == REQUIRED_BATCH_LINEUPS.len()
                && names.len() == REQUIRED_BATCH_LINEUPS.len()
                && group.opponents.iter().all(|result| {
                    result.tournaments >= rules.min_tournaments_per_lineup
                        && result.roi >= rules.min_lineup_roi
                })
                && group
                    .total
                    .as_ref()
                    .is_some_and(|total| total.roi_low > rules.min_aggregate_roi_ci_lower)
        })
    }

    /// Whether it shows that the whole bot has played its part, and what it won.
    fn passes_as_a_whole(&self) -> bool {
        let seats = REQUIRED_BATCH_LINEUPS.len() as u64 * 6;
        self.groups.iter().any(|group| {
            group.id == WHOLE_BOT_GROUP
                && group.total.as_ref().is_some_and(|total| {
                    total.tournaments >= WHOLE_BOT_SEED_BLOCKS[0] * seats
                        && total.roi_low >= REQUIRED_WHOLE_BOT_ROI
                })
        })
    }
}
