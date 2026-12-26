// Repite partidas del motor oficial en el programa, como si cada bot fuera la persona que lo usa: se le cuenta
// lo que pasa y, cuando le toca, tiene que elegir lo mismo que eligió el bot oficial.
import { nuevaMesa } from "../nucleo.mjs";
import { Barajas, semillaDelBot } from "./comun.mjs";
import { configDe } from "./formatos.mjs";
import { LETRAS } from "./oficial-motor.mjs";

export const NOMBRES = ["Atlas", "Vega", "Nova", "Orion", "Lyra", "Sol"];
const TIPO = { f: "retirarse", x: "pasar", c: "igualar", r: "subir" };
const DICHO = { retirarse: "f", pasar: "x", igualar: "c" };
const cartas = (texto) => [...texto].map((l) => LETRAS.indexOf(l));

/** Los torneos de un archivo, ya separados: [{ semilla, personas: [asientos], manos: [...] }]. */
export function leerTorneos(texto) {
  const torneos = [];
  for (const linea of texto.split("\n")) {
    if (linea === "") continue;
    const p = linea.split("|");
    if (p[0] === "T") torneos.push({ semilla: p[1], personas: [...p[2]].map(Number), manos: [], formato: p[3] ? JSON.parse(p.slice(3).join("|")) : null });
    else {
      const jugadas = p[3].split(" ").filter(Boolean).map((j) => ({ asiento: Number(j[0]), tipo: TIPO[j[1]], a: j[1] === "r" ? Number(j.slice(2)) : undefined }));
      torneos.at(-1).manos.push({ boton: Number(p[0]), nivel: Number(p[1]), fichas: p[2].split(",").map(Number), jugadas, tablero: cartas(p[4]), suyas: p[5].split(",").map(cartas), final: p[6].split(",").map(Number), puede: p[7] ? p[7].split(" ").map((d) => d.split(",").map(Number)) : [] });
    }
  }
  return torneos;
}

/**
 * Repite un torneo desde cada asiento de `quienes` (los bots, si no se dice). Apunta en `cuenta` todo lo que
 * se compara, y en `medidas` los tiempos, las decisiones de cada clase y lo que pedía la probabilidad.
 */
export function repetir(torneo, bot, cuenta, medidas, quienes) {
  const { semilla, personas, manos, formato } = torneo, todos = [0, 1, 2, 3, 4, 5];
  quienes ??= todos.filter((i) => !personas.includes(i));
  const nueva = (yo) => nuevaMesa({
    bot, jugadores: manos[0].fichas.map((fichas, i) => ({ nombre: NOMBRES[i], fichas })), yo, premios: [390, 210], niveles: "bot", reglas: "oficial",
    semilla: semillaDelBot(semilla, yo), ...(formato ? configDe(formato) : {}),
  });
  const mesas = quienes.map((yo) => ({ yo, mesa: nueva(yo) })), barajas = new Barajas(semilla), otras = mesas[0].mesa;
  manos.forEach((mano, n) => {
    const donde = (k) => `torneo ${semilla}, mano ${n + 1}, jugada ${k + 1}`, juegan = todos.filter((i) => mano.fichas[i] > 0);
    const { manos: repartidas, tablero } = barajas.repartir(mano.boton, juegan);
    personas.forEach((i, k) => mano.fichas[i] > 0 && mano.suyas[k].length === 2 && cuenta.igual(repartidas[i], mano.suyas[k], () => `${donde(0)}: cartas del asiento ${i}`));
    cuenta.igual(tablero.slice(0, mano.tablero.length), mano.tablero, () => `${donde(0)}: tablero`);
    for (const { yo, mesa } of mesas) {
      const { boton } = mesa.empezarMano();
      if (yo === mesas[0].yo) {
        cuenta.igual(boton, mano.boton, () => `${donde(0)}: botón`);
        cuenta.igual(mesa.situacion().asientos.map((a) => a.fichas + a.enElBote), mano.fichas, () => `${donde(0)}: fichas`);
      }
      if (mano.fichas[yo] > 0) mesa.cartas({ mias: repartidas[yo] });
    }
    let dePersona = 0;
    mano.jugadas.forEach((jugada, k) => {
      const s = otras.situacion();
      if (["flop", "turn", "river"].includes(s.falta)) for (const { mesa } of mesas) mesa.cartas({ mesa: tablero.slice(s.tablero.length, { flop: 3, turn: 4, river: 5 }[s.falta]) });
      cuenta.igual(s.turno, jugada.asiento, () => `${donde(k)}: a quién le toca`);
      const suya = mesas.find((m) => m.yo === jugada.asiento);
      if (suya) {
        const c = suya.mesa.consejo(), { elegida } = c, esta = jugada.tipo === "subir" ? `r${jugada.a}` : DICHO[jugada.tipo];
        const sale = elegida.indice > 1 ? `r${elegida.exacta}` : DICHO[elegida.tipo];
        if (cuenta.igual(sale, esta, () => `${donde(k)}: elige otra cosa`)) medidas.acertadas++;
        medidas.decision(c, juegan.length);
      } else if (personas.includes(jugada.asiento)) {
        const [igualar, minimo, maximo, puede] = mano.puede[dePersona++], jugadas = otras.jugadas();
        cuenta.igual([s.igualar, s.puede.retirarse, s.puede.subir, jugadas.some((j) => j.todoDentro)], [igualar, Boolean(puede & 1), Boolean(puede & 2), Boolean(puede & 4)], () => `${donde(k)}: lo que puede hacer la persona`);
        if (puede & 2 && minimo > 0) cuenta.igual([s.minimo, s.maximo], [minimo, maximo], () => `${donde(k)}: entre cuánto y cuánto puede subir`);
        if (jugada.tipo === "subir" && !jugadas.some((j) => j.exacta === jugada.a)) medidas.raras++;
      }
      if (jugada.tipo === "subir") {
        const { apuesta, subida, bb } = otras.guardar().mano;
        if (jugada.a < (apuesta === 0 ? bb : apuesta + subida)) medidas.cortas++;
      }
      for (const { mesa } of mesas) mesa.accion(jugada.asiento, jugada);
    });
    const { falta } = otras.situacion();
    cuenta.ver(falta === "resultado" || falta === "terminar", () => `${donde(mano.jugadas.length)}: la mano tenía que haber acabado y falta «${falta}»`);
    if (falta === "resultado") {
      medidas.alFinal++;
      if (otras.situacion().botes.filter((b) => b.quienes.length > 1).length > 1) medidas.alLado++;
    }
    for (const { yo, mesa } of mesas) {
      if (falta === "resultado") mesa.cartas({ mesa: tablero.slice(mesa.situacion().tablero.length) });
      const vivos = mesa.situacion().asientos.filter((a) => ["juega", "todo dentro"].includes(a.estado)).map((a) => a.asiento);
      const fin = mesa.terminarMano(falta === "resultado" ? { manos: Object.fromEntries(vivos.map((i) => [i, repartidas[i]])) } : {});
      if (yo === mesas[0].yo) {
        cuenta.igual(fin.fichas, mano.final, () => `${donde(mano.jugadas.length)}: fichas al acabar`);
        cuenta.igual(fin.diferencia, 0, () => `${donde(mano.jugadas.length)}: no sobran ni faltan fichas`);
      }
    }
    medidas.manos++;
  });
}

