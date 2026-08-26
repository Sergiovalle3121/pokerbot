use std::collections::BTreeMap;
use std::net::IpAddr;
use std::path::Path;
use std::str::FromStr;
use std::sync::{Arc, MutexGuard};

use axum::extract::ws::{Message, WebSocket, WebSocketUpgrade};
use axum::extract::{DefaultBodyLimit, Path as AxumPath, Query, Request, State};
use axum::http::{header, HeaderMap, HeaderValue, Method, StatusCode, Uri};
use axum::middleware::{self, Next};
use axum::response::{IntoResponse, Response};
use axum::routing::{get, post};
use axum::{Json, Router};
use chrono::Utc;
use poker_engine::{
    baseline_model_hash, play_baseline_tournament, ActionBucket, BaselineBot, BaselineStyle, Card,
    EngineError, Observation, PlayerAction, Rank, ReplayEvent, SeatState, Street, Suit, Tournament,
    TournamentConfig, TournamentStatus, SCHEMA_VERSION,
};
use poker_eval::{
    build_evaluation_report, ActionRecord as StoredActionRecord, AgentManifest, BootstrapConfig,
    EvaluationMetadata, EvaluationRunRecord, EvaluationRunStatus, EvaluationSample, HandRecord,
    PromotionLabel, PromotionRules, ReplayDocument, ReplayEvent as StoredReplayEvent, ReplaySeat,
    ReplayVisibility, SqliteStore, TournamentRecord, TournamentStatus as StoredTournamentStatus,
    REPLAY_SCHEMA_VERSION,
};
use rand::random;
use serde::Deserialize;
use serde_json::json;
use tokio::sync::broadcast;
use tower_http::cors::{AllowOrigin, CorsLayer};
use tower_http::services::ServeDir;
use tower_http::trace::TraceLayer;
use uuid::Uuid;

use crate::model::{
    ActionKind, ActionLogView, ActionRequest, AgentSelection, ApiErrorBody, CardView,
    CompletedTournamentView, CreateTournamentRequest, EvaluationRequest, EvaluationStatus,
    EvaluationSummary, HealthResponse, LegalActionsView, ReplayResponse, SeatStatusView, SeatView,
    ServerEvent, SessionResponse, StreetView, TournamentMode, TournamentView,
};
use crate::onnx_agent::{OnnxModelStatus, ACTION_SCHEMA_VERSION, FEATURE_SCHEMA_VERSION};
use crate::state::{AppState, ManagedTournament};

const CANDIDATE_AGENT_ID: &str = "baseline-tag-candidate-v1";

pub fn build_router(state: AppState, static_directory: Option<&Path>) -> Router {
    let allowed_origin = HeaderValue::from_str(&state.config.allowed_origin)
        .expect("AppState validates its exact allowed origin");
    let cors = CorsLayer::new()
        .allow_origin(AllowOrigin::exact(allowed_origin))
        .allow_methods([Method::GET, Method::POST, Method::OPTIONS])
        .allow_headers([header::AUTHORIZATION, header::CONTENT_TYPE]);

    let protected_api = Router::new()
        .route(
            "/api/tournaments",
            get(list_tournaments).post(create_tournament),
        )
        .route("/api/tournaments/{id}", get(get_tournament))
        .route("/api/tournaments/{id}/replay", get(get_replay))
        .route("/api/tournaments/{id}/actions", post(apply_action))
        .route("/api/evaluations", post(run_evaluation))
        .route("/api/models/onnx", get(onnx_model_status))
        .route_layer(middleware::from_fn_with_state(
            state.clone(),
            api_security_guard,
        ));

    let mut router = Router::new()
        .route("/api/health", get(health))
        .route(
            "/api/session",
            get(session).route_layer(middleware::from_fn_with_state(
                state.clone(),
                session_origin_guard,
            )),
        )
        .merge(protected_api)
        .route(
            "/ws",
            get(websocket_upgrade).route_layer(middleware::from_fn_with_state(
                state.clone(),
                websocket_security_guard,
            )),
        )
        .with_state(state)
        .layer(DefaultBodyLimit::max(16 * 1024))
        .layer(cors)
        .layer(TraceLayer::new_for_http())
        .layer(middleware::from_fn(api_no_store));

    if let Some(directory) = static_directory.filter(|directory| directory.is_dir()) {
        router = router
            .fallback_service(ServeDir::new(directory).append_index_html_on_directories(true));
    }
    router
}

async fn api_no_store(request: Request, next: Next) -> Response {
    let is_api = request.uri().path().starts_with("/api/");
    let mut response = next.run(request).await;
    if is_api {
        response
            .headers_mut()
            .insert(header::CACHE_CONTROL, HeaderValue::from_static("no-store"));
    }
    response
}

async fn api_security_guard(
    State(state): State<AppState>,
    request: Request,
    next: Next,
) -> Result<Response, AppError> {
    require_exact_origin(request.headers(), &state)?;
    require_bearer(request.headers(), &state)?;
    Ok(next.run(request).await)
}

async fn websocket_security_guard(
    State(state): State<AppState>,
    request: Request,
    next: Next,
) -> Result<Response, AppError> {
    require_exact_origin(request.headers(), &state)?;
    require_websocket_bearer(request.headers(), &state)?;
    Ok(next.run(request).await)
}

async fn session_origin_guard(
    State(state): State<AppState>,
    request: Request,
    next: Next,
) -> Result<Response, AppError> {
    require_exact_origin(request.headers(), &state)?;
    Ok(next.run(request).await)
}

fn require_exact_origin(headers: &HeaderMap, state: &AppState) -> Result<(), AppError> {
    let actual = headers
        .get(header::ORIGIN)
        .and_then(|value| value.to_str().ok());
    if actual != Some(state.config.allowed_origin.as_str()) {
        return Err(AppError::forbidden(
            "origin_required",
            "La solicitud no procede del origen local autorizado.",
        ));
    }
    Ok(())
}

fn require_bearer(headers: &HeaderMap, state: &AppState) -> Result<(), AppError> {
    let candidate = headers
        .get(header::AUTHORIZATION)
        .and_then(|value| value.to_str().ok())
        .and_then(|value| value.split_once(' '))
        .filter(|(scheme, _)| scheme.eq_ignore_ascii_case("bearer"))
        .map(|(_, token)| token);
    if !candidate.is_some_and(|token| constant_time_eq(token, &state.config.auth_token)) {
        return Err(AppError::unauthorized(
            "bearer_required",
            "Falta el token bearer local o no es válido.",
        ));
    }
    Ok(())
}

fn constant_time_eq(left: &str, right: &str) -> bool {
    let left = left.as_bytes();
    let right = right.as_bytes();
    let mut difference = left.len() ^ right.len();
    for index in 0..left.len().max(right.len()) {
        difference |= usize::from(
            left.get(index).copied().unwrap_or(0) ^ right.get(index).copied().unwrap_or(0),
        );
    }
    difference == 0
}

/// Tower CORS and the WebSocket upgrade both use this strict origin predicate.
pub fn is_loopback_origin(origin: &HeaderValue) -> bool {
    let Ok(origin) = origin.to_str() else {
        return false;
    };
    let Ok(uri) = Uri::from_str(origin) else {
        return false;
    };
    if !matches!(uri.scheme_str(), Some("http" | "https")) {
        return false;
    }
    let Some(host) = uri.host() else {
        return false;
    };
    if host.eq_ignore_ascii_case("localhost") {
        return true;
    }
    host.trim_start_matches('[')
        .trim_end_matches(']')
        .parse::<IpAddr>()
        .is_ok_and(|address| address.is_loopback())
}

async fn health(State(state): State<AppState>) -> Json<HealthResponse> {
    Json(HealthResponse {
        status: "ok",
        service: "pokerlab-server",
        schema_version: SCHEMA_VERSION,
        database_schema_version: state.database_schema_version,
    })
}

async fn session(State(state): State<AppState>) -> impl IntoResponse {
    (
        [(header::CACHE_CONTROL, "no-store")],
        Json(SessionResponse {
            access_token: state.config.auth_token.clone(),
            token_type: "Bearer",
            websocket_protocol: format!("bearer.{}", state.config.auth_token),
            allowed_origin: state.config.allowed_origin.clone(),
        }),
    )
}

async fn create_tournament(
    State(state): State<AppState>,
    Json(request): Json<CreateTournamentRequest>,
) -> Result<Json<TournamentView>, AppError> {
    let seed = request.seed.unwrap_or_else(random);
    let tournament_id = Uuid::new_v4().to_string();
    if request.agent == AgentSelection::OnnxSmoke && state.onnx_factory.is_none() {
        return Err(AppError::conflict(
            "model_unavailable",
            "El modelo ONNX solicitado no está disponible; consulte /api/models/onnx.",
        ));
    }
    let mut managed = ManagedTournament::new(
        tournament_id.clone(),
        request.mode,
        seed,
        request.agent,
        state.onnx_factory.as_ref(),
        &state.tabular_factory,
    )
    .map_err(AppError::engine)?;
    managed
        .drive(state.config.max_actions_per_tournament)
        .map_err(AppError::engine)?;
    persist_new_tournament(&state, &managed)?;
    if managed.tournament.status == TournamentStatus::Complete {
        persist_completion(&state, &mut managed)?;
    }
    let view = tournament_view(&managed)?;
    let managed = Arc::new(std::sync::Mutex::new(managed));
    state
        .tournaments
        .write()
        .await
        .insert(tournament_id, managed);
    let _ = state.events.send(ServerEvent::Snapshot {
        tournament: view.clone(),
    });
    Ok(Json(view))
}

