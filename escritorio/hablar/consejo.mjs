// Las respuestas sobre la mano: por qué ese consejo, otra jugada, qué pasa si alguien sube, otras cartas y qué tengo. Todo sale
// de preguntarle al propio bot en una copia de la mesa; la partida no se toca.
import { fuerza } from "../nucleo/cartas.mjs";
import { desconocido } from "../nucleo/memoria.mjs";
import { abrirMesa, carta } from "../nucleo.mjs";
import { calculada, conQue } from "../respuesta.mjs";
import { junta, juntaConO } from "../texto.mjs";
import { cada, deJugada, ganaV, familia, familias, forma, mayuscula, miles, v10 } from "./decir.mjs";
import { CATEGORIAS, conPalo, describir, dosCartas, mejoras, palo, porUna, rango, sola, una, varias } from "./mano.mjs";

const CAMBIA = 0.15; // desde aquí se dice que lo que recuerda de alguien cuenta
const vivo = (a) => a?.estado === "juega" || a?.estado === "todo dentro";
const copiar = (mesa, bot) => abrirMesa(mesa.guardar(), { bot });
const cartasDe = (s) => [s.misCartas.map(carta), s.tablero.map(carta)];
const FALTAN = { flop: "las tres cartas de la mesa", turn: "la cuarta carta de la mesa", river: "la última carta de la mesa" };

/** Por qué ahora no se puede hablar de una decisión mía, o null. */
function falta({ s, t }, { turno = true } = {}) {
  if (s.falta === "mano" && t.acabo()) return "La partida ya acabó. Para jugar otra, pulsa «Otra partida».";
  if (s.falta === "mano") return "Ahora no hay ninguna mano en juego. Toca tus dos cartas y te digo.";
  if (!vivo(s.asientos[s.yo])) return "Tú ya no juegas esta mano. En la siguiente seguimos.";
  if (!s.misCartas) return "Todavía no sé tus cartas. Tócalas y te digo.";
  if (s.falta in FALTAN) return `Primero toca ${FALTAN[s.falta]}, y te digo.`;
  if (s.asientos[s.yo].estado === "todo dentro") return "Ya fuiste con todo: en esta mano no te queda nada que decidir.";
  if (s.falta === "resultado") return "La mano ya acabó: falta decirme quién ganó.";
  if (turno && !s.meToca) return `Todavía no te toca: falta ${s.asientos[s.turno].nombre}. En cuanto te toque te digo qué hacer.`;
  return null;
}

// --- Por qué ------------------------------------------------------------------------------------------

/** Con qué otra carta cambiaría lo que más hace: { cartas, familia } la más parecida, "nunca" si no cambia, o null si no dio tiempo. */
export function dondeCambia(mesa, s, c) {
  const [mias, tablero] = cartasDe(s), hago = familias(c)[0].cual, [alta, baja] = [...mias].sort((a, b) => rango(b) - rango(a)), pareja = rango(alta) === rango(baja), hasta = performance.now() + 1500;
  const libre = (c1, no) => !tablero.includes(c1) && c1 !== no, otras = [];
  /** La carta de ese número, del mismo palo que la que cambia si está libre; si no, de uno que no haga color. */
  const deNumero = (r, vieja, con) => [palo(vieja), ...[0, 1, 2, 3].sort((a, b) => tablero.filter((x) => palo(x) === a).length - tablero.filter((x) => palo(x) === b).length)].map((p) => p * 13 + r).find((x) => libre(x, con));
  for (let r = 0; r < 13; r++) {
    if (r === rango(baja)) continue;
    const nuevas = pareja ? [deNumero(r, alta, -1), deNumero(r, baja, deNumero(r, alta, -1))] : [alta, deNumero(r, baja, alta)];
    if (nuevas.every((x) => x !== undefined)) otras.push({ cartas: nuevas, lejos: Math.abs(r - rango(baja)) + ((r > rango(baja)) === (hago === "retirarse") ? 0 : 0.5) });
  }
  otras.sort((a, b) => a.lejos - b.lejos);
  for (const { cartas } of otras) {
    if (performance.now() > hasta) return null;
    const [mas] = familias(mesa.consejo({ cartas }));
    if (mas.cual !== hago && mas.veces >= 0.5) return { cartas, familia: mas };
  }
  return "nunca";
}

/** Las cartas con las que cambia, dichas sin decir más de lo que es verdad: el palo se nombra si con otro no pasa lo mismo. */
export function comoLlamarlas(mesa, cartas, cual, tablero) {
  const [a, b] = cartas, juntas = [];
  for (let p = 0; p < 4; p++) for (let q = 0; q < 4; q++) {
    const [x, y] = [p * 13 + rango(a), q * 13 + rango(b)];
    if (x !== y && !(rango(a) === rango(b) && p < q) && !tablero.includes(x) && !tablero.includes(y)) juntas.push([x, y]);
  }
  const hace = juntas.map((l) => [l, familias(mesa.consejo({ cartas: l }))[0].cual === cual]), parte = (lista) => (lista.length === 0 ? 0 : lista.filter(([, si]) => si).length / lista.length);
  if (parte(hace) >= 0.9) return dosCartas(cartas, { palos: false });
  const mismo = palo(a) === palo(b);
  if (parte(hace.filter(([[x, y]]) => (palo(x) === palo(y)) === mismo)) >= 0.9) return dosCartas(cartas);
  return [a, b].sort((x, y) => rango(y) - rango(x)).map(conPalo).join(" y ");
}

/** Lo que puedo ganar si igualo: de cada quien, hasta lo que yo tenga puesto. */
export function alcanzable(s) {
  const yo = s.asientos[s.yo], tope = yo.enElBote + s.igualar;
  return s.asientos.reduce((suma, a) => suma + (a ? Math.min(a.enElBote, a.asiento === s.yo ? a.enElBote : tope) : 0), 0);
}

