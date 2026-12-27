# Calcular la última ronda en vez de preguntarle a la red

El bot juega con su red hasta la última ronda y ahí, contra un solo rival, calcula. El código ya
está en el bot de la app, apagado: aquí se mide si vale la pena, con las cuentas de
`docs/ultima-ronda-exacta.md`.

**Cierra el hueco, pero contra gente que juega mal gana menos.** A `promedio` se le pueden ganar en
la última ronda 19.9 ciegas por cada 100 manos (±1.1), un 28.7 % de una entrada por torneo. Si
calcula, **1.4 (±0.3), un 1.9 %**, y gana más que su red contra los cuatro rivales guardados. Contra
las nueve personas inventadas gana **menos que su red: de 3.3 a 24.7 por cada 100 manos**. El
límite era 0.5: no se pone en el bot sin arreglar eso.

**Si copia a la gente, se arregla:** con `autojuego-promedio` gana más que la red contra las nueve,
2.3 (±0.2) de media, y se le pueden ganar 3.7 (±0.4). De las normas que se escribieron antes de
medirlo falla una, por poco (más abajo, «Lo que salió»). **Por eso se queda otro plan,** que además
mira lo fuerte que parece cada rival y pasa todas las suyas: «Reconocer a cada rival», en
`docs/continuar.md`.

## Cómo calcula

- **Se enfrenta a sí mismo 400 veces.** En cada vuelta, cada mano se acerca a lo que le habría ido
  mejor (CFR). Lo hace una vez, al empezar la ronda, y sigue ese plan hasta el final de la mano.
- **No regala nada a quien no conoce.** Jugar perfecto contra unas manos deja un hueco para quien
  traiga otras: así se hundió la regla ampliada (v2). Por eso el rival del cálculo es doble. El 35 %
  de las veces trae las manos que traería el bot (el 95 %) o cualquiera (el 5 %). El resto elige la
  pareja con la que más saca de más, y si ninguna mejora lo que hoy le gana a la red, no juega. De
  ese resto, un 5 % trae siempre una pareja al azar.
- **Con vigilancia.** Después se calcula lo que puede ganar cada pareja del rival. Si alguna gana
  más que hoy, y la diferencia pasa del 1 % del bote, esa ronda la juega la red. Pasa menos del 1 %
  de las veces contra los rivales entrenados, y hasta el 1.4 % contra gente inventada.
- **Tarda medio segundo en un hilo** (1.1 en el 5 % más lento), con la máquina ocupada: 0.16 en
  preguntarle a la red por todas las manos y 0.37 en calcular. Ocupa unos 20 MB, 55 como mucho.

El rival del cálculo tiene los ocho tamaños en las dos primeras apuestas de la ronda; después, solo
ir con todo. El bot, 33, 75, 150 % del bote y todo. Lo que alguien haga fuera de ese árbol vale aquí
como pasar o pagar: como mucho, el 0.2 % de las veces.

## Contra quién

`promedio` contra cinco copias de cada uno: 1,536 torneos y 400 finales sorteados en cada fila.
Ciegas por cada 100 manos del bot. La primera columna es lo que sacarían de más los cinco rivales
juntos si jugaran perfecto la última ronda. Los números son sin la vigilancia.

| Rival | Se le puede ganar de más al bot | Si el bot calcula, eso baja | El bot gana más que con su red | En % de una entrada |
|---|---:|---:|---:|---:|
| él mismo | 19.9 ±1.1 | 18.3 ±1.1 | +0.8 ±0.2 | +1.1 ±0.3 |
| el bot de la app | 19.0 ±1.7 | 18.6 ±1.8 | +1.8 ±0.8 | +2.5 ±1.1 |
| `rival-promedio-con-regla` | 19.1 ±1.8 | 17.5 ±1.6 | +2.8 ±1.2 | +3.1 ±1.8 |
| `rival-1` | 21.7 ±2.1 | 21.7 ±1.9 | **+7.8 ±1.8** | +9.6 ±2.5 |
| `rival-promedio-v2` | 28.9 ±2.7 | 28.8 ±2.3 | **+7.9 ±2.2** | +11.8 ±3.5 |

- A los rivales entrenados ya no les serviría jugar perfecto esa ronda: ganarían lo mismo que hoy,
  o como mucho 1.5 más.
- `rival-promedio-v2` se entrenó para ganarle a `promedio`, y en esos torneos le gana 3.8 (±3.7).
  Calcular solo la última ronda vale el doble.
- La vigilancia casi no cambia nada: contra `rival-1` gana +7.4 en vez de +7.8, y a sí mismo le
  siguen ganando 1.4.
- La fila de `rival-1`, repetida con otra semilla y otros 400 finales, da +8.0 (±1.6); las dos
  juntas, +7.9 (±1.2). Otro programa, hecho aparte, midió +4.6 (±1.9) con 303 finales, y no se sabe
  por qué.
