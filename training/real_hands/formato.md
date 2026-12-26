# Cómo están escritas las manos de HandHQ

Para quien programe el lector (`phh.mjs`) sin haber visto los datos. Escrito el 25-dic-2026.

Cómo leer las marcas:

- **[L3]**: lo he leído; el número es el enlace, al final.
- **[C]**: además lo he comprobado con cuentas sobre manos leídas.
- **[S]**: lo supongo. No lo des por hecho: está también en la lista del apartado 13.

No he bajado ningún archivo ni he guardado ninguna mano. He mirado en la web diecisiete páginas públicas que enseñan unas 770 manos de los seis sitios, solo para ver la forma y hacer cuentas de dinero.

## 1. Lo imprescindible

1. Es texto. Cada mano empieza con `[N]`, sigue con una línea por campo y termina en una línea vacía.
2. El dinero va en dólares. Para pasarlo a ciegas grandes se divide entre `min_bet`, salvo que nadie
   haya puesto la ciega grande entera (apartado 9).
3. `p1` es el primero después del botón (ciega pequeña), `p2` la ciega grande y **el último es el botón**.
4. **Entre dos cambia**: `p1` es la grande y `p2` el botón con la pequeña. La lista de ciegas y la de antes se leen al revés.
5. **`cbr X` es el total de esa persona en esa calle**, no lo que añade.
6. `cc` es pasar si no debe nada; si debe, es pagar **hasta donde le lleguen las fichas**.
7. «Todo dentro» no se dice nunca. Se deduce de las fichas.
8. Una ciega en negativo es una ciega atrasada. Si vale una grande, cuenta; si vale menos, se lee como dinero muerto. **En Absolute y Full Tilt no se escriben: se pierden.**
9. `sm` puede salir varias veces, antes de la última carta y después del final. No es el final de la mano.
10. **iPoker (el 28 % de las manos) no trae las fichas y trae pases inventados.** Va aparte.
11. No uses `winnings` para saber quién ganó: en muchas manos está a cero aunque alguien ganara. Sirve para comprobar que leemos bien (apartado 9).

## 2. Qué archivo es

- Versión 2: `poker-hand-histories.zip`, 1.9 GB, MD5 `0918a30f97bda0129897b7e0f1ec895a`, licencia CC BY 4.0 **[L1]**. Descomprimido ocupa unos 16.3 GB **[L2]**: unos 750 bytes por mano.
- Trae también manos de otras fuentes (Pluribus, WSOP y unas pocas sueltas), casi todas en archivos `.phh` de una sola mano **[L1]**. **No las queremos.**
- La parte de HandHQ son 21,606,087 manos en 21,782 archivos `.phhs` **[L3]**.
- Al menos una copia del zip lleva archivos basura `.DS_Store` **[L2]**.
- Los archivos los escribió PokerKit, leyendo los registros originales de cada sitio **[L4]**. Lo que no reconoce, se pierde. Y si falta un paso, lo pone él: pasar, pagar o `sm ????` **[L31]**. Por eso importan los apartados 6, 8 y 9.

## 3. Carpetas, sitios y niveles

Ruta de un archivo **[L5]**:

```
data/handhq/PS-2009-07-01_2009-07-23_25NLH_OBFU/0.25/ps NLH handhq_1-OBFUSCATED.phhs
            sitio  fechas            nivel  tapado  ciega     nombre CON ESPACIOS
                                                    grande
```

- Hay 27 carpetas. `25NLH` es el nivel: la entrada de 100 ciegas grandes. La subcarpeta es la ciega grande en dólares: 25→`0.25`, 50→`0.5`, 100→`1`, 200→`2`, 400→`4`, 600→`6`, 1000→`10` **[L5]**.
- Cada archivo tiene hasta 1000 manos (casi siempre entre 900 y 1000; el último de cada carpeta, menos) y pesa de 40 KB a 1.1 MB **[L5]**.
- **La numeración de los archivos tiene huecos**: en FTP-50 no existe el 500 y sí el 1100 **[L5]**. Recorre lo que haya; no cuentes hasta N.
- Quédate solo con las entradas que acaben en `.phhs` y cuya carpeta encaje con `(ABS|FTP|IPN|ONG|PS|PTY)-2009-07-01_2009-07-23_<nivel>NLH_OBFU`. El trozo `data/` del principio puede ser otro dentro del zip **[S]**.
- Las fechas de la carpeta no son exactas: iPoker y PartyPoker llegan al 26 de julio y Ongame al 24 **[L3]**.
- **Faltan manos.** Las que PokerKit no supo leer no están **[L20]**. Si cada archivo original traía mil **[S]**, en iPoker faltan unas 2 de cada 100 y en los demás menos de 1 (en Full Tilt no se puede calcular). No se sabe cuáles.

Manos por carpeta (contadas por otras personas sobre estos mismos archivos **[L6]**; las sumas por sitio cuadran con **[L3]**) y jugadores por mano **[L7]**:

| Sitio | 25 | 50 | 100 | 200 | 400 | 600 | 1000 | Total | Jugadores por mano |
|---|--:|--:|--:|--:|--:|--:|--:|--:|--:|
| ABS (Absolute Poker) | | 389,834 | 323,464 | 309,176 | 142,072 | 39,282 | 66,830 | 1,270,658 | 5.3 |
| FTP (Full Tilt Poker) | | 520,255 | | | | 399,053 | 380,195 | 1,299,503 | 5.3 |
| IPN (iPoker Network) | | | 2,032,655 | 1,785,828 | 1,129,964 | 380,880 | 667,418 | 5,996,745 | 5.1 |
| ONG (Ongame Network) | | | | | 984,256 | 340,289 | 323,220 | 1,647,765 | 4.6 |
| PS (PokerStars) | 4,364,476 | 1,230,390 | | 1,197,459 | 851,459 | 333,367 | 321,567 | 8,298,718 | 5.8 |
| PTY (PartyPoker) | 1,603,516 | | | | 747,890 | 300,565 | 440,727 | 3,092,698 | 5.4 |
| **Total** | | | | | | | | **21,606,087** | 5.4 |

