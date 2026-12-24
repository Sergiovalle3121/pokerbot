use std::path::Path;
use std::time::Duration;

use axum::body::Body;
use axum::http::{Request, StatusCode};
use futures_util::StreamExt;
use http_body_util::BodyExt;
use serde_json::{json, Value};
use tokio::net::TcpStream;
use tokio::sync::mpsc;
use tokio_tungstenite::tungstenite::client::IntoClientRequest;
use tokio_tungstenite::tungstenite::Message as ClientMessage;
use tower::ServiceExt;

use super::*;
use crate::api::build_router;
use crate::state::ServerConfig;

const OWNER_ORIGIN: &str = "http://127.0.0.1:3000";
const OWNER_TOKEN: &str = "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef";
const PATIENCE: Duration = Duration::from_secs(20);

fn server(model: bool) -> (Router, AppState) {
    let models = Path::new(env!("CARGO_MANIFEST_DIR")).join("../../models");
    let config = ServerConfig {
        static_directory: None,
        allowed_origin: OWNER_ORIGIN.to_owned(),
        auth_token: OWNER_TOKEN.to_owned(),
        onnx_enabled: model,
        onnx_model_path: models.join("sng6_selfplay_v1.onnx"),
        onnx_manifest_path: models.join("sng6_selfplay_v1.manifest.json"),
        friends_port: 0,
        friends_lan: false,
        ..ServerConfig::default()
    };
    let state = AppState::in_memory(config).unwrap();
    (build_router(state.clone(), None), state)
}

async fn answer(response: Response) -> (StatusCode, Value) {
    let status = response.status();
    let bytes = response.into_body().collect().await.unwrap().to_bytes();
    (
        status,
        serde_json::from_slice(&bytes).unwrap_or(Value::Null),
    )
}

/// A request of the owner's page, from this computer.
async fn owner(app: &Router, method: &str, uri: &str, body: Option<Value>) -> (StatusCode, Value) {
    let request = Request::builder()
        .method(method)
        .uri(uri)
        .header(header::ORIGIN, OWNER_ORIGIN)
        .header(header::AUTHORIZATION, format!("Bearer {OWNER_TOKEN}"))
        .header(header::CONTENT_TYPE, "application/json")
        .body(body.map_or_else(Body::empty, |body| Body::from(body.to_string())))
        .unwrap();
    answer(app.clone().oneshot(request).await.unwrap()).await
}

async fn open_table(app: &Router, request: Value) -> Value {
    let (status, view) = owner(app, "POST", "/api/friends", Some(request)).await;
    assert_eq!(status, StatusCode::OK, "{view}");
    view["table"].clone()
}

/// One friend's browser: the key of its link and the address it opened.
struct Friend {
    seat: usize,
    key: String,
    host: String,
    router: Router,
}

impl Friend {
    fn request(&self, method: &str, path: &str, body: Option<Value>) -> Request<Body> {
        let mut request = Request::builder()
            .method(method)
            .uri(path)
            .header(header::HOST, &self.host)
            .header(header::AUTHORIZATION, format!("Bearer {}", self.key));
        if method != "GET" {
            request = request
                .header(header::ORIGIN, format!("http://{}", self.host))
                .header(header::CONTENT_TYPE, "application/json");
        }
        request
            .body(body.map_or_else(Body::empty, |body| Body::from(body.to_string())))
            .unwrap()
    }

    async fn call(&self, method: &str, path: &str, body: Option<Value>) -> (StatusCode, Value) {
        let request = self.request(method, path, body);
        let (status, view) = answer(self.router.clone().oneshot(request).await.unwrap()).await;
        if status == StatusCode::OK {
            assert_only_own_cards(&view, self.seat);
        }
        (status, view)
    }

    async fn view(&self) -> Value {
        let (status, view) = self.call("GET", "/api/seat", None).await;
        assert_eq!(status, StatusCode::OK, "{view}");
        view
    }

    async fn act(&self, kind: &str, revision: &Value) -> (StatusCode, Value) {
        let body = json!({"kind": kind, "expectedRevision": revision});
        self.call("POST", "/api/seat/actions", Some(body)).await
    }

    /// Opens the socket as the page does and hands over every table it receives.
    async fn follow(&self) -> Following {
        let origin = format!("http://{}", self.host);
        let protocols = format!("{PROTOCOL}, {KEY_PROTOCOL}{}", self.key);
        let request = socket_request(&self.host, &origin, &protocols);
        let (mut socket, response) = tokio_tungstenite::connect_async(request).await.unwrap();
        assert_eq!(response.headers()[header::SEC_WEBSOCKET_PROTOCOL], PROTOCOL);
        let (sender, views) = mpsc::unbounded_channel();
        let (hang_up, mut hung_up) = mpsc::channel::<()>(1);
        let seat = self.seat;
        let task = tokio::spawn(async move {
            loop {
                tokio::select! {
                    message = socket.next() => match message {
                        Some(Ok(ClientMessage::Text(text))) => {
                            let view: Value = serde_json::from_str(&text).unwrap();
                            assert_only_own_cards(&view, seat);
                            assert!(!text.contains("seed"), "{text}");
                            if sender.send(view).is_err() {
                                break;
                            }
                        }
                        Some(Ok(ClientMessage::Close(_))) | None => break,
                        Some(Err(error)) => {
                            eprintln!("seat {seat}: {error}");
                            break;
                        }
                        Some(Ok(_)) => {}
                    },
                    _ = hung_up.recv() => {
                        let _ = socket.close(None).await;
                        break;
                    }
                }
            }
        });
        Following {
            views,
            hang_up,
            task,
        }
    }
}