- Si calculan los dos, cada uno gana +0.19 (±0.07), y con ningún número de jugadores vivos pierden.

## Contra el rival que más gana ahí

`rival-autojuego-largo` se entrenó contra la última versión del autojuego largo y vive de esa ronda:
llega con manos raras y lo cobra yendo con todo. Aquí juega él solo contra cinco bots, como se
entrenó, y todo va por cada 100 manos suyas. La primera columna es de 10,000 torneos; la segunda, de
800 finales sorteados de otros 3,072.

| Red | Le gana hoy | Deja de ganar si el bot calcula | Le queda |
|---|---:|---:|---:|
| `autojuego-largo`, la última versión | 30.6 ±2.1 | **27.6 ±3.4** | 3 ±4 |
| `autojuego-promedio` | 16.3 ±2.2 | **13.2 ±3.1** | 3 ±4 |

- **Desaparece casi todo,** sin que el cálculo sepa quién es. Añadirle los otros ocho rivales
  guardados a las manos conocidas (60/30/10) da lo mismo: deja de ganar 27.0 (±3.5) y 13.4 (±3.1).
- En % de una entrada por torneo, deja de ganar 30.9 (±4.0) y 15.9 (±3.3).
- Es un rival que aprendió contra bots que no calculan. Uno nuevo, entrenado contra el que calcula,
  buscará otro hueco, y solo entonces se sabrá cuánto queda.

## Contra gente inventada

Las personas de `people.py`, que juegan peor que el bot: cinco iguales a la vez, 1,536 torneos y 400
finales por fila. **Pierde contra las nueve** más de lo permitido (0.5 por cada 100 manos).

- **Normal:** entra en el 43 % de las manos, sube la mitad de ellas y casi siempre paga con una
  pareja. Es la única ajustada a promedios públicos, y sube cerca del doble que esa gente.
- **Se rinde:** sin pareja ni proyecto se retira, y no farolea si no subió antes.
- **Solo paga:** antes del flop solo iguala y luego es la normal. Entra en menos manos que ella:
  30 %.
- **Farolero:** en la última ronda apuesta un bote y medio con lo mejor y con casi todo lo peor.
  **Sin faroles**, solo con lo mejor.
- **Cambia:** normal 25 manos; después apuesta casi siempre y se retira la mitad de veces.
- **No suelta una pareja:** nunca se retira si tiene una.
- **Líder que aprieta:** cuando tiene más fichas que nadie, apuesta y sube a todos.
- **Tramposo:** esconde sus buenas manos y sube al final.

Estas personas pagan con nada el 30 % de las veces, sea cual sea la apuesta: más que la gente real.

| Persona | El bot le gana con su red | Calculando, gana de más | En % de una entrada |
|---|---:|---:|---:|
| normal | +59.8 ±4.8 | **−6.7 ±1.3** | −8.0 ±1.5 |
| se rinde | +42.6 ±3.7 | **−3.3 ±0.8** | −4.3 ±1.2 |
| solo paga | +56.9 ±4.1 | **−6.4 ±1.3** | −8.8 ±1.9 |
| farolero | +58.4 ±4.7 | **−6.4 ±1.3** | −7.7 ±1.8 |
| farolero sin faroles | +55.5 ±4.5 | **−5.2 ±1.3** | −6.6 ±1.5 |
| cambia | +81.3 ±6.0 | **−6.8 ±1.3** | −4.9 ±1.0 |
| no suelta una pareja | +106.3 ±7.0 | **−24.7 ±4.6** | −20.7 ±3.6 |
| líder que aprieta | +59.0 ±4.9 | **−3.8 ±0.8** | −3.9 ±0.8 |
| tramposo | +45.6 ±4.1 | **−4.6 ±1.4** | −6.2 ±2.2 |

Las sigue ganando a todas, y por mucho: lo que se pierde es una parte. Pero es algo que hoy gana.

- **Por qué.** El cálculo busca que nadie le gane, no aprovechar los errores: supone que el otro
  trae las manos del bot y que las juega lo mejor posible. La red aprendió contra jugadores que se
  equivocan.
- **Lo que gana en seguridad también cuenta.** Si esas mismas personas jugaran perfecto la última
  ronda, a la red le ganarían entre 26 y 80 ciegas más por cada 100 manos, y al que calcula, entre 8
  y 20.
- **Lo siguiente:** que en el cálculo una parte del rival juegue como la gente, con sus errores, sin
  quitar el límite que protege de los demás.

## El plan que copia a la gente, congelado antes de medirlo

Escrito el 25 de diciembre de 2026 **antes de confirmarlo**, para no elegir después de ver el
resultado. Su código llegó después y está apagado (más abajo, «En el código del bot»).

