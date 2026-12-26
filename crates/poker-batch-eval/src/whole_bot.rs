//! What a bot that works out its rivers wins in the frozen protocol.
//!
//! All of it would take such a bot many days. So its network alone plays it all, and the whole
//! bot only the first seed blocks of the same plan. Each of its tournaments is compared with the
//! one that the network played in the same lineup, with the same seed and in the same seat. What
//! the network wins in the protocol, plus that difference, is what the whole bot wins.

use std::collections::BTreeMap;
use std::fs::{File, OpenOptions};
use std::io::{BufRead, BufReader, BufWriter, Write};
use std::path::Path;

use poker_eval::{
    fingerprint_samples, BatchEvaluationPlan, BatchProtocolError, CandidateBackend,
    EvaluationSample, PrecommittedEvaluationPlan, PromotionLabel, REQUIRED_TOURNAMENTS_PER_LINEUP,
    REQUIRED_WHOLE_BOT_ROI, WHOLE_BOT_SEED_BLOCKS,
};
use serde::{Deserialize, Serialize};

use crate::{
    approve, atomic_write_json, drop_unfinished_line, expected_job, in_parallel,
    load_sample_prefix, lock_directory, lock_plan, play_one, sample_id, save, CandidateRuntime,
    EvaluationJob, FinalReportArtifact, Played, RunOptions, RunnerError, REPORT_NAME,
    SAMPLE_LOG_NAME,
};

pub const WHOLE_BOT_SAMPLE_LOG_NAME: &str = "whole-bot-samples.jsonl";
pub const WHOLE_BOT_REPORT_NAME: &str = "whole-bot-report.json";
const WHOLE_BOT_REPORT_VERSION: &str = "whole_bot_report.v1";
const Z95: f64 = 1.96;

/// One tournament of the whole bot. That of its network has the same `sample_id`.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct WholeBotSample {
    pub sample_id: String,
    pub finish_position: u8,
    pub payout: f64,
    pub rivers: PlayedRivers,
}

/// What became of the rivers of the bot that began between two players with chips.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct PlayedRivers {
    pub worked_out: u32,
    /// How many times one was worked out again from the middle, for a bet that was not in the
    /// tree.
    pub again: u32,
    /// Those that the network played because some pair of the other one would have won more
    /// than against the network.
    pub too_much: u32,
    /// Those that the network played because they needed too much work.
    pub too_big: u32,
}

/// What is known of some tournaments.
#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Measured {
    pub tournaments: u64,
    /// What is won for each entry, and how far from that the truth may be, 95 % of the times.
    /// The tournaments of a seed block share their cards, so each block counts as one.
    pub roi: f64,
    pub margin95: f64,
    pub first_rate: f64,
    pub cash_rate: f64,
}

