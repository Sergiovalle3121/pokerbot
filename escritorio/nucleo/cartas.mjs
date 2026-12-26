// Las cartas, qué mano gana a cuál y la fuerza de una mano.
// Dentro del programa una carta es un número de 0 a 51: palo x 13 + rango.
// Palos: tréboles, diamantes, corazones, picas. Rangos: del 2 al as.
import { ErrorDeMesa } from "./error.mjs";
import { PREFLOP_BASE64 } from "./preflop.mjs";

const RANGOS = "23456789TJQKA", PALOS = "cdhs", DIBUJOS = "♣♦♥♠";
const NOMBRES = ["dos", "tres", "cuatro", "cinco", "seis", "siete", "ocho", "nueve", "diez", "jota", "reina", "rey", "as"];
const NOMBRES_DE_PALO = ["tréboles", "diamantes", "corazones", "picas"];

// --- Leer y escribir cartas -------------------------------------------------------------------

function leer(texto, palos, ejemplo) {
  if (Number.isInteger(texto) && texto >= 0 && texto < 52) return texto;
  const limpio = String(texto ?? "").trim().replace(/[\uFE0E\uFE0F]/g, ""), palo = limpio.slice(-1);
  let rango = limpio.slice(0, -1).toUpperCase();
  if (rango === "10") rango = "T";
  const cual = DIBUJOS.includes(palo) ? DIBUJOS.indexOf(palo) : palos.indexOf(palo.toLowerCase());
  if (rango.length !== 1 || !RANGOS.includes(rango) || palo === "" || cual < 0) {
    throw new ErrorDeMesa("carta", `No entiendo la carta «${texto}». Se escribe así: ${ejemplo}`);
  }
  return cual * 13 + RANGOS.indexOf(rango);
}

/** `As`, `Kd`, `10h`, `Tc` o `A♠`. Palos en inglés: s picas, h corazones, d diamantes, c TRÉBOLES. */
export const carta = (texto) => leer(texto, PALOS, "As, Kd, 10h, 7c.");
/** `Ap`, `Kd`, `10c`, `7t` o `A♠`. Palos en español: p picas, c CORAZONES, d diamantes, t tréboles. */
export const cartaEnEspanol = (texto) => leer(texto, "tdcp", "Ap (as de picas), Kd, 10c (corazones), 7t (tréboles).");
export const codigo = (c) => RANGOS[c % 13] + PALOS[(c / 13) | 0];
export const dibujo = (c) => `${c % 13 === 8 ? "10" : RANGOS[c % 13]}${DIBUJOS[(c / 13) | 0]}`;
export const nombreDeCarta = (c) => `${NOMBRES[c % 13]} de ${NOMBRES_DE_PALO[(c / 13) | 0]}`;

// --- Qué mano gana --------------------------------------------------------------------------------

// Las cartas de un palo son un número de 13 bits. Estas tablas dicen, de cada uno: cuántas hay,
// cuál es la más alta, las cinco más altas y hasta dónde llega su escalera.
const CUANTAS = new Uint8Array(8192), ALTA = new Uint16Array(8192), CINCO = new Uint16Array(8192), ESCALERA = new Uint8Array(8192);
for (let m = 1; m < 8192; m++) {
  CUANTAS[m] = CUANTAS[m >> 1] + (m & 1);
  ALTA[m] = 1 << (31 - Math.clz32(m));
  let mejores = m;
  while (CUANTAS[mejores] > 5) mejores &= mejores - 1;
  CINCO[m] = mejores;
  const con = (m << 1) | (m >> 12); // el as también va antes del dos
  const seguidas = con & (con >> 1) & (con >> 2) & (con >> 3) & (con >> 4);
  ESCALERA[m] = seguidas === 0 ? 0 : 35 - Math.clz32(seguidas);
}
export const cuantas = (m) => CUANTAS[m];

