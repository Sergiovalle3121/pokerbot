use serde::{Deserialize, Serialize};
use std::fmt;

#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash, PartialOrd, Ord, Serialize, Deserialize)]
#[serde(transparent)]
pub struct Card(pub u8);

impl Card {
    pub fn new(rank: Rank, suit: Suit) -> Self {
        Self((suit as u8) * 13 + rank as u8)
    }

    pub fn from_index(index: u8) -> Option<Self> {
        (index < 52).then_some(Self(index))
    }

    pub fn index(self) -> u8 {
        self.0
    }

    pub fn rank(self) -> Rank {
        Rank::from_index(self.0 % 13).expect("a Card always contains a valid rank")
    }

    pub fn suit(self) -> Suit {
        Suit::from_index(self.0 / 13).expect("a Card always contains a valid suit")
    }

    pub fn code(self) -> String {
        format!("{}{}", self.rank().symbol(), self.suit().symbol())
    }

    pub fn parse(code: &str) -> Option<Self> {
        let mut chars = code.chars();
        let rank = Rank::from_symbol(chars.next()?)?;
        let suit = Suit::from_symbol(chars.next()?)?;
        if chars.next().is_some() {
            return None;
        }
        Some(Self::new(rank, suit))
    }
}

impl fmt::Display for Card {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(&self.code())
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash, PartialOrd, Ord, Serialize, Deserialize)]
#[repr(u8)]
pub enum Rank {
    Two = 0,
    Three = 1,
    Four = 2,
    Five = 3,
    Six = 4,
    Seven = 5,
    Eight = 6,
    Nine = 7,
    Ten = 8,
    Jack = 9,
    Queen = 10,
    King = 11,
    Ace = 12,
}

impl Rank {
    pub fn from_index(value: u8) -> Option<Self> {
        Some(match value {
            0 => Self::Two,
            1 => Self::Three,
            2 => Self::Four,
            3 => Self::Five,
            4 => Self::Six,
            5 => Self::Seven,
            6 => Self::Eight,
            7 => Self::Nine,
            8 => Self::Ten,
            9 => Self::Jack,
            10 => Self::Queen,
            11 => Self::King,
            12 => Self::Ace,
            _ => return None,
        })
    }

    fn from_symbol(value: char) -> Option<Self> {
        Some(match value.to_ascii_uppercase() {
            '2' => Self::Two,
            '3' => Self::Three,
            '4' => Self::Four,
            '5' => Self::Five,
            '6' => Self::Six,
            '7' => Self::Seven,
            '8' => Self::Eight,
            '9' => Self::Nine,
            'T' => Self::Ten,
            'J' => Self::Jack,
            'Q' => Self::Queen,
            'K' => Self::King,
            'A' => Self::Ace,
            _ => return None,
        })
    }

    fn symbol(self) -> char {
        match self {
            Self::Two => '2',
            Self::Three => '3',
            Self::Four => '4',
            Self::Five => '5',
            Self::Six => '6',
            Self::Seven => '7',
            Self::Eight => '8',
            Self::Nine => '9',
            Self::Ten => 'T',
            Self::Jack => 'J',
            Self::Queen => 'Q',
            Self::King => 'K',
            Self::Ace => 'A',
        }
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash, PartialOrd, Ord, Serialize, Deserialize)]
#[repr(u8)]
pub enum Suit {
    Clubs = 0,
    Diamonds = 1,
    Hearts = 2,
    Spades = 3,
}

impl Suit {
    pub fn from_index(value: u8) -> Option<Self> {
        Some(match value {
            0 => Self::Clubs,
            1 => Self::Diamonds,
            2 => Self::Hearts,
            3 => Self::Spades,
            _ => return None,
        })
    }

    fn from_symbol(value: char) -> Option<Self> {
        Some(match value.to_ascii_lowercase() {
            'c' => Self::Clubs,
            'd' => Self::Diamonds,
            'h' => Self::Hearts,
            's' => Self::Spades,
            _ => return None,
        })
    }

    fn symbol(self) -> char {
        match self {
            Self::Clubs => 'c',
            Self::Diamonds => 'd',
            Self::Hearts => 'h',
            Self::Spades => 's',
        }
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash, PartialOrd, Ord, Serialize, Deserialize)]
#[repr(u8)]
pub enum HandCategory {
    HighCard = 0,
    Pair = 1,
    TwoPair = 2,
    ThreeOfAKind = 3,
    Straight = 4,
    Flush = 5,
    FullHouse = 6,
    FourOfAKind = 7,
    StraightFlush = 8,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash, Serialize, Deserialize)]
