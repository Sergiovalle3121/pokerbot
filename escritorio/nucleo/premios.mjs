// Cuánto valen las fichas en premios: la probabilidad de cada puesto según las fichas (ICM).
// Es lo mismo que crates/poker-policy/src/icm.rs, con las cuentas en el mismo orden.

/**
 * Lo que vale el asiento `cual`. `premios` va del primero al último; quien se queda sin fichas cobra el
 * del puesto `vivos`, que son los que quedaban antes. Con un solo premio, el valor va con las fichas.
 */
export function valorDelAsiento(fichas, premios, vivos, cual) {
  let total = 0;
  for (const n of fichas) total += n;
  if (total <= 0) return 0;
  if (fichas[cual] <= 0) return premios[vivos - 1] ?? 0;
  if (premios.length === 1) return (premios[0] * fichas[cual]) / total;
  if (premios.length === 2) {
    let segundo = 0;
    for (let i = 0; i < fichas.length; i++) if (i !== cual && fichas[i] > 0) segundo += fichas[i] / (total - fichas[i]);
    return (fichas[cual] / total) * (premios[0] + premios[1] * segundo);
  }
  let vale = 0;
  /** Reparte el premio de cada puesto entre los que quedan, según sus fichas. */
  const repartir = (quedan, puesto, probabilidad) => {
    if (puesto >= premios.length || quedan.length === 0) return;
    let suyas = 0;
    for (const i of quedan) suyas += fichas[i];
    for (const i of quedan) {
      const esta = (probabilidad * fichas[i]) / suyas;
      // Cuando sale el que se mira ya no hay nada más que contar.
      if (i === cual) vale += esta * premios[puesto];
      else repartir(quedan.filter((otro) => otro !== i), puesto + 1, esta);
    }
  };
  repartir(fichas.map((_, i) => i).filter((i) => fichas[i] > 0), 0, 1);
  return vale;
}
