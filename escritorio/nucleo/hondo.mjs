// Las manos hondas. La red aprendió en torneos: con pocos jugadores casi nunca vio más de 75 ciegas por persona, y con más
// entra a todo y va con todo de más. Aquí se le enseñan como ella las conoce, y lo que contesta se pasa a lo que se puede jugar.
import { IGUALAR, TODO, bote, maximo, minimo, opciones, paraIgualar, sigueVivo } from "./mano.mjs";

/** Desde cuántas ciegas en juego se hace, y por cuántos botes, como mucho, se va con todo. */
export const HONDO = 75, BOTES = 3;
/** Antes del flop, desde cuántas ciegas puestas por alguien ya es una apuesta grande. */
const GRANDE = 20;
/** Después, cuántos botes tienen que quedar por jugar, contando solo 75 ciegas, para que el bote sea pequeño. */
const SOBRAN = 4;

const enJuego = (mano, cuanto) => Math.min(cuanto(mano.turno), Math.max(...mano.fichas.map((_, i) => (i !== mano.turno && sigueVivo(mano, i) ? cuanto(i) : 0))));

/**
 * La misma mano como la conoce la red, o null si no es honda. Mientras el bote es pequeño, parece que nadie tiene más
 * de 75 ciegas. Cuando es grande parece más grande la ciega: así lo que queda por jugar y el bote guardan su proporción.
 */
export function comoLaConoce(mano) {
  const fichas = enJuego(mano, (i) => mano.fichas[i] + mano.total[i]), tope = HONDO * mano.bb;
  if (fichas <= tope) return null;
  const puesto = Math.max(...mano.total), pequeno = mano.ronda === 0 ? puesto <= GRANDE * mano.bb : tope - puesto >= SOBRAN * (bote(mano) + paraIgualar(mano));
  if (pequeno) return { ...mano, fichas: mano.fichas.map((n, i) => Math.min(n, Math.max(0, tope - mano.total[i]))) };
  const bb = Math.ceil(fichas / HONDO);
  return { ...mano, bb, sb: Math.ceil(bb / 2), subida: Math.max(mano.subida, bb), siguiente: (mano.siguiente * bb) / mano.bb };
}

/**
 * Lo que la red contestó al ver `vista`, en la mano de verdad: `partes`, la probabilidad de cada jugada, y `hasta`, a
 * cuánto llega cada una. Si ir con todo es más de tres botes, pone en su lugar el tamaño más grande de los otros.
 */
export function deVerdad(mano, vista, partes) {
  const tope = maximo(mano), menos = minimo(mano), son = opciones(mano), nuevas = Float32Array.from(partes);
  const hasta = opciones(vista).map((n, k) => (n < 0 ? -1 : k <= IGUALAR ? son[k] : k === TODO ? tope : Math.min(tope, Math.max(n, menos))));
  const alIgualar = bote(mano) + paraIgualar(mano), alcanza = enJuego(mano, (i) => mano.calle[i] + mano.fichas[i]);
  if (nuevas[TODO] > 0 && alcanza > HONDO * mano.bb && alcanza - mano.apuesta > BOTES * alIgualar) {
    let otra = TODO - 1;
    while (otra > IGUALAR && hasta[otra] < 0) otra--;
    if (otra === IGUALAR) hasta[(otra = TODO - 1)] = Math.min(tope, Math.max(menos, mano.apuesta + 2 * alIgualar));
    nuevas[otra] += nuevas[TODO];
    nuevas[TODO] = 0;
  }
  return { partes: nuevas, hasta };
}
