// Para otros programas: una línea de JSON entra y otra sale, en el mismo orden. Está explicado en diseno.md, sección 10.
import { createInterface } from "node:readline";
import { nivelesDe } from "./cuentas.mjs";
import { Disco } from "./disco.mjs";
import { leerOrden, limpiar, pegaDeLosNombres } from "./lengua.mjs";
import { ErrorDeMesa, cargarBot, nuevaMesa } from "./nucleo.mjs";
import { Partida, reloj } from "./partida.mjs";
import { avisoDe, avisosDeMesa } from "./respuesta.mjs";
import { Ventana } from "./ventana.mjs";

const VERSION = 1, POCO = 0.005;
const mal = (codigo, texto, datos = {}) => { throw new ErrorDeMesa(codigo, texto, datos); };
const redondo = (n) => Math.round(n * 1e4) / 1e4;

/** El consejo, con números. `a` es lo que habrá delante de mí en esta ronda: la jugada vale tal cual como un paso. */
function consejoDe(mesa) {
  const c = mesa.consejo(), s = mesa.situacion(), delante = s.asientos[s.yo].enLaRonda, aviso = avisoDe(s, c.elegida, c.porque);
  const jugada = ({ tipo, pone, probabilidad, todoDentro }) => ({ tipo, a: delante + pone, pone, frecuencia: redondo(probabilidad), ...(todoDentro ? { todoDentro } : {}) });
  return {
    jugada: jugada(c.elegida), otras: c.jugadas.filter((j) => j !== c.elegida && j.probabilidad >= POCO).map(jugada), porque: c.porque, bote: c.bote, igualar: c.igualar, ganaria: redondo(c.fuerza.final),
    avisos: [...(aviso ? [aviso] : []), ...avisosDeMesa(s)].map(({ codigo, texto }) => ({ codigo, texto })),
  };
}

/** Si no me toca, qué falta de verdad: el núcleo solo, cuando falta el flop, contesta «le toca a Ana». */
function queMeToque(mesa) {
  const { falta, meToca, turno, yo, asientos } = mesa.situacion();
  if (falta === "accion" && meToca) return;
  if (falta === "mis cartas") mal("no_me_toca", "Faltan mis dos cartas.", { falta });
  if (asientos[yo].estado !== "juega" || !["accion", "flop", "turn", "river"].includes(falta)) mal("no_me_toca", "En esta mano ya no tengo nada que decidir.", { falta });
  if (falta !== "accion") mal("no_me_toca", `Faltan las cartas de la mesa: ${falta}.`, { falta });
  mal("no_me_toca", `Antes de mí falta lo que hizo ${asientos[turno].nombre}.`, { falta, quien: asientos[turno].nombre });
}

function darPaso(mesa, paso) {
  if (paso?.cartas) return mesa.cartas({ mesa: paso.cartas });
  if (paso?.pasanHasta !== undefined) return mesa.pasanHasta(paso.pasanHasta);
  const { quien = null, permitir = false, ...jugada } = paso ?? {};
  return mesa.accion(quien, jugada, { permitir });
}

function leerSuben(suben) {
  if (suben === undefined || suben === null) return {};
  const { minutos, manos, nunca } = suben;
  if (nunca === true) return { nunca };
  if (Number.isInteger(manos) && manos > 0) return { manos };
  if (minutos > 0) return { minutos };
  return mal("suben", "«suben» es {\"minutos\": 15}, {\"manos\": 12} o {\"nunca\": true}.");
}
/** Lo que el núcleo da por hecho que ya viene bien. Si es null, como si no estuviera. */
const FORMA = {
  cartas: [Array.isArray, "«cartas» es una lista con las dos mías: [\"Ah\", \"Jh\"]."],
  pasos: [(x) => Array.isArray(x) && x.every((p) => p !== null && typeof p === "object" && (p.cartas === undefined || Array.isArray(p.cartas))), "«pasos» es una lista de jugadas y de cartas de la mesa: [{\"tipo\": \"igualar\"}, {\"cartas\": [\"Js\", \"7d\", \"2c\"]}]."],
  semilla: [Number.isSafeInteger, "«semilla» es un número entero."],
  conocidos: [(x) => typeof x === "object" && !Array.isArray(x), "«conocidos» es lo que devuelve «situacion»."],
};
function conForma(peticion) {
  const lo = { ...peticion };
  for (const [que, [vale, texto]] of Object.entries(FORMA)) {
    if (lo[que] === null || lo[que] === undefined) delete lo[que];
    else if (!vale(lo[que])) mal(que, texto);
  }
  return lo;
}
function quienes({ jugadores, yo, boton }) {
  if (!Array.isArray(jugadores)) mal("jugadores", "Faltan los jugadores de la mesa.");
  if (!jugadores.some((j) => j?.nombre === yo)) mal("asiento", "En «jugadores» falta el que se llama como «yo».");
  if (boton === undefined || boton === null) mal("boton", "Falta quién reparte: «boton».");
}

/** Todo lo que se le puede pedir. Cada cosa recibe la petición y devuelve lo que va en la respuesta. */
export class Json {
  constructor({ bot = cargarBot(), disco = null, ahora = Date.now } = {}) { Object.assign(this, { bot, disco, ahora, partida: null }); }

  static HAZ = ["hola", "decidir", "nueva", "linea", "situacion", "seguir"];
  hola() { return { version: VERSION, bot: this.bot.nombre, jugadores: [2, 6], haz: Json.HAZ }; }

