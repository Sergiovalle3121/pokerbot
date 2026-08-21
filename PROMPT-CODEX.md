# Prompt para Codex — continuación de PokerLab SNG6

Copia todo lo que sigue como mensaje inicial para Codex.

---

## Contexto

Retomas **PokerLab SNG6**, un laboratorio offline de torneos Texas Hold'em 6-max que
tú mismo construiste en agosto de 2026. Otra sesión (Claude) lo migró de disco,
lo puso bajo control de versiones, encontró y corrigió un bug que mataba el
entrenamiento, y midió el cuello de botella. Necesito que continúes desde ahí.

## REGLA DE DISCO — LÉELA ANTES DE ESCRIBIR NADA

Mi laptop tiene el disco C: casi lleno. **Todo va en D:. Nada en C:.**

- Proyecto: `D:\dev\pokerlab-sng6`
- Datos, checkpoints, SQLite: `D:\PokerBotData` (variable `POKERLAB_DATA_ROOT`)
- Entornos virtuales: `D:\PokerBotData\venvs\` (ya existen `training312` y `cloud312`)
- Caches: `D:\dev\.cache\{npm,pip,tmp,ort,cargo-registry,rustup}`
- Temporales: exporta `TMP` y `TEMP` a `D:\dev\.cache\tmp` antes de compilar o instalar

`.rustup`, `.cargo\registry` y `ort.pyke.io` **ya son junctions** que apuntan a D:.
No los muevas ni los recrees: si los borras y los rehaces, vuelven a C: y llenan el
disco.

Antes de terminar cualquier tarea larga, verifica el espacio:

```powershell
Get-PSDrive C,D | Select-Object Name,@{N='LibreGB';E={[math]::Round($_.Free/1GB,2)}}
```

Si C: baja de 20 GB libres, detente y avísame en vez de seguir.

No dejes `target\`, `node_modules\` ni venvs en C: bajo ninguna circunstancia. El
proyecto llegó a ocupar 10 GB en C: y de eso solo 8.7 MB era código.

## Estado verificado (2026-08-19)

Toda la suite pasa desde D:

| Módulo | Pruebas |
|---|---|
| Rust (`cargo test --release --workspace`) | 85 |
| Training (`pytest training/tests`) | 26 |
| Cloud (`pytest cloud/tests`) | 22 |
| Web (`npm test`) | 3 |
| **Total** | **136** |

`cargo clippy --release --workspace --all-targets -- -D warnings` y `cargo fmt --check`
salen limpios.

Git está inicializado con 4 commits. **Antes no había historial**; no rompas eso,
commitea tu trabajo.

## Lo que cambió en esta sesión y por qué importa

**1. Bug corregido en `crates/poker-engine/src/bin/poker_training_driver.rs`.**

El driver abortaba en ~5% de los torneos con
`engine has no actor while a hand is in progress`. Causa: cuando las ciegas y antes
cubren todos los stacks restantes, el motor resuelve la mano entera dentro de
`start_next_hand()` y vuelve a `BetweenHands` sin exponer un actor. Eso es
comportamiento correcto del motor. El driver leía el estado una sola vez antes de
repartir y luego exigía un actor inexistente. Ahora reparte en bucle hasta que un
asiento pueda actuar o el torneo termine.

Con 5% de mortalidad por torneo, una corrida larga de PPO no habría sobrevivido.
Hay una regresión (`keeps_dealing_through_hands_that_settle_before_anyone_acts`)
verificada: falla sin el parche con el error exacto tras 327 pasos.

**2. Herramienta nueva: `training/tools/benchmark_bridge.py`.**

Mide el techo del puente motor↔entrenamiento sin red neuronal:

```
2,604 decisiones/s   ·   media 0.384 ms   ·   p99 0.784 ms
```

**3. `ESTADO.md`** en la raíz: mapa del proyecto, comparación honesta contra Pluribus
y ruta de mejora. Léelo antes de empezar.

## Tarea 1 (prioritaria) — Vectorizar el puente

Este es el desbloqueo real y todo lo demás depende de él.

Hoy hay tres cuellos superpuestos:

- `training/pokerlab_training/engine_bridge.py:195-203`: un round-trip JSON síncrono
  por **cada decisión**, contra **un solo** subproceso.
- `training/pokerlab_training/trainer.py:513`: `_collect_rollout` recorre **un torneo
  a la vez**.
- Una pasada del GRU por decisión, sin batching.

`training/configs/league_v1.toml` pide `snapshot_interval_decisions = 10000000` con
mínimo 8 snapshots → **80 millones de decisiones** para una liga mínima. Ni siquiera
al techo teórico de 2,604 dec/s (8.5 h) eso sale secuencialmente, y con la red encima
es mucho peor.

Qué necesito:

1. Extiende `poker_training_driver.rs` (son solo 260 líneas y mantiene
   `Option<Tournament>`) para sostener **N torneos** con enrutamiento por `env_id`,
   y añade comandos por lote: un `reset`/`step` que acepte vectores y devuelva
   vectores.
2. Añade paralelismo real: varios procesos driver, o hilos dentro de uno.
3. Adapta `_collect_rollout` para inferencia **por lotes** sobre N entornos
   simultáneos, con estado GRU por entorno.
4. Mide antes y después con `benchmark_bridge.py` extendido al modo vectorizado.
   Quiero el número real, no una estimación.
5. Mantén el determinismo: mismas semillas → mismos hashes de replay. Es la propiedad
   que hace auditable todo el proyecto, no la sacrifiques por velocidad.

Criterio de aceptación: las 136 pruebas siguen pasando, el determinismo se conserva,
y reportas el factor de aceleración medido.

## Tarea 2 — Entrenamiento en la nube

Quiero un agente entrenado de verdad, no el ONNX de humo actual
(`models/ppo_sng6_gru_untrained_smoke_v1.onnx`, con `"trained": false` en su
manifiesto).

Ya existe `cloud/pokerlab_cloud/`, tu controlador Spot de Google Cloud con contrato
fail-closed. **No lo relajes.** Sus límites: `$15` piloto, `$165` entrenamiento
principal, `$50` atacantes, `$40` evaluación, `$30` de contingencia no gastable;
tope duro `$300`.

Sé explícito conmigo sobre esto antes de gastar un dólar:

1. **Cuánto cuesta de verdad** llegar a un agente que pase el gate congelado de
   `validation/frozen-baseline-evaluation-plan.json` (700,014 muestras, siete lineups,
   IC95% bootstrap). Si $300 no alcanzan, dímelo con números en vez de empezar y
   quedarte a medias.
2. **Cuántas horas-GPU** hacen falta, calculadas desde el throughput real que midas
   en la Tarea 1 — no desde una suposición.
3. **Qué pasa si un Spot se interrumpe.** Los checkpoints ya son atómicos y
   reanudables; confirma que eso aguanta una interrupción real.

No lances nada facturable sin mostrarme antes el plan, su hash SHA-256 y el costo
máximo. El controlador ya exige `--execute`, el hash exacto y una variable de opt-in:
respeta esa ruta.

**Importante:** tú no tienes una nube propia con GPUs donde entrenar esto gratis.
Corres en un contenedor sin GPU y sin procesos largos persistentes. El entrenamiento
real ocurre en *mi* cuenta de Google Cloud y lo pago yo. Si en algún momento te
parece que puedes entrenarlo "en tu nube" sin costo, estás equivocado — dímelo en
vez de simularlo.

## Restricciones que no se negocian

- **Sigue siendo offline.** `docs/offline-threat-boundary.md` es tu propio documento
  de diseño: nada de leer pantallas, conectarse a salas de póker, inyectar
  mouse/teclado ni automatizar juego con dinero real. La meta es un motor de análisis
  y entrenamiento —el equivalente a Stockfish en ajedrez—, no un bot que juegue en
  salas en vivo.
- **Etiquetado honesto.** Un modelo solo pasa a `strong` si supera el protocolo
  congelado completo. Mientras tanto es `experimental`. No cambies los umbrales para
  que algo pase.
- **Ningún bot gana siempre.** El póker tiene varianza irreducible. Si un resultado
  parece demasiado bueno, sospecha del experimento antes que del juego.

## Cómo arrancar

```powershell
cd D:\dev\pokerlab-sng6
$env:TMP='D:\dev\.cache\tmp'; $env:TEMP='D:\dev\.cache\tmp'
powershell -ExecutionPolicy Bypass -File scripts\test-all.ps1
```

Empieza leyendo `ESTADO.md`, luego `git log` para ver qué cambió, y confírmame tu
plan para la Tarea 1 antes de escribir código.
