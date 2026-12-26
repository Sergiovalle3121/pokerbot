// Las personas inventadas que juegan contra el bot oficial al grabar: cada una prueba algo distinto.

/** Un sorteo sencillo de 0 a 1, para que cada partida se pueda repetir. */
export function dado(semilla) {
  let s = semilla | 0;
  return () => {
    s = (s + 0x6d2b79f5) | 0;
    let t = Math.imul(s ^ (s >>> 15), 1 | s);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 2 ** 32;
  };
}
const retirarse = (v) => ({ kind: v.legalActions.callAmount > 0 ? "fold" : "check_call" }), igualar = () => ({ kind: "check_call" });
/** Una subida a `hasta`, dentro de lo que se puede; si no se puede, con todo o igualar. */
function subir(v, hasta) {
  const l = v.legalActions;
  if (!l.canRaise) return l.canAllIn ? { kind: "all_in" } : igualar();
  return { kind: "raise", raiseTo: Math.min(l.maxRaiseTo, Math.max(l.minRaiseTo, Math.round(hasta))) };
}
const entre = (l, r) => l.minRaiseTo * (l.maxRaiseTo / l.minRaiseTo) ** r;

export const PERSONAS = {
  /** Se ha ido: pasa o se retira siempre. */
  ausente: (v) => retirarse(v),
  /** Lo paga todo. */
  paga: igualar,
  /** Apuestas de cualquier tamaño, muchas de ellas raras. */
  raro(v, r) {
    const l = v.legalActions, que = r();
    if (v.street === "preflop" && que < 0.45) return retirarse(v);
    if (que < 0.6) return retirarse(v);
    if (que < 0.8) return igualar();
    if (que < 0.97 && l.canRaise) return subir(v, entre(l, r()));
    return l.canAllIn ? { kind: "all_in" } : igualar();
  },
  /** Sube lo mínimo, deja una sola ficha detrás o se queda a una ficha de lo mínimo de otro. */
  justo(v, r) {
    const l = v.legalActions, que = r();
    if (que < 0.5) return retirarse(v);
    if (que < 0.65) return igualar();
    if (!l.canRaise) return l.canAllIn && que < 0.8 ? { kind: "all_in" } : igualar();
    return subir(v, que < 0.85 ? l.minRaiseTo : que < 0.9 ? l.maxRaiseTo - 1 : l.minRaiseTo + 1);
  },
  /** Con todo muchas veces: con pocas fichas, subidas que no son enteras. */
  todo(v, r) {
    const que = r();
    if (que < 0.12 && v.legalActions.canAllIn) return { kind: "all_in" };
    return que < 0.3 ? igualar() : retirarse(v);
  },
  /** Juega raro quince manos, se va, y vuelve a ratos. */
  vaYViene(v, r) { return (v.handIndex <= 15 || v.handIndex % 40 > 32 ? PERSONAS.raro : PERSONAS.ausente)(v, r); },
};
