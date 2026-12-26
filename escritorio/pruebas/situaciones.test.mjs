// Lo que puede pasar en una mesa, escrito como lo escribiría el dueño, y lo que tiene que contestar el programa.
import assert from "node:assert/strict";
import { test } from "node:test";
import { leerOrden, ORDENES } from "../lengua.mjs";
import { ORDEN } from "../ordenes.mjs";
import { CINCO, Sesion } from "./aparato.mjs";

const mesa = (nombres, fichas = "1500", resto = ["", "", "", ""]) => Sesion.mesa([nombres, fichas, ...resto]);
const cinco = () => Sesion.mesa(CINCO);
/** No se apunta, y la explicación contiene ese texto. */
function rechaza(sesion, linea, porque) {
  const antes = JSON.stringify(sesion.ventana.guardar()), [dice, ...mas] = sesion.escribe(linea);
  assert.match(dice, /^No apunté nada\. /, `«${linea}» se apuntó: ${dice}`);
  assert.ok(dice.includes(porque), `«${linea}»: ${dice}`);
  assert.deepEqual(mas, []);
  assert.equal(JSON.stringify(sesion.ventana.guardar()), antes);
}
const fichas = (sesion) => Object.fromEntries(sesion.ventana.s.asientos.filter(Boolean).map((a) => [a.nombre, a.fichas]));

// --- Leer ------------------------------------------------------------------------------------------

test("un nombre que empieza como una carta no es una carta", () => {
  const t = mesa("jesus karla ana");
  t.escribe("ac jc v", "", "v v", "jp 7d 2t");
  assert.deepEqual(t.escribe("jes 60"), ["Jesus apuesta 60"]);
  assert.deepEqual(t.escribe("u", "jesus v"), ["Jesus pasa"]);
});

test("nombre y apellido, y con acentos", () => {
  const t = mesa("José Luis, María y Pepe");
  t.escribe("AC JC PEPE SUBE A 60", "");
  assert.deepEqual(t.escribe("josé luis p"), ["José Luis se retira"]);
  assert.deepEqual(t.escribe("María v"), ["María iguala 60"]);
});

test("«10 p» son 10 fichas y uno que pasa; «10p» es una carta", () => {
  const t = mesa("ana beto caro", "1500", ["5 10", "", "", "caro"]);
  t.escribe("ac jc v v", "", "v", "jp 7d 2t");
  assert.match(t.escribe("10 p")[0], /^Tú apuestas 10 .* · Ana se retira$/);
  t.escribe("u", "p", "p p p");
  assert.match(t.escribe("10p")[0], /^Turn: J♠ 7♦ 2♣ 10♠/);
});

test("quién va con todo", () => {
  const t = cinco();
  assert.deepEqual(t.escribe("ac jc be60 el resto no va").slice(1, 2), ["Beto sube a 60 · Caro y Dani se retiran"]);
  t.escribe("u");
  assert.deepEqual(t.escribe("ac jc be va all in").slice(1), ["Beto va con todo: 1,200"]);
  t.escribe("u");
  assert.deepEqual(t.escribe("ac jc be60 ca iguala 60").slice(1), ["Beto sube a 60 · Caro iguala 60"]);
  assert.equal(t.pregunta, "Dani> ");
  t.escribe("u");
  rechaza(t, "ac jc be 300 con todo", "Si Beto puso 300 y eran todas: be t300. Si fue el siguiente: be 300 t.");
  rechaza(t, "ac jc be60 ca iguala 60 con todo", "Si Caro tenía 60: ca t60. Si fue el siguiente: ca v t.");
  assert.deepEqual(t.escribe("ac jc be 1200 con todo").slice(1), ["Beto va con todo: 1,200"]);
  assert.deepEqual(t.escribe("ca iguala 430 con todo"), ["Caro iguala 430 con todo (corrijo: le quedaban 430, no 1,500)"]);
});

