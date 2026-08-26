"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { SNG6_CONFIG } from "./config";
import { applyDemoAction, createDemoTournament, runDemoEvaluation } from "./demo-game";
import type { ActionKind, AgentSelection, Card, CompletedTournamentView, EvaluationSummary, TournamentView } from "./types";

type Tab = "table" | "evaluation" | "models";
type EngineState = "checking" | "connected" | "demo";
type LocalSession = {
  accessToken: string;
  tokenType: "Bearer";
  websocketProtocol: string;
  allowedOrigin: string;
};
type OnnxModelStatus = {
  available: boolean;
  backend: string;
  agentId: string | null;
  modelSha256: string | null;
  artifactStatus: string | null;
  trained: boolean;
  strengthLabel: "experimental" | "strong";
  error: string | null;
};
type ServerEvent =
  | { type: "snapshot"; tournament: TournamentView }
  | { type: "connected"; schemaVersion: number }
  | { type: "resync_required" };

const seatPositions = ["seat-0", "seat-1", "seat-2", "seat-3", "seat-4", "seat-5"];
const API_ROOT = "http://127.0.0.1:3030";

function requestHeaders(authToken: string, json = false): HeadersInit {
  const headers: Record<string, string> = { authorization: `Bearer ${authToken}` };
  if (json) headers["content-type"] = "application/json";
  return headers;
}

function formatNumber(value: number) {
  return new Intl.NumberFormat("es-MX").format(value);
}

function formatPercent(value: number) {
  return new Intl.NumberFormat("es-MX", {
    style: "percent",
    minimumFractionDigits: 1,
    maximumFractionDigits: 1,
  }).format(value);
}

function blindLevelAt(index: number) {
  const fixed = SNG6_CONFIG.blindLevels[index];
  if (fixed) return fixed;
  const last = SNG6_CONFIG.blindLevels.at(-1)!;
  const multiplier = 2 ** (index - SNG6_CONFIG.blindLevels.length + 1);
  return {
    ...last,
    smallBlind: last.smallBlind * multiplier,
    bigBlind: last.bigBlind * multiplier,
  };
}

async function apiError(response: Response) {
  try {
    const body = await response.json() as { error?: string };
    return body.error ?? `Error HTTP ${response.status}`;
  } catch {
    return `Error HTTP ${response.status}`;
  }
}

function CardFace({ card, hidden = false }: { card?: Card; hidden?: boolean }) {
  if (hidden || !card) return <span className="playing-card card-back" aria-label="Carta oculta">PL</span>;
  const red = card.suit === "♥" || card.suit === "♦";
  return (
    <span className={"playing-card " + (red ? "red-card" : "")} aria-label={card.rank + card.suit}>
      <b>{card.rank}</b><small>{card.suit}</small>
    </span>
  );
}

function Stat({ label, value, accent }: { label: string; value: string; accent?: boolean }) {
  return <div className={"stat " + (accent ? "stat-accent" : "")}><span>{label}</span><strong>{value}</strong></div>;
}