#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Comparison {
    /// In the whole protocol.
    pub network_alone: Measured,
    /// How much more the whole bot won than its network, in the same tournaments.
    pub difference: Measured,
    /// Both together. The tournaments are those that the whole bot has played.
    pub whole_bot: Measured,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Verdict {
    Passes,
    Fails,
    /// The margin goes over what is required. After the last block, this is not passing.
    Undecided,
    /// The plan is a short one, to see that everything works. It says nothing.
    Experimental,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct WholeBotReport {
    pub schema_version: String,
    pub plan_sha256: String,
    pub plan_id: String,
    pub model_sha256: String,
    pub manifest_sha256: String,
    /// The one in the report of the network alone.
    pub network_sample_fingerprint_sha256: String,
    pub required_roi: f64,
    pub verdict: Verdict,
    /// The seed blocks that the whole bot has played.
    pub blocks: u64,
    pub total: Comparison,
    pub lineups: BTreeMap<String, Comparison>,
    /// What came out of the first blocks, if they were not enough to tell.
    pub first_blocks: Option<Comparison>,
    /// In how many tournaments the whole bot worked out some river.
    pub tournaments_with_rivers: u64,
    pub rivers: PlayedRivers,
}

/// Plays the part of the whole bot, once its network alone has finished the plan in the same
/// directory. There is no report if it stops before the end.
pub fn execute_whole_bot(
    committed: &PrecommittedEvaluationPlan,
    approved_hash: &str,
    options: &RunOptions,
) -> Result<Option<WholeBotReport>, RunnerError> {
    approve(committed, approved_hash)?;
    let mut plan = committed.plan.clone();
    match &mut plan.candidate.backend {
        CandidateBackend::Onnx { network_alone, .. } if *network_alone => *network_alone = false,
        _ => return Err(RunnerError::NotTheNetworkAlone),
    }
    let network = NetworkAlone::read(committed, &options.output_dir)?;
    let workers = CandidateRuntime::workers(&plan, options)?;
    follow(&network, options, &workers, |job, runtime| {
        play_one(
            job.seed,
            &job.seat_to_agent,
            &job.seat_to_policy,
            job.candidate_seat,
            plan.action_limit_per_tournament,
            Some(runtime),
        )
    })
}

/// The network alone, which has finished its part.
struct NetworkAlone<'a> {
    committed: &'a PrecommittedEvaluationPlan,
    seeds: Vec<u64>,
    samples: Vec<EvaluationSample>,
    fingerprint: String,
    /// Whether this is the protocol, and not a short plan to see that everything works.
    complete: bool,
}

impl<'a> NetworkAlone<'a> {
    fn read(
        committed: &'a PrecommittedEvaluationPlan,
        directory: &Path,
    ) -> Result<Self, RunnerError> {
        let plan = &committed.plan;
        let path = directory.join(REPORT_NAME);
        if !path.exists() {
            return Err(RunnerError::NetworkAloneUnfinished(directory.to_path_buf()));
        }
        lock_plan(directory, committed)?;
        let total = plan
            .total_tournaments()
            .ok_or(BatchProtocolError::GeometryOverflow)?;
        let seeds = plan.common_seeds()?;
        let samples = load_sample_prefix(&directory.join(SAMPLE_LOG_NAME), total, &seeds, plan)?;
        let fingerprint = fingerprint_samples(&samples)?;
        let artifact: FinalReportArtifact = serde_json::from_reader(File::open(&path)?)?;
        let report = artifact.report;
        if samples.len() as u64 != total
            || artifact.plan_sha256 != committed.plan_sha256
            || report.sample_fingerprint_sha256 != fingerprint
        {
            return Err(RunnerError::ReportOfOtherSamples(path));
        }
        let complete = plan.tournaments_per_lineup() >= Some(REQUIRED_TOURNAMENTS_PER_LINEUP);
        let (roi, label) = (report.aggregate.roi, report.promotion.label);
        if complete && (roi < REQUIRED_WHOLE_BOT_ROI || label != PromotionLabel::Strong) {
            return Err(RunnerError::NetworkAloneNotEnough { roi, label });
        }
        Ok(Self {
            committed,
            seeds,
            samples,
            fingerprint,
            complete,
        })
    }

    fn plan(&self) -> &BatchEvaluationPlan {
        &self.committed.plan
    }

    /// How many tournaments share a seed.
    fn per_block(&self) -> u64 {
        u64::from(self.plan().seat_count) * self.plan().lineups.len() as u64
    }

    /// One of the tournaments of the whole bot. They go seed block by seed block, so that more
    /// of them can follow. In the plan they go lineup by lineup.
    fn job(&self, number: u64) -> Result<EvaluationJob, RunnerError> {
        let (plan, seats) = (self.plan(), u64::from(self.plan().seat_count));
        let (block, within) = (number / self.per_block(), number % self.per_block());
        let before = within / seats * plan.seed_blocks_per_lineup + block;
        expected_job(plan, &self.seeds, before * seats + within % seats)
    }

