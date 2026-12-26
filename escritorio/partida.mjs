// Una partida con su cuaderno: lo que se juega y dónde se va guardando. La usan la ventana y el modo JSON.
import { Ventana } from "./ventana.mjs";

/** Los minutos que se lleva jugando. Con el programa cerrado no corren. */
export function reloj(ahora, desde = 0) {
  const empieza = ahora();
  return () => desde + (ahora() - empieza) / 60_000;
}

export class Partida {
  constructor(ventana, cuaderno = null) {
    Object.assign(this, { ventana, cuaderno, guardada: true });
  }

  /** Estrena el cuaderno: lo primero que se guarda es cómo empieza. */
  static nueva(ventana, disco) {
    const partida = new Partida(ventana, disco.nuevo());
    partida.apuntar("nueva");
    return partida;
  }

  /** Vuelve a abrir la última partida guardada: { partida, fecha }, o null si no hay. */
  static ultima({ bot, disco, ahora, semilla }) {
    const hay = disco.ultima();
    if (!hay) return null;
    const { cuaderno, fecha, apuntes } = hay, pila = [], ultimo = apuntes.at(-1);
    // Para poder deshacer: cada línea, con cómo estaba todo antes de ella.
    apuntes.slice(1).forEach(({ linea, quita }, k) => {
      if (quita) pila.length = Math.max(0, pila.length - quita);
      else pila.push({ linea, estado: apuntes[k].estado });
    });
    return { partida: new Partida(Ventana.abrir({ bot, semilla, minuto: reloj(ahora, ultimo.minuto) }, ultimo.estado, pila), cuaderno), fecha };
  }

  /** ¿Se acabó y no se puede seguir? Sin torneo siempre se puede: basta una recompra. */
  get acabada() { return this.ventana.s.torneo && this.ventana.acabo() !== null; }

  /** ¿Está guardada tal como va ahora? */
  get enDisco() { return this.guardada && Boolean(this.cuaderno?.archivo); }

  /** Una línea del dueño. Una mano suelta no deja rastro. */
  entrada(linea) {
    const { ventana } = this, dice = ventana.entrada(linea);
    if (ventana.cambio && !ventana.fuera) this.apuntar(linea, ventana.cambio.quita);
    return dice;
  }

  apuntar(linea, quita) {
    const { ventana, cuaderno } = this;
    if (cuaderno) this.guardada = cuaderno.apuntar({ minuto: ventana.minuto(), linea, quita, estado: ventana.guardar() });
  }
}
