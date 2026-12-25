//! Exact hand-strength features.
//!
//! For a hole-card pair on a given board the features summarise every possible
//! runout against every possible opposing holding.  Nothing is sampled, so the
//! desktop server (which enumerates one hand on demand) and the trainer (which
//! reads a precomputed table) obtain bit-identical numbers.
//!
//! | index | meaning                                                        |
//! |-------|----------------------------------------------------------------|
//! | 0     | expected showdown share against a uniformly random hand        |
//! | 1     | share against a random hand if no more cards were dealt        |
//! | 2     | root mean square of the river share (rewards draws)            |
//! | 3     | probability of holding a top-10 % hand on the river            |
//! | 4..12 | expected share against each of the eight [`CLUSTERS`]          |

use crate::eval::{card_mask, evaluate, evaluate_without_flush, CardMask};
use crate::preflop_table::PREFLOP_STRENGTH;
use poker_engine::Card;
use std::collections::HashMap;
use std::fs;
use std::io::{self, Read, Write};
use std::path::Path;
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::OnceLock;

pub const STRENGTH_LEN: usize = 12;
pub const CLUSTER_COUNT: usize = 8;
pub const COMBO_COUNT: usize = 1_326;
pub const PREFLOP_CLASS_COUNT: usize = 169;
/// Quantised features; divide by 255 to recover the share.
pub type Strength = [u8; STRENGTH_LEN];

/// Opponent holding groups, strongest first.  They act as a basis: a tight
/// range is mostly the first entries, a random one is close to uniform.
pub const CLUSTERS: [&str; CLUSTER_COUNT] = [
    "premium pairs and AK/AQs",
    "strong pairs and broadways",
    "small pairs",
    "weaker aces",
    "remaining broadways",
    "suited connectors and gappers",
    "kings, queens and jacks with a low card",
    "everything else",
];

/// Share of opposing hands to beat before a river hand counts as "nutted".
const NUT_SHARE_TIMES_TWO: u32 = 1_782; // 0.90 * 2 * 990

/// Index of an unordered card pair.
#[inline(always)]
pub const fn combo_index(first: u8, second: u8) -> usize {
    let (low, high) = if first < second {
        (first as usize, second as usize)
    } else {
        (second as usize, first as usize)
    };
    high * (high - 1) / 2 + low
}

/// Index of a starting hand up to suit isomorphism: pairs on the diagonal,
/// suited hands above it and offsuit hands below it.
#[inline]
pub const fn preflop_class(first: u8, second: u8) -> usize {
    let (first_rank, second_rank) = ((first % 13) as usize, (second % 13) as usize);
    let (high, low) = if first_rank > second_rank {
        (first_rank, second_rank)
    } else {
        (second_rank, first_rank)
    };
    if first / 13 == second / 13 {
        high * 13 + low
    } else {
        low * 13 + high
    }
}

/// Exact features of a starting-hand class.
pub fn preflop_strength(class: usize) -> Strength {
    PREFLOP_STRENGTH[class]
}

/// Opponent group of a starting hand.
pub fn cluster_of(first: u8, second: u8) -> usize {
    let (first_rank, second_rank) = (first % 13, second % 13);
    let high = first_rank.max(second_rank);
    let low = first_rank.min(second_rank);
    let suited = first / 13 == second / 13;
    const FIVE: u8 = 3;
    const SEVEN: u8 = 5;
    const NINE: u8 = 7;
    const TEN: u8 = 8;
    const JACK: u8 = 9;
    const QUEEN: u8 = 10;
    const KING: u8 = 11;
    const ACE: u8 = 12;
    if high == low {
        return match high {
            TEN..=ACE => 0,
            SEVEN..=NINE => 1,
            _ => 2,
        };
    }
    if high == ACE {
        return match (low, suited) {
            (KING, _) | (QUEEN, true) => 0,
            (QUEEN, false) | (JACK, _) | (TEN, true) => 1,
            _ => 3,
        };
    }
    if low >= TEN {
        return match (high, low, suited) {
            (KING, QUEEN, _) | (KING, JACK, true) | (QUEEN, JACK, true) | (JACK, TEN, true) => 1,
            _ => 4,
        };
    }
    if suited && high - low <= 2 && low >= FIVE - 1 {
        return 5;
    }
    if high >= JACK {
        return 6;
    }
    7
}

fn combo_clusters() -> &'static [u8; COMBO_COUNT] {
    static TABLE: OnceLock<[u8; COMBO_COUNT]> = OnceLock::new();
    TABLE.get_or_init(|| {
        let mut table = [0u8; COMBO_COUNT];
        for high in 1..52u8 {
            for low in 0..high {
                table[combo_index(low, high)] = cluster_of(low, high) as u8;
            }
        }
        table
    })
}

/// Cluster of every starting-hand class, indexed by [`preflop_class`].
fn class_clusters() -> &'static [u8; PREFLOP_CLASS_COUNT] {
    static TABLE: OnceLock<[u8; PREFLOP_CLASS_COUNT]> = OnceLock::new();
    TABLE.get_or_init(|| {
        let mut table = [0u8; PREFLOP_CLASS_COUNT];
        for high in 1..52u8 {
            for low in 0..high {
                table[preflop_class(low, high)] = cluster_of(low, high) as u8;
            }
        }
        table
    })
}

/// Integer sums over runouts for one holding.  Keeping them integral until the
/// last division is what makes both enumeration orders agree exactly.
#[derive(Clone, Copy, Default)]
struct Totals {
    score: [u64; CLUSTER_COUNT],
    count: [u64; CLUSTER_COUNT],
    square: u64,
    nutted: u64,
    runouts: u64,
    now_score: u64,
    now_count: u64,
}

