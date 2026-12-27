// Lo que ve la red: 546 números de 0 a 255, siempre en el mismo orden. Es la «observation.v2» de
// crates/poker-policy/src/features.rs, con sus nombres en inglés para poder comparar las dos.
// Las cuentas van en 32 bits donde allí van en 32 bits: por eso hay tanto `f`.
import { ASIENTOS, JUEGA, TODO_DENTRO, FUERA, bote, opciones, sigueVivo } from "./mano.mjs";
import { cuantas, fuerza, porPalos, valor } from "./cartas.mjs";
import { costumbres } from "./memoria.mjs";
import { valorDelAsiento } from "./premios.mjs";

export const ENTRADAS = 546;
/** Dónde están las entradas que también se le enseñan a quien juega. */
export const DONDE = { "pot_odds[0]": 64, "call_price[0]": 141, "strength[0]": 407, "strength[1]": 408 };
const f = Math.fround;

/** Escribe las entradas una detrás de otra; si se le da una lista, apunta también cómo se llaman. */
class Escritor {
  constructor(nombres) {
    this.fila = new Uint8Array(ENTRADAS);
    this.n = 0;
    this.nombres = nombres;
  }
  byte(nombre, k, valor) {
    this.nombres?.push(`${nombre}[${k}]`);
    this.fila[this.n++] = valor;
  }
  bytes(nombre, valores) {
    valores.forEach((valor, k) => this.byte(nombre, k, valor));
  }
  parte(nombre, valor) {
    this.byte(nombre, 0, aByte(valor));
  }
  si(nombre, valor) {
    this.byte(nombre, 0, valor ? 255 : 0);
  }
  /** Una casilla encendida de `cuantos`; lo que se pasa va a la última, y -1 las deja todas apagadas. */
  casilla(nombre, cuantos, cual) {
    for (let k = 0; k < cuantos; k++) this.byte(nombre, k, cual >= 0 && k === Math.min(cual, cuantos - 1) ? 255 : 0);
  }
  /** Un valor repartido entre los dos escalones que tiene al lado. */
  tramos(nombre, escalones, valor) {
    this.bytes(nombre, entreEscalones(escalones, valor));
  }
}

function aByte(parte) {
  const n = Math.trunc(f(f(f(parte) * 255) + 0.5));
  return n > 255 ? 255 : n > 0 ? n : 0;
}

function entreEscalones(escalones, valor) {
  const ultimo = escalones.length - 1, salida = new Uint8Array(escalones.length);
  valor = Math.min(Math.max(f(valor), escalones[0]), escalones[ultimo]);
  let alto = 1;
  while (alto < ultimo && valor >= escalones[alto]) alto++;
  const parte = f(f(valor - escalones[alto - 1]) / f(escalones[alto] - escalones[alto - 1]));
  salida[alto] = aByte(parte);
  salida[alto - 1] = 255 - salida[alto];
  return salida;
}

const FICHAS = Float32Array.of(0, 1, 2.5, 4, 6, 9, 13, 18, 25, 40, 75, 200);
const BOTES = Float32Array.of(1.5, 2.5, 4, 6, 10, 16, 30, 60, 150);
const FICHAS_POR_BOTE = Float32Array.of(0, 0.33, 0.7, 1.2, 2, 3.5, 6, 12);
const APUESTAS = Float32Array.of(0, 0.25, 0.4, 0.6, 0.85, 1.25, 2, 4);
const MESA = Float32Array.of(1, 6, 12, 20, 35, 60, 120, 450);
const DECIMAS = Float32Array.of(0, 0.1, 0.2, 0.3, 0.4, 0.5, 0.6, 0.7, 0.8, 0.9, 1);
const QUINTOS = Float32Array.of(0, 0.2, 0.4, 0.6, 0.8, 1);
const RIVAL = Float32Array.of(0, 3, 7, 12, 20, 40, 100);
const LOG451 = Math.log(451);

