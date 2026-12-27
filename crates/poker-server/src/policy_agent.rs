//! Serves the feed-forward policy trained by self-play (`observation.v2`).
//!
//! The network keeps no state between decisions. All it knows is the encoded
//! observation, which includes what the table has seen each opponent do, so two
//! agents that watched the same game always play the same distribution.

use std::collections::BTreeMap;
use std::path::Path;
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use ort::session::Session;
use ort::value::Tensor;
use poker_engine::{
    ActionProbability, BaselineBot, BaselineStyle, Bot, Card, CompletedBetting, Decision,
    Observation, SCHEMA_VERSION,
};
use poker_eval::AgentManifest as StorageAgentManifest;
use poker_policy::absent_rule::{takes_the_blinds, ABSENT_RULE_VERSION};
use poker_policy::features::{
    action_index, encode_with_strength, layout_sha256, legal_in, ACTION_COUNT,
    ACTION_SCHEMA_VERSION, FEATURE_COUNT, FEATURE_SCHEMA_VERSION, FOLD,
};
use poker_policy::memory::TableMemory;
use poker_policy::river_rule::{forbids_fold, RIVER_RULE_VERSION};
use poker_policy::small_bet::{self, SMALL_BET_VERSION};
use poker_policy::strength::{every_strength, hand_strength, Strength, StrengthTable};
use poker_policy::styles::SplitMix64;
use poker_river::manifest::{Copies, People, RiverPlan};
use poker_river::{Company, Help, Player, Rivers, Why};
use serde::Deserialize;
use serde_json::{json, Value};
use sha2::{Digest, Sha256};

use crate::model_evaluation::{ModelEvaluation, StrengthLabel};
use crate::model_status::{ModelView, OnnxAgentError, OnnxModelStatus};

const MANIFEST_VERSION: &str = "agent_manifest.v2";
const RULESET_ID: &str = "sng6_regular_65_35_v1";

#[derive(Debug, Clone, Deserialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct PolicyManifest {
    pub manifest_version: String,
    pub agent_id: String,
    pub description: String,
    pub artifact_status: String,
    pub model_format: String,
    pub model_file: String,
    pub model_sha256: String,
    pub feature_schema_version: String,
    pub action_schema_version: String,
    /// See [`poker_policy::features::layout_sha256`]. It ties a network to the
    /// exact meaning of its inputs, not just their number.
    pub layout_sha256: String,
    pub feature_count: usize,
    pub ruleset_id: String,
    pub parameter_count: u64,
    /// Actions the network rates below this share are never played.
    pub minimum_probability: f32,
    /// The network plays with the rule of [`poker_policy::river_rule`]. Without it, alone.
    #[serde(default)]
    pub river_rule: Option<String>,
    /// The same with that of [`poker_policy::absent_rule`].
    #[serde(default)]
    pub absent_rule: Option<String>,
    /// And with that of [`poker_policy::small_bet`].
    #[serde(default)]
    pub small_bet: Option<String>,
    /// The rivers between two players are worked out like this, and the network does not play
    /// them. Without it, it does.
    #[serde(default)]
    pub river_plan: Option<RiverPlan>,
    pub training: Value,
    pub verification: Value,
}

impl PolicyManifest {
    fn validate(&self, model_path: &Path) -> Result<(), OnnxAgentError> {
        let flag = |section: &Value, name: &str| section.get(name).and_then(Value::as_bool);
        let model_file = model_path.file_name().and_then(|name| name.to_str());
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
            (model_file == Some(self.model_file.as_str()), "model_file"),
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
            // With ten actions the most likely one always has at least 0.1.
            (
                (0.0..0.1).contains(&self.minimum_probability),
                "minimum_probability",
            ),
            (
                matches!(self.river_rule.as_deref(), None | Some(RIVER_RULE_VERSION)),
                "river_rule",
            ),
            (
                matches!(
                    self.absent_rule.as_deref(),
                    None | Some(ABSENT_RULE_VERSION)
                ),
                "absent_rule",
            ),
            (
                matches!(self.small_bet.as_deref(), None | Some(SMALL_BET_VERSION)),
                "small_bet",
            ),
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
        match checks.into_iter().find(|(passed, _)| !passed) {
            Some((_, field)) => Err(OnnxAgentError::InvalidManifest(field)),
            None => Ok(()),
        }
    }
}

/// A verified model, ready to create independent agents.
#[derive(Clone)]
pub struct ModelFactory {
    model: Arc<[u8]>,
    session: Arc<Mutex<Session>>,
    manifest: Arc<PolicyManifest>,
    manifest_sha256: String,
    evaluation: Option<Arc<ModelEvaluation>>,
    strength: Option<Arc<StrengthTable>>,
    /// The people that it copies on the river, if the manifest asks for that.
    company: Option<Arc<Company>>,
    river_time: Option<Duration>,
}

impl ModelFactory {
    pub fn load(model_path: &Path, manifest_path: &Path) -> Result<Self, OnnxAgentError> {
        #[derive(Deserialize)]
        struct Version {
            manifest_version: String,
        }
        let manifest_bytes = std::fs::read(manifest_path)?;
        // Before the rest, because a manifest of another version has other fields.
        let version: Version = serde_json::from_slice(&manifest_bytes)?;
        if version.manifest_version != MANIFEST_VERSION {
            return Err(OnnxAgentError::InvalidManifest("manifest_version"));
        }
        let manifest: PolicyManifest = serde_json::from_slice(&manifest_bytes)?;
        manifest.validate(model_path)?;
        // The bytes that were hashed are the ones that get loaded.
        let model: Arc<[u8]> = std::fs::read(model_path)?.into();
        if sha256(&model) != manifest.model_sha256 {
            return Err(OnnxAgentError::ModelHashMismatch);
        }
        let mut session = open_session(&model)?;
        infer(&mut session, &[0; 2 * FEATURE_COUNT]).map_err(OnnxAgentError::Backend)?;
        let copies = manifest.river_plan.as_ref();
        let copies = copies.and_then(|plan| plan.copies.as_ref());
        let company = copies.map(|copies| company(copies, model_path));
        let manifest_sha256 = sha256(&manifest_bytes);
        let evaluation = ModelEvaluation::beside(
            model_path,
            &manifest.model_sha256,
            &manifest_sha256,
            manifest.river_plan.is_some(),
        );
        Ok(Self {
            model,
            session: Arc::new(Mutex::new(session)),
            manifest: Arc::new(manifest),
            manifest_sha256,
            evaluation: evaluation.map(Arc::new),
            strength: None,
            company: company.transpose()?.map(Arc::new),
            river_time: None,
        })
    }

    /// Looks hand strength up instead of computing it, which makes no
    /// difference to the features and saves milliseconds on every flop.
    pub fn with_strength_table(mut self, table: Arc<StrengthTable>) -> Self {
        self.strength = Some(table);
        self
    }

    /// Whether its agents work out their rivers.
    pub fn works_out_rivers(&self) -> bool {
        self.manifest.river_plan.is_some()
    }

    /// The same model, but its network plays all the rivers. It is still the same one for
    /// everybody else, because its files are.
    pub fn network_alone(mut self) -> Self {
        Arc::make_mut(&mut self.manifest).river_plan = None;
        self
    }

    /// For an app where somebody waits: if a river takes longer than this to be worked out, the
    /// network plays it. What is played depends on the computer then, so nobody should measure
    /// anything like this.
    pub fn with_river_time(mut self, limit: Duration) -> Self {
        self.river_time = Some(limit);
        self
    }

    /// Same model with its own runtime session, so threads do not wait for one
    /// another.
    pub fn for_worker(&self) -> Result<Self, OnnxAgentError> {
        Ok(Self {
            session: Arc::new(Mutex::new(open_session(&self.model)?)),
            ..self.clone()
        })
    }

