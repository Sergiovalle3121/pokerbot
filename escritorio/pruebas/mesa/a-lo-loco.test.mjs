// Pulsar botones al azar, también los raros: nunca se atasca, nunca falla por dentro y no sale ningún texto de la ventana negra.
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { BARAJA, Ventanita, alAzar } from "./comun.mjs";
const DE_TECLEAR = /escrib[ea] (?!cuánto)|«(?!Ya volvió)|\bquítala\b|: (?:fichas|recompra|vuelve|gano|suben|llega|reparte) |>>|Enter =|Si fue con todo: /i;

test("mil quinientos botones al azar", () => {
  const vistos = new Map();
  let manos = 0;
  for (let semilla = 1; semilla <= Number(process.env.VECES ?? 15); semilla++) {
    const azar = alAzar(semilla * 77), t = Ventanita.mesa(azar.entre(1, 5), { fichas: azar.uno([300, 1500, 1500]), premios: azar.uno(["dos", "sin"]), como: { semilla } });
    const mirar = (r, que) => { for (const texto of [r.error, ...(r.vista.nota ?? []), r.vista.aviso, r.vista.pregunta?.titulo, r.vista.pregunta?.detalle].filter(Boolean)) { assert.doesNotMatch(texto, DE_TECLEAR, que); assert.doesNotMatch(texto, /undefined|NaN|null|por dentro/, que); if (r.error) vistos.set(r.error.replace(/[\d,]+/g, "N"), que); } };
    const pulsa = (haz, lo = {}) => { const r = t.intenta(haz, lo); mirar(r, `${semilla}: ${haz} ${JSON.stringify(lo)}`); return r.bien; };
    for (let k = 0; k < 100; k++) {
      const { pregunta: p, mesa: m } = t.v, alguien = azar.uno(m.asientos).asiento;
      if (azar.r() < 0.16) {
        pulsa(...azar.uno([["deshacer"], ["fichas", { asiento: alguien, fichas: azar.uno([0, 40, 700, 2500]) }], ["recompra", { asiento: alguien, fichas: 1000 }], ["reparte", { asiento: alguien }], ["levanta", { asiento: alguien }], ["vuelve", { asiento: alguien }], ["adios", { asiento: alguien }],
          ["llega", { nombre: `N${k}`, fichas: 800, detras: alguien }], ["nombre", { asiento: alguien, nombre: `U${k}` }], ["subenYa"], ["ciegas", { chica: 5, grande: 10, ante: azar.uno([0, 1]) }], ["premios", { premios: azar.uno(["uno", "sin", "dos"]) }], ["suben", { modo: azar.uno(["nunca", "aviso", "manos"]), cada: 3 }], ["hasta", { asiento: alguien }], ["seguirApuntando", {}], ["quiebra", { asiento: alguien, gana: azar.uno([null, ...m.asientos.map((a) => a.asiento)]), seVa: azar.r() < 0.5 }], ["contar", { fichas: m.asientos.map((a) => [a.asiento, azar.uno([0, 500, 1500])]), asi: azar.r() < 0.5 }]]));
        continue;
      }
      const libres = azar.barajar(BARAJA.filter((c) => !p.usadas?.includes(c)));
      const vale = p.tipo === "falta" ? pulsa("vuelve", { asiento: m.asientos.find((a) => a.ausente).asiento }) : p.tipo === "cartas" ? pulsa("cartas", { [p.cuales]: libres.slice(0, p.cuantas) }) : p.tipo === "consejo" && azar.r() < 0.7 ? pulsa("hecho") : p.tipo === "tenia" ? pulsa(...azar.uno([["tenia"], ["tenia", { quedan: 300 }], ["equivoque"]])) : p.tipo === "sinFichas" ? pulsa("sinFichas", azar.r() < 0.6 ? {} : { asiento: azar.uno(p.opciones).asiento })
        : p.tipo === "ganador" ? (azar.r() < 0.2 && p.noVi ? pulsa("noViQuien") : pulsa("gana", { quienes: azar.barajar(p.opciones).slice(0, azar.r() < 0.2 ? 2 : 1).map((o) => o.asiento) })) : p.tipo === "fin" ? (pulsa("recompra", { asiento: 0, fichas: 1000 }), pulsa("recompra", { asiento: m.asientos[1]?.asiento ?? 0, fichas: 1000 }) || pulsa("llega", { nombre: "Nuevo", fichas: 1000, detras: 0 }))
        : (() => { const b = p.otra ?? p, r = azar.r(); return r < 0.15 && p.todos ? pulsa("todos") : r < 0.3 && b.subir ? pulsa("jugada", { tipo: "subir", a: azar.uno([...b.subir.cantidades, b.subir.todo.a, b.subir.todo.a + 100]) }) || true : r < 0.35 && p.noVi ? pulsa("noVi") : r < 0.4 && b.subir ? pulsa("jugada", { tipo: "todo" }) : pulsa("jugada", { tipo: azar.uno(b.botones).tipo }); })();
      assert.ok(vale, `${semilla}: se atascó en ${p.tipo} «${p.titulo}»: ${[...vistos].at(-1)}`);
    }
    manos += t.v.mesa.numero;
    assert.equal(existsSync(join(t.carpeta, "errores.txt")), false);
  }
  if (process.env.VECES) console.log([...vistos.keys()].join("\n"));
  assert.ok(manos > 50);
});