    /// The tournaments of an earlier run.
    fn read_samples(&self, path: &Path) -> Result<Vec<WholeBotSample>, RunnerError> {
        let mut samples = Vec::new();
        for (ordinal, line) in (0..).zip(BufReader::new(File::open(path)?).lines()) {
            let sample: WholeBotSample =
                serde_json::from_str(&line?).map_err(|error| RunnerError::CorruptSampleLog {
                    line: samples.len() + 1,
                    detail: error.to_string(),
                })?;
            if sample.sample_id != sample_id(&self.job(ordinal)?) {
                return Err(RunnerError::SamplePrefixMismatch { ordinal });
            }
            samples.push(sample);
        }
        Ok(samples)
    }

    fn report(&self, whole: &[WholeBotSample]) -> WholeBotReport {
        let plan = self.plan();
        let (seats, lineups) = (usize::from(plan.seat_count), plan.lineups.len());
        let row = |place: u8, payout: f64| {
            let often = |yes: bool| f64::from(u8::from(yes));
            [
                payout / plan.entry_fee - 1.0,
                often(place == 1),
                often(payout > 0.0),
            ]
        };
        let samples = self.samples.iter();
        let network: Vec<Row> = samples
            .map(|sample| row(sample.finish_position, sample.payout))
            .collect();
        let played: Vec<Row> = whole
            .iter()
            .map(|sample| row(sample.finish_position, sample.payout))
            .collect();
        // For each lineup, the mean of each seed block.
        let network: Vec<Vec<Row>> = network
            .chunks(network.len() / lineups)
            .map(|lineup| lineup.chunks(seats).map(mean).collect())
            .collect();
        let of_block = |lineup: usize, block: &[Row]| mean(&block[lineup * seats..][..seats]);
        let blocks = played.chunks(lineups * seats);
        let played: Vec<Vec<Row>> = (0..lineups)
            .map(|lineup| {
                blocks
                    .clone()
                    .map(|block| of_block(lineup, block))
                    .collect()
            })
            .collect();
        let all = |parts: &[Vec<Row>]| -> Vec<Row> {
            let block = |block| mean(&parts.iter().map(|part| part[block]).collect::<Vec<_>>());
            (0..parts[0].len()).map(block).collect()
        };
        let total = compare(&all(&network), &all(&played), lineups * seats);
        let mut rivers = PlayedRivers::default();
        for sample in whole {
            rivers.worked_out += sample.rivers.worked_out;
            rivers.again += sample.rivers.again;
            rivers.too_much += sample.rivers.too_much;
            rivers.too_big += sample.rivers.too_big;
        }
        let with_rivers = whole.iter().filter(|sample| sample.rivers.worked_out > 0);
        let CandidateBackend::Onnx {
            model_sha256,
            manifest_sha256,
            ..
        } = &plan.candidate.backend
        else {
            unreachable!("only a network has a part to play alone");
        };
        WholeBotReport {
            schema_version: WHOLE_BOT_REPORT_VERSION.to_owned(),
            plan_sha256: self.committed.plan_sha256.clone(),
            plan_id: plan.plan_id.clone(),
            model_sha256: model_sha256.clone(),
            manifest_sha256: manifest_sha256.clone(),
            network_sample_fingerprint_sha256: self.fingerprint.clone(),
            required_roi: REQUIRED_WHOLE_BOT_ROI,
            verdict: self.judge(&total.whole_bot),
            blocks: (whole.len() / (lineups * seats)) as u64,
            total,
            lineups: (plan.lineups.iter())
                .zip(network.iter().zip(&played))
                .map(|(lineup, (network, played))| {
                    (lineup.lineup_id.clone(), compare(network, played, seats))
                })
                .collect(),
            first_blocks: None,
            tournaments_with_rivers: with_rivers.count() as u64,
            rivers,
        }
    }

    fn judge(&self, whole: &Measured) -> Verdict {
        if !self.complete {
            Verdict::Experimental
        } else if whole.roi - whole.margin95 >= REQUIRED_WHOLE_BOT_ROI {
            Verdict::Passes
        } else if whole.roi + whole.margin95 < REQUIRED_WHOLE_BOT_ROI {
            Verdict::Fails
        } else {
            Verdict::Undecided
        }
    }
}