    pub fn create_agent(&self, seed: u64, fallback_style: BaselineStyle) -> ModelAgent {
        ModelAgent {
            factory: self.clone(),
            memory: TableMemory::new(),
            random: SplitMix64(seed),
            river: (self.manifest.river_plan.as_ref())
                .map(|plan| plan.player(self.company.as_ref())),
            known_strength: None,
            fallback: BaselineBot::new(fallback_style, seed ^ 0xa076_1d64_78bd_642f),
        }
    }

    pub fn status(&self) -> OnnxModelStatus {
        OnnxModelStatus {
            available: true,
            backend: "onnxruntime-cpu",
            agent_id: Some(self.manifest.agent_id.clone()),
            model_sha256: Some(self.manifest.model_sha256.clone()),
            manifest_sha256: Some(self.manifest_sha256.clone()),
            artifact_status: Some(self.manifest.artifact_status.clone()),
            trained: true,
            strength_label: match &self.evaluation {
                Some(evaluation) if evaluation.strength_label == StrengthLabel::Strong => "strong",
                _ => "experimental",
            },
            feature_schema_version: FEATURE_SCHEMA_VERSION,
            action_schema_version: ACTION_SCHEMA_VERSION,
            error: None,
        }
    }

    /// Identity under which decisions are stored. The database keeps every
    /// agent forever, so a retrained model that keeps its name needs a new id.
    pub(crate) fn storage_manifest(&self) -> StorageAgentManifest {
        let manifest = &self.manifest;
        StorageAgentManifest {
            schema_version: poker_eval::AGENT_MANIFEST_SCHEMA_VERSION,
            agent_id: format!("{}@{}", manifest.agent_id, &self.manifest_sha256[..12]),
            display_name: manifest.agent_id.clone(),
            model_hash: manifest.model_sha256.clone(),
            model_format: manifest.model_format.clone(),
            feature_version: manifest.feature_schema_version.clone(),
            action_space_version: manifest.action_schema_version.clone(),
            training_run_id: None,
            metadata: BTreeMap::from([
                (
                    "canonicalManifestSha256".to_owned(),
                    json!(self.manifest_sha256),
                ),
                ("artifactStatus".to_owned(), json!(manifest.artifact_status)),
                ("trained".to_owned(), json!(true)),
            ]),
        }
    }

    /// What the network does in each of these decisions, with the rule of the river and the
    /// small bet if it has them. `punished` is how many times that bet has been raised.
    fn chances(&self, features: &[u8], punished: u16) -> Result<Vec<f32>, String> {
        let logits = {
            let mut session = self
                .session
                .lock()
                .map_err(|_| "the model session is unusable".to_owned())?;
            infer(&mut session, features)?
        };
        let rows = features.chunks_exact(FEATURE_COUNT);
        let mut chances = Vec::with_capacity(logits.len());
        for (row, logits) in rows.zip(logits.chunks_exact(ACTION_COUNT)) {
            let row: &[u8; FEATURE_COUNT] = row.try_into().expect("a row has this length");
            let logits = logits.try_into().expect("a row has this length");
            let mut legal = legal_in(row);
            // Before the rare actions go: after them, the fold can be all that is left.
            if self.manifest.river_rule.is_some() && forbids_fold(row) {
                legal[FOLD] = false;
            }
            let known = action_probabilities(logits, &legal, self.manifest.minimum_probability);
            let mut known =
                known.ok_or_else(|| "the model returned an invalid distribution".to_owned())?;
            let small = self.manifest.small_bet.is_some() && !small_bet::is_over(punished);
            if small && small_bet::is_worth_it(row) {
                small_bet::bets(&mut known);
            }
            chances.extend(known);
        }
        Ok(chances)
    }

    pub(crate) fn manifest_hash(&self) -> &str {
        &self.manifest_sha256
    }

    pub(crate) fn view(&self) -> ModelView {
        ModelView {
            status: self.status(),
            description: Some(self.manifest.description.clone()),
            training: Some(self.manifest.training.clone()),
            evaluation: self.evaluation.as_deref().cloned(),
        }
    }
}

/// The people of a plan, from the file that goes with the model.
fn company(copies: &Copies, model_path: &Path) -> Result<Company, OnnxAgentError> {
    let bytes = std::fs::read(model_path.with_file_name(&copies.people_file))?;
    if sha256(&bytes) != copies.people_sha256 {
        return Err(OnnxAgentError::InvalidManifest("people_sha256"));
    }
    let people: People = serde_json::from_slice(&bytes)?;
    let company = people.company(copies.nearest);
    company.ok_or(OnnxAgentError::InvalidManifest("people_file"))
}

fn open_session(model: &[u8]) -> Result<Session, OnnxAgentError> {
    // One decision is a fraction of a millisecond on one thread; waking more
    // would cost longer than the arithmetic they save.
    let build = || -> Result<Session, String> {
        Session::builder()
            .map_err(|error| error.to_string())?
            .with_intra_threads(1)
            .map_err(|error| error.to_string())?
            .with_inter_threads(1)
            .map_err(|error| error.to_string())?
            .commit_from_memory(model)
            .map_err(|error| error.to_string())
    };
    build().map_err(OnnxAgentError::Backend)
}

/// The logits of all the actions in each of these decisions.
fn infer(session: &mut Session, features: &[u8]) -> Result<Vec<f32>, String> {
    let rows = features.len() / FEATURE_COUNT;
    let run = |session: &mut Session| -> Result<Vec<f32>, ort::Error> {
        let input = Tensor::from_array(([rows, FEATURE_COUNT], features.to_vec()))?;
        let outputs = session.run(ort::inputs! { "features" => input })?;
        let (_, logits) = outputs["logits"].try_extract_tensor::<f32>()?;
        match logits.len() == rows * ACTION_COUNT {
            true => Ok(logits.to_vec()),
            false => Err(ort::Error::new("logits have an unexpected shape")),
        }
    };
    run(session).map_err(|error| error.to_string())
}

fn sha256(bytes: &[u8]) -> String {
    format!("{:x}", Sha256::digest(bytes))
}

/// Probabilities of the legal actions, without the ones the network considers
/// noise. The likeliest action always survives.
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
        weights[index] = (logits[index] - best).exp();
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

/// What an agent has at hand to work out a river.
struct Backing<'a> {
    factory: &'a ModelFactory,
    /// See [`ModelFactory::chances`]. It is of the hands before this one.
    punished: u16,
    until: Option<Instant>,
}

impl Help for Backing<'_> {
    fn answer(&mut self, features: &[u8]) -> Result<Vec<f32>, String> {
        self.factory.chances(features, self.punished)
    }

    fn blind(&self, seen: &Observation, memory: &TableMemory) -> bool {
        self.factory.manifest.absent_rule.is_some() && takes_the_blinds(seen, memory).is_some()
    }

    fn goes_on(&mut self) -> bool {
        self.until.is_none_or(|until| Instant::now() < until)
    }

    fn strengths(&self, board: &[Card]) -> Vec<Strength> {
        match &self.factory.strength {
            Some(table) => table.every_strength(board),
            None => every_strength(board),
        }
    }
}

/// One seat's player. Agents share the model and nothing else.
pub struct ModelAgent {
    factory: ModelFactory,
    memory: TableMemory,
    random: SplitMix64,
    /// If the manifest has a plan for the river.
    river: Option<Player>,
    /// Strength of the current cards, kept for the rest of the street.
    known_strength: Option<(u64, usize, Strength)>,
    fallback: BaselineBot,
}

impl ModelAgent {
    /// What has become of the rivers of this agent, if it works them out.
    pub fn rivers(&self) -> Option<Rivers> {
        self.river.as_ref().map(Player::rivers)
    }

