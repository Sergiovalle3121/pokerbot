//! C ABI used by `pokerlab_training.selfplay`.
//!
//! Buffers returned by `sim_features`, `sim_privileged` and `sim_policy` stay
//! valid, at the same address, until `sim_destroy`; their contents change on
//! every `sim_step`.

use crate::kept;
use crate::sim::{
    code_index, is_known_code, Lineup, Options, SeatCode, Simulator, Watch, CODE_COUNT,
    GROUP_COUNT, PRIVILEGED_COUNT, TALLY_FIELDS,
};
use poker_policy::eval::CardMask;
use poker_policy::features::{feature_names, layout_sha256, ACTION_COUNT, FEATURE_COUNT};
use poker_policy::icm::MAX_SEATS;
use poker_policy::memory::READ_LEN;
use poker_policy::river_rule::forbids_fold;
use poker_policy::strength::StrengthTable;
use poker_policy::styles::SplitMix64;
use poker_policy::{reads, small_bet};
use poker_river::{
    Answer, Changes, Drawn, Limits, Look, Person, Plan, River, Side, CELLS, DEEDS, GRADES, PAIRS,
};
use std::cell::RefCell;
use std::ffi::{c_char, CStr, CString};
use std::path::Path;
use std::sync::{Arc, Mutex, OnceLock, Weak};

thread_local! {
    static LAST_ERROR: RefCell<CString> = RefCell::new(CString::default());
}

