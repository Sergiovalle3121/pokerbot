# Diagnóstico de la regla de la última ronda (diciembre de 2026)

La candidata a versión 2 es `promedio` jugando con una regla en su código: en la última ronda,
contra un solo rival que apuesta un bote o más, no se retira con sus mejores manos. Con ella,
un rival nuevo le gana 7.3 ciegas por cada 100 manos con una semilla y 7.8 con otra; al bot de
la app, 19.2 y 17.2. Aquí está de qué vive ese rival (A), si la regla hace subir de más (B),
qué pasaría si también cubriera apuestas más pequeñas (C), las comprobaciones para la
versión 2 (D) y qué hace ante subidas, que no son como las apuestas (E). De ahí salió la
segunda regla, `river_rule.v2`. No se entrenó nada para esto.

Los rivales: el **nuevo** es `rival-promedio-con-regla`, entrenado contra `promedio` con la
regla. El **viejo** es `rival-promedio`, entrenado contra `promedio` sin ella. Un **farol** es
apostar con una mano floja, una que supera a menos de la mitad de todas. Los tamaños de las
apuestas van en botes: 1 es apostar tanto como hay en la mesa. Los márgenes son del 95 %.

## A. De qué vive el rival nuevo

Sus apuestas en la última ronda le dan 28.5 ciegas por cada 100 manos más que si no las
hiciera (primer nivel de ciegas, de 50 a 100 ciegas por jugador). No es lo que gana en total:
solo compara apostar en la última ronda con pasar. Por tamaño:

| Tamaño de la apuesta | Gana con ella | Cuántas son faroles | Contra `promedio` sin la regla |
|---|---:|---:|---:|
| Menos de 0.45 | +1.0 ±0.5 | 11 % | +0.8 ±0.5 |
| 0.45 a 0.7 | +2.9 ±1.0 | 59 % | +2.7 ±1.0 |
| 0.7 a 0.95 | +3.6 ±0.9 | 59 % | +3.1 ±0.8 |
| **0.95 a 1.3** | **+7.7 ±0.8** | **1 %** | +2.8 ±0.7 |
| **1.3 a 2.5** | **+10.7 ±0.9** | **8 %** | +4.7 ±0.8 |
| 2.5 a 5 | +0.5 ±0.6 | 79 % | +0.6 ±0.5 |
| 5 a 10 | +0.9 ±0.6 | 83 % | +1.5 ±0.5 |
| 10 o más | +1.3 ±0.3 | 88 % | +1.3 ±0.3 |
| Todas | +28.5 ±2.1 | 38 % | +17.5 ±1.9 |

- **Ya no vive de los faroles grandes.** Con apuestas de 0.95 a 2.5 botes casi siempre tiene
  buena mano, y de ahí salen casi dos tercios de lo que gana (18.4 de 28.5): cobra porque la
  regla paga. Es lo que se esperaba.
- **Otro cuarto sale de apuestas por debajo de 0.95 botes** (7.5 de 28.5), donde la regla no
  dice nada. Ahí seis de cada diez son faroles.
- El rival viejo hacía lo contrario: más de la mitad de sus apuestas de un bote o más eran
  faroles. Contra `promedio` sin la regla ganaba con ellas; contra la regla pierde 19.2 ±1.5
  con las de 0.95 a 1.3 botes y 17.6 ±2.0 con las de 1.3 a 2.5.

Cuánto se retira `promedio` con la regla ante el rival nuevo, y cuánto haría falta para que
un farol de ese tamaño ni gane ni pierda:

| Tamaño de la apuesta | Se retira | Un farol necesita |
|---|---:|---:|
| Menos de 0.45 | 26.8 % ±2.2 | 18.8 % |
| 0.45 a 0.9 | 45.4 % ±1.6 | 35.6 % |
| 0.9 a 1.3 | 52.0 % ±1.6 | 50.4 % |
| 1.3 a 2.5 | 60.2 % ±1.7 | 63.9 % |
| 2.5 a 5 | 71.2 % ±3.2 | 77.5 % |
| 5 a 10 | 91.6 % ±1.6 | 87.9 % |
| 10 o más | 97.8 % ±0.7 | 93.6 % |

