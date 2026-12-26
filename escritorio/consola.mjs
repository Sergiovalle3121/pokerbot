// El teclado y la pantalla. Conecta la charla con la ventana de Windows y le pone color.
import { createInterface } from "node:readline";
import { setTimeout as espera } from "node:timers/promises";
import { Charla } from "./charla.mjs";
import { Disco } from "./disco.mjs";
import { cargarBot } from "./nucleo.mjs";

const AMARILLO = "\x1b[93m", ROJO = "\x1b[91m", NORMAL = "\x1b[0m";
/** De color, solo la jugada y los avisos. Nada depende de él. */
function pintar(linea) {
  const color = linea.startsWith(">>") ? AMARILLO : /^ *(?:Ojo|CUIDADO)/.test(linea) ? ROJO : null;
  return color ? `${color}${linea}${NORMAL}` : linea;
}

/** Carga el bot y devuelve cómo empezar. */
export function preparar() {
  const semilla = process.env.BOT_DE_POKER_SEMILLA ? Number(process.env.BOT_DE_POKER_SEMILLA) : undefined; // para las pruebas
  const charla = new Charla({ bot: cargarBot(), disco: new Disco(), semilla });
  return () => charlar(charla);
}

async function charlar(charla) {
  const { stdin, stdout } = process, conColor = stdout.isTTY && !process.env.NO_COLOR;
  const di = (lineas) => { for (const linea of lineas) stdout.write(`${conColor ? pintar(linea) : linea}\n`); };
  const teclado = createInterface({ input: stdin, terminal: false });
  // Ctrl+C no cierra a media mano: es también la tecla de copiar.
  process.on("SIGINT", () => stdout.write(`\nPara cerrar, escribe fin.\n${charla.indicador()}`));
  di(charla.abrir());
  stdout.write(charla.indicador());
  for await (const linea of teclado) {
    if (!stdin.isTTY) stdout.write(`${linea}\n`); // si el texto viene de un archivo, que se vea
    di(charla.entrada(linea));
    if (charla.cerrada) break;
    stdout.write(charla.indicador());
  }
  teclado.close();
  if (!charla.cerrada) stdout.write("\n");
  else if (stdout.isTTY) await espera(2000); // que dé tiempo a leer lo último
}
