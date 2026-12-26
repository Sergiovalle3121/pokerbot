// El programa entero visto como una charla: entra una línea y salen las que hay que enseñar. Lleva las preguntas del
// principio, la partida, y guardar y volver a abrir. No sabe nada del teclado ni de la pantalla: eso es de consola.mjs.
import { leerOrden, limpiar } from "./lengua.mjs";
import { ErrorDeMesa } from "./nucleo.mjs";
import { Partida, reloj } from "./partida.mjs";
import { Principio } from "./principio.mjs";
import { cuantos } from "./texto.mjs";
import { FalloInterno } from "./ventana.mjs";

const SIN_DISCO = "Ojo: no puedo guardar. Si cierras, se pierde la partida.";

export class Charla {
  /** `ahora` y `semilla` solo se dan en las pruebas. */
  constructor({ bot, disco, ahora = Date.now, semilla }) {
    Object.assign(this, { bot, disco, ahora, semilla, palos: disco.palos, cerrada: false });
    this.oferta = null; // una partida a medias, mientras no se sepa si se sigue
    this.principio = null; // las preguntas, mientras se contestan
    this.partida = null; // lo que se está jugando
    this.dejada = null; // la partida de la que se salió con «nueva»
  }

  /** Lo que se enseña al abrir. */
  abrir() {
    const dice = this.disco.carpeta ? [] : [SIN_DISCO];
    try {
      const ultima = Partida.ultima(this);
      if (ultima && !ultima.partida.acabada) this.oferta = ultima;
    } catch (error) {
      if (!(error instanceof ErrorDeMesa)) this.disco.error(error, "(al abrir)", null);
      dice.push("La partida a medias no la puedo abrir: se guardó con otra versión del programa.");
    }
    if (!this.oferta) this.preguntar();
    return dice;
  }
  preguntar() {
    this.principio = new Principio({ bot: this.bot, palos: this.palos, semilla: this.semilla, minuto: reloj(this.ahora) });
    this.partida = null;
  }

  indicador() {
    if (this.principio) return this.principio.indicador();
    if (this.partida) return this.partida.ventana.indicador();
    const { s } = this.oferta.partida.ventana, juegan = s.asientos.filter((a) => a?.fichas > 0 || a?.enElBote > 0).length;
    return `Hay una partida a medias, del ${this.oferta.fecha}: mano ${s.falta === "mano" ? s.numero + 1 : s.numero}, ${cuantos(juegan, "jugador", "jugadores")}. ¿La sigues? (Enter = sí; nueva = otra)> `;
  }

  entrada(linea) {
    try {
      return this.leer(linea);
    } catch (error) {
      const fallo = error instanceof FalloInterno ? error : { causa: error, linea, estado: null };
      this.disco.error(fallo.causa, fallo.linea, fallo.estado);
      return ["Algo falló por dentro y no apunté nada. Escríbelo de otra forma."];
    }
  }

  leer(linea) {
    const texto = limpiar(linea).trim(), [orden, resto] = leerOrden(texto) ?? [], suelta = this.partida?.ventana.fuera;
    if (orden === "fin" && resto === "" && !suelta) return this.cerrar();
    if (orden === "nueva" && /^(?:partida|mesa)?$/.test(resto)) {
      if (this.partida && !(suelta && !suelta.mesa)) this.dejada = this.partida;
      this.oferta = null;
      this.preguntar();
      return this.dejada ? [`Otra partida. ${this.dejada.enDisco ? "La de antes queda guardada; para volver a ella: u." : "Para volver a la de antes: u."}`] : [];
    }
    if (this.oferta) return this.contestarOferta(texto);
    if (this.principio) return this.contestar(linea, texto);
    // Una mano suelta sin partida detrás: al salir se vuelve a la primera pregunta.
    if (orden === "fin" && resto === "" && !suelta.mesa) {
      this.preguntar();
      return [];
    }
    const { partida } = this, seGuardaba = partida.guardada, dice = partida.entrada(linea);
    this.recordarPalos();
    return seGuardaba && !partida.guardada ? [...dice, SIN_DISCO] : dice;
  }

  contestarOferta(texto) {
    if (/^(?:no?|otra)$/.test(texto)) {
      this.oferta = null;
      this.preguntar();
      return [];
    }
    if (!/^(?:si?|seguir|sigo|la sigo|)$/.test(texto)) return ["Enter para seguirla, o nueva para empezar otra."];
    ({ partida: this.partida } = this.oferta);
    this.oferta = null;
    this.partida.ventana.v.palos = this.palos ?? this.partida.ventana.v.palos; // lo último que dijo, aunque fuera en una mano suelta
    return this.partida.ventana.ponerAlDia();
  }

  contestar(linea, texto) {
    const { principio, dejada } = this;
    if (texto === "u" && principio.paso === 0 && dejada) {
      Object.assign(this, { principio: null, partida: dejada, dejada: null });
      return ["Vuelves a la partida de antes.", ...this.partida.ventana.ponerAlDia()];
    }
    const dice = principio.entrada(linea), { lista } = principio;
    if (!lista) return dice;
    this.principio = null;
    // Una mano suelta no se guarda, y desde ella aún se puede volver a la partida de antes.
    this.partida = lista.fuera ? new Partida(lista) : Partida.nueva(lista, this.disco);
    if (!lista.fuera) this.dejada = null;
    return dice;
  }

  recordarPalos() {
    const { palos } = this.partida.ventana.v;
    if (palos !== this.palos) this.palos = this.disco.palos = palos;
  }

  cerrar() {
    this.cerrada = true;
    const jugada = this.partida ?? this.oferta?.partida ?? this.dejada;
    return [jugada?.enDisco && !jugada.acabada ? "Guardado. Para seguir, abre el programa otra vez." : "Hasta luego."];
  }
}
