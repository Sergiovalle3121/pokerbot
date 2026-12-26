// Leer lo que se escribe, sin partida de por medio: que nada se confunda con otra cosa.
import assert from "node:assert/strict";
import { test } from "node:test";
import { claves, leerCartas, leerJugada, leerNombre, leerNumero, leerOrden, limpiar, pegaDeLosNombres, soloLetras } from "../lengua.mjs";
import { carta } from "../nucleo.mjs";
import { Sesion } from "./aparato.mjs";

const PALOS = { c: ["c", "h", "♥", "♥️", " de corazones", " corazones"], d: ["d", "r", "♦", " de diamantes", " diamantes"], t: ["t", "♣", " de tréboles", " treboles", "♣️"], p: ["p", "e", "s", "♠", " de picas", " picas", " espadas"] };
const VALORES = { A: ["a", "as"], K: ["k", "rey"], Q: ["q", "reina", "dama"], J: ["j", "jota"], T: ["10", "t", "diez"], 9: ["9", "nueve"], 8: ["8", "ocho"], 7: ["7", "siete"], 6: ["6", "seis"], 5: ["5", "cinco"], 4: ["4", "cuatro"], 3: ["3", "tres"], 2: ["2", "dos"] };

test("las 52 cartas, escritas de todas las formas", () => {
  let formas = 0;
  for (const [valor, comoValor] of Object.entries(VALORES)) for (const [palo, comoPalo] of Object.entries(PALOS)) {
    const esta = carta(valor + { c: "h", d: "d", t: "c", p: "s" }[palo]);
    for (const v of comoValor) for (const p of comoPalo) {
      if (v.length > 1 && v !== "10" && !p.startsWith(" ")) continue; // «jotap» no es ninguna carta
      for (const texto of [v + p, (v + p).toUpperCase(), `${v}${p}, 2c`]) {
        formas++;
        assert.equal(leerCartas(limpiar(texto)).cartas[0], esta, texto);
      }
    }
  }
  assert.ok(formas > 900, String(formas));
  assert.equal(leerCartas("kc", { ingles: true }).cartas[0], carta("Kc"));
  assert.equal(leerCartas("kh", { ingles: true }).cartas[0], carta("Kh"));
});

test("ningún nombre de dos o tres letras se confunde con una carta, una jugada o una orden", () => {
  const LETRAS = [..."abcdefghijklmnopqrstuvwxyz"], DOS = LETRAS.flatMap((a) => LETRAS.map((b) => a + b)), nombres = [...DOS, ...DOS.flatMap((a) => LETRAS.map((b) => a + b))].filter((n) => !pegaDeLosNombres([n]));
  for (const nombre of nombres) for (const forma of [" p", " v", " t", " c", " d", "60", " 60", ": p", " pasa", " va", " 9 p", " 10", "?", "."]) {
    const texto = nombre + forma, persona = [{ asiento: 3, limpio: nombre, frase: nombre }];
    for (const pegadas of [false, true]) assert.equal(leerCartas(texto, { pegadas }).cartas.length, 0, texto);
    assert.equal(leerJugada(texto), null, texto);
    assert.equal(leerOrden(texto), null, texto);
    assert.deepEqual(leerNombre(texto, persona), [3, nombre.length], texto);
  }
  assert.ok(nombres.length > 16_000, String(nombres.length));
});

test("Ada pasa: no son el as de diamantes y el as de picas", () => {
  const t = Sesion.mesa(["ana beto ada ade", "", "", "", "", ""]);
  assert.deepEqual(t.escribe("ada p"), ["Ada se retira"]);
  assert.deepEqual(t.escribe("ade 60"), ["Ade sube a 60"]);
  assert.deepEqual(t.escribe("a de p, a de d")[0], "Tus cartas: A♠ as de picas · A♦ as de diamantes");
});

test("el nombre corto es de esa persona y de nadie más", () => {
  for (const mesa of ["ana andres antonio", "beto bea berta", "jesus jesse karla", "ada adela adan", "José-Luis José_Antonio María", "tere teo tita", "cata carla carlos caro"].map((l) => l.split(" "))) {
    const cortos = claves(mesa), gente = mesa.map((n, asiento) => ({ asiento, limpio: soloLetras(n), frase: limpiar(n).replace(/[^a-z0-9 ]/g, "") }));
    cortos.forEach((corto, i) => assert.deepEqual(leerNombre(`${corto} 60`, gente), [i, corto.length], `${corto} en ${mesa}`));
  }
});

test("los números", () => {
  const lee = (texto) => leerNumero(texto)?.[0] ?? null;
  assert.deepEqual(["60", "1500", "1,500", "1.500", "1,234,567", "9999999", "10000000", "60.5", "1.5", "60.", "60 .", "060", "x", ""].map(lee), [60, 1500, 1500, 1500, 1234567, 9999999, null, null, null, 60, 60, 60, null, null]);
});
