// Una mano dicha en palabras, y las cartas que la mejoran. Lo que hay en la mesa es de todos: nunca se cuenta como suyo.
import { valorDe } from "../nucleo/cartas.mjs";

const UNA = ["un 2", "un 3", "un 4", "un 5", "un 6", "un 7", "un 8", "un 9", "un 10", "una jota", "una reina", "un rey", "un as"];
const LA = UNA.map((n) => n.replace(/^una /, "la ").replace(/^un /, "el "));
const VARIAS = ["2", "3", "4", "5", "6", "7", "8", "9", "10", "jotas", "reinas", "reyes", "ases"];
const PALOS = ["tréboles", "diamantes", "corazones", "picas"];
export const rango = (c) => c % 13, palo = (c) => (c / 13) | 0;
export const una = (r) => UNA[r], varias = (r) => VARIAS[r], sola = (r) => UNA[r].replace(/^una? /, "");
export const conPalo = (c) => `${sola(rango(c))} de ${PALOS[palo(c)]}`;
export const CATEGORIAS = ["nada", "una pareja", "dos parejas", "tercia", "escalera", "color", "full", "póker", "escalera de color"];
const categoria = (cartas) => valorDe(cartas) >> 26;

/** Hasta qué carta llega la escalera de esas cartas, o -1. Con el as delante del 2 llega al 5. */
export function escalera(cartas) {
  const hay = new Set(cartas.map(rango));
  for (let alta = 12; alta >= 3; alta--) if ([0, 1, 2, 3, 4].every((k) => hay.has(alta - k < 0 ? 12 : alta - k))) return alta;
  return -1;
}
export const deColor = (cartas) => [0, 1, 2, 3].find((p) => cartas.filter((c) => palo(c) === p).length >= 5) ?? -1;

/** Mis dos cartas, sin mirar la mesa: «as y rey del mismo palo», «pareja de 9». */
export function dosCartas(mias, { palos = true } = {}) {
  const [a, b] = [...mias].sort((x, y) => rango(y) - rango(x));
  if (rango(a) === rango(b)) return `pareja de ${varias(rango(a))}`;
  return `${sola(rango(a))} y ${sola(rango(b))}${palos ? (palo(a) === palo(b) ? " del mismo palo" : " de palos distintos") : ""}`;
}

/** Lo que me falta por una sola carta, color o escalera (de dos maneras), con carta mía de por medio: una frase, o "". */
export function porUna(mias, tablero) {
  const todas = [...mias, ...tablero];
  if (tablero.length < 3 || tablero.length > 4 || categoria(todas) >= 4) return "";
  const p = [0, 1, 2, 3].find((q) => mias.some((c) => palo(c) === q) && todas.filter((c) => palo(c) === q).length === 4), hay = todas.map(rango);
  const llena = (lista, r) => [...Array(10).keys()].some((b) => [0, 1, 2, 3, 4].map((k) => (b + k + 12) % 13).every((x) => x === r || lista.includes(x)));
  const abre = [...Array(13).keys()].filter((r) => !hay.includes(r) && llena(hay, r) && !llena(tablero.map(rango), r)), salen = [];
  if (p !== undefined) salen.push(`con otra de ${PALOS[p]} haces color`);
  if (abre.length >= 2) salen.push(`con ${abre.map(una).join(" o ")} haces escalera`);
  return salen.length > 0 ? `Además, ${salen.join(", y ")}.` : "";
}

