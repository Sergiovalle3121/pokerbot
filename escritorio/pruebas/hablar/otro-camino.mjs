// Las cuentas del póker hechas de otra manera, despacio y sin usar nada del programa: para comprobar lo que dice el chat.
const V = "23456789TJQKA";
export const val = (c) => V.indexOf(c[0]);
/** El valor de cinco cartas: [categoría, desempates…]. */
function cinco(cs) {
  const n = {}; for (const c of cs) n[val(c)] = (n[val(c)] ?? 0) + 1;
  const g = Object.entries(n).map(([v, k]) => [k, Number(v)]).sort((a, b) => b[0] - a[0] || b[1] - a[1]), vs = g.map(([, v]) => v), ks = g.map(([k]) => k).join("");
  const color = cs.every((c) => c[1] === cs[0][1]), o = [...vs].sort((a, b) => b - a);
  let esc = -1; if (o.length === 5) { if (o[0] - o[4] === 4) esc = o[0]; else if (o.join() === "12,3,2,1,0") esc = 3; }
  if (color && esc >= 0) return [8, esc]; if (ks === "41") return [7, ...vs]; if (ks === "32") return [6, ...vs]; if (color) return [5, ...o]; if (esc >= 0) return [4, esc];
  if (ks === "311") return [3, ...vs]; if (ks === "221") return [2, ...vs]; if (ks === "2111") return [1, ...vs]; return [0, ...o];
}
export const compara = (a, b) => { for (let i = 0; i < Math.max(a.length, b.length); i++) if ((a[i] ?? -1) !== (b[i] ?? -1)) return (a[i] ?? -1) - (b[i] ?? -1); return 0; };
/** La mejor mano con las cartas que haya, aunque sean menos de cinco. */
export function mejor(cs) {
  if (cs.length <= 5) return cs.length === 5 ? cinco(cs) : pocas(cs);
  let m = null; const n = cs.length;
  for (let a = 0; a < n; a++) for (let b = n === 6 ? n : a + 1; b < (n === 6 ? n + 1 : n); b++) { const v = cinco(cs.filter((_, i) => i !== a && i !== b)); if (!m || compara(v, m) > 0) m = v; }
  return m;
}
function pocas(cs) { const n = {}; for (const c of cs) n[val(c)] = (n[val(c)] ?? 0) + 1; const g = Object.entries(n).map(([v, k]) => [k, Number(v)]).sort((a, b) => b[0] - a[0] || b[1] - a[1]), ks = g.map(([k]) => k).join(""); return [ks[0] === "4" ? 7 : ks[0] === "3" ? 3 : ks.startsWith("22") ? 2 : ks[0] === "2" ? 1 : 0, ...g.map(([, v]) => v)]; }
/** Cuántas veces gana contra dos cartas cualesquiera, sorteando finales. */
export function sorteo(mias, tablero, baraja, r, veces = 6000) {
  const libres = baraja.filter((c) => !mias.includes(c) && !tablero.includes(c)); let gana = 0;
  for (let k = 0; k < veces; k++) {
    const p = [...libres]; for (let i = 0; i < 7 - tablero.length; i++) { const j = i + Math.floor(r() * (p.length - i)); [p[i], p[j]] = [p[j], p[i]]; }
    const t = [...tablero, ...p.slice(2, 7 - tablero.length)], d = compara(mejor([...mias, ...t]), mejor([p[0], p[1], ...t])); gana += d > 0 ? 1 : d === 0 ? 0.5 : 0;
  }
  return gana / veces;
}
