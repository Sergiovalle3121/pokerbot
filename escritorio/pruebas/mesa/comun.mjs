// Lo que comparten las pruebas: el programa, un azar que se repite y una ventana de mentira que habla con el servidor de verdad.
import { existsSync, mkdirSync, rmSync } from "node:fs";
import { join, resolve } from "node:path";
import { after } from "node:test";
import { pathToFileURL } from "node:url";

export const PROGRAMA = resolve(process.env.PROGRAMA ?? join(import.meta.dirname, "..", ".."));
export const de = (archivo) => import(pathToFileURL(join(PROGRAMA, archivo)).href);
const TEMPORAL = join(import.meta.dirname, `temporal-${process.pid}`);
process.env.BOT_DE_POKER_DATOS = join(TEMPORAL, "siempre");
after(() => rmSync(TEMPORAL, { recursive: true, force: true, maxRetries: 5 }));
let carpetas = 0;
export const carpetaNueva = () => { const c = join(TEMPORAL, String(++carpetas)); mkdirSync(c, { recursive: true }); return c; };

// Con el bot de la app, que no calcula y contesta al momento. En una copia ya hecha (PROGRAMA), con el que traiga.
export const { cargarBot } = await de("nucleo.mjs"), bot = cargarBot(existsSync(join(PROGRAMA, "bot")) ? undefined : join(PROGRAMA, "..", "models"));
const { Juego } = await de("juego.mjs"), { Disco } = await de("disco.mjs");

export function alAzar(semilla) {
  let estado = semilla | 0;
  const r = () => { estado = (estado + 0x6d2b79f5) | 0; let t = Math.imul(estado ^ (estado >>> 15), 1 | estado); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 2 ** 32; };
  const uno = (lista) => lista[Math.floor(r() * lista.length)], barajar = (lista) => lista.map((x) => [r(), x]).sort((a, b) => a[0] - b[0]).map(([, x]) => x);
  return { r, uno, barajar, entre: (a, b) => a + Math.floor(r() * (b - a + 1)) };
}
export const BARAJA = [..."AKQJT98765432"].flatMap((v) => [..."shdc"].map((p) => v + p));

/** Una partida con los botones a mano: `t.haz("jugada", { tipo: "pasar" })` devuelve lo que se vería. */
export class Ventanita {
  constructor({ carpeta = carpetaNueva(), semilla = 4, ahora } = {}) {
    Object.assign(this, { carpeta, clics: 0 });
    this.j = new Juego({ bot, disco: new Disco({ carpetas: [carpeta] }), semilla, ...(ahora ? { ahora } : {}) });
  }
  static mesa(rivales = 5, { fichas = 1500, como = {}, ...lo } = {}) {
    const t = new Ventanita(como), f = Array.isArray(fichas) ? fichas : Array(rivales + 1).fill(fichas);
    t.haz("nueva", { yo: { fichas: f[0] }, rivales: f.slice(1).map((n, k) => ({ nombre: `Jugador ${k + 1}`, fichas: n })), ciegas: [10, 20], ...lo });
    return t;
  }
  get v() { return this.j.vista(); }
  get p() { return this.v.pregunta; }
  intenta(haz, lo = {}) { return this.j.pedir({ haz, n: this.j.n, ...lo }); }
  haz(haz, lo) { const r = this.intenta(haz, lo); if (!r.bien) throw new Error(`${haz} ${JSON.stringify(lo)}: ${r.error}`); return r.vista; }
  no(haz, lo) { const antes = JSON.stringify(this.v), r = this.intenta(haz, lo); if (r.bien) throw new Error(`${haz} no tenía que valer`); if (JSON.stringify(this.v) !== antes) throw new Error(`${haz} cambió algo`); return r.error; }
  juega(tipo, a) { return this.haz("jugada", a === undefined ? { tipo } : { tipo, a }); }
  de(asiento) { return this.v.mesa.asientos.find((a) => a.asiento === asiento); }
  fichas() { return Object.fromEntries(this.j.ventana.s.asientos.filter(Boolean).map((a) => [a.asiento, a.fichas])); }
  suma() { return this.j.ventana.suma(); }
}
