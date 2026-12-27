// Las respuestas sobre la gente y la partida: cómo juega cada quien, cómo voy, las manos de antes y el repaso de lo que hice.
// Todo sale de lo apuntado: el bot no ve las cartas de nadie.
import { abrirMesa } from "../nucleo.mjs";
import { valorDelAsiento } from "../nucleo/premios.mjs";
import { cuantos, junta } from "../texto.mjs";
import { familia, familias, forma, mayuscula, miles, v10 } from "./decir.mjs";
import { dosCartas, describir } from "./mano.mjs";

const POCAS = 10; // con menos manos, «lo conozco poco»
const parte = (n, de) => (de > 0 ? n / de : 0), manos = (n) => cuantos(n, "mano", "manos");
const rivales = ({ s }) => s.asientos.filter((a) => a && a.asiento !== s.yo);
const sabeDe = ({ mesa }, i) => mesa.guardar().personas[i].sabe;

// --- Una persona --------------------------------------------------------------------------------------

/** Lo que se ha visto de alguien, en frases sueltas de lo más útil a lo menos. */
function visto(nombre, k) {
  const salen = [], entra = parte(k.entro, k.manos), poco = k.manos < POCAS;
  salen.push(`${nombre} entró en ${k.entro} de ${k.manos === 1 ? "la única mano que le vi" : `las ${k.manos} manos que le vi`}${poco ? "" : entra >= 0.5 ? ": juega muchas" : entra <= 0.2 ? ": juega pocas" : ""}${k.subio > 0 ? `, y subió en ${k.subio}` : ", y no ha subido antes del flop"}.`);
  if (k.leSubieron >= 3) { const r = parte(k.seRetiro, k.leSubieron); salen.push(`Cuando le suben antes del flop, se retiró ${k.seRetiro} de ${k.leSubieron} veces${k.leSubieron < 6 ? "" : r >= 0.7 ? ": suelta fácil" : r <= 0.35 ? ": le gusta pagar" : ""}.`); }
  if (k.leApostaron >= 3) { const r = parte(k.cedio, k.leApostaron); salen.push(`Con cartas en la mesa, se retiró ${k.cedio} de las ${k.leApostaron} veces que le apostaron${k.leApostaron < 6 ? "" : r >= 0.6 ? ": cede bastante" : r <= 0.3 ? ": casi no se retira" : ""}.`); }
  if (k.jugadas >= 4) salen.push(`Del flop en adelante apostó o subió en ${k.aposto} de sus ${k.jugadas} jugadas.`);
  if (k.todo > 0) salen.push(`Fue con todo en ${manos(k.todo)}.`);
  return salen;
}
export function persona(con, { persona: quien, mas = false, limpio = "", extrano = null }) {
  const { s, di, ultimo, t } = con;
  if (extrano) {
    const estan = s.asientos.filter((x) => x && x.asiento !== s.yo).map((x) => x.nombre);
    return { texto: `No veo a nadie en la mesa que se llame ${extrano[0].toUpperCase()}${extrano.slice(1)}. ${estan.length === 1 ? "Está" : "Están"} ${estan.join(", ").replace(/, ([^,]*)$/, " y $1")}.` };
  }
  if (quien === s.yo) quien = null;
  if (quien === null) return cadaUno(con);
  const { nombre } = s.asientos[quien], k = sabeDe(con, quien), farol = /farol|mient|minti|fanfarr|creo|cree/.test(limpio) ? `Si ${nombre} farolea no lo puedo saber: no veo sus cartas. ` : "";
  const nada = `De ${nombre} todavía no sé nada: aún no acaba ninguna mano suya.`;
  if (t.ausente(quien) && k.manos === 0) return { texto: `${nombre} no está ahora en la mesa.` };
  if (k.manos === 0) return { texto: farol + nada };
  const todas = visto(nombre, k), ya = mas && ultimo?.de === quien ? ultimo.dichas : 0, lista = todas.slice(ya, ya + 2);
  if (lista.length === 0) return { texto: `De ${nombre} no he visto nada más.` };
  const poco = k.manos < POCAS && ya === 0 ? di(" Son pocas manos: todavía no lo tomes muy en serio.", " Con tan pocas manos, todavía puede ser casualidad.") : k.quieto >= 12 && ya === 0 ? ` Lleva ${k.quieto} manos seguidas sin entrar.` : "";
  return { texto: `${farol}${lista.join(" ")}${poco}`, recuerda: { de: quien, dichas: ya + 2 } };
}

