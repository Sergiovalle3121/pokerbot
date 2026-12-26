# Encargo: ¿la gente inventada se parece a la de verdad?

25 de diciembre de 2026. Para quien escribe el programa y para la sesión de la nube que lo corre.
También lo lee el dueño.

**Está escrito sin saber cómo juega nadie en estos datos, y después no se mueve.** El programa aplica las
reglas y escribe él mismo la decisión. Lo que no se pueda hacer como dice aquí se hace de la manera más
simple que se le parezca, y se escribe antes de mirar ningún resultado. Otros ya publicaron cómo juega
esta gente: no se mira hasta tener nuestro informe.

El 26 de diciembre, con el programa hecho y **todavía sin ver una sola mano real**, se revisó dos veces y se
cambió lo que en el laboratorio fallaba:

- **Pregunta 1:** cuenta también si la gente se retira menos ante las demás apuestas, porque quien las paga
  todas hace perder a la apuesta pequeña. Y si la respuesta depende de diez jugadores, no hay respuesta.
- **Pregunta 2:** deciden cinco números y no siete. Los dos de los faroles se apuntan. Las partes iguales se
  miran primero.
- **Pregunta 3:** se miran cinco cosas y no una, y manda la peor.
- **Un «sí» por poco** ya no basta: pide también gente medida.

*Laboratorio*: lo medí el 25 y el 26 de diciembre con gente inventada, en un programa aparte. *Supuesto*: nadie
lo ha comprobado. Los márgenes son del 95 %. Las ganancias son ciegas grandes por cada 100 manos.

## 1. Qué se pregunta y qué cambia

El bot se mide con nueve personas que nos inventamos (`people.py`). De que se parezcan a la gente
dependen dos mejoras ya encargadas en `docs/encargo-reconocer-rivales.md`. Para mirarlo hay 21.6
millones de manos reales: mesas de dinero, por internet, julio de 2009 («A Dataset of Poker Hand
Histories», zenodo 13997158, CC BY 4.0). Cómo vienen escritas está en `training/real_hands/formato.md`.

| Pregunta | Si sale bien | Si sale mal |
|---|---|---|
| 1. ¿Contesta la gente a la apuesta mínima como hace falta? | la apuesta pequeña se queda, entera o solo donde gana | se quita, o espera a gente sacada de los datos |
| 2. ¿Hacen en la última ronda lo que hacen las cuatro personas que se copian? | se siguen copiando, con los mismos pesos o con otros | no va a la app hasta copiar a gente sacada de los datos |
| 3. ¿Se puede seguir midiendo al bot con las nueve? | sí | se sienta en el examen a gente sacada de los datos |
| 4. ¿Reconoce la lectura a la gente? | se queda como está | se cuentan filas nuevas y se repite el Paso 1 |

Esto no mueve los pasos ni los límites de aquel encargo. Lo que allí no pase, aquí no se salva. Lo que
allí pase, va a la app solo si aquí también pasa y el dueño quiere.

## 2. Cómo se compara

Comparar promedios sueltos engaña: quien llega al final con peores manos se retira más, conteste como
conteste. Por eso, **en cada decisión real se pregunta qué habría hecho ahí cada persona inventada**, con
el mismo bote, la misma mesa y la misma apuesta. Las cartas del jugador no se ven. La persona contesta con
todas las que podría tener, y pesan más aquellas con las que habría hecho lo mismo que él hasta entonces.

- **Casilla:** una clase de situación, como «última ronda, entre dos, ante una apuesta grande». Hay 40.
- **Distancia:** de cada 100 veces, cuántas más o menos se retira, paga o apuesta la gente que las personas.
  Es un promedio: dice cómo juega la gente toda junta, no que cada jugador juegue como ellas.
- **Tamaños:** la gente apuesta cualquier cantidad; las personas, casi siempre medio bote. La persona
  contesta al tamaño real. De lo que hace ella solo cuenta si se retira, paga o apuesta; en la última
  ronda, también si su apuesta es grande (0.9 botes o más).
- **Lo que una persona no haría nunca** cuenta como un despiste. Se le deja un 10 %, como ya hace el
  cálculo de la última ronda.
- **Cartas enseñadas:** a quien apuesta al final y le pagan se le ven, gane o pierda: ahí se sabe sin
  trampa cuánto farolea la gente. Quien paga y pierde no suele enseñar; esa mano cuenta como «alguna de
  las que perdían».
- **Decide el número, no su margen.** Si el límite cae dentro, el informe dice «por poco». Un «no» por poco
  sigue siendo un «no». Un «sí» por poco pide, además, gente medida (pregunta 3): con ella se verá.

**La vara de medir (laboratorio).** Puse en el sitio de la gente real a seis clases de gente inventada,
con las que ya se sabe cuánto gana cada mejora. De ahí salen los límites:

| En el sitio de la gente real | 1. Cada apuesta pequeña vale | 2. El peor de los cinco números | La última ronda nueva gana | 3. Distancia tras el flop | Solo ante una apuesta | Antes del flop | 4. Parecen gente |
|---|---:|---:|---:|---:|---:|---:|---:|
| las nueve, mezcladas | 0.85 ciegas | 9 | +6.0 | 1.1 | 1.0 | 0.6 | 89 % |
| gente al azar | 1.00 | 10 | +6.4 | 4.3 | 2.0 | 7.0 | 62 % |
| desconocidos típicos | 0.96 | 13 | +2.2 | 5.7 | 8.0 | 9.4 | 77 % |
| gente rara | 0.55 | 10 | +1.8 | 6.7 | 9.2 | 6.5 | 65 % |
| desconocidos flexibles | 0.63 | 14 | +1.1 | 6.8 | 6.3 | 3.3 | 71 % |
| gente muy cauta | 0.63 | 19 | +0.3 | 3.5 | 5.2 | 29.3 | 39 % |
| **Límite** | **0.24** | **17** | | **8** | **12** | **15** | **45 %** |

