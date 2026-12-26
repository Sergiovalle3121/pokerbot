// Lo que se puede sacar de una frase con reglas: palabras limpias, personas, cantidades, cartas y jugadas.
import { HACE_OTRO, HAGO_YO } from "./verbos.mjs";

const CAMBIA = [
  [/\b(?:xq|pq|porq|porqe|xk|xke|xque|pk|pq|porke|x que|por q|por k|por ke)\b/g, "por que"], [/\bporque\b/g, "por que"], [/\b(?:q|k|ke|qe)\b/g, "que"], [/\b(?:pa|p)\b/g, "para"], [/\b(?:tmb|tb|tambn)\b/g, "tambien"], [/\bd\b/g, "de"], [/\bqien\b/g, "quien"], [/\bola\b/g, "hola"], [/\btubier/g, "tuvier"], [/\b(?:orita|horita|aorita)\b/g, "ahorita"], [/\b(?:toy|stoy)\b/g, "estoy"], [/\b(?:aki|aqi)\b/g, "aqui"], [/\bkiero\b/g, "quiero"], [/\b(?:ps|pz|pos)\b/g, "pues"], [/\bnomas\b|\bno mas\b/g, "nomas"], [/\bpara atras\b/g, "atras"], [/\b(?:arrimo|arrimar|arrimarle|atasco|recargo|deposito)\b/g, (w) => (/r$/.test(w) ? "meter" : /e$/.test(w) ? "meterle" : "meto")], [/\b(?:bajar|quitar|rajar|zafar|abrir)me (?:de )?(?:esta|esa|aqui|la mano)\b/g, "retirarme"], [/\b(?:me )?(?:puedes|podrias|pudieras) (?:decir|explicar|contar|platicar)(?:me)?\b|\b(?:quiero|quisiera|me gustaria) saber\b/g, "dime"], [/\bmano (?:numero )?(uno|dos|tres|cuatro|cinco|seis|siete|ocho|nueve|diez)\b/g, (todo, n) => `mano ${"uno dos tres cuatro cinco seis siete ocho nueve diez".split(" ").indexOf(n) + 1}`], [/\bque (?:rayos|diablos|demonios|chingados|carajos|fregados|cuernos) (es|son|hago|significa)\b/g, "que $1"], [/\b(?:la|se la|me la) (?:vuelve|vuelven) a subir\b/g, "me resuben"], [/\b(?:vuelve|vuelven) a subir\b/g, "resube"], [/\b(?:digamos|ponle|pongamos|supon|supongamos|suponiendo|imagina(?:te|nos)?|en caso de|haz de cuenta) que (?:si )?/g, "si "], ...["primer(?:a|o)?", "segund[ao]", "tercer[ao]?", "cuart[ao]", "quint[ao]", "sext[ao]", "septim[ao]", "octav[ao]", "noven[ao]", "decim[ao]"].map((x, k) => [new RegExp(`\\b${x} (?=mano\\b)mano\\b(?! (?:que me|del torneo))`, "g"), `mano ${k + 1}`]), [/\b(?:tres|3) (?:cartas )?iguales\b/g, "una tercia"], [/\b(?:cuatro|4) (?:cartas )?iguales\b/g, "un poker"], [/\b(?:cinco|5) (?:cartas )?(?:del mismo palo|del mismo color)\b/g, "un color"], [/\b(?:cinco|5) (?:cartas )?(?:seguidas|corridas|en fila)\b/g, "una escalera"],
  [/\ba(?:ll?|l) ?in+\b/g, "allin"], [/\bcheck?\b/g, "check"], [/\bblof(\w+)/g, "farol$1"], [/\bbluff?\w*/g, "farolea"], [/\b(?:pozo|pot)\b/g, "bote"], [/\bcompu\b/g, "computadora"], [/\bxfa\b/g, "por favor"], [/\bgrax\b/g, "gracias"],
];
/** Minúsculas, sin acentos ni signos, y con las abreviaturas dichas enteras. */
export function limpia(texto) {
  let t = ` ${String(texto).toLowerCase().normalize("NFD").replace(/\p{M}/gu, "")} `.replace(/(\d)[,.](?=\d{3}(?!\d))/g, "$1").replace(/(\d+)[.,](\d+) ?k\b/g, (_, a, b) => String(Math.round(Number(`${a}.${b}`) * 1000))).replace(/\b(\d+) ?k\b/g, "$1000");
  t = t.replace(/[^a-z0-9]+/g, " ").replace(/([a-z])\1{2,}/g, "$1");
  t = t.replace(/\b(con|tuviera|tubiera|trajera|tengo|traigo|fuera|fueran|trae|tiene) ([akqj]) (?:y )?([akqjt2-9])\b/g, "$1 $2$3"); // «con k q» son cartas, no «que que»
  t = t.replace(/\b(10|[2-9kqj])s\b/g, "$1"); // «par de 8s»
  for (const [de, a] of CAMBIA) t = t.replace(de, a);
  return t.replace(/\s+/g, " ").trim();
}

