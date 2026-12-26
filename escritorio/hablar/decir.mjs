// Cómo se dicen las veces y las jugadas en el chat.
import { mayuscula, miles } from "../texto.mjs";

/** «8 de cada 10 veces». Nada de porcentajes. */
export function v10(p) {
  if (p >= 0.995) return "siempre";
  if (p >= 0.95) return "casi siempre";
  if (p < 0.005) return "nunca";
  if (p < 0.05) return "casi nunca";
  const n = Math.min(9, Math.max(1, Math.round(10 * p)));
  return n === 5 ? "la mitad de las veces" : `${n} de cada 10 veces`;
}
/** Cuántas veces hay que ganar para que algo salga a cuenta. */
export const cada = (p) => (p < 0.07 ? "1 de cada 20 veces" : p < 0.1 ? "1 de cada 10 veces" : v10(p));
/** Lo que gana una mano, con el verbo: «gana 6 de cada 10 veces», «no gana nunca». */
export const ganaV = (p) => (p < 0.005 ? "no gana nunca" : p < 0.05 ? "casi nunca gana" : `gana ${v10(p)}`);
export const familia = ({ tipo }) => ({ apostar: "subir", pasar: "igualar" })[tipo] ?? tipo;
/** Las jugadas juntas por clase, de la que más hace a la que menos: { cual, veces, jugada }. `jugada`, su cantidad más corriente. */
export function familias({ jugadas }) {
  const hay = new Map();
  for (const j of jugadas) {
    const cual = familia(j), una = hay.get(cual);
    if (!una) hay.set(cual, { cual, veces: j.probabilidad, jugada: j });
    else { una.veces += j.probabilidad; if (j.probabilidad > una.jugada.probabilidad) una.jugada = j; }
  }
  return [...hay.values()].sort((a, b) => b.veces - a.veces);
}

// Cada jugada en las formas que hacen falta. `s`, la situación: sin apuesta delante no se iguala ni se sube, se pasa y se apuesta.
const FORMAS = {
  retirarse: () => ({ yo: "me retiro", haria: "me retiraría", tu: "retirarte", que: "que te retires", si: "te retiras", manda: "retírate" }),
  igualar: (s, j) => (s.igualar > 0 ? { yo: "igualo", haria: "igualaría", tu: `igualar${j?.todoDentro ? " con todo" : ` ${miles(j?.pone ?? s.igualar)}`}`, que: "que iguales", si: "igualas", manda: "iguala" } : { yo: "paso", haria: "pasaría", tu: "pasar", que: "que pases", si: "pasas", manda: "pasa" }),
  subir: (s, j) => (s.apuesta === 0 ? { yo: "apuesto", haria: "apostaría", tu: j ? `apostar ${miles(j.cantidad)}` : "apostar", que: j ? `que apuestes ${miles(j.cantidad)}` : "que apuestes", si: j ? `apuestas ${miles(j.cantidad)}` : "apuestas", manda: j ? `apuesta ${miles(j.cantidad)}` : "apuesta" }
    : { yo: "subo", haria: "subiría", tu: j ? `subir a ${miles(j.cantidad)}` : "subir", que: j ? `que subas a ${miles(j.cantidad)}` : "que subas", si: j ? `subes a ${miles(j.cantidad)}` : "subes", manda: j ? `sube a ${miles(j.cantidad)}` : "sube" }),
  todo: () => ({ yo: "voy con todo", haria: "iría con todo", tu: "ir con todo", que: "que vayas con todo", si: "vas con todo", manda: "ve con todo" }),
};
export const forma = (cual, s, jugada = null) => FORMAS[cual](s, jugada);
export const deJugada = (j, s) => forma(familia(j), s, j);
export { mayuscula, miles };
