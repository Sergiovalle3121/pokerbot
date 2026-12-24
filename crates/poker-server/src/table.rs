//! What everyone at the table can see, rebuilt from the engine's public events.
//!
//! The tracker turns the event stream into the frames a client plays back
//! between two human decisions. It reads nothing private except the cards of
//! the people at the table, and a frame leaves with those of one person at most:
//! whoever plays alone at this screen, or whoever asks for it from their own.

use std::collections::VecDeque;

use poker_engine::{
    ActionRecord, Card, HandCategory, HandValue, PlayerAction, Rank, ReplayEvent, Street, Suit,
    Tournament,
};

use crate::model::{
    ActionLogView, CardView, EliminationView, HandResultView, SeatStatusView, SeatView,
    ShownHandView, StreetView, TableFrame, WinnerView,
};

const LOG_LENGTH: usize = 50;

/// Chips the way people read them: 12,500.
fn chips(amount: u64) -> String {
    let digits = amount.to_string();
    let mut text = String::with_capacity(digits.len() + digits.len() / 3);
    for (index, digit) in digits.chars().enumerate() {
        if index > 0 && (digits.len() - index).is_multiple_of(3) {
            text.push(',');
        }
        text.push(digit);
    }
    text
}

struct TrackedSeat {
    name: String,
    is_human: bool,
    stack: u64,
    /// Chips put in on this street, and in the whole hand.
    bet: u64,
    invested: u64,
    status: SeatStatusView,
    last_action: Option<String>,
    place: Option<usize>,
    prize: Option<u64>,
}

/// One step of the table, kept with the cards that each person held while it
/// happened. Those stay here: [`Self::seen_by`] is the only way out.
pub(crate) struct DealtFrame {
    frame: TableFrame,
    cards: Vec<(usize, [Card; 2])>,
}

impl DealtFrame {
    /// The frame as one person may see it, with their own cards, or as anybody may.
    pub fn seen_by(&self, seat: Option<usize>) -> TableFrame {
        let mut frame = self.frame.clone();
        let own = seat.and_then(|seat| self.cards.iter().find(|(owner, _)| *owner == seat));
        if let Some((owner, cards)) = own {
            frame.seats[*owner].cards = Some(cards.iter().copied().map(card_view).collect());
        }
        frame
    }
}

pub(crate) struct TableTracker {
    seats: Vec<TrackedSeat>,
    /// Engine events already shown.
    seen: usize,
    hand: u64,
    level: usize,
    street: StreetView,
    button: usize,
    board: Vec<Card>,
    pot: u64,
    current_bet: u64,
    logs: VecDeque<ActionLogView>,
    new_logs: Vec<ActionLogView>,
    log_count: u64,
    /// Frames since they were last taken.
    frames: Vec<DealtFrame>,
    /// Whether a person is still playing. What the bots do among themselves
    /// afterwards leaves no frames.
    watched: bool,
    /// The person at the screen, when there is exactly one. Messages address
    /// them directly and frames may include their cards.
    viewer: Option<usize>,
}

impl TableTracker {
    /// For people who share this screen.
    pub fn new(tournament: &Tournament, humans: &[usize]) -> Self {
        let viewer = match humans {
            [only] => Some(*only),
            _ => None,
        };
        Self::with_viewer(tournament, humans, viewer)
    }

    /// Without a `viewer` the messages address nobody: each person reads them
    /// from their own screen and takes their frames with [`DealtFrame::seen_by`].
    pub fn with_viewer(tournament: &Tournament, humans: &[usize], viewer: Option<usize>) -> Self {
        let seats = tournament
            .players
            .iter()
            .map(|player| TrackedSeat {
                name: player.name.clone(),
                is_human: humans.contains(&player.seat),
                stack: player.stack,
                bet: 0,
                invested: 0,
                status: SeatStatusView::Active,
                last_action: None,
                place: None,
                prize: None,
            })
            .collect();
        Self {
            seats,
            seen: 0,
            hand: 0,
            level: 0,
            street: StreetView::Preflop,
            button: 0,
            board: Vec::new(),
            pot: 0,
            current_bet: 0,
            logs: VecDeque::new(),
            new_logs: Vec::new(),
            log_count: 0,
            frames: Vec::new(),
            watched: !humans.is_empty(),
            viewer,
        }
    }

