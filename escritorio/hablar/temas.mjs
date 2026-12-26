// El parecido con los ejemplos: qué palabras, trozos de palabra e ideas van con cada tema. Siempre aprende lo mismo.

// Palabras distintas que quieren decir lo mismo: así entiende las que no salen en los ejemplos.
const IDEAS = Object.entries({
  gana: "gana ganan gano ganar ganaria ganarme vence vencen tumba tumban mata matan truena aplasta aplastan revienta quiebra parte parten supera superan derrota",
  buena: "buena buenas bueno buenos bien chida chido padre fuerte fuertes fregona perrona rifada decente jala sirve sirven vale valen",
  mala: "mala malas malo malos fea feas basura floja flojas debil gacha gacho chafa pesima horrible porqueria",
  error: "regue regado regar regando cague cagar cagado equivoque equivocado equivocar error errores falle fallado fallar fallas mal metida pata",
  explica: "explica explicame explicarme explicas justifica justificame justifica razon razones motivo motivos logica porque aclara aclarame fundamento sentido caso chiste",
  pasado: "pasada pasado anterior ultima ultimo antes rato paso gano perdi perdio gane quedo acabo termino llevo hizo fue tuve tenia traia",
  toca: "pique picar puse poner pongo apunte apunto apuntar marque marcar aprete apretar presione toque tocar registro registrar anoto anotar di dar",
  llega: "llego llegaron vino vinieron junto sumo sumar agrega agregar agrego meto meter entrar entrarle unir sienta",
  sefue: "fue fueron levanto levantaron salio sacar saco quitar quito borrar elimino eliminar",
  gente: "amigos amigo cuates cuate compadre compa compas primo hermano rivales contrarios todos ellos demas otros estos aquellos",
  agresivo: "agresivo agresiva aventado aventada arriesgado entron entrona loco loca bravo brava atrevido lanzado suelto suelta avienta blofea farolea miente mentiroso picudo",
  cuidado: "cuidado cuido miedoso miedosa miedo apretado apretada raja rajon rajona conservador cauteloso prudente timido asusta",
  riesgo: "peligroso peligrosa peligro temible duro dura",
  fichas: "fichas ficha stack lana monton pila",
  mano: "mano cartas carta juego jugada par",
  salir: "salir salga sale salen caer cae caiga venga viene llegue llegar toque ligar ligo ligue completar pegue pegar",
  confia: "confiar confio confia confiable fiar fio creer creerte creo fe acertado acertada atinas atina atinado aciertas aciertan seguro fijo",
  tu: "eres tienes puedes sabes juegas haces piensas aprendes vas estas te tu ti contigo podrias serias",
  saludo: "hola hey quiubo onda buenas buenos noches tardes dias saludos",
  mucho: "mucho mucha muchas muchisimo dineral carisimo caro cara monton bastante demasiado demasiada exagerado exageras fortuna",
  premio: "premio premios cobrar cobro cobran cobra campeon campeonato pago pagan toca",
  duele: "duele dolor enfermo enferma gripa cruda crudo mareado hospital medico",
  fiesta: "cumpleanos aniversario navidad feliz felicidades boda regalo regalaron regalo fiesta pinata",
  relajo: "chiste chistes chistoso risa jaja jajaja jajajaja broma cuento cuenta platica platicando canta",
  aprende: "aprendes aprender aprendiste estudiaste entrenaste entrenaron ensenaron acuerdas recuerdas memoria guardas",
  prisa: "rapido apurate esperan esperando turno",
  baraja: "trebol treboles corazon corazones pica picas diamante diamantes palo palos",
  figura: "as ases rey reyes reina reinas jota jotas",
  juegos: "escalera color tercia full poker par pares pareja parejas trio",
  comida: "cena cenar comer comida hambre tacos pizza papas botana cerveza chela refresco agua hielos cafe salsa",
  vida: "casa trabajo chamba esposa novia novio perro hijos escuela dormir madrugar flojera zapatos ropa carro coche camion vecino vecina suegra mama papa hija hijo tio tia perro gato jefe tele serie cancion rola calle doctor sueno cansado calor frio lluvia musica pelicula partido",
}).flatMap(([idea, palabras]) => palabras.split(" ").map((w) => [w, idea]));
const IDEA = new Map(); for (const [w, idea] of IDEAS) IDEA.set(w, [...(IDEA.get(w) ?? []), `@${idea}`]);
/** La palabra sin su final: «retirarme», «retiro» y «retiras» se parecen más así. */
const tronco = (w) => (w.length < 5 ? null : w.replace(/(?:me|te|se|l[aeo]s?|nos)$/, "").replace(/(?:ari?a[ns]?|eria[ns]?|iria[ns]?|ando|iendo|ad[oa]s?|id[oa]s?|a[rns]|e[rns]|i[rns]|aste|iste|[aeo]s?)$/, ""));

