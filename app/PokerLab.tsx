"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { blindLevelAt, SNG6_CONFIG } from "./config";
import { Decision, Narration, OwnCards, Reveal } from "./Controls";
import { applyDemoAction, createDemoHand } from "./demo-game";
import { connectionLost, EngineClient, EngineError, type NewGame } from "./engine";
import { formatNumber } from "./format";
import { EvaluationReport, LOCAL_TOURNAMENTS, type LocalTest, modelLabel, ModelsReport, Stat } from "./Reports";
import { Setup } from "./Setup";
import { Standings } from "./Standings";
import { STREET_NAMES, TableView } from "./Table";
import {
  advance,
  currentFrame,
  frameDelay,
  type Pace,
  receive,
  receiveSnapshot,
  skip,
  type TableState,
  visibleLogs,
} from "./table-state";
import type {
  ActionKind,
  AgentSelection,
  CompletedTournamentView,
  EvaluationSummary,
  ModelStatus,
  TournamentView,
} from "./types";

type Tab = "table" | "evaluation" | "models";
type Connection =
  | { state: "checking" }
  | { state: "connected"; engine: EngineClient; model: ModelStatus }
  | { state: "unavailable"; reason: string }
  | { state: "demo" };

const TABS: [Tab, string][] = [["table", "Mesa"], ["evaluation", "Evaluación"], ["models", "Modelos"]];
const CONNECTION_NAMES: Record<Connection["state"], string> = {
  checking: "Buscando motor",
  connected: "Motor conectado",
  unavailable: "Sin motor",
  demo: "Demostración",
};
/** Tournament to go back to when the page is reloaded; its standings too. */
const SAVED_GAME = "pokerlab.tournament";

function messageOf(reason: unknown): string {
  return reason instanceof Error ? reason.message : "Algo salió mal.";
}

interface Arrival {
  connection: Connection;
  replays: CompletedTournamentView[];
  /** Game that was being played before the page was reloaded. */
  game: TournamentView | null;
  notice: string | null;
}

async function findEngine(): Promise<Arrival> {
  try {
    const engine = await EngineClient.connect();
    const [model, replays] = await Promise.all([engine.model(), engine.replays()]);
    const arrival: Arrival = { connection: { state: "connected", engine, model }, replays, game: null, notice: null };
    const saved = sessionStorage.getItem(SAVED_GAME);
    if (!saved) return arrival;
    try {
      return { ...arrival, game: await engine.tournament(saved) };
    } catch (reason) {
      if (!(reason instanceof EngineError) || reason.code === null) throw reason;
      sessionStorage.removeItem(SAVED_GAME);
      return { ...arrival, notice: "La partida anterior ya no está en el motor. Puedes empezar otra." };
    }
  } catch (reason) {
    return { connection: { state: "unavailable", reason: messageOf(reason) }, replays: [], game: null, notice: null };
  }
}

function Dialog({ title, onClose, children }: { title: string; onClose: () => void; children: React.ReactNode }) {
  const dialog = useRef<HTMLDialogElement>(null);
  useEffect(() => dialog.current?.showModal(), []);
  return (
    <dialog ref={dialog} aria-labelledby="dialog-title" onClose={onClose}>
      <h2 id="dialog-title">{title}</h2>
      {children}
    </dialog>
  );
}

