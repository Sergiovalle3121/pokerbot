// informe.txt: the figures of figures.mjs in simple Spanish, for somebody who has not seen the program. First the four
// answers, then whether they can be believed, and at the end what is behind each one.
import { asksForPeople, LIMITS, NO_LEAST, WORTH } from "./answers.mjs";
import { OF_WHAT_IS_DONE } from "./rivers.mjs";
import { plain } from "./zip.mjs";

const n = (x) => x.toLocaleString("en-US");
const missing = (x) => x === null || x === undefined;
/** A number with so many decimals, or a dash if there is none. */
const [whole, one, two, three] = [0, 1, 2, 3].map((decimals) => (x) => (missing(x) ? "-" : x.toFixed(decimals)));
const room = (margin, say = one) => (missing(margin) ? "sin margen" : `±${say(margin)}`);
const list = (words) => (words.length > 1 ? `${words.slice(0, -1).join(", ")} y ${words.at(-1)}` : words.join(""));
/** The three things that can be done, or any other numbers that go together. */
const row = (numbers, say = whole) => (missing(numbers) || missing(numbers[0]) ? "-" : numbers.map((x) => say(x)).join(" / "));
const near = (yes) => (yes ? " (POR POCO: el límite cae dentro del margen)" : "");
const weighing = (weights) => list(weights.map(({ name, weight }) => `${name} ${whole(100 * weight)} %`));

/** Some rows in columns: the first one to the left and the others to the right. */
function table(head, rows) {
  const all = [head, ...rows.map((cells) => cells.map(String))];
  const widths = head.map((_, k) => Math.max(...all.map((cells) => cells[k].length)));
  const line = (cells) => cells.map((cell, k) => (k === 0 ? cell.padEnd(widths[k]) : cell.padStart(widths[k]))).join("  ");
  return all.map((cells) => `  ${line(cells)}`.trimEnd());
}

/** The eight boxes of the small bet, in words. */
const CELL_NAMES = [
  "flop, un rival, bote de menos de 3", "flop, un rival, de 3 a 10", "flop, un rival, 10 o más",
  "turn, un rival, bote de menos de 5", "turn, un rival, de 5 a 10", "turn, un rival, 10 o más",
  "flop, dos rivales, 10 o más", "turn, dos rivales, 10 o más",
];
const FROM = { both: "", everybody: "de todos", quarter: "a otras chicas", null: "ninguna" };
const PRICES = {
  baratas: "baratas (ciega grande de hasta 0.50 dólares)", medianas: "medianas (de 1 a 2 dólares)", caras: "caras (más de 2 dólares)",
};
/** The numbers of the rows of people.py that tell how somebody plays. */
const HABITS = [
  "no entra", "entra sin subir", "sube", "ante una subida se retira", "paga", "resube", "después apuesta",
  "ante una apuesta se retira", "va con todo",
];
const RATES = ["contesta a una subida", "decide tras el flop", "contesta a una apuesta"];

// --- The four answers ----------------------------------------------------------------------------------------------------

const IN_THE_PLAN = "Sigue en el plan. Todavía no está en la app.";

