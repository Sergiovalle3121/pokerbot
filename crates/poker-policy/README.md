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
- `icm`: cuánto valen las fichas en premios.
- `styles`: jugadores de reglas fijas con hábitos variables, para entrenar y medir.
- `eval`: evaluador de siete cartas, comprobado contra el certificado del motor.

La red nunca recibe cartas de otros jugadores, la semilla, ni la identidad de un
rival.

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
