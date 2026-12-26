//! People that the bot may have in front, as a few rules about what a network sees.
//!
//! They are those of `training/pokerlab_training/selfplay/people.py`, which says who they are
//! and where their numbers come from. Here are only the ones that a plan copies, and a test of
//! that folder compares what both do.

mod table;

use super::{Hands, ACTION_COUNT, CHECK_OR_CALL, FEATURE_COUNT};
use poker_policy::features::{feature_names, legal_in, CARD_FEATURES, FOLD};
use std::sync::OnceLock;

pub use table::{ByTable, TABLES};

const CALL: usize = CHECK_OR_CALL;
const SMALLEST: usize = 2;
const HALF: usize = 4;
const MOST_OF_IT: usize = 5;
const POT: usize = 6;
const HALF_MORE: usize = 7;
const ALL_IN: usize = 9;

const FLOP: usize = 1;
const RIVER: usize = 3;
/// As in `poker_policy::features`.
const STACK_KNOTS: [f32; 12] = [
    0.0, 1.0, 2.5, 4.0, 6.0, 9.0, 13.0, 18.0, 25.0, 40.0, 75.0, 200.0,
];

/// What the normal one wants of a hand to call, to raise and to raise again.
const ENTERS: i32 = 410;
const RAISES: i32 = 480;
const AGAIN: i32 = 610;
/// How often it folds a pair of its own to a bet, by street, and twice as often to a big one.
const FOLDS: [f32; 4] = [0.0, 0.10, 0.25, 0.35];
/// How often it folds everything else, by street, and when it is a big one.
const GIVES_UP: [f32; 4] = [0.0, 0.62, 0.78, 0.90];
const TO_BIG_ONES: [f32; 4] = [0.0, 0.80, 0.92, 0.98];
/// The share of the pot that anybody pays before the flop with any hand, and the same for
/// whoever has raised already.
const CHEAP: f32 = 0.12;
const INVESTED: f32 = 0.25;

/// Where the inputs are that they look at. Those with several values begin there.
struct Places {
    street: usize,
    raises: usize,
    to_call: usize,
    pot_odds: usize,
    share_of_stack: usize,
    stack: usize,
    put: usize,
    preflop: usize,
    beats: usize,
    made: usize,
    pair_kind: usize,
    board_ranks: usize,
    paired_ranks: usize,
    main_suit: usize,
    hole_high: usize,
    hole_low: usize,
    hole_pair: usize,
    flush_draw: usize,
    straight_draw: usize,
    leads: usize,
    raised: [usize; 4],
    /// How long the bot has known the first of the others.
    known: usize,
}

fn places() -> &'static Places {
    static PLACES: OnceLock<Places> = OnceLock::new();
    PLACES.get_or_init(|| {
        let all = |wanted: &str| {
            let named = feature_names().iter().enumerate();
            let found = named.filter(|(_, name)| *name == wanted);
            found.map(|(place, _)| place).collect::<Vec<_>>()
        };
        let first = |name: &str| all(name)[0];
        Places {
            street: first("street[0]"),
            raises: first("raises_this_street[0]"),
            to_call: first("to_call_log[0]"),
            pot_odds: first("pot_odds[0]"),
            share_of_stack: first("call_share_of_stack[0]"),
            stack: first("stack[0]"),
            put: first("total_contribution_log[0]"),
            preflop: first("preflop_strength[0]"),
            beats: first("strength[0]"),
            made: first("made_hand[0]"),
            pair_kind: first("pair_kind[0]"),
            board_ranks: first("board_ranks[0]"),
            paired_ranks: first("board_paired_ranks[0]"),
            main_suit: first("board_main_suit[5]"),
            hole_high: first("hole_high[0]"),
            hole_low: first("hole_low[0]"),
            hole_pair: first("hole_pair[0]"),
            flush_draw: first("flush_draw[0]"),
            straight_draw: first("straight_draw[2]"),
            leads: first("hero_has_initiative[0]"),
            raised: all("hero_raised[0]").try_into().expect("four streets"),
            known: first("rival_read[7]"),
        }
    })
}

