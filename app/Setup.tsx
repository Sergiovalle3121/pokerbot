import { useState } from "react";
import { useSettling } from "./Controls";
import type { NewGame } from "./engine";
import { formatNumber } from "./format";
import type { AgentSelection, ModelStatus } from "./types";

const SEATS = 6;

function crowd(people: number): string {
  const bots = SEATS - people;
  if (people === 0) return "Los seis asientos son bots: verás directamente la clasificación final.";
  const rivals = bots === 0 ? "sin bots" : bots === 1 ? "contra 1 bot" : `contra ${bots} bots`;
  if (people === 1) return `Una persona ${rivals}.`;
  return `${people} personas ${rivals}. Comparten esta pantalla: en cada turno las cartas siguen tapadas hasta que quien juega pulsa un botón.`;
}

export function Setup({ model, connected, busy, initial, onStart }: {
  model: ModelStatus | null;
  connected: boolean;
  /** The engine is still answering something else. */
  busy: boolean;
  initial: NewGame | null;
  onStart: (game: NewGame) => void;
}) {
  const [people, setPeople] = useState(initial?.people.length ?? 1);
  const [names, setNames] = useState<string[]>(() => (
    Array.from({ length: SEATS }, (_, index) => initial?.people[index] ?? "")
  ));
  const [chosen, setChosen] = useState<AgentSelection | null>(initial?.agent ?? null);
  const { element, settled } = useSettling<HTMLButtonElement>();

  const trained = Boolean(model?.available && model.trained);
  const agent = chosen ?? (trained ? "trained" : "baseline");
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
  if (model?.available && !model.trained) {
    rivals.push({
      value: "onnx_smoke",
      title: "Modelo de prueba",
      detail: "Sin entrenar: solo sirve para comprobar el motor.",
    });
  }

  function start(event: React.FormEvent) {
    event.preventDefault();
    if (!settled()) return;
    onStart({
      people: names.slice(0, people).map((name, index) => (
        name.trim() || (people === 1 ? "Tú" : `Persona ${index + 1}`)
      )),
      agent,
    });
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
              <input type="radio" name="people" checked={people === count} onChange={() => setPeople(count)} />
              <span>{count === 0 ? "Solo bots" : count}</span>
            </label>
          ))}
        </div>
        <p className="hint">{crowd(people)}</p>
      </fieldset>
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
                placeholder={people === 1 ? "Tú" : `Persona ${index + 1}`}
                value={name}
                onChange={(event) => setNames(names.map((old, seat) => seat === index ? event.target.value : old))}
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
                  onChange={() => setChosen(rival.value)}
                />
                <b>{rival.title}</b>
                <small>{rival.detail}</small>
              </label>
            ))}
          </div>
        </fieldset>
      )}
      <button className="primary-button" ref={element} disabled={!connected || busy}>
        {!connected ? "Buscando motor…" : busy ? "Un momento…" : "Empezar"}
      </button>
    </form>
  );
}
