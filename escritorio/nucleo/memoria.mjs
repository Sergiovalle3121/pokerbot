// Lo que se recuerda de cada persona: solo cómo apuesta, nunca sus cartas.
// Es lo mismo que crates/poker-policy/src/memory.rs, pero va con la persona y no con el asiento.
import { ASIENTOS, sigueVivo } from "./mano.mjs";

/** Una persona de la que no se sabe nada. */
export const desconocido = () => ({
  manos: 0,
  entro: 0, // manos en que puso fichas por gusto antes del flop
  subio: 0, // manos en que subió antes del flop
  leSubieron: 0, seRetiro: 0, resubio: 0, // antes del flop, con una subida delante
  jugadas: 0, aposto: 0, leApostaron: 0, cedio: 0, // del flop en adelante
  todo: 0, // manos en que apostó o subió con todas sus fichas
  quieto: 0, // manos seguidas, hasta la última, en que solo pasó o se retiró
});

/**
 * Suma una mano a lo que se sabe de cada asiento (`null` si está vacío). Si `completa` es falso, la mano se
 * dejó de apuntar antes de acabar: de los que seguían en ella no se puede decir que no hicieran nada, y si aún
 * no habían hablado es como si no la hubieran jugado. El bot oficial no descuenta el ante, y con ante no ve que
 * alguien vaya con todo: `oficial` hace lo mismo que él.
 */
export function recordar(personas, mano, { completa = true, oficial = false } = {}) {
  const quedan = mano.inicio.map((n, i) => n - (oficial ? 0 : mano.ante) - (i === mano.pequena ? mano.sb : 0) - (i === mano.grande ? mano.bb : 0));
  const hablo = new Set(), jugo = new Set(), entro = new Set(), subio = new Set(), todo = new Set();
  let ronda = 0, subidas = 0;
  for (const h of mano.historia) {
    if (h.ronda !== ronda) [ronda, subidas] = [h.ronda, 0];
    const quien = personas[h.asiento], sube = h.tipo === "subir";
    hablo.add(h.asiento);
    if (sube || h.tipo === "igualar") jugo.add(h.asiento);
    if (ronda === 0) {
      if (sube || h.tipo === "igualar") entro.add(h.asiento);
      if (sube) subio.add(h.asiento);
      if (subidas > 0) {
        quien.leSubieron++;
        if (h.tipo === "retirarse") quien.seRetiro++;
        if (sube) quien.resubio++;
      }
    } else {
      quien.jugadas++;
      if (sube) quien.aposto++;
      if (subidas > 0) {
        quien.leApostaron++;
        if (h.tipo === "retirarse") quien.cedio++;
      }
    }
    if (sube) subidas++;
    quedan[h.asiento] = Math.max(0, quedan[h.asiento]) - h.pone;
    if (sube && quedan[h.asiento] <= 0) todo.add(h.asiento);
  }
  for (let i = 0; i < ASIENTOS; i++) {
    const quien = personas[i], seSabe = completa || !sigueVivo(mano, i);
    if (!quien || mano.inicio[i] <= 0 || !(seSabe || hablo.has(i))) continue;
    quien.manos++;
    if (entro.has(i)) quien.entro++;
    if (subio.has(i)) quien.subio++;
    if (todo.has(i)) quien.todo++;
    if (jugo.has(i)) quien.quieto = 0;
    else if (seSabe) quien.quieto++;
  }
}

/** Los ocho números que ve la red de una persona. Con pocas manos se parece a un jugador normal. */
export function costumbres(quien) {
  const f = Math.fround;
  const parte = (veces, de, normal) => f(f(veces + f(f(normal) * 6)) / f(de + 6));
  return [
    parte(quien.entro, quien.manos, 0.3), parte(quien.subio, quien.manos, 0.2),
    parte(quien.resubio, quien.leSubieron, 0.15), parte(quien.seRetiro, quien.leSubieron, 0.6),
    parte(quien.aposto, quien.jugadas, 0.35), parte(quien.cedio, quien.leApostaron, 0.45),
    parte(quien.todo, quien.manos, 0.08), f(quien.manos / f(quien.manos + 15)),
  ];
}