test("lo que se puede entender de dos formas no se adivina", () => {
  const t = cinco();
  t.escribe("ac jc be60");
  rechaza(t, "paga dani", "Escribe el nombre delante: da v.");
  rechaza(t, "p120", "Si Caro puso 120: ca 120. Si pasó y el siguiente puso 120: ca p 120.");
  rechaza(t, "v120", "No está claro: hay que igualar 60. Si Caro iguala: ca v. Si puso 120: ca 120.");
  rechaza(t, "ca iguala y sube a 180", "escribe solo a cuánto: ca 120.");
  rechaza(t, "9p", "Si son 9 fichas, sepáralo: ca 9 p.");
  rechaza(t, "50", "50 es menos que los 60 que hay que igualar. Si son 50 más: ca +50. Si iguala: ca v. Si fue con todo: ca t50.");
  rechaza(t, "60.5", "aquí van fichas enteras");
  rechaza(t, "99999999999", "no tantas");
  rechaza(t, "be v", "Beto ya había hablado en esta ronda.");
  rechaza(t, "ca y da v", "No entiendo qué hizo Caro: «y da v». Uno por uno, por ejemplo: ca v, o ca 60.");
  rechaza(t, "\u0007v", "tecla rara");
  assert.deepEqual(t.escribe("paga caro"), ["Caro iguala 60"]);
});

test("«tp» puede ser el diez de picas o dos jugadas", () => {
  const t = cinco();
  t.escribe("ac jc be60 .", "", "v", "jp 7d 2t", "p");
  rechaza(t, "tp", "Escribe 10p, o t p.");
  assert.match(t.escribe("t p")[0], /^Ana va con todo: 1,940 · Beto se retira$/);
});

test("«as t» puede ser una carta, o una carta y alguien con todo", () => {
  const t = cinco();
  rechaza(t, "kc as t", "Escribe at, o ap t.");
  t.escribe("ac jc be60 .", "", "v");
  rechaza(t, "jp 7d as t", "Escribe at, o ap t.");
  t.escribe("jp 7d 2t", "p", "p p");
  rechaza(t, "as t", "Escribe at, o ap t.");
  assert.match(t.escribe("as de t")[0], /^Turn: J♠ 7♦ 2♣ A♣/);
  t.escribe("u");
  assert.match(t.escribe("as")[0], /^Turn: J♠ 7♦ 2♣ A♠/); // a la inglesa
});

test("cantidades", () => {
  const t = cinco();
  const primera = (linea) => { const dice = t.escribe(`ac jc be ${linea}`)[1]; t.escribe("u"); return dice; };
  for (const linea of ["60", "sube a 60", "sube 60", "pone 60 fichas", "+40", "40 mas", "sube 40 más", "apuesta 60"]) assert.equal(primera(linea), "Beto sube a 60", linea);
  assert.equal(primera("1,100"), "Beto sube a 1,100");
  assert.equal(primera("1.100"), "Beto sube a 1,100");
  assert.equal(primera("medio bote"), "Beto sube a 50 (más o menos)");
  assert.equal(primera("bote"), "Beto sube a 70 (más o menos)");
  assert.equal(primera("3/4 bote"), "Beto sube a 60 (más o menos)");
  assert.equal(primera("30"), "Beto sube a 30 (la subida mínima era a 40; lo apunto igual)");
  assert.equal(primera("v"), "Beto iguala 20");
  assert.equal(primera("20"), "Beto iguala 20");
});

test("cero es pasar, y retirarse gratis se dice", () => {
  const t = cinco();
  t.escribe("ac jc .", "");
  assert.deepEqual(t.escribe("0"), ["Ana pasa"]);
  t.escribe("jp 7d 2t", "p");
  assert.match(t.escribe("no va")[0], /^Ana se retira \(podía pasar gratis\)$/);
});

test("lo que sigue a la respuesta de una pregunta también se lee", () => {
  const t = cinco();
  t.escribe("ac jc be?");
  assert.deepEqual(t.escribe("60 ca v da p").slice(0, 1), ["Beto sube a 70 · Caro iguala 70 · Dani se retira"]);
  t.escribe("u 2", "ac jc be p ca p", "da? .");
  assert.equal(t.pregunta, "¿Cuánto tendrías que poner tú para igualar a Dani? (Enter = ni idea)> ");
  rechaza(t, "xx", "Espero un número, o Enter. Para quitarlo: u.");
  assert.match(t.escribe("mesa")[0], /^yo {2}Tú/); // mirar sí se puede
  assert.match(t.escribe("")[0], /^Dani sube a 50 \(no lo viste: pongo medio bote\)$/);
  assert.equal(t.pregunta, "Tú (Enter = hecho)> ");
});

