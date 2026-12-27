// El ante. La red practicó sin él, y verlo la confunde: con más fichas en el bote cree que ya entró alguien, y se retira
// de más. Aquí se le enseña la mano como si nadie lo hubiera puesto. El cálculo de la última carta tampoco lo conoce.
import { maximo, minimo, opciones } from "./mano.mjs";

/**
 * La misma mano sin el ante, o ella misma si no lo hay. Con `enElBote`, esas fichas siguen en el bote pero no las puso
 * nadie: así se ve lo que hay por ganar.
 */
export function sinAnte(mano, { enElBote = false } = {}) {
  if (!(mano.ante > 0)) return mano;
  const puso = mano.inicio.map((n) => Math.min(n, mano.ante)), entreTodos = puso.reduce((a, b) => a + b, 0), quitar = (lista) => lista.map((n, i) => n - puso[i]);
  return {
    ...mano, ante: 0, inicio: quitar(mano.inicio), total: quitar(mano.total),
    ...(enElBote ? { sueltas: entreTodos } : { historia: mano.historia.map((h) => ({ ...h, bote: h.bote - entreTodos })) }),
  };
}

/** Como la ve la red: mientras nadie sube antes del flop, no hay ante; desde entonces, está en el bote. */
export const comoSinAnte = (mano) => sinAnte(mano, { enElBote: mano.ronda > 0 || mano.historia.some((h) => h.tipo === "subir") });

/** A cuánto llega de verdad cada jugada elegida viendo `vista`: lo mismo, pero del bote de verdad. */
export function delBoteDeVerdad(mano, vista) {
  const son = opciones(mano);
  return opciones(vista).map((n, k) => (n < 0 ? -1 : son[k] >= 0 ? son[k] : Math.min(maximo(mano), Math.max(n, minimo(mano)))));
}
