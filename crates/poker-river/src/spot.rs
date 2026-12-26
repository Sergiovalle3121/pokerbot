//! The start of a river between two players, from what one of them sees. Or that of a turn.

use super::End;
use poker_engine::{
    Card, EngineError, LegalAction, Observation, PlayerAction, SeatState, Street, Tournament,
};
use poker_policy::features::{action_index, encode_with_strength, FEATURE_COUNT};
use poker_policy::icm::{settled_equities, stakes, MAX_SEATS};
use poker_policy::memory::TableMemory;
use poker_policy::pots::Pots;
use poker_policy::strength::STRENGTH_LEN;

/// Something that one of the two players did earlier in the hand.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Decision {
    pub seat: usize,
    /// Which of the actions of a network it was, or the nearest one.
    pub action: u8,
    /// How many cards the board had.
    pub shown: usize,
    /// What a network sees there. What it says of the cards is not read.
    pub features: [u8; FEATURE_COUNT],
}

/// The start of a river between two players with chips left, or that of a turn if the board has
/// four cards. Everybody at the table knows all that is in it.
#[derive(Clone)]
pub struct Spot<const BOARD: usize = 5> {
    /// See [`Tournament::beginning_of`]: the cards in it are nobody's.
    pub game: Tournament,
    /// The table as the first one to speak sees it, with those same cards.
    pub start: Observation,
    pub board: [Card; BOARD],
    pub memory: TableMemory,
    /// Prize value of every seat before the hand, and of one big blind for it.
    pub before: [f64; MAX_SEATS],
    pub unit: [f64; MAX_SEATS],
    /// The two players, starting with the one who speaks first.
    pub seats: [usize; 2],
    pub decisions: Vec<Decision>,
}

/// The seats left in a hand if they are two and both can still bet: first the one who has to
/// act, and then the other one.
pub fn duel(seen: &Observation) -> Option<[usize; 2]> {
    let me = &seen.players[seen.acting_seat];
    let mut others = seen.players.iter().filter(|player| {
        player.seat != me.seat && matches!(player.state, SeatState::InHand | SeatState::AllIn)
    });
    match (others.next(), others.next()) {
        (Some(other), None) if me.stack > 0 && other.stack > 0 => Some([me.seat, other.seat]),
        _ => None,
    }
}

/// Which of the actions of a network is this one, or the nearest one if nobody offered it.
pub(crate) fn nearest(options: &[LegalAction], done: PlayerAction) -> Option<usize> {
    let options = options.iter().filter_map(|legal| {
        let far = match (legal.action, done) {
            (PlayerAction::RaiseTo(offered), PlayerAction::RaiseTo(chosen)) => {
                offered.abs_diff(chosen)
            }
            (offered, chosen) if offered == chosen => 0,
            _ => return None,
        };
        Some((far, action_index(legal)?))
    });
    options.min().map(|(_, action)| action)
}

impl<const BOARD: usize> Spot<BOARD> {
    /// The betting round that it is about.
    const STREET: Street = match BOARD {
        4 => Street::Turn,
        5 => Street::River,
        _ => panic!("only the turn and the river are worked out"),
    };

