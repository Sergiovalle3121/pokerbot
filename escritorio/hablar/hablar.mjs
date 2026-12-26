// El chat: recibe lo que escribe el dueño y da la respuesta. Lo de póker lo contestan consejo.mjs y gente.mjs con cuentas del
// propio bot; lo fijo, glosario.mjs y fijos.mjs; y la charla suelta, la IA, si está y lo que dice pasa por comprobar.mjs.
import { abrirMesa } from "../nucleo.mjs";
import { quePregunta } from "../vista.mjs";
import { comprobar } from "./comprobar.mjs";
import { miMano, otraJugada, otrasCartas, porque, siElOtro, siSale } from "./consejo.mjs";
import { leGano } from "./compara.mjs";
import { aprenderDeFondo, entender } from "./entender.mjs";
import { FIJOS, NO_ENTIENDO, SALUDO, fraseHecha, sinIA } from "./fijos.mjs";
import { comoVoy, cuidado, manosPasadas, persona, repaso, susCartas } from "./gente.mjs";
import { cualGana, queEs } from "./glosario.mjs";
import { LAS_CIEGAS, NADIE, peorCarta, QUIEN_REPARTE, SEGUIDO, cuandoSuben, cuantoGana, nadiePaga, posicion, precio, queSalga, quienReparte, quienSubio, quienVaGanando, tablero } from "./ronda.mjs";
import { IA } from "./ia.mjs";
import { limpia } from "./sacar.mjs";

const LO_MAS = 300; // letras de una pregunta
// «¿Qué probabilidad hay de que me salga el color?», «¿cuántas cartas me hacen escalera?»
const QUE_SALGA = /\b(?:probab\w+|chances?|faltan? para|necesito para|ocupo para|chanza|posib\w+|me (?:salga|caiga|llegue|toque|cae|cai|sale|va a (?:salir|caer))|complet\w+|lig\w+|se me haga|(?:cuantas|cuales|que)\b.* (?:me )?(?:dan|hacen|arman|sirven para|faltan para|ayudan a))\b/;

const PEOR = /\b(?:peor|pior) carta\b|\bcartas? (?:me )?(?:perjudica\w*|mata|hunde|friega|no (?:quiero|me conviene\w*))\b|\bque carta no\b/;

const DE_LA_MESA = {
  porque: (con, e) => porque(con, e), que_hago: (con, e) => porque(con, e), otra_jugada: otraJugada, si_el_otro: siElOtro, otras_cartas: otrasCartas, si_sale: siSale,
  precio, quien_subio: quienSubio, tablero, posicion, quien_gana: quienVaGanando,
  mi_mano: (con, e) => PEOR.test(e.limpio) ? peorCarta(con) : e.mano !== null && QUE_SALGA.test(e.limpio) ? queSalga(con, e.mano) : miMano(con, { opina: e.opina, quiereMejorar: /a que le (?:tiro|voy|puedo)|busco|buscando|sirven|proyecto|\bespero\b|\besperar\b|\bquiero\b|convien\w+ que|\barmar\b|\bme sirv|necesit|falta|salga|salir|ligar|completar|ayud|outs|mejor|puedo|ocupo/.test(e.limpio) }),
  le_gano: leGano,
  persona, cuidado, sus_cartas: susCartas, como_voy: comoVoy, manos_pasadas: manosPasadas, repaso,
};
/** Cómo se dice cada tema en un botón. Cada una la entiende el propio chat. */
export const BOTON = {
  porque: "¿Por qué ese consejo?", que_hago: "¿Qué hago?", otra_jugada: "¿Y si subo?", si_el_otro: "¿Y si me suben?", otras_cartas: "¿Y si tuviera ases?", mi_mano: "¿Qué tan buena es mi mano?", si_sale: "¿Qué cartas me sirven?", le_gano: "¿Qué manos me ganan?",
  tablero: "¿Qué hay en la mesa?", posicion: "¿En qué posición estoy?", quien_gana: "¿Quién va a ganar esta mano?", "bot:reglas": "¿Cómo se juega el póker?", "bot:hizo": "¿Quién te hizo?", "bot:ia": "¿Qué IA eres?", "bot:consejos": "¿Algún consejo para ganar?", "bot:farol": "¿Cuándo conviene farolear?",
  "bot:corto": "¿Qué hago con pocas fichas?", "bot:suerte": "¿Es pura suerte?", "uso:necesito": "¿Qué necesito para jugar?", "uso:dura": "¿Cuánto dura una partida?", "uso:letra": "¿Cómo agrando la letra?", "uso:volver": "¿Puedo regresar a la mano?",
  precio: "¿Cuánto tengo que poner?", quien_subio: "¿Quién subió?", "bot:pro": "¿Cómo le gano a un profesional?", "bot:privado": "¿Alguien más ve lo que escribo?", "bot:entrar": "¿Con qué cartas entro?", "bot:dos": "¿Cómo se juega entre dos?",
  persona: "¿Cómo juegan los demás?", cuidado: "¿De quién me cuido?", sus_cartas: "¿Qué cartas tienen los demás?", como_voy: "¿Cómo voy?", manos_pasadas: "¿Qué pasó en la mano pasada?", repaso: "¿En qué me equivoqué?", palabra: "¿Qué manos ganan?",
  "bot:quien": "¿Quién eres?", "bot:bueno": "¿Eres bueno?", "bot:gano": "¿Voy a ganar?", "bot:aprende": "¿Aprendes de nosotros?", "bot:como": "¿Cómo aprendiste?", "bot:cambia": "¿Puedes jugar más agresivo?", "bot:trampa": "¿Es trampa?", "bot:notan": "¿Se dan cuenta de cómo juegas?", "bot:entra": "¿Por qué nunca subes antes del flop?", "bot:solo": "¿Puedo jugar contra ti?",
  "uso:empezar": "¿Cómo se usa?", "uso:deshacer": "¿Cómo deshago algo?", "uso:cartas": "¿Cómo cambio una carta?", "uso:fichas": "¿Cómo corrijo las fichas?", "uso:quitar": "¿Cómo quito a alguien?", "uso:agregar": "¿Cómo agrego a alguien?", "uso:nombre": "¿Cómo cambio un nombre?",
  "uso:ciegas": "¿Cómo cambio las ciegas?", "uso:novi": "¿Y si no vi la jugada?", "uso:gano": "¿Cómo digo quién ganó?", "uso:reparte": "¿Cómo cambio quién reparte?", "uso:guardar": "¿Se guarda la partida?", "uso:hablar": "¿Cómo cierro el chat?",
};