test("más de lo que creía que tenía", () => {
  const t = cinco();
  t.escribe("ac jc be1500 .");
  assert.equal(t.pregunta, "Creía que Beto llegaba a 1,200. ¿Fue con todo? (Enter = sí; si no, cuántas le quedan)> ");
  rechaza(t, "no", "¿cuántas le quedan?");
  assert.equal(t.escribe("500")[0], "Beto sube a 1,500 (le quedan 500) · Caro y Dani se retiran");
  t.escribe("u");
  assert.equal(t.escribe("")[0], "Beto va con todo: 1,500 (corrijo: le quedaban 1,500, no 1,200) · Caro y Dani se retiran");
  rechaza(t, "2000", "Tú llegas a 1,500 como mucho. Si tienes más, corrige antes: fichas yo y las que te quedan.");
});

test("la c, a la española o a la inglesa", () => {
  const t = cinco();
  rechaza(t, "ac kh", "¿La c es de corazones, o de clubs (tréboles)?");
  t.escribe("palos ingles");
  assert.deepEqual(t.escribe("ac kh"), ["Tus cartas: A♣ as de tréboles · K♥ rey de corazones"]);
  t.escribe("u", "palos español");
  assert.deepEqual(t.escribe("As de corazones, rey de tréboles"), ["Tus cartas: A♥ as de corazones · K♣ rey de tréboles"]);
  t.escribe("u");
  assert.deepEqual(t.escribe("A♠️ 10♦"), ["Tus cartas: A♠ as de picas · 10♦ diez de diamantes"]);
  t.escribe("u");
  assert.deepEqual(t.escribe("mis cartas: acjc"), ["Tus cartas: A♥ as de corazones · J♥ jota de corazones"]);
  t.escribe("u");
  rechaza(t, "ac ac", "Las dos cartas son la misma");
  t.escribe("ac jc .", "", "v");
  rechaza(t, "ac 7d 2t", "Hay una carta repetida");
});

test("las cartas de la mesa, a su tiempo", () => {
  const t = cinco();
  t.escribe("ac jc be60 .", "");
  rechaza(t, "jp 7d 2t", "Falta saber si Ana pagó los 60. Escribe quién pagó (an v), o un punto si nadie.");
  t.escribe("v");
  rechaza(t, "jp 7d", "El flop son tres cartas y leo 2.");
  rechaza(t, "v", "Primero, las tres cartas del flop.");
  assert.match(t.escribe("flop: jp 7d 2t")[0], /^Flop: J♠ 7♦ 2♣/);
  rechaza(t, "9c", "Antes te toca a ti: Enter = hiciste lo que te dije; si no, p, v o una cantidad.");
  t.escribe("p");
  // Si nadie apostó, llega la carta y es que pasaron todos.
  assert.deepEqual(t.escribe("9c").slice(0, 2), ["Ana y Beto pasan", "Turn: J♠ 7♦ 2♣ 9♥ · bote 180"]);
});

// --- Cuando ya no estoy en la mano -------------------------------------------------------------------

test("me retiro y sigo apuntando, con las cartas de la mesa o sin ellas", () => {
  const t = cinco();
  t.escribe("9t4d be60 .", "", "v");
  assert.deepEqual(t.escribe("jp 7d 2t"), ["Flop: J♠ 7♦ 2♣ · bote 130"]);
  t.escribe("p", "100", "v");
  assert.deepEqual(t.escribe("9c"), ["Turn: J♠ 7♦ 2♣ 9♥ · bote 330"]);
  rechaza(t, "ac kc 2d", "Como ya no estás en esta mano, esas cartas no hacen falta.");
  t.escribe(".", ".");
  assert.equal(t.pregunta, "¿Quién ganó los 330?> ");
  rechaza(t, "ac kc 2d", "Esas cartas ya no hacen falta: solo dime quién ganó.");
  assert.equal(t.escribe("gano ana")[0], "Tú 1,490 (−10) · Ana 2,170 (+170) · Beto 1,040 (−160)");
});

