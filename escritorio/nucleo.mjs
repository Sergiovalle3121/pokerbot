// El núcleo del motor: se le cuenta lo que pasa en una mesa y dice qué jugaría el bot.
//
//   const mesa = nuevaMesa({ jugadores: [{ nombre: "Yo", fichas: 1500 }, ...], yo: 0, ciegas: [10, 20], premios: [390, 210] });
//   mesa.empezarMano({ boton: 2 });
//   mesa.cartas(["As", "Kd"]);                    // las mías; después, las de la mesa según salen
//   mesa.accion("Ana", { tipo: "subir", a: 60 });
//   mesa.consejo().elegida.texto;                 // "Subir a 180"
//   mesa.terminarMano({ ganadores: ["Ana"] });
//   mesa.deshacer();
//
// Los asientos van del 0 al 5 en el sentido en que se juega. No lee nada de fuera: solo sabe lo que se le
// dice. Todo lo que no se puede hacer es un ErrorDeMesa, y entonces la mesa se queda como estaba.
import { randomBytes } from "node:crypto";
import { comoSinAnte, delBoteDeVerdad, sinAnte } from "./nucleo/ante.mjs";
import { carta, cartaEnEspanol, codigo, dibujo, fuerza, nombreDeCarta, valorDe } from "./nucleo/cartas.mjs";
import { ErrorDeMesa } from "./nucleo/error.mjs";
import { BOTES, HONDO, PARECEN, comoLaConoce, deVerdad } from "./nucleo/hondo.mjs";
import { mesaLlena } from "./nucleo/llena.mjs";
import {
  ASIENTOS, CALLES, FUERA, IGUALAR, JUEGA, RETIRARSE, TODO, TODO_DENTRO,
  actuar, bote, botes, leFalta, maximo, minimo, opciones, pagar, paraIgualar, repartir, siguiente, sigueVivo,
} from "./nucleo/mano.mjs";
import { desconocido, recordar } from "./nucleo/memoria.mjs";
import { cargarBot } from "./nucleo/modelo.mjs";
import { DONDE, mirar } from "./nucleo/vista.mjs";

export { ErrorDeMesa, carta, cartaEnEspanol, cargarBot, codigo, dibujo, nombreDeCarta };

const VERSION = 1;
/** Las ciegas del torneo en que aprendió el bot; después de la última, se doblan. */
export const NIVELES_DEL_BOT = {
  manos: 12,
  lista: [[10, 20], [15, 30], [25, 50], [40, 80], [60, 120], [100, 200], [150, 300], [250, 500], [400, 800], [600, 1200], [1000, 2000], [1500, 3000], [2500, 5000], [4000, 8000]],
};
const MAS_DE_AUSENTE = 12; // manos seguidas sin jugar para dar a alguien por ausente
const RECUERDA = 1000; // cuántos pasos se pueden deshacer
const todos = Array.from({ length: ASIENTOS }, (_, i) => i);
const no = (codigo_, texto, datos) => { throw new ErrorDeMesa(codigo_, texto, datos); };
const bonito = (n) => n.toLocaleString("es-MX", { maximumFractionDigits: 2 });
const igual = (a, b) => a.normalize("NFD").replace(/\p{M}/gu, "").trim().toLowerCase() === b.normalize("NFD").replace(/\p{M}/gu, "").trim().toLowerCase();

/**
 * Una mesa nueva. Obligatorio: `jugadores` (de 2 a 6; `null` es un asiento vacío) y `ciegas` (o `niveles`).
 * Lo demás está explicado en contrato.md.
 */
export function nuevaMesa({
  bot = cargarBot(), jugadores, yo = 0, ciegas, ante = 0, premios = null, niveles = premios ? null : "nunca", manosEnElNivel = 0,
  boton = null, ficha = 0, centavos = false, reglas = "mesa", conocidos = {}, semilla = BigInt(`0x${randomBytes(8).toString("hex")}`),
} = {}) {
  if (!Array.isArray(jugadores)) no("jugadores", "Faltan los jugadores de la mesa.");
  if (jugadores.length > ASIENTOS) no("jugadores", `Este bot solo sabe jugar con ${ASIENTOS} personas como mucho, y hay ${jugadores.length}.`);
  if (!["mesa", "oficial"].includes(reglas)) no("reglas", "Las reglas son «mesa» u «oficial».");
  if (niveles === "bot") niveles = NIVELES_DEL_BOT;
  ciegas ??= niveles?.lista?.[0] ?? no("ciegas", "Faltan las ciegas.");
  const cantidades = [ciegas, ante, ficha, jugadores.map((j) => j?.fichas ?? 0), niveles?.lista ?? []].flat(2);
  const e = {
    version: VERSION, oficial: reglas === "oficial", escala: centavos || cantidades.some((n) => !Number.isInteger(n)) ? 100 : 1,
    yo: null, personas: todos.map(() => null), conocidos: structuredClone(conocidos), azar: String(BigInt.asUintN(64, BigInt(semilla))),
    torneo: false, premios: null, niveles: null, nivel: -1, enNivel: 0, ficha: 0, ciegas: null, ante: 0,
    numero: 0, primerBoton: null, boton: null, grande: null, repartidos: 0, sinAcabar: 0, mano: null,
  };
  e.ciegas = leerCiegas(e, ciegas);
  e.ante = aDentro(e, ante, "El ante");
  acordar(e, { premios, niveles, manosEnElNivel, ficha });
  jugadores.forEach((j, i) => { if (j) sentarse(e, i, j); });
  if (e.personas.filter(Boolean).length < 2) no("jugadores", "Hacen falta por lo menos dos jugadores.");
  if (yo !== null) e.yo = asientoDe(e, yo);
  if (boton !== null) e.primerBoton = asientoDe(e, boton);
  return new Mesa(e, bot);
}

/** Vuelve a abrir una mesa guardada con `mesa.guardar()`. */
export function abrirMesa(guardada, { bot = cargarBot() } = {}) {
  if (guardada?.version !== VERSION) no("guardada", "Esa partida se guardó con otra versión del programa.");
  return new Mesa(structuredClone(guardada), bot);
}

