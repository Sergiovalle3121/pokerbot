//! What `crates/poker-server/src/policy_agent.rs` does, line by line where it can, for a
//! computer without ONNX Runtime, files, threads or a clock of its own.
//!
//! Nothing is kept from one question to the next that could change an answer. Whoever asks
//! says all that has happened in the tournament, and the bot remembers it again.

use std::sync::Arc;

use poker_engine::{
    ActionBucket, ActionRecord, Card, CompletedBetting, Observation, PlayerAction, SeatState,
    Street,
};
use poker_policy::absent_rule::{takes_the_blinds, ABSENT_RULE_VERSION};
use poker_policy::features::{
    action_index, encode_with_strength, layout_sha256, legal_in, ACTION_COUNT,
    ACTION_SCHEMA_VERSION, FEATURE_COUNT, FEATURE_SCHEMA_VERSION, FOLD,
};
use poker_policy::icm::MAX_SEATS;
use poker_policy::memory::{SeatTally, TableMemory};
use poker_policy::reads::strong_in_front;
use poker_policy::river_rule::{forbids_fold, RIVER_RULE_VERSION};
use poker_policy::small_bet::{self, SMALL_BET_VERSION};
use poker_policy::strength::hand_strength;
use poker_policy::styles::SplitMix64;
use poker_river::manifest::{People, RiverPlan};
use poker_river::{Company, Help, Player, Why};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use sha2::{Digest, Sha256};

use crate::Network;

const MANIFEST_VERSION: &str = "agent_manifest.v2";
const RULESET_ID: &str = "sng6_regular_65_35_v1";

/// The same as `PolicyManifest` there.
#[derive(Debug, Clone, Deserialize)]
#[serde(deny_unknown_fields)]
struct Manifest {
    manifest_version: String,
    agent_id: String,
    description: String,
    artifact_status: String,
    model_format: String,
    model_file: String,
    model_sha256: String,
    feature_schema_version: String,
    action_schema_version: String,
    layout_sha256: String,
    feature_count: usize,
    ruleset_id: String,
    parameter_count: u64,
    minimum_probability: f32,
    #[serde(default)]
    river_rule: Option<String>,
    #[serde(default)]
    absent_rule: Option<String>,
    #[serde(default)]
    small_bet: Option<String>,
    #[serde(default)]
    river_plan: Option<RiverPlan>,
    training: Value,
    verification: Value,
}

impl Manifest {
    /// The first thing in it that is not for this program, if there is any.
    fn wrong(&self) -> Option<&'static str> {
        let flag = |section: &Value, name: &str| section.get(name).and_then(Value::as_bool);
        let known =
            |rule: &Option<String>, name: &str| rule.as_ref().is_none_or(|rule| rule == name);
        let checks = [
            (
                self.manifest_version == MANIFEST_VERSION,
                "manifest_version",
            ),
            (!self.agent_id.trim().is_empty(), "agent_id"),
            (!self.description.trim().is_empty(), "description"),
            (
                self.artifact_status == "trained_candidate",
                "artifact_status",
            ),
            (self.model_format == "onnx-fp32", "model_format"),
            (!self.model_file.is_empty(), "model_file"),
            (
                self.feature_schema_version == FEATURE_SCHEMA_VERSION,
                "feature_schema_version",
            ),
            (
                self.action_schema_version == ACTION_SCHEMA_VERSION,
                "action_schema_version",
            ),
            (self.layout_sha256 == layout_sha256(), "layout_sha256"),
            (self.feature_count == FEATURE_COUNT, "feature_count"),
            (self.ruleset_id == RULESET_ID, "ruleset_id"),
            (self.parameter_count > 0, "parameter_count"),
            (
                (0.0..0.1).contains(&self.minimum_probability),
                "minimum_probability",
            ),
            (known(&self.river_rule, RIVER_RULE_VERSION), "river_rule"),
            (known(&self.absent_rule, ABSENT_RULE_VERSION), "absent_rule"),
            (known(&self.small_bet, SMALL_BET_VERSION), "small_bet"),
            (
                self.river_plan.as_ref().is_none_or(RiverPlan::is_valid),
                "river_plan",
            ),
            (
                flag(&self.training, "trained") == Some(true),
                "training.trained",
            ),
            (
                flag(&self.verification, "parity_passed") == Some(true),
                "verification.parity_passed",
            ),
            (
                flag(&self.verification, "training_checkpoint_verified") == Some(true),
                "verification.training_checkpoint_verified",
            ),
        ];
        checks
            .into_iter()
            .find(|(right, _)| !right)
            .map(|(_, name)| name)
    }
}

