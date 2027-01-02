# Continuar desde aquí

Para la sesión que siga con PokerLab. Con esta página basta para empezar: no hace falta
revisar el repositorio entero ni repetir lo que ya está medido.

**Qué se busca:** el mejor bot de póker que se pueda hacer aquí, «como un Stockfish del
póker»: mucho más difícil de ganar que el actual, medido como dice la sección 3, y que juegue
bien en condiciones reales (de 2 a 6 jugadores, gente que entra y sale, fichas y ciegas
distintas). El dueño no quiere invertir ahora en pantallas ni en una app: el esfuerzo va al
bot. La mesa para que cada amigo entre desde su teléfono ya está hecha (sección 7) y no pide
más trabajo. Es para jugar entre conocidos, sin dinero real.

## 1. Qué hay

- **El bot** `models/sng6_selfplay_v1` ya juega en la app y en la versión del navegador
  (`browser/`). Aprendió jugando contra sí mismo, 503 millones de decisiones.
- **El programa para la computadora del dueño** es `escritorio/`: una mesa dibujada y un chat para
  partidas con cartas de verdad. Trae `local/version_3`, que eligió el dueño el 2 de enero de 2027
  (sección 5.3, «Más práctica, y también contra quien ya supo ganarle»). Antes traía
  `local/version_2/nuevo` (sección 5, «Las dos redes, en los mismos torneos»), que se queda
  guardada. El dueño lo tiene instalado, y lo que cambie aquí no llega solo a su copia: en ella, la
  carpeta `bot/` lleva un solo manifiesto y su red, y para cambiar de bot se cambian los dos.
- **Su entrenamiento** está en `entrenamiento/`: el punto de control para seguirlo, sus
  versiones anteriores, los rivales que le ganan y `promedio`, una versión mejorada que aún
  no está en la app. Su README tiene la tabla de resultados, que se va completando.
- **La candidata a versión 2 era** `promedio` con la regla de la última ronda en su código:
  sus dos rivales nuevos le ganan 7.3 y 7.8 ciegas por cada 100 manos; los del bot actual,
  19.2 y 17.2. **Esos 7.3 y 7.8 eran optimistas:** el rival entrenado contra otra regla
  (`rival-promedio-v2`) le gana 12.5 (±1.1), y sin la regla, 10.8 (±1.0). La regla no lo hace
  más difícil de ganar (sección 4). Tampoco está publicada: entre cinco copias del bot actual
  pierde un 3.6 % (±1.5) y el límite era 2 %.
- **Su fuga principal** está medida. En la última ronda se retira demasiado ante apuestas
  muy grandes: tira el 82 % de las manos que superan a entre el 80 y el 90 % de todas, y
  ganaría el 84 % de las veces que pagara con ellas. `rival-1` vive de eso: le gana un 34 %
  por torneo, y perdería un 43 % si el bot solo dejara de retirarse ahí con manos decentes.
  Antes del flop juega parecido a Pluribus y a los profesionales.
- **Tres bots en pruebas calculan la última ronda:** el de la app, la versión 2, que es
  `autojuego-promedio` y copia además a la gente real, y la versión 3, que calcula igual con la red
  `mezcla-2-26`. Están en `local/`, enteros y en un módulo que abre Node en cualquier computadora,
  sin servidor. La app no los usa: solo el programa de `escritorio/`, que trae la versión 3. En
  contra de los dos primeros: el cálculo de la versión 2 no pasó su examen, y a los dos les gana más
  de lo que se había puesto de límite un rival entrenado el doble de tiempo contra ellos; al de la
  app, el doble que a la versión 2. A favor: a esas dos redes solas se les gana mucho más (sección
  5). En contra de la versión 3: su red falla por poco dos de sus cuatro límites, y calcular le
  quita un poco contra la gente inventada (sección 5.3). La apuesta pequeña que hacía la versión 2
  se quitó: contra gente de verdad no vale.

## 2. Preparar la máquina

```bash
source scripts/training-linux.sh    # en cada terminal; unos tres minutos la primera vez
mkdir -p ~/ejecuciones
```

- La nube da 4 núcleos y 15 GB de memoria, sin GPU. Entrena a entre 17,000 y 60,000
  decisiones por segundo, así que solo cabe un entrenamiento a la vez.
- Un comando en segundo plano se corta a los 30 minutos si no pides más. Pide siempre el
  máximo, dos horas (`timeout` de 7200000). `rival.sh` y `experimento-2.sh` se repiten tal
  cual y siguen donde se quedaron; `evaluate` y `selfplay.distill` empiezan de cero.
- Mientras corre uno, adelanta el código del paso siguiente. Si no queda nada que hacer,
  termina tu turno y espera el aviso: mirarlo cada pocos minutos solo gasta tokens.
- Cada comando es una terminal nueva: empieza con `source scripts/training-linux.sh` y vuelve
  a definir las variables que use.
- La máquina se borra al cerrar la sesión. Al terminar cada paso guarda lo entrenado con
  `bash entrenamiento/guardar.sh <carpeta> <nombre> "<mensaje>"`. Los rivales y lo
  descartado, siempre con `--ligero` al final: 3 MB en vez de 23. El autojuego a medias, con
  `--versiones`.
- Para seguir en otra máquina, copia `entrenamiento/<nombre>` a su carpeta de `~/ejecuciones`
  y repite el comando.
- No edites `rival.sh` ni `experimento-2.sh` mientras corren: bash los lee sobre la marcha y
  el que está en marcha se rompe al llegar a la línea cambiada.
- **En la computadora del dueño** (Windows) la app arranca con los `.ps1` de `scripts/`, pero
  entrenar y medir solo funciona en Linux: hace falta WSL 2 con Ubuntu, Rust y el
  repositorio clonado dentro de WSL. Ahí los comandos son los mismos. Solo si el dueño lo
  autoriza en esa sesión, y pregunta antes de instalar WSL.

## 3. Cómo se mide

| Pregunta | Comando, con `X` como carpeta del bot nuevo | Tarda | Bot actual |
|---|---|---:|---:|
| **¿Cuánto se le puede ganar?** Es la medida principal: menos es mejor | `bash entrenamiento/rival.sh X/checkpoint.pt ~/ejecuciones/rival-x` | 30 min | 19.2 |
| ¿Le gana al bot actual? | `python -m pokerlab_training.selfplay.evaluate X/checkpoint.pt --groups rivals --rival "v1=entrenamiento/bot/checkpoint.pt" --tournaments 40000` | 10 min | 0 % |
| ¿Le siguen ganando los rivales guardados? | `python -m pokerlab_training.selfplay.evaluate entrenamiento/rival-1/snapshots/000144.pt --groups rivals --rival "nuevo=X/checkpoint.pt" --tournaments 40000` | 10 min | +34.0 % |
| ¿Se cerró la fuga de la última ronda? | `python training/tools/river_answers.py rival=entrenamiento/rival-1/snapshots/000144.pt --others nuevo=X/checkpoint.pt` | 1 min | +355 |
| ¿Qué costumbres tiene, junto a las de Pluribus? | `python training/tools/bot_habits.py nuevo=X/checkpoint.pt --beside training/tools/pluribus.json` | 1 min | |

La primera son ciegas grandes por cada 100 manos que gana una copia suya entrenada solo
contra él, siempre con la misma práctica. El partido directo contra el bot actual no mide
el progreso: solo sirve para comprobar que no pierde mucho.

**Pero un rival entrenado solo da un mínimo** (sección 4). Desde diciembre de 2026 cada candidata
se mide de dos formas, y el rival nuevo queda para la finalista:

- **Lo que más le gana cualquiera de los rivales guardados**, solo contra cinco copias suyas, con
  la misma semilla para todos: `python training/tools/cross_table.py --bot "nuevo=X/checkpoint.pt"
  --rival "rival-1=entrenamiento/rival-1/snapshots/000144.pt" …`.
- **C, lo que se le podría ganar en la última ronda**, calculado exacto en unos minutos:
  `python -m pokerlab_training.selfplay.river X/checkpoint.pt` (`docs/ultima-ronda-exacta.md`).

Al bot de la app, el rival guardado que más le gana es `rival-1`, 22.2 (±1.4), y su C es 24.9
(±0.6). Otras tres herramientas imitan a un amigo:

- `python -m pokerlab_training.selfplay.against_people X/checkpoint.pt`: lo que le gana a gente
  inventada, y lo que deja sin ganar.
- `python -m pokerlab_training.selfplay.river_habits X/checkpoint.pt`: lo que le saca en la última
  ronda quien sigue una costumbre sencilla. Con `--plan`, si el bot calcula esa ronda, y con
  `--small-bet`, si hace la apuesta pequeña.
- `python training/tools/coin_tricks.py X/checkpoint.pt`: lo mismo, con trucos en las otras rondas.
  Con `--small-bet` el truco es la apuesta pequeña de `reads.py`, que solo se hace a quien parece
  gente. Contra quién se dice con `--strangers flexible` (o `pesimista`, o `castigador`),
  `--people`, `--raisers`, `--styles` o `--rival NOMBRE=RUTA`; sin nada, contra copias suyas.
- `python training/tools/same_people.py X/checkpoint.pt --other nueva=Y/checkpoint.pt`: dos redes
  contra la misma gente inventada, en los mismos torneos: cuánto más gana la segunda, en ciegas y en
  parte de una entrada. `old_friends.py` compara igual una red consigo misma, con otra memoria.

**En todas ellas el bot de la app juega solo con su red**, sea el medido o el rival, sin la regla de
los ausentes que lleva en la app (sección 4). Con todos sentados casi no cambia nada: un +0.1 %
(±0.1) por torneo. `evaluate` se la pone al bot medido con `--absent-rule absent_rule.v1`.

`rival.sh` acepta además semilla, decisiones y opciones del entrenador. Con
`--target-river-rule river_rule.v1` (o `v2`) el bot medido juega con esa regla de la última
ronda, como si estuviera en su código, y con `--target-river-policy Y/checkpoint.pt`, la última
ronda contra un solo rival la juega otra red; con `--target-small-bet`, hace la apuesta pequeña
(`cross_table.py` mide a un bot que la hace con `--small-bet`):
`bash entrenamiento/rival.sh X/checkpoint.pt ~/ejecuciones/rival-x 2 3.78e7 --target-river-rule river_rule.v1`.
`medida.py` enseña además cuánto gana el rival según cuántos juegan y con cuántas fichas.
Con `--strangers flexible` no entrena contra el bot, que solo es por donde empieza, sino contra
desconocidos de `strangers.py`, siempre los mismos cinco en cada mesa.

**Cuánto cambia por azar.** El bot mide 19.2 con una semilla (la 20261224) y 17.2 con otra
(la 3): unas 2 ciegas. `promedio` y sus variantes se midieron con la semilla 2. Compara
siempre con la misma semilla, y no des por buena una diferencia de 2 con una sola medida:
pide 4, o dos semillas.

**Con 37.8 millones de decisiones no basta para decidir.** Dos rivales que con esa práctica ganaban
casi lo mismo, 8.3 y 9.0, con el doble ganan 33.2 y 18.1. Para saber cuánto se le puede ganar a una
red, pide `7.56e7`, una hora y media; `medida.py` da entonces las dos cifras.

## 4. Lo que ya se sabe

Para no volver a gastar tiempo en ello:

- **Más de lo mismo no sirve.** Contra su propia versión de 403 millones de decisiones, el
  bot gana +1.7 % (±2.1), con las dos medidas juntas: +0.5 % y +2.8 % (±3.0 cada una).
- **Una sola versión no dice si el entrenamiento avanza.** `autojuego-largo` jugó 40 millones de
  decisiones más con la misma receta y empeoró en la última ronda: jugándola perfecto se le ganan
  17.6 ciegas por cada 100 manos (±0.6), y antes, 13.7 (±0.5). El promedio de varias versiones es
  una medida más fina.
- **Practicar contra estilos que se rinden más tampoco.** Los estilos al azar del entrenamiento se
  retiran el 16 % de las veces ante medio bote; la gente, mucho más. Se probó a que lo hicieran el
  44 %, en otra copia con los mismos 40 millones:

  | Red | Jugando perfecto la última ronda se le ganan | A la gente le gana, por entrada |
  |---|---:|---:|
  | `autojuego-largo`, el punto de partida | 13.7 (±0.5) | +89.0 % |
  | 40 millones más, como siempre | 17.6 (±0.6) | +86.5 % |
  | 40 millones más, con esos estilos | 16.6 (±0.6) | +89.7 % |

  La gente son una mesa mezclada y cinco personas inventadas, 8,192 torneos con cada una; la
  diferencia entre dos filas tiene un margen de ±2.1. Para quedarse con ello tenía que ganarle 5
  puntos más a la gente y empeorar menos de 1 en la última ronda. El cambio no está en el código.
- **A cada tipo de persona inventada le gana más del 70 % de una entrada por torneo.** Se pedía un
  30 %. El bot contra cinco iguales, 10,000 torneos con cada tipo, las redes solas; cada cifra,
  ±3.5 o menos. El suelo es lo que gana en su sitio alguien que nunca apuesta, solo porque los otros
  juegan mal:

  | Contra cinco de | La red de la versión 2 | El bot de la app | El suelo |
  |---|---:|---:|---:|
  | Normal | +83.2 % | +80.8 % | −19.3 % |
  | Normal 2 | +89.5 % | +83.4 % | −13.0 % |
  | Se rinde | +78.8 % | +71.8 % | −34.3 % |
  | Solo paga | +107.8 % | +95.3 % | −16.9 % |
  | Farolero | +83.4 % | +75.9 % | −19.6 % |
  | Farolero sin faroles | +89.7 % | +77.0 % | −20.3 % |
  | Cambia | +86.8 % | +86.7 % | +51.7 % |
  | No suelta una pareja | +108.1 % | +105.8 % | −4.2 % |
  | Líder que aprieta | +89.8 % | +86.3 % | +23.7 % |
  | Tramposo | +83.4 % | +71.6 % | −39.7 % |
  | Mesa mezclada | +84.3 % | +78.9 % | −2.3 % |

  La mesa mezclada tiene uno de cada: normal, se rinde, solo paga, farolero y cambia. Es gente
  inventada ajustada a promedios públicos, no gente de verdad.
- **Unos pocos rivales entre los contrarios tampoco.** Tras 218 millones más con cuatro
  versiones de `rival-1`, le gana a ese rival pero uno nuevo le gana más: 25.3 en la medida
  principal, frente a 19.2 (`experimento-721m`, `rival-2`). Eran solo un 3 % de los asientos.
- **El autojuego da vueltas:** cada versión tapa una fuga y abre otra. `rival-1` le gana un
  33.5 % (±3.3) al bot, pero solo un 12.0 % (±3.5) a una mesa con cinco versiones antiguas.
- **Por qué el autojuego no cierra la fuga de la última ronda:** entre copias suyas, pagar
  apuestas de 1.25 a 2.5 botes con sus mejores manos acierta el 43 % de las veces y necesita
  cerca del 40 %. Ni gana ni pierde con ello, así que nunca lo aprende.
- **Enseñarle la regla de la última ronda a la red no basta.** Tras 60 millones de
  decisiones con `distill --river-rule river_rule.v1 --rule-weight 10 --river-bets 0.25`, todavía tira el
  47 % de las manos que superan a entre el 80 y el 90 % (antes, el 80 %) y un rival nuevo le
  gana 12.3, frente a 11.4 (`promedio-regla`). En autojuego, las apuestas de 2.5 botes o más
  en la última ronda son el 0.1 % de las decisiones: por eso hay apuestas de práctica.
- **La regla en el código del bot tapa una fuga, pero no lo hace más difícil de ganar.**
  Parecía que sí: `promedio` con ella mide 7.3, frente a 11.4 sin ella, con la misma semilla
  (`rival-promedio-con-regla`), y 7.8 con la semilla 3 (`rival-promedio-con-regla-3`). Pero
  `rival-promedio-v2`, que se entrenó contra la regla ampliada, le gana **12.5 (±1.1)** a
  `promedio` con la regla de hoy y 10.8 (±1.0) sin ella, en 20,000 torneos cada uno: encontró
  algo que los otros dos no vieron, y vale igual con regla que sin ella. Lo máximo que le gana un
  rival guardado es 13.8 (±1.7) sin la regla, el de `rival-promedio`, y 12.5 con ella: esa
  diferencia es ruido.
  El cálculo exacto dice lo mismo: con la regla se le puede ganar algo **más** en la última ronda,
  +0.7 (±0.2) a `promedio` y +0.3 (±0.2) al bot de la app. Al bot, un rival nuevo le gana 15.4 con
  ella y 17.2 sin ella, con la misma semilla (`rival-bot-con-regla-3`): cabe en el ruido.
- **Un solo rival entrenado da un mínimo de lo que se puede ganar, no la medida.** Dos
  candidatas se comparan por lo que más les gana *cualquiera* de los rivales guardados.
- **`rival-promedio-v2` vive del turn y la última ronda juntos.** Solo contra cinco `promedio` gana
  10.8 (±1.0). Si en alguna ronda juega `promedio` por él (20,006 torneos cada uno, la misma
  semilla):

  | Hasta dónde juega el rival, y luego `promedio` | Gana | Desde dónde juega el rival, y antes `promedio` | Gana |
  |---|---:|---|---:|
  | Antes del flop | 0.3 (±0.9) | Desde el flop | 6.6 (±0.8) |
  | Y el flop | 0.8 (±0.9) | Desde el turn | 5.3 (±0.8) |
  | Y el turn | 3.2 (±0.9) | Solo la última ronda | 2.3 (±0.8) |

  La última ronda es la que más pesa: sin ella pierde 7.6 de sus 10.8, aunque la suya sola vale
  2.3. Lo que aporta cada una de las demás no se puede separar: antes del flop son 4.2 en una
  columna y 0.3 en la otra; el turn, 3.0 y 2.4. Después de la última ronda toca el turn porque una
  mano se resuelve de atrás hacia delante.
- **A un rival entrenado le queda muchísimo por ganar.** Si `rival-promedio-v2` jugara perfecto en
  la última ronda, sin cambiar nada antes, ganaría **31.7 (±1.1) más** (cálculo exacto). Su 10.8 es
  un mínimo muy bajo.
