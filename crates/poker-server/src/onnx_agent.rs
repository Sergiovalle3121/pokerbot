use std::collections::{BTreeMap, HashSet};
use std::fs::File;
use std::io::Read;
use std::path::{Path, PathBuf};
use std::sync::{mpsc, Arc};
use std::time::{Duration, Instant};

use ort::session::Session;
use ort::value::Tensor;
use poker_engine::{
    ActionBucket, ActionProbability, BaselineBot, BaselineStyle, Bot, Decision, Observation,
    PlayerAction, SeatState, SCHEMA_VERSION,
};
use poker_eval::AgentManifest as StorageAgentManifest;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use thiserror::Error;

/// Version of the legal-information-set encoder accepted by the ONNX agent.
pub const FEATURE_SCHEMA_VERSION: &str = "observation.v1";
/// Version of the discrete masked action space produced by the ONNX agent.
pub const ACTION_SCHEMA_VERSION: &str = "discrete_bets.v1";
const MANIFEST_VERSION: &str = "agent_manifest.v1";
const RULESET_ID: &str = "sng6_regular_65_35_v1";
const CARD_SLOTS: usize = 7;
const SCALAR_FEATURES: usize = 32;
const PLAYERS: usize = 6;
const PLAYER_FEATURES: usize = 8;
const ACTIONS: usize = 10;
const HIDDEN_SIZE: usize = 256;
const UNKNOWN_CARD: i64 = 52;

#[derive(Debug, Clone, Deserialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct CanonicalAgentManifest {
    pub manifest_version: String,
    pub agent_id: String,
    pub model_format: String,
    pub model_sha256: String,
    pub model_file: String,
    pub feature_schema_version: String,
    pub action_schema_version: String,
    pub ruleset_id: String,
    pub hidden_size: usize,
    pub stochastic_policy: bool,
    pub quantized: bool,
    pub parameter_count: u64,
    pub artifact_status: String,
    pub description: String,
    #[serde(default)]
    pub training: Value,
    #[serde(default)]
    pub verification: Value,
}

impl CanonicalAgentManifest {
    fn validate(&self, model_path: &Path) -> Result<(), OnnxAgentError> {
        let expected_file = model_path
            .file_name()
            .and_then(|name| name.to_str())
            .ok_or(OnnxAgentError::InvalidManifest("model_file"))?;
        if self.manifest_version != MANIFEST_VERSION
            || self.agent_id.trim().is_empty()
            || self.model_file != expected_file
            || !matches!(self.model_format.as_str(), "onnx-fp32" | "onnx-int8")
            || self.quantized != (self.model_format == "onnx-int8")
            || self.model_sha256.len() != 64
            || !self
                .model_sha256
                .bytes()
                .all(|byte| byte.is_ascii_digit() || (b'a'..=b'f').contains(&byte))
            || self.feature_schema_version != FEATURE_SCHEMA_VERSION
            || self.action_schema_version != ACTION_SCHEMA_VERSION
            || self.ruleset_id != RULESET_ID
            || self.hidden_size != HIDDEN_SIZE
            || !self.stochastic_policy
            || self.parameter_count == 0
            || self.description.trim().is_empty()
            || !matches!(
                self.artifact_status.as_str(),
                "untrained_smoke" | "trained_candidate" | "experimental" | "strong"
            )
        {
            return Err(OnnxAgentError::InvalidManifest("contract"));
        }
        if self.artifact_status == "untrained_smoke"
            && self.training.get("trained").and_then(Value::as_bool) != Some(false)
        {
            return Err(OnnxAgentError::InvalidManifest("training.trained"));
        }
        if self
            .verification
            .get("parity_passed")
            .and_then(Value::as_bool)
            != Some(true)
        {
            return Err(OnnxAgentError::InvalidManifest(
                "verification.parity_passed",
            ));
        }
        if self.artifact_status == "trained_candidate"
            && (self.training.get("trained").and_then(Value::as_bool) != Some(true)
                || self
                    .verification
                    .get("training_checkpoint_verified")
                    .and_then(Value::as_bool)
                    != Some(true))
        {
            return Err(OnnxAgentError::InvalidManifest(
                "trained_candidate provenance",
            ));
        }
        Ok(())
    }

    pub(crate) fn trained(&self) -> bool {
        self.training.get("trained").and_then(Value::as_bool) == Some(true)
    }
}

