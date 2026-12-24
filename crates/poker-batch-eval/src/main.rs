use std::fs::File;
use std::path::PathBuf;

use clap::{Parser, Subcommand, ValueEnum};
use poker_batch_eval::{execute_plan, finalize_existing, freeze_onnx_candidate, RunOptions};
use poker_eval::{
    BatchEvaluationPlan, CandidateBackend, CandidatePlan, PrecommittedEvaluationPlan,
};

#[derive(Debug, Parser)]
#[command(name = "poker-batch-eval", version, about)]
struct Cli {
    #[command(subcommand)]
    command: Command,
}

#[derive(Debug, Subcommand)]
enum Command {
    /// Create a frozen plan and print its required approval hash.
    Plan {
        #[arg(long)]
        output: PathBuf,
        #[arg(long, default_value = "sng6-final-eval-v1")]
        plan_id: String,
        #[arg(long, default_value = "candidate_baseline_tag_v1")]
        candidate_id: String,
        #[arg(long, value_enum, default_value_t = PolicyArg::Tag)]
        candidate_baseline: PolicyArg,
        #[arg(long, default_value_t = 16_667)]
        seed_blocks: u64,
    },
    /// Verify and freeze an ONNX model plus its canonical manifest.
    PlanOnnx {
        #[arg(long)]
        output: PathBuf,
        #[arg(long, default_value = "sng6-final-eval-v1")]
        plan_id: String,
        /// Must match the manifest agent_id; omitted uses that canonical id.
        #[arg(long)]
        candidate_id: Option<String>,
        #[arg(long)]
        model_path: PathBuf,
        #[arg(long)]
        manifest_path: PathBuf,
        #[arg(long, default_value_t = 16_667)]
        seed_blocks: u64,
    },
    /// Show and verify a plan without running tournaments.
    Inspect {
        #[arg(long)]
        plan: PathBuf,
    },
    /// Run or resume the deterministic job prefix.
    Run {
        #[arg(long)]
        plan: PathBuf,
        #[arg(long)]
        approve_plan_hash: String,
        #[arg(long)]
        output_dir: PathBuf,
        #[arg(long)]
        resume: bool,
        #[arg(long)]
        max_additional_jobs: Option<u64>,
        /// Tournaments played at the same time (default: one per processor).
        #[arg(long)]
        threads: Option<usize>,
        /// File that keeps precomputed hand strengths; created when missing.
        #[arg(long, env = "POKERLAB_STRENGTH_TABLE")]
        strength_table: Option<PathBuf>,
    },
    /// Finalize an already complete sample log without playing more games.
    Finalize {
        #[arg(long)]
        plan: PathBuf,
        #[arg(long)]
        approve_plan_hash: String,
        #[arg(long)]
        output_dir: PathBuf,
    },
}

#[derive(Debug, Clone, Copy, ValueEnum)]
enum PolicyArg {
    Random,
    Nit,
    Tag,
    Lag,
    CallingStation,
    ShovePushFold,
}

impl PolicyArg {
    fn id(self) -> &'static str {
        match self {
            Self::Random => "random",
            Self::Nit => "nit",
            Self::Tag => "tag",
            Self::Lag => "lag",
            Self::CallingStation => "calling_station",
            Self::ShovePushFold => "shove_push_fold",
        }
    }
}

fn main() -> Result<(), Box<dyn std::error::Error>> {
    // Recent versions of ONNX Runtime report their use to Microsoft unless this says no.
    std::env::set_var("ORT_DISABLE_TELEMETRY", "1");
    match Cli::parse().command {
        Command::Plan {
            output,
            plan_id,
            candidate_id,
            candidate_baseline,
            seed_blocks,
        } => {
            let plan = BatchEvaluationPlan::with_seed_blocks(
                plan_id,
                CandidatePlan::baseline(candidate_id, candidate_baseline.id()),
                seed_blocks,
            );
            write_plan(output, plan)?;
        }
        Command::PlanOnnx {
            output,
            plan_id,
            candidate_id,
            model_path,
            manifest_path,
            seed_blocks,
        } => {
            let candidate =
                freeze_onnx_candidate(candidate_id.as_deref(), &model_path, &manifest_path)?;
            let plan = BatchEvaluationPlan::with_seed_blocks(plan_id, candidate, seed_blocks);
            write_plan(output, plan)?;
        }
        Command::Inspect { plan } => {
            let committed = load_plan(&plan)?;
            committed.verify()?;
            println!("plan_sha256={}", committed.plan_sha256);
            println!("protocol_id={}", committed.plan.protocol_id);
            println!("lineups={}", committed.plan.lineups.len());
            println!(
                "geometry=7*6*{}={}",
                committed.plan.seed_blocks_per_lineup,
                committed.plan.total_tournaments().unwrap_or_default()
            );
            println!(
                "candidate_backend={}",
                match committed.plan.candidate.backend {
                    CandidateBackend::Baseline { .. } => "baseline",
                    CandidateBackend::Onnx { .. } => "onnx",
                }
            );
        }
        Command::Run {
            plan,
            approve_plan_hash,
            output_dir,
            resume,
            max_additional_jobs,
            threads,
            strength_table,
        } => {
            let committed = load_plan(&plan)?;
            let outcome = execute_plan(
                &committed,
                &approve_plan_hash,
                &RunOptions {
                    output_dir,
                    resume,
                    max_additional_jobs,
                    threads: threads.unwrap_or_else(|| {
                        std::thread::available_parallelism().map_or(1, |count| count.get())
                    }),
                    strength_table,
                },
            )?;
            println!("completed_jobs={}", outcome.progress.completed_jobs);
            println!("total_jobs={}", outcome.progress.total_jobs);
            println!("status={:?}", outcome.progress.status);
            println!("actions_played={}", outcome.actions_played);
            println!(
                "promotion_label={}",
                outcome
                    .report
                    .as_ref()
                    .map(|artifact| format!("{:?}", artifact.report.promotion.label))
                    .unwrap_or_else(|| "unavailable_until_complete".to_owned())
            );
        }
        Command::Finalize {
            plan,
            approve_plan_hash,
            output_dir,
        } => {
            let committed = load_plan(&plan)?;
            let artifact = finalize_existing(&committed, &approve_plan_hash, &output_dir)?;
            println!("promotion_label={:?}", artifact.report.promotion.label);
            println!(
                "sample_fingerprint={}",
                artifact.report.sample_fingerprint_sha256
            );
        }
    }
    Ok(())
}

fn load_plan(path: &PathBuf) -> Result<PrecommittedEvaluationPlan, Box<dyn std::error::Error>> {
    Ok(serde_json::from_reader(File::open(path)?)?)
}

fn write_plan(
    output: PathBuf,
    plan: BatchEvaluationPlan,
) -> Result<(), Box<dyn std::error::Error>> {
    let committed = PrecommittedEvaluationPlan::new(plan)?;
    if let Some(parent) = output.parent() {
        std::fs::create_dir_all(parent)?;
    }
    serde_json::to_writer_pretty(File::create(&output)?, &committed)?;
    println!("plan={}", output.display());
    println!("plan_sha256={}", committed.plan_sha256);
    println!(
        "tournaments_per_lineup={}",
        committed.plan.tournaments_per_lineup().unwrap_or_default()
    );
    println!(
        "total_tournaments={}",
        committed.plan.total_tournaments().unwrap_or_default()
    );
    if committed.plan.tournaments_per_lineup().unwrap_or_default() < 100_000 {
        println!("promotion_cap=experimental (smoke geometry below 100000 per lineup)");
    }
    Ok(())
}
