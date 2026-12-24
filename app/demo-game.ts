import { SNG6_CONFIG } from "./config";
import type {
  ActionKind,
  ActionLog,
  Card,
  SeatView,
  Street,
  TournamentView,
} from "./types";

const RANKS = ["2", "3", "4", "5", "6", "7", "8", "9", "10", "J", "Q", "K", "A"];
const SUITS: Card["suit"][] = ["♠", "♥", "♦", "♣"];
const BOT_NAMES = ["Atlas", "Vega", "Nova", "Orion", "Lyra"];

function hashSeed(seed: string): number {
  let value = 2166136261;
  for (const char of seed) {
    value ^= char.charCodeAt(0);
    value = Math.imul(value, 16777619);
  }
  return value >>> 0;
}

function randomFactory(seed: string) {
  let state = hashSeed(seed) || 1;
  return () => {
    state += 0x6d2b79f5;
    let value = state;
    value = Math.imul(value ^ (value >>> 15), value | 1);
    value ^= value + Math.imul(value ^ (value >>> 7), value | 61);
    return ((value ^ (value >>> 14)) >>> 0) / 4294967296;
  };
}

function shuffledDeck(seed: string): Card[] {
  const random = randomFactory(seed);
  const deck = SUITS.flatMap((suit) => RANKS.map((rank) => ({ rank, suit })));
  for (let index = deck.length - 1; index > 0; index -= 1) {
    const target = Math.floor(random() * (index + 1));
    [deck[index], deck[target]] = [deck[target], deck[index]];
  }
  return deck;
}

function entry(hand: number, text: string, tone: ActionLog["tone"] = "normal"): ActionLog {
  return { id: hand + "-" + Date.now() + "-" + Math.random(), hand, text, tone };
}

function nextStreet(street: Street): Street {
  if (street === "preflop") return "flop";
  if (street === "flop") return "turn";
  if (street === "turn") return "river";
  return "showdown";
}

function revealCount(street: Street): number {
  if (street === "flop") return 3;
  if (street === "turn" || street === "river") return 1;
  return 0;
}

function rankScore(cards: Card[]): number {
  return cards.reduce((score, card) => score + RANKS.indexOf(card.rank) + 2, 0);
}

function settleShowdown(state: TournamentView): TournamentView {
  const active = state.seats.filter((seat) => seat.status === "active" || seat.status === "all-in");
  const hero = active.find((seat) => seat.isHuman);
  const heroScore = hero?.cards ? rankScore([...hero.cards, ...state.board]) : -1;
  const random = randomFactory(state.seed + "-showdown-" + state.handIndex);
  const botScores = active
    .filter((seat) => !seat.isHuman)
    .map((seat) => ({ seat, score: 28 + Math.floor(random() * 42) }));
  const bestBot = botScores.sort((a, b) => b.score - a.score)[0];
  const winner = hero && heroScore >= (bestBot?.score ?? -1) ? hero : bestBot?.seat ?? hero;
  if (!winner) return state;

  const seats = state.seats.map((seat) => seat.seat === winner.seat
    ? { ...seat, stack: seat.stack + state.pot, lastAction: "Gana el pozo" }
    : seat);
  return {
    ...state,
    street: "showdown",
    actingSeat: null,
    seats,
    pot: 0,
    legalActions: null,
    completed: true,
    message: winner.name + " gana la mano",
    logs: [entry(state.handIndex, winner.name + " gana el pozo de " + state.pot, "success"), ...state.logs],
  };
}

/** One hand with simplified rules, for looking around without the engine. */
export function createDemoHand(): TournamentView {
  const seed = "local-" + Date.now().toString(36);
  const deck = shuffledDeck(seed);
  const humanSeat = 4;
  let botIndex = 0;
  const seats: SeatView[] = Array.from({ length: 6 }, (_, seat) => {
    const isHuman = seat === humanSeat;
    return {
      seat,
      name: isHuman ? "Tú" : BOT_NAMES[botIndex++],
      stack: SNG6_CONFIG.startingStack,
      bet: 0,
      status: "active",
      isHuman,
      isDealer: seat === 0,
      cards: isHuman ? [deck[0], deck[1]] : undefined,
    };
  });
  seats[1] = { ...seats[1], stack: 1490, bet: 10, lastAction: "Ciega pequeña" };
  seats[2] = { ...seats[2], stack: 1480, bet: 20, lastAction: "Ciega grande" };
  seats[3] = { ...seats[3], status: "folded", lastAction: "Se retira" };

  return {
    schemaVersion: 1,
    tournamentId: "demo-" + hashSeed(seed).toString(16),
    rulesetId: SNG6_CONFIG.id,
    seed,
    mode: "human",
    decisionRevision: 0,
    handIndex: 1,
    levelIndex: 0,
    street: "preflop",
    buttonSeat: 0,
    actingSeat: humanSeat,
    pot: 30,
    board: [],
    seats,
    heroSeat: humanSeat,
    legalActions: { canFold: true, canCheckCall: true, canRaise: true, canAllIn: true, callAmount: 20, minRaiseTo: 40, maxRaiseTo: 1500 },
    logs: [
      entry(1, seats[3].name + " se retira"),
      entry(1, seats[2].name + " pone la ciega grande: 20"),
      entry(1, seats[1].name + " pone la ciega pequeña: 10"),
    ],
    completed: false,
    message: "Tu turno",
  };
}