Después se probó con 23 clases, hechas con manos enteras: gente que paga casi todo, que se retira casi
siempre, que juega muy poco o muchísimo, mitad de una clase y mitad de otra. Así se vieron los fallos que se
corrigieron el 26. Con las reglas de ahora, las que juegan de otra manera que las nueve piden gente medida,
y las que castigan la apuesta pequeña la apagan, entera o donde pierde. Con 20,000 manos de las nueve no se
pide nada.

## 3. Qué manos cuentan

- **El grupo principal son las mesas más baratas** (ciega grande de 0.25 y 0.50 dólares, unos 8 millones
  de manos), con 3 a 6 jugadores, y las decisiones de quien empezó la mano con 15 a 150 ciegas. Las caras,
  con más profesionales, se cuentan aparte. iPoker queda fuera: no dice las fichas de nadie.
- **Nadie manda por jugar mucho:** cada jugador pesa como mucho 300 manos.
- **Las preguntas 1 y 2 se contestan con quien el bot habría tomado por gente** (P ≤ 0.30; P es la
  probabilidad de que sea fuerte), porque solo con ellos usa las dos mejoras. Si toma por gente a un
  profesional, también está ahí.
- **Mitad y mitad:** con la mitad de los jugadores se ajustan pesos; con la otra se comprueba.
- **Los márgenes se sacan por jugador:** mil manos del mismo no son mil pruebas.

## 4. Las cuatro preguntas

### 1. ¿Vale la pena la apuesta pequeña?

Se mira la primera apuesta de una ciega (1.05 como mucho) en el flop y en el turn: cuántas veces se retiran,
pagan y suben, en ocho casillas según la ronda, los rivales y el bote. Y si ante las demás apuestas del flop
y del turn esa misma gente se retira menos que las nueve. El laboratorio dice cuánto vale la apuesta con
esas respuestas (tabla del anexo D). A grandes rasgos, si se hace en las ocho casillas y ante las demás no
se retiran menos: con 5 subidas de cada 100 hacen falta 11 retiradas; con 15 subidas, 21; con 25, 32.

**Por qué cuentan las demás.** Si le pagan la pequeña, el bot sigue apostando, y quien paga todo le hace
perder. Lo medí con diez clases de gente. La que se retira la mitad ante todo parecía dar +2.2 y daba +1.2;
la que se retira un tercio, +1.3 y −0.2. Casi todo se pierde en la primera casilla, la que más se usa. Con
la cuenta nueva esa casilla se apaga, y las demás ganan +2.1 y +1.4.

| Resultado (vale lo primero que se cumpla) | Qué se hace |
|---|---|
| No se sabe cuánto se retiran ante las demás apuestas | **no se decide**: se busca por qué |
| Ante las demás se retiran 25 puntos menos que las nueve, 17 más, o aún más lejos | **espera a la gente medida**: con gente así no se ha probado |
| Las casillas sin respuestas podrían cambiar el resultado, o lo cambia quitar a los diez jugadores que más hacen esta apuesta | **no se decide**: se busca por qué |
| Las que valen no llegan a +1.0, o el total no pasa de 0 en la mayoría de los sitios con 400 respuestas | **se quita** |
| Alguna casilla pierde, contando su margen, o no tiene respuestas; las demás llegan a +1.0 | **se limita** a las que valen |
| Todo lo demás | **se queda** en las ocho |

- **Por qué +1.0.** Son 0.24 ciegas por apuesta, con las 4.2 que hace el bot cada 100 manos en el
  laboratorio. Con +1.0 aún se sale a mano si en una de cada cinco mesas la castigan siempre (−3.6, del otro
  encargo). La tabla no es exacta: su error, hasta 0.8, va en el margen. Entre +0.2 y +1.8 sale «por poco».
- **Manda lo que vale cada apuesta,** no cuántas hay. Si la gente da menos ocasiones que las nueve, el informe
  dice cuánto quedaría.
- **Se cuenta de dos maneras y vale la peor:** las respuestas tal cual; y las de las nueve personas en el
  laboratorio, más lo que la gente se separa de ellas en las mismas situaciones.
- **Avisos.** Quien trae la iniciativa puede contestar de otra manera, y contra el bot la trae una de cada
  cinco veces. Y muchos rivales del bot tienen menos de 75 ciegas. El informe repite la cuenta con lo uno y
  con lo otro, y avisa si cambia el resultado.
- La respuesta a los demás tamaños se apunta. No decide nada hoy.

Esperaba cerca de +1.5 (supuesto). Será menos si la gente paga de más también las demás apuestas.

### 2. ¿A quién copia la última ronda?

Hoy, a cuatro personas por igual: la normal, la loca, la que casi no se retira y el tramposo. Mandan
**cinco números** de la última ronda entre dos: cuántas veces se retira ante una apuesta chica, media y
grande; y cuántas apuesta si nadie lo ha hecho, trayendo la iniciativa y sin traerla. Vale lo primero que se
cumpla, con los jugadores de prueba:

| Resultado | Qué se hace |
|---|---|
| Con partes iguales, los cinco quedan a 17 o menos | **se queda como está** |
| Con otra mezcla de las cuatro, los cinco quedan a 17 o menos y la distancia de la última ronda baja 2 puntos o más | **se cambian los pesos** y se repite el Paso 2c con sus límites |
| Ninguna de las dos | **hace falta gente medida** (sección 7). Hasta tenerla, la última ronda nueva no va a la app |

