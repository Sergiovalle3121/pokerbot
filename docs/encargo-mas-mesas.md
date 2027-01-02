# Encargo: que la red aprenda a jugar con muchas fichas y pocos jugadores

26 de diciembre de 2026. Para la sesión de la nube que lleva el bot.

**En corto.** La red nunca ha visto una mesa de tres o cuatro personas con 100 ciegas o más cada una.
Ahí juega muy mal: con cuatro y 250 ciegas entra a **todas** las manos y va con todo en la última
carta con manos medianas. El dueño quiere jugar así con sus amigos. Hace falta un entrenamiento en
esas mesas. El simulador ya las sabe jugar: falta sentar ahí al autojuego.

**Cómo va, 27 de diciembre:** la red se entrenó y **no vale** con dos, tres y cuatro jugadores (paso 2). El
remiendo tampoco basta contra quien practica contra él («Si no vale»), pero sí contra los demás. Con seis
jugadores los dos cabían en su examen, pero un rival que practicó contra la red solo ahí le gana 150, con un límite
de 62 (paso 3). **La red no se usa en ninguna mesa:** el programa sigue con el remiendo.

Ciegas grandes por cada 100 manos y márgenes del 95 %. **MEDIDO:** con un simulador en JavaScript, en
la computadora del dueño, y sin el cálculo de la última carta. Falta repetirlo aquí (paso 0).

## Lo que se ha medido

Lo que gana cada rival entrenado, él solo entre copias de la red con la que practicó. **Sin torneo:**
las ciegas no suben y todos empiezan cada mano con las mismas fichas. Ninguno practicó en estas mesas:
un rival que lo haga ganará más.

| Mesa | `bot`, la de la app | `autojuego-promedio` | `promedio-25` | `promedio-55` |
|---|---:|---:|---:|---:|
| 4 jugadores, 100 ciegas | +308 (±20) | **+75 (±13)** | +136 (±16) | +154 (±18) |
| 4 jugadores, 250 ciegas | +784 (±51) | **+292 (±31)** | +526 (±40) | +512 (±45) |
| 3 jugadores, 250 ciegas | +578 (±46) | **+298 (±27)** | +487 (±34) | +412 (±34) |
| 2 jugadores, 250 ciegas | −67 (±35) | **+99 (±17)** | +281 (±24) | +385 (±25) |
| 6 jugadores, 250 ciegas | +41 (±40) | **−21 (±15)** | −36 (±16) | −14 (±16) |
| 4 jugadores, 250 ciegas, torneo a un solo premio, ciegas cada 20 manos | +274 (±29) | **+90 (±14)** | +168 (±18) | +182 (±21) |

Con cuatro y 250 ciegas, cada copia de `autojuego-promedio` pierde 97. No jugar ninguna mano cuesta
37.5: **le iría mejor levantándose de la mesa.**

**Por qué.** Los torneos de entrenamiento empiezan con 75 ciegas y las fichas de la mesa no crecen:
cuando quedan tres o cuatro, las ciegas ya han subido. `sim.rs` lo evita a propósito («two players
with 200 big blinds each would only teach a game this structure never reaches»). Y a la red le cuesta
notar que está fuera de lo que conoce: su entrada de fichas entre bote se acaba en 12.

| `autojuego-promedio`, sin torneo | Sin subida antes, se retira | Entra en | Va con todo en la última carta, si es más de 3 botes |
|---|---:|---:|---:|
| 6 jugadores, 75 ciegas | 70 % | 25 % de las manos | 2 % |
| 6 jugadores, 250 ciegas | 66 % | 28 % | 2 % |
| 4 jugadores, 75 ciegas | 54 % | 42 % | 3 % |
| 4 jugadores, 250 ciegas | **0 %** | **79 %** | **20 %** |

## El remiendo, ya escrito

Está en `escritorio/nucleo/hondo.mjs`, y el dueño lo tiene en su programa desde el 26 de diciembre. Con más
de 75 ciegas en juego, a la red se le enseña la mano como ella la conoce, y no se entrena nada:

- **Mientras el bote es pequeño,** parece que nadie tiene más de 60 ciegas. Antes del flop, si nadie ha
  puesto más de 20; después, si contando solo 60 quedan al menos cuatro botes por jugar.
- **Cuando es grande,** parece más grande la ciega: así lo que queda por jugar y el bote guardan su
  proporción.
- **Son 60 y no 75** porque con tres o cuatro jugadores la red ya entra de más antes de llegar a 75. La
  primera versión enseñaba 75, y `rival-bot-2` aún le ganaba 59 (±18) con cuatro y 100 ciegas. Con 50
  perdería más, pero a la gente se le ganaría un tercio menos.
- **No va con todo por más de 3 botes:** pone el tamaño más grande de los otros.
- **No calcula la última carta** en esas manos. La cuenta supone que los dos llegaron jugando como la red
  en una mesa que no conoce, y sale peor: el rival gana 22 (±52) más con cuatro y 89 (±77) más con dos.