impl Totals {
    #[inline(always)]
    fn add_runout(
        &mut self,
        score: &[u32; CLUSTER_COUNT],
        count: &[u32; CLUSTER_COUNT],
        weight: u64,
    ) {
        let mut total = 0u32;
        for cluster in 0..CLUSTER_COUNT {
            self.score[cluster] += u64::from(score[cluster]) * weight;
            self.count[cluster] += u64::from(count[cluster]) * weight;
            total += score[cluster];
        }
        self.square += u64::from(total) * u64::from(total) * weight;
        self.nutted += u64::from(total >= NUT_SHARE_TIMES_TWO) * weight;
        self.runouts += weight;
    }

    fn quantise(&self) -> Strength {
        if self.runouts == 0 {
            return [0; STRENGTH_LEN];
        }
        let to_byte = |share: f64| (share * 255.0).round() as u8;
        let score: u64 = self.score.iter().sum();
        let count: u64 = self.count.iter().sum();
        let mean = score as f64 / (2 * count) as f64;
        let mut output = [0u8; STRENGTH_LEN];
        output[0] = to_byte(mean);
        output[1] = if self.now_count == 0 {
            output[0]
        } else {
            to_byte(self.now_score as f64 / (2 * self.now_count) as f64)
        };
        let full = (2 * 990 * 2 * 990) as f64;
        output[2] = to_byte((self.square as f64 / self.runouts as f64 / full).sqrt());
        output[3] = to_byte(self.nutted as f64 / self.runouts as f64);
        for cluster in 0..CLUSTER_COUNT {
            output[4 + cluster] = if self.count[cluster] == 0 {
                output[0]
            } else {
                to_byte(self.score[cluster] as f64 / (2 * self.count[cluster]) as f64)
            };
        }
        output
    }
}

/// Exact features of one holding.  `board` holds zero, three, four or five
/// cards; anything else (or a repeated card) returns `None`.
pub fn hand_strength(hole: [Card; 2], board: &[Card]) -> Option<Strength> {
    let mut seen: CardMask = 0;
    for card in hole.iter().chain(board) {
        if card.index() >= 52 || seen & card_mask(card.index()) != 0 {
            return None;
        }
        seen |= card_mask(card.index());
    }
    let (first, second) = (hole[0].index(), hole[1].index());
    if board.is_empty() {
        return Some(PREFLOP_STRENGTH[preflop_class(first, second)]);
    }
    if !(3..=5).contains(&board.len()) {
        return None;
    }

    let hero = card_mask(first) | card_mask(second);
    let board_mask = seen ^ hero;
    let live: Vec<u8> = (0..52)
        .filter(|card| seen & card_mask(*card) == 0)
        .collect();
    let mut totals = Totals::default();
    if board.len() < 5 {
        let own = evaluate(seen);
        for (index, high) in live.iter().enumerate() {
            for low in &live[..index] {
                let other = evaluate(board_mask | card_mask(*low) | card_mask(*high));
                totals.now_score += u64::from(own > other) + u64::from(own >= other);
                totals.now_count += 1;
            }
        }
    }
    match board.len() {
        5 => add_river(&mut totals, hero, board_mask),
        4 => live
            .iter()
            .for_each(|card| add_river(&mut totals, hero, board_mask | card_mask(*card))),
        _ => {
            for (index, high) in live.iter().enumerate() {
                for low in &live[..index] {
                    add_river(
                        &mut totals,
                        hero,
                        board_mask | card_mask(*low) | card_mask(*high),
                    );
                }
            }
        }
    }
    Some(totals.quantise())
}

