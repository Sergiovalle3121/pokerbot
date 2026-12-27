// El modo para otros programas: una línea de JSON entra y otra sale.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { Disco } from "../disco.mjs";
import { Json } from "../json.mjs";
import { nuevaMesa } from "../nucleo.mjs";
import { alAzar } from "./azar.mjs";
import { DE_LA_APP } from "./comun.mjs";
import { PROGRAMA, bot, carpetaNueva } from "./aparato.mjs";

const con = (json) => (peticion) => JSON.parse(json.responder(typeof peticion === "string" ? peticion : JSON.stringify(peticion)));
const nuevo = () => con(new Json({ bot }));
const NUEVA = { haz: "nueva", jugadores: [{ nombre: "Luis", fichas: 1500 }, { nombre: "Ana", fichas: 2000 }, { nombre: "Beto", fichas: 1200 }], yo: "Luis", boton: "Beto", ciegas: [10, 20], suben: { minutos: 15 } };
const CONSEJO = { jugada: { tipo: "igualar", a: 60, pone: 50, frecuencia: 1 }, otras: [], porque: "red", bote: 90, igualar: 50, ganaria: 0.6549, avisos: [] };
const DECIDIR = {
  haz: "decidir", jugadores: [["yo", 1500], ["Ana", 2000], ["Beto", 1200], ["Caro", 1500], ["Dani", 1800]].map(([nombre, fichas]) => ({ nombre, fichas })), yo: "yo", boton: "Dani", ciegas: [10, 20], ficha: 10, cartas: ["Ah", "Jh"],
  pasos: [{ quien: "Beto", tipo: "subir", a: 60 }, { pasanHasta: "yo" }, { quien: "yo", tipo: "igualar" }, { quien: "Ana", tipo: "igualar" }, { cartas: ["Js", "7d", "2c"] }],
};

test("los ejemplos del diseño salen iguales", () => {
  const pide = nuevo();
  assert.deepEqual(pide({ id: 1, haz: "hola" }), { id: 1, bien: true, version: 1, bot: bot.nombre, jugadores: [2, 6], haz: ["hola", "decidir", "nueva", "linea", "situacion", "seguir"] });
  assert.deepEqual(pide({ id: 6, ...NUEVA }), { id: 6, bien: true, dice: ["Mano 1 · ciegas 10/20 · reparte Beto · chica tú, grande Ana"], nombresCortos: { Ana: "an", Beto: "be" }, espera: "Tus cartas" });
  assert.deepEqual(pide({ id: 7, haz: "linea", texto: "ac jc be60 ." }), {
    id: 7, bien: true, dice: ["Tus cartas: A♥ as de corazones · J♥ jota de corazones", "Beto sube a 60", ">> IGUALA: pon 50", "   Con esta mano, siempre."], espera: "Tú (Enter = hecho)", consejo: CONSEJO,
  });
  assert.deepEqual(pide({ id: 8, haz: "linea", texto: "xx" }), { id: 8, bien: false, error: { codigo: "linea", texto: "No entiendo «xx»." }, espera: "Tú (Enter = hecho)", consejo: CONSEJO });
  assert.deepEqual(pide({ id: 9, haz: "linea", texto: "" }).dice, ["Tú igualas 60"]);

  // Aquí el dado puede sacar una u otra: 140 o 90.
  const { consejo } = pide({ id: 2, ...DECIDIR }), jugadas = [consejo.jugada, ...consejo.otras].sort((a, b) => b.a - a.a);
  assert.deepEqual(jugadas, [{ tipo: "apostar", a: 140, pone: 140, frecuencia: 0.5168 }, { tipo: "apostar", a: 90, pone: 90, frecuencia: 0.4809 }]);
  assert.deepEqual({ ...consejo, jugada: 0, otras: 0 }, { jugada: 0, otras: 0, porque: "red", bote: 180, igualar: 0, ganaria: 0.851, avisos: [] });
  assert.deepEqual(pide({ id: 3, haz: "decidir", jugadores: DECIDIR.jugadores.slice(0, 2), yo: "yo", boton: "Ana", ciegas: [10, 20], cartas: ["Ah", "Jh"], pasos: [{ quien: "Ana", tipo: "subir", a: 30 }] }).error.codigo, "minimo");
});

