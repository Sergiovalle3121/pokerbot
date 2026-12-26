// Lo que pasa en esta ronda: cuánto hay que poner para seguir, quién apostó o subió y quién sigue en la mano. Y las cartas que
// faltan para algo: «¿qué probabilidad hay de que me salga el color?».
import { fuerza, valorDe } from "../nucleo/cartas.mjs";
import { carta } from "../nucleo.mjs";
import { junta, juntaConO } from "../texto.mjs";
import { alcanzable } from "./consejo.mjs";
import { cada, ganaV, mayuscula, miles, v10 } from "./decir.mjs";
import { comoVoy } from "./gente.mjs";
import { conPalo, deColor, describir, dosCartas, escalera, palo, rango, una } from "./mano.mjs";

const vivo = (a) => a?.estado === "juega" || a?.estado === "todo dentro";
const FALTAN = { flop: "las tres cartas de la mesa", turn: "la cuarta carta de la mesa", river: "la última carta de la mesa" };

// --- Cuánto hay que poner -----------------------------------------------------------------------------

export function precio({ s, t }, { limpio = "" } = {}) {
  const menos = /\b(?:minim[oa]|menos|poquito)\b/.test(limpio) && /\b(?:sub\w+|apost\w+|apuest\w+|met\w+|pon\w+)\b/.test(limpio);
  if (menos && !(s.meToca && s.puede?.subir && s.falta === "accion")) return { texto: `Lo menos que se puede apostar es una ciega grande: ${miles(t.ciegas()[1])}. Y al subir, por lo menos lo mismo que subió el anterior.` };
  const yo = s.asientos[s.yo];
  if (s.falta === "mano") return { texto: t.acabo() ? "La partida ya acabó: no hay nada que poner." : `Ahora no hay ninguna mano en juego. Las ciegas son de ${t.ciegas().map(miles).join(" y ")}.` };
  if (yo.estado === "todo dentro") return { texto: "Nada más: ya fuiste con todo." };
  if (!vivo(yo)) return { texto: "Nada: tú ya no juegas esta mano." };
  if (s.falta === "resultado") return { texto: "Nada: la mano ya acabó, y falta decirme quién ganó." };
  if (s.falta in FALTAN) return { texto: `Por ahora nada: falta que salga${s.falta === "flop" ? "n" : ""} ${FALTAN[s.falta]}.` };
  if (menos) {
    return { texto: s.minimo >= s.maximo ? `Lo único que puedes subir es todo: ${miles(s.maximo)}.` : `Lo menos que puedes ${s.apuesta === 0 ? "apostar es" : "subir es a"} ${miles(s.minimo)}, y lo más, ${miles(s.maximo)}, que es ir con todo.` };
  }
  // «¿Cuánto es un tercio del bote?», «¿cuánto puedo ganar?», «¿cuánto puedo perder?»
  const parte = /\b(dos tercios|tres cuartos|un tercio|el tercio|tercio|un cuarto|cuarto|la mitad|mitad|medio)\b.*\b(?:bote|pozo)\b/.exec(limpio)?.[1], PARTES = { "dos tercios": 2 / 3, "tres cuartos": 3 / 4, tercio: 1 / 3, cuarto: 1 / 4, mitad: 1 / 2, medio: 1 / 2 };
  if (parte) { const p = parte.replace(/^(?:un|el|la) /, ""), n = Math.round(s.bote * PARTES[p]); return { texto: `${mayuscula({ tercio: "un tercio", cuarto: "un cuarto", mitad: "la mitad", medio: "la mitad" }[p] ?? p)} del bote ${n === 1 ? "es" : "son"} ${miles(n)}: en el bote hay ${miles(s.bote)}.` }; }
  if (/\bcuant[oa]s? (?:fichas )?(?:me )?(?:puedo|podria|voy a) (?:perder|arriesgar)\b|\bcuanto arriesgo\b/.test(limpio)) {
    const todo = (a) => a.fichas + a.enElBote, otros = Math.max(...s.asientos.filter((a) => vivo(a) && a.asiento !== s.yo).map(todo));
    return { texto: `Ya pusiste ${miles(yo.enElBote)}. Lo más que puedes perder en esta mano son ${miles(Math.min(todo(yo), otros))} fichas en total, si acaban yendo con todo.` };
  }
  if (/\bcuant[oa]s? (?:fichas )?(?:me )?(?:puedo|podria|voy a) (?:ganar|llevar\w*|sacar)\b|\bcuanto (?:me llevo|gano)\b/.test(limpio)) {
    const puedo = s.meToca ? alcanzable(s) : s.bote;
    return { texto: puedo < s.bote ? `Del bote te puedes llevar hasta ${miles(puedo)}: lo demás se lo juegan los que tienen más fichas.` : `Si ganas esta mano te llevas el bote: ahora hay ${miles(s.bote)}, y crece con lo que pongan de aquí al final.` };
  }
  const debo = Math.min(yo.fichas, Math.max(0, s.apuesta - yo.enLaRonda)), bote = `En el bote hay ${miles(s.bote)}.`, luego = s.meToca ? "" : " Eso, si nadie sube antes de que te toque.";
  if (debo === 0) return { texto: `${s.meToca ? "Nada: puedes pasar sin poner fichas." : "Hasta ahora, nada."}${luego} ${bote}` };
  return { texto: `Para seguir pones ${miles(debo)}${debo === yo.fichas ? ", que es todo lo que te queda" : yo.enLaRonda > 0 ? " más" : ""}.${luego} ${bote}` };
}

