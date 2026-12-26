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

## El bot que calcula la última ronda

**Regla del 25 de diciembre de 2026. La aprobó el dueño antes de que hubiera ningún resultado.**
Vale solo para un bot con `river_plan` en su manifiesto. Lo demás del protocolo no cambia.

Un bot así tarda unos 3 segundos por torneo: el protocolo entero le llevaría muchos días. Por eso
lo juegan entre los dos, su red y él:

1. **Su red sola, sin calcular, juega el protocolo entero:** 700,014 torneos. Tiene que ganar un
   +158.6 % o más y sacar la etiqueta `strong`, como siempre.
2. **El bot completo, con el código de la app, juega los primeros 500 bloques del mismo plan:**
   21,000 torneos. Cada uno se compara con el de su red en el mismo lineup, con la misma semilla y
   en el mismo asiento. Ese ya está en el registro del punto 1 y no se repite.
3. **Pasa** si lo que gana la red en el punto 1, más la diferencia media del punto 2, menos el
   margen del 95 %, llega a +158.6 %.
4. **Si el margen cruza el +158.6 %, se amplía una sola vez,** a 2,000 bloques (84,000 torneos), con
   la misma cuenta. Si todavía lo cruza, no pasa, y decide el dueño. No hay ninguna otra parada ni
   repetición.

**El margen.** Los 42 torneos de un bloque comparten semilla, así que cada bloque cuenta como un
solo dato. Si `x` es lo que gana la red en un bloque (hay `N`) y `d` lo que cambia al calcular (hay
`n`), la varianza de la suma es `s²(x)/N + s²(d)/n + 2·cov(x, d)/N`, y el margen, 1.96 veces su
raíz. El último término está porque los `n` bloques entran en las dos cuentas. Con `n = N` sale el
margen de siempre, el de los resultados del bot completo.

**Que se pueda repetir.** El evaluador no pone reloj: una ronda la juega la red por la vigilancia
del 1 % o por un tope de trabajo, que es el mismo en cualquier computadora. En otro tipo de
procesador, el redondeo de la red puede cambiar alguna jugada suelta. Si una ronda no se puede
calcular por un error, se para y no hay informe.

`plan-onnx --network-alone` congela que ese plan lo juega la red, y `run-whole-bot` juega después la
parte del bot completo en la misma carpeta. Su informe, `whole-bot-report.json`, dice por separado y
con su margen lo que gana la red sola, la diferencia y la suma, en total y por lineup; en cuántos
torneos calculó, y cuántas rondas jugó la red por la vigilancia del 1 % o por el tope.

`publish` pide los dos informes, del mismo plan, y la pestaña Evaluación dice quién jugó cada parte.
La app no enseña `strong` si falta alguna de las dos.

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
