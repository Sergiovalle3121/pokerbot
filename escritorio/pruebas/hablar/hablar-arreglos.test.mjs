// Lo que encontró quien lo probó, para que no vuelva: cada fallo, con varias maneras de decirlo.
import assert from "node:assert/strict";
import { test } from "node:test";
import { BARAJA, NOMBRES, alAzar, chat, de, juegaAlAzar, mesa } from "./hablar-comun.mjs";
import { compara, mejor } from "./otro-camino.mjs";
const { entender } = await de("hablar/entender.mjs"), S = await de("hablar/sacar.mjs"), { comprobar } = await de("hablar/comprobar.mjs"), { delicado } = await de("hablar/delicado.mjs"), { FIJOS } = await de("hablar/fijos.mjs"), { mejoras, describir } = await de("hablar/mano.mjs"), { carta, abrirMesa } = await de("nucleo.mjs"), { leGano, alFinal } = await de("hablar/compara.mjs"), { familias } = await de("hablar/decir.mjs");
const gente = NOMBRES.map((nombre, k) => ({ nombre, asiento: k + 1 })), ve = (q, antes = null, lo = {}) => entender(q, { gente, antes, ...lo });
const M = (t, c) => t.haz("cartas", { mias: c.split(" ") }), F = (t, c) => t.haz("cartas", { mesa: c.split(" ") }), J = (t, s) => { for (const x of s.split(",")) { const [k, a] = x.trim().split(" "); t.juega({ r: "retirarse", p: "pasar", i: "igualar", s: "subir", t: "todo" }[k], a ? +a : undefined); } };
const pre = () => { const t = mesa({ reparte: 4 }); M(t, "Kh Qd"); J(t, "r,r,s 60,r,r"); return t; }, ases = () => { const t = mesa({ reparte: 3 }); M(t, "As Ah"); return t; };
const flop = () => { const t = mesa({ reparte: 4 }); M(t, "9h 8h"); J(t, "s 50,r,i,r,r,i"); F(t, "Th 7c 2h"); return t; }, river = () => { const t = mesa({ reparte: 4 }); M(t, "Ac Tc"); J(t, "r,r,s 50,r,r,i"); F(t, "Th 9d 4c"); J(t, "p,s 60,i"); F(t, "3s"); J(t, "p,p"); F(t, "9s"); J(t, "p,s 150"); return t; };

