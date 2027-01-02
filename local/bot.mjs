// El bot entero en Node, sin instalar nada. Hacen falta este archivo, bot.wasm y los del modelo:
// el manifiesto y, a su lado o en la carpeta que se diga, la red y la gente que él nombre.
//
//   import { open } from './bot.mjs';
//   const bot = await open('local/version_3/version_3.manifest.json');
//   const { actions, chosen, used, milliseconds } = bot.decide({ observation, hands, seed: '7' });
//
// `observation` es lo que ve quien juega, tal cual lo da el motor; `hands`, las manos del torneo
// que ya acabaron, y `seed`, el número con el que se sortea la jugada, como texto.
import { readFile } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';

let wasm; // Se abre una sola vez, aunque haya varios bots.

/**
 * `path` es la ruta o la URL de un manifiesto, y `folder`, la de la carpeta donde está lo que él
 * nombra, acabada en una barra, si no es la suya.
 */
export async function open(path, folder = path) {
  const url = (from) => (from instanceof URL ? from : pathToFileURL(from));
  const manifest = await readFile(url(path));
  const about = JSON.parse(manifest);
  const people = about.river_plan?.copies?.people_file;
  const beside = (name) => readFile(new URL(encodeURIComponent(name), url(folder)));
  const files = [
    await beside(about.model_file),
    manifest,
    people ? await beside(people) : Buffer.alloc(0),
  ];
  wasm ??= readFile(new URL('bot.wasm', import.meta.url)).then(WebAssembly.compile);
  const compiled = await wasm;
  let failure = '';
  let engine;

  // Todo entra por el mismo sitio de su memoria, y sale como texto.
  const put = (content) => {
    const start = engine.reserve(content.length);
    new Uint8Array(engine.memory.buffer, start, content.length).set(content);
  };
  const take = (length) => {
    const answer = Buffer.from(engine.memory.buffer, engine.answered(), length).toString();
    const value = JSON.parse(answer);
    if (value.error !== undefined) throw new Error(value.error);
    return value;
  };
  const start = () => {
    const bot = {
      now: () => performance.now(),
      failed: (text, length) => {
        failure = Buffer.from(engine.memory.buffer, text, length).toString();
      },
    };
    engine = new WebAssembly.Instance(compiled, { bot }).exports;
    put(Buffer.concat(files));
    return take(engine.load(files[0].length, files[1].length));
  };

  return {
    ...start(),
    decide(question) {
      const ask = (asked) => {
        put(Buffer.from(JSON.stringify(asked)));
        return take(engine.decide());
      };
      try {
        return ask(question);
      } catch (error) {
        if (!(error instanceof WebAssembly.RuntimeError)) throw error;
        // El módulo no puede seguir después de un fallo así. Se abre otra vez, y esta jugada la
        // decide la red, sin calcular.
        const reason = failure || error.message;
        start();
        return { ...ask({ ...question, river_ms: 0 }), failed: reason };
      }
    },
  };
}
