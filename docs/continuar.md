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
- **Su entrenamiento** está en `entrenamiento/`: el punto de control para seguirlo, sus
  versiones anteriores, los rivales que le ganan y `promedio`, una versión mejorada que aún
  no está en la app. Su README tiene la tabla de resultados, que se va completando.
- **Su fuga principal** está medida. En la última ronda se retira demasiado ante apuestas
  muy grandes: tira el 82 % de las manos que superan a entre el 80 y el 90 % de todas, y
  ganaría el 84 % de las veces que pagara con ellas. `rival-1` vive de eso: le gana un 34 %
  por torneo, y perdería un 43 % si el bot solo dejara de retirarse ahí con manos decentes.
  Antes del flop juega parecido a Pluribus y a los profesionales.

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

`rival.sh` acepta además semilla, decisiones y opciones del entrenador. Con
`--target-river-rule` el bot medido juega con la regla de la última ronda, como si estuviera
en su código: `bash entrenamiento/rival.sh X/checkpoint.pt ~/ejecuciones/rival-x 2 3.78e7 --target-river-rule`.

## 4. Lo que ya se sabe

Para no volver a gastar tiempo en ello:

- **Más de lo mismo no sirve.** Contra su propia versión de 403 millones de decisiones, el
  bot gana +0.5 % (±3.0).
- **Unos pocos rivales entre los contrarios tampoco.** Tras 218 millones más con cuatro
  versiones de `rival-1`, le gana a ese rival pero uno nuevo le gana más: 25.3 en la medida
  principal, frente a 19.2 (`experimento-721m`, `rival-2`). Eran solo un 3 % de los asientos.
- **El autojuego da vueltas:** cada versión tapa una fuga y abre otra. `rival-1` le gana un
  33.5 % (±3.3) al bot, pero solo un 12.0 % (±3.5) a una mesa con cinco versiones antiguas.
- **Por qué el autojuego no cierra la fuga de la última ronda:** entre copias suyas, pagar
  apuestas de 1.25 a 2.5 botes con sus mejores manos acierta el 43 % de las veces y necesita
  cerca del 40 %. Ni gana ni pierde con ello, así que nunca lo aprende.
- **Enseñarle la regla de la última ronda a la red no basta.** Tras 60 millones de
  decisiones con `distill --river-rule --rule-weight 10 --river-bets 0.25`, todavía tira el
  47 % de las manos que superan a entre el 80 y el 90 % (antes, el 80 %) y un rival nuevo le
  gana 12.3, frente a 11.4 (`promedio-regla`). En autojuego, las apuestas de 2.5 botes o más
  en la última ronda son el 0.1 % de las decisiones: por eso hay apuestas de práctica.
- **`--schedule-rows 1000000000` no «continúa»:** sube de golpe el ritmo y el azar. Para
  mantener un valor, dale el mismo número a la opción inicial y a la final.
- **La memoria de rivales no es la fuga.** Sin ella, `rival-1` gana todavía más (+40.0 %).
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

La idea que une los tres primeros: frenar las vueltas del autojuego. Escribe cada resultado
en la tabla de `entrenamiento/README.md`, también si sale mal.

### 1. La versión 2: el promedio, sin su fuga

`entrenamiento/promedio` es una sola red que aprendió a jugar como el promedio de 23
versiones del bot (`selfplay.distill`, 60 millones de decisiones, 25 minutos). Es más difícil
de explotar, pero conserva la fuga de la última ronda, y de ella vive también su rival nuevo.
La regla de `river_answers.py --rule size` la tapa: contra un solo rival, no se retira con sus
mejores manos ante una apuesta de un bote o más. Cuáles son depende del tamaño de la apuesta.

| Lo que gana | Al bot actual | Al promedio | Al promedio con la regla |
|---|---:|---:|---:|
| Un rival entrenado solo contra él, en ciegas (medida principal) | 19.2 | **11.4** | falta |
| Ese mismo rival del promedio, por torneo | | +19.5 % (±3.4) | **+1.4 % (±4.8)** |
| `rival-1`, por torneo | +34.0 % (±1.6) | +14.7 % (±4.4) | **−12.7 % (±3.7)** |

