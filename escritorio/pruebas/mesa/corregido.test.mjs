// Lo que encontraron los comprobadores en la primera versión: cada prueba fallaba allí.
import assert from "node:assert/strict";
import { join } from "node:path";
import { writeFileSync } from "node:fs";
import { test } from "node:test";
import { Ventanita, carpetaNueva } from "./comun.mjs";

/** Torneo de seis: me retiro y dicen que ganó el Jugador 5. */
function meRetiro(como) {
  const t = Ventanita.mesa(5, como);
  t.haz("cartas", { mias: ["7h", "2c"] }); for (let k = 0; k < 3; k++) t.juega("igualar"); t.juega("retirarse");
  t.haz("gana", { quienes: [5] });
  return t;
}

test("alguien queda eliminado en una mano que no juego: se pregunta, y sus fichas pasan a quien ganó", () => {
  const t = Ventanita.mesa(5);
  t.haz("cartas", { mias: ["7h", "2c"] }); t.juega("retirarse"); t.juega("igualar"); t.juega("igualar"); t.juega("retirarse"); // 3 se va, 4 y 5 igualan, yo me retiro
  assert.deepEqual(t.p.opciones.map((o) => o.asiento), [1, 2, 4, 5]);
  t.haz("gana", { quienes: [5] });
  assert.deepEqual([t.p.tipo, t.p.titulo, t.p.opciones.map((o) => o.nombre)], ["sinFichas", "¿Alguien se quedó sin fichas?", ["Jugador 1", "Jugador 2", "Jugador 4"]]);
  assert.equal(t.v.mesa.bote, 0); // todavía no se pinta la mano que viene
  const de4 = t.de(4).fichas, de5 = t.de(5).fichas;
  assert.match(t.no("sinFichas", { asiento: 3 }), /no pudo/); t.no("sinFichas", { asiento: 5 }); t.no("sinFichas", { asiento: 0 });
  t.haz("sinFichas", { asiento: 4 });
  assert.deepEqual([t.fichas()[4], t.fichas()[5], t.suma()], [0, de4 + de5, 9000]);
  assert.deepEqual([t.p.titulo, t.p.opciones.length, t.de(4).aOjo, t.de(5).aOjo], ["¿Alguien más se quedó sin fichas?", 2, false, true]);
  t.haz("sinFichas");
  assert.equal(t.p.titulo, "¿Qué cartas tienes?");
  assert.equal(t.de(4).dice, "Sin fichas"); assert.equal(t.de(4).cartas, false);
  t.haz("cartas", { mias: ["7h", "2c"] });
  const hablan = [];
  while (t.p.tipo === "accion") { hablan.push(t.p.asiento); t.juega("retirarse"); }
  assert.ok(!hablan.includes(4) && hablan.length > 0, hablan.join());
});

test("«¿Alguien se quedó sin fichas?»: se deshace, se guarda y vale aunque cambie un nombre o no viera quién ganó", () => {
  const carpeta = carpetaNueva(), t = Ventanita.mesa(5, { como: { carpeta } });
  t.haz("cartas", { mias: ["7h", "2c"] }); t.juega("igualar"); t.juega("igualar"); t.juega("igualar"); t.juega("retirarse");
  t.haz("noViQuien");
  assert.equal(t.p.opciones.length, 5);
  t.haz("nombre", { asiento: 4, nombre: "ana" });
  const otra = new Ventanita({ carpeta }); otra.haz("seguir");
  assert.equal(otra.p.tipo, "sinFichas");
  otra.haz("sinFichas", { asiento: 4 }); assert.equal(otra.suma(), 9000); assert.equal(otra.fichas()[4], 0);
  otra.haz("deshacer"); assert.equal(otra.p.tipo, "sinFichas"); assert.notEqual(otra.fichas()[4], 0);
  otra.haz("deshacer"); otra.haz("deshacer"); assert.equal(otra.p.tipo, "ganador");
  // Si la mano se vio hasta el final, no hace falta preguntarlo.
  otra.haz("seguirApuntando"); while (otra.p.tipo === "accion") otra.juega(otra.p.botones.at(-1).tipo);
  otra.haz("gana", { quienes: [4] });
  assert.equal(otra.p.titulo, "¿Qué cartas tienes?");
});