- **En la última ronda se les puede ganar mucho a todos, y repartido** (cálculo exacto,
  `docs/ultima-ronda-exacta.md`): 24.9 ciegas por cada 100 manos al bot de la app y 20.1 a
  `promedio`. No es una fuga que tape una regla: hay que calcular la ronda.
- **El final del autojuego empeora la última ronda.** A la versión 001000 (265 millones de
  decisiones) se le pueden ganar 18.5 (±0.6) ahí; a la 001440 (381 millones), 23.7 (±0.6), mientras
  el azar bajaba de 0.0103 a 0.0065; desde ahí hasta el final solo sube 1.2 (el bot, 24.9 ±0.6). Con
  el azar fijo en 0.012 pasa lo contrario: 160 millones más la mejoran, de 17.2 a 13.7. Apunta a que
  la causa era esa bajada, pero no hay una prueba con todo lo demás igual.
- **Ampliar esa regla a las apuestas pequeñas la estropea.** Con `river_rule.v2`, que tampoco
  se retira con sus mejores manos ante apuestas de menos de 0.95 botes, `promedio` mide 15.1:
  el doble que con la de hoy (7.3) y más que sin ninguna (11.4), con la misma semilla
  (`rival-promedio-v2`). Que se retirara más de lo que pide la cuenta del farol no bastaba para
  saber que debía pagar más.
- **`--schedule-rows 1000000000` no «continúa»:** sube de golpe el ritmo y el azar. Para
  mantener un valor, dale el mismo número a la opción inicial y a la final.
- **La memoria de rivales no es la fuga.** Sin ella, `rival-1` gana todavía más (+40.0 %).
- **Los trucos sencillos de antes de la última ronda no le ganan al bot de la app.** Un sexto
  jugador igual que él los usa o no en cada mano según una moneda (`training/tools/coin_tricks.py`,
  20,000 torneos). Cada vez que usa uno, en % de una entrada: subir al mínimo desde el botón con
  tres vivos, en vez de retirarse, **−1.9 (±0.9)**; seguir apostando el 75 % del bote en cada ronda
  después de haber subido, **−1.8 (±1.2)**; subir a medio bote la primera apuesta del flop, **−1.2
  (±0.9)**. El control, que es la propia red otra vez, −0.8 (±2.2).
- **En la última ronda tampoco le gana ninguna costumbre sencilla.** Se le podrían ganar 24.2 ciegas
  por cada 100 manos (±0.9), pero solo jugándola perfecta. Diez costumbres pierden o se quedan en
  nada (`selfplay/river_habits.py`, 1,600 finales): farolear siempre con lo peor, de −0.4 a −1.3
  según el tamaño; pagar siempre con una pareja, −1.5; apostar fuerte con lo mejor, −0.3. Las tres
  que propuso otra IA, con 25 ciegas o más, dan −0.2 (±0.2), −0.1 (±0.1) y −0.0 (±0.1); ella
  esperaba +2.8, +1.9 y +1.3. Y una tabla con lo que hacer en cada situación y con cada mano,
  elegida con la mitad de los torneos y medida con la otra: su mejor casilla da +0.2 (±0.1), las
  diez mejores nada (−0.1 ±0.4) y entera pierde 1.1 (±0.6). **A una persona le costaría mucho
  aprovechar ese hueco;** a un rival entrenado contra él, no.
- **Sus faroles de la última ronda están en su punto donde más apuesta:** un bote (35 % de faroles;
  harían falta 34) y todo (36 y 36). Le sobran con el 75 % del bote (46 y 31) y le faltan con dos
  botes (14 y 41), que casi nunca apuesta.
- **Un crítico que valora cada jugada** da medidas con menos ruido, pero ni un rival aprende
  más rápido con él ni basta un paso de mejora sobre el bot para ganarle.
- **El reparto de fichas al entrenar está bien:** el 64 % de las decisiones son con 25
  ciegas o más, que es donde el rival gana casi todo (del 88 al 91 %).
- **Contra Pluribus no se puede jugar.** Nunca se publicó y jugaba otro formato: fichas
  repuestas en cada mano, sin premios ni ciegas que suben. Usó 12,400 horas de procesador y
  búsqueda al decidir; este bot, 16 horas y ninguna búsqueda. No se puede afirmar que lo
  supera. Sí se puede decir cuánto le gana un rival entrenado solo contra él y qué resultado
  tuvo contra personas, con sus márgenes.

## 5. Experimentos, en orden

Escribe cada resultado en la tabla de `entrenamiento/README.md`, también si sale mal.

**Dónde estamos** (26 de diciembre de 2026):

- **Calcular la última ronda en vez de preguntarle a la red cierra el hueco**
  (`docs/ultima-ronda-calculada.md`): lo que se le puede ganar ahí a `promedio` baja de 19.9 a 1.4
  ciegas por cada 100 manos, y gana más que su red contra los cuatro rivales guardados. **Pero
  contra gente que juega mal gana menos:** de 3.3 a 24.7 menos por cada 100 manos contra las nueve
  personas inventadas. **Si copia sus errores, gana más que la red contra las nueve.** El primer
  plan que los copia ganaba 2.3 (±0.2) más, pero falló por poco una de sus normas. El segundo mira
  además lo fuerte que parece cada rival: pasó las suyas y **falló el examen**, contra seis personas
  que nadie había visto. A ellas les gana 0.5 (±0.2) menos que la red, de media: más abajo,
  «Reconocer a cada rival». Los tres cálculos ya están en el código del bot de la app, apagados
  (`crates/poker-river`): los enciende su manifiesto, cuando midan bien. Y el del turn, también
  apagado, que no pasó por poco (`docs/turn-calculado.md`).
- **La mejor red es el promedio del autojuego largo.** `promedio-temprano` jugó 160 millones de
  decisiones más contra sí mismo, con el azar (0.012) y el ritmo (1.5e-4) fijos
  (`entrenamiento/autojuego-largo/`), y otra red aprendió a imitar sus 13 versiones nuevas
  (`entrenamiento/autojuego-promedio/`). Lo que se le gana a cada una, en ciegas por cada 100 manos:

  | Red | Jugando perfecto la última ronda | El rival guardado que más le gana | Los ocho, de media | Ella, entre cinco copias del bot, por torneo |
  |---|---:|---:|---:|---:|
  | `promedio` | 20.1 (±0.5) | 13.8 (±1.7) | 7.7 | −4.0 % (±1.5) |
  | `promedio-temprano` | 17.2 (±0.6) | 12.8 (±1.6) | 6.3 | −4.5 % (±1.5) |
  | `autojuego-largo` | 13.7 (±0.5) | 8.4 (±1.7) | 3.4 | **−2.2 % (±1.0)** |
  | `autojuego-promedio` | **13.0 (±0.5)** | **6.5 (±1.5)** | 4.0 | −3.2 % (±1.0) |

  **Ninguna pasa todavía el límite para la app,** que es no perder más del 2 % contra el bot en
  80,000 torneos: la última versión se queda a dos décimas (−1.3 % y −3.0 % con dos semillas) y el
  promedio pierde un 3.2 %.
- **Pero las dos tienen un agujero nuevo, y lo encontró un rival entrenado contra la última versión.**
  Con el mismo tiempo y la misma semilla, salvo el del bot, en ciegas por cada 100 manos (al final,
  entre paréntesis):

  | Red | Lo que le gana su rival nuevo | Con más de 50 ciegas | De 25 a 50 | Con 25 o menos |
  |---|---:|---:|---:|---:|
  | `bot` | 19.2 (22.9) | — | — | — |
  | `promedio` | 11.4 (14.7) | — | — | — |
  | `autojuego-promedio` | **8.3 (10.4)** | +14.6 (±1.4) | +6.0 (±0.9) | 0 |
  | `autojuego-largo`, la última versión | **24.1 (32.6)** | +40.0 (±1.7) | +16.0 (±1.2) | +4 |

  La última versión parecía tan buena como el promedio en todas las demás medidas, y su rival le
  gana casi el triple y seguía subiendo. **El 8.3 era solo el principio:** con el doble de práctica,
  el rival de `autojuego-promedio` le gana 33.2 («Reconocer a cada rival»). Los dos rivales nuevos,
  ya entrenados, contra cada red en 10,000 torneos:

  | Red | `rival-autojuego-largo` | `rival-autojuego-promedio` |
  |---|---:|---:|
  | `autojuego-largo` | **30.6 (±2.1)** | 10.1 (±1.5) |
  | `autojuego-promedio` | **16.3 (±2.2)** | 9.6 (±1.5) |
  | `promedio` | 3.3 (±2.2) | 5.9 (±1.6) |
  | `bot` | 1.6 (±2.2) | 4.7 (±1.6) |

  El agujero es solo de las dos redes nuevas, más pequeño en el promedio, y el 8.3 era optimista.
  Con los diez rivales guardados, lo más que le ganan a cada red y la media: al bot, 22.2 y 8.1; a
  `promedio`, 13.8 y 7.1, y a `autojuego-promedio`, 16.3 y 5.8.
  **Desde ahora lo más que le gana un rival guardado a `autojuego-promedio` es 16.3, no 6.5.** Ese
  rival paga antes con manos raras y lo cobra en la última ronda, muchas veces yendo con todo.
  Ninguna red se da por buena con un solo rival nuevo: ni la última ronda exacta ni los ocho rivales
  guardados veían este agujero. **Si el bot calcula la última ronda, casi todo desaparece:** de 30.6
  y 16.3 le quedan unas 3 (±4) en las dos (`docs/ultima-ronda-calculada.md`).
- **Repartir la partida entre dos redes no bastó:** con el bot jugando por `promedio-temprano` las
  manos que empiezan con 20 ciegas o menos, pierde un 2.8 % (±1.0) en 80,000 torneos.
- **Si alguien se va de la mesa, una regla le quita siempre las ciegas.** Cuando solo quedan por
  hablar jugadores ausentes, subir las gana gratis, y la red solo lo hace el 75 % de las veces si se
  ha ido uno y el 44 % si se han ido los cinco. No hizo falta entrenar. La regla
  (`crates/poker-policy/src/absent_rule.rs`): si nadie ha entrado y todos los que faltan por hablar
  llevan 12 manos seguidas o más sin hacer nada, sube al mínimo. El bot de la app contra copias
  suyas que se van tras la mano 25, de cualquier sitio de la mesa, en 20,000 torneos por casilla
  y en % de una entrada:

  | Se van | Gana más cada vez que la usa | Por torneo, sin la regla | De más, si solo la lleva él | De más, si la llevan también las copias |
  |---:|---:|---:|---:|---:|
  | 1 | +1.71 (±0.32) | +16.9 (±2.2) | +0.9 (±0.9) | −0.1 (±1.5) |
  | 2 | +2.90 (±0.16) | +38.9 (±2.3) | **+5.0 (±1.3)** | **+2.9 (±2.0)** |
  | 3 | +3.82 (±0.10) | +72.0 (±2.4) | **+11.4 (±1.6)** | **+6.6 (±2.3)** |
  | 4 | +4.72 (±0.06) | +128.3 (±2.4) | **+22.1 (±2.0)** | **+13.3 (±2.4)** |
  | 5 | +5.56 (±0.03) | +260.0 (±1.4) | +0.1 (±0.1) | +0.1 (±0.1) |

  Con un solo ausente la usa menos de una vez por torneo, y casi no se nota. Con cinco ya les ganaba
  a todos; solo acaba antes.

  **La primera tabla prometía de más:** hasta 51 puntos, con cuatro ausentes. Allí estaban siempre
  justo a la izquierda del bot, el mejor sitio para la regla. En una mesa de amigos nadie más la
  lleva: vale la columna en que solo la lleva él.

  **Fingirse ausente cuesta más de lo que da.** Se puede repetir cada 12 manos, y al bot le cuesta
  cada vez 0.63 (±0.07) ciegas, un 2.2 % de una entrada, solo si esa persona va con todo con
  cualquier carta en cuanto la regla sube (medido aparte, sin una herramienta del repositorio). Pero
  para eso ha pasado 12 manos sin jugar: con seis en la mesa, hasta tres ciegas de las suyas.

  **Si no se va nadie, no cambia nada:** contra cinco copias normales la usa 0.15 veces por cada 100
  manos y el torneo cambia un +0.1 % (±0.1); contra gente inventada (normal, se rinde y tramposo),
  menos todavía. En el protocolo congelado, +163.7 % en vez de +163.6 %: solo le gana algo más a los
  muy cautos (+104.9 % en vez de +104.0 %), que a veces pasan 12 manos sin entrar. **El bot de la
  app ya juega con ella**: la enciende una línea de su manifiesto, y su red es la misma, byte a
  byte. A cinco copias de `rival-1`, el que más le gana, la regla no les da nada: +0.87 (±2.47) % de
  una entrada cada vez que la usa, 0.04 veces por cada 100 manos. Se mide con
  `training/tools/absent_players.py --rule --tournaments 20000` y `coin_tricks.py --absent N`; lo de
  `rival-1`, con `coin_tricks.py entrenamiento/bot/checkpoint.pt --absent 0 --tournaments 40000
  --rival entrenamiento/rival-1/snapshots/000144.pt`.

La idea que une los tres primeros experimentos: frenar las vueltas del autojuego.

### 1. La versión 2: el promedio, sin su fuga

`entrenamiento/promedio` es una sola red que aprendió a jugar como el promedio de 23
versiones del bot (`selfplay.distill`, 60 millones de decisiones, 25 minutos). Es más difícil
de explotar, pero conserva la fuga de la última ronda, y de ella vive también su rival nuevo.
La regla de `river_answers.py --rule size` la tapa: contra un solo rival, no se retira con sus
mejores manos ante una apuesta de un bote o más. Cuáles son depende del tamaño de la apuesta.

| Lo que gana | Al bot actual | Al promedio | Al promedio con la regla |
|---|---:|---:|---:|
| Un rival entrenado solo contra él, en ciegas (medida principal; con dos semillas, si las hay) | 19.2 y 17.2 | 11.4 | **7.3 y 7.8** |
| El rival del promedio sin la regla, por torneo | | +19.5 % (±3.4) | **+0.1 % (±2.2)** |
| `rival-1`, por torneo | +34.0 % (±1.6) | +14.7 % (±4.4) | **−16.3 % (±2.0)** |

La regla no se nota en el juego normal. En 40,000 torneos entre cinco copias del bot actual,
el promedio pierde lo mismo sin ella (4.0 % ±1.5) que con ella (3.6 % ±1.5).

1. **Enseñársela a la red: hecho, y no bastó** (sección 4). Por eso la regla va en el código
   del bot, no en la red.
2. **Medir el promedio con la regla en el código: hecho, 7.3** (sin ella, 11.4). La
   candidata es `promedio` con la regla.
3. **Confirmarla con otra semilla: hecho, 7.8** (`rival-promedio-con-regla-3`), frente al
   17.2 del bot con esa misma semilla. De qué vive ese rival nuevo y cuánto infla la regla
   las subidas está en `docs/diagnostico-regla-2026-12.md`. **Las dos medidas eran
   optimistas:** `rival-promedio-v2` le gana 12.5 (±1.1).
4. **Poner la regla en el código del bot: hecho.** La app y la versión del navegador juegan
   con ella si el manifiesto del modelo trae `"river_rule": "river_rule.v1"`, que escribe
   `export --river-rule river_rule.v1`. La versión 1 no la pide y juega igual que antes. El código está en
   `crates/poker-policy/src/river_rule.rs` y los límites, en una tabla aparte: para cambiar la
   regla (paso 6) bastan otra tabla y otro nombre, como explica el README de `poker-policy`.
5. **Publicarla como versión 2: no.** Se pedían tres cosas. Pasa el protocolo congelado (en su
   copia de Python gana un +163.7 %; el bot, +164.1 %). Quedar al menos 4 ciegas por debajo del
   bot lo cumplía con sus propios rivales (7.3 y 7.8), pero otro le gana 12.5. Y **falla** no
   perder más del 2 % contra el bot en 40,000 torneos: pierde un 3.6 % (±1.5). No es por la
   regla: sin ella, `promedio` pierde lo mismo.
6. **Ampliar la regla a apuestas de menos de 0.95 botes: hecho, y salió mal.** `river_rule.v2`
   mide 15.1 (con la de hoy, 7.3). Para darla por buena tenía que bajar 4; sube 7.8. Queda
   descartada, y la regla sigue siendo `river_rule.v1`.
7. **La siguiente candidata.** Falta una que pierda menos contra el bot. Tres se midieron en la
   última ronda y ninguna es mejor que `promedio` (20.1): la media de los pesos de las 23 versiones
   (22.0), la de las 12 últimas (25.9) y el bot hasta el river con `promedio` en él (22.2).
   `promedio-temprano` sí lo es (17.2), pero pierde un 4.5 % (±1.5) contra el bot. **El límite del
   2 % se mantiene**, y desde ahora se mide con 80,000 torneos por candidata: dos semillas de
   40,000, juntas, y cuenta el valor central.

### 2. Autojuego con freno (unas cinco horas)

**Antes de lanzarlo, lee las ideas 1 a 4 y la 12 de la sección 8** y decide con el dueño si
se cambia. El autojuego largo es casi su brazo `azar`, y salió bien (sección 5, «Dónde estamos»).
Tal como está, el guion mide el último punto de cada brazo y lo compara con su punto de partida,
que es un promedio de versiones: puede rechazar una mejora real.

```bash
bash entrenamiento/experimento-2.sh entrenamiento/promedio-temprano ~/ejecuciones/e2
```

Parte de la mejor red, que ya no es `promedio`, y sigue 200 millones de decisiones de dos maneras: con más azar
fijo (`azar`) y además con un imán hacia su propio promedio (`iman`). Luego mide cada una con
un rival nuevo. Dos horas por tanda: repite el comando hasta que imprima las dos medidas.

- **Vale la que mida al menos 2 menos que su punto de partida.** Si las dos quedan a menos de
  2 entre sí, quédate con `azar`.
- Señal a medio camino, que por sí sola no prueba nada (idea 1 de la sección 8): en
  `metrics.jsonl`, `fold_to_bet` por debajo de 0.40 (hoy 0.45) y `bet_share` por encima de
  0.34 (hoy 0.29).
- Si ninguna mejora, no se publica nada: otra con ritmo 1e-4 y `--entropy 0.014
  --final-entropy 0.014 --magnet 0.3`. Si tampoco, dale una dosis de verdad a los rivales: en
  `train.py`, baja la parte de mesas contra sí mismo de 0.56 a 0.32, sube la de versiones
  pasadas de 0.16 a 0.40 y mete en `snapshots/` los rivales nuevos de cada vuelta. Para tras
  tres vueltas sin bajar.