fn socket_request(host: &str, origin: &str, protocols: &str) -> Request<()> {
    let mut request = format!("ws://{host}/ws").into_client_request().unwrap();
    let headers = request.headers_mut();
    headers.insert(header::ORIGIN, origin.parse().unwrap());
    headers.insert(header::SEC_WEBSOCKET_PROTOCOL, protocols.parse().unwrap());
    request
}

/// How the table answers a socket that it does not let in.
async fn refused(host: &str, origin: &str, protocols: &str) -> StatusCode {
    let request = socket_request(host, origin, protocols);
    match tokio_tungstenite::connect_async(request).await {
        Err(tokio_tungstenite::tungstenite::Error::Http(response)) => response.status(),
        Err(error) => panic!("the socket failed in another way: {error}"),
        Ok(_) => panic!("the socket was let in"),
    }
}

struct Following {
    views: mpsc::UnboundedReceiver<Value>,
    hang_up: mpsc::Sender<()>,
    task: tokio::task::JoinHandle<()>,
}

impl Following {
    /// The next table that the socket brings; `None` once it has closed.
    async fn next(&mut self) -> Option<Value> {
        tokio::time::timeout(PATIENCE, self.views.recv())
            .await
            .expect("the table sent nothing for too long")
    }

    /// Reads on until a table passes the test, and returns it.
    async fn until(&mut self, mut passes: impl FnMut(&Value) -> bool) -> Value {
        loop {
            let view = self.next().await.expect("the socket closed too soon");
            if passes(&view) {
                return view;
            }
        }
    }

    async fn hang_up(self) {
        let _ = self.hang_up.send(()).await;
        self.task.await.unwrap();
    }
}

/// The friends of a table that has just been opened, in the order of their seats.
fn friends(state: &AppState, table: &Value) -> Vec<Friend> {
    let open = state.friends.current().unwrap();
    let router = guest_router(Guest {
        table: open.clone(),
        state: state.clone(),
    });
    let people = table["people"].as_array().unwrap();
    people
        .iter()
        .map(|person| {
            let link = person["local"].as_str().unwrap();
            let (address, key) = link.split_once("/#").unwrap();
            Friend {
                seat: person["seat"].as_u64().unwrap() as usize,
                key: key.to_owned(),
                host: address.strip_prefix("http://").unwrap().to_owned(),
                router: router.clone(),
            }
        })
        .collect()
}

/// Every place where cards may be in what a seat receives: its own seat, and the
/// hands that a showdown turned up, of players who had not folded.
fn assert_only_own_cards(view: &Value, seat: usize) {
    fn walk(value: &Value, path: &str, found: &mut Vec<String>) {
        match value {
            Value::Object(fields) => {
                for (name, inner) in fields {
                    let path = format!("{path}/{name}");
                    if name == "cards" {
                        found.push(path.clone());
                    }
                    walk(inner, &path, found);
                }
            }
            Value::Array(items) => {
                for (index, inner) in items.iter().enumerate() {
                    walk(inner, &format!("{path}/{index}"), found);
                }
            }
            _ => {}
        }
    }
    let mut found = Vec::new();
    walk(view, "", &mut found);
    for path in found {
        let parts: Vec<&str> = path.split('/').skip(1).collect();
        let allowed = match parts.as_slice() {
            ["seats", owner, "cards"] | ["frames", _, "seats", owner, "cards"] => {
                *owner == seat.to_string()
            }
            ["frames", frame, "result", "shown", hand, "cards"] => {
                let frame = &view["frames"][frame.parse::<usize>().unwrap()];
                let shown = frame["result"]["shown"][hand.parse::<usize>().unwrap()]["seat"]
                    .as_u64()
                    .unwrap() as usize;
                frame["seats"][shown]["status"] != "folded"
            }
            _ => false,
        };
        assert!(allowed, "seat {seat} was sent cards at {path}: {view}");
    }
}

/// A frame without anybody's own cards, to compare what two seats were told.
fn public(frame: &Value) -> Value {
    let mut frame = frame.clone();
    for seat in frame["seats"].as_array_mut().unwrap() {
        seat.as_object_mut().unwrap().remove("cards");
    }
    frame
}

fn seats_with_cards(view: &Value) -> Vec<u64> {
    let seats = view["seats"].as_array().unwrap();
    let dealt = seats.iter().filter(|seat| seat.get("cards").is_some());
    dealt.map(|seat| seat["seat"].as_u64().unwrap()).collect()
}