/// Compares one holding with all 990 opposing ones on a complete board.
///
/// Holdings that cannot make a flush are worth the same whatever their suits,
/// so they are valued once per pair of ranks and weighted by how many of them
/// are still possible. Only potential flushes are evaluated one by one.
fn add_river(totals: &mut Totals, hero: CardMask, board: CardMask) {
    const SUITS: usize = 4;
    let lane = |mask: CardMask, suit: usize| ((mask >> (16 * suit)) & 0x1fff) as u32;
    let own = evaluate(board | hero);
    let mut score = [0u32; CLUSTER_COUNT];
    let mut count = [0u32; CLUSTER_COUNT];
    let mut tally = |cluster: u8, other: u32, combos: u32| {
        let cluster = usize::from(cluster);
        score[cluster] += combos * (u32::from(own > other) + u32::from(own >= other));
        count[cluster] += combos;
    };

    let seen = board | hero;
    let mut free: [u32; SUITS] = std::array::from_fn(|suit| !lane(seen, suit) & 0x1fff);
    let clusters = combo_clusters();
    let flush_suit = (0..SUITS).find(|suit| lane(board, *suit).count_ones() >= 3);
    let mut paired_in_flush_suit = 0u32;
    // With five suited cards on the board even an unrelated holding plays a
    // flush, so ranks alone no longer decide anything.
    let board_is_flush = flush_suit.is_some_and(|suit| lane(board, suit).count_ones() == 5);
    let unsuited_value = |mask: CardMask| {
        if board_is_flush {
            evaluate(mask)
        } else {
            evaluate_without_flush(mask)
        }
    };
    if let Some(suit) = flush_suit {
        let suited: Vec<u8> = (0..13u8)
            .filter(|rank| free[suit] & (1 << rank) != 0)
            .map(|rank| suit as u8 * 13 + rank)
            .collect();
        let mut direct = |first: u8, second: u8| {
            tally(
                clusters[combo_index(first, second)],
                evaluate(board | card_mask(first) | card_mask(second)),
                1,
            );
        };
        for (index, high) in suited.iter().enumerate() {
            for low in &suited[..index] {
                direct(*low, *high);
            }
        }
        if lane(board, suit).count_ones() == 3 {
            // One suited card is not enough: only the pairs above are special.
            paired_in_flush_suit = free[suit];
        } else {
            for other in (0..52u8).filter(|card| usize::from(card / 13) != suit) {
                if free[usize::from(other / 13)] & (1 << (other % 13)) != 0 {
                    suited.iter().for_each(|card| direct(*card, other));
                }
            }
            free[suit] = 0;
        }
    }

    let classes = class_clusters();
    let copies: [u32; 13] =
        std::array::from_fn(|rank| free.iter().map(|ranks| (ranks >> rank) & 1).sum());
    // Any concrete suits do, as long as the ranks are right.
    let stand_in = |rank: usize, skip: usize| -> CardMask {
        let mut left = skip;
        for (suit, ranks) in free.iter().enumerate() {
            if ranks & (1 << rank) != 0 {
                if left == 0 {
                    return 1 << (16 * suit + rank);
                }
                left -= 1;
            }
        }
        0
    };
    for high in 0..13usize {
        if copies[high] == 0 {
            continue;
        }
        let with_high = board | stand_in(high, 0);
        if copies[high] >= 2 {
            let value = unsuited_value(with_high | stand_in(high, 1));
            tally(
                classes[high * 13 + high],
                value,
                copies[high] * (copies[high] - 1) / 2,
            );
        }
        for low in 0..high {
            if copies[low] == 0 {
                continue;
            }
            let value = unsuited_value(with_high | stand_in(low, 0));
            let both = (1u32 << high) | (1 << low);
            let suited: u32 = free
                .iter()
                .map(|ranks| u32::from(ranks & both == both))
                .sum();
            let already_counted = u32::from(paired_in_flush_suit & both == both);
            if suited > already_counted {
                tally(classes[high * 13 + low], value, suited - already_counted);
            }
            let offsuit = copies[high] * copies[low] - suited;
            if offsuit > 0 {
                tally(classes[low * 13 + high], value, offsuit);
            }
        }
    }
    totals.add_runout(&score, &count, 1);
}

/// Scores all holdings of a board at once.  Sorting the holdings lets one pass
/// serve every hero hand, removing blockers with per-card counters.
struct BoardSweep {
    order: Vec<(u32, u16)>,
    pairs: Vec<(u8, u8)>,
    clusters: &'static [u8; COMBO_COUNT],
    totals: Vec<Totals>,
}

type Lanes = [u32; CLUSTER_COUNT];

#[inline(always)]
fn without_blockers(all: &Lanes, first: &Lanes, second: &Lanes) -> Lanes {
    let mut output = [0u32; CLUSTER_COUNT];
    for lane in 0..CLUSTER_COUNT {
        output[lane] = all[lane]
            .wrapping_sub(first[lane])
            .wrapping_sub(second[lane]);
    }
    output
}

impl BoardSweep {
    fn new() -> Self {
        let mut pairs = vec![(0, 0); COMBO_COUNT];
        for high in 1..52u8 {
            for low in 0..high {
                pairs[combo_index(low, high)] = (low, high);
            }
        }
        Self {
            order: Vec::with_capacity(COMBO_COUNT),
            pairs,
            clusters: combo_clusters(),
            totals: vec![Totals::default(); COMBO_COUNT],
        }
    }

    fn reset(&mut self) {
        self.totals.fill(Totals::default());
    }

    /// Visits `(combo, score, count)` for every holding compatible with `board`.
    fn sweep(
        &mut self,
        board: CardMask,
        mut visit: impl FnMut(&mut Totals, usize, &Lanes, &Lanes),
    ) {
        let mut live = [0u8; 52];
        let mut live_count = 0;
        for card in 0..52u8 {
            if board & card_mask(card) == 0 {
                live[live_count] = card;
                live_count += 1;
            }
        }
        let live = &live[..live_count];
        self.order.clear();
        let mut everyone: Lanes = [0; CLUSTER_COUNT];
        let mut everyone_by_card = [[0u32; CLUSTER_COUNT]; 52];
        for (index, high) in live.iter().enumerate() {
            let partial = board | card_mask(*high);
            for low in &live[..index] {
                let combo = combo_index(*low, *high);
                let cluster = self.clusters[combo] as usize;
                everyone[cluster] += 1;
                everyone_by_card[*low as usize][cluster] += 1;
                everyone_by_card[*high as usize][cluster] += 1;
                self.order
                    .push((evaluate(partial | card_mask(*low)), combo as u16));
            }
        }
        self.order.sort_unstable();

        let mut seen: Lanes = [0; CLUSTER_COUNT];
        let mut seen_by_card = [[0u32; CLUSTER_COUNT]; 52];
        let mut below = [[0u32; CLUSTER_COUNT]; 256];
        let mut start = 0;
        while start < self.order.len() {
            let value = self.order[start].0;
            let mut end = start + 1;
            while end < self.order.len() && self.order[end].0 == value {
                end += 1;
            }
            // Ties can exceed the scratch buffer when the board plays, so the
            // strictly-lower counts of a large group are recomputed instead.
            let group = end - start;
            let snapshot = (group > below.len()).then_some((seen, seen_by_card));
            if snapshot.is_none() {
                for (slot, (_, combo)) in self.order[start..end].iter().enumerate() {
                    let (low, high) = self.pairs[*combo as usize];
                    below[slot] = without_blockers(
                        &seen,
                        &seen_by_card[low as usize],
                        &seen_by_card[high as usize],
                    );
                }
            }
            for (_, combo) in &self.order[start..end] {
                let (low, high) = self.pairs[*combo as usize];
                let cluster = self.clusters[*combo as usize] as usize;
                seen[cluster] += 1;
                seen_by_card[low as usize][cluster] += 1;
                seen_by_card[high as usize][cluster] += 1;
            }
            for (slot, (_, combo)) in self.order[start..end].iter().enumerate() {
                let combo = *combo as usize;
                let (low, high) = self.pairs[combo];
                let cluster = self.clusters[combo] as usize;
                let lower = match &snapshot {
                    Some((all, by_card)) => {
                        without_blockers(all, &by_card[low as usize], &by_card[high as usize])
                    }
                    None => below[slot],
                };
                let mut score = without_blockers(
                    &seen,
                    &seen_by_card[low as usize],
                    &seen_by_card[high as usize],
                );
                let mut count = without_blockers(
                    &everyone,
                    &everyone_by_card[low as usize],
                    &everyone_by_card[high as usize],
                );
                // The holding itself was subtracted once per card but added
                // only once, so put it back to exclude it exactly.
                score[cluster] = score[cluster].wrapping_add(1);
                count[cluster] = count[cluster].wrapping_add(1);
                for lane in 0..CLUSTER_COUNT {
                    score[lane] = score[lane].wrapping_add(lower[lane]);
                }
                visit(&mut self.totals[combo], combo, &score, &count);
            }
            start = end;
        }
    }