    /// Consumes what happened since the last call. It must run after every
    /// engine step, while the finished hand is still the engine's latest one.
    pub fn follow(&mut self, tournament: &Tournament) {
        let events = tournament.public_events(self.seen);
        self.seen = tournament.event_count();
        let mut events = events.iter().peekable();
        while let Some(event) = events.next() {
            match event {
                ReplayEvent::HandStarted {
                    hand_number,
                    level_index,
                    button,
                    small_blind,
                    big_blind,
                    ..
                } => {
                    self.start_hand(*hand_number, *level_index, *button);
                    self.log(
                        format!(
                            "Mano {hand_number} · ciegas {}/{}",
                            chips(*small_blind),
                            chips(*big_blind)
                        ),
                        None,
                    );
                }
                ReplayEvent::ForcedBet {
                    seat,
                    amount,
                    label,
                    ..
                } => {
                    self.pay(*seat, *amount);
                    self.pot += amount;
                    let bet = self.seats[*seat].bet;
                    self.current_bet = self.current_bet.max(bet);
                    self.seats[*seat].last_action = Some(blind_name(label).to_owned());
                    if !matches!(events.peek(), Some(ReplayEvent::ForcedBet { .. })) {
                        let message = self.latest_message();
                        self.push_frame(tournament, None, message, None);
                    }
                }
                ReplayEvent::Action { record, .. } => {
                    let message = self.act(record);
                    let tone = matches!(record.action, PlayerAction::Fold).then_some("warning");
                    self.log(message.clone(), tone);
                    self.push_frame(tournament, Some(record.seat), message, None);
                }
                ReplayEvent::BoardDealt { street, cards, .. } => {
                    let message = self.deal(*street, cards);
                    self.log(message.clone(), None);
                    self.push_frame(tournament, None, message, None);
                }
                ReplayEvent::HandEnded { .. } => {
                    let (message, result) = self.finish_hand(tournament);
                    self.push_frame(tournament, None, message, Some(result));
                }
                ReplayEvent::TournamentEnded { placements } => {
                    for (seat, place, prize) in placements {
                        self.seats[*seat].place = Some(*place);
                        self.seats[*seat].prize = Some(*prize);
                        if *place == 1 {
                            self.seats[*seat].status = SeatStatusView::Active;
                            let message = self.say(*seat, "Ganas el torneo", "gana el torneo");
                            self.log(message, Some("success"));
                        }
                    }
                }
                ReplayEvent::TournamentStarted { .. }
                | ReplayEvent::HoleCardsDealt { .. }
                | ReplayEvent::PotAwarded { .. }
                | ReplayEvent::PlayersEliminated { .. } => {}
            }
        }
    }

    /// What the screen that everyone shares plays back.
    pub fn take_frames(&mut self) -> Vec<TableFrame> {
        let viewer = self.viewer;
        let frames = self.take_dealt_frames();
        frames.iter().map(|frame| frame.seen_by(viewer)).collect()
    }

    pub fn take_dealt_frames(&mut self) -> Vec<DealtFrame> {
        std::mem::take(&mut self.frames)
    }

    /// What the last thing that happened was, in words.
    pub fn latest_message(&self) -> String {
        self.logs
            .back()
            .map(|entry| entry.text.clone())
            .unwrap_or_default()
    }

    /// Whose turn it is, for a person.
    pub fn turn_message(&self, seat: usize) -> String {
        if self.viewer == Some(seat) {
            "Tu turno".to_owned()
        } else {
            format!("Turno de {}", self.seats[seat].name)
        }
    }

    pub fn hand(&self) -> u64 {
        self.hand
    }

    pub fn level(&self) -> usize {
        self.level
    }

    pub fn street(&self) -> StreetView {
        self.street
    }

