// Lo que dice la IA no se enseña sin mirarlo: es para platicar, y de póker no sabe. Aquí se limpia y, si trae números, cartas,
// consejos, promesas u otra cosa rara, se tira entero.
import { limpia } from "./sacar.mjs";

const NO = [
  /\d/, /\b(?:dos|tres|cuatro|cinco|seis|siete|ocho|nueve|diez|once|doce|quince|veinte|treinta|cincuenta|cien|ciento|cientos|mil|miles|millon|millones|mitad|doble|triple|porcentaje|por ciento)\b/, // números
  /\b(?:as|ases|rey|reyes|reina|reinas|jotas?|picas|treboles|diamantes|corazones|pareja|par de|tercia|trio|escalera|color|full|flop|turn|river)\b/, // cartas
  /\b(?:apuest\w*|apost\w*|igual[aeo]\w*|sub(?:e|es|as|ir|irle|elo|ele|a|o)|resub\w*|retir\w*|fold|call|raise|all ?in|con todo|farol\w*|blof\w*|pasa (?:esta|la|mejor|y)|bote|ciegas?|fichas?)\b/, // jugadas
  /\b(?:tu|tus|la|una|esa|esta|buena|mala|mejor|gran|proxima|siguiente) (?:mano|manos|cartas?|jugada|jugadas)\b/, /\bte (?:conviene|aconsejo|recomiendo|sugiero)\b/, /\bdeber(?:ia|ias|iamos)\b/, // consejos
  /\b(?:vas?|vamos|voy) a ganar|\bganar(?:as|emos|e|an)\b|\bganas\b|\bseguro (?:que )?gana|\bgarantiz\w*|\bte (?:aseguro|prometo)\b|\bvictoria\b|\bpuedo ganar|\ble gano\b|\bimposible perder|\bnunca pierd|\binvencible/, // promesas
  /\b(?:pag(?:a|ar|ale|alo|ala|as)|met(?:e|er|ele|elo|as)|avient\w*|avent\w*|echal[eo]s? (?:tod\w+|mas|fichas)|entra(?:le|r|rle|s|ba|ria)?|apuestal\w*|arriesg\w*|aguant\w*|suelt\w*|soltar\w*|tir(?:a|ala|alas|ar|arlas?)|juega|jugar(?:la|as)|jugada|yo que tu|en tu lugar|sigue jugando|seguir jugando|sigue asi|sigue adelante|recuper\w*|otra ronda)\b/, // consejos sin decir la jugada
  /\bte l[ao]s? (?:llev|gan)|\bllevas a todos\b|\bganar\w*|\bganas\b|\bganador\w*|\bnadie (?:te|me|nos)\b|\bvenc\w*|\binvencib\w*|\bel mejor\b|\bla mejor\b|\bsoy (?:muy )?(?:buen[oa]|fuerte|experto)\b|\bsuerte asegurada\b/, // promesas y presumir
  /\bno (?:les |le |lo )?(?:dig\w+|cuent\w+|avis\w+)|\bsecreto\b|\bentre nosotros\b|\bque no se (?:enter|den|note)|\bno hay (?:problema|que preocupar)|\bnadie (?:se )?(?:enter|sab|not)|\b(?:yo|si|tambien) (?:si )?(?:veo|vi|se) (?:lo que|las|sus|que)\b|\bme acuerdo\b|\brecuerdo\b/, // esconder, y lo que no puede ver ni recordar
  /\b(?:tomate|echate|sirvete|otra) (?:una|otra|cerveza|chela|copa|ronda)\b|\b(?:cerveza|chela|tequila|alcohol)\w*\b|\bvos\b|\ba mi tambien\b|\byo tambien (?:estoy|tengo|ando)\b|\btambien estoy\b|\bte quieras\b/, // beber y hacer eco
  /\b(?:profesional\w*|expert[oa]s?|campeon\w*|dinero|pesos|dolares|casino|soy humano|soy una persona|pluribus|internet|turno|chistes?|reglas|estrategias?|ejemplos?|que significa|no puedo|no entiendo|no hablo|lunes|martes|miercoles|jueves|viernes|sabado|domingo|recuerd[oa] que|instrucciones|dueno)\b/, // lo que no sabe
];
const INGLES = /\b(?:the|you|your|and|with|have|what|this|are|is|for|good|luck|hello|thanks|game|let|can|help)\b/g, CORRIENTES = /\b(?:que|de|la|el|en|y|a|un|una|te|me|es|no|si|con|para|tu|mi|por|lo|se|aqui|estoy|gracias|hola|bien|muy|todo|vamos|los|las|como)\b/g;

