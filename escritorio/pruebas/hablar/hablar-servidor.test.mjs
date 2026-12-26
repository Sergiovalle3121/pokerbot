// La petición nueva: lo que contesta, lo que rechaza, y que la IA se cierra con la mesa.
import assert from "node:assert/strict";
import { request } from "node:http";
import { test } from "node:test";
import { SIN_IA, bot, carpetaNueva, de } from "./hablar-comun.mjs";
const { servir } = await de("servidor.mjs"), { Disco } = await de("disco.mjs");
const pide = (u, { method = "POST", headers = { "Content-Type": "application/json" }, cuerpo = "{}" } = {}) => new Promise((si, no) => { const p = request(u, { method, headers }, (r) => { let t = ""; r.on("data", (d) => (t += d)).on("end", () => si({ que: r.statusCode, t, json: () => JSON.parse(t) })); }); p.on("error", no); p.end(method === "POST" ? cuerpo : undefined); });
test("el chat por la red de casa", async () => {
  let cerrada = 0, despierta = 0; const ia = { ...SIN_IA, estado: "dormida", despertar: async () => (despierta++, true), decir: async () => "¡Qué gusto saludarte!", cerrar: () => cerrada++ };
  const s = await servir({ bot, disco: new Disco({ carpetas: [carpetaNueva()] }), semilla: 2, ia }), u = new URL("hablar", s.direccion).href, di = (o) => pide(u, { cuerpo: JSON.stringify(o) });
  try {
    const mira = (await di({ mira: true })).json(); assert.equal(mira.sugerencias.length, 3); assert.equal(despierta, 0, "mirar no despierta a la IA");
    const abre = (await di({ abre: true })).json(); assert.ok(abre.texto && abre.sugerencias.length === 3); assert.ok(despierta >= 1);
    const { n } = s.juego; assert.equal((await di({ texto: "hola bot, qué gusto" })).json().texto, "¡Qué gusto saludarte!"); assert.match((await di({ texto: "que es el river" })).json().texto, /quinta/); assert.equal(s.juego.n, n);
    for (const raro of [{}, [], null, 7, { texto: 7 }, { texto: null }, { texto: {} }, { abre: "si" }]) { const r = await di(raro); assert.ok(r.que === 200 || r.que === 400, JSON.stringify(raro)); }
    const casi = { "Content-Type": "application/json" };
    for (const [mal, headers] of [["otro origen", { ...casi, Origin: "http://malo.example" }], ["otro nombre", { ...casi, Host: "malo.example" }], ["sin tipo", { "Content-Type": "text/plain" }]]) assert.ok((await pide(u, { headers, cuerpo: '{"texto":"hola"}' })).que >= 400, mal);
    assert.ok((await pide(u, { method: "GET" })).que >= 400); assert.ok((await pide(u.replace(/\/[^/]+\/hablar/, "/otraclave/hablar"), { cuerpo: '{"texto":"hola"}' })).que >= 400);
    assert.ok((await pide(u, { cuerpo: JSON.stringify({ texto: "a".repeat(30_000) }) }).catch(() => ({ que: 413 }))).que >= 400); assert.ok((await pide(u, { cuerpo: "{" })).que >= 400);
    for (const f of ["hablar.js", "hablar.css"]) assert.equal((await pide(new URL(f, s.direccion).href, { method: "GET", headers: {} })).que, 200);
    assert.ok((await pide(new URL("hablar/ia.mjs", s.direccion).href, { method: "GET", headers: {} })).que >= 400);
  } finally { s.cerrar(); }
  assert.ok(cerrada >= 1, "al cerrar la mesa se cierra la IA");
});
