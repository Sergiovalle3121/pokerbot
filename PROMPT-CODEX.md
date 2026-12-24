# Prompt para Codex — continuación de PokerLab SNG6

> **Diciembre de 2026: ya no sirve como punto de partida.** Pide preparar la nube para
> entrenar, y el bot ya se entrenó sin ella: es `sng6_selfplay_v1`, el rival por
> defecto de la mesa. Para seguir con el proyecto, lee `ESTADO.md` y
> `docs/revision-2026-12.md`. Las fronteras permanentes de abajo siguen vigentes.

Copia este documento como mensaje inicial para continuar el proyecto.

## Contexto

Retomas PokerLab SNG6, un laboratorio privado y offline de torneos Texas
Hold'em 6-max. Task 1 —vectorización del motor y del entrenamiento— quedó
implementada, medida y commiteada el 2026-08-23. Lee primero `ESTADO.md`,
`docs/task1-vectorization-report.md` y `git log`.

## Regla de disco

Todo el trabajo pesado permanece en D:

- proyecto: `D:\dev\pokerlab-sng6`;
- datos, checkpoints, SQLite y benchmarks: `D:\PokerBotData`;
- venvs: `D:\PokerBotData\venvs\training312` y `cloud312`;
- caches: `D:\dev\.cache\{npm,pip,tmp,ort,cargo-registry,rustup}`;
- `TMP` y `TEMP`: `D:\dev\.cache\tmp`.

Los junctions de Rust/ORT ya existen; no los borres ni recrees. No generes
`target`, `node_modules` o venvs en C:. Antes y después de trabajo largo ejecuta:

```powershell
Get-PSDrive C,D | Select Name,@{N='LibreGB';E={[math]::Round($_.Free/1GB,2)}}
```

Detente si C: baja de 20 GB.

## Estado verificado

El gate integrado pasa:

| Módulo | Pruebas |
|---|---:|
| Rust release | 94 |
| Training | 46 |
| Cloud | 22 |
| Web | 3 |
| **Total** | **165** |

También pasan Cargo fmt, Clippy release con warnings como errores, ESLint y
TypeScript.

Task 1 añadió:

- driver Rust `multi_env.v1`, con `reset_many`, `step_many`, `env_id`,
  prevalidación y respuestas canónicas;
- pool Python multiproceso, sharding fijo y fallo cerrado;
- collector PPO `vector_v2` con inferencia GRU batched, hidden/RNG/ICM por
  entorno/asiento, GAE por trayectoria, recurrence, padding y máscara válida;
- checkpoints `pokerlab_training_checkpoint.v2` y snapshots gobernados por
  transiciones learner;
- benchmarks reproducibles del bridge y del learner.

Medición formal local:

- 7 pares, 256 torneos por brazo, 58,547 acciones idénticas por brazo;
- determinismo exacto de replay, puestos y conteo de acciones;
- bridge escalar: 1,765.74 acciones/s (mediana);
- bridge vectorial 4×16: 4,749.19 acciones/s (mediana);
- speedup geométrico 2.839×, bootstrap IC95% [2.600, 3.190];
- learner CPU real: 22.20 transiciones/s sobre 768 transiciones y 329.34 MB
  de RSS pico.

Los JSON completos están en
`D:\PokerBotData\benchmarks\task1`. No conviertas acciones del motor/s en
transiciones learner/s y no extrapoles la CPU a una L4.

## Siguiente tarea: preflight de Task 2

El modelo distribuido sigue siendo un smoke sin entrenar. Antes de gastar dinero:

1. Inspecciona el controlador `cloud/pokerlab_cloud/` sin relajar sus contratos.
2. Diseña un piloto Compute Engine Spot L4 de máximo US$15.
3. Verifica precio y cuota vigentes antes de presentar el plan.
4. Presenta máquina, región, duración máxima, costo máximo, imagen/digest,
   checkpoints, sync remoto, auto-delete y hash SHA-256 del plan.
5. Incluye una prueba deliberada de interrupción/reanudación.
6. Solicita aprobación explícita del hash exacto antes de cualquier lanzamiento.

Solo después del piloto medido pueden calcularse horas-GPU y decidir si el tope
total de US$300 alcanza para entrenamiento, atacantes y evaluación congelada.
No cambies automáticamente de Spot a on-demand.

## Fronteras permanentes

- Sigue estrictamente offline: nada de salas de póker, OCR, captura de pantalla,
  memoria de terceros o inyección de mouse/teclado.
- Ningún bot gana siempre.
- Todo modelo permanece `experimental` hasta superar el gate congelado completo
  de 700,014 torneos/muestras según el plan de evaluación.
- No hay GPU gratuita propia. El cómputo facturable ocurrirá únicamente en la
  cuenta del usuario y mediante la aprobación manual existente.
- Commits pequeños y auditables; no reescribas el historial ni mezcles datos o
  credenciales con el repositorio.

## Comando de verificación

```powershell
cd D:\dev\pokerlab-sng6
$env:TMP='D:\dev\.cache\tmp'; $env:TEMP=$env:TMP
powershell -NoProfile -ExecutionPolicy Bypass -File scripts\test-all.ps1
```

No lances Task 2 al recibir este prompt. Devuelve primero el preflight, costo
máximo y hash para aprobación.