/// What a network sees in a decision, by its meaning.
#[derive(Clone, Copy, Debug)]
pub struct Look {
    legal: [bool; ACTION_COUNT],
    street: usize,
    /// Bets and raises on this street, three at most.
    raises: usize,
    /// There is nothing to call.
    free: bool,
    /// What there is to call, in the pots that there were before it, and in this one.
    bet: f32,
    price: f32,
    /// It costs so much of what it has left, in 255 parts.
    dear: u8,
    /// In big blinds, what it has left and what it has put in this hand.
    stack: f32,
    put: f32,
    /// How good a starting hand is, from 0 to 1,020.
    worth: i32,
    /// The share of all the starting hands that it beats, in 255 parts.
    rank: i32,
    /// The share of all the hands that this one beats with this board.
    beats: f32,
    /// It has at least a pair with one of its own cards.
    own: bool,
    /// It is one card away from a flush, or from a straight in two ways.
    draw: bool,
    /// It made the last bet or raise of the streets before this one.
    leads: bool,
    /// It has bet or raised on this street.
    raised: bool,
    /// It has known the others for more than 25 hands.
    late: bool,
}

/// The first of the largest ones, which is the only one that is not zero.
fn which(several: &[u8]) -> usize {
    let most = several.iter().max().expect("there are some");
    several.iter().position(|value| value == most).unwrap_or(0)
}

impl Look {
    pub fn new(row: &[u8; FEATURE_COUNT]) -> Self {
        let at = places();
        let set = |place: usize| row[place] > 0;
        let share = |place: usize| f32::from(row[place]) / 255.0;
        let street = which(&row[at.street..][..4]);
        let odds = share(at.pot_odds);
        let strength = |place: usize| i32::from(row[at.preflop + place]);
        let stack = STACK_KNOTS.iter().enumerate();
        let beats = share(at.beats);
        Self {
            legal: legal_in(row),
            street,
            raises: which(&row[at.raises..][..4]),
            free: !set(at.to_call),
            bet: odds / (1.0 - 2.0 * odds).max(0.004),
            price: odds,
            dear: row[at.share_of_stack],
            stack: stack
                .map(|(place, knot)| share(at.stack + place) * knot)
                .sum(),
            put: libm::expm1f(share(at.put) * libm::logf(451.0)),
            worth: 2 * strength(0) + strength(5) + strength(8),
            rank: strength(0),
            beats,
            own: street >= FLOP && has_its_own(row, street, beats),
            draw: set(at.flush_draw) || set(at.straight_draw),
            leads: set(at.leads),
            raised: set(at.raised[street]),
            late: row[at.known] >= 159,
        }
    }

    /// The same decision with the cards that somebody has in another one, on the same board.
    pub(super) fn holding(self, cards: &Look) -> Self {
        Self {
            worth: cards.worth,
            rank: cards.rank,
            beats: cards.beats,
            own: cards.own,
            draw: cards.draw,
            ..self
        }
    }

    fn legal(&self, action: usize) -> bool {
        self.legal[action]
    }

    /// The raise that is meant by an action: the nearest smaller one that is legal, or the
    /// smallest one of all, or a call if there is none.
    fn size(&self, wanted: usize) -> usize {
        let smaller = (SMALLEST..=wanted).rev().find(|action| self.legal(*action));
        let larger = || (wanted + 1..ACTION_COUNT).find(|action| self.legal(*action));
        smaller.or_else(larger).unwrap_or(CALL)
    }

    /// What somebody does who wants to do this.
    fn meant(&self, action: usize) -> usize {
        match action {
            FOLD if self.legal(FOLD) => FOLD,
            FOLD | CALL => CALL,
            _ => self.size(action),
        }
    }

    /// It costs a third of what it has left.
    fn is_dear(&self) -> bool {
        f32::from(self.dear) >= 0.35 * 255.0
    }