- La página de Zenodo tiene **cambiados los totales de PokerStars y PartyPoker**. El autor lo reconoce: vale esta tabla **[L3]**.
- Se ven manos de 2 a 9 jugadores en PokerStars **[L8]** y de hasta 10 en iPoker, Ongame y PartyPoker **[L14, L27, L22]**.

## 4. Una mano por dentro

Mano inventada, con la escritura de PokerStars:

```
[1]
variant = 'NT'
ante_trimming_status = false
antes = [0, 0, 0]
blinds_or_straddles = [0.10, 0.25, 0]
min_bet = 0.25
starting_stacks = [25, 31.40, 12.65]
actions = ['d dh p1 ????', 'd dh p2 ????', 'd dh p3 ????', 'p3 cbr 0.75', 'p1 f', 'p2 cc', 'd db 7cTdJs', 'p2 cc', 'p3 cbr 1.10', 'p2 f']
venue = 'PokerStars'
time = 00:00:07
day = 2
month = 7
year = 2009
hand = 59940000101
seats = [3, 4, 1]
seat_count = 6
table = 'NK5/sXsx4HodUNek7Kzj/Q'
players = ['mzT+AgxcJtzH6XXmAw1dGQ', '5M5acV+Ir9+wIlthNTpRvw', 'YvZwK6uZYyRmgc/CqcXc6g']
winnings = [0, 0, 0]
currency_symbol = '$'
time_zone_abbreviation = 'ET'
```

Reglas de escritura **[L4]**, vistas en los seis sitios **[L8 a L16]**:

- UTF-8, saltos `\n`, una sola línea vacía entre manos, y el archivo **no** acaba en salto de línea.
- La cabecera es un número: 1, 2, 3… Es el `index` del contrato. El lector acepta también `[ 12 ]` y un comentario detrás. Cualquier otra línea que empiece por `[` abre una mano que se salta: nunca se mezcla con la de antes. **No se ha visto así.**
- Un campo solo sale una vez en cada mano. Si sale dos, la mano se salta.
- Una línea por campo: `campo = valor`. Las listas van enteras en su línea, separadas por `, `.
- Los textos van entre comillas simples; los números y `false` no. La hora tampoco: `00:00:07`.
- El dinero conserva los decimales del registro: `25`, `0.10`, `24.50`, `2214.25`. Nunca he visto más de dos. Solo `finishing_stacks` pierde el cero final: `528.2`.
- El orden de los campos es siempre el mismo, pero algunos faltan según el sitio y la mano. Lee por nombre, no por posición.

Son 16 GB de texto: lee solo los campos que hacen falta. De referencia, el lector oficial, en Python, va a unas 6,800 manos por segundo **[L23]**: 53 minutos con un núcleo.

**Haz las sumas en céntimos enteros** y divide una sola vez, al final. Con decimales, `0.10 + 0.20` ya no da `0.30`, y entonces falla la pregunta «¿se quedó sin fichas?».

## 5. Los campos

| Campo | Qué trae | Qué hacer |
|---|---|---|
| `variant` | siempre `'NT'` | si es otra cosa, saltar la mano |
| `ante_trimming_status` | siempre `false` | nada |
| `antes` | uno por jugador. Solo los he visto distintos de cero en algunas mesas de Absolute | van al bote; no cuentan para igualar |
| `blinds_or_straddles` | uno por jugador; puede haber negativos | apartado 6 |
| `min_bet` | la mayor ciega que alguien puso, en dólares; casi siempre, la grande | es `bigBlind`, salvo lo del apartado 9 |
| `starting_stacks` | fichas al empezar, **antes de poner nada** **[C]**; `inf` = no se sabe | es `stacks` |
| `actions` | todo lo que pasa | apartado 7 |
| `venue` | nombre del sitio; coincide siempre con la carpeta **[L3]** | sirve si no se conoce la carpeta |
| `time`, `day`, `month`, `year` | hora local del sitio | guardar `day` (apartado 11) |
| `hand` | número de mano. En Ongame es un texto: `'R5-3917130-7'` **[L9]** | guardarlo como texto: sirve para quitar repetidas |
| `seats` | asiento de cada uno; el último es el del botón | nada |
| `seat_count` | plazas de la mesa (6 o 9), **no** cuántos juegan. Solo PokerStars y Full Tilt, y no siempre | nada |
| `table` | tapada en PS, FTP y ONG; `'HandHQ'` en IPN; en claro en ABS y PTY. En PS a veces falta | nada |
| `players` | los nombres tapados | apartado 10 |
| `finishing_stacks` | fichas al acabar. **Solo Ongame, siempre** | la mejor comprobación: apartado 9 |
| `winnings` | premios, a menudo a cero | solo para comprobar: apartado 9 |
| `currency`, `currency_symbol`, `time_zone_abbreviation` | `'USD'`, `'$'`, `'ET'`… | nada |

Qué trae cada sitio después de `seats`, en este orden:

| Sitio | Campos |
|---|---|
| PS | (`seat_count`) (`table`) `players` (`winnings`) `currency_symbol` `time_zone_abbreviation` |
| FTP | (`seat_count`) `table` `players` `winnings` `currency_symbol` `time_zone_abbreviation` |
| ABS | `table` `players` (`winnings`) `currency_symbol` `time_zone_abbreviation` |
| IPN | `table` `players` `winnings` `currency` `currency_symbol` |
| ONG | `table` `players` `finishing_stacks` `winnings` `currency_symbol` `time_zone_abbreviation` |
| PTY | `table` `players` `winnings` `currency` `currency_symbol` `time_zone_abbreviation` |

