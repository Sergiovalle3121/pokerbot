//! Parameterised reference opponents.
//!
//! The six built-in baselines score their two hole cards and never look at the
//! board, so beating them says little about poker strength.  These styles value
//! the hand they actually hold, respect prices and position, and shove or fold
//! when short.  They are still rule-based players with visible leaks: useful as
//! a population to train against and as a harder yardstick, not as an oracle.

use crate::features::winnable_pot;
use crate::strength::{preflop_class, Strength, PREFLOP_CLASS_COUNT};
use poker_engine::{ActionBucket, LegalAction, Observation, PlayerAction, SeatState, Street};
use std::sync::OnceLock;

/// Deterministic generator shared by the simulator and the styles.
#[derive(Clone, Debug)]
pub struct SplitMix64(pub u64);

impl SplitMix64 {
    pub fn next_u64(&mut self) -> u64 {
        self.0 = self.0.wrapping_add(0x9e37_79b9_7f4a_7c15);
        let mut value = self.0;
        value = (value ^ (value >> 30)).wrapping_mul(0xbf58_476d_1ce4_e5b9);
        value = (value ^ (value >> 27)).wrapping_mul(0x94d0_49bb_1331_11eb);
        value ^ (value >> 31)
    }

    /// Uniform in `[0, 1)`.
    pub fn unit(&mut self) -> f32 {
        (self.next_u64() >> 40) as f32 / (1u64 << 24) as f32
    }

    pub fn between(&mut self, low: f32, high: f32) -> f32 {
        low + (high - low) * self.unit()
    }

    pub fn below(&mut self, limit: usize) -> usize {
        (((self.next_u64() >> 32) * limit as u64) >> 32) as usize
    }
}

/// Dials of a rule-based player.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Style {
    /// Share of hands opened from the button.
    pub open: f32,
    /// Share of hands that re-raise.
    pub reraise: f32,
    /// Share of hands that limp or call an open they do not re-raise.
    pub defend: f32,
    /// Equity needed to bet for value after the flop.
    pub value: f32,
    /// Chance of betting without that equity.
    pub bluff: f32,
    /// Equity shortfall tolerated when calling; negative folds too much.
    pub sticky: f32,
    /// Typical bet as a share of the pot.
    pub size: f32,
    /// Depth, in big blinds, below which the only preflop raise is all-in.
    pub jam_depth: f32,
}

/// Named players for evaluation reports. Training samples random dials instead,
/// so these exact opponents are never part of the training population.
pub const REFERENCE_STYLES: [(&str, Style); 6] = [
    (
        "solid",
        Style {
            open: 0.42,
            reraise: 0.09,
            defend: 0.30,
            value: 0.62,
            bluff: 0.22,
            sticky: 0.0,
            size: 0.6,
            jam_depth: 12.0,
        },
    ),
    (
        "loose_aggressive",
        Style {
            open: 0.62,
            reraise: 0.16,
            defend: 0.42,
            value: 0.56,
            bluff: 0.42,
            sticky: 0.03,
            size: 0.8,
            jam_depth: 13.0,
        },
    ),
    (
        "rock",
        Style {
            open: 0.18,
            reraise: 0.035,
            defend: 0.12,
            value: 0.72,
            bluff: 0.05,
            sticky: -0.05,
            size: 0.65,
            jam_depth: 9.0,
        },
    ),
    (
        "sticky_caller",
        Style {
            open: 0.22,
            reraise: 0.03,
            defend: 0.65,
            value: 0.70,
            bluff: 0.05,
            sticky: 0.18,
            size: 0.5,
            jam_depth: 6.0,
        },
    ),
    (
        "maniac",
        Style {
            open: 0.85,
            reraise: 0.30,
            defend: 0.55,
            value: 0.48,
            bluff: 0.62,
            sticky: 0.10,
            size: 1.1,
            jam_depth: 16.0,
        },
    ),
    (
        "short_stack_specialist",
        Style {
            open: 0.38,
            reraise: 0.10,
            defend: 0.16,
            value: 0.60,
            bluff: 0.18,
            sticky: 0.0,
            size: 0.5,
            jam_depth: 18.0,
        },
    ),
];