    /// How often the normal one folds to this bet when it has nothing, and somebody who folds
    /// so many times as often: but big bets are the same for both.
    fn given_up(&self, folds: f32) -> f32 {
        let big = self.bet >= 0.9 || f32::from(self.dear) >= 0.5 * 255.0;
        if big {
            TO_BIG_ONES[self.street]
        } else {
            GIVES_UP[self.street] * folds
        }
    }
}

/// Whether it has at least a pair with one of its own cards, after the flop.
fn has_its_own(row: &[u8; FEATURE_COUNT], street: usize, beats: f32) -> bool {
    let at = places();
    let set = |place: usize| row[place] > 0;
    if row[at.pair_kind..][..6].iter().any(|value| *value > 0) {
        return true;
    }
    let made = which(&row[at.made..][..9]);
    if made < 2 {
        return false;
    }
    let ranks: [bool; 13] = std::array::from_fn(|rank| set(at.board_ranks + rank));
    let paired: [bool; 13] = std::array::from_fn(|rank| set(at.paired_ranks + rank));
    let many = |places: &[bool]| places.iter().filter(|there| **there).count();
    let (pairs, missing) = (many(&paired), street + 2 - many(&ranks));
    // The ace is also below the two.
    let straight = (0..10).any(|low| (low..low + 5).all(|place| ranks[(place + 12) % 13]));
    // What the board is by itself, from how often its ranks come out.
    let board = match (pairs, missing) {
        (1, 3) => 7,
        (2, 3) => 6,
        _ if set(at.main_suit) => 5,
        _ if straight => 4,
        (1, 2) => 3,
        (2, 2) => 2,
        (1, 1) => 1,
        _ => 0,
    };
    // Whoever only has a straight or more of the board ties with almost everybody.
    if made > board || made == board && board >= 4 && beats > 0.55 {
        return true;
    }
    if made != 2 || board != 2 {
        return false;
    }
    // On a board with two pairs, a better one of its own.
    let card = |start: usize| which(&row[start..][..13]);
    let (high, low) = (card(at.hole_high), card(at.hole_low));
    let lower = paired.iter().position(|there| *there).unwrap_or(13);
    let hit = |card: usize| ranks[card] && !paired[card] && card > lower;
    hit(high) || hit(low) || set(at.hole_pair) && high > lower
}

/// What somebody does in a decision. The first rule about it counts, and what one does only
/// now and then leaves the rest of the time to the next ones.
struct Rules<'a> {
    look: &'a Look,
    left: f32,
    chances: [f32; ACTION_COUNT],
}

impl<'a> Rules<'a> {
    fn new(look: &'a Look) -> Self {
        Self {
            look,
            left: 1.0,
            chances: [0.0; ACTION_COUNT],
        }
    }

    fn sometimes(&mut self, here: bool, action: usize, often: f32) {
        if !here {
            return;
        }
        let share = self.left * often;
        self.chances[self.look.meant(action)] += share;
        self.left -= share;
    }

    fn when(&mut self, here: bool, action: usize) {
        self.sometimes(here, action, 1.0);
    }

    /// Whatever no rule is about is folded, or checked if that is free.
    fn finish(mut self) -> [f32; ACTION_COUNT] {
        self.when(true, FOLD);
        self.chances
    }

    /// Nobody folds what costs next to nothing.
    fn folds_before_the_flop(&mut self, here: bool) {
        let look = self.look;
        let cheap = look.price <= CHEAP || look.raised && look.price <= INVESTED;
        self.when(here && cheap, CALL);
        self.when(here, FOLD);
    }
}

