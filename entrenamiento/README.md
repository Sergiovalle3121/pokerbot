# Entrenamiento

Lo necesario para seguir mejorando al bot desde donde se quedó. Para jugar no hace falta:
el bot que juega está en `models/`. Cómo se usa: `docs/continuar.md`.

| Carpeta | Qué es | Decisiones | Resultado medido |
|---|---|---:|---|
| `bot/` | El bot de la aplicación, con 23 versiones anteriores de sí mismo | 503.1 M | +163.6 % en el protocolo congelado |
| `rival-1/` | Copia del bot que entrenó 30 minutos solo contra él | +37.8 M | Gana +34.0 % ±1.6 entre cinco copias del bot |
| `experimento-721m/` | El bot con 218 M de decisiones más, contra versiones de sí mismo y de `rival-1`. No quedó mejor, así que no se usa | 721.5 M | Le gana a `rival-1` (+9.7 % ±3.0) y empata con el bot |
| `rival-2/` | Copia de `experimento-721m` que entrenó 30 minutos solo contra él | +34.4 M | Gana +37.8 % ±1.7 entre cinco copias de `experimento-721m` |

Los porcentajes son la ganancia por torneo respecto a la entrada, con su margen de 95 %.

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
