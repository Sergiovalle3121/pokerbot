//! Whether somebody seems a strong player.
//!
//! A network remembers eight numbers of each opponent: how many hands it enters, how often it
//! folds to a bet... Some strong networks and some people have done each of those things so
//! many times. From that comes how likely it is that somebody plays like the first ones. Who
//! they are, and where their numbers come from, is in
//! `training/pokerlab_training/selfplay/reads.py`, and a test of that folder compares what
//! both say.
//!
//! Those people are invented, and many real ones fold and wait more than any of them, as the
//! networks do. [`List::Real`] has real ones too: see `docs/encargo-lectura-con-gente-real.md`.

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
/// Four kinds of people of the real hands of `docs/manos-reales`, and how many of each hundred of
/// those who are not strong are one of them. The rest are the invented ones, all as many.
const REAL: [(f64, Often); 4] = [
    (
        0.125,
        [
            0.809, 0.136, 0.055, 0.812, 0.167, 0.021, 0.231, 0.573, 0.009,
        ],
    ),
    (
        0.090,
        [
            0.818, 0.048, 0.134, 0.843, 0.110, 0.047, 0.268, 0.597, 0.007,
        ],
    ),
    (
        0.511,
        [
            0.562, 0.336, 0.102, 0.567, 0.393, 0.040, 0.278, 0.477, 0.025,
        ],
    ),
    (
        0.174,
        [
            0.624, 0.140, 0.236, 0.646, 0.271, 0.083, 0.332, 0.483, 0.028,
        ],
    ),
];
const EACH_INVENTED: f64 = 0.020;
/// Those of one kind are alike, but not the same: with [`List::Real`] what one of them does is as
/// if it had been seen so many times, and not for sure.
const TIMES_SEEN: f64 = 30.0;

/// Nothing is done less often than this: somebody who never did it may do it once.
const SURE: f64 = 0.02;
/// How likely it is to be a strong player before it has been seen.
pub const STRONG_AT_FIRST: f64 = 0.30;
/// Whoever acts on it is never so sure that somebody is one thing or the other.
pub const LEAST: f64 = 0.15;
pub const MOST: f64 = 0.95;

/// With whom somebody is compared, and how.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub enum List {
    /// The strong networks and the invented people, as if all of one kind were the same.
    #[default]
    Invented,
    /// The real people as well, and nobody is exactly like the others of its kind.
    Real,
}

impl List {
    /// How the plan of a bot names the second one.
    pub const REAL: &'static str = "real.v1";

    pub fn named(name: &str) -> Option<Self> {
        (name == Self::REAL).then_some(Self::Real)
    }
}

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
pub fn strong(read: &[u8; READ_LEN], list: List) -> f64 {
    match list {
        List::Invented => against_the_invented(read),
        List::Real => against_the_real(read),
    }
}

