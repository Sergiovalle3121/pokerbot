// 64 mesas al azar: de 2 a 6 jugadores con fichas muy distintas (a veces menos que una ciega), el botón en
// cualquier sitio, de 1 a 6 premios, con ante o sin él y con ciegas que suben o no. Las 16 últimas tienen ciegas
// que el motor oficial no admite, como 1/3 y 2/5. En cada decisión se comparan los 546 números que ve la red (por
// su huella) y las diez probabilidades con los de otra copia del bot, escrita aparte por los revisores del proyecto
// a partir del código oficial. Los datos ya están guardados.
import { createHash } from "node:crypto";
import { nuevaMesa } from "../nucleo.mjs";
import { cargarBot } from "../nucleo/modelo.mjs";
import { Cuenta, DE_LA_APP, esElGuardado, leerBrotli } from "./comun.mjs";
import { LETRAS } from "./oficial-motor.mjs";

const cuenta = new Cuenta("Mesas al azar"), bot = cargarBot(DE_LA_APP), mesas = JSON.parse(leerBrotli("mesas-al-azar.json.br").toString("utf8"));
const cartas = (texto) => [...texto].map((l) => LETRAS.indexOf(l)), segun = {};
const mismo = esElGuardado(bot); // con otro bot, la red ve lo mismo pero contesta otra cosa
let decisiones = 0, manos = 0, peor = 0;
mesas.forEach((m, n) => {
  const mesa = nuevaMesa({
    bot, jugadores: m.fichas.map((fichas, i) => (fichas > 0 ? { nombre: `J${i}`, fichas } : null)), yo: null, premios: m.premios, boton: m.boton,
    ciegas: m.ciegas, niveles: m.niveles, manosEnElNivel: m.llevan, reglas: "oficial",
  });
  m.manos.forEach((mano, k) => {
    mesa.empezarMano({ ante: mano.ante });
    const suyas = mano.cartas.split(",").map(cartas), tablero = cartas(mano.tablero), oficial = Buffer.from(mano.oficial, "base64"), juegan = suyas.filter((c) => c.length).length;
    mano.jugadas.split(" ").filter(Boolean).forEach((jugada, d) => {
      const donde = () => `mesa ${n + 1}, mano ${k + 1}, jugada ${d + 1}`, s = mesa.situacion(), asiento = Number(jugada[0]);
      if (s.falta !== "accion") mesa.cartas({ mesa: tablero.slice(s.tablero.length, { flop: 3, turn: 4, river: 5 }[s.falta]) });
      cuenta.igual(s.turno, asiento, () => `${donde()}: a quién le toca`);
      const pide = { asiento, cartas: suyas[asiento] }, espera = oficial.subarray(24 * d, 24 * d + 24);
      cuenta.ver(createHash("sha256").update(mesa.entradas(pide)).digest().subarray(0, 4).equals(espera.subarray(0, 4)), () => `${donde()}: la red ve otra cosa`);
      const { jugadas, porque } = mesa.consejo(pide), p = new Array(10).fill(0);
      for (const j of jugadas) p[j.indice] = j.probabilidad;
      if (mismo && porque === "red") p.forEach((x, j) => {
        const aparta = Math.abs(x - espera.readUInt16LE(4 + 2 * j) / 65535);
        peor = Math.max(peor, aparta);
        cuenta.ver(aparta < 2e-5, () => `${donde()}: la jugada ${j} tiene probabilidad ${x} y tenía que tener ${espera.readUInt16LE(4 + 2 * j) / 65535}`);
      });
      decisiones++;
      segun[juegan] = (segun[juegan] ?? 0) + 1;
      mesa.accion(asiento, jugada[1] === "f" ? "retirarse" : jugada[1] === "c" ? "igualar" : { tipo: "subir", a: Number(jugada.slice(2)) });
    });
    const { falta, tablero: vistas } = mesa.situacion();
    if (falta === "resultado") mesa.cartas({ mesa: tablero.slice(vistas.length) });
    const vivos = mesa.situacion().asientos.filter((a) => a && ["juega", "todo dentro"].includes(a.estado)).map((a) => a.asiento);
    const { fichas } = mesa.terminarMano(falta === "resultado" ? { manos: Object.fromEntries(vivos.map((i) => [i, suyas[i]])) } : {});
    cuenta.igual(fichas.map((x) => x ?? 0), mano.final, `mesa ${n + 1}, mano ${k + 1}: fichas al acabar`);
    manos++;
  });
});
cuenta.acabar(`${mesas.length} mesas, ${manos} manos, ${decisiones} decisiones (según jugadores: ${Object.entries(segun).map(([k, x]) => `${k} ${x}`).join(", ")}). ${mismo ? `La mayor diferencia de probabilidad es ${(100 * peor).toFixed(4)} puntos.` : "Las probabilidades guardadas son de otro bot: no se comparan."}`);
