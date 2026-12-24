//! Allocation-free five-to-seven card evaluator.
//!
//! `poker_engine::evaluate_seven` stays the certified reference that settles
//! every pot.  It walks 21 subsets and allocates, which is the right trade-off
//! for a referee and the wrong one for equity features, where a single flop
//! needs around a million comparisons.  This evaluator only has to *order*
//! hands; the tests pin that order to the certified evaluator and to the known
//! frequency of every category across all 133,784,560 seven-card hands.

use poker_engine::{Card, HandCategory};

/// Cards packed as four 13-bit suit masks, one per 16-bit lane.
pub type CardMask = u64;

const SUIT_SHIFT: u32 = 16;
const RANK_MASK: u64 = 0x1fff;
const CATEGORY_SHIFT: u32 = 26;
const PRIMARY_SHIFT: u32 = 13;

/// Mask of a single card.
#[inline(always)]
pub const fn card_mask(card: u8) -> CardMask {
    1u64 << ((card / 13) as u32 * SUIT_SHIFT + (card % 13) as u32)
}

/// Mask for a set of cards.
pub fn cards_mask(cards: &[Card]) -> CardMask {
    cards
        .iter()
        .fold(0, |mask, card| mask | card_mask(card.index()))
}

#[inline(always)]
fn highest(mask: u32) -> u32 {
    debug_assert!(mask != 0);
    1 << (31 - mask.leading_zeros())
}

#[inline(always)]
fn keep_highest_five(mut mask: u32) -> u32 {
    let count = mask.count_ones();
    if count > 5 {
        mask &= mask - 1;
        if count > 6 {
            mask &= mask - 1;
        }
    }
    mask
}

/// Rank index of the best straight's highest card, plus one; zero when absent.
#[inline(always)]
fn straight_high_plus_one(ranks: u32) -> u32 {
    let with_low_ace = (ranks << 1) | (ranks >> 12);
    let run = with_low_ace
        & (with_low_ace >> 1)
        & (with_low_ace >> 2)
        & (with_low_ace >> 3)
        & (with_low_ace >> 4);
    if run == 0 {
        0
    } else {
        // The lowest card of the run sits one position above its rank index.
        (31 - run.leading_zeros()) + 4
    }
}

/// Orders any five-to-seven card hand: a larger value wins, equal values split.
#[inline]
pub fn evaluate(mask: CardMask) -> u32 {
    let clubs = (mask & RANK_MASK) as u32;
    let diamonds = ((mask >> 16) & RANK_MASK) as u32;
    let hearts = ((mask >> 32) & RANK_MASK) as u32;
    let spades = ((mask >> 48) & RANK_MASK) as u32;

    // Five suited cards exclude quads and full houses in a seven-card hand, so
    // a flush can be settled before looking at duplicated ranks.
    for suit in [clubs, diamonds, hearts, spades] {
        if suit.count_ones() >= 5 {
            let straight = straight_high_plus_one(suit);
            return if straight > 0 {
                ((HandCategory::StraightFlush as u32) << CATEGORY_SHIFT) | straight
            } else {
                ((HandCategory::Flush as u32) << CATEGORY_SHIFT) | keep_highest_five(suit)
            };
        }
    }

    evaluate_ranks(clubs, diamonds, hearts, spades)
}

/// Value of a hand that is known not to contain a flush.
#[inline]
pub fn evaluate_without_flush(mask: CardMask) -> u32 {
    evaluate_ranks(
        (mask & RANK_MASK) as u32,
        ((mask >> 16) & RANK_MASK) as u32,
        ((mask >> 32) & RANK_MASK) as u32,
        ((mask >> 48) & RANK_MASK) as u32,
    )
}

