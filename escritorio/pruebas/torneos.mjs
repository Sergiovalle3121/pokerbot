// ¿Elige el programa lo mismo que el bot oficial? Repite torneos enteros jugados por el motor oficial compilado:
// 20 en su mesa de siempre y 20 en mesas con otras fichas, ciegas, antes y premios. En cada decisión de cada bot,
// el programa recibe lo que se ha visto en la mesa y el mismo sorteo, y tiene que elegir la misma jugada y cantidad.
//   node pruebas/torneos.mjs [torneos | otras-mesas]
import { cargarBot } from "../nucleo/modelo.mjs";
import { Cuenta, DE_LA_APP, esElGuardado, leerBrotli } from "./comun.mjs";
import { leerTorneos, Medidas, repetir } from "./repetir.mjs";

const bot = cargarBot(DE_LA_APP);
if (!esElGuardado(bot)) console.log("SIN HACER  Los torneos guardados son de otro bot: hay que grabarlos otra vez con grabar.mjs.");
else for (const archivo of process.argv[2] ? [process.argv[2]] : ["torneos", "otras-mesas"]) {
  const cuenta = new Cuenta(archivo === "torneos" ? "Torneos con el bot oficial" : "El bot oficial en otras mesas"), medidas = new Medidas();
  const torneos = leerTorneos(leerBrotli(`${archivo}.txt.br`).toString("utf8"));
  for (const torneo of torneos) repetir(torneo, bot, cuenta, medidas);
  cuenta.igual(medidas.acertadas, medidas.decisiones, "jugadas iguales a las del bot oficial");
  cuenta.ver(medidas.calibracion().every((z) => Math.abs(z) < 4), "lo que sale no cuadra con las probabilidades");
  cuenta.ver(medidas.tiempo("flop", 0.99) < 300, () => `un consejo en el flop tarda ${medidas.tiempo("flop", 0.99).toFixed(0)} ms`);
  cuenta.acabar(`${torneos.length} torneos.`);
  console.log(medidas.resumen());
}
