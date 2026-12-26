// Lo que se ve en la ventana: la mesa dibujada y la única pregunta de cada momento, con sus botones. La página solo pinta
// lo que sale de aquí; no sabe ninguna regla. Las cuentas y el consejo son los del núcleo.
import { nivelDespues } from "./cuentas.mjs";
import { avisoDe, avisosDeMesa, lineasDelConsejo, porQue } from "./respuesta.mjs";
import { cuantos, junta, mayuscula, miles } from "./texto.mjs";

const vivo = (a) => a?.estado === "juega" || a?.estado === "todo dentro";
const SALEN = { flop: ["¿Qué tres cartas salieron?", 3], turn: ["¿Qué carta salió?", 1], river: ["¿Qué última carta salió?", 1] };

/** Las cartas de la mesa solo hacen falta si todavía tengo algo que decidir. */
export const necesitaMesa = (s) => s.falta in SALEN && s.asientos[s.yo].estado === "juega";

/** Qué hay que preguntar ahora: `tipo` y lo justo para comprobar la respuesta. */
export function quePregunta({ partida: { ventana: t }, apuntando }) {
  const s = t.s;
  if (t.v.pregunta) return { tipo: "tenia" };
  if (t.acabo()) return { tipo: "fin" };
  if (s.falta === "mano" || s.falta === "mis cartas" || (s.calle === "preflop" && !s.misCartas && t.sigo())) return { tipo: "cartas", cuales: "mias" };
  if (s.falta === "resultado") {
    const { quienes } = t.porPagar()[0];
    return { tipo: "ganador", opciones: quienes, noVi: !quienes.includes(s.yo) && !t.v.ganan };
  }
  if (!t.sigo() && !apuntando) return { tipo: "ganador", opciones: s.asientos.filter(vivo).map((a) => a.asiento), noVi: true };
  if (necesitaMesa(s)) return { tipo: "cartas", cuales: "mesa" };
  return { tipo: s.meToca ? "consejo" : "accion" };
}

// --- Los botones de una jugada ------------------------------------------------------------------------

/** Tres o cuatro cantidades corrientes, redondeadas a las fichas de esta mesa. */
function corrientes(t, s) {
  const { apuesta, bote, igualar, minimo, maximo, ciegas: [, grande], calle, historia } = s, alIgualar = bote + igualar;
  const deSalida = calle === "preflop" && !historia.some((h) => h.tipo === "subir");
  const ideas = deSalida ? [2, 2.5, 3, 4, 5].map((n) => n * grande)
    : apuesta === 0 ? [1 / 3, 1 / 2, 3 / 4, 1].map((n) => n * alIgualar)
      : [minimo, 2.5 * apuesta, 3 * apuesta, apuesta + alIgualar];
  const salen = [...new Set(ideas.map((n) => Math.max(minimo, t.redondo(n))))].filter((n) => n < maximo).sort((a, b) => a - b);
  return (salen.length > 0 ? salen : minimo < maximo ? [minimo] : []).slice(0, 4);
}

function jugadas(t, s, mio) {
  const { igualar, apuesta, maximo, puede, turno, asientos } = s, conTodo = igualar > 0 && igualar === asientos[turno].fichas, botones = [];
  if (puede.retirarse) botones.push({ texto: mio ? "Me retiré" : "Se retira", tipo: "retirarse" });
  if (puede.pasar) botones.push({ texto: mio ? "Pasé" : "Pasa", tipo: "pasar" });
  else botones.push({ texto: `${mio ? "Igualé" : "Iguala"} ${conTodo ? `con todo: ${miles(maximo)}` : miles(apuesta)}`, tipo: "igualar" });
  return {
    botones,
    subir: puede.subir ? {
      titulo: apuesta === 0 ? (mio ? "Aposté…" : "Apuesta…") : (mio ? "Subí a…" : "Sube a…"), boton: apuesta === 0 ? "Apostar" : "Subir", cantidades: corrientes(t, s),
      todo: { texto: `${mio ? "Fui con todo" : "Va con todo"}: ${miles(maximo)}`, a: maximo },
    } : null,
  };
}

// --- El consejo ---------------------------------------------------------------------------------------

const calma = (texto) => mayuscula(texto.replace(/^(?:Ojo|CUIDADO): /, ""));

function consejoDe(t, s) {
  const c = t.mesa.consejo(), { tipo, cantidad, pone, todoDentro } = c.elegida, [, veces] = lineasDelConsejo(c, s), mas = s.asientos[s.yo].enLaRonda > 0 ? " más" : "";
  const [titular, pon] = {
    retirarse: () => ["RETÍRATE", "No pongas nada: deja tus cartas."], pasar: () => ["PASA", "No tienes que poner nada."],
    igualar: () => [todoDentro ? "IGUALA CON TODO" : "IGUALA", `Pon ${cuantos(pone, "ficha", "fichas")}${mas}.`], apostar: () => [`APUESTA ${miles(cantidad)}`, `Pon ${cuantos(pone, "ficha", "fichas")}.`],
    subir: () => [`SUBE A ${miles(cantidad)}`, `Pon ${cuantos(pone, "ficha", "fichas")}${mas}.`], todo: () => ["VE CON TODO", `Pon todas tus fichas: ${miles(pone)}.`],
  }[tipo]();
  const aviso = c.porque === "ausentes" ? null : avisoDe(s, c.elegida);
  return {
    titular, pon, veces: veces.trim(), porque: porQue(c, s), avisos: [...(aviso ? [aviso] : []), ...avisosDeMesa(s)].map((a) => calma(a.texto)),
    jugada: { tipo, pone, a: s.asientos[s.yo].enLaRonda + pone, frecuencia: c.elegida.probabilidad },
  };
}