// --- Lo que se le dice a la mesa ------------------------------------------------------------------

/** Un número de fichas, comprobado. Por dentro todo son números enteros: con decimales, centésimas. */
function aDentro(e, n, que) {
  if (typeof n !== "number" || !Number.isFinite(n) || n < 0) no("cantidad", `${que}: hace falta un número de fichas.`);
  const dentro = Math.round(n * e.escala);
  if (Math.abs(dentro - n * e.escala) > 1e-6) no("cantidad", `${que}: en esta mesa ${e.escala === 1 ? "las fichas no tienen decimales" : "hay dos decimales como mucho"}, y has puesto ${n}.`);
  return dentro;
}

function leerCiegas(e, par) {
  if (!Array.isArray(par) || par.length !== 2) no("ciegas", "Las ciegas son dos números: la pequeña y la grande.");
  const [sb, bb] = [aDentro(e, par[0], "La ciega pequeña"), aDentro(e, par[1], "La ciega grande")];
  if (bb <= 0 || sb > bb) no("ciegas", "La ciega grande tiene que ser mayor que cero y no menor que la pequeña.");
  return [sb, bb];
}

/** Lo que se acuerda antes de jugar y a veces cambia después: los premios, los niveles y la ficha más pequeña. */
function acordar(e, { premios, niveles, manosEnElNivel, ficha }) {
  if (premios !== undefined) Object.assign(e, { torneo: premios !== null, premios: leerPremios(premios) });
  if (niveles === "bot") niveles = NIVELES_DEL_BOT;
  if (niveles === null || niveles === "nunca") e.niveles = niveles;
  else if (niveles !== undefined) {
    if (!(niveles.manos > 0 && niveles.lista?.length > 0)) no("niveles", "De los niveles de ciegas hace falta cada cuántas manos suben y la lista.");
    e.niveles = { manos: niveles.manos, lista: niveles.lista.map((par) => leerCiegas(e, par)) };
  }
  if (niveles !== undefined) e.nivel = nivelDe(e);
  if (manosEnElNivel !== undefined) {
    if (!Number.isInteger(manosEnElNivel) || manosEnElNivel < 0) no("niveles", "Las manos que se llevan con estas ciegas son un número.");
    e.enNivel = manosEnElNivel;
  }
  if (ficha !== undefined) e.ficha = aDentro(e, ficha, "La ficha más pequeña");
}

/** Partida sin torneo: las fichas valen lo que valen, que es lo mismo que un solo premio para todos. */
function leerPremios(premios) {
  if (premios === null) return [600];
  const bien = Array.isArray(premios) && premios.length > 0 && premios.every((p, i) => typeof p === "number" && p >= 0 && (i === 0 || p <= premios[i - 1]));
  if (!bien || premios[0] <= 0) no("premios", "Los premios van en una lista, del primero al último: por ejemplo [390, 210].");
  const pagan = premios.filter((p) => p > 0), suma = pagan.reduce((a, b) => a + b, 0);
  return pagan.every(Number.isInteger) ? pagan : pagan.map((p) => (p * 600) / suma);
}

function asientoDe(e, quien) {
  const i = typeof quien === "string" ? e.personas.findIndex((p) => p && igual(p.nombre, quien)) : quien;
  if (!Number.isInteger(i) || !e.personas[i]) no("asiento", typeof quien === "string" ? `En la mesa no hay nadie que se llame «${quien}».` : `En el asiento ${quien} no hay nadie.`);
  return i;
}

function sentarse(e, i, { nombre, fichas } = {}) {
  nombre = String(nombre ?? "").trim() || `Jugador ${i + 1}`;
  if (/^\d+$/.test(nombre)) no("nombre", "El nombre no puede ser un número.");
  if (e.personas.some((p) => p && igual(p.nombre, nombre))) no("nombre", `Ya hay alguien que se llama «${nombre}».`);
  const antes = Object.keys(e.conocidos).find((otro) => igual(otro, nombre));
  // Quien vuelve no ha estado quieto: solo no estaba.
  e.personas[i] = { nombre, fichas: aDentro(e, fichas, `Las fichas de ${nombre}`), sabe: { ...desconocido(), ...e.conocidos[antes], quieto: 0 } };
  delete e.conocidos[antes];
}

function levantarse(e, i) {
  const { nombre, sabe } = e.personas[i];
  e.conocidos[nombre] = sabe; // por si vuelve
  e.personas[i] = null;
  if (e.yo === i) e.yo = null;
}

/** Quién tendrá el botón en la mano siguiente, con los que tienen fichas para jugarla. */
function botonSiguiente(e, juega, cuantos) {
  if (e.primerBoton !== null) return e.primerBoton;
  // Al quedar dos, la ciega grande le toca a quien le tocaba, y el botón es el otro.
  if (cuantos === 2 && e.repartidos > 2) return siguiente(siguiente(e.grande, juega), juega);
  return siguiente(e.boton ?? ASIENTOS - 1, juega);
}

// --- Las ciegas -----------------------------------------------------------------------------------

const nivelDe = (e) => (e.niveles?.lista ? e.niveles.lista.findIndex(([sb, bb]) => sb === e.ciegas[0] && bb === e.ciegas[1]) : -1);
function delNivel(lista, nivel) {
  const ultimo = lista.length - 1, veces = 2 ** Math.max(0, nivel - ultimo);
  return lista[Math.min(nivel, ultimo)].map((n) => n * veces);
}

/** El nivel que viene después de estas ciegas, o -1 si no se puede saber. */
function nivelSiguiente({ lista }, nivel, bb) {
  return nivel >= 0 ? nivel + 1 : lista.findIndex(([, otra]) => otra > bb);
}

/** Qué parte del nivel se ha jugado y cuál será la siguiente ciega grande. */
function calendario(e) {
  const [sb, bb] = e.ciegas;
  if (e.niveles === "nunca") return { avance: 0, siguiente: bb };
  // Si no se sabe cuándo suben, se supone lo del torneo en que aprendió el bot, o que suben la mitad.
  const niveles = e.niveles ?? { manos: NIVELES_DEL_BOT.manos, lista: NIVELES_DEL_BOT.lista.map((par) => par.map((n) => n * e.escala)) };
  const nivel = e.niveles ? e.nivel : niveles.lista.findIndex((par) => par[0] === sb && par[1] === bb);
  const otro = e.niveles || nivel >= 0 ? nivelSiguiente(niveles, nivel, bb) : -1;
  return { avance: Math.min(e.enNivel, niveles.manos - 1) / niveles.manos, siguiente: otro >= 0 ? delNivel(niveles.lista, otro)[1] : bb * 1.5 };
}

