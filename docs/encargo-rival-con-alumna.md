# Encargo: un rival nuevo contra la versión 2, con una red que imita el cálculo

25 de diciembre de 2026. Para la sesión de la nube que lleva el bot.

**En corto.** La versión 2 solo vale si a un rival entrenado para ganarle le cuesta hacerlo. Contra un
bot que calcula la última ronda, entrenar ese rival tardaría de 19 a 99 horas. Con una red que imita el
cálculo tarda lo de siempre, una hora. Esa red ya existe: `entrenamiento/alumna`.

Ciegas grandes por cada 100 manos y márgenes del 95 %. **La versión 2** es `autojuego-promedio` más el
cálculo. **MEDIDO:** con un simulador en JavaScript, en la computadora del dueño. **CALCULADO:** sale de
una cuenta, sin comprobar.

## Qué es la alumna

`autojuego-largo` después de aprender 9,910 últimas rondas calculadas. Tiene la misma forma y las mismas
entradas que las demás. Juega **solo** la última ronda contra uno solo; el resto de la mano, otra red.

**Vale para entrenar y para medir, no para la app:** contra copias de `autojuego-promedio` que siguen
con su última ronda pierde 1.1 (±0.3), y el cálculo gana 0.8 (±0.2) (MEDIDO).

Lo que gana cada rival guardado a `autojuego-promedio`, sola y con la alumna en la última ronda (MEDIDO,
salvo la primera columna, que es de la nube):

| Rival | Seis jugadores, sola | Seis, con la alumna | Dos, sola | Dos, con la alumna | Tres, sola | Tres, con la alumna |
|---|---:|---:|---:|---:|---:|---:|
| `rival-autojuego-largo` | 16.3 (±2.2) | **−15.0 (±4.3)** | 40 (±5) | **−73 (±7)** | 41 (±3) | **−23 (±5)** |
| `rival-autojuego-promedio` | 9.6 (±1.5) | **−0.5 (±2.5)** | 14 (±4) | **−45 (±5)** | 22 (±3) | **−12 (±3)** |
| `rival-promedio-v2` | 6.5 (±1.5) | **0.8 (±2.1)** | | | | |

La primera fila, repetida con otras cartas: 16.1 (±4.9) y −12.2 (±4.6) con seis; 27 (±10) y −65 (±13)
con dos; 45 (±6) y −19 (±7) con tres. Las mesas de dos y de tres empiezan con 1,500 fichas por silla.

**Ninguno de esos rivales la conocía.** Falta uno que sí: es el paso 1.

## Cuándo

Después de la confirmación y del examen del plan que copia a la gente, que usan los mismos 4 núcleos, y
**antes del protocolo congelado:** si el paso 1 falla, la versión 2 no vale y el protocolo sobra.

## Paso 0. Comprobar que aquí hace lo mismo (10 minutos)

`river.py` y `cross_table.py` leen la alumna tal cual. `--target-river-policy` pide un archivo con más
datos, y se hace así:

```bash
source scripts/training-linux.sh; E=entrenamiento; P=$E/autojuego-promedio/checkpoint.pt; O=~/ejecuciones
mkdir -p $O/alumna; python - <<'EOF'
import os, torch
read = lambda path: torch.load(path, map_location="cpu", weights_only=True)
base = read("entrenamiento/autojuego-largo/checkpoint.pt")
state = {"spec": base["spec"], "layout_sha256": base["layout_sha256"]}
state["average"] = read("entrenamiento/alumna/snapshots/alumna.pt")
torch.save(state, os.path.expanduser("~/ejecuciones/alumna/checkpoint.pt"))
EOF
A=$E/alumna/snapshots/alumna.pt
python -m pokerlab_training.selfplay.river $P --river-policy $A --margin 0.6
python training/tools/cross_table.py --bot "v2=$P@duel:$A" \
  --rival "largo=$E/rival-autojuego-largo/snapshots/000144.pt" --tournaments 5000
```

**Sigue si** C sale de 5.5 a 7.5 (aquí, 6.6 ±0.3; sola, 13.0) **y** ese rival gana de −21 a −9. Si no, el
archivo está mal pasado o las dos medidas no son la misma: para y dilo.

## Paso 1. El rival nuevo (una hora por semilla)

```bash
R=$O/rival-v2-alumna
bash $E/rival.sh $P $R 2 3.78e7 --target-river-policy $O/alumna/checkpoint.pt
```

Tres números del mismo rival, ya entrenado:

