use poker_engine::{
    ActionBucket, BaselineBot, BaselineStyle, Bot, Observation, PlayerAction, Tournament,
    TournamentConfig, TournamentPlayer, TournamentStatus,
};
use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;
use std::io::{self, BufRead, Write};

const PROTOCOL: &str = "pokerlab_training_driver.v1";
const MULTI_ENV_FEATURE: &str = "multi_env.v1";
const LEGACY_ENV_ID: u32 = 0;
const MAX_BATCH_SIZE: usize = 4_096;
const MAX_ENVIRONMENTS: usize = 4_096;

#[derive(Debug, Deserialize)]
#[serde(tag = "op", rename_all = "snake_case")]
enum Command {
    Reset {
        seed: u64,
        #[serde(default)]
        baseline_styles: Vec<BaselineStyle>,
    },
    Step {
        action_id: u8,
    },
    BaselineStep,
    Capabilities,
    ResetMany {
        resets: Vec<ResetRequest>,
    },
    StepMany {
        steps: Vec<StepRequest>,
    },
    Close,
}

#[derive(Debug, Deserialize)]
struct ResetRequest {
    env_id: u32,
    seed: u64,
    #[serde(default)]
    baseline_styles: Vec<BaselineStyle>,
}

#[derive(Debug, Deserialize)]
#[serde(tag = "kind", rename_all = "snake_case")]
enum StepRequest {
    Action { env_id: u32, action_id: u8 },
    Baseline { env_id: u32 },
}

impl StepRequest {
    fn env_id(&self) -> u32 {
        match self {
            Self::Action { env_id, .. } | Self::Baseline { env_id } => *env_id,
        }
    }
}

#[derive(Debug, Serialize)]
struct StateResponse {
    protocol: &'static str,
    ok: bool,
    done: bool,
    hand_reset: bool,
    observation: Option<Observation>,
    players: Vec<TournamentPlayer>,
    replay_hash: Option<String>,
    error: Option<String>,
}

impl StateResponse {
    fn error(message: impl Into<String>) -> Self {
        Self {
            protocol: PROTOCOL,
            ok: false,
            done: false,
            hand_reset: false,
            observation: None,
            players: Vec::new(),
            replay_hash: None,
            error: Some(message.into()),
        }
    }
}

#[derive(Debug, Serialize)]
struct EnvironmentStateResponse {
    env_id: u32,
    done: bool,
    hand_reset: bool,
    observation: Option<Observation>,
    players: Vec<TournamentPlayer>,
    replay_hash: Option<String>,
}

impl EnvironmentStateResponse {
    fn from_state(env_id: u32, response: StateResponse) -> Self {
        debug_assert!(response.ok);
        debug_assert!(response.error.is_none());
        Self {
            env_id,
            done: response.done,
            hand_reset: response.hand_reset,
            observation: response.observation,
            players: response.players,
            replay_hash: response.replay_hash,
        }
    }
}

#[derive(Debug, Serialize)]
struct BatchResponse {
    protocol: &'static str,
    feature: &'static str,
    ok: bool,
    states: Vec<EnvironmentStateResponse>,
    error: Option<String>,
}

impl BatchResponse {
    fn success(states: Vec<EnvironmentStateResponse>) -> Self {
        Self {
            protocol: PROTOCOL,
            feature: MULTI_ENV_FEATURE,
            ok: true,
            states,
            error: None,
        }
    }

    fn error(message: impl Into<String>) -> Self {
        Self {
            protocol: PROTOCOL,
            feature: MULTI_ENV_FEATURE,
            ok: false,
            states: Vec::new(),
            error: Some(message.into()),
        }
    }
}