La regla no se nota en el juego normal. Entre cinco copias del bot actual, el promedio empata
sin ella (−1.8 % ±4.2) y con ella (−2.1 % ±3.8).

1. **Enseñársela a la red: hecho, y no bastó** (sección 4). Por eso la regla va en el código
   del bot, no en la red.
2. **Mide el promedio con la regla en el código.** Es la casilla que falta en la tabla:
   ```bash
   bash entrenamiento/rival.sh entrenamiento/promedio/checkpoint.pt ~/ejecuciones/rival-promedio-con-regla 2 3.78e7 --target-river-rule
   ```
   Si baja claramente de 11.4 (la medida cambia unas 2 ciegas por azar), la candidata es el
   promedio con la regla. Si no, lo es `promedio` solo. Mira antes la tabla de
   `entrenamiento/README.md`: si ya tiene la fila `rival-promedio-con-regla`, está medido.
3. **Confírmala** con otra semilla. El bot ya está: con la semilla 3 mide 17.2 (con la 2,
   19.2), así que la medida cambia unas 2 ciegas por azar. Falta la candidata (añade
   `3.78e7 --target-river-rule` si lleva la regla):
   ```bash
   bash entrenamiento/rival.sh entrenamiento/promedio/checkpoint.pt ~/ejecuciones/rival-candidata-3 3
   ```
4. **Si la candidata lleva la regla, ponla antes en el código del bot.** Hoy solo existe en
   Python (`selfplay/river_rule.py`). Tiene que jugar igual en `action_probabilities` de
   `crates/poker-server/src/policy_agent.rs` y en su copia `browser/poker-web/src/policy.rs`,
   activada por un campo nuevo del manifiesto que escriba `selfplay/export.py`, para que la
   versión 1 no cambie. `selfplay/evaluate.py` necesita la misma opción para los partidos.
   Una prueba debe comparar Python y Rust con las mismas decisiones.
5. **Publícala como versión 2 (sección 6) si** sigue al menos 4 ciegas por debajo del bot, no
   pierde más del 2 % contra él en 40,000 torneos (sección 3) y pasa el protocolo congelado.

### 2. Autojuego con freno (unas cinco horas)

```bash
bash entrenamiento/experimento-2.sh entrenamiento/promedio ~/ejecuciones/e2
```

Parte de la mejor del paso 1 y sigue 200 millones de decisiones de dos maneras: con más azar
fijo (`azar`) y además con un imán hacia su propio promedio (`iman`). Luego mide cada una con
un rival nuevo. Dos horas por tanda: repite el comando hasta que imprima las dos medidas.

- **Vale la que mida al menos 2 menos que su punto de partida.** Si las dos quedan a menos de
  2 entre sí, quédate con `azar`.
- Buena señal a medio camino: en `metrics.jsonl`, `fold_to_bet` por debajo de 0.40 (hoy
  0.45) y `bet_share` por encima de 0.34 (hoy 0.29).
- Si ninguna mejora, no se publica nada: otra con ritmo 1e-4 y `--entropy 0.014
  --final-entropy 0.014 --magnet 0.3`. Si tampoco, dale una dosis de verdad a los rivales: en
  `train.py`, baja la parte de mesas contra sí mismo de 0.56 a 0.32, sube la de versiones
  pasadas de 0.16 a 0.40 y mete en `snapshots/` los rivales nuevos de cada vuelta. Para tras
  tres vueltas sin bajar.

### 3. La corrida larga (6 a 10 horas)

Solo si el paso 2 funcionó. Sobre una copia de esa ejecución, tres tramos con valores fijos y
al final el promedio de sus últimas 15 versiones. Mide las dos redes, la última y el promedio.