- **Las partes iguales van primero** porque son lo que se ha medido. Otra mezcla casi siempre se acerca algo
  más, también por suerte: con manos de las nueve, de 2 a 5 puntos.
- **Las mezclas** son 84: de décima en décima, y nadie por debajo del 10 %. Se elige con los jugadores de
  ajuste y se juzga con los de prueba.
- **Si falta alguno de los cinco** y los otros cuadran, no se decide.
- **Los faroles se apuntan y no deciden.** Lo probé con las mismas finales y seis clases de gente: sin
  ningún farol, con el doble o con cinco veces más, lo que gana la última ronda nueva cambia 0.5 como mucho.
  Y solo se pueden contar los que alguien pagó. Espero la mitad de los grandes que dicen las cuatro
  (supuesto).

El 17 está entre los desconocidos flexibles (14), con los que el cálculo aún gana más de 1, y la gente
muy cauta (19), con la que casi no gana. Pasarlo no quiere decir que pierda, sino que no está probado.

### 3. ¿Con quién se mide al bot?

Se miran cinco cosas y manda la peor:

| Qué se mira | Pide gente medida | Y además es muy lejos |
|---|---:|---:|
| Distancia a las nueve, después del flop | más de 8 | más de 12 |
| La misma, solo ante una apuesta | más de 12 | más de 18 |
| La misma, antes del flop | más de 15 | |
| Cuánto cambia de un jugador a otro lo que se retira ante una apuesta | más de 15 | |
| Cuánto cambia de un jugador a otro las manos que juega | más de 18 | |

- **Todo dentro:** el examen se queda como está. Los desconocidos flexibles, que ya están en él, quedan casi
  igual de lejos.
- **Algo se pasa, o casi (el límite cae en su margen), o la piden las preguntas 1 o 2:** se hace la gente
  medida y se sienta en el examen junto a las nueve, con los límites de los desconocidos flexibles.
- **Muy lejos:** además, ninguna mejora contra la gente se da por buena sin pasar con la gente medida.

**Por qué cinco.** La distancia sola escondía cosas. Pasar cuando es gratis lo hace todo el mundo, y eso
tapa que la gente pague el doble: 8.7 en todo y 18.4 ante una apuesta. Y si la mitad se retira siempre y la
otra mitad nunca, el promedio sale perfecto. Entre las nueve, de una a otra cambia 9 o 10 en lo primero, y 8
en las manos que juega. Espero que alguna se pase (supuesto).

### 4. ¿Reconoce la lectura a la gente?

La memoria de cada jugador se borra cada 75 manos suyas, como si empezara otro torneo. Se cuenta cuántos
tienen P ≤ 0.30 tras 25 manos.

- **45 % o más:** la lectura vale. Es el límite del otro encargo.
- **De 25 a 45 %:** vale, pero se usará poco. Con gente muy cauta (39 %) la apuesta pequeña gana +0.6 y
  no +3.
- **Menos de 25 %:** los toma por copias del bot. Se cuentan filas nuevas de gente (anexo F) y se repite
  el Paso 1.

Se apunta también cuántos parecen fuertes (P ≥ 0.70), por precio de la mesa y manos vistas, y si ganan más
dinero que los otros. Espero cerca del 45 % (supuesto).

## 5. Antes de creer nada

Cuatro comprobaciones, y las hace el mismo programa. Si falla la primera o la segunda, se para antes de
mirar cómo juega la gente: el informe solo trae las comprobaciones, y hay que arreglar lo que falle
(`show.mjs` enseña la primera mano de cada cosa que no se entiende). Con `--anyway` sigue igual, y el
informe avisa arriba del todo.

1. **El programa acierta cuando se sabe la respuesta.** Lo primero que hace es mirar las manos que fabriqué
   (anexo G). La distancia a las nueve tiene que salir 1.1 si las juegan ellas, y 7.5 si las juegan
   desconocidos flexibles. Ni estas cifras ni las otras que se saben pueden separarse más de 0.2.
2. **Las manos se leen bien.** Se cumplen las pruebas de `formato.md` (apartado 9). En cada sitio se saltan
   2 de cada 100 como mucho, entre leerlas y volver a jugarlas; el sitio que no llegue queda fuera, y se
   leen otra vez los demás. Un archivo roto o sin manos se salta y se dice cuál es. Si hay alguno roto, en
   su carpeta puede haber menos manos, pero al menos el 90 % de las que tocan.
3. **Los jugadores se repiten.** Al menos 1,000 con 100 manos o más en el grupo principal. Si no, se leen
   otra vez como si cada archivo tuviera gente distinta, y se dice.
4. **Las cartas se ven.** Al 95 % de quienes apostaron en la última ronda y les pagaron se les ven. Los
   faroles se cuentan solo en los sitios donde se cumple.

| Para la pregunta | Hacen falta | El margen sale | Si no llegan |
|---|---|---|---|
| 1 | 400 respuestas en una casilla; mejor 1,000 | ±0.3 en el total, con 1,000 en cada una | anexo D; al final, esa casilla se apaga |
| 1, las demás apuestas | 1,000 decisiones | ±4 puntos | no se decide |
| 2 | 1,000 para cada número, entre los de prueba | ±4 puntos | se juntan todos los jugadores; si ni así, y lo demás cuadra, no se decide |
| 3 | 1,000 decisiones en una casilla; 300 jugadores con 20 apuestas contestadas, y con 30 manos | ±4 puntos | esa casilla no cuenta; si falta algo entero y lo demás cuadra, no se decide |
| 4 | 1,000 jugadores con 25 manos o más | ±3 puntos | no se decide |

