// Lo que pasa en una mesa de verdad y el bot oficial no tiene: deshacer, guardar, gente que llega o se va, fichas
// que no cuadran, ciegas cortas, decimales, manos a medias... Aquí lo que tiene que salir está calculado a mano.
import { abrirMesa, carta, cartaEnEspanol, codigo, dibujo, nombreDeCarta, nuevaMesa } from "../nucleo.mjs";
import { cargarBot } from "../nucleo/modelo.mjs";
import { Cuenta, DE_LA_APP } from "./comun.mjs";
import { dado } from "./personas.mjs";

// La regla de los ausentes se prueba siempre, aunque el bot que haya no la pida.
const cuenta = new Cuenta("La mesa de verdad"), bot = { ...cargarBot(DE_LA_APP), ausentes: true }, { igual, ver, falla } = Object.fromEntries(["igual", "ver", "falla"].map((k) => [k, cuenta[k].bind(cuenta)]));
const NOMBRES = ["Yo", "Ana", "Luis", "Eva", "Paco", "Marta"];
const mesaDe = (fichas, mas = {}) => nuevaMesa({ bot, jugadores: fichas.map((n, i) => n === null ? null : { nombre: NOMBRES[i], fichas: n }), ciegas: [10, 20], premios: [390, 210], semilla: 5, ...mas });
const subir = (a) => ({ tipo: "subir", a }), sentados = (fichas) => fichas.filter((n) => n !== null), tienen = (m) => sentados(m.situacion().asientos.map((a) => a?.fichas ?? null));

