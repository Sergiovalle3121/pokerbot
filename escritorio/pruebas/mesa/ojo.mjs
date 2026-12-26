// Un Edge sin ventana, para ver la página y pulsarla con el ratón de verdad.
import { spawn } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
const AQUI = fileURLToPath(new URL(".", import.meta.url));
const EDGE = "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe";
export const HAY_EDGE = existsSync(EDGE);
export const dormir = (ms) => new Promise((r) => setTimeout(r, ms));

export async function abrirOjo({ ancho = 1366, alto = 735 } = {}) {
  const perfil = join(AQUI, `perfil-${process.pid}`);
  mkdirSync(perfil, { recursive: true });
  const edge = spawn(EDGE, ["--headless=new", "--remote-debugging-port=0", `--user-data-dir=${perfil}`, "--no-first-run", "--disable-extensions", "--disable-background-networking", "--disable-component-update", "--disable-sync", "--disable-features=Translate,msImplicitSignin", "--no-default-browser-check", "--mute-audio", "about:blank"], { stdio: "ignore", windowsHide: true });
  let puerto;
  for (let k = 0; k < 150 && !puerto; k++) { await dormir(200); try { puerto = readFileSync(join(perfil, "DevToolsActivePort"), "utf8").split("\n")[0]; } catch { /* aún no */ } }
  const [hoja] = (await (await fetch(`http://127.0.0.1:${puerto}/json`)).json()).filter((t) => t.type === "page");
  const ws = new WebSocket(hoja.webSocketDebuggerUrl), espera = new Map(), errores = [];
  await new Promise((r) => { ws.onopen = r; });
  let id = 0;
  ws.onmessage = ({ data }) => {
    const m = JSON.parse(data);
    if (m.id) { espera.get(m.id)?.(m); espera.delete(m.id); }
    if (m.method === "Runtime.exceptionThrown") errores.push(m.params.exceptionDetails.exception?.description ?? m.params.exceptionDetails.text);
    if (m.method === "Log.entryAdded" && m.params.entry.level === "error") errores.push(m.params.entry.text + " " + (m.params.entry.url ?? ""));
  };
  const cdp = (method, params = {}) => new Promise((r) => { espera.set(++id, r); ws.send(JSON.stringify({ id, method, params })); });
  await cdp("Page.enable"); await cdp("Runtime.enable"); await cdp("Log.enable");
  const ojo = {
    errores, clics: 0, cdp, pid: edge.pid,
    talla: (w, h) => cdp("Emulation.setDeviceMetricsOverride", { width: w, height: h, deviceScaleFactor: 1, mobile: false }),
    async ir(url) { await cdp("Page.navigate", { url }); await dormir(700); },
    async js(expression) { const r = await cdp("Runtime.evaluate", { expression, returnByValue: true, awaitPromise: true }); if (r.result?.exceptionDetails) throw new Error(r.result.exceptionDetails.exception?.description); return r.result?.result?.value; },
    async foto(archivo) { const r = await cdp("Page.captureScreenshot", { format: "png" }); writeFileSync(archivo, Buffer.from(r.result.data, "base64")); },
    /** Pulsa en el centro de lo que tenga ese selector o ese texto, si está a la vista y nada lo tapa. */
    async clic(que, { espera: ms = 420 } = {}) {
      const busca = () => ojo.js(`(() => { const q = ${JSON.stringify(que)}; let e = null; try { e = document.querySelector(q); } catch {} e ??= [...document.querySelectorAll("dialog[open] button, button, summary")].find((b) => b.textContent.replace(/\\s+/g, " ").trim().startsWith(q)); if (!e) return null; const r = e.getBoundingClientRect(), x = r.x + r.width / 2, y = r.y + r.height / 2, t = document.elementFromPoint(x, y); return { x, y, bien: Boolean(t) && (e.contains(t) || t.contains(e)) }; })()`);
      let donde = await busca(); // con la computadora cargada, la página tarda en pintarse
      for (let k = 0; k < 25 && !donde; k++) { await dormir(120); donde = await busca(); }
      if (!donde) throw new Error(`No encuentro «${que}»`);
      if (!donde.bien) throw new Error(`Algo tapa «${que}» en ${donde.x},${donde.y}`);
      for (const type of ["mousePressed", "mouseReleased"]) await cdp("Input.dispatchMouseEvent", { type, x: donde.x, y: donde.y, button: "left", clickCount: 1 });
      ojo.clics++;
      await dormir(ms);
    },
    async tecla(t) { const c = { Enter: { key: "Enter", code: "Enter", windowsVirtualKeyCode: 13, text: "\r" }, Backspace: { key: "Backspace", code: "Backspace", windowsVirtualKeyCode: 8 } }[t] ?? { key: t, text: t }; await cdp("Input.dispatchKeyEvent", { type: "keyDown", ...c }); await cdp("Input.dispatchKeyEvent", { type: "keyUp", ...c }); await dormir(60); },
    titulo: () => ojo.js(`document.querySelector(".panel h2")?.textContent`),
    /** Lo que se sale de la ventana, o lleva texto cortado. */
    sale: () => ojo.js(`(() => { const mal = []; const W = innerWidth, H = innerHeight; for (const e of document.querySelectorAll("body *")) { if (e.closest("[hidden]") || (e.closest("dialog") && !e.closest("dialog[open]"))) continue; const r = e.getBoundingClientRect(); if (r.width === 0) continue; if (r.right > W + 1 || r.bottom > H + 1 || r.left < -1 || r.top < -1) mal.push("fuera: " + e.className + " " + e.textContent.slice(0, 30)); if (e.scrollWidth > e.clientWidth + 1 && e.clientWidth && getComputedStyle(e).overflow !== "visible") mal.push("cortado: " + e.tagName + "." + e.className + " " + e.textContent.slice(0, 40)); if (e.classList.contains("cuerpo") && e.scrollHeight > e.clientHeight + 1) mal.push("cuerpo alto: " + e.scrollHeight + " en " + e.clientHeight); } return mal; })()`),
    async cerrar() { await cdp("Browser.close"); ws.close(); await dormir(800); for (let k = 0; k < 10; k++) { try { rmSync(perfil, { recursive: true, force: true }); break; } catch { await dormir(400); } } },
  };
  await ojo.talla(ancho, alto);
  return ojo;
}