// --- Quién subió, quién sigue ---------------------------------------------------------------------------

/** Quiénes faltan por hablar en esta ronda. */
export const POR_HABLAR = /\b(?:por|de|que) hablar\b|\bvan a hablar\b|\bhablan? (?:despues|detras|atras)\b|\b(?:despues|detras|atras) de mi\b|\bfaltan? (?:por|de) jugar\b/;
function porHablar(s, nombre) {
  const faltan = s.asientos.filter((a) => a?.porHablar && a.asiento !== s.yo).map((a) => a.nombre);
  if (s.turno === null) return { texto: "En esta ronda ya hablaron todos." };
  if (s.meToca) return { texto: faltan.length > 0 ? `Después de ti ${faltan.length === 1 ? "falta" : "faltan"} ${junta(faltan)}.` : "Nadie más: eres quien cierra la ronda, si no subes." };
  return { texto: `Falta${faltan.length + (s.asientos[s.yo].porHablar ? 1 : 0) > 1 ? "n" : ""} por hablar ${junta([...faltan, ...(s.asientos[s.yo].porHablar ? ["tú"] : [])])}. Ahora le toca a ${nombre(s.turno)}.` };
}
export const TURNO = /\ba quien(?:es)? les? toca(?: hablar| jugar| ahora| ahorita| ya)?$|\bde quien es (?:el )?turno\b|\bquien (?:habla|empieza|abre|juega) primero\b|^(?:y |ahora )?quien sigue$/;
/** Si todos se retiran. */
export const NADIE = /\bnadie (?:me |le |la |lo )*(?:pag\w+|igual\w+|entr\w+|quier\w+|sig\w+|jueg\w+|ve|acept\w+)\b|\b(?:todos|los demas) (?:se (?:v\w+|retir\w+|sal\w+|tir\w+|raj\w+)|folde\w+|tiran)\b|\bse (?:van|retiran|rajan|salen|vayan|retiren) todos\b/;
export const nadiePaga = ({ s }) => ({ texto: `Si todos se retiran, te llevas lo que hay en el bote, ${miles(s.bote)}, y no enseñas tus cartas.` });

// --- Quién reparte y cuándo suben las ciegas --------------------------------------------------------------

