# Encargo: reconocer a cada rival y cobrar sus errores

25 de diciembre de 2026. Para la sesión de la nube que lleva el bot. También lo lee el dueño.

**Está escrito antes de conocer ningún resultado de la confirmación del plan congelado:** ni el plan ni
sus límites se han movido por ella.

**Los números** son ciegas grandes por cada 100 manos, con su margen del 95 %. *Medido*: está en los documentos del repositorio. *Laboratorio*: lo calculé el 25 de diciembre de 2026 con los pesos de verdad, en un programa aparte; hay que repetirlo con las herramientas del proyecto. *Supuesto*: nadie lo ha comprobado.

## 1. La idea

1. **Leer.** El bot ya recuerda ocho números de cada rival (`rival_read`): cuánto entra, cuánto sube, cuánto se retira. Con ellos se calcula **P**, la probabilidad de que sea un jugador fuerte. Sin haber visto nada, P = 0.30.
2. **Apuesta pequeña.** En el flop y en el turn, si nadie ha apostado y la red iba a pasar con una mano floja o media, el bot apuesta lo mínimo. Solo contra quien parece gente y se retira a menudo, y con dos frenos, por si alguien la castiga. Nadie está haciendo esto.
3. **Última ronda: cuánto copiar.** El cálculo de hoy supone que el rival responde perfecto, y por eso contra gente gana menos que la red: de 3.3 a 24.7 menos (medido). Ya hay un plan que lo arregla, congelado en `docs/ultima-ronda-calculada.md`: 17 de cada 100 veces, el rival del cálculo juega con los errores de la gente, sea quien sea el que está delante. Aquí lo decide la lectura: de 3 de cada 100 con quien parece fuerte a 51 con quien parece gente. Se usa su código y se cambia solo eso. El límite que protege de los demás no se quita.

La red no cambia. Todo se mide con la mejor: `entrenamiento/autojuego-promedio/checkpoint.pt`.

## 1b. Cuándo se hace

1. La confirmación del plan congelado sigue como está. No se para ni se cambia.
2. Mientras corre, se puede escribir el código del Paso 1. Se mide cuando la máquina quede libre.
3. Paso 1 y Paso 2. Al acabar queda **un solo plan** para la última ronda.
4. **El examen con las seis personas secretas se hace una vez, con el plan que quede.** Antes iba justo
   después de la confirmación; así no se gasta en un plan que quizá se cambie. La sesión de la
   computadora del dueño lo sube a la rama `examen` cuando estén publicadas las cifras del Paso 2, salgan
   bien o mal.
5. **El rival nuevo se entrena una vez, contra el bot final:** la alumna en la última ronda y la apuesta
   pequeña, si pasó. Es a la vez el paso 1 de `docs/encargo-rival-con-alumna.md` y el examen de aquí, con
   los límites de allí (8 con la semilla 2, 10 con la 3).
6. El protocolo congelado, y la pregunta al dueño.

## 2. Qué espero (laboratorio)

Lo que gana de más sobre su red. La última ronda está calculada con la apuesta pequeña ya puesta, así que las dos primeras columnas se pueden sumar. Los frenos de la apuesta pequeña llegaron después; cambian poco lo que llega a la última ronda.

| Contra cinco… | Apuesta pequeña | Última ronda nueva | Las dos | La ronda del plan congelado | La ronda de hoy |
|---|---:|---:|---:|---:|---:|
| personas de `people.py`, mezcladas | +3.9 ±0.6 | +6.0 ±1.3 | **+9.9** | +3.9 ±1.3 | −9.3 ±2.0 |
| gente al azar: la normal con cada número sorteado | +3.3 ±0.4 | +6.4 ±1.4 | **+9.7** | +4.3 ±1.1 | −5.5 ±1.3 |
| desconocidos típicos | +3.9 ±0.5 | +2.2 ±0.8 | **+6.1** | +1.0 ±0.6 | −5.1 ±0.9 |
| desconocidos flexibles | +2.8 ±0.5 | +1.1 ±0.5 | **+3.9** | −0.4 ±0.5 | −4.7 ±0.9 |
| gente rara, con manías | +1.9 ±0.6 | +1.8 ±2.8 | **+3.7** | +0.9 ±1.0 | −7.4 ±4.1 |
| gente muy cauta | +0.6 ±0.2 | +0.3 ±0.4 | **+0.9** | +0.1 ±0.3 | −1.7 ±0.4 |
| estilos al azar del simulador | −0.4 ±0.4 | +0.9 ±1.5 | **+0.5** | −2.6 ±1.2 | −17.7 ±3.0 |
| copias del bot | 0.0 ±0.2 | −0.7 ±0.6 | **−0.7** | +0.5 ±0.5 | 0.0 ±0.5 |
| `rival-autojuego-promedio` (no lo usé para diseñar) | −0.3 ±0.4 | +5.3 ±3.6 | **+5.0** | +6.2 ±3.5 | +7.1 ±3.5 |
| `rival-autojuego-largo`, quitado de la lista | −0.6 ±0.7 | +6.5 ±3.5 | **+5.9** | +9.3 ±3.0 | +6.8 ±3.2 |

