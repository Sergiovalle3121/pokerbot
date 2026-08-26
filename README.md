# PokerLab SNG6

Laboratorio local y privado de Texas Hold'em no-limit para seis jugadores. Incluye una mesa web en español, motor determinista en Rust, bots baseline independientes, replays, persistencia SQLite, evaluación estadística, un actor PPO recurrente y un controlador de trabajos Spot que falla de forma cerrada.

PokerLab no automatiza salas, no lee pantallas y no juega por dinero real. Ningún bot de póker puede ganar siempre. El modelo incluido inicialmente es de prueba/experimental; la etiqueta `strong` solo se habilita al superar el protocolo congelado de evaluación.

## Estado de esta entrega

- Preset `sng6_regular_65_35_v1`, 1,500 fichas, 12 manos por nivel y premios 390/210.
- Motor NLHE con ciegas, botón heads-up, apuestas no-limit, short all-ins, reapertura, side pots, showdown y eliminaciones simultáneas.
- Límite de información explícito: un agente recibe solo su `Observation`; la semilla y las cartas rivales vivas quedan selladas.
- Seis estilos baseline: random, nit, TAG, LAG, calling station y shove push-fold.
- API HTTP/WebSocket local y base SQLite en `D:\PokerBotData` por defecto.
- Mesa React/Vite con modo humano, modo automático, historial, estructura y paneles de evaluación/modelos.
- PPO GRU-256 con máscara de diez acciones, ICM telescópico con `gamma=1`, liga PFSP 60/30/10, checkpoints/reanudación y exportación ONNX.
- Inferencia ONNX Runtime CPU dentro del servidor Rust, con estado GRU/RNG independiente por asiento, timeout y fallback identificado por su hash real.
- Benchmark local reproducible del ONNX de humo: 10,000 decisiones, p99 y working set registrados en `docs/onnx-runtime-benchmark.json`.
- Controlador Google Cloud Spot con dry-run por defecto, presupuesto por fases, verificación de precio, aprobación por SHA-256 y sin fallback a on-demand.
- Evaluador batch offline con siete lineups congelados, semillas comunes, seis rotaciones, pares contra baseline, checkpoint/reanudación y gate fail-closed.

No se ha ejecutado entrenamiento facturable en Google Cloud. El piloto local sí recorre el motor Rust, actualiza pesos PPO, aplica shaping ICM, genera snapshots y reanuda modelo/optimizador/RNG. Sigue siendo secuencial; antes de gastar se debe medir throughput y confirmar manualmente el hash exacto previsto por el controlador.

## Inicio local

Requisitos instalados en esta PC: Node.js 22, Python 3.12, Rust y MSVC Build Tools.

```powershell
npm install
npm run build
cargo build --release -p poker-server
powershell -ExecutionPolicy Bypass -File scripts\start-local.ps1
```

El lanzador inicia el motor en `http://127.0.0.1:3030`, la interfaz en `http://127.0.0.1:3000` y abre el navegador. Para detener ambos:

```powershell
powershell -ExecutionPolicy Bypass -File scripts\stop-local.ps1
```

Los PID se guardan en `D:\PokerBotData\run`; los datos y checkpoints permanecen fuera del repositorio. Se puede cambiar la ubicación con `POKERLAB_DATA_ROOT`.
El lanzador rechaza puertos ocupados, genera un bearer efímero, fija el origen exacto, verifica la identidad de ambos servicios y reconstruye artefactos desactualizados. En la mesa se puede escoger bots heurísticos o el ONNX de humo, que aparece siempre como **sin entrenar / experimental**.

## Pruebas

```powershell
powershell -ExecutionPolicy Bypass -File scripts\test-all.ps1
```

Ese comando ejecuta build web, HTML, ESLint, TypeScript, `cargo fmt`, todos los tests Rust, `clippy -D warnings`, cloud y training. `scripts\test-local-e2e.ps1` añade HTTP, sesión, privacidad viva, WebSocket, acción stale, ONNX real, replay, SQLite y reinicio.

Para las pruebas completas de PyTorch/ONNX use un entorno aislado:

```powershell
py -3.12 -m venv work\training-venv
work\training-venv\Scripts\python -m pip install -e "training[test]"
work\training-venv\Scripts\python -m pytest training\tests
```

Validaciones de aceptación ya ejecutadas en esta PC:

- 100,000 trazas completas contra PokerKit 0.7.4: 944,643 acciones, 86,116 trazas con side pots y 100,000 vectores finales exactos; las normalizaciones representacionales están enumeradas en `crates/poker-engine/pokerkit_acceptance_2026-08-17.json`.
- 1,000,000 manos de siete cartas contra Treys 0.1.8: PASS.
- OpenSpiel CFR+ solo como diagnóstico pequeño: Kuhn y Leduc pasaron los umbrales congelados; esto no certifica SNG6.
- ONNX/PyTorch CPU: error absoluto máximo `1.862645149230957e-08`; benchmark de 10,000 estados p99 `2.441 ms`, pico de proceso `70.3 MB`.

## Estructura

```text
app/                       interfaz local React/Vite
crates/poker-engine/       reglas, evaluador, bots y replays deterministas
crates/poker-eval/         SQLite, bootstrap, rotaciones y promotion gate
crates/poker-batch-eval/   protocolo final offline, precommit y reanudación
crates/poker-server/       API HTTP/WebSocket y servicio local
training/                  PPO recurrente, PFSP, ICM y exportación ONNX
cloud/                     controlador Spot con aprobación manual
docs/                      contratos de evaluación, replay y seguridad
scripts/                   lanzadores y verificación integral
models/                    artefactos de inferencia y manifests
```

## Entrenamiento y nube

La secuencia de trabajo y los criterios medibles para evolucionar desde el
modelo de humo hasta un agente competitivo están documentados en
[`docs/roadmap-stockfish-poker.md`](docs/roadmap-stockfish-poker.md). El plan
separa integración, piloto Spot, liga, evaluación y mejoras algorítmicas para no
confundir throughput con fuerza.

El controlador no hace llamadas ni crea recursos salvo que se proporcionen simultáneamente un precio completo verificado en las últimas 24 horas, una imagen inmutable, preflight live satisfactorio, el hash exacto del plan, `--execute` y la variable de opt-in. Consulte `cloud/README.md` antes de cualquier uso.

Ejemplo que solo genera un plan local:

```powershell
py -3.12 -m cloud.pokerlab_cloud.cli plan --help
```

Los límites reservados son US$15 piloto, US$165 entrenamiento principal, US$50 atacantes, US$40 evaluación y US$30 de contingencia no gastable por el lanzador.

## Criterio de fuerza

La evaluación final usa torneos como unidad estadística, semillas comunes, rotación completa de asientos e IC95% bootstrap. Solo se etiqueta `strong` si el límite inferior del ROI agregado es positivo, la diferencia pareada contra el mejor baseline también es positiva y ningún lineup holdout tiene ROI estimado menor a -5%. Además exige los siete lineups, pares completos y al menos 100,000 torneos por lineup. El plan baseline precommitted está en `validation/frozen-baseline-evaluation-plan.json`; no se ejecutaron sus 700,014 muestras. La evaluación corta de la UI nunca es una ruta de certificación. Si no se cumple cualquier condición, el agente permanece `experimental`.

## Licencia y alcance

El código de los crates Rust se entrega bajo MIT según sus manifests. El andamiaje de entrenamiento está marcado como propietario en su paquete. Este proyecto es exclusivamente para investigación y simulación privada.