export default function PokerLab() {
  const [tab, setTab] = useState<Tab>("table");
  const [connection, setConnection] = useState<Connection>({ state: "checking" });
  const [table, setTable] = useState<TableState | null>(null);
  const [lastSetup, setLastSetup] = useState<NewGame | null>(null);
  const [pace, setPace] = useState<Pace>("normal");
  /** Decision whose cards the person at the screen asked to see. */
  const [revealed, setRevealed] = useState<string | null>(null);
  const [replays, setReplays] = useState<CompletedTournamentView[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [dialog, setDialog] = useState<"structure" | "abandon" | null>(null);
  const [pending, setPending] = useState(false);
  const [localTest, setLocalTest] = useState<LocalTest>({ running: false, summary: null });
  const busy = useRef(false);

  const engine = connection.state === "connected" ? connection.engine : null;
  const model = connection.state === "connected" ? connection.model : null;
  const demo = connection.state === "demo";
  const game = table?.game ?? null;

  const arrive = useCallback((arrival: Arrival) => {
    setConnection(arrival.connection);
    setReplays(arrival.replays);
    setTable(arrival.game && { game: arrival.game, playback: null });
    setError(arrival.notice);
  }, []);

  /** Shows what went wrong. If the engine went away, looks for it again. */
  const fail = useCallback(async (reason: unknown) => {
    if (!connectionLost(reason)) {
      setError(messageOf(reason));
      return;
    }
    const arrival = await findEngine();
    arrive(arrival);
    if (arrival.notice || arrival.connection.state === "unavailable") return;
    setError(reason.code === null ? reason.message : "El motor se había reiniciado. Ya está conectado: inténtalo otra vez.");
  }, [arrive]);

  /** One request at a time; whatever goes wrong is shown to the person. */
  const run = useCallback(async (work: () => Promise<void>) => {
    if (busy.current) return;
    busy.current = true;
    setPending(true);
    setError(null);
    try {
      await work();
    } catch (reason) {
      await fail(reason);
    } finally {
      busy.current = false;
      setPending(false);
    }
  }, [fail]);

  useEffect(() => {
    void findEngine().then(arrive);
  }, [arrive]);

  function reconnect() {
    setConnection({ state: "checking" });
    setTable(null);
    void findEngine().then(arrive);
  }

  // Follow the same game if it is being played in another tab.
  const liveId = game && !game.completed ? game.tournamentId : null;
  useEffect(() => {
    if (!engine || !liveId) return;
    return engine.watch(liveId, (snapshot) => {
      if (!busy.current) setTable((state) => receiveSnapshot(state, snapshot));
    });
  }, [engine, liveId]);

  const frame = table ? currentFrame(table) : null;
  // The last hand is still being shown when the engine already knows the end.
  const finished = Boolean(game?.completed && !frame);
  const finishedId = finished ? game!.tournamentId : null;
  useEffect(() => {
    if (engine && finishedId) engine.replays().then(setReplays, () => undefined);
  }, [engine, finishedId]);

  const people = game?.seats.filter((seat) => seat.isHuman) ?? [];
  // With six people there is no bot to describe.
  const rivals = game && people.length < game.seats.length ? game.agentSelection : undefined;
  const wait = frame ? frameDelay(frame, pace, people.length) : null;
  const paused = dialog !== null || tab !== "table";
  useEffect(() => {
    if (wait === null || paused) return;
    const timer = window.setTimeout(() => setTable((state) => state && advance(state)), wait);
    return () => window.clearTimeout(timer);
  }, [frame, paused, wait]);

  const start = (setup: NewGame) => run(async () => {
    if (!engine) return;
    const created = await engine.create(setup);
    sessionStorage.setItem(SAVED_GAME, created.tournamentId);
    setLastSetup(setup);
    setRevealed(null);
    setTable(receive(null, created));
  });

  const act = useCallback((kind: ActionKind, raiseTo: number) => run(async () => {
    if (!game) return;
    if (!engine) {
      setTable({ game: applyDemoAction(game, kind, raiseTo), playback: null });
      return;
    }
    try {
      const next = await engine.act(game, kind, raiseTo);
      // Nobody waits for the answer if the game was abandoned meanwhile.
      setTable((state) => state && receive(state, next));
    } catch (reason) {
      // Another tab may have moved first. A lost connection is looked at later.
      const latest = connectionLost(reason) ? null : await engine.tournament(game.tournamentId).catch(() => null);
      if (latest) setTable((state) => receiveSnapshot(state, latest));
      throw reason;
    }
  }), [engine, game, run]);

  const download = (id: string) => run(async () => {
    if (!engine) return;
    const url = URL.createObjectURL(new Blob([await engine.replayText(id)], { type: "application/json" }));
    const anchor = document.createElement("a");
    anchor.href = url;
    anchor.download = `${id}.replay.json`;
    anchor.click();
    URL.revokeObjectURL(url);
  });

  /** Kept here so that the result survives a look at another section. */
  async function test(agent: AgentSelection) {
    if (!engine) return;
    setError(null);
    setLocalTest((last) => ({ ...last, running: true }));
    let summary: EvaluationSummary | null = null;
    try {
      summary = await engine.evaluate(agent, LOCAL_TOURNAMENTS);
    } catch (reason) {
      await fail(reason);
    }
    setLocalTest({ running: false, summary });
  }

  function leaveGame() {
    setDialog(null);
    if (demo) return reconnect();
    sessionStorage.removeItem(SAVED_GAME);
    setTable(null);
  }

  const shown = frame ?? game;
  const level = blindLevelAt(shown?.levelIndex ?? 0);

  return (
    <main className="app-shell">
      <header className="topbar">
        <div className="brand">
          <span className="brand-mark" aria-hidden="true">P</span>
          <div><p className="eyebrow">LABORATORIO PRIVADO · SIN DINERO REAL</p><h1>PokerLab <span>SNG6</span></h1></div>
        </div>
        <nav aria-label="Secciones">
          {TABS.map(([id, name]) => (
            <button type="button" key={id} aria-current={tab === id ? "page" : undefined} onClick={() => setTab(id)}>{name}</button>
          ))}
        </nav>
        <p className={`engine-status is-${connection.state}`}>{CONNECTION_NAMES[connection.state]}</p>
      </header>

      {error && (
        <div className="error-banner" role="alert">
          <p>{error}</p>
          <button type="button" onClick={() => setError(null)} aria-label="Cerrar aviso">×</button>
        </div>
      )}

      {tab === "evaluation" && <EvaluationReport model={model} test={localTest} onTest={engine && ((agent) => void test(agent))} />}
      {tab === "models" && <ModelsReport model={model} />}
      {tab === "table" && (
        <div className="workspace">
          <aside className="side-panel">
            <h2>Torneo de seis</h2>
            <p className="hint">{formatNumber(SNG6_CONFIG.startingStack)} fichas por persona. Cobran los dos primeros.</p>
            <div className="stat-grid">
              <Stat label="Ciegas" value={`${level.smallBlind} / ${level.bigBlind}`} accent />
              <Stat label="Nivel" value={String((shown?.levelIndex ?? 0) + 1)} />
              <Stat label="Mano del nivel" value={`${((Math.max(1, shown?.handIndex ?? 1) - 1) % SNG6_CONFIG.handsPerLevel) + 1} de ${SNG6_CONFIG.handsPerLevel}`} />
              <Stat label="Premios" value={SNG6_CONFIG.payouts.join(" / ")} />
            </div>
            <button type="button" className="secondary-button" onClick={() => setDialog("structure")}>Ver las ciegas</button>
            {game && !finished && (
              <>
                <label className="field">
                  <span>Ritmo</span>
                  {/* Without the focus, so that the keys of the game work again. */}
                  <select value={pace} onChange={(event) => { setPace(event.target.value as Pace); event.target.blur(); }}>
                    <option value="normal">Normal</option>
                    <option value="fast">Rápido</option>
                    <option value="step">Esperar tras cada mano</option>
                  </select>
                </label>
                <button type="button" className="secondary-button" onClick={() => setDialog("abandon")}>Abandonar partida</button>
              </>
            )}
            {rivals === "trained" && <p className="hint">Rivales: bot entrenado ({modelLabel(model).toLowerCase()}).</p>}
            {rivals === "baseline" && <p className="hint">Rivales: reglas fijas.</p>}
            {rivals === "onnx_smoke" && <p className="hint">Rivales: modelo de prueba sin entrenar.</p>}
            {Boolean(game?.fallbackDecisions) && (
              <p className="warning-note">El modelo falló en {game!.fallbackDecisions} decisiones y jugó por él un bot de reglas fijas.</p>
            )}
          </aside>

          <section className="table-column">
            {connection.state === "unavailable" ? (
              <NoEngine
                reason={connection.reason}
                onRetry={reconnect}
                onDemo={() => { setTable({ game: createDemoHand(), playback: null }); setConnection({ state: "demo" }); }}
              />
            ) : !table || !shown || !game ? (
              <Setup key={lastSetup ? "again" : "first"} model={model} connected={Boolean(engine)} busy={pending} initial={lastSetup} onStart={(setup) => void start(setup)} />
            ) : finished && !demo ? (
              <Standings game={game} onAgain={leaveGame} onDownload={() => void download(game.tournamentId)} />
            ) : (
              <>
                {demo && <p className="warning-note">Demostración sin motor: una sola mano con reglas simplificadas. No sirve para medir nada.</p>}
                <p className="table-meta">
                  <span>Mano {shown.handIndex}</span>
                  <strong>{STREET_NAMES[shown.street]}</strong>
                </p>
                <TableView
                  table={shown}
                  bottomSeat={people.length === 1 ? people[0].seat : 0}
                  ownSeat={people.length === 1 ? people[0].seat : null}
                />
                <GamePanel
                  table={table}
                  enabled={!pending && dialog === null}
                  waits={wait === null}
                  revealed={revealed}
                  onReveal={setRevealed}
                  onAct={act}
                  onContinue={() => setTable(advance(table))}
                  onSkip={() => setTable(skip(table))}
                />
                {demo && game.completed && <button type="button" className="secondary-button" onClick={reconnect}>Buscar el motor</button>}
              </>
            )}
          </section>

          <aside className="side-panel log-panel">
            <h2>Registro</h2>
            {table
              ? <ol>{visibleLogs(table).slice(0, 14).map((log) => <li key={log.id} className={log.tone ? `is-${log.tone}` : undefined}>{log.text}</li>)}</ol>
              : <p className="hint">Aquí aparecerá cada jugada.</p>}
            <div className="integrity"><b>Información protegida</b><p>Cada bot recibe solo sus cartas y lo que está a la vista. No hay comunicación entre ellos.</p></div>
            {replays.length > 0 && (
              <div className="replays">
                <h3>Historiales</h3>
                {replays.slice(0, 3).map((replay) => (
                  <button type="button" key={replay.tournamentId} title={`SHA-256 ${replay.replayHash}`} onClick={() => void download(replay.tournamentId)}>
                    {new Date(replay.completedAtUtc).toLocaleString("es-MX", { dateStyle: "short", timeStyle: "short" })}
                    <span>Descargar</span>
                  </button>
                ))}
              </div>
            )}
          </aside>
        </div>
      )}

      <footer><span>Reglas <code>{SNG6_CONFIG.id}</code></span><span>Entrada {SNG6_CONFIG.buyIn} · premios {SNG6_CONFIG.payouts.join(" y ")} · sin comisión</span></footer>

      {dialog === "structure" && (
        <Dialog title="Cómo suben las ciegas" onClose={() => setDialog(null)}>
          <p>Cada nivel dura {SNG6_CONFIG.handsPerLevel} manos. No hay ante.</p>
          <ol className="blind-list">
            {SNG6_CONFIG.blindLevels.map((item, index) => (
              <li key={item.bigBlind} aria-current={index === shown?.levelIndex ? "true" : undefined}><span>Nivel {index + 1}</span><strong>{formatNumber(item.smallBlind)} / {formatNumber(item.bigBlind)}</strong></li>
            ))}
          </ol>
          <form method="dialog"><button className="primary-button">Cerrar</button></form>
        </Dialog>
      )}
      {dialog === "abandon" && (
        <Dialog title="¿Abandonar esta partida?" onClose={() => setDialog(null)}>
          <p>El torneo queda sin terminar y no se puede retomar.</p>
          <form method="dialog" className="button-row">
            <button className="primary-button">Seguir jugando</button>
            <button type="button" className="secondary-button" onClick={leaveGame}>Abandonar</button>
          </form>
        </Dialog>
      )}
    </main>
  );
}

function NoEngine({ reason, onRetry, onDemo }: { reason: string; onRetry: () => void; onDemo: () => void }) {
  return (
    <section className="setup" role="alert">
      <p className="eyebrow">SIN MOTOR</p>
      <h2>No se puede jugar todavía</h2>
      <p>{reason}</p>
      <p>Inicia PokerLab con <code>scripts\start-local.ps1</code> y abre exactamente <code>http://127.0.0.1:3000</code>: con otra dirección, como <code>localhost</code>, el motor no acepta la conexión.</p>
      <div className="button-row">
        <button type="button" className="primary-button" onClick={onRetry}>Reintentar</button>
        <button type="button" className="secondary-button" onClick={onDemo}>Ver una mano de demostración</button>
      </div>
    </section>
  );
}

/** Everything below the felt: one's own cards and whatever has to be done now. */
function GamePanel({ table, enabled, waits, revealed, onReveal, onAct, onContinue, onSkip }: {
  table: TableState;
  enabled: boolean;
  waits: boolean;
  revealed: string | null;
  onReveal: (decision: string) => void;
  onAct: (kind: ActionKind, raiseTo: number) => void;
  onContinue: () => void;
  onSkip: () => void;
}) {
  const { game } = table;
  const frame = currentFrame(table);
  const decision = `${game.tournamentId}:${game.decisionRevision}`;
  const people = game.seats.filter((seat) => seat.isHuman);
  const shared = people.filter((seat) => seat.status !== "out").length > 1;
  const covered = shared && revealed !== decision;
  // With several people nobody owns the screen while the bots play.
  const own = frame
    ? people.length === 1 ? frame.seats[people[0].seat] : null
    : game.heroSeat === null ? null : game.seats[game.heroSeat];

  return (
    <section className="game-panel">
      {own && own.status !== "out" && <OwnCards seat={own} cards={covered ? undefined : own.cards} />}
      <p className="sr-only" aria-live="polite">{(frame ?? game).message}</p>
      <div className="game-panel-main">
        {frame ? (
          <Narration frame={frame} waits={waits} onContinue={onContinue} onSkip={onSkip} />
        ) : own && game.legalActions && !covered ? (
          <Decision key={decision} legal={game.legalActions} seat={own} pot={game.pot} enabled={enabled} onAct={onAct} />
        ) : own && covered ? (
          <Reveal key={decision} name={own.name} onReveal={() => onReveal(decision)} />
        ) : (
          <p>{game.message}</p>
        )}
      </div>
    </section>
  );
}
