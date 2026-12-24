//! A table that friends join from their own phones and computers.
//!
//! The owner opens it from this computer, gets one link per person and starts the
//! tournament once everyone is in. A link carries the key of one seat. With it a
//! browser reads the table as that seat may see it, with its own cards and nobody
//! else's, and plays when its turn comes. Bots play the seats that are left.
//!
//! Only here does the server answer beyond this computer, and only while a table
//! is open: on the private addresses of its networks, never on a public one. What
//! it serves there is this module and nothing of the owner's API.

use std::net::{IpAddr, Ipv4Addr, SocketAddr, UdpSocket};
use std::sync::{Arc, Mutex, MutexGuard};
use std::time::{Duration, Instant};

use axum::extract::ws::{CloseFrame, Message, WebSocket, WebSocketUpgrade};
use axum::extract::{DefaultBodyLimit, Request, State};
use axum::http::{header, HeaderMap, HeaderValue, Method};
use axum::middleware::{self, Next};
use axum::response::{IntoResponse, Response};
use axum::routing::{get, post};
use axum::{Json, Router};
use poker_engine::{ActionBucket, Observation, PlayerAction, TournamentStatus};
use qrcodegen::{QrCode, QrCodeEcc};
use rand::rngs::OsRng;
use rand::{random, RngCore};
use serde::{Deserialize, Serialize};
use tokio::net::TcpListener;
use tokio::sync::{broadcast, watch, Notify};
use tokio::time::MissedTickBehavior;
use uuid::Uuid;

use crate::api::{
    constant_time_eq, legal_actions_view, persist_completion, persist_new_tournament,
    resolve_action, AppError,
};
use crate::model::{
    ActionLogView, ActionRequest, AgentSelection, CardView, LegalActionsView, SeatView, StreetView,
    TableFrame, TournamentMode,
};
use crate::state::{player_names, AppState, ManagedTournament};
use crate::table::{DealtFrame, TableTracker};

const SCHEMA: &str = "pokerlab.mesa.v1";
/// Subprotocols of the socket: this one, and `key.<key of the seat>`.
const PROTOCOL: &str = "pokerlab.mesa.v1";
const KEY_PROTOCOL: &str = "key.";

const DEFAULT_TURN_SECONDS: u64 = 30;
const SHORTEST_TURN_SECONDS: u64 = 10;
const LONGEST_TURN_SECONDS: u64 = 180;
const LONGEST_PLAYBACK: Duration = Duration::from_secs(20);
/// A table that nobody starts stops listening by itself.
const LOBBY_LIFE: Duration = Duration::from_secs(30 * 60);
/// So does a finished one, once everyone has read how it ended.
const AFTER_THE_END: Duration = Duration::from_secs(5 * 60);
/// A phone that wakes up opens a socket before it notices the old one is gone.
const SOCKETS_PER_SEAT: usize = 4;
/// Why a socket is turned away, for the page: try again later, and never again.
const TOO_MANY: u16 = 1013;
const TABLE_CLOSED: u16 = 4000;
const PING: Duration = Duration::from_secs(20);
/// How long a socket that is told goodbye has to answer.
const GOODBYE: Duration = Duration::from_secs(2);
/// A browser answers every ping by itself: one that left this many in a row unanswered
/// is gone, whatever its connection looks like.
const UNANSWERED: u8 = 2;
/// And so is one that takes nothing for this long.
const SEND_LIMIT: Duration = Duration::from_secs(10);
const PAGE: &str = include_str!("friends/index.html");
const SCRIPT: &str = include_str!("friends/mesa.js");
const STYLE: &str = include_str!("friends/mesa.css");

/// The one table for friends that this server can have open.
#[derive(Default)]
pub(crate) struct Friends {
    open: Mutex<Option<Arc<OpenTable>>>,
}

impl Friends {
    fn slot(&self) -> MutexGuard<'_, Option<Arc<OpenTable>>> {
        // Nothing is left half done under this lock, whoever panicked with it.
        self.open
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
    }

    /// The open table. One that closed by itself is forgotten here.
    fn current(&self) -> Option<Arc<OpenTable>> {
        let mut slot = self.slot();
        if slot.as_ref().is_some_and(|table| table.is_closed()) {
            *slot = None;
        }
        slot.clone()
    }
}

pub(crate) struct OpenTable {
    id: String,
    /// `address:port` of every listener, as a browser names it.
    hosts: Vec<String>,
    inner: Mutex<Inner>,
    updates: broadcast::Sender<Arc<Update>>,
    /// Wakes the clock when the next thing to wait for has changed.
    clock: Notify,
    closed: watch::Sender<bool>,
}

struct Person {
    seat: usize,
    name: String,
    key: String,
    links: Vec<LinkView>,
    local: String,
    sockets: usize,
    /// Let a turn pass. Until they say they are back, nobody waits for them.
    away: bool,
}

struct Turn {
    seat: usize,
    decision: u64,
    ends: Instant,
    total: Duration,
}