test("con la misma semilla, siempre la misma jugada", () => {
  const pide = nuevo(), jugada = (semilla) => pide({ ...DECIDIR, semilla }).consejo.jugada.a;
  for (const semilla of [1, 2, 3, 4, 5, 6]) assert.equal(jugada(semilla), jugada(semilla));
  assert.equal(new Set([1, 2, 3, 4, 5, 6, 7, 8].map(jugada)).size, 2);
});

test("si no me toca, dice qué falta", () => {
  const pide = nuevo(), falta = (pasos, mas = {}) => pide({ ...DECIDIR, pasos, ...mas }).error;
  assert.deepEqual(falta([]), { codigo: "no_me_toca", texto: "Antes de mí falta lo que hizo Beto.", datos: { falta: "accion", quien: "Beto" } });
  assert.deepEqual(falta(DECIDIR.pasos.slice(0, 4)), { codigo: "no_me_toca", texto: "Faltan las cartas de la mesa: flop.", datos: { falta: "flop" } });
  assert.deepEqual(falta([{ pasanHasta: "yo" }, { tipo: "retirarse" }]), { codigo: "no_me_toca", texto: "En esta mano ya no tengo nada que decidir.", datos: { falta: "terminar" } });
  assert.deepEqual(falta([{ pasanHasta: "yo" }], { cartas: null }), { codigo: "no_me_toca", texto: "Faltan mis dos cartas.", datos: { falta: "mis cartas" } });
});

test("lo que está mal pedido se explica y no cambia nada", () => {
  const pide = nuevo(), codigo = (peticion) => { const r = pide(peticion); assert.equal(r.bien, false, JSON.stringify(peticion)); return r.error.codigo; };
  assert.equal(codigo("esto no es json"), "json");
  for (const linea of ["5", "null", "[]", '"hola"']) assert.equal(codigo(linea), "json", linea);
  assert.deepEqual(pide({ id: { a: 1 }, haz: "volar" }), { id: { a: 1 }, bien: false, error: { codigo: "haz", texto: "No sé hacer «volar»." } });
  for (const haz of ["responder", "constructor", "__proto__", undefined]) assert.equal(codigo({ haz }), "haz");
  for (const haz of ["linea", "situacion"]) assert.equal(codigo({ haz, texto: "ac jc" }), "sin_partida");
  assert.equal(codigo({ ...NUEVA, jugadores: undefined }), "jugadores");
  assert.equal(codigo({ ...NUEVA, yo: "Pepe" }), "asiento");
  assert.equal(codigo({ ...NUEVA, boton: undefined }), "boton");
  assert.equal(codigo({ ...NUEVA, boton: "Pepe" }), "boton");
  assert.equal(codigo({ ...NUEVA, suben: 15 }), "suben");
  assert.equal(codigo({ ...NUEVA, semilla: 1.5 }), "semilla");
  assert.equal(codigo({ ...NUEVA, jugadores: [{ nombre: "Luis", fichas: 1500 }, { nombre: "Rey", fichas: 5 }], boton: "Luis" }), "nombre");
  assert.equal(codigo({ ...NUEVA, jugadores: [{ nombre: "Luis", fichas: 1500 }, { nombre: "Ana" }], boton: "Ana" }), "cantidad");
  assert.equal(codigo({ ...NUEVA, jugadores: Array.from({ length: 7 }, (_, i) => ({ nombre: `Pepe${"abcdefg"[i]}`, fichas: 5 })), yo: "Pepea", boton: "Pepea" }), "jugadores");
  assert.equal(codigo({ ...DECIDIR, cartas: "AhJh" }), "cartas");
  assert.equal(codigo({ ...DECIDIR, pasos: 5 }), "pasos");

  assert.equal(pide(NUEVA).bien, true);
  const antes = pide({ haz: "situacion" });
  assert.equal(codigo({ haz: "linea" }), "linea"); // sin «texto» no es un Enter
  assert.equal(codigo({ haz: "linea", texto: 5 }), "linea");
  for (const texto of ["nueva", "fin", "xx", "\u0007"]) assert.equal(codigo({ haz: "linea", texto }), "linea", texto);
  codigo({ ...NUEVA, boton: "Pepe" });
  assert.deepEqual(pide({ haz: "situacion" }), antes);
});