async fn onnx_model_status(State(state): State<AppState>) -> Json<OnnxModelStatus> {
    Json(state.onnx_status.clone())
}

async fn list_tournaments(
    State(state): State<AppState>,
) -> Result<Json<Vec<CompletedTournamentView>>, AppError> {
    let stored = lock_store(&state)?
        .list_completed_tournaments()
        .map_err(AppError::storage)?;
    Ok(Json(
        stored
            .into_iter()
            .map(|tournament| CompletedTournamentView {
                tournament_id: tournament.tournament_id,
                ruleset_id: tournament.ruleset_id,
                ruleset_version: tournament.ruleset_version,
                replay_hash: tournament.replay_hash,
                started_at_utc: tournament.started_at_utc,
                completed_at_utc: tournament.completed_at_utc,
            })
            .collect(),
    ))
}

async fn get_tournament(
    State(state): State<AppState>,
    AxumPath(tournament_id): AxumPath<String>,
) -> Result<Json<TournamentView>, AppError> {
    let managed = find_tournament(&state, &tournament_id).await?;
    let guard = lock_tournament(&managed)?;
    Ok(Json(tournament_view(&guard)?))
}

async fn get_replay(
    State(state): State<AppState>,
    AxumPath(tournament_id): AxumPath<String>,
) -> Result<Json<ReplayResponse>, AppError> {
    let managed = state.tournaments.read().await.get(&tournament_id).cloned();
    if let Some(managed) = managed {
        let mut guard = lock_tournament(&managed)?;
        if guard.tournament.status != TournamentStatus::Complete {
            return Err(AppError::conflict(
                "replay_sealed",
                "El replay privado permanece sellado hasta finalizar el torneo.",
            ));
        }
        persist_completion(&state, &mut guard)?;
    }
    let replay = lock_store(&state)?
        .load_replay(&tournament_id)
        .map_err(AppError::storage)?
        .ok_or_else(|| {
            AppError::not_found(
                "replay_not_found",
                "No existe un replay final con ese identificador.",
            )
        })?;
    let replay_hash = replay
        .canonical_hash_sha256()
        .map_err(|_| AppError::internal("replay_hash", "El replay final no es válido."))?;
    Ok(Json(ReplayResponse {
        replay_hash,
        replay,
    }))
}

async fn apply_action(
    State(state): State<AppState>,
    AxumPath(tournament_id): AxumPath<String>,
    Json(request): Json<ActionRequest>,
) -> Result<Json<TournamentView>, AppError> {
    let managed = find_tournament(&state, &tournament_id).await?;
    let view = {
        let mut guard = lock_tournament(&managed)?;
        if guard.mode != TournamentMode::Human {
            return Err(AppError::conflict(
                "auto_mode",
                "Los torneos automáticos no aceptan acciones humanas.",
            ));
        }
        if request.expected_revision != guard.decision_revision {
            return Err(AppError::conflict(
                "stale_decision",
                "La decisión ya cambió; actualice el estado antes de actuar.",
            ));
        }
        if guard.tournament.status == TournamentStatus::Complete {
            return Err(AppError::conflict(
                "tournament_complete",
                "El torneo ya terminó.",
            ));
        }
        let hero_seat = guard.hero_seat.ok_or_else(|| {
            AppError::internal("missing_hero", "El torneo no tiene asiento humano.")
        })?;
        let observation = guard
            .tournament
            .observation(hero_seat)
            .map_err(AppError::engine)?;
        let action = resolve_action(&observation, &request)?;
        guard
            .tournament
            .apply_action(hero_seat, action)
            .map_err(AppError::engine)?;
        guard.record_decision();
        guard
            .drive(state.config.max_actions_per_tournament)
            .map_err(AppError::engine)?;
        if guard.tournament.status == TournamentStatus::Complete {
            persist_completion(&state, &mut guard)?;
        }
        tournament_view(&guard)?
    };
    let _ = state.events.send(ServerEvent::Snapshot {
        tournament: view.clone(),
    });
    Ok(Json(view))
}

async fn run_evaluation(
    State(state): State<AppState>,
    Json(request): Json<EvaluationRequest>,
) -> Result<Json<EvaluationSummary>, AppError> {
    if request.tournaments == 0 || request.tournaments > state.config.max_evaluation_tournaments {
        return Err(AppError::bad_request(
            "evaluation_limit",
            format!(
                "tournaments debe estar entre 1 y {}.",
                state.config.max_evaluation_tournaments
            ),
        ));
    }
    let bootstrap_iterations = request.bootstrap_iterations.unwrap_or(2_000);
    if bootstrap_iterations == 0 || bootstrap_iterations > state.config.max_bootstrap_iterations {
        return Err(AppError::bad_request(
            "bootstrap_limit",
            format!(
                "bootstrapIterations debe estar entre 1 y {}.",
                state.config.max_bootstrap_iterations
            ),
        ));
    }
    let _evaluation_permit = state
        .evaluation_gate
        .clone()
        .try_acquire_owned()
        .map_err(|_| {
            AppError::too_many_requests(
                "evaluation_busy",
                "Ya hay una evaluación local en ejecución.",
            )
        })?;

    let evaluation_id = Uuid::new_v4().to_string();
    let seed = request.seed.unwrap_or_else(random);
    let max_actions = state.config.max_actions_per_tournament;
    let computation_id = evaluation_id.clone();
    let computation = tokio::task::spawn_blocking(move || {
        compute_evaluation(
            computation_id,
            request.tournaments,
            seed,
            bootstrap_iterations,
            max_actions,
        )
    })
    .await
    .map_err(|_| AppError::internal("evaluation_join", "La evaluación se interrumpió."))??;

    persist_evaluation(
        &state,
        &evaluation_id,
        seed,
        bootstrap_iterations,
        &computation.report,
    )?;
    let _ = state.events.send(ServerEvent::EvaluationCompleted {
        evaluation: computation.summary.clone(),
    });
    Ok(Json(computation.summary))
}

async fn websocket_upgrade(
    State(state): State<AppState>,
    Query(subscription): Query<WebSocketSubscription>,
    headers: HeaderMap,
    websocket: WebSocketUpgrade,
) -> Result<Response, AppError> {
    require_exact_origin(&headers, &state)?;
    require_websocket_bearer(&headers, &state)?;
    if subscription.tournament_id.trim().is_empty() {
        return Err(AppError::bad_request(
            "websocket_subscription",
            "tournamentId es obligatorio.",
        ));
    }
    let managed = find_tournament(&state, &subscription.tournament_id).await?;
    let initial = {
        let guard = lock_tournament(&managed)?;
        tournament_view(&guard)?
    };
    let receiver = state.events.subscribe();
    let tournament_id = subscription.tournament_id;
    Ok(websocket
        .max_message_size(64 * 1024)
        .protocols(["pokerlab.v1"])
        .on_upgrade(move |socket| handle_websocket(socket, receiver, tournament_id, initial)))
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct WebSocketSubscription {
    tournament_id: String,
}

fn require_websocket_bearer(headers: &HeaderMap, state: &AppState) -> Result<(), AppError> {
    let expected = format!("bearer.{}", state.config.auth_token);
    let protocols = headers
        .get("sec-websocket-protocol")
        .and_then(|value| value.to_str().ok());
    let authorized = protocols.is_some_and(|value| {
        let mut version = false;
        let mut bearer = false;
        for protocol in value.split(',').map(str::trim) {
            version |= protocol == "pokerlab.v1";
            bearer |= constant_time_eq(protocol, &expected);
        }
        version && bearer
    });
    if !authorized {
        return Err(AppError::unauthorized(
            "websocket_bearer_required",
            "El WebSocket requiere los subprotocolos pokerlab.v1 y bearer.<token>.",
        ));
    }
    Ok(())
}

async fn handle_websocket(
    mut socket: WebSocket,
    mut receiver: broadcast::Receiver<ServerEvent>,
    tournament_id: String,
    initial: TournamentView,
) {
    if send_event(
        &mut socket,
        &ServerEvent::Connected {
            schema_version: SCHEMA_VERSION,
        },
    )
    .await
    .is_err()
    {
        return;
    }
    if send_event(
        &mut socket,
        &ServerEvent::Snapshot {
            tournament: initial,
        },
    )
    .await
    .is_err()
    {
        return;
    }

    loop {
        tokio::select! {
            incoming = socket.recv() => match incoming {
                Some(Ok(Message::Close(frame))) => {
                    let _ = socket.send(Message::Close(frame)).await;
                    break;
                }
                None | Some(Err(_)) => break,
                _ => {}
            },
            event = receiver.recv() => match event {
                Ok(event) if event_matches_subscription(&event, &tournament_id) => {
                    if send_event(&mut socket, &event).await.is_err() {
                        break;
                    }
                }
                Ok(_) => {}
                Err(broadcast::error::RecvError::Lagged(_)) => {
                    if send_event(&mut socket, &ServerEvent::ResyncRequired).await.is_err() {
                        break;
                    }
                }
                Err(broadcast::error::RecvError::Closed) => break,
            }
        }
    }
}

fn event_matches_subscription(event: &ServerEvent, tournament_id: &str) -> bool {
    matches!(
        event,
        ServerEvent::Snapshot { tournament } if tournament.tournament_id == tournament_id
    )
}

async fn send_event(socket: &mut WebSocket, event: &ServerEvent) -> Result<(), ()> {
    let encoded = serde_json::to_string(event).map_err(|_| ())?;
    socket
        .send(Message::Text(encoded.into()))
        .await
        .map_err(|_| ())
}

async fn find_tournament(
    state: &AppState,
    tournament_id: &str,
) -> Result<Arc<std::sync::Mutex<ManagedTournament>>, AppError> {
    state
        .tournaments
        .read()
        .await
        .get(tournament_id)
        .cloned()
        .ok_or_else(|| {
            AppError::not_found(
                "tournament_not_found",
                format!("No existe el torneo {tournament_id}."),
            )
        })
}

fn lock_tournament(
    managed: &Arc<std::sync::Mutex<ManagedTournament>>,
) -> Result<MutexGuard<'_, ManagedTournament>, AppError> {
    managed.lock().map_err(|_| {
        AppError::internal("state_poisoned", "El estado del torneo no está disponible.")
    })
}