Con apuestas de 0.9 a 5 botes los faroles ya no ganan. Por debajo de 0.9 el bot todavía se
retira unos 9 puntos de más: es lo que mira la parte C. Por encima de 5 sobran otros 4
puntos, pero de ahí el rival solo saca 2 de sus 28.5 ciegas.

### Qué cambió en su forma de jugar

Primer nivel de ciegas, de 50 a 100 ciegas por jugador:

| | Rival nuevo | Rival viejo | `promedio` |
|---|---:|---:|---:|
| **Antes de las cartas comunes** | | | |
| Abre subiendo desde la primera posición | 29 % | 25 % | 9 % |
| Abre subiendo desde el botón | 65 % | 62 % | 42 % |
| Ciega pequeña, si nadie entró: sube | 64 % | 8 % | 32 % |
| Ciega pequeña, si nadie entró: solo iguala | 2 % | 73 % | 20 % |
| Ciega grande contra una subida: se retira | 41 % | 10 % | 45 % |
| All-in | 0 % | 0 % | 0 % |
| **Después** | | | |
| Apuesta tras haber subido: primera ronda | 65 % | 75 % | 71 % |
| … segunda ronda | 51 % | 54 % | 52 % |
| … última ronda | 59 % | 56 % | 46 % |
| Apuesta antes que quien subió: primera ronda | 35 % | 12 % | 7 % |
| … segunda ronda | 35 % | 30 % | 11 % |
| … última ronda | 41 % | 18 % | 31 % |
| Contra una apuesta: resube | 31 % | 60 % | 16 % |
| Contra una apuesta: se retira | 27 % | 9 % | 39 % |
| **Tamaño de sus apuestas en la última ronda** | | | |
| Hasta 0.62 botes | 33 % | 10 % | 38 % |
| 0.62 a 0.87 | 5 % | 16 % | 18 % |
| 0.87 a 1.25 | 27 % | 22 % | 29 % |
| Más de 1.25 | 35 % | 52 % | 15 % |

- **Antes de las cartas comunes** abre muchas más manos que `promedio`, sobre todo desde la
  ciega pequeña, donde el viejo solo igualaba. Ninguno va all-in ahí.
- **Después** es menos salvaje que el viejo: resube la mitad de veces y se retira más. A
  cambio apuesta mucho antes que quien subió, algo que `promedio` casi no hace.
- **En la última ronda** usa apuestas pequeñas y medianas para farolear y las de un bote o más
  para cobrar.

## B. ¿La regla hace subir de más?

La regla prohíbe retirarse y reparte esa parte entre pagar y subir, en la proporción que ya
tenían. La duda era si así sube demasiado. Se midió en 20,006 torneos con cinco `promedio` y
el rival nuevo, y en otros 20,006 con seis `promedio`, solo en las manos donde la regla actúa:

| | Con el rival nuevo | Seis `promedio` |
|---|---:|---:|
| Veces que actúa, por cada 100 manos | 0.279 | 0.253 |
| Sin la regla: se retira / paga / sube | 23 / 62 / 15 % | 23 / 63 / 14 % |
| **La regla sube de más, en puntos** | **1.0** | **1.1** |
| … cuando subir es legal | 1.5 | 1.6 |
| … con manos que superan del 73 al 80 % | 4.1 | 4.6 |
| … con manos que superan del 80 al 90 % | 0.9 | 0.8 |
| … con manos que superan a más del 90 % | 0.1 | 0.1 |
| Subidas de más por cada 100 manos | 0.003 | 0.003 |
| Retiradas de menos por cada 100 manos | 0.065 | 0.059 |