- **El plan congelado lo copié a mi manera,** sin sus 300 personas sorteadas. En las mismas finales, el nuevo gana de 0.9 a 2.1 más con las cinco primeras clases de gente y 3.5 más con los estilos, y 1.2 menos con copias. Pero si el congelado acertara siempre con la persona, ganaría hasta 3 más que el nuevo. Por eso se miden los dos.
- **C** es lo que ganaría de más quien jugara perfecto la última ronda. Entre copias: 16.5 con la red (medido en la nube, 13.0), 7.0 ±1.2 con el plan congelado, **3.8 ±0.7 con el nuevo** y 2.1 con el cálculo de hoy. Si la lectura se equivoca del todo y toma al bot por gente, 7.0 ±1.0. Aviso: el límite de la confirmación es 5, y con esta red puede no cumplirlo.
- Persona por persona, con las cuatro copiadas gana con todas: de +1.6 ±1.6 (el tramposo) a +14.0 ±6.4. Con tres perdía 2.8 con el tramposo, lo mismo que el congelado. La apuesta pequeña también gana con todas las que hay en `people.py`: de +1.0 (el tramposo) a +5.5.
- La tabla es con 120 vueltas y de 228 a 684 finales por fila. Con las 400 de verdad: personas +6.6 ±1.3, flexibles +1.5 ±0.5 y copias −0.7 ±0.6. Los valores de C son con 400.
- Las nueve personas son las de `master`. El plan congelado ya usa otras, que pagan menos cuando no tienen nada. Si llegan con su código, mis números con ellas son una orientación, y los límites, los mismos.
- Con gente de verdad yo contaría con la mitad (supuesto).

## 3. Las reglas, con sus números

**Lectura.** P sale del código del anexo A, que compara lo visto con cinco redes fuertes y cinco personas conocidas. De P sale **m**, la parte «fuerte» del rival en el cálculo: m = P, pero nunca menos de 0.15 ni más de 0.95.

**Apuesta pequeña.** El bot apuesta el mínimo legal (acción 2) si se cumple todo:

- es el flop o el turn, nadie ha apostado en esa ronda y quedan uno o dos rivales;
- la red iba a pasar, la mano gana a menos del 65 % de las demás (`look.beats < 0.65`) y la acción 2 es legal;
- **cada** rival vivo tiene P ≤ 0.30 (en el código, 0.301) y se retira ante apuestas el 35 % de las veces o más (`rival_read[5]` ≥ 90 de 255);
- **freno 1, el corte:** en este torneo le han subido esa apuesta menos de dos veces;
- **freno 2:** si quedan dos rivales, el bote tiene 10 ciegas o más (`pot_log` ≥ 100 de 255).

Los frenos salieron de discutirlo con ChatGPT. Esa apuesta nunca lleva una mano fuerte, así que quien se dé cuenta puede subirla siempre, con lo que tenga. Y contra dos rivales con el bote pequeño, quien esconde sus manos buenas gana. Lo medí (laboratorio, con margen de 0.3 a 0.7):

| Contra cinco… | Sin frenos | Solo el corte | Los dos |
|---|---:|---:|---:|
| que la suben siempre un bote, con lo que tengan | −10.4 | −4.0 | **−3.6** |
| tramposos | −0.7 | −0.4 | **+1.0** |
| personas de `people.py`, mezcladas | +4.7 | +4.3 | **+3.9** |
| desconocidos flexibles | +3.2 | +2.9 | **+2.8** |
| flexibles que se retiran menos y suben más, como supone ChatGPT | +2.1 | +1.7 | **+2.0** |

Cuestan de 0.4 a 0.9 con quien se deja, y con los demás casi nada. A cambio, ninguna persona inventada le gana con ella, y quien la castigue siempre le saca un tercio.

Se escribe como jugador: donde vale, toda la probabilidad de pasar se mueve a la acción 2, **con cada pareja de cartas**. Lo mismo al reconstruir las manos que el bot lleva a la última ronda, aquí y en el código de la app: si no, el cálculo creería que quien apostó poco trae las manos de quien pasó.

Todo sale de lo que la red ya ve, menos la cuenta del corte. Esa va en `SeatTally` (`memory.rs`), como `idle`: cuántas veces le subieron a ese asiento, en la misma ronda, la apuesta mínima con que abrió el flop o el turn. La red no la ve, y el simulador la da en cada decisión como hoy da `blinds`. Así la medida y la app usan el mismo código.

**Última ronda.** El rival del cálculo es:

- **el 60 % de las veces, alguien conocido.** Una parte m juega perfecto, con las manos que traería el bot (95 %) o con cualquier pareja (5 %). La otra, 1−m, es a partes iguales una de cuatro **personas copiadas**, que traen sus manos y juegan la ronda como son: `normal`; `loca` (la segunda mitad de `changes`, desde la primera mano); `casi no se retira` (la normal con un tercio de sus retiradas), y `tramposo`;
- **el 40 %, alguien desconocido:** elige la pareja con la que más gana sobre lo de hoy, o no juega.

En las palabras del plan congelado: `known` = 0.6·m; `copied` = 0 de la red y 0.6·(1−m) de gente; `among`, esas cuatro por igual; y como el suyo, `near=0.02 exit=0 least=0 plays=3-5-7-9 iterations=400 mixture=95/0/5`. Lo nuevo es que m cambia en cada final, y a quién se copia.