// --- El bot ---------------------------------------------------------------------------------------

/** SplitMix64, como el sorteo del bot oficial: con la misma semilla elige lo mismo. */
function sortear(e) {
  const estado = BigInt.asUintN(64, BigInt(e.azar) + 0x9e3779b97f4a7c15n);
  e.azar = String(estado);
  let v = BigInt.asUintN(64, (estado ^ (estado >> 30n)) * 0xbf58476d1ce4e5b9n);
  v = BigInt.asUintN(64, (v ^ (v >> 27n)) * 0x94d049bb133111ebn);
  return Number((v ^ (v >> 31n)) >> 40n) / 2 ** 24;
}

function elegir(partes, numero) {
  let ultima = 0;
  for (let k = 0; k < partes.length; k++) {
    if (partes[k] <= 0) continue;
    ultima = k;
    if (numero < partes[k]) return k;
    numero = Math.fround(numero - partes[k]);
  }
  return ultima;
}

/**
 * La regla de los ausentes (absent_rule.v1): si nadie ha entrado y todos los que quedan por hablar llevan
 * doce manos o más sin hacer otra cosa que pasar o retirarse, sube lo mínimo.
 */
function contraAusentes(mano, personas) {
  if (mano.ronda !== 0 || mano.historia.some((h) => h.tipo !== "retirarse")) return -1;
  const quedan = todos.filter((i) => i !== mano.turno && sigueVivo(mano, i));
  if (quedan.length === 0 || quedan.some((i) => mano.estado[i] !== JUEGA || personas[i].sabe.quieto < MAS_DE_AUSENTE)) return -1;
  return opciones(mano).findIndex((hasta, k) => k > IGUALAR && hasta >= 0);
}

// --- La mesa --------------------------------------------------------------------------------------

export class Mesa {
  #e;
  #bot;
  #antes = [];
  #ultimaFuerza = null;

  constructor(estado, bot) {
    this.#e = estado;
    this.#bot = bot;
  }

  get bot() {
    const { nombre, descripcion, huella, ausentes } = this.#bot;
    return { nombre, descripcion, huella, ausentes };
  }

  /** Todo cambio se hace en una copia: si algo falla, la mesa se queda como estaba. */
  #cambiar(haz) {
    const copia = structuredClone(this.#e), sale = haz(copia);
    this.#antes.push({ estado: this.#e, texto: sale.texto });
    if (this.#antes.length > RECUERDA) this.#antes.shift();
    this.#e = copia;
    return sale;
  }

  /** Quita lo último que se apuntó. Devuelve qué era, o `null` si no queda nada. */
  deshacer() {
    const paso = this.#antes.pop();
    if (!paso) return null;
    this.#e = paso.estado;
    return { texto: paso.texto };
  }

  /** Qué bot aconseja, cómo ve las manos hondas y que ve la mesa llena y sin ante. Si cambia, lo que aconsejó el de antes puede no ser lo que diría este. */
  get sello() { return [this.#bot.huella.slice(0, 12), this.#bot.huellaDelManifiesto.slice(0, 12), HONDO, PARECEN, BOTES, "sin ante", "llena"].join("-"); }
  /** La mesa entera como datos sencillos, para guardarla en un archivo. */
  guardar() { return { ...structuredClone(this.#e), sello: this.sello }; }
  /** Lo que se sabe de cada persona, para dárselo a otra mesa en `conocidos`. */
  costumbres() {
    const salida = structuredClone(this.#e.conocidos);
    for (const p of this.#e.personas) if (p) salida[p.nombre] = { ...p.sabe };
    return salida;
  }

  // --- Entre manos ---

  /** Llega alguien: juega desde la mano siguiente. Con `yo`, ese es ahora mi asiento. */
  sentar(asiento, { nombre, fichas, yo = false } = {}) {
    return this.#cambiar((e) => {
      if (!Number.isInteger(asiento) || asiento < 0 || asiento >= ASIENTOS) no("asiento", `Los asientos van del 0 al ${ASIENTOS - 1}.`);
      if (e.personas[asiento]) no("asiento", `En ese asiento está ${e.personas[asiento].nombre}.`);
      sentarse(e, asiento, { nombre, fichas });
      if (yo) e.yo = asiento;
      return { asiento, texto: `Se sienta ${e.personas[asiento].nombre}` };
    });
  }

  /** Alguien se va. Si está en la mano, se le quita al terminarla. */
  levantar(quien) {
    return this.#cambiar((e) => {
      const i = asientoDe(e, quien), { nombre } = e.personas[i];
      if (e.mano?.inicio[i] > 0) {
        if (sigueVivo(e.mano, i) && !e.mano.acabada) no("mano", `${nombre} sigue en la mano: primero tiene que retirarse.`);
        e.personas[i].seVa = true;
      } else levantarse(e, i);
      return { asiento: i, texto: `Se va ${nombre}` };
    });
  }

  /** Alguien no está y sus fichas se van en ciegas, o ya ha vuelto. Si no se dice, se nota a las doce manos. */
  ausente(quien, noEsta = true) {
    return this.#cambiar((e) => {
      const i = asientoDe(e, quien), { nombre, sabe } = e.personas[i];
      sabe.quieto = noEsta ? Math.max(sabe.quieto, MAS_DE_AUSENTE) : 0;
      return { asiento: i, texto: noEsta ? `${nombre} no está` : `${nombre} ha vuelto` };
    });
  }

  /** Cambia lo que se acordó al abrir la mesa: `premios`, `niveles`, `manosEnElNivel` o `ficha`. */
  ajustar(cambios = {}) {
    return this.#cambiar((e) => {
      acordar(e, cambios);
      return { texto: `Cambia: ${Object.keys(cambios).join(", ")}` };
    });
  }

