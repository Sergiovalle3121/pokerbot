/** Client of the local engine. Nothing here leaves this computer. */

import type {
  ActionKind,
  AgentSelection,
  CompletedTournamentView,
  EvaluationSummary,
  FriendsTable,
  ModelStatus,
  TableHost,
  TournamentView,
} from "./types";

const HOST = "127.0.0.1:3030";
const CONNECT_TIMEOUT = 4_000;
const REQUEST_TIMEOUT = 20_000;
/** A local evaluation plays up to a hundred complete tournaments. */
const EVALUATION_TIMEOUT = 300_000;

interface LocalSession {
  accessToken: string;
  tokenType: "Bearer";
  websocketProtocol: string;
  allowedOrigin: string;
}

type ServerEvent =
  | { type: "snapshot"; tournament: TournamentView }
  | { type: "connected"; schemaVersion: number }
  | { type: "resync_required" };

/** The engine answered and said no, or did not answer at all (`code: null`). */
export class EngineError extends Error {
  code: string | null;

  constructor(message: string, code: string | null) {
    super(message);
    this.name = "EngineError";
    this.code = code;
  }
}

/** Nobody answers, or the engine was started again and asks for its new token:
 *  either way this connection is no use any more. */
export function connectionLost(reason: unknown): reason is EngineError {
  return reason instanceof EngineError && (reason.code === null || reason.code === "bearer_required");
}

export interface NewGame {
  /** Names of the people at the table; empty for a tournament of bots. */
  people: string[];
  agent: AgentSelection;
}

async function request(path: string, timeout: number, init: RequestInit = {}): Promise<Response> {
  let response: Response;
  try {
    response = await fetch(`http://${HOST}${path}`, { ...init, signal: AbortSignal.timeout(timeout) });
  } catch (error) {
    const late = error instanceof DOMException && error.name === "TimeoutError";
    throw new EngineError(
      late ? "El motor tardó demasiado en responder." : "El motor no responde en este equipo.",
      null,
    );
  }
  if (response.ok) return response;
  const body = await response.json().catch(() => ({})) as { error?: string; code?: string };
  throw new EngineError(body.error ?? `Error HTTP ${response.status}`, body.code ?? "http_error");
}

export class EngineClient {
  private readonly session: LocalSession;

  private constructor(session: LocalSession) {
    this.session = session;
  }

  static async connect(): Promise<EngineClient> {
    await request("/api/health", CONNECT_TIMEOUT);
    const response = await request("/api/session", CONNECT_TIMEOUT);
    return new EngineClient(await response.json() as LocalSession);
  }

  private get(path: string): Promise<Response> {
    return request(path, REQUEST_TIMEOUT, {
      headers: { authorization: `Bearer ${this.session.accessToken}` },
    });
  }

  private post(path: string, body: object, timeout = REQUEST_TIMEOUT): Promise<Response> {
    return request(path, timeout, {
      method: "POST",
      headers: {
        authorization: `Bearer ${this.session.accessToken}`,
        "content-type": "application/json",
      },
      body: JSON.stringify(body),
    });
  }

  async model(): Promise<ModelStatus> {
    return await (await this.get("/api/models/onnx")).json() as ModelStatus;
  }

  /** The table that friends join from their own devices. Only then does the
   *  engine answer anyone but this computer. */
  readonly friends: TableHost | null = {
    status: () => this.friendsTable(this.get("/api/friends")),
    open: ({ people, agent, turnSeconds }) =>
      this.friendsTable(this.post("/api/friends", { players: people, agent, turnSeconds })),
    start: () => this.friendsTable(this.post("/api/friends/start", {})),
    close: () => this.friendsTable(this.post("/api/friends/close", {})),
  };

  private async friendsTable(response: Promise<Response>): Promise<FriendsTable | null> {
    return (await (await response).json() as { table: FriendsTable | null }).table;
  }

  async create({ people, agent }: NewGame): Promise<TournamentView> {
    const response = await this.post("/api/tournaments", people.length > 0
      ? { mode: "human", agent, players: people }
      : { mode: "auto", agent });
    return await response.json() as TournamentView;
  }

  async tournament(id: string): Promise<TournamentView> {
    return await (await this.get(`/api/tournaments/${encodeURIComponent(id)}`)).json() as TournamentView;
  }

  /** The revision makes the engine refuse a move meant for an earlier decision. */
  async act(game: TournamentView, kind: ActionKind, raiseTo: number): Promise<TournamentView> {
    const response = await this.post(`/api/tournaments/${encodeURIComponent(game.tournamentId)}/actions`, {
      kind,
      expectedRevision: game.decisionRevision,
      ...(kind === "raise" ? { raiseTo } : {}),
    });
    return await response.json() as TournamentView;
  }

  async evaluate(agent: AgentSelection, tournaments: number): Promise<EvaluationSummary> {
    const body = { agent, tournaments, seed: 20260817, bootstrapIterations: 2000 };
    return await (await this.post("/api/evaluations", body, EVALUATION_TIMEOUT)).json() as EvaluationSummary;
  }

  async replays(): Promise<CompletedTournamentView[]> {
    return await (await this.get("/api/tournaments")).json() as CompletedTournamentView[];
  }

  /** As text: parsing it would round u64 seeds above Number.MAX_SAFE_INTEGER. */
  async replayText(id: string): Promise<string> {
    return await (await this.get(`/api/tournaments/${encodeURIComponent(id)}/replay`)).text();
  }

  /** Calls back with every new state of a tournament until the result is called. */
  watch(id: string, onSnapshot: (game: TournamentView) => void): () => void {
    const socket = new WebSocket(
      `ws://${HOST}/ws?tournamentId=${encodeURIComponent(id)}`,
      ["pokerlab.v1", this.session.websocketProtocol],
    );
    socket.onmessage = (message) => {
      let event: ServerEvent;
      try {
        event = JSON.parse(String(message.data)) as ServerEvent;
      } catch {
        return; // The HTTP answers are what counts; these events are optional.
      }
      if (event.type === "snapshot" && event.tournament.tournamentId === id) onSnapshot(event.tournament);
    };
    return () => socket.close();
  }
}
