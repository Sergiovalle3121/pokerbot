// La última ronda entre dos, calculada, y el turn si el plan del bot también lo calcula. Las cuentas las hace
// bot.wasm, que es el bot oficial compilado (local/ en el repositorio); aquí solo se le cuenta la mano como él la
// conoce. Si en la mesa pasa algo que el bot oficial no conoce (una ciega que nadie puso, uno que se retira sin que
// nadie apueste…), esa ronda la juega la red. Tampoco conoce el ante: se le cuenta la mano sin él.
import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { sinAnte } from "./ante.mjs";
import { ErrorDeMesa } from "./error.mjs";
import { ASIENTOS, CALLES, IGUALAR, RETIRARSE, TODO, bote, comoTodo, maximo, minimo, opciones, paraIgualar, sigueVivo } from "./mano.mjs";

const ESTADO = ["in_hand", "folded", "all_in", "eliminated"], HACE = { retirarse: "fold", pasar: "check", igualar: "call" };
const COMO = ["fold", "check_call", "raise_min", "pot33", "pot50", "pot75", "pot100", "pot150", "pot200", "all_in"];
/** Lo más que se espera por una jugada, en milisegundos. Si no le llega, esa ronda la juega la red. */
const ESPERA = 6000;
/** Cuántas jugadas ya calculadas se recuerdan: solo son diez números cada una. */
const RECUERDA = 500;

/** El módulo: junto a este archivo o, en el repositorio, donde lo compilan. Null si no está. */
export const moduloDelCalculo = () => ["bot.wasm", "../../local/bot.wasm"].map((c) => fileURLToPath(new URL(c, import.meta.url))).find((c) => existsSync(c)) ?? null;

/** Lo que se sabe de una persona, con los nombres del bot oficial. */
const memoria = (s) => ({
  hands: s?.manos ?? 0, entered: s?.entro ?? 0, raised: s?.subio ?? 0, faced_raise: s?.leSubieron ?? 0, folded_to_raise: s?.seRetiro ?? 0, reraised: s?.resubio ?? 0,
  later_actions: s?.jugadas ?? 0, later_bets: s?.aposto ?? 0, faced_bet: s?.leApostaron ?? 0, folded_to_bet: s?.cedio ?? 0, jammed: s?.todo ?? 0, idle: s?.quieto ?? 0, punished: 0,
});

/** Los premios en números enteros, como los lee el bot oficial. Solo cuenta cuánto es uno de otro. */
const enteros = (premios) => (premios.every(Number.isInteger) ? [...premios] : premios.map((p) => Math.round(1000 * p)));

/** Lo que ve quien tiene el turno, tal como lo da el motor oficial («Observation»). */
export function observacion(mano, mias, { numero, premios }) {
  const { turno } = mano, suyas = opciones(mano), sube = suyas.some((hasta, k) => k > IGUALAR && hasta >= 0), tope = maximo(mano), falta = paraIgualar(mano);
  let apuesta = mano.bb, subida = mano.bb, ronda = 0;
  return {
    schema_version: 1, preset_id: "sng6_regular_65_35_v1", hand_number: numero, street: CALLES[mano.ronda],
    button: mano.boton, small_blind_seat: mano.pequena, big_blind_seat: mano.grande, small_blind: mano.sb, big_blind: mano.bb,
    acting_seat: turno, hero_hole_cards: [...mias], board: [...mano.tablero], pot: bote(mano), current_bet: mano.apuesta, to_call: Math.max(0, mano.apuesta - mano.calle[turno]),
    minimum_raise_to: sube && tope >= minimo(mano) ? minimo(mano) : null, maximum_raise_to: tope, payouts: enteros(premios),
    players_remaining: mano.inicio.filter((n) => n > 0).length,
    players: mano.estado.map((estado, i) => ({
      seat: i, name: "", stack: mano.fichas[i], state: ESTADO[estado], is_button: i === mano.boton, street_contribution: mano.calle[i], total_contribution: mano.total[i],
    })),
    legal_actions: suyas.flatMap((hasta, k) => {
      if (hasta < 0) return [];
      if (k === RETIRARSE) return [{ action: { kind: "fold" }, amount_to: null, bucket: COMO[k], is_all_in: false }];
      if (k === IGUALAR) return [{ action: { kind: falta === 0 ? "check" : "call" }, amount_to: hasta, bucket: COMO[k], is_all_in: falta > 0 && falta === mano.fichas[turno] }];
      return [{ action: { kind: "raise_to", amount: hasta }, amount_to: hasta, bucket: COMO[k === TODO ? comoTodo(mano) : k], is_all_in: k === TODO }];
    }),
    action_history: mano.historia.map((h, k) => {
      if (h.ronda !== ronda) [ronda, apuesta, subida] = [h.ronda, 0, mano.bb];
      const subio = h.tipo === "subir", entera = subio && ((apuesta === 0 && h.hasta >= mano.bb) || h.hasta - apuesta >= subida);
      if (entera) subida = Math.max(h.hasta - apuesta, mano.bb);
      if (subio) apuesta = h.hasta;
      return {
        sequence: k, street: CALLES[h.ronda], seat: h.asiento, action: subio ? { kind: "raise_to", amount: h.hasta } : { kind: HACE[h.tipo] },
        paid: h.pone, bet_to: h.hasta, pot_after: h.bote, full_raise: entera, decision_model_hash: null, decision_latency_micros: null,
      };
    }),
  };
}

