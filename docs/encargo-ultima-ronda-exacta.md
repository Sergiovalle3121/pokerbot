# Encargo: calcular de forma exacta la última ronda

Para una sesión de Claude Code en la nube. Haz lo que pide este documento, de principio a fin.
Antes de empezar, `git fetch` y mira si otra rama ya tiene `crates/poker-sim/src/river.rs`: si la
hay, sigue desde ella en vez de empezar de cero.

## Para qué

El dueño quiere «el Stockfish del póker»: que el bot juegue lo mejor posible. Nada de pantallas.
No es técnico: lo que escribas para él, en español sencillo y corto, con cada resultado, también
los malos. El código y sus comentarios van en inglés, como el resto.

El bot es una red que juega de memoria, sin calcular. La medida principal es cuántas ciegas por
cada 100 manos le gana un rival entrenado solo contra él (menos es mejor). Tarda unos 40 minutos y
tiene un ruido de unos 2 puntos. El bot de la app: 19.2 y 17.2 (semilla 3). La candidata,
`promedio` con `river_rule.v1`: 7.3 (semilla 2) y 7.8 (semilla 3). Lo que gana ese rival sale
sobre todo de la última ronda entre dos jugadores (`docs/diagnostico-regla-2026-12.md`). Este
módulo la calcula de forma exacta: primero para medir en minutos y sin ruido de entrenamiento, y
después para resolverla. Tres revisores y ChatGPT ya atacaron el diseño; aquí está lo que quedó.

## Cómo trabajar

- En tu propia rama, desde master, con commits pequeños y push a menudo: que nada se pierda si se
  corta la máquina. Prepara la terminal con `source scripts/training-linux.sh`.
- De `docs/continuar.md` basta con las secciones 3, 5, 6 y 9. No revises el repositorio entero.
- Cuida los tokens: encadena pasos, no mires un proceso hasta que avise y no lances grupos de
  agentes.
- Otra máquina, en la rama `claude/gracious-gates-ts208w`, entrena y mide las candidatas. Ahí
  aparecerán `river_rule.v2` (la regla ampliada a apuestas pequeñas), `by_street` y `seated` (un
  jugador que usa otra red en los duelos de la última ronda) y el rival nuevo contra `promedio` +
  v2. No podéis escribiros: la sesión principal lee vuestro avance, revisa los pull requests y los
  fusiona.
- Mientras programas, tu procesador está parado: en cuanto esa rama tenga `river_rule.v2`, tráela a
  la tuya y entrena en segundo plano un rival nuevo contra el bot de la app con esa regla, semilla
  3, para compararlo con 17.2. Si `entrenamiento/` ya tiene esa medida, no la repitas. Una sola a la
  vez. Guárdala y anótala como las demás.
- Si algo de este encargo no cuadra con el código, manda el código: haz lo correcto y explica el
  cambio en el pull request.

## Hito 1: la mejor respuesta exacta (medida C)

Rust en `crates/poker-sim/src/river.rs`: ese crate ya tiene `privileged-training`, la FFI,
`StrengthTable`, `Pots` y `settled_equities`. La herramienta, en
`training/pokerlab_training/selfplay/river.py`. La red la pasa torch en bloques de unas 16,000
filas, así vale cualquier jugador (una función de filas a logits, con regla o sin ella).

1. **Situaciones.** En partidos normales con cuota (`odd_sizes` 0, torneos enteros), el comienzo de
   la última ronda con exactamente dos jugadores vivos, los dos con fichas y con red. Se guarda con
   probabilidad p sacada de un `SplitMix64` aparte, para no cambiar el juego. Las que se quedan en
   dos a mitad de ronda se cuentan aparte y no se usan. Guarda: copia de la partida, `TableMemory`,
   `unit`, códigos, cuántos recibieron cartas, las decisiones anteriores de esos dos en la mano (546
   bytes y acción; salen de `Env::act`, como las filas del que aprende) y las cartas reales de los
   retirados.
