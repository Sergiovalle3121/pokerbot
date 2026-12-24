# Límite de seguridad: simulador local y privado

## Alcance permitido

PokerLab ejecuta torneos creados por su propio motor, entrenamiento, replays y
evaluaciones locales.
No se conecta a PokerStars ni a otra sala, no captura pantalla, no inyecta
mouse/teclado, no lee memoria de terceros y no ofrece una API para automatizar
juego con dinero real.

El proceso de juego local enlaza HTTP/WebSocket solo a loopback
(`127.0.0.1`/`::1`), valida `Origin` y usa un token efímero por lanzamiento.
La inferencia local no necesita internet; el lanzador puede bloquear egress del
motor una vez descargado/verificado el modelo.

La única excepción es la **mesa para amigos**, que el dueño autorizó el
2026-12-24: mientras él tenga una abierta, el motor escucha también en las
direcciones privadas de este equipo (la red de casa u oficina, o una red privada
como Tailscale), en otro puerto (3031) y solo para esa mesa. Nunca escucha en una
dirección pública ni abre puertos del router. Deja de escuchar cuando el dueño
cierra la mesa, 30 minutos después de abrirla si nadie empieza, 5 minutos
después de terminar el torneo o al detener PokerLab. Con
`POKERLAB_FRIENDS_LAN=0` la mesa queda solo en este equipo. Es para jugar entre
conocidos y sin dinero real.

## Fronteras de confianza

1. **UI humana ↔ motor:** la UI solo recibe estado público y las cartas del
   asiento humano que tiene el turno. Nunca recibe audit replay durante una mano.
   Si juegan varias personas, comparten equipo, pantalla y token: la página tapa
   las cartas hasta que cada una confirma que es su turno.
2. **Motor ↔ agente:** cada asiento obtiene una `Observation` nueva con cartas
   propias y estado público. Cada asiento lleva su propia memoria de los rivales,
   hecha con apuestas públicas; los pesos del modelo sí se comparten, porque no cambian.
3. **Motor ↔ almacenamiento:** SQLite y replays contienen secretos de auditoría,
   incluidos decks/cartas. Se consideran datos sensibles aunque sean de una
   simulación.
4. **Repositorio y archivos:** credenciales, tokens y claves nunca entran en el repo,
   replay ni manifiesto.
5. **Mesa para amigos ↔ invitados:** cada asiento tiene una clave al azar de 132
   bits que va en su enlace, después de `#`: el navegador no la manda en la
   dirección, sino en una cabecera. Con ella recibe la mesa como la ve ese
   asiento: sus cartas, sacadas de su propia `Observation`, y lo público. Las
   cartas de los demás llegan solo cuando la mano las muestra. Sin clave no se ve
   nada. Ese puerto no sirve la API del dueño (torneos, replays, evaluaciones,
   token), y el panel del dueño no recibe cartas de nadie. Se comprueban `Host`
   (solo las direcciones en las que escucha, contra DNS rebinding) y `Origin`.
   Quien tiene el enlace de un asiento juega ese asiento: cada enlace se manda
   solo a su persona, y tanto ese asiento como el dueño ven en cuántos
   dispositivos está abierto. Solo escucha en la red de la casa u oficina y en
   una red privada como Tailscale: la red compartida de un proveedor de internet
   no cuenta. Al cerrarse no contesta ni a las conexiones que ya estaban
   abiertas. La conexión es HTTP sin cifrar: quien pueda espiar esa red
   puede leer la clave y las cartas de un asiento, así que no se usa en una red
   pública ni se abre a internet. Quien abre la mesa es de confianza: su pantalla
   no muestra las cartas de nadie, pero el motor que las reparte corre en su equipo.
6. **Versión del navegador (`browser/`):** no hay servidor. El motor, el bot y las
   cartas de todos están en el navegador de quien juega. La mesa tapa lo que no le
   toca ver, pero se puede leer con las herramientas de desarrollo: sirve para jugar,
   no para certificar un resultado. No envía a ningún sitio jugadas ni cartas.

## Controles mínimos

- Mantener la base de partidas bajo una carpeta con ACL exclusiva del usuario;
  no servir `D:\PokerBotData` como contenido estático.
- Redactar cartas rivales, seeds del mazo y payloads `audit_private` de logs,
  errores, telemetría y WebSocket durante juego humano.
- Verificar hashes de modelo/replay antes de evaluación; recordar que SHA-256
  aporta integridad comparativa, no autenticidad ante un atacante con escritura.
- Usar consultas parametrizadas (la API de `SqliteStore` ya lo hace), claves
  foráneas y límites de tamaño en JSON antes de aceptar datos externos.
- Ningún endpoint web local puede lanzar VMs, gastar presupuesto o acceder a
  credenciales.
- Desactivar cualquier adaptador de OCR, browser automation, accesibilidad o
  captura global; no forma parte de este producto.
- La mesa para amigos lleva sus pruebas de no filtración en
  `crates/poker-server/src/friends/tests.rs`: nada sin clave, ninguna carta
  ajena antes de mostrarse y nada de la API del dueño en el puerto de invitados.
  Cualquier cambio en `friends.rs` las tiene que pasar.

SQLite v1 no cifra en reposo. Si otra cuenta del sistema o malware local está en
el modelo de amenaza, usar cifrado de volumen/BitLocker y controles del sistema
operativo. `secure_delete=ON` reduce restos de filas borradas, pero no limpia
copias, WAL históricos ni respaldos existentes.

Ante exposición de una carta privada en vivo, detener el torneo, marcar el
replay no certificable, conservar una copia para diagnóstico local y agregar una
prueba de no filtración antes de reanudar evaluaciones.
