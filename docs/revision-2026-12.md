# Revisión de diciembre de 2026

Qué se encontró al revisar el proyecto entero y qué pasó con cada cosa. Todo se
comprobó ejecutando o siguiendo el código antes de anotarlo aquí.

## Corregido

| Qué pasaba | Qué pasa ahora |
|---|---|
| La mesa nunca mostraba cómo terminaba una mano: saltaba a la siguiente decisión. Si te eliminaban, veías el tablero de otra mano. | Se ven las jugadas de los bots, las cartas mostradas, quién ganó, cuánto y con qué. |
| Solo podía jugar una persona. | De una a seis en la misma pantalla, con las cartas tapadas entre turno y turno. |
| Cualquier error al arrancar abría una partida simulada que no era póker, sin decirlo. | Se explica el error y se puede reintentar. La demostración solo se abre a petición. |
| Recargar la página perdía el torneo. | La página vuelve a la misma partida. |
| Ctrl+C igualaba la apuesta, dejar una tecla pulsada jugaba varias manos y un doble clic actuaba en el turno siguiente. | Esas teclas no juegan, hay una pausa corta al empezar cada turno y el all-in pide confirmación. |
| Con pocas fichas, «Subir» fallaba siempre. | Se ofrece solo el all-in, que es la única subida legal. |
| En ventanas angostas no se veían las cartas propias. | Se ven en cualquier ancho. |
| Si el modelo tardaba, jugaba por él un bot de reglas fijas sin avisar. | La mesa lo avisa y dice en cuántas decisiones pasó. |
| Exportar otra vez un modelo con el mismo nombre impedía crear partidas. | Cada versión se guarda aparte. |
| `start-local.ps1` rechazaba cualquier modelo entrenado, y la app los llamaba «sin entrenar». | Los carga, y la etiqueta sale del manifiesto. |
| El historial público de una mano incluía las cartas de quien se retiró y las cartas quemadas. | Son privadas hasta que termina el torneo. |
| La acción all-in cambiaba de número según las fichas, así que una red tenía que aprenderla varias veces. | En `discrete_bets.v2` el all-in es siempre la misma acción. |

## Lo que mide el protocolo congelado, y lo que no

El protocolo de 700,014 torneos no se cambió: está comprometido de antemano y
cambiarlo después de ver resultados le quitaría valor. Pero tiene límites que
conviene conocer al leer la etiqueta `strong`:

- **Se puede superar con poco.** Compara al candidato solo con TAG, y TAG no es
  el mejor de los bots de reglas fijas. El propio bot `nit`, que nunca mira la
  mesa, pasa el criterio: en una corrida completa ganó +61.2 % y TAG, +49.5 %.
- **El cero no es el punto de partida.** Un jugador que nunca apuesta y se
  retira ante cualquier subida gana +28.0 % de ROI en promedio, porque los rivales
  de tres de los siete grupos se eliminan entre ellos.
- **Los márgenes salen estrechos.** Trata como independientes torneos que
  comparten las mismas barajas. El margen real del total es entre un 12 y un 18 % mayor,
  y el de un grupo suelto puede serlo hasta un 69 %.
- **No busca puntos débiles.** Sus rivales no aprenden. El bot lleva la etiqueta
  `strong`, pero una copia suya que siguió entrenando 30 minutos solo contra él gana
  +34.0 % sentada con cinco copias del original.

Por eso los resultados publicados junto al modelo añaden otras pruebas y
calculan el margen por bloques de barajas. Para una versión 2 del protocolo se
propone comparar con el mejor bot de reglas fijas en cada grupo, sumar rivales
que aprenden y remuestrear bloques completos.

## Reglas del motor

El motor coincide con PokerKit en todas las manos comparadas. Hay tres detalles
de torneo que difieren de la práctica habitual. No se tocaron porque cambiarlos
invalidaría esa certificación:

- Si a la ciega grande no le alcanza para pagarla, los demás pueden igualar
  por menos de la ciega completa.
- Cuando se elimina a quien debía una ciega, el botón avanza de forma
  simplificada y un jugador puede saltarse una ciega.
- Si dos jugadores con las mismas fichas caen en la misma mano al borde de los
  premios, cobra uno solo en vez de repartirse.

## Entrenador anterior y nube

`pokerlab-train train-phase` y el controlador de Google Cloud siguen en el
repositorio, pero **no deben usarse para gastar dinero** tal como están. El bot
actual no los necesita: se entrenó con `pokerlab_training.selfplay` en CPU.

| Problema | Consecuencia |
|---|---|
| Cada lanzamiento en la nube hace una sola actualización de 64 decisiones, sea cual sea la fase aprobada. | Se paga la máquina y el modelo sale sin entrenar. |
| Cada actualización descarta los torneos en curso. | El bot casi no ve ciegas altas, pilas cortas ni finales. |
| Durante los primeros 10 millones de decisiones, casi todos los rivales son la red sin entrenar. | Aprende a ganarle a un jugador al azar. |
| Parte de los ajustes de los archivos TOML se ignora (recorte, entropía, pesos de la pérdida, GAE y reparto de rivales), pero se guarda el hash del archivo entero. | Dos experimentos que parecen distintos pueden ser el mismo. |
| Guarda 17 MB en cada actualización y no borra nada. | Llena el disco en horas. |
| En Windows el controlador no encuentra `gcloud`. | No puede lanzar, y tampoco apagar, una máquina. |
| `reconcile` cobra el máximo por lanzamientos rechazados y no avisa de máquinas detenidas que siguen costando. | El presupuesto se agota sin haber gastado, o se gasta sin saberlo. |
| Los comandos para reanudar de `training/README.md` (`train-phase`) y `cloud/README.md` fallan tal como están escritos. | La corrida no continúa. Hay que repetir las opciones con las que empezó y, en la nube, indicar la carpeta entera de la corrida. |

## Pendiente de tu decisión

- **Jugar desde varios equipos.** Hoy todos comparten una pantalla. Abrir el
  servidor a la red local cambia el límite escrito en
  `docs/offline-threat-boundary.md`, así que no se hizo.
- **Protocolo de evaluación v2**, con los cambios de arriba.
- **Entrenador anterior y nube:** arreglarlos o retirarlos.
- **Integración continua.** El repositorio no ejecuta ninguna prueba al subir
  cambios, y `scripts/test-all.ps1` solo funciona en un equipo con disco `D:`.
