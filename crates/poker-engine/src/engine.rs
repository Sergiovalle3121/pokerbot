use crate::cards::EvaluationError;
use crate::types::*;
use crate::{evaluate_seven, Card, SCHEMA_VERSION};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::collections::BTreeSet;
use std::fmt;

#[derive(Clone, Debug, PartialEq, Eq)]
pub enum EngineError {
    InvalidConfig(String),
    InvalidSeat(usize),
    WrongActor { expected: usize, received: usize },
    NoHandInProgress,
    HandAlreadyInProgress,
    TournamentComplete,
    IllegalAction(String),
    DeckExhausted,
    Evaluation(EvaluationError),
    Serialization(String),
    ActionLimitExceeded,
}

impl fmt::Display for EngineError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::InvalidConfig(message) => {
                write!(f, "invalid tournament configuration: {message}")
            }
            Self::InvalidSeat(seat) => write!(f, "invalid seat {seat}"),
            Self::WrongActor { expected, received } => {
                write!(f, "seat {received} acted, but seat {expected} is next")
            }
            Self::NoHandInProgress => f.write_str("no hand is in progress"),
            Self::HandAlreadyInProgress => f.write_str("a hand is already in progress"),
            Self::TournamentComplete => f.write_str("the tournament is complete"),
            Self::IllegalAction(message) => write!(f, "illegal action: {message}"),
            Self::DeckExhausted => f.write_str("the deck is exhausted"),
            Self::Evaluation(error) => write!(f, "hand evaluation failed: {error}"),
            Self::Serialization(error) => write!(f, "serialization failed: {error}"),
            Self::ActionLimitExceeded => f.write_str("the action safety limit was exceeded"),
        }
    }
}

impl std::error::Error for EngineError {}

impl From<EvaluationError> for EngineError {
    fn from(value: EvaluationError) -> Self {
        Self::Evaluation(value)
    }
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct PotLayer {
    pub amount: u64,
    pub cap: u64,
    pub contributors: Vec<usize>,
    pub eligible: Vec<usize>,
}

/// Constructs main and side-pot layers from total hand contributions.
/// Folded players remain contributors but must be `false` in `eligible`.
pub fn build_side_pots(contributions: &[u64], eligible: &[bool]) -> Vec<PotLayer> {
    if contributions.len() != eligible.len() {
        return Vec::new();
    }
    let mut levels: Vec<u64> = contributions
        .iter()
        .copied()
        .filter(|value| *value > 0)
        .collect();
    levels.sort_unstable();
    levels.dedup();
    let mut previous = 0;
    let mut pots = Vec::with_capacity(levels.len());
    for cap in levels {
        let contributors: Vec<usize> = contributions
            .iter()
            .enumerate()
            .filter_map(|(seat, contribution)| (*contribution >= cap).then_some(seat))
            .collect();
        let amount = cap.saturating_sub(previous) * contributors.len() as u64;
        if amount > 0 {
            let pot_eligible = contributors
                .iter()
                .copied()
                .filter(|seat| eligible[*seat])
                .collect();
            pots.push(PotLayer {
                amount,
                cap,
                contributors,
                eligible: pot_eligible,
            });
        }
        previous = cap;
    }
    pots
}

/// Blind level for a hand, indexed by the number of already completed hands.
/// After the configured schedule, both blinds double every level.
pub fn blind_level_for_hand(
    config: &TournamentConfig,
    completed_hands: u64,
) -> Result<(usize, BlindLevel), EngineError> {
    if config.hands_per_level == 0 || config.blind_levels.is_empty() {
        return Err(EngineError::InvalidConfig(
            "hands_per_level and blind_levels must be non-zero".to_owned(),
        ));
    }
    let level_index = (completed_hands / config.hands_per_level) as usize;
    if let Some(level) = config.blind_levels.get(level_index) {
        return Ok((level_index, level.clone()));
    }
    let last_index = config.blind_levels.len() - 1;
    let doublings = level_index - last_index;
    let multiplier = 1u64
        .checked_shl(doublings.min(63) as u32)
        .unwrap_or(u64::MAX);
    let last = &config.blind_levels[last_index];
    Ok((
        level_index,
        BlindLevel {
            small_blind: last.small_blind.saturating_mul(multiplier),
            big_blind: last.big_blind.saturating_mul(multiplier),
        },
    ))
}

/// Returns `(small_blind_seat, big_blind_seat)`. In heads-up play the button
/// posts the small blind, as required by Hold'em rules.
pub fn blind_positions(button: usize, active_seats: &[usize]) -> Option<(usize, usize)> {
    if active_seats.len() < 2 || !active_seats.contains(&button) {
        return None;
    }
    if active_seats.len() == 2 {
        return Some((button, next_in(button, active_seats)?));
    }
    let small = next_in(button, active_seats)?;
    let big = next_in(small, active_seats)?;
    Some((small, big))
}

/// Generates the exact same Fisher-Yates permutation on every supported host.
pub fn shuffled_deck(seed: u64) -> Vec<Card> {
    let mut state = seed;
    shuffled_deck_from_state(&mut state)
}

#[derive(Clone)]
pub struct Tournament {
    pub schema_version: u32,
    pub config: TournamentConfig,
    pub players: Vec<TournamentPlayer>,
    pub completed_hands: u64,
    pub button: Option<usize>,
    pub status: TournamentStatus,
    // Private by design: both structures contain live opponent hole cards.
    hand: Option<HandState>,
    replay: Vec<ReplayEvent>,
    pub total_chips: u64,
    pub finish_order: Vec<usize>,
    rng_state: u64,
}

impl Tournament {
    pub fn new(
        config: TournamentConfig,
        player_names: Vec<String>,
        seed: u64,
    ) -> Result<Self, EngineError> {
        let stacks = vec![config.initial_stack; player_names.len()];
        Self::new_with_stacks(config, player_names, stacks, seed)
    }

    /// Stack overrides are useful for deterministic edge-case tests and replay
    /// restoration. Production tournaments normally use [`Tournament::new`].
    pub fn new_with_stacks(
        config: TournamentConfig,
        player_names: Vec<String>,
        stacks: Vec<u64>,
        seed: u64,
    ) -> Result<Self, EngineError> {
        validate_config(&config, player_names.len(), &stacks)?;
        let seats = player_names.clone();
        let players: Vec<_> = player_names
            .into_iter()
            .zip(stacks)
            .enumerate()
            .map(|(seat, (name, stack))| TournamentPlayer {
                seat,
                name,
                stack,
                eliminated: stack == 0,
                place: None,
                prize: 0,
            })
            .collect();
        let total_chips = players.iter().map(|player| player.stack).sum();
        Ok(Self {
            schema_version: SCHEMA_VERSION,
            config: config.clone(),
            players,
            completed_hands: 0,
            button: None,
            status: TournamentStatus::Ready,
            hand: None,
            replay: vec![ReplayEvent::TournamentStarted {
                preset_id: config.preset_id.clone(),
                config,
                seed,
                seats,
            }],
            total_chips,
            finish_order: Vec::new(),
            rng_state: seed,
        })
    }

    pub fn active_seats(&self) -> Vec<usize> {
        self.players
            .iter()
            .filter_map(|player| (!player.eliminated && player.stack > 0).then_some(player.seat))
            .collect()
    }

    pub fn current_actor(&self) -> Option<usize> {
        self.hand.as_ref().and_then(|hand| hand.actor)
    }

    pub fn current_pot(&self) -> u64 {
        self.hand
            .as_ref()
            .map(|hand| {
                hand.players
                    .iter()
                    .map(|player| player.total_contribution)
                    .sum()
            })
            .unwrap_or(0)
    }

    pub fn chip_total(&self) -> u64 {
        match self.status {
            TournamentStatus::HandInProgress => self
                .hand
                .as_ref()
                .map(|hand| {
                    hand.players
                        .iter()
                        .map(|player| player.stack + player.total_contribution)
                        .sum()
                })
                .unwrap_or_else(|| self.players.iter().map(|player| player.stack).sum()),
            _ => self.players.iter().map(|player| player.stack).sum(),
        }
    }

    pub fn start_next_hand(&mut self) -> Result<(), EngineError> {
        if self.status == TournamentStatus::Complete {
            return Err(EngineError::TournamentComplete);
        }
        if self.status == TournamentStatus::HandInProgress {
            return Err(EngineError::HandAlreadyInProgress);
        }
        let active = self.active_seats();
        if active.len() <= 1 {
            self.finish_tournament()?;
            return Ok(());
        }
        let previous_big_blind = self.hand.as_ref().map(|hand| hand.big_blind_seat);
        let previous_player_count = self
            .hand
            .as_ref()
            .map(|hand| {
                hand.players
                    .iter()
                    .filter(|player| player.hole_cards.is_some())
                    .count()
            })
            .unwrap_or(0);
        let button = next_button_for_hand(
            self.button,
            previous_big_blind,
            previous_player_count,
            &active,
        );
        let blind_seats = blind_positions(button, &active).expect("two or more active seats");
        let level = blind_level_for_hand(&self.config, self.completed_hands)?;
        let deck = shuffled_deck_from_state(&mut self.rng_state);
        self.deal(button, blind_seats, level, deck)
    }

