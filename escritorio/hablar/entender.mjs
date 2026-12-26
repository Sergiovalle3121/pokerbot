// De qué va lo que escribe el dueño. No usa la IA: primero, lo que las palabras dejan claro; si no, el parecido con los
// ejemplos (temas.mjs). Las personas, cantidades, cartas y jugadas las saca sacar.mjs.
import { delicado } from "./delicado.mjs";
import { EJEMPLOS, GENTE, tipoDe } from "./ejemplos.mjs";
import { BIEN_ESCRITAS } from "./verbos.mjs";
import { HECHAS } from "./moldes.mjs";
import { clases } from "./temas.mjs";
import { PALABRAS, buscarPalabra, cualGana, queMano } from "./glosario.mjs";
import { LO_MIO } from "./gente.mjs";
import { LAS_CIEGAS, NADIE, POR_HABLAR, SEGUIDO, TURNO } from "./ronda.mjs";
import { RANGO, UNIDAD, VERBO, cantidad, cartas, dosDe, dosPasos, esMia, jugada, lejos, loSuyo, limpia, personas, relativa, unaCarta } from "./sacar.mjs";

const SEGURO = 0.5, CASI = 0.42, VENTAJA = 0.3, SIGUE = 2.5; // con menos se pregunta; SIGUE, lo que pesa de más el tema de antes en una pregunta corta
const DE_PRUEBA = GENTE.map((nombre, asiento) => ({ nombre, asiento }));

// --- Lo que se mira de una frase --------------------------------------------------------------------

/** Las palabras que se conocen, con las veces que salen: para enderezar las mal escritas. */
const VECES = new Map();
for (const [, frase] of [...EJEMPLOS, ...HECHAS]) for (const w of limpia(frase).split(" ")) VECES.set(w, (VECES.get(w) ?? 0) + 1);
// Verbos corrientes que no hay que confundir con otros parecidos: «ganarias» no es «pagarias».
for (const w of "ganarias ganaria ganaras ganara ganaron ganamos ganar gane gana ganas gano llego llega llegar trae traes traen traer quedo queda quedan hizo hace hacen puede puedes pueden dijo dice dices tengo tiene tienen tienes viene vino jugar juega juego jugamos hacer decir poner pone pongo mucho mucha poco poca frio calor puesto gusta quiero quiere fue fuimos era eran".split(" ")) VECES.set(w, VECES.get(w) ?? 1);
// Palabras de todos los días que se parecen a algún nombre: «pero» no es Pedro.
for (const w of "pero para como cuando donde porque este esta esto esos esas estos estas algo alguien alguno nada nadie todo todos otra otro otros mismo misma ahora luego despues antes siempre nunca tambien tampoco bien mejor peor menos quizas casi solo sola cada entre desde hasta hacia sobre contra segun sino aunque mientras entonces pues bueno buena malo mala grande chico chica nuevo viejo primero segundo tercero ultimo ultima hoy ayer noche tarde dia semana hora rato vez veces cosa cosas casa mesa carta cartas mano manos juego juegos ficha fichas gente amigo amigos hermano hermana primo prima compadre comadre cuate mama papa hijo hija perro gato carro comer comida cena cenar agua cerveza hielo musica voy vas vamos van iba ir ido vete ven vengo venga vente sale salen salio sube baja subio bajo paso pasa pasan toca toco tocan pide pido dame dime dile echa echo pica pico quita pongo queria quise saber sabe sabes creo crees cree piensa pienso parece veo ves mira miro oye oigo estuvo estaba estan somos eran fueron tuve tuvo habia hubo haya seria seria deja dejo mata rifo rifar rajo rajar raja suelto soltar boto botar salgo salirme zafo cachen chela chelas lana varo feria neta chido chida padre onda pedo madre carlos".split(" ")) if (w !== "carlos") VECES.set(w, VECES.get(w) ?? 1);
for (const w of "dieron dio repartieron repartio tocaron toco espada espadas callate calla callado mesa veces".split(" ")) VECES.set(w, VECES.get(w) ?? 1);
for (const w of PALABRAS) VECES.set(w, (VECES.get(w) ?? 0) + 2);
for (const w of [...Object.keys(RANGO), ...Object.keys(UNIDAD), "mil"]) VECES.set(w, VECES.get(w) ?? 1);
for (const nombre of GENTE) VECES.delete(limpia(nombre));
// Bien escrita: sale en los ejemplos, es un verbo en cualquiera de sus formas o cambia solo en género o número.
const conoce = (w) => VECES.has(w) || BIEN_ESCRITAS.has(w) || variantes(w).some((x) => VECES.has(x)), variantes = (w) => { const r = w.replace(/(?:[oae]s?|es)$/, ""); return r.length < 2 || r === w ? [`${w}s`] : [`${r}o`, `${r}a`, `${r}os`, `${r}as`, w.replace(/s$/, "")]; }, CONOCIDAS = [...VECES].filter(([w]) => w.length >= 4);
const derechas = new Map();
function endereza(w) {
  if (w.length < 4 || /[\d_]/.test(w) || conoce(w)) return w;
  if (!derechas.has(w)) {
    const tope = w.length >= 7 ? 2 : 1;
    let mejor = null;
    for (const [otra, n] of CONOCIDAS) {
      const d = lejos(w, otra, tope);
      if (d <= tope && (d < 2 || otra[0] === w[0]) && (!mejor || d < mejor.d || (d === mejor.d && n > mejor.n))) mejor = { otra, d, n };
    }
    derechas.set(w, mejor?.otra ?? w);
    if (derechas.size > 500) derechas.delete(derechas.keys().next().value);
  }
  return derechas.get(w);
}

/** «Oye…», «…wey»: no dicen nada, salvo que sean toda la frase. */
const PREGUNTA = "(?:como (?:voy|vamos|juega|va la|quede|le hago|se juega)|cuant|por que|que (?:hago|mano|cartas|me|tengo|traigo|paso|significa|quiere decir)|quien|cual|y si|si |le (?:entro|creo|gano|subo|sigo)|subo|pago|igualo|paso |me (?:conviene|retiro|salgo|voy|quedo)|ayudame|explica|una pregunta)";
const SALUDA = new RegExp(`^(?:(?:hola|hey|oye|que onda|que tal|que hubo|quiubo|que pex|buenas|buenos dias|buenas tardes|buenas noches|bot|amigo|compa|carnal|wey|bro) )+(?=${PREGUNTA})`);
const sinRelleno = (t) => t.replace(SALUDA, "").replace(/^(?:(?:oye|oiga|mira|a ver|bueno|eh|este|pues|wey|we|guey|compa|carnal|bro|bot|perdon|disculpa) )+(?=\w+ \w|\w{4})/, "").replace(/(?<=\w\w.*)(?<!\b(?:un|una|mi|el|al|otro|eres|hola|gracias|a|con|de|noches|dias|tardes|onda|navidad))(?: (?:wey|we|guey|carnal|compa|bro|bot|porfa|por favor|eh|ahorita|hermano|amigo|plis))+$/, "");

/** Todo lo que se sabe de una frase sin clasificarla. */
export function leer(crudo, gente = []) {
  let cambia = null; // «en vez de un 6»: la carta que se quita
  const limpio = sinRelleno(limpia(crudo)).replace(/\b(?:en (?:vez|lugar) )(?:de |del )(?:un |una |el |la |mi )?(\w+)/, (todo, r) => { cambia = unaCarta(`un ${r}`)?.r ?? null; return cambia === null ? todo : "en vez"; }), sin = personas(limpio, gente, (w) => VECES.has(w), String(crudo)), derecho = sin.texto.split(" ").map(endereza).join(" "), dos = cartas(derecho), resto = dos?.texto ?? derecho;
  return { limpio: derecho, forma: resto.replace(/(^| )\d+(?= |$)/g, "$1_n"), personas: sin.personas, cartas: dos && { cartas: dos.cartas, mismo: dos.mismo }, una: dos ? null : unaCarta(derecho), dosDe: dosDe(derecho), cantidad: cantidad(resto), jugada: jugada(resto), relativa: relativa(resto), resto, suelto: sin.texto, palabra: buscarPalabra(derecho), cambia };
}