function firstAnswer({ smallBet }, { smallBet: limits, exam: { decisions } }) {
  const { decision, total, margin, pays, fails, could, rest, looks, apiece, here, chances, cells } = smallBet;
  const named = (which) => list(CELL_NAMES.filter((_, k) => which(cells[k]))), empty = cells.filter(({ from }) => from === null).length;
  const say = {
    stays: "LA APUESTA PEQUEÑA SE QUEDA, en las ocho casillas.",
    some: `LA APUESTA PEQUEÑA SE LIMITA a las casillas donde vale: ${CELL_NAMES.filter((_, k) => cells[k].on).join("; ")}.`,
    off: "LA APUESTA PEQUEÑA SE QUITA.",
    measured: "LA APUESTA PEQUEÑA ESPERA A LA GENTE MEDIDA.",
    null: "DE LA APUESTA PEQUEÑA NO SE PUEDE DECIR NADA TODAVÍA.",
  }[decision];
  const lines = [`1. ${say}${near(smallBet.near)}`], also = (words) => lines.push(`   ${words}`);
  if (decision === "stays" || decision === "some") also(IN_THE_PLAN);
  also(`Con las apuestas que hace el bot en el laboratorio da ${two(total)} ciegas cada 100 manos (${room(margin, two)}), y `
    + `hacía falta ${two(limits.total)}.${missing(apiece) ? "" : ` Donde vale, cada una da ${two(apiece)}.`}`);
  if (!missing(here) && 0 < here && here < total) {
    const [theirs, ofTheNine] = [chances, WORTH.map((box) => box.chances)].map((list) => one(list.reduce((a, b) => a + b, 0)));
    also(`Esta gente da menos ocasiones de hacerla que las nueve: ${theirs} de cada 100 manos, y no ${ofTheNine}. Aquí serían unas `
      + `${two(here)} ciegas.`);
  }
  if (rest === null) {
    also(`No se sabe cuánto se retira ante las demás apuestas del flop y del turn: no llegan a ${n(decisions)} decisiones.`);
  } else {
    const less = rest.points < 0, tried = `Solo se ha probado de ${-limits.tried[0]} menos a ${limits.tried[1]} más.`;
    also(`Ante las demás apuestas del flop y del turn se retira ${one(Math.abs(rest.points))} puntos ${less ? "menos" : "más"} que las `
      + `nueve (${room(rest.margin)}). ${decision === "measured" ? tried : less ? "Ya está descontado." : "Eso no suma nada."}`);
  }
  if (decision === null && !pays && could >= limits.total) also("Faltan respuestas: con las casillas vacías podría llegar.");
  if (pays && fails) also("Llega, pero en la mayoría de los sitios no gana nada.");
  if (empty > 0) also(`Casillas apagadas porque no llegan a ${n(limits.answers)} respuestas: ${empty}.`);
  const little = named(({ on, from, loses }) => !on && from !== null && !loses);
  if (little !== "") also(`Por debajo de 0, pero dentro del margen: ${little}. Ahí da igual hacerla que no.`);
  if (looks) {
    const crosses = (worth) => (worth >= limits.total) !== pays;
    if (crosses(looks.without)) {
      also(`OJO: depende de muy pocos. Los ${Math.min(limits.most, looks.makers)} que más hacen esta apuesta reciben el `
        + `${one(looks.share)} % de las respuestas; sin ellos saldría ${two(looks.without)}.`);
    }
    if (crosses(looks.leading)) {
      also(`OJO: si quien contesta trajera la iniciativa tan a menudo como contra el bot, saldría ${two(looks.leading)}.`);
    }
    if (crosses(looks.fewChips)) {
      also(`OJO: solo con quien tiene de 15 a 75 ciegas, saldría ${two(looks.fewChips)}. Muchos rivales del bot están ahí.`);
    }
  }
  return lines;
}

function secondAnswer({ lastRound }, { lastRound: limits }) {
  const { decision, tried, now, moved, nearer } = lastRound, few = now.numbers.slice(0, OF_WHAT_IS_DONE).filter(({ who }) => !who).length;
  if (now.worst === null) return ["2. DE LA ÚLTIMA RONDA NO SE PUEDE DECIR NADA: faltan decisiones."];
  const [say, ...next] = {
    weights: [
      `LA ÚLTIMA RONDA CAMBIA DE PESOS: ${weighing(tried)}.`,
      "   Antes se repite el Paso 2c con esos pesos y con sus límites. Si no pasa, hace falta gente medida.",
    ],
    stays: ["LA ÚLTIMA RONDA SE QUEDA COMO ESTÁ: copia a las cuatro personas por igual.", `   ${IN_THE_PLAN}`],
    measured: ["HACE FALTA GENTE MEDIDA.", "   Hasta tenerla, la última ronda nueva no va a la app."],
    null: ["DE LA ÚLTIMA RONDA NO SE PUEDE DECIR NADA: lo que se ve cuadra, pero faltan decisiones."],
  }[decision];
  const worst = ({ worst: { points, margin } }, unit = "") => `${one(points)}${unit} (${room(margin)})`;
  const lines = [
    `2. ${say}${near(lastRound.near)}`, ...next,
    `   Con partes iguales, el peor de los cinco números falla en ${worst(now, " puntos")}. El límite es ${limits.worst}.`,
  ];
  if (now.fits && nearer.points > 0) {
    lines.push(`   Otra mezcla quedaría ${one(nearer.points)} más cerca (${weighing(tried)}). No hace falta: la que hay ya está medida.`);
  }
  if (!now.fits) {
    const { points, margin } = nearer;
    lines.push(`   Con la mezcla que más se acerca (${weighing(tried)}), en ${worst(moved)}, y la distancia `
      + `${points < 0 ? "sube" : "baja"} ${one(Math.abs(points))} (${room(margin)}), de ${one(now.distance.points)} a `
      + `${one(moved.distance.points)}. Para cambiar tiene que bajar ${limits.nearer}.`);
  }
  if (few > 0) lines.push(`   De los cinco, no se pueden mirar porque no llegan a ${n(limits.times)} veces: ${few}.`);
  const bluffs = now.numbers.slice(OF_WHAT_IS_DONE).filter(({ who }) => who);
  if (bluffs.length > 0) {
    const each = bluffs.map(({ name, real, said }) => `${name}, ${one(real)} de cada 100, y las cuatro, ${one(said)}`);
    lines.push(`   Los faroles no deciden: ${each.join("; ")}.`);
  }
  return lines;
}