    pub fn button(&self) -> usize {
        self.button
    }

    pub fn pot(&self) -> u64 {
        self.pot
    }

    pub fn board(&self) -> Vec<CardView> {
        self.board.iter().copied().map(card_view).collect()
    }

    /// Newest first.
    pub fn logs(&self) -> Vec<ActionLogView> {
        self.logs.iter().rev().cloned().collect()
    }

    /// Public seats, plus the cards of the one person allowed to see them.
    pub fn seats(&self, private: Option<(usize, [Card; 2])>) -> Vec<SeatView> {
        self.seats
            .iter()
            .enumerate()
            .map(|(index, seat)| SeatView {
                seat: index,
                name: seat.name.clone(),
                stack: seat.stack,
                bet: seat.bet,
                status: seat.status,
                is_human: seat.is_human,
                is_dealer: index == self.button,
                cards: private
                    .filter(|(owner, _)| *owner == index)
                    .map(|(_, cards)| cards.into_iter().map(card_view).collect()),
                last_action: seat.last_action.clone(),
                place: seat.place,
                prize: seat.prize,
            })
            .collect()
    }

    fn start_hand(&mut self, hand: u64, level: usize, button: usize) {
        self.hand = hand;
        self.level = level;
        self.button = button;
        self.street = StreetView::Preflop;
        self.board.clear();
        self.pot = 0;
        self.current_bet = 0;
        for seat in &mut self.seats {
            seat.bet = 0;
            seat.invested = 0;
            seat.last_action = None;
            if seat.status != SeatStatusView::Out {
                seat.status = SeatStatusView::Active;
            }
        }
    }

    fn pay(&mut self, seat: usize, amount: u64) {
        let seat = &mut self.seats[seat];
        seat.stack = seat.stack.saturating_sub(amount);
        seat.bet += amount;
        seat.invested += amount;
        if seat.stack == 0 {
            seat.status = SeatStatusView::AllIn;
        }
    }

    fn act(&mut self, record: &ActionRecord) -> String {
        let index = record.seat;
        let opens = self.current_bet == 0;
        self.pay(index, record.paid);
        self.pot = record.pot_after;
        let all_in = self.seats[index].status == SeatStatusView::AllIn;
        let paid = chips(record.paid);
        let (label, message) = match record.action {
            PlayerAction::Fold => {
                self.seats[index].status = SeatStatusView::Folded;
                (
                    "Se retira".to_owned(),
                    self.say(index, "Te retiras", "se retira"),
                )
            }
            PlayerAction::Check => ("Pasa".to_owned(), self.say(index, "Pasas", "pasa")),
            PlayerAction::Call if all_in => (
                "All-in".to_owned(),
                self.say(
                    index,
                    &format!("Igualas {paid} y quedas all-in"),
                    &format!("iguala {paid} y queda all-in"),
                ),
            ),
            PlayerAction::Call => (
                format!("Iguala {paid}"),
                self.say(index, &format!("Igualas {paid}"), &format!("iguala {paid}")),
            ),
            PlayerAction::RaiseTo(total) => {
                let total = chips(total);
                let (label, you, they) = if all_in {
                    ("All-in".to_owned(), "Vas all-in:", "va all-in:")
                } else if opens {
                    (format!("Apuesta {total}"), "Apuestas", "apuesta")
                } else {
                    (format!("Sube a {total}"), "Subes a", "sube a")
                };
                let message =
                    self.say(index, &format!("{you} {total}"), &format!("{they} {total}"));
                (label, message)
            }
        };
        self.current_bet = self.current_bet.max(record.bet_to);
        self.seats[index].last_action = Some(label);
        message
    }

    fn deal(&mut self, street: Street, cards: &[Card]) -> String {
        self.street = street_view(street);
        self.board.extend(cards);
        self.current_bet = 0;
        for seat in &mut self.seats {
            seat.bet = 0;
            if seat.status == SeatStatusView::Active {
                seat.last_action = None;
            }
        }
        let name = match street {
            Street::Flop => "Flop",
            Street::Turn => "Turn",
            Street::River => "River",
            Street::Preflop | Street::Complete => "Mesa",
        };
        let cards: Vec<String> = cards.iter().map(|card| card_text(*card)).collect();
        format!("{name}: {}", cards.join(" "))
    }