#[derive(Debug, Serialize)]
struct CapabilitiesResponse {
    protocol: &'static str,
    ok: bool,
    features: [&'static str; 1],
    max_batch_size: usize,
    max_environments: usize,
    error: Option<String>,
}

impl CapabilitiesResponse {
    fn new() -> Self {
        Self {
            protocol: PROTOCOL,
            ok: true,
            features: [MULTI_ENV_FEATURE],
            max_batch_size: MAX_BATCH_SIZE,
            max_environments: MAX_ENVIRONMENTS,
            error: None,
        }
    }
}

struct Environment {
    tournament: Tournament,
    bots: Vec<BaselineBot>,
}

#[derive(Default)]
struct Driver {
    environments: BTreeMap<u32, Environment>,
}

#[derive(Clone, Copy)]
enum PreparedStepKind {
    Action { actor: usize, action: PlayerAction },
    Baseline { actor: usize },
}

#[derive(Clone, Copy)]
struct PreparedStep {
    env_id: u32,
    kind: PreparedStepKind,
}

impl Driver {
    fn reset_legacy(
        &mut self,
        seed: u64,
        baseline_styles: Vec<BaselineStyle>,
    ) -> Result<StateResponse, String> {
        if !self.environments.contains_key(&LEGACY_ENV_ID)
            && self.environments.len() >= MAX_ENVIRONMENTS
        {
            return Err(format!(
                "reset would exceed the {MAX_ENVIRONMENTS} environment limit"
            ));
        }
        let (tournament, bots) = reset(seed, baseline_styles)?;
        let mut environment = Environment { tournament, bots };
        let response = state_response(&mut environment.tournament, true)?;
        self.environments.insert(LEGACY_ENV_ID, environment);
        Ok(response)
    }

    fn step_legacy(&mut self, action_id: u8) -> Result<StateResponse, String> {
        let environment = self
            .environments
            .get_mut(&LEGACY_ENV_ID)
            .ok_or_else(|| "reset must be called before step".to_owned())?;
        apply_action_id(&mut environment.tournament, action_id)?;
        state_response(&mut environment.tournament, false)
    }

    fn baseline_step_legacy(&mut self) -> Result<StateResponse, String> {
        let environment = self
            .environments
            .get_mut(&LEGACY_ENV_ID)
            .ok_or_else(|| "reset must be called before baseline_step".to_owned())?;
        apply_baseline(&mut environment.tournament, &mut environment.bots)?;
        state_response(&mut environment.tournament, false)
    }

    fn reset_many(&mut self, mut requests: Vec<ResetRequest>) -> Result<BatchResponse, String> {
        validate_batch_length("reset_many", requests.len())?;
        requests.sort_unstable_by_key(|request| request.env_id);
        reject_duplicate_ids("reset_many", requests.iter().map(|request| request.env_id))?;

        let additions = requests
            .iter()
            .filter(|request| !self.environments.contains_key(&request.env_id))
            .count();
        if self.environments.len() + additions > MAX_ENVIRONMENTS {
            return Err(format!(
                "reset_many would exceed the {MAX_ENVIRONMENTS} environment limit"
            ));
        }

        // Build and advance every replacement before modifying the live map. A
        // malformed reset or an engine setup error therefore cannot replace a
        // subset of the requested environments.
        let mut prepared = Vec::with_capacity(requests.len());
        for request in requests {
            let (tournament, bots) = reset(request.seed, request.baseline_styles)
                .map_err(|error| format!("env_id {}: {error}", request.env_id))?;
            let mut environment = Environment { tournament, bots };
            let response = state_response(&mut environment.tournament, true)
                .map_err(|error| format!("env_id {}: {error}", request.env_id))?;
            prepared.push((
                request.env_id,
                environment,
                EnvironmentStateResponse::from_state(request.env_id, response),
            ));
        }

        let mut states = Vec::with_capacity(prepared.len());
        for (env_id, environment, response) in prepared {
            self.environments.insert(env_id, environment);
            states.push(response);
        }
        Ok(BatchResponse::success(states))
    }