/// What the bot sees, and all that has happened before.
#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub struct Question {
    pub observation: Observation,
    /// The hands that are over, from the first one of the tournament on.
    #[serde(default)]
    pub hands: Vec<Hand>,
    /// What there is to remember of each seat, for whoever counts it instead of keeping the
    /// hands: somebody who changes their seat takes it along.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub memory: Option<[SeatTally; MAX_SEATS]>,
    /// What it plays is drawn with this number. As text, because the numbers of JavaScript are
    /// not that long.
    pub seed: String,
    /// How long it may take to work out a river. After that the network plays it.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub river_ms: Option<f64>,
}

/// All that is public of a hand that is over. See [`CompletedBetting`].
#[derive(Clone, Debug, Deserialize, Serialize)]
pub struct Hand {
    pub hand_number: u64,
    pub small_blind_seat: usize,
    pub big_blind_seat: usize,
    pub small_blind: u64,
    pub big_blind: u64,
    /// Zero for whoever had already left.
    pub starting_stacks: Vec<u64>,
    pub actions: Vec<Action>,
}

/// Of what an [`ActionRecord`] says, what the bot remembers.
#[derive(Clone, Debug, Deserialize, Serialize)]
pub struct Action {
    pub street: Street,
    pub seat: usize,
    pub action: PlayerAction,
    pub paid: u64,
}

#[derive(Clone, Debug, PartialEq, Serialize)]
pub struct Answer {
    /// All that may be done, with how likely the bot is to do it.
    pub actions: Vec<Play>,
    /// Which of them it does.
    pub chosen: usize,
    pub used: Used,
    /// What became of the river, if it is one that the bot works out or tries to.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub river: Option<River>,
    pub milliseconds: f64,
}

#[derive(Clone, Debug, PartialEq, Serialize)]
pub struct Play {
    pub action: PlayerAction,
    pub bucket: ActionBucket,
    pub amount_to: Option<u64>,
    pub is_all_in: bool,
    pub probability: f32,
}

/// Who has decided.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum Used {
    Network,
    AbsentRule,
    SmallBet,
    RiverPlan,
}

#[derive(Clone, Debug, PartialEq, Serialize)]
pub struct River {
    /// `worked_out`, or why the network has played.
    pub result: &'static str,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub error: Option<String>,
    /// How strong the other one seems, from 0 to 1, if the plan reads it.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub strong: Option<f64>,
}

/// A bot that is ready to answer.
pub struct Bot {
    manifest: Manifest,
    network: Network,
    company: Option<Arc<Company>>,
    /// The last rivers that it has worked out, to go on with them.
    rivers: Vec<(Known, Player)>,
    /// Milliseconds since any moment.
    clock: fn() -> f64,
}

/// So many of the players at a table may be this bot in the middle of a river.
const RIVERS_KEPT: usize = 2;

/// All that a river depends on besides what [`Player`] looks at.
#[derive(PartialEq)]
struct Known {
    memory: TableMemory,
    seat: usize,
    cards: [Card; 2],
    places: [usize; 3],
    blinds: [u64; 2],
    stacks: Vec<u64>,
    payouts: Vec<u64>,
    time: Option<f64>,
}