    fn strength(&mut self, observation: &Observation) -> Option<Strength> {
        let key = (observation.hand_number, observation.board.len());
        if let Some((hand, cards, strength)) = self.known_strength {
            if (hand, cards) == key {
                return Some(strength);
            }
        }
        let hole = observation.hero_hole_cards;
        let board = &observation.board;
        let strength = match &self.factory.strength {
            Some(table) => table.hand_strength(hole, board),
            None => hand_strength(hole, board),
        }?;
        self.known_strength = Some((key.0, key.1, strength));
        Some(strength)
    }

    fn distribution(&mut self, observation: &Observation) -> Result<[f32; ACTION_COUNT], String> {
        if self.factory.manifest.absent_rule.is_some() {
            if let Some(raise) = takes_the_blinds(observation, &self.memory) {
                let mut only = [0.0; ACTION_COUNT];
                only[raise] = 1.0;
                return Ok(only);
            }
        }
        let punished = self.memory.seat(observation.acting_seat).punished;
        if let Some(river) = &mut self.river {
            let mut help = Backing {
                factory: &self.factory,
                punished,
                until: self.factory.river_time.map(|time| Instant::now() + time),
            };
            match river.play(observation, &self.memory, &mut help) {
                Ok(chances) => return Ok(chances),
                Err(Why::Failed(error)) => {
                    tracing::error!(%error, "a river could not be worked out");
                }
                Err(Why::NoTime) => tracing::warn!("a river took too long to be worked out"),
                Err(_) => {}
            }
        }
        let strength = self
            .strength(observation)
            .ok_or_else(|| "the visible cards are not valid".to_owned())?;
        let mut features = [0u8; FEATURE_COUNT];
        encode_with_strength(observation, &self.memory, &strength, &mut features)
            .map_err(|error| error.to_string())?;
        let chances = self.factory.chances(&features, punished)?;
        Ok(chances[..].try_into().expect("there is one decision"))
    }

    fn sample(&mut self, probabilities: &[f32; ACTION_COUNT]) -> usize {
        let mut left = self.random.unit();
        let mut last = 0;
        for (index, probability) in probabilities.iter().enumerate() {
            if *probability > 0.0 {
                last = index;
                if left < *probability {
                    return index;
                }
                left -= probability;
            }
        }
        last
    }
}

impl Bot for ModelAgent {
    fn decide(&mut self, observation: &Observation) -> Decision {
        let started = Instant::now();
        let probabilities = match self.distribution(observation) {
            Ok(probabilities) => probabilities,
            Err(error) => {
                // The game goes on, and the substitute's own identity in the
                // decision lets every caller see that the model did not play.
                tracing::error!(%error, "the trained policy could not decide");
                let mut decision = self.fallback.decide(observation);
                decision.latency_micros = elapsed_micros(started);
                return decision;
            }
        };
        let selected = self.sample(&probabilities);
        let share = |legal| action_index(legal).map_or(0.0, |index| probabilities[index]);
        let options = &observation.legal_actions;
        let legal = options
            .iter()
            .find(|legal| action_index(legal) == Some(selected))
            .expect("only legal actions have a probability");
        Decision {
            schema_version: SCHEMA_VERSION,
            action: legal.action,
            bucket: legal.bucket,
            probabilities: options
                .iter()
                .filter(|legal| share(legal) > 0.0)
                .map(|legal| ActionProbability {
                    bucket: legal.bucket,
                    probability: share(legal),
                })
                .collect(),
            latency_micros: elapsed_micros(started),
            model_hash: self.factory.manifest.model_sha256.clone(),
        }
    }

    fn hand_completed(&mut self, betting: &CompletedBetting<'_>) {
        self.memory.record(betting);
        if let Some(river) = &mut self.river {
            river.hand_completed();
        }
    }
}

/// The engine rejects decisions that report two seconds or more.
fn elapsed_micros(started: Instant) -> u64 {
    u64::try_from(started.elapsed().as_micros())
        .unwrap_or(u64::MAX)
        .min(1_999_999)
}

#[cfg(test)]
mod tests {
    use std::sync::atomic::{AtomicUsize, Ordering::Relaxed};

    use poker_engine::{
        baseline_model_hash, ActionBucket, ActionRecord, PlayerAction, SeatState, Street,
        Tournament, TournamentConfig, TournamentStatus,
    };
    use poker_policy::features::action_at;

    use super::*;

    fn models() -> std::path::PathBuf {
        Path::new(env!("CARGO_MANIFEST_DIR")).join("../../models")
    }

    fn factory() -> ModelFactory {
        ModelFactory::load(
            &models().join("sng6_selfplay_v1.onnx"),
            &models().join("sng6_selfplay_v1.manifest.json"),
        )
        .unwrap()
    }

    /// The same network without anything that its manifest may ask for: what the rules are
    /// compared with has to stay the same when the bot of the app begins to use them.
    fn network_alone() -> ModelFactory {
        let mut factory = factory();
        let manifest = Arc::make_mut(&mut factory.manifest);
        manifest.river_rule = None;
        manifest.absent_rule = None;
        manifest.river_plan = None;
        factory
    }

    /// Plays `hands` hands with six agents and returns every decision, and what has become of
    /// the rivers of each of them.
    fn play(factory: &ModelFactory, hands: u64) -> (Vec<Decision>, Vec<Rivers>) {
        let names = (0..6).map(|seat| format!("P{seat}")).collect();
        let mut game = Tournament::new(TournamentConfig::default(), names, 9).unwrap();
        let mut agents: Vec<ModelAgent> = (0..6)
            .map(|seat| factory.create_agent(100 + seat, BaselineStyle::Tag))
            .collect();
        let mut decisions = Vec::new();
        while game.status != TournamentStatus::Complete && game.completed_hands < hands {
            if game.status != TournamentStatus::HandInProgress {
                game.start_next_hand().unwrap();
            }
            if let Some(seat) = game.current_actor() {
                let mut decision = agents[seat].decide(&game.observation(seat).unwrap());
                game.apply_decision(seat, &decision).unwrap();
                decision.latency_micros = 0;
                decisions.push(decision);
            }
            if let Some(betting) = game.completed_betting() {
                for agent in &mut agents {
                    agent.hand_completed(&betting);
                }
            }
        }
        let rivers = agents
            .iter()
            .map(|agent| agent.rivers().unwrap_or_default());
        (decisions, rivers.collect())
    }

    #[test]
    fn six_agents_play_legally_and_reproducibly() {
        let factory = factory();
        let (first, _) = play(&factory, 60);
        assert!(first.len() > 100);
        let hash = &factory.manifest.model_sha256;
        assert!(first.iter().all(|decision| decision.model_hash == *hash));
        // Another session of the same model plays the same.
        assert_eq!(play(&factory.for_worker().unwrap(), 60).0, first);
    }

    #[test]
    fn a_broken_model_is_replaced_and_leaves_a_trace() {
        let mut broken = factory();
        let mut model = broken.model.to_vec();
        // Its input gets another name of the same length, so every inference fails.
        for at in 0..model.len() - 8 {
            if model[at..].starts_with(b"features") {
                model[at..at + 8].copy_from_slice(b"fixtures");
            }
        }
        broken.session = Arc::new(Mutex::new(open_session(&model).unwrap()));
        let (decisions, _) = play(&broken, 5);
        let substitute = baseline_model_hash(BaselineStyle::Tag);
        assert!(decisions
            .iter()
            .all(|decision| decision.model_hash == substitute));
    }