    fn step_many(&mut self, mut requests: Vec<StepRequest>) -> Result<BatchResponse, String> {
        validate_batch_length("step_many", requests.len())?;
        requests.sort_unstable_by_key(StepRequest::env_id);
        reject_duplicate_ids("step_many", requests.iter().map(StepRequest::env_id))?;

        // Resolve every actor and external action without mutating tournaments
        // or baseline RNGs. Client-caused errors are atomic across the batch.
        let mut prepared = Vec::with_capacity(requests.len());
        for request in &requests {
            let env_id = request.env_id();
            let environment = self
                .environments
                .get(&env_id)
                .ok_or_else(|| format!("env_id {env_id} has not been reset"))?;
            let kind = match request {
                StepRequest::Action { action_id, .. } => {
                    let (actor, action) = prepare_action_id(&environment.tournament, *action_id)
                        .map_err(|error| format!("env_id {env_id}: {error}"))?;
                    PreparedStepKind::Action { actor, action }
                }
                StepRequest::Baseline { .. } => {
                    let actor = validate_baseline(environment)
                        .map_err(|error| format!("env_id {env_id}: {error}"))?;
                    PreparedStepKind::Baseline { actor }
                }
            };
            prepared.push(PreparedStep { env_id, kind });
        }

        let mut states = Vec::with_capacity(prepared.len());
        for step in prepared {
            let environment = self
                .environments
                .get_mut(&step.env_id)
                .expect("step_many prevalidated every environment");
            match step.kind {
                PreparedStepKind::Action { actor, action } => {
                    apply_prepared_action(&mut environment.tournament, actor, action)
                }
                PreparedStepKind::Baseline { actor } => apply_prepared_baseline(
                    &mut environment.tournament,
                    &mut environment.bots,
                    actor,
                ),
            }
            .map_err(|error| format!("env_id {}: {error}", step.env_id))?;
            let response = state_response(&mut environment.tournament, false)
                .map_err(|error| format!("env_id {}: {error}", step.env_id))?;
            states.push(EnvironmentStateResponse::from_state(step.env_id, response));
        }
        Ok(BatchResponse::success(states))
    }

