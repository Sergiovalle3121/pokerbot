// Las órdenes: lo que se escribe cuando pasa algo que no es una jugada. Cada una recibe la ventana y lo que va detrás de
// la palabra, y se queda con la línea entera. `u` está en ventana.mjs; `fin` y `nueva` los atiende también charla.mjs.
import { readFileSync } from "node:fs";
import { nivelDespues, nivelesDe, repartirBotes } from "./cuentas.mjs";
import { leerLlegada, leerNumero, leerNumeros, leerPremios, leerSuben, pegaDeLosNombres, soloLetras } from "./lengua.mjs";
import { nuevaMesa } from "./nucleo.mjs";
import { CON_ANTE, SIN_TORNEO } from "./respuesta.mjs";
import { cuantos, junta, mayuscula, miles, no } from "./texto.mjs";

const AYUDA = readFileSync(new URL("./ayuda.txt", import.meta.url), "utf8").trimEnd().split(/\r?\n/);
/** La pantalla de ayuda. En los ejemplos sale el nombre corto de alguien de la mesa. */
export const ayuda = (clave = "be") => AYUDA.map((linea) => linea.replaceAll("§", clave));

/** La persona de la orden. Detrás de su nombre no puede quedar nada. */
function persona(t, resto, orden) {
  const [i, cola] = t.quien(resto);
  if (/[a-z0-9]/.test(cola)) no(`Escribe solo un nombre: ${orden} ${t.v.claves[i]}.`);
  return i;
}
function entreManos(t) {
  if (t.s.falta !== "mano") no("Quién juega se cambia entre mano y mano: acaba esta, o quítala con «borra».");
}
/** Los nombres cortos pueden cambiar cuando alguien llega o se va: si cambian, se dice. */
function otrosNombres(t, haz) {
  const antes = new Map(t.gente().map((p) => [p.nombre, p.clave]));
  haz();
  t.ponerClaves();
  const cambian = t.gente().filter((p) => antes.has(p.nombre) && antes.get(p.nombre) !== p.clave);
  return cambian.length > 0 ? [`Cambian los nombres cortos: ${junta(cambian.map((p) => `${p.clave} (${p.nombre})`))}.`] : [];
}
/** Desde cuándo vale lo que se cambia: si en esta mano aún no hay jugadas, desde esta, y se reparte otra vez. */
function desdeYa(t, dicho, ...avisos) {
  const ya = !t.hayJugadas(), empezada = t.s.falta !== "mano";
  t.di(`${dicho} desde ${ya ? "esta mano" : "la próxima mano"}.`, ...avisos);
  if (empezada && ya) t.repartirOtraVez();
}
function ponerCiegas(t, ciegas, ante) {
  const { v } = t;
  if (ante !== undefined) v.ante = ante;
  v.proximas = ciegas;
  if (v.reloj) v.reloj.desde = t.minuto();
  desdeYa(t, `Ciegas ${ciegas.map(miles).join("/")}${ante === undefined ? "" : ante > 0 ? ` y ante ${miles(ante)}` : ", sin ante,"}`, ...(ante > 0 ? [CON_ANTE] : []));
}

/** Las fichas de cada uno, empezando por mí. */
function verMesa(t) {
  const { asientos, boton, falta } = t.s, reparte = falta === "mano" ? t.quienReparte() ?? boton : boton;
  const hay = t.enOrden().filter((i) => asientos[i].fichas > 0 || asientos[i].enElBote > 0), ancho = Math.max(7, ...hay.map((i) => asientos[i].nombre.length)), corto = Math.max(3, ...hay.map((i) => t.v.claves[i].length));
  return hay.map((i) => {
    const { nombre, fichas, ciega, estado } = asientos[i];
    const mas = [
      i === reparte && "reparte", ciega && `ciega ${ciega === "pequeña" ? "chica" : "grande"}`, estado === "retirado" && "retirado",
      estado === "todo dentro" && "con todo", t.ausente(i) && "no está",
    ].filter(Boolean).join(", ");
    return `${t.v.claves[i].padEnd(corto)} ${mayuscula(t.nombre(i)).padEnd(ancho)} ${`${t.v.aprox.includes(nombre) ? "~" : ""}${miles(fichas)}`.padStart(7)}${mas ? `   ${mas}` : ""}`;
  });
}