// Antes del flop casi nunca sube, ni con ases: lo raro se explica antes de que lo pregunten.
const BUENA = 0.85, SUBE_TU = "Lo normal entre personas es subir; no está mal si subes tú.";
const sinSubir = (s) => s.calle === "preflop" && s.tablero.length === 0 && s.apuesta <= s.ciegas[1] && s.numero > 0;
/** De las manos que juega en este momento, qué parte entra igualando. Se pregunta una de cada clase, con su peso. */
export function entraIgualando(mesa) {
  let iguala = 0, sube = 0;
  for (let a = 0; a < 13; a++) for (let b = 0; b < 13; b++) {
    const cartas = a > b ? [a, b] : [a, 13 + b], peso = a > b ? 4 : a === b ? 6 : 12;
    for (const f of familias(mesa.consejo({ cartas }))) if (f.cual === "igualar") iguala += peso * f.veces; else if (f.cual !== "retirarse") sube += peso * f.veces;
  }
  return iguala + sube > 0 ? iguala / (iguala + sube) : 0;
}
/** Por qué entra igualando con una mano así, o null si no es el caso. */
function porQueSoloIgualo(mesa, s, c, { preguntado = false } = {}) {
  if (!sinSubir(s) || s.igualar === 0 || familias(c)[0].cual !== "igualar" || (!preguntado && mejorQue(s.misCartas.map(carta)) < BUENA)) return null;
  const parte = entraIgualando(mesa);
  if (parte < 0.6) return null;
  return [`${parte >= 0.85 ? "Casi siempre" : "La mayoría de las veces"} entro igualando, con manos buenas y con regulares, para que no se note cuál traigo. Así aprendí, jugando contra mí.`, SUBE_TU];
}

/** Lo mismo sin acordarse de nadie, o solo sin acordarse de uno. */
function sinRecordar(mesa, bot, quienes) {
  const g = mesa.guardar();
  for (const i of quienes) if (g.personas[i]) g.personas[i].sabe = desconocido();
  return familias(abrirMesa(g, { bot }).consejo());
}
/** Si lo que recuerda de alguien cambia el consejo: { quien, antes, ahora }, o null. */
export function influye(mesa, s, c, bot) {
  const [ahora] = familias(c), rivales = s.asientos.filter((a) => a && a.asiento !== s.yo && vivo(a)).map((a) => a.asiento), veces = (lista) => lista.find((f) => f.cual === ahora.cual)?.veces ?? 0;
  if (rivales.length === 0 || Math.abs(veces(sinRecordar(mesa, bot, rivales)) - ahora.veces) < CAMBIA) return null;
  const [quien] = rivales.map((i) => ({ i, lista: sinRecordar(mesa, bot, [i]) })).map(({ i, lista }) => ({ i, antes: veces(lista), cambia: Math.abs(veces(lista) - ahora.veces) })).sort((a, b) => b.cambia - a.cambia);
  return quien.cambia >= CAMBIA ? { quien: quien.i, antes: quien.antes, ahora } : null;
}

/** De dónde sale una jugada calculada. */
const CALCULADA = (s) => `${calculada(s)}, así que hice la cuenta con ${conQue(s)}`;

