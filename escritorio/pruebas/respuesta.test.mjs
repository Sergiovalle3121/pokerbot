// Cómo se dice un consejo, y cuándo sale cada aviso: las tablas de las secciones 7 y 8 del diseño.
import assert from "node:assert/strict";
import { test } from "node:test";
import { repartirBotes } from "../cuentas.mjs";
import { decirJugada, lineasDelConsejo, veces } from "../respuesta.mjs";
import { junta } from "../texto.mjs";
import { Sesion } from "./aparato.mjs";

test("cada jugada, con las fichas que hay que empujar", () => {
  const dice = (tipo, cantidad, pone, todoDentro = false) => decirJugada({ tipo, cantidad, pone, todoDentro });
  assert.equal(dice("retirarse", 0, 0), "RETÍRATE");
  assert.equal(dice("pasar", 0, 0), "PASA (gratis)");
  assert.equal(dice("igualar", 60, 50), "IGUALA: pon 50");
  assert.equal(dice("igualar", 1500, 1490, true), "IGUALA CON TODO: pon 1,490");
  assert.equal(dice("apostar", 140, 140), "APUESTA 140");
  assert.equal(dice("subir", 170, 170), "SUBE A 170");
  assert.equal(dice("subir", 100, 75), "SUBE A 100 (pon 75 más)");
  assert.equal(dice("todo", 950, 950, true), "TODO: pon 950");
});

test("cuántas veces hace eso con esa mano", () => {
  const dice = (mia, otra, cual = "igualar") => lineasDelConsejo({
    elegida: { tipo: "subir", cantidad: 60, pone: 60 }, porque: "red", jugadas: [{ tipo: "subir", cantidad: 60, probabilidad: mia }, { tipo: cual, cantidad: 0, probabilidad: otra }].sort((a, b) => b.probabilidad - a.probabilidad),
  }, { apuesta: 20, igualar: 20 })[1].trim();
  assert.equal(dice(0.997, 0.003), "Con esta mano, siempre.");
  assert.equal(dice(0.97, 0.03), "Casi siempre: 97 de cada 100 veces. Las demás, igualo.");
  assert.equal(dice(0.94, 0.06), "Lo normal: 9 de cada 10 veces. Las demás, igualo.");
  assert.equal(dice(0.7, 0.3, "retirarse"), "Lo normal: 7 de cada 10 veces. Las demás, me retiro.");
  assert.equal(dice(0.54, 0.46), "Es lo que más hago, por poco: 5 de cada 10 veces. Las demás, igualo.");
  assert.equal(dice(0.3, 0.7), "Esta vez toca lo menos habitual, a propósito, para que no te lean: 3 de cada 10 veces. Las demás, igualo.");
  assert.equal(dice(0.02, 0.98), "Esta vez toca lo menos habitual, a propósito, para que no te lean: 2 de cada 100 veces. Las demás, igualo.");
  // Subir a 60 y subir a 90 son lo mismo: subir.
  assert.equal(dice(0.6, 0.4, "subir"), "Con esta mano, siempre.");
  assert.deepEqual([1, 0.95, 0.949, 0.05, 0.049, 0.006].map(veces), ["siempre", "95 de cada 100 veces", "9 de cada 10 veces", "1 de cada 10 veces", "5 de cada 100 veces", "1 de cada 100 veces"]);
});

test("los avisos salen cuando toca y no antes", () => {
  /** El aviso de una mano suelta en la que no ha entrado nadie. */
  const aviso = (pregunta) => { const t = new Sesion(); t.escribe(pregunta); return t.escribe("ac kc .").find((l) => /^ *(?:Ojo|CUIDADO)/.test(l))?.trim(); };
  assert.equal(aviso("pregunta 6 2000 10/20 3"), undefined);
  assert.equal(aviso("pregunta 6 2020 10/20 3"), "Ojo: 101 ciegas es más de lo que practiqué. A gente normal le gano; un experto me ganaría.");
  assert.equal(aviso("pregunta 6 4000 10/20 3"), "Ojo: 200 ciegas es más de lo que practiqué. A gente normal le gano; un experto me ganaría.");
  assert.equal(aviso("pregunta 6 4020 10/20 3"), "CUIDADO: 201 ciegas. Nunca practiqué con más de 200: tómalo como una idea.");
  assert.equal(aviso("pregunta 2 500 10/20 0"), undefined);
  assert.equal(aviso("pregunta 2 520 10/20 0"), "Ojo: entre dos es donde más flojo juego. A gente normal le gano; un experto me ganaría.");
  // Cuenta el que menos tiene de los dos: con 60,000 contra 1,000 se juegan 1,000.
  assert.equal(aviso("pregunta 3 60000 1000 1000 10/20 0"), undefined);
});

test("la segunda vez, el aviso es solo una etiqueta", () => {
  const t = Sesion.mesa(["ana", "", "", "", "", ""]), avisos = () => t.pantalla.filter((l) => /entre dos/.test(l));
  t.escribe("ac kc", "", "v", "jp 7d 2t", "p");
  assert.equal(avisos().filter((l) => l.includes("Ojo: entre dos es donde más flojo juego")).length, 1);
  assert.ok(avisos().slice(1).every((l) => l.includes("(ojo: entre dos)")) && avisos().length > 1, avisos().join("\n"));
});

test("«porque» enseña de dónde sale", () => {
  const t = Sesion.mesa();
  assert.match(t.escribe("porque")[0], /Todavía no te he dado ningún consejo/);
  t.escribe("ac jc be60 .");
  const dice = t.escribe("porque");
  assert.match(dice[0], /^Contra una mano cualquiera, la tuya gana \d+ de cada 100 veces\.$/);
  assert.match(dice[1], /^Pones 50 para ganar 90: te sale a cuenta si ganas 36 de cada 100( \(por los premios, \d+\))?\.$/);
  assert.match(dice[2], /^De cada 100 veces: igualo, 100\.$/);
});

test("los botes se reparten sin que sobre ni falte una ficha", () => {
  const uno = { botes: [{ cantidad: 91, quienes: ["Ana", "Beto"] }], conTodo: [], supuesto: "Beto" };
  assert.deepEqual(repartirBotes(uno, ["Ana", "Beto"]), { Ana: 46, Beto: 45 });
  // Caro solo puede ganar el principal; el lateral se queda con quien se suponía.
  const dos = { botes: [{ cantidad: 900, quienes: ["Ana", "Caro", "Dani"] }, { cantidad: 400, quienes: ["Ana", "Dani"] }], conTodo: ["Caro"], supuesto: "Dani" };
  assert.deepEqual(repartirBotes(dos, ["Caro"]), { Caro: 900, Dani: 400 });
  assert.deepEqual(repartirBotes(dos, ["Caro", "Ana"]), { Caro: 450, Ana: 850 });
});

test("las listas, en español", () => {
  assert.deepEqual([[], ["Ana"], ["Ana", "Beto"], ["Ana", "Beto", "Iván"], ["Ana", "Hilda"], ["Ana", "Hielo"], ["tú", "Ana"]].map(junta), ["", "Ana", "Ana y Beto", "Ana, Beto e Iván", "Ana e Hilda", "Ana y Hielo", "tú y Ana"]);
});
