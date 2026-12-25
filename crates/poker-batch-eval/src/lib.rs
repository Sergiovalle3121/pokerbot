mod whole_bot;

use std::collections::BTreeMap;
use std::fs::{self, File, OpenOptions, TryLockError};
use std::io::{BufRead, BufReader, BufWriter, Read, Seek, SeekFrom, Write};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::Arc;
use std::time::{SystemTime, UNIX_EPOCH};

use poker_engine::{
    BaselineBot, BaselineStyle, Bot, CompletedBetting, EngineError, Tournament, TournamentConfig,
    TournamentStatus,
};
use poker_eval::{
    apply_batch_protocol_gate, assess_batch_protocol_with_audits, build_evaluation_report,
    BatchEvaluationPlan, BatchProtocolError, CandidateBackend, CandidatePlan, EvaluationMetadata,
    EvaluationReport, EvaluationSample, PairedBaselineSample, PrecommittedEvaluationPlan,
    PromotionCriterion, PromotionLabel, RotationSchedule,
};
use poker_policy::strength::StrengthTable;
use poker_server::{ModelAgent, ModelFactory, OnnxAgentError, Rivers};
use serde::{Deserialize, Serialize};
use thiserror::Error;

pub use whole_bot::{
    execute_whole_bot, Comparison, Measured, PlayedRivers, Verdict, WholeBotReport, WholeBotSample,
    WHOLE_BOT_REPORT_NAME, WHOLE_BOT_SAMPLE_LOG_NAME,
};