export class Hablador {
  /** `juego` es el de la ventana. En las pruebas, otra `ia` y otro `azar`. */
  constructor({ juego, ia = new IA(), azar = Math.random }) {
    Object.assign(this, { juego, ia, azar, ultimo: null, dicho: new Map(), platicado: [] });
  }

  /** Una de esas maneras de decirlo, distinta de la última vez. */
  una(maneras) {
    if (maneras.length < 2) return maneras[0];
    const antes = this.dicho.get(maneras[0]), quedan = maneras.map((_, k) => k).filter((k) => k !== antes), k = quedan[Math.floor(this.azar() * quedan.length)];
    this.dicho.set(maneras[0], k);
    return maneras[k];
  }

  /** Al abrir el chat: se despierta la IA y se prepara el clasificador, sin hacer esperar. */
  abrir() {
    this.ia.despertar();
    setTimeout(aprenderDeFondo, 50).unref();
    return { texto: this.una(SALUDO), botones: [] };
  }
  cerrar() { this.ia.cerrar(); }

  get gente() { return this.juego.partida ? this.juego.ventana.gente().filter((p) => p.asiento !== this.juego.ventana.yo).map(({ asiento, nombre }) => ({ asiento, nombre })) : []; }

  /** La respuesta a lo que escribió: { texto, botones, tipo }. No falla nunca y no cambia la partida. */
  async pide(crudo) {
    // eslint-disable-next-line no-control-regex -- se buscan a propósito
    const texto = String(crudo ?? "").replace(/[\u0000-\u001f\u007f]/g, " ").trim().slice(0, LO_MAS);
    if (!/[\p{L}\d?¿]/u.test(texto)) return { texto: "Escríbeme una pregunta y te contesto.", botones: [], tipo: "nada" };
    try {
      return await this.contesta(/[\p{L}\d]/u.test(texto) ? texto : "por qué");
    } catch (error) {
      this.juego.disco?.error(error, `(en el chat) ${texto}`, null);
      return { texto: "Esa no me salió. Pregúntamela de otra manera.", botones: [], tipo: "fallo" };
    }
  }

