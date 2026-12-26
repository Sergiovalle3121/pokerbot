# Encargo: gente medida

26 de diciembre de 2026. **Se corrió con las manos de verdad y no pasa: las tablas no se usan (sección 13).**
Se escribió, y se programó, **sin mirar una sola mano real:** solo `docs/manos-reales/informe.txt`. Lo revisó otra
sesión antes de programarlo y otra después. Lo que no se ha podido comprobar está en la sección 10.

La orden, desde la carpeta del repositorio (Node 18.3 o más, sin instalar nada):

```bash
node training/real_hands/measured/measured.mjs --zip work/poker-hand-histories.zip --out outputs/gente-medida
```

`--threads` son los hilos (3), `--hands` las manos de cada ajuste (300000) y `--made-up` dice que las manos son
fabricadas: las usa todas para todo y no da nada por bueno. Si se corta, la misma orden sigue donde iba.

## 1. Qué se hace

De las manos reales se sacan **de 1 a 6 clases de persona, con su peso**. Cada clase es una tabla: qué hace
en cada situación con cada fuerza de mano. Sirven para tres cosas: sentarse en el examen del bot, entrenarlo
contra ellas y ser copiadas en el cálculo de la última ronda.

**Cambia el anexo H** de `docs/encargo-manos-reales.md` en sus puntos 1 a 4: tablas en vez de 25 números, que
no llegan a lo que hace la gente. **Sus límites (punto 6) no se tocan:** se añaden los que faltaban (sección 7).

**Lo que hay que saber antes de empezar** (medido con gente fabricada):
- El método recupera las tablas: después del flop falla 4 puntos con 20,000 manos, 2.7 con 60,000 y 1.9 con 150,000.
- **La «distancia» del informe no ve las cartas ni las clases.** Una sola tabla, o cinco ajustadas con las cartas
  tapadas, pasan igual. Tampoco lo ven las cartas enseñadas, sumadas. **Solo lo ve lo probable** (sección 7).
- Antes del flop se sabe menos: quedan unos 6 puntos aunque haya más manos (sección 4).

## 2. Las tablas

**Fuerza de la mano, `k`** (30 tipos antes del flop, 24 después):
- Después del flop: 8 tramos de `Look.beats`, con cortes 0.30, 0.42, 0.54, 0.65, 0.75, 0.85 y 0.93; y dentro,
  si no tiene nada, si tiene proyecto (`draw`) o si tiene pareja propia (`own`, sin proyecto).
- Antes del flop: 10 tramos de `Look.worth`, con cortes 350, 385, 410, 440, 480, 515, 543, 610 y 700; y
  dentro, distinto palo, mismo palo o pareja. La gente paga con parejas pequeñas, y `worth` solo no lo ve.

**Situación, `s`:** las 40 casillas del anexo B, partidas en unas pocas más (114 en total):

| Casilla | Se parte por |
|---|---|
| nadie ha subido | primeros, últimos (3 o menos por hablar) o ciega pequeña; × si alguien ha entrado (6) |
| una subida | fuera, **ya había entrado**, ciega pequeña o ciega grande; × si cuesta más de 3.25 ciegas (8); y aparte, si cuesta la cuarta parte de sus fichas (1) |
| dos o más | si cuesta la cuarta parte de sus fichas; × si ya había subido (4) |
| gratis | uno o más rivales (2) |
| **las 21 de antes del flop** | **si tiene menos de 20 ciegas, contando lo que ya puso (2): 42** |
| las 36 de después del flop | si tras pagar queda menos de un bote detrás (2): 72 |

**Menos de 20 ciegas** no se juega como la persona normal inventada: esa sube 32 de cada 100 veces cuando nadie
ha subido, y la gente real 16. En un torneo como los nuestros casi la mitad de las fichas se ponen ahí. Por eso
tiene sus filas, que donde faltan datos se parecen a las de más fichas (sección 3).