/** Qué tengo: { cat, mia, corto, frase }. `mia`: si alguna de mis cartas hace la mano. `frase` va detrás de «Tienes» o vale sola. */
export function describir(mias, tablero) {
  if (tablero.length === 0) {
    const pareja = rango(mias[0]) === rango(mias[1]);
    return { cat: pareja ? 1 : 0, mia: true, corto: dosCartas(mias), frase: `Tienes ${dosCartas(mias)}.` };
  }
  const todas = [...mias, ...tablero], cat = categoria(todas), mios = mias.map(rango), alta = Math.max(...mios), baja = Math.min(...mios);
  const cuenta = (r, lista) => lista.filter((c) => rango(c) === r).length, sale = (mia, corto, frase) => ({ cat, mia, corto, frase });
  const alturas = [...new Set(tablero.map(rango))].sort((a, b) => b - a), con = (n) => [...Array(13).keys()].reverse().filter((r) => cuenta(r, todas) >= n);
  if (tablero.length === 5 && valorDe(todas) === valorDe(tablero)) return sale(false, `lo que hay en la mesa (${CATEGORIAS[cat] === "nada" ? "carta alta" : CATEGORIAS[cat]})`, cat === 0 ? "No tienes nada: tus cartas no mejoran lo que hay en la mesa." : `La mejor mano es la de la mesa, ${CATEGORIAS[cat]}: la tienen todos y tus cartas no la mejoran.`);
  switch (cat) {
    case 0: return sale(true, `carta alta, ${sola(alta)}`, `No tienes pareja: tu carta más alta es ${una(alta)}.`);
    case 1: {
      const [p] = con(2), suyas = cuenta(p, mias);
      if (suyas === 0) return sale(false, `carta alta, ${sola(alta)}`, `La pareja de ${varias(p)} es de la mesa, la tienen todos. Lo tuyo es carta alta: ${una(alta)}.`);
      if (suyas === 2) {
        const encima = alturas.filter((r) => r > p).length;
        return sale(true, `pareja de ${varias(p)}`, `Tienes pareja de ${varias(p)} en la mano, ${encima === 0 ? "más alta que todas las cartas de la mesa" : encima === 1 ? "y en la mesa hay una carta más alta" : `y en la mesa hay ${encima} cartas más altas`}.`);
      }
      const lugar = alturas.indexOf(p), otra = p === alta ? baja : alta;
      return sale(true, `pareja de ${varias(p)}`, `Tienes pareja de ${varias(p)}, ${lugar === 0 ? "con la carta más alta de la mesa" : lugar === alturas.length - 1 ? "con la carta más baja de la mesa" : "con una carta de en medio de la mesa"}, y tu otra carta es ${una(otra)}.`);
    }
    case 2: {
      const [p, q] = con(2), mia = [p, q].filter((r) => cuenta(r, mias) > 0), corto = `dos parejas, ${varias(p)} y ${varias(q)}`;
      if (mia.length === 2) return sale(true, corto, `Tienes ${corto}, con tus dos cartas.`);
      if (mia.length === 1) return sale(true, corto, `Tienes ${corto}, pero la de ${varias(mia[0] === p ? q : p)} es de la mesa: lo tuyo es la pareja de ${varias(mia[0])}.`);
      return sale(false, `carta alta, ${sola(alta)}`, `Las dos parejas, ${varias(p)} y ${varias(q)}, son de la mesa. ${alta === baja ? `Tu pareja de ${varias(alta)} es más baja y ya no cuenta` : `Lo tuyo es carta alta: ${una(alta)}`}.`);
    }
    case 3: {
      const [t] = con(3), suyas = cuenta(t, mias), corto = `tercia de ${varias(t)}`;
      if (suyas === 0) return sale(false, `carta alta, ${sola(alta)}`, `La ${corto} es de la mesa, la tienen todos. Lo tuyo es carta alta: ${una(alta)}.`);
      return sale(true, corto, `Tienes ${corto}: ${suyas === 2 ? "tu pareja y otra de la mesa" : "una tuya y dos de la mesa"}.`);
    }
    case 4: return sale(true, `escalera hasta ${LA[escalera(todas)]}`, `Tienes escalera hasta ${LA[escalera(todas)]}.`);
    case 5: {
      const p = deColor(todas), suyas = mias.filter((c) => palo(c) === p).map(rango), mejor = Math.max(...suyas);
      const nadieMas = [...Array(13).keys()].filter((r) => r > mejor).every((r) => tablero.includes(p * 13 + r));
      return sale(true, `color de ${PALOS[p]}`, `Tienes color de ${PALOS[p]}, con ${UNA[mejor].replace(/^una? /, "tu ")}${nadieMas ? ": nadie puede tener un color más alto" : ""}.`);
    }
    case 6: {
      const [t] = con(3), q = con(2).find((r) => r !== t);
      return sale(true, `full de ${varias(t)} con ${varias(q)}`, `Tienes full: tres ${varias(t)} y dos ${varias(q)}.`);
    }
    case 7: {
      const [p] = con(4);
      if (cuenta(p, mias) === 0) return sale(false, `carta alta, ${sola(alta)}`, `El póker de ${varias(p)} es de la mesa, lo tienen todos. Lo tuyo es carta alta: ${una(alta)}.`);
      return sale(true, `póker de ${varias(p)}`, `Tienes póker de ${varias(p)}.`);
    }
    default: {
      const alta5 = escalera(todas.filter((c) => palo(c) === deColor(todas)));
      return sale(true, "escalera de color", `Tienes escalera de color hasta ${LA[alta5]}${alta5 === 12 ? ", lo más alto que hay" : ""}.`);
    }
  }
}

/** Las cartas que me mejoran a mí y no a todos: { libres, total, por: [[categoría, cartas]] }, de lo más alto a lo más bajo. */
export function mejoras(mias, tablero) {
  const vistas = new Set([...mias, ...tablero]), por = new Map(), mios = new Set(mias.map(rango)), hoy = describir(mias, tablero);
  const ahora = hoy.mia ? hoy.cat : 0;
  let total = 0;
  if (tablero.length < 3 || tablero.length > 4) return { libres: 52 - vistas.size, total, por: [] };
  for (let c = 0; c < 52; c++) {
    if (vistas.has(c)) continue;
    const cat = categoria([...mias, ...tablero, c]), mesa = categoria([...tablero, c]);
    // Emparejar mi otra carta también cuenta si la pareja que ya sobraba era la de la mesa.
    const sube = cat === 2 && ahora === 2 && mios.has(rango(c)) && describir(mias, [...tablero, c]).corto !== hoy.corto;
    // Una escalera más alta que la que ya tengo.
    const crece = cat === 4 && ahora === 4 && mesa < 4 && escalera([...mias, ...tablero, c]) > escalera([...mias, ...tablero]);
    if (!sube && !crece && (cat <= ahora || cat <= mesa || (cat <= 3 && !mios.has(rango(c))))) continue;
    total++;
    por.set(cat, [...(por.get(cat) ?? []), c]);
  }
  return { libres: 52 - vistas.size, total, por: [...por].sort((a, b) => b[0] - a[0]) };
}
