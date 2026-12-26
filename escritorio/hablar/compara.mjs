// «¿Le gano a un par de ases?» y «¿qué manos me ganan?»: la mano contra todas las que puede traer otro, contadas una por una.
// Antes de las cartas de la mesa, sorteando muchas mesas, siempre las mismas.
import { fuerza, valorDe } from "../nucleo/cartas.mjs";
import { carta } from "../nucleo.mjs";
import { juntaConO } from "../texto.mjs";
import { mayuscula, v10 } from "./decir.mjs";
import { conPalo, describir, dosCartas, palo, rango, una, varias } from "./mano.mjs";

const MEJOR = ["una carta más alta", "una pareja mejor", "dos parejas mejores", "una tercia mejor", "una escalera más alta", "un color más alto", "un full mejor", "un póker mejor", "una escalera de color más alta"];
const CON = ["carta alta", "una pareja", "dos parejas", "una tercia", "una escalera", "un color", "un full", "un póker", "una escalera de color"];
const cuantas = (p) => (p < 0.05 ? "muy pocas" : p > 0.95 ? "casi todas" : Math.round(10 * p) === 5 ? "la mitad" : `${Math.min(9, Math.max(1, Math.round(10 * p)))} de cada 10`);

/** Todas las parejas de cartas que puede traer otro. */
function otras(vistas) {
  const libres = [...Array(52).keys()].filter((c) => !vistas.includes(c)), salen = [];
  for (let i = 1; i < libres.length; i++) for (let j = 0; j < i; j++) salen.push([libres[i], libres[j]]);
  return salen;
}
/** Un sorteo que siempre sale igual. */
function dado(semilla = 7) { let e = semilla; return (n) => { e = (Math.imul(e, 1103515245) + 12345) >>> 0; return ((e >>> 8) % n); }; }
/** Qué parte gana mi mano contra esas, cuando ya estén las cinco cartas; los empates valen la mitad. */
export function alFinal(mias, tablero, suyas, veces = 24000) {
  const tira = dado(), faltan = 5 - tablero.length;
  let gana = 0, total = 0;
  if (faltan === 0) for (const o of suyas) { const a = valorDe([...mias, ...tablero]), b = valorDe([...o, ...tablero]); gana += a > b ? 1 : a === b ? 0.5 : 0; total++; }
  else for (let k = 0; k < veces; k++) {
    const o = suyas[k % suyas.length], mesa = [...tablero];
    while (mesa.length < 5) { const c = tira(52); if (!mesa.includes(c) && !mias.includes(c) && !o.includes(c)) mesa.push(c); }
    const a = valorDe([...mias, ...mesa]), b = valorDe([...o, ...mesa]);
    gana += a > b ? 1 : a === b ? 0.5 : 0; total++;
  }
  return gana / total;
}
/** Lo que más se repite de una lista. */
const elMas = (lista) => { const n = new Map(); for (const x of lista) n.set(x, (n.get(x) ?? 0) + 1); return [...n].sort((a, b) => b[1] - a[1])[0][0]; };