Una parte del rival del cálculo ya no juega perfecto: hace lo que haría la gente, con sus errores.
El bot no sabe a quién tiene delante. Se fija en lo que ese jugador ha hecho en el torneo y en la
mano, y copia más a quien más se le parece.

```text
known=0.075 copied=5.5/17 near=0.02 exit=0 least=0 plays=3-5-7-9 iterations=400
mixture=95/0/5 among=cualquiera+normal+se_rinde+solo_paga+farolero+cambia
remembers=1 recognised=1
```

- **El rival del cálculo es varios a la vez.** De cada 100 veces, 7.5 trae las manos que traería el
  bot y las juega perfecto; 5.5 juega como la red; 17, como una de las personas que conoce, y las
  otras 70 elige su mejor pareja. Esas 70 ponen el límite: ninguna pareja debe ganar más que hoy.
- **Conoce a cinco personas** de `people.py` (normal, se rinde, solo paga, farolero y cambia) y a
  300 sorteadas, de las que cuentan las 12 más parecidas a quien está delante. No conoce a farolero
  sin faroles, no suelta una pareja, líder que aprieta ni tramposo: son la prueba. Tramposo, menos
  que los demás: a las 300 se les añadió gente tímida después de verlo a él.
- **Separarse de la red cuesta** (`near`), para cambiar solo lo que vale la pena. Una jugada que
  ella hace la mitad de las veces cuesta 0.014 botes; el 10 %, 0.05, y el 1 % o menos, 0.09. Es
  solo para elegir: nadie gana ni pierde esas fichas.

**Cómo se eligió.** Con `promedio`, la semilla 1 y 200 finales por fila. La regla se escribió
antes: entre los planes a los que se les gana 5 o menos, y en los que ninguna pareja pasa de su
límite en más del 1 % de los finales, el que más gane de media a las nueve personas. Aquí no se mira
el límite de −0.5: con 200 finales el margen no da para eso. Ciegas por cada 100 manos, sin la
vigilancia. Menos en la primera fila y la última, lo que el bot gana más que con su red:

| Rival | 6 y 14 | 6 y 14, cerca 0.02 | 5.5 y 17 | **5.5 y 17, cerca 0.02** |
|---|---:|---:|---:|---:|
| *Lo que se le puede ganar al bot* | 4.0 ±0.5 | 3.9 ±0.5 | 5.0 ±0.6 | **4.8 ±0.6** |
| él mismo | +5.5 ±0.7 | +4.9 ±0.7 | +6.0 ±0.8 | **+5.4 ±0.8** |
| normal | +3.5 ±1.2 | +3.1 ±1.1 | +4.3 ±1.2 | **+3.8 ±1.1** |
| se rinde | +3.3 ±1.3 | +2.9 ±1.2 | +3.8 ±1.3 | **+3.4 ±1.2** |
| solo paga | +6.3 ±1.6 | +5.4 ±1.6 | +7.3 ±1.6 | **+6.5 ±1.6** |
| farolero | +2.4 ±1.3 | +2.3 ±1.2 | +3.3 ±1.3 | **+3.2 ±1.3** |
| farolero sin faroles | +1.5 ±1.2 | +1.0 ±1.1 | +2.0 ±1.3 | **+1.4 ±1.2** |
| cambia | +4.5 ±1.2 | +4.0 ±1.1 | +5.3 ±1.2 | **+4.9 ±1.1** |
| no suelta una pareja | −1.3 ±4.6 | +1.3 ±4.0 | +0.5 ±4.4 | **+3.4 ±3.8** |
| líder que aprieta | +2.2 ±0.8 | +2.4 ±0.7 | +2.7 ±0.8 | **+2.7 ±0.7** |
| tramposo | +0.1 ±1.6 | +0.6 ±1.4 | +0.1 ±1.6 | **+0.6 ±1.4** |
| *Media de las nueve personas* | +2.5 ±0.7 | +2.6 ±0.6 | +3.3 ±0.6 | **+3.3 ±0.6** |
| *Finales en que alguna pareja pasa de su límite* | 0.6 % | 0.6 % | 2.0 % | **0.6 %** |

- El nombre es lo que copia a la red y lo que copia a la gente; «cerca» es `near`. La última fila
  es la de la persona con la que más pasa.
- **«5.5 y 17» no cuenta:** con «se rinde», alguna pareja pasa de su límite en el 2.0 % de los
  finales; con `near`, en ninguno. Si contara, tampoco saldría: gana 3.27 de media, y el elegido,
  3.33.
- Las personas no son las de la tabla de arriba: ahora pagan menos cuando no tienen nada, como dicen
  los promedios públicos, y nadie tira antes del flop lo que casi no cuesta.