/** Las razones de un consejo, de la que más importa a la que menos. Las tres primeras son la respuesta; las demás, «dime más». */
function razones({ di, bot }, mesa, s, c, { deSubir = false } = {}) {
  const [mias, tablero] = cartasDe(s), lista = familias(c), [mas] = lista, elegida = c.elegida, hace = familia(elegida), mia = lista.find((f) => f.cual === hace);
  if (c.porque === "ausentes") return ["Los que faltan por hablar llevan doce manos o más sin jugar.", "Con subir lo mínimo te llevas las ciegas, tengas las cartas que tengas."];
  const f = fuerza(...mias, tablero), fuertes = f[4] / 255, gana = ganaV(c.fuerza.final), salen = [`${describir(mias, tablero).frase} ${porUna(mias, tablero)}`.trim()], despues = [];
  const { precio } = c, pide = precio && Math.max(precio.fichas, s.torneo ? precio.premios : 0), porPremios = precio && s.torneo && precio.premios - precio.fichas >= 0.05;
  // Si no me alcanza para todo el bote, solo cuenta lo que puedo ganar.
  const puedo = precio && alcanzable(s), enPrecio = precio && `poner ${miles(c.igualar)} para ganar ${miles(puedo)} ${c.fuerza.final >= pide ? "sale a cuenta con ganar" : "pide ganar"} ${cada(pide)}${porPremios ? ", contando los premios" : ""}${puedo < c.bote ? ` (del bote, que tiene ${miles(c.bote)}, no puedes ganar más)` : ""}`;
  const entra = porQueSoloIgualo(mesa, s, c, { preguntado: deSubir });
  // Lo que extraña va primero, y con las tres frases que caben.
  if (entra) { salen.push(...entra); despues.push(`Contra una mano cualquiera ${gana}, y ${enPrecio}.`); }
  else if (hace === "retirarse" && c.fuerza.final > pide) {
    salen.push(`Contra una mano cualquiera ${gana}, pero contra las mejores (parejas del 10 para arriba, as y rey) ${ganaV(fuertes) === gana ? "eso no alcanza" : `${ganaV(fuertes)}`}.`);
    despues.push(`${mayuscula(enPrecio)}.`);
  } else if (precio && hace !== "subir") salen.push(`Contra una mano cualquiera ${gana}, y ${enPrecio}.`);
  else salen.push(`Contra una mano cualquiera ${gana}${s.apuesta === 0 && tablero.length > 0 ? ", y nadie ha apostado" : ""}.`);

  if (tablero.length === 5 && (hace === "subir" || hace === "todo") && c.fuerza.final < 0.35) salen.push("Es un farol: con esto casi solo ganas si los demás se retiran.");
  if (hace !== mas.cual && mas.veces > mia.veces) salen.push(`Esta vez toca lo menos habitual, a propósito, para que no te lean: lo normal con esta mano es ${forma(mas.cual, s, mas.jugada).tu}.`);
  const otras = lista.filter((x) => x !== mia && x.veces >= 0.05), veces = `Con esta mano ${forma(hace, s).yo} ${v10(mia.veces)}${otras.length > 0 ? `; las demás, ${juntaConO(otras.map((x) => forma(x.cual, s).yo))}` : ""}.`;
  // Calculada, no se compara con otras cartas ni con otra memoria: habría que calcular cada una.
  if (c.porque === "calculo") return [...salen, `${mayuscula(CALCULADA(s))}.`, ...despues, veces];
  const memoria = influye(mesa, s, c, bot);
  if (memoria) {
    const { nombre } = s.asientos[memoria.quien], [a, b] = [v10(memoria.antes), v10(memoria.ahora.veces)];
    salen.push(`También cuenta lo que he visto de ${nombre}${a === b ? "" : `: sin eso, ${forma(memoria.ahora.cual, s).haria} ${a}, y no ${b}`}.`);
  }
  const otra = dondeCambia(mesa, s, c);
  if (otra === "nunca") salen.push(rango(mias[0]) === rango(mias[1]) ? "Con cualquier otra pareja haría lo mismo." : "Con otra carta en lugar de la más baja haría lo mismo.");
  else if (otra) {
    const que = tablero.length > 0 ? describir(otra.cartas, tablero) : null, son = que?.mia && que.cat > 0 && que.corto !== dosCartas(otra.cartas) ? ` (${que.corto})` : "";
    salen.push(`${di("Con", "En cambio, con")} ${comoLlamarlas(mesa, otra.cartas, otra.familia.cual, tablero)}${son}, lo normal sería ${forma(otra.familia.cual, s, otra.familia.jugada).tu}.`);
  }
  despues.push(veces);
  if (!memoria) despues.push("Lo que recuerdo de los demás aquí no cambia nada.");
  return [...salen, ...despues];
}

/** Mi última decisión de esta mano o de la anterior, si ahora no me toca: { mesa, s, mia }. `mia`: si la aconsejó este bot. */
function laDeAntes({ t, bot }) {
  for (let k = t.fotos.length - 1, n = 0; k >= 0 && n < 25; k--, n++) {
    const { mano, yo } = t.fotos[k].mesa;
    if (!mano || mano.acabada || mano.turno !== yo || !mano.misCartas || mano.tablero.length !== [0, 3, 4, 5][mano.ronda]) continue;
    const mesa = abrirMesa(t.fotos[k].mesa, { bot });
    return { mesa, s: mesa.situacion(), mia: t.fotos[k].mesa.sello === t.mesa.sello };
  }
  return null;
}

/** Lo mismo, más fácil: una sola idea. */
function facil(mesa, s, c) {
  const hace = familia(c.elegida), f = c.fuerza.final, contraUna = `esta mano ${ganaV(f)} contra una cualquiera`, entra = porQueSoloIgualo(mesa, s, c);
  if (c.porque === "ausentes") return "Más fácil: los demás no están jugando, y subiendo lo mínimo te quedas con las ciegas.";
  if (c.porque === "calculo") return `Más fácil: ${CALCULADA(s)}. A la larga, esto es lo que mejor sale.`;
  if (hace === "retirarse") return `Más fácil: seguir te cuesta ${miles(s.igualar)}, y con esta mano a la larga se pierde más de lo que se gana. Retirarte ahora sale más barato.`;
  if (entra) return `Más fácil: con esta mano igualo para que nadie sepa que es buena. ${entra[1]}`;
  if (hace === "igualar") return s.igualar === 0 ? "Más fácil: pasar no cuesta nada. Ves qué hacen los demás sin poner más fichas." : `Más fácil: pones ${miles(s.igualar)} y puedes ganar ${miles(alcanzable(s))}. Con que ganes ${cada(Math.max(c.precio.fichas, s.torneo ? c.precio.premios : 0))} ya sale a cuenta, y ${contraUna}.`;
  return f >= 0.6 ? `Más fácil: ${contraUna}. Al ${s.apuesta === 0 ? "apostar" : "subir"}, quien quiera seguir tiene que pagar más.` : `Más fácil: si se retiran, te llevas el bote sin enseñar nada. Si alguien paga, ${contraUna}.`;
}