Entre paréntesis, los que faltan en algunas manos.

## 6. Quién es quién: orden, botón y ciegas

**Tres o más jugadores.** Los jugadores van en el orden de la mesa y el último es el botón **[L17]**. Antes del flop habla primero el siguiente a la ciega grande. Después, el primero que quede empezando por `p1`.

**Entre dos.** La norma manda leer al revés las ciegas y los antes **[L18]**:

| Escrito | `p1` pone | `p2` pone | Habla primero antes del flop |
|---|---|---|---|
| `[3, 6]` | 6 (grande) | 3 (pequeña, botón) | `p2` |
| `[0.25, 0.10]` | 0.10 (pequeña) | 0.25 (grande) | `p1` |

La primera es la normal: más de cien manos vistas de cinco sitios, sin excepción **[L10, L11, L13, L16, L28]**. El dinero lo confirma: en PartyPoker 1000, archivo 442, mano 6 **[L11]**, la lista es `[5, 10]`, p2 sube a 30, p1 se va y el premio es 40. O sea que p1 tenía puestos 10 **[C]**. Y en Full Tilt 600, archivo 406 **[L16]**, quien es p1 en la mano 6 se va, y en su mano siguiente, la 11, tiene 6 menos: la grande **[C]**. La segunda es rara (una, en PartyPoker **[L15]**), pero la misma regla la lee bien: **`p1` pone el segundo valor y `p2` el primero, siempre.** Solo cambian esas dos listas: fichas, nombres y acciones ya van en su sitio.

**No des por hecho que `p1` puso la pequeña.** Si nadie la puso, la lista es `[10, 0, 0, 0]` y `p1` es la ciega grande **[L12, L27, C]**. Mira las cantidades, no las posiciones.

### Ciegas atrasadas

Quien vuelve a la mesa paga la ciega que se saltó. Se escribe en negativo y no cambia quién habla primero **[L19]**:

| Escrito | Cómo se lee | Cuando le toca hablar |
|---|---|---|
| `-6` con ciega de 6 | grande atrasada: **cuenta** | no debe nada: `cc` es pasar **[C]** |
| `-5` con ciega de 10 | pequeña atrasada: **muerta**, va al bote y no cuenta | para seguir paga la grande entera |
| más que una grande | una grande que cuenta y el resto muerto **[S]** | no debe nada |

**La pequeña atrasada es dudosa.** Solo he visto dos, en Ongame, y no coinciden **[C]**:

- 1000, archivo 324, mano 29 **[L12]**: pone 5, hace `cc` ante la ciega de 10 y acaba poniendo 15 en total. Muerta. (Se había saltado las dos ciegas: quizá pagó las dos y solo quedó escrita la pequeña.)
- 400, archivo 986, mano 24 **[L27]**: pone 2, hace `cc` ante una subida a 12 y acaba poniendo 12 en total. Contaba.

Léela siempre como muerta. Es lo que hace PokerStars, el sitio más grande **[L24]**, y si alguna contaba, el fallo es de media ciega en pocas manos (2 de 535 vistas). PokerKit las cuenta todas como vivas **[L19]**.

**Quien tenga un número negativo entró obligado.** En las cuentas de antes del flop de esa mano, mejor no contarlo. En los torneos del bot eso no pasa.

### Ciegas atrasadas que no están

Cada sitio las escribe con frases distintas, y PokerKit solo reconoce algunas. Lo sé comparando sus frases **[L20]** con las de otro lector de registros, fpdb **[L24]**:

| Sitio | Salen en negativo | Se pierden |
|---|---|---|
| iPoker | todas, parece | |
| PokerStars, PartyPoker, Ongame | las de quien paga una sola | las de quien paga las dos a la vez |
| Absolute, Full Tilt | ninguna | **todas** |

Lo que he visto encaja: hay negativos en 13 de 535 manos de los cuatro primeros, y en ninguna de 184 de Absolute y Full Tilt **[L8 a L16, L25 a L29, L32 a L34]**. En otro archivo entero, que parece de PokerStars, son 46 de 991 **[L30]**.

Quien pagó una ciega perdida sale con ciega 0 y un `cc` que parece «entra pagando», cuando solo pasó. Un caso visto: Absolute 200, archivo 310, mano 19 **[L25]**, donde el premio trae 1 dólar más de lo puesto, justo la pequeña muerta de quien hizo `cc` **[C]**. No se puede arreglar mirando la mano. Infla las entradas flojas, quizá en 2 de cada 100 manos **[S]**. Después del flop casi no se nota.

### Antes

Absolute los tiene en algunas mesas, mezcladas con las demás. En 400, archivo 143 **[L26]**, una mesa paga `[1, 1, 1, 1, 1]` con ciegas de 2 y 4: 12 de las 48 manos vistas. Salen de las fichas y van al bote **[C]**. En los otros cinco sitios PokerKit no los busca **[L20]**: si los hubo, se perdieron.

## 7. Las acciones

Cada una es un texto: quién, qué y, a veces, cuánto. `d` es el que reparte; `p3`, el jugador 3 (empiezan en 1).

| Escrito | Significa |
|---|---|
| `d dh p2 ????` | reparte dos cartas a p2, no se sabe cuáles |
| `d dh p2 AdJs` | igual, y se saben. Solo en iPoker **[L13, L14]** |
| `d db 7cTdJs` | flop. Luego `d db 4h` (turn) y `d db Ks` (river) |
| `p3 f` | se va |
| `p3 cc` | pasa si no debe nada; si debe, paga |
| `p3 cbr 24` | apuesta o sube **hasta** 24 en esa calle |
| `p3 sm AhKs` | enseña |
| `p3 sm ????` | llegó al final, pero no se le vieron las cartas |