/** El resumen de las apuestas de la mano que necesita la red. */
function leerApuestas(mano) {
  const vacias = () => Array.from({ length: ASIENTOS }, () => [0, 0, 0, 0]);
  const r = { paso: vacias(), igualo: vacias(), subio: vacias(), resubio: vacias(), subidas: [0, 0, 0, 0], ultimo: [-1, -1, -1, -1], igualaron: 0, hablo: new Set(), boteAntes: 0 };
  for (const { ronda, asiento, tipo, pone, bote: queda } of mano.historia) {
    const ahora = ronda === mano.ronda;
    if (tipo === "pasar") r.paso[asiento][ronda] = 1;
    if (tipo === "igualar") {
      r.igualo[asiento][ronda] = 1;
      if (ahora) r.igualaron++;
    }
    if (tipo === "subir") {
      (r.subidas[ronda] === 0 ? r.subio : r.resubio)[asiento][ronda] = 1;
      r.subidas[ronda]++;
      r.ultimo[ronda] = asiento;
      if (ahora) {
        r.igualaron = 0;
        r.hablo.clear();
        r.boteAntes = queda - pone;
      }
    }
    if (ahora) r.hablo.add(asiento);
  }
  return r;
}

/**
 * La decisión del que tiene el turno, como la ve la red. `mesa` trae lo que no está en la mano:
 * `premios` (del primero al último), `avance` (qué parte del nivel de ciegas se ha jugado, de 0 a 1),
 * `siguiente` (la ciega grande del nivel siguiente) y `personas` (lo que se recuerda de cada asiento).
 */
