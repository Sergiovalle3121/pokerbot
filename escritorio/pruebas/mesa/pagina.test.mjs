// La página de verdad, en un Edge sin ventana y con ratón y teclado simulados.
import assert from "node:assert/strict";
import { after, before, beforeEach, test } from "node:test";
import { bot, carpetaNueva, de } from "./comun.mjs";
import { HAY_EDGE, abrirOjo, dormir } from "./ojo.mjs";
if (!HAY_EDGE) process.exit(0); // sin Edge no hay página que mirar
const { servir } = await de("servidor.mjs"), { Disco } = await de("disco.mjs");
let ojo, s, carpeta;
const abre = async () => { s?.cerrar(); s = await servir({ bot, semilla: 3, disco: new Disco({ carpetas: [carpeta] }) }); await ojo.ir(s.direccion); ojo.errores.length = 0; }; // la página de antes avisa de que se quedó sin servidor
before(async () => { ojo = await abrirOjo(); });
after(async () => { await ojo?.cerrar(); s?.cerrar(); });
beforeEach(async () => { carpeta = carpetaNueva(); await abre(); });
const js = (x) => ojo.js(x), c = async (...l) => { for (const x of l) await ojo.clic(x); }, k = (x) => `[data-dato="${x}"]`, escribe = async (que, texto) => { await c(que); for (const x of texto) await ojo.tecla(x); };
const v = () => s.juego.vista(), pasos = () => s.juego.partida.ventana.fotos.length, texto = (que) => js(`document.querySelector(${JSON.stringify(que)})?.innerText ?? null`), valor = (que) => js(`document.querySelector(${JSON.stringify(que)})?.value ?? null`);
const haz = async (haz_, lo = {}) => { const r = s.juego.pedir({ haz: haz_, ...lo }); if (!r.bien) throw new Error(r.error); };
/** Empieza en la partida que ya preparó el servidor. */
const mira = async () => { await ojo.ir(s.direccion); ojo.errores.length = 0; };
const nueva = (n, fichas = 1500, lo = {}) => haz("nueva", { yo: { fichas }, rivales: Array.from({ length: n }, (_, i) => ({ nombre: `Jugador ${i + 1}`, fichas })), ciegas: [10, 20], ...lo });
const limpia = async () => { assert.equal(await js(`(() => { const d = document.querySelector("dialog[open]"); return d ? d.scrollHeight - d.clientHeight : 0; })()`), 0, "la ventanita no cabe"); assert.deepEqual(await ojo.sale(), []); assert.deepEqual(ojo.errores, []); };

test("con decimales no se apunta nada, y el aviso sale junto a la casilla sin tapar la pregunta", async () => {
  await nueva(5); await haz("cartas", { mias: ["Ah", "Kd"] }); await mira();
  const n = pasos();
  for (const mal of ["62.5", "2,5", "0.5", "abc", "12.50"]) { await escribe("#cantidad", mal); await c("Subir"); assert.equal(pasos(), n, mal); assert.match(await texto(".panel .error"), /fichas enteras|solo un número/, mal); }
  const [abajo, arriba, tapa] = await js(`(() => { const e = document.querySelector(".panel .error").getBoundingClientRect(), i = document.querySelector("#cantidad").getBoundingClientRect(), h = document.querySelector(".panel h2").getBoundingClientRect(), a = document.querySelector("#aviso").getBoundingClientRect(); return [e.top - i.bottom, h.bottom, a.height > 0 && a.bottom > h.top]; })()`);
  assert.ok(abajo >= 0 && abajo < 40, `${abajo}`); assert.equal(tapa, false);
  await escribe("#cantidad", "15"); await c("Subir"); assert.match(await texto(".panel .error"), /igualar 20/); assert.equal(await valor("#cantidad"), "15"); await limpia();
  await escribe("#cantidad", "1,200"); await c("Subir"); assert.equal(v().mesa.asientos.find((a) => a.asiento === 3).delante, 1200);
  await haz("deshacer"); await mira(); await escribe("#cantidad", "1.300"); await c("Subir"); assert.equal(v().mesa.asientos.find((a) => a.asiento === 3).delante, 1300);
});

test("al cambiar un nombre, lo nuevo no se pega a lo viejo", async () => {
  await nueva(3); await mira();
  await c("+ Jugador"); await escribe("#v-nombre", "Caro"); assert.equal(await valor("#v-nombre"), "Caro"); await c("Se sienta");
  assert.ok(v().mesa.asientos.some((a) => a.nombre === "Caro"));
  await c(".p1 .caja"); await escribe("#v-nombre", "Beto"); assert.equal(await valor("#v-nombre"), "Beto"); await c("Cambiar");
  assert.ok(v().mesa.asientos.some((a) => a.nombre === "Beto")); await limpia();
  await c("+ Jugador", "Se sienta"); assert.ok(v().mesa.asientos.some((a) => /^Jugador \d$/.test(a.nombre) && a.asiento === s.juego.partida.ventana.enOrden().at(-1)));
});

