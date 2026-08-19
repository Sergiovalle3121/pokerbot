//! PokerLab's deterministic no-limit Texas Hold'em tournament core.
//!
//! The crate intentionally owns no networking, UI, persistence, or online-poker
//! integration.  A [`Tournament`] can be driven one decision at a time, making it
//! suitable both for a local UI and for high-throughput self-play adapters.

mod bots;
mod cards;
mod engine;
mod types;

pub use bots::{baseline_model_hash, play_baseline_tournament, BaselineBot, BaselineStyle, Bot};
pub use cards::{
    evaluate_best, evaluate_seven, Card, EvaluationError, HandCategory, HandValue, Rank, Suit,
};
pub use engine::{
    blind_level_for_hand, blind_positions, build_side_pots, shuffled_deck, EngineError, PotLayer,
    Tournament,
};
pub use types::*;

/// Version of the serialized public interfaces exported by this crate.
pub const SCHEMA_VERSION: u32 = 1;