Cartas: `2 3 4 5 6 7 8 9 T J Q K A` y `c d h s`. Una carta desconocida es `??`.

**`cbr` es el total de la calle.** Comprobado en cinco sitios **[C]**:

| Sitio | Mano | Por qué |
|---|---|---|
| PokerStars | 1000, archivo 322, mano 18 **[L28]** | la pequeña ya tenía 5 puestos, hace `cbr 187.50` y tenía justo 187.50 en total. Lo mismo en 600, archivo 334, manos 5, 10, 20 y 29 **[L29]** |
| PartyPoker | 1000, archivo 442, mano 12 **[L11]** | la pequeña (5) hace `cbr 30`, la grande (10) se va y el premio es 40 |
| Ongame | 600, archivo 341, mano 9 **[L9]** | la pequeña (3) hace `cbr 60` y luego pone 47, 50 y 80: sus fichas bajan 237, no 240 |
| Absolute | 600, archivo 40, mano 7 **[L10]** | suben a 18, a 73 y a 306, y el otro se va: el premio es 146, dos veces 73 |
| Full Tilt | 600, archivo 406, mano 7 **[L16]** | la pequeña (3) hace `cbr 18` y luego se va: en la 19, su mano siguiente, tiene 18 menos, no 21 |

En iPoker no hay con qué comprobarlo. Pero allí quien tenía puesta la pequeña sube a 2, 3 o 4 ciegas justas, igual que los demás **[L13, L14]**: casi seguro es también el total.

**`cc` nunca dice cuánto.** Es lo que falta para igualar, con el tope de sus fichas. En PartyPoker 25, archivo 1610, mano 10 **[L15]**, uno apuesta 16.30 y el otro escribe `cc` cuando solo le quedan 3.86. El premio cuadra con 3.86 **[C]**. Lo que nadie puede pagar vuelve al que apostó.

**Antes del flop, para seguir hay que igualar la ciega grande entera**, aunque quien la puso tuviera menos **[S]**.

**Una subida con todo puede ser más corta que la mínima.** Es válida. No exijas la subida mínima; solo que suba.

**Las cartas del final:**

- Cuando ya no se puede apostar, los que quedan sacan `sm ????` **en cada calle**, y las cartas de verdad al final o antes de la última carta **[L9, L15, L16]**. Ejemplo inventado: `'p1 cc', 'p2 sm ????', 'p1 sm ????', 'd db 4c9sKh', 'p1 sm ????', 'p2 sm ????', 'd db 2d', …, 'p1 sm AcKc', 'p2 sm ????'`.
- El ganador puede enseñar porque quiere, cuando los demás ya se han ido: `'p2 cbr 18', 'p1 f', 'p2 sm 9c4d'` **[L10]**. Hay cartas, pero **no hubo enfrentamiento**.
- Hubo enfrentamiento si quedan dos o más sin irse. No lo decidas por los `sm`.
- La norma permite además `p3 sm` a secas (tira sin enseñar), `p3 sm -`, enseñar una sola carta (`??Ad`) y comentarios: `p3 f # piensa mucho`, o un texto que es solo `# …` **[L18]**. En HandHQ no los he visto.

**Cuándo está completa una mano:** cuando solo queda uno, o cuando están las cinco cartas y nadie tiene que hablar. Si no, está incompleta. Una mano que acaba en `d db` puede estar completa: iban con todo **[L16]**.

**Cuándo no tiene que hablar nadie:** si todos contestaron a la última subida, o si solo a uno de los que quedan le quedan fichas y ya cubre lo que pusieron los demás.

## 8. iPoker va aparte

Todo esto es solo de iPoker **[L13, L14]**:

- `starting_stacks = [inf, inf, …]` en todas las manos vistas. No se sabe la profundidad ni quién va con todo.
- `winnings` es siempre cero: no hay forma de comprobar el dinero.
- Las cartas vistas están en el reparto (`d dh p2 AdJs`), y al final pone `p2 sm ????`.

**Pases inventados.** Como PokerKit no sabe que alguien va con todo, sigue esperando a que hable y escribe `cc` por él **[L31]**. En el archivo que he mirado (100, archivo 2081) tres manos de 46 acaban así: la 9, la 16 y la 26. En la 9 y la 26 hay cuatro pases inventados en cada una. Ejemplo hecho por mí:

```
'p2 cbr 19.80', 'p6 cc', 'd db 2c7d7h', 'p2 cc', 'p6 cc', 'd db Td', 'p2 cc', 'p6 cc', 'd db 5s']
```

Antes del flop, p2 fue con todo (19.80) y p6 pagó. Los cuatro `cc` del flop y del turn no los hizo nadie. Se nota porque **la lista acaba en la última carta y nadie habla en el river**.

Regla: si están las cinco cartas, quedan dos o más y nadie habló en el river, **borra las acciones de las calles posteriores a la última en que alguien puso dinero**.

Quedan fallos sin arreglo, todos en manos con alguien que va con todo:

- Quien paga con menos fichas escribe un `cc` normal y parece que lo paga todo: el bote sale de más.
- Si uno va con todo y otros dos siguen apostando, habrá `cc` suyos que parecen pagos y no lo son.

**Consejo:** no mezclar iPoker en ninguna cuenta que use fichas, y dar sus resultados en una columna aparte. Sin iPoker quedan 15.6 millones de manos.

## 9. Los premios no; las cuentas sí

Qué trae `winnings` en esta versión **[L20, C]**:

