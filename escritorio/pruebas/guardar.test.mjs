// Guardar y volver a abrir: cerrar a media mano, que se vaya la luz, que no se pueda escribir…
import assert from "node:assert/strict";
import { chmodSync, existsSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { Charla } from "../charla.mjs";
import { Disco } from "../disco.mjs";
import { CINCO, Sesion, bot, carpetaNueva } from "./aparato.mjs";

const archivos = (t) => readdirSync(join(t.carpeta, "partidas")).sort().map((f) => join(t.carpeta, "partidas", f));
const estado = (t) => JSON.stringify(t.ventana.guardar());
/** Se cierra la ventana sin más y se abre otra vez, un rato después. */
function abrirOtra(t, minutos = 60) {
  const otra = Object.assign(Object.create(Sesion.prototype), { hora: t.hora + minutos * 60_000, carpeta: t.carpeta, tecleado: [] });
  otra.charla = new Charla({ bot, disco: new Disco({ carpetas: [t.carpeta], ahora: () => otra.hora }), ahora: () => otra.hora, semilla: 4 });
  otra.pantalla = otra.charla.abrir();
  return otra;
}

test("se cierra a media mano y se sigue donde estaba, con el mismo consejo", () => {
  const t = Sesion.mesa(), consejo = t.escribe("ac jc be60 .").slice(2), otra = abrirOtra(t);
  assert.deepEqual(otra.pantalla, []);
  assert.equal(otra.pregunta, "Hay una partida a medias, del 2026-12-25 18:45: mano 1, 5 jugadores. ¿La sigues? (Enter = sí; nueva = otra)> ");
  assert.deepEqual(otra.escribe("quizás"), ["Enter para seguirla, o nueva para empezar otra."]);
  assert.deepEqual(otra.escribe(""), ["Mano 1 · ciegas 10/20 · reparte Dani · chica tú, grande Ana", "Tus cartas: A♥ as de corazones · J♥ jota de corazones", ...consejo]);
  assert.equal(estado(otra), estado(t));
  // También se puede deshacer lo de antes de cerrar.
  assert.equal(otra.escribe("u")[0], "Quitado: «ac jc be60 .».");
  assert.equal(otra.escribe("u")[0], "No hay nada más que deshacer.");
  otra.escribe("ac jc be60 .", "");
  const tercera = abrirOtra(otra);
  assert.match(tercera.pregunta, /del 2026-12-25 18:45: mano 1/); // sigue siendo la misma partida
  assert.equal(archivos(tercera).length, 1);
  assert.deepEqual(tercera.escribe("sí", "u 2").slice(0, 1), ["Quitado: «ac jc be60 .», «Enter»."]);
});

test("se cierra con una pregunta pendiente, o con las cartas en la mesa", () => {
  const t = Sesion.mesa();
  t.escribe("ac jc be1500 ca v da p");
  const otra = abrirOtra(t);
  otra.escribe("");
  assert.equal(otra.pregunta, t.pregunta);
  assert.deepEqual(otra.escribe("300"), t.escribe("300"));
  t.escribe("borra", "ac jc be60 .", "v", "p", "jp 7d 2t");
  const tercera = abrirOtra(t);
  assert.ok(tercera.escribe("").some((l) => l.startsWith("Flop: J♠ 7♦ 2♣ · bote ")));
});

test("al abrir se puede empezar otra, y la de antes no se borra", () => {
  const t = Sesion.mesa();
  t.escribe("ac jc");
  const otra = abrirOtra(t);
  assert.deepEqual(otra.escribe("nueva"), []);
  assert.match(otra.pregunta, /^¿Quiénes juegan\?/);
  otra.escribe("eva", "", "", "", "", "");
  assert.equal(archivos(otra).length, 2);
  assert.match(abrirOtra(otra).pregunta, /mano 1, 2 jugadores/); // se ofrece la última
  // Cerrar sin contestar deja la oferta para la próxima vez.
  const tercera = abrirOtra(otra);
  assert.deepEqual(tercera.escribe("fin"), ["Guardado. Para seguir, abre el programa otra vez."]);
  assert.equal(tercera.charla.cerrada, true);
  assert.match(abrirOtra(tercera).pregunta, /mano 1, 2 jugadores/);
});

test("un torneo acabado ya no se ofrece; sin torneo, sí", () => {
  const acaba = (premios) => {
    const t = Sesion.mesa(premios ? ["ana", "500", "", "", "", ""] : ["ana", "500", "", "sin torneo", ""]);
    t.escribe("ac jc t an v", "yo");
    return t;
  };
  const torneo = acaba(true);
  assert.deepEqual(torneo.escribe("fin"), ["Hasta luego."]);
  assert.match(abrirOtra(torneo).pregunta, /^¿Quiénes juegan\?/);
  assert.match(abrirOtra(acaba(false)).pregunta, /^Hay una partida a medias/);
});

test("se va la luz mientras se escribe en el disco", () => {
  const t = Sesion.mesa();
  t.escribe("ac jc be60 .");
  const antes = estado(t), [archivo] = archivos(t);
  t.escribe("");
  const entero = readFileSync(archivo, "utf8"), ultima = entero.trimEnd().lastIndexOf("\n") + 1;
  writeFileSync(archivo, entero.slice(0, ultima + 200)); // la última línea quedó cortada
  const otra = abrirOtra(t);
  otra.escribe("");
  assert.equal(estado(otra), antes);
  otra.escribe("v"); // lo siguiente no se pega a la línea rota
  const tercera = abrirOtra(otra);
  tercera.escribe("");
  assert.equal(estado(tercera), estado(otra));
  // Un archivo vacío o de basura se salta, y vale el de antes.
  writeFileSync(join(t.carpeta, "partidas", "2027-01-01 00-00-00.jsonl"), "");
  writeFileSync(join(t.carpeta, "partidas", "2027-01-02 00-00-00.jsonl"), '{"n":0}\nbasura\n[]\nnull\n');
  assert.match(abrirOtra(t).pregunta, /del 2026-12-25 18:45/);
});

test("el reloj de las ciegas no corre con el programa cerrado", () => {
  const t = Sesion.mesa([CINCO[0], "", "", "", "15 min", ""]);
  t.pasan(10);
  t.escribe("ac jc ca p da p"); // a los 10 minutos
  const otra = abrirOtra(t, 600);
  otra.escribe("", "borra");
  otra.pasan(4);
  assert.equal(otra.escribe("reparte beto").length, 1);
  otra.pasan(2);
  assert.equal(otra.escribe("reparte caro")[0], "Ya pasaron 15 minutos con estas ciegas. Cuando suban, escribe: suben.");
});

test("si deja de poder guardar, lo dice una vez y se sigue jugando", () => {
  const t = Sesion.mesa(), [archivo] = archivos(t);
  chmodSync(archivo, 0o444);
  try {
    assert.equal(t.escribe("ac jc").at(-1), "Ojo: no puedo guardar. Si cierras, se pierde la partida.");
    assert.ok(!t.escribe("be60 .").some((l) => l.includes("no puedo guardar")));
    assert.deepEqual(t.escribe("nueva", "u").slice(0, 1), ["Vuelves a la partida de antes."]);
    assert.ok(t.pantalla.includes("Otra partida. Para volver a la de antes: u."));
  } finally {
    chmodSync(archivo, 0o666);
  }
  t.escribe("v"); // y si vuelve a poder, guarda con todo lo de en medio
  const otra = abrirOtra(t);
  otra.escribe("");
  assert.equal(estado(otra), estado(t));
});

test("dónde se guarda, y si no hay dónde", () => {
  const carpeta = carpetaNueva(), estorbo = join(carpeta, "archivo"); // una carpeta no puede ir dentro de un archivo
  writeFileSync(estorbo, "");
  assert.equal(new Disco({ carpetas: [join(estorbo, "a"), join(carpeta, "b")] }).carpeta, join(carpeta, "b"));
  const disco = new Disco({ carpetas: [join(estorbo, "a")] });
  assert.equal(disco.carpeta, null);
  const charla = new Charla({ bot, disco });
  assert.deepEqual(charla.abrir(), ["Ojo: no puedo guardar. Si cierras, se pierde la partida."]);
  for (const linea of CINCO) charla.entrada(linea);
  assert.ok(charla.entrada("ac jc be60 .").some((l) => l.startsWith(">> ")));
  assert.deepEqual(charla.entrada("fin"), ["Hasta luego."]);
});

test("una partida de otra versión no se puede abrir, y se dice", () => {
  const t = Sesion.mesa(), [archivo] = archivos(t), apunte = JSON.parse(readFileSync(archivo, "utf8"));
  apunte.estado.mesa.version = 999;
  writeFileSync(archivo, `${JSON.stringify(apunte)}\n`);
  const otra = abrirOtra(t);
  assert.deepEqual(otra.pantalla, ["La partida a medias no la puedo abrir: se guardó con otra versión del programa."]);
  assert.match(otra.pregunta, /^¿Quiénes juegan\?/);
  assert.equal(existsSync(join(t.carpeta, "errores.txt")), false);
});

test("un fallo por dentro no cierra el programa ni cambia nada, y queda escrito", () => {
  const t = Sesion.mesa();
  t.escribe("ac jc");
  const antes = estado(t);
  t.ventana.leer = () => { t.ventana.v.total = -1; throw new TypeError("a propósito"); };
  assert.deepEqual(t.escribe("be60 ."), ["Algo falló por dentro y no apunté nada. Escríbelo de otra forma."]);
  delete t.ventana.leer;
  assert.equal(estado(t), antes);
  const escrito = readFileSync(join(t.carpeta, "errores.txt"), "utf8");
  for (const cosa of ["a propósito", 'Línea: "be60 ."', JSON.stringify(JSON.parse(antes))]) assert.ok(escrito.includes(cosa), cosa.slice(0, 40));
  assert.ok(t.escribe("be60 .").some((l) => l.startsWith(">> ")));
});

test("de qué es la c se recuerda de una partida a otra", () => {
  const t = Sesion.mesa();
  t.escribe("palos ingles");
  const otra = abrirOtra(t);
  otra.escribe("nueva", ...CINCO);
  assert.deepEqual(otra.escribe("ac kh"), ["Tus cartas: A♣ as de tréboles · K♥ rey de corazones"]);
});

test("una mano suelta no se guarda", () => {
  const t = Sesion.mesa(), [archivo] = archivos(t), antes = readFileSync(archivo, "utf8");
  t.escribe("pregunta 6 1500 25/50 2", "ac jc . .");
  assert.equal(readFileSync(archivo, "utf8"), antes);
  assert.deepEqual(abrirOtra(t).escribe(""), ["Mano 1 · ciegas 10/20 · reparte Dani · chica tú, grande Ana"]);
});

test("dos ventanas a la vez sobre la misma partida no la rompen", () => {
  const t = Sesion.mesa(), otra = abrirOtra(t, 0);
  otra.escribe("");
  t.escribe("ac jc");
  otra.escribe("kd kc", "u", "kd kc be60");
  t.escribe("be p");
  const tercera = abrirOtra(t);
  tercera.escribe("");
  assert.equal(estado(tercera), estado(t)); // vale lo último que se escribió, sea de quien sea
});