impl Bot {
    /// `people` is the file that the plan of the manifest names, if it names one.
    pub fn read(
        network: &[u8],
        manifest: &[u8],
        people: Option<&[u8]>,
        clock: fn() -> f64,
    ) -> Result<Self, String> {
        let manifest: Manifest = serde_json::from_slice(manifest)
            .map_err(|error| format!("the manifest cannot be read: {error}"))?;
        if let Some(name) = manifest.wrong() {
            return Err(format!("the manifest is not for this program: {name}"));
        }
        if sha256(network) != manifest.model_sha256 {
            return Err("the network is not the one of the manifest".to_owned());
        }
        let copies = manifest
            .river_plan
            .as_ref()
            .and_then(|plan| plan.copies.as_ref());
        let company = match (copies, people) {
            (None, None) => None,
            (Some(copies), Some(file)) => {
                if sha256(file) != copies.people_sha256 {
                    return Err("those people are not the ones of the manifest".to_owned());
                }
                let people: People = serde_json::from_slice(file)
                    .map_err(|error| format!("the people cannot be read: {error}"))?;
                let company = people.company(copies.nearest);
                Some(Arc::new(
                    company.ok_or("this program does not know those people")?,
                ))
            }
            (Some(copies), None) => return Err(format!("{} is missing", copies.people_file)),
            (None, Some(_)) => return Err("the plan of the manifest copies nobody".to_owned()),
        };
        Ok(Self {
            network: Network::read(network)?,
            manifest,
            company,
            rivers: Vec::new(),
            clock,
        })
    }

    pub fn agent_id(&self) -> &str {
        &self.manifest.agent_id
    }

    pub fn model_sha256(&self) -> &str {
        &self.manifest.model_sha256
    }

    /// How it plays the last round, if it is not with its network.
    pub fn river_plan(&self) -> Option<&str> {
        self.manifest
            .river_plan
            .as_ref()
            .map(|plan| plan.version.as_str())
    }

    pub fn answer(&mut self, question: &Question) -> Result<Answer, String> {
        let started = (self.clock)();
        let seen = &question.observation;
        let seed = question.seed.parse();
        let seed: u64 = seed.map_err(|_| "the seed is not a whole number".to_owned())?;
        if seen.players.len() > MAX_SEATS || seen.acting_seat >= seen.players.len() {
            return Err("nobody sits there".to_owned());
        }
        let memory = match question.memory {
            None => remember(&question.hands)?,
            Some(seats) if question.hands.is_empty() => TableMemory::counted(seats),
            Some(_) => return Err("either the hands or the memory".to_owned()),
        };
        let mut river = None;
        let (chances, used) = self.chances(question, &memory, started, &mut river)?;
        let selected = draw(&chances, SplitMix64(seed).unit());
        let share = |action| action_index(action).map_or(0.0, |index| chances[index]);
        let actions = seen.legal_actions.iter();
        let actions: Vec<Play> = actions
            .map(|legal| Play {
                action: legal.action,
                bucket: legal.bucket,
                amount_to: legal.amount_to,
                is_all_in: legal.is_all_in,
                probability: share(legal),
            })
            .collect();
        let mut legal = seen.legal_actions.iter();
        let chosen = legal.position(|legal| action_index(legal) == Some(selected));
        Ok(Answer {
            actions,
            chosen: chosen.ok_or("the actions of the observation are not its actions")?,
            used,
            river,
            milliseconds: (self.clock)() - started,
        })
    }

