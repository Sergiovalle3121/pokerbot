# poker-server

Servicio HTTP/WebSocket local para PokerLab SNG6. El binario se llama
`pokerlab-server` (`pokerlab-server.exe` en Windows) y escucha por defecto en
`127.0.0.1:3030`. Solo mientras el dueño tiene abierta una mesa para amigos escucha
además en la red local, en otro puerto y con otro contrato (más abajo).

```powershell
cargo run -p poker-server --bin pokerlab-server
```

En Linux usa `bash scripts/start-local.sh`, que además abre la mesa y guarda los datos
fuera del repositorio.

## Configuración

| Variable | Valor predeterminado |
| --- | --- |
| `POKERLAB_LISTEN_ADDRESS` | `127.0.0.1:3030`; una IP que no sea loopback se rechaza |
| `POKERLAB_DB_PATH` | `D:\PokerBotData\pokerlab.sqlite` |
| `POKERLAB_WEB_DIST` | `web-dist` |
| `POKERLAB_ALLOWED_ORIGIN` | `http://127.0.0.1:3000`; debe ser un origen loopback exacto |
| `POKERLAB_AUTH_TOKEN` | secreto efímero aleatorio; el lanzador puede proporcionar uno URL-safe de 32–256 caracteres |
| `POKERLAB_ONNX_ENABLED` | `true` |
| `POKERLAB_ONNX_MODEL_PATH` | `models/sng6_selfplay_v1.onnx` |
| `POKERLAB_ONNX_MANIFEST_PATH` | `models/sng6_selfplay_v1.manifest.json` |
| `POKERLAB_MAX_EVALUATION_TOURNAMENTS` | `100`, con límite absoluto de `1000` |
| `POKERLAB_MAX_BOOTSTRAP_ITERATIONS` | `10000`, con límite absoluto de `20000` |
| `POKERLAB_FRIENDS_PORT` | `3031`: puerto de la mesa para amigos |
| `POKERLAB_FRIENDS_LAN` | `true`; con `false` esa mesa solo se abre en este equipo |

Si `web-dist/` existe, se sirve como fallback estático. La API no depende de
esa carpeta.

## Contrato HTTP

Las respuestas exitosas de create/get/action son directamente el objeto
camelCase `TournamentView` de `app/types.ts`, sin envelope.

- `GET /api/health`
- `GET /api/session`, con el `Origin` exacto, entrega el bearer efímero en
  `accessToken` y no se puede cachear; las demás rutas API exigen ese `Origin` y bearer
- `POST /api/tournaments` con
  `{ "mode": "human" | "auto", "agent"?: "baseline" | "trained", "players"?: string[], "seed"?: number }`.
  `players` lleva de uno a seis nombres distintos, de hasta 20 caracteres y que no
  use un bot de esa mesa; sin él juega una persona. Los bots ocupan los demás
  asientos, y sin `agent` son los de reglas fijas (`baseline`)
- `GET /api/models/onnx` devuelve disponibilidad, hashes, descripción, datos del
  entrenamiento y los resultados publicados en `<modelo>.evaluation.json`. Un
  archivo de resultados cuyos hashes no coincidan con el modelo cargado se ignora,
  y la etiqueta `strong` solo cuenta si trae los siete grupos del protocolo, con
  100,000 torneos o más y un ROI de −5 % o mejor en cada uno, y si el margen
  inferior del ROI total es positivo. Si el bot calcula la última ronda, esos los
  jugó su red sola: hace falta además lo que jugó el bot completo (`whole_bot`).
  Pedir `trained` sin un modelo cargado falla con `409 model_unavailable`
- `GET /api/tournaments/{id}`
- `GET /api/tournaments/{id}/replay` devuelve `{ replayHash, replay }` solo al
  finalizar; mientras esté vivo responde `409 replay_sealed`
- `POST /api/tournaments/{id}/actions` con
  `{ "kind": "fold" | "check_call" | "raise" | "all_in", "expectedRevision": number, "raiseTo"?: number }`.
  `expectedRevision` debe coincidir con `TournamentView.decisionRevision`; una
  acción duplicada o atrasada falla con `409 stale_decision` antes de mutar
- `POST /api/evaluations` con
  `{ "tournaments": number, "agent"?: "baseline" | "trained", "seed"?: number, "bootstrapIterations"?: number }`

Evaluación responde directamente un `EvaluationSummary` camelCase más
`evaluationId` y `candidateAgentId`, que identifica al jugador medido: el modelo
cargado o, si falta `agent`, el TAG de reglas fijas. Si el modelo falla en alguna
decisión, la evaluación termina con error en vez de contar jugadas de un sustituto.
Solo se permite una evaluación simultánea. Los límites se validan antes de iniciar
trabajo y cada torneo tiene un límite independiente de acciones.

Los errores tienen status HTTP apropiado y:

```json
{ "code": "machine_readable_code", "error": "Mensaje legible" }
```

Una petición mal formada (400, 413, 415 o 422) recibe en cambio texto plano en inglés, y
una ruta o un método que no existen (404 o 405), una respuesta vacía.

## WebSocket

`GET /ws` emite JSON etiquetado por `type`:

- `connected` con `schemaVersion`;
- `snapshot` con `{ "tournament": TournamentView }`;
- `resync_required` si el cliente perdió eventos del buffer.

Cada conexión exige `?tournamentId=<id>` y los subprotocolos `pokerlab.v1` y
`bearer.<token>`. Se envía únicamente el snapshot inicial y los cambios del
torneo suscrito; no se mezclan otros torneos ni evaluaciones. Cualquier `Origin`
distinto del valor exacto configurado se rechaza antes del upgrade.

## Mesa para amigos

Cada persona juega desde su propio navegador. El dueño la maneja con su token, desde
la API de siempre:

- `GET /api/friends` devuelve `{ "table": … }`, o `{ "table": null }` si no hay ninguna.
  La mesa trae quién entró, cómo va y un enlace por persona (`links`, con el código QR
  como filas de `0` y `1`, y `local` para abrirlo en este equipo). No trae cartas.
- `POST /api/friends` con `{ "players": ["Ana", "Beto"], "agent": "trained", "turnSeconds": 30 }`
  abre la mesa: de una a seis personas, y bots en los demás asientos. Solo puede haber una.
- `POST /api/friends/start` empieza el torneo y `POST /api/friends/close` cierra la mesa.

Al abrirla, el servidor escucha en `127.0.0.1:3031` y en cada dirección privada del
equipo (red local, o una red privada como Tailscale), nunca en una pública. Ahí sirve
solo la página de invitados y esto, con el esquema `pokerlab.mesa.v1`:

- `GET /api/seat` con `Authorization: Bearer <clave del asiento>`: la mesa como la ve ese
  asiento. Lleva sus cartas y `legalActions` si es su turno; las cartas de los demás solo
  dentro de `frames[].result.shown`, cuando una mano las muestra.
- `POST /api/seat/actions` con `{ "kind", "expectedRevision", "raiseTo"? }`, como en la
  mesa de una pantalla. Fuera de turno responde 409 `not_your_turn`.
- `POST /api/seat/back` quita la marca de ausente.
- `GET /ws` con los subprotocolos `pokerlab.mesa.v1` y `key.<clave>` manda esa misma
  vista en cada cambio, con las jugadas nuevas en `frames`.

La clave va en el enlace después de `#`, así que nunca viaja en una dirección. Se
rechaza cualquier `Host` que no sea una de las direcciones en las que escucha y
cualquier `Origin` que no sea el de la propia mesa. Si alguien no juega en su tiempo,
la mesa pasa o se retira por esa persona y la deja ausente hasta que vuelva. La mesa se
cierra sola a los 30 minutos si nadie empieza y a los 5 de terminar el torneo, que se
guarda como cualquier otro.

## Frontera de información

En modo humano hay de una a seis personas y el resto de los asientos son
instancias independientes de la política elegida. El servidor las avanza hasta que
una persona debe actuar y construye la vista desde la `Observation` de ese asiento:
solo lleva las cartas de quien tiene el turno, nunca las de otra persona ni las de
un bot.

La respuesta a una acción trae además `frames`: lo que pasó en la mesa desde esa
acción, paso a paso, con las cartas que se mostraron al final de cada mano y lo que
cobró cada jugador. Una lectura posterior devuelve solo el estado actual.

Todas las personas comparten la pantalla y el token, así que la página es la que
tapa las cartas entre turno y turno. El servidor no distingue quién está sentado
frente a ella.

Un modelo se carga solo si sus SHA-256 coinciden con el manifiesto. Si falla en una
decisión, juega en su lugar el TAG de reglas fijas; la jugada se guarda con la
identidad de ese sustituto y `fallbackDecisions` cuenta cuántas hubo.

Solo se admite `agent_manifest.v2`: una red sin estado sobre `observation.v2`. Lo que
recuerda de cada rival sale de las apuestas públicas de la partida. Si el manifiesto trae
`"river_rule": "river_rule.v1"`, la red juega con la regla de la última ronda de
`poker-policy`, y con `"absent_rule": "absent_rule.v1"`, con la de los ausentes; sin esos campos
juega sola, y con otro valor el modelo se rechaza.

Con `river_plan`, el bot calcula la última ronda entre dos en vez de preguntarle a la red
(`crates/poker-river`). Es un objeto con `"version": "river_plan.v1"` y los números del plan, que
escribe `export --river-plan`. Con `"river_plan.v2"` copia además a la gente: trae un apartado más,
`copies`, y esas personas van en `<bot>.people.json`, junto al modelo y con su SHA-256 en el
manifiesto. La red sigue jugando esa ronda si el cálculo pide demasiado trabajo, si no se puede
reconstruir la mano o si alguna pareja de cartas del rival ganaría con él más que hoy, con un 1 %
del bote de margen. La app lleva además un reloj de tres segundos, para una computadora muy lenta.
`poker-batch-eval` no lo lleva: con él, lo que se juega dependería de lo rápida que sea.

En Windows, el build de `ort` copia `DirectML.dll` junto al ejecutable aunque el motor
solo use el procesador. El paquete local debe conservar ese
archivo al lado de `pokerlab-server.exe`.

## API Rust interna de investigación

`poker-server` reexporta `ModelFactory` para que la evaluación offline use
exactamente el mismo modelo verificado que la app. El flujo es
`ModelFactory::load(...)`, `create_agent(seed, fallback_style)` y después el trait
`poker_engine::Bot`. La sesión de ONNX Runtime permanece encapsulada; no se expone
ningún secreto del servidor.

Mientras `completed` sea `false`, `TournamentView.seed` vale exactamente
`"redacted"`. `SeatView.cards` lleva las cartas de quien tiene el turno. Dentro de
`frames` lleva solo las de la persona, y solo cuando juega una; las que se mostraron
al final de una mano van en `result.shown`. No se serializan el mazo, `cardsBySeat`
ni la repetición privada. Una vez terminado el torneo, el seed decimal puede
mostrarse para reproducibilidad.

CORS acepta únicamente el origen HTTP(S) loopback exacto configurado en
`POKERLAB_ALLOWED_ORIGIN`. El ejecutable también impide enlazar la escucha de esta
API a una IP no-loopback; la mesa para amigos escucha aparte, como se dijo arriba.

## Verificación

```powershell
cargo fmt --all -- --check
cargo check --workspace --all-targets
cargo test -p poker-server --all-targets
```
