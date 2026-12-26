// Lo que comparten las pruebas: el bot cargado una vez, una carpeta para lo que escriben y un teclado de mentira.
import { mkdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { after } from "node:test";
import { Charla } from "../charla.mjs";
import { Disco } from "../disco.mjs";
import { cargarBot } from "../nucleo.mjs";
import { DE_LA_APP } from "./comun.mjs";

export const bot = cargarBot(DE_LA_APP);
export const PROGRAMA = fileURLToPath(new URL("..", import.meta.url));
/** Las pruebas solo escriben aquí, y se borra al acabar. */
export const TEMPORAL = join(PROGRAMA, "pruebas", `temporal-${process.pid}`);
after(() => rmSync(TEMPORAL, { recursive: true, force: true, maxRetries: 5 }));

let carpetas = 0;
export function carpetaNueva(nombre = "") {
  const carpeta = join(TEMPORAL, `${++carpetas}${nombre}`);
  mkdirSync(carpeta, { recursive: true });
  return carpeta;
}

/** Una mesa de cinco: tú con 1,500, Ana con 2,000, Beto con 1,200, Caro con 1,500 y Dani con 1,800. Reparte Dani. */
export const CINCO = ["ana beto caro dani", "1500 2000 1200 1500 1800", "", "", "", "dani"];

/** El programa entero sin la pantalla: se escribe línea a línea y se guarda lo que se vería. */
export class Sesion {
  constructor({ semilla = 4, carpeta = carpetaNueva() } = {}) {
    this.hora = Date.parse("2026-12-25T18:45:06");
    this.carpeta = carpeta;
    this.charla = new Charla({ bot, disco: new Disco({ carpetas: [carpeta], ahora: () => this.hora }), ahora: () => this.hora, semilla });
    this.pantalla = this.charla.abrir();
    this.tecleado = [];
  }
  /** Con las preguntas del principio ya contestadas. */
  static mesa(lineas = CINCO, como) {
    const sesion = new Sesion(como);
    sesion.escribe(...lineas);
    return sesion;
  }
  get pregunta() { return this.charla.indicador(); }
  get ventana() { return this.charla.partida.ventana; }
  /** Escribe esas líneas y devuelve lo que contesta a la última. */
  escribe(...lineas) {
    let dice = [];
    for (const linea of lineas) {
      this.pantalla.push(`${this.pregunta}${linea}`);
      dice = this.charla.entrada(linea);
      this.pantalla.push(...dice);
      this.tecleado.push(linea);
    }
    return dice;
  }
  pasan(minutos) { this.hora += minutos * 60_000; }
}
