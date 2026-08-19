use poker_engine::{
    ActionBucket, BaselineBot, BaselineStyle, Bot, Observation, PlayerAction, Tournament,
    TournamentConfig, TournamentPlayer, TournamentStatus,
};
use serde::{Deserialize, Serialize};
use std::io::{self, BufRead, Write};

const PROTOCOL: &str = "pokerlab_training_driver.v1";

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
    Close,
}

#[derive(Serialize)]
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
    if tournament.status != TournamentStatus::Complete
        && tournament.status != TournamentStatus::HandInProgress
    {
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

fn apply_action_id(tournament: &mut Tournament, action_id: u8) -> Result<(), String> {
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
    let action: PlayerAction = legal.action;
    tournament
        .apply_action(actor, action)
        .map_err(|error| error.to_string())
}

fn apply_baseline(tournament: &mut Tournament, bots: &mut [BaselineBot]) -> Result<(), String> {
    let actor = tournament
        .current_actor()
        .ok_or_else(|| "cannot step without an acting seat".to_owned())?;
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

fn emit(response: &StateResponse, output: &mut impl Write) -> io::Result<()> {
    serde_json::to_writer(&mut *output, response)?;
    output.write_all(b"\n")?;
    output.flush()
}

fn main() -> Result<(), Box<dyn std::error::Error>> {
    let input = io::stdin();
    let mut output = io::stdout().lock();
    let mut tournament: Option<Tournament> = None;
    let mut bots: Vec<BaselineBot> = Vec::new();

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
        let response = match command {
            Command::Reset {
                seed,
                baseline_styles,
            } => match reset(seed, baseline_styles) {
                Ok((created, created_bots)) => {
                    tournament = Some(created);
                    bots = created_bots;
                    state_response(tournament.as_mut().expect("just assigned"), true)
                }
                Err(error) => Err(error),
            },
            Command::Step { action_id } => tournament
                .as_mut()
                .ok_or_else(|| "reset must be called before step".to_owned())
                .and_then(|game| {
                    apply_action_id(game, action_id)?;
                    state_response(game, false)
                }),
            Command::BaselineStep => tournament
                .as_mut()
                .ok_or_else(|| "reset must be called before baseline_step".to_owned())
                .and_then(|game| {
                    apply_baseline(game, &mut bots)?;
                    state_response(game, false)
                }),
            Command::Close => {
                emit(
                    &StateResponse {
                        protocol: PROTOCOL,
                        ok: true,
                        done: tournament
                            .as_ref()
                            .is_some_and(|game| game.status == TournamentStatus::Complete),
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
        };
        match response {
            Ok(value) => emit(&value, &mut output)?,
            Err(error) => emit(&StateResponse::error(error), &mut output)?,
        }
    }
    Ok(())
}