export function porque(con, { mas = false, deEso = false, facil: masFacil = false, tema, limpio = "" } = {}) {
  const { di, ultimo } = con;
  // «¿Por qué?» después de un «¿y si…?» va de lo que se acaba de decir, no de la mesa.
  const supuesta = (deEso || mas) && ultimo?.escena ? ultimo.escena : null, no = supuesta ? null : falta(con), pasada = no ? laDeAntes(con) : null;
  if (no && !pasada) return { texto: no };
  if (no && tema === "que_hago") return { texto: no };
  const { mesa } = supuesta ?? pasada ?? con, cual = supuesta?.cartas, sitio = mesa.situacion();
  let c = mesa.consejo(cual ? { cartas: cual } : {});
  // De lo que solo se supone se explica lo que más haría, que es lo que se le dijo.
  if (supuesta) c = { ...c, elegida: familias(c)[0].jugada };
  const donde = cual ? { ...sitio, misCartas: cual } : sitio;
  if (tema === "que_hago") {
    const f = deJugada(c.elegida, donde), [mio] = familias(c).filter((x) => x.cual === familia(c.elegida));
    return { texto: `${di("Yo te digo", "Mi consejo es", "Te digo")} ${f.que}. Con esta mano ${forma(familia(c.elegida), donde).yo} ${v10(mio.veces)}.`, escena: null };
  }
  // «¿Por qué no subo?», «¿por qué solo igualo?»
  const deSubir = /\b(?:solo|nomas|nada mas|no|nunca|sin) (?:le |la |les |me |dices que )*(?:igual\w*|pag\w+|sub\w+|resub\w+|raise)\b|\bpor que (?:igual\w+|pag\w+)\b/.test(limpio);
  const todas = razones(con, mesa, donde, c, { deSubir }), quien = `${JSON.stringify(donde.misCartas)}${donde.numero}/${donde.historia.length}`, ya = mas && ultimo?.porque === quien ? ultimo.dichas ?? 3 : 0;
  if (masFacil) return { texto: facil(mesa, donde, c), escena: supuesta, recuerda: { porque: quien, dichas: ultimo?.porque === quien ? ultimo.dichas : 0 } };
  const lista = todas.slice(ya, ya + 3), antes = pasada ? `${pasada.mia ? "Te dije" : "Eso te lo aconsejó el bot de antes. Yo te diría"}: ${deJugada(c.elegida, donde).manda}. ` : "";
  const hay = lista.length > 0 ? lista : ["Eso es todo lo que sé explicar de esta jugada."];
  return { texto: antes + (antes ? hay.slice(0, 2) : hay).join(" "), escena: supuesta, recuerda: { porque: quien, dichas: ya + 3 } };
}

// --- Otra jugada --------------------------------------------------------------------------------------

/** «El doble», «medio bote»: a cuántas fichas sería. */
function enFichas(relativa, s, t) {
  if (!relativa) return null;
  if (relativa.de === "bote") return t.redondo(s.apuesta + relativa.por * (s.bote + s.igualar));
  return s.apuesta > 0 ? t.redondo(relativa.por * s.apuesta) : null;
}
export function otraJugada(con, { jugada, cantidad, relativa = null, limpio = "" }) {
  const { s, di, mesa, t } = con, no = falta(con);
  if (no) return { texto: no };
  if (cantidad === null && jugada === "subir") cantidad = enFichas(relativa, s, t);
  if (!jugada && cantidad === null) return porque(con, { tema: "que_hago" });
  const c = mesa.consejo(), lista = familias(c), { apuesta, igualar, minimo, maximo, puede } = s;
  let cual = cantidad !== null && jugada !== "todo" ? "subir" : jugada === "pasar" ? "igualar" : jugada;
  if (jugada === "igualar") cual = "igualar";
  const lomio = `Yo te digo ${deJugada(c.elegida, s).que}.`;
  const pierdes = cual === "retirarse" && /\bpierd\w+|\bcuesta\b/.test(limpio) ? ` Si te retiras solo pierdes lo que ya pusiste: ${miles(s.asientos[s.yo].enElBote)}.` : "";
  if (cual === "retirarse" && igualar === 0) return { texto: `Puedes pasar sin poner nada, así que retirarte no te ahorra nada. ${lomio}` };
  if (jugada === "pasar" && igualar > 0) return { texto: `No se puede pasar: hay que igualar ${miles(igualar)} o retirarse. ${lomio}` };
  if (jugada === "igualar" && igualar === 0) return { texto: `No hay nada que igualar: puedes pasar sin poner nada. ${lomio}` };
  if (cual === "subir" && cantidad !== null) {
    if (cantidad >= maximo) cual = "todo";
    else if (cantidad === apuesta && igualar > 0) cual = "igualar";
    else if (cantidad < minimo && puede.subir) return { texto: `${miles(cantidad)} no alcanza: ahora lo mínimo es ${apuesta === 0 ? "apostar" : "subir a"} ${miles(minimo)}. ${lomio}` };
  }
  if ((cual === "subir" || cual === "todo") && !puede.subir && !(cual === "todo" && igualar >= maximo)) return { texto: `Ahora no puedes subir. ${lomio}` };
  if (cual === "todo" && !puede.subir) cual = "igualar";
  const una = lista.find((f) => f.cual === cual), veces = una?.veces ?? 0, f = forma(cual, s), mia = familia(c.elegida) === cual, deMas = cual === "todo" && cantidad > maximo ? `Tienes ${miles(maximo)}: eso ya es ir con todo. ` : "";
  // La cantidad: cerca o lejos de las que usa el bot.
  let cuanto = "";
  if (cual === "subir" && cantidad !== null && una) {
    const suya = mia ? c.elegida.cantidad : una.jugada.cantidad, parte = cantidad / suya;
    if (cantidad !== suya) cuanto = parte > 1.35 ? ` ${miles(cantidad)} es más de lo que yo pondría: ${apuesta === 0 ? "apostaría" : "subiría a"} ${miles(suya)}.` : parte < 0.7 ? ` ${miles(cantidad)} es menos de lo que yo pondría: ${apuesta === 0 ? "apostaría" : "subiría a"} ${miles(suya)}.` : ` ${miles(cantidad)} queda cerca de lo mío, ${miles(suya)}.`;
  }
  if (mia) return { texto: `${deMas}${cuanto ? `${mayuscula(forma(cual, s).tu)} sí, eso te digo.${cuanto}` : di(`Sí: ${deJugada(c.elegida, s).tu} es lo que te digo.`, `Eso mismo te aconsejo: ${deJugada(c.elegida, s).tu}.`)} Con esta mano ${f.yo} ${v10(veces)}.${pierdes}` };
  const entra = cual === "subir" && veces < 0.3 ? porQueSoloIgualo(mesa, s, c) : null;
  const texto = veces < 0.005 ? di(`Con esta mano yo nunca ${f.yo}.`, `Aquí yo nunca ${f.yo}.`) : veces < 0.05 ? `Con esta mano casi nunca ${f.yo}.` : veces < 0.3 ? `Se puede, pero yo lo hago poco: ${v10(veces)}.` : `También vale: con esta mano ${f.yo} ${v10(veces)}.`;
  if (cual === "subir" && cantidad === null && una && /\b(?:a cuanto|que cantidad|cuant[oa]s?)\b/.test(limpio)) cuanto = ` Si de todos modos ${apuesta === 0 ? "apuestas, que sean" : "subes, que sea a"} ${miles(una.jugada.cantidad)}.`;
  return { texto: `${deMas}${texto}${veces >= 0.05 || cantidad === null ? cuanto : ""} ${lomio}${entra ? ` ${entra[0].replace(/ Así aprendí.*$/, "")} ${entra[1]}` : ""}${pierdes}` };
}

