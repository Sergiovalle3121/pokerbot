// Abre el motor oficial compilado (engine.wasm, el de la página del proyecto) y apunta torneos enteros. Solo
// hace falta para grabar partidas nuevas: las pruebas usan las que ya están guardadas en datos/.
import { readFileSync } from "node:fs";

/** Las cartas en una letra: A-Z y a-z, en el orden palo x 13 + rango. */
export const LETRAS = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz";
const RANGOS = ["2", "3", "4", "5", "6", "7", "8", "9", "10", "J", "Q", "K", "A"], PALOS = "♣♦♥♠";
const letra = ({ rank, suit }) => LETRAS[PALOS.indexOf(suit[0]) * 13 + RANGOS.indexOf(rank)];

/** `formato` cambia, solo en la memoria, las fichas, las ciegas, el ante y los premios del torneo oficial. */
export async function abrirMotor(ruta, formato = null) {
  const bytes = readFileSync(ruta), { instance } = await WebAssembly.instantiate(formato ? conOtraMesa(bytes, formato) : bytes, {});
  const { memory, reserve, load, call } = instance.exports;
  if (load() !== 1) throw new Error("el motor no acepta su bot");
  const pedir = (orden) => {
    const texto = new TextEncoder().encode(orden), donde = reserve(texto.length);
    new Uint8Array(memory.buffer, donde, texto.length).set(texto);
    const sale = call(donde, texto.length), largo = new DataView(memory.buffer, sale, 4).getUint32(0, true);
    const dice = JSON.parse(new TextDecoder().decode(new Uint8Array(memory.buffer, sale + 4, largo)));
    if (dice.refusal) throw new Error(JSON.stringify(dice.refusal));
    return dice.value;
  };
  return {
    formato,
    crear: (id, semilla, personas) => pedir(`{"op":"create","id":"${id}","request":{"mode":"human","agent":"trained","players":${JSON.stringify(personas)},"seed":${semilla}}}`),
    jugar: (id, vista, { kind, raiseTo }) => pedir(JSON.stringify({ op: "act", id, request: { kind, raiseTo, expectedRevision: vista.decisionRevision } })),
  };
}

/**
 * Juega un torneo y lo devuelve en texto. La primera línea es `T|semilla|asientos de las personas|formato`, y
 * después va una por mano:
 *   botón|nivel|fichas|jugadas|tablero|cartas de las personas|fichas al acabar|lo que podía hacer cada persona
 * Una jugada es asiento + f (se retira), x (pasa), c (iguala) o r (sube) y a cuánto: `3r60`. `decide(vista)`
 * elige por las personas. Para después de `manos` manos, si antes no se han quedado todas sin fichas.
 */
export function grabar(motor, id, semilla, personas, decide, manos = 250) {
  const asientos = personas.map((_, i) => Math.floor((i * 6) / personas.length)), lineas = [], { formato } = motor;
  let vista = motor.crear(id, semilla, personas), mano = null, antes = null, tienen = new Array(6).fill(formato?.fichas ?? 1500);
  for (;;) {
    for (const cuadro of vista.frames) {
      const { seats } = cuadro;
      if (mano?.numero !== cuadro.handIndex) {
        mano = { numero: cuadro.handIndex, boton: cuadro.buttonSeat, nivel: cuadro.levelIndex, fichas: tienen, jugadas: [], tablero: "", suyas: asientos.map((i) => seats[i].cards?.map(letra).join("") ?? ""), puede: [] };
      }
      mano.tablero = cuadro.board.map(letra).join("");
      if (cuadro.result) {
        tienen = seats.map((s) => s.stack);
        lineas.push([mano.boton, mano.nivel, mano.fichas, mano.jugadas.join(" "), mano.tablero, mano.suyas, tienen, mano.puede.join(" ")].join("|"));
      } else if (cuadro.actingSeat !== null) {
        // Antes del flop, la página enseña el ante como si fuera parte de la apuesta.
        const apuestas = (c) => c.seats.map((s, k) => s.bet - (c.street === "preflop" ? Math.min(formato?.ante ?? 0, mano.fichas[k]) : 0));
        const i = cuadro.actingSeat, ahora = apuestas(cuadro)[i], previas = antes.street === cuadro.street ? apuestas(antes) : new Array(6).fill(0);
        mano.jugadas.push(i + (seats[i].status === "folded" ? "f" : ahora === previas[i] ? "x" : ahora > Math.max(...previas) ? `r${ahora}` : "c"));
      }
      antes = cuadro;
    }
    if (vista.completed || lineas.length >= manos || !asientos.includes(vista.actingSeat)) break;
    const l = vista.legalActions;
    mano.puede.push([l.callAmount, l.minRaiseTo, l.maxRaiseTo, (l.canFold ? 1 : 0) + (l.canRaise ? 2 : 0) + (l.canAllIn ? 4 : 0)].join(","));
    vista = motor.jugar(id, vista, decide(vista));
  }
  if (vista.fallbackDecisions) throw new Error(`en el torneo ${semilla}, el bot oficial tuvo que improvisar`);
  return `T|${semilla}|${asientos.join("")}|${formato ? JSON.stringify(formato) : ""}\n${lineas.join("\n")}\n`;
}

