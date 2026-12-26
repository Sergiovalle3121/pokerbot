// Cómo se lee lo que escribe el dueño: cartas, cantidades, jugadas, nombres y órdenes. Aquí no se decide nada:
// cada función mira el principio de un texto ya limpio y dice qué hay y cuántas letras ocupa, o null.

/** Minúsculas, sin acentos, con un solo espacio y sin los signos invisibles que a veces llevan los dibujos de los palos. */
export const limpiar = (texto) => texto.toLowerCase().normalize("NFD").replace(/[\ufe0e\ufe0f\u0300-\u036f\u200b-\u200f\u2060\ufeff]/g, "").replace(/\s+/g, " ");
/** Un nombre sin nada que no sean letras y números: «José Luis» → joseluis. */
export const soloLetras = (nombre) => limpiar(nombre).replace(/[^a-z0-9]/g, "");

// --- Cartas ---------------------------------------------------------------------------------------

// Los palos, en el orden del núcleo: tréboles 0, diamantes 1, corazones 2, picas 3. La c es de corazones.
const PALOS = {
  c: 2, h: 2, "♥": 2, corazon: 2, corazones: 2, hearts: 2,
  d: 1, r: 1, "♦": 1, diamante: 1, diamantes: 1, rombo: 1, rombos: 1, diamonds: 1,
  t: 0, "♣": 0, trebol: 0, treboles: 0, clubs: 0,
  p: 3, e: 3, s: 3, "♠": 3, pica: 3, picas: 3, espada: 3, espadas: 3, spades: 3,
};
const VALORES = { a: 12, k: 11, q: 10, j: 9, t: 8, 10: 8, 9: 7, 8: 6, 7: 5, 6: 4, 5: 3, 4: 2, 3: 1, 2: 0 };
const EN_LETRA = { as: 12, rey: 11, reina: 10, dama: 10, jota: 9, diez: 8, nueve: 7, ocho: 6, siete: 5, seis: 4, cinco: 3, cuatro: 2, tres: 1, dos: 0 };
const largosPrimero = (lista) => [...lista].sort((a, b) => b.length - a.length);
const PALO = `(${largosPrimero(Object.keys(PALOS).filter((p) => p.length > 1)).join("|")}|[chdrtpes♥♦♣♠])`;
const CON_PALABRA = new RegExp(`^(${largosPrimero(Object.keys(EN_LETRA)).join("|")}) (?:de )?${PALO}(?![a-z♥♦♣♠])`);
const CORTA = new RegExp(`^(10|[2-9tjqka])( de |(?<=\\d)de | ?)${PALO}`); // «ade p» es una persona que pasa, no «a de p»

/** Una carta: [cuál, letras gastadas, cómo se escribió el palo]. Con `ingles`, la c es de clubs (tréboles). */
function leerCarta(texto, { ingles = false, pegadas = false } = {}) {
  const palabra = CON_PALABRA.exec(texto), hay = palabra ?? CORTA.exec(texto);
  if (!hay) return null;
  const palo = hay.at(-1);
  // Cuando alguien puede apostar, «10 p» es «pone 10, y el siguiente pasa»; la carta se escribe pegada: 10p.
  if (pegadas && !palabra && hay[2] === " " && /^[a-z]$/.test(palo)) return null;
  const valor = palabra ? EN_LETRA[hay[1]] : VALORES[hay[1]];
  return [(ingles && palo === "c" ? 0 : PALOS[palo]) * 13 + valor, hay[0].length, palo];
}

/**
 * Todas las cartas seguidas que haya al principio: `cartas`; `fin`, dónde acaba cada una; y `palos`, cómo se escribieron.
 * Una palabra es de cartas entera o no lo es: «acjc» son dos, pero «jes» es Jesús y no la jota de espadas y una s. Y una
 * carta con un espacio dentro empieza palabra: «ada p» es Ada que pasa, y no el as de diamantes y «a p».
 */