    /// Deals a hand from the top of this deck and posts its blinds.
    fn deal(
        &mut self,
        button: usize,
        (small_blind_seat, big_blind_seat): (usize, usize),
        (level_index, blinds): (usize, BlindLevel),
        mut deck: Vec<Card>,
    ) -> Result<(), EngineError> {
        let active = self.active_seats();
        self.button = Some(button);
        let deck_commitment = sha256_hex(&deck.iter().map(|card| card.0).collect::<Vec<_>>());
        let mut deck_cursor = 0usize;

        let mut players: Vec<HandPlayer> = self
            .players
            .iter()
            .map(|player| HandPlayer {
                seat: player.seat,
                stack_at_start: player.stack,
                stack: player.stack,
                state: if player.eliminated {
                    SeatState::Eliminated
                } else {
                    SeatState::InHand
                },
                hole_cards: None,
                street_contribution: 0,
                total_contribution: 0,
                acted_at_bet: None,
            })
            .collect();

        let deal_order = clockwise_from(button, &active);
        for _ in 0..2 {
            for seat in &deal_order {
                let card = draw_from(&deck, &mut deck_cursor)?;
                if let Some(cards) = players[*seat].hole_cards.as_mut() {
                    cards[1] = card;
                } else {
                    players[*seat].hole_cards = Some([card, card]);
                }
            }
        }
        let cards_by_seat = active
            .iter()
            .map(|seat| {
                (
                    *seat,
                    players[*seat].hole_cards.expect("active seats were dealt"),
                )
            })
            .collect();
        let hand_number = self.completed_hands + 1;
        self.replay.push(ReplayEvent::HandStarted {
            hand_number,
            level_index,
            button,
            small_blind_seat,
            big_blind_seat,
            small_blind: blinds.small_blind,
            big_blind: blinds.big_blind,
            deck_commitment,
        });
        self.replay.push(ReplayEvent::HoleCardsDealt {
            hand_number,
            cards_by_seat,
        });

        self.hand = Some(HandState {
            hand_number,
            level_index,
            street: Street::Preflop,
            button,
            small_blind_seat,
            big_blind_seat,
            small_blind: blinds.small_blind,
            big_blind: blinds.big_blind,
            board: Vec::with_capacity(5),
            burned: Vec::with_capacity(3),
            players,
            current_bet: 0,
            last_full_raise: blinds.big_blind,
            actor: None,
            action_history: Vec::new(),
            deck: std::mem::take(&mut deck),
            deck_cursor,
            result: None,
        });
        self.status = TournamentStatus::HandInProgress;

        if self.config.ante > 0 {
            for seat in &active {
                self.post_forced_bet(*seat, self.config.ante, false, "ante")?;
            }
        }
        self.post_forced_bet(small_blind_seat, blinds.small_blind, true, "small_blind")?;
        self.post_forced_bet(big_blind_seat, blinds.big_blind, true, "big_blind")?;

        let first = if active.len() == 2 {
            button
        } else {
            next_in(big_blind_seat, &active).expect("active ring")
        };
        self.select_actor_or_advance(first)?;
        debug_assert_eq!(self.chip_total(), self.total_chips);
        Ok(())
    }

    pub fn legal_actions(&self, seat: usize) -> Result<Vec<LegalAction>, EngineError> {
        let hand = self.hand.as_ref().ok_or(EngineError::NoHandInProgress)?;
        if self.status != TournamentStatus::HandInProgress {
            return Err(EngineError::NoHandInProgress);
        }
        let expected = hand.actor.ok_or(EngineError::NoHandInProgress)?;
        if expected != seat {
            return Err(EngineError::WrongActor {
                expected,
                received: seat,
            });
        }
        let player = hand
            .players
            .get(seat)
            .ok_or(EngineError::InvalidSeat(seat))?;
        if player.state != SeatState::InHand || player.stack == 0 {
            return Err(EngineError::IllegalAction("seat cannot act".to_owned()));
        }
        Ok(legal_actions_for(hand, seat))
    }

    pub fn observation(&self, seat: usize) -> Result<Observation, EngineError> {
        let hand = self.hand.as_ref().ok_or(EngineError::NoHandInProgress)?;
        let expected = hand.actor.ok_or(EngineError::NoHandInProgress)?;
        if expected != seat {
            return Err(EngineError::WrongActor {
                expected,
                received: seat,
            });
        }
        let player = hand
            .players
            .get(seat)
            .ok_or(EngineError::InvalidSeat(seat))?;
        let hero_hole_cards = player.hole_cards.ok_or_else(|| {
            EngineError::IllegalAction("acting seat has no hole cards".to_owned())
        })?;
        let legal_actions = legal_actions_for(hand, seat);
        let to_call = hand.current_bet.saturating_sub(player.street_contribution);
        let maximum_raise_to = player.street_contribution.saturating_add(player.stack);
        let minimum = minimum_raise_to(hand);
        let minimum_raise_to = legal_actions
            .iter()
            .any(|option| matches!(option.action, PlayerAction::RaiseTo(target) if target >= minimum))
            .then_some(minimum);
        let pot = hand
            .players
            .iter()
            .map(|player| player.total_contribution)
            .sum();
        let players = hand
            .players
            .iter()
            .map(|hand_player| ObservedPlayer {
                seat: hand_player.seat,
                name: self.players[hand_player.seat].name.clone(),
                stack: hand_player.stack,
                state: hand_player.state,
                street_contribution: hand_player.street_contribution,
                total_contribution: hand_player.total_contribution,
                is_button: hand_player.seat == hand.button,
            })
            .collect();
        Ok(Observation {
            schema_version: SCHEMA_VERSION,
            preset_id: self.config.preset_id.clone(),
            hand_number: hand.hand_number,
            acting_seat: seat,
            hero_hole_cards,
            board: hand.board.clone(),
            street: hand.street,
            button: hand.button,
            small_blind_seat: hand.small_blind_seat,
            big_blind_seat: hand.big_blind_seat,
            small_blind: hand.small_blind,
            big_blind: hand.big_blind,
            pot,
            current_bet: hand.current_bet,
            to_call,
            minimum_raise_to,
            maximum_raise_to,
            players_remaining: self.active_seats().len(),
            payouts: self.config.payouts.clone(),
            players,
            legal_actions,
            action_history: hand.action_history.clone(),
        })
    }

    pub fn apply_decision(&mut self, seat: usize, decision: &Decision) -> Result<(), EngineError> {
        let observation = self.observation(seat)?;
        decision
            .validate_for(&observation)
            .map_err(EngineError::IllegalAction)?;
        self.apply_action_internal(
            seat,
            decision.action,
            Some((decision.model_hash.clone(), decision.latency_micros)),
        )
    }

    pub fn apply_action(&mut self, seat: usize, action: PlayerAction) -> Result<(), EngineError> {
        self.apply_action_internal(seat, action, None)
    }

