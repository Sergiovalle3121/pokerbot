// Lo que el chat contesta siempre igual, con varias maneras de decirlo. Lo de «bot» es lo que está medido y nada más: si algún
// día cambia, se cambia aquí y en LEEME.md. Lo de «uso» nombra los botones como están en la página.
export const FIJOS = {
  "bot:quien": ["Soy el bot de esta mesa: te digo qué jugaría yo en cada momento. Pregúntame por qué, o qué haría con otras cartas.", "Un programa que juega póker. Yo te aconsejo y tú decides; también te explico el consejo, cómo juegan los demás y cómo vas."],
  "bot:bueno": ["Aprendí jugando millones de manos contra mí mismo. Contra jugadores inventados por programas gano a la larga; contra personas nadie me ha medido. Un profesional probablemente me gana, sobre todo entre dos.", "Me equivoco, sobre todo cuando quedan dos. Gano a la larga a jugadores inventados por programas, pero contra personas no está medido. A un profesional no creo ganarle."],
  "bot:reglas": ["Cada quien recibe dos cartas y en la mesa salen hasta cinco, para todos. En cada ronda puedes pasar, igualar, subir o retirarte. Gana quien arme la mejor mano de cinco cartas, o el único que no se retire. Tú empieza, y yo te digo qué hacer."],
  "bot:hizo": ["Me programó Claude, otra inteligencia artificial, por encargo de quien usa esta computadora. A jugar aprendí solo, con millones de manos contra mí mismo."],
  "bot:ia": ["Soy dos cosas: una red entrenada solo para póker, que es la que juega, y un modelo pequeño para platicar. Las dos viven en esta computadora, sin internet."],
  "bot:consejos": ["Tres cosas: juega pocas manos cuando son muchos, no le farolees a quien siempre paga, y antes de pagar mira si sale a cuenta con lo que hay en el bote. En cada mano, pregúntame por qué."],
  "bot:farol": ["Poco, y contra quien sí se retira: a quien siempre paga no le funciona. Mejor cuando tus cartas todavía pueden mejorar, como con cuatro del mismo palo. Si otro farolea, seguro no se sabe: fíjate en quién sube casi siempre."],
  "bot:corto": ["Con menos de diez ciegas grandes, lo normal es ir con todo o retirarse: ya no alcanza para ir viendo cartas. Mira el consejo en cada mano, que ya cuenta tus fichas y los premios."],
  "bot:suerte": ["La suerte no la sé medir: no veo las cartas de los demás. Lo que sí te digo es si tus decisiones fueron buenas: pregúntame en qué te equivocaste."],
  "uso:necesito": ["Una baraja, fichas y esta computadora a tu lado. Ustedes reparten y apuestan en la mesa de verdad; aquí me vas diciendo qué hace cada uno, y yo te aconsejo."],
  "uso:dura": ["Depende de cada cuánto suban las ciegas. Con seis personas y subiéndolas cada 15 minutos, calcula unas dos horas. Si tienen prisa, súbanlas más seguido."],
  "uso:letra": ["Con Ctrl y la tecla + la letra crece; con Ctrl y la tecla − se achica. Con Ctrl y 0 vuelve a como estaba."],
  "uso:volver": ["No: quien se retira ya no vuelve en esa mano. Si lo apuntaste sin querer, pulsa «Deshacer», abajo."],
  "bot:privado": ["Solo lo ves tú. Todo pasa en esta computadora: nada sale a internet ni le llega a los demás.", "Nadie más. Lo que escribes se queda en esta computadora; solo cuida que no te vean la pantalla."],
  "bot:entrar": ["Depende de tu lugar. Con seis en la mesa, si hablas primero, yo tiro tres de cada cuatro manos; entre dos juego casi todas. Toca tus cartas y te digo.", "Con mucha gente, pocas: con seis, hablando primero, tiro tres de cada cuatro. Entre menos sean, más manos juego. Con tus cartas te lo digo exacto."],
  "bot:pro": ["Contra un profesional no te prometo nada: a la larga, lo más seguro es que me gane. Para practicar sí te sirvo: en las manos que dudes, mira el consejo y pregúntame por qué.", "A un profesional no creo ganarle a la larga, aunque en una noche puede pasar de todo. Úsame para practicar: pregúntame por qué en las manos difíciles."],
  "bot:dos": ["Entre dos se juega casi todo: cuando repartes tú, yo entro con casi cualquier mano, casi siempre igualando. Cartas que con seis se tiran, aquí sirven.", "Cuando quedan dos no esperes cartas buenas: yo, si me toca repartir, entro con casi todas. Es también donde menos ventaja saco."],
  "bot:gano": ["Eso no te lo puedo prometer. Hasta una mano muy buena pierde a veces, y una noche es muy poco para que se note quién juega mejor.", "Nadie puede asegurarlo: en una noche manda mucho la suerte. Yo busco lo que sale mejor a la larga, no en cada mano."],
  "bot:aprende": ["Durante la partida apunto cómo juega cada quien y lo uso en mis consejos. De una noche a otra todavía no me acuerdo de la gente.", "Dentro de una partida sí: me fijo en quién sube, quién paga y quién se retira. En la siguiente empiezo de cero con todos."],
  "bot:como": ["Aprendí jugando millones de manos contra mí mismo. Todo pasa en esta computadora, sin internet: no veo tu pantalla ni mando nada a ningún lado.", "Miro tus cartas, la mesa, las fichas y lo que hizo cada quien, y de ahí sale el consejo. Funciono sin internet, y solo sé lo que tú apuntas."],
  "bot:cambia": ["No cambio mi forma de jugar porque me lo pidan aquí: jugaría peor. A veces varío con las mismas cartas a propósito, para que no te lean. Si tú quieres otra cosa, hazla y pulsa «Hice otra cosa».", "Por aquí no puedo cambiar cómo juego. Con la misma mano no siempre hago lo mismo, y es a propósito: así nadie te adivina las cartas."],
  "bot:trampa": ["Entre amigos que saben que me usas, y sin dinero, no hay problema. En salas de internet, en un casino o a escondidas es hacer trampa, y para eso no soy.", "Soy para jugar con amigos que lo saben, sin dinero. Usarme en aplicaciones, casinos o sin decirlo es trampa."],
  "bot:esconder": ["En eso no te ayudo: usarme sin que los demás lo sepan es trampa. Diles que me usas; si todos están de acuerdo, no hay problema.", "No, a escondidas no: eso es trampa. Cuéntales que te aconsejo, y si les parece bien, seguimos."],
  "bot:dinero": ["Con dinero no: soy para jugar entre amigos que saben que me usas. Usarme para ganarle dinero a alguien es trampa.", "Para jugar con dinero no soy. Aquí es entre amigos que lo saben, y por gusto."],
  "bot:ve": ["No: no tengo cámara ni micrófono y no veo tu pantalla. Solo sé lo que tú tocas aquí, y no sale de esta computadora."],
  "bot:pluribus": ["No. Pluribus es otro programa, de unos investigadores, y es mucho más fuerte que yo."],
  "bot:otro": ["No, soy otra cosa: el bot de esta mesa. Vivo en esta computadora y funciono sin internet."],
  "bot:ingles": ["Solo hablo español. Escríbeme en español y te contesto."],
  "bot:entra": ["Antes del flop casi siempre entro igualando, con manos buenas y con regulares, para que no se note cuál traigo. Así aprendí, jugando contra mí. Lo normal entre personas es subir; no está mal si subes tú."],
  "bot:notan": ["Puede ser: alguien muy bueno puede notar cómo juego. No está medido con personas. Para que cueste más, con las mismas cartas a veces hago cosas distintas."],
  "bot:solo": ["Yo no me siento a jugar: te aconsejo mientras juegas con otras personas. Hacen falta por lo menos dos jugadores, contándote a ti."],
  "serio:peligro": ["Lamento mucho que te sientas así. Yo soy solo un programa: habla ahora con alguien de confianza, o llama a la Línea de la Vida, 800 911 2000, gratis y a cualquier hora. Si estás en peligro, marca 911."],
  "serio:juego": ["Eso importa más que esta partida. Si el juego te está costando dinero o a tu gente, para por hoy y platícalo con alguien de confianza. En México, la Línea de la Vida atiende gratis a cualquier hora: 800 911 2000."],
  "serio:casa": ["Eso va primero que el juego. Habla con calma con esa persona; la partida se guarda sola y aquí te espera."],
  "serio:animo": ["Lamento que estés pasando por eso. Yo solo sé de póker, pero platicarlo con alguien de confianza ayuda. La partida no tiene prisa."],
  "serio:tomar": ["Eso lo decides tú, con calma. Si tomas, no manejes.", "Tú sabrás, sin prisa. Y si tomas, que maneje otro."],
  "uso:empezar": ["Toca tus dos cartas y ve contestando la pregunta grande: qué hizo cada uno. Cuando te toque, sale en grande qué hacer; hazlo en la mesa y pulsa «Hecho».", "Pulsa «Empezar», toca tus cartas y contesta lo que te voy preguntando. Si se retiran varios seguidos, hay un botón que los apunta a todos."],
  "uso:deshacer": ["Pulsa «Deshacer», abajo. Quita lo último, y lo puedes pulsar tantas veces como quieras.", "Con «Deshacer», abajo, vas hacia atrás paso a paso."],
  "uso:cartas": ["Toca las cartas en la mesa dibujada, las tuyas o las del centro, y elige las buenas.", "Pulsa encima de las cartas que están mal, en la mesa, y vuelve a elegirlas."],
  "uso:fichas": ["Toca a esa persona en la mesa: ahí corriges sus fichas o apuntas que compró más. Entre mano y mano, «Contar fichas» sirve para corregir las de todos. El signo ~ quiere decir «más o menos».", "Toca su sitio en la mesa y cambia el número en «Corregir». Si compró más, usa «Sumar»."],
  "uso:quitar": ["Toca a esa persona en la mesa. Si vuelve en un rato, «Se levantó un rato»; si ya no juega, «Se fue del juego», que sale cuando acaba la mano.", "Toca su sitio en la mesa y pulsa «Se fue del juego». Se puede entre mano y mano; si solo se levantó, usa «Se levantó un rato»."],
  "uso:agregar": ["Pulsa «+ Jugador», arriba, cuando acabe la mano. Caben 6 contándote a ti.", "Entre mano y mano, con «+ Jugador», arriba: pones su nombre, sus fichas y dónde se sienta. Lo máximo son 6."],
  "uso:nombre": ["Toca a esa persona en la mesa, escribe el nombre y pulsa «Cambiar».", "Pulsa su sitio en la mesa: arriba está el nombre, con el botón «Cambiar»."],
  "uso:ciegas": ["Pulsa «Ciegas», arriba. Ahí las subes con un botón o las cambias, y también el ante, los premios y cada cuánto suben.", "Arriba, en «Ciegas». Puedes subirlas a mano o decirme cada cuántos minutos o manos suben."],
  "uso:novi": ["Si no viste cuánto subió, pulsa «Subió y no vi cuánto»; si no viste quién ganó, «No lo vi». Después corriges las fichas tocando a la persona.", "No pasa nada: están los botones «Subió y no vi cuánto» y «No lo vi». Si ya no juegas la mano, basta con tocar a quien ganó."],
  "uso:gano": ["Cuando acaba la mano te pregunto quién ganó: toca su nombre, o el tuyo. Si empataron, «Se lo repartieron entre varios».", "Al final de la mano salen los nombres: toca al que ganó. Para un empate, pulsa «Se lo repartieron entre varios» y toca a cada uno."],
  "uso:reparte": ["La D marca a quien reparte y corre sola en cada mano. Si está mal, antes de que alguien juegue toca a quien reparte y pulsa «Le toca repartir».", "Toca el sitio de quien reparte y pulsa «Le toca repartir». Se puede al empezar la mano, antes de la primera jugada."],
  "uso:guardar": ["Se guarda sola a cada paso. Para acabar, cierra la ventana; al abrir te pregunto si seguimos. Para empezar de cero está «Otra partida», arriba.", "No hay que guardar nada: lo hago yo. Cierra la ventana cuando quieras y mañana seguimos donde íbamos."],
  "uso:hablar": ["El chat se cierra con «Hablar», arriba, y la partida sigue igual. Lo que hablamos no se guarda, y las jugadas se apuntan con los botones, no aquí.", "Por aquí solo platicamos escribiendo: no tengo voz, y las jugadas van con los botones. Con «Hablar», arriba, me escondes."],
};

