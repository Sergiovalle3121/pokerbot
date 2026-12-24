export type Street = "preflop" | "flop" | "turn" | "river" | "showdown";
export type SeatStatus = "active" | "folded" | "all-in" | "out";
export type ActionKind = "fold" | "check_call" | "raise" | "all_in";

export type AgentSelection = "baseline" | "trained";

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
  /** Only the cards that the person at the screen may see. */
  cards?: Card[];
  lastAction?: string;
  place?: number;
  prize?: number;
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

/** Chips won in a hand, without the winner's own uncalled bet. */
export interface HandWinner {
  seat: number;
  amount: number;
  /** Name of the winning hand, when it had to be shown. */
  hand?: string;
}

export interface ShownHand {
  seat: number;
  cards: Card[];
  hand: string;
}

export interface Elimination {
  seat: number;
  place: number;
  prize: number;
}

export interface HandResult {
  /** Biggest winner first. */
  winners: HandWinner[];
  /** Empty when everyone but the winner folded. */
  shown: ShownHand[];
  eliminated: Elimination[];
}

/** One step of the game between two human decisions, to be played back. */
export interface TableFrame {
  handIndex: number;
  levelIndex: number;
  street: Street;
  buttonSeat: number;
  /** Seat whose action this frame shows; null for blinds, streets and results. */
  actingSeat: number | null;
  pot: number;
  board: Card[];
  seats: SeatView[];
  message: string;
  /** Log entries that are new in this frame, oldest first. */
  logs: ActionLog[];
  /** Present on the last frame of every hand. */
  result?: HandResult;
}

export interface TournamentView {
  schemaVersion: 1;
  tournamentId: string;
  rulesetId: TournamentConfig["id"];
  seed: string;
  mode: "human" | "auto";
  agentSelection?: AgentSelection;
  agentLabel?: string;
  /** Bot decisions taken by a scripted substitute because the model failed. */
  fallbackDecisions?: number;
  decisionRevision: number;
  handIndex: number;
  levelIndex: number;
  street: Street;
  buttonSeat: number;
  actingSeat: number | null;
  pot: number;
  board: Card[];
  seats: SeatView[];
  /** The only person's seat, or the acting person's when there are several. */
  heroSeat: number | null;
  legalActions: LegalActions | null;
  /** Newest first. */
  logs: ActionLog[];
  completed: boolean;
  message: string;
  /** What happened since the previous human decision, oldest first. */
  frames?: TableFrame[];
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

export interface MeasuredResult {
  name: string;
  tournaments: number;
  roi: number;
  roiLow: number;
  roiHigh: number;
  firstRate: number;
  cashRate: number;
}

export interface EvaluationGroup {
  id: string;
  title: string;
  description: string;
  total: MeasuredResult | null;
  opponents: MeasuredResult[];
  /** Other players in the same tournaments, to compare against. */
  references: MeasuredResult[];
}

export interface ModelStatus {
  available: boolean;
  backend: string;
  agentId: string | null;
  modelSha256: string | null;
  manifestSha256: string | null;
  /** `trained_candidate`, the only one that the server loads. */
  artifactStatus: string | null;
  trained: boolean;
  /** `strong` only if the complete frozen protocol was passed. */
  strengthLabel: "experimental" | "strong";
  featureSchemaVersion: string;
  actionSchemaVersion: string;
  error: string | null;
  description?: string;
  /** Provenance from the manifest; every field may be missing. */
  training?: {
    decisions?: number;
    hands?: number;
    seconds?: number;
    iterations?: number;
    [key: string]: unknown;
  };
  evaluation?: {
    strengthLabel: "experimental" | "strong";
    groups: EvaluationGroup[];
  };
}

/** The table that friends join from their own devices, as its owner sees it. */
export interface SeatLink {
  /** Address of this computer in one of its networks. */
  address: string;
  url: string;
  /** The link as a QR code: one text per row, `1` for a dark square. */
  qr: string[];
}

export interface InvitedPerson {
  seat: number;
  name: string;
  connected: boolean;
  /** Pages that have this seat's link open: more than one may be someone else's. */
  devices: number;
  /** Let a turn pass: the table plays for them until they are back. */
  away: boolean;
  /** One per network of this computer; none if it has no network. */
  links: SeatLink[];
  /** The same seat, opened from this computer. */
  local: string;
  stack: number;
  place?: number;
  prize?: number;
}

export interface FriendsTable {
  tableId: string;
  phase: "lobby" | "playing" | "finished" | "closed";
  rivals: AgentSelection;
  turnSeconds: number;
  people: InvitedPerson[];
  /** Every seat, without anybody's cards. */
  seats: SeatView[];
  handIndex: number;
  levelIndex: number;
  /** Whether the finished tournament is among the replays. */
  saved: boolean;
  /** Until the table closes by itself, while nobody is playing. */
  closesInSeconds?: number;
}

export interface NewTable {
  people: string[];
  agent: AgentSelection;
  turnSeconds: number;
}

/** What the owner does with the table for friends. Each answer is the table
 *  as it is then, or null if none is open. */
export interface TableHost {
  status(): Promise<FriendsTable | null>;
  open(table: NewTable): Promise<FriendsTable | null>;
  start(): Promise<FriendsTable | null>;
  close(): Promise<FriendsTable | null>;
}
