use std::collections::{BTreeMap, BTreeSet};

use serde::{Deserialize, Serialize};
use thiserror::Error;

pub const ROTATION_SCHEMA_VERSION: u32 = 1;

#[derive(Debug, Error, PartialEq, Eq)]
pub enum RotationError {
    #[error("a rotation needs at least two agents")]
    TooFewAgents,
    #[error("agent identifiers must be non-empty and unique")]
    InvalidAgentIds,
    #[error("at least one common seed is required")]
    NoSeeds,
}

/// One cyclic assignment. Index `i` in `seat_to_agent` is physical seat `i`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct SeatRotation {
    pub common_seed: u64,
    pub seed_block: u32,
    pub rotation: u8,
    pub seat_to_agent: Vec<String>,
}

/// A common-random-number schedule with every agent occupying every seat once
/// per seed block.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct RotationSchedule {
    pub schema_version: u32,
    pub lineup_id: String,
    pub agents: Vec<String>,
    pub rotations: Vec<SeatRotation>,
}

impl RotationSchedule {
    pub fn cyclic(
        lineup_id: impl Into<String>,
        agents: Vec<String>,
        common_seeds: &[u64],
    ) -> Result<Self, RotationError> {
        if agents.len() < 2 {
            return Err(RotationError::TooFewAgents);
        }
        if common_seeds.is_empty() {
            return Err(RotationError::NoSeeds);
        }
        let unique: BTreeSet<_> = agents.iter().collect();
        if unique.len() != agents.len() || agents.iter().any(|agent| agent.trim().is_empty()) {
            return Err(RotationError::InvalidAgentIds);
        }

        let mut rotations = Vec::with_capacity(agents.len() * common_seeds.len());
        for (seed_block, &common_seed) in common_seeds.iter().enumerate() {
            for rotation in 0..agents.len() {
                let seat_to_agent = (0..agents.len())
                    .map(|seat| {
                        let agent_index = (seat + agents.len() - rotation) % agents.len();
                        agents[agent_index].clone()
                    })
                    .collect();
                rotations.push(SeatRotation {
                    common_seed,
                    seed_block: seed_block as u32,
                    rotation: rotation as u8,
                    seat_to_agent,
                });
            }
        }

        Ok(Self {
            schema_version: ROTATION_SCHEMA_VERSION,
            lineup_id: lineup_id.into(),
            agents,
            rotations,
        })
    }

    /// Checks the stronger invariant used by promotion: within every seed
    /// block, each configured agent appears exactly once in each seat.
    pub fn is_complete(&self) -> bool {
        let seat_count = self.agents.len();
        if seat_count < 2 || self.rotations.is_empty() {
            return false;
        }
        let expected_agents: BTreeSet<_> = self.agents.iter().collect();
        if expected_agents.len() != seat_count {
            return false;
        }

        let mut blocks: BTreeMap<u32, Vec<&SeatRotation>> = BTreeMap::new();
        for rotation in &self.rotations {
            blocks
                .entry(rotation.seed_block)
                .or_default()
                .push(rotation);
        }

        blocks.values().all(|block| {
            if block.len() != seat_count {
                return false;
            }
            let rotations: BTreeSet<_> = block.iter().map(|entry| entry.rotation).collect();
            if rotations.len() != seat_count
                || !rotations
                    .iter()
                    .copied()
                    .eq((0..seat_count).map(|value| value as u8))
            {
                return false;
            }

            (0..seat_count).all(|seat| {
                let occupants: BTreeSet<_> = block
                    .iter()
                    .filter_map(|entry| entry.seat_to_agent.get(seat))
                    .collect();
                occupants == expected_agents
            })
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn agents() -> Vec<String> {
        (0..6).map(|seat| format!("agent-{seat}")).collect()
    }

    #[test]
    fn cyclic_schedule_rotates_every_agent_through_every_seat() {
        let schedule = RotationSchedule::cyclic("mixed", agents(), &[17, 23]).unwrap();
        assert_eq!(schedule.rotations.len(), 12);
        assert!(schedule.is_complete());

        let first_block = &schedule.rotations[..6];
        let candidate_seats: Vec<_> = first_block
            .iter()
            .map(|rotation| {
                rotation
                    .seat_to_agent
                    .iter()
                    .position(|agent| agent == "agent-0")
                    .unwrap()
            })
            .collect();
        assert_eq!(candidate_seats, vec![0, 1, 2, 3, 4, 5]);
        assert!(first_block
            .iter()
            .all(|rotation| rotation.common_seed == 17));
    }

    #[test]
    fn incomplete_schedule_is_detected() {
        let mut schedule = RotationSchedule::cyclic("mixed", agents(), &[17]).unwrap();
        schedule.rotations.pop();
        assert!(!schedule.is_complete());
    }

    #[test]
    fn rejects_duplicate_agents_and_empty_seeds() {
        assert_eq!(
            RotationSchedule::cyclic("x", vec!["same".into(), "same".into()], &[1]),
            Err(RotationError::InvalidAgentIds)
        );
        assert_eq!(
            RotationSchedule::cyclic("x", agents(), &[]),
            Err(RotationError::NoSeeds)
        );
    }
}
