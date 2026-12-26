/** Un azar que se puede repetir: con la misma semilla salen las mismas pruebas. */
export function alAzar(semilla) {
  let estado = semilla | 0;
  const r = () => {
    estado = (estado + 0x6d2b79f5) | 0;
    let t = Math.imul(estado ^ (estado >>> 15), 1 | estado);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 2 ** 32;
  };
  const de = (lista) => lista[Math.floor(r() * lista.length)], entre = (a, b) => a + Math.floor(r() * (b - a + 1));
  const barajar = (lista) => lista.map((x) => [r(), x]).sort((a, b) => a[0] - b[0]).map(([, x]) => x);
  return { r, de, entre, barajar };
}