### 3. Promediar más versiones, o una liga (hechas las dos: ninguna pasó)

A `autojuego-promedio` un rival con bastante práctica le gana 33.2 ciegas por cada 100 manos (más
abajo, «Reconocer a cada rival»). Casi todo sale de la última ronda, y eso lo cierra el cálculo. Con
el cálculo puesto le ganan 18.1, en el flop y en el turn: es lo que hay que tapar entrenando, o
calculando también el turn (más abajo, «Buscar antes de decidir»). Para entrenar hay dos maneras, y
las dos son largas. **Una prueba decidió que fuera la primera, y no mejoró. La segunda dio una red
más difícil de ganar, pero que le gana menos a la gente: no pasó su examen** (más abajo, «Lo
medido»). La red del programa del dueño sigue siendo `autojuego-promedio`.

1. **La corrida larga.** `autojuego-largo` sigue 320 millones de decisiones más con su misma receta,
   con el azar (0.012) y el ritmo (1.5e-4) fijos, y otra red aprende el promedio de las versiones de
   las tres épocas. No hace falta código nuevo.
2. **La liga.** 100 millones de decisiones con los rivales guardados en sus propias mesas: 40 % de
   las mesas contra sí mismo, 15 % contra versiones anteriores, 20 % contra estilos y jugadores
   sencillos del simulador, 15 % un rival contra cinco copias de la que aprende y 10 % tres rivales
   distintos contra tres copias. Cuatro rivales no se sientan nunca, y las personas inventadas
   tampoco: son para medir. El entrenador ya sabe hacerla, y está apagada: `--league A.pt,B.pt,…`,
   con los archivos de los rivales.

**Lo que hace pensar que promediar sirve.** La otra sesión sentó al rival de la versión 2 con cinco
copias de cada red, en la computadora del dueño y con su propio simulador. A `autojuego-promedio` le
gana 7.4 (±1.6); al bot de la app, 0.2 (±2.6); a `promedio`, 1.5 (±2.5), y a `promedio-temprano`,
2.6 (±2.5). Con `rival-autojuego-largo` pasaba igual. Lo que ese rival aprendió contra una red casi
no le sirve contra las demás. A la última versión de `autojuego-largo` un rival nuevo le gana 24.1,
y al promedio de 13, 8.3.

**Pero el agujero de la última ronda sí lo comparten.** Con 75.6 millones de decisiones, el rival de
`autojuego-promedio` le gana 33.2 y el del bot de la app, 52.2, y casi todo sale de ahí. Si solo usan
lo que aprendieron hasta el turn, ganan 5.8 (±2.4) y 6.5 (±2.9), medido por la otra sesión.
Promediar achica ese agujero; quien lo cierra es el cálculo.

**Lo que hace dudar.** Puede que todas compartan un defecto que ningún rival guardado ha buscado, y
entonces más de lo mismo lo afianza. Un rival fijo no lo ve: hace falta uno que se adapte.

**La prueba.** Otra red aprende el promedio de 25 versiones que ya están guardadas, repartidas como
una baraja para que todas cuenten igual: las 12 de antes y las 13 de `autojuego-largo`. Un rival
nuevo entrena solo contra ella, y otro igual solo contra `autojuego-promedio`. En los dos, la última
ronda la juega la alumna, que imita al cálculo (`docs/encargo-rival-con-alumna.md` dice cómo
prepararla):

```bash
E=entrenamiento; A="--target-river-policy alumna/checkpoint.pt"
python -m pokerlab_training.selfplay.distill $E/autojuego-promedio/checkpoint.pt \
  $(ls $E/bot/snapshots/*.pt | head -12) $E/autojuego-largo/snapshots/*.pt \
  --output ~/ejecuciones/promedio-25
bash $E/rival.sh ~/ejecuciones/promedio-25/checkpoint.pt ~/ejecuciones/rival-25 2 7.56e7 $A
bash $E/rival.sh $E/autojuego-promedio/checkpoint.pt ~/ejecuciones/rival-de-hoy 2 7.56e7 $A
```

**La norma, escrita antes de medir.** Cuenta lo que gana cada rival entre 71.4 y 75.6 millones de
decisiones, con la semilla 2. Si a la red de 25 le gana al menos una cuarta parte menos que a
`autojuego-promedio`, y al menos 4 ciegas menos, los errores se compensan y va la corrida larga. Si
no, va la liga. Lo demás se anota y no decide: esta red es una prueba, no una candidata.

**Promediar más versiones sirve: va la corrida larga.** A la red de 25 su rival le gana 6.0 menos,
un 37 %. En ciegas por cada 100 manos, los dos con la alumna y la semilla 2:

| El rival entrenó solo contra… | Con 37.8 millones | Con 75.6 millones | A la red sola, 10,000 torneos | Por torneo |
|---|---:|---:|---:|---:|
| `autojuego-promedio`, 13 versiones | 9.9 | **16.3** | 10.0 ±1.5 | 15.9 % ±3.2 |
| la red de 25 versiones | 7.4 | **10.3** | 6.2 ±1.4 | 10.3 % ±3.1 |

- **Donde más baja es con muchas fichas:** con más de 50 ciegas, de 28.3 (±1.8) a 17.5 (±1.8); con
  entre 25 y 50, de 12.8 (±1.3) a 9.1 (±1.1); con entre 10 y 25, de 4.3 (±0.8) a 1.7 (±0.7), y con
  menos los dos pierden.
- **Con la mitad de práctica no se habría visto igual de claro:** 9.9 y 7.4 no llegan a las 4 que se
  pedían. Es una sola semilla.
- **A la red del bot de la app, medida igual después, su rival le gana 20.9.** De las cuatro es la
  que más se deja ganar, y la de 25, la que menos.
- **La corrida larga** fue de 663 a 983 millones de decisiones, el 26 de diciembre. Después se
  promediaron las 55 versiones de las tres épocas y entrenó contra esa red un rival nuevo, con la
  misma alumna y la misma semilla.

**La norma de la red nueva, escrita antes de medirla.** Cuenta otra vez lo que gana su rival entre
71.4 y 75.6 millones:

- **7.7 o menos** (otra cuarta parte menos que los 10.3): se siguen otros 320 millones y se repite.
- **Más de 10.3:** promediar más ya no da nada. Va la liga.
- **En medio:** no se entrena más, y va el turn calculado, que a un rival así le quita casi todo.

Para ser la candidata, además: 12 o menos con la semilla 3 (el límite que ya tenía la versión 2), C
no pasa de 14, no pierde más de un 3.2 % por torneo contra cinco bots de la app, como
`autojuego-promedio`, y a las personas inventadas no les gana 1 menos que él.

**La corrida larga no mejoró: va la liga.** A la red de las 55 versiones su rival le gana **16.6**
ciegas por cada 100 manos, lo mismo que a la de hoy (16.3) y bastante más que a la de 25 (10.3). Con
la mitad de práctica parecía tan buena como la de 25: 7.7 y 7.4.

- **Al final su rival seguía subiendo:** 13.8 hacia los 58 millones, 15.8 hacia los 68 y 16.4 hacia
  los 73. El de la red de 25 no pasó de 11 desde los 55 millones.
- **Donde más gana, otra vez, es con muchas fichas:** 26.4 (±2.0) con más de 50 ciegas, y a la de
  25, 17.5 (±1.8).

**La red de 25 pasa a ser la candidata. Escrito antes de medir lo que le falta.** Era una prueba,
pero de las tres es la que menos se deja ganar. Su 10.3 no cuenta como examen, porque por él se la
elige: cuenta un rival nuevo, con la semilla 3. Los límites son los de arriba, sin mover ninguno:

- su rival de la semilla 3, 12 o menos con 75.6 millones;
- C, 14 o menos;
- entre cinco bots de la app, no perder más de un 3.2 % por torneo, en 80,000 torneos;
- a las personas inventadas, no ganarles 1 menos que `autojuego-promedio`.

Si pasa los cuatro, es la red de la versión 2, y con ella se repite lo que dependía de la de hoy: la
alumna, el examen con el cálculo puesto y el protocolo. Si falla uno, no se cambia nada.

**La red de 25 no pasa: C 15.2 (±0.6).** El límite era 14, y la de hoy tiene 13.0 (±0.5). Con las
versiones más antiguas se le gana menos antes de la última ronda y más en ella: las doce solas
tienen 17.2. Eso lo taparía el cálculo, pero el límite estaba escrito así y no se mueve. Lo demás ya
no decidía nada, y se midió después para compararla con la liga:

- **Con su rival de la semilla 3 tampoco pasa,** por muy poco: le gana 12.2, y el límite era 12
  (`rival-promedio-25-3`). Con la 2 eran 10.3.
- **Entre cinco bots de la app tampoco,** por poco: pierde un 3.6 % (±1.0) por torneo, y podía
  perder un 3.2 %.
- **A la gente inventada le gana lo mismo que la de hoy:** 0.5 (±0.6) menos por cada 100 manos y un
  0.5 % (±1.5) menos por torneo. Este límite lo pasa.

**La liga. Escrito antes de lanzarla.** Juega 100 millones de decisiones, y después se promedia.

- **Sale de la red de 25 versiones,** con el azar (0.012) y el ritmo (1.5e-4) de siempre y el
  reparto de mesas de arriba.
- **Cuando quedan dos, la última ronda la juega la alumna,** y la red la copia ahí
  (`--river-policy`). El bot que salga de aquí la calculará: así aprende lo de antes sabiendo lo que
  viene después.
- **Se sientan siete rivales:** `rival-promedio-25`, `rival-promedio-55`, `rival-con-alumna`,
  `rival-dos-alumnas`, `rival-autojuego-promedio`, `rival-bot-2` y `rival-promedio`.
- **Cuatro no se sientan nunca:** `rival-apuesta-minima`, `rival-autojuego-largo`,
  `rival-promedio-v2` y `rival-1`. Dicen si lo aprendido sirve contra quien no estaba. Se anota y no
  decide.
- **Se promedian dos redes:** las 13 últimas versiones de la liga, y esas 13 con las 25 de antes.
  Un rival entrena contra cada una, con la semilla 2, y sigue la que menos pierda.
- **Decide la media de dos semillas,** la 2 y la 3, porque la medida cambia de una a otra. A la red
  de 25 también se le entrena el rival de la semilla 3. Si a la red de la liga le ganan…
  - una cuarta parte menos que a la de 25, o mejor: otros 100 millones, con sus dos rivales
    sentados;
  - menos, pero no tanto: no se entrena más, y se mide con el turn calculado;
  - lo mismo o más: la liga no sirve. Se escribe y ya.
- **Para ser la candidata,** los cuatro límites de arriba, sin mover ninguno.
- **La mitad de las mesas llevan ante,** de 0.1 a 1 ciega por persona (`--ante-share 0.5`; añadido
  el 27-12, también antes de lanzarla). En la mesa del dueño hay ante, y ninguna red ha visto uno.
  El examen no cambia: todo se mide sin ante, y ningún límite se mueve. Es decir, la liga tiene
  menos práctica de lo que se examina, y si no pasa no se sabrá si es por eso: se dice así. Aparte
  se juegan 10,000 torneos con un ante de 0.15 y otros tantos con uno de media ciega, entre la red
  de la liga y la de 25 versiones: uno de cada una contra cinco de la otra. Se anota y no decide.
  **Los dos promedios, igual:** la mitad de las mesas llevan ante, y ahí solo se sientan las 13 de la
  liga (`distill --ante-share 0.5 --ante-versions 13`). Las 25 de antes no han visto ninguno: suben
  menos de lo que deberían, y la red que las imita aprendería eso.

**Lo medido (27 de diciembre): la liga casi no mejora, y no se entrena más así.** Lo que le gana a
cada red el rival que solo practica contra ella, en ciegas por cada 100 manos:

| Red | Semilla 2 | Semilla 3 | Media |
|---|---:|---:|---:|
| La de 25 versiones | 10.3 | 12.2 | 11.3 |
| La liga, sus 13 últimas versiones | 16.9 | | |
| La liga, esas 13 y las 25 de antes | 10.3 | 11.3 | **10.8** |

- **Siguió la de 38,** y le ganan un 4 % menos que a la de 25. Para entrenar otros 100 millones hacía
  falta un 25 %: 8.4 o menos. Media ciega cabe de sobra en lo que cambia la medida de una semilla a
  otra, unas dos.
- **Las 13 solas son tan fáciles de ganar como `autojuego-promedio`** (16.3). Practicar contra siete
  rivales a la vez no las hizo más duras.
- **Contra quien no estaba, sí mejora.** Los cuatro que no se sentaron nunca, contra la red y la
  alumna, en 10,000 torneos: a la de 38 no le gana ninguno.

| Quién | A la de 25 | A la de 38 |
|---|---:|---:|
| `rival-apuesta-minima` | +10.4 (±1.7) | −2.4 (±1.7) |
| `rival-promedio-v2` | +0.7 (±1.5) | −2.1 (±1.6) |
| `rival-1` | −16.6 (±1.8) | −24.3 (±2.0) |
| `rival-autojuego-largo` | −18.7 (±2.6) | −31.1 (±2.7) |

- **No pasa su examen, y no se cambia nada.** Falla dos límites de cuatro:

| Qué | Límite | La de 38 | |
|---|---:|---:|---|
| Su rival de la semilla 3 | 12 o menos | 11.3 | pasa |
| C, lo que ganaría quien jugara perfecta la última ronda | 14 o menos | **8.44 (±0.32)** | pasa; la de hoy, 13.0 |
| Entre cinco bots de la app, por torneo | −3.2 % | −3.8 % (±1.0) | **no pasa,** por poco |
| A las personas inventadas, comparada con la de hoy | −1 | −5.1 (±0.7) | **no pasa** |

- **Es más difícil de ganar que la de hoy, y le gana menos a la gente:** un 8.0 % (±1.6) de una
  entrada menos por torneo. **Lo perdió en la liga,** porque la de 25 versiones, de la que sale, le
  gana a la gente lo mismo que la de hoy. El examen es sin ante y ella practicó con ante en la mitad
  de las mesas: no se sabe si es por eso.
- **Buena parte sale de la última ronda, que en el programa se calcula.** Si la alumna juega la
  última ronda entre dos en lugar de las dos redes, la de la liga gana 1.9 (±0.7) menos que la de
  hoy, y no 5.1; por torneo, un 4.5 % (±1.6) menos. La de 25, 0.3 (±0.6) menos. Se miró para
  entenderlo: sigue por debajo del límite, y no cambia el examen.
- **Con ante juega mejor que la de 25,** que nunca lo vio. Una de cada una contra cinco de la otra,
  10,000 torneos, en % de una entrada por torneo. Se anota y no decide:

| Ante por persona | Una de la liga, contra cinco de la de 25 | Una de la de 25, contra cinco de la liga |
|---|---:|---:|
| 0.15 ciegas | +5.9 % (±3.0) | −1.4 % (±2.9) |
| Media ciega | **+43.1 % (±3.4)** | −14.1 % (±2.7) |

- **Ojo: son las redes solas.** El programa del dueño ya le enseña la mano sin el ante, y eso tapa
  parte de esa ventaja. Contra ese arreglo no se ha medido (`docs/encargo-mas-mesas.md`, «El
  ante»).
- **Con el turn calculado no se mide.** Tocaba con la red que saliera de la liga, y no sale ninguna:
  el cálculo no cambia los dos límites que falla, así que ya no podía decidir nada.

**Por qué no es la que propuso la otra sesión.** Ella medía a la red sola y decidía con 37.8
millones, o con que bajara 3. Se cambió antes de medir nada, por dos cifras nuevas:

- Con 37.8 millones no se distinguían una red a la que se le gana 33.2 y otra a la que se le gana
  18.1. Y 3 de 33 cabe en el ruido.
- Con la red sola se mediría sobre todo la última ronda, que ya se sabe cerrar. Solo si el dueño no
  quiere el cálculo hay que medirla así: entonces el límite es 25, una cuarta parte menos que 33.2.

**Lo que se pierde al imitar.** Sortear en cada mano una de las 13 versiones aguanta algo mejor que
la red que las imita: `rival-autojuego-largo` le gana 11.1 (±3.2) y no 16.3 (±2.2), y contra cinco
bots de la app pierde un 0.3 % (±2.0) por torneo y no un 3.2 % (±1.0). También lo midió la otra
sesión.

**Para cambiar la red del bot de la app,** la que salga de aquí:

- **Reemplaza al bot de la app si mide 8 o menos con 37.8 millones de decisiones**, 10 o menos con
  otra semilla, los rivales guardados ya no le ganan, no pierde más del 2 % contra el bot de la app
  y pasa el protocolo congelado. En las dos medidas nuevas (sección 3) tiene que quedar por debajo
  del bot de la app: 22.2 y 24.9. Y si calcula la última ronda, no puede ganarle a ninguna persona
  inventada más de 0.5 por cada 100 manos menos que su propia red.
- Con esa práctica no basta: con 75.6 millones, la norma de arriba. Al bot de la app, sin calcular,
  su rival le gana 52.2.
- Si no llega, no se cambia el bot de la app. Se anotan los números y ya.

Una red más grande es otra idea sin probar. `selfplay.distill --width 1024` la crea, pero el
entrenador todavía no sabe medirla ni seguirla, y las versiones de 512 no le sirven.

### Reconocer a cada rival y cobrar sus errores (en marcha)

El bot ya recuerda ocho números de cada rival: cuánto entra, cuánto sube, cuánto se retira… Con
ellos se calcula lo probable que es que sea un jugador fuerte. A quien parece gente se le cobran sus
errores de dos maneras: con una apuesta pequeña en el flop y en el turn, y copiándolos más en el
cálculo de la última ronda. El encargo, con los límites escritos antes de medir, es
`docs/encargo-reconocer-rivales.md`. El código está en `selfplay/`: `reads.py`, la lectura y la
apuesta; `strangers.py`, los desconocidos, y `river_solve.py`, cuánto copiar. **El código de la app
ya sabe hacer las dos cosas, y están apagadas:** ningún manifiesto de `models/` las enciende.