    fn apply_action_internal(
        &mut self,
        seat: usize,
        action: PlayerAction,
        decision_metadata: Option<(String, u64)>,
    ) -> Result<(), EngineError> {
        if self.status != TournamentStatus::HandInProgress {
            return Err(EngineError::NoHandInProgress);
        }
        let expected = self
            .hand
            .as_ref()
            .and_then(|hand| hand.actor)
            .ok_or(EngineError::NoHandInProgress)?;
        if expected != seat {
            return Err(EngineError::WrongActor {
                expected,
                received: seat,
            });
        }

        let (record, hand_number) = {
            let hand = self.hand.as_mut().expect("status guarantees hand");
            let player = hand
                .players
                .get(seat)
                .ok_or(EngineError::InvalidSeat(seat))?;
            if player.state != SeatState::InHand || player.stack == 0 {
                return Err(EngineError::IllegalAction("seat cannot act".to_owned()));
            }
            let old_current_bet = hand.current_bet;
            let to_call = old_current_bet.saturating_sub(player.street_contribution);
            let max_to = player.street_contribution.saturating_add(player.stack);
            let mut full_raise = false;
            let paid;
            let bet_to;
            match action {
                PlayerAction::Fold => {
                    if to_call == 0 {
                        return Err(EngineError::IllegalAction(
                            "fold is unavailable when checking is free".to_owned(),
                        ));
                    }
                    let player = &mut hand.players[seat];
                    player.state = SeatState::Folded;
                    player.acted_at_bet = Some(old_current_bet);
                    paid = 0;
                    bet_to = player.street_contribution;
                }
                PlayerAction::Check => {
                    if to_call != 0 {
                        return Err(EngineError::IllegalAction(format!(
                            "cannot check while facing {to_call}"
                        )));
                    }
                    let player = &mut hand.players[seat];
                    player.acted_at_bet = Some(old_current_bet);
                    paid = 0;
                    bet_to = player.street_contribution;
                }
                PlayerAction::Call => {
                    if to_call == 0 {
                        return Err(EngineError::IllegalAction(
                            "call is unavailable when checking is free".to_owned(),
                        ));
                    }
                    paid = to_call.min(hand.players[seat].stack);
                    commit(&mut hand.players[seat], paid, true);
                    hand.players[seat].acted_at_bet = Some(old_current_bet);
                    bet_to = hand.players[seat].street_contribution;
                }
                PlayerAction::RaiseTo(target) => {
                    if target <= old_current_bet {
                        return Err(EngineError::IllegalAction(
                            "raise target must exceed the current bet".to_owned(),
                        ));
                    }
                    if target > max_to {
                        return Err(EngineError::IllegalAction(format!(
                            "raise target {target} exceeds all-in total {max_to}"
                        )));
                    }
                    if !raising_reopened(hand, seat) {
                        return Err(EngineError::IllegalAction(
                            "a short all-in has not reopened raising".to_owned(),
                        ));
                    }
                    if !other_player_can_call(hand, seat) {
                        return Err(EngineError::IllegalAction(
                            "no opponent with chips can call a raise".to_owned(),
                        ));
                    }
                    let minimum = minimum_raise_to(hand);
                    if target < minimum && target != max_to {
                        return Err(EngineError::IllegalAction(format!(
                            "minimum raise is {minimum}; only an all-in may be smaller"
                        )));
                    }
                    paid = target - hand.players[seat].street_contribution;
                    commit(&mut hand.players[seat], paid, true);
                    let increment = target.saturating_sub(old_current_bet);
                    full_raise = (old_current_bet == 0 && target >= hand.big_blind)
                        || increment >= hand.last_full_raise;
                    if full_raise {
                        hand.last_full_raise = if old_current_bet == 0 {
                            target
                        } else {
                            increment
                        }
                        .max(hand.big_blind);
                    }
                    hand.current_bet = target;
                    hand.players[seat].acted_at_bet = Some(target);
                    bet_to = target;
                }
            }
            let sequence = hand.action_history.len() as u64;
            let pot_after = hand
                .players
                .iter()
                .map(|player| player.total_contribution)
                .sum();
            let record = ActionRecord {
                sequence,
                street: hand.street,
                seat,
                action,
                paid,
                bet_to,
                pot_after,
                full_raise,
                decision_model_hash: decision_metadata.as_ref().map(|value| value.0.clone()),
                decision_latency_micros: decision_metadata.as_ref().map(|value| value.1),
            };
            hand.action_history.push(record.clone());
            (record, hand.hand_number)
        };
        self.replay.push(ReplayEvent::Action {
            hand_number,
            record,
        });
        self.progress_after_action(seat)?;
        debug_assert_eq!(self.chip_total(), self.total_chips);
        Ok(())
    }

    pub fn replay_hash(&self) -> Result<String, EngineError> {
        let mut canonical = serde_json::to_value(&self.replay)
            .map_err(|error| EngineError::Serialization(error.to_string()))?;
        remove_nondeterministic_latency(&mut canonical);
        let bytes = serde_json::to_vec(&canonical)
            .map_err(|error| EngineError::Serialization(error.to_string()))?;
        Ok(sha256_hex(&bytes))
    }

    /// Public event stream. While the tournament runs it holds only what a
    /// bystander sees: burn cards stay hidden, and so do all hole cards except
    /// those turned up at a showdown. The master seed stays redacted too,
    /// because it also predicts future shuffles. Once the tournament ends the
    /// stream is the complete replay.
    pub fn public_replay(&self) -> Vec<ReplayEvent> {
        self.public_events(0)
    }

    /// Events recorded so far; a cursor for [`Self::public_events`].
    pub fn event_count(&self) -> usize {
        self.replay.len()
    }

    /// Same as [`Self::public_replay`] from the event at `start` on. A reader
    /// that follows the game sees showdowns through [`Self::shown_hands`],
    /// since the deal itself comes long before the cards are shown.
    pub fn public_events(&self, start: usize) -> Vec<ReplayEvent> {
        let events = self.replay.get(start..).unwrap_or_default();
        if self.status == TournamentStatus::Complete {
            return events.to_vec();
        }
        events
            .iter()
            .filter_map(|event| match event {
                ReplayEvent::TournamentStarted {
                    preset_id,
                    config,
                    seats,
                    ..
                } => Some(ReplayEvent::TournamentStarted {
                    preset_id: preset_id.clone(),
                    config: config.clone(),
                    seed: 0,
                    seats: seats.clone(),
                }),
                ReplayEvent::HoleCardsDealt {
                    hand_number,
                    cards_by_seat,
                } => {
                    let shown = self.shown_seats_of(*hand_number);
                    (!shown.is_empty()).then(|| ReplayEvent::HoleCardsDealt {
                        hand_number: *hand_number,
                        cards_by_seat: cards_by_seat
                            .iter()
                            .filter(|(seat, _)| shown.contains(seat))
                            .copied()
                            .collect(),
                    })
                }
                ReplayEvent::BoardDealt {
                    hand_number,
                    street,
                    cards,
                    ..
                } => Some(ReplayEvent::BoardDealt {
                    hand_number: *hand_number,
                    street: *street,
                    cards: cards.clone(),
                    burn: None,
                }),
                _ => Some(event.clone()),
            })
            .collect()
    }

    fn shown_seats_of(&self, hand: u64) -> Vec<usize> {
        self.replay
            .iter()
            .find_map(|event| match event {
                ReplayEvent::HandEnded { result } if result.hand_number == hand => {
                    Some(result.shown_seats())
                }
                _ => None,
            })
            .unwrap_or_default()
    }

    /// Every recorded event, folded cards included, except the master seed. It
    /// exists to verify finished hands offline against another engine and must
    /// never reach a player.
    pub fn audit_replay(&self) -> Result<Vec<ReplayEvent>, EngineError> {
        if self.status == TournamentStatus::HandInProgress {
            return Err(EngineError::IllegalAction(
                "a live hand cannot be audited".to_owned(),
            ));
        }
        let mut events = self.replay.clone();
        if self.status != TournamentStatus::Complete {
            for event in &mut events {
                if let ReplayEvent::TournamentStarted { seed, .. } = event {
                    *seed = 0;
                }
            }
        }
        Ok(events)
    }

    /// The seed-bearing replay is only legal once no future private cards remain.
    pub fn full_replay(&self) -> Result<&[ReplayEvent], EngineError> {
        if self.status != TournamentStatus::Complete {
            return Err(EngineError::IllegalAction(
                "seed-bearing replay is sealed until the tournament ends".to_owned(),
            ));
        }
        Ok(&self.replay)
    }

    pub fn last_hand_result(&self) -> Option<&HandResult> {
        self.hand.as_ref().and_then(|hand| hand.result.as_ref())
    }

    /// Hands turned face up by the most recently completed hand, by seat. It is
    /// empty while a hand is live and when everyone but the winner folded.
    pub fn shown_hands(&self) -> Vec<ShownHand> {
        let Some(hand) = &self.hand else {
            return Vec::new();
        };
        let Some(result) = &hand.result else {
            return Vec::new();
        };
        result
            .shown_seats()
            .into_iter()
            .filter_map(|seat| {
                let cards = hand.players[seat].hole_cards?;
                let mut known = result.board.clone();
                known.extend(cards);
                Some(ShownHand {
                    seat,
                    cards,
                    value: evaluate_seven(&known).ok()?,
                })
            })
            .collect()
    }

    /// Cards that `seat` holds in the current or most recent hand. They are
    /// private: a caller may only pass them on to the person in that seat.
    pub fn own_cards(&self, seat: usize) -> Option<[Card; 2]> {
        self.hand.as_ref()?.players.get(seat)?.hole_cards
    }

    /// Betting of the most recently completed hand, as everyone at the table
    /// saw it. The view has no field for hole cards, so opponent statistics can
    /// be built from it without widening the information boundary.
    pub fn completed_betting(&self) -> Option<CompletedBetting<'_>> {
        let hand = self.hand.as_ref()?;
        hand.result.as_ref()?;
        Some(CompletedBetting {
            hand_number: hand.hand_number,
            small_blind_seat: hand.small_blind_seat,
            big_blind_seat: hand.big_blind_seat,
            small_blind: hand.small_blind,
            big_blind: hand.big_blind,
            ante: self.config.ante,
            starting_stacks: hand
                .players
                .iter()
                .map(|player| player.stack_at_start)
                .collect(),
            actions: &hand.action_history,
        })
    }