export const QUIEN_REPARTE = /\bquien(?:es)? (?:reparte|reparten|da|es|son|pone|ponen|trae|tiene|lleva)\b.*|\ba quien le toca (?:repartir|dar)\b|\b(?:me toca|reparto|voy a) (?:repartir|dar|yo)\b/;
export function quienReparte({ s }) {
  const quien = (i) => s.asientos[i].nombre, donde = (cual) => s.asientos.findIndex((a) => a?.ciega === cual), es = (i) => (i === s.yo ? "tuya" : `de ${quien(i)}`);
  if (s.falta === "mano") return { texto: s.boton === s.yo ? "La que sigue la repartes tú." : `La que sigue la reparte ${quien(s.boton)}.` };
  return { texto: `${s.boton === s.yo ? "Repartes tú" : `Reparte ${quien(s.boton)}`}. La ciega chica es ${es(donde("pequeña"))} y la grande es ${es(donde("grande"))}. Si está mal, antes de que alguien juegue toca a quien reparte y pulsa «Le toca repartir».` };
}
export const LAS_CIEGAS = /\b(?:cuando|cuant[oa]s?|cada cuanto|cuales|a como|de que)\b.*\bciegas?\b|\bciegas?\b.*\b(?:cuant[oa]s?|cuando|a como)\b/;
export function cuandoSuben({ t, s }) {
  const { reloj } = t.v, { niveles } = t.mesa.guardar(), son = `Las ciegas son de ${t.ciegas().map(miles).join(" y ")}.`;
  if (reloj) {
    const faltan = Math.ceil(reloj.cada - (t.minuto() - reloj.desde));
    return { texto: `${son} ${faltan <= 0 ? "Ya toca subirlas: pulsa «Ciegas», arriba." : `Suben cada ${reloj.cada} minutos: ${faltan === 1 ? "falta uno" : `faltan ${faltan}`}.`}` };
  }
  if (niveles === "nunca") return { texto: `${son} En esta partida no suben.` };
  if (niveles?.manos) {
    const faltan = niveles.manos - s.manosEnElNivel - (s.falta === "mano" ? 0 : 1);
    return { texto: `${son} Suben cada ${niveles.manos} manos: ${faltan <= 0 ? "la siguiente mano ya es con más" : `${faltan === 1 ? "falta una" : `faltan ${faltan}`}`}.` };
  }
  return { texto: `${son} Las subes tú cuando toque: pulsa «Ciegas», arriba.` };
}

// --- Cuánto gana una mano, dicha por su nombre ------------------------------------------------------------

export const SEGUIDO = /\b(?:que tan seguido|cuantas veces|cada cuanto|cuanto|que tanto|que tan (?:fuertes?|buen[oa]s?))\b.*\bganan?\b/;
/** «¿Qué tan seguido ganan los ases?»: dos cartas como esas contra una mano cualquiera. */
export function cuantoGana({ cartas: [a, b], mismo }) {
  const uno = a.r + 13 * (a.p ?? 0), otro = b.r + 13 * (b.p ?? (mismo && a.r !== b.r ? a.p ?? 0 : ((a.p ?? 0) + 1) % 4)), mias = [uno, otro];
  return { texto: `Con ${dosCartas(mias, { palos: mismo !== null || a.p !== null })} ganas ${v10(fuerza(uno, otro, [])[0] / 255)} contra una mano cualquiera. Contra más gente a la vez, menos.` };
}

