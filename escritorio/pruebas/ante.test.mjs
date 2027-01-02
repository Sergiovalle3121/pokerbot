// El ante: que sin él no cambie nada, que con él la red vea la mano como la conoce, y que lo que sale se pueda jugar.
// Lo que gana está medido fuera de aquí: ver docs/encargo-mas-mesas.md.
import assert from "node:assert/strict";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { cargarBot, nuevaMesa } from "../nucleo.mjs";
import { comoSinAnte, delBoteDeVerdad, sinAnte } from "../nucleo/ante.mjs";
import { actuar, bote, maximo, minimo, opciones, repartir } from "../nucleo/mano.mjs";
import { alAzar } from "./azar.mjs";

const manoDe = (fichas, ante) => repartir({ boton: 0, pequena: 1, grande: 2, sb: 10, bb: 20, ante, fichas, ciegaEntera: true });
const SEIS = [1500, 1500, 1500, 1500, 1500, 1500];

test("sin ante, la mano es la misma", () => {
  const mano = manoDe(SEIS, 0);
  assert.equal(sinAnte(mano), mano);
  assert.equal(comoSinAnte(mano), mano);
});

test("mientras nadie sube no hay ante; después está en el bote, pero no lo puso nadie", () => {
  const mano = manoDe(SEIS, 3), antes = comoSinAnte(mano);
  assert.deepEqual([mano.total, bote(mano)], [[3, 13, 23, 3, 3, 3], 48]);
  assert.deepEqual([antes.total, bote(antes), antes.ante], [[0, 10, 20, 0, 0, 0], 30, 0]);
  actuar(mano, "igualar");
  assert.equal(bote(comoSinAnte(mano)), 50, "que uno iguale no es subir");
  actuar(mano, "subir", 80);
  const despues = comoSinAnte(mano);
  assert.deepEqual([despues.total, bote(despues), bote(mano)], [[0, 10, 20, 20, 80, 0], 148, 148]);
  assert.deepEqual(opciones(despues), opciones(mano), "y los tamaños son los del bote de verdad");
  assert.deepEqual([mano.total, mano.ante], [[3, 13, 23, 23, 83, 3], 3], "la mano de verdad no se toca");
});

test("a quien no le llega para el ante se le quita lo que puso", () => {
  const { total, inicio, fichas } = sinAnte(manoDe([1500, 1500, 1500, 2, 1500, 1500], 3));
  assert.deepEqual([total, inicio[3]], [[0, 10, 20, 0, 0, 0], 0]);
  total.forEach((n, i) => assert.equal(n + fichas[i], inicio[i]));
});

test("en miles de manos con ante, todo lo que sale se puede jugar", () => {
  const { r: azar, entre } = alAzar(8);
  let cuantas = 0;
  for (let n = 0; n < 4000; n++) {
    const cuantos = 2 + (n % 5), mano = manoDe(Array.from({ length: 6 }, (_, i) => (i < cuantos ? entre(1, 2500) : 0)), [1, 3, 5, 20][n % 4]);
    while (!mano.acabada) {
      const vista = comoSinAnte(mano), son = opciones(vista), hasta = delBoteDeVerdad(mano, vista), puede = opciones(mano).some((h, k) => k > 1 && h >= 0);
      hasta.forEach((h, k) => {
        assert.equal(h >= 0, son[k] >= 0);
        if (k > 1 && h >= 0) assert.ok(puede && h <= maximo(mano) && (h >= minimo(mano) || h === maximo(mano)));
      });
      const hay = [...hasta.keys()].filter((k) => hasta[k] >= 0), k = hay[Math.floor(azar() * hay.length)];
      actuar(mano, k === 0 ? "retirarse" : k === 1 ? "igualar" : "subir", hasta[k]);
      cuantas++;
    }
  }
  assert.ok(cuantas > 10000);
});

// La versión 2, al verlo, se retira bastante más: con ella se midió lo que gana esconderlo. La 3, solo un poco más.
const VERSION_2 = fileURLToPath(new URL("../../local/version_2/nuevo.manifest.json", import.meta.url));
for (const [cual, donde, deMas] of [["el bot del programa", undefined, 0], ["la versión 2", VERSION_2, 2]]) test(`con ante entra en las mismas manos que sin él, y no en menos: ${cual}`, () => {
  const bot = cargarBot(donde), seRetira = (ante, fichas, reglas) => {
    let suma = 0;
    for (const alta of "AKQJT98") for (const baja of "KQJT9876") for (const palo of "sh") {
      if (alta + palo === `${baja}s`) continue;
      const mesa = nuevaMesa({ bot, jugadores: SEIS.map((_, i) => ({ nombre: `J${i}`, fichas })), yo: 3, ciegas: [10, 20], ante, premios: [390, 210], niveles: "bot", reglas });
      mesa.empezarMano({ boton: 0, cartas: [`${alta}s`, `${baja}${palo}`] });
      suma += mesa.consejo().jugadas.find((j) => j.tipo === "retirarse")?.probabilidad ?? 0;
    }
    return suma;
  };
  const con = seRetira(3, 1503), sin = seRetira(0, 1500), viendolo = seRetira(3, 1503, "oficial");
  assert.ok(Math.abs(con - sin) < 0.5, `${con} y ${sin}`);
  assert.ok(viendolo > sin + deMas, `si lo viera se retiraría más: ${viendolo} y ${sin}`);
});
