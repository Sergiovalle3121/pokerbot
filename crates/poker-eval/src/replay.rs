use std::collections::BTreeSet;

use serde::{Deserialize, Serialize};
use serde_json::Value;
use sha2::{Digest, Sha256};
use thiserror::Error;

pub const REPLAY_SCHEMA_VERSION: u32 = 1;

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct ReplaySeat {
    pub seat: u8,
    pub participant_id: String,
    pub is_human: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub agent_manifest_hash: Option<String>,
}

/// `AuditPrivate` events may include the deck and hole cards. They are for a
/// completed local replay and must never enter a live player's observation.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum ReplayVisibility {
    Public,
    AuditPrivate,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct ReplayEvent {
    pub sequence: u64,
    pub hand_number: u32,
    pub event_type: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub actor_seat: Option<u8>,
    pub visibility: ReplayVisibility,
    pub payload: Value,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct ReplayDocument {
    pub schema_version: u32,
    pub tournament_id: String,
    pub ruleset_id: String,
    pub ruleset_version: u32,
    pub tournament_seed: u64,
    pub seats: Vec<ReplaySeat>,
    pub events: Vec<ReplayEvent>,
}

#[derive(Debug, Error, PartialEq, Eq)]
pub enum ReplayValidationError {
    #[error("unsupported replay schema version {found}; expected {expected}")]
    UnsupportedSchema { found: u32, expected: u32 },
    #[error("replay identifier fields must not be empty")]
    EmptyIdentifier,
    #[error("ruleset version must be greater than zero")]
    InvalidRulesetVersion,
    #[error("replay seats must be unique, contiguous, and contain at least two players")]
    InvalidSeats,
    #[error("participant identifiers must be non-empty and unique")]
    InvalidParticipants,
    #[error("agent manifest identities must be SHA-256 hex digests")]
    InvalidAgentManifestHash,
    #[error("event sequences must be contiguous from zero")]
    InvalidSequence,
    #[error("replay must contain at least one event")]
    NoEvents,
    #[error("hand numbers must start at one and never decrease")]
    InvalidHandNumber,
    #[error("event {sequence} has an unknown actor seat")]
    UnknownActorSeat { sequence: u64 },
    #[error("event {sequence} has an empty event type")]
    EmptyEventType { sequence: u64 },
    #[error("could not serialize replay: {0}")]
    Serialization(String),
}

impl ReplayDocument {
    pub fn validate(&self) -> Result<(), ReplayValidationError> {
        if self.schema_version != REPLAY_SCHEMA_VERSION {
            return Err(ReplayValidationError::UnsupportedSchema {
                found: self.schema_version,
                expected: REPLAY_SCHEMA_VERSION,
            });
        }
        if self.tournament_id.trim().is_empty() || self.ruleset_id.trim().is_empty() {
            return Err(ReplayValidationError::EmptyIdentifier);
        }
        if self.ruleset_version == 0 {
            return Err(ReplayValidationError::InvalidRulesetVersion);
        }
        if self.seats.len() < 2 || self.seats.len() > u8::MAX as usize + 1 {
            return Err(ReplayValidationError::InvalidSeats);
        }

        let seats: BTreeSet<_> = self.seats.iter().map(|seat| seat.seat).collect();
        if seats.len() != self.seats.len()
            || !seats
                .iter()
                .copied()
                .eq((0..self.seats.len()).map(|seat| seat as u8))
        {
            return Err(ReplayValidationError::InvalidSeats);
        }
        let participants: BTreeSet<_> = self
            .seats
            .iter()
            .map(|seat| seat.participant_id.as_str())
            .collect();
        if participants.len() != self.seats.len()
            || participants
                .iter()
                .any(|participant| participant.trim().is_empty())
        {
            return Err(ReplayValidationError::InvalidParticipants);
        }
        if self.seats.iter().any(|seat| {
            seat.agent_manifest_hash.as_ref().is_some_and(|hash| {
                hash.len() != 64 || !hash.bytes().all(|byte| byte.is_ascii_hexdigit())
            })
        }) {
            return Err(ReplayValidationError::InvalidAgentManifestHash);
        }

        if self.events.is_empty() {
            return Err(ReplayValidationError::NoEvents);
        }
        let mut previous_hand = 1;
        for (expected_sequence, event) in self.events.iter().enumerate() {
            if event.sequence != expected_sequence as u64 {
                return Err(ReplayValidationError::InvalidSequence);
            }
            if event.hand_number == 0
                || (expected_sequence == 0 && event.hand_number != 1)
                || event.hand_number < previous_hand
            {
                return Err(ReplayValidationError::InvalidHandNumber);
            }
            previous_hand = event.hand_number;
            if event.event_type.trim().is_empty() {
                return Err(ReplayValidationError::EmptyEventType {
                    sequence: event.sequence,
                });
            }
            if event.actor_seat.is_some_and(|seat| !seats.contains(&seat)) {
                return Err(ReplayValidationError::UnknownActorSeat {
                    sequence: event.sequence,
                });
            }
        }
        Ok(())
    }

    /// Returns the SHA-256 of the validated, compact JSON representation.
    /// Runtime latency is retained in the stored audit document but excluded
    /// from this reproducibility identity because it necessarily varies across
    /// machines and runs.
    /// This is an integrity/reproducibility fingerprint, not authentication.
    pub fn canonical_hash_sha256(&self) -> Result<String, ReplayValidationError> {
        self.validate()?;
        let mut canonical = serde_json::to_value(self)
            .map_err(|error| ReplayValidationError::Serialization(error.to_string()))?;
        remove_nondeterministic_latency(&mut canonical);
        let encoded = serde_json::to_vec(&canonical)
            .map_err(|error| ReplayValidationError::Serialization(error.to_string()))?;
        Ok(format!("{:x}", Sha256::digest(encoded)))
    }

    pub fn verify_hash(&self, expected_sha256: &str) -> Result<bool, ReplayValidationError> {
        Ok(self
            .canonical_hash_sha256()?
            .eq_ignore_ascii_case(expected_sha256))
    }
}

fn remove_nondeterministic_latency(value: &mut Value) {
    match value {
        Value::Object(object) => {
            object.remove("latency_micros");
            object.remove("decision_latency_micros");
            for nested in object.values_mut() {
                remove_nondeterministic_latency(nested);
            }
        }
        Value::Array(values) => {
            for nested in values {
                remove_nondeterministic_latency(nested);
            }
        }
        _ => {}
    }
}

#[cfg(test)]
mod tests {
    use serde_json::json;

    use super::*;

    fn replay() -> ReplayDocument {
        ReplayDocument {
            schema_version: REPLAY_SCHEMA_VERSION,
            tournament_id: "t-1".into(),
            ruleset_id: "sng6_regular_65_35_v1".into(),
            ruleset_version: 1,
            tournament_seed: 42,
            seats: (0..6)
                .map(|seat| ReplaySeat {
                    seat,
                    participant_id: format!("player-{seat}"),
                    is_human: seat == 0,
                    agent_manifest_hash: (seat != 0).then(|| format!("{seat:064x}")),
                })
                .collect(),
            events: vec![
                ReplayEvent {
                    sequence: 0,
                    hand_number: 1,
                    event_type: "hand_started".into(),
                    actor_seat: None,
                    visibility: ReplayVisibility::AuditPrivate,
                    payload: json!({"deck": ["As", "Kd"]}),
                },
                ReplayEvent {
                    sequence: 1,
                    hand_number: 1,
                    event_type: "action".into(),
                    actor_seat: Some(2),
                    visibility: ReplayVisibility::Public,
                    payload: json!({"kind": "raise", "amount": 60}),
                },
            ],
        }
    }

    #[test]
    fn validated_replay_hash_is_stable_and_sensitive_to_events() {
        let replay = replay();
        let hash = replay.canonical_hash_sha256().unwrap();
        assert_eq!(hash.len(), 64);
        assert!(replay.verify_hash(&hash.to_uppercase()).unwrap());

        let mut changed = replay.clone();
        changed.events[1].payload = json!({"kind": "call", "amount": 60});
        assert_ne!(hash, changed.canonical_hash_sha256().unwrap());
    }

    #[test]
    fn canonical_hash_excludes_runtime_latency_only() {
        let mut first = replay();
        first.events[1].payload = json!({
            "record": {"action": "call", "decision_latency_micros": 17},
            "latency_micros": 21
        });
        let mut second = first.clone();
        second.events[1].payload["record"]["decision_latency_micros"] = json!(900_000);
        second.events[1].payload["latency_micros"] = json!(800_000);
        assert_eq!(
            first.canonical_hash_sha256().unwrap(),
            second.canonical_hash_sha256().unwrap()
        );

        second.events[1].payload["record"]["action"] = json!("fold");
        assert_ne!(
            first.canonical_hash_sha256().unwrap(),
            second.canonical_hash_sha256().unwrap()
        );
    }

    #[test]
    fn rejects_sequence_gaps_and_unknown_seats() {
        let mut gap = replay();
        gap.events[1].sequence = 2;
        assert_eq!(gap.validate(), Err(ReplayValidationError::InvalidSequence));

        let mut unknown = replay();
        unknown.events[1].actor_seat = Some(6);
        assert_eq!(
            unknown.validate(),
            Err(ReplayValidationError::UnknownActorSeat { sequence: 1 })
        );
    }
}