/** Al corregir fichas en un torneo: si solo hay una persona a ojo, se queda con lo que falte. Si no cuadra, se dice. */
function cuadrar(t) {
  const { v } = t, suma = t.suma(), falta = v.total - suma, aOjo = t.gente().filter((p) => v.aprox.includes(p.nombre) && p.fichas > 0);
  if (falta === 0) return `Suman ${miles(suma)}: cuadra.`;
  const [una] = aOjo, tiene = aOjo.length === 1 ? una.fichas + falta : 0;
  if (tiene > 0 && una.estado !== "todo dentro") {
    t.ponerFichas(una.asiento, tiene);
    v.aprox = v.aprox.filter((nombre) => nombre !== una.nombre);
    return `${una.asiento === t.yo ? "Tú te quedas" : `${una.nombre} se queda`} con ${miles(tiene)}, para que sumen ${miles(v.total)}.`;
  }
  return `Ojo: suman ${miles(suma)} y deberían ser ${miles(v.total)} (${falta > 0 ? "faltan" : "sobran"} ${miles(Math.abs(falta))}).`;
}

/** «Ganó Ana»: cambia quién se llevó la última mano sin acabar, aunque ya haya empezado la siguiente. */
function corregirGanador(t, ganan) {
  const { v } = t, { asientos, falta } = t.s, de = v.deAntes ?? no("La última mano ya tiene ganador. Si las fichas no cuadran: fichas, el nombre y cuántas tiene.");
  const nombres = ganan.map((i) => asientos[i].nombre), fuera = ganan.filter((i) => !de.vivos.includes(asientos[i].nombre)), quien = (nombre) => asientos.findIndex((a) => a?.nombre === nombre);
  if (fuera.length > 0) no(`${mayuscula(t.nombre(fuera[0]))} no ${fuera[0] === t.yo ? "seguías" : "seguía"} en esa mano. Seguían ${junta(de.vivos.map((n) => t.nombre(quien(n))))}.`);
  const partes = repartirBotes(de, nombres);
  for (const nombre of new Set([...Object.keys(de.partes), ...Object.keys(partes)])) {
    const i = quien(nombre), cambia = (partes[nombre] ?? 0) - (de.partes[nombre] ?? 0), queda = asientos[i].fichas + cambia;
    if (cambia === 0) continue;
    if (asientos[i].estado === "todo dentro" || queda < 0 || (queda === 0 && falta !== "mano")) no(`A ${nombre} no le salen las cuentas. ${falta === "mano" ? "Corrige" : "Cuando acabe esta mano, corrige"} con fichas, el nombre y cuántas tiene.`);
    t.ponerFichas(i, queda);
  }
  v.deAntes = null;
  t.di(`Apuntado: ${ganan.length > 1 ? "ganaron" : "ganó"} ${t.nombres(ganan)} los ${miles(de.bote)}.`);
}

