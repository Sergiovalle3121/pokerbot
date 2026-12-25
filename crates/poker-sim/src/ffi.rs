//! C ABI used by `pokerlab_training.selfplay`.
//!
//! Buffers returned by `sim_features`, `sim_privileged` and `sim_policy` stay
//! valid, at the same address, until `sim_destroy`; their contents change on
//! every `sim_step`.

use crate::sim::{
    Lineup, Options, Simulator, CODE_COUNT, GROUP_COUNT, PRIVILEGED_COUNT, TALLY_FIELDS,
};
use poker_policy::features::{feature_names, layout_sha256, ACTION_COUNT, FEATURE_COUNT};
use poker_policy::icm::MAX_SEATS;
use poker_policy::river_rule::forbids_fold;
use poker_policy::strength::StrengthTable;
use std::cell::RefCell;
use std::ffi::{c_char, CStr, CString};
use std::path::Path;
use std::sync::{Arc, Mutex, OnceLock, Weak};

thread_local! {
    static LAST_ERROR: RefCell<CString> = RefCell::new(CString::default());
}

fn fail<T>(message: impl Into<String>, value: T) -> T {
    let text = CString::new(message.into().replace('\0', " ")).unwrap_or_default();
    LAST_ERROR.with(|slot| *slot.borrow_mut() = text);
    value
}

/// Message of the last failure on this thread.
#[no_mangle]
pub extern "C" fn sim_last_error() -> *const c_char {
    LAST_ERROR.with(|slot| slot.borrow().as_ptr())
}

/// Goes up with every change to a function of this file. Its callers do not see
/// Rust types: an older library would take new arguments without a complaint.
const INTERFACE_VERSION: usize = 1;

/// Sizes in the order: features, privileged, actions, groups, codes, tally
/// fields, seats. The version of this interface comes last; libraries from
/// before it answer 0, as for any other unknown index.
#[no_mangle]
pub extern "C" fn sim_dimension(index: u32) -> u32 {
    let sizes = [
        FEATURE_COUNT,
        PRIVILEGED_COUNT,
        ACTION_COUNT,
        GROUP_COUNT,
        CODE_COUNT,
        TALLY_FIELDS,
        MAX_SEATS,
        INTERFACE_VERSION,
    ];
    sizes.get(index as usize).map_or(0, |size| *size as u32)
}

/// Newline-separated feature names, preceded by the layout fingerprint.
#[no_mangle]
pub extern "C" fn sim_layout() -> *const c_char {
    static LAYOUT: OnceLock<CString> = OnceLock::new();
    LAYOUT
        .get_or_init(|| {
            CString::new(format!(
                "{}\n{}",
                layout_sha256(),
                feature_names().join("\n")
            ))
            .expect("feature names contain no NUL")
        })
        .as_ptr()
}

/// Tells in which of these encoded decisions the app forbids a fold, for the test that
/// compares its river rule with the one of Python.
///
/// # Safety
/// `features` holds `rows` encoded decisions and `forbidden` holds `rows` bytes.
#[no_mangle]
pub unsafe extern "C" fn sim_forbids_fold(features: *const u8, rows: u64, forbidden: *mut u8) {
    let rows = rows as usize;
    let decisions = std::slice::from_raw_parts(features, rows * FEATURE_COUNT);
    let forbidden = std::slice::from_raw_parts_mut(forbidden, rows);
    for (decision, answer) in decisions.chunks_exact(FEATURE_COUNT).zip(forbidden) {
        *answer = u8::from(forbids_fold(decision.try_into().expect("a whole decision")));
    }
}

/// Simulators in one process share the 290 MB strength table.
fn strength_table(path: &str, threads: usize) -> Result<Arc<StrengthTable>, String> {
    static LOADED: Mutex<Option<(String, Weak<StrengthTable>)>> = Mutex::new(None);
    let mut loaded = LOADED.lock().map_err(|_| "strength table lock poisoned")?;
    if let Some((known, table)) = loaded.as_ref() {
        if known == path {
            if let Some(table) = table.upgrade() {
                return Ok(table);
            }
        }
    }
    let table = StrengthTable::load_or_build(Path::new(path), threads)
        .map(Arc::new)
        .map_err(|error| format!("strength table {path}: {error}"))?;
    *loaded = Some((path.to_owned(), Arc::downgrade(&table)));
    Ok(table)
}

/// # Safety
/// `weights` holds `count` values and `codes` holds `count * 6`.
unsafe fn read_lineups(weights: *const f32, codes: *const i8, count: u32) -> Vec<Lineup> {
    let count = count as usize;
    let weights = std::slice::from_raw_parts(weights, count);
    let codes = std::slice::from_raw_parts(codes, count * MAX_SEATS);
    weights
        .iter()
        .zip(codes.chunks_exact(MAX_SEATS))
        .map(|(weight, codes)| Lineup {
            weight: *weight,
            codes: codes.try_into().expect("six seats"),
        })
        .collect()
}

