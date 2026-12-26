// Una partida vista desde la ventana: entra una línea de las que escribe el dueño y salen las que hay que enseñar.
// No lee el teclado ni escribe en el disco, y no calcula póquer: eso lo hace el núcleo. Cómo se lee cada palabra está en
// lengua.mjs; las órdenes, en ordenes.mjs; y cómo se dice un consejo, en respuesta.mjs.
import { ErrorDeMesa, abrirMesa, nombreDeCarta, nuevaMesa } from "./nucleo.mjs";
import { nivelDespues, nivelesDe, repartirBotes } from "./cuentas.mjs";
import { claves, leerCartas, leerJugada, leerNombre, leerNumero, leerOrden, limpiar, soloLetras } from "./lengua.mjs";
import { ORDEN } from "./ordenes.mjs";
import { avisoDe, decirJugada, lineasDelConsejo, porQue } from "./respuesta.mjs";
import { Queja, conSuNombre, cuantos, dibujar, junta, mayuscula, miles, no } from "./texto.mjs";

const SEIS = [0, 1, 2, 3, 4, 5];
const FICHAS_DE_MESA = [5000, 1000, 500, 100, 50, 25, 10, 5, 1];
/** Cuántas cartas salen en cada calle, y cuántas tiene que haber antes en la mesa. */
const CARTAS_DE = { flop: 3, turn: 1, river: 1 }, ANTES_DE = { flop: 0, turn: 3, river: 4 };
/** Desde cada calle, cuántas cartas de la mesa vendrían después. */
const VENDRIAN = { preflop: 3, flop: 1, turn: 1, river: 0 };
const ENTRE = /^(?:[ ,;:>/]|y )+/;
const ROTULO = /^(?:(?:mis |tus |las )?cartas?(?: son)?|tengo|(?:el |la )?(?:flop|turn|river)(?: es)?)[ :]+/;
// eslint-disable-next-line no-control-regex -- se buscan a propósito
const RARAS = /[\u0000-\u0008\u000e-\u001f\u007f]/;
const VER = ["mesa", "porque", "ayuda"];
const NO_ESTA = "(no está)";
const EN_PLURAL = { "se retira": "se retiran", pasa: "pasan" };
const LO_MIO = { "se retira": "te retiras", pasa: "pasas", iguala: "igualas", apuesta: "apuestas", "sube a": "subes a", "va con todo:": "vas con todo:" };
const SOBRA = "Esta era una mano suelta: escribe fin para volver, o pregunta para otra.";
const FALTA_UN_BOTE = "Falta quién ganó este otro bote. Si no lo viste, di uno y después corrige con fichas.";
const TE_TOCA = "Enter = hiciste lo que te dije; si no, p, v o una cantidad.";

/** Un fallo del programa, no del dueño. La partida queda como estaba antes de esa línea. */
export class FalloInterno extends Error {
  constructor(causa, linea, estado) {
    super(causa?.message ?? String(causa));
    Object.assign(this, { causa, linea, estado });
  }
}

/** Lo que lleva la ventana y no el núcleo. Se guarda en el disco con la mesa. */
const cosasVacias = () => ({
  claves: {}, // asiento → nombre corto
  aprox: [], ausentes: [], // nombres: quiénes tienen las fichas a ojo (~) y quiénes se levantaron
  total: 0, // cuántas fichas hay en la mesa
  ficha: null, palos: null, // la ficha más chica, si la dijo; y de qué es la c: "español" o "ingles"
  ante: null, proximas: null, reparte: null, // lo pedido para la próxima mano: ante, ciegas y quién reparte
  reloj: null, // si las ciegas suben por minutos: { cada, desde }
  inicio: null, // cómo estaba todo antes de repartir esta mano, para poder quitarla entera
  anunciada: 0, // la última mano que ya tuvo su encabezado
  pregunta: null, // lo que se le preguntó al dueño y falta por contestar
  ganan: null, // quién se llevó cada bote, mientras falte alguno
  deAntes: null, // la última mano sin acabar, por si llega «gano»
  dije: null, porque: null, // para qué decisión es el último consejo, y de dónde sale
  dichos: {}, // los avisos que ya salieron enteros
  lugar: null, // en qué lugar acabé el torneo
});

/** «As t», a la española, es el as de tréboles; a la inglesa, el de picas y alguien con todo. */
function sinDosAses(dicho) {
  if (/(?:^|[ ,])as t$/.test(dicho)) no("«as t» puede ser el as de tréboles, o el de picas y alguien con todo. Escribe at, o ap t.");
}

const momento = (s) => `${s.numero}/${s.historia.length}`;
const sigueVivo = (a) => a?.estado === "juega" || a?.estado === "todo dentro";

export class Ventana {
  /**
   * Una partida nueva. `nombres`: los demás, empezando por mi izquierda; yo no estoy en la lista. `fichas`: un número para
   * todos, o uno por persona y yo primero. `premios`: null es sin torneo. `suben`: { manos }, { minutos }, { nunca } o {}.
   * `reparte`: un nombre, o null si reparto yo. `minuto()` dice en qué minuto va la partida.
   */
  constructor({ bot, nombres, fichas, ciegas = [10, 20], ante = 0, premios = [65, 35], suben = {}, reparte = null, palos = null, semilla, minuto = () => 0 }) {
    this.preparar({ bot, semilla, minuto });
    this.mesa = nuevaMesa({
      bot, yo: 0, ciegas, ante, premios, niveles: premios ? nivelesDe(suben) : "nunca", boton: reparte ?? 0, ...this.conSemilla(),
      jugadores: ["Yo", ...nombres].map((nombre, i) => ({ nombre, fichas: Array.isArray(fichas) ? fichas[i] : fichas })),
    });
    this.v = { ...cosasVacias(), palos, reloj: premios && suben.minutos ? { cada: suben.minutos, desde: minuto() } : null };
    this.contar();
  }

  /** Abre lo que dio `guardar()`. `pila`: las líneas de antes, con cómo estaba todo antes de cada una, para poder deshacerlas. */
  static abrir({ bot, semilla, minuto = () => 0 }, { mesa, ventana }, pila = []) {
    const t = Object.create(Ventana.prototype);
    t.preparar({ bot, semilla, minuto });
    t.mesa = abrirMesa(mesa, { bot });
    t.v = { ...cosasVacias(), ...structuredClone(ventana) };
    t.fotos = pila.map(({ linea, estado }) => ({ linea, mesa: estado.mesa, v: estado.ventana, fuera: null }));
    return t;
  }

  /** Una mano suelta sin ninguna partida detrás: `pregunta 6 1500 25/50 2`. */
  static suelta({ bot, semilla, minuto = () => 0, palos = null }, resto) {
    const t = Object.create(Ventana.prototype);
    t.preparar({ bot, semilla, minuto });
    t.v = { ...cosasVacias(), palos };
    ORDEN.pregunta(t, resto);
    t.di(...t.cabecera());
    return t;
  }

  preparar(como) { Object.assign(this, como, { mesa: null, fotos: [], fuera: null, salida: [], eco: [], cambio: null, conNombre: false, pegado: false }); }
  conSemilla() { return this.semilla === undefined ? {} : { semilla: this.semilla }; }
  /** Al sentarse la gente: nombres cortos, cuántas fichas hay y a qué se redondea. */
  contar() {
    this.ponerClaves();
    this.v.total = this.suma();
    this.ponerFicha();
  }

  /** Lo que se escribe en el disco. Durante una mano suelta, la partida de verdad. */
  guardar() {
    const { mesa, v } = this.fuera ?? this;
    return { mesa: mesa.guardar(), ventana: v };
  }