**Paso 1, la apuesta pequeña: pasa.** Si nadie ha apostado y la red iba a pasar con una mano floja o
media, apuesta lo mínimo, pero solo si todos los que quedan parecen gente y se retiran a menudo. Una
moneda decide en cada mano si lo hace. Con `autojuego-promedio`, 20,000 torneos por fila y la
semilla 1, en ciegas por cada 100 manos:

| Contra cinco… | Se esperaba | Gana | Límite | Parecen gente |
|---|---:|---:|---:|---:|
| desconocidos, cada uno con sus costumbres | +2.8 ±0.5 | **+2.5 ±0.6** | +1.5 | 67.6 % |
| los mismos, si ante esa apuesta se retiran la mitad y suben el doble | +1.3 ±0.5 | **+1.4 ±0.5** | 0 | 66.9 % |
| los mismos, si la suben siempre, con lo que tengan | −3.6 ±0.3 | **−2.7 ±0.3** | −6 | 67.7 % |
| estos últimos, si el bot no para cuando se la suben | −10.4 | −8.8 ±0.5 | solo se apunta | 67.4 % |
| copias del bot | 0.0 ±0.2 | **−0.1 ±0.2** | −1 | 14.7 % |
| `rival-autojuego-promedio` | −0.3 ±0.4 | **−0.4 ±0.3** | −3 | 22.9 % |
| `rival-autojuego-largo`, como si nadie lo conociera | −0.6 ±0.7 | **−1.0 ±0.5** | −3 | 51.5 % |
| copias que suben un bote a toda apuesta pequeña | −0.8 ±0.3 | **−0.4 ±0.2** | −3 | 17.1 % |
| estilos al azar del simulador | −0.4 ±0.4 | **−0.3 ±0.6** | −1.5 | 33.5 % |
| las nueve personas, mezcladas | +3.9 ±0.6 | **+5.0 ±0.5** | solo se apunta | 80.8 % |

- **La lectura también tenía límites:** tomar por gente al menos al 45 % de los desconocidos, y como
  mucho al 40 % de las copias y de los rivales guardados. Falla con uno: `rival-autojuego-largo`,
  51.5 %. Esa fila se mide quitándolo de la lista de diez jugadores con la que se compara a cada
  rival. Con la lista entera, la que usa el bot, sale 30.6 % (1,536 torneos), y pasa. Quien escribió
  el límite dice que pensaba en la lista entera, y por eso esperaba de 13 a 28 %. **Lo aclaró
  después de ver el resultado:** que lo juzgue quien lo lea.
- **Lo que enseña esa fila:** a un jugador fuerte que no está en la lista y juega suelto, la lectura
  lo toma por gente la mitad de las veces. Por eso la apuesta tiene dos frenos, y por eso en el Paso
  2 se mide también qué pasa si la lectura se equivoca siempre.
- **Los frenos valen la pena.** A quien la sube siempre, el bot le pierde 2.7 en vez de 8.8: tras la
  primera subida deja de hacerla en ese torneo. El otro la quita con dos rivales y el bote pequeño.
- Las filas de la lista, contadas otra vez aquí, se parecen a las del encargo, menos dos: `promedio`
  entra menos de lo que dice la suya (el 25 % de las manos, no el 34 %) y «solo paga», más (el 45 %,
  no el 32 %). No se cambian.

**Paso 2, cuánto copiar en la última ronda: pasa.** El plan nuevo hace caso a la lectura: a quien
parece fuerte lo trata como a alguien que juega perfecto, y a quien parece gente le supone los
errores de cuatro personas, de 3 a 51 de cada 100 veces. El congelado, el de antes, los supone
siempre 17 de cada 100, sea quien sea. Lo que gana cada uno **además de lo que gana la red**, en
ciegas por cada 100 manos, con la apuesta pequeña puesta, la semilla 1 y 400 finales por fila (800
con el tramposo y con los desconocidos):

| Contra cinco… | Lo que gana la red | De más, el nuevo | De más, el congelado | Nuevo menos congelado |
|---|---:|---:|---:|---:|
| «normal» | +57.0 ±4.5 | **+3.8 ±0.8** | +2.8 ±0.7 | +1.1 ±0.4 |
| «se rinde» | +46.3 ±3.8 | **+3.0 ±0.7** | +2.1 ±0.6 | +0.9 ±0.4 |
| «solo paga» | +89.2 ±5.6 | **+5.6 ±1.0** | +4.9 ±1.1 | +0.8 ±0.6 |
| «farolero» | +56.7 ±4.5 | **+2.0 ±0.9** | +2.7 ±0.9 | −0.8 ±0.6 |
| «farolero sin faroles» | +59.1 ±4.4 | **+0.7 ±0.6** | +0.4 ±0.6 | +0.4 ±0.4 |
| «cambia» | +67.8 ±5.4 | **+3.8 ±0.9** | +3.7 ±0.9 | +0.1 ±0.5 |
| «no suelta una pareja» | +109.2 ±7.1 | **+2.1 ±3.6** | +1.0 ±3.3 | +1.2 ±2.2 |
| «líder que aprieta» | +66.7 ±4.5 | **+2.2 ±0.6** | +1.7 ±0.5 | +0.5 ±0.4 |
| «tramposo» | +51.0 ±4.8 | **+4.9 ±0.9** | +0.0 ±0.9 | +4.8 ±0.9 |
| **las nueve, de media** | | **+3.1 ±0.5** | +2.1 ±0.5 | +1.0 ±0.3 |
| 30 desconocidos, cada uno con sus costumbres | +86.5 ±4.4 | **+0.3 ±0.9** | +0.5 ±0.8 | −0.2 ±0.6 |
| copias del bot | +2.0 ±2.6 | **+0.1 ±0.4** | +3.2 ±0.5 | −3.1 ±0.4 |
| `rival-autojuego-promedio` | −4.4 ±4.1 | **+10.7 ±2.1** | +13.1 ±2.4 | −2.4 ±1.6 |

Los límites del nuevo: con las nueve, +3 de media, el margen por encima de 0 y ninguna por debajo de
−0.5; con los desconocidos, −0.5, y con el rival guardado, −1.

- **La media de las nueve pasa por muy poco:** +3.13 (±0.47), con el límite en +3. «Normal» y
  «tramposo» son dos de las cuatro personas que copia; con las otras siete gana +2.8 (±0.6).
- **Con los desconocidos no aporta nada claro:** +0.3 (±0.9). Se esperaba +1.5.
- **Copiar da para más.** Si el bot supiera a quién tiene delante y copiara solo a esa persona,
  ganaría +11.0 (±0.7) más que su red, de media con «normal», «solo paga» y «tramposo». Hacía falta
  +5 para seguir.
- **Lo que le ganaría quien jugara perfecto la última ronda,** contra copias que no calculan: 3.1
  (±0.5) al nuevo, con el límite en 6; 5.4 (±0.7) si la lectura se equivocara siempre y tomara al
  otro por gente, con el límite en 10; 7.5 (±0.8) al congelado, y 14.8 (±1.4) a la red.
- **Ese 7.5 y el 3.7 de su confirmación son dos cuentas del mismo plan.** Aquí el otro jugador sigue
  con su red, y lo que pierde por eso se suma; en la confirmación, él también calcula. Con la cuenta
  de aquí, la confirmación daría 7.4. Los límites de este paso se pusieron para la de aquí.
- **Contra copias, el nuevo solo empata con la red** y el congelado le gana 3.2: suponerle menos
  errores a quien parece fuerte es también ganarle menos si es una copia que no calcula.
- **`rival-autojuego-largo`, el que más le gana a la red,** se midió como si nadie lo conociera. Él
  solo entre cinco bots gana 16.2 (±3.8); si calculan con el plan nuevo, deja de ganar 21.7 (±2.6),
  y con el congelado, 24.0 (±2.9). El límite era 8.
- **Tarda** de 0.5 a 0.6 segundos en el 5 % de finales más lento; el límite era 1.5.
- **La vigilancia del 1 %** aquí se cuenta y no decide: alguna pareja pasa de ahí en el 0.4 al 2.7 %
  de los finales, y con el congelado, en el 0.9 % como mucho. En esos juega la red.

**Cuál se queda después del Paso 2: el nuevo.** La regla se escribió antes de medir: si el congelado
falló su confirmación, el nuevo se juzga solo con sus límites, y los pasa todos. **Si el congelado
la hubiera pasado, se habría quedado él:** para cambiarlo, el nuevo tenía que ganarle por +1 en la
media de las nueve y los desconocidos, y le gana +0.4 (±0.4). Con las nueve le gana +1.0 (±0.3), y
más de la mitad sale de una sola persona, el tramposo, que el congelado no conoce. Lo que da el
nuevo es seguridad: quien jugara perfecto le ganaría menos de la mitad que al congelado.

**Paso 3, el examen: la apuesta pequeña pasa y el cálculo de la última ronda, no.** Una sola vez,
con la semilla 101 y contra gente que no se usó para hacer nada: desconocidos «típicos», cada uno
con sus seis números sorteados, y seis personas (`selfplay/exam.py`) que quien hizo el plan no
conocía. En ciegas por cada 100 manos; el cálculo, con la apuesta pequeña puesta y además de lo que
gana la red:

| Qué se examina | Contra cinco… | Lo que gana la red | Gana de más | Límite | Parecen gente |
|---|---|---:|---:|---:|---:|
| la apuesta pequeña | desconocidos típicos | | **+4.2 ±0.5** | 0 | 72 % |
| la apuesta pequeña | las seis personas, mezcladas | | **+0.9 ±0.3** | 0 | 39 % |
| el cálculo | 30 desconocidos típicos | +59.7 ±3.5 | **+0.8 ±0.5** | −0.5 | 72 % |
| el cálculo | «roca» | +15.4 ±1.9 | **−0.4 ±0.4** | −0.5 | 14 % |
| el cálculo | «regular» | +11.3 ±2.3 | **−0.7 ±0.4** | −0.5 | 9 % |
| el cálculo | «se delata» | +26.0 ±3.2 | **−0.8 ±0.6** | −0.5 | 42 % |
| el cálculo | «persigue proyectos» | +82.5 ±3.8 | **+1.2 ±0.6** | −0.5 | 88 % |
| el cálculo | «asustadizo» | +24.6 ±1.6 | **−1.5 ±0.3** | −0.5 | 59 % |
| el cálculo | «se calienta» | +26.3 ±3.3 | **−0.7 ±0.5** | −0.5 | 27 % |
| **el cálculo** | **las seis, de media** | | **−0.5 ±0.2** | 0 | |

- **Falla las dos normas de las seis personas:** la media es −0.46 (±0.19), por debajo de 0, y
  cuatro bajan de −0.5. Con los desconocidos pasa, pero gana menos de lo esperado (+2.2 ±0.8). **No
  se repite ni se ajusta nada:** estaba escrito antes de medir, y por esa regla se queda fuera.
- **Dónde pierde:** con los que más se retiran. Ante una apuesta después del flop, las cuatro
  personas que copia se retiran del 28 al 49 % de las veces; «persigue proyectos», con quien gana,
  el 42 %, y las otras cinco, del 48 al 59 %, con «asustadizo» en lo más alto. Además, a «roca»,
  «regular» y «se calienta» la lectura las suele tomar por fuertes, y contra ellas juega a lo
  seguro. Es lo que se ve en las cifras, no una prueba.
- **Lo que este examen no mira** es para lo que nació el cálculo: que un jugador fuerte no le gane.
  Eso sigue como en el Paso 2: quien jugara perfecto la última ronda le ganaría 3.1, y a la red,
  14.8.
- **Las dos cosas juntas** ganan a la red sola: +5.1 (±0.8) con los desconocidos típicos, donde se
  esperaba +6.1, y +0.5 (±0.4) con las seis. Casi todo lo pone la apuesta pequeña.
- La apuesta pequeña se hizo 3.9 y 2.0 veces por cada 100 manos. «Persigue proyectos» necesitó tres
  tandas de 600 finales para que su margen bajara de ±0.7; las demás, una.
- «Parecen gente» es el % de las veces en que la lectura toma por gente a un rival al empezar una
  mano. El de cada persona está contado aparte, después del examen, en 1,500 torneos, y cuánto se
  retira, en 512.

**El rival nuevo: la versión 2 no pasa.** Una copia de `autojuego-promedio` entrenó solo contra ella
(semilla 2), con la apuesta pequeña y con la alumna en la última ronda, porque contra el cálculo
tardaría de 19 a 99 horas. En ciegas por cada 100 manos:

| Lo que gana el rival | Con 37.8 millones de decisiones | Límite | Con 75.6 millones | Límite |
|---|---:|---:|---:|---:|
| **S**: al bot con la alumna, mientras aprende (al final) | 9.0 (9.6) | 8 | **18.1** (18.5) | **12** |
| B: a la red sola con la apuesta pequeña, 10,000 torneos | 6.2 ±1.3 | | 12.3 ±1.6 | |
| A la red sola, sin nada más, 10,000 torneos | | | 8.4 ±1.7 | |
| De más, si el bot calcula la última ronda, 800 finales | 1.3 ±0.7 | | 2.3 ±1.3 | |
| **L**: las dos juntas, lo que le gana al bot que calcula | 7.5 ±1.5 | 8 | **14.5 ±2.1** | **12** |

- **La norma** (`docs/encargo-rival-con-alumna.md`): con la primera mitad no se sabía (S entre 8 y
  12 y L hasta 8); con el doble de entrenamiento, más de 12 es no pasar, y se pasan las dos. En S
  cuenta la media de sus últimos 4.2 millones de decisiones, el mismo ancho que siempre.
- **Aprendió a entrar en más manos:** juega el 48 % de las suyas, y con la mitad de entrenamiento,
  el 36 %. Gana con muchas fichas y mucha gente: 31.4 (±2.0) con más de 50 ciegas, 13.5 (±1.4) con
  entre 25 y 50, 3.7 (±0.9) con entre 10 y 25 y nada con menos. Con seis jugadores, 23.1 (±1.6); de
  a dos, 10.3 (±2.6).
- **La apuesta pequeña lo ayuda:** a la red que la hace le gana 3.9 (±2.3) más que a la que no. Y a
  la alumna le saca otras 6: aprendió a aprovechar lo que ella imita mal.
- **A este rival, calcular la última ronda ya no lo frena:** al bot que calcula le gana 2.3 (±1.3)
  más que al que no. Practicó contra la alumna, que imita al cálculo, y aprendió a ganarle a eso. En
  dinero, le gana a la versión 2 un 19.4 % (±3.5) de una entrada por torneo.
- **Lo que el cálculo cierra** es el agujero que había: `rival-autojuego-largo`, el que más le
  ganaba a la red sola, pasa de ganar 16.3 a perder unas 5. A este rival le queda el flop y el turn.
  La otra sesión lo sentó con la red sola, y le puso la red en unas rondas y no en otras: con la
  última ronda de la red gana casi lo mismo, 7.2 (±1.8) de 7.4 (±1.6).
- El rival es `entrenamiento/rival-apuesta-minima/`: `000144.pt`, con 37.8 millones, y `000288.pt`,
  con 75.6.

**A la red sola le va mucho peor.** Su rival, `rival-autojuego-promedio`, siguió hasta la misma
práctica con la misma semilla. En ciegas por cada 100 manos, y en % de una entrada por torneo:

| El rival entrenó solo contra… | Con 37.8 millones | Con 75.6 millones | Ya entrenado, 10,000 torneos | Por torneo | Si el bot calcula, ese rival pierde |
|---|---:|---:|---:|---:|---:|
| la versión 2: la red, el cálculo y la apuesta pequeña | 9.0 | **18.1** | 14.5 ±2.1 | 19.4 % ±3.5 | ya calcula |
| la red sola | 8.3 | **33.2** | 34.5 ±2.3 | 37.3 % ±3.3 | 33.8 ±3.4 |
| el bot de la app | 17.1 | **52.2** | 54.9 ±2.0 | 69.8 % ±3.5 | 57.8 ±6.1 |

- **Ese rival vive de la última ronda, y calcularla lo deja sin nada.** Con el bot calculando pierde
  33.8 (±3.4) de lo que ganaba, casi todo; en dinero, un 33.3 % (±4.0) de una entrada por torneo. Al
  que practicó contra la versión 2 solo le queda el flop y el turn, y de ahí saca sus 14.5.
- **Calcular no hace al bot perfecto en esa ronda.** En los finales que juega contra este rival,
  alguien que no fallara nunca le ganaría 26.5 (±2.7) ciegas por cada 100 manos en vez de 40.4
  (±2.9).
- **Con 37.8 millones no se veía:** las dos parecían iguales. Las cifras de esta guía con esa
  práctica dicen lo deprisa que empieza a aprender un rival, no cuánto se le puede ganar a una red.
  Desde ahora se decide con 75.6. Y al de la red sola le quedaba por aprender: 31.0, 33.6 y 35.1 en
  sus tres últimas cuentas; al de la versión 2, casi nada: 18.3, 17.4 y 18.5.
- **El de la red sola entra en el 54 % de las manos.** Con más de 50 ciegas gana 59.0 (±2.4); con
  entre 25 y 50, 16.7 (±1.7); con entre 10 y 25, 3.9 (±1.2), y con menos, nada. Con seis jugadores,
  50.9 (±2.5); de a dos, 8.0 (±3.1).
- **Qué se hace con la versión 2.** Por su norma no pasa: el límite era 12. Pero ese límite suponía
  que a la red sola se le ganaba 8.3. Las dos lo fallan, y la versión 2 por mucho menos, así que
  decide el dueño, con la cifra del bot de la app al lado. El examen también cuenta: calculando gana
  0.5 (±0.2) menos a las seis personas.
