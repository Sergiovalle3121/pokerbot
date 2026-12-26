// El programa que se queda en marcha, abierto de verdad pero sin ninguna ventana.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { PROGRAMA, carpetaNueva } from "./comun.mjs";
const dormir = (ms) => new Promise((r) => setTimeout(r, ms));

function abrir(datos) {
  const hijo = spawn(process.execPath, [join(PROGRAMA, "quedarse.mjs")], { stdio: ["ignore", "ignore", "ignore", "ipc"], windowsHide: true, env: { ...process.env, BOT_DE_POKER_DATOS: datos, BOT_DE_POKER_SIN_EDGE: "1", BOT_DE_POKER_SIN_NAVEGADOR: "1" } });
  hijo.dicho = new Promise((bien) => hijo.once("message", bien).once("exit", () => bien(null)));
  hijo.fin = new Promise((bien) => hijo.once("exit", bien));
  return hijo;
}
const enMarcha = (hijos) => hijos.filter((h) => h.exitCode === null && h.signalCode === null);

for (const espera of [0, 60, 200]) test(`abrirlo tres veces casi a la vez deja un solo bot (${espera} ms)`, async () => {
  const datos = carpetaNueva(), hijos = [];
  try {
    for (let k = 0; k < 3; k++) { hijos.push(abrir(datos)); await dormir(espera); }
    assert.ok((await Promise.all(hijos.map((h) => h.dicho))).every((m) => m?.listo));
    await dormir(700);
    assert.equal(enMarcha(hijos).length, 1);
    const { direccion } = JSON.parse(readFileSync(join(datos, "abierto.json"), "utf8"));
    assert.equal((await fetch(`${direccion}ver`)).status, 200);
  } finally { for (const h of enMarcha(hijos)) { h.kill(); await h.fin; } }
});

test("si el bot se cortó de golpe, se vuelve a abrir enseguida; y si su señal se quedó con otro programa, también", async () => {
  const datos = carpetaNueva(), hijos = [abrir(datos)];
  try {
    await hijos[0].dicho; hijos[0].kill(); await hijos[0].fin;
    assert.equal(existsSync(join(datos, "abriendo.json")), true);
    let t = Date.now(); hijos.push(abrir(datos)); assert.ok((await hijos[1].dicho).listo); assert.ok(Date.now() - t < 5000, `tardó ${Date.now() - t}`);
    hijos[1].kill(); await hijos[1].fin;
    writeFileSync(join(datos, "abriendo.json"), JSON.stringify({ pid: process.pid, cuando: Date.now() })); // vivo, pero no es el bot
    t = Date.now(); hijos.push(abrir(datos)); assert.ok((await hijos[2].dicho).listo); assert.ok(Date.now() - t < 15000, `tardó ${Date.now() - t}`);
  } finally { for (const h of enMarcha(hijos)) { h.kill(); await h.fin; } }
});
