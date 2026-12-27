//! The part of the C ABI about the turns that a simulator sets aside: see [`poker_river::Turn`].

use crate::ffi::{fail, list};
use crate::sim::{SeatCode, Simulator};
use poker_policy::features::{ACTION_COUNT, FEATURE_COUNT};
use poker_policy::reads::strong_in_front;
use poker_policy::styles::SplitMix64;
use poker_river::{Does, Person, Sizes, Solution, Turn, TurnPlan};
use std::ffi::{c_char, CStr};

/// A turn that is being worked out, and whose play each of the two has.
pub struct Opened {
    turn: Turn,
    codes: [SeatCode; 2],
    /// How the two play it, each time that it was worked out.
    solutions: Vec<[Solution; 2]>,
}

fn actions(bits: u32) -> [bool; ACTION_COUNT] {
    std::array::from_fn(|action| bits >> action & 1 == 1)
}

/// All that may happen in one of the turns set aside, for networks that play in so many ways.
/// The `sizes` of each of the two to bet, to raise and to bet on the rivers have a bit for each
/// action, and `all_in` says for how many pots each one goes all in: see [`Sizes`]. `people` are
/// the names of those that may be copied, one in each line, and they are copied roughly: see
/// [`Person`]. It is null on failure. Several threads may call it at once.
///
/// # Safety
/// `simulator` is live and is not used otherwise meanwhile, `sizes` holds six values and
/// `all_in`, two, and `people` is a text.
#[no_mangle]
pub unsafe extern "C" fn turn_open(
    simulator: *const Simulator,
    index: u64,
    sizes: *const u32,
    all_in: *const f64,
    ways: u32,
    people: *const c_char,
) -> *mut Opened {
    let simulator = &*simulator;
    let Some(kept) = simulator.turns().nth(index as usize) else {
        return fail("there are not so many turns", std::ptr::null_mut());
    };
    let sizes = [0, 1].map(|player| {
        let [bets, raises, rivers] = [0, 1, 2].map(|kind| actions(*sizes.add(3 * player + kind)));
        Sizes {
            bets,
            raises,
            rivers,
            all_in: *all_in.add(player),
        }
    });
    let names = CStr::from_ptr(people).to_string_lossy();
    let people = names.lines().map(|name| {
        let person = Person::named(name).ok_or_else(|| format!("nobody is called {name}"))?;
        Ok(Person::Roughly(Box::new(person)))
    });
    let people = match people.collect::<Result<Vec<_>, String>>() {
        Ok(people) => people,
        Err(message) => return fail(message, std::ptr::null_mut()),
    };
    let table = simulator.strength_table();
    let turn = Turn::new(kept.spot.clone(), &[], sizes, ways as usize, |board| {
        table.every_strength(board)
    });
    match turn {
        Ok(turn) => Box::into_raw(Box::new(Opened {
            turn: turn.knowing(people),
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

/// How likely one of the two is to be a strong player by what the other one has seen of it: see
/// [`strong_in_front`]. With `real`, it is compared with the real people too.
///
/// # Safety
/// `turn` is live.
#[no_mangle]
pub unsafe extern "C" fn turn_strong(turn: *const Opened, player: u32, real: u8) -> f64 {
    let spot = (*turn).turn.spot();
    let seat = spot.seats[(player as usize).min(1)];
    strong_in_front(&spot.memory.seen(seat), list(real))
}

/// How many decisions there are on a river of one of the two, with each hand: see
/// [`Turn::ask_river`].
///
/// # Safety
/// `turn` is live, and nobody else uses it.
#[no_mangle]
pub unsafe extern "C" fn turn_ask_river(turn: *mut Opened, river: u32, player: u32) -> u64 {
    let (river, player) = ((river as usize).min(47), (player as usize).min(1));
    (*turn).turn.ask_river(river, player) as u64
}

/// # Safety
/// `turn` is live and `features` has room for the `count` decisions that `turn_ask_river` said.
#[no_mangle]
pub unsafe extern "C" fn turn_write_river(turn: *const Opened, count: u64, features: *mut u8) {
    let features = std::slice::from_raw_parts_mut(features, count as usize * FEATURE_COUNT);
    (*turn).turn.write_river(features);
}

/// Takes the probabilities of the ten actions in those decisions.
///
/// # Safety
/// `turn` is live, nobody else uses it, and `answers` holds `count` values.
#[no_mangle]
pub unsafe extern "C" fn turn_put_river(turn: *mut Opened, answers: *const f32, count: u64) -> i32 {
    let answers = std::slice::from_raw_parts(answers, count as usize);
    match (*turn).turn.put_river(answers) {
        Ok(()) => 0,
        Err(message) => fail(message, -1),
    }
}

/// Works out how one of the two should play the turn and answers with the number of that
/// solution, or a negative one on failure. `mixture` has a share for each of the first ways to
/// play and `people`, for each of those that may be copied: see [`Turn::meeting`].
///
/// # Safety
/// `turn` is live, nobody else uses it, and `mixture` and `people` hold so many values.
#[no_mangle]
#[allow(clippy::too_many_arguments)]
pub unsafe extern "C" fn turn_solve(
    turn: *mut Opened,
    me: u32,
    mixture: *const f64,
    ways: u32,
    people: *const f64,
    copied: u32,
    rounds: u32,
    rivers: u32,
    near: f64,
    threads: u32,
) -> i32 {
    let opened = &mut *turn;
    let me = (me as usize).min(1);
    let mixture = std::slice::from_raw_parts(mixture, ways as usize);
    let people = std::slice::from_raw_parts(people, copied as usize);
    let plan = TurnPlan {
        rounds: rounds as usize,
        rivers: rivers as usize,
        near,
        threads: threads as usize,
    };
    let turn = &opened.turn;
    let solved = turn
        .meeting(me, mixture, people)
        .and_then(|meeting| turn.solve_from(&meeting, me, &plan, &[], || true));
    match solved {
        Ok(solutions) => {
            opened.solutions.extend(solutions);
            opened.solutions.len() as i32 - 1
        }
        Err(message) => fail(message, -1),
    }
}

/// What each of the two gets when the other one of `me` really plays in one of the ways, also on
/// the rivers, which have been asked: see [`Turn::against`]. The two that are expected play the
/// turn as the first way to play (-1) or as a solution (its number).
///
/// # Safety
/// `turn` is live, `mixture` and `people` hold so many values and `output`, two.
#[no_mangle]
#[allow(clippy::too_many_arguments)]
pub unsafe extern "C" fn turn_against(
    turn: *const Opened,
    me: u32,
    mixture: *const f64,
    ways: u32,
    people: *const f64,
    copied: u32,
    solution: i32,
    way: u32,
    rounds: u32,
    rivers: u32,
    threads: u32,
    output: *mut f64,
) -> i32 {
    let opened = &*turn;
    let me = (me as usize).min(1);
    let mixture = std::slice::from_raw_parts(mixture, ways as usize);
    let people = std::slice::from_raw_parts(people, copied as usize);
    let plan = TurnPlan {
        rounds: rounds as usize,
        rivers: rivers as usize,
        near: 0.0,
        threads: threads as usize,
    };
    let plays = match opened.solutions.get(solution as usize) {
        Some([one, other]) => [Does::Solved(one), Does::Solved(other)],
        None if solution < 0 => [Does::Network(0); 2],
        None => return fail("there is no such solution", -1),
    };
    let turn = &opened.turn;
    let found = turn
        .meeting(me, mixture, people)
        .and_then(|meeting| turn.against(&meeting, me, plays, way as usize, &plan));
    match found {
        Ok(worth) => {
            std::slice::from_raw_parts_mut(output, 2).copy_from_slice(&worth);
            0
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
                Some(solutions) => Does::Solved(&solutions[player]),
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

/// Works out a turn and draws decisions of `me` in it: see [`Turn::lessons`]. `shares` says how
/// often `me` and the other one have the hands of the first way to play: the rest of the time
/// they have any two cards.
///
/// # Safety
/// `turn` is live, `shares` holds two values, and `features` and `chances` have room for `count`
/// decisions and for what is done in them.
#[no_mangle]
#[allow(clippy::too_many_arguments)]
pub unsafe extern "C" fn turn_teach(
    turn: *const Opened,
    me: u32,
    shares: *const f64,
    rounds: u32,
    rivers: u32,
    threads: u32,
    seed: u64,
    count: u64,
    features: *mut u8,
    chances: *mut f32,
) -> i32 {
    let (turn, me, count) = (&(*turn).turn, (me as usize).min(1), count as usize);
    let plan = TurnPlan {
        rounds: rounds as usize,
        rivers: rivers as usize,
        near: 0.0,
        threads: threads as usize,
    };
    let (own, others) = (*shares, *shares.add(1));
    let features = std::slice::from_raw_parts_mut(features, count * FEATURE_COUNT);
    let chances = std::slice::from_raw_parts_mut(chances, count * ACTION_COUNT);
    let taught = (|| {
        let mut ranges = turn.expected(me, &[others])?;
        let [one, other] = turn.expected(1 - me, &[own])?;
        ranges[me] = if me == 0 { one } else { other };
        let solutions = turn.solve(&ranges, me, &plan, || true)?;
        let solutions = solutions.expect("nobody stops it");
        let mut random = SplitMix64(seed);
        turn.lessons(&ranges, me, &solutions, &mut random, features, chances)
    })();
    match taught {
        Ok(()) => 0,
        Err(message) => fail(message, -1),
    }
}
