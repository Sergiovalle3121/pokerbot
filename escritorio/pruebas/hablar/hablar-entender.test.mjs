import assert from "node:assert/strict";
import { test } from "node:test";
import { BOTON, de } from "./hablar-comun.mjs";
import { PREGUNTAS } from "./preguntas.mjs";
const { entender } = await de("hablar/entender.mjs"), { EJEMPLOS, GENTE, tipoDe } = await de("hablar/ejemplos.mjs"), S = await de("hablar/sacar.mjs");
const gente = GENTE.map((nombre, k) => ({ nombre, asiento: k + 1 })), ve = (q, antes = null) => entender(q, { gente, antes });

test("cuarenta ejemplos o más por tipo, y todos se entienden", () => {
  const n = {}; for (const [t] of EJEMPLOS) n[tipoDe(t)] = (n[tipoDe(t)] ?? 0) + 1;
  assert.equal(Object.keys(n).length, 14);
  for (const [t, k] of Object.entries(n)) assert.ok(k >= 40, `${t}: ${k}`);
  const mal = EJEMPLOS.filter(([t, f]) => ve(f).tipo !== tipoDe(t));
  assert.ok(mal.length <= 5, JSON.stringify(mal));
});
test("nueve de cada diez preguntas que no están en los ejemplos", () => {
  const juntas = new Set(EJEMPLOS.map(([, f]) => S.limpia(f))), nuevas = PREGUNTAS.filter(([q]) => !juntas.has(S.limpia(q)));
  assert.ok(nuevas.length >= PREGUNTAS.length - 8);
  const mal = nuevas.filter(([q, t]) => { const e = ve(q); return e.tipo !== t && !(!e.seguro && e.otros.some((o) => tipoDe(o) === t)); });
  assert.ok(mal.length <= nuevas.length / 10, `${mal.length} de ${nuevas.length}: ${mal.map(([q]) => q).join(" | ")}`);
});
test("cada botón lo entiende el chat", () => {
  for (const [tema, texto] of Object.entries(BOTON)) { const e = ve(texto); assert.ok(e.seguro, texto); if (!["otra_jugada", "si_sale"].includes(tema)) assert.equal(e.tema, tema, texto); }
});
test("personas, con faltas y sin confundirlas con otras palabras", () => {
  for (const [q, quien] of [["como juega ROGELIO", 5], ["y rojelio que tal", 5], ["¿Cómo juega Tomás?", 6], ["que carta me sirve", null], ["ana paga mucho", 1], ["carla y ana", 3]]) assert.equal(ve(q).persona, quien, q);
  const otros = [{ nombre: "Jugador 1", asiento: 1 }, { nombre: "Jugador 2", asiento: 2 }, { nombre: "María José", asiento: 3 }];
  const e = entender("y si el jugador 2 sube a 300", { gente: otros }); assert.deepEqual([e.tipo, e.persona, e.cantidad], ["si_el_otro", 2, 300]);
  assert.equal(entender("como juega maria", { gente: otros }).persona, 3);
});
test("alguien que no está en la mesa", () => {
  const solo = [{ nombre: "Beto", asiento: 1 }], v = (q) => entender(q, { gente: solo });
  for (const q of ["como juega ana", "que sabes de rogelio", "y como es chucho", "que onda con carlota", "carlota como juega"]) { const e = v(q); assert.equal(e.tipo, "persona", q); assert.ok(e.extrano, q); }
  for (const q of ["como juega beto", "como juega uno", "como juega el", "que tal juega", "como juega veto"]) assert.ok(!v(q).extrano, q);
});
test("cantidades", () => {
  for (const [q, n] of [["subo a 1,500", 1500], ["y si sube a 1.500", 1500], ["le meto 2k", 2000], ["1.5k", 1500], ["subo a mil quinientos", 1500], ["le meto trescientos", 300], ["dos mil", 2000], ["ciento cincuenta", 150], ["y si paso", null], ["que hago con as y 10", null]]) assert.equal(ve(q).cantidad, n, q);
});
test("cartas", () => {
  const C = (q) => { const c = ve(q).cartas; return c && [...c.cartas.map(({ r, p }) => "23456789TJQKA"[r] + (p === null ? "" : "cdhs"[p])), c.mismo]; };
  for (const [q, sale] of [["y si tuviera par de ases", ["A", "A", null]], ["y si tuviera as y rey", ["A", "K", null]], ["con ak suited", ["A", "K", true]], ["con reyes", ["K", "K", null]], ["y si tuviera 77", ["7", "7", null]], ["con as de picas y rey de picas", ["As", "Ks", true]], ["y con un as y 10 de corazones", ["A", "Th", null]], ["con dos reinas", ["Q", "Q", null]], ["con jota y nueve del mismo palo", ["J", "9", true]], ["subo a 77", null], ["dos veces", null], ["como voy", null]]) assert.deepEqual(C(q), sale, q);
});
test("jugadas", () => {
  for (const [q, j] of [["y si paso", "pasar"], ["me retiro", "retirarse"], ["y si va con todo", "todo"], ["all in", "todo"], ["y si pago", "igualar"], ["le subo", "subir"], ["foldeo", "retirarse"], ["que pasa si subo", "subir"], ["que paso en la mano pasada", null]]) assert.equal(ve(q).jugada, j, q);
});
test("las que siguen a otra usan lo que ya se dijo", () => {
  const sube = ve("y si carla me sube a 400"); assert.deepEqual([sube.tema, sube.persona, sube.jugada, sube.cantidad], ["si_el_otro", 3, "subir", 400]);
  let e = ve("y si sube a 600?", sube); assert.deepEqual([e.tema, e.persona, e.cantidad], ["si_el_otro", 3, 600]);
  e = ve("y a 800?", e); assert.deepEqual([e.tema, e.persona, e.cantidad], ["si_el_otro", 3, 800]);
  e = ve("y beto?", e); assert.deepEqual([e.tema, e.persona, e.cantidad], ["si_el_otro", 2, 800]);
  e = ve("¿por qué?", e); assert.deepEqual([e.tema, e.deEso], ["porque", true]);
  const ana = ve("como juega ana"); e = ve("y él?", ana); assert.deepEqual([e.tema, e.persona], ["persona", 1]);
  e = ve("y pedro", ana); assert.deepEqual([e.tema, e.persona], ["persona", 4]);
  e = ve("es agresiva?", ana); assert.deepEqual([e.tema, e.persona], ["persona", 1]);
  e = ve("y con reyes?", ve("y si tuviera ases")); assert.equal(e.tema, "otras_cartas"); assert.equal(e.cartas.cartas[0].r, 11);
  e = ve("y a 500?", ve("y si subo a 300")); assert.deepEqual([e.tema, e.cantidad], ["otra_jugada", 500]);
});
test("las que se escribieron con el cerebro ya acabado", async () => {
  const { CIEGAS } = await import("./ciegas.mjs"), mal = CIEGAS.filter(([q, t]) => { const e = ve(q); return e.tipo !== t && !(!e.seguro && e.otros.some((o) => tipoDe(o) === t)); });
  assert.deepEqual(mal, []);
});
test("todo lo que se entiende tiene respuesta escrita", async () => {
  const { FIJOS } = await de("hablar/fijos.mjs"), { PROGRAMA } = await import("./hablar-comun.mjs"), { readFileSync } = await import("node:fs"), { join } = await import("node:path");
  const nombra = readFileSync(join(PROGRAMA, "hablar", "entender.mjs"), "utf8").match(/"(?:bot|uso):\w+"/g) ?? [];
  for (const t of [...nombra.map((x) => x.slice(1, -1)), ...EJEMPLOS.map(([x]) => x).filter((x) => /^(?:bot|uso):/.test(x))]) assert.ok(FIJOS[t]?.length > 0, t);
});
test("los botones que nombra el chat existen en la mesa", async () => {
  const { TODO_LO_FIJO, FIJOS } = await de("hablar/fijos.mjs"), { PROGRAMA } = await import("./hablar-comun.mjs"), { readFileSync } = await import("node:fs"), { join } = await import("node:path");
  const mesa = ["pagina/pagina.js", "pagina/index.html", "vista.mjs", "juego.mjs"].map((f) => readFileSync(join(PROGRAMA, f), "utf8")).join("\n");
  for (const [t, frases] of Object.entries(FIJOS)) if (t.startsWith("uso:")) for (const [, b] of frases.join(" ").matchAll(/«([^»]+)»/g)) assert.ok(mesa.includes(b), `${t}: «${b}»`);
});
