// La prueba más dura de la lectura: se juegan manos al azar directamente en el núcleo, cada jugada se escribe de una de las
// muchas formas que tiene una persona de decirla, y se teclea. Si el programa la acepta, tiene que quedar exactamente lo
// que pasó; si no la entiende, no puede haber cambiado nada.   SEGUNDOS=60 node --test pruebas/ida-y-vuelta.test.mjs
import assert from "node:assert/strict";
import { test } from "node:test";
import { abrirMesa, codigo } from "../nucleo.mjs";
import { Sesion, bot } from "./aparato.mjs";
import { alAzar } from "./azar.mjs";

const SEGUNDOS = Number(process.env.SEGUNDOS ?? 8);
const { r, de, entre, barajar } = alAzar(Number(process.env.SEMILLA ?? 7));
const VALOR = "2 3 4 5 6 7 8 9 10 j q k a".split(" "), EN_LETRA = "dos tres cuatro cinco seis siete ocho nueve diez jota reina rey as".split(" ");
const PALO = [["t", "♣", "treboles"], ["d", "♦", "diamantes", "r"], ["c", "♥", "corazones", "h"], ["p", "♠", "picas", "e", "s"]];

/** Una carta como la escribiría alguien. Sin mezclar la c con la h, que eso se pregunta. */
function escrita(carta, larga) {
  const v = carta % 13, palo = PALO[(carta / 13) | 0];
  if (larga) return `${EN_LETRA[v]} de ${palo[2]}`;
  // «As» es también la palabra «as»: el de picas se escribe ap.
  const letra = de(palo[0] === "c" ? ["c", "c", "♥"] : [palo[0], palo[0], ...palo.slice(1, 2), ...palo.slice(3).filter((l) => l !== "s" || v !== 12)]);
  return `${v === 8 && r() < 0.3 ? "t" : VALOR[v]}${letra}`;
}
function cartasEscritas(cartas) {
  const larga = r() < 0.1;
  const texto = cartas.map((c) => escrita(c, larga)).join(larga ? " " : de([" ", " ", "", ", "]));
  return r() < 0.1 ? texto.toUpperCase() : texto;
}

const FORMAS = {
  pasar: ["p", "p", "p", "paso", "pasa", "check", "0"],
  retirarse: ["p", "p", "p", "no va", "se retira", "fold", "tira", "no quiere", "fuera"],
  igualar: ["v", "v", "v", "va", "iguala", "paga", "call", "quiere", "la ve"],
  todo: ["t", "t", "todo", "all in", "con todo", "va con todo", "se va con todo", "mi resto"],
};
/** Nombres y apodos que empiezan como una carta, una jugada o una orden, que son los que se podrían confundir. */
const NOMBRES = `Ana Beto Caro Dani Eva Jesús José_Luis Karla Dora Tere Pepe Ricardo Rita Quique Andrés Asunción Tomás Valeria Pablo Toño Ada Adela Aracely Alex Kike Kata Kenia Jade Jorge Josefa
  Teo Tito Toto Tato Tacho Pato Paco Pau Pancho Pipe Popi Paz Vale Vero Vito Vanesa Vicky Víctor Nadia Noé Noa Nora Nohemí Félix Flor Fina Fico Dos_Santos Resti Betina Igor Ignacio Todor Checo Chema
  Callie Lola Lorena Laura Miguel Mía Simón Silvia Sandra Yolanda Yoli Yona Susana Subiela Medina Bobby Gael Gabo Memo Mesalina Ayuso Cielo Cecilia Llanos Levi Recaredo Premi Vuelta Corina Diego Diana
  Ernesto Esteban Hugo Hilda Selene Sixto Octavio Nuria Tresa Asia Reyes Reinaldo Damaso Jotaro`.split(/\s+/).map((n) => n.replaceAll("_", " "));
const NADIE = [".", ".", ".", "nadie mas", "el resto no va", "los demas no van", "no va nadie mas", "todos pasan"];