test("otra partida: los mismos nombres y todos con las mismas fichas, también si se escribe el mismo número", async () => {
  await haz("nueva", { yo: { fichas: 800 }, rivales: [{ nombre: "Ana", fichas: 2000 }, { nombre: "Beto", fichas: 800 }], ciegas: [25, 50] }); await mira();
  await c("Otra partida", "Sí, otra partida");
  const fichas = () => js(`[...document.querySelectorAll("[data-fichas]")].map((i) => i.value)`), nombres = () => js(`[...document.querySelectorAll("[data-nombre]")].map((i) => i.value)`);
  assert.deepEqual([await fichas(), await nombres(), await valor('[data-campo="chica"]'), await valor('[data-campo="grande"]')], [["800", "800", "800"], ["Ana", "Beto"], "25", "50"]);
  await escribe('[data-fichas="1"]', "2000"); assert.deepEqual(await fichas(), ["800", "2000", "800"]);
  await escribe('[data-campo="todas"]', "800"); assert.deepEqual(await fichas(), ["800", "800", "800"]);
  await limpia();
  // Otro día, con la partida de antes acabada o no: los nombres siguen.
  await abre(); await c("No, empezar otra"); assert.deepEqual(await nombres(), ["Ana", "Beto"]);
});

test("dos ciegas iguales: se pregunta antes de empezar; un ante con decimales no se vuelve cero", async () => {
  await escribe('[data-campo="grande"]', "10"); await c("Empezar"); assert.equal(v().pantalla, "empezar"); assert.match(await texto("dialog h2"), /iguales/); await limpia();
  await c("No, las corrijo"); await escribe('[data-campo="grande"]', "20"); await c("Más opciones"); await escribe('[data-campo="ante"]', "2.5"); await c("Empezar");
  assert.equal(v().pantalla, "empezar"); assert.match(await texto(".panel .error"), /ante.*sin decimales/i); await limpia();
  await escribe('[data-campo="ante"]', "0"); await escribe('[data-campo="grande"]', "10"); await c("Empezar", "Sí, son iguales"); assert.equal(v().pantalla, "jugar"); assert.deepEqual(v().mesa.ciegas, [10, 10]);
  await c("Ciegas"); await escribe("#v-grande", "20"); await c(".fila:has(#v-ante) .boton"); assert.deepEqual(v().mesa.ciegas, [10, 20]); assert.equal(await js(`document.querySelector("dialog").open`), false);
});

test("doble clic en una carta la deja elegida; un segundo clic, con calma, la quita", async () => {
  await nueva(3); await mira(); const elegidas = () => js(`document.querySelectorAll(".huecos .card:not(.hueco)").length`);
  await ojo.clic(k("Ah"), { espera: 90 }); await ojo.clic(k("Ah")); assert.equal(await elegidas(), 1);
  await ojo.clic(k("Ah")); assert.equal(await elegidas(), 0);
});

test("tres «Se retira» a buen ritmo cuentan los tres; un doble clic, uno; y no pasa a la pregunta siguiente", async () => {
  await nueva(5); await haz("cartas", { mias: ["Ah", "Kd"] }); await mira(); const n = pasos();
  for (let i = 0; i < 3; i++) await ojo.clic("Se retira", { espera: 225 });
  await dormir(300); assert.equal(pasos() - n, 3); assert.equal(v().pregunta.tipo, "consejo");
  await js(`fetch("haz", { method: "POST", headers: { "Content-Type": "application/json" }, body: '{"haz":"deshacer"}' })`); await dormir(500);
  const m = pasos(); await ojo.clic("Se retira", { espera: 60 }); await ojo.clic(".panel .boton", { espera: 400 }); assert.equal(pasos() - m, 1);
});

test("«se lo repartieron» tiene vuelta, y sin torneo se propone comprar lo mismo que al empezar", async () => {
  await nueva(1, 1000, { premios: "sin" }); await haz("cartas", { mias: ["Ah", "Kd"] }); await haz("jugada", { tipo: "todo" }); await haz("jugada", { tipo: "igualar" }); await mira();
  await c("Se lo repartieron"); assert.equal(await js(`[...document.querySelectorAll(".panel button")].some((b) => b.disabled && b.textContent.includes("Toca"))`), true); await c("Ganó uno solo"); await limpia();
  await c(".ganadores .boton:last-child"); assert.match(await ojo.titulo(), /sin fichas/i); assert.match(await texto(".panel .verde"), /Compré más/);
  await c("Compré más fichas"); assert.equal(await valor("#v-recompra"), "1000"); await c("Sumar"); assert.equal(await ojo.titulo(), "¿Qué cartas tienes?");
});

test("si la mesa cambió desde otra ventana, la ventanita se queda y lo dice", async () => {
  await nueva(2); await mira(); await c(".p2 .caja"); await escribe("#v-fichas", "900");
  await js(`(() => { const f = window.fetch; window.fetch = (u, o) => { if (o?.body) { const b = JSON.parse(o.body); b.n -= 1; o.body = JSON.stringify(b); window.fetch = f; } return f(u, o); }; })()`);
  const n = pasos(); await c("Corregir"); assert.equal(pasos(), n); assert.equal(await js(`document.querySelector("dialog").open`), true); assert.match(await texto("dialog .error"), /cambió mientras tanto/); await limpia();
  await c("Corregir"); assert.equal(pasos(), n + 1); assert.equal(await js(`document.querySelector("dialog").open`), false);
});

