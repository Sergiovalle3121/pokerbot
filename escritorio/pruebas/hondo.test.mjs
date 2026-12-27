// Las manos hondas: que con las fichas de siempre no cambie nada, que con más la red las vea como las conoce, y que lo
// que sale se pueda jugar. Lo que gana y lo que cuesta está medido fuera de aquí: ver docs/encargo-mas-mesas.md.
import assert from "node:assert/strict";
import { test } from "node:test";
import { nuevaMesa } from "../nucleo.mjs";
import { BOTES, HONDO, PARECEN, comoLaConoce, deVerdad } from "../nucleo/hondo.mjs";
import { actuar, bote, maximo, minimo, opciones, paraIgualar, repartir, sigueVivo } from "../nucleo/mano.mjs";
import { alAzar } from "./azar.mjs";

const TIPO = (k) => (k === 0 ? "retirarse" : k === 1 ? "igualar" : "subir");
const mesaDe = (cuantos, fichas, cartas) => {
  const mesa = nuevaMesa({ jugadores: Array.from({ length: cuantos }, (_, i) => ({ nombre: `J${i}`, fichas })), ciegas: [10, 20], semilla: 3 });
  mesa.empezarMano({ boton: 1, cartas });
  while (mesa.situacion().falta === "accion" && !mesa.situacion().meToca) mesa.accion(null, "retirarse");
  return mesa;
};
const cuanto = (mesa, tipo) => mesa.consejo().jugadas.filter((j) => j.tipo === tipo).reduce((s, j) => s + j.probabilidad, 0);
const manoDe = (fichas) => repartir({ boton: 0, pequena: 1, grande: 2, sb: 10, bb: 20, ante: 0, fichas, ciegaEntera: false });

test("hasta 75 ciegas la red ve la mano tal cual", () => {
  assert.equal(comoLaConoce(manoDe([1500, 1500, 1500, 1500, 0, 0])), null);
  assert.equal(comoLaConoce(manoDe([9000, 1500, 1500, 1500, 0, 0])), null, "lo que se juega es lo del segundo que más tiene");
  assert.equal(comoLaConoce(manoDe([5000, 5000, 5000, 600, 0, 0])), null, "quien habla tiene 30 ciegas");
});

test("con el bote pequeño parece que nadie tiene más de 60 ciegas, y con uno grande parece más grande la ciega", () => {
  const mano = manoDe([5000, 5000, 5000, 5000, 0, 0]), antes = comoLaConoce(mano);
  assert.deepEqual([antes.bb, antes.fichas], [20, [1200, 1190, 1180, 1200, 0, 0]]);
  for (const k of [1, 1, 1, 1]) actuar(mano, TIPO(k));
  const flop = comoLaConoce(mano);
  assert.equal(mano.ronda, 1);
  assert.deepEqual([flop.bb, flop.fichas], [20, [1180, 1180, 1180, 1180, 0, 0]]);
  mano.siguiente = 40;
  actuar(mano, "subir", 400);
  const caro = comoLaConoce(mano);
  assert.deepEqual([caro.bb, caro.subida, caro.siguiente, caro.fichas], [5000 / PARECEN, 400, 10000 / PARECEN, mano.fichas], "5,000 fichas entre 60");
  assert.deepEqual([mano.bb, mano.subida], [20, 400], "la mano de verdad no se toca");
});

test("ir con todo por más de tres botes se cambia por el tamaño más grande de los otros", () => {
  const mano = manoDe([5000, 5000, 5000, 5000, 0, 0]);
  for (const k of [1, 1, 1, 1]) actuar(mano, TIPO(k));
  const todo = Float32Array.from({ length: 10 }, (_, k) => (k === 9 ? 1 : 0)), { partes, hasta } = deVerdad(mano, comoLaConoce(mano), todo);
  assert.deepEqual([partes[9], partes[8], hasta[8]], [0, 1, 2 * bote(mano)]);
});

