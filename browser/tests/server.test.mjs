// The engine of the page against the desktop server: same requests, same answers.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { once } from "node:events";
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { after, before } from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { open } from "../page/wasm.js";

const TOURNAMENTS = Number(process.env.TOURNAMENTS ?? 60);
const ROOT = fileURLToPath(new URL("../../", import.meta.url));
const SERVER = process.env.POKERLAB_SERVER
  ?? join(process.env.CARGO_TARGET_DIR ?? join(ROOT, "target"), "release/pokerlab-server");
const ORIGIN = "http://127.0.0.1:3000";

const published = JSON.parse(readFileSync(join(ROOT, "browser/generated/model.json"), "utf8"));
let server, folder, host, headers, call;

/** The manifest of the bot that the page was built with. */
function manifestPath() {
  const models = join(ROOT, "models");
  const name = readdirSync(models).find((file) => (
    file.endsWith(".manifest.json")
    && createHash("sha256").update(readFileSync(join(models, file))).digest("hex") === published.manifestSha256
  ));
  assert(name, "models/ ya no tiene el bot con el que se construyó la página");
  return join(models, name);
}

async function freePort() {
  const probe = createServer().listen(0, "127.0.0.1");
  await once(probe, "listening");
  const { port } = probe.address();
  probe.close();
  return port;
}

before(async () => {
  assert(existsSync(SERVER), "Falta el motor de escritorio: cargo build --release -p poker-server");
  const manifest = manifestPath();
  const address = `127.0.0.1:${await freePort()}`;
  folder = mkdtempSync(join(tmpdir(), "pokerlab-"));
  server = spawn(SERVER, {
    stdio: "inherit",
    env: {
      ...process.env,
      RUST_LOG: "warn",
      POKERLAB_LISTEN_ADDRESS: address,
      POKERLAB_ALLOWED_ORIGIN: ORIGIN,
      POKERLAB_DB_PATH: join(folder, "pokerlab.sqlite"),
      POKERLAB_ONNX_MANIFEST_PATH: manifest,
      POKERLAB_ONNX_MODEL_PATH: manifest.replace(".manifest.json", ".onnx"),
    },
  });
  host = `http://${address}`;
  while (!(await fetch(`${host}/api/health`).catch(() => null))?.ok) {
    assert.equal(server.exitCode, null, "el motor de escritorio no arrancó");
    await sleep(50);
  }
  const session = await (await fetch(`${host}/api/session`, { headers: { origin: ORIGIN } })).json();
  headers = {
    origin: ORIGIN,
    authorization: `Bearer ${session.accessToken}`,
    "content-type": "application/json",
  };
  call = await open(readFileSync(join(ROOT, "browser/site/engine.wasm")));
});

after(async () => {
  if (server && server.exitCode === null) {
    server.kill();
    await once(server, "exit");
  }
  if (folder) rmSync(folder, { recursive: true });
});

/** `body` goes as text because a seed does not fit in a JavaScript number. */
async function onServer(path, body) {
  const response = await fetch(host + path, { method: body ? "POST" : "GET", headers, body });
  const answer = await response.json();
  return response.ok ? { value: answer } : { refusal: answer };
}

function onPage(op, id, request) {
  const fields = [`"op":"${op}"`, ...(id ? [`"id":"${id}"`] : []), ...(request ? [`"request":${request}`] : [])];
  return JSON.parse(call(`{${fields.join(",")}}`));
}

/** The same numbers in every run. */
let state = 12345n;
function random() {
  state = BigInt.asUintN(64, state * 6364136223846793005n + 1442695040888963407n);
  return Number(state >> 33n) / 2 ** 31;
}

/** Mostly passive, so that hands reach every street, and now and then not allowed. */
function chooseAction({ legalActions: legal, decisionRevision: expectedRevision }) {
  const chance = random();
  if (chance < 0.01) return { kind: "raise", raiseTo: 1, expectedRevision };
  if (chance < 0.02) return { kind: "check_call", expectedRevision: expectedRevision + 1 };
  if (chance < 0.14 && legal.callAmount > 0) return { kind: "fold", expectedRevision };
  if (chance > 0.985 && legal.canAllIn) return { kind: "all_in", expectedRevision };
  if (chance < 0.8 || !legal.canRaise) return { kind: "check_call", expectedRevision };
  const raiseTo = Math.round(legal.minRaiseTo + random() ** 3 * (legal.maxRaiseTo - legal.minRaiseTo));
  return { kind: "raise", raiseTo, expectedRevision };
}

/** What the table does for somebody who has left. */
function checkOrFold({ legalActions: legal, decisionRevision: expectedRevision }) {
  return { kind: legal.callAmount > 0 ? "fold" : "check_call", expectedRevision };
}

test("la página presenta al bot como el motor de escritorio", async () => {
  assert.deepEqual({ value: published }, await onServer("/api/models/onnx"));
});

test(`${TOURNAMENTS} torneos salen iguales, jugada por jugada`, async (context) => {
  const names = ["Ana", "Luis", "Eva", "Teo", "Mar", "Leo"];
  let decisions = 0;
  let refusals = 0;
  for (let index = 0; index < TOURNAMENTS; index += 1) {
    // In some of them the people leave after so many hands, and the bot may notice it.
    const [people, leave = Infinity] = [[1], [1, 10], [2], [3, 10], [6], [0]][index % 6];
    const seed = BigInt.asUintN(64, BigInt(index) * 0x9e3779b97f4a7c15n + 77n);
    const request = JSON.stringify({
      mode: people ? "human" : "auto",
      agent: index % 5 === 4 ? "baseline" : "trained",
      players: people ? names.slice(0, people) : undefined,
    }).replace(/}$/, `,"seed":${seed}}`);
    let { value: game } = await onServer("/api/tournaments", request);
    const id = game.tournamentId;
    assert.deepEqual(onPage("create", id, request), { value: game });
    while (!game.completed) {
      const action = JSON.stringify((game.handIndex > leave ? checkOrFold : chooseAction)(game));
      const answer = await onServer(`/api/tournaments/${id}/actions`, action);
      assert.deepEqual(onPage("act", id, action), answer, `torneo ${index}, jugada ${game.decisionRevision}`);
      decisions += 1;
      if (answer.refusal) refusals += 1;
      else game = answer.value;
    }
    assert.deepEqual(onPage("get", id), await onServer(`/api/tournaments/${id}`));
  }
  context.diagnostic(`${decisions} jugadas de personas; las dos partes rechazaron las mismas ${refusals}`);
});

test("una mesa que no se admite recibe la misma explicación", async () => {
  const request = '{"mode":"human","agent":"trained","seed":1,"players":["Vega"]}';
  const answer = await onServer("/api/tournaments", request);
  assert.equal(answer.refusal.code, "invalid_players");
  assert.deepEqual(onPage("create", "mesa", request), answer);
});

test("la prueba rápida da los mismos resultados", async () => {
  for (const agent of ["trained", "baseline"]) {
    const request = JSON.stringify({ agent, tournaments: 100, seed: 20260817, bootstrapIterations: 2000 });
    const { value: there } = await onServer("/api/evaluations", request);
    const { value: here } = onPage("evaluate", null, request);
    assert.deepEqual({ ...here, evaluationId: there.evaluationId }, there);
  }
});