let sabe = null, curso = null;
function* estudiar() {
  const leidas = [];
  for (const [tema, frase] of [...EJEMPLOS, ...HECHAS]) { leidas.push([tema, leer(frase, DE_PRUEBA)]); if (leidas.length % 50 === 0) yield; }
  return yield* clases(leidas);
}
/** Avanza `ms` milisegundos en aprender de los ejemplos. Devuelve si ya acabó. */
function avanza(ms) {
  curso ??= estudiar();
  for (const hasta = performance.now() + ms; !sabe && performance.now() < hasta;) { const { done, value } = curso.next(); if (done) { sabe = value; curso = null; } }
  return sabe !== null;
}
/** Aprende lo que falte, de una vez: alrededor de un segundo si no había empezado. */
export const aprender = () => { if (!sabe) avanza(Infinity); return sabe; };
/** Aprende a ratos, sin parar la mesa. */
export const aprenderDeFondo = () => { if (!sabe && !avanza(15)) setTimeout(aprenderDeFondo, 5).unref(); };
/** Los temas de una frase leída, del más probable al menos: [[tema, parte]]. */
export const temasDe = (l) => aprender()(l);

// --- Entender ---------------------------------------------------------------------------------------

const EL = /\b(?:el|ella|ese|esa|le|aquel|lo)\b/;
const COMO_YO = { pagando: "igualar", igualando: "igualar", subiendo: "subir", apostando: "subir", pasando: "pasar", retirando: "retirarse" };
/** Las preguntas cortas que solo se entienden con la de antes. Null si esta vale por sí sola. */
function sigue(l, antes, { debo = true } = {}) {
  if (!antes) return /^(?:no (?:te |le |la |lo )?(?:entendi|entiendo)(?: nada| bien)?|no me quedo claro|como que por que)$/.test(l.forma) ? { tema: "porque", facil: true } : null;
  const { forma } = l, corta = forma.split(" ").length, de = (cambios, tema = antes.tema) => ({ tema, persona: antes.persona, jugada: antes.jugada, cantidad: antes.cantidad, cartas: antes.cartas, una: null, mia: antes.mia ?? null, palabra: antes.palabra ?? null, sigue: true, ...cambios });
  // «¿Y yo?»: lo mismo, de mí.
  if (/^(?:y )?(?:yo|a mi|de mi|conmigo)(?: que| cuant\w+| como voy)?$/.test(forma)) return de({ persona: null }, antes.tipo === "como_voy" || antes.tipo === "manos_pasadas" ? antes.tema : antes.tipo === "persona" ? "repaso" : "como_voy");
  const deJugar = ["otra_jugada", "si_el_otro", "otras_cartas"].includes(antes.tipo);
  // «¿Y si no?», «¿y si no pago?»: lo contrario de lo que se hablaba.
  if (["porque", "otra_jugada", "ronda"].includes(antes.tipo) && /^(?:y |o |pero )?si (?:mejor )?no(?: (?:le |la |lo )*(?:pago|igualo|entro|voy|pongo|sigo|quiero))?(?: nada)?$/.test(forma)) return de({ jugada: debo ? "retirarse" : "pasar", cantidad: null, limpio: "y si me retiro" }, "otra_jugada");
  if (antes.cartas && /^(?:y |pero )*(?:si )?(?:no )?(?:son|fueran|fuesen|eran|es)? ?(?:del|de) (?:el )?(?:mismo|distinto|diferente|otro) palo$/.test(forma)) return de({ cartas: { ...antes.cartas, mismo: /\bmismo\b/.test(forma) !== /\bno\b/.test(forma) } }, "otras_cartas");
  if (antes.tema === "palabra" && antes.palabra && /^(?:y |pero |entonces )*(?:eso |esa |ese )?(?:le |les )?(?:gana|ganan|vale mas que|pierde con|pierde contra)\b/.test(forma) && queMano(forma) !== null) return de({ palabra: null, limpio: `que gana ${limpia(antes.palabra)} o ${forma.replace(/^.*?(?:gana|ganan|que|con|contra) (?:al? |con |contra )?/, "")}` }, "palabra");
  if (/^(?:y |pero |ok pero |ajam? y |entonces )?(?:eso )?por que(?: no| si| eso| asi| dices eso)?$/.test(forma)) return de({ deEso: true }, "porque");
  // «No entendí», «¿cómo que…?», «más fácil»: lo mismo, dicho de otra manera.
  if (/^(?:pero |sigo |todavia |la verdad |perdon )*(?:no (?:te |le |la |lo )?(?:entendi|entiendo|capto|capte|comprendo|comprendi)(?: nada| bien| eso| lo ultimo)?|sin entender(?:te|le)?|no me quedo (?:muy )?claro|(?:dilo|dimelo|explicalo|explicamelo|explicame|ponmelo) (?:mas |bien |otra |de otra |con )?(?:facil|sencillo|simple|claro|despacio|manera|vez|manzanas|peras)|mas (?:facil|sencillo|simple|claro)|(?:me lo )?repite\w*(?: por favor)?|otra vez|en cristiano|en espanol|que quieres decir(?: con eso)?|a que te refieres|como dices|que)$/.test(forma)) {
    return deJugar || ["porque", "que_hago"].includes(antes.tema) ? de({ facil: true, deEso: true }, "porque") : de({ otraVez: true });
  }
  if (/^(?:y )?(?:dime mas|explicame mas|mas|que mas|a ver explicame|explicame|explicate|como|como asi|mas detalles?|cuentame mas|algo mas|sigue)$/.test(forma)) {
    if (deJugar) return de({ deEso: true }, "porque");
    return de({ mas: true }, antes.tipo === "otra_cosa" || antes.tema === "que_hago" ? "porque" : antes.tema);
  }
  // «¿y Beto?», «¿y él?»
  if (/^(?:y )?(?:con |de |que tal |si es |si fuera |si mejor es )?(?:_p|el|ella|el otro _p|a _p)(?: que| que tal| cuant\w+(?: (?:trae|tiene|lleva))?)?$/.test(forma) && !/^el$/.test(forma)) {
    if (l.personas.length === 0 && antes.persona === null) return null;
    return de({ persona: l.personas[0] ?? antes.persona }, ["persona", "si_el_otro", "como_voy", "manos_pasadas"].includes(antes.tipo) ? antes.tema : "persona");
  }
  if (/^(?:y )?(?:cuant[oa]s? )?_p cuant[oa]s? \w+$/.test(forma) && antes.tipo === "como_voy") return de({ persona: l.personas[0] }, "como_voy");
  // «¿y si en vez de Ana es Carla?»
  if (l.personas.length > 0 && /^(?:y |pero )?(?:si |que tal si )?(?:(?:en vez|en lugar|no) (?:de |es )?_p )?(?:es|fuera|lo hace|la hace) _p$/.test(forma)) return de({ persona: l.personas.at(-1) });
  // «¿es agresivo?», «¿paga mucho?»: sigue hablando de esa persona.
  if (["persona", "ronda"].includes(antes.tipo) && antes.persona != null && l.personas.length === 0 && /^(?:y )?(?:(?:el|ella|ese|esa) )?(?:como juega|que tal juega|que tan buen\w+ es|es|juega|sube|paga|farole\w+|se retira|se va|va mucho|ha|cuantas veces|cuantas manos|le creo|suelta|entra)\b/.test(forma) && corta <= 6 && !/\b(?:mi|esta|trampa)\b/.test(forma)) return de({}, "persona");
  if (antes.tema === "palabra" && corta <= 4) {
    const nueva = /^(?:y |que es |que son |cual es )*(?:el|la|los|las|un|una|lo)?(?: de)? ?(\w+(?: \w+)?)$/.exec(forma)?.[1];
    const palabra = nueva && ((antes.palabra ?? "").split(" ").map((w) => buscarPalabra(`${w.replace(/s$/, "")} ${nueva}`)).find((x) => x && x !== antes.palabra && x.includes(nueva)) ?? buscarPalabra(nueva));
    if (palabra) return de({ palabra }, "palabra");
  }
  // «¿y con todo?», «¿y pagando?», «¿y a 500?»: la misma pregunta con otra jugada.
  if (["otra_jugada", "si_el_otro", "porque"].includes(antes.tipo) && corta <= 5 && !l.cartas && l.personas.length === 0) {
    const tema = antes.tipo === "porque" ? "otra_jugada" : antes.tema, gerundio = COMO_YO[/^(?:y |si |nomas |solo |mejor )*(\w+ando|\w+iendo)$/.exec(forma)?.[1]];
    if (gerundio) return de({ jugada: gerundio, cantidad: null }, "otra_jugada");
    if (/^(?:y |o |si |mejor |es |son |con |a |de |va |fuera |fueran )*(?:todo|allin)$/.test(forma)) return de({ jugada: "todo", cantidad: null }, tema);
    if (l.cantidad !== null && /^(?:y |o |si |mejor |entonces |nomas |es |son |con |a |de |por |que tal |fuera |fueran |solo )*_n(?: fichas| nomas)?$/.test(forma)) return de({ cantidad: l.cantidad, jugada: "subir" }, tema);
    if (l.relativa && /^(?:y |o |si |mejor |es |a |con |que tal |por )*(?:el |al |la )?(?:doble|triple|mitad(?: del bote)?|bote)$/.test(forma)) return de({ cantidad: null, relativa: l.relativa, jugada: "subir" }, tema);
  }
  // «¿y con reyes?», «¿y as y 9?», «¿y de treses?»
  if (l.cartas && /^(?:y |o )?(?:si |con |de |que tal |si fueran? |si trae |si tiene |un |una |a )*_c(?: tambien| que| igual)?$/.test(forma)) return de({ cartas: l.cartas }, antes.tema === "le_gano" ? "le_gano" : "otras_cartas");
  if (l.una && ["si_sale", "le_gano"].includes(antes.tema) && corta <= 5) return de({ una: l.una, cartas: null, mano: null }, antes.tema);
  if (antes.tema === "le_gano" && /^(?:y |pero )*(?:eso )?(?:que tan seguido|cuantas veces|es (?:muy )?(?:probable|comun|facil|dificil)|pasa (?:mucho|seguido)|cada cuanto)\b/.test(forma)) return de({ otraVez: true }, "le_gano");
  if (antes.tema === "le_gano" && corta <= 5 && queMano(forma)) return de({ mano: queMano(forma), cartas: null }, "le_gano");
  // «¿y si sube a 600?», «¿y si va con todo?»: si se hablaba de alguien, es él.
  if (/^(?:y )?(?:si )(?:el |ella |_p )?(?:nomas |solo |nada mas |mejor |ahora |luego )?(?:me |se |la |lo )*(?:sube|resube|va|paga|iguala|pasa|retira|apuesta|mete|avienta)\b/.test(forma) && l.jugada && (l.personas.length > 0 || antes.persona !== null)) return de({ persona: l.personas[0] ?? antes.persona, jugada: l.jugada, cantidad: l.cantidad, relativa: l.relativa }, "si_el_otro");
  if (antes.tipo === "manos_pasadas" && corta <= 6 && !/\b(?:tengo|ahora|traigo)\b/.test(forma) && /^(?:y |pero )*(?:quien|cuanto|que cartas|con que|que traia|que tenia|antes|la anterior|la de antes|la otra|yo|que hice)\b/.test(forma)) return de({ deEsa: true, atras: /antes|anterior|la otra/.test(forma), persona: l.personas[0] ?? null });
  // «¿Y para el color?», cuando se hablaba de lo que falta.
  if (antes.tipo === "mi_mano" && corta <= 5 && /^(?:y |o |pero )*(?:para |de |que tal |si es )?(?:el |la |un |una |hacer |completar )*[a-z ]+$/.test(forma) && queMano(forma) !== null && /^(?:y |o |pero )*(?:para|de|el|la|un|una|que tal|color|escalera|full|tercia|poker)\b/.test(forma) && !/\b(?:gan\w+|tengo|traigo|es|le)\b/.test(forma)) return de({ mano: queMano(forma), cartas: null, limpio: `que me falta para ${forma}` }, "mi_mano");
  // «¿y eso es bueno?», «¿es mucho?», «¿y a qué me puede mejorar?»
  if (antes.tipo === "mi_mano" && corta <= 8 && !l.cartas && !l.una && !queMano(forma) && (/^(?:y |o sea |entonces |pero )*(?:con )?(?:eso |esto |esa |esta |es )*(?:me |le )?(?:es |esta |sirve|vale|gana|gano|alcanza|que tan)/.test(forma) || /\b(?:mejor\w*|me falta|necesito|ocupo)\b/.test(forma))) return de({ opina: true, limpio: forma }, "mi_mano");
  if (antes.tipo === "como_voy" && corta <= 8 && /^(?:y |o sea |entonces )*(?:eso )?(?:es |esta |son )?(?:bien|bueno|mal|malo|mucho|muchas|poco|pocas|suficiente)\b/.test(forma)) return de({ limpio: `ciegas ${forma}` });
  return null;
}