// --- ¿Y si el otro…? ----------------------------------------------------------------------------------

const conTodoGana = ({ s }) => `Contra una mano cualquiera ${ganaV(fuerza(...cartasDe(s)[0], cartasDe(s)[1])[0] / 255).replace(/^gana /, "ganas ").replace("no gana ", "no ganas ").replace("casi nunca gana", "casi nunca ganas")}.`;
export function siElOtro(con, { persona, jugada, cantidad, relativa = null, mia = null, limpio = "" }) {
  const { s, t, bot } = con, no = falta(con, { turno: false });
  if (no) return { texto: no };
  const copia = copiar(con.mesa, bot), pone = () => copia.situacion(), quedan = [1, 2, 3, 4, 5].map((k) => (s.yo + k) % 6).filter((i) => s.asientos[i]?.estado === "juega"), hace = jugada ?? "subir";
  if (persona === s.yo) persona = null;
  const uno = persona !== null ? s.asientos[persona] : null;
  if (uno && uno.estado !== "juega") return { texto: uno.estado === "todo dentro" ? `${uno.nombre} ya fue con todo: no puede hacer nada más.` : `${uno.nombre} ya no juega esta mano.` };
  if (quedan.length === 0) return { texto: "Ya nadie más puede subirte en esta mano." };
  // Primero lo mío, si me toca a mí: lo que le aconsejo o, si es retirarse, seguir en la mano.
  let mio = "";
  const calle = s.calle, cerrada = (que) => ({ texto: `${que} se cierra esta ronda, y ya nadie te puede subir hasta que salga otra carta. Pregúntame entonces.` });
  // «Y si me la paga»: para que me paguen tengo que haber subido yo.
  if (!mia && s.meToca && hace === "igualar" && /\bme (?:la )?(?:pag|igual|sig|aguant)/.test(limpio) && !["subir", "todo"].includes(familia(con.mesa.consejo().elegida)) && s.puede.subir) mia = { jugada: "subir", cantidad: null };
  if (mia && s.meToca) {
    const { puede, minimo, maximo } = s, pide = mia.cantidad ?? enFichas(mia.relativa, s, t), cual = mia.jugada === "igualar" && pide !== null && pide > s.apuesta ? "subir" : mia.jugada;
    if (cual === "retirarse") return { texto: "Si te retiras, lo que hagan los demás ya no te toca." };
    if (cual === "pasar" && s.igualar > 0) return { texto: `Ahora no puedes pasar: hay que igualar ${miles(s.igualar)} o retirarse.` };
    if ((cual === "subir" || cual === "todo") && !puede.subir) return { texto: "Ahora no puedes subir." };
    const delBot = familias(con.mesa.consejo()).find((f) => f.cual === "subir")?.jugada.cantidad, a = cual === "todo" ? maximo : Math.min(maximo, Math.max(minimo, pide ?? delBot ?? t.redondo(s.apuesta > 0 ? 3 * s.apuesta : s.bote / 2)));
    const mueve = cual === "pasar" || cual === "igualar" ? { tipo: s.igualar > 0 ? "igualar" : "pasar" } : a >= maximo ? { tipo: "todo" } : { tipo: s.apuesta === 0 ? "apostar" : "subir", a };
    copia.accion(null, mueve);
    mio = `Si ${mueve.tipo === "todo" ? "vas con todo" : mueve.a ? forma("subir", s, { cantidad: a }).si : forma("igualar", s).si}`;
    const s2 = pone();
    if (mueve.tipo === "todo" && (hace === "subir" || hace === "todo")) return { texto: `${mio}, ya no te queda nada que decidir, suba quien suba. ${conTodoGana(con)}` };
    if (s2.turno === null) return { texto: `${mio}, ya no queda nadie por hablar.` };
    if (s2.calle !== calle) return cerrada(`${mio},`);
  } else if (s.meToca) {
    const { elegida } = con.mesa.consejo(), deja = elegida.tipo === "retirarse", f = deja ? forma("igualar", s) : deJugada(elegida, s);
    if (elegida.todoDentro) return { texto: `Mi consejo es ${deJugada(elegida, s).tu}: después de eso ya no te queda nada que decidir.` };
    copia.accion(null, deja ? { tipo: s.igualar > 0 ? "igualar" : "pasar" } : elegida.tipo === "subir" || elegida.tipo === "apostar" ? { tipo: elegida.tipo, a: elegida.cantidad } : { tipo: elegida.tipo });
    mio = deja ? `Yo me retiraría ya. Si ${f.si}` : `Si ${f.si}`;
    const s2 = pone();
    if (s2.turno === null) return { texto: `${mio}, ya no queda nadie que te pueda subir.` };
    if (s2.calle !== calle) {
      if ((hace !== "subir" && hace !== "todo") || !s.puede.subir) return cerrada(`${mio},`);
      // Para que me suba tengo que subir yo antes.
      const otra = siElOtro(con, { persona, jugada, cantidad, relativa, mia: { jugada: "subir", cantidad: null } });
      return { ...otra, texto: `${mio}, se cierra esta ronda y ya nadie te sube. ${otra.texto}` };
    }
  }
  const quien = persona ?? quedan.find((i) => pone().asientos[i].porHablar) ?? quedan[0], { nombre } = s.asientos[quien];
  while (pone().turno !== quien) {
    const s2 = pone();
    if (s2.turno === s.yo) return { texto: `Antes de ${nombre} te toca a ti. Pregúntame cuando te toque.` };
    copia.accion(null, { tipo: s2.igualar > 0 ? "retirarse" : "pasar" });
    const s3 = pone();
    if (s3.turno === null || s3.calle !== calle) return { texto: hace === "subir" || hace === "todo" ? `${nombre} ya habló en esta ronda. Si nadie más sube, no te puede subir hasta que salga otra carta.` : `${nombre} ya habló en esta ronda. Pregúntame otra vez cuando salga la otra carta.` };
  }
  const suyo = pone(), si = mio ? `${mio} y ${nombre}` : `Si ${nombre}`;
  if (hace === "retirarse" || hace === "pasar" || hace === "igualar") {
    const tipo = hace === "retirarse" ? (suyo.igualar > 0 ? "retirarse" : "pasar") : suyo.igualar > 0 ? (hace === "pasar" ? "retirarse" : "igualar") : "pasar";
    copia.accion(null, { tipo });
    const s3 = pone(), dicho = { retirarse: "se retira", pasar: "pasa", igualar: "iguala" }[tipo];
    if (s3.falta === "terminar") return { texto: `${si} ${dicho}, te llevas el bote: ${miles(s3.bote)} fichas.` };
    const resto = s3.turno !== null && s3.calle === calle && s3.turno !== s.yo ? `, y falta ver qué hace ${s3.asientos[s3.turno].nombre}` : s3.meToca && s3.calle === calle ? ", y te toca a ti" : s3.turno === null ? ", y ya solo queda ver quién gana" : s3.calle !== calle ? ", y sale otra carta. Ahí te digo" : "";
    return { texto: `${si} ${dicho}, el bote queda en ${miles(s3.bote)}${resto}.` };
  }
  const { minimo, maximo, apuesta } = suyo;
  if (!suyo.puede.subir && maximo > apuesta) return { texto: `${nombre} ya no puede subir en esta ronda.` };
  let a = hace === "todo" ? maximo : cantidad ?? enFichas(relativa, suyo, t) ?? t.redondo(apuesta > 0 ? 3 * apuesta : Math.max(suyo.bote / 2, minimo)), nota = "";
  if (hace !== "todo" && a < minimo) { nota = cantidad === null ? "" : ` (lo mínimo ahí es ${miles(minimo)})`; a = minimo; }
  if (a >= maximo) { if (cantidad !== null && a > maximo) nota = ` (tiene ${miles(maximo)}, así que sería con todo)`; a = maximo; }
  const conTodo = a === maximo;
  copia.accion(null, conTodo ? { tipo: "todo" } : { tipo: "subir", a });
  while (pone().turno !== null && pone().turno !== s.yo && pone().calle === calle) copia.accion(null, { tipo: pone().igualar > 0 ? "retirarse" : "pasar" });
  const fin = pone();
  if (fin.turno !== s.yo || fin.calle !== calle) return { texto: `${si} ${conTodo ? "va con todo" : `sube a ${miles(a)}`}, ya no tendrías que poner nada más.` };
  const c = copia.consejo(), [mas, ...otras] = familias(c), tambien = otras.filter((f) => f.veces >= 0.05);
  const dice = conTodo ? `va con todo, ${miles(a)}` : `${apuesta === 0 ? "apuesta" : "sube a"} ${miles(a)}`;
  return {
    texto: `${si} ${dice}${nota}, lo normal sería ${forma(mas.cual, fin, mas.jugada).tu}. Lo haría ${v10(mas.veces)}${tambien.length > 0 ? `; las demás, ${juntaConO(tambien.map((f) => forma(f.cual, fin).haria))}` : ""}.`,
    escena: { mesa: copia }, recuerda: { persona: quien },
  };
}

