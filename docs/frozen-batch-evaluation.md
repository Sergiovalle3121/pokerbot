# Protocolo congelado de evaluación SNG6

## Separación de rutas

`poker-batch-eval` es un ejecutable offline y no usa HTTP, WebSocket ni el
límite de 1,000 torneos del servidor local. Ese límite sigue siendo apropiado
para una corrida interactiva corta de la UI, pero sus resultados no satisfacen
la geometría, pares ni rotación de aceptación y por tanto no pueden promover un
agente.

## Unidad estadística y geometría

El plan contiene `N` bloques de semilla. Los mismos `N` valores derivados por
`splitmix64_by_block.v1` se reutilizan en todos los lineups. Dentro de cada
bloque, `RotationSchedule::cyclic` ubica al candidato una vez en cada uno de los
seis asientos. Por tanto:

- torneos por lineup: `6 × N`;
- torneos candidatos totales: `7 × 6 × N`;
- torneos físicos jugados incluyendo el par: `2 × 7 × 6 × N`.

El valor de aceptación es `N=16,667`: 100,002 muestras por lineup, 700,014
muestras candidatas y el mismo número de torneos pareados. La primera corrida
completa fue la de `sng6_selfplay_v1`: su plan y su reporte son
`validation/sng6-selfplay-v1-plan.json` y `validation/sng6-selfplay-v1-report.json`.
Los del mismo bot con la regla de los ausentes, como juega hoy en la app, son
`validation/sng6-selfplay-v1-absent-rule-plan.json` y
`validation/sng6-selfplay-v1-absent-rule-report.json`.

Los lineups homogéneos colocan cinco instancias independientes de su estilo. El
lineup `mixed` usa `nit`, `tag`, `lag`, `calling_station` y
`shove_push_fold`. Ningún bot comparte estado privado.

## Pares

Para cada asignación se juega primero el candidato y luego
`best_known_baseline_tag_v1` en el mismo asiento, contra los mismos estilos y
con la misma semilla del torneo. El plan congela tanto el identificador como la
justificación de selección del baseline. Un sample sin exactamente un par se
considera incompleto.

## Precommit y reanudación

`PrecommittedEvaluationPlan` contiene el plan y SHA-256 de su JSON canónico. La
carga recalcula el hash; `run` y `finalize` además exigen
`--approve-plan-hash`. Un cambio de semilla, candidato, lineup, umbral o tamaño
invalida la aprobación.

El repositorio incluye el plan baseline
`validation/frozen-baseline-evaluation-plan.json`, con hash
`489051b283d1abe29caa921d2de9f5e2d342ee735f0bc119b5155752f43df170`.
Ese plan evalúa al TAG de reglas fijas, no a un modelo entrenado: para medir un
modelo se crea otro plan con `plan-onnx`. Sus 700,014 muestras no se han ejecutado.

El log JSONL es un prefijo determinista del plan. Al reanudar, cada línea se
contrasta con el lineup, semilla, rotación y asiento esperados para su ordinal.
Una línea corrupta, extra o fuera de orden aborta; no se salta trabajo. La única
excepción es una última línea a medio escribir, como la que deja un apagón: se
descarta y su torneo se vuelve a jugar con el mismo resultado. El checkpoint de
progreso puede reconstruirse desde ese prefijo.

`--threads` reparte los torneos en bloques y los escribe en el orden del plan, así
que el log es el mismo con cualquier número de núcleos.

## Promoción

Al finalizar se llama `build_evaluation_report` para ROI, premios, puestos,
cobros, bootstrap y diferencia pareada. Después se añade el gate batch. La
etiqueta final sólo puede ser `strong` si pasan tanto las reglas métricas como
las seis condiciones estructurales descritas en el README del runner.

Como los premios del SNG son discretos, el bootstrap agrupa resultados
idénticos y muestrea sus conteos mediante una multinomial exacta construida con
binomiales condicionales. Conserva el bootstrap no paramétrico y evita un bucle
de tamaño `muestras × iteraciones` durante la finalización.

Los planes de humo por debajo de 100,000 torneos por lineup son válidos para
probar código, pero quedan cerrados a promoción aun si su ROI observado fuera
positivo.

## Candidato ONNX

`CandidateBackend::Onnx` congela rutas absolutas canónicas y SHA-256 tanto del
modelo como del manifiesto, además de `agent_id`, `artifact_status`, `trained` y
las versiones de observación y acciones, que deben ser ambas v2. El runner
carga una `ModelFactory` verificada por hilo y crea estado y RNG
independientes por torneo y asiento. Los rivales son baselines y el par conserva
semilla y asiento, sustituyendo únicamente al candidato por TAG.

Una decisión fallback tiene un SHA distinto al ONNX congelado y aborta el job
antes de aplicarse; nunca se convierte silenciosamente en una muestra ONNX. La
promoción añade `candidate_training_provenance` y fuerza `experimental` salvo
que el manifiesto congelado y revalidado declare simultáneamente
`trained=true` y `artifact_status=trained_candidate`. Ese status, a su vez,
requiere `verification.training_checkpoint_verified=true` en el validador Rust.
