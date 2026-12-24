import { useCallback, useEffect, useRef, useState } from "react";
import { formatNumber } from "./format";
import { CardFace } from "./Table";
import { clampRaise, raisePresets } from "./table-state";
import type { ActionKind, Card, LegalActions, SeatView, TableFrame } from "./types";

/** A new decision ignores input this long, so that a click or key meant for
 *  what was on screen a moment before does not play a hand. */
const SETTLE_MS = 350;

export function OwnCards({ cards, seat }: { cards?: Card[]; seat: SeatView }) {
  return (
    <div className={"own-cards" + (seat.status === "folded" ? " is-folded" : "")}>
      <div>
        {cards
          ? cards.map((card) => <CardFace card={card} key={card.rank + card.suit} />)
          : <><CardFace /><CardFace /></>}
      </div>
      <p><span>{seat.name}</span><strong>{formatNumber(seat.stack)}</strong></p>
    </div>
  );
}

/** Mount it with a `key` per decision: amounts and confirmations start afresh. */
export function Decision({ legal, seat, pot, enabled, onAct }: {
  legal: LegalActions;
  seat: SeatView;
  pot: number;
  enabled: boolean;
  onAct: (kind: ActionKind, raiseTo: number) => void;
}) {
  const [amount, setAmount] = useState(String(legal.minRaiseTo));
  const [confirming, setConfirming] = useState<ActionKind | null>(null);
  const readyAt = useRef(Number.POSITIVE_INFINITY);

  const raiseTo = clampRaise(legal, Number.parseInt(amount, 10) || legal.minRaiseTo);
  const sizes = legal.canRaise && legal.minRaiseTo < legal.maxRaiseTo;
  const callIsAllIn = legal.callAmount > 0 && legal.callAmount >= seat.stack;
  const raiseIsAllIn = raiseTo >= legal.maxRaiseTo;
  const opens = seat.bet + legal.callAmount === 0;

  useEffect(() => {
    readyAt.current = performance.now() + SETTLE_MS;
  }, []);

  const choose = useCallback((kind: "fold" | "check_call" | "raise") => {
    if (!enabled || performance.now() < readyAt.current) return;
    const everything = (kind === "check_call" && callIsAllIn) || (kind === "raise" && raiseIsAllIn);
    if (everything && confirming !== kind) {
      setConfirming(kind);
      return;
    }
    onAct(kind, raiseTo);
  }, [callIsAllIn, confirming, enabled, onAct, raiseIsAllIn, raiseTo]);

  // Passing is free, so folding would only give the hand away by mistake.
  const canFold = legal.canFold && legal.callAmount > 0;

  useEffect(() => {
    function onKeyDown(event: KeyboardEvent) {
      if (event.ctrlKey || event.metaKey || event.altKey || event.repeat) return;
      if (event.target instanceof Element && event.target.closest("input, select, textarea")) return;
      const key = event.key.toLowerCase();
      if (key === "f" && canFold) choose("fold");
      if (key === "c" && legal.canCheckCall) choose("check_call");
      if (key === "r" && legal.canRaise) choose("raise");
    }
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [canFold, choose, legal.canCheckCall, legal.canRaise]);

  function resize(value: string) {
    setAmount(value);
    setConfirming(null);
  }

  const callLabel = legal.callAmount === 0
    ? "Pasar"
    : `Igualar ${formatNumber(legal.callAmount)}${callIsAllIn ? " · all-in" : ""}`;
  const raiseLabel = raiseIsAllIn
    ? `All-in ${formatNumber(raiseTo)}`
    : `${opens ? "Apostar" : "Subir a"} ${formatNumber(raiseTo)}`;

  return (
    <div className="decision">
      {sizes && (
        <div className="raise-control">
          <label>
            <span>{opens ? "Apostar" : "Subir a"}</span>
            <input
              type="number"
              inputMode="numeric"
              min={legal.minRaiseTo}
              max={legal.maxRaiseTo}
              value={amount}
              disabled={!enabled}
              onChange={(event) => resize(event.target.value)}
              onBlur={() => setAmount(String(raiseTo))}
            />
          </label>
          <input
            type="range"
            aria-label="Cantidad de la apuesta"
            min={legal.minRaiseTo}
            max={legal.maxRaiseTo}
            value={raiseTo}
            disabled={!enabled}
            onChange={(event) => resize(event.target.value)}
          />
          <div className="presets">
            {raisePresets(legal, seat.bet, pot).map((preset) => (
              <button
                key={preset.label}
                type="button"
                aria-pressed={preset.raiseTo === raiseTo}
                disabled={!enabled}
                onClick={() => resize(String(preset.raiseTo))}
              >
                {preset.label}
              </button>
            ))}
          </div>
        </div>
      )}
      <div className="actions">
        <button
          type="button"
          className="action"
          disabled={!enabled || !canFold}
          title={canFold ? undefined : "Puedes pasar sin poner fichas"}
          onClick={() => choose("fold")}
        >
          Retirarse <kbd>F</kbd>
        </button>
        <button
          type="button"
          className={"action action-call" + (confirming === "check_call" ? " is-confirming" : "")}
          disabled={!enabled || !legal.canCheckCall}
          onClick={() => choose("check_call")}
        >
          {confirming === "check_call" ? "¿Confirmas all-in?" : callLabel} <kbd>C</kbd>
        </button>
        {legal.canRaise && (
          <button
            type="button"
            className={"action action-raise" + (confirming === "raise" ? " is-confirming" : "")}
            disabled={!enabled}
            onClick={() => choose("raise")}
          >
            {confirming === "raise" ? "¿Confirmas all-in?" : raiseLabel} <kbd>R</kbd>
          </button>
        )}
      </div>
    </div>
  );
}

/** What is being played back, with a way to get past it. */
export function Narration({ frame, waits, onContinue, onSkip }: {
  frame: TableFrame;
  /** Nothing moves until someone presses the button. */
  waits: boolean;
  onContinue: () => void;
  onSkip: () => void;
}) {
  if (!frame.result) {
    return (
      <div className="narration">
        <p>{frame.message}</p>
        <button type="button" className="secondary-button" onClick={onSkip}>Saltar</button>
      </div>
    );
  }
  return (
    <div className="narration is-result">
      <div>
        {frame.logs.map((log) => <p key={log.id}>{log.text}</p>)}
        {frame.result.shown.map((hand) => (
          <small key={hand.seat}>{frame.seats[hand.seat].name}: {hand.hand}</small>
        ))}
      </div>
      <ContinueButton key={frame.handIndex} waits={waits} onContinue={onContinue} />
    </div>
  );
}

function ContinueButton({ waits, onContinue }: { waits: boolean; onContinue: () => void }) {
  const button = useRef<HTMLButtonElement>(null);
  // Only when the game stops for it; otherwise it would steal the focus.
  useEffect(() => {
    if (waits) button.current?.focus();
  }, [waits]);
  return <button type="button" ref={button} className="primary-button" onClick={onContinue}>Continuar</button>;
}

/** Keeps the cards covered until the person whose turn it is has the screen. */
export function Reveal({ name, onReveal }: { name: string; onReveal: () => void }) {
  return (
    <div className="narration">
      <p>Turno de <b>{name}</b>. Que nadie más mire la pantalla.</p>
      <button type="button" className="primary-button" onClick={onReveal}>Soy {name}: ver mis cartas</button>
    </div>
  );
}