- Copiar menos a quien juega como el propio bot (`spares`) baja lo que se le puede ganar de 3.9 a
  2.0, pero gana menos a todas las personas. Además no quita el hueco: quien sepa cómo juega el bot
  puede parecer otro hasta la última ronda. Fuera.

**Cómo se confirma, una sola vez.** Con `autojuego-promedio`, que será la red de la versión 2, y
finales nuevos: tandas de 1,536 torneos y 600 finales con las semillas 2, 3, 4… En los mismos
finales se mide el plan de hoy, el que no copia, solo para comparar.

- **Cada una de las nueve personas** tiene que quedar en −0.5 o más, con un margen de ±0.7 como
  mucho (±1.5 con «no suelta una pareja»). Si no llega, otra tanda. Se para por el margen, nunca por
  el resultado.
- **Al bot se le gana 5 o menos** si el otro juega perfecto la última ronda (una tanda).
- **Contra los cuatro rivales guardados** sigue ganando más que su red (una tanda con cada uno), y
  ninguna pareja pasa de su límite en más del 1 % de los finales.
- **Si falla con alguien no se prueba otro plan:** se escriben las cifras y se decide.
- Después, un examen con seis personas nuevas que no ha visto quien hizo el plan.

### Lo que salió

Medido entre el 25 y el 26 de diciembre de 2026. **Cumple todas las normas menos una.** Ciegas por
cada 100 manos, sin la vigilancia; las tandas son las que hicieron falta para llegar al margen.

| Rival | Finales | El bot le gana con su red | Calculando sin copiar, gana de más | Copiando, gana de más | En % de una entrada | Alguna pareja pasa de su límite |
|---|---:|---:|---:|---:|---:|---:|
| normal | 1,200 | +55.1 ±3.1 | −3.2 ±0.5 | **+3.1 ±0.5** | +4.5 ±0.8 | 0.00 % |
| se rinde | 600 | +40.4 ±3.9 | −2.8 ±0.8 | **+1.9 ±0.6** | +3.2 ±0.8 | 0.14 % |
| solo paga | 1,200 | +72.8 ±3.8 | −6.0 ±0.7 | **+5.3 ±0.5** | +7.4 ±1.0 | 0.06 % |
| farolero | 600 | +55.4 ±4.3 | −3.7 ±0.8 | **+3.1 ±0.7** | +5.8 ±1.3 | 0.26 % |
| farolero sin faroles | 600 | +52.4 ±4.3 | −3.7 ±0.6 | **+0.35 ±0.50** | +0.1 ±0.8 | 0.23 % |
| cambia | 1,200 | +68.8 ±3.7 | −3.3 ±0.6 | **+4.1 ±0.5** | +3.8 ±0.6 | 0.54 % |
| no suelta una pareja | 1,200 | +96.9 ±4.7 | −20.8 ±2.2 | **+1.5 ±1.4** | +1.3 ±1.4 | 0.08 % |
| líder que aprieta | 600 | +58.4 ±4.4 | −3.0 ±0.6 | **+1.1 ±0.3** | +1.4 ±0.5 | 0.08 % |
| tramposo | 1,200 | +47.0 ±3.2 | −3.9 ±0.9 | **+0.37 ±0.62** | +1.7 ±1.1 | 0.04 % |
| *Media de las nueve personas* | | | −5.6 ±0.3 | **+2.3 ±0.2** | +3.2 ±0.3 | |
| el bot de la app | 600 | +0.2 ±2.8 | +0.7 ±0.6 | **+3.7 ±0.7** | +5.2 ±1.1 | 0.26 % |
| `rival-promedio-con-regla` | 600 | +0.8 ±2.8 | +2.3 ±0.8 | **+3.6 ±0.9** | +5.6 ±1.6 | 0.17 % |
| `rival-1` | 600 | −1.5 ±2.7 | +5.0 ±1.0 | **+9.7 ±1.4** | +14.2 ±2.2 | 0.26 % |
| `rival-promedio-v2` | 600 | −3.5 ±3.9 | +4.4 ±1.4 | **+6.3 ±1.5** | +8.6 ±2.2 | **1.46 %** |

- **Cumple con las nueve personas.** Ninguna baja de −0.5: con la que menos, +0.35 (±0.50). El
  cálculo que no copia gana menos que la red contra todas.
- **Cumple con lo que se le puede ganar:** 3.7 (±0.4) por cada 100 manos si el otro juega perfecto
  la última ronda; el máximo era 5. A la red sola, 13.0 (±0.7), y al cálculo que no copia, 1.0
  (±0.1).
