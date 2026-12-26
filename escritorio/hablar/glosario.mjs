// Las palabras del póker, explicadas. Cada una: cómo se la llama (sin acentos) y qué es. La primera forma es su nombre.
const TODAS = {
  "orden de las manos": [["orden de las manos", "orden de manos", "orden van las manos", "que manos ganan", "mejor mano", "gana mas", "vale mas", "le gana a"], "De menor a mayor: carta alta, pareja, dos parejas, tercia, escalera, color, full, póker y escalera de color. Si dos tienen lo mismo, gana la de cartas más altas."],
  "cómo se juega": [["como se juega", "reglas"], "Cada quien recibe dos cartas y en la mesa salen cinco para todos. Se apuesta antes de verlas y cada vez que salen. Gana la mejor mano de cinco cartas, o el último que quede sin retirarse."],
  river: [["quinta carta", "ultima carta", "river", "riber", "rivers"], "El river es la quinta y última carta de la mesa. Después de ella hay una última ronda de apuestas."],
  turn: [["cuarta carta", "carta cuatro", "turn", "torn"], "El turn es la cuarta carta de la mesa. Sale después del flop y antes del river."],
  flop: [["tres primeras cartas", "primeras tres cartas", "3 primeras cartas", "flop", "flot"], "El flop son las tres primeras cartas de la mesa. Salen juntas, después de la primera ronda de apuestas."],
  preflop: [["preflop", "pre flop"], "Preflop es el principio de la mano: ya tienes tus dos cartas y en la mesa todavía no hay ninguna."],
  "ciega chica": [["ciega chica", "ciega pequena", "small blind", "sb"], "La ciega chica es la apuesta obligada más pequeña. La pone el que está a la izquierda de quien reparte; entre dos, la pone quien reparte."],
  "ciega grande": [["ciega grande", "big blind", "bb", "ciegas grandes"], "La ciega grande es la apuesta obligada mayor: lo que cuesta entrar en la mano. También sirve de medida: tus fichas se cuentan en ciegas grandes."],
  ciegas: [["ciegas", "ciega", "blinds", "blind"], "Las ciegas son dos apuestas obligadas, la chica y la grande. Las ponen por turno, antes de ver las cartas, para que siempre haya algo que ganar."],
  ante: [["ante", "antes obligatorio"], "El ante es una cantidad pequeña que ponen todos antes de empezar la mano, además de las ciegas."],
  retirarse: [["retirarse", "fold", "foldear", "foldeo", "retirada"], "Retirarse, o «fold», es dejar tus cartas y salir de la mano. No pones más, pero pierdes lo que ya habías puesto."],
  pasar: [["pasar", "check", "chequear", "cheque"], "Pasar, o «check», es seguir sin poner nada. Solo se puede si nadie ha apostado antes en esa ronda."],
  igualar: [["igualar", "call", "calear"], "Igualar, o «call», es poner lo mismo que apostó el otro para seguir en la mano."],
  subir: [["subir", "raise", "subida"], "Subir, o «raise», es poner más de lo que apostó el otro. Los demás tienen que igualarlo o retirarse."],
  resubir: [["resubir", "resubida", "reraise", "re raise", "3bet", "tres bet"], "Resubir es subir cuando otro ya había subido."],
  apostar: [["apostar", "apuesta", "bet"], "Apostar es ser el primero en poner fichas en esa ronda. Los demás tienen que igualar, subir o retirarse."],
  "ir con todo": [["allin", "ir con todo", "con todo", "apuestas todo", "todo dentro", "shove"], "Ir con todo, o «all in», es poner todas tus fichas. Ya no puedes hacer nada más en esa mano: esperas a ver quién gana."],
  farol: [["farol", "farolear", "faroles", "farolea", "bluf", "bluff", "faroleo", "apuestas sin nada", "apostar sin nada", "apuestas sin traer nada"], "Un farol, o «blof», es apostar con malas cartas para que los demás se retiren."],
  semifarol: [["semifarol", "semi farol"], "Un semifarol es apostar con una mano que todavía no gana, pero que puede mejorar con las cartas que faltan."],
  "bote lateral": [["bote lateral", "side pot", "bote aparte", "botes laterales"], "Un bote lateral sale cuando alguien va con todo y los demás siguen apostando. Lo que ponen de más va a otro bote, que el que fue con todo no puede ganar."],
  bote: [["bote", "olla"], "El bote son todas las fichas que se han puesto en la mano. Se lo lleva quien gana."],
  "botón": [["boton", "dealer", "repartidor", "crupier"], "El botón marca a quien reparte. Cambia de lugar en cada mano. Es buen sitio: después del flop habla al último."],
  pareja: [["pareja", "par", "parejas", "pares"], "Una pareja, o par, son dos cartas del mismo número: dos reyes, por ejemplo. Le gana a la carta alta."],
  "dos parejas": [["dos parejas", "doble par", "dos pares", "doble pareja"], "Dos parejas es tener dos pares distintos, como dos reyes y dos sietes. Le gana a una pareja y pierde con una tercia."],
  tercia: [["tercia", "trio", "tercias", "set", "trips"], "Una tercia son tres cartas del mismo número. Le gana a dos parejas y pierde con una escalera."],
  "escalera de color": [["escalera de color", "straight flush", "flor imperial", "escalera real", "royal flush", "escalera imperial"], "La escalera de color son cinco cartas seguidas del mismo palo. Es la mano más alta. Si llega hasta el as, se le dice escalera real."],
  escalera: [["escalera", "corrida", "straight", "escaleras"], "Una escalera son cinco cartas seguidas, del palo que sea. Le gana a una tercia y pierde con un color."],
  color: [["color", "flush", "colores"], "Un color son cinco cartas del mismo palo, aunque no vayan seguidas. Le gana a una escalera y pierde con un full."],
  full: [["full", "full house", "ful"], "Un full es una tercia y una pareja juntas. Le gana a un color y pierde con un póker."],
  "póker": [["poker", "poquer", "four of a kind"], "Un póker son las cuatro cartas del mismo número. Solo le gana una escalera de color."],
  "carta alta": [["carta alta", "carta mas alta", "high card"], "Carta alta es no tener ni una pareja. Entonces cuenta tu carta más grande."],
  kicker: [["kicker", "desempate", "acompanante"], "El kicker es la carta que desempata. Si dos tienen la misma pareja, gana quien tenga más alta la otra carta."],
  outs: [["outs", "out"], "Los outs son las cartas que faltan por salir y que te mejoran la mano."],
  proyecto: [["proyecto", "draw", "proyecto de color", "proyecto de escalera"], "Un proyecto es una mano a medias: te falta una carta para el color o la escalera."],
  palos: [["palo", "palos"], "Los palos son cuatro: corazones, diamantes, tréboles y picas. En el póker ninguno vale más que otro."],
  suited: [["suited", "mismo palo", "del mismo palo"], "«Suited» quiere decir que tus dos cartas son del mismo palo. Así es más fácil hacer color."],
  "estar corto": [["corto", "short stack", "corto de fichas"], "Estar corto es tener pocas ciegas grandes. Con diez o menos casi solo queda ir con todo o retirarse."],
  showdown: [["showdown", "ensenar las cartas", "mostrar las cartas"], "El showdown es el final de la mano: los que siguen enseñan sus cartas y se ve quién gana."],
  "posición": [["posicion"], "La posición es el orden en que hablas. Hablar al último es mejor: ya viste lo que hicieron los demás."],
  utg: [["utg", "under the gun", "primera posicion"], "UTG es el primero que habla antes del flop: el que está a la izquierda de la ciega grande. Es el sitio más difícil."],
  "slow play": [["slow play", "slowplay", "hacerse el debil", "jugar lento"], "Es jugar flojo una mano muy buena, para que los demás se confíen y pongan fichas."],
  "robar las ciegas": [["robar las ciegas", "robar", "robo", "steal"], "Robar las ciegas es subir antes del flop para que todos se retiren y quedarte con ellas."],
  "precio": [["odds", "pot odds", "precio", "probabilidades del bote"], "El precio es lo que tienes que poner comparado con lo que puedes ganar. Si pones 50 para ganar 150, te conviene si ganas más de 1 de cada 4 veces."],
  stack: [["stack", "stacks", "pila", "resto"], "El stack, o resto, son las fichas que tiene cada quien."],
  torneo: [["torneo", "sit and go", "sng"], "En un torneo todos empiezan con las mismas fichas y las ciegas van subiendo. Quien se queda sin fichas queda fuera, y cobran los últimos que quedan."],
  burbuja: [["burbuja", "bubble"], "La burbuja es cuando falta que caiga uno para que los demás ya tengan premio. Ahí conviene cuidar más las fichas."],
  recompra: [["recompra", "rebuy", "recomprar"], "Una recompra es comprar más fichas cuando te quedas sin ellas o con pocas, si la mesa lo permite."],
  "límite": [["no limit", "sin limite", "holdem", "texas holdem", "texas"], "Texas hold'em sin límite es este juego: dos cartas tuyas, cinco en la mesa, y puedes apostar todas tus fichas cuando quieras."],
  bot: [["un bot", "que es bot", "que significa bot"], "Un bot es un programa que juega o ayuda a jugar. Yo soy uno: te digo qué haría en cada momento."],
  mano: [["una mano"], "Una mano es cada vez que se reparten cartas, desde las ciegas hasta que alguien se lleva el bote. También se llama así a tus cartas."],
  muck: [["muck", "muckear"], "El muck es el montón de cartas tiradas: las de quienes se retiraron. «Muckear» es tirar las tuyas sin enseñarlas."],
  quemar: [["quemar", "carta quemada", "burn"], "Quemar es quitar una carta boca abajo antes de sacar las de la mesa. Se hace para que nadie haga trampa, y no cambia nada del juego."],
};
const FORMAS = Object.entries(TODAS).flatMap(([cual, [formas]]) => formas.map((f) => [f, cual])).sort((a, b) => b[0].length - a[0].length);
/** Las palabras sueltas del glosario, para enderezar las mal escritas. */
export const PALABRAS = [...new Set(FORMAS.flatMap(([f]) => f.split(" ")))].filter((w) => w.length > 2);

