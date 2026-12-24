# PokerLab SNG6 — Estado y mapa del proyecto

Actualizado: 2026-12-24 · Ubicación: `D:\dev\pokerlab-sng6`

## 1. Qué es esto realmente

Un **laboratorio offline de póker de torneo** (Sit & Go de 6 jugadores, No-Limit Hold'em).
Genera sus propias partidas, entrena un agente contra sí mismo y mide su fuerza estadísticamente.

Lo que **no** es, según su propia documentación (`docs/offline-threat-boundary.md`):

> "No se conecta a PokerStars ni a otra sala, no captura pantalla, no inyecta
> mouse/teclado, no lee memoria de terceros y no ofrece una API para automatizar
> juego con dinero real."

Esa frontera está escrita en el diseño, no añadida después. El proyecto también afirma
explícitamente: *"Ningún bot de póker puede ganar siempre."*

## 2. Mapa del código

| Módulo | Lenguaje | Líneas | Qué hace |
|---|---|---:|---|
| `crates/poker-engine/` | Rust | ~4,400 | Reglas, botes laterales, showdown, bots de reglas fijas, repeticiones |
| `crates/poker-policy/` | Rust | ~4,000 | Lo que ve el bot: fuerza de la mano, apuestas, ICM y memoria de cada rival |
| `crates/poker-sim/` | Rust | ~1,700 | Miles de mesas a la vez para entrenar |
| `crates/poker-eval/` | Rust | ~3,800 | SQLite, métricas, rotaciones de asiento, bootstrap, criterio de promoción |
| `crates/poker-server/` | Rust | ~6,300 | Servidor local, mesa para varias personas, inferencia ONNX |
| `crates/poker-batch-eval/` | Rust | ~1,600 | Protocolo de evaluación congelado, reanudable y en varios núcleos |
| `training/` | Python | ~9,500 | Entrenamiento por autojuego (`selfplay/`), entrenador anterior y exportación |
| `cloud/` | Python | ~1,900 | Controlador de Google Cloud con aprobación manual |
| `app/` | TypeScript | ~2,000 | Mesa web |

## 3. Qué está genuinamente validado

El resultado de las dos primeras está guardado en el repositorio, con la semilla para
repetirlas.

- **100,000 trazas** completas contra PokerKit 0.7.4 → 944,643 acciones, 86,116 con side pots, stacks finales exactos. (`crates/poker-engine/pokerkit_acceptance_2026-08-17.json`)
- **1,000,000 manos** de 7 cartas contra Treys 0.1.8 → PASS. (`docs/treys-evaluator-acceptance.json`)
- **El modelo exportado juega igual que el entrenado.** El exportador compara ambos
  en miles de posiciones y no escribe el archivo si difieren.
- **271 pruebas** en verde: Rust 164, entrenamiento 69, nube 22 y web 16.
  También pasan `cargo fmt`, Clippy con avisos como errores, ESLint y TypeScript.
- Durante la validación diferencial se encontraron y corrigieron **dos bugs reales de apuestas**: subida imposible sin respondedor, y ciega grande all-in incompleta.

El motor es sólido. Esa es la parte cara de construir y ya está hecha.

## 4. El estado real del "bot"

**El modelo incluido está entrenado y es el rival por defecto de la mesa.** Se llama
`sng6_selfplay_v1.onnx`. Jugó unos 100 millones de manos contra sí mismo, contra sus
versiones anteriores y contra estilos fijos al azar, en 4.0 horas con
4 núcleos.

Los resultados están en el README y en la pestaña **Evaluación** de la app. Les gana
con claridad a los bots de reglas fijas, también a los que se reservaron para la
prueba. **No está demostrado** que les gane a jugadores humanos fuertes: nadie lo ha
medido. Tiene un punto débil medido: con muchas fichas es demasiado cauto, y un rival
entrenado solo contra él le roba las ciegas.

El modelo de humo `ppo_sng6_gru_untrained_smoke_v1.onnx` sigue en el repositorio solo
para probar que los modelos antiguos todavía cargan.

## 5. Vectorización completada el 2026-08-23 (entrenador anterior)

> Histórico. Esta sección y la 5b describen `train-phase`. El bot actual usa otro
> entrenador, que llega a unas 40,000 decisiones por segundo en 4 núcleos de un
> servidor Xeon, no en esta laptop. `docs/revision-2026-12.md` explica por qué se
> reemplazó.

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
| Algoritmo | MCCFR (blueprint) | PPO por autojuego con crítico que ve todas las cartas |
| Búsqueda en tiempo real | **Sí** — re-solving de subjuegos con profundidad limitada | **No** |
| Formato | Cash game 6-max | Torneo SNG con ICM |
| Abstracción de acciones | Fina, dependiente de contexto | 10 acciones fijas |
| Cómputo | ~12,400 horas-núcleo | ~16 horas-núcleo |

La pieza que más pesaba en la fuerza de Pluribus fue la **búsqueda en tiempo real**,
no el blueprint. Aquí no existe. Un PPO sin búsqueda, con 10 acciones fijas, tiene
un techo bastante por debajo.

## 7. Ruta de mejora, por rendimiento sobre esfuerzo

1. ~~Vectorizar el puente motor↔entrenamiento~~ y ~~entrenar de verdad~~ — hecho.
2. **Jugar contra personas y guardar las partidas.** Es la medida que falta. La app
   guarda las cartas y las jugadas de cada torneo terminado. De los que se abandonan o
   se cortan solo queda anotado que empezaron: juégalos hasta el final, o el resultado
   sale sesgado.
3. **Taparle el punto débil.** Una copia del bot que siguió entrenando 30 minutos, solo
   contra él, gana +34.0 % entre cinco copias del original. Unas cuatro quintas partes de
   esa ventaja salen con 25 ciegas o más. Seguir entrenando al bot con ese rival entre
   los contrarios no bastó. Tras 218 millones de decisiones más, la versión nueva ya le
   gana a ese rival (+9.7 %, ±3.0), pero otro hecho igual contra ella le gana +37.8 %
   (±1.7). Además empata con el bot incluido y rinde algo menos contra los rivales del
   protocolo (+159.2 % frente a +162.4 %, en una prueba corta de 35,000 torneos), así que
   no se incluye. Lo siguiente es repetir el ciclo con un rival nuevo en cada vuelta;
   `training/README.md` explica cómo se crea uno.
4. **Búsqueda con profundidad limitada** en el momento de decidir. Es lo más difícil y
   lo que más fuerza daría.
5. **Entrenar más tiempo igual que hasta ahora.** Con esta red ya rinde poco: contra su
   propia versión de 403 millones de decisiones, el bot gana +0.5 % (±3.0). Se reanuda
   con el punto de control y sus versiones anteriores (sección 8). La primera vez añade
   `--schedule-rows 1000000000`: el bot ya completó su calendario de 500 millones de
   decisiones, y sin esa opción sigue con los pasos más pequeños. Hasta completar el
   nuevo puede jugar peor que el incluido. Una red mayor empieza de cero.
6. **Más tamaños de apuesta** que los 8 actuales.

`docs/continuar.md` convierte esta lista en experimentos concretos, con los comandos.

El controlador de Google Cloud no hace falta para entrenar y hoy tiene fallos que
gastarían dinero sin entrenar; ver `docs/revision-2026-12.md`.

## 8. Dónde vive cada cosa

- Código: `D:\dev\pokerlab-sng6`
- Datos, checkpoints y SQLite: `D:\PokerBotData` (fuera del repo, configurable con `POKERLAB_DATA_ROOT`)
- Puntos de control, versiones anteriores, rivales dedicados y mediciones: en
  [pokerbot-entrenamiento](https://github.com/Sergiovalle3121/pokerbot-entrenamiento),
  porque aquí los checkpoints no se versionan. Su `bot/` es la ejecución del bot
  incluido. Para seguirla, copia esa carpeta a tus datos, por ejemplo a
  `D:\PokerBotData\runs\bot`, y entrena sobre la copia.
- Caches de herramientas: `D:\dev\.cache\{npm,pip,tmp}`
- Git: inicializado el 2026-08-18; Task 1 está separado en commits de driver,
  entrenamiento y benchmark/documentación.

## 9. Arranque

```powershell
cd D:\dev\pokerlab-sng6
powershell -ExecutionPolicy Bypass -File scripts\start-local.ps1
```

Mesa en `http://127.0.0.1:3000`, motor en `http://127.0.0.1:3030`.
Para detener: `powershell -ExecutionPolicy Bypass -File scripts\stop-local.ps1`.
En Linux: `bash scripts/start-local.sh`, y Ctrl+C para detener.