**Los nombres, iguales en los dos programas:** la ciega grande y la pequeña, por el asiento; «ya había entrado»,
si puso una ciega o más y no es la grande; «alguien ha entrado», contando quién pagó desde la última subida
(`callers_since_raise`), no por el bote; lo que cuesta, del byte (`to_call_log`), con el corte en 3.25 para que
pagar justo 3 no dependa de cómo se redondea.

La `x` de las casillas se saca aquí de los **bytes** (`look.bet`), para que la persona de Python vea lo
mismo. Solo al comparar con el informe se usa la exacta (`boxOf` de `tally.mjs`).

**Lo que hace, `o`:** retirarse, pasar o pagar, y las ocho apuestas del bot (de la 2 a la 9). La apuesta real
se cambia **al leerla** por la más parecida de las legales: la de menor `|ln(sube / subiría)|` entre las de
`optionsOf(look)`; si va con todo, la 9. Así no hay que pasar de botes a jugadas después.

**La tabla de la clase `c`:** `π_c(o | s,k)` = parte de retirarse, pagar o subir en `(s,k)` × tamaño. El
tamaño va por grupo: ronda × primera apuesta o subida × pocas fichas × 4 tramos de fuerza. Quien pagó una
ciega atrasada no cuenta antes del flop. Cuentan los que empiezan con 3 a 150 ciegas. Retirarse pudiendo pasar
gratis cuenta como pasar. «Sube» es hasta cuánto, en esa ronda.

## 3. El ajuste (EM)

Para el jugador `p`, su mano `m` y la clase `c`, sobre las parejas `h` que no chocan con la mesa:
**`L_c(m) = media en h de Π_t π_c(o_t | s_t, k_t(h))`**.
- Si enseñó, la media es sobre su pareja sola. Si perdió sin enseñar, solo sobre las que pierden contra la
  mejor que se ve y no comparten cartas con las que se ven. Si no se ve a nadie, sobre todas.
- `r_pc ∝ α_c · Π_m L_c(m)`: la probabilidad de que el jugador sea de esa clase, con **todas** sus manos.
- Cuentas: `N_c(s,k,o) += r_pc · (parte del peso que tienen las parejas de tipo k)`, en cada decisión.
- **Si no podía subir** (`canRaise`), pagar no dice «no quise subir»: vale `π(pagar) + π(subir)`, y la cuenta se
  reparte entre las dos como diga la tabla de esa vuelta. La persona, al revés, paga cuando no puede subir.
- `α_c = (Σ_p r_pc + 1) / (P + K)`.

**Una sola pasada por vuelta:** las cuentas usan las `r_pc` de la vuelta anterior y a la vez se suma
`ln L_c`; al final se rehacen `r` y `α`. No hay que guardar nada por jugador, menos `K` números.

**De cuentas a tabla, por pasos,** con `κ = 20` decisiones en cada uno. Lo que no se sabe en un paso es lo del
anterior, movido como se mueve la tabla de todos:

```
casilla → casilla y tramo → casilla y tipo de mano → situación y tipo de mano
previo(j) ∝ clase_antes(j) · todos_ahora(j) / todos_antes(j)
π = (N + κ · previo) / (ΣN + κ)
```

La tabla de todos se hace igual desde la casilla (con 5 y 20). **Importa:** encogiendo
cada casilla pequeña de golpe hacia la de todos, el error después del flop pasa de 3.8 a 5.8.

**Forma:** dentro de cada situación y tipo (nada, proyecto, pareja), con un tramo mejor no se retira más: se
juntan los vecinos que van al revés, y pagar y subir se reparten lo que queda como antes. Nada más se obliga.

**Con qué se empieza:**
1. `K = 1`, 12 vueltas: la tabla de todos. Primera tabla: lo que se hace en cada situación, con
   `e^(−a·f)` para retirarse y `e^(a·f)` para subir, `f` la fuerza de −0.5 a 0.5 y `a = 12`.