    fn finish_hand(&mut self, tournament: &Tournament) -> (String, HandResultView) {
        let Some(result) = tournament.last_hand_result() else {
            unreachable!("the tracker runs after every engine step");
        };
        // What the biggest bettor put in beyond everyone else was never matched:
        // it goes back to them and was not won.
        let mut invested: Vec<u64> = self.seats.iter().map(|seat| seat.invested).collect();
        invested.sort_unstable();
        let matched = invested[invested.len() - 2];
        let mut winners = Vec::new();
        for player in &tournament.players {
            let tracked = &mut self.seats[player.seat];
            let returned = tracked.invested.saturating_sub(matched);
            let amount = player.stack.saturating_sub(tracked.stack + returned);
            tracked.stack = player.stack;
            if amount > 0 {
                winners.push(WinnerView {
                    seat: player.seat,
                    amount,
                    hand: None,
                });
            }
        }
        winners.sort_by_key(|winner| std::cmp::Reverse(winner.amount));
        let shown = tournament.shown_hands();
        let won = |seat: usize| winners.iter().any(|winner| winner.seat == seat);
        let hands: Vec<_> = shown
            .iter()
            .map(|hand| (hand.value, won(hand.seat)))
            .collect();
        let names = hand_names(&hands);
        for winner in &mut winners {
            let index = shown.iter().position(|hand| hand.seat == winner.seat);
            winner.hand = index.map(|index| names[index].clone());
        }
        self.street = StreetView::Showdown;
        self.pot = 0;
        for seat in &mut self.seats {
            seat.bet = 0;
        }

        let mut messages = Vec::new();
        for winner in &winners {
            let amount = chips(winner.amount);
            let with = winner
                .hand
                .as_ref()
                .map(|hand| format!(" con {hand}"))
                .unwrap_or_default();
            messages.push(self.say(
                winner.seat,
                &format!("Ganas {amount}{with}"),
                &format!("gana {amount}{with}"),
            ));
        }
        for message in &messages {
            self.log(message.clone(), Some("success"));
        }
        let mut eliminated = Vec::new();
        for seat in &result.eliminated {
            let player = &tournament.players[*seat];
            let place = player.place.unwrap_or(tournament.players.len());
            self.seats[*seat].status = SeatStatusView::Out;
            self.seats[*seat].place = Some(place);
            let message = self.say(
                *seat,
                &format!("Terminas en {place}.º lugar"),
                &format!("termina en {place}.º lugar"),
            );
            self.log(message, Some("warning"));
            eliminated.push(EliminationView {
                seat: *seat,
                place,
                prize: prize_of(tournament, place),
            });
        }
        let shown = shown
            .iter()
            .zip(names)
            .map(|(hand, name)| ShownHandView {
                seat: hand.seat,
                cards: hand.cards.into_iter().map(card_view).collect(),
                hand: name,
            })
            .collect();
        (
            messages.join(" · "),
            HandResultView {
                winners,
                shown,
                eliminated,
            },
        )
    }

    fn say(&self, seat: usize, you: &str, they: &str) -> String {
        if self.viewer == Some(seat) {
            you.to_owned()
        } else {
            format!("{} {they}", self.seats[seat].name)
        }
    }

    fn log(&mut self, text: String, tone: Option<&'static str>) {
        self.log_count += 1;
        let entry = ActionLogView {
            id: format!("{}-{}", self.hand, self.log_count),
            hand: self.hand,
            text,
            tone,
        };
        if self.logs.len() == LOG_LENGTH {
            self.logs.pop_front();
        }
        self.logs.push_back(entry.clone());
        self.new_logs.push(entry);
    }