**La cuarta persona la pidió ChatGPT.** Con tres, el cálculo perdía 2.8 contra tramposos. Con las cuatro por igual gana 1.6; la media de las nueve personas no cambia (+0.1 ±0.5), con desconocidos cuesta 0.3 y con copias da 0.2 más (laboratorio, en las mismas finales). Con la décima parte del peso, como la propuso, aún perdía 1.5.

`near` es lo que cuesta separarse de la red al elegir. Con 0.02 quita de 0 a 0.7 con gente y da de 0.9 a 2.0 con los estilos y con tres rivales fuertes; con 0.07, C ya sube 0.9 (laboratorio).

**La vigilancia del 1 %** (si una pareja gana más de un 1 % del bote sobre lo de hoy, juega la red) aquí se cuenta, pero no decide. Con este plan saltaría en el 6 a 10 % de las finales, costaría de 0.4 a 0.7 con gente y no bajaría C. Puesta en el 20 % no saltaría casi nunca (laboratorio). El plan nuevo tampoco cumple la regla del congelado sobre lo que gana cada pareja; aquí la protección se mide con C.

## 4. Pasos

Para todos: semilla 1, y los límites no se mueven después de ver un resultado. Si algo falla por menos que su margen, se repite una vez con la semilla 2 y decide la media de las dos; en el Paso 3 no se repite nada. Todo resultado se escribe, también si sale mal. Un commit y un `push` al acabar cada paso.

### Paso 0. Mirar antes de empezar

- Esto está escrito sobre `master` 73901f3, con las PR 17 y 18 ya unidas. Hay dos trabajos cerca. Uno es el plan que copia a la gente: se está confirmando y su código aún no está publicado. El otro es la rama `claude/alumna`: una red que imita el cálculo de la última ronda, para entrenar rivales contra él (`docs/encargo-rival-con-alumna.md`).
- `git fetch`, mira las PR abiertas y las ramas nuevas, y busca `near` y `copied` en `river_solve.py`. No repitas nada que ya esté hecho, y no toques el plan congelado ni su medida.
- Rama propia desde `master`. El Paso 1 no espera a nadie. El Paso 2 usa el código que copia a la gente: si está en una PR sin unir, une su rama a la tuya y dilo en tu PR.
- Lee las secciones 2, 3 y 9 de `docs/continuar.md`: la máquina, las medidas y los límites.

### Paso 1. La medida más barata que puede tirar la idea

**Código:** `reads.py` y `strangers.py`, nuevos, opciones en `coin_tricks.py` y la cuenta del corte en Rust, unas pocas líneas (anexo C). Primero, pruebas con los valores de los anexos.

**Medida:** con `coin_tricks.py` el bot se sienta con cinco rivales y una moneda decide, en cada mano, si usa la apuesta pequeña o sigue su red. 20,000 torneos por grupo: de 4 a 12 minutos y cerca de ±1. La ganancia por cada 100 manos es `times_per_100_hands` × `big_blinds`. La moneda solo hace la apuesta la mitad de las veces: **aquí el corte salta a la primera subida**, que cae más o menos donde caería la segunda jugando siempre.

```bash
X=entrenamiento/autojuego-promedio/checkpoint.pt
python training/tools/coin_tricks.py $X --small-bet --strangers flexible --json ~/ejecuciones/apuesta-flexible.json
```

**1a. Desconocidos, fuera de la familia (de 8 a 24 minutos)**

| Contra | Espero | Para si |
|---|---:|---|
| flexibles | +2.8 ±0.5 | menos de +1.5, o el margen toca el 0 |
| pesimistas: ante esa apuesta se retiran la mitad y suben el doble | +1.3 ±0.5 | menos de 0 |
| castigadores: la suben siempre, con lo que tengan | −3.6 ±0.3; sin frenos, −10.4 | menos de −6 |

**La lectura, en las mismas partidas.** En la primera decisión del bot de cada mano, cuántos rivales tienen P ≤ 0.30: de los flexibles, al menos el 45 % (espero 65); en 1b, de las copias y los rivales guardados, como mucho el 40 % (espero de 13 a 28). Si no sale, busca el error. Si no lo hay, cuenta otra vez las diez filas del anexo A, una sola vez. **Si tampoco, se para todo:** sin lectura no hay apuesta pequeña ni Paso 2, y la última ronda se queda con el plan congelado.

Si la lectura funciona y falla la apuesta, la apuesta se tira y se va al Paso 2.

**1b. Rivales fuertes (de 25 a 70 minutos)**

| Contra | Espero | Sin leer al rival | Para si |
|---|---:|---:|---|
| copias | 0.0 ±0.2 | −0.4 | menos de −1 |
| `rival-autojuego-promedio` | −0.3 ±0.4 | −6.0 | menos de −3 |
| `rival-autojuego-largo`, sin su fila en la lista | −0.6 ±0.7 | −11.4 | menos de −3 |
| saltones: copias que suben un bote a toda apuesta pequeña | −0.8 ±0.3 | −4.6 | menos de −3 |
| estilos al azar del simulador | −0.4 ±0.4 | 0.0 | menos de −1.5 |
| las nueve personas, mezcladas | +3.9 ±0.6 | +8.0 | solo se apunta |