export const ORDEN = {
  borra(t, resto) {
    if (resto) no("Para quitar la mano entera: borra. Para quitar la última línea: u.");
    if (t.s.falta === "mano") no("No hay ninguna mano empezada.");
    t.quitarMano();
    t.di("Mano borrada.");
  },

  mesa(t) { t.di(...verMesa(t)); },
  porque(t) { t.di(...(t.v.porque ?? no("Todavía no te he dado ningún consejo."))); },
  ayuda(t) { t.di(...ayuda(t.v.claves[t.enOrden().at(-1)])); },

  fichas(t, resto) {
    if (resto === "") return t.di(...verMesa(t));
    const { v } = t, { asientos, torneo } = t.s, dichas = [];
    if (/^[\d,. ]+$/.test(resto)) {
      const nums = leerNumeros(resto) ?? no("Solo números enteros, separados por espacios."), hay = t.enOrden().filter((i) => asientos[i].fichas > 0);
      if (nums.length !== hay.length) no(`Son ${cuantos(hay.length, "persona", "personas")} y leo ${cuantos(nums.length, "número", "números")}. El orden es: ${hay.map((i) => t.nombre(i)).join(", ")}.${nums.length === 1 ? ` Si son las tuyas: fichas yo ${nums[0]}.` : ""}`);
      nums.forEach((n, k) => dichas.push([hay[k], n]));
    } else for (let cola = resto; cola !== "";) {
      const [i, detras] = t.quien(cola), texto = detras.replace(/^(?:(?:tiene|tengo|con|a)\b|[ :=,])+/, "");
      const n = leerNumero(texto) ?? no(`¿Cuántas fichas ${i === t.yo ? "tienes tú" : `tiene ${t.nombre(i)}`}? Escribe fichas ${v.claves[i]} y el número.`);
      dichas.push([i, n[0]]);
      cola = texto.slice(n[1]).replace(/^(?: ?fichas\b)?(?:[ ,;.]|y )*/, "");
    }
    for (const [i, n] of dichas) {
      const { estado } = asientos[i], suyo = v.claves[i];
      if (estado === "todo dentro") no(`${mayuscula(t.nombre(i))} ya ${i === t.yo ? "fuiste" : "fue"} con todo. Si no fue así, quita esa jugada con u; si las cuentas no salen, corrige al acabar la mano.`);
      if (estado === "juega" && n === 0) no(`A media mano nadie que siga tiene 0 detrás. Si fue con todo: ${i === t.yo ? "t" : `${suyo} t`}.`);
      t.ponerFichas(i, n);
      v.aprox = v.aprox.filter((nombre) => nombre !== asientos[i].nombre);
      if (v.deAntes?.vivos.includes(asientos[i].nombre)) v.deAntes = null; // ya están contadas: «gano» no puede tocarlas
    }
    t.di(`Apuntado: ${dichas.map(([i, n]) => `${t.nombre(i)} ${miles(n)}`).join(", ")}.`);
    if (torneo) t.di(cuadrar(t));
    else v.total = t.suma();
  },

  ciegas(t, resto) {
    const nums = leerNumeros(resto);
    if (![2, 3].includes(nums?.length)) no("Escribe las dos: ciegas 15 30. Si hay ante, al final: ciegas 15 30 5.");
    if (!(nums[1] > 0 && nums[0] <= nums[1])) no("Primero la chica y después la grande: ciegas 15 30.");
    ponerCiegas(t, nums.slice(0, 2), nums[2]);
  },

  suben(t, resto) {
    const { v } = t, { torneo } = t.s, aCuanto = leerNumeros(resto.replace(/^(?:las ciegas )?(?:a )?/, ""));
    if (/^(?:(?:ya|ahora|las ciegas|las dos) ?)*$/.test(resto)) return ponerCiegas(t, nivelDespues(t.ciegas()[1]));
    if (aCuanto?.length > 1) return ORDEN.ciegas(t, aCuanto.join(" "));
    if (!torneo) no("Sin torneo las ciegas no suben solas. Para cambiarlas: ciegas 10 20.");
    const cada = leerSuben(resto) ?? no("Escribe suben (ahora), o cuándo: suben 12 manos, suben 15 min, suben nunca, suben yo te aviso.");
    t.acordar((mesa) => mesa.ajustar({ niveles: nivelesDe(cada), manosEnElNivel: 0 }));
    v.reloj = cada.minutos ? { cada: cada.minutos, desde: t.minuto() } : null;
    t.di(cada.minutos ? `Cada ${cuantos(cada.minutos, "minuto", "minutos")} te recuerdo que suban.` : cada.manos ? `Suben solas cada ${cuantos(cada.manos, "mano", "manos")}.` : cada.nunca ? "Las ciegas ya no suben." : "Cuando suban, escribe: suben.");
  },

  ante(t, resto) {
    const n = /^(?:no|sin|nada|sin ante)$/.test(resto) ? 0 : leerNumero(resto)?.[0] ?? no("¿De cuánto? ante 5. Para quitarlo: ante 0.");
    t.v.ante = n;
    desdeYa(t, n > 0 ? `Ante de ${miles(n)} por persona` : "Sin ante", ...(n > 0 ? [CON_ANTE] : []));
  },

  premios(t, resto) {
    const { v } = t, { torneo } = t.s;
    if (/^(?:sin|no)\b/.test(resto)) {
      t.acordar((mesa) => mesa.ajustar({ premios: null, niveles: "nunca" }));
      v.reloj = null;
      return t.di(SIN_TORNEO);
    }
    const premios = leerPremios(resto) ?? no("Escribe cómo se reparten: premios 65 35, premios uno, o premios sin torneo.");
    t.acordar((mesa) => mesa.ajustar({ premios, ...(torneo ? {} : { niveles: null }) }));
    v.total = t.suma();
    t.di(premios.length === 1 ? "Premios: todo para el primero." : `Premios: ${premios.map(miles).join(", ")}.`);
  },

  reparte(t, resto) {
    if (t.hayJugadas()) no("Ya hay jugadas en esta mano: quítala con «borra» y vuelve a empezarla.");
    const i = persona(t, resto, "reparte");
    if (!t.puedeJugar(i)) no(`${mayuscula(t.nombre(i))} no ${i === t.yo ? "juegas" : "juega"} ahora.`);
    t.v.reparte = t.s.asientos[i].nombre;
    if (t.s.falta !== "mano") t.repartirOtraVez();
  },

  levanta(t, resto) {
    const i = persona(t, resto, "levanta"), { v } = t, { asientos: { [i]: { nombre } }, torneo } = t.s;
    if (i === t.yo) no("Si te levantas tú, no apuntes nada. Al volver: reparte y el nombre, y fichas.");
    v.ausentes = [...v.ausentes.filter((n) => n !== nombre), nombre];
    t.acordar((mesa) => mesa.ausente(i, true));
    t.di(`${nombre} no está: ${torneo ? "paga sus ciegas y pasa siempre" : "no se le reparte"}, hasta que escribas: vuelve ${v.claves[i]}.`);
    t.solas();
  },
  vuelve(t, resto) {
    const i = persona(t, resto, "vuelve"), { v } = t, { nombre } = t.s.asientos[i];
    if (i === t.yo) no("Tú nunca te fuiste. Si te saltaste manos: reparte y el nombre, y fichas.");
    v.ausentes = v.ausentes.filter((n) => n !== nombre);
    t.acordar((mesa) => mesa.ausente(i, false));
    t.di(`${nombre} vuelve a jugar.`);
  },

  adios(t, resto) {
    if (resto === "") no("¿Quién se va? Por ejemplo: adios be. Para cerrar el programa: fin.");
    const i = persona(t, resto, "adios"), { v } = t, { asientos, torneo } = t.s, { nombre, fichas } = asientos[i];
    if (i === t.yo) no("Si te vas tú, escribe fin: la partida queda guardada.");
    entreManos(t);
    // Si iba a repartir, reparte el siguiente.
    if (v.reparte === nombre) v.reparte = [1, 2, 3, 4, 5].map((k) => asientos[(i + k) % 6]).find((a) => a && t.puedeJugar(a.asiento))?.nombre ?? null;
    const cambian = otrosNombres(t, () => t.mesa.levantar(i));
    v.total -= fichas;
    Object.assign(v, { ausentes: v.ausentes.filter((n) => n !== nombre), aprox: v.aprox.filter((n) => n !== nombre), deAntes: v.deAntes?.vivos.includes(nombre) ? null : v.deAntes });
    const quedan = t.gente().filter((p) => p.fichas > 0).length;
    t.di(`${nombre} se va con ${miles(fichas)}. ${quedan === 1 ? "Queda" : "Quedan"} ${cuantos(quedan, "jugador", "jugadores")}${torneo ? ` y ${miles(v.total)} fichas` : ""}.`, ...cambian);
  },

  llega(t) {
    entreManos(t);
    const { v } = t, { nombre, fichas, detras } = leerLlegada(t.linea) ?? no("Escribe nombre, fichas y detrás de quién se sienta: llega eva 1500 detras de be.");
    if (fichas === 0) no("¿Con cuántas fichas llega?");
    const ya = t.gente().find((p) => p.limpio === soloLetras(nombre));
    if (ya) no(ya.fichas > 0 ? `Ya hay alguien que se llama ${ya.nombre}. Ponle otro nombre.` : `${ya.nombre} ya tiene su sitio, sin fichas: recompra ${ya.clave} ${fichas}.`);
    const pega = pegaDeLosNombres([nombre]), [i] = t.quien(detras);
    if (pega) no(pega);
    let donde;
    const cambian = otrosNombres(t, () => {
      donde = t.hueco(i);
      t.mesa.sentar(donde, { nombre, fichas });
    });
    v.total += fichas;
    const juegan = t.enOrden().filter((k) => t.s.asientos[k].fichas > 0), sitio = juegan.indexOf(donde);
    const entre = juegan.length > 2 ? `, entre ${t.nombre(juegan.at(sitio - 1))} y ${t.nombre(juegan[(sitio + 1) % juegan.length])}` : "";
    t.di(`${nombre} (${v.claves[donde]}) entra con ${miles(fichas)}${entre}.`, ...cambian);
  },

  recompra(t, resto) {
    const [i, cola] = t.quien(resto), { v } = t, { fichas, estado } = t.s.asientos[i], n = leerNumero(cola.replace(/^(?:con|por|de)? ?/, ""))?.[0];
    if (!n) no(`¿Cuántas fichas? recompra ${v.claves[i]} 1000.`);
    if (estado === "juega" || estado === "todo dentro") no("En mitad de una mano no se puede.");
    t.ponerFichas(i, fichas + n);
    v.total += n;
    t.di(`${mayuscula(t.nombre(i))}: ${miles(n)} más, ${miles(fichas + n)} en total.`);
  },

  gano(t, resto) {
    const { falta, asientos } = t.s;
    if (falta === "resultado") return t.leerTrozos(resto || no("¿Quién ganó? Escribe su nombre, yo, o los dos si se repartió."));
    const ganan = [];
    for (let cola = resto; cola !== "" || ganan.length === 0;) {
      const [i, detras] = t.quien(cola);
      ganan.push(i);
      cola = detras.replace(/^(?:[ ,;.]|[ye] )+/, "");
    }
    if (falta === "mano" || t.sigo()) {
      if (falta !== "mano" && !t.v.deAntes) no("Todavía estás en esta mano. Cuando acabe te pregunto quién ganó.");
      return corregirGanador(t, ganan);
    }
    // Ya no sigo en esta mano y vi quién se la llevó: se cierra con ese ganador.
    const ajeno = ganan.find((i) => !["juega", "todo dentro"].includes(asientos[i].estado));
    if (ajeno !== undefined) no(`${mayuscula(t.nombre(ajeno))} no ${ajeno === t.yo ? "sigues" : "sigue"} en esta mano.`);
    t.cerrarSinVer(ganan);
  },

  pregunta(t, resto) {
    if (!t.fuera && t.mesa && t.s.falta !== "mano") no("Primero acaba la mano que tienes empezada, o quítala con «borra».");
    const sin = resto.replace(/,? sin torneo$/, ""), nums = leerNumeros(sin);
    if (!(nums?.length >= 5)) no("Escribe cuántos juegan, sus fichas, las ciegas y cuántos hablan antes que tú: pregunta 6 1500 25/50 2.");
    const [n] = nums, fichas = nums.slice(1, -3), ciegas = nums.slice(-3, -1), antes = nums.at(-1);
    if (n > 6) no("Solo sé jugar con 6 como mucho. Cuenta solo a los que siguen en la mano.");
    if (n < 2) no("Tienen que jugar dos por lo menos, contándote a ti.");
    if (antes >= n) no(`Con ${n} jugadores, antes que tú hablan de 0 a ${n - 1}.`);
    if (fichas.length !== 1 && fichas.length !== n) no(`Son ${n} jugadores y leo ${fichas.length} cantidades de fichas.`);
    if (fichas.includes(0)) no("Todos tienen que tener fichas.");
    if (!(ciegas[1] > 0 && ciegas[0] <= ciegas[1])) no("Las ciegas, primero la chica y después la grande: 25/50.");
    // En el asiento 0, el que reparte. Habla primero el 3; entre dos, el que reparte.
    const donde = (orden) => (n === 2 ? orden : (3 + orden) % n), yo = donde(antes), jugadores = Array(n).fill(null), chica = n === 2 ? 0 : 1;
    for (let k = 0; k < n; k++) jugadores[donde(k)] = { nombre: k === antes ? "Yo" : `J${k + 1}` };
    for (let k = 0; k < n; k++) jugadores[(yo + k) % n].fichas = fichas[k] ?? fichas[0];
    // Los premios, los de la partida abierta.
    const partida = (t.fuera ? t.fuera.mesa : t.mesa)?.guardar(), torneo = sin === resto && (partida?.torneo ?? true), premios = torneo ? partida?.premios ?? [65, 35] : null;
    t.irFuera(nuevaMesa({ bot: t.bot, jugadores, yo, ciegas, premios, niveles: torneo ? null : "nunca", boton: 0, ...t.conSemilla() }));
    const orden = Array.from({ length: n }, (_, k) => donde(k)).map((i) => `${t.nombre(i)}${i === 0 ? " (reparte)" : ""}${i === chica ? " (chica)" : i === chica + 1 ? " (grande)" : ""}`);
    t.di(`Mano suelta${torneo ? "" : ", sin torneo"}. Hablan en este orden: ${orden.join(", ")}.`);
  },

  ficha(t, resto) {
    const n = leerNumero(resto)?.[0];
    if (!n) no("¿Cuál es la ficha más chica? ficha 25.");
    t.v.ficha = n;
    t.ponerFicha();
    t.di(`Redondeo a fichas de ${miles(n)}.`);
  },

  palos(t, resto) {
    const { v } = t, cual = /ing/.test(resto) ? "ingles" : /esp/.test(resto) ? "español" : null;
    if (!cual) no(`La c es de ${v.palos === "ingles" ? "clubs (tréboles)" : "corazones"}. Para cambiarlo: palos ${v.palos === "ingles" ? "español" : "ingles"}.`);
    v.palos = cual;
    t.di(`La c es de ${cual === "ingles" ? "clubs (tréboles)" : "corazones"}.`);
  },

  nueva() { no("Para otra partida, escribe solo: nueva. Para otra mano, escribe tus cartas."); },
  fin(t, resto) {
    if (resto || !t.fuera?.mesa) no("Para cerrar, escribe solo: fin.");
    t.volverDeFuera();
    t.di("Vuelves a la partida.");
  },
};
