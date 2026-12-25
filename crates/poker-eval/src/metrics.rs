use std::collections::{BTreeMap, BTreeSet};

use rand::{Rng, SeedableRng};
use rand_chacha::ChaCha8Rng;
use rand_distr::{Binomial, Distribution};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use thiserror::Error;

use crate::model::{
    BaselineComparison, ConfidenceInterval, EvaluationMetadata, EvaluationReport, EvaluationSample,
    LineupMetrics, PromotionAssessment, PromotionCriterion, PromotionLabel, ReportMetrics,
    REPORT_SCHEMA_VERSION,
};

#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct BootstrapConfig {
    pub iterations: usize,
    pub confidence: f64,
    pub seed: u64,
}

impl Default for BootstrapConfig {
    fn default() -> Self {
        Self {
            iterations: 10_000,
            confidence: 0.95,
            seed: 0x504f_4b45_524c_4142,
        }
    }
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct PromotionRules {
    pub min_aggregate_roi_ci_lower: f64,
    pub min_best_baseline_delta_ci_lower: f64,
    pub min_lineup_roi: f64,
    pub min_tournaments_per_lineup: u64,
    pub require_complete_seat_rotation: bool,
}

impl Default for PromotionRules {
    fn default() -> Self {
        Self {
            min_aggregate_roi_ci_lower: 0.0,
            min_best_baseline_delta_ci_lower: 0.0,
            min_lineup_roi: -0.05,
            min_tournaments_per_lineup: 100_000,
            require_complete_seat_rotation: true,
        }
    }
}

#[derive(Debug, Error, PartialEq)]
pub enum EvaluationError {
    #[error("evaluation needs at least one tournament sample")]
    EmptySamples,
    #[error("bootstrap iterations must be greater than zero")]
    InvalidBootstrapIterations,
    #[error("bootstrap confidence must be finite and between zero and one")]
    InvalidBootstrapConfidence,
    #[error("sample `{sample_id}` is duplicated")]
    DuplicateSampleId { sample_id: String },
    #[error("sample `{sample_id}` has invalid {field}")]
    InvalidSample {
        sample_id: String,
        field: &'static str,
    },
    #[error("sample `{sample_id}` repeats baseline `{baseline_agent_id}`")]
    DuplicateBaseline {
        sample_id: String,
        baseline_agent_id: String,
    },
    #[error("metadata has invalid {0}")]
    InvalidMetadata(&'static str),
    #[error("promotion rules contain an invalid threshold")]
    InvalidPromotionRules,
    #[error("metric input contains a non-finite number")]
    NonFiniteMetric,
    #[error("metric vectors must be non-empty and have equal lengths")]
    InvalidMetricVectors,
    #[error("bootstrap category distribution is invalid")]
    InvalidBootstrapDistribution,
    #[error("failed to serialize samples for fingerprinting: {0}")]
    FingerprintSerialization(String),
}

/// Percentile bootstrap for an arithmetic mean. The same values, config, and
/// seed always produce the same interval on every supported platform.
pub fn bootstrap_mean_ci(
    values: &[f64],
    config: BootstrapConfig,
) -> Result<ConfidenceInterval, EvaluationError> {
    validate_bootstrap(config)?;
    if values.is_empty() {
        return Err(EvaluationError::InvalidMetricVectors);
    }
    if values.iter().any(|value| !value.is_finite()) {
        return Err(EvaluationError::NonFiniteMetric);
    }

    let mut rng = ChaCha8Rng::seed_from_u64(config.seed);
    let mut estimates = Vec::with_capacity(config.iterations);
    for _ in 0..config.iterations {
        let sum = (0..values.len())
            .map(|_| values[rng.gen_range(0..values.len())])
            .sum::<f64>();
        if !sum.is_finite() {
            return Err(EvaluationError::NonFiniteMetric);
        }
        estimates.push(sum / values.len() as f64);
    }
    Ok(percentile_interval(estimates, config.confidence))
}

pub fn build_evaluation_report(
    metadata: EvaluationMetadata,
    samples: &[EvaluationSample],
    bootstrap: BootstrapConfig,
    promotion_rules: &PromotionRules,
    seat_rotation_complete: bool,
) -> Result<EvaluationReport, EvaluationError> {
    validate_bootstrap(bootstrap)?;
    validate_promotion_rules(promotion_rules)?;
    validate_metadata(&metadata)?;
    validate_samples(&metadata, samples)?;

    let mut canonical_samples = samples.iter().collect::<Vec<_>>();
    canonical_samples.sort_by(|left, right| left.sample_id.cmp(&right.sample_id));
    let aggregate = calculate_metrics_from_refs(
        &canonical_samples,
        namespaced_bootstrap(bootstrap, "aggregate"),
    )?;

    let mut by_lineup: BTreeMap<&str, Vec<&EvaluationSample>> = BTreeMap::new();
    for sample in &canonical_samples {
        by_lineup
            .entry(sample.lineup_id.as_str())
            .or_default()
            .push(*sample);
    }
    let lineups = by_lineup
        .into_iter()
        .map(|(lineup_id, lineup_samples)| {
            let config = namespaced_bootstrap(bootstrap, &format!("lineup:{lineup_id}"));
            calculate_metrics_from_refs(&lineup_samples, config).map(|metrics| LineupMetrics {
                lineup_id: lineup_id.to_owned(),
                metrics,
            })
        })
        .collect::<Result<Vec<_>, _>>()?;

    let baseline_comparisons = calculate_baselines(&canonical_samples, bootstrap)?;
    let promotion = assess_promotion(
        &aggregate,
        &lineups,
        &baseline_comparisons,
        promotion_rules,
        seat_rotation_complete,
    );
    let sample_fingerprint_sha256 = fingerprint_samples(samples)?;

    Ok(EvaluationReport {
        schema_version: REPORT_SCHEMA_VERSION,
        metadata,
        aggregate,
        lineups,
        baseline_comparisons,
        seat_rotation_complete,
        sample_fingerprint_sha256,
        promotion,
    })
}

fn validate_bootstrap(config: BootstrapConfig) -> Result<(), EvaluationError> {
    if config.iterations == 0 {
        return Err(EvaluationError::InvalidBootstrapIterations);
    }
    if !config.confidence.is_finite() || config.confidence <= 0.0 || config.confidence >= 1.0 {
        return Err(EvaluationError::InvalidBootstrapConfidence);
    }
    Ok(())
}

fn validate_promotion_rules(rules: &PromotionRules) -> Result<(), EvaluationError> {
    if !rules.min_aggregate_roi_ci_lower.is_finite()
        || !rules.min_best_baseline_delta_ci_lower.is_finite()
        || !rules.min_lineup_roi.is_finite()
        || rules.min_tournaments_per_lineup == 0
    {
        return Err(EvaluationError::InvalidPromotionRules);
    }
    Ok(())
}

fn validate_metadata(metadata: &EvaluationMetadata) -> Result<(), EvaluationError> {
    if metadata.evaluation_id.trim().is_empty() {
        return Err(EvaluationError::InvalidMetadata("evaluation_id"));
    }
    if metadata.config_id.trim().is_empty() {
        return Err(EvaluationError::InvalidMetadata("config_id"));
    }
    if metadata.candidate_agent_id.trim().is_empty() {
        return Err(EvaluationError::InvalidMetadata("candidate_agent_id"));
    }
    if metadata.expected_seats < 2 {
        return Err(EvaluationError::InvalidMetadata("expected_seats"));
    }
    if metadata.paid_places == 0 || metadata.paid_places >= metadata.expected_seats {
        return Err(EvaluationError::InvalidMetadata("paid_places"));
    }
    Ok(())
}

fn validate_samples(
    metadata: &EvaluationMetadata,
    samples: &[EvaluationSample],
) -> Result<(), EvaluationError> {
    if samples.is_empty() {
        return Err(EvaluationError::EmptySamples);
    }
    let mut sample_ids = BTreeSet::new();
    for sample in samples {
        if sample.sample_id.trim().is_empty() {
            return invalid_sample(sample, "sample_id");
        }
        if !sample_ids.insert(sample.sample_id.as_str()) {
            return Err(EvaluationError::DuplicateSampleId {
                sample_id: sample.sample_id.clone(),
            });
        }
        if sample.lineup_id.trim().is_empty() {
            return invalid_sample(sample, "lineup_id");
        }
        if sample.candidate_seat >= metadata.expected_seats {
            return invalid_sample(sample, "candidate_seat");
        }
        if sample.finish_position == 0 || sample.finish_position > metadata.expected_seats {
            return invalid_sample(sample, "finish_position");
        }
        if !sample.payout.is_finite() || sample.payout < 0.0 {
            return invalid_sample(sample, "payout");
        }
        if !sample.entry_fee.is_finite() || sample.entry_fee <= 0.0 {
            return invalid_sample(sample, "entry_fee");
        }
        let expected_cash = sample.finish_position <= metadata.paid_places && sample.payout > 0.0;
        if sample.cashed != expected_cash {
            return invalid_sample(sample, "cashed");
        }

        let mut baseline_ids = BTreeSet::new();
        for baseline in &sample.paired_baselines {
            if baseline.baseline_agent_id.trim().is_empty()
                || !baseline.payout.is_finite()
                || baseline.payout < 0.0
                || !baseline.entry_fee.is_finite()
                || baseline.entry_fee <= 0.0
            {
                return invalid_sample(sample, "paired_baselines");
            }
            if !baseline_ids.insert(baseline.baseline_agent_id.as_str()) {
                return Err(EvaluationError::DuplicateBaseline {
                    sample_id: sample.sample_id.clone(),
                    baseline_agent_id: baseline.baseline_agent_id.clone(),
                });
            }
        }
    }
    Ok(())
}

fn invalid_sample<T>(sample: &EvaluationSample, field: &'static str) -> Result<T, EvaluationError> {
    Err(EvaluationError::InvalidSample {
        sample_id: sample.sample_id.clone(),
        field,
    })
}

fn calculate_metrics_from_refs(
    samples: &[&EvaluationSample],
    bootstrap: BootstrapConfig,
) -> Result<ReportMetrics, EvaluationError> {
    let payouts = samples
        .iter()
        .map(|sample| sample.payout)
        .collect::<Vec<_>>();
    let entries = samples
        .iter()
        .map(|sample| sample.entry_fee)
        .collect::<Vec<_>>();
    let total_payout = payouts.iter().sum::<f64>();
    let total_entry_fees = entries.iter().sum::<f64>();
    if !total_payout.is_finite() || !total_entry_fees.is_finite() {
        return Err(EvaluationError::NonFiniteMetric);
    }
    let tournaments = samples.len() as u64;

    Ok(ReportMetrics {
        tournaments,
        total_entry_fees,
        total_payout,
        expected_payout: total_payout / tournaments as f64,
        roi: roi(total_payout, total_entry_fees),
        roi_ci: bootstrap_ratio_ci(&payouts, &entries, bootstrap)?,
        first_place_rate: samples
            .iter()
            .filter(|sample| sample.finish_position == 1)
            .count() as f64
            / tournaments as f64,
        cash_rate: samples.iter().filter(|sample| sample.cashed).count() as f64
            / tournaments as f64,
        mean_finish: samples
            .iter()
            .map(|sample| sample.finish_position as f64)
            .sum::<f64>()
            / tournaments as f64,
    })
}

fn calculate_baselines(
    samples: &[&EvaluationSample],
    bootstrap: BootstrapConfig,
) -> Result<Vec<BaselineComparison>, EvaluationError> {
    let mut paired: BTreeMap<&str, Vec<(&EvaluationSample, f64, f64)>> = BTreeMap::new();
    for sample in samples {
        for baseline in &sample.paired_baselines {
            paired
                .entry(baseline.baseline_agent_id.as_str())
                .or_default()
                .push((*sample, baseline.payout, baseline.entry_fee));
        }
    }

    paired
        .into_iter()
        .map(|(baseline_id, pairs)| {
            let candidate_payouts = pairs
                .iter()
                .map(|(sample, _, _)| sample.payout)
                .collect::<Vec<_>>();
            let candidate_entries = pairs
                .iter()
                .map(|(sample, _, _)| sample.entry_fee)
                .collect::<Vec<_>>();
            let baseline_payouts = pairs
                .iter()
                .map(|(_, payout, _)| *payout)
                .collect::<Vec<_>>();
            let baseline_entries = pairs.iter().map(|(_, _, entry)| *entry).collect::<Vec<_>>();
            let candidate_roi = roi(
                candidate_payouts.iter().sum(),
                candidate_entries.iter().sum(),
            );
            let baseline_roi = roi(baseline_payouts.iter().sum(), baseline_entries.iter().sum());
            let config = namespaced_bootstrap(bootstrap, &format!("baseline:{baseline_id}"));
            Ok(BaselineComparison {
                baseline_agent_id: baseline_id.to_owned(),
                paired_samples: pairs.len() as u64,
                candidate_roi_on_pairs: candidate_roi,
                baseline_roi,
                roi_delta: candidate_roi - baseline_roi,
                roi_delta_ci: bootstrap_paired_roi_delta_ci(
                    &candidate_payouts,
                    &candidate_entries,
                    &baseline_payouts,
                    &baseline_entries,
                    config,
                )?,
            })
        })
        .collect()
}

fn bootstrap_ratio_ci(
    payouts: &[f64],
    entries: &[f64],
    config: BootstrapConfig,
) -> Result<ConfidenceInterval, EvaluationError> {
    validate_metric_vectors(payouts, entries)?;
    let mut rng = ChaCha8Rng::seed_from_u64(config.seed);
    let mut estimates = Vec::with_capacity(config.iterations);
    let mut grouped = BTreeMap::<(u64, u64), (u64, f64, f64)>::new();
    for (&payout, &entry) in payouts.iter().zip(entries) {
        let group = grouped
            .entry((payout.to_bits(), entry.to_bits()))
            .or_insert((0, payout, entry));
        group.0 += 1;
    }
    if grouped.len().saturating_mul(8) < payouts.len() {
        let groups = grouped.into_values().collect::<Vec<_>>();
        let populations = groups.iter().map(|group| group.0).collect::<Vec<_>>();
        let mut sampled_counts = Vec::with_capacity(groups.len());
        for _ in 0..config.iterations {
            sample_multinomial(&populations, &mut rng, &mut sampled_counts)?;
            let mut sampled_payout = 0.0;
            let mut sampled_entry = 0.0;
            for ((_, payout, entry), count) in groups.iter().zip(&sampled_counts) {
                sampled_payout += *payout * *count as f64;
                sampled_entry += *entry * *count as f64;
            }
            if !sampled_payout.is_finite() || !sampled_entry.is_finite() {
                return Err(EvaluationError::NonFiniteMetric);
            }
            estimates.push(roi(sampled_payout, sampled_entry));
        }
    } else {
        for _ in 0..config.iterations {
            let mut sampled_payout = 0.0;
            let mut sampled_entry = 0.0;
            for _ in 0..payouts.len() {
                let index = rng.gen_range(0..payouts.len());
                sampled_payout += payouts[index];
                sampled_entry += entries[index];
            }
            if !sampled_payout.is_finite() || !sampled_entry.is_finite() {
                return Err(EvaluationError::NonFiniteMetric);
            }
            estimates.push(roi(sampled_payout, sampled_entry));
        }
    }
    Ok(percentile_interval(estimates, config.confidence))
}

fn bootstrap_paired_roi_delta_ci(
    candidate_payouts: &[f64],
    candidate_entries: &[f64],
    baseline_payouts: &[f64],
    baseline_entries: &[f64],
    config: BootstrapConfig,
) -> Result<ConfidenceInterval, EvaluationError> {
    validate_metric_vectors(candidate_payouts, candidate_entries)?;
    validate_metric_vectors(baseline_payouts, baseline_entries)?;
    if candidate_payouts.len() != baseline_payouts.len() {
        return Err(EvaluationError::InvalidMetricVectors);
    }

    let mut rng = ChaCha8Rng::seed_from_u64(config.seed);
    let mut estimates = Vec::with_capacity(config.iterations);
    let mut grouped = BTreeMap::<(u64, u64, u64, u64), (u64, f64, f64, f64, f64)>::new();
    for index in 0..candidate_payouts.len() {
        let values = (
            candidate_payouts[index],
            candidate_entries[index],
            baseline_payouts[index],
            baseline_entries[index],
        );
        let group = grouped
            .entry((
                values.0.to_bits(),
                values.1.to_bits(),
                values.2.to_bits(),
                values.3.to_bits(),
            ))
            .or_insert((0, values.0, values.1, values.2, values.3));
        group.0 += 1;
    }
    if grouped.len().saturating_mul(8) < candidate_payouts.len() {
        let groups = grouped.into_values().collect::<Vec<_>>();
        let populations = groups.iter().map(|group| group.0).collect::<Vec<_>>();
        let mut sampled_counts = Vec::with_capacity(groups.len());
        for _ in 0..config.iterations {
            sample_multinomial(&populations, &mut rng, &mut sampled_counts)?;
            let mut candidate_payout = 0.0;
            let mut candidate_entry = 0.0;
            let mut baseline_payout = 0.0;
            let mut baseline_entry = 0.0;
            for ((_, cp, ce, bp, be), count) in groups.iter().zip(&sampled_counts) {
                candidate_payout += *cp * *count as f64;
                candidate_entry += *ce * *count as f64;
                baseline_payout += *bp * *count as f64;
                baseline_entry += *be * *count as f64;
            }
            if !candidate_payout.is_finite()
                || !candidate_entry.is_finite()
                || !baseline_payout.is_finite()
                || !baseline_entry.is_finite()
            {
                return Err(EvaluationError::NonFiniteMetric);
            }
            estimates.push(
                roi(candidate_payout, candidate_entry) - roi(baseline_payout, baseline_entry),
            );
        }
    } else {
        for _ in 0..config.iterations {
            let mut candidate_payout = 0.0;
            let mut candidate_entry = 0.0;
            let mut baseline_payout = 0.0;
            let mut baseline_entry = 0.0;
            for _ in 0..candidate_payouts.len() {
                let index = rng.gen_range(0..candidate_payouts.len());
                candidate_payout += candidate_payouts[index];
                candidate_entry += candidate_entries[index];
                baseline_payout += baseline_payouts[index];
                baseline_entry += baseline_entries[index];
            }
            if !candidate_payout.is_finite()
                || !candidate_entry.is_finite()
                || !baseline_payout.is_finite()
                || !baseline_entry.is_finite()
            {
                return Err(EvaluationError::NonFiniteMetric);
            }
            estimates.push(
                roi(candidate_payout, candidate_entry) - roi(baseline_payout, baseline_entry),
            );
        }
    }
    Ok(percentile_interval(estimates, config.confidence))
}

/// Exact multinomial resampling by sequential conditional binomials. Runtime is
/// proportional to the number of distinct result categories, not sample size.
fn sample_multinomial(
    populations: &[u64],
    rng: &mut ChaCha8Rng,
    output: &mut Vec<u64>,
) -> Result<(), EvaluationError> {
    let total = populations.iter().sum::<u64>();
    if populations.is_empty() || total == 0 {
        return Err(EvaluationError::InvalidBootstrapDistribution);
    }
    output.clear();
    let mut remaining_draws = total;
    let mut remaining_population = total;
    for (index, population) in populations.iter().copied().enumerate() {
        let sampled = if index + 1 == populations.len() {
            remaining_draws
        } else if remaining_draws == 0 {
            0
        } else {
            let probability = population as f64 / remaining_population as f64;
            Binomial::new(remaining_draws, probability)
                .map_err(|_| EvaluationError::InvalidBootstrapDistribution)?
                .sample(rng)
        };
        output.push(sampled);
        remaining_draws -= sampled;
        remaining_population -= population;
    }
    Ok(())
}

fn validate_metric_vectors(left: &[f64], right: &[f64]) -> Result<(), EvaluationError> {
    if left.is_empty() || left.len() != right.len() {
        return Err(EvaluationError::InvalidMetricVectors);
    }
    if left.iter().chain(right).any(|value| !value.is_finite())
        || right.iter().any(|value| *value <= 0.0)
    {
        return Err(EvaluationError::NonFiniteMetric);
    }
    Ok(())
}

fn percentile_interval(mut estimates: Vec<f64>, confidence: f64) -> ConfidenceInterval {
    estimates.sort_by(f64::total_cmp);
    let tail = (1.0 - confidence) / 2.0;
    ConfidenceInterval {
        confidence,
        lower: quantile(&estimates, tail),
        upper: quantile(&estimates, 1.0 - tail),
    }
}

fn quantile(sorted: &[f64], probability: f64) -> f64 {
    if sorted.len() == 1 {
        return sorted[0];
    }
    let position = probability * (sorted.len() - 1) as f64;
    let lower = position.floor() as usize;
    let upper = position.ceil() as usize;
    let weight = position - lower as f64;
    sorted[lower] * (1.0 - weight) + sorted[upper] * weight
}

fn roi(payout: f64, entry: f64) -> f64 {
    payout / entry - 1.0
}

fn namespaced_bootstrap(base: BootstrapConfig, namespace: &str) -> BootstrapConfig {
    let digest = Sha256::digest(namespace.as_bytes());
    let namespace_seed = u64::from_le_bytes(digest[..8].try_into().expect("SHA-256 prefix"));
    BootstrapConfig {
        seed: base.seed ^ namespace_seed,
        ..base
    }
}

/// What a report says to tell which samples it is about, in whatever order they are.
pub fn fingerprint_samples(samples: &[EvaluationSample]) -> Result<String, EvaluationError> {
    let mut sorted = samples.to_vec();
    sorted.sort_by(|left, right| left.sample_id.cmp(&right.sample_id));
    for sample in &mut sorted {
        sample
            .paired_baselines
            .sort_by(|left, right| left.baseline_agent_id.cmp(&right.baseline_agent_id));
    }
    let encoded = serde_json::to_vec(&sorted)
        .map_err(|error| EvaluationError::FingerprintSerialization(error.to_string()))?;
    Ok(format!("{:x}", Sha256::digest(encoded)))
}

fn assess_promotion(
    aggregate: &ReportMetrics,
    lineups: &[LineupMetrics],
    baselines: &[BaselineComparison],
    rules: &PromotionRules,
    seat_rotation_complete: bool,
) -> PromotionAssessment {
    let mut criteria = Vec::with_capacity(6);

    criteria.push(PromotionCriterion {
        key: "aggregate_roi_ci_lower".into(),
        passed: aggregate.roi_ci.lower > rules.min_aggregate_roi_ci_lower,
        observed: Some(aggregate.roi_ci.lower),
        threshold: Some(rules.min_aggregate_roi_ci_lower),
        detail: "El límite inferior del IC de ROI agregado debe superar el umbral.".into(),
    });

    let best_baseline = baselines.iter().max_by(|left, right| {
        left.baseline_roi
            .total_cmp(&right.baseline_roi)
            .then_with(|| right.baseline_agent_id.cmp(&left.baseline_agent_id))
    });
    criteria.push(PromotionCriterion {
        key: "best_baseline_paired_delta_ci_lower".into(),
        passed: best_baseline.is_some_and(|comparison| {
            comparison.roi_delta_ci.lower > rules.min_best_baseline_delta_ci_lower
        }),
        observed: best_baseline.map(|comparison| comparison.roi_delta_ci.lower),
        threshold: Some(rules.min_best_baseline_delta_ci_lower),
        detail: "La diferencia pareada contra el baseline con mayor ROI debe ser positiva con IC."
            .into(),
    });

    criteria.push(PromotionCriterion {
        key: "best_baseline_paired_samples".into(),
        passed: best_baseline.is_some_and(|comparison| {
            comparison.paired_samples >= rules.min_tournaments_per_lineup
        }),
        observed: best_baseline.map(|comparison| comparison.paired_samples as f64),
        threshold: Some(rules.min_tournaments_per_lineup as f64),
        detail: "El baseline decisivo debe alcanzar el tamaño mínimo con pares completos.".into(),
    });

    let worst_lineup_roi = lineups
        .iter()
        .map(|lineup| lineup.metrics.roi)
        .min_by(f64::total_cmp);
    criteria.push(PromotionCriterion {
        key: "worst_lineup_roi".into(),
        passed: worst_lineup_roi.is_some_and(|roi| roi >= rules.min_lineup_roi),
        observed: worst_lineup_roi,
        threshold: Some(rules.min_lineup_roi),
        detail: "Ningún lineup puede caer por debajo del piso de ROI.".into(),
    });

    let smallest_lineup = lineups
        .iter()
        .map(|lineup| lineup.metrics.tournaments)
        .min();
    criteria.push(PromotionCriterion {
        key: "tournaments_per_lineup".into(),
        passed: smallest_lineup.is_some_and(|count| count >= rules.min_tournaments_per_lineup),
        observed: smallest_lineup.map(|count| count as f64),
        threshold: Some(rules.min_tournaments_per_lineup as f64),
        detail: "Cada lineup debe alcanzar el tamaño de evaluación congelado.".into(),
    });

    criteria.push(PromotionCriterion {
        key: "complete_seat_rotation".into(),
        passed: !rules.require_complete_seat_rotation || seat_rotation_complete,
        observed: Some(if seat_rotation_complete { 1.0 } else { 0.0 }),
        threshold: Some(if rules.require_complete_seat_rotation {
            1.0
        } else {
            0.0
        }),
        detail: "La evaluación debe rotar al candidato por todos los asientos.".into(),
    });

    let label = if criteria.iter().all(|criterion| criterion.passed) {
        PromotionLabel::Strong
    } else {
        PromotionLabel::Experimental
    };
    PromotionAssessment {
        label,
        best_baseline_agent_id: best_baseline
            .map(|comparison| comparison.baseline_agent_id.clone()),
        criteria,
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::model::PairedBaselineSample;

    fn metadata() -> EvaluationMetadata {
        EvaluationMetadata {
            evaluation_id: "eval-1".into(),
            generated_at_utc: "2026-08-16T00:00:00Z".into(),
            config_id: "sng6_regular_65_35_v1".into(),
            config_version: 1,
            candidate_agent_id: "candidate".into(),
            evaluation_seed: 77,
            paid_places: 2,
            expected_seats: 6,
        }
    }

    fn sample(index: usize, payout: f64, position: u8) -> EvaluationSample {
        EvaluationSample {
            sample_id: format!("sample-{index:03}"),
            seed: index as u64,
            lineup_id: "mixed".into(),
            candidate_seat: (index % 6) as u8,
            finish_position: position,
            payout,
            entry_fee: 100.0,
            cashed: position <= 2 && payout > 0.0,
            paired_baselines: vec![],
        }
    }

    #[test]
    fn bootstrap_is_reproducible_by_seed() {
        let values = (0..30).map(|value| value as f64).collect::<Vec<_>>();
        let config = BootstrapConfig {
            iterations: 2_000,
            confidence: 0.95,
            seed: 991,
        };
        let first = bootstrap_mean_ci(&values, config).unwrap();
        let second = bootstrap_mean_ci(&values, config).unwrap();
        assert_eq!(first, second);
        assert_ne!(
            first,
            bootstrap_mean_ci(
                &values,
                BootstrapConfig {
                    seed: 992,
                    ..config
                }
            )
            .unwrap()
        );
    }

    #[test]
    fn discrete_acceptance_scale_bootstrap_uses_exact_category_sampling() {
        let payouts = (0..100_002)
            .map(|index| match index % 6 {
                0 => 390.0,
                1 => 210.0,
                _ => 0.0,
            })
            .collect::<Vec<_>>();
        let baseline_payouts = (0..100_002)
            .map(|index| match (index + 2) % 6 {
                0 => 390.0,
                1 => 210.0,
                _ => 0.0,
            })
            .collect::<Vec<_>>();
        let entries = vec![100.0; payouts.len()];
        let config = BootstrapConfig {
            iterations: 1_000,
            confidence: 0.95,
            seed: 2026,
        };
        let interval = bootstrap_ratio_ci(&payouts, &entries, config).unwrap();
        let paired =
            bootstrap_paired_roi_delta_ci(&payouts, &entries, &baseline_payouts, &entries, config)
                .unwrap();
        assert!(interval.lower.is_finite() && interval.upper.is_finite());
        assert!(paired.lower.is_finite() && paired.upper.is_finite());
        assert!(interval.lower <= interval.upper);
        assert!(paired.lower <= paired.upper);
    }

    #[test]
    fn report_calculates_roi_payout_first_and_cash_rates() {
        let payouts = [390.0, 210.0, 0.0, 0.0, 0.0, 0.0];
        let samples = payouts
            .iter()
            .enumerate()
            .map(|(index, payout)| sample(index, *payout, (index + 1) as u8))
            .collect::<Vec<_>>();
        let report = build_evaluation_report(
            metadata(),
            &samples,
            BootstrapConfig {
                iterations: 1_000,
                confidence: 0.95,
                seed: 7,
            },
            &PromotionRules::default(),
            true,
        )
        .unwrap();

        assert_eq!(report.aggregate.total_payout, 600.0);
        assert_eq!(report.aggregate.expected_payout, 100.0);
        assert_eq!(report.aggregate.roi, 0.0);
        assert_eq!(report.aggregate.first_place_rate, 1.0 / 6.0);
        assert_eq!(report.aggregate.cash_rate, 2.0 / 6.0);
        assert_eq!(report.aggregate.mean_finish, 3.5);
        assert_eq!(report.lineups.len(), 1);
        assert_eq!(report.sample_fingerprint_sha256.len(), 64);
    }

    #[test]
    fn promotion_requires_every_frozen_rule() {
        let mut samples = Vec::new();
        for index in 0..24 {
            let mut value = sample(index, 150.0, if index % 2 == 0 { 1 } else { 2 });
            value.lineup_id = if index < 12 { "tag" } else { "lag" }.into();
            value.paired_baselines = vec![PairedBaselineSample {
                baseline_agent_id: "best-baseline".into(),
                payout: 80.0,
                entry_fee: 100.0,
            }];
            samples.push(value);
        }
        let rules = PromotionRules {
            min_tournaments_per_lineup: 12,
            ..PromotionRules::default()
        };
        let report = build_evaluation_report(
            metadata(),
            &samples,
            BootstrapConfig {
                iterations: 500,
                confidence: 0.95,
                seed: 9,
            },
            &rules,
            true,
        )
        .unwrap();
        assert_eq!(report.promotion.label, PromotionLabel::Strong);
        assert!(report.promotion.criteria.iter().all(|rule| rule.passed));

        let failed = build_evaluation_report(
            metadata(),
            &samples,
            BootstrapConfig {
                iterations: 500,
                confidence: 0.95,
                seed: 9,
            },
            &rules,
            false,
        )
        .unwrap();
        assert_eq!(failed.promotion.label, PromotionLabel::Experimental);
        assert!(
            !failed
                .promotion
                .criteria
                .iter()
                .find(|rule| rule.key == "complete_seat_rotation")
                .unwrap()
                .passed
        );
    }

    #[test]
    fn report_is_independent_of_input_sample_order() {
        let mut samples = (0..18)
            .map(|index| {
                let (payout, position) = match index % 3 {
                    0 => (390.0, 1),
                    1 => (210.0, 2),
                    _ => (0.0, 5),
                };
                let mut value = sample(index, payout, position);
                value.paired_baselines = vec![PairedBaselineSample {
                    baseline_agent_id: "baseline".into(),
                    payout: if index % 2 == 0 { 120.0 } else { 80.0 },
                    entry_fee: 100.0,
                }];
                value
            })
            .collect::<Vec<_>>();
        let bootstrap = BootstrapConfig {
            iterations: 500,
            confidence: 0.95,
            seed: 441,
        };
        let first = build_evaluation_report(
            metadata(),
            &samples,
            bootstrap,
            &PromotionRules::default(),
            true,
        )
        .unwrap();
        samples.reverse();
        let reversed = build_evaluation_report(
            metadata(),
            &samples,
            bootstrap,
            &PromotionRules::default(),
            true,
        )
        .unwrap();
        assert_eq!(first, reversed);
    }

    #[test]
    fn invalid_cash_flag_and_duplicate_ids_are_rejected() {
        let mut invalid = sample(0, 390.0, 1);
        invalid.cashed = false;
        assert!(matches!(
            build_evaluation_report(
                metadata(),
                &[invalid],
                BootstrapConfig {
                    iterations: 10,
                    confidence: 0.95,
                    seed: 1
                },
                &PromotionRules::default(),
                true
            ),
            Err(EvaluationError::InvalidSample {
                field: "cashed",
                ..
            })
        ));

        let duplicate = sample(0, 0.0, 6);
        assert!(matches!(
            build_evaluation_report(
                metadata(),
                &[duplicate.clone(), duplicate],
                BootstrapConfig {
                    iterations: 10,
                    confidence: 0.95,
                    seed: 1
                },
                &PromotionRules::default(),
                true
            ),
            Err(EvaluationError::DuplicateSampleId { .. })
        ));
    }
}