| Sitio | Trae número | Qué incluye |
|---|---|---|
| ONG | siempre | el bote sin lo que nadie pagó, menos la comisión |
| PTY | siempre | todo lo puesto, **también lo que nadie pagó**, menos la comisión |
| ABS | si todos menos uno se fueron; si hubo enfrentamiento, falta la línea | como Ongame, salvo cuando gana la ciega grande sin que nadie apueste: entonces trae **su ciega entera** (9 con ciegas de 3 y 6; en Ongame, 6) |
| PS | solo si gana, sin enfrentamiento, alguien que no es el botón ni una ciega; si no, ceros o ninguna línea | como Ongame |
| FTP | igual que PS. Con enfrentamiento a veces trae un número, y no siempre es el bueno | como Ongame |
| IPN | nunca | |

(Lo que nadie pagó: lo que la última apuesta pasa de la segunda más alta de esa calle.)

La comisión es **cero si la mano acaba sin flop**. Con flop he visto hasta 3.50 dólares.

En Ongame, además, para cada jugador:

```
finishing_stacks = starting_stacks − todo lo que puso + lo que se le devolvió + winnings
```

Lo he comprobado a mano con 123 manos de cinco sitios y cuadran 121: 81 sin flop, con comisión cero al céntimo, y 40 con flop. Las otras dos son la de la ciega perdida de Absolute (apartado 6) y una de Full Tilt con enfrentamiento (600, archivo 406, mano 13).

**Prueba de lectura.** Lo primero que se corre con los datos, antes de mirar nada de juego. Si algo falla, el lector lee mal: se arregla y se repite.

| | Qué se mira | Debe dar |
|---|---|---|
| a | Manos por carpeta | las de la tabla del apartado 3, exactas. Si hay algún archivo roto, el 90 % o más. Un archivo sin ninguna mano también es un fallo |
| b | `venue` y carpeta; `min_bet` y subcarpeta (como números: `0.50` es `0.5`) | iguales en todas |
| c | Ongame: las fichas finales de todos los jugadores | cuadran al céntimo en el 90 % o más |
| d | ABS, PTY, PS y FTP: manos sin flop y con premio | comisión de 0 exacto en el 90 % o más |
| e | En c y d, manos que fallan por algo que no es una ciega atrasada (una pequeña, una grande o las dos juntas) | 2 % o menos |
| f | ABS, PTY, PS y FTP: manos con flop, con premio y sin enfrentamiento | comisión de 0 a 3.50 dólares en el 90 % o más |
| g | Manos saltadas | 1 % o menos |

- Todas por sitio. La c, la d y la f, también solo con las manos entre dos: ahí un fallo se perdería en la media. (En PokerStars y Full Tilt, entre dos nunca hay premio.)
- Las que fallan por una ciega atrasada son las ciegas perdidas. **Contarlas por sitio**: es la única forma de saber cuántas hay.
- **Otra prueba, si da tiempo.** Sirve en todos menos iPoker, y hace falta sobre todo en PokerStars, donde casi nunca hay premio: quien no ganó empieza su mano siguiente en la misma `table` con justo lo que le quedaba, o con más si repuso. Con menos, en 5 de cada 100 veces como mucho. Lo he visto cuadrar en PokerStars 600, archivo 334, manos 4, 14, 23 y 29 **[L29]**, y en Full Tilt 600, archivo 406, manos 6, 7, 11, 19 y 21 **[L16]**.
- Estos límites los he puesto yo, antes de correr nada con los datos.

**Lo que salió la primera vez** (26 de diciembre, 21.6 millones de manos). Fallaron dos, y ninguna por leer mal una mano:

- **La b, en 3,885 manos de los seis sitios.** `min_bet` no es la ciega de la mesa, sino la mayor que alguien puso. Si nadie puso la grande entera, porque faltaba quien le tocaba o tenía menos, dice la pequeña o esas pocas fichas. En las 3,885 era eso. Ahora vale la de la subcarpeta, y para seguir hay que pagarla entera.
- **La e en Ongame, entre dos: 165 de 5,522 (2.99 %).** De ellas, 161 son dos cosas que el archivo pierde. En los empates (22) `winnings` dice que nadie cobra. Y a quien empezó con 1,000 dólares o más (139) a veces le quita los miles: 1,060 dólares son 1, y al final tiene 1 y lo que ganó, o 0 si perdió. Esas manos ya no entran en la c: no hay con qué comparar. Se cuentan aparte.

## 10. Los nombres

- Son 22 letras, números, `+` o `/`. Es una huella de 128 bits, así que la última es siempre `A`, `Q`, `g` o `w` (lo deduzco, y todos los que he visto cumplen).
- **El mismo jugador lleva el mismo nombre en todo el sitio**: en varios días, mesas y niveles **[L7]**. Son unos 278,000 nombres distintos, y 19,359 tienen 1,000 manos o más **[L7]**.
- Unos 2,200 aparecen en más de un sitio **[L7]**. Puede ser la misma persona o dos con el mismo apodo: usa **sitio + nombre** como identidad.
- La versión 4 dice haber arreglado nombres que el tapado estropeó **[L21]**. En la 2 seguirán mal: una persona puede salir partida en dos. No dice cuántos son ni cómo se ven.
- La mano no dice quién la grabó ni enseña sus cartas: todos van con `????`.

## 11. Cómo llenar el contrato