Si falla uno, fuera la apuesta pequeña; la última ronda sigue.

### Paso 2. Cuánto copiar en la última ronda (unas 2 horas de máquina)

**2a. Código** (anexo C). Si la copia de gente ya está publicada, parte de ella y añade tres cosas: m en cada final, las personas `loca` y `casi no se retira` (`tramposo` ya está), y las opciones `--small-bet` y `--strangers` de `river_solve.py`. Si no lo está, escríbela. Dos comprobaciones: sin las opciones nuevas, todos los números son idénticos a los de antes; y con una sola persona copiada, sin nadie más y sin `near`, el plan gana lo mismo que la mejor respuesta a ella (`compare`), con un 1 % del bote de diferencia como mucho.

**Medida:** `river_solve.py`, con `--small-bet` si la apuesta pequeña pasó. 1,536 torneos y 400 finales por rival si no digo otra cosa, dos rivales a la vez con dos hilos cada uno. Los planes:

```
nuevo:      el de la sección 3, con la m de la lectura
congelado:  el de docs/ultima-ronda-calculada.md, tal cual (si su código está publicado)
techo:      como nuevo, con m = 0 y una sola persona copiada: la que de verdad tiene delante
engañado:   como nuevo, con m = 0.15 sea quien sea
```

**2b. El techo (media hora).** `normal`, `solo paga` y `tramposo`, con techo, nuevo y congelado. Si la media de las tres con «techo» no llega a +5, copiar más a la gente no da para tanto y esta parte se para aquí. Laboratorio: +9.0, +10.3 y +10.7.

**2c. Todos, con nuevo y congelado.** Los límites son para el nuevo:

| Contra | Espero | Para si |
|---|---|---|
| las nueve personas | media +6.6 ±1.3 | la media no llega a +3 o su margen toca el 0; o alguien baja de −0.5, como pide el plan congelado (el tramposo, con 800 finales) |
| 30 desconocidos flexibles, 3,072 torneos y 800 finales | +1.5 ±0.5 | menos de −0.5 |
| copias, también con «engañado» | C 3.8 ±0.7; engañado, 7.0 ±1.0 | C pasa de 6; engañado, de 10 |
| `rival-autojuego-promedio` | +5.3 ±3.6 | menos de −1 |
| `rival-autojuego-largo --alone`, 3,072 torneos y 800 finales | deja de ganar unas 13, como hoy (medido: 13.2 ±3.1) | deja de ganar menos de 8 |
| segundos del cálculo en el 5 % más lento | cerca de 1 (supuesto) | más de 1.5 |

Si falla uno, el nuevo se para y se escribe; si lo único que falla es alguna persona por debajo de −0.5, decide el dueño (al final, en «Cierre»). No hay plan de repuesto: en el laboratorio, subir el mínimo de m a 0.30 baja C solo 0.3, y bajar el 60 % a 40 no la mueve.

**Cuál se queda.** Si el nuevo pasa y el congelado también pasó su confirmación, se queda el nuevo solo si le gana por +1 o más, con el margen por encima de 0, en la media de dos números: las nueve personas y los 30 desconocidos. Laboratorio: +2.1 ±0.8 y +1.5 ±0.4; la media, +1.8 ±0.5. Si no llega, se queda el congelado, que es más simple y ya está hecho. Si el congelado falló o no se publicó, el nuevo se juzga solo con sus límites.

### Paso 3. El examen, una sola vez (hora y media)

Escribe **ahora**, y no antes, los desconocidos típicos (anexo B). Semilla 101 para jugadores y partidas. Se examina lo que haya pasado.

| Examen | Espero | No pasa si |
|---|---|---|
| apuesta pequeña contra típicos | +3.9 ±0.5 | menos de 0 |
| la última ronda que se queda, contra 30 típicos, 3,072 torneos y 800 finales | nueva +2.2 ±0.8; congelada, +1.0 ±0.6 | menos de −0.5 |
| la última ronda que se queda, contra cada una de las seis personas secretas (`selfplay/exam.py`, rama `examen`) | nadie lo ha medido | la media de las seis baja de 0, o alguna baja de −0.5 |
| la apuesta pequeña contra las seis, mezcladas (`coin_tricks.py --small-bet --exam`) | nadie lo ha medido | menos de 0 |
| el rival nuevo del punto 5 de la sección 1b, con `--target-river-policy` y `--target-small-bet` | 8 o menos | la norma de `docs/encargo-rival-con-alumna.md` |

Es también la única prueba contra alguien que aprende a pasar por gente. Si no pasa y llevaba la apuesta pequeña, se entrena otro sin ella, con la misma semilla: si ese gana 4 menos o más, la culpa es de la apuesta, y se quita.

**Con las seis personas secretas,** escrito antes de medir nada: tandas de 1,536 torneos y 600 finales por
persona, con las semillas 101, 102, 103 y 104. Con cada una se para cuando su margen llega a ±0.7, nunca por
el resultado, y como mucho a las cuatro tandas. Solo se mide el plan que se queda, con la apuesta pequeña
puesta. La apuesta pequeña, 20,000 torneos con la semilla 101.

