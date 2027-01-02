# PokerLab SNG6

Mesa local y privada de Texas Hold'em sin límite para seis jugadores, con un bot
entrenado sobre todo jugando contra sí mismo. Juegan de una a seis personas, en la
misma pantalla o cada una desde su teléfono o computadora, y el bot ocupa los demás
asientos.

PokerLab no automatiza salas, no lee pantallas y no juega por dinero real. Ningún
bot de póker puede ganar siempre.

## Jugar

Hace falta Node.js 22.13 o posterior, Rust 1.89 o posterior y MSVC Build Tools.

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

### Con amigos, cada quien en su dispositivo

En la misma pantalla de inicio, marca **Cada quien en su teléfono o computadora** y
pulsa **Abrir la mesa**. Sale un enlace y un código QR por persona: cada amigo abre
el suyo en su navegador, sin instalar nada, y ve solo sus cartas. Cuando estén todos,
pulsa **Empezar**.

- Tienen que estar en la misma red que tu equipo (la misma Wi-Fi) o en una red privada
  como Tailscale. PokerLab no abre puertos del router.
- Cada enlace es la llave de un asiento: mándalo solo a esa persona. Si alguien cierra
  la página o se queda sin señal, vuelve a su asiento con el mismo enlace.
- Si alguien no juega a tiempo, la mesa pasa o se retira por esa persona.
- El equipo solo acepta conexiones de la red mientras la mesa está abierta. Al pulsar
  **Cerrar la mesa** deja de hacerlo. La primera vez, Windows pregunta si permites el
  acceso: acepta solo para redes privadas. Si un teléfono no abre el enlace, permite el
  puerto 3031 en el cortafuegos de tu equipo.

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

### Con cartas de verdad: el bot en tu computadora

`escritorio/` es una mesa dibujada para jugar entre amigos que saben que lo usas: tocas lo
que va pasando y te dice qué jugar y por qué, y puedes preguntarle en un chat. En Windows,
doble clic en **Abrir el bot**; solo hacen falta Node y Edge, y no usa internet. Cómo se
usa, en `escritorio/LEEME.md`.

### En Linux o en una sesión en la nube

```bash
bash scripts/start-local.sh
```

Hace falta Node.js 22.13 o posterior, Rust 1.89 o posterior y Python 3 con pip. En
Ubuntu o Debian instala además `build-essential`, `pkg-config`, `libssl-dev` y `curl`.

La primera vez compila todo y tarda unos minutos. Ctrl+C lo detiene. Los datos se
guardan en `~/.local/share/pokerlab`, o en `POKERLAB_DATA_ROOT` si la defines.

La mesa solo se abre en el equipo donde corre y, si invitas amigos, en su red local:
desde una sesión en la nube, tu navegador no llega a ella. Con la mesa en marcha, la sesión puede jugar torneos y
repetir la prueba rápida con la API que describe `crates/poker-server/README.md`,
siempre con `"agent": "trained"`: si falta, juegan las reglas fijas.

### En una página web

`browser/` construye la misma mesa como una página que lleva dentro el motor y el bot.
Se juega sin instalar nada, también desde el teléfono. `browser/README.md` explica cómo.

Antes de compilar o probar otra cosa, por ejemplo con `cargo test --workspace`,
ejecuta `source scripts/onnxruntime-linux.sh`.

## Qué tan bien juega

El bot es `models/sng6_selfplay_v1.onnx`: 503 millones de decisiones en
unos 100 millones de manos, 4.0 horas en 4 núcleos de un servidor sin GPU.

El ROI es la ganancia media por torneo respecto a la entrada. El bot ocupa un asiento y
los otros cinco son rivales del mismo tipo, salvo en un grupo de cada prueba, que los
mezcla:

| Prueba | Torneos | ROI | Margen 95 % |
|---|---:|---:|---:|
| **Protocolo congelado**, siete grupos de reglas fijas | 700,014 | +163.7 % | +163.3 % a +164.1 % |
| El más difícil de los siete: muy cautos (nit) | 100,002 | +104.9 % | +103.8 % a +106.1 % |
| **Estilos reservados para la prueba**, siete grupos | 140,024 | +99.1 % | +98.3 % a +100.0 % |
| El más difícil de los siete: expertos en pila corta | 19,989 | +52.4 % | +50.0 % a +54.7 % |
| Cinco copias de la versión con 265 millones de decisiones | 10,000 | +4.5 % | +1.5 % a +7.5 % |
| Cinco copias de la versión con 297 millones de decisiones | 10,000 | +3.0 % | +0.0 % a +6.0 % |
| Cinco copias de la versión con 403 millones de decisiones | 10,000 | +2.8 % | −0.1 % a +5.8 % |
| Cinco copias de un rival entrenado solo para ganarle | 40,012 | −18.9 % | −20.2 % a −17.5 % |