2. Los jugadores con 30 manos o más se juntan por cinco números (cuánto entra, sube, paga una subida, se
   retira ante una apuesta y apuesta gratis), con k-medias y semillas separadas. Los demás empiezan repartidos.
3. 20 vueltas, o hasta que lo probable cambie menos de una cienmilésima. **Cinco arranques**; vale el más
   probable. No se empieza con las diez inventadas, para no traer sus manías.

**Cuántas clases.** Se hacen todas, de `K = 1` a 6. Se mira `ln Σ_c α_c Π_m L_c(m)` de los jugadores de la
**prueba 1**, por decisión, y vale **la menor que esté a menos de 0.001 de la mejor**. Ninguna puede pesar menos
del 5 %. (Empezar en 4 y parar al primer fallo sacaba cuatro clases de gente que era de una sola.)

**¿Son personas o trozos?** Se ajusta igual con la otra mitad de los jugadores (sección 5), se emparejan las
clases y se mira la diferencia media, después del flop, entre clases y entre mitades. Si la primera no es 1.5
veces la segunda, en el texto se llaman «trozos»: sirven igual, porque juntas juegan como la gente, pero no se
cuenta que haya seis tipos de persona.

## 4. Lo que los datos no dicen

- **Dos arranques.** Se ajusta otra vez, con la misma semilla, con `a = 2` y con `a = 25`. Lo que cambie una tabla entre los dos es
  lo que no se sabe; se imprime por casilla. Antes del flop espero unos 4 puntos (supuesto). Vale la de `a = 12`.
- **Faroles que nunca llegan al final.** Se sabe cuántos son; con qué manos, solo por la forma del modelo.
- **Mesas de dos y torneos:** no hay datos. Son mesas de dinero de 2009. Con menos de 20 ciegas hay pocos y son de
  esas mesas: todo resultado del bot se da partido en más y menos de 20, y lo segundo se dice que vale menos.
- **Lo que depende de lo que hizo antes** (salvo llevar la iniciativa) no está en la tabla. Un proyecto fallado y
  no tener nada son lo mismo en la última ronda, porque la persona de Python no los distingue. En el laboratorio,
  por eso se deja de cobrar un 9 % al pagar.
- **Una parte de lo que un bot «aprende a cobrar» de estas tablas no existe:** es ruido del ajuste. En el laboratorio
  prometían 35 al pagar y valían 20. Por eso hay dos juegos (sección 5) y solo cuenta lo que se gana al segundo.

## 5. Qué manos

| Para | Sitios | Días | Jugadores |
|---|---|---|---|
| **ajuste A** | PokerStars y PartyPoker | 1 a 15 | grupo par |
| prueba 1 (elegir `K`, y los límites) | los mismos | 1 a 15 | grupo impar |
| prueba 2 | los mismos | 16 en adelante | grupo impar |
| prueba 3 | Full Tilt y Absolute | todos | todos |
| **ajuste B** | PokerStars y PartyPoker | 1 a 15 | grupo impar |
| su prueba | los mismos | 1 a 15 | grupo par |

- Grupo principal, jugador, grupo y `w = min(1, 300/h)`, como en el anexo A. En vez de pesar, **se sortea**:
  las manos de un jugador entran con probabilidad `w` (FNV-1a de `archivo#número#asiento`). Así todo cuenta 1.
- **Se eligen jugadores, no manos.** De quien entra, entran todas sus manos (hasta 300). Sorteando manos
  sueltas, con tantos jugadores tocarían unas 7 a cada uno (por cuentas), y con tan pocas no se sabe quién se
  parece a quién. Con 20,000 manos fabricadas de cinco clases, a 8 manos por jugador acierta la clase de 49 de cada 100 y
  elige tres clases; a 36, la de 70, y elige cuatro; a 147, la de 88, y elige las cinco. La pantalla dice cuántas
  salen: **si son menos de 20 por jugador, no hay que fiarse del número de clases.**
