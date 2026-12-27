//! Vectorised offline self-play on top of the certified engine.
//!
//! The simulator never re-implements the rules of the game: it drives thousands
//! of [`poker_engine::Tournament`]s in lockstep and stops each one whenever a
//! neural policy has to act.  Python reads a batch of encoded decisions, writes
//! back one action per table, and collects finished hands as training rows.
//!
//! This crate is the only one that enables `privileged-training`.  Hole cards
//! reach the critic and the reward, both of which exist only while training;
//! the policy input is always the public [`poker_policy::features`] encoding.

pub mod deep;
pub mod ffi;
pub mod ffi_turn;
pub mod full;
pub mod kept;
pub mod settle;
pub mod sim;