test("«gano» corrige la mano de antes, aunque ya haya empezado la siguiente", () => {
  const t = cinco();
  t.escribe("9t4d be60 .", "");
  assert.deepEqual(t.escribe("kdkc")[0], "Mano 1 sin terminar: supongo que ganó Beto (90). Si no: gano y el nombre.");
  assert.deepEqual(t.escribe("gano ana"), ["Apuntado: ganó Ana los 90."]);
  assert.deepEqual(fichas(t), { Yo: 1490, Ana: 2060, Beto: 1120, Caro: 1500, Dani: 1800 }); // las ciegas de la mano 2 ya están puestas
  rechaza(t, "gano beto", "Todavía estás en esta mano.");
  t.escribe("borra");
  assert.deepEqual(fichas(t), { Yo: 1490, Ana: 2070, Beto: 1140, Caro: 1500, Dani: 1800 });
  rechaza(t, "gano beto", "La última mano ya tiene ganador.");
  t.escribe("u 2");
  rechaza(t, "gano caro", "Caro no seguía en esa mano. Seguían Ana y Beto.");
  assert.deepEqual(t.escribe("gano ana y beto"), ["Apuntado: ganaron Ana y Beto los 90."]);
});

test("sin terminar, se supone que ganó el último que subió", () => {
  const t = cinco();
  t.escribe("9t4d be60 ca180 da p", "p", "p v");
  assert.equal(t.escribe("kdkc")[0], "Mano 1 sin terminar: supongo que ganó Caro (390). Si no: gano y el nombre.");
  // Si después corrige las fichas de alguien que estaba, «gano» ya no puede tocarlas.
  t.escribe("borra", "fichas beto 1020");
  rechaza(t, "gano beto", "La última mano ya tiene ganador.");
});

test("sin estar en la mano, «tp» también se pregunta", () => {
  const t = cinco();
  t.escribe("9t4d be60 .", "", "v", "jp 7d 2t", "p p");
  assert.equal(t.pregunta, "Tus cartas (o sigue: Ana)> ");
  rechaza(t, "tp", "puede ser el 10 de picas o dos jugadas. Escribe 10p, o t p.");
  assert.deepEqual(t.escribe("10p"), ["Turn: J♠ 7♦ 2♣ 10♠ · bote 130"]);
});

test("en una mano sin acabar, los botes laterales se reparten bien", () => {
  const t = Sesion.mesa(["ana beto caro dani", "1500 2000 1200 300 1800", "", "", "", "dani"]);
  // Caro va con todo por 300, Dani y Ana la siguen, y Dani apuesta 500 más. Yo me retiré.
  t.escribe("9t4d be p ca t da v p an v", "jp 7d 2t an p da 500");
  assert.equal(t.escribe("kdkc")[0], "Mano 1 sin terminar: supongo que ganó Dani (1,410). Si no: gano y el nombre.");
  assert.deepEqual([fichas(t).Caro, fichas(t).Dani], [0, 2410]);
  // Ganó Caro: solo el bote en que estaba. Lo que Dani puso de más vuelve a Dani.
  assert.deepEqual(t.escribe("u", "gano caro")[0], "Mano 1: ganó Caro (1,410 que yo sepa).");
  assert.deepEqual(fichas(t), { Yo: 1490, Ana: 1700, Beto: 1200, Caro: 910, Dani: 1500 });
});

test("al acabar: empate, perdí, y a quién no se puede nombrar", () => {
  const t = Sesion.mesa(["ana beto", "500 500 1000", "", "", "", "beto"]);
  t.escribe("ac jc beto p t ana v");
  rechaza(t, "beto", "Beto no estaba en ese bote. Estaban tú y Ana.");
  rechaza(t, "", "Tú estabas en ese bote: dime quién ganó");
  rechaza(t, "kdkc", "Primero dime quién ganó la mano de antes");
  assert.equal(t.escribe("empate")[0], "Todos quedan como estaban.");
  t.escribe("u");
  assert.equal(t.escribe("gané")[0], "Tú 1,000 (+500) · Ana 0 (−500)");
  t.escribe("u");
  assert.deepEqual(t.escribe("perdí").slice(-1), ["Te quedaste sin fichas: acabas en el lugar 3."]);
  assert.equal(t.pregunta, "nueva o fin> ");
});