pub const SAMPLE_LOG_NAME: &str = "samples.jsonl";
pub const PROGRESS_NAME: &str = "progress.json";
pub const REPORT_NAME: &str = "evaluation-report.json";
pub const LOCKED_PLAN_NAME: &str = "plan.lock.json";
const RUN_LOCK_NAME: &str = "run.lock";

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct EvaluationJob {
    pub ordinal: u64,
    pub lineup_id: String,
    pub seed_block: u32,
    pub rotation: u8,
    pub seed: u64,
    pub candidate_seat: u8,
    pub seat_to_agent: Vec<String>,
    pub seat_to_policy: Vec<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum RunStatus {
    Partial,
    Complete,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct RunProgress {
    pub protocol_id: String,
    pub plan_sha256: String,
    pub completed_jobs: u64,
    pub total_jobs: u64,
    pub status: RunStatus,
    pub samples_file: String,
    pub last_sample_id: Option<String>,
    pub updated_unix_seconds: u64,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct FinalReportArtifact {
    pub plan_sha256: String,
    pub plan_id: String,
    pub report: EvaluationReport,
}

#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct RunOptions {
    pub output_dir: PathBuf,
    pub resume: bool,
    /// Bounds additional work for smoke tests. `None` means finish the plan.
    pub max_additional_jobs: Option<u64>,
    /// Tournaments played at the same time; zero counts as one. It never
    /// changes a result, only how long the run takes.
    pub threads: usize,
    /// Hand strengths computed once and kept in this file (about 290 MB). They
    /// never change a result either; they save most of an `observation.v2`
    /// model's thinking time.
    pub strength_table: Option<PathBuf>,
}

#[derive(Debug, Clone, PartialEq)]
pub struct RunOutcome {
    pub progress: RunProgress,
    pub report: Option<FinalReportArtifact>,
    pub actions_played: u64,
}

enum CandidateRuntime {
    Baseline,
    Onnx {
        factory: Box<ModelFactory>,
        model_sha256: String,
    },
}

impl CandidateRuntime {
    fn load(plan: &BatchEvaluationPlan) -> Result<Self, RunnerError> {
        match &plan.candidate.backend {
            CandidateBackend::Baseline { .. } => Ok(Self::Baseline),
            CandidateBackend::Onnx {
                model_path,
                model_sha256,
                manifest_path,
                manifest_sha256,
                artifact_status,
                trained,
                feature_version,
                action_space_version,
                network_alone,
            } => {
                validate_canonical_frozen_path(model_path)?;
                validate_canonical_frozen_path(manifest_path)?;
                let factory = ModelFactory::load(Path::new(model_path), Path::new(manifest_path))?;
                let status = factory.status();
                if !status.available
                    || status.agent_id.as_deref() != Some(plan.candidate.agent_id.as_str())
                    || status.model_sha256.as_deref() != Some(model_sha256.as_str())
                    || status.manifest_sha256.as_deref() != Some(manifest_sha256.as_str())
                    || status.artifact_status.as_deref() != Some(artifact_status.as_str())
                    || status.trained != *trained
                    || status.feature_schema_version != feature_version
                    || status.action_schema_version != action_space_version
                {
                    return Err(RunnerError::OnnxContractMismatch);
                }
                let factory = match network_alone {
                    true if !factory.works_out_rivers() => return Err(RunnerError::NoRiverPlan),
                    true => factory.network_alone(),
                    false => factory,
                };
                Ok(Self::Onnx {
                    factory: Box::new(factory),
                    model_sha256: model_sha256.clone(),
                })
            }
        }
    }

    fn with_strength_table(self, table: Arc<StrengthTable>) -> Self {
        match self {
            Self::Baseline => Self::Baseline,
            Self::Onnx {
                factory,
                model_sha256,
            } => Self::Onnx {
                factory: Box::new(factory.with_strength_table(table)),
                model_sha256,
            },
        }
    }

    fn for_worker(&self) -> Result<Self, RunnerError> {
        Ok(match self {
            Self::Baseline => Self::Baseline,
            Self::Onnx {
                factory,
                model_sha256,
            } => Self::Onnx {
                factory: Box::new(factory.for_worker()?),
                model_sha256: model_sha256.clone(),
            },
        })
    }

    /// The candidate of a plan, once for each thread.
    fn workers(plan: &BatchEvaluationPlan, options: &RunOptions) -> Result<Vec<Self>, RunnerError> {
        let threads = options.threads.max(1);
        let mut runtime = Self::load(plan)?;
        if let (Self::Onnx { .. }, Some(path)) = (&runtime, &options.strength_table) {
            let table = StrengthTable::load_or_build(path, threads)?;
            runtime = runtime.with_strength_table(Arc::new(table));
        }
        let mut workers = vec![runtime];
        while workers.len() < threads {
            workers.push(workers[0].for_worker()?);
        }
        Ok(workers)
    }
}

enum SeatBot {
    Baseline(BaselineBot),
    Onnx(Box<ModelAgent>),
}

impl Bot for SeatBot {
    fn decide(&mut self, observation: &poker_engine::Observation) -> poker_engine::Decision {
        match self {
            Self::Baseline(bot) => bot.decide(observation),
            Self::Onnx(bot) => bot.decide(observation),
        }
    }

    fn hand_completed(&mut self, betting: &CompletedBetting<'_>) {
        match self {
            Self::Baseline(bot) => bot.hand_completed(betting),
            Self::Onnx(bot) => bot.hand_completed(betting),
        }
    }
}

/// Resolves canonical artifact paths, verifies both SHA-256 identities through
/// the shared server runtime, and returns the exact contract to precommit. The network
/// alone is that of a bot that works out its rivers, playing them itself.
pub fn freeze_onnx_candidate(
    candidate_id: Option<&str>,
    model_path: &Path,
    manifest_path: &Path,
    network_alone: bool,
) -> Result<CandidatePlan, RunnerError> {
    let model_path = fs::canonicalize(model_path)?;
    let manifest_path = fs::canonicalize(manifest_path)?;
    let factory = ModelFactory::load(&model_path, &manifest_path)?;
    if network_alone && !factory.works_out_rivers() {
        return Err(RunnerError::NoRiverPlan);
    }
    let status = factory.status();
    let manifest_agent_id = status.agent_id.ok_or(RunnerError::OnnxContractMismatch)?;
    if candidate_id.is_some_and(|candidate| candidate != manifest_agent_id) {
        return Err(RunnerError::OnnxCandidateIdMismatch {
            expected: manifest_agent_id,
            received: candidate_id.unwrap_or_default().to_owned(),
        });
    }
    Ok(CandidatePlan {
        agent_id: manifest_agent_id,
        backend: CandidateBackend::Onnx {
            model_path: frozen_path_string(&model_path)?,
            model_sha256: status
                .model_sha256
                .ok_or(RunnerError::OnnxContractMismatch)?,
            manifest_path: frozen_path_string(&manifest_path)?,
            manifest_sha256: status
                .manifest_sha256
                .ok_or(RunnerError::OnnxContractMismatch)?,
            artifact_status: status
                .artifact_status
                .ok_or(RunnerError::OnnxContractMismatch)?,
            trained: status.trained,
            feature_version: status.feature_schema_version.to_owned(),
            action_space_version: status.action_schema_version.to_owned(),
            network_alone,
        },
    })
}

pub fn expected_jobs(plan: &BatchEvaluationPlan) -> Result<Vec<EvaluationJob>, RunnerError> {
    plan.validate()?;
    let total = plan
        .total_tournaments()
        .ok_or(BatchProtocolError::GeometryOverflow)?;
    let seeds = plan.common_seeds()?;
    let jobs = (0..total)
        .map(|ordinal| expected_job(plan, &seeds, ordinal))
        .collect::<Result<Vec<_>, _>>()?;
    if jobs.len() as u64 != total {
        return Err(RunnerError::Geometry {
            expected: total,
            actual: jobs.len() as u64,
        });
    }
    Ok(jobs)
}

/// Deterministically reconstructs one job without materializing the complete
/// acceptance schedule. `seeds` must be the plan's verified common seed vector.
pub fn expected_job(
    plan: &BatchEvaluationPlan,
    seeds: &[u64],
    ordinal: u64,
) -> Result<EvaluationJob, RunnerError> {
    let per_lineup = plan
        .tournaments_per_lineup()
        .ok_or(BatchProtocolError::GeometryOverflow)?;
    let total = plan
        .total_tournaments()
        .ok_or(BatchProtocolError::GeometryOverflow)?;
    if ordinal >= total {
        return Err(RunnerError::JobOrdinalOutOfRange { ordinal, total });
    }
    if seeds.len() as u64 != plan.seed_blocks_per_lineup {
        return Err(RunnerError::InvalidJob(
            "common seed vector differs from plan",
        ));
    }
    let lineup_index =
        usize::try_from(ordinal / per_lineup).map_err(|_| BatchProtocolError::GeometryOverflow)?;
    let within_lineup = ordinal % per_lineup;
    let seed_block = usize::try_from(within_lineup / plan.seat_count as u64)
        .map_err(|_| BatchProtocolError::GeometryOverflow)?;
    let rotation = (within_lineup % plan.seat_count as u64) as usize;
    let lineup = &plan.lineups[lineup_index];
    let agents = plan.agent_ids_for_lineup(lineup);
    let policy_by_agent: BTreeMap<String, String> = agents
        .iter()
        .skip(1)
        .cloned()
        .zip(lineup.opponent_policy_ids.iter().cloned())
        .collect();
    let schedule = RotationSchedule::cyclic(lineup.lineup_id.clone(), agents, &[seeds[seed_block]])
        .map_err(|error| RunnerError::Rotation(error.to_string()))?;
    if !schedule.is_complete() {
        return Err(RunnerError::IncompleteRotation {
            lineup_id: lineup.lineup_id.clone(),
            seed_block: seed_block as u64,
        });
    }
    let assignment = schedule
        .rotations
        .into_iter()
        .nth(rotation)
        .ok_or(RunnerError::InvalidJob("rotation is absent"))?;
    let candidate_seat = assignment
        .seat_to_agent
        .iter()
        .position(|agent| agent == &plan.candidate.agent_id)
        .ok_or_else(|| RunnerError::MissingCandidate(plan.candidate.agent_id.clone()))?
        as u8;
    let seat_to_policy = assignment
        .seat_to_agent
        .iter()
        .map(|agent| {
            if agent == &plan.candidate.agent_id {
                candidate_policy_id(plan)
            } else {
                policy_by_agent
                    .get(agent)
                    .cloned()
                    .ok_or_else(|| RunnerError::UnknownAgentPolicy(agent.clone()))
            }
        })
        .collect::<Result<Vec<_>, _>>()?;
    Ok(EvaluationJob {
        ordinal,
        lineup_id: lineup.lineup_id.clone(),
        seed_block: seed_block as u32,
        rotation: assignment.rotation,
        seed: seeds[seed_block],
        candidate_seat,
        seat_to_agent: assignment.seat_to_agent,
        seat_to_policy,
    })
}

/// Whoever runs a plan has to say its hash.
fn approve(committed: &PrecommittedEvaluationPlan, approved_hash: &str) -> Result<(), RunnerError> {
    committed.verify()?;
    if approved_hash != committed.plan_sha256 {
        return Err(RunnerError::ApprovalHashMismatch {
            expected: committed.plan_sha256.clone(),
            received: approved_hash.to_owned(),
        });
    }
    Ok(())
}

pub fn execute_plan(
    committed: &PrecommittedEvaluationPlan,
    approved_hash: &str,
    options: &RunOptions,
) -> Result<RunOutcome, RunnerError> {
    approve(committed, approved_hash)?;
    // Load and validate the shared ONNX runtime exactly once before creating
    // or appending any run artifact.
    let workers = CandidateRuntime::workers(&committed.plan, options)?;

    fs::create_dir_all(&options.output_dir)?;
    let _running = lock_directory(&options.output_dir)?;
    lock_plan(&options.output_dir, committed)?;
    let total_jobs = committed
        .plan
        .total_tournaments()
        .ok_or(BatchProtocolError::GeometryOverflow)?;
    let seeds = committed.plan.common_seeds()?;
    let sample_path = options.output_dir.join(SAMPLE_LOG_NAME);
    let mut samples = if sample_path.exists() {
        if !options.resume {
            return Err(RunnerError::ResumeRequired(sample_path));
        }
        drop_unfinished_line(&sample_path)?;
        load_sample_prefix(&sample_path, total_jobs, &seeds, &committed.plan)?
    } else {
        Vec::new()
    };
    let start = samples.len() as u64;
    let remaining = total_jobs - start;
    let additional = options
        .max_additional_jobs
        .unwrap_or(remaining)
        .min(remaining);
    let end = start + additional;
    let file = OpenOptions::new()
        .create(true)
        .append(true)
        .open(&sample_path)?;
    let mut writer = BufWriter::with_capacity(1024 * 1024, file);
    let mut actions_played = 0u64;
    let mut next = start;
    while next < end {
        // Up to the next multiple of `checkpoint_every`.
        let checkpoint_every = committed.plan.checkpoint_every;
        let stop = end.min((next / checkpoint_every + 1) * checkpoint_every);
        let played = in_parallel(next..stop, &workers, |ordinal, runtime| {
            let job = expected_job(&committed.plan, &seeds, ordinal)?;
            let (sample, actions) = play_job(&committed.plan, &job, runtime)?;
            validate_sample_for_job(&sample, &job, &committed.plan)?;
            Ok((sample, actions))
        })?;
        for (sample, actions) in played {
            serde_json::to_writer(&mut writer, &sample)?;
            writer.write_all(b"\n")?;
            actions_played = actions_played.saturating_add(actions);
            samples.push(sample);
        }
        next = stop;
        if next.is_multiple_of(checkpoint_every) {
            save(&mut writer)?;
            let checkpoint = write_progress(
                &options.output_dir,
                committed,
                samples.last(),
                samples.len() as u64,
                total_jobs,
            )?;
            eprintln!(
                "progress completed_jobs={} total_jobs={} percent={:.3}",
                checkpoint.completed_jobs,
                checkpoint.total_jobs,
                checkpoint.completed_jobs as f64 * 100.0 / checkpoint.total_jobs as f64
            );
        }
    }
    save(&mut writer)?;
    let progress = write_progress(
        &options.output_dir,
        committed,
        samples.last(),
        samples.len() as u64,
        total_jobs,
    )?;

    let report = if progress.status == RunStatus::Complete {
        Some(finalize_report(&options.output_dir, committed, &samples)?)
    } else {
        None
    };
    Ok(RunOutcome {
        progress,
        report,
        actions_played,
    })
}

pub fn finalize_existing(
    committed: &PrecommittedEvaluationPlan,
    approved_hash: &str,
    output_dir: &Path,
) -> Result<FinalReportArtifact, RunnerError> {
    approve(committed, approved_hash)?;
    // Standalone finalization must not trust provenance fields asserted only
    // by the plan; re-open and revalidate the frozen artifacts first.
    let _candidate_runtime = CandidateRuntime::load(&committed.plan)?;
    lock_plan(output_dir, committed)?;
    let total_jobs = committed
        .plan
        .total_tournaments()
        .ok_or(BatchProtocolError::GeometryOverflow)?;
    let seeds = committed.plan.common_seeds()?;
    let samples = load_sample_prefix(
        &output_dir.join(SAMPLE_LOG_NAME),
        total_jobs,
        &seeds,
        &committed.plan,
    )?;
    if samples.len() as u64 != total_jobs {
        return Err(RunnerError::IncompleteForFinalization {
            completed: samples.len() as u64,
            expected: total_jobs,
        });
    }
    finalize_report(output_dir, committed, &samples)
}

/// Does something with each number of a range, one per worker at a time, and returns what
/// came out in their order, whatever the order in which they finished.
fn in_parallel<T: Send>(
    numbers: std::ops::Range<u64>,
    workers: &[CandidateRuntime],
    play: impl Fn(u64, &CandidateRuntime) -> Result<T, RunnerError> + Sync,
) -> Result<Vec<T>, RunnerError> {
    let next = AtomicU64::new(numbers.start);
    let work = |runtime: &CandidateRuntime| {
        let mut played = Vec::new();
        loop {
            let number = next.fetch_add(1, Ordering::Relaxed);
            if number >= numbers.end {
                return Ok(played);
            }
            played.push((number, play(number, runtime)?));
        }
    };
    let finished: Vec<Result<Vec<_>, RunnerError>> = std::thread::scope(|scope| {
        let work = &work;
        let running: Vec<_> = workers
            .iter()
            .map(|runtime| scope.spawn(move || work(runtime)))
            .collect();
        running
            .into_iter()
            .map(|worker| worker.join().unwrap_or(Err(RunnerError::WorkerPanicked)))
            .collect()
    });
    let mut played = Vec::new();
    for part in finished {
        played.extend(part?);
    }
    played.sort_unstable_by_key(|(number, _)| *number);
    Ok(played.into_iter().map(|(_, result)| result).collect())
}

/// How the player that a tournament is about did in it.
struct Played {
    place: u8,
    prize: u64,
    actions: usize,
    /// What became of its rivers, if it works them out.
    rivers: Rivers,
}

fn play_job(
    plan: &BatchEvaluationPlan,
    job: &EvaluationJob,
    candidate_runtime: &CandidateRuntime,
) -> Result<(EvaluationSample, u64), RunnerError> {
    let candidate = play_one(
        job.seed,
        &job.seat_to_agent,
        &job.seat_to_policy,
        job.candidate_seat,
        plan.action_limit_per_tournament,
        Some(candidate_runtime),
    )?;
    let mut paired_names = job.seat_to_agent.clone();
    let mut paired_policies = job.seat_to_policy.clone();
    paired_names[job.candidate_seat as usize] = plan.paired_best_baseline.agent_id.clone();
    paired_policies[job.candidate_seat as usize] = plan.paired_best_baseline.policy_id.clone();
    let baseline = play_one(
        job.seed,
        &paired_names,
        &paired_policies,
        job.candidate_seat,
        plan.action_limit_per_tournament,
        None,
    )?;
    let sample = EvaluationSample {
        sample_id: sample_id(job),
        seed: job.seed,
        lineup_id: job.lineup_id.clone(),
        candidate_seat: job.candidate_seat,
        finish_position: candidate.place,
        payout: candidate.prize as f64,
        entry_fee: plan.entry_fee,
        cashed: candidate.place <= plan.paid_places && candidate.prize > 0,
        paired_baselines: vec![PairedBaselineSample {
            baseline_agent_id: plan.paired_best_baseline.agent_id.clone(),
            payout: baseline.prize as f64,
            entry_fee: plan.entry_fee,
        }],
    };
    Ok((
        sample,
        (candidate.actions as u64).saturating_add(baseline.actions as u64),
    ))
}

fn play_one(
    seed: u64,
    names: &[String],
    policy_ids: &[String],
    tracked_seat: u8,
    action_limit: usize,
    candidate_runtime: Option<&CandidateRuntime>,
) -> Result<Played, RunnerError> {
    if names.len() != 6 || policy_ids.len() != 6 || tracked_seat >= 6 {
        return Err(RunnerError::InvalidJob("six seats are required"));
    }
    let mut tournament = Tournament::new(TournamentConfig::default(), names.to_vec(), seed)?;
    let mut bots = policy_ids
        .iter()
        .enumerate()
        .map(|(seat, policy)| {
            let bot_seed = seed ^ ((seat as u64 + 1) << 32) ^ 0x4241_5443_485f_4556;
            if seat == tracked_seat as usize {
                if let Some(CandidateRuntime::Onnx { factory, .. }) = candidate_runtime {
                    return Ok(SeatBot::Onnx(Box::new(
                        factory.create_agent(bot_seed, BaselineStyle::Tag),
                    )));
                }
            }
            Ok(SeatBot::Baseline(BaselineBot::new(
                baseline_style(policy)?,
                bot_seed,
            )))
        })
        .collect::<Result<Vec<_>, RunnerError>>()?;
    let expected_onnx = match candidate_runtime {
        Some(CandidateRuntime::Onnx { model_sha256, .. }) => {
            Some((tracked_seat as usize, model_sha256.as_str()))
        }
        _ => None,
    };
    let actions = play_tournament(&mut tournament, &mut bots, action_limit, expected_onnx)?;
    let player = &tournament.players[tracked_seat as usize];
    let place = player.place.ok_or(RunnerError::InvalidJob(
        "completed tournament has no placement",
    ))?;
    let rivers = match &bots[tracked_seat as usize] {
        SeatBot::Onnx(bot) => bot.rivers().unwrap_or_default(),
        SeatBot::Baseline(_) => Rivers::default(),
    };
    // Nothing here has a clock. If the network has to play a river because something went wrong,
    // this is not the bot that has to be measured.
    if rivers.failed + rivers.no_time > 0 {
        return Err(RunnerError::RiverNotWorkedOut { seed });
    }
    Ok(Played {
        place: place as u8,
        prize: player.prize,
        actions,
        rivers,
    })
}

fn play_tournament(
    tournament: &mut Tournament,
    bots: &mut [SeatBot],
    action_limit: usize,
    expected_onnx: Option<(usize, &str)>,
) -> Result<usize, RunnerError> {
    if bots.len() < tournament.players.len() {
        return Err(RunnerError::InvalidJob(
            "one isolated bot is required per seat",
        ));
    }
    let mut actions = 0usize;
    while tournament.status != TournamentStatus::Complete {
        if tournament.status != TournamentStatus::HandInProgress {
            tournament.start_next_hand()?;
        }
        if let Some(seat) = tournament.current_actor() {
            if actions >= action_limit {
                return Err(EngineError::ActionLimitExceeded.into());
            }
            let observation = tournament.observation(seat)?;
            let decision = bots[seat].decide(&observation);
            require_onnx_identity(seat, expected_onnx, &decision.model_hash)?;
            tournament.apply_decision(seat, &decision)?;
            actions += 1;
        }
        if let Some(betting) = tournament.completed_betting() {
            for bot in bots.iter_mut() {
                bot.hand_completed(&betting);
            }
        }
    }
    Ok(actions)
}

fn require_onnx_identity(
    acting_seat: usize,
    expected_onnx: Option<(usize, &str)>,
    actual_hash: &str,
) -> Result<(), RunnerError> {
    if let Some((candidate_seat, expected_hash)) = expected_onnx {
        if acting_seat == candidate_seat && actual_hash != expected_hash {
            return Err(RunnerError::OnnxFallbackDetected {
                expected: expected_hash.to_owned(),
                actual: actual_hash.to_owned(),
            });
        }
    }
    Ok(())
}

fn baseline_style(policy_id: &str) -> Result<BaselineStyle, RunnerError> {
    Ok(match policy_id {
        "random" => BaselineStyle::Random,
        "nit" => BaselineStyle::Nit,
        "tag" => BaselineStyle::Tag,
        "lag" => BaselineStyle::Lag,
        "calling_station" => BaselineStyle::CallingStation,
        "shove_push_fold" => BaselineStyle::Shove,
        _ => return Err(RunnerError::UnknownPolicy(policy_id.to_owned())),
    })
}

fn candidate_policy_id(plan: &BatchEvaluationPlan) -> Result<String, RunnerError> {
    match &plan.candidate.backend {
        CandidateBackend::Baseline { policy_id } => Ok(policy_id.clone()),
        CandidateBackend::Onnx { model_sha256, .. } => Ok(format!("onnx:{model_sha256}")),
    }
}

fn sample_id(job: &EvaluationJob) -> String {
    format!(
        "{}:{:08}:{:02}",
        job.lineup_id, job.seed_block, job.rotation
    )
}

fn validate_sample_for_job(
    sample: &EvaluationSample,
    job: &EvaluationJob,
    plan: &BatchEvaluationPlan,
) -> Result<(), RunnerError> {
    if sample.sample_id != sample_id(job)
        || sample.seed != job.seed
        || sample.lineup_id != job.lineup_id
        || sample.candidate_seat != job.candidate_seat
        || sample.paired_baselines.len() != 1
        || sample.paired_baselines[0].baseline_agent_id != plan.paired_best_baseline.agent_id
    {
        return Err(RunnerError::SamplePrefixMismatch {
            ordinal: job.ordinal,
        });
    }
    Ok(())
}

/// Keeps a second run out of the directory until the returned file is dropped.
fn lock_directory(output_dir: &Path) -> Result<File, RunnerError> {
    let file = File::create(output_dir.join(RUN_LOCK_NAME))?;
    match file.try_lock() {
        Ok(()) => Ok(file),
        Err(TryLockError::WouldBlock) => Err(RunnerError::DirectoryInUse(output_dir.to_path_buf())),
        Err(TryLockError::Error(error)) => Err(error.into()),
    }
}

/// Puts the results on the disk before anything says that they are there, so
/// that a power cut can only damage what came after the last checkpoint.
fn save(writer: &mut BufWriter<File>) -> std::io::Result<()> {
    writer.flush()?;
    writer.get_ref().sync_data()
}

/// An interrupted write can leave a last line without its newline. It is
/// removed, and its job played again with the same result.
fn drop_unfinished_line(path: &Path) -> Result<(), RunnerError> {
    const LONGEST_LINE: u64 = 1 << 16;
    let mut file = OpenOptions::new().read(true).write(true).open(path)?;
    let length = file.metadata()?.len();
    let start = length.saturating_sub(LONGEST_LINE);
    file.seek(SeekFrom::Start(start))?;
    let mut tail = Vec::new();
    file.read_to_end(&mut tail)?;
    let finished = match tail.iter().rposition(|byte| *byte == b'\n') {
        Some(newline) => start + newline as u64 + 1,
        None if start == 0 => 0,
        // Not a line this program wrote; reading the log will say so.
        None => return Ok(()),
    };
    if finished < length {
        eprintln!(
            "dropped an unfinished last line of {} bytes",
            length - finished
        );
        file.set_len(finished)?;
    }
    Ok(())
}

fn load_sample_prefix(
    path: &Path,
    total_jobs: u64,
    seeds: &[u64],
    plan: &BatchEvaluationPlan,
) -> Result<Vec<EvaluationSample>, RunnerError> {
    let file = File::open(path)?;
    let mut samples = Vec::new();
    for (line_index, line) in BufReader::new(file).lines().enumerate() {
        let line = line?;
        if line.trim().is_empty() {
            return Err(RunnerError::CorruptSampleLog {
                line: line_index + 1,
                detail: "empty line".to_owned(),
            });
        }
        let sample: EvaluationSample =
            serde_json::from_str(&line).map_err(|error| RunnerError::CorruptSampleLog {
                line: line_index + 1,
                detail: error.to_string(),
            })?;
        let ordinal = line_index as u64;
        if ordinal >= total_jobs {
            return Err(RunnerError::SampleLogExceedsPlan);
        }
        let job = expected_job(plan, seeds, ordinal)?;
        validate_sample_for_job(&sample, &job, plan)?;
        samples.push(sample);
    }
    Ok(samples)
}

fn finalize_report(
    output_dir: &Path,
    committed: &PrecommittedEvaluationPlan,
    samples: &[EvaluationSample],
) -> Result<FinalReportArtifact, RunnerError> {
    let audits = committed.plan.rotation_audits()?;
    let gate = assess_batch_protocol_with_audits(&committed.plan, samples, &audits)?;
    let mut report = build_evaluation_report(
        EvaluationMetadata {
            evaluation_id: committed.plan.plan_id.clone(),
            generated_at_utc: format!("unix:{}", unix_seconds()),
            config_id: committed.plan.config_id.clone(),
            config_version: committed.plan.config_version,
            candidate_agent_id: committed.plan.candidate.agent_id.clone(),
            evaluation_seed: committed.plan.master_seed,
            paid_places: committed.plan.paid_places,
            expected_seats: committed.plan.seat_count,
        },
        samples,
        committed.plan.bootstrap,
        &committed.plan.promotion_rules,
        true,
    )?;
    apply_batch_protocol_gate(&mut report, gate);
    apply_candidate_provenance_gate(&mut report, &committed.plan.candidate.backend);
    if (samples.len() as u64)
        < committed
            .plan
            .total_tournaments()
            .ok_or(BatchProtocolError::GeometryOverflow)?
    {
        report.promotion.label = PromotionLabel::Experimental;
    }
    let artifact = FinalReportArtifact {
        plan_sha256: committed.plan_sha256.clone(),
        plan_id: committed.plan.plan_id.clone(),
        report,
    };
    atomic_write_json(&output_dir.join(REPORT_NAME), &artifact)?;
    Ok(artifact)
}

fn apply_candidate_provenance_gate(report: &mut EvaluationReport, backend: &CandidateBackend) {
    const KEY: &str = "candidate_training_provenance";
    let (passed, observed, detail) = match backend {
        CandidateBackend::Baseline { policy_id } => (
            true,
            1.0,
            format!(
                "built-in baseline policy {policy_id}; ONNX training provenance not applicable"
            ),
        ),
        CandidateBackend::Onnx {
            artifact_status,
            trained,
            ..
        } => {
            let passed = *trained && artifact_status == "trained_candidate";
            (
                passed,
                f64::from(*trained),
                format!(
                    "frozen ONNX provenance trained={trained}, artifact_status={artifact_status}; requires trained=true and artifact_status=trained_candidate"
                ),
            )
        }
    };
    report
        .promotion
        .criteria
        .retain(|criterion| criterion.key != KEY);
    report.promotion.criteria.push(PromotionCriterion {
        key: KEY.to_owned(),
        passed,
        observed: Some(observed),
        threshold: Some(1.0),
        detail,
    });
    if !passed {
        report.promotion.label = PromotionLabel::Experimental;
    }
}

fn lock_plan(output_dir: &Path, committed: &PrecommittedEvaluationPlan) -> Result<(), RunnerError> {
    let path = output_dir.join(LOCKED_PLAN_NAME);
    if path.exists() {
        let existing: PrecommittedEvaluationPlan = serde_json::from_reader(File::open(&path)?)?;
        existing.verify()?;
        if existing != *committed {
            return Err(RunnerError::LockedPlanMismatch(path));
        }
        return Ok(());
    }
    atomic_write_json(&path, committed)
}

fn write_progress(
    output_dir: &Path,
    committed: &PrecommittedEvaluationPlan,
    last: Option<&EvaluationSample>,
    completed_jobs: u64,
    total_jobs: u64,
) -> Result<RunProgress, RunnerError> {
    let progress = RunProgress {
        protocol_id: committed.plan.protocol_id.clone(),
        plan_sha256: committed.plan_sha256.clone(),
        completed_jobs,
        total_jobs,
        status: if completed_jobs == total_jobs {
            RunStatus::Complete
        } else {
            RunStatus::Partial
        },
        samples_file: SAMPLE_LOG_NAME.to_owned(),
        last_sample_id: last.map(|sample| sample.sample_id.clone()),
        updated_unix_seconds: unix_seconds(),
    };
    atomic_write_json(&output_dir.join(PROGRESS_NAME), &progress)?;
    Ok(progress)
}

fn atomic_write_json(path: &Path, value: &impl Serialize) -> Result<(), RunnerError> {
    let temp = path.with_extension("tmp");
    let mut file = File::create(&temp)?;
    serde_json::to_writer_pretty(&mut file, value)?;
    file.write_all(b"\n")?;
    file.sync_all()?;
    if path.exists() {
        fs::remove_file(path)?;
    }
    fs::rename(&temp, path)?;
    Ok(())
}

fn frozen_path_string(path: &Path) -> Result<String, RunnerError> {
    path.to_str()
        .map(str::to_owned)
        .ok_or_else(|| RunnerError::NonUtf8ArtifactPath(path.to_path_buf()))
}

fn validate_canonical_frozen_path(path: &str) -> Result<(), RunnerError> {
    let planned = PathBuf::from(path);
    let actual = fs::canonicalize(&planned)?;
    if actual != planned {
        return Err(RunnerError::ArtifactPathChanged { planned, actual });
    }
    Ok(())
}

fn unix_seconds() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_secs()
}

#[derive(Debug, Error)]
pub enum RunnerError {
    #[error(transparent)]
    Protocol(#[from] BatchProtocolError),
    #[error(transparent)]
    Engine(#[from] EngineError),
    #[error(transparent)]
    Metrics(#[from] poker_eval::EvaluationError),
    #[error(transparent)]
    Io(#[from] std::io::Error),
    #[error(transparent)]
    Json(#[from] serde_json::Error),
    #[error(transparent)]
    Onnx(#[from] OnnxAgentError),
    #[error("approved plan hash mismatch: expected {expected}, received {received}")]
    ApprovalHashMismatch { expected: String, received: String },
    #[error("ONNX artifact or manifest differs from the frozen candidate contract")]
    OnnxContractMismatch,
    #[error("ONNX manifest agent id is {expected}, but --candidate-id requested {received}")]
    OnnxCandidateIdMismatch { expected: String, received: String },
    #[error("ONNX inference used a fallback identity: expected {expected}, got {actual}")]
    OnnxFallbackDetected { expected: String, actual: String },
    #[error("the manifest has no river_plan, so its network alone is the whole bot")]
    NoRiverPlan,
    #[error("a river of the tournament with seed {seed} could not be worked out")]
    RiverNotWorkedOut { seed: u64 },
    #[error(
        "the whole bot is compared with its network alone: use a plan of plan-onnx --network-alone"
    )]
    NotTheNetworkAlone,
    #[error("the network alone has to finish the plan first, in the same directory: {0}")]
    NetworkAloneUnfinished(PathBuf),
    #[error("the report of the network alone is about other samples: {0}")]
    ReportOfOtherSamples(PathBuf),
    #[error("the network alone did not pass its part: it won {roi:+.4} entries per tournament and its label is {label:?}")]
    NetworkAloneNotEnough { roi: f64, label: PromotionLabel },
    #[error("a margin needs at least two seed blocks")]
    TooFewBlocks,
    #[error("artifact path is not valid UTF-8: {0}")]
    NonUtf8ArtifactPath(PathBuf),
    #[error("artifact path changed after freezing: planned {planned}, resolved {actual}")]
    ArtifactPathChanged { planned: PathBuf, actual: PathBuf },
    #[error("rotation schedule failed: {0}")]
    Rotation(String),
    #[error("lineup {lineup_id} seed block {seed_block} has incomplete rotation")]
    IncompleteRotation { lineup_id: String, seed_block: u64 },
    #[error("candidate agent is absent from a rotation: {0}")]
    MissingCandidate(String),
    #[error("no policy mapping exists for agent {0}")]
    UnknownAgentPolicy(String),
    #[error("unknown built-in policy {0}")]
    UnknownPolicy(String),
    #[error("generated geometry mismatch: expected {expected}, got {actual}")]
    Geometry { expected: u64, actual: u64 },
    #[error("job ordinal {ordinal} is outside frozen total {total}")]
    JobOrdinalOutOfRange { ordinal: u64, total: u64 },
    #[error("invalid evaluation job: {0}")]
    InvalidJob(&'static str),
    #[error("an evaluation thread stopped unexpectedly")]
    WorkerPanicked,
    #[error("sample prefix differs from frozen job ordinal {ordinal}")]
    SamplePrefixMismatch { ordinal: u64 },
    #[error("sample log line {line} is corrupt: {detail}")]
    CorruptSampleLog { line: usize, detail: String },
    #[error("sample log contains more records than the plan")]
    SampleLogExceedsPlan,
    #[error("another run is writing to {0}")]
    DirectoryInUse(PathBuf),
    #[error("sample log exists; pass --resume to continue: {0}")]
    ResumeRequired(PathBuf),
    #[error("output directory is locked to a different plan: {0}")]
    LockedPlanMismatch(PathBuf),
    #[error("cannot finalize partial run: completed {completed}, expected {expected}")]
    IncompleteForFinalization { completed: u64, expected: u64 },
}

#[cfg(test)]
mod tests {
    use super::*;
    use poker_eval::{CandidatePlan, REQUIRED_BATCH_LINEUPS};

    fn model_paths() -> (PathBuf, PathBuf) {
        let models = Path::new(env!("CARGO_MANIFEST_DIR")).join("../../models");
        (
            models.join("sng6_selfplay_v1.onnx"),
            models.join("sng6_selfplay_v1.manifest.json"),
        )
    }

    #[test]
    fn threads_change_the_time_but_not_a_single_byte_of_the_samples() {
        let (model, manifest) = model_paths();
        let candidate = freeze_onnx_candidate(None, &model, &manifest, false).unwrap();
        let plan = BatchEvaluationPlan::with_seed_blocks("threads", candidate, 1);
        let committed = PrecommittedEvaluationPlan::new(plan).unwrap();
        let run = |threads: usize, steps: &[u64]| {
            let directory = tempfile::tempdir().unwrap();
            for (index, jobs) in steps.iter().enumerate() {
                let options = RunOptions {
                    output_dir: directory.path().to_path_buf(),
                    resume: index > 0,
                    max_additional_jobs: Some(*jobs),
                    threads,
                    ..RunOptions::default()
                };
                execute_plan(&committed, &committed.plan_sha256, &options).unwrap();
            }
            let artifact: FinalReportArtifact =
                serde_json::from_reader(File::open(directory.path().join(REPORT_NAME)).unwrap())
                    .unwrap();
            let samples = fs::read(directory.path().join(SAMPLE_LOG_NAME)).unwrap();
            (samples, artifact.report.aggregate)
        };
        let expected = run(1, &[42]);
        assert_eq!(expected.0.split(|byte| *byte == b'\n').count(), 43);
        assert_eq!(run(3, &[42]), expected);
        // Stopping half way and continuing gives the same file as well.
        assert_eq!(run(2, &[17, 25]), expected);
    }

    #[test]
    fn a_run_survives_a_write_that_was_cut_short() {
        let plan = BatchEvaluationPlan::with_seed_blocks(
            "cut",
            CandidatePlan::baseline("candidate", "tag"),
            1,
        );
        let committed = PrecommittedEvaluationPlan::new(plan).unwrap();
        let directory = tempfile::tempdir().unwrap();
        let log = directory.path().join(SAMPLE_LOG_NAME);
        let run = |resume| {
            let options = RunOptions {
                output_dir: directory.path().to_path_buf(),
                resume,
                ..RunOptions::default()
            };
            execute_plan(&committed, &committed.plan_sha256, &options)
        };
        run(false).unwrap();
        let whole = fs::read(&log).unwrap();
        let line = whole.iter().position(|byte| *byte == b'\n').unwrap() + 1;
        // Inside the first line, just before a newline, and just after one.
        for cut in [1, line - 1, whole.len() - 1, whole.len() - 9, line] {
            fs::write(&log, &whole[..cut]).unwrap();
            let outcome = run(true).unwrap();
            assert_eq!(outcome.progress.status, RunStatus::Complete);
            assert_eq!(fs::read(&log).unwrap(), whole, "cut at {cut}");
        }
    }

    #[test]
    fn two_runs_cannot_share_a_directory() {
        let directory = tempfile::tempdir().unwrap();
        let plan = BatchEvaluationPlan::with_seed_blocks(
            "shared",
            CandidatePlan::baseline("candidate", "tag"),
            1,
        );
        let committed = PrecommittedEvaluationPlan::new(plan).unwrap();
        let options = RunOptions {
            output_dir: directory.path().to_path_buf(),
            threads: 1,
            ..RunOptions::default()
        };
        let run = || execute_plan(&committed, &committed.plan_sha256, &options);

        let other = lock_directory(directory.path()).unwrap();
        assert!(matches!(run(), Err(RunnerError::DirectoryInUse(_))));
        assert!(!directory.path().join(SAMPLE_LOG_NAME).exists());
        drop(other);

        // A run holds the directory from its first sample to its last.
        std::thread::scope(|scope| {
            let running = scope.spawn(run);
            while !directory.path().join(SAMPLE_LOG_NAME).exists() && !running.is_finished() {
                std::thread::yield_now();
            }
            let second = lock_directory(directory.path());
            running.join().unwrap().unwrap();
            assert!(matches!(second, Err(RunnerError::DirectoryInUse(_))));
        });
        lock_directory(directory.path()).unwrap();
    }

    #[test]
    fn job_geometry_is_seven_times_six_times_n() {
        let plan = BatchEvaluationPlan::with_seed_blocks(
            "geometry",
            CandidatePlan::baseline("candidate", "tag"),
            2,
        );
        let jobs = expected_jobs(&plan).unwrap();
        assert_eq!(jobs.len(), REQUIRED_BATCH_LINEUPS.len() * 6 * 2);
        for lineup in REQUIRED_BATCH_LINEUPS {
            let subset = jobs
                .iter()
                .filter(|job| job.lineup_id == lineup)
                .collect::<Vec<_>>();
            assert_eq!(subset.len(), 12);
            for seed_block in 0..2 {
                let seats = subset
                    .iter()
                    .filter(|job| job.seed_block == seed_block)
                    .map(|job| job.candidate_seat)
                    .collect::<std::collections::BTreeSet<_>>();
                assert_eq!(seats, (0..6).collect());
            }
        }
    }

    #[test]
    fn partial_run_resumes_from_validated_prefix_and_never_reports() {
        let directory = tempfile::tempdir().unwrap();
        let plan = BatchEvaluationPlan::with_seed_blocks(
            "resume",
            CandidatePlan::baseline("candidate", "tag"),
            1,
        );
        let committed = PrecommittedEvaluationPlan::new(plan).unwrap();
        let first = execute_plan(
            &committed,
            &committed.plan_sha256,
            &RunOptions {
                output_dir: directory.path().to_path_buf(),
                resume: false,
                max_additional_jobs: Some(1),
                ..RunOptions::default()
            },
        )
        .unwrap();
        assert_eq!(first.progress.completed_jobs, 1);
        assert_eq!(first.progress.status, RunStatus::Partial);
        assert!(first.report.is_none());

        let second = execute_plan(
            &committed,
            &committed.plan_sha256,
            &RunOptions {
                output_dir: directory.path().to_path_buf(),
                resume: true,
                max_additional_jobs: Some(1),
                ..RunOptions::default()
            },
        )
        .unwrap();
        assert_eq!(second.progress.completed_jobs, 2);
        assert!(second.report.is_none());
    }

    #[test]
    fn wrong_approval_hash_fails_before_creating_output() {
        let directory = tempfile::tempdir().unwrap();
        let output = directory.path().join("never-created");
        let plan = BatchEvaluationPlan::with_seed_blocks(
            "approval",
            CandidatePlan::baseline("candidate", "tag"),
            1,
        );
        let committed = PrecommittedEvaluationPlan::new(plan).unwrap();
        assert!(matches!(
            execute_plan(
                &committed,
                "wrong",
                &RunOptions {
                    output_dir: output.clone(),
                    resume: false,
                    max_additional_jobs: Some(1),
                    ..RunOptions::default()
                }
            ),
            Err(RunnerError::ApprovalHashMismatch { .. })
        ));
        assert!(!output.exists());
    }

    #[test]
    fn complete_smoke_run_is_still_experimental() {
        let directory = tempfile::tempdir().unwrap();
        let mut plan = BatchEvaluationPlan::with_seed_blocks(
            "complete-smoke",
            CandidatePlan::baseline("candidate", "tag"),
            1,
        );
        plan.bootstrap.iterations = 100;
        let committed = PrecommittedEvaluationPlan::new(plan).unwrap();
        let outcome = execute_plan(
            &committed,
            &committed.plan_sha256,
            &RunOptions {
                output_dir: directory.path().to_path_buf(),
                resume: false,
                max_additional_jobs: None,
                ..RunOptions::default()
            },
        )
        .unwrap();
        assert_eq!(outcome.progress.status, RunStatus::Complete);
        let report = &outcome.report.unwrap().report;
        assert_eq!(report.lineups.len(), 7);
        assert_eq!(report.promotion.label, PromotionLabel::Experimental);
        assert!(
            !report
                .promotion
                .criteria
                .iter()
                .find(|criterion| criterion.key == "batch_minimum_tournaments_per_lineup")
                .unwrap()
                .passed
        );
        assert!(directory.path().join(REPORT_NAME).is_file());
    }

    #[test]
    fn onnx_contract_freezes_canonical_paths_hashes_and_exact_schemas() {
        let (model, manifest) = model_paths();
        let candidate = freeze_onnx_candidate(None, &model, &manifest, false).unwrap();
        assert_eq!(candidate.agent_id, "sng6_selfplay_v1");
        let CandidateBackend::Onnx {
            model_path,
            model_sha256,
            manifest_path,
            manifest_sha256,
            artifact_status,
            trained,
            feature_version,
            action_space_version,
            network_alone,
        } = candidate.backend
        else {
            panic!("expected ONNX candidate");
        };
        assert!(!network_alone);
        assert_eq!(PathBuf::from(model_path), fs::canonicalize(model).unwrap());
        assert_eq!(
            PathBuf::from(manifest_path),
            fs::canonicalize(manifest).unwrap()
        );
        assert_eq!(
            model_sha256,
            "7543e438f6fafd001f4569408480d905bd574137f22899e867bc4bc4fe820dee"
        );
        assert_eq!(
            manifest_sha256,
            "81e2c6889c5a337129631efa776760c13e06a1636b48b31d8e2da53dfbba811d"
        );
        assert_eq!(feature_version, "observation.v2");
        assert_eq!(action_space_version, "discrete_bets.v2");
        assert_eq!(artifact_status, "trained_candidate");
        assert!(trained);
    }

    #[test]
    fn changed_onnx_identity_fails_before_creating_output() {
        let directory = tempfile::tempdir().unwrap();
        let output = directory.path().join("onnx-must-not-run");
        let (model, manifest) = model_paths();
        let mut candidate = freeze_onnx_candidate(None, &model, &manifest, false).unwrap();
        let CandidateBackend::Onnx { model_sha256, .. } = &mut candidate.backend else {
            panic!("expected ONNX candidate");
        };
        *model_sha256 = "a".repeat(64);
        let plan = BatchEvaluationPlan::with_seed_blocks("onnx-contract", candidate, 1);
        let committed = PrecommittedEvaluationPlan::new(plan).unwrap();
        assert!(matches!(
            execute_plan(
                &committed,
                &committed.plan_sha256,
                &RunOptions {
                    output_dir: output.clone(),
                    resume: false,
                    max_additional_jobs: Some(1),
                    ..RunOptions::default()
                }
            ),
            Err(RunnerError::OnnxContractMismatch)
        ));
        assert!(!output.exists());
    }

    #[test]
    fn candidate_fallback_identity_aborts_instead_of_becoming_a_sample() {
        let expected = "a".repeat(64);
        let fallback = poker_engine::baseline_model_hash(BaselineStyle::Tag);
        assert!(matches!(
            require_onnx_identity(2, Some((2, &expected)), &fallback),
            Err(RunnerError::OnnxFallbackDetected { .. })
        ));
        assert!(require_onnx_identity(1, Some((2, &expected)), &fallback).is_ok());
    }

    #[test]
    fn onnx_job_seed_recreates_independent_agent_state() {
        let (model, manifest) = model_paths();
        let candidate = freeze_onnx_candidate(None, &model, &manifest, false).unwrap();
        let plan = BatchEvaluationPlan::with_seed_blocks("onnx-seed", candidate, 1);
        let runtime = CandidateRuntime::load(&plan).unwrap();
        let seeds = plan.common_seeds().unwrap();
        let job = expected_job(&plan, &seeds, 0).unwrap();
        let first = play_job(&plan, &job, &runtime).unwrap();
        let second = play_job(&plan, &job, &runtime).unwrap();
        assert_eq!(first, second);
    }

    #[test]
    fn one_block_is_experimental_and_so_is_an_untrained_candidate() {
        let directory = tempfile::tempdir().unwrap();
        let (model, manifest) = model_paths();
        let candidate = freeze_onnx_candidate(None, &model, &manifest, false).unwrap();
        let mut plan = BatchEvaluationPlan::with_seed_blocks("onnx-one-block", candidate, 1);
        plan.bootstrap.iterations = 100;
        let committed = PrecommittedEvaluationPlan::new(plan).unwrap();
        let outcome = execute_plan(
            &committed,
            &committed.plan_sha256,
            &RunOptions {
                output_dir: directory.path().to_path_buf(),
                resume: false,
                max_additional_jobs: None,
                ..RunOptions::default()
            },
        )
        .unwrap();
        assert_eq!(outcome.progress.completed_jobs, 42);
        assert_eq!(outcome.progress.status, RunStatus::Complete);
        let mut report = outcome.report.unwrap().report;
        assert_eq!(
            report.metadata.candidate_agent_id,
            committed.plan.candidate.agent_id
        );
        assert_eq!(report.promotion.label, PromotionLabel::Experimental);
        let proven = |report: &EvaluationReport| {
            let key = "candidate_training_provenance";
            let mut criteria = report.promotion.criteria.iter();
            criteria
                .find(|criterion| criterion.key == key)
                .unwrap()
                .passed
        };
        assert!(proven(&report));

        let mut backend = committed.plan.candidate.backend.clone();
        report.promotion.label = PromotionLabel::Strong;
        apply_candidate_provenance_gate(&mut report, &backend);
        assert_eq!(report.promotion.label, PromotionLabel::Strong);
        let CandidateBackend::Onnx { trained, .. } = &mut backend else {
            panic!("expected ONNX candidate");
        };
        *trained = false;
        apply_candidate_provenance_gate(&mut report, &backend);
        assert!(!proven(&report));
        assert_eq!(report.promotion.label, PromotionLabel::Experimental);
    }
}
