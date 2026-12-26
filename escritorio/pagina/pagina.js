// Pinta lo que dice el servidor y le cuenta lo que se pulsa. Aquí no hay ninguna regla de póker: a quién le toca, qué se
// puede hacer, las cantidades y el consejo llegan hechos en `vista`.
const $ = (cual) => document.querySelector(cual);
const todo = $("#todo"), datos = $("#datos"), aviso = $("#aviso"), ventanita = $("#ventanita");
const limpio = (texto) => String(texto).replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
const miles = (n) => Number(n).toLocaleString("en-US");
/** Lo que manda un botón al servidor (`haz`) o lo que cambia solo aquí (`aqui`). */
const manda = (haz, lo = {}) => `data-haz="${limpio(JSON.stringify({ haz, ...lo }))}"`;
const aqui = (que, dato = "") => `data-aqui="${que}" data-dato="${limpio(dato)}"`;

// --- Las cartas ---------------------------------------------------------------------------------------

const PALOS = [["h", "♥", "corazones"], ["s", "♠", "picas"], ["d", "♦", "diamantes"], ["c", "♣", "tréboles"]], VALORES = [..."AKQJT98765432"];
const NOMBRES = { A: "as", K: "rey", Q: "reina", J: "jota", T: "10" };
const deQue = (codigo) => PALOS.find(([p]) => p === codigo[1]);
const cara = (codigo) => `<b>${codigo[0] === "T" ? "10" : codigo[0]}</b><span>${deQue(codigo)[1]}\ufe0e</span>`;
const seLlama = (codigo) => `${NOMBRES[codigo[0]] ?? codigo[0]} de ${deQue(codigo)[2]}`;
const roja = (codigo) => ("hd".includes(codigo[1]) ? " roja" : "");
const carta = (codigo) => (codigo ? `<span class="card${roja(codigo)}" role="img" aria-label="${seLlama(codigo)}">${cara(codigo)}</span>` : `<span class="card hueco"></span>`);
const huecos = (lista, cuantas) => Array.from({ length: cuantas }, (_, k) => carta(lista[k])).join("");

// --- Lo que solo sabe la página -----------------------------------------------------------------------

let vista = null, mandando = false, listaDesde = 0, conexion = true;
const nada = () => ({ elegidas: [], otra: false, porque: false, varios: false, tocados: [], cantidad: "", quedan: "", eranTodas: false, corrige: null, tecleado: "", error: "" });
let mio = nada();

const GUARDADO = "borrador", SIN_TOCAR = { cuantos: 6, nombres: ["", "", "", "", ""], fichas: ["", "", "", "", "", ""], todas: 1500, chica: 10, grande: 20, ante: 0, premios: "dos", modo: "aviso", cada: 15, reparte: 0, mas: false };
/** Lo de la última partida, o lo de siempre: los mismos nombres, y todos con las mismas fichas. */
function deLaDeAntes(antes) {
  if (!antes) return { ...SIN_TOCAR };
  const { nombres, todas, chica, grande, ante, premios, modo, cada } = antes;
  return { ...SIN_TOCAR, cuantos: nombres.length + 1, nombres: SIN_TOCAR.nombres.map((_, k) => (!nombres[k] || nombres[k] === `Jugador ${k + 1}` ? "" : nombres[k])), todas, chica, grande, ante, premios, modo, cada: cada ?? SIN_TOCAR.cada };
}
let borrador = null;
try { borrador = { ...SIN_TOCAR, ...JSON.parse(sessionStorage.getItem(GUARDADO) ?? "nada") }; } catch { /* sin nada escrito */ }
const guardarBorrador = () => sessionStorage.setItem(GUARDADO, JSON.stringify(borrador));

// --- Hablar con el servidor ---------------------------------------------------------------------------

/** Si la respuesta tarda, se dice: la última ronda entre dos la calcula, y son un par de segundos. */
function pensando() {
  let titulo, decia;
  const tarda = setTimeout(() => {
    titulo = $(".panel h2");
    if (!titulo) return;
    decia = titulo.textContent;
    titulo.textContent = "Pensando…";
    titulo.parentNode.classList.add("pensando");
  }, 300);
  return () => {
    clearTimeout(tarda);
    if (!titulo?.isConnected) return; // ya se ha pintado lo nuevo
    titulo.textContent = decia;
    titulo.parentNode.classList.remove("pensando");
  };
}
async function pedir(peticion) {
  if (mandando) return null;
  mandando = true;
  const listo = pensando();
  try {
    const contesta = await fetch("haz", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ n: vista?.n, ...peticion }) });
    const sale = await contesta.json();
    poner(sale.vista, sale.error);
    return sale;
  } catch {
    comprobar();
    return null;
  } finally {
    listo();
    mandando = false;
  }
}
async function mirar() {
  try {
    const nueva = await (await fetch("ver")).json();
    conexion = true;
    if (nueva.n !== vista?.n) poner(nueva);
  } catch { comprobar(); }
}
const viva = new EventSource("viva");
let perdida = null;
viva.onmessage = () => {
  clearTimeout(perdida);
  perdida = null;
  if (!conexion) vista = null;
  if (!mandando) mirar();
};
viva.onerror = () => comprobar();
function comprobar() {
  perdida ??= setTimeout(() => {
    conexion = false;
    ventanita.close();
    datos.innerHTML = "";
    todo.className = "sola";
    todo.innerHTML = `<section class="panel eleccion cerrado"><h2>El bot se cerró</h2><p>La partida está guardada. Cierra esta ventana y abre el bot otra vez con su icono.</p></section>`;
  }, 2500);
}

