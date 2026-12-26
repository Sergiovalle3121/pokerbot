// La partida vista desde la ventana con la mesa dibujada. Cada botón de la página llega aquí como una petición, y aquí se
// convierte en lo mismo que haría la ventana de texto: así las reglas, los avisos y lo que se guarda son los mismos.
import { nivelDespues } from "./cuentas.mjs";
import { Disco } from "./disco.mjs";
import { soloLetras } from "./lengua.mjs";
import { ErrorDeMesa, abrirMesa, cargarBot, carta } from "./nucleo.mjs";
import { ORDEN } from "./ordenes.mjs";
import { Partida, reloj } from "./partida.mjs";
import { Queja, junta, miles, no } from "./texto.mjs";
import { FalloInterno, Ventana } from "./ventana.mjs";
import { mirar, necesitaMesa, quePregunta } from "./vista.mjs";

const LO_MAS = 9_999_999;
const PREMIOS = { dos: [65, 35], uno: [100], tres: [50, 30, 20], sin: null };
const NOTA_DE_FALLO = "Algo falló por dentro y no apunté nada. Prueba otra vez.";

const entero = (n, que, menos = 1) => (Number.isInteger(n) && n >= menos && n <= LO_MAS ? n : no(`${que}: escribe un número entero${menos > 0 ? " mayor que cero" : ""}.`));

/** Un nombre que se pueda usar. `otros`: los que ya hay. */
function nombreBueno(crudo, otros) {
  const nombre = String(crudo ?? "").replace(/[\u0000-\u001f\u007f<>]/g, " ").normalize("NFC").trim().replace(/\s+/g, " ").slice(0, 16).trim(), limpio = soloLetras(nombre);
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

// --- Lo que dice la ventana de texto, sin lo que solo vale para quien escribe --------------------------

const SOBRAN = /^(?:>>| {3}|Mano \d+ · |Tus cartas: |(?:Flop|Turn|River): |Botes: |Cambian los nombres|Ya pasaron |Te quedaste sin|Se acabó|No queda nadie|Falta gente|Suben las ciegas)/;
const limpiarDicho = (dice) => dice.filter((linea) => !SOBRAN.test(linea)).flatMap((linea) => (/ \([+−][\d,]+\)/.test(linea) ? linea.split(" · ") : [linea])).map((linea) => linea
  .replace(/^Ojo: (.)/, (_, letra) => letra.toUpperCase()).replace(/ Si no: gano .*$/, "").replace(/\. Si recompra: .*$/, ".").replace(/, hasta que escribas: .*$/, ".").replace(/ Cuando suban, escribe.*$/, "")
  .replace(/^Cuando suban, escribe.*$/, "Cuando suban, cámbialas tú.").replace(/ \((?:yo te dije: )([^)]*\)?)\)/, " (yo te dije: $1)")).filter(Boolean);
/** Las quejas de siempre, sin las órdenes que habría que escribir. */
const paraLaVentana = (queja) => queja.replace(/ Escribe (?:nombre|cómo|solo|otro)\b.*$/, "").replace(/(?:: | )(?:recompra|fichas|vuelve|reparte|adios) [a-z0-9 ]+\.?$/, ".").replace(/ Si tienes más, corrige antes.*$/, " Si tienes más, toca tu sitio y corrige tus fichas.")
  .replace(/, quita esa jugada con u; .*$/, ", pulsa Deshacer.").replace(/: quítala con «borra».*$/, ". Pulsa Deshacer si hace falta.");

export class Juego {
  /** `ahora` y `semilla` solo se dan en las pruebas. */
  constructor({ bot = cargarBot(), disco = new Disco(), ahora = Date.now, semilla } = {}) {
    Object.assign(this, { bot, disco, ahora, semilla, n: 1, partida: null, oferta: null, nota: [], aviso: null });
    this.apuntando = false; // ya no juego esta mano, pero quiero seguir apuntando lo que hacen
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
    const { ventana } = this, mano = ventana.s.numero;
    let dice;
    ventana.leer = () => haz(ventana);
    // El punto de delante es para que «u…» no se lea nunca como la orden de deshacer.
    try { dice = this.partida.entrada(`· ${etiqueta}`); } finally { delete ventana.leer; }
    const queja = /^No apunté nada\. (.*)$/s.exec(dice[0] ?? "");
    if (queja) no(paraLaVentana(queja[1]));
    this.nota = limpiarDicho(dice);
    if (ventana.s.falta === "mano" || ventana.s.numero !== mano) this.apuntando = false;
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

const DE_FUERA = new Set(["seguir", "otra", "nueva", "volver"]);

const HAZ = {
  // --- Abrir y empezar ---
  seguir(j) {
    if (!j.oferta) no("No hay ninguna partida a medias.");
    Object.assign(j, { partida: j.oferta.partida, oferta: null, nota: [], apuntando: false });
    j.ventana.ponerAlDia();
  },
  /** Deja a un lado la partida, para empezar otra. Se puede volver a ella hasta que la otra empiece. */
  otra(j) {
    if (j.partida) j.oferta = j.partida.acabada ? null : { partida: j.partida, fecha: null };
    Object.assign(j, { partida: null, nota: [], apuntando: false, eligiendo: true });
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
    Object.assign(j, { partida: Partida.nueva(ventana, j.disco), oferta: null, nota: [], apuntando: false, eligiendo: false });
  },

  deshacer(j) {
    if (j.ventana.fotos.length === 0) no("No hay nada que deshacer.");
    j.partida.entrada("u");
    Object.assign(j, { nota: [], apuntando: false });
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

  // --- Quién ganó ---
  gana(j, { quienes }) {
    j.espero("ganador");
    if (!Array.isArray(quienes) || quienes.length === 0) no("Toca a quien ganó.");
    const { opciones } = quePregunta(j);
    if (quienes.some((i) => !opciones.includes(i))) no("Esa persona ya no estaba en la mano.");
    const solo = quienes.length === 1, dicho = solo && quienes[0] === j.ventana.yo ? "ganaste tú" : `${solo ? "ganó" : "ganaron"} ${junta(quienes.map((i) => j.persona(i).dicho))}`;
    j.apuntar(dicho, (t) => (t.s.falta === "resultado" ? t.gana(quienes) : t.cerrarSinVer(quienes)));
  },
  noViQuien(j) {
    j.espero("ganador");
    if (!quePregunta(j).noVi) no("Tú estabas en ese bote: hace falta saber quién ganó.");
    j.apuntar("no viste quién ganó", (t) => t.cerrarSinVer());
  },
  seguirApuntando(j, { si = true }) { j.apuntando = Boolean(si); },

  // --- La gente ---
  /** Las que le quedan delante, sin contar lo que ya puso. */
  fichas(j, { asiento, fichas }) {
    const { dicho } = j.persona(asiento), t = j.ventana, viene = t.s.falta === "mano" ? t.laQueViene()?.[1].asientos[asiento]?.enElBote ?? 0 : 0;
    j.orden(`${dicho}: ${miles(entero(fichas, "Las fichas", 0))} fichas`, "fichas", asiento, String(fichas + viene));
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
  levanta(j, { asiento }) { j.orden(`${j.persona(asiento).dicho} se levantó`, "levanta", asiento); },
  vuelve(j, { asiento }) { j.orden(`${j.persona(asiento).dicho} volvió`, "vuelve", asiento); },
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
      t.di(`${bueno} entra con ${miles(fichas)}.`);
    });
  },
  nombre(j, { asiento, nombre }) {
    const una = j.persona(asiento);
    if (una.yo) no("Tú eres «Tú».");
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