    /// Features of all 1,326 holdings; blocked ones stay at zero.
    fn board_strengths(&mut self, board: &[u8]) -> Vec<Strength> {
        self.reset();
        let board_mask = board.iter().fold(0, |mask, card| mask | card_mask(*card));
        let live: Vec<u8> = (0..52)
            .filter(|card| board_mask & card_mask(*card) == 0)
            .collect();
        if board.len() < 5 {
            self.sweep(board_mask, |totals, _, score, count| {
                totals.now_score = score.iter().map(|value| u64::from(*value)).sum();
                totals.now_count = count.iter().map(|value| u64::from(*value)).sum();
            });
        }
        let mut river = |full: CardMask| {
            self.sweep(full, |totals, _, score, count| {
                totals.add_runout(score, count, 1)
            });
        };
        match board.len() {
            5 => river(board_mask),
            4 => live
                .iter()
                .for_each(|card| river(board_mask | card_mask(*card))),
            _ => {
                for (index, high) in live.iter().enumerate() {
                    for low in &live[..index] {
                        river(board_mask | card_mask(*low) | card_mask(*high));
                    }
                }
            }
        }
        self.totals.iter().map(Totals::quantise).collect()
    }
}

/// What [`hand_strength`] says of all 1,326 holdings on a board, by [`combo_index`]; those that
/// share a card with it stay at zero. Much faster than asking for each one.
///
/// # Panics
/// If the board has not zero, three, four or five cards.
pub fn every_strength(board: &[Card]) -> Vec<Strength> {
    assert!(matches!(board.len(), 0 | 3..=5), "that is not a board");
    let mut sweep = BoardSweep::new();
    if board.is_empty() {
        let classes = sweep.pairs.iter().map(|(a, b)| preflop_class(*a, *b));
        return classes.map(preflop_strength).collect();
    }
    let board: Vec<u8> = board.iter().map(|card| card.index()).collect();
    sweep.board_strengths(&board)
}

/// The 24 suit relabelings, as card maps.
fn suit_permutations() -> &'static [[u8; 52]; 24] {
    static TABLE: OnceLock<[[u8; 52]; 24]> = OnceLock::new();
    TABLE.get_or_init(|| {
        let mut table = [[0u8; 52]; 24];
        let mut index = 0;
        for a in 0..4u8 {
            for b in 0..4u8 {
                for c in 0..4u8 {
                    for d in 0..4u8 {
                        let suits = [a, b, c, d];
                        if (0..4).any(|suit| !suits.contains(&suit)) {
                            continue;
                        }
                        for card in 0..52u8 {
                            table[index][card as usize] =
                                suits[(card / 13) as usize] * 13 + card % 13;
                        }
                        index += 1;
                    }
                }
            }
        }
        table
    })
}

fn permute_lanes(mask: CardMask, permutation: &[u8; 52]) -> CardMask {
    (0..4).fold(0, |output, suit| {
        let lane = (mask >> (16 * suit)) & 0x1fff;
        output | lane << (16 * (permutation[suit * 13] / 13) as usize)
    })
}

/// Smallest relabeling of a card set, and the permutation that reaches it.
fn canonical_board(mask: CardMask) -> (CardMask, u8) {
    let mut best = (CardMask::MAX, 0u8);
    for (index, permutation) in suit_permutations().iter().enumerate() {
        let candidate = permute_lanes(mask, permutation);
        if candidate < best.0 {
            best = (candidate, index as u8);
        }
    }
    best
}

const fn choose(n: usize, k: usize) -> usize {
    match k {
        1 => n,
        2 => n * n.wrapping_sub(1) / 2,
        3 => {
            if n < 3 {
                0
            } else {
                n * (n - 1) * (n - 2) / 6
            }
        }
        4 => {
            if n < 4 {
                0
            } else {
                n * (n - 1) * (n - 2) * (n - 3) / 24
            }
        }
        _ => 0,
    }
}

/// Position of a sorted card set among all sets of that size.
#[inline]
fn set_index(sorted: &[u8]) -> usize {
    sorted
        .iter()
        .enumerate()
        .map(|(position, card)| choose(*card as usize, position + 1))
        .sum()
}

