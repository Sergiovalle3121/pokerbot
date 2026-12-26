// La IA que platica: se despierta, se le pregunta, se duerme si nadie le habla y se cierra. Es optativa: si falta algo, no hay
// memoria o se cae, `decir` devuelve null y el chat sigue sin ella. Vive en esta computadora, sin internet, con una clave al azar.
import { spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { existsSync, readdirSync } from "node:fs";
import { createServer } from "node:net";
import { constants, freemem, setPriority } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { INSTRUCCIONES, MODELO, TIEMPOS, carpetasDeIA } from "./ajustes.mjs";

const dormir = (ms) => new Promise((bien) => setTimeout(bien, ms));
const libres = () => freemem() / 2 ** 20;
const puertoLibre = () => new Promise((bien, mal) => { const s = createServer().once("error", mal).listen(0, "127.0.0.1", () => { const { port } = s.address(); s.close(() => bien(port)); }); });

/** El programa y el modelo, si están: { programa, modelo } o null. */
export function buscarIA(carpetas = carpetasDeIA()) {
  for (const carpeta of carpetas) {
    const modelo = join(carpeta, "modelos", MODELO.archivo), donde = join(carpeta, "programa");
    if (!existsSync(modelo) || !existsSync(donde)) continue;
    const programa = [donde, ...readdirSync(donde).map((d) => join(donde, d))].map((d) => join(d, "llama-server.exe")).find(existsSync);
    if (programa) return { programa, modelo };
  }
  return null;
}
const loQueLleva = (modelo, puerto) => ["-m", modelo, "--host", "127.0.0.1", "--port", String(puerto), "-c", "4096", "-np", "1", "-t", "5", "-cram", "0", "--no-ui", "--offline", "--reasoning", "off", "--prio", "-1"];

export class IA {
  /** En las pruebas: `orden(puerto)` da [programa, ...lo que lleva], `memoria()` los megas libres y `tiempos` otros plazos. */
  constructor({ orden, memoria = libres, tiempos = {}, carpetas } = {}) {
    Object.assign(this, { orden, memoria, carpetas, tiempos: { ...TIEMPOS, ...tiempos }, estado: "dormida", porque: null, pid: null, hijo: null, noAntes: 0, cerrada: false });
  }

  /** La pone en marcha si no lo está. Devuelve si está lista; no falla nunca. */
  despertar() {
    if (this.estado === "lista") { this.ponerSueno(); return Promise.resolve(true); }
    if (this.cerrada || Date.now() < this.noAntes) return Promise.resolve(false);
    return (this.despertando ??= this.arrancar().catch(() => this.nada("no arranca")).finally(() => { this.despertando = null; }));
  }
  nada(porque) {
    this.dormirse();
    Object.assign(this, { estado: "sin", porque, noAntes: Date.now() + this.tiempos.otraVez });
    return false;
  }
  async arrancar() {
    const hay = this.orden ? {} : buscarIA(this.carpetas);
    if (!hay) return this.nada("no está");
    if (this.memoria() < MODELO.libre) return this.nada("sin memoria");
    this.estado = "despertando";
    const puerto = await puertoLibre(), clave = randomBytes(18).toString("hex"), orden = this.orden ? this.orden(puerto) : [hay.programa, ...loQueLleva(hay.modelo, puerto)];
    if (this.cerrada) return false;
    const hijo = spawn(process.execPath, ["--max-old-space-size=32", fileURLToPath(new URL("./guardian.mjs", import.meta.url)), ...orden], { env: { ...process.env, LLAMA_API_KEY: clave }, stdio: ["pipe", "pipe", "ignore"], windowsHide: true });
    Object.assign(this, { hijo, puerto, clave });
    let acabo = false;
    hijo.stdin.on("error", () => {});
    hijo.stdout.setEncoding("utf8").once("data", (t) => { if (this.hijo === hijo) this.pid = Number.parseInt(t, 10) || null; });
    hijo.once("error", () => { acabo = true; }).once("exit", (codigo) => {
      acabo = true;
      if (this.hijo !== hijo) return;
      // Si quien se cayó fue el guardián, la IA se queda sola: se la mata por su número.
      try { if (this.pid) process.kill(this.pid); } catch { /* ya no estaba */ }
      if (this.estado === "lista") { this.codigo = codigo; this.nada("se cayó"); }
    });
    try { setPriority(hijo.pid, constants.priority.PRIORITY_BELOW_NORMAL); } catch { /* da igual */ }
    for (const hasta = Date.now() + this.tiempos.despertar; Date.now() < hasta && !acabo && this.hijo === hijo; await dormir(200)) {
      try {
        if ((await fetch(`http://127.0.0.1:${puerto}/health`, { signal: AbortSignal.timeout(2000) })).ok && this.hijo === hijo) {
          Object.assign(this, { estado: "lista", porque: null });
          this.ponerSueno();
          this.preguntar("hola", { max_tokens: 1 }).catch(() => {}); // que lea ya las instrucciones: la primera respuesta sale antes
          return true;
        }
      } catch { /* todavía no */ }
    }
    return this.hijo === hijo || acabo ? this.nada("no arranca") : false;
  }

  async preguntar(texto, mas) {
    const contesta = await fetch(`http://127.0.0.1:${this.puerto}/v1/chat/completions`, {
      method: "POST", headers: { "Content-Type": "application/json", Authorization: `Bearer ${this.clave}` }, signal: AbortSignal.timeout(this.tiempos.contesta),
      body: JSON.stringify({ messages: [{ role: "system", content: INSTRUCCIONES }, { role: "user", content: texto }], cache_prompt: true, max_tokens: 70, ...MODELO.gusto, ...mas }),
    });
    return contesta.ok ? (await contesta.json()).choices?.[0]?.message?.content : null;
  }

  /** Lo que contesta a eso, tal cual, o null si no puede. La despierta si hace falta. */
  async decir(texto, { otra = false } = {}) {
    const lista = await Promise.race([this.despertar(), dormir(this.tiempos.espera).then(() => false)]);
    if (!lista || this.estado !== "lista") return null;
    clearTimeout(this.sueno); // mientras contesta no se duerme, aunque tarde
    try {
      const dice = await this.preguntar(texto, otra ? { temperature: 0.8, seed: Math.floor(Math.random() * 1e6) } : {});
      return typeof dice === "string" ? dice : null;
    } catch {
      return null;
    } finally {
      this.ponerSueno();
    }
  }

  ponerSueno() {
    clearTimeout(this.sueno);
    this.sueno = setTimeout(() => this.dormirse(), this.tiempos.sueno);
    this.sueno.unref();
  }
  /** Cierra el programa de la IA y suelta su memoria. La próxima pregunta la despierta. */
  dormirse() {
    clearTimeout(this.sueno);
    const { hijo } = this;
    Object.assign(this, { hijo: null, estado: "dormida" });
    hijo?.stdin.end();
    hijo?.unref();
  }
  cerrar() { this.cerrada = true; this.dormirse(); }
}