| Campo | De dónde sale |
|---|---|
| `file`, `index` | el archivo y el número de `[N]` |
| `site` | `ABS`, `FTP`, `IPN`, `ONG`, `PS` o `PTY`: de la carpeta; si no se sabe, de `venue` |
| `bigBlind` | `min_bet`, en dólares; si nadie puso la grande entera, la de la subcarpeta |
| `sb` | la pequeña de ese nivel, en ciegas grandes: 0.4 con ciega de 0.25 y 0.5 en los demás. Es la que se puso, si alguien la puso entera |
| `antes` | lista, uno por jugador, en ciegas grandes |
| `names`, `stacks` | en el orden `p1, p2…`; `inf` → `Infinity` |
| `blinds` | lista, uno por jugador: lo que puso **sin signo**, ya dada la vuelta entre dos, y con tope en sus fichas. Incluye las atrasadas y las muertas |
| `button` | siempre el último: `n − 1` |
| `acts[].who`, `street` | jugador desde 0; calle 0 a 3 |
| `acts[].kind` | `cc` → `check` o `call`. `cbr` → `raise` antes del flop siempre; después, `bet` la primera de la calle y `raise` las demás |
| `acts[].to` | lo que lleva puesto en esa calle **después** de hablar. Cuentan las ciegas vivas; no cuentan los antes ni lo muerto. Al irse o pasar, lo que ya tenía |
| `acts[].adds` | lo que añade ahora; 0 al irse o pasar |
| `acts[].allIn` | se quedó a cero con esta acción. En iPoker siempre `false`: no se sabe |
| `board` | las cartas de la mesa que salieron: 0, 3, 4 o 5 |
| `shown` | sus dos cartas si se vieron, en `sm` o en el reparto; si no, `null` |
| `skipped` | `null`, o uno de los motivos de abajo |

Cartas: palo × 13 + rango, con palos `c d h s` y rangos `2…A`. `2c` es 0 y `As` es 51 **[C]** con `nucleo/cartas.mjs`.

Tres campos más, que no rompen nada:

- `dead`: lista, la parte de `blinds` que no cuenta para igualar (casi siempre ceros). Sin él, `replay` no puede saber cuánto debe quien puso una pequeña atrasada.
- `id`: el valor de `hand`, como texto, para quitar manos repetidas.
- `day`: el día del mes, un número. Lo pide `encargo-manos-reales.md`.

**Motivos para saltar una mano.** Se salta la mano, se cuenta el motivo y se sigue con la siguiente. Nunca se para.

| `skipped` | Cuándo |
|---|---|
| `variant` | no es `'NT'` |
| `bad-fields` | falta un campo necesario, una lista no cierra o tiene otro largo, hay menos de dos jugadores o más de diez, un nombre repetido, fichas en cero, nadie puso ciega, o a alguien no se le reparten cartas |
| `unknown-action` | una acción que no está en la tabla del apartado 7 |
| `turn-order` | habla quien no toca, quien ya se fue, o falta alguien por hablar antes de una carta |
| `bad-raise` | `cbr` que no supera la apuesta que hay |
| `over-stack` | alguien pone más de lo que tiene |
| `bad-cards` | carta repetida o que no existe, o un flop que no es de tres |
| `incomplete` | la lista se acaba con dos o más dentro y la mano sin terminar |

El primero que habla antes del flop es el que diga la lista: no lo compruebes. A partir de él, sí se comprueba el orden.

## 12. Las muestras

En `test/samples/`. Todas las manos son **inventadas**: nombres, cartas y cantidades. Al lado de cada `.phhs` hay un `.json`:

- `info`: lo que se le pasa a `parseFile(texto, info)`.
- `hands[].expected`: los campos del contrato. En las manos saltadas, solo `file`, `index`, `site` y `skipped`.
- `hands[].extra`: `dead`, `id`, `day` y ayudas para las cuentas (lo puesto por cada uno, lo devuelto, el bote, quién queda).

`null` dentro de `stacks` es `Infinity`. Compara con tolerancia de 0.000001.

| Archivo | Qué prueba |
|---|---|
| `ps-25` | nueve jugadores y fin en el flop; entre dos; ciega atrasada viva y muerta con siete; tres con todo y bote aparte; todos se van; incompleta |
| `abs-600` | antes; enseñar sin que nadie pague; irse sin enseñar; ciega grande más corta (esta, supuesta); el premio con la ciega entera; una ciega atrasada perdida |
| `ipn-100` | fichas `inf`; cartas en el reparto; pases inventados; ciega atrasada que pasa y que paga |
| `ong-600` | sin ciega pequeña; ciega muerta; dos botes con dos ganadores; pagar con menos. Con fichas finales |
| `pty-25` | entre dos al revés; diez jugadores; pagar con menos; subida corta; cantidades raras |
| `ftp-1000` | acaba en `d db` y está completa; entre dos; empate |
| `raras` | un defecto en cada mano: hay que saltarla y seguir. La 16 está sana. **No se ha visto así** |
| `otra-escritura` | saltos de Windows, marca BOM y comentarios. **No se ha visto así** |

Dos lectores escritos por separado, que no están en el repositorio, sacan lo mismo de las 46 manos, y cuadran con cuentas hechas a mano antes de correrlos. También leen igual 40,000 manos hechas al azar, y aciertan todas (`fuzz.mjs`). Once errores típicos puestos a propósito los detecta al menos una muestra (`mutants.mjs`).

## 13. Para mirar en los datos

Regla general: **si no estás seguro, salta la mano y cuéntala**. Si un motivo pasa del 1 % de las manos de un sitio, no sigas: el lector está entendiendo algo mal. `show.mjs` enseña la primera mano de cada motivo, tal como está escrita.