/// Maps every flop and turn to one representative per suit isomorphism.
struct BoardIndex {
    /// `(representative, permutation)` for each three- and four-card set.
    flops: Vec<(u16, u8)>,
    turns: Vec<(u16, u8)>,
    flop_boards: Vec<[u8; 3]>,
    turn_boards: Vec<[u8; 4]>,
}

impl BoardIndex {
    fn build() -> Self {
        fn index_sets<const N: usize>(total: usize) -> (Vec<(u16, u8)>, Vec<[u8; N]>) {
            let mut entries = vec![(0u16, 0u8); total];
            let mut boards: Vec<[u8; N]> = Vec::new();
            let mut known: HashMap<CardMask, u16> = HashMap::new();
            let mut cards = [0u8; N];
            for (position, card) in cards.iter_mut().enumerate() {
                *card = position as u8;
            }
            loop {
                let mask = cards.iter().fold(0, |mask, card| mask | card_mask(*card));
                let (canonical, permutation) = canonical_board(mask);
                let id = *known.entry(canonical).or_insert_with(|| {
                    let mut board = [0u8; N];
                    let mut filled = 0;
                    for card in 0..52u8 {
                        if canonical & card_mask(card) != 0 {
                            board[filled] = card;
                            filled += 1;
                        }
                    }
                    boards.push(board);
                    (boards.len() - 1) as u16
                });
                entries[set_index(&cards)] = (id, permutation);
                // Next combination in colexicographic order.
                let mut position = 0;
                loop {
                    let limit = if position + 1 < N {
                        cards[position + 1]
                    } else {
                        52
                    };
                    if cards[position] + 1 < limit {
                        cards[position] += 1;
                        for (lower, card) in cards[..position].iter_mut().enumerate() {
                            *card = lower as u8;
                        }
                        break;
                    }
                    position += 1;
                    if position == N {
                        return (entries, boards);
                    }
                }
            }
        }
        let (flops, flop_boards) = index_sets::<3>(choose(52, 3));
        let (turns, turn_boards) = index_sets::<4>(choose(52, 4));
        Self {
            flops,
            turns,
            flop_boards,
            turn_boards,
        }
    }
}

/// Precomputed flop and turn features (about 290 MB) for batch workloads.
///
/// River hands stay on demand: a single exact enumeration costs microseconds.
pub struct StrengthTable {
    index: BoardIndex,
    flops: Vec<Strength>,
    turns: Vec<Strength>,
}

const TABLE_MAGIC: &[u8; 16] = b"POKERLABSTRNGv1\n";

impl StrengthTable {
    /// Computes the table from scratch on `threads` workers.
    pub fn build(threads: usize) -> Self {
        let index = BoardIndex::build();
        fn fill<const N: usize>(boards: &[[u8; N]], threads: usize) -> Vec<Strength> {
            let mut output = vec![[0u8; STRENGTH_LEN]; boards.len() * COMBO_COUNT];
            let next = AtomicUsize::new(0);
            let parts: Vec<Vec<(usize, Vec<Strength>)>> = std::thread::scope(|scope| {
                let workers: Vec<_> = (0..threads.max(1))
                    .map(|_| {
                        let next = &next;
                        scope.spawn(move || {
                            let mut sweep = BoardSweep::new();
                            let mut done = Vec::new();
                            loop {
                                let board = next.fetch_add(1, Ordering::Relaxed);
                                if board >= boards.len() {
                                    return done;
                                }
                                done.push((board, sweep.board_strengths(&boards[board])));
                            }
                        })
                    })
                    .collect();
                workers
                    .into_iter()
                    .map(|worker| worker.join().expect("strength worker"))
                    .collect()
            });
            for (board, strengths) in parts.into_iter().flatten() {
                output[board * COMBO_COUNT..(board + 1) * COMBO_COUNT].copy_from_slice(&strengths);
            }
            output
        }
        let flops = fill(&index.flop_boards, threads);
        let turns = fill(&index.turn_boards, threads);
        Self {
            index,
            flops,
            turns,
        }
    }

    /// Loads a table written by [`StrengthTable::save`], rejecting files that
    /// are damaged or hold what another version of this code computed.
    pub fn load(path: &Path) -> io::Result<Self> {
        let mut file = io::BufReader::with_capacity(1 << 20, fs::File::open(path)?);
        let mut magic = Vec::with_capacity(TABLE_MAGIC.len());
        file.by_ref()
            .take(TABLE_MAGIC.len() as u64)
            .read_to_end(&mut magic)?;
        if magic != TABLE_MAGIC {
            // Someone else's file: `load_or_build` must not replace it.
            return Err(io::Error::new(
                io::ErrorKind::Unsupported,
                format!("{} is not a strength table", path.display()),
            ));
        }
        let index = BoardIndex::build();
        let mut checksum = [0u8; 8];
        file.read_exact(&mut checksum)?;
        let mut read = |boards: usize| -> io::Result<Vec<Strength>> {
            let mut values = vec![[0u8; STRENGTH_LEN]; boards * COMBO_COUNT];
            file.read_exact(values.as_flattened_mut())?;
            Ok(values)
        };
        let flops = read(index.flop_boards.len())?;
        let turns = read(index.turn_boards.len())?;
        let table = Self {
            index,
            flops,
            turns,
        };
        if table.checksum() != u64::from_le_bytes(checksum) {
            return Err(io::Error::new(
                io::ErrorKind::InvalidData,
                "strength table checksum mismatch",
            ));
        }
        if !table.is_current() {
            return Err(io::Error::new(
                io::ErrorKind::InvalidData,
                "strength table computed by another version",
            ));
        }
        Ok(table)
    }

