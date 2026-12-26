// Las preguntas del principio: lo que el dueño puede contestar, y lo que se le dice cuando no se entiende.
import assert from "node:assert/strict";
import { test } from "node:test";
import { alAzar } from "./azar.mjs";
import { Sesion } from "./aparato.mjs";

const QUIENES = "¿Quiénes juegan? Sin ti, empezando por tu izquierda> ", FICHAS = "¿Fichas? Un número para todos, o uno por persona y tú primero (1500)> ";
const CIEGAS = "¿Ciegas? (10 20)> ", PREMIOS = "¿Premios? 65 35, uno, sin torneo (65 35)> ", REPARTE = "¿Quién reparte? (tú)> ";
const SUBEN = "¿Cuándo suben las ciegas? 12 manos, 15 min, nunca, yo te aviso (yo te aviso)> ";
/** Se entiende y pasa a la pregunta siguiente. */
function pasa(t, linea, siguiente) {
  assert.deepEqual(t.escribe(linea), [], linea);
  assert.equal(t.pregunta, siguiente, linea);
}
/** No se entiende: lo dice y vuelve a preguntar lo mismo. */
function repite(t, linea, porque) {
  const antes = t.pregunta, dice = t.escribe(linea);
  assert.equal(dice.length, 1, linea);
  assert.ok(dice[0].includes(porque), `«${linea}»: ${dice[0]}`);
  assert.equal(t.pregunta, antes, linea);
}
/** El núcleo guarda la mesa: de ahí se lee lo que de verdad quedó apuntado. */
const guardada = (t) => t.ventana.mesa.guardar();

test("con Enter en todo sale una mesa normal", () => {
  const t = new Sesion();
  assert.deepEqual(t.pantalla, []);
  assert.equal(t.pregunta, QUIENES);
  pasa(t, "ana", FICHAS);
  pasa(t, "", CIEGAS);
  pasa(t, "", PREMIOS);
  pasa(t, "", SUBEN);
  pasa(t, "", REPARTE);
  assert.deepEqual(t.escribe(""), ["Nombres cortos: an (Ana). Suman 3,000 fichas.", "Mano 1 · ciegas 10/20 · repartes tú · chica tú, grande Ana"]);
  assert.deepEqual(guardada(t).premios, [65, 35]);
});

test("los nombres, con comas, con «y», con apellidos y en mayúsculas", () => {
  const nombres = (linea) => {
    const t = Sesion.mesa([linea, "", "", "", "", ""]);
    return t.ventana.gente().slice(1).map((p) => `${p.nombre}:${p.clave}`).join(" ");
  };
  assert.equal(nombres("ana beto caro dani"), "Ana:an Beto:be Caro:ca Dani:da");
  assert.equal(nombres("Ana, Beto y Caro"), "Ana:an Beto:be Caro:ca");
  assert.equal(nombres("José Luis, María José, Ñoño"), "José Luis:jo María José:ma Ñoño:non");
  assert.equal(nombres("ANA MARIO MARTA"), "ANA:an MARIO:mari MARTA:mart");
});

test("nombres que no sirven", () => {
  const t = new Sesion();
  repite(t, "", "Escribe los nombres: ana beto caro dani.");
  repite(t, "yo ana", "Sin ti: escribe solo a los demás");
  repite(t, "ana ana", "Hay dos «Ana»");
  repite(t, "a beto", "no me sirve de nombre");
  repite(t, "66 beto", "no me sirve de nombre");
  repite(t, "rey ana", "no me sirve de nombre");
  repite(t, "mesa ana", "no me sirve de nombre");
  repite(t, "ana beto caro dani eva fer", "Contigo son 7, y solo sé jugar con 6 como mucho.");
  repite(t, "u", "No hay nada más que quitar.");
  assert.equal(t.escribe("ayuda")[0], "Contesta la pregunta; con Enter vale lo que sale entre paréntesis. u vuelve a la pregunta de antes.");
  pasa(t, "ana beto caro dani eva", FICHAS);
});

test("las fichas y las ciegas", () => {
  const t = new Sesion();
  t.escribe("ana beto");
  for (const linea of ["mil", "0", "1500.5", "800,900", "-5", "1500 0 900"]) repite(t, linea, "Solo números enteros y separados por espacios");
  repite(t, "1500 900", "Son 3 personas y leo 2 números. El orden es: tú, Ana, Beto.");
  pasa(t, "1,500 2.000 900", CIEGAS);
  for (const linea of ["10", "x", "10 20 5 1", "10 y 20 y"]) repite(t, linea, "Son dos números: 10 20.");
  repite(t, "20 10", "Primero la chica y después la grande: 10 20.");
  repite(t, "0 0", "Primero la chica y después la grande: 10 20.");
  pasa(t, "25/50/5", PREMIOS);
  t.escribe("", "", "");
  assert.deepEqual([guardada(t).ciegas, guardada(t).ante], [[25, 50], 5]);
  assert.deepEqual(t.ventana.s.asientos.filter(Boolean).map((a) => a.fichas), [1500, 2000, 900]);
  assert.ok(t.pantalla.includes("Ojo: nunca practiqué con ante. Entro en menos manos de las que debería."));
});

