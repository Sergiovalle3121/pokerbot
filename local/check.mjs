// Comprueba que el bot hace aquí lo mismo que donde se probó, y dice cuánto tarda.
//
//   node local/check.mjs [uno de cada cuántos] [ejemplos]
import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { open } from './bot.mjs';

const step = Number(process.argv[2] ?? 1);
const file = process.argv[3] ?? new URL('version_2/decisiones.json.gz', import.meta.url);
const bytes = readFileSync(file);
const examples = JSON.parse(bytes[0] === 0x1f ? gunzipSync(bytes) : bytes);
const NEAR = 1e-6;
const beside = (name) => new URL(name, import.meta.url);

let wrong = 0;
for (const mode of examples.modes) {
  // La red del bot de la app está en models/; las otras dos, al lado de sus manifiestos.
  const bot =
    mode === 'app'
      ? await open(beside('app/nuevo.manifest.json'), beside('../models/'))
      : await open(beside(`${mode === 'version_3' ? mode : 'version_2'}/${mode}.manifest.json`));
  const times = {};
  let far = 0;
  let count = 0;
  let place = 0;
  for (const { hands, decisions } of examples.tournaments) {
    for (const { observation, hands: after, seed, answers } of decisions) {
      if (place++ % step) continue;
      const expected = answers[mode];
      const answer = bot.decide({ observation, hands: hands.slice(0, after), seed });
      const each = answer.actions.map((play, at) =>
        Math.abs(play.probability - expected.actions[at].probability),
      );
      const worst = Math.max(...each);
      const same =
        !answer.failed &&
        answer.chosen === expected.chosen &&
        answer.used === expected.used &&
        answer.actions.length === expected.actions.length &&
        answer.actions.every((play, at) => play.amount_to === expected.actions[at].amount_to) &&
        worst <= NEAR;
      if (!same) {
        wrong += 1;
        console.error(`${mode}, mano ${observation.hand_number}:`, answer, expected);
      }
      far = Math.max(far, worst);
      count += 1;
      const worked = answer.river ? 'última ronda' : 'lo demás';
      (times[worked] ??= []).push(answer.milliseconds);
    }
  }
  console.log(`${mode}: ${count} decisiones; lo que más cambia una probabilidad, ${far}`);
  for (const [what, each] of Object.entries(times)) {
    each.sort((one, other) => one - other);
    const mean = each.reduce((sum, time) => sum + time, 0) / each.length;
    const slow = each[Math.floor(0.95 * (each.length - 1))];
    const all = [mean, slow, each.at(-1)].map((time) => `${time.toFixed(1)} ms`);
    console.log(`  ${what}, ${each.length}: ${all[0]} de media, ${all[1]} el 5 % más lento, ${all[2]} la que más`);
  }
}
if (wrong) {
  console.error(`${wrong} no son iguales`);
  process.exit(1);
}
console.log('Todas son iguales.');
