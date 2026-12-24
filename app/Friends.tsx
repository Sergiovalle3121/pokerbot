import { useEffect, useState } from "react";
import { SettledButton } from "./Controls";
import { formatNumber } from "./format";
import type { FriendsTable, InvitedPerson, SeatLink } from "./types";

const TITLES: Record<FriendsTable["phase"], string> = {
  lobby: "Invita a tus amigos",
  playing: "Partida en curso",
  finished: "Terminó el torneo",
  closed: "Mesa cerrada",
};

/** A QR code as the engine sends it: one text per row, `1` for a dark square. */
function QrCode({ rows, label }: { rows: string[]; label: string }) {
  // Scanners expect four light squares around the code.
  const margin = 4;
  const size = rows.length + 2 * margin;
  let path = "";
  rows.forEach((row, y) => {
    for (let x = 0; x < row.length; x += 1) {
      if (row[x] !== "1") continue;
      let end = x;
      while (row[end + 1] === "1") end += 1;
      const width = end - x + 1;
      path += `M${x + margin} ${y + margin}h${width}v1h-${width}z`;
      x = end;
    }
  });
  return (
    <svg className="qr" viewBox={`0 0 ${size} ${size}`} role="img" aria-label={label} shapeRendering="crispEdges">
      <rect width={size} height={size} fill="#fff" />
      <path d={path} fill="#000" />
    </svg>
  );
}

function presence(person: InvitedPerson, table: FriendsTable): { text: string; tone: string } {
  if (person.place) return { text: `${person.place}.º lugar`, tone: "" };
  if (!person.connected) return { text: table.phase === "lobby" ? "Sin entrar" : "Desconectado", tone: " is-away" };
  if (person.away) return { text: "Ausente", tone: " is-away" };
  // Whoever else has the link sees the same cards: the owner should know.
  if (person.devices > 1) return { text: `Conectado en ${person.devices} dispositivos`, tone: " is-away" };
  return { text: "Conectado", tone: " is-on" };
}

function Invitation({ person, table, link }: { person: InvitedPerson; table: FriendsTable; link: SeatLink | null }) {
  const [copied, setCopied] = useState(false);
  useEffect(() => {
    if (!copied) return;
    const timer = window.setTimeout(() => setCopied(false), 2000);
    return () => window.clearTimeout(timer);
  }, [copied]);
  const state = presence(person, table);
  const url = link?.url ?? person.local;

  return (
    <li className="friend">
      {link && <QrCode rows={link.qr} label={`Código QR del enlace de ${person.name}`} />}
      <h3>{person.name}<span className={`chip${state.tone}`}>{state.text}</span></h3>
      <input readOnly aria-label={`Enlace de ${person.name}`} value={url} onFocus={(event) => event.target.select()} />
      <div className="button-row">
        <button type="button" className="secondary-button" onClick={() => void navigator.clipboard?.writeText(url).then(() => setCopied(true), () => undefined)}>
          {copied ? "Copiado" : "Copiar enlace"}
        </button>
        <a className="secondary-button" href={person.local} target="_blank" rel="noreferrer">Abrir en este equipo</a>
      </div>
    </li>
  );
}

/** The table for friends as its owner sees it: whom to invite and how it goes.
 *  Nobody's cards are here; each person sees their own on their own device. */