| Rival, entre copias de `autojuego-promedio` | Mesa | Sin el remiendo | Con él |
|---|---|---:|---:|
| `rival-con-alumna` | 4 jugadores, 100 ciegas | +75 (±13) | **−28 (±11)** |
| `rival-con-alumna` | 3 jugadores, 100 ciegas | +29 (±19) | **−27 (±13)** |
| `rival-con-alumna` | 2 jugadores, 100 ciegas | −9 (±15) | −25 (±10) |
| `rival-con-alumna` | 5 jugadores, 100 ciegas | no medido | −32 (±14) |
| `rival-con-alumna` | 6 jugadores, 100 ciegas | −14 (±12) | −15 (±12) |
| `rival-con-alumna` | 4 jugadores, 250 ciegas | +292 (±31) | **−125 (±22)** |
| `rival-con-alumna` | 3 jugadores, 250 ciegas | +298 (±27) | **−65 (±22)** |
| `rival-con-alumna` | 2 jugadores, 250 ciegas | +99 (±17) | **−98 (±21)** |
| `rival-con-alumna` | 6 jugadores, 250 ciegas | −21 (±15) | −68 (±23) |
| `rival-con-alumna` | 4, 250 ciegas, torneo a un premio | +90 (±14) | **−12 (±16)** |
| `rival-bot-2` | 4 jugadores, 100 ciegas | +209 (±7), medido en la nube | **0 (±10)** |
| `rival-bot-2` | 3, 2, 5 y 6 jugadores, 100 ciegas | no medido | −59 (±13), −14 (±14), −29 (±16) y −75 (±18) |
| `rival-bot-2` | 4 jugadores, 250 ciegas | +754 (±91) | **−129 (±27)** |
| `rival-bot-2` | 3 y 6 jugadores, 250 ciegas | no medido | −221 (±36) y −276 (±38) |
| `rival-bot-2` | 4, 250 ciegas, torneo a un premio | no medido | **+32 (±14)** |
| `rival-promedio-55` | 4 jugadores, 250 ciegas | +498 (±78) | **−98 (±25)** |
| `rival-promedio-25` | 4 jugadores, 100 y 250 ciegas | no medido | −33 (±15) y −45 (±23) |

**Lo que cuesta con la gente.** Depende de cómo conteste a una apuesta enorme. A la inventada, que paga
igual un bote que sesenta, le gana mucho menos: con cuatro y 250 ciegas, de 648 a 208. Pero la de verdad
no es así: en la última ronda sigue el 31 % ante una apuesta de 0.9 a 1.3 botes y el 20 % ante una mayor
(`docs/manos-reales/informe.txt`). Con gente que paga menos cuanto más grande es la apuesta:

| Mesa | Sin el remiendo | Con él | Diferencia |
|---|---:|---:|---:|
| 4 jugadores, 100 ciegas | 137 | 111 | −26 (±17) |
| 4 jugadores, 250 ciegas | 240 | 182 | −58 (±40) |
| 3 jugadores, 250 ciegas | 87 | 86 | −1 (±37) |
| Torneo de 4 a un premio, 250 ciegas, % de una entrada | 58 | 79 | +21 (±18) |

Son de una forma anterior, que enseñaba 75. La de ahora, en las mismas partidas, gana casi lo mismo: con
cuatro y 100 ciegas, 106 en vez de 116 (−10 ±11); con cuatro y 250, −9 (±32); con seis, +4 (±12) con 100
y −1 (±25) con 250.

**No lo tapa todo:** en el torneo de cuatro a un premio, `rival-bot-2` aún le gana 32. Se probó a poner el
remiendo desde 60 ciegas en vez de 75 y no se distingue: 18 (±18). Y nadie ha practicado contra él: quien lo
haga ganará más, porque juega como si tuviera 60 ciegas aunque tenga 250. Por eso hace falta la red. **La red
nueva se compara con esta forma,** la de 60, no con la de 75.

## El ante

En las mesas de verdad suele haber ante, y la red nunca ha visto uno: el motor (`poker-engine`) lo sabe, pero
el simulador (`poker-sim`) no. Al verlo en el bote cree que ya entró alguien, y se retira más, cuando con ante
habría que entrar más. Con seis jugadores y 75 ciegas, de salida se retira el 73.5 % de las veces sin ante y el
82.9 % con uno de 0.15 ciegas por persona. Además, en el programa del dueño el ante apagaba el cálculo de la
última carta, porque el bot oficial tampoco lo conoce.

**Lo que hace ahora el programa** (`escritorio/nucleo/ante.mjs`), sin entrenar nada: mientras nadie sube, a la
red se le enseña la mano como si no hubiera ante; desde que alguien sube, esas fichas están en el bote, pero no
las puso nadie. La última carta se calcula como si no lo hubiera, y se apuesta la misma parte del bote de verdad.

**Medido antes de ponerlo,** con las mismas cartas para las dos formas y un ante de 0.15 ciegas por persona:

| Qué se mide | Contra la gente | Entre copias | En conjunto |
|---|---:|---:|---:|
| Enseñarle la mano sin el ante, sin calcular nada: seis mesas, de 3 a 6 jugadores y de 15 a 40 ciegas | +2.9 (±1.3) | +2.6 (±1.5) | **+2.7 (±1.0)** |
| Calcular además la última carta: tres mesas, 294 finales, contando todas las manos que podía tener el otro | +8.3 (±4.2) | +1.6 (±3.2) | **+4.0 (±2.6)** |

Son ciegas por cada 100 manos. Ninguna mesa pierde con claridad. Con 75 ciegas se probó una forma casi igual
que la de la primera fila y no se nota: +0.9 (±4.2) y +0.2 (±5.0). «Como si no lo hubiera» en toda la mano da
lo mismo, +2.8 (±1.1), y «en el bote, pero de nadie» en toda la mano, menos: +1.0 (±1.2). En la segunda, un
primer intento que contaba solo la mano que le tocó al otro no decía nada: −1.4 (±7.6) con 158 finales. Contar
el bote sin el ante es quitarle a un final de 20 ciegas menos de una, y el módulo oficial acepta los mismos
finales con ante que sin él.

