// Abre el bot oficial: su manifiesto (.manifest.json) y su red (.onnx). Si algo no cuadra o el bot
// pide algo que este programa no sabe hacer, lo dice y no juega.
import { createHash } from "node:crypto";
import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { abrirCalculo } from "./calculo.mjs";
import { ErrorDeMesa } from "./error.mjs";

const JUGADAS = 10;
/** La huella de las entradas de vista.mjs: la prueba `pruebas/entradas.mjs` la vuelve a calcular. */
export const HUELLA_DE_LAS_ENTRADAS = "7abe20c7782c130a0fa6a86286cc4ab7f599a26afacffbf2d16eae3267f03aa0";
const huella = (datos) => createHash("sha256").update(datos).digest("hex");
const no = (texto) => { throw new ErrorDeMesa("bot", texto); };

// --- El manifiesto --------------------------------------------------------------------------------

const TIENE_QUE_SER = {
  manifest_version: "agent_manifest.v2", artifact_status: "trained_candidate", model_format: "onnx-fp32",
  feature_schema_version: "observation.v2", action_schema_version: "discrete_bets.v2",
  layout_sha256: HUELLA_DE_LAS_ENTRADAS, feature_count: 546, ruleset_id: "sng6_regular_65_35_v1",
};
const DEMAS_CAMPOS = ["agent_id", "description", "model_file", "model_sha256", "parameter_count", "minimum_probability", "absent_rule", "river_rule", "river_plan", "training", "verification"];

/** Comprueba lo mismo que PolicyManifest::validate en policy_agent.rs, y lo que este programa no sabe. */
function leerManifiesto(datos, archivoDeLaRed) {
  let m;
  try {
    m = JSON.parse(datos.toString("utf8"));
  } catch {
    no("El manifiesto del bot no se puede leer: está roto.");
  }
  for (const [campo, valor] of Object.entries(TIENE_QUE_SER)) {
    if (m[campo] !== valor) no(`Este programa no puede jugar con ese bot: en su manifiesto, «${campo}» es «${m[campo]}» y tenía que ser «${valor}». Hace falta una versión nueva del programa.`);
  }
  for (const campo of Object.keys(m)) {
    if (!(campo in TIENE_QUE_SER) && !DEMAS_CAMPOS.includes(campo)) no(`El bot pide algo que este programa no conoce («${campo}»). Hace falta una versión nueva del programa.`);
  }
  if (m.river_rule != null) no(`El bot pide la regla de la última ronda («${m.river_rule}»), y este programa todavía no la tiene.`);
  if (m.absent_rule != null && m.absent_rule !== "absent_rule.v1") no(`El bot pide otra regla para los ausentes («${m.absent_rule}»), y este programa solo tiene «absent_rule.v1».`);
  const bien = {
    agent_id: typeof m.agent_id === "string" && m.agent_id.trim() !== "",
    description: typeof m.description === "string" && m.description.trim() !== "",
    model_file: m.model_file === archivoDeLaRed,
    parameter_count: Number.isInteger(m.parameter_count) && m.parameter_count > 0,
    minimum_probability: typeof m.minimum_probability === "number" && m.minimum_probability >= 0 && m.minimum_probability < 0.1,
    "training.trained": m.training?.trained === true,
    "verification.parity_passed": m.verification?.parity_passed === true,
    "verification.training_checkpoint_verified": m.verification?.training_checkpoint_verified === true,
  };
  for (const [campo, vale] of Object.entries(bien)) if (!vale) no(`En el manifiesto del bot está mal «${campo}».`);
  return m;
}

// --- La red ---------------------------------------------------------------------------------------

/** Un mensaje de protobuf como { número de campo: [valores] }. Es todo lo que hace falta para un .onnx. */
function campos(datos) {
  const salida = {};
  let en = 0;
  const numero = () => {
    let valor = 0, peso = 1;
    for (;;) {
      if (en >= datos.length) no("El archivo de la red está cortado.");
      const byte = datos[en++];
      valor += (byte & 127) * peso;
      if (byte < 128) return valor;
      peso *= 128;
    }
  };
  while (en < datos.length) {
    const clave = numero(), tipo = clave & 7;
    let valor;
    if (tipo === 0) valor = numero();
    else {
      const largo = tipo === 2 ? numero() : tipo === 1 ? 8 : tipo === 5 ? 4 : no("El archivo de la red no es un .onnx.");
      if (en + largo > datos.length) no("El archivo de la red está cortado.");
      valor = datos.subarray(en, en + largo);
      en += largo;
    }
    (salida[Math.floor(clave / 8)] ??= []).push(valor);
  }
  return salida;
}

