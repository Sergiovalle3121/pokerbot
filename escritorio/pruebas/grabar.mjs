// Graba torneos nuevos del motor oficial y los repite en el programa. No hace falta para las pruebas de
// siempre: sirve cuando cambia el bot, o para probar con más partidas.
//   node pruebas/grabar.mjs RUTA/engine.wasm PRIMERA_SEMILLA CUANTOS [archivo.br] [otras]
// Con `otras`, cada torneo es en otra mesa (formatos.mjs): otras fichas, ciegas y premios.
import { writeFileSync } from "node:fs";
import { brotliCompressSync, constants } from "node:zlib";
import { cargarBot } from "../nucleo/modelo.mjs";
import { Cuenta, DE_LA_APP } from "./comun.mjs";
import { FORMATOS } from "./formatos.mjs";
import { abrirMotor, grabar } from "./oficial-motor.mjs";
import { dado, PERSONAS } from "./personas.mjs";
import { leerTorneos, Medidas, repetir } from "./repetir.mjs";

const argumentos = process.argv.slice(2), otras = argumentos.at(-1) === "otras" ? argumentos.pop() : "";
const [ruta, primera, cuantos, archivo] = argumentos;
if (!cuantos) {
  console.log("Uso: node pruebas/grabar.mjs RUTA/engine.wasm PRIMERA_SEMILLA CUANTOS [archivo.br] [otras]");
  process.exit(2);
}
const motores = [];
for (const formato of otras ? Object.values(FORMATOS) : [null]) motores.push(await abrirMotor(ruta, formato));
const estilos = Object.keys(PERSONAS), partes = [];
const empieza = performance.now();
for (let n = 0; n < Number(cuantos); n++) {
  const semilla = Number(primera) + n, r = dado(semilla), cuantas = [1, 2, 3, 1, 2, 5][n % 6];
  const suyos = Array.from({ length: cuantas }, () => estilos[Math.floor(r() * estilos.length)]);
  partes.push(grabar(motores[n % motores.length], `t${n}`, semilla, suyos.map((_, i) => `Persona ${i + 1}`), (vista) => {
    const asiento = Math.round((vista.actingSeat * cuantas) / 6);
    return PERSONAS[suyos[asiento]](vista, r);
  }, otras ? 80 : undefined));
}
const texto = partes.join(""), grabado = (performance.now() - empieza) / 1000;
if (archivo) writeFileSync(archivo, brotliCompressSync(texto, { params: { [constants.BROTLI_PARAM_QUALITY]: 11, [constants.BROTLI_PARAM_LGWIN]: 22 } }));
const cuenta = new Cuenta(`Torneos oficiales, semillas ${primera} a ${Number(primera) + Number(cuantos) - 1}`), medidas = new Medidas(), bot = cargarBot(DE_LA_APP);
for (const torneo of leerTorneos(texto)) repetir(torneo, bot, cuenta, medidas);
cuenta.acabar(`Grabarlos tardó ${grabado.toFixed(1)} s.`);
console.log(medidas.resumen());