/** La palabra del póker que hay en una frase ya limpia, o null. La más larga gana: «bote lateral» antes que «bote». */
export function buscarPalabra(limpio) {
  const t = ` ${limpio.replace(/\b(?:jug\w+|jueg\w+|del?|en|para) (?:el |al |de )?poke?r\b/g, "")} `;
  const cual = FORMAS.find(([f]) => t.includes(` ${f} `))?.[1] ?? null;
  return cual === "suited" && / color /.test(t) ? "color" : cual;
}
export const queEs = (cual) => TODAS[cual][1];
export const CUANTAS = Object.keys(TODAS).length;
// Si los dos tienen lo mismo.
const LO_MISMO = { "carta alta": "Si nadie tiene pareja, gana la carta más alta; si es igual, la que sigue.", pareja: "Si los dos tienen pareja, gana la más alta. Si es la misma, gana quien tenga más alta otra carta: el kicker.", "dos parejas": "Si los dos tienen dos parejas, gana quien tenga la pareja más alta: ases y doses le ganan a reyes y reinas. Si es igual, cuenta la segunda, y luego la carta que sobra.", tercia: "Si los dos tienen tercia, gana la del número más alto.", escalera: "Si los dos tienen escalera, gana la que llega más alto. El palo no cuenta.", color: "Si los dos tienen color, gana quien tenga la carta más alta de ese palo.", full: "Si los dos tienen full, gana la tercia más alta.", "póker": "Si los dos tienen póker, gana el del número más alto.", "escalera de color": "Gana la que llega más alto." };
const ORDEN = ["carta alta", "pareja", "dos parejas", "tercia", "escalera", "color", "full", "póker", "escalera de color"];