- **Las dos redes, en los mismos torneos.** Es lo que le faltaba al dueño para decidir, y eligió la
  versión 2 para su computadora; la app sigue igual. Lo que gana cada red sola contra cinco, sin
  calcular nada, en el simulador de la otra sesión:

  | Contra cinco… | Torneos | La red de la app | La de la versión 2 | De más, la versión 2 |
  |---|---:|---:|---:|---:|
  | de las nueve personas, como son | 19,010 | 57.7; 83.6 % | 58.4; 91.3 % | +0.8 ±1.6; **+7.7 % ±3.0** |
  | de las nueve, con la última ronda de la gente real | 23,079 | 60.8; 83.4 % | 61.1; 92.5 % | +0.3 ±1.6; **+9.0 % ±2.8** |
  | con los números de las cuatro clases del informe | 19,744 | 40.1; 81.6 % | 42.6; 90.0 % | **+2.5 ±1.3; +8.5 % ±3.3** |

  Primero en ciegas por cada 100 manos y luego en % de una entrada por torneo. Las cuatro clases
  juegan con reglas sencillas, ajustadas hasta que salen sus ocho números de verdad; con qué manos
  lo hacen no lo dice nadie. Esa misma gente en otras mesas, donde entra en más manos cuantos menos
  hay (eso es un supuesto):

  | Mesa | Veces | La red de la app | La de la versión 2 | De más, la versión 2 |
  |---|---:|---:|---:|---:|
  | Torneo que empieza con 6 | 48,067 | 72.6 % | 78.6 % | **+6.0 % ±2.0** |
  | Con 5 | 25,632 | 61.5 % | 65.7 % | **+4.2 % ±2.2** |
  | Con 4 | 27,859 | 49.7 % | 50.9 % | +1.2 % ±1.6 |
  | Con 3 | 33,121 | 29.7 % | 31.4 % | **+1.7 % ±1.0** |
  | Con 2 | 47,677 | 7.9 % | 8.8 % | **+0.9 % ±0.3** |
  | Con 4, 5,000 fichas, 20 manos por nivel y todo para el primero | 31,172 | 323.6; 120.9 % | 264.6; 112.8 % | **−59.0 ±6.9; −8.0 % ±2.7** |
  | Sin torneo, 4 con 100 ciegas | 16,884 | 218.0 | 197.8 | **−20.2 ±3.8** |
  | Sin torneo, 6 con 100 ciegas | 20,488 | 68.2 | 72.1 | **+3.9 ±2.1** |

  Con muchas fichas y poca gente, la de la app le gana más a quien juega mal.
- **Con muchas fichas y pocos jugadores, un rival fuerte les gana muchísimo a las dos.** Los torneos
  de entrenamiento empiezan con 75 ciegas, y con cuatro o menos ninguna ha visto más. Sin torneo, con
  cuatro y 250 ciegas, a la de la app le sacan 784 (±51) y a la de la versión 2, 292 (±31).
  `docs/encargo-mas-mesas.md` dice cuánto en cada mesa, por qué y qué hay que entrenar.
- **El programa del dueño lleva un remiendo para eso** (`escritorio/nucleo/hondo.mjs`): con más de 75
  ciegas en juego le enseña a la red la mano como si hubiera 60, no va con todo por más de tres botes
  y no calcula la última carta. De esos 292 no queda nada: el rival pierde 125 (±22). Con cuatro y 100
  ciegas, el rival del bot de la app se queda en 0 (±10), de 209; al bot de la app le gana 306. Solo
  gana en una de las mesas medidas, un torneo de cuatro con 5,000 fichas y un premio: 32 (±14). La app
  no lo necesita: sus torneos empiezan con 75.
- **Quien practica contra el remiendo sí le gana** (`rival-remiendo-2`, 27 de diciembre). Con 100
  ciegas y sin torneo: 233 con cuatro jugadores, 235 con tres, 121 con dos y 28 con seis. Los
  límites eran 56, 50, 37 y 62: solo cabe con seis. `docs/encargo-mas-mesas.md`, «Si no vale».
- **La mesa llena** (27 de diciembre): sin torneo y con tres, cuatro o cinco jugadores,
  enseñarle a la red la mesa como si fuera de seis y los primeros se hubieran retirado. Ese rival
  deja de ganar casi todo: 9 con cuatro y −26 con tres. Pero otro que practicó contra ella
  (`rival-llena-2`) le gana 108 (±4) con cuatro y 158 (±5) con tres; los límites eran 116 y 117.
  **Vale con cuatro jugadores y no con tres,** y solo si el dueño dice que en la mesa hay gente muy
  buena, porque a la gente normal le gana menos. No está puesta (`docs/encargo-mas-mesas.md`).
- **Cuando quedan dos, la red prefiere que le digan dos premios,** como los vio al aprender. El
  programa le dice uno si no hay torneo o si solo cobra el primero. Sin torneo, con dos premios le
  gana algo más a la gente y los rivales le sacan mucho menos (`docs/encargo-mas-mesas.md`).
- **Una red aparte para jugar sin torneo se entrenó y no vale** (`promedio-sin-torneo`, 27 de
  diciembre). Con 300 millones de decisiones contra sí misma en mesas de 2 a 6 jugadores y hasta 300
  ciegas, a las redes de antes les gana o les empata. Pero con 100 ciegas, los dos rivales que
  practicaron contra ella le ganan 119 y 118 con cuatro jugadores (el límite era 56), 218 y 158 con
  tres (50) y 446 y 467 con dos (37). Con seis le ganan 50 y 52, y cabría (62), pero otro que
  practicó solo en mesas de seis le gana 150. Entra en casi todas las manos y suelta la última ronda
  en cuanto le apuestan fuerte. No se usa en ninguna mesa. `docs/encargo-mas-mesas.md`, pasos 2 y 3.
- **Un rival aprende mucho más de una mesa si solo practica en ella.** Con las mismas 75.6 millones
  de decisiones, los dos que repartieron su práctica entre mesas de 2, 3, 4 y 6 ganaban 50 y 52 con
  seis jugadores, y el que solo jugó en las de seis, 150. Un examen en varias mesas a la vez se
  queda corto en cada una.
- **Con ante, el programa del dueño juega como si no lo hubiera** (`escritorio/nucleo/ante.mjs`), porque
  la red nunca ha visto uno y al verlo se retira de más. Así gana 2.7 (±1.0) ciegas más por cada 100
  manos, y puede calcular la última carta, que da otras 4.0 (±2.6). Los detalles, en
  `docs/encargo-mas-mesas.md`.
- **La red de la app, como está, y la versión 2 con el remiendo,** en las mismas partidas y con gente
  que paga menos cuanto más grande es la apuesta, sin calcular nada:

  | Mesa | La red de la app | La versión 2 con el remiendo | De más, la versión 2 |
  |---|---:|---:|---:|
  | Sin torneo, 6 con 250 ciegas | 177.4 | 104.6 | **−72.8 ±27.5** |
  | Sin torneo, 4 con 100 ciegas | 123.7 | 97.7 | **−26.0 ±18.3** |
  | Sin torneo, 4 con 250 ciegas | 239.1 | 157.7 | **−81.4 ±27.7** |
  | Sin torneo, 3 con 250 ciegas | 118.2 | 106.1 | −12.2 ±41.6 |
  | Sin torneo, 2 con 250 ciegas | 35.5 | 68.1 | **+32.6 ±25.5** |
  | Torneo de 4 con 5,000 fichas, lento y a un premio, % de una entrada | 71.4 % | 94.1 % | **+22.7 % ±18.4** |

  A quien juega flojo y con muchas fichas, la de la app le gana más. Con cuatro y 250 ciegas no se
  retira nunca de salida, entra en el 78 % de las manos y en la última carta va con todo el 16 % de
  las veces en que eso es más de tres botes: lo mismo que la hunde contra un rival fuerte.
- **El bot de la app es, con mucho, el que más pierde.** Las cifras de antes, 19.2 y un 34.0 % de una
  entrada por torneo, eran con la mitad de práctica. Con 75.6 millones su rival entra en el 59 % de
  las manos y gana 86.5 (±2.2) con más de 50 ciegas, 31.3 (±1.6) con entre 25 y 50, 13.2 (±1.2) con
  entre 10 y 25 y nada con menos. Con seis jugadores, 84.9 (±2.4); de a dos, 39.8 (±3.0). Y ya no
  sube: 52.3, 51.5 y 52.8 en sus tres últimas cuentas. Es `entrenamiento/rival-bot-2/`.
- **Al bot de la app calcular la última ronda le quita ese rival de encima.** Es la misma red, con el
  plan nuevo y sin la apuesta pequeña. El suyo pierde 57.8 (±6.1) de los 54.9 que ganaba, todo; en
  dinero, 59.1 (±6.8) de 69.8. El de la red sola, que también le ganaba 23.5 (±2.4), un 24.5 %
  (±3.3) por torneo, pierde 36.9 (±6.2). A los dos les pasa lo mismo: viven de la última ronda.
  **Pero ninguno practicó contra el cálculo.**
- **Un rival que sí practicó contra él les gana a los dos bots, y más al de la app.** Entrenaron
  solo contra su bot, con la alumna en la última ronda, la semilla 2 y 75.6 millones de decisiones.
  El límite era 12. En ciegas por cada 100 manos y en % de una entrada por torneo:

  | El bot, calculando la última ronda | Mientras el rival aprende | Ya entrenado | Si el bot no calcula |
  |---|---:|---:|---:|
  | el de la app | **20.9** | **21.6 ±1.8**; 35.4 % ±3.7 | 17.4 ±1.4; 30.4 % ±3.2 |
  | la versión 2, la del programa del dueño | **16.3** | **10.6 ±1.7**; 16.1 % ±3.4 | 10.0 ±1.5; 15.9 % ±3.2 |

  El de la app no pasa ninguna de las dos cuentas. La versión 2 falla la primera; con el cálculo de
  verdad se queda por debajo de 12, porque la alumna lo imita, pero se deja ganar algo más. Sin
  calcular, y con rivales que practicaron contra eso, pierden 52.2 y 33.2. El rival del bot de la
  app aún aprendía: 17.2, 19.3, 20.0 y 21.0 en sus cuatro últimos tramos. Con más de 50 ciegas gana
  37.9 (±1.7); con menos de 10, nada. Es `entrenamiento/rival-app-con-alumna/`.
- **Contra esos rivales, calcular no ayuda a ninguno.** Al bot de la app le ganan 4.2 (±1.2) más si
  calcula, y a la versión 2, 0.6 (±0.9) más: practicaron contra eso. El cálculo cierra el agujero
  que tiene la red sola, y no más.
- **Sin la apuesta pequeña, el rival gana casi lo mismo.** Otro igual que el de la versión 2, pero
  contra la red y el cálculo sin ella, gana 16.3 (con ella, 18.1). Se quitaba con 14.1 o menos, así
  que por esta norma se quedaría. La quitaron las manos reales (abajo).

**Con la gente, al bot de la app también le va mejor si calcula la última ronda.** Es la misma red,
con el plan nuevo y sin la apuesta pequeña: lo que se le pregunta al dueño si quiere en su programa.
Semilla 1 y 400 finales por fila, 800 con el tramposo y con los típicos. «De más» es lo que gana
además de lo que ya gana la red sola:

| Contra cinco… | La red sola, en ciegas por cada 100 manos | De más, si calcula | De más, en % de una entrada por torneo |
|---|---:|---:|---:|
| «normal» | +51.8 ±4.9 | **+5.2 ±0.9** | +7.3 ±1.5 |
| «se rinde» | +42.0 ±4.0 | **+3.4 ±0.7** | +5.5 ±1.4 |
| «solo paga» | +77.2 ±5.5 | **+6.3 ±0.9** | +7.8 ±1.4 |
| «farolero» | +54.7 ±4.8 | **+3.7 ±1.2** | +6.2 ±2.4 |
| «farolero sin faroles» | +53.2 ±4.7 | **+1.5 ±1.1** | +2.3 ±1.6 |
| «cambia» | +70.2 ±5.9 | **+5.3 ±1.4** | +4.4 ±1.1 |
| «no suelta una pareja» | +106.1 ±7.2 | **+8.2 ±4.0** | +7.8 ±3.3 |
| «líder que aprieta» | +63.1 ±5.1 | **+2.2 ±0.7** | +2.8 ±0.7 |
| «tramposo» | +47.2 ±4.3 | **+4.3 ±1.0** | +7.3 ±1.9 |
| **las nueve, de media** | | **+4.5 ±0.6** | **+5.7 ±0.6** |
| 30 desconocidos típicos | +78.8 ±4.6 | **+2.8 ±0.7** | +2.8 ±0.8 |
| copias del bot | +0.2 ±2.6 | **+0.7 ±0.8** | +1.6 ±1.2 |

- **No pierde con nadie.** Con la que menos gana es «farolero sin faroles».
- **A esta red el cálculo le da más que a `autojuego-promedio`,** que gana +3.1 (±0.5) con las nueve
  y +0.8 (±0.5) con los típicos: su red ya juega mejor esa ronda. Se midió con la apuesta pequeña.
- **Lo que le ganaría ahí quien jugara perfecto,** en una mesa de copias: 27.1 (±2.5) a la red sola
  y 5.9 (±1.1) si calcula. A `autojuego-promedio`, 14.8 (±1.4) y 3.1 (±0.5).
- **Lo que falta saber:** cuánto le ganaría un rival que entrenara contra él ya calculando. Va en la
  cola.

**Cómo se repite,** el Paso 1 y el Paso 2. El examen, con `--seed 101` y `--strangers tipico` o
`--exam` en la primera orden, y `--strangers tipico` o `--person asustadizo` en la segunda:

```bash
X=entrenamiento/autojuego-promedio/checkpoint.pt
python training/tools/coin_tricks.py $X --small-bet --strangers flexible --json flexibles.json
python -m pokerlab_training.selfplay.river_solve $X --small-bet \
  --plan "nuevo: known=0.6 copied=0/60 roughly=1 strong=read near=0.02 exit=0 least=0 plays=3-5-7-9 iterations=400 mixture=95/0/5 among=normal+loca+casi_no_se_retira+tramposo" \
  --known-person normal --known-person loca --known-person "casi no se retira" \
  --known-person tramposo --tournaments 1536 --rivers 0 --rival-rivers 400 \
  --person "solo paga" --json nuevo.json
```

### ¿La gente inventada se parece a la de verdad? (respondido)

Hasta aquí el bot se ha medido con personas que nos inventamos. El 26 de diciembre se compararon con
21.6 millones de manos reales: mesas de dinero, por internet, julio de 2009. Deciden 4.4 millones,
las de las mesas más baratas. Los límites se escribieron sin haber visto ninguna mano
(`docs/encargo-manos-reales.md`). El informe entero es `docs/manos-reales/informe.txt`, con todas
las cifras en `cifras.json`, al lado. Los datos no están en el repositorio: «A Dataset of Poker Hand
Histories», zenodo 13997158, CC BY 4.0.

**Las cifras de abajo son con las personas de hoy.** La primera vez se compararon las de antes de la
PR 19, que sin nada se retiraban siempre el 70 % de las veces. Las de hoy se retiran más cuanto más
tarde es y cuanto más grande es la apuesta. Las cuatro respuestas son las mismas; lo que cambia es
que la segunda ya no sale por poco (antes fallaba en 16.8) y se parece más a la gente.

| Pregunta | Respuesta | Sale | Límite |
|---|---|---:|---:|
| 1. ¿Vale la apuesta pequeña? | **No: se quita** (por poco) | +0.6 ±0.8 ciegas por cada 100 manos | +1.0 |
| 2. ¿Copia la última ronda a quien debe? | **Sí: se queda como está** | el peor de cinco números falla en 10.2 ±0.6 puntos | 17 |
| 3. ¿Basta con las nueve personas para medir al bot? | **No: hace falta gente sacada de los datos** | ante una apuesta, a 13.3 ±0.1 puntos de la gente | 12 |
| 4. ¿Reconoce el bot a la gente? | **Sí: se queda como está** | al 60.4 % ±0.4 con 25 manos | 45 % |

- **La apuesta pequeña vale solo en el flop, con un rival y el bote de menos de tres ciegas** (hasta
  diez ciegas, ni gana ni pierde). En las otras seis casillas pierde, porque la gente la sube más que
  las nueve y se retira menos: con el bote de 10 ciegas o más en el flop, la sube 41 de cada 100
  veces, y ellas 6. Con eso no llega al límite, y por la regla sale del plan entera.
- **En la última ronda la gente se retira como las cuatro personas que se copian, o casi:** ante una
  apuesta chica, 28 de cada 100 veces y ellas 34; ante una media, 51 y 41; ante una grande, 67 y 75.
  Donde más se separan es en los faroles: cuando la gente apuesta en grande farolea 22 de cada 100
  veces, y ellas 40.
- **Las nueve se retiran poco cuando hay varios en el bote.** En el flop, ante una apuesta media,
  la gente lo hace 63 de cada 100 veces y ellas 44. Y ante una subida después del flop ellas nunca
  vuelven a subir; la gente, de 5 a 14 de cada 100 veces. En 30 de las 36 casillas la gente hace algo
  que no hace ninguna de las nueve.
- **Los jugadores se parecen sobre todo a «se rinde»,** tres de cada diez; a «normal» y a «solo
  paga», dos de cada diez a cada una.
- **La lectura acierta con quien gana.** Los que toma por fuertes con sus primeras 75 manos ganan
  después 8.4 (±0.7) ciegas por cada 100 manos; los que toma por gente, 2.1 (±1.6), sin contar la
  comisión.
- **Lo que no dice:** cómo juegan los amigos del dueño, ni cómo se juega un torneo. Es gente que
  jugaba con dinero, por internet, en 2009.

**La última ronda ya copia a la gente real,** a toda junta en una tabla, si la red es
`autojuego-promedio`: contra quien juegue esa ronda como ella gana 5.3 (±0.7) más, y contra las
nueve, lo mismo. Con la red de la app no pasó, porque el rival que entrenó contra ella le gana más
así (`docs/ultima-ronda-calculada.md`, «Copiar también a la gente real»).

**Reconocerla mejor no pasó su examen, y sigue la lectura de siempre** (27 de diciembre). Con
personas de verdad el bot se equivoca mucho: de cada 100 que ha visto 50 manos, toma por fuertes a
43, y esos no juegan mejor el final. Con otra lista, que tiene cuatro clases de gente real, toma por
fuertes a 3, y les gana de 2 a 6 ciegas más por cada 100 manos. Pero quien no fallara nunca en el
final le ganaría 3.2 más, y el límite era 2. Las otras cinco condiciones las pasa. Está en el
código, apagada (`list=real.v1`), y `docs/encargo-lectura-con-gente-real.md` tiene todas las cifras.

