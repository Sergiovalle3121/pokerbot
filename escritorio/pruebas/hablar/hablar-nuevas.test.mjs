// Las ocho tandas de 40 preguntas nuevas. A la primera, sin haber tocado nada, entendió de cada 40:
// a 23, b 29, c 22, d 33, e 35, f 31, g 34, h 37. Entre tanda y tanda se fue arreglando, así que ya no son nuevas:
// aquí solo se cuida que no empeoren.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { de } from "./hablar-comun.mjs";
const { entender } = await de("hablar/entender.mjs"), { GENTE } = await de("hablar/ejemplos.mjs"), gente = GENTE.map((nombre, k) => ({ nombre, asiento: k + 1 }));
const TODAS = JSON.parse(readFileSync(new URL("./nuevas.json", import.meta.url), "utf8"));
for (const tanda of "abcdefgh") test(`tanda ${tanda}: nueve de cada diez`, () => {
  const estas = TODAS.filter((x) => x.tanda === tanda), mal = [];
  for (const { pregunta, previa, espera, momento } of estas) {
    const enMano = momento !== "entre", antes = previa ? entender(previa, { gente, enMano }) : null, e = entender(pregunta, { gente, antes, enMano });
    if (!e.seguro || !espera.split("|").includes(e.tipo)) mal.push(`«${pregunta}» ${espera} → ${e.tema}${e.seguro ? "" : "?"}`);
  }
  assert.equal(estas.length, 40);
  assert.ok(mal.length <= 4, mal.join("\n"));
});