fn bets_before_the_flop(rules: &mut Rules<'_>) {
    let look = rules.look;
    let (start, unraised) = (look.street == 0, look.raises == 0);
    let (short, dear) = (look.stack <= 10.0, look.is_dear());
    rules.when(start && short && unraised && look.worth >= 496, ALL_IN);
    rules.folds_before_the_flop(start && short && unraised);
    rules.when(start && !unraised && dear && look.worth >= 543, ALL_IN);
    rules.folds_before_the_flop(start && !unraised && dear);
    rules.when(start && unraised && look.worth >= RAISES, MOST_OF_IT);
    rules.when(start && unraised && look.worth >= ENTERS, CALL);
    rules.when(start && look.raises == 1 && look.worth >= AGAIN, POT);
    rules.when(start && look.raises == 1 && look.worth >= ENTERS + 20, CALL);
    rules.when(start && look.worth >= AGAIN, CALL);
    rules.folds_before_the_flop(start);
}

fn bets_first(rules: &mut Rules<'_>) {
    let look = rules.look;
    let free = look.street >= FLOP && look.free;
    rules.when(free && look.leads && look.beats >= 0.60, HALF);
    rules.sometimes(free && look.leads, HALF, 0.35);
    rules.when(free && look.beats >= 0.65, HALF);
    rules.sometimes(free && !look.leads, HALF, 0.12);
    rules.when(free, CALL);
}

/// `folds` makes it fold more or less often than a normal player.
fn answers_bets(rules: &mut Rules<'_>, folds: f32) {
    let look = rules.look;
    let faced = look.street >= FLOP && !look.free;
    let strong = faced && look.beats >= 0.85;
    rules.when(strong && !look.raised && look.raises == 1, POT);
    rules.when(strong, CALL);
    let big = 1.0 + f32::from(u8::from(look.bet >= 0.9));
    let doubt = FOLDS[look.street] * big * folds;
    rules.sometimes(faced && look.own, CALL, 1.0 - doubt);
    rules.when(faced && look.own, FOLD);
    rules.when(faced && look.draw && look.street < RIVER, CALL);
    rules.sometimes(faced, CALL, 1.0 - look.given_up(folds));
}

fn normal(rules: &mut Rules<'_>) {
    bets_before_the_flop(rules);
    bets_first(rules);
    answers_bets(rules, 1.0);
}

/// Folds whatever is neither a pair nor a draw, and does not bluff if it did not lead.
fn gives_up(rules: &mut Rules<'_>) {
    let look = rules.look;
    let later = look.street >= FLOP;
    let draw = look.draw && look.street < RIVER;
    let nothing = !look.own && !draw && look.beats < 0.85;
    rules.when(later && !look.free && nothing, FOLD);
    rules.when(later && look.free && !look.leads && look.beats < 0.65, CALL);
    normal(rules);
}

/// A normal player that enters the same hands and never raises before the flop.
fn only_calls(rules: &mut Rules<'_>) {
    let look = rules.look;
    let start = look.street == 0 && look.stack > 12.0;
    let enough = match look.raises {
        0 => ENTERS,
        1 => ENTERS + 20,
        _ => AGAIN,
    };
    rules.when(start && look.worth >= enough, CALL);
    rules.folds_before_the_flop(start);
    normal(rules);
}

/// Bets one pot and a half on the river with the best hands and most of the worst ones.
fn bluffs(rules: &mut Rules<'_>) {
    let look = rules.look;
    let last = look.street == RIVER && look.free;
    rules.when(last && look.beats >= 0.90, HALF_MORE);
    rules.when(last && look.beats >= 0.75, HALF);
    rules.sometimes(last && look.beats < 0.40, HALF_MORE, 0.8);
    rules.when(last, CALL);
    normal(rules);
}

/// Plays most of its hands, bets the pot with anything and folds half as often.
fn goes_wild(rules: &mut Rules<'_>) {
    let look = rules.look;
    let start = look.street == 0;
    rules.when(start && look.stack <= 10.0 && look.worth >= 394, ALL_IN);
    rules.when(start && look.raises == 0 && look.worth >= 394, POT);
    rules.when(start && look.raises == 1 && look.worth >= 496, POT);
    rules.when(start && look.raises == 1 && look.worth >= 425, CALL);
    rules.when(start && look.raises >= 2 && look.worth >= 543, ALL_IN);
    // It does not leave a third of its chips there.
    let invested = 2.0 * look.put >= look.stack;
    rules.when(start && look.raises >= 2 && invested, CALL);
    rules.folds_before_the_flop(start);
    rules.when(look.free && look.beats >= 0.50, POT);
    rules.sometimes(look.free, POT, 0.60);
    rules.when(look.free, CALL);
    // The rest is an answer to a bet: half as many folds.
    answers_bets(rules, 0.5);
}