```bash
cp -r ~/ejecuciones/e2/<la mejor> ~/ejecuciones/larga
tramo() {   # total de decisiones de la ejecución, azar y ritmo
  python -m pokerlab_training.selfplay.train --run-directory ~/ejecuciones/larga --resume \
    --until-rows $1 --entropy $2 --final-entropy $2 --learning-rate $3 --final-learning-rate $3
}
tramo 1.003e9 0.02 2e-4 && tramo 1.103e9 0.01 1e-4 && tramo 1.163e9 0.006 5e-5
python -m pokerlab_training.selfplay.distill ~/ejecuciones/larga/checkpoint.pt \
  $(ls ~/ejecuciones/larga/snapshots/*.pt | tail -15) --output ~/ejecuciones/larga-promedio
```

Si se corta, repite la línea de los tramos: lo ya hecho termina al momento. La carpeta de
`--output` no debe existir.

- **Reemplaza al bot de la app si mide 8 o menos**, 10 o menos con otra semilla, los rivales
  guardados ya no le ganan, no pierde más del 2 % contra el bot de la app y pasa el protocolo
  congelado.
- Si no llega, no se cambia el bot de la app. Se anotan los números y ya.

Una red más grande es otra idea sin probar. `selfplay.distill --width 1024` la crea, pero el
entrenador todavía no sabe medirla ni seguirla, y las versiones de 512 no le sirven.

### Más tipos de mesa (lo pidió el dueño; sin empezar)

Hoy el bot sabe jugar torneos de 6 que van quedando en 5, 4, 3 y 2 jugadores, con fichas
desiguales y ciegas que suben: una de cada cuatro mesas de entrenamiento empieza así, a
medias. No sabe otros formatos: partidas sin torneo (ciegas fijas, sin premios), mesas de 9,
otras estructuras de ciegas o de premios. Cada formato nuevo pide cambios en `poker-engine`
y `poker-sim`, quizá otras entradas de la red, su propio entrenamiento y su propia medida.
Antes de empezar uno, acuerda con el dueño cuál, y termina primero los experimentos 1 y 2:
lo que haga al bot más difícil de explotar sirve en todos.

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

## 6. Cambiar el bot de la app

Cuando una versión cumpla lo demás de la sección 5, expórtala y juega el protocolo. **Lo pasa
si gana un +158.6 % o más y la etiqueta es `Strong`.** Si no, borra `models/$N.*` y no sigas.
Con `X` como su carpeta y `R` como la de su rival:

```bash
N=sng6_selfplay_v2; M=~/ejecuciones/medidas-v2; mkdir -p $M
python -m pokerlab_training.selfplay.export X/checkpoint.pt --agent-id $N \
  --description "..." --output-directory models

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

La fila «Muy cauto (nit)» de esa pestaña es optativa. Para conservarla, juega el mismo
protocolo con `plan --plan-id sng6-nit --candidate-id nit_reference --candidate-baseline nit`
(una media hora) y añade `--reference <su carpeta>` a `publish`.

Después:

- `git grep -l sng6_selfplay_v1` enseña dónde aparece el nombre. Cámbialo en `state.rs`,
  `scripts/`, `browser/build.sh`, las pruebas y los README, y no toques
  `models/sng6_selfplay_v1.*`, `validation/` ni la historia de `training/README.md`.
  `git grep 147b1aaadb13` enseña las pruebas que llevan además el hash del manifiesto.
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

## 9. Límites

- Nada de salas de póker ni aplicaciones de otros, ni leer la pantalla (OCR), ni clics
  automáticos. En la mesa propia no hacen falta: el motor le da al bot sus cartas y él juega
  solo.
- Sin dinero real, y sin gastar en máquinas o servicios si el dueño no lo aprueba antes.
- La computadora del dueño solo se usa para entrenar si él lo autoriza en esa sesión.
- Ningún bot gana siempre. Cada resultado se cuenta con su margen, también los malos.
- Trabaja en tu rama, con commits pequeños, y fusiona con `master` solo con todas las
  pruebas en verde.
