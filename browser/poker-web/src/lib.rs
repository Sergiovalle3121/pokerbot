//! The PokerLab table for a web page: the engine, the table view and the bots of
//! the desktop app behind one function that takes and returns JSON.

mod game;
#[allow(dead_code)]
#[path = "../../../crates/poker-server/src/model.rs"]
mod model;
mod policy;
#[path = "../../../crates/poker-server/src/table.rs"]
mod table;

use std::cell::RefCell;

use game::ManagedTournament;
use model::{ActionRequest, ApiErrorBody, CreateTournamentRequest, EvaluationRequest};
use policy::ModelFactory;
use serde::{Deserialize, Serialize};

#[derive(Deserialize)]
#[serde(tag = "op", rename_all = "snake_case")]
enum Command {
    Create {
        id: String,
        request: CreateTournamentRequest,
    },
    Get {
        id: String,
    },
    Act {
        id: String,
        request: ActionRequest,
    },
    Evaluate {
        request: EvaluationRequest,
    },
}

struct Engine {
    model: ModelFactory,
    /// One table at a time: nobody goes back to an older one.
    table: Option<ManagedTournament>,
}

fn answer(result: Result<impl Serialize, ApiErrorBody>) -> String {
    match result {
        Ok(value) => serde_json::to_string(&serde_json::json!({ "value": value })),
        Err(refusal) => serde_json::to_string(&serde_json::json!({ "refusal": refusal })),
    }
    .expect("views always serialize")
}

impl Engine {
    fn call(&mut self, command: &str) -> String {
        match serde_json::from_str(command) {
            Err(error) => answer(Err::<(), _>(ApiErrorBody {
                code: "invalid_request",
                error: error.to_string(),
            })),
            Ok(Command::Create { id, request }) => answer(
                game::create(id, &request, &self.model).map(|(table, view)| {
                    self.table = Some(table);
                    view
                }),
            ),
            Ok(Command::Get { id }) => answer(self.table(&id).and_then(|table| game::view(table))),
            Ok(Command::Act { id, request }) => {
                answer(self.table(&id).and_then(|table| game::act(table, &request)))
            }
            Ok(Command::Evaluate { request }) => answer(game::evaluate(&request, &self.model)),
        }
    }

    fn table(&mut self, id: &str) -> Result<&mut ManagedTournament, ApiErrorBody> {
        self.table
            .as_mut()
            .filter(|table| table.id == id)
            .ok_or_else(|| ApiErrorBody {
                code: "tournament_not_found",
                error: "El torneo no existe.".to_owned(),
            })
    }
}

thread_local! {
    static ENGINE: RefCell<Option<Engine>> = const { RefCell::new(None) };
    static ANSWER: RefCell<Vec<u8>> = const { RefCell::new(Vec::new()) };
}

/// Prepares the bot. Zero means that it does not belong to this engine.
#[no_mangle]
pub extern "C" fn load() -> i32 {
    ENGINE.with_borrow_mut(|engine| {
        *engine = ModelFactory::load().map(|model| Engine { model, table: None });
        i32::from(engine.is_some())
    })
}

/// Room for a message from the page, which must pass it to `call`.
#[no_mangle]
pub extern "C" fn reserve(length: usize) -> *mut u8 {
    Box::into_raw(vec![0u8; length].into_boxed_slice()).cast()
}

/// Runs a command. The answer starts with its length, four bytes, little-endian,
/// and stays valid until the next call.
///
/// # Safety
/// The message must come from `reserve` with the same length.
#[no_mangle]
pub unsafe extern "C" fn call(pointer: *mut u8, length: usize) -> *const u8 {
    let command = Box::from_raw(std::ptr::slice_from_raw_parts_mut(pointer, length));
    let text = ENGINE.with_borrow_mut(|engine| {
        let engine = engine.as_mut().expect("the bot is loaded first");
        engine.call(&String::from_utf8_lossy(&command))
    });
    ANSWER.with_borrow_mut(|answer| {
        answer.clear();
        answer.extend((text.len() as u32).to_le_bytes());
        answer.extend(text.as_bytes());
        answer.as_ptr()
    })
}
