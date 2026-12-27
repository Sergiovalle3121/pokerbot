# Encargo: que la lectura reconozca a la gente real

26 de diciembre de 2026. De la sesión de la computadora para la de la nube. El plan de la última ronda se defiende
más cuanto más fuerte parece el otro, y eso lo dice la lectura (`reads.py`, `reads.rs`). **La lectura toma por fuerte a
mucha gente de verdad, y más cuanto más la ve:** en las manos reales, a 10 de cada 100 con 10 manos, a 28 con 25, a 42
con 50 y a 53 con 75. Entonces el plan se defiende de alguien que no está, y deja de cobrar sus errores. Aquí está otra
manera de leer, con sus números, y lo que tiene que pasar. No se enciende nada ni se toca `models/`.

La gente medida no pasó (`docs/encargo-gente-medida.md`, sección 13), así que esto se examina de otra manera: en los
finales de siempre, **la lectura recibe los ocho números de un jugador de verdad**, visto tantas manos como lleve el torneo.
Las nueve personas no valen para eso, porque casi nunca parecen fuertes.

## Por qué pasa

La lectura compara a cada uno con cinco redes fuertes y con cinco personas inventadas. La gente real se retira y
espera más que esas cinco, y en eso se parece más a las redes. Con pocas manos no se nota. Con muchas, la lectura está
casi segura, porque trata cada fila como si todos los de esa clase fueran idénticos.

## Qué cambia

1. **Con quién compara.** Las cinco redes fuertes, como hoy. Enfrente, la gente de las manos reales por clases, cada una
   con su peso (90 de cada 100), y las cinco inventadas (2 cada una), por si alguien juega como ellas. Las clases son
   las cuatro del informe (`cifras.json`, `styles`), y no se ajustan:

```
peso   no entra, paga, sube    a una subida: se retira, paga, sube   apuesta  se retira  todo dentro
0.125   0.809 0.136 0.055        0.812 0.167 0.021                   0.231    0.573      0.009
0.090   0.818 0.048 0.134        0.843 0.110 0.047                   0.268    0.597      0.007
0.511   0.562 0.336 0.102        0.567 0.393 0.040                   0.278    0.477      0.025
0.174   0.624 0.140 0.236        0.646 0.271 0.083                   0.332    0.483      0.028
0.020   cada una de las cinco de hoy: normal, se rinde, solo paga, farolero y loca
```

2. **Cuánto vale cada fila.** Los de una clase se parecen, pero no son iguales. Cada fila, también la de una red, cuenta
   como 30 veces vistas y no como una certeza. Con `a = 30 · max(0.02, p)` para cada cosa que se puede hacer y `n` las
   veces que la hizo, en cada uno de los cinco grupos (antes del flop; ante una subida; apostar o no; retirarse o no;
   todo dentro o no):

```
parecido = lgamma(suma de a) − lgamma(suma de a + suma de n) + suma de [ lgamma(a + n) − lgamma(a) ]
```

   y se suman los cinco. Las cuentas `n` salen de los ocho bytes como hoy (`counts`), y no hace falta que sean enteras.
3. **Con qué empieza:** 0.30 de fuerte, como hoy. Con 0.40 y 0.50 los rivales entrenados ganan lo mismo, dentro del
   margen, y a la gente real se le gana 0.7 y 1.5 menos. Los topes, 0.15 y 0.95, tampoco cambian.

## Lo medido aquí

**Contra la gente real no hay medida directa, porque aún no hay a quién sentar.** Lo que sigue junta dos cosas: gente
de mentira hecha con las cuatro clases, a la que la lectura de hoy toma por gente y por fuerte las mismas veces que dice
el informe, y lo que gana el plan según cuánto cree que el otro es fuerte (`docs/encargo-copiar-gente-real.md`, la
tabla del techo). En un torneo entero, con cada uno pesando lo que entra, y en ciegas por cada 100 manos:

| Plan de la gente real cuatro veces | Con la lectura de hoy | Con la nueva |
|---|---:|---:|
| Gana a la gente real, de más que la red | +3.2 a +5.5 | **+5.7 a +6.6** |
| Toma por fuerte a los que ha visto 75 manos | 52 de 100 | 5 a 8 de 100 |
| Toma por gente a los que ha visto 75 manos | 41 de 100 | 71 a 77 de 100 |

**A los rivales entrenados los reconoce mejor, no peor.** En los mismos finales, un bot contra cinco copias del rival y
por cada 100 manos del bot (son unas nueve veces menos que las cifras oficiales, donde el rival va solo):