  // --- Quién es quién -------------------------------------------------------------------------------

  get s() { return this.mesa.situacion(); }
  get yo() { return this.s.yo; }
  gente() {
    return this.s.asientos.filter(Boolean).map((a) => ({ ...a, limpio: soloLetras(a.nombre), frase: limpiar(a.nombre).replace(/[^a-z0-9 ]/g, "").trim(), clave: this.v.claves[a.asiento] }));
  }
  ponerClaves() {
    const hay = this.gente(), cortos = claves(hay.map((p) => p.nombre));
    this.v.claves = Object.fromEntries(hay.map((p, i) => [p.asiento, p.asiento === this.yo ? "yo" : cortos[i]]));
  }
  nombre(i) { return i === this.yo ? "tú" : this.s.asientos[i]?.nombre ?? "nadie"; }
  nombres(asientos) { return junta(asientos.map((i) => this.nombre(i))); }
  /** Lo que hay que escribir delante de la jugada de esa persona. Para mí, nada. */
  delante(i) { return i === this.yo ? "" : `${this.v.claves[i]} `; }
  suma() { return this.s.asientos.reduce((suma, a) => suma + (a ? a.fichas + (a.enElBote ?? 0) : 0), 0); }
  ausente(i) { return this.v.ausentes.includes(this.s.asientos[i]?.nombre); }
  /** ¿Sigo en la mano? */
  sigo() { return sigueVivo(this.s.asientos[this.yo]); }
  /** Los asientos con gente, empezando por mí. */
  enOrden() { return SEIS.map((k) => (this.yo + k) % 6).filter((i) => this.s.asientos[i]); }
  /** El nombre con que empieza el texto: [asiento, lo que sigue]. */
  quien(texto) {
    const hay = leerNombre(texto, this.gente());
    if (hay === "varios") no(`«${texto.split(" ")[0]}» puede ser más de una persona.`);
    if (!hay) no(`¿A quién? Escribe el nombre: ${this.gente().filter((p) => p.clave !== "yo").map((p) => p.clave).join(", ")}.`);
    return [hay[0], texto.slice(hay[1]).trim()];
  }

  // --- Una línea ------------------------------------------------------------------------------------

  di(...lineas) { this.salida.push(...lineas); }

  /** Una línea del dueño: se apunta entera o no se apunta nada. Devuelve lo que hay que enseñar, y en `cambio`, si hay que guardar. */
  entrada(linea) {
    const foto = { linea, mesa: this.mesa.guardar(), v: structuredClone(this.v), fuera: this.fuera }, fotos = [...this.fotos], antes = this.huella();
    Object.assign(this, { linea, salida: [], eco: [], cambio: null, conNombre: false });
    try {
      if (RARAS.test(linea)) no("Hay una tecla rara en esa línea. Escríbela otra vez.");
      const texto = limpiar(linea).trim(), orden = leerOrden(texto);
      if (orden?.[0] === "u") this.deshacer(orden[1]);
      else {
        this.leer(texto);
        this.volcar();
        if (this.huella() !== antes) this.seguir();
        // Entrar y salir de una mano suelta no es una línea de la partida.
        if (this.huella() !== antes && Boolean(this.fuera) === Boolean(foto.fuera)) {
          this.fotos.push(foto);
          this.cambio = { quita: 0 };
        }
      }
    } catch (error) {
      this.volver(foto);
      this.fotos = fotos;
      if (!(error instanceof Queja || error instanceof ErrorDeMesa)) throw new FalloInterno(error, linea, { mesa: foto.mesa, ventana: foto.v });
      this.salida = [`No apunté nada. ${error.message}`];
    }
    return this.salida;
  }
  huella() { return JSON.stringify([this.mesa.guardar(), this.v, Boolean(this.fuera)]); }
  volver({ mesa, v, fuera }) { Object.assign(this, { mesa: abrirMesa(mesa, { bot: this.bot }), v, fuera }); }

  deshacer(resto) {
    const cuantas = resto === "" ? 1 : /^\d+$/.test(resto) ? Number(resto) : 0, hay = this.fotos.length;
    if (cuantas === 0) no("Para quitar la última línea: u. Para quitar las tres últimas: u 3.");
    if (hay === 0) return this.di("No hay nada más que deshacer.");
    if (cuantas > hay) return this.di(`Solo puedo quitar ${cuantos(hay, "línea", "líneas")}: u ${hay}.`);
    const quitadas = this.fotos.splice(-cuantas);
    this.volver(quitadas[0]);
    this.cambio = { quita: cuantas };
    this.di(`Quitado: ${quitadas.map(({ linea }) => `«${linea.trim() || "Enter"}»`).join(", ")}.`);
    this.seguir();
  }

  /** Escribe lo que se acaba de apuntar: «Beto sube a 60 · Caro y Dani se retiran». */
  volcar() {
    const grupos = [];
    for (const una of this.eco) {
      const ultimo = grupos.at(-1);
      if (ultimo && EN_PLURAL[una.verbo] && ultimo.verbo === una.verbo && ultimo.cola === una.cola && ["", NO_ESTA].includes(una.cola) && ![una.quien, ultimo.quienes[0]].includes("tú")) ultimo.quienes.push(una.quien);
      else grupos.push({ quienes: [una.quien], verbo: una.verbo, cola: una.cola });
    }
    this.eco = [];
    if (grupos.length === 0) return;
    this.di(grupos.map(({ quienes, verbo, cola }) => {
      const dicho = quienes[0] === "tú" ? LO_MIO[verbo] : quienes.length > 1 ? EN_PLURAL[verbo] : verbo;
      return `${mayuscula(junta(quienes))} ${dicho}${cola ? ` ${quienes.length > 1 ? "(no están)" : cola}` : ""}`;
    }).join(" · "));
  }

  /** Lo que se enseña cuando algo ha cambiado: el encabezado de la mano que viene, los botes o el consejo. */
  seguir() {
    if (this.v.pregunta) return;
    if (this.s.falta === "terminar") this.terminar();
    const { falta, meToca, botes } = this.s;
    if (falta === "mano") this.di(...this.cabecera());
    else if (falta === "resultado" && botes.length > 1 && !this.v.ganan) {
      const deQuien = ({ quienes }) => (quienes.length === 1 ? `vuelve a ${quienes[0] === this.yo ? "ti" : this.nombre(quienes[0])}` : this.nombres(quienes));
      this.di(`Botes: ${botes.map((b, k) => `${k === 0 ? "principal" : `lateral${botes.length > 2 ? ` ${k}` : ""}`} ${miles(b.cantidad)} (${deQuien(b)})`).join(" · ")}`);
    } else if (falta === "accion" && meToca) this.aconsejar();
  }

  /** Al volver a abrir la partida: cómo va la mano y, si me toca, el mismo consejo. */
  ponerAlDia() {
    this.salida = [];
    const { falta, misCartas, tablero, bote } = this.s;
    if (falta !== "mano") {
      this.di(...this.titulo());
      if (misCartas) this.di(this.misCartas(misCartas));
      if (tablero.length > 0) this.di(this.laMesa(tablero, bote));
    }
    this.seguir();
    return this.salida;
  }

  // --- La pregunta y el encabezado ------------------------------------------------------------------

  /** Por qué no sigue la partida: "suelta" (acabó la mano suelta), "sin fichas" (yo), "solo" (los demás), o null. */
  acabo() {
    const { falta, numero, asientos } = this.s;
    if (falta !== "mano") return null;
    if (this.fuera) return numero > 0 ? "suelta" : null;
    if (!(asientos[this.yo].fichas > 0)) return "sin fichas";
    return asientos.filter((a) => a?.fichas > 0).length < 2 ? "solo" : null;
  }

