use std::collections::HashMap;
use std::path::PathBuf;
use std::sync::{Arc, Mutex};
use std::time::Duration;

use poker_engine::{
    baseline_model_hash, BaselineBot, BaselineStyle, Bot, CompletedBetting, EngineError,
    PlayerAction, Tournament, TournamentConfig, TournamentStatus,
};
use poker_eval::{AgentManifest, SqliteStore, StorageError};
use rand::rngs::OsRng;
use rand::RngCore;
use thiserror::Error;
use tokio::sync::{broadcast, RwLock, Semaphore};

use crate::friends::Friends;
use crate::model::{AgentSelection, ServerEvent, TournamentMode};
use crate::model_status::{
    ModelView, OnnxModelStatus, ACTION_SCHEMA_VERSION, FEATURE_SCHEMA_VERSION,
};
use crate::policy_agent::{ModelAgent, ModelFactory};
use crate::table::TableTracker;

pub const DEFAULT_DATABASE_PATH: &str = r"D:\PokerBotData\pokerlab.sqlite";
pub const DEFAULT_LISTEN_ADDRESS: &str = "127.0.0.1:3030";
pub const DEFAULT_ALLOWED_ORIGIN: &str = "http://127.0.0.1:3000";
/// Where friends reach a table that the owner opened for them.
pub const DEFAULT_FRIENDS_PORT: u16 = 3031;
pub const DEFAULT_ONNX_MODEL_PATH: &str = "models/sng6_selfplay_v1.onnx";
pub const DEFAULT_ONNX_MANIFEST_PATH: &str = "models/sng6_selfplay_v1.manifest.json";
pub const ABSOLUTE_MAX_EVALUATION_TOURNAMENTS: u32 = 1_000;
pub const ABSOLUTE_MAX_BOOTSTRAP_ITERATIONS: u32 = 20_000;
/// How long a bot may think about a river before its network plays it. A river has a limit of
/// work as well, which is what counts: this is only for a computer that is much slower, or
/// very busy.
const RIVER_TIME: Duration = Duration::from_secs(3);

#[derive(Clone)]
pub struct ServerConfig {
    pub database_path: PathBuf,
    pub static_directory: Option<PathBuf>,
    pub max_evaluation_tournaments: u32,
    pub max_bootstrap_iterations: u32,
    pub max_actions_per_tournament: usize,
    /// The one browser origin allowed to call the local API.
    pub allowed_origin: String,
    /// Ephemeral bearer secret. Set `POKERLAB_AUTH_TOKEN` to coordinate it
    /// with a launcher; otherwise a cryptographically random value is used.
    pub auth_token: String,
    pub onnx_enabled: bool,
    pub onnx_model_path: PathBuf,
    pub onnx_manifest_path: PathBuf,
    /// Port of the table for friends, which listens only while one is open.
    pub friends_port: u16,
    /// Whether that table answers on the private addresses of this computer's
    /// networks. Without it, only on this computer.
    pub friends_lan: bool,
}

impl std::fmt::Debug for ServerConfig {
    fn fmt(&self, formatter: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        formatter
            .debug_struct("ServerConfig")
            .field("database_path", &self.database_path)
            .field("static_directory", &self.static_directory)
            .field(
                "max_evaluation_tournaments",
                &self.max_evaluation_tournaments,
            )
            .field("max_bootstrap_iterations", &self.max_bootstrap_iterations)
            .field(
                "max_actions_per_tournament",
                &self.max_actions_per_tournament,
            )
            .field("allowed_origin", &self.allowed_origin)
            .field("auth_token", &"[redacted]")
            .field("onnx_enabled", &self.onnx_enabled)
            .field("onnx_model_path", &self.onnx_model_path)
            .field("onnx_manifest_path", &self.onnx_manifest_path)
            .field("friends_port", &self.friends_port)
            .field("friends_lan", &self.friends_lan)
            .finish()
    }
}

