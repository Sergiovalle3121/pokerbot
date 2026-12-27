// Lo que usan varias pruebas: la baraja del bot oficial, la cuenta de lo comprobado y los archivos guardados.
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { brotliDecompressSync } from "node:zlib";

const M = (1n << 64n) - 1n, PASO = 0x9e3779b97f4a7c15n;

/** Los sorteos del bot oficial (SplitMix64). */
export class Sorteo {
  constructor(semilla) { this.estado = BigInt(semilla) & M; }
  siguiente() {
    this.estado = (this.estado + PASO) & M;
    let v = this.estado;
    v = ((v ^ (v >> 30n)) * 0xbf58476d1ce4e5b9n) & M;
    v = ((v ^ (v >> 27n)) * 0x94d049bb133111ebn) & M;
    return v ^ (v >> 31n);
  }
}
/** La semilla con la que el bot oficial del asiento `i` elige sus jugadas en el torneo `semilla`. */
export const semillaDelBot = (semilla, i) => BigInt(semilla) ^ ((BigInt(i + 1) * PASO) & M);

/** Las cartas de un torneo oficial: salen todas de su semilla. */
export class Barajas {
  constructor(semilla) { this.sorteo = new Sorteo(semilla); }
  /** Las de la mano siguiente. `juegan` son los asientos con fichas. Una carta es palo x 13 + rango. */
  repartir(boton, juegan) {
    const baraja = Array.from({ length: 52 }, (_, c) => c), manos = new Array(6).fill(null);
    for (let k = 51; k > 0; k--) {
      const otra = Number(this.sorteo.siguiente() % BigInt(k + 1));
      [baraja[k], baraja[otra]] = [baraja[otra], baraja[k]];
    }
    const orden = Array.from({ length: 6 }, (_, k) => (boton + 1 + k) % 6).filter((i) => juegan.includes(i)), n = orden.length;
    orden.forEach((i, k) => { manos[i] = [baraja[k], baraja[k + n]]; });
    // Antes del flop, del turn y del river se quema una carta.
    return { manos, tablero: [2 * n + 1, 2 * n + 2, 2 * n + 3, 2 * n + 5, 2 * n + 7].map((k) => baraja[k]) };
  }
}

/** El bot de la app: el que jugó lo que hay guardado, y no calcula nada, así que con él se prueba rápido. */
export const DE_LA_APP = fileURLToPath(new URL("../../models/", import.meta.url));

/** ¿Es este el bot que jugó lo que hay guardado en `datos`? Con otro bot hay que volver a grabarlo (grabar.mjs). */
export const esElGuardado = ({ huella, ausentes }) => ausentes && huella === "7543e438f6fafd001f4569408480d905bd574137f22899e867bc4bc4fe820dee";

export const leerBrotli = (nombre) => brotliDecompressSync(readFileSync(new URL(`./datos/${nombre}`, import.meta.url)));

/** Cuenta lo que se comprueba y enseña lo que falla, sin parar en el primer fallo. */
export class Cuenta {
  bien = 0;
  mal = 0;
  empezo = performance.now();
  constructor(nombre) { this.nombre = nombre; }
  ver(vale, texto) {
    if (vale) this.bien++;
    else if (++this.mal <= 10) console.log(`  MAL: ${typeof texto === "function" ? texto() : texto}`);
    return vale;
  }
  igual(sale, esperado, texto) {
    return this.ver(JSON.stringify(sale) === JSON.stringify(esperado), () => `${typeof texto === "function" ? texto() : texto}: sale ${JSON.stringify(sale)} y tenía que salir ${JSON.stringify(esperado)}`);
  }
  /** `haz` tiene que dar un error con ese código, y su texto se puede enseñar. */
  falla(codigo, haz, texto) {
    try {
      haz();
    } catch (error) {
      return this.ver(error.codigo === codigo && error.message.length > 10, () => `${texto}: tenía que dar «${codigo}» y da «${error.codigo ?? error.stack}»: ${error.message}`);
    }
    return this.ver(false, `${texto}: tenía que dar un error («${codigo}») y no lo da`);
  }
  acabar(resumen = "") {
    const segundos = ((performance.now() - this.empezo) / 1000).toFixed(1);
    console.log(`${this.mal === 0 ? "BIEN" : "MAL "}  ${this.nombre}: ${this.bien.toLocaleString("es-MX")} comprobaciones bien, ${this.mal} mal (${segundos} s). ${resumen}`);
    if (this.mal > 0) process.exitCode = 1;
  }
}
