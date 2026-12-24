/** The same client as the desktop page, with the engine inside this page: a worker
 *  runs it, compiled from the same source. Nothing leaves the browser. */

import type {
  ActionKind,
  AgentSelection,
  CompletedTournamentView,
  EvaluationSummary,
  ModelStatus,
  TableHost,
  TournamentView,
} from "../generated/app/types";
import modelStatus from "../generated/model.json";
import ENGINE_VERSION from "../generated/version.json";

/** The engine said no (`code`), or could not be loaded at all (`code: null`). */
export class EngineError extends Error {
  code: string | null;

  constructor(message: string, code: string | null) {
    super(message);
    this.name = "EngineError";
    this.code = code;
  }
}

export function connectionLost(reason: unknown): reason is EngineError {
  return reason instanceof EngineError && reason.code === null;
}

export interface NewGame {
  /** Names of the people at the table; empty for a tournament of bots. */
  people: string[];
  agent: AgentSelection;
}

/** The browser may refuse to keep anything: the page works without it. */
export const storage = {
  getItem(key: string): string | null {
    try { return localStorage.getItem(key); } catch { return null; }
  },
  setItem(key: string, value: string) {
    try { localStorage.setItem(key, value); } catch { /* It is forgotten on reload. */ }
  },
  removeItem(key: string) {
    try { localStorage.removeItem(key); } catch { /* Nothing was kept. */ }
  },
};

/** Everything needed to play a game again up to where it was: the same seed and
 *  the same moves give the same cards and the same answers of the bots, as long as
 *  the engine and the bot are the same too. */
interface SavedGame {
  id: string;
  engine: string;
  request: string;
  actions: string[];
}
const SAVED_MOVES = "pokerlab.moves";

const LOADING_FAILED = "No se pudieron cargar el motor y el bot. Revisa tu conexión.";

type Answer<T> = { value: T } | { refusal: { code: string; error: string } };

/** The engine with the bot inside, as the server sends it. */
async function download(): Promise<ArrayBuffer> {
  const response = await fetch("engine.wasm");
  if (!response.ok) throw new Error(`engine.wasm: ${response.status}`);
  return response.arrayBuffer();
}

class EngineWorker {
  private readonly worker: Worker;
  private readonly waiting = new Map<number, { resolve: (text: string) => void; reject: (reason: Error) => void }>();
  private count = 0;

  constructor(engine: ArrayBuffer) {
    this.worker = new Worker(new URL("./worker.js", import.meta.url), { type: "module" });
    this.worker.onmessage = ({ data }: MessageEvent<{ id: number; text?: string; error?: string }>) => {
      const waiting = this.waiting.get(data.id);
      this.waiting.delete(data.id);
      if (data.text === undefined) waiting?.reject(new EngineError(LOADING_FAILED, null));
      else waiting?.resolve(data.text);
      if (data.text === undefined) this.close();
    };
    this.worker.onerror = () => this.close();
    this.worker.postMessage({ engine });
  }

  private send(command: string): Promise<string> {
    this.count += 1;
    const id = this.count;
    return new Promise((resolve, reject) => {
      this.waiting.set(id, { resolve, reject });
      this.worker.postMessage({ id, command });
    });
  }

  /** `request` goes as text because a seed does not fit in a JavaScript number. */
  async call<T>(op: string, id: string | null, request?: string): Promise<T> {
    const fields = [`"op":${JSON.stringify(op)}`];
    if (id !== null) fields.push(`"id":${JSON.stringify(id)}`);
    if (request !== undefined) fields.push(`"request":${request}`);
    const answer = JSON.parse(await this.send(`{${fields.join(",")}}`)) as Answer<T>;
    if ("refusal" in answer) throw new EngineError(answer.refusal.error, answer.refusal.code);
    return answer.value;
  }

  /** Whoever still waits is told that the engine is gone; the page then starts another. */
  close() {
    this.worker.terminate();
    for (const { reject } of this.waiting.values()) reject(new EngineError(LOADING_FAILED, null));
    this.waiting.clear();
  }
}

