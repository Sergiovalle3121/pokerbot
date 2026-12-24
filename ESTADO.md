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
| `crates/poker-engine/` | Rust | ~3,500 | Reglas, botes laterales, showdown, bots de reglas fijas, repeticiones |
| `crates/poker-policy/` | Rust | ~4,000 | Lo que ve el bot: fuerza de la mano, apuestas, ICM y memoria de cada rival |
| `crates/poker-sim/` | Rust | ~1,700 | Miles de mesas a la vez para entrenar |
| `crates/poker-eval/` | Rust | ~3,800 | SQLite, métricas, rotaciones de asiento, bootstrap, criterio de promoción |
| `crates/poker-server/` | Rust | ~5,100 | Servidor local, mesa para varias personas, inferencia ONNX |
| `crates/poker-batch-eval/` | Rust | ~1,600 | Protocolo de evaluación congelado, reanudable y en varios núcleos |
| `training/` | Python | ~3,700 | Entrenamiento por autojuego (`selfplay/`), medición y exportación |
| `app/` | TypeScript | ~2,000 | Mesa web |
| `browser/` | Rust, TypeScript | ~1,500 | La misma mesa en una página web, sin servidor |

## 3. Qué está genuinamente validado

El resultado de las dos primeras está guardado en el repositorio, con la semilla para
repetirlas.

- **100,000 trazas** completas contra PokerKit 0.7.4 → 944,643 acciones, 86,116 con side pots, stacks finales exactos. (`crates/poker-engine/pokerkit_acceptance_2026-08-17.json`)
- **1,000,000 manos** de 7 cartas contra Treys 0.1.8 → PASS. (`docs/treys-evaluator-acceptance.json`)
- **El modelo exportado juega igual que el entrenado.** El exportador compara ambos
  en miles de posiciones y no escribe el archivo si difieren.
- **194 pruebas** en verde: Rust 144, entrenamiento 26, web 16 y versión del navegador 8.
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
medido. Tiene un punto débil medido: en la última ronda se retira demasiado ante apuestas
enormes, y un rival entrenado solo contra él vive de eso.

## 5. Distancia real hasta Pluribus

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

## 6. Ruta de mejora, por rendimiento sobre esfuerzo

1. ~~Vectorizar el puente motor↔entrenamiento~~ y ~~entrenar de verdad~~ — hecho.
2. **Jugar contra personas y guardar las partidas.** Es la medida que falta. La app
   guarda las cartas y las jugadas de cada torneo terminado. De los que se abandonan o
   se cortan solo queda anotado que empezaron: juégalos hasta el final, o el resultado
   sale sesgado.
3. **Taparle el punto débil.** Una copia del bot que siguió entrenando 30 minutos, solo
   contra él, gana +34.0 % entre cinco copias del original, casi todo con 25 ciegas o más
   y sobre todo en manos que se deciden en la última ronda. Seguir entrenando al bot con
   ese rival entre los contrarios no bastó. Tras 218 millones de decisiones más, la versión
   nueva ya le gana a ese rival (+9.7 %, ±3.0), pero otro hecho igual contra ella le gana
   +37.8 % (±1.7). Además empata con el bot incluido y rinde algo menos contra los rivales
   del protocolo (+159.2 % frente a +162.4 %, en una prueba corta de 35,000 torneos), así
   que no se incluye. El autojuego da vueltas: tapa una fuga y abre otra. Lo siguiente es
   frenarlo.
4. **Búsqueda con profundidad limitada** en el momento de decidir. Es lo más difícil y
   lo que más fuerza daría.
5. **Entrenar más tiempo igual que hasta ahora.** Con esta red ya rinde poco: contra su
   propia versión de 403 millones de decisiones, el bot gana +0.5 % (±3.0).
6. **Más tamaños de apuesta** que los 8 actuales.

`docs/continuar.md` convierte esta lista en experimentos concretos, con los comandos.

## 7. Dónde vive cada cosa

- Código: `D:\dev\pokerlab-sng6`
- Datos, ejecuciones en marcha y SQLite: `D:\PokerBotData` (fuera del repo, configurable con `POKERLAB_DATA_ROOT`)
- Lo necesario para seguir entrenando: `entrenamiento/`. Su `bot/` es la ejecución del bot
  incluido. Para seguirla, copia esa carpeta a tus datos, por ejemplo a
  `D:\PokerBotData\runs\bot`, y entrena sobre la copia.
- Caches de herramientas: `D:\dev\.cache\{npm,pip,tmp}`
- Git: inicializado el 2026-08-18.

## 8. Arranque

```powershell
cd D:\dev\pokerlab-sng6
powershell -ExecutionPolicy Bypass -File scripts\start-local.ps1
```

Mesa en `http://127.0.0.1:3000`, motor en `http://127.0.0.1:3030`.
Para detener: `powershell -ExecutionPolicy Bypass -File scripts\stop-local.ps1`.
En Linux: `bash scripts/start-local.sh`, y Ctrl+C para detener.
