import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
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

test("renderiza la mesa privada SNG6 y sus límites", async () => {
  const response = await render();
  assert.equal(response.status, 200);
  assert.match(response.headers.get("content-type") ?? "", /^text\/html\b/i);

  const html = await response.text();
  assert.match(html, /<title>PokerLab SNG6<\/title>/i);
  assert.match(html, /LABORATORIO PRIVADO/);
  assert.match(html, /Humano contra 5 bots/);
  assert.match(html, /BOT INDEPENDIENTE/);
  assert.match(html, /Información protegida/);
  assert.match(html, /sng6_regular_65_35_v1/);
  assert.match(html, /Demostración local|Buscando motor/);
  assert.doesNotMatch(html, /PokerStars|control de pantalla/i);
});

test("mantiene el preset y el aviso de evaluación verificables", async () => {
  const [config, client, packageJson] = await Promise.all([
    readFile(new URL("../app/config.ts", import.meta.url), "utf8"),
    readFile(new URL("../app/PokerLab.tsx", import.meta.url), "utf8"),
    readFile(new URL("../package.json", import.meta.url), "utf8"),
  ]);

  assert.match(config, /id: "sng6_regular_65_35_v1"/);
  assert.match(config, /startingStack: 1500/);
  assert.match(config, /payouts: \[390, 210\]/);
  assert.match(config, /handsPerLevel: 12/);
  assert.match(client, /no incluye OCR/);
  assert.match(client, /Solo el ejecutable offline congelado de 100,000 torneos por lineup puede evaluar fuerza/);
  assert.doesNotMatch(packageJson, /react-loading-skeleton|drizzle-orm|drizzle-kit/);
});

test("preserva replays u64 y serializa acciones humanas contra decisiones stale", async () => {
  const client = await readFile(new URL("../app/PokerLab.tsx", import.meta.url), "utf8");
  assert.match(client, /new Blob\(\[await response\.text\(\)\]/);
  assert.doesNotMatch(client, /JSON\.stringify\(await response\.json\(\)/);
  assert.match(client, /expectedRevision: game\.decisionRevision/);
  assert.match(client, /kind === "raise" \? \{ raiseTo: effectiveRaiseTo \} : \{\}/);
});
