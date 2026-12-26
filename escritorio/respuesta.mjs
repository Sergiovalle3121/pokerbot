// Cómo se dice un consejo: qué hacer, cuántas veces lo hace con esa mano, el aviso que toque y el porqué.
import { juntaConO, mayuscula, miles } from "./texto.mjs";

const POCO = 0.005; // las jugadas que hace menos de una vez de cada 200 no se enseñan

/** Qué hacer, con las fichas exactas que hay que empujar. */
export function decirJugada({ tipo, cantidad, pone, todoDentro }) {
  switch (tipo) {
    case "retirarse": return "RETÍRATE";
    case "pasar": return "PASA (gratis)";
    case "igualar": return `IGUALA${todoDentro ? " CON TODO" : ""}: pon ${miles(pone)}`;
    case "apostar": return `APUESTA ${miles(cantidad)}`;
    case "subir": return `SUBE A ${miles(cantidad)}${pone === cantidad ? "" : ` (pon ${miles(pone)} más)`}`;
    default: return `TODO: pon ${miles(pone)}`;
  }
}

/** Una probabilidad, contada en veces. */
export function veces(p) {
  if (p >= 1 - POCO) return "siempre";
  if (p >= 0.95 || p < 0.05) return `${Math.max(1, Math.round(100 * p))} de cada 100 veces`;
  return `${Math.min(9, Math.max(1, Math.round(10 * p)))} de cada 10 veces`;
}

const FAMILIA = { apostar: "subir", pasar: "igualar" };
const enPrimera = ({ tipo, cantidad }, { apuesta, igualar }) => ({
  retirarse: "me retiro", pasar: "paso", igualar: igualar > 0 ? "igualo" : "paso", todo: "voy con todo",
})[tipo] ?? `${apuesta === 0 ? "apuesto" : "subo a"} ${miles(cantidad)}`;

/** Las dos líneas de siempre: qué hacer y cuántas veces lo hace. `situacion`, la del núcleo en ese momento. */
export function lineasDelConsejo({ elegida, jugadas, porque }, situacion) {
  const primera = `>> ${decirJugada(elegida)}`;
  if (porque === "ausentes") return [primera, "   Los que faltan no están: con lo mínimo te llevas las ciegas."];
  // Subir es subir, sea a 350 o a 425: se cuentan juntas, y los tamaños se ven en «porque». Vienen de más a menos.
  const familias = new Map();
  for (const jugada of jugadas) {
    const cual = FAMILIA[jugada.tipo] ?? jugada.tipo, hay = familias.get(cual);
    if (hay) hay.veces += jugada.probabilidad;
    else familias.set(cual, { jugada, veces: jugada.probabilidad });
  }
  const mia = familias.get(FAMILIA[elegida.tipo] ?? elegida.tipo);
  const otras = [...familias.values()].filter((f) => f !== mia && f.veces >= POCO).sort((a, b) => b.veces - a.veces);
  if (otras.length === 0) return [primera, "   Con esta mano, siempre."];
  const como = otras[0].veces > mia.veces ? "Esta vez toca lo menos habitual, a propósito, para que no te lean"
    : mia.veces >= 0.95 ? "Casi siempre" : mia.veces >= 0.6 ? "Lo normal" : "Es lo que más hago, por poco";
  return [primera, `   ${como}: ${veces(mia.veces)}. Las demás, ${juntaConO(otras.slice(0, 3).map((f) => enPrimera(f.jugada, situacion)))}.`];
}

/** Con quién se juega la última ronda, cuando el bot la calcula. */
export const elOtro = ({ asientos, yo }) => asientos.find((a) => vivo(a) && a.asiento !== yo)?.nombre ?? "el otro";

/** Cuándo la calcula, y con qué. El turn también, si lo pide el plan del bot. */
export const calculada = ({ calle }) => (calle === "river" ? "es la última carta y quedan dos" : "quedan dos y falta una carta");
export const conQue = (situacion) => `todas las manos que puede tener ${elOtro(situacion)}${situacion.calle === "river" ? "" : " y todas las cartas que pueden salir"}`;