**La gente medida no pasa, y no se usa.** De estas manos salen seis clases de persona, y se separan
de la gente 1.2 (±0.3) puntos después del flop, la sexta parte que las nueve. Pero tenían que pasar
quince límites en cada prueba, y fallan dos o tres: ante la apuesta mínima en el flop se retiran más
que la gente (de 6 a 14 puntos; como mucho 5), y en la última ronda farolean de más cuando apuestan
en grande (hasta 13; como mucho 6). Por su regla no se ajusta nada para repetir. Con ellas se iba a
decidir cuánto copiar y si creer menos lo fuerte que parece alguien; se queda como está. El
programa, los límites y todas las cifras, en `docs/encargo-gente-medida.md`.

La primera lectura falló en dos comprobaciones, y ninguna era una mano mal leída: están en
`training/real_hands/formato.md`, sección 9. **Cómo se repite** (7 minutos aquí; el zip se queda
fuera del repositorio, y de lo que sale solo se publican esos dos archivos):

```bash
node training/real_hands/compare.mjs --zip poker-hand-histories.zip --out outputs/real-hands
```

Con `--people 73901f3` contestan las personas de antes.

### La memoria del bot, y una red que solo aprende de la gente (en marcha)

**Recordar a cada amigo de una noche a otra no vale la pena:** el bot perdería ciegas, y en dinero
ganaría casi nada. Lleva unas cuentas de cada persona (cuánto entra, sube y se retira) y las borra
al acabar la noche. `old_friends.py` lo sienta con cinco copias de cada una de las nueve personas y
con tres memorias: la de hoy, ninguna, y una que ya los conocía de otras noches. Son 20,000 torneos
por persona, los mismos para las tres, con la apuesta pequeña. La primera columna es lo que gana, en
ciegas por cada 100 manos; las demás, cuánto más o menos:

| Contra cinco copias de | Gana con la memoria de hoy | Sin recordar nada | Como si los conociera de otras noches | Sin recordar nada, en % por torneo | De otras noches, en % por torneo |
|---|---:|---:|---:|---:|---:|
| normal | +56.6 ±1.2 | +8.4 ±1.0 | −1.3 ±1.1 | +9.7 ±2.7 | +2.1 ±2.7 |
| se rinde | +46.3 ±1.0 | +7.0 ±0.9 | −3.1 ±0.9 | +10.4 ±2.7 | +1.6 ±2.7 |
| solo paga | +83.6 ±1.5 | +7.7 ±1.3 | −4.3 ±1.4 | +0.7 ±2.7 | +1.1 ±2.9 |
| farolero | +56.7 ±1.3 | +8.5 ±1.1 | −2.3 ±1.2 | +8.8 ±2.6 | +1.4 ±2.7 |
| farolero sin faroles | +57.7 ±1.2 | +7.2 ±1.0 | −2.3 ±1.1 | +9.4 ±2.6 | +2.6 ±2.7 |
| cambia | +70.6 ±1.5 | +5.1 ±1.3 | −5.9 ±1.5 | +4.7 ±2.3 | −4.1 ±2.4 |
| no suelta una pareja | +98.6 ±2.1 | +4.5 ±1.5 | −6.5 ±1.7 | +7.7 ±2.4 | +2.2 ±2.5 |
| líder que aprieta | +62.9 ±1.2 | +6.5 ±1.1 | −0.0 ±1.2 | +6.1 ±2.5 | +3.1 ±2.6 |
| tramposo | +47.6 ±1.2 | −0.6 ±0.9 | −0.7 ±1.0 | −6.9 ±2.6 | +1.3 ±2.6 |
| **De media** | **+64.5 ±0.5** | **+6.0 ±0.4** | **−2.9 ±0.4** | **+5.6 ±0.9** | **+1.2 ±0.9** |

- **La norma,** escrita antes de medir: se construye si gana 1 ciega más con su margen por encima de
  0. Pierde 2.9 (±0.4) de media y no gana con ninguna: no se construye. En dinero, que la norma no
  miraba, ganaría un 1.2 % (±0.9) de una entrada por torneo, de media.
- **Sin recordar nada le va mejor** con ocho de las nueve: 6.0 (±0.4) de media, y un 5.6 % (±0.9) de
  una entrada por torneo. Lo que ve de cada persona lo aprendió a usar contra otras redes, y con la
  gente suelta lo engaña.
- **Pero quitarle la memoria no es la solución,** porque ayuda contra quien juega bien. Sin ella,
  `rival-autojuego-largo` gana 8.4 (±6.4) más por cada 100 manos y `rival-autojuego-promedio`, 5.4
  (±4.1) más. Lo midió la otra sesión en la computadora del dueño, con su propio simulador.

**Olvidar solo a quien seguro es gente tampoco ayuda, y no se hace** (`same_people.py
--forget-people`). Era la idea que salía de ahí: a quien la lectura da por gente casi seguro (0.15 o
menos), tratarlo como a alguien nuevo, y de los demás seguir recordando todo. Son 20,000 torneos por
grupo, los mismos con y sin la idea; cuánto más gana con ella:

| Contra | En ciegas por cada 100 manos | En % por torneo |
|---|---:|---:|
| las nueve personas, de donde salió la idea | +2.0 ±0.9 | +1.0 ±2.3 |
| las seis del examen | −0.2 ±0.4 | −0.1 ±2.2 |
| desconocidos típicos | +0.4 ±1.0 | +0.8 ±2.2 |
| desconocidos flexibles | +0.0 ±0.9 | +0.0 ±2.2 |
| **De media, los tres últimos** | **+0.05 ±0.47** | **+0.3 ±1.3** |

La norma, escrita antes de medir, pedía 1 ciega más de media con los tres grupos que no dieron la
idea. Con las nueve gana 2, pero no se repite con otra gente. Contra rivales fuertes ya no se midió:
ahí solo podía quitar.

**Una red entrenada solo contra gente** (`train --strangers flexible`). Parte de la red de siempre y
juega 37.8 millones de decisiones contra desconocidos, sin otras redes en la mesa. Se compara con la
de siempre en los mismos torneos, 20,000 por grupo. Las normas, escritas antes de medir:

- **Sigue solo si** gana al menos 5 ciegas más por cada 100 manos de media con los tres grupos que
  no vio (las nueve, las seis y los típicos), con su margen por encima de 0, y ninguno pierde, ni en
  ciegas ni en % por torneo.
- **Aunque pase, no juega sola.** El paso siguiente sería usarla solo cuando todos los que quedan
  parecen gente con pruebas, y medirlo también contra `rival-autojuego-largo` sin su fila y contra
  un rival nuevo que lo sepa. Si no pasa, se anota y ya.
- Lo que se le puede ganar a ella (la última ronda y cada rival guardado) se mide solo para saber el
  peligro.

**Hecho el 27 de diciembre: pasa, y por mucho.** Parte de `autojuego-promedio` (la liga no dejó otra
red) y es `entrenamiento/solo-gente/`. En los mismos torneos y sin calcular nada:

| Contra cinco de | La de hoy, ciegas por cada 100 manos | La nueva, de más | La de hoy, por torneo | La nueva, de más |
|---|---:|---:|---:|---:|
| las nueve | +59.4 (±1.4); 167 la nueva | **+108.1 (±2.8)** | +90.0 (±2.4) % | **+48.5 (±3.3) %** |
| las seis del examen | +22.5 (±0.7); 65 la nueva | **+42.6 (±1.8)** | +54.7 (±2.3) % | **+24.9 (±3.4) %** |
| desconocidos típicos | +64.2 (±1.5); 169 la nueva | **+104.6 (±3.0)** | +87.8 (±2.3) % | **+41.8 (±3.3) %** |
| desconocidos flexibles, con los que practicó | +66.9 (±1.4); 170 la nueva | **+103.6 (±2.8)** | +90.7 (±2.3) % | **+48.6 (±3.3) %** |

- **De media con los tres grupos que no vio, +85.1 (±1.5) ciegas** y un +38.4 % (±1.9) de una
  entrada por torneo. Se pedían +5, y ninguno pierde.
- **Es gente inventada,** y la de los cuatro grupos se parece entre sí: juega con reglas sencillas.
- **También le gana a la gente medida en manos de verdad,** que no es de esa familia: 64.0 (±3.1)
  ciegas más, y un 26.6 % (±4.8) más por torneo; a la de los otros jugadores, 63.5 (±2.9) y un
  25.8 % (±4.8). La de hoy les gana 39.7 y 36.6. Son 10,000 torneos con cada una. Se anota y no es
  un examen, porque esa gente falla en dos cosas (`docs/encargo-gente-medida.md`, sección 13).
  Corregidas las dos, a la primera le gana 62.9 (±3.2) más: la ventaja no sale de ahí.
- **Contra alguien fuerte pierde mucho.** Una sola copia de la red de hoy entre cinco suyas le gana
  118.5 (±3.5) por cada 100 manos y un 96 % (±3) de una entrada por torneo; `rival-autojuego-largo`,
  151.5 (±4.5). De los nueve que se probaron, 10,000 torneos cada uno, solo `rival-bot-2` no le gana
  ciegas, −4.4 (±5.0). **Por eso no puede jugar sola.**

**¿Y si la gente se da cuenta?** Esa red apuesta casi siempre: si nadie ha apostado en la última
ronda, 97 de cada 100 veces, y la de hoy, 41. La gente inventada no recuerda a quién tiene delante,
así que no puede notarlo. Se miró en las manos de verdad, con `training/real_hands/notice.mjs`:
cuando alguien apuesta mucho, ¿los demás se retiran menos ante él? Se compara a quienes acaban de
conocerlo, que no pueden saberlo, con quienes ya jugaron con él. En puntos sobre lo que se retira
cada uno, a la primera apuesta después del flop:

| Cada cuánto apuesta el otro | Menos de 5 manos juntos | De 40 a 100 manos juntos |
|---|---:|---:|
| menos del 20 % | +3.7 (±0.8) | +2.1 (±0.6) |
| 20 a 30 % | +3.6 (±0.7) | +1.0 (±0.2) |
| 30 a 40 % | +2.6 (±0.4) | −0.1 (±0.5) |
| 40 a 50 % | +2.7 (±0.8) | −1.2 (±0.8) |
| 50 a 60 % | +3.7 (±2.6) | −1.0 (±1.9) |
| 60 % o más | +8.7 (±5.8) | −0.4 (±5.5) |

- **Se dan cuenta, pero muy poco.** Ante quien apuesta la mitad de las veces se retiran unos 3
  puntos menos que ante quien casi no apuesta. Antes del flop pasa lo mismo ante quien sube mucho.
  Visto de otra manera: por cada unidad que sube el logaritmo de cuánto apuesta el otro (de un 35 %
  a un 60 %, por ejemplo), el de cuánto se retiran baja 0.064 (±0.027), y antes del flop 0.068
  (±0.016).
- **De quien apuesta casi siempre no se sabe:** hay muy pocos así, y el margen es de 5 puntos.
- **Son desconocidos que coinciden una noche.** Unos amigos juegan muchas noches con el mismo bot y
  hablan de él: lo prudente es contar con que lo noten más.

Por eso hay otros desconocidos, los `atento` de `strangers.py`. Son los flexibles, pero recuerdan
quién apuesta siempre: se retiran menos ante él y le suben más. Cada uno lo nota de 0 a 1 en esa
misma cuenta, un tercio de media, cinco veces más que la gente de verdad. **La ventaja sigue ahí:**
en 10,000 torneos contra ellos, la red que solo practicó con gente gana 108.7 (±4.6) ciegas y un
33.5 % (±4.5) más por torneo que la de hoy, que les gana 64.7 (±2.0) y un 93.1 % (±3.2).

**El paso siguiente: que juegue solo con quien parece gente. Escrito antes de medirlo.** Juega la
red de hoy, salvo cuando todos los que quedan en la mano son gente casi seguro por la lectura de
siempre (`reads.surely_people`: 15 % o menos de que sea un jugador fuerte). Entonces decide la
nueva. A quien casi no se ha visto todavía no se le aplica. Todo con las redes solas, como arriba:

1. **La gente:** la misma norma de antes. Al menos +5 de media con los tres grupos que no vio, con
   su margen por encima de 0, y ninguno pierde, ni en ciegas ni en % por torneo.
2. **Entre cinco copias de la red de hoy,** no pierde más de 1 ciega por cada 100 manos, en 40,000
   torneos.
3. **Los rivales guardados,** cada uno solo entre cinco copias del bot: ninguno gana más de 3 ciegas
   por encima de lo que le gana a la red de hoy en los mismos torneos. `rival-autojuego-largo` se
   mide sin su fila en la lista, como alguien fuerte a quien nadie conoce.
4. **Un rival nuevo que lo sepa,** 75.6 millones de decisiones solo contra esto, semilla 2, con la
   alumna en la última ronda: como mucho 20.9, lo que le gana el suyo al bot de la app calculando
   la última ronda. Al programa del dueño, el suyo le gana 16.3.

- **Si pasa las cuatro,** se lleva al código del bot, apagada, y decide el dueño.
- **Si falla la 1,** se acaba aquí.
- **Si pasa la 1 y falla otra,** no se enciende sola con nadie. Solo podría usarse si el dueño dice
  que en su mesa nadie es un jugador muy bueno, sabiendo cuánto le ganaría uno. Eso también lo
  decide él.

**Medido el 27 de diciembre: no se enciende.** Pasa la 1, y fallan las otras tres:

1. **La gente: pasa.** Gana 28.0 (±0.7) ciegas y un 24.8 % (±1.5) más por torneo, de media con los
   tres grupos que no vio: +42.1 (±1.4) con las nueve, +6.0 (±0.6) con las seis y +36.0 (±1.4) con
   los típicos. Es una tercera parte de lo que gana la nueva sola, porque juega menos: decide el 54 %
   de las veces contra las nueve, el 46 % contra los típicos y solo el 16 % contra las seis. Al
   principio no conoce a nadie, y a las seis casi nunca las da por gente segura.
2. **Entre copias de la red de hoy: no pasa.** Pierde 1.17 (±0.53) ciegas en 40,012 torneos, y el
   límite era 1. A veces las toma por gente.
3. **`rival-autojuego-largo`, sin su fila: no pasa.** A la red de hoy le gana 15.6 (±1.6), y a esta,
   4.8 (±1.5) más; el límite era 3. Los otros rivales ya no cambian la respuesta y no se midieron.

4. **Un rival nuevo que lo sepa: no pasa, ni de lejos.** Gana **120.6**, y el límite era 20.9. Con
   la mitad de la práctica ganaba 11.1: tarda en dar con el truco, y entonces gana diez veces más.
   Se hace pasar por gente. Con él en la mesa, la red de gente decide el 40 % de las veces después
   del flop; con otra copia de la red de hoy en su lugar, el 11 %. Entre dos jugadores gana 300.

**Así que este cambio no se usa.** Contra gente gana mucho, pero quien descubra que el bot juega
peor contra los malos solo tiene que parecerlo.

**Otra manera: una sola red que practica con los dos. Escrito el 27 de diciembre, antes de
lanzarla.** En lugar de elegir la red según la lectura, una sola que en el autojuego se encuentra
también con gente. La red ve lo que ha hecho cada uno en el torneo, así que puede aprender ella sola
a quién tiene delante: `train --strangers atento --strangers-share 0.5`, sin `--against`.

- **Cómo.** Parte de la red de 25 versiones y sigue como siguió la liga: 100 millones de decisiones
  más, con sus mismos ajustes. En la mitad de las mesas hay desconocidos atentos, cinco con una
  copia de la red o tres con tres. Las otras mesas son las de siempre. Sin ante y sin la alumna.
  Luego se promedian sus 13 últimas versiones, también con gente en la mitad de las mesas.
- **Lo que cambió antes de empezar:** iban a ser los desconocidos flexibles, que no se dan cuenta de
  nada. Esa corrida se paró a los dos minutos, sin medirla, para que la red no aprenda a vivir de
  que nadie note que apuesta siempre. Los límites de abajo no han cambiado. Lo que les gane a los
  atentos y a la gente medida en manos de verdad se cuenta también, sin límite.
- **La gente,** con las redes solas: al menos 20 ciegas más por cada 100 manos que la red de hoy, de
  media con los tres grupos que no vio, y ninguno pierde, ni en ciegas ni en % por torneo.
- **Los fuertes,** con los mismos límites que el cambio de red de aquí arriba: los puntos 3 y 4. Y
  entre cinco bots de la app no pierde más de un 3.2 % de una entrada por torneo.
- **Si pasa todo,** entrena otro rival con la semilla 3 (la media de los dos, como mucho 20.9) y se
  mide con la última ronda calculada. Si algo falla, se anota y ya. En el programa del dueño no
  entra sin su sí.

**Lo que sale, el 27 de diciembre.** Se entrenó en una hora. Contra la gente, en 20,000 torneos con
cada grupo, lo que gana la red de hoy y lo que gana de más la nueva:

| Contra | La de hoy, ciegas | La nueva | La de hoy, por torneo | La nueva |
|---|---:|---:|---:|---:|
| las nueve | +59.4 (±1.4) | +25.4 (±1.7) | +90.0 % (±2.4) | +18.0 % (±3.0) |
| las seis del examen | +22.5 (±0.8) | +8.0 (±0.9) | +54.8 % (±2.3) | +10.7 % (±3.0) |
| los típicos | +64.2 (±1.5) | +29.7 (±2.0) | +87.8 % (±2.4) | +17.6 % (±3.0) |
| **la media de los tres** | +48.7 (±0.7) | **+21.0 (±0.9)** | +77.5 % (±1.4) | **+15.4 % (±1.7)** |
| los flexibles | +66.9 (±1.4) | +26.6 (±1.8) | +90.7 % (±2.3) | +18.0 % (±3.0) |
| los atentos | +64.6 (±1.4) | +27.6 (±1.8) | +91.1 % (±2.3) | +14.9 % (±2.9) |

- **La gente: pasa, por poco** (el límite era +20). Gana menos que la que solo practicó con gente
  (+85.1), y a las seis más que con el cambio de red (+6.0). Con los atentos practicó.
- **Entre cinco bots de la app: no pasa.** Pierde un 3.9 % (±1.0) de una entrada por torneo en
  80,024 torneos, y el límite era un 3.2 %. La red de 25 versiones, de la que sale, ya perdía un
  3.6 % (±1.0).
- **Los doce rivales guardados,** cada uno solo entre cinco copias, en los mismos 20,000 torneos:
  **no pasa, por uno.** `rival-liga-38-2` le gana 5.4 ciegas, 3.8 (±1.1) más que a la de hoy, y el
  límite era 3. Ninguno de los otros once pasa de 1.6 más. Pero todos juntos le ganan menos: 5.3 de
  media, y a la de hoy 8.3 (la diferencia es de 3.0, ±0.5). El que más, 22.3 y 32.5.
