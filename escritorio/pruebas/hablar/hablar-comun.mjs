// Lo que comparten las pruebas del chat: una partida al azar y un chat con la IA que se quiera, o sin ella.
import { BARAJA, Ventanita, alAzar, de } from "./comun.mjs";
export * from "./comun.mjs";
export const { Hablador, BOTON } = await de("hablar/hablar.mjs");
export const SIN_IA = { despertar: async () => false, cerrar() {}, decir: async () => null };
export const chat = (t, { ia = SIN_IA, azar = () => 0 } = {}) => new Hablador({ juego: t.j, ia, azar });
export const NOMBRES = ["Ana", "Beto", "Carla", "Pedro", "Rogelio"];
export function mesa({ rivales = 5, fichas = 1500, ...lo } = {}) {
  const t = new Ventanita(), f = Array.isArray(fichas) ? fichas : Array(rivales + 1).fill(fichas);
  t.haz("nueva", { yo: { fichas: f[0] }, rivales: NOMBRES.slice(0, rivales).map((nombre, k) => ({ nombre, fichas: f[k + 1] })), ciegas: [10, 20], premios: "dos", ...lo });
  return t;
}
/** Juega al azar y llama a `mira(t, p)` en cada pregunta. */
export async function juegaAlAzar(t, a, pasos, mira = () => {}) {
  let mazo = [];
  for (let n = 0; n < pasos; n++) {
    const p = t.p; await mira(t, p);
    if (p.tipo === "fin" || p.tipo === "falta") return n;
    if (p.tipo === "cartas") { if (p.cuales === "mias") { mazo = a.barajar(BARAJA); t.haz("cartas", { mias: mazo.splice(0, 2) }); } else t.haz("cartas", { mesa: mazo.splice(0, p.cuantas) }); continue; }
    if (p.tipo === "consejo") { if (a.r() < 0.75) t.haz("hecho"); else t.juega(a.uno(p.otra.botones).tipo); continue; }
    if (p.tipo === "accion") { const x = a.r(); if (x < 0.42 || !p.subir?.cantidades.length) t.juega(p.botones[0].tipo); else if (x < 0.82) t.juega(p.botones.at(-1).tipo); else if (x < 0.97) t.juega("subir", a.uno(p.subir.cantidades)); else t.juega("todo"); continue; }
    if (p.tipo === "ganador") { t.haz("gana", { quienes: [a.uno(p.opciones).asiento] }); continue; }
    if (p.tipo === "sinFichas") { t.haz("sinFichas", {}); continue; }
    if (p.tipo === "tenia") { t.haz("tenia", {}); continue; }
    return n;
  }
  return pasos;
}