/** Cómo se escribe esa jugada: el texto, y si acaba en una palabra que se tragaría un número o un nombre que venga detrás. */
function dicha({ tipo, a }, s) {
  const cantidad = (n) => (n >= 1000 && r() < 0.3 ? `${Math.floor(n / 1000)}${de([",", "."])}${String(n % 1000).padStart(3, "0")}` : String(n));
  if (tipo === "igualar" && r() < 0.2 && s.igualar > 0) return { texto: de([`${cantidad(s.apuesta)}`, `iguala ${s.apuesta}`, `paga ${s.apuesta}`, `call ${s.apuesta}`]) };
  if (tipo === "subir") {
    const mas = a - s.apuesta, formas = [cantidad(a), cantidad(a), cantidad(a), `sube a ${cantidad(a)}`, `sube ${a}`, `apuesta ${a}`, `pone ${a}`, `raise ${a}`, `+${mas}`, `sube ${mas} mas`, `${mas} mas`];
    // «774 mi resto», si 774 son todas las suyas, es él: si el que va con todo es el siguiente, hay que nombrarlo.
    if (a === s.maximo) return r() < 0.6 ? { texto: de(FORMAS.todo), palabra: true } : de([{ texto: `t${a}` }, { texto: `todo ${a}` }, { texto: cantidad(a), palabra: true }]);
    return { texto: de(formas) };
  }
  const texto = de(FORMAS[tipo]);
  return { texto, palabra: texto.length > 1 && texto !== "0" };
}

/** Una jugada al azar de las que permiten las reglas. */
function cualquiera(s) {
  const q = r();
  if (s.igualar === 0) return q < 0.6 ? { tipo: "pasar" } : q < 0.63 ? { tipo: "retirarse", gratis: true } : sube(s);
  return q < 0.45 ? { tipo: "retirarse" } : q < 0.8 ? { tipo: "igualar" } : sube(s);
}
function sube(s) {
  if (!s.puede.subir || s.maximo <= s.apuesta) return { tipo: s.igualar > 0 ? "igualar" : "pasar" };
  if (r() < 0.15) return { tipo: "subir", a: s.maximo };
  return { tipo: "subir", a: Math.min(s.maximo, Math.max(s.minimo, entre(s.minimo, Math.min(s.maximo, s.minimo * 4 + s.bote)))) };
}

/** Lo que queda en la mesa, sin los sorteos del bot. */
const loQueImporta = (mesa) => {
  const { azar, ficha, mano, ...resto } = mesa.guardar();
  return { ...resto, mano: mano && { ...mano, sorteo: null } };
};

