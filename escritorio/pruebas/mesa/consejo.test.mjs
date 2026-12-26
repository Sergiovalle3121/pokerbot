// El consejo de la ventana tiene que ser el de json.mjs: con la misma semilla y las mismas manos, la misma jugada.
import assert from "node:assert/strict";
import { test } from "node:test";
import { BARAJA, Ventanita, alAzar, bot, de } from "./comun.mjs";
const { Json } = await de("json.mjs");
const PALO = { h: "c", d: "d", c: "t", s: "p" }, escribe = (cartas) => cartas.map((c) => (c[0] === "T" ? "10" : c[0].toLowerCase()) + PALO[c[1]]).join(" ");

test("al menos 300 decisiones al azar iguales a las de json.mjs", () => {
  let decisiones = 0;
  const tipos = {};
  for (let semilla = 1; decisiones < 400 && semilla < 200; semilla++) {
    const azar = alAzar(semilla), n = azar.entre(1, 5), fichas = Array.from({ length: n + 1 }, () => azar.uno([400, 900, 1500, 1500, 3000, 6000])), ante = azar.uno([0, 0, 0, 5]), premios = azar.uno(["dos", "dos", "uno", "sin"]), reparte = azar.entre(0, n);
    const t = Ventanita.mesa(n, { fichas, ante, premios, reparte, como: { semilla } }), json = new Json({ bot }), pide = (peticion) => JSON.parse(json.responder(JSON.stringify(peticion)));
    const jugadores = fichas.map((f, k) => ({ nombre: k === 0 ? "Yo mismo" : `Jugador ${k}`, fichas: f }));
    assert.equal(pide({ haz: "nueva", jugadores, yo: "Yo mismo", boton: jugadores[reparte].nombre, ciegas: [10, 20], ante, premios: { dos: [65, 35], uno: [100], sin: null }[premios], semilla }).bien, true);
    const linea = (texto) => { const r = pide({ haz: "linea", texto }); assert.equal(r.bien, true, `${texto}: ${r.error?.texto}`); return r; };
    let baraja = azar.barajar(BARAJA), ultimo = null;
    for (let paso = 0; paso < 120 && t.p.tipo !== "fin"; paso++) {
      const { p } = t;
      if (p.tipo === "cartas") {
        if (p.cuales === "mias") baraja = azar.barajar(BARAJA);
        const cartas = baraja.splice(0, p.cuantas);
        t.haz("cartas", { [p.cuales]: cartas });
        ultimo = linea(escribe(cartas));
      } else if (p.tipo === "ganador") {
        const gana = azar.uno(p.opciones), delJson = gana.asiento === 0 ? "yo" : gana.nombre;
        t.haz("gana", { quienes: [gana.asiento] });
        ultimo = linea(json.partida.ventana.s.falta === "resultado" ? delJson : `gano ${delJson}`);
      } else if (p.tipo === "sinFichas") {
        t.haz("sinFichas"); // la de texto no lo pregunta
      } else if (p.tipo === "consejo") {
        const { jugada } = ultimo.consejo, s = t.j.ventana.s;
        assert.deepEqual({ ...p.jugada, frecuencia: Math.round(p.jugada.frecuencia * 1e4) / 1e4 }, { tipo: jugada.tipo, pone: jugada.pone, a: jugada.a, frecuencia: jugada.frecuencia }, `semilla ${semilla}, paso ${paso}`);
        assert.ok(p.pon.includes(jugada.pone.toLocaleString("en-US")) || jugada.pone === 0, `${p.titular} ${p.pon}`);
        assert.equal(s.meToca, true);
        decisiones++;
        tipos[jugada.tipo] = (tipos[jugada.tipo] ?? 0) + 1;
        t.haz("hecho");
        ultimo = linea("");
      } else {
        // Si fui con todo, la ventana ya no pide las cartas de la mesa; la de texto, sí.
        const { falta, asientos } = json.partida.ventana.s;
        if (falta !== "accion" && asientos[0].estado === "todo dentro") linea(escribe(baraja.splice(0, falta === "flop" ? 3 : 1)));
        const [r, igual] = [azar.r(), p.botones.at(-1)];
        if (r < 0.25 && p.botones.length > 1) { t.juega("retirarse"); ultimo = linea("fold"); }
        else if (r < 0.75 || !p.subir) { t.juega(igual.tipo); ultimo = linea(igual.tipo === "pasar" ? "p" : "v"); }
        else if (r < 0.95 && p.subir.cantidades.length > 0) { const a = azar.uno(p.subir.cantidades); t.juega("subir", a); ultimo = linea(String(a)); }
        else { t.juega("todo"); ultimo = linea("t"); }
      }
    }
    assert.deepEqual(t.j.ventana.s.asientos.map((a) => a?.fichas), json.partida.ventana.s.asientos.map((a) => a?.fichas), "las mismas fichas al acabar");
  }
  console.log(`# ${decisiones} decisiones iguales: ${JSON.stringify(tipos)}`);
  assert.ok(decisiones >= 300);
});
