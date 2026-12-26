# Encargo: copiar también a la gente real en la última ronda

26 de diciembre de 2026. De la sesión de la computadora para la de la nube. El plan que calcula la última
ronda (`river_plan.v3`) copia a cuatro personas inventadas. Contra alguien que juega esa ronda como la
gente de las manos reales (`docs/manos-reales/`), **calcular no gana nada a la red sola. Copiando además a
esa gente, sí, y no se pierde nada de lo demás.** Aquí está la persona que falta, lista para escribirla.
No se enciende nada ni se toca `models/`.

## Lo medido

Con la red de la app, en los mismos finales y con las cuatro personas de hoy. El rival llega a la última
ronda jugando como los inventados y en ella hace lo que dice el informe: se retira 28, 51 y 67 de cada 100
veces ante una apuesta chica, media y grande, apuesta 62 llevando y 35 sin llevar, y farolea 22 de cada 100
cuando apuesta grande. Nadie ha visto con qué manos exactas lo hace: por eso se probó de varias maneras que
dan los mismos números. Lo que se gana de más que la red, en ciegas por cada 100 manos (media de tres
grupos: las nueve, los flexibles y los típicos; 1,300 finales):

| El otro, en la última ronda | Las cuatro, como hoy | Y la gente real, una vez | Y la gente real, cuatro veces |
|---|---:|---:|---:|
| como la inventada de siempre | +2.7 ±0.7 | +3.0 ±0.7 | +3.0 ±0.7 |
| como la real: cada fuerza hace una cosa | +0.9 ±0.9 | +5.6 ±1.0 | +7.6 ±1.1 |
| como la real, con ruido | +0.5 ±0.7 | +4.8 ±0.7 | +6.5 ±0.8 |
| como la real, con mucho ruido | +0.1 ±0.6 | +4.0 ±0.7 | +5.1 ±0.7 |
| **como la real, las tres** | **+0.5 ±0.7** | **+4.8 ±0.7** | **+6.4 ±0.8** |
| la real, pero se retira 12 puntos más | +0.3 ±0.5 | +3.3 ±0.5 | +4.1 ±0.5 |
| la real, pero se retira 12 menos | +0.8 ±0.9 | +6.3 ±1.0 | +8.8 ±1.0 |
| la real, pero farolea el doble | +0.9 ±0.7 | +5.3 ±0.7 | +6.9 ±0.8 |
| la real, pero casi no farolea | 0.0 ±0.7 | +4.3 ±0.7 | +5.9 ±0.8 |

Contra un jugador que no falla nunca, las tres protegen lo mismo. Repite estas cuentas con tus programas
antes de fiarte: aquí son de otro programa, con 120 vueltas y sin torneos enteros.

## La persona

**Nombre:** «gente real». En `people.py` (con las de copiar) y en `crates/poker-river/src/people.rs`.

**Antes de la última ronda** no sabemos aún cómo juega: en cada decisión, la media de lo que harían
«normal», «loca», «casi no se retira» y «tramposo». Para el turn calculado, lo mismo.

**En la última ronda,** esta tabla. Mira tres cosas de `Look`: si es gratis y si lleva la iniciativa
(`free`, `leads`); si no, cuánto es la apuesta (`bet`: chica hasta 0.36 botes, media con menos de 0.9, grande
el resto), y si ya van dos apuestas o más (`raises >= 2`, «otra vez»); y a cuántas manos gana (`beats`), en ocho
tramos con cortes en 0.30, 0.42, 0.54, 0.65, 0.75, 0.85 y 0.93. Números de cada 1,000:

```
gratis: pasa / apuesta poco / apuesta mucho
 sin llevar   602 315  83 | 885  92  23 | 870 109  21 | 838 144  19 | 413 535  53 | 286 654  60 |  80 692 228 |   0 607 393
 llevando     508 390 102 | 835 132  33 | 816 154  30 | 779 196  25 | 288 648  65 | 218 716  66 |  54 709 237 |   0 607 393
ante una apuesta: se retira / paga / sube
 chica        890  52  58 | 769 174  58 | 243 699  58 |  81 860  58 |  37 896  67 |  15 456 530 |   4 204 792 |   1 133 865
 media        933  29  38 | 850 112  38 | 431 531  38 | 144 818  38 |  73 883  44 |  32 453 515 |  12 298 691 |   5 256 738
 grande       960  16  25 | 910  65  25 | 775 200  25 | 227 748  25 | 131 840  29 |  64 429 507 |  28 346 626 |  14 329 658
 otra vez     965  16  19 | 915  66  19 | 837 144  19 | 730 251  19 | 409 569  22 |  66 889  45 |  30 875  95 |  16 379 605
```