**Con antes grandes gana todavía más,** en la primera fila y con seis jugadores de 40 ciegas: con uno de media
ciega, +4.6 (±3.9) contra la gente y +10.7 (±5.8) entre copias; con uno de una ciega, +12.9 (±4.5) y +23.6
(±5.8). Aun así entra en menos manos de las que debería.

**Con pocas fichas también gana más, y cuando quedan dos no cambia casi nada.** Se midió después de ponerlo, con
0.15 ciegas por persona, y en ninguna mesa pierde con claridad:

| Mesa | Contra la gente | Entre copias |
|---|---:|---:|
| 6 jugadores, 8 ciegas | +4.5 (±1.0) | +5.4 (±1.5) |
| 4 jugadores, 8 ciegas | +3.7 (±0.9) | +2.3 (±1.1) |
| 3 jugadores, 10 ciegas | +1.1 (±0.7) | +0.3 (±0.9) |
| 2 jugadores, 15 ciegas | +0.1 (±1.1) | +0.1 (±1.4) |
| 2 jugadores, 40 ciegas | +1.0 (±2.1) | −0.3 (±2.8) |
| 2 jugadores, 75 ciegas | +3.0 (±3.2) | +2.8 (±4.8) |

**Con la versión 3** (`mezcla-2-26`, la que lleva el programa desde el 2 de enero de 2027) el arreglo se queda.
Tampoco ha visto un ante, y al verlo también se retira de más, aunque menos que la 2. Con seis jugadores, 75
ciegas y 106 manos medianas y buenas, el que reparte, si todos se retiran antes, suelta el 14 % sin ante y el 23 %
viendo uno de 0.15 ciegas; la versión 2, el 17 % y el 31 %. Lo que gana el arreglo no se ha vuelto a medir con ella.

**Para la próxima red:** que la mitad de las mesas de entrenamiento lleven ante, de 0.1 a 1 ciega por
persona. Entonces esto sobra.

**El simulador ya sabe (27-12-2026):** `train --ante-share 0.5` hace eso, y `--ante X` mide en mesas con ante
(`docs/continuar.md`, sección 5.3, «Más tipos de mesa»). La primera red que lo aprende es la de la liga. La red
aparte para las partidas sin torneo empezó antes y no lo lleva. Si el arreglo sobra lo dirá la misma medida de
arriba, con la red nueva y las mismas cartas: con el arreglo y sin él. La memoria del bot (`poker-policy`) ya
descuenta el ante para saber quién va con todo. Al bot oficial de `local/` nadie le dice cuánto es, así que ahí
sigue como estaba.

## Paso 0. Comprobar que aquí sale lo mismo (10 minutos)

```bash
source scripts/training-linux.sh; E=entrenamiento
python training/tools/cross_table.py --seats 4 --cash --tournaments 4000 \
  --bot "v2=$E/autojuego-promedio/checkpoint.pt" --bot "app=$E/bot/checkpoint.pt" \
  --rival "alumna=$E/rival-con-alumna/snapshots/000288.pt" \
  --rival "bot-2=$E/rival-bot-2/snapshots/000288.pt"
```

**Sigue si** `alumna` le gana a `v2` de 45 a 105 ciegas por cada 100 manos, y `bot-2` a `app`, de 250 a
370. Si no, una de las dos medidas está mal: para y dilo.

**Hecho el 27 de diciembre, y cuadra: se sigue.** Con 4,000 sesiones de 100 manos, cuatro jugadores y
100 ciegas:

| Rival | A `autojuego-promedio` | A la red de la app | La otra medida |
|---|---:|---:|---:|
| `rival-con-alumna` | **+76.8 (±5.6)** | +133.5 (±5.7) | +75 (±13) |
| `rival-bot-2` | **+209.0 (±7.4)** | **+305.9 (±7.6)** | +308 (±20), a la de la app |

El agujero de `autojuego-promedio` es mayor de lo que dice la primera tabla: quien más le gana no es
`rival-con-alumna`, sino `rival-bot-2`, que ni siquiera practicó contra ella.

## Cómo se hace aquí

Escrito antes de entrenar.

- **Las mesas** son las de `train --cash`, con el reparto del paso 1. Las de menos sillas llevan a los
  primeros de cada mesa de seis: siempre está quien aprende.
- **Las fichas nuevas valen en todas las manos** (`--random-start 1`), también para los dos rivales. Sin
  esa opción, tres de cada cuatro partidas serían de 100 ciegas justas, que es con lo que se mide.
- **El promedio también se hace sin torneo.** El encargo dice que solo cambia `training_lineups`, pero
  `distill.py` sentaba siempre a las versiones en torneos de seis: la red habría aprendido lo que hacen
  allí. Ahora las sienta donde se entrenaron.
- **Cuentan los dos rivales por separado,** en mesas de cuatro, de tres, de dos y de seis: son ocho
  cifras, y tienen que caber todas. Se miden con 10,000 sesiones cada una.
- **Lo que este examen no ve:** cada rival reparte sus 75.6 millones entre cuatro mesas distintas, así que
  en cada una practica menos que los de siempre en el torneo. Uno con más práctica ganaría más.
- **El tiempo:** el autojuego largo iba a 33,000 decisiones por segundo. A ese paso, 300 millones son dos
  horas y media, y cada rival, otra hora y cuarto.