const queSePregunta = (v) => (v?.pantalla === "jugar" ? v.pregunta.tipo : v?.pantalla);
function poner(nueva, error) {
  const otra = nueva.n !== vista?.n;
  if (nueva.pantalla === "empezar" && (!borrador || (vista && vista.pantalla !== "empezar"))) { borrador = deLaDeAntes(nueva.antes); guardarBorrador(); }
  if (otra) {
    mio = nada();
    // Un doble clic no puede contestar también a la pregunta siguiente. Si es la misma pregunta de otra persona, basta con menos.
    listaDesde = performance.now() + (queSePregunta(nueva) === queSePregunta(vista) ? 150 : 350);
  }
  vista = nueva;
  aviso.hidden = !nueva.aviso;
  aviso.textContent = nueva.aviso ?? "";
  if (error && ventanita.open) $("#ventanita .error").textContent = error;
  else mio.error = error ?? "";
  pintar();
  document.dispatchEvent(new Event("mesa-cambia")); // para el chat: hablar.js
}
/** Lo que está mal escrito se dice junto a la casilla, sin tapar la pregunta. */
function falla(texto, donde) {
  mio.error = texto;
  pintar();
  $(donde)?.focus();
}

// --- La mesa ------------------------------------------------------------------------------------------

const SITIOS = { 1: ["p0"], 2: ["p0", "p3"], 3: ["p0", "p2", "p4"], 4: ["p0", "pi", "p3", "pd"], 5: ["p0", "p1", "p2", "p4", "p5"], 6: ["p0", "p1", "p2", "p3", "p4", "p5"] };

function sitio(a, donde) {
  const clases = ["sitio", donde, a.yo && "yo", a.brilla && "brilla", mio.tocados.includes(a.asiento) && "elegido", (["retirado", "sin fichas", "no juega"].includes(a.estado) || a.ausente) && "fuera", a.yo && a.estado === "retirado" && "dobladas"].filter(Boolean).join(" ");
  const cartas = a.cartas ? `<div class="tapadas"><span class="card tapada"></span><span class="card tapada"></span></div>` : "";
  const mias = a.yo && vista.mesa.misCartas ? `<button class="mias" title="Cambiar mis cartas" ${aqui("corrige", "mias")}>${vista.mesa.misCartas.map(carta).join("")}</button>` : "";
  return `<article class="${clases}">${cartas}${mias}<button class="caja" title="Tocar para corregir algo" ${aqui("sitio", a.asiento)}><b>${limpio(a.nombre)}</b><strong>${a.aOjo ? "~" : ""}${miles(a.fichas)}</strong><small>${limpio(a.dice)}</small>${a.reparte ? `<em class="d" title="Reparte">D</em>` : ""}</button>${a.delante > 0 ? `<span class="puesto">${miles(a.delante)}</span>` : ""}</article>`;
}

function mesa() {
  const { mesa: m, nota } = vista, sitios = SITIOS[m.asientos.length], cartas = huecos(m.tablero, 5);
  const aOjo = m.asientos.some((a) => a.aOjo), cuadra = m.falta === 0 ? "" : `${m.falta > 0 ? "Faltan" : "Sobran"} ${miles(Math.abs(m.falta))} fichas en la mesa.`;
  const cuentas = [cuadra, aOjo && "~ es más o menos. Toca a la persona para corregir."].filter(Boolean).map((l) => `<p>${l}</p>`).join("");
  const enMedio = m.tablero.length > 0 ? `<button class="centro-cartas" title="Cambiar las cartas de la mesa" ${aqui("corrige", "mesa")}>${cartas}</button>` : `<div>${cartas}</div>`;
  return `<section class="mesa"><div class="sala"><div class="felt"></div><div class="centro"><p>Bote <strong>${miles(m.bote)}</strong></p>${enMedio}</div>${m.asientos.map((a, k) => sitio(a, sitios[k])).join("")}<p class="nota">${nota.map(limpio).join("<br>")}</p><div class="cuentas">${cuentas}${m.entreManos ? `<button class="boton claro" ${aqui("contar")}>Contar fichas</button>` : ""}</div></div></section>`;
}

// --- La pregunta --------------------------------------------------------------------------------------

function baraja(usadas) {
  return `<div class="baraja">${PALOS.map(([palo]) => `<div>${VALORES.map((v) => v + palo).map((c) => `<button class="card${roja(c)}${mio.elegidas.includes(c) ? " puesta" : ""}" aria-label="${seLlama(c)}" ${usadas.includes(c) ? "disabled" : ""} ${aqui("carta", c)}>${cara(c)}</button>`).join("")}</div>`).join("")}</div>`;
}
/** Lo que se está eligiendo: lo que se pregunta, o las cartas que se quieren corregir. */
function queCartas() {
  const { mesa: m, pregunta: p } = vista;
  if (mio.corrige === "mias") return { cuantas: 2, usadas: m.tablero, titulo: "¿Qué cartas tienes de verdad?", detalle: "Toca tus dos cartas.", campo: "mias" };
  if (mio.corrige === "mesa") return { cuantas: m.tablero.length, usadas: m.misCartas ?? [], titulo: "¿Qué cartas hay en la mesa?", detalle: `Toca las ${m.tablero.length} otra vez.`, campo: "tablero" };
  return p?.tipo === "cartas" ? { ...p, campo: p.cuales } : null;
}