/** `cartas`, las dos que se dicen; `una`, solo una; `mano`, la clase (3, tercia). Sin nada de eso: qué me gana. */
export function leGano({ s }, { persona: quien = null, cartas = null, una: sola = null, mano = null, dosDe = null, limpio = "" }) {
  if (s.falta === "mano") return { texto: "Ahora no hay ninguna mano en juego. Toca tus dos cartas y te digo." };
  if (!s.misCartas) return { texto: "Todavía no sé tus cartas. Tócalas y te digo." };
  if (s.asientos[s.yo].estado === "retirado") return { texto: "Ya te retiraste de esta mano." };
  const mias = s.misCartas.map(carta), tablero = s.tablero.map(carta), todas = otras([...mias, ...tablero]);
  // «¿Me pueden ganar si traigo ases?»: las que dice son las mías.
  if (cartas && /\b(?:traigo|tengo|llevo)\b/.test(limpio) && cartas.cartas.map((x) => x.r).sort().join() === mias.map(rango).sort().join()) cartas = null;
  if (!cartas && sola?.r == null && mano === null && dosDe === null && tablero.length === 0 && /\bme (?:pueden?|podrian?) (?:ganar|tumbar|quebrar|matar)\b/.test(limpio)) return { texto: `Sí, siempre se puede perder. Contra una mano cualquiera, la tuya gana ${v10(fuerza(...mias, tablero)[0] / 255)}.` };
  if (cartas || sola?.r != null || mano !== null || dosDe !== null) return contra(mias, tablero, todas, { cartas, sola, mano, dosDe, limpio });
  if (quien !== null && quien !== s.yo) { const { texto } = leGano({ s }, {}); return { texto: `No veo las cartas de ${s.asientos[quien].nombre}. ${texto}` }; }
  return tablero.length === 0 ? antesDeLaMesa(mias) : queMeGana(mias, tablero, todas, /\ble[s]? (?:gano|gana)\b/.test(limpio));
}

