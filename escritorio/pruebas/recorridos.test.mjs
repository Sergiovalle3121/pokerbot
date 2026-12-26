// Los 19 recorridos del diseño, tecla a tecla: tiene que salir el mismo texto. Y otra vez con el programa de verdad.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { CINCO, PROGRAMA, Sesion, carpetaNueva } from "./aparato.mjs";
import { DE_LA_APP } from "./comun.mjs";

const RECORRIDOS = readFileSync(new URL("./recorridos.txt", import.meta.url), "utf8").split(/\r?\n(?=### )/).slice(1).map((trozo) => {
  const [titulo, ...lineas] = trozo.trimEnd().split(/\r?\n/), numero = Number(/\d+/.exec(titulo)[0]);
  // Los que empiezan por las preguntas del principio traen su mesa; los demás, la de siempre.
  const antes = {
    10: [...CINCO.slice(0, 4), "15 min", "dani"], 11: ["ana beto", "3300 3900 300", "50 100", "", "", "ana"],
    14: [...CINCO, "9t4d be60 .", ""], 19: ["ana beto caro", "300 2000 2000 1700", "", "", "", "caro"],
  }[numero] ?? (lineas[0].startsWith("¿Quiénes") ? [] : CINCO);
  return { titulo: titulo.slice(4), numero, lineas, antes, semilla: numero === 16 ? 1 : numero <= 5 || numero === 17 ? 4 : 9 };
});

/** Teclea lo que hay detrás de cada pregunta y comprueba que se ve lo que dice el diseño. */
function recorrer(sesion, { numero, lineas, antes }) {
  let visto = sesion.escribe(...antes), k = 0;
  if (!lineas[0].startsWith(sesion.pregunta)) assert.equal(visto.at(-1), lineas[k++]);
  while (k < lineas.length) {
    assert.ok(lineas[k].startsWith(sesion.pregunta), `el diseño dice «${lineas[k]}» y se pregunta «${sesion.pregunta}»`);
    visto = sesion.escribe(lineas[k].slice(sesion.pregunta.length));
    assert.deepEqual(visto, lineas.slice(k + 1, k + 1 + visto.length));
    k += 1 + visto.length;
    if (numero === 10) sesion.pasan(16);
  }
}

test("están los 19", () => assert.deepEqual([...new Set(RECORRIDOS.map((r) => r.numero))], Array.from({ length: 19 }, (_, k) => k + 1)));
for (const recorrido of RECORRIDOS) test(recorrido.titulo, () => recorrer(new Sesion({ semilla: recorrido.semilla }), recorrido));

for (const semilla of [4, 9, 1]) test(`por el teclado del programa, con la semilla ${semilla}`, () => {
  const sesion = new Sesion({ semilla });
  // El 10 necesita que pase un cuarto de hora: ese no se puede aquí.
  for (const recorrido of RECORRIDOS.filter((r) => r.semilla === semilla && r.numero !== 10)) {
    if (sesion.tecleado.length > 0) sesion.escribe("nueva");
    recorrer(sesion, recorrido);
  }
  sesion.escribe(...(sesion.charla.partida?.ventana.fuera ? ["fin", "fin"] : ["fin"]));
  const { stdout, stderr, status } = spawnSync(process.execPath, [join(PROGRAMA, "motor.mjs")], {
    input: sesion.tecleado.map((linea) => `${linea}\r\n`).join(""), encoding: "utf8", env: { ...process.env, BOT_DE_POKER_BOT: DE_LA_APP, BOT_DE_POKER_DATOS: carpetaNueva(), BOT_DE_POKER_SEMILLA: String(semilla) },
  });
  assert.equal(stderr, "");
  assert.equal(status, 0);
  assert.deepEqual(stdout.split("\n"), [...sesion.pantalla, ""]);
});
