# El bot en tu computadora, sin instalar nada

Aquí está el bot entero en un módulo que abre Node 22 o posterior: la red, la regla de los
ausentes, la apuesta pequeña y la última ronda calculada. Decide lo mismo que el del servidor de
Rust, en un solo hilo y sin conexión. Vale con las tres redes: la del bot de la app, la de la
versión 2 y la de la versión 3.

**Son tres bots en pruebas.** La app no los usa: para eso hace falta que el dueño diga que sí. El
programa de su computadora (`escritorio/`) trae la versión 3: la eligió el dueño el 2 de enero de
2027. La que traía antes, `version_2/nuevo`, se queda aquí por si quiere volver. Al de la app no lo
enciende nada.

**La versión 3** practicó a la vez contra copias de sí misma y contra gente inventada. Dentro del
programa le gana a la gente un 92.5 % (±2.5) de una entrada por torneo, y la versión 2, un 80.4 %
(±1.5). Un rival que solo practicó contra ella le gana un 11.0 % (±2.6); a la versión 2, el suyo, un
16.1 % (±3.4). En contra: falla por poco dos de los cuatro límites que se le habían puesto, y a la
gente inventada le ganaría algo más sin calcular la última ronda (`docs/continuar.md`, sección 5.3,
«Más práctica, y también contra quien ya supo ganarle»).

**La versión 2 y el de la app** le ganan más a la gente inventada calculando la última ronda que con
su red sola, y los rivales que más le ganaban a esa red se quedan sin nada. En contra: en su examen,
la versión 2 le ganó un poco menos que su red a seis personas que no conocía, y un rival que entrenó
solo contra ella le gana más de lo que se había puesto de límite (`docs/continuar.md`, «Reconocer a
cada rival»). Ninguno de los tres hace ya la apuesta pequeña: con manos reales no valía la pena.

| Archivo | Qué es |
|---|---|
| `bot.mjs` | Abre el módulo y le pregunta |
| `bot.wasm` | El bot, compilado. Lo hace `build.sh` |
| `version_3/` | La versión 3, que es la del programa: su red, `mezcla-2-26`, y su manifiesto |
| `app/nuevo.manifest.json` | El bot de la app, pero calculando la última ronda. Su red está en `models/` |
| `version_2/version_2.onnx` | La red de la versión 2, `autojuego-promedio` |
| `version_2/*.manifest.json` | Sus cuatro maneras de jugar |
| `version_2/version_2.people.json` | La gente que copia el plan congelado |
| `version_2/decisiones.json.gz` | 500 decisiones con lo que hace cada uno de los tres, para comprobarlo |
| `check.mjs` | Las comprueba y dice cuánto tarda |

## Las maneras de jugar

| Manifiesto | Antes de la última ronda | La última ronda entre dos |
|---|---|---|
| `version_2/red` | La red, con la regla de los ausentes | La red |
| `version_2/apuesta` | Además, la apuesta pequeña a quien se retira mucho | La red |
| `version_2/congelado` | Como `red` | Calculada, copiando un poco a la gente que más se parece al rival |
| `version_2/nuevo` | Como `red` | Calculada según lo fuerte que parezca el rival, y copiando también a la gente real |
| `version_3/version_3` | Como `red`, con la red de la versión 3 | Calculada igual que en `version_2/nuevo` |
| `app/nuevo` | Como `red`, con la red de la app | Calculada según lo fuerte que parezca el rival |

Con tres o más jugadores en la última ronda juega siempre la red. **Los que valen son `version_3` y
los dos `nuevo`;** los otros tres van para comparar. El de la app no copia a la gente real, porque
así el rival que más le gana le ganaba más (`docs/ultima-ronda-calculada.md`).

## Cómo se usa

```js
import { open } from './local/bot.mjs';

const bot = await open('local/version_3/version_3.manifest.json');
const answer = bot.decide({ observation, hands, seed: '12345', river_ms: 3000 });
```

- **`observation`** es lo que ve quien juega, tal cual lo da el motor (`Tournament::observation`),
  siempre con seis asientos: los vacíos van eliminados y sin fichas. Las fichas y las ciegas pueden
  ser las que sean, sin ante, y `preset_id` es siempre `sng6_regular_65_35_v1`. Para calcular la
  última ronda el bot vuelve a jugar la mano: si algún campo no es el que sale, esa ronda la juega
  la red, y `river` lo dice (`failed`). Hay 500 ejemplos en `decisiones.json.gz`.