La parte que no pasa se queda fuera, sin ajustar nada para repetir.

### Cierre

- Resultados en `entrenamiento/README.md`, `docs/ultima-ronda-calculada.md` y `docs/continuar.md`. El rival, con `guardar.sh <carpeta> rival-apuesta-minima "<mensaje>" --ligero`. Todas las pruebas y una PR.
- Para el dueño, la tabla de la sección 2 con los números de verdad. Si solo falla que alguna persona inventada baja de −0.5 frente a la red, no se arregla nada para repetir: se escribe cuál y cuánto, y decide él antes de gastar el protocolo congelado en la versión 2.
- **Nada entra en la app.** No toques `models/` ni el manifiesto. Si pasa y el dueño quiere, el encargo siguiente es llevarlo al bot: la apuesta pequeña como otra regla del manifiesto, igual que `absent_rule.rs`; la m de cada final en `crates/poker-river`, y la vigilancia en el 20 %. Después, contar cómo responde la gente de verdad a la apuesta pequeña: con 200 respuestas se sabe con ±6 puntos.

## 5. Qué cuesta

- **Por decisión, en una laptop.** La lectura y la apuesta pequeña, nada que se note. La última ronda, hoy, 0.5 segundos en las medidas y 0.7 en el código de la app (medido). Con la copia, de 0.1 a 0.2 más (supuesto). Es una vez por mano y sin tarjeta gráfica.
- **En la nube.** Paso 1, de media hora a hora y media. Paso 2, unas 2 horas. Paso 3, hora y media. En total unas 4 horas de máquina, de 3 a 5, que se pueden partir por pasos. Es una cuenta mía a partir de los tiempos del repositorio.

## 6. Qué garantiza de verdad la literatura

- **Restricted Nash response** (Johanson, Zinkevich y Bowling, 2007) es la idea de la copia: la mejor manera de aprovecharse de un modelo para un riesgo dado. Vale con dos jugadores, suma cero y un modelo cierto.
- **Data biased response** (Johanson y Bowling, 2009): fiarse más cuantos más datos hay. No promete nada si el modelo está mal.
- **Resolver un final sin regalar nada** (Burch y otros, 2014; Moravčík y otros, 2016; Brown y Sandholm, 2017): si el rival puede elegir su pareja, ninguna gana más que antes. Aquí el 60 % conocido renuncia a una parte de eso; por eso se mide C.
- **Berk** (1966): si quien tienes delante no está en la lista, la lectura acaba muy segura del que más se le parece. Segura no es acertada: de ahí el mínimo de 0.15.
- Con tres o más jugadores vivos y premios, nada de esto garantiza nada. Solo cuentan las medidas.

## 7. Qué no hacer

- Apostar más que el mínimo. En las mismas manos, con flexibles, 33, 50 y 75 % del bote dan +1.9, +1.2 y −0.2, y el mínimo +2.9; con gente rara, +1.2, −0.3 y −2.1, y el mínimo +2.5.
- Copiar más a la persona que más se parece (+1.1 con las nueve, nada con desconocidos) o leer también la mano que se juega (nada, salvo con estilos al azar).
- Añadir filas a la lectura o llevar la cuenta del corte persona por persona: no cambian nada que se note.
- Prohibir la apuesta pequeña con menos de 15 ciegas, con menos de 3 botes por detrás, en mesas muy unidas o de un solo palo, o con un proyecto propio. En todos esos casos gana: con las nueve personas, +1.2, +1.8, +1.4 y +0.2 por cada 100 manos; con flexibles, +0.7, +1.1, +1.0 y +0.2.
- Parar la apuesta pequeña a la primera subida y no a la segunda: con la gente cuesta 0.8 más, y solo ahorra 1.4 contra cinco castigadores a la vez.
- Esperar a haber visto a cada rival tres veces ante una apuesta: cuesta de 0.5 a 0.8 con la gente y con rivales fuertes solo ahorra 0.3 o 0.4.
- Mezclar manos fuertes en esa apuesta: cuesta 1.3 con la gente y solo ahorra 1.1 con quien la castiga.
- Entrenar otra red ahora: 40 millones de decisiones más la empeoraron, C de 13.7 a 17.6 (medido).
- Comparar dos grupos de mesas distintos para la apuesta pequeña: el margen sale el doble que con la moneda.

## Anexo A. La lectura

Código de referencia, comprobado. Pásalo a torch y al estilo del repositorio.