| Qué mirar | Qué hace el lector |
|---|---|
| **La escritura** | |
| Saltos `\r\n`, marca BOM, líneas `#` | aceptarlo (muestra `otra-escritura`) |
| Listas en varias líneas, comillas dobles, números raros | `bad-fields` |
| Más de dos decimales | redondear al céntimo y contar |
| Números `[N]` repetidos o con saltos | dan igual: solo son una etiqueta |
| Archivo cortado al final | la última mano, `bad-fields` |
| **Los jugadores** | |
| Más de diez en una mano | `bad-fields` |
| Nombres que no son de 22 caracteres | la mano vale; contarlos y no usarlos en las cuentas por persona |
| `inf` fuera de iPoker | tratar a ese jugador como en iPoker |
| Números normales en iPoker | usarlos |
| **Las ciegas** | |
| Dos ciegas grandes, o una tercera positiva | aceptar: habla primero quien diga la lista; contar |
| Negativo mayor que una grande | una grande cuenta, el resto es muerto; contar |
| Negativo menor que una grande, y es todo lo que tenía | cuenta, y va con todo |
| Negativo menor que una grande | muerto; contar. En Ongame las fichas finales dicen si contaba: si pasa en más de la mitad, leerlas allí como vivas |
| Negativos en Absolute o Full Tilt | leerlos igual y avisar: no debería haber |
| Ciega positiva menor que la suya | si es todo lo que tenía, va con todo; si no, aceptar y contar |
| `min_bet` menor que la subcarpeta, y nadie puso la grande entera | manda la subcarpeta; contar (visto: apartado 9) |
| `min_bet` distinto de la subcarpeta por otra cosa | mandan los datos (`min_bet`); contar |
| Antes distintos de cero | aceptarlos; contar por sitio. Solo se esperan en Absolute |
| Ciegas atrasadas perdidas | contarlas con las pruebas c y d del apartado 9 |
| La ciega grande va corta y alguien solo la iguala | se cuenta que paga la grande entera; contar |
| **Las acciones** | |
| `cbr` en iPoker | se lee como total. Señal de que no lo es: las subidas de quien ya tenía una ciega puesta salen más bajas que las de los demás, justo en esa ciega |
| Subida con todo escrita como «lo que añade» | señal: tras `cbr X` le queda **justo** lo que ya tenía puesto en esa calle. Contar por sitio. Si pasa, el total bueno es `X` más eso |
| `cbr` igual o menor que la apuesta | `bad-raise` |
| Alguien pone más de lo que tiene | `over-stack` |
| Alguien se va sin deber nada | aceptarlo y contar por sitio. Si en iPoker sale mucho más que en los demás, falta una apuesta: PokerKit no busca allí la jugada «todo dentro» **[L20, L24]**. En 190 manos vistas, ninguna **[L13, L14, L32, L33]** |
| `sm` de uno que ya se fue | guardar las cartas; no cuenta como enfrentamiento |
| Una sola carta vista (`Ah??`) | `shown` a `null` |
| Mano completa sin ningún `sm` | vale; `shown` a `null` |
| Dos mesas (repartir dos veces) o más de cinco cartas | `bad-cards` |
| Todos con todo y faltan cartas en la mesa | `incomplete`; contar aparte |
| Nadie habla en el river fuera de iPoker | la misma regla del apartado 8, y contar. Puede ser una mesa con tope de apuestas (Full Tilt las tenía **[S]**) o fichas mal escritas |
| Uno con todo y otros dos apostando, en iPoker | no se distingue: otra razón para ponerlo aparte |
| Tras poner mucho le queda ciega y media o menos, y después todo es `cc` hasta el final | serán ciegas atrasadas perdidas: iba con todo, y esos `cc` son inventados. Dejarlo y contar |
| **El conjunto** | |
| La ruta dentro del zip empieza de otra forma | buscar la carpeta `…NLH_OBFU` en cualquier parte de la ruta |
| Manos repetidas (mismo sitio y mismo `hand`) | quedarse con la primera; contar. Otro proyecto las quita **[L7]**, pero no dice cuántas hay |
| Orden de las manos dentro del archivo | no contar con ninguno |

## 14. Otras cosas que conviene saber

- **Hay una versión 4** (28-nov-2026): 36.0 millones de manos, en `.7z` de 13.9 GB, con los nombres arreglados **[L21]**. El permiso es para la versión 2. Si algún día se cambia, este documento hay que revisarlo.
- **No es el juego del bot.** Son mesas de dinero de 2009, de 2 a 10 jugadores, donde cada uno repone fichas cuando quiere; el bot juega torneos de seis. Conviene separar por número de jugadores y por fichas.
- **No abrir todavía los resultados de otros.** Los proyectos de **[L6]** y **[L7]** publican cómo juega esta misma gente. Quien ponga los límites no debe leerlos antes de dejarlos escritos. Yo solo he sacado de ahí cuántas manos y cuántos nombres hay.

## 15. Enlaces

Los que dicen «abrir solo» llevan cerca resultados de cómo se juega.