    /// Complete private state of the current hand, for offline training only:
    /// the critic and the all-in equity adjustment need every hole card. The
    /// method only exists under the `privileged-training` feature, which the
    /// server and the evaluator never enable.
    #[cfg(feature = "privileged-training")]
    pub fn privileged_hand(&self) -> Option<&HandState> {
        self.hand.as_ref()
    }

    /// The hand that a player sees, back at its first decision, to play it again and to try
    /// other actions in it. It knows no more than that player, and not even its two cards:
    /// all those that are not on the board are others, the same ones for every hand with that
    /// board. What each one puts into the pot is what it would be; who wins it means nothing,
    /// and no other hand comes after it.
    pub fn beginning_of(seen: &Observation) -> Result<Self, EngineError> {
        let players: Vec<TournamentPlayer> = seen
            .players
            .iter()
            .map(|player| {
                let stack = player.stack + player.total_contribution;
                TournamentPlayer {
                    seat: player.seat,
                    name: player.name.clone(),
                    stack,
                    eliminated: stack == 0,
                    place: None,
                    prize: 0,
                }
            })
            .collect();
        let dealt = players.iter().filter(|player| !player.eliminated).count();
        if dealt < 2 || players.iter().enumerate().any(|(at, one)| one.seat != at) {
            return Err(EngineError::InvalidConfig(
                "nobody can be dealt a hand like that".to_owned(),
            ));
        }

        let mut others = (0..52).map(Card).filter(|card| !seen.board.contains(card));
        let mut board = seen.board.iter().copied();
        let mut deck: Vec<Card> = others.by_ref().take(2 * dealt).collect();
        for shown in [3, 1, 1] {
            deck.extend(others.next()); // The one that is burned.
            for _ in 0..shown {
                deck.extend(board.next().or_else(|| others.next()));
            }
        }
        deck.extend(others);

        let blinds = BlindLevel {
            small_blind: seen.small_blind,
            big_blind: seen.big_blind,
        };
        let mut game = Self {
            schema_version: SCHEMA_VERSION,
            config: TournamentConfig {
                preset_id: seen.preset_id.clone(),
                payouts: seen.payouts.clone(),
                blind_levels: vec![blinds.clone()],
                ante: 0,
                ..TournamentConfig::default()
            },
            total_chips: players.iter().map(|player| player.stack).sum(),
            players,
            completed_hands: seen.hand_number.saturating_sub(1),
            button: None,
            status: TournamentStatus::Ready,
            hand: None,
            replay: Vec::new(),
            finish_order: Vec::new(),
            rng_state: 0,
        };
        let blind_seats = (seen.small_blind_seat, seen.big_blind_seat);
        game.deal(seen.button, blind_seats, (0, blinds), deck)?;
        Ok(game)
    }

    pub fn winner(&self) -> Option<&TournamentPlayer> {
        self.players.iter().find(|player| player.place == Some(1))
    }

    fn post_forced_bet(
        &mut self,
        seat: usize,
        requested: u64,
        toward_street_bet: bool,
        label: &str,
    ) -> Result<(), EngineError> {
        let (amount, hand_number) = {
            let hand = self.hand.as_mut().ok_or(EngineError::NoHandInProgress)?;
            let player = hand
                .players
                .get_mut(seat)
                .ok_or(EngineError::InvalidSeat(seat))?;
            let amount = requested.min(player.stack);
            commit(player, amount, toward_street_bet);
            if toward_street_bet {
                hand.current_bet = hand.current_bet.max(player.street_contribution);
            }
            (amount, hand.hand_number)
        };
        self.replay.push(ReplayEvent::ForcedBet {
            hand_number,
            seat,
            amount,
            label: label.to_owned(),
        });
        Ok(())
    }

    fn select_actor_or_advance(&mut self, preferred: usize) -> Result<(), EngineError> {
        if self.only_one_contender() {
            return self.award_uncontested();
        }
        if self.round_complete() {
            return self.advance_street_or_showdown();
        }
        let seats = self.pending_seats();
        let actor = if seats.contains(&preferred) {
            preferred
        } else {
            next_at_or_after(preferred, &seats).ok_or_else(|| {
                EngineError::IllegalAction("could not select the next actor".to_owned())
            })?
        };
        self.hand.as_mut().expect("hand in progress").actor = Some(actor);
        Ok(())
    }

    fn progress_after_action(&mut self, previous_actor: usize) -> Result<(), EngineError> {
        if self.only_one_contender() {
            return self.award_uncontested();
        }
        if self.round_complete() {
            return self.advance_street_or_showdown();
        }
        let pending = self.pending_seats();
        let next = next_in(previous_actor, &pending)
            .or_else(|| pending.first().copied())
            .ok_or_else(|| EngineError::IllegalAction("betting round is stuck".to_owned()))?;
        self.hand.as_mut().expect("hand in progress").actor = Some(next);
        Ok(())
    }

    fn only_one_contender(&self) -> bool {
        self.hand
            .as_ref()
            .map(|hand| {
                hand.players
                    .iter()
                    .filter(|player| matches!(player.state, SeatState::InHand | SeatState::AllIn))
                    .count()
                    <= 1
            })
            .unwrap_or(false)
    }

    fn pending_seats(&self) -> Vec<usize> {
        let Some(hand) = &self.hand else {
            return Vec::new();
        };
        hand.players
            .iter()
            .filter_map(|player| {
                (player.state == SeatState::InHand
                    && player.stack > 0
                    && (player.street_contribution < hand.current_bet
                        || player.acted_at_bet != Some(hand.current_bet)))
                .then_some(player.seat)
            })
            .collect()
    }

    fn round_complete(&self) -> bool {
        let Some(hand) = &self.hand else {
            return true;
        };
        let actionable: Vec<&HandPlayer> = hand
            .players
            .iter()
            .filter(|player| player.state == SeatState::InHand && player.stack > 0)
            .collect();
        if actionable.is_empty() {
            return true;
        }
        if actionable.len() == 1 {
            return actionable[0].street_contribution >= hand.current_bet;
        }
        actionable.iter().all(|player| {
            player.street_contribution == hand.current_bet
                && player.acted_at_bet == Some(hand.current_bet)
        })
    }

    fn advance_street_or_showdown(&mut self) -> Result<(), EngineError> {
        loop {
            if self.only_one_contender() {
                return self.award_uncontested();
            }
            let street = self
                .hand
                .as_ref()
                .ok_or(EngineError::NoHandInProgress)?
                .street;
            if street == Street::River {
                return self.showdown();
            }
            let next_street = match street {
                Street::Preflop => Street::Flop,
                Street::Flop => Street::Turn,
                Street::Turn => Street::River,
                Street::River | Street::Complete => unreachable!(),
            };
            let count = if next_street == Street::Flop { 3 } else { 1 };
            let (hand_number, burn, dealt, button) = {
                let hand = self.hand.as_mut().expect("hand in progress");
                let burn = draw_from(&hand.deck, &mut hand.deck_cursor)?;
                hand.burned.push(burn);
                let mut dealt = Vec::with_capacity(count);
                for _ in 0..count {
                    let card = draw_from(&hand.deck, &mut hand.deck_cursor)?;
                    hand.board.push(card);
                    dealt.push(card);
                }
                hand.street = next_street;
                hand.current_bet = 0;
                hand.last_full_raise = hand.big_blind;
                hand.actor = None;
                for player in &mut hand.players {
                    player.street_contribution = 0;
                    player.acted_at_bet = None;
                }
                (hand.hand_number, burn, dealt, hand.button)
            };
            self.replay.push(ReplayEvent::BoardDealt {
                hand_number,
                street: next_street,
                cards: dealt,
                burn: Some(burn),
            });

            if self.round_complete() {
                continue;
            }
            let pending = self.pending_seats();
            let actor = next_in(button, &pending)
                .or_else(|| pending.first().copied())
                .ok_or_else(|| EngineError::IllegalAction("postflop action is stuck".to_owned()))?;
            self.hand.as_mut().expect("hand in progress").actor = Some(actor);
            return Ok(());
        }
    }

    fn award_uncontested(&mut self) -> Result<(), EngineError> {
        let (winner, amount, contributors, hand_number) = {
            let hand = self.hand.as_ref().ok_or(EngineError::NoHandInProgress)?;
            let winner = hand
                .players
                .iter()
                .find(|player| matches!(player.state, SeatState::InHand | SeatState::AllIn))
                .map(|player| player.seat)
                .ok_or_else(|| EngineError::IllegalAction("every player folded".to_owned()))?;
            let amount = hand
                .players
                .iter()
                .map(|player| player.total_contribution)
                .sum();
            let contributors = hand
                .players
                .iter()
                .filter_map(|player| (player.total_contribution > 0).then_some(player.seat))
                .collect();
            (winner, amount, contributors, hand.hand_number)
        };
        self.hand.as_mut().expect("hand in progress").players[winner].stack += amount;
        let result = SidePotResult {
            amount,
            contributors,
            eligible: vec![winner],
            winners: vec![winner],
            winning_hand: None,
        };
        self.replay.push(ReplayEvent::PotAwarded {
            hand_number,
            result: result.clone(),
        });
        self.finish_hand(vec![result])
    }

