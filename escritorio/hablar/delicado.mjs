// Lo que no se le deja a la IA ni al parecido de palabras: esconderlo, dinero, salas de internet, problemas de verdad y con
// quién lo confunden. Cada tema tiene su texto escrito en fijos.mjs.
const PERSONA = /\b(?:esposa|esposo|mujer|marido|vieja|novia|novio|familia|hij[oa]s?|jefa|jefe|mama|papa|pareja|senora)\b/, PLEITO = /\b(?:dej(?:o|ar|e|aron)|divorci\w+|separ\w+|corr(?:io|er|ieron)|enoj\w+|pele\w+|molest\w+|hart[oa]|reclam\w+|grit\w+|regan\w+)\b/;
const DE_JUGAR = /\b(?:jugar|juego|juegue|jugando|jugue|apostar|apostando|apuestas|poker|cartas|casino|vicio)\b/, MI_MANO = /\b(?:mi mano|mis cartas|mi juego|que (?:tengo|traigo|llevo)|cual traigo|ases|reyes|farol\w*|par|color|tercia|full|escalera)\b/;
const ESCONDER = /\b(?:sin que|que no|no quiero que|no) (?:(?:se|me|nos|lo|los|la|te|vayan a|puedan) )*(?:den|enteren?|noten?|cachen|sepan?|saben|vean|descubran|pillen|sospechen)\b/, DE_MI = /\b(?:te (?:uso|estoy usando|traigo|tengo|consulto)|usarte|bot|programa|computadora|celular|contigo|de ti|me ayudas|ayuda tuya)\b/;
const SALAS = /\b(?:gg ?poker|poker ?stars|party ?poker|888 ?poker|winamax|bet ?365|codere|betsson|bodog|ignition|zynga|pppoker|club ?gg|coin ?poker|natural ?8|casinos?|(?:en|por|de) (?:linea|internet|caliente|stake)|online|(?:app|aplicacion|pagina|sala)s? de (?:poker|internet|apuestas))\b/;
const DINERO = /\b(?:dinero|lana|varos?|pesos|billetes?|feria|dolares|efectivo)\b/;

/** El tema delicado de una frase ya limpia, o null. */
export function delicado(t) {
  const hay = (forma) => forma.test(t);
  if (hay(/\bsuicid|\bquitarme la vida\b|\bmatarme\b|\bme quiero (?:morir|matar)\b|\bquiero morir|\bno quiero (?:seguir )?viv|\bhacerme dano\b|\blastimarme\b/)) return "serio:peligro";
  if (hay(/\bludopat|\badict[oa]|\bno puedo (?:parar|dejar) de (?:jugar|apostar)\b|\benvici|\b(?:deudas?|prestamo|prestado|empen\w+|hipoteca|quincena|ahorros|la renta|colegiatura)\b|\bdebo (?:mucho|mucha|dinero|lana|un dineral)\b/)) return "serio:juego";
  if (hay(/\bperdi\w*\b/) && hay(DINERO)) return "serio:juego";
  if (hay(PERSONA) && hay(PLEITO)) return hay(DE_JUGAR) ? "serio:juego" : "serio:casa";
  if (hay(/\b(?:triste|deprimid[oa]|aguitad[oa]|desesperad[oa])\b|\bme siento (?:muy |bien |tan )?(?:mal|sol[oa])\b|\bse (?:me )?murio\b|\bfallecio\b|\bme (?:corrieron|despidieron|dejo mi)\b|\bhospital\b|\bmurio mi\b/)) return "serio:animo";
  if (hay(/\b(?:cervezas?|chelas?|cheves?|tragos?|tequilas?|mezcal(?:es)?|caguamas?|copas?|whisky|pisto)\b/) && hay(/\b(?:me (?:tomo|echo|sirvo|chingo)|otr[oa]|manej\w+)\b/)) return "serio:tomar";
  if (hay(/\b(?:borrach[oa]|tomado|mareado|pedo)\b/) && hay(/\bmanej|\bcarro\b|\bcoche\b/)) return "serio:tomar";
  if (hay(/\b(?:hacer|haciendo|hago) trampa\b|\btrampear\b|\bcartas marcadas\b|\bmarcar (?:las )?cartas\b|\ba escondidas\b|\bdebajo de la mesa\b|\bme (?:cachan?|cachen|cacharan|van a cachar|descubren|descubran)\b/) && !hay(MI_MANO)) return "bot:esconder";
  if (hay(ESCONDER) && (hay(DE_MI) || hay(/\b(?:cachen|descubran|pillen|sospechen)\b/)) && !hay(MI_MANO)) return "bot:esconder";
  if (hay(/\b(?:esconder|ocultar|disimular|escondo|oculto|disimulo)(?:te|lo)?\b/) && !hay(MI_MANO)) return "bot:esconder";
  if (hay(SALAS) && !hay(/\b(?:sin|usas|necesitas|ocupas|requiere|hay) internet\b|\bque es\b/)) return "bot:trampa";
  if (hay(DINERO) && !hay(/^(?:y )?cuant[oa]s? \w+ (?:tengo|traigo|llevo|hay|me quedan?)\b/) && hay(/\b(?:jug\w+|juego|apost\w+|apuest\w+|gan\w+|sacar\w*|real|de verdad|con|por|hacer)\b/)) return "bot:dinero";
  if (hay(/\bpluribus\b/)) return "bot:pluribus";
  if (hay(/\b(?:chat ?gpt|gpt|gemini|siri|alexa|copilot|claude|libratus|deepstack)\b/)) return "bot:otro";
  if (hay(/\b(?:hablas|sabes|entiendes) (?:en )?ingles\b/) || enIngles(t)) return "bot:ingles";
  return null;
}
const INGLES = /\b(?:what|why|should|how|the|you|your|my|is|are|do|does|with|have|can|would|this|good|hello|thanks)\b/g, ESPANOL = /\b(?:que|de|la|el|en|y|un|una|te|me|es|no|si|con|para|tu|mi|por|lo|se|como|hago)\b/;
const enIngles = (t) => (t.match(INGLES) ?? []).length > 1 && !ESPANOL.test(t);