const EN = { preflop: "Antes del flop", flop: "En el flop", turn: "En el turn", river: "En el river" };
export function quienSubio({ s }, { persona = null, limpio = "" } = {}) {
  if (s.falta === "mano") return { texto: TURNO.test(limpio) ? "Antes del flop habla primero quien está después de la ciega grande; después del flop, el primero que siga a quien reparte." : "Ahora no hay ninguna mano en juego. Si quieres, pregúntame por la mano pasada." };
  const { historia, calle } = s, nombre = (i) => (i === s.yo ? "tú" : s.asientos[i].nombre), todo = (i) => s.asientos[i].estado === "todo dentro";
  /** Las apuestas de una ronda, dichas en orden: «Ana apostó 40», «Beto subió a 120». */
  const suben = (de) => historia.filter((h) => h.calle === de && h.tipo === "subir").map((h, k, lista) => {
    const ultima = todo(h.asiento) && !historia.some((x, j) => j > historia.indexOf(h) && x.asiento === h.asiento), tuya = h.asiento === s.yo;
    return { ...h, dice: `${nombre(h.asiento)} ${ultima ? `${tuya ? "fuiste" : "fue"} con todo: ${miles(h.a)}` : de !== "preflop" && k === 0 ? `${tuya ? "apostaste" : "apostó"} ${miles(h.a)}` : `${tuya ? "subiste" : "subió"} a ${miles(h.a)}`}` };
  });
  if (TURNO.test(limpio)) {
    if (/\bprimero\b/.test(limpio)) { const i = historia.find((h) => h.calle === calle)?.asiento ?? s.turno; if (i !== null) return { texto: `En esta ronda ${i === s.yo ? "hablas primero tú" : `habla primero ${nombre(i)}`}.${i === s.turno ? "" : s.turno === null ? "" : s.meToca ? " Ahora te toca a ti." : ` Ahora le toca a ${nombre(s.turno)}.`}` }; }
    if (s.turno === null || s.falta in FALTAN) return { texto: s.falta in FALTAN ? `Ahora a nadie: falta que salga${s.falta === "flop" ? "n" : ""} ${FALTAN[s.falta]}.` : "Ahora a nadie: la mano ya acabó, y falta decirme quién ganó." };
    return { texto: s.meToca ? "Te toca a ti." : `Le toca a ${nombre(s.turno)}.` };
  }
  if (POR_HABLAR.test(limpio)) return porHablar(s, nombre);
  const siguen = s.asientos.filter(vivo).map((a) => a.asiento);
  if (/\bquien(?:es)? (?:ya )?(?:se (?:fue|fueron|salio|salieron|retiro|retiraron|rajo|rajaron)|tiro|tiraron)\b/.test(limpio)) {
    const fuera = s.asientos.filter((a) => a?.estado === "retirado" && a.asiento !== s.yo).map((a) => a.nombre), yo = s.asientos[s.yo].estado === "retirado";
    return { texto: fuera.length === 0 ? `De los demás, nadie se ha retirado.${yo ? " Tú sí." : ""}` : `En esta mano ya se ${fuera.length === 1 && !yo ? "retiró" : "retiraron"} ${junta([...fuera, ...(yo ? ["tú"] : [])])}.` };
  }
  if (/\b(?:sigue|siguen|quedan|quedamos|queda|quedo|juegan|jugando|van en|va en|estamos|somos|contra (?:quien|cuantos|quienes))\b/.test(limpio)) {
    const otros = siguen.filter((i) => i !== s.yo).map(nombre), yo = siguen.includes(s.yo);
    return { texto: otros.length === 0 ? "Ya nadie más: los demás se retiraron." : yo ? `En esta mano sigues tú contra ${junta(otros)}.` : `En esta mano ${otros.length === 1 ? "queda" : "quedan"} ${junta(otros)}. Tú ya te retiraste.` };
  }
  if (persona !== null && persona !== s.yo) {
    const suyas = historia.filter((h) => h.asiento === persona), h = suyas.at(-1), quien = nombre(persona);
    if (!h) return { texto: vivo(s.asientos[persona]) ? `${quien} todavía no ha hecho nada en esta mano.` : `${quien} no juega esta mano.` };
    const de = suben(h.calle).findLast((x) => x.asiento === persona), hizo = h.tipo === "subir" ? de.dice.slice(quien.length + 1) : h.tipo === "igualar" ? `igualó ${miles(h.a)}` : h.tipo === "pasar" ? "pasó" : "se retiró";
    return { texto: `${quien} ${hizo}${h.calle === calle ? "" : `. Eso fue ${EN[h.calle].toLowerCase()}; en esta ronda todavía no habla`}.` };
  }
  const pagan = /\b(?:pago|pagaron|igualo|igualaron|entro|entraron|acepto|vio|vieron)\b/.test(limpio) && !/\b(?:subio|aposto)\b/.test(limpio);
  if (pagan) {
    const quienes = [...new Set(historia.filter((h) => h.calle === calle && h.tipo === "igualar").map((h) => h.asiento))];
    return { texto: quienes.length === 0 ? "En esta ronda nadie ha igualado." : quienes.length === 1 && quienes[0] === s.yo ? "En esta ronda solo igualaste tú." : `En esta ronda ${quienes.length === 1 ? "igualó" : "igualaron"} ${junta(quienes.map(nombre))}.` };
  }
  const hay = suben(calle);
  const ultimo = hay.at(-1)?.asiento ?? null, recuerda = ultimo !== null && ultimo !== s.yo ? { persona: ultimo } : {};
  if (hay.length > 0) return { recuerda, texto: `${mayuscula(junta(hay.slice(-3).map((x) => x.dice)))}.${s.meToca && s.igualar > 0 ? ` Para seguir pones ${miles(Math.min(s.igualar, s.asientos[s.yo].fichas))}.` : ""}` };
  const RONDAS = ["preflop", "flop", "turn", "river"], antes = RONDAS.slice(0, RONDAS.indexOf(calle)).reverse().map((r) => [r, suben(r)]).find(([, l]) => l.length > 0);
  const nadie = calle === "preflop" ? `Nadie ha subido: solo están las ciegas, de ${s.ciegas.map(miles).join(" y ")}.` : "En esta ronda nadie ha apostado.";
  return { texto: `${nadie}${antes ? ` ${EN[antes[0]]}, ${antes[1].at(-1).dice}.` : ""}` };
}

