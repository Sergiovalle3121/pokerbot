//! Low-overhead streaming adapter for independent evaluator validation.
//!
//! Input (stdin): one seven-card hand per line, e.g. `As Ks Qs Js Ts 2d 3c`.
//! Output (stdout): `<category-id>\t<category>\t<five comma-separated kickers>`.

use poker_engine::{evaluate_seven, Card, HandCategory};
use std::io::{self, BufRead, BufWriter, Write};

fn main() -> Result<(), Box<dyn std::error::Error>> {
    let stdin = io::stdin();
    let stdout = io::stdout();
    let mut output = BufWriter::with_capacity(64 * 1024, stdout.lock());
    for line in stdin.lock().lines() {
        let line = line?;
        if line.trim().is_empty() {
            continue;
        }
        writeln!(output, "{}", evaluate_line(&line))?;
    }
    output.flush()?;
    Ok(())
}

fn evaluate_line(line: &str) -> String {
    let tokens: Vec<&str> = line.split_whitespace().collect();
    if tokens.len() != 7 {
        return format!("ERR\texpected 7 cards, received {}", tokens.len());
    }
    let mut cards = Vec::with_capacity(7);
    for token in tokens {
        match Card::parse(token) {
            Some(card) => cards.push(card),
            None => return format!("ERR\tinvalid card code: {token}"),
        }
    }
    match evaluate_seven(&cards) {
        Ok(value) => {
            let kickers = value
                .kickers
                .iter()
                .map(u8::to_string)
                .collect::<Vec<_>>()
                .join(",");
            format!(
                "{}\t{}\t{kickers}",
                value.category as u8,
                category_name(value.category)
            )
        }
        Err(error) => format!("ERR\t{error}"),
    }
}

fn category_name(category: HandCategory) -> &'static str {
    match category {
        HandCategory::HighCard => "high_card",
        HandCategory::Pair => "pair",
        HandCategory::TwoPair => "two_pair",
        HandCategory::ThreeOfAKind => "three_of_a_kind",
        HandCategory::Straight => "straight",
        HandCategory::Flush => "flush",
        HandCategory::FullHouse => "full_house",
        HandCategory::FourOfAKind => "four_of_a_kind",
        HandCategory::StraightFlush => "straight_flush",
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn smoke_test_stream_format() {
        assert_eq!(
            evaluate_line("As Ks Qs Js Ts 2d 3c"),
            "8\tstraight_flush\t12,0,0,0,0"
        );
        assert!(evaluate_line("As As Qs Js Ts 2d 3c").starts_with("ERR\tduplicate card"));
        assert!(evaluate_line("As Ks").starts_with("ERR\texpected 7 cards"));
    }
}
