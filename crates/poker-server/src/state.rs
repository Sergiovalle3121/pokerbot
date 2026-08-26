use std::collections::HashMap;
use std::path::PathBuf;
use std::sync::{Arc, Mutex};
use std::time::Duration;

use poker_engine::{
    baseline_model_hash, BaselineBot, BaselineStyle, Bot, EngineError, Tournament,
    TournamentConfig, TournamentStatus,
};
use poker_eval::{AgentManifest, SqliteStore, StorageError};
use rand::rngs::OsRng;
use rand::RngCore;
use thiserror::Error;
use tokio::sync::{broadcast, RwLock, Semaphore};

use crate::model::{AgentSelection, ServerEvent, TournamentMode};
use crate::onnx_agent::{
    OnnxAgent, OnnxAgentFactory, OnnxModelStatus, ACTION_SCHEMA_VERSION, FEATURE_SCHEMA_VERSION,
};
use crate::tabular_agent::{TabularAgent, TabularAgentFactory};

pub const DEFAULT_DATABASE_PATH: &str = r"D:\PokerBotData\pokerlab.sqlite";
pub const DEFAULT_LISTEN_ADDRESS: &str = "127.0.0.1:3030";
pub const DEFAULT_ALLOWED_ORIGIN: &str = "http://127.0.0.1:3000";
pub const DEFAULT_ONNX_MODEL_PATH: &str = "models/ppo_sng6_gru_untrained_smoke_v1.onnx";
pub const DEFAULT_ONNX_MANIFEST_PATH: &str = "models/ppo_sng6_gru_untrained_smoke_v1.manifest.json";
pub const ABSOLUTE_MAX_EVALUATION_TOURNAMENTS: u32 = 1_000;
pub const ABSOLUTE_MAX_BOOTSTRAP_ITERATIONS: u32 = 20_000;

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
    pub onnx_timeout_millis: u64,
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
            .field("onnx_timeout_millis", &self.onnx_timeout_millis)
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
            onnx_timeout_millis: 100,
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
        if let Ok(value) = std::env::var("POKERLAB_ONNX_TIMEOUT_MS") {
            if let Ok(parsed) = value.parse::<u64>() {
                config.onnx_timeout_millis = parsed.clamp(1, 1_999);
            }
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
    #[error("could not load embedded tabular policy: {0}")]
    Tabular(String),
}

