# Task 1 — Vectorización del entrenamiento

Fecha de medición: 2026-08-23  
Equipo local: Ryzen 5 5500U, CPU, 8 GB RAM  
Alcance: simulador privado y offline; ningún resultado implica fuerza de juego.

## Resultado

Task 1 supera sus gates de corrección y rendimiento:

- El protocolo escalar `pokerlab_training_driver.v1` se conserva.
- La extensión `multi_env.v1` añade entornos identificados, operaciones por lote,
  respuestas canónicas y prevalidación antes de mutar un lote.
- Python distribuye los entornos entre procesos persistentes mediante
  `env_id % process_count` y falla cerrado si se pierde un worker.
- El collector `vector_v2` separa GRU, RNG, ICM, recompensas y GAE por entorno y
  asiento. PPO usa chunks recurrentes, bootstrap por trayectoria, padding y
  máscara válida.
- Corridas independientes, diferentes órdenes y topologías scalar/vector
  produjeron los mismos puestos, cantidades de acciones y hashes de replay.
- Dos updates continuos produjeron el mismo hash de modelo que un update seguido
  de checkpoint, cierre y resume.
- El gate integrado final aprobó 165 pruebas: Rust release 94, training 46,
  cloud 22 y web 3. También pasaron Cargo fmt, Clippy release con `-D warnings`,
  ESLint y TypeScript.

## Benchmark del bridge

El barrido de tuning cubrió 20 topologías:

- procesos: `1, 2, 4, 6`;
- entornos por proceso: `1, 4, 8, 16, 32`;
- 24 torneos medidos y 6 de warmup por brazo.

Las 20 conservaron exactamente el mapa de replays. Como cada punto tuvo una sola
repetición, el barrido solo eligió topología y no se usa para afirmar velocidad.
La elegida fue 4 procesos × 16 entornos por proceso.

La medición formal usó:

- 7 pares alternados A/B y B/A;
- 256 torneos completos por brazo y par;
- 16 torneos de warmup separados;
- 58,547 acciones por brazo;
- mismo ejecutable release, corpus, reglas y estilos;
- tiempo de pared desde el primer reset medido hasta el último terminal;
- gate pareado mediante bootstrap del speedup geométrico.

| Métrica | Escalar | Vectorial |
|---|---:|---:|
| Mediana de acciones del motor/s | 1,765.74 | 4,749.19 |
| Mediana de torneos/s | 7.72 | 20.77 |
| Mediana de bytes IPC/acción | 2,825.02 | 2,793.40 |
| Mediana de RSS pico total | 10.07 MB | 54.19 MB (4 procesos) |

El mayor worker vectorial tuvo una mediana de 15.11 MB de RSS pico. Speedup
geométrico: **2.839×**, bootstrap IC95% **[2.600, 3.190]**. El límite
inferior es mayor que uno y la meta interna de 2× también se supera. El workload
completo tuvo hash
`ddfee74c9893c8b46453ef4a2d0afcb6a9da1978788ac2b8296ce57aff161d91` y cero
diferencias de replay, puestos o acciones.

Esta cifra reemplaza el antiguo valor de 2,604 acciones/s: aquel benchmark sumaba
latencias individuales, omitía resets y no medía una carga completa comparable.

## Benchmark end-to-end del learner

La medición CPU separada ejecutó el collector Rust real, inferencia GRU batched y
updates PPO:

- 3 updates × 256 transiciones = 768 transiciones learner;
- 16 entornos, 4 procesos, recurrence 32 y batch size 4096;
- 5,577 acciones totales del motor;
- 34.592 s de rollout y 1.868 s de optimización;
- 22.20 transiciones learner/s y 161.22 acciones del motor/s durante rollout;
- batch efectivo medio de inferencia: 4.215 filas;
- RSS pico del proceso Python: 329.34 MB;
- hash final del modelo experimental:
  `02852ab99727f5b31f894fea1435b889aac0da1d7fb282667252e0e3bfe2b2b0`.

Las unidades se mantienen separadas: `engine_actions/s` no se usa como si fuera
`learner_transitions/s`. El modelo generado por esta medición sigue siendo
`experimental`; 768 transiciones no son evidencia de fuerza.

## Artefactos reproducibles

Los reportes completos permanecen fuera del repositorio, dentro del directorio de
datos aprobado:

| Artefacto | Ruta | SHA-256 |
|---|---|---|
| Bridge formal | `D:\PokerBotData\benchmarks\task1\bridge-formal-p4-e16.json` | `c04132604802163164ad4e0aeea59d60b9e3f71662504109972bef3cdb889fe5` |
| Learner CPU | `D:\PokerBotData\benchmarks\task1\learner-cpu-p4-e16.json` | `de8e1f28db06160fa3ec554c3363d3571ec05c735969c99185df42aa6891f9e6` |

El benchmark formal registra además:

- driver release SHA-256:
  `5711bc7a3a9b67e85ae29c6f01211fe4ba0643ea701aa5f6425d8e355964c491`;
- harness bridge SHA-256:
  `96b1d0a9cba890fcd85e82b83148c6a2cc1d0ff67acc6230013c370b351badc6`;
- harness learner SHA-256:
  `7cd7985906c395bd5cd33dc45444731bc1a6a16327d18b226bb154c558699786`.

## Límite para Task 2

La medición local demuestra arquitectura y rendimiento CPU, pero no mide una L4.
No se calculan horas-GPU ni costo de 80–100 millones de transiciones a partir de
estas cifras. La siguiente evidencia necesaria es un piloto Spot L4 de máximo
US$15, con precio vigente, duración máxima, plan hasheado, checkpoint remoto,
prueba de interrupción/reanudación y aprobación explícita antes de lanzar la VM.