/** Los pesos de un perceptrón: capas de Gemm con Relu en medio, como las escribe selfplay/export.py. */
function leerRed(datos) {
  const texto = (b) => Buffer.from(b).toString("utf8"), grafo = campos(campos(datos)[7]?.[0] ?? no("El archivo de la red no es un .onnx."));
  const nodos = (grafo[1] ?? []).map(campos), pasos = nodos.map((n) => texto(n[4][0]));
  const medio = pasos.filter((p) => p === "Relu").flatMap(() => ["Gemm", "Relu"]);
  if (pasos.join() !== ["Cast", "Mul", ...medio, "Gemm", "Slice", "Cast", "Where"].join()) no(`La red del bot tiene otra forma y este programa no la sabe calcular (${pasos.join(", ")}).`);
  const tablas = new Map((grafo[5] ?? []).map(campos).map((t) => [texto(t[8][0]), t]));
  const tabla = (nombre) => {
    const t = tablas.get(texto(nombre));
    if (t?.[2]?.[0] !== 1 || !t[9]) no("La red del bot no guarda sus pesos en 32 bits.");
    const crudo = t[9][0], numeros = new Float32Array(crudo.length / 4), vista = new DataView(crudo.buffer, crudo.byteOffset, crudo.length);
    for (let k = 0; k < numeros.length; k++) numeros[k] = vista.getFloat32(4 * k, true);
    return { forma: t[1] ?? [], numeros };
  };
  const [escala] = tabla(nodos[1][1][1]).numeros, capas = [];
  let entran = 546, pesos = 0;
  for (const nodo of nodos.filter((_, k) => pasos[k] === "Gemm")) {
    const opciones = (nodo[5] ?? []).map(campos).map((o) => `${texto(o[1][0])}=${o[3]?.[0]}`).join();
    const { forma: [salen, deEntrada], numeros } = tabla(nodo[1][1]), sesgo = tabla(nodo[1][2]).numeros;
    if (opciones !== "transB=1" || deEntrada !== entran || sesgo.length !== salen || numeros.length !== salen * entran) no("Las capas de la red del bot no encajan.");
    // Se guardan por entradas: así las que son cero, que son casi todas, no cuestan nada.
    const porEntrada = new Float32Array(numeros.length);
    for (let s = 0; s < salen; s++) for (let i = 0; i < entran; i++) porEntrada[i * salen + s] = numeros[s * entran + i];
    capas.push({ salen, pesos: porEntrada, sesgo });
    pesos += numeros.length + sesgo.length;
    entran = salen;
  }
  if (entran !== JUGADAS) no(`La red del bot tiene ${entran} salidas y no ${JUGADAS}.`);
  return { escala, capas, pesos };
}

/** Las diez salidas de la red. Suma en 32 bits y en el mismo orden que la versión oficial del navegador. */
function calcular({ escala, capas }, fila) {
  let entra = Float32Array.from(fila, (byte) => byte * escala);
  for (const [k, { salen, pesos, sesgo }] of capas.entries()) {
    const suma = Float32Array.from(sesgo);
    for (let i = 0, desde = 0; i < entra.length; i++, desde += salen) {
      const valor = entra[i];
      if (valor === 0 || (k > 0 && valor < 0)) continue;
      for (let s = 0; s < salen; s++) suma[s] += Math.fround(valor * pesos[desde + s]);
    }
    entra = suma;
  }
  return entra;
}

/** La probabilidad de cada jugada: solo las que se pueden, y sin las que la red cree casi imposibles. */
function repartir(salidas, sePuede, minima) {
  const f = Math.fround;
  let mejor = -Infinity;
  for (let k = 0; k < JUGADAS; k++) if (sePuede[k]) mejor = Math.max(mejor, salidas[k]);
  const partes = Float32Array.from(salidas, (n, k) => (sePuede[k] ? Math.exp(f(n - mejor)) : 0));
  const igualar = () => {
    let total = 0;
    for (const p of partes) total = f(total + p);
    for (let k = 0; k < JUGADAS; k++) partes[k] /= total;
  };
  igualar();
  for (let k = 0; k < JUGADAS; k++) if (partes[k] < f(minima)) partes[k] = 0;
  igualar();
  if (!Number.isFinite(mejor) || partes.some(Number.isNaN)) throw new ErrorDeMesa("red", "La red del bot no ha dado una respuesta válida.");
  return partes;
}