/** «¿Qué gana, color o escalera?»: null si no se comparan dos manos. */
const DE_CADA = { pareja: "44 de cada 100", "dos parejas": "23 de cada 100", tercia: "5 de cada 100", escalera: "5 de cada 100", color: "3 de cada 100", full: "3 de cada 100", "póker": "1 de cada 600", "escalera de color": "1 de cada 3,200" };
const SALE_MAS = /\b(?:sale|salen|cae|caen|aparece\w*|se dan?|se hacen?|toca|tocan)\b.*\b(?:mas|menos)\b|\bmas (?:comun|comunes|facil|probable|dificil|rar[oa]|seguido)\b|\b(?:cada cuanto|que tan seguido|cuantas veces) (?:sale|salen|cae|caen|se da|se hace|aparece|toca)\b|\bque tan (?:comun|facil|dificil|rar[oa]|probable)\b/;
/** Qué sale más veces, o cada cuánto sale una mano con las siete cartas. Null si no se pregunta eso. */
function cadaCuanto(limpio, hay, con) {
  if (!SALE_MAS.test(limpio) || hay.length === 0 || hay.includes("carta alta")) return null;
  const [a, b] = hay;
  return b ? `Sale más veces ${con[b]}: por eso ${con[a]} vale${a === "dos parejas" ? "n" : ""} más.` : `Con las siete cartas ya fuera, ${con[a]} sale${a === "dos parejas" ? "n" : ""} unas ${DE_CADA[a]} veces.`.replace("unas 1 de", "1 de");
}
export function cualGana(limpio) {
  if (!SALE_MAS.test(limpio) && !/\b(?:gana\w*|vale\w*|mejor|mayor|mas alto|o)\b/.test(limpio)) return null;
  let t = ` ${limpio} `;
  const hay = [];
  for (const [f, cual] of FORMAS) if (ORDEN.includes(cual) && t.includes(` ${f} `)) { hay.push(cual); t = t.replaceAll(` ${f} `, " "); }
  const [a, b] = [...new Set(hay)].sort((x, y) => ORDEN.indexOf(y) - ORDEN.indexOf(x));
  const con = { "carta alta": "la carta alta", pareja: "la pareja", "dos parejas": "dos parejas", tercia: "la tercia", escalera: "la escalera", color: "el color", full: "el full", "póker": "el póker", "escalera de color": "la escalera de color" };
  const sale = cadaCuanto(limpio, b ? [a, b] : a ? [a] : [], con);
  if (sale) return sale;
  if (b) return `Gana ${con[a]}: vale más que ${con[b]}.`;
  const dosVeces = a && FORMAS.some(([f, cual]) => cual === a && new RegExp(`\\b${f}\\b.*\\b(?:gana|contra|o)\\b.*\\b${f}\\b`).test(limpio));
  return a && (dosVeces || /\b(?:los dos|ambos|dos (?:personas )?tienen|el mismo|la misma|lo mismo|empat\w+)\b/.test(limpio)) ? LO_MISMO[a] : null;
}
/** La clase de mano que se nombra, para compararla con la mía: «una tercia» → 3. Null si ninguna. */
export function queMano(limpio) {
  const t = ` ${limpio} `, hay = FORMAS.find(([f, cual]) => ORDEN.includes(cual) && t.includes(` ${f} `) && !(cual === "póker" && /\b(?:jugar|juego|del?) (?:al |de )?poke?r\b/.test(limpio)));
  return hay ? ORDEN.indexOf(hay[1]) : null;
}
