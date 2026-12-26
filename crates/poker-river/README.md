# poker-river

La última ronda entre dos jugadores, calculada. Ahí no queda suerte: no falta ninguna carta, así que
se puede contar todo lo que puede pasar con cada pareja de cartas. También sabe calcular el turn, la
ronda de antes, con las 48 cartas que pueden salir después. Está apagado y midiéndose.

- `lib.rs`: cuánto ganaría quien respondiera lo mejor posible a una red, y cuánto gana hoy
  (`docs/ultima-ronda-exacta.md`).
- `solve.rs`: cómo jugar esa ronda en vez de preguntarle a la red, sin que ninguna pareja del rival
  gane mucho más que hoy: un 1 % del bote como mucho, que es lo que se le deja pasar
  (`docs/ultima-ronda-calculada.md`).
- `play.rs`: lo mismo, jugado en una mesa. Es lo que usa el bot de la app si su manifiesto trae
  `river_plan`: calcula al empezar la ronda, sigue ese plan y, si le apuestan un tamaño que no
  estaba, calcula otra vez con ese tamaño dentro. Dice también cuándo juega la red.
- `turn.rs`: cómo jugar el turn. En cada vuelta juega la mitad de las últimas cartas que pueden
  salir y se acuerda de lo que pasó con las otras. Tarda cerca de un segundo en un hilo. Lo usa
  `play.rs` si el plan trae `turns` (`river_plan.v4`), que hoy no lleva ningún bot; la última ronda
  empieza entonces con las manos que deja ese cálculo.
- `turn/front.rs`: contra quién se calcula el turn, con los errores de la gente que se copia, y
  cuánto le gana el resultado a alguien que juega como de verdad juega.
- `lessons.rs` y `turn/lessons.rs`: jugadas de la última ronda y del turn con lo que haría el
  cálculo, para enseñárselas a una red (`river_lessons.py` y `turn_lessons.py`).
- `people.rs`: la gente inventada de `people.py`, y a quién se parece quien está delante. Solo hace
  falta si el plan copia a la gente. En `people/tables.json` está la que juega según una tabla, como
  la «gente real» de `docs/encargo-copiar-gente-real.md`.
- `table.rs`: la ronda jugada con una tabla de costumbres que cabe en la memoria de una persona.
- `spot.rs`: el principio de una de esas rondas, visto desde un asiento.

**Solo usa lo que ve quien juega:** su `Observation`, lo que recuerda de la mesa y sus dos cartas.
No conoce el simulador ni activa `privileged-training`; una prueba cambia las cartas que nadie
enseñó y comprueba que la jugada es la misma.

Lo usan `poker-server`, para jugar, y `poker-sim`, para medir desde Python. Que las dos cosas dan lo
mismo lo comprueba `the_rivers_are_played_as_they_were_measured`, en `poker-server`, con todas las
jugadas de la última ronda de los torneos de `golden/`: la primera de cada final y las siguientes.
`river_plan.v1.json` es del plan de siempre, y `river_plan.v2.json`, del que copia a la gente. Los
escribe `training/tools/river_cases.py`, y hay que escribirlos otra vez si cambian el bot de la app
o el cálculo:

```bash
python training/tools/river_cases.py entrenamiento/bot/checkpoint.pt models/sng6_selfplay_v1 \
  crates/poker-river/golden/river_plan.v1.json --tournaments 20
```