pub struct HandValue {
    pub category: HandCategory,
    /// Rank indexes in comparison order. Unused entries are zero.
    pub kickers: [u8; 5],
}

impl HandValue {
    fn comparison_key(self) -> u32 {
        let mut key = (self.category as u32) << 20;
        for (index, rank) in self.kickers.into_iter().enumerate() {
            key |= (rank as u32) << (16usize.saturating_sub(index * 4));
        }
        key
    }
}

impl Ord for HandValue {
    fn cmp(&self, other: &Self) -> std::cmp::Ordering {
        self.comparison_key().cmp(&other.comparison_key())
    }
}

impl PartialOrd for HandValue {
    fn partial_cmp(&self, other: &Self) -> Option<std::cmp::Ordering> {
        Some(self.cmp(other))
    }
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub enum EvaluationError {
    WrongCardCount(usize),
    InvalidCard(u8),
    DuplicateCard(Card),
}

impl fmt::Display for EvaluationError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::WrongCardCount(n) => write!(f, "expected 5 to 7 cards, received {n}"),
            Self::InvalidCard(card) => write!(f, "invalid card index {card}"),
            Self::DuplicateCard(card) => write!(f, "duplicate card {card}"),
        }
    }
}

impl std::error::Error for EvaluationError {}

pub fn evaluate_seven(cards: &[Card]) -> Result<HandValue, EvaluationError> {
    if cards.len() != 7 {
        return Err(EvaluationError::WrongCardCount(cards.len()));
    }
    evaluate_best(cards)
}

/// Evaluates every five-card subset.  The fixed upper bound (21 subsets for
/// seven cards) keeps the implementation small and makes correctness easy to
/// verify against independent evaluators.
pub fn evaluate_best(cards: &[Card]) -> Result<HandValue, EvaluationError> {
    if !(5..=7).contains(&cards.len()) {
        return Err(EvaluationError::WrongCardCount(cards.len()));
    }
    let mut seen = 0u64;
    for card in cards {
        if card.0 >= 52 {
            return Err(EvaluationError::InvalidCard(card.0));
        }
        let bit = 1u64 << card.0;
        if seen & bit != 0 {
            return Err(EvaluationError::DuplicateCard(*card));
        }
        seen |= bit;
    }

    let mut best = None;
    for a in 0..cards.len() - 4 {
        for b in a + 1..cards.len() - 3 {
            for c in b + 1..cards.len() - 2 {
                for d in c + 1..cards.len() - 1 {
                    for e in d + 1..cards.len() {
                        let value =
                            evaluate_five([cards[a], cards[b], cards[c], cards[d], cards[e]]);
                        best = Some(best.map_or(value, |current: HandValue| current.max(value)));
                    }
                }
            }
        }
    }
    Ok(best.expect("at least one five-card subset"))
}

fn evaluate_five(cards: [Card; 5]) -> HandValue {
    let mut counts = [0u8; 13];
    let mut ranks_desc = [0u8; 5];
    for (index, card) in cards.into_iter().enumerate() {
        let rank = card.0 % 13;
        counts[rank as usize] += 1;
        ranks_desc[index] = rank;
    }
    ranks_desc.sort_unstable_by(|a, b| b.cmp(a));

    let flush = cards.iter().all(|card| card.suit() == cards[0].suit());
    let straight_high = straight_high(&counts);
    if flush {
        if let Some(high) = straight_high {
            return HandValue {
                category: HandCategory::StraightFlush,
                kickers: [high, 0, 0, 0, 0],
            };
        }
    }

    let mut groups: Vec<(u8, u8)> = counts
        .iter()
        .enumerate()
        .filter_map(|(rank, count)| (*count > 0).then_some((*count, rank as u8)))
        .collect();
    groups.sort_unstable_by(|a, b| b.cmp(a));

    if groups[0].0 == 4 {
        return HandValue {
            category: HandCategory::FourOfAKind,
            kickers: [groups[0].1, groups[1].1, 0, 0, 0],
        };
    }
    if groups[0].0 == 3 && groups[1].0 == 2 {
        return HandValue {
            category: HandCategory::FullHouse,
            kickers: [groups[0].1, groups[1].1, 0, 0, 0],
        };
    }
    if flush {
        return HandValue {
            category: HandCategory::Flush,
            kickers: ranks_desc,
        };
    }
    if let Some(high) = straight_high {
        return HandValue {
            category: HandCategory::Straight,
            kickers: [high, 0, 0, 0, 0],
        };
    }
    if groups[0].0 == 3 {
        let mut kickers: Vec<u8> = groups
            .iter()
            .filter(|(count, _)| *count == 1)
            .map(|(_, rank)| *rank)
            .collect();
        kickers.sort_unstable_by(|a, b| b.cmp(a));
        return HandValue {
            category: HandCategory::ThreeOfAKind,
            kickers: [groups[0].1, kickers[0], kickers[1], 0, 0],
        };
    }

    let mut pairs: Vec<u8> = groups
        .iter()
        .filter(|(count, _)| *count == 2)
        .map(|(_, rank)| *rank)
        .collect();
    pairs.sort_unstable_by(|a, b| b.cmp(a));
    if pairs.len() >= 2 {
        let kicker = groups
            .iter()
            .filter(|(count, _)| *count == 1)
            .map(|(_, rank)| *rank)
            .max()
            .expect("a five-card two-pair hand has a kicker");
        return HandValue {
            category: HandCategory::TwoPair,
            kickers: [pairs[0], pairs[1], kicker, 0, 0],
        };
    }
    if pairs.len() == 1 {
        let mut kickers: Vec<u8> = groups
            .iter()
            .filter(|(count, _)| *count == 1)
            .map(|(_, rank)| *rank)
            .collect();
        kickers.sort_unstable_by(|a, b| b.cmp(a));
        return HandValue {
            category: HandCategory::Pair,
            kickers: [pairs[0], kickers[0], kickers[1], kickers[2], 0],
        };
    }
    HandValue {
        category: HandCategory::HighCard,
        kickers: ranks_desc,
    }
}