    /// Whether this code still computes what the table says, judged by one flop
    /// and one turn. The checksum cannot tell: it only covers the file itself.
    fn is_current(&self) -> bool {
        let mut sweep = BoardSweep::new();
        let mut same = |values: &[Strength], position: usize, board: &[u8]| {
            values[position * COMBO_COUNT..][..COMBO_COUNT] == sweep.board_strengths(board)
        };
        let (flop, turn) = (self.flop_count() / 2, self.turn_count() / 2);
        same(&self.flops, flop, &self.index.flop_boards[flop])
            && same(&self.turns, turn, &self.index.turn_boards[turn])
    }

    /// Writes the table next to its final path and renames it into place, so an
    /// interrupted run never leaves a truncated file behind.
    pub fn save(&self, path: &Path) -> io::Result<()> {
        if let Some(parent) = path.parent() {
            fs::create_dir_all(parent)?;
        }
        let temporary = path.with_extension("partial");
        let mut file = io::BufWriter::with_capacity(1 << 20, fs::File::create(&temporary)?);
        file.write_all(TABLE_MAGIC)?;
        file.write_all(&self.checksum().to_le_bytes())?;
        file.write_all(self.flops.as_flattened())?;
        file.write_all(self.turns.as_flattened())?;
        file.into_inner()?.sync_all()?;
        fs::rename(temporary, path)
    }

    /// Builds the table if the file is missing, damaged or out of date. Any
    /// other file is left alone and reported.
    pub fn load_or_build(path: &Path, threads: usize) -> io::Result<Self> {
        match Self::load(path) {
            Ok(table) => Ok(table),
            Err(error)
                if matches!(
                    error.kind(),
                    io::ErrorKind::NotFound
                        | io::ErrorKind::InvalidData
                        | io::ErrorKind::UnexpectedEof
                ) =>
            {
                let table = Self::build(threads);
                table.save(path)?;
                Ok(table)
            }
            Err(error) => Err(error),
        }
    }

    fn checksum(&self) -> u64 {
        // FNV-1a over 8-byte words: enough to catch truncation or bit rot.
        let mut hash = 0xcbf2_9ce4_8422_2325u64;
        for bytes in [self.flops.as_flattened(), self.turns.as_flattened()] {
            for chunk in bytes.chunks(8) {
                let mut word = [0u8; 8];
                word[..chunk.len()].copy_from_slice(chunk);
                hash = (hash ^ u64::from_le_bytes(word)).wrapping_mul(0x0000_0100_0000_01b3);
            }
        }
        hash
    }

    pub fn flop_count(&self) -> usize {
        self.index.flop_boards.len()
    }

    pub fn turn_count(&self) -> usize {
        self.index.turn_boards.len()
    }

    /// Same contract as [`hand_strength`].
    pub fn hand_strength(&self, hole: [Card; 2], board: &[Card]) -> Option<Strength> {
        if !(3..=4).contains(&board.len()) {
            return hand_strength(hole, board);
        }
        let mut cards = [0u8; 4];
        for (slot, card) in cards.iter_mut().zip(board) {
            *slot = card.index();
        }
        let cards = &mut cards[..board.len()];
        cards.sort_unstable();
        let (first, second) = (hole[0].index(), hole[1].index());
        if first >= 52
            || second >= 52
            || first == second
            || cards.iter().any(|card| *card >= 52)
            || cards.windows(2).any(|pair| pair[0] == pair[1])
            || cards.contains(&first)
            || cards.contains(&second)
        {
            return None;
        }
        let set = set_index(cards);
        let ((board_id, permutation), values) = if cards.len() == 3 {
            (self.index.flops[set], &self.flops)
        } else {
            (self.index.turns[set], &self.turns)
        };
        let permutation = &suit_permutations()[permutation as usize];
        let combo = combo_index(permutation[first as usize], permutation[second as usize]);
        Some(values[board_id as usize * COMBO_COUNT + combo])
    }

    /// Same contract as [`every_strength`].
    pub fn every_strength(&self, board: &[Card]) -> Vec<Strength> {
        if !(3..=4).contains(&board.len()) {
            return every_strength(board);
        }
        let mut every = vec![[0; STRENGTH_LEN]; COMBO_COUNT];
        for high in 1..52 {
            for low in 0..high {
                if let Some(strength) = self.hand_strength([Card(low), Card(high)], board) {
                    every[combo_index(low, high)] = strength;
                }
            }
        }
        every
    }
}