    fn push_frame(
        &mut self,
        tournament: &Tournament,
        acting_seat: Option<usize>,
        message: String,
        result: Option<HandResultView>,
    ) {
        let logs = std::mem::take(&mut self.new_logs);
        if !self.watched {
            return;
        }
        let people = self
            .seats
            .iter()
            .enumerate()
            .filter(|(_, seat)| seat.is_human);
        let cards = people
            .filter_map(|(seat, _)| Some((seat, tournament.own_cards(seat)?)))
            .collect();
        let frame = TableFrame {
            hand_index: self.hand,
            level_index: self.level,
            street: self.street,
            button_seat: self.button,
            acting_seat,
            pot: self.pot,
            board: self.board(),
            seats: self.seats(None),
            message,
            logs,
            result,
        };
        self.frames.push(DealtFrame { frame, cards });
        self.watched = self
            .seats
            .iter()
            .any(|seat| seat.is_human && seat.status != SeatStatusView::Out);
    }
}

fn prize_of(tournament: &Tournament, place: usize) -> u64 {
    place
        .checked_sub(1)
        .and_then(|index| tournament.config.payouts.get(index))
        .copied()
        .unwrap_or(0)
}

fn blind_name(label: &str) -> &'static str {
    if label.contains("small") {
        "Ciega chica"
    } else if label.contains("big") {
        "Ciega grande"
    } else {
        "Ante"
    }
}

pub(crate) fn street_view(street: Street) -> StreetView {
    match street {
        Street::Preflop => StreetView::Preflop,
        Street::Flop => StreetView::Flop,
        Street::Turn => StreetView::Turn,
        Street::River => StreetView::River,
        Street::Complete => StreetView::Showdown,
    }
}

pub(crate) fn card_view(card: Card) -> CardView {
    let rank = match card.rank() {
        Rank::Two => "2",
        Rank::Three => "3",
        Rank::Four => "4",
        Rank::Five => "5",
        Rank::Six => "6",
        Rank::Seven => "7",
        Rank::Eight => "8",
        Rank::Nine => "9",
        Rank::Ten => "10",
        Rank::Jack => "J",
        Rank::Queen => "Q",
        Rank::King => "K",
        Rank::Ace => "A",
    };
    let suit = match card.suit() {
        Suit::Spades => "♠",
        Suit::Hearts => "♥",
        Suit::Diamonds => "♦",
        Suit::Clubs => "♣",
    };
    CardView {
        rank: rank.to_owned(),
        suit,
    }
}

fn card_text(card: Card) -> String {
    let view = card_view(card);
    format!("{}{}", view.rank, view.suit)
}

/// Spanish name of a rank, one and several.
const RANK_NAMES: [(&str, &str); 13] = [
    ("dos", "doses"),
    ("tres", "treses"),
    ("cuatro", "cuatros"),
    ("cinco", "cincos"),
    ("seis", "seises"),
    ("siete", "sietes"),
    ("ocho", "ochos"),
    ("nueve", "nueves"),
    ("diez", "dieces"),
    ("jota", "jotas"),
    ("reina", "reinas"),
    ("rey", "reyes"),
    ("as", "ases"),
];
const JACK: u8 = 9;
const QUEEN: u8 = 10;
const ACE: u8 = 12;

pub(crate) fn hand_name(value: HandValue) -> String {
    let one = |index: usize| RANK_NAMES[usize::from(value.kickers[index])].0;
    let many = |index: usize| RANK_NAMES[usize::from(value.kickers[index])].1;
    // "al as", "al rey", but "a la reina" and "a la jota".
    let up_to = |index: usize| match value.kickers[index] {
        JACK | QUEEN => format!("a la {}", one(index)),
        _ => format!("al {}", one(index)),
    };
    match value.category {
        HandCategory::HighCard => format!("carta alta: {}", one(0)),
        HandCategory::Pair => format!("par de {}", many(0)),
        HandCategory::TwoPair => format!("doble par: {} y {}", many(0), many(1)),
        HandCategory::ThreeOfAKind => format!("trío de {}", many(0)),
        HandCategory::Straight => format!("escalera {}", up_to(0)),
        HandCategory::Flush => format!("color {}", up_to(0)),
        HandCategory::FullHouse => format!("full de {} con {}", many(0), many(1)),
        HandCategory::FourOfAKind => format!("póker de {}", many(0)),
        HandCategory::StraightFlush if value.kickers[0] == ACE => "escalera real".to_owned(),
        HandCategory::StraightFlush => format!("escalera de color {}", up_to(0)),
    }
}