test("los premios y cuándo suben las ciegas", () => {
  const con = (premios, suben = "") => { const t = Sesion.mesa(["ana beto caro", "", "", premios, suben, ""]); return [guardada(t), t.ventana.v.reloj]; };
  for (const [linea, premios] of [["", [65, 35]], ["uno", [100]], ["50 30 20", [50, 30, 20]], ["65% 35%", [65, 35]], ["60/40", [60, 40]], ["100", [100]]]) assert.deepEqual(con(linea)[0].premios, premios, linea);
  assert.equal(con("", "12 manos")[0].niveles.manos, 12);
  assert.equal(con("", "12")[0].niveles.manos, 12);
  assert.deepEqual(con("", "15 min")[1], { cada: 15, desde: 0 });
  assert.deepEqual(con("", "cada 20 minutos")[1], { cada: 20, desde: 0 });
  assert.equal(con("", "nunca")[0].niveles, "nunca");
  assert.deepEqual([con("", "yo te aviso")[0].niveles, con("", "yo te aviso")[1]], [null, null]);
  const t = Sesion.mesa(["ana beto", "", ""]);
  for (const linea of ["35 65", "gratis", "0", "65 y pico"]) repite(t, linea, "Escribe cómo se reparten, del primero al último");
  pasa(t, "", SUBEN);
  for (const linea of ["0 min", "0 manos", "luego", "12 dias"]) repite(t, linea, "Escribe 12 manos, 15 min, nunca o yo te aviso.");
});

test("sin torneo no se pregunta cuándo suben, y «u» vuelve a la de antes", () => {
  const t = Sesion.mesa(["ana beto", "", ""]);
  pasa(t, "sin torneo", REPARTE);
  pasa(t, "u", PREMIOS);
  pasa(t, "", SUBEN);
  pasa(t, "", REPARTE);
  pasa(t, "u", SUBEN);
  pasa(t, "u", PREMIOS);
  pasa(t, "u", CIEGAS);
  pasa(t, "u", FICHAS);
  pasa(t, "u", QUIENES);
  t.escribe("caro dani", "1000", "5 10", "sin torneo");
  assert.deepEqual(t.escribe("caro"), [
    "Nombres cortos: ca (Caro), da (Dani). Suman 3,000 fichas.", "Ojo: aprendí jugando torneos. Sin torneo a gente normal le gano, pero un experto me ganaría.",
    "Mano 1 · ciegas 5/10 · reparte Caro · chica Dani, grande tú",
  ]);
});

test("quién reparte", () => {
  const t = Sesion.mesa(["ana andres beto", "", "", "", ""]);
  repite(t, "an", "«an» puede ser más de una persona. Juegan: Ana, Andres, Beto.");
  repite(t, "eva", "No sé quién es «eva». Juegan: Ana, Andres, Beto.");
  repite(t, "beto y ana", "No sé quién es «beto y ana».");
  assert.match(t.escribe("and").at(-1), /reparte Andres · chica Beto, grande tú$/);
});

test("con demasiadas fichas propone otras ciegas", () => {
  const t = Sesion.mesa(["ana beto", "5000", "10 20", "", "", ""]);
  assert.equal(t.pantalla.at(-2), "Ojo: son 250 ciegas por persona, y me va mejor con 100 o menos. Con estas fichas: ciegas 25 50.");
  assert.equal(t.escribe("ciegas 25 50").at(-1), "Mano 1 · ciegas 25/50 · repartes tú · chica Ana, grande Beto");
});

test("nada de lo que se conteste rompe el principio", () => {
  const azar = alAzar(3), COSAS = [
    "", "u", "ayuda", "nueva", "ana", "ana beto", "yo", "1500", "10 20", "10 20 5", "65 35", "uno", "sin torneo", "nunca", "12 manos", "15 min", "yo te aviso", "beto", "0", "-1", "9999999", "99999999999",
    "a", "ana ana", "«»", "😀", "ñ", "pregunta", "pregunta 6 1500 25/50 2", "fin de semana", "10/20", ",", ".", "?", "ac jc", "mesa", "porque", "borra", "\t", "\u0007", "José Luis, Ana", "1e9", "null", "__proto__", "constructor",
  ];
  for (let ronda = 0; ronda < 40; ronda++) {
    const t = new Sesion({ semilla: ronda });
    for (let k = 0; k < 25; k++) {
      for (const dicha of t.escribe(azar.de(COSAS))) assert.ok(typeof dicha === "string" && !/undefined|NaN|\[object|por dentro/.test(dicha), dicha);
      assert.match(t.pregunta, /> $/);
    }
  }
});