test("«se fue» no se lleva las fichas que perdió, y corregir a uno no cambia a otro", () => {
  const t = Ventanita.mesa(5);
  t.haz("cartas", { mias: ["7h", "2c"] }); t.juega("igualar"); t.juega("igualar"); t.juega("igualar"); t.juega("retirarse"); t.haz("gana", { quienes: [5] });
  if (t.p.tipo === "sinFichas") t.haz("sinFichas");
  t.haz("quiebra", { asiento: 3, gana: 5, seVa: true });
  assert.equal(t.de(3), undefined);
  assert.deepEqual([t.suma(), t.v.mesa.falta, t.v.mesa.total], [9000, 0, 9000]);
  assert.ok(t.v.nota.every((l) => !/con 0/.test(l)), t.v.nota.join());
  const antes = t.fichas(); t.haz("fichas", { asiento: 5, fichas: 2000 }); const ahora = t.fichas();
  for (const i of [0, 1, 2, 4]) assert.equal(ahora[i], antes[i], `le cambió las fichas al ${i}`);
  assert.equal(t.de(5).fichas, 2000);
  assert.equal(t.v.mesa.falta, 9000 - t.suma());
});

test("corregir al penúltimo que está a ojo no le quita las fichas al último", () => {
  const t = Ventanita.mesa(2);
  t.haz("cartas", { mias: ["7h", "2c"] }); t.juega("retirarse"); t.haz("noViQuien"); if (t.p.tipo === "sinFichas") t.haz("sinFichas");
  assert.deepEqual([t.de(1).aOjo, t.de(2).aOjo], [true, true]);
  const antes = t.fichas()[2]; t.haz("fichas", { asiento: 1, fichas: 2900 });
  assert.equal(t.fichas()[2], antes); assert.equal(t.de(2).aOjo, true);
});

test("contar las fichas de todos de una vez", () => {
  const t = meRetiro(), todas = (...l) => ({ fichas: l.map((n, i) => [i, n]) });
  assert.match(t.no("contar", todas(1500, 0, 1500, 0, 1500, 4000)), /Suman 8,500 y deberían ser 9,000: faltan 500/);
  for (const mal of [todas(9000), { fichas: null }, {}, todas(0, 0, 0, 0, 0, 0), todas(1500, 1500, 1500, 1500, 1500, 1.5), todas(-1, 1501, 1500, 1500, 1500, 3000), { fichas: [[0, 1500], [0, 1500], [0, 1500], [0, 1500], [0, 1500], [0, 1500]] }]) t.no("contar", mal);
  t.haz("contar", todas(1500, 0, 1500, 0, 1500, 4500));
  assert.deepEqual(t.fichas(), { 0: 1500, 1: 0, 2: 1500, 3: 0, 4: 1500, 5: 4500 });
  assert.equal(t.p.titulo, "¿Qué cartas tienes?"); assert.ok(t.v.mesa.asientos.every((a) => !a.aOjo));
  t.haz("contar", { ...todas(1500, 0, 1500, 0, 1500, 4000), asi: true });
  assert.deepEqual([t.v.mesa.total, t.v.mesa.falta], [8500, 0]);
  t.haz("deshacer"); assert.equal(t.v.mesa.total, 9000);
  t.haz("cartas", { mias: ["7h", "2c"] }); assert.match(t.no("contar", todas(1500, 0, 1500, 0, 1500, 4500)), /cuando acabe/);
});

test("un cero de más: se puede decir «me equivoqué», también si marcó que era todo", () => {
  const t = Ventanita.mesa(5);
  t.haz("cartas", { mias: ["Ah", "Kd"] });
  t.juega("subir", 6000);
  assert.match(t.p.si, /6,000/); assert.match(t.p.detalle, /6,000.*1,500/);
  t.haz("equivoque");
  assert.deepEqual([t.p.titulo, t.de(3).fichas], ["¿Qué hizo Jugador 3?", 1500]);
  t.juega("todo", 6000); assert.equal(t.p.tipo, "tenia"); t.haz("equivoque");
  t.juega("subir", 15000); assert.match(t.p.detalle, /En toda la mesa hay 9,000/);
  t.haz("tenia"); assert.equal(t.v.mesa.falta, 9000 - t.suma()); assert.ok(t.v.mesa.falta < 0);
});

