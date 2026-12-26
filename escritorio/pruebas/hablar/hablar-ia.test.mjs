import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import { PROGRAMA, carpetaNueva, chat, de, mesa } from "./hablar-comun.mjs";
const { IA, buscarIA } = await de("hablar/ia.mjs"), { comprobar } = await de("hablar/comprobar.mjs"), { TODO_LO_FIJO } = await de("hablar/fijos.mjs"), { MODELO } = await de("hablar/ajustes.mjs");
const FALSA = fileURLToPath(new URL("./ia-falsa.mjs", import.meta.url)), dormir = (ms) => new Promise((r) => setTimeout(r, ms));
const vive = (pid) => { try { process.kill(pid, 0); return true; } catch { return false; } }, hasta = async (que, ms = 6000) => { for (const fin = Date.now() + ms; Date.now() < fin; await dormir(50)) if (que()) return true; return false; };
const nueva = (como = [], lo = {}) => new IA({ orden: (p) => [process.execPath, FALSA, String(p), ...como], memoria: () => 5000, tiempos: { despertar: 6000, espera: 6000, contesta: 700, otraVez: 60_000, ...lo.tiempos }, ...("memoria" in lo ? { memoria: lo.memoria } : {}) });
const fija = (texto) => TODO_LO_FIJO.includes(texto);