// --- El mismo motor con otra mesa -----------------------------------------------------------------

const numero = (n) => {
  const salida = [];
  for (let v = BigInt(n); ;) {
    const byte = Number(v & 127n);
    v >>= 7n;
    const fin = (v === 0n && !(byte & 64)) || (v === -1n && Boolean(byte & 64));
    salida.push(fin ? byte : byte | 128);
    if (fin) return salida;
  }
};
const largo = (n) => {
  const salida = [];
  do { salida.push((n & 127) | (n > 127 ? 128 : 0)); n >>>= 7; } while (n > 0);
  return salida;
};
const i32 = (n) => [0x41, ...numero(n)], i64 = (n) => [0x42, ...numero(n)], de = (local) => [0x20, local];
const guardar64 = (donde) => [0x37, 3, ...largo(donde)], guardar32 = (donde) => [0x36, 2, ...largo(donde)];

/**
 * El motor con otras fichas, ciegas, ante y premios: { fichas, manos, niveles: [[sb, bb], ...], ante, premios }.
 * Vuelve a escribir, dentro del programa compilado, la función que fija los datos del torneo
 * (TournamentConfig::sng6_regular_65_35_v1); todo lo demás es el código oficial sin tocar.
 */
export function conOtraMesa(original, { fichas = 1500, manos = 12, niveles, ante = 0, premios = [390, 210] }) {
  let bytes = Buffer.from(original);
  const n = premios.length, cuantos = niveles.length;
  // La función se encuentra por los premios 210 y 390, que solo salen en ella.
  const clave = Buffer.from([...de(2), ...i64(210), ...guardar64(8), ...de(2), ...i64(390), ...guardar64(0)]);
  const donde = bytes.indexOf(clave);
  if (donde < 0 || bytes.indexOf(clave, donde + 1) >= 0) throw new Error("este motor no se puede cambiar: ya no es como se esperaba");
  let p = 8;
  const leer = () => { let v = 0, s = 0, b; do { b = bytes[p++]; v += (b & 127) * 2 ** s; s += 7; } while (b & 128); return v; };
  let seccion;
  while (p < bytes.length) {
    const en = p, id = bytes[p++], mide = leer(), dentro = p;
    if (id === 10) seccion = { en, dentro, fin: dentro + mide };
    p = dentro + mide;
  }
  p = seccion.dentro;
  leer();
  let funcion;
  while (p < seccion.fin) {
    const en = p, mide = leer(), dentro = p;
    if (donde >= dentro && donde < dentro + mide) funcion = { en, dentro, fin: dentro + mide };
    p = dentro + mide;
  }
  let cuerpo = [...bytes.subarray(funcion.dentro, funcion.fin)];
  const buscar = (trozo, desde = 0) => {
    const k = Buffer.from(cuerpo).indexOf(Buffer.from(trozo), desde);
    if (k < 0) throw new Error("este motor no se puede cambiar: ya no es como se esperaba");
    return k;
  };
  const cambiar = (viejo, nuevo, hasta = null) => {
    const k = buscar(viejo), fin = hasta ? buscar(hasta, k) + hasta.length : k + viejo.length;
    cuerpo = [...cuerpo.slice(0, k), ...nuevo, ...cuerpo.slice(fin)];
  };
  cambiar([...i32(16), 0x10], [...i32(8 * n), 0x10]);
  cambiar([...clave], premios.flatMap((premio, k) => [...de(2), ...i64(premio), ...guardar64(8 * k)]));
  cambiar([...i32(224), 0x10], [...i32(16 * cuantos), 0x10]);
  const nivel = (sitio, valor) => [...de(3), ...i64(valor), ...guardar64(sitio)];
  cambiar(nivel(216, 8000), niveles.flatMap(([sb, bb], k) => [...nivel(16 * k, sb), ...nivel(16 * k + 8, bb)]), nivel(0, 10));
  const dos32 = (alto, bajo) => BigInt(alto) * 2n ** 32n + BigInt(bajo);
  cambiar(i64(dos32(2, 21)), i64(dos32(n, 21)));
  cambiar([...i64(1500), ...guardar64(0)], [...i64(fichas), ...guardar64(0)]);
  cambiar([...i64(12), ...guardar64(16)], [...i64(manos), ...guardar64(16)]);
  cambiar(i64(dos32(14, 2)), i64(dos32(cuantos, n)));
  cambiar([...i32(14), ...guardar32(72)], [...i32(cuantos), ...guardar32(72)]);
  cambiar([...i64(0), ...guardar64(24)], [...i64(ante), ...guardar64(24)]);
  const nuevaFuncion = Buffer.from([...largo(cuerpo.length), ...cuerpo]);
  const contenido = Buffer.concat([bytes.subarray(seccion.dentro, funcion.en), nuevaFuncion, bytes.subarray(funcion.fin, seccion.fin)]);
  bytes = Buffer.concat([bytes.subarray(0, seccion.en), Buffer.from([10, ...largo(contenido.length)]), contenido, bytes.subarray(seccion.fin)]);
  return bytes;
}