/** El que más hace algo, si se ha visto bastante: [asiento, parte] o null. */
function elQueMas(con, mide, minimo = 5) {
  const lista = rivales(con).filter((a) => a.fichas > 0 || a.enElBote > 0).map((a) => { const [n, de] = mide(sabeDe(con, a.asiento)); return { a, n, de }; }).filter((x) => x.de >= minimo && x.n > 0).sort((x, y) => y.n / y.de - x.n / x.de);
  return lista[0] ?? null;
}
function cadaUno(con) {
  const vistos = rivales(con).map((a) => sabeDe(con, a.asiento).manos);
  if (vistos.length === 0) return { texto: "Ahora no hay nadie más en la mesa." };
  if (Math.max(...vistos) < 5) return { texto: "Todavía llevamos muy pocas manos para decirte cómo juegan. Pregúntame dentro de un rato." };
  const sube = elQueMas(con, (k) => [k.subio, k.manos]), entra = elQueMas(con, (k) => [k.entro, k.manos]), deja = elQueMas(con, (k) => [k.seRetiro + k.cedio, k.leSubieron + k.leApostaron]);
  const salen = [];
  if (entra) salen.push(`${entra.a.nombre} es quien más entra: en ${entra.n} de las ${entra.de} manos que le vi.`);
  if (sube) salen.push(`${sube.a.nombre} es quien más sube antes del flop: en ${sube.n} de ${sube.de}.`);
  if (deja) salen.push(`Quien más se retira cuando le apuestan es ${deja.a.nombre}: ${deja.n} de ${deja.de} veces.`);
  return { texto: salen.join(" ") || "De momento todos juegan parecido: nadie sube ni entra de más." };
}
export function cuidado(con) {
  const { s, di } = con, hay = rivales(con).filter((a) => a.fichas + (a.enElBote ?? 0) > 0);
  if (hay.length === 0) return { texto: "Ahora no queda nadie más con fichas." };
  const total = (a) => a.fichas + (a.enElBote ?? 0), rico = [...hay].sort((a, b) => total(b) - total(a))[0], mias = total(s.asientos[s.yo]), sube = elQueMas(con, (k) => [k.subio, k.manos]);
  const iguales = hay.length > 1 && hay.every((a) => total(a) === total(hay[0]));
  const uno = iguales ? "Todos tienen las mismas fichas." : `${di("El que más fichas tiene es", "Con más fichas está")} ${rico.nombre}, con ${miles(total(rico))}${total(rico) >= mias && mias > 0 ? ": te puede dejar sin nada en una mano" : ""}.`;
  const dos = sube ? `Quien más sube es ${sube.a.nombre}: en ${sube.n} de ${manos(sube.de)}.` : "Todavía he visto pocas manos para decirte quién juega más fuerte.";
  return { texto: `${uno} ${dos}` };
}
export function susCartas(con, { persona: quien }) {
  const { s, di } = con, nombre = quien !== null && quien !== s.yo ? s.asientos[quien].nombre : null, k = nombre ? sabeDe(con, quien) : null;
  const no = di("Eso no lo puedo saber: no veo las cartas de nadie.", "No veo sus cartas, y no te voy a inventar.");
  if (!k || k.manos === 0) return { texto: no };
  return { texto: `${no} Lo que sí vi: ${visto(nombre, k)[0]}` };
}

// --- Cómo voy -----------------------------------------------------------------------------------------