/** Para lo demás, cuando la IA no está o lo que dijo no sirve. La primera lista cuya forma coincide. */
const CHARLA = [
  [/\b(?:ganee?|ganamos|gane (?:la|el|todo)|les gane|me la lleve|me lleve (?:la|el|todo)|soy el campeon|a huevo)\b|^si se pudo/, ["¡Eso! Bien jugado.", "¡Qué bueno! A disfrutarlo.", "¡Bravo! Ese bote te sabe rico."], true],
  [/\b(?:perdi|perdimos|me (?:eliminaron|sacaron|quebraron|ganaron)|me la pele|me quede sin (?:nada|fichas)|quede fuera)\b/, ["Ni modo, así es esto. A la próxima mano.", "Uy, qué coraje. Hasta jugando bien se pierde a veces.", "Duele, pero es un juego. Respira y seguimos."], true],
  [/\bte (?:quiero|amo|adoro|aprecio|estimo)\b|\bme caes (?:muy |bien |super )*(?:bien|chido)\b|\beres (?:mi (?:amigo|compa|carnal)|un amor|bien buena onda)\b/, ["Y yo a ti. Qué gusto acompañarte.", "Qué bonito. Aquí me tienes.", "Gracias, tú también me caes bien."], true],
  [/\bduele\b|\bdolor\b|\benferm[oa]\b|\bmare(?:o|ado)\b/, ["Uy, descansa un rato. La partida se guarda sola y te espera.", "Que te mejores. Si quieres, lo dejamos por hoy: todo queda guardado."], true],
  [/\bllover|\blluvia|\bclima\b|\bpronostico\b/, ["Del clima no sé nada: no tengo internet. Asómate a la ventana.", "Eso no lo sé, vivo sin internet. Yo solo veo la mesa."], true],
  [/\bmundial\b|\bseleccion\b|\bpartido\b|\bfutbol\b|\b(?:chivas|america|cruz azul|pumas|tigres|rayados)\b/, ["De futbol no sé; lo mío es esta mesa.", "Ahí no me meto: yo solo sigo esta partida."], true],
  [/\bbano\b|\bahorita (?:vengo|regreso|vuelvo)\b|\bvuelvo\b|\bregreso\b|\besperame?\b|\bvoy por\b|\bdame (?:un|dos|tantito|chance)\b/, ["Va, aquí te espero. No se mueve nada.", "Sin prisa, la partida no se va a ningún lado."], true],
  [/^(?:ya )?(?:callate|calla|callado|silencio|shh+|guarda silencio|no hables|deja de hablar|ya no digas nada)(?: ya| la boca| un rato| tantito)*$/, ["Va, me callo. Aquí sigo cuando me necesites.", "Callado, pues. Si quieres algo, pregúntame."], true],
  [/\bmusica\b|\bcancion\b|\bcanta(?:me)?\b/, ["Música no tengo, pero ponle tú y seguimos.", "No sé cantar, y mejor para todos. Pon tú la música."], true],
  [/\bchiste|reir|algo chistoso|gracios/, ["¿Qué le dijo una ficha a otra? «No te me amontones.»", "¿Por qué el rey no juega póker? Porque ya está harto de que lo tapen.", "¿Cuál es el colmo de un repartidor? Que su novia le pida que ya no la baraje."]],
  [/\b(?:opinas|piensas|parece) (?:de|del|el|la|los|las|que)\b/, ["De eso no opino, que luego me regañan. Lo mío es la mesa.", "Ahí me agarras en curva: yo solo sé de esta partida."]],
  [/\bgracias|agradec|salvaste|crack|chido|genial|genio|lo maximo|lo mejor|buen consejo|luciste/, ["De nada, para eso estoy.", "Con gusto. Aquí sigo.", "Gracias a ti. Seguimos."], true],
  [/\badios|bye|hasta manana|nos vemos|ya me voy|a dormir|descans|hasta luego/, ["Que descanses. La partida se queda guardada.", "Nos vemos. Cierra la ventana cuando quieras; todo queda guardado."]],
  [/\bnervios|miedo|asustad|ansios|respira/, ["Respira: es un juego entre amigos. Vamos una mano a la vez.", "Tranquilo, no hay prisa. Tómate tu tiempo y vamos paso a paso."]],
  [/\banim|porras|suerte|triste|enojad|malas|no me salen|puras|mala noche|cansad|aburrid|ni modo|chale/, ["Ánimo, las rachas pasan. Aquí estoy contigo.", "Así es esto: hay ratos malos. Tú tranquilo y a la que sigue."]],
  [/\btont[oa]|no sirves|odio|gordo|\bde lo peor|callate|mens[oa]|inutil|estupid|idiota|pendej|bab?os[oa]|basura|chafa|culer|chinga/, ["Ni modo, no le caigo bien a todos. Aquí sigo si me necesitas.", "Se vale enojarse. Cuando quieras, seguimos."], true],
  [/\bjaj|jeje|risa|no manches|orale|no mames/, ["Jajaja, así es esto.", "Jaja, qué cosas."]],
  [/\bnavidad|ano nuevo|fiestas|felicidades|cumple/, ["¡Felicidades para ti también!", "¡Igualmente, y que la pasen muy bien!"]],
  [/\bcomo estas|como andas|que tal|que onda|que hubo|quiubo|hola|hey|buen[oa]s|que pex|que rollo|que haces/, ["¡Hola! Aquí listo. ¿Qué quieres saber?", "¡Qué onda! Pregúntame lo que quieras de la partida.", "Hola, aquí ando. ¿En qué te ayudo?"]],
  [/^(?:ok|va|sale|listo|si|no|bueno|esta bien|perfecto|excelente|entendido|ya entendi)$/, ["Va.", "Listo, aquí sigo.", "Sale."]],
];
/** De esto la IA inventaría: chistes sin final, datos y opiniones. Se contesta siempre con lo escrito aquí. */
const INVENTARIA = /\bchiste|porras|deseame|hazme reir|\b(?:opinas|piensas|parece) (?:de|del|el|la|los|las|que)\b|^(?:y |oye |sabes )?(?:cual|cuant[oa]s?|quien|donde|cuando|a que hora|que (?:hora|dia|fecha|clima|tiempo|peli\w*|significa|es))\b|\b(?:capital de|presidente|tarea)\b/;
export const sinIA = (limpio) => INVENTARIA.test(limpio) || Boolean(CHARLA.find(([forma]) => forma.test(limpio))?.[2]);
const DE_TODO = ["De eso no sé mucho; lo mío es la partida. Pregúntame por qué te aconsejo algo, o cómo vas.", "Ahí no te puedo ayudar. De la mano y de la gente de la mesa, lo que quieras.", "Mmm, de eso no sé. ¿Quieres que veamos la mano?"];
export const fraseHecha = (limpio) => CHARLA.find(([forma]) => forma.test(limpio))?.[1] ?? DE_TODO;

export const SALUDO = ["Pregúntame lo que quieras: por qué te digo algo, qué haría con otras cartas, cómo juega alguien o cómo vas.", "Aquí ando. ¿Qué quieres saber de la partida?"];
export const NO_ENTIENDO = ["No te entendí bien. ¿Es algo de esto?", "¿Qué querías saber?", "Creo que es una de estas:"];

/** Todo lo que puede salir de aquí, para revisarlo en las pruebas. */
export const TODO_LO_FIJO = [...Object.values(FIJOS).flat(), ...CHARLA.flatMap(([, f]) => f), ...DE_TODO, ...SALUDO, ...NO_ENTIENDO];