const error = () => (mio.error ? `<p class="error" role="alert">${limpio(mio.error)}</p>` : "");
function botonesDeJugada({ botones, subir, todos, noVi, yaGanador }) {
  const mil = (n) => `<button class="boton" ${manda("jugada", { tipo: "subir", a: n })}>${miles(n)}</button>`;
  return [
    `<div class="fila">${botones.map((b) => `<button class="boton grande" ${manda("jugada", { tipo: b.tipo })}>${limpio(b.texto)}</button>`).join("")}</div>`,
    subir ? `<p class="titulillo">${limpio(subir.titulo)}</p><div class="fila">${subir.cantidades.map(mil).join("")}</div>
      <div class="fila"><input class="casilla" id="cantidad" type="text" inputmode="numeric" autocomplete="off" placeholder="Otra" aria-label="Otra cantidad" value="${limpio(mio.cantidad)}"><button class="boton" ${aqui("subir")}>${subir.boton}</button><button class="boton" ${manda("jugada", { tipo: "todo" })}>${limpio(subir.todo.texto)}</button></div>${error()}` : "",
    todos ? `<button class="boton grande" ${manda("todos")}>${limpio(todos.texto)}<small>${limpio(todos.detalle)}</small></button>` : "",
    noVi || yaGanador ? `<div class="fila centrada">${noVi ? `<label class="marcar"${mio.cantidad.trim() ? "" : " hidden"}><input type="checkbox" id="todas" ${mio.eranTodas ? "checked" : ""}> Esa cantidad era todo lo que tenía</label><button class="enlace" ${manda("noVi")}>Subió y no vi cuánto</button>` : ""}${yaGanador ? `<button class="enlace" ${manda("seguirApuntando", { si: false })}>Ya sé quién ganó</button>` : ""}</div>` : "",
  ].join("");
}

const CUERPO = {
  cartas: () => {
    const q = queCartas();
    return `<div class="huecos">${huecos(mio.elegidas, q.cuantas)}</div>${baraja(q.usadas)}`;
  },
  accion: (p) => botonesDeJugada(p),
  falta: () => "",
  consejo: (p) => (mio.otra ? `${botonesDeJugada(p.otra)}<div class="fila centrada"><button class="enlace" ${aqui("otra")}>Volver al consejo</button></div>` : `
    <div class="consejo"><p class="titular${p.titular.length > 11 || mio.porque ? " largo" : ""}">${limpio(p.titular)}</p><p class="pon">${limpio(p.pon)}</p><p class="veces">${limpio(p.veces)}</p>${mio.porque ? "" : p.avisos.map((a) => `<p class="ojo">${limpio(a)}</p>`).join("")}</div>
    ${mio.porque ? `<div class="porque">${p.porque.map((l) => `<p>${limpio(l)}</p>`).join("")}</div>` : ""}
    <button class="boton verde hecho" ${manda("hecho")}>Hecho</button>
    <div class="fila"><button class="boton claro" ${aqui("otra")}>Hice otra cosa</button><button class="boton claro" aria-expanded="${mio.porque}" ${aqui("porque")}>¿Por qué?</button></div>`),
  tenia: (p) => `<button class="boton grande verde" ${aqui("equivoque")}>Me equivoqué, lo escribo otra vez</button><button class="boton grande" ${manda("tenia")}>${limpio(p.si)}<small>y las puso todas</small></button><p class="titulillo">No, todavía le quedan…</p><div class="fila"><input class="casilla" id="quedan" type="text" inputmode="numeric" autocomplete="off" placeholder="Fichas" aria-label="Fichas que le quedan" value="${limpio(mio.quedan)}"><button class="boton" ${aqui("quedan")}>Le quedan esas</button></div>${error()}`,
  sinFichas: (p) => `<button class="boton grande verde hecho" ${manda("sinFichas")}>No, nadie${p.titulo.includes("más") ? " más" : ""}</button>
    <div class="ganadores">${p.opciones.map((o) => `<button class="boton grande" ${manda("sinFichas", { asiento: o.asiento })}>${limpio(o.nombre)}</button>`).join("")}</div>
    <button class="boton claro" ${aqui("contar")}>Contar las fichas de todos<small>Si fue una mano grande, así no me equivoco.</small></button>`,
  ganador: (p) => `
    <div class="ganadores">${p.opciones.map((o) => `<button class="boton grande" aria-pressed="${mio.tocados.includes(o.asiento)}" ${aqui("gana", o.asiento)}>${limpio(o.nombre)}</button>`).join("")}</div>
    ${mio.varios ? `<button class="boton grande verde" ${aqui("reparten")} ${mio.tocados.length < 2 ? "disabled" : ""}>${mio.tocados.length < 2 ? "Toca a los que se lo reparten" : "Listo: se lo reparten"}</button><button class="boton claro" ${aqui("varios")}>Ganó uno solo</button>` : `<button class="boton claro" ${aqui("varios")}>Se lo repartieron entre varios</button>`}
    ${p.noVi ? `<button class="boton claro" ${manda("noViQuien")}>No lo vi</button>` : ""}
    ${p.apuntar ? `<button class="boton claro" ${manda("seguirApuntando")}>Seguir apuntando lo que hacen<small>Tarda más, pero así los voy conociendo.</small></button>` : ""}`,
  fin: (p) => {
    const sigue = p.recompra && !vista.mesa.torneo; // sin torneo, lo normal es comprar más
    return `${p.recompra ? `<button class="boton grande${sigue ? " verde" : ""}" ${aqui("recompraYo")}>Compré más fichas</button>` : ""}<button class="boton grande${sigue ? "" : " verde"}" ${manda("otra")}>Empezar otra partida</button>`;
  },
};