fn lock_store(state: &AppState) -> Result<MutexGuard<'_, SqliteStore>, AppError> {
    state
        .store
        .lock()
        .map_err(|_| AppError::internal("storage_poisoned", "La base local no está disponible."))
}

fn persist_new_tournament(state: &AppState, managed: &ManagedTournament) -> Result<(), AppError> {
    let now = now_utc();
    let record = TournamentRecord {
        tournament_id: managed.id.clone(),
        ruleset_id: managed.tournament.config.preset_id.clone(),
        ruleset_version: managed.tournament.config.schema_version,
        seed: managed.seed,
        status: StoredTournamentStatus::Running,
        config: serde_json::to_value(&managed.tournament.config).map_err(|_| {
            AppError::internal("config_json", "No se pudo guardar la configuración.")
        })?,
        started_at_utc: now.clone(),
        completed_at_utc: None,
    };
    let store = lock_store(state)?;
    let agents = managed
        .agent_manifests
        .iter()
        .flatten()
        .map(|manifest| (manifest.agent_id.as_str(), manifest))
        .collect::<BTreeMap<_, _>>();
    for manifest in agents.into_values() {
        store
            .upsert_agent(manifest, &record.started_at_utc)
            .map_err(AppError::storage)?;
    }
    store.insert_tournament(&record).map_err(AppError::storage)
}

fn persist_completion(state: &AppState, managed: &mut ManagedTournament) -> Result<(), AppError> {
    if managed.completion_persisted {
        return Ok(());
    }
    if managed.tournament.status != TournamentStatus::Complete {
        return Err(AppError::conflict(
            "replay_sealed",
            "Los datos privados solo pueden persistirse al finalizar.",
        ));
    }
    let completed_at = now_utc();
    let (hands, actions) = completion_rows(managed, &completed_at)?;
    let replay = completed_replay(managed)?;
    let mut store = lock_store(state)?;
    store
        .persist_completed_tournament(&managed.id, &hands, &actions, &replay, &completed_at)
        .map_err(AppError::storage)?;
    managed.completion_persisted = true;
    Ok(())
}

#[derive(Clone)]
struct HandDraft {
    hand_number: u32,
    level_index: u32,
    button_seat: u8,
    small_blind: i64,
    big_blind: i64,
    result: Option<poker_engine::HandResult>,
}

fn completion_rows(
    managed: &ManagedTournament,
    timestamp: &str,
) -> Result<(Vec<HandRecord>, Vec<StoredActionRecord>), AppError> {
    let events = managed.tournament.full_replay().map_err(AppError::engine)?;
    let mut hands = BTreeMap::<u32, HandDraft>::new();
    let mut actions = Vec::new();

    for event in events {
        match event {
            ReplayEvent::HandStarted {
                hand_number,
                level_index,
                button,
                small_blind,
                big_blind,
                ..
            } => {
                let hand_number = u32::try_from(*hand_number).map_err(|_| {
                    AppError::internal("hand_number", "Número de mano fuera de rango.")
                })?;
                hands.insert(
                    hand_number,
                    HandDraft {
                        hand_number,
                        level_index: u32::try_from(*level_index).map_err(|_| {
                            AppError::internal("level_index", "Nivel fuera de rango.")
                        })?,
                        button_seat: u8::try_from(*button).map_err(|_| {
                            AppError::internal("button_seat", "Asiento fuera de rango.")
                        })?,
                        small_blind: i64::try_from(*small_blind).map_err(|_| {
                            AppError::internal("small_blind", "Ciega fuera de rango.")
                        })?,
                        big_blind: i64::try_from(*big_blind).map_err(|_| {
                            AppError::internal("big_blind", "Ciega fuera de rango.")
                        })?,
                        result: None,
                    },
                );
            }
            ReplayEvent::Action {
                hand_number,
                record,
            } => {
                let hand_number = u32::try_from(*hand_number).map_err(|_| {
                    AppError::internal("hand_number", "Número de mano fuera de rango.")
                })?;
                let sequence = u32::try_from(record.sequence).map_err(|_| {
                    AppError::internal("action_sequence", "Secuencia fuera de rango.")
                })?;
                let amount = i64::try_from(record.paid)
                    .map_err(|_| AppError::internal("action_amount", "Importe fuera de rango."))?;
                let agent_id = managed
                    .agent_id_for_decision(record.seat, record.decision_model_hash.as_deref())
                    .map_err(AppError::engine)?;
                actions.push(StoredActionRecord {
                    tournament_id: managed.id.clone(),
                    hand_id: hand_storage_id(&managed.id, hand_number),
                    sequence,
                    agent_id: agent_id.clone(),
                    seat: u8::try_from(record.seat).map_err(|_| {
                        AppError::internal("action_seat", "Asiento fuera de rango.")
                    })?,
                    street: street_storage_name(record.street).to_owned(),
                    action_kind: action_storage_name(record.action).to_owned(),
                    amount,
                    observation_hash: None,
                    decision: serde_json::to_value(record).map_err(|_| {
                        AppError::internal("action_json", "No se pudo serializar la acción.")
                    })?,
                    model_hash: record.decision_model_hash.clone(),
                    latency_micros: record.decision_latency_micros.unwrap_or(0),
                    created_at_utc: timestamp.to_owned(),
                });
            }
            ReplayEvent::HandEnded { result } => {
                let hand_number = u32::try_from(result.hand_number).map_err(|_| {
                    AppError::internal("hand_number", "Número de mano fuera de rango.")
                })?;
                let hand = hands.get_mut(&hand_number).ok_or_else(|| {
                    AppError::internal("hand_order", "Falta el inicio de una mano finalizada.")
                })?;
                hand.result = Some(result.clone());
            }
            _ => {}
        }
    }

    let hands = hands
        .into_values()
        .map(|draft| {
            let result = draft.result.ok_or_else(|| {
                AppError::internal("hand_result", "Una mano no tiene resultado final.")
            })?;
            Ok(HandRecord {
                hand_id: hand_storage_id(&managed.id, draft.hand_number),
                tournament_id: managed.id.clone(),
                hand_number: draft.hand_number,
                level_index: draft.level_index,
                button_seat: draft.button_seat,
                small_blind: draft.small_blind,
                big_blind: draft.big_blind,
                board: serde_json::to_value(&result.board).map_err(|_| {
                    AppError::internal("board_json", "No se pudo serializar el board.")
                })?,
                result: Some(serde_json::to_value(&result).map_err(|_| {
                    AppError::internal("result_json", "No se pudo serializar el resultado.")
                })?),
                replay_hash: None,
                started_at_utc: timestamp.to_owned(),
                completed_at_utc: Some(timestamp.to_owned()),
            })
        })
        .collect::<Result<Vec<_>, AppError>>()?;
    Ok((hands, actions))
}