- **La gente medida en manos de verdad,** corregida, en 10,000 torneos: 10.1 (±1.8) ciegas y un
  10.8 % (±4.4) por torneo más que la de hoy; la de los otros jugadores, 10.9 (±1.7) y un 9.7 %
  (±4.4). El cambio de red de aquí arriba les ganaba casi lo mismo.
- **Un rival nuevo, con la semilla 2: no pasa, por poco.** Gana 23.1, y el límite era 20.9. A la
  red de 25 versiones, de la que sale, le ganan 10.3 y 12.2, y a la de hoy, 16.3.

**Así que no pasa:** cumple una condición de cuatro, y las otras tres fallan por poco. Pero ahora se
ve el precio de cada camino. La gente es la media de los tres grupos que ninguna vio, con las redes
solas; el rival, uno que practica 75.6 millones de decisiones solo contra ese bot:

| La red | Le gana a la gente, por torneo | Le gana un rival que practica contra ella |
|---|---:|---:|
| la de hoy | 77.5 % | 16.3 |
| **la que practica con los dos** | **92.9 %** | **23.1** |
| la que cambia de red con quien parece gente | 102.2 % | 120.6 |
| la que solo practicó con gente | 115.9 % | más de 151 (uno que ni practicó contra ella) |

**En el programa del dueño arriesgaría menos de lo que dice esa tabla.** Ese rival practicó contra
la alumna, que imita el cálculo de la última ronda. Contra el cálculo de verdad, con el plan que
lleva el programa, gana 12.3 (±2.7) ciegas y un 19.0 % (±4.2) de una entrada por torneo. El suyo le
gana al bot que tiene hoy el programa 10.6 (±1.7) y un 16.1 % (±3.4).

**Y lo que le ganaría a la gente depende de cómo juegue la última ronda.** El plan se eligió para la
red de hoy. Esto es lo que añade calcular con él, en % de una entrada por torneo:

| Contra | A la red de hoy | A la que practica con los dos |
|---|---:|---:|
| las nueve | +5.4 % (±1.2) | −0.3 % (±1.2) |
| las seis del examen | +0.4 % (±0.6) | −4.3 % (±1.3) |
| los típicos | +2.8 % (±0.8) | −3.2 % (±1.3) |
| las nueve, con la última ronda de las manos de verdad | +2.0 % (±0.6) | +4.5 % (±1.0) |

Contra la gente inventada, la ventaja de la nueva bajaría en el programa de un 15.4 % a un 10.0 %
(±1.9). Contra quien juega la última ronda como en las manos de verdad, subiría 2.5 (±1.2). Con esta
red el plan no pasa el tercer límite de `encargo-copiar-gente-real.md`: con los típicos y con los
flexibles quita 2.1 (±1.3) ciegas, y podía quitar 0.5.

**Más práctica, y también contra quien ya supo ganarle. Escrito el 27 de diciembre, antes de
lanzarlo.** Es el segundo intento de una sola red para los dos, y el último.

- **Cómo.** La misma red sigue otros 100 millones de decisiones, con los mismos ajustes y la misma
  gente en la mitad de las mesas. En una de cada cuatro de las otras se sientan tres rivales
  guardados (`--league`): el suyo, el que conoce el cambio de red y `rival-autojuego-promedio`, que
  es el que más le gana de los doce.
- **Se promedian sus 26 últimas versiones,** y no 13. De la red de hoy a la de 25, con el doble de
  versiones, lo que gana su rival bajó de 16.3 a 11.3. (Con 55 no siguió bajando: 16.6.)
- **Los límites son los mismos:** la gente, al menos +20 y ninguno pierde; entre cinco bots de la
  app, no perder más de un 3.2 %; de los once rivales guardados que no se sientan, ninguno gana más
  de 3 por encima de lo que gana a la de hoy; y dos rivales nuevos, con las semillas 2 y 3, de media
  como mucho 20.9.
- **Si pasa,** se mide calculando la última ronda y se le ofrece al dueño. **Si no,** no hay un
  tercer intento: se le enseñan las que hay, con lo que gana y lo que arriesga cada una, y elige él.

**Lo que sale, el 28 de diciembre.** Se entrenó en una hora. Contra la gente, en 20,000 torneos con
cada grupo, lo que gana la red de hoy y lo que gana de más la del segundo intento:

| Contra | La de hoy, ciegas | La nueva | La de hoy, por torneo | La nueva |
|---|---:|---:|---:|---:|
| las nueve | +59.4 (±1.4) | +29.7 (±1.8) | +90.0 % (±2.4) | +20.7 % (±3.1) |
| las seis del examen | +22.5 (±0.8) | +9.0 (±1.0) | +54.8 % (±2.3) | +11.8 % (±3.2) |
| los típicos | +64.2 (±1.5) | +33.0 (±2.0) | +87.8 % (±2.4) | +23.5 % (±3.1) |
| **la media de los tres** | +48.7 (±0.7) | **+23.9 (±0.9)** | +77.5 % (±1.4) | **+18.7 % (±1.8)** |
| los flexibles | +66.9 (±1.4) | +30.9 (±1.9) | +90.7 % (±2.3) | +22.4 % (±3.0) |
| los atentos | +64.6 (±1.4) | +31.1 (±1.9) | +91.1 % (±2.3) | +19.2 % (±3.0) |

- **La gente: pasa** (el límite era +20), y gana algo más que la del primer intento con todos.
- **Entre cinco bots de la app: no pasa, por una décima.** Pierde un 3.3 % (±1.0) de una entrada por
  torneo en 80,024 torneos; el límite era un 3.2 %. La red de hoy pierde lo mismo: un 3.2 % (±1.0).
- **Los once rivales guardados que no se sentaron: no pasa, por uno.** `rival-liga-38-2` le gana 5.4
  ciegas, 3.8 (±1.0) más que a la de hoy, y el límite era 3. Con los otros diez ha dado la vuelta:
  a la red de hoy le ganan 6.5 de media, y con esta pierden 9.7 (la diferencia es de 16.2, ±0.5).
  Pierde cada uno de los diez, también `rival-autojuego-largo`, que a la de hoy le gana 15.4.
- **La gente medida en manos de verdad,** corregida, en 10,000 torneos: 12.9 (±1.7) ciegas y un
  15.8 % (±4.3) por torneo más que la de hoy; la de los otros jugadores, 12.2 (±1.7) y un 14.1 %
  (±4.8). Sin corregir sale casi lo mismo: un 16.1 % y un 15.2 %.
- **Dos rivales nuevos, con las semillas 2 y 3: pasa.** Ganan 16.3 y 16.0, y el límite era 20.9 de
  media. Es lo mismo que gana el suyo a la red de hoy: 16.3. Al primer intento le ganaba 23.1.

**Así que tampoco pasa:** cumple dos condiciones de cuatro, y las otras dos fallan por muy poco. Por
la norma no hay un tercer intento, y elige el dueño. **El 2 de enero de 2027 eligió esta red para su
programa:** es la versión 3 (`local/version_3/`), y la de antes se queda guardada.

**Dentro del programa del dueño,** con la última ronda calculada y el mismo plan de la versión 2, en
% de una entrada por torneo:

| Contra | El cálculo añade a la de hoy | El cálculo añade a la nueva | La nueva gana de más en el programa |
|---|---:|---:|---:|
| las nueve | +5.4 % (±1.2) | −1.2 % (±1.1) | +14.0 % (±3.5) |
| las seis del examen | +0.4 % (±0.6) | −5.4 % (±1.4) | +6.0 % (±3.5) |
| los típicos | +2.8 % (±0.8) | −4.4 % (±1.3) | +16.3 % (±3.4) |
| **la media de los tres** | +2.9 % (±0.5) | −3.7 % (±0.7) | **+12.1 % (±2.0)** |
| los flexibles | −0.6 % (±0.9) | −4.7 % (±1.4) | +18.2 % (±3.4) |
| las nueve, con la última ronda de las manos de verdad | +2.0 % (±0.6) | +2.8 % (±1.1) | no se midió |

El bot que tiene hoy el programa le gana a la gente de esos tres grupos un 80.4 % (±1.5) por torneo;
con esta red, un 92.5 %. Contra la gente inventada, calcular le quita un poco; contra la última
ronda de las manos de verdad, le añade. Como en el primer intento, el plan no pasa el tercer límite
de `encargo-copiar-gente-real.md`: con los típicos y los flexibles quita 3.3 ciegas de media.

Sus dos rivales le ganan ahí 6.7 (±2.2) y 8.4 (±2.2) ciegas, un 11.0 % (±3.6) y un 10.9 % (±3.7) de
una entrada por torneo. El suyo le gana al bot de hoy 10.6 (±1.7) y un 16.1 % (±3.4). Todo junto:

| Dentro del programa | Le gana a la gente, por torneo | Le gana un rival que practica contra ella |
|---|---:|---:|
| la de hoy | 80.4 % (±1.5) | 16.1 % (±3.4) |
| el primer intento | 90.3 % (±2.5) | 19.0 % (±4.2) |
| **el segundo** | **92.5 % (±2.5)** | **11.0 % (±2.6),** la media de dos |

**En las otras mesas del programa,** con las redes solas y 10,000 torneos con cada uno, lo que gana
la nueva de más a la gente y lo que gana a cada una el rival que más le gana de tres (`rival-bot-2`,
`rival-con-alumna` y el primero que practicó contra la nueva):

| Torneos que empiezan con | Los típicos | Los flexibles | El que más, a la de hoy | El que más, a la nueva |
|---|---:|---:|---:|---:|
| cuatro | +14.9 % (±2.5) | +12.0 % (±2.3) | 19.0 % (±2.3) | 14.7 % (±2.2) |
| cinco | +16.7 % (±3.4) | +20.1 % (±3.5) | 22.3 % (±2.8) | 15.8 % (±2.7) |

**Sin torneo** (2 de enero de 2027), con 100 ciegas, el remiendo de las manos hondas que ya lleva el
programa, las redes solas y 4,000 sesiones de 100 manos con cada uno. En ciegas por cada 100 manos,
lo que gana la versión 2 a la gente, lo que gana de más la 3, y lo que gana a cada una el que más le
gana de esos tres rivales:

| Jugadores | A los típicos, la 2 | De más, la 3 | A los flexibles, la 2 | De más, la 3 | El que más, a la 2 | El que más, a la 3 |
|---|---:|---:|---:|---:|---:|---:|
| seis | 183.6 (±7.3) | +154.5 (±8.5) | 150.7 (±6.3) | +126.1 (±6.9) | −14.8 (±4.0) | −46.5 (±4.3) |
| cuatro | 177.4 (±7.1) | +69.5 (±5.7) | 152.7 (±6.1) | +63.8 (±5.0) | −0.3 (±6.6) | −43.5 (±6.2) |
| tres | 131.3 (±6.1) | +48.9 (±4.6) | 115.2 (±5.6) | +46.0 (±4.6) | −38.6 (±5.4) | −78.2 (±6.0) |
| dos | 61.9 (±4.1) | +31.0 (±3.4) | 63.6 (±3.8) | +37.3 (±3.4) | −15.0 (±4.8) | −19.0 (±5.5) |

En las cuatro mesas gana más la versión 3, y ninguno de los tres le gana a ninguna de las dos.

- **El que practicó justo ahí contra la versión 2,** `rival-remiendo-2`, le gana 24.8 con seis,
  220.7 con cuatro, 236.3 con tres y 121.1 con dos. A la 3 le gana 11.1 (±3.9) con seis, y en las
  otras pierde 61.8, 55.2 y 99.1. Eso no dice cuál aguanta más: nadie practicó ahí contra la 3.
- **Un rival igual contra la versión 3,** escrito antes de entrenarlo: semilla 2, 75.6 millones, las
  mismas mesas y fichas, y 10,000 sesiones con 100 ciegas en cada mesa. Los límites son los de
  siempre, 62 con seis jugadores, 56 con cuatro, 50 con tres y 37 con dos, y se compara con lo que
  le gana el suyo a la 2: 28, 233, 235 y 121. La red ya la eligió el dueño, así que esto no la
  cambia: dice en qué mesas fiarse menos de ella si hay alguien muy bueno, y se le cuenta.

```bash
bash entrenamiento/rival.sh ~/ejecuciones/mezcla-2-26/checkpoint.pt \
  ~/ejecuciones/rival-remiendo-v3-2 2 7.56e7 \
  --target-deep-patch --seats 2,3,4,6 --cash --random-start 1
```

**Lo que sale, el mismo día: sin torneo, la versión 3 aguanta peor que la 2 a quien la estudia.** Lo
que gana quien practicó contra cada una, él solo entre copias suyas:

| Jugadores | Límite | A la 2, el suyo | A la 3, el suyo |
|---|---:|---:|---:|
| seis | 62 | 27.6 (±2.3) | **87.0 (±2.8)** |
| cuatro | 56 | 232.8 (±5.2) | **268.1 (±4.8)** |
| tres | 50 | 234.9 (±5.4) | **266.5 (±5.5)** |
| dos | 37 | 121.0 (±4.4) | **351.4 (±5.0)** |

- **No cabe en ninguna mesa;** la 2 solo cabía con seis. Con cuatro y con tres se parecen, y las dos
  están muy lejos del límite. **Con dos jugadores la 3 es mucho peor.**
- **Es lo contrario de los torneos:** ahí a la 3 le gana menos el suyo que a la 2 (11.0 % y 16.1 %).
- **Lo que significa:** contra gente que no la estudia gana más la 3, también sin torneo. Lo de esta
  tabla es lo que le saca quien practica 75.6 millones de decisiones solo contra ella. Retirándose
  siempre perdería menos: ese rival ganaría 75 con dos jugadores, 100 con tres y 112 con cuatro.
- **De qué vive,** en 12,000 manos de cada mesa con el programa de JavaScript, donde gana 279 (±43)
  con dos jugadores y 289 (±48) con cuatro. Entra en casi todas las manos, deja que apueste el bot,
  paga y espera a la última carta. Con dos jugadores, si nadie ha apostado, el bot apuesta el 53 %
  de las veces en el flop, el 70 % en el turn y el 72 % en la última ronda. Entonces el rival apuesta
  o sube más que el bote, y el bot se retira el 81 % de las veces; con cuatro, el 86 %. Con esa
  frecuencia, apostar el doble del bote sin nada ya sale a cuenta (basta con un 67 %).

### Más tipos de mesa (lo pidió el dueño)

El bot aprendió en torneos de 6 que van quedando en 5, 4, 3 y 2 jugadores, con fichas desiguales y
ciegas que suben: una de cada cuatro mesas de entrenamiento empieza así, a medias. **Las demás mesas
ya se pueden medir, y nadie ha entrenado todavía para ellas.** Lo dicen dos opciones de `evaluate`,
`river`, `river_solve`, `cross_table.py` y, para entrenar a un rival, de `train --against`:

- **`--seats N`:** torneos que empiezan con 2 a 5 jugadores. Cada uno trae sus 1,500 fichas, las
  ciegas son las de siempre y los dos primeros se reparten lo pagado, 65 % y 35 %.
- **`--cash`:** partidas sin torneo. Las ciegas no suben, no hay premios y todos empiezan cada mano
  con 100 ciegas. Se juegan sesiones de 100 manos con la misma gente, que recuerda lo que hace cada
  uno. Lo que gana por sesión va en % de esas 100 ciegas.
- **`--ante X`:** cada uno pone X ciegas antes de cada mano, en torneos o sin ellos. En los torneos
  sube con las ciegas. No vale para `river` ni `river_solve`: el cálculo vuelve a jugar cada mano
  sin el ante, y prefiere decirlo a medir otra cosa.
- **`--deep-patch`,** solo en `cross_table.py`: el bot juega con el remiendo del programa del dueño
  para las manos con muchas fichas (sección 4). `--rival-deep-patch` se lo pone al rival, y para
  entrenar a uno contra él, `train --target-deep-patch`. Está escrito dos veces, aquí en
  `crates/poker-sim/src/deep.rs` y en el programa en `escritorio/nucleo/hondo.mjs`. Quien cambie uno
  tiene que cambiar el otro y volver a escribir las manos con las que se comparan, dentro de
  `crates/poker-sim`: `node golden/deep.mjs > golden/deep.jsonl`.
- **`--full-table`,** en `cross_table.py` y solo con `--cash`: el bot ve una mesa de 3 a 5 como la de
  seis donde los primeros ya se han retirado («la mesa llena», en
  `docs/encargo-mas-mesas.md`). Para entrenar a un rival contra eso, `train --target-full-table`.
  También está escrito dos veces, aquí en `crates/poker-sim/src/full.rs`, y se compara igual.

`publish` rechaza lo medido así, porque la app solo juega los torneos de 6.

**Para que una red aprenda con ante,** `train --ante-share 0.5` se lo pone a la mitad de las mesas,
de 0.1 a 1 ciega por persona, tantas veces hasta 0.3 como desde ahí. En los torneos son el 46 % de
las decisiones, porque con ante duran menos. `distill` lo pone en tantas mesas como la red de la que
sale, que es el primer archivo que se le da, o en las que diga `--ante-share`. Con
`--ante-versions N` solo se sientan ahí las N últimas versiones, y en las demás mesas, todas. Falta
hace: `autojuego-promedio`, si habla la primera con seis jugadores y 75 ciegas, sube el 5.6 % (±0.2)
de las veces sin ante, el 1.6 % (±0.1) con uno de 0.15 y el 1.1 % (±0.1) con uno de una ciega.
Cuanto más hay que ganar, menos sube.

**El agujero de la red es parecido con menos jugadores.** Lo que gana `rival-autojuego-largo`, el
que más, contra copias de `autojuego-promedio` en torneos que empiezan con distinto número de
jugadores. En ciegas por cada 100 manos:

| Empiezan | Contra la red | De lo que cuesta no jugar ninguna mano | Si la última ronda la juega la alumna |
|---:|---:|---:|---:|
| 6 | +17.0 (±3.0) | 68 % | −13.7 (±3.7) |
| 3 | +38.2 (±2.7) | 76 % | −24.1 (±3.6) |
| 2 | +42.0 (±6.1) | 56 % | −77.8 (±7.9) |