- **Orden:** ajuste A, prueba 1, elegir `K`, límites, y el arreglo si toca (sección 7). Las pruebas 2 y 3 se miran
  **una vez**, al final, y no cambian nada.
- **Cuántas:** jugadores hasta juntar unas 300,000 manos para cada ajuste y 60,000 para cada prueba (salen algo menos,
  porque no cuenta quien empieza con menos de 3 ciegas o más de 150). Con 60,000 ya se falla 2.7 puntos y con
  150,000, 1.9. Para comparar con los gemelos se miran mesas enteras, unas 240,000 manos por sorteo con `drawOf`.
- Si para una prueba no hay ninguna mano, para y lo dice.
- **Se lee el zip.** `muestra.jsonl.gz` solo tiene dos grupos pares (uno de cada cien jugadores): vale para
  ensayar, no para el ajuste.

**Dos juegos de clases.** El ajuste B se hace con la misma `K` y sin tocar nada. Los de A (`medida`) son para
entrenar y copiar; los de B (`medida B`), **solo para el examen**. B tiene que pasar los límites obligatorios con
los jugadores de A. A cada bot se le examina con B una vez: no se usa para elegir entre muchos.

## 6. De una clase a una persona

**En Python:** `selfplay/measured.py`, con las tablas en `selfplay/measured.json`. En `people.py` solo se añade que
`person("medida 3")` y `person("medida B 3")` las encuentran. La persona es una función de `Rules`, como las demás:
busca su fila con la situación y el tipo de mano, y dice las diez jugadas con `rules.does(jugada, parte)`, que
ya cambia un tamaño que no es legal por el que toca. Lo que falte por redondear, a pagar.

| Lo que pide la tabla | De dónde sale en `Look` |
|---|---|
| casilla; ya había subido; poco detrás | `street`, `raises`, `free`, `leads`, `alone`, `bet`; `raised`; `behind < 1` |
| por hablar; qué ciega; ya había entrado | `count("still_to_act", 6)`; `flag("is_small_blind")`, `flag("is_big_blind")`; `put > 0.9` |
| alguien ha entrado | `count("callers_since_raise", 4) > 0` |
| cuesta más de 3.25 ciegas; la cuarta parte | `expm1(seen("to_call_log") / 255 · ln 451) > 3.25`; `seen("call_share_of_stack") >= 64` |
| menos de 20 ciegas | `stack + put < 20` |
| tipo de mano | `worth`, `flag("hole_pair")`, `flag("hole_suited")`, `beats`, `own`, `draw` |

- `behind` cuenta las fichas que de verdad se pueden jugar (las del rival también), aquí y en el ajuste.
- Las ciegas y los botes que quedan se calculan con toda la precisión: con la media precisión que usan algunos
  procesadores, 19.95 ciegas serían 20.
- El simulador sigue moviendo la mitad de las apuestas (`ODD_SIZES`), como a todos.
- **Lo que cuesta casi nada no se tira:** antes del flop, se respeta `_folds_before_the_flop`. **Con dos en la mesa,**
  valen las filas de la ciega pequeña y la grande; no está medido.
- **Quién se sienta:** cada asiento sortea su clase con el peso **por manos** (`en_la_mesa`, que cuenta
  como mucho 300 de cada jugador). Para el examen, además,
  una mesa con el peso **por jugadores**: los conocidos del dueño no son quienes más horas jugaban en 2009.

**En el cálculo de la última ronda** no hace falta código nuevo en el laboratorio: `river_solve.py` acepta
cualquier nombre de `person()` en `among=`, y un nombre repetido cuenta más. Los pesos van en décimas,
repitiendo nombres: `copied=0/60 strong=read roughly=1 among=medida_1+medida_1+medida_2+...`.
- **El peso es otro:** el de quien llega a la última ronda entre dos (`en_el_final`). En el laboratorio, la
  floja es el 32 % de la mesa y el 45 % de los finales. El cálculo empieza cada final con esos pesos.