#[derive(Clone)]
pub struct AppState {
    pub(crate) tournaments: Arc<RwLock<HashMap<String, Arc<Mutex<ManagedTournament>>>>>,
    pub(crate) events: broadcast::Sender<ServerEvent>,
    pub(crate) store: Arc<Mutex<SqliteStore>>,
    pub(crate) evaluation_gate: Arc<Semaphore>,
    pub(crate) database_schema_version: u32,
    pub(crate) config: ServerConfig,
    pub(crate) onnx_factory: Option<OnnxAgentFactory>,
    pub(crate) tabular_factory: TabularAgentFactory,
    pub(crate) onnx_status: OnnxModelStatus,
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
        let (onnx_factory, onnx_status) = if config.onnx_enabled {
            match OnnxAgentFactory::load(
                &config.onnx_model_path,
                &config.onnx_manifest_path,
                Duration::from_millis(config.onnx_timeout_millis),
            ) {
                Ok(factory) => {
                    let status = factory.status();
                    (Some(factory), status)
                }
                Err(error) => (None, OnnxModelStatus::unavailable(&error)),
            }
        } else {
            (None, OnnxModelStatus::disabled())
        };
        let tabular_factory =
            TabularAgentFactory::load_embedded().map_err(ServerInitError::Tabular)?;
        let (events, _) = broadcast::channel(256);
        Ok(Self {
            tournaments: Arc::new(RwLock::new(HashMap::new())),
            events,
            store: Arc::new(Mutex::new(store)),
            evaluation_gate: Arc::new(Semaphore::new(1)),
            database_schema_version,
            config,
            onnx_factory,
            tabular_factory,
            onnx_status,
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
    if !matches!(uri.scheme_str(), Some("http" | "https"))
        || uri.authority().is_none()
        || uri.query().is_some()
        || uri.path() != "/"
        || uri
            .authority()
            .is_some_and(|authority| authority.as_str().contains('@'))
    {
        return false;
    }
    let Some(host) = uri.host() else {
        return false;
    };
    if host.eq_ignore_ascii_case("localhost") {
        return true;
    }
    host.trim_start_matches('[')
        .trim_end_matches(']')
        .parse::<std::net::IpAddr>()
        .is_ok_and(|address| address.is_loopback())
}

pub(crate) struct ManagedTournament {
    pub id: String,
    pub mode: TournamentMode,
    pub agent_selection: AgentSelection,
    pub seed: u64,
    pub hero_seat: Option<usize>,
    pub tournament: Tournament,
    pub decision_revision: u64,
    pub agent_manifest_hashes: Vec<Option<String>>,
    /// Every policy that can actually produce a decision for each seat. ONNX
    /// seats include the explicit legal baseline fallback identity.
    pub agent_manifests: Vec<Vec<AgentManifest>>,
    pub completion_persisted: bool,
    bots: Vec<Option<LocalBot>>,
}

enum LocalBot {
    Baseline(BaselineBot),
    Onnx(Box<OnnxAgent>),
    Tabular(TabularAgent),
}

impl Bot for LocalBot {
    fn decide(&mut self, observation: &poker_engine::Observation) -> poker_engine::Decision {
        match self {
            Self::Baseline(bot) => bot.decide(observation),
            Self::Onnx(bot) => bot.decide(observation),
            Self::Tabular(bot) => bot.decide(observation),
        }
    }
}

impl ManagedTournament {
    pub fn new(
        id: String,
        mode: TournamentMode,
        seed: u64,
        selection: AgentSelection,
        onnx_factory: Option<&OnnxAgentFactory>,
        tabular_factory: &TabularAgentFactory,
    ) -> Result<Self, EngineError> {
        let hero_seat = (mode == TournamentMode::Human).then_some(0);
        let bot_names = ["Atlas", "Vega", "Nova", "Orion", "Lyra", "Sol"];
        let mut next_bot_name = 0usize;
        let names = (0..6)
            .map(|seat| {
                if Some(seat) == hero_seat {
                    "Tú".to_owned()
                } else {
                    let name = bot_names[next_bot_name].to_owned();
                    next_bot_name += 1;
                    name
                }
            })
            .collect();
        let tournament = Tournament::new(TournamentConfig::default(), names, seed)?;
        let styles = [
            BaselineStyle::Tag,
            BaselineStyle::Lag,
            BaselineStyle::Nit,
            BaselineStyle::CallingStation,
            BaselineStyle::Random,
            BaselineStyle::Shove,
        ];
        let onnx_factory = match selection {
            AgentSelection::Baseline | AgentSelection::TabularMc => None,
            AgentSelection::OnnxSmoke => Some(onnx_factory.ok_or_else(|| {
                EngineError::InvalidConfig("requested ONNX model is unavailable".to_owned())
            })?),
        };
        let mut agent_manifest_hashes = Vec::with_capacity(6);
        let mut agent_manifests = Vec::with_capacity(6);
        let mut bots = Vec::with_capacity(6);
        for (seat, style) in styles.into_iter().enumerate() {
            if Some(seat) == hero_seat {
                agent_manifest_hashes.push(None);
                agent_manifests.push(Vec::new());
                bots.push(None);
                continue;
            }
            let bot_seed = seed ^ (seat as u64 + 1).wrapping_mul(0x9e37_79b9_7f4a_7c15);
            if selection == AgentSelection::TabularMc {
                let manifest = tabular_factory.manifest();
                let manifest_hash = manifest
                    .canonical_hash_sha256()
                    .map_err(|error| EngineError::Serialization(error.to_string()))?;
                agent_manifest_hashes.push(Some(manifest_hash));
                agent_manifests.push(vec![manifest]);
                bots.push(Some(LocalBot::Tabular(tabular_factory.create_agent())));
            } else if let Some(factory) = onnx_factory {
                let manifest = factory.storage_manifest();
                agent_manifest_hashes.push(Some(factory.manifest_hash().to_owned()));
                let fallback_id = baseline_agent_id(style);
                let fallback_hash = baseline_model_hash(style);
                let fallback_manifest = baseline_storage_manifest(&fallback_id, &fallback_hash);
                agent_manifests.push(vec![manifest, fallback_manifest]);
                bots.push(Some(LocalBot::Onnx(Box::new(
                    factory.create_agent(bot_seed, style),
                ))));
            } else {
                let agent_id = baseline_agent_id(style);
                let model_hash = baseline_model_hash(style);
                let manifest = baseline_storage_manifest(&agent_id, &model_hash);
                let manifest_hash = manifest
                    .canonical_hash_sha256()
                    .map_err(|error| EngineError::Serialization(error.to_string()))?;
                agent_manifest_hashes.push(Some(manifest_hash));
                agent_manifests.push(vec![manifest]);
                bots.push(Some(LocalBot::Baseline(BaselineBot::new(style, bot_seed))));
            }
        }
        Ok(Self {
            id,
            mode,
            agent_selection: selection,
            seed,
            hero_seat,
            tournament,
            decision_revision: 0,
            agent_manifest_hashes,
            agent_manifests,
            completion_persisted: false,
            bots,
        })
    }

    /// Advances all non-human seats. In human mode it stops only at the hero's
    /// legal decision boundary; in auto mode it runs to completion.
    pub fn drive(&mut self, action_limit: usize) -> Result<usize, EngineError> {
        let mut actions = 0usize;
        while self.tournament.status != TournamentStatus::Complete {
            if self.tournament.status != TournamentStatus::HandInProgress {
                self.tournament.start_next_hand()?;
            }
            let Some(actor) = self.tournament.current_actor() else {
                continue;
            };
            if self.hero_seat == Some(actor) {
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
            self.tournament.apply_decision(actor, &decision)?;
            self.record_decision();
            actions += 1;
        }
        Ok(actions)
    }

    pub(crate) fn record_decision(&mut self) {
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
            None if self.hero_seat == Some(seat) => Ok(None),
            None => Err(EngineError::InvalidConfig(
                "bot decision is missing its model identity".to_owned(),
            )),
            Some(_) if self.hero_seat == Some(seat) => Err(EngineError::InvalidConfig(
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

pub(crate) fn baseline_agent_id(style: BaselineStyle) -> String {
    format!("baseline-v1-{style:?}").to_ascii_lowercase()
}

fn baseline_storage_manifest(agent_id: &str, model_hash: &str) -> AgentManifest {
    AgentManifest::new(
        agent_id,
        agent_id,
        model_hash,
        "rust-baseline",
        FEATURE_SCHEMA_VERSION,
        ACTION_SCHEMA_VERSION,
    )
}