- **S:** lo que le gana a la versión 2 con la alumna. Es la primera cifra de `medida.py`.
- **B:** lo que le gana a `autojuego-promedio` sola. `cross_table.py`, 10,000 torneos.
- **D:** lo que deja de ganar si el bot calcula con el plan congelado. `river_solve.py --alone`, 800
  finales.

**L = B − D** es lo que le queda contra el bot que calcula, con unos ±3. Un rival entrenado de verdad
contra ese bot sacaría algo entre L y S, porque la alumna defiende peor que el cálculo: de 2 a 4 menos
(CALCULADO).

**La norma, escrita antes de medir.** El límite es el de siempre, 8 con la semilla 2 y 10 con la 3:

| S | L | Qué significa |
|---|---|---|
| Hasta el límite | Hasta el límite | **Pasa.** Con la semilla 2, repetir con la 3 |
| Hasta 4 más que el límite | Hasta el límite | No se sabe. Se escriben las dos cifras y decide el dueño |
| Más que eso | Da igual | **No pasa** |
| Da igual | Más que el límite | **No pasa** |

Sin la alumna, la semilla 2 dio 8.3. **El 8 no está asegurado:** si los tres rivales de la tabla jugaran
además perfecta la última ronda contra el cálculo, ganarían 7 (±6), 11 (±3) y 6 (±3) (CALCULADO).

Con la máquina libre, el rival de la semilla 2 sigue hasta 76 millones de decisiones: el mismo comando con
`7.56e7`. Más de 12 cuenta como no pasar.

## Paso 2. Mesas que empiezan con 2 a 5 sillas (código, apagado)

El dueño pide de 2 a 6 jugadores, y hoy el simulador siempre sienta a seis. Con 1,500 fichas por silla y
las ciegas de siempre, en `sim.rs`, `ffi.rs`, `simulator.py`, `train.py`, `evaluate.py`, `cross_table.py`
y `river_solve.py`. Son unas 100 líneas (CALCULADO), y se pueden escribir mientras corre el paso 1.

- Apagado, salen los mismos bytes que hoy.
- No se pierden fichas, y el que aprende o el que se mide siempre está sentado.
- **Vale si** repite el −73 y el −23 de la tabla, dentro de los márgenes.

## Paso 3. Otro rival nuevo, solo en mesas de 2 y de 3 (una hora)

Como el paso 1, con las mesas del paso 2. **Pasa si** contra el bot que calcula le quedan 24 o menos de a
dos y 16 o menos de a tres: un tercio de lo que cuesta no jugar ninguna mano, que es lo que significa el 8
con seis. Si pasa, ahí no hace falta entrenar.

## Paso 4. Solo si falla el 1 o el 3

Seguir el autojuego de `autojuego-largo` copiando a la alumna en la última ronda: en esas filas la red no
aprende sola, imita. Son unas 28 líneas en `train.py` y unas 5 horas entre entrenar y medir. El diseño
está hecho y la sesión de la computadora del dueño lo pasa si hace falta. Antes, dos comprobaciones suyas:
una sola red la imita bien con las filas que salen jugando, el 3 % (C de 7.0 ±0.4), y sus demás jugadas
casi no cambian (MEDIDO).

## Cómo se hizo la alumna

Por si hay que volver a enseñarla: caduca. Un cálculo hecho con las manos de una versión pierde 1.9 de C a
los 34 millones de decisiones y 3.3 a los 76 (MEDIDO).

- **Qué enseña:** el equilibrio de la última ronda con las manos conocidas de los dos, no la raíz segura.
  El que aprende trae sus manos (90 %) y cualquiera (10 %), y apuesta 33, 75, 150 % o todo. El otro trae
  las suyas (70 %) y cualquiera (30 %), y apuesta los ocho tamaños. Un cálculo por lado, de 40 vueltas.
- **Con qué filas:** 200 por final, sorteadas según lo probable que es llegar ahí por el bote. Lo que hace
  el otro va mitad como el cálculo y mitad al azar, para saber qué hacer si apuesta cosas raras.
- **Cuánto:** una sola pasada, 1,900 lotes de 1,024 filas, Adam con 5e-4. Con dos pasadas se aprende los
  finales de memoria: 4.3 en los que vio y 7.4 en los nuevos.
- **C según los finales vistos:** 500, 8.1; 2,250, 7.0; 4,500, 6.4; 9,910, 6.1 (en las manos de
  `autojuego-largo`, que sola da 14.2). El cálculo da 1.4. Lo que le falta para llegar son las manos
  probables del otro: con 17 números que las resumen, los mismos finales dan 3.5 (MEDIDO).
- **Su hueco:** en 14 de 26 finales alguna pareja rara gana más que antes. Los tres rivales no lo
  aprovechan; uno nuevo, no se sabe.