// --- Otras cartas -------------------------------------------------------------------------------------

/** Dos cartas de verdad para «as y rey», sin repetir las que ya se ven. Null si no puede ser. */
export function elegirCartas({ cartas: [a, b], mismo }, tablero) {
  const libres = ({ r, p }) => [0, 1, 2, 3].filter((x) => (p === null || p === x) && !tablero.includes(x * 13 + r)), cuantas = (p) => tablero.filter((c) => palo(c) === p).length;
  const pares = libres(a).flatMap((p) => libres(b).map((q) => [p, q])).filter(([p, q]) => p * 13 + a.r !== q * 13 + b.r && (mismo === null ? a.p !== null || b.p !== null || p !== q : mismo === (p === q)));
  pares.sort((x, y) => cuantas(x[0]) + cuantas(x[1]) - cuantas(y[0]) - cuantas(y[1]));
  return pares.length > 0 ? [pares[0][0] * 13 + a.r, pares[0][1] * 13 + b.r] : null;
}

export function otrasCartas(con, { cartas, una: sola1, cambia, limpio = "" }) {
  const { t, di, bot } = con;
  let { s } = con, copia = copiar(con.mesa, bot), cuando = "";
  // Pregunta por las que ya trae: «con ases siempre se sube».
  if (cartas && s.meToca && s.misCartas && cartas.cartas.every((x) => x.p === null) && cartas.mismo === null && cartas.cartas.map((x) => x.r).sort().join() === s.misCartas.map((x) => rango(carta(x))).sort().join()) return porque(con, { limpio, tema: /\b(?:le entro|entro|la juego|que hago|me quedo|pago|subo|me conviene|conviene)\b/.test(limpio) && !/\bpor que\b/.test(limpio) ? "que_hago" : undefined });
  if (!cartas && sola1?.r != null && s.misCartas) {
    const mias = s.misCartas.map(carta).sort((x, y) => rango(y) - rango(x)), fuera = cambia != null && rango(mias[0]) === cambia ? 0 : 1;
    cartas = { cartas: [{ r: rango(mias[1 - fuera]), p: palo(mias[1 - fuera]) }, { r: sola1.r, p: sola1.p }], mismo: null };
  }
  if (!cartas) return { texto: "Dime las dos cartas, por ejemplo: «¿y si tuviera as y rey?»" };
  if (s.falta === "mano") {
    if (t.acabo() || !t.laQueViene()) return { texto: "Ahora no hay ninguna mano que jugar." };
    copia.empezarMano(t.reparto());
    cuando = "En la mano que viene, si nadie sube antes que tú, ";
    // Con la ciega grande, si todos se retiran ya no me toca: entra el último antes de mí.
    const s1 = copia.situacion();
    if (s1.asientos[s.yo].ciega === "grande" || s1.asientos[s.yo].enLaRonda === s1.apuesta) {
      while (copia.situacion().turno !== null && copia.situacion().turno !== s.yo) {
        const q = copia.situacion(), faltan = [1, 2, 3, 4, 5].map((k) => (q.turno + k) % 6).filter((i) => i !== s.yo && q.asientos[i]?.estado === "juega" && q.asientos[i].porHablar).length;
        if (faltan === 0) cuando = `En la mano que viene, si solo entra ${q.asientos[q.turno].nombre} igualando, `;
        copia.accion(null, { tipo: faltan > 0 ? "retirarse" : q.igualar > 0 ? "igualar" : "pasar" });
      }
    }
  } else if (s.falta in FALTAN) return { texto: `Primero toca ${FALTAN[s.falta]}, y te digo.` };
  else if (!vivo(s.asientos[s.yo]) || s.asientos[s.yo].estado === "todo dentro" || s.falta === "resultado") return { texto: "En esta mano ya no te queda nada que decidir. Pregúntamelo en la siguiente." };
  if (copia.situacion().turno !== s.yo) {
    const antes = copia.situacion();
    try { copia.pasanHasta(s.yo); } catch { return { texto: "En esta ronda ya no te toca. Pregúntamelo en la siguiente." }; }
    if (!cuando) cuando = `Si nadie más ${antes.apuesta > 0 && s.calle !== "preflop" ? "sube" : "entra"} antes que tú, `;
  }
  s = copia.situacion();
  const tablero = s.tablero.map(carta), estas = elegirCartas(cartas, tablero);
  if (!estas) return { texto: "Esas dos cartas no pueden ser: alguna ya está en la mesa." };
  const c = copia.consejo({ cartas: estas, calcula: true }), [mas, ...otras] = familias(c), que = tablero.length > 0 ? describir(estas, tablero) : null, tambien = otras.filter((f) => f.veces >= 0.05);
  const con1 = `con ${dosCartas(estas, { palos: cartas.mismo === true })}${que?.mia && que.cat > 0 && que.corto !== dosCartas(estas) ? ` (${que.corto})` : ""}`, haria = forma(mas.cual, s).haria;
  let compara = "";
  if (con.s.meToca) {
    const [ahora] = familias(con.mesa.consejo());
    compara = ahora.cual === mas.cual ? di(" Igual que con las tuyas.", " Lo mismo que ahora.") : ` Con las tuyas, lo normal es ${forma(ahora.cual, s, ahora.jugada).tu}.`;
  }
  // Sin decir palos se supone que son distintos: si con el mismo cambia, se dice.
  if (cartas.mismo === null && cartas.cartas.every((x) => x.p === null) && cartas.cartas[0].r !== cartas.cartas[1].r) {
    const juntas = elegirCartas({ ...cartas, mismo: true }, tablero), [otra] = juntas ? familias(copia.consejo({ cartas: juntas, calcula: true })) : [mas];
    if (otra.cual !== mas.cual) compara += ` Si fueran del mismo palo, lo normal sería ${forma(otra.cual, s, otra.jugada).tu}.`;
  }
  if (sinSubir(s) && s.igualar > 0 && mas.cual === "igualar" && mejorQue(estas) >= BUENA && entraIgualando(copia) >= 0.6) compara += ` Antes del flop entro igualando también con buenas, para que no se note. ${SUBE_TU}`;
  return { texto: `${mayuscula(`${cuando}${con1} ${haria}`)} ${v10(mas.veces)}${tambien.length > 0 ? `; las demás, ${juntaConO(tambien.map((f) => forma(f.cual, s).haria))}` : ""}.${compara}`, escena: { mesa: copia, cartas: estas.map((x) => "23456789TJQKA"[rango(x)] + "cdhs"[palo(x)]) } };
}