  /** Corrige las fichas de alguien (recompra, cuenta mal hecha...). En una mano, las que le quedan detrás. */
  ponerFichas(quien, fichas) {
    return this.#cambiar((e) => {
      const i = asientoDe(e, quien), { nombre } = e.personas[i], n = aDentro(e, fichas, `Las fichas de ${nombre}`), { mano } = e;
      if (mano?.inicio[i] > 0) {
        if (mano.estado[i] === TODO_DENTRO || (n === 0 && mano.estado[i] === JUEGA)) no("fichas", `${nombre} fue con todo: para corregirlo, deshaz esa jugada.`);
        mano.fichas[i] = n;
        mano.inicio[i] = n + mano.total[i];
      } else e.personas[i].fichas = n;
      return { asiento: i, texto: `${nombre} tiene ${bonito(fichas)}` };
    });
  }

  /** Reparte otra mano. Lo que no se dice sigue como estaba; el botón y las ciegas avanzan solos. */
  empezarMano({ boton, ciegas, ante, avance, siguiente: despues, ciegaPequena, ciegaGrande, fuera = [], cartas } = {}) {
    return this.#cambiar((e) => {
      if (e.mano) no("mano", "Ya hay una mano en juego: termínala antes de empezar otra.");
      const { niveles } = e, antes = e.ciegas;
      const otro = niveles?.lista ? nivelSiguiente(niveles, e.nivel, antes[1]) : -1;
      if (ciegas) e.ciegas = leerCiegas(e, ciegas);
      else if (otro >= 0 && e.enNivel >= niveles.manos) e.ciegas = delNivel(niveles.lista, otro);
      if (e.ciegas.join() !== antes.join()) Object.assign(e, { nivel: ciegas ? nivelDe(e) : otro, enNivel: 0 });
      if (ante !== undefined) e.ante = aDentro(e, ante, "El ante");
      const cuando = calendario(e);
      if (avance !== undefined) cuando.avance = Math.min(1, Math.max(0, avance));
      if (despues !== undefined) cuando.siguiente = Array.isArray(despues) ? leerCiegas(e, despues)[1] : aDentro(e, despues, "La ciega siguiente");

      const noJuegan = new Set(fuera.map((quien) => asientoDe(e, quien)));
      const fichas = e.personas.map((p, i) => (p && !noJuegan.has(i) ? p.fichas : 0)), juega = (i) => fichas[i] > 0;
      const cuantos = fichas.filter((n) => n > 0).length;
      if (cuantos < 2) no("jugadores", "Hacen falta por lo menos dos jugadores con fichas.");
      // El botón puede estar en un asiento vacío (el «botón muerto» de algunos torneos).
      e.boton = boton === undefined ? botonSiguiente(e, juega, cuantos) : Number.isInteger(boton) && boton >= 0 && boton < ASIENTOS ? boton : asientoDe(e, boton);
      e.primerBoton = null;
      if (cuantos === 2 && !juega(e.boton)) no("boton", "Entre dos, el botón tiene que ser de uno de ellos.");
      const pequena = ciegaPequena === null ? -1 : ciegaPequena !== undefined ? asientoDe(e, ciegaPequena) : cuantos === 2 ? e.boton : siguiente(e.boton, juega);
      const grande = ciegaGrande !== undefined ? asientoDe(e, ciegaGrande) : siguiente(pequena < 0 ? e.boton : pequena, juega);
      if ((pequena >= 0 && !juega(pequena)) || !juega(grande) || pequena === grande) no("ciegas", "Las ciegas las tienen que poner dos personas que jueguen esta mano.");
      Object.assign(e, { grande, repartidos: cuantos, numero: e.numero + 1 });
      e.mano = {
        ...repartir({ boton: e.boton, pequena, grande, sb: e.ciegas[0], bb: e.ciegas[1], ante: e.ante, fichas, ciegaEntera: !e.oficial }),
        misCartas: null, tablero: [], sorteo: null, ...cuando,
      };
      if (cartas) ponerCartas(e, { mias: cartas });
      const [sb, bb] = e.ciegas.map((n) => bonito(n / e.escala));
      return { numero: e.numero, boton: e.boton, ciegas: e.ciegas.map((n) => n / e.escala), subieron: e.numero > 1 && e.ciegas.join() !== antes.join(), texto: `Mano ${e.numero}, ciegas ${sb}/${bb}` };
    });
  }

  // --- En la mano ---

  /**
   * Las cartas que se van viendo: una lista (primero las mías, después las de la mesa) o `{ mias, mesa }`. Para
   * corregirlas, `mias` otra vez, o `tablero` con todas las de la mesa.
   */
  cartas(cuales) {
    return this.#cambiar((e) => {
      if (!e.mano) no("mano", "No hay ninguna mano en juego.");
      const orden = Array.isArray(cuales) ? (!e.mano.misCartas && cuales.length === 2 ? { mias: cuales } : { mesa: cuales }) : cuales ?? {};
      ponerCartas(e, orden);
      const { misCartas, tablero } = e.mano, decir = (lista) => lista.map(codigo).join(" ");
      return { misCartas: misCartas?.map(codigo) ?? null, tablero: tablero.map(codigo), texto: orden.mias ? `Mis cartas: ${decir(misCartas)}` : `Mesa: ${decir(tablero)}` };
    });
  }

  /**
   * Lo que hace alguien: `{ tipo: "retirarse" | "pasar" | "igualar" | "apostar" | "subir" | "todo" }`. Para
   * apostar o subir, `a` es a cuánto llega en total en esta ronda, o `pone` lo que añade ahora. Con "todo"
   * no hacen falta; si se dan, son las fichas que tenía de verdad, y se corrige la cuenta.
   */
  accion(quien, jugada, { permitir = false } = {}) {
    return this.#cambiar((e) => hacer(e, quien, jugada, permitir));
  }

  /** Los que hablan antes que `quien` se retiran, o pasan si no hay nada que igualar. Sin `quien`, todos los que faltan. */
  pasanHasta(quien = null) {
    const hasta = quien === null ? -1 : asientoDe(this.#e, quien);
    if (enTurno(this.#e) === hasta) return { cuantos: 0, texto: "" };
    return this.#cambiar((e) => {
      const { mano } = e, { ronda } = mano, textos = [];
      do textos.push(hacer(e, null, { tipo: paraIgualar(mano) === 0 ? "pasar" : "retirarse" }).texto);
      while (!mano.acabada && mano.ronda === ronda && mano.turno !== hasta);
      if (hasta >= 0 && (mano.acabada || mano.ronda !== ronda)) no("turno", `Así no le llega el turno a ${e.personas[hasta].nombre} en esta ronda.`);
      return { cuantos: textos.length, texto: textos.join(", ") };
    });
  }

  /**
   * Qué jugaría el bot ahora: todas sus jugadas con su probabilidad, y la que le ha salido esta vez. Si se
   * pregunta otra vez lo mismo, sale lo mismo. Con `asiento` y `cartas`, lo que haría en el lugar de otro.
   * Si el bot calcula la última ronda entre dos, o el turn, `calcula` dice qué hacer ahí: true, la calcula, y puede
   * tardar unos segundos; false, contesta la red, que es lo normal si se pregunta por muchas cartas seguidas;
   * "recordado", lo calculado si ya se calculó y, si no, la red.
   */
  consejo({ asiento, cartas, calcula = !cartas } = {}) {
    const empieza = performance.now(), { fila, i, mias } = this.#mirar(asiento, cartas), e = this.#e, { mano } = e;
    const regla = this.#bot.ausentes ? contraAusentes(mano, e.personas) : -1;
    // Con las reglas del oficial se juega como él, que ve la mano honda tal cual y calcula también ahí. Aquí no: la cuenta
    // supone que los dos llegaron jugando como la red en una mano que no conoce, y sale peor que sin ella.
    // El ante tampoco lo conoce: se le enseña la mano sin él, y así entra en más manos y puede calcular la última carta.
    // Y sin torneo, con menos de seis se le enseña la mesa llena.
    const talCual = regla >= 0 || e.oficial, llenar = (esta) => (talCual || e.torneo ? null : mesaLlena(esta));
    const sinElAnte = talCual ? mano : comoSinAnte(mano), llena = llenar(sinElAnte), suya = llena?.mano ?? sinElAnte, honda = talCual ? null : comoLaConoce(suya);
    const calculado = regla >= 0 || honda || !calcula || !this.#bot.calculo ? null : this.#calcular(mano, mias, llenar(sinAnte(mano)), { soloSiYaEsta: calcula === "recordado" });
    const red = (vista) => this.#bot.probabilidades(vista === mano ? fila : this.#ver(vista, mias, llena?.quien));
    const { partes, hasta } = honda ? deVerdad(mano, honda, red(honda))
      : regla >= 0 ? { partes: Float32Array.from({ length: 10 }, (_, k) => (k === regla ? 1 : 0)) }
      : { partes: calculado ?? red(suya), hasta: suya === mano ? undefined : delBoteDeVerdad(mano, calculado ? sinAnte(mano) : suya) };
    // Un sorteo por decisión: se guarda para que al preguntar dos veces salga lo mismo.
    if (mano.sorteo?.jugada !== mano.historia.length) mano.sorteo = { jugada: mano.historia.length, numero: sortear(e) };
    const sale = elegir(partes, mano.sorteo.numero), jugadas = [];
    let elegida;
    for (const jugada of contarTodas(e, hasta)) {
      const p = partes[jugada.indice];
      if (p <= 0) continue;
      // Con fichas grandes, dos tamaños pueden quedarse en el mismo: son una sola jugada.
      let junta = jugadas.find((j) => j.texto === jugada.texto);
      if (junta) junta.probabilidad += p;
      else jugadas.push((junta = { ...jugada, probabilidad: p }));
      if (jugada.indice === sale) elegida = junta;
    }
    return {
      asiento: i, nombre: e.personas[i].nombre, calle: CALLES[mano.ronda], elegida, jugadas: jugadas.sort((a, b) => b.probabilidad - a.probabilidad),
      porque: regla >= 0 ? "ausentes" : calculado ? "calculo" : "red", avisos: avisosDe(e, regla >= 0, calculado !== null), bote: bote(mano) / e.escala, igualar: paraIgualar(mano) / e.escala,
      ...datosDe(fila, tieneQueIgualar(mano)), milisegundos: performance.now() - empieza,
    };
  }

  /** Las jugadas que el bot tiene para elegir ahora, sean probables o no. */
  jugadas() {
    enTurno(this.#e);
    return contarTodas(this.#e);
  }

  /** Los 546 números que ve la red en esta decisión: para comparar con el bot oficial. */
  entradas({ asiento, cartas } = {}) { return this.#mirar(asiento, cartas).fila; }

  #mirar(asiento, cartas) {
    const e = this.#e, { mano } = e, i = asiento === undefined ? e.yo ?? no("asiento", "No me has dicho cuál es tu asiento.") : asientoDe(e, asiento), turno = enTurno(e);
    if (turno !== i) no("turno", `Ahora le toca a ${e.personas[turno].nombre}, no a ${e.personas[i].nombre}.`, { turno });
    const mias = cartas ? cartas.map(carta) : i === e.yo ? mano.misCartas : null, hacen = CARTAS_EN_LA_CALLE[mano.ronda];
    if (mias?.length !== 2) no("cartas", i === e.yo ? "Me faltan tus dos cartas." : `Me faltan las dos cartas de ${e.personas[i].nombre}.`, { faltan: "mias" });
    if (mano.tablero.length !== hacen) no("cartas", `En ${LA_CALLE[mano.ronda]} hay ${hacen} cartas en la mesa y me has dicho ${mano.tablero.length}.`, { faltan: "mesa" });
    sinRepetir([...mias, ...mano.tablero]);
    return { i, mias, fila: this.#ver(mano, mias) };
  }

  /** La última ronda, calculada: en la mesa llena, si la hay. Lo de mis cartas se apunta en la mano de verdad. */
  #calcular(mano, mias, llena, como) {
    if (!llena) return this.#bot.calculo(mano, mias, this.#e, como);
    const partes = this.#bot.calculo(llena.mano, mias, { ...this.#e, personas: llena.quien.map((i) => this.#e.personas[i]) }, como);
    if (llena.mano.calculado) mano.calculado = llena.mano.calculado;
    return partes;
  }

  /** Lo que ve la red. `quien`, si la mesa es la llena, dice qué asiento de verdad es cada uno. */
  #ver(mano, mias, quien = todos) {
    const e = this.#e, mesa = { premios: e.premios, avance: mano.avance, siguiente: mano.siguiente, personas: quien.map((i) => (i < 0 ? desconocido() : e.personas[i]?.sabe)) };
    return mirar(mano, mias, mano.tablero, this.#fuerza(mias, mano.tablero), mesa);
  }

  #fuerza(mias, tablero) {
    const clave = [...mias, "", ...tablero].join();
    if (this.#ultimaFuerza?.clave !== clave) this.#ultimaFuerza = { clave, valor: fuerza(...mias, tablero) };
    return this.#ultimaFuerza.valor;
  }

  /**
   * Reparte los botes y apunta la mano en la memoria. Si todos menos uno se retiraron no hace falta nada. Si
   * no, `ganadores` (una lista; o una lista por bote, en el orden de `situacion().botes`), o `manos` (las cartas
   * que se enseñaron, con la mesa completa), o `fichas` (las que tiene cada uno al acabar, que mandan sobre todo
   * lo demás). Con `incompleta` se deja la mano a medias: lo que se haya apostado sin apuntar no cuenta, así que
   * después conviene corregir las fichas.
   */
  terminarMano({ ganadores, manos, fichas, incompleta = false } = {}) {
    return this.#cambiar((e) => {
      const { mano } = e;
      if (!mano) no("mano", "No hay ninguna mano en juego.");
      if (!mano.acabada && !incompleta) no("turno", `La mano no ha acabado: le toca a ${e.personas[mano.turno].nombre}.`, { turno: mano.turno });
      const contadas = todos.map(() => null);
      if (fichas) for (const [quien, n] of Object.entries(fichas)) {
        const i = asientoDe(e, /^\d$/.test(quien) ? Number(quien) : quien);
        if (n !== null && n !== undefined) contadas[i] = aDentro(e, n, `Las fichas de ${e.personas[i].nombre}`);
      }
      const jugaron = todos.filter((i) => mano.inicio[i] > 0), vivos = todos.filter((i) => sigueVivo(mano, i));
      let quedan = [...mano.fichas];
      if (ganadores || manos || vivos.length === 1) quedan = pagar(mano, quienGana(e, ganadores, manos));
      else if (vivos.some((i) => contadas[i] === null)) no("ganador", "Falta quién gana la mano, o cuántas fichas tiene ahora cada uno.");
      contadas.forEach((n, i) => { if (n !== null) quedan[i] = n; });
      const suma = (lista) => lista.reduce((a, b) => a + b, 0), diferencia = (suma(quedan) - suma(mano.inicio)) / e.escala;

      recordar(e.personas.map((p) => p?.sabe), mano, { completa: mano.acabada, oficial: e.oficial });
      if (!mano.acabada) e.sinAcabar++;
      const ganado = todos.map((i) => (quedan[i] - mano.inicio[i]) / e.escala), eliminados = jugaron.filter((i) => quedan[i] === 0);
      for (const i of jugaron) {
        e.personas[i].fichas = quedan[i];
        if (e.personas[i].seVa) levantarse(e, i);
      }
      e.mano = null;
      e.enNivel++;
      const siguen = e.personas.filter((p) => p?.fichas > 0).length;
      const quien = ganado.map((n, i) => [n, e.personas[i]?.nombre]).filter(([n, nombre]) => n > 0 && nombre).map(([n, nombre]) => `${nombre} +${bonito(n)}`).join(", ");
      return { fichas: e.personas.map((p) => (p ? p.fichas / e.escala : null)), ganado, eliminados, siguen, diferencia, texto: `Fin de la mano ${e.numero}${quien ? `: ${quien}` : ""}` };
    });
  }

  // --- Lo que se ve ---

  /**
   * Todo lo que hay en la mesa ahora y, en `falta`, qué dato hace falta después: "mano" (empezar otra), "mis
   * cartas", "flop", "turn", "river" (esas cartas), "accion" (lo que hace `turno`), "resultado" (quién gana) o
   * "terminar" (se la lleva el único que queda). Entre manos, `boton` es el de la siguiente.
   */
  situacion() {
    const e = this.#e, { mano } = e, de = (n) => n / e.escala, turno = mano && !mano.acabada ? mano.turno : null;
    const hacen = mano ? CARTAS_EN_LA_CALLE[mano.ronda] : 0, solo = mano && todos.filter((i) => sigueVivo(mano, i)).length === 1;
    const conFichas = (i) => e.personas[i]?.fichas > 0, cuantos = todos.filter(conFichas).length;
    const falta = !mano ? "mano" : mano.acabada ? (solo ? "terminar" : "resultado") : mano.tablero.length < hacen ? CALLES[mano.ronda] : turno === e.yo && !mano.misCartas ? "mis cartas" : "accion";
    return {
      falta, numero: e.numero, yo: e.yo, torneo: e.torneo, ciegas: e.ciegas.map(de), ante: de(e.ante), manosEnElNivel: e.enNivel, manosSinAcabar: e.sinAcabar,
      boton: mano ? mano.boton : cuantos > 1 ? botonSiguiente(e, conFichas, cuantos) : e.boton, calle: mano ? CALLES[mano.ronda] : null, turno, meToca: turno !== null && turno === e.yo,
      bote: mano ? de(bote(mano)) : 0, apuesta: mano ? de(mano.apuesta) : 0, misCartas: mano?.misCartas?.map(codigo) ?? null, tablero: mano ? mano.tablero.map(codigo) : [],
      ...(turno === null ? {} : { igualar: de(paraIgualar(mano)), minimo: de(Math.min(minimo(mano), maximo(mano))), maximo: de(maximo(mano)), puede: queSePuede(mano) }),
      botes: mano ? botes(mano).map((b) => ({ cantidad: de(b.cantidad), quienes: b.quienes })) : [],
      historia: mano ? mano.historia.map((h) => ({ calle: CALLES[h.ronda], asiento: h.asiento, tipo: h.tipo, a: de(h.hasta), pone: de(h.pone) })) : [],
      asientos: e.personas.map((p, i) => p && {
        asiento: i, nombre: p.nombre, fichas: de(mano?.inicio[i] > 0 ? mano.fichas[i] : p.fichas), ...(mano ? { enLaRonda: de(mano.calle[i]), enElBote: de(mano.total[i]) } : {}),
        estado: !mano || mano.inicio[i] <= 0 ? (p.fichas > 0 ? (mano ? "no juega" : "espera") : "sin fichas") : ["juega", "retirado", "todo dentro"][mano.estado[i]],
        ciega: mano?.pequena === i ? "pequeña" : mano?.grande === i ? "grande" : null, leToca: turno === i, porHablar: Boolean(turno !== null && leFalta(mano, i)),
        manos: p.sabe.manos, quieto: p.sabe.quieto,
      }),
    };
  }
}