export default function PokerLab() {
  const [tab, setTab] = useState<Tab>("table");
  const [mode, setMode] = useState<TournamentView["mode"]>("human");
  const [agent, setAgent] = useState<AgentSelection>("baseline");
  const [game, setGame] = useState<TournamentView>(() => createDemoTournament("human", "pokerlab-demo-001"));
  const [raiseTo, setRaiseTo] = useState(60);
  const [engine, setEngine] = useState<EngineState>("checking");
  const [showStructure, setShowStructure] = useState(false);
  const [evaluation, setEvaluation] = useState<EvaluationSummary | null>(null);
  const [replays, setReplays] = useState<CompletedTournamentView[]>([]);
  const [uiError, setUiError] = useState<string | null>(null);
  const [session, setSession] = useState<LocalSession | null>(null);
  const [onnxStatus, setOnnxStatus] = useState<OnnxModelStatus | null>(null);
  const [actionPending, setActionPending] = useState(false);
  const actionLock = useRef(false);

  const level = blindLevelAt(game.levelIndex);
  const hero = game.heroSeat === null ? null : game.seats[game.heroSeat];
  const legal = game.legalActions;
  const effectiveRaiseTo = legal?.canRaise
    ? Math.min(legal.maxRaiseTo, Math.max(legal.minRaiseTo, raiseTo))
    : raiseTo;
  const interactionPending = actionPending || engine === "checking";

  useEffect(() => {
    const controller = new AbortController();
    const timer = window.setTimeout(() => controller.abort(), 1500);
    fetch(API_ROOT + "/api/health", { signal: controller.signal })
      .then(async (response) => {
        if (!response.ok) throw new Error("engine unavailable");
        const sessionResponse = await fetch(API_ROOT + "/api/session", { signal: controller.signal });
        if (!sessionResponse.ok) throw new Error("local session unavailable");
        const localSession = await sessionResponse.json() as LocalSession;
        const modelResponse = await fetch(API_ROOT + "/api/models/onnx", {
          headers: requestHeaders(localSession.accessToken),
          signal: controller.signal,
        });
        if (modelResponse.ok) setOnnxStatus(await modelResponse.json() as OnnxModelStatus);
        const replayResponse = await fetch(API_ROOT + "/api/tournaments", {
          headers: requestHeaders(localSession.accessToken),
          signal: controller.signal,
        });
        if (replayResponse.ok) setReplays(await replayResponse.json() as CompletedTournamentView[]);
        const created = await fetch(API_ROOT + "/api/tournaments", {
          method: "POST",
          headers: requestHeaders(localSession.accessToken, true),
          body: JSON.stringify({ mode: "human", agent: "baseline" }),
        });
        if (!created.ok) throw new Error(await apiError(created));
        setSession(localSession);
        setGame(await created.json() as TournamentView);
        setEngine("connected");
      })
      .catch(() => setEngine("demo"))
      .finally(() => window.clearTimeout(timer));
    return () => { controller.abort(); window.clearTimeout(timer); };
  }, []);

  useEffect(() => {
    if (engine !== "connected" || !session || game.tournamentId.startsWith("demo-")) return;
    const socket = new WebSocket(
      "ws://127.0.0.1:3030/ws?tournamentId=" + encodeURIComponent(game.tournamentId),
      ["pokerlab.v1", session.websocketProtocol],
    );
    socket.onmessage = (message) => {
      try {
        const event = JSON.parse(String(message.data)) as ServerEvent;
        if (event.type === "snapshot" && event.tournament.tournamentId === game.tournamentId) {
          setGame(event.tournament);
        }
      } catch {
        // A malformed optional event never changes the authoritative HTTP state.
      }
    };
    return () => socket.close();
  }, [engine, game.tournamentId, session]);

  const newTournament = useCallback(async (nextMode = mode, nextAgent = agent) => {
    if (actionLock.current || engine === "checking") return;
    actionLock.current = true;
    setActionPending(true);
    try {
      setUiError(null);
      let next: TournamentView;
      if (engine === "connected") {
        if (!session) {
          setUiError("La sesión local expiró; reinicia PokerLab.");
          return;
        }
        const response = await fetch(API_ROOT + "/api/tournaments", {
          method: "POST",
          headers: requestHeaders(session.accessToken, true),
          body: JSON.stringify({ mode: nextMode, agent: nextAgent }),
        });
        if (!response.ok) throw new Error(await apiError(response));
        next = await response.json() as TournamentView;
      } else {
        next = createDemoTournament(nextMode, "local-" + Date.now().toString(36));
      }
      setGame(next);
      setMode(nextMode);
      setAgent(nextAgent);
      setRaiseTo(next.legalActions?.minRaiseTo ?? 60);
      setTab("table");
    } catch (error) {
      setUiError(error instanceof Error ? error.message : "No se pudo crear el torneo.");
    } finally {
      actionLock.current = false;
      setActionPending(false);
    }
  }, [agent, engine, mode, session]);

  useEffect(() => {
    if (engine !== "connected" || !session || !game.completed) return;
    const controller = new AbortController();
    fetch(API_ROOT + "/api/tournaments", {
      headers: requestHeaders(session.accessToken),
      signal: controller.signal,
    })
      .then(async (response) => {
        if (response.ok) setReplays(await response.json() as CompletedTournamentView[]);
      })
      .catch(() => undefined);
    return () => controller.abort();
  }, [engine, game.completed, game.tournamentId, session]);

  const act = useCallback(async (kind: ActionKind) => {
    if (actionLock.current || engine === "checking") return;
    actionLock.current = true;
    setActionPending(true);
    setUiError(null);
    try {
      if (engine === "connected" && session && !game.tournamentId.startsWith("demo-")) {
        const response = await fetch(API_ROOT + "/api/tournaments/" + encodeURIComponent(game.tournamentId) + "/actions", {
          method: "POST",
          headers: requestHeaders(session.accessToken, true),
          body: JSON.stringify({
            kind,
            expectedRevision: game.decisionRevision,
            ...(kind === "raise" ? { raiseTo: effectiveRaiseTo } : {}),
          }),
        });
        if (!response.ok) throw new Error(await apiError(response));
        setGame(await response.json() as TournamentView);
        return;
      }
      setGame((current) => applyDemoAction(current, kind, effectiveRaiseTo));
    } catch (error) {
      if (engine === "connected" && session && !game.tournamentId.startsWith("demo-")) {
        setUiError(error instanceof Error ? error.message : "La acción fue rechazada.");
        try {
          const snapshot = await fetch(API_ROOT + "/api/tournaments/" + encodeURIComponent(game.tournamentId), {
            headers: requestHeaders(session.accessToken),
          });
          if (snapshot.ok) setGame(await snapshot.json() as TournamentView);
        } catch {
          // Conserva el último snapshot conocido; nunca lo convierte en una partida demo.
        }
      }
    } finally {
      actionLock.current = false;
      setActionPending(false);
    }
  }, [effectiveRaiseTo, engine, game.decisionRevision, game.tournamentId, session]);

  useEffect(() => {
    function onKeyDown(event: KeyboardEvent) {
      if (tab !== "table" || game.completed || !legal || interactionPending) return;
      if (event.key.toLowerCase() === "f" && legal.canFold) act("fold");
      if (event.key.toLowerCase() === "c" && legal.canCheckCall) act("check_call");
      if (event.key.toLowerCase() === "r" && legal.canRaise) act("raise");
    }
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [act, game.completed, interactionPending, legal, tab]);

  const runEvaluation = async () => {
    setUiError(null);
    if (engine === "connected") {
      if (!session) {
        setUiError("La sesión local expiró; reinicia PokerLab.");
        return;
      }
      try {
        const response = await fetch(API_ROOT + "/api/evaluations", {
          method: "POST",
          headers: requestHeaders(session.accessToken, true),
          body: JSON.stringify({ tournaments: 100, seed: 20260817, bootstrapIterations: 2000 }),
        });
        if (!response.ok) throw new Error(await apiError(response));
        setEvaluation(await response.json() as EvaluationSummary);
        return;
      } catch (error) {
        setUiError(error instanceof Error ? error.message : "La evaluación no pudo ejecutarse.");
        return;
      }
    }
    setEvaluation(runDemoEvaluation(game.seed, 5000));
  };

  const downloadReplay = async (tournamentId = game.tournamentId) => {
    if (engine !== "connected" || !session || tournamentId.startsWith("demo-")) return;
    const response = await fetch(API_ROOT + "/api/tournaments/" + encodeURIComponent(tournamentId) + "/replay", {
      headers: requestHeaders(session.accessToken),
    });
    if (!response.ok) return;
    // Preserve u64 seeds and hashes exactly; parsing through JavaScript numbers
    // would round values above Number.MAX_SAFE_INTEGER.
    const blob = new Blob([await response.text()], { type: "application/json" });
    const url = URL.createObjectURL(blob);
    const anchor = document.createElement("a");
    anchor.href = url;
    anchor.download = tournamentId + ".replay.json";
    anchor.click();
    URL.revokeObjectURL(url);
  };

  const gate = useMemo(() => {
    if (!evaluation) return { text: "Sin evaluar", className: "gate-neutral" };
    if (evaluation.status === "strong") return { text: "Candidato fuerte", className: "gate-pass" };
    return { text: "Experimental", className: "gate-warning" };
  }, [evaluation]);

  return (
    <main className="app-shell">
      <header className="topbar">
        <div className="brand-lockup">
          <span className="brand-mark">P</span>
          <div><p className="eyebrow">LABORATORIO PRIVADO · SIN DINERO REAL</p><h1>PokerLab <span>SNG6</span></h1></div>
        </div>
        <nav className="tabs" aria-label="Secciones">
          <button className={tab === "table" ? "active" : ""} onClick={() => setTab("table")}>Mesa</button>
          <button className={tab === "evaluation" ? "active" : ""} onClick={() => setTab("evaluation")}>Evaluación</button>
          <button className={tab === "models" ? "active" : ""} onClick={() => setTab("models")}>Modelos</button>
        </nav>
        <div className={"engine-status engine-" + engine}>
          <i />{engine === "connected" ? "Motor Rust conectado" : engine === "checking" ? "Buscando motor" : "Demostración local"}
        </div>
      </header>

      {uiError && <div className="error-banner" role="alert"><span>!</span><p>{uiError}</p><button onClick={() => setUiError(null)} aria-label="Cerrar error">×</button></div>}

      {tab === "table" && (
        <section className="table-workspace">
          <aside className="side-panel tournament-panel">
            <div className="panel-title"><p className="eyebrow">TORNEO</p><span className="ruleset-chip">v1</span></div>
            <h2>Regular 6-Max</h2>
            <p className="panel-copy">Freezeout · 1,500 fichas · 65/35</p>
            <div className="stat-grid">
              <Stat label="Nivel" value={String(game.levelIndex + 1)} />
              <Stat label="Ciegas" value={level.smallBlind + " / " + level.bigBlind} accent />
              <Stat label="Mano" value={(((Math.max(1, game.handIndex) - 1) % SNG6_CONFIG.handsPerLevel) + 1) + " / 12"} />
              <Stat label="Premios" value="390 / 210" />
            </div>
            <label className="field-label" htmlFor="mode">Modo</label>
            <select id="mode" value={mode} disabled={interactionPending} onChange={(event) => newTournament(event.target.value as TournamentView["mode"])}>
              <option value="human">Humano contra 5 bots</option>
              <option value="auto">6 bots automáticos</option>
            </select>
            <label className="field-label" htmlFor="agent">Agente de los bots</label>
            <select
              id="agent"
              value={agent}
              disabled={interactionPending}
              onChange={(event) => void newTournament(mode, event.target.value as AgentSelection)}
            >
              <option value="baseline">Heurísticos mixtos (referencia)</option>
              <option value="tabular_mc">Monte Carlo tabular (entrenado · experimental)</option>
              <option value="onnx_smoke" disabled={!onnxStatus?.available}>ONNX GRU (humo · sin entrenar)</option>
            </select>
            {agent === "tabular_mc" && <p className="demo-note">Entrenado en 1.000 torneos por control Monte Carlo. Experimental: no garantiza victorias ni ha superado el gate.</p>}
            {agent === "onnx_smoke" && <p className="demo-note">El ONNX incluido valida inferencia y aislamiento; sus pesos no están entrenados y no representan fuerza.</p>}
            <button className="secondary-button" onClick={() => setShowStructure(true)}>Ver estructura completa</button>
            <button className="primary-button compact" disabled={interactionPending} onClick={() => newTournament()}>Nueva partida</button>
            <div className="seed-box"><span>SEMILLA</span><code>{game.seed}</code></div>
          </aside>

          <section className="table-column">
            <div className="table-meta"><span>MANO {game.handIndex}</span><strong>{game.street.toUpperCase()}</strong><span>{game.message}</span></div>
            <div className="felt" aria-label="Mesa de Texas Hold'em de seis asientos">
              <div className="felt-line" />
              {game.seats.map((seat) => (
                <article className={"seat " + seatPositions[seat.seat] + " " + seat.status + (game.actingSeat === seat.seat ? " acting" : "")} key={seat.seat}>
                  <span className="avatar">{seat.name.slice(0, 1)}</span>
                  <div className="seat-copy"><b>{seat.name}</b><strong>{formatNumber(seat.stack)}</strong><small>{seat.lastAction ?? (seat.isHuman ? "HUMANO" : "BOT INDEPENDIENTE")}</small></div>
                  {seat.isDealer && <em className="dealer">D</em>}
                  {seat.bet > 0 && <span className="seat-bet">{formatNumber(seat.bet)}</span>}
                  <div className="mini-cards">
                    {seat.cards?.map((card, index) => <CardFace card={card} key={index} />) ?? (seat.status !== "folded" && <><CardFace hidden /><CardFace hidden /></>)}
                  </div>
                </article>
              ))}
              <div className="board-area">
                <p>POZO <strong>{formatNumber(game.pot)}</strong></p>
                <div className="board-cards">
                  {Array.from({ length: 5 }, (_, index) => game.board[index] ? <CardFace card={game.board[index]} key={index} /> : <span className="empty-card" key={index}>·</span>)}
                </div>
              </div>
            </div>

            <div className="decision-bar">
              <div className="hero-summary">
                <span>{hero ? "Tus fichas" : "Modo automático"}</span>
                <strong>{hero ? formatNumber(hero.stack) : "Observador"}</strong>
              </div>
              {game.completed ? (
                <button className="primary-button finish-button" onClick={() => newTournament()}>Jugar otro torneo</button>
              ) : mode === "auto" ? (
                <button className="primary-button finish-button" onClick={() => { setTab("evaluation"); void runEvaluation(); }}>{engine === "connected" ? "Diagnóstico TAG · 100" : "Simular demo · 5,000"}</button>
              ) : (
                <>
                  <div className="raise-control">
                    <div><span>Subir a</span><output>{formatNumber(effectiveRaiseTo)}</output></div>
                    <input aria-label="Cantidad de subida" type="range" min={legal?.minRaiseTo ?? 0} max={legal?.maxRaiseTo ?? 1} step={1} value={effectiveRaiseTo} disabled={!legal?.canRaise || interactionPending} onChange={(event) => setRaiseTo(Number(event.target.value))} />
                  </div>
                  <div className="action-grid">
                    <button className="action fold-action" disabled={!legal?.canFold || interactionPending} onClick={() => act("fold")}><kbd>F</kbd> Retirarse</button>
                    <button className="action call-action" disabled={!legal?.canCheckCall || interactionPending} onClick={() => act("check_call")}><kbd>C</kbd> {legal?.callAmount ? "Igualar " + legal.callAmount : "Pasar"}</button>
                    <button className="action raise-action" disabled={!legal?.canRaise || interactionPending} onClick={() => act("raise")}><kbd>R</kbd> Subir</button>
                    <button className="action allin-action" disabled={!legal?.canAllIn || interactionPending} onClick={() => act("all_in")}>All-in</button>
                  </div>
                </>
              )}
            </div>
            <p className="demo-note">La interfaz usa una mano determinista de demostración si el motor Rust no está iniciado. Las métricas de fuerza solo son válidas desde evaluaciones del motor.</p>
          </section>

          <aside className="side-panel log-panel">
            <div className="panel-title"><p className="eyebrow">REGISTRO</p><span className="live-chip">EN VIVO</span></div>
            <ol>
              {game.logs.slice(0, 10).map((log, index) => <li key={log.id}><time>{String(index + 1).padStart(2, "0")}</time><p>{log.text}</p></li>)}
            </ol>
            <div className="integrity"><span>✓</span><p><b>Información protegida</b><small>Cada bot recibe solo su infoset legal. No existe canal entre agentes.</small></p></div>
            <div className="replay-list">
              <p className="eyebrow">REPLAYS RECIENTES</p>
               {game.completed && engine === "connected" && <button className="replay-download" onClick={() => void downloadReplay()}>Descargar replay SHA-256<span>JSON</span></button>}
               {replays.length === 0 ? <small>Aún no hay replays archivados.</small> : replays.slice(0, 3).map((replay) => <button key={replay.tournamentId} onClick={() => void downloadReplay(replay.tournamentId)} title={replay.replayHash}>{replay.tournamentId.slice(0, 12)}…<span>{replay.replayHash.slice(0, 8)}</span></button>)}
            </div>
          </aside>
        </section>
      )}

      {tab === "evaluation" && (
        <section className="dashboard">
          <div className="dashboard-heading"><div><p className="eyebrow">BANCO DE PRUEBAS</p><h2>Diagnóstico local TAG</h2><p>La corrida interactiva mide únicamente el candidato heurístico TAG y valida ROI, persistencia e intervalos. No evalúa el agente ONNX seleccionado en la mesa. Solo el ejecutable offline congelado de 100,000 torneos por lineup puede evaluar fuerza.</p></div><button className="primary-button" onClick={() => void runEvaluation()}>{engine === "connected" ? "Ejecutar TAG · 100" : "Ejecutar demo · 5,000"}</button></div>
          <div className="gate-row"><span className={"promotion-gate " + gate.className}>{gate.text}</span><code>candidato: {evaluation?.candidateAgentId ?? "baseline-tag-candidate-v1"} · corrida corta no certifica fuerza</code></div>
          <div className="metric-cards">
            <Stat label="Torneos" value={evaluation ? formatNumber(evaluation.tournaments) : "—"} />
            <Stat label="ROI" value={evaluation ? formatPercent(evaluation.roi) : "—"} accent />
            <Stat label="IC95%" value={evaluation ? formatPercent(evaluation.roiLow) + " a " + formatPercent(evaluation.roiHigh) : "—"} />
            <Stat label="Primer lugar" value={evaluation ? formatPercent(evaluation.firstRate) : "—"} />
            <Stat label="Cobro" value={evaluation ? formatPercent(evaluation.cashRate) : "—"} />
            <Stat label="Puesto medio" value={evaluation ? evaluation.avgPlace.toFixed(2) : "—"} />
          </div>
          <div className="evaluation-grid">
            <article><p className="eyebrow">LINEUPS HOLDOUT</p><h3>Batería pendiente</h3><ul><li>Random / nit / TAG / LAG</li><li>Calling station / shove push-fold</li><li>Mezcla heterogénea y snapshots</li></ul></article>
            <article><p className="eyebrow">PROTOCOLO FINAL</p><h3>100,000 torneos por lineup</h3><ul><li>Semillas comunes</li><li>Rotación completa por 6 asientos</li><li>Bootstrap agrupado por torneo</li></ul></article>
            <article><p className="eyebrow">LATENCIA LOCAL</p><h3>Objetivo p99 &lt; 2 s</h3><ul><li>Meta interna &lt; 100 ms</li><li>ONNX Runtime CPU</li><li>Memoria &lt; 1.5 GB</li></ul></article>
          </div>
        </section>
      )}

      {tab === "models" && (
        <section className="dashboard">
          <div className="dashboard-heading"><div><p className="eyebrow">REGISTRO DE AGENTES</p><h2>Modelos versionados</h2><p>El artefacto inicial es un baseline reproducible. Un modelo PPO exportado se incorpora solo después de pasar paridad PyTorch–ONNX.</p></div><span className="offline-badge">100% local al jugar</span></div>
          <div className="model-grid">
            <article className="model-card featured"><div><span className="model-dot" /><code>baseline_mixed_v1</code></div><h3>Bot heurístico mixto</h3><p>Distribución estocástica legal para verificar reglas, replays y evaluación.</p><dl><dt>Estado</dt><dd>Incluido</dd><dt>Formato</dt><dd>Rust nativo</dd><dt>Uso</dt><dd>Referencia</dd></dl></article>
            <article className="model-card"><div><span className={"model-dot " + (onnxStatus?.available ? "" : "dim")} /><code>ppo_sng6_gru_v1</code></div><h3>Actor recurrente</h3><p>GRU-256, máscara de acciones y cabezas de política, valor y puesto.</p><dl><dt>Estado</dt><dd>{onnxStatus?.available ? "Disponible · sin entrenar" : "No cargado"}</dd><dt>Formato</dt><dd>ONNX FP32 · CPU</dd><dt>Uso</dt><dd>Humo experimental</dd></dl>{onnxStatus?.modelSha256 && <code title="SHA-256 del modelo">{onnxStatus.modelSha256.slice(0, 16)}…</code>}</article>
            <article className="model-card"><div><span className="model-dot dim" /><code>league_exploiter_v1</code></div><h3>Atacante unilateral</h3><p>Busca fallos contra cinco copias congeladas del candidato.</p><dl><dt>Estado</dt><dd>Pendiente</dd><dt>Formato</dt><dd>PyTorch</dd><dt>Uso</dt><dd>Auditoría</dd></dl></article>
          </div>
          <div className="boundary-card"><span>◎</span><div><h3>Límite de seguridad</h3><p>PokerLab no incluye OCR, conexión a salas, lectura de pantalla ni automatización de apuestas externas. Está diseñado exclusivamente para simulación privada.</p></div></div>
        </section>
      )}

      <footer><span>RULESET <code>{SNG6_CONFIG.id}</code></span><span>Entrada 100 · pool 600 · sin rake</span><span>Reproducible por semilla</span></footer>

      {showStructure && (
        <div className="modal-backdrop" role="presentation" onMouseDown={(event) => { if (event.target === event.currentTarget) setShowStructure(false); }}>
          <section className="modal" role="dialog" aria-modal="true" aria-labelledby="structure-title">
            <div className="modal-heading"><div><p className="eyebrow">PRESET CERTIFICADO</p><h2 id="structure-title">Estructura Regular 6-Max</h2></div><button aria-label="Cerrar" onClick={() => setShowStructure(false)}>×</button></div>
            <div className="blind-list">{SNG6_CONFIG.blindLevels.map((item, index) => <div key={index}><span>Nivel {index + 1}</span><strong>{item.smallBlind} / {item.bigBlind}</strong><small>{item.hands} manos · sin ante</small></div>)}</div>
          </section>
        </div>
      )}
    </main>
  );
}
