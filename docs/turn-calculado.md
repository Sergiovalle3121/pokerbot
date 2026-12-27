# Calcular también el turn

Con la última ronda calculada, a la versión 2 (`autojuego-promedio` más ese cálculo) le queda un
rival que le gana 14.5 (±2.1) ciegas por cada 100 manos, y casi todo lo saca del flop y del turn. El
turn, la ronda de antes de la última, también se puede calcular cuando quedan dos. Aquí se mide si
vale la pena. **El código está hecho y apagado:** lo enciende `river_plan.v4`, que no lleva ningún
bot.

**En corto:**

- **No pasa, por poco.** Un rival que practicó 75.6 millones de jugadas contra dos redes que imitan
  el cálculo les gana 13.3 ciegas por cada 100 manos, y el límite era 12. Con solo la última ronda
  eran 16.3. Al bot que calcula de verdad, ese rival le gana 6.2 (±2.4).
- **Al rival que más ganaba le quita casi todo:** 13.7 (±2.7) de sus 14.5 ciegas por cada 100 manos.
- **A la gente le gana algo más,** copiando a los flojos: 1.8 (±0.6) más de media contra las nueve
  personas inventadas. Con ninguna pierde claramente.
- **Tarda cerca de un segundo por turn,** y unos tres en el módulo de la computadora.

## Cómo calcula

- **Se enfrenta a sí mismo 50 veces,** como en la última ronda, pero con una carta por salir. En
  cada vuelta juega el turn y 24 de las 48 últimas cartas posibles, de todos los números y palos; de
  las otras 24 recuerda lo que pasó la última vez.
- **Lo que puede hacer cada uno:** apostar un tercio, tres cuartos o un bote y medio, subir una vez
  tres cuartos del bote, o ir con todo si no pasa de cuatro botes. En la última ronda, solo apostar
  tres cuartos o ir con todo, porque ahí solo hace falta saber cuánto vale el turn: cuando sale la
  carta, esa ronda se calcula entera con todos los tamaños.
- **Contra quién:** alguien que trae las manos que traería el bot (el 95 % de las veces) o dos
  cualquiera. Si parece flojo, además copia a las cuatro personas de la última ronda, más cuanto más
  flojo parece.
- **Si le apuestan un tamaño que no estaba,** calcula otra vez con ese tamaño dentro. Lo que el bot
  ya hizo en ese turn se queda como estaba.

## Contra el rival que más gana

Es el rival nuevo de la versión 2: 75.6 millones de jugadas solo contra ella. En las dos cuentas la
última ronda ya se juega calculada, así que esto es lo que cambia el turn y nada más. 200 turns
sorteados de 1,536 torneos.

| El bot calcula el turn… | El rival deja de ganar | En % de una entrada por torneo | El bot gana de más |
|---|---:|---:|---:|
| sin copiar a nadie, con 100 vueltas y las 48 cartas en cada una | 10.7 ±2.5 | 12.1 ±3.2 | 9.0 ±2.4 |
| copiando a los flojos, con 50 vueltas y 24 cartas: como jugaría | **13.7 ±2.7** | **16.9 ±3.8** | **11.3 ±2.5** |

- **Casi todo lo que ganaba.** Le gana a la versión 2 14.5 (±2.1) ciegas por cada 100 manos, un
  19.4 % (±3.5) de una entrada por torneo. Con el turn calculado le quedarían 0.8 (±3.5), un 2.5 %
  (±5.1): no se distingue de nada. La otra cuenta le deja 3.8 (±3.3).
- **Las dos cuentas miran turns distintos** de los mismos torneos, y por eso no dan lo mismo. La
  diferencia, 3.0 (±3.7), no dice que copiar sea mejor contra este rival.
- **Casi todo sale de los turns con fichas:** de los 13.7, 9.7 son con más de 50 ciegas, y 10.1, con
  los seis jugadores todavía en el torneo.
- **No es solo este rival.** Alguien que jugara perfecto desde el turn le ganaría a la red 20.9
  (±2.8) ciegas más de las que le gana él. Al cálculo, 6.6 (±2.9) más: unas 14 menos.
- **Este rival nunca había practicado contra esto.** Con la última ronda ya pasó: uno que practicó
  contra el cálculo aprendió a ganarle. Por eso no decide él, sino el que viene ahora.

## Un rival que practicó contra esto

Nadie puede entrenar millones de jugadas contra un bot que tarda segundos en cada una. Como en la
última ronda, una red aprendió a imitar el cálculo del turn (`turn_lessons.py`), y un rival nuevo
entrenó solo contra `autojuego-promedio` con las dos alumnas (`train --target-turn-policy`, semilla
2). Con las mismas letras que en `docs/encargo-rival-con-alumna.md`:

| Lo que gana el rival, con 75.6 millones de decisiones | En ciegas por cada 100 manos | Límite |
|---|---:|---:|
| **S**: al bot con las dos alumnas, mientras aprende | **13.3** | **12** |
| B: a la red sola, 10,000 torneos | 6.8 ±1.4 | |
| De más, si el bot calcula la última ronda, 800 finales | 0.1 ±1.1 | |
| De menos, si calcula también el turn, 200 turns | 0.8 ±1.6 | |
| **L**: lo que le gana al bot que calcula las dos | 6.2 ±2.4 | 12 |

- **No pasa.** Con esa práctica, más de 12 es no pasar, y S se pasa. Se queda fuera, y no se ajusta
  nada para repetir.
- **Más de la mitad de lo que gana es de las alumnas:** de sus 13.3, al cálculo de verdad le saca
  6.2; en dinero, un 12.0 % (±3.9) de una entrada por torneo. Un rival que pudiera practicar contra
  el cálculo sacaría algo entre las dos cifras: cuánto, no se sabe.
