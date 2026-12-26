// Lo que cuesta seguir, quién apostó, quién falta, quién reparte y qué probabilidad hay de que salga algo.
import assert from "node:assert/strict";
import { test } from "node:test";
import { NOMBRES, alAzar, chat, de, juegaAlAzar, mesa } from "./hablar-comun.mjs";
const { entender } = await de("hablar/entender.mjs"), R = await de("hablar/ronda.mjs"), { carta } = await de("nucleo.mjs"), { miles } = await de("texto.mjs");
const gente = NOMBRES.map((nombre, k) => ({ nombre, asiento: k + 1 })), ve = (q, antes = null, lo = {}) => entender(q, { gente, antes, ...lo });
const M = (t, c) => t.haz("cartas", { mias: c.split(" ") }), F = (t, c) => t.haz("cartas", { mesa: c.split(" ") }), J = (t, s) => { for (const x of s.split(",")) { const [k, a] = x.trim().split(" "); t.juega({ r: "retirarse", p: "pasar", i: "igualar", s: "subir" }[k], a ? Number(a) : undefined); } };
const E = {
  pre: () => { const t = mesa({ reparte: 4 }); M(t, "Kh Qd"); J(t, "r,r,s 60,r,r"); return t; }, ases: () => { const t = mesa({ reparte: 3 }); M(t, "As Ah"); return t; },
  flop: () => { const t = mesa({ reparte: 4 }); M(t, "9h 8h"); J(t, "s 50,r,i,r,r,i"); F(t, "Th 7c 2h"); return t; },
  turn: () => { const t = mesa({ reparte: 4 }); M(t, "Qs Js"); J(t, "r,i,r,r,i,p"); F(t, "Qd 7s 4s"); J(t, "p,p,p"); F(t, "2c"); J(t, "s 40"); return t; },
  retirado: () => { const t = mesa({ reparte: 4 }); M(t, "7d 2c"); J(t, "s 60,r,i,r,r,r"); return t; }, dos: () => { const t = mesa({ rivales: 1, reparte: 1 }); M(t, "Ad 5d"); J(t, "i"); return t; },
};

