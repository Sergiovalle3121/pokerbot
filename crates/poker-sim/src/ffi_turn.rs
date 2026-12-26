//! The part of the C ABI about the turns that a simulator sets aside: see [`poker_river::Turn`].

use crate::ffi::fail;
use crate::sim::{SeatCode, Simulator};
use poker_policy::features::{ACTION_COUNT, FEATURE_COUNT};
use poker_river::{Does, Sizes, Solution, Turn, TurnPlan};

/// A turn that is being worked out, and whose play each of the two has.
pub struct Opened {
    turn: Turn,
    codes: [SeatCode; 2],
    solutions: Vec<Solution>,
}

fn actions(bits: u32) -> [bool; ACTION_COUNT] {
    std::array::from_fn(|action| bits >> action & 1 == 1)
}

/// All that may happen in one of the turns set aside, for networks that play in so many ways.
/// The sizes to bet, to raise and to bet on the rivers have a bit for each action: see
/// [`Sizes`]. It is null on failure. Several threads may call it at once.
///
/// # Safety
/// `simulator` is live and is not used otherwise meanwhile.
#[no_mangle]
pub unsafe extern "C" fn turn_open(
    simulator: *const Simulator,
    index: u64,
    bets: u32,
    raises: u32,
    rivers: u32,
    all_in: f64,
    ways: u32,
) -> *mut Opened {
    let simulator = &*simulator;
    let Some(kept) = simulator.turns().nth(index as usize) else {
        return fail("there are not so many turns", std::ptr::null_mut());
    };
    let sizes = Sizes {
        bets: actions(bets),
        raises: actions(raises),
        rivers: actions(rivers),
        all_in,
    };
    let table = simulator.strength_table();
    let turn = Turn::new(kept.spot.clone(), &[], sizes, ways as usize, |board| {
        table.every_strength(board)
    });
    match turn {
        Ok(turn) => Box::into_raw(Box::new(Opened {
            turn,
            codes: kept.codes,
            solutions: Vec::new(),
        })),
        Err(message) => fail(message, std::ptr::null_mut()),
    }
}

/// # Safety
/// `turn` came from [`turn_open`] and is not used afterwards.
#[no_mangle]
pub unsafe extern "C" fn turn_close(turn: *mut Opened) {
    if !turn.is_null() {
        drop(Box::from_raw(turn));
    }
}

/// Writes what [`Turn::size`] says.
///
/// # Safety
/// `turn` is live and `output` holds three values.
#[no_mangle]
pub unsafe extern "C" fn turn_size(turn: *const Opened, output: *mut u64) {
    let size = (*turn).turn.size().map(|count| count as u64);
    std::slice::from_raw_parts_mut(output, 3).copy_from_slice(&size);
}

/// How many decisions the networks have to answer now: see [`Turn::ask`]. `players` has a bit
/// for each of the two that is asked for what it does on the turn.
///
/// # Safety
/// `turn` is live, and nobody else uses it.
#[no_mangle]
pub unsafe extern "C" fn turn_ask(turn: *mut Opened, least: f64, players: u32) -> u64 {
    let players = [0, 1].map(|player| players >> player & 1 == 1);
    (*turn).turn.ask(least, players) as u64
}

/// # Safety
/// `turn` is live and the arrays hold one encoded decision and one code for each of the
/// `count` that `turn_ask` said.
#[no_mangle]
pub unsafe extern "C" fn turn_write(
    turn: *const Opened,
    count: u64,
    features: *mut u8,
    codes: *mut i8,
) {
    let mut players = vec![0; count as usize];
    let features = std::slice::from_raw_parts_mut(features, players.len() * FEATURE_COUNT);
    (*turn).turn.write_wanted(features, &mut players);
    let codes = std::slice::from_raw_parts_mut(codes, players.len());
    for (code, player) in codes.iter_mut().zip(players) {
        *code = (*turn).codes[player];
    }
}

/// Takes the probabilities of the ten actions in those decisions, way after way.
///
/// # Safety
/// `turn` is live, nobody else uses it, and `answers` holds `count` values.
#[no_mangle]
pub unsafe extern "C" fn turn_put(turn: *mut Opened, answers: *const f32, count: u64) -> i32 {
    let answers = std::slice::from_raw_parts(answers, count as usize);
    match (*turn).turn.put(answers) {
        Ok(()) => 0,
        Err(message) => fail(message, -1),
    }
}

/// Works out how one of the two should play the turn and answers with the number of that
/// solution, or a negative one on failure. `mixture` has a share for each of the first ways to
/// play: see [`Turn::expected`].
///
/// # Safety
/// `turn` is live, nobody else uses it, and `mixture` holds `ways` values.
#[no_mangle]
#[allow(clippy::too_many_arguments)]
pub unsafe extern "C" fn turn_solve(
    turn: *mut Opened,
    me: u32,
    mixture: *const f64,
    ways: u32,
    rounds: u32,
    rivers: u32,
    near: f64,
    threads: u32,
) -> i32 {
    let opened = &mut *turn;
    let me = (me as usize).min(1);
    let mixture = std::slice::from_raw_parts(mixture, ways as usize);
    let plan = TurnPlan {
        rounds: rounds as usize,
        rivers: rivers as usize,
        near,
        threads: threads as usize,
    };
    let turn = &opened.turn;
    let solved = turn
        .expected(me, mixture)
        .and_then(|ranges| turn.solve(&ranges, me, &plan, || true));
    match solved {
        Ok(solutions) => {
            let own = solutions.expect("nobody stops it").into_iter().nth(me);
            opened.solutions.extend(own);
            opened.solutions.len() as i32 - 1
        }
        Err(message) => fail(message, -1),
    }
}

/// What each of the two gets when it has the hands of a way to play and plays the turn as that
/// network (-1), as a solution (its number) or as well as it can (-2), and both learn the
/// rivers. First what they get when they do that, and then when each of them does the best there
/// is against it: see [`Turn::judge`].
///
/// # Safety
/// `turn` is live, `ways` and `plays` hold two values and `output` four.
#[no_mangle]
pub unsafe extern "C" fn turn_judge(
    turn: *const Opened,
    ways: *const u32,
    plays: *const i32,
    rounds: u32,
    rivers: u32,
    threads: u32,
    output: *mut f64,
) -> i32 {
    let opened = &*turn;
    let ways = [0, 1].map(|player| *ways.add(player) as usize);
    let plan = TurnPlan {
        rounds: rounds as usize,
        rivers: rivers as usize,
        near: 0.0,
        threads: threads as usize,
    };
    let mut does = [Does::Learns; 2];
    for (player, does) in does.iter_mut().enumerate() {
        *does = match *plays.add(player) {
            -1 => Does::Network(ways[player]),
            solution if solution >= 0 => match opened.solutions.get(solution as usize) {
                Some(solution) => Does::Solved(solution),
                None => return fail("there is no such solution", -1),
            },
            _ => Does::Learns,
        };
    }
    let ranges = [0, 1].map(|player| {
        let [one, other] = opened.turn.ranges(ways[player]);
        if player == 0 {
            one
        } else {
            other
        }
    });
    match opened.turn.judge(&ranges, does, &plan) {
        Ok(judged) => {
            let output = std::slice::from_raw_parts_mut(output, 4);
            output[..2].copy_from_slice(&judged.worth);
            output[2..].copy_from_slice(&judged.best);
            0
        }
        Err(message) => fail(message, -1),
    }
}
