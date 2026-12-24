import assert from "node:assert/strict";
import { readdir, readFile } from "node:fs/promises";
import test from "node:test";

async function render() {
  const workerUrl = new URL("../dist/server/index.js", import.meta.url);
  workerUrl.searchParams.set("test", String(process.pid) + "-" + String(Date.now()));
  const { default: worker } = await import(workerUrl.href);
  return worker.fetch(
    new Request("http://localhost/", { headers: { accept: "text/html" } }),
    { ASSETS: { fetch: async () => new Response("Not found", { status: 404 }) } },
    { waitUntil() {}, passThroughOnException() {} },
  );
}

async function source(name) {
  return readFile(new URL(`../${name}`, import.meta.url), "utf8");
}

test("renderiza la mesa privada SNG6 y sus límites", async () => {
  const response = await render();
  assert.equal(response.status, 200);
  assert.match(response.headers.get("content-type") ?? "", /^text\/html\b/i);

  const html = await response.text();
  assert.match(html, /<title>PokerLab SNG6<\/title>/i);
  assert.match(html, /LABORATORIO PRIVADO/);
  assert.match(html, /¿Quién juega\?/);
  assert.match(html, /Bot entrenado/);
  assert.match(html, /Información protegida/);
  assert.match(html, /sng6_regular_65_35_v1/);
  // Until the engine answers nothing pretends to be a game.
  assert.match(html, /Buscando motor/);
  assert.doesNotMatch(html, /class="felt"|Demostración/);
  assert.doesNotMatch(html, /PokerStars|control de pantalla/i);
});

test("mantiene el preset y el aviso de evaluación verificables", async () => {
  const [config, reports, packageJson] = await Promise.all([
    source("app/config.ts"),
    source("app/Reports.tsx"),
    source("package.json"),
  ]);

  assert.match(config, /id: "sng6_regular_65_35_v1"/);
  assert.match(config, /startingStack: 1500/);
  assert.match(config, /payouts: \[390, 210\]/);
  assert.match(config, /handsPerLevel: 12/);
  assert.match(reports, /no incluye OCR/);
  assert.match(reports, /Solo el ejecutable offline congelado de 100,000 torneos por lineup puede evaluar fuerza/);
  assert.doesNotMatch(packageJson, /react-loading-skeleton|drizzle-orm|drizzle-kit/);
});

test("la interfaz solo habla con el motor de este equipo", async () => {
  const files = (await readdir(new URL("../app/", import.meta.url))).filter((name) => /\.tsx?$/.test(name));
  for (const name of files) {
    const code = await source(`app/${name}`);
    const hosts = [...code.matchAll(/(?:https?|wss?):\/\/([^/`"\s<]+)/g)].map((match) => match[1]);
    for (const host of hosts) assert.match(host, /^(127\.0\.0\.1:3000$|\$\{HOST\})/, `${name}: ${host}`);
  }
  assert.match(await source("app/engine.ts"), /const HOST = "127\.0\.0\.1:3030"/);
});
