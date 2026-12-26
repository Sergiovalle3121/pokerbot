// Que solo haya un bot abierto: dos partidas a la vez en la misma carpeta se pisarían. Este archivo no carga nada del bot,
// para que quien abre deje su señal cuanto antes.
import { readFileSync, rmSync, writeFileSync } from "node:fs";
import { uptime } from "node:os";
import { join } from "node:path";

const dormir = (ms) => new Promise((bien) => setTimeout(bien, ms));

/** La dirección del bot que ya esté abierto, o null. */
export async function yaAbierto(disco) {
  try {
    const { direccion } = JSON.parse(readFileSync(join(disco.carpeta, "abierto.json"), "utf8"));
    if (!/^http:\/\/127\.0\.0\.1:\d+\/[\w-]+\/$/.test(direccion)) return null;
    const contesta = await fetch(`${direccion}espera`, { signal: AbortSignal.timeout(1500) });
    return contesta.ok && (await contesta.json()).sigue ? direccion : null;
  } catch {
    return null;
  }
}

const deQuien = (señal) => { try { return JSON.parse(señal); } catch { return null; } };
/** ¿Sigue en marcha el programa que dejó esa señal? */
function sigueVivo({ pid, cuando }) {
  if (!(cuando > Date.now() - uptime() * 1000)) return false; // es de antes de encender la computadora
  try { process.kill(pid, 0); return true; } catch (error) { return error.code === "EPERM"; }
}

/**
 * Entra el primero que llega y se queda hasta que se cierra. Devuelve { soltar } si es este, o { direccion } si ya hay otro,
 * aunque todavía se esté abriendo; `recien`: acaba de abrirse, y su ventana ya viene. `paciencia`: cuánto se espera a uno que no contesta antes de quitarle el sitio.
 */
export async function entrar(disco, { paciencia = 8000 } = {}) {
  if (!disco.carpeta) return { soltar() {} }; // sin disco no hay nada que se pueda pisar
  const donde = join(disco.carpeta, "abriendo.json"), mia = JSON.stringify({ pid: process.pid, cuando: Date.now(), clave: Math.random() }), limite = Date.now() + paciencia;
  const leer = () => { try { return readFileSync(donde, "utf8"); } catch { return null; } };
  for (;;) {
    const direccion = await yaAbierto(disco);
    if (direccion) return { direccion, recien: Date.now() - (deQuien(leer())?.cuando ?? 0) < 3000 };
    try {
      writeFileSync(donde, mia, { flag: "wx" });
      return { soltar() { if (leer() === mia) try { rmSync(donde); } catch { /* ya no estaba */ } } };
    } catch (error) {
      if (error.code !== "EEXIST" && Date.now() > limite) return { soltar() {} }; // no se puede dejar la señal: se juega igual
    }
    const suya = leer(), otro = deQuien(suya); // null: todavía la está escribiendo
    if (Date.now() > limite || (otro && !sigueVivo(otro))) {
      if (leer() === suya) try { rmSync(donde); } catch { /* otro la quitó antes */ }
    } else await dormir(120);
  }
}