impl Default for ServerConfig {
    fn default() -> Self {
        Self {
            database_path: PathBuf::from(DEFAULT_DATABASE_PATH),
            static_directory: Some(PathBuf::from("web-dist")),
            max_evaluation_tournaments: 100,
            max_bootstrap_iterations: 10_000,
            max_actions_per_tournament: 200_000,
            allowed_origin: DEFAULT_ALLOWED_ORIGIN.to_owned(),
            auth_token: generate_auth_token(),
            onnx_enabled: true,
            onnx_model_path: PathBuf::from(DEFAULT_ONNX_MODEL_PATH),
            onnx_manifest_path: PathBuf::from(DEFAULT_ONNX_MANIFEST_PATH),
            friends_port: DEFAULT_FRIENDS_PORT,
            friends_lan: true,
        }
    }
}

impl ServerConfig {
    pub fn from_env() -> Self {
        let mut config = Self::default();
        if let Some(path) = std::env::var_os("POKERLAB_DB_PATH") {
            config.database_path = PathBuf::from(path);
        }
        if let Some(path) = std::env::var_os("POKERLAB_WEB_DIST") {
            config.static_directory = Some(PathBuf::from(path));
        }
        if let Ok(value) = std::env::var("POKERLAB_ALLOWED_ORIGIN") {
            config.allowed_origin = value;
        }
        if let Ok(value) = std::env::var("POKERLAB_AUTH_TOKEN") {
            config.auth_token = value;
        }
        if let Ok(value) = std::env::var("POKERLAB_ONNX_ENABLED") {
            config.onnx_enabled = matches!(value.as_str(), "1" | "true" | "TRUE" | "yes");
        }
        if let Some(path) = std::env::var_os("POKERLAB_ONNX_MODEL_PATH") {
            config.onnx_model_path = PathBuf::from(path);
        }
        if let Some(path) = std::env::var_os("POKERLAB_ONNX_MANIFEST_PATH") {
            config.onnx_manifest_path = PathBuf::from(path);
        }
        if let Ok(value) = std::env::var("POKERLAB_FRIENDS_PORT") {
            if let Ok(port) = value.parse::<u16>() {
                config.friends_port = port;
            }
        }
        if let Ok(value) = std::env::var("POKERLAB_FRIENDS_LAN") {
            config.friends_lan = matches!(value.as_str(), "1" | "true" | "TRUE" | "yes");
        }
        if let Ok(value) = std::env::var("POKERLAB_MAX_EVALUATION_TOURNAMENTS") {
            if let Ok(parsed) = value.parse::<u32>() {
                config.max_evaluation_tournaments =
                    parsed.clamp(1, ABSOLUTE_MAX_EVALUATION_TOURNAMENTS);
            }
        }
        if let Ok(value) = std::env::var("POKERLAB_MAX_BOOTSTRAP_ITERATIONS") {
            if let Ok(parsed) = value.parse::<u32>() {
                config.max_bootstrap_iterations =
                    parsed.clamp(1, ABSOLUTE_MAX_BOOTSTRAP_ITERATIONS);
            }
        }
        config
    }
}

