import { SettledButton } from "./Controls";
import { formatNumber, formatPlace } from "./format";
import type { TournamentView } from "./types";

function headline(game: TournamentView): string {
  const people = game.seats.filter((seat) => seat.isHuman);
  const winner = game.seats.find((seat) => seat.place === 1);
  if (people.length === 1 && people[0].place) {
    return people[0].place === 1 ? "¡Ganaste el torneo!" : `Terminaste en ${formatPlace(people[0].place)}`;
  }
  return winner ? `${winner.name} gana el torneo` : "Terminó el torneo";
}

export function Standings({ game, onAgain, onDownload }: {
  game: TournamentView;
  onAgain: () => void;
  onDownload: () => void;
}) {
  const ranking = [...game.seats].sort((a, b) => (a.place ?? 9) - (b.place ?? 9));
  return (
    <section className="standings">
      <p className="eyebrow">FIN DEL TORNEO · {game.handIndex} MANOS</p>
      <h2>{headline(game)}</h2>
      <ol>
        {ranking.map((seat) => (
          <li key={seat.seat} className={seat.isHuman ? "is-person" : undefined}>
            <span>{seat.place ? `${seat.place}.º` : "—"}</span>
            <b>{seat.name}</b>
            <strong>{seat.prize ? `Cobra ${formatNumber(seat.prize)}` : ""}</strong>
          </li>
        ))}
      </ol>
      <div className="button-row">
        <SettledButton strict className="primary-button" onPress={onAgain}>Jugar otra vez</SettledButton>
        <button type="button" className="secondary-button" onClick={onDownload}>Descargar historial</button>
      </div>
      <p className="hint">Semilla {game.seed}: con ella se puede repetir y comprobar cada carta.</p>
    </section>
  );
}