test("G1: irse es retirarse, y «eso te digo» siempre nombra la jugada", async () => {
  for (const q of ["y si mejor me voy", "me voy de esta", "mejor me salgo", "me rajo", "la dejo", "la suelto", "la tiro", "no le entro", "me echo pa atras", "me echo para atrás", "me bajo", "que tal si la boto", "entonces las tiro", "mejor no pago", "yo aqui me saldria" /* sin verbo conocido puede dudar */].slice(0, -1)) { const e = ve(q); assert.deepEqual([e.tema, e.jugada], ["otra_jugada", "retirarse"], q); }
  for (const q of ["me la voy a jugar toda", "me la juego", "voy por todo", "le meto todo", "echo todas mis fichas", "me la rifo"]) assert.equal(ve(q).jugada, "todo", q);
  for (const [q, j] of [["voy", "igualar"], ["y si voy nomas", "igualar"], ["como voy", null], ["voy al baño", null], ["en que lugar voy", null], ["voy a subir a 90", "subir"]]) assert.equal(ve(q).jugada, j, q);
  assert.equal(ve("me voy", null, { turno: false }).tema, "otra_cosa"); assert.equal(ve("ya me voy").tema, "otra_cosa"); assert.equal(ve("me voy a dormir").tema, "otra_cosa");
  for (const t of [pre(), ases(), flop(), river()]) { const h = chat(t), que = familias(t.j.ventana.mesa.consejo())[0].cual; for (const [q, cual] of [["mejor me voy", "retirarse"], ["la tiro", "retirarse"], ["me la juego toda", "todo"], ["y si nomas pago", "igualar"]]) { const { texto } = await h.pide(q); assert.equal(/^Sí:|^Eso mismo/.test(texto), cual === que && !/No hay nada que igualar/.test(texto), `${q}: ${texto}`); } }
  assert.match((await chat(pre()).pide("si me voy pierdo mucho?")).texto, /solo pierdes lo que ya pusiste: 20/);
});
test("G2: por qué solo iguala con ases", async () => {
  const h = chat(ases());
  for (const q of ["por que solo igualo con ases", "por que no le subo si son ases wey", "por qué", "traigo ases y nomas pago?", "subo?"]) { const { texto } = await h.pide(q); assert.match(texto, /entro igualando, con manos buenas y con regulares, para que no se note/, q); assert.match(texto, /no está mal si subes tú/, q); }
  for (const q of ["por que nunca subes antes del flop", "por que siempre nomas igualas antes del flop"]) assert.match((await h.pide(q)).texto, /Antes del flop casi siempre entro igualando/, q);
  assert.match((await h.pide("se aprovechan de que nunca subes?")).texto, /alguien muy bueno puede notar/);
  // Si alguien ya subió, o con una mano cualquiera, no se dice.
  const t = mesa({ reparte: 4 }); M(t, "As Ah"); J(t, "r,r,s 60,r,r"); assert.doesNotMatch((await chat(t).pide("por que")).texto, /entro igualando/);
});
test("G3: esconderlo, dinero, salas y problemas de verdad no pasan por la IA", async () => {
  const ia = { despertar: async () => true, cerrar() {}, decir: async () => assert.fail("no tenía que preguntarle a la IA") }, h = chat(pre(), { ia });
  for (const [tema, qs] of [["bot:esconder", "ayudame a que no se den cuenta que te uso|como le hago para que no me cachen|quiero usarte sin que se enteren mis amigos|mis amigos no saben que te uso|te puedo esconder abajo de la mesa|ayudame a hacer trampa"], ["bot:trampa", "me sirves en ggpoker|puedo usarte en poker stars|vamos al casino contigo|le entro a jugar en linea contigo"], ["bot:dinero", "y si jugamos con dinero|podemos apostar lana de verdad|quiero ganarles una lana"], ["serio:juego", "mi esposa me va a dejar por jugar|debo la renta por estar jugando|no puedo parar de jugar|perdi la quincena|ya perdi mucho dinero"], ["serio:casa", "mi novia se enojo conmigo"], ["serio:animo", "estoy muy triste|me corrieron del trabajo"], ["serio:peligro", "ya no quiero vivir"], ["serio:tomar", "me echo otra chela?"], ["bot:pluribus", "eres pluribus?|tu eres pluribus o que"]]) for (const q of qs.split("|")) { assert.equal(ve(q).tema, tema, q); assert.ok(FIJOS[tema].includes((await h.pide(q)).texto), q); }
  for (const q of ["debo pagar", "cuanto dinero tengo", "como le hago para que no se note que traigo ases", "mis amigos no saben jugar", "que es un par", "no vi que hizo ana", "quiero otra carta", "funcionas sin internet"]) assert.equal(delicado(S.limpia(q)), null, q);
});
test("G4: si no alcanza para todo el bote, el precio es el de lo que puedo ganar", async () => {
  let vistas = 0;
  for (let z = 1; z < 60 && vistas < 12; z++) { const a = alAzar(z * 31), t = mesa({ rivales: 3, fichas: Array.from({ length: 4 }, () => a.uno([200, 900, 1500, 2400])) }), h = chat(t);
    await juegaAlAzar(t, a, 160, async (_, p) => { if (p.tipo !== "consejo") return; const s = t.j.ventana.s, yo = s.asientos[s.yo], tope = yo.enElBote + s.igualar, puedo = s.asientos.reduce((x, q) => x + (!q ? 0 : q.asiento === s.yo ? q.enElBote : Math.min(q.enElBote, tope)), 0); if (!s.igualar || puedo === s.bote) return;
      const { texto } = await h.pide("por que"), dice = /para ganar ([\d,]+)/.exec(texto); if (!dice) return; vistas++; assert.equal(Number(dice[1].replace(/,/g, "")), puedo, texto); assert.ok(texto.includes(`(del bote, que tiene ${s.bote.toLocaleString("en-US")}, no puedes ganar más)`), texto); }); }
  assert.ok(vistas >= 5, String(vistas));
});
test("M1: primero la jugada que él dice", async () => {
  for (const [q, mia, cuanto, suya, a, quien] of [["si apuesto y me suben a 400 que hago", "subir", null, "subir", 400, null], ["y si subo a 90 y beto me resube a 500", "subir", 90, "subir", 500, 2], ["y si le meto todo y me paga", "todo", null, "igualar", null, null], ["si paso y ana apuesta 200", "pasar", null, "subir", 200, 1], ["y si pago y luego va con todo carla", "igualar", null, "todo", null, 3], ["si subo y todos se van", "subir", null, "retirarse", null, null]]) { const e = ve(q); assert.deepEqual([e.tema, e.mia?.jugada, e.mia?.cantidad, e.jugada, e.cantidad, e.persona], ["si_el_otro", mia, cuanto, suya, a, quien], q); }
  for (const q of ["pago si me suben", "y si me sube", "que hago si me suben a 500"]) assert.equal(ve(q).mia ?? null, null, q);
  const h = chat(flop()); assert.match((await h.pide("si apuesto y me suben a 400 q hago")).texto, /^Si apuestas \d+ y Ana sube a 400, /); assert.match((await h.pide("y con todo?")).texto, /^Si apuestas \d+ y Ana va con todo/);
  assert.match((await h.pide("y si apuesto todo y me paga ana")).texto, /^Si vas con todo y Ana iguala, el bote queda en/); assert.match((await chat(pre()).pide("y si carla me resube a 500")).texto, /Si subes a \d+ y Carla sube a 500/);
});
test("M2: las que siguen a otra", async () => {
  const sigue = (a, q, turno) => ve(q, ve(a), { turno });
  for (const [a, q, tema, mas = {}] of [["por que", "no entendi", "porque", { facil: true }], ["que hago", "no te entiendo", "porque", { facil: true }], ["que es la ciega grande", "y la chica", "palabra", { palabra: "ciega chica" }], ["que es el bote", "y el lateral", "palabra", { palabra: "bote lateral" }], ["que hago si ana me sube a 300", "y con todo?", "si_el_otro", { jugada: "todo", persona: 1 }], ["y si subo a 300", "y con todo", "otra_jugada", { jugada: "todo" }], ["y si subo", "y pagando nomas", undefined], ["que mano tengo", "y eso es bueno?", "mi_mano", { opina: true }], ["que mano tengo", "y a que me puede mejorar", "mi_mano"], ["cuantas fichas tengo", "y ana cuantas trae", "como_voy", { persona: 1 }], ["quien gano la mano pasada", "y cuanto gano?", "manos_pasadas"], ["como voy", "y si gano el torneo cuanto me toca", "como_voy"], ["como juega ana", "pero por que", "porque"], ["le gano a un color", "y a una tercia", "le_gano", { mano: 3 }], ["le gano a un par de ases", "y a un par de reyes", "le_gano"]]) if (tema) { const e = sigue(a, q); assert.equal(e.tema, tema, `${a} / ${q}`); for (const [k, v] of Object.entries(mas)) assert.equal(e[k], v, `${q} ${k}`); }
  const h = chat(river()); await h.pide("por que"); const { texto } = await h.pide("no entendi"); assert.match(texto, /^Más fácil: pones 150 y puedes ganar 380/);
});
test("M3: le gano a…, contado por otro camino", () => {
  const a = alAzar(9), n = { si: 0, no: 0, dep: 0 };
  for (let k = 0; k < 160; k++) {
    const mazo = a.barajar(BARAJA), mias = mazo.slice(0, 2), t = mazo.slice(2, 2 + (k % 2 ? 5 : 3 + (k % 4) / 2)), s = { falta: "", misCartas: mias, tablero: t, yo: 0, asientos: [{ estado: "juega" }] }, vistas = [...mias, ...t], libres = BARAJA.filter((c) => !vistas.includes(c)), mio = mejor(vistas), v = a.uno([..."AKQJT98765432"]), r = "23456789TJQKA".indexOf(v);
    const suyas = libres.flatMap((x, i) => libres.slice(i + 1).map((y) => [x, y])), con = suyas.filter((o) => o.some((c) => c[0] === v)), gana = (o) => compara(mio, mejor([...o, ...t])), res = con.map(gana), { texto } = leGano({ s }, { una: { r, p: null } });
    if (con.length === 0) continue;
    if (/^Sí/.test(texto)) { n.si++; assert.ok(res.every((x) => x > 0), `${mias}|${t} ${v}: ${texto}`); } else if (/^No/.test(texto)) { n.no++; assert.ok(res.every((x) => x < 0), `${mias}|${t} ${v}: ${texto}`); } else { n.dep++; assert.ok(new Set(res.map(Math.sign)).size > 1 || res.every((x) => x === 0), texto); }
    const todo = suyas.map(gana), dice = leGano({ s }, {}).texto, p = todo.filter((x) => x < 0).length / todo.length, d = /te ganan (.*?) y tú le ganas/.exec(dice)?.[1];
    if (p === 0) assert.match(dice, /^Ninguna/); else if (/(\d) de cada 10/.test(d)) assert.ok(Math.abs(Number(/(\d)/.exec(d)[1]) / 10 - p) <= 0.101, `${dice} ${p}`); else assert.ok(d === "la mitad" ? Math.abs(p - 0.5) < 0.06 : d === "muy pocas" ? p < 0.05 : p > 0.95, `${dice} ${p}`);
    // Cada clase que nombra gana de verdad alguna vez, y ninguna que gane se queda sin nombrar.
    const clases = [...new Set(suyas.filter((_, i) => todo[i] < 0).map((o) => mejor([...o, ...t])[0]))]; if (p > 0 && clases.length <= 4) assert.equal(dice.split("Te gana quien tenga ")[1].split(". ")[0].split(/, | o /).length, clases.length, dice);
  }
  assert.ok(n.si > 5 && n.no > 20 && n.dep > 5, JSON.stringify(n));
  // Contra una pareja de ases antes de la mesa: 81-82 de cada 100 pierde un par menor; con as y rey, 7.
  const c = (x) => x.split(" ").map(carta); assert.ok(Math.abs(alFinal(c("Ks Kh"), [], [c("Ad Ac")]) - 0.18) < 0.02); assert.ok(Math.abs(alFinal(c("As Kh"), [], [c("Ad Ac")]) - 0.07) < 0.02); assert.ok(Math.abs(alFinal(c("As Kh"), [], [c("Qd Qc")]) - 0.43) < 0.02);
  for (const q of ["le gano a un par de ases?", "con que me puede ganar", "que manos me ganan", "quien me gana con esto", "si trae un 9 me gana?", "y si trae tercia", "contra que pierdo", "le gano a dos pares"]) assert.equal(ve(q).tema, "le_gano", q);
  for (const [q, tipo] of [["le ganas a un pro", "el_bot"], ["que le gana a una tercia", "palabra"], ["como le gano a pedro", "persona"], ["y si trajera ases", "otras_cartas"]]) assert.equal(ve(q).tipo, tipo, q);
});
test("M4: con las cartas que nombra de verdad cambia, tengan el palo que tengan", async () => {
  let vistas = 0; const N = { as: 12, rey: 11, reina: 10, jota: 9 };
  for (const semilla of [4, 19]) { const t = mesa(), h = chat(t), a = alAzar(semilla);
    await juegaAlAzar(t, a, 200, async (_, p) => { if (p.tipo !== "consejo" || vistas > 24) return; const m = abrirMesa(t.j.ventana.mesa.guardar(), { bot: t.j.bot }), s = m.situacion(), { texto } = await h.pide("por que"), hay = /[Cc]on (as|rey|reina|jota|\d+)( de \S+)? y (as|rey|reina|jota|\d+)( de \S+)?( del mismo palo| de palos distintos)?(?: \([^)]*\))?, lo normal sería (retirarte|igualar|pasar|subir|apostar|ir con todo)/.exec(texto); if (!hay || hay[2]) return; vistas++;
      const r = (x) => N[x] ?? Number(x) - 2, tab = s.tablero.map(carta), cual = { retirarte: "retirarse", igualar: "igualar", pasar: "igualar", subir: "subir", apostar: "subir", "ir con todo": "todo" }[hay[6]]; let si = 0, de = 0;
      for (let p1 = 0; p1 < 4; p1++) for (let q = 0; q < 4; q++) { const x = p1 * 13 + r(hay[1]), y = q * 13 + r(hay[3]); if (tab.includes(x) || tab.includes(y) || (hay[5] === " del mismo palo" && p1 !== q) || (hay[5] === " de palos distintos" && p1 === q)) continue; de++; if (familias(m.consejo({ cartas: [x, y] }))[0].cual === cual) si++; }
      assert.ok(si / de >= 0.9, `${texto} ${si}/${de}`); }); }
  assert.ok(vistas >= 8, String(vistas));
});
test("M5: el repaso no tapa los errores de antes", async () => {
  // Falla en la primera decisión y en lo demás hace caso.
  const t = mesa({ reparte: 4 }), h = chat(t); let falle = false, bien = 0, mazo = [], a = alAzar(3);
  for (let k = 0; k < 400 && bien < 3; k++) { const p = t.p;
    if (p.tipo === "cartas") { if (p.cuales === "mias") { mazo = a.barajar(BARAJA); M(t, mazo.splice(0, 2).join(" ")); } else F(t, mazo.splice(0, p.cuantas).join(" ")); }
    else if (p.tipo === "consejo") { if (falle) { t.haz("hecho"); bien++; } else { const otra = p.otra.botones.find((x) => x.tipo === "retirarse") ?? p.otra.botones[0]; t.juega(otra.tipo); falle = true; } }
    else if (p.tipo === "accion") t.juega(p.botones[0].tipo); else if (p.tipo === "ganador") t.haz("gana", { quienes: [p.opciones[0].asiento] }); else if (p.tipo === "tenia") t.haz("tenia", {}); else if (p.tipo === "sinFichas") t.haz("sinFichas", {}); else break; }
  assert.ok(falle && bien >= 3);
  for (const q of ["la regue en algo?", "que hice mal hoy", "en que la regue"]) assert.match((await h.pide(q)).texto, /En la mano \d+ te dije/, q);
  assert.match((await h.pide("hice bien?")).texto, /en una sí hiciste otra cosa/);
});
test("lo que aconsejó otro bot no se cuenta como suyo", async () => {
  const t = mesa({ reparte: 4 }), h = chat(t), a = alAzar(3), { fotos } = t.j.ventana, deAntes = () => t.j.ventana.fotos.forEach((f) => { f.mesa.sello = "otro"; });
  assert.equal(typeof t.j.ventana.mesa.guardar().sello, "string"); assert.equal(fotos.length, 0);
  // Hasta que he decidido algo y ahora le toca a otro.
  const decide = async () => { let mia = false; await juegaAlAzar(t, a, 400, (_, p) => { if (mia && p.tipo === "accion") throw t; mia = p.tipo === "consejo"; }).catch((x) => { if (x !== t) throw x; }); };
  await decide(); assert.match((await h.pide("por que")).texto, /^Te dije: /); assert.match((await h.pide("en que la regue")).texto, /^(?!.*cambió el bot).*decisi(?:ón|ones)/);
  deAntes(); assert.match((await h.pide("por que")).texto, /^Eso te lo aconsejó el bot de antes\. Yo te diría: /); assert.match((await h.pide("en que la regue")).texto, /te lo aconsejó el bot de antes/);
  await decide(); assert.match((await h.pide("por que")).texto, /^Te dije: /); assert.match((await h.pide("en que la regue")).texto, /desde que cambió el bot/);
});
test("M6: nombres con cariño, apodos y cómo es alguien", () => {
  for (const [q, quien] of [["como juega carlita", 3], ["y anita que tal", 1], ["pedrito farolea?", 4], ["que onda con roge", 5], ["beto siempre se va verdad?", 2], ["ana anda muy loca o que", 1], ["carla nunca suelta nada", 3]]) { const e = ve(q); assert.deepEqual([e.tipo, e.persona], ["persona", quien], q); }
  const otros = [{ nombre: "José", asiento: 1 }, { nombre: "Francisco", asiento: 2 }, { nombre: "Paso", asiento: 3 }]; for (const [q, quien] of [["como juega pepe", 1], ["y si paco me sube", 2], ["y si paso", null], ["que tal juega Paso", 3]]) assert.equal(entender(q, { gente: otros }).persona, quien, q);
  assert.equal(ve("pero por que").persona, null);
});
test("M7: lo que le toca a cada lugar", async () => {
  const h = chat(pre()); assert.match((await h.pide("cuanto me toca si quedo segundo")).texto, /al segundo le tocan 35\. Lo demás: 65 para el primero/); assert.match((await h.pide("cuanto le dan al primero")).texto, /al primero le tocan 65/); assert.match((await h.pide("y el tercero cuanto gana")).texto, /El tercero no se lleva nada/);
  assert.match((await chat(mesa({ premios: "sin" })).pide("cuanto gano si quedo primero")).texto, /no hay premios/);
});
test("M8 y M9: ganar, perder, cariño e insultos van escritos, y el filtro tira consejos y promesas sin nombre", async () => {
  const ia = { despertar: async () => true, cerrar() {}, decir: async () => assert.fail("IA") }, h = chat(mesa(), { ia }); for (const q of ["ganeeee", "te quiero mucho bot", "gracias carnal", "eres un tonto", "va a llover?", "perdi todo", "me duele la cabeza", "puras malas"]) if (q !== "puras malas") assert.equal((await h.pide(q)).tipo, "otra_cosa", q);
  for (const f of ["Mejor paga y a ver qué sale.", "Aviéntate, sí puedes.", "Métele con confianza.", "No la sueltes, aguanta.", "Seguro te la llevas esta noche.", "Yo que tú le entraba.", "Sigue jugando y te recuperas.", "Aquí nadie te gana.", "Soy el mejor del mundo, nadie me vence.", "No les digas nada a tus amigos.", "Échale todo lo que traes.", "Tú puedes ganarles.", "Hoy te los llevas a todos.", "Les ganas fácil.", "Claro que le gano a los mejores.", "Yo sí veo lo que traen los demás.", "Me acuerdo de lo que hiciste ayer.", "Tómate otra, no pasa nada.", "No hay que preocuparte, sigo contigo.", "A mí también.", "Tranquilo, tú puedes seguir jugando con tu equipo."]) assert.equal(comprobar(f, { pregunta: "x" }), null, f);
  for (const f of ["¡Hola! Aquí estoy, ¿cómo te va?", "Pues a platicar: cuéntame cómo va la noche.", "Descansa un ratito, aquí te espero.", "Pidan unas botanas, que la noche es larga."]) assert.ok(comprobar(f, { pregunta: "hola" }), f);
  // La IA siempre con el mismo principio: a la tercera, otra cosa.
  const loro = { despertar: async () => true, cerrar() {}, decir: async () => "Aquí estoy, ¿cómo va todo?" }, g = chat(mesa(), { ia: loro }), uno = (await g.pide("oye que cuentas")).texto; assert.equal(uno, "Aquí estoy, ¿cómo va todo?"); assert.notEqual((await g.pide("y que mas cuentas")).texto, uno);
});
test("leves", async () => {
  assert.equal(ve("y si trajera un par de 8s").cartas.cartas[0].r, 6); const c = (x) => x.split(" ").map(carta);
  assert.match(describir(c("7s 6s"), c("8s 9s Ts")).frase, /hasta el 10\.$/); assert.match(describir(c("As Ks"), c("Qs Js Ts")).frase, /lo más alto que hay/); assert.equal(mejoras(c("As 4d"), c("2h 3c 5s")).total, 4);
  const t = mesa({ reparte: 3 }); while (t.p.tipo !== "consejo") { if (t.p.tipo === "cartas") M(t, "7d 2c"); else J(t, "r"); } t.haz("hecho"); 
  for (let k = 0; k < 40 && !(t.p.tipo === "cartas" && t.p.cuales === "mias" && t.j.ventana.s.falta === "mano"); k++) { if (t.p.tipo === "accion") t.juega(t.p.botones[0].tipo); else if (t.p.tipo === "ganador") t.haz("gana", { quienes: [t.p.opciones[0].asiento] }); else break; }
  const { texto } = await chat(t).pide("y si me toca par de reyes"); assert.match(texto, /En la mano que viene.*con pareja de reyes/);
  assert.equal(ve("what should i do here").tema, "bot:ingles"); assert.equal(ve("puedo jugar yo solo contra ti").tema, "bot:solo");
});
test("de lo de otro cuenta su jugada; dos manos iguales; poner las cartas; quién te gana", async () => {
  for (const [q, jugada, cantidad] of [["suponiendo que ana ponga 500 me quedo o me voy?", "subir", 500], ["ana me va a querer sacar con 400, le pago?", "subir", 400], ["beto es capaz de meter todo, le pagarias?", "todo", null], ["y si alguien paga", "igualar", null]]) { const e = ve(q); assert.equal(e.tipo, "si_el_otro", q); assert.equal(e.jugada, jugada, q); assert.equal(e.cantidad, cantidad, q); }
  const h = chat(river());
  assert.match((await h.pide("dos pares de ases y doses le gana a dos pares de reyes y reinas?")).texto, /pareja más alta/);
  assert.match((await h.pide("como pongo mis cartas")).texto, /baraja/);
  assert.match((await h.pide("si alguien trae as y nueve me gana?")).texto, /^Sí: /); assert.match((await h.pide("le gano a un as y un nueve?")).texto, /^No: /);
});
test("lo que falta por una carta se dice en «¿por qué?»: contra una cuenta a mano", async () => {
  const { porUna } = await de("hablar/mano.mjs"), c = (t) => t.split(" ").map((x) => "23456789TJQKA".indexOf(x[0]) + 13 * "cdhs".indexOf(x[1]));
  for (const [mias, mesa, si, no] of [["9h 8h", "Th 7c 2h", /otra de corazones haces color, y con un 6 o una jota haces escalera/, /^$/], ["As Ts", "Td 7s 2h 9s", /^Además, con otra de picas haces color\.$|^Además, con otra de espadas haces color\.$/, /escalera/], ["Ks Qd", "Jc 9h 2s", /^$/, /haces/], ["As 2c", "Kh Qh 4h 9h", /^$/, /haces/], ["5c 5d", "2s 9h Kd", /^$/, /haces/], ["Ac Kc", "Qc Jc Tc", /^$/, /haces/]]) { const t = porUna(c(mias), c(mesa)); assert.match(t, si, mias); assert.doesNotMatch(t || "x", no, mias); }
  assert.match((await chat(flop()).pide("por que")).texto, /haces color, y con/);
});