/// Recomputes the embedded starting-hand table by exact enumeration of every
/// five-card board.  Used by the generator binary and by its regression test.
pub fn compute_preflop_table(threads: usize) -> Vec<Strength> {
    let mut boards: HashMap<CardMask, u64> = HashMap::new();
    for e in 4..52u8 {
        for d in 3..e {
            for c in 2..d {
                let high = card_mask(e) | card_mask(d) | card_mask(c);
                for b in 1..c {
                    for a in 0..b {
                        let (canonical, _) = canonical_board(high | card_mask(b) | card_mask(a));
                        *boards.entry(canonical).or_default() += 1;
                    }
                }
            }
        }
    }
    let boards: Vec<(CardMask, u64)> = boards.into_iter().collect();
    let next = AtomicUsize::new(0);
    let parts: Vec<Vec<Totals>> = std::thread::scope(|scope| {
        let workers: Vec<_> = (0..threads.max(1))
            .map(|_| {
                let (boards, next) = (&boards, &next);
                scope.spawn(move || {
                    let mut sweep = BoardSweep::new();
                    loop {
                        let index = next.fetch_add(1, Ordering::Relaxed);
                        let Some((board, weight)) = boards.get(index) else {
                            return sweep.totals;
                        };
                        sweep.sweep(*board, |totals, _, score, count| {
                            totals.add_runout(score, count, *weight)
                        });
                    }
                })
            })
            .collect();
        workers
            .into_iter()
            .map(|worker| worker.join().expect("preflop worker"))
            .collect()
    });
    // A canonical board only visits one member of each suit orbit, so sums are
    // meaningful per starting-hand class, not per concrete holding.
    let mut classes = vec![Totals::default(); PREFLOP_CLASS_COUNT];
    for part in parts {
        for high in 1..52u8 {
            for low in 0..high {
                let source = &part[combo_index(low, high)];
                let target = &mut classes[preflop_class(low, high)];
                for cluster in 0..CLUSTER_COUNT {
                    target.score[cluster] += source.score[cluster];
                    target.count[cluster] += source.count[cluster];
                }
                target.square += source.square;
                target.nutted += source.nutted;
                target.runouts += source.runouts;
            }
        }
    }
    classes.iter().map(Totals::quantise).collect()
}

#[cfg(test)]
mod tests {
    use super::*;
    use poker_engine::shuffled_deck;

    fn cards(value: &str) -> Vec<Card> {
        value
            .split_whitespace()
            .map(|code| Card::parse(code).unwrap())
            .collect()
    }

    fn strength(hole: &str, board: &str) -> Strength {
        let hole = cards(hole);
        hand_strength([hole[0], hole[1]], &cards(board)).unwrap()
    }

    #[test]
    fn clusters_partition_every_holding() {
        let mut sizes = [0usize; CLUSTER_COUNT];
        for cluster in combo_clusters() {
            sizes[*cluster as usize] += 1;
        }
        assert_eq!(sizes.iter().sum::<usize>(), COMBO_COUNT);
        assert!(sizes.iter().all(|size| *size >= 30), "{sizes:?}");
    }

    #[test]
    fn a_file_that_is_not_a_table_is_never_replaced() {
        let path = std::env::temp_dir().join(format!("not-a-table-{}", std::process::id()));
        for content in [&b"notes"[..], b"", b"a file longer than the format's name"] {
            fs::write(&path, content).unwrap();
            assert!(StrengthTable::load_or_build(&path, 1).is_err());
            assert_eq!(fs::read(&path).unwrap(), content);
        }
        fs::remove_file(path).unwrap();
    }

    #[test]
    fn a_table_from_other_code_is_out_of_date() {
        let index = BoardIndex::build();
        let empty = |boards: usize| vec![[0u8; STRENGTH_LEN]; boards * COMBO_COUNT];
        let mut table = StrengthTable {
            flops: empty(index.flop_boards.len()),
            turns: empty(index.turn_boards.len()),
            index,
        };
        assert!(!table.is_current());
        let mut sweep = BoardSweep::new();
        let (flop, turn) = (table.flop_count() / 2, table.turn_count() / 2);
        let flop_values = sweep.board_strengths(&table.index.flop_boards[flop]);
        let turn_values = sweep.board_strengths(&table.index.turn_boards[turn]);
        table.flops[flop * COMBO_COUNT..][..COMBO_COUNT].copy_from_slice(&flop_values);
        table.turns[turn * COMBO_COUNT..][..COMBO_COUNT].copy_from_slice(&turn_values);
        assert!(table.is_current());
        table.turns[turn * COMBO_COUNT + 700][0] ^= 1;
        assert!(!table.is_current());
    }

    #[test]
    fn preflop_classes_have_the_expected_multiplicity() {
        let mut sizes = [0usize; PREFLOP_CLASS_COUNT];
        for high in 1..52u8 {
            for low in 0..high {
                sizes[preflop_class(low, high)] += 1;
            }
        }
        assert_eq!(sizes.iter().filter(|size| **size == 6).count(), 13);
        assert_eq!(sizes.iter().filter(|size| **size == 4).count(), 78);
        assert_eq!(sizes.iter().filter(|size| **size == 12).count(), 78);
    }

    #[test]
    fn board_isomorphism_counts_match_the_literature() {
        let index = BoardIndex::build();
        assert_eq!(index.flop_boards.len(), 1_755);
        assert_eq!(index.turn_boards.len(), 16_432);
    }

    #[test]
    fn river_shares_are_exact() {
        // The nuts beat everything; a board that plays ties everything.
        let nuts = strength("As Ks", "Qs Js Ts 2d 3c");
        assert_eq!((nuts[0], nuts[1], nuts[3]), (255, 255, 255));
        let shared = strength("2c 3d", "As Ks Qs Js Ts");
        assert_eq!(shared[0], 128);
    }

    #[test]
    fn known_preflop_equities_against_a_random_hand() {
        // Published exact values: AA 85.20 %, KK 82.40 %, AKs 67.04 %, 72o 34.58 %.
        for (hole, share) in [
            ("As Ad", 0.8520),
            ("Ks Kd", 0.8240),
            ("As Ks", 0.6704),
            ("7s 2d", 0.3458),
        ] {
            let measured = f64::from(strength(hole, "")[0]) / 255.0;
            assert!((measured - share).abs() < 0.003, "{hole}: {measured}");
        }
    }