// --- Lo que se ve en la mesa, el lugar en que hablo y quién va ganando -------------------------------------

const QUEDAN = ["Faltan las cinco cartas de la mesa: primero salen tres.", "", "", "Faltan dos: el turn y el river.", "Falta una: el river.", "Ya salieron las cinco."], TENER = ["nada", "una pareja", "dos parejas", "una tercia", "una escalera", "un color", "un full", "un póker", "una escalera de color"];
export function tablero({ s }, { mano = null, limpio = "" } = {}) {
  if (s.falta === "mano") return { texto: "Ahora no hay ninguna mano en juego: la mesa está vacía." };
  const mesa = s.tablero.map(carta), mias = s.misCartas?.map(carta) ?? [], quedan = QUEDAN[mesa.length], letra = /\bcuant[oa]s (?:cartas de )?(p|e|c|t|d)(?:icas?|spadas?|orazon(?:es)?|rebol(?:es)?|iamantes?)\b/.exec(limpio)?.[1];
  if (letra) {
    const p = { t: 0, d: 1, c: 2, p: 3, e: 3 }[letra], que = ["tréboles", "diamantes", "corazones", "picas"][p], n = mesa.filter((c) => palo(c) === p).length, mio = mias.filter((c) => palo(c) === p).length, dice = (k) => (k === 0 ? "no hay" : `hay ${k}`);
    return { texto: `En la mesa ${dice(n)} de ${que}${mias.length ? `, y tú ${mio === 0 ? "no tienes" : `tienes ${mio}`}` : ""}.${n + mio === 4 && mio > 0 && mesa.length < 5 ? " Con otra haces color." : ""}` };
  }
  if (/\b(?:falta\w*|quedan|ultima carta|por salir)\b/.test(limpio)) return { texto: quedan };
  const mejor = /\b(?:mejor|maxima|mas alta|mas fuerte|nuts?)\b/.test(limpio);
  if ((mano !== null || mejor) && mesa.length < 3) return { texto: "Todavía no hay cartas en la mesa. Pregúntamelo cuando salgan las tres primeras." };
  if (mano !== null || mejor) {
    let arriba = -1, cual = null, n = 0, total = 0;
    for (let a = 1; a < 52; a++) for (let b = 0; b < a; b++) {
      if ([...mesa, ...mias].includes(a) || [...mesa, ...mias].includes(b)) continue;
      const v = valorDe([a, b, ...mesa]); total++; if (v >> 26 === mano) n++;
      if (v > arriba) { arriba = v; cual = [a, b]; }
    }
    if (mano !== null) return { texto: n === 0 ? `No: con lo que hay en la mesa, ahora nadie puede tener ${TENER[mano]}.` : n === total ? `Sí: ${TENER[mano]} ya está en la mesa, para todos.` : `Sí, se puede: la tiene${n === 1 ? "" : "n"} ${n === 1 ? `una sola` : `una de cada ${Math.max(2, Math.round(total / n))}`} de las manos que puede traer otro.`.replace("la tienen una", "la tiene una") };
    const suya = `La mejor que puede tener otro ahora es ${describir(cual, mesa).corto}`;
    return { texto: mias.length === 0 ? `${suya}.` : valorDe([...mias, ...mesa]) > arriba ? "La tuya: ahora nadie puede tener algo mejor." : `${suya}. Tú llevas ${describir(mias, mesa).corto}.` };
  }
  return { texto: mesa.length === 0 ? quedan : `En la mesa hay ${junta(mesa.map(conPalo))}. ${quedan}` };
}