- **Para la app** sale también `tabla-del-river.json`, con la forma de `crates/poker-river/src/people/tables.json`: la
  de toda la gente junta y la de cada clase, contadas en las manos (6 situaciones por 8 tramos de fuerza). La de
  todos cambia a la «gente real» provisional; y se dice cuánto se separa de ella en cada casilla.
- Sustituye a las cuatro solo con la regla del anexo H, punto 7.

## 7. Los límites

**Cómo se mira. Los gemelos:** se cogen las manos de la prueba, con sus mesas, asientos, fichas y ciegas, y se
vuelven a repartir cartas. Cada jugador se cambia por una persona medida, siempre la misma, con la clase sorteada
según el peso por jugadores (aparte para quien tiene menos de 30 manos, de 100, de 300 o más);
y juegan. Después **el mismo programa cuenta** las manos reales y las de los gemelos.
Así se ve si juegan como la gente, y no solo si el ajuste está bien hecho.

**Obligatorios.** Los del anexo H, punto 6, tal cual, con quien empieza la mano con 15 a 150 ciegas: distancia
después del flop 4 o menos, y la mitad que la de las nueve; ante una apuesta, 6; de un jugador a otro, a 4 puntos
de lo real; los siete números de la última ronda, a 6; la apuesta mínima, a 5 en las dos primeras casillas; la parte
con P ≤ 0.30, a 10. Y dos más, sobre **lo probable** por decisión en la prueba 1, porque la distancia no ve ni las
clases ni las cartas: mejor en 0.005 que la tabla de todos, si `K` no es 1; y mejor en 0.01 que las mismas
clases ajustadas con las cartas tapadas (en el laboratorio, 0.07).

**Se imprimen y no deciden:** distancia antes del flop, con más y con menos de 20 ciegas; casillas con varios rivales;
cartas enseñadas al apostar en la última ronda, en cuatro tramos; cada tamaño de los siete, al apostar y al retirarse,
por ronda; lo que cambia la tabla con los otros dos arranques; y la diferencia entre clases y entre mitades.

**Falla la prueba 1 o la 2:** no se usa. **Falla solo la 3:** se dice, y se hace otra mezcla con esos sitios.
**Falla solo «de un jugador a otro» en la prueba 1:** cada persona, al sentarse, mueve lo que entra y lo que se
retira una cantidad al azar (normal, en `logit`), la que iguale lo real, y se vuelve a mirar la prueba 1. Es el
único arreglo permitido, y se hace antes de abrir la 2 y la 3. Si el límite cae dentro del margen, «por poco»: un
«sí» por poco vale, y se dice.

## 8. Archivos

Todo en `training/real_hands/measured/`:

| Archivo | Qué da |
|---|---|
| `measured.mjs` | la orden: todo, en orden |
| `model.mjs` | situaciones, tipos de mano y jugadas, y lo que hace una persona (`chancesOf`) |
| `take.mjs` | del zip a los seis juegos de manos de la sección 5 |
| `store.mjs` | las manos en números, y sus archivos |
| `fit.mjs` | el ajuste, cuántas clases, y si son personas o trozos |
| `world.mjs` | gente fabricada que se conoce, y `play`: una mano jugada |
| `twins.mjs` | los gemelos, y las cuentas de unas manos (reales o de gemelos) con las del informe |
| `judge.mjs` | los límites, con su resultado y su margen |
| `write.mjs` | los tres archivos que salen |

En Python, `selfplay/measured.py` y sus tablas, `selfplay/measured.json`. **Las que hay ahora son inventadas** (lo dicen
dentro) y se cambian por las de verdad cuando las haya.