{ // Tres con todo y fichas distintas: un bote principal y dos al lado, y cada uno para quien toca.
  const m = mesaDe([1000, 100, 400, 1000]);
  m.empezarMano({ boton: "Eva" }); // Yo la pequeña, Ana la grande, habla Luis
  m.accion("Luis", "todo");
  m.accion("Eva", "todo");
  m.accion("Yo", "igualar");
  m.accion("Ana", "todo");
  const s = m.situacion();
  igual(s.botes, [{ cantidad: 400, quienes: [0, 1, 2, 3] }, { cantidad: 900, quienes: [0, 2, 3] }, { cantidad: 1200, quienes: [0, 3] }], "los tres botes");
  igual(s.falta, "resultado", "falta quién gana");
  falla("ganador", () => m.terminarMano({ ganadores: ["Ana"] }), "Ana no puede ganar los botes de al lado");
  igual(sentados(m.terminarMano({ ganadores: [["Ana"], ["Luis"], ["Yo", "Eva"]] }).fichas), [600, 400, 900, 600], "cada bote para quien lo gana");
  m.deshacer();
  // Lo mismo, dicho con las cartas: Ana gana con trío; Luis con dobles parejas; Yo y Eva empatan.
  m.cartas({ mesa: ["2c", "7d", "Jh", "Qs", "4c"] });
  igual(sentados(m.terminarMano({ manos: { Ana: ["2d", "2h"], Luis: ["Jc", "7s"], Yo: ["As", "Kd"], Eva: ["Ah", "Kc"] } }).fichas), [600, 400, 900, 600], "cada bote para quien enseña lo mejor");
}
{ // Si el bote no se puede partir, la ficha que sobra es para el primero después del botón.
  const m = mesaDe([1000, 1000, 1000], { ciegas: [5, 10] });
  m.empezarMano({ boton: 0 });
  m.accion("Yo", subir(25));
  m.accion("Ana", "retirarse");
  m.accion("Luis", "igualar");
  for (const mesa of [["2c", "7d", "Jh"], ["Qs"], ["4c"]]) { m.cartas({ mesa }); m.pasanHasta(); }
  igual(m.situacion().bote, 55, "el bote");
  igual(sentados(m.terminarMano({ ganadores: ["Yo", "Luis"] }).fichas), [1002, 995, 1003], "la ficha que sobra");
}
{ // Una ciega grande corta: en una mesa de verdad se iguala la ciega entera; el oficial iguala lo que haya puesto.
  for (const [reglas, igualar, minimo] of [["mesa", 20, 40], ["oficial", 10, 30]]) {
    const m = mesaDe([1500, 1500, 8, 1500], { reglas });
    m.empezarMano({ boton: 0 }); // Luis es la grande y solo tiene 8
    const s = m.situacion();
    igual([s.turno, s.igualar, s.minimo], [3, igualar, minimo], `ciega corta con las reglas de ${reglas}`);
  }
  // Si solo uno puede jugarle, no tiene que poner más de lo que hay enfrente.
  const m = mesaDe([1500, 5]);
  m.empezarMano({ boton: 0 });
  igual(m.situacion().falta, "resultado", "contra cinco fichas no hay nada que decidir");
}
{ // Un todo dentro que no llega a una subida entera no deja volver a subir a quien ya habló.
  const m = mesaDe([1500, 1500, 1500, 130]);
  m.empezarMano({ boton: 3 });
  m.accion("Luis", subir(100));
  m.accion("Eva", "todo"); // a 130: solo 30 más
  m.accion("Yo", "igualar");
  m.accion("Ana", "retirarse");
  igual([m.situacion().turno, m.situacion().puede.subir], [2, false], "Luis ya habló: solo puede igualar");
  falla("cerrada", () => m.accion("Luis", subir(400)), "no puede volver a subir");
  igual(m.accion("Luis", subir(400), { permitir: true }).a, 400, "si en la mesa lo dan por bueno, se apunta");
}
{ // Lo que no se puede hacer se dice, y la mesa se queda como estaba.
  const m = mesaDe([1500, 1500, 1500]);
  falla("mano", () => m.accion("Ana", "pasar"), "sin mano");
  m.empezarMano({ boton: 0 });
  const antes = JSON.stringify(m.guardar());
  falla("mano", () => m.empezarMano(), "ya hay una mano");
  falla("turno", () => m.accion("Ana", "retirarse"), "no le toca");
  falla("falta", () => m.accion("Yo", "pasar"), "no puede pasar");
  falla("minimo", () => m.accion("Yo", subir(30)), "subida pequeña");
  falla("cantidad", () => m.accion("Yo", subir(20)), "subir a lo mismo");
  falla("cantidad", () => m.accion("Yo", subir(50.5)), "decimales donde no los hay");
  falla("cantidad", () => m.accion("Yo", { tipo: "subir" }), "subir sin decir a cuánto");
  falla("fichas", () => m.accion("Yo", subir(2000)), "más fichas de las que tiene");
  falla("jugada", () => m.accion("Yo", "bailar"), "jugada que no existe");
  falla("asiento", () => m.accion("Pepe", "retirarse"), "alguien que no está");
  falla("cartas", () => m.consejo(), "sin mis cartas no hay consejo");
  falla("cartas", () => m.cartas({ mias: ["As", "As"] }), "carta repetida");
  falla("cartas", () => m.cartas({ mias: ["As"] }), "una sola carta");
  falla("carta", () => m.cartas(["As", "1x"]), "carta que no existe");
  falla("turno", () => m.cartas({ mesa: ["2c", "7d", "Jh"] }), "el flop antes de tiempo");
  falla("turno", () => m.terminarMano({ ganadores: ["Yo"] }), "terminar antes de tiempo");
  falla("mano", () => m.levantar("Luis"), "irse sin retirarse");
  igual(JSON.stringify(m.guardar()), antes, "después de los errores todo sigue igual");
  falla("jugadores", () => mesaDe([1500]), "un solo jugador");
  falla("jugadores", () => mesaDe([1, 2, 3, 4, 5, 6, 7]), "siete jugadores");
  falla("jugadores", () => nuevaMesa({ bot }), "sin jugadores");
  falla("ciegas", () => mesaDe([100, 100], { ciegas: [20, 10] }), "ciegas al revés");
  falla("ciegas", () => mesaDe([100, 100], { ciegas: undefined }), "sin ciegas");
  falla("premios", () => mesaDe([100, 100], { premios: [100, 200] }), "premios al revés");
  falla("nombre", () => nuevaMesa({ bot, ciegas: [1, 2], jugadores: [{ nombre: "Ana", fichas: 9 }, { nombre: "ána", fichas: 9 }] }), "dos con el mismo nombre");
  falla("cantidad", () => nuevaMesa({ bot, ciegas: [1, 2], jugadores: [{ nombre: "Ana", fichas: "9" }, { nombre: "Eva", fichas: 9 }] }), "fichas que no son un número");
}
{ // Ir con todo sirve para igualar y para subir, y si las fichas de verdad eran otras se corrigen.
  const m = mesaDe([1500, 1500, 1500, 1500]);
  m.empezarMano({ boton: "Eva" });
  const a = m.accion("Luis", { tipo: "todo", a: 340 });
  igual([a.tipo, a.a, a.corregidas, a.texto], ["subir", 340, -1160, "Luis sube a 340 con todo"], "Luis tenía 340");
  const b = m.accion("Eva", { tipo: "todo", a: 200 });
  igual([b.tipo, b.a, b.corregidas], ["igualar", 200, -1300], "Eva no llega a igualar");
  m.accion("Yo", "retirarse");
  const c = m.accion("Ana", { tipo: "todo", pone: 1600 });
  igual([c.tipo, c.corregidas, c.acabada], ["igualar", 120, true], "contra gente con todo, ir con todo es igualar");
  const fin = m.terminarMano({ ganadores: ["Luis"] });
  igual([sentados(fin.fichas), fin.diferencia, fin.eliminados], [[1490, 1280, 890, 0], 0, [3]], "las cuentas salen con las fichas corregidas");
}
{ // Deshacer: jugar al azar deshaciendo y repitiendo jugadas deja la mesa igual que jugar sin deshacer.
  const r = dado(77), derecho = mesaDe([1500, 900, 2300, 400, 1500, 60]), torcido = mesaDe([1500, 900, 2300, 400, 1500, 60]);
  let pasos = 0;
  const dos = (haz) => {
    haz(derecho);
    const antes = JSON.stringify(torcido.guardar());
    haz(torcido);
    if (r() < 0.6) {
      torcido.deshacer();
      igual(JSON.stringify(torcido.guardar()), antes, "deshacer deja la mesa como estaba");
      haz(torcido);
    }
    pasos++;
  };
  for (let n = 0; n < 12 && derecho.situacion().asientos.filter((a) => a.fichas > 0).length > 1; n++) {
    const baraja = Array.from({ length: 52 }, (_, i) => i).sort(() => r() - 0.5);
    dos((m) => m.empezarMano());
    if (derecho.situacion().asientos[0].estado === "juega") dos((m) => m.cartas({ mias: baraja.slice(0, 2) }));
    for (let s; !["resultado", "terminar"].includes((s = derecho.situacion()).falta);) {
      if (s.falta !== "accion") dos((m) => m.cartas({ mesa: baraja.slice(2 + s.tablero.length, { flop: 5, turn: 6, river: 7 }[s.falta]) }));
      else {
        const q = r(), que = q < 0.3 && s.puede.retirarse ? "retirarse" : q < 0.85 || !s.puede.subir ? "igualar" : { tipo: "subir", a: s.minimo };
        dos((m) => m.accion(null, que));
      }
    }
    const vivos = derecho.situacion().asientos.filter((a) => ["juega", "todo dentro"].includes(a.estado)).map((a) => a.asiento);
    dos((m) => m.terminarMano({ ganadores: vivos }));
  }
  igual(JSON.stringify(torcido.guardar()), JSON.stringify(derecho.guardar()), "al final, las dos mesas son iguales");
  while (torcido.deshacer());
  igual([torcido.situacion().numero, tienen(torcido), torcido.deshacer()], [0, [1500, 900, 2300, 400, 1500, 60], null], "deshaciéndolo todo se vuelve al principio");
  ver(pasos > 80, `pocos pasos: ${pasos}`);
}
{ // Preguntar dos veces, deshacer y volver, o guardar y abrir: la jugada elegida es siempre la misma.
  const m = mesaDe([1500, 1500, 1500, 1500, 1500, 1500]);
  m.empezarMano({ boton: 5, cartas: ["9s", "9d"] });
  m.pasanHasta("Yo");
  const uno = m.consejo(), guardada = JSON.parse(JSON.stringify(m.guardar()));
  igual(m.consejo().elegida, uno.elegida, "preguntar otra vez");
  m.accion("Yo", "retirarse");
  m.deshacer();
  igual(m.consejo().elegida, uno.elegida, "deshacer y preguntar");
  igual(abrirMesa(guardada, { bot }).consejo().elegida, uno.elegida, "guardar, abrir y preguntar");
  ver(Math.abs(uno.jugadas.reduce((a, j) => a + j.probabilidad, 0) - 1) < 1e-5, "las probabilidades suman uno");
  falla("guardada", () => abrirMesa({ version: 0 }, { bot }), "partida de otra versión");
  // Con muchas semillas salen todas las jugadas, tantas veces como dice su probabilidad.
  const veces = new Map(), n = 3000;
  for (let s = 0; s < n; s++) {
    const { texto } = abrirMesa({ ...guardada, azar: String(s * 7919), mano: { ...guardada.mano, sorteo: null } }, { bot }).consejo().elegida;
    veces.set(texto, (veces.get(texto) ?? 0) + 1);
  }
  for (const { texto, probabilidad: p } of uno.jugadas) ver(Math.abs((veces.get(texto) ?? 0) - n * p) <= 4 * Math.sqrt(n * p * (1 - p)) + 1, () => `«${texto}» sale ${veces.get(texto)} veces de ${n} y su probabilidad es ${p}`);
}
{ // La memoria va con la persona: si se va y vuelve, se la recuerda; quien ocupa su sitio empieza de cero.
  const m = mesaDe([1500, 1500, 1500]);
  for (let n = 0; n < 3; n++) {
    m.empezarMano();
    while (m.situacion().falta !== "terminar") m.accion(null, m.situacion().puede.retirarse ? "retirarse" : "pasar");
    m.terminarMano();
  }
  const { fichas } = m.situacion().asientos[1];
  m.levantar("Ana");
  m.sentar(1, { nombre: "Marta", fichas: 800 });
  igual(m.situacion().asientos[1].manos, 0, "Marta es nueva");
  m.levantar("Marta");
  m.sentar(4, { nombre: "ANA", fichas });
  igual([m.situacion().asientos[4].manos, m.situacion().asientos[4].quieto], [3, 0], "a Ana se la recuerda, pero no se la da por ausente");
  igual(Object.keys(m.costumbres()).sort(), ["ANA", "Luis", "Marta", "Yo"], "se guarda lo de todos, y cada persona una sola vez");
  const otra = mesaDe([1000, 1000], { conocidos: m.costumbres() });
  igual(otra.situacion().asientos[1].manos, 3, "y sirve para otra partida");
  // Irse en mitad de una mano, ya retirado: se apunta al acabarla.
  m.empezarMano({ boton: "Yo" });
  m.accion("Yo", "retirarse");
  m.levantar("Yo");
  m.accion("Luis", "retirarse");
  m.terminarMano();
  igual([m.situacion().asientos[0], m.situacion().yo], [null, null], "Yo ya no está");
  falla("asiento", () => m.consejo(), "sin mi asiento no hay consejo");
  m.sentar(0, { nombre: "Yo", fichas: 900, yo: true });
  igual(m.situacion().yo, 0, "vuelvo a mi sitio");
}
{ // Los ausentes: con doce manos sin jugar, el bot les sube lo mínimo con cualquier carta; con once, no.
  const m = mesaDe([5000, 5000, 5000]);
  const vuelta = () => {
    m.empezarMano();
    while (m.situacion().falta !== "terminar") m.accion(null, m.situacion().turno === 0 ? { tipo: "subir", a: m.situacion().minimo } : "retirarse");
    m.terminarMano();
  };
  for (let n = 0; n < 11; n++) vuelta();
  const pregunta = () => {
    m.empezarMano({ boton: 0, cartas: ["7c", "2d"] });
    const c = m.consejo();
    m.deshacer();
    return c;
  };
  igual([m.situacion().asientos[1].quieto, pregunta().porque], [11, "red"], "once manos: todavía no");
  vuelta();
  const c = pregunta();
  igual([m.situacion().asientos[1].quieto, c.porque, c.jugadas.length, c.elegida.cantidad, c.avisos[0].codigo], [12, "ausentes", 1, 40, "ausentes"], "doce manos: sube lo mínimo");
  // Una mano a medias no convierte en ausente a quien seguía en ella.
  m.empezarMano({ boton: 0 });
  m.accion("Yo", "retirarse");
  m.accion("Ana", "retirarse");
  igual(m.situacion().falta, "terminar", "solo queda Luis");
  m.deshacer();
  m.terminarMano({ incompleta: true, ganadores: ["Luis"] });
  igual(m.situacion().asientos.slice(0, 3).map((a) => a.quieto), [1, 12, 12], "a los que seguían no se les cuenta");
  igual(m.situacion().manosSinAcabar, 1, "se apunta que hay una mano a medias");
}
{ // Con centavos, la red ve lo mismo que con esas fichas en números enteros, también con ciegas de 1 a 3.
  const ve = (fichas, ciegas, sube) => {
    const m = nuevaMesa({ bot, jugadores: ["Yo", "Ana", "Luis"].map((nombre, i) => ({ nombre, fichas: fichas[i] })), ciegas, semilla: 1 });
    m.empezarMano({ boton: "Ana", cartas: ["Ah", "9h"] });
    m.accion("Ana", { tipo: "subir", a: sube });
    m.accion("Luis", "igualar");
    return [...m.entradas()];
  };
  igual(ve([12.35, 8.2, 20], [0.05, 0.15], 0.45), ve([1235, 820, 2000], [5, 15], 45), "centavos");
}
{ // Si se dice que alguien no está, no hay que esperar a las doce manos; si vuelve, se deja de contar con ello.
  const m = mesaDe([5000, 5000, 5000]), porque = () => { m.empezarMano({ boton: 0, cartas: ["7c", "2d"] }); const c = m.consejo().porque; m.deshacer(); return c; };
  const antes = porque();
  m.ausente("Ana");
  const una = porque();
  m.ausente("Luis");
  const dos = porque();
  m.ausente("Ana", false);
  igual([antes, una, dos, porque()], ["red", "red", "ausentes", "red"], "ausentes que se dicen");
}
{ // Los premios y los niveles se pueden cambiar con la partida empezada.
  const m = mesaDe([1500, 1500, 1500], { premios: null }), como = (mas) => { const x = mesaDe([1500, 1500, 1500], mas); x.empezarMano({ boton: 0, cartas: ["Ah", "9h"] }); return x.consejo().jugadas; };
  igual(m.situacion().torneo, false, "sin torneo");
  m.ajustar({ premios: [390, 210], niveles: "bot", manosEnElNivel: 3 });
  m.empezarMano({ boton: 0, cartas: ["Ah", "9h"] });
  igual([m.situacion().torneo, m.consejo().jugadas], [true, como({ niveles: "bot", manosEnElNivel: 3 })], "ajustar es lo mismo que haberlo dicho al empezar");
  falla("niveles", () => m.ajustar({ niveles: { manos: 0 } }), "niveles mal dichos");
  falla("cantidad", () => m.accion("Yo", { tipo: "igualar", pone: 30 }), "para igualar no son 30");
  igual(m.accion("Yo", { tipo: "igualar", pone: 20 }).tipo, "igualar", "para igualar son 20");
}
{ // Entre dos, el botón pone la ciega pequeña y habla primero antes del flop y el último después.
  const m = mesaDe([1000, 1000]);
  m.empezarMano({ boton: 1 });
  igual([m.situacion().turno, m.situacion().asientos.slice(0, 2).map((a) => a.ciega)], [1, ["grande", "pequeña"]], "antes del flop");
  m.accion("Ana", "igualar");
  m.accion("Yo", "pasar");
  igual([m.situacion().falta, m.situacion().turno], ["flop", 0], "después");
}
{ // Al pasar de tres a dos, la ciega grande le toca a quien le tocaba.
  const m = mesaDe([1000, 40, 1000]);
  m.empezarMano({ boton: 0 }); // Ana pequeña, Luis grande
  m.accion("Yo", "retirarse");
  m.accion("Ana", "todo");
  m.accion("Luis", "igualar");
  m.terminarMano({ ganadores: ["Luis"] });
  igual([m.situacion().boton, m.empezarMano().boton, m.situacion().asientos[0].ciega], [2, 2, "grande"], "me toca la grande");
}
{ // El botón muerto y la mano sin ciega pequeña de algunos torneos.
  const m = mesaDe([1000, null, 1000, 1000]);
  m.empezarMano({ boton: 1, ciegaPequena: null, ciegaGrande: "Luis" });
  igual([m.situacion().bote, m.situacion().turno, m.situacion().asientos[2].ciega], [20, 3, "grande"], "sin ciega pequeña");
}
{ // Las ciegas suben solas si se sabe cuándo, y si no, cuando se dice.
  const pasa = (m) => { m.empezarMano(); m.pasanHasta(); return m.terminarMano(); };
  const sabe = mesaDe([1000, 1000, 1000], { niveles: { manos: 2, lista: [[10, 20], [15, 30], [20, 40]] } }), ciegas = [];
  for (let n = 0; n < 9; n++) { pasa(sabe); ciegas.push(sabe.situacion().ciegas[1]); }
  igual(ciegas, [20, 20, 30, 30, 40, 40, 80, 80, 160], "suben cada dos manos, y al acabar la lista se doblan");
  const noSabe = mesaDe([1000, 1000, 1000]);
  pasa(noSabe);
  igual([noSabe.empezarMano({ ciegas: [25, 50] }).subieron, noSabe.situacion().ciegas, noSabe.situacion().manosEnElNivel], [true, [25, 50], 0], "suben cuando se dice");
}
{ // Sin torneo: gente que no juega una mano, recompras y centavos.
  const m = nuevaMesa({ bot, ciegas: [0.05, 0.1], ficha: 0.05, semilla: 1, jugadores: ["Yo", "Ana", "Luis", "Eva"].map((nombre) => ({ nombre, fichas: 10 })) });
  m.empezarMano({ boton: "Yo", fuera: ["Luis"] });
  const s = m.situacion();
  igual([s.asientos[2].estado, s.asientos[3].ciega, s.bote, s.torneo], ["no juega", "grande", 0.15, false], "Luis no juega esta mano");
  m.cartas(["Ks", "Kd"]);
  const c = m.consejo(), justas = (n) => Math.abs(Math.round(n * 20) - n * 20) < 1e-9;
  ver(c.jugadas.every((j) => justas(j.cantidad)), () => `cantidades que no se pueden poner con fichas de cinco: ${c.jugadas.map((j) => j.cantidad)}`);
  igual(new Set(c.jugadas.map((j) => j.texto)).size, c.jugadas.length, "no hay dos jugadas iguales");
  ver(c.jugadas.every((j) => j.indice < 2 || j.cantidad >= 0.2), "ninguna subida baja de lo mínimo");
  ver(c.avisos.some((a) => a.codigo === "sin_torneo"), "avisa de que no es un torneo");
  m.accion("Yo", subir(0.3));
  m.accion("Ana", "retirarse");
  igual(m.accion("Eva", { tipo: "subir", pone: 0.8 }).texto, "Eva sube a 0.9", "lo que añade, con decimales");
  falla("cantidad", () => m.accion("Yo", subir(1.905)), "medio centavo");
  m.accion("Yo", "retirarse");
  igual(sentados(m.terminarMano().fichas), [9.7, 9.95, 10, 10.35], "las cuentas con centavos");
  m.ponerFichas("Ana", 20);
  igual(tienen(m)[1], 20, "recompra");
}
{ // Con fichas de 25, los tamaños se redondean, no bajan de lo mínimo y los que coinciden se juntan.
  const m = mesaDe([1500, 1500, 1500, 1500], { ficha: 25, ciegas: [25, 50] }), exacta = mesaDe([1500, 1500, 1500, 1500], { ciegas: [25, 50] });
  for (const x of [m, exacta]) { x.empezarMano({ boton: 3, cartas: ["Ah", "Qh"] }); x.accion("Luis", subir(125)); x.accion("Eva", "retirarse"); }
  const c = m.consejo(), e = exacta.consejo();
  ver(c.jugadas.every((j) => j.indice === 9 || j.cantidad % 25 === 0), () => `no son múltiplos de 25: ${c.jugadas.map((j) => j.cantidad)}`);
  ver(c.jugadas.filter((j) => j.tipo === "subir").every((j) => j.cantidad >= m.situacion().minimo), "ninguna baja de lo mínimo");
  ver(Math.abs(c.jugadas.reduce((a, j) => a + j.probabilidad, 0) - e.jugadas.reduce((a, j) => a + j.probabilidad, 0)) < 1e-6, "no se pierde probabilidad");
  igual(m.accion("Yo", { tipo: "subir", a: c.jugadas.find((j) => j.tipo === "subir").cantidad }).tipo, "subir", "lo que aconseja se puede hacer");
}
{ // Corregir fichas y cartas en mitad de una mano.
  const m = mesaDe([1500, 1500, 1500]);
  m.empezarMano({ boton: 0, cartas: ["As", "Kd"] });
  m.accion("Yo", subir(60));
  m.ponerFichas("Luis", 700);
  igual([m.situacion().asientos[2].fichas, m.situacion().asientos[2].enElBote], [700, 20], "a Luis le quedan 700 detrás");
  m.accion("Ana", "retirarse");
  m.accion("Luis", "igualar");
  m.cartas(["2c", "7d", "Jh"]);
  m.cartas({ tablero: ["2c", "7d", "Js"], mias: ["As", "Ks"] });
  igual([m.situacion().tablero, m.situacion().misCartas], [["2c", "7d", "Js"], ["As", "Ks"]], "cartas corregidas");
  m.accion("Luis", { tipo: "apostar", a: 50 });
  igual(m.consejo().nombre, "Yo", "me toca");
}
{ // Las cartas se escriben de varias formas. La c es tréboles en inglés y corazones en español.
  igual(["As", "aS", "A♠", "10h", "Th", "7c"].map((c) => codigo(carta(c))), ["As", "As", "As", "Th", "Th", "7c"], "en inglés");
  igual(["Ap", "10c", "7t", "Kd", "Q♥"].map((c) => codigo(cartaEnEspanol(c))), ["As", "Th", "7c", "Kd", "Qh"], "en español");
  igual([nombreDeCarta(carta("As")), nombreDeCarta(carta("Tc")), nombreDeCarta(cartaEnEspanol("Jc"))], ["as de picas", "diez de tréboles", "jota de corazones"], "con todas las letras");
  igual([dibujo(carta("Th")), carta(dibujo(carta("Th")))], ["10♥", carta("Th")], "con dibujos");
  for (const mala of ["", "A", "1s", "Ax", "AsKd", null, 52]) falla("carta", () => carta(mala), `carta ${mala}`);
}
{ // Los avisos salen cuando toca.
  const avisos = (m, cartas = ["As", "Kd"]) => { m.empezarMano({ boton: 0, cartas }); m.pasanHasta("Yo"); return m.consejo().avisos.map((a) => a.codigo); };
  igual(avisos(mesaDe([1500, 1500, 1500], { niveles: "bot" })), [], "en su torneo, ninguno");
  igual(avisos(mesaDe([1500, 1500, 1500])), ["ciegas"], "no sabe cuándo suben las ciegas");
  igual(avisos(mesaDe([9000, 9000, 9000], { niveles: "bot", ante: 2 })), ["muchas_fichas", "ante"], "muchas fichas y ante");
}
cuenta.acabar();