fn completed_replay(managed: &ManagedTournament) -> Result<ReplayDocument, AppError> {
    let events = managed.tournament.full_replay().map_err(AppError::engine)?;
    let mut current_hand = 1u32;
    let mut replay_events = Vec::with_capacity(events.len());
    for (sequence, event) in events.iter().enumerate() {
        let event_hand = engine_event_hand(event, current_hand)?;
        current_hand = current_hand.max(event_hand);
        let visibility = if matches!(
            event,
            ReplayEvent::TournamentStarted { .. } | ReplayEvent::HoleCardsDealt { .. }
        ) {
            ReplayVisibility::AuditPrivate
        } else {
            ReplayVisibility::Public
        };
        let actor_seat = match event {
            ReplayEvent::ForcedBet { seat, .. } => Some(*seat as u8),
            ReplayEvent::Action { record, .. } => Some(record.seat as u8),
            _ => None,
        };
        replay_events.push(StoredReplayEvent {
            sequence: sequence as u64,
            hand_number: event_hand,
            event_type: engine_event_name(event).to_owned(),
            actor_seat,
            visibility,
            payload: serde_json::to_value(event).map_err(|_| {
                AppError::internal("replay_json", "No se pudo serializar el replay.")
            })?,
        });
    }

    Ok(ReplayDocument {
        schema_version: REPLAY_SCHEMA_VERSION,
        tournament_id: managed.id.clone(),
        ruleset_id: managed.tournament.config.preset_id.clone(),
        ruleset_version: managed.tournament.config.schema_version,
        tournament_seed: managed.seed,
        seats: managed
            .tournament
            .players
            .iter()
            .map(|player| {
                let agent_manifest_hash = managed.agent_manifest_hashes[player.seat].clone();
                Ok(ReplaySeat {
                    seat: player.seat as u8,
                    participant_id: format!("seat-{}", player.seat),
                    is_human: Some(player.seat) == managed.hero_seat,
                    agent_manifest_hash,
                })
            })
            .collect::<Result<Vec<_>, AppError>>()?,
        events: replay_events,
    })
}

fn engine_event_hand(event: &ReplayEvent, fallback: u32) -> Result<u32, AppError> {
    let number = match event {
        ReplayEvent::TournamentStarted { .. } => 1,
        ReplayEvent::HandStarted { hand_number, .. }
        | ReplayEvent::HoleCardsDealt { hand_number, .. }
        | ReplayEvent::ForcedBet { hand_number, .. }
        | ReplayEvent::Action { hand_number, .. }
        | ReplayEvent::BoardDealt { hand_number, .. }
        | ReplayEvent::PotAwarded { hand_number, .. }
        | ReplayEvent::PlayersEliminated { hand_number, .. } => *hand_number,
        ReplayEvent::HandEnded { result } => result.hand_number,
        ReplayEvent::TournamentEnded { .. } => fallback as u64,
    };
    u32::try_from(number)
        .map_err(|_| AppError::internal("replay_hand", "Número de mano fuera de rango."))
}

fn engine_event_name(event: &ReplayEvent) -> &'static str {
    match event {
        ReplayEvent::TournamentStarted { .. } => "tournament_started",
        ReplayEvent::HandStarted { .. } => "hand_started",
        ReplayEvent::HoleCardsDealt { .. } => "hole_cards_dealt",
        ReplayEvent::ForcedBet { .. } => "forced_bet",
        ReplayEvent::Action { .. } => "action",
        ReplayEvent::BoardDealt { .. } => "board_dealt",
        ReplayEvent::PotAwarded { .. } => "pot_awarded",
        ReplayEvent::PlayersEliminated { .. } => "players_eliminated",
        ReplayEvent::HandEnded { .. } => "hand_ended",
        ReplayEvent::TournamentEnded { .. } => "tournament_ended",
    }
}

fn hand_storage_id(tournament_id: &str, hand_number: u32) -> String {
    format!("{tournament_id}:hand:{hand_number}")
}

fn street_storage_name(street: Street) -> &'static str {
    match street {
        Street::Preflop => "preflop",
        Street::Flop => "flop",
        Street::Turn => "turn",
        Street::River => "river",
        Street::Complete => "complete",
    }
}

fn action_storage_name(action: PlayerAction) -> &'static str {
    match action {
        PlayerAction::Fold => "fold",
        PlayerAction::Check => "check",
        PlayerAction::Call => "call",
        PlayerAction::RaiseTo(_) => "raise_to",
    }
}

fn persist_evaluation(
    state: &AppState,
    evaluation_id: &str,
    seed: u64,
    bootstrap_iterations: u32,
    report: &poker_eval::EvaluationReport,
) -> Result<(), AppError> {
    let now = now_utc();
    let store = lock_store(state)?;
    let manifest = AgentManifest::new(
        CANDIDATE_AGENT_ID,
        "Baseline TAG candidate",
        baseline_model_hash(BaselineStyle::Tag),
        "rust-baseline",
        FEATURE_SCHEMA_VERSION,
        ACTION_SCHEMA_VERSION,
    );
    store
        .upsert_agent(&manifest, &now)
        .map_err(AppError::storage)?;
    store
        .upsert_evaluation_run(&EvaluationRunRecord {
            evaluation_run_id: evaluation_id.to_owned(),
            candidate_agent_id: CANDIDATE_AGENT_ID.to_owned(),
            config_id: "sng6_regular_65_35_v1".to_owned(),
            config_version: 1,
            status: EvaluationRunStatus::Completed,
            seed,
            lineup: json!({"lineupId": "baseline-mixed-v1", "seatRotation": "cyclic"}),
            bootstrap_iterations: bootstrap_iterations as u64,
            report: Some(report.clone()),
            created_at_utc: now.clone(),
            completed_at_utc: Some(now),
        })
        .map_err(AppError::storage)
}

struct EvaluationComputation {
    summary: EvaluationSummary,
    report: poker_eval::EvaluationReport,
}

fn compute_evaluation(
    evaluation_id: String,
    tournaments: u32,
    seed: u64,
    bootstrap_iterations: u32,
    max_actions: usize,
) -> Result<EvaluationComputation, AppError> {
    let config = TournamentConfig::default();
    let mut samples = Vec::with_capacity(tournaments as usize);
    let styles = [
        BaselineStyle::Tag,
        BaselineStyle::Lag,
        BaselineStyle::Nit,
        BaselineStyle::CallingStation,
        BaselineStyle::Random,
        BaselineStyle::Shove,
    ];
    for index in 0..tournaments {
        let candidate_seat = index as usize % 6;
        let tournament_seed = seed.wrapping_add((index / 6) as u64);
        let names = (0..6)
            .map(|seat| {
                if seat == candidate_seat {
                    "Candidate".to_owned()
                } else {
                    format!("Baseline-{seat}")
                }
            })
            .collect();
        let mut tournament =
            Tournament::new(config.clone(), names, tournament_seed).map_err(AppError::engine)?;
        let mut bots = (0..6)
            .map(|seat| {
                let style = if seat == candidate_seat {
                    BaselineStyle::Tag
                } else {
                    styles[seat]
                };
                BaselineBot::new(
                    style,
                    tournament_seed ^ (seat as u64 + 1).wrapping_mul(0xd6e8_feb8_6659_fd93),
                )
            })
            .collect::<Vec<_>>();
        play_baseline_tournament(&mut tournament, &mut bots, max_actions)
            .map_err(AppError::engine)?;
        let player = &tournament.players[candidate_seat];
        let place = player.place.ok_or_else(|| {
            AppError::internal(
                "evaluation_place",
                "El torneo evaluado no produjo un puesto.",
            )
        })?;
        samples.push(EvaluationSample {
            sample_id: format!("{evaluation_id}-{index}"),
            seed: tournament_seed,
            lineup_id: "baseline-mixed-v1".to_owned(),
            candidate_seat: candidate_seat as u8,
            finish_position: place as u8,
            payout: player.prize as f64,
            entry_fee: config.entry_fee as f64,
            cashed: place <= config.payouts.len() && player.prize > 0,
            paired_baselines: Vec::new(),
        });
    }

    let report = build_evaluation_report(
        EvaluationMetadata {
            evaluation_id: evaluation_id.clone(),
            generated_at_utc: now_utc(),
            config_id: config.preset_id,
            config_version: config.schema_version,
            candidate_agent_id: CANDIDATE_AGENT_ID.to_owned(),
            evaluation_seed: seed,
            paid_places: config.payouts.len() as u8,
            expected_seats: config.max_players as u8,
        },
        &samples,
        BootstrapConfig {
            iterations: bootstrap_iterations as usize,
            confidence: 0.95,
            seed,
        },
        &PromotionRules::default(),
        tournaments.is_multiple_of(6),
    )
    .map_err(|error| AppError::internal("evaluation_metrics", error.to_string()))?;
    let status = match report.promotion.label {
        PromotionLabel::Strong => EvaluationStatus::Strong,
        PromotionLabel::Experimental => EvaluationStatus::Experimental,
    };
    let summary = EvaluationSummary {
        evaluation_id,
        candidate_agent_id: CANDIDATE_AGENT_ID,
        tournaments: report.aggregate.tournaments,
        roi: report.aggregate.roi,
        roi_low: report.aggregate.roi_ci.lower,
        roi_high: report.aggregate.roi_ci.upper,
        first_rate: report.aggregate.first_place_rate,
        cash_rate: report.aggregate.cash_rate,
        avg_place: report.aggregate.mean_finish,
        status,
    };
    Ok(EvaluationComputation { summary, report })
}

