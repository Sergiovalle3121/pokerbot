// Las reglas de una mano: ciegas, turnos, qué se puede hacer, botes y quién se lleva cada uno.
// Es lo mismo que crates/poker-engine/src/engine.rs, pero las cartas vienen de fuera.
// Una mano es un objeto con números y listas, sin nada más: se puede copiar y guardar.
import { ErrorDeMesa } from "./error.mjs";

export const ASIENTOS = 6;
/** Cómo está cada asiento en la mano. */
export const JUEGA = 0, RETIRADO = 1, TODO_DENTRO = 2, FUERA = 3;
export const CALLES = ["preflop", "flop", "turn", "river"];
/** Las diez jugadas de la red: retirarse, pasar o igualar, subir lo mínimo, seis tamaños del bote y todo. */
export const RETIRARSE = 0, IGUALAR = 1, TODO = 9;
const TAMANOS = [3300, 5000, 7500, 10000, 15000, 20000];

const suma = (lista) => lista.reduce((a, b) => a + b, 0);
const cada = (cuenta) => Array.from({ length: ASIENTOS }, (_, i) => cuenta(i));
/** Lo que hay en el bote. `sueltas` son las fichas que no puso nadie: solo las hay en las manos que ante.mjs le enseña a la red. */
export const bote = (mano) => suma(mano.total) + (mano.sueltas ?? 0);
export const sigueVivo = (mano, i) => mano.estado[i] === JUEGA || mano.estado[i] === TODO_DENTRO;

/** El primer asiento que cumple algo, dando la vuelta desde el siguiente a `desde`. */
export function siguiente(desde, cumple) {
  for (let k = 1; k <= ASIENTOS; k++) {
    const i = (desde + k) % ASIENTOS;
    if (cumple(i)) return i;
  }
  return -1;
}

function poner(mano, i, fichas, cuentaEnLaCalle = true) {
  const pone = Math.min(fichas, mano.fichas[i]);
  mano.fichas[i] -= pone;
  mano.total[i] += pone;
  if (cuentaEnLaCalle) mano.calle[i] += pone;
  if (mano.fichas[i] === 0 && mano.estado[i] === JUEGA) mano.estado[i] = TODO_DENTRO;
  return pone;
}

/**
 * Empieza una mano. `fichas` son las de los seis asientos: cero, quien no juega. `pequena` puede ser
 * -1 si esta mano nadie pone la ciega pequeña. Con `ciegaEntera`, si la ciega grande no tiene bastante,
 * los demás igualan la ciega entera, como en las mesas de verdad; sin ella, lo que haya puesto.
 */
export function repartir({ boton, pequena, grande, sb, bb, ante, fichas, ciegaEntera }) {
  const mano = {
    boton, pequena, grande, sb, bb, ante, inicio: [...fichas], fichas: [...fichas], total: cada(() => 0), calle: cada(() => 0),
    actuo: cada(() => -1), // ante qué apuesta habló por última vez en esta ronda
    estado: fichas.map((n) => (n > 0 ? JUEGA : FUERA)),
    apuesta: 0, subida: bb, // la última subida entera: lo menos que se puede volver a subir
    turno: -1, ronda: 0, acabada: false, corta: false, historia: [],
  };
  const juegan = fichas.filter((n) => n > 0).length;
  if (ante > 0) for (let i = 0; i < ASIENTOS; i++) if (fichas[i] > 0) poner(mano, i, ante, false);
  if (pequena >= 0) poner(mano, pequena, sb);
  poner(mano, grande, bb);
  mano.apuesta = Math.max(...mano.calle);
  mano.corta = ciegaEntera && mano.calle[grande] < bb;
  ciegaCorta(mano);
  seguir(mano, juegan === 2 ? boton : siguiente(grande, (i) => fichas[i] > 0), true);
  return mano;
}

/**
 * Con una ciega grande corta se iguala la ciega entera, o hasta donde se la puedan disputar dos: si solo
 * queda uno con fichas, no tiene que poner más de lo que hay enfrente.
 */
function ciegaCorta(mano) {
  if (!mano.corta || mano.ronda > 0 || mano.historia.some((h) => h.tipo === "subir")) return;
  const alcanzan = cada((i) => (sigueVivo(mano, i) ? mano.calle[i] + mano.fichas[i] : 0)).sort((a, b) => b - a);
  mano.apuesta = Math.max(...mano.calle, Math.min(mano.bb, alcanzan[1]));
}

