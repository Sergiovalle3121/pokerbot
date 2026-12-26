// Alguien teclea cosas al azar, con sentido y sin él, y de vez en cuando se va la luz a media escritura. Nunca puede
// fallar por dentro; lo que se rechaza no cambia nada; las fichas ni aparecen ni desaparecen; deshacer deja todo como
// estaba, y al volver a abrir está como en la última línea entera.   SEGUNDOS=60 node --test pruebas/a-ciegas.test.mjs
import assert from "node:assert/strict";
import { readFileSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { Sesion } from "./aparato.mjs";
import { alAzar } from "./azar.mjs";

const SEGUNDOS = Number(process.env.SEGUNDOS ?? 10);
const { r, de, entre, barajar } = alAzar(Number(process.env.SEMILLA ?? 1));
const VALORES = "2 3 4 5 6 7 8 9 10 j q k a".split(" "), PALOS = ["t", "d", "c", "p"];
const TODOS = ["Ana", "Beto", "Caro", "Dani", "Eva"];

/** Todo lo que se guarda, menos de qué es la c: eso va también en ajustes.json, y manda lo último que se dijo. */
const estado = (sesion) => JSON.stringify(sesion.charla.partida.ventana.guardar(), (clave, valor) => (clave === "palos" ? undefined : valor));
const suArchivo = (sesion) => join(sesion.carpeta, "partidas", readdirSync(join(sesion.carpeta, "partidas")).sort().at(-1));

/** Una línea que podría escribir alguien ahora mismo, o que no pega ni con cola. */
function unaLinea(ventana, mazo) {
  const { s } = ventana, reparte = (n) => mazo.splice(0, n).join(de(["", " "]));
  const alguien = () => de(["yo", ...ventana.gente().map((p) => p.clave)]);
  const cuanto = () => String(de([s.minimo ?? 20, 2 * (s.minimo ?? 20), s.maximo ?? 100, s.apuesta ?? 0, 37, 5000, 10 * entre(0, 80)]));
  const hace = () => de(["p", "p", "v", "v", "v", ` ${cuanto()}`, cuanto(), `+${10 * entre(0, 9)}`, "t", `t${cuanto()}`, "?", "no va", "medio bote", "bote", "todo", "iguala", "3/4 bote", "0"]);
  const q = r();
  if (q < 0.04) return de(["u", "u 2", "u 5", "borra", "suben", "ciegas 20 40", `reparte ${alguien()}`, "mesa", "porque"]);
  if (q < 0.09) {
    return de([
      `fichas ${alguien()} ${10 * entre(0, 200)}`, `fichas ${ventana.enOrden().map(() => 10 * entre(1, 200)).join(" ")}`, `levanta ${alguien()}`, `vuelve ${alguien()}`, `adios ${alguien()}`,
      `llega ${de(["fer", "gus", "hugo", "beatriz"])} 900 detras de ${alguien()}`, `recompra ${alguien()} 500`, `gano ${alguien()}`, `gano ${alguien()} y ${alguien()}`, "pregunta 4 1000 10/20 1", "fin de todo", "ante 5",
      "ante 0", "ficha 5", "ayuda", "premios 50 30 20", "premios uno", "premios sin torneo", "premios 65 35", "suben 2 manos", "suben 15 min", "suben nunca", "suben yo te aviso", "ciegas 15 30 5", "ciegas 40 20", "palos español",
    ]);
  }
  if (q < 0.13) return de(["xx", "be", "c", "10", "...", "qwerty", "ac", "tp", "be v ca", "de", "3t 4d 5c 6p", "ac ac", "yo", "\u0007", "¿?", "1.5", "be v an v yo", "99999999999999999999", "gano", "llega", "fichas x"]);
  if (ventana.v.pregunta) return de(["", "", "50", "400", "todo", "50 .", "no se"]);
  if (ventana.fuera && r() < 0.1) return "fin";
  if (s.falta === "mano" || s.falta === "mis cartas") return `${reparte(2)}${de(["", " .", ` ${alguien()} ${hace()}`, ` ${hace()} ${hace()}`])}`;
  if (s.falta === "resultado") return de([alguien(), alguien(), "", `${alguien()} ${alguien()}`, "empate"]);
  if (!ventana.sigo()) return de([reparte(2), `${alguien()} ${hace()}`, ".", "", reparte(s.tablero.length === 0 ? 3 : 1)]);
  if (s.falta === "accion") return s.meToca ? de(["", "", "", hace()]) : de([hace(), hace(), ".", `${alguien()} ${hace()}`, `${hace()} ${hace()}`]);
  return reparte(s.falta === "flop" ? 3 : 1);
}

test("teclear a ciegas, con cortes de luz", (t) => {
  const fin = Date.now() + SEGUNDOS * 1000, cuenta = { noches: 0, lineas: 0, rechazadas: 0, consejos: 0, cortes: 0, deshechas: 0, manos: 0 };
  while (Date.now() < fin) {
    cuenta.noches++;
    const cuantos = entre(1, 5), torneo = r() < 0.7;
    let sesion = Sesion.mesa([TODOS.slice(0, cuantos).join(" "), Array.from({ length: cuantos + 1 }, () => 200 + 10 * entre(0, 250)).join(" "), de(["", "5 10", "25 50 5"]), torneo ? de(["", "uno", "50 30 20"]) : "sin torneo", ...(torneo ? [de(["", "5 manos", "15 min", "nunca"])] : []), de(["", "ana"])], { semilla: cuenta.noches });
    let pila = []; // cómo estaba antes de cada línea que se puede deshacer
    const escritos = [{ estado: estado(sesion), pila }]; // lo que tiene que haber en cada línea del archivo
    let mazo = [];
    for (let k = 0; k < 150 && Date.now() < fin; k++) {
      const { ventana } = sesion.charla.partida;
      if (ventana.s.falta === "mano" || !ventana.sigo() || mazo.length < 9) mazo = barajar(VALORES.flatMap((v) => PALOS.map((p) => v + p)));
      const linea = unaLinea(ventana, mazo), antes = estado(sesion), fotos = ventana.fotos.length, suelta = Boolean(ventana.fuera), torneo_ = ventana.s.torneo, descuadre = ventana.suma() - ventana.v.total;
      const pregunta = sesion.pregunta, dice = sesion.escribe(linea), ahora = estado(sesion), ultimas = () => sesion.pantalla.slice(-20).join("\n");
      cuenta.lineas++;
      if (r() < 0.02) sesion.pasan(entre(1, 20));
      assert.ok(!dice.some((l) => /undefined|NaN|null|\[object|por dentro/.test(l)) && !/undefined|NaN|null/.test(sesion.pregunta), `texto raro con «${linea}»:\n${ultimas()}`);
      if (dice.some((l) => l.startsWith(">>"))) cuenta.consejos++;
      if (dice[0]?.startsWith("No apunté nada")) {
        cuenta.rechazadas++;
        assert.equal(ahora, antes, `rechazó «${linea}» y cambió algo`);
        assert.equal(sesion.pregunta, pregunta);
        assert.equal(ventana.fotos.length, fotos);
      }
      if (suelta || ventana.fuera) {
        assert.equal(ahora, antes, `la mano suelta tocó la partida con «${linea}»`);
        continue;
      }
      const hechas = ventana.fotos.length - fotos;
      assert.ok(hechas === 1 ? ahora !== antes || linea.startsWith("palos") : hechas === 0 ? ahora === antes : true, `«${linea}» cuenta ${hechas} y cambió: ${ahora !== antes}\n${ultimas()}`);
      // Las fichas solo cambian si se corrigen, o si alguien llega, se va o recompra.
      if (torneo_ && ventana.s.torneo && !/^(?:fichas|u|borra|premios|gano)\b/.test(linea) && !/corrijo|le quedan/.test(dice.join())) assert.equal(ventana.suma() - ventana.v.total, descuadre, `fichas de más o de menos con «${linea}»\n${ultimas()}`);
      if (hechas === 1) pila = [...pila, antes];
      if (hechas < 0) {
        cuenta.deshechas++;
        assert.equal(ahora, pila.at(hechas), "deshacer no dejó todo como estaba");
        pila = pila.slice(0, hechas);
      }
      if (hechas !== 0) escritos.push({ estado: ahora, pila });
      if (r() < 0.04) {
        // Se va la luz: el archivo acaba en cualquier letra de lo último que se escribió, y se vuelve a abrir.
        cuenta.cortes++;
        const archivo = suArchivo(sesion), texto = readFileSync(archivo), entero = r() < 0.5, corte = entero ? texto.length : texto.length - entre(1, 300);
        writeFileSync(archivo, texto.subarray(0, corte));
        const otra = new Sesion({ semilla: cuenta.noches, carpeta: sesion.carpeta }), acabada = sesion.charla.partida.acabada;
        otra.hora = sesion.hora;
        if (!otra.charla.oferta) {
          assert.ok(acabada || !entero, `no ofrece seguir:\n${ultimas()}`);
          writeFileSync(archivo, texto);
          continue;
        }
        const alAbrir = otra.escribe("");
        assert.ok(alAbrir.length > 0 || otra.pregunta.length > 0);
        escritos.length = texto.subarray(0, corte).toString().split("\n").filter((l) => { try { return JSON.parse(l); } catch { return false; } }).length;
        ({ pila } = escritos.at(-1));
        assert.equal(estado(otra), escritos.at(-1).estado, "al abrir no está como en la última línea entera");
        assert.equal(otra.ventana.fotos.length, pila.length, "no se puede deshacer lo mismo que antes");
        if (entero) assert.equal(otra.pregunta, sesion.pregunta);
        otra.pantalla.unshift(...sesion.pantalla.slice(-30), "--- se fue la luz ---");
        sesion = otra;
      }
      if (sesion.charla.partida.acabada && r() < 0.2) break;
    }
    cuenta.manos += sesion.ventana.s.numero;
  }
  t.diagnostic(JSON.stringify(cuenta));
  assert.ok(cuenta.consejos > 50 && cuenta.cortes > 5 && cuenta.deshechas > 5, "se probó demasiado poco");
});