fn resolve_action(
    observation: &Observation,
    request: &ActionRequest,
) -> Result<PlayerAction, AppError> {
    if request.kind != ActionKind::Raise && request.raise_to.is_some() {
        return Err(AppError::bad_request(
            "unexpected_raise_to",
            "raiseTo solo se acepta con kind=raise.",
        ));
    }
    match request.kind {
        ActionKind::Fold => observation
            .legal_actions
            .iter()
            .find(|action| action.bucket == ActionBucket::Fold)
            .map(|action| action.action)
            .ok_or_else(|| AppError::bad_request("illegal_action", "Fold no está disponible.")),
        ActionKind::CheckCall => observation
            .legal_actions
            .iter()
            .find(|action| action.bucket == ActionBucket::CheckCall)
            .map(|action| action.action)
            .ok_or_else(|| {
                AppError::bad_request("illegal_action", "Check/call no está disponible.")
            }),
        ActionKind::Raise => {
            let raise_to = request.raise_to.ok_or_else(|| {
                AppError::bad_request("missing_raise_to", "raiseTo es obligatorio para raise.")
            })?;
            if raise_to > observation.maximum_raise_to
                || observation.minimum_raise_to.is_none()
                || raise_to < observation.minimum_raise_to.unwrap_or(u64::MAX)
            {
                return Err(AppError::bad_request(
                    "illegal_raise",
                    "raiseTo está fuera del rango legal.",
                ));
            }
            Ok(PlayerAction::RaiseTo(raise_to))
        }
        ActionKind::AllIn => observation
            .legal_actions
            .iter()
            .find(|action| action.bucket == ActionBucket::AllIn)
            .or_else(|| {
                observation
                    .legal_actions
                    .iter()
                    .find(|action| action.is_all_in)
            })
            .map(|action| action.action)
            .ok_or_else(|| AppError::bad_request("illegal_action", "All-in no está disponible.")),
    }
}

fn tournament_view(managed: &ManagedTournament) -> Result<TournamentView, AppError> {
    let tournament = &managed.tournament;
    let completed = tournament.status == TournamentStatus::Complete;
    let hero_observation = match (managed.hero_seat, tournament.current_actor()) {
        (Some(hero), Some(actor)) if hero == actor && !completed => {
            Some(tournament.observation(hero).map_err(AppError::engine)?)
        }
        _ => None,
    };
    if managed.mode == TournamentMode::Human && !completed && hero_observation.is_none() {
        return Err(AppError::internal(
            "unsafe_snapshot_boundary",
            "La vista solo puede emitirse en el turno del héroe.",
        ));
    }

    let (hand_index, level_index, street, button, actor, pot, board, seats, legal_actions) =
        if let Some(observation) = hero_observation.as_ref() {
            let seats = live_seats(managed, observation);
            let legal_actions = Some(legal_actions_view(observation, &seats));
            (
                observation.hand_number,
                tournament.completed_hands as usize / tournament.config.hands_per_level as usize,
                street_view(observation.street),
                observation.button,
                Some(observation.acting_seat),
                observation.pot,
                observation.board.iter().copied().map(card_view).collect(),
                seats,
                legal_actions,
            )
        } else {
            let result = tournament.last_hand_result();
            (
                result
                    .map(|result| result.hand_number)
                    .unwrap_or(tournament.completed_hands),
                tournament.completed_hands.saturating_sub(1) as usize
                    / tournament.config.hands_per_level as usize,
                StreetView::Showdown,
                tournament.button.unwrap_or(0),
                None,
                0,
                result
                    .map(|result| result.board.iter().copied().map(card_view).collect())
                    .unwrap_or_default(),
                completed_seats(managed),
                None,
            )
        };
    let message = if completed {
        tournament
            .winner()
            .map(|winner| format!("{} gana el torneo", winner.name))
            .unwrap_or_else(|| "Torneo completado".to_owned())
    } else if managed.agent_selection == AgentSelection::OnnxSmoke {
        "Tu turno · ONNX untrained_smoke (experimental)".to_owned()
    } else {
        "Tu turno".to_owned()
    };

    Ok(TournamentView {
        schema_version: SCHEMA_VERSION,
        tournament_id: managed.id.clone(),
        ruleset_id: tournament.config.preset_id.clone(),
        seed: if completed {
            managed.seed.to_string()
        } else {
            "redacted".to_owned()
        },
        mode: managed.mode,
        agent_selection: managed.agent_selection,
        agent_label: match managed.agent_selection {
            AgentSelection::Baseline => "baseline",
            AgentSelection::TabularMc => "trained_candidate/experimental",
            AgentSelection::OnnxSmoke => "untrained_smoke/experimental",
        },
        decision_revision: managed.decision_revision,
        hand_index,
        level_index,
        street,
        button_seat: button,
        acting_seat: actor,
        pot,
        board,
        seats,
        hero_seat: managed.hero_seat,
        legal_actions,
        logs: safe_logs(tournament),
        completed,
        message,
    })
}

fn live_seats(managed: &ManagedTournament, observation: &Observation) -> Vec<SeatView> {
    observation
        .players
        .iter()
        .map(|player| {
            let cards = (Some(player.seat) == managed.hero_seat).then(|| {
                observation
                    .hero_hole_cards
                    .iter()
                    .copied()
                    .map(card_view)
                    .collect()
            });
            let last_action = observation
                .action_history
                .iter()
                .rev()
                .find(|record| record.seat == player.seat)
                .map(|record| action_label(record.action));
            SeatView {
                seat: player.seat,
                name: player.name.clone(),
                stack: player.stack,
                bet: player.street_contribution,
                status: seat_status(player.state),
                is_human: Some(player.seat) == managed.hero_seat,
                is_dealer: player.is_button,
                cards,
                last_action,
                place: managed.tournament.players[player.seat].place,
            }
        })
        .collect()
}

fn completed_seats(managed: &ManagedTournament) -> Vec<SeatView> {
    managed
        .tournament
        .players
        .iter()
        .map(|player| SeatView {
            seat: player.seat,
            name: player.name.clone(),
            stack: player.stack,
            bet: 0,
            status: if player.place == Some(1) {
                SeatStatusView::Active
            } else {
                SeatStatusView::Out
            },
            is_human: Some(player.seat) == managed.hero_seat,
            is_dealer: managed.tournament.button == Some(player.seat),
            cards: None,
            last_action: None,
            place: player.place,
        })
        .collect()
}

fn legal_actions_view(observation: &Observation, seats: &[SeatView]) -> LegalActionsView {
    let hero_stack = seats
        .iter()
        .find(|seat| seat.seat == observation.acting_seat)
        .map(|seat| seat.stack)
        .unwrap_or(0);
    LegalActionsView {
        can_fold: observation
            .legal_actions
            .iter()
            .any(|action| action.bucket == ActionBucket::Fold),
        can_check_call: observation
            .legal_actions
            .iter()
            .any(|action| action.bucket == ActionBucket::CheckCall),
        can_raise: observation
            .legal_actions
            .iter()
            .any(|action| matches!(action.action, PlayerAction::RaiseTo(_))),
        can_all_in: observation
            .legal_actions
            .iter()
            .any(|action| action.is_all_in),
        call_amount: observation.to_call.min(hero_stack),
        min_raise_to: observation
            .minimum_raise_to
            .unwrap_or(observation.maximum_raise_to),
        max_raise_to: observation.maximum_raise_to,
    }
}

fn safe_logs(tournament: &Tournament) -> Vec<ActionLogView> {
    let mut logs = tournament
        .public_replay()
        .into_iter()
        .filter_map(|event| match event {
            ReplayEvent::HandStarted { hand_number, .. } => Some(ActionLogView {
                id: format!("hand-{hand_number}"),
                hand: hand_number,
                text: format!("Comienza la mano {hand_number}"),
                tone: None,
            }),
            ReplayEvent::ForcedBet {
                hand_number,
                seat,
                amount,
                label,
            } => Some(ActionLogView {
                id: format!("forced-{hand_number}-{seat}-{label}"),
                hand: hand_number,
                text: format!("Asiento {seat} publica {label}: {amount}"),
                tone: None,
            }),
            ReplayEvent::Action {
                hand_number,
                record,
            } => Some(ActionLogView {
                id: format!("action-{hand_number}-{}", record.sequence),
                hand: hand_number,
                text: format!("Asiento {}: {}", record.seat, action_label(record.action)),
                tone: matches!(record.action, PlayerAction::Fold).then_some("warning"),
            }),
            ReplayEvent::PotAwarded {
                hand_number,
                result,
            } => Some(ActionLogView {
                id: format!("pot-{hand_number}-{}", result.amount),
                hand: hand_number,
                text: format!("Pozo de {} para {:?}", result.amount, result.winners),
                tone: Some("success"),
            }),
            ReplayEvent::PlayersEliminated { hand_number, seats } => Some(ActionLogView {
                id: format!("out-{hand_number}-{seats:?}"),
                hand: hand_number,
                text: format!("Eliminados: {seats:?}"),
                tone: Some("warning"),
            }),
            ReplayEvent::TournamentEnded { .. } => Some(ActionLogView {
                id: "tournament-ended".to_owned(),
                hand: tournament.completed_hands,
                text: "Torneo completado".to_owned(),
                tone: Some("success"),
            }),
            _ => None,
        })
        .collect::<Vec<_>>();
    logs.reverse();
    logs.truncate(50);
    logs
}

fn action_label(action: PlayerAction) -> String {
    match action {
        PlayerAction::Fold => "Fold".to_owned(),
        PlayerAction::Check => "Check".to_owned(),
        PlayerAction::Call => "Call".to_owned(),
        PlayerAction::RaiseTo(amount) => format!("Raise a {amount}"),
    }
}

