export type Street = "preflop" | "flop" | "turn" | "river" | "showdown";
export type SeatStatus = "active" | "folded" | "all-in" | "out";
export type ActionKind = "fold" | "check_call" | "raise" | "all_in";

export type AgentSelection = "baseline" | "tabular_mc" | "onnx_smoke";

export interface BlindLevel {
  smallBlind: number;
  bigBlind: number;
  ante: number;
  hands: number;
}

export interface TournamentConfig {
  schemaVersion: 1;
  id: "sng6_regular_65_35_v1";
  players: 6;
  startingStack: 1500;
  buyIn: 100;
  payouts: [390, 210];
  handsPerLevel: 12;
  blindLevels: BlindLevel[];
}

export interface Card {
  rank: string;
  suit: "♠" | "♥" | "♦" | "♣";
}

export interface SeatView {
  seat: number;
  name: string;
  stack: number;
  bet: number;
  status: SeatStatus;
  isHuman: boolean;
  isDealer: boolean;
  cards?: Card[];
  lastAction?: string;
  place?: number;
}

export interface ActionLog {
  id: string;
  hand: number;
  text: string;
  tone?: "normal" | "success" | "warning";
}

export interface LegalActions {
  canFold: boolean;
  canCheckCall: boolean;
  canRaise: boolean;
  canAllIn: boolean;
  callAmount: number;
  minRaiseTo: number;
  maxRaiseTo: number;
}

export interface TournamentView {
  schemaVersion: 1;
  tournamentId: string;
  rulesetId: TournamentConfig["id"];
  seed: string;
  mode: "human" | "auto";
  agentSelection?: AgentSelection;
  agentLabel?: string;
  decisionRevision: number;
  handIndex: number;
  levelIndex: number;
  street: Street;
  buttonSeat: number;
  actingSeat: number | null;
  pot: number;
  board: Card[];
  seats: SeatView[];
  heroSeat: number | null;
  legalActions: LegalActions | null;
  logs: ActionLog[];
  completed: boolean;
  message: string;
}

export interface EvaluationSummary {
  candidateAgentId?: string;
  tournaments: number;
  roi: number;
  roiLow: number;
  roiHigh: number;
  firstRate: number;
  cashRate: number;
  avgPlace: number;
  status: "not-run" | "experimental" | "strong";
}

export interface CompletedTournamentView {
  tournamentId: string;
  rulesetId: string;
  rulesetVersion: number;
  replayHash: string;
  startedAtUtc: string;
  completedAtUtc: string;
}