Para comparar, contra los rivales del protocolo el estilo TAG gana +49.5 %, el nit
+61.2 % y un jugador que nunca apuesta, +28.0 %. El bot también se entrenó contra
esos rivales. Los hábitos exactos de los estilos reservados no los había visto, pero
sí entrenó contra variantes al azar del mismo tipo de jugador.

Está medido con la regla con la que juega: si alguien se va de la mesa, le quita siempre las
ciegas (`docs/continuar.md`). Con todos sentados casi no la usa, y lo que cambia de la tabla
anterior cabe en el margen: sin ella, +163.6 % en el protocolo y −17.1 % contra su rival.

Con esto supera el protocolo completo y lleva la etiqueta `strong`. Dice menos de lo
que parece: también la gana el nit, un bot de reglas fijas que nunca mira la mesa.
Significa que el bot entrenado les gana con claridad a estos programas, no que juegue
como un profesional.

**Su punto débil.** En la última ronda se retira demasiado ante apuestas más grandes que
el bote. Contra un rival que las hace a menudo tira el 82 % de las manos que superan a
entre el 80 y el 90 % de todas, y pagando con ellas ganaría el 84 % de las veces.

Una copia del bot que siguió entrenando 30 minutos, solo para ganarle, vive de eso:
sentada con cinco copias del original gana +34.0 % (±1.6). Es un mínimo, porque aún
mejoraba cuando se detuvo. Si el bot solo dejara de retirarse ahí con manos decentes, ese
mismo rival perdería un 43 % (±2). No juega mejor en general, solo conoce a este bot:
contra cinco nit pierde un 68 %.

**Al lado de Pluribus.** Pluribus nunca se publicó, así que nadie puede jugar contra él. Sí
se publicaron 10,000 manos suyas contra profesionales, y las costumbres se pueden comparar.
En el primer nivel de ciegas y antes del flop se parecen: si nadie ha entrado, desde el
botón el bot sube el 38 % de las manos, Pluribus el 42 % y los profesionales el 43 %; en la
ciega grande, ante una subida, se retiran del 41, el 48 y el 43 %. Parecerse no demuestra
que juegue igual de bien: en esas manos casi no hay apuestas enormes, que es donde falla.

**Lo que esto no demuestra.** Todos los rivales son programas. Nadie ha medido al bot
contra jugadores humanos fuertes, y no hace búsqueda en tiempo real como Pluribus.

Las tablas completas están en la app, en **Evaluación**.

## Seguir entrenando y volver a medir

`docs/continuar.md` dice cómo seguir desde aquí: qué está medido, qué no funcionó y qué
probar después. Lo necesario para seguir entrenando al bot está en `entrenamiento/`.
`training/README.md` explica cómo entrenar, exportar y evaluar. Un modelo exportado en
`models/` se puede jugar de inmediato.

## Pruebas

```powershell
powershell -ExecutionPolicy Bypass -File scripts\test-all.ps1
```

Ejecuta las pruebas web, Rust y de entrenamiento, más los linters. Solo funciona con el
proyecto en `D:`, la carpeta `D:\dev\.cache\tmp`, el entorno de Python
`D:\PokerBotData\venvs\training312` y 20 GB libres en `C:`.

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
crates/poker-river/        la última ronda entre dos, calculada
crates/poker-sim/          simulador rápido para entrenar
crates/poker-eval/         base de datos, estadística y criterio de promoción
crates/poker-batch-eval/   protocolo congelado de evaluación
crates/poker-server/       servidor local
crates/poker-local/        el bot entero en un módulo, para usarlo sin servidor
training/                  programas para entrenar, medir y exportar
entrenamiento/             punto de control del bot, versiones anteriores y rivales
models/                    modelos, manifiestos y resultados
docs/                      contratos, límites y revisión
browser/                   la misma mesa dentro de una página web, sin servidor
escritorio/                el bot en tu computadora: una mesa dibujada y un chat, con Node y Edge
local/                     tres bots que calculan la última ronda, para Node; `escritorio/` usa uno
scripts/                   arranque en Windows y Linux, entrenamiento en Linux y pruebas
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