const FICHAS_DE = /\b(?:cuant[oa]s? (?:fichas )?(?:trae|tiene|lleva|le quedan?)(?: _p)?|_p cuant[oa]s? (?:trae|tiene|lleva|fichas))$|\bcuant[oa]s? fichas\b/;
const CARACTER = /\b(?:siempre|nunca|mucho|muy|demasiado|a cada rato|seguido|casi no|casi nunca|un monton|bastante|bien (?:loc|agresiv|miedos|apretad|suelt|brav)\w+|de los que|de las que|verdad)\b/;
// «Si Ana…», «que tal que alguien…», «se ve que me va a subir»: lo que haría otro.
const OTRO_HACE = new RegExp(`\\b(?:si|y si las|cuando|que tal que|en una de esas|capaz que|es capaz de|se ve que|seguro|seguro que|creo que|siento que|a lo mejor)\\b(?: \\w+){0,4}? (?:_p|el|ella|alguien|uno|otro|otros|dos|todos|nadie|me|ellos|ellas|demas)(?: \\w+){0,6}? (?:${VERBO}|va a (?:re)?(?:subir|apostar|meter|pagar|igualar|echar)\\w*)\\b`), VA_A = /\b(?:me va a|_p va a) (?:re)?(?:subir|apostar|meter|pagar|igualar|echar|aventar)\w*\b/;
/** La mano del otro: en «con mis dos pares, ¿le gano a una escalera?», la escalera. */
const suMano = (forma) => queMano(/\b(?:gan\w+|contra|pierdo con|vence\w*) (?:a |con |contra )?(.+)$/.exec(forma)?.[1] ?? "") ?? queMano(forma);
const DIFERENCIA = /\b(?:cuant[oa]s?|que tanto|que tan lejos)\b.*\b(?:me falta|le falta|alcan\w+|me lleva|le llevo|le saco|me saca|me gana|le gano|le voy ganando|de ventaja|de diferencia|estoy de)\b/;
const PRECIO = /\b(?:cuant[oa]s?|que tanto|de a como|a como|de a cuanto)\b(?: \w+){0,3}? (?:(?:tengo|hay|tendria|habria) que (?:poner|pagar|echar|meter|dar|aventar)|me (?:cuesta|sale|costaria|saldria|falta|toca poner)(?= (?:para )?(?:seguir\w*|igualar\w*|entrar\w*|ver\w*|pagar\w*|quedarme|continuar|completar|jugar\w*|la apuesta|la subida|el (?:flop|turn|river)|ahorita|ahora|aqui)\b|$)|cuest?a(?= (?:para )?(?:seguir\w*|igualar\w*|entrar\w*|ver\w*|pagar\w*|quedarme|continuar|completar|jugar\w*|la apuesta|la subida|el (?:flop|turn|river)|ahorita|ahora|aqui)\b|$)|costaria(?= (?:para )?(?:seguir\w*|igualar\w*|entrar\w*|ver\w*|pagar\w*|quedarme|continuar|completar|jugar\w*|la apuesta|la subida|el (?:flop|turn|river)|ahorita|ahora|aqui)\b|$)|debo(?: poner| pagar)?(?= (?:para )?(?:seguir\w*|igualar\w*|entrar\w*|ver\w*|pagar\w*|quedarme|continuar|completar|jugar\w*|la apuesta|la subida|el (?:flop|turn|river)|ahorita|ahora|aqui)\b|$)|le debo|es para (?:seguir|igualar|entrar|ver|pagar|quedarme)|(?:pongo|pago|echo|meto|falta|es|seria) (?:\w+ )?para (?:seguir|igualar|entrar|ver\w*|pagar\w*|quedarme|continuar|completar))\b|\b(?:minimo|minima|lo menos)\b.*\b(?:sub\w+|apost\w+|apuest\w+)\b|\b(?:apuesta|subida) minima\b|\b(?:es|sale|me sale) gratis\b|\btengo que (?:poner|pagar) (?:algo|mas|fichas)\b/;
const RONDA = /\bquien(?:es)?\b(?: \w+){0,4}? (?:subio|subieron|aposto|apostaron|abrio|resubio|aumento|metio|puso|igualo|igualaron|pago|pagaron|entro|entraron|(?:sigue|siguen|queda|quedan|quedo)(?: \w+){0,2} (?:en )?(?:la|esta|mi) mano)\b|\b(?:a |de )?cuanto (?:es |fue |esta |va )?(?:le |me |nos |les )?(?:la (?:apuesta|subida)|subio|subieron|aposto|apostaron|puso|metio|resubio)\b|\bde quien es (?:la|esa|esta) (?:apuesta|subida)\b|\bque (?:hizo|acaba de hacer) (?:_p|el|ella)\b|\b(?:ya )?(?:alguien|nadie|alguno) (?:ya )?(?:ha )?(?:subio|subido|aposto|apostado|resubio)\b|\bcontra (?:quien|quienes|cuantos) (?:voy|estoy|juego|vamos)\b|\bcuantos (?:\w+ )?(?:en (?:la|esta) mano)\b/;
/** Lo que las palabras dejan claro, diga lo que diga el parecido. */
function claro(l, { turno, enMano = true, debo = true, acabo = false, pregunta = false }) {
  const { forma } = l;
  // Al acabar, «¿gané?» y «¿cómo quedé?» son de verdad una pregunta.
  if (acabo && /^(?:y |entonces |ya )*(?:yo )?(?:gane|gano|ganamos|perdi|perdimos|quede|quien gano|gane yo|(?:en que|que) lugar(?: quede)?|como (?:quede|quedamos|quedo|acabe|termine))(?: yo| la partida| el torneo| algo| todo| o perdi| o no)*$/.test(forma)) return "como_voy";
  if (!enMano && pregunta && /^(?:y |entonces )?(?:yo )?(?:gane|perdi)(?: yo| esa| la mano| algo| o perdi| o no)*$/.test(forma)) return "manos_pasadas";
  if (/\b(?:contra|con|amig\w+|compa\w*|prim[oa]|herman\w+|es|son|un|una|unos|hay|viene|vienen|algun)(?: \w+){0,3} (?:profesional\w*|pros?|expert\w+|campeon(?:es)?|jugador(?:es)? de torneos?)\b/.test(forma) && /\bcomo (?:le |les |me |la |lo )*(?:gano|ganar\w*|hago|haria|juego|defiendo)\b|\bque (?:hago|me aconsejas|me recomiendas)\b|\b(?:voy|vamos|vienen?|juego|jugar|son|es)\b/.test(forma) && !/\b(?:eres|tu|te|seras|juegas|ganas|ganarias|ganaste|soy)\b/.test(forma)) return "bot:pro";
  if (/\b(?:entre dos|mano a mano|uno contra uno|uno a uno|heads up)\b|\bqued\w+ (?:solo |nomas |nada mas )?(?:dos|uno)\b/.test(forma) && /\b(?:como|que (?:cambia|hago|manos|se)|consejos?|cambia)\b/.test(forma) && !l.jugada && !l.cartas) return "bot:dos";
  if (/\b(?:tu|yo) (?:juegas?|juego|decid\w+|mueves?|muevo)\b.*\bo (?:tu|yo)\b|\bquien (?:juega|decide|manda|mueve)\b.*\b(?:tu|yo)\b/.test(forma)) return "bot:quien";
  if (/\b(?:mitad|medio|tercios?|cuartos?)\b.*\b(?:bote|pozo)\b/.test(forma) && /\bcuant[oa]s?\b/.test(forma) && !l.jugada) return "precio";
  if (enMano && /\bcuant[oa]s? (?:fichas )?(?:me )?(?:puedo|podria|voy a) (?:ganar|perder|arriesgar|llevar\w*|sacar)\b|\bcuanto (?:me llevo|arriesgo|gano) (?:si|aqui|en esta)\b/.test(forma) && !NADIE.test(forma) && !/\b(?:premio|primero|segundo|tercero|torneo|partida|contigo|noche)\b/.test(forma)) return "precio";
  if (enMano && debo && /^(?:y |oye |entonces )?(?:a )?cuanto(?: es| seria)?(?: ahorita| ahora| aqui)?$/.test(forma)) return "precio";
  if (enMano && /^(?:y |entonces )?cuanto me toca(?: poner| pagar| dar| echar)?$/.test(forma)) return "precio";
  if (/^(?:y |entonces |oye )?(?:que es lo mejor(?: que (?:puedo|podria|puede uno) hacer)?|que (?:puedo|podria) hacer|cual es (?:la|mi) mejor (?:jugada|opcion))(?: aqui| ahorita| ahora| en esta| con esta mano)*$/.test(forma)) return "que_hago";
  if (/\b(?:ahora|ya|si|cuando) (?:que )?(?:solo |nomas |nada mas )?(?:somos|quedamos|estamos) (?:solo |nomas |nada mas )?(?:los )?dos\b/.test(forma) && !/\b(?:pongo|agrego|quito)\b/.test(forma)) return "bot:dos";
  if (enMano && TURNO.test(forma)) return "quien_subio";
  if (enMano && /^(?:y |oye |entonces )?(?:cual|cuanto|de cuanto|como cuanto|que tan grande) (?:es|hay en|va|trae|esta|tiene|lleva)(?: de)? (?:el |ese |este )?(?:bote|pozo)\b/.test(forma)) return "como_voy";
  if (enMano && !l.jugada && l.personas.length === 0 && !/\b(?:pasad[oa]|anterior|antes|temer|como se llama|nombre)\b/.test(forma) && (/\b(?:que|cuales|dime)\b.*\b(?:hay|salio|salieron|estan|cayo|cayeron|son|cartas)\b.*\b(?:mesa|flop|turn|river|centro)\b(?!.*\b(?:gana\w*|sirv\w*|hago|ayud\w+|mejor\w*|ligo|complet\w+|tengo)\b)|\bque cartas (?:hay|salieron|cayeron|van)$|\bcuantas cartas (?:me |nos |todavia |mas )?(?:faltan|quedan)(?: por salir| de salir| en la mesa)?$|\b(?:es|era|fue) la ultima carta\b|\bfalta (?:otra|una|alguna|mas) cartas?\b|\bcuant[oa]s (?:picas?|espadas?|corazon(?:es)?|trebol(?:es)?|diamantes?)\b(?!.*\b(?:me|faltan|quedan|necesito)\b)|\bmano (?:mas (?:alta|fuerte) |mejor )?(?:posible|que (?:puede|pueda|se puede) (?:haber|tener|salir))\b/.test(forma))) return "tablero";
  if (enMano && queMano(forma) !== null && l.personas.length === 0 && !/\b(?:me|tengo|traigo|le gano|gana|haga|hago)\b/.test(forma) && /\b(?:puede|pueden|podria|podrian) (?:haber|tener|traer|alguien|salir)\b|\balguien (?:puede|podria|tiene|trae|traera|tendra)\b|\bhay (?:un |una )?(?:\w+ )?posible\b|\b(?:color|escalera|full|poker) posible\b/.test(forma)) return "tablero";
  if (enMano && !/\b(?:torneo|partida)\b/.test(forma) && /\bque posicion\b|\b(?:mi|buena|mala) posicion\b|\bposicion (?:estoy|tengo)\b|\b(?:soy|voy) (?:de los |el |la )?(?:ultim\w+|primer\w*) en (?:hablar|jugar)\b|\bhablo (?:antes|despues|al (?:final|ultimo)|de ultimo|primero)\b/.test(forma)) return "posicion";
  if (enMano && l.personas.length === 0 && !/\b(?:partida|torneo|fichas|noche|pasada|anterior|por que|como)\b/.test(forma) && (/\bquien (?:va a ganar(?! (?:el|la) )|ganara|tiene (?:la )?mejor|trae (?:la )?mejor|lleva (?:la )?mejor|va ganando (?:esta|la|ahorita la))\b/.test(forma) || /^(?:(?:y|entonces|oye|crees que|ya|yo|ahorita) )*(?:(?:voy|estoy|vamos) (?:ganando|perdiendo|arriba|abajo|bien|mal|en problemas|fregad\w|jodid\w|perdid\w|frit\w)|(?:la|los) (?:tengo|llevo) ganad\w+|me van a ganar|gano (?:esta|o pierdo)|voy a ganar esta)(?: (?:en )?(?:esta|esto|ahorita|aqui|mano|la|o|no|yo|ya)){0,3}$/.test(forma))) return "quien_gana";
  if (enMano && pregunta && /^(?:y |entonces |oye )*(?:ya )?(?:yo )?(?:perdi|gane)(?: ya| yo| esta| esta mano| o no| o que)*$/.test(forma)) return "quien_gana";
  if (/\b(?:peor|pior) carta\b|\bque carta (?:me (?:perjudica|mata|hunde|friega)|no (?:quiero|me conviene))\b/.test(forma)) return "mi_mano";
  if (/\bme (?:sube|suben|apuesta|resube) (?:a cada rato|siempre|mucho|todo el tiempo|seguido|cada mano|en todas)\b/.test(forma)) return "persona";
  if (/\bcuantas (?:manos )?(?:he ganado|gane|llevo ganad\w+|hemos ganado|he perdido)\b/.test(forma)) return "manos_pasadas";
  if (/\bpremios?\b/.test(forma) && /\b(?:cual(?:es)?|cuant[oa]s?|que|hay|como son)\b/.test(forma) && !/\b(?:cambi\w+|pon\w*|quiero|como (?:le|se|los))\b/.test(forma)) return "como_voy";
  if (!enMano && /^(?:ya )?(?:quiero |me quiero |voy a |me voy a |queremos )?(?:salir(?:me|nos)?|irme|irnos|terminar|acabar)(?: del juego| de aqui| ya| la partida| con esto)?$/.test(forma)) return "uso:guardar";
  if (!enMano && !acabo && /\b(?:cuando|como) (?:empieza|empezamos|sigue|viene|va)\b.*\b(?:siguiente|otra|proxima)\b|^(?:y )?(?:ahora )?(?:que sigue|la siguiente|ahora que)$/.test(forma)) return "que_hago";
  if (l.una && l.personas.length === 0 && !l.cartas && (/^(?:y )?con (?:un|una|otro|otra|el|la) .*\b(?:que (?:hago|tengo|pasa)|gano|la hago)$/.test(forma) || (/\bsi\b/.test(forma) && /\b(?:sale|cae|salga|caiga|viene|llega)\b/.test(forma)))) return "si_sale";
  if (l.personas.length === 0 && /\b(?:cuando|como|cada cuanto|contra quien)\b(?! juega).*\b(?:farol\w*|bluf\w*|blof\w*|mentir|mienten)\b/.test(forma) && !/\b(?:voy|vas|me esta|esta)\b/.test(forma)) return "bot:farol";
  if (l.personas.length === 0 && /\bcuando\b.*\b(?:con todo|allin|all in)\b/.test(forma) && !/\b(?:me|si|alguien|uno|otro)\b/.test(forma)) return "bot:corto";
  if (!l.cartas && l.personas.length === 0 && !/\bciegas\b|\bcada cuanto\b/.test(forma) && /\b(?:a cuanto|que cantidad|cuanto) (?:le |la |les )?(?:sub\w+|pongo si subo|apuesto|aviento|meto|apostarias)\b/.test(forma) && l.jugada === "subir" && !/\b(?:subio|subieron)\b/.test(forma)) return "otra_jugada";
  // «¿Cada cuánto sale un color?», «¿qué tan seguido ganan los reyes?»
  if (queMano(forma) !== null && !/\bme\b/.test(forma) && /\b(?:cada cuanto|que tan seguido|cuantas veces) (?:sale|salen|cae|caen|se da|se hace|aparece|toca)\b/.test(forma)) return "palabra";
  if (queMano(forma) !== null && !/\b(?:me|mi|tengo|traigo)\b/.test(forma) && /\b(?:mas|menos) (?:veces|seguido|comun|comunes|facil|dificil|rar[oa]|probable)\b/.test(forma)) return "palabra";
  if (l.cartas && l.personas.length === 0 && SEGUIDO.test(forma)) return "otras_cartas";
  // «Tengo dos ases, ¿qué hago?»
  if (l.cartas && /^(?:y |oye )?(?:tengo|traigo|me (?:toco|tocaron|dieron|salio|salieron|cayo|cayeron))\b.*\bque (?:hago|le hago|juego|pongo|me conviene|conviene)$/.test(forma)) return "otras_cartas";
  if (!l.cartas && !l.una && !l.jugada && l.personas.length === 0 && /^(?:y |entonces )?(?:con )?(?:que|cuales) (?:cartas|manos) (?:se |me |te )?(?:entro|entra|entras|juego|juega|juegan|juegas|conviene\w*|son (?:buenas|mejores)|tiro|tiras|(?:debo|deberia|hay que) (?:jugar|entrar|tirar))\b(?!.*\b(?:todo|subir|gana\w*)\b)/.test(forma)) return /\b(?:uno|dos|mano a mano|solo)\b/.test(forma) ? "bot:dos" : "bot:entrar";
  if (enMano && POR_HABLAR.test(forma) && /\b(?:quien(?:es)?|cuant[oa]s?|alguien|falta\w*|hay)\b/.test(forma)) return "quien_subio";
  if (l.personas.length === 0 && NADIE.test(forma) && /\b(?:si|que pasa|cuando)\b/.test(forma) && !/\bpor que\b/.test(forma)) return "si_el_otro";
  if (/\b(?:quien(?:es)? (?:es|son|pone|ponen|trae|tiene|lleva) (?:la |las |el |de )*(?:ciegas?|boton|dealer|repartidor)|quien (?:reparte|da las cartas)|a quien le toca (?:repartir|dar))\b/.test(forma)) return "uso:reparte";
  if (LAS_CIEGAS.test(forma) && /\b(?:sub\w+|son|estan|van|valen|cuestan|falta\w*|cambian|aumentan)\b/.test(forma) && !/\b(?:tengo|traigo|alcanz\w+|quedan|me)\b/.test(forma)) return "uso:ciegas";
  // «¿Le entro?», y al acabar «¿jugamos otra?».
  if (/^(?:(?:que onda|entonces|y|pues|bueno) )*(?:le|la|lo|les) (?:entro|juego|pago|sigo|veo|echo)(?: o no(?: le \w+)?| o que| o paso| o me voy| o la dejo)?$/.test(forma)) return "que_hago";
  if (acabo && /^(?:(?:y|va|sale|bueno|entonces|ahora) )*(?:(?:jugamos|echamos|hacemos|nos echamos|vamos por|vamos con|quiero|dame|empezamos|empieza|echate) )?(?:otra(?: partida| vez| mas)?|la revancha|una mas|de nuevo)(?: partida| ya)?$/.test(forma)) return "uso:empezar";
  if (l.personas.length === 0 && /\b(?:le creo|creerle|le puedo creer|le tengo que creer)\b/.test(forma)) return "sus_cartas";
  // «Ya me dieron mis cartas, ¿qué pongo?»
  if (/\b(?:me (?:dieron|tocaron|repartieron|llegaron)|ya (?:tengo|traigo|repartieron|repartio|dieron)|tengo mis)\b.*\bque (?:hago|pongo|le pongo|le hago|sigue|toca)$/.test(forma)) return "que_hago";
  if (PRECIO.test(forma) && !/\b(?:segundo|primero|tercero|premios?|ante|ciegas?|pasad[oa]|anterior|ultim[oa]|falta para (?:que|ganar)|ganar|alcanzar|(?:falta|debo) (?:apostar|subir)|_p)\b/.test(forma)) return "precio";
  if (LO_MIO.test(forma) && !/\b(?:pasad[oa]|anterior|ultim[oa]|cartas)\b/.test(forma)) return "como_voy";
  if (enMano && RONDA.test(forma) && !/\b(?:pasad[oa]|anterior|ultim[oa]|antes|vez|rato|nunca|a quien(?:es)?|lo que (?:hizo|puso|aposto)|apunt\w+|corrig\w+|corregir|mal|no (?:lo |le |me |se |alcance a |pude |llegue a )*(?:vi|ver|fije|supe|se|cache|oi|escuche)|se me (?:paso|fue|olvido)|me (?:perdi|distraje)|siempre|mas|menos|casi|seguido|gano|gane|se llevo|en el torneo|con fichas|mucho|muchas|poco|si|por que|donde|como)\b/.test(forma)) return "quien_subio";
  if (/\bno (?:deberia|debo|deberiamos|seria mejor|es mejor|convendria|conviene|me conviene|me convendria|estaria mejor|tendria que|hay que|habria que|puedo|podria)\b/.test(forma) && l.jugada && l.personas.length === 0 && !/\bpor que\b/.test(forma)) return "otra_jugada";
  // «Tengo el par más alto, ¿verdad?»
  if (/^(?:y |o sea |entonces |creo que )*(?:si )?(?:yo )?(?:ya )?(?:tengo|traigo|es|llevo)\b.*\b(?:verdad|cierto|no|si o no|o no)$/.test(forma) && queMano(forma) !== null && !/\b(?:gan\w+|sirve|_p|el trae)\b/.test(forma)) return "mi_mano";
  if (/\bme (?:pueden?|podrian?) (?:ganar|tumbar|quebrar|matar)\b.*\b(?:traigo|tengo|llevo|con)\b/.test(forma) && !/\bsi (?:_p|el|ella|alguien)\b/.test(forma)) return "le_gano";
  if (/\bpor que (?:casi )?(?:nunca|no|siempre|nomas|solo)\b.*\b(?:sub\w+|igual\w+|pag\w+|entr\w+)\b.*\b(?:antes del flop|preflop|al principio|al empezar)\b/.test(forma)) return "bot:entra";
  if (/\b(?:cuanto (?:me |le |se |les )*(?:toca|tocaria|dan|gano|gana|ganaria|lleva|llevo|cobr\w+|pagan)|cuanto es|de cuanto (?:es|son)|que gana|que se lleva)\b/.test(forma) && /\b(?:segundo|primero|tercero|primer lugar|premios?|torneo|quien gane|ultimo)\b/.test(forma) && !l.cartas) return "como_voy";
  if (/\b(?:me (?:re)?(?:sub(?:e|en|a|an)|apuest(?:a|an|e)|van? con todo|met(?:e|en)|avient\w+|(?:la )?pag(?:a|an|ue|uen))|me (?:la )?resub\w+)\b/.test(forma) && /\bsi\b|\bcuando\b|\ben caso\b/.test(forma)) return "si_el_otro";
  if (/\bsi (?:el |ella |alguien |otro |el otro |todos |_p )(?:me |le |se |la |lo )*(?:va|van|sube|suben|resube|apuesta|paga|pagan|iguala|pasa|pasan|retiran?|sale|salen|mete|avienta|echa|tira|raja|bota)\b/.test(forma) && l.jugada && !/\bgan|\bcomo le hago\b|\btraen?\b|\bes (?:que|de|por que)\b/.test(forma)) return "si_el_otro";
  // Dos manos comparadas entre sí, sin hablar de la mía: «¿tres iguales le ganan a dos pares?»
  if (/\b(?:gana|ganan|ganaria|vale|valen|pierde|pierden|mejor|mas alto|mas alta)\b/.test(forma) && !/\b(?:me|mi|mis|tengo|traigo|esto|gano|pierdo|_p)\b/.test(l.limpio) && cualGana(l.limpio)) return "palabra";
  if (comparaManos(l)) return "le_gano";
  // «Eso de las ciegas, ¿qué onda?»
  if (l.palabra && /\b(?:eso|lo|cosa|rollo) de(?:l)?\b/.test(forma) && !/\b(?:tu|mi|consejo|cambio|pongo|subo)\b/.test(forma) && l.personas.length === 0) return "palabra";
  // «Le di a pasar y era subir.»
  if (/\b(?:le di|le pique|puse|apunte|marque|aprete|toque)\b/.test(forma) && /\b(?:era|eran|en vez|sin querer|equivoque|no era|queria)\b/.test(forma)) return l.una || l.cartas || /\bcartas?\b/.test(forma) ? "uso:cartas" : "uso:deshacer";
  if (/\bcuant[oa]s\b.*\b(?:del mismo palo|iguales|seguidas|cartas (?:son|lleva|llevan|se necesitan|se ocupan))\b/.test(forma) && !/\b(?:me|tengo|quedan|faltan)\b/.test(forma)) return "palabra";
  if (/\b(?:cuantas|cuales|que)\b.*\b(?:me )?(?:hacen|completan|dan|sirven|ayudan|arman|faltan)\b.*\b(?:escalera|color|tercia|full|par|pares)\b/.test(forma)) return "mi_mano";
  if (/^(?:y )?(?:que (?:es|son|significa|quiere decir)|como se dice|a que le (?:llaman|dicen))\b/.test(forma) && l.palabra && !/\b(?:mi|esta|esa|mejor|lo que)\b/.test(forma)) return "palabra";
  if (/\b(?:tuviera|trajera|tuviese|me tocaran?|fueran?|en vez|harias con)\b/.test(forma) && l.cartas) return "otras_cartas";
  if (/\b(?:ver|ves|sabes|adivinar?) (?:las )?cartas de (?:los|las|el|ella|todos|otros)\b/.test(forma)) return "sus_cartas";
  if (/^(?:y |oye )?(?:del? \w+ al? \w+ )?que tan (?:buen[ao]s?|mal[ao]s?|fuertes?|debil|debiles|chid[ao]s?) (?:es|esta|son|estan)(?: esta| esto| estas| mi| mi mano| esta mano| mis cartas)?$/.test(forma)) return "mi_mano";
  // «¿Cómo le hago para que Beto me suelte fichas?»
  if (l.personas.length > 0 && /\bcomo (?:le |lo |la )?(?:hago|haria|gano|juego|paro|freno|defiendo|saco (?:mas )?(?:fichas|dinero))\b.*_p/.test(forma) && !/\b(?:quito|quitar|saque|sacarlo|borr\w+|corrij\w+|corregir|pong\w+|apunt\w+|fue|nombre)\b/.test(forma)) return "persona";
  if (/\b(?:que (?:cartas )?(?:tiene|trae|tendra|traera|lleva)n?) _p\b/.test(forma)) return "sus_cartas";
  if (l.una && l.una.r !== null && /\b(?:tuviera|trajera|fuera|en vez)\b/.test(forma)) return "otras_cartas";
  if (l.cartas && /\bme (?:sal\w+|toc\w+|dan|dieran|lleg\w+|ca\w+)\b/.test(forma)) return "otras_cartas";
  if (/\bsi (?:me )?(?:sale|cae|viene|llega|salen|caen)\b/.test(forma) && (l.una || l.cartas)) return "si_sale";
  // «Si Ana se pone loca y mete todo»: el verbo del otro, aunque venga después.
  if ((OTRO_HACE.test(forma) || (VA_A.test(forma) && /\bque\b|\bpago\b/.test(forma))) && l.jugada && !/\b(?:trae|tiene|gan\w+|por que|como le hago|quito|pongo|apunto|no me alcanza|es (?:que|de)|_p (?:siempre|nunca|sube mucho))\b/.test(forma)) return "si_el_otro";
  if (l.personas.length > 0 && l.jugada && /_p (?:es capaz de|puede|quiere|va a|se ve que va a|parece que va a|tiene cara de que va a) .*\b(?:(?:le|la|lo) (?:pago|pagarias?|sigo|sigues|aguanto|veo|entro)|que hago|pago|me salgo|me voy)\b/.test(forma)) return "si_el_otro";
  if (/\b(?:no se (?:note|den cuenta)|disimul\w+|que no sepan que (?:tengo|traigo))\b/.test(forma)) return "bot:notan";
  if (/\b(?:se (?:van a |pueden )?(?:aprovech\w+|dan cuenta|dar cuenta|dieron cuenta)|leerte|leerme)\b/.test(forma) && l.personas.length === 0) return "bot:notan";
  if (/\b(?:quien|cual)\b.*\b(?:mas|menos) (?:fichas|lana|dinero|varo|feria|billetes|stack)\b/.test(forma) && !/\b(?:saco|saca|sacar|quit\w+|gan\w+|perd\w+)\b/.test(forma)) return "como_voy";
  if (/\b(?:cuant[oa]s?|que tan|como)\b.*\b(?:bote|pozo|olla)\b|\bbote\b.*\bcuant[oa]s?\b/.test(forma) && !/\b(?:pasad[oa]|anterior|ultim[oa]|antes|grande de|se llevo|gano|gane|hace rato|que es|lateral|apuesto|subo|_c)\b/.test(forma)) return "como_voy";
  if (l.personas.length > 0 && DIFERENCIA.test(forma)) return "como_voy";
  if (l.personas.length > 0 && /\b(?:que (?:opinas|piensas|dices|impresion)|mala espina|desconfi\w+|me quiere ver la cara)\b/.test(forma) && !/\bfichas\b/.test(forma) && !l.jugada) return "persona";
  if (/\b(?:guard|borr|qued)\w+\b.*\b(?:platica\w*|hablamos|conversacion|chat|escribo|digo)\b/.test(forma)) return "uso:hablar";
  if (/\b(?:cervezas?|chelas?|tequila|mezcal|tacos?|pizzas?|botana|papas|refrescos?|cafe|pastel|cena|comida|carne|hielos?)\b/.test(forma) && !/\b(?:fue|salio|paro|levanto|fichas?|mano|juega)\b/.test(forma) && !l.jugada && !l.cartas) return "otra_cosa";
  if (/\ben que (?:me|la|le|mano me|mano la)? ?(?:equivoc|fall|reg|rieg|cag)\w*[^s\W]\b/.test(forma)) return "repaso";
  if (/^(?:oye |a ver )?(?:me )?explic\w+(?: eso)? (?:otra vez|de nuevo|mejor|mas|bien)\b/.test(forma)) return "porque";
  if (/\b(?:es[eao]s?|est[eao]s?|los|el) (?:porcentajes?|numeros?|cuentas?)\b/.test(forma) && /\b(?:de donde|como|por que)\b/.test(forma) && !/\b(?:cartas?|fichas?)\b/.test(forma)) return "porque";
  if (/^(?:y |entonces )?mis? \w+/.test(forma) && queMano(forma) !== null && l.personas.length === 0) return "mi_mano";
  if (/^me voy(?: ya)?$/.test(forma) && turno === false) return "otra_cosa";
  if (/^ya me voy$/.test(forma)) return "otra_cosa";
  if (l.personas.length > 0 && FICHAS_DE.test(forma) && !/pasad|anterior|ultima|apost|subi|\b(?:pongo|corrijo|cambio|apunto|digo)\b/.test(forma)) return "como_voy";
  // «Beto siempre se va», «Ana anda muy loca».
  if (l.personas.length > 0 && CARACTER.test(forma) && !/\b(?:si|fichas?|cartas|mano|manos|arriba|abajo|lejos|pasada|anterior|ultima|por que|cuant\w+|fue|levanto|se fue)\b/.test(forma)) return "persona";
  if (esMia(l.resto)) return "otra_jugada";
  return null;
}
/** «¿Le gano a un par de ases?», «¿qué manos me ganan?», «si trae un 9 ¿me gana?» */
function comparaManos(l) {
  const forma = l.forma.replace(/\bme (?:tumb|mat|venc|truen|tron|aplast|revient|supera|part|friega|chinga|deja fuera)\w*/g, "me gana").replace(/\b(?:ya )?(?:vali|perdi|me chingue|me fregue)\b/g, "pierdo contra"), dicha = l.cartas || (l.una && l.una.r !== null) || queMano(forma) || l.dosDe !== null;
  if (/\bfichas?\b/.test(forma)) return false;
  if (/\b(?:pro|pros|profesional\w*|expert\w*|campeon\w*|torneo|partida|bot|computadora|siempre|noche|hoy)\b|\bte gan/.test(forma)) return false;
  if (dicha && /\b(?:le|les) (?:gano|ganaria|gana mi|ganamos)\b|\bgano (?:a|contra|con esto a)\b|\bme (?:gana|ganan|ganaria|vence|mata)\b|\bpierdo (?:con|contra)\b|\b(?:mi mano|esto) le gana\b/.test(forma) && !/\b(?:sale|cae|viene)\b/.test(forma)) return true;
  if (!dicha && l.personas.length > 0 && /\ble gano a _p\b|\bme gana _p\b/.test(forma) && /\b(?:con|esto|eso|ahorita|aqui|mi mano|esta)\b/.test(forma) && !/\bcomo\b/.test(forma)) return true;
  if (dicha && /\bsi (?:el |ella |alguien |el otro |_p |otro )?(?:trae|traen|tiene|tienen|trajera|tuviera)\b/.test(forma) && !/\bsi (?:tuviera|trajera)\b/.test(forma)) return true;
  return /\b(?:que|cual|cuales|con que|que otras?|contra que|a que|cuantas)(?: (?:manos?|cartas?|juegos?|jugadas?|cosas?|tipo de manos?))?(?: (?:es|son|seria|serian|lo|la|las|el|mano|manos|carta))*(?: que)?(?: \w+)? (?:me (?:pueden? )?(?:gana|ganan|ganar|ganarme|vence|vencen|matan)|(?:pueden? )ganarme|le gano|les gano|(?<=\bcon(?:tra)? (?:que|cual|cuales)\b.*)pierdo|le gana(?:n)? a (?:mi|esto|esta))\b/.test(forma)
    || /^(?:y |hay )?(?:algo|alguna mano|alguien)? ?(?:que )?me (?:puede|pueden) ganar(?: aqui| todavia| esta| esta mano| con esto| la mano)*$|\b(?:hay|habra) (?:algo|alguna mano|alguien|manos|quien) que me gan\w+\b/.test(forma);
}

