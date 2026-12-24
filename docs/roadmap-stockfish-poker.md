# Ruta honesta hacia un «Stockfish del póker»

> **Diciembre de 2026.** Los pasos 1 y 3 de esta ruta se resolvieron de otra manera:
> un entrenador por autojuego en CPU produjo `sng6_selfplay_v1`, el modelo que hoy
> juega en la mesa. El resto del documento describe el plan original con el
> entrenador anterior y la nube; lee `docs/revision-2026-12.md` antes de seguirlo.

## Diagnóstico de partida

PokerLab ya tiene una base de investigación valiosa: un motor NLHE determinista,
un límite explícito de información, evaluación reproducible, inferencia ONNX y un
entrenador PPO recurrente vectorizado. Sin embargo, el artefacto distribuido es
un modelo de humo **sin entrenar**. La infraestructura validada no constituye
evidencia de fuerza estratégica.

La analogía con Stockfish debe entenderse como una dirección de ingeniería, no
como una promesa de juego perfecto. El póker tiene información imperfecta,
azar, múltiples jugadores y utilidad de torneo; por ello no basta con copiar la
búsqueda alfa-beta del ajedrez ni existe garantía de ganar siempre.

## Orden de trabajo

### 0. Proteger el instrumento de medida

Antes de optimizar fuerza deben permanecer congelados:

- el holdout y el gate de promoción;
- las semillas comunes y las seis rotaciones de asiento;
- la unidad estadística por torneo y los intervalos bootstrap;
- la frontera offline: sin salas, OCR, captura ni automatización de dinero real;
- la etiqueta `experimental` hasta completar satisfactoriamente el gate.

Cada cambio de algoritmo se medirá contra un candidato inmutable y contra el
mejor baseline, no solo contra la población con la que fue entrenado.

### 1. Piloto local reproducible

El primer objetivo no es fuerza, sino demostrar una actualización real,
checkpoint, reanudación exacta y mutación de pesos:

```bash
python3.12 -m venv /ruta/fuera-del-repo/training-venv
/ruta/fuera-del-repo/training-venv/bin/python -m pip install -e 'training[model]'
/ruta/fuera-del-repo/training-venv/bin/python -m pokerlab_training.cli train-phase \
  --phase pilot --run-id local-cpu-pilot-001 \
  --data-root /ruta/fuera-del-repo/pokerlab-data \
  --seed 20260826 --updates 1 --rollout-steps 8 \
  --environment-count 4 --engine-processes 2 \
  --recurrence 8 --batch-size 32 --device cpu --torch-threads 2
```

El segundo proceso debe usar la misma semilla y `--resume` sobre la raíz del
run. Se deben conservar `last_summary.json`, hashes del checkpoint y métricas
como evidencia; nunca se versionan checkpoints o rollouts en Git.

### 2. Piloto L4 Spot, con tope de US$15

No se debe lanzar una VM a partir de valores inventados. Primero hacen falta el
proyecto, zona con cuota L4 Spot, cuenta de servicio de mínimo privilegio,
prefijo `gs://` e imagen publicada por digest. Después se verifica el precio
completo vigente, se ejecuta el preflight live de solo lectura y se genera el
hash SHA-256 del plan exacto. El lanzamiento requiere una aprobación humana de
ese mismo hash; nunca se cambia automáticamente a on-demand.

El piloto debe incluir:

1. una corrida corta desde cero;
2. confirmación de sincronización remota del run completo;
3. interrupción deliberada de la instancia Spot;
4. nueva instancia y nuevo run ID que reanude desde el prefijo sincronizado;
5. verificación de contadores, liga, optimizador y RNG reanudados;
6. mediciones de transiciones learner/s, GPU-s, utilización, RSS/VRAM y pérdida
   máxima de trabajo entre sincronizaciones.

Solo esas mediciones permiten estimar si el presupuesto principal alcanza. Las
acciones del motor por segundo y las transiciones learner por segundo no son
intercambiables.

### 3. Primera liga entrenada

Con el costo ya medido, se entrena hasta poblar la liga PFSP y se evalúan
snapshots periódicos fuera de muestra. Deben vigilarse, como mínimo:

- ROI e IC95% por lineup y agregado;
- diferencia pareada contra el mejor baseline;
- entropía, KL, clipping, error de valor y norma de gradiente;
- distribución de acciones por calle y profundidad de stack;
- explotabilidad aproximada mediante atacantes independientes;
- sensibilidad a asiento, semilla y estilos raros.

La selección se hace con el protocolo congelado, no con la recompensa de
entrenamiento. Si el límite inferior no mejora, se detiene el gasto y se analiza
la causa antes de escalar decisiones.

### 4. Aumentar el techo algorítmico

PPO con diez acciones fijas puede producir un baseline aprendido fuerte, pero
no justifica por sí solo la aspiración de sistema de referencia. Las mejoras se
incorporarán como ablaciones independientes:

1. abstracción de apuestas dependiente del contexto y más granular;
2. población de oponentes/atacantes que busquen exploits del candidato;
3. blueprint basado en regret minimization o una comparación rigurosa contra
   el blueprint PPO;
4. re-solving de subjuegos con presupuesto de latencia y caché reproducible;
5. destilación del resultado de búsqueda para mejorar la política barata.

Cada etapa exige una comparación pareada, costo por decisión y regresiones de
privacidad/determinismo. Una mejora media sin intervalo de confianza suficiente
no se promociona.

## Criterios de salida inmediatos

La siguiente entrega queda definida por resultados observables:

- piloto local con dos actualizaciones separadas por una reanudación exacta;
- plan L4 inmutable, costo máximo menor o igual a US$15 y aprobación de hash;
- interrupción/reanudación Spot demostrada sin relajar el controlador;
- proyección de presupuesto basada en transiciones learner/GPU-s reales;
- primer candidato evaluado, todavía `experimental`, contra el holdout.

Hasta completar esos puntos no hay base empírica para afirmar que el agente es
fuerte, y mucho menos que sea el equivalente a Stockfish.