export function leerCartas(texto, como = {}) {
  const cartas = [], fin = [], palos = [];
  let en = 0, seguras = 0;
  for (;;) {
    const hueco = /^(?:[ ,]+(?:y )?)*/.exec(texto.slice(en))[0].length;
    if (hueco > 0) seguras = cartas.length;
    const una = leerCarta(texto.slice(en + hueco), como);
    if (!una || (en > 0 && hueco === 0 && texto.slice(en, en + una[1]).includes(" "))) {
      const n = /[a-z0-9]/.test(texto[en] ?? "") ? seguras : cartas.length;
      return { cartas: cartas.slice(0, n), fin: fin.slice(0, n), palos: palos.slice(0, n) };
    }
    en += hueco + una[1];
    cartas.push(una[0]);
    fin.push(en);
    palos.push(una[2]);
  }
}

// --- Cantidades -----------------------------------------------------------------------------------

const LO_MAS = 9_999_999; // nadie tiene tantas fichas: es una tecla que se quedó pulsada

/** Un número entero: 1500, 1,500 o 1.500. Con decimales, null: 5.10 no son 5 fichas, un punto y 10. */
export function leerNumero(texto) {
  const hay = /^(?:\d{1,3}(?:[.,]\d{3})+|\d+)(?!\d)/.exec(texto)?.[0];
  if (!hay) return null;
  const cola = texto.slice(hay.length);
  if (/^[.,]\d/.test(cola) && !leerCarta(cola.slice(1))) return null; // en «60.7c» el punto es «no va nadie más» y viene una carta
  const numero = Number(hay.replace(/[.,]/g, ""));
  return numero > LO_MAS ? null : [numero, hay.length];
}

/** Una lista de números y nada más, con espacios, comas, / o - entre ellos. Null si hay otra cosa. */
export function leerNumeros(texto) {
  const salen = [];
  for (const trozo of texto.trim().split(/[ /]+|(?<=\d)-(?=\d)/).filter(Boolean)) {
    // «1,500» es un número y «1500,2000» son dos.
    const partes = /^\d{1,3}(?:[.,]\d{3})+$/.test(trozo) ? [trozo.replace(/[.,]/g, "")] : trozo.split(",").filter(Boolean);
    if (partes.some((n) => !/^\d+$/.test(n) || Number(n) > LO_MAS)) return null;
    salen.push(...partes.map(Number));
  }
  return salen;
}

/** «65 35», «uno»… como lista, o null. Los premios no pueden ir de menos a más. */
export function leerPremios(texto) {
  if (/^(?:uno|primero|todo|el primero|todo para el primero)$/.test(texto)) return [100];
  const nums = leerNumeros(texto.replaceAll("%", " ").replace(/\by\b/g, " "));
  return nums?.length && nums[0] > 0 && nums.every((n, i) => i === 0 || n <= nums[i - 1]) ? nums : null;
}

/** Cuándo suben las ciegas: { manos }, { minutos }, { nunca } o {} (yo aviso). Null si no se entiende. */
export function leerSuben(texto) {
  if (/^(?:|(?:yo )?(?:te )?aviso(?: yo)?|no se|ni idea)$/.test(texto)) return {};
  if (/^(?:nunca|no|no suben)$/.test(texto)) return { nunca: true };
  if (/^(?:cada )?(?:una |1 )?hora$/.test(texto)) return { minutos: 60 };
  if (/^(?:cada )?media hora$/.test(texto)) return { minutos: 30 };
  const hay = /^(?:cada )?(\d+)? ?(m|mins?|minutos?|manos?)?$/.exec(texto);
  if (!hay || Number(hay[1] ?? 1) === 0) return null;
  const n = hay[1] && Number(hay[1]);
  return /^m(?:in|$)/.test(hay[2] ?? "") ? { minutos: n ?? 15 } : { manos: n ?? 12 };
}

// --- Jugadas --------------------------------------------------------------------------------------

