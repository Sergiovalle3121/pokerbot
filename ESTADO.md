# PokerLab SNG6 — Estado y mapa del proyecto

Actualizado: 2026-08-23 · Ubicación: `D:\dev\pokerlab-sng6` (migrado desde `C:\Users\sergi\Documents\Codex\2026-08-16\quie`)

## 1. Qué es esto realmente

Un **laboratorio offline de póker de torneo** (Sit & Go de 6 jugadores, No-Limit Hold'em).
Genera sus propias partidas, entrena un agente contra sí mismo y mide su fuerza estadísticamente.

Lo que **no** es, según su propia documentación (`docs/offline-threat-boundary.md`):

> "No se conecta a PokerStars ni a otra sala, no captura pantalla, no inyecta
> mouse/teclado, no lee memoria de terceros y no ofrece una API para automatizar
> juego con dinero real."

Esa frontera está escrita en el diseño, no añadida después. El proyecto también afirma
explícitamente: *"Ningún bot de póker puede ganar siempre."*

## 2. Mapa del código (133 archivos, 8.7 MB de fuente)

| Módulo | Lenguaje | LOC | Qué hace |
|---|---|---|---|
| `crates/poker-engine/` | Rust | ~2,800 | Reglas NLHE, cartas, side pots, showdown, bots baseline, replays deterministas |
| `crates/poker-eval/` | Rust | ~3,600 | SQLite, métricas, rotaciones de asiento, bootstrap IC95%, promotion gate |
| `crates/poker-server/` | Rust | ~4,400 | API HTTP/WebSocket local, inferencia ONNX con estado GRU por asiento |
| `crates/poker-batch-eval/` | Rust | ~1,900 | Protocolo de evaluación final congelado, reanudable |
| `training/` | Python | ~2,700 | PPO recurrente, liga PFSP, shaping ICM, exportación ONNX |
| `cloud/` | Python | ~1,400 | Controlador GCP Spot con aprobación manual por hash |
| `app/` | TS/React | ~1,060 | Mesa web local |

**Total: ~12,755 LOC Rust + 5,188 Python + 1,059 TS.**

## 3. Qué está genuinamente validado

Esto no son afirmaciones sueltas; hay artefactos con hash en el repo.

- **100,000 trazas** completas contra PokerKit 0.7.4 → 944,643 acciones, 86,116 con side pots, stacks finales exactos. (`crates/poker-engine/pokerkit_acceptance_2026-08-17.json`)
- **1,000,000 manos** de 7 cartas contra Treys 0.1.8 → PASS. (`docs/treys-evaluator-acceptance.json`)
- **ONNX vs PyTorch**: error máximo 1.86e-08; p99 de 2.44 ms, pico 70.3 MB.
- **165 pruebas** en verde: Rust release 94, training 46, cloud 22 y web 3.
  También pasan `cargo fmt`, Clippy release con warnings como errores, ESLint y
  TypeScript.
- Durante la validación diferencial se encontraron y corrigieron **dos bugs reales de apuestas**: subida imposible sin respondedor, y ciega grande all-in incompleta.

El motor es sólido. Esa es la parte cara de construir y ya está hecha.

## 4. El estado real del "bot"

**El modelo incluido no está entrenado.** Se llama
`ppo_sng6_gru_untrained_smoke_v1.onnx` y la interfaz lo marca `Experimental`.
Es un modelo de humo: sirve para probar que la tubería de inferencia funciona,
no para jugar bien.

Lo que hoy juega decentemente son los **seis bots heurísticos baseline**
(random, nit, TAG, LAG, calling station, shove). Son referencias de medición,
no rivales fuertes.

## 5. Vectorización completada el 2026-08-23

El cuello de botella secuencial de Task 1 ya no describe el código actual:

- Rust mantiene N torneos independientes y acepta `reset_many`/`step_many` con
  `env_id`, sin romper el protocolo escalar.
- Python conserva varios drivers persistentes, los ejecuta en paralelo y reúne
  respuestas en orden canónico.
- El collector agrupa inferencia GRU, pero conserva hidden, RNG, ICM, recompensas,
  bootstrap y GAE por entorno/asiento.
- PPO usa chunks recurrentes reales, padding y máscara válida.
- `snapshot_interval_decisions` gobierna snapshots usando transiciones learner,
  no updates ni acciones totales del motor.

### Medición real en esta laptop

Después de un barrido determinista de 20 topologías, la medición formal de 7
pares y 256 torneos por brazo produjo:

| Métrica | Escalar | Vectorial |
|---|---:|---:|
| Acciones del motor/s (mediana) | 1,765.74 | 4,749.19 |
| Torneos/s (mediana) | 7.72 | 20.77 |

Speedup geométrico **2.839×**, bootstrap IC95% **[2.600, 3.190]**, con cero
diferencias en replay hash, puestos o conteo de acciones. El benchmark end-to-end
CPU separado midió **22.20 transiciones learner/s** sobre 768 transiciones reales
y 329.34 MB de RSS pico.

El valor histórico de 2,604 acciones/s no era comparable: omitía resets y sumaba
latencias individuales. Las cifras y artefactos actuales están documentados en
`docs/task1-vectorization-report.md`.

Task 1 demuestra que la arquitectura vectorial funciona. No demuestra fuerza del
agente ni permite proyectar costo L4: ese dato exige un piloto GPU aprobado.

## 5b. Bug corregido el 2026-08-19

`crates/poker-engine/src/bin/poker_training_driver.rs`

El driver mataba el entrenamiento en **3 de cada 60 torneos (5%)** con
`engine has no actor while a hand is in progress`.

Causa: cuando las ciegas y antes cubren todos los stacks restantes, el motor
resuelve la mano completa dentro de `start_next_hand()` —corre el board, paga el
bote y vuelve a `BetweenHands`— sin exponer nunca un actor. Eso es comportamiento
correcto del motor y se vuelve común en niveles altos de ciegas. El driver leía
el estado **una sola vez, antes** de repartir, y luego exigía un actor que
legítimamente no existía.

El arreglo reparte hasta que un asiento pueda actuar de verdad o el torneo
termine. Verificado: el repro de 60 torneos pasó de 3 fallos a 0, y la regresión
`keeps_dealing_through_hands_that_settle_before_anyone_acts` falla sin el parche
con el error exacto.

Esto importa porque una corrida larga de PPO habría muerto casi con certeza:
con 5% de mortalidad por torneo, la probabilidad de completar cientos de
torneos seguidos es prácticamente nula.

## 6. Distancia real hasta Pluribus

Pluribus (CMU/Meta, 2019) no es lo mismo que este diseño:

| | Pluribus | PokerLab SNG6 |
|---|---|---|
| Algoritmo | MCCFR (blueprint) | PPO + liga PFSP |
| Búsqueda en tiempo real | **Sí** — re-solving de subjuegos con profundidad limitada | **No** |
| Formato | Cash game 6-max | Torneo SNG con ICM |
| Abstracción de acciones | Fina, dependiente de contexto | 10 buckets fijos |
| Cómputo | ~12,400 horas-núcleo | Aún sin entrenar |

La pieza que más pesaba en la fuerza de Pluribus fue la **búsqueda en tiempo real**,
no el blueprint. Aquí no existe. Un PPO sin búsqueda, con 10 acciones fijas, tiene
un techo bastante por debajo.

## 7. Ruta de mejora, por rendimiento sobre esfuerzo

1. ~~**Vectorizar el puente motor↔entrenamiento**~~ — completado y medido en Task 1.
2. **Pilotar una L4 Spot con máximo US$15**, medir transiciones learner/GPU-s y
   probar interrupción/reanudación antes de proyectar el presupuesto total.
3. **Entrenar de verdad** hasta llenar la liga PFSP y pasar el gate congelado de `validation/frozen-baseline-evaluation-plan.json`.
4. **Ampliar la abstracción de acciones** más allá de 10 buckets.
5. **Añadir búsqueda con profundidad limitada** en el momento de decidir. Es lo más difícil y lo que más fuerza daría.

## 8. Dónde vive cada cosa

- Código: `D:\dev\pokerlab-sng6`
- Datos, checkpoints y SQLite: `D:\PokerBotData` (fuera del repo, configurable con `POKERLAB_DATA_ROOT`)
- Caches de herramientas: `D:\dev\.cache\{npm,pip,tmp}`
- Git: inicializado el 2026-08-18; Task 1 está separado en commits de driver,
  entrenamiento y benchmark/documentación.

## 9. Arranque

```powershell
cd D:\dev\pokerlab-sng6
powershell -ExecutionPolicy Bypass -File scripts\start-local.ps1
```

Mesa en `http://127.0.0.1:3000`, motor en `http://127.0.0.1:3030`.
Para detener: `scripts\stop-local.ps1`.
