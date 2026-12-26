// Todas las pruebas, una detrás de otra. No necesitan internet ni nada de fuera de esta carpeta.
//   node pruebas/todas.mjs            (minuto y medio)
//   node pruebas/todas.mjs rapidas    (veinte segundos: sin los torneos con el bot oficial)
import { cargarBot } from "../nucleo/modelo.mjs";
import { DE_LA_APP, esElGuardado } from "./comun.mjs";

const rapidas = process.argv.splice(2)[0] === "rapidas";
for (const prueba of ["entradas", "otro-bot", "mesa-real", "mesas-al-azar", ...(rapidas ? [] : ["torneos"])]) await import(`./${prueba}.mjs`);
if (process.exitCode) console.log("\nHAY FALLOS: mira arriba las líneas que empiezan por MAL.");
else console.log(rapidas || !esElGuardado(cargarBot(DE_LA_APP)) ? "\nTODO BIEN, pero sin comparar torneos con el bot oficial." : "\nTODO BIEN.");