/** Cuántas letras cambian entre dos palabras, contando dos cambiadas de sitio como una. Con más de `tope`, tope + 1. */
export function lejos(a, b, tope = 2) {
  if (Math.abs(a.length - b.length) > tope) return tope + 1;
  let antes = [], fila = Array.from({ length: b.length + 1 }, (_, j) => j);
  for (let i = 1; i <= a.length; i++) {
    const otra = [i];
    for (let j = 1; j <= b.length; j++) {
      otra[j] = Math.min(fila[j] + 1, otra[j - 1] + 1, fila[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) otra[j] = Math.min(otra[j], antes[j - 2] + 1);
    }
    [antes, fila] = [fila, otra];
  }
  return Math.min(fila[b.length], tope + 1);
}

// --- Personas ---------------------------------------------------------------------------------------

// Cómo se le dice a la gente: «pepe» es José. Solo si en la mesa no hay otro que se llame así.
const APODOS = { pepe: "jose", chepe: "jose", paco: "francisco", pancho: "francisco", lupe: "guadalupe", lupita: "guadalupe", chuy: "jesus", nacho: "ignacio", quique: "enrique", kike: "enrique", beto: "alberto roberto humberto norberto", tono: "antonio", memo: "guillermo", lalo: "eduardo", neto: "ernesto", poncho: "alfonso", gabo: "gabriel", chava: "salvador", chela: "graciela", concha: "concepcion", lola: "dolores", charly: "carlos", monse: "montserrat", roge: "rogelio", juancho: "juan", lucha: "luz", mari: "maria", meche: "mercedes", moy: "moises", nando: "fernando", rafa: "rafael", rulo: "raul", tere: "teresa", vicky: "victoria" };
/** Lo que queda de un nombre sin «-ito», «-ita» ni las vocales del final: «carlita» y «carla» dan «carl». */
const raiz = (w) => w.replace(/(?:c?it[oa]s?|c?ill[oa]|uch[oa])$/, "").replace(/(?<=..)[aeiou]+$/, "");

/** Cambia cada nombre de la mesa por `_p` y dice de quiénes son. `conoce(palabra)`: si es una palabra corriente, no un nombre mal escrito. */
export function personas(texto, gente, conoce = () => false, crudo = texto) {
  let t = ` ${texto} `;
  const salen = [], quita = (que, asiento) => {
    const donde = t.indexOf(` ${que} `);
    if (donde < 0) return false;
    t = `${t.slice(0, donde)} _p ${t.slice(donde + que.length + 2)}`;
    salen.push([donde, asiento]);
    return true;
  };
  const suyos = gente.map((p) => ({ asiento: p.asiento, limpio: limpia(p.nombre), nombre: p.nombre })).filter((p) => p.limpio).sort((a, b) => b.limpio.length - a.limpio.length);
  // Quien se llama como una palabra corriente («Paso», «Fichas») tiene que venir escrito tal cual, con su mayúscula.
  for (const { asiento, limpio, nombre } of suyos) if (limpio.includes(" ") || !conoce(limpio) || (nombre !== nombre.toLowerCase() && crudo.slice(1).includes(nombre))) quita(limpio, asiento);
  // «Ana» por «Ana María», si no hay otra Ana; con una falta, «rojelio»; y «carlita» o «pepe».
  for (const { asiento, limpio } of suyos) {
    const [primera] = limpio.split(" ");
    if (salen.some(([, a]) => a === asiento) || primera.length < 3 || conoce(primera) || suyos.filter((p) => p.limpio.split(" ")[0] === primera).length > 1) continue;
    if (primera !== limpio && quita(primera, asiento)) continue;
    const libres = t.trim().split(" ").filter((w) => w.length >= 3 && !/\d|_/.test(w) && !conoce(w)), otra = (w) => suyos.some((p) => p.asiento !== asiento && (p.limpio.split(" ")[0] === w || raiz(p.limpio.split(" ")[0]) === raiz(w)));
    const suya = libres.find((w) => w.length >= 4 && primera.length >= 4 && lejos(w, primera, 1) <= 1) ?? libres.find((w) => !otra(w) && ((/it[oa]s?$|ill[oa]$|uch[oa]$/.test(w) && raiz(w) === raiz(primera)) || primera.startsWith(w) || (Object.hasOwn(APODOS, w) && APODOS[w].split(" ").includes(primera))));
    if (suya) quita(suya, asiento);
  }
  return { texto: t.trim().replace(/\s+/g, " "), personas: salen.sort((a, b) => a[0] - b[0]).map(([, a]) => a) };
}

// --- Cartas -----------------------------------------------------------------------------------------

export const RANGO = { as: 12, ases: 12, aces: 12, rey: 11, reyes: 11, reina: 10, reinas: 10, dama: 10, damas: 10, jota: 9, jotas: 9, jack: 9, jacks: 9, diez: 8, dieces: 8, nueve: 7, nueves: 7, ocho: 6, ochos: 6, siete: 5, sietes: 5, seis: 4, seises: 4, cinco: 3, cincos: 3, cuatro: 2, cuatros: 2, tres: 1, treses: 1, dos: 0, doses: 0, a: 12, k: 11, q: 10, j: 9, t: 8, 10: 8, 9: 7, 8: 6, 7: 5, 6: 4, 5: 3, 4: 2, 3: 1, 2: 0 };
const PALO = { treboles: 0, trebol: 0, diamantes: 1, diamante: 1, corazones: 2, corazon: 2, picas: 3, pica: 3, espadas: 3, espada: 3 };
const R = "(as|ases|aces|rey|reyes|reinas?|damas?|jotas?|jacks?|diez|dieces|nueves?|ochos?|sietes?|seis|seises|cincos?|cuatros?|tres|treses|dos|doses|10|[2-9])", P = "(?: de (trebol(?:es)?|diamantes?|corazon(?:es)?|picas?|espadas?))?";
const DOS = new RegExp(`\\b(?:un |una )?${R}${P} ?(?:y |con |e )?(?:un |una )?${R}${P}\\b`), PAR = new RegExp(`\\b(?:par|parcito|pareja|parejita|dos|otro par|otros dos) (?:de )?(?:los )?${R}\\b`), PEGADAS = /\b(10|[akqjt2-9])(10|[akqjt2-9]) ?(s|o|suited|off)?\b/, UNA = new RegExp(`\\b(?:un|una|otro|otra|el|la) ${R}${P}\\b`);
const PLURAL = /^(?:ases|aces|reyes|reinas|damas|jotas|jacks|dieces|nueves|ochos|sietes|seises|cincos|cuatros|treses|doses)$/;

/**
 * Las dos cartas de que se habla: { cartas: [{ r, p }, { r, p }], mismo, texto }, con `_c` en su sitio; o null. `p`, el palo,
 * es null si no se dijo. `mismo`: del mismo palo, si se dijo.
 */
export function cartas(texto) {
  const mismo = /\b(?:suited|(?:del )?mismo palo|del mismo color|iguales de palo)\b/.test(texto) ? true : /\b(?:off ?suit|palos? distintos?|diferente palo|distinto palo)\b/.test(texto) ? false : null;
  const da = (hay, a, b, m = mismo) => ({ cartas: [a, b], mismo: m ?? (a.p !== null && b.p !== null ? a.p === b.p : null), texto: texto.replace(hay, " _c ").replace(/\s+/g, " ").trim() });
  const par = PAR.exec(texto);
  if (par && !(par[0].startsWith("dos ") && !PLURAL.test(par[1]))) return da(par[0], { r: RANGO[par[1]], p: null }, { r: RANGO[par[1]], p: null });
  const dos = DOS.exec(texto);
  // «2 3» o «dos veces» no son cartas: al menos una con nombre de carta, o las dos juntas con «y».
  if (dos && (/as|rey|rein|dama|jota|jack/.test(`${dos[1]} ${dos[3]}`) || / y /.test(dos[0]) || dos[2] || dos[4])) return da(dos[0], { r: RANGO[dos[1]], p: PALO[dos[2]] ?? null }, { r: RANGO[dos[3]], p: PALO[dos[4]] ?? null });
  for (const hay of texto.matchAll(new RegExp(PEGADAS, "g"))) {
    const [todo, a, b, s] = hay, numeros = /^\d+$/.test(a + b);
    const dicho = new RegExp(`\\b(?:harias con|haria con|tuviera|trajera|tuviese) (?:un )?${todo}\\b(?! (?:fichas|ciegas|mil))`).test(texto); // «¿qué harías con 72?»
    if (/^(?:at|ja|ka|ta)$/.test(todo) || (numeros && !dicho && !(a === b && /\b(?:tuviera|tuviese|trajera|tengo|traigo|con|par|cartas|mano|fueran?|tocaran?|como)\b/.test(texto)))) continue;
    return da(todo, { r: RANGO[a], p: null }, { r: RANGO[b], p: null }, s === "s" ? true : s === "o" ? false : mismo);
  }
  const varios = texto.split(" ").find((w) => PLURAL.test(w));
  if (varios) return da(varios, { r: RANGO[varios], p: null }, { r: RANGO[varios], p: null });
  return null;
}
/** Una sola carta, «un as», «otra de picas»: { r, p } con lo que se dijera, o null. */
export function unaCarta(texto) {
  const una = UNA.exec(texto);
  if (una) return { r: RANGO[una[1]], p: PALO[una[2]] ?? null };
  const palo = /\b(treboles|trebol|diamantes?|corazon|corazones|picas?|espadas?)\b/.exec(texto);
  return palo ? { r: null, p: PALO[palo[1]] } : null;
}

/** «Si trae dos de picas»: el palo de sus dos cartas, o null. */
export const dosDe = (texto) => { const p = /\b(?:dos|2|puras|las dos) (?:cartas )?(?:son )?(?:de )?(trebol(?:es)?|diamantes?|corazon(?:es)?|picas?|espadas?)\b/.exec(texto)?.[1]; return p ? PALO[p] : null; };

// --- Cantidades y jugadas -----------------------------------------------------------------------------

export const UNIDAD = { diez: 10, quince: 15, veinte: 20, treinta: 30, cuarenta: 40, cincuenta: 50, sesenta: 60, setenta: 70, ochenta: 80, noventa: 90, cien: 100, ciento: 100, doscientos: 200, doscientas: 200, trescientos: 300, trescientas: 300, cuatrocientos: 400, cuatrocientas: 400, quinientos: 500, quinientas: 500, seiscientos: 600, seiscientas: 600, setecientos: 700, setecientas: 700, ochocientos: 800, ochocientas: 800, novecientos: 900, novecientas: 900 };
const CHICO = { dos: 2, tres: 3, cuatro: 4, cinco: 5, seis: 6, siete: 7, ocho: 8, nueve: 9 };
/** El primer número de fichas de la frase, escrito con cifras o con letras; o null. */
export function cantidad(texto) {
  const cifras = /(?:^| )(\d{1,7})(?= |$)/.exec(texto);
  if (cifras) return Number(cifras[1]);
  let suma = 0, hay = false;
  for (const w of texto.split(" ")) {
    if (w in UNIDAD) { suma += UNIDAD[w]; hay = true; } else if (w === "mil") { suma = Math.max(1, suma || CHICO[anterior(texto, "mil")] || 1) * 1000; hay = true; } else if (hay && w !== "y") break;
  }
  return hay ? suma : null;
}
const anterior = (texto, w) => { const p = texto.split(" "); return p[p.indexOf(w) - 1]; };

// En México «me voy», «me rajo» o «la suelto» es retirarse, y «voy» a secas, igualar: por eso va primero lo que solo se dice de una manera.
const JUGADAS = [
  ["todo", /\ballin\b|\b(?:va|voy|ir|iria|vas|van|vaya|fuera|empuj\w*|avient\w+|aventar\w*|ech\w+|met\w+|pon\w+|apuest\w+|apostar\w*|sub[oei]\w*|juego|jugar\w*|paga|pago)(?: \w+){0,2} tod[oa]s?\b(?! los| las (?!fichas))|\b(?:con|a|por) todo\b|\b(?:mi|el) resto\b|\bme la (?:voy a )?(?:juego|jugar|rifo|rifar)\b|\btodas mis fichas\b|\btodo lo que (?:tengo|traigo|me queda)\b/],
  ["retirarse", /\bno (?:le |la |les |se la )?(?:pago|pagar|voy|entro|entrar|igualo|igualar|acepto)\b|\bno la (?:veo|juego)\b|\b(?:avient|aventar|avent|tir|dej|suelt|bot)\w*(?:las)? (?:las cartas|mis cartas|las dos|la mano|esta mano|est[ao]s?)\b/],
  ["subir", /\b(?:re)?(?:sub(?:o|e|es|a|as|en|an|ir|irle|irla|iera|ieran|imos|irme|iendo|iendole)|apuest(?:o|a|as|e|en|an)|apost(?:ar|arle|ara|aras|aba|ando)|aument(?:o|a|ar|e)|met(?:en?|o|er|erle)|avient(?:o|a|an)|aventar(?:le)?|raise|le echo|3bet|(?:regres|devuelv|revient|contest|contraatac|dobl)(?:a|an|e|en)|dobl(?:o|a|ar|arle)|tripli(?:co|ca|car|carle)|farole(?:o|ar|arlo|arla|arlos))\b|\b(?:hacer|hago|haga|hacerle|meto|meter|meterle|echo|echar|un buen) un (?:farol\w*|blof\w*)\b|\b(?:pongo|poner|ponerle|pon(?:e|en|ga|gan)|doy|darle|pico|clavo|tiro|tirarle|echo|echar|echarle|echa|echan|eche|meter|meterle)(?: (?:otros?|unos?|unas|como|de))? (?:\d+|el doble|el triple|(?:tres|cuatro|cinco|seis|ocho)?cient[oa]s|mil|mas)\b/],
  ["pasar", /\b(?:paso|pasar|pasas|pasaras?|pasarias?|pasa|pase|pasan|pasando|check|checo|cheque\w*)\b/],
  ["retirarse", /\bme (?:retir\w+|salgo|salga|salia|saliera|sali|rajo|raje|rajara|bajo|baje|bajara|quito|abro|fuera de|fui|iria|echo atras|hago atras)\b|\bme voy\b(?! (?:a|al|con|por|yendo)\b)|\b(?:retirar|salir|rajar|bajar|abrir)(?:me|se|te)?\b|\bretirandome\b|\bretir\w+|\b(?:irme|echarme atras|hacerme atras|echarse atras)\b|\b(?:l[ao]s?|est[aeo]s?|mis cartas) (?:dejo|suelto|tiro|boto|deja|suelta|tira|solte|deje|tire|soltara|dejara|tirara)\b|\b(?:dej|solt|tir|bot)ar(?:l[ao]s?)?(?: (?:l[ao]s?|mis|est[aeo]s?|mano|cartas))?\b|\b(?:suelto|dejo|tiro|boto|tire|solte)\b|\bfold\w*|\bse (?:va|sale|raja|baja|tira|quita|abre|van|salen|rajan|bajan)\b(?! (?:a|al|con)\b)/],
  ["igualar", /\b(?:igual(?:o|a|ar|as|e|en|aras?|arias?|ara|an|ando)|pag(?:o|a|ar|as|ue|uen|arias?|aras?|ara|an|arle|arla|ando|ue)|call|calleo|calear|acepto|(?:le|la|les) entr(?:o|a|ar)|entrarle|(?:la|se la|me la) (?:veo|ve|ven|sigue|siguen|aguanta)|me (?:sigue|siguen|aguanta|aguantan|quedo|ve))\b(?! (?:buena|bien|mal))|\b(?<!\b(?:me|como|que|cuanto|cuantas|donde|lugar|puesto|si no) )voy(?= (?:nomas|no|o|con (?:esta|esto|estas)|entonces|mejor|verdad|igual|yo)\b|$)/],
];
/** La jugada de que se habla, o null: retirarse, pasar, igualar, subir o todo. */
export function jugada(texto) {
  const t = texto.replace(/\bque pasa(?:ria)? si\b|\bque pas[oa]\b|\bmano pasada\b|\bla pasada\b|\b(?:se )?me paso (?!a |con )/g, " ").replace(/\s+/g, " ").trim();
  return JUGADAS.find(([, forma]) => forma.test(t))?.[0] ?? null;
}
/** «El doble», «la mitad del bote»: { por, de: "apuesta" | "bote" }, o null. */
export function relativa(texto) {
  const bote = /\b(la mitad|media|medio|tres cuartos|dos tercios|el doble|todo|el|un)(?: de| del| de el)? bote\b/.exec(texto)?.[1];
  if (bote && /\b(?:apuest\w*|apost\w*|sub\w+|met\w+|pon\w+|echo|mitad|medio)\b/.test(texto)) return { de: "bote", por: { "la mitad": 0.5, media: 0.5, medio: 0.5, "tres cuartos": 0.75, "dos tercios": 0.67, "el doble": 2 }[bote] ?? 1 };
  const veces = /\b(?:doble|dobl(?:o|a|ar|arle))\b/.test(texto) ? 2 : /\btripl\w+/.test(texto) ? 3 : null;
  return veces && { de: "apuesta", por: veces };
}

const YO = new RegExp(`\\b(?:${HAGO_YO}|subiera|apostara|pagara|igualara|pasara|metiera|allin|check|call|le entro)\\b`);
export const VERBO = HACE_OTRO;
const OTRO = new RegExp(`\\b(?:(?:y|pero|luego|despues|entonces)(?: \\w+){0,4}?|(?:me|_p|todos|alguien|el|ella|ellos)(?: \\w+){0,2}?) ${VERBO}\\b`);
/** «Si apuesto y me suben a 400»: lo que haría yo y lo que haría el otro, { mio, suyo }, dos trozos de la frase; o null. */
export function dosPasos(texto) {
  const yo = YO.exec(texto);
  if (!yo || !(/\b(?:si|cuando|imagina|supon|digamos|ponle)\b/.test(texto.slice(0, yo.index)) || /\b(?:y|pero) (?:y )?(?:si|luego|despues|cuando)\b/.test(texto.slice(yo.index)))) return null;
  const desde = yo.index + yo[0].length, otro = OTRO.exec(texto.slice(desde));
  return otro && { mio: texto.slice(yo.index, desde + otro.index).trim(), suyo: texto.slice(desde + otro.index).trim() };
}
/** «Ya me dio miedo, mejor la tiro», «ando con ganas de meter todo»: lo que haría yo, dicho en medio de la frase. */
const DESEO = /\b(?:mejor|creo que|ganas de|quiero|quisiera|prefiero|voy a|pienso|pensando en|se me antoja|me late|me conviene mas|deberia|debo|tengo que|tendria que|convendria|seria mejor|se me hace que|estoy por|(?:hago|haria) (?:bien|mal) (?:en|si)|(?:es|seria) (?:buena|mala) idea|(?:esta|estaria) (?:bien|mal)(?: si)?) (?:ya )?(.+)$/;
/** Empieza por lo que haría yo, y no pregunta otra cosa. */
export function esMia(texto, dentro = true) {
  if (/\b(?:hubiera|hubiese|debi|hubieramos)\b/.test(texto)) return false;
  const deseo = dentro && !/^(?:por que|que|como|cual|quien|cuant[oa]s?|a|de|con)\b/.test(texto) ? DESEO.exec(texto)?.[1] : null;
  if (deseo && esMia(deseo, false)) return true;
  return /^(?:(?:y|o|mejor|entonces|pues|que tal|si|creo que|yo|prefiero|quiero|voy a|puedo|podria|debo|neta|de plano|nomas|solo|ahora|a poco|le|la|lo|los|las|les|se|me|no|esta|bueno) )*(?:(?:re)?subo|subir(?:l[aeo]s?|me)?|apuesto|apostar(?:l[aeo]s?|me)?|pago|pagar(?:l[aeo]s?|me)?|igualo|igualar(?:l[aeo]s?|me)?|paso|pasar|voy|meto|meter(?:l[aeo]s?|me)?|aviento|aventar(?:l[aeo]s?|me)?|echo|echar(?:l[aeo]s?|me)?|pongo|poner(?:l[aeo]s?|me)?|doblo|doblar(?:l[aeo]s?|me)?|triplico|(?:hacer|hago|hacerle|meterle|meto) un (?:farol\w*|blof\w*)|faroleo|farolear(?:l[aeo]s?|me)?|asusto|allin|check|call|fold(?:eo|ear)?|entro|entrar(?:l[aeo]s?|me)?|retiro|retirarme|salgo|salirme|rajo|rajarme|bajo|bajarme|irme|dejo|dejar(?:l[aeo]s?|me)?|suelto|soltar(?:l[aeo]s?|me)?|tiro|tirar(?:l[aeo]s?|me)?|boto|la juego|jugarmela|rifo|hago (?:check|call|fold|allin|atras))\b/.test(texto)
    && jugada(texto) !== null && texto.split(" ").length <= 9 && !/\b(?:por que|que hago|cuant[oa]s?|quien|como|hice|cartas|mano (?:pasada|anterior)|ayer|ellos|o (?:me |le |la |no )?(?:\w+o|\w+arme|irme)\b)|\bo no$|\b(?:hubiera|hubiese|debi|demasiado|mucho|seguido|pasada|la anterior|la otra|hace rato|cerveza|refresco|vaso|agua|bano|pierdo|alcanza|asi nomas|voy (?:mejor|peor) que|a (?:mi|un|una|otr[oa]))\b(?! bote)|\bsi (?:me|el|ella|alguien|_p|va|sube|resube|paga|apuesta|pasa)\b|\bme paso\b|\bcomo le hago\b|_c/.test(texto.replace(/^y si /, ""));
}
/** De «si Ana pone 500, ¿me quedo o me voy?», lo que hace Ana: ni lo mío de después ni lo de antes. */
export const loSuyo = (texto) => { const m = new RegExp(`\\b(?:_p|el|ella|alguien|uno|otros?|dos|todos|nadie|demas|me|ell[oa]s)(?: \\w+){0,6}? (?:${VERBO}|(?:va a|puede|quiere|es capaz de) (?:re)?(?:subir|apostar|meter|pagar|igualar|echar|ir))\\b.*$`).exec(texto); return m && m[0].replace(/ (?:y |ahi |entonces )?(?:que hago|que procede|me (?:quedo|voy|salgo|rajo|retiro|aguanto)|(?:le|la|lo|les)? ?(?:pago|pagarias?|sigo|entro|aguanto|igualo|veo|tiro)|conviene|debo|esta bien|aguanto|o me)\b.*$/, ""); };