function panel() {
  const { pregunta: p, mesa: m, acuerdos: c, deshacer } = vista, q = queCartas(), tipo = q ? "cartas" : p.tipo;
  let detalle = q?.detalle ?? p.detalle, extra = "";
  if (tipo === "cartas" && m.entreManos && !mio.corrige) {
    detalle = `Mano ${m.numero}. Toca tus dos cartas.`;
    if (m.sube) extra = `<p class="detalle">Suben las ciegas: ${m.ciegas.map(miles).join(" / ")}.</p>`;
    else if (c.toca) extra = `<p class="detalle">Ya pasaron ${c.suben.cada} minutos. <button class="enlace" ${manda("subenYa")}>Las ciegas subieron a ${c.siguiente.map(miles).join(" / ")}</button></p>`;
    else if (m.numero === 1) extra = `<p class="detalle">${quienReparte(m)} ¿No? Toca el sitio de quien reparte.</p>`;
  }
  return `<section class="panel"><h2>${limpio(q?.titulo ?? (mio.otra ? "¿Qué hiciste?" : p.titulo))}</h2>${detalle ? `<p class="detalle">${limpio(detalle)}</p>` : ""}${extra}<div class="cuerpo${tipo === "consejo" && !mio.otra ? " medio" : ""}">${conError(CUERPO[tipo](p))}</div>
    <div class="pie">${mio.corrige ? `<button class="boton claro" ${aqui("corrige", "")}>Dejarlo como estaba</button>` : `<button class="boton claro" ${manda("deshacer")} ${deshacer ? "" : "disabled"}>Deshacer</button><small>${deshacer ? `Quita lo último: ${limpio(deshacer)}` : "Si te equivocas, aquí se quita lo último."}</small>`}${mio.tecleado ? `<small>${limpio(mio.tecleado)}</small>` : ""}</div></section>`;
}
/** El error va junto a su casilla; si la pregunta no tiene, debajo de los botones. */
const conError = (html) => (html.includes('class="error"') ? html : html + error());
function quienReparte(m) {
  const uno = m.asientos.find((a) => a.reparte);
  return !uno || uno.yo ? "Repartes tú." : `Reparte ${limpio(uno.nombre)}.`;
}

// --- Empezar ------------------------------------------------------------------------------------------

const comoSeLlama = (k) => borrador.nombres[k].trim() || `Jugador ${k + 1}`;
const opciones = (lista, elegida) => lista.map(([valor, texto]) => `<option value="${valor}" ${valor === elegida ? "selected" : ""}>${texto}</option>`).join("");
const PREMIOS = [["dos", "Dos premios"], ["uno", "Todo para el primero"], ["tres", "Tres premios"], ["sin", "Sin torneo: se puede recomprar"]], SUBEN = [["aviso", "Las subes tú"], ["minutos", "Cada tantos minutos"], ["manos", "Cada tantas manos"], ["nunca", "Nunca"]];
const casilla = (que, nombre, valor) => `<label class="campo"><span>${nombre}</span><input class="casilla" type="text" inputmode="numeric" autocomplete="off" data-campo="${que}" value="${limpio(valor)}"></label>`;

function empezar() {
  const b = borrador, sitios = SITIOS[b.cuantos];
  const asiento = (k) => `<article class="sitio ${sitios[k]}${k === 0 ? " yo" : ""}"><div class="caja">${k === 0 ? "<b>Tú</b>" : `<input aria-label="Nombre" maxlength="16" autocomplete="off" spellcheck="false" placeholder="Jugador ${k}" data-nombre="${k - 1}" value="${limpio(b.nombres[k - 1])}">`}<input class="fichas" type="text" inputmode="numeric" autocomplete="off" aria-label="Fichas" data-fichas="${k}" value="${limpio(b.fichas[k] || b.todas)}"></div><button class="d${b.reparte === k ? "" : " no"}" title="${b.reparte === k ? "Reparte" : "Que reparta este"}" ${aqui("reparte", k)}>D</button></article>`;
  return `<section class="mesa"><div class="sala"><div class="felt"></div><div class="centro"><p class="lema">Toca un nombre o unas fichas para cambiarlos.<br>La <b>D</b> es quien reparte primero: ${b.reparte === 0 ? "tú" : limpio(comoSeLlama(b.reparte - 1))}.</p></div>${Array.from({ length: b.cuantos }, (_, k) => asiento(k)).join("")}</div></section>
  <section class="panel"><h2>Nueva partida</h2><p class="detalle">Si todo está bien, pulsa Empezar.</p><div class="cuerpo">
    <div class="campo"><span>¿Cuántos juegan, contándote a ti?</span><div class="numeros">${[2, 3, 4, 5, 6].map((n) => `<button aria-pressed="${n === b.cuantos}" ${aqui("cuantos", n)}>${n}</button>`).join("")}</div></div>
    <div class="tres">${casilla("todas", "Fichas de cada uno", b.todas)}${casilla("chica", "Ciega chica", b.chica)}${casilla("grande", "Ciega grande", b.grande)}</div>
    <details class="mas" ${b.mas ? "open" : ""}><summary>Más opciones</summary><div class="dos">
      <label class="campo"><span>Premios</span><select class="casilla" data-campo="premios">${opciones(PREMIOS, b.premios)}</select></label>${casilla("ante", "Ante de cada uno", b.ante)}
      ${b.premios === "sin" ? "" : `<label class="campo"><span>¿Cuándo suben las ciegas?</span><select class="casilla" data-campo="modo">${opciones(SUBEN, b.modo)}</select></label>${b.modo === "minutos" || b.modo === "manos" ? casilla("cada", b.modo === "minutos" ? "¿Cada cuántos minutos?" : "¿Cada cuántas manos?", b.cada) : ""}`}</div></details>
    ${error()}<button class="boton verde hecho" ${aqui("empezar")}>Empezar</button></div>
    <div class="pie">${vista.hayOtra ? `<button class="boton claro" ${manda("volver")}>Volver a la partida de antes</button>` : `<small>Se guarda sola en tu computadora. Es para jugar entre amigos, sin dinero.</small>`}</div></section>`;
}
/** 1500, 1,500 o 1.500. Con decimales, o si no es un número, null: 62.5 no puede acabar siendo 625. */
const numero = (texto) => { const n = String(texto).trim(); return /^(?:\d+|[1-9]\d{0,2}(?:[.,\s]\d{3})+)$/.test(n) ? Number(n.replace(/\D/g, "")) : null; };
const queTieneDeMalo = (texto) => (/\d[.,]|[.,]\d/.test(texto) ? "Aquí van fichas enteras, sin decimales." : /\S/.test(texto) ? "Ahí va solo un número." : "Escribe el número en la casilla.");
/** Dos ciegas iguales casi siempre son una equivocación: se pregunta antes. */
function siNoSonIguales(chica, grande, sigue) {
  if (chica === null || chica !== grande) return sigue();
  trasPreguntar = sigue;
  abrirVentanita(`<h2>¿Las dos ciegas son iguales?</h2><p class="detalle">Pusiste ${miles(chica)} y ${miles(grande)}. Lo normal es que la grande sea el doble de la chica.</p><button class="boton verde hecho" ${aqui("cerrar")}>No, las corrijo</button><div class="fila"><button class="boton grande" ${aqui("sonIguales")}>Sí, son iguales</button></div>`);
}
let trasPreguntar = null;
function mandarNueva() {
  const { chica, grande } = borrador;
  siNoSonIguales(numero(chica), numero(grande), empezarYa);
}
function empezarYa() {
  const b = borrador, de = (k) => numero(b.fichas[k] || b.todas);
  pedir({ haz: "nueva", yo: { fichas: de(0) }, rivales: Array.from({ length: b.cuantos - 1 }, (_, k) => ({ nombre: comoSeLlama(k), fichas: de(k + 1) })), ciegas: [numero(b.chica), numero(b.grande)], ante: String(b.ante).trim() === "" ? 0 : numero(b.ante), premios: b.premios, suben: { modo: b.modo, cada: numero(b.cada) }, reparte: b.reparte });
}
const oferta = ({ oferta: o }) => `<section class="panel eleccion"><h2>¿Seguimos la partida de antes?</h2><p class="detalle">Mano ${o.mano}, con ${limpio(o.gente)}.${o.fecha ? ` Empezó el ${limpio(fechaBonita(o.fecha))}.` : ""}</p><div class="cuerpo"><button class="boton verde hecho" ${manda("seguir")}>Sí, seguir</button><button class="boton grande" ${manda("otra")}>No, empezar otra</button></div></section>`;
function fechaBonita(fecha) {
  const cuando = new Date(fecha.replace(" ", "T"));
  // Acaba en «p. m.»: el punto de la frase ya lo pone ella.
  return Number.isNaN(cuando.getTime()) ? fecha : cuando.toLocaleString("es", { day: "numeric", month: "long", hour: "numeric", minute: "2-digit", hour12: true }).replace(/\.$/, "");
}

