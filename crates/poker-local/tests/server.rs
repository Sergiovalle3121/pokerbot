//! The bot without a server against the one of the server, in decisions of real tournaments.
//!
//! The same decisions, with what the bot does in each of them, go to
//! `local/version_2/decisiones.json.gz`, so that `local/check.mjs` can say on any computer if
//! `local/bot.wasm` does the same. When something changes what is played:
//!
//!     cargo test --release -p poker-local -- --ignored --nocapture
//!     gzip -9nf local/version_2/decisiones.json && bash local/build.sh && node local/check.mjs

use std::collections::BTreeMap;
use std::path::PathBuf;
use std::sync::atomic::{AtomicUsize, Ordering::Relaxed};
use std::sync::{Mutex, OnceLock};
use std::time::Instant;

use poker_engine::{
    BaselineStyle, Bot as _, CompletedBetting, Observation, PlayerAction, Street, Tournament,
    TournamentConfig, TournamentStatus,
};
use poker_local::{remember, Action, Answer, Bot, Hand, Question, Used};
use poker_policy::absent_rule::takes_the_blinds;
use poker_policy::features::action_at;
use poker_policy::memory::TableMemory;
use poker_policy::styles::SplitMix64;
use poker_river::{Rivers, Spot};
use poker_server::ModelFactory;
use serde::Deserialize;
use serde_json::{json, Value};

/// The ways in which this bot can play: the manifests of `local/version_2`, and the last one also
/// with two other networks: version 3, which is the one of the owner's program, and the app.
const MODES: [&str; 6] = ["red", "apuesta", "congelado", "nuevo", "version_3", "app"];
/// So many tournaments of each of the files of `river_cases.py`.
const TOURNAMENTS: usize = 5;
/// Of the decisions in which the blinds of those who are not there are taken.
const TAKEN: usize = 12;

#[derive(Deserialize)]
struct Cases {
    tournaments: Vec<Case>,
}

#[derive(Deserialize)]
struct Case {
    seed: u64,
    actions: String,
}

struct Seen {
    observation: Observation,
    /// How many hands of the tournament were over.
    after: usize,
}

#[derive(Default)]
struct Played {
    hands: Vec<Hand>,
    seen: Vec<Seen>,
}

impl Played {
    /// What the bot is asked when it sees this.
    fn question(&self, seen: &Seen) -> Question {
        Question {
            observation: seen.observation.clone(),
            hands: self.hands[..seen.after].to_vec(),
            memory: None,
            seed: "7".to_owned(),
            river_ms: None,
        }
    }
}

fn hand(betting: &CompletedBetting<'_>) -> Hand {
    let actions = betting.actions.iter().map(|past| Action {
        street: past.street,
        seat: past.seat,
        action: past.action,
        paid: past.paid,
    });
    Hand {
        hand_number: betting.hand_number,
        small_blind_seat: betting.small_blind_seat,
        big_blind_seat: betting.big_blind_seat,
        small_blind: betting.small_blind,
        big_blind: betting.big_blind,
        starting_stacks: betting.starting_stacks.clone(),
        actions: actions.collect(),
    }
}

/// Plays a tournament until nobody chooses any more.
fn play(
    seed: u64,
    mut choose: impl FnMut(&Observation, &TableMemory) -> Option<PlayerAction>,
) -> Played {
    let mut game =
        Tournament::new(TournamentConfig::default(), vec![String::new(); 6], seed).unwrap();
    let (mut played, mut memory) = (Played::default(), TableMemory::new());
    loop {
        while matches!(
            game.status,
            TournamentStatus::Ready | TournamentStatus::BetweenHands
        ) {
            game.start_next_hand().unwrap();
            record(&game, &mut played, &mut memory);
        }
        let Some(seat) = game.current_actor() else {
            return played;
        };
        let observation = game.observation(seat).unwrap();
        let Some(action) = choose(&observation, &memory) else {
            return played;
        };
        played.seen.push(Seen {
            observation,
            after: played.hands.len(),
        });
        game.apply_action(seat, action).unwrap();
        record(&game, &mut played, &mut memory);
    }
}