test("lo que se teclea de cualquier forma es lo que pasó", (t) => {
  const fin = Date.now() + SEGUNDOS * 1000, cuenta = { manos: 0, lineas: 0, rechazadas: 0 }, dudas = new Map();
  while (Date.now() < fin) {
    const cuantos = entre(1, 5), nombres = barajar(NOMBRES).slice(0, cuantos), ciegas = de([[10, 20], [10, 20], [5, 10], [25, 50], [1, 2], [50, 100]]), torneo = r() < 0.7;
    const fichas = Array.from({ length: cuantos + 1 }, () => ciegas[1] * entre(4, 100) + (r() < 0.2 ? entre(0, ciegas[1]) : 0));
    const sesion = Sesion.mesa([nombres.join(", ") + (cuantos === 1 ? "," : ""), fichas.join(" "), ciegas.join(" "), torneo ? "" : "sin torneo", ...(torneo ? [de(["", "nunca", "3 manos"])] : []), de([...nombres, ""])], { semilla: cuenta.manos + 1 });
    assert.ok(sesion.charla.partida, sesion.pantalla.join("\n"));
    const { ventana } = sesion, clave = (i) => ventana.v.claves[i];

    for (let mano = 0; mano < 12 && !ventana.acabo(); mano++, cuenta.manos++) {
      // La verdad: la misma mesa, jugada directamente en el núcleo.
      const verdad = abrirMesa(ventana.mesa.guardar(), { bot });
      let linea = "", trasPalabra = false, puestas = false, mazo = barajar(Array.from({ length: 52 }, (_, c) => c));
      const mias = mazo.splice(0, 2);
      verdad.empezarMano();
      const cuando = de([0, 0, 0, 0, 1, 2]); // mis cartas, al principio o después de alguna jugada
      let jugadas = 0;

      /** Teclea lo que haya escrito. Si no lo entiende, lo repite de la forma más sencilla. */
      const teclear = (sencilla) => {
        if (linea === "") return;
        const antes = JSON.stringify(ventana.guardar()), dice = sesion.escribe(linea);
        cuenta.lineas++;
        assert.ok(!dice.some((l) => /undefined|NaN|null|por dentro/.test(l)), `${linea}: ${dice.join(" / ")}`);
        if (/^No apunté nada/.test(dice[0] ?? "")) {
          cuenta.rechazadas++;
          assert.equal(JSON.stringify(ventana.guardar()), antes, `rechazó «${linea}» y cambió algo`);
          dudas.set(linea, dice[0]);
          const otra = sesion.escribe(sencilla);
          assert.ok(!/^No apunté nada/.test(otra[0] ?? ""), `ni la forma sencilla «${sencilla}» de «${linea}»: ${otra[0]}\n${sesion.pantalla.slice(-14).join("\n")}`);
        }
        linea = "";
        sencillo = "";
        trasPalabra = false;
        if (verdad.situacion().falta !== "terminar") assert.deepEqual(loQueImporta(ventana.mesa), loQueImporta(verdad), sesion.pantalla.slice(-14).join("\n"));
      };
      let sencillo = "";
      const poner = (texto, facil, pegado = false) => {
        linea += (linea === "" || pegado ? "" : de([" ", " ", " ", ", ", "  ", " y "])) + texto;
        sencillo += (sencillo === "" ? "" : " ") + facil;
      };

      for (;;) {
        const s = verdad.situacion();
        if (s.falta === "terminar" || (s.falta === "resultado" && (puestas || jugadas > 0))) break;
        // Con las ciegas puede bastar para que todos estén con todo: entonces solo se dicen las cartas.
        if (!puestas && (jugadas >= cuando || ["mis cartas", "flop", "resultado"].includes(s.falta))) {
          if (r() < 0.3) teclear(sencillo);
          poner(cartasEscritas(mias), mias.map((c) => VALOR[c % 13] + PALO[(c / 13) | 0][0]).join(" "));
          verdad.cartas({ mias });
          puestas = true;
          if (r() < 0.5) teclear(sencillo);
          continue;
        }
        if (s.falta in { flop: 1, turn: 1, river: 1 }) {
          const salen = mazo.splice(0, s.falta === "flop" ? 3 : 1);
          if (r() < 0.6) teclear(sencillo);
          poner((r() < 0.15 ? `${s.falta}${de([" ", ": "])}` : "") + cartasEscritas(salen), salen.map((c) => VALOR[c % 13] + PALO[(c / 13) | 0][0]).join(" "));
          verdad.cartas({ mesa: salen });
          if (r() < 0.5) teclear(sencillo);
          continue;
        }
        if (s.meToca) {
          teclear(sencillo);
          // Lo mío, con Enter o escrito.
          if (r() < 0.6) {
            const { tipo, cantidad } = ventana.mesa.consejo().elegida;
            verdad.accion(null, { tipo, ...(tipo === "subir" || tipo === "apostar" ? { a: cantidad } : {}) });
            assert.ok(!/^No apunté/.test(sesion.escribe("")[0]));
            if (verdad.situacion().falta !== "terminar") assert.deepEqual(loQueImporta(ventana.mesa), loQueImporta(verdad), sesion.pantalla.slice(-8).join("\n"));
            jugadas++;
            continue;
          }
        }
        // Los que hablan desde aquí: a veces se calla a los que pasan, y a veces los que quedan son un punto.
        const callados = [];
        let s2 = s, jugada;
        for (;;) {
          jugada = cualquiera(s2);
          const pasa = !jugada.gratis && (jugada.tipo === "pasar" || jugada.tipo === "retirarse");
          if (!pasa || s2.meToca || callados.length > 3 || r() < 0.4) break;
          const antes = verdad.guardar();
          verdad.accion(null, jugada);
          const s3 = verdad.situacion();
          callados.push(s2.turno);
          if (s3.turno === null || s3.calle !== s2.calle || s3.meToca || s3.falta !== "accion") {
            // No falta nadie más en esta ronda antes que yo: se puede decir con un punto.
            jugada = null;
            break;
          }
          s2 = s3;
        }
        if (jugada === null) {
          const nadie = de(linea.endsWith("no va") ? ["."] : NADIE); // «no va» y «nadie mas» seguidos dicen otra cosa
          poner(nadie, ".");
          trasPalabra = false;
          jugadas += callados.length;
          if (r() < 0.6) teclear(sencillo);
          continue;
        }
        const nombre = callados.length > 0 || r() < 0.35 || trasPalabra, i = s2.turno, forma = dicha(jugada, s2), persona = s2.asientos[i].nombre;
        const facil = `${clave(i)} ${{ pasar: "p", retirarse: jugada.gratis ? "no va" : "p", igualar: "v", subir: jugada.a === s2.maximo ? "t" : jugada.a }[jugada.tipo]}`;
        const texto = jugada.gratis ? de(["no va", "se retira", "fold", "tira", "fuera"]) : forma.texto;
        if (nombre) poner(`${i === s2.yo ? "yo" : de([clave(i), clave(i), persona, persona.toLowerCase(), persona.toUpperCase()])}${/^[\d+]/.test(texto) ? de([" ", "", ": "]) : de([" ", " ", ": "])}${texto}`, facil);
        else poner(texto, facil);
        trasPalabra = forma.palabra || jugada.gratis || /[a-z]$/.test(texto) && texto.length > 1;
        verdad.accion(null, jugada.tipo === "subir" && jugada.a === s2.maximo ? { tipo: "todo" } : jugada);
        jugadas += callados.length + 1;
        if (r() < 0.45) teclear(sencillo);
      }

      // El final: los botes se reparten igual en los dos sitios.
      const s = verdad.situacion(), nombresDe = s.asientos.map((a) => a?.nombre);
      if (s.falta === "terminar") {
        verdad.terminarMano();
        teclear(sencillo);
      } else {
        teclear(sencillo);
        const ganan = s.botes.map((b) => (b.quienes.length === 1 ? b.quienes : barajar(b.quienes).slice(0, r() < 0.85 ? 1 : 2)));
        // Quien gana un bote se lleva todos aquellos en que está: así lo cuenta el dueño.
        const orden = [], pagado = ganan.map(() => null);
        s.botes.forEach((b, k) => {
          if (b.quienes.length === 1 || pagado[k]) return;
          orden.push(ganan[k]);
          s.botes.forEach((otro, j) => {
            const suyos = ganan[k].filter((i) => otro.quienes.includes(i));
            if (otro.quienes.length > 1 && !pagado[j] && suyos.length > 0) pagado[j] = suyos;
          });
        });
        s.botes.forEach((b, k) => { pagado[k] ??= b.quienes; });
        verdad.terminarMano({ ganadores: pagado });
        for (const quienes of orden) sesion.escribe(`${de(["", "", "gano "])}${quienes.map((i) => (i === s.yo ? "yo" : de([clave(i), nombresDe[i]]))).join(de([" ", " y ", ", "]))}`);
      }
      assert.deepEqual(loQueImporta(ventana.mesa), loQueImporta(verdad), sesion.pantalla.slice(-16).join("\n"));
    }
  }
  t.diagnostic(`${cuenta.manos} manos, ${cuenta.lineas} líneas, ${cuenta.rechazadas} no se entendieron`);
  if (process.env.DUDAS) for (const [linea, dice] of [...dudas].slice(0, Number(process.env.DUDAS))) t.diagnostic(`«${linea}» → ${dice}`);
  assert.ok(cuenta.rechazadas < cuenta.lineas * 0.02, `demasiadas sin entender: ${cuenta.rechazadas} de ${cuenta.lineas}`);
});