test("un eliminado que no vi, con el ratón: la pregunta, «se fue» y contar las fichas de todos", async () => {
  await nueva(5); await haz("cartas", { mias: ["7h", "2c"] }); for (let i = 0; i < 3; i++) await haz("jugada", { tipo: "igualar" }); await mira();
  await c("Hice otra cosa", "Me retiré", ".ganadores .boton:last-child"); assert.equal(await ojo.titulo(), "¿Alguien se quedó sin fichas?"); await limpia();
  await c(".panel .ganadores .boton:nth-child(3)"); assert.match(await ojo.titulo(), /Alguien más/); await limpia(); await c("No, nadie más"); assert.equal(await ojo.titulo(), "¿Qué cartas tienes?");
  assert.match(await texto(".cuentas"), /más o menos/); await limpia();
  await c(".p4 .caja", "Se fue del juego"); assert.match(await texto("dialog h2"), /¿Y sus fichas\?/); await limpia(); await c("Las perdió"); assert.match(await texto("dialog h2"), /Quién ganó/); await limpia(); await c("dialog .ganadores .boton:nth-child(2)");
  assert.equal(v().mesa.falta, 0); assert.equal(v().mesa.asientos.length, 5);
  await c("Contar fichas"); await limpia(); const puestas = await js(`[...document.querySelectorAll(".cuenta input")].map((i) => [i.id, Number(i.value)])`); assert.equal(puestas.reduce((a, [, n]) => a + n, 0), 9000); assert.match(await texto(".suma"), /está bien/);
  const [uno, dos] = puestas; await escribe(`#${uno[0]}`, String(uno[1] - 100)); assert.match(await texto(".suma"), /faltan 100/); await c("Guardar"); assert.match(await texto("dialog .error"), /Cuenta otra vez/); assert.equal(await js(`document.querySelector(".asi").hidden`), false); await limpia();
  await escribe(`#${dos[0]}`, "10.5"); await c("Guardar"); assert.match(await texto("dialog .error"), /sin decimales/);
  await escribe(`#${dos[0]}`, String(dos[1] + 100)); await c("Guardar"); assert.equal(await js(`document.querySelector("dialog").open`), false); assert.ok(v().mesa.asientos.every((a) => !a.aOjo));
});

test("un cero de más, con el ratón: el botón verde deja escribirlo otra vez", async () => {
  await nueva(5); await haz("cartas", { mias: ["Ah", "Kd"] }); await mira();
  await escribe("#cantidad", "6000"); await c("Subir"); assert.match(await texto(".panel .verde"), /Me equivoqué/); await limpia(); await c(".panel .verde"); assert.equal(await ojo.titulo(), "¿Qué hizo Jugador 3?"); assert.equal(await js(`document.activeElement.id`), "cantidad");
});

test("textos: ni dos puntos seguidos, ni letras cortadas, ni un «yo» que se entienda al revés", async () => {
  await nueva(5); await mira();
  assert.deepEqual(await js(`[...document.querySelectorAll(".caja small")].filter((e) => { const r = document.createRange(); r.selectNodeContents(e); return e.textContent && r.getBoundingClientRect().height > e.getBoundingClientRect().height + .5; }).map((e) => e.textContent)`), []);
  assert.ok(await js(`(() => { const e = document.querySelector(".caja small"), c = getComputedStyle(e); return parseFloat(c.lineHeight) / parseFloat(c.fontSize) >= 1.36; })()`), "la «g» necesita sitio");
  await c("Ciegas"); assert.doesNotMatch(await texto("dialog"), /Yo te aviso/); await abre(); const o = await texto(".panel"); assert.match(o, /Empezó el/); assert.doesNotMatch(o, /\.\./);
});

test("cabe sin desplazarse en pantallas chicas, medianas y grandes", async () => {
  await nueva(5); await haz("cartas", { mias: ["7h", "2c"] }); for (let i = 0; i < 3; i++) await haz("jugada", { tipo: "igualar" });
  await haz("jugada", { tipo: "retirarse" }); await haz("gana", { quienes: [3] }); await haz("fichas", { asiento: 2, fichas: 3000 }); await mira();
  try { for (const [w, h] of [[1366, 735], [1280, 640], [1280, 600], [1920, 1040], [683, 735], [800, 1000]]) { await ojo.talla(w, h); await dormir(250); await limpia(); await c("Contar las fichas"); await limpia(); await c("Guardar"); await limpia(); await c("Cerrar"); await c(".p1 .caja"); await limpia(); await c("Se fue del juego"); await limpia(); await c("Las perdió"); await limpia(); await c("Cerrar"); await c("Ciegas"); await limpia(); await c("Cerrar"); } } finally { await ojo.talla(1366, 735); }
});
