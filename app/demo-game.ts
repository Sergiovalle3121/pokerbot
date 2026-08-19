import { SNG6_CONFIG } from "./config";
import type {
  ActionKind,
  ActionLog,
  Card,
  EvaluationSummary,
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

export function createDemoTournament(mode: TournamentView["mode"] = "human", suppliedSeed?: string): TournamentView {
  const seed = suppliedSeed || "local-" + Date.now().toString(36);
  const deck = shuffledDeck(seed);
  const humanSeat = mode === "human" ? 4 : null;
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
  seats[1].stack -= 10;
  seats[1].bet = 10;
  seats[1].lastAction = "Ciega pequeña";
  seats[2].stack -= 20;
  seats[2].bet = 20;
  seats[2].lastAction = "Ciega grande";

  return {
    schemaVersion: 1,
    tournamentId: "demo-" + hashSeed(seed).toString(16),
    rulesetId: SNG6_CONFIG.id,
    seed,
    mode,
    decisionRevision: 0,
    handIndex: 1,
    levelIndex: 0,
    street: "preflop",
    buttonSeat: 0,
    actingSeat: humanSeat,
    pot: 30,
    board: [],
    seats: seats.map((seat) => seat.seat === 3 ? { ...seat, status: "folded", lastAction: "Fold" } : seat),
    heroSeat: humanSeat,
    legalActions: mode === "human"
      ? { canFold: true, canCheckCall: true, canRaise: true, canAllIn: true, callAmount: 20, minRaiseTo: 40, maxRaiseTo: 1500 }
      : null,
    logs: [
      entry(1, "Atlas se retira"),
      entry(1, "Nova publica ciega grande 20"),
      entry(1, "Vega publica ciega pequeña 10"),
      entry(1, "Torneo creado · semilla " + seed),
    ],
    completed: false,
    message: mode === "human" ? "Tu turno" : "Simulación automática lista",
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
    seats[heroSeat] = { ...hero, status: "folded", lastAction: "Fold" };
    const deck = shuffledDeck(current.seed + "-" + current.handIndex);
    return settleShowdown({
      ...current,
      decisionRevision,
      seats,
      board: deck.slice(12, 17),
      street: "river",
      logs: [entry(current.handIndex, "Tú te retiras", "warning"), ...current.logs],
    });
  }

  if (kind === "check_call") {
    contribution = Math.min(current.legalActions.callAmount, hero.stack);
    actionText = contribution > 0 ? "Tú igualas " + contribution : "Tú pasas";
  } else {
    const target = kind === "all_in"
      ? hero.bet + hero.stack
      : Math.max(current.legalActions.minRaiseTo, Math.min(raiseTo ?? current.legalActions.minRaiseTo, current.legalActions.maxRaiseTo));
    contribution = Math.min(hero.stack, Math.max(0, target - hero.bet));
    actionText = kind === "all_in" ? "Tú vas all-in por " + contribution : "Tú subes a " + target;
  }

  seats[heroSeat] = {
    ...hero,
    stack: hero.stack - contribution,
    bet: hero.bet + contribution,
    status: contribution === hero.stack && contribution > 0 ? "all-in" : "active",
    lastAction: kind === "check_call" ? (contribution ? "Call" : "Check") : (kind === "all_in" ? "All-in" : "Raise"),
  };

  const botSeat = current.street === "preflop" ? 5 : 1;
  const bot = seats[botSeat];
  const botCall = Math.min(bot.stack, Math.max(0, contribution - bot.bet));
  seats[botSeat] = {
    ...bot,
    stack: bot.stack - botCall,
    bet: bot.bet + botCall,
    status: botCall === bot.stack && botCall > 0 ? "all-in" : bot.status,
    lastAction: botCall > 0 ? "Call" : "Check",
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

export function runDemoEvaluation(seed: string, tournaments = 5000): EvaluationSummary {
  const random = randomFactory(seed + "-evaluation");
  let first = 0;
  let cash = 0;
  let placeTotal = 0;
  let payoutTotal = 0;
  for (let index = 0; index < tournaments; index += 1) {
    const strength = (random() + random() + random()) / 3;
    const place = strength > 0.78 ? 1 : strength > 0.61 ? 2 : 3 + Math.floor(random() * 4);
    placeTotal += place;
    if (place === 1) { first += 1; cash += 1; payoutTotal += 390; }
    else if (place === 2) { cash += 1; payoutTotal += 210; }
  }
  const roi = payoutTotal / (tournaments * SNG6_CONFIG.buyIn) - 1;
  const halfWidth = 1.96 * Math.sqrt(Math.max(0.0001, (1 + Math.abs(roi)) / tournaments));
  return {
    tournaments,
    roi,
    roiLow: roi - halfWidth,
    roiHigh: roi + halfWidth,
    firstRate: first / tournaments,
    cashRate: cash / tournaments,
    avgPlace: placeTotal / tournaments,
    status: "experimental",
  };
}