export function applyDemoAction(
  current: TournamentView,
  kind: ActionKind,
  raiseTo?: number,
): TournamentView {
  if (current.completed || current.heroSeat === null || !current.legalActions) return current;
  const decisionRevision = current.decisionRevision + 1;
  const heroSeat = current.heroSeat;
  const hero = current.seats[heroSeat];
  let contribution = 0;
  let actionText = "";
  let seats = current.seats.map((seat) => ({ ...seat }));

  if (kind === "fold") {
    seats[heroSeat] = { ...hero, status: "folded", lastAction: "Se retira" };
    const deck = shuffledDeck(current.seed + "-" + current.handIndex);
    return settleShowdown({
      ...current,
      decisionRevision,
      seats,
      board: deck.slice(12, 17),
      street: "river",
      logs: [entry(current.handIndex, "Te retiras", "warning"), ...current.logs],
    });
  }

  if (kind === "check_call") {
    contribution = Math.min(current.legalActions.callAmount, hero.stack);
    actionText = contribution > 0 ? "Igualas " + contribution : "Pasas";
  } else {
    const target = kind === "all_in"
      ? hero.bet + hero.stack
      : Math.max(current.legalActions.minRaiseTo, Math.min(raiseTo ?? current.legalActions.minRaiseTo, current.legalActions.maxRaiseTo));
    contribution = Math.min(hero.stack, Math.max(0, target - hero.bet));
    actionText = kind === "all_in" ? "Vas all-in: " + target : "Subes a " + target;
  }

  seats[heroSeat] = {
    ...hero,
    stack: hero.stack - contribution,
    bet: hero.bet + contribution,
    status: contribution === hero.stack && contribution > 0 ? "all-in" : "active",
    lastAction: kind === "check_call" ? (contribution ? "Iguala" : "Pasa") : (kind === "all_in" ? "All-in" : "Sube"),
  };

  const botSeat = current.street === "preflop" ? 5 : 1;
  const bot = seats[botSeat];
  const botCall = Math.min(bot.stack, Math.max(0, contribution - bot.bet));
  seats[botSeat] = {
    ...bot,
    stack: bot.stack - botCall,
    bet: bot.bet + botCall,
    status: botCall === bot.stack && botCall > 0 ? "all-in" : bot.status,
    lastAction: botCall > 0 ? "Iguala" : "Pasa",
  };

  const pot = current.pot + contribution + botCall;
  const street = nextStreet(current.street);
  const deck = shuffledDeck(current.seed + "-" + current.handIndex);
  const board = [...current.board, ...deck.slice(12 + current.board.length, 12 + current.board.length + revealCount(street))];
  const logs = [
    entry(current.handIndex, bot.name + (botCall ? " iguala " + botCall : " pasa")),
    entry(current.handIndex, actionText),
    ...current.logs,
  ];

  if (street === "showdown" || seats[heroSeat].status === "all-in") {
    const completedBoard = [...board, ...deck.slice(12 + board.length, 17)];
    return settleShowdown({ ...current, decisionRevision, seats, pot, board: completedBoard, street: "river", logs });
  }

  seats = seats.map((seat) => ({ ...seat, bet: 0, lastAction: seat.status === "folded" ? seat.lastAction : undefined }));
  return {
    ...current,
    decisionRevision,
    seats,
    pot,
    board,
    street,
    logs: [entry(current.handIndex, "Comienza " + street), ...logs],
    legalActions: { canFold: true, canCheckCall: true, canRaise: true, canAllIn: true, callAmount: 0, minRaiseTo: 20, maxRaiseTo: seats[heroSeat].stack },
    message: "Tu turno",
  };
}