/// Plays as many seed blocks as the rule says, and writes what came out.
fn follow(
    network: &NetworkAlone<'_>,
    options: &RunOptions,
    workers: &[CandidateRuntime],
    play: impl Fn(&EvaluationJob, &CandidateRuntime) -> Result<Played, RunnerError> + Sync,
) -> Result<Option<WholeBotReport>, RunnerError> {
    let (blocks, per_block) = (network.plan().seed_blocks_per_lineup, network.per_block());
    if blocks < 2 {
        return Err(RunnerError::TooFewBlocks);
    }
    let _running = lock_directory(&options.output_dir)?;
    let path = options.output_dir.join(WHOLE_BOT_SAMPLE_LOG_NAME);
    let mut samples = if path.exists() {
        if !options.resume {
            return Err(RunnerError::ResumeRequired(path));
        }
        drop_unfinished_line(&path)?;
        network.read_samples(&path)?
    } else {
        Vec::new()
    };
    let file = OpenOptions::new().create(true).append(true).open(&path)?;
    let mut log = BufWriter::new(file);
    let mut left = options.max_additional_jobs.unwrap_or(u64::MAX);
    // Whether all the tournaments of so many blocks have been played.
    let mut play_until = |samples: &mut Vec<WholeBotSample>, blocks: u64| {
        let mut next = samples.len() as u64;
        while next < blocks * per_block {
            let stop = ((next / per_block + 1) * per_block).min(next.saturating_add(left));
            if stop == next {
                return Ok(false);
            }
            let played = in_parallel(next..stop, workers, |number, runtime| {
                let job = network.job(number)?;
                let played = play(&job, runtime)?;
                Ok(WholeBotSample {
                    sample_id: sample_id(&job),
                    finish_position: played.place,
                    payout: played.prize as f64,
                    rivers: PlayedRivers {
                        worked_out: played.rivers.worked_out,
                        again: played.rivers.again,
                        too_much: played.rivers.too_much,
                        too_big: played.rivers.too_big,
                    },
                })
            })?;
            for sample in played {
                serde_json::to_writer(&mut log, &sample)?;
                log.write_all(b"\n")?;
                samples.push(sample);
            }
            save(&mut log)?;
            left -= stop - next;
            next = stop;
            eprintln!("progress blocks={} of {blocks}", next / per_block);
        }
        Ok::<_, RunnerError>(true)
    };

    let [first, most] = WHOLE_BOT_SEED_BLOCKS.map(|wanted| wanted.min(blocks));
    if !play_until(&mut samples, first)? {
        return Ok(None);
    }
    let mut end = (first * per_block) as usize;
    let mut report = network.report(&samples[..end]);
    // More blocks are played once, and only if the first ones do not tell.
    if report.verdict == Verdict::Undecided {
        let first_blocks = Some(report.total);
        if !play_until(&mut samples, most)? {
            return Ok(None);
        }
        end = (most * per_block) as usize;
        report = WholeBotReport {
            first_blocks,
            ..network.report(&samples[..end])
        };
    }
    if samples.len() > end {
        return Err(RunnerError::SampleLogExceedsPlan);
    }
    atomic_write_json(&options.output_dir.join(WHOLE_BOT_REPORT_NAME), &report)?;
    Ok(Some(report))
}

/// What is won above the entry, in entries, and how often the first place and any prize come.
type Row = [f64; 3];

fn mean(rows: &[Row]) -> Row {
    std::array::from_fn(|part| rows.iter().map(|row| row[part]).sum::<f64>() / rows.len() as f64)
}