/// How long the table waits for each thing.
#[derive(Clone, Copy)]
struct Pace {
    /// For a person to play.
    turn: Duration,
    /// For someone who already let a turn pass.
    away: Duration,
    /// For a screen to show one step, or the end of a hand, before its owner's
    /// turn begins to count.
    frame: Duration,
    result: Duration,
    /// Between one question to a page, whether it is still there, and the next.
    ping: Duration,
}

impl Pace {
    fn new(turn_seconds: u64) -> Self {
        Self {
            turn: Duration::from_secs(turn_seconds),
            away: Duration::from_millis(1500),
            frame: Duration::from_millis(800),
            result: Duration::from_millis(4500),
            ping: PING,
        }
    }

    /// How long the frames take on a screen, more or less.
    fn playback(&self, frames: &[DealtFrame]) -> Duration {
        let results = frames
            .iter()
            .filter(|frame| frame.seen_by(None).result.is_some())
            .count();
        let others = frames.len() - results;
        let time = self.result * results as u32 + self.frame * others as u32;
        time.min(LONGEST_PLAYBACK)
    }
}

struct Inner {
    people: Vec<Person>,
    game: ManagedTournament,
    started: bool,
    pace: Pace,
    /// Goes up with every view that is sent.
    revision: u64,
    turn: Option<Turn>,
    /// When the table closes by itself, while nobody is playing.
    closes: Instant,
    closed: bool,
}

/// What every person sees after one change, already written out for each of them.
struct Update {
    views: Vec<(usize, Arc<str>)>,
}

