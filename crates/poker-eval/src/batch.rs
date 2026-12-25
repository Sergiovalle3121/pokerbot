use std::collections::{BTreeMap, BTreeSet};

use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use thiserror::Error;

use crate::{
    BootstrapConfig, EvaluationReport, EvaluationSample, PromotionCriterion, PromotionLabel,
    PromotionRules, RotationSchedule,
};

pub const BATCH_PLAN_SCHEMA_VERSION: u32 = 1;
pub const FROZEN_BATCH_PROTOCOL_ID: &str = "pokerlab_sng6_frozen_eval_v1";
pub const REQUIRED_TOURNAMENTS_PER_LINEUP: u64 = 100_000;
/// A bot that works out its rivers takes too long to play the whole plan. Its network plays it
/// alone, and the whole bot these first seed blocks, or the second number if the first ones do
/// not tell.
pub const WHOLE_BOT_SEED_BLOCKS: [u64; 2] = [500, 2_000];
/// What the whole bot has to win for each tournament, in entries, with the margin against it.
pub const REQUIRED_WHOLE_BOT_ROI: f64 = 1.586;
pub const REQUIRED_BATCH_LINEUPS: [&str; 7] = [
    "random",
    "nit",
    "tag",
    "lag",
    "calling_station",
    "shove_push_fold",
    "mixed",
];
const SEAT_COUNT: u8 = 6;
const PAID_PLACES: u8 = 2;
const CONFIG_ID: &str = "sng6_regular_65_35_v1";
const SEED_DERIVATION: &str = "splitmix64_by_block.v1";

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "snake_case", deny_unknown_fields)]
pub enum CandidateBackend {
    Baseline {
        policy_id: String,
    },
    Onnx {
        model_path: String,
        model_sha256: String,
        manifest_path: String,
        manifest_sha256: String,
        artifact_status: String,
        trained: bool,
        feature_version: String,
        action_space_version: String,
        /// The manifest says how to work out the rivers, but here the network plays them.
        #[serde(default, skip_serializing_if = "std::ops::Not::not")]
        network_alone: bool,
    },
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct CandidatePlan {
    pub agent_id: String,
    pub backend: CandidateBackend,
}

impl CandidatePlan {
    pub fn baseline(agent_id: impl Into<String>, policy_id: impl Into<String>) -> Self {
        Self {
            agent_id: agent_id.into(),
            backend: CandidateBackend::Baseline {
                policy_id: policy_id.into(),
            },
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct PairedBaselinePlan {
    pub agent_id: String,
    pub policy_id: String,
    pub selection_basis: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct LineupDefinition {
    pub lineup_id: String,
    pub opponent_policy_ids: Vec<String>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct BatchEvaluationPlan {
    pub schema_version: u32,
    pub protocol_id: String,
    pub plan_id: String,
    pub config_id: String,
    pub config_version: u32,
    pub seat_count: u8,
    pub paid_places: u8,
    pub entry_fee: f64,
    pub master_seed: u64,
    pub seed_derivation: String,
    pub seed_blocks_per_lineup: u64,
    pub candidate: CandidatePlan,
    pub paired_best_baseline: PairedBaselinePlan,
    pub lineups: Vec<LineupDefinition>,
    pub bootstrap: BootstrapConfig,
    pub promotion_rules: PromotionRules,
    pub action_limit_per_tournament: usize,
    pub checkpoint_every: u64,
}

impl BatchEvaluationPlan {
    /// Frozen acceptance geometry: 16,667 common seed blocks × six rotations
    /// yields 100,002 tournaments in every one of the seven required lineups.
    pub fn acceptance_default(plan_id: impl Into<String>, candidate: CandidatePlan) -> Self {
        Self::with_seed_blocks(plan_id, candidate, 16_667)
    }

    /// Useful for smoke tests. A plan below the acceptance sample floor remains
    /// valid and runnable, but the protocol gate can only label it experimental.
    pub fn with_seed_blocks(
        plan_id: impl Into<String>,
        candidate: CandidatePlan,
        seed_blocks_per_lineup: u64,
    ) -> Self {
        Self {
            schema_version: BATCH_PLAN_SCHEMA_VERSION,
            protocol_id: FROZEN_BATCH_PROTOCOL_ID.to_owned(),
            plan_id: plan_id.into(),
            config_id: CONFIG_ID.to_owned(),
            config_version: 1,
            seat_count: SEAT_COUNT,
            paid_places: PAID_PLACES,
            entry_fee: 100.0,
            master_seed: 0x504f_4b45_524c_4142,
            seed_derivation: SEED_DERIVATION.to_owned(),
            seed_blocks_per_lineup,
            candidate,
            paired_best_baseline: PairedBaselinePlan {
                agent_id: "best_known_baseline_tag_v1".to_owned(),
                policy_id: "tag".to_owned(),
                selection_basis: "precommitted_best_known_builtin_v1".to_owned(),
            },
            lineups: frozen_lineups(),
            bootstrap: BootstrapConfig::default(),
            promotion_rules: PromotionRules::default(),
            action_limit_per_tournament: 1_000_000,
            checkpoint_every: 100,
        }
    }

    pub fn validate(&self) -> Result<(), BatchProtocolError> {
        if self.schema_version != BATCH_PLAN_SCHEMA_VERSION
            || self.protocol_id != FROZEN_BATCH_PROTOCOL_ID
            || self.plan_id.trim().is_empty()
            || self.config_id != CONFIG_ID
            || self.config_version != 1
            || self.seat_count != SEAT_COUNT
            || self.paid_places != PAID_PLACES
            || self.entry_fee != 100.0
            || self.seed_derivation != SEED_DERIVATION
            || self.seed_blocks_per_lineup == 0
            || self.candidate.agent_id.trim().is_empty()
            || self.paired_best_baseline.agent_id.trim().is_empty()
            || self.paired_best_baseline.agent_id == self.candidate.agent_id
            || self.paired_best_baseline.selection_basis.trim().is_empty()
            || self.action_limit_per_tournament == 0
            || self.checkpoint_every == 0
        {
            return Err(BatchProtocolError::InvalidPlan("frozen scalar fields"));
        }
        validate_backend(&self.candidate.backend)?;
        if !is_policy_id(&self.paired_best_baseline.policy_id) {
            return Err(BatchProtocolError::InvalidPlan("paired baseline policy"));
        }
        if self.lineups != frozen_lineups() {
            return Err(BatchProtocolError::InvalidPlan(
                "the seven frozen lineup definitions",
            ));
        }
        let defaults = PromotionRules::default();
        if self.promotion_rules != defaults
            || self.promotion_rules.min_tournaments_per_lineup != REQUIRED_TOURNAMENTS_PER_LINEUP
            || self.bootstrap.iterations == 0
            || !self.bootstrap.confidence.is_finite()
            || self.bootstrap.confidence <= 0.0
            || self.bootstrap.confidence >= 1.0
        {
            return Err(BatchProtocolError::InvalidPlan(
                "bootstrap or promotion contract",
            ));
        }
        self.total_tournaments()
            .ok_or(BatchProtocolError::GeometryOverflow)?;
        Ok(())
    }

    pub fn tournaments_per_lineup(&self) -> Option<u64> {
        self.seed_blocks_per_lineup
            .checked_mul(self.seat_count as u64)
    }

    pub fn total_tournaments(&self) -> Option<u64> {
        self.tournaments_per_lineup()?
            .checked_mul(REQUIRED_BATCH_LINEUPS.len() as u64)
    }

    pub fn common_seeds(&self) -> Result<Vec<u64>, BatchProtocolError> {
        self.validate()?;
        let capacity = usize::try_from(self.seed_blocks_per_lineup)
            .map_err(|_| BatchProtocolError::GeometryOverflow)?;
        let mut seeds = Vec::with_capacity(capacity);
        for block in 0..self.seed_blocks_per_lineup {
            let stream = self
                .master_seed
                .wrapping_add(block.wrapping_mul(0xd134_2543_de82_ef95));
            seeds.push(splitmix64(stream));
        }
        Ok(seeds)
    }

    pub fn schedules(&self) -> Result<Vec<RotationSchedule>, BatchProtocolError> {
        let seeds = self.common_seeds()?;
        self.lineups
            .iter()
            .map(|lineup| {
                RotationSchedule::cyclic(
                    lineup.lineup_id.clone(),
                    self.agent_ids_for_lineup(lineup),
                    &seeds,
                )
                .map_err(|error| BatchProtocolError::Rotation(error.to_string()))
            })
            .collect()
    }

    pub fn agent_ids_for_lineup(&self, lineup: &LineupDefinition) -> Vec<String> {
        std::iter::once(self.candidate.agent_id.clone())
            .chain(
                lineup
                    .opponent_policy_ids
                    .iter()
                    .enumerate()
                    .map(|(slot, policy)| {
                        format!("{}::opponent-{}::{}", lineup.lineup_id, slot, policy)
                    }),
            )
            .collect()
    }

    pub fn canonical_sha256(&self) -> Result<String, BatchProtocolError> {
        self.validate()?;
        let bytes = serde_json::to_vec(self)
            .map_err(|error| BatchProtocolError::Serialization(error.to_string()))?;
        Ok(format!("{:x}", Sha256::digest(bytes)))
    }
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct PrecommittedEvaluationPlan {
    pub plan_sha256: String,
    pub plan: BatchEvaluationPlan,
}

impl PrecommittedEvaluationPlan {
    pub fn new(plan: BatchEvaluationPlan) -> Result<Self, BatchProtocolError> {
        let plan_sha256 = plan.canonical_sha256()?;
        Ok(Self { plan_sha256, plan })
    }

    pub fn verify(&self) -> Result<(), BatchProtocolError> {
        let actual = self.plan.canonical_sha256()?;
        if actual != self.plan_sha256 {
            return Err(BatchProtocolError::PlanHashMismatch {
                expected: self.plan_sha256.clone(),
                actual,
            });
        }
        Ok(())
    }
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct BatchGateAssessment {
    pub passed: bool,
    pub criteria: Vec<PromotionCriterion>,
}

/// Constant-memory summary of schedules validated one seed block at a time.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct BatchRotationAudit {
    pub lineup_id: String,
    pub seed_blocks: u64,
    pub rotations: u64,
    pub complete_blocks: u64,
    pub complete: bool,
}

impl BatchEvaluationPlan {
    /// Audits every block with [`RotationSchedule`] without retaining the full
    /// ~700k-assignment acceptance schedule in memory.
    pub fn rotation_audits(&self) -> Result<Vec<BatchRotationAudit>, BatchProtocolError> {
        let seeds = self.common_seeds()?;
        self.lineups
            .iter()
            .map(|lineup| {
                let agents = self.agent_ids_for_lineup(lineup);
                let mut complete_blocks = 0u64;
                let mut rotations = 0u64;
                for seed in &seeds {
                    let schedule = RotationSchedule::cyclic(
                        lineup.lineup_id.clone(),
                        agents.clone(),
                        &[*seed],
                    )
                    .map_err(|error| BatchProtocolError::Rotation(error.to_string()))?;
                    rotations = rotations.saturating_add(schedule.rotations.len() as u64);
                    if schedule.is_complete() {
                        complete_blocks += 1;
                    }
                }
                Ok(BatchRotationAudit {
                    lineup_id: lineup.lineup_id.clone(),
                    seed_blocks: seeds.len() as u64,
                    rotations,
                    complete_blocks,
                    complete: complete_blocks == seeds.len() as u64
                        && rotations == (seeds.len() as u64).saturating_mul(self.seat_count as u64),
                })
            })
            .collect()
    }
}

pub fn assess_batch_protocol(
    plan: &BatchEvaluationPlan,
    samples: &[EvaluationSample],
    schedules: &[RotationSchedule],
) -> Result<BatchGateAssessment, BatchProtocolError> {
    let audits = schedules
        .iter()
        .map(|schedule| {
            let seed_blocks = schedule
                .rotations
                .iter()
                .map(|rotation| rotation.seed_block)
                .collect::<BTreeSet<_>>()
                .len() as u64;
            BatchRotationAudit {
                lineup_id: schedule.lineup_id.clone(),
                seed_blocks,
                rotations: schedule.rotations.len() as u64,
                complete_blocks: if schedule.is_complete() {
                    seed_blocks
                } else {
                    0
                },
                complete: schedule.is_complete(),
            }
        })
        .collect::<Vec<_>>();
    assess_batch_protocol_with_audits(plan, samples, &audits)
}

pub fn assess_batch_protocol_with_audits(
    plan: &BatchEvaluationPlan,
    samples: &[EvaluationSample],
    audits: &[BatchRotationAudit],
) -> Result<BatchGateAssessment, BatchProtocolError> {
    plan.validate()?;
    let expected_per_lineup = plan
        .tournaments_per_lineup()
        .ok_or(BatchProtocolError::GeometryOverflow)?;
    let expected_total = plan
        .total_tournaments()
        .ok_or(BatchProtocolError::GeometryOverflow)?;
    let required_lineups: BTreeSet<&str> = REQUIRED_BATCH_LINEUPS.into_iter().collect();
    let observed_lineups: BTreeSet<&str> = samples
        .iter()
        .map(|sample| sample.lineup_id.as_str())
        .collect();

    let mut counts = BTreeMap::<&str, u64>::new();
    let mut triples = BTreeSet::<(&str, u64, u8)>::new();
    let mut duplicate_triple = false;
    let mut pairs_complete = true;
    let mut seats_valid = true;
    for sample in samples {
        *counts.entry(sample.lineup_id.as_str()).or_default() += 1;
        duplicate_triple |= !triples.insert((
            sample.lineup_id.as_str(),
            sample.seed,
            sample.candidate_seat,
        ));
        seats_valid &= sample.candidate_seat < plan.seat_count;
        pairs_complete &= sample.paired_baselines.len() == 1
            && sample.paired_baselines[0].baseline_agent_id == plan.paired_best_baseline.agent_id
            && sample.paired_baselines[0].entry_fee == plan.entry_fee;
    }

    let exact_lineups = observed_lineups == required_lineups;
    let exact_geometry = samples.len() as u64 == expected_total
        && exact_lineups
        && REQUIRED_BATCH_LINEUPS
            .iter()
            .all(|lineup| counts.get(lineup).copied() == Some(expected_per_lineup));
    let sample_rotation_complete = exact_geometry
        && seats_valid
        && !duplicate_triple
        && triples.len() as u64 == expected_total;

    let expected_seeds: BTreeSet<u64> = plan.common_seeds()?.into_iter().collect();
    let common_seeds_complete = exact_lineups
        && REQUIRED_BATCH_LINEUPS.iter().all(|lineup| {
            samples
                .iter()
                .filter(|sample| sample.lineup_id == *lineup)
                .map(|sample| sample.seed)
                .collect::<BTreeSet<_>>()
                == expected_seeds
        });

    let audit_by_lineup: BTreeMap<&str, &BatchRotationAudit> = audits
        .iter()
        .map(|audit| (audit.lineup_id.as_str(), audit))
        .collect();
    let schedules_complete = audit_by_lineup.len() == REQUIRED_BATCH_LINEUPS.len()
        && REQUIRED_BATCH_LINEUPS.iter().all(|lineup| {
            audit_by_lineup.get(lineup).is_some_and(|audit| {
                audit.complete
                    && audit.seed_blocks == plan.seed_blocks_per_lineup
                    && audit.complete_blocks == plan.seed_blocks_per_lineup
                    && audit.rotations == expected_per_lineup
            })
        });
    let rotations_complete = schedules_complete && sample_rotation_complete;
    let minimum_reached = REQUIRED_BATCH_LINEUPS.iter().all(|lineup| {
        counts.get(lineup).copied().unwrap_or_default() >= REQUIRED_TOURNAMENTS_PER_LINEUP
    });

    let criteria = vec![
        criterion(
            "batch_required_lineups",
            exact_lineups,
            observed_lineups.len() as f64,
            REQUIRED_BATCH_LINEUPS.len() as f64,
            "Deben existir exactamente los siete lineups congelados.",
        ),
        criterion(
            "batch_exact_geometry",
            exact_geometry,
            samples.len() as f64,
            expected_total as f64,
            "La geometría debe ser 7 lineups × 6 rotaciones × N semillas.",
        ),
        criterion(
            "batch_common_seeds",
            common_seeds_complete,
            if common_seeds_complete { 1.0 } else { 0.0 },
            1.0,
            "Todos los lineups deben usar el mismo conjunto congelado de semillas.",
        ),
        criterion(
            "batch_complete_seat_rotation",
            rotations_complete,
            if rotations_complete { 1.0 } else { 0.0 },
            1.0,
            "Cada semilla debe rotar al candidato exactamente una vez por asiento.",
        ),
        criterion(
            "batch_complete_best_baseline_pairs",
            pairs_complete && samples.len() as u64 == expected_total,
            samples
                .iter()
                .filter(|sample| {
                    sample.paired_baselines.len() == 1
                        && sample.paired_baselines[0].baseline_agent_id
                            == plan.paired_best_baseline.agent_id
                })
                .count() as f64,
            expected_total as f64,
            "Cada torneo debe tener su par contra el baseline congelado.",
        ),
        criterion(
            "batch_minimum_tournaments_per_lineup",
            minimum_reached,
            counts.values().copied().min().unwrap_or_default() as f64,
            REQUIRED_TOURNAMENTS_PER_LINEUP as f64,
            "Cada lineup necesita al menos 100,000 torneos antes de promover.",
        ),
    ];
    Ok(BatchGateAssessment {
        passed: criteria.iter().all(|criterion| criterion.passed),
        criteria,
    })
}

pub fn apply_batch_protocol_gate(report: &mut EvaluationReport, assessment: BatchGateAssessment) {
    let rotation_passed = assessment
        .criteria
        .iter()
        .find(|criterion| criterion.key == "batch_complete_seat_rotation")
        .is_some_and(|criterion| criterion.passed);
    report.seat_rotation_complete &= rotation_passed;
    report.promotion.criteria.extend(assessment.criteria);
    if !assessment.passed
        || report
            .promotion
            .criteria
            .iter()
            .any(|criterion| !criterion.passed)
    {
        report.promotion.label = PromotionLabel::Experimental;
    }
}

#[derive(Debug, Error, PartialEq, Eq)]
pub enum BatchProtocolError {
    #[error("invalid batch evaluation plan field: {0}")]
    InvalidPlan(&'static str),
    #[error("batch evaluation geometry overflows its integer representation")]
    GeometryOverflow,
    #[error("rotation schedule failed: {0}")]
    Rotation(String),
    #[error("plan serialization failed: {0}")]
    Serialization(String),
    #[error("precommitted plan hash mismatch: expected {expected}, got {actual}")]
    PlanHashMismatch { expected: String, actual: String },
}

fn frozen_lineups() -> Vec<LineupDefinition> {
    let homogeneous = |lineup: &str, policy: &str| LineupDefinition {
        lineup_id: lineup.to_owned(),
        opponent_policy_ids: vec![policy.to_owned(); 5],
    };
    vec![
        homogeneous("random", "random"),
        homogeneous("nit", "nit"),
        homogeneous("tag", "tag"),
        homogeneous("lag", "lag"),
        homogeneous("calling_station", "calling_station"),
        homogeneous("shove_push_fold", "shove_push_fold"),
        LineupDefinition {
            lineup_id: "mixed".to_owned(),
            opponent_policy_ids: ["nit", "tag", "lag", "calling_station", "shove_push_fold"]
                .into_iter()
                .map(str::to_owned)
                .collect(),
        },
    ]
}

fn validate_backend(backend: &CandidateBackend) -> Result<(), BatchProtocolError> {
    match backend {
        CandidateBackend::Baseline { policy_id } if is_policy_id(policy_id) => Ok(()),
        CandidateBackend::Onnx {
            model_path,
            model_sha256,
            manifest_path,
            manifest_sha256,
            artifact_status,
            trained,
            feature_version,
            action_space_version,
            network_alone: _,
        } if std::path::Path::new(model_path).is_absolute()
            && std::path::Path::new(manifest_path).is_absolute()
            && is_lower_sha256(model_sha256)
            && is_lower_sha256(manifest_sha256)
            && artifact_status == "trained_candidate"
            && *trained
            && feature_version == "observation.v2"
            && action_space_version == "discrete_bets.v2" =>
        {
            Ok(())
        }
        _ => Err(BatchProtocolError::InvalidPlan("candidate backend")),
    }
}

fn is_lower_sha256(value: &str) -> bool {
    value.len() == 64
        && value
            .bytes()
            .all(|byte| byte.is_ascii_digit() || (b'a'..=b'f').contains(&byte))
}

fn is_policy_id(value: &str) -> bool {
    matches!(
        value,
        "random" | "nit" | "tag" | "lag" | "calling_station" | "shove_push_fold"
    )
}

fn splitmix64(mut value: u64) -> u64 {
    value = value.wrapping_add(0x9e37_79b9_7f4a_7c15);
    value = (value ^ (value >> 30)).wrapping_mul(0xbf58_476d_1ce4_e5b9);
    value = (value ^ (value >> 27)).wrapping_mul(0x94d0_49bb_1331_11eb);
    value ^ (value >> 31)
}

fn criterion(
    key: &str,
    passed: bool,
    observed: f64,
    threshold: f64,
    detail: &str,
) -> PromotionCriterion {
    PromotionCriterion {
        key: key.to_owned(),
        passed,
        observed: Some(observed),
        threshold: Some(threshold),
        detail: detail.to_owned(),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{
        ConfidenceInterval, EvaluationMetadata, PromotionAssessment, ReportMetrics,
        REPORT_SCHEMA_VERSION,
    };

    fn smoke_plan(blocks: u64) -> BatchEvaluationPlan {
        BatchEvaluationPlan::with_seed_blocks(
            "smoke",
            CandidatePlan::baseline("candidate", "tag"),
            blocks,
        )
    }

    #[test]
    fn onnx_plan_requires_manifest_identity_provenance_and_exact_schemas() {
        let root = std::env::current_dir().unwrap();
        let candidate = CandidatePlan {
            agent_id: "candidate-onnx".to_owned(),
            backend: CandidateBackend::Onnx {
                model_path: root.join("candidate.onnx").to_string_lossy().into_owned(),
                model_sha256: "a".repeat(64),
                manifest_path: root
                    .join("candidate.manifest.json")
                    .to_string_lossy()
                    .into_owned(),
                manifest_sha256: "b".repeat(64),
                artifact_status: "trained_candidate".to_owned(),
                trained: true,
                feature_version: "observation.v2".to_owned(),
                action_space_version: "discrete_bets.v2".to_owned(),
                network_alone: false,
            },
        };
        let plan = BatchEvaluationPlan::with_seed_blocks("onnx-contract", candidate, 1);
        plan.validate().unwrap();

        // Only the plan of a network that plays without its rivers says something new, so the
        // hashes of all the earlier plans are still theirs.
        let mut alone = plan.clone();
        let CandidateBackend::Onnx { network_alone, .. } = &mut alone.candidate.backend else {
            panic!("expected ONNX backend");
        };
        *network_alone = true;
        let text = |plan: &BatchEvaluationPlan| serde_json::to_string(plan).unwrap();
        assert!(!text(&plan).contains("network_alone"));
        assert!(text(&alone).contains(r#""network_alone":true"#));
        assert_ne!(plan.canonical_sha256(), alone.canonical_sha256());
        for plan in [&plan, &alone] {
            let read: BatchEvaluationPlan = serde_json::from_str(&text(plan)).unwrap();
            assert_eq!(read, *plan);
        }

        let mut invalid = plan.clone();
        let CandidateBackend::Onnx {
            action_space_version,
            ..
        } = &mut invalid.candidate.backend
        else {
            panic!("expected ONNX backend");
        };
        *action_space_version = "actions.v1".to_owned();
        assert_eq!(
            invalid.validate(),
            Err(BatchProtocolError::InvalidPlan("candidate backend"))
        );

        let mut invalid = plan;
        let CandidateBackend::Onnx { trained, .. } = &mut invalid.candidate.backend else {
            panic!("expected ONNX backend");
        };
        *trained = false;
        assert_eq!(
            invalid.validate(),
            Err(BatchProtocolError::InvalidPlan("candidate backend"))
        );
    }

    fn complete_smoke_samples(plan: &BatchEvaluationPlan) -> Vec<EvaluationSample> {
        let seeds = plan.common_seeds().unwrap();
        REQUIRED_BATCH_LINEUPS
            .iter()
            .flat_map(|lineup| {
                seeds.iter().flat_map(move |seed| {
                    (0..6).map(move |seat| EvaluationSample {
                        sample_id: format!("{lineup}-{seed}-{seat}"),
                        seed: *seed,
                        lineup_id: (*lineup).to_owned(),
                        candidate_seat: seat,
                        finish_position: 3,
                        payout: 0.0,
                        entry_fee: 100.0,
                        cashed: false,
                        paired_baselines: vec![crate::PairedBaselineSample {
                            baseline_agent_id: plan.paired_best_baseline.agent_id.clone(),
                            payout: 0.0,
                            entry_fee: 100.0,
                        }],
                    })
                })
            })
            .collect()
    }

    #[test]
    fn frozen_geometry_is_seven_times_six_times_seed_blocks() {
        let plan = smoke_plan(3);
        assert_eq!(plan.tournaments_per_lineup(), Some(18));
        assert_eq!(plan.total_tournaments(), Some(7 * 6 * 3));
        let schedules = plan.schedules().unwrap();
        assert_eq!(schedules.len(), 7);
        assert!(schedules.iter().all(RotationSchedule::is_complete));
        assert!(schedules
            .iter()
            .all(|schedule| schedule.rotations.len() == 18));
        assert_eq!(
            plan.common_seeds().unwrap(),
            plan.common_seeds().unwrap(),
            "seed derivation must be reproducible"
        );
    }

    #[test]
    fn complete_smoke_geometry_still_fails_the_hundred_thousand_floor() {
        let plan = smoke_plan(2);
        let samples = complete_smoke_samples(&plan);
        let gate = assess_batch_protocol(&plan, &samples, &plan.schedules().unwrap()).unwrap();
        assert!(!gate.passed);
        assert!(
            gate.criteria
                .iter()
                .find(|criterion| criterion.key == "batch_exact_geometry")
                .unwrap()
                .passed
        );
        assert!(
            !gate
                .criteria
                .iter()
                .find(|criterion| criterion.key == "batch_minimum_tournaments_per_lineup")
                .unwrap()
                .passed
        );
    }

    #[test]
    fn missing_pair_or_lineup_is_fail_closed_even_if_core_says_strong() {
        let plan = smoke_plan(1);
        let mut samples = complete_smoke_samples(&plan);
        samples[0].paired_baselines.clear();
        samples.retain(|sample| sample.lineup_id != "random");
        let gate = assess_batch_protocol(&plan, &samples, &plan.schedules().unwrap()).unwrap();
        assert!(!gate.passed);

        let metric = ReportMetrics {
            tournaments: 1,
            total_entry_fees: 100.0,
            total_payout: 390.0,
            expected_payout: 390.0,
            roi: 2.9,
            roi_ci: ConfidenceInterval {
                confidence: 0.95,
                lower: 1.0,
                upper: 3.0,
            },
            first_place_rate: 1.0,
            cash_rate: 1.0,
            mean_finish: 1.0,
        };
        let mut report = EvaluationReport {
            schema_version: REPORT_SCHEMA_VERSION,
            metadata: EvaluationMetadata {
                evaluation_id: "fake".into(),
                generated_at_utc: "test".into(),
                config_id: CONFIG_ID.into(),
                config_version: 1,
                candidate_agent_id: "candidate".into(),
                evaluation_seed: 1,
                paid_places: 2,
                expected_seats: 6,
            },
            aggregate: metric,
            lineups: vec![],
            baseline_comparisons: vec![],
            seat_rotation_complete: true,
            sample_fingerprint_sha256: "0".repeat(64),
            promotion: PromotionAssessment {
                label: PromotionLabel::Strong,
                best_baseline_agent_id: Some("baseline".into()),
                criteria: vec![],
            },
        };
        apply_batch_protocol_gate(&mut report, gate);
        assert_eq!(report.promotion.label, PromotionLabel::Experimental);
    }

    #[test]
    fn hash_verification_rejects_post_commit_edits() {
        let mut committed = PrecommittedEvaluationPlan::new(smoke_plan(1)).unwrap();
        committed.plan.master_seed ^= 1;
        assert!(matches!(
            committed.verify(),
            Err(BatchProtocolError::PlanHashMismatch { .. })
        ));
    }
}
