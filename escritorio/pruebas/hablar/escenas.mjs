import { Ventanita, mesa, chat, juegaAlAzar, alAzar } from "./hablar-comun.mjs";
export * from "./hablar-comun.mjs";
const M = (t, c) => t.haz("cartas", { mias: c.split(" ") }), F = (t, c) => t.haz("cartas", { mesa: c.split(" ") });
const J = (t, s) => { for (const x of s.split(",")) { const [k, a] = x.trim().split(" "); t.juega({ r: "retirarse", p: "pasar", i: "igualar", s: "subir", t: "todo" }[k], a ? +a : undefined); } };
export const pasos = { M, F, J };
export const ESCENAS = {
  antes: () => new Ventanita(),
  sincartas: () => mesa({ reparte: 4 }),
  pre: () => { const t = mesa({ reparte: 4 }); M(t, "Kh Qd"); J(t, "r,r,s 60,r,r"); return t; },
  ases: () => { const t = mesa({ reparte: 3 }); M(t, "As Ah"); return t; },
  flop: () => { const t = mesa({ reparte: 4 }); M(t, "9h 8h"); J(t, "s 50,r,i,r,r,i"); F(t, "Th 7c 2h"); return t; },
  turn: () => { const t = mesa({ reparte: 4 }); M(t, "Qs Js"); J(t, "r,i,r,r,i,p"); F(t, "Qd 7s 4s"); J(t, "p,p,p"); F(t, "2c"); J(t, "s 40"); return t; },
  river: () => { const t = mesa({ reparte: 4 }); M(t, "Ac Tc"); J(t, "r,r,s 50,r,r,i"); F(t, "Th 9d 4c"); J(t, "p,s 60,i"); F(t, "3s"); J(t, "p,p"); F(t, "9s"); J(t, "p,s 150"); return t; },
  retirado: () => { const t = mesa({ reparte: 4 }); M(t, "7d 2c"); J(t, "s 60,r,i,r,r,r"); return t; },
  dos: () => { const t = mesa({ rivales: 1, reparte: 1 }); M(t, "Ad 5d"); J(t, "i"); return t; },
  entre: async () => { const t = mesa({ reparte: 4 }), a = alAzar(7); class Ya extends Error {} try { await juegaAlAzar(t, a, 400, (t, p) => { const s = t.j.ventana.s; if (s.falta === "mano" && s.numero >= 5 && p.tipo === "cartas") throw new Ya(); }); } catch (e) { if (!(e instanceof Ya)) throw e; } return t; },
  fin: async () => { for (let z = 11; ; z++) { const t = mesa({ fichas: 300, reparte: 4 }); await juegaAlAzar(t, alAzar(z), 1500); if (t.p.tipo === "fin") return t; } },
};
export { chat };
