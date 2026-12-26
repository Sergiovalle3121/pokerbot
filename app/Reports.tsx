import { SNG6_CONFIG } from "./config";
import { formatNumber, formatPercent, formatSignedPercent } from "./format";
import type { AgentSelection, EvaluationGroup, EvaluationSummary, MeasuredResult, ModelStatus } from "./types";

/** Tournaments of the quick test. */
export const LOCAL_TOURNAMENTS = 100;

export interface LocalTest {
  running: boolean;
  /** Result of the last one that finished. */
  summary: EvaluationSummary | null;
}

export function Stat({ label, value, accent = false }: { label: string; value: string; accent?: boolean }) {
  return <div className={"stat" + (accent ? " stat-accent" : "")}><span>{label}</span><strong>{value}</strong></div>;
}

const NO_ENGINE = "El motor no está conectado.";

/** What the whole bot won, if it does more than ask its network. Then its network alone played
 *  the other groups. */
const WHOLE_BOT = "whole_bot";

/** How far the evidence about a model goes, in a few words. */
export function modelLabel(model: ModelStatus | null): string {
  if (!model?.available) return "No cargado";
  if (model.strengthLabel !== "strong") return "Experimental";
  const parts = model.evaluation?.groups.some((group) => group.id === WHOLE_BOT);
  return parts ? "Su red superó el protocolo completo, y el bot, su parte" : "Superó el protocolo completo";
}

function MeasuredRow({ result, kind, digits }: {
  result: MeasuredResult;
  kind: "total" | "opponent" | "reference";
  digits?: 0 | 1;
}) {
  return (
    <tr className={`is-${kind}`}>
      <th scope="row">{result.name}</th>
      <td>{formatSignedPercent(result.roi, digits)}</td>
      <td>{formatSignedPercent(result.roiLow, digits)} a {formatSignedPercent(result.roiHigh, digits)}</td>
      <td>{formatPercent(result.firstRate)}</td>
      <td>{formatPercent(result.cashRate)}</td>
      <td>{formatNumber(result.tournaments)}</td>
    </tr>
  );
}

function MeasuredGroup({ group }: { group: EvaluationGroup }) {
  const whole = group.id === WHOLE_BOT;
  // What working out the river adds is small.
  const digits = whole ? 1 : 0;
  return (
    <article className="measured">
      <h3>{group.title}</h3>
      <p>{group.description}</p>
      <div className="table-scroll">
        <table>
          <thead>
            <tr><th scope="col">{whole ? "Quién jugó" : "Rivales"}</th><th scope="col">ROI</th><th scope="col">Margen 95 %</th><th scope="col">Gana</th><th scope="col">Cobra</th><th scope="col">Torneos</th></tr>
          </thead>
          <tbody>
            {group.total && <MeasuredRow result={group.total} kind="total" digits={digits} />}
            {group.opponents.map((result) => <MeasuredRow key={result.name} result={result} kind="opponent" digits={digits} />)}
          </tbody>
          {group.references.length > 0 && (
            <tbody>
              <tr className="is-divider"><th scope="colgroup" colSpan={6}>Otros jugadores contra los mismos rivales</th></tr>
              {group.references.map((result) => <MeasuredRow key={result.name} result={result} kind="reference" />)}
            </tbody>
          )}
        </table>
      </div>
    </article>
  );
}

