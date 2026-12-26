// La entrada del programa. Sin nada más, la ventana; con --json, una línea entra y otra sale.
// Este archivo usa solo cosas viejas de JavaScript, para poder decir en español que el Node es demasiado antiguo.
var MINIMO = 18, abierto = false;

function falla(texto, error) {
  console.error(texto);
  if (error) console.error("(" + (error.message || error) + ")");
  process.exitCode = 1;
}

if (Number(process.versions.node.split(".")[0]) < MINIMO) {
  falla("El Node de esta computadora es el " + process.versions.node + ", y hace falta el " + MINIMO + " o uno más nuevo. Se baja gratis de nodejs.org.");
} else {
  import(process.argv.indexOf("--json") >= 0 ? "./json.mjs" : "./consola.mjs").then(function (modo) { return modo.preparar(); }).then(function (empezar) {
    abierto = true;
    return empezar();
  }).catch(function (error) {
    if (abierto) falla("El bot se cerró por un fallo. Lo que ya habías escrito está guardado: ábrelo otra vez.", error);
    else falla("No puedo abrir el bot: falta algún archivo o está cambiado. Copia otra vez la carpeta entera.", error);
  });
}