  /** Lo que se le pregunta al dueño. */
  indicador() {
    const { falta, turno, torneo } = this.s, { pregunta } = this.v, acabo = this.acabo();
    if (pregunta) return `${pregunta.texto}> `;
    if (acabo) return acabo === "suelta" ? "fin para volver, o pregunta> " : torneo ? "nueva o fin> " : "recompra, nueva o fin> ";
    if (falta === "mano" || falta === "mis cartas") return "Tus cartas> ";
    if (falta === "resultado") {
      const faltan = this.porPagar();
      return `¿Quién ganó ${faltan.length > 1 ? "el bote de " : "los "}${miles(faltan[0].cantidad)}?> `;
    }
    if (!this.sigo()) return `${this.fuera ? "fin para volver" : "Tus cartas"} (o sigue: ${this.nombre(turno)})> `;
    if (falta !== "accion") return `${mayuscula(falta)}> `;
    return turno === this.yo ? "Tú (Enter = hecho)> " : `${this.nombre(turno)}> `;
  }

  /** Entre manos: la mano que viene, o por qué no hay. */
  cabecera() {
    const { asientos, torneo } = this.s, conFichas = asientos.filter((a) => a?.fichas > 0), acabo = this.acabo();
    if (acabo === "suelta") return ["Fin de la mano suelta."];
    if (acabo === "sin fichas") return [torneo ? `Te quedaste sin fichas: acabas en el lugar ${this.v.lugar ?? conFichas.length + 1}.` : "Te quedaste sin fichas. Si recompras: recompra yo 1000."];
    if (acabo === "solo") return [torneo ? "Se acabó: ganaste tú." : this.enOrden().length > 1 ? `No queda nadie más con fichas. Si alguien recompra: recompra ${this.v.claves[this.enOrden()[1]]} 1000.` : "No queda nadie más. Si llega alguien: llega eva 1000 detras de yo."];
    const viene = this.laQueViene();
    return viene ? this.anuncio(...viene) : ["Falta gente para la próxima mano."];
  }
  /** La mano que viene, repartida en una copia: lo que dice el núcleo y cómo queda la mesa. Null si no puede haberla. */
  laQueViene() {
    if (this.acabo() || SEIS.filter((i) => this.puedeJugar(i)).length < 2) return null;
    const copia = abrirMesa(this.mesa.guardar(), { bot: this.bot });
    return [copia.empezarMano(this.reparto()), copia.situacion()];
  }
  /** Las ciegas que se ven: las que pidió el dueño, las de esta mano o, entre manos, las de la que viene. */
  ciegas() {
    const { falta, ciegas } = this.s;
    return this.v.proximas ?? (falta === "mano" ? this.laQueViene()?.[0].ciegas : null) ?? ciegas;
  }
  /** El encabezado de la mano que se está jugando. */
  titulo() { const s = this.s; return this.anuncio({ numero: s.numero, ciegas: s.ciegas, subieron: false }, s); }
  /** «Mano 2 · ciegas 10/20 · reparte Ana…» y, si toca, que suben las ciegas. */
  anuncio({ numero, ciegas, subieron }, { boton, ante, asientos }) {
    const { v } = this, pone = (ciega) => this.nombre(asientos.findIndex((a) => a?.ciega === ciega)), sube = [];
    if (subieron && !v.proximas) sube.push(`Suben las ciegas: ${ciegas.map(miles).join("/")}.`);
    if (v.reloj && this.minuto() - v.reloj.desde >= v.reloj.cada) sube.push(`Ya pasaron ${v.reloj.cada} minutos con estas ciegas. Cuando suban, escribe: suben.`);
    v.anunciada = numero;
    return [...sube, `Mano ${numero} · ciegas ${ciegas.map(miles).join("/")}${ante > 0 ? ` y ante ${miles(ante)}` : ""} · ${boton === this.yo ? "repartes tú" : `reparte ${this.nombre(boton)}`} · chica ${pone("pequeña")}, grande ${pone("grande")}`];
  }
  misCartas(cartas) { return `Tus cartas: ${cartas.map(conSuNombre).join(" · ")}`; }
  laMesa(tablero, bote) { return `${{ 3: "Flop", 4: "Turn", 5: "River" }[tablero.length]}: ${tablero.map(dibujar).join(" ")} · bote ${miles(bote)}`; }

  // --- Leer una línea, trozo a trozo ----------------------------------------------------------------

  leer(texto) {
    const orden = leerOrden(texto);
    // Con una pregunta pendiente solo valen la respuesta y lo que no cambia nada.
    if (this.v.pregunta && !VER.includes(orden?.[0])) return this.responder(texto);
    if (texto === "") return this.nada();
    if (orden) return ORDEN[orden[0]](this, orden[1]);
    this.leerTrozos(texto);
  }

  /** Solo Enter: hice lo que me dijiste. Si no me toca, qué falta. */
  nada() {
    const { falta, meToca, turno } = this.s, acabo = this.acabo();
    if (acabo === "suelta") return this.di(SOBRA);
    if (falta === "mano") return this.di(...this.cabecera());
    if (falta === "mis cartas") no("Te toca: dime tus dos cartas.");
    if (falta === "accion" && meToca) return this.hazlo();
    if (falta === "resultado") {
      if (this.porPagar()[0].quienes.includes(this.yo)) no("Tú estabas en ese bote: dime quién ganó (yo, o su nombre; si se repartió, los dos nombres).");
      if (this.v.ganan) no(FALTA_UN_BOTE);
      return this.cerrarSinVer();
    }
    if (!this.sigo()) no(this.fuera ? SOBRA : "Escribe tus cartas de la mano siguiente, o quién ganó esta: gano y el nombre.");
    no(falta === "accion" ? `Falta ${this.nombre(turno)}: p pasa, v iguala, un número sube, punto pasan todos.` : `Falta el ${falta}.`);
  }

  /** Con `seguido`, esto es lo que quedaba de otra línea. */
  leerTrozos(texto, seguido = false) {
    let resto = texto;
    for (let algo = seguido; ; algo = true) {
      const sin = resto.replace(ENTRE, "");
      this.pegado = algo && sin === resto; // la segunda letra de «pp60», y no la p de «p60»
      resto = sin;
      if (resto === "") return;
      const { falta, meToca } = this.s;
      // «be60 .» cuando ya no falta nadie antes que yo: el punto no hace nada, y nunca empieza la mano siguiente.
      if (algo && resto[0] === "." && (falta !== "accion" || meToca)) {
        resto = resto.replace(/^\.+/, "");
        continue;
      }
      resto = this.trozo(resto);
      this.solas();
      if (this.v.pregunta) {
        this.v.pregunta.resto = resto;
        return;
      }
      if (this.s.falta === "terminar") this.terminar(); // lo que siga en la línea ya es de la mano siguiente
    }
  }

  /** Lee lo que haya al principio, lo apunta y devuelve lo que falta por leer. */
  trozo(texto) {
    const { falta } = this.s, acabo = this.acabo();
    if (acabo) no(acabo === "suelta" ? SOBRA : this.cabecera().at(-1));
    // Donde solo caben cartas se pueden separar, «10 p»; donde alguien puede apostar, no: sería 10 y pasa.
    const soloCartas = falta === "mano" || falta === "mis cartas" || (falta in CARTAS_DE && this.sigo());
    const como = { ingles: this.v.palos === "ingles", pegadas: !soloCartas }, sinRotulo = texto.replace(ROTULO, "");
    if (leerCartas(sinRotulo, como).cartas.length > 0) texto = sinRotulo; // «flop: jp 7d 2t»
    const leidas = leerCartas(texto, como);
    if (falta === "resultado") return this.leerGana(texto, leidas);
    return this.leerMisCartas(texto, leidas) ?? this.leerDeLaMesa(texto, leidas) ?? this.leerJugadas(texto, leidas);
  }