/// Shortens every wait of the open table, so that a test does not take minutes.
fn hurry(state: &AppState, turn: Duration) {
    let table = state.friends.current().unwrap();
    table.inner().pace = Pace {
        turn,
        away: Duration::from_millis(20),
        frame: Duration::ZERO,
        result: Duration::ZERO,
        ping: PING,
    };
}

#[tokio::test]
async fn a_link_open_in_several_places_is_counted_and_a_page_that_vanishes_is_let_go() {
    let (app, state) = server(false);
    let table = open_table(&app, json!({"players": ["Ana", "Beto"]})).await;
    let ana = friends(&state, &table).remove(0);
    state.friends.current().unwrap().inner().pace.ping = Duration::from_millis(40);
    let devices = |view: &Value| view["people"][0]["devices"].as_u64().unwrap();
    let silent_page = || async {
        let origin = format!("http://{}", ana.host);
        let protocols = format!("{PROTOCOL}, {KEY_PROTOCOL}{}", ana.key);
        let request = socket_request(&ana.host, &origin, &protocols);
        tokio_tungstenite::connect_async(request).await.unwrap().0
    };

    // Whoever else opens the link of a seat sees its cards: the seat and the owner are told.
    let mut first = ana.follow().await;
    assert_eq!(devices(&first.next().await.unwrap()), 1);
    let second = ana.follow().await;
    first.until(|view| devices(view) == 2).await;
    let (_, seen) = owner(&app, "GET", "/api/friends", None).await;
    let people = &seen["table"]["people"];
    assert_eq!(
        (&people[0]["devices"], &people[1]["devices"]),
        (&json!(2), &json!(0))
    );

    // Only so many pages fit in a seat, and the one left out is told why.
    let more = [ana.follow().await, ana.follow().await];
    first.until(|view| devices(view) == 4).await;
    let mut fifth = silent_page().await;
    match fifth.next().await {
        Some(Ok(ClientMessage::Close(Some(frame)))) => {
            assert_eq!(u16::from(frame.code), TOO_MANY);
        }
        other => panic!("the fifth page was not turned away: {other:?}"),
    }
    for page in more {
        page.hang_up().await;
    }
    first.until(|view| devices(view) == 2).await;

    // A phone that vanishes says nothing. It stops answering, and its place is free again;
    // the pages that are still there keep theirs.
    let vanished = silent_page().await;
    first.until(|view| devices(view) == 3).await;
    first.until(|view| devices(view) == 2).await;
    tokio::time::sleep(Duration::from_millis(400)).await;
    let (_, seen) = owner(&app, "GET", "/api/friends", None).await;
    assert_eq!(seen["table"]["people"][0]["devices"], 2);
    drop(vanished);
    second.hang_up().await;
    first.hang_up().await;
    owner(&app, "POST", "/api/friends/close", None).await;
}