test("las fichas a ojo llevan ~, y quien se queda a cero tiene cero", () => {
  const t = Sesion.mesa(["ana beto caro", "1000 500 500 500", "", "", "", "caro"]);
  t.escribe("9t4d be v ca v", "", "p", "ac ap");
  assert.deepEqual(t.escribe("mesa").map((l) => /~/.test(l)), [false, true, true, true]);
  t.escribe("borra", "ac ap ca p t an v be p");
  assert.equal(t.escribe("yo")[0], "Tú 1,560 (+570) · Ana 0 (−550) · Beto ~460 (−20)");
});

test("ganar el torneo", () => {
  const t = mesa("ana", "500", ["", "uno", "", ""]);
  t.escribe("ac jc t an v");
  assert.deepEqual(t.escribe("yo"), ["Tú 1,000 (+500) · Ana 0 (−500)", "Ana se queda sin fichas: fuera del torneo.", "Se acabó: ganaste tú."]);
  assert.equal(t.pregunta, "nueva o fin> ");
  rechaza(t, "ac jc", "Se acabó: ganaste tú.");
  assert.equal(t.escribe("u").at(-1), "Quitado: «yo»."); // y si no era así, se quita
});

// --- Las órdenes -------------------------------------------------------------------------------------

test("cada orden tiene quien la atienda", () => {
  for (const orden of ORDENES) assert.ok(orden === "u" || typeof ORDEN[orden] === "function", orden);
  assert.deepEqual(leerOrden("gane"), ["gano", "yo"]);
  assert.deepEqual(leerOrden("por que"), ["porque", ""]);
  assert.equal(leerOrden("mesalina v"), null);
});

test("borrar la mano conserva lo que se pidió para ella", () => {
  const t = cinco();
  t.escribe("reparte be", "ciegas 20 40", "ac jc");
  assert.deepEqual(t.escribe("borra"), ["Mano borrada.", "Mano 1 · ciegas 20/40 · reparte Beto · chica Caro, grande Dani"]);
  t.escribe("ac jc", "premios 50 30 20", "ciegas 25 50", "borra");
  assert.deepEqual(t.ventana.mesa.guardar().premios, [50, 30, 20]);
  assert.equal(t.escribe("ac jc", "v", "reparte ca")[0], "No apunté nada. Ya hay jugadas en esta mano: quítala con «borra» y vuelve a empezarla.");
});

test("llega alguien, y el que reparte sigue siendo el mismo", () => {
  const t = cinco();
  t.escribe("reparte be");
  assert.deepEqual(t.escribe("llega Eva María 1,500 detrás de Ana"), ["Eva María (ev) entra con 1,500, entre Ana y Beto.", "Mano 1 · ciegas 10/20 · reparte Beto · chica Caro, grande Dani"]);
  rechaza(t, "llega fer 900 detras de be", "Ya son 6");
  rechaza(t, "llega fer", "Escribe nombre, fichas y detrás de quién se sienta");
  t.escribe("adios eva");
  rechaza(t, "llega ana 900 detras de be", "Ya hay alguien que se llama Ana.");
  rechaza(t, "llega rey 900 detras de be", "no me sirve de nombre");
  assert.deepEqual(t.escribe("llega Bea 900 a la izquierda de mí").slice(0, 2), ["Bea (bea) entra con 900, entre tú y Ana.", "Cambian los nombres cortos: beto (Beto)."]);
});

test("se va quien iba a repartir", () => {
  const t = cinco();
  assert.equal(t.escribe("adios dani").at(-1), "Mano 1 · ciegas 10/20 · repartes tú · chica Ana, grande Beto");
  t.escribe("reparte be");
  assert.equal(t.escribe("adios beto").at(-1), "Mano 1 · ciegas 10/20 · reparte Caro · chica tú, grande Ana");
  t.escribe("ac jc");
  rechaza(t, "adios ana", "entre mano y mano");
  rechaza(t, "adios yo", "escribe fin");
  rechaza(t, "adios", "¿Quién se va?");
});