const CARTAS_EN_LA_CALLE = [0, 3, 4, 5], LA_CALLE = ["el preflop", "el flop", "el turn", "el river"];
const tieneQueIgualar = (mano) => paraIgualar(mano) > 0;

/** Lo más útil de lo que ve la red, para explicar el consejo. Todo son partes de 1. */
function datosDe(fila, igualar) {
  const parte = (nombre) => fila[DONDE[nombre]] / 255;
  return {
    // Cuánto gana mi mano contra otra cualquiera: con todas las cartas, y si ya no salieran más.
    fuerza: { final: parte("strength[0]"), ahora: parte("strength[1]") },
    // Cuántas veces hay que ganar para que igualar salga a cuenta: en fichas, y en premios.
    precio: igualar ? { fichas: parte("pot_odds[0]"), premios: parte("call_price[0]") } : null,
  };
}

function enTurno(e) {
  if (!e.mano) no("mano", "No hay ninguna mano en juego.");
  if (e.mano.acabada) no("mano", "La mano ya ha acabado: falta terminarla.");
  return e.mano.turno;
}

function queSePuede(mano) {
  const donde = opciones(mano), subir = donde.some((hasta, k) => k > IGUALAR && hasta >= 0);
  return { retirarse: donde[RETIRARSE] >= 0, pasar: donde[RETIRARSE] < 0, igualar: donde[RETIRARSE] >= 0, subir };
}

