// La última ronda entre dos, calculada: que el programa le cuente la mano al bot oficial tal como él la ve, que
// salga lo mismo que a él, y que en lo que no sabe calcular siga jugando la red. Se prueba con el bot que trae
// este programa, el de local/version_3/, y con los otros de local/.
import assert from "node:assert/strict";
import { copyFileSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { fileURLToPath } from "node:url";
import { abrirMesa, nuevaMesa } from "../nucleo.mjs";
import { observacion } from "../nucleo/calculo.mjs";
import { cargarBot } from "../nucleo/modelo.mjs";
import { avisoDe, porQue } from "../respuesta.mjs";
import { LOCAL, decisionesOficiales } from "./oficiales.mjs";

const suyo = (nombre) => fileURLToPath(new URL(`version_3/${nombre}`, LOCAL)), de2 = (nombre) => fileURLToPath(new URL(`version_2/${nombre}`, LOCAL)), leer = (ruta) => JSON.parse(readFileSync(ruta, "utf8"));
const COMO = ["fold", "check_call", "raise_min", "pot33", "pot50", "pot75", "pot100", "pot150", "pot200", "all_in"];
/** Aquí se mira qué sale, no lo que tarda: con la máquina ocupada, una cuenta puede pasar de lo que espera el programa. */
const SIN_PRISA = { espera: 600_000 };
let carpeta, bot;
/** Una carpeta con un manifiesto cambiado, la red que nombra y la gente que copia. */
function prepara(nombre, manifiesto, red) {
  const donde = mkdtempSync(join(carpeta, `${nombre}-`));
  writeFileSync(join(donde, `${nombre}.manifest.json`), JSON.stringify({ ...manifiesto, model_file: `${nombre}.onnx` }));
  copyFileSync(red, join(donde, `${nombre}.onnx`));
  copyFileSync(de2("version_2.people.json"), join(donde, "version_2.people.json"));
  return donde;
}
before(() => {
  carpeta = mkdtempSync(fileURLToPath(new URL("temporal-", import.meta.url)));
  bot = cargarBot(undefined, SIN_PRISA);
});
after(() => rmSync(carpeta, { recursive: true, force: true }));

/** Una mano entre `quienes`, pasando todos, hasta la última carta. */
function hastaLaUltima({ nombres = ["Yo", "Ana"], cartas = ["Ah", "Ad"], fichas = 1500, mesa: opciones = {} } = {}) {
  const mesa = nuevaMesa({ bot, jugadores: nombres.map((nombre) => ({ nombre, fichas })), ciegas: [10, 20], premios: [390, 210], semilla: 1, ...opciones });
  mesa.empezarMano({ boton: 0, cartas });
  for (const salen of [["Kc", "7d", "2s"], ["9h"], ["4c"]]) {
    while (mesa.situacion().falta === "accion") mesa.accion(null, mesa.situacion().igualar > 0 ? "igualar" : "pasar");
    mesa.cartas(salen);
  }
  return mesa;
}
const hastaMi = (mesa) => { while (mesa.situacion().turno !== 0) mesa.accion(null, "pasar"); return mesa; };

test("le cuenta al bot oficial cada decisión tal como él la ve", () => {
  let cuantas = 0;
  for (const { o, mano, partida } of decisionesOficiales()) {
    for (const h of o.action_history) Object.assign(h, { decision_latency_micros: null, decision_model_hash: null });
    for (const p of o.players) p.name = "";
    assert.deepEqual(observacion(mano, o.hero_hole_cards, partida), o);
    cuantas++;
  }
  assert.equal(cuantas, 500);
});

test("el programa trae el bot que eligió el dueño", () => {
  assert.equal(bot.nombre, "version_3");
  assert.ok(bot.ausentes && bot.calculo);
  assert.deepEqual(bot.manifiesto, leer(suyo("version_3.manifest.json")));
});

for (const cual of ["version_3", "nuevo", "congelado", "app"]) test(`en la última ronda sale lo mismo que al bot oficial: ${cual}`, () => {
  const oficial = cual === "version_3" ? bot : cual !== "app" ? cargarBot(de2(`${cual}.manifest.json`), SIN_PRISA)
    : cargarBot(prepara("app", leer(fileURLToPath(new URL("app/nuevo.manifest.json", LOCAL))), fileURLToPath(new URL("../../models/sng6_selfplay_v1.onnx", import.meta.url))), SIN_PRISA);
  let quedan = 3, k = 0;
  for (const { o, mano, partida, respuestas } of decisionesOficiales()) {
    if (quedan === 0) break;
    if (o.street !== "river" || k++ % 5 !== 0) continue;
    const suya = respuestas[cual], partes = oficial.calculo(mano, o.hero_hole_cards, partida);
    assert.equal(partes !== null, suya.used === "river_plan", `mano ${o.hand_number}`);
    if (!partes) continue;
    for (const { action, bucket, is_all_in, probability } of suya.actions) assert.ok(Math.abs(partes[action.kind === "raise_to" && is_all_in ? 9 : COMO.indexOf(bucket)] - probability) < 1e-6);
    quedan--;
  }
  assert.equal(quedan, 0);
});

test("lo calcula una vez, lo explica y lo recuerda al volver a abrir la partida", () => {
  const mesa = hastaMi(hastaLaUltima()), c = mesa.consejo(), s = mesa.situacion();
  assert.equal(c.porque, "calculo");
  assert.ok(Math.abs(c.jugadas.reduce((suma, j) => suma + j.probabilidad, 0) - 1) < 1e-5);
  assert.match(porQue(c, s).join(" "), /quedan dos: lo calculé con todas las manos que puede tener Ana\./);
  assert.equal(avisoDe(s, c.elegida, c.porque), null);
  assert.ok(!c.avisos.some(({ codigo }) => codigo === "ultima_ronda"));
  assert.ok(mesa.consejo().milisegundos < 50, "la segunda vez no se calcula");
  // Otro programa que abre la partida guardada, sin haberlo calculado él: el repaso dice lo mismo.
  const otra = abrirMesa(JSON.parse(JSON.stringify(mesa.guardar())), { bot: { ...bot, calculo: (mano, mias, e) => bot.calculo({ ...mano }, mias, e, { soloSiYaEsta: true }) } });
  assert.deepEqual(otra.consejo({ calcula: "recordado" }).jugadas, c.jugadas);
  // Muchas cartas seguidas las contesta la red; una pregunta suelta se puede calcular.
  assert.equal(mesa.consejo({ cartas: ["Qs", "Js"] }).porque, "red");
  assert.equal(mesa.consejo({ cartas: ["Qs", "Js"], calcula: true }).porque, "calculo");
  assert.equal(mesa.consejo().porque, "calculo");
});

test("si el plan calcula también el turn, se le pide y se explica", () => {
  const { manifiesto } = bot, red = suyo("version_3.onnx");
  const turns = { rounds: 8, rivers: 12, bets: [5], raises: [], later: [5], all_in: 4, others: 0.6, near: 0 };
  const conTurn = cargarBot(prepara("con-turn", { ...manifiesto, river_plan: { ...manifiesto.river_plan, version: "river_plan.v4", turns } }, red), SIN_PRISA);
  const enElTurn = (con) => {
    const mesa = nuevaMesa({ bot: con, jugadores: ["Yo", "Ana"].map((nombre) => ({ nombre, fichas: 1500 })), ciegas: [10, 20], premios: [390, 210], semilla: 1 });
    mesa.empezarMano({ boton: 0, cartas: ["Ah", "Ad"] });
    for (const salen of [["Kc", "7d", "2s"], ["9h"]]) {
      while (mesa.situacion().falta === "accion") mesa.accion(null, mesa.situacion().igualar > 0 ? "igualar" : "pasar");
      mesa.cartas(salen);
      if (salen.length === 3) assert.equal(hastaMi(mesa).consejo().porque, "red", "en el flop");
    }
    return hastaMi(mesa);
  };
  assert.equal(enElTurn(bot).consejo().porque, "red", "el plan de siempre solo calcula la última ronda");
  const mesa = enElTurn(conTurn), c = mesa.consejo();
  assert.equal(c.porque, "calculo");
  assert.match(porQue(c, mesa.situacion()).join(" "), /Quedan dos y falta una carta: lo calculé con todas las manos que puede tener Ana y todas las cartas que pueden salir\./);
  while (mesa.situacion().falta === "accion") mesa.accion(null, "pasar");
  mesa.cartas(["4c"]);
  assert.equal(hastaMi(mesa).consejo().porque, "calculo", "y la última ronda sigue desde ahí");
});

test("calcula con otros premios y sin torneo", () => {
  for (const premios of [[65, 35], [49.5, 30.25, 20.25], null]) assert.equal(hastaMi(hastaLaUltima({ cartas: ["Kh", "Jd"], mesa: { premios } })).consejo().porque, "calculo", JSON.stringify(premios));
});

test("con ante calcula como si no lo hubiera, y apuesta la misma parte del bote de verdad", () => {
  const con = hastaMi(hastaLaUltima({ cartas: ["Kh", "Jd"], fichas: 1505, mesa: { ante: 5 } })), sin = hastaMi(hastaLaUltima({ cartas: ["Kh", "Jd"] }));
  const [a, b] = [con, sin].map((mesa) => mesa.consejo());
  assert.deepEqual([a.porque, a.bote, b.bote], ["calculo", 50, 40]);
  assert.deepEqual(a.jugadas.map((j) => [j.indice, j.probabilidad]), b.jugadas.map((j) => [j.indice, j.probabilidad]));
  const tamano = (c, parte) => c.jugadas.find((j) => j.indice === parte)?.cantidad;
  for (const { indice } of a.jugadas) if (indice > 3 && indice < 9) assert.ok(Math.abs(tamano(a, indice) / a.bote - tamano(b, indice) / b.bote) < 0.02, `jugada ${indice}`);
  assert.ok(con.consejo().milisegundos < 50, "y también lo recuerda");
});

test("donde no sabe calcular, juega la red", () => {
  for (const [nombre, mesa] of Object.entries({
    "tres en la última": hastaMi(hastaLaUltima({ nombres: ["Yo", "Ana", "Luis"] })),
    "con ante y las reglas del bot oficial": hastaMi(hastaLaUltima({ mesa: { ante: 5, reglas: "oficial" } })),
  })) assert.equal(mesa.consejo().porque, "red", nombre);
  // Luis se retira sin que nadie haya apostado: en el bot oficial no se puede.
  const rara = hastaLaUltima({ nombres: ["Yo", "Ana", "Luis"] });
  rara.accion(null, "pasar");
  rara.accion(null, "retirarse");
  assert.equal(rara.consejo().porque, "red", "uno se retira sin apuesta");
  const antes = nuevaMesa({ bot, jugadores: ["Yo", "Ana"].map((nombre) => ({ nombre, fichas: 1500 })), ciegas: [10, 20], premios: [390, 210], semilla: 1 });
  antes.empezarMano({ boton: 0, cartas: ["Ah", "Ad"] });
  assert.equal(antes.consejo().porque, "red", "antes del flop");
});

test("si falta algo de lo que pide el plan, se dice y no se juega", () => {
  const { manifiesto } = bot, red = suyo("version_3.onnx");
  const plan = (cambios) => prepara("otro", { ...manifiesto, river_plan: { ...manifiesto.river_plan, ...cambios } }, red);
  assert.throws(() => cargarBot(plan({ version: "river_plan.v99" })), { codigo: "bot", message: /«river_plan»/ });
  const copias = leer(de2("congelado.manifest.json")).river_plan.copies;
  assert.throws(() => cargarBot(plan({ copies: { ...copias, people_file: "no-esta.json" } })), { codigo: "bot", message: /no-esta\.json/ });
  assert.throws(() => cargarBot(plan({ copies: { ...copias, people_file: "../fuera.json" } })), { codigo: "bot", message: /fuera\.json/ });
});
