use poker_engine::{
    PlayerAction, ReplayEvent, Street, Tournament, TournamentConfig, TournamentStatus,
};
use serde::Serialize;
use std::env;
use std::io::{self, BufWriter, Write};

const FORMAT_VERSION: u32 = 1;
const MAX_ACTIONS_PER_HAND: usize = 512;

#[derive(Serialize)]
struct DifferentialTrace {
    format_version: u32,
    definition: &'static str,
    trace_id: u64,
    seed: u64,
    starting_stacks: Vec<u64>,
    button: usize,
    small_blind_seat: usize,
    big_blind_seat: usize,
    small_blind: u64,
    big_blind: u64,
    hole_cards: Vec<[String; 2]>,
    events: Vec<TraceEvent>,
    final_board: Vec<String>,
    final_stacks: Vec<u64>,
    pots: Vec<TracePot>,
}

#[derive(Serialize)]
#[serde(tag = "type", rename_all = "snake_case")]
enum TraceEvent {
    Action {
        street: &'static str,
        seat: usize,
        kind: &'static str,
        amount_to: Option<u64>,
        paid: u64,
        bet_to: u64,
        pot_after: u64,
    },
    Board {
        street: &'static str,
        burn: String,
        cards: Vec<String>,
    },
}

#[derive(Serialize)]
struct TracePot {
    amount: u64,
    contributors: Vec<usize>,
    eligible: Vec<usize>,
    winners: Vec<usize>,
    is_showdown: bool,
}

fn main() -> Result<(), Box<dyn std::error::Error>> {
    let mut trace_count = 100u64;
    let mut start_trace = 0u64;
    let mut master_seed = 0x50_4f_4b_45_52_4c_41_42u64;
    let mut minimum_stack = 1u64;
    let mut args = env::args().skip(1);
    while let Some(arg) = args.next() {
        match arg.as_str() {
            "--traces" => {
                trace_count = args.next().ok_or("--traces requires a value")?.parse()?;
            }
            "--start-trace" => {
                start_trace = args
                    .next()
                    .ok_or("--start-trace requires a value")?
                    .parse()?;
            }
            "--seed" => {
                master_seed = args.next().ok_or("--seed requires a value")?.parse()?;
            }
            "--minimum-stack" => {
                minimum_stack = args
                    .next()
                    .ok_or("--minimum-stack requires a value")?
                    .parse()?;
                if minimum_stack == 0 {
                    return Err("--minimum-stack must be positive".into());
                }
            }
            "--help" | "-h" => {
                eprintln!(
                    "generate_pokerkit_traces --traces N --start-trace N --seed U64 [--minimum-stack N]\n\
                     Writes one compact JSON object per complete hand to stdout."
                );
                return Ok(());
            }
            _ => return Err(format!("unknown argument: {arg}").into()),
        }
    }

    let stdout = io::stdout();
    let mut output = BufWriter::with_capacity(1024 * 1024, stdout.lock());
    for trace_id in start_trace..start_trace.saturating_add(trace_count) {
        // A trace depends only on (master_seed, trace_id). Ranges can therefore
        // run in parallel without changing cards, stacks, or action choices.
        let stream_seed = master_seed.wrapping_add(trace_id.wrapping_mul(0xd134_2543_de82_ef95));
        let mut generator = SplitMix64(stream_seed);
        let seed = generator.next();
        let starting_stacks = random_stacks(&mut generator, minimum_stack);
        let trace = generate_trace(trace_id, seed, starting_stacks, &mut generator)?;
        serde_json::to_writer(&mut output, &trace)?;
        output.write_all(b"\n")?;
    }
    output.flush()?;
    Ok(())
}

fn random_stacks(generator: &mut SplitMix64, minimum_stack: u64) -> Vec<u64> {
    // The mixture deliberately covers short blinds, ordinary SNG stacks, and
    // unequal deep stacks. All six seats remain live at the start of the hand.
    (0..6)
        .map(|seat| {
            let generated = match (generator.next() + seat as u64) % 10 {
                0 => 1 + generator.next() % 19,
                1 | 2 => 20 + generator.next() % 181,
                3..=5 => 200 + generator.next() % 1_301,
                _ => 1_000 + generator.next() % 2_001,
            };
            generated.max(minimum_stack)
        })
        .collect()
}

