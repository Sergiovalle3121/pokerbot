import assert from "node:assert/strict";
import { afterEach, beforeEach, test } from "node:test";
import { connectionLost, EngineClient, EngineError } from "../app/engine.ts";

const realFetch = globalThis.fetch;
let requests;
let answers;

beforeEach(() => {
  requests = [];
  answers = {
    "/api/health": () => Response.json({ status: "ok" }),
    "/api/session": () => Response.json({ accessToken: "secreto", websocketProtocol: "bearer.secreto" }),
  };
  globalThis.fetch = async (url, init = {}) => {
    const { pathname } = new URL(url);
    requests.push({ url, path: pathname, headers: init.headers, body: init.body && JSON.parse(init.body) });
    return answers[pathname]();
  };
});
afterEach(() => {
  globalThis.fetch = realFetch;
});

const game = { tournamentId: "a/b", decisionRevision: 9 };

test("cada jugada lleva su revisión y solo una subida lleva cantidad", async () => {
  answers["/api/tournaments/a%2Fb/actions"] = () => Response.json({ ok: true });
  const engine = await EngineClient.connect();
  await engine.act(game, "check_call", 60);
  await engine.act(game, "raise", 60);
  assert.deepEqual(requests.slice(2).map((request) => request.body), [
    { kind: "check_call", expectedRevision: 9 },
    { kind: "raise", expectedRevision: 9, raiseTo: 60 },
  ]);
  for (const request of requests) assert.ok(request.url.startsWith("http://127.0.0.1:3030/"));
  assert.equal(requests.at(-1).headers.authorization, "Bearer secreto");
});

test("una mesa con personas manda sus nombres y una de bots no", async () => {
  answers["/api/tournaments"] = () => Response.json({ ok: true });
  const engine = await EngineClient.connect();
  await engine.create({ people: ["Ana", "Luis"], agent: "trained" });
  await engine.create({ people: [], agent: "baseline" });
  assert.deepEqual(requests.slice(2).map((request) => request.body), [
    { mode: "human", agent: "trained", players: ["Ana", "Luis"] },
    { mode: "auto", agent: "baseline" },
  ]);
});

test("la mesa para amigos se abre, empieza y cierra con el token del dueño", async () => {
  const table = { tableId: "t", phase: "lobby", people: [] };
  answers["/api/friends"] = () => Response.json({ table });
  answers["/api/friends/start"] = () => Response.json({ table: { ...table, phase: "playing" } });
  answers["/api/friends/close"] = () => Response.json({ table: null });
  const engine = await EngineClient.connect();
  assert.deepEqual(await engine.friends.status(), table);
  assert.deepEqual(await engine.friends.open({ people: ["Ana", "Luis"], agent: "trained", turnSeconds: 45 }), table);
  assert.equal((await engine.friends.start()).phase, "playing");
  assert.equal(await engine.friends.close(), null);
  const sent = requests.slice(2);
  assert.deepEqual(sent.map((request) => request.path), ["/api/friends", "/api/friends", "/api/friends/start", "/api/friends/close"]);
  assert.deepEqual(sent[1].body, { players: ["Ana", "Luis"], agent: "trained", turnSeconds: 45 });
  for (const request of sent) {
    assert.ok(request.url.startsWith("http://127.0.0.1:3030/"));
    assert.equal(request.headers.authorization, "Bearer secreto");
  }
});

test("el historial conserva intactas las semillas de 64 bits", async () => {
  const text = '{"replay":{"tournament_seed":18446744073709551615}}';
  answers["/api/tournaments/x/replay"] = () => new Response(text);
  const engine = await EngineClient.connect();
  assert.equal(await engine.replayText("x"), text);
});

test("los fallos distinguen un no del motor de un motor que no responde", async () => {
  const engine = await EngineClient.connect();
  answers["/api/tournaments/x"] = () => Response.json({ error: "No existe.", code: "not_found" }, { status: 404 });
  await assert.rejects(engine.tournament("x"), (error) => (
    error instanceof EngineError && error.message === "No existe." && error.code === "not_found"
  ));
  answers["/api/tournaments/x"] = () => new Response("vacío", { status: 500 });
  await assert.rejects(engine.tournament("x"), { message: "Error HTTP 500", code: "http_error" });
  answers["/api/health"] = () => { throw new TypeError("fetch failed"); };
  await assert.rejects(EngineClient.connect(), { message: "El motor no responde en este equipo.", code: null });
});

test("solo se busca otra vez el motor si se apagó o cambió su token", async () => {
  const engine = await EngineClient.connect();
  const failure = () => engine.tournament("x").then(() => null, (error) => error);
  const answer = (code, status) => () => Response.json({ error: "No.", code }, { status });
  answers["/api/tournaments/x"] = answer("bearer_required", 401);
  assert.equal(connectionLost(await failure()), true);
  answers["/api/tournaments/x"] = () => { throw new TypeError("fetch failed"); };
  assert.equal(connectionLost(await failure()), true);
  answers["/api/tournaments/x"] = answer("not_found", 404);
  assert.equal(connectionLost(await failure()), false);
  assert.equal(connectionLost(new Error("otra cosa")), false);
});