- **L1** Registro de Zenodo, versión 2: https://zenodo.org/records/13997158
- **L2** Copia con el tamaño sin comprimir: https://huggingface.co/datasets/gabbler/PokerData
- **L3** Totales corregidos por el autor: https://github.com/uoftcprg/phh-dataset/issues/4
- **L4** Cómo escribe PokerKit: https://github.com/uoftcprg/pokerkit/blob/main/pokerkit/notation.py y https://github.com/uoftcprg/pokerkit/commit/815ae3a082d5d40bd53280cdffd2ba2758a77260
- **L5** Las carpetas, tal como estaban en las versiones 2 y 3: https://github.com/uoftcprg/phh-dataset/tree/e47fbd5/data/handhq
- **L6** Manos por carpeta (abrir solo este archivo y mirar solo las filas `hands`): https://github.com/JZXV587/ece225-poker-river-decisions/blob/main/data/river_bets_funnel.csv?plain=1
- **L7** Nombres distintos (abrir solo este archivo): https://github.com/ansonlam23/poker-player-modeling/blob/main/results/ids_summary.json
- **L8** 30 manos de PokerStars 25: https://github.com/LukeberryPi/better-poker-engine/blob/main/packages/better-poker-engine/test/fixtures/phh/handhq-ps-25nlh-1-30.phhs
- **L9** Ongame 600: https://github.com/uoftcprg/phh-dataset/blob/e47fbd5/data/handhq/ONG-2009-07-01_2009-07-23_600NLH_OBFU/6/ong%20NLH%20handhq_341-OBFUSCATED.phhs
- **L10** Absolute 600: https://github.com/uoftcprg/phh-dataset/blob/e47fbd5/data/handhq/ABS-2009-07-01_2009-07-23_600NLH_OBFU/6/abs%20NLH%20handhq_40-OBFUSCATED.phhs
- **L11** PartyPoker 1000: https://github.com/uoftcprg/phh-dataset/blob/e47fbd5/data/handhq/PTY-2009-07-01_2009-07-23_1000NLH_OBFU/10/pty%20NLH%20handhq_442-OBFUSCATED.phhs
- **L12** Ongame 1000: https://github.com/uoftcprg/phh-dataset/blob/e47fbd5/data/handhq/ONG-2009-07-01_2009-07-23_1000NLH_OBFU/10/ong%20NLH%20handhq_324-OBFUSCATED.phhs
- **L13** iPoker 1000: https://github.com/uoftcprg/phh-dataset/blob/e47fbd5/data/handhq/IPN-2009-07-01_2009-07-23_1000NLH_OBFU/10/ipn%20NLH%20handhq_682-OBFUSCATED.phhs
- **L14** iPoker 100: https://github.com/uoftcprg/phh-dataset/blob/e47fbd5/data/handhq/IPN-2009-07-01_2009-07-23_100NLH_OBFU/1/ipn%20NLH%20handhq_2081-OBFUSCATED.phhs
- **L15** PartyPoker 25: https://github.com/uoftcprg/phh-dataset/blob/e47fbd5/data/handhq/PTY-2009-07-01_2009-07-23_25NLH_OBFU/0.25/pty%20NLH%20handhq_1610-OBFUSCATED.phhs
- **L16** Full Tilt 600: https://github.com/uoftcprg/phh-dataset/blob/e47fbd5/data/handhq/FTP-2009-07-01_2009-07-23_600NLH_OBFU/6/ftp%20NLH%20handhq_406-OBFUSCATED.phhs
- **L17** Norma PHH: https://phh.readthedocs.io/en/stable/spec.html
- **L18** Norma PHH, campos obligatorios y acciones: https://phh.readthedocs.io/en/stable/required.html
- **L19** Ciegas en negativo: https://github.com/uoftcprg/pokerkit/commit/9a35ee320a636692161115fc895e37a1c8ce05f4 y https://pokerkit.readthedocs.io/en/stable/simulation.html
- **L20** Las frases que PokerKit reconoce en cada sitio, y sus fallos: https://pokerkit.readthedocs.io/en/stable/reference.html y https://pokerkit.readthedocs.io/en/stable/changelog.html
- **L21** Versión 4: https://zenodo.org/records/24632964 y https://github.com/uoftcprg/phh-dataset
- **L22** Manos de prueba de otro proyecto, con mesas de diez: https://github.com/DigitalAbsurd/TabletopCardEngine/tree/main/tests/TabletopCardEngine.Tests/Resources/phh
- **L23** El artículo que explica el formato, sin detalles de HandHQ: https://arxiv.org/abs/2312.11753
- **L24** fpdb, otro lector de registros (archivos `PokerStarsToFpdb.py`, `FulltiltToFpdb.py`, `AbsoluteToFpdb.py`, `OnGameToFpdb.py`, `PartyPokerToFpdb.py` e `iPokerToFpdb.py`): https://github.com/ChazDazzle/fpdb-chaz/tree/master/pyfpdb
- **L25** Absolute 200: https://github.com/uoftcprg/phh-dataset/blob/e47fbd5/data/handhq/ABS-2009-07-01_2009-07-23_200NLH_OBFU/2/abs%20NLH%20handhq_310-OBFUSCATED.phhs
- **L26** Absolute 400: https://github.com/uoftcprg/phh-dataset/blob/e47fbd5/data/handhq/ABS-2009-07-01_2009-07-23_400NLH_OBFU/4/abs%20NLH%20handhq_143-OBFUSCATED.phhs
- **L27** Ongame 400: https://github.com/uoftcprg/phh-dataset/blob/e47fbd5/data/handhq/ONG-2009-07-01_2009-07-23_400NLH_OBFU/4/ong%20NLH%20handhq_986-OBFUSCATED.phhs
- **L28** PokerStars 1000: https://github.com/uoftcprg/phh-dataset/blob/e47fbd5/data/handhq/PS-2009-07-01_2009-07-23_1000NLH_OBFU/10/ps%20NLH%20handhq_322-OBFUSCATED.phhs
- **L29** PokerStars 600: https://github.com/uoftcprg/phh-dataset/blob/e47fbd5/data/handhq/PS-2009-07-01_2009-07-23_600NLH_OBFU/6/ps%20NLH%20handhq_334-OBFUSCATED.phhs
- **L30** Cuántas manos traen ciegas en negativo en un archivo: https://github.com/LukeberryPi/better-poker-engine/pull/4
- **L31** Cómo rellena PokerKit lo que falta (`state_actions`): https://github.com/uoftcprg/pokerkit/blob/v0.6.0/pokerkit/notation.py
- **L32** iPoker 600: https://github.com/uoftcprg/phh-dataset/blob/e47fbd5/data/handhq/IPN-2009-07-01_2009-07-23_600NLH_OBFU/6/ipn%20NLH%20handhq_391-OBFUSCATED.phhs
- **L33** iPoker 200: https://github.com/uoftcprg/phh-dataset/blob/e47fbd5/data/handhq/IPN-2009-07-01_2009-07-23_200NLH_OBFU/2/ipn%20NLH%20handhq_1820-OBFUSCATED.phhs
- **L34** Absolute 50: https://github.com/uoftcprg/phh-dataset/blob/e47fbd5/data/handhq/ABS-2009-07-01_2009-07-23_50NLH_OBFU/0.5/abs%20NLH%20handhq_391-OBFUSCATED.phhs