2. **La copia.** `Tournament` arrastra todo el historial y al final enseña las cartas reales. Añade
   en el motor, bajo `privileged-training`, algo como `hypothetical()`: sin historial y con otras
   cartas distintas que no estén en la mesa. De un final se leen las aportaciones, nunca el
   resultado del motor.
3. **Manos posibles.** El peso de cada una de las 1,081 parejas es el producto, sobre las decisiones
   anteriores de ese jugador en la mano, de la probabilidad de lo que hizo. Solo dependen de sus
   cartas los bytes 362..536 (`write_cards` en `features.rs`): codifica lo público una vez por nodo
   y las cartas una vez por mesa. Para la fuerza en la última ronda, `BoardSweep`; antes,
   `StrengthTable`. Junta las parejas con bytes iguales (unas 480 distintas en la última ronda y 169
   antes de las comunes). La codificación de hoy no puede cambiar ni un byte.
4. **Árbol**, con el propio motor (`legal_actions`, `apply_action` y `observation` sobre copias). El
   bot conserva TODAS sus acciones: si pierde alguna, ya no es él. El que explota tiene todos los
   tamaños mientras haya menos de 2 apuestas en la ronda; luego retirarse, pagar o all-in si hay
   menos de 3; y luego retirarse o pagar. Que sean parámetros: (2,3) para el número oficial y (1,1)
   para comparar rápido. Con un bote de 12 y 40 ciegas detrás salen 244 nodos entre los dos papeles;
   entero, 1,452.
5. **Finales**, para cada jugador en sus unidades: `Pots::read` y `settle` con valores (2,1), (1,1) y
   (1,2), o uno solo si hay retirada; `settled_equities`; menos `before`; entre `unit`, como
   `finish_hand`.
6. **Sumas en O(n) con cartas repetidas.** S = suma de r; C[c] = suma de las parejas con la carta c.
   Para h = {a,b}: K = S − C[a] − C[b] + r(h). Retirada: U·K. Enseñar: recorre por grupos de igual
   fuerza; W = S< − C<[a] − C<[b] antes de sumar su grupo; L igual desde arriba; T = K − W − L;
   valor = Ug·W + Ue·T + Up·L.
7. **Mejor respuesta.** Máximo por pareja en los nodos del que explota (empate: pasar o pagar), sin
   mirar las cartas de los retirados. Después se fija esa estrategia y se valora, igual que la jugada
   propia del bot en ese asiento, poniendo a cero las parejas que tocan esas cartas. g = mejor
   respuesta − bot. Puede salir negativa en una situación; no la recortes. En la jugada propia, la
   parte de los tamaños que no están en el árbol pasa a pagar; informa de cuánta es y, si pasa del
   1 %, repite con topes más anchos.
8. **El número.** C = 100 · suma(g1 + g2) / p / suma de `tally.hands` de todos los asientos (manos
   por jugador, no manos). Margen con bootstrap por mesa. Si es un rival contra cinco copias, solo su
   g y solo sus manos. C es lo que gana quien se desvía en una mano: no cuenta que el bot recuerda a
   sus rivales.
9. **Desglose que sume exacto**: por línea (habla primero, tras un paso, ante apuesta por tamaño,
   ante subida), jugada, jugadores vivos de 2 a 6 y fichas (hasta 10, 10-25, 25-50 y más de 50
   ciegas).
10. **Comparar.** Para comparar reglas, guarda los logits de los nodos y aplica cada máscara sin
    repetir la red. En las mismas situaciones solo es exacto si los jugadores son iguales hasta la
    última ronda; si no, cada uno con las suyas.

**Pruebas con respuesta conocida:**

- Codificar la pareja real da los mismos bytes que el simulador. Cambiar todas las cartas ocultas no
  cambia nada.