  /** Mis dos cartas: al empezar la mano, antes de que me toque o, si ya no sigo en esta, las de la siguiente. */
  leerMisCartas(texto, { cartas, fin, palos }) {
    const { falta, calle, misCartas } = this.s, faltan = falta === "mano" || falta === "mis cartas" || (calle === "preflop" && !misCartas);
    const deLaSiguiente = !faltan && !this.sigo() && cartas.length === 2;
    if (cartas.length === 0 || !(faltan || deLaSiguiente)) {
      if (falta === "mis cartas") no("Te toca: dime tus dos cartas. Por ejemplo: ac 10p (as de corazones y diez de picas).");
      return null;
    }
    const mias = cartas.slice(0, 2);
    if (mias.length === 1) no(`Leo una sola carta, ${dibujar(mias[0])}. Escribe las dos.`);
    if (mias[0] === mias[1]) no(`Las dos cartas son la misma: ${nombreDeCarta(mias[0])}.`);
    if (!this.v.palos && ["c", "h"].every((p) => palos.slice(0, 2).includes(p))) no("Escribiste una c y una h. ¿La c es de corazones, o de clubs (tréboles)? Escribe «palos español» o «palos ingles», y repite.");
    if (deLaSiguiente) {
      if (this.fuera) no(SOBRA);
      if (/^t[tp][ ,]*t[tp]$/.test(texto.slice(0, fin[1]))) no("Eso pueden ser dos dieces o cuatro jugadas. Las cartas, con el número: 10t 10p. Las jugadas, separadas: t t t p.");
      this.cerrarSinVer();
    }
    sinDosAses(texto.slice(0, fin[1]));
    if (this.s.falta === "mano") this.repartir();
    this.mesa.cartas({ mias });
    this.di(this.misCartas(mias));
    return texto.slice(fin[1]);
  }

  /** Las cartas de la mesa, cuando tocan. Si ya no sigo en la mano no hacen falta, pero se apuntan si las escribe. */
  leerDeLaMesa(texto, { cartas, fin }) {
    const { falta, tablero, bote } = this.s, n = CARTAS_DE[falta];
    if (!n || (cartas.length === 0 && !this.sigo())) return null;
    if (this.sigo()) {
      if (cartas.length === 0) no(`Primero, ${n === 3 ? "las tres cartas del flop" : `la carta del ${falta}`}.`);
      if (cartas.length < n) no(`El flop son tres cartas y leo ${cartas.length}.`);
    } else {
      if (n === 1) this.sinDieces(texto);
      if (cartas.length !== n || tablero.length !== ANTES_DE[falta]) no("Como ya no estás en esta mano, esas cartas no hacen falta.");
    }
    sinDosAses(texto.slice(0, fin[n - 1]));
    this.mesa.cartas({ mesa: cartas.slice(0, n) });
    this.volcar();
    this.di(this.laMesa(this.s.tablero, bote));
    return texto.slice(fin[n - 1]);
  }
  sinDieces(texto) {
    if (/^t[tp](?![a-z0-9])/.test(texto)) no(`«${texto.slice(0, 2)}» puede ser el 10 de ${texto[1] === "t" ? "tréboles" : "picas"} o dos jugadas. Escribe 10${texto[1]}, o t ${texto[1]}.`);
  }

  /** Lo que hace la gente: una jugada, una cantidad, un nombre, el punto… */
  leerJugadas(texto, { cartas }) {
    const s = this.s, gente = this.gente(), jugada = leerJugada(texto), { conNombre } = this;
    this.conNombre = false;
    if (s.falta === "mano") {
      if (!(texto[0] === "." || jugada || /^[\d+?]/.test(texto) || leerNombre(texto, gente))) no("Espero tus dos cartas. Por ejemplo: ac 10p (as de corazones y diez de picas).");
      this.repartir();
      if (this.s.falta === "terminar") no("Los demás no están: en esta mano no hay nada que apuntar.");
      return this.trozo(texto);
    }
    if (texto[0] === "." || jugada?.[0] === "nadie") {
      if (s.meToca) no(`Ahora te toca a ti. ${TE_TOCA}`);
      this.pasanTodos();
      return texto.slice(texto[0] === "." ? /^\.+/.exec(texto)[0].length : jugada[1]);
    }
    const vendrian = VENDRIAN[s.calle];
    if (vendrian === 1) this.sinDieces(texto);
    if (jugada) return this.jugar(jugada, texto, conNombre);
    if (/^\d+ ?\/ ?\d/.test(texto)) return this.leerFraccion(texto);
    if (texto[0] === "+") {
      const mas = texto.slice(1).trimStart(), numero = leerNumero(mas) ?? no("Después de + falta el número.");
      return this.leerCantidad(s.apuesta + numero[0], mas.slice(numero[1]).replace(/^ ?mas\b/, ""));
    }
    const numero = leerNumero(texto);
    if (numero && cartas.length === 0) {
      const resto = texto.slice(numero[1]), mas = /^ ?mas\b/.exec(resto)?.[0];
      return mas ? this.leerCantidad(s.apuesta + numero[0], resto.slice(mas.length)) : this.leerCantidad(numero[0], resto);
    }
    if (/^\d/.test(texto) && !numero) no(`No entiendo «${texto.split(" ")[0]}»: aquí van fichas enteras${/^\d+\./.test(texto) ? ". Si querías el punto de «pasan todos», sepáralo: 60 ." : ", y no tantas."}`);
    if (texto[0] === "?") {
      if (s.meToca) no("Eso solo vale para los demás. Para ver la ayuda: ayuda.");
      const quien = this.nombre(s.turno);
      this.v.pregunta = { que: "sin ver", texto: this.sigo() ? `¿Cuánto tendrías que poner tú para igualar a ${quien}? (Enter = ni idea)` : `¿A cuánto subió ${quien}? (Enter = ni idea)` };
      return texto.replace(/^\?+/, "");
    }
    if (cartas.length > 0) return this.adelantar(texto, cartas, vendrian);
    const quien = leerNombre(texto, gente);
    if (Array.isArray(quien)) {
      this.irHasta(quien[0]);
      const resto = texto.slice(quien[1]).replace(/^[ :=]+/, ""), corto = this.v.claves[quien[0]];
      if (resto !== "" && !leerJugada(resto) && !/^[\d+?]/.test(resto) && quien[0] !== this.yo) no(`No entiendo qué hizo ${this.nombre(quien[0])}: «${resto.replace(/^[ ,]+/, "")}». Uno por uno, por ejemplo: ${corto} v, o ${corto} 60.`);
      this.conNombre = true;
      return resto;
    }
    const palabra = /^[a-z]+/.exec(texto)?.[0] ?? texto.split(" ")[0];
    if (quien === "varios") no(`«${palabra}» puede ser más de una persona.`);
    const clave = gente.map((p) => p.clave).find((c) => palabra.startsWith(c) && /^[pvt]$/.test(palabra.slice(c.length)));
    if (clave) no(`«${palabra}» no lo entiendo. ¿Querías decir ${clave} ${palabra.slice(clave.length)}?`);
    no(palabra === "c" ? `La c es de ${this.v.palos === "ingles" ? "tréboles" : "corazones"}. Para igualar, v; para pasar, p.` : `No entiendo «${palabra}».`);
  }