/// A normal player for 25 hands, and after that a wild one.
fn changes(rules: &mut Rules<'_>) {
    if rules.look.late {
        goes_wild(rules);
    } else {
        normal(rules);
    }
}

/// The normal one, but after the flop it folds a third of the times. Big bets are the same for
/// it when it has nothing.
fn hardly_folds(rules: &mut Rules<'_>) {
    bets_before_the_flop(rules);
    bets_first(rules);
    answers_bets(rules, 1.0 / 3.0);
}

/// Never raises before the flop, unless it is short and goes all in, waits on it with a good
/// hand and raises later.
fn traps(rules: &mut Rules<'_>) {
    let look = rules.look;
    let start = look.street == 0;
    let short = start && look.stack <= 8.0;
    rules.when(short && look.rank >= 142, ALL_IN);
    rules.folds_before_the_flop(short);
    let enough = match look.raises {
        0 => 131,
        1 => 142,
        _ => 155,
    };
    rules.when(start && look.rank >= enough, CALL);
    rules.folds_before_the_flop(start);
    let later = look.street > FLOP && look.beats >= 0.80;
    rules.when(look.street == FLOP && look.beats >= 0.70, CALL);
    rules.when(later && look.raises < 2, POT);
    rules.when(later || look.free, CALL);
    rules.when(look.beats >= 0.50 && look.bet <= 0.75 + 0.02, CALL);
    rules.when(look.draw && look.street < RIVER, CALL);
}

/// Somebody drawn at random among the many ways that there are to play without knowing how:
/// see `anyone` in `people.py`, which says what the numbers are.
#[derive(Clone, Debug, PartialEq)]
pub struct Drawn {
    pub enters: f64,
    pub raises: f64,
    pub pays: f64,
    pub again: f64,
    pub pushes: f64,
    pub good: f64,
    pub often: f64,
    pub bluffs: f64,
    pub waits: bool,
    pub size: usize,
    pub last: usize,
    pub strong: f64,
    pub doubt: f64,
    pub with_nothing: f64,
}

impl Drawn {
    pub const NUMBERS: usize = 14;

    /// From all of them, in that order. `None` if nobody can play like that.
    pub fn new(numbers: [f64; Self::NUMBERS]) -> Option<Self> {
        let [enters, raises, pays, again, pushes, ..] = numbers;
        let [.., good, often, bluffs, waits, size, last, strong, doubt, with_nothing] = numbers;
        let (sizes, shares) = (SMALLEST as f64..ACTION_COUNT as f64, 0.0..=1.0);
        let possible = numbers.iter().all(|number| number.is_finite())
            && [size, last].iter().all(|size| sizes.contains(size))
            && [often, bluffs].iter().all(|often| shares.contains(often))
            && [doubt, with_nothing].iter().all(|times| *times >= 0.0);
        possible.then_some(Self {
            enters,
            raises,
            pays,
            again,
            pushes,
            good,
            often,
            bluffs,
            waits: waits != 0.0,
            size: size as usize,
            last: last as usize,
            strong,
            doubt,
            with_nothing,
        })
    }
}