  async contesta(texto) {
    const { juego } = this;
    // Lo que se dijo de otra jugada ya no vale para explicar esta.
    if (this.ultimo && this.ultimo.n !== juego.n) this.ultimo = { ...this.ultimo, escena: null };
    const e = entender(texto, { gente: this.gente, antes: this.ultimo, turno: juego.partida ? juego.ventana.s.meToca : false, enMano: !juego.partida || juego.ventana.s.falta !== "mano", debo: juego.partida ? (juego.ventana.s.igualar ?? 0) > 0 : false, acabo: juego.partida ? quePregunta(juego).tipo === "fin" : false, pregunta: /\?/.test(texto) });
    if (e.tipo === "persona" && e.tema === "persona" && e.persona === null && this.gente.length === 1) e.persona = this.gente[0].asiento;
    if (!e.seguro && sinIA(e.limpio) && e.persona === null) Object.assign(e, { seguro: true, tipo: "otra_cosa", tema: "otra_cosa" });
    if (!e.seguro) {
      const otros = e.otros.filter((t) => t !== "otra_cosa").slice(0, 3);
      if (otros.length >= 2) return { texto: this.una(NO_ENTIENDO), botones: otros.map((t) => (t === "persona" && e.persona !== null ? `¿Cómo juega ${this.gente.find((p) => p.asiento === e.persona).nombre}?` : BOTON[t])), tipo: "duda" };
    }
    const sale = e.tipo === "otra_cosa" && !FIJOS[e.tema] ? await this.platica(texto, e) : this.sabe(e);
    this.ultimo = { tipo: e.tipo, tema: e.tema, persona: e.persona, jugada: e.jugada, cantidad: e.cantidad, cartas: e.cartas, mia: e.mia ?? null, palabra: e.palabra, escena: null, n: juego.n, ...sale.recuerda };
    if (sale.escena) this.ultimo.escena = sale.escena;
    return { texto: sale.texto, botones: sale.botones ?? [], tipo: e.tipo };
  }

  sabe(e) {
    if (e.tipo === "palabra" && !(e.cartas && SEGUIDO.test(e.limpio))) return { texto: cualGana(e.limpio) ?? (e.palabra && !/\bmanos? mas (?:alta|fuerte|chica|baja|grande)\b/.test(e.limpio) ? queEs(e.palabra) : /\bmanos?\b|\bgana\b/.test(e.limpio) ? queEs("orden de las manos") : "Esa palabra no la tengo. Pregúntame por el flop, el river, las ciegas, un farol…") };
    if (e.tema === "uso:empezar" && this.juego.partida && quePregunta(this.juego).tipo === "fin") return { texto: "Va: pulsa «Otra partida» y empezamos de cero." };
    if (e.tema === "bot:quien" && /\b(?:tu|yo)\b.*\b(?:o|y)\b.*\b(?:tu|yo)\b|\bpor mi\b|\bnomas me dices\b/.test(e.limpio)) return { texto: "Juegas tú: yo te digo qué haría en tu lugar, y tú decides." };
    if (e.tema === "uso:empezar" && !this.juego.partida) return { texto: FIJOS[e.tema][1] };
    if (e.tema === "uso:cartas" && /\b(?:como|donde) (?:pongo|meto|elijo|marco|escojo|apunto)\b/.test(e.limpio) && !/\b(?:mal|equivoq\w+|otra)\b/.test(e.limpio)) return { texto: "Cuando te las pida, toca tus dos cartas en la baraja que sale. Las de la mesa, igual, conforme vayan saliendo." };
    const { juego } = this;
    if (juego.partida && quePregunta(juego).tipo !== "fin") {
      const { ventana: t } = juego, con = { t, s: t.s };
      if (e.tema === "uso:reparte" && QUIEN_REPARTE.test(e.limpio) && !/\bcomo\b/.test(e.limpio)) return quienReparte(con);
      if (e.tema === "uso:ciegas" && LAS_CIEGAS.test(e.limpio) && !/\b(?:como|cambi\w+|pon\w*|quiero|hay que)\b/.test(e.limpio) && e.cantidad === null) return cuandoSuben(con);
      if (["si_el_otro", "otra_jugada", "persona"].includes(e.tipo) && e.persona === null && NADIE.test(e.limpio) && t.s.falta !== "mano" && ["juega", "todo dentro"].includes(t.s.asientos[t.s.yo].estado)) return nadiePaga(con);
    }
    if (["otras_cartas", "mi_mano", "palabra"].includes(e.tipo) && e.cartas?.cartas.length === 2 && e.cartas.cartas.every((c) => c.r !== null) && SEGUIDO.test(e.limpio)) return cuantoGana(e.cartas);
    if (!juego.partida && e.tema === "uso:agregar") return { texto: "En la primera pantalla eliges cuántos son, de 2 a 6 contándote a ti, y les pones su nombre." };
    if (!juego.partida && /\bfichas\b/.test(e.limpio) && ["como_voy", "ronda", "uso"].includes(e.tipo) && !/\b(?:correg|mal|equivoc)/.test(e.limpio)) return { texto: "Lo normal es que todos empiecen con 1,500 fichas y ciegas de 10 y 20. Si juegan con otras, cámbialas en la primera pantalla." };
    if (FIJOS[e.tema]) return { texto: this.una(FIJOS[e.tema]) };
    if (!juego.partida) return { texto: juego.vista().pantalla === "oferta" ? "Primero pulsa «Sí, seguir», y hablamos de la partida." : "Todavía no hay partida. Pulsa «Empezar» y te contesto con lo que vaya pasando." };
    const { ventana: t } = juego, con = { t, bot: juego.bot, s: t.s, mesa: abrirMesa(t.mesa.guardar(), { bot: juego.bot }), di: (...maneras) => this.una(maneras), ultimo: this.ultimo };
    const sale = DE_LA_MESA[e.tema](con, e);
    // «¿Le creo o no?», con una apuesta delante: no veo sus cartas, pero sí sé qué haría.
    if (["persona", "sus_cartas"].includes(e.tema) && /\b(?:le creo|creerle|farol\w*|mient\w*|mintiendo|enganando|me engana)\b/.test(e.limpio) && t.s.meToca && t.s.igualar > 0 && t.s.misCartas && !(t.s.falta in { flop: 1, turn: 1, river: 1 })) {
      const no = e.tema === "persona" && e.persona === null ? "Eso no lo puedo saber: no veo sus cartas." : sale.texto;
      return { ...sale, texto: `${no} ${porque(con, { tema: "que_hago" }).texto}` };
    }
    return sale;
  }