    fn legacy_done(&self) -> bool {
        self.environments
            .get(&LEGACY_ENV_ID)
            .is_some_and(|environment| environment.tournament.status == TournamentStatus::Complete)
    }
}

fn validate_batch_length(operation: &str, length: usize) -> Result<(), String> {
    if length == 0 {
        return Err(format!("{operation} requires at least one environment"));
    }
    if length > MAX_BATCH_SIZE {
        return Err(format!(
            "{operation} accepts at most {MAX_BATCH_SIZE} environments"
        ));
    }
    Ok(())
}

fn reject_duplicate_ids(
    operation: &str,
    env_ids: impl IntoIterator<Item = u32>,
) -> Result<(), String> {
    let mut previous = None;
    for env_id in env_ids {
        if previous == Some(env_id) {
            return Err(format!("{operation} contains duplicate env_id {env_id}"));
        }
        previous = Some(env_id);
    }
    Ok(())
}

fn bucket_for_action_id(action_id: u8) -> Option<ActionBucket> {
    Some(match action_id {
        0 => ActionBucket::Fold,
        1 => ActionBucket::CheckCall,
        2 => ActionBucket::RaiseMin,
        3 => ActionBucket::Pot33,
        4 => ActionBucket::Pot50,
        5 => ActionBucket::Pot75,
        6 => ActionBucket::Pot100,
        7 => ActionBucket::Pot150,
        8 => ActionBucket::Pot200,
        9 => ActionBucket::AllIn,
        _ => return None,
    })
}

fn state_response(
    tournament: &mut Tournament,
    mut hand_reset: bool,
) -> Result<StateResponse, String> {
    // Dealing a hand can also finish it before anybody acts: once the blinds and
    // antes cover every remaining stack, the engine runs the board out, settles
    // the pot and returns to `BetweenHands` without ever exposing an actor. That
    // is correct engine behaviour and it becomes common at high blind levels, so
    // the driver keeps dealing until a seat can genuinely act or the tournament
    // ends. Checking the status only once left the caller with no actor and
    // aborted the run.
    while tournament.status != TournamentStatus::Complete && tournament.current_actor().is_none() {
        tournament
            .start_next_hand()
            .map_err(|error| error.to_string())?;
        hand_reset = true;
    }
    if tournament.status == TournamentStatus::Complete {
        return Ok(StateResponse {
            protocol: PROTOCOL,
            ok: true,
            done: true,
            hand_reset,
            observation: None,
            players: tournament.players.clone(),
            replay_hash: Some(
                tournament
                    .replay_hash()
                    .map_err(|error| error.to_string())?,
            ),
            error: None,
        });
    }
    let actor = tournament
        .current_actor()
        .ok_or_else(|| "engine has no actor while a hand is in progress".to_owned())?;
    let observation = tournament
        .observation(actor)
        .map_err(|error| error.to_string())?;
    Ok(StateResponse {
        protocol: PROTOCOL,
        ok: true,
        done: false,
        hand_reset,
        observation: Some(observation),
        players: Vec::new(),
        replay_hash: None,
        error: None,
    })
}

fn default_styles() -> Vec<BaselineStyle> {
    vec![
        BaselineStyle::Random,
        BaselineStyle::Nit,
        BaselineStyle::Tag,
        BaselineStyle::Lag,
        BaselineStyle::CallingStation,
        BaselineStyle::Shove,
    ]
}

fn reset(
    seed: u64,
    mut styles: Vec<BaselineStyle>,
) -> Result<(Tournament, Vec<BaselineBot>), String> {
    if styles.is_empty() {
        styles = default_styles();
    }
    if styles.len() != 6 {
        return Err("reset requires exactly six baseline styles".to_owned());
    }
    let names = (0..6).map(|seat| format!("seat-{seat}")).collect();
    let tournament = Tournament::new(TournamentConfig::default(), names, seed)
        .map_err(|error| error.to_string())?;
    let bots = styles
        .into_iter()
        .enumerate()
        .map(|(seat, style)| BaselineBot::new(style, seed ^ ((seat as u64 + 1) << 32)))
        .collect();
    Ok((tournament, bots))
}

fn prepare_action_id(
    tournament: &Tournament,
    action_id: u8,
) -> Result<(usize, PlayerAction), String> {
    let actor = tournament
        .current_actor()
        .ok_or_else(|| "cannot step without an acting seat".to_owned())?;
    let bucket = bucket_for_action_id(action_id)
        .ok_or_else(|| format!("action_id {action_id} is outside the v1 action schema"))?;
    let observation = tournament
        .observation(actor)
        .map_err(|error| error.to_string())?;
    let legal = observation
        .legal_actions
        .iter()
        .find(|candidate| candidate.bucket == bucket)
        .ok_or_else(|| format!("action_id {action_id} ({bucket:?}) is illegal"))?;
    Ok((actor, legal.action))
}

fn apply_prepared_action(
    tournament: &mut Tournament,
    actor: usize,
    action: PlayerAction,
) -> Result<(), String> {
    if tournament.current_actor() != Some(actor) {
        return Err("acting seat changed after step prevalidation".to_owned());
    }
    tournament
        .apply_action(actor, action)
        .map_err(|error| error.to_string())
}

fn apply_action_id(tournament: &mut Tournament, action_id: u8) -> Result<(), String> {
    let (actor, action) = prepare_action_id(tournament, action_id)?;
    apply_prepared_action(tournament, actor, action)
}

fn validate_baseline(environment: &Environment) -> Result<usize, String> {
    let actor = environment
        .tournament
        .current_actor()
        .ok_or_else(|| "cannot step without an acting seat".to_owned())?;
    environment
        .tournament
        .observation(actor)
        .map_err(|error| error.to_string())?;
    environment
        .bots
        .get(actor)
        .ok_or_else(|| format!("no baseline instance for seat {actor}"))?;
    Ok(actor)
}

fn apply_prepared_baseline(
    tournament: &mut Tournament,
    bots: &mut [BaselineBot],
    actor: usize,
) -> Result<(), String> {
    if tournament.current_actor() != Some(actor) {
        return Err("acting seat changed after baseline prevalidation".to_owned());
    }
    let observation = tournament
        .observation(actor)
        .map_err(|error| error.to_string())?;
    let bot = bots
        .get_mut(actor)
        .ok_or_else(|| format!("no baseline instance for seat {actor}"))?;
    let decision = bot.decide(&observation);
    tournament
        .apply_decision(actor, &decision)
        .map_err(|error| error.to_string())
}

fn apply_baseline(tournament: &mut Tournament, bots: &mut [BaselineBot]) -> Result<(), String> {
    let actor = tournament
        .current_actor()
        .ok_or_else(|| "cannot step without an acting seat".to_owned())?;
    apply_prepared_baseline(tournament, bots, actor)
}

fn emit(response: &impl Serialize, output: &mut impl Write) -> io::Result<()> {
    serde_json::to_writer(&mut *output, response)?;
    output.write_all(b"\n")?;
    output.flush()
}

fn emit_state_result(
    response: Result<StateResponse, String>,
    output: &mut impl Write,
) -> io::Result<()> {
    match response {
        Ok(value) => emit(&value, output),
        Err(error) => emit(&StateResponse::error(error), output),
    }
}

fn emit_batch_result(
    response: Result<BatchResponse, String>,
    output: &mut impl Write,
) -> io::Result<()> {
    match response {
        Ok(value) => emit(&value, output),
        Err(error) => emit(&BatchResponse::error(error), output),
    }
}

fn main() -> Result<(), Box<dyn std::error::Error>> {
    let input = io::stdin();
    let mut output = io::stdout().lock();
    let mut driver = Driver::default();

    for line in input.lock().lines() {
        let line = line?;
        if line.trim().is_empty() {
            continue;
        }
        let command: Command = match serde_json::from_str(&line) {
            Ok(command) => command,
            Err(error) => {
                emit(
                    &StateResponse::error(format!("invalid command JSON: {error}")),
                    &mut output,
                )?;
                continue;
            }
        };
        match command {
            Command::Reset {
                seed,
                baseline_styles,
            } => emit_state_result(driver.reset_legacy(seed, baseline_styles), &mut output)?,
            Command::Step { action_id } => {
                emit_state_result(driver.step_legacy(action_id), &mut output)?
            }
            Command::BaselineStep => emit_state_result(driver.baseline_step_legacy(), &mut output)?,
            Command::Capabilities => emit(&CapabilitiesResponse::new(), &mut output)?,
            Command::ResetMany { resets } => {
                emit_batch_result(driver.reset_many(resets), &mut output)?
            }
            Command::StepMany { steps } => emit_batch_result(driver.step_many(steps), &mut output)?,
            Command::Close => {
                emit(
                    &StateResponse {
                        protocol: PROTOCOL,
                        ok: true,
                        done: driver.legacy_done(),
                        hand_reset: false,
                        observation: None,
                        players: Vec::new(),
                        replay_hash: None,
                        error: None,
                    },
                    &mut output,
                )?;
                break;
            }
        }
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn reset_request(env_id: u32, seed: u64) -> ResetRequest {
        ResetRequest {
            env_id,
            seed,
            baseline_styles: default_styles(),
        }
    }

    fn baseline_request(env_id: u32) -> StepRequest {
        StepRequest::Baseline { env_id }
    }

    fn assert_same_state(legacy: &StateResponse, batch: &EnvironmentStateResponse) {
        assert!(legacy.ok);
        assert!(legacy.error.is_none());
        assert_eq!(legacy.done, batch.done);
        assert_eq!(legacy.hand_reset, batch.hand_reset);
        assert_eq!(legacy.observation, batch.observation);
        assert_eq!(legacy.players, batch.players);
        assert_eq!(legacy.replay_hash, batch.replay_hash);
    }

    fn play_batch_to_completion(
        driver: &mut Driver,
        initial: BatchResponse,
    ) -> BTreeMap<u32, String> {
        let mut done: BTreeMap<u32, bool> = initial
            .states
            .iter()
            .map(|state| (state.env_id, state.done))
            .collect();
        let mut hashes = BTreeMap::new();
        for state in initial.states {
            if let Some(hash) = state.replay_hash {
                hashes.insert(state.env_id, hash);
            }
        }
        let mut actions = 0_u32;
        while done.values().any(|value| !value) {
            assert!(actions < 100_000, "batch never terminated");
            let requests = done
                .iter()
                .filter(|(_, is_done)| !*is_done)
                .map(|(env_id, _)| baseline_request(*env_id))
                .collect();
            let response = driver.step_many(requests).expect("batch must advance");
            actions += response.states.len() as u32;
            for state in response.states {
                done.insert(state.env_id, state.done);
                if let Some(hash) = state.replay_hash {
                    hashes.insert(state.env_id, hash);
                }
            }
        }
        hashes
    }

    #[test]
    fn capabilities_advertise_additive_multi_env_contract() {
        let value = serde_json::to_value(CapabilitiesResponse::new()).unwrap();
        assert_eq!(value["protocol"], PROTOCOL);
        assert_eq!(value["ok"], true);
        assert_eq!(value["features"], serde_json::json!([MULTI_ENV_FEATURE]));
        assert_eq!(value["max_batch_size"], MAX_BATCH_SIZE);
        assert_eq!(value["max_environments"], MAX_ENVIRONMENTS);
        assert!(value["error"].is_null());
    }

    #[test]
    fn legacy_response_shape_does_not_gain_batch_fields() {
        let mut driver = Driver::default();
        let value = serde_json::to_value(driver.reset_legacy(44, default_styles()).unwrap())
            .expect("legacy state must serialize");
        let object = value.as_object().unwrap();
        assert_eq!(
            object.keys().map(String::as_str).collect::<Vec<_>>(),
            vec![
                "done",
                "error",
                "hand_reset",
                "observation",
                "ok",
                "players",
                "protocol",
                "replay_hash",
            ]
        );
        assert!(object.get("env_id").is_none());
        assert!(object.get("states").is_none());
    }

    #[test]
    fn one_environment_batch_matches_legacy_through_terminal_hash() {
        let seed = 8_765_u64;
        let mut legacy = Driver::default();
        let mut batch = Driver::default();
        let mut legacy_state = legacy.reset_legacy(seed, default_styles()).unwrap();
        let reset_response = batch.reset_many(vec![reset_request(0, seed)]).unwrap();
        assert_eq!(reset_response.states.len(), 1);
        let mut batch_state = reset_response.states.into_iter().next().unwrap();
        assert_same_state(&legacy_state, &batch_state);

        let mut actions = 0_u32;
        while !legacy_state.done {
            assert!(actions < 50_000, "seed {seed} never terminated");
            legacy_state = legacy.baseline_step_legacy().unwrap();
            batch_state = batch
                .step_many(vec![baseline_request(0)])
                .unwrap()
                .states
                .into_iter()
                .next()
                .unwrap();
            assert_same_state(&legacy_state, &batch_state);
            actions += 1;
        }
        assert_eq!(legacy_state.replay_hash, batch_state.replay_hash);
    }

    #[test]
    fn batches_are_canonical_and_input_order_does_not_change_hashes() {
        let requests = vec![
            reset_request(9, 902),
            reset_request(1, 101),
            reset_request(4, 404),
        ];
        let reverse_requests = vec![
            reset_request(4, 404),
            reset_request(1, 101),
            reset_request(9, 902),
        ];
        let mut first = Driver::default();
        let mut second = Driver::default();
        let first_reset = first.reset_many(requests).unwrap();
        let second_reset = second.reset_many(reverse_requests).unwrap();
        assert_eq!(
            first_reset
                .states
                .iter()
                .map(|state| state.env_id)
                .collect::<Vec<_>>(),
            vec![1, 4, 9]
        );
        assert_eq!(
            second_reset
                .states
                .iter()
                .map(|state| state.env_id)
                .collect::<Vec<_>>(),
            vec![1, 4, 9]
        );

        let first_hashes = play_batch_to_completion(&mut first, first_reset);
        let second_hashes = play_batch_to_completion(&mut second, second_reset);
        assert_eq!(first_hashes, second_hashes);
    }

    #[test]
    fn duplicate_seeds_do_not_mix_env_id_into_rng_or_state() {
        let seed = 20_260_823_u64;
        let mut driver = Driver::default();
        let initial = driver
            .reset_many(vec![reset_request(7, seed), reset_request(3, seed)])
            .unwrap();
        assert_eq!(initial.states[0].observation, initial.states[1].observation);
        let hashes = play_batch_to_completion(&mut driver, initial);
        assert_eq!(hashes[&3], hashes[&7]);
    }

    #[test]
    fn invalid_step_batch_is_rejected_before_any_environment_mutates() {
        let mut candidate = Driver::default();
        let mut reference = Driver::default();
        candidate
            .reset_many(vec![reset_request(0, 70), reset_request(1, 71)])
            .unwrap();
        reference
            .reset_many(vec![reset_request(0, 70), reset_request(1, 71)])
            .unwrap();

        let error = candidate
            .step_many(vec![
                StepRequest::Action {
                    env_id: 0,
                    action_id: 1,
                },
                StepRequest::Action {
                    env_id: 1,
                    action_id: 250,
                },
            ])
            .unwrap_err();
        assert!(error.contains("env_id 1"));
        assert!(error.contains("outside the v1 action schema"));

        let candidate_next = candidate
            .step_many(vec![baseline_request(1), baseline_request(0)])
            .unwrap();
        let reference_next = reference
            .step_many(vec![baseline_request(0), baseline_request(1)])
            .unwrap();
        for (left, right) in candidate_next.states.iter().zip(&reference_next.states) {
            assert_eq!(left.env_id, right.env_id);
            assert_eq!(left.observation, right.observation);
            assert_eq!(left.done, right.done);
        }
    }

    #[test]
    fn duplicate_and_empty_batches_fail_closed() {
        let mut driver = Driver::default();
        assert!(driver
            .reset_many(Vec::new())
            .unwrap_err()
            .contains("at least one"));
        assert!(driver
            .reset_many(vec![reset_request(2, 20), reset_request(2, 21)])
            .unwrap_err()
            .contains("duplicate env_id 2"));
        assert!(driver.environments.is_empty());

        driver
            .reset_many(vec![reset_request(2, 20)])
            .expect("unique reset must succeed");
        assert!(driver
            .step_many(vec![baseline_request(2), baseline_request(2)])
            .unwrap_err()
            .contains("duplicate env_id 2"));
        assert!(driver
            .step_many(vec![baseline_request(99)])
            .unwrap_err()
            .contains("has not been reset"));
    }

    #[test]
    fn invalid_reset_batch_does_not_replace_an_existing_environment() {
        let mut candidate = Driver::default();
        let mut reference = Driver::default();
        candidate
            .reset_many(vec![reset_request(5, 500)])
            .expect("candidate must reset");
        reference
            .reset_many(vec![reset_request(5, 500)])
            .expect("reference must reset");

        let invalid = ResetRequest {
            env_id: 6,
            seed: 600,
            baseline_styles: vec![BaselineStyle::Tag],
        };
        let error = candidate
            .reset_many(vec![reset_request(5, 501), invalid])
            .unwrap_err();
        assert!(error.contains("env_id 6"));
        assert!(error.contains("exactly six baseline styles"));
        assert!(!candidate.environments.contains_key(&6));

        let candidate_next = candidate
            .step_many(vec![baseline_request(5)])
            .expect("candidate must retain its original environment");
        let reference_next = reference
            .step_many(vec![baseline_request(5)])
            .expect("reference must advance");
        assert_eq!(
            candidate_next.states[0].observation,
            reference_next.states[0].observation
        );
    }

    #[test]
    fn reset_many_reuses_an_active_environment_slot() {
        let mut driver = Driver::default();
        driver
            .reset_many(vec![reset_request(5, 500)])
            .expect("first reset must succeed");
        driver
            .step_many(vec![baseline_request(5)])
            .expect("active environment must advance");
        let replaced = driver
            .reset_many(vec![reset_request(5, 501)])
            .expect("active slot may be replaced");

        let mut reference = Driver::default();
        let expected = reference.reset_many(vec![reset_request(5, 501)]).unwrap();
        assert_eq!(
            replaced.states[0].observation,
            expected.states[0].observation
        );
    }

    /// A hand can settle inside `start_next_hand`: once the blinds cover every
    /// remaining stack the engine runs the board out, pays the pot and returns
    /// to `BetweenHands` without ever exposing an actor. These seeds reach that
    /// state at high blind levels and exercise all three environments together.
    #[test]
    fn batch_keeps_dealing_through_hands_that_settle_before_anyone_acts() {
        let seeds = [41_260_882_u64, 55_260_924, 66_260_957];
        let mut driver = Driver::default();
        let initial = driver
            .reset_many(
                seeds
                    .into_iter()
                    .enumerate()
                    .map(|(env_id, seed)| reset_request(env_id as u32, seed))
                    .collect(),
            )
            .expect("batch must reset");
        let hashes = play_batch_to_completion(&mut driver, initial);
        assert_eq!(hashes.len(), seeds.len());
        assert!(hashes.values().all(|hash| hash.len() == 64));
    }
}