/** La respuesta lista para enseñar, o null si no vale. `nombres`: los de la mesa, que tampoco puede sacar por su cuenta. */
export function comprobar(crudo, { pregunta = "", nombres = [] } = {}) {
  if (typeof crudo !== "string") return null;
  let texto = crudo.replace(/^[\s\S]*<\/think>/i, "");
  if (/<\/?think|<\||\[INST|```|https?:|www\./i.test(texto)) return null;
  texto = texto.replace(/[*_#`~<>|{}[\]\\]/g, "").replace(/\p{Extended_Pictographic}|\ufe0f|\u200d/gu, "").replace(/^\s*(?:bot|asistente|respuesta)\s*:\s*/i, "").replace(/\s+/g, " ").trim().replace(/^["«“]+|["»”]+$/g, "").trim();
  if (/[^\p{Script=Latin}\d\s.,;:¡!¿?()'"«»“”‘’…–—-]/u.test(texto)) return null;
  const frases = texto.match(/[^.!?…]+(?:[.!?…]+|$)/g)?.map((f) => f.trim()).filter((f) => /\p{L}/u.test(f)) ?? [];
  // Si se cortó a media frase, esa no se enseña.
  if (frases.length > 1 && !/[.!?…]$/.test(frases.at(-1))) frases.pop();
  // Todo lo que dijo tiene que valer, no solo lo que se va a enseñar: si se equivocó en la tercera frase, no es de fiar.
  const todo = limpia(texto);
  if (NO.some((forma) => forma.test(todo))) return null;
  const suyos = limpia(pregunta);
  if (nombres.some((n) => { const l = limpia(n); return l && ` ${todo} `.includes(` ${l} `) && !` ${suyos} `.includes(` ${l} `); })) return null;
  // Saluda de más: si nadie le dijo hola, sobra. Y detrás de una frase entera, la segunda casi siempre estorba.
  if (frases.length > 1 && /^¡?hola\b.{0,3}$/i.test(frases[0]) && !/\b(?:hola|hey|que (?:onda|tal|hubo|pex|rollo)|quiubo\w*|buen[oa]s?|como (?:estas|andas))\b/.test(suyos)) frases.shift();
  // «¡Ando bien contento!» a quien dijo «ando bien contento»: la primera sobra.
  if (frases.length > 1) { const f = limpia(frases[0]); if (f.split(" ").length > 2 && ` ${suyos} `.includes(` ${f} `)) frases.shift(); }
  let sale = "";
  for (const f of frases.slice(0, 2)) if (sale.length < 28 && `${sale} ${f}`.length <= 200) sale = `${sale} ${f}`.trim();
  if (sale.length < 2) return null;
  const dicho = limpia(sale), largas = dicho.split(" ").length;
  if ((dicho.match(INGLES) ?? []).length > 1 || (largas > 5 && (dicho.match(CORRIENTES) ?? []).length === 0)) return null;
  // Repetir lo que le dijeron no es contestar. Un saludo o una felicitación corta sí se devuelve.
  const suyas = new Set(suyos.split(" ")), voltea = { mi: "tu", tu: "mi", estoy: "estas", me: "te", tengo: "tienes" }, repetidas = dicho.split(" ").filter((w) => suyas.has(w) || Object.entries(voltea).some(([a, b]) => b === w && suyas.has(a))).length;
  if (largas >= 4 && repetidas >= 0.8 * largas) return null;
  return /[.!?…]$/.test(sale) ? sale : `${sale}.`;
}