    /// Slow and obvious: one evaluation per opposing holding.
    fn brute_force_river(hole: [Card; 2], board: &[Card]) -> Strength {
        let hero = card_mask(hole[0].index()) | card_mask(hole[1].index());
        let board = board
            .iter()
            .fold(0, |mask, card| mask | card_mask(card.index()));
        let own = evaluate(board | hero);
        let mut score = [0u32; CLUSTER_COUNT];
        let mut count = [0u32; CLUSTER_COUNT];
        for high in 1..52u8 {
            for low in 0..high {
                let holding = card_mask(low) | card_mask(high);
                if holding & (hero | board) == 0 {
                    let other = evaluate(board | holding);
                    let cluster = cluster_of(low, high);
                    score[cluster] += u32::from(own > other) + u32::from(own >= other);
                    count[cluster] += 1;
                }
            }
        }
        assert_eq!(count.iter().sum::<u32>(), 990);
        let mut totals = Totals::default();
        totals.add_runout(&score, &count, 1);
        totals.quantise()
    }

    #[test]
    fn river_shortcut_matches_brute_force() {
        let mut by_suit_count = [0u32; 6];
        let rounds = if cfg!(debug_assertions) { 600 } else { 40_000 };
        for seed in 0..rounds {
            let mut deck = shuffled_deck(seed);
            if seed % 4 == 0 {
                // Four and five suited boards are too rare to leave to chance.
                deck.sort_by_key(|card| (card.index() / 13 != 2, card.index() % 13 * 7 % 13));
                let shift = (seed / 4 % 9) as usize;
                deck.rotate_left(shift);
                let other = shuffled_deck(seed ^ 0xabcd);
                for (slot, card) in other.into_iter().enumerate().take(52) {
                    if slot % 5 == 0 {
                        let position = deck.iter().position(|held| *held == card).unwrap();
                        deck.swap(position, slot % 7);
                    }
                }
            }
            let (hole, board) = ([deck[0], deck[1]], &deck[2..7]);
            let suited = (0..4)
                .map(|suit| {
                    board
                        .iter()
                        .filter(|card| card.index() / 13 == suit)
                        .count()
                })
                .max()
                .unwrap();
            by_suit_count[suited] += 1;
            assert_eq!(
                hand_strength(hole, board).unwrap(),
                brute_force_river(hole, board),
                "{hole:?} on {board:?}"
            );
        }
        assert!(
            by_suit_count[2..].iter().all(|seen| *seen > 0),
            "{by_suit_count:?}"
        );
    }

    #[test]
    fn sweep_matches_direct_enumeration() {
        let mut sweep = BoardSweep::new();
        let rounds = if cfg!(debug_assertions) { 1 } else { 12 };
        for board_len in [5usize, 4, 3] {
            if board_len == 3 && cfg!(debug_assertions) {
                continue; // about a minute without optimisation
            }
            for seed in 0..rounds {
                let deck = shuffled_deck(seed + 77 * board_len as u64);
                let board: Vec<u8> = deck[..board_len].iter().map(|card| card.index()).collect();
                let all = sweep.board_strengths(&board);
                for pair in deck[10..22].chunks(2) {
                    let direct = hand_strength([pair[0], pair[1]], &deck[..board_len]).unwrap();
                    let swept = all[combo_index(pair[0].index(), pair[1].index())];
                    assert_eq!(direct, swept, "{pair:?} on {:?}", &deck[..board_len]);
                }
            }
        }
    }

    #[test]
    fn all_the_strengths_of_a_board_are_those_of_each_hand() {
        for board in [
            "",
            "Ks Qd 7h 4c",
            "Ks Qd 7h 4c 2s",
            "9h 8h 7h 6h 2c",
            "Ts Td 5c 5h 5d",
        ] {
            let board: Vec<Card> = cards(board);
            let all = every_strength(&board);
            for high in 1..52 {
                for low in 0..high {
                    let hole = [Card(low), Card(high)];
                    let expected = if board.iter().any(|card| hole.contains(card)) {
                        [0; STRENGTH_LEN]
                    } else {
                        hand_strength(hole, &board).unwrap()
                    };
                    assert_eq!(all[combo_index(low, high)], expected);
                }
            }
        }
    }

    #[test]
    fn board_that_plays_uses_the_large_tie_path() {
        // Every holding ties, which overflows the per-group scratch buffer.
        let mut sweep = BoardSweep::new();
        let board: Vec<u8> = cards("As Ks Qs Js Ts")
            .iter()
            .map(|card| card.index())
            .collect();
        let all = sweep.board_strengths(&board);
        let hole = cards("2c 3d");
        assert_eq!(
            all[combo_index(hole[0].index(), hole[1].index())],
            strength("2c 3d", "As Ks Qs Js Ts")
        );
    }

    #[test]
    fn strength_is_invariant_to_suit_relabeling() {
        assert_eq!(
            strength("Ah Kh", "2h 7h Jc 9d"),
            strength("As Ks", "2s 7s Jd 9c")
        );
        assert_eq!(
            strength("Kh Ah", "Jc 2h 9d 7h"),
            strength("Ah Kh", "2h 7h Jc 9d")
        );
    }

    #[test]
    #[cfg_attr(debug_assertions, ignore = "enumerates every five-card board")]
    fn embedded_preflop_table_is_reproducible() {
        assert_eq!(compute_preflop_table(4), PREFLOP_STRENGTH.to_vec());
    }

    #[test]
    fn rejects_impossible_card_sets() {
        let hole = cards("As Ks");
        assert!(hand_strength([hole[0], hole[1]], &cards("As 2c 3d")).is_none());
        assert!(hand_strength([hole[0], hole[1]], &cards("2c 3d")).is_none());
        assert!(hand_strength([hole[0], hole[0]], &[]).is_none());
    }
}