/// How what is won in some seed blocks by one goes with what is won in them by the other.
fn covariance(one: &[Row], other: &[Row]) -> f64 {
    let ([mean_one, ..], [mean_other, ..]) = (mean(one), mean(other));
    let each = one.iter().zip(other);
    let sum: f64 = each
        .map(|(one, other)| (one[0] - mean_one) * (other[0] - mean_other))
        .sum();
    sum / (one.len() - 1) as f64
}

/// Compares the two in seed blocks of so many tournaments. The whole bot has only played the
/// first ones of those of the network.
fn compare(network: &[Row], whole: &[Row], tournaments: usize) -> Comparison {
    let more: Vec<Row> = whole
        .iter()
        .zip(network)
        .map(|(whole, network)| std::array::from_fn(|part| whole[part] - network[part]))
        .collect();
    let (alone, gained) = (mean(network), mean(&more));
    let (all, played) = (network.len() as f64, more.len() as f64);
    let alone_error = covariance(network, network) / all;
    let more_error = covariance(&more, &more) / played;
    // The blocks that the whole bot has played count in both parts.
    let together = 2.0 * covariance(&network[..more.len()], &more) / all;
    let measured = |blocks: usize, [roi, first_rate, cash_rate]: Row, error: f64| Measured {
        tournaments: (blocks * tournaments) as u64,
        roi,
        margin95: Z95 * error.max(0.0).sqrt(),
        first_rate,
        cash_rate,
    };
    let both = std::array::from_fn(|part| alone[part] + gained[part]);
    Comparison {
        network_alone: measured(network.len(), alone, alone_error),
        difference: measured(more.len(), gained, more_error),
        whole_bot: measured(more.len(), both, alone_error + more_error + together),
    }
}

#[cfg(test)]
mod tests {
    use std::path::PathBuf;

    use poker_eval::CandidatePlan;
    use poker_policy::styles::SplitMix64;
    use poker_server::Rivers;

    use super::*;
    use crate::{execute_plan, freeze_onnx_candidate};

    const FIRST: u64 = WHOLE_BOT_SEED_BLOCKS[0];
    const MOST: u64 = WHOLE_BOT_SEED_BLOCKS[1];

    fn rows(random: &mut SplitMix64, count: usize) -> Vec<Row> {
        let mut unit = || f64::from(random.unit());
        (0..count).map(|_| [unit(), unit(), unit()]).collect()
    }

    #[test]
    fn the_margins_are_those_of_the_seed_blocks() {
        let mut random = SplitMix64(1);
        let (network, whole) = (rows(&mut random, 400), rows(&mut random, 400));
        let margin = |rows: &[Row]| {
            let average = mean(rows)[0];
            let sum: f64 = rows.iter().map(|row| (row[0] - average).powi(2)).sum();
            Z95 * (sum / (rows.len() * (rows.len() - 1)) as f64).sqrt()
        };
        let close = |one: f64, other: f64| assert!((one - other).abs() < 1e-12, "{one} {other}");

        // If it had played all of them, what its network did would not matter at all.
        let all = compare(&network, &whole, 42);
        for (part, expected) in [(all.network_alone, &network), (all.whole_bot, &whole)] {
            let [roi, first_rate, cash_rate] = mean(expected);
            assert_eq!(part.tournaments, 400 * 42);
            close(part.roi, roi);
            close(part.first_rate, first_rate);
            close(part.cash_rate, cash_rate);
            close(part.margin95, margin(expected));
        }

        let some = compare(&network, &whole[..100], 42);
        assert_eq!(some.network_alone, all.network_alone);
        assert_eq!(some.difference.tournaments, 100 * 42);
        close(
            some.difference.roi,
            mean(&whole[..100])[0] - mean(&network[..100])[0],
        );
        close(
            some.whole_bot.roi,
            some.network_alone.roi + some.difference.roi,
        );
        assert!(some.whole_bot.margin95 > all.whole_bot.margin95);
        // Somebody who always wins the same as the network adds nothing to its margin.
        let same = compare(&network, &network[..100], 42);
        assert_eq!((same.difference.roi, same.difference.margin95), (0.0, 0.0));
        close(same.whole_bot.margin95, same.network_alone.margin95);
    }