// --- Pintar -------------------------------------------------------------------------------------------

function pintar() {
  if (!vista) return;
  const jugar = vista.pantalla === "jugar", activo = document.activeElement, foco = activo?.id || (activo?.dataset?.campo && `[data-campo="${activo.dataset.campo}"]`);
  datos.innerHTML = jugar ? `<span>Mano ${vista.mesa.numero}</span><button ${aqui("ciegas")}>Ciegas <strong>${vista.mesa.ciegas.map(miles).join(" / ")}</strong>${vista.mesa.ante > 0 ? `&nbsp;· ante ${miles(vista.mesa.ante)}` : ""}</button><button ${aqui("llega")}>+ Jugador</button><button ${aqui("otraPartida")}>Otra partida</button>` : "";
  todo.className = vista.pantalla === "oferta" ? "sola" : "";
  todo.innerHTML = jugar ? mesa() + panel() : vista.pantalla === "oferta" ? oferta(vista) : empezar();
  if (foco) (document.getElementById(foco) ?? (foco.startsWith("[") ? $(foco) : null))?.focus();
}

// --- Las ventanitas -----------------------------------------------------------------------------------

function abrirVentanita(html) {
  ventanita.innerHTML = `${html}<p class="error" role="alert"></p><div class="fila cierra"><button class="boton claro" ${aqui("cerrar")}>Cerrar</button></div>`;
  if (!ventanita.open) ventanita.showModal();
}
const campo = (id, nombre, valor, texto = false, muestra = "") => `<label class="campo"><span>${limpio(nombre)}</span><input class="casilla" id="${id}" type="text" ${texto ? 'maxlength="16" spellcheck="false"' : 'inputmode="numeric"'} autocomplete="off" placeholder="${limpio(muestra)}" value="${limpio(valor)}"></label>`;
function abrirSitio(asiento) {
  const a = vista.mesa.asientos.find((x) => x.asiento === asiento), { puede } = a;
  const boton = (texto, como) => `<button class="boton" ${como}>${texto}</button>`;
  const cosas = [
    puede.hasta && boton("Ya le toca: los de antes no van", manda("hasta", { asiento })), puede.reparte && boton(a.yo ? "Me toca repartir" : "Le toca repartir", manda("reparte", { asiento })),
    !a.yo && (a.ausente ? boton("Ya volvió", manda("vuelve", { asiento })) : boton("Se levantó un rato", manda("levanta", { asiento }))), puede.irse && a.cuenta > 0 && boton("Se quedó sin fichas", aqui("quebro", asiento)), puede.irse && boton("Se fue del juego", a.cuenta > 0 ? aqui("seFue", asiento) : manda("adios", { asiento })),
  ].filter(Boolean);
  const filas = [];
  for (let k = 0; k < cosas.length; k += 2) filas.push(`<div class="fila">${cosas.slice(k, k + 2).join("")}</div>`);
  abrirVentanita(`<h2>${limpio(a.nombre)}</h2>
    ${a.yo ? "" : `<div class="fila">${campo("v-nombre", "Nombre", a.nombre, true)}${boton("Cambiar", aqui("v-nombre", asiento))}</div>`}
    ${puede.fichas ? `<div class="fila">${campo("v-fichas", a.yo ? "Fichas que te quedan" : "Fichas que le quedan", a.fichas)}${boton("Corregir", aqui("v-fichas", asiento))}</div>` : ""}
    ${puede.recompra ? `<div class="fila">${campo("v-recompra", "Compró más fichas", vista.mesa.deSalida)}${boton("Sumar", aqui("v-recompra", asiento))}</div>` : ""}${filas.join("")}
    ${!a.yo && !puede.irse ? `<p class="detalle">Si se va del juego, apúntalo cuando acabe esta mano.</p>` : ""}`);
}
/** Se fue: no es lo mismo que perdiera sus fichas o que se las llevara. */
function abrirSeFue(asiento) {
  const { nombre, cuenta, aOjo } = vista.mesa.asientos.find((x) => x.asiento === asiento);
  abrirVentanita(`<h2>${limpio(nombre)} se fue. ¿Y sus fichas?</h2><div class="fila"><button class="boton grande" ${aqui("quebroYSeFue", asiento)}>Las perdió</button><button class="boton grande" ${manda("adios", { asiento })}>Se las llevó<small>${aOjo ? "más o menos " : ""}${miles(cuenta)}</small></button></div>`);
}
function abrirQuebro(asiento, seVa) {
  const { asientos } = vista.mesa, { nombre } = asientos.find((x) => x.asiento === asiento);
  const botones = asientos.filter((a) => a.asiento !== asiento && a.cuenta > 0).map((a) => `<button class="boton grande" ${manda("quiebra", { asiento, gana: a.asiento, seVa })}>${limpio(a.nombre)}</button>`).join("");
  abrirVentanita(`<h2>¿Quién ganó las fichas de ${limpio(nombre)}?</h2><div class="ganadores">${botones}</div><div class="fila"><button class="boton" ${manda("quiebra", { asiento, seVa })}>No lo sé</button></div>`);
}
/** Las fichas de todos en una sola ventanita. */
function abrirContar() {
  const { asientos } = vista.mesa;
  abrirVentanita(`<h2>Contar fichas</h2><p class="detalle">Todas las de cada uno, también la ciega si ya la puso.</p><div class="tres cuenta">${asientos.map((a) => campo(`c-${a.asiento}`, `${a.nombre}${a.aOjo ? " ~" : ""}`, a.cuenta)).join("")}</div><p class="suma"></p>
    <button class="boton verde hecho" ${aqui("v-contar")}>Guardar</button><div class="fila asi" hidden><button class="boton" ${aqui("v-contar", "asi")}>Está bien así, guárdalo</button></div>`);
  sumar();
}
const contadas = () => vista.mesa.asientos.map((a) => [a.asiento, numero($(`#c-${a.asiento}`)?.value ?? "")]);
/** Mientras escribe, si las cuentas salen. En un torneo las fichas de la mesa son siempre las mismas. */
function sumar() {
  const donde = $("#ventanita .suma"), lista = contadas(), { torneo, total } = vista.mesa;
  if (!donde) return;
  const suma = lista.reduce((a, [, n]) => a + (n ?? 0), 0), falta = total - suma;
  donde.textContent = !torneo ? `Suman ${miles(suma)}.` : falta === 0 ? `Suman ${miles(suma)}: está bien.` : `Suman ${miles(suma)} y deberían ser ${miles(total)}: ${falta > 0 ? "faltan" : "sobran"} ${miles(Math.abs(falta))}.`;
  donde.classList.toggle("mal", torneo && falta !== 0);
}
async function mandarContadas(asi) {
  const fichas = contadas(), mala = fichas.find(([, n]) => n === null);
  if (mala) return enLaVentanita(queTieneDeMalo($(`#c-${mala[0]}`)?.value ?? ""), `#c-${mala[0]}`);
  const sale = await desdeVentanita({ haz: "contar", fichas, asi: asi === "asi" }), noCuadra = $("#ventanita .asi");
  if (!sale || sale.bien || !$("#ventanita .suma.mal")) return;
  noCuadra.hidden = false;
  enLaVentanita("Cuenta otra vez o, si está bien, guárdalo así.");
}
const enLaVentanita = (texto, donde) => { $("#ventanita .error").textContent = texto; $(donde)?.focus(); };
function abrirLlega() {
  const { mesa: m } = vista;
  if (!m.entreManos || !m.caben) return abrirVentanita(`<h2>Llega alguien</h2><p class="detalle">${m.caben ? "Apúntalo cuando acabe esta mano, antes de tocar tus cartas." : "Ya son 6, que es lo máximo que sé jugar."}</p>`);
  abrirVentanita(`<h2>Llega alguien</h2><div class="fila">${campo("v-nombre", "Nombre", "", true, `Jugador ${libre(m)}`)}${campo("v-fichas", "Fichas", m.deSalida)}</div>
    <label class="campo"><span>¿A la izquierda de quién se sienta?</span><select class="casilla" id="v-detras">${opciones(m.asientos.map((a) => [a.asiento, limpio(a.yo ? "De mí" : `De ${a.nombre}`)]), m.asientos.at(-1).asiento)}</select></label>
    <div class="fila"></div><button class="boton verde grande hecho" ${aqui("v-llega")}>Se sienta</button>`);
}
const libre = (m) => [1, 2, 3, 4, 5, 6, 7].find((k) => !m.asientos.some((a) => a.nombre === `Jugador ${k}`)) ?? 8;
function abrirCiegas() {
  const { acuerdos: c, mesa: m } = vista;
  abrirVentanita(`<h2>Ciegas</h2><div class="fila"><button class="boton grande verde" ${manda("subenYa")}>Subieron a ${c.siguiente.map(miles).join(" / ")}</button></div>
    <div class="fila">${campo("v-chica", "Ciega chica", c.chica)}${campo("v-grande", "Ciega grande", c.grande)}${campo("v-ante", "Ante", c.ante)}<button class="boton" ${aqui("v-ciegas")}>Cambiar</button></div>
    <div class="fila"><label class="campo"><span>Premios</span><select class="casilla" id="v-premios">${opciones(PREMIOS, c.premios)}</select></label><button class="boton" ${aqui("v-premios")}>Cambiar</button></div>
    ${m.torneo ? `<div class="fila"><label class="campo"><span>¿Cuándo suben?</span><select class="casilla" id="v-modo">${opciones(SUBEN, c.suben.modo)}</select></label>${campo("v-cada", "Cada", c.suben.cada ?? 15)}<button class="boton" ${aqui("v-suben")}>Cambiar</button></div>` : ""}`);
}
async function desdeVentanita(peticion) {
  const sale = await pedir(peticion);
  // Si la mesa cambió desde otra ventana, no se hizo nada: se dice, y se puede pulsar otra vez.
  if (sale?.tarde) enLaVentanita("La mesa cambió mientras tanto. Míralo y pulsa otra vez.");
  else if (sale?.bien) ventanita.close();
  return sale;
}
/** Lo mismo, con los números de esas casillas. Si alguno está mal escrito, no se manda nada. */
function conNumeros(haz, casillas, lo = {}, sigue = desdeVentanita) {
  const peticion = { haz, ...lo };
  for (const [que, id] of Object.entries(casillas)) {
    const { value } = $(`#${id}`);
    peticion[que] = numero(value);
    if (peticion[que] === null) return enLaVentanita(queTieneDeMalo(value), `#${id}`);
  }
  return sigue(peticion);
}