  decidir({ cartas, pasos = [], suben, niveles, premios = [65, 35], ...lo }) {
    quienes(lo);
    const mesa = nuevaMesa({ bot: this.bot, ...lo, premios, ...(premios === null && niveles === undefined ? {} : { niveles: niveles ?? nivelesDe(leerSuben(suben)) }) });
    mesa.empezarMano(cartas ? { cartas } : {});
    for (const paso of pasos) darPaso(mesa, paso);
    queMeToque(mesa);
    return { consejo: consejoDe(mesa) };
  }

  nueva({ jugadores, yo, boton, ciegas = null, ante, premios = [65, 35], suben, semilla, guardar = false }) {
    quienes({ jugadores, yo, boton });
    if (jugadores.length > 6) mal("jugadores", "Este bot solo sabe jugar con 6 personas como mucho.");
    // Yo, el primero; los demás, detrás en el orden de la mesa.
    const mio = jugadores.findIndex((j) => j?.nombre === yo), orden = [...jugadores.slice(mio), ...jugadores.slice(0, mio)].filter(Boolean), nombres = orden.slice(1).map((j) => String(j.nombre ?? ""));
    const pega = pegaDeLosNombres(nombres);
    if (pega) mal("nombre", pega);
    if (boton !== yo && !nombres.includes(boton)) mal("boton", `En la mesa no hay nadie que se llame «${boton}».`);
    for (const { nombre, fichas } of orden) if (!(Number.isInteger(fichas) && fichas > 0)) mal("cantidad", `Las fichas de ${nombre} tienen que ser un número entero.`);
    const ventana = new Ventana({ bot: this.bot, nombres, fichas: orden.map((j) => j.fichas), ciegas, ante, premios, suben: leerSuben(suben), reparte: boton === yo ? null : boton, semilla, minuto: reloj(this.ahora) });
    this.partida = guardar ? Partida.nueva(ventana, this.elDisco()) : new Partida(ventana);
    return this.alEmpezar([...avisosDeMesa(ventana.s).map((a) => a.texto), ...(this.partida.guardada ? [] : ["Ojo: no puedo guardar. Si cierras, se pierde la partida."]), ...ventana.cabecera()]);
  }

  seguir() {
    const hay = Partida.ultima({ bot: this.bot, disco: this.elDisco(), ahora: this.ahora });
    if (!hay || hay.partida.acabada) mal("sin_partida", "No hay ninguna partida a medias.");
    this.partida = hay.partida;
    return this.alEmpezar(hay.partida.ventana.ponerAlDia());
  }

  linea({ texto }) {
    const { ventana } = this.miPartida();
    if (typeof texto !== "string") mal("linea", "Falta «texto». Para decir «hice lo que me dijiste», manda el texto vacío.");
    const [orden, resto] = leerOrden(limpiar(texto).trim()) ?? [];
    if (orden === "nueva") mal("linea", "Para otra partida se manda «nueva», no una línea.");
    if (orden === "fin" && !resto && !ventana.fuera) mal("linea", "Aquí no hace falta «fin»: basta con dejar de mandar líneas.");
    const dice = this.partida.entrada(texto), queja = /^No apunté nada\. (.*)$/s.exec(dice[0] ?? "");
    return queja ? { bien: false, error: { codigo: "linea", texto: queja[1] }, ...this.loQueFalta() } : { dice, ...this.loQueFalta() };
  }

  situacion() {
    const { mesa } = this.miPartida().ventana;
    return { situacion: mesa.situacion(), conocidos: mesa.costumbres() };
  }

  // --- Por dentro ---
  elDisco() { return (this.disco ??= new Disco({ ahora: this.ahora })); }
  miPartida() { return this.partida ?? mal("sin_partida", "Primero hay que empezar una partida: nueva."); }
  loQueFalta() {
    const { ventana } = this.partida, { falta, meToca } = ventana.s;
    return { espera: ventana.indicador().replace(/> $/, ""), ...(falta === "accion" && meToca && !ventana.v.pregunta ? { consejo: consejoDe(ventana.mesa) } : {}) };
  }
  alEmpezar(dice) {
    const { ventana } = this.partida;
    return { dice, nombresCortos: Object.fromEntries(ventana.gente().filter((p) => p.clave !== "yo").map((p) => [p.nombre, p.clave])), ...this.loQueFalta() };
  }

  /** Una petición, como texto. Devuelve la respuesta, también como texto. Un error no cambia nada. */
  responder(linea) {
    let id = null;
    try {
      const peticion = JSON.parse(linea);
      if (peticion === null || typeof peticion !== "object" || Array.isArray(peticion)) mal("json", "Cada línea tiene que ser un objeto JSON.");
      const { haz, id: suyo = null, ...lo } = peticion;
      id = suyo;
      if (!Json.HAZ.includes(haz)) mal("haz", `No sé hacer «${haz}».`);
      return JSON.stringify({ id, bien: true, ...this[haz](conForma(lo)) });
    } catch (error) {
      if (error instanceof ErrorDeMesa) return JSON.stringify({ id, bien: false, error: { codigo: error.codigo, texto: error.message, ...(Object.keys(error.datos ?? {}).length > 0 ? { datos: error.datos } : {}) } });
      if (error instanceof SyntaxError) return JSON.stringify({ id, bien: false, error: { codigo: "json", texto: "Esa línea no es JSON." } });
      console.error(error.causa ?? error);
      return JSON.stringify({ id, bien: false, error: { codigo: "interno", texto: "Algo falló por dentro y no apunté nada." } });
    }
  }
}

/** Carga el bot y devuelve cómo empezar. */
export function preparar() {
  const json = new Json();
  return async () => {
    for await (const linea of createInterface({ input: process.stdin, terminal: false })) {
      const limpia = linea.replace(/^\ufeff/, "").trim();
      if (limpia) process.stdout.write(`${json.responder(limpia)}\n`);
    }
  };
}