| Con la red del bot de la app | Finales | Gana el plan de hoy | Gente real ×4 | Gente real ×4, lectura nueva | ×1, lectura nueva | El de hoy, lectura nueva |
|---|---:|---:|---:|---:|---:|---:|
| `rival-bot-2` | 388 | 6.4 ±1.6 | −0.9 ±0.7 | **−0.2 ±0.7** | **+0.6 ±0.5** | +0.9 ±0.5 |
| `rival-autojuego-promedio` | 519 | 11.5 ±2.3 | −1.1 ±1.3 | **+0.0 ±1.3** | **+0.7 ±0.9** | +0.8 ±0.8 |
| Las nueve personas, como son | 458 | 4.3 ±1.2 | −0.1 ±0.6 | −0.3 ±0.6 | −0.1 ±0.5 | −0.5 ±0.5 |
| Las nueve, con la última ronda de la gente real | 458 | 0.9 ±1.1 | +6.0 ±1.0 | **+5.6 ±1.0** | +3.7 ±0.7 | −0.3 ±0.3 |
| Desconocidos que miran el tamaño, como son | 463 | 2.5 ±1.2 | +0.2 ±0.4 | −0.1 ±0.5 | +0.1 ±0.2 | −0.2 ±0.2 |
| Los mismos, con la última ronda de la gente real | 463 | 1.3 ±1.2 | +5.9 ±0.9 | **+5.2 ±0.9** | +3.8 ±0.7 | −0.3 ±0.3 |

La tercera columna es lo que gana el plan de hoy, además de la red sola. Las otras, lo que cambia frente a él. Copiar a
la gente real cuatro veces les regalaba algo a los rivales entrenados, y por eso no pasó con la red de la app. **Con la
lectura nueva deja de regalárselo, y contra la gente conserva casi todo.** En esos finales las nueve se leen como las
personas que son, casi siempre gente: lo que gana la lectura nueva con quien hoy parece fuerte no sale ahí, sino en la
tabla de arriba. Son mis simuladores, no el programa oficial, con 120 vueltas de cálculo en vez de 400.

## Dónde va

- `reads.rs` y `reads.py`: una lista con nombre, `real.v1`, y su manera de contar. `strong` y `strong_in_front` reciben
  la lista; sin decir nada, la de hoy, que se queda igual. En Rust, `libm::lgamma`; en Python, `torch.lgamma`.
- El manifiesto, en `river_plan.reads`: un campo que puede faltar, por ejemplo `"list": "real.v1"`. Lo tienen que mirar
  `Reads::strong` (`manifest.rs`), `Same::shares` y el turn (`play.rs`) y `ffi_turn.rs`. Las medidas, con una palabra más
  en `read_plan` (`list=real.v1`), para `river_solve`, `river_habits`, `river_cases` y `turn_solve`.
- La apuesta pequeña usa la misma lectura. Está quitada, así que no se toca: sigue con la lista de hoy.
- `training/real_hands/tally.mjs`: `strongOf` con la misma lista, y que el informe diga también cuántos parecen gente y
  fuertes con ella.

Los ocho bytes de alguien y lo que tiene que salir, para las pruebas (dos programas míos distintos dan lo mismo):

```
                                  los ocho bytes                   hoy      real.v1
nadie todavía                     77 51 38 153 89 115 20 0         0.3000   0.3000
clase real 1, 10 manos            61 35 23 168 87 118 8 102        0.4151   0.2589
clase real 1, 60 manos            53 20 8 199 59 159 2 204         0.7628   0.0101
clase real 2, 10 manos            45 35 29 179 45 120 8 102        0.7249   0.1800
clase real 2, 60 manos            46 32 14 187 71 174 2 204        0.9971   0.0422
clase real 3, 10 manos            124 19 19 119 100 150 8 102      0.0137   0.0097
clase real 3, 60 manos            84 20 17 164 53 152 6 204        0.0550   0.0414
clase real 4, 10 manos            61 35 19 98 129 132 8 102        0.1522   0.1465
clase real 4, 60 manos            65 43 48 143 51 146 10 204       0.9952   0.7291
rival-1, 25 manos                 81 59 49 163 67 133 37 159       0.9816   0.8336
rival-autojuego-largo, 60 manos   104 36 43 128 61 63 33 204       0.9998   0.9646
rival-promedio-v2, 150 manos      94 59 37 179 97 69 2 232         1.0000   0.9207
loca, 40 manos                    137 129 46 169 151 148 8 185     0.0000   0.0738
solo paga, 40 manos               93 7 10 176 83 139 14 185        0.0000   0.0043
```

## Qué tiene que pasar

Escrito antes de medir nada con el programa oficial. **Primero `version_2/nuevo`,** con la gente real cuatro veces. El de
la app, con ella **una vez**, solo si el dueño se queda con él en su computadora. Cada uno contra sí mismo con la
lectura de hoy, y el de la app contra su plan de antes, siempre en los mismos finales y con semillas que no se hayan usado.

