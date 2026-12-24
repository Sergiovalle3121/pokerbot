# Límite de seguridad: simulador estrictamente offline

## Alcance permitido

PokerLab ejecuta torneos creados por su propio motor, entrenamiento, replays y
evaluaciones locales o trabajos de entrenamiento controlados en Google Cloud.
No se conecta a PokerStars ni a otra sala, no captura pantalla, no inyecta
mouse/teclado, no lee memoria de terceros y no ofrece una API para automatizar
juego con dinero real.

El proceso de juego local debe enlazar HTTP/WebSocket solo a loopback
(`127.0.0.1`/`::1`), validar `Origin`, usar un token efímero por lanzamiento y no
aceptar conexiones LAN. La inferencia local no necesita internet; el lanzador
puede bloquear egress del motor una vez descargado/verificado el modelo.

## Fronteras de confianza

1. **UI humana ↔ motor:** la UI solo recibe estado público y las cartas del
   asiento humano que tiene el turno. Nunca recibe audit replay durante una mano.
   Si juegan varias personas, comparten equipo, pantalla y token: la página tapa
   las cartas hasta que cada una confirma que es su turno.
2. **Motor ↔ agente:** cada asiento obtiene una `Observation` nueva con cartas
   propias y estado público. No se comparte memoria recurrente entre asientos;
   el actor puede compartir pesos inmutables, no hidden state ni buffers.
3. **Motor ↔ almacenamiento:** SQLite y replays contienen secretos de auditoría,
   incluidos decks/cartas. Se consideran datos sensibles aunque sean de una
   simulación.
4. **Entrenamiento cloud:** datasets/checkpoints salen únicamente por el
   controlador aprobado. Credenciales, tokens y claves nunca entran en el repo,
   replay ni manifiesto.
5. **Versión del navegador (`browser/`):** no hay servidor. El motor, el bot y las
   cartas de todos están en el navegador de quien juega. La mesa tapa lo que no le
   toca ver, pero se puede leer con las herramientas de desarrollo: sirve para jugar,
   no para certificar un resultado. No envía a ningún sitio jugadas ni cartas.

## Controles mínimos

- Mantener la base y checkpoints bajo una carpeta con ACL exclusiva del usuario;
  no servir `D:\PokerBotData` como contenido estático.
- Redactar cartas rivales, seeds del mazo y payloads `audit_private` de logs,
  errores, telemetría y WebSocket durante juego humano.
- Verificar hashes de modelo/replay antes de evaluación; recordar que SHA-256
  aporta integridad comparativa, no autenticidad ante un atacante con escritura.
- Usar consultas parametrizadas (la API de `SqliteStore` ya lo hace), claves
  foráneas y límites de tamaño en JSON antes de aceptar datos externos.
- Separar el controlador cloud del servicio de juego. Ningún endpoint web local
  puede lanzar VMs, gastar presupuesto o acceder a credenciales.
- Desactivar cualquier adaptador de OCR, browser automation, accesibilidad o
  captura global; no forma parte de este producto.

SQLite v1 no cifra en reposo. Si otra cuenta del sistema o malware local está en
el modelo de amenaza, usar cifrado de volumen/BitLocker y controles del sistema
operativo. `secure_delete=ON` reduce restos de filas borradas, pero no limpia
copias, WAL históricos ni respaldos existentes.

Ante exposición de una carta privada en vivo, detener el torneo, marcar el
replay no certificable, conservar una copia para diagnóstico local y agregar una
prueba de no filtración antes de reanudar evaluaciones.
