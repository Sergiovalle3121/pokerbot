# Versión del navegador

La mesa de PokerLab dentro de una página web, sin instalar nada: el motor, la vista de la
mesa y el bot entrenado se compilan a WebAssembly y corren en un *Web Worker* del propio
navegador. Las reglas salen de `crates/` y la interfaz de `app/`; aquí solo está lo que hace
falta para unirlas sin servidor.

## Construirla

En Linux, con Rust, Python 3 y los paquetes de `npm ci` ya instalados:

```bash
bash browser/build.sh             # con models/sng6_selfplay_v1
bash browser/build.sh otro_bot    # con models/otro_bot
```

Deja cinco archivos en `browser/site/`: `index.html`, `index.css`, `page.js`, `worker.js` y
`engine.wasm`, que lleva al bot dentro. Son archivos estáticos: los puede servir cualquier
página web, y ninguno guarda rutas del equipo donde se construyeron. La primera vez, si a
Rust le falta la biblioteca para WebAssembly, la instala con `rustup`.

Para verla en el mismo equipo hay que servirla, porque abrir `index.html` como archivo no
funciona. Con esta orden queda en `http://127.0.0.1:8000`:

```bash
python3 -m http.server --bind 127.0.0.1 --directory browser/site 8000
```

Para cambiar de bot basta con su nombre. El hash, la identidad, la etiqueta y los resultados
que enseña la página salen de `<modelo>.manifest.json` y `<modelo>.evaluation.json`, igual que
en el motor de escritorio.

## Cómo está hecha

- `prepare.py` escribe en `browser/generated/` todo lo que viene del resto del repositorio:
  los pesos del modelo ONNX, el código de `state.rs` y `api.rs` del servidor que también se
  usa aquí, y una copia de `app/` con los pocos textos que cambian. Si uno de esos archivos
  cambia y algo ya no encaja, se detiene y dice qué texto buscaba.
- `poker-web/` es el motor de la página. `policy.rs` calcula la red sin ONNX Runtime y tiene
  que decidir lo mismo que `policy_agent.rs` del servidor.
- `poker-eval/` compila las estadísticas de `crates/poker-eval` sin su base de datos.
- `page/engine.ts` ocupa el lugar de `app/engine.ts`: la misma interfaz, pero habla con el
  *worker* en vez de con el servidor.

Es un espacio de Cargo aparte, con su propio `Cargo.lock`, para no cambiar el del motor de
escritorio. Si cambian las dependencias de `crates/`, la construcción se detiene hasta que se
ponga al día con `cargo update --workspace`, ejecutado dentro de `browser/`.

## Probarla

Después de construirla:

```bash
source scripts/onnxruntime-linux.sh
cargo build --release -p poker-server
node --test "browser/tests/*.test.mjs"
```

- `server.test.mjs` arranca el motor de escritorio en un puerto libre, juega los mismos 60
  torneos en los dos y exige que cada respuesta sea idéntica. También compara la prueba
  rápida y los datos del modelo. Con `TOURNAMENTS=240` delante juega más.
- `page.test.mjs` abre la página en Chromium, juega un torneo entero de dos personas, recarga
  a media partida y pasa la prueba rápida. Falla con cualquier error de la página y con
  cualquier petición a otro sitio que no sea la de las letras.

Playwright no está en `package.json`: las sesiones en la nube ya lo traen instalado de forma
global, y la prueba lo carga con `createRequire("/opt/")("playwright")`.

`cargo fmt --check` y `cargo clippy --all-targets -- -D warnings` se ejecutan dentro de
`browser/`, también después de construirla.

## En qué se diferencia de la mesa de escritorio

- No guarda historiales ni permite descargarlos: no hay base de datos.
- Las cartas ocultas están en el mismo navegador que quien juega. La mesa no las enseña, pero
  quien sepa usar las herramientas de desarrollo podría leerlas. Sirve para jugar, no para
  demostrar un resultado.
- La partida se guarda en `localStorage`, como la semilla y las jugadas, y al recargar se
  vuelve a jugar hasta donde estaba. Eso solo funciona con el mismo bot y las mismas reglas:
  si cambian, la página pide empezar otra. Cambiar solo `app/` no corta ninguna partida.
- Una vez abierta se puede jugar sin conexión; solo la prueba rápida la necesita otra vez,
  para arrancar un segundo *worker*. Lo único que pide a otro sitio son las letras de Google
  Fonts, y sin ellas usa las del equipo.