/** Si esta decisión se puede calcular: dos que empezaron con fichas la última ronda, o el turn. Lo demás lo mira el módulo. */
export function esDeDos(mano, conTurn) {
  const quedan = Array.from({ length: ASIENTOS }, (_, i) => i).filter((i) => sigueVivo(mano, i));
  return (mano.ronda === 3 || (conTurn && mano.ronda === 2)) && quedan.length === 2 && quedan.every((i) => mano.fichas[i] + mano.calle[i] > 0) && mano.ante === 0 && mano.pequena >= 0 && !mano.corta;
}

/**
 * Abre el módulo con un bot: su manifiesto, su red y la gente que copia, tal como están en el disco. Lo que
 * devuelve contesta con la probabilidad de cada una de las diez jugadas, o null si esta la tiene que jugar la
 * red. Con `soloSiYaEsta` no calcula nada nuevo: contesta si ya lo sabía. Lo de mis cartas se queda apuntado en
 * la mano, para que al repasar una partida guardada salga lo mismo que se dijo.
 */
export function abrirCalculo({ manifiesto, red, gente = Buffer.alloc(0), espera = ESPERA }) {
  const modulo = moduloDelCalculo(), sabidas = new Map(), conTurn = Boolean(JSON.parse(manifiesto).river_plan?.turns);
  if (!modulo) throw new ErrorDeMesa("bot", "El bot pide calcular la última ronda («river_plan»), y falta el archivo que lo hace: nucleo/bot.wasm.");
  const compilado = new WebAssembly.Module(readFileSync(modulo));
  let motor;
  const pide = (datos, funcion) => {
    const donde = motor.reserve(datos.length); // antes de mirar su memoria, que al crecer cambia de sitio
    new Uint8Array(motor.memory.buffer, donde, datos.length).set(datos);
    const largo = funcion(), dice = JSON.parse(Buffer.from(motor.memory.buffer, motor.answered(), largo).toString("utf8"));
    if (dice.error !== undefined) throw new Error(dice.error);
    return dice;
  };
  const abrir = () => {
    motor = new WebAssembly.Instance(compilado, { bot: { now: () => performance.now(), failed() {} } }).exports;
    pide(Buffer.concat([red, manifiesto, gente]), () => motor.load(red.length, manifiesto.length));
  };
  try {
    abrir();
  } catch (error) {
    throw new ErrorDeMesa("bot", `El bot pide calcular la última ronda («river_plan»), y el archivo que lo hace no puede con él: ${error.message}`);
  }
  const calcular = (pregunta) => {
    try {
      return pide(Buffer.from(JSON.stringify(pregunta)), () => motor.decide());
    } catch (error) {
      // Después de un fallo así el módulo no puede seguir: se abre otra vez. Esta jugada, la red.
      if (error instanceof WebAssembly.RuntimeError) abrir();
      return { used: "network", river: { result: "failed", error: error.message } };
    }
  };
  return (mano, mias, { numero, premios, personas, oficial }, { soloSiYaEsta = false } = {}) => {
    const vista = oficial ? mano : sinAnte(mano); // el oficial, con ante, juega con la red
    if (!esDeDos(vista, conTurn)) return null;
    const pregunta = { observation: observacion(vista, mias, { numero, premios }), memory: personas.map((p) => memoria(p?.sabe)), seed: "1", river_ms: espera };
    const clave = createHash("sha1").update(JSON.stringify(pregunta)).digest("base64");
    if (mano.calculado?.clave === clave) return mano.calculado.partes && Float32Array.from(mano.calculado.partes);
    if (!sabidas.has(clave)) {
      if (soloSiYaEsta) return null;
      const { used, actions } = calcular(pregunta), partes = Array(COMO.length).fill(0);
      if (used === "river_plan") for (const { action, bucket, is_all_in: todo, probability } of actions) partes[action.kind === "raise_to" && todo ? TODO : COMO.indexOf(bucket)] = probability;
      if (sabidas.size >= RECUERDA) sabidas.delete(sabidas.keys().next().value);
      sabidas.set(clave, used === "river_plan" ? partes : null);
    }
    const partes = sabidas.get(clave);
    if (mias === mano.misCartas) mano.calculado = { clave, partes };
    return partes && Float32Array.from(partes);
  };
}