- **Casi no infla las subidas:** un punto de media, tres subidas de más por cada 100,000
  manos. De cada 20 retiradas que quita, 19 pasan a ser pagos.
- Las subidas que sobran son casi siempre all-in, y siete de cada diez vienen de manos que
  superan del 73 al 80 %, que el bot tiraba casi siempre.
- Lo acordado era cambiar la regla solo a partir de 5 puntos: **se queda como está**, que es
  lo que se midió.

## C. ¿Y si la regla cubriera apuestas más pequeñas?

**Los límites.** La regla dice a cuántas de todas las manos tiene que superar la del bot para
no poder retirarse. Salen de sus propias manos: que siga la parte 1/(1 + tamaño), que es lo
que deja a un farol sin ganancia. El cálculo original no está en el repositorio, así que se
probaron varias formas de repetirlo y se tomó la que mejor da los límites de hoy: las manos de
`promedio` en el primer nivel contra `rival-promedio`, y para cada tamaño las apuestas hasta
1.5 veces mayores o menores (24,760 respuestas).

| Apuesta, en botes | 0.25 | 0.33 | 0.5 | 0.75 | 0.9 | 1 | 1.25 | 1.5 | 2 | 3 | 4 |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| Regla de hoy, % | | | | | | 73 | 78 | 81 | 82 | 88 | 90 |
| Con esta receta, % | **42** | **48** | **62** | **66** | **70** | 72 | 76 | 82 | 84 | 89 | 91 |
| Con sus manos de torneos enteros, % | 35 | 42 | 53 | 58 | 62 | 63 | 68 | 74 | 77 | 82 | 83 |

El margen es de ±1 punto (±2 en 0.25 botes). La **regla ampliada** añade los cinco límites en
negrita a los de hoy y actúa desde 0.24 botes. Entre dos tamaños, el límite va en proporción.

**Cuánto ganan los rivales ya entrenados** contra cinco `promedio`, en 20,006 torneos enteros
cada partido, con la misma semilla:

| Rival | Regla de hoy | Regla ampliada |
|---|---:|---:|
| El nuevo, por torneo | +11.2 % ±2.2 | **+2.5 % ±2.1** |
| … en ciegas por cada 100 manos | +8.3 ±0.9 | **+2.0 ±1.0** |
| `rival-promedio`, por torneo | +0.1 % ±2.2 | **−12.5 % ±2.0** |
| … en ciegas por cada 100 manos | −4.5 ±1.4 | **−16.3 ±1.5** |
| `rival-1`, por torneo | −16.3 % ±2.0 | **−22.7 % ±1.9** |
| … en ciegas por cada 100 manos | −21.4 ±1.4 | **−26.3 ±1.5** |

Cuánto se retira `promedio` ante cada tamaño está en la parte E. La tabla que había aquí
estaba mal contada: mezclaba apuestas con subidas, y las del rival con las de otro `promedio`.

**`promedio` entre cinco copias del bot de la app**, en 40,012 torneos cada vez, con la misma
semilla:

| | Por torneo | En ciegas por cada 100 manos |
|---|---:|---:|
| Sin la regla | −4.0 % ±1.5 | −2.2 ±0.5 |
| Con la regla de hoy | −3.6 % ±1.5 | −1.7 ±0.5 |
| Con la regla ampliada | −2.2 % ±1.5 | −1.8 ±0.5 |

- **La ampliada quita casi todo lo que ganaba el rival nuevo**, y los otros dos pierden más
  que antes. Entre los bots de hoy no cuesta nada: la diferencia con la regla actual no se
  distingue del azar.
- Con ella el bot se retira casi justo lo que hace falta ante apuestas de 0.24 a 0.95 botes
  (parte E). Por eso no hace falta usar los límites más bajos, los de torneos enteros.
- **Falta lo importante: medirla con un rival nuevo**, que buscará otro sitio por donde
  ganar. Es la candidata a la siguiente vuelta.

## D. Comprobaciones para la versión 2