```python
from math import exp, log
# no entra, entra sin subir, sube | ante una subida: se retira, paga, resube | tras el flop: apuesta, se retira ante apuesta | va con todo
FUERTES = [(.665,.149,.186,.662,.230,.108,.285,.534,.046),  # promedio
           (.552,.270,.178,.538,.339,.123,.365,.276,.115),  # rival-autojuego-largo
           (.627,.136,.237,.645,.247,.108,.331,.326,.050),  # rival-promedio
           (.616,.147,.236,.702,.175,.124,.304,.444,.057),  # rival-1
           (.648,.096,.256,.642,.200,.158,.321,.296,.029)]  # rival-promedio-v2
GENTE = [(.505,.245,.250,.583,.354,.064,.320,.405,.027),    # normal
         (.542,.229,.229,.582,.351,.067,.287,.551,.029),    # se rinde
         (.685,.292,.023,.664,.328,.008,.336,.404,.020),    # solo paga
         (.525,.249,.226,.566,.384,.050,.292,.470,.035),    # farolero
         (.453,.064,.483,.573,.176,.251,.507,.232,.046)]    # loca

def leer(b):                                    # b: los ocho bytes de rival_read de un rival
    r = [x / 255 for x in b]
    h = round(15 * r[7] / (1 - r[7]))           # manos vistas
    k = lambda i, antes, n: min(n, max(0, (n + 6) * r[i] - 6 * antes))
    fr, la, fb = .37 * h, .95 * h, .35 * h      # veces que le tocó contestar, aproximadas
    en, ja = k(0, .30, h), k(6, .08, h)
    ra = min(en, k(1, .20, h))
    fo, re = k(3, .60, fr), k(2, .15, fr)
    if fo + re > fr:
        fo, re = fo * fr / (fo + re), re * fr / (fo + re)
    be, fd = k(4, .35, la), k(5, .45, fb)
    ln = lambda x: log(max(.02, x))
    def parecido(f):
        return ((h - en) * ln(f[0]) + (en - ra) * ln(f[1]) + ra * ln(f[2])
                + fo * ln(f[3]) + (fr - fo - re) * ln(f[4]) + re * ln(f[5])
                + be * ln(f[6]) + (la - be) * ln(1 - f[6])
                + fd * ln(f[7]) + (fb - fd) * ln(1 - f[7])
                + ja * ln(f[8]) + (h - ja) * ln(1 - f[8]))
    s, g = [parecido(f) for f in FUERTES], [parecido(f) for f in GENTE]
    t = max(s + g)
    S, G = sum(exp(x - t) for x in s) / 5, sum(exp(x - t) for x in g) / 5
    return .3 * S / (.3 * S + .7 * G)           # P
```

| `rival_read` | P | m | ¿Apuesta pequeña? |
|---|---:|---:|---|
| 77 51 38 153 89 115 20 0 (nadie visto) | 0.300 | 0.300 | sí |
| 126 61 16 138 82 100 5 146 | 0.026 | 0.150 | sí |
| 126 61 16 138 82 53 5 146 | 0.095 | 0.150 | no: se retira poco |
| 88 51 23 165 79 123 8 185 | 0.502 | 0.502 | no |
| 76 51 35 175 76 120 15 146 | 0.852 | 0.852 | no |
| 110 45 34 146 91 79 30 185 | 0.983 | 0.950 | no |

Para contar otra vez una fila, las primeras líneas de `leer` convierten los ocho números en veces (`en`, `ra`, `fo`, `re`, `be`, `fd`, `ja`) y ocasiones (`h`, `fr`, `la`, `fb`). Suma unas y otras entre todos los jugadores de esa clase y divide. En el laboratorio, contadas así, P cambia menos de 0.05.

## Anexo B. Los desconocidos

Cada uno tiene sus diales, sorteados una vez con `numpy.random.default_rng(semilla)`. Lo que ve, con `Look`: `m.ronda` = `street`, `m.subidas` = `raises`, `m.gratis` = `free`, `m.fichas` = `stack`, `m.caro` = `seen("call_share_of_stack") >= 0.35 * 255`, `m.gana` = `beats`, `m.varios` = quedan dos rivales o más, `m.lleva` = `leads`, `m.proyecto` = `draw`, `m.propia` = `own`, `m.x` = `bet`, `m.subio` = `raised`. Lo de sí o no vale 1 o 0.

`q` es la parte de manos iniciales peores que la suya. Sale de `look.worth`, uniendo con rectas estos puntos: (321, 0) (330, .036) (350, .090) (370, .202) (385, .288) (400, .379) (410, .434) (420, .477) (430, .531) (440, .566) (450, .584) (465, .633) (480, .677) (496, .721) (515, .748) (543, .821) (575, .890) (610, .922) (650, .953) (700, .982) (760, .986) (850, .995) (866, 1).