const DE_LA_MANO = new Set(["porque", "que_hago", "otra_jugada", "si_el_otro", "mi_mano", "si_sale", "le_gano"]);
// Lo que hace pensar que se habla de la mesa, del bot o de la ventana, y no de otra cosa.
const DE_LA_MESA = /\b(?:ayud\w+|toca\w*|usarte|te us\w+|digo|figuras?|habl\w+|tocan?|me toc\w+|man[oi]\w*|cartas?|fichas?|jueg\w*|jug\w+|gan\w+|perd\w+|pierd\w+|bote|ciegas?|turno|consejo|mesa|partida|torneo|premio|apuest\w+|apost\w+|sub\w+|pag\w+|igual\w*|pas[oa]|farol\w*|blof\w*|baraja|ronda|boton|botones|programa|pantalla|ventana|error\w*|bot|eres|sabes|puedes|puedo|debo|conviene|porcentaje|probab\w+|chance|quien|por que)\b/;
/**
 * Qué se pregunta: { tipo, tema, persona, jugada, cantidad, cartas, una, palabra, seguro, otros }. `persona` es un asiento o
 * null. `seguro`: si no hace falta preguntarle qué quiso decir; `otros`, los temas que también podrían ser. `antes` es lo
 * que se entendió la vez anterior.
 */
