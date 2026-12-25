//! The trained policy without ONNX Runtime. It mirrors
//! `crates/poker-server/src/policy_agent.rs` line by line where it can.

use std::rc::Rc;

use poker_engine::{
    ActionProbability, BaselineBot, BaselineStyle, Bot, CompletedBetting, Decision, Observation,
    SCHEMA_VERSION,
};
use poker_eval::AgentManifest;
use poker_policy::absent_rule::{takes_the_blinds, ABSENT_RULE_VERSION};
use poker_policy::features::{
    action_index, encode_with_strength, layout_sha256, legal_mask, ACTION_COUNT,
    ACTION_SCHEMA_VERSION, FEATURE_COUNT, FEATURE_SCHEMA_VERSION, FOLD,
};
use poker_policy::memory::TableMemory;
use poker_policy::river_rule::{forbids_fold, RIVER_RULE_VERSION};
use poker_policy::strength::{hand_strength, Strength};
use poker_policy::styles::SplitMix64;

/// Name, evidence and weights of the bot that the page was built with.
mod bot {
    include!("../../generated/bot.rs");
}

/// One fully connected layer, stored by input so that the inputs that are zero,
/// which are most of them, cost nothing.
struct Layer {
    outputs: usize,
    weights: Vec<f32>,
    bias: Vec<f32>,
}

impl Layer {
    fn run(&self, inputs: impl Iterator<Item = f32>) -> Vec<f32> {
        let mut sums = self.bias.clone();
        for (value, weights) in inputs.zip(self.weights.chunks_exact(self.outputs)) {
            if value != 0.0 {
                for (sum, weight) in sums.iter_mut().zip(weights) {
                    *sum += value * weight;
                }
            }
        }
        sums
    }
}

struct Network(Vec<Layer>);

impl Network {
    /// `bytes` are the weights of every layer, input by input, and then its
    /// biases, as little-endian floats. `sizes` goes from the inputs to the outputs.
    fn read(bytes: &[u8], sizes: &[usize]) -> Option<Self> {
        let total: usize = sizes.windows(2).map(|pair| (pair[0] + 1) * pair[1]).sum();
        let ends = (sizes.first(), sizes.last());
        if bytes.len() != total * 4 || ends != (Some(&FEATURE_COUNT), Some(&ACTION_COUNT)) {
            return None;
        }
        let mut numbers = bytes
            .chunks_exact(4)
            .map(|bytes| f32::from_le_bytes([bytes[0], bytes[1], bytes[2], bytes[3]]));
        let layers = sizes.windows(2).map(|pair| Layer {
            outputs: pair[1],
            weights: numbers.by_ref().take(pair[0] * pair[1]).collect(),
            bias: numbers.by_ref().take(pair[1]).collect(),
        });
        Some(Self(layers.collect()))
    }

    fn infer(&self, features: &[u8; FEATURE_COUNT]) -> [f32; ACTION_COUNT] {
        let inputs = features
            .iter()
            .map(|byte| f32::from(*byte) * bot::INPUT_SCALE);
        let mut values = self.0[0].run(inputs);
        for layer in &self.0[1..] {
            values = layer.run(values.iter().map(|value| value.max(0.0)));
        }
        let mut logits = [0.0; ACTION_COUNT];
        logits.copy_from_slice(&values);
        logits
    }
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

/// The bot of this page, with what the server's code asks of a model.
#[derive(Clone)]
pub struct ModelFactory(Rc<Network>);

pub struct ModelStatus {
    pub artifact_status: Option<String>,
    pub strength_label: &'static str,
    pub model_sha256: Option<String>,
}

impl ModelFactory {
    /// Nothing if the bot was trained with another meaning of its inputs, or plays with a
    /// rule that is not in this code.
    pub fn load() -> Option<Self> {
        let network = Network::read(bot::WEIGHTS, bot::LAYER_SIZES)?;
        let known = bot::LAYOUT_SHA256 == layout_sha256()
            && matches!(bot::RIVER_RULE, None | Some(RIVER_RULE_VERSION))
            && matches!(bot::ABSENT_RULE, None | Some(ABSENT_RULE_VERSION));
        known.then(|| Self(Rc::new(network)))
    }

    pub fn status(&self) -> ModelStatus {
        ModelStatus {
            artifact_status: Some(bot::ARTIFACT_STATUS.to_owned()),
            strength_label: bot::STRENGTH_LABEL,
            model_sha256: Some(bot::MODEL_SHA256.to_owned()),
        }
    }

    pub fn manifest_hash(&self) -> &str {
        bot::MANIFEST_SHA256
    }

    pub fn storage_manifest(&self) -> AgentManifest {
        AgentManifest::new(
            format!("{}@{}", bot::AGENT_ID, &self.manifest_hash()[..12]),
            bot::AGENT_ID,
            bot::MODEL_SHA256,
            "onnx-fp32",
            FEATURE_SCHEMA_VERSION,
            ACTION_SCHEMA_VERSION,
        )
    }

    pub fn create_agent(&self, seed: u64, fallback_style: BaselineStyle) -> ModelAgent {
        ModelAgent {
            network: self.0.clone(),
            memory: TableMemory::new(),
            random: SplitMix64(seed),
            known_strength: None,
            fallback: BaselineBot::new(fallback_style, seed ^ 0xa076_1d64_78bd_642f),
        }
    }
}

/// One seat's player. Agents share the network and nothing else.
pub struct ModelAgent {
    network: Rc<Network>,
    memory: TableMemory,
    random: SplitMix64,
    /// Strength of the current cards, kept for the rest of the street.
    known_strength: Option<(u64, usize, Strength)>,
    fallback: BaselineBot,
}

impl ModelAgent {
    fn strength(&mut self, observation: &Observation) -> Option<Strength> {
        let key = (observation.hand_number, observation.board.len());
        if let Some((hand, cards, strength)) = self.known_strength {
            if (hand, cards) == key {
                return Some(strength);
            }
        }
        let strength = hand_strength(observation.hero_hole_cards, &observation.board)?;
        self.known_strength = Some((key.0, key.1, strength));
        Some(strength)
    }

    fn distribution(&mut self, observation: &Observation) -> Option<[f32; ACTION_COUNT]> {
        if bot::ABSENT_RULE.is_some() {
            if let Some(raise) = takes_the_blinds(observation, &self.memory) {
                let mut only = [0.0; ACTION_COUNT];
                only[raise] = 1.0;
                return Some(only);
            }
        }
        let strength = self.strength(observation)?;
        let mut features = [0u8; FEATURE_COUNT];
        encode_with_strength(observation, &self.memory, &strength, &mut features).ok()?;
        let logits = self.network.infer(&features);
        let mut legal = legal_mask(observation);
        // Before the rare actions go: after them, the fold can be all that is left.
        if bot::RIVER_RULE.is_some() && forbids_fold(&features) {
            legal[FOLD] = false;
        }
        action_probabilities(&logits, &legal, bot::MINIMUM_PROBABILITY)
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
        let Some(probabilities) = self.distribution(observation) else {
            let mut decision = self.fallback.decide(observation);
            decision.latency_micros = 0;
            return decision;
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
            latency_micros: 0,
            model_hash: bot::MODEL_SHA256.to_owned(),
        }
    }

    fn hand_completed(&mut self, betting: &CompletedBetting<'_>) {
        self.memory.record(betting);
    }
}