/** «¿Cuánto llevo puesto?» */
export const LO_MIO = /\bcuant[oa]s?\b.*\b(?:puse|he puesto|he metido|meti|llevo (?:ya )?(?:puest\w+|metid\w+)|es mio|es mia|son mias|son mios)\b|\bcuant[oa]s?\b.*\b(?:perdi|he perdido|llevo perdid\w+|voy perdiendo|pierdo)\b.*\b(?:en )?(?:esta|la) mano\b/;
export function comoVoy(con, { persona: quien, limpio = "" }) {
  const { s, t } = con, total = (a) => a.fichas + (a.enElBote ?? 0), mesa = s.asientos.filter((a) => a && total(a) > 0).sort((a, b) => total(b) - total(a)), yo = s.asientos[s.yo], [, grande] = t.ciegas();
  if (LO_MIO.test(limpio) && s.falta !== "mano" && yo.enElBote !== undefined) return { texto: yo.enElBote > 0 && yo.estado === "retirado" ? `En esta mano perdiste ${miles(yo.enElBote)} ${yo.enElBote === 1 ? "ficha" : "fichas"}, lo que ya habías puesto.` : yo.enElBote > 0 ? `En esta mano llevas puestas ${miles(yo.enElBote)} fichas, de un bote de ${miles(s.bote)}.` : `En esta mano no ${yo.estado === "retirado" ? "perdiste" : "has puesto"} nada. En el bote hay ${miles(s.bote)}.` };
  if (/\bbote\b|en la mesa/.test(limpio) && s.falta !== "mano" && !/fichas/.test(limpio)) return { texto: `En el bote hay ${miles(s.bote)} fichas.` };
  if (/\bcuantas manos\b/.test(limpio) && !/\balcanz\w+|\bme (?:dura|quedan)\b/.test(limpio)) return { texto: s.numero === 0 ? "Todavía no jugamos ninguna mano." : s.falta === "mano" ? `Llevamos ${manos(s.numero)}.` : `Vamos en la mano ${s.numero}.` };
  if (/\bciegas\b/.test(limpio) && /\ba cuanto|cuanto estan|cuales son\b/.test(limpio)) return { texto: `Las ciegas están en ${t.ciegas().map(miles).join(" y ")}.` };
  const lugar = (a) => mesa.filter((x) => total(x) > total(a)).length + 1, ORDINAL = ["", "primer", "segundo", "tercer", "cuarto", "quinto", "sexto"], aprox = (a) => (t.v.aprox.includes(a.nombre) ? "más o menos " : "");
  if (quien !== null && quien !== s.yo) {
    const a = s.asientos[quien];
    if (total(a) === 0) return { texto: `${a.nombre} se quedó sin fichas.` };
    // «¿Cuánto me falta para alcanzar a Beto?»
    if (/\b(?:falta|alcan\w+|lleva|llevo|saco|saca|gana|gano|ventaja|diferencia|estoy)\b/.test(limpio) && !/\bbote\b/.test(limpio)) { const d = total(a) - total(yo); return { texto: d === 0 ? `Tú y ${a.nombre} van iguales, con ${miles(total(yo))} fichas.` : `${d > 0 ? `${a.nombre} te lleva` : `Le llevas a ${a.nombre}`} ${aprox(a)}${miles(Math.abs(d))} fichas: tú tienes ${miles(total(yo))} y ${a.nombre}, ${miles(total(a))}.` }; }
    return { texto: `${a.nombre} tiene ${aprox(a)}${miles(a.fichas)} fichas${a.enElBote > 0 ? `, y ${miles(a.enElBote)} puestas en el bote` : ""}. Va en ${ORDINAL[lugar(a)]} lugar de ${mesa.length}.` };
  }
  if (/\bcada (?:uno|quien|cual)\b|\bfichas de (?:todos|los demas)\b|\b(?:tienen|traen) (?:todos|los demas|los otros)\b/.test(limpio) && !/premi|lugar/.test(limpio)) return { texto: `${junta(mesa.map((a) => `${a.asiento === s.yo ? "tú" : a.nombre} ${miles(total(a))}`)).replace(/^./, (x) => x.toUpperCase())}.` };
  if (total(yo) === 0) return { texto: `Te quedaste sin fichas.${mesa.length === 1 ? ` Ganó ${mesa[0].nombre}.` : mesa.length > 1 ? ` Quedan ${mesa.length} jugando, y va primero ${mesa[0].nombre}.` : ""}` };
  if (mesa.length < 2) return { texto: "Ya solo quedas tú con fichas. ¡Ganaste!" };
  const L = lugar(yo), iguales = mesa.every((a) => total(a) === total(yo)), ciegas = total(yo) / grande, bb = ciegas >= 10 ? Math.round(ciegas) : Math.round(10 * ciegas) / 10;
  const puestas = (yo.enElBote ?? 0) > 0 ? `, contando ${miles(yo.enElBote)} que ya pusiste` : "", solo = mesa.length === 2 ? mesa.find((a) => a.asiento !== s.yo).nombre : null;
  const uno = iguales ? `Tienes ${miles(total(yo))} fichas${puestas}, igual que ${solo ?? "todos"}.` : `Tienes ${aprox(yo)}${miles(total(yo))} fichas${puestas}${puestas ? "," : ""} y vas en ${ORDINAL[L]} lugar de ${mesa.length}${mesa.filter((a) => total(a) === total(yo)).length > 1 ? ", empatado" : ""}.`;
  const otro = mesa.find((a) => a.asiento !== s.yo), dos = iguales ? "" : L === 1 ? ` Te sigue ${otro.nombre}, con ${miles(total(otro))}.` : ` Primero va ${otro.nombre}, con ${miles(total(otro))}.`;
  const tres = ` Te alcanza para ${bb === 1 ? "1 ciega grande" : `${bb} ciegas grandes`}${ciegas <= 10 ? ": vas corto" : ""}.`;
  if (/premi|valen|\bcobr|\bcuanto (?:me |le |se |les )*(?:toca|dan|gano|gana|ganaria|lleva|llevo|cobr|pagan)|\bque (?:gana|se lleva)\b/.test(limpio) && !/\bbote\b|\bmano\b/.test(limpio)) {
    if (!s.torneo) return { texto: `${uno} Jugamos sin torneo: no hay premios que repartir.` };
    const { premios } = con.mesa.guardar(), suma = premios.reduce((a, b) => a + b, 0), cien = (p) => Math.round((100 * p) / suma), n = premios.length, LUGAR = ["primero", "segundo", "tercero", "cuarto", "quinto"];
    const cual = /\bsegundo\b/.test(limpio) ? 1 : /\btercero?\b/.test(limpio) ? 2 : /\bcuarto\b/.test(limpio) ? 3 : /\b(?:primero?|gano|gane|ganara|campeon)\b/.test(limpio) ? 0 : null;
    if (cual !== null) return { texto: `${cual < n ? `De cada 100 de los premios, al ${LUGAR[cual]} le tocan ${cien(premios[cual])}` : `El ${LUGAR[cual]} no se lleva nada`}. ${n === 1 ? "Todo es para el primero." : cual < n ? `Lo demás: ${junta(premios.map((p, i) => [i, `${cien(p)} para el ${LUGAR[i]}`]).filter(([i]) => i !== cual).map(([, x]) => x))}.` : `Solo hay premio para los ${n === 2 ? "dos" : "tres"} primeros.`}` };
    const fichas = s.asientos.map((a) => (a ? total(a) : 0)), vale = valorDelAsiento(fichas, premios, mesa.length, s.yo) / suma;
    const pagan = n === 1 ? "Solo hay premio para el primero" : `Hay premio para los ${n === 2 ? "dos" : n === 3 ? "tres" : n} primeros: de cada 100, ${junta(premios.map((p, i) => `${cien(p)} para el ${LUGAR[i]}`))}`;
    return { texto: `${pagan}. ${mesa.length <= n ? "Ya estás dentro" : `Falta que ${mesa.length - n === 1 ? "caiga uno" : `caigan ${mesa.length - n}`}`}. Con tus fichas de ahora, de cada 100 te tocarían de media unos ${Math.max(1, cien(vale * suma))}.` };
  }
  if (/\bcuantos (?:quedamos|quedan|siguen|somos)|quienes siguen/.test(limpio)) return { texto: `Quedan ${mesa.length} con fichas, contándote a ti: ${junta(mesa.map((a) => (a.asiento === s.yo ? "tú" : a.nombre)))}.` };
  if (/\bquien(?:es)? (?:ya )?(?:salio|salieron|perdio|perdieron|quedo fuera|quedaron fuera|cayo|cayeron|eliminaron)\b/.test(limpio)) { const fuera = s.asientos.filter((a) => a && total(a) === 0).map((a) => a.nombre); return { texto: `${fuera.length === 0 ? "De los que siguen en la mesa, nadie" : `Ya ${fuera.length === 1 ? "quedó" : "quedaron"} fuera ${junta(fuera)}`}. Quedan ${mesa.length} con fichas: ${junta(mesa.map((a) => (a.asiento === s.yo ? "tú" : a.nombre)))}.` }; }
  if (/\bultimo|perdiendo|menos|abajo|peor/.test(limpio) && /\bquien/.test(limpio) && !iguales) { const a = mesa.at(-1); return { texto: `El último ${a.asiento === s.yo ? "eres tú" : `es ${a.nombre}`}, con ${miles(total(a))} fichas.${a.asiento === s.yo ? "" : ` Tú vas en ${ORDINAL[L]} lugar.`}` }; }
  if (/\bciegas?|bb\b/.test(limpio)) return { texto: `${mayuscula(tres.trim())} Tienes ${miles(total(yo))} fichas y la ciega grande es ${miles(grande)}.` };
  return { texto: `${uno}${dos}${tres}` };
}