## Paso 1. La red sin torneo (hora y media)

Una red aparte: es otro juego, y así no se estropea lo que la de siempre sabe del torneo.

- **Sale de `autojuego-promedio`,** la que menos pierde ahí, con el azar (0.012) y el ritmo (1.5e-4) de
  siempre. 300 millones de decisiones. Después se promedian sus 13 últimas versiones.
- **Todas las mesas, sin torneo** (`cash=True`), y más donde peor juega. De cada 100: 15 de seis, 15 de
  cinco, 25 de cuatro, 25 de tres y 20 de dos. En cada tamaño, 60 % ella sola, 20 % con sus versiones
  pasadas y 20 % con los estilos y los jugadores escritos de siempre. Solo cambia `training_lineups`.
- **Más fichas** (`bring_chips`). Hoy, o todos traen 100 ciegas, o cada uno de 10 a 250 por su cuenta, y
  así dos personas con más de 100 casi nunca se encuentran. De cada 100 manos:
  - 30, todos con las mismas, de 50 a 125 ciegas;
  - 30, todos con las mismas, de 125 a 300;
  - 40, cada uno las suyas, de 10 a 300, con dos personas de 100 o más.
- **Sin la alumna** en la última ronda: aprendió los finales del torneo de siempre.
- **Las entradas de la red no se tocan.** Las de fichas se acaban en 200 ciegas, las de fichas entre
  bote en 12 y las de la mesa entera en 450, y cambiarlas obligaría a cambiar la app y las copias en
  JavaScript. Las que van en logaritmos siguen subiendo. Si con esto no aprende, es lo siguiente.

## Paso 2. Medir (dos horas)

**Escrito antes de medir.** Dos rivales nuevos, con las semillas 2 y 3 y 75.6 millones cada uno, entrenan
contra ella sin torneo: `train --against X --seats 2,3,4,6 --cash`, con las mismas fichas que el paso 1.

**Vale si pasa las dos cosas:**

1. **Contra esos dos rivales, sin torneo y con 100 ciegas,** cada copia pierde como mucho la mitad de lo
   que cuesta no jugar ninguna mano. Es decir, el rival gana como mucho 56 con cuatro jugadores, 50 con
   tres, 37 con dos y 62 con seis.
2. **Es mejor que el remiendo.** Lo mide gratis la otra sesión, con 100 y con 250 ciegas: ella sola entre
   tres redes con el remiendo gana, una red con el remiendo entre tres como ella pierde, los dos rivales
   nuevos le ganan menos que al remiendo, y a la gente que mira el tamaño le gana al menos lo mismo.

**Si no vale,** se anota y se dice en qué mesas falla. No se mueve ningún límite. Entonces lo siguiente es
llevar el remiendo al simulador, para que un rival practique contra él.

**Hecho el 27 de diciembre: no vale.** Lo que le gana cada rival a la red nueva, él solo entre copias de ella,
con 100 ciegas y 10,000 sesiones de 100 manos:

| Mesa | Límite | Rival de la semilla 2 | Rival de la semilla 3 |
|---|---:|---:|---:|
| 4 jugadores | 56 | **+118.8 (±5.4)** | **+118.3 (±5.3)** |
| 3 jugadores | 50 | **+218.1 (±5.9)** | **+157.7 (±5.5)** |
| 2 jugadores | 37 | **+446.1 (±5.6)** | **+466.9 (±5.3)** |
| 6 jugadores | 62 | +50.4 (±3.6) | +52.4 (±3.7) |

Falla en las mesas de cuatro, de tres y de dos; en la de seis cabe. No se ha movido ningún límite.

**Contra quien ya existía juega bien; contra quien practica contra ella, no.** Con 100 ciegas y 4,000 sesiones:

| Mesa | Ella sola entre `autojuego-promedio` | `autojuego-promedio` solo entre ellas | `rival-con-alumna` entre ellas | `rival-bot-2` entre ellas |
|---|---:|---:|---:|---:|
| 4 jugadores | +23.4 (±5.0) | −21.8 (±4.3) | −52.9 (±5.4) | −106.7 (±6.0) |
| 3 jugadores | +16.2 (±4.7) | −26.9 (±4.5) | −36.7 (±5.4) | −89.8 (±5.6) |
| 2 jugadores | −0.9 (±4.3) | −4.5 (±4.3) | +10.0 (±5.1) | −14.9 (±6.6) |
| 6 jugadores | +3.2 (±3.2) | −0.6 (±3.1) | −27.1 (±4.6) | −127.8 (±5.5) |

A las redes de antes les gana o les empata. En cambio, contra los dos rivales nuevos le habría ido igual o mejor
sin jugar ninguna mano: así ganarían 112 con cuatro jugadores, 100 con tres y 75 con dos.

**De qué viven esos rivales.** Con dos jugadores, en 20,000 manos con el programa de JavaScript: contra ellos la
red entra en el 99.6 % de las manos y paga el 88 % de las subidas. En el flop y en el turn apuesta casi dos de cada
tres veces que podría pasar. En la última ronda va con todo el 24 % de las veces que podría pasar, y se retira 9 de
cada 10 veces ante una apuesta de más de medio bote. Al rival le basta con apostar fuerte al final y con pagarle
cuando ella va con todo. Contra sí misma juega de otra forma, así que nunca vio que eso le costaba dinero.

