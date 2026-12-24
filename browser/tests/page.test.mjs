// The built page in Chromium, played like a person would.
import assert from "node:assert/strict";
import { once } from "node:events";
import { access, readFile } from "node:fs/promises";
import { createServer } from "node:http";
import { createRequire } from "node:module";
import test, { after, before } from "node:test";

// The image of the cloud sessions has it installed for the whole machine.
const { chromium } = createRequire("/opt/")("playwright");

const SITE = new URL("../site/", import.meta.url);
const TYPES = { html: "text/html", css: "text/css", js: "text/javascript", wasm: "application/wasm" };
const FONTS = ["fonts.googleapis.com", "fonts.gstatic.com"];
let server, browser;

before(async () => {
  await access(new URL("index.html", SITE)); // Fails at once if the page was not built.
  server = createServer(async (request, response) => {
    const name = request.url === "/" ? "index.html" : request.url.slice(1);
    const body = await readFile(new URL(name, SITE)).catch(() => null);
    response.writeHead(body ? 200 : 404, { "content-type": TYPES[name.split(".").pop()] ?? "text/plain" });
    response.end(body);
  }).listen(0, "127.0.0.1");
  await once(server, "listening");
  browser = await chromium.launch();
});

after(async () => {
  await browser?.close();
  server?.close();
});

/** Opens the page in a browser that has never seen it. Only the fonts come from
 *  somewhere else, and any error in it fails the test. */
async function visit(context) {
  const page = await (await browser.newContext({ viewport: { width: 1280, height: 900 } })).newPage();
  const problems = [];
  page.on("pageerror", (error) => problems.push(String(error)));
  page.on("console", (message) => {
    if (message.type() === "error") problems.push(message.text());
  });
  await page.route((url) => url.hostname !== "127.0.0.1", (route) => {
    const { hostname } = new URL(route.request().url());
    if (!FONTS.includes(hostname)) problems.push(`petición a ${hostname}`);
    return route.fulfill({ contentType: "text/css", body: "" });
  });
  context.after(async () => {
    await page.context().close();
    assert.deepEqual(problems, []);
  });
  await page.clock.install();
  await page.goto(`http://127.0.0.1:${server.address().port}/`);
  return page;
}

/** The controls ignore whoever presses them in the first half second, so it passes
 *  on the page's clock. */
async function press(page, button) {
  await page.clock.fastForward(510);
  // It may be gone by then: the game goes on by itself.
  await button.click({ timeout: 1000 }).catch(() => undefined);
}

async function start(page, people) {
  await page.locator(".people label", { hasText: String(people) }).click();
  const button = page.getByRole("button", { name: "Empezar" });
  await button.waitFor(); // Until then the bot is loading.
  await press(page, button);
  await page.getByLabel("Rápido").check();
}

/** Plays until `enough`, which gets the number of decisions so far. Every third one
 *  is an all-in, so that the tournament does not take long. */
async function play(page, enough) {
  let decisions = 0;
  const button = (name) => page.getByRole("button", { name });
  while (!(await enough(decisions))) {
    if (await button(/ver mis cartas|Continuar|Saltar|¿Confirmas/).count()) {
      await press(page, button(/ver mis cartas|Continuar|Saltar|¿Confirmas/).first());
    } else if (await page.locator(".decision").count()) {
      decisions += 1;
      if (decisions % 3 === 0 && await button("Todo").count()) {
        await button("Todo").click({ timeout: 1000 }).catch(() => undefined);
        await press(page, page.locator(".action-raise"));
      } else {
        await press(page, page.locator(".action-call"));
      }
    } else {
      await page.waitForTimeout(50);
    }
  }
}

async function textOf(page, selector) {
  return (await page.locator(selector).innerText()).replace(/\s+/g, " ");
}

test("dos personas juegan un torneo entero", { timeout: 300_000 }, async (context) => {
  const page = await visit(context);
  await start(page, 2);
  await play(page, () => page.locator(".standings").count());
  assert.equal(await page.locator(".standings li").count(), 6);
  assert.equal(await page.locator(".standings .is-person").count(), 2);
  context.diagnostic(await textOf(page, ".standings"));
});

test("al recargar la página, la partida sigue donde estaba", { timeout: 60_000 }, async (context) => {
  const page = await visit(context);
  await start(page, 1);
  const waiting = page.locator(".action-call:enabled:not(.is-confirming), .standings");
  await play(page, async (decisions) => decisions > 1 && await waiting.count());
  const before = [await textOf(page, ".table-column"), await textOf(page, ".log-panel")];
  await page.reload();
  await waiting.waitFor();
  assert.deepEqual([await textOf(page, ".table-column"), await textOf(page, ".log-panel")], before);
});

test("una partida empezada con otras reglas u otro bot no se retoma", { timeout: 60_000 }, async (context) => {
  const page = await visit(context);
  await start(page, 1);
  await page.evaluate(() => {
    const game = JSON.parse(localStorage.getItem("pokerlab.moves"));
    localStorage.setItem("pokerlab.moves", JSON.stringify({ ...game, engine: "otra versión" }));
  });
  await page.reload();
  await page.getByText("La partida anterior ya no se puede recuperar.").waitFor();
  await page.getByRole("button", { name: "Empezar" }).waitFor();
});

test("la prueba rápida corre dentro de la página", { timeout: 120_000 }, async (context) => {
  const { agentId, manifestSha256 } = JSON.parse(await readFile(new URL("../generated/model.json", import.meta.url)));
  const page = await visit(context);
  await page.getByRole("button", { name: "Evaluación" }).click();
  await page.getByRole("button", { name: "Probar el bot entrenado" }).click();
  await page.getByText(`Jugador medido: ${agentId}@${manifestSha256.slice(0, 12)}`).waitFor({ timeout: 100_000 });
});