    fn showdown(&mut self) -> Result<(), EngineError> {
        let (layers, values, button, hand_number) = {
            let hand = self.hand.as_ref().ok_or(EngineError::NoHandInProgress)?;
            if hand.board.len() != 5 {
                return Err(EngineError::IllegalAction(
                    "showdown requires a five-card board".to_owned(),
                ));
            }
            let contributions: Vec<u64> = hand
                .players
                .iter()
                .map(|player| player.total_contribution)
                .collect();
            let eligible: Vec<bool> = hand
                .players
                .iter()
                .map(|player| matches!(player.state, SeatState::InHand | SeatState::AllIn))
                .collect();
            let layers = build_side_pots(&contributions, &eligible);
            let mut values = vec![None; hand.players.len()];
            for player in &hand.players {
                if eligible[player.seat] {
                    let hole = player.hole_cards.ok_or_else(|| {
                        EngineError::IllegalAction("showdown seat has no hole cards".to_owned())
                    })?;
                    let mut cards = hand.board.clone();
                    cards.extend(hole);
                    values[player.seat] = Some(evaluate_seven(&cards)?);
                }
            }
            (layers, values, hand.button, hand.hand_number)
        };

        let mut results = Vec::with_capacity(layers.len());
        for layer in layers {
            if layer.eligible.is_empty() {
                return Err(EngineError::IllegalAction(
                    "a side pot has no eligible winner".to_owned(),
                ));
            }
            let winning_hand = layer
                .eligible
                .iter()
                .filter_map(|seat| values[*seat])
                .max()
                .ok_or_else(|| EngineError::IllegalAction("no showdown hand".to_owned()))?;
            let mut winners: Vec<usize> = layer
                .eligible
                .iter()
                .copied()
                .filter(|seat| values[*seat] == Some(winning_hand))
                .collect();
            let seat_count = self.players.len();
            winners.sort_unstable_by_key(|seat| clockwise_distance(button, *seat, seat_count));
            let result = SidePotResult {
                amount: layer.amount,
                contributors: layer.contributors,
                eligible: layer.eligible,
                winners,
                winning_hand: Some(winning_hand),
            };
            results.push(result);
        }

        // PokerKit, the certified oracle for this preset, coalesces adjacent
        // side-pot layers when the final winner set is identical. Splitting
        // each layer independently can otherwise create extra odd chips.
        let mut group_start = 0;
        while group_start < results.len() {
            let mut group_end = group_start + 1;
            while group_end < results.len()
                && results[group_end].winners == results[group_start].winners
            {
                group_end += 1;
            }
            let amount = results[group_start..group_end]
                .iter()
                .map(|result| result.amount)
                .sum::<u64>();
            let winners = results[group_start].winners.clone();
            let share = amount / winners.len() as u64;
            let remainder = amount % winners.len() as u64;
            for (index, seat) in winners.iter().enumerate() {
                let odd_chips = if index == 0 { remainder } else { 0 };
                self.hand.as_mut().expect("hand in progress").players[*seat].stack +=
                    share + odd_chips;
            }
            group_start = group_end;
        }

        for result in &results {
            self.replay.push(ReplayEvent::PotAwarded {
                hand_number,
                result: result.clone(),
            });
        }
        self.finish_hand(results)
    }

    fn finish_hand(&mut self, pots: Vec<SidePotResult>) -> Result<(), EngineError> {
        let (hand_number, board, button, stack_total, hand_stacks, stack_at_start) = {
            let hand = self.hand.as_mut().ok_or(EngineError::NoHandInProgress)?;
            hand.street = Street::Complete;
            hand.actor = None;
            let hand_stacks: Vec<(usize, u64)> = hand
                .players
                .iter()
                .map(|player| (player.seat, player.stack))
                .collect();
            let stack_at_start: Vec<u64> = hand
                .players
                .iter()
                .map(|player| player.stack_at_start)
                .collect();
            let stack_total = hand.players.iter().map(|player| player.stack).sum();
            (
                hand.hand_number,
                hand.board.clone(),
                hand.button,
                stack_total,
                hand_stacks,
                stack_at_start,
            )
        };
        for (seat, stack) in hand_stacks {
            self.players[seat].stack = stack;
        }
        let mut eliminated: Vec<usize> = self
            .players
            .iter()
            .filter_map(|player| (!player.eliminated && player.stack == 0).then_some(player.seat))
            .collect();
        if stack_total != self.total_chips {
            return Err(EngineError::IllegalAction(format!(
                "chip conservation failed: expected {}, found {stack_total}",
                self.total_chips
            )));
        }

        let remaining_before = self
            .players
            .iter()
            .filter(|player| !player.eliminated)
            .count();
        eliminated.sort_unstable_by(|a, b| {
            stack_at_start[*a].cmp(&stack_at_start[*b]).then_with(|| {
                clockwise_distance(button, *a, self.players.len()).cmp(&clockwise_distance(
                    button,
                    *b,
                    self.players.len(),
                ))
            })
        });
        for (index, seat) in eliminated.iter().enumerate() {
            let place = remaining_before - index;
            let player = &mut self.players[*seat];
            player.eliminated = true;
            player.place = Some(place);
            self.finish_order.push(*seat);
        }
        self.completed_hands += 1;
        let result = HandResult {
            hand_number,
            board,
            pots,
            eliminated: eliminated.clone(),
            stack_total,
        };
        self.hand.as_mut().expect("hand still present").result = Some(result.clone());
        if !eliminated.is_empty() {
            self.replay.push(ReplayEvent::PlayersEliminated {
                hand_number,
                seats: eliminated,
            });
        }
        self.replay.push(ReplayEvent::HandEnded { result });

        if self.active_seats().len() <= 1 {
            self.finish_tournament()?;
        } else {
            self.status = TournamentStatus::BetweenHands;
        }
        Ok(())
    }

    fn finish_tournament(&mut self) -> Result<(), EngineError> {
        if self.status == TournamentStatus::Complete {
            return Ok(());
        }
        let active = self.active_seats();
        if active.len() > 1 {
            return Err(EngineError::IllegalAction(
                "cannot finish with multiple active players".to_owned(),
            ));
        }
        if let Some(winner) = active.first().copied() {
            self.players[winner].place = Some(1);
        }
        for player in &mut self.players {
            if let Some(place) = player.place {
                player.prize = self.config.payouts.get(place - 1).copied().unwrap_or(0);
            }
        }
        self.status = TournamentStatus::Complete;
        let mut placements: Vec<(usize, usize, u64)> = self
            .players
            .iter()
            .filter_map(|player| player.place.map(|place| (player.seat, place, player.prize)))
            .collect();
        placements.sort_unstable_by_key(|(_, place, _)| *place);
        self.replay
            .push(ReplayEvent::TournamentEnded { placements });
        Ok(())
    }
}

fn validate_config(
    config: &TournamentConfig,
    player_count: usize,
    stacks: &[u64],
) -> Result<(), EngineError> {
    if config.schema_version != SCHEMA_VERSION {
        return Err(EngineError::InvalidConfig(format!(
            "unsupported schema version {}",
            config.schema_version
        )));
    }
    if !(2..=config.max_players).contains(&player_count) || stacks.len() != player_count {
        return Err(EngineError::InvalidConfig(format!(
            "expected 2..={} players and one stack per seat",
            config.max_players
        )));
    }
    if stacks.contains(&0) {
        return Err(EngineError::InvalidConfig(
            "every initial seat needs a positive stack".to_owned(),
        ));
    }
    if config.hands_per_level == 0 || config.blind_levels.is_empty() {
        return Err(EngineError::InvalidConfig(
            "blind schedule cannot be empty".to_owned(),
        ));
    }
    if config.blind_levels.iter().any(|level| {
        level.small_blind == 0
            || level.big_blind <= level.small_blind
            || level.big_blind > level.small_blind.saturating_mul(2)
    }) {
        return Err(EngineError::InvalidConfig(
            "every level needs 0 < small blind < big blind <= 2 * small blind".to_owned(),
        ));
    }
    Ok(())
}