#[tokio::test]
async fn three_friends_and_three_bots_play_a_whole_tournament_each_from_their_device() {
    let (app, state) = server(true);
    let request = json!({"players": ["Ana", "Beto", "Caro"], "agent": "trained", "seed": 20});
    let table = open_table(&app, request).await;
    assert_eq!(table["phase"], "lobby");
    let friends = friends(&state, &table);
    assert_eq!(
        friends.iter().map(|friend| friend.seat).collect::<Vec<_>>(),
        [0, 2, 4]
    );
    // The owner sees who is in, and never a card or a key that is not in a link.
    for person in table["people"].as_array().unwrap() {
        assert_eq!(person["connected"], false);
        assert!(person["links"].as_array().unwrap().is_empty());
    }

    let mut sockets = Vec::new();
    let mut revision = 0;
    for friend in &friends {
        let mut socket = friend.follow().await;
        let first = socket.next().await.unwrap();
        assert_eq!(first["phase"], "lobby");
        assert_eq!(first["seat"], friend.seat);
        assert!(seats_with_cards(&first).is_empty());
        revision = first["revision"].as_u64().unwrap();
        sockets.push(socket);
    }
    // Those who were in saw the others come, one by one.
    for socket in &mut sockets[..2] {
        let all = socket.until(|view| view["revision"] == revision).await;
        let people = all["people"].as_array().unwrap();
        assert!(people.iter().all(|person| person["connected"] == true));
    }
    let (_, lobby) = owner(&app, "GET", "/api/friends", None).await;
    for person in lobby["table"]["people"].as_array().unwrap() {
        assert_eq!(person["connected"], true);
    }
    // Nobody can play before the owner starts.
    let (status, refusal) = friends[0].act("check_call", &json!(0)).await;
    assert_eq!(
        (status, &refusal["code"]),
        (StatusCode::CONFLICT, &json!("not_started"))
    );

    hurry(&state, Duration::from_secs(60));
    let (status, started) = owner(&app, "POST", "/api/friends/start", None).await;
    assert_eq!(status, StatusCode::OK, "{started}");
    assert_eq!(started["table"]["phase"], "playing");
    let (status, again) = owner(&app, "POST", "/api/friends/start", None).await;
    assert_eq!(
        (status, &again["code"]),
        (StatusCode::CONFLICT, &json!("already_started"))
    );

    // Each device plays back what its socket brings, and whoever has the turn moves.
    let mut told: Vec<Vec<Value>> = vec![Vec::new(); friends.len()];
    let mut turns = [0usize; 6];
    let mut results = 0;
    let last = loop {
        let mut latest = Vec::new();
        for (index, socket) in sockets.iter_mut().enumerate() {
            let view = socket
                .until(|view| view["revision"].as_u64().unwrap() > revision)
                .await;
            let frames = view["frames"].as_array().cloned().unwrap_or_default();
            told[index].extend(frames.iter().map(public));
            latest.push(view);
        }
        // Everyone was told the same, each with nothing but their own cards.
        let view = latest[0].clone();
        for (other, friend) in latest.iter().zip(&friends) {
            assert_eq!(other["revision"], view["revision"]);
            assert_eq!(other["actingSeat"], view["actingSeat"]);
            assert_eq!(other["seat"], friend.seat);
            let dealt = seats_with_cards(other);
            assert!(dealt.is_empty() || dealt == [friend.seat as u64], "{other}");
            let mine = other["actingSeat"] == friend.seat;
            assert_eq!(other["legalActions"].is_null(), !mine, "{other}");
        }
        assert_eq!(told[0], told[1]);
        assert_eq!(told[0], told[2]);
        revision = view["revision"].as_u64().unwrap();
        results += view["frames"].as_array().map_or(0, |frames| {
            frames
                .iter()
                .filter(|frame| frame.get("result").is_some())
                .count()
        });
        if view["phase"] == "finished" {
            break view;
        }
        assert_eq!(view["phase"], "playing");
        let acting = view["actingSeat"].as_u64().unwrap() as usize;
        turns[acting] += 1;
        let index = friends
            .iter()
            .position(|friend| friend.seat == acting)
            .unwrap();
        let mine = &latest[index];
        assert_eq!(seats_with_cards(mine), [acting as u64]);
        assert_eq!(mine["turn"]["seat"], acting);
        // What the socket says and what the page reads again are the same table.
        let mut again = friends[index].view().await;
        let mut expected = mine.clone();
        for view in [&mut again, &mut expected] {
            let fields = view.as_object_mut().unwrap();
            fields.remove("frames");
            fields.remove("turn");
        }
        assert_eq!(again, expected);

        // Somebody else's key moves nobody.
        let other = &friends[(index + 1) % friends.len()];
        let (status, refusal) = other.act("check_call", &mine["decisionRevision"]).await;
        assert_eq!(
            (status, &refusal["code"]),
            (StatusCode::CONFLICT, &json!("not_your_turn"))
        );

        // Nobody risks a chip until the blinds are high, so that there are many
        // hands whatever the bots do. Then someone must go.
        let legal = &mine["legalActions"];
        let early = mine["levelIndex"].as_u64().unwrap() < 4;
        let kind = if early && legal["callAmount"] != 0 {
            "fold"
        } else if !early && legal["canAllIn"] == true {
            "all_in"
        } else {
            "check_call"
        };
        let (status, stale) = friends[index].act(kind, &json!(revision + 1_000_000)).await;
        assert_eq!(
            (status, &stale["code"]),
            (StatusCode::CONFLICT, &json!("stale_decision"))
        );
        let (status, next) = friends[index].act(kind, &mine["decisionRevision"]).await;
        assert_eq!(status, StatusCode::OK, "{next}");
        // The answer to a move is the mover's own part of what everyone is told.
        assert!(next["revision"].as_u64().unwrap() > revision);
    };

    assert!(turns[0] > 0 && turns[2] > 0 && turns[4] > 0, "{turns:?}");
    assert_eq!(turns[1] + turns[3] + turns[5], 0);
    assert!(results > 20, "{results}");
    assert!(last["actingSeat"].is_null() && last["turn"].is_null());
    let seats = last["seats"].as_array().unwrap();
    let mut places: Vec<_> = seats
        .iter()
        .map(|seat| seat["place"].as_u64().unwrap())
        .collect();
    places.sort_unstable();
    assert_eq!(places, [1, 2, 3, 4, 5, 6]);
    let prizes: u64 = seats
        .iter()
        .map(|seat| seat["prize"].as_u64().unwrap())
        .sum();
    assert_eq!(prizes, 600);

    // The finished tournament is kept like any other, with who was a person.
    let (_, finished) = owner(&app, "GET", "/api/friends", None).await;
    let finished = &finished["table"];
    assert_eq!(
        (&finished["phase"], &finished["saved"]),
        (&json!("finished"), &json!(true))
    );
    assert!(finished["closesInSeconds"].as_u64().unwrap() > 0);
    let uri = format!(
        "/api/tournaments/{}/replay",
        finished["tableId"].as_str().unwrap()
    );
    let (status, replay) = owner(&app, "GET", &uri, None).await;
    assert_eq!(status, StatusCode::OK, "{replay}");
    for (seat, participant) in replay["replay"]["seats"]
        .as_array()
        .unwrap()
        .iter()
        .enumerate()
    {
        assert_eq!(participant["is_human"], seat % 2 == 0);
    }

    // Closing it hangs up on everyone and stops listening.
    let address = friends[0].host.clone();
    let (status, closed) = owner(&app, "POST", "/api/friends/close", None).await;
    assert_eq!((status, &closed["table"]), (StatusCode::OK, &Value::Null));
    for mut socket in sockets {
        while let Some(view) = socket.next().await {
            assert_eq!(view["phase"], "closed");
        }
    }
    let mut refused = false;
    for _ in 0..100 {
        refused = TcpStream::connect(&address).await.is_err();
        if refused {
            break;
        }
        tokio::time::sleep(Duration::from_millis(20)).await;
    }
    assert!(refused, "the table still listens on {address}");
}