**Lo que sale,** en la carpeta de `--out`:
- `gente-medida.txt`: en español, el resultado, cómo es cada clase, los límites y lo que no decide.
- `gente-medida.json`: lo que se copia en `selfplay/measured.json`. `{ version, k, vale, juegos: { A, B } }`, y en cada
  juego sus clases: `{ nombre, jugadores, en_la_mesa, en_el_final, tabla, tamaños, pocas_veces }`; y `mueve`, si hizo
  falta el arreglo de la sección 7. En milésimas. Donde hay menos de 50 decisiones o de 20 jugadores va lo del paso
  anterior, y se marca en `pocas_veces`. `otros_sitios`, si hace falta, es la otra mezcla.
- `tabla-del-river.json`, para la app (sección 6).
- `hojas/`: las manos, los ajustes y las cuentas a medias. **Es de jugadores de verdad y no sale de allí.** Los otros
  tres no tienen nada de ningún jugador y pueden ir al repositorio.

**Cómo se guarda una mano.** De quien no vio el flop, solo la serie de jugadas y cuántas veces la hizo cada jugador; de
los demás, las decisiones y los grupos de parejas que son del mismo tipo en todas las rondas, que comparten los
jugadores de la mano. Las manos van en memoria compartida, y **cada hilo hace un ajuste entero** (un `K` y un arranque).

**Memoria y tiempo, medidos** con 2 hilos y manos fabricadas, en un portátil:

| | Manos de cada ajuste | Tiempo | Memoria |
|---|---|---|---|
| zip de 58,500 manos, `--hands 12000` | 9,400 | 1.5 minutos | 430 MB |
| el mismo, `--hands 100000 --made-up` | 48,000 | 8 minutos | 530 MB |

La primera vez hay que sumar de 2 a 5 minutos, para calcular las mesas. **Con el zip de verdad no está medido.**
Por estas cuentas, con 3 hilos: probarse, 5 minutos; leer, de 15 a 25; ajustar, 15; y los gemelos, de 15 a 25. En
total, alrededor de una hora, y menos de 2 GB.

**Si se corta,** sigue: se guardan las manos leídas y cada ajuste acabado, con la huella del zip, las opciones y el
programa. Se cortó leyendo y ajustando, y con otro número de hilos: los tres archivos salen iguales byte a byte.

## 9. Pruebas

`node --test training/real_hands/test/*.test.mjs` corre todas las de JavaScript (unos 10 minutos; las de aquí empiezan
por `measured-`). Las de Python son `training/tests/test_measured.py`, y solo corren donde hay torch y el simulador.

1. Los tipos y situaciones de JavaScript y de Python son los mismos en unas 2,000 decisiones guardadas, y lo que
   hace la persona también (1e-6). **Falta:** las guarda un programa de Python que aún no ha corrido (sección 10).
2. `pass`, en tres manos pequeñas, da lo mismo que con las 1,326 parejas una a una (1e-9).
3. Lo probable no baja de una vuelta a otra más de 0.0001 por decisión.
4. Con gente que se conoce, 20,000 manos y cinco clases: error después del flop 5 o menos, por casilla y tramo de
   fuerza (sale 4.3); pesos, a 4 o menos; 85 de cada 100 jugadores en su clase (salen 88). Con las cartas tapadas sale
   peor (8.7).
5. `known/flex-20000.zip`: aprende con los pares y, en los impares, los gemelos quedan a 4 o menos (sale 2.0 ± 0.5).
6. `K` elegida con cinco clases fabricadas: 4, 5 o 6. Con gente de una sola: 1 o 2, y nunca dice que son personas.
7. Cortarlo tres veces, y con otro número de hilos: los mismos archivos, byte a byte.
8. Ningún nombre ni número de jugador en los archivos que se publican, y la tabla del river con la forma de la de la app.
9. `measured.mjs` empieza corriendo 4 y 5 solo. Si fallan, para.
10. Quien no podía subir: la tabla no aprende que suba menos de lo que sube (dice 39.7 y es 40).
11. De quien entra están todas sus manos; a quien el archivo dice que cobró no se le cuenta como que perdió; y si a una
    prueba le faltan manos, para.