fn generate_trace(
    trace_id: u64,
    seed: u64,
    starting_stacks: Vec<u64>,
    generator: &mut SplitMix64,
) -> Result<DifferentialTrace, Box<dyn std::error::Error>> {
    let config = TournamentConfig::sng6_regular_65_35_v1();
    let names = (0..6).map(|seat| format!("Seat {seat}")).collect();
    let mut tournament = Tournament::new_with_stacks(config, names, starting_stacks.clone(), seed)?;
    tournament.start_next_hand()?;

    let mut action_count = 0usize;
    while tournament.status == TournamentStatus::HandInProgress {
        let Some(actor) = tournament.current_actor() else {
            return Err("hand in progress without an actor".into());
        };
        let actions = tournament.legal_actions(actor)?;
        if actions.is_empty() {
            return Err("acting seat has no legal actions".into());
        }
        let selected = (generator.next() as usize) % actions.len();
        tournament.apply_action(actor, actions[selected].action)?;
        action_count += 1;
        if action_count > MAX_ACTIONS_PER_HAND {
            return Err(format!("trace {trace_id} exceeded the action limit").into());
        }
    }

    let replay = tournament.audit_replay()?;
    let mut button = None;
    let mut small_blind_seat = None;
    let mut big_blind_seat = None;
    let mut small_blind = None;
    let mut big_blind = None;
    let mut hole_cards = vec![None; 6];
    let mut events = Vec::new();
    let mut final_board = Vec::new();
    let mut pots = Vec::new();

    for event in replay {
        match event {
            ReplayEvent::HandStarted {
                button: value,
                small_blind_seat: small_seat,
                big_blind_seat: big_seat,
                small_blind: small,
                big_blind: big,
                ..
            } => {
                button = Some(value);
                small_blind_seat = Some(small_seat);
                big_blind_seat = Some(big_seat);
                small_blind = Some(small);
                big_blind = Some(big);
            }
            ReplayEvent::HoleCardsDealt { cards_by_seat, .. } => {
                for (seat, cards) in cards_by_seat {
                    hole_cards[seat] = Some([cards[0].code(), cards[1].code()]);
                }
            }
            ReplayEvent::Action { record, .. } => {
                let (kind, amount_to) = action_parts(record.action);
                events.push(TraceEvent::Action {
                    street: street_name(record.street),
                    seat: record.seat,
                    kind,
                    amount_to,
                    paid: record.paid,
                    bet_to: record.bet_to,
                    pot_after: record.pot_after,
                });
            }
            ReplayEvent::BoardDealt {
                street,
                cards,
                burn: Some(burn),
                ..
            } => {
                let codes: Vec<String> = cards.iter().map(|card| card.code()).collect();
                final_board.extend(codes.iter().cloned());
                events.push(TraceEvent::Board {
                    street: street_name(street),
                    burn: burn.code(),
                    cards: codes,
                });
            }
            ReplayEvent::PotAwarded { result, .. } => pots.push(TracePot {
                amount: result.amount,
                contributors: result.contributors,
                eligible: result.eligible,
                winners: result.winners,
                is_showdown: result.winning_hand.is_some(),
            }),
            ReplayEvent::BoardDealt { burn: None, .. } => {
                return Err("the audit replay is missing a burn card".into());
            }
            ReplayEvent::TournamentStarted { .. }
            | ReplayEvent::ForcedBet { .. }
            | ReplayEvent::PlayersEliminated { .. }
            | ReplayEvent::HandEnded { .. }
            | ReplayEvent::TournamentEnded { .. } => {}
        }
    }

    let hole_cards = hole_cards
        .into_iter()
        .enumerate()
        .map(|(seat, cards)| cards.ok_or_else(|| format!("seat {seat} was not dealt")))
        .collect::<Result<Vec<_>, _>>()?;
    let final_stacks = tournament
        .players
        .iter()
        .map(|player| player.stack)
        .collect();

    Ok(DifferentialTrace {
        format_version: FORMAT_VERSION,
        definition: "one complete six-seat NLHE hand driven only by Rust legal_actions",
        trace_id,
        seed,
        starting_stacks,
        button: button.ok_or("missing HandStarted event")?,
        small_blind_seat: small_blind_seat.ok_or("missing small blind seat")?,
        big_blind_seat: big_blind_seat.ok_or("missing big blind seat")?,
        small_blind: small_blind.ok_or("missing small blind")?,
        big_blind: big_blind.ok_or("missing big blind")?,
        hole_cards,
        events,
        final_board,
        final_stacks,
        pots,
    })
}

fn action_parts(action: PlayerAction) -> (&'static str, Option<u64>) {
    match action {
        PlayerAction::Fold => ("fold", None),
        PlayerAction::Check => ("check", None),
        PlayerAction::Call => ("call", None),
        PlayerAction::RaiseTo(amount) => ("raise_to", Some(amount)),
    }
}

fn street_name(street: Street) -> &'static str {
    match street {
        Street::Preflop => "preflop",
        Street::Flop => "flop",
        Street::Turn => "turn",
        Street::River => "river",
        Street::Complete => "complete",
    }
}

struct SplitMix64(u64);

impl SplitMix64 {
    fn next(&mut self) -> u64 {
        self.0 = self.0.wrapping_add(0x9e3779b97f4a7c15);
        let mut value = self.0;
        value = (value ^ (value >> 30)).wrapping_mul(0xbf58476d1ce4e5b9);
        value = (value ^ (value >> 27)).wrapping_mul(0x94d049bb133111eb);
        value ^ (value >> 31)
    }
}