function ponerCartas(e, { mias, mesa, tablero }) {
  const { mano } = e;
  if (mias) {
    if (mias.length !== 2) no("cartas", "Tus cartas son dos.");
    mano.misCartas = mias.map(carta);
  }
  if (mesa || tablero) {
    const todas = tablero ?? [...mano.tablero, ...mesa];
    if (![3, 4, 5].includes(todas.length)) no("cartas", "En la mesa salen primero tres cartas, y después una y otra.");
    if (!mano.acabada && todas.length > CARTAS_EN_LA_CALLE[mano.ronda]) no("turno", `Todavía no salen más cartas: en ${LA_CALLE[mano.ronda]} le toca a ${e.personas[mano.turno].nombre}.`, { turno: mano.turno });
    mano.tablero = todas.map(carta);
  }
  sinRepetir([...(mano.misCartas ?? []), ...mano.tablero]);
}

function sinRepetir(cartas) {
  cartas.forEach((c, k) => { if (cartas.indexOf(c) !== k) no("cartas", `Hay una carta repetida: ${nombreDeCarta(c)}.`); });
}

const DICE = { retirarse: "se retira", pasar: "pasa" };
function hacer(e, quien, jugada, permitir = false) {
  const turno = enTurno(e), { mano } = e;
  if (quien !== null && quien !== undefined) {
    const i = asientoDe(e, quien);
    if (i !== turno) no("turno", `Ahora le toca a ${e.personas[turno].nombre}, no a ${e.personas[i].nombre}.`, { turno });
  }
  let { tipo, a, pone } = typeof jugada === "string" ? { tipo: jugada } : jugada ?? {};
  let hasta = a !== undefined ? aDentro(e, a, "La apuesta") : pone !== undefined ? mano.calle[turno] + aDentro(e, pone, "La apuesta") : null;
  let corregidas = 0;
  const nueva = mano.apuesta === 0, decir = (n) => bonito(n / e.escala), { nombre } = e.personas[turno];
  if (tipo === "todo") {
    if (hasta !== null) {
      corregidas = hasta - maximo(mano);
      if (hasta <= mano.calle[turno]) no("cantidad", "Va con todo: tiene que poner alguna ficha.");
      mano.fichas[turno] += corregidas;
      mano.inicio[turno] += corregidas;
    }
    // Ir con todo es igualar si ya no llega para subir, o si nadie más puede poner fichas.
    const sube = queSePuede(mano).subir || (permitir && maximo(mano) > mano.apuesta);
    [tipo, hasta] = sube ? ["subir", maximo(mano)] : ["igualar", null];
  } else if (tipo === "subir" || tipo === "apostar") {
    if (hasta === null) no("cantidad", "Falta a cuánto sube.");
    tipo = "subir";
  } else if (tipo === "igualar" && hasta !== null && hasta !== mano.calle[turno] + paraIgualar(mano)) {
    no("cantidad", `Para igualar, ${nombre} tiene que poner ${decir(paraIgualar(mano))}.`, { cantidad: paraIgualar(mano) / e.escala });
  }
  const hecho = actuar(mano, tipo, hasta, { permitir, decir, escala: e.escala });
  const todo = mano.fichas[turno] === 0 ? " con todo" : "";
  const texto = `${nombre} ${DICE[hecho.tipo] ?? (hecho.tipo === "igualar" ? `iguala ${decir(hecho.pone)}${todo}` : `${nueva ? "apuesta" : "sube a"} ${decir(hecho.hasta)}${todo}`)}`;
  return { asiento: turno, tipo: hecho.tipo, a: hecho.hasta / e.escala, pone: hecho.pone / e.escala, todoDentro: todo !== "", corregidas: corregidas / e.escala, calle: CALLES[hecho.ronda], nuevaCalle: !mano.acabada && mano.ronda !== hecho.ronda ? CALLES[mano.ronda] : null, acabada: mano.acabada, texto };
}