/** What is looked at to know whether the nine are still good for the exam. */
const LOOKED = {
  after: "después del flop, en todo", facing: "después del flop, ante una apuesta", before: "antes del flop",
  folds: "de un jugador a otro, lo que se retira ante una apuesta", enters: "de un jugador a otro, las manos que juega",
};

function thirdAnswer({ exam, lastRound, smallBet }) {
  const { decision, looks } = exam;
  const say = {
    stays: "EL EXAMEN DEL BOT SE QUEDA COMO ESTÁ, con las nueve personas.",
    measured: "EN EL EXAMEN DEL BOT SE SIENTA TAMBIÉN GENTE MEDIDA, junto a las nueve personas.",
    strict: "EN EL EXAMEN DEL BOT SE SIENTA TAMBIÉN GENTE MEDIDA, y ninguna mejora contra la gente se da por buena sin pasar con ella.",
    null: "DEL EXAMEN DEL BOT NO SE PUEDE DECIR NADA: falta lo que sale con una raya.",
  }[decision];
  const lines = [`3. ${say}${near(exam.near)}`];
  const asked = [["1", smallBet], ["2", lastRound]].filter(([, answer]) => asksForPeople(answer))
    .map(([question, answer]) => `${question}${answer.near ? " (sale por poco)" : ""}`);
  if (asked.length > 0) {
    lines.push(`   La pide la pregunta ${list(asked)}${looks.some(({ over }) => over > 0) ? ", y también lo que sigue" : ""}.`);
  }
  lines.push(
    "   Cuántas veces de cada 100 hace la gente algo más o menos que las nueve, y cuánto cambia de un jugador a otro:",
    ...table(["", "sale", "margen", "límite", ""], looks.map(({ what, points, margin, limit, second, over, near: close }) => [
      LOOKED[what], one(points), missing(margin) ? "" : room(margin), second === null ? limit : `${limit} y ${second}`,
      over > 0 ? "SE PASA" : close ? "por poco" : "",
    ])),
    "   Es la media de mucha gente: no dice que cada jugador juegue como ellas.",
  );
  return lines;
}

function fourthAnswer({ read }, { reading: limits }) {
  const { decision, players, people } = read;
  const say = {
    enough: "LA LECTURA VALE: se queda como está.",
    some: "LA LECTURA VALE, PERO SE USARÁ POCO.",
    rows: "HACEN FALTA FILAS NUEVAS DE GENTE, y se repite el Paso 1.",
    null: `DE LA LECTURA NO SE PUEDE DECIR NADA: hacen falta ${n(limits.players)} jugadores con 25 manos.`,
  }[decision];
  return [
    `4. ${say}${near(read.near)}`,
    `   Con 25 manos, de ${n(players)} jugadores el bot toma por gente al ${one(people?.points)} % (${room(people?.margin)}). `
      + `Hacía falta el ${limits.enough} %.`,
  ];
}

