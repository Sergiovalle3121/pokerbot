"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { blindLevelAt, SNG6_CONFIG } from "./config";
import { Decision, Narration, OwnCards, Reveal, SettledButton } from "./Controls";
import { applyDemoAction, createDemoHand } from "./demo-game";
import { connectionLost, EngineClient, EngineError, type NewGame } from "./engine";
import { formatNumber } from "./format";
import { FriendsHost } from "./Friends";
import { EvaluationReport, LOCAL_TOURNAMENTS, type LocalTest, modelLabel, ModelsReport, Stat } from "./Reports";
import { EMPTY_DRAFT, Setup } from "./Setup";
import { Standings } from "./Standings";
import { STREET_NAMES, TableView } from "./Table";
import {
  advance,
  currentFrame,
  frameDelay,
  type Pace,
  reattach,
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
  FriendsTable,
  ModelStatus,
  NewTable,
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
const PACES: [Pace, string][] = [["normal", "Normal"], ["fast", "Rápido"], ["step", "Esperar tras cada mano"]];
/** Tournament to go back to when the page is reloaded; its standings too. */
const SAVED_GAME = "pokerlab.tournament";

function engineOf(connection: Connection): EngineClient | null {
  return connection.state === "connected" ? connection.engine : null;
}

function messageOf(reason: unknown): string {
  if (connectionLost(reason) && reason.code !== null) return "El motor se reinició: inténtalo otra vez.";
  return reason instanceof Error ? reason.message : "Algo salió mal.";
}

interface Arrival {
  connection: Connection;
  replays: CompletedTournamentView[];
  /** Game that was being played before the page was reloaded. */
  game: TournamentView | null;
  /** The table for friends that this engine has open. */
  friends: FriendsTable | null;
  notice: string | null;
}

/** `ended` is the finished game on screen, which needs nothing from the engine. */
async function findEngine(ended: string | null): Promise<Arrival> {
  try {
    const engine = await EngineClient.connect();
    const [model, replays, friends] = await Promise.all([engine.model(), engine.replays(), engine.friends?.status() ?? null]);
    const arrival: Arrival = { connection: { state: "connected", engine, model }, replays, game: null, friends, notice: null };
    const saved = sessionStorage.getItem(SAVED_GAME);
    if (!saved || saved === ended) return arrival;
    try {
      const game = await engine.tournament(saved);
      // Nobody wants it back if it was abandoned while the engine was answering.
      return { ...arrival, game: sessionStorage.getItem(SAVED_GAME) === saved ? game : null };
    } catch (reason) {
      if (!(reason instanceof EngineError) || reason.code === null) throw reason;
      sessionStorage.removeItem(SAVED_GAME);
      return { ...arrival, notice: "La partida anterior ya no está en el motor. Puedes empezar otra." };
    }
  } catch (reason) {
    return { connection: { state: "unavailable", reason: messageOf(reason) }, replays: [], game: null, friends: null, notice: null };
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
  const [friends, setFriends] = useState<FriendsTable | null>(null);
  const [draft, setDraft] = useState(EMPTY_DRAFT);
  const [pace, setPace] = useState<Pace>("normal");
  /** Decision whose cards the person at the screen asked to see. */
  const [revealed, setRevealed] = useState<string | null>(null);
  const [replays, setReplays] = useState<CompletedTournamentView[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [dialog, setDialog] = useState<"structure" | "abandon" | null>(null);
  const [pending, setPending] = useState(false);
  const [localTest, setLocalTest] = useState<LocalTest>({ running: false, summary: null });
  const busy = useRef(false);
  /** Goes up when the page turns to another engine, or to none. */
  const visit = useRef(0);
  const ended = useRef<string | null>(null);

  const engine = engineOf(connection);
  const model = connection.state === "connected" ? connection.model : null;
  const demo = connection.state === "demo";
  const game = table?.game ?? null;

  /** Looks for the engine and shows what it finds, unless the page has turned
   *  to something else by then. */
  const look = useCallback(async () => {
    visit.current += 1;
    const mine = visit.current;
    const arrival = await findEngine(ended.current);
    if (visit.current !== mine) return null;
    setConnection(arrival.connection);
    setReplays(arrival.replays);
    setTable((state) => reattach(state, arrival.game));
    setFriends(arrival.friends);
    setError(arrival.notice);
    return arrival;
  }, []);

  /** Shows what went wrong. If the engine that was in use at `since` went away
   *  and nobody has looked for it yet, does so. */
  const fail = useCallback(async (reason: unknown, since: number) => {
    if (!connectionLost(reason) || visit.current !== since) {
      setError(messageOf(reason));
      return;
    }
    const arrival = await look();
    if (!arrival || arrival.notice) return;
    setError(arrival.connection.state === "unavailable" ? arrival.connection.reason : messageOf(reason));
  }, [look]);

  /** One request at a time; whatever goes wrong is shown to the person. */
  const run = useCallback(async (work: () => Promise<void>) => {
    if (busy.current) return;
    busy.current = true;
    setPending(true);
    setError(null);
    const since = visit.current;
    try {
      await work();
    } catch (reason) {
      await fail(reason, since);
    } finally {
      busy.current = false;
      setPending(false);
    }
  }, [fail]);

  useEffect(() => {
    void look();
  }, [look]);

  function reconnect() {
    setConnection({ state: "checking" });
    setTable(null);
    void look();
  }

  function demonstrate() {
    visit.current += 1;
    setTable({ game: createDemoHand(), playback: null });
    setConnection({ state: "demo" });
  }

  // Follow the same game if it is being played in another tab.
  const liveId = game && !game.completed ? game.tournamentId : null;
  useEffect(() => {
    if (!engine || !liveId) return;
    return engine.watch(liveId, (snapshot) => {
      if (!busy.current) setTable((state) => receiveSnapshot(state, snapshot));
    });
  }, [engine, liveId]);

  // The owner of a table for friends sees who is in and how it goes, no more.
  const host = engine?.friends ?? null;
  const hosting = friends !== null;
  useEffect(() => {
    if (!host || !hosting) return;
    const since = visit.current;
    const timer = window.setInterval(() => {
      host.status().then(
        (latest) => {
          if (visit.current === since && !busy.current) setFriends(latest);
        },
        (reason) => {
          if (connectionLost(reason)) void fail(reason, since);
        },
      );
    }, 2000);
    return () => window.clearInterval(timer);
  }, [fail, host, hosting]);
  const savedTable = friends?.saved ? friends.tableId : null;
  useEffect(() => {
    if (engine && savedTable) engine.replays().then(setReplays, () => undefined);
  }, [engine, savedTable]);

  const frame = table ? currentFrame(table) : null;
  // The last hand is still being shown when the engine already knows the end.
  const finished = Boolean(game?.completed && !frame);
  const endedId = game?.completed ? game.tournamentId : null;
  useEffect(() => {
    ended.current = endedId;
  }, [endedId]);
  const finishedId = finished ? endedId : null;
  useEffect(() => {
    if (engine && finishedId) engine.replays().then(setReplays, () => undefined);
  }, [engine, finishedId]);

  const people = game?.seats.filter((seat) => seat.isHuman) ?? [];
  // With six people there is no bot to describe.
  const rivals = game
    ? people.length < game.seats.length ? game.agentSelection : undefined
    : friends && friends.people.length < friends.seats.length ? friends.rivals : undefined;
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
    setRevealed(null);
    setTable(receive(null, created));
  });

  const invite = (setup: NewTable) => run(async () => {
    if (host) setFriends(await host.open(setup));
  });
  const startFriends = () => run(async () => {
    if (host) setFriends(await host.start());
  });
  const closeFriends = () => run(async () => {
    if (host) setFriends(await host.close());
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
      // The engine was started again since then: say so instead of its answer.
      if (reason instanceof EngineError && reason.code === "tournament_not_found") {
        await look();
        return;
      }
      // Another tab may have moved first. A lost connection is looked at later.
      const latest = connectionLost(reason) ? null : await engine.tournament(game.tournamentId).catch(() => null);
      if (latest) setTable((state) => receiveSnapshot(state, latest));
      throw reason;
    }
  }), [engine, game, look, run]);

  const download = (id: string) => run(async () => {
    // The standings stay on screen without an engine; it may be back by now.
    const arrival = engine ? null : await look();
    const source = engine ?? (arrival && engineOf(arrival.connection));
    if (!source) throw new EngineError("El motor no responde en este equipo.", null);
    const url = URL.createObjectURL(new Blob([await source.replayText(id)], { type: "application/json" }));
    const anchor = document.createElement("a");
    anchor.href = url;
    anchor.download = `${id}.replay.json`;
    anchor.click();
    URL.revokeObjectURL(url);
  });

  /** Kept here so that the result survives a look at another section. */
  async function test(agent: AgentSelection) {
    if (!engine) return;
    const since = visit.current;
    setError(null);
    setLocalTest((last) => ({ ...last, running: true }));
    let summary: EvaluationSummary | null = null;
    try {
      summary = await engine.evaluate(agent, LOCAL_TOURNAMENTS);
    } catch (reason) {
      await fail(reason, since);
    }
    setLocalTest({ running: false, summary });
  }

  function leaveGame() {
    setDialog(null);
    if (demo) return reconnect();
    sessionStorage.removeItem(SAVED_GAME);
    setTable(null);
  }

  /** A tournament whose last hands are still being shown has ended for the
   *  engine: leaving it means going to the standings. */
  function abandon() {
    if (demo || !game?.completed) return leaveGame();
    setDialog(null);
    setTable({ game, playback: null });
  }

  const shown = frame ?? game;
  // Without a game on this screen, the numbers are those of the table for friends.
  const progress = shown ?? friends;
  const level = blindLevelAt(progress?.levelIndex ?? 0);
  const standings = finished && !demo;
  // What is left of a finished game needs no engine, so nothing covers it.
  const noEngine = tab === "table" && connection.state === "unavailable" && !game?.completed ? connection.reason : null;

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

      {error && noEngine === null && (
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
              <Stat label="Nivel" value={String((progress?.levelIndex ?? 0) + 1)} />
              <Stat label="Mano del nivel" value={`${((Math.max(1, progress?.handIndex ?? 1) - 1) % SNG6_CONFIG.handsPerLevel) + 1} de ${SNG6_CONFIG.handsPerLevel}`} />
              <Stat label="Premios" value={SNG6_CONFIG.payouts.join(" / ")} />
            </div>
            <button type="button" className="secondary-button" onClick={() => setDialog("structure")}>Ver las ciegas</button>
            {game && !finished && (
              <>
                <fieldset className="paces">
                  <legend>Ritmo</legend>
                  {PACES.map(([id, name]) => (
                    <label key={id}>
                      <input type="radio" name="pace" checked={pace === id} onChange={() => setPace(id)} />
                      <span>{name}</span>
                    </label>
                  ))}
                </fieldset>
                <button type="button" className="secondary-button" onClick={() => game.completed ? abandon() : setDialog("abandon")}>Abandonar partida</button>
              </>
            )}
            {rivals === "trained" && <p className="hint">Rivales: bot entrenado{model?.trained ? ` (${modelLabel(model).toLowerCase()})` : ""}.</p>}
            {rivals === "baseline" && <p className="hint">Rivales: reglas fijas.</p>}
            {Boolean(game?.fallbackDecisions) && (
              <p className="warning-note">El modelo falló en {game!.fallbackDecisions} decisiones y jugó por él un bot de reglas fijas.</p>
            )}
          </aside>

          <section className="table-column">
            {noEngine !== null ? (
              <NoEngine reason={noEngine} onRetry={reconnect} onDemo={demonstrate} />
            ) : (!table || !shown || !game) && friends ? (
              <FriendsHost
                table={friends}
                busy={pending}
                onStart={() => void startFriends()}
                onClose={() => void closeFriends()}
                onDownload={() => void download(friends.tableId)}
              />
            ) : !table || !shown || !game ? (
              <Setup
                model={model}
                connected={Boolean(engine)}
                busy={pending}
                draft={draft}
                onChange={setDraft}
                onStart={(setup) => void start(setup)}
                onInvite={host ? (setup) => void invite(setup) : undefined}
              />
            ) : standings ? (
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
              : <p className="hint">{friends ? "Cada persona sigue las jugadas en su propio dispositivo." : "Aquí aparecerá cada jugada."}</p>}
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
              <li key={item.bigBlind} aria-current={index === progress?.levelIndex ? "true" : undefined}><span>Nivel {index + 1}</span><strong>{formatNumber(item.smallBlind)} / {formatNumber(item.bigBlind)}</strong></li>
            ))}
          </ol>
          <form method="dialog"><button className="primary-button">Cerrar</button></form>
        </Dialog>
      )}
      {dialog === "abandon" && (
        <Dialog title="¿Abandonar esta partida?" onClose={() => setDialog(null)}>
          <p>{game?.completed ? "El torneo ya terminó: verás la clasificación." : "El torneo queda sin terminar y no se puede retomar."}</p>
          <form method="dialog" className="button-row">
            <button className="primary-button">Seguir jugando</button>
            <SettledButton strict className="secondary-button" onPress={abandon}>Abandonar</SettledButton>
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
      <p>Inicia PokerLab con <code>scripts\start-local.ps1</code> (en Linux, <code>bash scripts/start-local.sh</code>) y abre exactamente <code>http://127.0.0.1:3000</code>: con otra dirección, como <code>localhost</code>, el motor no acepta la conexión.</p>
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
          <Narration frame={frame} waits={waits} enabled={enabled} onContinue={onContinue} onSkip={onSkip} />
        ) : own && game.legalActions && !covered ? (
          <Decision key={decision} legal={game.legalActions} seat={own} pot={game.pot} enabled={enabled} onAct={onAct} />
        ) : own && covered ? (
          <Reveal key={decision} name={own.name} enabled={enabled} onReveal={() => onReveal(decision)} />
        ) : (
          <p>{game.message}</p>
        )}
      </div>
    </section>
  );
}
