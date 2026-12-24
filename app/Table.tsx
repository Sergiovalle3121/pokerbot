import { formatNumber, formatPlace } from "./format";
import type { Card, HandResult, SeatView, Street, TableFrame, TournamentView } from "./types";

const SUIT_NAMES: Record<Card["suit"], string> = {
  "♠": "picas",
  "♥": "corazones",
  "♦": "diamantes",
  "♣": "tréboles",
};

export const STREET_NAMES: Record<Street, string> = {
  preflop: "Preflop",
  flop: "Flop",
  turn: "Turn",
  river: "River",
  showdown: "Fin de la mano",
};

export function CardFace({ card }: { card?: Card }) {
  if (!card) return <span className="card card-back" role="img" aria-label="Carta tapada" />;
  const red = card.suit === "♥" || card.suit === "♦";
  return (
    <span className={"card" + (red ? " card-red" : "")} role="img" aria-label={`${card.rank} de ${SUIT_NAMES[card.suit]}`}>
      <b>{card.rank}</b><span>{card.suit}</span>
    </span>
  );
}

function seatCaption(seat: SeatView, won: number | undefined): string {
  if (won) return `+${formatNumber(won)}`;
  if (seat.status === "out" && seat.place) return formatPlace(seat.place);
  return seat.lastAction ?? (seat.isHuman ? "Persona" : "Bot");
}

function Seat({ seat, position, acting, own, result }: {
  seat: SeatView;
  position: number;
  acting: boolean;
  /** Its cards are shown next to the controls, not here. */
  own: boolean;
  result?: HandResult;
}) {
  const shown = result?.shown.find((hand) => hand.seat === seat.seat);
  const won = result?.winners.find((winner) => winner.seat === seat.seat)?.amount;
  const inHand = seat.status === "active" || seat.status === "all-in";
  const classes = ["seat", `seat-${position}`, `is-${seat.status}`];
  if (acting) classes.push("is-acting");
  if (own) classes.push("is-own");
  if (won) classes.push("is-winner");
  return (
    <article className={classes.join(" ")} aria-label={seat.name}>
      <div className={"seat-cards" + (shown ? " is-shown" : "")}>
        {shown
          ? shown.cards.map((card) => <CardFace card={card} key={card.rank + card.suit} />)
          : inHand && !own && !result && <><CardFace /><CardFace /></>}
      </div>
      <div className="seat-box">
        <b>{seat.name}</b>
        <strong>{formatNumber(seat.stack)}</strong>
        <small>{seatCaption(seat, won)}</small>
        {seat.isDealer && <em title="Repartidor">D</em>}
      </div>
      {seat.bet > 0 && <span className="seat-bet">{formatNumber(seat.bet)}</span>}
    </article>
  );
}

export function TableView({ table, bottomSeat, ownSeat }: {
  table: TableFrame | TournamentView;
  /** Seat drawn at the bottom; the others follow clockwise. */
  bottomSeat: number;
  ownSeat: number | null;
}) {
  const result = "result" in table ? table.result : undefined;
  // Once the hand is over the pot is empty; what was in it is still news.
  const pot = result ? result.winners.reduce((sum, winner) => sum + winner.amount, 0) : table.pot;
  return (
    <div className="felt" role="group" aria-label="Mesa de Texas Hold'em de seis asientos">
      {table.seats.map((seat) => (
        <Seat
          key={seat.seat}
          seat={seat}
          position={(seat.seat - bottomSeat + table.seats.length) % table.seats.length}
          acting={table.actingSeat === seat.seat}
          own={seat.seat === ownSeat}
          result={result}
        />
      ))}
      <div className="board">
        <p>Pozo <strong>{formatNumber(pot)}</strong></p>
        <div>
          {Array.from({ length: 5 }, (_, index) => table.board[index]
            ? <CardFace card={table.board[index]} key={index} />
            : <span className="card card-empty" key={index} />)}
        </div>
      </div>
    </div>
  );
}
