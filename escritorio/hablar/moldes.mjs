// Más maneras de preguntar, hechas con moldes: «(a|b) c» da «a c» y «b c». Una opción vacía vale: «(oye |)». De cada molde se
// sacan unas cuantas, siempre las mismas y repartidas, para que el aprendizaje no pese.
const DE_CADA = 14;
const MOLDES = {
  porque: `(oye |a ver |ay |neta |)(por que|como que|de donde sacas que|con base en que|cual es el motivo de que|cual es la razon para) (pago|suba|tire|me retiro|deberia pagar|tengo que tirar|quieres que pase|conviene igualar|hay que apostar|debo aguantar)
(no me convence|no me la creo|no estoy convencido|lo dudo|tengo dudas|como que no|no se yo|me suena raro|esta raro)( tu consejo| eso| lo que dices|, explicame| por que|)
(justifica|razoname|aclarame|desglosame|platicame|argumenta|fundamenta|cuentame)(me|) (eso|tu consejo|la jugada|por que|la decision|tu respuesta)
(todos dicen|mi compadre dice|me dijeron|siempre dicen|yo pensaba|se supone|la gente dice|vi en un video) que (con esto|con esta mano|con _c|asi|aqui|con ases|con reyes) (siempre |)(se sube|hay que subir|no se paga|se tira|se debe subir|es mejor subir|no se tira)
(y tu |)como (sabes|le haces para saber|puedes estar seguro|supiste) que (hay que pagar|conviene tirar|debo subir|esa es la buena|eso es lo mejor|tengo que pasar)
(si traigo|si tengo|trayendo|teniendo|con) (buena mano|tan buena mano|casi color|casi escalera|un as|un par|un rey|dos altas|puro aire|nada) por que (pago|paso|la tiro|me retiro|no subo|subo|apuesto)
(que |)(te hizo|te hace|te lleva a) (decir|pensar|creer|recomendar) (eso|que pague|que voy bien|que me salga|que gano|que suba|que es buena idea|que debo pasar)( aqui| ahorita|)
(en serio|de veras|neta|seguro|a poco|es neta)( que|) (la tiro|conviene|eso es lo mejor|le entro|me salgo|esa es la jugada|es buena idea)
(que sentido|que chiste|que caso|que ventaja|que beneficio) (tiene|hay en|le ves a) (pasar|subir|pagar|tirarla|eso|igualar)`,
  que_hago: `(y |entonces |bueno |ora |)(que hago|que hacemos|que procede|que sigue|que me toca hacer|que me conviene|que harias|como le hago|que dices)( aqui| ahora| con esta mano| con esto| entonces| tu|)
(cual es|dime|dame|repiteme|cual era) (la jugada|tu consejo|el consejo|tu recomendacion|la movida|la buena)( aqui| otra vez|)
(pago|igualo|le entro|la juego|me quedo|le sigo|la aguanto) o (me salgo|me voy|la tiro|no|la suelto|me rajo|mejor no|subo)
(ayudame|echame la mano|orientame|aconsejame|sacame de dudas)( aqui| con esta| con esta mano| que no se que hacer|)
no se (que hacer|si pagar|si subir|si tirarla|si entrarle|si salirme|que jugar)( aqui| con esta|)
(cuanto|a cuanto|de cuanto) (le meto|apuesto|subo|le echo|le pongo|seria bueno apostar|la subo)( aqui|)`,
  otra_jugada: `(oye |)(y si |que tal si |que pasa si |y si mejor |)(le meto|le pongo|le echo|apuesto|subo a|le subo a|la subo a|le aviento|le pego un apuesta de|le doy) _n( fichas| de una vez| nomas| de jalon|)
(tengo ganas de|ando con ganas de|se me antoja|me dan ganas de|estoy tentado a|quisiera|quiero|me late) (meter todo|ir con todo|subirle|pagar|tirarla|aventar todas las fichas|apostar fuerte|irme|salirme|verla|jugarmela)
(ya me dio miedo |tengo miedo |ya no se |creo que |chance |la verdad |)mejor (la tiro|aviento las cartas|me salgo|me espero|paso|nomas pago|le subo|la suelto|ya no le entro|me aguanto|subo tantito|le bajo)
(esta|estaria|seria|es) (muy |)(mal|malo|loco|tonto|burrada|mala idea|una tonteria|arriesgado|un error) (si |)(pago|subo|la tiro|paso|pagar|subir|ir con todo|tirarla|aventar todo|irme)
(puedo|se puede|se vale|me dejas|podria|convendria|valdria la pena) (pasar|subir|igualar nomas|pagar|apostar poquito|ir con todo|meter menos|subirle mas|retirarme)( aqui| ahorita| otra vez|)
(y si |)(nomas|solo|nada mas) (pago|igualo|completo|paso|veo|espero a ver que sale|le doy call)
(y |)(nunca|alguna vez|a veces|casi nunca|tu) (tirarias|pagarias|subirias|pasarias|te irias|farolearias) (esto|aqui|esta mano|con esto)
(lo asusto|los asusto|le meto un susto|le hago un farol|los corro|los saco|le meto presion)( con una apuesta| y ya| o que| a ver si se va|)`,
  si_el_otro: `(digamos que|ponle que|supon que|imagina que|suponiendo que|y si|que tal si|que hago si|que pasa si|y cuando) (_p|el|el otro|alguien|el de al lado|uno) (se pone loco y |se envalentona y |se calienta y |luego |)(mete todo|me sube|sube a _n|va con todo|me avienta todo|apuesta fuerte|le mete _n|me mete _n|me la sube|sube mas|se avienta)( que hago| le pago| pago| le sigo| me voy|)
(y si |que hago si |que pasa si |)(me la regresan|me la regresa a _n|me la devuelve mas fuerte|me contesta con todo|me responden con otra subida|me la revientan|me contraataca|me dobla la apuesta|me resuben)( que hago| pago|)
(y si |que pasa si |)(_p|alguien mas|el otro|nadie|los dos|todos) (tambien paga|paga|me paga|tambien le entra|entra|me la ve|iguala|quiere ver|me sigue|se raja|se sale|se va|suelta)
(le pago|le entro|me voy|la aguanto|le sigo) si (me sube|me avienta todo|_p sube|me meten _n|va con todo|me resuben)`,
  otras_cartas: `(que harias|que hubieras dicho|que me dirias|que hubieras hecho|harias lo mismo|como la jugarias) (con|si traigo|si me salen|si me tocan|si tuviera|si me dan|si me llegan|si trajera) _c
(y |oye y |)(con|si trajera|si me salen|si me hubieran tocado|si fueran|si me caen|si hubiera traido) _c( le entras| le entro| subo| que| igual| tambien| tambien la tiras| si subes|)
(y |)(_c como se juega|como se juegan _c|que tal _c|_c se tiran|_c se juegan|_c son buenas aqui)`,
  mi_mano: `(que tan|esta|es) (buena|fuerte|chida|fea|mala|debil|gacha|perrona|decente) (esta|mi|la) (mano|carta)( pa empezar| o no| o que| ahorita|)
(_c|esto|mi mano|mi par|lo que traigo|lo que tengo) (es|esta|sirve|es bueno|es buena mano|vale|rifa|jala|alcanza)( pa empezar| para algo| o no| o que| para ganar|)
(cuantas|cuales|que) (cartas |)(me hacen|me dan|me completan|me arman|quedan para) (la escalera|el color|la tercia|el full|algo|otro par|dos pares)
(que|cual) (carta |)(me ayuda|me salva|ocupo|necesito|me falta|quiero|espero|me conviene que salga|tendria que caer)( pa ganar| en la que sigue| para completar|)
(ya tengo|tengo|traigo|ya arme|ya se me hizo|ya hice|me falta poco para) (algo|la escalera|el color|un par|dos pares|la tercia|juego|full)( o todavia no| o no| ya|)
(que posibilidades|que chance|que probabilidad|cuantas chances|que tan facil es|que tan dificil es) (tengo de |hay de |)(ganar|ganarla|completar|ligar|armar algo|que me salga)( con esto| esta mano| la escalera|)
mi (par|carta|mano|pareja|color)( de _c|) (es|esta) (el mas alto|la mas alta|muy bajo|muy baja|alto|la buena|el bueno|chiquito)`,
  si_sale: `(y si|que pasa si|que tengo si|gano si|me sirve si|que tal si) (sale|cae|viene|llega|toca|ponen) (un as|un rey|otro 8|una reina|otra de corazones|una jota|un 7|otro 5|corazon|trebol|un 10)( en la ultima| en la que sigue| en el river|)`,
  le_gano: `(que mano|cual|que cartas|que juego|con que|que cosa|cual mano) (es |seria |son |)(la que |las que |el que |lo que |)(me gana|me tumba|me mata|me vence|me truena|me supera|me ganaria|me tumbaria|me aplasta|me deja fuera)( aqui| ahorita| ya|)
(si |y si |)(_p|el otro|alguien|el|uno) (tiene|trae|trajera|tuviera|anda con|esconde) (un as|un rey|_c|una tercia|color|escalera|dos pares|un full|un 9|par de reyes) (me gana|ya vali|ya perdi|le gano|pierdo|me tumba|me chinga|gano yo|quien gana)
(con esto|con eso|con esta mano|ahorita|asi|aqui) (le gano a|le ganaria a|me gana) (_p|todos|los demas|alguien|alguno|un par mas alto|una tercia)
(tengo|traigo) la (mejor mano|mas alta|mano ganadora|buena)( ahorita| posible| o alguien me gana|)`,
  persona: `(_p|ese _p|la _p|el _p) (es|anda|esta|se ve|juega) (de los que se rajan|muy apretado|bien loco|muy agresivo|muy miedoso|bien suelto|medio loco|raro|muy calmado|de los que pagan todo|bien tranquilo|muy fuerte)( hoy| ahorita| o que| no|)
(_p) (siempre|nunca|casi siempre|casi no|a cada rato|seguido) (anda subiendo|sube|paga|se raja|se va|blofea|le entra|apuesta|tira|farolea)( no| verdad| o que|)
(como|que tal|que onda con|que sabes de|que piensas de|dime de|platicame de|como ves a|que hay de) _p( para jugar| jugando| hoy|)
(quien|cual|quien de estos|cual de todos) (es el que |)(mas |menos )(sube|paga|se raja|blofea|juega|aprieta|le entra|apuesta|tira sus cartas|arriesga)
(le creo|le hago caso|le tengo miedo|le tengo que tener miedo|me fio de) (a |)(_p|esa apuesta|ese)( o no|)`,
  cuidado: `(a quien|a cual|a cual de estos|con quien|contra quien) (le puedo sacar mas fichas|le saco mas|me conviene jugar|le puedo ganar|me meto|no me meto|le entro|le robo|ataco|le tiro)
(quien|cual) (es|esta|anda|se ve) (el |)(mas |)(peligroso|facil|debil|fuerte|bravo|duro|picudo|temible|flojo)( de la mesa| ahorita| de todos|)`,
  sus_cartas: `(que|que cartas|que mano) (crees que |)(trae|tiene|traera|tendra|esconde|anda trayendo) (_p|el otro|ese|el de enfrente)
(_p) (trae|tiene|traera) (algo|algo bueno|buena mano|color|par|ases|puro aire|nada)( o blofea| o me engaña| tu crees|)`,
  como_voy: `(cuantas|cuanto|como cuantas) (fichas |)(tengo|traigo|me quedan|me sobran|llevo|junte|trae _p|le quedan a _p|tiene _p|trae cada quien)( ahorita| ya| todavia|)
(voy|ando|vengo|estoy) (ganando|perdiendo|bien|mal|arriba|abajo|para ganar|para perder|de los ultimos|hasta atras|hasta arriba|en la lona|a medias)( o ya vali| o que| o no| en el torneo| ahorita|)
(ya me cargo el payaso|ya vali|ya valio|todavia la hago|todavia la armo|sigo vivo|estoy frito|tengo esperanza|ando quebrado)( o todavia no| en el torneo| en la partida| o que| de fichas|)
(cuanto|que|como cuanto) (se lleva|gana|le toca|le dan|cobra) (el que quede en |el que queda en |el |al |)(primero|segundo|tercero|segundo lugar|primer lugar|ultimo)
(cuanto|como cuanto|que tanto) hay (ahorita |)en (el bote|la mesa|juego|medio|la olla)
(en que lugar|en que puesto|en cual lugar) (voy|estoy|ando|vamos|va _p|esta _p|quede)`,
  manos_pasadas: `(con que|como|cuanto|de cuanto) (se llevo|gano|se la llevo|perdi|perdio|fue|se gano) (_p |yo |)(la mano|el bote|esa|la|la ultima|la pasada|la anterior)( de hace rato| de antes| de ahorita| pasada|)
(que|que fue lo que) (paso|hizo _p|hice|salio|traia yo|tenia) (en la pasada|hace rato|en la mano de antes|hace una mano|en la que acaba de pasar|en la mano _n|ahorita que acabo)
(cuentame|recuerdame|dime|repiteme) (la mano|como quedo la mano|que paso en la mano|quien gano la mano) (pasada|anterior|de hace rato|de antes|_n)`,
  repaso: `(dime la neta |la verdad |a ver dime |oye |)(que tan (mal|bien)|como) (he jugado|voy jugando|estoy jugando|ando jugando|jugue|la jugue|lo estoy haciendo|lo hice)( hoy| hasta ahorita| esta noche|)
(donde|en que mano|cuando|en cual|en que jugada) (la regue|me equivoque|la cague|falle|meti la pata|hice mal|me fui mal)( mas| feo|)
(hice|estuvo) (bien|mal) (en |que |lo de |)(pagar|pagara|subir|subirle|salirme|irme|me fuera|tirarla|no pagar|aguantar)( ahi| esa| la vez pasada| hace rato|)
(debi|deberia haber|tenia que|me hubiera convenido|era mejor) (pagar|haber pagado|subir|tirarla|irme|haberme ido|aguantar|haberle subido)( ahi| esa| antes|)
(que me recomiendas|dame consejos|que hago|algun consejo|como le hago) para (jugar mejor|mejorar|no regarla|aprender|no perder tanto|ser mejor)`,
  palabra: `(y |oye y |)(eso de|eso del|lo de|lo del|esa cosa del|la cosa esa de) (las ciegas|el river|flop|turn|kicker|el boton|ante|los outs|la ciega chica|bote lateral|el farol)( que onda| que es| como es| como funciona| no le entiendo|)
(las ciegas|el river|el turn|el flop|el kicker|el ante|el boton|un proyecto|la burbuja)( que onda| que son| que es| que significa| para que son| para que es| como funciona)
(que gana|quien gana|que vale mas|que es mas|cual es mejor|cual vale mas) (color|full|tercia|escalera|dos pares|un par|poker) (o|contra) (escalera|color|tercia|full|dos pares|carta alta)
(tres iguales|un color|dos pares|una tercia|un full|cuatro iguales|una escalera|un par) (le gana|le ganan|gana|pierde) (a|contra) (dos pares|una escalera|un color|una tercia|un par|un full)
(explicame|enseñame|recuerdame|no me acuerdo|no se|dime) (que es|cual es|como es|que era) (el flop|la ciega grande|un kicker|el turn|un farol|el river|una escalera|el orden de las manos|el ante)`,
  "bot:bueno": `(que tanto|cuanto|de veras|en serio|si|hasta donde) (te puedo|te podemos|le puedo|puedo|se puede|debo) (creer|confiar|hacer caso|fiar)( a ti| en ti| a tus consejos| en lo que dices| con los ojos cerrados|)
(que tan|cada cuanto|cuantas veces) (acertado eres|seguro es tu consejo|confiables son tus consejos|le atinas|aciertas|te fallan los consejos|seguros son)( o no| de verdad|)
(no la vas a|no me vas a|no te vayas a|no vayas a|que tal si la) (regar|cagar|equivocar|fallar|hacer quedar mal)( verdad| o si| eh|)
(que tan|eres) (bueno|chingon|confiable|picudo|crack|fuerte)( eres| jugando| para esto| en el poker| de verdad|)
(seguro que sabes|si sabes|de veras sabes|sabes bien) (jugar|lo que haces|de poker|jugar poker)( o no| o que|)
(te equivocas|la riegas|fallas|metes la pata) (mucho|seguido|a veces|o nunca|de repente)`,
  "bot:como": `(a poco |y |)(aprendiste|te enseñaste|te entrenaste|te entrenaron) (tu solo|solito|tu solito|jugando|con videos|viendo gente)
(como|quien|donde|cuando) (aprendiste|te enseño|te entrenaron|te hicieron|te programaron|sacas tus cuentas|haces las cuentas)`,
  "uso:deshacer": `(chin |ups |ay |chispas |no |)(le di|le pique|puse|apunte|marque|aprete) (a |)(pasar|subir|que se retiro|igualar|otra cosa|retirarse|que pago|sin querer) (y era|en vez de|y no era|pero era|y queria) (subir|pasar|igualar|otra|retirarse|la otra)
(le di|le pique|le piqué|aprete|toque) (mal|sin querer|de mas|donde no|al boton equivocado|dos veces|antes de tiempo)( como le hago| como regreso| ayuda|)`,
  "uso:quitar": `(_p|uno|mi cuñado|un amigo) (ya se fue|se tuvo que ir|se fue a dormir|ya no quiere jugar|se paro al baño|se salio tantito|fue por algo|ya no va a jugar|se salio del juego)( como lo quito| que hago| como le hago| que pongo|)`,
  "uso:agregar": `(mi primo|un amigo|mi hermano|otro cuate|mi cuñado|el vecino|alguien mas) (quiere entrarle|quiere jugar|acaba de llegar|ya llego|se quiere sumar|va a jugar|se quiere meter)( como lo apunto| como lo meto| como le hago| donde lo pongo|)`,
  "uso:fichas": `(_p|mi primo|el) (compro|pidio|metio|se metio|agrego|recompro) (mas|otras _n|_n|mas fichas|otras fichas)( donde lo pongo| como lo apunto| como le hago|)
(a _p|a mi) (le |me |)(faltan|sobran|pusiste mal|pusiste de mas|pusiste de menos) (las |)fichas`,
  "uso:novi": `(no vi|no me fije|no alcance a ver|se me fue|no supe|no me di cuenta de) (cuanto apostaron|que hizo _p|cuanto puso|quien gano|cuanto subio|que jugada hizo|si pago)( que pongo| que le pongo| como le hago|)`,
  "uso:ciegas": `(ya |)(subieron|cambiaron|van a subir|toca subir|suben) las ciegas( donde le pongo| como le hago| como lo pongo| a 50 y 100|)
(donde|como) (cambio|subo|pongo|muevo|le muevo a) (las ciegas|el ante|los premios|el nivel)`,
  "uso:guardar": `(como|donde) (guardo|cierro|le apago|termino|salgo de) (la partida|esto|el programa|el juego|aqui)
(si |que pasa si )(cierro|apago|se apaga|se va la luz|se cierra) (la ventana|la compu|la computadora|esto|)( se pierde todo| se guarda| pierdo la partida|)
(podemos|puedo) (seguirle|seguir|continuar|terminar) (mañana|otro dia|al rato|despues|la semana que entra)`,
  otra_cosa: `(ya se acabaron|ya se acabo|se nos acabaron|ya no hay|faltan|pasame|trae|quien trajo) (las papas|la botana|los hielos|el refresco|las chelas|los tacos|la salsa)
(mañana|al rato|el lunes|hoy) (hay que|tengo que|me toca) (madrugar|trabajar|ir a la chamba|ir por los niños|levantarme temprano|estudiar)( que flojera| ni modo| chale|)
(que|ay que) (flojera|sueño|hambre|calor|frio|chido|padre|risa|coraje|gusto|emocion|nervios|triste|bonita noche)( tengo| hace| me da| traigo| la verdad|)
(mi|el|la) (perro|gato|hijo|vecino|suegra|television|telefono|coche|equipo) (no deja de|ya|se|esta) (ladrar|llorar|durmio|descompuso|prendida|jugando|perdio|cayo)
(estuvo|esta|que) (buena|rica|sabrosa|bonita|padre) (la cena|la noche|la musica|la carne asada|la reunion|la pizza)
(oye |)(ya viste|supiste|te enteraste|sabias) (del partido|la novela|lo del clima|que gano mexico|de mi primo|la noticia)
(gracias|muchas gracias|te pasaste|que chido eres|buena onda|te luciste|bien ahi)( bot| de verdad| por todo| por la ayuda|)`,
};
/** Todas las opciones de un molde, como lista de listas. */
function trozos(t) {
  const salen = [];
  for (let i = 0, llano = ""; i <= t.length; i++) {
    if (i < t.length && t[i] !== "(") { llano += t[i]; continue; }
    if (llano) salen.push([llano]); llano = "";
    if (i === t.length) break;
    let hondo = 1, j = i + 1, parte = ""; const partes = [];
    for (; hondo > 0; j++) { const c = t[j]; if (c === "(") hondo++; if (c === ")" && --hondo === 0) break; if (c === "|" && hondo === 1) { partes.push(parte); parte = ""; } else parte += c; }
    salen.push([...partes, parte].flatMap((p) => (p.includes("(") ? varias(p, 99) : [p]))); i = j;
  }
  return salen;
}
/** Hasta `cuantas` frases de un molde: cada opción sale por turno, a distinto paso en cada hueco. */
function varias(molde, cuantas = DE_CADA) {
  const partes = trozos(molde), total = partes.reduce((n, p) => n * p.length, 1), salen = new Set(), tope = Math.max(...partes.map((p) => p.length));
  for (let k = 0; k < Math.min(total * 3, Math.max(cuantas, tope) * 2) && salen.size < Math.max(cuantas, tope); k++) salen.add(partes.map((p, h) => p[(k * (h % 2 ? 1 : 1 + (h % 3)) + Math.floor(k / p.length) * (h + 1)) % p.length]).join("").replace(/\s+/g, " ").trim());
  return [...salen];
}
const NOMBRES = ["ana", "beto", "carla", "pedro", "rogelio", "tomas"], CARTAS = ["par de cuatros", "as y cinco", "reyes", "dos jotas", "rey y reina", "par de nueves", "as y diez", "ases", "9 y 8", "dos cuatros", "par de reinas"], FICHAS = ["200", "500", "80", "1000", "350", "120"];
/** [tema, frase], con los nombres, las cartas y las cantidades puestas. */
export const HECHAS = Object.entries(MOLDES).flatMap(([tema, t]) => t.split("\n").flatMap((m) => varias(m)).map((f, k) => [tema, f.replace(/\b(?:un )?_p/g, NOMBRES[k % 6]).replace(/_c/g, CARTAS[k % 11]).replace(/_n/g, tema === "manos_pasadas" ? String(1 + (k % 9)) : FICHAS[k % 6])]));