#[tokio::test]
async fn nothing_is_shown_without_the_key_of_a_seat() {
    let (app, state) = server(false);
    let table = open_table(&app, json!({"players": ["Ana", "Beto"], "seed": 7})).await;
    let friends = friends(&state, &table);
    let (ana, beto) = (&friends[0], &friends[1]);
    let get =
        |path: &str, change: fn(axum::http::request::Builder) -> axum::http::request::Builder| {
            let request = Request::builder().uri(path).header(header::HOST, &ana.host);
            let request = change(request).body(Body::empty()).unwrap();
            let router = ana.router.clone();
            async move { answer(router.oneshot(request).await.unwrap()).await }
        };

    // The page is the same for everyone and knows no key.
    for path in ["/", "/mesa.js", "/mesa.css"] {
        let request = Request::builder().uri(path).header(header::HOST, &ana.host);
        let response = ana
            .router
            .clone()
            .oneshot(request.body(Body::empty()).unwrap())
            .await
            .unwrap();
        assert_eq!(response.status(), StatusCode::OK, "{path}");
        let policy = response.headers()[header::CONTENT_SECURITY_POLICY]
            .to_str()
            .unwrap();
        assert!(
            policy.starts_with("default-src 'none'; script-src 'self';"),
            "{policy}"
        );
        assert_eq!(response.headers()[header::CACHE_CONTROL], "no-store");
        let text = String::from_utf8(
            response
                .into_body()
                .collect()
                .await
                .unwrap()
                .to_bytes()
                .to_vec(),
        )
        .unwrap();
        assert!(!text.contains(&ana.key) && !text.contains(&beto.key));
    }

    // Without a key, or with one that opens no seat, there is no table.
    let (status, refusal) = get("/api/seat", |request| request).await;
    assert_eq!(
        (status, &refusal["code"]),
        (StatusCode::UNAUTHORIZED, &json!("seat_key_required"))
    );
    let (status, _) = get("/api/seat", |request| {
        request.header(header::AUTHORIZATION, "Bearer AAAAAAAAAAAAAAAAAAAAAA")
    })
    .await;
    assert_eq!(status, StatusCode::UNAUTHORIZED);
    let (status, _) = get("/api/seat", |request| {
        request.header(header::AUTHORIZATION, format!("Bearer {OWNER_TOKEN}"))
    })
    .await;
    assert_eq!(status, StatusCode::UNAUTHORIZED);

    // The owner's API is not served to the network, with or without its token.
    for path in [
        "/api/health",
        "/api/session",
        "/api/tournaments",
        "/api/friends",
        "/api/models/onnx",
        "/x",
    ] {
        let (status, _) = get(path, |request| {
            request
                .header(header::ORIGIN, OWNER_ORIGIN)
                .header(header::AUTHORIZATION, format!("Bearer {OWNER_TOKEN}"))
        })
        .await;
        assert!(
            matches!(status, StatusCode::NOT_FOUND | StatusCode::FORBIDDEN),
            "{path}: {status}"
        );
    }
    // And a seat's key opens nothing of the owner's.
    let request = Request::builder()
        .uri("/api/friends")
        .header(header::ORIGIN, OWNER_ORIGIN)
        .header(header::AUTHORIZATION, format!("Bearer {}", ana.key));
    let response = app
        .clone()
        .oneshot(request.body(Body::empty()).unwrap())
        .await
        .unwrap();
    assert_eq!(response.status(), StatusCode::UNAUTHORIZED);
    let request = Request::builder()
        .uri("/api/seat")
        .header(header::AUTHORIZATION, format!("Bearer {}", ana.key));
    let response = app
        .clone()
        .oneshot(request.body(Body::empty()).unwrap())
        .await
        .unwrap();
    assert_eq!(response.status(), StatusCode::NOT_FOUND);

    // A page from anywhere else is refused, and so is a name that points here.
    let mut foreign = ana.request("GET", "/api/seat", None);
    foreign
        .headers_mut()
        .insert(header::ORIGIN, "http://example.com".parse().unwrap());
    let (status, refusal) = answer(ana.router.clone().oneshot(foreign).await.unwrap()).await;
    assert_eq!(
        (status, &refusal["code"]),
        (StatusCode::FORBIDDEN, &json!("origin_required"))
    );
    for host in ["example.com", "localhost", "127.0.0.1", "127.0.0.1:1"] {
        let mut renamed = ana.request("GET", "/api/seat", None);
        renamed
            .headers_mut()
            .insert(header::HOST, host.parse().unwrap());
        let (status, refusal) = answer(ana.router.clone().oneshot(renamed).await.unwrap()).await;
        assert_eq!(
            (status, &refusal["code"]),
            (StatusCode::FORBIDDEN, &json!("unknown_host")),
            "{host}"
        );
    }
    let mut silent = ana.request("POST", "/api/seat/back", Some(json!({})));
    silent.headers_mut().remove(header::ORIGIN);
    let (status, _) = answer(ana.router.clone().oneshot(silent).await.unwrap()).await;
    assert_eq!(status, StatusCode::FORBIDDEN);

    // The socket asks for the same: the page's origin and the key of a seat.
    let own = format!("http://{}", ana.host);
    let with_key = format!("{PROTOCOL}, {KEY_PROTOCOL}{}", ana.key);
    for (origin, protocols, status) in [
        (
            "http://example.com",
            with_key.clone(),
            StatusCode::FORBIDDEN,
        ),
        (OWNER_ORIGIN, with_key, StatusCode::FORBIDDEN),
        (
            &own,
            format!("{PROTOCOL}, {KEY_PROTOCOL}wrong"),
            StatusCode::UNAUTHORIZED,
        ),
        (&own, PROTOCOL.to_owned(), StatusCode::UNAUTHORIZED),
        (
            &own,
            format!("{KEY_PROTOCOL}{}", ana.key),
            StatusCode::UNAUTHORIZED,
        ),
        (
            &own,
            format!("{PROTOCOL}, bearer.{OWNER_TOKEN}"),
            StatusCode::UNAUTHORIZED,
        ),
    ] {
        assert_eq!(
            refused(&ana.host, origin, &protocols).await,
            status,
            "{protocols}"
        );
    }
    let (_, lobby) = owner(&app, "GET", "/api/friends", None).await;
    assert_eq!(lobby["table"]["people"][0]["connected"], false);

    // With her key Ana reads her seat, and Beto's key reads his.
    assert_eq!(ana.view().await["seat"], 0);
    assert_eq!(beto.view().await["seat"], 3);
    owner(&app, "POST", "/api/friends/start", None).await;
    let (hers, his) = (ana.view().await, beto.view().await);
    assert_eq!(seats_with_cards(&hers), [0]);
    assert_eq!(seats_with_cards(&his), [3]);
    assert_ne!(hers["seats"][0]["cards"], his["seats"][3]["cards"]);
    // The owner's view of the table has no cards at all.
    let (_, owners) = owner(&app, "GET", "/api/friends", None).await;
    assert!(!owners.to_string().contains("cards"), "{owners}");
    owner(&app, "POST", "/api/friends/close", None).await;
}