    #[test]
    fn a_changed_file_or_an_unproven_manifest_is_rejected() {
        let directory = tempfile::tempdir().unwrap();
        let model_path = directory.path().join("sng6_selfplay_v1.onnx");
        let manifest_path = directory.path().join("sng6_selfplay_v1.manifest.json");
        let model = std::fs::read(models().join("sng6_selfplay_v1.onnx")).unwrap();
        let text = std::fs::read(models().join("sng6_selfplay_v1.manifest.json")).unwrap();
        let manifest: Value = serde_json::from_slice(&text).unwrap();
        let load = |model: &[u8], manifest: &Value| {
            std::fs::write(&model_path, model).unwrap();
            std::fs::write(&manifest_path, manifest.to_string()).unwrap();
            ModelFactory::load(&model_path, &manifest_path).err()
        };
        assert!(load(&model, &manifest).is_none());

        let mut changed_model = model.clone();
        *changed_model.last_mut().unwrap() ^= 1;
        assert!(matches!(
            load(&changed_model, &manifest),
            Some(OnnxAgentError::ModelHashMismatch)
        ));
        for (pointer, value) in [
            ("/manifest_version", json!("agent_manifest.v1")),
            ("/layout_sha256", json!("0".repeat(64))),
            ("/feature_schema_version", json!("observation.v1")),
            ("/artifact_status", json!("strong")),
            ("/model_file", json!("otro.onnx")),
            ("/minimum_probability", json!(0.5)),
            ("/training/trained", json!(false)),
            ("/verification/parity_passed", json!(false)),
            ("/verification/training_checkpoint_verified", json!(null)),
        ] {
            let mut changed = manifest.clone();
            *changed.pointer_mut(pointer).unwrap() = value;
            let error = load(&model, &changed);
            let field = pointer[1..].replace('/', ".");
            assert!(
                matches!(&error, Some(OnnxAgentError::InvalidManifest(name)) if *name == field),
                "{field}: {error:?}"
            );
        }
        for (field, rule, known) in [
            ("river_rule", "river_rule.v1", true),
            ("river_rule", "river_rule.v2", false),
            ("river_rule", "", false),
            ("absent_rule", "absent_rule.v1", true),
            ("absent_rule", "absent_rule.v2", false),
            ("absent_rule", "river_rule.v1", false),
            ("small_bet", "small_bet.v1", true),
            ("small_bet", "small_bet.v2", false),
        ] {
            let mut changed = manifest.clone();
            changed[field] = json!(rule);
            let refused = matches!(
                load(&model, &changed),
                Some(OnnxAgentError::InvalidManifest(name)) if name == field
            );
            assert_eq!(refused, !known, "{field}: {rule:?}");
        }
        for (field, value, known) in [
            ("others", json!(1.0), true),
            ("others", json!(0.0), false),
            ("others", json!(1.1), false),
            ("near", json!(-0.1), false),
            ("limit", json!(1.5), false),
            ("most", json!(0.5), true),
            ("most", json!(0.96), false),
            ("most", json!(0.14), false),
            ("list", json!("real.v1"), true),
            ("list", json!("real.v2"), false),
            ("list", json!(""), false),
            (
                "people",
                json!(["gente real", "normal", "gente real"]),
                true,
            ),
            ("people", json!([]), false),
            ("people", json!(["normal", "nadie"]), false),
        ] {
            let mut changed = manifest.clone();
            changed["river_plan"] = serde_json::to_value(cases(3).plan).unwrap();
            changed["river_plan"]["reads"][field] = value.clone();
            let refused = matches!(
                load(&model, &changed),
                Some(OnnxAgentError::InvalidManifest("river_plan"))
            );
            assert_eq!(refused, !known, "{field}: {value}");
        }
        for (field, value, known) in [
            ("exit", json!(null), true),
            ("version", json!("river_plan.v0"), false),
            ("iterations", json!(0), false),
            ("plays", json!([]), false),
            ("plays", json!([1, 3]), false),
            ("plays", json!([3, 10]), false),
            ("own_hands", json!(1.5), false),
            ("known", json!(-0.1), false),
            ("least", json!(-1.0), false),
        ] {
            let mut changed = manifest.clone();
            changed["river_plan"] = serde_json::to_value(cases(1).plan).unwrap();
            changed["river_plan"][field] = value.clone();
            let refused = matches!(
                load(&model, &changed),
                Some(OnnxAgentError::InvalidManifest("river_plan"))
            );
            assert_eq!(refused, !known, "{field}: {value}");
        }
        let mut unknown = manifest.clone();
        unknown["claims"] = json!("unbeatable");
        // Without that number it would be another plan, and nobody would know.
        let mut short = manifest;
        short["river_plan"] = serde_json::to_value(cases(1).plan).unwrap();
        short["river_plan"].as_object_mut().unwrap().remove("exit");
        for wrong in [unknown, short] {
            assert!(matches!(
                load(&model, &wrong),
                Some(OnnxAgentError::ManifestJson(_))
            ));
        }
    }

    /// The people that a plan copies are in a file of their own, and what is played depends on
    /// each of its numbers.
    #[test]
    fn a_plan_that_copies_needs_its_own_people() {
        let directory = tempfile::tempdir().unwrap();
        let name = |suffix: &str| directory.path().join(format!("sng6_selfplay_v1.{suffix}"));
        std::fs::copy(models().join("sng6_selfplay_v1.onnx"), name("onnx")).unwrap();
        let text = std::fs::read(models().join("sng6_selfplay_v1.manifest.json")).unwrap();
        let mut manifest: Value = serde_json::from_slice(&text).unwrap();
        let cases = cases(2);
        manifest["river_plan"] = serde_json::to_value(&cases.plan).unwrap();
        let people = cases.people.unwrap();
        let load = |manifest: &Value, people: &Value| {
            let bytes = people.to_string();
            std::fs::write(name("people.json"), &bytes).unwrap();
            let mut manifest = manifest.clone();
            let copies = &mut manifest["river_plan"]["copies"];
            if copies["people_sha256"] == "" {
                copies["people_sha256"] = json!(sha256(bytes.as_bytes()));
            }
            std::fs::write(name("manifest.json"), manifest.to_string()).unwrap();
            ModelFactory::load(&name("onnx"), &name("manifest.json"))
        };
        let found = load(&manifest, &people).unwrap();
        let company = found.company.unwrap();
        assert_eq!((company.known.len(), company.crowd.len()), (5, 40));

        for (pointer, value, field) in [
            ("/copies", json!(null), "river_plan"),
            ("/version", json!("river_plan.v1"), "river_plan"),
            ("/copies/own", json!(-0.1), "river_plan"),
            ("/copies/others", json!(0.0), "river_plan"),
            ("/copies/others", json!(0.95), "river_plan"),
            ("/copies/near", json!(-0.1), "river_plan"),
            ("/copies/people_file", json!("../people.json"), "river_plan"),
            ("/copies/people_file", json!(""), "river_plan"),
            (
                "/copies/people_sha256",
                json!("0".repeat(64)),
                "people_sha256",
            ),
        ] {
            let mut changed = manifest.clone();
            *changed["river_plan"].pointer_mut(pointer).unwrap() = value.clone();
            let error = load(&changed, &people).err();
            assert!(
                matches!(&error, Some(OnnxAgentError::InvalidManifest(name)) if *name == field),
                "{pointer} {value}: {error:?}"
            );
        }
        for (pointer, value) in [
            ("/bot/0", json!(0.0)),
            ("/known/0/name", json!("nadie")),
            ("/known/0/usual/6", json!(1.0)),
            // There is no bet with that name, and nobody bets more often than always.
            ("/crowd/0/numbers/9", json!(1)),
            ("/crowd/0/numbers/6", json!(1.5)),
        ] {
            let mut changed = people.clone();
            *changed.pointer_mut(pointer).unwrap() = value.clone();
            let error = load(&manifest, &changed).err();
            assert!(
                matches!(&error, Some(OnnxAgentError::InvalidManifest("people_file"))),
                "{pointer} {value}: {error:?}"
            );
        }
        manifest["river_plan"]["copies"]["people_file"] = json!("otros.json");
        let missing = load(&manifest, &people).err();
        assert!(matches!(missing, Some(OnnxAgentError::Io(_))));
    }