/** What there is to do with those four answers, in order. It is the list of the plan. */
function nextSteps({ smallBet, lastRound, exam, read }) {
  const people = ["measured", "strict"].includes(exam.decision), bet = ["stays", "some", "measured"].includes(smallBet.decision);
  const weights = lastRound.decision === "weights", rows = read.decision === "rows";
  const unknown = [smallBet, lastRound, exam, read].some(({ decision }) => decision === null);
  const steps = ["Mientras tanto no entra nada en la app."];
  if (unknown) steps.push("Donde no se puede decir nada, se busca por qué antes de seguir.");
  if (smallBet.decision === "off") steps.push("La apuesta pequeña sale del plan.");
  if (smallBet.decision === "some") steps.push("En el plan, la apuesta pequeña se apaga en las casillas donde no vale.");
  if (people) steps.push("Se hace la gente medida y se comprueba que vale (anexo H del encargo).");
  if (rows) steps.push("Se ponen las filas nuevas de gente (están al final de la parte 4).");
  if ((people && bet) || rows) {
    const against = people && bet ? " también contra la gente medida, solo con las casillas encendidas" : "";
    steps.push(`Se repite el Paso 1${against}.`);
  }
  if (people || weights) {
    const against = people ? ", con la gente medida como un grupo más y los límites de los desconocidos flexibles" : "";
    steps.push(`Se repite el Paso 2c${weights ? " con los pesos nuevos" : ""}${against}.`);
  }
  if (people) steps.push("Lo que no gane contra la gente medida se quita, aunque gane contra las nueve.");
  if (steps.length === 1) {
    return ["Nada cambia en el plan: siguen sus pasos. En la app no entra nada hasta que los pase todos y el dueño quiera."];
  }
  return steps.map((step, k) => `${k + 1}. ${step}`);
}

// --- Whether they can be believed ----------------------------------------------------------------------------------------

const MARKS = { true: "BIEN", false: "FALLA", null: "SIN HACER" };

function checksOf({ checks }, { checks: limits }) {
  const [first, second, third, fourth] = [1, 2, 3, 4].map((number) => checks.find(({ check }) => check === number));
  const lines = [`1. ${MARKS[first.ok]}: el programa acierta cuando se sabe la respuesta.`];
  for (const { name, got, right } of first.sets ?? []) {
    lines.push(`   ${name}: la distancia a las nueve sale ${two(got.nine)} y tenía que salir ${two(right.nine)}; la apuesta pequeña, `
      + `${list(got.smallBet.map(two))}, y tenía que salir ${list(right.smallBet.map(two))}.`);
  }
  lines.push(`2. ${MARKS[second.ok]}: las manos se leen bien.`);
  for (const { site, check, what, value, limit } of second.failing) {
    const exact = check === "a" || check === "b"; // these two have no room
    lines.push(`   ${site}, ${what}: ${n(+value.toFixed(2))}, y ${exact ? "tiene que ser" : "el límite es"} ${n(+limit.toFixed(2))}.`);
  }
  if (second.out.length > 0) {
    lines.push(`   Fuera, porque se saltan más de ${limits.skipped} manos de cada 100: ${list(second.out)}.`);
  }
  if (third) {
    lines.push(`3. ${MARKS[third.ok]}: los jugadores se repiten. ${n(third.players)} tienen ${limits.hands} manos o más en el grupo `
      + `principal, y hacen falta ${n(limits.players)}.`);
    if (third.apart) lines.push("   Los nombres no se repiten de un archivo a otro: cada archivo cuenta como gente distinta.");
  }
  if (fourth) {
    const seen = fourth.sites.filter(({ bettors }) => bettors.n > 0).map(({ site, bettors }) => `${one(bettors.seen)} % en ${site}`);
    lines.push(`4. ${MARKS[fourth.ok]}: las cartas se ven. De quienes apuestan en la última ronda y les pagan, se ven las del `
      + `${list(seen) || "0 %, porque no hay"}.`);
    if (!fourth.ok) lines.push(`   Donde no se llega al ${limits.seen} % no se cuentan los faroles.`);
  }
  return lines;
}