- **Lo que le queda sale de antes del turn.** Calcular las dos últimas rondas ya casi no le quita
  nada: es lo que hay que tapar entrenando.
- **Es menos que con solo la última ronda calculada:** 16.3 (con la mitad de práctica, 9.9 y ahora
  7.8). Baja donde hay muchas fichas: con más de 50 ciegas, de 28.3 (±1.8) a 21.0 (±1.6). Con entre
  10 y 25 sube, de 4.3 (±0.8) a 6.0 (±0.8).
- **Es un solo rival de cada clase.** De una semilla a otra la medida puede cambiar unas 2 ciegas:
  los 3 que baja no son seguros.

**La alumna del turn vale para esta prueba.** El límite se escribió antes de medirla: a quien jugara
perfecto desde el turn le tenían que quedar por ganarle 13.7 o menos, la mitad del camino entre el
cálculo (6.6) y la red (20.9). Le quedan 11.9 (±2.1): cierra el 63 % (±17) de esa distancia. Con
`--turn-policy`, la herramienta cuenta desde lo que el rival le gana a la alumna, no a la red, y por
eso imprime 20.9 y 15.7. Lo que se compara es la diferencia: a la alumna se le ganan 5.3 (±2.1) más
que al cálculo, y a la red, 14.3 (±2.8) más.

**Con más lecciones aprendería mejor.** En turns que no vio, su distancia al cálculo baja de 1.58 a
0.32 con 1,024 turns, a 0.30 con 2,176, a 0.28 con 4,352 y a 0.27 con los 8,704 de ahora.

## Contra la gente

Lo que gana **de más** el bot si calcula también el turn y copia a los flojos, contra cinco iguales.
En las dos cuentas la gente juega la última ronda con sus errores, y el bot, calculada. Son 100
turns sorteados de 512 torneos por fila: pocos, y por eso los márgenes.

| Contra cinco… | La red, en ciegas por cada 100 manos | De más con el turn | De más, en % de una entrada por torneo |
|---|---:|---:|---:|
| «normal» | +57.0 ±8.2 | +2.0 ±1.6 | +4.2 ±3.2 |
| «se rinde» | +40.3 ±6.8 | −0.3 ±1.3 | −0.3 ±2.1 |
| «solo paga» | +69.1 ±9.8 | +1.9 ±1.8 | +0.7 ±3.8 |
| «farolero» | +49.7 ±7.8 | +2.8 ±1.9 | +3.4 ±5.6 |
| «farolero sin faroles» | +55.6 ±7.4 | +2.5 ±1.4 | +3.4 ±3.8 |
| «cambia» | +68.7 ±9.9 | +3.7 ±1.7 | +3.9 ±2.1 |
| «no suelta una pareja» | +100.0 ±11.7 | +3.1 ±3.0 | +2.1 ±3.7 |
| «líder que aprieta» | +60.6 ±8.0 | −0.3 ±2.3 | +0.4 ±2.2 |
| «tramposo» | +49.7 ±7.9 | +0.7 ±1.5 | +1.2 ±3.6 |
| **las nueve, de media** | | **+1.8 ±0.6** | **+2.1 ±1.2** |
| desconocidos típicos | +46.9 ±7.7 | +0.4 ±0.9 | +1.5 ±1.9 |
| desconocidos flexibles | +65.4 ±9.3 | +1.4 ±1.5 | +2.0 ±2.9 |

Con seis de las nueve gana más sin duda, y con las otras tres no se sabe. Con los desconocidos, que
son gente al azar, tampoco: lo que cambia es poco para tan pocos turns.

## Cuánto tarda

- **Cerca de un segundo por turn, con un hilo** y el programa compilado para la máquina: de 0.6 a
  1.1 en los cuatro turns en que se midió. Con el doble de vueltas tarda el doble.
- **En el módulo que correría en la computadora del dueño,** 2.7 s de media y 4.1 el que más,
  contando lo que tarda la red en contestar por todas las manos. Aquí, con la máquina ocupada; el
  proceso entero ocupa 270 MB. Después hay que sumar la última ronda, que sale en otra jugada.
- **Con 50 vueltas casi basta.** En esos cuatro turns, contra lo que saldría con ocho veces más
  cuentas, pierde menos del 1 % del bote. La red pierde ahí del 4 al 20 %.

## Qué falta

1. **Una red a la que se le gane menos antes del turn.** Es lo que busca la liga
   (`docs/continuar.md`, sección 5.3), y no salió: la mejor se deja ganar menos, pero también le
   gana menos a la gente. Con otra que pase se repite la prueba del rival, con alumnas nuevas: las
   de ahora solo valen para las manos de esta red.
2. **Gente de verdad con la que probarlo.** La gente medida, sacada de manos reales, no pasó sus
   límites (`docs/encargo-gente-medida.md`, sección 13). Lo de arriba es con gente inventada, así
   que el turn no entra en la app.
3. **El flop.** Faltan dos cartas por salir y así no cabe en una computadora: hay que cortar y
   estimar lo que queda.

## Cómo se repite

```bash
cargo build --release -p poker-sim
E=entrenamiento; A="$E/autojuego-promedio/checkpoint.pt --rounds 50 --rivers 24"
python -m pokerlab_training.selfplay.turn_solve $A --turns 200 \
  --rival $E/rival-apuesta-minima/snapshots/000288.pt \
  --among normal loca "casi no se retira" tramposo
python -m pokerlab_training.selfplay.turn_solve $A --turns 100 --tournaments 512 \
  --person normal --among normal loca "casi no se retira" tramposo    # o --strangers tipico
```

La cuenta sin copiar a nadie es la primera sin `--among`, con `--rounds 100 --rivers 48`.