/** El valor de una mano de cinco a siete cartas, por palos: el mayor gana y el igual empata. */
export function valor(c, d, h, s) {
  const color = CUANTAS[c] >= 5 ? c : CUANTAS[d] >= 5 ? d : CUANTAS[h] >= 5 ? h : CUANTAS[s] >= 5 ? s : 0;
  if (color !== 0) return ESCALERA[color] > 0 ? (8 << 26) | ESCALERA[color] : (5 << 26) | CINCO[color];
  const todas = c | d | h | s;
  const unaNegra = c ^ d, dosNegras = c & d, unaRoja = h ^ s, dosRojas = h & s;
  const impar = unaNegra ^ unaRoja, dos = dosNegras ^ dosRojas ^ (unaNegra & unaRoja);
  const poker = dosNegras & dosRojas, trios = impar & dos, parejas = dos & ~impar;
  if (poker !== 0) return (7 << 26) | (poker << 13) | ALTA[todas ^ poker];
  if (trios !== 0) {
    const trio = ALTA[trios], relleno = (trios ^ trio) | parejas;
    if (relleno !== 0) return (6 << 26) | (trio << 13) | ALTA[relleno];
  }
  if (ESCALERA[todas] > 0) return (4 << 26) | ESCALERA[todas];
  if (trios !== 0) {
    const resto = todas ^ trios, primera = ALTA[resto];
    return (3 << 26) | (trios << 13) | primera | ALTA[resto ^ primera];
  }
  if (parejas !== 0) {
    const mayor = ALTA[parejas];
    if (parejas !== mayor) {
      const las2 = mayor | ALTA[parejas ^ mayor];
      return (2 << 26) | (las2 << 13) | ALTA[todas ^ las2];
    }
    const resto = todas ^ mayor, primera = ALTA[resto], segunda = ALTA[resto ^ primera];
    return (1 << 26) | (mayor << 13) | primera | segunda | ALTA[resto ^ primera ^ segunda];
  }
  return CINCO[todas];
}

/** Las cartas de cada palo, como cuatro números de 13 bits. */
export function porPalos(cartas) {
  const palos = [0, 0, 0, 0];
  for (const c of cartas) palos[(c / 13) | 0] |= 1 << c % 13;
  return palos;
}
export const valorDe = (cartas) => valor(...porPalos(cartas));

// --- La fuerza ------------------------------------------------------------------------------------

/** Las 169 manos de salida: parejas, del mismo palo y de palos distintos. */
function clase(a, b) {
  const alta = Math.max(a % 13, b % 13), baja = Math.min(a % 13, b % 13);
  return ((a / 13) | 0) === ((b / 13) | 0) ? alta * 13 + baja : baja * 13 + alta;
}

/** Los ocho grupos de manos contra los que se mide cada una, del más fuerte al más flojo. */
function grupo(a, b) {
  const alta = Math.max(a % 13, b % 13), baja = Math.min(a % 13, b % 13), suyas = ((a / 13) | 0) === ((b / 13) | 0);
  const [CUATRO, SIETE, DIEZ, J, Q, K, A] = [2, 5, 8, 9, 10, 11, 12];
  if (alta === baja) return alta >= DIEZ ? 0 : alta >= SIETE ? 1 : 2;
  if (alta === A) return baja === K || (baja === Q && suyas) ? 0 : baja >= J || (baja === DIEZ && suyas) ? 1 : 3;
  if (baja >= DIEZ) return (alta === K && baja === Q) || (suyas && (alta === K ? baja === J : alta - baja === 1)) ? 1 : 4;
  if (suyas && alta - baja <= 2 && baja >= CUATRO) return 5;
  return alta >= J ? 6 : 7;
}
const GRUPO = new Uint8Array(1326);
const pareja = (baja, alta) => (alta * (alta - 1)) / 2 + baja;
for (let alta = 1; alta < 52; alta++) for (let baja = 0; baja < alta; baja++) GRUPO[pareja(baja, alta)] = grupo(alta, baja);

const PREFLOP = Buffer.from(PREFLOP_BASE64, "base64");
const C = new Int32Array(52), D = new Int32Array(52), H = new Int32Array(52), S = new Int32Array(52);
for (let c = 0; c < 52; c++) [C, D, H, S][(c / 13) | 0][c] = 1 << c % 13;
const quedan = new Int32Array(52), puntos = new Float64Array(8), veces = new Float64Array(8), estos = new Int32Array(8);
const byte = (parte) => Math.round(parte * 255);