/** Junta las cifras de una repetición: tiempos, clases de decisión y cuántas veces sale cada jugada. */
export class Medidas {
  decisiones = 0;
  acertadas = 0;
  ausentes = 0;
  manos = 0;
  alFinal = 0; // manos que llegan a enseñar las cartas
  alLado = 0; // de esas, con más de un bote en juego
  raras = 0; // apuestas de las personas que no son de los tamaños del bot
  cortas = 0; // todo dentro por menos de una subida entera
  menos = 1; // la probabilidad más pequeña de una jugada que salió
  calles = {};
  cuantos = {};
  tiempos = { preflop: [], flop: [], turn: [], river: [] };
  espera = new Array(10).fill(0);
  varianza = new Array(10).fill(0);
  salen = new Array(10).fill(0);
  decision(c, juegan) {
    this.decisiones++;
    this.calles[c.calle] = (this.calles[c.calle] ?? 0) + 1;
    this.cuantos[juegan] = (this.cuantos[juegan] ?? 0) + 1;
    this.tiempos[c.calle].push(c.milisegundos);
    if (c.porque === "ausentes") {
      this.ausentes++;
      return;
    }
    this.salen[c.elegida.indice]++;
    this.menos = Math.min(this.menos, c.elegida.probabilidad);
    for (const { indice, probabilidad: p } of c.jugadas) {
      this.espera[indice] += p;
      this.varianza[indice] += p * (1 - p);
    }
  }
  /** Cuánto se aparta lo que salió de lo que decían las probabilidades, en errores normales. */
  calibracion() { return this.salen.map((n, k) => (this.varianza[k] > 0 ? (n - this.espera[k]) / Math.sqrt(this.varianza[k]) : 0)); }
  tiempo(calle, parte) {
    const orden = [...this.tiempos[calle]].sort((a, b) => a - b);
    return orden.length ? orden[Math.min(orden.length - 1, Math.floor(parte * orden.length))] : 0;
  }
  resumen() {
    const mil = (n) => n.toLocaleString("es-MX"), lista = (o) => Object.entries(o).map(([k, n]) => `${k} ${mil(n)}`).join(", ");
    return [
      `  Decisiones: ${mil(this.decisiones)}; iguales a las del bot oficial: ${mil(this.acertadas)}. Con la regla de los ausentes: ${mil(this.ausentes)}.`,
      `  Por ronda: ${lista(this.calles)}. Según cuántos quedaban: ${lista(this.cuantos)}.`,
      `  Manos: ${mil(this.manos)}; hasta enseñar las cartas, ${mil(this.alFinal)}, y de esas con botes al lado, ${mil(this.alLado)}. Apuestas de tamaños raros: ${mil(this.raras)}. Todo dentro por menos de una subida entera: ${mil(this.cortas)}.`,
      `  Tiempo de cada consejo (la mitad tarda menos de / el peor): ${Object.keys(this.tiempos).map((c) => `${c} ${this.tiempo(c, 0.5).toFixed(1)} / ${this.tiempo(c, 1).toFixed(0)} ms`).join(", ")}.`,
      `  Lo que salió frente a lo que decían las probabilidades (en errores normales): ${this.calibracion().map((z) => z.toFixed(1)).join(" ")}. La jugada más rara que salió tenía ${(100 * this.menos).toFixed(2)} %.`,
    ].join("\n");
  }
}