## 10. Lo que falta por comprobar

- **Python: comprobado el mismo día en la nube,** con torch y el simulador de verdad. Las cinco pruebas pasan a la
  primera, y las 2,386 decisiones guardadas, de 112 de las 114 situaciones, son iguales en los dos programas. En
  `training/`, con el simulador compilado y `POKERLAB_STRENGTH_TABLE`: `python tests/test_measured.py --save`,
  `python tests/test_measured.py` y `node --test real_hands/test/measured-python.test.mjs`. Se repite cada vez que
  cambie `measured.json`.
- **El zip de verdad: hecho.** Está en la sección 13; la memoria no se midió.
- **La tabla para la app:** ni Rust ni Python la han abierto. Tiene los mismos campos y formas que la que hay.
- La mezcla para otros sitios se calcula y se escribe, pero no se vuelve a juzgar.

## 11. La primera pregunta que espera a esta gente: cuánto creer que alguien es fuerte

Escrito antes de tenerla. Cuando alguien parece fuerte, el cálculo de la última ronda lo cree hasta 0.95. Creerlo
como mucho 0.50 ayudó con las nueve, pero menos de lo pedido (`docs/ultima-ronda-calculada.md`): 2.1 y 1.9 de más, y
hacía falta 3. Se quedó apagado, y ese límite no se mueve.

**Con las nueve no se puede saber cuánto importa.** Parecen fuertes en 1 a 12 de cada 100 finales, y casi siempre por
poco. La gente de las manos reales tiene P de 0.70 o más en 28 de cada 100 veces con 25 manos, en 42 con 50 y en 53
con 75. Por eso se pregunta otra vez, con la gente medida, **una sola vez**, con el plan que haya entonces y con 0.50
contra 0.95 en los mismos finales:

1. Antes de nada, las mesas de «medida B» tienen que parecer fuertes tantas veces como la gente real: esos tres
   números, a 10 puntos o menos. Si no, esta gente no sirve para esta pregunta, y se dice.
2. Contra «medida B», contando todos los finales y no solo los que cambian: gana 1 más, o mejor, de media, y el margen
   queda por encima de 0.
3. Contra las nueve y los desconocidos, como son: de media no pierde más de 0.5.
4. Contra los rivales entrenados: lo que ganan no sube más de 1.

## 12. Qué hay que correr, por orden

Desde la carpeta del repositorio. Nada de lo que hay ahora viene de manos reales, y los límites no se mueven después de
ver los datos.

1. **Lo de JavaScript** (unos 10 minutos): `node --test training/real_hands/test/*.test.mjs`. Tiene que pasar todo, y
   saltarse una.
2. **Lo de Python,** que nunca ha corrido: las tres órdenes de la sección 10. Al acabar ya no se salta ninguna. Si una
   situación no es la misma en los dos lados, se para y se arregla antes de seguir: las tablas no valdrían.
3. **La orden con el zip de verdad,** la del principio. Si falta memoria, `--threads 2`. En la pantalla, después de «Leo
   las manos», hay que mirar cuántas manos salen de cada jugador (sección 5). Los dos ajustes tienen que tener cerca de
   300,000.
4. **En `gente-medida.txt`,** por este orden:
   - «Resultado». Si no pasa, o no se sabe, las tablas no se usan: no se copia nada, y se cuenta qué límite falló.
   - Si las clases del examen pasan. Si no, con «medida B» no se examina a ningún bot.
   - Las dos líneas de «más probable que…» de la prueba 1: son las únicas que ven las cartas y las clases.
   - Si son clases o trozos, y cuántas salen. Si salen 6, el tope, puede haber más tipos de los que caben.
   - En «Lo que no decide», la distancia antes del flop con menos de 20 ciegas. Ahí hay pocas manos.
   - Si la prueba 3 falla sola, se puede usar, pero hay que decirlo siempre.