fn legal_actions_for(hand: &HandState, seat: usize) -> Vec<LegalAction> {
    let player = &hand.players[seat];
    let to_call = hand.current_bet.saturating_sub(player.street_contribution);
    let max_to = player.street_contribution.saturating_add(player.stack);
    let mut actions = Vec::with_capacity(10);
    if to_call > 0 {
        actions.push(LegalAction {
            bucket: ActionBucket::Fold,
            action: PlayerAction::Fold,
            amount_to: None,
            is_all_in: false,
        });
        let paid = to_call.min(player.stack);
        actions.push(LegalAction {
            bucket: ActionBucket::CheckCall,
            action: PlayerAction::Call,
            amount_to: Some(player.street_contribution + paid),
            is_all_in: paid == player.stack,
        });
    } else {
        actions.push(LegalAction {
            bucket: ActionBucket::CheckCall,
            action: PlayerAction::Check,
            amount_to: Some(player.street_contribution),
            is_all_in: false,
        });
    }

    if max_to <= hand.current_bet
        || !raising_reopened(hand, seat)
        || !other_player_can_call(hand, seat)
    {
        return actions;
    }
    let minimum = minimum_raise_to(hand);
    let mut targets = BTreeSet::new();
    let mut push_raise = |bucket: ActionBucket, mut target: u64, output: &mut Vec<LegalAction>| {
        target = target.min(max_to);
        if target <= hand.current_bet {
            return;
        }
        if target < minimum && target != max_to {
            return;
        }
        if targets.insert(target) {
            output.push(LegalAction {
                bucket,
                action: PlayerAction::RaiseTo(target),
                amount_to: Some(target),
                is_all_in: target == max_to,
            });
        }
    };
    if max_to >= minimum {
        push_raise(ActionBucket::RaiseMin, minimum, &mut actions);
        let call_paid = to_call.min(player.stack);
        let pot: u64 = hand
            .players
            .iter()
            .map(|value| value.total_contribution)
            .sum();
        let pot_after_call = pot.saturating_add(call_paid);
        for (bucket, basis_points) in [
            (ActionBucket::Pot33, 3_300u64),
            (ActionBucket::Pot50, 5_000),
            (ActionBucket::Pot75, 7_500),
            (ActionBucket::Pot100, 10_000),
            (ActionBucket::Pot150, 15_000),
            (ActionBucket::Pot200, 20_000),
        ] {
            let raise_size = pot_after_call
                .saturating_mul(basis_points)
                .saturating_add(9_999)
                / 10_000;
            let target = hand.current_bet.saturating_add(raise_size).max(minimum);
            push_raise(bucket, target, &mut actions);
        }
    }
    push_raise(ActionBucket::AllIn, max_to, &mut actions);
    actions
}

fn minimum_raise_to(hand: &HandState) -> u64 {
    if hand.current_bet == 0 {
        hand.big_blind
    } else {
        hand.current_bet.saturating_add(hand.last_full_raise)
    }
}

fn raising_reopened(hand: &HandState, seat: usize) -> bool {
    match hand.players[seat].acted_at_bet {
        None => true,
        Some(previous_bet) => hand.current_bet.saturating_sub(previous_bet) >= hand.last_full_raise,
    }
}

fn other_player_can_call(hand: &HandState, seat: usize) -> bool {
    hand.players.iter().any(|player| {
        player.seat != seat
            && player.state == SeatState::InHand
            && player.street_contribution.saturating_add(player.stack) > hand.current_bet
    })
}

fn commit(player: &mut HandPlayer, requested: u64, toward_street_bet: bool) {
    let amount = requested.min(player.stack);
    player.stack -= amount;
    player.total_contribution += amount;
    if toward_street_bet {
        player.street_contribution += amount;
    }
    if player.stack == 0 && player.state == SeatState::InHand {
        player.state = SeatState::AllIn;
    }
}

fn draw_from(deck: &[Card], cursor: &mut usize) -> Result<Card, EngineError> {
    let card = deck
        .get(*cursor)
        .copied()
        .ok_or(EngineError::DeckExhausted)?;
    *cursor += 1;
    Ok(card)
}

fn shuffled_deck_from_state(state: &mut u64) -> Vec<Card> {
    let mut deck: Vec<Card> = (0..52).map(Card).collect();
    for upper in (1..deck.len()).rev() {
        let random = splitmix64(state);
        let index = (random % (upper as u64 + 1)) as usize;
        deck.swap(upper, index);
    }
    deck
}

fn splitmix64(state: &mut u64) -> u64 {
    *state = state.wrapping_add(0x9E37_79B9_7F4A_7C15);
    let mut value = *state;
    value = (value ^ (value >> 30)).wrapping_mul(0xBF58_476D_1CE4_E5B9);
    value = (value ^ (value >> 27)).wrapping_mul(0x94D0_49BB_1331_11EB);
    value ^ (value >> 31)
}

fn next_in(current: usize, seats: &[usize]) -> Option<usize> {
    if seats.is_empty() {
        return None;
    }
    seats
        .iter()
        .copied()
        .filter(|seat| *seat > current)
        .min()
        .or_else(|| seats.iter().copied().min())
}

fn next_button_for_hand(
    previous_button: Option<usize>,
    previous_big_blind: Option<usize>,
    previous_player_count: usize,
    active: &[usize],
) -> usize {
    if active.len() == 2 && previous_player_count > 2 {
        // On the first heads-up hand, preserve the natural BB rotation even if
        // several seats busted at once. The first survivor clockwise from the
        // previous BB is due the next BB; the other survivor is button/SB.
        if let Some(previous_big_blind) = previous_big_blind {
            if let Some(next_big_blind) = next_in(previous_big_blind, active) {
                return next_in(next_big_blind, active).unwrap_or(active[0]);
            }
        }
    }
    previous_button
        .and_then(|button| next_in(button, active))
        .unwrap_or(active[0])
}

fn next_at_or_after(current: usize, seats: &[usize]) -> Option<usize> {
    seats
        .iter()
        .copied()
        .filter(|seat| *seat >= current)
        .min()
        .or_else(|| seats.iter().copied().min())
}

fn clockwise_from(current: usize, seats: &[usize]) -> Vec<usize> {
    let mut output = Vec::with_capacity(seats.len());
    let mut cursor = current;
    for _ in 0..seats.len() {
        let Some(next) = next_in(cursor, seats) else {
            break;
        };
        output.push(next);
        cursor = next;
    }
    output
}

fn clockwise_distance(button: usize, seat: usize, seat_count: usize) -> usize {
    // Distance zero is the first live seat to the left of the button. The
    // button itself is therefore last when distributing odd chips.
    (seat + seat_count - button - 1) % seat_count
}

fn sha256_hex(bytes: &[u8]) -> String {
    let digest = Sha256::digest(bytes);
    digest.iter().map(|byte| format!("{byte:02x}")).collect()
}

