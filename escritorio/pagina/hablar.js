// El chat: un panel a la derecha que se abre con «Hablar». No sabe nada de la mesa: manda lo que se escribe y pinta lo que
// contesta el servidor, siempre como texto. Va aparte de pagina.js, y nada de lo que pasa aquí dentro le llega.
const $ = (cual) => document.querySelector(cual);
const boton = $("#hablar"), panel = $("#charla"), dichos = $("#dichos"), ideas = $("#ideas"), estado = $("#estado-ia"), caja = $("#charla-texto"), LO_MAS = 60; // mensajes que se ven
let esperando = false, abierto = false, mirando = null;

// Las teclas de las cartas, «Hecho» y lo demás se escuchan en el documento: lo que pase aquí no sale de aquí.
for (const que of ["keydown", "keyup", "keypress", "input", "change", "click", "mousedown", "focusin"]) panel.addEventListener(que, (e) => e.stopPropagation());

function burbuja(texto, clase) {
  const p = document.createElement("p");
  p.className = clase;
  p.textContent = texto;
  dichos.append(p);
  while (dichos.children.length > LO_MAS) dichos.firstChild.remove();
  dichos.scrollTop = dichos.scrollHeight;
  return p;
}
/** El foco nunca se va del chat a la mesa: allí Enter es «Hecho». */
panel.tabIndex = -1;
let dentro = false;
document.addEventListener("pointerdown", (e) => { dentro = panel.contains(e.target); }, true);
const volver = () => { if (abierto && dentro && (document.activeElement === document.body || panel.contains(document.activeElement))) caja.focus(); };
function botones(donde, textos) {
  if (donde.contains(document.activeElement)) caja.focus();
  donde.replaceChildren(...textos.map((texto) => {
    const b = document.createElement("button");
    b.type = "button";
    b.textContent = texto;
    b.addEventListener("click", () => preguntar(texto));
    return b;
  }));
}
async function pedir(peticion) {
  const contesta = await fetch("hablar", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(peticion) });
  if (!contesta.ok) throw new Error(contesta.status);
  const sale = await contesta.json();
  botones(ideas, sale.botones?.length > 0 ? [] : sale.sugerencias); // con dudas, solo los botones de la duda
  estado.textContent = sale.estado;
  // Mientras la IA despierta, se mira de vez en cuando si ya está.
  clearTimeout(mirando);
  if (sale.despertando && abierto) mirando = setTimeout(mirar, 1500);
  return sale;
}
// Si cambia el sitio que le queda, se sigue viendo lo último.
new ResizeObserver(() => { dichos.scrollTop = dichos.scrollHeight; }).observe(dichos);
const mirar = () => pedir({ mira: true }).catch(() => {});

async function preguntar(texto) {
  texto = texto.trim();
  if (!texto || esperando) return;
  esperando = true;
  volver();
  dichos.querySelectorAll(".opciones").forEach((o) => o.remove());
  burbuja(texto, "mio");
  if (caja.value.trim() === texto) caja.value = "";
  const espera = burbuja("…", "suyo piensa");
  try {
    const sale = await pedir({ texto });
    espera.remove();
    burbuja(sale.texto, "suyo");
    if (sale.botones.length > 0) {
      const opciones = document.createElement("div");
      opciones.className = "opciones";
      botones(opciones, sale.botones);
      dichos.append(opciones);
      dichos.scrollTop = dichos.scrollHeight;
    }
  } catch {
    espera.remove();
    burbuja("El bot no contesta. Si cerraste la mesa, ábrela otra vez.", "suyo");
  } finally {
    esperando = false;
    volver();
  }
}

async function abrir(si) {
  abierto = dentro = si;
  panel.hidden = !si;
  document.body.classList.toggle("hablando", si);
  boton.setAttribute("aria-expanded", si);
  if (!si) { clearTimeout(mirando); boton.blur(); return; }
  caja.focus();
  try {
    const sale = await pedir({ abre: true });
    if (dichos.children.length === 0) burbuja(sale.texto, "suyo");
  } catch { /* la mesa ya dice que se cerró */ }
}
boton.addEventListener("click", (e) => { e.stopPropagation(); abrir(!abierto); });
$("#charla form").addEventListener("submit", (e) => { e.preventDefault(); preguntar(caja.value); });
panel.addEventListener("keydown", (e) => { if (e.key === "Escape") abrir(false); });
// pagina.js avisa cuando cambia algo en la mesa: cambian las sugerencias.
document.addEventListener("mesa-cambia", () => { if (abierto && !esperando) mirar(); });
