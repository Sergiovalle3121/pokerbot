// El servidor de la ventana: enseña la página y pasa lo que se pulsa a juego.mjs. Solo escucha en esta computadora, en un
// puerto libre y con una clave al azar en la dirección. No se conecta a ningún sitio. Se cierra solo al cerrar la ventana.
import { randomBytes } from "node:crypto";
import { readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { join } from "node:path";
import { Disco } from "./disco.mjs";
import { Hablador } from "./hablar/hablar.mjs";
import { Juego } from "./juego.mjs";

export { yaAbierto } from "./puerta.mjs";

const PAGINA = {
  "": ["index.html", "text/html; charset=utf-8"], "pagina.js": ["pagina.js", "text/javascript; charset=utf-8"],
  "estilo.css": ["estilo.css", "text/css; charset=utf-8"], "icono.svg": ["icono.svg", "image/svg+xml"],
  "hablar.js": ["hablar.js", "text/javascript; charset=utf-8"], "hablar.css": ["hablar.css", "text/css; charset=utf-8"],
};
const SEGURO = {
  "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff", "Referrer-Policy": "no-referrer", "Cross-Origin-Resource-Policy": "same-origin",
  "Content-Security-Policy": "default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self'; connect-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
};
const LO_MAS_LARGO = 20_000; // letras de una petición: ninguna de las nuestras llega a tanto

/**
 * Empieza a servir. `espera`: cuánto aguanta sin ninguna ventana abierta antes de cerrarse; `primera`, cuánto espera a que
 * se abra la primera. Devuelve { direccion, juego, cerrar, alCerrar, alVerla }.
 */
export async function servir({ disco = new Disco(), semilla, bot, ahora, espera = 5000, primera = 120_000, ia } = {}) {
  const juego = new Juego({ disco, semilla, ...(bot ? { bot } : {}), ...(ahora ? { ahora } : {}) }), clave = randomBytes(18).toString("base64url"), ventanas = new Set(), hablador = new Hablador({ juego, ...(ia ? { ia } : {}) });
  let plazo = null, vista = false, alCerrar = () => {}, alVerla = () => {};

  const servidor = createServer((pide, da) => {
    const responde = (estado, tipo, cuerpo) => da.writeHead(estado, { ...SEGURO, "Content-Type": tipo }).end(cuerpo), json = (cosa, estado = 200) => responde(estado, "application/json; charset=utf-8", JSON.stringify(cosa));
    const nada = (estado = 404) => responde(estado, "text/plain; charset=utf-8", "");
    // La dirección entera, para que ninguna otra página pueda llegar aquí con otro nombre.
    if (pide.headers.host !== `127.0.0.1:${puerto}`) return nada(403);
    const [, suya, ...resto] = pide.url.split("?")[0].split("/"), que = resto.join("/");
    if (suya !== clave || resto.length === 0) return nada();
    if (pide.method === "GET") {
      if (que === "ver") return json(juego.vista());
      if (que === "viva") return seguirla(pide, da);
      if (que === "espera") { // van a abrir otra ventana: que no se cierre mientras
        if (ventanas.size === 0) esperar(primera);
        return json({ sigue: true });
      }
      if (!Object.hasOwn(PAGINA, que)) return nada();
      const [archivo, tipo] = PAGINA[que];
      return responde(200, tipo, readFileSync(new URL(`./pagina/${archivo}`, import.meta.url)));
    }
    if (pide.method !== "POST" || (que !== "haz" && que !== "hablar")) return nada(405);
    if ((pide.headers.origin ?? origen) !== origen || !/^application\/json\b/.test(pide.headers["content-type"] ?? "")) return nada(403);
    let texto = "";
    pide.setEncoding("utf8").on("data", (trozo) => {
      texto += trozo;
      if (texto.length > LO_MAS_LARGO) pide.destroy();
    }).on("end", () => {
      let peticion;
      try { peticion = JSON.parse(texto); } catch { return nada(400); }
      if (peticion === null || typeof peticion !== "object" || Array.isArray(peticion)) return nada(400);
      if (que === "hablar") return void hablar(peticion).then(json, () => nada(500));
      const { n } = juego, sale = juego.pedir(peticion);
      json(sale);
      if (juego.n !== n) for (const otra of ventanas) otra.write(`data: ${juego.n}\n\n`);
    });
  });

  /** El chat: lo que se escribe, abrirlo, o solo mirar cómo está. */
  async function hablar({ texto, abre }) {
    const sale = typeof texto === "string" ? await hablador.pide(texto) : abre === true ? hablador.abrir() : {};
    return { ...sale, sugerencias: hablador.sugerencias(), ...hablador.estado() };
  }
  /** Una ventana abierta deja esta respuesta sin acabar: cuando se corta, es que se cerró. */
  function seguirla(pide, da) {
    da.writeHead(200, { ...SEGURO, "Content-Type": "text/event-stream" }).write(`retry: 400\ndata: ${juego.n}\n\n`);
    ventanas.add(da);
    clearTimeout(plazo);
    if (!vista) alVerla();
    vista = true;
    pide.on("close", () => {
      ventanas.delete(da);
      if (ventanas.size === 0) esperar(espera);
    });
  }
  function esperar(cuanto) {
    clearTimeout(plazo);
    plazo = setTimeout(cerrar, cuanto);
  }

  await new Promise((bien, mal) => servidor.once("error", mal).listen(0, "127.0.0.1", bien));
  const puerto = servidor.address().port, origen = `http://127.0.0.1:${puerto}`, direccion = `${origen}/${clave}/`, seña = disco.carpeta && join(disco.carpeta, "abierto.json");
  // Para que abrir el bot dos veces enseñe la misma partida.
  if (seña) try { writeFileSync(seña, JSON.stringify({ direccion })); } catch { /* sin disco se juega igual */ }

  let cerrado = false;
  function cerrar() {
    if (cerrado) return;
    cerrado = true;
    clearTimeout(plazo);
    hablador.cerrar();
    try { if (seña && JSON.parse(readFileSync(seña, "utf8")).direccion === direccion) rmSync(seña); } catch { /* ya no estaba */ }
    for (const una of ventanas) una.end();
    servidor.close();
    servidor.closeAllConnections();
    alCerrar();
  }
  esperar(primera);
  return { direccion, juego, cerrar, set alCerrar(haz) { alCerrar = haz; }, set alVerla(haz) { alVerla = haz; if (vista) haz(); } };
}