  /** Llega una carta de la mesa y aún faltaba gente por hablar: si nadie había apostado, es que pasaron. */
  adelantar(texto, cartas, vendrian) {
    const { meToca, igualar, apuesta, turno, asientos } = this.s;
    if (vendrian === 0 || cartas.length < vendrian) {
      const fichas = /^\d+(?=[pt])/.exec(texto)?.[0]; // «9p» puede ser que alguien puso 9 y otro pasa
      no(`Leo ${junta(cartas.map(dibujar))} y ahora no tocan cartas.${cartas.length === 2 && this.sigo() ? " Si las tuyas estaban mal: u." : cartas.length === 1 && fichas ? ` Si son ${fichas} fichas, sepáralo: ${this.delante(turno)}${fichas} ${texto[fichas.length]}.` : ""}`);
    }
    const faltan = asientos.filter((a) => a?.porHablar).map((a) => a.asiento);
    if (meToca || faltan.includes(this.yo)) no(`Antes te toca a ti${meToca ? `: ${TE_TOCA}` : "."}`);
    if (igualar > 0) no(`Falta saber si ${this.nombres(faltan)} ${faltan.length > 1 ? "pagaron" : "pagó"} los ${miles(apuesta)}. Escribe quién pagó (${this.delante(turno)}v), o un punto si nadie.`);
    this.pasanTodos();
    return this.trozo(texto);
  }

  // --- Lo que hace cada uno -------------------------------------------------------------------------

  /** Una jugada dicha con una letra o con palabras. Lo que se puede entender de dos formas no se adivina: se dice cómo escribirlo. */
  jugar([que, largo], texto, conNombre) {
    const s = this.s, conPalabra = largo > 1, quien = this.nombre(s.turno), da = this.delante(s.turno);
    const resto = que === "hecho" || que === "bote" || que === "medio" || que === "subo" ? texto.slice(largo) : this.sujetoDetras(que, texto.slice(largo), conPalabra && !conNombre);
    const sigue = resto.trimStart(), pegado = sigue === resto, otra = leerJugada(sigue);
    const sonCartas = (cual) => leerCartas(cual, { pegadas: true }).cartas.length > 0, numero = sonCartas(sigue) ? null : leerNumero(sigue);
    if (que === "hecho") {
      if (!s.meToca) no("Ahora no hay ningún consejo pendiente.");
      this.hazlo();
      return resto;
    }
    if (que === "paso") {
      if (!conPalabra && numero && pegado && !this.pegado) no(`«p${numero[0]}» no está claro. Si ${s.meToca ? "pones" : `${quien} puso`} ${miles(numero[0])}: ${da}${numero[0]}. Si ${s.meToca ? "pasas" : "pasó"} y el siguiente puso ${miles(numero[0])}: ${da}p ${numero[0]}.`);
      this.pasa();
      return resto;
    }
    if (que === "fuera") {
      this.hace("retirarse");
      return resto;
    }
    if (que === "voy") {
      // «Va all in» no es igualar, e «iguala 60» no es que el siguiente ponga 60.
      if (conPalabra && otra?.[0] === "todo" && otra[1] > 1) {
        if (s.maximo > s.apuesta && !/^v[ao]/.test(texto)) no(`No está claro. Si ${s.meToca ? "igualas" : `${quien} iguala`}: ${da}v. Si ${s.meToca ? "subes" : "sube"} con todo: ${da}t.`);
        return this.jugar(otra, sigue, true);
      }
      if (numero && (conPalabra || (pegado && !this.pegado))) return this.igualarCon(numero[0], sigue.slice(numero[1]));
      if (conPalabra && /^,? ?y (?:le )?(?:sub|apuest|pon)/.test(sigue)) no(`Si ${s.meToca ? "subes" : `${quien} sube`}, escribe solo a cuánto: ${da}120.`);
      this.hace("igualar");
      return resto;
    }
    if (que === "todo") {
      // «t430», «con todo: 430»: son las fichas que tenía de verdad.
      const cola = conPalabra ? resto.replace(/^[ :]*(?:(?:con|por|de) )?/, "") : resto, dice = sonCartas(cola) ? null : leerNumero(cola);
      this.hace("todo", dice?.[0]);
      return dice ? cola.slice(dice[1]) : resto;
    }
    if (que === "bote" || que === "medio") {
      this.delBote(que === "bote" ? 1 : 0.5);
      return resto;
    }
    const cuanto = resto.replace(/^ ?(?:(?:al|a|hasta|en|por|de) )?/, "");
    if (!/^[\d+?]/.test(cuanto) && !["bote", "medio", "todo"].includes(leerJugada(cuanto)?.[0])) no(`¿A cuánto ${s.meToca ? "subes" : `sube ${quien}`}? Escribe la cantidad: ${da.trim()}60.`);
    this.conNombre = conNombre;
    return cuanto;
  }

  /** «Paga Dani»: si le toca a Dani, es él. Si le toca a otro, no se sabe quién pagó. Devuelve lo que queda por leer. */
  sujetoDetras(que, resto, puede) {
    const { turno, meToca } = this.s, nombre = puede && !meToca ? leerNombre(resto.trimStart(), this.gente()) : null;
    if (!Array.isArray(nombre)) return resto;
    const cola = resto.trimStart().slice(nombre[1]);
    if (!/^ ?(?:[,.;]|$)/.test(cola)) return resto; // «pasa be 60» son dos personas
    if (nombre[0] !== turno) no(`No está claro quién. Escribe el nombre delante: ${this.delante(nombre[0])}${{ paso: "p", fuera: "no va", voy: "v", todo: "t" }[que]}.`);
    return cola;
  }

  /** «Iguala 60», «iguala 430 con todo»: tiene que cuadrar con lo que hay que igualar. */
  igualarCon(n, cola) {
    const s = this.s, da = this.delante(s.turno), sigue = cola.replace(/^[ ,]+/, ""), todo = leerJugada(sigue);
    if (todo?.[0] === "todo" && todo[1] > 1) {
      // Con menos de lo que hay que igualar, o justo con las que tenía, es él. Si le sobran, puede ser el siguiente.
      if (n >= s.apuesta && n !== s.maximo) no(`No está claro quién va con todo. Si ${s.meToca ? "eres tú: t" : `${this.nombre(s.turno)} tenía ${miles(n)}: ${da}t${n}`}. Si fue el siguiente: ${da}v t.`);
      this.hace("todo", n);
      return sigue.slice(todo[1]);
    }
    if (n !== s.apuesta && n !== s.igualar && !(n === s.maximo && n < s.apuesta)) no(`No está claro: hay que igualar ${miles(s.apuesta)}. Si ${s.meToca ? "igualas" : `${this.nombre(s.turno)} iguala`}: ${da}v. Si ${s.meToca ? "pones" : "puso"} ${miles(n)}: ${da}${n}.`);
    this.hace("igualar");
    return cola;
  }