#[inline(always)]
fn evaluate_ranks(clubs: u32, diamonds: u32, hearts: u32, spades: u32) -> u32 {
    let ranks = clubs | diamonds | hearts | spades;
    let black_odd = clubs ^ diamonds;
    let black_both = clubs & diamonds;
    let red_odd = hearts ^ spades;
    let red_both = hearts & spades;
    let odd = black_odd ^ red_odd;
    let two = black_both ^ red_both ^ (black_odd & red_odd);
    let quads = black_both & red_both;
    let trips = odd & two;
    let pairs = two & !odd;

    if quads != 0 {
        return ((HandCategory::FourOfAKind as u32) << CATEGORY_SHIFT)
            | (quads << PRIMARY_SHIFT)
            | highest(ranks ^ quads);
    }
    if trips != 0 {
        let set = highest(trips);
        let filler = (trips ^ set) | pairs;
        if filler != 0 {
            return ((HandCategory::FullHouse as u32) << CATEGORY_SHIFT)
                | (set << PRIMARY_SHIFT)
                | highest(filler);
        }
    }
    let straight = straight_high_plus_one(ranks);
    if straight > 0 {
        return ((HandCategory::Straight as u32) << CATEGORY_SHIFT) | straight;
    }
    if trips != 0 {
        let rest = ranks ^ trips;
        let first = highest(rest);
        return ((HandCategory::ThreeOfAKind as u32) << CATEGORY_SHIFT)
            | (trips << PRIMARY_SHIFT)
            | first
            | highest(rest ^ first);
    }
    if pairs != 0 {
        let top = highest(pairs);
        if pairs != top {
            let both = top | highest(pairs ^ top);
            return ((HandCategory::TwoPair as u32) << CATEGORY_SHIFT)
                | (both << PRIMARY_SHIFT)
                | highest(ranks ^ both);
        }
        let rest = ranks ^ top;
        let first = highest(rest);
        let second = highest(rest ^ first);
        let third = highest(rest ^ first ^ second);
        return ((HandCategory::Pair as u32) << CATEGORY_SHIFT)
            | (top << PRIMARY_SHIFT)
            | first
            | second
            | third;
    }
    ((HandCategory::HighCard as u32) << CATEGORY_SHIFT) | keep_highest_five(ranks)
}

/// Category index (0 = high card … 8 = straight flush) of an evaluated hand.
#[inline(always)]
pub const fn category(value: u32) -> usize {
    (value >> CATEGORY_SHIFT) as usize
}

#[cfg(test)]
mod tests {
    use super::*;
    use poker_engine::{evaluate_best, shuffled_deck};

    #[test]
    fn order_matches_the_certified_evaluator() {
        // Shared boards make ties and near-ties common, which is where an
        // ordering bug would hide.
        let rounds = if cfg!(debug_assertions) {
            20_000
        } else {
            400_000
        };
        for seed in 0..rounds {
            let deck = shuffled_deck(seed ^ 0x5eed_cafe);
            for board_len in 3..=5usize {
                let mut first = deck[..board_len].to_vec();
                let mut second = first.clone();
                first.extend_from_slice(&deck[10..12]);
                second.extend_from_slice(&deck[12..14]);
                let reference = evaluate_best(&first)
                    .unwrap()
                    .cmp(&evaluate_best(&second).unwrap());
                let fast = evaluate(cards_mask(&first)).cmp(&evaluate(cards_mask(&second)));
                assert_eq!(fast, reference, "{first:?} vs {second:?}");
            }
        }
    }

    #[test]
    fn category_matches_the_certified_evaluator() {
        for seed in 0..20_000 {
            let deck = shuffled_deck(seed);
            let cards = &deck[..7];
            assert_eq!(
                category(evaluate(cards_mask(cards))),
                evaluate_best(cards).unwrap().category as usize
            );
        }
    }

    /// Exhaustive and independent of any other evaluator: the frequency of each
    /// category over all C(52, 7) hands is a published constant.
    #[test]
    #[cfg_attr(debug_assertions, ignore = "enumerates 133,784,560 hands")]
    fn category_frequencies_over_every_seven_card_hand() {
        let masks: Vec<CardMask> = (0..52).map(card_mask).collect();
        let counts = std::thread::scope(|scope| {
            let masks = &masks;
            let workers: Vec<_> = (0..4usize)
                .map(|worker| {
                    scope.spawn(move || {
                        let mut counts = [0u64; 9];
                        for a in (0..46).filter(|a| a % 4 == worker) {
                            for b in a + 1..47 {
                                for c in b + 1..48 {
                                    let abc = masks[a] | masks[b] | masks[c];
                                    for d in c + 1..49 {
                                        for e in d + 1..50 {
                                            let abcde = abc | masks[d] | masks[e];
                                            for f in e + 1..51 {
                                                let six = abcde | masks[f];
                                                for last in &masks[f + 1..52] {
                                                    counts[category(evaluate(six | last))] += 1;
                                                }
                                            }
                                        }
                                    }
                                }
                            }
                        }
                        counts
                    })
                })
                .collect();
            workers
                .into_iter()
                .map(|worker| worker.join().unwrap())
                .fold([0u64; 9], |mut total, part| {
                    for (left, right) in total.iter_mut().zip(part) {
                        *left += right;
                    }
                    total
                })
        });
        assert_eq!(
            counts,
            [
                23_294_460, // high card
                58_627_800, // pair
                31_433_400, // two pair
                6_461_620,  // three of a kind
                6_180_020,  // straight
                4_047_644,  // flush
                3_473_184,  // full house
                224_848,    // four of a kind
                41_584,     // straight flush
            ]
        );
    }
}