    #[test]
    fn only_an_evaluation_of_these_exact_weights_counts() {
        let directory = tempfile::tempdir().unwrap();
        let name = |suffix: &str| directory.path().join(format!("sng6_selfplay_v1.{suffix}"));
        for suffix in ["onnx", "manifest.json"] {
            let source = models().join(format!("sng6_selfplay_v1.{suffix}"));
            std::fs::copy(source, name(suffix)).unwrap();
        }
        let load = || ModelFactory::load(&name("onnx"), &name("manifest.json")).unwrap();
        let unmeasured = load();
        assert_eq!(unmeasured.status().strength_label, "experimental");
        assert!(unmeasured.view().evaluation.is_none());

        let result = |name: String| {
            json!({
                "name": name, "tournaments": 100_002, "roi": 1.2, "roi_low": 1.1,
                "roi_high": 1.3, "first_rate": 0.4, "cash_rate": 0.6,
            })
        };
        let rivals: Vec<_> = (1..=7)
            .map(|rival| result(format!("Rival {rival}")))
            .collect();
        let mut evaluation = json!({
            "schema_version": "model_evaluation.v1",
            "model_sha256": unmeasured.manifest.model_sha256,
            "manifest_sha256": unmeasured.manifest_sha256,
            "strength_label": "strong",
            "groups": [{
                "id": "frozen_protocol", "title": "Protocolo", "description": "Siete rivales",
                "total": result("Todos".into()), "opponents": rivals, "references": [],
            }],
        });
        let publish = |evaluation: &Value| {
            std::fs::write(name("evaluation.json"), evaluation.to_string()).unwrap();
        };
        publish(&evaluation);
        let measured = load();
        assert_eq!(measured.status().strength_label, "strong");
        let view = serde_json::to_value(measured.view()).unwrap();
        assert_eq!(view["strengthLabel"], "strong");
        assert_eq!(view["evaluation"]["groups"][0]["total"]["roiLow"], 1.1);
        // Publishing results must not change the identity kept in the database.
        assert_eq!(measured.storage_manifest(), unmeasured.storage_manifest());

        // The label is worth nothing without the results it stands for.
        for (result, field, value) in [
            ("/opponents/6", "tournaments", json!(99_999)),
            ("/opponents/6", "roi", json!(-0.06)),
            ("/opponents/6", "name", json!("Rival 1")),
            ("/total", "roi_low", json!(-0.01)),
        ] {
            let mut weaker = evaluation.clone();
            weaker["groups"][0].pointer_mut(result).unwrap()[field] = value;
            publish(&weaker);
            assert_eq!(
                load().status().strength_label,
                "experimental",
                "{result} {field}"
            );
            assert!(load().view().evaluation.is_some());
        }

        // If the bot works out its rivers, that was its network. The whole bot has to win
        // enough in its part too.
        let text = std::fs::read(name("manifest.json")).unwrap();
        let mut about: Value = serde_json::from_slice(&text).unwrap();
        about["river_plan"] = serde_json::to_value(cases(1).plan).unwrap();
        std::fs::write(name("manifest.json"), about.to_string()).unwrap();
        evaluation["manifest_sha256"] = json!(load().manifest_sha256);
        let network = evaluation["groups"][0].clone();
        for (tournaments, roi_low, label) in [
            (None, 0.0, "experimental"),
            (Some(21_000), 1.585, "experimental"),
            (Some(20_958), 1.587, "experimental"),
            (Some(21_000), 1.587, "strong"),
        ] {
            evaluation["groups"] = json!([network]);
            if let Some(tournaments) = tournaments {
                let mut whole = json!({"id": "whole_bot", "title": "El bot completo",
                    "description": "Su parte", "total": result("El bot completo".into()),
                    "opponents": [], "references": []});
                whole["total"]["tournaments"] = json!(tournaments);
                whole["total"]["roi_low"] = json!(roi_low);
                evaluation["groups"].as_array_mut().unwrap().push(whole);
            }
            publish(&evaluation);
            assert_eq!(load().status().strength_label, label, "{tournaments:?}");
        }

        evaluation["model_sha256"] = json!("0".repeat(64));
        publish(&evaluation);
        assert!(load().view().evaluation.is_none());
        std::fs::write(name("evaluation.json"), "{}").unwrap();
        assert!(load().view().evaluation.is_none());
    }

    #[test]
    fn rare_actions_are_dropped_and_the_rest_adds_up_to_one() {
        let mut legal = [true; ACTION_COUNT];
        legal[0] = false;
        let mut logits = [f32::NEG_INFINITY; ACTION_COUNT];
        logits[0] = 50.0; // Illegal, however much the network likes it.
        logits[1] = 0.97f32.ln();
        logits[2] = 0.02f32.ln();
        logits[9] = 0.01f32.ln();
        let all = action_probabilities(&logits, &legal, 0.0).unwrap();
        assert!((all[1] - 0.97).abs() < 1e-6 && (all[9] - 0.01).abs() < 1e-6);
        let trimmed = action_probabilities(&logits, &legal, 0.015).unwrap();
        assert_eq!((trimmed[0], trimmed[9]), (0.0, 0.0));
        assert!((trimmed.iter().sum::<f32>() - 1.0).abs() < 1e-6);
        assert!((trimmed[2] - 0.02 / 0.99).abs() < 1e-6);

        logits[3] = f32::NAN;
        assert!(action_probabilities(&logits, &legal, 0.0).is_none());
        assert!(action_probabilities(&logits, &[false; ACTION_COUNT], 0.0).is_none());
    }

    /// The same case as in `test_selfplay.py`. After the rare actions only the fold is left.
    #[test]
    fn a_forbidden_fold_goes_before_the_rare_actions() {
        let mut legal = [true; ACTION_COUNT];
        let mut logits = [f32::NEG_INFINITY; ACTION_COUNT];
        (logits[FOLD], logits[1], logits[2]) = (0.97f32.ln(), 0.02f32.ln(), 0.01f32.ln());
        let alone = action_probabilities(&logits, &legal, 0.03).unwrap();
        assert_eq!(alone[..3], [1.0, 0.0, 0.0]);
        legal[FOLD] = false;
        let ruled = action_probabilities(&logits, &legal, 0.03).unwrap();
        assert_eq!(ruled[FOLD], 0.0);
        assert!((ruled[1] - 2.0 / 3.0).abs() < 1e-6 && (ruled[2] - 1.0 / 3.0).abs() < 1e-6);
    }

    /// One of two players raises before the flop, bets half a pot on it and on the turn, and
    /// two pots on the river. The answer to that last bet, with whatever cards were dealt.
    fn answer_to_two_pots(seed: u64) -> Observation {
        let names = (0..6).map(|seat| format!("P{seat}")).collect();
        let mut game = Tournament::new(TournamentConfig::default(), names, seed).unwrap();
        game.start_next_hand().unwrap();
        loop {
            let seat = game.current_actor().unwrap();
            let observation = game.observation(seat).unwrap();
            let players = observation.players.iter();
            let live = players.filter(|player| player.state == SeatState::InHand);
            let raised = observation.current_bet > observation.big_blind;
            let wanted = match observation.street {
                Street::Preflop if live.count() > 2 => ActionBucket::Fold,
                Street::Preflop if !raised => ActionBucket::Pot100,
                Street::River if observation.to_call > 0 => return observation,
                Street::River => ActionBucket::Pot200,
                _ if observation.to_call == 0 => ActionBucket::Pot50,
                _ => ActionBucket::CheckCall,
            };
            let mut options = observation.legal_actions.iter();
            let action = options.find(|legal| legal.bucket == wanted).unwrap().action;
            game.apply_action(seat, action).unwrap();
        }
    }

