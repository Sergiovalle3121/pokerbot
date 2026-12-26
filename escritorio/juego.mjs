// La partida vista desde la ventana con la mesa dibujada. Cada botón de la página llega aquí como una petición, y aquí se
// convierte en lo mismo que haría la ventana de texto: así las reglas, los avisos y lo que se guarda son los mismos.
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { nivelDespues } from "./cuentas.mjs";
import { Disco } from "./disco.mjs";
import { soloLetras } from "./lengua.mjs";
import { ErrorDeMesa, abrirMesa, cargarBot, carta } from "./nucleo.mjs";
import { ORDEN } from "./ordenes.mjs";
import { Partida, reloj } from "./partida.mjs";
import { avisosDeMesa } from "./respuesta.mjs";
import { Queja, junta, miles, no } from "./texto.mjs";
import { FalloInterno, Ventana } from "./ventana.mjs";
import { laQueSePinta, mirar, necesitaMesa, quePregunta, sinFichasDe } from "./vista.mjs";

const LO_MAS = 9_999_999;
const PREMIOS = { dos: [65, 35], uno: [100], tres: [50, 30, 20], sin: null };
const NOTA_DE_FALLO = "Algo falló por dentro y no apunté nada. Prueba otra vez.";

const entero = (n, que, menos = 1) => (Number.isInteger(n) && n >= menos && n <= LO_MAS ? n : no(`${que}: escribe un número entero, sin decimales${menos > 0 ? " y mayor que cero" : ""}.`));

/** Un nombre que se pueda usar. `otros`: los que ya hay. */
function nombreBueno(crudo, otros) {
  // eslint-disable-next-line no-control-regex -- se buscan a propósito
  const nombre = String(crudo ?? "").replace(/[\u0000-\u001f\u007f<>]/g, " ").normalize("NFC").trim().replace(/\s+/g, " ").slice(0, 16).trim().replace(/(?<![^ ])\p{Ll}/gu, (letra) => letra.toUpperCase()), limpio = soloLetras(nombre);
  if (!/[a-z]/.test(limpio)) no("El nombre tiene que llevar alguna letra.");
  if (limpio === "yo" || limpio === "tu") no("Ese nombre es el tuyo. Pon el de la otra persona.");
  if (otros.some((otro) => soloLetras(otro) === limpio)) no(`Ya hay alguien que se llama ${nombre}. Pon otro nombre.`);
  return nombre;
}
function ciegasBuenas(chica, grande) {
  entero(chica, "La ciega chica", 0);
  entero(grande, "La ciega grande");
  if (chica > grande) no("La ciega chica no puede ser mayor que la grande.");
  return [chica, grande];
}
const premiosDe = (cual) => (Object.hasOwn(PREMIOS, cual) ? PREMIOS[cual] : no("Elige cómo son los premios."));
function subenDe({ modo, cada }) {
  if (modo === "aviso") return {};
  if (modo === "nunca") return { nunca: true };
  if (modo !== "minutos" && modo !== "manos") no("Elige cuándo suben las ciegas.");
  return { [modo]: entero(cada, modo === "minutos" ? "Los minutos" : "Las manos") };
}
/** Las fichas con que empiezan casi todos: lo que se propone en una recompra o en la partida siguiente. */
const deCasiTodos = (fichas) => [...fichas].sort((a, b) => fichas.filter((n) => n === b).length - fichas.filter((n) => n === a).length)[0];

// Los nombres, las fichas y las ciegas de la última partida, para no escribirlos otra vez cada noche.
const ULTIMA_MESA = "mesa.json";
function leerUltimaMesa({ carpeta }) {
  try {
    const m = JSON.parse(readFileSync(join(carpeta, ULTIMA_MESA), "utf8")), nombres = [];
    if (!(m.nombres.length >= 1 && m.nombres.length <= 5)) return null;
    for (const nombre of m.nombres) nombres.push(nombreBueno(nombre, nombres));
    entero(m.todas, ""); ciegasBuenas(m.chica, m.grande); entero(m.ante, "", 0); premiosDe(m.premios); subenDe(m);
    return { nombres, todas: m.todas, chica: m.chica, grande: m.grande, ante: m.ante, premios: m.premios, modo: m.modo, cada: m.cada };
  } catch {
    return null; // no hay, o está estropeada: se empieza con lo de siempre
  }
}