test("las preguntas de la ronda se entienden", () => {
  for (const [tema, qs] of [
    ["precio", "cuanto tengo que poner|cuanto me cuesta seguir|cuanto debo|cuanto falta para igualar|cuanto es para ver|a como me sale seguir|es gratis|cual es el minimo para subir"],
    ["quien_subio", "quien subio|quien aposto|cuanto aposto beto|que hizo ana|quien sigue en la mano|contra cuantos voy|quien falta por hablar|cuantos quedan por hablar"],
    ["uso:reparte", "quien reparte|quien es la ciega grande|a quien le toca repartir"], ["uso:ciegas", "cuando suben las ciegas|de cuanto son las ciegas"],
    ["bot:pro", "mi amigo es profesional como le gano|voy a jugar contra un profesional que hago|hay un campeon en la mesa como juego"], ["bot:dos", "como se juega cuando quedamos dos|que cartas juego contra uno solo|que cambia entre dos"],
    ["bot:privado", "esto lo oyen los demas|alguien mas ve lo que te escribo"], ["bot:entrar", "con que cartas entro|que manos juego|con que manos conviene entrar"], ["que_hago", "le entro|ya me dieron mis cartas que pongo"], ["palabra", "cada cuanto sale un color"],
  ]) for (const q of qs.split("|")) { const e = ve(q); assert.ok(e.seguro, q); assert.equal(e.tema, tema, q); }
  for (const [q, no] of [["cuanto cuesta un kilo de tortillas", "precio"], ["no vi cuanto subio ana", "quien_subio"], ["corrige lo que hizo beto", "quien_subio"], ["quienes siguen vivos", "quien_subio"], ["a ver experto que hago", "bot:pro"], ["cuantas veces me sale el color", "precio"], ["que hizo carla la otra vez", "quien_subio"]]) assert.notEqual(ve(q).tema, no, q);
  assert.equal(ve("jugamos otra?", null, { acabo: true }).tema, "uso:empezar"); assert.equal(ve("gane?", null, { acabo: true, pregunta: true }).tema, "como_voy"); assert.equal(ve("que onda como voy").tema, "como_voy");
});
test("las respuestas, una por una", async () => {
  for (const [donde, q, sale] of [
    ["pre", "cuanto tengo que poner", /^Para seguir pones 40 más\. En el bote hay 90\.$/], ["ases", "cuanto me cuesta entrar", /^Para seguir pones 20\./], ["flop", "cuanto tengo que poner", /^Nada: puedes pasar sin poner fichas\./], ["retirado", "cuanto debo", /ya no juegas/],
    ["turn", "cual es el minimo para subir", /a 80, y lo más, 1,480/], ["pre", "quien subio", /^Carla subió a 60\. Para seguir pones 40\.$/], ["flop", "quien aposto", /^En esta ronda nadie ha apostado\. Antes del flop, Ana subió a 50\.$/], ["turn", "que hizo rogelio", /^Rogelio apostó 40\.$/],
    ["turn", "quien falta por hablar", /^Después de ti falta Beto\.$/], ["pre", "quien falta por hablar", /^Nadie más/], ["retirado", "quien sigue jugando esta mano", /^En esta mano quedan Ana y Carla\. Tú ya te retiraste\.$/], ["pre", "quien reparte", /^Reparte Pedro\. La ciega chica es de Rogelio y la grande es tuya\./],
    ["pre", "cuando suben las ciegas", /^Las ciegas son de 10 y 20\. Las subes tú/], ["ases", "y si nadie me paga", /te llevas lo que hay en el bote, 30/], ["retirado", "cuanto perdi en esta mano", /perdiste 20 fichas/], ["turn", "de eso cuanto puse yo", /llevas puestas 20 fichas/],
    ["ases", "me pueden ganar si traigo ases", /^Sí, siempre se puede perder.*9 de cada 10/], ["ases", "que tan seguido ganan los ases", /9 de cada 10/], ["ases", "tengo dos ases que hago", /^Yo te digo que /], ["turn", "le creo o no le creo", /no veo .*Yo te digo que /], ["turn", "y si el trae dos espadas", /^Sí: quien tenga dos de picas pierde contra ti\./],
    ["flop", "que me falta para la escalera", /un 6 o una jota: 8 de las 47/], ["flop", "que probabilidad hay de que me salga el color", /otra de corazones: 9 de las 47/], ["turn", "cada cuanto sale un color", /3 de cada 100/], ["dos", "con as 5 le entro", /^Yo te digo que /],
  ]) assert.match((await chat(E[donde]()).pide(q)).texto, sale, `${donde}: ${q}`);
  let h = chat(E.pre()); await h.pide("quien subio"); assert.match((await h.pide("y como juega")).texto, /Carla/);
  h = chat(E.flop()); await h.pide("que me falta para la escalera"); assert.match((await h.pide("y para el color?")).texto, /otra de corazones/);
  h = chat(E.turn()); await h.pide("que es una escalera"); assert.match((await h.pide("y le gana al color?")).texto, /^Gana el color/);
  h = chat(E.pre()); await h.pide("que hago"); assert.match((await h.pide("y si no")).texto, /retir/);
});
test("lo que falta para una mano, contado también con las cuentas de siempre", () => {
  const C = (t) => t.split(" ").map(carta), cerca = (a, b) => assert.ok(Math.abs(a - b) < 0.002, `${a} ${b}`);
  let c = R.cuantoSale(5, C("9h 8h"), C("Th 7c 2h")); assert.equal(c.siguiente, 9); cerca(c.final, 1 - (38 * 37) / (47 * 46));
  c = R.cuantoSale(4, C("9h 8h"), C("Th 7c 2d")); assert.equal(c.siguiente, 8); assert.ok(c.final > 0.314 && c.final < 0.35, c.final); // a dos puntas: 31.5 %, y algo más con dos seguidas
  c = R.cuantoSale(4, C("9h 8d"), C("Qh 7c 5d Kc")); assert.equal(c.siguiente, 4); // por dentro: solo un 6
  c = R.cuantoSale(6, C("9h 9d"), C("Qh 9c 5d")); assert.equal(c.siguiente, 7); // seis para full y una para póker
  c = R.cuantoSale(7, C("9h 9d"), C("Qh 9c 5d")); assert.equal(c.siguiente, 1);
  c = R.cuantoSale(5, C("9h 8h"), []); assert.ok(c.siguiente === null && c.final > 0.055 && c.final < 0.075, c.final); // color con dos del mismo palo: 6.4 %
});
test("lo que cuesta seguir es siempre lo que pide la mesa", async () => {
  for (let z = 1; z <= 12; z++) {
    const t = mesa({ fichas: 600, reparte: 2 }); let vistas = 0;
    await juegaAlAzar(t, alAzar(z), 160, async (t, p) => {
      if (p.tipo !== "consejo") return;
      const { s } = t.j.ventana, { texto } = await chat(t).pide("cuanto tengo que poner"), pone = Math.min(s.igualar, s.asientos[s.yo].fichas); vistas++;
      assert.ok(pone === 0 ? texto.startsWith("Nada: puedes pasar") : texto.startsWith(`Para seguir pones ${miles(pone)}`), `${texto} ${pone}`);
      assert.ok(texto.includes(`En el bote hay ${miles(s.bote)}.`), texto);
      const suben = s.historia.filter((h) => h.calle === s.calle && h.tipo === "subir"), quien = (await chat(t).pide("quien subio")).texto;
      if (suben.length > 0) assert.ok(quien.toLowerCase().includes(suben.at(-1).asiento === s.yo ? "ubiste" : s.asientos[suben.at(-1).asiento].nombre.toLowerCase()) || /apostaste|fuiste/.test(quien), quien); else assert.match(quien, /[Nn]adie ha (?:subido|apostado)/);
    });
    assert.ok(vistas > 3);
  }
});
test("la mesa, el lugar, quién va ganando y cuánto hay en juego", async () => {
  const { ESCENAS } = await import("./escenas.mjs");
  for (const [donde, q, sale] of [
    ["turn", "que hay en la mesa", /^En la mesa hay reina de diamantes, 7 de picas, 4 de picas y 2 de tréboles\. Falta una: el river\.$/], ["pre", "cuantas cartas faltan", /^Faltan las cinco/], ["flop", "cuantas cartas faltan por salir", /^Faltan dos/], ["turn", "cuantas picas hay", /hay 2 de picas, y tú tienes 2\. Con otra haces color/],
    ["turn", "cual es la mejor mano posible", /tercia de reinas\. Tú llevas pareja de reinas/], ["turn", "puede haber color", /^No: .*nadie puede tener un color/], ["flop", "puede haber escalera", /^No: /],
    ["turn", "a quien le toca", /^Te toca a ti\.$/], ["turn", "quien habla primero", /habla primero Rogelio\. Ahora te toca a ti/], ["turn", "en que posicion estoy", /después de Rogelio y antes que Beto/], ["pre", "soy de los ultimos en hablar", /hablas primero, antes que Carla/], ["dos", "hablo al ultimo", /Después del flop hablas primero, antes que Ana/],
    ["turn", "quien tiene mejor mano", /no veo las cartas de los demás\. Tú llevas pareja de reinas/], ["turn", "voy ganando", /no veo las cartas de los demás.*Tienes 1,500 fichas/], ["retirado", "quien va a ganar esta mano", /^No lo sé/],
    ["turn", "cuanto puedo ganar", /te llevas el bote: ahora hay 100/], ["turn", "cuanto puedo perder", /^Ya pusiste 20\. .*1,500 fichas/], ["pre", "cuanto es un tercio del bote", /^Un tercio del bote son 30/], ["pre", "cuanto es la mitad del bote", /^La mitad del bote son 45/], ["pre", "cual es el bote", /^En el bote hay 90/], ["turn", "cuanto es", /^Para seguir pones 40/],
    ["pre", "a cuanto subo", /que sea a \d+\. Yo te digo que iguales/], ["flop", "con un 6 que hago", /Si sale un 6, tendrías escalera/], ["retirado", "puedo regresar a la mano", /^No: quien se retira/],
  ]) assert.match((await chat(E[donde]()).pide(q)).texto, sale, `${donde}: ${q}`);
  const t = await ESCENAS.entre(); for (const [q, sale] of [["cuantas manos he ganado", /^De las \d+ manos que acabaron, (?:no )?ganaste/], ["cuales son los premios", /^Hay premio para los dos primeros/], ["para cuantas manos me alcanza", /ciegas grandes/], ["cuando empieza la siguiente", /Toca tus dos cartas/], ["quiero salirme", /cierra la ventana/], ["voy ganando", /^Tienes /]]) assert.match((await chat(t).pide(q)).texto, sale, q);
  for (const [tema, qs] of [["bot:reglas", "como se juega el poker|no se jugar"], ["bot:hizo", "quien te hizo"], ["bot:ia", "que ia eres"], ["bot:consejos", "algun consejo para ganar|como mejoro mi juego"], ["bot:farol", "cuando conviene farolear"], ["bot:corto", "cuando conviene ir con todo"], ["bot:suerte", "es pura suerte"], ["uso:necesito", "que necesito para jugar"], ["uso:dura", "cuanto dura una partida"], ["uso:letra", "puedo hacer la letra mas grande"]]) for (const q of qs.split("|")) { const e = ve(q); assert.ok(e.seguro && e.tema === tema, `${q}: ${e.tema}`); }
});
test("la mejor mano posible, contra todas las parejas de cartas", async () => {
  const { valorDe } = await de("nucleo/cartas.mjs");
  for (const [mias, mesaDe, mano, cuantas] of [["Ah Kh", "Qh 7h 2c", 5, null], ["9c 9d", "Kh Kd 4s 4c", 7, null], ["2c 7d", "Ts Js Qs", 8, null], ["2c 3d", "Th 9c 7d", 4, null]]) {
    const M2 = mias.split(" ").map(carta), T = mesaDe.split(" ").map(carta), s = { falta: "accion", misCartas: mias.split(" "), tablero: mesaDe.split(" ") }, { texto } = R.tablero({ s }, { mano });
    let n = 0, total = 0; for (let a = 1; a < 52; a++) for (let b = 0; b < a; b++) if (![...M2, ...T].includes(a) && ![...M2, ...T].includes(b)) { total++; if (valorDe([a, b, ...T]) >> 26 === mano) n++; }
    assert.ok(n > 0 ? texto.startsWith("Sí") : texto.startsWith("No"), `${mias} ${mesaDe}: ${n}/${total} ${texto}`); if (n > 1) assert.ok(texto.includes(`una de cada ${Math.max(2, Math.round(total / n))} `), `${texto} ${total / n}`);
  }
});
// Cuatro tandas de preguntas a ciegas, de 78, 68, 52 y 52: a la primera contestó bien 58, 54, 37 y 37. Se fueron arreglando y
// ya no son nuevas: aquí solo se cuida que cada una siga dando el tema que se revisó a mano.
test("las 250 preguntas a ciegas siguen dando su tema", async () => {
  const { readFileSync } = await import("node:fs"), { ESCENAS } = await import("./escenas.mjs"), mal = [], mesas = {}; // el chat no mueve la mesa: una por escena
  for (const { momento, previa, pregunta, tema } of JSON.parse(readFileSync(new URL("./mias.json", import.meta.url), "utf8"))) {
    const h = chat(mesas[momento] ??= await ESCENAS[momento]()); if (previa) await h.pide(previa); const r = await h.pide(pregunta), sale = r.tipo === "duda" ? "duda" : h.ultimo.tema;
    if (sale !== tema) mal.push(`${momento}: «${pregunta}» ${tema} → ${sale}`);
  }
  assert.ok(mal.length <= 5, mal.join("\n"));
});