- **Cumple con los cuatro rivales guardados:** gana a todos más que la red.
- **No cumple una cosa.** Contra `rival-promedio-v2` alguna pareja pasa de su límite en el 1.46 % de
  los finales, y el máximo era el 1 %. Son 4 finales de 600, pocos para saber si de verdad pasa del
  1 %. En esos juega la red, y nadie se lleva nada: con la vigilancia gana +6.3, lo mismo. Contra
  los demás pasa en el 0.54 % como mucho.
- **La norma se escribió antes y no se cambia.** Después se midió otro plan, con sus propios límites
  escritos antes. Los pasó, y falló el examen con las seis personas nuevas: les gana 0.5 (±0.2)
  menos que la red, de media («Reconocer a cada rival», en `docs/continuar.md`). Este no se ha
  examinado.
- Contra copias suyas gana +3.5 (±0.3) y, si las dos calculan, +0.18 (±0.05): copiar a la gente no
  le regala nada a quien juega igual. El cálculo tarda 0.6 segundos en un hilo en el 5 % más lento.
- El código que copia ya está en el bot, apagado: más abajo, «En el código del bot».

## Lo que se probó

120 finales de `promedio` contra sí mismo (la red: 20.7 ±2.0). «Obligadas» es la parte de las veces
en que el rival del cálculo trae las manos conocidas (aquí el 60 % del bot, el 30 % de seis rivales
guardados y el 10 % cualquiera); «se escapa», las veces que una pareja gana más que hoy y pasa del
1 % del bote.

| Obligadas | Las demás parejas | Se le gana | Gana más que la red | Se escapa | La que más, en % del bote |
|---:|---|---:|---:|---:|---:|
| 0 % | solo cuenta la que más gana | 6.5 ±0.9 | −1.1 ±0.5 | 0.4 % | +1.8 |
| 10 % | igual | 4.9 ±0.8 | −0.6 ±0.5 | 0 % | +0.2 |
| 20 % | igual | 4.4 ±0.8 | −0.4 ±0.5 | 0 % | +0.3 |
| 20 % | pueden no jugar | 2.6 ±0.6 | +0.5 ±0.5 | 0 % | +0.3 |
| 20 % | igual, pero sin mirar las que casi nadie trae | 2.4 ±0.5 | +0.6 ±0.5 | **8.8 %** | +12 |
| **35 %** | pueden no jugar | 2.3 ±0.5 | +0.7 ±0.5 | 0 % | +0.7 |
| 50 % | pueden no jugar | 2.1 ±0.5 | +0.8 ±0.5 | 1.1 % | +4.6 |
| 100 % | no cuentan | 0.7 ±0.3 | +1.7 ±0.6 | **49 %** | +245 |

La última fila es el aviso: la que mejor sale contra manos conocidas deja un hueco en la mitad de
las rondas. Otro aviso: hay que vigilar **todas** las parejas (`least=0`). Con `least=0.01`, que no
mira las que casi nadie trae, se escapan: así salieron primero las filas de 0, 10 y 20 %, del 4 al
6 % de las veces. Que puedan no jugar no protege más: sirve para perder menos. Con el 35 %, y 200
vueltas si no se dice otra cosa:

- **Vueltas:** 100 dan 2.9; 200, 2.3; 400, 2.0. El tiempo crece igual que las vueltas.
- **Tamaños del bot:** con los ocho, 2.3; con 33, 75, 150 % y todo, o con 50, 100, 200 % y todo,
  también 2.3 y en la mitad de tiempo.
- **Manos conocidas:** el 60 % del bot, el 30 % de seis rivales guardados y el 10 % cualquiera dan
  2.3; 95/0/5, 2.0; 40/40/20, 2.5. Con 400 finales y 400 vueltas, 95/0/5 da 1.4 (±0.3) y 60/30/10,
  1.6 (±0.3): un empate, y la primera solo necesita la red del propio bot.

## Cómo repetirlo

```bash
source scripts/training-linux.sh
python -m pokerlab_training.selfplay.river_solve entrenamiento/promedio/checkpoint.pt \
  --plan "elegida: known=0.35 exit=0 least=0 plays=3-5-7-9 iterations=400 mixture=95/0/5" \
  --tournaments 1536 --rivers 400 --rival "bot=entrenamiento/bot/checkpoint.pt" \
  --person "solo paga" --json calculada.json
```

Unos siete minutos por rival con dos hilos. Con `--alone`, cada `--rival` juega solo contra cinco
bots y se dice cuánto deja de ganar. `river_solve.py --help` explica los planes, y
`crates/poker-river/src/solve.rs`, el cálculo.

Para el plan que copia hay que saber antes lo que suele hacer cada persona contra ese bot:

```bash
python -m pokerlab_training.selfplay.recognise entrenamiento/autojuego-promedio/checkpoint.pt \
  --person normal --person "se rinde" --person "solo paga" --person farolero --person cambia \
  --crowd 300 --json habituales.json
python -m pokerlab_training.selfplay.river_solve entrenamiento/autojuego-promedio/checkpoint.pt \
  --plan "copia: known=0.075 copied=5.5/17 near=0.02 exit=0 least=0 plays=3-5-7-9 iterations=400 mixture=95/0/5 among=cualquiera+normal+se_rinde+solo_paga+farolero+cambia remembers=1 recognised=1" \
  --known-person normal --known-person "se rinde" --known-person "solo paga" \
  --known-person farolero --known-person cambia --crowd 300 --nearest 12 --usual habituales.json \
  --tournaments 1536 --rivers 0 --rival-rivers 600 --person tramposo --json copiada.json
```

## En el código del bot

`crates/poker-river` hace en la app lo mismo que `river_solve.py` en las medidas. **Está apagado:**
lo enciende `river_plan` en el manifiesto del bot, con los números del plan, y el de hoy no lo trae.
Lo escribe `export --river-plan`, con el mismo plan que `--plan`, pero sin nombre.

- **Juega lo que se midió.** En 20 torneos guardados hay 494 jugadas de la última ronda: 428 son la
  primera del bot en un final, y 66, las siguientes. La probabilidad que más cambia entre los dos
  programas lo hace en 0.9 puntos de media, y en la mitad de las jugadas en menos de 0.1. Es el
  redondeo de la red, que el cálculo agranda: cambiarla en una millonésima ya mueve lo mismo. En una
  de las 494, la vigilancia cae del otro lado del 1 %.
- **Solo mira lo público:** lo que ve su asiento, lo que recuerda de la mesa y, al final, sus dos
  cartas. El plan sirve para todas las que podría tener. Una prueba cambia las cartas que nadie
  enseñó y la jugada es la misma.
- **Vale para cualquier apuesta.** Si le apuestan un tamaño que no está en el árbol y todavía no ha
  jugado en esa ronda, calcula con ese tamaño dentro. Si ya jugó, vuelve a calcular desde ahí: cada
  uno tiene las manos que le deja la primera solución, y ninguna pareja del rival debería ganar más
  que en ella. **Ahí queda un límite conocido:** a partir de la tercera subida, el árbol solo tiene
  ir con todo, y esa segunda solución no lleva la vigilancia del 1 %. Lo que gana con eso un rival
  que lo sepa todo está medido abajo.
- **El tope está en trabajo, no en segundos.** Si hay que preguntarle a la red por más de 80,000
  jugadas, esa ronda la juega la red. En 386 finales de una prueba con `autojuego-promedio` hicieron
  falta 16,000 en la mitad de ellos, y 41,000 en el que más. El árbol llega a unas 500 decisiones, y
  las vueltas las pone el plan. Así la jugada no depende de lo rápida que sea la computadora. En
  otro procesador sí puede cambiar un poco, porque ahí la red puede dar una millonésima distinta. La
  primera jugada de la ronda tarda 0.7 segundos (de 0.4 a 1.3, con la máquina ocupada); las
  siguientes, casi nada. La app lleva además un reloj de 3 segundos, por si la computadora es mucho
  más lenta. El evaluador del protocolo congelado y las medidas no llevan reloj.
- **Todavía no sabe calcular la página del navegador:** `browser/prepare.py` rechaza un bot así. En
  las mesas donde solo juegan bots, un torneo entero tardaría decenas de segundos.

### Si le apuestan un tamaño raro cuando ya ha jugado

Cuánto ganaría de más un rival que lo supiera todo del bot y pudiera elegir, con cada pareja de
cartas, el mejor de siete tamaños que no están en el árbol, de 0.15 a 3 botes. Está en % del bote
del principio de la ronda, en los mismos 20 torneos:

| El bot habla | Finales | Desde la tercera subida | En cualquier sitio | El peor final | La mejor pareja |
|---|---:|---:|---:|---:|---:|
| Primero | 206 | 0.06 (±0.07) | 0.09 (±0.07) | 7.0 | 7.8 |
| Segundo | 212 | 0.13 (±0.06) | 0.13 (±0.06) | 3.1 | 8.3 |

**No se cambia el árbol.** El límite, escrito antes de medirlo, era un 0.3 % de media. Por encima
habría que darle al rival otra subida mediana, y todo costaría más. Algún final suelto sí le daría
bastante más, pero para cobrarlo tendría que saber qué haría el bot con cada pareja.

### El plan que copia a la gente

También está en el código, y también apagado: falló una de sus normas (arriba, «Lo que salió»). Es
`river_plan.v2`, el mismo plan con un apartado más (`copies`), que dice cuánto copia a su red y
cuánto a la gente.