// --- Mi mano ------------------------------------------------------------------------------------------

/** De cada 1 manos de salida, a cuántas supera esta en fuerza media. */
export function mejorQue(mias) {
  const suya = fuerza(...mias, [])[0];
  let menos = 0, total = 0;
  for (let a = 1; a < 52; a++) for (let b = 0; b < a; b++) { total++; if (fuerza(a, b, [])[0] < suya) menos++; }
  return menos / total;
}
const PARA = { 1: "una pareja", 2: "dos parejas", 3: "tercia", 4: "escalera", 5: "color", 6: "full", 7: "póker", 8: "escalera de color" };

const OPINA = (p) => (p >= 0.8 ? "Sí, es muy buena" : p >= 0.6 ? "Es buena" : p >= 0.4 ? "Es regular" : "Es floja");
export function miMano({ s }, { quiereMejorar = false, opina = false } = {}) {
  if (!s.misCartas) return { texto: s.falta === "mano" ? "Todavía no tienes cartas. Tócalas y te digo qué tal son." : "Todavía no sé tus cartas. Tócalas y te digo." };
  if (s.asientos[s.yo].estado === "retirado") return { texto: "Ya te retiraste: en esta mano tus cartas no cuentan." };
  const [mias, tablero] = cartasDe(s), que = describir(mias, tablero), gana = ganaV(fuerza(...mias, tablero)[0] / 255);
  if (opina && !quiereMejorar) {
    const [p, , , , q] = fuerza(...mias, tablero);
    return { texto: `${OPINA(p / 255)}: contra una mano cualquiera ${gana}. Contra las mejores (parejas del 10 para arriba, as y rey) ${ganaV(q / 255)}.` };
  }
  if (tablero.length === 0) {
    const p = mejorQue(mias), sitio = p >= 0.95 ? "Es de las mejores manos que te pueden dar." : p < 0.1 ? "Es de las peores manos que te pueden dar." : `Es más fuerte que ${Math.round(10 * p)} de cada 10 manos.`;
    return { texto: `${que.frase} ${sitio} Contra una mano cualquiera ${gana}.` };
  }
  if (tablero.length === 5) return { texto: `${que.frase} Contra una mano cualquiera ${gana}, y ya no salen más cartas.` };
  const { total, libres, por } = mejoras(mias, tablero), para = (cat) => (cat === que.cat && cat === 4 ? "una escalera más alta" : PARA[cat]), partes = por.map(([cat, l]) => `${l.length} para ${para(cat)}`);
  const salen = total === 0 ? "Ninguna carta suelta te la mejora." : total === 1 ? `Solo te la mejora 1 de las ${libres} cartas que no has visto, para ${para(por[0][0])}. Sale en la siguiente ${cada(1 / libres)}.` : `Te la mejoran ${total} de las ${libres} cartas que no has visto${por.length === 1 ? `, para ${para(por[0][0])}` : `: ${junta(partes)}`}. En la siguiente sale una de esas ${cada(total / libres)}.`;
  return { texto: quiereMejorar ? `${salen}${total === 0 ? ` ${que.frase}` : ""}` : `${que.frase} Contra una mano cualquiera ${gana}.${total > 0 ? ` ${total === 1 ? "Hay 1 carta que te la mejora" : `Hay ${total} cartas que te la mejoran`}.` : ""}` };
}

