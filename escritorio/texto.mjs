// Cosas pequeñas para escribir en español, y la forma de quejarse.
import { carta, dibujo, nombreDeCarta } from "./nucleo.mjs";

/** Lo que no se entiende o no se puede hacer. El texto se le enseña tal cual al dueño, y no se apunta nada. */
export class Queja extends Error {}
export const no = (texto) => { throw new Queja(texto); };

/** 1500 → 1,500 */
export const miles = (n) => n.toLocaleString("en-US");
export const mayuscula = (texto) => texto.charAt(0).toUpperCase() + texto.slice(1);
export const cuantos = (n, uno, varios) => `${miles(n)} ${n === 1 ? uno : varios}`;

/** «Ana, Beto y Caro», y también «Ana e Iván». */
export function junta(lista) {
  if (lista.length < 2) return lista.join("");
  return `${lista.slice(0, -1).join(", ")} ${/^h?[ií](?!e)/i.test(lista.at(-1)) ? "e" : "y"} ${lista.at(-1)}`;
}
/** «me retiro, igualo o paso» */
export const juntaConO = (lista) => (lista.length < 2 ? lista.join("") : `${lista.slice(0, -1).join(", ")} o ${lista.at(-1)}`);

/** Con su dibujo: J♠. Valen el número del núcleo y su código en inglés (`Js`). */
export const dibujar = (cual) => dibujo(carta(cual));
/** Con su dibujo y su nombre, para ver si se escribió mal: «J♠ jota de picas». */
export const conSuNombre = (cual) => `${dibujar(cual)} ${nombreDeCarta(carta(cual))}`;