En la tabla, cada respuesta cuenta como media prueba, porque muchas son del mismo jugador (supuesto); el
programa da los márgenes de verdad. Se leen todas las manos, y las personas contestan en dos millones: de
10 a 25 minutos con tres hilos (anexo G). Con 600,000 ya se puede decidir. No sé cuántas apuestas mínimas
habrá: con una cada 500 manos saldrían unas 8,000 respuestas (supuesto).

## 6. Lo que no se podrá saber

- **Cómo juegan los conocidos del dueño.** Esto es gente que jugaba con dinero, por internet, en 2009.
- **Los torneos:** pocas fichas, ciegas que suben y premios. Aquí casi todos tienen cerca de 100 ciegas.
- **Cuántas veces se hará la apuesta pequeña** en una mesa de verdad. Con gente muy cauta, la cuarta
  parte: gana y arriesga menos en la misma proporción.
- **Qué pasa después de que la paguen.** Solo se sabe cuánto se retira esa gente ante las demás apuestas. Ni
  qué hace alguien cuando el mismo rival la repite toda la noche. Eso solo lo dirán las partidas.
- **Si cada uno juega como alguna de las nueve.** Se mira el promedio y cuánto cambia de uno a otro.
- **Las manos que nadie enseñó.** De quien se retiró no se sabe qué tenía.

## 7. Qué se hace después

El informe acaba con la lista que toque, en este orden:

1. Mientras tanto no entra nada en la app.
2. Si hace falta gente medida, se hace y se comprueba que vale (anexo H).
3. Se repite el Paso 1 también contra ella, solo con las casillas encendidas.
4. Se repite el Paso 2c con los pesos nuevos, si los hay, y con ella como un grupo más, con los límites de
   los desconocidos flexibles.
5. Lo que no gane contra la gente medida se quita, aunque gane contra las nueve.

**Cómo va (26 de diciembre).** La gente medida se hizo y no pasó sus límites (`docs/encargo-gente-medida.md`, sección
13), así que los puntos 3, 4 y 5 no se pueden hacer con ella. Lo único sacado de estas manos que usa el bot es la
«gente real» de la última ronda, una sola tabla (`docs/ultima-ronda-calculada.md`). Sigue sin entrar nada en la app.

**La gente medida.** No se programa ahora. Si alguna pregunta la pide, se hacen de cuatro a seis personas
nuevas: las reglas de la normal, con unos 25 números sacados de los datos y el peso que le toque a cada una.
Se ajustan con la mitad de los jugadores de PokerStars y PartyPoker, y se prueban con la otra mitad, con
otros días y con dos sitios que no se usan para ajustar, Full Tilt y Absolute. Cómo, y cuándo valen, está en
el anexo H. El programa de hoy deja guardado lo que ese paso necesita.

---

## Anexo A. Manos, jugadores y pesos

| Pieza | Usa |
|---|---|
| `zip.mjs`, `phh.mjs`, `cards.mjs`, `replay.mjs`; `show.mjs`, que enseña manos | `formato.md` y el anexo A |
| `reading.mjs`, `players.mjs` (la primera vuelta) | `formato.md` (apartado 9) y A |
| `tally.mjs`, `bets.mjs` | A, B, D, F |
| `people.mjs`, `look.mjs`, `boards.mjs` | B, C, E |
| `situations.mjs`, `rivers.mjs` (la segunda vuelta) | B, D, E, G |
| `answers.mjs` (los límites), `figures.mjs`, `report.mjs` | las secciones 4 y 5, y D, E, F |
| `compare.mjs` (la orden que se corre) | todos |

- **Tres campos más** en cada mano, que no rompen el contrato: `dead` e `id`, los de `formato.md`, y
  `day`, el día del mes, para el anexo H.
- **Nivel** = 100 × `bigBlind`, en dólares: el de su carpeta. Bajo, hasta 50; medio, de 100 a 200; alto, más.
- **No cuentan,** y se apunta por sitio cuántas y por qué: las que `phh.mjs` salta o `replay.mjs` no puede
  volver a jugar; las que no dicen todas las fichas (`inf`); las que tienen antes; y las repetidas (mismo
  sitio y mismo `id`), menos la primera.
- **Grupo principal:** nivel bajo y de 3 a 6 jugadores con cartas. Si tiene menos de 600,000 manos, entra
  el nivel medio; si tampoco llega, todos, y se dice. Cada decisión cuenta si quien decide empezó la mano
  con 15 a 150 ciegas. Se guarda aparte, solo para comparar, la de quien empezó con 15 a 75.
- **Jugador** = `sitio + '|' + nombre`. **Grupo** = FNV-1a de 32 bits de ese texto (UTF-8; base
  2166136261, primo 16777619), módulo 200. Grupo par, de ajuste; impar, de prueba.
- **Peso** `w = min(1, 300 / h)`, con `h` las manos de ese jugador en el grupo principal; en las mesas de
  otro nivel, las que tiene en las de ese nivel. Por eso son dos vueltas: la primera lee todo, hace las
  comprobaciones y cuenta quién juega; la segunda hace las cuentas. Todas las sumas llevan `w`; los mínimos
  de respuestas cuentan sin él, y donde se cuentan jugadores, cada uno cuenta una vez.
- **Tanda** = 40 archivos seguidos de la misma carpeta, por su número y de los que hay, porque faltan
  algunos. Un hilo hace la tanda entera: así sale lo mismo con un hilo que con cuatro.
- **Memoria:** las once cuentas de `memory.rs`, solo con manos de 3 a 6 jugadores, de cero en cada tanda y
  cada 75 manos del jugador. «Fue con todo» es `allIn` al apostar o subir; restar ciegas con decimales
  falla a veces. Antes de cada mano, los ocho números en bytes, `round(255 × número)`, y P con `leer`
  (anexo A del otro encargo). **Parece gente:** P ≤ 0.301. **Parece fuerte:** P ≥ 0.70.