/** De dónde sale el consejo: lo que enseña «porque». */
export function porQue({ fuerza, precio, bote, igualar, jugadas, porque }, situacion) {
  const cien = (p) => Math.round(100 * p), lineas = [`Contra una mano cualquiera, la tuya gana ${cien(fuerza.final)} de cada 100 veces.`];
  if (precio) {
    const premios = situacion.torneo && cien(precio.premios) - cien(precio.fichas) >= 2 ? ` (por los premios, ${cien(precio.premios)})` : "";
    lineas.push(`Pones ${miles(igualar)} para ganar ${miles(bote)}: te sale a cuenta si ganas ${cien(precio.fichas)} de cada 100${premios}.`);
  }
  const hago = jugadas.filter((j) => j.probabilidad >= POCO).map((j) => `${enPrimera(j, situacion)}, ${cien(j.probabilidad)}`);
  if (porque === "calculo") lineas.push(`${mayuscula(calculada(situacion))}: lo calculé con ${conQue(situacion)}.`);
  return [...lineas, `De cada 100 veces: ${hago.join(" · ")}.`];
}

// --- Los avisos -----------------------------------------------------------------------------------

const vivo = (a) => a?.estado === "juega" || a?.estado === "todo dentro";
const tenia = (a) => a.fichas + a.enElBote;

/**
 * El aviso de este momento, o null: { codigo, texto, corto }. Uno como mucho, el más serio. `corto` es lo que se dice
 * después de la primera vez: null es nada, y si no lo hay sale siempre entero. Los límites están medidos: ver diseno.md, 8.
 * Son de cuando juega la red. Si la última ronda está calculada, solo queda el de las fichas que nunca practicó.
 */
export function avisoDe(situacion, elegida, porque = "red") {
  if (porque === "ausentes") return null;
  const { asientos, yo, ciegas, calle, igualar } = situacion, mio = asientos[yo];
  const rivales = asientos.filter((a) => vivo(a) && a.asiento !== yo), juegan = asientos.filter((a) => vivo(a) || a?.estado === "retirado").length;
  const hondo = Math.round(Math.min(tenia(mio), Math.max(...rivales.map(tenia))) / ciegas[1]);
  if (hondo > 200) {
    const mucho = elegida.todoDentro || (igualar > 0 && igualar + mio.enLaRonda >= 0.5 * tenia(mio));
    if (calle === "river" && mucho && porque !== "calculo") return { codigo: "muy_hondo_ultima", texto: `CUIDADO: aquí se juegan ${hondo} ciegas a una carta, y con tantas fichas pago y voy con todo de más. Decide tú.` };
    return { codigo: "muy_hondo", texto: `CUIDADO: ${hondo} ciegas. Nunca practiqué con más de 200: tómalo como una idea.`, corto: `(cuidado: ${hondo} ciegas)` };
  }
  if (porque === "calculo") return null;
  if (juegan === 2 && hondo > 25) return { codigo: "entre_dos", texto: "Ojo: entre dos es donde más flojo juego. A gente normal le gano; un experto me ganaría.", corto: "(ojo: entre dos)" };
  if (hondo > 100) return { codigo: "hondo", texto: `Ojo: ${hondo} ciegas es más de lo que practiqué. A gente normal le gano; un experto me ganaría.`, corto: `(ojo: ${hondo} ciegas)` };
  if (juegan === 3 && calle === "river" && rivales.length === 1) return { codigo: "ultima_de_tres", texto: "Ojo: la última carta entre tres es donde más me equivoco.", corto: null };
  return null;
}

export const SIN_TORNEO = "Ojo: aprendí jugando torneos. Sin torneo a gente normal le gano, pero un experto me ganaría.";
export const CON_ANTE = "Ojo: nunca practiqué con ante. Entro en menos manos de las que debería.";
/** Los avisos que valen para toda la mesa: se dicen una vez, al empezar. */
export const avisosDeMesa = ({ torneo, ante }) => [
  ...(torneo ? [] : [{ codigo: "sin_torneo", texto: SIN_TORNEO }]),
  ...(ante > 0 ? [{ codigo: "ante", texto: CON_ANTE }] : []),
];