fn record(game: &Tournament, played: &mut Played, memory: &mut TableMemory) {
    if let Some(betting) = game.completed_betting() {
        let last = played.hands.last();
        if last.is_none_or(|last| last.hand_number < betting.hand_number) {
            played.hands.push(hand(&betting));
            memory.record(&betting);
        }
    }
}

/// Moves so many of them, drawn at random, to the front, and leaves only those.
fn some<T>(random: &mut SplitMix64, mut from: Vec<T>, count: usize) -> Vec<T> {
    for place in 0..count.min(from.len()) {
        let other = place + random.next_u64() as usize % (from.len() - place);
        from.swap(place, other);
    }
    from.truncate(count);
    from
}

/// The same agent of the server, with all that has happened in the tournament.
fn server(factory: &ModelFactory, question: &Question) -> (Vec<f32>, usize, Rivers) {
    let seed = question.seed.parse().unwrap();
    let mut agent = factory.create_agent(seed, BaselineStyle::Tag);
    for hand in &question.hands {
        agent.hand_completed(&hand.betting(&hand.records()));
    }
    let seen = &question.observation;
    let decision = agent.decide(seen);
    let legal = seen.legal_actions.iter();
    let chances = legal.map(|legal| {
        let mut known = decision.probabilities.iter();
        let known = known.find(|known| known.bucket == legal.bucket);
        known.map_or(0.0, |known| known.probability)
    });
    let mut legal = seen.legal_actions.iter();
    let chosen = legal.position(|legal| legal.bucket == decision.bucket);
    let rivers = agent.rivers().unwrap_or_default();
    (chances.collect(), chosen.unwrap(), rivers)
}

fn beside(name: &str) -> PathBuf {
    PathBuf::from(env!("CARGO_MANIFEST_DIR"))
        .join("../..")
        .join(name)
}

fn read(name: &str) -> Vec<u8> {
    std::fs::read(beside(name)).unwrap_or_else(|error| panic!("{name}: {error}"))
}

/// The network and the manifest of one of the modes.
fn files(mode: &str) -> [String; 2] {
    let version_2 = |name| format!("local/version_2/{name}");
    match mode {
        "app" => [
            "models/sng6_selfplay_v1.onnx",
            "local/app/nuevo.manifest.json",
        ]
        .map(str::to_owned),
        "version_3" => [
            "local/version_3/version_3.onnx",
            "local/version_3/version_3.manifest.json",
        ]
        .map(str::to_owned),
        _ => ["version_2.onnx".to_owned(), format!("{mode}.manifest.json")].map(version_2),
    }
}

fn bot(mode: &str) -> Bot {
    static BEGAN: OnceLock<Instant> = OnceLock::new();
    let people = (mode == "congelado").then(|| read("local/version_2/version_2.people.json"));
    let [network, manifest] = files(mode).map(|name| read(&name));
    Bot::read(&network, &manifest, people.as_deref(), || {
        BEGAN.get_or_init(Instant::now).elapsed().as_secs_f64() * 1e3
    })
    .unwrap()
}

/// Some of those that `river_cases.py` has recorded, and one in which only the first of the six
/// is there and takes what the others leave.
fn tournaments() -> Vec<Played> {
    let mut tournaments = Vec::new();
    for version in 1..=3 {
        let cases = read(&format!(
            "crates/poker-river/golden/river_plan.v{version}.json"
        ));
        let cases: Cases = serde_json::from_slice(&cases).unwrap();
        for case in &cases.tournaments[..TOURNAMENTS] {
            let mut actions = case.actions.bytes();
            tournaments.push(play(case.seed, |seen, _| {
                let index = usize::from(actions.next()? - b'0');
                Some(action_at(&seen.legal_actions, index)?.action)
            }));
        }
    }
    tournaments.push(play(5, |seen, memory| {
        let raise = takes_the_blinds(seen, memory).filter(|_| seen.acting_seat == 0);
        let raise = raise.and_then(|raise| action_at(&seen.legal_actions, raise));
        let calm = if seen.to_call == 0 {
            PlayerAction::Check
        } else {
            PlayerAction::Fold
        };
        (seen.hand_number <= 40).then(|| raise.map_or(calm, |raise| raise.action))
    }));
    tournaments
}