    /// How often the truth is inside the margin of the sum, with rivals as those of the
    /// protocol: what is won in a block depends on its cards, and the whole bot changes some of
    /// its tournaments.
    #[test]
    fn the_truth_is_inside_the_margin_as_often_as_it_says() {
        let mut random = SplitMix64(2);
        let mut inside = 0;
        for _ in 0..2_000 {
            let network: Vec<Row> = rows(&mut random, 400);
            let mut whole = network[..40].to_vec();
            for row in &mut whole {
                // It wins more in the blocks where the network wins little: 0.1 on average.
                row[0] += 0.4 * (0.5 - row[0]) + 0.2 * f64::from(random.unit());
            }
            let found = compare(&network, &whole, 42).whole_bot;
            inside += usize::from((found.roi - 0.6).abs() < found.margin95);
        }
        assert!((1_860..1_940).contains(&inside), "{inside}");
    }

    fn committed(blocks: u64) -> PrecommittedEvaluationPlan {
        let root = std::env::current_dir().unwrap();
        let path = |name: &str| root.join(name).to_string_lossy().into_owned();
        let backend = CandidateBackend::Onnx {
            model_path: path("bot.onnx"),
            model_sha256: "a".repeat(64),
            manifest_path: path("bot.manifest.json"),
            manifest_sha256: "b".repeat(64),
            artifact_status: "trained_candidate".to_owned(),
            trained: true,
            feature_version: "observation.v2".to_owned(),
            action_space_version: "discrete_bets.v2".to_owned(),
            network_alone: true,
        };
        let candidate = CandidatePlan {
            agent_id: "bot".to_owned(),
            backend,
        };
        let plan = BatchEvaluationPlan::with_seed_blocks("invented", candidate, blocks);
        PrecommittedEvaluationPlan::new(plan).unwrap()
    }

    /// Somebody who comes first so many times out of a hundred, and never second.
    fn first(job: &EvaluationJob, often: u64) -> Played {
        let mut random = SplitMix64(job.seed ^ job.ordinal);
        let wins = random.below(100) < often as usize;
        Played {
            place: if wins { 1 } else { 4 },
            prize: if wins { 390 } else { 0 },
            actions: 1,
            rivers: Rivers {
                worked_out: (job.ordinal % 2) as u32,
                again: 1,
                too_much: 2,
                ..Rivers::default()
            },
        }
    }