    #[test]
    fn a_good_hand_is_not_folded_if_the_manifest_asks_for_the_rule() {
        let alone = network_alone();
        let mut ruled = network_alone();
        Arc::make_mut(&mut ruled.manifest).river_rule = Some(RIVER_RULE_VERSION.to_owned());
        let (mut good_hands, mut folded) = (0, 0.0);
        for seed in 0..100 {
            let observation = answer_to_two_pots(seed);
            let [before, after] = [&alone, &ruled].map(|factory| {
                let mut agent = factory.create_agent(seed, BaselineStyle::Tag);
                agent.distribution(&observation).unwrap()
            });
            let strength = hand_strength(observation.hero_hole_cards, &observation.board);
            // Against two pots the rule keeps what beats 82 % of all hands.
            if strength.unwrap()[0] < 209 {
                assert_eq!(after, before);
                continue;
            }
            good_hands += 1;
            folded += before[FOLD];
            assert_eq!(after[FOLD], 0.0);
            for (now, then) in after.iter().zip(before).skip(1) {
                assert!((now - then / (1.0 - before[FOLD])).abs() < 1e-4);
            }
        }
        assert!((10..50).contains(&good_hands), "{good_hands}");
        assert!(folded > 1.0, "{folded}");
    }

    /// The first of six players is the bot, and the others only check and fold.
    #[test]
    fn the_blinds_of_whoever_is_not_there_are_taken_if_the_manifest_asks_for_the_rule() {
        let alone = network_alone();
        let mut ruled = network_alone();
        Arc::make_mut(&mut ruled.manifest).absent_rule = Some(ABSENT_RULE_VERSION.to_owned());
        let names = (0..6).map(|seat| format!("P{seat}")).collect();
        let mut game = Tournament::new(TournamentConfig::default(), names, 5).unwrap();
        let mut agents =
            [&alone, &ruled].map(|factory| factory.create_agent(1, BaselineStyle::Tag));
        let mut taken = 0;
        for dealt in 0..30 {
            game.start_next_hand().unwrap();
            while let Some(seat) = game.current_actor() {
                let observation = game.observation(seat).unwrap();
                let free = observation.to_call == 0;
                let mut action = if free {
                    PlayerAction::Check
                } else {
                    PlayerAction::Fold
                };
                if seat == 0 {
                    let [before, after] = agents
                        .each_mut()
                        .map(|agent| agent.distribution(&observation).unwrap());
                    // The river that is worked out has to know when it was not the network.
                    let blind = [&alone, &ruled].map(|factory| {
                        let help = Backing {
                            factory,
                            punished: 0,
                            until: None,
                        };
                        help.blind(&observation, &agents[1].memory)
                    });
                    assert_eq!(blind, [false, dealt >= 12]);
                    if dealt < 12 {
                        assert_eq!(after, before);
                    } else {
                        // Nobody ever enters, so it always raises, and as little as it can.
                        assert_eq!(after.iter().filter(|share| **share > 0.0).count(), 1);
                        let decision = agents[1].decide(&observation);
                        action = decision.action;
                        let smallest = observation.minimum_raise_to.unwrap();
                        assert_eq!(action, PlayerAction::RaiseTo(smallest));
                        assert_eq!(decision.model_hash, ruled.manifest.model_sha256);
                        taken += 1;
                    }
                }
                game.apply_action(seat, action).unwrap();
            }
            let betting = game.completed_betting().unwrap();
            for agent in &mut agents {
                agent.hand_completed(&betting);
            }
        }
        assert!(taken > 10, "{taken}");
    }

    /// Rivers that `training/tools/river_cases.py` has worked out.
    #[derive(Deserialize)]
    struct Cases {
        model_sha256: String,
        plan: RiverPlan,
        /// If the network played with it.
        #[serde(default)]
        absent_rule: Option<String>,
        #[serde(default)]
        small_bet: Option<String>,
        /// What goes in the file of a plan that copies.
        #[serde(default)]
        people: Option<Value>,
        tournaments: Vec<Case>,
    }

    /// A tournament of the bot with copies of itself and perhaps some people, with every action
    /// of each one, and what the bot does in its turns of the rivers: the hand, how much had
    /// been done in that river, and how likely each action is, or nothing if the network has to
    /// play.
    #[derive(Deserialize)]
    struct Case {
        seed: u64,
        actions: String,
        rivers: Vec<(u64, usize, Option<[f32; ACTION_COUNT]>)>,
    }

    /// Those of each version of the plan.
    fn cases(version: usize) -> Cases {
        let text = match version {
            1 => include_str!("../../poker-river/golden/river_plan.v1.json"),
            2 => include_str!("../../poker-river/golden/river_plan.v2.json"),
            _ => include_str!("../../poker-river/golden/river_plan.v3.json"),
        };
        let mut cases: Cases = serde_json::from_str(text).unwrap();
        if let Some(copies) = &mut cases.plan.copies {
            copies.people_file = "sng6_selfplay_v1.people.json".to_owned();
        }
        cases
    }

    /// The bot of the app as it plays before the river, which its plan has to know too.
    fn without_plan(cases: &Cases) -> ModelFactory {
        let mut factory = network_alone();
        let manifest = Arc::make_mut(&mut factory.manifest);
        manifest.absent_rule = cases.absent_rule.clone();
        manifest.small_bet = cases.small_bet.clone();
        factory
    }

    /// The bot of the app, but it works out its rivers.
    fn with_plan(cases: &Cases) -> ModelFactory {
        let mut factory = without_plan(cases);
        let manifest = Arc::make_mut(&mut factory.manifest);
        manifest.river_plan = Some(cases.plan.clone());
        factory.company = cases.people.as_ref().map(|people| {
            let people: People = serde_json::from_value(people.clone()).unwrap();
            let nearest = cases.plan.copies.as_ref().unwrap().nearest;
            Arc::new(people.company(nearest).unwrap())
        });
        factory
    }

    /// Deals until somebody has to act or the tournament is over: if the blinds take all that
    /// is left of a stack, a hand may go by without a turn.
    fn deal(game: &mut Tournament, agents: &mut [ModelAgent]) {
        while matches!(
            game.status,
            TournamentStatus::Ready | TournamentStatus::BetweenHands
        ) {
            game.start_next_hand().unwrap();
            show_hand(game, agents);
        }
    }

    /// Everybody sees the betting of a hand when it is over.
    fn show_hand(game: &Tournament, agents: &mut [ModelAgent]) {
        if let Some(betting) = game.completed_betting() {
            for agent in agents {
                agent.hand_completed(&betting);
            }
        }
    }