// --- Lo que se pulsa ----------------------------------------------------------------------------------

let laUltima = { codigo: null, cuando: 0 };
/** Tocar una carta. El segundo clic de un doble clic no la quita. */
function tocarCarta(codigo) {
  const ahora = performance.now(), doble = laUltima.codigo === codigo && ahora - laUltima.cuando < 400;
  laUltima = { codigo, cuando: ahora };
  if (!doble) elegir(codigo);
}
function elegir(codigo) {
  const q = queCartas();
  if (!q || q.usadas.includes(codigo)) return;
  mio.elegidas = mio.elegidas.includes(codigo) ? mio.elegidas.filter((c) => c !== codigo) : [...mio.elegidas, codigo];
  if (mio.elegidas.length === q.cuantas) pedir({ haz: "cartas", [q.campo]: mio.elegidas }).then((sale) => { if (!sale?.bien && mio.elegidas.length > 0) { mio.elegidas = []; pintar(); } });
  else pintar();
}
function subir() {
  const escrita = $("#cantidad")?.value ?? "", a = numero(escrita);
  if (a === null) return falla(queTieneDeMalo(escrita), "#cantidad");
  pedir({ haz: "jugada", tipo: $("#todas")?.checked ? "todo" : "subir", a });
}
function gana(asiento) {
  if (!mio.varios) return pedir({ haz: "gana", quienes: [asiento] });
  mio.tocados = mio.tocados.includes(asiento) ? mio.tocados.filter((x) => x !== asiento) : [...mio.tocados, asiento];
  pintar();
}
const AQUI = {
  carta: tocarCarta, subir, gana: (dato) => gana(Number(dato)), quedan: () => { const quedan = numero(mio.quedan); if (quedan === null) falla(queTieneDeMalo(mio.quedan), "#quedan"); else pedir({ haz: "tenia", quedan }); },
  equivoque: () => pedir({ haz: "equivoque" }).then(() => $("#cantidad")?.focus()), contar: abrirContar, "v-contar": mandarContadas, seFue: (a) => abrirSeFue(Number(a)), quebro: (a) => abrirQuebro(Number(a), false), quebroYSeFue: (a) => abrirQuebro(Number(a), true),
  sonIguales: () => { ventanita.close(); trasPreguntar(); },
  otra: () => { mio.otra = !mio.otra; pintar(); }, porque: () => { mio.porque = !mio.porque; pintar(); }, varios: () => { mio.varios = !mio.varios; mio.tocados = []; pintar(); }, reparten: () => pedir({ haz: "gana", quienes: mio.tocados }),
  corrige: (cual) => { mio.corrige = cual || null; mio.elegidas = []; pintar(); },
  sitio: (dato) => { const asiento = Number(dato); if (vista.pregunta.tipo === "ganador" && vista.pregunta.opciones.some((o) => o.asiento === asiento)) gana(asiento); else abrirSitio(asiento); },
  cuantos: (n) => { borrador.cuantos = Number(n); if (borrador.reparte >= borrador.cuantos) borrador.reparte = 0; guardarBorrador(); pintar(); }, reparte: (k) => { borrador.reparte = Number(k); guardarBorrador(); pintar(); }, empezar: mandarNueva,
  ciegas: abrirCiegas, llega: abrirLlega, cerrar: () => ventanita.close(), recompraYo: () => abrirSitio(vista.mesa.asientos.find((a) => a.yo).asiento),
  otraPartida: () => abrirVentanita(`<h2>¿Empezar otra partida?</h2><p class="detalle">La de ahora queda guardada mientras no empieces la otra.</p><button class="boton verde hecho" ${manda("otra")}>Sí, otra partida</button>`),
  "v-nombre": (asiento) => desdeVentanita({ haz: "nombre", asiento: Number(asiento), nombre: $("#v-nombre").value }), "v-fichas": (asiento) => conNumeros("fichas", { fichas: "v-fichas" }, { asiento: Number(asiento) }),
  "v-recompra": (asiento) => conNumeros("recompra", { fichas: "v-recompra" }, { asiento: Number(asiento) }),
  "v-llega": () => conNumeros("llega", { fichas: "v-fichas" }, { nombre: $("#v-nombre").value.trim() || $("#v-nombre").placeholder, detras: Number($("#v-detras").value) }),
  "v-ciegas": () => conNumeros("ciegas", { chica: "v-chica", grande: "v-grande", ante: "v-ante" }, {}, (p) => siNoSonIguales(p.chica, p.grande, () => desdeVentanita(p))), "v-premios": () => desdeVentanita({ haz: "premios", premios: $("#v-premios").value }),
  "v-suben": () => ($("#v-modo").value === "minutos" || $("#v-modo").value === "manos" ? conNumeros("suben", { cada: "v-cada" }, { modo: $("#v-modo").value }) : desdeVentanita({ haz: "suben", modo: $("#v-modo").value })),
};