**La memoria es solo una parte.** En sesiones de una mano, sin nada que recordar de nadie, el rival aún gana 343
(±30); en las de 100 manos, 486 (±37).

**Calcular la última carta le quita una parte, y no basta.** Con dos jugadores, 400 finales contra cada rival y el
plan de la versión 2, que copia también a la gente real: el de la semilla 2 deja de ganar 182 (±27) de 468, y el de
la semilla 3, 211 (±35) de 487. Les quedarían unas 280, y el límite era 37. Con tres, cuatro y seis no se ha medido.

**Comparada con el remiendo,** que es lo que pide el punto 2, con 100 ciegas y 4,000 sesiones:

| Mesa | Ella sola entre redes con el remiendo | Una con el remiendo entre redes como ella | Su rival de la semilla 2 contra el remiendo | El de la semilla 3 |
|---|---:|---:|---:|---:|
| 4 jugadores | +9.6 (±4.0) | −5.1 (±3.8) | −54.1 (±9.7) | −57.7 (±9.8) |
| 3 jugadores | +15.2 (±4.2) | −12.3 (±4.0) | −91.3 (±9.7) | −55.8 (±9.0) |
| 2 jugadores | +5.8 (±4.4) | −0.5 (±4.4) | −272.1 (±9.6) | −292.6 (±9.1) |
| 6 jugadores | +3.1 (±3.3) | −1.4 (±3.2) | −44.1 (±4.9) | −26.4 (±5.1) |

Una contra otra gana ella, por poco. Pero sus dos rivales, que a ella le ganan, contra el remiendo pierden en todas
las mesas. Ellos no practicaron contra él, así que esto no dice cuánto aguanta: para eso es el rival del apartado
siguiente.

Con 250 ciegas y cuatro jugadores, 1,200 sesiones con el programa de JavaScript, sale lo mismo y más claro. Ella
sola entre redes con el remiendo gana 17 (±16), y una con el remiendo entre redes como ella pierde 13 (±14). Sus dos
rivales le ganan a ella 517 (±46) y 481 (±45), y contra el remiendo pierden 712 (±41) y 564 (±38).

La red y los dos rivales están en `entrenamiento/`: `promedio-sin-torneo`, `rival-sin-torneo-2` y
`rival-sin-torneo-3`.

## Si no vale: un rival contra el remiendo

**Escrito el 27 de diciembre, antes de entrenarlo.** El remiendo ya está en el simulador, apagado
(`crates/poker-sim/src/deep.rs`), y hace lo mismo que `escritorio/nucleo/hondo.mjs`: en 20,000 manos al azar con
muchas fichas le enseña a la red las mismas 546 entradas y le deja las mismas jugadas. Las cifras también salen:
con cuatro jugadores y 100 ciegas, 4,000 sesiones, a `autojuego-promedio` con el remiendo `rival-bot-2` le gana
+6 (±7), y `rival-con-alumna`, −29 (±5).

```bash
bash entrenamiento/rival.sh entrenamiento/autojuego-promedio/checkpoint.pt ~/ejecuciones/rival-remiendo-2 \
  2 7.56e7 --target-deep-patch --seats 2,3,4,6 --cash --random-start 1
```

- **Es el mismo examen que el de la red:** semilla 2, 75.6 millones, las mismas mesas y las mismas fichas. Se mide
  con 100 ciegas y 10,000 sesiones en cada mesa, y con los mismos límites: 56 con cuatro jugadores, 50 con tres,
  37 con dos y 62 con seis.
- **Si caben las cuatro cifras,** hace falta la semilla 3, como con la red, y si con ella también caben, para
  jugar sin torneo basta con el remiendo.
- **Si no caben,** no hace falta la semilla 3. Se escribe en cada mesa cuánto le gana este rival al remiendo y
  cuánto el suyo a la red nueva: dice cuál de los dos pierde menos con quien practicó contra él. No decide nada
  más: dónde se usa cada uno es el paso 3.
- **Lo que no ve:** practica contra la red sola. El programa calcula además la última carta en las manos de
  menos de 75 ciegas.

**Hecho el 27 de diciembre: el remiendo tampoco basta.** Lo que gana quien practicó contra cada uno, él solo entre
copias suyas, con 100 ciegas y 10,000 sesiones:

| Mesa | Límite | Al remiendo | A la red nueva (semillas 2 y 3) |
|---|---:|---:|---:|
| 4 jugadores | 56 | **+232.8 (±5.2)** | +118.8 (±5.4) y +118.3 (±5.3) |
| 3 jugadores | 50 | **+234.9 (±5.4)** | +218.1 (±5.9) y +157.7 (±5.5) |
| 2 jugadores | 37 | **+121.0 (±4.4)** | +446.1 (±5.6) y +466.9 (±5.3) |
| 6 jugadores | 62 | +27.6 (±2.3) | +50.4 (±3.6) y +52.4 (±3.7) |

- **Falla con cuatro, con tres y con dos jugadores; con seis cabe.** No hace falta la semilla 3.
- **Quién pierde menos con quien lo estudió:** con dos y con seis jugadores, el remiendo; con cuatro, la red nueva;
  con tres, también ella, por menos.
- **Contra quien no lo estudió, el remiendo aguanta en todas las mesas:** los rivales de antes y los de la red nueva
  pierden contra él, o empatan. Las cifras de la tabla son lo que se le puede sacar practicando 75.6 millones de
  decisiones solo contra él, no lo que le saca una persona.