export function mirar(mano, cartas, tablero, fuerzaDeLaMano, mesa, nombres = null) {
  const e = new Escritor(nombres), yo = mano.turno, { ronda, bb, fichas, total, calle, estado } = mano;
  const ap = leerApuestas(mano);
  const enCiegas = (n) => n / bb, log = (n) => f(Math.log1p(enCiegas(n)) / LOG451);
  const inicial = (i) => fichas[i] + total[i], repartido = (i) => estado[i] !== FUERA, vivo = (i) => sigueVivo(mano, i);
  const rivales = [];
  for (let k = 1; k < ASIENTOS; k++) if (repartido((yo + k) % ASIENTOS)) rivales.push((yo + k) % ASIENTOS);
  const juegan = rivales.length + 1, vivos = rivales.filter(vivo);
  const puede = (i) => estado[i] === JUEGA && fichas[i] > 0;
  const falta = Math.max(0, mano.apuesta - calle[yo]);
  // Si para igualar hay que ir con todo y solo queda otro con fichas, ya no se habla más.
  const cierra = falta >= fichas[yo] && rivales.filter(puede).length === 1;
  const hablara = (i) => puede(i) && (calle[i] < mano.apuesta || !(ap.hablo.has(i) || cierra));
  const orden = [];
  for (let k = 1; k <= ASIENTOS; k++) if (repartido((mano.boton + k) % ASIENTOS)) orden.push((mano.boton + k) % ASIENTOS);
  const puesto = (i) => (orden.indexOf(i) + 1) % juegan; // desde el botón, que es el cero
  const igualar = Math.min(falta, fichas[yo]), alcance = total[yo] + igualar;
  let ganable = mano.sueltas ?? 0, enLaMesa = 0; // del bote, lo que puede ganar quien habla
  for (let i = 0; i < ASIENTOS; i++) {
    ganable += Math.min(total[i], alcance);
    enLaMesa += inicial(i);
  }
  const conLoMio = ganable + igualar, quedan = fichas[yo] - igualar;
  const masHondo = Math.max(0, ...vivos.map(inicial));
  const porJugar = Math.min(quedan, Math.max(0, ...vivos.map((i) => fichas[i] + calle[i] - mano.apuesta)));

  e.casilla("street", 4, ronda);
  e.casilla("dealt_in", 5, juegan - 2);
  e.casilla("live_opponents", 5, vivos.length - 1);
  e.casilla("still_to_act", 6, rivales.filter(hablara).length);
  e.casilla("position_from_button", 6, puesto(yo));
  e.si("is_small_blind", mano.pequena === yo);
  e.si("is_big_blind", mano.grande === yo);

  e.parte("stack_log", log(fichas[yo]));
  e.tramos("stack", FICHAS, enCiegas(fichas[yo]));
  e.tramos("effective_stack", FICHAS, enCiegas(Math.min(inicial(yo), masHondo)));
  e.parte("pot_log", log(ganable));
  e.tramos("pot", BOTES, enCiegas(ganable));
  e.parte("to_call_log", log(igualar));
  e.parte("pot_odds", f(igualar) / f(Math.max(conLoMio, 1)));
  e.parte("call_share_of_stack", f(igualar) / f(Math.max(fichas[yo], 1)));
  e.parte("current_bet_log", log(mano.apuesta));
  e.parte("street_contribution_log", log(calle[yo]));
  e.parte("total_contribution_log", log(total[yo]));
  e.parte("invested_share", f(total[yo]) / f(Math.max(inicial(yo), 1)));
  e.tramos("stack_to_pot", FICHAS_POR_BOTE, f(porJugar) / f(Math.max(conLoMio, 1)));
  e.tramos("faced_bet", APUESTAS, ap.subidas[ronda] === 0 ? 0 : f(igualar) / f(Math.max(ap.boteAntes, 1)));

  e.casilla("raises_this_street", 4, ap.subidas[ronda]);
  e.casilla("raises_preflop", 4, ap.subidas[0]);
  e.casilla("raises_flop", 3, ap.subidas[1]);
  e.casilla("raises_turn", 3, ap.subidas[2]);
  e.casilla("callers_since_raise", 4, ap.igualaron);
  for (let r = 0; r < 4; r++) e.si("hero_last_aggressor", ap.ultimo[r] === yo);
  for (let r = 0; r < 4; r++) {
    e.si("hero_checked", ap.paso[yo][r]);
    e.si("hero_called", ap.igualo[yo][r]);
    e.si("hero_raised", ap.subio[yo][r] || ap.resubio[yo][r]);
  }
  const agresor = ap.ultimo[ronda], delante = agresor >= 0 && agresor !== yo && vivo(agresor) ? agresor : -1;
  e.si("facing_all_in", igualar > 0 && delante >= 0 && estado[delante] === TODO_DENTRO);

  e.parte("level_progress", mesa.avance);
  e.parte("next_blind_growth", f(f(f(mesa.siguiente) / f(bb)) - 1) / 1.5);
  e.tramos("table_chips", MESA, enCiegas(enLaMesa));
  e.parte("chip_share", f(inicial(yo)) / f(Math.max(enLaMesa, 1)));
  e.casilla("larger_stacks", 6, rivales.filter((i) => inicial(i) > inicial(yo)).length);
  e.si("in_the_money", juegan <= mesa.premios.length);
  e.si("on_the_bubble", juegan === mesa.premios.length + 1);

  // Lo que se arriesga y lo que se gana en premios al igualar, o al igualar e ir con todo, contra el
  // rival que más importa en este bote.
  const premios = mesa.premios.slice(0, ASIENTOS), reparto = Math.max(1, premios.reduce((a, b) => a + b, 0));
  const alEmpezar = Array.from({ length: ASIENTOS }, (_, i) => inicial(i));
  const vale = (reparte) => valorDelAsiento(reparte, premios, juegan, yo);
  const ahora = vale(alEmpezar);
  e.parte("icm_equity", ahora / reparto);
  let rival = delante;
  if (rival < 0) for (const i of vivos) if (rival < 0 || fichas[i] >= fichas[rival]) rival = i;
  let precio = 0, precioTodo = 0, precioFichas = 0, riesgo = 0;
  if (rival >= 0) {
    const si = (mias, suyas) => vale(fichas.map((n, i) => (i === yo ? mias : i === rival ? suyas : n)));
    const suyas = fichas[rival] + (bote(mano) - ganable); // lo que no puedo igualar se lo queda siempre
    const mas = Math.max(0, Math.min(quedan, fichas[rival]));
    const siMeVoy = si(fichas[yo], suyas + ganable);
    const loQueCuesta = (gano, pierdo) => (gano - pierdo > 1e-9 ? (siMeVoy - pierdo) / (gano - pierdo) : 0);
    precio = loQueCuesta(si(fichas[yo] + ganable, suyas), si(quedan, suyas + ganable + igualar));
    const pierdoTodo = si(quedan - mas, suyas + ganable + igualar + mas);
    precioTodo = loQueCuesta(si(fichas[yo] + ganable + mas, suyas - mas), pierdoTodo);
    precioFichas = (igualar + mas) / Math.max(1, ganable + 2 * mas + igualar);
    riesgo = siMeVoy > 0 ? (siMeVoy - pierdoTodo) / siMeVoy : 0;
  }
  e.parte("call_price", precio);
  e.tramos("call_price_bins", QUINTOS, precio);
  e.parte("jam_price", precioTodo);
  e.parte("jam_chip_price", precioFichas);
  e.parte("jam_risk", riesgo);

  let anterior = -1; // quién llevaba la iniciativa al llegar a esta ronda
  for (let r = 0; r < ronda; r++) if (ap.ultimo[r] >= 0) anterior = ap.ultimo[r];
  e.si("hero_has_initiative", anterior === yo);
  const turno = (i) => puesto(i) || ASIENTOS; // el botón habla el último
  for (let k = 0; k < ASIENTOS - 1; k++) {
    const hay = k < rivales.length, i = hay ? rivales[k] : yo;
    const si = (nombre, valor) => e.si(nombre, hay && valor), parte = (nombre, valor) => e.parte(nombre, hay ? valor : 0);
    e.si("rival_dealt", hay);
    si("rival_live", vivo(i));
    si("rival_all_in", estado[i] === TODO_DENTRO);
    si("rival_to_act", hablara(i));
    si("rival_in_position", turno(i) > turno(yo));
    si("rival_button", mano.boton === i);
    si("rival_small_blind", mano.pequena === i);
    si("rival_big_blind", mano.grande === i);
    parte("rival_stack_log", log(fichas[i]));
    if (hay) e.tramos("rival_effective_stack", RIVAL, enCiegas(Math.min(inicial(i), inicial(yo))));
    else e.bytes("rival_effective_stack", RIVAL.map(() => 0));
    si("rival_covers", inicial(i) >= inicial(yo));
    parte("rival_street_contribution", log(calle[i]));
    parte("rival_total_contribution", log(total[i]));
    si("rival_last_aggressor", agresor === i);
    si("rival_has_initiative", anterior === i);
    si("rival_preflop_called", ap.igualo[i][0]);
    si("rival_preflop_raised", ap.subio[i][0]);
    si("rival_preflop_reraised", ap.resubio[i][0]);
    for (let r = 1; r < 4; r++) {
      si("rival_postflop_checked", ap.paso[i][r]);
      si("rival_postflop_called", ap.igualo[i][r]);
      si("rival_postflop_raised", ap.subio[i][r] || ap.resubio[i][r]);
    }
    // Cuánto más duele perder contra él de lo que alegra ganarle. Cero si las fichas valen lo que valen.
    let prima = 0;
    if (hay) {
      const cruzan = Math.min(inicial(i), inicial(yo));
      const tras = (signo) => vale(alEmpezar.map((n, j) => (j === yo ? n + signo * cruzan : j === i ? n - signo * cruzan : n)));
      const gano = tras(1) - ahora, pierdo = ahora - tras(-1);
      if (pierdo > 1e-9) prima = 1 - gano / pierdo;
    }
    e.parte("rival_risk_premium", prima);
    e.bytes("rival_read", hay ? costumbres(mesa.personas[i]).map(aByte) : new Array(8).fill(0));
  }

  mirarCartas(e, cartas, tablero, fuerzaDeLaMano);
  e.bytes("legal", opciones(mano).map((hasta) => (hasta >= 0 ? 255 : 0)));
  if (e.n !== ENTRADAS) throw new Error(`salen ${e.n} entradas y no ${ENTRADAS}`);
  return e.fila;
}