Con pocos jugadores cada mano sale más cara: no jugar ninguna cuesta 25 ciegas por cada 100 manos
con seis en la mesa, 50 con tres y 75 con dos. Son 10,000 torneos por fila, y 5,000 con seis. La
alumna es una red que imita el cálculo de la última ronda (`docs/encargo-rival-con-alumna.md`): con
ella ese rival pierde también con dos y con tres, pero no la conocía. Sin torneo todavía no hay
cifras.

**Para darle a la red otra mesa hay que cuidar dos cosas.** Ella calcula cuánto falta para que suban
las ciegas a partir del número de la mano: sin torneo, cada mano tiene que ser la primera. Y sabe
que no hay premios porque todo lo pagado va a un solo puesto: así una ficha vale siempre lo mismo.

Faltan las mesas de 9 y otras estructuras de ciegas o de premios. Las de 9 piden otras entradas de
la red, y por tanto otro entrenamiento entero. Antes de empezar, acuerda con el dueño cuál, y
termina primero los experimentos 1 y 2: lo que haga al bot más difícil de explotar sirve en todos.

### Un chat para dirigir al bot (lo pidió el dueño; para después)

Más adelante el dueño quiere una IA pequeña con la que hablar: darle instrucciones al bot,
seguir su entrenamiento y supervisarlo mientras juega solo. Siempre dentro de PokerLab (su
mesa, su simulador, la mesa con amigos), nunca en aplicaciones de otros (sección 9). Sin
empezar: primero el bot. Antes de escribir nada, acuerda con él qué quiere poder pedirle.

### 4. Buscar antes de decidir (código nuevo)

Es lo que más distingue a Pluribus. Va al final porque hereda los errores de la red. Aquí
cabe: con 4 núcleos, un segundo da unas 3,000 muestras por jugada posible.

- En `poker-engine`, junto a `privileged_hand` y solo para el simulador: una copia de la
  mano con otras cartas ocultas. En `poker-sim`: muchas muestras de cartas por cada jugada
  legal, con las mismas para todas, hasta la siguiente decisión propia o el final.
- Las cartas de cada rival se sortean según lo que la red habría hecho con ellas en cada
  apuesta de esa mano. Al cortar, el crítico pone el valor.
- La jugada nueva es la de la red corregida por esos valores, sin alejarse mucho de ella.
- **Vale si** un bot que busca les gana a cinco copias suyas que no buscan, con el margen
  por encima de cero, y si cinco que buscan dejan en la mitad lo que gana su rival.

**Otra manera de seguir: calcular también el turn (hecho y apagado: no pasó).** Con la última
ronda calculada, lo que le queda al rival de la versión 2 sale por mitades del flop y del turn:
jugando él hasta el flop, y la red el resto, gana 3.6 (±1.8); hasta el turn, 7.2 (±1.8), de 7.4 en
total. Lo midió la otra sesión. El turn ya se puede calcular cuando quedan dos:
`docs/turn-calculado.md`.

- **Ese rival deja de ganar 13.7 (±2.7) ciegas por cada 100 manos** de las 14.5 (±2.1) que ganaba;
  en dinero, un 16.9 % (±3.8) de una entrada por torneo, de 19.4. Le quedaría casi nada.
- **Contra la gente gana algo más.** Copiando a los flojos, 1.8 (±0.6) ciegas más que con su red, de
  media con las nueve; en dinero, un 2.1 % (±1.2). Con ninguna pierde claramente.
- **Tarda cerca de un segundo por turn con un hilo,** y unos tres en el módulo de la computadora.
- **No pasa, por poco.** Un rival que practicó 75.6 millones de jugadas contra dos redes que imitan
  el cálculo les gana 13.3, y el límite era 12. Con solo la última ronda, 16.3. Al bot que calcula
  de verdad las dos, ese rival le gana 6.2 (±2.4), y casi todo de antes del turn. Se iba a repetir
  con la red que saliera de la liga, y no salió ninguna.
- El flop no cabe así. Ahí hay que cortar y estimar lo que queda, como hace Pluribus.

## 6. Cambiar el bot de la app

Cuando una versión cumpla lo demás de la sección 5, expórtala y juega el protocolo. **Lo pasa
si gana un +158.6 % o más y la etiqueta es `Strong`.** Si no, borra `models/$N.*` y no sigas.
Con `X` como su carpeta y `R` como la de su rival:

```bash
N=sng6_selfplay_v2; M=~/ejecuciones/medidas-v2; mkdir -p $M
python -m pokerlab_training.selfplay.export X/checkpoint.pt --agent-id $N \
  --description "..." --output-directory models --absent-rule absent_rule.v1   # y --river-rule

# Protocolo congelado, unos 35 minutos. plan-onnx imprime el hash que pide run.
cargo build --release -p poker-batch-eval
target/release/poker-batch-eval plan-onnx --plan-id sng6-selfplay-v2 --output $M/plan.json \
  --model-path models/$N.onnx --manifest-path models/$N.manifest.json
target/release/poker-batch-eval run --plan $M/plan.json --approve-plan-hash <HASH> \
  --output-dir $M/protocolo --threads 4 --strength-table $POKERLAB_STRENGTH_TABLE
# Si se corta, repite el mismo run añadiendo --resume. Lo que ganó:
python -c "import json,sys; print(json.load(open(sys.argv[1]))['report']['aggregate']['roi'])" \
  $M/protocolo/evaluation-report.json

# Lo que enseña la pestaña Evaluación, una media hora.
E="python -m pokerlab_training.selfplay.evaluate"
$E X/checkpoint.pt --groups styles --tournaments 20000 --json $M/estilos.json
$E never-bets --groups all --tournaments 20000 --json $M/nunca.json
$E X/checkpoint.pt --groups rivals --tournaments 40000 --json $M/v1.json \
  --rival "Versión 1=entrenamiento/bot/checkpoint.pt"
$E X/checkpoint.pt --groups rivals --tournaments 40000 --json $M/rival.json \
  --rival "Rival entrenado solo contra él=R/checkpoint.pt"
python -m pokerlab_training.selfplay.publish models/$N --protocol $M/protocolo \
  --styles $M/estilos.json --never-bets $M/nunca.json --earlier $M/v1.json --specialist $M/rival.json
```

**El bot de hoy juega con la regla de los ausentes, y el que lo sustituya tiene que llevarla
también.** Está en el manifiesto y no en la red: sin `--absent-rule absent_rule.v1` se perdería.
Por eso `export` se niega a escribir junto a un bot que lleva una regla otro que no la lleva; para
probar sin ella, exporta a otra carpeta.

Cada regla del bot nuevo (`--absent-rule absent_rule.v1` y, si la lleva, `--river-rule
river_rule.v1`) va también en los tres `evaluate` que lo miden (`estilos`, `v1` y `rival`):
`publish` rechaza lo medido sin ella. La app conoce una más, la apuesta pequeña (`--small-bet
small_bet.v1`), pero `evaluate` todavía no juega con ella, y `publish` rechaza un bot que la lleve.
El código de las tres está en `crates/poker-policy`.

**Si calcula la última ronda** (`--river-plan`), el protocolo entero lo juega su red sola, y el bot
completo repite una parte: 21,000 torneos, o 84,000 si el margen no deja saberlo. Es la regla del 25
de diciembre de 2026, que aprobó el dueño (`docs/frozen-batch-evaluation.md`). Añade
`--network-alone` a `plan-onnx` y, cuando `run` acabe con +158.6 % o más y `Strong`, sigue con:

```bash
# Unas cinco horas con cuatro núcleos, y cerca del triple si copia a la gente. Pasa si dice
# verdict=Passes.
target/release/poker-batch-eval run-whole-bot --plan $M/plan.json --approve-plan-hash <HASH> \
  --output-dir $M/protocolo --threads 4 --strength-table $POKERLAB_STRENGTH_TABLE
```

Los `evaluate` de arriba no calculan: miden su red sola, y `publish` lo dice en la pestaña. La
página del navegador todavía no sabe calcular, y `browser/build.sh` rechaza un bot así.

La fila «Muy cauto (nit)» de esa pestaña es optativa. Para conservarla, juega el mismo
protocolo con `plan --plan-id sng6-nit --candidate-id nit_reference --candidate-baseline nit`
(una media hora) y añade `--reference <su carpeta>` a `publish`.

Después:

- `git grep -l sng6_selfplay_v1` enseña dónde aparece el nombre. Cámbialo en `state.rs`,
  `scripts/`, `browser/build.sh`, las pruebas y los README, y no toques
  `models/sng6_selfplay_v1.*`, `validation/` ni la historia de `training/README.md`.
  `git grep 81e2c6889c5a` enseña las pruebas que llevan además el hash del manifiesto.
- Ejecuta `npm ci` y reconstruye la versión del navegador con `bash browser/build.sh $N`. La
  página privada del dueño son los cinco archivos de `browser/site/`: actualízalos en su
  mismo enlace, sin crear otra.
- Pasa todas las pruebas en tu máquina, porque GitHub no ejecuta ninguna.
- Para la siguiente, usa v3 en los tres nombres y compárala también con la versión 2.

```bash
source scripts/onnxruntime-linux.sh
cargo fmt --all --check && cargo clippy --workspace --all-targets -- -D warnings && cargo test --release --workspace
(cd training && python -m pytest)
npm run lint && npx tsc --noEmit && npm test
cargo build --release -p poker-server && node --test "browser/tests/*.test.mjs"
# Las que miran la página necesitan Edge y sin él no corren. «Si deja de poder guardar» falla con root,
# que escribe donde no debería poder: setpriv --bounding-set=-dac_override,-dac_read_search node --test …
node --test "escritorio/pruebas/*.test.mjs" "escritorio/pruebas/mesa/*.test.mjs" "escritorio/pruebas/hablar/*.test.mjs"
bash local/build.sh && node local/check.mjs 25    # si falla: local/README.md
```

## 7. La mesa para amigos

**Ya está hecha** (diciembre de 2026). Además de jugar varias personas en la misma pantalla,
cada una puede entrar desde su propio teléfono o computadora.

**Cómo se usa.** Quien invita arranca PokerLab, elige cuántas personas juegan, marca «Cada
quien en su teléfono o computadora» y pulsa **Abrir la mesa**. Recibe un enlace y un código
QR por persona. Cada amigo lo abre en su navegador sin instalar nada, ve solo sus cartas y
juega en su turno. El bot juega solo los asientos que sobran. Cuando están todos, quien
invita pulsa **Empezar**; al acabar, **Cerrar la mesa**.

**Cómo está hecha:**

- `crates/poker-server/src/friends.rs` es todo el servidor de esa mesa, con su página para
  invitados al lado (`friends/index.html`, `mesa.js`, `mesa.css`: sin React ni compilación).
  La pantalla del dueño es `app/Friends.tsx`.
- Cada asiento tiene su clave, que va en el enlace. Cada vista sale de la `Observation` de
  ese asiento, y las jugadas llegan a todos por WebSocket, cada quien con sus cartas.
- Hay un tiempo por turno (30 s si no se elige otro). Si alguien no juega, la mesa pasa o se
  retira por esa persona y la marca ausente; con el mismo enlace vuelve a su asiento.
- Sin mesa abierta, el servidor sigue solo en `127.0.0.1`. Con una abierta escucha además
  en las direcciones privadas del equipo, puerto 3031 (`POKERLAB_FRIENDS_PORT`), y deja de
  hacerlo al cerrarla. No abre puertos del router: para amigos en otra casa, una red privada
  como Tailscale en cada equipo. `docs/offline-threat-boundary.md` dice qué protege y qué no.
- Es un contrato aparte (`pokerlab.mesa.v1`). La mesa de una sola pantalla sigue igual.
- `browser/prepare.py` copia trozos de `api.rs` y `state.rs`: si los cambias, reconstruye la
  versión del navegador y pasa sus pruebas.

**Pruebas que no pueden faltar** (están en `crates/poker-server/src/friends/tests.rs`): varios
navegadores a la vez, ninguna respuesta ni evento con cartas ajenas antes de mostrarse, nada
visible sin clave, una desconexión a media mano y un torneo entero con tres personas y tres
bots.

**Revisión de seguridad** (diciembre de 2026, independiente): no encontró forma de ver
cartas ajenas, las del bot o el mazo, ni de entrar sin clave o llegar a la API del dueño. Se
corrigió lo que señaló: el asiento y el dueño ven en cuántos dispositivos está abierto cada
enlace, una página que deja de responder pierde su sitio, una mesa cerrada no contesta ni a
las conexiones que ya estaban abiertas, la red compartida de un proveedor de internet no
cuenta como privada, una mesa que falla se cierra sola y la página funciona en navegadores
más viejos y al volver de segundo plano.

**Lo que falta, si se quiere:** cifrar la conexión (hoy es HTTP dentro de la red), elegir
asiento o cambiar nombres desde el teléfono, que la mesa siga en pie si se reinicia PokerLab,
enseñar los códigos QR de uno en uno (hoy salen todos juntos en la pantalla del dueño),
cerrar una mesa empezada que nadie atiende y limitar las conexiones a medio abrir.

La app ya guarda cada torneo terminado. Es la única medida contra personas, y necesita
muchos: con 1,100 torneos el margen todavía es de ±10 %.

## 8. Segundas opiniones

El dueño quiere que otra IA (ChatGPT, en su navegador) revise el bot y discuta las ideas.
El repositorio es público: puede leerlo en GitHub.

- Cuéntale el estado del bot, lo ya probado (sección 4) y los últimos resultados, y pídele qué
  cambiaría y por qué. Dile en qué no estás de acuerdo y que rebata lo tuyo.
- Lo que conteste es una opinión, no una orden: compruébalo contra el código y decide siempre
  con la medida de la sección 3.
- No le pases contraseñas, tokens ni datos del dueño: solo el bot, el código que haga falta y
  los resultados.
- Resume al dueño qué propuso cada uno y qué se decidió.

### Ideas de un panel de revisores (diciembre de 2026, sin probar)

Tres revisores independientes (medición, equilibrio y estrategia de póker) leyeron el código
y los resultados. La segunda ronda, que iba a comprobar cada idea, se cortó. Lo marcado con ✔
se comprobó después contra el código o los registros; **nada está medido**. El detalle, con
archivo y línea, está en `docs/ideas-panel-2026-12.md`. Sirven para empezar el debate.

En lo que coinciden los tres:

1. **Antes del experimento 2, una prueba de una hora sin código nuevo.** El registro del bot
   tiene dos épocas ✔: hasta 400 M de decisiones se retira ante el 38 a 40 % de las apuestas;
   después, con el azar por debajo de 0.0066, ante el 43 a 45 %. `promedio` mezcla versiones
   de las dos. Destila solo las de antes (`001000.pt` a `001440.pt`) y mide ese promedio. **Hecho:
   es `promedio-temprano`, y es mejor en la última ronda** (17.2 frente a 20.1). Y la «buena señal» del experimento 2 aparece sola
   con solo subir el azar ✔: con azar 0.02 el bot ya tenía esos números.
2. **El experimento 2 compara cosas distintas** ✔. `checkpoint.pt` promedia solo sus últimos
   16 M de decisiones. Mide el promedio destilado de las versiones nuevas de cada brazo.
3. **Quita el brazo `iman` o cámbialo.** Tira hacia su propio promedio móvil ✔, así que acaba
   donde `azar`. Tendría sentido con un ancla fija que se renueve cada 50 M de decisiones.
4. **En el experimento 3 no bajes el azar hasta 0.006.** Por debajo de 0.0066 fue cuando el
   bot empezó a retirarse de más ✔. Y la última ronda ya había empeorado antes, mientras bajaba de
   0.0103 a 0.0065: mejor dejarlo en 0.012, con el que mejora (sección 4).

Sobre la medida:

5. `medida.py` contaba dos veces las vueltas que se repiten tras un corte: **corregido**, cuenta
   la última. Una ejecución reanudada cerca de los 30 M de decisiones mide además una mezcla de
   situaciones algo distinta.
6. La mesa sigue jugando cuando el que aprende ya quedó eliminado ✔ (`network_alive` en
   `poker-sim/src/sim.rs`). Cortar ahí ahorraría del 15 al 25 % de cada medida, según ellos.
7. Para saber si algo empeora, partidos emparejados con las mismas cartas en `evaluate`.
8. «Sondas»: trucos sueltos que repetiría un amigo (apostar dos botes solo con lo mejor,
   abrir cualquier mano desde el botón). Cada una se mide en minutos. **Las herramientas ya están:**
   `river_habits.py`, `coin_tricks.py` y `against_people.py` (sección 3). Ninguna de las trece que
   se probaron contra el bot de la app gana (sección 4).
9. Medir `promedio` con `--target-minimum-probability 0.03`: quitar las jugadas raras quizá
   dé hasta 2 ciegas.

Sobre la regla de la última ronda:

10. Usa un umbral fijo sobre todas las manos. Dos revisores proponen medirlo sobre las manos
    que el bot tiene de verdad en cada línea de juego, y en todas las rondas.
11. Ignora lo que cuesta pagar en premios cerca de la burbuja.

Más caras:

12. Meter rivales en el entrenamiento, pero no como dice el experimento 2: en `snapshots/`
    ocuparían muy pocos asientos ✔ (`_refresh_rivals` elige por posición). Necesitan asientos
    y mesas propios.
13. Apuestas grandes de práctica en los asientos contrarios del autojuego, en vez de `iman`.
14. El experimento 4, como está escrito, no conviene: buscar contra su propia red enseña a
    farolear, no a dejar de pagar, y sus dos pruebas costarían semanas. Alternativa: resolver
    la última ronda mano a mano y usar esa solución de maestro.
15. Tamaños de apuesta que delatan la mano, y entradas nuevas de la red (bloqueadores, mesas
    con pareja). Lo último.

## 9. Límites

- Nada de salas de póker ni aplicaciones de otros, ni leer la pantalla (OCR), ni clics
  automáticos. En la mesa propia no hacen falta: el motor le da al bot sus cartas y él juega
  solo.
- Sin dinero real, y sin gastar en máquinas o servicios si el dueño no lo aprueba antes.
- La computadora del dueño solo se usa para entrenar si él lo autoriza en esa sesión.
- Ningún bot gana siempre. Cada resultado se cuenta con su margen, también los malos.
- Trabaja en tu rama, con commits pequeños, y fusiona con `master` solo con todas las
  pruebas en verde.
