//! Independent Chip Model equities for single-table payouts.

/// Largest table supported by the preset.
pub const MAX_SEATS: usize = 6;

/// Malmuth–Harville equity of every seat.
///
/// Seats without chips are treated as eliminated *in the hand being valued*:
/// `alive_before` players started it, so a lone casualty takes that place's
/// prize. Simultaneous eliminations are ranked by the caller, because the rule
/// depends on starting stacks (see [`settled_equities`]).
pub fn equities(stacks: &[f64], payouts: &[f64], alive_before: usize) -> [f64; MAX_SEATS] {
    debug_assert!(stacks.len() <= MAX_SEATS);
    let mut output = [0.0; MAX_SEATS];
    let total: f64 = stacks.iter().sum();
    if total <= 0.0 {
        return output;
    }
    let consolation = alive_before
        .checked_sub(1)
        .and_then(|place| payouts.get(place))
        .copied()
        .unwrap_or(0.0);
    let first = payouts.first().copied().unwrap_or(0.0);
    for (seat, stack) in stacks.iter().enumerate() {
        output[seat] = if *stack > 0.0 {
            first * stack / total
        } else {
            0.0
        };
    }
    if payouts.len() == 2 {
        // P(second) = sum over winners j of P(j first) * P(i first | j gone).
        let second = payouts[1];
        for (winner, winner_stack) in stacks.iter().enumerate() {
            let rest = total - winner_stack;
            if *winner_stack <= 0.0 || rest <= 0.0 {
                continue;
            }
            let weight = second * winner_stack / total / rest;
            for (seat, stack) in stacks.iter().enumerate() {
                if seat != winner && *stack > 0.0 {
                    output[seat] += weight * stack;
                }
            }
        }
    } else if payouts.len() > 2 {
        output = [0.0; MAX_SEATS];
        let alive = stacks
            .iter()
            .enumerate()
            .filter(|(_, stack)| **stack > 0.0)
            .fold(0u32, |mask, (seat, _)| mask | 1 << seat);
        harville(stacks, payouts, alive, 0, 1.0, &mut output);
    }
    for (seat, stack) in stacks.iter().enumerate() {
        if *stack <= 0.0 && alive_before > 0 {
            output[seat] = consolation;
        }
    }
    output
}

/// What a hand is played for: the prize value of every seat before it, and how much of that a
/// big blind is for each one, which is what gains are measured in. `stacks` are those of its
/// beginning.
pub fn stakes(stacks: &[f64], payouts: &[f64], big_blind: f64) -> [[f64; MAX_SEATS]; 2] {
    let alive = stacks.iter().filter(|stack| **stack > 0.0).count();
    let before = equities(stacks, payouts, alive);
    // Nobody can lose the prize of whoever goes out next.
    let floor = alive.checked_sub(1).and_then(|place| payouts.get(place));
    let floor = floor.copied().unwrap_or(0.0);
    let mut unit = [1.0; MAX_SEATS];
    for (seat, stack) in stacks.iter().enumerate().filter(|(_, stack)| **stack > 0.0) {
        unit[seat] = (before[seat] - floor) / stack * big_blind;
    }
    [before, unit]
}

/// Same value as `equities(..)[seat]`, in linear time for two paid places.
pub fn seat_equity(stacks: &[f64], payouts: &[f64], alive_before: usize, seat: usize) -> f64 {
    if payouts.len() != 2 || stacks[seat] <= 0.0 {
        return equities(stacks, payouts, alive_before)[seat];
    }
    let total: f64 = stacks.iter().sum();
    let mut second = 0.0;
    for (other, stack) in stacks.iter().enumerate() {
        if other != seat && *stack > 0.0 {
            second += stack / (total - stack);
        }
    }
    stacks[seat] / total * (payouts[0] + payouts[1] * second)
}

fn harville(
    stacks: &[f64],
    payouts: &[f64],
    alive: u32,
    place: usize,
    probability: f64,
    output: &mut [f64; MAX_SEATS],
) {
    if place >= payouts.len() || alive == 0 {
        return;
    }
    let seats = (0..stacks.len()).filter(|seat| alive & (1 << seat) != 0);
    let total: f64 = seats.clone().map(|seat| stacks[seat]).sum();
    for seat in seats {
        let chance = probability * stacks[seat] / total;
        output[seat] += chance * payouts[place];
        harville(
            stacks,
            payouts,
            alive & !(1 << seat),
            place + 1,
            chance,
            output,
        );
    }
}