fn straight_high(counts: &[u8; 13]) -> Option<u8> {
    for high in (4usize..=12).rev() {
        if (high - 4..=high).all(|rank| counts[rank] > 0) {
            return Some(high as u8);
        }
    }
    // Wheel: A-2-3-4-5. Rank index 3 represents the five.
    (counts[12] > 0 && (0..=3).all(|rank| counts[rank] > 0)).then_some(3)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn cards(value: &str) -> Vec<Card> {
        value
            .split_whitespace()
            .map(|c| Card::parse(c).unwrap())
            .collect()
    }

    #[test]
    fn card_round_trip() {
        for index in 0..52 {
            let card = Card(index);
            assert_eq!(Card::parse(&card.code()), Some(card));
        }
    }

    #[test]
    fn ranks_canonical_seven_card_hands() {
        let straight_flush = evaluate_seven(&cards("As Ks Qs Js Ts 2d 3c")).unwrap();
        let quads = evaluate_seven(&cards("Ah Ad Ac As Kd 2c 3h")).unwrap();
        let full_house = evaluate_seven(&cards("Kh Kd Kc 2s 2d Ah Qh")).unwrap();
        let flush = evaluate_seven(&cards("Ah Jh 8h 4h 2h Ks Qd")).unwrap();
        let wheel = evaluate_seven(&cards("As 2d 3c 4h 5s Kd Qd")).unwrap();
        assert_eq!(straight_flush.category, HandCategory::StraightFlush);
        assert!(straight_flush > quads);
        assert!(quads > full_house);
        assert!(full_house > flush);
        assert!(flush > wheel);
        assert_eq!(wheel.category, HandCategory::Straight);
        assert_eq!(wheel.kickers[0], Rank::Five as u8);
    }

    #[test]
    fn detects_duplicates() {
        let result = evaluate_seven(&cards("As As Qs Js Ts 2d 3c"));
        assert!(matches!(result, Err(EvaluationError::DuplicateCard(_))));
    }

    #[test]
    fn covers_remaining_categories_and_kickers() {
        let trips = evaluate_seven(&cards("Ah Ad Ac Ks Qd 8c 2h")).unwrap();
        let two_pair = evaluate_seven(&cards("Ah Ad Kc Ks Qd 8c 2h")).unwrap();
        let pair_ace = evaluate_seven(&cards("Ah Ad Kc Qs Jd 8c 2h")).unwrap();
        let pair_king = evaluate_seven(&cards("Kh Kd Ac Qs Jd 8c 2h")).unwrap();
        let high = evaluate_seven(&cards("Ah Kd Qc 9s 7d 4c 2h")).unwrap();
        assert_eq!(trips.category, HandCategory::ThreeOfAKind);
        assert_eq!(two_pair.category, HandCategory::TwoPair);
        assert_eq!(pair_ace.category, HandCategory::Pair);
        assert_eq!(high.category, HandCategory::HighCard);
        assert!(trips > two_pair);
        assert!(two_pair > pair_ace);
        assert!(pair_ace > pair_king);
        assert!(pair_king > high);
    }
}