impl Style {
    /// Draws a plausible player, from rocks to maniacs.
    pub fn random(random: &mut SplitMix64) -> Self {
        // Looseness and aggression drive most dials together, as they do in
        // people; independent dials would mostly produce incoherent players.
        let loose = random.unit();
        let aggressive = random.unit();
        Self {
            open: 0.12 + 0.70 * loose * (0.45 + 0.55 * aggressive) + random.between(-0.04, 0.04),
            reraise: 0.02 + 0.26 * aggressive * (0.3 + 0.7 * loose),
            defend: 0.08 + 0.60 * loose * (1.1 - 0.5 * aggressive),
            value: 0.76 - 0.26 * aggressive + random.between(-0.04, 0.04),
            bluff: 0.60 * aggressive * random.unit(),
            sticky: 0.24 * loose * (1.0 - 0.6 * aggressive) - 0.06 + random.between(-0.03, 0.03),
            size: random.between(0.33, 1.25),
            jam_depth: random.between(5.0, 18.0),
        }
    }

    /// Picks one of the advertised legal actions.
    pub fn choose<'a>(
        &self,
        observation: &'a Observation,
        strength: &Strength,
        random: &mut SplitMix64,
    ) -> &'a LegalAction {
        let table = Situation::read(observation);
        let plan = if observation.street == Street::Preflop {
            self.preflop(observation, &table, strength, random)
        } else {
            self.postflop(observation, &table, strength, random)
        };
        plan.resolve(&observation.legal_actions)
    }

    fn preflop(
        &self,
        observation: &Observation,
        table: &Situation,
        strength: &Strength,
        random: &mut SplitMix64,
    ) -> Plan {
        let rank = preflop_percentile(observation);
        let depth = table.effective_bb;
        if table.raises == 0 {
            // Wider with fewer players left to beat.
            let width = self.open
                * match table.behind {
                    0 | 1 => 1.15,
                    2 => 1.0,
                    3 => 0.72,
                    4 => 0.55,
                    _ => 0.45,
                };
            if depth <= self.jam_depth {
                let jam = width * (1.65 - 0.055 * depth).clamp(0.6, 1.6);
                return if rank < jam {
                    Plan::Jam
                } else {
                    Plan::Passive(false)
                };
            }
            if rank < width {
                return Plan::Raise(0.35 + 0.45 * self.size);
            }
            return Plan::Passive(rank < width + self.defend * 0.6 && table.price < 0.42);
        }

        let share = |cluster: usize| f32::from(strength[4 + cluster]) / 255.0;
        let commitment = (table.to_call_bb / table.stack_bb.max(0.1)).min(1.0);
        // Deeper commitments are made by stronger ranges.
        let tight = 0.55 * share(0) + 0.35 * share(1) + 0.10 * share(3);
        let wide = 0.20 * share(0) + 0.25 * share(1) + 0.25 * share(3) + 0.30 * share(4);
        let equity = tight * commitment + wide * (1.0 - commitment);
        if rank < self.reraise / table.raises as f32 {
            return if depth < 24.0 || table.raises >= 2 {
                Plan::Jam
            } else {
                Plan::Raise(0.8 + 0.4 * self.size)
            };
        }
        let margin = 0.02 + 0.05 * (1.0 - commitment);
        let interested = commitment > 0.35 || rank < self.defend;
        if interested && equity + self.sticky > table.price + margin {
            return Plan::Passive(true);
        }
        if depth <= self.jam_depth && rank < self.reraise * 1.4 && random.unit() < self.bluff {
            return Plan::Jam;
        }
        Plan::Passive(false)
    }

    fn postflop(
        &self,
        _observation: &Observation,
        table: &Situation,
        strength: &Strength,
        random: &mut SplitMix64,
    ) -> Plan {
        let share = |index: usize| f32::from(strength[index]) / 255.0;
        let versus_strong = 0.35 * share(4) + 0.35 * share(5) + 0.15 * share(7) + 0.15 * share(8);
        // Every bet narrows what the others can hold.
        let respect = (0.25 + 0.25 * table.raises as f32).min(0.85);
        let equity = (share(0) * (1.0 - respect) + versus_strong * respect)
            .powf(1.0 + 0.30 * (table.opponents.max(1) - 1) as f32);
        let potential = share(2) - share(0);
        if table.to_call_bb <= 0.0 {
            let bluff = self.bluff * (0.6 + 4.0 * potential) / table.opponents.max(1) as f32;
            return if equity > self.value || random.unit() < bluff {
                self.bet(table, random)
            } else {
                Plan::Passive(true)
            };
        }
        if equity > self.value + 0.14 + 0.05 * table.raises as f32 {
            return self.bet(table, random);
        }
        if equity + self.sticky + 0.5 * potential > table.price + 0.03 {
            return Plan::Passive(true);
        }
        if random.unit() < self.bluff * 0.12 {
            return self.bet(table, random);
        }
        Plan::Passive(false)
    }

    fn bet(&self, table: &Situation, random: &mut SplitMix64) -> Plan {
        if table.effective_bb < 0.9 * table.pot_bb {
            Plan::Jam
        } else {
            Plan::Raise(self.size * random.between(0.75, 1.3))
        }
    }
}