// --- La pregunta --------------------------------------------------------------------------------------

function preguntaDe(juego, s) {
  const { ventana: t } = juego, que = quePregunta(juego), { yo, asientos, turno } = s, dicho = (i) => (i === yo ? "Tú" : asientos[i].nombre);
  switch (que.tipo) {
    case "tenia": {
      const { a } = t.v.pregunta, { nombre } = asientos[turno];
      return { ...que, titulo: `¿${nombre} fue con todo?`, detalle: `Puso ${miles(a)}, y yo creía que tenía ${miles(s.maximo)}.` };
    }
    case "fin": {
      const cual = t.acabo(), { torneo } = s;
      if (cual === "solo") return { ...que, titulo: torneo ? "¡Ganaste tú!" : "Los demás se quedaron sin fichas", detalle: torneo ? "Te quedaste con todas las fichas." : "Si alguien recompra, toca su sitio en la mesa.", recompra: false };
      const lugar = t.v.lugar ?? asientos.filter((x) => x?.fichas > 0).length + 1;
      return { ...que, titulo: "Te quedaste sin fichas", detalle: torneo ? `Acabaste en el lugar ${lugar}.` : "Si vuelves a comprar, apúntalo aquí.", recompra: true };
    }
    case "cartas": {
      if (que.cuales === "mias") return { ...que, titulo: "¿Qué cartas tienes?", detalle: "Toca tus dos cartas.", cuantas: 2, usadas: s.tablero };
      const [titulo, cuantas] = SALEN[s.falta];
      return { ...que, titulo, detalle: cuantas === 3 ? "Toca las tres cartas de la mesa." : "Toca la carta nueva de la mesa.", cuantas, usadas: [...(s.misCartas ?? []), ...s.tablero] };
    }
    case "accion": {
      const { igualar } = s, seguidos = [];
      // Los que hablan antes que yo en esta ronda; si ya no me toca, todos los que falten.
      for (let k = 0; k < 6; k++) {
        const i = (turno + k) % 6;
        if (i === yo && asientos[i].porHablar) break;
        if (asientos[i]?.porHablar) seguidos.push(i);
      }
      const hastaMi = asientos[yo].porHablar, hacen = igualar > 0 ? "Se retiran" : "Pasan";
      return {
        ...que, asiento: turno, titulo: `¿Qué hizo ${asientos[turno].nombre}?`, detalle: igualar > 0 ? `Para seguir tiene que poner ${miles(igualar)}.` : "Puede pasar sin poner nada.",
        ...jugadas(t, s, false), todos: seguidos.length > 1 ? { texto: hastaMi ? `${hacen} todos hasta mí` : `${hacen} los ${seguidos.length} que faltan`, detalle: junta(seguidos.map(dicho)) } : null,
        noVi: Boolean(s.puede.subir), yaGanador: !t.sigo(),
      };
    }
    case "consejo": return { ...que, titulo: "Te toca. Haz esto:", ...consejoDe(t, s), otra: jugadas(t, s, true) };
    default: {
      const faltan = s.falta === "resultado" ? t.porPagar() : [], varios = s.botes.filter((b) => b.quienes.length > 1).length > 1;
      const fuera = !t.sigo() && s.falta !== "resultado";
      return {
        ...que, opciones: que.opciones.map((i) => ({ asiento: i, nombre: dicho(i) })),
        titulo: faltan.length > 0 && varios ? (t.v.ganan ? `¿Y quién ganó el otro bote, de ${miles(faltan[0].cantidad)}?` : `¿Quién ganó el bote principal, de ${miles(faltan[0].cantidad)}?`) : "¿Quién ganó?",
        detalle: fuera ? "Tú ya no juegas esta mano. Cuando acabe, toca a quien ganó." : varios ? "Hay más de un bote, porque alguien fue con todo." : `Se juegan ${miles(s.bote)} fichas.`,
        apuntar: fuera,
      };
    }
  }
}

// --- La mesa ------------------------------------------------------------------------------------------

