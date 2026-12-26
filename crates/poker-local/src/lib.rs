//! The whole bot behind one function that takes and returns JSON, for a computer without
//! anything installed. `local/build.sh` makes a WebAssembly module of it, and `local/bot.mjs`
//! opens that module in Node.

mod agent;
#[cfg(target_arch = "wasm32")]
mod module;
mod network;
mod onnx;

pub use agent::{remember, Action, Answer, Bot, Hand, Play, Question, River, Used};
pub use network::Network;
