// Los números que dice el chat, calculados por otro camino.
import assert from "node:assert/strict";
import { test } from "node:test";
import { BARAJA, alAzar, bot, chat, de, juegaAlAzar, mesa } from "./hablar-comun.mjs";
import { compara, mejor, sorteo, val } from "./otro-camino.mjs";
const { describir, mejoras } = await de("hablar/mano.mjs"), { abrirMesa, carta, codigo } = await de("nucleo.mjs"), { v10, familias, familia } = await de("hablar/decir.mjs"), { influye, dondeCambia } = await de("hablar/consejo.mjs");
const a = alAzar(31), partes = (t, i, n) => t.slice(i, i + n), veces = (texto) => (/(\d) de cada 10 veces/.exec(texto) ? Number(/(\d) de cada 10 veces/.exec(texto)[1]) / 10 : /la mitad de las veces/.test(texto) ? 0.5 : /casi siempre/.test(texto) ? 0.97 : /siempre/.test(texto) ? 1 : /casi nunca/.test(texto) ? 0.02 : /nunca/.test(texto) ? 0 : null);

test("la mano dicha en palabras es la que es, y lo de la mesa no se cuenta como suyo", () => {
  const NOMBRE = ["carta alta", "pareja", "dos parejas", "tercia", "escalera", "color", "full", "póker", "escalera de color"];
  for (let k = 0; k < 12000; k++) {
    // La mitad de las veces, con pocas cartas distintas para que salgan parejas, fulles y colores.
    const mazo = a.barajar(k % 2 ? BARAJA : BARAJA.filter((c) => "23478".includes(c[0]) || c[1] === "s")), n = 3 + (k % 3), mias = partes(mazo, 0, 2), t = partes(mazo, 2, n), d = describir(mias.map(carta), t.map(carta)), v = mejor([...mias, ...t]), dice = `${mias} | ${t}: ${d.frase}`;
    assert.equal(d.cat, v[0], dice);
    const m = mejor(t);
    if (n === 5 && compara(v, m) === 0) { assert.equal(d.mia, false, dice); continue; }
    // Es suya si sin sus cartas la mesa vale menos de esa clase, o si alguna de las cartas que la hacen es suya.
    const hacen = v[0] === 1 || v[0] === 3 || v[0] === 7 ? [v[1]] : v[0] === 2 ? [v[1], v[2]] : null, suya = hacen ? mias.some((c) => hacen.includes(val(c))) : true;
    assert.equal(d.mia, suya, dice);
    if (suya && v[0] > 0) assert.ok(d.corto.startsWith(NOMBRE[v[0]]), dice);
    if (/más alta que todas/.test(d.frase)) assert.ok(t.every((c) => val(c) < val(mias[0])), dice);
    if (/con la carta más alta de la mesa/.test(d.frase)) assert.equal(v[1], Math.max(...t.map(val)), dice);
    if (/nadie puede tener un color más alto/.test(d.frase)) {
      const palo = [..."shdc"].find((p) => [...mias, ...t].filter((c) => c[1] === p).length >= 5), alta = Math.max(...mias.filter((c) => c[1] === palo).map(val));
      assert.ok(BARAJA.filter((c) => c[1] === palo && val(c) > alta).every((c) => t.includes(c)), dice);
    }
  }
});
test("las cartas que mejoran", () => {
  for (const [mias, t, sale] of [["As 5s", "Ks 7s 2d", { 5: 9, 1: 6 }], ["Qs Jd", "Th 9c 2d", { 4: 8, 1: 6 }], ["7s 7d", "Kh 7c 2d", { 7: 1, 6: 6 }], ["As Kd", "Kh 7c 2d", { 3: 2, 2: 3 }], ["9s 8s", "7s 6s 2d", { 8: 2, 5: 7, 4: 6, 1: 6 }], ["As 3d", "Kh Kc 2d 9d", { 2: 6 }]]) {
    const m = mejoras(mias.split(" ").map(carta), t.split(" ").map(carta));
    assert.deepEqual(Object.fromEntries(m.por.map(([c, l]) => [c, l.length])), sale, `${mias} | ${t}`); assert.equal(m.libres, 52 - 2 - t.split(" ").length);
  }
  // Y siempre: cada una de esas cartas sube la mano, y ninguna de las otras da escalera, color o full que no estuviera ya en la mesa.
  for (let k = 0; k < 1500; k++) {
    const mazo = a.barajar(BARAJA), mias = partes(mazo, 0, 2), t = partes(mazo, 2, 3 + (k % 2)), m = mejoras(mias.map(carta), t.map(carta)), son = m.por.flatMap(([, l]) => l.map(codigo)), hoy = mejor([...mias, ...t]), d = describir(mias.map(carta), t.map(carta));
    for (const c of BARAJA) { if (mias.includes(c) || t.includes(c)) continue; const v = mejor([...mias, ...t, c]); if (son.includes(c)) assert.ok(compara(v, hoy) > 0); else if (v[0] >= 4) assert.ok(v[0] <= (d.mia ? hoy[0] : 0) || v[0] <= mejor([...t, c])[0], `${mias} ${t} ${c}`); }
  }
});