    fn chances(
        &mut self,
        question: &Question,
        memory: &TableMemory,
        started: f64,
        river: &mut Option<River>,
    ) -> Result<([f32; ACTION_COUNT], Used), String> {
        let seen = &question.observation;
        if self.manifest.absent_rule.is_some() {
            if let Some(raise) = takes_the_blinds(seen, memory) {
                let mut only = [0.0; ACTION_COUNT];
                only[raise] = 1.0;
                return Ok((only, Used::AbsentRule));
            }
        }
        let punished = memory.seat(seen.acting_seat).punished;
        if self.manifest.river_plan.is_some() && seen.street == Street::River {
            let mut player = self.player(question, memory);
            let mut help = Backing {
                manifest: &self.manifest,
                network: &self.network,
                punished,
                until: question.river_ms.map(|most| started + most),
                clock: self.clock,
            };
            let played = player.1.play(seen, memory, &mut help);
            self.rivers.push(player);
            let result = match &played {
                Ok(_) => "worked_out",
                Err(Why::NotADuel) => "not_between_two",
                Err(Why::TooBig) => "too_big",
                Err(Why::NoTime) => "no_time",
                Err(Why::TooMuch) => "too_much",
                Err(Why::Weak) => "weak",
                Err(Why::Failed(_)) => "failed",
            };
            let error = match &played {
                Err(Why::Failed(error)) => Some(error.clone()),
                _ => None,
            };
            let strong = self.strong(seen, memory).filter(|_| played.is_ok());
            *river = Some(River {
                result,
                error,
                strong,
            });
            if let Ok(chances) = played {
                return Ok((chances, Used::RiverPlan));
            }
        }
        let strength = hand_strength(seen.hero_hole_cards, &seen.board);
        let strength = strength.ok_or("the visible cards are not valid")?;
        let mut features = [0u8; FEATURE_COUNT];
        encode_with_strength(seen, memory, &strength, &mut features)
            .map_err(|error| error.to_string())?;
        let mut small = false;
        let chances = known(
            &self.manifest,
            &self.network,
            &features,
            punished,
            &mut small,
        )?;
        let used = if small { Used::SmallBet } else { Used::Network };
        Ok((chances[..].try_into().expect("there is one decision"), used))
    }

    /// Whoever is already in this river, or somebody new.
    fn player(&mut self, question: &Question, memory: &TableMemory) -> (Known, Player) {
        let seen = &question.observation;
        let stacks = seen.players.iter();
        let known = Known {
            memory: memory.clone(),
            seat: seen.acting_seat,
            cards: seen.hero_hole_cards,
            places: [seen.button, seen.small_blind_seat, seen.big_blind_seat],
            blinds: [seen.small_blind, seen.big_blind],
            stacks: stacks
                .map(|player| player.stack + player.total_contribution)
                .collect(),
            payouts: seen.payouts.clone(),
            time: question.river_ms,
        };
        if let Some(place) = self.rivers.iter().position(|(other, _)| *other == known) {
            return self.rivers.remove(place);
        }
        // Each of them takes a lot of room.
        let more = (self.rivers.len() + 1).saturating_sub(RIVERS_KEPT);
        self.rivers.drain(..more);
        let plan = self
            .manifest
            .river_plan
            .as_ref()
            .expect("there is one here");
        (known, plan.player(self.company.as_ref()))
    }

    /// How strong the only one that is left besides this bot seems, if its plan looks at that.
    fn strong(&self, seen: &Observation, memory: &TableMemory) -> Option<f64> {
        self.manifest.river_plan.as_ref()?.reads.as_ref()?;
        let mut others = seen.players.iter().filter(|player| {
            let there = matches!(player.state, SeatState::InHand | SeatState::AllIn);
            there && player.seat != seen.acting_seat
        });
        others
            .next()
            .map(|other| strong_in_front(&memory.seen(other.seat)))
    }
}

/// What the bot remembers after these hands.
pub fn remember(hands: &[Hand]) -> Result<TableMemory, String> {
    let mut memory = TableMemory::new();
    for hand in hands {
        let seats = hand.starting_stacks.len();
        let blinds = [hand.small_blind_seat, hand.big_blind_seat];
        let mut there = hand.actions.iter().map(|past| past.seat).chain(blinds);
        if seats > MAX_SEATS || there.any(|seat| seat >= seats) {
            return Err(format!("nobody sits there in hand {}", hand.hand_number));
        }
        memory.record(&hand.betting(&hand.records()));
    }
    Ok(memory)
}

impl Hand {
    /// The same for the engine, with nothing in what it does not say.
    pub fn betting<'a>(&self, records: &'a [ActionRecord]) -> CompletedBetting<'a> {
        CompletedBetting {
            hand_number: self.hand_number,
            small_blind_seat: self.small_blind_seat,
            big_blind_seat: self.big_blind_seat,
            small_blind: self.small_blind,
            big_blind: self.big_blind,
            starting_stacks: self.starting_stacks.clone(),
            actions: records,
        }
    }

    pub fn records(&self) -> Vec<ActionRecord> {
        let actions = self.actions.iter().map(|past| ActionRecord {
            sequence: 0,
            street: past.street,
            seat: past.seat,
            action: past.action,
            paid: past.paid,
            bet_to: 0,
            pot_after: 0,
            full_raise: false,
            decision_model_hash: None,
            decision_latency_micros: None,
        });
        actions.collect()
    }
}