/// So many decisions of rivers between two and so many of all the others, with the tournament
/// of each one and how many of its hands were over.
fn questions(
    tournaments: &[Played],
    rivers: usize,
    others: usize,
) -> Vec<(usize, usize, Question)> {
    let [mut duels, mut rest, mut taken] = [(); 3].map(|()| Vec::new());
    for (tournament, played) in tournaments.iter().enumerate() {
        for (place, seen) in played.seen.iter().enumerate() {
            let (here, seen, after) = ((tournament, place), &seen.observation, seen.after);
            let memory = remember(&played.hands[..after]).unwrap();
            if Spot::<5>::seen(seen, &memory, |_| false).unwrap().is_some() {
                duels.push(here);
            } else if tournament + 1 < tournaments.len() {
                rest.push(here);
            } else if takes_the_blinds(seen, &memory).is_some() {
                taken.push(here);
            }
        }
    }
    let mut random = SplitMix64(1);
    let mut chosen = some(&mut random, duels, rivers);
    chosen.extend(some(&mut random, taken, TAKEN));
    chosen.extend(some(&mut random, rest, others - TAKEN));
    assert_eq!(chosen.len(), rivers + others);
    chosen.sort_unstable();
    let question = |(tournament, place): (usize, usize)| {
        let played = &tournaments[tournament];
        let seen = &played.seen[place];
        let question = Question {
            seed: random.next_u64().to_string(),
            ..played.question(seen)
        };
        (tournament, seen.after, question)
    };
    chosen.into_iter().map(question).collect()
}

/// What the bot does in each of these decisions in each mode, compared with the one of the
/// server. That one asks ONNX Runtime, whose answers have another last digit. For the network
/// that is all there is. On a river, a hand that is worth the same in two ways moves a lot with
/// that, and a pair that wins just what it may can also end up on the other side of that limit:
/// see `the_rivers_are_played_as_they_were_measured` in the server.
fn compared(questions: &[(usize, usize, Question)]) -> BTreeMap<(usize, usize), Answer> {
    type Found = ((usize, usize), Answer, Option<f32>);
    let found: Mutex<Vec<Found>> = Mutex::new(Vec::new());
    let next = AtomicUsize::new(0);
    std::thread::scope(|scope| {
        for _ in 0..std::thread::available_parallelism().map_or(1, usize::from) {
            scope.spawn(|| {
                let mut bots = MODES.map(|mode| {
                    let [network, manifest] = files(mode).map(|name| beside(&name));
                    (bot(mode), ModelFactory::load(&network, &manifest).unwrap())
                });
                loop {
                    let place = next.fetch_add(1, Relaxed);
                    let Some((.., question)) = questions.get(place) else {
                        return;
                    };
                    for (mode, (bot, factory)) in bots.iter_mut().enumerate() {
                        let answer = bot.answer(question).unwrap();
                        let (chances, chosen, rivers) = server(factory, question);
                        let each = answer.actions.iter().zip(&chances);
                        let each = each.map(|(play, chance)| (play.probability - chance).abs());
                        let far = each.fold(0.0, f32::max);
                        let worked = answer.used == Used::RiverPlan;
                        // In a tournament of others it may already have bet what it never bets:
                        // then the river is worked out, but not what comes after that.
                        let same = worked == (rivers.worked_out > 0 && rivers.failed == 0);
                        let refused = answer.river.iter().any(|river| river.result == "too_much");
                        assert!(
                            if same {
                                worked || far < 1e-5 && chosen == answer.chosen
                            } else {
                                refused || rivers.too_much > 0
                            },
                            "{answer:?} {rivers:?}"
                        );
                        let far = same.then_some(far);
                        found.lock().unwrap().push(((place, mode), answer, far));
                    }
                }
            });
        }
    });
    let found = found.into_inner().unwrap();
    for (mode, name) in MODES.into_iter().enumerate() {
        for used in [
            Used::Network,
            Used::AbsentRule,
            Used::SmallBet,
            Used::RiverPlan,
        ] {
            let these = found.iter();
            let these = these.filter(|((_, of), answer, _)| *of == mode && answer.used == used);
            let (far, mut slow): (Vec<Option<f32>>, Vec<f64>) = these
                .map(|(_, answer, far)| (*far, answer.milliseconds))
                .unzip();
            let sides = far.iter().filter(|far| far.is_none()).count();
            let mut far: Vec<f32> = far.into_iter().flatten().collect();
            // One of the modes makes small bets, and four others work out the rivers.
            let there = match used {
                Used::Network | Used::AbsentRule => true,
                Used::SmallBet => name == "apuesta",
                Used::RiverPlan => !matches!(name, "red" | "apuesta"),
            };
            assert_eq!(!far.is_empty(), there, "{name}, {used:?}");
            if !there {
                continue;
            }
            far.sort_by(f32::total_cmp);
            slow.sort_by(f64::total_cmp);
            let count = far.len();
            let (mean, half) = (far.iter().sum::<f32>() / count as f32, far[count / 2]);
            println!(
                "{name}, {used:?}: {count} decisions and {sides} more on the other side of a \
                 limit; from the server {mean:.1e} on average, {half:.1e} half of them and {:.1e} \
                 at most; {:.1} ms on average and {:.1} the slowest 5 %",
                far[count - 1],
                slow.iter().sum::<f64>() / slow.len() as f64,
                slow[(slow.len() - 1) * 95 / 100],
            );
            assert!(mean < 0.02 && half < 0.003 && sides <= 1 + count / 30);
        }
    }
    found
        .into_iter()
        .map(|(at, answer, _)| (at, answer))
        .collect()
}