#[derive(Debug, Error)]
pub enum OnnxAgentError {
    #[error("could not read model artifact: {0}")]
    Io(#[from] std::io::Error),
    #[error("could not parse canonical model manifest: {0}")]
    ManifestJson(#[from] serde_json::Error),
    #[error("canonical model manifest failed validation: {0}")]
    InvalidManifest(&'static str),
    #[error("model SHA-256 does not match its canonical manifest")]
    ModelHashMismatch,
    #[error("ONNX Runtime backend failed: {0}")]
    Backend(String),
    #[error("ONNX Runtime backend did not initialize before the deadline")]
    BackendStartupTimeout,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct OnnxModelStatus {
    pub available: bool,
    pub backend: &'static str,
    pub agent_id: Option<String>,
    pub model_sha256: Option<String>,
    pub manifest_sha256: Option<String>,
    pub artifact_status: Option<String>,
    pub trained: bool,
    /// A manifest alone is never sufficient to claim strength.
    pub strength_label: &'static str,
    pub feature_schema_version: &'static str,
    pub action_schema_version: &'static str,
    pub error: Option<String>,
}

impl OnnxModelStatus {
    pub(crate) fn disabled() -> Self {
        Self {
            available: false,
            backend: "onnxruntime-cpu",
            agent_id: None,
            model_sha256: None,
            manifest_sha256: None,
            artifact_status: None,
            trained: false,
            strength_label: "experimental",
            feature_schema_version: FEATURE_SCHEMA_VERSION,
            action_schema_version: ACTION_SCHEMA_VERSION,
            error: Some("disabled".to_owned()),
        }
    }

    pub(crate) fn unavailable(error: &OnnxAgentError) -> Self {
        Self {
            error: Some(error.to_string()),
            ..Self::disabled()
        }
    }
}

/// Verified, shared CPU inference runtime. Created agents share only this
/// stateless backend; recurrent and random state remains per agent instance.
#[derive(Clone)]
pub struct OnnxAgentFactory {
    model_path: PathBuf,
    manifest_path: PathBuf,
    backend: Arc<dyn InferenceBackend>,
    manifest: Arc<CanonicalAgentManifest>,
    manifest_sha256: String,
    timeout: Duration,
}

impl OnnxAgentFactory {
    pub fn load(
        model_path: &Path,
        manifest_path: &Path,
        timeout: Duration,
    ) -> Result<Self, OnnxAgentError> {
        if timeout.is_zero() || timeout >= Duration::from_secs(2) {
            return Err(OnnxAgentError::InvalidManifest("inference_timeout"));
        }
        let manifest_bytes = std::fs::read(manifest_path)?;
        let manifest: CanonicalAgentManifest = serde_json::from_slice(&manifest_bytes)?;
        manifest.validate(model_path)?;
        let actual_model_hash = sha256_file(model_path)?;
        if actual_model_hash != manifest.model_sha256 {
            return Err(OnnxAgentError::ModelHashMismatch);
        }
        let manifest_sha256 = sha256_bytes(&manifest_bytes);
        let backend: Arc<dyn InferenceBackend> =
            Arc::new(OrtWorkerBackend::load(model_path.to_path_buf())?);
        Ok(Self {
            model_path: model_path.to_path_buf(),
            manifest_path: manifest_path.to_path_buf(),
            backend,
            manifest: Arc::new(manifest),
            manifest_sha256,
            timeout,
        })
    }

    /// The same files, verified again, with a runtime of their own. A backend
    /// answers one caller at a time and turns the others away.
    pub fn for_worker(&self) -> Result<Self, OnnxAgentError> {
        Self::load(&self.model_path, &self.manifest_path, self.timeout)
    }

    pub fn create_agent(&self, seed: u64, fallback_style: BaselineStyle) -> OnnxAgent {
        OnnxAgent {
            backend: Arc::clone(&self.backend),
            manifest: Arc::clone(&self.manifest),
            timeout: self.timeout,
            hidden: [0.0; HIDDEN_SIZE],
            hand_number: None,
            rng_state: seed,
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
            trained: self.manifest.trained(),
            strength_label: "experimental",
            feature_schema_version: FEATURE_SCHEMA_VERSION,
            action_schema_version: ACTION_SCHEMA_VERSION,
            error: None,
        }
    }

    pub(crate) fn storage_manifest(&self) -> StorageAgentManifest {
        let mut metadata = BTreeMap::new();
        metadata.insert(
            "canonicalManifestSha256".to_owned(),
            json!(self.manifest_sha256),
        );
        metadata.insert(
            "artifactStatus".to_owned(),
            json!(self.manifest.artifact_status),
        );
        metadata.insert("trained".to_owned(), json!(self.manifest.trained()));
        metadata.insert("strengthLabel".to_owned(), json!("experimental"));
        StorageAgentManifest {
            schema_version: poker_eval::AGENT_MANIFEST_SCHEMA_VERSION,
            agent_id: self.manifest.agent_id.clone(),
            display_name: self.manifest.agent_id.clone(),
            model_hash: self.manifest.model_sha256.clone(),
            model_format: self.manifest.model_format.clone(),
            feature_version: self.manifest.feature_schema_version.clone(),
            action_space_version: self.manifest.action_schema_version.clone(),
            training_run_id: None,
            metadata,
        }
    }

    pub(crate) fn manifest_hash(&self) -> &str {
        &self.manifest_sha256
    }
}

#[derive(Clone)]
struct InferenceRequest {
    cards: [i64; CARD_SLOTS],
    scalars: [f32; SCALAR_FEATURES],
    players: [[f32; PLAYER_FEATURES]; PLAYERS],
    legal_mask: [bool; ACTIONS],
    hidden: [f32; HIDDEN_SIZE],
    hand_reset: bool,
}

struct InferenceOutput {
    logits: [f32; ACTIONS],
    hidden: [f32; HIDDEN_SIZE],
}

struct WorkItem {
    request: InferenceRequest,
    response: mpsc::SyncSender<Result<InferenceOutput, String>>,
}

struct OrtWorkerBackend {
    sender: mpsc::SyncSender<WorkItem>,
}

trait InferenceBackend: Send + Sync {
    fn infer(
        &self,
        request: InferenceRequest,
        timeout: Duration,
    ) -> Result<InferenceOutput, String>;
}

impl OrtWorkerBackend {
    fn load(model_path: PathBuf) -> Result<Self, OnnxAgentError> {
        // One pending inference at most: a slow backend cannot grow an
        // unbounded queue after callers have already timed out.
        let (sender, receiver) = mpsc::sync_channel::<WorkItem>(1);
        let (ready_sender, ready_receiver) = mpsc::sync_channel(1);
        std::thread::Builder::new()
            .name("pokerlab-onnx-cpu".to_owned())
            .spawn(move || {
                let session = (|| -> Result<Session, String> {
                    let builder = Session::builder().map_err(|error| error.to_string())?;
                    let builder = builder
                        .with_intra_threads(6)
                        .map_err(|error| error.to_string())?;
                    let builder = builder
                        .with_inter_threads(1)
                        .map_err(|error| error.to_string())?;
                    let mut builder = builder
                        .with_parallel_execution(false)
                        .map_err(|error| error.to_string())?;
                    builder
                        .commit_from_file(&model_path)
                        .map_err(|error| error.to_string())
                })();
                let mut session = match session {
                    Ok(session) => {
                        let _ = ready_sender.send(Ok(()));
                        session
                    }
                    Err(error) => {
                        let _ = ready_sender.send(Err(error));
                        return;
                    }
                };
                while let Ok(work) = receiver.recv() {
                    let result =
                        run_ort(&mut session, &work.request).map_err(|error| error.to_string());
                    let _ = work.response.send(result);
                }
            })
            .map_err(|error| OnnxAgentError::Backend(error.to_string()))?;
        match ready_receiver.recv_timeout(Duration::from_secs(30)) {
            Ok(Ok(())) => Ok(Self { sender }),
            Ok(Err(error)) => Err(OnnxAgentError::Backend(error)),
            Err(_) => Err(OnnxAgentError::BackendStartupTimeout),
        }
    }
}

impl InferenceBackend for OrtWorkerBackend {
    fn infer(
        &self,
        request: InferenceRequest,
        timeout: Duration,
    ) -> Result<InferenceOutput, String> {
        let (response, receiver) = mpsc::sync_channel(1);
        self.sender
            .try_send(WorkItem { request, response })
            .map_err(|_| "ONNX Runtime worker is unavailable or busy".to_owned())?;
        receiver
            .recv_timeout(timeout)
            .map_err(|_| "ONNX Runtime inference deadline exceeded".to_owned())?
    }
}

fn run_ort(
    session: &mut Session,
    request: &InferenceRequest,
) -> Result<InferenceOutput, ort::Error> {
    let players = request
        .players
        .iter()
        .flat_map(|row| row.iter().copied())
        .collect::<Vec<_>>();
    let outputs = session.run(ort::inputs! {
        "cards" => Tensor::from_array(([1usize, CARD_SLOTS], request.cards.to_vec()))?,
        "scalars" => Tensor::from_array(([1usize, SCALAR_FEATURES], request.scalars.to_vec()))?,
        "players" => Tensor::from_array(([1usize, PLAYERS, PLAYER_FEATURES], players))?,
        "legal_mask" => Tensor::from_array(([1usize, ACTIONS], request.legal_mask.to_vec()))?,
        "hidden" => Tensor::from_array(([1usize, 1usize, HIDDEN_SIZE], request.hidden.to_vec()))?,
        "hand_reset" => Tensor::from_array(([1usize], vec![request.hand_reset]))?
    })?;
    let (_, logits_slice) = outputs["masked_logits"].try_extract_tensor::<f32>()?;
    let (_, hidden_slice) = outputs["next_hidden"].try_extract_tensor::<f32>()?;
    let logits: [f32; ACTIONS] = logits_slice
        .try_into()
        .map_err(|_| ort::Error::new("masked_logits has an unexpected shape"))?;
    let hidden: [f32; HIDDEN_SIZE] = hidden_slice
        .try_into()
        .map_err(|_| ort::Error::new("next_hidden has an unexpected shape"))?;
    if logits.iter().any(|value| !value.is_finite())
        || hidden.iter().any(|value| !value.is_finite())
    {
        return Err(ort::Error::new("ONNX output contains non-finite values"));
    }
    Ok(InferenceOutput { logits, hidden })
}

/// One isolated recurrent policy instance. Use it through
/// [`poker_engine::Bot`]; its hidden state and RNG are never shared with peers.
pub struct OnnxAgent {
    backend: Arc<dyn InferenceBackend>,
    manifest: Arc<CanonicalAgentManifest>,
    timeout: Duration,
    hidden: [f32; HIDDEN_SIZE],
    hand_number: Option<u64>,
    rng_state: u64,
    fallback: BaselineBot,
}

impl OnnxAgent {
    fn fallback(&mut self, observation: &Observation, started: Instant) -> Decision {
        let mut decision = self.fallback.decide(observation);
        decision.latency_micros = elapsed_micros_below_limit(started);
        decision
    }

    fn uniform(&mut self) -> f64 {
        self.rng_state = self.rng_state.wrapping_add(0x9e37_79b9_7f4a_7c15);
        let mut value = self.rng_state;
        value = (value ^ (value >> 30)).wrapping_mul(0xbf58_476d_1ce4_e5b9);
        value = (value ^ (value >> 27)).wrapping_mul(0x94d0_49bb_1331_11eb);
        value ^= value >> 31;
        (value as f64) / ((u64::MAX as f64) + 1.0)
    }
}

impl Bot for OnnxAgent {
    fn decide(&mut self, observation: &Observation) -> Decision {
        let started = Instant::now();
        let hand_reset = self.hand_number != Some(observation.hand_number);
        if hand_reset {
            self.hidden = [0.0; HIDDEN_SIZE];
            self.hand_number = Some(observation.hand_number);
        }
        let encoded = match encode_observation(observation, self.hidden, hand_reset) {
            Ok(encoded) => encoded,
            Err(_) => return self.fallback(observation, started),
        };
        let output = match self.backend.infer(encoded, self.timeout) {
            Ok(output) => output,
            Err(_) => return self.fallback(observation, started),
        };
        let probabilities = match masked_softmax(&output.logits, &legal_mask(observation)) {
            Some(probabilities) => probabilities,
            None => return self.fallback(observation, started),
        };
        let selected = sample_index(&probabilities, self.uniform());
        let Some(legal) = observation
            .legal_actions
            .iter()
            .find(|legal| action_index(legal.bucket) == Some(selected))
        else {
            return self.fallback(observation, started);
        };
        self.hidden = output.hidden;
        let distribution = observation
            .legal_actions
            .iter()
            .filter_map(|legal| {
                let index = action_index(legal.bucket)?;
                (probabilities[index] > 0.0).then_some(ActionProbability {
                    bucket: legal.bucket,
                    probability: probabilities[index],
                })
            })
            .collect();
        Decision {
            schema_version: SCHEMA_VERSION,
            action: legal.action,
            bucket: legal.bucket,
            probabilities: distribution,
            latency_micros: elapsed_micros_below_limit(started),
            model_hash: self.manifest.model_sha256.clone(),
        }
    }
}

fn elapsed_micros_below_limit(started: Instant) -> u64 {
    u64::try_from(started.elapsed().as_micros())
        .unwrap_or(u64::MAX)
        .min(1_999_999)
}

fn action_index(bucket: ActionBucket) -> Option<usize> {
    Some(match bucket {
        ActionBucket::Fold => 0,
        ActionBucket::CheckCall => 1,
        ActionBucket::RaiseMin => 2,
        ActionBucket::Pot33 => 3,
        ActionBucket::Pot50 => 4,
        ActionBucket::Pot75 => 5,
        ActionBucket::Pot100 => 6,
        ActionBucket::Pot150 => 7,
        ActionBucket::Pot200 => 8,
        ActionBucket::AllIn => 9,
        ActionBucket::Custom => return None,
    })
}

fn legal_mask(observation: &Observation) -> [bool; ACTIONS] {
    let mut mask = [false; ACTIONS];
    for legal in &observation.legal_actions {
        if let Some(index) = action_index(legal.bucket) {
            mask[index] = true;
        }
    }
    mask
}

fn masked_softmax(logits: &[f32; ACTIONS], legal: &[bool; ACTIONS]) -> Option<[f32; ACTIONS]> {
    let maximum = logits
        .iter()
        .zip(legal)
        .filter_map(|(value, allowed)| allowed.then_some(*value as f64))
        .reduce(f64::max)?;
    let mut weights = [0.0f64; ACTIONS];
    let mut total = 0.0;
    for index in 0..ACTIONS {
        if legal[index] {
            weights[index] = ((logits[index] as f64) - maximum).exp();
            total += weights[index];
        }
    }
    if !total.is_finite() || total <= 0.0 {
        return None;
    }
    let mut probabilities = [0.0f32; ACTIONS];
    for index in 0..ACTIONS {
        probabilities[index] = (weights[index] / total) as f32;
    }
    Some(probabilities)
}

fn sample_index(probabilities: &[f32; ACTIONS], draw: f64) -> usize {
    let mut cumulative = 0.0f64;
    let mut last_positive = 1usize;
    for (index, probability) in probabilities.iter().enumerate() {
        if *probability > 0.0 {
            last_positive = index;
            cumulative += f64::from(*probability);
            if draw < cumulative {
                return index;
            }
        }
    }
    last_positive
}

fn encode_observation(
    observation: &Observation,
    hidden: [f32; HIDDEN_SIZE],
    hand_reset: bool,
) -> Result<InferenceRequest, &'static str> {
    if observation.schema_version != SCHEMA_VERSION
        || observation.preset_id != RULESET_ID
        || observation.hand_number == 0
        || observation.acting_seat >= PLAYERS
        || observation.players.len() != PLAYERS
        || observation.board.len() > 5
    {
        return Err("observation contract");
    }
    let seats = observation
        .players
        .iter()
        .map(|player| player.seat)
        .collect::<HashSet<_>>();
    if seats.len() != PLAYERS || !(0..PLAYERS).all(|seat| seats.contains(&seat)) {
        return Err("seat contract");
    }
    let mut by_seat = observation.players.iter().collect::<Vec<_>>();
    by_seat.sort_by_key(|player| player.seat);
    let total_chips = by_seat
        .iter()
        .map(|player| player.stack.saturating_add(player.total_contribution))
        .sum::<u64>()
        .max(1) as f64;
    let big_blind = observation.big_blind.max(1) as f64;
    let hero = observation.acting_seat;
    let hero_player = by_seat[hero];
    if hero_player.state != SeatState::InHand || hero_player.stack == 0 {
        return Err("acting seat contract");
    }
    let effective_stack = by_seat
        .iter()
        .filter(|player| player.seat != hero && player.state != SeatState::Eliminated)
        .map(|player| player.stack)
        .max()
        .unwrap_or(hero_player.stack)
        .min(hero_player.stack);
    let board_count = observation.board.len();
    let street_index = match board_count {
        0 => 0,
        3 => 1,
        4 => 2,
        5 => 3,
        _ => return Err("board contract"),
    };
    let prize_pool = observation.payouts.iter().sum::<u64>().max(1) as f64;
    let first = observation.payouts.first().copied().unwrap_or(0) as f64;
    let second = observation.payouts.get(1).copied().unwrap_or(0) as f64;
    let stacks = by_seat
        .iter()
        .map(|player| player.stack as f64)
        .collect::<Vec<_>>();
    let mean_stack = stacks.iter().sum::<f64>() / PLAYERS as f64;
    let stack_stddev = (stacks
        .iter()
        .map(|stack| (stack - mean_stack).powi(2))
        .sum::<f64>()
        / PLAYERS as f64)
        .sqrt();
    let total_commitment = by_seat
        .iter()
        .map(|player| player.total_contribution)
        .sum::<u64>() as f64;
    let last = observation.action_history.last();
    let last_action = last
        .map(|record| history_action(record.action))
        .unwrap_or(0) as f64;
    let last_amount = last.map(|record| record.bet_to).unwrap_or(0) as f64;
    let active_count = by_seat
        .iter()
        .filter(|player| player.state != SeatState::Eliminated)
        .count();
    let all_in_count = by_seat
        .iter()
        .filter(|player| player.state == SeatState::AllIn)
        .count();
    let min_raise = observation
        .minimum_raise_to
        .unwrap_or(observation.maximum_raise_to) as f64;
    let scalars_f64 = [
        observation.pot as f64 / total_chips,
        observation.to_call as f64 / total_chips,
        min_raise / total_chips,
        hero_player.stack as f64 / total_chips,
        hero_player.total_contribution as f64 / total_chips,
        observation.small_blind as f64 / total_chips,
        observation.big_blind as f64 / total_chips,
        observation.pot as f64 / big_blind,
        observation.to_call as f64 / big_blind,
        hero_player.stack as f64 / big_blind,
        effective_stack as f64 / big_blind,
        active_count as f64 / PLAYERS as f64,
        active_count as f64 / PLAYERS as f64,
        all_in_count as f64 / PLAYERS as f64,
        ((observation.button + PLAYERS - hero) % PLAYERS) as f64 / PLAYERS as f64,
        (observation.hand_number as f64).ln_1p() / 10.0,
        (((observation.hand_number - 1) / 12) as f64).ln_1p() / 5.0,
        board_count as f64 / 5.0,
        f64::from(street_index == 0),
        f64::from(street_index == 1),
        f64::from(street_index == 2),
        f64::from(street_index == 3),
        first / prize_pool,
        second / prize_pool,
        first / second.max(1.0),
        mean_stack / total_chips,
        stack_stddev / total_chips,
        total_commitment / total_chips,
        observation.action_history.len().min(64) as f64 / 64.0,
        last_action / 9.0,
        last_amount / total_chips,
        1.0,
    ];
    let scalars = scalars_f64.map(|value| value as f32);
    if scalars.iter().any(|value| !value.is_finite()) {
        return Err("non-finite scalar");
    }

    let mut players = [[0.0f32; PLAYER_FEATURES]; PLAYERS];
    for (relative, output) in players.iter_mut().enumerate() {
        let seat = (hero + relative) % PLAYERS;
        let player = by_seat[seat];
        let angle = 2.0 * std::f64::consts::PI * relative as f64 / PLAYERS as f64;
        *output = [
            (player.stack as f64 / total_chips) as f32,
            (player.total_contribution as f64 / total_chips) as f32,
            f32::from(player.state != SeatState::Eliminated),
            f32::from(player.state == SeatState::AllIn),
            angle.sin() as f32,
            angle.cos() as f32,
            f32::from(seat == observation.button),
            f32::from(seat == hero),
        ];
    }
    let cards = canonical_cards(observation)?;
    let legal_mask = legal_mask(observation);
    if !legal_mask.iter().any(|allowed| *allowed) {
        return Err("empty legal mask");
    }
    Ok(InferenceRequest {
        cards,
        scalars,
        players,
        legal_mask,
        hidden,
        hand_reset,
    })
}

fn canonical_cards(observation: &Observation) -> Result<[i64; CARD_SLOTS], &'static str> {
    let known = observation
        .hero_hole_cards
        .iter()
        .copied()
        .chain(observation.board.iter().copied())
        .collect::<Vec<_>>();
    let mut seen_cards = HashSet::new();
    let mut suit_map = [None; 4];
    let mut next_suit = 0i64;
    let mut cards = [UNKNOWN_CARD; CARD_SLOTS];
    for (index, card) in known.into_iter().enumerate() {
        if !seen_cards.insert(card.index()) {
            return Err("duplicate known card");
        }
        let rank = i64::from(card.index() % 13);
        let suit = usize::from(card.index() / 13);
        let canonical_suit = *suit_map[suit].get_or_insert_with(|| {
            let value = next_suit;
            next_suit += 1;
            value
        });
        cards[index] = canonical_suit * 13 + rank;
    }
    Ok(cards)
}

fn history_action(action: PlayerAction) -> usize {
    match action {
        PlayerAction::Fold => 0,
        PlayerAction::Check | PlayerAction::Call => 1,
        PlayerAction::RaiseTo(_) => 2,
    }
}

fn sha256_file(path: &Path) -> Result<String, std::io::Error> {
    let mut file = File::open(path)?;
    let mut digest = Sha256::new();
    // Keep the 1 MiB streaming buffer off the Windows main-thread stack.
    let mut buffer = vec![0u8; 1024 * 1024];
    loop {
        let read = file.read(&mut buffer)?;
        if read == 0 {
            break;
        }
        digest.update(&buffer[..read]);
    }
    Ok(format!("{:x}", digest.finalize()))
}

fn sha256_bytes(bytes: &[u8]) -> String {
    format!("{:x}", Sha256::digest(bytes))
}

#[cfg(test)]
mod tests {
    use super::*;
    use poker_engine::{
        BaselineBot, Card, LegalAction, ObservedPlayer, Tournament, TournamentConfig,
    };

    fn smoke_manifest() -> CanonicalAgentManifest {
        let root = Path::new(env!("CARGO_MANIFEST_DIR")).join("../..");
        let path = root.join("models/ppo_sng6_gru_untrained_smoke_v1.manifest.json");
        serde_json::from_slice(&std::fs::read(path).unwrap()).unwrap()
    }

    fn observation(seed: u64) -> Observation {
        let mut tournament = Tournament::new(
            TournamentConfig::default(),
            (0..6).map(|seat| format!("P{seat}")).collect(),
            seed,
        )
        .unwrap();
        tournament.start_next_hand().unwrap();
        tournament
            .observation(tournament.current_actor().unwrap())
            .unwrap()
    }

    fn python_reference_observation() -> Observation {
        let stacks = [1480, 1470, 1500, 1500, 1500, 1500];
        let committed = [20, 30, 0, 0, 0, 0];
        let players = (0..6)
            .map(|seat| ObservedPlayer {
                seat,
                name: format!("P{seat}"),
                stack: stacks[seat],
                state: SeatState::InHand,
                street_contribution: committed[seat],
                total_contribution: committed[seat],
                is_button: seat == 5,
            })
            .collect();
        let raises = [
            (ActionBucket::RaiseMin, 60, false),
            (ActionBucket::Pot75, 75, false),
            (ActionBucket::Pot100, 90, false),
            (ActionBucket::Pot150, 120, false),
            (ActionBucket::Pot200, 150, false),
            (ActionBucket::AllIn, 1500, true),
        ];
        let mut legal_actions = vec![
            LegalAction {
                bucket: ActionBucket::Fold,
                action: PlayerAction::Fold,
                amount_to: None,
                is_all_in: false,
            },
            LegalAction {
                bucket: ActionBucket::CheckCall,
                action: PlayerAction::Call,
                amount_to: Some(30),
                is_all_in: false,
            },
        ];
        legal_actions.extend(raises.map(|(bucket, total, is_all_in)| LegalAction {
            bucket,
            action: PlayerAction::RaiseTo(total),
            amount_to: Some(total),
            is_all_in,
        }));
        Observation {
            schema_version: SCHEMA_VERSION,
            preset_id: RULESET_ID.to_owned(),
            hand_number: 1,
            acting_seat: 0,
            hero_hole_cards: [Card::from_index(0).unwrap(), Card::from_index(13).unwrap()],
            board: [1, 15, 29]
                .map(|index| Card::from_index(index).unwrap())
                .to_vec(),
            street: poker_engine::Street::Flop,
            button: 5,
            small_blind_seat: 0,
            big_blind_seat: 1,
            small_blind: 10,
            big_blind: 20,
            pot: 50,
            current_bet: 30,
            to_call: 10,
            minimum_raise_to: Some(60),
            maximum_raise_to: 1500,
            players_remaining: 6,
            payouts: vec![390, 210],
            players,
            legal_actions,
            action_history: Vec::new(),
        }
    }

    #[test]
    fn encoder_matches_v1_shapes_relative_seats_and_suit_canonicalization() {
        let original = observation(17);
        let encoded = encode_observation(&original, [0.0; HIDDEN_SIZE], true).unwrap();
        assert_eq!(encoded.cards.len(), CARD_SLOTS);
        assert_eq!(encoded.scalars.len(), SCALAR_FEATURES);
        assert_eq!(encoded.players.len(), PLAYERS);
        assert_eq!(encoded.players[0][7], 1.0);
        assert!(encoded.legal_mask[1]);

        let mut permuted = original.clone();
        let suit_permutation = [2u8, 0, 3, 1];
        for card in permuted
            .hero_hole_cards
            .iter_mut()
            .chain(permuted.board.iter_mut())
        {
            let rank = card.index() % 13;
            let suit = card.index() / 13;
            *card = poker_engine::Card::from_index(suit_permutation[suit as usize] * 13 + rank)
                .unwrap();
        }
        assert_eq!(
            encoded.cards,
            encode_observation(&permuted, [0.0; HIDDEN_SIZE], true)
                .unwrap()
                .cards
        );
    }

    #[test]
    fn encoder_matches_python_observation_v1_reference_fixture() {
        let encoded =
            encode_observation(&python_reference_observation(), [0.0; HIDDEN_SIZE], true).unwrap();
        assert_eq!(encoded.cards, [0, 13, 1, 15, 29, 52, 52]);
        assert_eq!(
            encoded.legal_mask,
            [true, true, true, false, false, true, true, true, true, true]
        );
        let expected = [
            0.0055555556,
            0.0011111111,
            0.006_666_667,
            0.16444445,
            0.0022222223,
            0.0011111111,
            0.0022222223,
            2.5,
            0.5,
            74.0,
            74.0,
            1.0,
            1.0,
            0.0,
            0.8333333,
            0.06931472,
            0.0,
            0.6,
            0.0,
            1.0,
            0.0,
            0.0,
            0.65,
            0.35,
            1.8571428,
            0.16574074,
            0.0013481685,
            0.0055555556,
            0.0,
            0.0,
            0.0,
            1.0,
        ];
        for (actual, expected) in encoded.scalars.iter().zip(expected) {
            assert!((actual - expected).abs() < 1.0e-6, "{actual} != {expected}");
        }
        assert_eq!(
            encoded.players[0],
            [0.16444445, 0.0022222223, 1.0, 0.0, 0.0, 1.0, 0.0, 1.0]
        );
        assert!((encoded.players[1][4] - 0.8660254).abs() < 1.0e-6);
        assert!((encoded.players[1][5] - 0.5).abs() < 1.0e-6);
        assert_eq!(encoded.players[5][6], 1.0);
    }

    #[test]
    fn deterministic_sampling_never_selects_a_masked_action() {
        let logits = [0.5, 0.1, 9.0, -1.0, 4.0, 3.0, 2.0, 1.0, 0.0, -2.0];
        let legal = [
            true, true, false, false, false, false, false, false, false, false,
        ];
        let probabilities = masked_softmax(&logits, &legal).unwrap();
        for index in 0..100 {
            let selected = sample_index(&probabilities, index as f64 / 100.0);
            assert!(legal[selected]);
        }
    }

    #[test]
    fn inference_deadline_falls_back_to_a_legal_decision() {
        let (sender, receiver) = mpsc::sync_channel::<WorkItem>(1);
        std::thread::spawn(move || {
            if let Ok(work) = receiver.recv() {
                std::thread::sleep(Duration::from_millis(500));
                drop(work);
            }
        });
        let manifest = Arc::new(smoke_manifest());
        let onnx_hash = manifest.model_sha256.clone();
        let mut agent = OnnxAgent {
            backend: Arc::new(OrtWorkerBackend { sender }),
            manifest,
            timeout: Duration::from_millis(5),
            hidden: [0.0; HIDDEN_SIZE],
            hand_number: None,
            rng_state: 41,
            fallback: BaselineBot::new(BaselineStyle::Tag, 42),
        };
        let observation = observation(47);
        let started = Instant::now();
        let decision = agent.decide(&observation);

        assert!(started.elapsed() < Duration::from_millis(250));
        assert!(decision.validate_for(&observation).is_ok());
        assert_eq!(
            decision.model_hash,
            poker_engine::baseline_model_hash(BaselineStyle::Tag)
        );
        assert_ne!(decision.model_hash, onnx_hash);
        assert!(agent.hidden.iter().all(|value| *value == 0.0));
    }

    #[test]
    fn smoke_manifest_and_model_hash_are_verified() {
        let root = Path::new(env!("CARGO_MANIFEST_DIR")).join("../..");
        let model = root.join("models/ppo_sng6_gru_untrained_smoke_v1.onnx");
        let manifest = root.join("models/ppo_sng6_gru_untrained_smoke_v1.manifest.json");
        let parsed: CanonicalAgentManifest =
            serde_json::from_slice(&std::fs::read(&manifest).unwrap()).unwrap();
        parsed.validate(&model).unwrap();
        assert_eq!(sha256_file(&model).unwrap(), parsed.model_sha256);
        assert_eq!(parsed.artifact_status, "untrained_smoke");
        assert!(!parsed.trained());
    }

    #[test]
    fn trained_candidate_requires_verified_training_checkpoint() {
        let root = Path::new(env!("CARGO_MANIFEST_DIR")).join("../..");
        let model = root.join("models/ppo_sng6_gru_untrained_smoke_v1.onnx");
        let mut manifest = smoke_manifest();
        manifest.artifact_status = "trained_candidate".to_owned();
        manifest.training["trained"] = json!(true);
        assert!(matches!(
            manifest.validate(&model),
            Err(OnnxAgentError::InvalidManifest(
                "trained_candidate provenance"
            ))
        ));
        manifest.verification["training_checkpoint_verified"] = json!(true);
        manifest.validate(&model).unwrap();
    }

    #[test]
    fn real_onnx_cpu_smoke_is_reproducible_and_keeps_hidden_per_seat() {
        let root = Path::new(env!("CARGO_MANIFEST_DIR")).join("../..");
        let model = root.join("models/ppo_sng6_gru_untrained_smoke_v1.onnx");
        let manifest = root.join("models/ppo_sng6_gru_untrained_smoke_v1.manifest.json");
        let factory = OnnxAgentFactory::load(&model, &manifest, Duration::from_millis(500))
            .expect("checked-in ONNX smoke artifact must load on CPU");
        let status = factory.status();
        assert!(status.available);
        assert_eq!(status.artifact_status.as_deref(), Some("untrained_smoke"));
        assert!(!status.trained);
        assert_eq!(status.strength_label, "experimental");

        let observation = observation(23);
        let mut first = factory.create_agent(99, BaselineStyle::Tag);
        let mut second = factory.create_agent(99, BaselineStyle::Tag);
        let first_decision = first.decide(&observation);
        let second_decision = second.decide(&observation);
        assert!(first_decision.validate_for(&observation).is_ok());
        assert_eq!(first_decision.action, second_decision.action);
        assert_eq!(first_decision.probabilities, second_decision.probabilities);
        assert_eq!(first.hidden, second.hidden);
        assert!(first.hidden.iter().any(|value| *value != 0.0));

        let untouched = factory.create_agent(100, BaselineStyle::Lag);
        assert!(untouched.hidden.iter().all(|value| *value == 0.0));

        let mut next_hand = observation.clone();
        next_hand.hand_number += 1;
        let rng_after_first = first.rng_state;
        let reset_decision = first.decide(&next_hand);
        let mut fresh = factory.create_agent(0, BaselineStyle::Tag);
        fresh.rng_state = rng_after_first;
        let fresh_decision = fresh.decide(&next_hand);
        assert_eq!(reset_decision.action, fresh_decision.action);
        assert_eq!(reset_decision.probabilities, fresh_decision.probabilities);
        assert_eq!(first.hidden, fresh.hidden);
    }

    #[test]
    fn baseline_observation_contains_no_opponent_private_cards() {
        let observation = observation(19);
        let encoded = encode_observation(&observation, [0.0; HIDDEN_SIZE], true).unwrap();
        assert_eq!(
            encoded
                .cards
                .iter()
                .filter(|card| **card != UNKNOWN_CARD)
                .count(),
            2
        );
        let mut bot = BaselineBot::new(BaselineStyle::Tag, 1);
        let decision = bot.decide(&observation);
        assert!(decision.validate_for(&observation).is_ok());
    }
}
