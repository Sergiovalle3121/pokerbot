//! Everything a PokerLab policy needs to turn public table state into a move.
//!
//! The crate is shared on purpose: the training simulator, the desktop server
//! and the frozen evaluator all call the same encoder, so a network can never
//! be served features that differ from the ones it was trained on.
//!
//! The information boundary is the one the engine already enforces.  The
//! encoder accepts a [`poker_engine::Observation`], which has no field for an
//! opponent's hole cards, plus a table memory built from public betting only.

pub mod absent_rule;
pub mod eval;
pub mod features;
pub mod icm;
pub mod memory;
pub mod pots;
mod preflop_table;
pub mod reads;
pub mod river_rule;
pub mod small_bet;
pub mod strength;
pub mod styles;