- Con dos, con tres y con cuatro jugadores, a los dos les iría mejor sin jugar ninguna mano: así el rival ganaría 75,
  100 y 112. En esas mesas, ninguno de los dos está hecho para quien los estudie.

**De qué vive ese rival.** Con cuatro jugadores y el programa de JavaScript, en 24,000 manos, le gana 234 (±34) al
remiendo: lo mismo que en el simulador. Entra en el 91 % de las manos y, si puede pasar, casi siempre pasa: el 90 %
de las veces en el flop y el 84 % en el turn. Espera a que el bot apueste, que lo hace el 37 % de las veces, y le
sube: a una apuesta de hasta medio bote, el 36 % en el flop y el 39 % en el turn. El bot se retira demasiado. Ante
una apuesta de medio bote o menos se va el 44 % de las veces en el flop, el 42 % en el turn y el 40 % en la última
ronda; ante una de hasta un bote, el 64, el 57 y el 65 %. Apostar medio bote con cualquier cosa sale a cuenta si el
otro se va más del 33 %, y un bote, más del 50 %. En la última ronda el rival va con todo en el 19 % de las manos y
el bot le paga una de cada diez: de ahí salen solo 24 de las 234, porque cuando le paga pierde mucho. Por dónde
acaba la mano: en la última ronda gana 133, en el turn 65, en el flop 32 y antes del flop 4.

**Calcular ahí la última carta, tal como está, no (27 de diciembre).** El rival cobra en la última ronda, y parecía lo
natural. Pero la cuenta supone que los dos llegaron jugando como la red en una mano que no conoce, y con una pareja de
reyes va con todo por 7 botes con 100 ciegas y por 17 con 250: a quien espere una mano buena le regala todas sus
fichas. Usarla solo para decidir cuántas veces se retira ante una apuesta sí ayuda, entre 75 y 150 ciegas. Lo que gana
de más, en ciegas por cada 100 manos: contra `rival-remiendo-2`, +51 (±44) con cuatro jugadores y +92 (±61) con dos;
contra los demás rivales y la gente, 8 mesas de media, +16 (±15). No está puesto en el programa. Lo que haría falta es
que esa cuenta supiera cómo juega de verdad el programa las rondas de antes (`deep.rs`).

## La mesa llena: sin torneo, con tres, cuatro o cinco

**Escrito el 27 de diciembre, antes de entrenar a su rival.** Sin torneo, una mesa de tres, cuatro o cinco es la de
seis donde los primeros ya se retiraron: solo faltan las cartas que habrían tenido. La red practicó sobre todo con
seis; con menos, casi siempre con los premios cerca, y por eso se retira de más. Aquí se le enseña la mano con los
asientos que faltan, ya retirados, y ve exactamente las mismas 546 entradas que en esa mesa de seis. No hay que
entrenar nada. Con dos no se puede, porque la ciega pequeña la pone el botón, y en torneo tampoco: cambian los premios.
Está en la rama `claude/mesa-llena` (`escritorio/nucleo/llena.mjs`), sin fusionar.

Medido con el programa de JavaScript, sin torneo, en ciegas por cada 100 manos. Primero, lo que le gana cada rival:

| Rival | Mesa | Como ahora | Mesa llena |
|---|---|---:|---:|
| `rival-remiendo-2` | 4 jugadores, 100 ciegas | +235 (±42) | **+13 (±27)** |
| `rival-remiendo-2` | 3 jugadores, 100 ciegas | +220 (±37) | **−58 (±45)** |
| `rival-remiendo-2` | 5 jugadores, 100 ciegas | +48 (±20) | +13 (±26) |
| `rival-remiendo-2` | 4 y 3 jugadores, 40 ciegas | +69 (±21) y +61 (±18) | +41 (±24) y +42 (±25) |
| `rival-bot-2` | 4 jugadores, 100 ciegas | 0 (±10) | −37 (±22) |
| `rival-con-alumna` | 4 jugadores, 100 ciegas | −28 (±11) | −71 (±32) |
| `rival-sin-torneo-2` y `-3` | 4 jugadores, 100 ciegas | −53 y −47 | −56 (±38) y −60 (±39) |

Y lo que ella le gana de más a la gente medida, y a la que mira el tamaño, con las mismas cartas:

| Mesa | 40 ciegas | 75 ciegas | 100 ciegas |
|---|---:|---:|---:|
| 3 jugadores | −2 (±9) y −2 (±8) | −18 (±13) | −13 (±11) y −13 (±10) |
| 4 jugadores | +6 (±9) y +8 (±8) | −48 (±14) y −25 (±13) | −23 (±14) y −21 (±13) |
| 5 jugadores | +6 (±9) y +4 (±9) | −18 (±12) | −9 (±11) y −15 (±11) |

**A la gente le gana menos, así que no será lo normal:** solo jugaría así cuando el dueño diga que en la mesa hay
jugadores muy buenos. Y ningún rival de los guardados practicó contra ella: falta uno que lo haga.

**La regla.** Se entrena un rival solo contra ella, igual que `rival-remiendo-2` para poder compararlos: semilla 2,
75.6 millones, `--seats 2,3,4,6 --cash --random-start 1`, con el remiendo y la mesa llena. Se mide con 100 ciegas y
10,000 sesiones. Se usa en la mesa donde le gane como mucho la mitad que `rival-remiendo-2` a lo de ahora: **116 o
menos con cuatro jugadores y 117 o menos con tres.** Donde gane más, no se usa.