pub(crate) fn fail<T>(message: impl Into<String>, value: T) -> T {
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
const INTERFACE_VERSION: usize = 17;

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

/// The numbers of those who play by a table: see [`poker_river::TABLES`].
#[no_mangle]
pub extern "C" fn people_tables() -> *const c_char {
    static TEXT: OnceLock<CString> = OnceLock::new();
    TEXT.get_or_init(|| CString::new(poker_river::TABLES).expect("a text has no NUL"))
        .as_ptr()
}

/// What somebody that the app may copy does in these encoded decisions, for the test that
/// compares it with the one of Python. It has a name, or the numbers of somebody drawn, in the
/// order of [`Drawn`], and it may be copied `roughly`. Returns zero, or -1 if there is nobody
/// like that.
///
/// # Safety
/// `name` is a text, `numbers` is null or holds the fourteen, `features` holds `rows` encoded
/// decisions and `output` the ten probabilities of each one.
#[no_mangle]
pub unsafe extern "C" fn person_answers(
    name: *const c_char,
    numbers: *const f64,
    roughly: u8,
    features: *const u8,
    rows: u64,
    output: *mut f32,
) -> i32 {
    let mut person = if numbers.is_null() {
        let name = CStr::from_ptr(name).to_string_lossy();
        let Some(person) = Person::named(&name) else {
            return fail(format!("the app knows nobody called {name}"), -1);
        };
        person
    } else {
        let numbers = std::slice::from_raw_parts(numbers, Drawn::NUMBERS);
        let Some(drawn) = Drawn::new(numbers.try_into().expect("all of them")) else {
            return fail("nobody can play like that", -1);
        };
        Person::Drawn(drawn)
    };
    if roughly != 0 {
        person = Person::Roughly(Box::new(person));
    }
    let rows = rows as usize;
    let decisions = std::slice::from_raw_parts(features, rows * FEATURE_COUNT);
    let output = std::slice::from_raw_parts_mut(output, rows * ACTION_COUNT);
    let answers = output.chunks_exact_mut(ACTION_COUNT);
    for (decision, answer) in decisions.chunks_exact(FEATURE_COUNT).zip(answers) {
        let look = Look::new(decision.try_into().expect("a whole decision"));
        answer.copy_from_slice(&person.answer(&look));
    }
    0
}

/// With whom somebody is compared: see [`reads`].
pub(crate) fn list(real: u8) -> reads::List {
    match real {
        0 => reads::List::Invented,
        _ => reads::List::Real,
    }
}

/// How likely the app thinks that each opponent is to be a strong player in these encoded
/// decisions, and whether it would make its small bet there, for the test that compares both
/// with `reads.py`. With `real`, they are compared with the real people too.
///
/// # Safety
/// `features` holds `rows` encoded decisions, `strong` the numbers of the five opponents of each
/// one and `small` one byte for each.
#[no_mangle]
pub unsafe extern "C" fn sim_reads(
    features: *const u8,
    rows: u64,
    real: u8,
    strong: *mut f64,
    small: *mut u8,
) {
    let rows = rows as usize;
    let decisions = std::slice::from_raw_parts(features, rows * FEATURE_COUNT);
    let strong = std::slice::from_raw_parts_mut(strong, rows * (MAX_SEATS - 1));
    let small = std::slice::from_raw_parts_mut(small, rows);
    let all = feature_names().iter().enumerate();
    let reads = all.filter(|(_, name)| *name == "rival_read[0]");
    let reads: Vec<usize> = reads.map(|(place, _)| place).collect();
    let answers = strong.chunks_exact_mut(MAX_SEATS - 1).zip(small);
    for (decision, (strong, small)) in decisions.chunks_exact(FEATURE_COUNT).zip(answers) {
        for (strong, read) in strong.iter_mut().zip(&reads) {
            let read = decision[*read..][..READ_LEN].try_into();
            *strong = reads::strong(read.expect("the eight of them"), list(real));
        }
        *small = u8::from(small_bet::is_worth_it(
            decision.try_into().expect("a whole decision"),
        ));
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
/// `weights`, `cash` and `antes` hold `count` values and `codes` holds `count * 6`.
unsafe fn read_lineups(
    weights: *const f32,
    codes: *const i8,
    cash: *const u8,
    antes: *const f32,
    count: u32,
) -> Vec<Lineup> {
    let count = count as usize;
    let weights = std::slice::from_raw_parts(weights, count);
    let codes = std::slice::from_raw_parts(codes, count * MAX_SEATS);
    let cash = std::slice::from_raw_parts(cash, count);
    let antes = std::slice::from_raw_parts(antes, count);
    weights
        .iter()
        .zip(codes.chunks_exact(MAX_SEATS))
        .zip(cash.iter().zip(antes))
        .map(|((weight, codes), (cash, ante))| Lineup {
            weight: *weight,
            codes: codes.try_into().expect("six seats"),
            cash: *cash != 0,
            ante: *ante,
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
    cash: *const u8,
    antes: *const f32,
    lineups: u32,
    collect: u8,
    random_start: f32,
    odd_sizes: f32,
    ante_share: f32,
    deep_patch: u32,
    full_table: u32,
    quota: u32,
) -> *mut Simulator {
    let Ok(path) = CStr::from_ptr(table_path).to_str() else {
        return fail("the table path is not UTF-8", std::ptr::null_mut());
    };
    let options = Options {
        collect: collect != 0,
        random_start,
        odd_sizes,
        ante_share,
        deep_patch,
        full_table,
        quota,
    };
    let created = strength_table(path, threads as usize).and_then(|table| {
        Simulator::new(
            table,
            tables as usize,
            threads as usize,
            seed,
            read_lineups(weights, codes, cash, antes, lineups),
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

/// For each table, the raise that takes the blinds of the players who are not there, or 255
/// if that rule is not about its decision; see [`Simulator::blinds`].
///
/// # Safety
/// `simulator` is live.
#[no_mangle]
pub unsafe extern "C" fn sim_blinds(simulator: *const Simulator) -> *const u8 {
    (*simulator).blinds.as_ptr()
}

/// For each table, how many times somebody has raised the smallest bet of whoever decides in
/// this tournament; see [`Simulator::punished`].
///
/// # Safety
/// `simulator` is live.
#[no_mangle]
pub unsafe extern "C" fn sim_punished(simulator: *const Simulator) -> *const u8 {
    (*simulator).punished.as_ptr()
}

/// # Safety
/// `simulator` is live and the lineup arrays follow [`read_lineups`].
#[no_mangle]
pub unsafe extern "C" fn sim_set_lineups(
    simulator: *mut Simulator,
    weights: *const f32,
    codes: *const i8,
    cash: *const u8,
    antes: *const f32,
    lineups: u32,
) -> i32 {
    match (*simulator).set_lineups(read_lineups(weights, codes, cash, antes, lineups)) {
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

/// Writes how many hands each table has dealt.
///
/// # Safety
/// `simulator` is live and `output` holds one value per table.
#[no_mangle]
pub unsafe extern "C" fn sim_hands(simulator: *const Simulator, output: *mut u32) {
    let simulator = &*simulator;
    let output = std::slice::from_raw_parts_mut(output, simulator.tables());
    for (hands, output) in simulator.hands().zip(output) {
        *output = hands;
    }
}

/// Writes the seed of the tournament that each table is playing, or of its last one:
/// [`poker_engine::Tournament::new`] deals the same cards with it.
///
/// # Safety
/// `simulator` is live and `output` holds one value per table.
#[no_mangle]
pub unsafe extern "C" fn sim_seeds(simulator: *const Simulator, output: *mut u64) {
    let simulator = &*simulator;
    let output = std::slice::from_raw_parts_mut(output, simulator.tables());
    for (seed, output) in simulator.seeds().zip(output) {
        *output = seed;
    }
}

/// From now on, sets aside with this probability each river that two networks begin alone,
/// or with `turns` each turn, one of them with this code. The one with code 0 may play with the rule for the players who
/// are not there. See [`Simulator::watch`].
///
/// # Safety
/// `simulator` is live.
#[no_mangle]
pub unsafe extern "C" fn sim_watch(
    simulator: *mut Simulator,
    probability: f32,
    seed: u64,
    code: i8,
    absent_rule: u8,
    turns: u8,
) -> i32 {
    if code < 0 || !is_known_code(code) {
        return fail("only the rivers of a network can be watched", -1);
    }
    let watched = (*simulator).watch(Watch {
        probability,
        seed,
        code,
        absent_rule: absent_rule != 0,
        turns: turns != 0,
    });
    match watched {
        Ok(()) => 0,
        Err(message) => fail(message, -1),
    }
}

/// How many rivers are set aside, or how many turns.
///
/// # Safety
/// `simulator` is live.
#[no_mangle]
pub unsafe extern "C" fn sim_spots(simulator: *const Simulator) -> u64 {
    let simulator = &*simulator;
    (simulator.spots().count() + simulator.turns().count()) as u64
}

/// Writes for each table the hands of the players with this code, how many times one of
/// them began a river against a single network, and the rivers of more players that came
/// down to two.
///
/// # Safety
/// `simulator` is live and `output` holds three values per table.
#[no_mangle]
pub unsafe extern "C" fn sim_watched(
    simulator: *const Simulator,
    code: i8,
    output: *mut u32,
) -> i32 {
    if !is_known_code(code) {
        return fail("unknown seat code", -1);
    }
    let simulator = &*simulator;
    let output = std::slice::from_raw_parts_mut(output, 3 * simulator.tables());
    let code = code_index(code);
    for (seen, output) in simulator.watched().zip(output.chunks_exact_mut(3)) {
        output.copy_from_slice(&[seen.hands[code], seen.duels[code], seen.reduced]);
    }
    0
}

/// Writes what is known of each of them. See [`kept::Kept::about`].
///
/// # Safety
/// `simulator` is live and `output` holds, for each river, a value for each of the first
/// names of `river_layout`.
#[no_mangle]
pub unsafe extern "C" fn sim_about(simulator: *const Simulator, output: *mut f64) {
    let simulator = &*simulator;
    let width = kept::names().len();
    let about = simulator.about();
    let output = std::slice::from_raw_parts_mut(output, about.len() * width);
    for (about, output) in about.iter().zip(output.chunks_exact_mut(width)) {
        output.copy_from_slice(about);
    }
}

/// Names of what `sim_about` writes and, after an empty line, of what `river_answer` does.
#[no_mangle]
pub extern "C" fn river_layout() -> *const c_char {
    static LAYOUT: OnceLock<CString> = OnceLock::new();
    LAYOUT
        .get_or_init(|| {
            let names = [kept::names().join("\n"), Answer::names().join("\n")];
            CString::new(names.join("\n\n")).expect("names contain no NUL")
        })
        .as_ptr()
}

/// A river that is being worked out, and whose play and which cards each of the two has.
pub struct Opened {
    river: River,
    codes: [SeatCode; 2],
    holes: [CardMask; 2],
}

/// Everything that may happen in one of the rivers set aside, for networks that play in so
/// many ways. It is null on failure. With `only` the best answer is that of the players with
/// that code, unless it is negative. Several threads may call it at once.
///
/// # Safety
/// `simulator` is live and is not used otherwise meanwhile.
#[no_mangle]
pub unsafe extern "C" fn river_open(
    simulator: *const Simulator,
    index: u64,
    sizes: u32,
    all_in: u32,
    only: i8,
    ways: u32,
) -> *mut Opened {
    let simulator = &*simulator;
    let Some(kept) = simulator.spots().nth(index as usize) else {
        return fail("there are not so many rivers", std::ptr::null_mut());
    };
    let limits = Limits {
        sizes: sizes as usize,
        all_in: all_in as usize,
    };
    let table = simulator.strength_table();
    let river = River::new(
        kept.spot.clone(),
        &[],
        limits,
        kept.codes.map(|code| only < 0 || code == only),
        ways as usize,
        |board| table.every_strength(board),
    );
    match river {
        Ok(river) => Box::into_raw(Box::new(Opened {
            river: river.knowing(kept.folded),
            codes: kept.codes,
            holes: kept.holes,
        })),
        Err(message) => fail(message, std::ptr::null_mut()),
    }
}

/// # Safety
/// `river` came from [`river_open`] and is not used afterwards.
#[no_mangle]
pub unsafe extern "C" fn river_close(river: *mut Opened) {
    if !river.is_null() {
        drop(Box::from_raw(river));
    }
}

/// Writes how many decisions there are with all the hands, how many without them and in how
/// many ways the river may end.
///
/// # Safety
/// `river` is live and `output` holds three values.
#[no_mangle]
pub unsafe extern "C" fn river_size(river: *const Opened, output: *mut u64) {
    let river = &(*river).river;
    let [nodes, ends] = river.size();
    std::slice::from_raw_parts_mut(output, 3).copy_from_slice(&[
        river.rows() as u64,
        nodes as u64,
        ends as u64,
    ]);
}

/// How many decisions the networks have to answer now: see [`River::ask`]. It is negative
/// on failure.
///
/// # Safety
/// `river` is live, and nobody else uses it.
#[no_mangle]
pub unsafe extern "C" fn river_ask(river: *mut Opened, least: f64) -> i64 {
    match (*river).river.ask(least) {
        Ok(count) => count as i64,
        Err(message) => fail(message, -1),
    }
}

/// # Safety
/// `river` is live and the arrays hold one encoded decision and one code for each of the
/// `count` that `river_ask` said.
#[no_mangle]
pub unsafe extern "C" fn river_write(
    river: *const Opened,
    count: u64,
    features: *mut u8,
    codes: *mut i8,
) {
    let mut players = vec![0; count as usize];
    let features = std::slice::from_raw_parts_mut(features, players.len() * FEATURE_COUNT);
    (*river).river.write_wanted(features, &mut players);
    let codes = std::slice::from_raw_parts_mut(codes, players.len());
    for (code, player) in codes.iter_mut().zip(players) {
        *code = (*river).codes[player];
    }
}

/// Takes the probabilities of the ten actions in those decisions, way after way.
///
/// # Safety
/// `river` is live, nobody else uses it, and `answers` holds `count` values.
#[no_mangle]
pub unsafe extern "C" fn river_put(river: *mut Opened, answers: *const f32, count: u64) -> i32 {
    match (*river)
        .river
        .put(std::slice::from_raw_parts(answers, count as usize))
    {
        Ok(()) => 0,
        Err(message) => fail(message, -1),
    }
}

/// The best answer of one of the two players, 0 for the first to speak, to networks that
/// play in one of the ways.
///
/// # Safety
/// `river` is live and `output` holds one value for each of the last names of
/// `river_layout`.
#[no_mangle]
pub unsafe extern "C" fn river_answer(
    river: *const Opened,
    way: u32,
    me: u32,
    output: *mut f64,
) -> i32 {
    match (*river).river.answer(way as usize, (me as usize).min(1)) {
        Ok(answer) => {
            std::slice::from_raw_parts_mut(output, Answer::FIELDS)
                .copy_from_slice(&answer.as_array());
            0
        }
        Err(message) => fail(message, -1),
    }
}

/// Moves the ways to play of another river that began in the same way after those of this
/// one.
///
/// # Safety
/// Both are live and nobody else uses them.
#[no_mangle]
pub unsafe extern "C" fn river_take(river: *mut Opened, other: *mut Opened) -> i32 {
    if river == other {
        return fail("a river cannot take its own ways to play", -1);
    }
    match (*river).river.take(&mut (*other).river) {
        Ok(()) => 0,
        Err(message) => fail(message, -1),
    }
}

/// Works out how one of the two players should play and answers with the number of that
/// solution, or a negative one on failure. `plays` has a bit for each action that it may
/// choose, `mixture` and `copied` a share for each of the first ways to play, and `exit` is not
/// a number if there is none: see [`Plan`].
///
/// # Safety
/// `river` is live, nobody else uses it, and `mixture` and `copied` hold `ways` values.
#[no_mangle]
#[allow(clippy::too_many_arguments)]
pub unsafe extern "C" fn river_solve(
    river: *mut Opened,
    me: u32,
    iterations: u32,
    plays: u32,
    mixture: *const f64,
    copied: *const f64,
    ways: u32,
    recognised: u32,
    known: f64,
    any: f64,
    least: f64,
    exit: f64,
    near: f64,
) -> i32 {
    let plan = Plan {
        iterations: iterations as usize,
        plays: std::array::from_fn(|action| plays >> action & 1 == 1),
        mixture: std::slice::from_raw_parts(mixture, ways as usize).to_vec(),
        known,
        copied: std::slice::from_raw_parts(copied, ways as usize).to_vec(),
        recognised: recognised != 0,
        any,
        least,
        exit: (!exit.is_nan()).then_some(exit),
        near,
    };
    match (*river).river.solve((me as usize).min(1), &plan) {
        Ok(solution) => solution as i32,
        Err(message) => fail(message, -1),
    }
}

/// How likely player `me` is to choose each action with the cards that it really has, if it
/// plays as a solution and all of `path` was done before in the river.
///
/// # Safety
/// `river` is live, `path` holds `steps` actions and `output` a value for each action.
#[no_mangle]
pub unsafe extern "C" fn river_choices(
    river: *const Opened,
    me: u32,
    solution: u32,
    path: *const u8,
    steps: u32,
    output: *mut f32,
) -> i32 {
    let opened = &*river;
    let path = std::slice::from_raw_parts(path, steps as usize);
    let path: Vec<usize> = path.iter().map(|action| usize::from(*action)).collect();
    let hole = opened.holes[(me as usize).min(1)];
    match opened.river.choices(solution as usize, &path, hole) {
        Ok(chances) => {
            std::slice::from_raw_parts_mut(output, chances.len()).copy_from_slice(&chances);
            0
        }
        Err(message) => fail(message, -1),
    }
}

/// A network, or one of the solutions unless it is negative.
fn side(way: u32, solution: i32) -> Side {
    Side {
        way: way as usize,
        solution: usize::try_from(solution).ok(),
    }
}

/// The best answer of one of the two when each of them has the hands of a way to play and
/// plays as that network or as a solution.
///
/// # Safety
/// `river` is live, `ways` and `solutions` hold two values and `output` holds one for each
/// of the last names of `river_layout`.
#[no_mangle]
pub unsafe extern "C" fn river_compare(
    river: *const Opened,
    me: u32,
    ways: *const u32,
    solutions: *const i32,
    output: *mut f64,
) -> i32 {
    let sides = std::array::from_fn(|player| side(*ways.add(player), *solutions.add(player)));
    match (*river).river.compare(sides, (me as usize).min(1)) {
        Ok(answer) => {
            std::slice::from_raw_parts_mut(output, Answer::FIELDS)
                .copy_from_slice(&answer.as_array());
            0
        }
        Err(message) => fail(message, -1),
    }
}

/// What each of the two gets when both play like that, how often each one chooses a size that
/// counts as a call, and how likely they were to get there: see [`River::values`].
///
/// # Safety
/// `river` is live, `ways` and `solutions` hold two values and `output` holds five.
#[no_mangle]
pub unsafe extern "C" fn river_values(
    river: *const Opened,
    ways: *const u32,
    solutions: *const i32,
    output: *mut f64,
) -> i32 {
    let sides = std::array::from_fn(|player| side(*ways.add(player), *solutions.add(player)));
    match (*river).river.values(sides) {
        Ok(values) => {
            let ([one, two], [first, second]) = (values.worth, values.missing);
            let output = std::slice::from_raw_parts_mut(output, 5);
            output.copy_from_slice(&[one, two, first, second, values.often]);
            0
        }
        Err(message) => fail(message, -1),
    }
}

/// For each pair of cards of player `me`, what its best answer wins from the other one and how
/// often it meets a hand of it.
///
/// # Safety
/// `river` is live and `output` holds twice as many values as pairs there are.
#[no_mangle]
pub unsafe extern "C" fn river_by_pair(
    river: *const Opened,
    me: u32,
    way: u32,
    solution: i32,
    output: *mut f64,
) -> i32 {
    match (*river)
        .river
        .by_pair(side(way, solution), (me as usize).min(1))
    {
        Ok(columns) => {
            let output = std::slice::from_raw_parts_mut(output, columns.len() * PAIRS);
            for (output, column) in output.chunks_exact_mut(PAIRS).zip(&columns) {
                output.copy_from_slice(column);
            }
            0
        }
        Err(message) => fail(message, -1),
    }
}

/// How likely player `me` is to have each pair of cards when it plays in that way. They are all
/// zero if it would never have played the hand like this.
///
/// # Safety
/// `river` is live and `output` holds a value for each pair.
#[no_mangle]
pub unsafe extern "C" fn river_range(
    river: *const Opened,
    me: u32,
    way: u32,
    output: *mut f64,
) -> i32 {
    match (*river).river.brings(way as usize, (me as usize).min(1)) {
        Ok((range, _)) => {
            std::slice::from_raw_parts_mut(output, PAIRS).copy_from_slice(&range);
            0
        }
        Err(message) => fail(message, -1),
    }
}

/// What player `me` would gain with each action in each cell of a table: see
/// [`River::cells`].
///
/// # Safety
/// `river` is live, `ways` and `solutions` have one for each player and `output` holds a value
/// for each action of each cell.
#[no_mangle]
pub unsafe extern "C" fn river_cells(
    river: *const Opened,
    me: u32,
    ways: *const u32,
    solutions: *const i32,
    output: *mut f64,
) -> i32 {
    let sides = std::array::from_fn(|player| side(*ways.add(player), *solutions.add(player)));
    match (*river).river.cells(sides, (me as usize).min(1)) {
        Ok(cells) => {
            std::slice::from_raw_parts_mut(output, cells.len()).copy_from_slice(&cells);
            0
        }
        Err(message) => fail(message, -1),
    }
}

/// The number of the solution in which player `me` plays as its network but for what a table
/// says, or -1: see [`River::follow`].
///
/// # Safety
/// `river` is live and `table` has an action for each cell.
#[no_mangle]
pub unsafe extern "C" fn river_follow(
    river: *mut Opened,
    me: u32,
    way: u32,
    table: *const i8,
) -> i32 {
    let table = std::slice::from_raw_parts(table, CELLS);
    match (*river)
        .river
        .follow(way as usize, (me as usize).min(1), table)
    {
        Ok(index) => index as i32,
        Err(message) => fail(message, -1),
    }
}

/// The first bets of player `me`, one for each action, with the values of [`Bet`].
///
/// # Safety
/// `river` is live, `ways` and `solutions` have one for each player and `output` holds four
/// values for each action.
#[no_mangle]
pub unsafe extern "C" fn river_bets(
    river: *const Opened,
    me: u32,
    ways: *const u32,
    solutions: *const i32,
    output: *mut f64,
) -> i32 {
    let sides = std::array::from_fn(|player| side(*ways.add(player), *solutions.add(player)));
    match (*river).river.bets(sides, (me as usize).min(1)) {
        Ok(bets) => {
            let output = std::slice::from_raw_parts_mut(output, bets.len() * 4);
            for (output, bet) in output.chunks_exact_mut(4).zip(&bets) {
                output.copy_from_slice(&[bet.often, bet.bluffs, bet.size, bet.needed]);
            }
            0
        }
        Err(message) => fail(message, -1),
    }
}

/// What player `me` gains because it plays as its side says, and not as its network. First how
/// often each deed becomes another one with each grade of hand, and then what that adds: see
/// [`River::changes`].
///
/// # Safety
/// `river` is live, `ways` and `solutions` have one for each player and `output` holds twice
/// as many values as `river_deeds` says.
#[no_mangle]
pub unsafe extern "C" fn river_changes(
    river: *const Opened,
    me: u32,
    ways: *const u32,
    solutions: *const i32,
    output: *mut f64,
) -> i32 {
    let sides = std::array::from_fn(|player| side(*ways.add(player), *solutions.add(player)));
    match (*river).river.changes(sides, (me as usize).min(1)) {
        Ok(Changes { often, gain }) => {
            let output = std::slice::from_raw_parts_mut(output, often.len() + gain.len());
            output[..often.len()].copy_from_slice(&often);
            output[often.len()..].copy_from_slice(&gain);
            0
        }
        Err(message) => fail(message, -1),
    }
}

/// Draws so many decisions of player `me` when both play like that, by how often they come and
/// how much there is to win in them, and writes what a network sees in each one and how likely
/// each action is there: see [`River::lessons`].
///
/// # Safety
/// `river` is live, `ways` and `solutions` have one for each player, `features` holds `count`
/// encoded decisions, and `chances` a value for each action of each one.
#[no_mangle]
#[allow(clippy::too_many_arguments)]
pub unsafe extern "C" fn river_teach(
    river: *const Opened,
    me: u32,
    ways: *const u32,
    solutions: *const i32,
    seed: u64,
    count: u64,
    features: *mut u8,
    chances: *mut f32,
) -> i32 {
    let sides = std::array::from_fn(|player| side(*ways.add(player), *solutions.add(player)));
    let (me, count) = ((me as usize).min(1), count as usize);
    let features = std::slice::from_raw_parts_mut(features, count * FEATURE_COUNT);
    let chances = std::slice::from_raw_parts_mut(chances, count * ACTION_COUNT);
    let mut random = SplitMix64(seed);
    let river = &(*river).river;
    match river.lessons(sides, me, &mut random, features, chances) {
        Ok(()) => 0,
        Err(message) => fail(message, -1),
    }
}

/// How many values of each kind `river_changes` writes.
#[no_mangle]
pub extern "C" fn river_deeds() -> u32 {
    (DEEDS * DEEDS * GRADES) as u32
}

/// How many pairs of cards there are on a river.
#[no_mangle]
pub extern "C" fn river_pairs() -> u32 {
    PAIRS as u32
}

/// How many cells a table has: a tenth of the hands after another for each kind of decision.
#[no_mangle]
pub extern "C" fn river_table() -> u32 {
    CELLS as u32
}
