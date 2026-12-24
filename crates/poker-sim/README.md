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
