// La mesa llena: que sin torneo, con tres, cuatro o cinco, la red vea y conteste lo mismo que en una mesa de seis donde los
// primeros se retiran, y que en las demás mesas no cambie nada. Lo que gana está medido fuera: docs/encargo-mas-mesas.md.
import assert from "node:assert/strict";
import { test } from "node:test";
import { nuevaMesa } from "../nucleo.mjs";
import { carta, fuerza } from "../nucleo/cartas.mjs";
import { comoLaConoce } from "../nucleo/hondo.mjs";
import { mesaLlena } from "../nucleo/llena.mjs";
import { actuar, opciones, repartir } from "../nucleo/mano.mjs";
import { cargarBot } from "../nucleo/modelo.mjs";
import { mirar } from "../nucleo/vista.mjs";
import { desconocido } from "../nucleo/memoria.mjs";
import { alAzar } from "./azar.mjs";

const TIPO = (k) => (k === 0 ? "retirarse" : k === 1 ? "igualar" : "subir"), bot = cargarBot(undefined, { espera: 600_000 });
const MIAS = ["As", "Kd"].map(carta), MESAS = [0, 3, 4, 5].map((hay) => ["Kc", "7d", "2s", "9h", "4c"].slice(0, hay).map(carta)), FUERZAS = MESAS.map((cartas) => fuerza(...MIAS, cartas));
const ver = (mano) => mirar(mano, MIAS, MESAS[mano.ronda], FUERZAS[mano.ronda], { premios: [600], avance: 0, siguiente: mano.bb, personas: Array.from({ length: 6 }, desconocido) });
const da = (reparto) => repartir({ sb: 10, bb: 20, ante: 0, ciegaEntera: false, ...reparto });

test("la red ve lo mismo que en una mesa de seis donde los primeros se retiran", () => {
  const { r, entre } = alAzar(4);
  let iguales = 0;
  for (let n = 0; n < 1500; n++) {
    const son = 3 + (n % 3), gira = entre(0, 5), fichas = Array.from({ length: son }, () => (n % 2 ? 2000 : entre(300, 6000))), enMedio = [...fichas].sort((a, b) => a - b)[son >> 1];
    const suyos = fichas.map((_, k) => (gira + k) % 6), pocas = Array(6).fill(0);
    suyos.forEach((i, k) => { pocas[i] = fichas[k]; });
    const poca = da({ boton: suyos.at(-1), pequena: suyos[0], grande: suyos[1], fichas: pocas }), seis = da({ boton: 5, pequena: 0, grande: 1, fichas: [...fichas.slice(0, 2), ...Array(6 - son).fill(enMedio), ...fichas.slice(2)] });
    for (let k = son; k < 6; k++) actuar(seis, "retirarse");
    while (!seis.acabada) {
      const { mano, quien } = mesaLlena(poca);
      assert.equal(quien[seis.turno], poca.turno);
      assert.deepEqual(ver(comoLaConoce(mano) ?? mano), ver(comoLaConoce(seis) ?? seis));
      assert.deepEqual(mano.historia, seis.historia);
      const hay = opciones(seis), puede = [...hay.keys()].filter((k) => hay[k] >= 0), k = puede[Math.floor(r() ** 1.6 * puede.length)];
      assert.deepEqual(opciones(poca), hay);
      for (const mesa of [poca, seis]) actuar(mesa, TIPO(k), hay[k]);
      iguales++;
    }
    assert.ok(poca.acabada);
  }
  assert.ok(iguales > 8000, `${iguales} decisiones`);
});