/**
 * El bot que viene con el programa. En el repositorio no está repetido: es el que eligió el dueño, el de `local/`.
 * BOT_DE_POKER_BOT pone otro, para las pruebas.
 */
function delPrograma() {
  if (process.env.BOT_DE_POKER_BOT) return process.env.BOT_DE_POKER_BOT;
  const [suya, delRepositorio] = ["../bot/", "../../local/version_3/version_3.manifest.json"].map((c) => fileURLToPath(new URL(c, import.meta.url)));
  return !existsSync(suya) && existsSync(delRepositorio) ? delRepositorio : suya;
}

/** La red de un manifiesto: la que se llama como él o, si varios comparten una (en `local/`), la que dice. */
function redDe(ruta, datos) {
  const suya = ruta.replace(/\.manifest\.json$/, ".onnx");
  if (existsSync(suya)) return suya;
  let dice;
  try { dice = JSON.parse(datos.toString("utf8")).model_file; } catch { return suya; }
  const otra = typeof dice === "string" && basename(dice) === dice ? join(dirname(ruta), dice) : suya;
  return existsSync(otra) ? otra : suya;
}

/**
 * Abre el bot de una carpeta (o de un manifiesto). Sin nada, el que viene con el programa. Tiene que haber
 * un solo `*.manifest.json` en la carpeta, y al lado su red. `espera` es lo más que tarda en calcular una jugada, en
 * milisegundos: si no se dice, lo que pone calculo.mjs.
 */
export function cargarBot(donde = delPrograma(), { espera } = {}) {
  if (!existsSync(donde)) no(`No encuentro el bot: no existe ${donde}`);
  let ruta = donde;
  if (statSync(donde).isDirectory()) {
    const hay = readdirSync(donde).filter((n) => n.endsWith(".manifest.json"));
    if (hay.length !== 1) no(hay.length === 0 ? `No hay ningún bot en ${donde}` : `Hay ${hay.length} bots en ${donde}: deja solo uno, o di cuál.`);
    ruta = join(donde, hay[0]);
  }
  const datos = readFileSync(ruta), rutaDeLaRed = redDe(ruta, datos);
  if (!existsSync(rutaDeLaRed)) no(`Falta la red del bot: ${basename(rutaDeLaRed)}, en ${dirname(ruta)}`);
  const manifiesto = leerManifiesto(datos, basename(rutaDeLaRed)), red = readFileSync(rutaDeLaRed);
  if (huella(red) !== manifiesto.model_sha256) no("La red del bot no es la que dice su manifiesto: el archivo está cambiado o a medio copiar.");
  const leida = leerRed(red), copia = manifiesto.river_plan?.copies?.people_file;
  if (copia !== undefined && (typeof copia !== "string" || basename(copia) !== copia || !existsSync(join(dirname(ruta), copia)))) no(`Falta la gente que copia el bot: ${copia}, en ${dirname(ruta)}`);
  if (leida.pesos !== manifiesto.parameter_count) no(`La red del bot tiene ${leida.pesos} pesos y su manifiesto dice ${manifiesto.parameter_count}.`);
  return {
    nombre: manifiesto.agent_id, descripcion: manifiesto.description, manifiesto,
    huella: manifiesto.model_sha256, huellaDelManifiesto: huella(datos), capas: leida.capas.map((c) => c.salen),
    ausentes: manifiesto.absent_rule === "absent_rule.v1",
    /** Las probabilidades de las diez jugadas. Las diez últimas entradas dicen cuáles se pueden. */
    probabilidades: (fila) => repartir(calcular(leida, fila), fila.subarray(-JUGADAS), manifiesto.minimum_probability),
    /** La última ronda entre dos, calculada, si el bot lo pide: ver calculo.mjs. Null si no lo pide. */
    calculo: manifiesto.river_plan == null ? null : abrirCalculo({ manifiesto: datos, red, espera, gente: copia === undefined ? undefined : readFileSync(join(dirname(ruta), copia)) }),
  };
}