export function posicion(con, { limpio = "" } = {}) {
  const { s } = con, fichas = /\bposicion (?:estoy|voy|ando)\b/.test(limpio) && s.falta !== "mano" ? /(igual que \S+|vas en \S+ lugar de \d|vas (?:primero|último)[^.]*)/.exec(comoVoy(con, { persona: null, limpio: "" }).texto)?.[1] : null, de2 = fichas?.startsWith("vas") ? ` En fichas ${fichas}.` : "";
  if (s.falta === "mano" || !vivo(s.asientos[s.yo])) return { texto: s.falta === "mano" ? "Te lo digo cuando empiece la mano: depende de quién reparta. El mejor lugar es el de quien reparte, porque después del flop habla al último." : "Tú ya no juegas esta mano." };
  const n = s.asientos.length, orden = [...Array(n).keys()].map((k) => (s.boton + 1 + k) % n).filter((i) => vivo(s.asientos[i])), mio = orden.indexOf(s.yo), quien = (l) => junta(l.map((i) => s.asientos[i].nombre));
  if (orden.length < 2) return { texto: "Ya nadie más juega contra ti." };
  const de = s.calle === "preflop" ? "Después del flop hablas" : "En esta mano hablas";
  return { texto: mio === orden.length - 1 ? `${de} al último de ${orden.length}: es el mejor lugar, porque ves antes qué hacen los demás.${de2}` : mio === 0 ? `${de} primero, antes que ${quien(orden.slice(1))}: es el lugar más difícil, porque no sabes qué harán.${de2}` : `${de} después de ${quien(orden.slice(0, mio))} y antes que ${quien(orden.slice(mio + 1))}.${de2}` };
}

/** «¿Voy ganando?», «¿quién tiene mejor mano?»: no se ve; lo que sí se sabe es qué tan buena es la mía. */
export function quienVaGanando(con, e) {
  const { s } = con, yo = s.asientos[s.yo];
  if (s.falta === "mano" || !s.misCartas || !vivo(yo)) return s.falta !== "mano" && !vivo(yo) ? { texto: "No lo sé: no veo las cartas de nadie. Tú ya no juegas esta mano." } : comoVoy(con, { ...e, persona: null, limpio: "" });
  const mias = s.misCartas.map(carta), mesa = s.tablero.map(carta), fichas = /\b(?:voy|estoy|vamos)\b/.test(e.limpio) ? ` ${comoVoy(con, { persona: null, limpio: "" }).texto.split(". ")[0].replace(/\.$/, "")}.` : "";
  return { texto: `Con seguridad no lo sé: no veo las cartas de los demás. Tú llevas ${describir(mias, mesa).corto}, y contra una mano cualquiera ${ganaV(fuerza(...mias, mesa)[0] / 255)}.${fichas}` };
}

/** «¿Cuál es la peor carta para mí?»: la siguiente que más me baja, contra una mano cualquiera. */
export function peorCarta({ s }) {
  if (s.falta === "mano" || !s.misCartas) return { texto: "Todavía no tienes cartas. Tócalas y te digo." };
  const mias = s.misCartas.map(carta), mesa = s.tablero.map(carta);
  if (mesa.length < 3) return { texto: "Antes del flop es pronto para decirlo: faltan las cinco de la mesa. Pregúntamelo cuando salgan las tres primeras." };
  if (mesa.length === 5) return { texto: "Ya salieron las cinco: ninguna carta te puede perjudicar." };
  const libres = [...Array(52).keys()].filter((c) => !mias.includes(c) && !mesa.includes(c)), ahora = fuerza(...mias, mesa)[0] / 255, con = new Map();
  for (const c of libres) { const l = con.get(rango(c)) ?? []; l.push(fuerza(...mias, [...mesa, c])[0] / 255); con.set(rango(c), l); }
  const [r, p] = [...con].map(([r, l]) => [r, l.reduce((a, b) => a + b, 0) / l.length]).sort((a, b) => a[1] - b[1])[0];
  return { texto: `La que menos te conviene es ${una(r)}: contra una mano cualquiera ganarías ${v10(p)}, y ahora ganas ${v10(ahora)}.` };
}

// --- Que salga algo -------------------------------------------------------------------------------------