#[test]
fn the_bot_of_the_server_does_the_same() {
    compared(&questions(&tournaments(), 16, 200));
}

#[test]
#[ignore = "it writes what local/check.mjs reads: see the top of this file"]
fn write_the_decisions_for_the_check() {
    let tournaments = tournaments();
    let questions = questions(&tournaments, 170, 330);
    let answers = compared(&questions);
    let mut written: Vec<Value> = Vec::new();
    for (tournament, played) in tournaments.iter().enumerate() {
        let here = questions.iter().enumerate();
        let here = here.filter(|(_, (of, ..))| *of == tournament);
        let decisions = here.map(|(place, (_, after, question))| {
            let answers = MODES.into_iter().enumerate().map(|(mode, name)| {
                let mut answer = serde_json::to_value(&answers[&(place, mode)]).unwrap();
                answer.as_object_mut().unwrap().remove("milliseconds");
                (name.to_owned(), answer)
            });
            json!({
                "observation": question.observation,
                "hands": after,
                "seed": question.seed,
                "answers": answers.collect::<serde_json::Map<_, _>>(),
            })
        });
        let decisions: Vec<Value> = decisions.collect();
        written.push(json!({ "hands": played.hands, "decisions": decisions }));
    }
    let text = json!({ "modes": MODES, "tournaments": written }).to_string();
    std::fs::write(beside("local/version_2/decisiones.json"), text + "\n").unwrap();
}