export function FriendsHost({ table, busy, onStart, onClose, onDownload }: {
  table: FriendsTable;
  /** The engine is still answering something else. */
  busy: boolean;
  onStart: () => void;
  onClose: () => void;
  onDownload: () => void;
}) {
  const addresses = table.people[0]?.links.map((link) => link.address) ?? [];
  const [chosen, setChosen] = useState<string | null>(null);
  const address = addresses.includes(chosen ?? "") ? chosen : addresses[0] ?? null;
  const missing = table.people.filter((person) => !person.connected).map((person) => person.name);
  const winner = table.seats.find((seat) => seat.place === 1);
  const ranking = [...table.seats].sort((a, b) => (a.place ?? 0) - (b.place ?? 0) || b.stack - a.stack);
  const lobby = table.phase === "lobby";
  const minutes = Math.max(1, Math.ceil((table.closesInSeconds ?? 0) / 60));

  const invitations = (
    <>
      {addresses.length > 1 && (
        <fieldset>
          <legend>Red por la que entran</legend>
          <div className="people">
            {addresses.map((item) => (
              <label key={item}>
                <input type="radio" name="address" checked={address === item} onChange={() => setChosen(item)} />
                <span>{item}</span>
              </label>
            ))}
          </div>
        </fieldset>
      )}
      {addresses.length === 0 && (
        <p className="warning-note">Este equipo no está en ninguna red local: por ahora solo se puede entrar desde este mismo equipo.</p>
      )}
      <ul className="friends-people">
        {table.people.map((person) => (
          <Invitation key={person.seat} person={person} table={table} link={person.links.find((link) => link.address === address) ?? null} />
        ))}
      </ul>
      <p className="hint">
        Cada enlace es la llave de un asiento: mándalo solo a esa persona. Funciona únicamente en tu red (la misma Wi-Fi, o una red privada como Tailscale) y mientras esta mesa esté abierta. Si un teléfono no lo abre, revisa que el cortafuegos de este equipo permita la conexión.
      </p>
    </>
  );

  return (
    <section className="setup friends">
      <p className="eyebrow">MESA CON AMIGOS · SIN DINERO REAL</p>
      <h2>{table.phase === "finished" && winner ? `${winner.name} gana el torneo` : TITLES[table.phase]}</h2>
      {lobby ? (
        <>
          <p>Cada persona abre su enlace en su teléfono o computadora y ve solo sus cartas. Los demás asientos los juega el bot. Cuando estén todos, pulsa Empezar.</p>
          {invitations}
          <p className="hint">
            {missing.length === 0 ? "Ya entraron todos." : `Falta que entre: ${missing.join(", ")}.`} Si nadie empieza, la mesa se cierra sola en {minutes} min.
          </p>
        </>
      ) : (
        <>
          <p className="table-meta">
            <span>Mano {table.handIndex}</span>
            <strong>Nivel {table.levelIndex + 1}</strong>
            <span>{table.turnSeconds} s por turno</span>
          </p>
          <ol className="friends-seats">
            {ranking.map((seat) => {
              const person = table.people.find((item) => item.seat === seat.seat);
              const state = person && presence(person, table);
              return (
                <li key={seat.seat} className={seat.isHuman ? "is-person" : undefined}>
                  <span>{seat.place ? `${seat.place}.º` : "—"}</span>
                  <b>{seat.name}</b>
                  {state && !seat.place ? <span className={`chip${state.tone}`}>{state.text}</span> : <span />}
                  <strong>{seat.prize ? `Cobra ${formatNumber(seat.prize)}` : seat.place ? "" : formatNumber(seat.stack)}</strong>
                </li>
              );
            })}
          </ol>
          {table.phase === "playing" && (
            <details>
              <summary>Ver los enlaces otra vez</summary>
              {invitations}
            </details>
          )}
          {table.phase === "finished" && <p className="hint">La mesa se cierra sola en {minutes} min.</p>}
        </>
      )}
      <div className="button-row">
        {lobby && <SettledButton strict enabled={!busy} className="primary-button" onPress={onStart}>Empezar</SettledButton>}
        {table.phase === "finished" && table.saved && <button type="button" className="secondary-button" onClick={onDownload}>Descargar historial</button>}
        <CloseButton key={table.phase} warns={table.phase === "playing"} onClose={onClose} />
      </div>
    </section>
  );
}

/** Closing a table that is being played leaves the tournament unfinished, so it
 *  takes a second press. */
function CloseButton({ warns, onClose }: { warns: boolean; onClose: () => void }) {
  const [asked, setAsked] = useState(false);
  useEffect(() => {
    if (!asked) return;
    const timer = window.setTimeout(() => setAsked(false), 5000);
    return () => window.clearTimeout(timer);
  }, [asked]);
  if (warns && !asked) {
    return <button type="button" className="secondary-button" onClick={() => setAsked(true)}>Cerrar la mesa</button>;
  }
  return (
    <SettledButton key={String(asked)} strict className="secondary-button" onPress={onClose}>
      {asked ? "La partida queda sin terminar: pulsa otra vez para cerrar" : "Cerrar la mesa"}
    </SettledButton>
  );
}
