// Las pocas cuentas que hace la ventana por su lado: los niveles de ciegas y de quién es cada bote.
import { NIVELES_DEL_BOT } from "./nucleo.mjs";

export const NIVELES = NIVELES_DEL_BOT.lista;
/** El nivel que sigue a esa ciega grande: el primero mayor de la lista y, después del último, el doble. */
export const nivelDespues = (grande) => NIVELES.find((n) => n[1] > grande) ?? [grande, 2 * grande];
/** Cuándo suben las ciegas, dicho para el núcleo: "nunca", cada tantas manos, o null si no se sabe. */
export const nivelesDe = ({ nunca, manos }) => (nunca ? "nunca" : manos ? { manos, lista: NIVELES } : null);

/**
 * Cuánto le toca a cada uno si ganan esos. Quien fue con todo solo puede ganar los botes en que está; los demás, si
 * ganaron, es que igualaron lo que faltaba. Lo que no gana ninguno se queda con quien se suponía.
 */
export function repartirBotes({ botes, conTodo, supuesto }, ganan) {
  const partes = {};
  for (const { cantidad, quienes } of botes) {
    const suyos = ganan.filter((quien) => quienes.includes(quien) || !conTodo.includes(quien)), entre = suyos.length > 0 ? suyos : [supuesto];
    const parte = Math.floor(cantidad / entre.length);
    entre.forEach((quien, k) => { partes[quien] = (partes[quien] ?? 0) + parte + (k === 0 ? cantidad - parte * entre.length : 0); });
  }
  return partes;
}