test("corregir fichas", () => {
  const t = cinco();
  rechaza(t, "fichas 1200", "Si son las tuyas: fichas yo 1200.");
  rechaza(t, "fichas beto", "¿Cuántas fichas tiene Beto?");
  assert.deepEqual(t.escribe("fichas beto tiene 1000 y caro 1,700").slice(0, 2), ["Apuntado: Beto 1,000, Caro 1,700.", "Suman 8,000: cuadra."]);
  assert.equal(t.escribe("fichas yo 1400")[1], "Ojo: suman 7,900 y deberían ser 8,000 (faltan 100).");
  t.escribe("u", "ac jc be60");
  t.escribe("fichas be 1100"); // las que le quedan detrás
  assert.equal(fichas(t).Beto, 1100);
  t.escribe("borra");
  assert.equal(fichas(t).Beto, 1160); // sin la mano, también las que había puesto
});

test("las ciegas: solas, a mano y por minutos", () => {
  const t = mesa("ana beto", "1500", ["", "", "2 manos", ""]);
  t.escribe("ac jc p an p");
  assert.deepEqual(t.escribe("ac jc an p be p").slice(-2), ["Suben las ciegas: 15/30.", "Mano 3 · ciegas 15/30 · reparte Beto · chica tú, grande Ana"]);
  assert.equal(t.escribe("suben")[0], "Ciegas 25/50 desde esta mano.");
  assert.equal(t.escribe("suben a 100/200")[0], "Ciegas 100/200 desde esta mano.");
  assert.equal(t.escribe("suben las ciegas")[0], "Ciegas 150/300 desde esta mano.");
  t.escribe("ac jc be v");
  assert.equal(t.escribe("ciegas 200 400")[0], "Ciegas 200/400 desde la próxima mano.");
  assert.equal(t.escribe("borra").at(-1), "Mano 3 · ciegas 200/400 · reparte Beto · chica tú, grande Ana");
  assert.equal(t.escribe("suben cada 20 minutos")[0], "Cada 20 minutos te recuerdo que suban.");
  t.pasan(21);
  assert.equal(t.escribe("reparte ana")[0], "Ya pasaron 20 minutos con estas ciegas. Cuando suban, escribe: suben.");
  rechaza(t, "ciegas 15", "Escribe las dos");
  rechaza(t, "ciegas 40 20", "Primero la chica");
  rechaza(t, "suben mucho", "suben 12 manos");
});

test("el ante", () => {
  const t = cinco();
  assert.deepEqual(t.escribe("ante 5"), ["Ante de 5 por persona desde esta mano.", "Ojo: nunca practiqué con ante. Entro en menos manos de las que debería.", "Mano 1 · ciegas 10/20 y ante 5 · reparte Dani · chica tú, grande Ana"]);
  assert.equal(t.escribe("ac jc", "ante 0").at(-1), "Mano 1 · ciegas 10/20 · reparte Dani · chica tú, grande Ana");
  assert.equal(t.escribe("be v", "ciegas 15 30 5")[0], "Ciegas 15/30 y ante 5 desde la próxima mano.");
});

test("se levantan: en un torneo pagan y pasan; sin torneo no se les reparte", () => {
  const t = cinco();
  t.escribe("levanta caro", "levanta dani");
  assert.equal(t.escribe("ac jc be60")[1], "Beto sube a 60 · Caro y Dani se retiran (no están)");
  rechaza(t, "ca v", "Dijiste que Caro no está. Si ya volvió, escribe antes: vuelve ca.");
  const sin = mesa("ana beto caro", "1000", ["", "sin torneo", "ana"]);
  assert.equal(sin.escribe("levanta ana").at(-1), "Mano 1 · ciegas 10/20 · reparte Beto · chica Caro, grande tú");
  sin.escribe("levanta beto");
  assert.equal(sin.escribe("levanta caro").at(-1), "Falta gente para la próxima mano.");
  rechaza(sin, "ac jc", "Hacen falta por lo menos dos jugadores con fichas.");
  assert.equal(sin.escribe("vuelve ana").at(-1), "Mano 1 · ciegas 10/20 · reparte Ana · chica Ana, grande tú");
  rechaza(sin, "levanta yo", "Si te levantas tú");
});