fn seat_status(state: SeatState) -> SeatStatusView {
    match state {
        SeatState::InHand => SeatStatusView::Active,
        SeatState::Folded => SeatStatusView::Folded,
        SeatState::AllIn => SeatStatusView::AllIn,
        SeatState::Eliminated => SeatStatusView::Out,
    }
}

fn street_view(street: Street) -> StreetView {
    match street {
        Street::Preflop => StreetView::Preflop,
        Street::Flop => StreetView::Flop,
        Street::Turn => StreetView::Turn,
        Street::River => StreetView::River,
        Street::Complete => StreetView::Showdown,
    }
}

fn card_view(card: Card) -> CardView {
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

fn now_utc() -> String {
    Utc::now().to_rfc3339_opts(chrono::SecondsFormat::Millis, true)
}

struct AppError {
    status: StatusCode,
    code: &'static str,
    message: String,
}

impl AppError {
    fn bad_request(code: &'static str, message: impl Into<String>) -> Self {
        Self {
            status: StatusCode::BAD_REQUEST,
            code,
            message: message.into(),
        }
    }

    fn forbidden(code: &'static str, message: impl Into<String>) -> Self {
        Self {
            status: StatusCode::FORBIDDEN,
            code,
            message: message.into(),
        }
    }

    fn unauthorized(code: &'static str, message: impl Into<String>) -> Self {
        Self {
            status: StatusCode::UNAUTHORIZED,
            code,
            message: message.into(),
        }
    }

    fn not_found(code: &'static str, message: impl Into<String>) -> Self {
        Self {
            status: StatusCode::NOT_FOUND,
            code,
            message: message.into(),
        }
    }

    fn conflict(code: &'static str, message: impl Into<String>) -> Self {
        Self {
            status: StatusCode::CONFLICT,
            code,
            message: message.into(),
        }
    }

    fn too_many_requests(code: &'static str, message: impl Into<String>) -> Self {
        Self {
            status: StatusCode::TOO_MANY_REQUESTS,
            code,
            message: message.into(),
        }
    }

    fn internal(code: &'static str, message: impl Into<String>) -> Self {
        Self {
            status: StatusCode::INTERNAL_SERVER_ERROR,
            code,
            message: message.into(),
        }
    }

    fn engine(error: EngineError) -> Self {
        match error {
            EngineError::IllegalAction(_)
            | EngineError::WrongActor { .. }
            | EngineError::NoHandInProgress
            | EngineError::TournamentComplete => {
                Self::bad_request("engine_action", error.to_string())
            }
            _ => Self::internal("engine_error", error.to_string()),
        }
    }

    fn storage(_error: poker_eval::StorageError) -> Self {
        Self::internal(
            "storage_error",
            "La base de datos local rechazó la operación.",
        )
    }
}

impl IntoResponse for AppError {
    fn into_response(self) -> Response {
        (
            self.status,
            Json(ApiErrorBody {
                code: self.code,
                error: self.message,
            }),
        )
            .into_response()
    }
}

#[cfg(test)]
mod tests {
    use axum::body::Body;
    use http_body_util::BodyExt;
    use serde_json::Value;
    use tower::ServiceExt;

    use super::*;
    use crate::state::ServerConfig;

    const TEST_ORIGIN: &str = "http://127.0.0.1:3000";
    const TEST_TOKEN: &str = "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef";

    fn test_app(max_evaluations: u32) -> Router {
        test_app_and_state(max_evaluations).0
    }

    fn test_app_and_state(max_evaluations: u32) -> (Router, AppState) {
        let config = ServerConfig {
            static_directory: None,
            max_evaluation_tournaments: max_evaluations,
            max_bootstrap_iterations: 100,
            allowed_origin: TEST_ORIGIN.to_owned(),
            auth_token: TEST_TOKEN.to_owned(),
            onnx_enabled: false,
            ..ServerConfig::default()
        };
        let state = AppState::in_memory(config).unwrap();
        (build_router(state.clone(), None), state)
    }

    fn onnx_test_app_and_state() -> (Router, AppState) {
        let root = Path::new(env!("CARGO_MANIFEST_DIR")).join("../..");
        let config = ServerConfig {
            static_directory: None,
            max_evaluation_tournaments: 2,
            max_bootstrap_iterations: 100,
            allowed_origin: TEST_ORIGIN.to_owned(),
            auth_token: TEST_TOKEN.to_owned(),
            onnx_enabled: true,
            onnx_model_path: root.join("models/ppo_sng6_gru_untrained_smoke_v1.onnx"),
            onnx_manifest_path: root.join("models/ppo_sng6_gru_untrained_smoke_v1.manifest.json"),
            ..ServerConfig::default()
        };
        let state = AppState::in_memory(config).unwrap();
        (build_router(state.clone(), None), state)
    }

    async fn json_body(response: Response) -> Value {
        let bytes = response.into_body().collect().await.unwrap().to_bytes();
        serde_json::from_slice(&bytes).unwrap()
    }

    fn api_request(method: Method, uri: impl AsRef<str>, body: Body) -> Request {
        axum::http::Request::builder()
            .method(method)
            .uri(uri.as_ref())
            .header(header::ORIGIN, TEST_ORIGIN)
            .header(header::AUTHORIZATION, format!("Bearer {TEST_TOKEN}"))
            .header(header::CONTENT_TYPE, "application/json")
            .body(body)
            .unwrap()
    }

    #[tokio::test]
    async fn health_and_human_tournament_use_frontend_contract() {
        let app = test_app(2);
        let health = app
            .clone()
            .oneshot(
                axum::http::Request::builder()
                    .uri("/api/health")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(health.status(), StatusCode::OK);
        assert_eq!(json_body(health).await["databaseSchemaVersion"], 1);

        let response = app
            .oneshot(api_request(
                Method::POST,
                "/api/tournaments",
                Body::from(r#"{"mode":"human","seed":424242}"#),
            ))
            .await
            .unwrap();
        assert_eq!(response.status(), StatusCode::OK);
        let view = json_body(response).await;
        assert_eq!(view["schemaVersion"], 1);
        assert_eq!(view["rulesetId"], "sng6_regular_65_35_v1");
        assert_eq!(view["mode"], "human");
        assert_eq!(view["seed"], "redacted");
        assert_eq!(view["heroSeat"], 0);
        assert_eq!(view["actingSeat"], 0);
        assert!(view["decisionRevision"].is_u64());
        assert!(view["legalActions"].is_object());
        assert!(view["legalActions"]["canRaise"].is_boolean());
        assert!(view["legalActions"]["canAllIn"].is_boolean());
    }

    #[tokio::test]
    async fn protected_api_requires_exact_origin_and_bearer() {
        let app = test_app(2);
        let session = app
            .clone()
            .oneshot(
                axum::http::Request::builder()
                    .uri("/api/session")
                    .header(header::ORIGIN, TEST_ORIGIN)
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(session.status(), StatusCode::OK);
        assert_eq!(session.headers()[header::CACHE_CONTROL], "no-store");
        let session = json_body(session).await;
        assert_eq!(session["accessToken"], TEST_TOKEN);
        assert_eq!(session["tokenType"], "Bearer");
        assert_eq!(session["websocketProtocol"], format!("bearer.{TEST_TOKEN}"));
        let session_without_origin = app
            .clone()
            .oneshot(
                axum::http::Request::builder()
                    .uri("/api/session")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(session_without_origin.status(), StatusCode::FORBIDDEN);

        let missing_origin = app
            .clone()
            .oneshot(
                axum::http::Request::builder()
                    .uri("/api/tournaments")
                    .header(header::AUTHORIZATION, format!("Bearer {TEST_TOKEN}"))
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(missing_origin.status(), StatusCode::FORBIDDEN);
        assert_eq!(json_body(missing_origin).await["code"], "origin_required");

        let alternate_loopback = app
            .clone()
            .oneshot(
                axum::http::Request::builder()
                    .uri("/api/tournaments")
                    .header(header::ORIGIN, "http://localhost:3000")
                    .header(header::AUTHORIZATION, format!("Bearer {TEST_TOKEN}"))
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(alternate_loopback.status(), StatusCode::FORBIDDEN);

        let wrong_bearer = app
            .oneshot(
                axum::http::Request::builder()
                    .uri("/api/tournaments")
                    .header(header::ORIGIN, TEST_ORIGIN)
                    .header(
                        header::AUTHORIZATION,
                        "Bearer aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
                    )
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(wrong_bearer.status(), StatusCode::UNAUTHORIZED);
        assert_eq!(json_body(wrong_bearer).await["code"], "bearer_required");
    }

    #[tokio::test]
    async fn every_api_response_is_non_cacheable_including_errors_and_snapshots() {
        let app = test_app(2);
        let health = app
            .clone()
            .oneshot(
                axum::http::Request::builder()
                    .uri("/api/health")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(health.headers()[header::CACHE_CONTROL], "no-store");

        for uri in ["/api/tournaments", "/api/models/onnx"] {
            let response = app
                .clone()
                .oneshot(api_request(Method::GET, uri, Body::empty()))
                .await
                .unwrap();
            assert_eq!(response.headers()[header::CACHE_CONTROL], "no-store");
        }

        let create = app
            .clone()
            .oneshot(api_request(
                Method::POST,
                "/api/tournaments",
                Body::from(r#"{"mode":"human","seed":81}"#),
            ))
            .await
            .unwrap();
        assert_eq!(create.headers()[header::CACHE_CONTROL], "no-store");
        let created = json_body(create).await;
        let replay = app
            .clone()
            .oneshot(api_request(
                Method::GET,
                format!(
                    "/api/tournaments/{}/replay",
                    created["tournamentId"].as_str().unwrap()
                ),
                Body::empty(),
            ))
            .await
            .unwrap();
        assert_eq!(replay.status(), StatusCode::CONFLICT);
        assert_eq!(replay.headers()[header::CACHE_CONTROL], "no-store");

        let websocket_error = app
            .oneshot(
                axum::http::Request::builder()
                    .uri("/ws?tournamentId=missing")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert!(websocket_error
            .headers()
            .get(header::CACHE_CONTROL)
            .is_none());
    }

    #[tokio::test]
    async fn live_view_never_leaks_seed_or_opponent_cards_and_action_works() {
        let app = test_app(2);
        let create = app
            .clone()
            .oneshot(api_request(
                Method::POST,
                "/api/tournaments",
                Body::from(r#"{"mode":"human","seed":99999991}"#),
            ))
            .await
            .unwrap();
        let initial = json_body(create).await;
        assert_eq!(initial["seed"], "redacted");
        let seats = initial["seats"].as_array().unwrap();
        assert_eq!(
            seats
                .iter()
                .filter(|seat| seat.get("cards").is_some())
                .count(),
            1
        );
        for seat in seats.iter().filter(|seat| seat["isHuman"] == false) {
            assert!(seat.get("cards").is_none());
        }
        let encoded = serde_json::to_string(&initial).unwrap();
        assert!(!encoded.contains("99999991"));
        assert!(!encoded.contains("cardsBySeat"));
        assert!(!encoded.contains("deck"));

        let tournament_id = initial["tournamentId"].as_str().unwrap();
        let expected_revision = initial["decisionRevision"].as_u64().unwrap();
        let sealed = app
            .clone()
            .oneshot(api_request(
                Method::GET,
                format!("/api/tournaments/{tournament_id}/replay"),
                Body::empty(),
            ))
            .await
            .unwrap();
        assert_eq!(sealed.status(), StatusCode::CONFLICT);
        let sealed_body = json_body(sealed).await;
        assert_eq!(sealed_body["code"], "replay_sealed");
        assert!(!serde_json::to_string(&sealed_body)
            .unwrap()
            .contains("99999991"));

        let action = app
            .oneshot(api_request(
                Method::POST,
                format!("/api/tournaments/{tournament_id}/actions"),
                Body::from(format!(
                    r#"{{"kind":"check_call","expectedRevision":{expected_revision}}}"#
                )),
            ))
            .await
            .unwrap();
        assert_eq!(action.status(), StatusCode::OK);
        let next = json_body(action).await;
        if next["completed"] == false {
            assert_eq!(next["seed"], "redacted");
            assert_eq!(next["actingSeat"], 0);
        }
    }

    #[tokio::test]
    async fn concurrent_duplicate_human_action_accepts_exactly_one_revision() {
        let app = test_app(2);
        let create = app
            .clone()
            .oneshot(api_request(
                Method::POST,
                "/api/tournaments",
                Body::from(r#"{"mode":"human","seed":424242}"#),
            ))
            .await
            .unwrap();
        let initial = json_body(create).await;
        let tournament_id = initial["tournamentId"].as_str().unwrap();
        let revision = initial["decisionRevision"].as_u64().unwrap();
        let body = format!(r#"{{"kind":"check_call","expectedRevision":{revision}}}"#);
        let first = app.clone().oneshot(api_request(
            Method::POST,
            format!("/api/tournaments/{tournament_id}/actions"),
            Body::from(body.clone()),
        ));
        let second = app.oneshot(api_request(
            Method::POST,
            format!("/api/tournaments/{tournament_id}/actions"),
            Body::from(body),
        ));
        let (first, second) = tokio::join!(first, second);
        let first = first.unwrap();
        let second = second.unwrap();
        let statuses = [first.status(), second.status()];
        assert_eq!(
            statuses
                .iter()
                .filter(|status| **status == StatusCode::OK)
                .count(),
            1
        );
        assert_eq!(
            statuses
                .iter()
                .filter(|status| **status == StatusCode::CONFLICT)
                .count(),
            1
        );
        let stale = if first.status() == StatusCode::CONFLICT {
            first
        } else {
            second
        };
        assert_eq!(json_body(stale).await["code"], "stale_decision");
    }

    #[tokio::test]
    async fn evaluation_limit_rejects_work_before_it_starts() {
        let app = test_app(2);
        let response = app
            .oneshot(api_request(
                Method::POST,
                "/api/evaluations",
                Body::from(r#"{"tournaments":3}"#),
            ))
            .await
            .unwrap();
        assert_eq!(response.status(), StatusCode::BAD_REQUEST);
        assert_eq!(json_body(response).await["code"], "evaluation_limit");
    }

    #[tokio::test]
    async fn evaluation_identifies_the_actual_baseline_tag_candidate() {
        let app = test_app(2);
        let response = app
            .oneshot(api_request(
                Method::POST,
                "/api/evaluations",
                Body::from(r#"{"tournaments":1,"seed":7,"bootstrapIterations":10}"#),
            ))
            .await
            .unwrap();
        assert_eq!(response.status(), StatusCode::OK);
        let summary = json_body(response).await;
        assert_eq!(summary["candidateAgentId"], CANDIDATE_AGENT_ID);
        assert_eq!(summary["tournaments"], 1);
    }

    #[tokio::test]
    async fn onnx_selection_fails_closed_when_backend_is_disabled() {
        let app = test_app(2);
        let status = app
            .clone()
            .oneshot(api_request(Method::GET, "/api/models/onnx", Body::empty()))
            .await
            .unwrap();
        assert_eq!(status.status(), StatusCode::OK);
        let status = json_body(status).await;
        assert_eq!(status["available"], false);
        assert_eq!(status["strengthLabel"], "experimental");

        let create = app
            .oneshot(api_request(
                Method::POST,
                "/api/tournaments",
                Body::from(r#"{"mode":"human","agent":"onnx_smoke","seed":42}"#),
            ))
            .await
            .unwrap();
        assert_eq!(create.status(), StatusCode::CONFLICT);
        assert_eq!(json_body(create).await["code"], "model_unavailable");
    }

    #[tokio::test]
    async fn onnx_status_contract_and_smoke_selection_are_explicitly_experimental() {
        let (app, state) = onnx_test_app_and_state();
        let managed = ManagedTournament::new(
            "identity-test".to_owned(),
            TournamentMode::Auto,
            11,
            AgentSelection::OnnxSmoke,
            state.onnx_factory.as_ref(),
            &state.tabular_factory,
        )
        .unwrap();
        let onnx_hash = state
            .onnx_factory
            .as_ref()
            .unwrap()
            .storage_manifest()
            .model_hash;
        assert_eq!(
            managed
                .agent_id_for_decision(0, Some(&onnx_hash))
                .unwrap()
                .as_deref(),
            Some("ppo_sng6_gru_untrained_smoke_v1")
        );
        let fallback_hash = baseline_model_hash(BaselineStyle::Tag);
        assert_eq!(
            managed
                .agent_id_for_decision(0, Some(&fallback_hash))
                .unwrap()
                .as_deref(),
            Some("baseline-v1-tag")
        );
        assert!(managed
            .agent_id_for_decision(0, Some(&"f".repeat(64)))
            .is_err());

        let response = app
            .clone()
            .oneshot(api_request(Method::GET, "/api/models/onnx", Body::empty()))
            .await
            .unwrap();
        assert_eq!(response.status(), StatusCode::OK);
        assert_eq!(
            json_body(response).await,
            json!({
                "available": true,
                "backend": "onnxruntime-cpu",
                "agentId": "ppo_sng6_gru_untrained_smoke_v1",
                "modelSha256": "2928afc063370661ce2480e513701d470e7ded2cc0a20186cfe2e5b49793961b",
                "manifestSha256": "d7f82707be978436f9f4a2124e8db67f973845a8201bb0040e63b8ecadb86617",
                "artifactStatus": "untrained_smoke",
                "trained": false,
                "strengthLabel": "experimental",
                "featureSchemaVersion": "observation.v1",
                "actionSchemaVersion": "discrete_bets.v1",
                "error": null
            })
        );

        let create = app
            .oneshot(api_request(
                Method::POST,
                "/api/tournaments",
                Body::from(r#"{"mode":"human","agent":"onnx_smoke","seed":424242}"#),
            ))
            .await
            .unwrap();
        assert_eq!(create.status(), StatusCode::OK);
        let tournament = json_body(create).await;
        assert_eq!(tournament["agentSelection"], "onnx_smoke");
        assert_eq!(tournament["agentLabel"], "untrained_smoke/experimental");
    }

    #[tokio::test]
    async fn cors_advertises_only_the_configured_exact_origin() {
        let app = test_app(2);
        let allowed = app
            .clone()
            .oneshot(
                axum::http::Request::builder()
                    .uri("/api/health")
                    .header(header::ORIGIN, TEST_ORIGIN)
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(
            allowed.headers()[header::ACCESS_CONTROL_ALLOW_ORIGIN],
            TEST_ORIGIN
        );

        let rejected = app
            .oneshot(
                axum::http::Request::builder()
                    .uri("/api/health")
                    .header(header::ORIGIN, "https://example.com")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(
            rejected.headers()[header::ACCESS_CONTROL_ALLOW_ORIGIN],
            TEST_ORIGIN
        );
        assert_ne!(
            rejected.headers()[header::ACCESS_CONTROL_ALLOW_ORIGIN],
            "https://example.com"
        );
    }

    #[tokio::test]
    async fn websocket_rejects_non_loopback_browser_origin() {
        let app = test_app(2);
        let response = app
            .oneshot(
                axum::http::Request::builder()
                    .uri("/ws?tournamentId=unknown")
                    .header(header::ORIGIN, "https://example.com")
                    .header(header::CONNECTION, "upgrade")
                    .header(header::UPGRADE, "websocket")
                    .header("sec-websocket-version", "13")
                    .header("sec-websocket-key", "dGhlIHNhbXBsZSBub25jZQ==")
                    .header(
                        "sec-websocket-protocol",
                        format!("pokerlab.v1, bearer.{TEST_TOKEN}"),
                    )
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(response.status(), StatusCode::FORBIDDEN);
    }

    #[tokio::test]
    async fn websocket_requires_bearer_subprotocol_before_upgrade() {
        let app = test_app(2);
        let response = app
            .oneshot(
                axum::http::Request::builder()
                    .uri("/ws?tournamentId=unknown")
                    .header(header::ORIGIN, TEST_ORIGIN)
                    .header(header::CONNECTION, "upgrade")
                    .header(header::UPGRADE, "websocket")
                    .header("sec-websocket-version", "13")
                    .header("sec-websocket-key", "dGhlIHNhbXBsZSBub25jZQ==")
                    .header("sec-websocket-protocol", "pokerlab.v1, bearer.wrong")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(response.status(), StatusCode::UNAUTHORIZED);
        assert_eq!(
            json_body(response).await["code"],
            "websocket_bearer_required"
        );
    }

    #[test]
    fn websocket_subscription_never_matches_another_tournament_or_evaluation() {
        let mut managed = ManagedTournament::new(
            "t-one".to_owned(),
            TournamentMode::Human,
            123_456,
            AgentSelection::Baseline,
            None,
            &crate::tabular_agent::TabularAgentFactory::load_embedded().unwrap(),
        )
        .unwrap();
        managed.drive(10_000).unwrap();
        let tournament = match tournament_view(&managed) {
            Ok(tournament) => tournament,
            Err(_) => panic!("test tournament must produce a safe snapshot"),
        };
        let event = ServerEvent::Snapshot { tournament };
        assert!(event_matches_subscription(&event, "t-one"));
        assert!(!event_matches_subscription(&event, "t-two"));
        assert!(!event_matches_subscription(
            &ServerEvent::ResyncRequired,
            "t-one"
        ));
    }

    #[tokio::test]
    async fn completed_tournament_persists_all_game_tables_and_replay_idempotently() {
        let (app, state) = test_app_and_state(2);
        let response = app
            .clone()
            .oneshot(api_request(
                Method::POST,
                "/api/tournaments",
                Body::from(r#"{"mode":"auto","seed":707070}"#),
            ))
            .await
            .unwrap();
        assert_eq!(response.status(), StatusCode::OK);
        let completed = json_body(response).await;
        assert_eq!(completed["completed"], true);
        assert_eq!(completed["seed"], "707070");
        let tournament_id = completed["tournamentId"].as_str().unwrap().to_owned();

        let replay_response = app
            .clone()
            .oneshot(api_request(
                Method::GET,
                format!("/api/tournaments/{tournament_id}/replay"),
                Body::empty(),
            ))
            .await
            .unwrap();
        assert_eq!(replay_response.status(), StatusCode::OK);
        let replay_body = json_body(replay_response).await;
        assert_eq!(replay_body["replayHash"].as_str().unwrap().len(), 64);
        assert_eq!(replay_body["replay"]["tournament_id"], tournament_id);
        assert_eq!(replay_body["replay"]["tournament_seed"], 707070);
        assert!(replay_body["replay"]["events"]
            .as_array()
            .unwrap()
            .iter()
            .any(|event| event["visibility"] == "audit_private"));
        for seat in replay_body["replay"]["seats"].as_array().unwrap() {
            let hash = seat["agent_manifest_hash"].as_str().unwrap();
            assert_eq!(hash.len(), 64);
            assert!(hash.bytes().all(|byte| byte.is_ascii_hexdigit()));
        }

        // Force the server-side fast-path off and repeat the transaction. The
        // deterministic keys and replay hash must keep row counts unchanged.
        let managed = state
            .tournaments
            .read()
            .await
            .get(&tournament_id)
            .cloned()
            .unwrap();
        managed.lock().unwrap().completion_persisted = false;
        let second_replay = app
            .oneshot(api_request(
                Method::GET,
                format!("/api/tournaments/{tournament_id}/replay"),
                Body::empty(),
            ))
            .await
            .unwrap();
        assert_eq!(second_replay.status(), StatusCode::OK);

        let store = state.store.lock().unwrap();
        let tournaments: u64 = store
            .connection()
            .query_row("SELECT COUNT(*) FROM tournaments", [], |row| row.get(0))
            .unwrap();
        let hands: u64 = store
            .connection()
            .query_row("SELECT COUNT(*) FROM hands", [], |row| row.get(0))
            .unwrap();
        let actions: u64 = store
            .connection()
            .query_row("SELECT COUNT(*) FROM actions", [], |row| row.get(0))
            .unwrap();
        let agents: u64 = store
            .connection()
            .query_row("SELECT COUNT(*) FROM agents", [], |row| row.get(0))
            .unwrap();
        let evaluation_runs: u64 = store
            .connection()
            .query_row("SELECT COUNT(*) FROM evaluation_runs", [], |row| row.get(0))
            .unwrap();
        assert_eq!(tournaments, 1);
        assert!(hands > 0);
        assert!(actions > 0);
        assert_eq!(agents, 6);
        assert_eq!(evaluation_runs, 0);

        let round_trip = store.load_replay(&tournament_id).unwrap().unwrap();
        assert_eq!(
            round_trip.canonical_hash_sha256().unwrap(),
            replay_body["replayHash"].as_str().unwrap()
        );
    }

    #[tokio::test]
    async fn completed_replay_and_listing_survive_server_restart() {
        let directory = tempfile::tempdir().unwrap();
        let config = ServerConfig {
            database_path: directory.path().join("pokerlab.sqlite"),
            static_directory: None,
            max_evaluation_tournaments: 2,
            max_bootstrap_iterations: 100,
            allowed_origin: TEST_ORIGIN.to_owned(),
            auth_token: TEST_TOKEN.to_owned(),
            onnx_enabled: false,
            ..ServerConfig::default()
        };

        let first_state = AppState::open(config.clone()).unwrap();
        let first_app = build_router(first_state.clone(), None);
        let response = first_app
            .clone()
            .oneshot(api_request(
                Method::POST,
                "/api/tournaments",
                Body::from(r#"{"mode":"auto","seed":808080}"#),
            ))
            .await
            .unwrap();
        assert_eq!(response.status(), StatusCode::OK);
        let tournament_id = json_body(response).await["tournamentId"]
            .as_str()
            .unwrap()
            .to_owned();
        drop(first_app);
        drop(first_state);

        let restarted_state = AppState::open(config).unwrap();
        assert!(restarted_state.tournaments.read().await.is_empty());
        let restarted_app = build_router(restarted_state, None);
        let listing = restarted_app
            .clone()
            .oneshot(api_request(Method::GET, "/api/tournaments", Body::empty()))
            .await
            .unwrap();
        assert_eq!(listing.status(), StatusCode::OK);
        let listing = json_body(listing).await;
        assert_eq!(listing.as_array().unwrap().len(), 1);
        assert_eq!(listing[0]["tournamentId"], tournament_id);
        assert_eq!(listing[0]["replayHash"].as_str().unwrap().len(), 64);

        let replay = restarted_app
            .oneshot(api_request(
                Method::GET,
                format!("/api/tournaments/{tournament_id}/replay"),
                Body::empty(),
            ))
            .await
            .unwrap();
        assert_eq!(replay.status(), StatusCode::OK);
        assert_eq!(json_body(replay).await["replay"]["tournament_seed"], 808080);
    }

    #[test]
    fn loopback_origin_parser_rejects_lookalikes() {
        assert!(is_loopback_origin(&HeaderValue::from_static(
            "http://127.0.0.1:3030"
        )));
        assert!(is_loopback_origin(&HeaderValue::from_static(
            "https://[::1]:3030"
        )));
        assert!(!is_loopback_origin(&HeaderValue::from_static(
            "http://localhost.example.com"
        )));
        assert!(!is_loopback_origin(&HeaderValue::from_static("null")));
    }
}
