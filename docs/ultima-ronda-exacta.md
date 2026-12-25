# Cuánto se le puede ganar al bot en la última ronda, calculado exacto

Un rival entrenado tarda unos 40 minutos y solo da un mínimo: otro puede ganar más. En la última
ronda entre dos jugadores no hace falta entrenar a nadie. No salen más cartas, así que se le
pregunta a la red qué haría con cada mano en cada decisión posible y se calcula la mejor respuesta.

**C** son las ciegas por cada 100 manos que ganaría de más quien jugara perfecto en esas últimas
rondas contra cinco copias del bot. Menos es mejor. Quien responde solo sabe lo que sabría en la
mesa: sus dos cartas y cómo juega el bot. Le cuentan los premios del torneo.

## Resultados

Torneos entre seis copias iguales; de 1,600 a 4,000 finales sorteados en cada fila.

| Bot | Sin regla | Con la regla de hoy (v1) | Con la ampliada (v2) |
|---|---:|---:|---:|
| Versión 001000, con el azar del entrenamiento todavía alto | **18.5 ±0.6** | | |
| Versión 001440, cuando el azar baja de 0.0065 | 23.7 ±0.6 | | |
| El bot de la app | 24.9 ±0.6 | +0.3 ±0.2 | +2.7 ±0.3 |
| `promedio` | **20.1 ±0.5** | +0.7 ±0.2 | +2.8 ±0.3 |
| `promedio-temprano` | **17.2 ±0.6** | | |
| El bot de la app hasta el river y `promedio` en él | 22.2 ±0.6 | +0.8 ±0.2 | |
| La media de los pesos de las 23 versiones | 22.0 ±0.7 | +0.2 ±0.2 | |
| La media de los pesos de las 12 últimas | 25.9 ±0.7 | +0.6 ±0.2 | |

Las columnas de las reglas dicen cuánto cambia, en las mismas situaciones.

- **Ninguna regla ayuda.** Se esperaba lo contrario: que a `promedio` se le ganaran de 8 a 13 sin
  regla, de 4 a 8 con la de hoy y de 2 a 4 con la ampliada. Son 20.1, 20.8 y 22.9. Con la de hoy, `promedio` paga más, y entonces se le gana más
  apostándole con buenas manos (de 9.7 a 10.7) de lo que baja el resto (de 10.4 a 10.1).
- **La última ronda empeoró durante el entrenamiento:** +5.2 entre los 265 y los 381 millones de
  decisiones, y solo +1.2 desde ahí hasta el final. En ese tramo se le quitó azar, pero no está
  probado que sea la causa. La versión 001000 es mejor ahí que el bot y que `promedio`, que junta
  23 versiones.
- **Un rival entrenado se queda muy corto.** `rival-promedio-v2` le gana 10.8 a `promedio`. Si
  además jugara perfecto en la última ronda, sin cambiar nada antes, ganaría 31.7 (±1.1) más.
- **La fuga no está en un sitio.** De los 20.1 de `promedio`, 9.7 se ganan apostándole, 9.3
  respondiendo a sus apuestas y 1.1 a sus subidas. La mayor parte, con seis jugadores (14.3, el
  71 %) y con más de 50 ciegas (12.7, el 63 %). Por eso hay que calcular la ronda, no ponerle
  reglas: ya se calcula, y está medido en `docs/ultima-ronda-calculada.md`.

## Cómo repetirlo

```bash
source scripts/training-linux.sh
python -m pokerlab_training.selfplay.river entrenamiento/promedio/checkpoint.pt \
  --rule none --rule river_rule.v1 --rivers 1000 --most 4000 --margin 0.6 --json c.json
```

Tarda de 5 a 10 minutos con la máquina ocupada en otra cosa. `--against X` mide cuánto podría ganar
de más ese jugador contra cinco copias de `X`, y `--river-policy Y` pone otra red en la última ronda.

## Qué cuenta y qué no

- Solo las últimas rondas que empiezan con dos jugadores y fichas por detrás. No cuenta lo que se
  gana antes, ni que el bot recuerda a sus rivales.
- Quien responde usa todos los tamaños mientras haya menos de dos apuestas en la ronda; luego, solo
  ir con todo. El bot conserva todas sus jugadas. Lo que se queda fuera es el 0.03 % de las veces.
  Contra una persona C es un mínimo: ella puede apostar cualquier cantidad, y aquí solo hay ocho
  tamaños.
- No se le pregunta por las manos que casi nunca llegan ahí (menos de una entre un millón). Cambia
  C un 0.01 % y ahorra dos tercios del trabajo.

**Comprobaciones.** En 21,816 situaciones distintas, con las cartas que de verdad se repartieron, se
ganó lo calculado: al enseñar, 0.529 del bote previsto y 0.532 real (±0.006), y por cada punto que
se esperaba de más, 1.01 (±0.02). Con lo que ganó cada uno en la mano entera, 0.98 (±0.03). Las
pruebas de `crates/poker-sim/src/river.rs` y `training/tests/test_selfplay.py` tienen casos con la
respuesta conocida.
