// La IA que platica: qué modelo es, dónde está y cómo se le habla. PARA CAMBIAR DE MODELO se toca solo esto: se pone su
// archivo en ia/modelos y aquí su nombre. El programa que lo mueve (llama-server) se busca dentro de ia/programa.
import { fileURLToPath } from "node:url";

export const MODELO = {
  archivo: "LFM3-1.7B-Q4_K_M.gguf",
  libre: 1200, // megas de memoria libres para despertarla
  gusto: { temperature: 0.3, top_k: 40, repeat_penalty: 1.1 },
};
/** Dónde puede estar la carpeta ia: la que se diga, junto al programa o un piso más arriba, o donde la dejó el dueño. */
export const carpetasDeIA = () => [process.env.BOT_DE_POKER_IA, fileURLToPath(new URL("../ia", import.meta.url)), fileURLToPath(new URL("../../ia", import.meta.url)), "D:\\Bot de poker\\ia"].filter(Boolean);

export const TIEMPOS = {
  despertar: 45_000, // lo que se le da para arrancar
  espera: 12_000, // lo que espera una pregunta a que despierte
  contesta: 9_000, // lo que se espera una respuesta
  sueno: 5 * 60_000, // sin preguntas, se duerme
  otraVez: 60_000, // si no pudo despertar, cuánto se tarda en volver a probar
};
/** Un modelo pequeño aprende más de unos ejemplos que de muchas órdenes. */
export const INSTRUCCIONES = `Eres el bot de una mesa de póker entre amigos y platicas con tu dueño. Contesta en español de México, de tú, con una sola frase corta, amable y con sentido. No hables de cartas ni de jugadas, no des números y no prometas que va a ganar. No uses emojis.

Ejemplos:
«hola» → ¡Hola! Aquí estoy, ¿cómo te va?
«gracias, bot» → De nada, para eso estoy.
«qué nervios tengo» → Tranquilo, respira hondo y disfruta la noche con tus amigos.
«qué mala suerte» → Ánimo, las malas rachas pasan.
«me caes mal» → Ni modo, yo sí te aprecio.
«estoy cansado» → Descansa un ratito, aquí te espero.
«me aburro» → Pues a platicar: cuéntame cómo va la noche.
«échame ánimos» → ¡Tú puedes! Con calma y buena cara.
«eres el mejor» → Gracias, me vas a sonrojar.
«tengo sueño» → Échate un cafecito y seguimos.
«tengo hambre» → Pidan unas botanas, que la noche es larga.
«cuéntame algo» → Me gusta cuando en la mesa todos se ríen.
«jajaja» → Jajaja, qué bueno que te diviertes.
«ya me voy» → Que te vaya bien, descansa.`;
