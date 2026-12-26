import assert from "node:assert/strict";
import { readdirSync, readFileSync, writeFileSync, appendFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { Ventanita, bot, carpetaNueva, de } from "./comun.mjs";

test("una mano entera, de empezar a la mano siguiente", () => {
  const t = Ventanita.mesa();
  assert.equal(t.v.pantalla, "jugar");
  assert.deepEqual([t.p.titulo, t.p.cuantas], ["¿Qué cartas tienes?", 2]);
  assert.deepEqual(t.v.mesa.asientos.map((a) => a.nombre), ["Tú", ...[1, 2, 3, 4, 5].map((k) => `Jugador ${k}`)]);
  t.haz("cartas", { mias: ["Ah", "Qh"] });
  assert.equal(t.p.titulo, "¿Qué hizo Jugador 3?");
  assert.deepEqual(t.p.botones.map((b) => b.texto), ["Se retira", "Iguala 20"]);
  assert.deepEqual(t.p.subir.cantidades, [40, 50, 60, 80]);
  assert.equal(t.p.todos.texto, "Se retiran todos hasta mí");
  t.juega("subir", 60);
  t.haz("todos");
  assert.equal(t.p.tipo, "consejo");
  assert.ok(t.p.titular && t.p.pon && t.p.veces && t.p.porque.length >= 2);
  assert.deepEqual(t.v.mesa.asientos.filter((a) => a.brilla).map((a) => a.nombre), ["Tú"]);
  t.juega("igualar"); // hice otra cosa, o lo mismo
  t.haz("todos");
  assert.equal(t.p.titulo, "¿Qué tres cartas salieron?");
  assert.deepEqual(t.p.usadas, ["Ah", "Qh"]);
  t.haz("cartas", { mesa: ["Js", "7d", "2c"] });
  assert.deepEqual(t.p.botones.map((b) => b.texto), ["Pasa"]);
  t.juega("pasar"); t.juega("pasar");
  t.haz("cartas", { mesa: ["9h"] }); t.juega("subir", 100); t.juega("igualar");
  t.haz("cartas", { mesa: ["3c"] }); t.juega("pasar"); t.juega("pasar");
  assert.deepEqual([t.p.titulo, t.p.opciones.map((o) => o.nombre)], ["¿Quién ganó?", ["Tú", "Jugador 3"]]);
  assert.match(t.no("gana", { quienes: [1] }), /no estaba/);
  t.haz("gana", { quienes: [0] });
  assert.deepEqual(t.fichas(), { 0: 1690, 1: 1490, 2: 1480, 3: 1340, 4: 1500, 5: 1500 });
  assert.equal(t.v.mesa.numero, 2);
  assert.equal(t.v.mesa.asientos.find((a) => a.reparte).nombre, "Jugador 1");
  assert.deepEqual(t.v.mesa.asientos.filter((a) => a.delante > 0).map((a) => [a.nombre, a.delante]), [["Jugador 2", 10], ["Jugador 3", 20]]);
  assert.ok(t.v.nota.includes("Tú 1,690 (+190)"), t.v.nota.join("|"));
});

test("se reparten el bote, y me retiro: se cierra al decir quién ganó", () => {
  const t = Ventanita.mesa(2);
  t.haz("cartas", { mias: ["7h", "2c"] }); t.juega("retirarse");
  assert.equal(t.p.tipo, "ganador");
  assert.deepEqual(t.p.opciones.map((o) => o.nombre), ["Jugador 1", "Jugador 2"]);
  t.haz("seguirApuntando");
  assert.equal(t.p.titulo, "¿Qué hizo Jugador 1?");
  t.juega("igualar"); t.juega("pasar"); // sin cartas de la mesa: ya no me hacen falta
  assert.equal(t.p.tipo, "accion");
  t.haz("todos"); t.haz("todos"); t.haz("todos");
  assert.equal(t.p.titulo, "¿Quién ganó?");
  t.haz("gana", { quienes: [1, 2] });
  assert.deepEqual(t.fichas(), { 0: 1500, 1: 1500, 2: 1500 });

  t.haz("cartas", { mias: ["7h", "2c"] });
  while (t.p.tipo === "accion") t.haz("todos");
  if (t.v.mesa.numero === 2) {
    t.juega("retirarse");
    t.haz("gana", { quienes: [1] });
  }
  assert.equal(t.v.mesa.numero, 3);
  assert.equal(t.suma(), 4500);
});

test("dos jugadores: el que reparte pone la chica y habla primero", () => {
  const t = Ventanita.mesa(1);
  assert.deepEqual(t.v.mesa.asientos.map((a) => [a.nombre, a.delante, a.reparte]), [["Tú", 10, true], ["Jugador 1", 20, false]]);
  t.haz("cartas", { mias: ["Ah", "Ad"] });
  assert.equal(t.p.tipo, "consejo");
  assert.ok(t.p.avisos.some((a) => /entre dos/i.test(a) && !/^(Ojo|CUIDADO)/.test(a)), t.p.avisos.join());
  t.juega("subir", 60); t.juega("igualar");
  t.haz("cartas", { mesa: ["Js", "7d", "2c"] });
  assert.equal(t.p.titulo, "¿Qué hizo Jugador 1?");
  t.juega("todo"); t.juega("igualar");
  t.haz("gana", { quienes: [0] });
  assert.deepEqual([t.p.tipo, t.p.titulo], ["fin", "¡Ganaste tú!"]);
  assert.equal(t.haz("otra").pantalla, "empezar");
});

test("botes laterales: se pregunta primero por el de todos", () => {
  const t = Ventanita.mesa(3, { fichas: [1500, 200, 800, 1500] });
  t.haz("cartas", { mias: ["Ah", "Ad"] });
  t.juega("subir", 60); // Jugador 3
  t.juega("todo"); // yo, 1500
  t.juega("igualar"); // Jugador 1, con todo: 200
  assert.equal(t.de(1).dice, "Con todo");
  t.juega("igualar"); // Jugador 2, con todo: 800
  t.juega("igualar"); // Jugador 3
  assert.deepEqual([t.p.titulo, t.p.opciones.length], ["¿Quién ganó el bote principal, de 800?", 4]);
  t.haz("gana", { quienes: [1] });
  assert.deepEqual([t.p.titulo, t.p.opciones.map((o) => o.nombre)], ["¿Y quién ganó el otro bote, de 1,800?", ["Tú", "Jugador 2", "Jugador 3"]]);
  t.haz("gana", { quienes: [2] });
  assert.match(t.p.titulo, /de 1,400\?$/);
  t.haz("gana", { quienes: [0, 3] });
  assert.deepEqual(t.fichas(), { 0: 700, 1: 800, 2: 1800, 3: 700 });
  // Quien gana el de todos y está en los demás se los lleva de una vez.
  for (let k = 0; k < 3; k++) t.haz("deshacer");
  t.haz("gana", { quienes: [0] });
  assert.deepEqual(t.fichas(), { 0: 4000, 1: 0, 2: 0, 3: 0 });
});

test("cantidades raras: más de lo que tenía, menos, con todo por otra cantidad y no lo vi", () => {
  const t = Ventanita.mesa(3);
  t.haz("cartas", { mias: ["Ah", "Kd"] });
  assert.match(t.no("jugada", { tipo: "subir", a: 5 }), /igualar 20/);
  assert.match(t.no("jugada", { tipo: "pasar" }), /No se puede pasar/);
  for (const a of [0, -5, 1.5, "60", null, 1e12]) t.no("jugada", { tipo: "subir", a });
  t.juega("subir", 1800);
  assert.deepEqual([t.p.tipo, t.p.titulo], ["tenia", "¿Jugador 3 fue con todo?"]);
  t.haz("tenia", { quedan: 700 });
  assert.equal(t.de(3).fichas, 700);
  assert.equal(t.p.tipo, "consejo");
  t.haz("deshacer"); t.haz("tenia"); assert.equal(t.de(3).dice, "Con todo");
  t.haz("deshacer"); t.haz("deshacer");
  assert.equal(t.p.titulo, "¿Qué hizo Jugador 3?");
  t.haz("jugada", { tipo: "todo", a: 430 });
  assert.deepEqual([t.de(3).fichas, t.de(3).delante], [0, 430]);
  t.haz("deshacer"); t.haz("noVi");
  assert.equal(t.de(3).aOjo, true);
  assert.ok(t.de(3).delante > 20);
  assert.match(t.no("jugada", { tipo: "subir", a: 9000 }), /toca tu sitio/);
});

test("deshacer llega hasta el principio, y vuelve a dar el mismo consejo", () => {
  const t = Ventanita.mesa(5), quita = (v) => JSON.stringify({ ...v, n: 0, nota: 0 }), fotos = [quita(t.v)];
  const pasos = [["cartas", { mias: ["Th", "Tc"] }], ["jugada", { tipo: "subir", a: 50 }], ["todos"], ["hecho"]];
  for (const [haz, lo] of pasos) { t.haz(haz, lo); fotos.push(quita(t.v)); }
  for (let k = pasos.length; k > 0; k--) { assert.equal(quita(t.v), fotos[k]); t.haz("deshacer"); }
  assert.equal(quita(t.v), fotos[0]);
  assert.equal(t.v.deshacer, null);
  t.no("deshacer");
});

test("cerrar y volver a abrir: se ofrece, sigue igual y se puede deshacer", async () => {
  const carpeta = carpetaNueva(), t = Ventanita.mesa(4, { como: { carpeta } }), quita = (v) => JSON.stringify({ ...v, n: 0, nota: 0 });
  t.haz("nombre", { asiento: 2, nombre: "Úrsula" });
  t.haz("cartas", { mias: ["Th", "Tc"] }); t.juega("subir", 60); t.haz("todos");
  const otra = new Ventanita({ carpeta });
  assert.equal(otra.v.pantalla, "oferta");
  assert.match(otra.v.oferta.gente, /Úrsula/);
  assert.equal(quita(otra.haz("seguir")), quita(t.v));
  otra.haz("deshacer");
  assert.equal(otra.p.titulo, "¿Qué hizo Jugador 4?");
  // La ventana de texto abre el mismo archivo.
  const { Partida } = await de("partida.mjs"), { Disco } = await de("disco.mjs"), hay = Partida.ultima({ bot, disco: new Disco({ carpetas: [carpeta] }), ahora: Date.now });
  assert.equal(hay.partida.ventana.indicador(), "Jugador 4> ");
  // Una línea cortada a medias, como si se fuera la luz, no estropea nada.
  const [archivo] = readdirSync(join(carpeta, "partidas"));
  appendFileSync(join(carpeta, "partidas", archivo), '{"n":99,"est');
  const mas = new Ventanita({ carpeta });
  mas.haz("seguir"); mas.haz("todos");
  assert.equal(new Ventanita({ carpeta }).haz("seguir").pregunta.tipo, "consejo");
  // Se puede dejar a un lado y volver.
  mas.haz("otra"); assert.equal(mas.v.hayOtra, true);
  mas.haz("volver"); assert.equal(mas.v.pantalla, "oferta"); mas.haz("seguir"); assert.equal(mas.p.tipo, "consejo");
  // Otra versión del programa: se dice, y se puede empezar.
  const roto = readFileSync(join(carpeta, "partidas", archivo), "utf8").replaceAll('"version":1', '"version":99');
  writeFileSync(join(carpeta, "partidas", archivo), roto);
  const vieja = new Ventanita({ carpeta });
  assert.equal(vieja.v.pantalla, "empezar"); assert.match(vieja.v.aviso, /otra versión/);
});

test("la gente: nombres, fichas, recompra, quién reparte, se levanta, se va y llega", () => {
  const t = Ventanita.mesa(3);
  for (const nombre of ["", "  ", "123", "yo", "Tú", "jugador 2"]) t.no("nombre", { asiento: 1, nombre });
  t.haz("nombre", { asiento: 1, nombre: "  Rey <b>&  " }); // en la ventana de texto no valdría
  assert.equal(t.de(1).nombre, "Rey B &");
  t.haz("nombre", { asiento: 1, nombre: "U2" });
  t.haz("fichas", { asiento: 1, fichas: 1800 }); // ya puso la ciega chica: le quedan 1800
  assert.equal(t.de(1).fichas, 1800);
  t.haz("recompra", { asiento: 1, fichas: 500 });
  assert.equal(t.de(1).fichas, 2300);
  t.haz("reparte", { asiento: 2 });
  assert.equal(t.v.mesa.asientos.find((a) => a.reparte).nombre, "Jugador 2");
  t.haz("levanta", { asiento: 1 });
  assert.equal(t.de(1).dice, "No está");
  t.haz("cartas", { mias: ["Ah", "Kd"] }); // U2 habla primero y no está: pasa solo
  assert.equal(t.de(1).estado, "retirado");
  assert.match(t.no("adios", { asiento: 1 }), /cuando acabe/); assert.match(t.no("llega", { nombre: "Eva", fichas: 1500, detras: 0 }), /cuando acabe/);
  while (t.p.tipo !== "cartas" || t.v.mesa.numero === 1) { if (t.p.tipo === "consejo") t.juega(t.p.otra.botones[0].tipo); else if (t.p.tipo === "ganador") t.haz("gana", { quienes: [t.p.opciones[0].asiento] }); else t.haz("todos"); }
  t.haz("vuelve", { asiento: 1 });
  t.haz("adios", { asiento: 2 });
  assert.deepEqual(t.v.mesa.asientos.map((a) => a.nombre), ["Tú", "U2", "Jugador 3"]);
  t.haz("llega", { nombre: "José Luis", fichas: 900, detras: 0 });
  assert.deepEqual(t.v.mesa.asientos.map((a) => a.nombre), ["Tú", "José Luis", "U2", "Jugador 3"]);
  t.no("llega", { nombre: "jose luis", fichas: 900, detras: 0 });
  t.haz("llega", { nombre: "Eva", fichas: 900, detras: 0 }); t.haz("llega", { nombre: "Leo", fichas: 900, detras: 0 });
  assert.equal(t.v.mesa.caben, false); assert.match(t.no("llega", { nombre: "Ana", fichas: 900, detras: 0 }), /6/);
  t.haz("cartas", { mias: ["Ah", "Kd"] });
  assert.ok(["accion", "consejo"].includes(t.p.tipo));
});

test("ciegas, ante, premios y cuándo suben", () => {
  let hora = Date.parse("2026-12-25T18:00:00");
  const t = Ventanita.mesa(5, { ante: 5, suben: { modo: "minutos", cada: 15 }, como: { ahora: () => hora } });
  assert.deepEqual([t.v.mesa.bote, t.v.mesa.ante], [60, 5]);
  hora += 16 * 60_000;
  assert.equal(t.v.acuerdos.toca, true);
  t.haz("subenYa");
  assert.deepEqual([t.v.mesa.ciegas, t.v.acuerdos.toca, t.v.acuerdos.siguiente], [[15, 30], false, [25, 50]]);
  t.haz("ciegas", { chica: 50, grande: 100, ante: 0 });
  assert.deepEqual([t.v.mesa.ciegas, t.v.mesa.ante, t.v.mesa.bote], [[50, 100], 0, 150]);
  for (const [chica, grande] of [[30, 20], [10, 0], [null, 20]]) t.no("ciegas", { chica, grande, ante: 0 });
  t.haz("suben", { modo: "manos", cada: 10 }); assert.deepEqual(t.v.acuerdos.suben, { modo: "manos", cada: 10 });
  for (const premios of ["uno", "tres", "dos", "sin"]) { t.haz("premios", { premios }); assert.equal(t.v.acuerdos.premios, premios); }
  t.haz("cartas", { mias: ["Ah", "Kd"] }); t.haz("todos");
  assert.ok(t.p.avisos.some((a) => /torneo/.test(a)));
  t.no("nueva", { yo: { fichas: 1500 }, rivales: [], ciegas: [10, 20] }); t.no("nueva", { yo: { fichas: 0 }, rivales: [{ nombre: "Ana", fichas: 5 }], ciegas: [10, 20] }); t.no("nueva"); t.no("volar"); t.no("constructor"); t.no("cartas", { mias: ["Ah", "Ah"] }); t.no("cartas", { mias: ["Zz", "Ah"] });
});

test("un clic que llega tarde no contesta a la pregunta siguiente", () => {
  const t = Ventanita.mesa(5);
  t.haz("cartas", { mias: ["Ah", "Kd"] });
  const n = t.j.n;
  t.j.pedir({ haz: "jugada", tipo: "retirarse", n });
  const r = t.j.pedir({ haz: "jugada", tipo: "retirarse", n });
  assert.equal(r.tarde, true);
  assert.equal(t.p.titulo, "¿Qué hizo Jugador 4?");
});

test("me quedo sin fichas: se dice en qué lugar, y se puede recomprar", () => {
  const t = Ventanita.mesa(2, { premios: "sin" });
  t.haz("cartas", { mias: ["Ah", "Kd"] }); t.juega("todo"); t.juega("igualar"); t.juega("retirarse");
  t.haz("gana", { quienes: [1] });
  assert.deepEqual([t.p.tipo, t.p.recompra], ["fin", true]);
  t.haz("recompra", { asiento: 0, fichas: 1000 });
  assert.equal(t.p.titulo, "¿Qué cartas tienes?");
});

test("«ya le toca» salta a los de antes, y las cartas mal puestas se corrigen", () => {
  const t = Ventanita.mesa(5);
  t.haz("cartas", { mias: ["Ah", "Kd"] });
  assert.deepEqual([3, 4, 5, 1, 0].map((i) => t.de(i).puede.hasta), [false, true, true, false, false]);
  t.haz("hasta", { asiento: 5 });
  assert.equal(t.p.titulo, "¿Qué hizo Jugador 5?");
  t.haz("cartas", { mias: ["Qs", "Qd"] });
  assert.deepEqual(t.v.mesa.misCartas, ["Qs", "Qd"]);
  assert.equal(t.p.titulo, "¿Qué hizo Jugador 5?");
  t.juega("subir", 60); t.juega("igualar"); t.haz("todos");
  t.haz("cartas", { mesa: ["Js", "7d", "2c"] });
  t.no("cartas", { tablero: ["Js", "Qd", "2c"] }); t.no("cartas", { tablero: ["Js", "2c"] }); t.no("cartas", { mesa: ["Js"] });
  t.haz("cartas", { tablero: ["Js", "7h", "2c"] });
  assert.deepEqual(t.v.mesa.tablero, ["Js", "7h", "2c"]);
});

test("vi solo una parte: no lo vi, y las fichas quedan a ojo", () => {
  const t = Ventanita.mesa(3);
  t.haz("cartas", { mias: ["7h", "2c"] }); t.haz("todos"); t.juega("retirarse");
  t.haz("noViQuien");
  assert.equal(t.p.tipo, "sinFichas"); t.haz("sinFichas");
  assert.deepEqual([t.v.mesa.numero, t.p.tipo], [2, "cartas"]);
  assert.deepEqual([t.de(1).aOjo, t.de(2).aOjo, t.de(3).aOjo], [true, true, false]);
  assert.equal(t.suma(), 6000);
  for (const linea of t.v.nota) assert.doesNotMatch(linea, /escribe|gano y|: fichas/i, linea);
});