function antesDeLaMesa(mias) {
  const [alta, baja] = mias.map(rango).sort((a, b) => b - a);
  if (alta === baja) return { texto: alta === 12 ? "Ahorita, ninguna: pareja de ases es la mejor para empezar. Con las cinco cartas que faltan, ya puede cambiar." : `Ahorita, solo una pareja más alta: ${alta === 11 ? "la de ases" : `de ${varias(alta + 1)} para arriba`}. Con las cinco cartas que faltan, ya puede cambiar.` };
  const mejores = alta < 12 ? `, y quien tenga una carta más alta que ${una(alta)}` : baja < 11 ? `, y quien tenga un as con una carta más alta que ${una(baja)}` : "";
  return { texto: `Ahorita te gana cualquier pareja${mejores}. Faltan cinco cartas: todavía puede cambiar mucho.` };
}
function queMeGana(mias, tablero, todas, aQuien) {
  const mio = valorDe([...mias, ...tablero]), clase = mio >> 26, clases = new Set();
  let ganan = 0, pierden = 0;
  for (const o of todas) { const v = valorDe([...o, ...tablero]); if (v > mio) { ganan++; clases.add(v >> 26); } else if (v < mio) pierden++; }
  const falta = tablero.length < 5 ? " Eso por ahora: con las cartas que faltan puede cambiar." : "";
  if (ganan === 0) return { texto: `${pierden === todas.length ? "Ninguna: tienes la mejor mano posible." : "Ninguna; como mucho, alguien te empata."}${falta}` };
  const lista = [...clases].sort((a, b) => a - b).map((c) => (c === clase ? MEJOR[c] : CON[c])), dice = lista.length > 4 ? `${lista.slice(0, 3).join(", ")} o algo más alto` : juntaConO(lista);
  if (aQuien) return { texto: `Le ganas a ${cuantas(pierden / todas.length)} de las manos que puede traer otro. Te gana quien tenga ${dice}.${falta}` };
  return { texto: `Te gana quien tenga ${dice}. De las manos que puede traer otro, te ganan ${cuantas(ganan / todas.length)} y tú le ganas a ${cuantas(pierden / todas.length)}.${falta}` };
}
function contra(mias, tablero, todas, { cartas, sola, mano, dosDe = null, limpio = "" }) {
  const es = ({ r, p }, c) => rango(c) === r && (p === null || palo(c) === p);
  let suyas, dicho;
  if (cartas) {
    const [a, b] = cartas.cartas;
    suyas = todas.filter(([x, y]) => ((es(a, x) && es(b, y)) || (es(a, y) && es(b, x))) && (cartas.mismo === null || cartas.mismo === (palo(x) === palo(y))));
    dicho = suyas.length > 0 ? dosCartas(suyas[0], { palos: cartas.mismo === true }) : "";
  } else if (dosDe !== null) {
    suyas = todas.filter((o) => o.every((c) => palo(c) === dosDe)); dicho = `dos de ${["tréboles", "diamantes", "corazones", "picas"][dosDe]}`;
  } else if (sola?.r != null) { suyas = todas.filter((o) => o.some((c) => es(sola, c))); dicho = sola.p === null ? una(sola.r) : conPalo(sola.p * 13 + sola.r); }
  else {
    if (tablero.length === 0 && mano > 1) return { texto: `Todavía no hay cartas en la mesa: nadie puede tener ${CON[mano]}. Pregúntamelo cuando salgan las tres primeras.` };
    // Con pareja en la mesa, quien tiene una pareja suya ya junta dos.
    const doble = mano === 1 && tablero.length > 0 && new Set(tablero.map(rango)).size < tablero.length;
    suyas = todas.filter((o) => { const d = describir(o, tablero); return d.mia && d.cat === (doble ? 2 : mano); });
    dicho = doble ? "una pareja, además de la de la mesa," : CON[mano];
    if (suyas.length === 0) return { texto: `Con lo que hay en la mesa, ahora nadie puede tener ${CON[mano]}.` };
  }
  if (suyas.length === 0) return { texto: "Esas cartas no las puede traer otro: ya están a la vista." };
  const final = alFinal(mias, tablero, suyas), gana = final < 0.005 ? "no ganas nunca" : final < 0.05 ? "casi nunca ganas" : `ganas ${v10(final)}`;
  if (tablero.length === 0) return { texto: `${final > 0.55 ? "Vas mejor tú" : final < 0.45 ? "Va mejor el otro" : "Van parejos"}: con ${dosCartas(mias, { palos: false })} contra ${dicho}, ${gana}.` };
  const mio = valorDe([...mias, ...tablero]), n = { bien: 0, mal: 0, igual: 0 };
  for (const o of suyas) { const v = valorDe([...o, ...tablero]); n[v < mio ? "bien" : v > mio ? "mal" : "igual"]++; }
  const d = describir(mias, tablero), cortos = suyas.map((o) => describir(o, tablero).corto), masVeces = elMas(cortos), suyo = mano === null && cortos.filter((x) => x === masVeces).length > 0.7 * cortos.length ? masVeces : dicho, tendria = mano !== null || suyo === dicho || suyo.startsWith("carta alta") ? `con ${dicho}` : sola ? `con ${dicho} tendría, casi siempre, ${suyo}, y` : `con ${dicho} tendría ${suyo}, y`;
  const quien = tendria === `con ${dicho}` ? `quien tenga ${dicho}` : tendria, total = suyas.length, veces = (k) => cuantas(k / total).replace("muy pocas", "muy pocas veces").replace("casi todas", "casi siempre").replace("la mitad", "la mitad de las veces").replace(/de cada 10$/, "de cada 10 veces");
  // «¿Le gano a…?» y «¿me gana…?» se contestan al revés.
  const [si, no] = /\bme (?:pueden? |podrian? |va a )?(?:gana|ganan|ganar|ganaria|tumb\w+|mata|vence)\b|\bganarme\b|\b(?:vali|valio|perdi|pierdo|frit[oa]|muert[oa])\b/.test(limpio) ? ["No: ", "Sí: "] : ["Sí: ", "No: "];
  const depende = dosDe === null ? "Depende de sus otras cartas" : "Depende de cuáles sean";
  const uno = n.bien === total ? `${si}${quien} pierde contra ti.` : n.mal === total ? `${no}${quien} te gana.` : n.igual === total ? `${mayuscula(quien)} empata contigo.` : n.bien >= n.mal ? `${depende}: ${tendria} le ganas ${veces(n.bien)}.` : `${depende}: ${tendria} te gana ${veces(n.mal)}.`;
  return { texto: `${uno} ${/^lo que hay/.test(d.corto) ? "Lo tuyo es lo que hay en la mesa" : d.cat === 0 || !d.mia ? `Tú solo tienes carta alta: ${una(Math.max(...mias.map(rango)))}` : `Lo tuyo es ${d.corto}`}.${tablero.length < 5 ? ` Contando las cartas que faltan, tú ${gana}.` : ""}` };
}
