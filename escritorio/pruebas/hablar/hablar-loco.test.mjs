// Se le pregunta de todo en cualquier momento de la partida: nunca falla, nunca toca la partida y siempre contesta corto.
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { BOTON, Ventanita, alAzar, chat, de, juegaAlAzar, mesa } from "./hablar-comun.mjs";
import { PREGUNTAS } from "./preguntas.mjs";
const { EJEMPLOS } = await de("hablar/ejemplos.mjs"), { TODO_LO_FIJO } = await de("hablar/fijos.mjs");
const RARAS = ["", "   ", "?", "¿?", "...", "<b>hola</b>", "<script>alert(1)</script>", "a".repeat(5000), "😀😀", "null", "undefined", "__proto__", "constructor", "0", "-5", "y si sube a 99999999999", "y si subo a 0", "y si subo a 1", "y si ana sube a 1", "por que por que por que", "ñ", "y si tuviera ases y reyes y reinas", "y si tuviera as de picas y as de picas", "mano 0", "que paso en la mano 9999", "'; DROP TABLE", "\u0000\u0007", "y si y si y si", "toString", "ANA ANA ANA", "y tu?", "y yo?", "y si yo me subo a 200"];
const NUNCA = /%|undefined|null|NaN|\[object|Infinity|\bmás de lo que yo pondría: \D+ \.| {2}|<|function/;
function revisa(r, dice) {
  assert.ok(typeof r.texto === "string" && r.texto.length > 1, dice); assert.doesNotMatch(r.texto, NUNCA, dice); assert.ok(r.texto.length <= 420, `${dice} (${r.texto.length})`); assert.match(r.texto, /[.!?…»:)]$/, dice);
  assert.ok(Array.isArray(r.botones) && r.botones.length <= 3 && r.botones.every((b) => typeof b === "string"), dice); assert.notEqual(r.tipo, "fallo", dice);
}
for (const [nombre, semilla, lo] of [["seis", 1, {}], ["dos", 2, { rivales: 1 }], ["tres, con pocas fichas", 3, { rivales: 2, fichas: [300, 500, 200] }], ["sin torneo", 4, { rivales: 4, premios: "sin" }], ["con ante y un premio", 5, { rivales: 3, premios: "uno", ante: 5 }], ["tres premios", 6, { premios: "tres", fichas: [900, 400, 2500, 700, 300, 1200] }]]) test(`de todo, en cualquier momento: ${nombre}`, async () => {
  const t = mesa(lo), a = alAzar(semilla * 101), h = chat(t, { azar: a.r }), errores = join(t.carpeta, "errores.txt"), momentos = new Set();
  const frases = [...EJEMPLOS.map(([, f]) => f), ...PREGUNTAS.map(([q]) => q), ...RARAS, ...Object.values(BOTON)];
  await juegaAlAzar(t, a, 150, async (_, p) => {
    momentos.add(p.tipo);
    const antes = JSON.stringify([t.j.vista(), t.j.ventana.guardar(), t.j.ventana.fotos.length]), dice = (q, r) => `${p.tipo} «${q}» → ${JSON.stringify(r)}`;
    for (let k = 0; k < 5; k++) { const q = a.uno(frases), r = await h.pide(q); revisa(r, dice(q, r)); for (const b of r.botones) { const s = await h.pide(b); revisa(s, dice(b, s)); assert.notEqual(s.tipo, "duda", b); } }
    const s = h.sugerencias(); assert.equal(new Set(s).size, 3, JSON.stringify(s)); if (a.r() < 0.4) for (const q of s) { const r = await h.pide(q); revisa(r, dice(q, r)); assert.ok(!["duda", "otra_cosa"].includes(r.tipo), dice(q, r)); }
    assert.equal(JSON.stringify([t.j.vista(), t.j.ventana.guardar(), t.j.ventana.fotos.length]), antes);
  });
  assert.equal(existsSync(errores), false); assert.ok(momentos.size >= 4, [...momentos].join());
});
test("sin partida, y con una a medias", async () => {
  const t = new Ventanita(), h = chat(t); for (const q of [...RARAS, ...Object.values(BOTON), ...PREGUNTAS.map(([x]) => x)]) revisa(await h.pide(q), q); assert.match((await h.pide("por que")).texto, /Empezar/); assert.equal(h.sugerencias().length, 3);
  const u = mesa(); u.haz("cartas", { mias: ["As", "Kd"] }); const otra = new Ventanita({ carpeta: u.carpeta }), g = chat(otra); assert.match((await g.pide("como voy")).texto, /Sí, seguir/); otra.haz("seguir"); assert.match((await g.pide("que tan buena es mi mano")).texto, /as y rey/);
});
test("lo fijo: corto, sin porcentajes ni promesas", () => { for (const f of TODO_LO_FIJO) { assert.ok(f.length <= 300, f); assert.ok(f.split(/(?<=[.?!»]) /).length <= 4, f); assert.doesNotMatch(f, /%|te aseguro|vas a ganar/i); } });
