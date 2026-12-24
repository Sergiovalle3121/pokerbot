/** What the table shows while the moves of the bots are played back. */

import type { ActionLog, LegalActions, TableFrame, TournamentView } from "./types";

/** `step` waits for a person at the end of every hand. */
export type Pace = "normal" | "fast" | "step";

export interface Playback {
  frames: TableFrame[];
  index: number;
  /** Log of the previous decision, newest first. */
  before: ActionLog[];
}

export interface TableState {
  /** Latest state the engine sent; it already includes every frame. */
  game: TournamentView;
  playback: Playback | null;
}

/** The answer to our own request: its frames are played back in order. */
export function receive(state: TableState | null, game: TournamentView): TableState {
  const frames = game.frames ?? [];
  const sameGame = state?.game.tournamentId === game.tournamentId;
  return {
    game,
    playback: frames.length > 0
      ? { frames, index: 0, before: sameGame ? state.game.logs : [] }
      : null,
  };
}

/** A copy of the game from elsewhere, such as another tab. Old news is ignored. */
export function receiveSnapshot(state: TableState | null, game: TournamentView): TableState | null {
  if (!state || state.game.tournamentId !== game.tournamentId) return state;
  if (game.decisionRevision <= state.game.decisionRevision) return state;
  return { game, playback: null };
}

/** What stays on the table once the engine has been looked for again. `found` is
 *  the saved game, or null if the engine does not have it any more. */
export function reattach(state: TableState | null, found: TournamentView | null): TableState | null {
  // A finished game needs nothing from the engine to show its standings.
  if (state?.game.completed) return state;
  if (!found) return null;
  // The same game may be in the middle of showing its last moves.
  if (state?.game.tournamentId === found.tournamentId) return receiveSnapshot(state, found);
  return { game: found, playback: null };
}

export function advance(state: TableState): TableState {
  if (!state.playback) return state;
  const index = state.playback.index + 1;
  return {
    ...state,
    playback: index < state.playback.frames.length ? { ...state.playback, index } : null,
  };
}

/** Jumps to the next hand result, or to the present when there is none. */
export function skip(state: TableState): TableState {
  if (!state.playback) return state;
  const { frames, index } = state.playback;
  const next = frames.findIndex((frame, position) => position > index && frame.result);
  return { ...state, playback: next < 0 ? null : { ...state.playback, index: next } };
}

export function currentFrame(state: TableState): TableFrame | null {
  return state.playback?.frames[state.playback.index] ?? null;
}

/** Log up to what is on screen, newest first, so that it never runs ahead. */
export function visibleLogs(state: TableState): ActionLog[] {
  if (!state.playback) return state.game.logs;
  const { frames, index, before } = state.playback;
  return frames
    .slice(0, index + 1)
    .flatMap((frame) => frame.logs)
    .reverse()
    .concat(before);
}

/** Milliseconds a frame stays on screen; null waits for a person. */
export function frameDelay(frame: TableFrame, pace: Pace, people: number): number | null {
  if (frame.result) {
    // Several people have to agree on when they have seen enough.
    if (pace === "step" || people > 1) return null;
    const reading = 2600
      + (frame.result.shown.length > 0 ? 2200 : 0)
      + (frame.result.eliminated.length > 0 ? 1200 : 0);
    return pace === "fast" ? reading / 2 : reading;
  }
  if (pace === "fast") return 260;
  const stillPlaying = frame.seats.some(
    (seat) => seat.isHuman && (seat.status === "active" || seat.status === "all-in"),
  );
  return stillPlaying ? 900 : 420;
}

export interface RaisePreset {
  label: string;
  raiseTo: number;
}

/** Usual sizes within the legal range, without repeated amounts. */
export function raisePresets(legal: LegalActions, ownBet: number, pot: number): RaisePreset[] {
  const toMatch = ownBet + legal.callAmount;
  const share = (fraction: number) => toMatch + Math.round(fraction * (pot + legal.callAmount));
  const presets = [
    { label: "Mínimo", raiseTo: legal.minRaiseTo },
    { label: "½ pozo", raiseTo: share(0.5) },
    { label: "Pozo", raiseTo: share(1) },
    { label: "Todo", raiseTo: legal.maxRaiseTo },
  ];
  return presets
    .map((preset) => ({ ...preset, raiseTo: clampRaise(legal, preset.raiseTo) }))
    .filter((preset, index, all) => (
      preset.label === "Mínimo"
      || preset.label === "Todo"
      || (preset.raiseTo > all[0].raiseTo && preset.raiseTo < legal.maxRaiseTo)
    ));
}

export function clampRaise(legal: LegalActions, raiseTo: number): number {
  return Math.min(legal.maxRaiseTo, Math.max(legal.minRaiseTo, Math.round(raiseTo)));
}
