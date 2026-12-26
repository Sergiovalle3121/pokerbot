// G5: con el chat abierto, Enter nunca pulsa el botón de la mesa. Usa Edge sin ventana (ojo.mjs).
import { test } from "node:test";
import assert from "node:assert/strict";
import { join } from "node:path";
import { mkdirSync, rmSync } from "node:fs";
import { bot, de, SIN_IA } from "./hablar-comun.mjs";
import { HAY_EDGE, abrirOjo, dormir } from "./ojo.mjs";
if (!HAY_EDGE) process.exit(0); // sin Edge no hay página que mirar
test("Enter después de una sugerencia o de tocar una respuesta no mueve la mesa", { skip: process.env.SIN_OJO === "1" }, async () => {
  const { servir } = await de("servidor.mjs"), { Disco } = await de("disco.mjs"), datos = join(import.meta.dirname, `temporal-foco-${process.pid}`);
  mkdirSync(datos, { recursive: true });
  const s = await servir({ bot, disco: new Disco({ carpetas: [datos] }), semilla: 4, ia: { ...SIN_IA, estado: "sin" } }), ojo = await abrirOjo(), foco = () => ojo.js("document.activeElement?.id || document.activeElement?.tagName");
  try {
    await ojo.ir(s.direccion); await ojo.clic("#hablar"); await ojo.clic("Empezar");
    for (const c of "ac kp") await ojo.tecla(c);
    await dormir(400);
    for (let k = 0; k < 8 && !/Te toca/.test(await ojo.js(`document.querySelector(".panel h2")?.textContent`)); k++) await ojo.clic("Se retira");
    for (const [toca, espera] of [["#ideas button", "charla-texto"], ["#dichos .suyo", "charla"]]) {
      await ojo.clic(toca); await dormir(500);
      assert.equal(await foco(), espera);
      const { n } = s.juego;
      await ojo.tecla("Enter"); await dormir(400);
      assert.equal(s.juego.n, n, `Enter tras ${toca}`);
    }
    assert.deepEqual(ojo.errores, []);
  } finally { await ojo.cerrar(); s.cerrar(); await dormir(300); rmSync(datos, { recursive: true, force: true }); }
});