    /// Plays a tournament again. Before each action, `show` gets what the one who acts sees,
    /// all the agents, and which turn of the river it is if there is something to compare.
    fn replay(
        case: &Case,
        agent: impl Fn() -> ModelAgent,
        mut show: impl FnMut(&Observation, &mut ModelAgent, Option<usize>),
    ) {
        let names = vec![String::new(); 6];
        let mut game = Tournament::new(TournamentConfig::default(), names, case.seed).unwrap();
        let mut agents: Vec<ModelAgent> = (0..6).map(|_| agent()).collect();
        let mut waiting = 0;
        for action in case.actions.bytes() {
            deal(&mut game, &mut agents);
            let seat = game.current_actor().unwrap();
            let seen = game.observation(seat).unwrap();
            let past = seen.action_history.iter();
            let turn = past.filter(|past| past.street == Street::River).count();
            let is_next = case.rivers.get(waiting).is_some_and(|(hand, player, _)| {
                seen.street == Street::River && (*hand, *player) == (seen.hand_number, turn)
            });
            show(&seen, &mut agents[seat], is_next.then_some(waiting));
            waiting += usize::from(is_next);
            let chosen = action_at(&seen.legal_actions, usize::from(action - b'0'));
            game.apply_action(seat, chosen.unwrap().action).unwrap();
            show_hand(&game, &mut agents);
        }
        deal(&mut game, &mut agents);
        assert_eq!(game.status, TournamentStatus::Complete);
        assert_eq!(waiting, case.rivers.len());
    }

    fn far(one: &[f32; ACTION_COUNT], other: &[f32; ACTION_COUNT]) -> f32 {
        let each = one
            .iter()
            .zip(other)
            .map(|(one, other)| (one - other).abs());
        each.fold(0.0, f32::max)
    }

    /// How the network of an agent plays here, with all that the agent remembers.
    fn network_of(agent: &ModelAgent, alone: &ModelFactory, seen: &Observation) -> [f32; 10] {
        let mut network = alone.create_agent(0, BaselineStyle::Tag);
        network.memory = agent.memory.clone();
        network.distribution(seen).unwrap()
    }

    /// The network checks some bad hands to people who fold a lot, and the bot bets them.
    #[test]
    fn a_small_bet_is_made_if_the_manifest_asks_for_it() {
        let cases = cases(3);
        let small = without_plan(&cases);
        let mut alone = small.for_worker().unwrap();
        Arc::make_mut(&mut alone.manifest).small_bet = None;
        let agent = || small.create_agent(0, BaselineStyle::Tag);
        let mut bets = 0;
        for case in &cases.tournaments[..4] {
            replay(case, agent, |seen, agent, _| {
                let before = network_of(agent, &alone, seen);
                let after = agent.distribution(seen).unwrap();
                if after == before {
                    return;
                }
                bets += 1;
                assert!(matches!(seen.street, Street::Flop | Street::Turn) && seen.to_call == 0);
                let mut expected = before;
                expected[2] += std::mem::take(&mut expected[1]);
                assert!(far(&after, &expected) < 1e-6, "{before:?} {after:?}");
                // When two of those bets have been raised, it is over.
                let me = seen.acting_seat;
                let rival = somebody_else(seen);
                let mut other = agent_with(&small, &agent.memory);
                for raised in 1..=2 {
                    let bet = |seat, amount| ActionRecord {
                        seat,
                        street: Street::Flop,
                        action: PlayerAction::RaiseTo(amount),
                        ..seen.action_history[0].clone()
                    };
                    let punished = CompletedBetting {
                        hand_number: seen.hand_number + raised,
                        small_blind_seat: me,
                        big_blind_seat: rival,
                        small_blind: seen.small_blind,
                        big_blind: seen.big_blind,
                        ante: 0,
                        starting_stacks: vec![1_500; 6],
                        actions: &[bet(me, seen.big_blind), bet(rival, 3 * seen.big_blind)],
                    };
                    other.hand_completed(&punished);
                }
                let network = network_of(&other, &alone, seen);
                assert_eq!(other.distribution(seen).unwrap(), network);
            });
        }
        assert!(bets > 10, "{bets}");
    }

    /// Somebody else who is still in the hand.
    fn somebody_else(seen: &Observation) -> usize {
        let mut others = seen
            .players
            .iter()
            .filter(|player| player.seat != seen.acting_seat && player.state == SeatState::InHand);
        others.next().unwrap().seat
    }

    fn agent_with(factory: &ModelFactory, memory: &TableMemory) -> ModelAgent {
        let mut agent = factory.create_agent(0, BaselineStyle::Tag);
        agent.memory = memory.clone();
        agent
    }

    /// What this code does with the bot of the app against what `river_solve.py`, which
    /// measures it, does. A hand that is worth the same in two ways moves a lot with very
    /// little: if the answers of the network change by a millionth, half of the hands change
    /// by more than 0.001, and one in ten by more than 0.03. A pair that wins just what it may
    /// can also end up on the other side of that limit.
    #[test]
    fn the_rivers_are_played_as_they_were_measured() {
        for (version, turns) in [(1, 400), (2, 100), (3, 150)] {
            let cases = cases(version);
            let alone = without_plan(&cases);
            assert_eq!(alone.manifest.model_sha256, cases.model_sha256);
            let worked = with_plan(&cases);
            let next = AtomicUsize::new(0);
            // Whether the one that plays is the same, whether what it does is clear, and how
            // much that changes.
            type Compared = (bool, bool, f32);
            let found: Mutex<Vec<Compared>> = Mutex::new(Vec::new());
            std::thread::scope(|scope| {
                for _ in 0..std::thread::available_parallelism().map_or(1, usize::from) {
                    scope.spawn(|| {
                        let [alone, worked] =
                            [&alone, &worked].map(|factory| factory.for_worker().unwrap());
                        let agent = || worked.create_agent(0, BaselineStyle::Tag);
                        while let Some(case) = cases.tournaments.get(next.fetch_add(1, Relaxed)) {
                            replay(case, agent, |seen, agent, turn| {
                                if seen.street == Street::River && turn.is_none() {
                                    return;
                                }
                                let network = network_of(agent, &alone, seen);
                                let now = agent.distribution(seen).unwrap();
                                let Some(turn) = turn else {
                                    return assert_eq!(now, network);
                                };
                                let expected = case.rivers[turn].2;
                                let same = (now == network) == expected.is_none();
                                let clear = expected.is_some_and(|expected| {
                                    expected.iter().any(|chance| *chance >= 0.95)
                                });
                                let far = expected.map_or(0.0, |expected| far(&now, &expected));
                                found.lock().unwrap().push((same, clear, far));
                            });
                        }
                    });
                }
            });
            let found = found.into_inner().unwrap();
            let (same, others): (Vec<Compared>, Vec<_>) =
                found.into_iter().partition(|(same, ..)| *same);
            let mut far: Vec<f32> = same.iter().map(|(.., far)| *far).collect();
            far.sort_by(f32::total_cmp);
            let (mean, half) = (
                far.iter().sum::<f32>() / far.len() as f32,
                far[far.len() / 2],
            );
            // What is done nearly always has to be the same, one by one.
            let clear = same.iter().filter(|(_, clear, _)| *clear);
            let clear: Vec<f32> = clear.map(|(.., far)| *far).collect();
            let worst = clear.iter().copied().fold(0.0, f32::max);
            println!(
                "version {version}, {} turns: {mean} on average, {half} half of them, and {} more; {} are clear and change by {worst} at most",
                far.len(),
                others.len(),
                clear.len()
            );
            assert!(far.len() > turns && others.len() < 5);
            assert!(mean < 0.02 && half < 0.003);
            assert!(clear.len() > turns / 3 && worst < 0.1);
        }
    }

    /// As the app plays it, with what each one chooses.
    #[test]
    fn a_whole_tournament_is_played_with_the_rivers_worked_out() {
        std::thread::scope(|scope| {
            for version in 1..=3 {
                scope.spawn(move || {
                    let worked = with_plan(&cases(version));
                    let (first, rivers) = play(&worked, u64::MAX);
                    let hash = &worked.manifest.model_sha256;
                    assert!(first.iter().all(|decision| decision.model_hash == *hash));
                    let all = |of: fn(&Rivers) -> u32| rivers.iter().map(of).sum::<u32>();
                    assert!(all(|rivers| rivers.worked_out) > 10, "{rivers:?}");
                    assert_eq!(all(|rivers| rivers.failed + rivers.no_time), 0);
                    let (again, _) = play(&worked.for_worker().unwrap(), 30);
                    assert!(first.starts_with(&again) && again.len() > 50);
                });
            }
        });
    }

