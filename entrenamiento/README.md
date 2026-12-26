# Entrenamiento

Lo necesario para seguir mejorando al bot desde donde se quedó. Para jugar no hace falta:
el bot que juega está en `models/`. Cómo se usa: `docs/continuar.md`.

| Carpeta | Qué es | Decisiones | Resultado medido |
|---|---|---:|---|
| `bot/` | El bot de la aplicación, con 23 versiones anteriores de sí mismo | 503.1 M | +163.7 % en el protocolo congelado, con la regla de los ausentes (sin ella, +163.6 %) |
| `promedio/` | Una red que juega como el promedio de esas 23 versiones. Aún no está en la app | 60 M para aprenderlas | Pierde un 4.0 % (±1.5) entre cinco copias del bot, en 40,000 torneos, pero es más difícil de explotar: 11.4 en la medida principal, frente a 19.2 |
| `promedio-temprano/` | Como `promedio`, pero imita solo las 12 versiones más antiguas (de la 001000 a la 001440) | 60 M para aprenderlas | **Más difícil de explotar en la última ronda** que `promedio`: jugándola perfecto se le ganarían 17.2 (±0.6) ciegas por cada 100 manos, frente a 20.1 (±0.5). En la partida entera la diferencia cabe en el ruido: de los rivales guardados, el que más le gana es `rival-promedio`, 12.8 (±1.6), y a `promedio` le gana 13.8 (±1.7); los ocho, de media, 6.3 y 7.7. Falta un rival entrenado solo contra él. Entre cinco copias del bot pierde un 4.5 % (±1.5) y 1.9 (±0.5) ciegas por cada 100 manos, en 40,012 torneos; medida otra vez, un 4.2 % (±1.5). Con el bot jugando por ella las manos que empiezan con 20 ciegas o menos pierde un 2.8 % (±1.0) en 80,024 torneos (1.8 % y 3.8 % con dos semillas): tampoco llega al 2 %. Al revés, el bot con ella en esas manos, pierde un 0.8 % (±1.5), con una sola semilla |
| `autojuego-largo/` | `promedio-temprano` después de jugar 160 M de decisiones más contra sí mismo y contra sus versiones anteriores, con el azar (0.012) y el ritmo (1.5e-4) fijos. Con sus 13 versiones nuevas en `snapshots/`, de la 002000 a la 002480 | 663.3 M | **Tiene un agujero que solo ve un rival nuevo:** el suyo le gana 24.1 ciegas por cada 100 manos, más que al bot (19.2). En lo demás es buena: jugando perfecto la última ronda, a su última versión se le ganarían 13.7 (±0.5) ciegas por cada 100 manos, frente a 17.2 (±0.6) de su base y 24.9 del bot. Entre cinco copias del bot pierde un 2.2 % (±1.0) y 1.1 (±0.4) ciegas por cada 100 manos, en 80,024 torneos (1.3 % y 3.0 % con dos semillas): por dos décimas no llega al límite del 2 %. Su base perdía un 4.5 %. De los ocho rivales guardados, el que más le gana es `rival-2`, 8.4 (±1.7), y los ocho, de media, 3.4 (a su base, 12.8 y 6.3) |
| `autojuego-promedio/` | Como `promedio-temprano`, pero imita las 13 versiones nuevas de `autojuego-largo` (de la 002000 a la 002480) | 60 M para aprenderlas | **Parecía la más difícil de explotar, y `rival-autojuego-largo` le gana 16.3 (±2.2) ciegas por cada 100 manos.** De los otros ocho rivales guardados, el que más le gana es `rival-promedio-v2`, 6.5 (±1.5) ciegas por cada 100 manos, y los ocho, de media, 4.0; a su base, 12.8 y 6.3, y a `promedio`, 13.8 y 7.7. Jugando perfecto la última ronda se le ganarían 13.0 (±0.5). Entre cinco copias del bot pierde un 3.2 % (±1.0) y 1.1 (±0.4) ciegas por cada 100 manos, en 80,024 torneos (3.0 % y 3.3 % con dos semillas): no pasa el límite del 2 %. Un rival nuevo, entrenado solo contra ella, le gana 8.3; a `promedio`, 11.4, y al bot, 19.2 |
| `alumna/` | Una red que imita el cálculo de la última ronda: `autojuego-largo` después de aprender 9,910 finales calculados. Juega solo esa ronda contra uno solo; el resto de la mano, otra red. Sirve para entrenar rivales contra el bot que calcula, que directamente tardarían de 19 a 99 horas (`docs/encargo-rival-con-alumna.md`) | 9,910 finales | **Vale para entrenar y medir, no para la app.** Con ella en la última ronda, lo que se le ganaría ahí a `autojuego-promedio` baja de 13.0 a 6.6 (±0.3) ciegas por cada 100 manos, y `rival-autojuego-largo` pasa de ganarle 16.3 (±2.2) a perder 15.0 (±4.3). Contra copias que siguen igual pierde 1.1 (±0.3). Medido con otro simulador, en la computadora del dueño: falta repetirlo en la nube y entrenar un rival que la conozca |
| `autojuego-largo` con 40 M más, de dos formas (no se guardan) | Dos copias de `autojuego-largo` que siguieron igual que ella. Contra una de las dos, los estilos al azar se retiraban tras el flop tanto como la gente: el 44 % de las veces ante medio bote, y no el 16 % | 703.4 M | **Ninguna sirve.** Jugando perfecto la última ronda se le ganan 17.6 (±0.6) ciegas por cada 100 manos a la que siguió como siempre y 16.6 (±0.6) a la de los estilos nuevos; antes, 13.7 (±0.5). A la gente inventada le ganan un +86.5 % y un +89.7 % por entrada, y antes un +89.0 % (cada diferencia, ±2.1). Hacían falta 5 puntos más y empeorar menos de 1. **40 millones más con la misma receta pueden empeorar una versión:** una sola no dice si el entrenamiento avanza |
| `rival-autojuego-promedio/` | Copia de `autojuego-promedio` que entrenó solo contra él, semilla 2 | +37.8 M | Gana 8.3 ciegas por cada 100 manos (10.4 al final), frente a las 11.4 (14.7) que se le ganan a `promedio` y las 19.2 (22.9) del bot con la misma semilla. Con más de 50 ciegas gana 14.6 (±1.4); con 25 o menos, nada. Terminado, y en 10,000 torneos cada uno, le gana 9.6 (±1.5) a su propio objetivo, 10.1 (±1.5) a `autojuego-largo`, 5.9 (±1.6) a `promedio` y 4.7 (±1.6) al bot |
| `rival-autojuego-largo/` | Copia de la última versión de `autojuego-largo` que entrenó solo contra ella, semilla 2 | +37.8 M | Gana 24.1 ciegas por cada 100 manos (32.6 al final, y seguía subiendo): casi el triple que lo que le gana a `autojuego-promedio` su propio rival. Al promedio también le gana, 16.3 (±2.2) en 10,000 torneos. **A las redes de antes, no:** 3.3 (±2.2) a `promedio` y 1.6 (±2.2) al bot. Con más de 50 ciegas gana 40.0 (±1.7); de 25 a 50, 16.0 (±1.2), y con 10 o menos, nada |
| `rival-promedio/` | Copia de `promedio` que entrenó solo contra él | +37.8 M | Gana 11.4 ciegas por cada 100 manos |
| `promedio-regla/` | `promedio` después de aprender la regla de la última ronda (`distill --river-rule river_rule.v1 --rule-weight 10 --river-bets 0.25`). No quedó mejor, así que no se usa | 60 M para aprenderla | La fuga baja pero no se cierra: `rival-1` le sacaría +203 ±12 (a `promedio`, +283 ±13) y aún tira el 47 % de las manos que superan a entre el 80 y el 90 % (antes, el 80 %). 12.3 en la medida principal, frente a 11.4 |
| `rival-promedio-regla/` | Copia de `promedio-regla` que entrenó solo contra él | +37.8 M | Gana 12.3 ciegas por cada 100 manos |
| `rival-1/` | Copia del bot que entrenó 30 minutos solo contra él | +37.8 M | Gana 19.2 ciegas por cada 100 manos, un +34.0 % ±1.6 por torneo, entre cinco copias del bot |
| `rival-promedio-con-regla/` | Copia de `promedio` que entrenó solo contra él mientras él jugaba con la regla de la última ronda en su código (`rival.sh ... --target-river-rule river_rule.v1`) | +37.8 M | Gana 7.3 ciegas por cada 100 manos, frente a 11.4 sin la regla, con la misma semilla. **Parecía una mejora y no lo es:** `rival-promedio-v2` le gana 12.5 (±1.1) a ese mismo `promedio` con la regla |
| `rival-promedio-con-regla-3/` | Otra copia de `promedio` que entrenó solo contra él jugando con la regla, con otra semilla (la 3) | +37.8 M | Gana 7.8 ciegas por cada 100 manos, frente a las 17.2 del bot con esa misma semilla. Tampoco vio lo que encontró `rival-promedio-v2`. Se paró una vez, tras la vuelta 40, y siguió en otra máquina; ninguna vuelta está repetida |
| `rival-promedio-v2/` | Copia de `promedio` que entrenó solo contra él jugando con la regla ampliada a apuestas de cualquier tamaño (`river_rule.v2`), semilla 2 | +37.8 M | Gana 15.1 ciegas por cada 100 manos: el doble que con la regla de hoy (7.3) y más que sin ninguna (11.4), con la misma semilla. Va por delante desde el principio (6.6 frente a 3.4 entre los 10 y los 20 millones). **La regla v2 queda descartada.** Terminado, y en 20,000 torneos cada uno, le gana 17.0 (±1.1) a `promedio` con v2, **12.5 (±1.1) con la regla de hoy** y 10.8 (±1.0) sin ninguna: es el que más le gana a `promedio` con la regla de hoy |
| `rival-bot-3/` | Otra copia del bot que entrenó solo contra él, con otra semilla (la 3) | +37.8 M | Gana 17.2 ciegas por cada 100 manos: la medida cambia unas 2 ciegas de una semilla a otra |
| `rival-bot-con-regla-3/` | Otra copia del bot que entrenó solo contra él mientras él jugaba con la regla de la última ronda (`river_rule.v1`), semilla 3 | +37.8 M | Gana 15.4 ciegas por cada 100 manos (17.3 al final), frente a 17.2 sin la regla (21.0 al final) con esa misma semilla: la diferencia cabe en el ruido de la medida. Al bot de la app la regla tampoco lo hace claramente más difícil de ganar |
| `experimento-721m/` | El bot con 218 M de decisiones más, contra versiones de sí mismo y de `rival-1`. No quedó mejor, así que no se usa | 721.5 M | Le gana a `rival-1` (+9.7 % ±3.0) y empata con el bot |
| `rival-2/` | Copia de `experimento-721m` que entrenó 30 minutos solo contra él | +34.4 M | Gana 25.3 ciegas por cada 100 manos, un +37.8 % ±1.7 por torneo, entre cinco copias de `experimento-721m` |