const puedeHablar = (mano, i) => mano.estado[i] === JUEGA && mano.fichas[i] > 0;
export const leFalta = (mano, i) => puedeHablar(mano, i) && (mano.calle[i] < mano.apuesta || mano.actuo[i] !== mano.apuesta);

function rondaCerrada(mano) {
  const hablan = cada((i) => i).filter((i) => puedeHablar(mano, i));
  if (hablan.length === 0) return true;
  if (hablan.length === 1) return mano.calle[hablan[0]] >= mano.apuesta;
  return hablan.every((i) => mano.calle[i] === mano.apuesta && mano.actuo[i] === mano.apuesta);
}

/** A quién le toca después de `ultimo` (o él mismo, si `incluido`), o la ronda siguiente, o el final. */
function seguir(mano, ultimo, incluido = false) {
  mano.turno = -1;
  for (;;) {
    if (cada((i) => i).filter((i) => sigueVivo(mano, i)).length <= 1) break;
    if (!rondaCerrada(mano)) {
      mano.turno = incluido && leFalta(mano, ultimo) ? ultimo : siguiente(ultimo, (i) => leFalta(mano, i));
      return;
    }
    if (mano.ronda === 3) break;
    mano.ronda++;
    mano.apuesta = 0;
    mano.subida = mano.bb;
    mano.calle.fill(0);
    mano.actuo.fill(-1);
    ultimo = mano.boton;
    incluido = false;
  }
  mano.acabada = true;
}

// La ciega solo lleva decimales en las manos que hondo.mjs le enseña a la red.
export const minimo = (mano) => (mano.apuesta === 0 ? Math.ceil(mano.bb) : mano.apuesta + mano.subida);
export const maximo = (mano) => mano.calle[mano.turno] + mano.fichas[mano.turno];
export const paraIgualar = (mano) => Math.min(Math.max(0, mano.apuesta - mano.calle[mano.turno]), mano.fichas[mano.turno]);
/** Un todo dentro que no llega a una subida entera no deja volver a subir a quien ya habló. */
export const abierta = (mano) => mano.actuo[mano.turno] < 0 || mano.apuesta - mano.actuo[mano.turno] >= mano.subida;
const alguienPuedeIgualar = (mano) => cada((i) => i).some((i) => i !== mano.turno && mano.estado[i] === JUEGA && mano.calle[i] + mano.fichas[i] > mano.apuesta);

/** Los seis tamaños del bote, sin mirar si alcanzan las fichas. */
const deTamano = (mano) => {
  const alIgualar = bote(mano) + paraIgualar(mano);
  return TAMANOS.map((parte) => Math.max(mano.apuesta + Math.floor((alIgualar * parte + 9999) / 10000), minimo(mano)));
};
/** Cuando ir con todo es también otra de las jugadas, cuál: el bot oficial la llama por ese nombre. */
export const comoTodo = (mano) => {
  const tope = maximo(mano), cual = tope < minimo(mano) ? -1 : [minimo(mano), ...deTamano(mano)].findIndex((hasta) => hasta >= tope);
  return cual < 0 ? TODO : 2 + cual;
};

/** De cada jugada de la red, a cuánto llega en esta ronda; -1 si ahora no se puede. */
export function opciones(mano) {
  const i = mano.turno, tope = maximo(mano), menos = minimo(mano), salida = new Array(10).fill(-1), dichas = new Set();
  if (mano.apuesta > mano.calle[i]) salida[RETIRARSE] = mano.calle[i];
  salida[IGUALAR] = mano.calle[i] + paraIgualar(mano);
  if (tope <= mano.apuesta || !abierta(mano) || !alguienPuedeIgualar(mano)) return salida;
  const apuntar = (jugada, hasta) => {
    hasta = Math.min(hasta, tope);
    if (dichas.has(hasta)) return;
    dichas.add(hasta);
    salida[hasta === tope ? TODO : jugada] = hasta;
  };
  if (tope >= menos) {
    apuntar(2, menos);
    deTamano(mano).forEach((hasta, k) => apuntar(3 + k, hasta));
  }
  apuntar(TODO, tope);
  return salida;
}

/**
 * Lo que hace quien tiene el turno: "retirarse", "pasar", "igualar" o "subir" hasta `hasta` en total en
 * esta ronda. Con `permitir` se apunta también una subida que las reglas no dejan, si en la mesa la han dado
 * por buena. `escala` y `decir` son para los errores: cuántas unidades de aquí es una ficha y cómo se escribe.
 */