// --- Lo que dice la ventana de texto, sin lo que solo vale para quien escribe --------------------------

const SOBRAN = /^(?:>>| {3}|Mano \d+ · |Tus cartas: |(?:Flop|Turn|River): |Botes: |Cambian los nombres|Ya pasaron |Te quedaste sin|Se acabó|No queda nadie|Falta gente|Suben las ciegas)/;
const limpiarDicho = (dice) => dice.filter((linea) => !SOBRAN.test(linea)).flatMap((linea) => (/ \([+−][\d,]+\)/.test(linea) ? linea.split(" · ") : [linea])).map((linea) => linea
  .replace(/^Ojo: (.)/, (_, letra) => letra.toUpperCase()).replace(/ Si no: gano .*$/, "").replace(/\. Si recompra: .*$/, ".").replace(/, hasta que escribas: .*$/, ".").replace(/ Cuando suban, escribe.*$/, "")
  .replace(/^Cuando suban, escribe.*$/, "Cuando suban, cámbialas tú.").replace(/ se va con 0\./, " se va.").replace(/ \((?:yo te dije: )([^)]*\)?)\)/, " (yo te dije: $1)")).filter(Boolean);
/** Las quejas de siempre, sin las órdenes que habría que escribir. */
const paraLaVentana = (queja) => queja.replace(/ Escribe (?:nombre|cómo|solo|otro)\b.*$/, "").replace(/(?:: | )(?:recompra|fichas|vuelve|reparte|adios) [a-z0-9 ]+\.?$/, ".").replace(/ Si tienes más, corrige antes.*$/, " Si tienes más, toca tu sitio y corrige tus fichas.")
  .replace(/ Si fue con todo: .*$/, " Si fue con todo, dilo cuando le toque.").replace(/: Enter = .*$/, ".")
  .replace(/, quita esa jugada con u; .*$/, ", pulsa Deshacer.").replace(/: quítala con «borra».*$/, ". Pulsa Deshacer si hace falta.");

export class Juego {
  /** `ahora` y `semilla` solo se dan en las pruebas. */
  constructor({ bot = cargarBot(), disco = new Disco(), ahora = Date.now, semilla } = {}) {
    Object.assign(this, { bot, disco, ahora, semilla, n: 1, partida: null, oferta: null, nota: [], aviso: null });
    this.antes = leerUltimaMesa(disco);
    try {
      const ultima = Partida.ultima(this);
      if (ultima && !ultima.partida.acabada) this.oferta = ultima;
    } catch (error) {
      if (!(error instanceof ErrorDeMesa)) this.disco.error(error, "(al abrir)", null);
      this.aviso = "La partida de antes no la puedo abrir: se guardó con otra versión del programa.";
    }
  }

  get ventana() { return this.partida.ventana; }

  vista() { return mirar(this); }

  /** Hace lo que pide un botón. Devuelve { bien, error?, vista }. Un error no cambia nada. */
  pedir({ haz, n, ...lo } = {}) {
    // Un segundo clic que iba para la pregunta de antes no vale para esta.
    if (n !== undefined && n !== this.n) return { bien: true, tarde: true, vista: this.vista() };
    try {
      if (!Object.hasOwn(HAZ, haz)) no("No sé hacer eso.");
      if (!DE_FUERA.has(haz) && !this.partida) no("Primero hay que empezar una partida.");
      HAZ[haz](this, lo);
      this.recordarMesa();
      this.aviso = null;
      this.n++;
      return { bien: true, vista: this.vista() };
    } catch (error) {
      if (error instanceof Queja || error instanceof ErrorDeMesa) return { bien: false, error: error.message, vista: this.vista() };
      const fallo = error instanceof FalloInterno ? error : { causa: error, linea: JSON.stringify({ haz, ...lo }), estado: null };
      this.disco.error(fallo.causa, fallo.linea, fallo.estado);
      return { bien: false, error: NOTA_DE_FALLO, vista: this.vista() };
    }
  }

