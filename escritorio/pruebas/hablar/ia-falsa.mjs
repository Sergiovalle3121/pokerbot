// Un llama-server de mentira: node ia-falsa.mjs <puerto> [no-arranca|muere-al-abrir]. Contesta según lo que se le escriba.
import { createServer } from "node:http";
const [puerto, como] = process.argv.slice(2);
if (como === "muere-al-abrir") process.exit(1);
const DICE = { bien: "¡Qué gusto saludarte!", larga: `${"Me da mucho gusto platicar contigo esta noche. ".repeat(12)}`, numeros: "Tienes 80 oportunidades de cada cien.", mala: "Mejor retírate y espera.", promesa: "Tranquilo, vas a ganar seguro.", piensa: "<think>\nEl usuario saluda</think>\n\n¡Hola, aquí estoy!", ingles: "Hello my friend, good luck with the game!", vacia: "", html: "<img src=x onerror=alert(1)> Hola amigo", clave: "" };
let veces = 0;
createServer((pide, da) => {
  if (pide.url === "/health") return como === "no-arranca" ? da.writeHead(503).end() : da.writeHead(200).end("{}");
  let t = ""; pide.on("data", (d) => (t += d)).on("end", () => {
    if (pide.headers.authorization !== `Bearer ${process.env.LLAMA_API_KEY}`) return da.writeHead(401).end("{}");
    const { messages } = JSON.parse(t), dicho = messages.at(-1).content, que = /prueba (\w+)/.exec(dicho)?.[1] ?? "bien"; veces++;
    if (que === "caida") process.exit(1);
    if (que === "tarda") return;
    if (que === "quinientos") return da.writeHead(500).end("no");
    if (que === "rota") return da.writeHead(200).end("{");
    const texto = que === "segunda" ? (veces % 2 ? "Te doy 3 consejos." : "Aquí sigo contigo.") : que === "turnos" ? `Fueron mensajes ${messages.map((m) => m.role).join(" y ")}.` : DICE[que] ?? DICE.bien;
    setTimeout(() => da.writeHead(200, { "Content-Type": "application/json" }).end(JSON.stringify({ choices: [{ message: { content: texto } }] })), que === "lenta" ? 1200 : 0);
  });
}).listen(Number(puerto), "127.0.0.1");