/**
 * Doce números de 0 a 255 que dicen cuánto vale una mano: cuánto gana de media contra cualquier otra,
 * cuánto ganaría si ya no salieran cartas, cuánto puede mejorar, cuántas veces acaba siendo de las
 * mejores y cuánto gana contra cada grupo. No se sortea nada: se cuentan todos los finales posibles.
 */
export function fuerza(a, b, tablero) {
  if (tablero.length === 0) return Uint8Array.from(PREFLOP.subarray(clase(a, b) * 12, clase(a, b) * 12 + 12));
  const [t0, t1, t2, t3] = porPalos(tablero), [m0, m1, m2, m3] = porPalos([a, b]);
  const libres = [];
  for (let c = 0; c < 52; c++) if (c !== a && c !== b && !tablero.includes(c)) libres.push(c);
  puntos.fill(0);
  veces.fill(0);
  let cuadrado = 0, buenas = 0, finales = 0, puntosHoy = 0, vecesHoy = 0;

  /** Una mano contra las otras 990 en un tablero completo; `x` e `y` son las cartas que faltaban. */
  const final = (x, y, b0, b1, b2, b3) => {
    let n = 0;
    for (const c of libres) if (c !== x && c !== y) quedan[n++] = c;
    const propio = valor(b0 | m0, b1 | m1, b2 | m2, b3 | m3);
    estos.fill(0);
    for (let i = 1; i < n; i++) {
      const alta = quedan[i], fila = (alta * (alta - 1)) / 2;
      const c0 = b0 | C[alta], c1 = b1 | D[alta], c2 = b2 | H[alta], c3 = b3 | S[alta];
      for (let j = 0; j < i; j++) {
        const baja = quedan[j], otro = valor(c0 | C[baja], c1 | D[baja], c2 | H[baja], c3 | S[baja]), g = GRUPO[fila + baja];
        veces[g]++;
        if (otro <= propio) estos[g] += otro < propio ? 2 : 1;
      }
    }
    let total = 0;
    for (let g = 0; g < 8; g++) {
      puntos[g] += estos[g];
      total += estos[g];
    }
    cuadrado += total * total;
    if (total >= 1782) buenas++; // gana al 90 % de las manos
    finales++;
  };

  if (tablero.length < 5) {
    const propio = valor(t0 | m0, t1 | m1, t2 | m2, t3 | m3);
    for (let i = 1; i < libres.length; i++) {
      for (let j = 0; j < i; j++) {
        const x = libres[i], y = libres[j];
        const otro = valor(t0 | C[x] | C[y], t1 | D[x] | D[y], t2 | H[x] | H[y], t3 | S[x] | S[y]);
        if (otro <= propio) puntosHoy += otro < propio ? 2 : 1;
        vecesHoy++;
      }
    }
  }
  if (tablero.length === 5) final(-1, -1, t0, t1, t2, t3);
  else if (tablero.length === 4) for (const x of libres) final(x, -1, t0 | C[x], t1 | D[x], t2 | H[x], t3 | S[x]);
  else {
    for (let i = 1; i < libres.length; i++) {
      for (let j = 0; j < i; j++) {
        const x = libres[i], y = libres[j];
        final(x, y, t0 | C[x] | C[y], t1 | D[x] | D[y], t2 | H[x] | H[y], t3 | S[x] | S[y]);
      }
    }
  }

  const salida = new Uint8Array(12);
  let suma = 0, todas = 0;
  for (let g = 0; g < 8; g++) {
    suma += puntos[g];
    todas += veces[g];
  }
  salida[0] = byte(suma / (2 * todas));
  salida[1] = vecesHoy === 0 ? salida[0] : byte(puntosHoy / (2 * vecesHoy));
  salida[2] = byte(Math.sqrt(cuadrado / finales / (1980 * 1980)));
  salida[3] = byte(buenas / finales);
  for (let g = 0; g < 8; g++) salida[4 + g] = veces[g] === 0 ? salida[0] : byte(puntos[g] / (2 * veces[g]));
  return salida;
}