- **Margen** de una parte `p = ΣY / ΣN`, con `Y` y `N` sumadas por grupo y `B` grupos con `N > 0`:
  `1.96 · raíz( B/(B−1) · Σ (Y_g − p·N_g)² ) / ΣN`. Para la diferencia con una persona, `Y` suma
  `w · (lo hecho − lo previsto)`. Si se mira un sitio solo, las mismas cuentas con sus jugadores.

## Anexo B. Las 40 casillas

`x` = lo que falta por pagar entre lo que había en el bote sin contarlo: `pagar / (bote − pagar)`. Lo
que falta, hasta donde le lleguen las fichas. El bote, el que ese jugador puede ganar: de cada uno, lo
que lleva puesto en la mano, hasta lo que llevará él si paga. Para una primera apuesta, `x` es la
apuesta entre el bote de antes. «Lleva»: hizo la última apuesta o subida de la ronda anterior más
cercana que tuvo alguna. «Uno»: queda un solo rival sin retirarse, aunque esté con todo; «varios», si
quedan más.

| Casillas | Cuántas |
|---|---:|
| antes del flop: nadie ha subido y hay que pagar; nadie ha subido y es gratis; una subida; dos o más | 4 |
| gratis: flop, turn, river × lleva o no × uno o varios | 12 |
| ante la primera apuesta: flop, turn, river × chica (`x ≤ 0.36`), media, grande (`x ≥ 0.9`) × uno o varios | 18 |
| ante una subida (dos o más en la ronda): flop, turn, river × uno o varios | 6 |

En cada una, de lo real y de cada persona: retirarse, pasar o pagar, y apostar o subir (ir con todo es
subir). Se guardan por sitio, grupo de jugador, y si quien decide parece gente. Lo real, además, por
nivel. Lo que hace antes del flop quien pagó una ciega atrasada no cuenta: no eligió estar ahí.

**Distancia de una casilla:** la mayor de las tres diferencias, en puntos. **Distancia de varias:** la media,
pesando cada una por sus decisiones.

**Tamaños,** aparte y solo de lo real: respuestas a la primera apuesta de flop, turn y river con `x` hasta
0.15, 0.25, 0.36, 0.62, 0.9, 1.3 y más; las de hasta 0.36, también en las ocho casillas del anexo D (en
`cifras.json`); y cuántas veces usa la gente cada tamaño al apostar primero.

## Anexo C. Una persona en la misma situación

- **Quiénes:** las nueve de `people.py`, con la `loca` (la segunda mitad de `changes`, desde la primera
  mano) en lugar de `cambia`, y `casi no se retira` (`_bets_before_the_flop`, `_bets_first` y
  `_answers_bets(rules, 1/3)`). Son diez, con los números de hoy (`master` 73901f3), todos juntos al
  principio de `people.mjs`. El plan congelado usa otros, sin publicar: si llegan antes de correr esto, la
  comprobación 1 se hace con los de hoy y lo demás con los nuevos, que serán los del examen. O sea: se corre
  una vez como está, se cambian los números y se corre otra vez con `--anyway`, en otra carpeta. Se anota.
  (Se hizo el 26 de diciembre, así: la comprobación 1 usa siempre los de 73901f3, y `--people` dice cuáles
  contestan en lo demás; si no se dice, los de hoy. Lo publicado es con los de hoy.)
- **Qué ve:** lo de `Look`, calculado de la mano real como en la app y con sus mismos bytes (`strength`,
  `pot_odds`, `call_share_of_stack`, `chip_share`). Importa: con cuatro jugadores a 100 ciegas, la cuarta
  parte de las fichas es 64 de 255, y «líder que aprieta» se cree el que más tiene. Solo la `x` de las
  casillas va sin redondear. La ciega muerta suma al bote y no cuenta para igualar. `size()` usa las acciones
  legales del bot: aquí solo dice si se puede subir y, en la primera apuesta de la última ronda, si el
  tamaño que elegiría es de 0.9 botes o más (ir con todo cuenta por lo que mida de verdad).
- **Ahorro obligado:** en el flop y en el turn, `beats` se calcula una vez para cada mesa distinta (1,755 y
  16,432) y se guarda: 48 MB, los mismos para todos los hilos. Y las reglas solo miran unos cuantos cortes de
  fuerza: todas las parejas que caen entre los mismos cortes se contestan de una vez.
- **Al empezar la mano,** cada persona `k` tiene peso 1 en las 1,326 parejas, `w_k(h) = 1`, y `v_k = 1`.
- **Lo previsto:** con `p_k(j | h)` lo que hace con la pareja `h`, y `j` una de las tres cosas,
  `q_k(j) = Σ w_k(h) · p_k(j | h) / Σ w_k(h)`, sin las parejas que chocan con la mesa.
- **Después de cada decisión real `j`:** `s_k(h) = 0.9 · p_k(j | h) + 0.1 / G`, con `G` las cosas legales
  (2 o 3). Si es la primera apuesta de la última ronda, además por `0.9 · t + 0.05`, con `t` la parte de
  sus apuestas con esa pareja que son de ese lado de 0.9 botes (sin apuestas, `t = 0.5`). Entonces
  `v_k ×= Σ w_k·s_k / Σ w_k` y `w_k(h) ×= s_k(h)`.
- **Las nueve juntas:** la media de sus `q_k` pesada con `v_k`. **Las cuatro juntas,** igual, pero sus
  `v_k` vuelven a 1 (o a los pesos que se prueban) al empezar la última ronda, como hace el cálculo.
