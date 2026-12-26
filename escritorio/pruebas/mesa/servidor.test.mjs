import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { request } from "node:http";
import { join } from "node:path";
import { test } from "node:test";
import { bot, carpetaNueva, de } from "./comun.mjs";
const { servir, yaAbierto } = await de("servidor.mjs"), { Disco } = await de("disco.mjs");
const dormir = (ms) => new Promise((r) => setTimeout(r, ms));
const pedir = (url, { method = "GET", headers = {}, body } = {}) => new Promise((bien, mal) => { const r = request(url, { method, headers }, (x) => { let t = ""; x.on("data", (d) => (t += d)).on("end", () => bien({ estado: x.statusCode, cabeceras: x.headers, texto: t })); }).on("error", mal); r.end(body); });

test("solo contesta aquí dentro y con la clave", async () => {
  const s = await servir({ bot, disco: new Disco({ carpetas: [carpetaNueva()] }) }), u = new URL(s.direccion), JSONO = { "Content-Type": "application/json" };
  try {
    assert.equal(u.hostname, "127.0.0.1");
    assert.ok(u.pathname.length > 20);
    for (const que of ["", "pagina.js", "estilo.css", "icono.svg", "ver"]) assert.equal((await pedir(`${s.direccion}${que}`)).estado, 200, que);
    for (const mal of [`${u.origin}/`, `${u.origin}/ver`, `${u.origin}/otraclave/ver`, `${s.direccion}juego.mjs`, `${s.direccion}../juego.mjs`, `${s.direccion}..%2Fjuego.mjs`]) assert.equal((await pedir(mal)).estado, 404, mal);
    assert.equal((await pedir(`${s.direccion}ver`, { headers: { Host: "otro.sitio" } })).estado, 403);
    const nueva = JSON.stringify({ haz: "nueva", yo: { fichas: 1500 }, rivales: [{ nombre: "Ana", fichas: 1500 }], ciegas: [10, 20] });
    assert.equal((await pedir(`${s.direccion}haz`, { method: "POST", headers: { ...JSONO, Origin: "http://otro.sitio" }, body: nueva })).estado, 403);
    assert.equal((await pedir(`${s.direccion}haz`, { method: "POST", headers: { "Content-Type": "text/plain" }, body: nueva })).estado, 403);
    assert.equal((await pedir(`${s.direccion}haz`, { method: "POST", headers: JSONO, body: "{" })).estado, 400);
    assert.equal((await pedir(`${s.direccion}ver`)).texto.includes("empezar"), true);
    const r = JSON.parse((await pedir(`${s.direccion}haz`, { method: "POST", headers: { ...JSONO, Origin: u.origin }, body: nueva })).texto);
    assert.deepEqual([r.bien, r.vista.pantalla], [true, "jugar"]);
    assert.match((await pedir(s.direccion)).cabeceras["content-security-policy"], /default-src 'none'/);
  } finally { s.cerrar(); }
});

test("se cierra solo al quedarse sin ventanas; recargar no lo cierra", async () => {
  const carpeta = carpetaNueva(), disco = new Disco({ carpetas: [carpeta] }), s = await servir({ bot, disco, espera: 400 });
  let cerrado = false; s.alCerrar = () => { cerrado = true; };
  const abrir = () => new Promise((bien) => { const r = request(`${s.direccion}viva`, (x) => { x.on("data", () => {}).on("error", () => {}); bien(r); }); r.on("error", () => {}); r.end(); });
  const una = await abrir(); una.destroy(); await dormir(150);
  const otra = await abrir(); await dormir(600);
  assert.equal(cerrado, false);
  assert.equal(await yaAbierto(disco), s.direccion);
  otra.destroy(); await dormir(900);
  assert.equal(cerrado, true);
  assert.equal(existsSync(join(carpeta, "abierto.json")), false);
  assert.equal(await yaAbierto(disco), null);
});