  /** Lo mismo que una línea escrita: se apunta entera o nada, se guarda y se puede deshacer. */
  apuntar(etiqueta, haz) {
    const { ventana } = this;
    let dice;
    ventana.leer = () => {
      haz(ventana);
      // Los avisos que valen para toda la partida salen con el primer consejo y ya no más.
      const { s, v } = ventana;
      if (s.falta === "accion" && s.meToca) for (const { codigo } of avisosDeMesa(s)) v.dichos[codigo] = true;
    };
    // El punto de delante es para que «u…» no se lea nunca como la orden de deshacer.
    try { dice = this.partida.entrada(`· ${etiqueta}`); } finally { delete ventana.leer; }
    const queja = /^No apunté nada\. (.*)$/s.exec(dice[0] ?? "");
    if (queja) no(paraLaVentana(queja[1]));
    this.nota = limpiarDicho(dice);
  }

  recordarMesa() {
    const mesa = this.partida?.ventana.v.deSalida;
    if (!mesa || JSON.stringify(mesa) === JSON.stringify(this.antes)) return;
    this.antes = structuredClone(mesa);
    this.disco.escribir(ULTIMA_MESA, (donde) => writeFileSync(donde, `${JSON.stringify(mesa)}\n`));
  }

  /** Comprueba que se contesta a lo que se está preguntando. */
  espero(...tipos) { if (!tipos.includes(quePregunta(this).tipo)) no("Eso ahora no toca."); }

  /** El asiento de alguien de la mesa, y cómo lo escribiría el dueño. */
  persona(asiento) {
    const una = this.ventana.gente().find((p) => p.asiento === asiento) ?? no("En ese sitio no hay nadie.");
    return { ...una, yo: asiento === this.ventana.yo, dicho: asiento === this.ventana.yo ? "Tú" : una.nombre };
  }
  /** Una orden de la ventana de texto dicha de una persona. */
  orden(etiqueta, cual, asiento, resto = "") {
    const { frase } = this.persona(asiento);
    this.apuntar(etiqueta, (t) => ORDEN[cual](t, `${frase} ${resto}`.trim()));
  }
}

/** Alguien perdió todas sus fichas en una mano que no vi: pasan a los que la ganaron. Las de ellos quedan a ojo. */
function quebrar(t, asiento, ganan) {
  const { asientos } = t.s, { nombre, fichas } = asientos[asiento], parte = Math.floor(fichas / Math.max(1, ganan.length));
  t.ponerFichas(asiento, 0);
  ganan.forEach((i, k) => t.ponerFichas(i, asientos[i].fichas + parte + (k === 0 ? fichas - parte * ganan.length : 0)));
  t.v.aprox = t.v.aprox.filter((n) => n !== nombre);
  t.aOjo(ganan.map((i) => asientos[i].nombre));
  t.v.deAntes = null;
  t.di(`${nombre} se quedó sin fichas${ganan.length > 0 ? `: ${ganan.length > 1 ? "se las llevan" : ganan[0] === t.yo ? "te las llevas" : "se las lleva"} ${ganan.length === 1 && ganan[0] === t.yo ? "tú" : t.nombres(ganan)}` : ""}.`);
}

/** Si me levanto yo, al volver basta con decir quién reparte y corregir las fichas. */
const noSoyYo = (j, asiento) => { if (asiento === j.ventana.yo) no("Si te levantas tú, no apuntes nada. Al volver, toca a quien reparte y corrige las fichas."); };