export function actuar(mano, tipo, hasta, { permitir = false, escala = 1, decir = String } = {}) {
  const i = mano.turno, antes = mano.apuesta, falta = antes - mano.calle[i];
  const no = (codigo, texto, cuanto) => { throw new ErrorDeMesa(codigo, texto, cuanto === undefined ? {} : { cantidad: cuanto / escala }); };
  let pone = 0;
  if (tipo === "igualar" && falta <= 0) tipo = "pasar";
  if (tipo === "retirarse") mano.estado[i] = RETIRADO;
  else if (tipo === "pasar") {
    if (falta > 0) no("falta", `No puede pasar: le faltan ${decir(falta)} para igualar.`, falta);
  } else if (tipo === "igualar") pone = poner(mano, i, falta);
  else if (tipo === "subir") {
    const tope = maximo(mano), menos = minimo(mano);
    if (!Number.isInteger(hasta)) no("cantidad", "Falta a cuánto sube.");
    if (hasta <= antes) no("cantidad", `Para subir tiene que pasar de ${decir(antes)}.`, antes);
    if (hasta > tope) no("fichas", `No tiene tantas fichas: como mucho puede llegar a ${decir(tope)}.`, tope);
    if (!alguienPuedeIgualar(mano)) no("nadie", "Nadie más puede poner fichas: aquí solo se puede igualar.");
    if (!permitir && !abierta(mano)) no("cerrada", "No puede volver a subir: la última subida no era entera.");
    if (!permitir && hasta < menos && hasta !== tope) no("minimo", `Lo menos que puede subir es a ${decir(menos)}.`, menos);
    pone = poner(mano, i, hasta - mano.calle[i]);
    const mas = hasta - antes;
    if ((antes === 0 && hasta >= mano.bb) || mas >= mano.subida) mano.subida = Math.max(mas, mano.bb);
    mano.apuesta = hasta;
  } else no("jugada", `No conozco la jugada «${tipo}».`);
  mano.actuo[i] = tipo === "subir" ? hasta : antes;
  const hecho = { ronda: mano.ronda, asiento: i, tipo, pone, hasta: mano.calle[i], bote: bote(mano) };
  mano.historia.push(hecho);
  ciegaCorta(mano);
  seguir(mano, i);
  return hecho;
}

// --- Los botes ------------------------------------------------------------------------------------

/** El bote principal y los de al lado: cuánto hay en cada uno y quién lo puede ganar. */
export function botes(mano) {
  const alturas = [...new Set(mano.total.filter((n) => n > 0))].sort((a, b) => a - b), lista = [];
  let antes = 0;
  for (const altura of alturas) {
    const ponen = cada((i) => i).filter((i) => mano.total[i] >= altura), cantidad = (altura - antes) * ponen.length;
    const quienes = ponen.filter((i) => sigueVivo(mano, i)), ultimo = lista.at(-1);
    // Lo que nadie vivo ha igualado se queda en el bote de antes.
    if (ultimo && (quienes.length === 0 || quienes.length === ultimo.quienes.length)) ultimo.cantidad += cantidad;
    else lista.push({ cantidad, quienes });
    antes = altura;
  }
  return lista;
}

/** Las fichas de cada uno al acabar. `ganan` dice, de cada bote, los asientos que se lo reparten. */
export function pagar(mano, ganan) {
  const fichas = [...mano.fichas], orden = (i) => (i + ASIENTOS - mano.boton - 1) % ASIENTOS;
  let juntos = null;
  const dar = () => {
    if (!juntos) return;
    const parte = Math.floor(juntos.cantidad / juntos.gana.length);
    juntos.gana.forEach((i, k) => { fichas[i] += parte + (k === 0 ? juntos.cantidad - parte * juntos.gana.length : 0); });
  };
  botes(mano).forEach(({ cantidad }, k) => {
    const gana = [...ganan[k]].sort((a, b) => orden(a) - orden(b));
    // Los botes seguidos que ganan los mismos se juntan antes de repartir: así no sobran más fichas.
    if (juntos && juntos.gana.join() === gana.join()) juntos.cantidad += cantidad;
    else {
      dar();
      juntos = { gana, cantidad };
    }
  });
  dar();
  return fichas;
}