| Condición | Hacía falta | Salió | |
|---|---:|---:|---|
| Medida principal con la semilla 3 | 13.2 o menos | 7.8 | se cumple |
| Copia en Python del protocolo congelado | +158.6 % o más | +163.7 % ±0.8 (el bot de la app, +164.1 % ±0.8) | se cumple |
| **40,000 torneos entre cinco copias del bot de la app** | perder 2 % o menos | **pierde 3.6 % ±1.5** | **no se cumple** |

- **La versión 2 no se exportó.** Era lo acordado si fallaba una condición.
- **La pérdida no viene de la regla.** Sin ella, `promedio` pierde lo mismo en los mismos
  torneos: 4.0 % ±1.5. Las medidas anteriores, −1.8 % ±4.2 y −2.1 % ±3.8, eran demasiado
  cortas para verlo.
- Parece el precio del promedio: un poco peor contra el bot de la app y mucho más difícil de
  explotar. Con la regla ampliada pierde 2.2 % ±1.5, justo en el límite: con ese margen, una
  candidata así puede pasar o fallar por azar. Conviene decidir antes de la siguiente vuelta
  si se mantiene el 2 %.

## E. Apuestas y subidas, por separado

La regla mide el tamaño por lo que cuesta pagar. Para una **apuesta** está bien. Para una
**subida** se queda corto: quien sube también pone lo que cuesta igualar, así que arriesga más
de lo que pide y un farol suyo necesita que se retiren más veces. Se contaron por separado las
respuestas de `promedio` (jugando con la regla de hoy) al rival nuevo en la última ronda, sin
nadie más en la mano. Son 12,000 torneos con el rival de cada semilla:

| Rival de la semilla 2 | Por cada 100 manos | Se retira sin regla | Con la de hoy | Con la ampliada | Un farol necesita |
|---|---:|---:|---:|---:|---:|
| Apuestas de 0 a 0.24 botes | 0.11 | 13 % | 13 % | 6 % | 9 % |
| … de 0.24 a 0.45 | 0.27 | 39 % | 39 % | 29 % | 25 % |
| … de 0.45 a 0.7 | 0.54 | 44 % | 44 % | 29 % | 34 % |
| … de 0.7 a 0.95 | 0.26 | 54 % | 54 % | 41 % | 44 % |
| … de 0.95 a 1.3 | 0.87 | 62 % | 56 % | 56 % | 50 % |
| … de 1.3 a 2.5 | 0.36 | 74 % | 68 % | 68 % | 65 % |
| … de 2.5 o más | 0.78 | 93 % | 93 % | 93 % | 86 % |
| **Subidas de menos de 0.95 botes** | 0.47 | 64 % | 64 % | **34 %** | **53 %** |
| **Subidas de 0.95 o más** | 0.22 | 77 % | **59 %** | 59 % | **72 %** |

Cuánto le falta a la regla ampliada para retirarse lo que un farol necesita (con signo menos,
se retira de más), y qué gana el bot por pagar con las manos que la regla le quita de tirar:

| | Semilla | Se queda corta en | Por cada mano que paga | Por cada 100 manos del rival |
|---|---|---:|---:|---:|
| Apuestas de menos de 0.95 | 2 | +2.5 puntos ±0.9 | +19.8 ciegas ±1.8 | +3.0 |
| | 3 | −0.9 ±1.0 | +22.2 ±2.0 | +2.3 |
| Apuestas de 0.95 o más | 2 | −5.6 ±0.6 | −23.2 ±1.8 | −1.6 |
| | 3 | −6.7 ±0.7 | −16.3 ±1.6 | −1.0 |
| **Subidas de menos de 0.95** | 2 | **+19.6 ±1.6** | +24.0 ±2.1 | +3.4 |
| | 3 | **+18.9 ±1.8** | +6.0 ±2.0 | +0.6 |
| **Subidas de 0.95 o más** | 2 | **+12.9 ±2.3** | −19.4 ±2.7 | −0.8 |
| | 3 | **+20.9 ±2.3** | −20.9 ±1.5 | −1.3 |

