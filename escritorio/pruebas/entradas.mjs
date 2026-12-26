// ¿Ve el programa lo mismo que el bot oficial? Repite las 237 decisiones con las que el proyecto fija sus
// entradas (crates/poker-policy/golden/observation.v2.bin) y compara los 546 números de cada una.
import { createHash } from "node:crypto";
import { nuevaMesa } from "../nucleo.mjs";
import { cargarBot, HUELLA_DE_LAS_ENTRADAS } from "../nucleo/modelo.mjs";
import { repartir } from "../nucleo/mano.mjs";
import { carta, fuerza } from "../nucleo/cartas.mjs";
import { DONDE, mirar } from "../nucleo/vista.mjs";
import { Barajas, Cuenta, DE_LA_APP, leerBrotli } from "./comun.mjs";

const cuenta = new Cuenta("Las entradas de la red"), bot = cargarBot(DE_LA_APP), oficial = leerBrotli("observation.v2.bin.br"), nombres = [];
const premios = [390, 210];

// Los nombres, en su orden, y la huella de todo junto: es la que lleva el manifiesto del bot.
const primera = repartir({ boton: 0, pequena: 1, grande: 2, sb: 10, bb: 20, ante: 0, fichas: new Array(6).fill(1500), ciegaEntera: false });
const nadie = new Array(6).fill({ manos: 0, entro: 0, subio: 0, leSubieron: 0, seRetiro: 0, resubio: 0, jugadas: 0, aposto: 0, leApostaron: 0, cedio: 0, todo: 0, quieto: 0 });
mirar(primera, [0, 1], [], new Uint8Array(12), { premios, avance: 0, siguiente: 30, personas: nadie }, nombres);
const huella = createHash("sha256").update("observation.v2\ndiscrete_bets.v2");
for (const nombre of nombres) huella.update(`\n${nombre}`);
cuenta.igual(huella.update("\n").update(oficial).digest("hex"), HUELLA_DE_LAS_ENTRADAS, "la huella de las entradas");

for (const [nombre, k] of Object.entries(DONDE)) cuenta.igual(nombres[k], nombre, "dónde está una entrada");

let fila = 0;
const comparar = (sale) => {
  const espera = oficial.subarray(fila * 546, (fila + 1) * 546);
  for (let k = 0; k < 546; k++) cuenta.ver(sale[k] === espera[k], () => `decisión ${fila}, ${nombres[k]}: sale ${sale[k]} y tenía que salir ${espera[k]}`);
  fila++;
};

/** Juega un torneo con las reglas y las cartas del oficial; `decide` recibe la mesa y devuelve una jugada. */
function jugar(fichas, manos, decide) {
  const mesa = nuevaMesa({ bot, jugadores: fichas.map((n, i) => ({ nombre: `p${i}`, fichas: n })), yo: null, premios, niveles: "bot", reglas: "oficial" });
  const barajas = new Barajas(4);
  let quedan = fichas.map((_, i) => i);
  for (let n = 0; n < manos && quedan.length > 1; n++) {
    const { boton } = mesa.empezarMano(), { manos: suyas, tablero } = barajas.repartir(boton, quedan);
    for (;;) {
      const { falta, calle, turno, tablero: vistas } = mesa.situacion();
      if (falta === "resultado" || falta === "terminar") break;
      if (falta !== "accion") mesa.cartas({ mesa: tablero.slice(vistas.length, { flop: 3, turn: 4, river: 5 }[calle]) });
      else mesa.accion(turno, decide(mesa, turno, suyas[turno]));
    }
    mesa.cartas({ mesa: tablero.slice(mesa.situacion().tablero.length) });
    const { fichas: tienen } = mesa.terminarMano({ manos: Object.fromEntries(quedan.map((i) => [i, suyas[i]])) });
    quedan = quedan.filter((i) => tienen[i] > 0);
  }
}
const aJugada = ({ indice, exacta }) => (indice === 0 ? "retirarse" : indice === 1 ? "igualar" : { tipo: "subir", a: exacta });

// Un torneo entero jugado al azar, del que se guardó una decisión de cada cuatro.
let azar = 81n, decision = 0;
jugar(new Array(6).fill(1500), Infinity, (mesa, asiento, cartas) => {
  if (decision++ % 4 === 0) comparar(mesa.entradas({ asiento, cartas }));
  azar = (azar * 6364136223846793005n + 1n) & ((1n << 64n) - 1n);
  const puede = mesa.jugadas(), que = Number(azar >> 60n), con = (k) => puede.find((j) => j.indice === k);
  const elige = que <= 6 ? con(1) : que <= 12 ? puede[0] : que <= 14 ? con(2) : puede[Number((azar >> 33n) % BigInt(puede.length))];
  return aJugada(elige ?? puede[0]);
});
// Una mano en la que todos van con todo, con pocas fichas o muy desiguales.
for (const fichas of [new Array(6).fill(30), new Array(3).fill(15), [4400, 200, 4400], [18, 5982], [5982, 18]]) {
  jugar(fichas, 1, (mesa, asiento, cartas) => {
    comparar(mesa.entradas({ asiento, cartas }));
    return aJugada(mesa.jugadas().at(-1));
  });
}
// Tableros que casi nunca salen, puestos en la primera decisión de un torneo.
for (const caso of [
  "As Ks|Qs 7s 2d", "9s 8s|Qs 7s 2d", "Ks 8s|As 7s 2d", "Qs Qd|Js 7d 2c", "9s 9d|Js 7d 2c", "As 7d|Ac 7h 2d", "7s 7d|Ac 7h 2d Kc", "As 3d|2c 4h 9d",
  "9s 8d|7c 6h 5d", "As Kd|8c 7h 6d 5s", "2h 3h|As Qs 7s 5s 2s", "2s 2d|9c 9h 4d Kc 9s", "As Kd|Jc Jd Jh Js Qd", "9s 8s|7s 6s 5s 2d Ah",
]) {
  const [mias, tablero] = caso.split("|").map((cartas) => cartas.split(" ").map(carta));
  comparar(mirar({ ...primera, ronda: tablero.length - 2 }, mias, tablero, fuerza(...mias, tablero), { premios, avance: 0, siguiente: 30, personas: nadie }));
}
cuenta.igual(fila, oficial.length / 546, "cuántas decisiones");
cuenta.acabar(`${fila} decisiones de ${nombres.length} números, y la huella del manifiesto.`);