// --- What is behind each one ---------------------------------------------------------------------------------------------

function smallBets({ smallBet: { cells, ways, way, sites, looks, chances }, sizes }, limits) {
  const lit = (cell) => `${cell.on ? "encendida" : "apagada"}${cell.near ? ", por poco" : ""}`;
  const box = (cell, k) => {
    const [first, second] = cell.ways;
    return [
      CELL_NAMES[k], two(WORTH[k].times), n(cell.n), FROM[cell.from], row(first && [first.folds, first.raises], one), row(cell.nine, one),
      row(first && [first.value, second.value], two), first ? room(cell.ways[way].margin, two) : "", lit(cell),
    ];
  };
  const inSites = sites.filter(({ answers }) => answers > 0).map(({ site, answers, total, margin, counts }) => (
    `${site}, ${two(total)} (${room(margin, two)}) con ${n(answers)}${counts ? "" : ", no cuenta"}`
  ));
  const [asTheyAre, second] = ways.map(({ total, margin }) => `${two(total)} (${room(margin, two)})`);
  return [
    "Respuestas de quien parece gente y se retira a menudo, a la primera apuesta de una ciega. «Se hace»: apuestas del bot cada "
      + "100 manos. De cada 100 respuestas: cuántas se retiran y cuántas suben, y lo que harían las nueve ahí. «Vale»: ciegas por "
      + "apuesta, contado de las dos maneras.",
    "",
    ...table(["casilla", "se hace", "respuestas", "", "la gente", "las nueve", "vale", "margen", ""], cells.map(box)),
    "",
    `Contadas tal cual, las encendidas dan ${asTheyAre}. Con lo que se separan de las nueve en las mismas situaciones, ${second}. `
      + `Cuenta la peor: la ${way === 0 ? "primera" : "segunda"}.`,
    `Por sitio (cuentan los que tienen ${limits.smallBet.answers} respuestas): ${inSites.join("; ") || "no hay ninguna"}.`,
    ...(looks ? [
      `La hacen ${n(looks.makers)} jugadores, y los ${Math.min(limits.smallBet.most, looks.makers)} que más, el `
        + `${one(looks.share)} %. Sin esos saldría ${two(looks.without)}; con la iniciativa repartida como contra el bot, `
        + `${two(looks.leading)}; solo con quien tiene de 15 a 75 ciegas, ${two(looks.fewChips)}.`,
    ] : []),
    ...(chances ? [
      `Ocasiones de hacerla cada 100 manos, por casilla: ${chances.map((times) => two(times)).join(", ")}. Con las nueve son `
        + `${WORTH.map((box) => two(box.chances)).join(", ")}.`,
    ] : []),
    "",
    "La primera apuesta de cada ronda, por su tamaño en botes: qué contesta la gente (se retira / paga / sube) y cuántas veces de "
      + "cada 100 la usa. No decide nada.",
    "",
    ...table(["", "tamaño", "respuestas", "contestan", "la usan"], sizes.flatMap(({ street, sizes: some }) => (
      some.map(({ size, answers, did, used }) => [street, size, n(answers), row(did), one(used)])
    ))),
  ];
}

function lastRounds({ lastRound: { tried, now, moved, nine, ten, best, strengths, cardsSeen } }) {
  const heads = ["", "veces", "la gente", "las cuatro", "falla en", "margen", "con la otra mezcla", "falla en", "las nueve"];
  const number = ({ name, who, n: times, real, said, points, margin }, k) => {
    const title = `${name}${k >= OF_WHAT_IS_DONE ? " (no decide)" : who === "everybody" ? " (con todos)" : ""}`;
    if (!who) return [title, k >= OF_WHAT_IS_DONE && !cardsSeen ? "no se ven" : "pocas", ...heads.slice(2).map(() => "")];
    return [
      title, n(times), one(real), one(said), one(points), room(margin),
      one(moved.numbers[k].said), one(moved.numbers[k].points), one(nine.numbers[k].said),
    ];
  };
  const line = (what, { distance, worst }) => (
    `  ${what}: distancia ${one(distance?.points)}; el peor número falla en ${one(worst?.points)}.`
  );
  return [
    "Finales entre dos, de quien parece gente. De cada 100 veces, lo que hace la gente y lo que harían las personas en esas mismas "
      + "situaciones.",
    "",
    ...table(heads, now.numbers.map(number)),
    "",
    `De las 84 mezclas de las cuatro en décimas, la que más se acerca a los jugadores de ajuste: ${weighing(tried)}.`,
    line("Las cuatro por igual", now), line("Las cuatro con esa mezcla", moved), line("Las nueve", nine),
    line(`Las diez con sus pesos (${weighing(ten.weights.filter(({ weight }) => weight >= 0.005))})`, ten),
    ...(best ? [line(`La mejor sola, «${best.name}»`, best)] : []),
    "",
    "Las cartas que se enseñan al final, según a cuántas de las otras ganan. De cada 100, las de la gente / las que tendrían las "
      + "cuatro.",
    "",
    ...table(["", "veces", ...strengths], now.cards.map(({ name, n: many, real, said }) => (
      [name, n(many), ...strengths.map((_, g) => row(real && [real[g], said[g]], one))]
    ))),
  ];
}