  /** Un número: lo que esa persona tiene delante en esta ronda. */
  leerCantidad(n, cola) {
    const { turno, maximo, meToca } = this.s, da = this.delante(turno), resto = cola.replace(/^ ?fichas\b/, ""), sigue = resto.replace(/^[ ,]+/, ""), otra = leerJugada(sigue);
    if (n === 0 && this.s.igualar === 0) {
      this.hace("pasar"); // «0» es lo que tiene delante: nada
      return resto;
    }
    if (n === 0) no(`Si no ${meToca ? "pones" : "puso"} nada, ${meToca ? "te retiras" : "se retira"}: ${da}p.`);
    if (resto[0] === "?") no(`¿Fueron ${miles(n)}, o no lo viste? Escribe ${da.trim()}${n}, o ${da.trim()}?`);
    if (otra?.[0] === "todo" && otra[1] > 1) {
      // «300 con todo»: si no son justo las que tenía, no se sabe si es él o el siguiente.
      if (n !== maximo) no(`No está claro quién va con todo. ${meToca ? "Si eres tú: t" : `Si ${this.nombre(turno)} puso ${miles(n)} y eran todas: ${da}t${n}`}. Si fue el siguiente: ${da}${n} t.`);
      this.cantidad(n);
      return sigue.slice(otra[1]);
    }
    this.cantidad(n);
    return resto;
  }
  leerFraccion(texto) {
    const hay = /^([1-9]) ?\/ ?([1-9]) (?:del? )?(?:bote|pozo)\b/.exec(texto) ?? no(`No entiendo «${/^[\d /]+/.exec(texto)[0].trim()}». Escribe la cantidad.`);
    this.delBote(Number(hay[1]) / Number(hay[2]));
    return texto.slice(hay[0].length);
  }
  /** Una parte del bote, contando con lo que cuesta igualar. */
  delBote(parte) {
    const { apuesta, bote, igualar } = this.s;
    this.cantidad(this.redondo(apuesta + (bote + igualar) * parte), "(más o menos)");
  }
  cantidad(a, cola = "") {
    const { apuesta, maximo, meToca, turno } = this.s, da = this.delante(turno);
    if (a === apuesta || (a === maximo && a < apuesta)) return this.hace("igualar");
    if (a < apuesta) no(`${miles(a)} es menos que los ${miles(apuesta)} que hay que igualar. Si son ${miles(a)} más: ${da}+${a}. Si iguala${meToca ? "s" : ""}: ${da}v. Si fue con todo: ${da}t${a}.`);
    if (a <= maximo) return this.hace("subir", a, cola);
    if (meToca) no(`Tú llegas a ${miles(maximo)} como mucho. Si tienes más, corrige antes: fichas yo y las que te quedan.`);
    this.v.pregunta = { que: "tenía", a, texto: `Creía que ${this.nombre(turno)} llegaba a ${miles(maximo)}. ¿Fue con todo? (Enter = sí; si no, cuántas le quedan)` };
  }

  /** La respuesta a lo que se le preguntó, y lo que faltaba por leer de aquella línea. */
  responder(texto) {
    const { que, a, resto = "" } = this.v.pregunta, s = this.s, i = s.turno, numero = leerNumero(texto), jugada = leerJugada(texto);
    const conTodo = jugada?.[0] === "todo", niIdea = /^(?:|no se|ni idea)$/.test(texto), si = que === "tenía" && /^(?:|si|ya)$/.test(texto);
    if (que === "tenía" && /^no(?![a-z])/.test(texto) && !niIdea) no("Entonces, ¿cuántas le quedan? Escribe el número.");
    if (!numero && !conTodo && !(que === "tenía" ? si : niIdea)) no("Espero un número, o Enter. Para quitarlo: u.");
    const delante = numero && (this.sigo() ? s.asientos[this.yo].enLaRonda : 0) + numero[0]; // lo que puso él, si me dijo cuánto me toca poner
    if (que === "sin ver" && numero && delante < s.apuesta) no(`Eso es menos que los ${miles(s.apuesta)} que ya había. Escribe otro número, o Enter si no lo sabes. Para quitarlo: u.`);
    this.v.pregunta = null;
    if (que === "tenía") {
      if (numero) {
        this.ponerFichas(i, a - s.asientos[i].enLaRonda + numero[0]);
        this.hace("subir", a, `(le quedan ${miles(numero[0])})`);
      } else this.hace("todo", a);
    } else if (numero) this.cantidad(delante);
    else if (conTodo) this.hace("todo");
    else {
      this.aOjo([s.asientos[i].nombre]);
      this.cantidad(Math.min(s.maximo, Math.max(s.minimo, this.redondo(s.apuesta + (s.bote + s.igualar) / 2))), "(no lo viste: pongo medio bote)");
    }
    const sobra = `${numero ? texto.slice(numero[1]) : conTodo ? texto.slice(jugada[1]) : ""} ${resto}`.trim();
    if (this.v.pregunta) this.v.pregunta.resto = sobra;
    else if (sobra) {
      if (this.s.falta === "terminar") this.terminar();
      try {
        this.leerTrozos(sobra, true);
      } catch (error) {
        if (error instanceof Queja && resto.trim()) no(`${error.message} Eso venía de la línea de antes: quítala con u y escríbela otra vez.`);
        throw error;
      }
    }
  }
  aOjo(nombres) { this.v.aprox = [...new Set([...this.v.aprox, ...nombres])]; }

  /** Apunta lo que hace aquel a quien le toca, y prepara cómo decirlo. */
  hace(tipo, a, cola = "") {
    const antes = this.s, i = antes.turno, mio = antes.meToca, dije = mio && this.v.dije === momento(antes) ? this.mesa.consejo().elegida : null, notas = [];
    let hecho;
    try {
      hecho = this.mesa.accion(null, { tipo, ...(a === undefined ? {} : { a }) });
    } catch (error) {
      if (error.codigo === "nadie") return this.hace("igualar", undefined, cola); // ya nadie puede pagarle una subida
      if (error.codigo !== "minimo" && error.codigo !== "cerrada") throw error;
      // En la mesa manda la mesa: se apunta y se dice.
      hecho = this.mesa.accion(null, { tipo, a }, { permitir: true });
      notas.push(error.codigo === "minimo" ? `(la subida mínima era a ${miles(antes.minimo)}; lo apunto igual)` : "(según las reglas ya no podía subir; lo apunto igual)");
    }
    const { fichas } = antes.asientos[i], todo = hecho.todoDentro;
    if (hecho.corregidas) notas.push(`(corrijo: ${mio ? "te" : "le"} quedaban ${miles(fichas + hecho.corregidas)}, no ${miles(fichas)})`);
    // Lo mismo que le dije es la misma jugada con las mismas fichas: da igual cómo lo haya escrito.
    const loQueEs = (j) => (j.tipo === "retirarse" || j.tipo === "pasar" ? j.tipo : j.pone);
    if (dije && loQueEs(dije) !== loQueEs(hecho)) notas.push(`(yo te dije: ${decirJugada(dije).replace(": pon", ", pon")})`);
    if (tipo === "retirarse" && antes.igualar === 0) notas.push(`(${mio ? "podías" : "podía"} pasar gratis)`);
    const [verbo, cuanto] = {
      retirarse: () => ["se retira", ""], pasar: () => ["pasa", ""], igualar: () => ["iguala", `${miles(hecho.a)}${todo ? " con todo" : ""}`],
      subir: () => (todo ? ["va con todo:", miles(hecho.a)] : [antes.apuesta === 0 ? "apuesta" : "sube a", miles(hecho.a)]),
    }[hecho.tipo]();
    this.eco.push({ quien: this.nombre(i), verbo, cola: [cuanto, cola, ...notas].filter(Boolean).join(" ") });
    this.solas();
  }
  /** Hace lo que le aconsejó. */
  hazlo() {
    const { tipo, cantidad } = this.mesa.consejo().elegida;
    this.hace(tipo, tipo === "subir" || tipo === "apostar" ? cantidad : undefined);
  }
  pasa(cola) { this.hace(this.s.igualar > 0 ? "retirarse" : "pasar", undefined, cola); }
  /** Quien no está pasa solo en cuanto le toca. */
  solas() {
    const { falta, turno } = this.s;
    if (falta === "accion" && turno !== this.yo && this.ausente(turno)) this.pasa(NO_ESTA);
  }
  /** El punto: pasan o se retiran todos los que faltan antes que yo; si ya no sigo o ya hablé, los que falten en la ronda. */
  pasanTodos() {
    const { calle } = this.s;
    let s;
    do {
      this.pasa();
      s = this.s;
    } while (s.turno !== null && s.calle === calle && !s.meToca);
  }
  /** Los que van antes que esa persona pasan o se retiran. */
  irHasta(i) {
    const { asientos, calle } = this.s, nombre = mayuscula(this.nombre(i)), { estado, porHablar } = asientos[i], mio = i === this.yo;
    if (this.ausente(i)) no(`Dijiste que ${nombre} no está. Si ya volvió, escribe antes: vuelve ${this.v.claves[i]}.`);
    if (estado === "retirado") no(`${nombre} ya ${mio ? "te habías" : "se había"} retirado.`);
    if (estado === "todo dentro") no(`${nombre} ya ${mio ? "habías" : "había"} ido con todo.`);
    if (estado !== "juega") no(`${nombre} no ${mio ? "juegas" : "juega"} esta mano.`);
    if (!porHablar) no(`${nombre} ya ${mio ? "habías" : "había"} hablado en esta ronda.`);
    while (this.s.turno !== i) {
      if (this.s.meToca) no(`Antes de ${nombre} te toca a ti: ${TE_TOCA}`);
      this.pasa();
      if (this.s.calle !== calle || this.s.turno === null) no(`${nombre} ya ${mio ? "habías" : "había"} hablado en esta ronda.`);
    }
  }