/// Names of the hands shown together, each with whether it won chips. When a
/// winner and somebody else would read the same, the kickers that decide follow.
fn hand_names(hands: &[(HandValue, bool)]) -> Vec<String> {
    let names: Vec<String> = hands.iter().map(|(value, _)| hand_name(*value)).collect();
    let mut complete = names.clone();
    for ((value, _), name) in hands.iter().zip(&mut complete) {
        let alike: Vec<&(HandValue, bool)> = (hands.iter().zip(&names))
            .filter(|(_, other)| *other == name)
            .map(|(hand, _)| hand)
            .collect();
        if !alike.iter().any(|(_, won)| *won) {
            continue;
        }
        let decisive = alike.iter().flat_map(|(one, _)| {
            let differs = move |(other, _): &&(HandValue, bool)| {
                (0..one.kickers.len()).find(|index| one.kickers[*index] != other.kickers[*index])
            };
            alike.iter().filter_map(differs)
        });
        let (Some(from), Some(to)) = (decisive.clone().min(), decisive.max()) else {
            continue;
        };
        let kickers: Vec<&str> = value.kickers[from..=to]
            .iter()
            .map(|rank| RANK_NAMES[usize::from(*rank)].0)
            .collect();
        *name += &match kickers.as_slice() {
            [kicker] => format!(", kicker {kicker}"),
            [first @ .., last] => format!(", kickers {} y {last}", first.join(", ")),
            [] => unreachable!("the range holds at least one kicker"),
        };
    }
    complete
}

#[cfg(test)]
mod tests {
    use poker_engine::{
        evaluate_seven, BaselineBot, BaselineStyle, Bot, SeatState, TournamentConfig,
        TournamentStatus,
    };

    use super::*;

    #[test]
    fn chips_are_grouped_in_thousands() {
        let written = [0, 20, 999, 1_000, 12_500, 1_234_567].map(chips);
        assert_eq!(written, ["0", "20", "999", "1,000", "12,500", "1,234,567"]);
    }

    fn tournament(seed: u64) -> Tournament {
        let names = ["Ana", "Beto", "Caro", "Dani", "Eva", "Fer"];
        let names = names.map(str::to_owned).to_vec();
        Tournament::new(TournamentConfig::default(), names, seed).unwrap()
    }

    /// Plays a whole tournament with scripted bots, calling `check` before
    /// every decision and `step` after every change.
    fn play(
        tournament: &mut Tournament,
        styles: [BaselineStyle; 6],
        table: &mut TableTracker,
        mut check: impl FnMut(&Tournament, &TableTracker),
        mut step: impl FnMut(&Tournament, &mut TableTracker),
    ) {
        let mut bots: Vec<BaselineBot> = styles
            .into_iter()
            .enumerate()
            .map(|(seat, style)| BaselineBot::new(style, 31 + seat as u64))
            .collect();
        while tournament.status != TournamentStatus::Complete {
            if tournament.status != TournamentStatus::HandInProgress {
                tournament.start_next_hand().unwrap();
                table.follow(tournament);
                step(tournament, table);
            }
            if let Some(seat) = tournament.current_actor() {
                check(tournament, table);
                let decision = bots[seat].decide(&tournament.observation(seat).unwrap());
                tournament.apply_decision(seat, &decision).unwrap();
                table.follow(tournament);
                step(tournament, table);
            }
        }
    }

    const MIXED: [BaselineStyle; 6] = [
        BaselineStyle::Tag,
        BaselineStyle::Lag,
        BaselineStyle::Nit,
        BaselineStyle::CallingStation,
        BaselineStyle::Random,
        BaselineStyle::Shove,
    ];