    /// An invented network that comes first so many times out of a hundred.
    fn network(committed: &PrecommittedEvaluationPlan, often: u64) -> NetworkAlone<'_> {
        let mut network = NetworkAlone {
            committed,
            seeds: committed.plan.common_seeds().unwrap(),
            samples: Vec::new(),
            fingerprint: "c".repeat(64),
            complete: true,
        };
        for ordinal in 0..committed.plan.total_tournaments().unwrap() {
            let job = expected_job(&committed.plan, &network.seeds, ordinal).unwrap();
            let played = first(&job, often);
            network.samples.push(EvaluationSample {
                sample_id: sample_id(&job),
                seed: job.seed,
                lineup_id: job.lineup_id,
                candidate_seat: job.candidate_seat,
                finish_position: played.place,
                payout: played.prize as f64,
                entry_fee: 100.0,
                cashed: played.prize > 0,
                paired_baselines: Vec::new(),
            });
        }
        network
    }

    fn options(directory: &Path, resume: bool, most: Option<u64>) -> RunOptions {
        RunOptions {
            output_dir: directory.to_path_buf(),
            resume,
            max_additional_jobs: most,
            ..RunOptions::default()
        }
    }

    #[test]
    fn more_blocks_are_played_once_and_only_if_the_first_ones_do_not_tell() {
        let committed = committed(MOST + 100);
        let workers = [CandidateRuntime::Baseline, CandidateRuntime::Baseline];
        // The network wins 1.73 entries. It takes 66.3 firsts out of a hundred to win 1.586.
        let network = network(&committed, 70);
        for (often, blocks, verdict) in [
            (70, FIRST, Verdict::Passes),
            (60, FIRST, Verdict::Fails),
            (66, MOST, Verdict::Undecided),
        ] {
            let directory = tempfile::tempdir().unwrap();
            let run = |resume, most| {
                let options = options(directory.path(), resume, most);
                follow(&network, &options, &workers, |job, _| Ok(first(job, often)))
            };
            // Stopping and going on changes nothing.
            assert_eq!(run(false, Some(100)).unwrap(), None);
            assert!(matches!(
                run(false, None),
                Err(RunnerError::ResumeRequired(_))
            ));
            let report = run(true, None).unwrap().unwrap();
            assert_eq!(run(true, None).unwrap(), Some(report.clone()));
            let total = &report.total;
            assert_eq!(
                (report.verdict, report.blocks),
                (verdict, blocks),
                "{total:?}"
            );
            assert_eq!(report.first_blocks.is_some(), blocks == MOST);
            assert_eq!(total.network_alone.tournaments, (MOST + 100) * 42);
            assert_eq!(total.whole_bot.tournaments, blocks * 42);
            assert_eq!(report.lineups.len(), 7);
            let each = report.lineups.values().map(|lineup| lineup.whole_bot.roi);
            assert!((each.sum::<f64>() / 7.0 - total.whole_bot.roi).abs() < 1e-9);
            // Half of the tournaments had a river.
            assert_eq!(report.tournaments_with_rivers, blocks * 21);
            let rivers = report.rivers;
            let counts = [
                rivers.worked_out,
                rivers.again,
                rivers.too_much,
                rivers.too_big,
            ];
            assert_eq!(
                counts.map(u64::from),
                [blocks * 21, blocks * 42, blocks * 84, 0]
            );

            let path = directory.path();
            let written = std::fs::read_to_string(path.join(WHOLE_BOT_REPORT_NAME)).unwrap();
            assert_eq!(
                written,
                serde_json::to_string_pretty(&report).unwrap() + "\n"
            );
            let read: WholeBotReport = serde_json::from_str(&written).unwrap();
            assert_eq!((read.verdict, read.rivers), (verdict, rivers));
            // Nobody adds tournaments to those that the rule asks for.
            let log = path.join(WHOLE_BOT_SAMPLE_LOG_NAME);
            let mut more = std::fs::read_to_string(&log).unwrap();
            assert_eq!(more.lines().count() as u64, blocks * 42);
            let next = WholeBotSample {
                sample_id: sample_id(&network.job(blocks * 42).unwrap()),
                finish_position: 1,
                payout: 390.0,
                rivers: PlayedRivers::default(),
            };
            more += &serde_json::to_string(&next).unwrap();
            std::fs::write(&log, more + "\n").unwrap();
            assert!(matches!(
                run(true, None),
                Err(RunnerError::SampleLogExceedsPlan)
            ));
        }
    }

    #[test]
    fn a_short_plan_says_nothing() {
        let committed = committed(3);
        let mut network = network(&committed, 70);
        network.complete = false;
        let directory = tempfile::tempdir().unwrap();
        let workers = [CandidateRuntime::Baseline];
        let options = options(directory.path(), false, None);
        let report = follow(&network, &options, &workers, |job, _| Ok(first(job, 100)));
        let report = report.unwrap().unwrap();
        assert_eq!((report.verdict, report.blocks), (Verdict::Experimental, 3));
        assert!(report.total.whole_bot.roi > REQUIRED_WHOLE_BOT_ROI);
    }

    /// The bot of the app, but its manifest says how to work out the rivers.
    fn bot_that_works_out_its_rivers(directory: &Path) -> (PathBuf, PathBuf) {
        let models = Path::new(env!("CARGO_MANIFEST_DIR")).join("../../models");
        let [model, manifest] =
            ["onnx", "manifest.json"].map(|end| format!("sng6_selfplay_v1.{end}"));
        std::fs::copy(models.join(&model), directory.join(&model)).unwrap();
        let text = std::fs::read(models.join(&manifest)).unwrap();
        let mut about: serde_json::Value = serde_json::from_slice(&text).unwrap();
        about["river_plan"] = serde_json::json!({
            "version": "river_plan.v1", "iterations": 5, "plays": [5, 9], "own_hands": 0.95,
            "known": 0.35, "any": 0.05, "least": 0.0, "exit": 0.0,
        });
        std::fs::write(directory.join(&manifest), about.to_string()).unwrap();
        (directory.join(model), directory.join(manifest))
    }

    #[test]
    fn the_whole_bot_plays_the_tournaments_of_its_network() {
        let directory = tempfile::tempdir().unwrap();
        let (model, manifest) = bot_that_works_out_its_rivers(directory.path());
        let plan = |blocks, alone| {
            let candidate = freeze_onnx_candidate(None, &model, &manifest, alone).unwrap();
            let mut plan = BatchEvaluationPlan::with_seed_blocks("rivers", candidate, blocks);
            plan.bootstrap.iterations = 100;
            PrecommittedEvaluationPlan::new(plan).unwrap()
        };
        let output = directory.path().join("runs");
        let options = |resume, most| RunOptions {
            threads: 4,
            ..options(&output, resume, most)
        };
        let alone = plan(2, true);
        let play = |most| execute_whole_bot(&alone, &alone.plan_sha256, &options(true, most));
        assert!(matches!(
            play(None),
            Err(RunnerError::NetworkAloneUnfinished(_))
        ));
        execute_plan(&alone, &alone.plan_sha256, &options(false, None)).unwrap();
        assert_eq!(play(Some(12)).unwrap(), None);

        let network = NetworkAlone::read(&alone, &output).unwrap();
        let log = output.join(WHOLE_BOT_SAMPLE_LOG_NAME);
        let whole = network.read_samples(&log).unwrap();
        assert_eq!(whole.len(), 12);
        let rivers = |sample: &&WholeBotSample| sample.rivers.worked_out > 0;
        assert!(whole.iter().any(|sample| rivers(&sample)));
        for sample in whole.iter().filter(|sample| !rivers(sample)) {
            let mut others = network.samples.iter();
            let other = others.find(|other| other.sample_id == sample.sample_id);
            let other = other.unwrap();
            let same = (other.finish_position, other.payout);
            assert_eq!((sample.finish_position, sample.payout), same);
        }
        // The tournaments of a seed block follow one another, each lineup after the other.
        assert_eq!(whole[5].sample_id, "random:00000000:05");
        assert_eq!(whole[6].sample_id, "nit:00000000:00");

        // With another plan, or with a report of something else, there is nothing to compare.
        let whole_bot = plan(2, false);
        let hash = &whole_bot.plan_sha256;
        let found = execute_whole_bot(&whole_bot, hash, &options(true, None));
        assert!(matches!(found, Err(RunnerError::NotTheNetworkAlone)));
        let path = output.join(REPORT_NAME);
        let text = std::fs::read_to_string(&path).unwrap();
        std::fs::write(&path, text.replace(&network.fingerprint, &"0".repeat(64))).unwrap();
        assert!(matches!(
            play(None),
            Err(RunnerError::ReportOfOtherSamples(_))
        ));
    }

    #[test]
    fn a_bot_without_a_plan_for_its_rivers_has_no_network_apart() {
        let models = Path::new(env!("CARGO_MANIFEST_DIR")).join("../../models");
        let [model, manifest] =
            ["onnx", "manifest.json"].map(|end| models.join(format!("sng6_selfplay_v1.{end}")));
        let found = freeze_onnx_candidate(None, &model, &manifest, true);
        assert!(matches!(found, Err(RunnerError::NoRiverPlan)));
    }
}