fn against_the_invented(read: &[u8; READ_LEN]) -> f64 {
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

fn against_the_real(read: &[u8; READ_LEN]) -> f64 {
    let done = counts(read);
    // Of three ways to end, how many times each. The others happen or not.
    let often = |place: usize| done[place][0];
    let or_not = |place: usize| [often(place), done[place][1] - often(place)];
    // As for somebody who does each thing with its own chance, which is near that of its kind.
    let of_some = |ways: &[(f64, f64)]| -> f64 {
        let before = ways
            .iter()
            .map(|(share, _)| TIMES_SEEN * share.max(SURE))
            .sum::<f64>();
        let seen: f64 = ways.iter().map(|(_, times)| times).sum();
        let each = ways.iter().map(|(share, times)| {
            let before = TIMES_SEEN * share.max(SURE);
            libm::lgamma(before + times) - libm::lgamma(before)
        });
        libm::lgamma(before) - libm::lgamma(before + seen) + each.sum::<f64>()
    };
    let alike = |of: &Often| -> f64 {
        let three = [0, 3].map(|from| [0, 1, 2].map(|way| (of[from + way], often(from + way))));
        let two = [6, 7, 8].map(|place| {
            let [did, did_not] = or_not(place);
            [(of[place], did), (1.0 - of[place], did_not)]
        });
        let three = three.iter().map(|ways| of_some(ways));
        three.sum::<f64>() + two.iter().map(|ways| of_some(ways)).sum::<f64>()
    };
    let share = 1.0 / STRONG.len() as f64;
    let ours = STRONG.map(|of| (share, alike(&of)));
    let invented = OTHERS.iter().map(|of| (EACH_INVENTED, alike(of)));
    let theirs: Vec<(f64, f64)> = (REAL.iter().map(|(share, of)| (*share, alike(of))))
        .chain(invented)
        .collect();
    let all = ours.iter().chain(&theirs);
    let best = all.fold(f64::NEG_INFINITY, |best, (_, one)| best.max(*one));
    let whole = |those: &[(f64, f64)]| -> f64 {
        let each = those.iter();
        each.map(|(share, one)| share * libm::exp(one - best)).sum()
    };
    let ours = STRONG_AT_FIRST * whole(&ours);
    ours / (ours + (1.0 - STRONG_AT_FIRST) * whole(&theirs))
}

/// The same for whoever is going to act on it.
pub fn strong_in_front(read: &[u8; READ_LEN], list: List) -> f64 {
    strong(read, list).clamp(LEAST, MOST)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::memory::TableMemory;

    #[test]
    fn somebody_new_is_what_it_is_at_first() {
        let read = TableMemory::new().seen(3);
        for list in [List::Invented, List::Real] {
            assert!((strong(&read, list) - STRONG_AT_FIRST).abs() < 0.001);
        }
        assert_eq!(read[7], 0);
    }

    /// The table of `docs/encargo-lectura-con-gente-real.md`, which two other programs made.
    #[test]
    fn real_people_do_not_seem_strong() {
        let known: [([u8; READ_LEN], f64, f64); 14] = [
            ([77, 51, 38, 153, 89, 115, 20, 0], 0.3000, 0.3000),
            ([61, 35, 23, 168, 87, 118, 8, 102], 0.4151, 0.2589),
            ([53, 20, 8, 199, 59, 159, 2, 204], 0.7628, 0.0101),
            ([45, 35, 29, 179, 45, 120, 8, 102], 0.7249, 0.1800),
            ([46, 32, 14, 187, 71, 174, 2, 204], 0.9971, 0.0422),
            ([124, 19, 19, 119, 100, 150, 8, 102], 0.0137, 0.0097),
            ([84, 20, 17, 164, 53, 152, 6, 204], 0.0550, 0.0414),
            ([61, 35, 19, 98, 129, 132, 8, 102], 0.1522, 0.1465),
            ([65, 43, 48, 143, 51, 146, 10, 204], 0.9952, 0.7291),
            ([81, 59, 49, 163, 67, 133, 37, 159], 0.9816, 0.8336),
            ([104, 36, 43, 128, 61, 63, 33, 204], 0.9998, 0.9646),
            ([94, 59, 37, 179, 97, 69, 2, 232], 1.0000, 0.9207),
            ([137, 129, 46, 169, 151, 148, 8, 185], 0.0000, 0.0738),
            ([93, 7, 10, 176, 83, 139, 14, 185], 0.0000, 0.0043),
        ];
        for (read, invented, real) in known {
            for (list, expected) in [(List::Invented, invented), (List::Real, real)] {
                let found = strong(&read, list);
                assert!(
                    (found - expected).abs() < 6e-5,
                    "{list:?} {read:?}: {found} and not {expected}"
                );
            }
        }
        assert_eq!(List::named("real.v1"), Some(List::Real));
        assert_eq!(List::named("real.v2"), None);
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
                    .map(|hands| strong(&read(&of, hands), List::Invented))
                    .to_vec();
                assert_eq!(sure[2] > 0.9, is_strong, "{of:?}: {sure:?}");
                assert_eq!(sure[2] < 0.1, !is_strong, "{of:?}: {sure:?}");
                let front = strong_in_front(&read(&of, 300.0), List::Invented);
                assert_eq!(front, if is_strong { front.min(MOST) } else { LEAST });
            }
        }
    }
}