/** Las jugadas que se pueden ahora, dichas para una persona. */
const contarTodas = (e, hastas = opciones(e.mano)) => hastas.flatMap((hasta, k) => (hasta >= 0 ? [contar(e, k, hasta)] : []));
function contar(e, indice, hasta) {
  const { mano } = e, i = mano.turno, tope = maximo(mano), decir = (n) => bonito(n / e.escala);
  if (indice === RETIRARSE) return { indice, tipo: "retirarse", cantidad: 0, pone: 0, todoDentro: false, texto: "Retirarse" };
  if (indice === IGUALAR) {
    const pone = paraIgualar(mano), todo = pone > 0 && pone === mano.fichas[i];
    return { indice, tipo: pone === 0 ? "pasar" : "igualar", cantidad: pone / e.escala, pone: pone / e.escala, todoDentro: todo, texto: pone === 0 ? "Pasar" : `Igualar ${decir(pone)}${todo ? " (todas tus fichas)" : ""}` };
  }
  // Con fichas grandes no se puede poner cualquier cantidad: se redondea sin bajar de lo mínimo.
  let redonda = hasta;
  if (indice !== TODO && e.ficha > 1) {
    redonda = Math.round(hasta / e.ficha) * e.ficha;
    if (redonda < minimo(mano)) redonda = Math.ceil(minimo(mano) / e.ficha) * e.ficha;
    redonda = Math.min(redonda, tope);
  }
  const todo = redonda === tope, nueva = mano.apuesta === 0;
  return {
    indice, tipo: todo ? "todo" : nueva ? "apostar" : "subir", cantidad: redonda / e.escala, exacta: hasta / e.escala, pone: (redonda - mano.calle[i]) / e.escala, todoDentro: todo,
    texto: todo ? `Ir con todo (${decir(redonda)})` : `${nueva ? "Apostar" : "Subir a"} ${decir(redonda)}`,
  };
}