/** Hasta dónde llega la mejor escalera; cero si no hay. */
function escalera(rangos) {
  const con = (rangos << 1) | (rangos >> 12);
  return 32 - Math.clz32(con & (con >> 1) & (con >> 2) & (con >> 3) & (con >> 4));
}

function mirarCartas(e, [una, otra], tablero, fuerzaDeLaMano) {
  const alta = Math.max(una % 13, otra % 13), baja = Math.min(una % 13, otra % 13), dobles = alta === baja;
  const mias = porPalos([una, otra]), suyas = porPalos(tablero), hayFlop = tablero.length >= 3, faltan = hayFlop && tablero.length < 5;
  const rangos = suyas[0] | suyas[1] | suyas[2] | suyas[3], todos = rangos | (1 << alta) | (1 << baja);
  const rango = (n) => Array.from({ length: 13 }, (_, k) => ((n >> k) & 1 ? 255 : 0));

  e.casilla("hole_high", 13, alta);
  e.casilla("hole_low", 13, baja);
  e.si("hole_pair", dobles);
  e.si("hole_suited", ((una / 13) | 0) === ((otra / 13) | 0));
  e.casilla("hole_gap", 5, dobles ? -1 : alta - baja - 1);
  e.bytes("preflop_strength", fuerza(una, otra, []));
  e.bytes("strength", fuerzaDeLaMano);
  const de = (k) => fuerzaDeLaMano[k] / 255;
  e.tramos("strength_bins", DECIMAS, de(0));
  e.tramos("strength_now_bins", QUINTOS, de(1));
  e.tramos("strength_vs_premium_bins", QUINTOS, de(4));
  e.tramos("strength_vs_strong_bins", QUINTOS, de(5));

  let repetidos = 0;
  for (let k = 0; k < 13; k++) if (suyas.filter((p) => (p >> k) & 1).length >= 2) repetidos |= 1 << k;
  e.bytes("board_ranks", rango(rangos));
  e.bytes("board_paired_ranks", rango(repetidos));
  e.casilla("turn_rank", 13, tablero.length > 3 ? tablero[3] % 13 : -1);
  e.casilla("river_rank", 13, tablero.length > 4 ? tablero[4] % 13 : -1);
  let palo = 0; // el que más sale en la mesa; si empatan, el que más tengo
  for (let p = 1; p < 4; p++) {
    const mas = cuantas(suyas[p]) - cuantas(suyas[palo]);
    if (mas > 0 || (mas === 0 && cuantas(mias[p]) >= cuantas(mias[palo]))) palo = p;
  }
  e.casilla("board_main_suit", 6, hayFlop ? cuantas(suyas[palo]) : -1);
  e.casilla("hole_in_main_suit", 3, hayFlop ? cuantas(mias[palo]) : -1);

  const hecha = hayFlop ? valor(...suyas.map((p, k) => p | mias[k])) >>> 26 : -1;
  e.casilla("made_hand", 9, hecha);
  const encima = (k) => cuantas((rangos >> (k + 1)) & 0x1fff), enMesa = (k) => (rangos >> k) & 1;
  const pareada = enMesa(alta) ? alta : enMesa(baja) ? baja : -1;
  let clase = -1;
  if (hecha === 1 && dobles) clase = [0, 4][encima(alta)] ?? 5; // por encima de la mesa, bajo una carta o bajo más
  else if (hecha === 1) clase = pareada >= 0 ? 1 + Math.min(encima(pareada), 2) : 6; // con la primera, segunda u otra; o la de la mesa
  else if (hecha === 0) clase = 7;
  e.casilla("pair_kind", 8, clase);
  e.parte("pair_kicker", clase >= 1 && clase <= 3 ? f(pareada === alta ? baja : alta) / 12 : 0);

  let color = false, lejano = false, mejor = false;
  for (let p = 0; p < 4; p++) {
    if (mias[p] === 0 || suyas[p] === 0) continue;
    const hay = cuantas(mias[p] | suyas[p]), mia = 31 - Math.clz32(mias[p]);
    if (hay >= 4) {
      if (faltan && hay === 4) color = true;
      if ((~(mias[p] | suyas[p]) & 0x1fff) >> (mia + 1) === 0) mejor = true; // no queda fuera ninguna más alta
    }
    if (tablero.length === 3 && hay === 3) lejano = true;
  }
  e.si("flush_draw", color);
  e.si("backdoor_flush_draw", lejano);
  e.si("nut_flush_card", mejor);
  let sirven = 0; // cartas que me darían una escalera mejor que la de la mesa
  for (let k = 0; k < 13; k++) {
    if ((todos >> k) & 1) continue;
    const con = escalera(todos | (1 << k));
    if (con > escalera(todos) && con > escalera(rangos | (1 << k))) sirven++;
  }
  e.casilla("straight_draw", 3, faltan ? sirven : -1);
  e.casilla("overcards", 3, hayFlop ? [alta, baja].filter((k) => encima(k) === 0 && !enMesa(k)).length : -1);
}