test("lo que dice la IA pasa si vale, y si no sale una frase hecha", async () => {
  const ia = nueva(), h = chat(mesa(), { ia }), pide = async (q) => (await h.pide(`hola prueba ${q}`)).texto;
  try {
    assert.equal(await pide("bien"), "¡Qué gusto saludarte!");
    assert.equal(await pide("piensa"), "¡Hola, aquí estoy!");
    assert.equal(await pide("turnos"), "Fueron mensajes system y user."); // un solo turno suyo, aunque haya charla de antes
    const larga = await pide("larga"); assert.ok(larga.length <= 200 && larga.split(".").length <= 3, larga);
    assert.ok(!/[<>]/.test(await pide("html")));
    for (const q of ["numeros", "mala", "promesa", "ingles", "vacia", "quinientos", "rota"]) { const r = await h.pide(`hola prueba ${q}`); assert.equal(r.tipo, "otra_cosa", q); assert.ok(fija(r.texto), q); }
    const antes = performance.now(); assert.ok(fija(await pide("tarda"))); assert.ok(performance.now() - antes < 2500);
    assert.equal(ia.estado, "lista");
    // Lo de póker no pasa por la IA.
    assert.match((await h.pide("que es el river")).texto, /quinta/);
  } finally { ia.cerrar(); }
  assert.ok(await hasta(() => !vive(ia.pid)));
});
test("a la segunda", async () => {
  const ia = nueva(), h = chat(mesa(), { ia });
  try { await ia.despertar(); assert.equal((await h.pide("hola prueba segunda")).texto, "Aquí sigo contigo."); } finally { ia.cerrar(); }
});
test("si se cae, el chat sigue y no insiste", async () => {
  const ia = nueva(), h = chat(mesa(), { ia });
  try {
    await ia.despertar(); const { pid } = ia; assert.ok(vive(pid));
    assert.ok(fija((await h.pide("hola prueba caida")).texto)); assert.ok(await hasta(() => ia.estado === "sin")); assert.equal(ia.porque, "se cayó"); assert.equal(vive(pid), false);
    const antes = performance.now(); assert.ok(fija((await h.pide("gracias")).texto)); assert.ok(performance.now() - antes < 300);
    assert.match((await h.pide("como voy")).texto, /1,500/);
  } finally { ia.cerrar(); }
});
test("sin memoria, sin archivo o sin arrancar no se queda nada abierto", async () => {
  const poca = nueva([], { memoria: () => MODELO.libre - 1 }); assert.equal(await poca.despertar(), false); assert.deepEqual([poca.porque, poca.hijo], ["sin memoria", null]);
  const vacia = carpetaNueva(), falta = new IA({ carpetas: [vacia] }); assert.equal(await falta.despertar(), false); assert.equal(falta.porque, "no está");
  mkdirSync(join(vacia, "modelos")); mkdirSync(join(vacia, "programa", "llama-x"), { recursive: true }); writeFileSync(join(vacia, "modelos", MODELO.archivo), ""); assert.equal(buscarIA([vacia]), null);
  writeFileSync(join(vacia, "programa", "llama-x", "llama-server.exe"), ""); assert.ok(buscarIA([carpetaNueva(), vacia]).programa.endsWith("llama-server.exe"));
  const rota = new IA({ carpetas: [vacia], memoria: () => 5000 }); assert.equal(await rota.despertar(), false); assert.equal(rota.porque, "no arranca"); // un programa vacío
  const muere = nueva(["muere-al-abrir"]); assert.equal(await muere.despertar(), false); assert.equal(muere.porque, "no arranca");
  const lenta = nueva(["no-arranca"], { tiempos: { despertar: 1200 } }), va = lenta.despertar(); await dormir(900); const { pid } = lenta; assert.ok(vive(pid)); assert.equal(await va, false); assert.ok(await hasta(() => !vive(pid)));
  assert.ok(fija((await chat(mesa(), { ia: poca }).pide("hola")).texto));
});
test("se duerme sola, se despierta otra vez y se cierra", async () => {
  const ia = nueva([], { tiempos: { sueno: 500 } });
  try {
    await ia.despertar(); const primera = ia.pid; assert.ok(vive(primera));
    assert.ok(await hasta(() => ia.estado === "dormida")); assert.ok(await hasta(() => !vive(primera)));
    assert.equal(await ia.decir("prueba bien"), "¡Qué gusto saludarte!"); const segunda = ia.pid; assert.notEqual(segunda, primera);
    ia.cerrar(); assert.ok(await hasta(() => !vive(segunda))); assert.equal(await ia.despertar(), false);
  } finally { ia.cerrar(); }
});
test("cerrar mientras despierta tampoco deja nada", async () => {
  const ia = nueva(["no-arranca"]), va = ia.despertar(); assert.ok(await hasta(() => ia.pid)); const { pid } = ia; ia.cerrar(); assert.equal(await va, false); assert.ok(await hasta(() => !vive(pid)));
});
test("si matan al bot de golpe, la IA se cierra; y si matan al guardián, también", async () => {
  const guion = `const { IA } = await import(${JSON.stringify(pathToFileURL(join(PROGRAMA, "hablar", "ia.mjs")).href)}); const ia = new IA({ orden: (p) => [process.execPath, ${JSON.stringify(FALSA)}, String(p)], memoria: () => 5000 }); await ia.despertar(); console.log(ia.pid + " " + ia.hijo.pid); setInterval(() => {}, 1000);`;
  const bot = spawn(process.execPath, ["--input-type=module", "-e", guion], { stdio: ["ignore", "pipe", "inherit"], windowsHide: true });
  const [ia, guardian] = String((await once(bot.stdout, "data"))[0]).trim().split(" ").map(Number);
  assert.ok(vive(ia) && vive(guardian)); process.kill(bot.pid, "SIGKILL");
  assert.ok(await hasta(() => !vive(ia))); assert.ok(await hasta(() => !vive(guardian)));
  const otra = nueva(); await otra.despertar(); const { pid } = otra; process.kill(otra.hijo.pid, "SIGKILL"); assert.ok(await hasta(() => !vive(pid))); assert.equal(otra.estado, "sin"); otra.cerrar();
});
test("lo que se tira y lo que no", () => {
  const no = ["Tienes 3 opciones.", "Ganas ocho de cada diez.", "Yo que tú, apostaba todo.", "Con ese rey no hay quien te pare.", "¡Vas a ganar esta noche!", "Te aseguro que ganas.", "Mejor pasa esta mano.", "Tu mano es buena.", "Le gano a cualquier profesional.", "Juega con dinero y te diviertes.", "<script>alert(1)</script>", "Visita www.algo.com", "你好，朋友", "Hello, how are you today my friend?", "Te conviene esperar.", "Deberías subir.", "Rogelio es muy malo.", "Todo bien. Pero retírate ya.", "</think>", "", "...", "<think>hola", null, 7, "¡Ganarás seguro!", "Las cartas te favorecen, sube."];
  for (const t of no) assert.equal(comprobar(t, { nombres: ["Rogelio"] }), null, String(t));
  for (const [t, sale] of [["Respira, todo va a salir bien", "Respira, todo va a salir bien."], ["**Claro que sí** 😄", "Claro que sí."], ["bla</think>De nada, aquí estoy.", "De nada, aquí estoy."], ["Uno. Aquí van más. Y otra más.", "Uno. Aquí van más."], ["Qué bueno que estés aquí. Me gusta mucho pla", "Qué bueno que estés aquí."]]) assert.equal(comprobar(t), sale);
  assert.equal(comprobar("¡Hola! ¿Cómo estás?", { pregunta: "hola" }), "¡Hola! ¿Cómo estás?"); assert.equal(comprobar("¡Hola! Tranquilo, respira.", { pregunta: "qué nervios" }), "Tranquilo, respira.");
  assert.equal(comprobar("Hoy no es tu noche, puras malas...", { pregunta: "hoy no es mi noche, puras malas" }), null); assert.equal(comprobar("¡Feliz Navidad!", { pregunta: "feliz navidad bot" }), "¡Feliz Navidad!");
  assert.equal(comprobar("¡Ando bien contento! Gracias por preguntar.", { pregunta: "ando bien contento" }), "Gracias por preguntar."); assert.equal(comprobar("Aquí estoy para platicar con vos."), null);
  assert.ok(comprobar("Salúdame a Rogelio.", { pregunta: "rogelio dice hola", nombres: ["Rogelio"] }));
});
test("después de caerse, lo vuelve a intentar al rato", async () => {
  const ia = nueva([], { tiempos: { otraVez: 400 } }), h = chat(mesa(), { ia });
  try { await ia.despertar(); await h.pide("hola prueba caida"); assert.ok(await hasta(() => ia.estado === "sin")); await dormir(450); assert.ok(await ia.despertar()); assert.equal((await h.pide("hola prueba bien")).texto, "¡Qué gusto saludarte!"); } finally { ia.cerrar(); }
});
test("mientras contesta no se duerme, aunque tarde más que el sueño", async () => {
  const ia = nueva([], { tiempos: { sueno: 500, contesta: 4000 } });
  try { assert.ok(await ia.despertar()); assert.equal(await ia.decir("prueba lenta"), "¡Qué gusto saludarte!"); assert.ok(await hasta(() => ia.estado === "dormida")); } finally { ia.cerrar(); }
});