test("recomprar, y cambiar a sin torneo", () => {
  const t = Sesion.mesa(["ana beto", "500 500 1000", "", "sin torneo", "beto"]);
  t.escribe("ac jc beto p t ana v");
  assert.deepEqual(t.escribe("ana").slice(-1), ["Te quedaste sin fichas. Si recompras: recompra yo 1000."]);
  assert.equal(t.pregunta, "recompra, nueva o fin> ");
  assert.deepEqual(t.escribe("recompra yo 800"), ["Tú: 800 más, 800 en total.", "Mano 2 · ciegas 10/20 · repartes tú · chica Ana, grande Beto"]);
  t.escribe("ac jc");
  rechaza(t, "recompra ana 500", "En mitad de una mano no se puede.");
  rechaza(t, "suben 12 manos", "Sin torneo las ciegas no suben solas.");
  const torneo = cinco();
  assert.equal(torneo.escribe("premios sin torneo")[0], "Ojo: aprendí jugando torneos. Sin torneo a gente normal le gano, pero un experto me ganaría.");
  assert.equal(torneo.escribe("premios uno")[0], "Premios: todo para el primero.");
  rechaza(torneo, "premios 35 65", "premios 65 35");
});

test("una mano suelta no deja rastro en la partida", () => {
  const t = cinco(), antes = JSON.stringify(t.ventana.guardar());
  t.escribe("pregunta 4 900 1500 2000 800 5 10 1 sin torneo");
  assert.equal(t.pantalla.at(-2), "Mano suelta, sin torneo. Hablan en este orden: J1, tú (reparte), J3 (chica), J4 (grande).");
  assert.deepEqual(t.ventana.enOrden().map((i) => t.ventana.s.asientos[i].fichas), [900, 1500, 2000, 800]);
  t.escribe("ac jc p", "p");
  assert.equal(t.pregunta, "fin para volver (o sigue: J3)> ");
  t.escribe("j3 p");
  assert.equal(t.pregunta, "fin para volver, o pregunta> ");
  rechaza(t, "kd kc", "Esta era una mano suelta");
  t.escribe("pregunta 2 1000 10/20 0", "ac jc", "u 2");
  assert.equal(t.pregunta, "fin para volver, o pregunta> ");
  assert.equal(JSON.stringify(t.ventana.guardar()), antes);
  assert.deepEqual(t.escribe("fin"), ["Vuelves a la partida.", "Mano 1 · ciegas 10/20 · reparte Dani · chica tú, grande Ana"]);
  assert.equal(t.escribe("u")[0], "No hay nada más que deshacer.");
  t.escribe("ac jc");
  rechaza(t, "pregunta 6 1500 25/50 2", "Primero acaba la mano que tienes empezada");
});

test("una mano suelta sin partida detrás", () => {
  const t = new Sesion();
  assert.deepEqual(t.escribe("pregunta 7 1500 25/50 2"), ["Solo sé jugar con 6 como mucho. Cuenta solo a los que siguen en la mano."]);
  assert.deepEqual(t.escribe("pregunta 6 1500"), ["Escribe cuántos juegan, sus fichas, las ciegas y cuántos hablan antes que tú: pregunta 6 1500 25/50 2."]);
  assert.equal(t.escribe("pregunta 6 1500 25/50 2").length, 2);
  assert.ok(t.escribe("jpjd j2 150").some((l) => l.startsWith(">> ")));
  assert.deepEqual(t.escribe("fin"), []);
  assert.match(t.pregunta, /^¿Quiénes juegan\?/);
  assert.deepEqual(t.escribe("fin"), ["Hasta luego."]);
});

test("todo lo que sale en la ayuda se puede escribir", () => {
  const t = cinco(), ayuda = t.escribe("ayuda").join("\n");
  assert.ok(ayuda.includes("recompra da 1000") && !ayuda.includes("§"));
  const bien = (...lineas) => {
    const s = cinco();
    for (const linea of lineas) assert.ok(!/^No apunté/.test(s.escribe(linea)[0] ?? ""), `«${linea}»: ${s.pantalla.at(-1)}`);
  };
  for (const jugada of ["da 60", "da v", "da p", "da t", "da ?", "da", "."]) bien("ac 10p", jugada);
  bien("ac 10p .", "", "v", "jp 7d 2t");
  for (const orden of ["mesa", "fichas da 1200", "ciegas 15 30", "suben", "reparte da", "levanta da", "adios da", "llega eva 1500 detras de da", "recompra da 1000", "pregunta 6 1500 25/50 2"]) bien(orden);
  bien("levanta da", "vuelve da");
  bien("ac 10p .", "porque", "u", "ac 10p", "borra");
});
