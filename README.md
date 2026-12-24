# PokerLab SNG6

Mesa local y privada de Texas Hold'em sin límite para seis jugadores, con un bot
entrenado sobre todo jugando contra sí mismo. Juegan de una a seis personas en la
misma pantalla y el bot ocupa los demás asientos.

PokerLab no automatiza salas, no lee pantallas y no juega por dinero real. Ningún
bot de póker puede ganar siempre.

## Jugar

Hace falta Node.js 22.13 o posterior, Rust y MSVC Build Tools.

```powershell
npm.cmd install
npm.cmd run build
cargo build --release -p poker-server
powershell -ExecutionPolicy Bypass -File scripts\start-local.ps1
```

Se abre `http://127.0.0.1:3000`. Elige cuántas personas juegan, escribe sus
nombres y pulsa **Empezar**. Con más de una persona, las cartas quedan tapadas
hasta que quien tiene el turno confirma que está frente a la pantalla. Si recargas
la página, vuelves a la misma partida.

Para detenerlo:

```powershell
powershell -ExecutionPolicy Bypass -File scripts\stop-local.ps1
```

El lanzador comprueba que el modelo coincida con su manifiesto, rechaza puertos
ocupados y reconstruye lo que esté desactualizado. Para jugar contra otro modelo de
`models\`, añade `-Model <nombre>`. Los datos y los PID se guardan en
`D:\PokerBotData`. Para usar otra carpeta, escribe
`$env:POKERLAB_DATA_ROOT = "C:\PokerLab"` antes de iniciar, y otra vez antes de detener
si lo haces en una ventana nueva.

## Qué tan bien juega

El bot es `models/sng6_selfplay_v1.onnx`: 503 millones de decisiones en
unos 100 millones de manos, 4.0 horas en 4 núcleos de un servidor sin GPU.

**La medición oficial de 700,014 torneos está en marcha.** Sus resultados se
publicarán aquí y en la app. Hasta entonces el bot lleva la etiqueta `experimental`.

Mientras tanto, esto dio una prueba más corta con este mismo bot. Ocupa un asiento y
los otros cinco son rivales de reglas fijas, contra los que también se entrenó. El ROI
es la ganancia media por torneo respecto a la entrada:

| Los cinco rivales | Torneos | ROI | Margen 95 % |
|---|---:|---:|---:|
| Azar | 20,123 | +178.6 % | ±1.6 |
| Muy cautos (nit) | 20,112 | +105.2 % | ±2.6 |
| Cautos (TAG) | 19,805 | +183.1 % | ±2.3 |
| Agresivos (LAG) | 20,079 | +191.8 % | ±1.4 |
| Pagadores | 19,941 | +172.6 % | ±2.4 |
| Todo o nada | 19,968 | +159.2 % | ±1.2 |
| Uno de cada, sin azar | 19,996 | +156.9 % | ±2.3 |

Son rivales fáciles: un jugador que nunca apuesta gana, en promedio, cerca de +28 %.

**Lo que esto no demuestra.** Todos los rivales son programas. Nadie ha medido al bot
contra jugadores humanos fuertes, y no hace búsqueda en tiempo real como Pluribus.

## Seguir entrenando y volver a medir

`training/README.md` explica cómo entrenar, exportar y evaluar. Un modelo exportado
en `models/` se puede jugar de inmediato.

El controlador de Google Cloud y el entrenador anterior siguen en el repositorio,
pero tienen fallos que harían gastar dinero sin entrenar nada. Lee
`docs/revision-2026-12.md` antes de usarlos.

## Pruebas

```powershell
powershell -ExecutionPolicy Bypass -File scripts\test-all.ps1
```

Ejecuta las pruebas web, Rust, de entrenamiento y de nube, más los linters. Solo
funciona con el proyecto en `D:`, la carpeta `D:\dev\.cache\tmp`, los entornos de
Python `D:\PokerBotData\venvs\training312` y `D:\PokerBotData\venvs\cloud312`, y 20 GB
libres en `C:`.

```powershell
powershell -ExecutionPolicy Bypass -File scripts\test-local-e2e.ps1
```

Levanta el servidor real y comprueba sesión, privacidad, WebSocket, repeticiones,
reinicio, el modelo entrenado y una mesa de tres personas.

Validaciones de referencia:

- 100,000 manos completas contra PokerKit 0.7.4, con botes laterales
  (`crates/poker-engine/pokerkit_acceptance_2026-08-17.json`).
- 1,000,000 de manos de siete cartas contra Treys 0.1.8
  (`docs/treys-evaluator-acceptance.json`).

## Estructura

```text
app/                       mesa web (React)
crates/poker-engine/       reglas, bots de reglas fijas y repeticiones
crates/poker-policy/       lo que ve el bot: cartas, apuestas y memoria de rivales
crates/poker-sim/          simulador rápido para entrenar
crates/poker-eval/         base de datos, estadística y criterio de promoción
crates/poker-batch-eval/   protocolo congelado de evaluación
crates/poker-server/       servidor local
training/                  entrenamiento y exportación
cloud/                     controlador de Google Cloud (ver el aviso de arriba)
models/                    modelos, manifiestos y resultados
docs/                      contratos, límites y revisión
scripts/                   arranque y pruebas en Windows
```

## Criterio de fuerza

Un modelo es `experimental` hasta que supera el protocolo congelado completo:
700,014 torneos en siete grupos de rivales, seis asientos y semillas fijadas de
antemano. Tiene que ganar más que TAG y tener ROI positivo en conjunto, las dos cosas
con el margen del 95 % incluido, y no perder más del 5 % en ningún grupo. La prueba
corta de la app nunca cuenta para esto.

`docs/revision-2026-12.md` explica los límites de ese criterio.

## Licencia y alcance

Los crates de Rust se entregan bajo MIT según sus manifiestos. El paquete de
entrenamiento está marcado como propietario. El proyecto es solo para investigación
y simulación privada.