5. **Si pasa, se copia:** `gente-medida.json` en `training/pokerlab_training/selfplay/measured.json`, y se repite el
   paso 2 entero; `gente-medida.txt` y `gente-medida.json`, en `docs/manos-reales/`. La tabla del river no se copia
   todavía encima de nada: en `tables.json` solo cambia «gente real», y después se corren las pruebas de Rust.
6. **De esa máquina no sale** `outputs/gente-medida/hojas/`: tiene manos y nombres de jugadores de verdad.

## 13. Resultado: no pasa, y no se usa

Se corrió el 26 de diciembre con las manos de verdad, una sola vez, con los límites de la sección 7. Tardó 11 minutos
con 3 hilos y otros programas en marcha. Antes se probó sola con gente conocida: se equivoca 4.5 puntos (como mucho 5)
y pone a 88 de cada 100 en su clase.

**Lo que falla.** Con una sola de estas casillas basta para no usarla. Son los puntos, de cada 100, que se separan la
gente real y sus gemelos:

| Límite | Prueba 1: otros jugadores | Prueba 2: otros días | Prueba 3: otros sitios | Las del examen | Como mucho |
|---|---:|---:|---:|---:|---:|
| Ante la apuesta mínima en el flop, bote de menos de 3 ciegas | **11.3 ±5.3** | **9.9 ±5.0**, por poco | **7.4 ±2.8**, por poco | **9.8 ±4.5** | 5 |
| Lo mismo, bote de 3 a 10 | **13.7 ±6.6** | **12.5 ±6.8** | **6.2 ±3.6**, por poco | **13.5 ±5.2** | 5 |
| Última ronda: faroles al apostar 0.9 botes o más | 5.9 ±5.8, por poco | **12.6 ±5.9** | **6.4 ±2.9**, por poco | **13.4 ±6.0** | 6 |

- **La apuesta mínima.** Al tamaño más pequeño en el flop la gente se retira 21 de cada 100 veces, y sus gemelos, 37.
  Al siguiente ya son iguales, 43 y 45. La tabla tiene una sola casilla para todas las apuestas de hasta 0.36 botes.
- **Los faroles en grande.** En la última ronda, de cada 100 apuestas de 0.9 botes o más, la gente lleva nada de 20 a
  24 veces, y sus gemelos, de 27 a 34. Con las apuestas más chicas son casi iguales. No se sabe por qué.

**Lo que sí pasa,** todo lo demás:

- **Después del flop se separan 1.2 (±0.3) puntos de la gente** (como mucho 4), y ante una apuesta, 1.7 (±0.4) (como
  mucho 6). Es la sexta parte de lo que se separan las nueve inventadas. En otros sitios, 2.3 (±0.2).
- **Son personas, y no trozos:** con la otra mitad de los jugadores salen las mismas (13.1 puntos entre clases y 7.6
  entre las dos mitades). Salen 6, el tope: puede haber más tipos de los que caben.
- **Las manos por jugador:** 58 y 62 en los dos ajustes, con 4,747 y 4,410 jugadores, y de 42 a 63 en las pruebas (se
  pedían 20). Los ajustes tienen 265,749 y 261,856 manos.
- Lo probable que hace a otros jugadores: 0.0659 (±0.0078) más que la tabla de todos y 0.0382 (±0.0045) más que las
  mismas clases sin ver las cartas (por lo menos 0.005 y 0.01).

**Qué se hace.** No se copia nada ni se ajusta nada para repetir: `measured.json` sigue con sus números inventados. Las
clases del examen tampoco pasan, así que la pregunta de la sección 11, cuánto creer que alguien es fuerte, no se hace.
En la última ronda sigue la «gente real» de siempre, que es una sola tabla. Las tablas, el informe y las hojas se
quedan en la máquina de las medidas.