function exams({ people, boxes, exam: { bySite, boxes: many, spreads: { folds, enters } }, distances }, limits) {
  const { afterTheFlop, beforeTheFlop, folks, fewChips, manyChips, never } = distances;
  const odd = boxes.filter(({ outside, enough }, k) => k >= 4 && enough && outside).length;
  const inSites = bySite.map(({ site, points, margin }) => (
    points === null ? `${site}, pocas` : `${site}, ${one(points)} (${room(margin)})`
  ));
  const box = ({ name, n: times, real, nine, points, margin, enough, outside }) => [
    name, n(times), row(real), row(nine), one(points), times > 0 ? room(margin) : "", !enough ? "pocas" : outside ? "como ninguna" : "",
  ];
  return [
    `Se mira en ${many} de las 36 casillas de después del flop, las que tienen ${n(limits.exam.decisions)} decisiones. En ${odd} de `
      + "ellas la gente hace algo que no hace ninguna de las nueve.",
    `Por sitio: ${inSites.join("; ")}. Solo con los que parecen gente, ${one(folks.points)} (${room(folks.margin)}).`,
    `De quien empezó la mano con 15 a 75 ciegas, ${one(fewChips)}; con más, ${one(manyChips)}. Antes del flop, `
      + `${one(beforeTheFlop.points)} (${room(beforeTheFlop.margin)}).`,
    `Quien ha contestado a ${folds.least} apuestas o más (${n(folds.players)} jugadores) se retira ante ${one(folds.mean)} de cada `
      + `100; de uno a otro cambia ${one(folds.spread)}. Con ${enters.least} manos o más (${n(enters.players)}), juega `
      + `${one(enters.mean)} de cada 100, y cambia ${one(enters.spread)}. Lo que es solo azar ya está quitado.`,
    "",
    "Cada persona sola: su distancia después del flop, y cuántas de cada 100 decisiones de la gente no haría nunca.",
    "",
    ...table(["", "distancia", "no haría nunca"], [...people, "las cuatro juntas", "las nueve juntas"].map((name, k) => (
      [name, one(afterTheFlop[k].points), k < people.length ? one(never[k]) : ""]
    ))),
    "",
    "Las cuarenta casillas. De cada 100 veces: se retira / pasa o paga / apuesta o sube.",
    "",
    ...table(["", "decisiones", "la gente", "las nueve", "distancia", "margen", ""], boxes.map(box)),
  ];
}

