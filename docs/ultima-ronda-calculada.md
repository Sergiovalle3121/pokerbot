# Calcular la última ronda en vez de preguntarle a la red

El bot juega con su red hasta la última ronda y ahí, contra un solo rival, calcula. Todavía no está
en la app: aquí se mide si vale la pena, con las cuentas de `docs/ultima-ronda-exacta.md`.

**Cierra el hueco, pero contra gente que juega mal gana menos.** A `promedio` se le pueden ganar en
la última ronda 19.9 ciegas por cada 100 manos (±1.1), un 28.8 % de una entrada por torneo. Si
calcula, **1.4 (±0.3), un 1.9 %**, y gana más que su red contra los cuatro rivales guardados. Contra
las nueve personas inventadas gana **menos que su red: de 3.3 a 24.7 por cada 100 manos**. El
límite era 0.5: no se pone en el bot sin arreglar eso.

## Cómo calcula

- **Se enfrenta a sí mismo 400 veces.** En cada vuelta, cada mano se acerca a lo que le habría ido
  mejor (CFR). Lo hace una vez, al empezar la ronda, y sigue ese plan hasta el final de la mano.
- **No regala nada a quien no conoce.** Jugar perfecto contra unas manos deja un hueco para quien
  traiga otras: así se hundió la regla ampliada (v2). Por eso el rival del cálculo es doble. El 35 %
  de las veces trae las manos que traería el bot (el 95 %) o cualquiera (el 5 %). El resto elige la
  pareja con la que más saca de más, y si ninguna mejora lo que hoy le gana a la red, no juega.
- **Con vigilancia.** Después se calcula lo que puede ganar cada pareja del rival. Si alguna gana más
  que hoy, y la diferencia pasa del 1 % del bote, esa ronda la juega la red. Pasa menos del 1 % de
  las veces contra los rivales entrenados, y hasta el 1.4 % contra gente inventada.
- **Tarda medio segundo en un hilo** (1.1 en el 5 % más lento), con la máquina ocupada: 0.16 en
  preguntarle a la red por todas las manos y 0.37 en calcular. Ocupa unos 20 MB, 55 como mucho.

El rival del cálculo puede apostar los ocho tamaños; el bot, 33, 75, 150 % del bote y todo. Si
alguien hace algo que no está en el árbol, contesta la red: como mucho, el 0.2 % de las veces.

## Contra quién

`promedio` contra cinco copias de cada uno: 1,536 torneos y 400 finales sorteados en cada fila.
Ciegas por cada 100 manos.

| Rival | Jugando perfecto la última ronda, ganaría de más | Si el bot calcula, eso baja | El bot gana más que con su red | En % de una entrada |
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
- Si calculan los dos, cada uno gana +0.19 (±0.07), y con ningún número de jugadores vivos pierden.

## Contra gente inventada

Las personas de `people.py`, que juegan peor que el bot: cinco iguales a la vez, 1,536 torneos y 400
finales por fila. **Pierde contra las nueve** más de lo permitido (0.5 por cada 100 manos).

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

- **Por qué.** El cálculo busca que nadie le gane, no aprovechar los errores: supone que el otro trae
  las manos del bot y que las juega lo mejor posible. La red aprendió contra jugadores que se
  equivocan, y además recuerda lo que ha hecho cada uno en ese torneo.
- **Lo que gana en seguridad también cuenta.** Si esas mismas personas jugaran perfecto la última
  ronda, a la red le ganarían entre 26 y 80 ciegas más por cada 100 manos, y al que calcula, entre 8
  y 20.
- **Lo siguiente:** que en el cálculo una parte del rival juegue como la gente, con sus errores, sin
  quitar el límite que protege de los demás.

## Lo que se probó

120 finales de `promedio` contra sí mismo (la red: 20.7 ±2.0). «Obligadas» es la parte de las veces
en que el rival del cálculo trae las manos conocidas; «se escapa», las veces que una pareja gana más
que hoy y pasa del 1 % del bote.

| Obligadas | Las demás parejas | Se le gana | Gana más que la red | Se escapa | La que más, en % del bote |
|---:|---|---:|---:|---:|---:|
| 0 % | solo cuenta la que más gana | 6.5 ±0.9 | −1.1 ±0.5 | 6.0 % | +41 |
| 10 % | igual | 4.8 ±0.8 | −0.5 ±0.5 | 4.0 % | +22 |
| 20 % | igual | 4.3 ±0.8 | −0.4 ±0.5 | 4.0 % | +11 |
| 20 % | pueden no jugar | 2.6 ±0.6 | +0.5 ±0.5 | 0 % | +0.3 |
| **35 %** | pueden no jugar | 2.3 ±0.5 | +0.7 ±0.5 | 0 % | +0.7 |
| 50 % | pueden no jugar | 2.1 ±0.5 | +0.8 ±0.5 | 1.1 % | +4.6 |
| 100 % | no cuentan | 0.7 ±0.3 | +1.7 ±0.6 | **49 %** | +245 |

La última fila es el aviso: la que mejor sale contra manos conocidas deja un hueco en la mitad de
las rondas. Con el 35 %, y 200 vueltas si no se dice otra cosa:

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

Unos siete minutos por rival con dos hilos. `river_solve.py --help` explica los planes, y
`crates/poker-sim/src/river/solve.rs`, el cálculo.

## Qué cubre y qué no

- Solo la última ronda, entre dos jugadores con fichas por detrás. Lo de antes sigue igual, y si
  llegan tres, juega la red.
- Con tres o más vivos en el torneo los dos pueden perder a favor de un tercero, y ningún método
  promete nada. Por eso cada resultado se comprueba con la mejor respuesta exacta, pareja a pareja.
- «Las manos que traería» salen de preguntarle a la red por toda la mano. Si alguien juega antes
  cosas que la red no haría nunca, para el cálculo casi no tiene manos: esas rondas tienen poco peso
  aquí. La raíz segura está para eso.
- Una persona puede apostar cualquier cantidad. En el árbol solo caben ocho: al ponerlo en el bot de
  verdad hay que añadir la que apostó o contestar con la red.

**Comprobaciones.** Las pruebas de `crates/poker-sim/src/river/solve.rs` tienen casos con la solución
conocida: la apuesta que vale 0.375 botes, el punto en que pagar empieza a valer la pena (entre 0.16
y 0.17 de aire) y el ejemplo con premios y tres jugadores (paga el 48 % de las veces, y el 36 % de
las apuestas son faroles).