- **`hands`** son las manos del torneo que ya acabaron, desde la primera. De ahí sale lo que el bot
  recuerda de cada uno. De cada mano hacen falta `hand_number`, `small_blind_seat`,
  `big_blind_seat`, `small_blind`, `big_blind`, `starting_stacks` (un cero para quien ya no estaba)
  y `actions`, con `street`, `seat`, `action` y `paid`. Si trae más cosas, no estorban.
- **`memory`** va en lugar de `hands`, para quien ya lleva la cuenta de cada persona: una lista con
  los seis asientos y lo que hay de cada uno en `SeatTally` (`crates/poker-policy/src/memory.rs`).
  Así la memoria va con la persona aunque cambie de asiento.
- **`seed`** es el número con el que se sortea la jugada, como texto. Usa uno nuevo cada vez.
- **`river_ms`** es el tiempo que puede tardar en calcular. Si no le llega, esa ronda la juega la
  red. Sin él, no hay límite.

Y contesta:

- **`actions`**: todas las jugadas posibles, con su cantidad (`amount_to`) y su probabilidad.
- **`chosen`**: cuál de ellas hace, contando desde cero.
- **`used`**: quién la ha decidido: `network`, `absent_rule`, `small_bet` o `river_plan`. Este
  último también puede salir en el turn, si el plan del manifiesto lo calcula. Hoy no lo hace
  ninguno.
- **`river`**: en la última ronda, si se ha calculado (`worked_out`) o por qué no: hay más de dos
  (`not_between_two`), no ha dado tiempo (`no_time`), era demasiado grande (`too_big`), regalaba
  demasiado a alguna mano del rival (`too_much`) o ha fallado (`failed`, con el porqué en `error`).
  También falla si en esa ronda ya se apostó en su nombre algo que él nunca apuesta. Con el plan
  nuevo dice además lo fuerte que parece el rival, de 0 a 1 (`strong`), con la lista que diga
  `river_plan.reads.list` en el manifiesto; ninguno la dice, y es la de siempre.
- **`milliseconds`**: lo que ha tardado.

Si la pregunta está mal, `decide` lanza un error que dice qué le pasa. La segunda decisión de una
misma última ronda sale de lo ya calculado y casi no tarda, salvo que el rival apueste un tamaño que
no estaba previsto. Mientras calcula, el programa que pregunta se queda esperando: si eso estorba,
ábrelo en un `Worker`.

## Comprobarlo y lo que tarda

```bash
node local/check.mjs       # las 500, en las seis maneras; con un 25 detrás, una de cada 25
```

En la máquina de las medidas (un Xeon a 2.1 GHz, con un solo hilo y sin nada más en marcha) las 500
salen iguales, y cada decisión tarda:

| Cómo juega | Última ronda, de media | El 5 % más lento | La que más | Todo lo demás, de media |
|---|---|---|---|---|
| Sin calcular (`red` y `apuesta`) | – | – | – | 0.3 ms |
| El plan congelado | 1.44 s | 2.94 s | 4.27 s | 0.5 ms |
| El plan nuevo | 0.90 s | 1.70 s | 2.05 s | 0.5 ms |

La versión 3 usa el plan nuevo y tarda lo mismo. Copiar además a la gente real no tarda más: 1.01
veces, en 57 rondas jugadas de las dos maneras.
Con otros dos programas trabajando a la vez, el plan nuevo tardó 2.95 s la que más. Con `river_ms`
se corta a tiempo: con un límite de 0.5 s, la que más tardó de 50 tardó 0.58 s. La que no acaba la
juega la red.

**Frente al servidor de Rust,** en esas mismas 500, la red y las dos reglas dan lo mismo hasta la
sexta cifra. La última ronda calculada, no siempre: la mitad de las jugadas cambian menos de una
cienmilésima, pero algunas cambian mucho. Con los dos `nuevo` la media es menos de medio punto de
cada 100, y la que más, 20; con `version_3`, 0.6 puntos y 30; con `congelado`, un punto y 42. Es el
redondeo de la red, que el cálculo agranda, como entre el servidor y las medidas
(`docs/ultima-ronda-calculada.md`). De un módulo a otro no pasa: es el mismo código y sale igual en
cualquier computadora.

## Cambiar algo

Quien cambie el código o el modelo tiene que volver a hacer las decisiones y el módulo. Hace falta
Rust, en Linux:

```bash
source scripts/onnxruntime-linux.sh
cargo test --release -p poker-local -- --ignored --nocapture    # también lo compara con el servidor
gzip -9nf local/version_2/decisiones.json
bash local/build.sh && node local/check.mjs
```