#[derive(Debug, Error)]
pub enum ServerInitError {
    #[error("could not create database directory: {0}")]
    CreateDatabaseDirectory(#[source] std::io::Error),
    #[error("could not initialize evaluation database: {0}")]
    Storage(#[from] StorageError),
    #[error("POKERLAB_ALLOWED_ORIGIN must be one exact loopback http(s) origin")]
    InvalidAllowedOrigin,
    #[error("POKERLAB_AUTH_TOKEN must contain 32-256 URL-safe ASCII characters")]
    InvalidAuthToken,
}

#[derive(Clone)]
pub struct AppState {
    pub(crate) tournaments: Arc<RwLock<HashMap<String, Arc<Mutex<ManagedTournament>>>>>,
    pub(crate) events: broadcast::Sender<ServerEvent>,
    pub(crate) store: Arc<Mutex<SqliteStore>>,
    pub(crate) evaluation_gate: Arc<Semaphore>,
    pub(crate) database_schema_version: u32,
    pub(crate) config: ServerConfig,
    pub(crate) onnx_factory: Option<ModelFactory>,
    pub(crate) model: Arc<ModelView>,
    /// The table that friends join from their own devices, while one is open.
    pub(crate) friends: Arc<Friends>,
}

impl AppState {
    pub fn open(config: ServerConfig) -> Result<Self, ServerInitError> {
        if let Some(parent) = config.database_path.parent() {
            std::fs::create_dir_all(parent).map_err(ServerInitError::CreateDatabaseDirectory)?;
        }
        let store = SqliteStore::open(&config.database_path)?;
        Self::with_store(config, store)
    }

    pub fn in_memory(mut config: ServerConfig) -> Result<Self, ServerInitError> {
        config.database_path = PathBuf::from(":memory:");
        let store = SqliteStore::open_in_memory()?;
        Self::with_store(config, store)
    }

    fn with_store(config: ServerConfig, store: SqliteStore) -> Result<Self, ServerInitError> {
        if !valid_allowed_origin(&config.allowed_origin) {
            return Err(ServerInitError::InvalidAllowedOrigin);
        }
        if !valid_auth_token(&config.auth_token) {
            return Err(ServerInitError::InvalidAuthToken);
        }
        let database_schema_version = store.schema_version()?;
        let (onnx_factory, model) = if config.onnx_enabled {
            match ModelFactory::load(&config.onnx_model_path, &config.onnx_manifest_path) {
                Ok(factory) => {
                    let factory = factory.with_river_time(RIVER_TIME);
                    let view = factory.view();
                    (Some(factory), view)
                }
                Err(error) => {
                    tracing::warn!(%error, "the configured model is not available");
                    (None, OnnxModelStatus::unavailable(&error).into())
                }
            }
        } else {
            (None, OnnxModelStatus::disabled().into())
        };
        let (events, _) = broadcast::channel(256);
        Ok(Self {
            tournaments: Arc::new(RwLock::new(HashMap::new())),
            events,
            store: Arc::new(Mutex::new(store)),
            evaluation_gate: Arc::new(Semaphore::new(1)),
            database_schema_version,
            config,
            onnx_factory,
            model: Arc::new(model),
            friends: Arc::default(),
        })
    }
}

fn generate_auth_token() -> String {
    let mut bytes = [0u8; 32];
    OsRng.fill_bytes(&mut bytes);
    bytes.iter().map(|byte| format!("{byte:02x}")).collect()
}

fn valid_auth_token(token: &str) -> bool {
    (32..=256).contains(&token.len())
        && token
            .bytes()
            .all(|byte| byte.is_ascii_alphanumeric() || matches!(byte, b'-' | b'.' | b'_' | b'~'))
}

fn valid_allowed_origin(origin: &str) -> bool {
    let Ok(uri) = origin.parse::<axum::http::Uri>() else {
        return false;
    };
    let (Some(scheme @ ("http" | "https")), Some(authority)) = (uri.scheme_str(), uri.authority())
    else {
        return false;
    };
    // Compared byte by byte with what a browser sends, so any other spelling of the
    // same address would match nothing: a final slash, capitals or the usual port.
    let port = match (scheme, authority.port_u16()) {
        ("http", Some(80)) | ("https", Some(443)) | (_, None) => String::new(),
        (_, Some(port)) => format!(":{port}"),
    };
    let host = authority.host().to_ascii_lowercase();
    if origin != format!("{scheme}://{host}{port}") {
        return false;
    }
    let address = host.trim_start_matches('[').trim_end_matches(']');
    host == "localhost"
        || address
            .parse::<std::net::IpAddr>()
            .is_ok_and(|ip| ip.is_loopback() && ip.to_string() == address)
}

pub(crate) const SEATS: usize = 6;
const LONGEST_NAME: usize = 20;
const BOT_NAMES: [&str; SEATS] = ["Atlas", "Vega", "Nova", "Orion", "Lyra", "Sol"];
/// Scripted opponents of the `baseline` selection, by seat.
pub(crate) const BASELINE_STYLES: [BaselineStyle; SEATS] = [
    BaselineStyle::Tag,
    BaselineStyle::Lag,
    BaselineStyle::Nit,
    BaselineStyle::CallingStation,
    BaselineStyle::Random,
    BaselineStyle::Shove,
];
/// Plays for a model that fails to answer.
pub(crate) const SUBSTITUTE_STYLE: BaselineStyle = BaselineStyle::Tag;

/// Checks the names of the people at the table. Nobody listed means one
/// person without a name.
pub(crate) fn player_names(requested: &[String]) -> Result<Vec<String>, String> {
    if requested.is_empty() {
        return Ok(vec!["Tú".to_owned()]);
    }
    if requested.len() > SEATS {
        return Err(format!("La mesa tiene {SEATS} asientos."));
    }
    let seats = human_seats(requested.len());
    let mut taken: Vec<String> = BOT_NAMES
        .iter()
        .enumerate()
        .filter(|(seat, _)| !seats.contains(seat))
        .map(|(_, bot)| bot.to_lowercase())
        .collect();
    let mut names = Vec::with_capacity(requested.len());
    for name in requested {
        let name = name.trim();
        if name.is_empty() || name.chars().any(char::is_control) {
            return Err("Cada jugador necesita un nombre.".to_owned());
        }
        if name.chars().count() > LONGEST_NAME {
            return Err(format!(
                "Los nombres pueden tener hasta {LONGEST_NAME} caracteres."
            ));
        }
        if taken.contains(&name.to_lowercase()) {
            return Err(format!("El nombre {name} ya está en uso en la mesa."));
        }
        taken.push(name.to_lowercase());
        names.push(name.to_owned());
    }
    Ok(names)
}

/// Seats for the given number of people, spread around the table.
fn human_seats(people: usize) -> Vec<usize> {
    (0..people).map(|index| index * SEATS / people).collect()
}

pub(crate) struct ManagedTournament {
    pub id: String,
    pub mode: TournamentMode,
    pub agent_selection: AgentSelection,
    pub agent_label: String,
    pub seed: u64,
    /// Seats played by a person. Everyone else is a bot.
    pub humans: Vec<usize>,
    pub tournament: Tournament,
    /// What the whole table has seen so far.
    pub table: TableTracker,
    pub decision_revision: u64,
    pub agent_manifest_hashes: Vec<Option<String>>,
    /// Every policy that can actually produce a decision for each seat. ONNX
    /// seats include the explicit legal baseline fallback identity.
    pub agent_manifests: Vec<Vec<AgentManifest>>,
    pub completion_persisted: bool,
    /// Bot decisions that the substitute took because the model failed.
    pub fallback_decisions: u64,
    model_hash: Option<String>,
    bots: Vec<Option<LocalBot>>,
}

pub(crate) enum LocalBot {
    Baseline(BaselineBot),
    Model(Box<ModelAgent>),
}

impl Bot for LocalBot {
    fn decide(&mut self, observation: &poker_engine::Observation) -> poker_engine::Decision {
        match self {
            Self::Baseline(bot) => bot.decide(observation),
            Self::Model(bot) => bot.decide(observation),
        }
    }

    fn hand_completed(&mut self, betting: &CompletedBetting<'_>) {
        match self {
            Self::Baseline(bot) => bot.hand_completed(betting),
            Self::Model(bot) => bot.hand_completed(betting),
        }
    }
}

impl ManagedTournament {
    /// `people` must come from [`player_names`]; it is ignored in auto mode.
    pub fn new(
        id: String,
        mode: TournamentMode,
        seed: u64,
        selection: AgentSelection,
        model: Option<&ModelFactory>,
        people: &[String],
    ) -> Result<Self, EngineError> {
        let people = match mode {
            TournamentMode::Human => people,
            TournamentMode::Auto => &[],
        };
        let humans = human_seats(people.len());
        let mut names = BOT_NAMES.map(str::to_owned).to_vec();
        for (seat, person) in humans.iter().zip(people) {
            names[*seat] = person.clone();
        }
        let tournament = Tournament::new(TournamentConfig::default(), names, seed)?;
        let model = match selection {
            AgentSelection::Baseline => None,
            AgentSelection::Trained => Some(model.ok_or_else(|| {
                EngineError::InvalidConfig("requested ONNX model is unavailable".to_owned())
            })?),
        };
        let mut agent_manifest_hashes = Vec::with_capacity(SEATS);
        let mut agent_manifests = Vec::with_capacity(SEATS);
        let mut bots = Vec::with_capacity(SEATS);
        for (seat, style) in BASELINE_STYLES.into_iter().enumerate() {
            if humans.contains(&seat) {
                agent_manifest_hashes.push(None);
                agent_manifests.push(Vec::new());
                bots.push(None);
                continue;
            }
            let bot_seed = seed ^ (seat as u64 + 1).wrapping_mul(0x9e37_79b9_7f4a_7c15);
            if let Some(factory) = model {
                agent_manifest_hashes.push(Some(factory.manifest_hash().to_owned()));
                agent_manifests.push(vec![
                    factory.storage_manifest(),
                    baseline_storage_manifest(SUBSTITUTE_STYLE),
                ]);
                bots.push(Some(LocalBot::Model(Box::new(
                    factory.create_agent(bot_seed, SUBSTITUTE_STYLE),
                ))));
            } else {
                let manifest = baseline_storage_manifest(style);
                let manifest_hash = manifest
                    .canonical_hash_sha256()
                    .map_err(|error| EngineError::Serialization(error.to_string()))?;
                agent_manifest_hashes.push(Some(manifest_hash));
                agent_manifests.push(vec![manifest]);
                bots.push(Some(LocalBot::Baseline(BaselineBot::new(style, bot_seed))));
            }
        }
        let status = model.map(ModelFactory::status);
        let agent_label = status.as_ref().map_or_else(
            || "baseline".to_owned(),
            |status| {
                format!(
                    "{}/{}",
                    status.artifact_status.as_deref().unwrap_or("unknown"),
                    status.strength_label
                )
            },
        );
        let table = TableTracker::new(&tournament, &humans);
        Ok(Self {
            id,
            mode,
            agent_selection: selection,
            agent_label,
            seed,
            humans,
            tournament,
            table,
            decision_revision: 0,
            agent_manifest_hashes,
            agent_manifests,
            completion_persisted: false,
            fallback_decisions: 0,
            model_hash: status.and_then(|status| status.model_sha256),
            bots,
        })
    }

    pub fn is_human(&self, seat: usize) -> bool {
        self.humans.contains(&seat)
    }

    /// Person whose turn it is, if the game is waiting for one.
    pub fn acting_human(&self) -> Option<usize> {
        self.tournament
            .current_actor()
            .filter(|seat| self.is_human(*seat))
    }

    /// Plays the acting person's move. The caller has checked whose turn it is.
    pub fn play_human(&mut self, seat: usize, action: PlayerAction) -> Result<(), EngineError> {
        self.tournament.apply_action(seat, action)?;
        self.record_decision();
        self.after_step();
        Ok(())
    }

    /// Plays every bot until a person has to decide or the tournament ends.
    pub fn drive(&mut self, action_limit: usize) -> Result<usize, EngineError> {
        let mut actions = 0usize;
        while self.tournament.status != TournamentStatus::Complete {
            if self.tournament.status != TournamentStatus::HandInProgress {
                self.tournament.start_next_hand()?;
                self.after_step();
            }
            let Some(actor) = self.tournament.current_actor() else {
                continue;
            };
            if self.is_human(actor) {
                break;
            }
            if actions >= action_limit {
                return Err(EngineError::ActionLimitExceeded);
            }
            let observation = self.tournament.observation(actor)?;
            let bot = self
                .bots
                .get_mut(actor)
                .and_then(Option::as_mut)
                .ok_or_else(|| {
                    EngineError::InvalidConfig("acting bot has no isolated instance".to_owned())
                })?;
            let decision = bot.decide(&observation);
            if self
                .model_hash
                .as_ref()
                .is_some_and(|expected| *expected != decision.model_hash)
            {
                self.fallback_decisions += 1;
            }
            self.tournament.apply_decision(actor, &decision)?;
            self.record_decision();
            self.after_step();
            actions += 1;
        }
        Ok(actions)
    }

    /// Shows the table what just happened and lets the bots learn from a
    /// finished hand. It must follow every change to the engine.
    fn after_step(&mut self) {
        self.table.follow(&self.tournament);
        let Some(betting) = self.tournament.completed_betting() else {
            return;
        };
        for bot in self.bots.iter_mut().flatten() {
            bot.hand_completed(&betting);
        }
    }

    fn record_decision(&mut self) {
        self.decision_revision = self.decision_revision.saturating_add(1);
    }

    pub(crate) fn agent_id_for_decision(
        &self,
        seat: usize,
        model_hash: Option<&str>,
    ) -> Result<Option<String>, EngineError> {
        let manifests = self.agent_manifests.get(seat).ok_or_else(|| {
            EngineError::InvalidConfig("decision references an unknown seat".to_owned())
        })?;
        match model_hash {
            None if self.is_human(seat) => Ok(None),
            None => Err(EngineError::InvalidConfig(
                "bot decision is missing its model identity".to_owned(),
            )),
            Some(_) if self.is_human(seat) => Err(EngineError::InvalidConfig(
                "human decision unexpectedly declared a model identity".to_owned(),
            )),
            Some(hash) => manifests
                .iter()
                .find(|manifest| manifest.model_hash == hash)
                .map(|manifest| Some(manifest.agent_id.clone()))
                .ok_or_else(|| {
                    EngineError::InvalidConfig(
                        "decision model identity is not registered for this seat".to_owned(),
                    )
                }),
        }
    }
}

/// Policy measured by a local evaluation run.
pub(crate) enum Candidate {
    Tag,
    Model(ModelFactory),
}

impl Candidate {
    pub fn manifest(&self) -> AgentManifest {
        match self {
            Self::Tag => AgentManifest::new(
                "baseline-tag-candidate-v1",
                "Baseline TAG candidate",
                baseline_model_hash(BaselineStyle::Tag),
                "rust-baseline",
                FEATURE_SCHEMA_VERSION,
                ACTION_SCHEMA_VERSION,
            ),
            Self::Model(factory) => factory.storage_manifest(),
        }
    }

    pub fn bot(&self, seed: u64) -> LocalBot {
        match self {
            Self::Tag => LocalBot::Baseline(BaselineBot::new(BaselineStyle::Tag, seed)),
            Self::Model(factory) => {
                LocalBot::Model(Box::new(factory.create_agent(seed, SUBSTITUTE_STYLE)))
            }
        }
    }
}

pub(crate) fn baseline_agent_id(style: BaselineStyle) -> String {
    format!("baseline-v1-{style:?}").to_ascii_lowercase()
}

fn baseline_storage_manifest(style: BaselineStyle) -> AgentManifest {
    let agent_id = baseline_agent_id(style);
    AgentManifest::new(
        agent_id.clone(),
        agent_id,
        baseline_model_hash(style),
        "rust-baseline",
        FEATURE_SCHEMA_VERSION,
        ACTION_SCHEMA_VERSION,
    )
}