    /// The river in which a player has to decide, and what the two of them have done in it so
    /// far. `None` if it did not begin between two players with chips. It is an error if the
    /// hand cannot be played again exactly from what that player sees. `blind` says which of
    /// the earlier decisions tell nothing of the cards.
    pub fn seen(
        seen: &Observation,
        memory: &TableMemory,
        blind: impl Fn(&Observation) -> bool,
    ) -> Result<Option<(Self, Vec<PlayerAction>)>, String> {
        let Ok(board) = seen.board[..].try_into() else {
            return Ok(None);
        };
        let refused = |error: EngineError| format!("the hand cannot be played again: {error}");
        let now = |street| street == Self::STREET;
        let earlier = seen
            .action_history
            .partition_point(|past| !now(past.street));
        let (earlier, done) = seen.action_history.split_at(earlier);
        let mut game = Tournament::beginning_of(seen).map_err(refused)?;
        let mut decisions = Vec::new();
        for past in earlier {
            let now = game.observation(past.seat).map_err(refused)?;
            if !blind(&now) {
                let mut features = [0; FEATURE_COUNT];
                encode_with_strength(&now, memory, &[0; STRENGTH_LEN], &mut features)
                    .map_err(|error| error.to_string())?;
                let action = nearest(&now.legal_actions, past.action);
                decisions.push(Decision {
                    seat: past.seat,
                    action: action.ok_or("somebody did what nobody can do there")? as u8,
                    shown: now.board.len(),
                    features,
                });
            }
            game.apply_action(past.seat, past.action).map_err(refused)?;
        }
        let first = game.current_actor().ok_or("the hand had already ended")?;
        let start = game.observation(first).map_err(refused)?;
        if !now(start.street) {
            return Err("that hand does not get so far".to_owned());
        }
        let Some(seats) = duel(&start) else {
            return Ok(None);
        };
        decisions.retain(|past| seats.contains(&past.seat));

        let of = |players: fn(&poker_engine::ObservedPlayer) -> u64| -> Vec<f64> {
            start
                .players
                .iter()
                .map(|player| players(player) as f64)
                .collect()
        };
        let stacks = of(|player| player.stack + player.total_contribution);
        let payouts: Vec<f64> = start.payouts.iter().map(|prize| *prize as f64).collect();
        let [before, unit] = stakes(&stacks, &payouts, start.big_blind as f64);
        let spot = Self {
            game,
            start,
            board,
            memory: memory.clone(),
            before,
            unit,
            seats,
            decisions,
        };
        let done: Vec<PlayerAction> = done.iter().map(|past| past.action).collect();
        let now = spot.after(&done).filter(|now| same(&now.start, seen));
        match now {
            Some(_) => Ok(Some((spot, done))),
            None => Err("the hand that comes out is another one".to_owned()),
        }
    }

    /// The same river when all this has been done in it. What came before the river is not
    /// kept: whoever goes on from here already knows what hands the two may have.
    pub fn after(&self, done: &[PlayerAction]) -> Option<Self> {
        let mut game = self.game.clone();
        for action in done {
            game.apply_action(game.current_actor()?, *action).ok()?;
        }
        Some(Self {
            start: game.observation(game.current_actor()?).ok()?,
            game,
            memory: self.memory.clone(),
            decisions: Vec::new(),
            ..*self
        })
    }

    /// In big blinds.
    pub fn pot(&self) -> f64 {
        self.start.pot as f64 / self.start.big_blind as f64
    }

    /// Reads what the two put into the pot, and nothing of who won it: the cards of the hand
    /// that was played again are not theirs.
    pub(crate) fn end(&self, game: &Tournament) -> End {
        let Self {
            seats: [one, other],
            before,
            unit,
            ref start,
            ..
        } = *self;
        let betting = game.completed_betting().expect("a hand has just ended");
        let starting = &betting.starting_stacks;
        let payouts: Vec<f64> = start.payouts.iter().map(|prize| *prize as f64).collect();
        let pots = Pots::of(&betting, start.button);
        let worth = |of_one: u32, of_other: u32| {
            let mut values = [0; MAX_SEATS];
            values[one] = of_one;
            values[other] = of_other;
            let settled = &pots.settle(&values)[..starting.len()];
            debug_assert_eq!(settled.iter().sum::<u64>(), starting.iter().sum::<u64>());
            let after = settled_equities(starting, settled, start.button, &payouts);
            [one, other].map(|seat| (after[seat] - before[seat]) / unit[seat])
        };
        let [won, tied, lost] = if pots.live[one] && pots.live[other] {
            [worth(2, 1), worth(1, 1), worth(1, 2)]
        } else {
            [worth(1, 1); 3]
        };
        End([[won[0], tied[0], lost[0]], [lost[1], tied[1], won[1]]])
    }
}

/// Whether two players see the same, but for their cards and for who took each decision.
fn same(one: &Observation, other: &Observation) -> bool {
    let mut one = one.clone();
    one.hero_hole_cards = other.hero_hole_cards;
    let records = one.action_history.iter_mut().zip(&other.action_history);
    for (record, other) in records {
        record
            .decision_model_hash
            .clone_from(&other.decision_model_hash);
        record.decision_latency_micros = other.decision_latency_micros;
    }
    one == *other
}