document.addEventListener("click", (e) => {
  const boton = e.target.closest("[data-haz], [data-aqui]");
  if (!boton || boton.disabled || !conexion) return;
  const enVentanita = ventanita.contains(boton);
  if (!enVentanita && performance.now() < listaDesde) return;
  mio.error = "";
  if (boton.dataset.aqui) return AQUI[boton.dataset.aqui](boton.dataset.dato);
  const peticion = JSON.parse(boton.dataset.haz);
  if (enVentanita) desdeVentanita(peticion);
  else pedir(peticion);
});
ventanita.addEventListener("click", (e) => { if (e.target === ventanita) ventanita.close(); });
document.addEventListener("input", (e) => {
  const { id, dataset: { campo: cual, nombre, fichas }, value } = e.target;
  if (id?.startsWith("c-")) sumar();
  if (mio.error) { mio.error = ""; $(".panel .error")?.remove(); }
  if (id === "quedan") mio.quedan = value;
  // Las de todos: también si vuelve a escribir el mismo número.
  if (cual === "todas") { borrador.fichas = SIN_TOCAR.fichas; for (const una of document.querySelectorAll("[data-fichas]")) una.value = value; }
  if (id === "cantidad") { mio.cantidad = value; const marcar = $(".marcar"); if (marcar) marcar.hidden = !value.trim(); }
  if (id === "todas") mio.eranTodas = e.target.checked;
  if (cual) borrador[cual] = value;
  if (nombre !== undefined) borrador.nombres = borrador.nombres.with(nombre, value);
  if (fichas !== undefined) borrador.fichas = borrador.fichas.with(fichas, value);
  if (cual || nombre !== undefined || fichas !== undefined) guardarBorrador();
});
document.addEventListener("change", (e) => {
  const { campo: cual } = e.target.dataset;
  if (cual === "premios" || cual === "modo") { guardarBorrador(); pintar(); }
});
document.addEventListener("toggle", (e) => { if (e.target.classList?.contains("mas")) { borrador.mas = e.target.open; guardarBorrador(); } }, true);
// Al entrar en una casilla se marca lo que hay, para escribir encima. El primer clic también: si no, lo nuevo se pegaría a lo viejo.
let marcada = null;
document.addEventListener("focusin", (e) => { if (e.target.matches?.("input[type=text]")) e.target.select(); });
document.addEventListener("focusout", () => { marcada = null; });
document.addEventListener("mousedown", (e) => {
  const { target } = e;
  if (e.button !== 0 || !target.matches?.("input[type=text]") || target === marcada) return;
  e.preventDefault(); // el navegador quitaría la marca para poner ahí el cursor; el segundo clic ya lo pone
  target.focus();
  target.select();
  marcada = target;
});

