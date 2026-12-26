// El programa que se queda en marcha mientras la ventana está abierta. Lo pone en marcha abrir.mjs.
import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { join } from "node:path";

const PACIENCIA = 25_000; // si la ventana de Edge no aparece en este tiempo, se prueba con el navegador de siempre
const decir = (m) => new Promise((bien) => (process.send ? process.send(m, () => bien()) : (console.log(m), bien())));

const donde = (...trozos) => (trozos[0] ? join(...trozos) : null);
const EDGE = join("Microsoft", "Edge", "Application", "msedge.exe");
/** Edge, si está: { programa } o null. */
export const buscarEdge = (env = process.env) => [env["ProgramFiles(x86)"], env.ProgramFiles, env.LOCALAPPDATA].map((base) => donde(base, EDGE)).find((ruta) => ruta && existsSync(ruta)) ?? null;

const suelto = (programa, lleva) => new Promise((bien) => {
  const hijo = spawn(programa, lleva, { detached: true, stdio: "ignore", windowsHide: false });
  hijo.once("error", () => bien(false)).once("spawn", () => bien(true)).unref();
});
/** Una ventana propia, sin barras. El perfil aparte es para que no salgan sus pestañas, sus extensiones ni preguntas. */
async function enEdge(direccion, carpeta) {
  const edge = process.env.BOT_DE_POKER_SIN_EDGE ? null : buscarEdge();
  if (!edge) return false;
  const mas = (process.env.BOT_DE_POKER_EDGE ?? "").split(" ").filter(Boolean); // en las pruebas
  return suelto(edge, [
    `--app=${direccion}`, ...(carpeta ? [`--user-data-dir=${join(carpeta, "navegador")}`] : []), "--start-maximized", "--no-first-run", "--no-default-browser-check", "--disable-extensions", "--disable-sync",
    "--disable-background-mode", "--disable-background-networking", "--disable-component-update", "--disable-features=Translate,msImplicitSignin,MediaRouter",
    // Sin esto, Edge abre 15 procesos y gasta tres veces más memoria.
    "--disable-component-extensions-with-background-pages", "--disable-default-apps", "--disable-gpu", "--in-process-gpu", "--renderer-process-limit=1",
    // Para que tampoco Edge salga a internet: todo lo que no sea esta computadora va a una puerta que no existe.
    "--proxy-server=127.0.0.1:9", "--disable-quic", ...mas,
  ]);
}
const enElDeSiempre = (direccion) => (process.env.BOT_DE_POKER_SIN_NAVEGADOR ? false : suelto(join(process.env.SystemRoot ?? "C:\\Windows", "System32", "rundll32.exe"), ["url.dll,FileProtocolHandler", direccion]));

try {
  // La puerta, antes que nada: cargar el bot tarda, y mientras tanto pueden abrirlo otra vez.
  const { Disco } = await import("./disco.mjs"), { entrar } = await import("./puerta.mjs"), disco = new Disco(), { direccion: otra, recien, soltar } = await entrar(disco);
  if (otra) {
    // Ya estaba abierto: otra ventana con la misma partida, y nada más. Si fueron dos dobles clics seguidos, basta con una.
    if (!recien && !(await enEdge(otra, disco.carpeta))) await enElDeSiempre(otra);
    await decir({ listo: true, direccion: otra });
    process.exit(0);
  }
  process.on("exit", soltar);
  const { servir } = await import("./servidor.mjs"), servidor = await servir({ disco });
  servidor.alCerrar = () => process.exit(0);
  let vista = false;
  servidor.alVerla = () => { vista = true; };
  if (!(await enEdge(servidor.direccion, disco.carpeta)) && !(await enElDeSiempre(servidor.direccion)) && !process.env.BOT_DE_POKER_SIN_NAVEGADOR) {
    await decir({ falla: "No encuentro ningún navegador para enseñar la mesa. Hace falta Edge, que viene con Windows." });
    process.exit(1);
  }
  await decir({ listo: true, direccion: servidor.direccion });
  setTimeout(() => { if (!vista) enElDeSiempre(servidor.direccion); }, PACIENCIA).unref();
  process.on("uncaughtException", (error) => disco.error(error, "(en la ventana)", null));
} catch (error) {
  await decir({ falla: "No puedo abrir el bot: falta algún archivo o está cambiado. Copia otra vez la carpeta entera.", error: error?.message ?? String(error) });
  process.exit(1);
}