impl Update {
    fn of(&self, seat: usize) -> Option<Arc<str>> {
        let view = self.views.iter().find(|(owner, _)| *owner == seat);
        view.map(|(_, view)| view.clone())
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
enum Phase {
    /// Waiting for the owner to start.
    Lobby,
    Playing,
    Finished,
    Closed,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
struct PersonView {
    seat: usize,
    name: String,
    connected: bool,
    /// Pages that have this seat's link open: more than one may be someone else's.
    devices: usize,
    away: bool,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
struct TurnView {
    seat: usize,
    remaining_ms: u64,
    total_ms: u64,
}

/// The table as one seat may see it. It has that seat's cards, and nobody else's
/// until a showdown turns them up.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
struct GuestView {
    schema: &'static str,
    table_id: String,
    revision: u64,
    phase: Phase,
    /// The seat of whoever reads this.
    seat: usize,
    people: Vec<PersonView>,
    rivals: AgentSelection,
    turn_seconds: u64,
    /// Goes back with a move, which is refused if the decision is another by then.
    decision_revision: u64,
    hand_index: u64,
    level_index: usize,
    small_blind: u64,
    big_blind: u64,
    street: StreetView,
    button_seat: usize,
    /// The person whom the table waits for.
    acting_seat: Option<usize>,
    pot: u64,
    board: Vec<CardView>,
    seats: Vec<SeatView>,
    /// Only when it is this seat's turn.
    legal_actions: Option<LegalActionsView>,
    turn: Option<TurnView>,
    logs: Vec<ActionLogView>,
    message: String,
    /// What happened since the view before this one, oldest first.
    #[serde(skip_serializing_if = "Vec::is_empty")]
    frames: Vec<TableFrame>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
struct LinkView {
    address: String,
    url: String,
    /// The same link as a QR code: one text per row, `1` for a dark square.
    qr: Vec<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
struct InvitedView {
    seat: usize,
    name: String,
    connected: bool,
    /// Pages that have this seat's link open: more than one may be someone else's.
    devices: usize,
    away: bool,
    /// One per network address of this computer; none if it has no network.
    links: Vec<LinkView>,
    /// The same seat from this computer.
    local: String,
    stack: u64,
    #[serde(skip_serializing_if = "Option::is_none")]
    place: Option<usize>,
    #[serde(skip_serializing_if = "Option::is_none")]
    prize: Option<u64>,
}

/// What the owner sees of the table: who is in and how to invite them. No cards.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct OwnerTableView {
    table_id: String,
    phase: Phase,
    rivals: AgentSelection,
    turn_seconds: u64,
    people: Vec<InvitedView>,
    /// Every seat, to show how the tournament goes and how it ended.
    seats: Vec<SeatView>,
    hand_index: u64,
    level_index: usize,
    /// Whether the finished tournament is in the local database.
    saved: bool,
    /// Seconds until the table closes by itself, while nobody is playing.
    #[serde(skip_serializing_if = "Option::is_none")]
    closes_in_seconds: Option<u64>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct FriendsView {
    table: Option<OwnerTableView>,
}

#[derive(Debug, Clone, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct OpenRequest {
    /// Names of the people who play, one to six, each from their own device.
    players: Vec<String>,
    #[serde(default)]
    agent: AgentSelection,
    #[serde(default)]
    turn_seconds: Option<u64>,
    #[serde(default)]
    seed: Option<u64>,
}

impl Inner {
    fn phase(&self) -> Phase {
        if self.closed {
            Phase::Closed
        } else if !self.started {
            Phase::Lobby
        } else if self.game.tournament.status == TournamentStatus::Complete {
            Phase::Finished
        } else {
            Phase::Playing
        }
    }

    fn person_mut(&mut self, seat: usize) -> Option<&mut Person> {
        self.people.iter_mut().find(|person| person.seat == seat)
    }

    /// The person whom the table waits for.
    fn acting(&self) -> Option<usize> {
        (self.started && !self.closed)
            .then(|| self.game.acting_human())
            .flatten()
    }

    /// The table for one seat. Everything private in it comes from that seat:
    /// its observation when it has to act, and otherwise its own two cards.
    fn view(&self, table: &OpenTable, seat: usize, frames: &[DealtFrame]) -> GuestView {
        let game = &self.game;
        let tournament = &game.tournament;
        let acting = self.acting();
        let observation = (acting == Some(seat))
            .then(|| tournament.observation(seat).ok())
            .flatten();
        let cards = match &observation {
            Some(observation) => Some(observation.hero_hole_cards),
            None => tournament.own_cards(seat).filter(|_| self.started),
        };
        let tracker = &game.table;
        let level = tracker.level();
        let blinds = &tournament.config.blind_levels;
        let blind = blinds.get(level).or(blinds.last());
        let now = Instant::now();
        GuestView {
            schema: SCHEMA,
            table_id: table.id.clone(),
            revision: self.revision,
            phase: self.phase(),
            seat,
            people: self.people.iter().map(person_view).collect(),
            rivals: game.agent_selection,
            turn_seconds: self.pace.turn.as_secs(),
            decision_revision: game.decision_revision,
            hand_index: tracker.hand(),
            level_index: level,
            small_blind: blind.map_or(0, |blind| blind.small_blind),
            big_blind: blind.map_or(0, |blind| blind.big_blind),
            street: tracker.street(),
            button_seat: tracker.button(),
            acting_seat: acting,
            pot: tracker.pot(),
            board: tracker.board(),
            seats: tracker.seats(cards.map(|cards| (seat, cards))),
            legal_actions: observation.as_ref().map(legal_actions_view),
            turn: self.turn.as_ref().map(|turn| TurnView {
                seat: turn.seat,
                remaining_ms: millis(turn.ends.saturating_duration_since(now)),
                total_ms: millis(turn.total),
            }),
            logs: tracker.logs(),
            message: match acting {
                Some(seat) => tracker.turn_message(seat),
                None => tracker.latest_message(),
            },
            frames: frames
                .iter()
                .map(|frame| frame.seen_by(Some(seat)))
                .collect(),
        }
    }

    /// Sends everyone the table as it is now, each with their own cards.
    fn publish(&mut self, table: &OpenTable, frames: &[DealtFrame]) -> Arc<Update> {
        self.revision += 1;
        let views = self.people.iter().filter_map(|person| {
            let view = serde_json::to_string(&self.view(table, person.seat, frames)).ok()?;
            Some((person.seat, Arc::from(view)))
        });
        let update = Arc::new(Update {
            views: views.collect(),
        });
        // Nobody may be listening, and that is fine.
        let _ = table.updates.send(update.clone());
        table.clock.notify_one();
        update
    }

    /// Plays the bots up to the next person and tells everyone what happened.
    fn advance(&mut self, table: &OpenTable, state: &AppState) -> Result<Arc<Update>, AppError> {
        let driven = self.game.drive(state.config.max_actions_per_tournament);
        let frames = self.game.table.take_dealt_frames();
        self.turn = None;
        if self.game.tournament.status == TournamentStatus::Complete {
            self.closes = Instant::now() + AFTER_THE_END;
            // Tried again whenever the owner looks at the table.
            let _ = persist_completion(state, &mut self.game);
        } else if let Some(seat) = self.acting() {
            let away = self
                .people
                .iter()
                .any(|person| person.seat == seat && person.away);
            let total = if away { self.pace.away } else { self.pace.turn };
            self.turn = Some(Turn {
                seat,
                decision: self.game.decision_revision,
                ends: Instant::now() + self.pace.playback(&frames) + total,
                total,
            });
        }
        let update = self.publish(table, &frames);
        if driven.is_err() {
            // Nobody can move a table whose bots cannot play: better closed than waiting,
            // and listening, for ever.
            self.close(table);
        }
        driven.map(|_| update).map_err(AppError::engine)
    }

    fn start(&mut self, table: &OpenTable, state: &AppState) -> Result<(), AppError> {
        if self.closed {
            return Err(table_closed());
        }
        if self.started {
            return Err(AppError::conflict(
                "already_started",
                "La partida ya empezó.",
            ));
        }
        persist_new_tournament(state, &self.game)?;
        self.started = true;
        self.advance(table, state).map(|_| ())
    }

    /// The answer is what everyone is told, so that whoever moved can read their
    /// own part of it without waiting for the socket.
    fn play(
        &mut self,
        table: &OpenTable,
        state: &AppState,
        seat: usize,
        request: &ActionRequest,
    ) -> Result<Arc<Update>, AppError> {
        match self.phase() {
            Phase::Playing => {}
            Phase::Lobby => {
                return Err(AppError::conflict(
                    "not_started",
                    "La partida todavía no empieza.",
                ))
            }
            Phase::Finished => {
                return Err(AppError::conflict(
                    "tournament_complete",
                    "El torneo ya terminó.",
                ))
            }
            Phase::Closed => return Err(table_closed()),
        }
        if self.acting() != Some(seat) {
            return Err(AppError::conflict("not_your_turn", "No es tu turno."));
        }
        if request.expected_revision != self.game.decision_revision {
            return Err(AppError::conflict(
                "stale_decision",
                "La jugada ya cambió: mira la mesa otra vez.",
            ));
        }
        let observation = self
            .game
            .tournament
            .observation(seat)
            .map_err(AppError::engine)?;
        let action = resolve_action(&observation, request)?;
        self.game
            .play_human(seat, action)
            .map_err(AppError::engine)?;
        if let Some(person) = self.person_mut(seat) {
            person.away = false;
        }
        self.advance(table, state)
    }

    /// Plays for whoever ran out of time: passes if that is free and folds if not.
    fn expire(&mut self, table: &OpenTable, state: &AppState) -> Result<(), AppError> {
        let Some(turn) = &self.turn else {
            return Ok(());
        };
        let seat = turn.seat;
        let current = turn.decision == self.game.decision_revision && self.acting() == Some(seat);
        if !current {
            // It was answered some other way: there is nothing left to wake up for.
            self.turn = None;
            return Ok(());
        }
        if Instant::now() < turn.ends {
            return Ok(());
        }
        // Whatever goes wrong, this turn is not tried again and again.
        self.turn = None;
        let observation = self
            .game
            .tournament
            .observation(seat)
            .map_err(AppError::engine)?;
        let action = when_absent(&observation);
        self.game
            .play_human(seat, action)
            .map_err(AppError::engine)?;
        if let Some(person) = self.person_mut(seat) {
            person.away = true;
        }
        self.advance(table, state).map(|_| ())
    }

    /// The person is back: the table waits for them again, from now on.
    fn back(&mut self, table: &OpenTable, seat: usize) {
        let Some(person) = self.person_mut(seat) else {
            return;
        };
        if !person.away {
            return;
        }
        person.away = false;
        let total = self.pace.turn;
        if let Some(turn) = self.turn.as_mut().filter(|turn| turn.seat == seat) {
            turn.ends = Instant::now() + total;
            turn.total = total;
        }
        self.publish(table, &[]);
    }

    fn close(&mut self, table: &OpenTable) {
        if self.closed {
            return;
        }
        self.closed = true;
        self.turn = None;
        self.publish(table, &[]);
        // Also when nobody is listening yet: whoever asks later finds it closed.
        table.closed.send_replace(true);
    }

    /// What the clock has to wait for next, if anything.
    fn next_alarm(&self) -> Option<Instant> {
        if self.closed {
            return None;
        }
        match (&self.turn, self.phase()) {
            (Some(turn), _) => Some(turn.ends),
            (None, Phase::Lobby | Phase::Finished) => Some(self.closes),
            (None, _) => None,
        }
    }

    fn owner_view(&self, table: &OpenTable) -> OwnerTableView {
        let seats = self.game.table.seats(None);
        let idle = matches!(self.phase(), Phase::Lobby | Phase::Finished);
        OwnerTableView {
            table_id: table.id.clone(),
            phase: self.phase(),
            rivals: self.game.agent_selection,
            turn_seconds: self.pace.turn.as_secs(),
            people: self
                .people
                .iter()
                .map(|person| InvitedView {
                    seat: person.seat,
                    name: person.name.clone(),
                    connected: person.sockets > 0,
                    devices: person.sockets,
                    away: person.away,
                    links: person.links.clone(),
                    local: person.local.clone(),
                    stack: seats[person.seat].stack,
                    place: seats[person.seat].place,
                    prize: seats[person.seat].prize,
                })
                .collect(),
            hand_index: self.game.table.hand(),
            level_index: self.game.table.level(),
            seats,
            saved: self.game.completion_persisted,
            closes_in_seconds: idle.then(|| {
                self.closes
                    .saturating_duration_since(Instant::now())
                    .as_secs()
            }),
        }
    }
}

fn person_view(person: &Person) -> PersonView {
    PersonView {
        seat: person.seat,
        name: person.name.clone(),
        connected: person.sockets > 0,
        devices: person.sockets,
        away: person.away,
    }
}

fn millis(duration: Duration) -> u64 {
    u64::try_from(duration.as_millis()).unwrap_or(u64::MAX)
}

fn when_absent(observation: &Observation) -> PlayerAction {
    let legal = &observation.legal_actions;
    let free = legal
        .iter()
        .find(|action| action.bucket == ActionBucket::CheckCall && observation.to_call == 0);
    let fold = legal
        .iter()
        .find(|action| action.bucket == ActionBucket::Fold);
    free.or(fold)
        .or(legal.first())
        .map_or(PlayerAction::Fold, |action| action.action)
}

fn table_closed() -> AppError {
    AppError::conflict("table_closed", "La mesa ya se cerró.")
}

fn no_table() -> AppError {
    AppError::not_found("no_table", "No hay ninguna mesa abierta.")
}

impl OpenTable {
    fn inner(&self) -> MutexGuard<'_, Inner> {
        // A panic while the table was changing leaves it as it was before the
        // change or as it was after: either can be shown and played on.
        self.inner
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
    }

    fn is_closed(&self) -> bool {
        *self.closed.borrow()
    }

    /// The seat that a key opens. Every key is compared, whichever matches.
    fn seat_of_key(&self, key: &str) -> Option<usize> {
        let inner = self.inner();
        let mut found = None;
        for person in &inner.people {
            if constant_time_eq(key, &person.key) {
                found = Some(person.seat);
            }
        }
        found
    }

    fn seat_of(&self, headers: &HeaderMap) -> Result<usize, AppError> {
        let key = headers
            .get(header::AUTHORIZATION)
            .and_then(|value| value.to_str().ok())
            .and_then(|value| value.split_once(' '))
            .filter(|(scheme, _)| scheme.eq_ignore_ascii_case("bearer"))
            .map(|(_, key)| key);
        key.and_then(|key| self.seat_of_key(key))
            .ok_or_else(key_required)
    }

    fn seat_of_socket(&self, headers: &HeaderMap) -> Result<usize, AppError> {
        let offered = headers
            .get(header::SEC_WEBSOCKET_PROTOCOL)
            .and_then(|value| value.to_str().ok())
            .unwrap_or_default();
        let mut version = false;
        let mut seat = None;
        for protocol in offered.split(',').map(str::trim) {
            version |= protocol == PROTOCOL;
            if let Some(key) = protocol.strip_prefix(KEY_PROTOCOL) {
                seat = seat.or(self.seat_of_key(key));
            }
        }
        seat.filter(|_| version).ok_or_else(key_required)
    }

    /// A socket of this seat came in: what it sees now, and where the rest arrives.
    fn enter(&self, seat: usize) -> Option<(String, broadcast::Receiver<Arc<Update>>)> {
        let mut inner = self.inner();
        if inner.closed {
            return None;
        }
        let person = inner.person_mut(seat)?;
        if person.sockets >= SOCKETS_PER_SEAT {
            return None;
        }
        person.sockets += 1;
        inner.publish(self, &[]);
        let view = serde_json::to_string(&inner.view(self, seat, &[])).ok()?;
        // Under the lock: nothing is sent between that view and this subscription.
        Some((view, self.updates.subscribe()))
    }

    fn leave(&self, seat: usize) {
        let mut inner = self.inner();
        if let Some(person) = inner.person_mut(seat) {
            person.sockets = person.sockets.saturating_sub(1);
        }
        if !inner.closed {
            inner.publish(self, &[]);
        }
    }

    fn view_text(&self, seat: usize) -> Option<String> {
        let inner = self.inner();
        serde_json::to_string(&inner.view(self, seat, &[])).ok()
    }
}

fn key_required() -> AppError {
    AppError::unauthorized(
        "seat_key_required",
        "Falta la clave del asiento o no es válida: abre el enlace que te enviaron.",
    )
}

// --- What the owner does, from this computer ------------------------------------

pub(crate) async fn status(State(state): State<AppState>) -> Json<FriendsView> {
    Json(owner_view(&state))
}

fn owner_view(state: &AppState) -> FriendsView {
    let table = state.friends.current().map(|table| {
        let mut inner = table.inner();
        if inner.phase() == Phase::Finished && !inner.game.completion_persisted {
            let _ = persist_completion(state, &mut inner.game);
        }
        inner.owner_view(&table)
    });
    FriendsView { table }
}

pub(crate) async fn open(
    State(state): State<AppState>,
    Json(request): Json<OpenRequest>,
) -> Result<Json<FriendsView>, AppError> {
    if request.players.is_empty() {
        return Err(AppError::bad_request(
            "invalid_players",
            "Escribe el nombre de al menos una persona.",
        ));
    }
    let names = player_names(&request.players)
        .map_err(|reason| AppError::bad_request("invalid_players", reason))?;
    let turn_seconds = request.turn_seconds.unwrap_or(DEFAULT_TURN_SECONDS);
    if !(SHORTEST_TURN_SECONDS..=LONGEST_TURN_SECONDS).contains(&turn_seconds) {
        return Err(AppError::bad_request(
            "invalid_turn_seconds",
            format!(
                "El tiempo por turno va de {SHORTEST_TURN_SECONDS} a {LONGEST_TURN_SECONDS} segundos."
            ),
        ));
    }
    if request.agent == AgentSelection::Trained && state.onnx_factory.is_none() {
        return Err(AppError::model_unavailable());
    }
    let already_open = || {
        AppError::conflict(
            "table_open",
            "Ya hay una mesa abierta: ciérrala antes de abrir otra.",
        )
    };
    if state.friends.current().is_some() {
        return Err(already_open());
    }

    let mut game = ManagedTournament::new(
        Uuid::new_v4().to_string(),
        TournamentMode::Human,
        request.seed.unwrap_or_else(random),
        request.agent,
        state.onnx_factory.as_ref(),
        &names,
    )
    .map_err(AppError::engine)?;
    // Nobody owns a screen here: each person takes their frames with their cards.
    game.table = TableTracker::with_viewer(&game.tournament, &game.humans, None);

    let listeners = listen(state.config.friends_port, state.config.friends_lan).await?;
    let addresses: Vec<SocketAddr> = listeners.iter().map(|(_, address)| *address).collect();
    let port = addresses.first().map_or(0, SocketAddr::port);
    let people = (game.humans.iter().zip(&names))
        .map(|(seat, name)| {
            let key = new_key();
            let link = |host: String| format!("http://{host}/#{key}");
            let links = addresses
                .iter()
                .filter(|address| !address.ip().is_loopback())
                .map(|address| link_view(address.ip().to_string(), link(host_name(*address))))
                .collect::<Result<_, _>>()?;
            Ok(Person {
                seat: *seat,
                name: name.clone(),
                local: link(host_name((Ipv4Addr::LOCALHOST, port).into())),
                key,
                links,
                sockets: 0,
                away: false,
            })
        })
        .collect::<Result<Vec<_>, AppError>>()?;

    let table = Arc::new(OpenTable {
        id: game.id.clone(),
        hosts: addresses.iter().copied().map(host_name).collect(),
        inner: Mutex::new(Inner {
            people,
            game,
            started: false,
            pace: Pace::new(turn_seconds),
            revision: 0,
            turn: None,
            closes: Instant::now() + LOBBY_LIFE,
            closed: false,
        }),
        updates: broadcast::channel(64).0,
        clock: Notify::new(),
        closed: watch::channel(false).0,
    });
    {
        let mut slot = state.friends.slot();
        if slot.as_ref().is_some_and(|table| !table.is_closed()) {
            return Err(already_open());
        }
        *slot = Some(table.clone());
    }
    let guest = Guest {
        table: table.clone(),
        state: state.clone(),
    };
    for (listener, address) in listeners {
        tracing::info!(%address, "the table for friends is listening");
        tokio::spawn(serve(listener, guest_router(guest.clone()), table.clone()));
    }
    tokio::spawn(run_clock(table, state.clone()));
    Ok(Json(owner_view(&state)))
}

pub(crate) async fn start(State(state): State<AppState>) -> Result<Json<FriendsView>, AppError> {
    let table = state.friends.current().ok_or_else(no_table)?;
    table.inner().start(&table, &state)?;
    Ok(Json(owner_view(&state)))
}

pub(crate) async fn close(State(state): State<AppState>) -> Json<FriendsView> {
    if let Some(table) = state.friends.current() {
        table.inner().close(&table);
    }
    Json(owner_view(&state))
}

fn new_key() -> String {
    const ALPHABET: &[u8; 64] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";
    // 132 bits from the system, six in each character.
    let mut bytes = [0u8; 22];
    OsRng.fill_bytes(&mut bytes);
    bytes
        .iter()
        .map(|byte| char::from(ALPHABET[usize::from(byte & 63)]))
        .collect()
}

fn link_view(address: String, url: String) -> Result<LinkView, AppError> {
    let code = QrCode::encode_text(&url, QrCodeEcc::Medium)
        .map_err(|_| AppError::internal("qr_code", "No se pudo dibujar el código QR."))?;
    let row = |y| {
        (0..code.size())
            .map(|x| if code.get_module(x, y) { '1' } else { '0' })
            .collect()
    };
    Ok(LinkView {
        address,
        qr: (0..code.size()).map(row).collect(),
        url,
    })
}

/// The address as a browser names it: without the port when it is the usual one.
fn host_name(address: SocketAddr) -> String {
    if address.port() == 80 {
        address.ip().to_string()
    } else {
        address.to_string()
    }
}

/// Addresses of this computer that only its own networks reach: the one of its home
/// or office network and, if it has one, the one of a private network such as
/// Tailscale. Asking the system which address it would use to reach another sends
/// nothing anywhere.
fn private_addresses() -> Vec<IpAddr> {
    let towards = |far: &str| {
        UdpSocket::bind((Ipv4Addr::UNSPECIFIED, 0))
            .and_then(|socket| socket.connect(far).and_then(|()| socket.local_addr()))
            .map(|address| address.ip())
            .ok()
    };
    chosen(towards("192.0.2.1:9"), towards("100.100.100.100:9"))
}

/// `usual` is the address this computer uses to reach anything, and `tailnet` the one
/// it uses to reach where Tailscale answers. The range that providers also hand out
/// counts only when it has a route of its own: otherwise it is the provider's network,
/// not the owner's.
fn chosen(usual: Option<IpAddr>, tailnet: Option<IpAddr>) -> Vec<IpAddr> {
    let mut found: Vec<IpAddr> = usual.into_iter().filter(|usual| is_home(*usual)).collect();
    if let Some(address) = tailnet.filter(|tailnet| Some(*tailnet) != usual) {
        if (is_home(address) || is_shared(address)) && !found.contains(&address) {
            found.push(address);
        }
    }
    found
}

/// A home or office network, or two computers joined by a cable.
fn is_home(address: IpAddr) -> bool {
    matches!(address, IpAddr::V4(address) if address.is_private() || address.is_link_local())
}

/// The range that providers and private networks such as Tailscale share out.
fn is_shared(address: IpAddr) -> bool {
    matches!(address, IpAddr::V4(address) if address.octets()[0] == 100 && address.octets()[1] & 0xc0 == 64)
}

/// Listens on this computer and, if asked, on each of its private addresses.
async fn listen(port: u16, lan: bool) -> Result<Vec<(TcpListener, SocketAddr)>, AppError> {
    let mut addresses = vec![IpAddr::V4(Ipv4Addr::LOCALHOST)];
    if lan {
        addresses.extend(private_addresses());
    }
    let mut listeners = Vec::new();
    for (index, address) in addresses.into_iter().enumerate() {
        // A table that has just closed may hold the port for a moment more.
        let mut bound = TcpListener::bind((address, port)).await;
        for _ in 0..10 {
            if bound.is_ok() {
                break;
            }
            tokio::time::sleep(Duration::from_millis(100)).await;
            bound = TcpListener::bind((address, port)).await;
        }
        match bound.and_then(|listener| Ok((listener.local_addr()?, listener))) {
            Ok((address, listener)) => listeners.push((listener, address)),
            // Without this computer itself there is no table.
            Err(error) if index == 0 => {
                tracing::warn!(%error, port, "the table for friends could not listen");
                return Err(AppError::conflict(
                    "friends_port_busy",
                    format!("El puerto {port} está ocupado: cierra lo que lo usa o elige otro con POKERLAB_FRIENDS_PORT."),
                ));
            }
            Err(error) => tracing::warn!(%error, %address, "an address was left out"),
        }
    }
    Ok(listeners)
}

async fn serve(listener: TcpListener, router: Router, table: Arc<OpenTable>) {
    let mut closed = table.closed.subscribe();
    let shutdown = async move {
        let _ = closed.wait_for(|closed| *closed).await;
    };
    if let Err(error) = axum::serve(listener, router)
        .with_graceful_shutdown(shutdown)
        .await
    {
        tracing::warn!(%error, "the table for friends stopped listening");
    }
}

/// Plays for whoever runs out of time and closes a table that nobody uses.
async fn run_clock(table: Arc<OpenTable>, state: AppState) {
    let mut closed = table.closed.subscribe();
    while !*closed.borrow() {
        let alarm = table.inner().next_alarm();
        let sleep = async {
            match alarm {
                Some(alarm) => tokio::time::sleep_until(alarm.into()).await,
                None => std::future::pending().await,
            }
        };
        tokio::select! {
            () = sleep => {
                let mut inner = table.inner();
                let idle = matches!(inner.phase(), Phase::Lobby | Phase::Finished);
                if idle && Instant::now() >= inner.closes {
                    inner.close(&table);
                } else if let Err(error) = inner.expire(&table, &state) {
                    tracing::error!(code = error.code, "a turn that ran out could not be played");
                    // Nothing would ever move it again.
                    inner.close(&table);
                }
            }
            () = table.clock.notified() => {}
            _ = closed.changed() => {}
        }
    }
}

// --- What a friend's browser does, from the network -----------------------------

#[derive(Clone)]
struct Guest {
    table: Arc<OpenTable>,
    state: AppState,
}

fn guest_router(guest: Guest) -> Router {
    Router::new()
        .route("/", get(page))
        .route("/mesa.js", get(script))
        .route("/mesa.css", get(style))
        .route("/api/seat", get(seat))
        .route("/api/seat/actions", post(act))
        .route("/api/seat/back", post(back))
        .route("/ws", get(socket))
        .layer(DefaultBodyLimit::max(4 * 1024))
        .layer(middleware::from_fn_with_state(guest.clone(), guard))
        .with_state(guest)
}

/// Only a page that this table served, in a browser that reached it by one of
/// its own addresses, may ask anything. A name that someone points at this
/// computer is no address of it.
async fn guard(State(guest): State<Guest>, request: Request, next: Next) -> Response {
    // Also for a connection that was already open when the table closed.
    if guest.table.is_closed() {
        return table_closed().into_response();
    }
    let headers = request.headers();
    let host = headers
        .get(header::HOST)
        .and_then(|value| value.to_str().ok())
        .filter(|host| guest.table.hosts.iter().any(|known| known == host))
        .map(str::to_owned);
    let Some(host) = host else {
        return AppError::forbidden("unknown_host", "Esta dirección no es la de la mesa.")
            .into_response();
    };
    let origin = headers
        .get(header::ORIGIN)
        .map(|value| value.to_str().unwrap_or_default());
    // A browser names the origin of whatever changes something or opens a socket.
    let asks = request.method() != Method::GET || request.uri().path() == "/ws";
    let own = origin.map_or(!asks, |origin| origin == format!("http://{host}"));
    if !own {
        return AppError::forbidden("origin_required", "La solicitud no viene de la mesa.")
            .into_response();
    }
    let mut response = next.run(request).await;
    let headers = response.headers_mut();
    let policy = format!(
        "default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self' data:; \
         connect-src 'self' ws://{host}; base-uri 'none'; form-action 'none'; frame-ancestors 'none'"
    );
    if let Ok(policy) = HeaderValue::from_str(&policy) {
        headers.insert(header::CONTENT_SECURITY_POLICY, policy);
    }
    for (name, value) in [
        (header::CACHE_CONTROL, "no-store"),
        (header::X_CONTENT_TYPE_OPTIONS, "nosniff"),
        (header::REFERRER_POLICY, "no-referrer"),
        (header::X_FRAME_OPTIONS, "DENY"),
    ] {
        headers.insert(name, HeaderValue::from_static(value));
    }
    response
}

async fn page() -> impl IntoResponse {
    ([(header::CONTENT_TYPE, "text/html; charset=utf-8")], PAGE)
}

async fn script() -> impl IntoResponse {
    (
        [(header::CONTENT_TYPE, "text/javascript; charset=utf-8")],
        SCRIPT,
    )
}

async fn style() -> impl IntoResponse {
    ([(header::CONTENT_TYPE, "text/css; charset=utf-8")], STYLE)
}

fn json_text(text: String) -> Response {
    ([(header::CONTENT_TYPE, "application/json")], text).into_response()
}

fn seat_view(guest: &Guest, seat: usize) -> Result<Response, AppError> {
    let view = guest.table.view_text(seat);
    view.map(json_text)
        .ok_or_else(|| AppError::internal("view", "No se pudo leer la mesa."))
}

async fn seat(State(guest): State<Guest>, headers: HeaderMap) -> Result<Response, AppError> {
    let seat = guest.table.seat_of(&headers)?;
    seat_view(&guest, seat)
}

async fn act(
    State(guest): State<Guest>,
    headers: HeaderMap,
    Json(request): Json<ActionRequest>,
) -> Result<Response, AppError> {
    let seat = guest.table.seat_of(&headers)?;
    let update = guest
        .table
        .inner()
        .play(&guest.table, &guest.state, seat, &request)?;
    match update.of(seat) {
        Some(view) => Ok(json_text(view.to_string())),
        None => seat_view(&guest, seat),
    }
}

async fn back(State(guest): State<Guest>, headers: HeaderMap) -> Result<Response, AppError> {
    let seat = guest.table.seat_of(&headers)?;
    guest.table.inner().back(&guest.table, seat);
    seat_view(&guest, seat)
}

async fn socket(
    State(guest): State<Guest>,
    headers: HeaderMap,
    upgrade: WebSocketUpgrade,
) -> Result<Response, AppError> {
    let seat = guest.table.seat_of_socket(&headers)?;
    Ok(upgrade
        .max_message_size(4 * 1024)
        .protocols([PROTOCOL])
        .on_upgrade(move |socket| follow(socket, guest.table, seat)))
}

/// Sends one seat every change of the table until its browser goes away.
async fn follow(mut socket: WebSocket, table: Arc<OpenTable>, seat: usize) {
    // Before going in: a table that closes from now on is noticed.
    let mut closed = table.closed.subscribe();
    let Some((first, mut updates)) = table.enter(seat) else {
        let (code, reason) = if table.is_closed() {
            (TABLE_CLOSED, "La mesa se cerró.")
        } else {
            (
                TOO_MANY,
                "Este enlace ya está abierto en demasiadas ventanas.",
            )
        };
        let frame = CloseFrame {
            code,
            reason: reason.into(),
        };
        return farewell(socket, Some(frame)).await;
    };
    let ping = table.inner().pace.ping;
    let mut beat = tokio::time::interval(ping);
    // After a pause of this computer the questions do not come all at once, with no time
    // to answer them.
    beat.set_missed_tick_behavior(MissedTickBehavior::Delay);
    let mut unanswered = 0;
    let mut open = send(&mut socket, Message::Text(first.into())).await;
    while open {
        tokio::select! {
            biased;
            update = updates.recv() => {
                let view = match update {
                    Ok(update) => update.of(seat).map(|view| view.to_string()),
                    // Too far behind to catch up: the table as it is now will do.
                    Err(broadcast::error::RecvError::Lagged(_)) => table.view_text(seat),
                    Err(broadcast::error::RecvError::Closed) => break,
                };
                if let Some(view) = view {
                    open = send(&mut socket, Message::Text(view.into())).await;
                }
            }
            _ = closed.changed() => {
                // The last view, which says that the table closed, went out first.
                farewell(socket, None).await;
                return table.leave(seat);
            }
            incoming = socket.recv() => {
                unanswered = 0;
                open = matches!(incoming, Some(Ok(message)) if !matches!(message, Message::Close(_)));
            }
            _ = beat.tick() => {
                // A phone that vanished keeps its connection, and with it one of the few
                // that a seat may have, until something notices.
                open = unanswered < UNANSWERED
                    && send(&mut socket, Message::Ping(Default::default())).await;
                unanswered += 1;
            }
        }
    }
    table.leave(seat);
}

/// Whether the page took it in time.
async fn send(socket: &mut WebSocket, message: Message) -> bool {
    matches!(
        tokio::time::timeout(SEND_LIMIT, socket.send(message)).await,
        Ok(Ok(()))
    )
}

/// Says goodbye and waits for the answer. A connection that is dropped with
/// something unread in it is reset, and the browser loses what it had not read.
async fn farewell(mut socket: WebSocket, frame: Option<CloseFrame>) {
    if socket.send(Message::Close(frame)).await.is_ok() {
        let answer = async { while let Some(Ok(_)) = socket.recv().await {} };
        let _ = tokio::time::timeout(GOODBYE, answer).await;
    }
}

#[cfg(test)]
mod tests;