/// Returns null on failure; see [`sim_last_error`].
///
/// # Safety
/// `table_path` is a NUL-terminated string and the lineup arrays follow
/// [`read_lineups`].
#[no_mangle]
#[allow(clippy::too_many_arguments)]
pub unsafe extern "C" fn sim_create(
    table_path: *const c_char,
    tables: u32,
    threads: u32,
    seed: u64,
    weights: *const f32,
    codes: *const i8,
    lineups: u32,
    collect: u8,
    random_start: f32,
    odd_sizes: f32,
    quota: u32,
) -> *mut Simulator {
    let Ok(path) = CStr::from_ptr(table_path).to_str() else {
        return fail("the table path is not UTF-8", std::ptr::null_mut());
    };
    let options = Options {
        collect: collect != 0,
        random_start,
        odd_sizes,
        quota,
    };
    let created = strength_table(path, threads as usize).and_then(|table| {
        Simulator::new(
            table,
            tables as usize,
            threads as usize,
            seed,
            read_lineups(weights, codes, lineups),
            options,
        )
    });
    match created {
        Ok(simulator) => Box::into_raw(Box::new(simulator)),
        Err(message) => fail(message, std::ptr::null_mut()),
    }
}

/// # Safety
/// `simulator` came from [`sim_create`] and is not used afterwards.
#[no_mangle]
pub unsafe extern "C" fn sim_destroy(simulator: *mut Simulator) {
    if !simulator.is_null() {
        drop(Box::from_raw(simulator));
    }
}

/// # Safety
/// `simulator` is live.
#[no_mangle]
pub unsafe extern "C" fn sim_features(simulator: *const Simulator) -> *const u8 {
    (*simulator).features.as_ptr()
}

/// # Safety
/// `simulator` is live.
#[no_mangle]
pub unsafe extern "C" fn sim_privileged(simulator: *const Simulator) -> *const u8 {
    (*simulator).privileged.as_ptr()
}

/// # Safety
/// `simulator` is live.
#[no_mangle]
pub unsafe extern "C" fn sim_policy(simulator: *const Simulator) -> *const i8 {
    (*simulator).policy.as_ptr()
}

/// # Safety
/// `simulator` is live and the lineup arrays follow [`read_lineups`].
#[no_mangle]
pub unsafe extern "C" fn sim_set_lineups(
    simulator: *mut Simulator,
    weights: *const f32,
    codes: *const i8,
    lineups: u32,
) -> i32 {
    match (*simulator).set_lineups(read_lineups(weights, codes, lineups)) {
        Ok(()) => 0,
        Err(message) => fail(message, -1),
    }
}

/// Advances every table by one network decision and returns the rows ready.
///
/// # Safety
/// `simulator` is live and both arrays hold one value per table.
#[no_mangle]
pub unsafe extern "C" fn sim_step(
    simulator: *mut Simulator,
    actions: *const u8,
    log_probabilities: *const f32,
) -> u64 {
    let simulator = &mut *simulator;
    let tables = simulator.tables();
    simulator.step(
        std::slice::from_raw_parts(actions, tables),
        std::slice::from_raw_parts(log_probabilities, tables),
    );
    simulator.ready_rows() as u64
}

/// # Safety
/// `simulator` is live.
#[no_mangle]
pub unsafe extern "C" fn sim_illegal_actions(simulator: *const Simulator) -> u64 {
    (*simulator).illegal_actions
}

/// Moves finished rows into caller-owned arrays and returns how many there
/// were, or -1 when `capacity` is too small (nothing is consumed then).
///
/// # Safety
/// `simulator` is live and every array holds `capacity` rows.
#[no_mangle]
#[allow(clippy::too_many_arguments)]
pub unsafe extern "C" fn sim_take_batch(
    simulator: *mut Simulator,
    features: *mut u8,
    privileged: *mut u8,
    action: *mut u8,
    log_probability: *mut f32,
    result: *mut f32,
    scale: *mut f32,
    group: *mut u8,
    last: *mut u8,
    capacity: u64,
) -> i64 {
    let simulator = &mut *simulator;
    let rows = simulator.ready_rows();
    if rows as u64 > capacity {
        return fail(format!("{rows} rows do not fit in {capacity}"), -1);
    }
    let mut offset = 0;
    for batch in simulator.batches() {
        let count = batch.rows();
        let copy = |source: &[u8], target: *mut u8, width: usize| {
            std::ptr::copy_nonoverlapping(
                source.as_ptr(),
                target.add(offset * width),
                count * width,
            )
        };
        copy(&batch.features, features, FEATURE_COUNT);
        copy(&batch.privileged, privileged, PRIVILEGED_COUNT);
        copy(&batch.action, action, 1);
        copy(&batch.group, group, 1);
        copy(&batch.last, last, 1);
        for (source, target) in [
            (&batch.log_probability, log_probability),
            (&batch.result, result),
            (&batch.scale, scale),
        ] {
            std::ptr::copy_nonoverlapping(source.as_ptr(), target.add(offset), count);
        }
        offset += count;
    }
    simulator.clear_batches();
    rows as i64
}

/// Writes `lineups * codes * fields` values and optionally starts over.
///
/// # Safety
/// `simulator` is live and `output` is large enough.
#[no_mangle]
pub unsafe extern "C" fn sim_tallies(simulator: *mut Simulator, output: *mut f64, reset: u8) {
    let simulator = &mut *simulator;
    for (index, tally) in simulator.tallies().iter().enumerate() {
        let fields = tally.as_array();
        std::ptr::copy_nonoverlapping(
            fields.as_ptr(),
            output.add(index * TALLY_FIELDS),
            TALLY_FIELDS,
        );
    }
    if reset != 0 {
        simulator.reset_tallies();
    }
}