// --- Las manos de antes -------------------------------------------------------------------------------

/** Las manos acabadas que hay en el cuaderno: { numero, mano, antes, despues }, la última al final. */
export function manosAcabadas(t) {
  const estados = [...t.fotos.map((f) => f.mesa), t.mesa.guardar()], salen = [];
  for (let k = 1; k < estados.length; k++) {
    const a = estados[k - 1], b = estados[k];
    if (a.mano && (!b.mano || b.numero !== a.numero) && b.numero >= a.numero) salen.push({ numero: a.numero, a, b, linea: t.fotos[k - 1].linea, yo: a.yo });
  }
  return salen;
}
const nombreEn = (g, i) => (i === g.yo ? "tú" : g.personas[i]?.nombre ?? "alguien");
/** Lo que ganó o perdió cada uno: con las fichas de después, si nadie ha tocado nada más. */
function cuentasDe({ a, b }) {
  // Si con la misma línea empezó otra mano, las fichas de después están en ella, antes de poner las ciegas.
  const tiene = (i) => (b.mano ? b.mano.inicio[i] || b.personas[i]?.fichas || 0 : b.personas[i]?.fichas ?? 0);
  return a.mano.inicio.map((n, i) => (n > 0 && b.personas[i]?.nombre === a.personas[i]?.nombre ? tiene(i) - n : 0));
}
export function manosPasadas(con, { atras = false, deEsa = false, limpio = "", persona: quien }) {
  const { t, s, ultimo } = con, todas = manosAcabadas(t);
  if (todas.length === 0) return { texto: "Todavía no acaba ninguna mano." };
  if (/\bcuantas\b.*\b(?:he ganado|gane|llevo ganad\w+|hemos ganado|he perdido|perdi)\b/.test(limpio)) { const n = todas.filter((m) => cuentasDe(m)[m.a.yo] > 0).length; return { texto: `De ${todas.length === 1 ? "la única mano que acabó" : `las ${todas.length} manos que acabaron`}, ${n === 0 ? "no ganaste ninguna" : `ganaste ${n === 1 ? "una" : n}`}.` }; }
  const pedida = /\bmano \d+\b/.test(limpio) ? Number(/\bmano (\d+)\b/.exec(limpio)[1]) : null;
  // «Hace dos manos»: la penúltima.
  const hace = /\bhace (dos|tres|cuatro|cinco|[2-9]) manos\b/.exec(limpio)?.[1], N = { dos: 2, tres: 3, cuatro: 4, cinco: 5 }[hace] ?? Number(hace ?? 0);
  const una = N > 0 ? todas.at(-N) : pedida !== null ? todas.findLast((m) => m.numero === pedida) : atras && ultimo?.mano ? todas.findLast((m) => m.numero < ultimo.mano) : deEsa && ultimo?.mano ? todas.findLast((m) => m.numero === ultimo.mano) : todas.at(-1);
  if (!una) return { texto: pedida !== null ? `La mano ${pedida} no la tengo apuntada.` : "Antes de esa no tengo ninguna." };
  const { a } = una, { mano } = a, gana = cuentasDe(una), de = (n) => miles(n / a.escala), mias = mano.misCartas, mio = gana[a.yo], ganan = gana.map((n, i) => [n, i]).filter(([n]) => n > 0).sort((x, y) => y[0] - x[0]).map(([, i]) => i);
  const tuyas = mias ? `Tenías ${dosCartas(mias)}` : "No apuntaste tus cartas", seRetiro = mano.historia.some((h) => h.asiento === a.yo && h.tipo === "retirarse") || /T[uú]: te retiras|T[uú]: retirarse/.test(una.linea);
  const recuerda = { mano: una.numero }, cual = una === todas.at(-1) && pedida === null && N === 0 ? "En la última mano" : `En la mano ${una.numero}`;
  if (quien !== null && quien !== s.yo) {
    const i = a.personas.findIndex((p) => p?.nombre === s.asientos[quien].nombre), suyas = i < 0 ? [] : mano.historia.filter((h) => h.asiento === i);
    if (i < 0 || !(mano.inicio[i] > 0)) return { texto: `${cual}, ${s.asientos[quien].nombre} no jugó.`, recuerda };
    const hizo = suyas.map((h) => ({ retirarse: "se retiró", pasar: "pasó", igualar: `igualó ${de(h.hasta)}`, subir: `subió a ${de(h.hasta)}` })[h.tipo]);
    return { texto: `${cual}, ${s.asientos[quien].nombre} ${hizo.length > 0 ? junta(hizo.slice(-4)) : "no llegó a hacer nada"}. ${gana[i] > 0 ? `Ganó ${de(gana[i])}.` : gana[i] < 0 ? `Perdió ${de(-gana[i])}.` : "Quedó como estaba."}`, recuerda };
  }
  const quienGana = ganan.length === 0 ? "" : ganan.length === 1 && ganan[0] === a.yo ? ` La ganaste tú: ${de(mio)} fichas.` : ` ${ganan.length > 1 ? "Ganaron" : "Ganó"} ${junta(ganan.map((i) => nombreEn(a, i)))}${ganan.length === 1 ? `, ${de(gana[ganan[0]])} fichas` : ""}.`;
  const tablero = mano.tablero.length > 0 && mias && !seRetiro ? ` y acabaste con ${describir(mias, mano.tablero).corto}` : "";
  const yo = ganan.includes(a.yo) ? "" : mio < 0 ? ` Tú perdiste ${de(-mio)}${seRetiro ? " y te retiraste" : ""}.` : ` Tú ${seRetiro ? "te retiraste sin perder nada" : "quedaste como estabas"}.`;
  // «¿Y cuánto ganó?»: solo eso.
  if (/^(?:y |pero )*cuant[oa]s? (?!(?:fichas )?(?:perdi|gane|me|se me|puse)\b)/.test(limpio) && ganan.length > 0 && !ganan.includes(a.yo)) return { texto: `${junta(ganan.map((i) => `${nombreEn(a, i)} ganó ${de(gana[i])}`))} fichas en la mano ${una.numero}.`, recuerda };
  return { texto: `${cual}: ${tuyas.replace(/^./, (x) => x.toLowerCase())}${tablero}.${quienGana}${yo}`, recuerda };
}