test("cuánto gana, el precio y las veces que dice «por qué»", async () => {
  let vistas = 0;
  for (const semilla of [3, 8, 21]) {
    const t = mesa(), h = chat(t), b = alAzar(semilla);
    await juegaAlAzar(t, b, 260, async (_, p) => {
      if (p.tipo !== "consejo" || b.r() < 0.45 || vistas > 60) return;
      vistas++;
      const uno = (await h.pide("¿por qué?")).texto, texto = /entro igualando/.test(uno) ? `${uno} ${(await h.pide("dime más")).texto}` : uno, s = t.j.ventana.s, gana = sorteo(s.misCartas, s.tablero, BARAJA, b.r), dice = `${s.misCartas} | ${s.tablero}: ${texto}`;
      assert.ok(uno.split(/(?<=[.?!]) (?=[A-ZÁÉÍÓÚ¿¡])/).length <= 6, dice); // la mano pueden ser dos frases
      if (!/doce manos/.test(texto)) assert.ok(Math.abs(veces(/una mano cualquiera (?:casi nunca gana|no gana nunca|gana [^,.]*)/.exec(texto)[0]) - gana) <= 0.075, `${dice} (${gana})`);
      const precio = /poner ([\d,]+) para ganar ([\d,]+) (?:sale a cuenta con|pide) ganar ([^,.]*)(, contando)?/.exec(texto);
      if (precio) {
        const [pone, hay] = [precio[1], precio[2]].map((n) => Number(n.replace(/,/g, ""))), mio = s.asientos[s.yo], puestas = s.asientos.reduce((x, q) => x + (q?.enElBote ?? 0), 0);
        assert.equal(pone, Math.min(Math.max(...s.asientos.map((q) => q?.enLaRonda ?? 0)) - mio.enLaRonda, mio.fichas), dice);
        // Solo lo que puedo ganar: de cada quien, hasta lo que yo tenga puesto.
        const tope = mio.enElBote + pone, alcanza = s.asientos.reduce((x, q) => x + (!q ? 0 : q === mio ? q.enElBote : Math.min(q.enElBote, tope)), 0);
        assert.equal(hay, alcanza, dice); if (alcanza < puestas) assert.match(texto, /no puedes ganar más/, dice);
        const justo = pone / (pone + hay), dicho = /1 de cada 20/.test(precio[3]) ? 0.05 : veces(precio[3]);
        if (precio[4]) assert.ok(dicho >= justo - 0.05, dice); else assert.ok(Math.abs(dicho - justo) <= 0.1, `${dice} (${justo})`);
      }
    });
  }
  assert.ok(vistas >= 40, String(vistas));
});
test("dónde cambia el consejo y lo que cuenta lo que recuerda, preguntando otra vez al bot", async () => {
  let cambian = 0, cuentan = 0;
  const t = mesa(), b = alAzar(5);
  await juegaAlAzar(t, b, 420, (_, p) => {
    if (p.tipo !== "consejo" || b.r() < 0.5) return;
    const m = abrirMesa(t.j.ventana.mesa.guardar(), { bot }), s = m.situacion(), c = m.consejo(), otra = dondeCambia(m, s, c), [hago] = familias(c);
    if (otra && otra !== "nunca") {
      cambian++;
      const j = m.consejo({ cartas: otra.cartas }), suma = {}; for (const x of j.jugadas) suma[familia(x)] = (suma[familia(x)] ?? 0) + x.probabilidad;
      const [mas] = Object.entries(suma).sort((x, y) => y[1] - x[1]); assert.notEqual(mas[0], hago.cual); assert.ok(mas[1] >= 0.5);
      assert.ok(otra.cartas.some((x) => s.misCartas.map(carta).includes(x)) || val(s.misCartas[0]) === val(s.misCartas[1]));
    }
    const i = influye(m, s, c, bot);
    if (i) { cuentan++; const g = m.guardar(); for (const k of Object.keys(g.personas[i.quien].sabe)) g.personas[i.quien].sabe[k] = 0; const v = familias(abrirMesa(g, { bot }).consejo()).find((f) => f.cual === hago.cual)?.veces ?? 0; assert.ok(Math.abs(v - i.antes) < 1e-6 && Math.abs(v - hago.veces) >= 0.15); }
  });
  assert.ok(cambian > 10, `cambian ${cambian}, cuentan ${cuentan}`);
});
test("«¿y si sube?» da el consejo que sale de verdad cuando sube", async () => {
  let iguales = 0;
  for (const semilla of [2, 6, 9, 14, 17, 23, 40, 44]) {
    const t = mesa({ rivales: 3 }), h = chat(t), b = alAzar(semilla); let hecho = false;
    await juegaAlAzar(t, b, 90, async (_, p) => {
      if (hecho || p.tipo !== "consejo") return;
      const s = t.j.ventana.s, otro = s.asientos.find((x) => x && x.asiento !== s.yo && x.estado === "juega");
      if (!otro) return;
      const { texto } = await h.pide(`y si ${otro.nombre} me sube a 400`), hay = /sube a 400(?: \([^)]*\))?, lo normal sería (.*?)\. Lo haría (.*?)[.;]/.exec(texto);
      if (!hay || /Yo me retiraría/.test(texto)) return;
      hecho = true; t.haz("hecho");
      while (t.p.tipo === "accion" && t.j.ventana.s.turno !== otro.asiento) t.juega(t.p.botones[0].tipo);
      t.juega("subir", 400); while (t.p.tipo === "accion") t.juega(t.p.botones[0].tipo);
      const c = t.j.ventana.mesa.consejo(), suma = {}; for (const x of c.jugadas) suma[familia(x)] = (suma[familia(x)] ?? 0) + x.probabilidad;
      const [mas] = Object.entries(suma).sort((x, y) => y[1] - x[1]);
      assert.match(hay[1], { retirarse: /^retirarte/, igualar: /^igualar/, subir: /^subir/, todo: /^ir con todo/ }[mas[0]]); assert.equal(hay[2], v10(mas[1])); iguales++;
    });
  }
  assert.ok(iguales >= 4, String(iguales));
});
test("cómo voy, los premios, las manos de antes y lo que se ha visto de cada quien", async () => {
  const t = mesa(), h = chat(t), b = alAzar(77), manos = []; let mias = null, antes = null; const visto = {};
  await juegaAlAzar(t, b, 330, (_, p) => {
    const s = t.j.ventana.s;
    if (s.falta !== "mano" && antes?.numero !== s.numero) { if (antes) cierra(antes, s, manos, visto); antes = { numero: s.numero, fichas: s.asientos.map((x) => x && x.fichas + x.enElBote) }; }
    if (antes?.numero === s.numero && s.falta !== "mano") { mias = s.misCartas; Object.assign(antes, { mias, historia: s.historia, asientos: s.asientos }); }
  });
  function cierra(m, s) { manos.push({ ...m, gana: s.asientos.map((x, i) => (x ? x.fichas + (x.enElBote ?? 0) - m.fichas[i] : 0)) }); }
  const s = t.j.ventana.s, yo = s.asientos[s.yo], tot = (x) => x.fichas + (x.enElBote ?? 0), con = s.asientos.filter((x) => x && tot(x) > 0), n = (x) => x.toLocaleString("en-US");
  const voy = (await h.pide("como voy")).texto, lugar = 1 + con.filter((x) => tot(x) > tot(yo)).length;
  assert.ok(voy.includes(`Tienes ${n(tot(yo))} fichas`), voy); assert.ok(voy.includes(["", "primer", "segundo", "tercer", "cuarto", "quinto", "sexto"][lugar] + ` lugar de ${con.length}`), voy); assert.ok(voy.includes(`${Math.round(tot(yo) / 20)} ciegas grandes`), voy);
  // Los premios, sorteando el orden de llegada según las fichas.
  const pr = (await h.pide("cuanto me toca de premio")).texto; let suma = 0;
  for (let k = 0; k < 20000; k++) { let q = [...con]; for (const premio of [65, 35]) { let r = b.r() * q.reduce((x, y) => x + tot(y), 0), i = 0; while ((r -= tot(q[i])) > 0) i++; if (q[i].asiento === s.yo) { suma += premio; break; } q.splice(i, 1); } }
  assert.ok(Math.abs(Number(/de cada 100 te tocarían de media unos (\d+)/.exec(pr)[1]) / 100 - suma / 20000 / 100) <= 0.02, `${pr} ${suma / 2e6}`);
  let sinDudas = 0;
  for (const m of manos.slice(-12)) {
    const { texto } = await h.pide(`que paso en la mano ${m.numero}`), mio = m.gana[s.yo];
    if (mio > 0) assert.ok(texto.includes(`La ganaste tú: ${n(mio)} fichas`), `${texto} ${mio}`); else if (mio < 0) assert.ok(texto.includes(`Tú perdiste ${n(-mio)}`), `${texto} ${mio}`);
    const [g, i] = m.gana.map((x, k) => [x, k]).sort((x, y) => y[0] - x[0])[0]; if (i !== s.yo && m.gana.filter((x) => x > 0).length === 1) { assert.ok(texto.includes(`Ganó ${s.asientos[i].nombre}, ${n(g)} fichas`), texto); sinDudas++; }
  }
  assert.ok(sinDudas > 2);
  for (const x of con.filter((y) => y.asiento !== s.yo)) {
    const { texto } = await h.pide(`como juega ${x.nombre}`), k = t.j.ventana.mesa.guardar().personas[x.asiento].sabe;
    // Las manos en que entró, contadas aquí una por una: las que el bot vio enteras o en que esa persona llegó a hablar.
    const suyas = manos.filter((m) => m.historia.some((q) => q.asiento === x.asiento && q.calle === "preflop" && ["subir", "igualar"].includes(q.tipo))).length;
    if (k.manos > 0) { assert.ok(texto.startsWith(`${x.nombre} entró en ${k.entro} de ${k.manos === 1 ? "la única mano" : `las ${k.manos} manos`} que le vi`), texto); assert.ok(Math.abs(suyas - k.entro) <= 1, `${x.nombre} ${suyas} ${k.entro}`); }
  }
});
test("el repaso cuenta las veces que hice otra cosa", async () => {
  const t = mesa(), h = chat(t), b = alAzar(12); let otras = 0, todas = 0;
  await juegaAlAzar(t, b, 160, (_, p) => { if (p.tipo === "consejo") todas++; });
  const f = t.j.ventana.fotos.filter((x) => /^· Tú: /.test(x.linea));
  assert.equal(f.length, todas - (t.p.tipo === "consejo" ? 0 : 0));
  for (const x of f) { const m = abrirMesa(x.mesa, { bot }), e = m.consejo().elegida, l = x.linea, que = /retir/.test(l) ? "retirarse" : /todo/.test(l) && !/iguala/.test(l) ? "todo" : /apuest|apost|sub/.test(l) ? "subir" : "igualar"; if (que !== familia(e)) otras++; }
  const { texto } = await h.pide("en que me he equivocado"), dice = /De tus (?:últimas )?(\d+) decisiones, en (\w+) hiciste/.exec(texto);
  assert.ok(dice, texto); assert.deepEqual([Number(dice[1]), dice[2] === "una" ? 1 : Number(dice[2])], [todas, otras], texto);
});