export const JUGADAS = {
  paso: ["p", "paso", "pasa", "check"],
  fuera: ["fold", "fuera", "no voy", "no va", "me retiro", "se retira", "retiro", "tiro", "tira", "me tiro", "se tira", "no quiero", "no quiere"],
  voy: ["v", "voy", "va", "veo", "igual", "igualo", "iguala", "pago", "paga", "call", "la veo", "lo veo", "la ve", "lo ve", "quiero", "quiere", "completo", "completa"],
  subo: ["subo", "sube", "apuesto", "apuesta", "abro", "abre", "pongo", "pone", "raise", "bet"],
  todo: ["t", "todo", "todo dentro", "con todo", "va con todo", "voy con todo", "se va con todo", "me voy con todo", "all in", "all-in", "allin", "resto", "mi resto", "su resto", "el resto"],
  bote: ["bote", "el bote", "un bote", "pozo", "el pozo"],
  medio: ["medio bote", "medio pozo", "mitad del bote", "la mitad del bote"],
  hecho: ["ok", "hecho", "listo", "si"],
  // Lo mismo que el punto. «El resto no va» no puede leerse como «el resto»: sería alguien yendo con todo.
  nadie: [
    "nadie", "nadie mas", "nadie va", "nadie mas va", "nadie paga", "nadie quiere", "no va nadie", "no va nadie mas", "no van", "se retiran", "se retiran todos", "todos se retiran",
    "pasan", "pasan todos", "todos pasan", "todos fuera", "el resto no", "el resto no va", "el resto pasa", "el resto se retira", "los demas no", "los demas no van", "los demas pasan", "los demas se retiran",
  ],
};
const FRASES = Object.entries(JUGADAS).flatMap(([que, frases]) => frases.map((frase) => [frase, que])).sort((a, b) => b[0].length - a[0].length);

/** La jugada con que empieza el texto: [cuál, letras gastadas]. Solo palabras enteras, y las frases largas primero. */
export function leerJugada(texto) {
  for (const [frase, que] of FRASES) if (texto.startsWith(frase) && !/[a-z]/.test(texto[frase.length] ?? "")) return [que, frase.length];
  // «ppv» son tres personas: se lee la primera letra.
  return /^[pvt]{2,}(?![a-z])/.test(texto) ? [{ p: "paso", v: "voy", t: "todo" }[texto[0]], 1] : null;
}

// --- Órdenes --------------------------------------------------------------------------------------

export const ORDENES = [
  "u", "borra", "mesa", "porque", "fichas", "ciegas", "suben", "reparte", "levanta", "vuelve", "adios", "llega", "recompra",
  "gano", "pregunta", "nueva", "ficha", "ante", "premios", "palos", "ayuda", "fin",
];
const TAMBIEN = { deshacer: "u", deshaz: "u", salir: "fin", cerrar: "fin", help: "ayuda", gana: "gano", ganaron: "gano", gane: "gano yo", reparto: "reparte yo" };

/** Si la primera palabra es una orden, [la orden, lo que lleva detrás]. Se queda con la línea entera. */
export function leerOrden(texto) {
  texto = texto.replace(/^por que\b/, "porque");
  const palabra = /^[a-z]+/.exec(texto)?.[0] ?? "", orden = Object.hasOwn(TAMBIEN, palabra) ? TAMBIEN[palabra] : ORDENES.includes(palabra) ? palabra : null;
  if (!orden) return null;
  const [cual, lleva = ""] = orden.split(" "), detras = texto.slice(palabra.length).replace(/^[ :]+/, "").trim();
  // «gané» es «gano yo»; «gané yo» también, y no «gano yo yo».
  return [cual, lleva && !`${detras} `.startsWith(`${lleva} `) ? `${lleva} ${detras}`.trim() : detras];
}

// --- Nombres --------------------------------------------------------------------------------------

const SUELTAS = "yo tu mi mis tus de del a y e el la las lo los no se me con mas hasta detras cada sin todos nada flop turn river carta cartas tengo".split(" ");
/** Palabras que no pueden ser el nombre de nadie, ni entero ni corto. */
export const RESERVADAS = new Set([...Object.keys(EN_LETRA), ...FRASES.flatMap(([frase]) => frase.split(/[ -]/)), ...ORDENES, ...Object.keys(TAMBIEN), ...SUELTAS]);

const sonCartas = (texto) => leerCartas(texto).fin.at(-1) === texto.length;
/** ¿Se podría confundir con una carta, una orden o una jugada? */
export const confunde = (nombre) => sonCartas(nombre) || RESERVADAS.has(nombre) || /^[pvt]+$/.test(nombre);