- **Nunca:** se cuenta cada decisión real con `q_k(j) < 0.02`.
- **A cuál se parece cada jugador:** la suma de `ln` de lo que multiplica a `v_k`, por jugador. Se
  imprime cuántos se parecen más a cada una, de los que tienen 75 manos miradas o más; no decide nada. En el
  laboratorio, con 75 manos se acierta quién es en 87 de cada 100.

## Anexo D. Pregunta 1

**Una respuesta** es la primera decisión de cada rival ante la primera apuesta de la ronda, hasta 1.05
ciegas, mientras nadie haya subido. Cuenta la del que parece gente y se retira ante apuestas el 35 % o
más (byte 5 de `rival_read` ≥ 90), las dos condiciones de la apuesta. El bote es el de antes de apostar,
en ciegas; los rivales, los que le quedan al que apuesta. Estas manos se miran todas, sin muestra.

`valor = nivel + a · retiradas − b · subidas − c · menos`, en ciegas por apuesta, con retiradas y subidas de
cada 100 respuestas. `total = Σ veces · valor` de las casillas encendidas: las de valor mayor que 0.

**Menos:** cuántos puntos menos que las nueve se retira esa misma gente (las dos condiciones) ante todas las
otras apuestas y subidas del flop y del turn: `100 · Σw·(lo que harían las nueve − se retiró) / Σw`, con las
manos de la muestra. Si se retira más, 0: ahí la apuesta no gana más. En cada sitio, el suyo si tiene 1,000
decisiones.

| Casilla | Veces cada 100 manos | Nivel | a | b | c | Las nueve: retiradas / subidas | Contra el bot, llevan la iniciativa |
|---|---:|---:|---:|---:|---:|---:|---:|
| flop, un rival, bote de menos de 3 | 1.99 | −0.11 | 0.012 | 0.017 | 0.039 | 46 / 3 | 0 % |
| flop, un rival, de 3 a 10 | 1.21 | 0.22 | 0.030 | 0.029 | 0 | 44 / 6 | 63 % |
| flop, un rival, 10 o más | 0.14 | 0.66 | 0.064 | 0.057 | 0.007 | 38 / 8 | 19 % |
| turn, un rival, menos de 5 | 0.15 | 0.00 | 0.019 | 0.023 | 0.014 | 25 / 13 | 2 % |
| turn, un rival, de 5 a 10 | 0.27 | 0.04 | 0.031 | 0.026 | 0.024 | 28 / 10 | 7 % |
| turn, un rival, 10 o más | 0.27 | 0.63 | 0.086 | 0.056 | 0.030 | 28 / 11 | 8 % |
| flop, dos rivales, 10 o más | 0.09 | 0.83 | 0.057 | 0.088 | 0.023 | 42 / 5 | 77 % |
| turn, dos rivales, 10 o más | 0.05 | 0.60 | 0.037 | 0.084 | 0 | 23 / 10 | 12 % |

- **De dónde sale** (laboratorio): nivel, a y b, de 4.5 millones de manos contra cinco clases de gente, cada
  una con once maneras de contestar a esa apuesta. Vale con hasta 25 subidas de cada 100; con más, exagera
  la pérdida. La c, de 19 millones de manos más contra diez clases de gente que paga más o menos que las
  nueve ante todas las apuestas, o solo ante las demás. En ellas el total falla 0.5 de media y 0.9 como
  mucho, y de las que la tabla aprueba ninguna ganaba menos de +1.0. Con quien se retira más se queda corta:
  ganaba hasta 0.7 más. Con la misma gente, el programa ve cuatro quintas partes de lo que «menos» mide en
  el laboratorio; la c ya lo cuenta.
- **La segunda manera:** `retiradas = las de las nueve en la tabla + (las reales − las que las nueve
  juntas harían en esas mismas situaciones)`, y lo mismo con las subidas. Se queda el total peor.
- **Si una casilla no llega a 400 respuestas,** por este orden: las de todos los jugadores del grupo
  principal; después, las de los que cumplen las dos condiciones ante apuestas de hasta un cuarto del
  bote. Si no, apagada.
- **Por sitio:** el total con las mismas casillas encendidas y las respuestas de ese sitio, contadas de la
  manera que decide; la casilla que ahí no llegue a 50 usa las de todos los sitios. Cuentan los sitios con
  400 respuestas o más de quien cumple las dos condiciones.
- **Quién la hace:** las respuestas se guardan una a una con quién apostó. Se quitan las de los diez que más
  tienen y se vuelve a contar; la casilla que se quede con menos de 50 usa las de todos.
- **La iniciativa:** en cada casilla, las respuestas de quien la lleva se pesan para que sean tantas como
  contra el bot (última columna), con las casillas y la manera que deciden. **Las fichas:** solo las de
  quien empezó con 15 a 75 ciegas.
- **Las ocasiones:** cuántas veces de cada 100 manos podría hacerla alguien: nadie ha apostado en esa ronda,
  la situación es de una de las ocho casillas y todos los que siguen cumplen las dos condiciones. Con las
  nueve, en las manos del generador, son 1.53, 4.27, 1.09, 1.00, 1.91, 3.30, 1.60 y 1.22 en las ocho. Si son
  menos que las de las nueve, lo que daría aquí es el total por `ocasiones de la gente / ocasiones de las nueve`:
  con siete clases del laboratorio, de 0.7 a 1.4 veces lo ganado. No decide.
- **Prueba:** si ante las demás son como las nueve, con 25 retiradas y 10 subidas en todas, +2.04; con 15 y
  15, +0.75 y tres apagadas (+0.36 con las ocho); con 0 y 0, +0.64 y dos apagadas; con las de las nueve,
  +3.94. Con las de las nueve y 20 menos ante las demás, +2.78 y dos apagadas (+1.99 con las ocho).