// --- El repaso ----------------------------------------------------------------------------------------

const repasadas = new WeakMap(); // cada decisión se calcula una vez
const LAS_MAS = 80;
const esMia = ({ linea, mesa: { mano, yo } }) => mano && !mano.acabada && mano.turno === yo && mano.misCartas && /^· T[uú]: /.test(linea) && mano.tablero.length === [0, 3, 4, 5][mano.ronda];
/** ¿Hay decisiones que aconsejó otro bot, antes de cambiarlo? De esas no se sabe qué se dijo. */
const conOtroBot = ({ t }) => t.fotos.some((f) => esMia(f) && f.mesa.sello !== t.mesa.sello);
/** Las decisiones que tomé con este bot, con lo que decía el consejo: { numero, elegida, hizo, veces, mano }. */
export function decisiones({ t, bot }) {
  const fotos = t.fotos, estados = [...fotos.map((f) => f.mesa), t.mesa.guardar()], hasta = performance.now() + 2500, salen = [];
  for (let k = fotos.length - 1; k >= 0 && salen.length < LAS_MAS && performance.now() < hasta; k--) {
    const { mano, numero } = fotos[k].mesa;
    if (!esMia(fotos[k]) || fotos[k].mesa.sello !== t.mesa.sello) continue;
    if (!repasadas.has(fotos[k])) {
      const mesa = abrirMesa(fotos[k].mesa, { bot }), s = mesa.situacion(), c = mesa.consejo({ calcula: "recordado" }), despues = estados[k + 1].mano, linea = fotos[k].linea;
      const h = despues && estados[k + 1].numero === numero ? despues.historia[mano.historia.length] : null, e = fotos[k].mesa.escala;
      const tipo = h ? h.tipo : /retira/.test(linea) ? "retirarse" : /todo/.test(linea) ? "subir" : /iguala/.test(linea) ? "igualar" : /pasa/.test(linea) ? "pasar" : "subir";
      const cifra = /(\d[\d,]*)\D*$/.exec(linea)?.[1], a = h ? h.hasta / e : cifra ? Number(cifra.replace(/,/g, "")) : /todo/.test(linea) ? s.maximo : 0;
      const hizo = tipo === "subir" && a >= s.maximo ? { tipo: "todo", cantidad: a } : { tipo: tipo === "subir" && s.apuesta === 0 ? "apostar" : tipo, cantidad: a, pone: s.igualar };
      repasadas.set(fotos[k], { numero, s, elegida: c.elegida, hizo, veces: familias(c).find((f) => f.cual === familia(hizo))?.veces ?? 0, misma: familia(hizo) === familia(c.elegida) });
    }
    salen.push(repasadas.get(fotos[k]));
  }
  return salen;
}
export function repaso(con, { mas = false, limpio = "", jugada = null } = {}) {
  const { ultimo, di } = con, todas = decisiones(con), PRETERITO = { retirarse: () => "te retiraste", igualar: (d) => (d.s.igualar > 0 ? "igualaste" : "pasaste"), subir: (d) => (d.s.apuesta === 0 ? `apostaste ${miles(d.hizo.cantidad)}` : `subiste a ${miles(d.hizo.cantidad)}`), todo: () => "fuiste con todo" };
  const deAntes = conOtroBot(con), desde = deAntes ? " desde que cambió el bot" : "";
  if (todas.length === 0 && deAntes) return { texto: "Lo que llevas jugado te lo aconsejó el bot de antes, y yo juego distinto: eso no lo puedo repasar. Pregúntame cuando llevemos unas manos." };
  if (todas.length === 0) return { texto: "Todavía no has tomado ninguna decisión en esta partida. Pregúntame cuando llevemos unas manos." };
  // «¿Hubiera ganado?»: no se puede saber, y tampoco dice si estuvo bien.
  if (/\b(?:hubiera\w*|hubiese\w*|habria) (?:ganado|salido|pasado|quedado|convenido)\b|\biba a ganar\b|\bla (?:ganaba|hubiera ganado)\b/.test(limpio)) {
    const d = todas.find((x) => familia(x.hizo) === "retirarse");
    return { texto: `No lo puedo saber: no veo las cartas de los demás.${d ? ` ${d.misma ? "Retirarte fue lo que te aconsejé" : `Yo te había dicho «${forma(familia(d.elegida), d.s, d.elegida).manda}»`}.` : ""} Y que saliera bien o mal no dice si la decisión era buena.` };
  }
  const otras = todas.filter((d) => !d.misma).sort((a, b) => a.veces - b.veces), son = todas.length === 1 ? `Llevas 1 decisión${desde}` : `De tus ${todas.length === LAS_MAS ? "últimas " : ""}${todas.length} decisiones${desde}`;
  const cuenta = (d) => `En la mano ${d.numero} te dije «${forma(familia(d.elegida), d.s, d.elegida).manda}» y ${PRETERITO[familia(d.hizo)](d)}: con esas cartas yo eso ${d.veces < 0.05 ? `${v10(d.veces)} lo hago` : `lo hago ${v10(d.veces)}`}`;
  // «¿Hice bien en pagar?»: la última.
  if (!mas && /\bhice (?:bien|mal)|jugue (?:bien|mal)|estuvo (?:bien|mal)|debi|error|la regue|equivoque|mala idea|tenia que\b/.test(limpio) && !/cuantos|cuantas|errores|jugadas|^(?:y )?(?:en )?que|\ben (?:algo|alguna|que)\b|\balgo\b|\bhoy\b|\bnoche\b|\bpartida\b|\btodo\b|\bhasta\b|\bjugando\b/.test(limpio)) {
    // «¿Hice bien en pagar?»: la última vez que pagué.
    const clase = jugada === "pasar" ? "igualar" : jugada, d = todas.find((x) => familia(x.hizo) === clase) ?? todas[0];
    return { texto: d.misma ? `${d === todas[0] ? "Tu última decisión" : `Lo de la mano ${d.numero}`} fue lo que te aconsejé: ${forma(familia(d.elegida), d.s, d.elegida).tu}. ${di("Que después salga bien o mal ya es suerte.", "Lo que pase después ya depende de las cartas.")}${otras.length > 0 ? ` Antes, en ${otras.length === 1 ? "una sí hiciste" : `${otras.length} sí hiciste`} otra cosa: escribe «más» y te digo.` : ""}` : `${cuenta(d)}.${d.veces >= 0.3 ? " No fue ningún error." : ""}`, recuerda: { repaso: 0 } };
  }
  if (otras.length === 0) return { texto: `${son}${todas.length === 1 ? " y" : ","} en todas hiciste lo que te aconsejé.` };
  const k = mas ? (ultimo?.repaso ?? 0) : 0, d = otras[k];
  if (!d) return { texto: "Ya no hay más: en las demás hiciste lo que te aconsejé." };
  const cabeza = k > 0 ? "" : todas.length === 1 ? "" : `${son}, en ${otras.length === 1 ? "una hiciste" : `${otras.length} hiciste`} otra cosa. `;
  return { texto: `${cabeza}${cuenta(d)}.${k === 0 && otras.length > 1 ? " ¿Quieres ver otra? Escribe «más»." : ""}`, recuerda: { repaso: k + 1 } };
}