#[tokio::test]
async fn a_friend_who_drops_out_in_the_middle_of_a_hand_does_not_stop_the_table() {
    let (app, state) = server(false);
    let table = open_table(&app, json!({"players": ["Ana", "Beto"], "seed": 11})).await;
    let friends = friends(&state, &table);
    let (ana, beto) = (&friends[0], &friends[1]);
    let mut hers = ana.follow().await;
    let his = beto.follow().await;
    hurry(&state, Duration::from_millis(400));
    owner(&app, "POST", "/api/friends/start", None).await;

    // Ana keeps playing; Beto's phone dies while a hand is being played.
    let view = hers.until(|view| view["phase"] == "playing").await;
    assert!(view["handIndex"].as_u64().unwrap() >= 1);
    his.hang_up().await;
    let gone = hers
        .until(|view| view["people"][1]["connected"] == false)
        .await;
    assert_eq!(gone["people"][1]["away"], false);

    // The table plays for him when his time runs out, and from then on at once.
    let mut passed = 0;
    let mut revision = 0;
    let mut hands = std::collections::BTreeSet::new();
    while passed < 3 {
        let view = hers
            .until(|view| view["revision"].as_u64().unwrap() > revision)
            .await;
        revision = view["revision"].as_u64().unwrap();
        assert_eq!(view["phase"], "playing", "{view}");
        hands.insert(view["handIndex"].as_u64().unwrap());
        for frame in view["frames"].as_array().into_iter().flatten() {
            if frame["actingSeat"] == beto.seat {
                // Never a chip more than he had put in by himself.
                let action = frame["seats"][beto.seat]["lastAction"].as_str().unwrap();
                assert!(matches!(action, "Pasa" | "Se retira"), "{action}");
                passed += 1;
            }
        }
        if view["actingSeat"] == ana.seat {
            let kind = if view["legalActions"]["callAmount"] == 0 {
                "check_call"
            } else {
                "fold"
            };
            let (status, next) = ana.act(kind, &view["decisionRevision"]).await;
            assert_eq!(status, StatusCode::OK, "{next}");
        } else {
            assert_eq!(view["actingSeat"], beto.seat);
        }
    }
    assert_eq!(ana.view().await["people"][1]["away"], true);
    assert!(
        hands.len() > 1,
        "the table went on to other hands: {hands:?}"
    );

    // The same link takes him back to his seat, with his cards and nobody else's.
    let mut his = beto.follow().await;
    let back = his.next().await.unwrap();
    assert_eq!(back["seat"], beto.seat);
    assert_eq!(back["people"][1]["connected"], true);
    assert_eq!(back["people"][1]["away"], true);
    let (status, returned) = beto.call("POST", "/api/seat/back", Some(json!({}))).await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(returned["people"][1]["away"], false);

    // From now on the table waits for him again, and he plays his own hand.
    state.friends.current().unwrap().inner().pace.turn = Duration::from_secs(60);
    let mut played = false;
    while !played {
        let view = ana.view().await;
        let acting = view["actingSeat"].as_u64().unwrap() as usize;
        let friend = if acting == ana.seat { ana } else { beto };
        let mine = friend.view().await;
        assert_eq!(seats_with_cards(&mine), [acting as u64]);
        let kind = if mine["legalActions"]["callAmount"] == 0 {
            "check_call"
        } else {
            "fold"
        };
        let (status, next) = friend.act(kind, &mine["decisionRevision"]).await;
        // The clock may have played for him once more before he was back.
        if status == StatusCode::OK {
            played = acting == beto.seat;
        } else {
            assert_eq!(next["code"], "stale_decision", "{next}");
        }
    }
    assert_eq!(ana.view().await["people"][1]["away"], false);
    owner(&app, "POST", "/api/friends/close", None).await;
    assert!(his.until(|view| view["phase"] == "closed").await["turn"].is_null());
}