enum Plan {
    /// Check or call when `true`; check or fold when `false`.
    Passive(bool),
    /// Raise by roughly this share of the pot.
    Raise(f32),
    Jam,
}

impl Plan {
    fn resolve(self, legal: &[LegalAction]) -> &LegalAction {
        let find = |bucket: ActionBucket| legal.iter().find(|option| option.bucket == bucket);
        let passive = find(ActionBucket::CheckCall).unwrap_or(&legal[0]);
        let raises = || {
            legal
                .iter()
                .filter(|option| matches!(option.action, PlayerAction::RaiseTo(_)))
        };
        match self {
            Plan::Passive(true) => passive,
            Plan::Passive(false) => find(ActionBucket::Fold).unwrap_or(passive),
            Plan::Jam => raises()
                .find(|option| option.is_all_in)
                .or_else(|| raises().next_back())
                .unwrap_or(passive),
            Plan::Raise(share) => raises()
                .min_by(|left, right| {
                    let distance = |option: &LegalAction| {
                        (bucket_share(option.bucket).ln() - share.max(0.05).ln()).abs()
                    };
                    distance(left).total_cmp(&distance(right))
                })
                .unwrap_or(passive),
        }
    }
}

fn bucket_share(bucket: ActionBucket) -> f32 {
    match bucket {
        ActionBucket::RaiseMin => 0.25,
        ActionBucket::Pot33 => 0.33,
        ActionBucket::Pot50 => 0.5,
        ActionBucket::Pot75 => 0.75,
        ActionBucket::Pot100 => 1.0,
        ActionBucket::Pot150 => 1.5,
        ActionBucket::Pot200 => 2.0,
        _ => 6.0,
    }
}

struct Situation {
    raises: usize,
    opponents: usize,
    /// Live opponents who have not acted on this street yet.
    behind: usize,
    effective_bb: f32,
    stack_bb: f32,
    to_call_bb: f32,
    pot_bb: f32,
    price: f32,
}

impl Situation {
    fn read(observation: &Observation) -> Self {
        let bb = observation.big_blind.max(1) as f32;
        let hero = &observation.players[observation.acting_seat];
        let here = || {
            observation
                .action_history
                .iter()
                .filter(|record| record.street == observation.street)
        };
        let live = |state: SeatState| matches!(state, SeatState::InHand | SeatState::AllIn);
        let rivals = || {
            observation
                .players
                .iter()
                .filter(|player| player.seat != observation.acting_seat && live(player.state))
        };
        let deepest = rivals().map(|player| player.stack).max().unwrap_or(0);
        let to_call = observation.to_call.min(hero.stack);
        let pot = winnable_pot(observation);
        Self {
            raises: here()
                .filter(|record| matches!(record.action, PlayerAction::RaiseTo(_)))
                .count(),
            opponents: rivals().count(),
            behind: rivals()
                .filter(|player| !here().any(|record| record.seat == player.seat))
                .count(),
            effective_bb: hero.stack.min(deepest.max(to_call)) as f32 / bb,
            stack_bb: hero.stack as f32 / bb,
            to_call_bb: to_call as f32 / bb,
            pot_bb: pot as f32 / bb,
            price: to_call as f32 / (pot + to_call).max(1) as f32,
        }
    }
}