/// Equities once a hand has been settled, including the exact prizes of the
/// players it eliminated. The elimination order repeats the engine's rule: the
/// larger starting stack finishes ahead, then the seat further from the button.
pub fn settled_equities(
    starting: &[u64],
    settled: &[u64],
    button: usize,
    payouts: &[f64],
) -> [f64; MAX_SEATS] {
    let seats = starting.len();
    let mut stacks = [0.0; MAX_SEATS];
    for (target, value) in stacks.iter_mut().zip(settled) {
        *target = *value as f64;
    }
    let mut output = equities(&stacks[..seats], payouts, 0);
    let mut casualties: Vec<usize> = (0..seats)
        .filter(|seat| starting[*seat] > 0 && settled[*seat] == 0)
        .collect();
    if casualties.is_empty() {
        return output;
    }
    casualties.sort_unstable_by_key(|seat| (starting[*seat], (seat + seats - button - 1) % seats));
    let alive_before = starting.iter().filter(|stack| **stack > 0).count();
    for (order, seat) in casualties.into_iter().enumerate() {
        output[seat] = payouts
            .get(alive_before - order - 1)
            .copied()
            .unwrap_or(0.0);
    }
    output
}

#[cfg(test)]
mod tests {
    use super::*;

    const PAYOUTS: [f64; 2] = [390.0, 210.0];

    #[test]
    fn equal_stacks_share_the_pool() {
        for seat in equities(&[1_500.0; 6], &PAYOUTS, 6) {
            assert!((seat - 100.0).abs() < 1e-9);
        }
    }

    #[test]
    fn heads_up_equity_is_linear_in_chips() {
        let values = equities(&[6_000.0, 0.0, 3_000.0], &PAYOUTS, 2);
        assert!((values[0] - (210.0 + 180.0 * 2.0 / 3.0)).abs() < 1e-9);
        assert!((values[2] - (210.0 + 180.0 / 3.0)).abs() < 1e-9);
    }

    #[test]
    fn fast_path_matches_the_general_recursion() {
        let stacks = [120.0, 4_000.0, 900.0, 0.0, 2_480.0, 1_500.0];
        let fast = equities(&stacks, &PAYOUTS, 0);
        let general = equities(&stacks, &[390.0, 210.0, 0.0], 0);
        for (left, right) in fast.iter().zip(general) {
            assert!((left - right).abs() < 1e-9);
        }
        assert!((fast.iter().sum::<f64>() - 600.0).abs() < 1e-9);
        for (seat, value) in fast.iter().enumerate() {
            assert!((seat_equity(&stacks, &PAYOUTS, 0, seat) - value).abs() < 1e-9);
        }
        assert_eq!(seat_equity(&[9_000.0, 0.0], &PAYOUTS, 2, 0), 390.0);
        assert_eq!(seat_equity(&[9_000.0, 0.0], &PAYOUTS, 2, 1), 210.0);
    }

    #[test]
    fn busting_heads_up_still_pays_second_place() {
        let values = equities(&[9_000.0, 0.0], &PAYOUTS, 2);
        assert_eq!(&values[..2], &[390.0, 210.0]);
        let bubble = equities(&[5_000.0, 0.0, 4_000.0], &PAYOUTS, 3);
        assert_eq!(bubble[1], 0.0);
    }

    #[test]
    fn simultaneous_eliminations_rank_by_starting_stack_then_seat() {
        let by_stack = settled_equities(&[4_000, 2_000, 3_000], &[9_000, 0, 0], 0, &PAYOUTS);
        assert_eq!(&by_stack[..3], &[390.0, 0.0, 210.0]);
        // Equal stacks: the seat further clockwise from the button survives longer.
        let by_seat = settled_equities(&[3_000, 3_000, 3_000], &[9_000, 0, 0], 0, &PAYOUTS);
        assert_eq!(&by_seat[..3], &[390.0, 0.0, 210.0]);
    }
}