- **La gente va en un archivo junto al modelo,** `<bot>.people.json`. De cada persona guarda lo que
  suele hacer; de las sorteadas, además, los catorce números que las distinguen. El manifiesto lleva
  su hash: sin ese archivo exacto, el bot no se carga. Lo escribe `export --river-plan … --usual …`.
- **Cada persona juega igual que en Python.** En 51,200 decisiones de torneos de verdad, con 45
  personas, ninguna probabilidad se separa más de 6e-8.
- **Y el bot juega lo que se midió.** En 14 torneos guardados, con tres copias suyas y tres
  personas, hay 216 jugadas de la última ronda. La probabilidad que más cambia entre los dos
  programas lo hace en 0.9 puntos de media, y en la mitad de las jugadas, en nada.
- **Cuesta el triple de preguntas a la red,** que tiene que decir lo que harían los dos y no solo el
  bot. En 324 finales de una prueba con `autojuego-promedio` hicieron falta 48,000 en la mitad de
  ellos y 138,000 en el que más. Aquí el tope es 160,000.
- **Y tarda más:** con la máquina ocupada, 1.6 segundos en la mitad de esos finales, 3 en el 5 % más
  lento y 4.7 en el que más. El reloj de la app cortaría ahí cerca de uno de cada veinte, y esa
  ronda la jugaría la red. Falta medirlo con la máquina libre.

### El plan que lee a cada rival

Es el del Paso 2 de «Reconocer a cada rival» (`docs/continuar.md`), el que se queda, y también está
en el código, apagado. Es `river_plan.v3`, con un apartado (`reads`) que dice a quién copia y cuánto
como mucho; no necesita el archivo de la gente. La apuesta pequeña del Paso 1 es otra regla del
manifiesto, `small_bet`, y el cálculo la tiene en cuenta: sabe con qué manos el bot habría apostado
así antes. La lectura y la apuesta están en `crates/poker-policy` (`reads.rs` y `small_bet.rs`), y
una prueba las compara con `reads.py` en decisiones de torneos de verdad: hacen lo mismo.

**El bot juega lo que se midió.** En 14 torneos guardados, con tres copias suyas y tres personas,
hay 231 jugadas de la última ronda. Las probabilidades de los dos programas se separan 0.4 puntos de
cada 100 de media, y menos de una milésima de punto en la mitad de las jugadas.

**Y también corre sin servidor,** en cualquier computadora con Node: `local/README.md`.

**Otra lista para leer, apagada** (27 de diciembre): `reads.list` en el manifiesto, o `list=real.v1`
en el plan de las medidas. Compara también con cuatro clases de gente real, y con personas de verdad
acierta mucho más. No pasó una de sus seis condiciones, así que nadie la usa:
`docs/encargo-lectura-con-gente-real.md`.

### Copiar también a la gente real

Las cuatro personas que copia ese plan son inventadas. En las manos de verdad (`docs/manos-reales/`)
la gente juega la última ronda de otra manera, y contra alguien así el plan casi no le gana nada a
la red sola. Por eso puede copiar además a la «gente real»: una tabla con lo que hace la gente según
lo que tiene que pagar y a cuántas manos gana (`crates/poker-river/src/people/tables.json`; la leen
los dos programas). El encargo, con los límites escritos antes de medir, es
`docs/encargo-copiar-gente-real.md`.

**Con `autojuego-promedio` pasa los cinco límites y se queda: es `local/version_2/nuevo`. Con la red
de la app no pasa, y sigue con las cuatro de antes: es `local/app/nuevo`.** Lo que cambia copiar
además a la gente real, cuatro veces, frente al plan de antes y en los mismos finales; en ciegas por
cada 100 manos:

| Lo que se pedía | `autojuego-promedio` | La red de la app | Límite |
|---|---:|---:|---:|
| 1. Contra las nueve personas, de media | +0.1 ±0.4 | no se midió | −0.5 |
| 2. Contra las nueve, si juegan la última ronda como la gente real, de media | +5.3 ±0.7 | +8.1 ±1.1 | +2 |
| La que menos gana de ellas | +2.6 | +4.5 | −1 |
| 3. Contra los desconocidos, típicos y flexibles, de media | +1.5 ±0.5 | no se midió | −0.5 |
| 4. Lo que le gana de más un rival que entrenó contra ella | 0.0 ±0.6 | **+4.8 ±3.0** | +1 |
| 5. Lo que tarda | 1.01 veces | lo mismo | 1.5 veces |

**La media del punto 1 esconde dos casos.** Contra «no suelta una pareja» gana 6.7 (±2.6) más, y
contra el «tramposo», 4.4 (±1.5) menos; contra las otras siete, entre 1 menos y 1 más. Sin la
primera la media sería −0.7. El límite era de la media de las nueve, y pasa. En el punto 3, contra
los típicos da igual (−0.1 ±0.3) y contra los flexibles gana 3.1 (±0.9) más.