/** Cierra una mano que ya no jugaba. Como no vi el final, después se pregunta si alguien perdió ahí todas sus fichas. */
function cerrarSinVer(t, ganan = null) {
  const { asientos, numero } = t.s, vivos = asientos.filter((a) => a?.estado === "juega" || a?.estado === "todo dentro").map((a) => a.nombre);
  t.cerrarSinVer(ganan);
  t.v.sinFichas = { mano: numero, ganan: (ganan ?? []).map((i) => asientos[i].nombre), supone: t.v.deAntes?.supuesto ?? null, pueden: vivos };
}

const DE_FUERA = new Set(["seguir", "otra", "nueva", "volver"]);

const HAZ = {
  // --- Abrir y empezar ---
  seguir(j) {
    if (!j.oferta) no("No hay ninguna partida a medias.");
    Object.assign(j, { partida: j.oferta.partida, oferta: null, nota: [] });
    j.ventana.ponerAlDia();
  },
  /** Deja a un lado la partida, para empezar otra. Se puede volver a ella hasta que la otra empiece. */
  otra(j) {
    if (j.partida) j.oferta = j.partida.acabada ? null : { partida: j.partida, fecha: null };
    Object.assign(j, { partida: null, nota: [], eligiendo: true });
  },
  volver(j) { j.eligiendo = false; },

  nueva(j, { yo, rivales, ciegas = [], ante = 0, premios = "dos", suben = { modo: "aviso" }, reparte = 0 }) {
    if (!Array.isArray(rivales) || rivales.length < 1 || rivales.length > 5) no("Pueden jugar de 2 a 6 personas, contándote a ti.");
    const nombres = [];
    for (const { nombre } of rivales) nombres.push(nombreBueno(nombre, nombres));
    const fichas = [entero(yo?.fichas, "Tus fichas"), ...rivales.map((r, i) => entero(r.fichas, `Las fichas de ${nombres[i]}`))], [chica, grande] = ciegasBuenas(...ciegas), premio = premiosDe(premios);
    if (!(Number.isInteger(reparte) && reparte >= 0 && reparte <= nombres.length)) no("Falta quién reparte.");
    const ventana = new Ventana({
      bot: j.bot, nombres, fichas, ciegas: [chica, grande], ante: entero(ante, "El ante", 0), premios: premio, suben: premio ? subenDe(suben) : {},
      reparte: reparte === 0 ? null : nombres[reparte - 1], semilla: j.semilla, minuto: reloj(j.ahora),
    });
    ventana.v.deSalida = { nombres, todas: deCasiTodos(fichas), chica, grande, ante, premios, modo: suben.modo ?? "aviso", cada: suben.cada ?? null };
    Object.assign(j, { partida: Partida.nueva(ventana, j.disco), oferta: null, nota: [], eligiendo: false });
  },

  deshacer(j) {
    if (j.ventana.fotos.length === 0) no("No hay nada que deshacer.");
    j.partida.entrada("u");
    j.nota = [];
  },

  // --- Las cartas ---
  cartas(j, { mias, mesa, tablero }) {
    const lista = mias ?? mesa ?? tablero;
    if (!Array.isArray(lista)) no("Faltan las cartas.");
    const cuales = lista.map(carta);
    if (new Set(cuales).size !== cuales.length) no("Hay una carta repetida.");
    if (mias) {
      if (mias.length !== 2) no("Tus cartas son dos.");
      return j.apuntar("tus cartas", (t) => {
        if (t.s.falta === "mano") {
          if (t.acabo()) no("La partida ya acabó.");
          t.repartir();
        }
        t.mesa.cartas({ mias: cuales });
      });
    }
    if (tablero) { // corregir las que ya hay
      if (cuales.length !== j.ventana.s.tablero.length) no("Toca tantas cartas como hay en la mesa.");
      return j.apuntar("cambiar las cartas de la mesa", (t) => t.mesa.cartas({ tablero: cuales }));
    }
    j.espero("cartas");
    if (!necesitaMesa(j.ventana.s)) no("Ahora no salen cartas.");
    j.apuntar(cuales.length === 3 ? "las tres cartas de la mesa" : "la carta de la mesa", (t) => t.mesa.cartas({ mesa: cuales }));
  },

  // --- Lo que hace cada uno ---
  /** `tipo`: retirarse, pasar, igualar, subir (con `a`) o todo (con `a` si no eran las que yo creía). */
  jugada(j, { tipo, a }) {
    j.espero("accion", "consejo");
    const { apuesta, maximo, meToca, turno, igualar } = j.ventana.s, { dicho } = j.persona(turno);
    if (a !== undefined) entero(a, "La cantidad");
    if (tipo === "subir") {
      if (a === undefined) no("Falta la cantidad.");
      if (a < apuesta && a !== maximo) no(`Hay que igualar ${miles(apuesta)}, y ${miles(a)} es menos. Escribe cuánto ${meToca ? "tienes" : "tiene"} delante en total.`);
      if (a > maximo && meToca) no(`Tú llegas a ${miles(maximo)} como mucho. Si tienes más, toca tu sitio y corrige tus fichas.`);
      return j.apuntar(`${dicho}: ${apuesta === 0 ? "apuesta" : "sube a"} ${miles(a)}`, (t) => t.cantidad(a));
    }
    if (tipo === "pasar" && igualar > 0) no("No se puede pasar: hay una apuesta.");
    // Más de las que yo creía: antes de darlas por buenas se pregunta, por si sobra un cero.
    if (tipo === "todo" && a > maximo && !meToca) return j.apuntar(`${dicho}: con todo, ${miles(a)}`, (t) => t.cantidad(a));
    const que = { retirarse: "se retira", pasar: "pasa", igualar: "iguala", todo: "con todo" }[tipo] ?? no("No sé qué jugada es esa.");
    j.apuntar(`${dicho}: ${meToca && tipo === "retirarse" ? "te retiras" : que}`, (t) => t.hace(tipo, tipo === "todo" ? a : undefined));
  },
  hecho(j) {
    j.espero("consejo");
    j.apuntar(`Tú: ${j.ventana.mesa.consejo().elegida.texto.toLowerCase()}`, (t) => t.hazlo());
  },
  todos(j) {
    j.espero("accion");
    const { todos } = j.vista().pregunta;
    j.apuntar(todos ? todos.texto.replace("hasta mí", "hasta ti").toLowerCase() : "los demás no van", (t) => t.pasanTodos());
  },
  /** Le toca a ese: los de antes pasaron o se retiraron. */
  hasta(j, { asiento }) {
    j.espero("accion");
    const { dicho } = j.persona(asiento);
    if (j.ventana.ausente(asiento)) no(`${dicho} no está. Si ya volvió, apúntalo antes.`);
    j.apuntar(`nadie hasta ${dicho}`, (t) => t.irHasta(asiento));
  },
  noVi(j) {
    j.espero("accion");
    const { meToca, turno } = j.ventana.s;
    if (meToca) no("Eso solo vale para los demás.");
    j.apuntar(`${j.persona(turno).dicho}: subió, no viste cuánto`, (t) => {
      t.v.pregunta = { que: "sin ver", texto: "" };
      t.responder("");
    });
  },
  /** Puso más de lo que yo creía que tenía: fue con todo, o le quedan `quedan`. */
  tenia(j, { quedan = null }) {
    j.espero("tenia");
    if (quedan !== null) entero(quedan, "Las fichas que le quedan");
    j.apuntar(quedan === null ? "fue con todo" : `le quedan ${miles(quedan)}`, (t) => t.responder(quedan === null ? "" : String(quedan)));
  },
  /** Me equivoqué al escribirlo: como si no lo hubiera puesto. */
  equivoque(j) {
    j.espero("tenia");
    while (j.ventana.v.pregunta) j.partida.entrada("u");
    j.nota = [];
  },

  // --- Quién ganó ---
  gana(j, { quienes }) {
    j.espero("ganador");
    if (!Array.isArray(quienes) || quienes.length === 0) no("Toca a quien ganó.");
    const { opciones } = quePregunta(j);
    if (quienes.some((i) => !opciones.includes(i))) no("Esa persona ya no estaba en la mano.");
    const solo = quienes.length === 1, dicho = solo && quienes[0] === j.ventana.yo ? "ganaste tú" : `${solo ? "ganó" : "ganaron"} ${junta(quienes.map((i) => (i === j.ventana.yo ? "tú" : j.persona(i).dicho)))}`;
    j.apuntar(dicho, (t) => (t.s.falta === "resultado" ? t.gana(quienes) : cerrarSinVer(t, quienes)));
  },
  noViQuien(j) {
    j.espero("ganador");
    if (!quePregunta(j).noVi) no("Tú estabas en ese bote: hace falta saber quién ganó.");
    j.apuntar("no viste quién ganó", (t) => cerrarSinVer(t));
  },
  /** Ya no juego esta mano, pero quiero seguir apuntando lo que hacen. Se guarda con la partida y se deshace como lo demás. */
  seguirApuntando(j, { si = true }) {
    const { s } = j.ventana;
    if (s.falta === "mano" || s.falta === "resultado" || j.ventana.sigo()) no("Eso ahora no toca.");
    j.apuntar(si ? "seguir apuntando" : "dejar de apuntar", (t) => { t.v.apuntando = si ? s.numero : null; });
  },
  /** La respuesta a «¿Alguien se quedó sin fichas?»: esa persona, o nadie (más). */
  sinFichas(j, { asiento = null }) {
    j.espero("sinFichas");
    if (asiento === null) return j.apuntar(`nadie${j.ventana.v.sinFichas.van ? " más" : ""} se quedó sin fichas`, (t) => { t.v.sinFichas = null; });
    const { opciones } = quePregunta(j), { dicho } = j.persona(asiento);
    if (!opciones.includes(asiento)) no("Esa persona no pudo quedarse sin fichas en esa mano.");
    j.apuntar(`${dicho} se quedó sin fichas`, (t) => {
      const { ganan, pueden, supone } = sinFichasDe(t);
      quebrar(t, asiento, ganan.length > 0 ? ganan : [supone, ...pueden].filter((i) => i !== null && i !== asiento).slice(0, 1));
      t.v.sinFichas.van = true;
    });
  },

  // --- La gente ---
  /** Las que le quedan delante, sin contar lo que ya puso. */
  fichas(j, { asiento, fichas }) {
    const { dicho, estado, nombre } = j.persona(asiento), viene = laQueSePinta(j.ventana)?.[1].asientos[asiento]?.enElBote ?? 0;
    entero(fichas, "Las fichas", 0);
    if (estado === "todo dentro") no(`${dicho} ya ${asiento === j.ventana.yo ? "fuiste" : "fue"} con todo. Si no fue así, pulsa Deshacer; si las cuentas no salen, corrígelas cuando acabe la mano.`);
    if (estado === "juega" && fichas === 0) no("A media mano nadie que siga tiene 0. Si fue con todo, dilo cuando le toque.");
    // Solo las suyas: si con eso no salen las cuentas, se dice en la mesa, y no se le cambian a nadie más.
    j.apuntar(`${dicho}: ${miles(fichas)} fichas`, (t) => {
      t.ponerFichas(asiento, fichas + viene);
      Object.assign(t.v, { aprox: t.v.aprox.filter((n) => n !== nombre), deAntes: null });
      if (!t.s.torneo) t.v.total = t.suma();
      t.di(`${dicho}: ${miles(fichas)} fichas.`);
    });
  },
  /** Las de todos, contadas entre mano y mano: [asiento, fichas] de cada uno. `asi`: valen aunque no sumen lo de antes. */
  contar(j, { fichas, asi = false }) {
    const t = j.ventana, { torneo } = t.s, hay = t.gente();
    if (t.s.falta !== "mano") no("Eso se puede cuando acabe esta mano.");
    const bien = Array.isArray(fichas) && fichas.length === hay.length && hay.every((p) => fichas.filter((f) => Array.isArray(f) && f[0] === p.asiento).length === 1);
    if (!bien) no("Faltan las fichas de alguien.");
    for (const [i, n] of fichas) entero(n, i === t.yo ? "Tus fichas" : `Las fichas de ${j.persona(i).nombre}`, 0);
    const suma = fichas.reduce((a, [, n]) => a + n, 0), falta = t.v.total - suma;
    if (suma === 0) no("Alguien tiene que tener fichas.");
    if (torneo && falta !== 0 && asi !== true) no(`Suman ${miles(suma)} y deberían ser ${miles(t.v.total)}: ${falta > 0 ? "faltan" : "sobran"} ${miles(Math.abs(falta))}.`);
    j.apuntar("contar las fichas de todos", () => {
      for (const [i, n] of fichas) if (n !== t.s.asientos[i].fichas) t.ponerFichas(i, n);
      Object.assign(t.v, { aprox: [], deAntes: null, sinFichas: null, total: suma });
      t.di("Fichas contadas.");
    });
  },
  /** Alguien se quedó sin fichas y no me enteré. `gana`: quién se las llevó, o null si no se sabe. */
  quiebra(j, { asiento, gana = null, seVa = false }) {
    const { dicho, fichas, nombre } = j.persona(asiento), t = j.ventana;
    if (t.s.falta !== "mano") no("Eso se puede cuando acabe esta mano.");
    if (asiento === t.yo) no("Si te quedaste sin fichas tú, corrige tus fichas: 0.");
    if (gana !== null && (gana === asiento || !(j.persona(gana).fichas > 0))) no("Elige a alguien que tenga fichas.");
    j.apuntar(`${dicho} se quedó sin fichas`, () => {
      if (fichas > 0) quebrar(t, asiento, gana === null ? [] : [gana]);
      if (!t.s.torneo) t.v.total = t.suma();
      if (seVa) ORDEN.adios(t, t.gente().find((p) => p.nombre === nombre).frase);
    });
  },
  recompra(j, { asiento, fichas }) {
    const { dicho, estado } = j.persona(asiento);
    if (estado === "juega" || estado === "todo dentro") no("Eso se puede cuando acabe esta mano.");
    j.orden(`${dicho}: recompra ${miles(entero(fichas, "Las fichas"))}`, "recompra", asiento, String(fichas));
  },
  reparte(j, { asiento }) {
    if (j.ventana.hayJugadas()) no("Eso se cambia al empezar la mano. Pulsa Deshacer hasta el principio, o hazlo en la siguiente.");
    j.orden(`reparte ${j.persona(asiento).dicho}`, "reparte", asiento);
  },
  levanta(j, { asiento }) { noSoyYo(j, asiento); j.orden(`${j.persona(asiento).dicho} se levantó`, "levanta", asiento); },
  vuelve(j, { asiento }) { noSoyYo(j, asiento); j.orden(`${j.persona(asiento).dicho} volvió`, "vuelve", asiento); },
  adios(j, { asiento }) {
    if (j.ventana.s.falta !== "mano") no("Eso se puede cuando acabe esta mano.");
    if (asiento === j.ventana.yo) no("Si te vas tú, cierra la ventana. La partida queda guardada.");
    j.orden(`${j.persona(asiento).dicho} se fue`, "adios", asiento);
  },
  /** Alguien nuevo, a la izquierda de `detras`. */
  llega(j, { nombre, fichas, detras }) {
    const t = j.ventana;
    if (t.s.falta !== "mano") no("Eso se puede cuando acabe esta mano.");
    const bueno = nombreBueno(nombre, t.gente().map((p) => p.nombre));
    entero(fichas, "Sus fichas");
    j.persona(detras);
    j.apuntar(`llega ${bueno}`, () => {
      const donde = t.hueco(detras);
      t.mesa.sentar(donde, { nombre: bueno, fichas });
      t.ponerClaves();
      t.v.total += fichas;
      const { deSalida } = t.v;
      if (deSalida) {
        const estan = t.gente().map((p) => p.nombre), nombres = [...deSalida.nombres, bueno];
        while (nombres.length > 5) nombres.splice(Math.max(0, nombres.findIndex((n) => !estan.includes(n))), 1);
        t.v.deSalida = { ...deSalida, nombres };
      }
      t.di(`${bueno} entra con ${miles(fichas)}.`);
    });
  },
  nombre(j, { asiento, nombre }) {
    const una = j.persona(asiento);
    if (una.yo) no("Tu nombre no hace falta: siempre sales como Tú.");
    const bueno = nombreBueno(nombre, j.ventana.gente().filter((p) => p.asiento !== asiento).map((p) => p.nombre));
    if (bueno === una.nombre) return;
    j.apuntar(`${una.nombre} se llama ${bueno}`, (t) => {
      const cambia = (guardada) => {
        const copia = structuredClone(guardada);
        copia.personas[asiento].nombre = bueno;
        return copia;
      };
      const { v } = t, otro = (n) => (n === una.nombre ? bueno : n);
      t.mesa = abrirMesa(cambia(t.mesa.guardar()), { bot: t.bot });
      if (v.inicio) v.inicio = { ...v.inicio, mesa: cambia(v.inicio.mesa), reparte: otro(v.inicio.reparte) };
      Object.assign(v, { aprox: v.aprox.map(otro), ausentes: v.ausentes.map(otro), reparte: otro(v.reparte), deAntes: null });
      if (v.sinFichas) v.sinFichas = { ...v.sinFichas, ganan: v.sinFichas.ganan.map(otro), supone: otro(v.sinFichas.supone), pueden: v.sinFichas.pueden.map(otro) };
      if (v.deSalida) v.deSalida = { ...v.deSalida, nombres: v.deSalida.nombres.map(otro) };
      t.ponerClaves();
      t.di(`${una.nombre} ahora es ${bueno}.`);
    });
  },

  // --- Lo que se acordó ---
  ciegas(j, { chica, grande, ante }) {
    ciegasBuenas(chica, grande);
    entero(ante, "El ante", 0);
    const { v, s } = j.ventana, cambiaAnte = ante !== (v.ante ?? s.ante);
    j.apuntar(`ciegas ${miles(chica)}/${miles(grande)}`, (t) => ORDEN.ciegas(t, `${chica} ${grande}${cambiaAnte ? ` ${ante}` : ""}`));
  },
  subenYa(j) {
    const [chica, grande] = nivelDespues(j.ventana.ciegas()[1]);
    j.apuntar(`suben a ${miles(chica)}/${miles(grande)}`, (t) => ORDEN.suben(t, ""));
  },
  suben(j, { modo, cada }) {
    const como = subenDe({ modo, cada });
    if (!j.ventana.s.torneo) no("Sin torneo, las ciegas se cambian a mano.");
    j.apuntar("cuándo suben las ciegas", (t) => ORDEN.suben(t, como.minutos ? `${como.minutos} min` : como.manos ? `${como.manos} manos` : como.nunca ? "nunca" : "yo te aviso"));
  },
  premios(j, { premios }) {
    const lista = premiosDe(premios);
    j.apuntar("los premios", (t) => ORDEN.premios(t, lista ? lista.join(" ") : "sin torneo"));
  },
};