#[tokio::test]
async fn one_table_at_a_time_and_it_closes_by_itself() {
    let (app, state) = server(false);
    let (status, none) = owner(&app, "GET", "/api/friends", None).await;
    assert_eq!((status, &none["table"]), (StatusCode::OK, &Value::Null));
    let (status, refusal) = owner(&app, "POST", "/api/friends/start", None).await;
    assert_eq!(
        (status, &refusal["code"]),
        (StatusCode::NOT_FOUND, &json!("no_table"))
    );

    for (request, code) in [
        (json!({"players": []}), "invalid_players"),
        (json!({"players": ["Ana", "ana"]}), "invalid_players"),
        (
            json!({"players": ["Ana"], "turnSeconds": 5}),
            "invalid_turn_seconds",
        ),
        (
            json!({"players": ["Ana"], "agent": "trained"}),
            "model_unavailable",
        ),
    ] {
        let (status, refusal) = owner(&app, "POST", "/api/friends", Some(request)).await;
        assert!(status.is_client_error(), "{refusal}");
        assert_eq!(refusal["code"], code);
    }
    // The owner's requests need the owner's token.
    let request = Request::builder()
        .method("POST")
        .uri("/api/friends")
        .header(header::ORIGIN, OWNER_ORIGIN);
    let response = app
        .clone()
        .oneshot(request.body(Body::empty()).unwrap())
        .await
        .unwrap();
    assert_eq!(response.status(), StatusCode::UNAUTHORIZED);

    let first = open_table(&app, json!({"players": ["Ana"], "turnSeconds": 45})).await;
    assert_eq!(first["turnSeconds"], 45);
    assert_eq!(first["people"][0]["seat"], 0);
    let (status, refusal) = owner(
        &app,
        "POST",
        "/api/friends",
        Some(json!({"players": ["Eva"]})),
    )
    .await;
    assert_eq!(
        (status, &refusal["code"]),
        (StatusCode::CONFLICT, &json!("table_open"))
    );

    // A table that nobody starts stops listening by itself.
    let friend = friends(&state, &first).remove(0);
    let mut socket = friend.follow().await;
    assert_eq!(socket.next().await.unwrap()["phase"], "lobby");
    let table = state.friends.current().unwrap();
    table.inner().closes = Instant::now();
    table.clock.notify_one();
    assert_eq!(
        socket.until(|view| view["phase"] == "closed").await["seat"],
        0
    );
    assert!(socket.next().await.is_none());
    let (_, after) = owner(&app, "GET", "/api/friends", None).await;
    assert_eq!(after["table"], Value::Null);
    // The key of a closed table opens nothing, not even where it still answers: a
    // connection that was open before the table closed.
    for (method, path, body) in [
        ("GET", "/api/seat", None),
        ("GET", "/", None),
        ("POST", "/api/seat/back", Some(json!({}))),
        (
            "POST",
            "/api/seat/actions",
            Some(json!({"kind": "fold", "expectedRevision": 0})),
        ),
    ] {
        let (status, refusal) = friend.call(method, path, body).await;
        assert_eq!(
            (status, &refusal["code"]),
            (StatusCode::CONFLICT, &json!("table_closed")),
            "{method} {path}"
        );
    }

    // Another one can be opened then, with other keys.
    let second = open_table(&app, json!({"players": ["Ana"]})).await;
    assert_ne!(second["tableId"], first["tableId"]);
    assert_ne!(second["people"][0]["local"], first["people"][0]["local"]);
    owner(&app, "POST", "/api/friends/close", None).await;
}