function readings({ people, read: { strong, decision }, reads, readsWithReal, rows, like, money, styles }) {
  const line = (what, moments) => [what, ...moments.flatMap(({ n: many, people: folks, strong: bot }) => (
    [n(many), row(many > 0 ? [folks.points, bot.points] : null, one)]
  ))];
  const won = ({ players, points, margin }) => (
    players > 0 ? `${one(points)} ciegas cada 100 manos (${room(margin)}), ${n(players)} jugadores` : "no hay ninguno"
  );
  const [asPeople, , asStrong] = money.reads, all = like.reduce((a, b) => a + b, 0);
  const alike = people.map((name, k) => [name, like[k]]).filter(([, many]) => many > 0).sort((a, b) => b[1] - a[1]);
  const seen = (some) => table(["", ...some.main.flatMap(({ hands }) => ["veces", `${hands} manos`])], [
    line("el grupo principal", some.main), line("sus jugadores de prueba", some.tested), line("con 1,000 manos o más", some.many),
    ...some.byLevel.map((moments, k) => line(`mesas ${rows[k].level}`, moments)),
    ...some.bySite.map(({ site, moments }) => line(site, moments)),
  ]);
  const lines = [
    `Con 25 manos el bot toma por fuertes al ${one(strong?.points)} % (${room(strong?.margin)}).`,
    "",
    "Cada vez que la memoria de un jugador llega a esas manos: cuántas veces pasa, y de cada 100, cuántas parece gente / cuántas "
      + "parece fuerte.",
    "",
    ...seen(reads),
    "",
    `Lo mismo si compara a cada uno también con la gente real (la lista ${readsWithReal.list}, que está apagada):`,
    "",
    ...seen(readsWithReal),
    "",
    `Lo que ganan después de las primeras 75 manos los que tienen ${n(money.least)} o más, sin contar la comisión. Los que parecían `
      + `gente: ${won(asPeople)}. Los que parecían fuertes: ${won(asStrong)}.`,
    "",
    "La gente de cada precio como una fila de nueve números, y cuántas veces por mano contesta a una subida, decide tras el flop y "
      + "contesta a una apuesta (la lectura supone 0.37, 0.95 y 0.35).",
    "",
    ...table(["", ...rows.map(({ level }) => level)], [
      ...HABITS.map((what, k) => [what, ...rows.map((of) => three(of.row?.[k]))]),
      ...RATES.map((what, k) => [what, ...rows.map(({ rates }) => two(rates?.[k]))]),
    ]),
    "",
    all > 0
      ? `A quién se parecen más los ${n(all)} jugadores con 75 manos miradas o más: `
        + `${list(alike.map(([name, many]) => `${name} (${n(many)})`))}.`
      : "No hay jugadores con 75 manos miradas para saber a quién se parecen.",
  ];
  if (decision !== "rows") return lines;
  const style = ({ share, row: numbers }, k) => [
    `entra ${k < 2 ? "poco" : "mucho"} y sube ${k % 2 === 0 ? "poco" : "mucho"}`, one(share), ...HABITS.map((_, i) => three(numbers?.[i])),
  ];
  return [
    ...lines, "", "Filas nuevas de gente, con los jugadores de ajuste. Cada una vale si tiene el 10 % de los jugadores.", "",
    ...table(["", "de cada 100", ...HABITS.map((_, k) => `${k + 1}`)], styles.map(style)),
  ];
}

// --- The whole report ----------------------------------------------------------------------------------------------------

const title = (words) => ["", "", words, "=".repeat(words.length), ""];

/** Long lines are cut at some space, and what follows begins under the text. The rows of the tables stay as they are. */
function wrapped(line, most = 110) {
  if (line.length <= most || (line.startsWith("  ") && /\S {2,}\S/.test(line))) return [line];
  const start = /^ *(\d\. )?/.exec(line)[0].length, cut = line.lastIndexOf(" ", most);
  return cut <= start ? [line] : [line.slice(0, cut), ...wrapped(" ".repeat(start) + line.slice(cut + 1), most)];
}

/** Why some hands do not count, in words, and how many there are. One can have two reasons. */
function leftOut(reading) {
  const all = Object.values(reading), sum = (of) => all.reduce((total, one) => total + of(one), 0);
  const reasons = [
    [sum(({ otherTables }) => otherTables), "de mesas de dos o de más de seis"], [sum(({ noChips }) => noChips), "sin las fichas de todos"],
    [sum(({ antes }) => antes), "en que todos ponen algo antes de empezar"], [sum(({ repeated }) => repeated), "repetidas"],
    [sum(({ skipped }) => Object.values(skipped).reduce((a, b) => a + b, 0)), "que no se entienden"],
  ].filter(([many]) => many > 0).sort((a, b) => b[0] - a[0]);
  const told = reasons.map(([many, what]) => `${n(many)} ${what}`).join("; ");
  return told ? [`No cuentan (alguna tiene dos motivos): ${told}.`] : [];
}

