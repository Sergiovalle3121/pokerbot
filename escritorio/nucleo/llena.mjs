// La mesa llena. Sin torneo, una mesa de tres, cuatro o cinco es la de seis cuando los primeros ya se retiraron: solo faltan
// las cartas que habrían tenido. La red practicó sobre todo con seis; con menos, casi siempre con los premios cerca, y sin
// torneo eso la hace retirarse de más. Aquí se le enseña la mano con los asientos que faltan.
import { ASIENTOS, FUERA, RETIRADO, bote } from "./mano.mjs";

/**
 * La misma mano en una mesa de seis: la ciega pequeña en el asiento 0, la grande en el 1, después los que faltan, ya
 * retirados, y el botón en el 5. `quien` dice qué asiento de verdad es cada uno, o -1 si es de los que faltan. Null si ya
 * son seis, o si son dos: ahí la ciega pequeña la pone el botón, y es otro juego.
 */
export function mesaLlena(mano) {
  const orden = Array.from({ length: ASIENTOS }, (_, k) => (mano.pequena + k) % ASIENTOS).filter((i) => mano.estado[i] !== FUERA);
  if (mano.pequena < 0 || orden.length < 3 || orden.length === ASIENTOS || orden[1] !== mano.grande || orden.at(-1) !== mano.boton) return null;
  const quien = [...orden.slice(0, 2), ...Array(ASIENTOS - orden.length).fill(-1), ...orden.slice(2)], mover = (lista, falta) => quien.map((i) => (i < 0 ? falta : lista[i]));
  // Los que faltan tienen lo que tiene el de en medio.
  const usual = orden.map((i) => mano.fichas[i] + mano.total[i]).sort((a, b) => a - b)[orden.length >> 1], [primera] = mano.historia;
  const seRetiran = quien.flatMap((i, k) => (i < 0 ? [{ ronda: 0, asiento: k, tipo: "retirarse", pone: 0, hasta: 0, bote: primera ? primera.bote - primera.pone : bote(mano) }] : []));
  return {
    quien,
    mano: {
      ...mano, boton: 5, pequena: 0, grande: 1, turno: quien.indexOf(mano.turno), inicio: mover(mano.inicio, usual), fichas: mover(mano.fichas, usual), total: mover(mano.total, 0), calle: mover(mano.calle, 0),
      actuo: mover(mano.actuo, mano.bb), estado: mover(mano.estado, RETIRADO), historia: [...seRetiran, ...mano.historia.map((h) => ({ ...h, asiento: quien.indexOf(h.asiento) }))],
    },
  };
}