/** Un nombre como se enseña: «josé  luis» → José Luis. */
const comoNombre = (texto) => texto.normalize("NFC").trim().replace(/\s+/g, " ").replace(/(^|\s)\S/g, (letra) => letra.toUpperCase());

/** Los nombres de una línea: con espacios («ana beto caro») o con comas («José Luis, María y Pepe»). */
export function separarNombres(crudo) {
  const trozos = crudo.includes(",") ? crudo.split(",").flatMap((t) => t.split(/\s+y\s+/i)) : crudo.split(/\s+/);
  return trozos.map((t) => t.trim().replace(/^y\s+/i, "")).filter((t) => t && !/^y$/i.test(t)).map(comoNombre);
}

/** «Llega Eva 1500 detrás de Beto»: { nombre, fichas, detras }, o null. Se lee la línea sin limpiar, para no perder los acentos. */
export function leerLlegada(linea) {
  const hay = /^\s*\S+\s+(.+?)[\s,]+(?:con\s+)?(\d[\d.,]*)(?:\s*fichas)?[\s,]+(?:se\s+sienta\s+)?(?:detr[aá]s|despu[eé]s|a\s+la\s+izquierda|al\s+lado)\s+(?:del?\s+)?(.+?)[\s.]*$/iu.exec(linea.normalize("NFC"));
  const fichas = hay && leerNumero(hay[2].replace(/[.,]$/, ""));
  if (!fichas || /,|\sy\s/i.test(hay[1])) return null;
  const detras = limpiar(hay[3]);
  return { nombre: comoNombre(hay[1]), fichas: fichas[0], detras: /^mi[oa]?$/.test(detras) ? "yo" : detras };
}

/** Por qué no sirven esos nombres, dicho para el dueño, o null si sirven. */
export function pegaDeLosNombres(nombres) {
  const limpios = nombres.map(soloLetras);
  for (const [i, limpio] of limpios.entries()) {
    if (limpio === "yo") return "Sin ti: escribe solo a los demás, empezando por tu izquierda.";
    if (!/^[a-z]./.test(limpio)) return `«${nombres[i]}» no me sirve de nombre: tiene que empezar por una letra y tener dos o más.`;
    if (confunde(limpio)) return `«${nombres[i]}» no me sirve de nombre: se confunde con una carta, una jugada o una orden. Ponle otro, por ejemplo un apodo.`;
    if (limpios.indexOf(limpio) !== i) return `Hay dos «${nombres[i]}». Distínguelos: ${nombres[i]}g y ${nombres[i]}m, por ejemplo.`;
  }
  return null;
}

/** El principio más corto de cada nombre, de dos letras o más, que solo puede ser esa persona. Si no lo hay, el nombre entero. */
export function claves(nombres) {
  const limpios = nombres.map(soloLetras);
  return limpios.map((nombre, i) => {
    for (let largo = 2; largo < nombre.length; largo++) {
      const corto = nombre.slice(0, largo);
      if (!confunde(corto) && !limpios.some((otro, j) => j !== i && otro.startsWith(corto))) return corto;
    }
    return nombre;
  });
}

/**
 * A quién se nombra: [asiento, letras gastadas], null si a nadie, o "varios" si puede ser más de una persona.
 * De cada persona hace falta `asiento`, `limpio` (solo letras) y `frase` (con sus espacios).
 */
export function leerNombre(texto, personas) {
  const [entero] = personas.filter(({ frase }) => texto.startsWith(frase) && !/[a-z]/.test(texto[frase.length] ?? "")).sort((a, b) => b.frase.length - a.frase.length);
  if (entero) return [entero.asiento, entero.frase.length];
  const letras = /^[a-z]+/.exec(texto)?.[0] ?? "";
  if (letras === "tu") return leerNombre("yo", personas);
  if (letras.length < 2 || confunde(letras)) return null;
  const suyos = personas.filter(({ limpio }) => limpio.startsWith(letras));
  return suyos.length === 1 ? [suyos[0].asiento, letras.length] : suyos.length > 1 ? "varios" : null;
}
