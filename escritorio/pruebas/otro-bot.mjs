// Cuando cambie el bot: el programa tiene que abrir el nuevo y jugar con él, o decir claro por qué no puede.
// Prueba manifiestos cambiados, archivos rotos y redes inventadas con otros tamaños. Las escribe en una carpeta
// al lado de esta prueba, y la borra al acabar.
import { createHash } from "node:crypto";
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { nuevaMesa } from "../nucleo.mjs";
import { cargarBot } from "../nucleo/modelo.mjs";
import { Cuenta, DE_LA_APP, esElGuardado } from "./comun.mjs";
import { dado } from "./personas.mjs";

const cuenta = new Cuenta("Abrir otro bot"), aqui = DE_LA_APP, temporal = mkdtempSync(fileURLToPath(new URL("temporal-", import.meta.url)));
const original = cargarBot(aqui), manifiesto = original.manifiesto, nombre = manifiesto.model_file.replace(".onnx", ""), red = readFileSync(join(aqui, manifiesto.model_file));
const huella = (datos) => createHash("sha256").update(datos).digest("hex");
let carpetas = 0;
/** Una carpeta con ese manifiesto y esa red. */
function carpeta(cambios = {}, onnx = red, { sin = [], texto } = {}) {
  const donde = join(temporal, String(carpetas++)), m = { ...structuredClone(manifiesto), ...cambios };
  for (const campo of sin) delete m[campo];
  mkdirSync(donde);
  writeFileSync(join(donde, `${nombre}.manifest.json`), texto ?? JSON.stringify(m));
  if (onnx) writeFileSync(join(donde, `${nombre}.onnx`), onnx);
  return donde;
}