```python
sig = lambda x: 1 / (1 + exp(-max(-60, min(60, x))))
lo = lambda p: log(p / (1 - p))

def flexible(d, m, q):             # diez diales N(0,1) -> [se retira, pasa o paga, primer tamaño, bote, todo]
    V, R, F, B, A, T, Z, G, E, Y = d
    proyecto = m.proyecto and m.ronda < 3 and not m.propia
    if m.ronda == 0:
        v = sig(lo(.55) + .6 * V); r = v * sig(lo(.46) + .9 * R)
        sube = lambda p, ancho: sig((q - 1 + p) / ancho)
        no = 1 if m.gratis else 0
        o = [0.] * 5
        if m.subidas == 0 and m.fichas <= 10:
            o[4] = sube(min(.6, .75 * v), .05) * (.6 if m.gratis else 1); o[no] = 1 - o[4]
        elif m.subidas and m.caro:
            o[4] = sube(.12 + .22 * v, .04); o[0] = 1 - o[4]
        elif m.subidas == 0:
            o[2] = sube(r, .05); entra = 1 if m.gratis else max(o[2], sube(v, .05))
            o[1] = entra - o[2]; o[0] = 1 - entra
        else:
            una = m.subidas == 1
            o[3] = sube((.28 if una else .12) * r + .01, .03)
            entra = max(o[3], sube((.80 if una else .30) * v, .05))
            o[1] = entra - o[3]; o[0] = 1 - entra
        ruido = [0, .014, .006, 0, 0] if m.gratis else [.010, .008, 0, 0, .002]
    elif m.gratis:
        g = sig((m.gana - .64) / .04)
        valor = sig(lo(.72) + .8 * A - .2 * m.varios)
        farol = sig(lo(.13) + B + Y * (m.ronda == 3) + 1.2 * m.lleva + .6 * proyecto - .7 * m.varios)
        if m.ronda == 3 and m.gana >= .45: farol *= .35
        a = g * valor + (1 - g) * farol
        grande = sig(lo(.25) + Z + .9 * (m.gana >= .85))
        o = [0, 1 - a, a * (1 - grande), a * grande, 0]; ruido = [0, .012, .004, .004, 0]
    else:
        i, mas = m.ronda - 1, m.subidas > 1
        base = (lo((.12, .25, .38)[i]) + .45 * G if m.propia else lo(.15) if proyecto
                else lo((.60, .68, .76)[i]) - .45 * G)
        f = sig(base + max(0, 1 + .7 * E) * log(max(.15, m.x) / .5) + .9 * F + .6 * mas)
        t = sig((m.gana - .86) / .02)
        a = t * sig(T - 1.2 * mas) + (1 - t) * (0 if m.propia else sig(lo(.03) + B - mas))
        o = [(1 - a) * (1 - t) * f, 0, 0, a, 0]; o[1] = 1 - a - o[0]; ruido = [.008, .008, 0, .004, 0]
    return [.98 * x + y for x, y in zip(o, ruido)]

def tipica(d, m, q):               # solo en el Paso 3 -> [se retira, pasa o paga, 1/2, 3/4, bote, todo]
    V, R, F, B, A, k = d           # N(0,1) por: V .5, R .8, F 1, B 1, A .8; y k = exp(.5 · N)
    mejor = lambda p: q >= 1 - p
    no = 1 if m.gratis else 0; o = [0.] * 6
    if m.ronda == 0:
        if m.subidas == 0 and m.fichas <= 10: o[5 if mejor(sig(lo(.281) + V)) else no] = 1
        elif m.subidas and m.caro: o[5 if mejor(sig(lo(.184) + V)) else 0] = 1
        elif m.subidas == 0: o[3 if mejor(sig(lo(.324) + V + R)) else 1 if mejor(sig(lo(.566) + V)) else no] = 1
        else:
            precio = min(.5, max(.08, m.x / (1 + 2 * m.x)))
            paga = mejor(sig(lo(.184) + V + k * log(.30 / precio)))
            if m.subidas == 1: paga = paga or mejor(sig(lo(.469) + V + k * log(.33 / precio)))
            o[4 if m.subidas == 1 and mejor(sig(lo(.083) + V + R)) else 1 if paga else 0] = 1
    elif m.gratis:
        o[2] = sig(lo(.80) + A) if m.gana >= (.60 if m.lleva else .65) else sig(lo(.35 if m.lleva else .12) + B); o[1] = 1 - o[2]
    elif m.gana >= .85:
        o[4] = .5 if m.subidas == 1 and not m.subio else 0; o[1] = 1 - o[4]
    else:
        i = m.ronda - 1
        p = (.10, .22, .36)[i] if m.propia else .15 if m.proyecto and i < 2 else (.58, .68, .80)[i]
        o[0] = sig(lo(p) + k * log(max(.2, m.x) / .5) + F); o[1] = 1 - o[0]
    return o
```

El primer tamaño de la flexible es el 75 % antes del flop y medio bote después. Cada tamaño se juega con `look.size()`. Personas y desconocidos juegan con `odd_sizes=0.5`.

- **Pesimista:** la flexible, pero ante la primera apuesta de una ronda, en el flop o en el turn, y de 0.36 botes como mucho, se retira la mitad y sube el doble; lo demás lo paga.
- **Castigador:** la flexible, pero a la apuesta mínima del bot, en el flop o en el turn, siempre sube un bote, con lo que tenga. Es el que mide el corte.
- **Saltones:** la red del bot, pero a las mismas apuestas que el pesimista siempre sube un bote.

Valores para las pruebas, con todos los diales a 0 (y k = 1) salvo lo que se dice:

| Situación | Flexible | Típica |
|---|---|---|
| preflop, 40 ciegas, nadie ha subido, q .60 | .056 .892 .049 0 .002 | paga |
| preflop, una subida, x 1.5, q .60 | .314 .684 0 0 .002 | paga |
| flop gratis, lleva la iniciativa, gana .50, un rival | 0 .656 .256 .088 0 | medio bote .35 |
| flop, una apuesta de .25, pareja propia, gana .55 | .071 .925 0 .004 0 | se retira .053 |
| última ronda, apuesta de 1 bote, nada, gana .30 | con F=1 G=−1 E=1: .935 .031 0 .033 0 | con F=1 k=1.5: se retira .969 |

## Anexo C. Dónde tocar