    #[test]
    fn the_table_always_matches_the_engine() {
        for seed in 0..12 {
            let mut game = tournament(seed);
            let mut table = TableTracker::new(&game, &[0]);
            play(
                &mut game,
                MIXED,
                &mut table,
                |game, table| {
                    let actor = game.current_actor().unwrap();
                    let seen = game.observation(actor).unwrap();
                    assert_eq!(table.hand(), seen.hand_number);
                    assert_eq!(table.street(), street_view(seen.street));
                    assert_eq!(table.button(), seen.button);
                    assert_eq!(table.pot(), seen.pot);
                    let board: Vec<CardView> = seen.board.iter().copied().map(card_view).collect();
                    assert_eq!(table.board(), board);
                    for (player, seat) in seen.players.iter().zip(table.seats(None)) {
                        assert_eq!(seat.stack, player.stack);
                        assert_eq!(seat.bet, player.street_contribution);
                        assert_eq!(seat.is_dealer, player.is_button);
                        let status = match player.state {
                            SeatState::InHand => SeatStatusView::Active,
                            SeatState::Folded => SeatStatusView::Folded,
                            SeatState::AllIn => SeatStatusView::AllIn,
                            SeatState::Eliminated => SeatStatusView::Out,
                        };
                        assert_eq!(seat.status, status);
                    }
                },
                |game, table| {
                    if game.status != TournamentStatus::HandInProgress {
                        let stacks: u64 = table.seats(None).iter().map(|seat| seat.stack).sum();
                        assert_eq!(stacks, game.total_chips);
                    }
                },
            );
            for (player, seat) in game.players.iter().zip(table.seats(None)) {
                assert_eq!(seat.place, player.place);
                assert_eq!(seat.prize, Some(player.prize));
                assert_eq!(seat.stack, player.stack);
                let winner = player.place == Some(1);
                assert_eq!(seat.status == SeatStatusView::Active, winner);
                if winner {
                    let expected = match player.seat {
                        0 => "Ganas el torneo".to_owned(),
                        _ => format!("{} gana el torneo", player.name),
                    };
                    assert_eq!(table.latest_message(), expected);
                }
            }
        }
    }

    #[test]
    fn frames_tell_the_whole_story_without_private_cards() {
        for people in [vec![0], vec![0, 3]] {
            let mut game = tournament(77);
            let mut table = TableTracker::new(&game, &people);
            let mut frames = Vec::new();
            play(
                &mut game,
                [BaselineStyle::CallingStation; 6],
                &mut table,
                |_, _| {},
                |_, table| frames.extend(table.take_frames()),
            );
            let mut paid_out = 0;
            for frame in &frames {
                for seat in &frame.seats {
                    let alone = people.len() == 1 && seat.seat == people[0];
                    assert_eq!(seat.cards.is_some(), alone, "seat {}", seat.seat);
                }
                let Some(result) = &frame.result else {
                    continue;
                };
                let won: u64 = result.winners.iter().map(|winner| winner.amount).sum();
                assert!(won > 0);
                paid_out += 1;
                for winner in &result.winners {
                    let shown = result.shown.iter().find(|hand| hand.seat == winner.seat);
                    assert_eq!(winner.hand, shown.map(|hand| hand.hand.clone()));
                }
                assert!(result.shown.is_empty() || result.shown.len() > 1);
            }
            // The last frame is the hand that knocked out the last person.
            let last = frames.last().unwrap();
            assert!(last.result.is_some() && paid_out > 1);
            let out = |seat: &SeatView| seat.status == SeatStatusView::Out;
            let gone = last.seats.iter().filter(|seat| seat.is_human).all(out);
            let won = game
                .winner()
                .is_some_and(|winner| people.contains(&winner.seat));
            assert!(gone || won);
        }
    }

