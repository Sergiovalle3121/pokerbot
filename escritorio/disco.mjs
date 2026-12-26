// Dónde se guarda la partida. Cada línea que cambia algo se añade al final de un archivo y nada se reescribe: si se va la
// luz a media escritura, se pierde esa línea como mucho.
import { appendFileSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

/** La carpeta de siempre, fuera de OneDrive, y la de repuesto, junto al programa. */
export const carpetasDeSiempre = () => [
  process.env.BOT_DE_POKER_DATOS || (process.env.LOCALAPPDATA && join(process.env.LOCALAPPDATA, "BotDePoker")),
  fileURLToPath(new URL("./datos", import.meta.url)),
].filter(Boolean);

function sePuedeEscribir(carpeta) {
  try {
    mkdirSync(join(carpeta, "partidas"), { recursive: true });
    // Cada programa, con su nombre: con el mismo, dos abiertos a la vez se estorbaban y uno se iba a la carpeta de repuesto.
    const prueba = join(carpeta, "partidas", `prueba-${process.pid}.tmp`);
    writeFileSync(prueba, "");
    try { rmSync(prueba); } catch { /* la tiene cogida el antivirus: escribir, se puede */ }
    return true;
  } catch {
    return false;
  }
}

const dos = (n) => String(n).padStart(2, "0");
/** 2026-12-25 18-45-06 */
const fechaDe = (d) => `${d.getFullYear()}-${dos(d.getMonth() + 1)}-${dos(d.getDate())} ${dos(d.getHours())}-${dos(d.getMinutes())}-${dos(d.getSeconds())}`;

export class Disco {
  constructor({ carpetas = carpetasDeSiempre(), ahora = Date.now } = {}) {
    this.ahora = ahora;
    /** Null si no se puede guardar en ninguna. */
    this.carpeta = carpetas.find(sePuedeEscribir) ?? null;
  }

  /** De qué es la c, que vale de una partida a otra: "español", "ingles" o null. */
  get palos() {
    try {
      const { palos } = JSON.parse(readFileSync(join(this.carpeta, "ajustes.json"), "utf8"));
      return ["español", "ingles"].includes(palos) ? palos : null;
    } catch {
      return null;
    }
  }
  set palos(palos) { this.escribir("ajustes.json", (donde) => writeFileSync(donde, `${JSON.stringify({ palos })}\n`)); }

  /** Un fallo por dentro: con la línea y la partida, para poder repetirlo. */
  error(causa, linea, estado) {
    this.escribir("errores.txt", (donde) => appendFileSync(donde, `${new Date(this.ahora()).toISOString()}\n${causa?.stack ?? causa}\nLínea: ${JSON.stringify(linea)}\n${JSON.stringify(estado)}\n\n`));
  }
  escribir(archivo, haz) {
    if (!this.carpeta) return;
    try { haz(join(this.carpeta, archivo)); } catch { /* sin disco se sigue jugando */ }
  }

  /** Un cuaderno para una partida nueva, con la fecha y la hora de ahora. */
  nuevo() {
    if (!this.carpeta) return new Cuaderno(null, { ahora: this.ahora });
    let archivo, cuando = this.ahora();
    do archivo = join(this.carpeta, "partidas", `${fechaDe(new Date(cuando))}.jsonl`);
    while (existsSync(archivo) && (cuando += 1000));
    return new Cuaderno(archivo, { ahora: this.ahora });
  }

  /** La partida más nueva que se pueda leer: { cuaderno, fecha, apuntes }, o null. La fecha, con la hora como la lee una persona. */
  ultima() {
    if (!this.carpeta) return null;
    const donde = join(this.carpeta, "partidas");
    for (const nombre of readdirSync(donde).filter((f) => f.endsWith(".jsonl")).sort().reverse()) {
      let texto;
      try { texto = readFileSync(join(donde, nombre), "utf8"); } catch { continue; }
      const apuntes = texto.split("\n").flatMap((linea) => {
        try {
          const uno = JSON.parse(linea);
          return uno.estado?.mesa && uno.estado.ventana ? [uno] : [];
        } catch {
          return []; // una línea cortada
        }
      });
      if (apuntes.length > 0) return { cuaderno: new Cuaderno(join(donde, nombre), { ahora: this.ahora, n: apuntes.at(-1).n + 1, cortado: !texto.endsWith("\n") }), fecha: nombre.slice(0, 16).replace(/-(?=\d\d$)/, ":"), apuntes };
    }
    return null;
  }
}

/** El archivo de una partida. */
class Cuaderno {
  constructor(archivo, { ahora, n = 0, cortado = false }) { Object.assign(this, { archivo, ahora, n, cortado }); }

  /** Apunta una línea y cómo quedó todo. Devuelve si se pudo. */
  apuntar({ minuto, linea, quita = 0, estado }) {
    if (!this.archivo) return false;
    const apunte = { n: this.n, hora: new Date(this.ahora()).toISOString(), minuto: Math.round(100 * minuto) / 100, linea, ...(quita > 0 ? { quita } : {}), estado };
    try {
      // Si lo último quedó a medias, primero un salto: si no, esto se pegaría a la línea rota y también se perdería.
      appendFileSync(this.archivo, `${this.cortado ? "\n" : ""}${JSON.stringify(apunte)}\n`);
      this.n++;
      this.cortado = false;
      return true;
    } catch {
      this.cortado = true;
      return false;
    }
  }
}
