# poker-server

Servicio HTTP/WebSocket estrictamente local para PokerLab SNG6. El binario se
llama `pokerlab-server` (`pokerlab-server.exe` en Windows) y escucha por defecto
en `127.0.0.1:3030`.

```powershell
cargo run -p poker-server --bin pokerlab-server
```

## Configuración

| Variable | Valor predeterminado |
| --- | --- |
| `POKERLAB_LISTEN_ADDRESS` | `127.0.0.1:3030`; una IP que no sea loopback se rechaza |
| `POKERLAB_DB_PATH` | `D:\PokerBotData\pokerlab.sqlite` |
| `POKERLAB_WEB_DIST` | `web-dist` |
| `POKERLAB_ALLOWED_ORIGIN` | `http://127.0.0.1:3000`; debe ser un origen loopback exacto |
| `POKERLAB_AUTH_TOKEN` | secreto efímero aleatorio; el lanzador puede proporcionar uno URL-safe de 32–256 caracteres |
| `POKERLAB_ONNX_ENABLED` | `true` |
| `POKERLAB_ONNX_MODEL_PATH` | `models/ppo_sng6_gru_untrained_smoke_v1.onnx` |
| `POKERLAB_ONNX_MANIFEST_PATH` | manifiesto canónico adyacente al modelo smoke |
| `POKERLAB_ONNX_TIMEOUT_MS` | `100`, limitado a `1..1999` |
| `POKERLAB_MAX_EVALUATION_TOURNAMENTS` | `100`, con límite absoluto de `1000` |
| `POKERLAB_MAX_BOOTSTRAP_ITERATIONS` | `10000`, con límite absoluto de `20000` |

Si `web-dist/` existe, se sirve como fallback estático. La API no depende de
esa carpeta.

## Contrato HTTP

Las respuestas exitosas de create/get/action son directamente el objeto
camelCase `TournamentView` de `app/types.ts`, sin envelope.

- `GET /api/health`
- `GET /api/session`, con el `Origin` exacto, entrega el bearer efímero y no se
  puede cachear; las demás rutas API exigen ese `Origin` y bearer
- `POST /api/tournaments` con
  `{ "mode": "human" | "auto", "agent"?: "baseline" | "onnx_smoke", "seed"?: number }`
- `GET /api/models/onnx` devuelve disponibilidad, hashes y las etiquetas
  `untrained_smoke`/`experimental`; seleccionar un backend no disponible falla
  con `409 model_unavailable`
- `GET /api/tournaments/{id}`
- `GET /api/tournaments/{id}/replay` devuelve `{ replayHash, replay }` solo al
  finalizar; mientras esté vivo responde `409 replay_sealed`
- `POST /api/tournaments/{id}/actions` con
  `{ "kind": "fold" | "check_call" | "raise" | "all_in", "expectedRevision": number, "raiseTo"?: number }`.
  `expectedRevision` debe coincidir con `TournamentView.decisionRevision`; una
  acción duplicada o atrasada falla con `409 stale_decision` antes de mutar
- `POST /api/evaluations` con
  `{ "tournaments": number, "seed"?: number, "bootstrapIterations"?: number }`

Evaluación responde directamente un `EvaluationSummary` camelCase más
`evaluationId` y `candidateAgentId` (en v1,
`baseline-tag-candidate-v1`; no es una evaluación ONNX). Solo se permite una evaluación simultánea. Los límites se
validan antes de iniciar trabajo y cada torneo tiene un límite independiente de
acciones.

Los errores tienen status HTTP apropiado y:

```json
{ "code": "machine_readable_code", "error": "Mensaje legible" }
```

## WebSocket

`GET /ws` emite JSON etiquetado por `type`:

- `connected` con `schemaVersion`;
- `snapshot` con `{ "tournament": TournamentView }`;
- `resync_required` si el cliente perdió eventos del buffer.

Cada conexión exige `?tournamentId=<id>` y los subprotocolos `pokerlab.v1` y
`bearer.<token>`. Se envía únicamente el snapshot inicial y los cambios del
torneo suscrito; no se mezclan otros torneos ni evaluaciones. Cualquier `Origin`
distinto del valor exacto configurado se rechaza antes del upgrade.

## Frontera de información

En modo humano hay exactamente cinco instancias independientes de la política
seleccionada. El servidor las avanza hasta que el héroe debe actuar y construye
la vista viva desde su `Observation`; ningún asiento rival recibe ni expone
cartas privadas.

La opción `onnx_smoke` verifica SHA-256 y manifiesto antes de cargar ONNX
Runtime CPU. Mantiene GRU y RNG independientes por asiento y reinicia el hidden
al cambiar de mano. El artefacto incluido no está entrenado y siempre se etiqueta
`experimental`. Si una inferencia excede el deadline, la acción legal de
respaldo conserva y persiste su identidad baseline real; nunca se atribuye al
SHA del ONNX.

En Windows, el build de `ort` copia `DirectML.dll` junto al ejecutable aunque la
sesión de v1 use el execution provider CPU. El paquete local debe conservar ese
archivo al lado de `pokerlab-server.exe`.

## API Rust interna de investigación

`poker-server` reexporta `OnnxAgentFactory`, `OnnxAgent`, `OnnxAgentError`,
`OnnxModelStatus`, `FEATURE_SCHEMA_VERSION` y `ACTION_SCHEMA_VERSION` para que
la evaluación offline use exactamente el mismo backend verificado. El flujo es
`OnnxAgentFactory::load(...)`, `create_agent(seed, fallback_style)` y después el
trait `poker_engine::Bot`. La sesión ORT, el worker y el hidden permanecen
encapsulados; no se expone ningún secreto del servidor.

Mientras `completed` sea `false`, `TournamentView.seed` vale exactamente
`"redacted"`. Solo la carta del héroe aparece en `SeatView.cards`; no se
serializan deck, `cardsBySeat` ni replay privado. Una vez terminado el torneo,
el seed decimal puede mostrarse para reproducibilidad, pero la vista de mesa
sigue sin incluir cartas rivales.

CORS acepta únicamente el origen HTTP(S) loopback exacto configurado en
`POKERLAB_ALLOWED_ORIGIN`. El ejecutable también impide enlazar la escucha a una
IP no-loopback.

## Verificación

```powershell
cargo fmt --all -- --check
cargo check --workspace --all-targets
cargo test -p poker-server --all-targets
```