function quienGana(e, ganadores, manos) {
  const { mano } = e, lista = botes(mano), seat = (quien) => asientoDe(e, quien);
  const unos = lista.map((b) => (b.quienes.length === 1 ? b.quienes : null));
  if (unos.every(Boolean)) return unos;
  if (ganadores) {
    const porBote = Array.isArray(ganadores[0]) ? ganadores.map((g) => g.map(seat)) : lista.map(() => ganadores.map(seat));
    return lista.map((b, k) => {
      if (unos[k]) return unos[k];
      const ganan = (porBote[k] ?? []).filter((i) => b.quienes.includes(i));
      if (ganan.length === 0) no("ganador", `Falta quién gana el bote de ${bonito(b.cantidad / e.escala)}: ${b.quienes.map((i) => e.personas[i].nombre).join(" o ")}.`, { bote: k, quienes: b.quienes });
      return [...new Set(ganan)];
    });
  }
  if (mano.tablero.length !== 5) no("cartas", "Para saber quién gana hacen falta las cinco cartas de la mesa.", { faltan: "mesa" });
  const vale = new Map(), vistas = [...mano.tablero], todas = { ...(mano.misCartas && e.yo !== null && sigueVivo(mano, e.yo) ? { [e.yo]: mano.misCartas } : {}) };
  for (const [quien, suyas] of Object.entries(manos ?? {})) todas[seat(/^\d$/.test(quien) ? Number(quien) : quien)] = suyas.map(carta);
  for (const [i, suyas] of Object.entries(todas)) {
    if (suyas.length !== 2) no("cartas", `De ${e.personas[i].nombre} hacen falta las dos cartas.`);
    vistas.push(...suyas);
    vale.set(Number(i), valorDe([...mano.tablero, ...suyas]));
  }
  sinRepetir(vistas);
  return lista.map((b, k) => {
    // Quien no enseña sus cartas pierde.
    const ven = b.quienes.filter((i) => vale.has(i));
    if (ven.length === 0) no("ganador", `Faltan las cartas de ${b.quienes.map((i) => e.personas[i].nombre).join(" o ")}.`, { bote: k, quienes: b.quienes });
    const mejor = Math.max(...ven.map((i) => vale.get(i)));
    return ven.filter((i) => vale.get(i) === mejor);
  });
}

// --- Los avisos -----------------------------------------------------------------------------------

/** Lo que conviene saber de este consejo. Solo lo que está medido, o lo que falta por medir. */
function avisosDe(e, regla, calculado) {
  const { mano } = e, yo = mano.turno, avisos = [], di = (codigo_, texto) => avisos.push({ codigo: codigo_, texto });
  const tenia = (i) => mano.fichas[i] + mano.total[i], juegan = todos.filter((i) => mano.estado[i] !== FUERA), otros = juegan.filter((i) => i !== yo && sigueVivo(mano, i));
  const hondo = Math.min(tenia(yo), Math.max(...otros.map(tenia))) / mano.bb;
  if (regla) di("ausentes", "Los que quedan llevan 12 manos o más sin jugar: sube lo mínimo para llevarse las ciegas.");
  if (!regla && !calculado && mano.ronda === 3 && otros.length === 1 && juegan.length <= 3) di("ultima_ronda", "Última carta entre pocos jugadores: es donde más se equivoca este bot.");
  if (hondo > 100) di("muchas_fichas", `Hay ${Math.round(hondo)} ciegas grandes en juego. Con más de 100 se equivoca más en la última carta.`);
  if (!e.torneo) di("sin_torneo", "Este bot aprendió en torneos. Sin torneo no está medido cuánto gana.");
  if (e.torneo && !e.niveles) di("ciegas", "No sé cuándo suben las ciegas. Supongo que cada 12 manos; casi nunca cambia la jugada.");
  if (mano.ante > 0) di("ante", "Con ante se retira demasiado: no ha practicado con él.");
  if (e.sinAcabar > 0) di("manos_a_medias", `Hay ${e.sinAcabar} ${e.sinAcabar === 1 ? "mano" : "manos"} a medias: de esas sé menos de los demás.`);
  return avisos;
}
