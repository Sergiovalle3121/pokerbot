// Cuida del programa de la IA: lo pone en marcha y lo mata en cuanto se corta su propia entrada. Así, si el bot se cierra de
// golpe, la IA no se queda sola comiendo memoria. Lo arranca ia.mjs: node guardian.mjs <programa> <lo que lleva…>
import { spawn } from "node:child_process";

const [programa, ...lleva] = process.argv.slice(2), hijo = spawn(programa, lleva, { stdio: "ignore", windowsHide: true });
hijo.once("error", () => process.exit(2)).once("exit", (codigo) => process.exit(codigo ?? 1)).once("spawn", () => process.stdout.write(`${hijo.pid}\n`));
process.stdout.on("error", () => {});
const fin = () => { hijo.kill(); setTimeout(() => process.exit(0), 3000); };
process.stdin.on("end", fin).on("close", fin).on("error", fin).resume();
