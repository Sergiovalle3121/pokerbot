use std::collections::HashMap;
use std::sync::Arc;

use poker_engine::{evaluate_best, ActionBucket, Bot, Decision, Observation, Street};
use poker_eval::AgentManifest;
use serde::Deserialize;
use sha2::{Digest, Sha256};

use crate::onnx_agent::{ACTION_SCHEMA_VERSION, FEATURE_SCHEMA_VERSION};

const ARTIFACT: &str = include_str!("../../../models/tabular_mc_sng6_v2.json");

#[derive(Deserialize)]
struct Artifact {
    trained: bool,
    strength_label: String,
    states: HashMap<String, Entry>,
}

#[derive(Deserialize)]
struct Entry {
    action_id: u8,
}

#[derive(Clone)]
pub struct TabularAgentFactory {
    states: Arc<HashMap<String, Entry>>,
    model_hash: String,
}

impl TabularAgentFactory {
    pub fn load_embedded() -> Result<Self, String> {
        let artifact: Artifact =
            serde_json::from_str(ARTIFACT).map_err(|error| error.to_string())?;
        if !artifact.trained
            || artifact.strength_label != "experimental"
            || artifact.states.is_empty()
        {
            return Err("tabular artifact has invalid training provenance".to_owned());
        }
        Ok(Self {
            states: Arc::new(artifact.states),
            model_hash: format!("{:x}", Sha256::digest(ARTIFACT.as_bytes())),
        })
    }

    pub fn create_agent(&self) -> TabularAgent {
        TabularAgent {
            states: Arc::clone(&self.states),
            model_hash: self.model_hash.clone(),
        }
    }

    pub fn manifest(&self) -> AgentManifest {
        AgentManifest::new(
            "tabular-mc-sng6-v2",
            "tabular-mc-sng6-v2",
            &self.model_hash,
            "pokerlab-tabular-json",
            FEATURE_SCHEMA_VERSION,
            ACTION_SCHEMA_VERSION,
        )
    }
}

pub struct TabularAgent {
    states: Arc<HashMap<String, Entry>>,
    model_hash: String,
}

impl Bot for TabularAgent {
    fn decide(&mut self, observation: &Observation) -> Decision {
        let key = state_key(observation);
        let learned = self
            .states
            .get(&key)
            .and_then(|entry| bucket(entry.action_id));
        let legal = learned
            .and_then(|chosen| {
                observation
                    .legal_actions
                    .iter()
                    .find(|action| action.bucket == chosen)
            })
            .or_else(|| {
                observation
                    .legal_actions
                    .iter()
                    .find(|action| action.bucket == ActionBucket::CheckCall)
            })
            .unwrap_or(&observation.legal_actions[0]);
        Decision::baseline(legal.action, legal.bucket, self.model_hash.clone())
    }
}

fn bucket(action_id: u8) -> Option<ActionBucket> {
    Some(match action_id {
        0 => ActionBucket::Fold,
        1 => ActionBucket::CheckCall,
        2 => ActionBucket::RaiseMin,
        3 => ActionBucket::Pot33,
        4 => ActionBucket::Pot50,
        5 => ActionBucket::Pot75,
        6 => ActionBucket::Pot100,
        7 => ActionBucket::Pot150,
        8 => ActionBucket::Pot200,
        9 => ActionBucket::AllIn,
        _ => return None,
    })
}

fn state_key(o: &Observation) -> String {
    let mut ranks = [
        o.hero_hole_cards[0].rank() as u8 + 2,
        o.hero_hole_cards[1].rank() as u8 + 2,
    ];
    ranks.sort_unstable_by(|a, b| b.cmp(a));
    let suited = u8::from(o.hero_hole_cards[0].suit() == o.hero_hole_cards[1].suit());
    let pair = u8::from(ranks[0] == ranks[1]);
    let stack = o.players[o.acting_seat].stack;
    let bb = o.big_blind.max(1);
    let street = format!("{:?}", o.street).to_ascii_lowercase();
    let hand = if o.street == Street::Preflop {
        format!("r{}:{}:{suited}:{pair}", ranks[0], ranks[1])
    } else {
        let cards: Vec<_> = o.hero_hole_cards.iter().chain(&o.board).copied().collect();
        let category = evaluate_best(&cards)
            .map(|value| value.category as u8)
            .unwrap_or(0);
        format!("h{category}:r{}:s{suited}", ranks[0] / 3)
    };
    format!(
        "{street}|{hand}|s{}|c{}|p{}",
        (stack / (5 * bb)).min(7),
        (o.to_call / bb).min(5),
        (o.acting_seat + 6 - o.button) % 6
    )
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn embedded_trained_policy_loads() {
        let factory = TabularAgentFactory::load_embedded().unwrap();
        assert_eq!(factory.manifest().agent_id, "tabular-mc-sng6-v2");
    }
}