| Archivo | Cambio |
|---|---|
| `training/pokerlab_training/selfplay/reads.py` (nuevo) | P y m por fila; dónde vale la apuesta pequeña; `small_bet(player)`, el bot con ella |
| `training/pokerlab_training/selfplay/strangers.py` (nuevo) | los desconocidos del anexo B |
| `training/tools/coin_tricks.py` | `--small-bet`: solo ese truco, y `--cut N`, el corte (1 aquí; 0, sin él). Quién se sienta: `--strangers flexible`, `pesimista` o `castigador`, `--rival NOMBRE=RUTA`, `--raisers`, `--styles` (`RANDOM_STYLE` en los cinco asientos), `--people` (nueve mesas de cinco personas seguidas). `--without FILA` quita una fila de la lectura. Imprime la parte con P ≤ 0.30 |
| `crates/poker-policy/src/memory.rs`, `crates/poker-sim` y `simulator.py` | la cuenta del corte en `SeatTally`, y la del que va a hablar en cada decisión, junto a `blinds` |
| `training/pokerlab_training/selfplay/people.py` | las dos personas que faltan por copiar, en un diccionario aparte. Saca a una función la mitad loca de `changes`; la que casi no se retira es `_bets_before_the_flop`, `_bets_first` y `_answers_bets(rules, 1/3)`. `PEOPLE` no cambia |
| `training/pokerlab_training/selfplay/river_solve.py` | m en cada final, `--small-bet`, `--strangers`, y los planes «techo» y «engañado» |
| `training/pokerlab_training/selfplay/train.py` | `target_small_bet`, igual que `target_river_rule` (`ABOUT_TARGET`, `_seat_target`), con el corte a la segunda subida, como jugará de verdad; da `--target-small-bet` a `rival.sh` |
| `training/tests/test_selfplay.py` y el final de `crates/poker-river/src/solve.rs` | los valores de los anexos, la apuesta pequeña nunca es ilegal, y las dos comprobaciones de 2a |

**En `river_solve.py`:**

- La mezcla ya no es una para todos: se hace en cada final, dentro de `finish`. P sale de la primera fila que pide el bot (código 0) en la última ronda; el rival es el único con `rival_live`.
- Las copias del bot se miden como un rival más, `--rival "copias=<la misma ruta>" --rivers 0`: así el bot es siempre el código 0.
- `--strangers` son 30 jugadores con códigos del 1 al 30 en seis mesas, (0, 5k+1, …, 5k+5). Entran como **una** manera de jugar en la que cada código contesta por el suyo. `lines` y el partido leen solo la mesa 0: suma las seis.
- En `coin_tricks.py`, la mesa es (0, 1, 2, 3, 4, 5) y el desconocido es el número 5·mesa + código − 1: 15,360 distintos.
- La apuesta pequeña envuelve al bot (`bot = small_bet(bot)`); con eso las manos que lleva a la última ronda salen exactas. Aquí va sin el corte: con la gente quita solo de 2 a 9 de cada 100 apuestas pequeñas.

**Solo si la copia de gente no está publicada.** `Plan` gana dos campos, en `solve.rs`, `crates/poker-sim/src/ffi.rs` y `simulator.py`: `copied`, qué maneras de la mezcla se copian (una máscara de bits en `river_solve`), y `near`. La versión de la interfaz sube uno. Las maneras copiadas contestan toda la ronda (`whole=True`). La mezcla de cada final es 0.95·m las manos del bot, 0.05·m cualquiera y (1−m)/4 cada persona, con `known=0.6`; con m = 0.15, 0.1425, 0.0075 y 0.2125. En `work_out`:

```
antes de las vueltas:
  fijo = líneas a cero, tantas como solver.reach
  para cada manera copiada w con parte s > 0:
    parte = líneas a cero
    parte[otro] = known · s · range(w, otro) / deals
    para cada momento del otro, de arriba abajo, y cada jugada suya:
      parte[2 + jugada] = parte[momento.above[otro]] · lo que hace w ahí con cada pareja
      (lo que haga fuera del árbol cuenta como pasar o pagar)
    fijo += parte
en cada vuelta, justo después de solver.spread(otro, …):
  solver.reach += fijo
al aprender el bot, a lo que vale cada jugada suya con cada pareja se le resta:
  near · bote · −ln(max(0.01, lo que hace la red ahí)) · (peso de las manos del otro que no chocan con esa pareja)
```

`bring` usa solo la parte no copiada de la mezcla; `deals` la cuenta entera. `spread` reescribe esas líneas en cada vuelta, así que nada se acumula. Lo que resta `near` es solo para elegir: no cuenta en lo que se mide.

Las manos que trae una persona copiada salen de toda la mano, sin fiarse del todo. Antes de la última ronda, sus jugadas se juntan en cuatro grupos: retirarse, pasar o pagar, subir (acciones 2 a 8) e ir con todo. Cada grupo legal vale 0.9 veces su probabilidad más 0.1 repartido por igual entre los grupos legales; dentro de «subir», por igual entre los tamaños legales. Si retirarse vale 0.20, pagar 0.50, tres tamaños 0.10, 0.10 y 0.05, e ir con todo 0.05, quedan 0.205, 0.475, 0.0833 cada tamaño y 0.070. En la última ronda juega exactamente como es.