try {
  // El mismo bot en otra carpeta, dado como carpeta o como archivo.
  const igual = carpeta();
  cuenta.igual(cargarBot(igual).huella, original.huella, "el mismo bot en otra carpeta");
  cuenta.igual(cargarBot(join(igual, `${nombre}.manifest.json`)).nombre, original.nombre, "el mismo bot por su manifiesto");
  // Dos manifiestos con una sola red, como en local/: cada uno abre la que dice.
  writeFileSync(join(igual, "otro.manifest.json"), JSON.stringify({ ...manifiesto, agent_id: "otro" }));
  const comparte = cargarBot(join(igual, "otro.manifest.json"));
  cuenta.igual([comparte.nombre, comparte.huella], ["otro", original.huella], "otro manifiesto con la misma red");
  rmSync(join(igual, "otro.manifest.json"));
  if (esElGuardado(original)) cuenta.igual(original.capas, [512, 512, 512, 10], "el bot que viene con el programa");

  // Lo que el programa no sabe hacer, o no conoce, se dice y no se juega.
  const niega = (cambios, dice, mas) => {
    const donde = carpeta(cambios, mas?.onnx === undefined ? red : mas.onnx, mas);
    cuenta.falla("bot", () => cargarBot(donde), `manifiesto con ${JSON.stringify(cambios)}`);
    try { cargarBot(donde); } catch (error) { cuenta.ver(error.message.includes(dice), () => `el error no dice «${dice}»: ${error.message}`); }
  };
  niega({ river_plan: { version: "river_plan.v1", threshold: 0.1 } }, "river_plan");
  niega({ river_rule: "river_rule.v1" }, "river_rule");
  niega({ absent_rule: "absent_rule.v2" }, "absent_rule.v2");
  niega({ regla_nueva: true }, "regla_nueva");
  for (const [campo, valor] of [
    ["manifest_version", "agent_manifest.v3"], ["artifact_status", "untrained"], ["model_format", "onnx-int8"], ["feature_schema_version", "observation.v3"],
    ["action_schema_version", "discrete_bets.v3"], ["layout_sha256", "0".repeat(64)], ["feature_count", 547], ["ruleset_id", "otra"], ["agent_id", " "],
    ["description", ""], ["model_file", "otra.onnx"], ["parameter_count", 0], ["minimum_probability", 0.1], ["minimum_probability", -0.01],
  ]) niega({ [campo]: valor }, campo);
  niega({}, "layout_sha256", { sin: ["layout_sha256"] });
  niega({ training: { trained: false } }, "training.trained");
  niega({ verification: { ...manifiesto.verification, parity_passed: false } }, "parity_passed");
  niega({ verification: { ...manifiesto.verification, training_checkpoint_verified: false } }, "training_checkpoint_verified");
  niega({ parameter_count: 810505 }, "810505");
  niega({}, "roto", { texto: "{ esto no es" });
  niega({}, "Falta la red", { onnx: null });
  const tocada = Buffer.from(red);
  tocada[tocada.length >> 1] ^= 1;
  niega({}, "no es la que dice su manifiesto", { onnx: tocada });
  for (const corta of [red.subarray(0, red.length >> 1), red.subarray(0, 100), Buffer.from("esto no es una red")]) {
    const donde = carpeta({ model_sha256: huella(corta) }, corta);
    cuenta.falla("bot", () => cargarBot(donde), "una red cortada");
  }
  cuenta.falla("bot", () => cargarBot(join(temporal, "no-existe")), "una carpeta que no existe");
  mkdirSync(join(temporal, "vacia"));
  cuenta.falla("bot", () => cargarBot(join(temporal, "vacia")), "una carpeta vacía");
  writeFileSync(join(igual, "otro.manifest.json"), "{}");
  cuenta.falla("bot", () => cargarBot(igual), "dos bots en la carpeta");

  // Sin la regla de los ausentes, decide la red sola.
  const mano = (bot) => {
    const mesa = nuevaMesa({ bot, jugadores: ["Yo", "Ana", "Luis"].map((n) => ({ nombre: n, fichas: 3000 })), ciegas: [10, 20], premios: [390, 210], semilla: 1 });
    for (let n = 0; n < 12; n++) {
      mesa.empezarMano();
      while (mesa.situacion().falta !== "terminar") mesa.accion(null, mesa.situacion().turno === 0 ? { tipo: "subir", a: mesa.situacion().minimo } : "retirarse");
      mesa.terminarMano();
    }
    mesa.empezarMano({ boton: 0, cartas: ["7c", "2d"] });
    return { ...mesa.consejo(), entradas: mesa.entradas() };
  };
  cuenta.igual([mano(original).porque, mano(cargarBot(carpeta({ absent_rule: null }))).porque, mano(cargarBot(carpeta({}, red, { sin: ["absent_rule"] }))).porque], [original.ausentes ? "ausentes" : "red", "red", "red"], "con la regla y sin ella");

  // La probabilidad mínima: lo que no llega se quita y el resto se reparte.
  const { entradas } = mano(original), todas = original.probabilidades(entradas), minima = 0.05, recortada = cargarBot(carpeta({ minimum_probability: minima })).probabilidades(entradas);
  const quedan = [...todas].map((p) => (p < minima ? 0 : p)), suma = quedan.reduce((a, b) => a + b, 0);
  cuenta.ver(quedan.some((p) => p === 0) && recortada.every((p, k) => Math.abs(p - quedan[k] / suma) < 1e-6), () => `con probabilidad mínima sale ${recortada}`);

  // Redes inventadas con otras capas, escritas como un .onnx, frente a la misma cuenta hecha en 64 bits.
  const r = dado(3), largo = (n) => { const s = []; do { s.push((n & 127) | (n > 127 ? 128 : 0)); n = Math.floor(n / 128); } while (n > 0); return Buffer.from(s); };
  const dato = (campo, valor) => (typeof valor === "number" ? Buffer.concat([largo(campo * 8), largo(valor)]) : Buffer.concat([largo(campo * 8 + 2), largo(valor.length), Buffer.from(valor)]));
  const tensor = (n, forma, numeros) => dato(5, Buffer.concat([...forma.map((d) => dato(1, d)), dato(2, 1), dato(8, n), dato(9, Buffer.from(Float32Array.from(numeros).buffer))]));
  const nodo = (tipo, entran = [], atributos = []) => dato(1, Buffer.concat([...entran.map((n) => dato(1, n)), dato(4, tipo), ...atributos.map((a) => dato(5, a))]));
  for (const capas of [[7], [33, 5], [16, 16, 16, 16]]) {
    const anchos = [546, ...capas, 10], pesos = anchos.slice(1).map((s, k) => Array.from({ length: s * anchos[k] }, () => Math.fround((r() - 0.5) / Math.sqrt(anchos[k])))), sesgos = anchos.slice(1).map((s) => Array.from({ length: s }, () => Math.fround(r() - 0.5)));
    const nodos = [nodo("Cast"), nodo("Mul", ["x", "escala"]), ...pesos.flatMap((_, k) => [nodo("Gemm", [`e${k}`, `w${k}`, `b${k}`], [Buffer.concat([dato(1, "transB"), dato(3, 1), dato(20, 2)])]), ...(k < capas.length ? [nodo("Relu")] : [])]), nodo("Slice"), nodo("Cast"), nodo("Where")];
    const tensores = [tensor("escala", [], [1 / 256]), ...pesos.flatMap((w, k) => [tensor(`w${k}`, [anchos[k + 1], anchos[k]], w), tensor(`b${k}`, [anchos[k + 1]], sesgos[k])])];
    const onnx = Buffer.concat([dato(1, 9), dato(7, Buffer.concat([...nodos, ...tensores]))]), total = pesos.flat().length + sesgos.flat().length;
    const bot = cargarBot(carpeta({ model_sha256: huella(onnx), parameter_count: total }, onnx));
    let x = [...entradas].map((b) => b / 256);
    pesos.forEach((w, k) => {
      x = sesgos[k].map((b, s) => x.reduce((a, v, i) => a + v * w[s * x.length + i], b));
      if (k < capas.length) x = x.map((v) => Math.max(0, v));
    });
    const puede = entradas.subarray(-10), exp = x.map((v, k) => (puede[k] ? Math.exp(v) : 0)), todo = exp.reduce((a, b) => a + b, 0);
    cuenta.ver(bot.probabilidades(entradas).every((p, k) => Math.abs(p - exp[k] / todo) < 1e-5), `una red de ${capas.join("-")}`);
    cuenta.igual(bot.capas, [...capas, 10], "sus capas");
  }
} finally {
  rmSync(temporal, { recursive: true, force: true });
}
cuenta.acabar();
