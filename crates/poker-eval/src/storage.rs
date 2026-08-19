use std::path::Path;
use std::time::Duration;

use rusqlite::{params, Connection, OptionalExtension, TransactionBehavior};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use thiserror::Error;

use crate::model::{
    AgentManifest, EvaluationReport, PromotionLabel, AGENT_MANIFEST_SCHEMA_VERSION,
    REPORT_SCHEMA_VERSION,
};
use crate::replay::ReplayDocument;

pub const LATEST_SCHEMA_VERSION: u32 = 1;

const MIGRATION_V1: &str = r#"
CREATE TABLE schema_migrations (
    version         INTEGER PRIMARY KEY,
    name            TEXT NOT NULL UNIQUE,
    applied_at_utc  TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);

CREATE TABLE agents (
    agent_id                TEXT PRIMARY KEY,
    manifest_schema_version INTEGER NOT NULL CHECK (manifest_schema_version > 0),
    display_name            TEXT NOT NULL CHECK (length(display_name) > 0),
    model_hash              TEXT NOT NULL CHECK (length(model_hash) > 0),
    model_format            TEXT NOT NULL CHECK (length(model_format) > 0),
    feature_version         TEXT NOT NULL CHECK (length(feature_version) > 0),
    action_space_version    TEXT NOT NULL CHECK (length(action_space_version) > 0),
    manifest_json           TEXT NOT NULL CHECK (json_valid(manifest_json)),
    created_at_utc          TEXT NOT NULL
);

CREATE TABLE tournaments (
    tournament_id   TEXT PRIMARY KEY,
    ruleset_id      TEXT NOT NULL CHECK (length(ruleset_id) > 0),
    ruleset_version INTEGER NOT NULL CHECK (ruleset_version > 0),
    seed_u64        TEXT NOT NULL CHECK (
        length(seed_u64) > 0 AND seed_u64 NOT GLOB '*[^0-9]*'
    ),
    status          TEXT NOT NULL CHECK (status IN ('created', 'running', 'completed', 'aborted')),
    config_json     TEXT NOT NULL CHECK (json_valid(config_json)),
    replay_json     TEXT CHECK (replay_json IS NULL OR json_valid(replay_json)),
    replay_hash     TEXT CHECK (
        replay_hash IS NULL OR (
            length(replay_hash) = 64 AND lower(replay_hash) NOT GLOB '*[^0-9a-f]*'
        )
    ),
    started_at_utc  TEXT NOT NULL,
    completed_at_utc TEXT
);

CREATE TABLE hands (
    hand_id          TEXT PRIMARY KEY,
    tournament_id    TEXT NOT NULL REFERENCES tournaments(tournament_id) ON DELETE CASCADE,
    hand_number      INTEGER NOT NULL CHECK (hand_number > 0),
    level_index      INTEGER NOT NULL CHECK (level_index >= 0),
    button_seat      INTEGER NOT NULL CHECK (button_seat >= 0),
    small_blind      INTEGER NOT NULL CHECK (small_blind > 0),
    big_blind        INTEGER NOT NULL CHECK (big_blind >= small_blind),
    board_json       TEXT NOT NULL CHECK (json_valid(board_json)),
    result_json      TEXT CHECK (result_json IS NULL OR json_valid(result_json)),
    replay_hash      TEXT CHECK (
        replay_hash IS NULL OR (
            length(replay_hash) = 64 AND lower(replay_hash) NOT GLOB '*[^0-9a-f]*'
        )
    ),
    started_at_utc   TEXT NOT NULL,
    completed_at_utc TEXT,
    UNIQUE (tournament_id, hand_number),
    UNIQUE (hand_id, tournament_id)
);

CREATE TABLE actions (
    action_id        INTEGER PRIMARY KEY AUTOINCREMENT,
    tournament_id    TEXT NOT NULL,
    hand_id          TEXT NOT NULL,
    action_sequence  INTEGER NOT NULL CHECK (action_sequence >= 0),
    agent_id         TEXT REFERENCES agents(agent_id) ON DELETE SET NULL,
    seat              INTEGER NOT NULL CHECK (seat >= 0),
    street            TEXT NOT NULL CHECK (length(street) > 0),
    action_kind       TEXT NOT NULL CHECK (length(action_kind) > 0),
    amount            INTEGER NOT NULL CHECK (amount >= 0),
    observation_hash  TEXT,
    decision_json     TEXT NOT NULL CHECK (json_valid(decision_json)),
    model_hash        TEXT,
    latency_micros    INTEGER NOT NULL CHECK (latency_micros >= 0),
    created_at_utc    TEXT NOT NULL,
    FOREIGN KEY (hand_id, tournament_id)
        REFERENCES hands(hand_id, tournament_id) ON DELETE CASCADE,
    UNIQUE (hand_id, action_sequence)
);

CREATE TABLE evaluation_runs (
    evaluation_run_id  TEXT PRIMARY KEY,
    candidate_agent_id TEXT NOT NULL REFERENCES agents(agent_id) ON DELETE RESTRICT,
    config_id           TEXT NOT NULL CHECK (length(config_id) > 0),
    config_version      INTEGER NOT NULL CHECK (config_version > 0),
    status              TEXT NOT NULL CHECK (status IN ('planned', 'running', 'completed', 'failed', 'cancelled')),
    seed_u64            TEXT NOT NULL CHECK (
        length(seed_u64) > 0 AND seed_u64 NOT GLOB '*[^0-9]*'
    ),
    lineup_json         TEXT NOT NULL CHECK (json_valid(lineup_json)),
    bootstrap_iterations INTEGER NOT NULL CHECK (bootstrap_iterations > 0),
    report_schema_version INTEGER,
    report_json         TEXT CHECK (report_json IS NULL OR json_valid(report_json)),
    promotion_label     TEXT CHECK (promotion_label IS NULL OR promotion_label IN ('strong', 'experimental')),
    created_at_utc      TEXT NOT NULL,
    completed_at_utc    TEXT,
    CHECK ((status = 'completed' AND report_json IS NOT NULL) OR status <> 'completed')
);