- Los finales son iguales a los del motor con manos reales, con botes laterales y eliminados.
- Las sumas rápidas dan lo mismo que un doble bucle. Con pesos iguales, K = 990.
- Contra `never_bets`, a dos jugadores, g1 + g2 = el bote. Contra uno que siempre paga, lo mismo que
  por fuerza bruta.
- Mesa Ks Qd 7h 4c 2s, apuesta del bote, 3 KK y 9 de 65 contra AA que se retira el 60 %: la mejor
  respuesta vale 0.50 botes.
- En 20,000 situaciones, la parte que se espera ganar al enseñar coincide con la real.

**Qué medir.** Empieza con 1,000 situaciones, mide la velocidad y amplía hasta ±0.3:

- Seis `promedio` sin regla, con v1 y con v2. Debe salir en ese orden, de más a menos.
- Seis bots de la app sin regla y con v2.
- El «rival reforzado»: el rival entrenado contra `promedio` + v2 (mientras no esté,
  `entrenamiento/rival-promedio-con-regla` contra `promedio` + v1) juega con su red hasta la última
  ronda y ahí la respuesta exacta con SUS manos posibles, contra cinco copias. Lo que añada dice
  cuánto se queda corto nuestro rival entrenado.

Al acabar: todas las pruebas de la sección 6 de la guía en verde, los números en
`docs/ultima-ronda-exacta.md` (corto: qué hace, cómo repetirlo y tabla de resultados) y pull request
listo para revisar. No lo fusiones. Sigue con el hito 2 sin esperar.

## Hito 2: resolver

CFR+ sobre el mismo árbol, actualizaciones alternas, media lineal, de 300 a 500 iteraciones, cada
jugador con su propio valor en premios. Con tres o más vivos la suma no es constante y CFR+ no
garantiza nada: una solución vale solo si la mejor respuesta exacta de cada uno gana menos del 0.5 %
del bote. Las demás se descartan y se cuentan por jugadores vivos.

- **Una resolución por jugador**: él con sus manos reales; el contrario, con una mezcla normalizada
  de manos del bot / de los rivales guardados en la misma línea / todas por igual. Compara 60/30/10,
  95/0/5 y 40/40/20 dejando `rival-1` fuera de la mezcla. Gana la que menos deje ganar a `rival-1`.
- **El contrario juega cada acción legal** al menos un 0.5 % al principio, bajando a 0.05 % al final;
  si no, los tamaños que nunca usa quedan sin respuesta. Se evalúa sin eso.
- **Pruebas.** La mesa de antes en equilibrio: AA paga 0.5, un farol y medio de 65, 0.375 botes para
  el que apuesta. Con valor 0.8 y aire 0.2, apuesta del bote y sin cartas repetidas: añadiendo 0.16
  de aire puro el otro no paga nunca; con 0.17, 0.50. Con premios 390/210, bote de 1000, dos con 1000
  detrás, un tercero con 6000 y apuesta de 1000: paga 0.4798, los faroles son 0.3580 de las apuestas
  y, con 0.25 de valor, el que apuesta tiene 129.05.
- **Primer uso, 300 situaciones**: cuánto menos se le gana a sus respuestas que a `promedio` + v2, con
  las manos del bot, las de `rival-1` y todas por igual. Y que ninguna pareja del contrario gane más
  contra lo nuevo que contra lo viejo (el peor caso y el percentil 5). Anota los segundos por
  resolución: mediana y percentil 95.

Otro pull request, igual que el primero.

## Todavía no

Enseñar a una red, tocar la ronda anterior (turn), jugar en vivo ni cambiar el bot de la app. Se
decide con estos números. La apuesta de antes de empezar, para compararla luego: sin regla, de 8 a 13
ciegas por cada 100 manos; con v1, de 4 a 8; con v2, de 2 a 4. Si `promedio` + v2 queda en 4 o menos
con dos rivales nuevos y C sale por debajo de 1.5, el siguiente sitio es el turn.
