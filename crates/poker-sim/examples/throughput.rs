//! Measures simulator speed with a random policy:
//! `cargo run --release -p poker-sim --example throughput -- <table> [tables] [steps] [threads]`

use poker_policy::features::{ACTION_COUNT, FEATURE_COUNT};
use poker_policy::strength::StrengthTable;
use poker_policy::styles::SplitMix64;
use poker_sim::sim::{Lineup, Options, Simulator};
use std::path::Path;
use std::sync::Arc;
use std::time::Instant;

fn main() {
    let arguments: Vec<String> = std::env::args().skip(1).collect();
    let number = |index: usize, default: usize| {
        arguments
            .get(index)
            .map_or(default, |value| value.parse().expect("a whole number"))
    };
    let path = arguments.first().expect("path of the strength table");
    let (tables, steps, threads) = (number(1, 4_096), number(2, 200), number(3, 4));
    let table = Arc::new(StrengthTable::load_or_build(Path::new(path), threads).expect("table"));
    let lineup = Lineup {
        weight: 1.0,
        codes: [0; 6],
        cash: false,
        ante: 0.0,
    };
    let mut simulator = Simulator::new(table, tables, threads, 7, vec![lineup], Options::default())
        .expect("simulator");
    let mut random = SplitMix64(1);
    let mut actions = vec![0u8; tables];
    let log_probabilities = vec![0.0f32; tables];
    // Calling most of the time spreads decisions over every street.
    let weights = [1.0, 5.0, 0.5, 0.3, 0.3, 0.2, 0.1, 0.05, 0.05, 0.1];
    let mut busy = 0.0;
    let mut streets = [0u64; 4];
    for _ in 0..steps {
        for (slot, action) in actions.iter_mut().enumerate() {
            let row = &simulator.features[slot * FEATURE_COUNT..(slot + 1) * FEATURE_COUNT];
            for (street, count) in streets.iter_mut().enumerate() {
                *count += u64::from(row[street] != 0);
            }
            let legal = &row[FEATURE_COUNT - ACTION_COUNT..];
            let total: f32 = (0..ACTION_COUNT)
                .filter(|index| legal[*index] != 0)
                .map(|index| weights[index])
                .sum();
            let mut ticket = random.unit() * total;
            *action = (0..ACTION_COUNT)
                .filter(|index| legal[*index] != 0)
                .find(|index| {
                    ticket -= weights[*index];
                    ticket < 0.0
                })
                .unwrap_or(1) as u8;
        }
        let started = Instant::now();
        simulator.step(&actions, &log_probabilities);
        busy += started.elapsed().as_secs_f64();
        simulator.clear_batches();
    }
    let decisions = (tables * steps) as f64;
    println!(
        "{:.0} decisions/s on {threads} threads ({:.2} us of one thread each); streets {:?}; illegal {}",
        decisions / busy,
        busy * threads as f64 / decisions * 1e6,
        streets.map(|count| (count as f64 / decisions * 100.0).round() / 100.0),
        simulator.illegal_actions
    );
}