  // --- Se acaba la mano -----------------------------------------------------------------------------

  /** Los botes que se disputan y de los que aún no se sabe quién ganó. */
  porPagar() { return this.s.botes.map((b, k) => ({ ...b, k })).filter((b) => b.quienes.length > 1 && !this.v.ganan?.[b.k]); }

  /** «Yo», «an», «yo y an»: quién ganó. Se lleva todos los botes en que estaba, y se pregunta solo por los que queden. */
  leerGana(texto, { cartas }) {
    const { quienes } = this.porPagar()[0], entreDos = quienes.length === 2, ganan = [];
    const dicho = entreDos ? /^(?:(empate|empatamos|empataron|los dos|ambos)|perdi)(?![a-z])/.exec(texto) : null;
    let resto = texto;
    if (dicho && (dicho[1] || quienes.includes(this.yo))) {
      ganan.push(...(dicho[1] ? quienes : quienes.filter((i) => i !== this.yo)));
      resto = texto.slice(dicho[0].length);
    } else for (;;) {
      const sin = resto.replace(/^(?:[ ,]|[ye] )+/, ""), uno = leerNombre(sin, this.gente());
      if (!Array.isArray(uno)) break;
      ganan.push(uno[0]);
      resto = sin.slice(uno[1]);
    }
    if (ganan.length === 0) {
      if (cartas.length > 0 && cartas.length !== 2) no("Esas cartas ya no hacen falta: solo dime quién ganó.");
      if (cartas.length === 0) no("Escribe quién ganó: su nombre, yo, o los dos si se repartió.");
      if (quienes.includes(this.yo)) no("Primero dime quién ganó la mano de antes: ahí estaban tus fichas.");
      if (this.v.ganan) no(FALTA_UN_BOTE);
      return this.leerMisCartas(texto, leerCartas(texto, { ingles: this.v.palos === "ingles", pegadas: true }));
    }
    this.gana(ganan);
    return resto;
  }
  /** Apunta quién ganó: se lleva todos los botes en que estaba. Cuando ya no falta ninguno, acaba la mano. */
  gana(ganan) {
    const { quienes } = this.porPagar()[0], ajeno = ganan.find((i) => !quienes.includes(i));
    if (ajeno !== undefined) no(`${mayuscula(this.nombre(ajeno))} no ${ajeno === this.yo ? "estabas" : "estaba"} en ese bote. Estaban ${this.nombres(quienes)}.`);
    this.v.ganan ??= {};
    for (const bote of this.porPagar()) {
      const suyos = [...new Set(ganan)].filter((i) => bote.quienes.includes(i));
      if (suyos.length > 0) this.v.ganan[bote.k] = suyos;
    }
    if (this.porPagar().length === 0) this.terminar({ ganadores: this.s.botes.map((b, k) => (b.quienes.length === 1 ? b.quienes : this.v.ganan[k])) });
  }

  /** Reparte los botes y dice cómo queda cada uno. Con `callado`, solo devuelve quién se quedó sin fichas. */
  terminar(como = {}, callado = false) {
    const nombres = SEIS.map((i) => this.nombre(i)), orden = this.enOrden(), { yo } = this, r = this.mesa.terminarMano(como), { asientos, torneo } = this.s;
    // Quien se queda a cero ya no está a ojo: son cero.
    Object.assign(this.v, { ganan: null, inicio: null, deAntes: null, aprox: this.v.aprox.filter((nombre) => asientos.some((a) => a?.nombre === nombre && a.fichas > 0)) });
    this.volcar();
    // Si caemos dos en la misma mano, queda mejor quien la empezó con más fichas.
    if (r.eliminados.includes(yo)) this.v.lugar = asientos.filter((a) => a?.fichas > 0).length + 1 + r.eliminados.filter((i) => r.ganado[i] < r.ganado[yo]).length;
    const caen = r.eliminados.filter((i) => i !== yo).map((i) => `${nombres[i]} se queda sin fichas${torneo ? ": fuera del torneo." : `. Si recompra: recompra ${this.v.claves[i]} 1000.`}`);
    if (callado) return caen;
    const queda = (i) => `${mayuscula(nombres[i])} ${this.v.aprox.includes(asientos[i].nombre) ? "~" : ""}${miles(r.fichas[i])} (${r.ganado[i] > 0 ? "+" : "−"}${miles(Math.abs(r.ganado[i]))})`;
    this.di(orden.filter((i) => r.ganado[i] !== 0).map(queda).join(" · ") || "Todos quedan como estaban.", ...caen);
  }

  /**
   * Cierra una mano que se dejó de apuntar. Si no se sabe quién ganó, supone que el último que subió entre los que más
   * pusieron o, si nadie subió, la ciega grande. Las fichas de los que seguían quedan a ojo.
   */
  cerrarSinVer(ganan = null) {
    const { numero, falta, bote, botes, asientos, historia } = this.s, vivos = asientos.filter(sigueVivo), mas = Math.max(...vivos.map((a) => a.enElBote));
    const caben = vivos.filter((a) => a.enElBote === mas).map((a) => a.asiento), de = (i) => asientos[i].nombre;
    const supuesto = historia.filter((h) => h.tipo === "subir" && caben.includes(h.asiento)).at(-1)?.asiento ?? caben.find((i) => asientos[i].ciega === "grande") ?? caben[0];
    const mano = { botes, conTodo: vivos.filter((a) => a.estado === "todo dentro").map((a) => a.asiento), supuesto }, partes = repartirBotes(mano, ganan ?? [supuesto]);
    const dice = ganan ? `Mano ${numero}: ${ganan.length > 1 ? "ganaron" : "ganó"} ${this.nombres(ganan)} (${miles(bote)} que yo sepa).` : `Mano ${numero} sin terminar: supongo que ganó ${this.nombre(supuesto)} (${miles(bote)}). Si no: gano y el nombre.`;
    this.volcar();
    this.aOjo(vivos.map((a) => a.nombre));
    const caen = this.terminar({ ganadores: [supuesto], fichas: Object.fromEntries(vivos.map((a) => [a.asiento, a.fichas + (partes[a.asiento] ?? 0)])), incompleta: falta !== "resultado" }, true);
    this.di(dice, ...caen);
    // Los asientos se pueden correr si llega alguien: para corregirlo después, todo va por nombre.
    if (!ganan) this.v.deAntes = {
      bote, vivos: vivos.map((a) => a.nombre), supuesto: de(supuesto), conTodo: mano.conTodo.map(de), botes: botes.map((b) => ({ cantidad: b.cantidad, quienes: b.quienes.map(de) })),
      partes: Object.fromEntries(Object.entries(partes).map(([i, n]) => [de(i), n])),
    };
  }