**Con qué tamaño** (siempre con `look.size`, por si no es legal):
- apuesta poco: la mínima 266, un tercio 158, medio bote 377, tres cuartos 199;
- apuesta mucho: el bote 645, bote y medio 355;
- sube: el bote 750, la mínima 250.

La tabla es la media de dos maneras (cada fuerza hace una cosa, y con ruido) ajustadas para que en los
finales jugados salgan los números del informe. **Es provisional:** la «gente medida», que saldrá de las
manos una a una, la cambiará por varias tablas. Por eso conviene que el código lea la tabla de un solo sitio.

## El plan

`reads.people` ya admite nombres repetidos, y todos cuentan igual: con las cuatro y «gente real» cuatro
veces, la mitad del peso es suyo. Con una sola vez gana tres cuartas partes de eso y tarda menos.
Mide las dos y elige con esta regla: la de una vez, salvo que la de cuatro gane 1 más contra la gente real y cumpla el tiempo.
Si los nombres repetidos se juntan en uno con más peso, sale gratis.

## Qué tiene que pasar

Escrito antes de medirlo con el programa oficial. Con la red de la app y con `autojuego-promedio`, siempre
comparando en los mismos finales con el plan de hoy:

1. **Contra las nueve, como son,** de media no gana más de 0.5 menos.
2. **Contra las nueve jugando la última ronda con la tabla,** gana 2 más, o mejor, de media, y con ninguna
   pierde más de 1. Hace falta que `person()` sepa hacer «X hasta el turn y la tabla después».
3. **Contra los desconocidos típicos y flexibles, como son,** de media no gana más de 0.5 menos.
4. **Contra los rivales entrenados** (`rival-bot-2` para la app, `rival-apuesta-minima` para la otra), lo que
   ganan no sube más de 1.
5. **Tiempo** en `local/bot.wasm`: como mucho vez y media el de hoy.

Si pasa: el plan nuevo (otra versión, o la misma con otra lista), `local/bot.wasm` compilado con la persona
dentro, y las pruebas en verde. Con eso se prepara aquí la copia para el programa del dueño, que decide él.
Si aún no ha empezado el rival que practica contra la red de la app con el cálculo, que practique contra
esta versión y no contra la de hoy.

## El techo: como mucho, 0.50 de fuerte

Añadido el mismo día. Hoy, cuando alguien parece fuerte, el plan lo cree hasta 0.95 (`MOST` en `reads.rs`), y
en las manos reales parece fuerte el 28 % de la gente con 25 manos y el 53 % con 75. Aquí el otro parece
fuerte siempre, y se le cree más o menos. Son los mismos finales (1,031, y 311 de copias de la red), con la gente
real copiada cuatro veces, y en ciegas por cada 100 manos:

| Se le cree fuerte | Ganado a la gente real | Ganado a la inventada | Ganado a copias de la red | Uno que no falla nos gana, con manos de gente | Lo mismo, con manos de la red |
|---|---:|---:|---:|---:|---:|
| (la red sola) | 0 | 0 | 0 | 54.6 | 24.7 |
| 0.95 | −5.8 ±1.3 | −3.2 ±0.9 | +0.5 ±0.7 | 24.3 | 3.9 |
| 0.70 | +0.5 ±0.9 | +0.1 ±0.8 | +0.4 ±0.7 | 25.3 | 4.6 |
| **0.50** | **+4.0 ±0.8** | +1.8 ±0.8 | −0.1 ±0.6 | 26.8 | 5.8 |
| 0.35 | +6.0 ±0.8 | +2.9 ±0.8 | −0.5 ±0.7 | 28.6 | 7.1 |
| 0.15 | +7.6 ±0.9 | +3.8 ±0.8 | −1.2 ±0.7 | 32.8 | 9.7 |

Con 0.95, calcular le gana **menos que la red** a la gente real que parece fuerte: el plan se defiende de alguien
que no está. **Se elige 0.50:** de 0.95 a 0.50 se ganan 10 y se ceden 2 o 2.5; de 0.50 a 0.35 solo se ganan
2 más y se ceden otros 1.3 a 1.8. A quien engaña a la lectura no le cambia nada: ya se le creía 0.15.

**Lo que tiene que pasar,** escrito antes de medirlo con el programa oficial, 0.50 contra 0.95 en los mismos
finales:
1. Contra las nueve que juegan la última ronda con la tabla, solo cuando la lectura pasa de 0.50: gana 3 más, o mejor.
2. Contra las nueve y los desconocidos, como son: de media no pierde más de 0.5.
3. Contra los rivales entrenados: lo que ganan no sube más de 2.

En el turn calculado vale la misma pregunta, medida aparte.