#[test]
fn links_go_only_to_private_addresses() {
    let address = |text: &str| text.parse::<IpAddr>().unwrap();
    for (text, home, shared) in [
        ("192.168.1.20", true, false),
        ("10.0.0.7", true, false),
        ("172.16.4.4", true, false),
        ("172.32.0.1", false, false),
        ("169.254.10.10", true, false),
        ("100.64.0.1", false, true),
        ("100.127.255.254", false, true),
        ("100.128.0.1", false, false),
        ("8.8.8.8", false, false),
        ("203.0.113.9", false, false),
        ("fe80::1", false, false),
        ("2001:db8::1", false, false),
    ] {
        assert_eq!(
            (is_home(address(text)), is_shared(address(text))),
            (home, shared),
            "{text}"
        );
    }

    let chosen = |usual: Option<&str>, tailnet: Option<&str>| {
        let found = super::chosen(usual.map(address), tailnet.map(address));
        found.iter().map(IpAddr::to_string).collect::<Vec<_>>()
    };
    let (home, tailscale, provider, public) = (
        "192.168.1.20",
        "100.101.102.103",
        "100.64.0.9",
        "203.0.113.9",
    );
    // A home network, without and with a private network of its own on top.
    assert_eq!(chosen(Some(home), Some(home)), [home]);
    assert_eq!(chosen(Some(home), Some(tailscale)), [home, tailscale]);
    // The provider's own network is not the owner's, however it is reached.
    assert_eq!(chosen(Some(provider), Some(provider)), [""; 0]);
    assert_eq!(chosen(Some(provider), Some(tailscale)), [tailscale]);
    // Nor is the internet, nor a computer with no network at all.
    assert_eq!(chosen(Some(public), Some(public)), [""; 0]);
    assert_eq!(chosen(Some(public), Some(tailscale)), [tailscale]);
    assert_eq!(chosen(None, None), [""; 0]);

    for address in private_addresses() {
        assert!(is_home(address) || is_shared(address), "{address}");
    }
}

#[test]
fn every_seat_gets_its_own_key_and_a_code_that_says_its_link() {
    let keys: Vec<String> = (0..50).map(|_| new_key()).collect();
    for key in &keys {
        assert_eq!(key.len(), 22);
        assert!(key
            .bytes()
            .all(|byte| byte.is_ascii_alphanumeric() || matches!(byte, b'-' | b'_')));
        assert_eq!(keys.iter().filter(|other| *other == key).count(), 1);
    }
    let url = format!("http://192.168.100.200:3031/#{}", keys[0]);
    let link = link_view("192.168.100.200".to_owned(), url.clone())
        .ok()
        .unwrap();
    assert_eq!(link.url, url);
    assert!(link.qr.len() >= 21 && link.qr.iter().all(|row| row.len() == link.qr.len()));
    // The three corner marks of every QR code begin with seven dark squares.
    assert!(link.qr[0].starts_with("1111111") && link.qr[0].ends_with("1111111"));
    assert!(link.qr.last().unwrap().starts_with("1111111"));
}

#[test]
fn whoever_runs_out_of_time_passes_when_it_is_free_and_folds_when_it_is_not() {
    let mut game = ManagedTournament::new(
        "t".to_owned(),
        TournamentMode::Human,
        5,
        AgentSelection::Baseline,
        None,
        &[
            "Ana".to_owned(),
            "Beto".to_owned(),
            "Caro".to_owned(),
            "Dani".to_owned(),
            "Eva".to_owned(),
            "Fer".to_owned(),
        ],
    )
    .unwrap();
    game.drive(10).unwrap();
    // Before the flop the first to speak owes the big blind.
    let seat = game.acting_human().unwrap();
    let observation = game.tournament.observation(seat).unwrap();
    assert!(observation.to_call > 0);
    assert_eq!(when_absent(&observation), PlayerAction::Fold);
    // The big blind, once everyone has called, owes nothing.
    loop {
        let seat = game.acting_human().unwrap();
        let observation = game.tournament.observation(seat).unwrap();
        if observation.to_call == 0 {
            assert_eq!(when_absent(&observation), PlayerAction::Check);
            break;
        }
        game.play_human(seat, PlayerAction::Call).unwrap();
        game.drive(10).unwrap();
    }
}