    #[test]
    fn without_time_the_bot_plays_as_its_network() {
        for version in 1..=3 {
            let cases = cases(version);
            let alone = without_plan(&cases);
            let worked = with_plan(&cases).with_river_time(Duration::ZERO);
            let mut rivers = 0;
            let agent = || worked.create_agent(0, BaselineStyle::Tag);
            for case in &cases.tournaments[..version] {
                replay(case, agent, |seen, agent, turn| {
                    rivers += usize::from(turn.is_some());
                    let network = network_of(agent, &alone, seen);
                    assert_eq!(agent.distribution(seen).unwrap(), network);
                });
            }
            assert!(rivers > 10, "{rivers}");
        }
    }

    /// Whoever writes down a hand may get it wrong. The one that answers is still the network,
    /// and not who plays when even that is not possible.
    #[test]
    fn a_hand_that_cannot_be_played_again_is_played_by_the_network() {
        let cases = cases(1);
        let (alone, worked) = (network_alone(), with_plan(&cases));
        let mut rivers = 0;
        let agent = || worked.create_agent(0, BaselineStyle::Tag);
        replay(&cases.tournaments[0], agent, |seen, agent, turn| {
            if turn.is_none() {
                return;
            }
            let mut wrong = seen.clone();
            wrong.action_history[0].action = PlayerAction::RaiseTo(1);
            let mut other = worked.create_agent(1, BaselineStyle::Tag);
            other.memory = agent.memory.clone();
            let network = network_of(agent, &alone, &wrong);
            assert_eq!(other.distribution(&wrong).unwrap(), network);
            assert_eq!(
                other.decide(&wrong).model_hash,
                worked.manifest.model_sha256
            );
            let failed = Rivers {
                failed: 1,
                ..Rivers::default()
            };
            assert_eq!(other.rivers(), Some(failed));
            rivers += 1;
        });
        assert!(rivers > 10, "{rivers}");
    }

    /// The same hand, but all the cards that the bot does not see are others.
    #[test]
    fn the_cards_that_nobody_shows_change_nothing_on_the_river() {
        for version in 1..=3 {
            let cases = cases(version);
            let (alone, worked) = (without_plan(&cases), with_plan(&cases));
            let mut rivers = 0;
            let agent = || worked.create_agent(0, BaselineStyle::Tag);
            for case in &cases.tournaments[..version] {
                replay(case, agent, |seen, agent, turn| {
                    if turn.is_none() || rivers == 6 {
                        return;
                    }
                    let mut game = Tournament::beginning_of(seen).unwrap();
                    for past in &seen.action_history {
                        game.apply_action(past.seat, past.action).unwrap();
                    }
                    let mut again = game.observation(seen.acting_seat).unwrap();
                    assert_ne!(again.hero_hole_cards, seen.hero_hole_cards);
                    again.hero_hole_cards = seen.hero_hole_cards;
                    let mut other = worked.create_agent(1, BaselineStyle::Tag);
                    other.memory = agent.memory.clone();
                    let now = agent.distribution(seen).unwrap();
                    assert_eq!(other.distribution(&again).unwrap(), now);
                    rivers += usize::from(now != network_of(agent, &alone, seen));
                });
            }
            assert_eq!(rivers, 6);
        }
    }

    /// What somebody who knew everything about the bot would win with sizes that are not in the
    /// tree, once the bot has done something in the river. Before that such a size is in the
    /// tree from the start, and the usual limit holds.
    #[test]
    #[ignore = "it only measures: --ignored --nocapture"]
    fn what_there_is_to_win_with_odd_sizes() {
        const SIZES: [f64; 7] = [0.15, 0.42, 0.62, 0.87, 1.25, 1.75, 3.0];
        for version in 1..=3 {
            let cases = cases(version);
            let worked = with_plan(&cases);
            let next = AtomicUsize::new(0);
            // For each river: which of the two is the bot, and what all the pairs of the other
            // one win on average and the one that wins the most, in hundredths of the pot. First
            // from the third bet or raise on, where the tree only has to go all in, and then
            // anywhere.
            let found: Mutex<Vec<(usize, [[f64; 2]; 2])>> = Mutex::new(Vec::new());
            std::thread::scope(|scope| {
                for _ in 0..std::thread::available_parallelism().map_or(1, usize::from) {
                    scope.spawn(|| {
                        let worked = worked.for_worker().unwrap();
                        let agent = || worked.create_agent(0, BaselineStyle::Tag);
                        while let Some(case) = cases.tournaments.get(next.fetch_add(1, Relaxed)) {
                            replay(case, agent, |seen, agent, turn| {
                                let turn = turn.map(|turn| case.rivers[turn]);
                                let Some((_, me @ 0..=1, Some(_))) = turn else {
                                    return;
                                };
                                let started = Instant::now();
                                let mut help = Backing {
                                    factory: &worked,
                                    punished: 0,
                                    until: None,
                                };
                                let river = agent.river.as_ref().unwrap();
                                let more =
                                    river.more_with_sizes(seen, &agent.memory, &SIZES, &mut help);
                                let more = more.unwrap();
                                let often: f64 = more.iter().map(|more| more[0]).sum();
                                let won = [1, 2].map(|part| {
                                    let mean = more.iter().map(|more| more[0] * more[part]);
                                    let mean = mean.sum::<f64>() / often;
                                    let most = more.iter().map(|more| more[part]);
                                    [mean, most.fold(0.0, f64::max)].map(|won| 100.0 * won)
                                });
                                println!(
                                    "version {version}, {me}: {won:.3?} {:.1?} seed {} hand {}",
                                    started.elapsed(),
                                    case.seed,
                                    seen.hand_number
                                );
                                found.lock().unwrap().push((me, won));
                            });
                        }
                    });
                }
            });
            let found = found.into_inner().unwrap();
            for (me, speaks) in ["first", "second"].into_iter().enumerate() {
                let each = found.iter().filter(|(place, _)| *place == me);
                let each: Vec<_> = each.map(|(_, won)| won).collect();
                for (part, from) in ["from the third raise on", "anywhere"].iter().enumerate() {
                    let count = each.len() as f64;
                    let mean = each.iter().map(|won| won[part][0]).sum::<f64>() / count;
                    let spread = each.iter().map(|won| (won[part][0] - mean).powi(2));
                    let error = 1.96 * spread.sum::<f64>().sqrt() / count;
                    let [river, pair] = [0, 1].map(|column| {
                        let each = each.iter().map(|won| won[part][column]);
                        each.fold(0.0, f64::max)
                    });
                    println!(
                        "version {version}, the bot speaks {speaks}, {from}: {mean:.3} ±{error:.3} % \
                         of the pot in {count} rivers, {river:.2} % in the worst one, and {pair:.2} % \
                         the pair that wins the most"
                    );
                }
            }
        }
    }

    #[test]
    fn sampling_follows_the_distribution() {
        let mut agent = factory().create_agent(3, BaselineStyle::Tag);
        let mut probabilities = [0.0f32; ACTION_COUNT];
        (probabilities[1], probabilities[4], probabilities[9]) = (0.7, 0.25, 0.05);
        let mut counts = [0u32; ACTION_COUNT];
        for _ in 0..100_000 {
            counts[agent.sample(&probabilities)] += 1;
        }
        for (count, probability) in counts.into_iter().zip(probabilities) {
            assert!((f64::from(count) / 1e5 - f64::from(probability)).abs() < 0.01);
            assert!(probability > 0.0 || count == 0);
        }
    }
}