Hacen falta dos cosas nuevas, y salen del zip con lo que ya hay en `training/real_hands/`:

- **Los ocho números de jugadores de verdad** de los grupos impares, a las 10, 25, 50 y 75 manos (`MOMENTS`), en un archivo
  que no se publica. `river_solve` los pone en lugar de los del rival, sorteando entre los del momento más cercano.
- **Dos tablas más de la última ronda,** hechas igual que la de la «gente real»: la de quienes la lectura de hoy toma por
  fuertes (0.70 o más, con 25 manos o más) y la de los demás. Con los grupos pares.

1. **Con las manos reales de los grupos impares:** toma por fuertes a 15 de cada 100 o menos, y por gente a 60 o más, con
   25, con 50 y con 75 manos (hoy, 28, 42 y 53, y 55, 49 y 42).
2. **Contra las nueve, si juegan la última ronda como la gente real y se leen como jugadores de verdad:** gana 1 más, o
   mejor, de media, y el margen queda por encima de 0. Para el de la app, 2 más, porque además estrena a la gente real.
3. **Lo mismo, si juegan esa ronda como los que hoy parecen fuertes** (su tabla): el plan que los toma por gente no pierde
   contra la red sola. Es donde esto puede salir mal, y el punto que hay que mirar primero: si falla, no se sigue.
4. **Contra las nueve y los desconocidos, como son:** de media no pierde más de 0.5.
5. **Contra los rivales entrenados** (`rival-bot-2` para el de la app; `rival-autojuego-promedio` y `rival-apuesta-minima`
   para el otro): lo que ganan no sube más de 1.
6. **Uno que no falla nunca,** en esos mismos finales con gente, no gana más de 2 de más.

Si falla uno, se queda la lectura de hoy, y se cuenta. **Es el tercer intento con la red de la app** (los otros dos fueron
copiar a la gente real cuatro veces y una): no habrá un cuarto con esta red. Si entra una red nueva de la corrida larga, se
mide también con ella, con los mismos límites.

## Lo medido (27 de diciembre)

El código está escrito y apagado: `real.v1` en `reads.rs`, `reads.py` y `tally.mjs`. Los tres dan los catorce números de
arriba, y sin decir nada se usa la lista de siempre.

**1. Con las manos reales: PASA.** `training/real_hands/seen.mjs`, los jugadores de los grupos impares del grupo principal:

| Manos vistas | Veces | Parecen gente, hoy | Con la nueva (límite: 60 o más) | Parecen fuertes, hoy | Con la nueva (límite: 15 o menos) |
|---|---:|---:|---:|---:|---:|
| 10 | 220,633 | 56.5 ±0.4 | 68.9 ±0.3 | 9.6 ±0.2 | 2.3 ±0.1 |
| 25 | 161,958 | 55.5 ±0.5 | **76.6 ±0.3** | 27.8 ±0.4 | **2.9 ±0.1** |
| 50 | 115,645 | 48.9 ±0.7 | **81.6 ±0.4** | 42.6 ±0.7 | **2.5 ±0.2** |
| 75 | 90,273 | 41.7 ±0.8 | **83.0 ±0.5** | 53.0 ±0.9 | **2.3 ±0.2** |

**Los que hoy parecen fuertes no juegan mejor el final: se retiran más y apuestan menos.** De cada 100 veces, en la última
ronda entre dos, con los grupos pares (los márgenes van de 0.3 a 2.3):

| | Se retira ante chica | media | grande | Apuesta si lleva | si no | Faroles: grandes | chicos |
|---|---:|---:|---:|---:|---:|---:|---:|
| Los que hoy parecen fuertes | 30.6 | 55.4 | 74.2 | 48.9 | 28.3 | 20.4 | 18.0 |
| Los demás | 28.6 | 51.4 | 68.8 | 60.5 | 34.3 | 22.2 | 22.5 |

Las dos tablas (`training/real_hands/tablas-por-lectura.json`) salen de la «gente real»: cada número se mueve hasta que en
los finales jugados contra el bot cambia lo mismo que en las manos de verdad. La de los demás queda casi igual que ella.

**Cómo se lee el punto 3, escrito antes de medirlo.** Las nueve juegan el final con la tabla de los que hoy parecen fuertes,
y el bot las ve como a jugadores sorteados entre esos mismos. De media, ni el plan con la lista nueva ni uno que los tome
siempre por gente (`strong=0.15`) puede ganar menos que la red sola. Con las dos cosas a la vez, porque la lista nueva aún
duda de algunos.

**3. Si juegan el final como los que hoy parecen fuertes: PASA, y con margen.** Lo que gana cada plan de más que la red
sola, en ciegas por cada 100 manos, con 160 finales de cada persona (semilla 11):

