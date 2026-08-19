# Evaluación y almacenamiento local

## Contrato de evaluación

`poker-eval` recibe resultados ya resueltos por el motor; no ejecuta reglas de
poker ni recibe cartas privadas. La entrada principal es
`build_evaluation_report(metadata, samples, bootstrap, rules, rotation_ok)`.
Cada `EvaluationSample` identifica un torneo, seed, lineup, asiento del
candidato, puesto, premio, entrada y resultados de baselines emparejados.

Los importes son `f64` en la frontera estadística y deben ser finitos. El motor
debe convertir fichas o la unidad monetaria exacta solo al construir la muestra.
SQLite conserva fichas/acciones como enteros. El ROI se define como:

```text
ROI = suma(premios) / suma(entradas) - 1
```

`expected_payout`, tasa de primeros puestos, tasa de cobro y puesto medio se
calculan sobre torneos. El intervalo de ROI usa bootstrap percentil de razón de
sumas, no el promedio ingenuo de ROI, por lo que admite entradas distintas. Las
comparaciones con baselines remuestrean pares completos. `ChaCha8Rng` y el seed
de `BootstrapConfig` hacen reproducible el informe; namespaces SHA-256 separan
el agregado, cada lineup y cada baseline.

El preset de promoción por defecto exige simultáneamente:

- límite inferior del IC95 del ROI agregado mayor que cero;
- límite inferior del IC95 de la diferencia pareada contra el baseline con
  mayor ROI mayor que cero;
- al menos 100,000 pares completos para ese baseline decisivo;
- ROI puntual de cada lineup al menos `-0.05`;
- al menos 100,000 torneos por lineup;
- rotación completa de asientos.

Si falla cualquier criterio, `PromotionLabel` es `experimental`; el reporte
incluye cada criterio, valor observado y umbral. Cambiar los umbrales requiere
guardar el `PromotionRules` usado junto al manifiesto del trabajo; no se deben
ajustar después de observar resultados.

`RotationSchedule::cyclic` genera, para cada common seed, una vuelta latina: en
seis torneos cada agente ocupa una vez cada asiento. `is_complete()` valida esa
propiedad antes de habilitar promoción. El `common_seed` se mantiene idéntico en
las seis rotaciones para reducir varianza por números aleatorios comunes.

## API de persistencia

`SqliteStore::open(path)` abre/configura/migra una base; `open_in_memory()` es
para pruebas. La API estable de v1 es:

- `upsert_agent`: registra un `AgentManifest` y el hash del artefacto;
- `insert_tournament`, `update_tournament_status`, `insert_hand` e
  `insert_action`: ciclo de vida y apéndice ordenado del historial;
  `(hand_id, action_sequence)` es único;
- `save_replay`/`load_replay`: guarda el documento audit privado y verifica su
  huella al leerlo;
- `upsert_evaluation_run`/`load_evaluation_report`: persiste el ciclo de vida y
  el `EvaluationReport` completo;
- `optimize`: ejecuta `PRAGMA optimize` después de cargas grandes o al cerrar
  ordenadamente una sesión.

Los timestamps cruzan la API como UTC RFC 3339 (`...Z`). La versión actual no
los interpreta; quien integra debe validarlos antes de escribir. Los seeds
`u64` se guardan como texto decimal para no desbordar el entero con signo de
SQLite.

## Esquema SQLite v1

La versión está en `PRAGMA user_version`; `schema_migrations` conserva nombre y
fecha de cada migración. Una base con versión futura se rechaza, nunca se baja
de versión automáticamente.

| Tabla | Contenido e invariantes principales |
| --- | --- |
| `agents` | Manifiesto JSON versionado, formato y hashes del modelo/features/acciones. |
| `tournaments` | Ruleset, seed, configuración, estado y replay audit privado opcional. |
| `hands` | Número/level/botón/ciegas, board, resultado y hash; número único por torneo. |
| `actions` | Secuencia, asiento, calle, acción, importe, decisión, latencia y hashes; FK compuesta impide asociarla a otro torneo. |
| `evaluation_runs` | Candidato, config, seed, lineup, iteraciones, estado, reporte y etiqueta. |

Hay índices para lectura cronológica por torneo/mano, búsquedas por modelo,
ruleset/estado, replay hash, candidato y configuración de evaluación. Las claves
foráneas están activas; manos/acciones se eliminan en cascada solo al eliminar
explícitamente su torneo. El crate configura `WAL`, `synchronous=NORMAL`,
`busy_timeout=5s`, `trusted_schema=OFF`, `secure_delete=ON`, `temp_store=MEMORY`
y ejecuta `PRAGMA optimize=0x10002` al abrir.

SQLite no cifra la base. Para el juego local, ubicarla bajo `D:\PokerBotData`
con permisos exclusivos del usuario y respaldarla como un artefacto sensible.