test("deshacer mientras sigo apuntando vuelve a la jugada anterior, también al cerrar y abrir", () => {
  const carpeta = carpetaNueva(), t = Ventanita.mesa(5, { como: { carpeta } });
  t.haz("cartas", { mias: ["7h", "2c"] }); t.haz("todos"); t.juega("retirarse"); t.haz("seguirApuntando");
  t.haz("deshacer"); assert.equal(t.p.tipo, "ganador"); t.haz("deshacer"); assert.equal(t.p.tipo, "consejo"); t.juega("retirarse"); t.haz("seguirApuntando");
  const uno = t.p.titulo; t.juega("igualar"); const dos = t.p.titulo; t.juega("pasar"); assert.equal(t.p.tipo, "accion");
  t.haz("deshacer"); assert.equal(t.p.titulo, dos);
  const otra = new Ventanita({ carpeta }); otra.haz("seguir"); assert.equal(otra.p.titulo, dos);
  otra.haz("deshacer"); assert.equal(otra.p.titulo, uno);
  otra.haz("seguirApuntando", { si: false }); assert.equal(otra.p.tipo, "ganador"); otra.haz("gana", { quienes: [1] }); if (otra.p.tipo === "sinFichas") otra.haz("sinFichas");
  otra.haz("cartas", { mias: ["7h", "2c"] }); while (otra.p.tipo === "accion") otra.juega("retirarse"); otra.juega("retirarse"); assert.equal(otra.p.tipo, "ganador"); // en la mano siguiente se olvida
});

test("los avisos salen una vez por partida y no prometen que gana", () => {
  for (const [n, como, cual] of [[1, {}, /[Ee]ntre dos/], [5, { premios: "sin" }, /torneo/]]) {
    const t = Ventanita.mesa(n, como), dichos = [];
    for (let mano = 0; mano < 3; mano++) {
      t.haz("cartas", { mias: ["Ah", "Ad"] });
      while (t.p.tipo !== "consejo") t.juega("igualar");
      dichos.push(t.p.avisos.join(" "));
      t.juega("igualar"); while (t.p.tipo === "accion" || t.p.tipo === "consejo" || t.p.cuales === "mesa") { if (t.p.tipo === "consejo") dichos.push(t.p.avisos.join(" ")); if (t.p.tipo === "cartas") t.haz("cartas", { mesa: ["2c", "7d", "9s", "Jh", "4c"].slice(t.v.mesa.tablero.length).slice(0, t.p.cuantas) }); else t.juega((t.p.otra ?? t.p).botones.at(-1).tipo); }
      if (t.p.tipo === "ganador") t.haz("gana", { quienes: [t.p.opciones[0].asiento] });
    }
    assert.match(dichos[0], cual); assert.equal(dichos.filter((d) => cual.test(d)).length, 1, dichos.join("|")); assert.doesNotMatch(dichos.join(), /le gano|ganaría/);
  }
});

test("«siempre» no lleva debajo otra cuenta que parezca lo contrario", () => {
  let siempre = 0;
  for (let semilla = 1; semilla < 40; semilla++) {
    const t = Ventanita.mesa(3, { como: { semilla } });
    t.haz("cartas", { mias: [["Ah", "Ad"], ["7h", "2c"], ["Kh", "Ks"], ["8h", "8s"]][semilla % 4] }); t.haz("todos");
    if (!/^Con esta mano, siempre/.test(t.p.veces)) continue;
    siempre++;
    if (t.p.veces.includes("cantidad")) assert.match(t.p.porque.at(-1), / · /); else assert.doesNotMatch(t.p.porque.join(), /De cada 100 veces/);
  }
  assert.ok(siempre > 5);
});

test("la mesa de la última vez: nombres, ciegas y fichas para la siguiente", () => {
  const carpeta = carpetaNueva(), t = new Ventanita({ carpeta });
  assert.equal(t.v.antes, null);
  t.haz("nueva", { yo: { fichas: 2000 }, rivales: [{ nombre: "ana", fichas: 2000 }, { nombre: "josé luis", fichas: 350 }], ciegas: [25, 50], premios: "uno", suben: { modo: "manos", cada: 8 } });
  assert.deepEqual(t.v.mesa.asientos.map((a) => a.nombre), ["Tú", "Ana", "José Luis"]);
  assert.equal(t.v.mesa.deSalida, 2000);
  t.haz("nombre", { asiento: 1, nombre: "beto" }); t.haz("nombre", { asiento: 1, nombre: "caro" }); t.haz("deshacer"); t.haz("llega", { nombre: "Eva", fichas: 100, detras: 0 }); t.haz("adios", { asiento: t.v.mesa.asientos[1].asiento });
  const { antes } = new Ventanita({ carpeta }).haz("otra");
  assert.deepEqual(antes, { nombres: ["Beto", "José Luis", "Eva"], todas: 2000, chica: 25, grande: 50, ante: 0, premios: "uno", modo: "manos", cada: 8 });
  for (const mal of ["", "{", "null", '{"nombres":[]}', '{"nombres":["Ana","ana"],"todas":5}', '{"nombres":["Ana"],"todas":"x"}']) { writeFileSync(join(carpeta, "mesa.json"), mal); assert.equal(new Ventanita({ carpeta }).haz("otra").antes, null, mal); }
});