fn drawn(rules: &mut Rules<'_>, of: &Drawn) {
    let look = rules.look;
    let (start, unraised) = (look.street == 0, look.raises == 0);
    let worth = |wanted: f64| look.worth as f32 >= wanted as f32;
    let pushed = look.stack <= 10.0 || look.is_dear() && !unraised;
    rules.when(start && pushed && worth(of.pushes), ALL_IN);
    rules.folds_before_the_flop(start && pushed);
    rules.when(start && unraised && worth(of.raises), MOST_OF_IT);
    rules.when(start && unraised && worth(of.enters), CALL);
    rules.when(start && look.raises == 1 && worth(of.again), POT);
    rules.when(start && look.raises == 1 && worth(of.pays), CALL);
    rules.when(start && worth(of.pays + 90.0), CALL);
    rules.folds_before_the_flop(start);
    let bet = if look.street == RIVER {
        of.last
    } else {
        of.size
    };
    let free = look.free && !(of.waits && look.street == FLOP);
    let good = look.beats >= of.good as f32;
    rules.sometimes(free && good, bet, of.often as f32);
    rules.sometimes(free && !good, bet, of.bluffs as f32);
    rules.when(look.free, CALL);
    let strong = look.beats >= of.strong as f32;
    rules.when(strong && !look.raised && look.raises == 1, POT);
    rules.when(look.beats >= 0.9, CALL);
    let big = 1.0 + f32::from(u8::from(look.bet >= 0.9));
    let folds = (FOLDS[look.street] * big * of.doubt as f32).min(1.0);
    rules.sometimes(look.own, CALL, 1.0 - folds);
    rules.when(look.own, FOLD);
    rules.when(look.draw && look.street < RIVER, CALL);
    let pays = of.with_nothing as f32 * (1.0 - look.given_up(1.0));
    rules.sometimes(look.street >= FLOP, CALL, pays.min(1.0));
}

/// Somebody that a plan may copy.
#[derive(Clone, Debug, PartialEq)]
pub enum Person {
    Normal,
    GivesUp,
    OnlyCalls,
    Bluffs,
    Changes,
    Wild,
    HardlyFolds,
    Traps,
    /// One of those of [`TABLES`].
    ByTable(&'static ByTable),
    Drawn(Drawn),
    /// One of them for whoever does not know it so well: see [`roughly`].
    Roughly(Box<Person>),
}

/// For whoever does not look at how large it is, all the raises are the same but going all in.
fn kind(action: usize) -> usize {
    match action {
        FOLD | CALL | ALL_IN => action,
        _ => SMALLEST,
    }
}

/// How often somebody who is not that well known does anything at all.
const DOUBT: f32 = 0.1;

/// Of what somebody does before the river only what kind of thing it is counts, and now and
/// then it does anything. So somebody who is not quite like it could have brought the same
/// hands.
fn roughly(look: &Look, chances: [f32; ACTION_COUNT]) -> [f32; ACTION_COUNT] {
    let (mut often, mut many) = ([0.0f32; ACTION_COUNT], [0.0f32; ACTION_COUNT]);
    for (action, chance) in chances.into_iter().enumerate() {
        often[kind(action)] += chance;
        many[kind(action)] += f32::from(u8::from(look.legal(action)));
    }
    let kinds = many.iter().filter(|many| **many > 0.0).count() as f32;
    std::array::from_fn(|action| {
        let of = kind(action);
        if look.legal(action) {
            ((1.0 - DOUBT) * often[of] + DOUBT / kinds) / many[of]
        } else {
            0.0
        }
    })
}

impl Person {
    /// The one that has this name in `people.py`.
    pub fn named(name: &str) -> Option<Self> {
        Self::by_rules(name).or_else(|| ByTable::named(name).map(Self::ByTable))
    }

    fn by_rules(name: &str) -> Option<Self> {
        Some(match name {
            "normal" => Self::Normal,
            "se rinde" => Self::GivesUp,
            "solo paga" => Self::OnlyCalls,
            "farolero" => Self::Bluffs,
            "cambia" => Self::Changes,
            "loca" => Self::Wild,
            "casi no se retira" => Self::HardlyFolds,
            "tramposo" => Self::Traps,
            _ => return None,
        })
    }

