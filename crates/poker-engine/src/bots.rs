use crate::{
    ActionBucket, CompletedBetting, Decision, EngineError, LegalAction, Observation, PlayerAction,
    Rank, Street, Tournament, TournamentStatus,
};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};

/// A bot receives exactly an [`Observation`], never the engine's private state.
/// Keeping this boundary as a trait makes accidental hole-card sharing difficult
/// in both local play and self-play workers.
pub trait Bot {
    fn decide(&mut self, observation: &Observation) -> Decision;

    /// Called once after every hand of the table with its public betting, so a
    /// bot can learn how each opponent plays. Most bots have no use for it.
    fn hand_completed(&mut self, _betting: &CompletedBetting<'_>) {}
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum BaselineStyle {
    Random,
    Nit,
    Tag,
    Lag,
    CallingStation,
    Shove,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct BaselineBot {
    pub style: BaselineStyle,
    rng_state: u64,
}

impl BaselineBot {
    pub fn new(style: BaselineStyle, seed: u64) -> Self {
        Self {
            style,
            rng_state: seed,
        }
    }

    fn random_index(&mut self, upper: usize) -> usize {
        self.rng_state = self.rng_state.wrapping_add(0x9E37_79B9_7F4A_7C15);
        let mut value = self.rng_state;
        value = (value ^ (value >> 30)).wrapping_mul(0xBF58_476D_1CE4_E5B9);
        value = (value ^ (value >> 27)).wrapping_mul(0x94D0_49BB_1331_11EB);
        value ^= value >> 31;
        (value % upper.max(1) as u64) as usize
    }

    fn chance(&mut self, numerator: usize, denominator: usize) -> bool {
        self.random_index(denominator) < numerator
    }

    fn model_hash(&self) -> String {
        baseline_model_hash(self.style)
    }
}

/// Content identity of the built-in policy implementation and style contract.
///
/// A baseline has no ONNX file to hash.  Its model identity is therefore the
/// SHA-256 of this versioned policy descriptor, rather than a display name
/// pretending to be a digest.
pub fn baseline_model_hash(style: BaselineStyle) -> String {
    let descriptor = format!("pokerlab:baseline-policy:v1:{style:?}").to_ascii_lowercase();
    format!("{:x}", Sha256::digest(descriptor.as_bytes()))
}

impl Bot for BaselineBot {
    fn decide(&mut self, observation: &Observation) -> Decision {
        let legal = &observation.legal_actions;
        // Engine observations always have at least check/call. This fallback also
        // keeps externally deserialized malformed observations from panicking.
        if legal.is_empty() {
            return Decision::baseline(
                PlayerAction::Check,
                ActionBucket::CheckCall,
                self.model_hash(),
            );
        }

        let check_call = legal
            .iter()
            .find(|action| action.bucket == ActionBucket::CheckCall)
            .unwrap_or(&legal[0]);
        let fold = legal
            .iter()
            .find(|action| action.bucket == ActionBucket::Fold);
        let raises: Vec<&LegalAction> = legal
            .iter()
            .filter(|action| matches!(action.action, PlayerAction::RaiseTo(_)))
            .collect();
        let all_in = raises.iter().copied().find(|action| action.is_all_in);
        let min_raise = raises
            .iter()
            .copied()
            .find(|action| action.bucket == ActionBucket::RaiseMin)
            .or_else(|| raises.first().copied());
        let medium_raise = raises
            .iter()
            .copied()
            .find(|action| {
                matches!(
                    action.bucket,
                    ActionBucket::Pot50 | ActionBucket::Pot75 | ActionBucket::Pot100
                )
            })
            .or(min_raise);

        let strength = starting_strength(observation);
        let chosen = match self.style {
            BaselineStyle::Random => &legal[self.random_index(legal.len())],
            BaselineStyle::CallingStation => {
                if strength >= 19 && self.chance(1, 8) {
                    medium_raise.unwrap_or(check_call)
                } else {
                    check_call
                }
            }
            BaselineStyle::Shove => all_in.unwrap_or(check_call),
            BaselineStyle::Nit => {
                if strength >= 20 {
                    if self.chance(2, 3) {
                        min_raise.unwrap_or(check_call)
                    } else {
                        check_call
                    }
                } else if observation.to_call > 0 && strength < 14 {
                    fold.unwrap_or(check_call)
                } else {
                    check_call
                }
            }
            BaselineStyle::Tag => {
                if strength >= 18 && self.chance(2, 3) {
                    medium_raise.unwrap_or(check_call)
                } else if observation.to_call > 0 && strength < 11 {
                    fold.unwrap_or(check_call)
                } else {
                    check_call
                }
            }
            BaselineStyle::Lag => {
                if !raises.is_empty() && (strength >= 13 || self.chance(2, 5)) {
                    raises[self.random_index(raises.len())]
                } else if observation.to_call > 0 && strength < 7 && self.chance(1, 2) {
                    fold.unwrap_or(check_call)
                } else {
                    check_call
                }
            }
        };
        Decision::baseline(chosen.action, chosen.bucket, self.model_hash())
    }
}

/// Drives a tournament to completion with one independent bot instance per
/// seat. The safety limit catches strategy/engine deadlocks during batch jobs.
pub fn play_baseline_tournament(
    tournament: &mut Tournament,
    bots: &mut [BaselineBot],
    action_limit: usize,
) -> Result<usize, EngineError> {
    if bots.len() < tournament.players.len() {
        return Err(EngineError::InvalidConfig(
            "one baseline bot instance is required per seat".to_owned(),
        ));
    }
    let mut actions = 0usize;
    while tournament.status != TournamentStatus::Complete {
        if tournament.status != TournamentStatus::HandInProgress {
            tournament.start_next_hand()?;
        }
        if let Some(seat) = tournament.current_actor() {
            if actions >= action_limit {
                return Err(EngineError::ActionLimitExceeded);
            }
            let observation = tournament.observation(seat)?;
            let decision = bots[seat].decide(&observation);
            tournament.apply_decision(seat, &decision)?;
            actions += 1;
        }
        if let Some(betting) = tournament.completed_betting() {
            for bot in bots.iter_mut() {
                bot.hand_completed(&betting);
            }
        }
    }
    Ok(actions)
}

/// Small deterministic preflop-style score. Postflop baselines intentionally
/// remain weak; they are diverse opponents and smoke-test agents, not the model.
fn starting_strength(observation: &Observation) -> u8 {
    let first = observation.hero_hole_cards[0];
    let second = observation.hero_hole_cards[1];
    let high = first.rank().max(second.rank()) as u8;
    let low = first.rank().min(second.rank()) as u8;
    let pair_bonus = u8::from(first.rank() == second.rank()) * 10;
    let suited_bonus = u8::from(first.suit() == second.suit()) * 2;
    let connected_bonus = u8::from(high.saturating_sub(low) <= 2) * 2;
    let broadway_bonus = u8::from(low >= Rank::Ten as u8) * 2;
    let postflop_bonus = match observation.street {
        Street::Preflop => 0,
        Street::Flop | Street::Turn | Street::River => 2,
        Street::Complete => 0,
    };
    high + pair_bonus + suited_bonus + connected_bonus + broadway_bonus + postflop_bonus
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::TournamentConfig;

    #[test]
    fn baseline_driver_finishes_heads_up() {
        let mut tournament = Tournament::new(
            TournamentConfig::default(),
            vec!["one".to_owned(), "two".to_owned()],
            2026,
        )
        .unwrap();
        let mut bots = [
            BaselineBot::new(BaselineStyle::Tag, 1),
            BaselineBot::new(BaselineStyle::Lag, 2),
        ];
        let actions = play_baseline_tournament(&mut tournament, &mut bots, 100_000).unwrap();
        assert!(actions > 0);
        assert_eq!(tournament.status, TournamentStatus::Complete);
        assert_eq!(tournament.winner().unwrap().stack, 3_000);
    }

    #[test]
    fn baseline_policy_identity_is_a_stable_sha256() {
        let hash = baseline_model_hash(BaselineStyle::Tag);
        assert_eq!(hash.len(), 64);
        assert!(hash.bytes().all(|byte| byte.is_ascii_hexdigit()));
        assert_eq!(hash, baseline_model_hash(BaselineStyle::Tag));
        assert_ne!(hash, baseline_model_hash(BaselineStyle::Lag));
    }
}
