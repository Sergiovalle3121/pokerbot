# poker-batch-eval

Evaluador offline separado de la API/UI. Es la única ruta diseñada para el
protocolo final congelado; el endpoint local del servidor conserva su límite
corto para demostraciones y nunca puede producir una etiqueta `strong` válida.

El protocolo v1 usa exactamente siete lineups:

1. `random`
2. `nit`
3. `tag`
4. `lag`
5. `calling_station`
6. `shove_push_fold`
7. `mixed`

Cada semilla común genera seis torneos con rotación completa. La geometría es
`7 × 6 × N`. El valor predeterminado `N=16,667` produce 100,002 torneos por
lineup y 700,014 torneos totales. Cada torneo candidato tiene un torneo pareado
contra `best_known_baseline_tag_v1` con la misma semilla y asiento.

## Flujo seguro

Compilar y crear el plan, sin ejecutar la evaluación:

```powershell
cargo build --release -p poker-batch-eval
target/release/poker-batch-eval.exe plan `
  --output validation/frozen-evaluation-plan.json `
  --candidate-id candidate_baseline_tag_v1 `
  --candidate-baseline tag
target/release/poker-batch-eval.exe inspect `
  --plan validation/frozen-evaluation-plan.json
```

`plan` imprime el SHA-256 canónico. `run` exige repetirlo manualmente:

```powershell
target/release/poker-batch-eval.exe run `
  --plan validation/frozen-evaluation-plan.json `
  --approve-plan-hash <HASH_EXACTO> `
  --output-dir D:/PokerBotData/evaluations/final-v1
```

Hay dos formas de hacer una prueba corta. Un plan creado con `--seed-blocks 2`
termina y escribe su reporte, siempre con la etiqueta `experimental`. Con
`--max-additional-jobs 10` al correr, la corrida queda `partial` y sin reporte;
para continuarla se repite `run` con `--resume` y el mismo hash.

Para congelar y ejecutar el protocolo completo con el modelo entrenado:

```powershell
target/release/poker-batch-eval.exe plan-onnx `
  --output D:/PokerBotData/evaluations/selfplay-plan.json `
  --plan-id sng6-selfplay-v1 `
  --model-path models/sng6_selfplay_v1.onnx `
  --manifest-path models/sng6_selfplay_v1.manifest.json
target/release/poker-batch-eval.exe run `
  --plan D:/PokerBotData/evaluations/selfplay-plan.json `
  --approve-plan-hash <HASH_EXACTO> `
  --output-dir D:/PokerBotData/evaluations/selfplay `
  --threads 4 --strength-table D:/PokerBotData/strength_v1.bin
```

- `--threads N` reparte los torneos entre núcleos; si no se indica, usa todos. El
  resultado es idéntico byte a byte al de un solo núcleo, y una corrida se puede
  reanudar con otro número.
- `--strength-table` usa la fuerza de las manos ya calculada en vez de calcularla en
  cada decisión. No cambia ninguna jugada, solo tarda menos de la mitad. El archivo
  (290 MB) se crea la primera vez; si en esa ruta hay otra cosa, no se toca.
  También se lee de `POKERLAB_STRENGTH_TABLE`.

`plan-onnx` carga el mismo código que usa la app, verifica el manifiesto canónico y
congela rutas absolutas canónicas, SHA-256 de modelo/manifiesto, `agent_id`,
`artifact_status`, `trained` y las versiones de observación y acciones
(`observation.v2` con `discrete_bets.v2`). `run` revalida el contrato antes de
crear archivos. Cada torneo/asiento recibe un agente nuevo con seed
reproducible; los demás asientos son baselines. El par usa la misma semilla,
asiento y rivales, sustituyendo sólo al candidato por TAG.

Archivos del directorio de salida:

- `plan.lock.json`: copia inmutable del plan aprobado;
- `samples.jsonl`: prefijo ordenado y validado al reanudar;
- `progress.json`: checkpoint reemplazable; el JSONL es la autoridad;
- `run.lock`: impide que dos corridas escriban a la vez en el mismo directorio;
- `evaluation-report.json`: sólo aparece al completar exactamente el plan;
- `whole-bot-samples.jsonl` y `whole-bot-report.json`: lo mismo, de `run-whole-bot`.

## Un bot que calcula la última ronda

Con `river_plan` en su manifiesto, el bot tarda unos 3 segundos por torneo y no puede jugar todo
el plan. Lo juega su red sola, y el bot completo repite una parte; la regla está en
[`docs/frozen-batch-evaluation.md`](../../docs/frozen-batch-evaluation.md). Se añade
`--network-alone` a `plan-onnx` y, cuando acaba `run`, se sigue con los mismos datos:

```powershell
target/release/poker-batch-eval.exe run-whole-bot `
  --plan D:/PokerBotData/evaluations/selfplay-plan.json `
  --approve-plan-hash <HASH_EXACTO> `
  --output-dir D:/PokerBotData/evaluations/selfplay `
  --threads 4 --strength-table D:/PokerBotData/strength_v1.bin
```

Son 21,000 torneos: unas cinco horas con cuatro núcleos. Si se corta, se repite con `--resume`.
`verdict` dice si pasa (`Passes`), si no (`Fails`) o si el margen no deja saberlo (`Undecided`). La
ampliación, si hace falta, la juega sola. Un plan corto sirve para probarlo y siempre dice
`Experimental`.

## Gate fail-closed

Aunque las métricas base resultaran positivas, la etiqueta se fuerza a
`experimental` si falta cualquiera de estas condiciones:

- los siete lineups exactos;
- la geometría completa `7 × 6 × N`;
- el mismo conjunto de semillas en cada lineup;
- las seis rotaciones por cada bloque;
- un par contra el baseline congelado por cada torneo;
- al menos 100,000 torneos en cada lineup.

La selección ONNX se ejecuta mediante la misma `ModelFactory` de
`poker-server`, sin duplicar runtime. Si un error produce una decisión con
identidad fallback, el job aborta antes de aplicar esa acción o escribir la
muestra. Además, el reporte añade el criterio visible
`candidate_training_provenance`: sólo `trained=true` junto con
`artifact_status=trained_candidate` puede pasar.

`docs/revision-2026-12.md` explica qué no mide este criterio.

Detalles del contrato en
[`docs/frozen-batch-evaluation.md`](../../docs/frozen-batch-evaluation.md).
