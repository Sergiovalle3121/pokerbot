//! Whether somebody seems a strong player.
//!
//! A network remembers eight numbers of each opponent: how many hands it enters, how often it
//! folds to a bet... Some strong networks and some people have done each of those things so
//! many times. From that comes how likely it is that somebody plays like the first ones. Who
//! they are, and where their numbers come from, is in
//! `training/pokerlab_training/selfplay/reads.py`, and a test of that folder compares what
//! both say.

use crate::memory::READ_LEN;

/// How often each of them does what it can. Of all the hands, before the flop: it does not
/// enter, it calls and it raises. To a raise there: it folds, it calls and it raises again.
/// After the flop: it bets, and it folds to a bet. And of all the hands, those in which it goes
/// all in.
type Often = [f64; 9];

const STRONG: [Often; 5] = [
    // promedio, rival-autojuego-largo, rival-promedio, rival-1 and rival-promedio-v2.
    [
        0.665, 0.149, 0.186, 0.662, 0.230, 0.108, 0.285, 0.534, 0.046,
    ],
    [
        0.552, 0.270, 0.178, 0.538, 0.339, 0.123, 0.365, 0.276, 0.115,
    ],
    [
        0.627, 0.136, 0.237, 0.645, 0.247, 0.108, 0.331, 0.326, 0.050,
    ],
    [
        0.616, 0.147, 0.236, 0.702, 0.175, 0.124, 0.304, 0.444, 0.057,
    ],
    [
        0.648, 0.096, 0.256, 0.642, 0.200, 0.158, 0.321, 0.296, 0.029,
    ],
];
const OTHERS: [Often; 5] = [
    // normal, se rinde, solo paga, farolero and loca.
    [
        0.505, 0.245, 0.250, 0.583, 0.354, 0.064, 0.320, 0.405, 0.027,
    ],
    [
        0.542, 0.229, 0.229, 0.582, 0.351, 0.067, 0.287, 0.551, 0.029,
    ],
    [
        0.685, 0.292, 0.023, 0.664, 0.328, 0.008, 0.336, 0.404, 0.020,
    ],
    [
        0.525, 0.249, 0.226, 0.566, 0.384, 0.050, 0.292, 0.470, 0.035,
    ],
    [
        0.453, 0.064, 0.483, 0.573, 0.176, 0.251, 0.507, 0.232, 0.046,
    ],
];
/// Nothing is done less often than this: somebody who never did it may do it once.
const SURE: f64 = 0.02;
/// How likely it is to be a strong player before it has been seen.
pub const STRONG_AT_FIRST: f64 = 0.30;
/// Whoever acts on it is never so sure that somebody is one thing or the other.
pub const LEAST: f64 = 0.15;
pub const MOST: f64 = 0.95;

/// How many times somebody has done each of those things, and how many it could. How often it
/// had a raise or a bet to answer, or spoke after the flop, is not remembered: it is what is
/// usual in so many hands.
fn counts(read: &[u8; READ_LEN]) -> [[f64; 2]; 9] {
    let seen = read.map(|byte| f64::from(byte) / 255.0);
    let known = seen[7].min(254.0 / 255.0);
    let hands = (15.0 * known / (1.0 - known)).round_ties_even();
    // What is remembered begins with six times that are the usual ones.
    let times = |place: usize, usual: f64, most: f64| {
        let found = (most + 6.0) * seen[place] - 6.0 * usual;
        found.max(0.0).min(most)
    };
    let (raises, later, bets) = (0.37 * hands, 0.95 * hands, 0.35 * hands);
    let (enters, jams) = (times(0, 0.30, hands), times(6, 0.08, hands));
    let opens = enters.min(times(1, 0.20, hands));
    let (folds, again) = (times(3, 0.60, raises), times(2, 0.15, raises));
    let fits = (raises / (folds + again).max(1e-9)).min(1.0);
    let (folds, again) = (folds * fits, again * fits);
    let (leads, gives_up) = (times(4, 0.35, later), times(5, 0.45, bets));
    [
        [hands - enters, hands],
        [enters - opens, hands],
        [opens, hands],
        [folds, raises],
        [raises - folds - again, raises],
        [again, raises],
        [leads, later],
        [gives_up, bets],
        [jams, hands],
    ]
}

/// How likely somebody is to be a strong player, from what a network sees of it.
pub fn strong(read: &[u8; READ_LEN]) -> f64 {
    let done = counts(read);
    let log = |often: f64| libm::log(often.max(SURE));
    let alike = |of: &Often| -> f64 {
        let each = done
            .iter()
            .zip(of)
            .map(|([did, _], often)| did * log(*often));
        // Three ways to end are told apart in the first six numbers. The others happen or not.
        let rest = done.iter().zip(of).skip(6);
        let rest = rest.map(|([did, could], often)| (could - did) * log(1.0 - often));
        each.sum::<f64>() + rest.sum::<f64>()
    };
    let [ours, theirs] = [STRONG, OTHERS].map(|those| those.map(|of| alike(&of)));
    let best = ours
        .iter()
        .chain(&theirs)
        .fold(f64::NEG_INFINITY, |a, b| a.max(*b));
    let whole = |those: [f64; 5]| those.map(|one| libm::exp(one - best)).iter().sum::<f64>();
    let ours = STRONG_AT_FIRST * whole(ours);
    ours / (ours + (1.0 - STRONG_AT_FIRST) * whole(theirs))
}

/// The same for whoever is going to act on it.
pub fn strong_in_front(read: &[u8; READ_LEN]) -> f64 {
    strong(read).clamp(LEAST, MOST)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::memory::TableMemory;

    #[test]
    fn somebody_new_is_what_it_is_at_first() {
        let read = TableMemory::new().seen(3);
        assert!((strong(&read) - STRONG_AT_FIRST).abs() < 0.001);
        assert_eq!(read[7], 0);
    }

    #[test]
    fn each_one_is_taken_for_what_it_is() {
        // As if each of them had done exactly that in so many hands.
        let read = |of: &Often, hands: f64| -> [u8; READ_LEN] {
            let rate =
                |often: f64, tries: f64, usual: f64| (often * tries + 6.0 * usual) / (tries + 6.0);
            let numbers = [
                rate(1.0 - of[0], hands, 0.30),
                rate(of[2], hands, 0.20),
                rate(of[5], 0.37 * hands, 0.15),
                rate(of[3], 0.37 * hands, 0.60),
                rate(of[6], 0.95 * hands, 0.35),
                rate(of[7], 0.35 * hands, 0.45),
                rate(of[8], hands, 0.08),
                hands / (hands + 15.0),
            ];
            numbers.map(|share| (share * 255.0 + 0.5) as u8)
        };
        for (those, is_strong) in [(STRONG, true), (OTHERS, false)] {
            for of in those {
                let sure: Vec<f64> = [10.0, 60.0, 300.0]
                    .map(|hands| strong(&read(&of, hands)))
                    .to_vec();
                assert_eq!(sure[2] > 0.9, is_strong, "{of:?}: {sure:?}");
                assert_eq!(sure[2] < 0.1, !is_strong, "{of:?}: {sure:?}");
                let front = strong_in_front(&read(&of, 300.0));
                assert_eq!(front, if is_strong { front.min(MOST) } else { LEAST });
            }
        }
    }
}