/** Yo subo desde el asiento de antes del botón, me paga la ciega grande y llegamos a la última carta. */
function hastaElFinal(faltan, { fichas = 1500, ...opciones } = {}) {
  const nombres = ["Ana", "Luis", ...Array.from({ length: faltan }, (_, k) => `Falta ${k}`), "Yo", "Eva"], salen = [];
  const mesa = nuevaMesa({ bot, jugadores: nombres.map((nombre) => ({ nombre, fichas })), yo: nombres.indexOf("Yo"), ciegas: [10, 20], semilla: 1, ...opciones });
  const apunta = () => { const { jugadas, porque, elegida } = mesa.consejo(); salen.push([porque, elegida.texto, jugadas.map((j) => [j.texto, j.probabilidad])]); };
  mesa.empezarMano({ boton: nombres.length - 1, cartas: ["Kh", "Jd"] });
  for (let k = 0; k < faltan; k++) mesa.accion(null, "retirarse");
  apunta();
  mesa.accion(null, { tipo: "subir", a: 60 });
  for (const que of ["retirarse", "retirarse", "igualar"]) mesa.accion(null, que);
  for (const cartas of [["Kc", "7d", "2s"], ["9h"], ["4c"]]) {
    mesa.cartas(cartas);
    mesa.accion(null, "pasar");
    apunta();
    mesa.accion(null, "pasar");
  }
  return salen;
}

test("aconseja lo mismo que en esa mesa de seis, y también calcula la última carta", () => {
  const cuatro = hastaElFinal(0);
  assert.deepEqual(cuatro, hastaElFinal(2));
  assert.deepEqual(cuatro.map(([porque]) => porque), ["red", "red", "red", "calculo"]);
  assert.deepEqual(hastaElFinal(0, { fichas: 5000 }), hastaElFinal(2, { fichas: 5000 }), "y con muchas fichas");
});

test("lo calculado se recuerda en la mano de verdad", () => {
  const mesa = nuevaMesa({ bot, jugadores: ["Yo", "Ana", "Luis"].map((nombre) => ({ nombre, fichas: 1500 })), ciegas: [10, 20], semilla: 1 });
  mesa.empezarMano({ boton: 0, cartas: ["Ah", "Ad"] });
  mesa.accion(null, { tipo: "subir", a: 60 });
  for (const que of ["retirarse", "igualar"]) mesa.accion(null, que);
  for (const cartas of [["Kc", "7d", "2s"], ["9h"], ["4c"]]) { mesa.cartas(cartas); mesa.accion(null, "pasar"); if (cartas[0] !== "4c") mesa.accion(null, "pasar"); }
  const antes = mesa.consejo();
  assert.equal(antes.porque, "calculo");
  assert.ok(mesa.consejo().milisegundos < 50);
  assert.deepEqual(mesa.consejo({ calcula: "recordado" }).jugadas, antes.jugadas);
  assert.ok(mesa.guardar().mano.calculado);
});

test("en torneo, y con dos o con seis, no cambia nada", () => {
  for (const [son, opciones] of [[4, { premios: [390, 210] }], [2, {}], [6, {}]]) {
    const mesa = nuevaMesa({ bot, jugadores: Array.from({ length: son }, (_, i) => ({ nombre: `J${i}`, fichas: 1500 })), ciegas: [10, 20], semilla: 1, ...opciones });
    mesa.empezarMano({ boton: son === 2 ? 0 : son - 3 < 1 ? 1 : son - 3, cartas: ["Kh", "Jd"] });
    while (!mesa.situacion().meToca) mesa.accion(null, "igualar");
    const partes = bot.probabilidades(mesa.entradas());
    for (const { indice, probabilidad } of mesa.consejo().jugadas) assert.ok(Math.abs(probabilidad - partes[indice]) < 1e-6, `${son} jugadores`);
  }
});

test("con las ciegas o el botón fuera de su sitio, la red ve la mesa como está", () => {
  const fichas = [1500, 1500, 1500, 1500, 0, 0];
  assert.ok(mesaLlena(da({ boton: 3, pequena: 0, grande: 1, fichas })));
  assert.equal(mesaLlena(da({ boton: 3, pequena: -1, grande: 1, fichas })), null, "nadie pone la pequeña");
  assert.equal(mesaLlena(da({ boton: 4, pequena: 0, grande: 1, fichas })), null, "el botón está donde no hay nadie");
});