CREATE INDEX idx_agents_model_hash
    ON agents(model_hash);
CREATE INDEX idx_tournaments_ruleset_status
    ON tournaments(ruleset_id, ruleset_version, status);
CREATE INDEX idx_tournaments_replay_hash
    ON tournaments(replay_hash) WHERE replay_hash IS NOT NULL;
CREATE INDEX idx_hands_tournament_number
    ON hands(tournament_id, hand_number);
CREATE INDEX idx_actions_tournament_hand_sequence
    ON actions(tournament_id, hand_id, action_sequence);
CREATE INDEX idx_actions_agent_model
    ON actions(agent_id, model_hash) WHERE agent_id IS NOT NULL;
CREATE INDEX idx_evaluation_candidate_status
    ON evaluation_runs(candidate_agent_id, status, created_at_utc);
CREATE INDEX idx_evaluation_config
    ON evaluation_runs(config_id, config_version, created_at_utc);

INSERT INTO schema_migrations(version, name) VALUES (1, 'initial_evaluation_storage');
"#;

#[derive(Debug, Error)]
pub enum StorageError {
    #[error("SQLite error: {0}")]
    Sqlite(#[from] rusqlite::Error),
    #[error("JSON error: {0}")]
    Json(#[from] serde_json::Error),
    #[error("database schema version {found} is newer than supported version {supported}")]
    FutureSchema { found: u32, supported: u32 },
    #[error("invalid storage record: {0}")]
    InvalidRecord(&'static str),
    #[error("invalid replay: {0}")]
    InvalidReplay(String),
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum TournamentStatus {
    Created,
    Running,
    Completed,
    Aborted,
}

impl TournamentStatus {
    fn as_str(self) -> &'static str {
        match self {
            Self::Created => "created",
            Self::Running => "running",
            Self::Completed => "completed",
            Self::Aborted => "aborted",
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum EvaluationRunStatus {
    Planned,
    Running,
    Completed,
    Failed,
    Cancelled,
}

impl EvaluationRunStatus {
    fn as_str(self) -> &'static str {
        match self {
            Self::Planned => "planned",
            Self::Running => "running",
            Self::Completed => "completed",
            Self::Failed => "failed",
            Self::Cancelled => "cancelled",
        }
    }
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct TournamentRecord {
    pub tournament_id: String,
    pub ruleset_id: String,
    pub ruleset_version: u32,
    pub seed: u64,
    pub status: TournamentStatus,
    pub config: Value,
    pub started_at_utc: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub completed_at_utc: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct HandRecord {
    pub hand_id: String,
    pub tournament_id: String,
    pub hand_number: u32,
    pub level_index: u32,
    pub button_seat: u8,
    pub small_blind: i64,
    pub big_blind: i64,
    pub board: Value,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub result: Option<Value>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub replay_hash: Option<String>,
    pub started_at_utc: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub completed_at_utc: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct ActionRecord {
    pub tournament_id: String,
    pub hand_id: String,
    pub sequence: u32,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub agent_id: Option<String>,
    pub seat: u8,
    pub street: String,
    pub action_kind: String,
    pub amount: i64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub observation_hash: Option<String>,
    pub decision: Value,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub model_hash: Option<String>,
    pub latency_micros: u64,
    pub created_at_utc: String,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct EvaluationRunRecord {
    pub evaluation_run_id: String,
    pub candidate_agent_id: String,
    pub config_id: String,
    pub config_version: u32,
    pub status: EvaluationRunStatus,
    pub seed: u64,
    pub lineup: Value,
    pub bootstrap_iterations: u64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub report: Option<EvaluationReport>,
    pub created_at_utc: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub completed_at_utc: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct CompletedTournamentSummary {
    pub tournament_id: String,
    pub ruleset_id: String,
    pub ruleset_version: u32,
    pub replay_hash: String,
    pub started_at_utc: String,
    pub completed_at_utc: String,
}

pub struct SqliteStore {
    connection: Connection,
}

impl SqliteStore {
    pub fn open(path: impl AsRef<Path>) -> Result<Self, StorageError> {
        Self::from_connection(Connection::open(path)?)
    }

    pub fn open_in_memory() -> Result<Self, StorageError> {
        Self::from_connection(Connection::open_in_memory()?)
    }

    pub fn from_connection(mut connection: Connection) -> Result<Self, StorageError> {
        configure_connection(&connection)?;
        migrate(&mut connection)?;
        connection.execute_batch("PRAGMA optimize=0x10002;")?;
        Ok(Self { connection })
    }

    pub fn connection(&self) -> &Connection {
        &self.connection
    }

    pub fn schema_version(&self) -> Result<u32, StorageError> {
        Ok(self
            .connection
            .query_row("PRAGMA user_version", [], |row| row.get(0))?)
    }

    pub fn optimize(&self) -> Result<(), StorageError> {
        self.connection.execute_batch("PRAGMA optimize;")?;
        Ok(())
    }

    pub fn upsert_agent(
        &self,
        manifest: &AgentManifest,
        created_at_utc: &str,
    ) -> Result<(), StorageError> {
        if manifest.schema_version != AGENT_MANIFEST_SCHEMA_VERSION
            || manifest.agent_id.trim().is_empty()
            || manifest.display_name.trim().is_empty()
            || !is_sha256_hex(&manifest.model_hash)
            || manifest.model_format.trim().is_empty()
            || manifest.feature_version.trim().is_empty()
            || manifest.action_space_version.trim().is_empty()
            || created_at_utc.trim().is_empty()
        {
            return Err(StorageError::InvalidRecord("agent"));
        }
        let manifest_json = serde_json::to_string(manifest)?;
        self.connection.execute(
            r#"
            INSERT INTO agents (
                agent_id, manifest_schema_version, display_name, model_hash, model_format,
                feature_version, action_space_version, manifest_json, created_at_utc
            ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9)
            ON CONFLICT(agent_id) DO NOTHING
            "#,
            params![
                manifest.agent_id,
                manifest.schema_version,
                manifest.display_name,
                manifest.model_hash,
                manifest.model_format,
                manifest.feature_version,
                manifest.action_space_version,
                manifest_json,
                created_at_utc,
            ],
        )?;
        let stored_manifest: String = self.connection.query_row(
            "SELECT manifest_json FROM agents WHERE agent_id = ?1",
            [&manifest.agent_id],
            |row| row.get(0),
        )?;
        let stored_manifest: AgentManifest = serde_json::from_str(&stored_manifest)?;
        if stored_manifest != *manifest {
            return Err(StorageError::InvalidRecord("agent.immutable_identity"));
        }
        Ok(())
    }

    pub fn insert_tournament(&self, record: &TournamentRecord) -> Result<(), StorageError> {
        validate_tournament(record)?;
        self.connection.execute(
            r#"
            INSERT INTO tournaments (
                tournament_id, ruleset_id, ruleset_version, seed_u64, status,
                config_json, started_at_utc, completed_at_utc
            ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8)
            "#,
            params![
                record.tournament_id,
                record.ruleset_id,
                record.ruleset_version,
                record.seed.to_string(),
                record.status.as_str(),
                serde_json::to_string(&record.config)?,
                record.started_at_utc,
                record.completed_at_utc,
            ],
        )?;
        Ok(())
    }

    pub fn update_tournament_status(
        &self,
        tournament_id: &str,
        status: TournamentStatus,
        completed_at_utc: Option<&str>,
    ) -> Result<(), StorageError> {
        if tournament_id.trim().is_empty()
            || (status == TournamentStatus::Completed && completed_at_utc.is_none())
        {
            return Err(StorageError::InvalidRecord("tournament.status"));
        }
        let updated = self.connection.execute(
            r#"
            UPDATE tournaments
            SET status = ?1, completed_at_utc = ?2
            WHERE tournament_id = ?3
            "#,
            params![status.as_str(), completed_at_utc, tournament_id],
        )?;
        if updated != 1 {
            return Err(StorageError::InvalidRecord("tournament.tournament_id"));
        }
        Ok(())
    }

    pub fn insert_hand(&self, record: &HandRecord) -> Result<(), StorageError> {
        validate_hand(record)?;
        self.connection.execute(
            r#"
            INSERT INTO hands (
                hand_id, tournament_id, hand_number, level_index, button_seat,
                small_blind, big_blind, board_json, result_json, replay_hash,
                started_at_utc, completed_at_utc
            ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12)
            "#,
            params![
                record.hand_id,
                record.tournament_id,
                record.hand_number,
                record.level_index,
                record.button_seat,
                record.small_blind,
                record.big_blind,
                serde_json::to_string(&record.board)?,
                record
                    .result
                    .as_ref()
                    .map(serde_json::to_string)
                    .transpose()?,
                record.replay_hash,
                record.started_at_utc,
                record.completed_at_utc,
            ],
        )?;
        Ok(())
    }

    pub fn insert_action(&self, record: &ActionRecord) -> Result<i64, StorageError> {
        validate_action(record)?;
        validate_action_agent_identity(&self.connection, record)?;
        self.connection.execute(
            r#"
            INSERT INTO actions (
                tournament_id, hand_id, action_sequence, agent_id, seat, street,
                action_kind, amount, observation_hash, decision_json, model_hash,
                latency_micros, created_at_utc
            ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13)
            "#,
            params![
                record.tournament_id,
                record.hand_id,
                record.sequence,
                record.agent_id,
                record.seat,
                record.street,
                record.action_kind,
                record.amount,
                record.observation_hash,
                serde_json::to_string(&record.decision)?,
                record.model_hash,
                i64::try_from(record.latency_micros)
                    .map_err(|_| StorageError::InvalidRecord("action.latency_micros"))?,
                record.created_at_utc,
            ],
        )?;
        Ok(self.connection.last_insert_rowid())
    }

    /// Atomically persists all private completion artifacts. Repeating the
    /// exact same completion is safe: deterministic hand/action identities are
    /// ignored on conflict and the already stored replay hash must match.
    pub fn persist_completed_tournament(
        &mut self,
        tournament_id: &str,
        hands: &[HandRecord],
        actions: &[ActionRecord],
        replay: &ReplayDocument,
        completed_at_utc: &str,
    ) -> Result<String, StorageError> {
        if tournament_id.trim().is_empty()
            || completed_at_utc.trim().is_empty()
            || replay.tournament_id != tournament_id
        {
            return Err(StorageError::InvalidRecord("completed_tournament"));
        }
        for hand in hands {
            validate_hand(hand)?;
            if hand.tournament_id != tournament_id {
                return Err(StorageError::InvalidRecord(
                    "completed_tournament.hand_identity",
                ));
            }
        }
        for action in actions {
            validate_action(action)?;
            if action.tournament_id != tournament_id {
                return Err(StorageError::InvalidRecord(
                    "completed_tournament.action_identity",
                ));
            }
        }

        let replay_hash = replay
            .canonical_hash_sha256()
            .map_err(|error| StorageError::InvalidReplay(error.to_string()))?;
        let replay_json = serde_json::to_string(replay)?;
        let transaction = self
            .connection
            .transaction_with_behavior(TransactionBehavior::Immediate)?;

        for hand in hands {
            let changed = transaction.execute(
                r#"
                INSERT INTO hands (
                    hand_id, tournament_id, hand_number, level_index, button_seat,
                    small_blind, big_blind, board_json, result_json, replay_hash,
                    started_at_utc, completed_at_utc
                ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12)
                ON CONFLICT(hand_id) DO UPDATE SET hand_id = excluded.hand_id
                WHERE hands.tournament_id = excluded.tournament_id
                  AND hands.hand_number = excluded.hand_number
                  AND hands.level_index = excluded.level_index
                  AND hands.button_seat = excluded.button_seat
                  AND hands.small_blind = excluded.small_blind
                  AND hands.big_blind = excluded.big_blind
                  AND hands.board_json = excluded.board_json
                  AND hands.result_json IS excluded.result_json
                  AND hands.replay_hash IS excluded.replay_hash
                "#,
                params![
                    hand.hand_id,
                    hand.tournament_id,
                    hand.hand_number,
                    hand.level_index,
                    hand.button_seat,
                    hand.small_blind,
                    hand.big_blind,
                    serde_json::to_string(&hand.board)?,
                    hand.result
                        .as_ref()
                        .map(serde_json::to_string)
                        .transpose()?,
                    hand.replay_hash,
                    hand.started_at_utc,
                    hand.completed_at_utc,
                ],
            )?;
            if changed != 1 {
                return Err(StorageError::InvalidRecord(
                    "completed_tournament.hand_conflict",
                ));
            }
        }

        for action in actions {
            validate_action_agent_identity(&transaction, action)?;
            let changed = transaction.execute(
                r#"
                INSERT INTO actions (
                    tournament_id, hand_id, action_sequence, agent_id, seat, street,
                    action_kind, amount, observation_hash, decision_json, model_hash,
                    latency_micros, created_at_utc
                ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13)
                ON CONFLICT(hand_id, action_sequence) DO UPDATE
                SET action_sequence = excluded.action_sequence
                WHERE actions.tournament_id = excluded.tournament_id
                  AND actions.agent_id IS excluded.agent_id
                  AND actions.seat = excluded.seat
                  AND actions.street = excluded.street
                  AND actions.action_kind = excluded.action_kind
                  AND actions.amount = excluded.amount
                  AND actions.observation_hash IS excluded.observation_hash
                  AND actions.decision_json = excluded.decision_json
                  AND actions.model_hash IS excluded.model_hash
                  AND actions.latency_micros = excluded.latency_micros
                "#,
                params![
                    action.tournament_id,
                    action.hand_id,
                    action.sequence,
                    action.agent_id,
                    action.seat,
                    action.street,
                    action.action_kind,
                    action.amount,
                    action.observation_hash,
                    serde_json::to_string(&action.decision)?,
                    action.model_hash,
                    i64::try_from(action.latency_micros)
                        .map_err(|_| StorageError::InvalidRecord("action.latency_micros"))?,
                    action.created_at_utc,
                ],
            )?;
            if changed != 1 {
                return Err(StorageError::InvalidRecord(
                    "completed_tournament.action_conflict",
                ));
            }
        }

        let updated = transaction.execute(
            r#"
            UPDATE tournaments
            SET status = 'completed', completed_at_utc = COALESCE(completed_at_utc, ?1),
                replay_json = ?2, replay_hash = ?3
            WHERE tournament_id = ?4
              AND ruleset_id = ?5
              AND ruleset_version = ?6
              AND seed_u64 = ?7
              AND (replay_hash IS NULL OR replay_hash = ?3)
            "#,
            params![
                completed_at_utc,
                replay_json,
                replay_hash,
                tournament_id,
                replay.ruleset_id,
                replay.ruleset_version,
                replay.tournament_seed.to_string(),
            ],
        )?;
        if updated != 1 {
            return Err(StorageError::InvalidReplay(
                "completion identity or existing replay hash mismatch".into(),
            ));
        }
        transaction.commit()?;
        Ok(replay_hash)
    }

    pub fn upsert_evaluation_run(&self, record: &EvaluationRunRecord) -> Result<(), StorageError> {
        validate_evaluation_run(record)?;
        let report_json = record
            .report
            .as_ref()
            .map(serde_json::to_string)
            .transpose()?;
        let report_schema_version = record.report.as_ref().map(|report| report.schema_version);
        let promotion_label = record
            .report
            .as_ref()
            .map(|report| match report.promotion.label {
                PromotionLabel::Strong => "strong",
                PromotionLabel::Experimental => "experimental",
            });
        let updated = self.connection.execute(
            r#"
            INSERT INTO evaluation_runs (
                evaluation_run_id, candidate_agent_id, config_id, config_version, status,
                seed_u64, lineup_json, bootstrap_iterations, report_schema_version,
                report_json, promotion_label, created_at_utc, completed_at_utc
            ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13)
            ON CONFLICT(evaluation_run_id) DO UPDATE SET
                status = excluded.status,
                lineup_json = excluded.lineup_json,
                bootstrap_iterations = excluded.bootstrap_iterations,
                report_schema_version = excluded.report_schema_version,
                report_json = excluded.report_json,
                promotion_label = excluded.promotion_label,
                completed_at_utc = excluded.completed_at_utc
            WHERE evaluation_runs.candidate_agent_id = excluded.candidate_agent_id
              AND evaluation_runs.config_id = excluded.config_id
              AND evaluation_runs.config_version = excluded.config_version
              AND evaluation_runs.seed_u64 = excluded.seed_u64
            "#,
            params![
                record.evaluation_run_id,
                record.candidate_agent_id,
                record.config_id,
                record.config_version,
                record.status.as_str(),
                record.seed.to_string(),
                serde_json::to_string(&record.lineup)?,
                i64::try_from(record.bootstrap_iterations)
                    .map_err(|_| StorageError::InvalidRecord("bootstrap_iterations"))?,
                report_schema_version,
                report_json,
                promotion_label,
                record.created_at_utc,
                record.completed_at_utc,
            ],
        )?;
        if updated != 1 {
            return Err(StorageError::InvalidRecord(
                "evaluation_run.immutable_identity",
            ));
        }
        Ok(())
    }

    pub fn load_evaluation_report(
        &self,
        evaluation_run_id: &str,
    ) -> Result<Option<EvaluationReport>, StorageError> {
        let encoded: Option<String> = self
            .connection
            .query_row(
                "SELECT report_json FROM evaluation_runs WHERE evaluation_run_id = ?1",
                [evaluation_run_id],
                |row| row.get::<_, Option<String>>(0),
            )
            .optional()?
            .flatten();
        encoded
            .map(|json| serde_json::from_str(&json).map_err(StorageError::from))
            .transpose()
    }

    pub fn save_replay(&self, replay: &ReplayDocument) -> Result<String, StorageError> {
        let replay_hash = replay
            .canonical_hash_sha256()
            .map_err(|error| StorageError::InvalidReplay(error.to_string()))?;
        let replay_json = serde_json::to_string(replay)?;
        let stored_identity: Option<(String, u32, String)> = self
            .connection
            .query_row(
                r#"
                SELECT ruleset_id, ruleset_version, seed_u64
                FROM tournaments
                WHERE tournament_id = ?1
                "#,
                [&replay.tournament_id],
                |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)),
            )
            .optional()?;
        let Some((ruleset_id, ruleset_version, seed)) = stored_identity else {
            return Err(StorageError::InvalidRecord("replay.tournament_id"));
        };
        if ruleset_id != replay.ruleset_id
            || ruleset_version != replay.ruleset_version
            || seed != replay.tournament_seed.to_string()
        {
            return Err(StorageError::InvalidReplay(
                "replay identity does not match tournament".into(),
            ));
        }
        let updated = self.connection.execute(
            r#"
            UPDATE tournaments
            SET replay_json = ?1, replay_hash = ?2
            WHERE tournament_id = ?3
              AND (replay_hash IS NULL OR replay_hash = ?2)
            "#,
            params![replay_json, replay_hash, replay.tournament_id],
        )?;
        if updated != 1 {
            return Err(StorageError::InvalidRecord("replay.tournament_id"));
        }
        Ok(replay_hash)
    }

    pub fn list_completed_tournaments(
        &self,
    ) -> Result<Vec<CompletedTournamentSummary>, StorageError> {
        let mut statement = self.connection.prepare(
            r#"
            SELECT tournament_id, ruleset_id, ruleset_version, replay_hash,
                   started_at_utc, completed_at_utc
            FROM tournaments
            WHERE status = 'completed'
              AND replay_json IS NOT NULL
              AND replay_hash IS NOT NULL
              AND completed_at_utc IS NOT NULL
            ORDER BY completed_at_utc DESC, tournament_id ASC
            "#,
        )?;
        let rows = statement.query_map([], |row| {
            Ok(CompletedTournamentSummary {
                tournament_id: row.get(0)?,
                ruleset_id: row.get(1)?,
                ruleset_version: row.get(2)?,
                replay_hash: row.get(3)?,
                started_at_utc: row.get(4)?,
                completed_at_utc: row.get(5)?,
            })
        })?;
        rows.collect::<Result<Vec<_>, _>>()
            .map_err(StorageError::from)
    }

    pub fn load_replay(&self, tournament_id: &str) -> Result<Option<ReplayDocument>, StorageError> {
        let row: Option<(String, String)> = self
            .connection
            .query_row(
                r#"
                SELECT replay_json, replay_hash
                FROM tournaments
                WHERE tournament_id = ?1 AND replay_json IS NOT NULL
                "#,
                [tournament_id],
                |row| Ok((row.get(0)?, row.get(1)?)),
            )
            .optional()?;
        let Some((encoded, expected_hash)) = row else {
            return Ok(None);
        };
        let replay: ReplayDocument = serde_json::from_str(&encoded)?;
        if !replay
            .verify_hash(&expected_hash)
            .map_err(|error| StorageError::InvalidReplay(error.to_string()))?
        {
            return Err(StorageError::InvalidReplay("stored hash mismatch".into()));
        }
        Ok(Some(replay))
    }
}

fn configure_connection(connection: &Connection) -> Result<(), rusqlite::Error> {
    connection.busy_timeout(Duration::from_secs(5))?;
    connection.pragma_update(None, "foreign_keys", "ON")?;
    connection.pragma_update(None, "journal_mode", "WAL")?;
    connection.pragma_update(None, "synchronous", "NORMAL")?;
    connection.pragma_update(None, "trusted_schema", "OFF")?;
    connection.pragma_update(None, "secure_delete", "ON")?;
    connection.pragma_update(None, "temp_store", "MEMORY")?;
    Ok(())
}

fn migrate(connection: &mut Connection) -> Result<(), StorageError> {
    let current: u32 = connection.query_row("PRAGMA user_version", [], |row| row.get(0))?;
    if current > LATEST_SCHEMA_VERSION {
        return Err(StorageError::FutureSchema {
            found: current,
            supported: LATEST_SCHEMA_VERSION,
        });
    }
    if current == 0 {
        let transaction = connection.transaction_with_behavior(TransactionBehavior::Immediate)?;
        transaction.execute_batch(MIGRATION_V1)?;
        transaction.pragma_update(None, "user_version", LATEST_SCHEMA_VERSION)?;
        transaction.commit()?;
    }
    Ok(())
}

fn validate_tournament(record: &TournamentRecord) -> Result<(), StorageError> {
    if record.tournament_id.trim().is_empty()
        || record.ruleset_id.trim().is_empty()
        || record.ruleset_version == 0
        || record.started_at_utc.trim().is_empty()
    {
        return Err(StorageError::InvalidRecord("tournament"));
    }
    Ok(())
}

fn validate_hand(record: &HandRecord) -> Result<(), StorageError> {
    if record.hand_id.trim().is_empty()
        || record.tournament_id.trim().is_empty()
        || record.hand_number == 0
        || record.small_blind <= 0
        || record.big_blind < record.small_blind
        || record.started_at_utc.trim().is_empty()
        || record
            .replay_hash
            .as_ref()
            .is_some_and(|hash| !is_sha256_hex(hash))
    {
        return Err(StorageError::InvalidRecord("hand"));
    }
    Ok(())
}

fn validate_action(record: &ActionRecord) -> Result<(), StorageError> {
    if record.tournament_id.trim().is_empty()
        || record.hand_id.trim().is_empty()
        || record.street.trim().is_empty()
        || record.action_kind.trim().is_empty()
        || record.amount < 0
        || record.created_at_utc.trim().is_empty()
        || record
            .observation_hash
            .as_ref()
            .is_some_and(|hash| !is_sha256_hex(hash))
        || record
            .model_hash
            .as_ref()
            .is_some_and(|hash| !is_sha256_hex(hash))
    {
        return Err(StorageError::InvalidRecord("action"));
    }
    Ok(())
}

fn validate_action_agent_identity(
    connection: &Connection,
    record: &ActionRecord,
) -> Result<(), StorageError> {
    match (&record.agent_id, &record.model_hash) {
        (None, None) => Ok(()),
        (Some(agent_id), Some(model_hash)) => {
            let expected: Option<String> = connection
                .query_row(
                    "SELECT model_hash FROM agents WHERE agent_id = ?1",
                    [agent_id],
                    |row| row.get(0),
                )
                .optional()?;
            if expected.as_deref() != Some(model_hash.as_str()) {
                return Err(StorageError::InvalidRecord("action.agent_model_identity"));
            }
            Ok(())
        }
        _ => Err(StorageError::InvalidRecord("action.agent_model_identity")),
    }
}

fn is_sha256_hex(value: &str) -> bool {
    value.len() == 64 && value.bytes().all(|byte| byte.is_ascii_hexdigit())
}

fn validate_evaluation_run(record: &EvaluationRunRecord) -> Result<(), StorageError> {
    if record.evaluation_run_id.trim().is_empty()
        || record.candidate_agent_id.trim().is_empty()
        || record.config_id.trim().is_empty()
        || record.config_version == 0
        || record.bootstrap_iterations == 0
        || record.created_at_utc.trim().is_empty()
        || (record.status == EvaluationRunStatus::Completed && record.report.is_none())
    {
        return Err(StorageError::InvalidRecord("evaluation_run"));
    }
    if let Some(report) = &record.report {
        if report.schema_version != REPORT_SCHEMA_VERSION
            || report.metadata.evaluation_id != record.evaluation_run_id
            || report.metadata.candidate_agent_id != record.candidate_agent_id
            || report.metadata.config_id != record.config_id
            || report.metadata.config_version != record.config_version
            || report.metadata.evaluation_seed != record.seed
        {
            return Err(StorageError::InvalidRecord(
                "evaluation_run.report_identity",
            ));
        }
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use serde_json::json;

    use super::*;
    use crate::metrics::{build_evaluation_report, BootstrapConfig, PromotionRules};
    use crate::model::{EvaluationMetadata, EvaluationSample};
    use crate::replay::{ReplayEvent, ReplaySeat, ReplayVisibility, REPLAY_SCHEMA_VERSION};

    fn tournament() -> TournamentRecord {
        TournamentRecord {
            tournament_id: "t-1".into(),
            ruleset_id: "sng6_regular_65_35_v1".into(),
            ruleset_version: 1,
            seed: u64::MAX,
            status: TournamentStatus::Running,
            config: json!({"starting_stack": 1500}),
            started_at_utc: "2026-08-16T00:00:00Z".into(),
            completed_at_utc: None,
        }
    }

    fn replay() -> ReplayDocument {
        ReplayDocument {
            schema_version: REPLAY_SCHEMA_VERSION,
            tournament_id: "t-1".into(),
            ruleset_id: "sng6_regular_65_35_v1".into(),
            ruleset_version: 1,
            tournament_seed: u64::MAX,
            seats: (0..6)
                .map(|seat| ReplaySeat {
                    seat,
                    participant_id: format!("player-{seat}"),
                    is_human: seat == 0,
                    agent_manifest_hash: None,
                })
                .collect(),
            events: vec![ReplayEvent {
                sequence: 0,
                hand_number: 1,
                event_type: "hand_started".into(),
                actor_seat: None,
                visibility: ReplayVisibility::AuditPrivate,
                payload: json!({"deck": ["As", "Kd"]}),
            }],
        }
    }

    #[test]
    fn migration_creates_versioned_schema_indexes_and_pragmas() {
        let store = SqliteStore::open_in_memory().unwrap();
        assert_eq!(store.schema_version().unwrap(), LATEST_SCHEMA_VERSION);
        let foreign_keys: u8 = store
            .connection()
            .query_row("PRAGMA foreign_keys", [], |row| row.get(0))
            .unwrap();
        assert_eq!(foreign_keys, 1);
        for table in [
            "tournaments",
            "hands",
            "actions",
            "agents",
            "evaluation_runs",
        ] {
            let exists: bool = store
                .connection()
                .query_row(
                    "SELECT EXISTS(SELECT 1 FROM sqlite_master WHERE type='table' AND name=?1)",
                    [table],
                    |row| row.get(0),
                )
                .unwrap();
            assert!(exists, "missing table {table}");
        }
        let action_indexes: u32 = store
            .connection()
            .query_row(
                "SELECT COUNT(*) FROM sqlite_master WHERE type='index' AND tbl_name='actions'",
                [],
                |row| row.get(0),
            )
            .unwrap();
        assert!(action_indexes >= 3);
        store.optimize().unwrap();
    }

    #[test]
    fn foreign_keys_and_u64_seed_storage_are_enforced() {
        let store = SqliteStore::open_in_memory().unwrap();
        store.insert_tournament(&tournament()).unwrap();
        let stored_seed: String = store
            .connection()
            .query_row(
                "SELECT seed_u64 FROM tournaments WHERE tournament_id='t-1'",
                [],
                |row| row.get(0),
            )
            .unwrap();
        assert_eq!(stored_seed, u64::MAX.to_string());

        let missing_parent = HandRecord {
            hand_id: "h-missing".into(),
            tournament_id: "does-not-exist".into(),
            hand_number: 1,
            level_index: 0,
            button_seat: 0,
            small_blind: 10,
            big_blind: 20,
            board: json!([]),
            result: None,
            replay_hash: None,
            started_at_utc: "2026-08-16T00:00:00Z".into(),
            completed_at_utc: None,
        };
        assert!(matches!(
            store.insert_hand(&missing_parent),
            Err(StorageError::Sqlite(_))
        ));
    }

    #[test]
    fn replay_round_trip_verifies_hash() {
        let store = SqliteStore::open_in_memory().unwrap();
        store.insert_tournament(&tournament()).unwrap();
        let expected = replay();
        let hash = store.save_replay(&expected).unwrap();
        assert_eq!(hash.len(), 64);
        assert_eq!(store.load_replay("t-1").unwrap(), Some(expected));

        store
            .connection()
            .execute(
                "UPDATE tournaments SET replay_hash = ?1 WHERE tournament_id = 't-1'",
                ["0000000000000000000000000000000000000000000000000000000000000000"],
            )
            .unwrap();
        assert!(matches!(
            store.load_replay("t-1"),
            Err(StorageError::InvalidReplay(_))
        ));
    }

    #[test]
    fn replay_identity_must_match_the_tournament() {
        let store = SqliteStore::open_in_memory().unwrap();
        store.insert_tournament(&tournament()).unwrap();
        let mut mismatched = replay();
        mismatched.tournament_seed = 123;
        assert!(matches!(
            store.save_replay(&mismatched),
            Err(StorageError::InvalidReplay(_))
        ));
    }

    #[test]
    fn replay_cannot_overwrite_a_different_committed_hash() {
        let store = SqliteStore::open_in_memory().unwrap();
        store.insert_tournament(&tournament()).unwrap();
        let original = replay();
        store.save_replay(&original).unwrap();

        let mut conflicting = original;
        conflicting.events[0].payload = json!({"deck": ["Ac", "Kh"]});
        assert!(store.save_replay(&conflicting).is_err());
        assert_eq!(
            store.load_replay("t-1").unwrap().unwrap().events[0].payload,
            json!({"deck": ["As", "Kd"]})
        );
    }

    #[test]
    fn agent_identity_is_immutable_and_idempotent() {
        let store = SqliteStore::open_in_memory().unwrap();
        let manifest = AgentManifest::new(
            "candidate",
            "Candidate",
            "3".repeat(64),
            "onnx-fp32",
            "observation.v1",
            "discrete_bets.v1",
        );
        store
            .upsert_agent(&manifest, "2026-08-16T00:00:00Z")
            .unwrap();
        store
            .upsert_agent(&manifest, "2026-08-17T00:00:00Z")
            .unwrap();

        let mut conflicting = manifest;
        conflicting.model_hash = "4".repeat(64);
        assert!(matches!(
            store.upsert_agent(&conflicting, "2026-08-17T00:00:00Z"),
            Err(StorageError::InvalidRecord("agent.immutable_identity"))
        ));
    }

    #[test]
    fn completion_conflicts_are_compared_and_rejected() {
        let mut store = SqliteStore::open_in_memory().unwrap();
        store.insert_tournament(&tournament()).unwrap();
        let hand = HandRecord {
            hand_id: "t-1:hand:1".into(),
            tournament_id: "t-1".into(),
            hand_number: 1,
            level_index: 0,
            button_seat: 0,
            small_blind: 10,
            big_blind: 20,
            board: json!([]),
            result: Some(json!({"winner": 0})),
            replay_hash: None,
            started_at_utc: "2026-08-16T00:00:00Z".into(),
            completed_at_utc: Some("2026-08-16T00:01:00Z".into()),
        };
        let action = ActionRecord {
            tournament_id: "t-1".into(),
            hand_id: hand.hand_id.clone(),
            sequence: 0,
            agent_id: None,
            seat: 0,
            street: "preflop".into(),
            action_kind: "call".into(),
            amount: 20,
            observation_hash: None,
            decision: json!({"action": "call"}),
            model_hash: None,
            latency_micros: 10,
            created_at_utc: "2026-08-16T00:00:01Z".into(),
        };
        let replay = replay();
        store
            .persist_completed_tournament(
                "t-1",
                std::slice::from_ref(&hand),
                std::slice::from_ref(&action),
                &replay,
                "2026-08-16T00:01:00Z",
            )
            .unwrap();
        // Repeating identical semantic rows with different wall-clock storage
        // timestamps is idempotent.
        let mut repeated_hand = hand.clone();
        repeated_hand.started_at_utc = "2026-08-17T00:00:00Z".into();
        let mut repeated_action = action.clone();
        repeated_action.created_at_utc = "2026-08-17T00:00:01Z".into();
        store
            .persist_completed_tournament(
                "t-1",
                std::slice::from_ref(&repeated_hand),
                std::slice::from_ref(&repeated_action),
                &replay,
                "2026-08-17T00:01:00Z",
            )
            .unwrap();

        let mut conflicting_hand = hand.clone();
        conflicting_hand.result = Some(json!({"winner": 1}));
        assert!(matches!(
            store.persist_completed_tournament(
                "t-1",
                &[conflicting_hand],
                std::slice::from_ref(&action),
                &replay,
                "2026-08-17T00:01:00Z",
            ),
            Err(StorageError::InvalidRecord(
                "completed_tournament.hand_conflict"
            ))
        ));

        let mut conflicting_action = action;
        conflicting_action.amount = 21;
        assert!(matches!(
            store.persist_completed_tournament(
                "t-1",
                &[hand],
                &[conflicting_action],
                &replay,
                "2026-08-17T00:01:00Z",
            ),
            Err(StorageError::InvalidRecord(
                "completed_tournament.action_conflict"
            ))
        ));
    }

    #[test]
    fn actions_are_ordered_and_unique_per_hand() {
        let store = SqliteStore::open_in_memory().unwrap();
        store.insert_tournament(&tournament()).unwrap();
        store
            .insert_hand(&HandRecord {
                hand_id: "h-1".into(),
                tournament_id: "t-1".into(),
                hand_number: 1,
                level_index: 0,
                button_seat: 0,
                small_blind: 10,
                big_blind: 20,
                board: json!([]),
                result: None,
                replay_hash: None,
                started_at_utc: "2026-08-16T00:00:00Z".into(),
                completed_at_utc: None,
            })
            .unwrap();
        let action = ActionRecord {
            tournament_id: "t-1".into(),
            hand_id: "h-1".into(),
            sequence: 0,
            agent_id: None,
            seat: 0,
            street: "preflop".into(),
            action_kind: "call".into(),
            amount: 20,
            observation_hash: Some("1".repeat(64)),
            decision: json!({"action": "call", "amount": 20}),
            model_hash: None,
            latency_micros: 800,
            created_at_utc: "2026-08-16T00:00:01Z".into(),
        };
        assert!(store.insert_action(&action).unwrap() > 0);
        assert!(matches!(
            store.insert_action(&action),
            Err(StorageError::Sqlite(_))
        ));
    }

    #[test]
    fn rejects_database_from_a_future_schema() {
        let connection = Connection::open_in_memory().unwrap();
        connection
            .pragma_update(None, "user_version", LATEST_SCHEMA_VERSION + 1)
            .unwrap();
        assert!(matches!(
            SqliteStore::from_connection(connection),
            Err(StorageError::FutureSchema { .. })
        ));
    }

    #[test]
    fn evaluation_report_round_trips_with_immutable_identity() {
        let store = SqliteStore::open_in_memory().unwrap();
        let manifest = AgentManifest::new(
            "candidate",
            "Candidate",
            "2".repeat(64),
            "onnx-fp32",
            "observation.v1",
            "discrete_bets.v1",
        );
        store
            .upsert_agent(&manifest, "2026-08-16T00:00:00Z")
            .unwrap();
        let metadata = EvaluationMetadata {
            evaluation_id: "eval-1".into(),
            generated_at_utc: "2026-08-16T01:00:00Z".into(),
            config_id: "sng6_regular_65_35_v1".into(),
            config_version: 1,
            candidate_agent_id: "candidate".into(),
            evaluation_seed: 77,
            paid_places: 2,
            expected_seats: 6,
        };
        let report = build_evaluation_report(
            metadata,
            &[EvaluationSample {
                sample_id: "sample-1".into(),
                seed: 1,
                lineup_id: "mixed".into(),
                candidate_seat: 0,
                finish_position: 6,
                payout: 0.0,
                entry_fee: 100.0,
                cashed: false,
                paired_baselines: vec![],
            }],
            BootstrapConfig {
                iterations: 20,
                confidence: 0.95,
                seed: 77,
            },
            &PromotionRules::default(),
            false,
        )
        .unwrap();
        let record = EvaluationRunRecord {
            evaluation_run_id: "eval-1".into(),
            candidate_agent_id: "candidate".into(),
            config_id: "sng6_regular_65_35_v1".into(),
            config_version: 1,
            status: EvaluationRunStatus::Completed,
            seed: 77,
            lineup: json!(["mixed"]),
            bootstrap_iterations: 20,
            report: Some(report.clone()),
            created_at_utc: "2026-08-16T00:00:00Z".into(),
            completed_at_utc: Some("2026-08-16T01:00:00Z".into()),
        };
        store.upsert_evaluation_run(&record).unwrap();
        assert_eq!(
            store.load_evaluation_report("eval-1").unwrap(),
            Some(report)
        );

        let mut changed_identity = record;
        changed_identity.seed = 78;
        changed_identity.report = None;
        changed_identity.status = EvaluationRunStatus::Running;
        assert!(matches!(
            store.upsert_evaluation_run(&changed_identity),
            Err(StorageError::InvalidRecord(
                "evaluation_run.immutable_identity"
            ))
        ));
    }
}