function randomSeed(): string {
  return crypto.getRandomValues(new BigUint64Array(1))[0].toString();
}

export class EngineClient {
  private readonly engine: ArrayBuffer;
  private readonly table: EngineWorker;
  /** Kept whole in memory, so that two tabs never mix their moves. */
  private game: SavedGame | null = null;

  private constructor(engine: ArrayBuffer) {
    this.engine = engine;
    this.table = new EngineWorker(engine);
  }

  /** A page that plays by itself has no table to invite anyone to. */
  readonly friends: TableHost | null = null;

  static async connect(): Promise<EngineClient> {
    const engine = await download().catch(() => {
      throw new EngineError(LOADING_FAILED, null);
    });
    const client = new EngineClient(engine);
    // Answers only once the bot is in memory.
    await client.table.call("get", "none").catch((reason: EngineError) => {
      if (reason.code === null) throw reason;
    });
    return client;
  }

  async model(): Promise<ModelStatus> {
    return modelStatus as unknown as ModelStatus;
  }

  async create({ people, agent }: NewGame): Promise<TournamentView> {
    const id = `mesa-${randomSeed()}`;
    const request = JSON.stringify(people.length > 0
      ? { mode: "human", agent, players: people }
      : { mode: "auto", agent }).replace(/}$/, `,"seed":${randomSeed()}}`);
    const game = await this.table.call<TournamentView>("create", id, request);
    this.save({ id, engine: ENGINE_VERSION, request, actions: [] });
    return game;
  }

  /** The game that is on the table, or the saved one, played again up to where it was. */
  async tournament(id: string): Promise<TournamentView> {
    try {
      return await this.table.call<TournamentView>("get", id);
    } catch (reason) {
      const saved = this.saved();
      if (!(reason instanceof EngineError) || reason.code === null) throw reason;
      if (saved?.id !== id || saved.engine !== ENGINE_VERSION) throw reason;
      await this.table.call("create", id, saved.request);
      for (const action of saved.actions) await this.table.call("act", id, action);
      this.game = saved;
      return await this.table.call<TournamentView>("get", id);
    }
  }

  async act(game: TournamentView, kind: ActionKind, raiseTo: number): Promise<TournamentView> {
    const action = JSON.stringify({
      kind,
      expectedRevision: game.decisionRevision,
      ...(kind === "raise" ? { raiseTo } : {}),
    });
    const next = await this.table.call<TournamentView>("act", game.tournamentId, action);
    if (this.game?.id === game.tournamentId) this.save({ ...this.game, actions: [...this.game.actions, action] });
    return next;
  }

  /** In a worker of its own, so that the table keeps answering. */
  async evaluate(agent: AgentSelection, tournaments: number): Promise<EvaluationSummary> {
    const worker = new EngineWorker(this.engine);
    try {
      const request = { agent, tournaments, seed: 20260817, bootstrapIterations: 2000 };
      return await worker.call<EvaluationSummary>("evaluate", null, JSON.stringify(request));
    } finally {
      worker.close();
    }
  }

  async replays(): Promise<CompletedTournamentView[]> {
    return [];
  }

  // eslint-disable-next-line @typescript-eslint/no-unused-vars
  async replayText(id: string): Promise<string> {
    throw new EngineError("El historial solo se puede descargar en la versión de escritorio.", "not_available");
  }

  /** Nobody else plays on this table. */
  // eslint-disable-next-line @typescript-eslint/no-unused-vars
  watch(id: string, onSnapshot: (game: TournamentView) => void): () => void {
    return () => undefined;
  }

  private save(game: SavedGame) {
    this.game = game;
    storage.setItem(SAVED_MOVES, JSON.stringify(game));
  }

  private saved(): SavedGame | null {
    try {
      return JSON.parse(storage.getItem(SAVED_MOVES) ?? "null") as SavedGame | null;
    } catch {
      return null;
    }
  }
}