/// The next decision of a river is told from what was worked out in the first one, and it is
/// what somebody who has just sat down would do. Without time, the network plays.
#[test]
fn nothing_that_was_asked_before_changes_an_answer() {
    let tournaments = tournaments();
    let mut asked = 0;
    let mut went_on = bot("nuevo");
    for played in &tournaments {
        let turn = |seen: &Seen| {
            let seen = &seen.observation;
            (seen.street == Street::River).then_some((seen.hand_number, seen.acting_seat))
        };
        for (place, seen) in played.seen.iter().enumerate() {
            let later = &played.seen[place + 1..];
            let next = later.iter().take(4).find(|later| turn(later) == turn(seen));
            let Some(next) = next.filter(|_| turn(seen).is_some() && asked < 4) else {
                continue;
            };
            let first = went_on.answer(&played.question(seen)).unwrap();
            if first.used != Used::RiverPlan {
                continue;
            }
            asked += 1;
            let second = went_on.answer(&played.question(next)).unwrap();
            let same = bot("nuevo").answer(&played.question(next)).unwrap();
            assert_eq!(
                (&second.actions, second.chosen),
                (&same.actions, same.chosen)
            );
            assert!(second.milliseconds < same.milliseconds / 2.0);

            let hurried = Question {
                river_ms: Some(0.0),
                ..played.question(seen)
            };
            let hurried = went_on.answer(&hurried).unwrap();
            let network = bot("red").answer(&played.question(seen)).unwrap();
            assert_eq!(hurried.river.unwrap().result, "no_time");
            assert_eq!(hurried.actions, network.actions);
        }
    }
    assert_eq!(asked, 4);
}

/// With the last version of the plan the bot works out its turns too, and goes on from there on
/// the river.
#[test]
fn the_turn_is_worked_out_too_if_the_plan_says_so() {
    let network = read("local/version_2/version_2.onnx");
    let mut manifest: Value =
        serde_json::from_slice(&read("local/version_2/nuevo.manifest.json")).unwrap();
    let load = |manifest: &Value| {
        let manifest = serde_json::to_vec(manifest).unwrap();
        Bot::read(&network, &manifest, None, || 0.0)
    };
    manifest["river_plan"]["version"] = "river_plan.v4".into();
    assert!(load(&manifest).is_err_and(|error| error.contains("river_plan")));
    let turns = json!({
        "rounds": 8, "rivers": 12, "bets": [5], "raises": [], "later": [5], "all_in": 4.0,
        "others": 0.6, "near": 0.0,
    });
    for (part, wrong) in [
        ("rivers", json!(7)),
        ("bets", json!([9])),
        ("others", json!(1.5)),
    ] {
        manifest["river_plan"]["turns"] = turns.clone();
        manifest["river_plan"]["turns"][part] = wrong;
        assert!(load(&manifest).is_err(), "{part}");
    }
    manifest["river_plan"]["turns"] = turns;
    let (mut whole, mut usual) = (load(&manifest).unwrap(), bot("nuevo"));
    assert_eq!(whole.river_plan(), Some("river_plan.v4"));

    let (mut turns, mut rivers) = (0, 0);
    for played in &tournaments() {
        let duel = |seen: &&Seen| {
            let (seen, memory) = (&seen.observation, remember(&played.hands[..seen.after]));
            let begun = Spot::<4>::seen(seen, &memory.unwrap(), |_| false);
            begun.is_ok_and(|found| found.is_some())
        };
        let turn = |seen: &&Seen| seen.observation.street == Street::Turn;
        for seen in played.seen.iter().filter(turn).filter(duel).take(4) {
            let question = played.question(seen);
            let (found, network) = (whole.answer(&question), usual.answer(&question));
            let (found, network) = (found.unwrap(), network.unwrap());
            assert_eq!((found.used, network.river), (Used::RiverPlan, None));
            assert_eq!(found.river.unwrap().result, "worked_out");
            let all: f32 = found.actions.iter().map(|play| play.probability).sum();
            assert!((all - 1.0).abs() < 1e-5);
            turns += 1;
            // The same one, later in the same hand.
            let (hand, seat) = (seen.observation.hand_number, seen.observation.acting_seat);
            let river = played.seen.iter().find(|later| {
                let later = &later.observation;
                (later.hand_number, later.acting_seat, later.street) == (hand, seat, Street::River)
            });
            if let Some(river) = river {
                let question = played.question(river);
                let known = whole.answer(&question).unwrap();
                if known.used == Used::RiverPlan {
                    let alone = usual.answer(&question).unwrap();
                    rivers += u32::from(known.actions != alone.actions);
                }
            }
        }
    }
    assert!(turns > 8 && rivers > 1, "{turns} {rivers}");
}