  // --- Repartir -------------------------------------------------------------------------------------

  /** Lo que hay que decirle al núcleo de la mano que viene. */
  reparto() {
    const { v } = this, { torneo, ciegas } = this.s, boton = this.quienReparte();
    return {
      fuera: torneo ? [] : v.ausentes, ...(v.proximas ? { ciegas: v.proximas } : {}), ...(v.ante === null ? {} : { ante: v.ante }), ...(boton === null ? {} : { boton }),
      ...(v.reloj ? { avance: Math.min(1, (this.minuto() - v.reloj.desde) / v.reloj.cada), siguiente: nivelDespues((v.proximas ?? ciegas)[1])[1] } : {}),
    };
  }
  /** Quién reparte, si hay que decirlo: el que pidió el dueño o, si ya no juega, el que tiene a su izquierda. Si es null, le toca al siguiente. */
  quienReparte() {
    const { numero, boton, asientos } = this.s, pedido = asientos.findIndex((a) => a && a.nombre === this.v.reparte), debe = pedido >= 0 ? pedido : numero === 0 ? boton : null;
    return debe === null ? null : SEIS.map((k) => (debe + k) % 6).find((i) => this.puedeJugar(i)) ?? null;
  }
  puedeJugar(i) {
    const { asientos: { [i]: a }, torneo } = this.s;
    return a !== null && a.fichas + (a.enElBote ?? 0) > 0 && (torneo || !this.ausente(i));
  }

  repartir() {
    const { v } = this;
    v.inicio = { mesa: this.mesa.guardar(), proximas: v.proximas, reparte: v.reparte };
    const mano = this.mesa.empezarMano(this.reparto());
    // Si la mano empieza a media línea su encabezado no ha salido todavía, y hay que ver quién reparte.
    if (v.anunciada !== mano.numero) this.di(...this.anuncio(mano, this.s));
    Object.assign(v, { proximas: null, reparte: null });
    this.ponerFicha();
    this.solas();
  }
  /** Quita la mano empezada: todo como antes de repartirla, también lo que se había pedido para ella. */
  quitarMano() {
    const { v } = this, { mesa, proximas, reparte } = v.inicio;
    this.mesa = abrirMesa(mesa, { bot: this.bot });
    Object.assign(v, { proximas: v.proximas ?? proximas, reparte: v.reparte ?? reparte, inicio: null, ganan: null, dije: null });
  }
  /** ¿Ha hecho algo alguien en esta mano? Lo de quien no está no cuenta: pasa solo. */
  hayJugadas() { return this.s.historia.some((h) => !this.ausente(h.asiento)); }
  /** Reparte otra vez la misma mano, con lo que haya cambiado. Solo si aún no hay jugadas. */
  repartirOtraVez() {
    const { misCartas } = this.s;
    this.quitarMano();
    this.repartir();
    if (misCartas) this.mesa.cartas({ mias: misCartas });
    this.di(...this.titulo());
  }
  /** Lo que se cambia a media mano vale también si después se quita la mano. */
  acordar(cambio, antesDeRepartir = cambio) {
    cambio(this.mesa);
    if (!this.v.inicio) return;
    const antes = abrirMesa(this.v.inicio.mesa, { bot: this.bot });
    antesDeRepartir(antes);
    this.v.inicio.mesa = antes.guardar();
  }
  /** Corrige las fichas de alguien. A media mano, las que le quedan detrás. */
  ponerFichas(i, n) {
    const { enElBote = 0 } = this.s.asientos[i];
    this.acordar((mesa) => mesa.ponerFichas(i, n), (mesa) => mesa.ponerFichas(i, n + enElBote));
  }

  // --- La mano suelta -------------------------------------------------------------------------------

  /** Deja la partida a un lado, si la hay, y juega en otra mesa. */
  irFuera(mesa) {
    if (!this.fuera) Object.assign(this, { fuera: { mesa: this.mesa, v: this.v, fotos: this.fotos }, fotos: [] });
    this.mesa = mesa;
    this.v = { ...cosasVacias(), palos: this.v.palos, dichos: { ...this.v.dichos } };
    this.contar();
  }
  volverDeFuera() {
    const { mesa, v, fotos } = this.fuera;
    Object.assign(this, { mesa, v: { ...v, palos: this.v.palos }, fotos, fuera: null });
  }

  /** A qué se redondea: la ficha que dijo el dueño, o la mayor que cabe justa en las dos ciegas (10/20 → 10, 15/30 → 5). */
  fichaChica() { const { ciegas } = this.s; return this.v.ficha ?? FICHAS_DE_MESA.find((f) => ciegas.every((n) => n % f === 0)); }
  ponerFicha() { this.mesa.ajustar({ ficha: this.fichaChica() }); }
  redondo(n) { const f = this.fichaChica(); return Math.round(n / f) * f; }

  /**
   * Deja libre el asiento que hay detrás de `i`, corriendo a los demás si hace falta. El núcleo no sabe sentar a alguien
   * entre dos personas: se hace con la partida guardada, que se vuelve a abrir.
   */
  hueco(i) {
    const { asientos, boton, yo } = this.s, detras = [1, 2, 3, 4, 5].map((k) => (i + k) % 6), libre = detras.find((k) => !asientos[k]);
    if (libre === undefined) {
      const caido = detras.find((k) => asientos[k].fichas === 0 && k !== boton && k !== yo) ?? no("Ya son 6, que es lo máximo que sé jugar.");
      this.mesa.levantar(caido);
      return this.hueco(i);
    }
    const pasos = ((libre - i + 6) % 6) - 1, lejos = (k) => (k - i + 6) % 6, va = (k) => (k === null || lejos(k) === 0 || lejos(k) > pasos ? k : (k + 1) % 6);
    const g = this.mesa.guardar(), personas = Array(6).fill(null);
    g.personas.forEach((p, k) => { if (p) personas[va(k)] = p; });
    this.mesa = abrirMesa({ ...g, personas, yo: va(g.yo), boton: va(g.boton), grande: va(g.grande), primerBoton: va(g.primerBoton) }, { bot: this.bot });
    return (i + 1) % 6;
  }

  // --- El consejo -----------------------------------------------------------------------------------

  aconsejar() {
    const consejo = this.mesa.consejo(), s = this.s, hay = consejo.porque === "ausentes" ? null : avisoDe(s, consejo.elegida), { dichos } = this.v;
    Object.assign(this.v, { dije: momento(s), porque: porQue(consejo, s) });
    this.di(...lineasDelConsejo(consejo, s));
    if (!hay) return;
    // Entero la primera vez, y después una etiqueta para no estorbar.
    const aviso = dichos[hay.codigo] && hay.corto !== undefined ? hay.corto : hay.texto;
    dichos[hay.codigo] = true;
    if (aviso) this.di(`   ${aviso}`);
  }
}