## Anexo E. Pregunta 2

- **Qué finales:** quedan dos justo al empezar la última ronda y alguno puede apostar. Una fila por
  jugador que decide algo en ella y parece gente.
- **Los números,** con `uno`. Los cinco que deciden: retirarse ante la primera apuesta chica, media y
  grande; apostar cuando es gratis, llevando y sin llevar. Los dos que se apuntan: **faroles** entre las
  primeras apuestas de menos de 0.9 botes y entre las de 0.9 o más. Farol: apostó, le pagaron sin subir, se
  ven sus cartas y ganan a menos de la mitad de las demás (`look.beats < 0.50`). Lo previsto: la parte de
  `w_k(h)` con menos de la mitad, después de la apuesta, y las cuatro juntas pesadas con su `v_k`.
- **Las cartas solo cuentan si hubo final:** dos o más sin retirarse y las cinco cartas en la mesa. Quien
  enseña porque quiere, cuando los demás ya se fueron, no cuenta: elige qué enseñar.
- **Fuerza de lo enseñado,** en la tabla: gana a menos de 0.50, de 0.50 a 0.75, de 0.75 a 0.90 y 0.90 o
  más, para las apuestas y para quien paga (esto último, solo en sitios donde se ven el 95 % de las cartas
  de quien pierde).
- **Distancia en la última ronda:** la de los cinco primeros números, pesada por sus decisiones.
- **Lo que se guarda de cada fila `i`,** para poder repetirlo todo con otros pesos: el sitio, el grupo y
  `w`. En cada decisión: la casilla, lo hecho, el lado de 0.9 y, de cada una de las diez, `q_k` y lo que
  multiplicó a `v_k`. Si apostó y le pagaron, o pagó, y se ven sus cartas: su tramo de fuerza y la parte de
  `w_k` en cada uno de los cuatro. Y `c_ik`, el `ln` de las cartas. La suma de los `ln` de la ronda, `l_ik`,
  sale de lo anterior.
- **`c_ik`:** si hubo final y se ven las suyas, `ln( 1081 · w_k(h) / Σ w_k )`. Si no las enseñó y se ven
  las del ganador, `ln` de la parte de `w_k` que perdía contra él, entre la parte de todas las parejas que
  perdía. En lo demás, 0.
- **Las mezclas:** las 84 maneras de repartir diez décimas entre las cuatro, con una al menos cada una. Con
  las filas de ajuste se elige: primero, las que dejan los cinco a 17 o menos; de ellas, la de menor
  distancia. En las de prueba, `v_k` empieza la última ronda en esos pesos. Si después el Paso 2c no pasa
  con ellos, vale la fila siguiente de la tabla.
- Se imprime lo mismo para las nueve; para la que sola queda más cerca; y para las diez con los pesos que hacen
  más probable lo que se vio, con las cartas (200 vueltas de
  `π_k ← media de π_k·e^(l_ik + c_ik) / Σ_j π_j·e^(l_ij + c_ij)`, cada fila con su `w`). No decide.
- Si el plan que se queda es el congelado, valen las mismas reglas con las nueve en lugar de las cuatro. (El
  programa decide con las cuatro, y al lado da las cifras de las nueve.)

## Anexo F. Preguntas 3 y 4

- **3.** Las nueve juntas contra lo real, en las casillas con 1,000 decisiones o más, con todos los
  jugadores del grupo principal: las 36 de después del flop; de ellas, las 24 en que hay que contestar a una
  apuesta; y las cuatro de antes del flop.
- **Cuánto cambia de un jugador a otro.** Ante una apuesta después del flop, entre los que han contestado a
  20 o más; y en las manos que juega, entre los que tienen 30 o más. Con `y` veces de `n` y `p = Σy / Σn`:
  `raíz( media de (y/n − p)² − media de q(1−q)/n )`, con `q = (y+1)/(n+2)`. Lo segundo es lo que pondría el
  azar.
- Se imprimen también la de cada sitio, la de los que parecen gente, y en cuántas casillas lo real se sale
  de lo que hace cualquiera de las nueve.
- **4.** P de cada jugador en el momento en que su memoria tiene 10, 25, 50 y 75 manos. Manda la de 25, en
  el grupo principal, y **cada jugador cuenta una vez:** la primera que llega a 25. Se imprimen también los
  cuatro momentos por nivel, por sitio y para los que tienen 1,000 manos o más; ahí cuenta cada vez que
  llega.
- **Los ocho números, sumados:** la fila de nueve de la gente real (como las de `GENTE`), por nivel; y
  cuántas veces por mano contesta a una subida, decide tras el flop y contesta a una apuesta, que `leer`
  supone 0.37, 0.95 y 0.35.
- **Dinero:** a los de 1,000 manos o más se les pone P con sus primeras 75, y se compara lo que ganan
  después los que parecen fuertes y los que parecen gente. Se calcula de la mano, sin la comisión y sin
  las manos en que no se sabe quién ganó. Solo se apunta.
- **Filas nuevas,** si hacen falta: con los de ajuste, cuatro grupos (entra en menos del 25 % de las manos
  o en más; de lo que entra, sube menos de la mitad o más), y una fila de cada uno que tenga el 10 % de
  los jugadores. Valen si entre los de prueba llega al 45 % y, en el Paso 1, las copias y los rivales
  guardados siguen en el 40 % como mucho.

## Anexo G. Qué se guarda, cuánto tarda y con qué se prueba

Se corre con `node compare.mjs --zip ARCHIVO --out CARPETA`. En la carpeta deja:

- `informe.txt`, en español: las cuatro decisiones, las cuatro comprobaciones y las tablas. `cifras.json`:
  todo eso y lo demás, con su margen. No dicen nada de ningún jugador suelto. Lo que sigue se queda en la
  máquina de la nube:
- `casillas.json`: las sumas del anexo B y las respuestas del D, por sitio y grupo de jugador.
- `rios.bin`: las filas del anexo E. `chicas.bin`: las respuestas a la apuesta mínima, una a una (anexo D).
- `jugadores.jsonl`: de cada jugador en cada nivel, un número en lugar del nombre, su grupo, sitio, manos,
  las once cuentas de `memory.rs`, P la primera vez que llega a 25 y a 75 manos, lo ganado y lo que se
  parece a cada una de las diez.
- `muestra.jsonl.gz`: las manos del grupo principal en que juega alguien de los grupos 0 a 3, enteras, con
  un número en lugar de cada nombre, su sitio, su nivel y su día. Es lo que necesita la gente medida.
- `a-medias.bin`, solo mientras corre: por dónde va. Si se corta, la misma orden sigue desde ahí. Si
  cambian el zip, las opciones o el programa, empieza de nuevo.

**Muestra.** Lo real se cuenta con todas las manos. Las diez personas contestan en dos millones del grupo
principal como mucho, más todas las de la pregunta 1, que solo cuentan para ella. Entra la mano con
`FNV-1a(archivo + '#' + número) % 1000 < k`, con
`k = min(1000, techo(1000 · 2,000,000 / manos del grupo))`: unas 250 de cada mil. Con `--sample 0.02`
entran 20 de cada mil.

**Cuánto tarda.** Medido en la laptop del dueño, un hilo y manos fabricadas: la primera vuelta lee 64,000
manos por segundo; en la segunda, contar una mano cuesta 0.026 milésimas de segundo, y que contesten las
diez, 0.27. Con 21.6 millones de manos y tres hilos salen de 10 a 25 minutos, menos de 2 GB de memoria y
cerca de 1 GB de disco (cuenta mía: en la nube no se ha medido). El tiempo depende de cuántas apuestas
pequeñas haya.

**Manos fabricadas,** que van con el programa. `known/mix-20000.zip` la juegan las nueve, y
`known/flex-20000.zip`, desconocidos flexibles, en carpetas y con nombres como los del de verdad. Son mesas
de 3 a 6. De cada diez apuestas en flop y turn, tres se cambiaron por la mínima, para que haya respuestas.
`known/answers.json` es lo que tiene que salir, con todas las manos, todos los jugadores y sin mínimos de
respuestas: la distancia a las nueve, a las cuatro, con los que parecen gente y antes del flop; lo que falla
la última ronda con las cuatro; la apuesta pequeña de las dos maneras, con las dos condiciones y con todos;
y cuántos parecen gente. Lo calculó otro programa con estas mismas reglas.

En `test/` hay además un generador (`fake.mjs`): hace manos de gente inventada y dice lo que hay que
encontrar en ellas. Con `--made-up` se prueba con ellas todo el programa, sin mínimos y sin parar en las
comprobaciones. Lo que sale así no vale para el bot, y el informe lo dice.

## Anexo H. Cómo se hace la gente medida

1. **Los 25 números de cada una,** sobre las reglas de la normal. Antes del flop: qué parte de las manos
   juega, con cuáles sube, paga una subida, resube y sigue ante dos (5). Gratis: cuánto apuesta con mano
   buena y con mala, llevando y sin llevar, antes de la última ronda y en ella (8). Ante una apuesta:
   cuánto se retira con algo y sin nada en cada ronda (6), cuánto cambia si es chica o grande (2), cuánto
   sube con lo mejor y con lo demás (2). Qué parte de sus apuestas son grandes, con lo mejor y con lo
   demás (2). Con menos de 20 ciegas usa las reglas cortas de la normal, que estos datos no enseñan.
2. **Empieza** con cuatro, cada una con los jugadores de ajuste que más se parecen a una de las diez.
3. **Se repite de 10 a 20 veces:** a cada jugador se le da la probabilidad de ser cada una, con todas sus
   manos y las cartas que enseñó; y a cada una se le mueven los números hacia lo que hacen sus jugadores.
   El peso de cada una es la media de esas probabilidades.
4. **Otra persona más,** hasta seis, solo si mejora en 0.005 por decisión la media del `ln` de lo previsto
   entre los jugadores de prueba.
5. **Se ajusta** con los jugadores de ajuste de PokerStars y PartyPoker, días 1 a 15.
6. **Se comprueba** tres veces: con sus jugadores de prueba; con los días 16 en adelante; y con Full Tilt y
   Absolute, que no se usan para ajustar. En cada una: distancia después del flop de 4 o menos y como mucho
   la mitad que la de las nueve; ante una apuesta, 6 o menos; lo que cambia de un jugador a otro, a 4 puntos
   o menos de lo real; los siete números, a 6 o menos; las respuestas a la apuesta mínima, a 5 o menos en
   las dos primeras casillas del anexo D; y la parte con P ≤ 0.30, a 10 o menos. Si falla con los jugadores
   de prueba o con los otros días, no se usa. Si solo falla en los otros sitios, se dice y se hace otra
   mezcla con ellos.
7. **Si vale,** va en `people.py` en un diccionario aparte y entra en los Pasos 1 y 2c del otro encargo
   como un grupo más. En el cálculo de la última ronda sustituye a las cuatro solo si gana +1 más que
   ellas, con el margen por encima de 0, en la media de las nueve personas, los desconocidos y ella misma.

Con lo guardado son de una a tres horas de la máquina de la nube (supuesto).