/// Whoever does not keep the hands can say what they have counted in them. And if what the bot
/// sees is not what comes out when the hand is played again, its network plays the river.
#[test]
fn the_memory_can_be_counted_by_somebody_else() {
    let mut bot = bot("nuevo");
    let mut failed = 0;
    for (.., question) in questions(&tournaments(), 4, 60) {
        let memory = remember(&question.hands).unwrap();
        let mut counted = Question {
            hands: Vec::new(),
            memory: Some(std::array::from_fn(|seat| *memory.seat(seat))),
            ..question.clone()
        };
        let one = bot.answer(&question).unwrap();
        let same = bot.answer(&counted).unwrap();
        assert_eq!(
            (&one.actions, one.chosen, one.used, one.river),
            (&same.actions, same.chosen, same.used, same.river)
        );

        if one.used == Used::RiverPlan {
            counted.observation.players_remaining = 0;
            counted.observation.small_blind += 1;
            let river = bot.answer(&counted).unwrap().river.unwrap();
            assert_eq!(river.result, "failed");
            assert!(river.error.unwrap().contains("the hand"));
            failed += 1;
        }
    }
    assert!(failed > 0);
}

#[test]
fn what_makes_no_sense_is_refused() {
    let played = &tournaments()[0];
    let question = Question {
        seed: "18446744073709551615".to_owned(),
        ..played.question(&played.seen[40])
    };
    let mut bot = bot("red");
    assert!(bot.answer(&question).is_ok());
    type Spoil = fn(&mut Question);
    let wrong: [(&str, Spoil); 7] = [
        ("memory", |question| {
            question.memory = Some(Default::default())
        }),
        ("seed", |question| question.seed = "0.5".to_owned()),
        ("seed", |question| question.seed.push('0')),
        ("nobody sits", |question| {
            question.observation.acting_seat = 6
        }),
        ("nobody sits", |question| {
            question.hands[0].actions[0].seat = 6
        }),
        ("nobody sits", |question| {
            question.hands[0].starting_stacks = vec![1; 7]
        }),
        ("cards", |question| {
            question.observation.hero_hole_cards = [question.observation.hero_hole_cards[0]; 2];
        }),
    ];
    for (problem, change) in wrong {
        let mut question = question.clone();
        change(&mut question);
        let error = bot.answer(&question).unwrap_err();
        assert!(error.contains(problem), "{problem}: {error}");
    }

    let [network, red, frozen, people] = [
        "version_2.onnx",
        "red.manifest.json",
        "congelado.manifest.json",
        "version_2.people.json",
    ]
    .map(|name| read(&format!("local/version_2/{name}")));
    let load = |network: &[u8], manifest: &[u8], people: Option<&[u8]>| {
        Bot::read(network, manifest, people, || 0.0).err()
    };
    assert_eq!(load(&network, &frozen, Some(&people)), None);
    let changed = |from: &[u8], old: &str, new: &str| {
        let text = String::from_utf8(from.to_vec()).unwrap();
        assert!(text.contains(old), "{old}");
        text.replacen(old, new, 1).into_bytes()
    };
    for (problem, found) in [
        ("missing", load(&network, &frozen, None)),
        ("copies nobody", load(&network, &red, Some(&people))),
        ("not the ones", load(&network, &frozen, Some(&people[1..]))),
        ("not the one", load(&network[1..], &red, None)),
        (
            "absent_rule",
            load(
                &network,
                &changed(&red, "absent_rule.v1", "absent_rule.v2"),
                None,
            ),
        ),
        (
            "layout_sha256",
            load(
                &network,
                &changed(&red, "\"layout_sha256\": \"7", "\"layout_sha256\": \"8"),
                None,
            ),
        ),
        (
            "river_plan",
            load(
                &network,
                &changed(&frozen, "river_plan.v2", "river_plan.v3"),
                Some(&people),
            ),
        ),
        ("cannot be read", load(&network, b"{}", None)),
    ] {
        let error = found.expect(problem);
        assert!(error.contains(problem), "{problem}: {error}");
    }
}