/// Share of starting hands that are stronger than this one.
fn preflop_percentile(observation: &Observation) -> f32 {
    static TABLE: OnceLock<[f32; PREFLOP_CLASS_COUNT]> = OnceLock::new();
    let table = TABLE.get_or_init(|| {
        let mut weights = [0u32; PREFLOP_CLASS_COUNT];
        for high in 1..52u8 {
            for low in 0..high {
                weights[preflop_class(low, high)] += 1;
            }
        }
        let score = |class: usize| {
            let strength = &crate::strength::preflop_strength(class);
            // Hands are played against ranges that skew strong.
            2 * u32::from(strength[0]) + u32::from(strength[5]) + u32::from(strength[8])
        };
        let mut order: Vec<usize> = (0..PREFLOP_CLASS_COUNT).collect();
        order.sort_by_key(|class| (std::cmp::Reverse(score(*class)), *class));
        let mut table = [0.0; PREFLOP_CLASS_COUNT];
        let mut stronger = 0;
        for class in order {
            table[class] = stronger as f32 / 1_326.0;
            stronger += weights[class];
        }
        table
    });
    let [first, second] = observation.hero_hole_cards;
    table[preflop_class(first.index(), second.index())]
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::strength::hand_strength;
    use poker_engine::{Card, Tournament, TournamentConfig, TournamentStatus};

    /// Preflop only, so the statistic does not pay for flop enumeration.
    fn preflop_entry_rate(style: Style) -> f32 {
        let mut random = SplitMix64(7);
        let (mut entered, mut seen) = (0, 0);
        for seed in 0..400 {
            let mut game =
                Tournament::new(TournamentConfig::default(), vec![String::new(); 6], seed).unwrap();
            game.start_next_hand().unwrap();
            let seat = game.current_actor().unwrap();
            let observation = game.observation(seat).unwrap();
            let strength = hand_strength(observation.hero_hole_cards, &[]).unwrap();
            let choice = style.choose(&observation, &strength, &mut random);
            seen += 1;
            entered += u32::from(choice.bucket != ActionBucket::Fold);
        }
        entered as f32 / seen as f32
    }

    #[test]
    fn looser_styles_enter_more_pots() {
        let rate = |name: &str| {
            let style = REFERENCE_STYLES
                .iter()
                .find(|(candidate, _)| *candidate == name)
                .unwrap()
                .1;
            preflop_entry_rate(style)
        };
        let (rock, solid, maniac) = (rate("rock"), rate("solid"), rate("maniac"));
        assert!(rock < solid && solid < maniac, "{rock} {solid} {maniac}");
        assert!(rock > 0.02 && maniac > 0.35);
    }

    #[test]
    fn a_bigger_stack_does_not_make_its_shove_cheaper_to_call() {
        let calls = |stacks: [u64; 2], style: Style| {
            let mut random = SplitMix64(3);
            let mut called = 0;
            for seed in 0..300 {
                let names = vec![String::new(); 2];
                let mut game = Tournament::new_with_stacks(
                    TournamentConfig::default(),
                    names,
                    stacks.to_vec(),
                    seed,
                )
                .unwrap();
                game.start_next_hand().unwrap();
                let shover = game.current_actor().unwrap();
                let shove = game.observation(shover).unwrap().maximum_raise_to;
                game.apply_action(shover, PlayerAction::RaiseTo(shove))
                    .unwrap();
                let caller = game.current_actor().unwrap();
                let observation = game.observation(caller).unwrap();
                let player = &observation.players[caller];
                assert_eq!(player.stack + player.total_contribution, 1_500);
                let strength = hand_strength(observation.hero_hole_cards, &[]).unwrap();
                let choice = style.choose(&observation, &strength, &mut random);
                called += u32::from(choice.bucket != ActionBucket::Fold);
            }
            called
        };
        for (name, style) in REFERENCE_STYLES {
            let (even, covered) = (calls([1_500, 1_500], style), calls([7_500, 1_500], style));
            assert_eq!(even, covered, "{name}");
            assert!(even < 300, "{name} calls with anything");
        }
    }

    #[test]
    fn every_style_finishes_a_tournament_with_legal_moves() {
        let mut random = SplitMix64(99);
        let mut game =
            Tournament::new(TournamentConfig::default(), vec![String::new(); 6], 31).unwrap();
        while game.status != TournamentStatus::Complete {
            let Some(seat) = game.current_actor() else {
                game.start_next_hand().unwrap();
                continue;
            };
            let observation = game.observation(seat).unwrap();
            // A cheap stand-in keeps the test fast; legality is what matters.
            let mut strength = hand_strength(observation.hero_hole_cards, &[]).unwrap();
            strength[0] = strength[0].wrapping_add(random.below(60) as u8);
            let action = REFERENCE_STYLES[seat]
                .1
                .choose(&observation, &strength, &mut random)
                .action;
            game.apply_action(seat, action).unwrap();
        }
        assert_eq!(game.winner().unwrap().stack, 9_000);
    }

    #[test]
    fn starting_hands_are_ranked_sensibly() {
        let mut game =
            Tournament::new(TournamentConfig::default(), vec![String::new(); 6], 1).unwrap();
        game.start_next_hand().unwrap();
        let mut observation = game.observation(game.current_actor().unwrap()).unwrap();
        let mut rank = |first: &str, second: &str| {
            observation.hero_hole_cards =
                [Card::parse(first).unwrap(), Card::parse(second).unwrap()];
            preflop_percentile(&observation)
        };
        assert_eq!(rank("As", "Ad"), 0.0);
        assert!(rank("As", "Ks") < 0.05);
        assert!(rank("Ts", "9s") < rank("Td", "2s"));
        assert!(rank("7s", "2d") > 0.85);
    }
}