  /** Lo que no es de póker: la IA, dos veces como mucho, o una frase hecha. */
  async platica(texto, { limpio }) {
    // Cada frase va sola: con lo hablado antes dentro, el modelo pequeño se hace bolas.
    const nombres = this.gente.map((p) => p.nombre), empieza = (t) => limpia(t).split(" ").slice(0, 3).join(" ");
    let sale = null;
    for (let vez = 0; vez < 2 && !sale && !sinIA(limpio); vez++) {
      const crudo = await this.ia.decir(texto, { otra: vez > 0 });
      if (crudo === null) break; // no está: no vale la pena insistir
      sale = comprobar(crudo, { pregunta: texto, nombres });
      if (sale && this.platicado.includes(empieza(sale))) sale = null; // siempre lo mismo cansa
    }
    if (sale) this.platicado = [...this.platicado, empieza(sale)].slice(-3);
    return { texto: sale ?? this.una(fraseHecha(limpio)), deLaIA: Boolean(sale) };
  }

  /** Cómo está la IA, para decirlo en el chat. */
  estado() {
    const { estado } = this.ia;
    return { despertando: estado === "despertando", estado: estado === "despertando" ? "Estoy despertando para platicar. De la partida ya te contesto." : estado === "sin" ? "Ahora solo hablo de la partida." : "" };
  }

  /** Tres preguntas que vienen al caso en este momento. */
  sugerencias() {
    const { juego } = this;
    if (!juego.partida) return ["¿Cómo se usa?", "¿Quién eres?", "¿Qué manos ganan?"];
    const { ventana: t } = juego, s = t.s, { tipo, cuales } = quePregunta(juego), otro = s.asientos.find((a) => a && a.asiento !== s.yo && a.asiento !== s.turno && (a.estado === "juega" || a.estado === "todo dentro"));
    if (tipo === "consejo") return ["¿Por qué?", s.asientos.some((a) => a?.estado === "juega" && a.asiento !== s.yo) ? "¿Y si me suben?" : "¿Qué tan buena es mi mano?", "¿Cómo voy?"];
    if (tipo === "accion" || tipo === "tenia") return [s.misCartas && t.sigo() ? "¿Qué tan buena es mi mano?" : "¿Cómo voy?", `¿Cómo juega ${s.asientos[s.turno].nombre}?`, "¿De quién me cuido?"];
    if (tipo === "cartas" && cuales === "mesa") return ["¿Qué cartas me sirven?", otro ? `¿Cómo juega ${otro.nombre}?` : "¿De quién me cuido?", "¿Cómo voy?"];
    if (tipo === "fin") return ["¿En qué me equivoqué?", "¿Qué pasó en la mano pasada?", "¿Cómo empiezo otra partida?"];
    if (tipo === "ganador") return ["¿Cómo voy?", "¿Cómo digo quién ganó?", "¿Hice bien?"];
    return s.numero === 0 ? ["¿Cómo se usa?", "¿Eres bueno?", "¿Qué manos ganan?"] : ["¿Qué pasó en la mano pasada?", "¿Cómo voy?", "¿En qué me equivoqué?"];
  }
}