/** What the hands are, and what some words mean in all that comes after. */
function beginning({ hands, players, main, sample, reading, numbers }) {
  return [
    `${n(hands.read)} manos leídas. Cuentan ${n(hands.counted)}, de ${n(players)} jugadores. El grupo principal son las mesas `
      + `${list(main.map((level) => PRICES[level]))}: ${n(hands.main)} manos.`,
    ...leftOut(reading),
    `Las personas inventadas han contestado en ${n(hands.looked)} de ellas (${one(100 * sample)} de cada 100, al azar) y en las `
      + `${n(hands.small)} en que alguien contesta a una apuesta pequeña.${hands.unasked > 0 ? ` En ${n(hands.unasked)} no han podido.` : ""} `
      + (numbers === "today" ? "Son las de hoy: las del examen del bot, y las que copia." : "Son las de antes: people.py en 73901f3."),
    "Cada jugador pesa como mucho 300 manos. Los márgenes son del 95 %. «Distancia»: de cada 100 veces, cuántas más o menos se retira, "
      + "paga o apuesta la gente que las personas, en promedio.",
  ];
}

/** `text` is what the first round says of how the hands are read. */
export function reportOf(figures, text) {
  const { madeUp, stopped, damaged, checks } = figures, limits = madeUp ? NO_LEAST : LIMITS;
  const lines = ["¿LA GENTE INVENTADA SE PARECE A LA DE VERDAD?", ""];
  if (madeUp) {
    lines.push("ES UNA PRUEBA CON MANOS FABRICADAS: no se exige un mínimo de nada, y las respuestas no valen para el bot.", "");
  }
  if (stopped) {
    lines.push("TODAVÍA NO HAY RESPUESTAS. Falla una de las dos primeras comprobaciones, y el encargo manda arreglar el programa "
      + "antes de mirar cómo juega la gente.");
    if (checks.some(({ check, ok }) => check === 2 && ok === false)) {
      lines.push("", "«node show.mjs ARCHIVO» enseña, tal como están escritas, una mano buena de cada sitio y la primera de cada cosa que no "
        + "se entiende.");
    }
  } else {
    if (!madeUp && checks.some(({ check, ok }) => check <= 2 && ok === false)) {
      lines.push("OJO: FALLA UNA DE LAS DOS PRIMERAS COMPROBACIONES y se ha seguido igual. Estas respuestas no valen hasta saber "
        + "por qué falla.", "");
    }
    const answers = [firstAnswer, secondAnswer, thirdAnswer, fourthAnswer].map((answer) => answer(figures, limits));
    lines.push(...beginning(figures), ...title("LAS CUATRO RESPUESTAS"), ...answers.flatMap((some, k) => (k === 0 ? some : ["", ...some])));
    lines.push(...title("QUÉ SE HACE AHORA"), ...nextSteps(figures));
  }
  lines.push(...title("¿SE PUEDE CREER?"), ...checksOf(figures, limits));
  if (damaged.length > 0) {
    const names = damaged.slice(0, 5).map(({ name, message }) => `${plain(name)} (${plain(message)})`).join("; "), { length } = damaged;
    lines.push(`${length === 1 ? "Un archivo no se ha podido leer" : `${n(length)} archivos no se han podido leer`}: ${names}`
      + `${length > 5 ? "; ..." : ""}`);
  }
  if (!stopped) {
    lines.push(
      ...title("1. ¿VALE LA PENA LA APUESTA PEQUEÑA?"), ...smallBets(figures, limits),
      ...title("2. ¿A QUIÉN COPIA LA ÚLTIMA RONDA?"), ...lastRounds(figures),
      ...title("3. ¿CON QUIÉN SE MIDE AL BOT?"), ...exams(figures, limits),
      ...title("4. ¿RECONOCE LA LECTURA A LA GENTE?"), ...readings(figures),
    );
  }
  lines.push(...title("CÓMO SE HAN LEÍDO LAS MANOS"), ...text.split("\n"));
  return `${lines.flatMap((line) => wrapped(line)).join("\n")}\n`;
}
