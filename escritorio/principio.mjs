// Las preguntas del principio: seis, o cinco si no es un torneo. Como en la ventana, entra una línea y salen las que hay
// que enseñar. Al acabar, `lista` es la partida.
import { NIVELES } from "./cuentas.mjs";
import { leerNombre, leerNumeros, leerPremios, leerSuben, limpiar, pegaDeLosNombres, separarNombres, soloLetras } from "./lengua.mjs";
import { ErrorDeMesa } from "./nucleo.mjs";
import { ayuda } from "./ordenes.mjs";
import { avisosDeMesa } from "./respuesta.mjs";
import { Queja, miles, no } from "./texto.mjs";
import { Ventana } from "./ventana.mjs";

const PREGUNTAS = [
  ["nombres", "¿Quiénes juegan? Sin ti, empezando por tu izquierda"],
  ["fichas", "¿Fichas? Un número para todos, o uno por persona y tú primero (1500)"],
  ["ciegas", "¿Ciegas? (10 20)"],
  ["premios", "¿Premios? 65 35, uno, sin torneo (65 35)"],
  ["suben", "¿Cuándo suben las ciegas? 12 manos, 15 min, nunca, yo te aviso (yo te aviso)"],
  ["reparte", "¿Quién reparte? (tú)"],
];

/** Lee cada respuesta y la apunta en `d`. Lo que no se entiende se dice y se vuelve a preguntar: nunca vale como Enter. */
const LEER = {
  nombres(d, crudo) {
    const nombres = separarNombres(crudo);
    if (nombres.length < 1) no("Escribe los nombres: ana beto caro dani.");
    const pega = pegaDeLosNombres(nombres);
    if (pega) no(pega);
    if (nombres.length > 5) no(`Contigo son ${nombres.length + 1}, y solo sé jugar con 6 como mucho. Lo que sí puedes: esperar a que en la mano queden 6 o menos y preguntármela suelta, contando solo a esos: pregunta 6 1500 25/50 2.`);
    d.nombres = nombres;
  },
  fichas(d, _, texto) {
    const nums = leerNumeros(texto), n = d.nombres.length + 1;
    // «800,900» pueden ser dos personas o un número: se piden espacios.
    if (!nums || nums.includes(0) || (nums.length === 1 && /^\d{3}[.,]/.test(texto))) no("Solo números enteros y separados por espacios: 1500 para todos, o uno por persona y tú primero.");
    if (nums.length > 1 && nums.length !== n) no(`Son ${n} personas y leo ${nums.length} números. El orden es: tú, ${d.nombres.join(", ")}.`);
    d.fichas = nums.length === 0 ? 1500 : nums.length === 1 ? nums[0] : nums;
  },
  ciegas(d, _, texto) {
    const nums = leerNumeros(texto);
    if (![0, 2, 3].includes(nums?.length)) no("Son dos números: 10 20. Si hay ante, al final: 10 20 5.");
    if (nums.length > 0 && !(nums[1] > 0 && nums[0] <= nums[1])) no("Primero la chica y después la grande: 10 20.");
    d.ciegas = nums.length > 0 ? nums.slice(0, 2) : [10, 20];
    d.ante = nums[2] ?? 0;
  },
  premios(d, _, texto) {
    if (/^(?:sin|no|cash)\b/.test(texto)) d.premios = null;
    else d.premios = texto === "" ? [65, 35] : leerPremios(texto) ?? no("Escribe cómo se reparten, del primero al último: 65 35. O uno, o sin torneo.");
  },
  suben(d, _, texto) { d.suben = leerSuben(texto.replace(/^suben /, "")) ?? no("Escribe 12 manos, 15 min, nunca o yo te aviso."); },
  reparte(d, crudo, texto) {
    const personas = ["Yo", ...d.nombres].map((nombre, asiento) => ({ asiento, limpio: soloLetras(nombre), frase: limpiar(nombre).replace(/[^a-z0-9 ]/g, "").trim() }));
    const quien = texto === "" ? [0, 0] : leerNombre(texto, personas), juegan = `Juegan: ${d.nombres.join(", ")}.`;
    if (quien === "varios") no(`«${crudo}» puede ser más de una persona. ${juegan}`);
    if (!quien || texto.length > quien[1]) no(`No sé quién es «${crudo}». ${juegan}`);
    d.reparte = ["Yo", ...d.nombres][quien[0]];
  },
};

export class Principio {
  /** `como`: lo que necesita la ventana y no se pregunta (`bot`, `palos`, `semilla` y `minuto`). */
  constructor(como) { Object.assign(this, { como, paso: 0, d: {}, lista: null }); }

  indicador() { return `${PREGUNTAS[this.paso][1]}> `; }

  entrada(linea) {
    const crudo = linea.trim(), texto = limpiar(crudo), { d } = this;
    try {
      if (texto === "u") {
        if (this.paso === 0) return ["No hay nada más que quitar."];
        this.paso -= this.paso === 5 && d.premios === null ? 2 : 1;
        return [];
      }
      if (texto === "ayuda") return ["Contesta la pregunta; con Enter vale lo que sale entre paréntesis. u vuelve a la pregunta de antes.", "Después, en cada mano:", ...ayuda()];
      if (/^pregunta\b/.test(texto)) {
        if (this.paso > 0) no("La mano suelta se pide en la primera pregunta. Para volver a ella: nueva.");
        this.lista = Ventana.suelta(this.como, texto.replace(/^pregunta ?/, ""));
        return this.lista.salida;
      }
      LEER[PREGUNTAS[this.paso][0]](d, crudo, texto);
      if (this.paso < 5) {
        this.paso += this.paso === 3 && d.premios === null ? 2 : 1;
        return [];
      }
      const t = new Ventana({ ...this.como, ...d, suben: d.premios ? d.suben : {} });
      this.lista = t;
      return [`Nombres cortos: ${t.gente().filter((p) => p.clave !== "yo").map((p) => `${p.clave} (${p.nombre})`).join(", ")}. Suman ${miles(t.v.total)} fichas.`, ...avisosDeMesa(t.s).map((a) => a.texto), ...this.muchasFichas(t), ...t.cabecera()];
    } catch (error) {
      if (!(error instanceof Queja || error instanceof ErrorDeMesa)) throw error;
      return [error.message];
    }
  }

  /** Demasiadas fichas para lo que sabe: se propone cambiar las ciegas ahora, que aún se puede. */
  muchasFichas(t) {
    const [, segundo] = t.gente().map((p) => p.fichas).sort((a, b) => b - a), ciegas = segundo / this.d.ciegas[1], mejor = NIVELES.find(([, grande]) => segundo / grande <= 100);
    return ciegas > 100 && mejor ? [`Ojo: son ${miles(Math.round(ciegas))} ciegas por persona, y me va mejor con 100 o menos. Con estas fichas: ciegas ${mejor.join(" ")}.`] : [];
  }
}