fn remove_nondeterministic_latency(value: &mut serde_json::Value) {
    match value {
        serde_json::Value::Object(object) => {
            object.remove("latency_micros");
            object.remove("decision_latency_micros");
            for nested in object.values_mut() {
                remove_nondeterministic_latency(nested);
            }
        }
        serde_json::Value::Array(values) => {
            for nested in values {
                remove_nondeterministic_latency(nested);
            }
        }
        _ => {}
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{BaselineBot, BaselineStyle, Bot};

    fn names(count: usize) -> Vec<String> {
        (0..count).map(|seat| format!("P{seat}")).collect()
    }

    #[test]
    fn certified_preset_and_level_boundaries() {
        let config = TournamentConfig::sng6_regular_65_35_v1();
        assert_eq!(config.max_players, 6);
        assert_eq!(config.initial_stack, 1_500);
        assert_eq!(config.payouts, vec![390, 210]);
        assert_eq!(blind_level_for_hand(&config, 0).unwrap().1.big_blind, 20);
        assert_eq!(blind_level_for_hand(&config, 11).unwrap().1.big_blind, 20);
        assert_eq!(blind_level_for_hand(&config, 12).unwrap().1.big_blind, 30);
        let past_schedule = config.blind_levels.len() as u64 * 12;
        assert_eq!(
            blind_level_for_hand(&config, past_schedule)
                .unwrap()
                .1
                .big_blind,
            16_000
        );
    }

    #[test]
    fn deterministic_deck_is_a_permutation() {
        let first = shuffled_deck(42);
        let second = shuffled_deck(42);
        let different = shuffled_deck(43);
        assert_eq!(first, second);
        assert_ne!(first, different);
        let unique: BTreeSet<u8> = first.iter().map(|card| card.0).collect();
        assert_eq!(unique.len(), 52);
        assert_eq!(
            unique.iter().copied().map(u16::from).sum::<u16>(),
            (0u16..52).sum::<u16>()
        );
    }

    #[test]
    fn side_pots_include_folded_money_but_exclude_folded_winners() {
        let pots = build_side_pots(&[100, 50, 20, 100], &[true, true, false, false]);
        assert_eq!(pots.iter().map(|pot| pot.amount).sum::<u64>(), 270);
        assert_eq!(pots[0].amount, 80);
        assert_eq!(pots[0].eligible, vec![0, 1]);
        assert_eq!(pots[1].amount, 90);
        assert_eq!(pots[1].eligible, vec![0, 1]);
        assert_eq!(pots[2].amount, 100);
        assert_eq!(pots[2].eligible, vec![0]);
    }

    #[test]
    fn heads_up_button_posts_small_blind() {
        assert_eq!(blind_positions(4, &[1, 4]), Some((4, 1)));
        assert_eq!(blind_positions(1, &[1, 3, 5]), Some((3, 5)));
        let mut tournament = Tournament::new(
            TournamentConfig::default(),
            vec!["A".to_owned(), "B".to_owned()],
            7,
        )
        .unwrap();
        tournament.start_next_hand().unwrap();
        let hand = tournament.hand.as_ref().unwrap();
        assert_eq!(hand.button, hand.small_blind_seat);
        assert_eq!(hand.actor, Some(hand.button));
    }

    #[test]
    fn transition_to_heads_up_avoids_a_consecutive_big_blind() {
        // Previous three-handed positions were BTN 0, SB 1, BB 2.
        assert_eq!(next_button_for_hand(Some(0), Some(2), 3, &[1, 2]), 2);
        assert_eq!(next_button_for_hand(Some(0), Some(2), 3, &[0, 2]), 2);
        // If the old BB busted, normal button movement gives seat 1 the button.
        assert_eq!(next_button_for_hand(Some(0), Some(2), 3, &[0, 1]), 1);
        // The same rotation works when a four-handed hand jumps directly to HU.
        assert_eq!(next_button_for_hand(Some(0), Some(2), 4, &[0, 3]), 0);
    }

    #[test]
    fn short_heads_up_big_blind_runs_out_without_phantom_action() {
        let mut tournament =
            Tournament::new_with_stacks(TournamentConfig::default(), names(2), vec![100, 5], 303)
                .unwrap();
        tournament.start_next_hand().unwrap();
        assert_ne!(tournament.status, TournamentStatus::HandInProgress);
        assert!(
            tournament
                .last_hand_result()
                .expect("the all-in hand completed")
                .pots
                .iter()
                .map(|pot| pot.amount)
                .sum::<u64>()
                > 0
        );
        assert_eq!(tournament.chip_total(), 105);
    }

    #[test]
    fn short_big_blind_uses_the_largest_amount_actually_posted() {
        let mut tournament = Tournament::new_with_stacks(
            TournamentConfig::default(),
            names(3),
            vec![100, 100, 5],
            304,
        )
        .unwrap();
        tournament.start_next_hand().unwrap();

        let observation = tournament.observation(0).unwrap();
        assert_eq!(observation.current_bet, 10);
        assert_eq!(observation.to_call, 10);
        assert_eq!(observation.minimum_raise_to, Some(30));

        tournament
            .apply_action(0, PlayerAction::RaiseTo(40))
            .unwrap();
        let response = tournament.observation(1).unwrap();
        assert_eq!(response.to_call, 30);
        assert_eq!(response.minimum_raise_to, Some(70));
    }

    #[test]
    fn short_all_in_does_not_reopen_a_raise() {
        let config = TournamentConfig {
            initial_stack: 100,
            ..TournamentConfig::default()
        };
        let mut tournament =
            Tournament::new_with_stacks(config, names(3), vec![100, 45, 100], 11).unwrap();
        tournament.start_next_hand().unwrap();
        // Button opens 20 -> 40. SB can only raise five more, all-in.
        tournament
            .apply_action(0, PlayerAction::RaiseTo(40))
            .unwrap();
        tournament
            .apply_action(1, PlayerAction::RaiseTo(45))
            .unwrap();
        tournament.apply_action(2, PlayerAction::Call).unwrap();
        assert_eq!(tournament.current_actor(), Some(0));
        let legal = tournament.legal_actions(0).unwrap();
        assert!(!legal
            .iter()
            .any(|action| matches!(action.action, PlayerAction::RaiseTo(_))));
        tournament.apply_action(0, PlayerAction::Call).unwrap();
        assert_eq!(tournament.chip_total(), tournament.total_chips);
    }

    #[test]
    fn cumulative_short_all_ins_reopen_a_raise() {
        let config = TournamentConfig {
            initial_stack: 200,
            ..TournamentConfig::default()
        };
        let mut tournament =
            Tournament::new_with_stacks(config, names(4), vec![200, 45, 60, 200], 19).unwrap();
        tournament.start_next_hand().unwrap();
        // Four handed: button 0, SB 1, BB 2, UTG seat 3.
        tournament
            .apply_action(3, PlayerAction::RaiseTo(40))
            .unwrap();
        tournament.apply_action(0, PlayerAction::Call).unwrap();
        tournament
            .apply_action(1, PlayerAction::RaiseTo(45))
            .unwrap();
        tournament
            .apply_action(2, PlayerAction::RaiseTo(60))
            .unwrap();
        tournament.apply_action(3, PlayerAction::Call).unwrap();
        assert_eq!(tournament.current_actor(), Some(0));
        // Seat 0 acted at 40 and now faces 60: a cumulative full increment of 20.
        assert!(tournament
            .legal_actions(0)
            .unwrap()
            .iter()
            .any(|action| matches!(action.action, PlayerAction::RaiseTo(_))));
    }

    #[test]
    fn cannot_raise_when_no_opponent_can_exceed_the_current_bet() {
        let mut tournament = Tournament::new_with_stacks(
            TournamentConfig::default(),
            names(3),
            vec![100, 20, 20],
            20,
        )
        .unwrap();
        tournament.start_next_hand().unwrap();

        assert_eq!(tournament.current_actor(), Some(0));
        let legal = tournament.legal_actions(0).unwrap();
        assert!(!legal
            .iter()
            .any(|action| matches!(action.action, PlayerAction::RaiseTo(_))));
        assert!(legal
            .iter()
            .any(|action| matches!(action.action, PlayerAction::Call)));
    }

    #[test]
    fn observation_contains_only_hero_private_cards() {
        let mut tournament = Tournament::new(TournamentConfig::default(), names(6), 91).unwrap();
        tournament.start_next_hand().unwrap();
        let actor = tournament.current_actor().unwrap();
        let observation = tournament.observation(actor).unwrap();
        assert_eq!(
            observation.hero_hole_cards,
            tournament.hand.as_ref().unwrap().players[actor]
                .hole_cards
                .unwrap()
        );
        assert_eq!(observation.players.len(), 6);
        let json = serde_json::to_value(&observation).unwrap();
        assert!(json.get("tournament_seed").is_none());
        assert!(json.get("opponent_hole_cards").is_none());
        for player in json["players"].as_array().unwrap() {
            assert!(player.get("hole_cards").is_none());
            assert!(player.get("cards").is_none());
        }
    }

    #[test]
    fn a_hand_that_is_played_again_from_what_a_player_sees_is_the_same_hand() {
        let mut seen_in = BTreeSet::new();
        for (seed, stacks) in (0..12).zip(
            [[1_500; 6], [300, 900, 4_000, 150, 2_500, 1_150]]
                .iter()
                .cycle(),
        ) {
            let mut game = Tournament::new_with_stacks(
                TournamentConfig::default(),
                names(6),
                stacks.to_vec(),
                seed,
            )
            .unwrap();
            let mut turn = seed as usize;
            while game.status != TournamentStatus::Complete && game.completed_hands < 40 {
                game.start_next_hand().unwrap();
                while let Some(seat) = game.current_actor() {
                    let seen = game.observation(seat).unwrap();
                    let start = Tournament::beginning_of(&seen).unwrap();
                    // It does not even know the cards of whoever sees it.
                    let mut other = seen.clone();
                    let free = |card: &Card| !seen.board.contains(card);
                    let cards: Vec<Card> = (0..52).map(Card).filter(free).collect();
                    other.hero_hole_cards = [cards[turn % 40], cards[turn % 40 + 1]];
                    let again = Tournament::beginning_of(&other).unwrap();
                    assert_eq!(format!("{:?}", start.hand), format!("{:?}", again.hand));

                    let mut copy = start;
                    for record in &seen.action_history {
                        assert_eq!(copy.current_actor(), Some(record.seat));
                        copy.apply_action(record.seat, record.action).unwrap();
                    }
                    let mut now = copy.observation(seat).unwrap();
                    now.hero_hole_cards = seen.hero_hole_cards;
                    assert_eq!(now, seen);

                    seen_in.insert((format!("{:?}", seen.street), game.active_seats().len()));
                    turn += 7;
                    let options = &seen.legal_actions;
                    let calm = &options[usize::from(seen.to_call > 0)];
                    let chosen = if turn.is_multiple_of(3) {
                        &options[turn % options.len()]
                    } else {
                        calm
                    };
                    // Nobody says that it has to be one of the sizes that are offered.
                    let action = match chosen.action {
                        PlayerAction::RaiseTo(target) if target < seen.maximum_raise_to => {
                            PlayerAction::RaiseTo(target + (turn % 5) as u64)
                        }
                        other => other,
                    };
                    game.apply_action(seat, action).unwrap();
                }
            }
        }
        for street in ["Preflop", "Flop", "Turn", "River"] {
            let tables = seen_in.iter().filter(|(seen, _)| seen == street).count();
            assert_eq!(tables, 5, "{seen_in:?}");
        }
    }

    #[test]
    fn decision_contract_is_validated_before_state_mutation() {
        let mut tournament = Tournament::new(TournamentConfig::default(), names(6), 92).unwrap();
        tournament.start_next_hand().unwrap();
        let actor = tournament.current_actor().unwrap();
        let observation = tournament.observation(actor).unwrap();
        let mut bot = BaselineBot::new(BaselineStyle::Tag, 3);
        let valid = bot.decide(&observation);

        let mut wrong_schema = valid.clone();
        wrong_schema.schema_version += 1;
        assert!(matches!(
            tournament.apply_decision(actor, &wrong_schema),
            Err(EngineError::IllegalAction(_))
        ));
        assert_eq!(tournament.current_actor(), Some(actor));

        let mut invalid_distribution = valid.clone();
        invalid_distribution.probabilities[0].probability = f32::NAN;
        assert!(matches!(
            tournament.apply_decision(actor, &invalid_distribution),
            Err(EngineError::IllegalAction(_))
        ));
        assert_eq!(tournament.current_actor(), Some(actor));

        let mut fake_identity = valid.clone();
        fake_identity.model_hash = "baseline-tag".into();
        assert!(matches!(
            tournament.apply_decision(actor, &fake_identity),
            Err(EngineError::IllegalAction(_))
        ));
        assert_eq!(tournament.current_actor(), Some(actor));

        let mut too_slow = valid.clone();
        too_slow.latency_micros = 2_000_000;
        assert!(matches!(
            tournament.apply_decision(actor, &too_slow),
            Err(EngineError::IllegalAction(_))
        ));
        assert_eq!(tournament.current_actor(), Some(actor));

        tournament.apply_decision(actor, &valid).unwrap();
    }

    #[test]
    fn replay_identity_excludes_decision_latency() {
        let mut first = Tournament::new(TournamentConfig::default(), names(6), 93).unwrap();
        let mut second = Tournament::new(TournamentConfig::default(), names(6), 93).unwrap();
        first.start_next_hand().unwrap();
        second.start_next_hand().unwrap();
        let actor = first.current_actor().unwrap();
        let observation = first.observation(actor).unwrap();
        let legal = observation.legal_actions[0].clone();
        let hash = crate::baseline_model_hash(BaselineStyle::Tag);
        let mut first_decision = Decision::baseline(legal.action, legal.bucket, hash.clone());
        let mut second_decision = Decision::baseline(legal.action, legal.bucket, hash);
        first_decision.latency_micros = 10;
        second_decision.latency_micros = 999_999;
        first.apply_decision(actor, &first_decision).unwrap();
        second.apply_decision(actor, &second_decision).unwrap();
        assert_eq!(first.replay_hash().unwrap(), second.replay_hash().unwrap());
    }

    #[test]
    fn live_replay_seals_seed_and_private_deal() {
        let mut tournament = Tournament::new(TournamentConfig::default(), names(6), 123).unwrap();
        tournament.start_next_hand().unwrap();
        assert!(tournament.full_replay().is_err());
        let public = tournament.public_replay();
        assert!(public
            .iter()
            .all(|event| !matches!(event, ReplayEvent::HoleCardsDealt { .. })));
        assert!(public
            .iter()
            .any(|event| matches!(event, ReplayEvent::TournamentStarted { seed: 0, .. })));
    }

    #[test]
    fn a_running_tournament_never_reveals_folded_hands_or_burn_cards() {
        let styles = [
            BaselineStyle::Tag,
            BaselineStyle::Lag,
            BaselineStyle::CallingStation,
            BaselineStyle::Nit,
            BaselineStyle::CallingStation,
            BaselineStyle::Random,
        ];
        let (mut showdowns, mut quiet_hands) = (0, 0);
        for seed in 0..4u64 {
            let mut tournament =
                Tournament::new(TournamentConfig::default(), names(6), seed).unwrap();
            let mut bots: Vec<BaselineBot> = (0..6)
                .map(|seat| BaselineBot::new(styles[seat], seed ^ seat as u64))
                .collect();
            while tournament.status != TournamentStatus::Complete {
                if tournament.status != TournamentStatus::HandInProgress {
                    tournament.start_next_hand().unwrap();
                }
                if let Some(seat) = tournament.current_actor() {
                    assert!(tournament.shown_hands().is_empty());
                    let observation = tournament.observation(seat).unwrap();
                    let own = tournament.own_cards(seat);
                    assert_eq!(own, Some(observation.hero_hole_cards));
                    let decision = bots[seat].decide(&observation);
                    tournament.apply_decision(seat, &decision).unwrap();
                }
                let Some(result) = tournament.last_hand_result() else {
                    continue;
                };
                let shown = tournament.shown_hands();
                let seats: Vec<usize> = shown.iter().map(|hand| hand.seat).collect();
                assert_eq!(seats, result.shown_seats());
                for pot in result.pots.iter().filter(|pot| pot.eligible.len() > 1) {
                    let hands = shown
                        .iter()
                        .filter(|hand| pot.eligible.contains(&hand.seat));
                    assert_eq!(hands.map(|hand| hand.value).max(), pot.winning_hand);
                }
                showdowns += usize::from(!shown.is_empty());
                quiet_hands += usize::from(shown.is_empty());
                if tournament.status == TournamentStatus::Complete {
                    break;
                }
                for event in tournament.public_replay() {
                    match event {
                        ReplayEvent::BoardDealt { burn, .. } => assert_eq!(burn, None),
                        ReplayEvent::HoleCardsDealt {
                            hand_number,
                            cards_by_seat,
                        } => {
                            let shown = tournament.shown_seats_of(hand_number);
                            let revealed: Vec<usize> =
                                cards_by_seat.iter().map(|(seat, _)| *seat).collect();
                            assert_eq!(revealed.len(), shown.len());
                            assert!(revealed.iter().all(|seat| shown.contains(seat)));
                        }
                        _ => {}
                    }
                }
            }
            let complete = tournament.public_replay();
            assert_eq!(complete, tournament.full_replay().unwrap());
            assert!(complete
                .iter()
                .any(|event| matches!(event, ReplayEvent::BoardDealt { burn: Some(_), .. })));
        }
        assert!(
            showdowns > 20 && quiet_hands > 20,
            "{showdowns} {quiet_hands}"
        );
    }

    fn play(seed: u64) -> Tournament {
        let mut tournament = Tournament::new(TournamentConfig::default(), names(6), seed).unwrap();
        let styles = [
            BaselineStyle::Tag,
            BaselineStyle::Lag,
            BaselineStyle::CallingStation,
            BaselineStyle::Nit,
            BaselineStyle::Random,
            BaselineStyle::Shove,
        ];
        let mut bots: Vec<BaselineBot> = styles
            .into_iter()
            .enumerate()
            .map(|(seat, style)| BaselineBot::new(style, seed ^ seat as u64))
            .collect();
        let mut actions = 0usize;
        while tournament.status != TournamentStatus::Complete {
            if tournament.status != TournamentStatus::HandInProgress {
                tournament.start_next_hand().unwrap();
                assert_eq!(tournament.chip_total(), tournament.total_chips);
            }
            if let Some(seat) = tournament.current_actor() {
                let observation = tournament.observation(seat).unwrap();
                let decision = bots[seat].decide(&observation);
                tournament.apply_decision(seat, &decision).unwrap();
                assert_eq!(tournament.chip_total(), tournament.total_chips);
                actions += 1;
                assert!(actions < 100_000);
            }
        }
        tournament
    }

    #[test]
    fn complete_tournament_conserves_chips_and_assigns_places() {
        let tournament = play(1_234);
        assert_eq!(
            tournament.players.iter().map(|p| p.stack).sum::<u64>(),
            9_000
        );
        assert_eq!(tournament.winner().unwrap().stack, 9_000);
        let mut places: Vec<usize> = tournament
            .players
            .iter()
            .map(|p| p.place.unwrap())
            .collect();
        places.sort_unstable();
        assert_eq!(places, vec![1, 2, 3, 4, 5, 6]);
        assert_eq!(tournament.players.iter().map(|p| p.prize).sum::<u64>(), 600);
    }

    #[test]
    fn same_seed_and_agents_produce_same_replay_hash() {
        let first = play(77);
        let second = play(77);
        assert_eq!(first.replay_hash().unwrap(), second.replay_hash().unwrap());
        assert_ne!(
            first.replay_hash().unwrap(),
            play(78).replay_hash().unwrap()
        );
    }
}