test("en miles de manos hondas, todo lo que sale se puede jugar", () => {
  const { r: azar, entre } = alAzar(5);
  let hondas = 0;
  for (let n = 0; n < 3000; n++) {
    const cuantos = 3 + (n % 4), mano = manoDe(Array.from({ length: 6 }, (_, i) => (i < cuantos ? entre(400, 8000) : 0)));
    while (!mano.acabada) {
      const vista = comoLaConoce(mano), sale = Float32Array.from(opciones(vista ?? mano), (h) => (h >= 0 ? azar() ** 3 : 0));
      const { partes, hasta } = vista ? deVerdad(mano, vista, sale) : { partes: sale, hasta: opciones(mano) };
      let boleto = azar() * partes.reduce((a, b) => a + b, 0), k = 0;
      while (k < 9 && (boleto -= partes[k]) >= 0) k++;
      while (!(partes[k] > 0)) k--;
      if (vista) {
        hondas++;
        assert.equal(bote(vista), bote(mano));
        assert.ok(vista.fichas.every((f, i) => f > 0 || !(mano.fichas[i] > 0 && sigueVivo(mano, i))), "nadie con fichas parece no tenerlas");
        const enfrente = Math.max(...mano.fichas.map((f, i) => (i !== mano.turno && sigueVivo(mano, i) ? f + mano.calle[i] : 0))), llega = Math.min(maximo(mano), enfrente);
        assert.ok(k < 9 || llega <= HONDO * mano.bb || llega - mano.apuesta <= BOTES * (bote(mano) + paraIgualar(mano)), "con todo, solo hasta tres botes");
        assert.ok(k < 2 || hasta[k] === maximo(mano) || hasta[k] >= minimo(mano));
      }
      actuar(mano, TIPO(k), hasta[k]); // se queja si no se puede
    }
  }
  assert.ok(hondas > 5000, `${hondas} decisiones`);
});

test("si paso y me apuestan poco en un bote grande, puedo volver a subir", () => {
  for (const apuesta of [40, 100, 200]) {
    const mesa = nuevaMesa({ jugadores: ["Yo", "Ana"].map((nombre) => ({ nombre, fichas: 8000 })), ciegas: [10, 20], semilla: 5 });
    mesa.empezarMano({ boton: 1, cartas: ["As", "Ks"] });
    for (const a of [60, 200]) mesa.accion(null, { tipo: "subir", a });
    mesa.accion(null, "igualar");
    for (const mesaDe of [["Qs", "Js", "2d"], ["Ts"]]) {
      mesa.cartas({ mesa: mesaDe });
      for (let pasan = 0; pasan < 2; pasan++) mesa.accion(null, "pasar");
    }
    mesa.cartas({ mesa: ["3h"] });
    mesa.accion(null, "pasar");
    mesa.accion(null, { tipo: "apostar", a: apuesta });
    assert.ok(cuanto(mesa, "subir") > 0.95, `con la escalera de color más alta y una apuesta de ${apuesta}`);
  }
});

test("con ciegas de 1 y 2 fichas aconseja lo mismo que con las de 100 y 200", () => {
  const { entre } = alAzar(9);
  let grandes = 0;
  for (let n = 0; n < 300; n++) {
    const fichas = Array.from({ length: 3 }, () => entre(160, 700)), lleva = [1, 100].map((por) => {
      const mano = repartir({ boton: 0, pequena: 1, grande: 2, sb: por, bb: 2 * por, ante: 0, fichas: [...fichas.map((f) => f * por), 0, 0, 0], ciegaEntera: false });
      actuar(mano, "subir", 30 * por);
      actuar(mano, "subir", 60 * por);
      return comoLaConoce(mano);
    });
    if (!lleva[0]) { assert.equal(lleva[1], null); continue; }
    grandes++;
    assert.ok(Math.abs(lleva[1].bb / lleva[0].bb - 100) < 1e-9, "la ciega que parece guarda la proporción");
  }
  assert.ok(grandes > 200, `${grandes} manos`);
});

test("con cuatro y 250 ciegas ya no entra con cualquier cosa", () => {
  assert.ok(cuanto(mesaDe(4, 5000, ["7c", "2d"]), "retirarse") > 0.9);
  assert.ok(cuanto(mesaDe(4, 5000, ["As", "Ad"]), "retirarse") < 0.01);
});