function loUltimo(s, a) {
  const { historia, calle } = s, suya = historia.filter((h) => h.asiento === a.asiento).at(-1);
  if (a.estado === "retirado") return "Se retiró";
  if (a.estado === "todo dentro") return "Con todo";
  if (a.estado === "sin fichas") return "Sin fichas";
  if (a.estado === "no juega") return "No juega esta mano";
  if (suya?.calle === calle) {
    if (suya.tipo === "pasar") return "Pasa";
    if (suya.tipo === "igualar") return `Iguala ${miles(suya.a)}`;
    return `${historia.some((h) => h !== suya && h.calle === calle && h.tipo === "subir" && historia.indexOf(h) < historia.indexOf(suya)) || calle === "preflop" ? "Sube a" : "Apuesta"} ${miles(suya.a)}`;
  }
  if (calle === "preflop" && a.ciega) return a.ciega === "pequeña" ? "Ciega chica" : "Ciega grande";
  return "";
}

function mesaDe(t, pregunta) {
  const deVerdad = t.s, [empieza, viene] = (deVerdad.falta === "mano" ? t.laQueViene() : null) ?? [], s = viene ?? deVerdad, { torneo, yo } = deVerdad;
  const brillan = pregunta.tipo === "ganador" ? pregunta.opciones.map((o) => o.asiento) : pregunta.tipo === "accion" || pregunta.tipo === "tenia" ? [s.turno] : pregunta.tipo === "consejo" || pregunta.cuales === "mias" ? [yo] : [];
  const sinJugadas = !t.hayJugadas(), entreManos = deVerdad.falta === "mano", juegan = deVerdad.asientos.filter((a) => a && (a.fichas > 0 || a.enElBote > 0));
  return {
    numero: s.numero, ciegas: s.ciegas, ante: s.ante, bote: s.bote, torneo, misCartas: deVerdad.misCartas, tablero: deVerdad.tablero,
    asientos: t.enOrden().map((i) => {
      const a = s.asientos[i], ausente = t.ausente(i), jugando = vivo(a);
      return {
        asiento: i, yo: i === yo, nombre: i === yo ? "Tú" : a.nombre, fichas: a.fichas, aOjo: t.v.aprox.includes(a.nombre), delante: a.enLaRonda ?? 0, estado: a.estado, reparte: i === s.boton,
        brilla: brillan.includes(i), dice: ausente && a.estado !== "todo dentro" ? "No está" : loUltimo(s, a), ausente, cartas: jugando && i !== yo,
        puede: {
          reparte: sinJugadas && i !== s.boton && t.puedeJugar(i), irse: entreManos && i !== yo, recompra: !jugando || entreManos,
          fichas: entreManos || a.estado !== "todo dentro", hasta: pregunta.tipo === "accion" && i !== s.turno && Boolean(a.porHablar) && i !== yo && llega(s, i),
        },
      };
    }),
    caben: juegan.length < 6, entreManos, sube: Boolean(empieza?.subieron && !t.v.proximas),
  };
}
/** ¿Está ese antes que yo, empezando por aquel a quien le toca? */
function llega(s, i) {
  for (let k = 1; k < 6; k++) {
    const j = (s.turno + k) % 6;
    if (j === i) return true;
    if (j === s.yo && s.asientos[j].porHablar) return false;
  }
  return false;
}

const PREMIO = (s, g) => (!s.torneo ? "sin" : g.premios.length === 1 ? "uno" : g.premios.length === 3 ? "tres" : "dos");
function acuerdos(t, s) {
  const g = t.mesa.guardar(), { v } = t, [chica, grande] = t.ciegas();
  return {
    chica, grande, ante: v.ante ?? s.ante, siguiente: nivelDespues(grande), premios: PREMIO(s, g),
    suben: v.reloj ? { modo: "minutos", cada: v.reloj.cada } : g.niveles === "nunca" ? { modo: "nunca" } : g.niveles?.manos ? { modo: "manos", cada: g.niveles.manos } : { modo: "aviso" },
    toca: Boolean(v.reloj && t.minuto() - v.reloj.desde >= v.reloj.cada),
  };
}

/** Todo lo que pinta la página. */
export function mirar(juego) {
  const { n, partida, oferta, aviso, disco } = juego, comun = { n, aviso: aviso ?? (disco.carpeta ? null : "No puedo guardar en esta computadora. Si cierras, se pierde la partida.") };
  if (!partida) {
    if (oferta && !juego.eligiendo) {
      const { s } = oferta.partida.ventana, gente = s.asientos.filter((a) => a && a.asiento !== s.yo && (a.fichas > 0 || a.enElBote > 0));
      return { ...comun, pantalla: "oferta", oferta: { fecha: oferta.fecha, mano: s.falta === "mano" ? s.numero + 1 : s.numero, gente: junta(gente.map((a) => a.nombre)) } };
    }
    return { ...comun, pantalla: "empezar", hayOtra: Boolean(oferta) };
  }
  const { ventana: t } = partida, s = t.s, pregunta = preguntaDe(juego, s), ultima = t.fotos.at(-1);
  return {
    ...comun, aviso: aviso ?? (partida.guardada ? null : "No puedo guardar en esta computadora. Si cierras, se pierde la partida."), pantalla: "jugar", mesa: mesaDe(t, pregunta), pregunta, acuerdos: acuerdos(t, s),
    nota: juego.nota, deshacer: ultima ? ultima.linea.replace(/^· /, "") || "Enter" : null,
  };
}
