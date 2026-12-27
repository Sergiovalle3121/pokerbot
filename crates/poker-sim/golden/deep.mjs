// Writes some deep hands as the program of the owner shows them to the network, and what it can do in each one, for the
// test of src/deep.rs. After a change to escritorio/nucleo/hondo.mjs:   node golden/deep.mjs > golden/deep.jsonl
import { alAzar } from "../../../escritorio/pruebas/azar.mjs";
import { fuerza } from "../../../escritorio/nucleo/cartas.mjs";
import { comoLaConoce, deVerdad } from "../../../escritorio/nucleo/hondo.mjs";
import { IGUALAR, RETIRARSE, TODO, actuar, opciones, repartir } from "../../../escritorio/nucleo/mano.mjs";
import { desconocido } from "../../../escritorio/nucleo/memoria.mjs";
import { mirar } from "../../../escritorio/nucleo/vista.mjs";

const { r, de, entre, barajar } = alAzar(27), CASES = Number(process.argv[2] ?? 200), LEVELS = [[10, 20], [15, 30], [25, 50], [40, 80], [60, 120]];
const nobody = Array.from({ length: 6 }, desconocido);

/** FNV-1a of 64 bits: enough to know whether two rows are the same. */
const digest = (row) => row.reduce((h, byte) => ((h ^ BigInt(byte)) * 0x100000001b3n) & 0xffffffffffffffffn, 0xcbf29ce484222325n).toString(16).padStart(16, "0");

for (let written = 0; written < CASES; ) {
  const seats = entre(2, 6), level = entre(0, LEVELS.length - 2), into = entre(0, 11), [sb, bb] = LEVELS[level], prizes = seats === 2 || r() < 0.3 ? [390, 210] : [600];
  // As many for everybody, or each one its own.
  const same = r() < 0.5 ? entre(76, 300) : 0, stacks = Array.from({ length: seats }, () => (same || entre(10, 300)) * bb + entre(0, 9)), button = entre(0, seats - 1);
  const small = seats === 2 ? button : (button + 1) % seats, cards = barajar(Array.from({ length: 52 }, (_, i) => i)), actions = [];
  const hand = repartir({ boton: button, pequena: small, grande: (small + 1) % seats, sb, bb, ante: 0, fichas: [...stacks, ...new Array(6 - seats).fill(0)], ciegaEntera: false });
  Object.assign(hand, { avance: into / 12, siguiente: LEVELS[level + 1][1] });
  while (!hand.acabada && written < CASES) {
    const seen = comoLaConoce(hand), can = opciones(hand);
    if (seen && r() < 0.15) {
      const mine = cards.slice(2 * hand.turno, 2 * hand.turno + 2), board = cards.slice(12, 12 + [0, 3, 4, 5][hand.ronda]), could = opciones(seen);
      const row = mirar(seen, mine, board, fuerza(...mine, board), { premios: prizes, avance: seen.avance, siguiente: seen.siguiente, personas: nobody });
      const { partes, hasta } = deVerdad(hand, seen, Float32Array.from(could, (to) => (to < 0 ? 0 : 1)));
      const answers = could.flatMap((to, k) => (to < 0 ? [] : [[k, k === TODO && partes[TODO] === 0 ? hasta[partes.findIndex((p, j) => j > IGUALAR && p > 1)] ?? hasta[TODO - 1] : hasta[k]]]));
      console.log(JSON.stringify({ stacks, button, completed: 12 * level + into, prizes, actions, cards: mine, board, larger: seen.bb > bb, inputs: digest(row), answers }));
      written++;
    }
    // Raises now and then, of any size, so that there are pots of all kinds.
    const raises = [2, 3, 4, 5, 6, 7, 8, ...(r() < 0.1 ? [TODO] : [])].filter((k) => can[k] >= 0), k = r() < 0.35 && raises.length ? de(raises) : can[RETIRARSE] >= 0 && r() < 0.2 ? RETIRARSE : IGUALAR;
    actions.push(k === RETIRARSE ? "fold" : k === IGUALAR ? "call" : can[k]);
    actuar(hand, k === RETIRARSE ? "retirarse" : k === IGUALAR ? "igualar" : "subir", can[k]);
  }
}
