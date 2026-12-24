# Replay JSON v1

`ReplayDocument` es el registro reproducible y auditable de un torneo terminado.
Incluye `ruleset_id` y versión, seed `u64`, asignación física de asientos y una
secuencia de eventos. No sustituye al estado vivo del motor.

## Invariantes

- `schema_version` debe ser `1` y los identificadores no pueden estar vacíos.
- Los asientos son contiguos desde cero y los `participant_id` son únicos.
- Debe existir al menos un evento. `sequence` empieza en cero y no admite
  huecos; `hand_number` empieza en uno y nunca retrocede.
- `actor_seat`, si existe, debe referir a un asiento declarado.
- `event_type` es una cadena estable; `payload` es JSON específico del motor.

Eventos recomendados: `tournament_started`, `hand_started`, `cards_dealt`,
`action`, `street_dealt`, `pot_awarded`, `player_eliminated`, `level_changed` y
`tournament_completed`. Para reproducir exactamente, los payloads deben incluir
el mazo/deal completo, acciones normalizadas, board, side pots, stacks antes y
después, botón, nivel y desempates. Los importes de fichas deben ser enteros.

`visibility` separa dos canales:

- `public`: dato permitido en historial en vivo;
- `audit_private`: mazo, cartas privadas o estado completo, accesible únicamente
  al terminar el torneo o en evaluación automática sin humano.

Mientras el torneo sigue, el motor solo publica las cartas que alguien mostró en un
showdown; nunca las de quien se retiró ni las quemadas
(`Tournament::public_events`). El documento que se guarda al terminar sí lo contiene
todo y marca el reparto completo como `audit_private`.

La capa HTTP/WebSocket debe filtrar eventos por esta marca y nunca serializar el
documento completo hacia una observación de bot. Un agente recibe sus dos cartas
por el contrato privado del motor, no leyendo el replay.

`canonical_hash_sha256()` valida y serializa JSON compacto antes de calcular la
huella. El orden de eventos y asientos es significativo; los objetos JSON usan
orden canónico de claves de `serde_json` sin la feature `preserve_order`. La
huella detecta corrupción y permite comparar ejecuciones, pero no es una firma
ni un MAC: quien pueda modificar base y hash puede sustituir ambos. Para pruebas
certificadas se debe publicar/guardar el hash en un manifiesto separado de solo
lectura.

Una versión futura se implementa como un nuevo `schema_version`; nunca se cambia
la semántica de v1 silenciosamente. Los lectores deben rechazar versiones que no
conozcan.
