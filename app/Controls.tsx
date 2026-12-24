import { useCallback, useEffect, useRef, useState } from "react";
import { formatNumber } from "./format";
import { CardFace } from "./Table";
import { clampRaise, raisePresets } from "./table-state";
import type { ActionKind, Card, LegalActions, SeatView, TableFrame } from "./types";

/** As long as Windows waits for the second half of a double click. */
const SETTLE_MS = 500;

/** Controls that just appeared, came back from behind a dialog or changed what
 *  they do look dim and ignore input for a moment: a click or key meant for what
 *  was on screen before must not play a hand or uncover somebody's cards. */
export function useSettling<T extends HTMLElement>(enabled = true) {
  const element = useRef<T>(null);
  const readyAt = useRef(Number.POSITIVE_INFINITY);
  const settle = useCallback(() => {
    readyAt.current = performance.now() + SETTLE_MS;
    element.current?.animate({ opacity: [0.5, 0.5, 1] }, SETTLE_MS);
  }, []);
  const settled = useCallback(() => performance.now() >= readyAt.current, []);
  useEffect(() => {
    if (enabled) settle();
  }, [enabled, settle]);
  return { element, settle, settled };
}

/** A key that is held down presses a focused button again and again. */
function pressOnce(event: React.KeyboardEvent) {
  if (event.repeat && event.key === "Enter") event.preventDefault();
}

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
  const { element, settle, settled } = useSettling<HTMLDivElement>(enabled);

  const raiseTo = clampRaise(legal, Number.parseInt(amount, 10) || legal.minRaiseTo);
  const sizes = legal.canRaise && legal.minRaiseTo < legal.maxRaiseTo;
  const callIsAllIn = legal.callAmount > 0 && legal.callAmount >= seat.stack;
  const raiseIsAllIn = raiseTo >= legal.maxRaiseTo;
  const opens = seat.bet + legal.callAmount === 0;

  const choose = useCallback((kind: "fold" | "check_call" | "raise") => {
    if (!enabled) return;
    // Every early press starts the wait again: a series of blind clicks must
    // not get past the question about an all-in.
    if (!settled()) return settle();
    const everything = (kind === "check_call" && callIsAllIn) || (kind === "raise" && raiseIsAllIn);
    if (everything && confirming !== kind) {
      setConfirming(kind);
      settle();
      return;
    }
    onAct(kind, raiseTo);
  }, [callIsAllIn, confirming, enabled, onAct, raiseIsAllIn, raiseTo, settle, settled]);

  // Passing is free, so folding would only give the hand away by mistake.
  const canFold = legal.canFold && legal.callAmount > 0;

  useEffect(() => {
    function onKeyDown(event: KeyboardEvent) {
      if (event.ctrlKey || event.metaKey || event.altKey || event.repeat) return;
      // Only the amount needs the keys. Sliders and radio buttons have no use for
      // letters, and people leave the focus on them.
      if (event.target instanceof Element && event.target.closest('input[type="number"]')) return;
      const key = event.key.toLowerCase();
      if (key === "f" && canFold) choose("fold");
      if (key === "c" && legal.canCheckCall) choose("check_call");
      if (key === "r" && legal.canRaise) choose("raise");
    }
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [canFold, choose, legal.canCheckCall, legal.canRaise]);

  /** Taken at any time, because an amount commits nothing by itself. */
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
    <div className="decision" ref={element}>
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
                onClick={() => {
                  if (!settled()) settle();
                  resize(String(preset.raiseTo));
                }}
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
          onKeyDown={pressOnce}
          onClick={() => choose("fold")}
        >
          Retirarse <kbd>F</kbd>
        </button>
        <button
          type="button"
          className={"action action-call" + (confirming === "check_call" ? " is-confirming" : "")}
          disabled={!enabled || !legal.canCheckCall}
          onKeyDown={pressOnce}
          onClick={() => choose("check_call")}
        >
          {confirming === "check_call" ? "¿Confirmas all-in?" : callLabel} <kbd>C</kbd>
        </button>
        {legal.canRaise && (
          <button
            type="button"
            className={"action action-raise" + (confirming === "raise" ? " is-confirming" : "")}
            disabled={!enabled}
            onKeyDown={pressOnce}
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
export function Narration({ frame, waits, enabled, onContinue, onSkip }: {
  frame: TableFrame;
  /** Nothing moves until someone presses the button. */
  waits: boolean;
  enabled: boolean;
  onContinue: () => void;
  onSkip: () => void;
}) {
  if (!frame.result) {
    return (
      <div className="narration">
        <p>{frame.message}</p>
        <SettledButton enabled={enabled} className="secondary-button" onPress={onSkip}>Saltar</SettledButton>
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
      {/* It takes the focus only when the game stops for it. */}
      <SettledButton key={frame.handIndex} enabled={enabled} focus={waits} className="primary-button" onPress={onContinue}>Continuar</SettledButton>
    </div>
  );
}

/** Mount it with a `key` for every new meaning it takes. */
export function SettledButton({ enabled = true, focus = false, strict = false, className, onPress, children }: {
  /** False while something in front of it takes the input. */
  enabled?: boolean;
  /** Takes the focus when it appears; never later, from somebody who is using it. */
  focus?: boolean;
  /** What it does cannot be undone: a series of blind clicks never presses it. */
  strict?: boolean;
  className: string;
  onPress: () => void;
  children: React.ReactNode;
}) {
  const { element, settle, settled } = useSettling<HTMLButtonElement>(enabled);
  const focusFirst = useRef(focus);
  useEffect(() => {
    if (focusFirst.current) element.current?.focus();
  }, [element]);
  function press() {
    if (settled()) onPress();
    else if (strict) settle();
  }
  return (
    <button type="button" ref={element} className={className} onKeyDown={pressOnce} onClick={press}>
      {children}
    </button>
  );
}

/** Keeps the cards covered until the person whose turn it is has the screen. */
export function Reveal({ name, enabled, onReveal }: { name: string; enabled: boolean; onReveal: () => void }) {
  return (
    <div className="narration">
      <p>Turno de <b>{name}</b>. Que nadie más mire la pantalla.</p>
      <SettledButton strict enabled={enabled} className="primary-button" onPress={onReveal}>Soy {name}: ver mis cartas</SettledButton>
    </div>
  );
}
