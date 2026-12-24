import { useSettling } from "./Controls";
import type { NewGame } from "./engine";
import { formatNumber } from "./format";
import type { AgentSelection, ModelStatus, NewTable } from "./types";

const SEATS = 6;
const TURN_SECONDS = [20, 30, 45, 60, 90];

/** What the form holds, as typed. The page keeps it, so that it survives a look at
 *  another section, a whole tournament and an engine that stopped. */
export interface SetupDraft {
  people: number;
  names: string[];
  /** Null until someone chooses. */
  agent: AgentSelection | null;
  /** Each person plays from their own phone or computer. */
  devices: boolean;
  turnSeconds: number;
}

export const EMPTY_DRAFT: SetupDraft = {
  people: 1,
  names: Array<string>(SEATS).fill(""),
  agent: null,
  devices: false,
  turnSeconds: 30,
};

function crowd(people: number, devices: boolean): string {
  const bots = SEATS - people;
  if (people === 0) return "Los seis asientos son bots: verás directamente la clasificación final.";
  const rivals = bots === 0 ? "sin bots" : bots === 1 ? "contra 1 bot" : `contra ${bots} bots`;
  if (people === 1) return `Una persona ${rivals}.`;
  if (devices) return `${people} personas ${rivals}. Cada una entra con su enlace y ve solo sus cartas.`;
  return `${people} personas ${rivals}. Comparten esta pantalla: en cada turno las cartas siguen tapadas hasta que quien juega pulsa un botón.`;
}

export function Setup({ model, connected, busy, draft, onChange, onStart, onInvite }: {
  model: ModelStatus | null;
  connected: boolean;
  /** The engine is still answering something else. */
  busy: boolean;
  draft: SetupDraft;
  onChange: (draft: SetupDraft) => void;
  onStart: (game: NewGame) => void;
  /** Opens a table that each person joins from their own device, where the
   *  engine can have one. */
  onInvite?: (table: NewTable) => void;
}) {
  const { people, names } = draft;
  const devices = Boolean(onInvite) && draft.devices && people > 0;
  const turnSeconds = TURN_SECONDS.includes(draft.turnSeconds) ? draft.turnSeconds : EMPTY_DRAFT.turnSeconds;
  const { element, settled } = useSettling<HTMLButtonElement>();

  const trained = Boolean(model?.available && model.trained);
  const decisions = model?.training?.decisions;
  const rivals: { value: AgentSelection; title: string; detail: string; disabled?: boolean }[] = [
    {
      value: "trained",
      title: "Bot entrenado",
      detail: trained
        ? `Aprendió jugando sobre todo contra sí mismo${decisions ? `: ${formatNumber(Math.round(decisions / 1e6))} millones de decisiones` : ""}.`
        : "El motor no lo ha cargado.",
      disabled: !trained,
    },
    {
      value: "baseline",
      title: "Reglas fijas",
      detail: "Un estilo sencillo por asiento: cauto, agresivo, pagador, azar, todo o nada…",
    },
  ];
  // The engine may have come back without the model that was chosen.
  const chosen = rivals.find((rival) => rival.value === draft.agent && !rival.disabled);
  const agent = chosen?.value ?? (trained ? "trained" : "baseline");
  const placeholder = (index: number) => people === 1 ? "Tú" : `Persona ${index + 1}`;

  function start(event: React.FormEvent) {
    event.preventDefault();
    if (!settled()) return;
    const game = {
      people: names.slice(0, people).map((name, index) => name.trim() || placeholder(index)),
      agent,
    };
    if (devices && onInvite) onInvite({ ...game, turnSeconds });
    else onStart(game);
  }

  return (
    <form className="setup" onSubmit={start}>
      <p className="eyebrow">NUEVA PARTIDA</p>
      <h2>¿Quién juega?</h2>
      <fieldset>
        <legend>Personas en la mesa</legend>
        <div className="people">
          {Array.from({ length: SEATS + 1 }, (_, count) => (
            <label key={count}>
              <input type="radio" name="people" checked={people === count} onChange={() => onChange({ ...draft, people: count })} />
              <span>{count === 0 ? "Solo bots" : count}</span>
            </label>
          ))}
        </div>
        <p className="hint">{crowd(people, devices)}</p>
      </fieldset>
      {onInvite && people > 0 && (
        <fieldset>
          <legend>¿Dónde juegan?</legend>
          <div className="rivals">
            <label>
              <input type="radio" name="where" checked={!devices} onChange={() => onChange({ ...draft, devices: false })} />
              <b>En esta pantalla</b>
              <small>{people === 1 ? "Juegas aquí mismo." : "Se turnan frente a este equipo."}</small>
            </label>
            <label>
              <input type="radio" name="where" checked={devices} onChange={() => onChange({ ...draft, devices: true })} />
              <b>Cada quien en su teléfono o computadora</b>
              <small>Recibes un enlace y un código QR por persona. Solo funcionan en tu red y mientras la mesa esté abierta.</small>
            </label>
          </div>
        </fieldset>
      )}
      {devices && (
        <fieldset>
          <legend>Tiempo por turno</legend>
          <div className="people">
            {TURN_SECONDS.map((seconds) => (
              <label key={seconds}>
                <input type="radio" name="turn" checked={turnSeconds === seconds} onChange={() => onChange({ ...draft, turnSeconds: seconds })} />
                <span>{seconds} s</span>
              </label>
            ))}
          </div>
          <p className="hint">Si alguien no juega a tiempo, la mesa pasa o se retira por esa persona.</p>
        </fieldset>
      )}
      {people > 0 && (
        <fieldset>
          <legend>{people === 1 ? "Tu nombre" : "Nombres"}</legend>
          <div className="names">
            {names.slice(0, people).map((name, index) => (
              <input
                key={index}
                aria-label={`Nombre de la persona ${index + 1}`}
                maxLength={20}
                autoComplete="off"
                placeholder={placeholder(index)}
                value={name}
                onChange={(event) => onChange({ ...draft, names: names.with(index, event.target.value) })}
              />
            ))}
          </div>
        </fieldset>
      )}
      {people < SEATS && (
        <fieldset>
          <legend>Rivales</legend>
          <div className="rivals">
            {rivals.map((rival) => (
              <label key={rival.value}>
                <input
                  type="radio"
                  name="agent"
                  checked={agent === rival.value}
                  disabled={rival.disabled}
                  onChange={() => onChange({ ...draft, agent: rival.value })}
                />
                <b>{rival.title}</b>
                <small>{rival.detail}</small>
              </label>
            ))}
          </div>
        </fieldset>
      )}
      <button className="primary-button" ref={element} disabled={!connected || busy}>
        {!connected ? "Buscando motor…" : busy ? "Un momento…" : devices ? "Abrir la mesa" : "Empezar"}
      </button>
    </form>
  );
}