export function entender(texto, { gente = [], antes = null, turno = true, enMano = true, debo = true, acabo = false, pregunta = false } = {}) {
  const l = leer(texto, gente), con = (tema, mas = {}) => ({ tipo: tipoDe(tema), tema, persona: l.personas[0] ?? null, jugada: l.jugada, cantidad: l.cantidad, relativa: l.relativa, cartas: l.cartas, una: l.una, mano: suMano(l.forma), dosDe: l.dosDe, palabra: l.palabra, cambia: l.cambia, limpio: l.limpio, seguro: true, otros: [], ...mas });
  if (l.limpio === "") return con("otra_cosa");
  if (/\bcamara\b|\b(?<!como )(?<!que tal )me (?:ves|espias|grabas|escuchas|estas (?:viendo|grabando|escuchando|espiando))\b|\b(?:ves|viendo) (?:mi pantalla|mis cartas)\b/.test(l.limpio)) return con("bot:ve");
  const serio = delicado(limpia(texto));
  if (serio) return con(serio);
  // «Si apuesto y me suben a 400»: primero lo mío y después lo suyo.
  const pasos = dosPasos(l.resto);
  if (pasos) {
    const lee = (t) => ({ jugada: jugada(t), cantidad: cantidad(t), relativa: relativa(t) }), [mia, suya] = [lee(pasos.mio), lee(pasos.suyo)], antesDel = (pasos.mio.match(/_p/g) ?? []).length;
    if (mia.jugada && suya.jugada) return con("si_el_otro", { ...suya, mia, persona: l.personas[antesDel] ?? l.personas[0] ?? null });
  }
  // Pregunta por alguien que no está en la mesa: mejor decirlo que contestar otra cosa.
  const NOMBRE = "([a-z]{3,})", quien = l.personas.length === 0 && (new RegExp(`^(?:y )?(?:como (?:juega|es|anda|ha jugado|viene jugando)|que tal (?:juega|es)|que sabes de|que (?:tiene|trae)|me cuido de|es (?:bueno|buena|malo|mala)|hablame de|que onda con|que opinas de como juega) ${NOMBRE}$`).exec(l.suelto)?.[1] ?? new RegExp(`^(?:y )?${NOMBRE} (?:como juega|que tal juega|juega (?:bien|mal|mucho|poco)|siempre \\w+|sube mucho|paga mucho|farolea)$`).exec(l.suelto)?.[1]);
  if (quien && !VECES.has(quien) && !limpia(texto).includes("seleccion")) return con("persona", { extrano: quien });
  const seguida = sigue(l, antes, { debo });
  if (seguida) return con(seguida.tema, seguida);
  const fijo = claro(l, { turno, enMano, debo, acabo, pregunta }), lista = temasDe(l);
  // «¿es agresivo?», «¿le creo?»: habla de quien se hablaba.
  const suya = l.personas[0] ?? (antes?.persona != null && EL.test(l.forma) ? antes.persona : null);
  // De lo que haría el otro cuenta su jugada, no la mía: «si pone 500, ¿me quedo?»
  const deOtro = () => { const t = loSuyo(l.resto); return { persona: suya, jugada: (t && jugada(t)) ?? (/\b(?:pago|sigo|salgo|voy|quedo)\b/.test(l.forma) ? null : l.jugada) ?? "subir", cantidad: cantidad(t ?? l.resto), relativa: relativa(t ?? l.resto) }; };
  if (fijo) return con(fijo, fijo === "si_el_otro" ? deOtro() : { persona: suya });
  // Una pregunta corta que empieza con «y» seguramente sigue con lo mismo.
  if (antes && /^(?:y|entonces|pero|o)\b/.test(l.forma) && l.forma.split(" ").length <= 7) {
    for (const x of lista) if (tipoDe(x[0]) === antes.tipo && antes.tipo !== "otra_cosa") x[1] *= SIGUE;
    const suma = lista.reduce((a, [, p]) => a + p, 0);
    for (const x of lista) x[1] /= suma;
    lista.sort((a, b) => b[1] - a[1]);
  }
  // Entre mano y mano se habla menos de la jugada.
  if (!enMano) { let suma = 0; for (const x of lista) suma += x[1] *= DE_LA_MANO.has(x[0]) ? 0.5 : 1; for (const x of lista) x[1] /= suma; lista.sort((a, b) => b[1] - a[1]); }
  const porTipo = new Map();
  for (const [tema, p] of lista) { const t = tipoDe(tema), hay = porTipo.get(t); if (hay) hay.p += p; else porTipo.set(t, { tema, p }); }
  const orden = [...porTipo.values()].sort((a, b) => b.p - a.p), [uno, dos] = orden;
  // Casi todo son palabras que no conozco, y nada de la mesa: es plática.
  const largas = limpia(texto).split(" ").filter((w) => w.length >= 4), raras = largas.filter((w) => !VECES.has(w));
  if (uno.p < SEGURO && raras.length > 0 && raras.length >= 0.6 * largas.length && l.personas.length === 0 && !l.cartas && !l.una && !l.jugada && !l.palabra && l.cantidad === null && (uno.p < CASI || uno.tema === "otra_cosa") && raras.every((w) => endereza(w) === w)) return con("otra_cosa");
  if (uno.p < SEGURO && /^(?:hola|buen[oa]s (?:dias|tardes|noches)|que onda|gracias)\b/.test(l.limpio) && l.personas.length === 0 && !l.jugada && !l.cartas) return con("otra_cosa");
  if (uno.p < SEGURO && !DE_LA_MESA.test(l.limpio) && l.personas.length === 0 && !l.cartas && !l.una && !l.jugada && !l.palabra && l.cantidad === null && orden.slice(0, 4).some((x) => x.tema === "otra_cosa")) return con("otra_cosa");
  return con(uno.tema, { ...(uno.tema === "si_el_otro" ? deOtro() : { persona: suya }), seguro: uno.p >= SEGURO || (uno.p >= CASI && uno.p - dos.p >= VENTAJA), parte: uno.p, otros: orden.slice(0, 3).filter((x) => x.p >= 0.08).map((x) => x.tema) });
}
