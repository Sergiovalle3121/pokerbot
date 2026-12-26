// Las 500 decisiones de local/version_2/decisiones.json.gz, contadas al programa: de cada una, la mano como la
// lleva él y lo que recuerda de cada asiento. Sirven para comparar lo que ve y lo que calcula con el bot oficial.
import { readFileSync } from "node:fs";
import { gunzipSync } from "node:zlib";
import { actuar, repartir } from "../nucleo/mano.mjs";
import { desconocido, recordar } from "../nucleo/memoria.mjs";

export const LOCAL = new URL("../../local/", import.meta.url);
const DECISIONES = new URL("version_2/decisiones.json.gz", LOCAL);
const TIPO = { fold: "retirarse", check: "pasar", call: "igualar", raise_to: "subir" };

function jugar(mano, jugadas) {
  for (const { seat, action } of jugadas) {
    if (mano.turno !== seat) throw new Error(`le tocaba a ${mano.turno}, no a ${seat}`);
    actuar(mano, TIPO[action.kind], action.amount);
  }
  return mano;
}
/** Quién reparte en una mano acabada: con dos, la ciega pequeña; con más, el que está antes de ella. */
function reparte({ small_blind_seat: pequena, starting_stacks: fichas }) {
  if (fichas.filter((n) => n > 0).length === 2) return pequena;
  for (let k = 1; ; k++) if (fichas[(pequena + 6 - k) % 6] > 0) return (pequena + 6 - k) % 6;
}

/** Cada decisión: { o, mano, partida, pregunta, respuestas }. `o` es lo que ve el bot oficial. */
export function* decisionesOficiales() {
  for (const { hands, decisions } of JSON.parse(gunzipSync(readFileSync(DECISIONES))).tournaments) {
    const personas = Array.from({ length: 6 }, () => ({ sabe: desconocido() }));
    let vistas = 0;
    for (const { observation: o, hands: antes, seed, answers } of decisions) {
      for (; vistas < antes; vistas++) {
        const h = hands[vistas], mano = repartir({ boton: reparte(h), pequena: h.small_blind_seat, grande: h.big_blind_seat, sb: h.small_blind, bb: h.big_blind, ante: 0, fichas: h.starting_stacks, ciegaEntera: false });
        recordar(personas.map((p) => p.sabe), jugar(mano, h.actions), { completa: true, oficial: true });
      }
      const mano = repartir({ boton: o.button, pequena: o.small_blind_seat, grande: o.big_blind_seat, sb: o.small_blind, bb: o.big_blind, ante: 0, fichas: o.players.map((p) => p.stack + p.total_contribution), ciegaEntera: false });
      jugar(mano, o.action_history).tablero = [...o.board];
      yield { o, mano, partida: { numero: o.hand_number, premios: o.payouts, personas: structuredClone(personas) }, pregunta: { observation: o, hands: hands.slice(0, antes), seed }, respuestas: answers };
    }
  }
}