    /// How likely it is to do each of the things that a network could do.
    pub fn answer(&self, look: &Look) -> [f32; ACTION_COUNT] {
        let mut rules = Rules::new(look);
        match self {
            Self::Normal => normal(&mut rules),
            Self::GivesUp => gives_up(&mut rules),
            Self::OnlyCalls => only_calls(&mut rules),
            Self::Bluffs => bluffs(&mut rules),
            Self::Changes => changes(&mut rules),
            Self::Wild => goes_wild(&mut rules),
            Self::HardlyFolds => hardly_folds(&mut rules),
            Self::Traps => traps(&mut rules),
            Self::ByTable(of) => return of.answer(look),
            Self::Drawn(of) => drawn(&mut rules, of),
            Self::Roughly(who) if look.street < RIVER => return roughly(look, who.answer(look)),
            Self::Roughly(who) => return who.answer(look),
        }
        rules.finish()
    }

    /// The same in a decision with each of these hands.
    pub(super) fn with_each(
        &self,
        features: &[u8; FEATURE_COUNT],
        hands: &Hands,
    ) -> Vec<[f32; ACTION_COUNT]> {
        let mut row = *features;
        let inputs = hands.inputs.iter();
        let each = inputs.map(|input| {
            row[CARD_FEATURES].copy_from_slice(input);
            self.answer(&Look::new(&row))
        });
        each.collect()
    }
}

#[cfg(test)]
pub(crate) mod tests {
    use super::*;
    use crate::tests::played;
    use poker_policy::features::encode;
    use poker_policy::memory::TableMemory;

    /// One of many who are not alike.
    pub(crate) fn somebody(number: u32) -> Person {
        let more = f64::from(number);
        Person::Drawn(Drawn {
            enters: 340.0 + 30.0 * more,
            raises: 400.0 + 60.0 * more,
            pays: 380.0 + 40.0 * more,
            again: 600.0,
            pushes: 500.0,
            good: 0.5 + 0.05 * more,
            often: 0.9,
            bluffs: 0.1 * more,
            waits: number % 2 == 1,
            size: [HALF, POT][number as usize % 2],
            last: [HALF_MORE, MOST_OF_IT][number as usize % 2],
            strong: 0.8,
            doubt: 0.5 * more,
            with_nothing: 0.4 * more,
        })
    }

    /// The rules are compared with those of Python in the tests of that folder. Here, that
    /// whatever comes out is something that can be done.
    #[test]
    fn everybody_does_something_that_is_legal() {
        let named = [
            "normal",
            "se rinde",
            "solo paga",
            "farolero",
            "cambia",
            "loca",
            "casi no se retira",
            "tramposo",
            "gente real",
        ];
        let named = named.map(|name| Person::named(name).unwrap());
        let rough = Person::Roughly(Box::new(Person::Traps));
        let people = named.into_iter().chain((0..6).map(somebody)).chain([rough]);
        let people: Vec<Person> = people.collect();
        assert_eq!(Person::named("nadie"), None);
        let (mut seen, mut kinds) = (0, vec![[0.0; ACTION_COUNT]; people.len()]);
        for found in played(&[1_500; 6], 30, 30) {
            let game = found.game;
            let now = game.observation(game.current_actor().unwrap()).unwrap();
            let mut row = [0; FEATURE_COUNT];
            encode(&now, &TableMemory::new(), &mut row).unwrap();
            let look = Look::new(&row);
            for (who, kinds) in people.iter().zip(&mut kinds) {
                let chances = who.answer(&look);
                assert!((chances.iter().sum::<f32>() - 1.0).abs() < 1e-6);
                for (action, chance) in chances.into_iter().enumerate() {
                    assert!(chance >= 0.0 && (chance == 0.0 || look.legal(action)));
                    kinds[action] += chance;
                }
            }
            seen += 1;
        }
        // They do not all do the same.
        assert!(
            seen >= 20 && kinds.windows(2).all(|two| two[0] != two[1]),
            "{kinds:?}"
        );
    }
}