export function EvaluationReport({ model, test: { running, summary }, onTest }: {
  model: ModelStatus | null;
  test: LocalTest;
  /** Null while there is no engine to play the tournaments. */
  onTest: ((agent: AgentSelection) => void) | null;
}) {
  const trained = Boolean(model?.available && model.trained);
  const groups = model?.evaluation?.groups ?? [];

  return (
    <section className="dashboard">
      <div className="dashboard-heading">
        <p className="eyebrow">BANCO DE PRUEBAS</p>
        <h2>¿Qué tan bien juega?</h2>
        <p>
          El ROI es lo que se gana de media por torneo respecto a la entrada: +50 % son 50 fichas de cada 100,
          y −100 % es no cobrar nunca. Ningún bot gana siempre: en un torneo suelto la suerte pesa mucho.
        </p>
      </div>

      {groups.map((group) => <MeasuredGroup group={group} key={group.id} />)}
      {groups.length === 0 && (
        <p className="empty-note">
          {model?.available ? "El modelo cargado no trae resultados publicados." : model?.error ?? NO_ENGINE}
        </p>
      )}

      <article className="measured">
        <h3>Prueba rápida en este equipo</h3>
        <p>
          Juega {LOCAL_TOURNAMENTS} torneos contra los estilos de reglas fijas, con los que el bot también se entrenó.
          Son muy pocos para medir fuerza: sirve para comprobar que todo funciona. Solo el ejecutable offline congelado de 100,000 torneos por lineup puede evaluar fuerza.
        </p>
        <div className="button-row">
          <button type="button" className="primary-button" disabled={!onTest || !trained || running} onClick={() => onTest?.("trained")}>
            {running ? "Jugando…" : "Probar el bot entrenado"}
          </button>
          <button type="button" className="secondary-button" disabled={!onTest || running} onClick={() => onTest?.("baseline")}>
            Probar el estilo cauto (TAG)
          </button>
        </div>
        {summary && (
          <>
            <div className="metric-cards" aria-live="polite">
              <Stat label="ROI" value={formatSignedPercent(summary.roi)} accent />
              <Stat label="Margen 95 %" value={`${formatSignedPercent(summary.roiLow)} a ${formatSignedPercent(summary.roiHigh)}`} />
              <Stat label="Gana" value={formatPercent(summary.firstRate)} />
              <Stat label="Cobra" value={formatPercent(summary.cashRate)} />
              <Stat label="Puesto medio" value={summary.avgPlace.toFixed(2)} />
            </div>
            <p className="hint">Jugador medido: <code>{summary.candidateAgentId}</code></p>
          </>
        )}
      </article>
    </section>
  );
}

function trainingFacts(model: ModelStatus): [string, string][] {
  const facts: [string, string][] = [["Evidencia", modelLabel(model)]];
  const { decisions, seconds } = model.training ?? {};
  if (decisions) facts.push(["Decisiones", formatNumber(decisions)]);
  if (seconds) facts.push(["Tiempo", `${(seconds / 3600).toFixed(1)} h en CPU`]);
  if (model.modelSha256) facts.push(["SHA-256", `${model.modelSha256.slice(0, 16)}…`]);
  return facts;
}

export function ModelsReport({ model }: { model: ModelStatus | null }) {
  return (
    <section className="dashboard">
      <div className="dashboard-heading">
        <p className="eyebrow">JUGADORES DISPONIBLES</p>
        <h2>Modelos</h2>
        <p>Todos juegan dentro de este equipo y ven solo lo que vería una persona en su asiento: sus dos cartas, la mesa y las apuestas.</p>
      </div>
      <div className="model-grid">
        <article className="model-card is-featured">
          <h3>{model?.trained ? "Bot entrenado" : "Modelo cargado"}</h3>
          <code>{model?.agentId ?? "ninguno"}</code>
          <p>{model?.available ? model.description ?? "Sin descripción." : model?.error ?? NO_ENGINE}</p>
          {model?.available && (
            <dl>{trainingFacts(model).map(([name, value]) => <div key={name}><dt>{name}</dt><dd>{value}</dd></div>)}</dl>
          )}
        </article>
        <article className="model-card">
          <h3>Reglas fijas</h3>
          <code>baseline_mixed_v1</code>
          <p>Seis estilos escritos a mano: cauto (TAG), agresivo (LAG), muy cauto (nit), pagador, azar y todo o nada. Sirven de referencia y de rivales fáciles.</p>
          <dl><div><dt>Evidencia</dt><dd>Referencia</dd></div><div><dt>Formato</dt><dd>Rust</dd></div></dl>
        </article>
      </div>
      <div className="boundary-card">
        <h3>Límite de seguridad</h3>
        <p>PokerLab no incluye OCR, conexión a salas, lectura de pantalla ni automatización de apuestas externas. Está diseñado exclusivamente para simulación privada.</p>
      </div>
      <p className="hint">Reglas: <code>{SNG6_CONFIG.id}</code></p>
    </section>
  );
}