test("lo que aconseja se puede devolver tal cual, en manos enteras", () => {
  const pide = nuevo(), azar = alAzar(5), NOMBRES = ["yo", "Ana", "Beto", "Caro", "Dani", "Eva"], MAZO = [..."23456789TJQKA"].flatMap((v) => [..."cdhs"].map((p) => v + p));
  let jugadas = 0;
  for (let mano = 0; mano < 60; mano++) {
    const n = azar.entre(2, 6), mazo = azar.barajar(MAZO), premios = azar.r() < 0.3 ? null : [65, 35];
    const lo = { jugadores: NOMBRES.slice(0, n).map((nombre) => ({ nombre, fichas: azar.entre(5, 200) * 10 })), yo: "yo", boton: NOMBRES[azar.entre(0, n - 1)], ciegas: [10, 20], premios };
    const mesa = nuevaMesa({ bot, ...lo }), cartas = mazo.splice(0, 2), pasos = [];
    mesa.empezarMano({ cartas });
    for (;;) {
      const { falta, meToca, maximo, minimo, igualar, turno, asientos } = mesa.situacion();
      if (falta === "terminar" || falta === "resultado") break;
      let paso;
      if (falta !== "accion") {
        paso = { cartas: mazo.splice(0, falta === "flop" ? 3 : 1) };
        mesa.cartas({ mesa: paso.cartas });
      } else {
        if (meToca) {
          const r = pide({ haz: "decidir", ...lo, cartas, pasos });
          assert.equal(r.bien, true, JSON.stringify(r));
          paso = r.consejo.jugada;
          jugadas++;
        } else {
          const que = azar.r();
          paso = { quien: asientos[turno].nombre, ...(que < 0.25 ? { tipo: igualar > 0 ? "retirarse" : "pasar" } : que < 0.8 || maximo < minimo ? { tipo: igualar > 0 ? "igualar" : "pasar" } : { tipo: "todo" }) };
        }
        const { quien = null, ...jugada } = paso;
        mesa.accion(quien, jugada);
      }
      pasos.push(paso);
    }
  }
  assert.ok(jugadas > 80, String(jugadas));
});

test("guardar, y seguir en otro momento", () => {
  const carpeta = carpetaNueva(), hora = () => Date.parse("2026-12-25T18:45:06"), json = () => con(new Json({ bot, disco: new Disco({ carpetas: [carpeta], ahora: hora }), ahora: hora }));
  assert.equal(json()({ haz: "seguir" }).error.codigo, "sin_partida");
  const uno = json();
  uno({ ...NUEVA, guardar: true });
  uno({ haz: "linea", texto: "ac jc be60 ." });
  uno({ haz: "linea", texto: "" });
  const dos = json(), sigue = dos({ haz: "seguir" });
  assert.deepEqual(sigue.dice, ["Mano 1 · ciegas 10/20 · reparte Beto · chica tú, grande Ana", "Tus cartas: A♥ as de corazones · J♥ jota de corazones"]);
  assert.deepEqual([sigue.espera, sigue.nombresCortos], ["Ana", { Ana: "an", Beto: "be" }]);
  assert.deepEqual(dos({ haz: "situacion" }), uno({ haz: "situacion" }));
  assert.deepEqual(dos({ haz: "linea", texto: "u" }).consejo, CONSEJO);
  // Sin «guardar» no se escribe nada.
  const antes = readdirSync(join(carpeta, "partidas"));
  json()(NUEVA);
  assert.deepEqual(readdirSync(join(carpeta, "partidas")), antes);
});

test("el programa de verdad: una respuesta por línea y nada más", () => {
  const datos = join(carpetaNueva(), "no hace falta"), entra = [{ id: 1, haz: "hola" }, "", "basura", { id: 2, ...DECIDIR, semilla: 4 }, { id: 3, ...NUEVA }, { id: 4, haz: "linea", texto: "ac jc be60 ." }].map((p) => (typeof p === "string" ? p : JSON.stringify(p)));
  const { stdout, stderr, status } = spawnSync(process.execPath, [join(PROGRAMA, "motor.mjs"), "--json"], { input: `\ufeff${entra.join("\r\n")}\r\n`, encoding: "utf8", env: { ...process.env, BOT_DE_POKER_BOT: DE_LA_APP, BOT_DE_POKER_DATOS: datos } });
  assert.equal(stderr, "");
  assert.equal(status, 0);
  const sale = stdout.trimEnd().split("\n").map((l) => JSON.parse(l));
  assert.deepEqual(sale.map((r) => [r.id, r.bien]), [[1, true], [null, false], [2, true], [3, true], [4, true]]);
  assert.deepEqual(sale.at(-1).consejo, CONSEJO);
  assert.equal(existsSync(datos), false); // sin guardar, ni la carpeta
});
