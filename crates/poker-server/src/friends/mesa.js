// The table as one friend sees it. The key of the seat comes after the # of the link,
// so the browser never sends it by itself: only this page does, to the server that
// served it.
"use strict";

const PROTOCOL = "pokerlab.mesa.v1";
const STREETS = { preflop: "Preflop", flop: "Flop", turn: "Turn", river: "River", showdown: "Fin de la mano" };
const SUITS = { "♠": "picas", "♥": "corazones", "♦": "diamantes", "♣": "tréboles" };
const SEATS = 6;
/** Milliseconds a step stays on screen; faster when many are waiting. */
const STEP = 750, RESULT = 3500, HURRY = 8;

const key = location.hash.slice(1);
const $ = (id) => document.getElementById(id);
const number = (value) => value.toLocaleString("es-MX");

/** Latest table from the server. */
let view = null;
/** Steps not shown yet, and the one on screen. */
let queue = [];
let showing = null;
let stepTimer = null;
/** When the turn on the table ends, by this device's clock. */
let turn = null;
let socket = null;
let attempts = 0;
let sending = false;
/** Decision whose all-in is waiting for a second press, and by which button. */
let confirming = null;
/** Decision that the amount on screen belongs to. */
let sized = null;

function element(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

function card(face) {
  if (!face) {
    const back = element("span", "card card-back");
    back.setAttribute("role", "img");
    back.setAttribute("aria-label", "Carta tapada");
    return back;
  }
  const red = face.suit === "♥" || face.suit === "♦";
  const node = element("span", red ? "card card-red" : "card");
  node.setAttribute("role", "img");
  node.setAttribute("aria-label", `${face.rank} de ${SUITS[face.suit] ?? face.suit}`);
  node.append(element("b", "", face.rank), element("span", "", face.suit));
  return node;
}

function notice(text) {
  $("notice").textContent = text ?? "";
  $("notice").hidden = !text;
}

function status(text, state) {
  $("status").textContent = text;
  $("status").className = `status is-${state}`;
}

async function call(path, body) {
  const init = { headers: { authorization: `Bearer ${key}` } };
  if (body !== undefined) {
    init.method = "POST";
    init.headers["content-type"] = "application/json";
    init.body = JSON.stringify(body);
  }
  let response;
  try {
    response = await fetch(path, { ...init, signal: AbortSignal.timeout(15000) });
  } catch {
    throw Object.assign(new Error("No hay conexión con la mesa."), { code: null });
  }
  const answer = await response.json().catch(() => ({}));
  if (!response.ok) throw Object.assign(new Error(answer.error ?? `Error ${response.status}`), { code: answer.code ?? "http" });
  return answer;
}

/** Takes a table from the server, unless a newer one is already here. */
function receive(next) {
  if (view && next.tableId === view.tableId && next.revision <= view.revision) return;
  const mine = (table) => table?.phase === "playing" && table.actingSeat === table.seat;
  if (mine(next) && !mine(view)) navigator.vibrate?.(180);
  view = next;
  sending = false;
  queue.push(...(next.frames ?? []));
  turn = next.turn && { seat: next.turn.seat, ends: performance.now() + next.turn.remainingMs, total: next.turn.totalMs };
  notice(next.phase === "closed" ? "La mesa se cerró. Gracias por jugar." : null);
  play();
}

/** Shows the next step that is waiting, or the table as it is now. */
function play() {
  if (stepTimer === null && queue.length > 0) {
    showing = queue.shift();
    const hurry = queue.length > HURRY;
    const wait = showing.result
      ? (hurry ? RESULT / 2 : RESULT) + (showing.result.shown.length > 0 ? 1200 : 0)
      : hurry ? STEP / 3 : STEP;
    stepTimer = setTimeout(() => {
      stepTimer = null;
      showing = null;
      play();
    }, wait);
  }
  render();
}

function skip() {
  clearTimeout(stepTimer);
  stepTimer = null;
  showing = null;
  queue = [];
  render();
}

function seatNode(seat, table, result) {
  const position = (seat.seat - view.seat + SEATS) % SEATS;
  const shown = result?.shown.find((hand) => hand.seat === seat.seat);
  const won = result?.winners.find((winner) => winner.seat === seat.seat)?.amount;
  const person = view.people.find((one) => one.seat === seat.seat);
  const node = element("article", `seat seat-${position} is-${seat.status}`);
  if (table.actingSeat === seat.seat) node.classList.add("is-acting");
  if (seat.seat === view.seat) node.classList.add("is-own");
  if (won) node.classList.add("is-winner");
  if (person && !person.connected) node.classList.add("is-gone");
  node.setAttribute("aria-label", seat.name);

  const cards = element("div", shown ? "seat-cards is-shown" : "seat-cards");
  // Once the tournament is over nobody holds cards, whatever the last seat says.
  const inHand = (seat.status === "active" || seat.status === "all-in") && (showing || view.phase === "playing");
  if (shown) cards.append(...shown.cards.map(card));
  else if (inHand && seat.seat !== view.seat && !result) cards.append(card(), card());
  node.append(cards);

  const box = element("div", "seat-box");
  const caption = won ? `+${number(won)}`
    : seat.place ? `${seat.place}.º lugar`
    : person?.away ? "Ausente"
    : person && !person.connected ? "Sin conexión"
    : seat.lastAction ?? (seat.isHuman ? "Persona" : "Bot");
  box.append(element("b", "", seat.name), element("strong", "", number(seat.stack)), element("small", "", caption));
  if (seat.isDealer) {
    const dealer = element("em", "", "D");
    dealer.title = "Repartidor";
    box.append(dealer);
  }
  node.append(box);
  if (seat.bet > 0) node.append(element("span", "seat-bet", number(seat.bet)));
  return node;
}

function renderLobby() {
  const me = view.people.find((person) => person.seat === view.seat);
  $("welcome").textContent = `Hola, ${me?.name ?? "jugador"}`;
  $("people").replaceChildren(...view.people.map((person) => {
    const item = element("li", person.connected ? "is-here" : "");
    item.append(
      element("b", "", person.name + (person.seat === view.seat ? " (tú)" : "")),
      element("span", "", person.connected ? "Ya entró" : "Aún no entra"),
    );
    return item;
  }));
}

function renderTable() {
  const table = showing ?? view;
  const result = showing?.result;
  $("hand").textContent = table.handIndex ? `Mano ${table.handIndex}` : "";
  $("street").textContent = STREETS[table.street] ?? "";
  $("blinds").textContent = `Ciegas ${number(view.smallBlind)} / ${number(view.bigBlind)}`;
  $("seats").replaceChildren(...table.seats.map((seat) => seatNode(seat, table, result)));
  const pot = result ? result.winners.reduce((sum, winner) => sum + winner.amount, 0) : table.pot;
  $("pot").textContent = number(pot);
  $("board").replaceChildren(...Array.from({ length: 5 }, (_, index) => (
    table.board[index] ? card(table.board[index]) : element("span", "card card-empty")
  )));

  const own = table.seats[view.seat];
  const ownBox = $("own");
  ownBox.className = own.status === "folded" ? "own is-folded" : "own";
  ownBox.replaceChildren();
  if (own.status !== "out") {
    const cards = element("div");
    cards.append(...(own.cards ? own.cards.map(card) : [card(), card()]));
    const line = element("p");
    line.append(element("span", "", own.name), element("strong", "", number(own.stack)));
    ownBox.append(cards, line);
  }

  const myTurn = !showing && view.phase === "playing" && view.actingSeat === view.seat && view.legalActions;
  $("say").textContent = showing
    ? (result ? showing.logs.map((log) => log.text).join(" · ") : showing.message)
    : myTurn ? "Tu turno" : view.message;
  $("shown").replaceChildren(...(result?.shown ?? []).map((hand) => (
    element("small", "", `${table.seats[hand.seat].name}: ${hand.hand}`)
  )));
  $("skip").hidden = !(showing && queue.length > 1);
  renderControls(myTurn ? view.legalActions : null, own);
  renderEnd();
  $("log").replaceChildren(...view.logs.slice(0, 30).map((log) => element("li", log.tone ? `is-${log.tone}` : "", log.text)));
  document.title = myTurn ? "¡Tu turno! · PokerLab" : "Mesa de PokerLab";
}

function clamp(legal, value) {
  return Math.min(legal.maxRaiseTo, Math.max(legal.minRaiseTo, Math.round(value) || legal.minRaiseTo));
}

function renderControls(legal, own) {
  $("controls").hidden = !legal;
  if (!legal) return;
  const decision = `${view.tableId}:${view.decisionRevision}`;
  if (sized !== decision) {
    sized = decision;
    confirming = null;
    $("amount").value = legal.minRaiseTo;
  }
  const raiseTo = clamp(legal, Number.parseInt($("amount").value, 10));
  const opens = own.bet + legal.callAmount === 0;
  const sizes = legal.canRaise && legal.minRaiseTo < legal.maxRaiseTo;
  $("sizing").hidden = !sizes;
  for (const input of [$("amount"), $("slider")]) {
    input.min = legal.minRaiseTo;
    input.max = legal.maxRaiseTo;
    input.disabled = sending;
  }
  $("slider").value = raiseTo;
  $("raise-word").textContent = opens ? "Apostar" : "Subir a";
  const toMatch = own.bet + legal.callAmount;
  const share = (fraction) => clamp(legal, toMatch + fraction * (view.pot + legal.callAmount));
  const presets = [["Mínimo", legal.minRaiseTo], ["½ pozo", share(0.5)], ["Pozo", share(1)], ["Todo", legal.maxRaiseTo]]
    .filter(([label, amount], index, all) => (
      label === "Mínimo" || label === "Todo" || (amount > all[0][1] && amount < legal.maxRaiseTo)
    ));
  $("presets").replaceChildren(...presets.map(([label, amount]) => {
    const button = element("button", "", label);
    button.type = "button";
    button.disabled = sending;
    button.setAttribute("aria-pressed", String(amount === raiseTo));
    button.onclick = () => resize(amount);
    return button;
  }));

  const callAllIn = legal.callAmount > 0 && legal.callAmount >= own.stack;
  const raiseAllIn = raiseTo >= legal.maxRaiseTo;
  const canFold = legal.canFold && legal.callAmount > 0;
  $("fold").disabled = sending || !canFold;
  $("fold").title = canFold ? "" : "Puedes pasar sin poner fichas";
  $("call").disabled = sending || !legal.canCheckCall;
  $("call").textContent = confirming === "check_call" ? "¿Confirmas all-in?"
    : legal.callAmount === 0 ? "Pasar"
    : `Igualar ${number(legal.callAmount)}${callAllIn ? " · all-in" : ""}`;
  $("call").classList.toggle("is-confirming", confirming === "check_call");
  $("raise").hidden = !legal.canRaise;
  $("raise").disabled = sending;
  $("raise").textContent = confirming === "raise" ? "¿Confirmas all-in?"
    : raiseAllIn ? `All-in ${number(raiseTo)}`
    : `${opens ? "Apostar" : "Subir a"} ${number(raiseTo)}`;
  $("raise").classList.toggle("is-confirming", confirming === "raise");
  $("fold").onclick = () => choose("fold", false, raiseTo);
  $("call").onclick = () => choose("check_call", callAllIn, raiseTo);
  $("raise").onclick = () => choose("raise", raiseAllIn, raiseTo);
}

function resize(value) {
  $("amount").value = value;
  confirming = null;
  render();
}

/** Everything in the middle takes a second press, so that no slip of a finger bets it. */
function choose(kind, everything, raiseTo) {
  if (sending) return;
  if (everything && confirming !== kind) {
    confirming = kind;
    render();
    return;
  }
  void act(kind, raiseTo);
}

async function act(kind, raiseTo) {
  sending = true;
  notice(null);
  render();
  const body = { kind, expectedRevision: view.decisionRevision, ...(kind === "raise" ? { raiseTo } : {}) };
  try {
    receive(await call("/api/seat/actions", body));
  } catch (error) {
    sending = false;
    notice(error.message);
    // Somebody may have moved first: the clock, or this seat in another window.
    if (error.code) await load().catch(() => undefined);
    render();
  }
}

function renderEnd() {
  const finished = view.phase === "finished" && !showing && queue.length === 0;
  $("end").hidden = !finished;
  if (!finished) return;
  const seats = view.seats.filter((seat) => seat.place).sort((one, other) => one.place - other.place);
  const mine = view.seats[view.seat];
  $("end-title").textContent = mine.place === 1 ? "¡Ganaste el torneo!" : `Terminaste en ${mine.place}.º lugar`;
  $("standings").replaceChildren(...seats.map((seat) => {
    const item = element("li", seat.seat === view.seat ? "is-own" : "");
    item.append(
      element("b", "", seat.name + (seat.isHuman ? "" : " · bot")),
      element("span", "", seat.prize ? `Premio ${number(seat.prize)}` : "Sin premio"),
    );
    return item;
  }));
}

function renderClock() {
  const live = view?.phase === "playing" && turn && !showing;
  $("clock").hidden = !live;
  if (!live) return;
  const left = Math.max(0, turn.ends - performance.now());
  const name = turn.seat === view.seat ? "Tu turno" : view.seats[turn.seat].name;
  $("clock-bar").style.width = `${Math.min(100, (100 * left) / turn.total)}%`;
  $("clock").classList.toggle("is-low", left < 8000);
  $("clock").classList.toggle("is-own", turn.seat === view.seat);
  $("clock-text").textContent = `${name} · ${Math.ceil(left / 1000)} s`;
}

function render() {
  if (!view) return;
  const me = view.people.find((person) => person.seat === view.seat);
  const closed = view.phase === "closed";
  $("away").hidden = closed || !me?.away || view.phase !== "playing";
  $("lobby").hidden = view.phase !== "lobby";
  $("game").hidden = view.phase === "lobby" || closed;
  if (view.phase === "lobby") renderLobby();
  else if (!closed) renderTable();
  renderClock();
}

async function load() {
  receive(await call("/api/seat"));
}

function connect() {
  socket = new WebSocket(`ws://${location.host}/ws`, [PROTOCOL, `key.${key}`]);
  socket.onopen = () => {
    attempts = 0;
    status("Conectado", "on");
  };
  socket.onmessage = (message) => {
    try {
      receive(JSON.parse(message.data));
    } catch { /* A broken message says nothing; the next one will. */ }
  };
  socket.onclose = () => {
    if (view?.phase === "closed") return status("Mesa cerrada", "off");
    status("Sin conexión: reintentando…", "off");
    attempts += 1;
    setTimeout(connect, Math.min(5000, 400 * 2 ** attempts));
  };
}

async function start() {
  if (!key) {
    status("Sin enlace", "off");
    return notice("Abre el enlace completo que te enviaron: la parte que va después del # es tu clave.");
  }
  $("back").onclick = async () => {
    try {
      receive(await call("/api/seat/back", {}));
    } catch (error) {
      notice(error.message);
    }
  };
  $("skip").onclick = skip;
  $("amount").oninput = () => { confirming = null; };
  $("amount").onchange = () => render();
  $("slider").oninput = () => resize($("slider").value);
  setInterval(renderClock, 250);
  // A phone that slept comes back with a dead socket and an old table.
  document.addEventListener("visibilitychange", () => {
    if (!document.hidden && view?.phase !== "closed") load().catch(() => undefined);
  });
  try {
    await load();
  } catch (error) {
    status("Sin conexión", "off");
    notice(error.code === "seat_key_required"
      ? "Este enlace no abre ningún asiento de la mesa. Pide a quien invitó que te lo envíe otra vez."
      : error.code === null ? "No hay conexión con la mesa. ¿Sigue abierta y estás en la misma red?" : error.message);
    if (error.code !== null) return;
  }
  connect();
}

void start();