**Cómo está hecha.** Los asientos quedan así: ciega pequeña, ciega grande, los que faltan (ya retirados, con tantas
fichas como el de en medio y sin nada en la memoria), y al final los demás, con el botón el último. Primero se quita el
ante, luego se llena la mesa y después va el remiendo de las manos hondas. Está escrita dos veces: en `llena.mjs` y en
`crates/poker-sim/src/full.rs`, para medir y entrenar, y una prueba compara las dos en 200 manos. Aquí está apagada, y
se pide con `train --target-full-table` y con `cross_table.py --full-table`.

**Comprobado aquí, con la de Rust** (100 ciegas, 10,000 sesiones de 100 manos):

| Lo que gana, él solo | Mesa | Como ahora | Con la mesa llena |
|---|---|---:|---:|
| `rival-remiendo-2` | 4 jugadores | 228.4 (±5.2) | 8.5 (±4.8) |
| | 3 jugadores | 235.7 (±5.4) | −26.4 (±5.4) |
| | 5 jugadores | 50.7 (±3.3) | 12.2 (±3.1) |
| `rival-con-alumna` | 4 jugadores | −24.2 (±3.3) | −71.0 (±3.2) |
| | 3 jugadores | −40.8 (±3.4) | −59.5 (±3.3) |
| | 5 jugadores | −31.7 (±3.0) | −45.6 (±2.9) |

Sale lo mismo que en la otra máquina.

**Su rival, hecho el 27 de diciembre: vale con cuatro jugadores y no con tres.** `rival-llena-2` practicó 75.6 millones de
decisiones solo contra ella. Lo que gana, él solo, con 100 ciegas y 10,000 sesiones:

| Mesa | Su propio rival a lo de ahora | Su propio rival a la mesa llena | Límite | |
|---|---:|---:|---:|---|
| 4 jugadores | 232.8 (±5.2) | **108.3 (±4.1)** | 116 | se puede usar |
| 3 jugadores | 234.9 (±5.4) | **157.9 (±4.6)** | 117 | no se usa |
| 5 jugadores, donde ninguno practicó | 50.7 (±3.3) | 72.4 (±3.8) | | no mejora |

- **Con cuatro cumple por poco,** y sigue saliendo caro: no jugar ninguna mano costaría 112. Y este rival repartió su
  práctica entre cuatro mesas: uno que solo juegue en las de cuatro le ganará más.
- **A la gente le gana menos,** así que sigue siendo solo para cuando el dueño diga que en la mesa hay jugadores muy
  buenos. Ponerla en su programa necesita su permiso.
- **Con dos y con seis** juega contra lo de ahora, y le gana 132.5 (±4.8) y 60.3 (±3.2). Con seis, `rival-remiendo-2`
  ganaba 28: para este, las mesas de tres, de cuatro y de seis son casi la misma, así que practicó tres veces más en ella.

## Qué premios decirle a la red cuando quedan dos (27 de diciembre)

Cuando quedan dos jugadores, la red siempre ha visto dos premios: en los torneos donde aprendió cobran los dos. Sin
torneo, o si solo cobra el primero, el programa del dueño le dice que hay uno (`leerPremios` en `escritorio/nucleo.mjs`
devuelve `[600]`), y eso no lo había visto nunca. Con dos jugadores las fichas valen lo mismo de las dos maneras, así que
se puede elegir. En el simulador se juega con dos premios: **las cifras de dos jugadores sin torneo de este documento son
de una red a la que se le dicen dos, y el programa le dice uno.**

Se han comparado con las mismas cartas y la misma gente: `autojuego-promedio` con el remiendo, y todo lo demás igual. Lo
que cambia si se le dicen dos premios en vez de uno:

| Contra quién | Dos jugadores sin torneo, 100 ciegas | Torneo de cuatro, 5,000 fichas, cobra uno |
|---|---:|---:|
| | en ciegas por cada 100 manos | en % de una entrada |
| Lo que deja de ganar `rival-remiendo-2` | 35.0 (±5.2), de 155.8 | 9.1 (±2.3), de 99.5 |
| `rival-bot-2` | 37.8 (±4.4), de 15.6 | 6.6 (±2.4), de 13.4 |
| `rival-promedio-25` | 14.5 (±3.2), de −21.8 | 5.6 (±2.4), de 11.2 |
| `rival-con-alumna` | 12.5 (±3.1), de 2.1 | 8.0 (±2.2), de 3.5 |
| `rival-autojuego-promedio` | 129.0 (±6.0), de −38.6 | 10.9 (±2.2), de 4.5 |
| Lo que el bot gana de más a la gente | +2.2 (±0.5), de media | |
| · quienes aprietan: cambia y líder que aprieta | +36.4 (±3.7) y +34.0 (±4.1) | |
| · los otros dieciséis | −1.9 (±0.5), de media | |
| · gente real | +5.3 (±2.4) | −6.9 (±2.8), de 93.4 |
| · las nueve, sentadas juntas | | −7.7 (±2.6), de 113.6 |
| · las seis del examen, sentadas juntas | | −3.5 (±2.5), de 95.4 |
| · desconocidos típicos y flexibles | −0.1 (±2.2) y +1.5 (±2.1) | −3.6 (±2.3) y −0.8 (±2.6) |

Son 4,000 sesiones de 100 manos y 10,000 torneos contra cada uno. Una contra la otra empatan en las dos mesas.