| Quién juega antes | Con la lectura de hoy | Con la nueva | Tomándolos siempre por gente |
|---|---:|---:|---:|
| normal, farolero y farolero sin faroles | −1.1 ±1.3 | +5.2 ±2.8 | +6.8 ±2.9 |
| se rinde | −0.1 ±0.9 | +2.8 ±1.1 | +4.7 ±1.2 |
| solo paga | −1.1 ±2.3 | +7.5 ±2.5 | +10.4 ±2.6 |
| cambia | −1.3 ±1.3 | +3.0 ±1.0 | +4.5 ±1.2 |
| no suelta una pareja | −3.7 ±2.5 | +6.5 ±2.8 | +9.7 ±3.0 |
| líder que aprieta | −0.3 ±1.4 | +1.8 ±1.2 | +2.9 ±1.3 |
| tramposo | −2.8 ±2.6 | +3.8 ±2.3 | +6.4 ±2.3 |
| **De media, las nueve** | **−1.4 ±0.7** | **+4.6 ±1.1** | **+6.5 ±1.1** |

Los tres primeros solo se distinguen en la última ronda, que aquí es la misma para todos: son los mismos finales. **Con la
lectura de hoy, calcular contra esta gente es peor que no calcular.** Con la nueva gana con las nueve, y cuanto más los
toma por gente, más gana.

**2. Si juegan el final como la gente real: PASA.** De media, la nueva gana 2.0 (±0.5) más que la de hoy; el límite era 1.

**6. Quien no falla nunca: NO PASA.** En esos mismos finales le ganaría 3.2 más que con la lectura de hoy, y el límite
era 2. Las cifras de los dos puntos, en ciegas por cada 100 manos y con 160 finales de cada persona:

| Quién juega antes | La de hoy gana, sobre la red sola | La nueva gana, sobre la de hoy | Quien no falla gana, con la de hoy | Con la nueva |
|---|---:|---:|---:|---:|
| normal, farolero y farolero sin faroles | +3.2 ±1.5 | +1.4 ±0.9 | 23.9 | 26.2 |
| se rinde | +3.9 ±1.4 | +1.3 ±0.6 | 19.5 | 21.6 |
| solo paga | +7.1 ±3.8 | +4.5 ±2.2 | 44.6 | 51.3 |
| cambia | +1.9 ±1.2 | +1.1 ±0.6 | 20.1 | 21.7 |
| no suelta una pareja | +3.3 ±2.2 | +3.2 ±1.7 | 34.1 | 39.4 |
| líder que aprieta | +2.9 ±1.4 | +0.6 ±0.4 | 16.8 | 17.6 |
| tramposo | +1.1 ±2.1 | +3.0 ±1.4 | 31.5 | 36.5 |
| **De media, las nueve** | **+3.3** | **+2.0 ±0.5** | **26.5** | **29.6** |

**Así que se queda la lectura de hoy.** Es lo que dice la regla, y el límite no se mueve. Los dos puntos tiran en sentidos
contrarios: cuanto más toma a alguien por gente, más copia, más le gana si de verdad es gente, y más deja ganar a quien se
hiciera pasar por ella hasta el final y ahí no fallara nunca. A la red sola, ese jugador le ganaría 39.6. En los finales del
punto 3 pasa lo mismo, en más grande: 17.3 con la de hoy, 26.5 con la nueva y 37.0 contra la red sola.

El 4 y el 5 se midieron también, aunque ya no decidían. **Los pasa los dos: solo falla el 6.**

- **4. Contra las nueve y los desconocidos, como son:** de media gana 0.2 (±0.1) menos que con la lectura de hoy; el límite
  era 0.5. La que más pierde es normal, 0.3 (±0.3). Los 60 desconocidos, 0.1 o menos.
- **5. Contra los rivales entrenados:** `rival-autojuego-promedio` gana 0.4 menos y `rival-apuesta-minima` 0.6 menos; podían
  ganar hasta 1 más.

## Lo que no se sabe

- **Los que hoy parecen fuertes ganan más de verdad:** después de sus primeras 75 manos, 8.4 ciegas por cada 100, y los
  que parecen gente, 2.1. Así que una parte de esos «fuertes» juega mejor. No sabemos si también en la última ronda, y si
  allí se acercan a no fallar, creerlos gente sale caro. Según la tabla del techo, compensa mientras no pasen de seis
  décimas del camino entre la gente real y uno que no falla nunca. Por eso el punto 3.
- Son manos de dinero de 2009. Un buen jugador de hoy, con números de libro, da de 0.35 a 0.57 con la lectura nueva, y con
  la de hoy cerca de 0.90 en cuanto lo ha visto 50 manos. El plan se queda a medio camino entre defenderse y cobrar.
- Un rival que entrenara contra esto podría aprender a parecer gente. Contra la lectura de hoy también.