/// What the network does in each of these decisions, with the rules of the manifest. `small`
/// says if the small bet has changed the last one.
fn known(
    manifest: &Manifest,
    network: &Network,
    features: &[u8],
    punished: u16,
    small: &mut bool,
) -> Result<Vec<f32>, String> {
    let logits = network.infer(features);
    let rows = features.chunks_exact(FEATURE_COUNT);
    let mut chances = Vec::with_capacity(logits.len());
    let bets = manifest.small_bet.is_some() && !small_bet::is_over(punished);
    for (row, logits) in rows.zip(logits.chunks_exact(ACTION_COUNT)) {
        let row: &[u8; FEATURE_COUNT] = row.try_into().expect("a row has this length");
        let logits = logits.try_into().expect("a row has this length");
        let mut legal = legal_in(row);
        // Before the rare actions go: after them, the fold can be all that is left.
        if manifest.river_rule.is_some() && forbids_fold(row) {
            legal[FOLD] = false;
        }
        let known = action_probabilities(logits, &legal, manifest.minimum_probability);
        let mut known = known.ok_or("the network returned an invalid distribution")?;
        let before = known;
        if bets && small_bet::is_worth_it(row) {
            small_bet::bets(&mut known);
        }
        *small = known != before;
        chances.extend(known);
    }
    Ok(chances)
}

/// Probabilities of the legal actions, without the ones the network considers noise. The
/// likeliest action always survives.
fn action_probabilities(
    logits: &[f32; ACTION_COUNT],
    legal: &[bool; ACTION_COUNT],
    minimum: f32,
) -> Option<[f32; ACTION_COUNT]> {
    let best = (0..ACTION_COUNT)
        .filter(|index| legal[*index])
        .map(|index| logits[index])
        .fold(f32::NEG_INFINITY, f32::max);
    if !best.is_finite() {
        return None;
    }
    let mut weights = [0.0f32; ACTION_COUNT];
    for index in (0..ACTION_COUNT).filter(|index| legal[*index]) {
        // With the one of the system each computer would have its own last digit.
        weights[index] = libm::expf(logits[index] - best);
        if weights[index].is_nan() {
            return None;
        }
    }
    normalise(&mut weights);
    for weight in &mut weights {
        if *weight < minimum {
            *weight = 0.0;
        }
    }
    normalise(&mut weights);
    Some(weights)
}

fn normalise(weights: &mut [f32; ACTION_COUNT]) {
    let total: f32 = weights.iter().sum();
    for weight in weights {
        *weight /= total;
    }
}

/// The action that `left`, from 0 to 1, falls on.
fn draw(chances: &[f32; ACTION_COUNT], mut left: f32) -> usize {
    let mut last = 0;
    for (index, chance) in chances.iter().enumerate() {
        if *chance > 0.0 {
            last = index;
            if left < *chance {
                return index;
            }
            left -= chance;
        }
    }
    last
}

/// What the bot has at hand to work out a river.
struct Backing<'a> {
    manifest: &'a Manifest,
    network: &'a Network,
    punished: u16,
    until: Option<f64>,
    clock: fn() -> f64,
}

impl Help for Backing<'_> {
    fn answer(&mut self, features: &[u8]) -> Result<Vec<f32>, String> {
        known(
            self.manifest,
            self.network,
            features,
            self.punished,
            &mut false,
        )
    }

    fn blind(&self, seen: &Observation, memory: &TableMemory) -> bool {
        self.manifest.absent_rule.is_some() && takes_the_blinds(seen, memory).is_some()
    }

    fn goes_on(&mut self) -> bool {
        self.until.is_none_or(|until| (self.clock)() < until)
    }
}

fn sha256(bytes: &[u8]) -> String {
    format!("{:x}", Sha256::digest(bytes))
}