Los porcentajes son la ganancia por torneo respecto a la entrada, con su margen de 95 %. Las
ciegas por cada 100 manos son la medida principal, la que imprime `medida.py`: menos es mejor
para el bot que se mide.

- `checkpoint.pt`: todo lo necesario para seguir entrenando esa ejecución: la red que
  juega, el crítico, el promedio de pesos (lo que se exporta), los optimizadores y el avance.
- `snapshots/`: solo el promedio de pesos de cada versión, con su número de iteración.
  Basta para medirla o tenerla de rival.
- `run.json` es la configuración completa y `metrics.jsonl` tiene una línea por iteración.

## Guardar avances

La máquina de una sesión en la nube se borra. Lo entrenado se guarda en tu rama con un
comando, también con el entrenamiento en marcha:

```bash
bash entrenamiento/guardar.sh <carpeta de la ejecución> <nombre> "<mensaje del commit>"
```

- Los rivales y los experimentos descartados se guardan con `--ligero` al final: 3 MB en
  vez de 23. Lo que entra en Git ya no se puede quitar sin reescribir la historia.
- Cada carpeta tiene su línea en la tabla, con lo que midió, también si salió mal. Edita
  la tabla antes de guardar y sube en el mismo commit.
- Entrena siempre sobre una copia fuera del repositorio, nunca en esta carpeta.
