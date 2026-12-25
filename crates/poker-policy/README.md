# poker-policy

Todo lo que la red neuronal ve y puede hacer en una mesa SNG6, calculado igual al
entrenar, al evaluar y al jugar.

- `features`: convierte una `Observation` pública en los bytes de `observation.v2` y
  traduce las diez salidas de `discrete_bets.v2` a jugadas legales.
- `strength`: probabilidad de ganar contra manos al azar y contra ocho grupos de
  manos del rival, exacta en cada calle. `StrengthTable` la trae precalculada para
  quien juega millones de manos.
- `memory`: qué hizo cada rival en las manos anteriores del torneo, a partir de las
  apuestas públicas.
- `river_rule`: en qué decisiones de la última ronda no se permite retirarse.
- `absent_rule`: cómo quitarle las ciegas a quien se ha ido de la mesa. Estas dos reglas no las
  aprende la red, y solo las usa el modelo que las pide en su manifiesto.
- `icm`: cuánto valen las fichas en premios.
- `styles`: jugadores de reglas fijas con hábitos variables, para entrenar y medir.
- `eval`: evaluador de siete cartas, comprobado contra el certificado del motor.

La red nunca recibe cartas de otros jugadores, la semilla, ni la identidad de un
rival.

## La regla de la última ronda

Contra un solo rival que apuesta un bote o más, el bot no se retira con sus mejores manos.
Cuáles son lo dice `golden/river_rule.v1.json`: para cada precio de la apuesta, la mano más
floja que ya no se tira (256 si la regla no habla de ese precio). La tabla sale de `limits()`
en `training/pokerlab_training/selfplay/river_rule.py`, y Rust la incluye tal cual, sin
calcularla otra vez, porque algún límite cae justo en un empate al redondear. Una prueba de
Python comprueba que son la misma y otra compara el veredicto de las dos lenguas.

Para cambiar la regla hacen falta otra tabla y otro nombre: un modelo ya publicado tiene que
seguir jugando con la suya. El nombre está en `river_rule.rs`, en `river_rule.py` y en
`browser/prepare.py`. `river_rule.py` ya tiene `river_rule.v2`, que aquí no está: se está
midiendo. Usa dos tablas, una ante apuestas y la de siempre ante subidas, así que `forbids_fold`
tendría que mirar además `raises_this_street`.

## Cambiar lo que ve la red

Un modelo solo vale con las entradas con las que se entrenó. `layout_sha256` las
identifica por nombre, orden y significado, y un modelo con otra huella se rechaza al
cargarlo. El significado queda fijado en `golden/observation.v2.bin`: decisiones de
ejemplo ya codificadas que una prueba vuelve a calcular. Si esa prueba falla porque
cambiaste una entrada a propósito, reescribe el archivo y entrena de nuevo:

```powershell
$env:POKERLAB_WRITE_GOLDEN = "1"
cargo test --release -p poker-policy inputs_keep_their_meaning
Remove-Item Env:POKERLAB_WRITE_GOLDEN
```