- **Sin torneo y con dos jugadores, mejor dos premios.** Todos los rivales que han practicado le sacan bastante menos, y a
  la gente le gana algo más: mucho más a quien aprieta y un poco menos a los demás.
- **En el torneo donde solo cobra uno depende de quién juegue.** A los rivales entrenados les quita de 6 a 11 puntos, y
  a la gente le gana de 1 a 8 menos. Para la gente, mejor como está; con jugadores muy buenos, dos.
- **Con tres o más jugadores no se puede elegir:** sin torneo hay que decirle uno, aunque al entrenar tampoco lo vio. De
  esas mesas trata la mesa llena.

Cambiarlo en el programa es de la sesión principal, con el permiso del dueño. Aquí solo se ha medido, con una copia del
simulador: no hay ninguna opción para pedirlo.

## Paso 3. Dónde se usa

En el programa del dueño (`escritorio/`), con su permiso: juega siempre que no haya torneo. En los
torneos, las manos que empiecen con más de 75 ciegas serán de la que mejor mida. Lo escribe la otra
sesión cuando esté la red. En la app no hace falta: sus torneos empiezan con 75.

**Lo que faltaba medir de `promedio-sin-torneo` (paso 2, punto 2; 27 de diciembre).** Todo sin torneo, en sesiones
de 100 manos y en ciegas por cada 100 manos:

- **Los dos rivales que practicaron contra ella pierden contra el remiendo** en todas las mesas. Con 100 ciegas:
  −109 y −92 con dos jugadores, −80 y −21 con tres, −53 y −47 con cuatro, −36 y −40 con seis (márgenes de 20 a
  49). Con 250 pierden de 584 a 829. A ella le ganan aquí lo mismo que en la otra máquina: 522 (±29), 218 (±31),
  135 (±27) y 41 (±16).
- **Entre ellas empatan.** La nueva sola entre copias con el remiendo gana 9 (±16) con cuatro jugadores y 4 (±13)
  con dos; la del remiendo sola entre copias de la nueva, −4 (±14) y +23 (±13).
- **A la gente, según la mesa.** Las dos juegan las mismas manos contra las mismas personas. Esto es lo que la nueva
  gana de más que el remiendo; «mira el tamaño» es quien paga menos cuanto más le apuestan:

| Mesa | Gente medida | Gente que mira el tamaño |
|---|---:|---:|
| 6 jugadores, 40 ciegas | +9 (±9) | +10 (±9) |
| 6 jugadores, 75 ciegas | +36 (±15) | +36 (±15) |
| 6 jugadores, 100 ciegas | +33 (±13) | +16 (±13) |
| 6 jugadores, 250 ciegas | +117 (±29) | +57 (±26) |
| 5 jugadores, 100 ciegas | +5 (±12) | +1 (±12) |
| 5 jugadores, 250 ciegas | +54 (±23) | +22 (±22) |
| 4 jugadores, 100 ciegas | −25 (±18) | −26 (±17) |
| 4 jugadores, 250 ciegas | −5 (±36) | −47 (±32) |
| 3 jugadores, 100 ciegas | −14 (±16) | −20 (±15) |
| 2 jugadores, 100 ciegas | +41 (±13) | +12 (±12) |
| 2 jugadores, 250 ciegas | +120 (±23) | +25 (±18) |

Las filas de seis y de cinco son de una segunda tanda, con cartas nuevas: en la primera las de seis ya salían bien.

**Con seis jugadores puede valer.** Es la única mesa donde cabe en su examen (50 y 52, con un límite de 62), y donde
le gana más a la gente con cualquier cantidad de fichas. Con dos también le gana más, pero quien practica contra ella
le saca más de 440: ahí no.

**La regla, escrita antes de medir más.** Sus dos rivales practicaron en mesas de 2, 3, 4 y 6. Falta uno que
practique solo en las de seis: semilla 4, 75.6 millones, `--seats 6 --cash --random-start 1`. Se mide como los
otros, con 100 ciegas y 10,000 sesiones.

- **Si gana 62 o menos,** en el programa, sin torneo y con seis personas con fichas, juega la red nueva. En las demás
  mesas sigue lo de ahora. Antes de ponerla hace falta el permiso del dueño.
- **Si gana más,** no se usa en ninguna mesa.

**Hecho el 27 de diciembre: gana 150.1 (±5.4), así que no se usa en ninguna mesa.** El límite era 62, y ni jugar ni
una mano sale tan caro: 125. Es casi el triple de lo que ganaban ahí los dos que practicaron también en otras mesas:
con las mismas decisiones, quien se dedica a una sola mesa aprende mucho más de ella. Está en
`entrenamiento/rival-sin-torneo-seis`.

**Ojo con las otras cifras de seis jugadores.** Los 28 (±2) que le gana `rival-remiendo-2` al remiendo también son de
un rival que repartió su práctica entre cuatro mesas. Es de esperar que uno que practique solo en las de seis le gane
más. No se ha medido, y hasta entonces no se puede decir que ahí el remiendo aguante mejor que la red. **Ya hay una
pista:** `rival-llena-2`, que practicó tres veces más en mesas que la red ve como de seis, le gana 60.3 (±3.2). El límite
es 62.

## De dónde sale

La idea y las medidas son de la sesión de la computadora del dueño. ChatGPT propuso el reparto de
jugadores y de fichas, las dos semillas y el límite por lo que cuesta no jugar: el primero que se
escribió, «la mitad que hoy», habría dado por bueno perder 146. También pidió ampliar las entradas de la
red: eso se deja para después.