const MARCAS = [
  ["ysi", /^y si\b/], ["si", /\bsi\b/], ["yo", /\b(?:me|mi|mis|yo|tengo|estoy|voy)\b/], ["porque", /\bpor que\b/], ["fuera", /\b(?:tuviera|trajera|fueran?|tocaran?|tuviese|imagina|supon|hubiera|hubieras)\b/], ["antes", /\b(?:anterior|pasada|ultima|antes|hace)\b/],
  ["quees", /^(?:y )?que (?:es|son|significa|quiere decir)\b/], ["quien", /\bquien(?:es)?\b/], ["como", /^(?:y )?como\b/], ["cuanto", /\bcuant[oa]s?\b/], ["tu", /\b(?:eres|tu|te|ti|puedes|sabes|vas)\b/],
  // Quién hace lo que se pregunta: tú (el bot), yo u otro.
  ["hacestu", /\b(?:has|eres|estas|tienes|puedes|sabes|vas|haces|juegas|ganas|pierdes|piensas|dices|aprendes|aprendas|cambias|tardas|entrenas|fallas|usas|ves|sirves|funcionas|decides|subes|igualas|pagas|pasas|farole[ao]s|recuerdas|guardas|acuerdas|equivocas|olvidas|mejoras|conoces|entiendes|escuchas|hablas|quieres|naciste|vives|(?!viste|existe|insiste)\w{3,}(?:aste|iste))\b/],
  ["hagoyo", /\b(?:he|tengo|traigo|voy|estoy|ando|llevo|hago|pago|subo|igualo|paso|apuesto|retiro|gano|pierdo|juego|meto|regue|jugue|pague|perdi|gane|falle|hice|debi|pude|equivoque|puse|apunte|pique)\b/],
];
export function rasgos(l) {
  const salen = new Map(), pon = (que, peso = 1) => salen.set(que, Math.max(peso, salen.get(que) ?? 0)), palabras = l.forma.split(" ").filter(Boolean);
  palabras.forEach((w, i) => {
    pon(w);
    pon(`${palabras[i - 1] ?? "^"} ${w}`, 0.8);
    if (i > 1) pon(`${palabras[i - 2]} ${palabras[i - 1]} ${w}`, 0.5);
    if (w.length > 4) for (let k = 0; k + 4 <= w.length; k++) pon(`~${w.slice(k, k + 4)}`, 0.35);
    for (const idea of IDEA.get(w) ?? []) pon(idea, 0.7);
    const t = tronco(w); if (t && t.length > 2) pon(`%${t}`, 0.6);
  });
  pon(`${palabras.at(-1)} $`, 0.8);
  for (const [nombre, forma] of MARCAS) if (forma.test(l.forma)) pon(`#${nombre}`);
  for (const que of ["cartas", "una", "jugada", "palabra"]) if (l[que] !== null) pon(`#${que}`);
  if (l.cantidad !== null) pon("#cantidad");
  if (l.personas.length > 0) pon("#persona");
  if (l.jugada) pon(`#j ${l.jugada}`, 0.5);
  if (palabras.length <= 2) pon("#corta");
  const largo = Math.hypot(...salen.values());
  return [...salen].map(([que, peso]) => [que, peso / largo]);
}

/** Aprende de [[tema, frase leída]]: ajusta un peso por tema y rasgo hasta que salen bien. A ratos: cada `next()` avanza un poco, y el último devuelve quien clasifica. */
export function* clases(ejemplos) {
  const VUELTAS = 14, PASO = 6, OLVIDA = 0.01, TAPA = 0.2;
  const temas = [...new Set(ejemplos.map(([t]) => t))], T = temas.length, N = ejemplos.length, crudos = ejemplos.map(([tema, l]) => ({ y: temas.indexOf(tema), x: rasgos(l) }));
  // Lo raro dice más que lo que sale en todas.
  const veces = new Map(); for (const { x } of crudos) for (const [que] of x) veces.set(que, (veces.get(que) ?? 0) + 1);
  const numero = new Map([...veces.keys()].map((que, i) => [que, i])), raro = (que) => Math.log(1 + N / (veces.get(que) ?? 1));
  const pesar = (x) => { const largo = Math.hypot(...x.map(([que, v]) => v * raro(que))) || 1; return x.filter(([que]) => numero.has(que)).map(([que, v]) => [numero.get(que), (v * raro(que)) / largo]); };
  const casos = crudos.map(({ y, x }) => ({ y, x: pesar(x) })), pesos = new Float32Array(numero.size * T), p = new Float64Array(T), salto = [389, 397, 401].find((n) => N % n !== 0);
  let semilla = 7;
  const azar = () => (semilla = (semilla * 16807) % 2147483647) / 2147483647;
  for (let vuelta = 0; vuelta < VUELTAS; vuelta++) {
    const anda = PASO / (1 + vuelta / 8);
    for (let k = 0; k < N; k++) {
      if (k % 100 === 0) yield;
      const caso = casos[(k * salto + vuelta * 97) % N], x = caso.x.filter(() => azar() > TAPA); // se le tapan algunas, para que no dependa de una sola palabra
      sacar(x, pesos, p);
      for (let t = 0; t < T; t++) {
        const g = anda * ((t === caso.y ? 1 : 0) - p[t]);
        if (Math.abs(g) >= 2e-3) for (const [i, v] of x) pesos[i * T + t] += g * v;
      }
    }
    for (let i = 0; i < pesos.length; i++) pesos[i] *= 1 - OLVIDA;
  }
  return (l) => {
    const q = new Float64Array(T);
    sacar(pesar(rasgos(l)), pesos, q);
    return temas.map((t, i) => [t, q[i]]).sort((a, b) => b[1] - a[1]);
  };
}
function sacar(x, pesos, p) {
  const T = p.length;
  p.fill(0);
  for (const [i, v] of x) for (let t = 0, d = i * T; t < T; t++) p[t] += v * pesos[d + t];
  const max = Math.max(...p);
  let suma = 0;
  for (let t = 0; t < T; t++) suma += p[t] = Math.exp(p[t] - max);
  for (let t = 0; t < T; t++) p[t] /= suma;
}
