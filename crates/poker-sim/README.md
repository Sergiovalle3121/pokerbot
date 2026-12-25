# poker-sim

Simulador para entrenar y medir: miles de torneos a la vez sobre `poker-engine`,
que sigue siendo el único que conoce las reglas. Se detiene cada vez que una red
debe decidir, entrega todas las posiciones juntas y recibe una acción por mesa.

Se usa desde Python (`pokerlab_training.selfplay.simulator`) a través de una
interfaz C:

```powershell
cargo build --release -p poker-sim
```

Es el único crate que activa `privileged-training`. Las cartas de todos llegan al
crítico y al cálculo de la recompensa, que solo existen al entrenar; la entrada de la
red que juega es siempre la pública de `poker-policy`.

Para medir resultados se fija un número de torneos por mesa (`quota`). Cortar todas
las mesas a la vez dejaría fuera los torneos largos, que son los que salieron bien, y
el ROI saldría más bajo de lo real.

## La última ronda, exacta

`src/river.rs` calcula la mejor respuesta a una red en la última ronda entre dos jugadores. El
simulador aparta los finales que empiezan así, `river_ask` dice qué decisiones tiene que
contestar la red, con cada mano que podría tener, y `river_answer` da lo que ganaría quien
respondiera lo mejor posible y lo que gana hoy. Las cartas de quienes juegan esa ronda no se
usan: solo sirven para comprobar después que se gana lo calculado. Las de los que ya se retiraron
sí, para que cada mano valga lo que de verdad podía valer, pero quien responde elige sin verlas.
Lo usa `pokerlab_training.selfplay.river`; los
resultados están en `docs/ultima-ronda-exacta.md`.

`src/river/solve.rs` va más allá: calcula cómo jugar esa ronda en vez de preguntarle a la red, sin
que ninguna pareja del rival gane más que hoy. Lo usa `selfplay.river_solve`; los resultados están
en `docs/ultima-ronda-calculada.md`. `src/river/table.rs` juega la ronda con una tabla de costumbres
(`selfplay.river_habits`).
