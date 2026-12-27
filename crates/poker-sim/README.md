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

Una mesa puede empezar con menos de seis jugadores: las sillas que sobran llevan el código
`EMPTY`. Cada uno trae sus 1,500 fichas de siempre y paga la misma entrada, las ciegas suben igual y
los dos primeros se reparten lo pagado como siempre, 65 % y 35 %. En esas mesas el que lleva el
código 0, que es quien aprende o a quien se mide, está siempre sentado. Con seis jugadores no
cambia nada.

Con `cash` no se juega un torneo, sino sesiones de 100 manos con ciegas fijas y sin premios. Todos
empiezan cada mano con 100 ciegas, y la mesa recuerda lo que ha hecho cada uno en toda la sesión. Lo
que se cuenta como un torneo es entonces una sesión, y lo que se gana en ella va en partes de esas
100 ciegas. Las mesas que empiezan al azar son para practicar con muchas fichas: de cada 100 manos,
en 30 todos traen las mismas, de 50 a 125 ciegas; en otras 30, también las mismas, de 125 a 300, y
en las demás cada uno trae las suyas, de 10 a 300, con dos personas al menos de 100 o más.

## La última ronda, exacta

Las cuentas de la última ronda entre dos están en `crates/poker-river`. Aquí `src/kept.rs` aparta
los finales que empiezan así y `src/ffi.rs` los lleva a Python: `river_ask` dice qué decisiones
tiene que contestar la red, con cada mano que podría tener, y `river_answer` da lo que ganaría quien
respondiera lo mejor posible y lo que gana hoy. Las cartas de quienes juegan esa ronda no se usan:
solo sirven para comprobar después que se gana lo calculado. Las de los que ya se retiraron sí, para
que cada mano valga lo que de verdad podía valer, pero quien responde elige sin verlas.

Con eso, `selfplay.river` mide cuánto se le puede ganar a una red (`docs/ultima-ronda-exacta.md`),
`selfplay.river_solve`, qué pasa si calcula en vez de preguntarle a su red
(`docs/ultima-ronda-calculada.md`), y `selfplay.river_habits`, cuánto le saca una tabla de
costumbres.