- **La parte nueva de la regla vale solo para apuestas.** Lo acordado era dejar fuera las
  subidas si ante ellas el bot se retiraba más de 5 puntos menos de lo necesario, y son unos
  19. Pagarlas ganaría hoy, porque estos rivales suben ahí a menudo de farol. Pero uno nuevo
  subiría solo con buenas manos, y cobraría casi siempre.
- **`river_rule.v2`** es la de hoy más eso: ante una apuesta de menos de 0.95 botes tampoco se
  retira con sus mejores manos. Los límites por debajo de 0.24 botes salen de la misma receta
  que en la parte C, ya sin subidas, y crecen con la apuesta:

  | Apuesta, en botes | 0.05 | 0.10 | 0.15 | 0.20 | 0.25 | 0.33 | 0.5 | 0.75 | 0.9 |
  |---|---:|---:|---:|---:|---:|---:|---:|---:|---:|
  | Manos que hay que superar, % | 21 ±4 | 25 ±2 | 31 ±2 | 34 ±1 | 42 | 48 | 62 | 66 | 70 |

- **La regla de hoy también falla ante subidas de un bote o más:** el bot se retira entre 13 y
  21 puntos menos de lo necesario, y le cuesta alrededor de una ciega por cada 100 manos del
  rival. No se cambió: es la candidata a una tercera regla, solo para apuestas de cualquier
  tamaño.
- Ante apuestas de un bote o más, estos rivales casi no farolean, porque aprendieron contra la
  regla: pagarlas pierde. Sin la regla volverían a farolear (parte A).
- **Un error corregido.** La primera cuenta incluía también las respuestas de un `promedio` a
  otro, que eran dos de cada tres, y con ella pagar las apuestas de un bote o más parecía
  costar menos. La decisión sobre las subidas es la misma con las dos cuentas.

## Cómo repetirlo

```bash
E=entrenamiento; P=$E/promedio/checkpoint.pt; N=$E/rival-promedio-con-regla/snapshots/000144.pt
# A: qué ganan las apuestas del rival, y las costumbres de cada uno
python training/tools/river_answers.py nuevo=$N --others promedio=$P --others-river-rule river_rule.v1 --tournaments 30000
python training/tools/bot_habits.py nuevo=$N --others promedio=$P --others-river-rule river_rule.v1
# B: cuánto sube de más
python training/tools/river_rule_raises.py promedio=$P --rival nuevo=$N --tournaments 20000
python training/tools/river_rule_raises.py promedio=$P --tournaments 20000
# C, con la regla de hoy: cada rival contra cinco promedio
python -m pokerlab_training.selfplay.evaluate $N --groups rivals --rival promedio=$P \
  --rival-river-rule river_rule.v1 --tournaments 20000 --seed 5
# C y D: promedio entre cinco copias del bot de la app, y el protocolo
python -m pokerlab_training.selfplay.evaluate $P --river-rule river_rule.v1 --groups rivals \
  --rival v1=$E/bot/checkpoint.pt --tournaments 40000 --seed 1
python -m pokerlab_training.selfplay.evaluate $P --river-rule river_rule.v1 --groups protocol --tournaments 20000
# E: apuestas y subidas por separado (con la semilla 3, rival-promedio-con-regla-3 y --seed 22)
python training/tools/river_bets_and_raises.py promedio=$P --rival nuevo=$N --seed 11
```

La regla ampliada de la parte C no está en el código: valía también para subidas y no actuaba
por debajo de 0.24 botes. `river_rule.v2` es la que salió de la parte E.

Las dos primeras herramientas se paraban con un error una vez cada 300,000 manos, porque
tomaban por un all-in pagar 774 de 775 fichas. Está corregido en el mismo cambio que estas
tablas.
