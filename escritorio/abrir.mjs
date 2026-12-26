// Lo que se abre con el doble clic: pone en marcha el servidor sin ninguna ventana negra y enseña la mesa.
// Este archivo usa solo cosas viejas de JavaScript, para poder decir en español que el Node es demasiado antiguo.
import { spawn, spawnSync } from "node:child_process";
import { appendFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

var MINIMO = 18, dicho = false;

/** Un aviso de Windows, encima de todo: aquí no hay ninguna ventana donde escribirlo. */
function avisar(texto) {
  if (dicho) return;
  dicho = true;
  if (process.env.BOT_DE_POKER_AVISOS) return appendFileSync(process.env.BOT_DE_POKER_AVISOS, texto + "\n"); // en las pruebas
  spawnSync("powershell.exe", ["-NoProfile", "-ExecutionPolicy", "Bypass", "-WindowStyle", "Hidden", "-Command",
    "Add-Type -AssemblyName System.Windows.Forms; [void][System.Windows.Forms.MessageBox]::Show((New-Object System.Windows.Forms.Form -Property @{TopMost=$true}), $env:AVISO, 'Bot de poker', 'OK', 'Warning')",
  ], { windowsHide: true, env: Object.assign({}, process.env, { AVISO: texto }) });
}
function falla(texto, error) {
  avisar(texto + (error ? "\n\n(" + (error.message || error) + ")" : ""));
  process.exit(2); // 2: ya se dijo
}

if (Number(process.versions.node.split(".")[0]) < MINIMO) {
  falla("El Node de esta computadora es el " + process.versions.node + ", y hace falta el " + MINIMO + " o uno más nuevo. Se baja gratis de nodejs.org.");
} else {
  // El servidor sigue solo cuando este programa acaba.
  var hijo = spawn(process.execPath, [fileURLToPath(new URL("./quedarse.mjs", import.meta.url))], { detached: true, windowsHide: true, stdio: ["ignore", "ignore", "ignore", "ipc"] });
  var tarda = setTimeout(function () { falla("El bot tarda demasiado en abrirse. Prueba otra vez."); }, 30000);
  hijo.on("error", function (error) { falla("No puedo abrir el bot.", error); });
  hijo.on("exit", function () { falla("No puedo abrir el bot: falta algún archivo o está cambiado. Copia otra vez la carpeta entera."); });
  hijo.on("message", function (m) {
    clearTimeout(tarda);
    if (m.falla) falla(m.falla, m.error);
    hijo.removeAllListeners("exit");
    hijo.disconnect();
    hijo.unref();
  });
}