const NOMBRE = [null, "una pareja", "dos parejas", "tercia", "escalera", "color", "full", "póker", "escalera de color"];
/** Si con esas cartas ya está hecha esa mano, y no la hacen solo las de la mesa. */
function hecha(mano, mias, mesa) {
  const tiene = (l) => (l.length < 5 && mano > 3 ? false : mano === 4 ? escalera(l) >= 0 : mano === 5 ? deColor(l) >= 0 : l.length < 5 ? pocas(mano, l) : valorDe(l) >> 26 >= mano);
  return tiene([...mias, ...mesa]) && !tiene(mesa);
}
/** Lo mismo con menos de cinco cartas: contando las repetidas. */
function pocas(mano, l) {
  const veces = new Map(); for (const c of l) veces.set(c % 13, (veces.get(c % 13) ?? 0) + 1);
  const iguales = [...veces.values()].filter((n) => n > 1).sort((a, b) => b - a);
  return mano === 1 ? iguales.length > 0 : mano === 2 ? iguales.length > 1 || iguales[0] > 2 : iguales[0] > 2;
}
/** Las cartas que dan esa mano con la siguiente, y en qué parte de los finales queda: { libres, siguiente, final }. */
export function cuantoSale(mano, mias, tablero) {
  const libres = [...Array(52).keys()].filter((c) => !mias.includes(c) && !tablero.includes(c)), siguiente = tablero.length < 3 ? null : libres.filter((c) => hecha(mano, mias, [...tablero, c])).length;
  let bien = 0, total = 0;
  if (tablero.length === 4) { bien = siguiente; total = libres.length; }
  else if (tablero.length === 3) for (let i = 1; i < libres.length; i++) for (let j = 0; j < i; j++) { total++; if (hecha(mano, mias, [...tablero, libres[i], libres[j]])) bien++; }
  else for (let e = 7; total < 20000; total++) { // antes del flop, un sorteo que siempre sale igual
    const mesa = [];
    while (mesa.length < 5) { e = (Math.imul(e, 1103515245) + 12345) >>> 0; const c = libres[(e >>> 8) % libres.length]; if (!mesa.includes(c)) mesa.push(c); }
    if (hecha(mano, mias, mesa)) bien++;
  }
  return { libres: libres.length, siguiente, final: bien / total };
}
export function queSalga({ s }, mano) {
  if (s.falta === "mano" || !s.misCartas) return { texto: "Todavía no tienes cartas. Tócalas y te digo." };
  if (s.asientos[s.yo].estado === "retirado") return { texto: "Ya te retiraste de esta mano." };
  const mias = s.misCartas.map(carta), tablero = s.tablero.map(carta), que = NOMBRE[mano], veces = (p) => (p < 0.005 ? "casi nunca" : p < 0.03 ? "muy pocas veces" : cada(p));
  if (hecha(mano, mias, tablero)) return { texto: `Ya la tienes hecha: ${que}${mano < 4 ? ", o algo mejor" : ""}.` };
  if (tablero.length === 5) return { texto: `Ya no salen más cartas, y no te salió ${que}.` };
  const { libres, siguiente, final } = cuantoSale(mano, mias, tablero);
  if (tablero.length === 0) return { texto: `Con las cinco cartas que faltan te queda ${que}${mano < 4 ? " o algo mejor" : ""} ${veces(final)}.` };
  if (final === 0) return { texto: `Ya no: con ${tablero.length === 4 ? "la carta que falta" : "las dos que faltan"} no te alcanza para ${que}.` };
  const algo = mano < 4 || mano === 6 ? " o algo mejor" : "";
  if (siguiente === 0) return { texto: `Con la siguiente todavía no: harían falta las dos cartas que faltan. De aquí al final te queda ${que}${algo} ${veces(final)}.` };
  const buenas = [...Array(52).keys()].filter((c) => !mias.includes(c) && !tablero.includes(c) && hecha(mano, mias, [...tablero, c])), numeros = [...new Set(buenas.map(rango))], palos = [...new Set(buenas.map(palo))];
  const cuales = mano === 5 && palos.length === 1 ? `otra de ${["tréboles", "diamantes", "corazones", "picas"][palos[0]]}` : numeros.length <= 3 ? juntaConO(numeros.map(una)) : "";
  const uno = `Para ${que}${algo} te sirve${siguiente === 1 || cuales ? "" : "n"} ${cuales ? `${cuales}: ` : ""}${siguiente} de las ${libres} cartas que no has visto. En la siguiente sale una ${veces(siguiente / libres)}`;
  return { texto: `${uno}${tablero.length === 3 ? `, y de aquí al final te queda ${veces(final)}` : ""}.` };
}