// --- El teclado: optativo ------------------------------------------------------------------------------

const TECLA_PALO = { c: "h", h: "h", p: "s", s: "s", d: "d", t: "c" };
/** «as kd», «ac kp» o «10t 7d»: las cartas enteras que haya, y lo que quede por escribir. */
function leerTeclas(texto) {
  const cartas = [];
  let resto = texto;
  for (let hay; (hay = /^\s*(10|[2-9tjqka])\s*([chpsdt])/.exec(resto)); resto = resto.slice(hay[0].length)) cartas.push((hay[1] === "10" ? "T" : hay[1].toUpperCase()) + TECLA_PALO[hay[2]]);
  return [cartas, resto];
}
document.addEventListener("keydown", (e) => {
  if (!vista || !conexion || e.altKey) return;
  const escribiendo = e.target.matches?.("input, select");
  if (ventanita.open) {
    if (e.key === "Enter" && escribiendo) { e.preventDefault(); (e.target.closest(".fila")?.querySelector(".boton") ?? $("#ventanita .hecho"))?.click(); }
    return;
  }
  if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "z" && !escribiendo) { e.preventDefault(); if (vista.deshacer) pedir({ haz: "deshacer" }); return; }
  if (e.ctrlKey || e.metaKey) return;
  if (e.key === "Enter") {
    if (e.repeat) return e.preventDefault();
    if (e.target.id === "cantidad") return subir();
    if (e.target.id === "quedan") return AQUI.quedan();
    if (e.target.matches?.("button, summary, select")) return;
    if (performance.now() < listaDesde) return;
    if (vista.pantalla === "empezar") return mandarNueva();
    if (vista.pantalla === "oferta") return pedir({ haz: "seguir" });
    if (vista.pregunta.tipo === "consejo" && !mio.otra && !mio.corrige) pedir({ haz: "hecho" });
    return;
  }
  if (escribiendo || vista.pantalla !== "jugar") return;
  if (queCartas()) {
    if (e.key === "Backspace") { if (mio.tecleado) mio.tecleado = mio.tecleado.slice(0, -1); else mio.elegidas = mio.elegidas.slice(0, -1); return pintar(); }
    if (e.key === "Escape" && mio.corrige) return AQUI.corrige("");
    if (e.key.length !== 1 || !/[0-9a-z]/i.test(e.key)) return;
    const [cartas, resto] = leerTeclas(mio.tecleado + e.key.toLowerCase());
    mio.tecleado = resto.length > 2 || !/^(?:10?|[2-9tjqka])?$/.test(resto) ? "" : resto;
    if (cartas.length > 0) for (const c of cartas) { if (!mio.elegidas.includes(c)) elegir(c); } else pintar();
    return;
  }
  // Un número va a la casilla de la cantidad.
  if (/^\d$/.test(e.key) && $("#cantidad")) { $("#cantidad").focus(); return; }
});
