//! What `local/bot.mjs` calls. Everything goes in through one buffer and comes out as text.

use std::cell::RefCell;

use serde::Serialize;
use serde_json::json;

use crate::{Bot, Question};

#[link(wasm_import_module = "bot")]
extern "C" {
    /// Milliseconds since any moment: a module has no clock.
    fn now() -> f64;
    /// What went wrong, before the module stops for ever.
    fn failed(text: *const u8, length: usize);
}

fn clock() -> f64 {
    // SAFETY: it takes nothing and only returns a number.
    unsafe { now() }
}

thread_local! {
    static BOT: RefCell<Option<Bot>> = const { RefCell::new(None) };
    static INPUT: RefCell<Vec<u8>> = const { RefCell::new(Vec::new()) };
    static OUTPUT: RefCell<Vec<u8>> = const { RefCell::new(Vec::new()) };
}

/// Room for what comes next. It is there until the next call of any function.
#[no_mangle]
pub extern "C" fn reserve(length: usize) -> *mut u8 {
    INPUT.with_borrow_mut(|input| {
        *input = vec![0; length];
        input.as_mut_ptr()
    })
}

/// Gets a bot ready with what is in the buffer: its network, its manifest and, if there is
/// something left, the people that it knows. Returns how long the answer is.
#[no_mangle]
pub extern "C" fn load(network: usize, manifest: usize) -> usize {
    std::panic::set_hook(Box::new(|about| {
        let text = about.to_string();
        // SAFETY: the text is there until this returns.
        unsafe { failed(text.as_ptr(), text.len()) }
    }));
    let files = INPUT.take();
    let read = || {
        let (network, rest) = files.split_at_checked(network)?;
        let (manifest, people) = rest.split_at_checked(manifest)?;
        let people = (!people.is_empty()).then_some(people);
        Some(Bot::read(network, manifest, people, clock))
    };
    let bot = read().unwrap_or_else(|| Err("the files are not that long".to_owned()));
    answer(bot.map(|bot| {
        let about = json!({
            "agent_id": bot.agent_id(),
            "model_sha256": bot.model_sha256(),
            "river_plan": bot.river_plan(),
        });
        BOT.set(Some(bot));
        about
    }))
}

/// Answers the [`Question`] that is in the buffer. Returns how long the answer is.
#[no_mangle]
pub extern "C" fn decide() -> usize {
    let question = INPUT.take();
    answer(BOT.with_borrow_mut(|bot| {
        let bot = bot.as_mut().ok_or("there is no bot yet")?;
        let question: Question =
            serde_json::from_slice(&question).map_err(|error| error.to_string())?;
        bot.answer(&question)
    }))
}

/// Where the last answer is.
#[no_mangle]
pub extern "C" fn answered() -> *const u8 {
    OUTPUT.with_borrow(|output| output.as_ptr())
}

fn answer(result: Result<impl Serialize, String>) -> usize {
    let text = match result {
        Ok(value) => serde_json::to_vec(&value),
        Err(error) => serde_json::to_vec(&json!({ "error": error })),
    };
    OUTPUT.with_borrow_mut(|output| {
        *output = text.expect("an answer can always be written");
        output.len()
    })
}