/** «¿Y si sale un as?»: qué tendría con esa carta. */
export function siSale({ s }, { una: cual }) {
  if (!s.misCartas || s.falta === "mano") return { texto: "Todavía no tienes cartas. Tócalas y te digo." };
  if (s.asientos[s.yo].estado === "retirado") return { texto: "Ya te retiraste de esta mano." };
  const [mias, tablero] = cartasDe(s), { r = null, p = null } = cual ?? {};
  if (tablero.length === 5) return { texto: "Ya no salen más cartas: están las cinco." };
  if (r === null && p === null) return miMano({ s, di: (x) => x }, { quiereMejorar: true });
  if (tablero.length === 0) {
    if (r === null) return { texto: "Todavía no hay cartas en la mesa. Pregúntamelo cuando salgan las tres primeras." };
    const mios = mias.filter((c) => rango(c) === r).length;
    return { texto: mios === 2 ? `Tendrías por lo menos tercia de ${varias(r)}.` : mios === 1 ? `Tendrías por lo menos pareja de ${varias(r)}.` : `${mayuscula(una(r))} solo no te da pareja: tienes ${dosCartas(mias)}.` };
  }
  const posibles = [];
  for (let c = 0; c < 52; c++) if ((r === null || rango(c) === r) && (p === null || palo(c) === p) && !mias.includes(c) && !tablero.includes(c)) posibles.push(c);
  if (posibles.length === 0) return { texto: "Esa carta ya está a la vista: no puede salir otra vez." };
  const salen = new Map();
  for (const c of posibles) { const d = describir(mias, [...tablero, c]), clave = d.mia ? d.cat : -1; salen.set(clave, [...(salen.get(clave) ?? []), { c, d }]); }
  const cuenta = [...salen].sort((a, b) => b[1].length - a[1].length), decir = ([cat, l]) => (cat === -1 ? "nada más que carta alta, porque lo demás es de la mesa" : cat === 0 ? "solo carta alta" : r === null ? CATEGORIAS[cat] : l[0].d.corto);
  const nombre = r === null ? "otra de ese palo" : una(r);
  if (cuenta.length === 1) return { texto: `Si sale ${nombre}, tendrías ${decir(cuenta[0])}.` };
  return { texto: `Si sale ${nombre}, tendrías ${decir(cuenta[0])}; y con ${cuenta[1][1].length === 1 ? `el ${sola(rango(cuenta[1][1][0].c))} de ${["tréboles", "diamantes", "corazones", "picas"][palo(cuenta[1][1][0].c)]}` : `${cuenta[1][1].length} de ellas`}, ${decir(cuenta[1])}.` };
}