    #[test]
    fn an_uncalled_bet_goes_back_and_is_not_won() {
        let mut game = tournament(5);
        let mut table = TableTracker::new(&game, &[0]);
        game.start_next_hand().unwrap();
        table.follow(&game);
        let raiser = game.current_actor().unwrap();
        game.apply_action(raiser, PlayerAction::RaiseTo(300))
            .unwrap();
        table.follow(&game);
        while let Some(seat) = game.current_actor() {
            game.apply_action(seat, PlayerAction::Fold).unwrap();
            table.follow(&game);
        }
        let result = table.take_frames().pop().unwrap().result.unwrap();
        // Blinds of 10 and 20, plus the 20 of the raise that the big blind
        // had already matched.
        let expected = WinnerView {
            seat: raiser,
            amount: 50,
            hand: None,
        };
        assert_eq!(result.winners, [expected]);
        assert!(result.shown.is_empty() && result.eliminated.is_empty());
        assert_eq!(table.seats(None)[raiser].stack, 1_530);
    }

    #[test]
    fn hands_have_spanish_names() {
        let name = |codes: &str| {
            let cards: Vec<Card> = codes
                .split(' ')
                .map(|code| Card::parse(code).unwrap())
                .collect();
            hand_name(evaluate_seven(&cards).unwrap())
        };
        assert_eq!(name("Ah Kd 9c 7s 5h 3d 2c"), "carta alta: as");
        assert_eq!(name("Qh Qd 9c 7s 5h 3d 2c"), "par de reinas");
        assert_eq!(name("Th Td 6c 6s 5h 3d 2c"), "doble par: dieces y seises");
        assert_eq!(name("2h 2d 2c 9s 5h Kd Jc"), "trío de doses");
        assert_eq!(name("Ah 2d 3c 4s 5h Kd Jc"), "escalera al cinco");
        assert_eq!(name("8h 9d Tc Js Qh 2d 2c"), "escalera a la reina");
        assert_eq!(name("Ah 9h 7h 4h 2h Kd Jc"), "color al as");
        assert_eq!(name("Kh Kd Kc 4h 4s 2d Jc"), "full de reyes con cuatros");
        assert_eq!(name("7h 7d 7c 7s 4s 2d Jc"), "póker de sietes");
        assert_eq!(name("9h 8h 7h 6h 5h Kd Jc"), "escalera de color al nueve");
        assert_eq!(name("Ah Kh Qh Jh Th 2d 3c"), "escalera real");
    }

    #[test]
    fn a_kicker_is_named_when_it_decides() {
        let names = |board: &str, hands: &[(&str, bool)]| {
            let hands: Vec<(HandValue, bool)> = hands
                .iter()
                .map(|(hand, won)| {
                    let cards: Vec<Card> = format!("{board} {hand}")
                        .split(' ')
                        .map(|code| Card::parse(code).unwrap())
                        .collect();
                    (evaluate_seven(&cards).unwrap(), *won)
                })
                .collect();
            hand_names(&hands)
        };
        assert_eq!(
            names(
                "4d Ks 8s 5c 8h",
                &[("Kd Td", false), ("Kh Qs", true), ("Ac Jc", false)]
            ),
            [
                "doble par: reyes y ochos, kicker diez",
                "doble par: reyes y ochos, kicker reina",
                "par de ochos",
            ]
        );
        // Both play the same five cards, so nothing decides.
        assert_eq!(
            names("Ah Kd 9c 7s 5h", &[("Kc 3d", true), ("Kh 2c", true)]),
            ["par de reyes", "par de reyes"]
        );
        // The two pairs of eights differ, but neither of them won.
        assert_eq!(
            names(
                "8h 8d 5c 3s 2h",
                &[("5h 4c", true), ("Kd 9c", false), ("Qs Jd", false)]
            ),
            ["doble par: ochos y cincos", "par de ochos", "par de ochos"]
        );
        // The first kicker beats one of them and the second one, the other.
        assert_eq!(
            names(
                "8h 8d 5c 3s 2h",
                &[("Kc Ts", true), ("Kd 9c", false), ("Qs Jd", false)]
            ),
            [
                "par de ochos, kickers rey y diez",
                "par de ochos, kickers rey y nueve",
                "par de ochos, kickers reina y jota",
            ]
        );
    }
}