**Contra quien juega la última ronda como la gente real es donde más se nota.** Son las nueve
personas, que en esa ronda hacen lo que dice la tabla. Lo que gana cada plan además de lo que gana
la red, de media, en ciegas por cada 100 manos (256 torneos y 160 finales con cada una):

| Red | El plan de antes | Con la gente real, una vez | Cuatro veces | Cuatro veces menos el de antes | Límite |
|---|---:|---:|---:|---:|---:|
| la de la app | +1.5 ±0.8 | +7.4 ±1.0 | **+9.6 ±1.2** | +8.1 ±1.1 | +2 |
| `autojuego-promedio` | +1.5 ±0.6 | +5.4 ±0.8 | **+6.9 ±0.8** | +5.3 ±0.7 | +2 |

- **No lo hace más fácil de ganar.** En una mesa de copias de `autojuego-promedio`, quien no fallara
  nunca le ganaría en esa ronda 2.4 (±0.3) copiando a la gente real y 2.3 (±0.3) sin ella; a la red
  sola, 13.6 (±0.9). Contra las propias copias gana 0.2 (±0.1) menos.
- **Cuatro veces, y no una.** Así la mitad de lo que copia es la gente real. La norma era quedarse
  con una sola vez, salvo que la de cuatro ganara 1 más: gana 2.2 y 1.4 más. Y tarda lo mismo,
  porque los nombres repetidos se juntan en uno con más peso.
- **Creer menos lo fuerte que parece alguien no pasa su límite, y se queda como estaba.** Cuando
  alguien parece fuerte, el plan lo cree hasta 0.95. La idea era creerlo como mucho 0.50, porque a
  la gente que parece fuerte se le gana menos. En los finales en que eso cambia algo, que son del 1
  al 12 % según la persona, gana 2.1 (±0.5) más con la red de la app y 1.9 (±0.5) con la otra; el
  límite era 3. Ayuda, pero menos de lo que se pidió. Se mide con `river_solve --strong-over 0.5`, y
  el código la tiene (`reads.most`), apagada.
- **Con la red de la app no pasa, y se queda con el plan de antes.** `rival-bot-2`, el que más le
  gana, le gana 4.8 (±3.0) ciegas más por cada 100 manos que a ese plan; el límite era 1. Con una
  sola vez, que fue un segundo intento, 3.5 (±1.9) más: tampoco. No se prueban más listas. Son los
  mismos 800 finales.
- **Lo que se deja con la red de la app.** Ese rival, solo entre cinco bots, gana 54.8 (±6.3). Con el
  plan de antes pierde 58.1 (±5.6) de eso; con la gente real una vez, 53.5 (±5.8), y cuatro veces,
  50.4 (±5.9). Son 8 ciegas más contra quien juega la última ronda como la gente real y 5 menos
  contra ese rival. A quien no fallara nunca, en cambio, la gente real no le ayuda: en esos finales
  le ganaría al bot 40.4 (±4.6) con el plan de antes, 34.6 (±4.1) con ella una vez y 31.1 (±3.8) con
  cuatro.

## Qué cubre y qué no

- Solo la última ronda, entre dos jugadores con fichas por detrás. Lo de antes sigue igual, y si
  llegan tres, juega la red.
- Con tres o más vivos en el torneo los dos pueden perder a favor de un tercero, y ningún método
  promete nada. Por eso cada resultado se comprueba con la mejor respuesta exacta, pareja a pareja.
- «Las manos que traería» salen de preguntarle a la red por toda la mano. Si alguien jugó antes
  cosas que la red casi nunca haría, ese reparto de manos es poco de fiar, y esas rondas cuentan
  aquí como las demás: contra las personas inventadas son muchas. La raíz segura está para eso.
- En el árbol de estas medidas solo caben ocho tamaños. El bot de la app añade el que le apuesten.
- La vigilancia no cuenta lo que dicen las manos de los que ya se retiraron. En 3 de 91 rondas
  comprobadas aparte, la peor pareja pasaba del 1 % sin que se viera (hasta un 1.5 %).

**Comprobaciones.** Las pruebas de `crates/poker-river/src/solve.rs` tienen casos con la
solución conocida: la apuesta que vale 0.375 botes, el punto en que pagar empieza a valer la pena
(cuando un tercio de las apuestas es aire; la prueba lo encuentra entre 0.328 y 0.336) y el ejemplo
con premios y tres jugadores (paga el 48 % de las veces, y el 36 % de las apuestas son faroles). Una
revisión aparte lo repitió con otro programa: los casos conocidos salen igual, contra la normal
pierde 5.3, 6.5 y 6.3 (aquí, 6.7) y ninguna pareja pasa del 1 % con el plan elegido.
